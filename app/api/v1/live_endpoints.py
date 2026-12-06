"""Versioned native WebSocket contract. No Meta or Socket.IO protocol."""
import asyncio
import json
import logging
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


class LiveCommand(BaseModel):
    model_config = {'extra': 'forbid'}
    type: Literal['text', 'audio.end', 'speech.end', 'session.end', 'session.recover',
                  'candidate.confirm', 'candidate.cancel', 'reversal.confirm', 'reversal.cancel']
    text: str = Field(default='', max_length=4000)
    candidate_id: str = Field(default='', max_length=128, pattern=r'^[A-Za-z0-9_-]*$')
    revision: str = Field(default='', max_length=128)
    request_id: str = Field(default='', max_length=128)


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
    async def emit(event, audio=None):
        if event.get('type') in ('candidate.updated','candidate.result','candidate.validation','reversal.updated'):
            from app.services.projection_dispatcher import dispatcher
            dispatcher.wake(identity.merchant_id)
        if event.get('type') == 'tool_trace':
            telemetry.tool_trace(event)
        await output.put((event, audio))
    agent = None
    tasks = []
    terminal_event, close_code, close_reason = None, 1000, ''
    try:
        agent = create_live_agent(identity.merchant_id, uuid4().hex,
            ws.session.get('preferred_language', 'en'), ws.session.get('script_preference', 'Latin'), emit)
        await agent.start()
        await ws.send_json({'type': 'session.ready', 'protocol_version': 1,
            'conversation_id': agent.session_id, 'input_audio': 'audio/pcm;rate=16000',
            'output_audio': 'audio/pcm;rate=24000', 'max_duration_seconds': MAX_SESSION_SECONDS,
            'reconnect': 'new_session_restore_candidates_via_http'})
        from app.services.projection_dispatcher import dispatcher
        dispatcher.wake(identity.merchant_id)

        async def upstream():
            total = 0
            while True:
                try:
                    message = await asyncio.wait_for(ws.receive(), timeout=IDLE_SECONDS)
                except TimeoutError:
                    return 'idle'
                if message['type'] == 'websocket.disconnect':
                    return
                audio = message.get('bytes')
                if audio is not None:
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
                if command.type == 'speech.end':
                    telemetry.speech_end('client_vad_end_received')
                elif command.type == 'audio.end':
                    telemetry.speech_end('audio_stream_end_received')
                    agent.queue.send_audio_stream_end()
                elif command.type == 'text':
                    if not command.text.strip():
                        raise ValueError('Empty text')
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
                            'finished': bool(transcript.finished)})
                if event.content:
                    for part in event.content.parts or []:
                        if part.inline_data and (part.inline_data.mime_type or '').startswith('audio/pcm'):
                            await emit({'type': 'audio', 'mime_type': part.inline_data.mime_type,
                                        'generation':telemetry.generation}, part.inline_data.data)
                if event.turn_complete:
                    await emit({'type': 'turn.complete'})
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
