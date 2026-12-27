"""Signed dashboard sessions; Google subject is the hosted owner identity."""
import hmac
import logging
import re
import secrets
from dataclasses import dataclass
from typing import Literal
from uuid import UUID, uuid4

import psycopg
from psycopg.rows import dict_row
from fastapi import APIRouter, Depends, HTTPException, Request, WebSocket, WebSocketException
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from google.oauth2 import id_token
from google.auth.transport import requests as google_requests
from pydantic import BaseModel, Field
from starlette.middleware.sessions import SessionMiddleware

from config import settings
from app.core.observability import unavailable

router = APIRouter(prefix="/auth", tags=["Session"])
logger = logging.getLogger(__name__)
REVOKED_SESSIONS: set[str] = set()


def _is_session_revoked(session_id: str | None, merchant_id: str | None) -> bool:
    if not session_id:
        return False
    if session_id in REVOKED_SESSIONS:
        return True
    if settings.DATABASE_BACKEND == "postgres" and settings.DATABASE_URL and merchant_id:
        try:
            with psycopg.connect(settings.DATABASE_URL, connect_timeout=3, row_factory=dict_row) as conn:
                conn.execute("SELECT set_config('app.merchant_id', %s, true)", (str(merchant_id),))
                row = conn.execute(
                    "SELECT 1 FROM session_revocations WHERE session_id = %s AND expires_at > now()",
                    (session_id,),
                ).fetchone()
                if row:
                    REVOKED_SESSIONS.add(session_id)
                    return True
        except Exception as exc:
            logger.warning("Session revocation check failed (%s)", type(exc).__name__)
            raise HTTPException(503, "Session verification unavailable") from None
    return False


def _revoke_session(session_id: str | None, merchant_id: str | None) -> None:
    if not session_id:
        return
    REVOKED_SESSIONS.add(session_id)
    if settings.DATABASE_BACKEND == "postgres" and settings.DATABASE_URL and merchant_id:
        try:
            UUID(str(merchant_id))
            with psycopg.connect(settings.DATABASE_URL, connect_timeout=3) as conn:
                conn.execute("SELECT set_config('app.merchant_id', %s, true)", (str(merchant_id),))
                conn.execute(
                    """
                    INSERT INTO session_revocations(session_id, merchant_id, expires_at)
                    VALUES (%s, %s, now() + make_interval(secs => %s))
                    ON CONFLICT (session_id) DO NOTHING
                    """,
                    (session_id, str(merchant_id), settings.DASHBOARD_SESSION_MAX_AGE),
                )
        except Exception as exc:
            logger.warning("Failed to persist session revocation (%s)", type(exc).__name__)
            raise HTTPException(503, "Unable to complete durable logout") from None


def normalize_phone(phone: str) -> str:
    cleaned = re.sub(r"[\s\-\(\)]", "", (phone or "").strip())
    if re.fullmatch(r"[6-9]\d{9}", cleaned):
        cleaned = f"+91{cleaned}"
    elif re.fullmatch(r"0[6-9]\d{9}", cleaned):
        cleaned = f"+91{cleaned[1:]}"
    elif not cleaned.startswith("+") and cleaned.startswith("91") and len(cleaned) == 12:
        cleaned = f"+{cleaned}"
    if not re.fullmatch(r"\+[1-9]\d{7,14}", cleaned):
        raise ValueError("Enter a valid contact phone with country code, or leave it blank.")
    return cleaned


@dataclass(frozen=True)
class SessionIdentity:
    merchant_id: str


def _same(a, b):
    return isinstance(a, str) and isinstance(b, str) and hmac.compare_digest(a.encode(), b.encode())


def _origin(request, *, required=False):
    origin = request.headers.get("origin")
    if (required and not origin) or (origin and origin not in settings.TRUSTED_ORIGINS):
        raise HTTPException(403, "Untrusted origin")


def _session_identity(connection):
    if (connection.session.get("auth_provider") not in ("google", "development")
            or (settings.is_production and connection.session.get("auth_provider") == "development")):
        raise HTTPException(401, "Authentication required")
    merchant = connection.session.get("merchant_id")
    if not merchant or connection.session.get("needs_onboarding"):
        raise HTTPException(401, "Authentication required")
    if settings.DATABASE_BACKEND == "postgres" and settings.is_production:
        try:
            UUID(str(merchant))
        except ValueError:
            raise HTTPException(401, "Invalid session merchant ID")
    if any(value != merchant for value in connection.query_params.getlist("merchant_id")):
        raise HTTPException(403, "Merchant access denied")
    if _is_session_revoked(connection.session.get("session_id"), merchant):
        raise HTTPException(401, "Session has been revoked")
    return SessionIdentity(merchant)


def _csrf(request):
    _origin(request)
    if not _same(request.headers.get("x-csrf-token"), request.session.get("csrf_token")):
        raise HTTPException(403, "Invalid CSRF token")


def dashboard_identity(request: Request) -> SessionIdentity:
    identity = _session_identity(request)
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        _csrf(request)
    request.state.projection_merchant_id = identity.merchant_id
    return identity


def dashboard_websocket_identity(websocket: WebSocket) -> SessionIdentity:
    """Use as a dependency before accepting any dashboard WebSocket."""
    try:
        # Browser WebSockets cannot send the CSRF header; require an exact Origin.
        _origin(websocket, required=True)
        return _session_identity(websocket)
    except HTTPException as exc:
        raise WebSocketException(code=1008, reason=exc.detail) from None


def require_service(request: Request):
    configured = settings.INTERNAL_SEND_TOKEN
    if len(configured) < 32 or not _same(request.headers.get("authorization"), f"Bearer {configured}"):
        raise HTTPException(401, "Service authentication required")


class Preferences(BaseModel):
    preferred_language: str = Field(default="en", pattern=r"^[a-z]{2,3}(?:-[A-Z]{2})?$", max_length=6)
    script_preference: str = Field(default="Latin", pattern=r"^[A-Za-z][A-Za-z -]{0,39}$")


class LoginRequest(Preferences):
    username: str = Field(max_length=120)
    password: str = Field(max_length=1024)


class GoogleLoginRequest(Preferences):
    credential: str = Field(min_length=1, max_length=16384)


class GoogleOwner(BaseModel):
    sub: str = Field(min_length=1, max_length=255)
    email: str = Field(min_length=1, max_length=320)
    email_verified: Literal[True]
    name: str = Field(default="", max_length=120)
    picture: str = Field(default="", max_length=512)


class OnboardRequest(Preferences):
    name: str = Field(min_length=1, max_length=120)
    phone_number: str | None = Field(default=None, max_length=40)
    business_name: str = Field(min_length=1, max_length=150)


class SessionResponse(Preferences):
    merchant_id: str = ""
    csrf_token: str
    email: str = ""
    name: str = ""
    business_name: str = ""
    picture: str = ""
    phone_number: str = ""
    needs_onboarding: bool = False
    auth_provider: Literal["google", "development"]


ONBOARDING_LANGUAGES = {"en": "Latin", "hi": "Devanagari", "te": "Telugu", "ta": "Tamil"}


class OnboardingStep(BaseModel):
    model_config = {"extra": "forbid"}
    step: Literal["language", "name", "business_name", "phone_number"]
    value: str = Field(max_length=150)


class OnboardingProgress(Preferences):
    step: Literal["language", "sign_in", "name", "business_name", "phone_number", "complete"]
    name: str = ""
    business_name: str = ""
    phone_number: str = ""
    csrf_token: str
    session: SessionResponse | None = None


def _onboarding_progress(request):
    state = request.session
    draft = state.get("onboarding_draft", {})
    if state.get("auth_provider") in ("google", "development") and state.get("merchant_id") and not state.get("needs_onboarding"):
        step = "complete"
    elif not draft.get("preferred_language"):
        step = "language"
    elif not state.get("google_sub"):
        step = "sign_in"
    elif not draft.get("name"):
        step = "name"
    elif not draft.get("business_name"):
        step = "business_name"
    else:
        step = "phone_number"
    return OnboardingProgress(
        step=step, csrf_token=state["csrf_token"], name=draft.get("name", ""),
        business_name=draft.get("business_name", ""), phone_number=draft.get("phone_number", ""),
        preferred_language=state.get("preferred_language", "en"),
        script_preference=state.get("script_preference", "Latin"),
        session=_session_response(request) if step == "complete" else None,
    )


@router.get("/onboarding", response_model=OnboardingProgress)
def onboarding_progress(request: Request):
    if settings.is_production and request.session.get("auth_provider") == "development":
        raise HTTPException(401, "Authentication required")
    request.session.setdefault("csrf_token", secrets.token_urlsafe(32))
    return _onboarding_progress(request)


@router.post("/onboarding", response_model=OnboardingProgress)
def save_onboarding_step(payload: OnboardingStep, request: Request):
    _csrf(request)
    current = _onboarding_progress(request).step
    if current == "complete" and payload.step == "phone_number" and request.session.get("auth_provider") == "google":
        try:
            phone = normalize_phone(payload.value) if payload.value.strip() else ""
        except ValueError:
            phone = None
        if phone == request.session.get("phone_number", ""):
            return _onboarding_progress(request)
    order = ["language", "sign_in", "name", "business_name", "phone_number", "complete"]
    if current == "complete" or order.index(payload.step) > order.index(current):
        raise HTTPException(409, "Complete the current onboarding step first")
    if payload.step != "language" and (not request.session.get("google_sub")
            or request.session.get("auth_provider") != "google"):
        raise HTTPException(401, "Sign in with Google first")
    draft = dict(request.session.get("onboarding_draft", {}))
    value = payload.value.strip()
    if payload.step == "language":
        if value not in ONBOARDING_LANGUAGES:
            raise HTTPException(422, "Unsupported onboarding language")
        draft["preferred_language"] = value
        request.session.update(preferred_language=value, script_preference=ONBOARDING_LANGUAGES[value])
    elif payload.step in ("name", "business_name"):
        if not value or len(value) > (120 if payload.step == "name" else 150):
            raise HTTPException(422, "Enter a valid name")
        draft[payload.step] = value
    else:
        try:
            draft["phone_number"] = normalize_phone(value) if value else ""
        except ValueError:
            raise HTTPException(422, "Enter a valid contact phone or skip this step") from None
    request.session["onboarding_draft"] = draft
    if payload.step == "phone_number":
        onboard(OnboardRequest(name=draft["name"], business_name=draft["business_name"],
            phone_number=draft["phone_number"], preferred_language=request.session["preferred_language"],
            script_preference=request.session["script_preference"]), request)
    return _onboarding_progress(request)


def _session_response(request):
    state = request.session
    return SessionResponse(
        merchant_id=state.get("merchant_id", ""), csrf_token=state["csrf_token"],
        email=state.get("user_email", ""), name=state.get("user_name", ""),
        business_name=state.get("business_name", ""), picture=state.get("picture", ""),
        phone_number=state.get("phone_number", ""), needs_onboarding=state.get("needs_onboarding", False),
        preferred_language=state.get("preferred_language", "en"),
        script_preference=state.get("script_preference", "Latin"), auth_provider=state["auth_provider"],
    )


def _account_connection():
    if settings.DATABASE_BACKEND != "postgres" or not settings.DATABASE_URL:
        raise HTTPException(503, "Merchant account service unavailable")
    return psycopg.connect(settings.DATABASE_URL, connect_timeout=5, row_factory=dict_row)


@router.get("/config")
def auth_config():
    return {"google_client_id": settings.GOOGLE_CLIENT_ID or "", "auth_mode": "google",
            "development_login_enabled": not settings.is_production and bool(settings.DASHBOARD_DEMO_PASSWORD)}


@router.post("/google", response_model=SessionResponse)
def google_login(payload: GoogleLoginRequest, request: Request):
    _origin(request)
    if not settings.GOOGLE_CLIENT_ID:
        raise HTTPException(503, "Google sign-in is not configured")
    try:
        claims = GoogleOwner.model_validate(id_token.verify_oauth2_token(
            payload.credential, google_requests.Request(), settings.GOOGLE_CLIENT_ID)).model_dump()
        subject, email = claims.get("sub"), claims.get("email")
        if (not isinstance(subject, str) or not subject.strip() or len(subject) > 255
                or not isinstance(email, str) or not email.strip() or len(email) > 320
                or claims.get("email_verified") is not True):
            raise ValueError("Invalid Google identity claims")
    except Exception:
        raise HTTPException(401, "Google authentication failed") from None
    try:
        with _account_connection() as conn:
            conn.execute("SELECT set_config('app.google_sub_lookup', %s, true)", (subject,))
            row = conn.execute("SELECT * FROM merchants WHERE google_sub=%s AND is_approved", (subject,)).fetchone()
            if row:
                conn.execute("SELECT set_config('app.merchant_id', %s, true)", (str(row["id"]),))
                conn.execute("UPDATE merchants SET owner_email=%s WHERE id=%s", (email, row["id"]))
    except HTTPException:
        raise
    except Exception as exc:
        raise unavailable(logger, "auth.merchant_lookup", exc, "Merchant account lookup unavailable") from None
    # Keep only this owner's draft when Google sign-in is retried; language is safe across accounts.
    draft = dict(request.session.get("onboarding_draft", {}))
    if request.session.get("google_sub") != subject:
        draft = {"preferred_language": draft["preferred_language"]} if draft.get("preferred_language") else {}
    selected_language = draft.get("preferred_language", payload.preferred_language)
    request.session.clear()
    request.session.update(
        session_id=str(uuid4()),
        google_sub=subject, auth_provider="google", merchant_id=str(row["id"]) if row else "",
        user_email=email, user_name=(row.get("owner_name") if row else None) or claims.get("name") or email.split("@")[0],
        business_name=row["business_name"] if row else "", picture=claims.get("picture") or "",
        phone_number=(row["phone_e164"] or "") if row else "", needs_onboarding=row is None,
        preferred_language=row["preferred_language"] if row else selected_language,
        script_preference=row["script_preference"] if row else ONBOARDING_LANGUAGES.get(selected_language, payload.script_preference),
        onboarding_draft=draft if row is None else {},
        csrf_token=secrets.token_urlsafe(32),
    )
    return _session_response(request)


@router.post("/onboard", response_model=SessionResponse)
def onboard(payload: OnboardRequest, request: Request):
    if not request.session.get("google_sub") or request.session.get("auth_provider") != "google":
        raise HTTPException(401, "Sign in with Google first")
    _csrf(request)
    clean_name, clean_biz = payload.name.strip(), payload.business_name.strip()
    if not clean_name or not clean_biz:
        raise HTTPException(400, "Owner and business names are required")
    try:
        phone = normalize_phone(payload.phone_number) if payload.phone_number and payload.phone_number.strip() else None
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from None
    subject = request.session["google_sub"]
    try:
        with _account_connection() as conn:
            conn.execute("SELECT set_config('app.google_sub_lookup', %s, true)", (subject,))
            existing = conn.execute("SELECT * FROM merchants WHERE google_sub=%s AND is_approved", (subject,)).fetchone()
            merchant_id = str(existing["id"]) if existing else str(uuid4())
            conn.execute("SELECT set_config('app.merchant_id', %s, true)", (merchant_id,))
            if existing:
                conn.execute("""UPDATE merchants SET owner_name=%s, business_name=%s, phone_e164=%s,
                    preferred_language=%s, script_preference=%s WHERE id=%s AND google_sub=%s""",
                    (clean_name, clean_biz, phone, payload.preferred_language, payload.script_preference, merchant_id, subject))
            else:
                conn.execute("""INSERT INTO merchants
                    (id,google_sub,owner_email,owner_name,business_name,phone_e164,is_approved,preferred_language,script_preference,stock_policy)
                    VALUES(%s,%s,%s,%s,%s,%s,true,%s,%s,'WARN_ALLOW')""",
                    (merchant_id, subject, request.session["user_email"], clean_name, clean_biz,
                     phone, payload.preferred_language, payload.script_preference))
    except psycopg.errors.UniqueViolation:
        raise HTTPException(409, "Account or contact already registered. Sign in again or use a different contact.") from None
    except HTTPException:
        raise
    except Exception as exc:
        raise unavailable(logger, "auth.merchant_onboarding", exc, "Merchant setup unavailable") from None
    request.session.update(merchant_id=merchant_id, user_name=clean_name, business_name=clean_biz,
        phone_number=phone or "", needs_onboarding=False, preferred_language=payload.preferred_language,
        script_preference=payload.script_preference)
    request.session.pop("onboarding_draft", None)
    return _session_response(request)


@router.post("/login", response_model=SessionResponse)
def login(payload: LoginRequest, request: Request):
    _origin(request)
    if settings.is_production:
        raise HTTPException(403, "Development login is disabled")
    if (not settings.DASHBOARD_DEMO_PASSWORD
            or not _same(payload.username, settings.DASHBOARD_DEMO_USERNAME)
            or not _same(payload.password, settings.DASHBOARD_DEMO_PASSWORD)):
        raise HTTPException(401, "Invalid credentials")
    language = request.session.get("onboarding_draft", {}).get("preferred_language", payload.preferred_language)
    request.session.clear()
    request.session.update(
        session_id=str(uuid4()),
        merchant_id=settings.DASHBOARD_DEMO_MERCHANT_ID or "00000000-0000-0000-0000-000000000001",
        auth_provider="development", user_email="demo@speaksphere.com", user_name=payload.username,
        business_name="Sri Balaji Textiles", needs_onboarding=False, csrf_token=secrets.token_urlsafe(32),
        preferred_language=language, script_preference=ONBOARDING_LANGUAGES.get(language, payload.script_preference))
    return _session_response(request)


@router.get("/session", response_model=SessionResponse)
def session(request: Request):
    if not request.session.get("auth_provider") or not request.session.get("csrf_token"):
        raise HTTPException(401, "Authentication required")
    if settings.is_production and request.session.get("auth_provider") != "google":
        raise HTTPException(401, "Authentication required")
    return _session_response(request)


@router.get("/settings", response_model=Preferences)
def get_preferences(request: Request, identity: SessionIdentity = Depends(dashboard_identity)):
    if request.session.get("auth_provider") == "development":
        return _session_response(request)
    with _account_connection() as conn:
        conn.execute("SELECT set_config('app.merchant_id', %s, true)", (identity.merchant_id,))
        row = conn.execute("SELECT preferred_language,script_preference FROM merchants WHERE id=%s AND is_approved", (identity.merchant_id,)).fetchone()
    if not row:
        raise HTTPException(401, "Account unavailable")
    request.session.update(row)
    return Preferences(**row)


@router.post("/settings", response_model=Preferences)
def set_preferences(payload: Preferences, request: Request, identity: SessionIdentity = Depends(dashboard_identity)):
    if request.session.get("auth_provider") != "development":
        with _account_connection() as conn:
            conn.execute("SELECT set_config('app.merchant_id', %s, true)", (identity.merchant_id,))
            updated = conn.execute("UPDATE merchants SET preferred_language=%s,script_preference=%s WHERE id=%s AND is_approved",
                (payload.preferred_language, payload.script_preference, identity.merchant_id))
            if not updated.rowcount:
                raise HTTPException(401, "Account unavailable")
    request.session.update(payload.model_dump())
    return payload


@router.post("/logout")
def logout(request: Request):
    # Incomplete onboarding sessions must also be able to sign out.
    if not request.session.get("csrf_token"):
        raise HTTPException(401, "Authentication required")
    _csrf(request)
    _revoke_session(request.session.get("session_id"), request.session.get("merchant_id"))
    request.session.clear()
    return {"status": "logged_out"}


class NoQueryAccessLog(logging.Filter):
    def filter(self, record):
        if isinstance(record.args, tuple) and len(record.args) == 5:
            args = list(record.args)
            args[2] = str(args[2]).partition("?")[0]
            record.args = tuple(args)
        return True


def install_security(app):
    if settings.is_production and len(settings.DASHBOARD_SESSION_SECRET) < 32:
        raise ValueError("Production requires a stable DASHBOARD_SESSION_SECRET of at least 32 characters")
    logging.getLogger("uvicorn.access").addFilter(NoQueryAccessLog())
    logging.getLogger("httpx").setLevel(logging.WARNING)
    same_site = "strict" if (not settings.GOOGLE_CLIENT_ID and not settings.is_production) else "lax"
    app.add_middleware(SessionMiddleware,
        secret_key=settings.DASHBOARD_SESSION_SECRET or secrets.token_urlsafe(48),
        session_cookie="speaksphere_session", max_age=settings.DASHBOARD_SESSION_MAX_AGE,
        same_site=same_site, https_only=settings.is_production)
    app.add_middleware(CORSMiddleware, allow_origins=settings.TRUSTED_ORIGINS,
        allow_credentials=True, allow_methods=["GET", "POST", "PATCH"],
        allow_headers=["Content-Type", "X-CSRF-Token", "Authorization"])

    _ERROR_CODES = {
        400: "BAD_REQUEST",
        401: "UNAUTHORIZED",
        403: "FORBIDDEN",
        404: "NOT_FOUND",
        409: "CONFLICT",
        422: "VALIDATION_ERROR",
        503: "SERVICE_UNAVAILABLE",
    }

    @app.exception_handler(HTTPException)
    async def http_error(request, exc):
        code = _ERROR_CODES.get(exc.status_code, "HTTP_ERROR")
        detail = exc.detail if exc.detail else "Request failed"
        message = detail.get("message", "Request failed") if isinstance(detail, dict) else str(detail)
        return JSONResponse(
            status_code=exc.status_code,
            content={"detail": detail, "error": {"code": code, "message": message}},
            headers=exc.headers,
        )

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request, exc):
        return JSONResponse(
            status_code=422,
            content={"detail": "Invalid request", "error": {"code": "VALIDATION_ERROR", "message": "Invalid request"}},
        )

    @app.exception_handler(Exception)
    async def internal_error(request, exc):
        logging.error("Internal service error: %s", exc, exc_info=True)
        return JSONResponse(
            status_code=500,
            content={"detail": "Internal service error", "error": {"code": "INTERNAL_ERROR", "message": "Internal service error"}},
        )
