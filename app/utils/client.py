import os
from pathlib import Path
from google import genai
from google.genai import types

# The application already tries an alternate model when extraction fails.
INTERACTIVE_MODEL_HTTP_OPTIONS = types.HttpOptions(
    timeout=10000, retry_options=types.HttpRetryOptions(attempts=1),
)

def load_env():
    """Find and load .env file from project root or parent directories."""
    current = Path(__file__).resolve().parent
    for parent in [current, *current.parents]:
        env_file = parent / ".env"
        if env_file.exists():
            with open(env_file, "r", encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if line and not line.startswith("#") and "=" in line:
                        k, v = line.split("=", 1)
                        os.environ.setdefault(k.strip(), v.strip().strip("\"'"))
            break

def get_genai_client(api_version: str | None = None) -> genai.Client:
    """Return an authenticated Gemini Client (Vertex AI when GOOGLE_GENAI_USE_VERTEXAI=true)."""
    load_env()
    if os.getenv("GOOGLE_GENAI_USE_VERTEXAI", "").lower() == "true":
        from config import settings
        project = os.getenv("GOOGLE_CLOUD_PROJECT") or settings.GCP_PROJECT_ID
        location = os.getenv("GEMINI_VERTEX_LOCATION") or os.getenv("GOOGLE_CLOUD_LOCATION") or settings.GCP_REGION
        kwargs: dict = {"vertexai": True, "project": project, "location": location}
        if api_version:
            kwargs["http_options"] = {"api_version": api_version}
        return genai.Client(**kwargs)
    return genai.Client(http_options={"api_version": api_version or "v1beta"})
