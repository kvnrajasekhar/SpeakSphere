"""Bounded opt-in Live smoke check. May incur model usage; no ledger writes."""
import asyncio
from uuid import uuid4
from config import settings
from app.services.live_agent import LiveAgent
from google.genai import types

async def check():
    if not settings.GEMINI_LIVE_MODEL:
        raise SystemExit('NOT_CONFIGURED: set GEMINI_LIVE_MODEL to a verified Live model first')
    async def emit(event):
        pass
    agent = LiveAgent('smoke-check', uuid4().hex, 'en', 'Latin', emit)
    try:
        await agent.start()
        agent.queue.send_content(types.Content(role='user', parts=[types.Part(text='Say hello briefly. Do not call any tools.')]))
        async with asyncio.timeout(20):
            async for event in agent.events():
                if event.content and any(p.inline_data for p in event.content.parts or []):
                    print('LIVE_AUDIO_RECEIVED')
                    return
        raise RuntimeError('No audio received')
    finally:
        await agent.close()

if __name__ == '__main__':
    try:
        asyncio.run(check())
    except Exception as exc:
        raise SystemExit(f'LIVE_CHECK_FAILED: {type(exc).__name__}') from None
