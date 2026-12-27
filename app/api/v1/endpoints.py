import hashlib
import logging
import tempfile
from pathlib import Path
from fastapi import APIRouter, Depends, HTTPException
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse

from app.schemas.speech import TextToSpeechRequest, TextToSpeechResponse
from app.services.speech import synthesize_speech

from app.core.security import SessionIdentity, dashboard_identity
from app.core.observability import unavailable

router = APIRouter(dependencies=[Depends(dashboard_identity)])
logger = logging.getLogger(__name__)

def speech_directory(identity):
    tenant = hashlib.sha256(identity.merchant_id.encode()).hexdigest()
    directory = Path(tempfile.gettempdir()) / "speaksphere-speech" / tenant
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    return directory.resolve()


@router.post("/speech/synthesize", response_model=TextToSpeechResponse, summary="Text-to-Speech (TTS)")
async def generate_speech(payload: TextToSpeechRequest, identity: SessionIdentity = Depends(dashboard_identity)):
    """
    Synthesize confirmation text or clarification question into an audio file.
    """
    try:
        temp_audio = tempfile.NamedTemporaryFile(delete=False, suffix=".aiff", dir=speech_directory(identity))
        temp_audio.close()
        out_path = await run_in_threadpool(
            synthesize_speech,
            text=payload.text,
            output_audio_path=temp_audio.name,
            voice=payload.voice,
        )
        return TextToSpeechResponse(
            status="success",
            message="Speech audio generated successfully",
            audio_path=out_path,
        )
    except Exception as exc:
        raise unavailable(logger, "dashboard.speech_synthesis", exc) from None

@router.get("/speech/download", summary="Download generated audio")
async def download_speech(audio_path: str, identity: SessionIdentity = Depends(dashboard_identity)):
    p = Path(audio_path).resolve()
    if p.parent != speech_directory(identity) or p.suffix != ".aiff" or not p.is_file():
        raise HTTPException(status_code=404, detail="Audio file not found")
    return FileResponse(p, media_type="audio/aiff", filename=p.name)
