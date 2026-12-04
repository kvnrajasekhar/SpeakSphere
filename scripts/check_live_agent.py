"""Bounded opt-in Live smoke check. May incur model usage; no ledger writes."""
import asyncio
import os
import google.auth
from google.auth.exceptions import DefaultCredentialsError
from uuid import uuid4
from config import settings
from app.services.live_agent import LiveAgent
from google.genai import types

async def check():
    if not settings.GEMINI_LIVE_MODEL:
        raise SystemExit('NOT_CONFIGURED: set GEMINI_LIVE_MODEL to a verified Live model first')
    if os.getenv('GOOGLE_GENAI_USE_VERTEXAI','').lower() == 'true':
        try:
            google.auth.default(scopes=['https://www.googleapis.com/auth/cloud-platform'])
        except DefaultCredentialsError:
            raise SystemExit('ADC_REQUIRED: authenticate this environment or run under an authorized GCP identity') from None
    async def emit(event):
        pass
    agent = LiveAgent('smoke-check', uuid4().hex, 'en', 'Latin', emit)
    try:
        await agent.start()
        agent.queue.send_content(types.Content(role='user', parts=[types.Part(text='Say hello briefly. Do not call any tools.')]))
        async with asyncio.timeout(20):
            async for event in agent.events():
                if event.error_code:
                    raise RuntimeError('Provider rejected the Live session')
                audio=[p.inline_data for p in event.content.parts or [] if p.inline_data] if event.content else []
                if any((part.mime_type or '').startswith('audio/pcm') and 'rate=24000' in part.mime_type for part in audio):
                    print('LIVE_AUDIO_RECEIVED: PCM 24000 Hz')
                    return
        raise RuntimeError('No audio received')
    finally:
        await asyncio.wait_for(agent.close(),timeout=5)

if __name__ == '__main__':
    try:
        asyncio.run(check())
    except Exception as exc:
        raise SystemExit(f'LIVE_CHECK_FAILED: {type(exc).__name__}') from None
