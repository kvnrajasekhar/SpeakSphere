"""Versioned native WebSocket contract. No Meta or Socket.IO protocol."""
import asyncio
import base64
import binascii
import hashlib
from io import BytesIO
import json
import logging
from time import perf_counter
from PIL import Image, UnidentifiedImageError
from uuid import uuid4
import psycopg
from fastapi import APIRouter, Depends, WebSocket, WebSocketDisconnect
from fastapi.concurrency import run_in_threadpool
from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel, Field, ValidationError
from typing import Literal
from google.genai import types
from config import settings
from app.core.security import SessionIdentity, dashboard_websocket_identity
from app.services.confirmation import AuthenticatedMerchant, ConfirmationError, get_confirmation_service
from app.services.live_telemetry import TurnTelemetry

router = APIRouter()
logger = logging.getLogger(__name__)
MAX_SESSION_SECONDS = 300
IDLE_SECONDS = 60
MAX_PHOTO_BYTES = 2 * 1024 * 1024
HISTORY_SECONDS = 5
MAX_HISTORY_CHARS = 20000


class LiveCommand(BaseModel):
    model_config = {'extra': 'forbid'}
    type: Literal['text', 'photo.start', 'photo.chunk', 'photo.end', 'photo.cancel', 'audio.end', 'speech.end', 'session.end', 'session.recover',
                  'candidate.confirm', 'candidate.cancel', 'reversal.confirm', 'reversal.cancel']
    text: str = Field(default='', max_length=4000)
    candidate_id: str = Field(default='', max_length=128, pattern=r'^[A-Za-z0-9_-]*$')
    revision: str = Field(default='', max_length=128)
    request_id: str = Field(default='', max_length=128)
    byte_count: int = Field(default=0, ge=0, le=MAX_PHOTO_BYTES)
    data: str = Field(default='', max_length=6000)


class ChatTurn(BaseModel):
    model_config = {'extra': 'forbid'}
    role: Literal['user', 'agent']
    text: str = Field(max_length=400)


class SessionHistory(BaseModel):
    model_config = {'extra': 'forbid'}
    type: Literal['session.history']
    turns: list[ChatTurn] = Field(max_length=20)


async def receive_history(ws):
    """Read the chat still on the merchant's screen, so a new connection can continue it."""
    raw = await asyncio.wait_for(ws.receive_text(), timeout=HISTORY_SECONDS)
    if len(raw) > MAX_HISTORY_CHARS:
        raise ValueError('History too large')
    return [turn.model_dump() for turn in SessionHistory.model_validate_json(raw).turns]


def validate_photo(content):
    with Image.open(BytesIO(content)) as image:
        if image.format != 'JPEG' or image.width * image.height > 12_000_000:
            raise ValueError('Unsupported photo')
        image.load()


def create_live_agent(*args):
    from app.services.live_agent import LiveAgent
    return LiveAgent(*args)


@router.websocket('/voice/live')
async def live_voice(ws: WebSocket, identity: SessionIdentity = Depends(dashboard_websocket_identity)):
    await ws.accept()
    if not settings.GEMINI_LIVE_MODEL:
        await ws.send_json({'type': 'error', 'code': 'LIVE_NOT_CONFIGURED', 'retryable': False})
        await ws.close(code=1013)
        return
    output = asyncio.Queue(maxsize=32)
    telemetry = TurnTelemetry()
    binary_protocol = 2 if ws.query_params.get('protocol') == '2' else 1
    active_photo_id = None
    async def emit(event, audio=None):
        if event.get('type') in ('candidate.updated','candidate.result','candidate.validation','reversal.updated'):
            from app.services.projection_dispatcher import dispatcher
            dispatcher.wake(identity.merchant_id)
        if event.get('type') == 'tool_trace':
            telemetry.tool_trace(event)
            stage = {'inventory': 'checking', 'resolve_or_stage_item': 'preparing',
                     'propose_transaction': 'preparing', 'validate_split_payment_and_credit': 'checking'}
            if active_photo_id and event.get('phase') == 'started' and event.get('tool') in stage:
                await output.put(({'type': 'photo.processing', 'request_id': active_photo_id,
                                   'phase': stage[event['tool']]}, None))
        await output.put((event, audio))
    agent = None
    tasks = []
    terminal_event, close_code, close_reason = None, 1000, ''
    try:
        history = await receive_history(ws) if ws.query_params.get('history') == '1' else []
        agent = create_live_agent(identity.merchant_id, uuid4().hex,
            ws.session.get('preferred_language', 'en'), ws.session.get('script_preference', 'Latin'), emit,
            ws.session.get('business_name', ''), history)
        await agent.start()
        await ws.send_json({'type': 'session.ready', 'protocol_version': 1,
            'binary_protocol': binary_protocol,
            'conversation_id': agent.session_id, 'input_audio': 'audio/pcm;rate=16000',
            'output_audio': 'audio/pcm;rate=24000', 'max_duration_seconds': MAX_SESSION_SECONDS,
            'reconnect': 'new_session_restore_candidates_via_http'})
        from app.services.projection_dispatcher import dispatcher
        dispatcher.wake(identity.merchant_id)

        async def upstream():
            nonlocal active_photo_id
            total = 0
            photo = None
            received_photos = {}
            while True:
                try:
                    message = await asyncio.wait_for(ws.receive(), timeout=IDLE_SECONDS)
                except TimeoutError:
                    return 'idle'
                if message['type'] == 'websocket.disconnect':
                    return
                audio = message.get('bytes')
                if audio is not None:
                    if binary_protocol == 2:
                        if not audio or audio[0] not in (1, 2):
                            raise ValueError('Unknown binary frame')
                        kind, audio = audio[0], audio[1:]
                        if kind == 2:
                            if photo is None or not audio or len(audio) > 24576 or len(photo['bytes']) + len(audio) > photo['size']:
                                raise ValueError('Invalid binary photo chunk')
                            photo['bytes'].extend(audio)
                            if len(photo['bytes']) - photo['reported'] >= 65536 or len(photo['bytes']) == photo['size']:
                                photo['reported'] = len(photo['bytes'])
                                await emit({'type': 'photo.progress', 'request_id': photo['id'],
                                            'received_bytes': len(photo['bytes']), 'total_bytes': photo['size']})
                            continue
                    total += len(audio)
                    if not audio or len(audio) > 32000 or len(audio) % 2 or total > 9600000:
                        raise ValueError('Invalid audio frame or session budget exceeded')
                    telemetry.audio_received(len(audio))
                    agent.queue.send_realtime(types.Blob(data=audio, mime_type='audio/pcm;rate=16000'))
                    continue
                raw = message.get('text', '')
                if len(raw) > 8000:
                    raise ValueError('Message too large')
                command = LiveCommand.model_validate_json(raw)
                if command.type == 'session.end':
                    return
                if command.type.startswith('photo.'):
                    try:
                        if not command.request_id.strip():
                            raise ValueError('Photo request ID required')
                        if command.type == 'photo.cancel':
                            if photo and photo['id'] == command.request_id:
                                photo = None
                            continue
                        if command.type == 'photo.start':
                            if active_photo_id and active_photo_id != command.request_id:
                                raise ValueError('Wait for the current photo response')
                            if photo is not None or not command.byte_count or (len(received_photos) >= 8 and command.request_id not in received_photos):
                                raise ValueError('Photo limit reached or upload in progress')
                            photo = {'id': command.request_id, 'size': command.byte_count,
                                     'text': command.text.strip(), 'bytes': bytearray(), 'reported': 0,
                                     'started_at': perf_counter()}
                        else:
                            if photo is None or photo['id'] != command.request_id:
                                raise ValueError('Photo upload unavailable')
                            if command.type == 'photo.chunk':
                                chunk = base64.b64decode(command.data, validate=True)
                                if not chunk or len(chunk) > 4096 or len(photo['bytes']) + len(chunk) > photo['size']:
                                    raise ValueError('Invalid photo chunk')
                                photo['bytes'].extend(chunk)
                            else:
                                content = bytes(photo['bytes'])
                                if len(content) != photo['size']:
                                    raise ValueError('Incomplete photo')
                                validation_start = perf_counter()
                                await run_in_threadpool(validate_photo, content)
                                validation_ms = round((perf_counter() - validation_start) * 1000, 2)
                                digest = hashlib.sha256(content + photo['text'].encode()).hexdigest()
                                previous = received_photos.get(command.request_id)
                                if previous and previous != digest:
                                    raise ValueError('Photo request ID reused')
                                if not previous:
                                    prompt_text = photo['text'] or (
                                        f"Please help me with this photo in {ws.session.get('preferred_language', 'en')} "
                                        f"({ws.session.get('script_preference', 'Latin')}). "
                                        'If it is a bill, check whether it is a supplier bill to add to stock or my own sale. '
                                        'Ask what I want to do if unclear; do not assume a sale or stock change.'
                                    )
                                    # Send image and prompt in one atomic turn so Gemini Live never sees the text before the image.
                                    agent.queue.send_content(types.Content(role='user', parts=[
                                        types.Part.from_bytes(data=content, mime_type='image/jpeg'),
                                        types.Part(text=prompt_text),
                                    ]))
                                    active_photo_id = command.request_id
                                    received_photos[command.request_id] = digest
                                await emit({'type': 'photo.received', 'request_id': command.request_id,
                                            'byte_count': len(content), 'validation_ms': validation_ms,
                                            'server_upload_ms': round((validation_start - photo['started_at']) * 1000, 2),
                                            'replayed': bool(previous)})
                                photo = None
                    except (ValueError, binascii.Error, UnidentifiedImageError, OSError, Image.DecompressionBombError):
                        photo = None
                        await emit({'type': 'error', 'code': 'PHOTO_INVALID', 'retryable': True,
                                    'request_id': command.request_id})
                    continue
                if command.type == 'speech.end':
                    telemetry.speech_end('client_vad_end_received')
                elif command.type == 'audio.end':
                    telemetry.speech_end('audio_stream_end_received')
                    agent.queue.send_audio_stream_end()
                elif command.type == 'text':
                    if not command.text.strip():
                        raise ValueError('Empty text')
                    if active_photo_id:
                        await emit({'type': 'photo.interrupted', 'request_id': active_photo_id})
                        active_photo_id = None
                    agent.queue.send_content(types.Content(role='user', parts=[types.Part(text=command.text)]))
                elif command.type == 'session.recover':
                    from app.api.v1.workflow_endpoints import recover
                    await emit({'type':'session.recovered',**jsonable_encoder(
                        await run_in_threadpool(recover,identity.merchant_id))})
                elif command.type in ('reversal.confirm','reversal.cancel'):
                    from app.services.reversal import confirm, cancel
                    from app.services import ledger as rules
                    try:
                        action = confirm if command.type == 'reversal.confirm' else cancel
                        result = await run_in_threadpool(action,identity.merchant_id,command.candidate_id,
                                                         command.revision,command.request_id)
                        await emit({'type':'candidate.result','request_id':command.request_id,'result':result})
                    except (ValueError,rules.LedgerError,psycopg.Error):
                        await emit({'type':'error','code':'CANDIDATE_CONFLICT','retryable':False,
                                    'request_id':command.request_id})
                else:
                    if not command.candidate_id or not command.revision or not command.request_id.strip():
                        raise ValueError('Confirmation requires candidate, revision and request ID')
                    try:
                        result = await run_in_threadpool(get_confirmation_service().handle_confirmation,
                            AuthenticatedMerchant(identity.merchant_id), command.candidate_id,
                            command.type.split('.')[1], f'voice:{command.request_id}',
                            expected_revision=command.revision)
                        await emit({'type': 'candidate.result', 'request_id': command.request_id,
                            'result': jsonable_encoder(result)})
                    except ConfirmationError:
                        await emit({'type': 'error', 'code': 'CANDIDATE_CONFLICT', 'retryable': False,
                            'request_id': command.request_id})

        async def downstream():
            nonlocal active_photo_id
            async for event in agent.events():
                activity = getattr(event,'voice_activity',None)
                if activity and activity.voice_activity_type == types.VoiceActivityType.ACTIVITY_END:
                    telemetry.provider_end(activity.audio_offset)
                if event.interrupted:
                    interrupted = telemetry.interrupt()
                    await emit({'type': 'audio.interrupted', 'interrupted': True, 'clear_playback': True})
                    if interrupted:
                        await emit(interrupted)
                for role, transcript in [('user', event.input_transcription), ('agent', event.output_transcription)]:
                    if transcript and transcript.text:
                        await emit({'type': 'transcript', 'role': role, 'text': transcript.text,
                            'photo_request_id': active_photo_id if role == 'agent' else None,
                            'finished': bool(transcript.finished)})
                if event.content:
                    for part in event.content.parts or []:
                        if part.inline_data and (part.inline_data.mime_type or '').startswith('audio/pcm'):
                            await emit({'type': 'audio', 'mime_type': part.inline_data.mime_type,
                                        'photo_request_id': active_photo_id,
                                        'generation':telemetry.generation}, part.inline_data.data)
                if event.turn_complete:
                    await emit({'type': 'turn.complete', 'photo_request_id': active_photo_id})
                    active_photo_id = None
                if event.error_code:
                    raise RuntimeError('Live provider failed')

        async def writer():
            while True:
                event, audio = await output.get()
                if audio is not None and event.get('generation') != telemetry.generation:
                    continue
                await asyncio.wait_for(ws.send_json(event), timeout=10)
                if audio is not None:
                    await asyncio.wait_for(ws.send_bytes(audio), timeout=10)
                    measurement = telemetry.first_audio()
                    if measurement:
                        await asyncio.wait_for(ws.send_json(measurement), timeout=10)

        tasks = [asyncio.create_task(fn()) for fn in (upstream, downstream, writer)]
        done, _ = await asyncio.wait(tasks, timeout=MAX_SESSION_SECONDS, return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            if task.result() == 'idle':
                terminal_event = {'type': 'session.expired', 'retryable': True,
                                  'recovery_url': '/api/v1/workflow/recovery'}
        if not done:
            terminal_event = {'type':'session.expired','retryable':True,
                              'recovery_url':'/api/v1/workflow/recovery'}
    except (ValueError, ValidationError, asyncio.QueueFull):
        close_code, close_reason = 1008, 'Invalid input or input queue full'
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        logger.warning('Live session failed (%s)', type(exc).__name__)
        terminal_event = {'type':'error','code':'LIVE_UNAVAILABLE','retryable':True,
                          'recovery_url':'/api/v1/workflow/recovery'}
        close_code, close_reason = 1011, 'Live session unavailable; reconnect and refresh candidates'
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        if agent is not None:
            try:
                await asyncio.wait_for(agent.close(),timeout=5)
            except Exception as exc:
                logger.warning('Live cleanup failed (%s)',type(exc).__name__)
        try:
            if terminal_event:
                await asyncio.wait_for(ws.send_json(terminal_event),timeout=5)
            await asyncio.wait_for(ws.close(code=close_code,reason=close_reason),timeout=5)
        except (RuntimeError,WebSocketDisconnect,TimeoutError):
            pass
