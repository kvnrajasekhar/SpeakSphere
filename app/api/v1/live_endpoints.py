"""Versioned native WebSocket contract. No Meta or Socket.IO protocol."""
import asyncio
import json
import logging
from uuid import uuid4
from fastapi import APIRouter, Depends, WebSocket, WebSocketDisconnect
from fastapi.concurrency import run_in_threadpool
from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel, Field, ValidationError
from typing import Literal
from google.genai import types
from config import settings
from app.core.security import SessionIdentity, dashboard_websocket_identity
from app.services.confirmation import AuthenticatedMerchant, ConfirmationError, get_confirmation_service

router = APIRouter()
logger = logging.getLogger(__name__)


class LiveCommand(BaseModel):
    model_config = {'extra': 'forbid'}
    type: Literal['text', 'audio.end', 'session.end', 'candidate.confirm', 'candidate.cancel']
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
    async def emit(event, audio=None):
        await output.put((event, audio))
    agent = None
    tasks = []
    try:
        agent = create_live_agent(identity.merchant_id, uuid4().hex,
            ws.session.get('preferred_language', 'en'), ws.session.get('script_preference', 'Latin'), emit)
        await agent.start()
        await ws.send_json({'type': 'session.ready', 'protocol_version': 1,
            'conversation_id': agent.session_id, 'input_audio': 'audio/pcm;rate=16000',
            'output_audio': 'audio/pcm;rate=24000', 'max_duration_seconds': 300,
            'reconnect': 'new_session_restore_candidates_via_http'})

        async def upstream():
            total = 0
            while True:
                message = await asyncio.wait_for(ws.receive(), timeout=60)
                if message['type'] == 'websocket.disconnect':
                    return
                audio = message.get('bytes')
                if audio is not None:
                    total += len(audio)
                    if not audio or len(audio) > 32000 or len(audio) % 2 or total > 9600000:
                        raise ValueError('Invalid audio frame or session budget exceeded')
                    agent.queue.send_realtime(types.Blob(data=audio, mime_type='audio/pcm;rate=16000'))
                    continue
                raw = message.get('text', '')
                if len(raw) > 8000:
                    raise ValueError('Message too large')
                command = LiveCommand.model_validate_json(raw)
                if command.type == 'session.end':
                    return
                if command.type == 'audio.end':
                    agent.queue.send_audio_stream_end()
                elif command.type == 'text':
                    if not command.text.strip():
                        raise ValueError('Empty text')
                    agent.queue.send_content(types.Content(role='user', parts=[types.Part(text=command.text)]))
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
                if event.interrupted:
                    await emit({'type': 'audio.interrupted', 'clear_playback': True})
                for role, transcript in [('user', event.input_transcription), ('agent', event.output_transcription)]:
                    if transcript and transcript.text:
                        await emit({'type': 'transcript', 'role': role, 'text': transcript.text,
                            'finished': bool(transcript.finished)})
                if event.content:
                    for part in event.content.parts or []:
                        if part.inline_data and part.inline_data.mime_type.startswith('audio/pcm'):
                            await emit({'type': 'audio', 'mime_type': part.inline_data.mime_type}, part.inline_data.data)
                if event.turn_complete:
                    await emit({'type': 'turn.complete'})
                if event.error_code:
                    raise RuntimeError('Live provider failed')

        async def writer():
            while True:
                event, audio = await output.get()
                await asyncio.wait_for(ws.send_json(event), timeout=10)
                if audio is not None:
                    await asyncio.wait_for(ws.send_bytes(audio), timeout=10)

        tasks = [asyncio.create_task(fn()) for fn in (upstream, downstream, writer)]
        done, _ = await asyncio.wait(tasks, timeout=300, return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            task.result()
    except (ValueError, ValidationError, asyncio.QueueFull):
        await ws.close(code=1008, reason='Invalid input or input queue full')
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        logger.warning('Live session failed (%s)', type(exc).__name__)
        try:
            await ws.close(code=1011, reason='Live session unavailable; reconnect and refresh candidates')
        except RuntimeError:
            pass
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        if agent is not None:
            await agent.close()
        try:
            await ws.close()
        except RuntimeError:
            pass
