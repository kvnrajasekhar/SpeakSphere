import os
from pathlib import Path

class Settings:
    PROJECT_NAME: str = "SpeakSphere"
    VERSION: str = "1.1.0"
    API_V1_STR: str = "/api/v1"
    
    # Model preferences: Vertex AI (asia-south1) uses 2.5; AI Studio API keys use 3.5.
    _USE_VERTEXAI: bool = os.getenv("GOOGLE_GENAI_USE_VERTEXAI", "").lower() == "true"
    DEFAULT_MODEL: str = os.getenv(
        "GEMINI_MODEL",
        "gemini-2.5-flash" if _USE_VERTEXAI else "gemini-3.5-flash",
    )
    FALLBACK_MODEL: str = os.getenv(
        "GEMINI_FALLBACK_MODEL",
        "gemini-2.5-flash-lite" if _USE_VERTEXAI else "gemini-3.5-flash-lite",
    )
    
    # Project paths
    BASE_DIR: Path = Path(__file__).resolve().parent.parent.parent

settings = Settings()
