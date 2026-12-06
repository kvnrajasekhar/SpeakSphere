import os
from pathlib import Path
from config import settings as runtime_settings

class Settings:
    PROJECT_NAME: str = "SpeakSphere"
    VERSION: str = "1.1.0"
    API_V1_STR: str = "/api/v1"
    
    # Model preferences
    DEFAULT_MODEL: str = os.getenv("GEMINI_MODEL") or runtime_settings.EXTRACTOR_MODEL
    FALLBACK_MODEL: str = os.getenv("GEMINI_FALLBACK_MODEL", "gemini-3.5-flash-lite")
    
    # Project paths
    BASE_DIR: Path = Path(__file__).resolve().parent.parent.parent

settings = Settings()
