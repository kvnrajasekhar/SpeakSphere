import time
from pathlib import Path
from typing import Dict, Optional, Tuple, Union
from app.schemas.transaction import ProcessedInputPayload
from app.utils.media import compute_payload_fingerprint, detect_mime_type, detect_mime_type_from_bytes

class InputProcessor:
    """
    Stage 2: Input Processing
    - Identifies merchant and message
    - Handles incoming media (voice notes, images, PDFs, text)
    - Prevents duplicate requests (Idempotency check)
    """

    def __init__(self, ttl_seconds: int = 86400, max_entries: int = 4096):
        # In-memory deduplication cache (backend can plug in Redis / DB here)
        self._processed_keys: Dict[str, float] = {}
        self.ttl_seconds = ttl_seconds
        self.max_entries = max_entries

    def _prune_expired(self, now: float) -> None:
        expired = [k for k, exp in self._processed_keys.items() if exp <= now]
        for k in expired:
            del self._processed_keys[k]

    def record_processed(self, idempotency_key: str) -> None:
        now = time.monotonic()
        self._prune_expired(now)
        if idempotency_key not in self._processed_keys and len(self._processed_keys) >= self.max_entries:
            self._processed_keys.pop(next(iter(self._processed_keys)), None)
        self._processed_keys[idempotency_key] = now + self.ttl_seconds

    def process(
        self,
        merchant_id: str,
        message_id: Optional[str] = None,
        raw_text: Optional[str] = None,
        media_path: Optional[Union[str, Path]] = None,
        media_bytes: Optional[bytes] = None,
        mime_type: Optional[str] = None,
        track_duplicates: bool = True,
        defer_record: bool = False,
    ) -> Tuple[ProcessedInputPayload, Optional[bytes], Optional[str]]:
        """
        Process incoming merchant message and return normalized payload.
        """
        if not merchant_id:
            raise ValueError("merchant_id is required.")

        file_bytes = media_bytes
        normalized_input_mime = (mime_type or "").split(";")[0].strip().lower()
        is_missing_or_generic_mime = (
            not normalized_input_mime or normalized_input_mime == "application/octet-stream"
        )

        if media_path:
            p = Path(media_path)
            if p.exists():
                if file_bytes is None:
                    file_bytes = p.read_bytes()
                if is_missing_or_generic_mime:
                    mime_type = detect_mime_type(p, file_bytes=file_bytes)
        elif file_bytes and is_missing_or_generic_mime:
            detected = detect_mime_type_from_bytes(file_bytes)
            if detected:
                mime_type = detected

        # Generate deduplication idempotency key
        idempotency_key = compute_payload_fingerprint(
            merchant_id=merchant_id,
            raw_text=raw_text,
            media_bytes=file_bytes,
            message_id=message_id,
        )

        now = time.monotonic()
        self._prune_expired(now)
        is_dup = track_duplicates and self._processed_keys.get(idempotency_key, 0.0) > now
        if track_duplicates and not is_dup and not defer_record:
            self.record_processed(idempotency_key)

        # Classify input media type
        if file_bytes:
            normalized_mime = (mime_type or "").split(";")[0].strip().lower()
            if "audio" in normalized_mime:
                media_type = "voice"
            elif "image" in normalized_mime:
                media_type = "image"
            elif "pdf" in normalized_mime:
                media_type = "document"
            else:
                media_type = "media"
        else:
            media_type = "text"

        payload = ProcessedInputPayload(
            merchant_id=merchant_id,
            message_id=message_id,
            idempotency_key=idempotency_key,
            is_duplicate=is_dup,
            media_type=media_type,
            media_path=str(media_path) if media_path else None,
            raw_text=raw_text,
        )

        return payload, file_bytes, mime_type
