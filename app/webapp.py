# app/webapp.py

import os
import re
import asyncio
import logging
import base64
import hashlib
import hmac
import json
import secrets
import time
from collections import Counter
from datetime import datetime, timezone, timedelta
from typing import Optional, Dict, Any, List

from fastapi import FastAPI, Depends, HTTPException, Header, status, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field
from notion_client.errors import APIResponseError, RequestTimeoutError

from app.config import (
    BOT_TOKEN,
    ADMIN_USERS,
    NOTION_DBID_LIFE_TRACKER,
    NOTION_DBID_HABITS,
    NOTION_DBID_QURAN,
    WEB_LOGIN_USERNAME,
    WEB_LOGIN_PASSWORD,
    WEB_LOGIN_PASSWORD_HASH,
    WEB_SESSION_SECRET,
    WEB_SESSION_DAYS,
    WEB_COOKIE_SECURE,
    WEB_CREDENTIALS_FILE,
    WEB_SESSION_SECRET_FILE,
    ALLOWED_HOSTS,
)
from app.services.auth_service import (
    is_user_registered,
    get_user_role,
    has_permission,
    get_all_users,
    add_or_update_user,
    remove_user,
    PERM_ADD_TIME,
    PERM_VIEW_REPORTS,
    PERM_ADMIN
)
from app.services.notion_service import (
    _notion_failure_scope,
    LIFE_TRACKER_TYPES,
    TYPE_MODE_MAPPING,
    TYPE_EMOJIS,
    MODE_EMOJIS,
    add_life_tracker_entry,
    update_life_tracker_entry,
    query_life_tracker_entries,
    query_habit_history,
    get_or_create_habit_day,
    update_habit_entry,
    bulk_update_all_habits,
    batch_update_habit_dict,
    update_habit_notes,
    update_habit_gratitude,
    update_habit_quran_detail,
    update_habit_book_detail,
    archive_notion_page,
    reset_habit_day,
    parse_existing_gratitude_log,
    HABIT_ITEMS,
    HABIT_DESCRIPTIONS,
    HABIT_LEVELS,
    get_persian_cheerleader,
    get_or_create_salah_day,
    PRAYER_KEYS,
    apply_salah_template,
    update_salah_prayer_status,
    bulk_update_salah_prayer_statuses,
    bulk_mark_salah_ada,
    bulk_mark_salah_reset,
    bulk_mark_salah_range_ada,
    set_salah_day_locked,
    update_salah_notes,
    add_quran_reading_entry,
    query_quran_entries,
    query_salah_entries,
    get_spiritual_report,
)
from app.services.date_helper import format_jalali_full_display, get_preset_date_range
from app.services.insights_service import calculate_habit_insights
from app.services.habit_analytics_service import calculate_habit_streaks, calculate_consistency_matrix
from app.services.reminder_settings_service import delete_reminder, list_reminders, save_reminder
from app.services.scheduler_service import refresh_reminder_jobs
from app.services import state_store, prayer_template
from app.services.notes_service import (
    archive_note,
    create_note,
    get_note_detail,
    get_notes_schema,
    query_notes,
    update_note_tag,
    update_note_options,
    update_note,
)

from aiogram.utils.web_app import safe_parse_webapp_init_data

app = FastAPI(title="NotionYar Web & Telegram API", version="3.0.0")
logger = logging.getLogger(__name__)
SESSION_COOKIE_NAME = "notionyar_session"
_login_attempts: Dict[str, List[float]] = {}
_seed_password_hash_cache: Optional[str] = None
_runtime_web_session_secret: Optional[str] = None


# Enable CORS
cors_origins = [
    origin.strip()
    for origin in os.getenv("CORS_ORIGINS", "").split(",")
    if origin.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_credentials=bool(cors_origins),
    allow_methods=["*"],
    allow_headers=["*"],
)
if ALLOWED_HOSTS:
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=ALLOWED_HOSTS)


def _mutation_error_info(error: Exception) -> tuple[int, str]:
    if isinstance(error, APIResponseError):
        detail = f"نوشن درخواست را رد کرد: {str(error)[:280]} (کد {error.code})"
        status_code = 503 if error.status == 429 or error.status >= 500 else 424 if error.status in {401, 403, 404} else 422
    elif isinstance(error, RequestTimeoutError):
        detail = "پاسخ نوشن به‌موقع نرسید؛ درخواست هنوز تأیید نشده است."
        status_code = 503
    else:
        detail = f"خطای {type(error).__name__}: {str(error)[:220] or 'علت در گزارش سرور ثبت شد.'}"
        status_code = 500
    return status_code, detail


def _mutation_error_response(error: Exception) -> JSONResponse:
    status_code, detail = _mutation_error_info(error)
    return JSONResponse({"detail": detail}, status_code=status_code)


@app.middleware("http")
async def explain_mutation_failures(request: Request, call_next):
    failure_scope: Dict[str, Exception] = {}
    token = _notion_failure_scope.set(failure_scope)
    try:
        response = await call_next(request)
        if failure_scope.get("error") and response.status_code >= 400 and request.method in {"POST", "PUT", "PATCH", "DELETE"}:
            logger.error("Notion mutation failed: %s %s: %s", request.method, request.url.path, failure_scope["error"])
            return _mutation_error_response(failure_scope["error"])
        return response
    except Exception as error:
        if not request.url.path.startswith("/api/") or request.method not in {"POST", "PUT", "PATCH", "DELETE"}:
            raise
        logger.exception("Mutation failed: %s %s", request.method, request.url.path)
        return _mutation_error_response(error)
    finally:
        _notion_failure_scope.reset(token)


# ==========================================
# 🔐 AUTHENTICATION & DEPENDENCY
# ==========================================

def _seed_web_credentials() -> Optional[Dict[str, Any]]:
    global _seed_password_hash_cache
    password_hash = WEB_LOGIN_PASSWORD_HASH
    if not password_hash and WEB_LOGIN_PASSWORD:
        if not _seed_password_hash_cache:
            _seed_password_hash_cache = _hash_web_password(WEB_LOGIN_PASSWORD)
        password_hash = _seed_password_hash_cache
    if not WEB_LOGIN_USERNAME or not password_hash:
        return None
    return {
        "username": WEB_LOGIN_USERNAME,
        "password_hash": password_hash,
        "session_version": 1,
    }


def _hash_web_password(password: str) -> str:
    iterations = 600_000
    salt = os.urandom(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations)
    return "$".join([
        "pbkdf2_sha256",
        str(iterations),
        base64.urlsafe_b64encode(salt).decode("ascii"),
        base64.urlsafe_b64encode(digest).decode("ascii"),
    ])


WEB_CREDENTIALS_STATE_KEY = "web_credentials"
WEB_SESSION_SECRET_STATE_KEY = "web_session_secret"


def _load_web_credentials_from_file() -> Optional[Dict[str, Any]]:
    if WEB_CREDENTIALS_FILE and os.path.exists(WEB_CREDENTIALS_FILE):
        try:
            with open(WEB_CREDENTIALS_FILE, "r", encoding="utf-8") as credentials_file:
                stored = json.load(credentials_file)
            if stored.get("username") and stored.get("password_hash"):
                return {
                    "username": str(stored["username"]),
                    "password_hash": str(stored["password_hash"]),
                    "session_version": int(stored.get("session_version", 1)),
                }
        except (OSError, ValueError, TypeError, json.JSONDecodeError) as error:
            logger.error("Could not read web credentials file: %s", error)
    return None


def _load_web_credentials() -> Optional[Dict[str, Any]]:
    if state_store.is_db_configured():
        try:
            stored = state_store.get_json(WEB_CREDENTIALS_STATE_KEY)
            if isinstance(stored, dict) and stored.get("username") and stored.get("password_hash"):
                return {
                    "username": str(stored["username"]),
                    "password_hash": str(stored["password_hash"]),
                    "session_version": int(stored.get("session_version", 1)),
                }
            # First run on DB: seed from existing legacy volume file if present.
            legacy = _load_web_credentials_from_file()
            if legacy:
                state_store.set_json(
                    WEB_CREDENTIALS_STATE_KEY,
                    {
                        **legacy,
                        "updated_at": datetime.now(timezone.utc).isoformat(),
                    },
                )
                return legacy
        except Exception as error:
            logger.error("Could not load web credentials from PostgreSQL: %s", error)
            legacy = _load_web_credentials_from_file()
            if legacy:
                return legacy
        return _seed_web_credentials()

    return _load_web_credentials_from_file() or _seed_web_credentials()


def _save_web_credentials(username: str, password_hash: str, session_version: int) -> None:
    payload = {
        "username": username,
        "password_hash": password_hash,
        "session_version": session_version,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    if state_store.is_db_configured():
        try:
            state_store.set_json(WEB_CREDENTIALS_STATE_KEY, payload)
        except Exception as error:
            raise OSError(f"Could not save web credentials to PostgreSQL: {error}") from error
        return

    if not WEB_CREDENTIALS_FILE:
        raise OSError("WEB_CREDENTIALS_FILE is not configured")
    directory = os.path.dirname(os.path.abspath(WEB_CREDENTIALS_FILE))
    os.makedirs(directory, exist_ok=True)
    temporary_path = f"{WEB_CREDENTIALS_FILE}.tmp"
    with open(temporary_path, "w", encoding="utf-8") as credentials_file:
        json.dump(payload, credentials_file, ensure_ascii=False, indent=2)
    os.replace(temporary_path, WEB_CREDENTIALS_FILE)
    try:
        os.chmod(WEB_CREDENTIALS_FILE, 0o600)
    except OSError:
        pass


def _read_web_session_secret_from_file() -> Optional[str]:
    if WEB_SESSION_SECRET_FILE and os.path.exists(WEB_SESSION_SECRET_FILE):
        try:
            with open(WEB_SESSION_SECRET_FILE, "r", encoding="utf-8") as secret_file:
                stored = secret_file.read().strip()
            if len(stored) >= 32:
                return stored
        except OSError as error:
            logger.warning("Could not read web session secret file: %s", error)
    return None


def _get_web_session_secret() -> str:
    """Return a persistent signing key, generating one when Railway has not set it."""
    global _runtime_web_session_secret
    configured = WEB_SESSION_SECRET.strip()
    if len(configured) >= 32:
        return configured
    if _runtime_web_session_secret:
        return _runtime_web_session_secret

    if state_store.is_db_configured():
        try:
            stored = state_store.get_json(WEB_SESSION_SECRET_STATE_KEY)
            if isinstance(stored, dict):
                secret_val = str(stored.get("secret") or "").strip()
                if len(secret_val) >= 32:
                    _runtime_web_session_secret = secret_val
                    return secret_val

            legacy = _read_web_session_secret_from_file()
            secret_to_save = legacy or secrets.token_urlsafe(48)
            _runtime_web_session_secret = secret_to_save
            state_store.set_json(WEB_SESSION_SECRET_STATE_KEY, {"secret": secret_to_save})
            return secret_to_save
        except Exception as error:
            logger.warning("Could not load or persist web session secret in PostgreSQL: %s", error)

    legacy = _read_web_session_secret_from_file()
    if legacy:
        _runtime_web_session_secret = legacy
        return legacy

    generated = secrets.token_urlsafe(48)
    _runtime_web_session_secret = generated
    if WEB_SESSION_SECRET_FILE:
        try:
            directory = os.path.dirname(os.path.abspath(WEB_SESSION_SECRET_FILE))
            os.makedirs(directory, exist_ok=True)
            temporary_path = f"{WEB_SESSION_SECRET_FILE}.tmp"
            with open(temporary_path, "w", encoding="utf-8") as secret_file:
                secret_file.write(generated)
            os.replace(temporary_path, WEB_SESSION_SECRET_FILE)
            try:
                os.chmod(WEB_SESSION_SECRET_FILE, 0o600)
            except OSError:
                pass
        except OSError as error:
            logger.warning("Could not persist generated web session secret: %s", error)
    return generated


def _web_login_is_configured() -> bool:
    return bool(_load_web_credentials() and len(_get_web_session_secret()) >= 32)


def _verify_web_password(password: str, credentials: Optional[Dict[str, Any]] = None) -> bool:
    credentials = credentials or _load_web_credentials()
    password_hash = credentials.get("password_hash", "") if credentials else ""
    if password_hash:
        try:
            algorithm, iterations_raw, salt_raw, digest_raw = password_hash.split("$", 3)
            if algorithm != "pbkdf2_sha256":
                return False
            iterations = int(iterations_raw)
            salt = base64.urlsafe_b64decode(salt_raw.encode("ascii"))
            expected = base64.urlsafe_b64decode(digest_raw.encode("ascii"))
            actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations)
            return hmac.compare_digest(actual, expected)
        except (ValueError, TypeError):
            return False
    return False


def _create_web_session(username: str) -> str:
    credentials = _load_web_credentials() or {}
    payload = {
        "sub": username,
        "exp": int(time.time()) + (WEB_SESSION_DAYS * 86400),
        "ver": int(credentials.get("session_version", 1)),
    }
    encoded = base64.urlsafe_b64encode(
        json.dumps(payload, separators=(",", ":")).encode("utf-8")
    ).decode("ascii").rstrip("=")
    signature = hmac.new(
        _get_web_session_secret().encode("utf-8"),
        encoded.encode("ascii"),
        hashlib.sha256,
    ).hexdigest()
    return f"{encoded}.{signature}"


def _verify_web_session(token: Optional[str]) -> Optional[str]:
    if not token or not _web_login_is_configured():
        return None
    try:
        encoded, signature = token.rsplit(".", 1)
        expected = hmac.new(
            _get_web_session_secret().encode("utf-8"),
            encoded.encode("ascii"),
            hashlib.sha256,
        ).hexdigest()
        if not hmac.compare_digest(signature, expected):
            return None
        padding = "=" * (-len(encoded) % 4)
        payload = json.loads(base64.urlsafe_b64decode(encoded + padding))
        if int(payload.get("exp", 0)) < int(time.time()):
            return None
        credentials = _load_web_credentials()
        if not credentials:
            return None
        username = str(payload.get("sub", ""))
        version_matches = int(payload.get("ver", 0)) == int(credentials.get("session_version", 1))
        username_matches = hmac.compare_digest(username, str(credentials["username"]))
        return username if version_matches and username_matches else None
    except (ValueError, TypeError, json.JSONDecodeError):
        return None


def get_web_auth_status() -> Dict[str, Any]:
    """Expose non-sensitive web login status to the Telegram admin panel."""
    credentials = _load_web_credentials()
    return {
        "configured": bool(credentials and len(_get_web_session_secret()) >= 32),
        "username": credentials.get("username", "") if credentials else "",
    }


def configure_web_credentials(username: str, password: str) -> None:
    """Create or replace web credentials from a trusted Telegram admin flow."""
    username = username.strip()
    if len(username) < 3 or len(username) > 64 or any(char.isspace() for char in username):
        raise ValueError("نام کاربری باید بین ۳ تا ۶۴ کاراکتر و بدون فاصله باشد.")
    if len(password) < 8:
        raise ValueError("رمز عبور باید حداقل ۸ کاراکتر باشد.")
    current = _load_web_credentials() or {}
    _get_web_session_secret()
    _save_web_credentials(username, _hash_web_password(password), int(current.get("session_version", 0)) + 1)


def _web_admin_user(username: str) -> Dict[str, Any]:
    return {
        "id": ADMIN_USERS[0] if ADMIN_USERS else 0,
        "first_name": username,
        "last_name": "",
        "username": username,
        "role": "admin",
        "can_add_time": False,
        "can_view_reports": True,
        "is_admin": True,
        "auth_source": "web",
    }


def _check_login_rate_limit(client_key: str) -> None:
    now = time.time()
    recent = [attempt for attempt in _login_attempts.get(client_key, []) if now - attempt < 600]
    if len(recent) >= 5:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="تعداد تلاش‌های ورود بیش از حد مجاز است. کمی بعد دوباره تلاش کنید.",
        )
    recent.append(now)
    _login_attempts[client_key] = recent


async def get_current_user(
    request: Request,
    x_telegram_init_data: Optional[str] = Header(None, alias="X-Telegram-Init-Data")
) -> Dict[str, Any]:
    """
    Validates Telegram WebApp initData or falls back to dev mode if testing in browser.
    """
    if x_telegram_init_data and BOT_TOKEN:
        try:
            init_data = safe_parse_webapp_init_data(token=BOT_TOKEN, init_data=x_telegram_init_data)
            if init_data and init_data.user:
                user_id = init_data.user.id
                if not is_user_registered(user_id):
                    raise HTTPException(
                        status_code=status.HTTP_403_FORBIDDEN,
                        detail="شما اجازه دسترسی به این ربات را ندارید."
                    )
                if not has_permission(user_id, PERM_ADMIN):
                    raise HTTPException(
                        status_code=status.HTTP_403_FORBIDDEN,
                        detail="مینی‌اپ در حال حاضر فقط برای مدیران فعال است."
                    )
                role = get_user_role(user_id) or "member"
                return {
                    "id": user_id,
                    "first_name": init_data.user.first_name or "",
                    "last_name": init_data.user.last_name or "",
                    "username": init_data.user.username or "",
                    "role": role,
                    "can_add_time": has_permission(user_id, PERM_ADD_TIME),
                    "can_view_reports": has_permission(user_id, PERM_VIEW_REPORTS),
                    "is_admin": has_permission(user_id, PERM_ADMIN)
                }
        except HTTPException:
            raise
        except Exception:
            pass

    web_username = _verify_web_session(request.cookies.get(SESSION_COOKIE_NAME))
    if web_username:
        return _web_admin_user(web_username)

    # Development Fallback
    allow_dev_bypass = os.getenv("ALLOW_DEV_BYPASS", "false").lower() == "true"
    if allow_dev_bypass:
        mock_id = ADMIN_USERS[0] if ADMIN_USERS else 999999999
        return {
            "id": mock_id,
            "first_name": "کاربر توسعه‌دهنده (تست)",
            "last_name": "",
            "username": "dev_user",
            "role": "admin",
            "can_add_time": True,
            "can_view_reports": True,
            "is_admin": True,
            "_is_dev_mock": True
        }

    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="برای ادامه وارد حساب وب شوید."
    )


# ==========================================
# 📦 REQUEST MODELS
# ==========================================

class LifeTrackerCreateRequest(BaseModel):
    event_type: str
    mode_list: Optional[List[str]] = None
    mode: Optional[str] = None  # fallback for single string
    date_iso: Optional[str] = None
    notes: Optional[str] = None


class LifeTrackerUpdateRequest(BaseModel):
    event_type: Optional[str] = None
    mode_list: Optional[List[str]] = None
    date_iso: Optional[str] = None
    notes: Optional[str] = None


class HabitStatusUpdateRequest(BaseModel):
    page_id: str
    habit_key: Optional[str] = None
    habit_prop: Optional[str] = None
    select_val: Optional[str] = None  # "1-💪 کامل", "2-🏃‍♂️ نیمه‌کامل", "3-🐢 سبک", "4-❌ با دلیل", "5-⛔ بدون دلیل", None


class HabitBulkCompleteRequest(BaseModel):
    page_id: str
    select_val: str = "1-💪 کامل"


class HabitFreezeRequest(BaseModel):
    page_id: str
    reason: str = "استراحت و ریکاوری"


class HabitResetRequest(BaseModel):
    page_id: str


class HabitTextUpdateRequest(BaseModel):
    page_id: str
    field: str  # "notes", "gratitude", "quran", "book"
    text: str
    date_iso: Optional[str] = None


class GratitudeSaveRequest(BaseModel):
    page_id: str
    date_iso: Optional[str] = None
    items: List[Dict[str, str]]  # list of {"tag": "...", "text": "..."}


class HabitBatchUpdateRequest(BaseModel):
    page_id: str
    updates: Dict[str, Optional[str]]


class AdminUserSaveRequest(BaseModel):
    user_id: int
    name: str
    role: str = "member"


class ReminderSaveRequest(BaseModel):
    name: str
    time: str
    enabled: bool = True
    model: str = "full"
    questions: List[str]


class SpiritualPrayerToggleRequest(BaseModel):
    page_id: str
    prayer_key: str
    target_status: Optional[str] = None  # "ada", "qaza", "none", or None to cycle


class SpiritualBulkStatusItem(BaseModel):
    date_iso: str
    prayer_key: str


class SpiritualBulkStatusRequest(BaseModel):
    items: List[SpiritualBulkStatusItem]
    target_status: str


class SpiritualTemplateRequest(BaseModel):
    date_iso: str
    statuses: Dict[str, str]


class SpiritualBulkRequest(BaseModel):
    page_id: str


class SpiritualDayLockRequest(BaseModel):
    page_id: str
    locked: bool


class SpiritualBulkRangeRequest(BaseModel):
    start_date: Optional[str] = None
    end_date: Optional[str] = None
    preset: Optional[str] = None  # "7d", "14d", "month", "30d", or None


class SpiritualNotesRequest(BaseModel):
    page_id: str
    notes: str


class QuranCreateRequest(BaseModel):
    date_iso: Optional[str] = None
    pages: str
    session_name: Optional[str] = None


class WebLoginRequest(BaseModel):
    username: str
    password: str


class WebCredentialsUpdateRequest(BaseModel):
    username: str
    current_password: Optional[str] = None
    new_password: str
    confirm_password: str


class NoteCreateRequest(BaseModel):
    title: str
    body: str = ""
    markdown: Optional[str] = None
    status: Optional[str] = None
    types: List[str] = Field(default_factory=list)
    authors: List[str] = Field(default_factory=list)
    tag_ids: List[str] = Field(default_factory=list)
    favorite: bool = False
    pin: bool = False
    private: bool = False
    archived: bool = False
    date: Optional[str] = None
    external_url: Optional[str] = None
    more: str = ""


class NoteBlockUpdate(BaseModel):
    id: str
    text: str = ""
    checked: Optional[bool] = None


class NoteUpdateRequest(BaseModel):
    title: Optional[str] = None
    status: Optional[str] = None
    types: Optional[List[str]] = None
    authors: Optional[List[str]] = None
    tag_ids: Optional[List[str]] = None
    favorite: Optional[bool] = None
    pin: Optional[bool] = None
    private: Optional[bool] = None
    archived: Optional[bool] = None
    date: Optional[str] = None
    external_url: Optional[str] = None
    more: Optional[str] = None
    blocks: List[NoteBlockUpdate] = Field(default_factory=list)
    append_blocks: List[str] = Field(default_factory=list)
    markdown: Optional[str] = None


class NoteTagUpdateRequest(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    parent_id: Optional[str] = None
    favorite: Optional[bool] = None
    private: Optional[bool] = None
    archived: Optional[bool] = None


class NoteSchemaOption(BaseModel):
    name: str
    color: str = "default"


class NoteSchemaOptionsUpdateRequest(BaseModel):
    field: str
    options: List[NoteSchemaOption]



# ==========================================
# 🚀 COMMON & PROFILE ENDPOINTS
# ==========================================

@app.post("/api/auth/login")
async def web_login(payload: WebLoginRequest, request: Request, response: Response):
    if not _web_login_is_configured():
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="ورود وب هنوز روی سرور تنظیم نشده است.",
        )

    client_key = request.client.host if request.client else "unknown"
    _check_login_rate_limit(client_key)
    credentials = _load_web_credentials()
    valid_username = bool(credentials) and hmac.compare_digest(
        payload.username.strip(),
        str(credentials["username"]),
    )
    if not valid_username or not _verify_web_password(payload.password, credentials):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="نام کاربری یا رمز عبور صحیح نیست.",
        )

    _login_attempts.pop(client_key, None)
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=_create_web_session(str(credentials["username"])),
        max_age=WEB_SESSION_DAYS * 86400,
        httponly=True,
        secure=WEB_COOKIE_SECURE,
        samesite="lax",
        path="/",
    )
    return {"success": True}


@app.post("/api/auth/logout")
async def web_logout(response: Response):
    response.delete_cookie(
        key=SESSION_COOKIE_NAME,
        path="/",
        secure=WEB_COOKIE_SECURE,
        httponly=True,
        samesite="lax",
    )
    return {"success": True}


@app.get("/api/auth/settings")
async def get_web_auth_settings(user: Dict[str, Any] = Depends(get_current_user)):
    settings = get_web_auth_status()
    return {
        **settings,
        "requires_current_password": user.get("auth_source") == "web",
    }


@app.put("/api/auth/credentials")
async def update_web_auth_credentials(
    payload: WebCredentialsUpdateRequest,
    response: Response,
    user: Dict[str, Any] = Depends(get_current_user),
):
    username = payload.username.strip()
    _get_web_session_secret()
    if len(username) < 3 or len(username) > 64 or any(char.isspace() for char in username):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="نام کاربری باید بین ۳ تا ۶۴ کاراکتر و بدون فاصله باشد.",
        )
    if len(payload.new_password) < 8:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="رمز عبور جدید باید حداقل ۸ کاراکتر باشد.",
        )
    if payload.new_password != payload.confirm_password:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="تکرار رمز عبور با رمز جدید یکسان نیست.",
        )

    current_credentials = _load_web_credentials()
    if user.get("auth_source") == "web":
        if not current_credentials or not _verify_web_password(
            payload.current_password or "",
            current_credentials,
        ):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="رمز عبور فعلی صحیح نیست.",
            )

    next_version = int((current_credentials or {}).get("session_version", 0)) + 1
    try:
        _save_web_credentials(username, _hash_web_password(payload.new_password), next_version)
    except (OSError, RuntimeError) as error:
        logger.error("Could not save web credentials: %s", error)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="ذخیره اطلاعات ورود ممکن نشد؛ تنظیمات دیتابیس یا Volume سرور را بررسی کنید.",
        ) from error

    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=_create_web_session(username),
        max_age=WEB_SESSION_DAYS * 86400,
        httponly=True,
        secure=WEB_COOKIE_SECURE,
        samesite="lax",
        path="/",
    )
    return {"success": True, "username": username}

@app.get("/api/me")
async def get_me(user: Dict[str, Any] = Depends(get_current_user)):
    tz = timezone(timedelta(hours=3, minutes=30))
    today_iso = datetime.now(tz).strftime("%Y-%m-%d")
    jalali_today = format_jalali_full_display(today_iso)

    return {
        "user": user,
        "today_iso": today_iso,
        "today_jalali": jalali_today
    }


# ==========================================
# NOTES & HIERARCHICAL TAGS
# ==========================================

@app.get("/api/notes/schema")
async def notes_schema(user: Dict[str, Any] = Depends(get_current_user)):
    try:
        return await asyncio.to_thread(get_notes_schema)
    except Exception as error:
        logger.exception("Could not load notes schema")
        raise HTTPException(status_code=502, detail="ساختار دیتابیس یادداشت‌ها دریافت نشد.") from error


@app.put("/api/notes/schema/options")
async def notes_schema_options(
    payload: NoteSchemaOptionsUpdateRequest,
    user: Dict[str, Any] = Depends(get_current_user),
):
    try:
        return await asyncio.to_thread(update_note_options, payload.field, [item.model_dump() for item in payload.options])
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except Exception as error:
        logger.exception("Could not update notes schema options")
        status_code, detail = _mutation_error_info(error)
        raise HTTPException(status_code=status_code, detail=detail) from error


@app.get("/api/notes")
async def notes_list(
    search: str = "",
    status_filter: List[str] = Query(default=[]),
    type_filter: List[str] = Query(default=[]),
    author_filter: List[str] = Query(default=[]),
    tag_filter: List[str] = Query(default=[]),
    tag_id: Optional[str] = None,
    favorite: Optional[bool] = None,
    archived: bool = False,
    sort: str = "edited_desc",
    page_size: int = Query(default=20, ge=5, le=100),
    cursor: Optional[str] = None,
    user: Dict[str, Any] = Depends(get_current_user),
):
    try:
        return await asyncio.to_thread(
            query_notes,
            search=search,
            statuses=status_filter,
            note_types=type_filter,
            authors=author_filter,
            tag_id=tag_id,
            tag_ids=tag_filter,
            favorite=favorite,
            archived=archived,
            sort=sort,
            page_size=page_size,
            cursor=cursor,
        )
    except Exception as error:
        logger.exception("Could not query notes")
        raise HTTPException(status_code=502, detail="دریافت یادداشت‌ها ممکن نشد.") from error


@app.get("/api/notes/{page_id}")
async def note_detail(page_id: str, user: Dict[str, Any] = Depends(get_current_user)):
    try:
        return await asyncio.to_thread(get_note_detail, page_id)
    except Exception as error:
        logger.exception("Could not load note %s", page_id)
        raise HTTPException(status_code=502, detail="باز کردن یادداشت ممکن نشد.") from error


@app.post("/api/notes")
async def note_create(payload: NoteCreateRequest, user: Dict[str, Any] = Depends(get_current_user)):
    try:
        note = await asyncio.to_thread(create_note, payload.model_dump())
        return {"success": True, "note": note}
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except Exception as error:
        logger.exception("Could not create note")
        status_code, detail = _mutation_error_info(error)
        raise HTTPException(status_code=status_code, detail=detail) from error


@app.patch("/api/notes/{page_id}")
async def note_update(
    page_id: str,
    payload: NoteUpdateRequest,
    user: Dict[str, Any] = Depends(get_current_user),
):
    try:
        values = payload.model_dump(exclude_unset=True)
        values["blocks"] = [block.model_dump() for block in payload.blocks]
        note = await asyncio.to_thread(update_note, page_id, values)
        return {"success": True, "note": note}
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except Exception as error:
        logger.exception("Could not update note %s", page_id)
        status_code, detail = _mutation_error_info(error)
        raise HTTPException(status_code=status_code, detail=detail) from error


@app.delete("/api/notes/{page_id}")
async def note_archive(page_id: str, user: Dict[str, Any] = Depends(get_current_user)):
    try:
        await asyncio.to_thread(archive_note, page_id)
        return {"success": True}
    except Exception as error:
        logger.exception("Could not archive note %s", page_id)
        status_code, detail = _mutation_error_info(error)
        raise HTTPException(status_code=status_code, detail=detail) from error


@app.patch("/api/notes/tags/{tag_id}")
async def note_tag_update(
    tag_id: str,
    payload: NoteTagUpdateRequest,
    user: Dict[str, Any] = Depends(get_current_user),
):
    try:
        tag = await asyncio.to_thread(update_note_tag, tag_id, payload.model_dump(exclude_unset=True))
        return {"success": True, "tag": tag}
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except Exception as error:
        logger.exception("Could not update note tag %s", tag_id)
        status_code, detail = _mutation_error_info(error)
        raise HTTPException(status_code=status_code, detail=detail) from error


# ==========================================
# 🌱 LIFE TRACKER ENDPOINTS (UPDATED CATEGORIES)
# ==========================================

@app.get("/api/life-tracker/options")
async def get_life_tracker_options(user: Dict[str, Any] = Depends(get_current_user)):
    """
    Returns updated groupings:
    1. نظافت و آراستگی (شامل دوری)
    2. سلامتی
    3. رویدادها (شامل رانندگی)
    """
    groups = [
        {
            "title": "نظافت و آراستگی",
            "emoji": "💈",
            "types": ["آرایشگاه", "ریش و سبیل", "موپالمو", "خورشید", "آینه", "ناخن دست", "ناخن پا", "دوری"]
        },
        {
            "title": "سلامتی",
            "emoji": "💊",
            "types": ["ویتامین دی", "مریضی"]
        },
        {
            "title": "رویدادها",
            "emoji": "⚡",
            "types": ["رانندگی", "خرید", "اتفاقات", "سایر"]
        }
    ]

    all_types_meta = {}
    for t in LIFE_TRACKER_TYPES:
        all_types_meta[t] = {
            "name": t,
            "emoji": TYPE_EMOJIS.get(t, "🌱"),
            "modes": [
                {"name": m, "emoji": MODE_EMOJIS.get(m, "🔹")}
                for m in TYPE_MODE_MAPPING.get(t, [])
            ]
        }

    return {
        "groups": groups,
        "all_types": all_types_meta
    }


@app.post("/api/life-tracker/create")
async def create_life_tracker_entry(
    payload: LifeTrackerCreateRequest,
    user: Dict[str, Any] = Depends(get_current_user)
):
    tz = timezone(timedelta(hours=3, minutes=30))
    date_str = payload.date_iso or datetime.now(tz).strftime("%Y-%m-%d")

    # Support multiple modes or empty modes list
    modes = payload.mode_list if payload.mode_list is not None else ([payload.mode] if payload.mode else [])

    res = await asyncio.to_thread(
        add_life_tracker_entry,
        name=f"{payload.event_type} - {date_str}",
        type_val=payload.event_type,
        date_iso=date_str,
        mode_list=modes,
        notes=payload.notes or ""
    )

    if not isinstance(res, dict) or not res.get("id"):
        raise HTTPException(status_code=502, detail="نوشن ذخیرهٔ روزمرگی را تأیید نکرد و شناسهٔ رکورد برنگشت.")

    return {"success": True, "page_id": res.get("id")}


@app.get("/api/life-tracker/insights")
async def get_life_tracker_insights(user: Dict[str, Any] = Depends(get_current_user)):
    try:
        insights = await asyncio.to_thread(calculate_habit_insights)
        return {"insights": insights}
    except Exception as e:
        return {"insights": {}, "error": str(e)}


@app.get("/api/life-tracker/history")
async def get_life_tracker_history(
    event_type: Optional[str] = Query(None),
    user: Dict[str, Any] = Depends(get_current_user)
):
    """Fetches real history records from Notion with correct parameter passing."""
    try:
        entries = await asyncio.to_thread(
            query_life_tracker_entries,
            start_date_iso=None,
            end_date_iso=None,
            type_val=event_type if event_type else None,
            mode_val=None
        )

        results = []
        for item in entries:
            t_name = item.get("type", "")
            iso_date = item.get("date_iso") or ""
            shamsi_date = format_jalali_full_display(iso_date) if iso_date else "—"
            modes_list = item.get("modes", [])
            modes_str = "، ".join(modes_list) if modes_list else ""

            results.append({
                "id": item.get("id"),
                "type": t_name,
                "emoji": TYPE_EMOJIS.get(t_name, "🌱"),
                "mode": modes_str,
                "modes": modes_list,
                "date": shamsi_date,
                "date_iso": iso_date,
                "notes": item.get("notes", "")
            })

        return {"entries": results}
    except Exception:
        logger.exception("Could not load life tracker history")
        raise HTTPException(status_code=503, detail="دریافت تاریخچهٔ روزمرگی از نوشن ممکن نشد.")


@app.delete("/api/life-tracker/delete/{page_id}")
async def delete_life_tracker_entry(
    page_id: str,
    user: Dict[str, Any] = Depends(get_current_user)
):
    success = await asyncio.to_thread(
        archive_notion_page,
        page_id,
        NOTION_DBID_LIFE_TRACKER,
    )
    if not success:
        raise HTTPException(status_code=500, detail="خطا در حذف رکورد روزمرگی.")
    return {"success": True}


@app.put("/api/life-tracker/update/{page_id}")
@app.post("/api/life-tracker/update/{page_id}")
async def update_life_tracker_entry_endpoint(
    page_id: str,
    payload: LifeTrackerUpdateRequest,
    user: Dict[str, Any] = Depends(get_current_user)
):
    success = await asyncio.to_thread(
        update_life_tracker_entry,
        page_id=page_id,
        type_val=payload.event_type,
        date_iso=payload.date_iso,
        mode_list=payload.mode_list,
        notes=payload.notes
    )
    if not success:
        raise HTTPException(status_code=500, detail="خطا در ویرایش رکورد روزمرگی.")
    return {"success": True}


# ==========================================
# 🎯 HABITS TRACKER ENDPOINTS (FIXED PARSING)
# ==========================================

@app.get("/api/habits/day")
async def get_habits_day(
    date_iso: Optional[str] = None,
    user: Dict[str, Any] = Depends(get_current_user)
):
    """
    Returns habit checklist.
    Note: get_or_create_habit_day already returns a parsed dictionary!
    """
    tz = timezone(timedelta(hours=3, minutes=30))
    if not date_iso:
        date_iso = datetime.now(tz).strftime("%Y-%m-%d")

    jalali_title = format_jalali_full_display(date_iso)

    try:
        # get_or_create_habit_day returns parse_habit_page(page) directly!
        parsed = await asyncio.to_thread(get_or_create_habit_day, date_iso, jalali_title)
    except Exception:
        logger.exception("Could not load habit day %s", date_iso)
        raise HTTPException(status_code=503, detail="دریافت عادت‌های این روز از نوشن ممکن نشد.")

    page_id = parsed.get("id") or ""

    # Group habits by category
    categories = {
        "ذهنی": {"title": "ذهن و تمرکز", "emoji": "🧘", "habits": []},
        "جسمی": {"title": "جسم و سلامتی", "emoji": "🏃", "habits": []},
        "نظم": {"title": "نظم و محیط", "emoji": "🛏️", "habits": []},
        "معنوی": {"title": "معنوی و آرامش", "emoji": "🕊️", "habits": []}
    }

    total_habits = len(HABIT_ITEMS)
    completed_count = 0

    for h_key, h_info in HABIT_ITEMS.items():
        val = parsed.get("habits", {}).get(h_key)
        is_done = val in ("1-💪 کامل", "2-🏃‍♂️ نیمه‌کامل", "3-🐢 سبک")
        if is_done:
            completed_count += 1

        cat = h_info.get("cat", "سایر")
        if cat not in categories:
            categories[cat] = {"title": cat, "emoji": "🎯", "habits": []}

        categories[cat]["habits"].append({
            "key": h_key,
            "prop": h_info["prop"],
            "code": h_info.get("code", "HBT"),
            "name": h_info["fa"],
            "emoji": h_info["emoji"],
            "is_binary": h_info.get("binary", False),
            "description": HABIT_DESCRIPTIONS.get(h_key, {}).get("v1", ""),
            "levels": HABIT_DESCRIPTIONS.get(h_key, {}),
            "status": val,
            "is_done": is_done
        })

    progress_pct = int(round(float(parsed.get("progress", 0.0)) * 100))

    # Parse gratitude items into structured list
    raw_grat = parsed.get("gratitude_log", "")
    grat_items = parse_existing_gratitude_log(raw_grat)

    return {
        "page_id": page_id,
        "date_iso": date_iso,
        "jalali_title": jalali_title,
        "progress_float": parsed.get("progress", 0.0),
        "progress_percent": progress_pct,
        "completed_count": completed_count,
        "total_habits": total_habits,
        "cheerleader": parsed.get("cheerleader", "روز خوبی بساز! 🌟"),
        "categories": categories,
        "notes": parsed.get("notes", ""),
        "gratitude": raw_grat,
        "gratitude_items": grat_items,
        "quran_detail": parsed.get("quran_detail", ""),
        "book_detail": parsed.get("book_detail", "")
    }


@app.post("/api/habits/update-status")
async def update_habit_status(
    payload: HabitStatusUpdateRequest,
    user: Dict[str, Any] = Depends(get_current_user)
):
    """Updates a single habit using either key (bt) or prop (Brush Teeth)."""
    if not payload.page_id or payload.page_id == "None":
        raise HTTPException(status_code=400, detail="شناسه صفحه معتبر نیست.")

    prop_name = payload.habit_prop
    if not prop_name and payload.habit_key in HABIT_ITEMS:
        prop_name = HABIT_ITEMS[payload.habit_key]["prop"]

    if not prop_name:
        raise HTTPException(status_code=400, detail="مشخصه عادت نامعتبر است.")

    success = await asyncio.to_thread(
        update_habit_entry,
        payload.page_id,
        prop_name,
        payload.select_val
    )
    if not success:
        raise HTTPException(status_code=500, detail="خطا در به‌روزرسانی عادت در نوشن.")
    return {"success": True}


@app.post("/api/habits/bulk-complete")
async def bulk_complete_habits(
    payload: HabitBulkCompleteRequest,
    user: Dict[str, Any] = Depends(get_current_user)
):
    """Marks all habits as completed for the day in one click."""
    if not payload.page_id or payload.page_id == "None":
        raise HTTPException(status_code=400, detail="شناسه صفحه معتبر نیست.")

    success = await asyncio.to_thread(
        bulk_update_all_habits,
        payload.page_id,
        payload.select_val
    )
    if not success:
        raise HTTPException(status_code=500, detail="خطا در تکمیل خودکار عادات.")
    return {"success": True}


@app.post("/api/habits/freeze-day")
async def freeze_habit_day(
    payload: HabitFreezeRequest,
    user: Dict[str, Any] = Depends(get_current_user)
):
    """Sets streak freeze note on the day page to bridge continuous streak."""
    if not payload.page_id or payload.page_id == "None":
        raise HTTPException(status_code=400, detail="شناسه صفحه معتبر نیست.")

    freeze_tag = f"[❄️ روز فریز: {payload.reason}]"
    success = await asyncio.to_thread(update_habit_notes, payload.page_id, freeze_tag)
    if not success:
        raise HTTPException(status_code=500, detail="خطا در ثبت فریز روز.")
    return {"success": True}


@app.post("/api/habits/reset-day")
async def reset_entire_habit_day(
    payload: HabitResetRequest,
    user: Dict[str, Any] = Depends(get_current_user)
):
    """Resets all habit checkmarks on the day page."""
    if not payload.page_id or payload.page_id == "None":
        raise HTTPException(status_code=400, detail="شناسه صفحه معتبر نیست.")

    success = await asyncio.to_thread(reset_habit_day, payload.page_id)
    if not success:
        raise HTTPException(status_code=500, detail="خطا در بازنشانی عادات روز.")
    return {"success": True}


@app.get("/api/habits/analytics")
async def get_habits_analytics(
    period: str = Query("7d"),
    start_date: Optional[str] = Query(None),
    end_date: Optional[str] = Query(None),
    user: Dict[str, Any] = Depends(get_current_user)
):
    """Returns streaks, 7-day consistency heatmap, and habit rankings."""
    try:
        history = await asyncio.to_thread(query_habit_history, None)
    except Exception:
        logger.exception("Could not load habit history for analytics")
        raise HTTPException(status_code=503, detail="دریافت تاریخچهٔ عادت‌ها از نوشن ممکن نشد.")

    try:
        streaks = await asyncio.to_thread(calculate_habit_streaks, history, 0)
    except Exception:
        streaks = {}

    try:
        matrix = await asyncio.to_thread(
            calculate_consistency_matrix,
            period,
            history,
            start_date,
            end_date,
        )
    except Exception:
        matrix = {}

    return {
        "streaks": streaks,
        "matrix": matrix
    }


@app.post("/api/habits/gratitude/save")
async def save_gratitude_journal(
    payload: GratitudeSaveRequest,
    user: Dict[str, Any] = Depends(get_current_user)
):
    """Compiles individual gratitude items with category tags and saves to Notion."""
    if not payload.page_id or payload.page_id == "None":
        raise HTTPException(status_code=400, detail="شناسه صفحه معتبر نیست.")

    tz = timezone(timedelta(hours=3, minutes=30))
    date_str = payload.date_iso or datetime.now(tz).strftime("%Y-%m-%d")
    full_jalali = format_jalali_full_display(date_str)

    lines = [
        "🌸 دفتر شکرگزاری روزانه",
        f"📅 {full_jalali}",
        "━━━━━━━━━━━━━━━━━━━━━━",
    ]

    if payload.items:
        tagged_groups: Dict[str, List[str]] = {}
        for item in payload.items:
            tag = str(item.get("tag") or "سایر نعمات").strip()
            text = str(item.get("text") or "").strip()
            if text:
                tagged_groups.setdefault(tag, []).append(text)

        for tag, texts in tagged_groups.items():
            lines.append(f"🏷 [{tag}]:")
            for t in texts:
                lines.append(f"🌿 خدایا شکرت بابت {t}")
            lines.append("")

    lines.append("━━━━━━━━━━━━━━━━━━━━━━")
    lines.append("🤍 «الحمدلله ربّ العالمین علی کلّ حال»")
    compiled = "\n".join(lines)

    success = await asyncio.to_thread(update_habit_gratitude, payload.page_id, compiled)
    if not success:
        raise HTTPException(status_code=500, detail="خطا در ذخیره دفترچه شکرگزاری.")
    return {"success": True, "compiled": compiled}


@app.post("/api/habits/update-text")
async def update_habit_text(
    payload: HabitTextUpdateRequest,
    user: Dict[str, Any] = Depends(get_current_user)
):
    if not payload.page_id or payload.page_id == "None":
        raise HTTPException(status_code=400, detail="شناسه صفحه معتبر نیست.")

    if payload.field == "notes":
        success = await asyncio.to_thread(update_habit_notes, payload.page_id, payload.text)
    elif payload.field == "gratitude":
        success = await asyncio.to_thread(update_habit_gratitude, payload.page_id, payload.text)
    elif payload.field == "quran":
        success = await asyncio.to_thread(update_habit_quran_detail, payload.page_id, payload.text)
        if success and payload.text.strip():
            try:
                tz = timezone(timedelta(hours=3, minutes=30))
                date_str = payload.date_iso or datetime.now(tz).strftime("%Y-%m-%d")
                title = f"تلاوت {format_jalali_full_display(date_str)}"
                await asyncio.to_thread(
                    add_quran_reading_entry,
                    date_iso=date_str,
                    pages_text=payload.text.strip(),
                    session_name=title
                )
                await asyncio.to_thread(update_habit_entry, payload.page_id, "Read Holy Quran", "1-💪 کامل")
            except Exception as e:
                logger.warning(f"Could not sync habit Quran detail to Quran database: {e}")
    elif payload.field == "book":
        success = await asyncio.to_thread(update_habit_book_detail, payload.page_id, payload.text)
        if success and payload.text.strip():
            try:
                await asyncio.to_thread(update_habit_entry, payload.page_id, "Read Book", "1-💪 کامل")
            except Exception as e:
                logger.warning(f"Could not mark Read Book complete: {e}")
    else:
        raise HTTPException(status_code=400, detail="فیلد نامعتبر است.")

    if not success:
        raise HTTPException(status_code=500, detail="خطا در ذخیره اطلاعات عادت.")
    return {"success": True}


@app.post("/api/habits/batch-update")
async def batch_update_habits(
    payload: HabitBatchUpdateRequest,
    user: Dict[str, Any] = Depends(get_current_user)
):
    """Updates multiple habits in a single batch (used for Presets)."""
    if not payload.page_id or payload.page_id == "None":
        raise HTTPException(status_code=400, detail="شناسه صفحه معتبر نیست.")

    success = await asyncio.to_thread(batch_update_habit_dict, payload.page_id, payload.updates)
    if not success:
        raise HTTPException(status_code=500, detail="خطا در ثبت گروهی عادات.")
    return {"success": True}


# ==========================================
# 👑 ADMIN PANEL ENDPOINTS
# ==========================================

@app.get("/api/admin/reminders")
async def admin_get_reminders(user: Dict[str, Any] = Depends(get_current_user)):
    if not user.get("is_admin"):
        raise HTTPException(status_code=403, detail="دسترسی غیرمجاز است.")
    return {"reminders": list_reminders()}


@app.post("/api/admin/reminders")
async def admin_create_reminder(
    payload: ReminderSaveRequest,
    user: Dict[str, Any] = Depends(get_current_user),
):
    if not user.get("is_admin"):
        raise HTTPException(status_code=403, detail="دسترسی غیرمجاز است.")
    try:
        reminder = save_reminder(payload.model_dump())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    refresh_reminder_jobs()
    return {"success": True, "reminder": reminder}


@app.put("/api/admin/reminders/{reminder_id}")
async def admin_update_reminder(
    reminder_id: str,
    payload: ReminderSaveRequest,
    user: Dict[str, Any] = Depends(get_current_user),
):
    if not user.get("is_admin"):
        raise HTTPException(status_code=403, detail="دسترسی غیرمجاز است.")
    if not any(item["id"] == reminder_id for item in list_reminders()):
        raise HTTPException(status_code=404, detail="یادآور پیدا نشد.")
    try:
        reminder = save_reminder(payload.model_dump(), reminder_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    refresh_reminder_jobs()
    return {"success": True, "reminder": reminder}


@app.delete("/api/admin/reminders/{reminder_id}")
async def admin_delete_reminder(
    reminder_id: str,
    user: Dict[str, Any] = Depends(get_current_user),
):
    if not user.get("is_admin"):
        raise HTTPException(status_code=403, detail="دسترسی غیرمجاز است.")
    if not delete_reminder(reminder_id):
        raise HTTPException(status_code=404, detail="یادآور پیدا نشد.")
    refresh_reminder_jobs()
    return {"success": True}

@app.get("/api/admin/users")
async def admin_get_users(user: Dict[str, Any] = Depends(get_current_user)):
    """Returns all registered users with their roles."""
    if not user.get("is_admin"):
        raise HTTPException(status_code=403, detail="دسترسی غیرمجاز است.")
    all_users = get_all_users()
    user_list = [
        {"user_id": uid, "name": uinfo.get("name", f"کاربر {uid}"), "role": uinfo.get("role", "member")}
        for uid, uinfo in all_users.items()
    ]
    return {"users": user_list}


@app.post("/api/admin/users/save")
async def admin_save_user(
    payload: AdminUserSaveRequest,
    user: Dict[str, Any] = Depends(get_current_user)
):
    """Adds or updates a user role and display name."""
    if not user.get("is_admin"):
        raise HTTPException(status_code=403, detail="دسترسی غیرمجاز است.")
    success = add_or_update_user(payload.user_id, payload.name, payload.role)
    if not success:
        raise HTTPException(status_code=400, detail="نقش کاربری نامعتبر است.")
    return {"success": True}


@app.delete("/api/admin/users/{target_user_id}")
async def admin_delete_user(
    target_user_id: int,
    user: Dict[str, Any] = Depends(get_current_user)
):
    """Deletes a user access."""
    if not user.get("is_admin"):
        raise HTTPException(status_code=403, detail="دسترسی غیرمجاز است.")
    success = remove_user(target_user_id)
    if not success:
        raise HTTPException(status_code=404, detail="کاربر یافت نشد.")
    return {"success": True}


@app.get("/api/admin/stats")
async def admin_get_stats(user: Dict[str, Any] = Depends(get_current_user)):
    """Provides system health and activity counters for admins."""
    if not user.get("is_admin"):
        raise HTTPException(status_code=403, detail="دسترسی غیرمجاز است.")
    all_users = get_all_users()
    try:
        today_str = datetime.now(timezone(timedelta(hours=3, minutes=30))).strftime("%Y-%m-%d")
        recent_life = query_life_tracker_entries(start_date_iso=today_str)
        recent_count = len(recent_life)
    except Exception:
        recent_count = 0

    reminders = list_reminders()
    enabled_reminders = [item for item in reminders if item.get("enabled")]
    reminder_status = "غیرفعال"
    if enabled_reminders:
        reminder_status = "، ".join(item["time"] for item in enabled_reminders)
    return {
        "total_users": len(all_users),
        "recent_life_count": recent_count,
        "server_status": "🟢 آنلاین و فعال",
        "scheduler_status": reminder_status,
        "reminder_count": len(enabled_reminders),
    }


# ==========================================
# 📜 RECENT ACTIVITY LOGS
# ==========================================

@app.get("/api/recent-logs")
async def get_recent_logs(user: Dict[str, Any] = Depends(get_current_user)):
    try:
        life_entries = await asyncio.to_thread(query_life_tracker_entries)
        life_entries = life_entries[:5] if life_entries else []
    except Exception:
        life_entries = []

    recent_life = []
    for item in life_entries:
        t_name = item.get("type", "")
        modes_list = item.get("modes", [])
        modes_str = "، ".join(modes_list) if modes_list else ""
        recent_life.append({
            "id": item.get("id"),
            "type": t_name,
            "emoji": TYPE_EMOJIS.get(t_name, "🌱"),
            "mode": modes_str,
            "date": item.get("date_iso", "—"),
            "notes": item.get("notes", "")
        })

    return {
        "life_tracker": recent_life
    }


# ==========================================
# 📿 SPIRITUAL TRACKER (SALAH & QURAN) ENDPOINTS
# ==========================================

@app.get("/api/spiritual/day")
async def get_spiritual_day(
    date_iso: Optional[str] = None,
    user: Dict[str, Any] = Depends(get_current_user)
):
    """
    Returns Salah page for the specified date.
    Auto-creates a blank entry when the selected day does not exist.
    """
    tz = timezone(timedelta(hours=3, minutes=30))
    if not date_iso:
        date_iso = datetime.now(tz).strftime("%Y-%m-%d")

    jalali_title = format_jalali_full_display(date_iso)

    try:
        page_data = await asyncio.to_thread(get_or_create_salah_day, date_iso, f"Salah - {date_iso}")
    except Exception:
        logger.exception("Could not load Salah day %s", date_iso)
        raise HTTPException(status_code=503, detail="دریافت نمازهای این روز از نوشن ممکن نشد.")

    return {
        "page_id": page_data.get("id", ""),
        "date_iso": date_iso,
        "jalali_title": jalali_title,
        "progress_float": page_data.get("progress", 0.0),
        "progress_percent": int(round(page_data.get("progress", 0.0) * 100)),
        "completed_count": page_data.get("completed_count", 0),
        "ada_count": page_data.get("ada_count", 0),
        "qaza_count": page_data.get("qaza_count", 0),
        "locked": bool(page_data.get("locked", False)),
        "prayers": page_data.get("prayers", {}),
        "notes": page_data.get("notes", "")
    }


@app.post("/api/spiritual/toggle-prayer")
async def api_toggle_prayer(
    payload: SpiritualPrayerToggleRequest,
    user: Dict[str, Any] = Depends(get_current_user)
):
    """Updates or cycles the status of a prayer."""
    if not payload.page_id or payload.page_id == "None":
        raise HTTPException(status_code=400, detail="شناسه صفحه معتبر نیست.")

    success = await asyncio.to_thread(
        update_salah_prayer_status,
        payload.page_id,
        payload.prayer_key,
        payload.target_status
    )
    if not success:
        raise HTTPException(status_code=500, detail="خطا در به‌روزرسانی وضعیت نماز در نوشن.")
    return {"success": True}


@app.post("/api/spiritual/bulk-ada")
async def api_bulk_ada(
    payload: SpiritualBulkRequest,
    user: Dict[str, Any] = Depends(get_current_user)
):
    """Marks all 5 daily prayers as Ada (on-time)."""
    if not payload.page_id or payload.page_id == "None":
        raise HTTPException(status_code=400, detail="شناسه صفحه معتبر نیست.")

    success = await asyncio.to_thread(bulk_mark_salah_ada, payload.page_id)
    if not success:
        raise HTTPException(status_code=500, detail="خطا در تکمیل خودکار اداء نمازها.")
    return {"success": True}


@app.post("/api/spiritual/bulk-status")
async def api_bulk_spiritual_status(
    payload: SpiritualBulkStatusRequest,
    user: Dict[str, Any] = Depends(get_current_user)
):
    """Updates selected prayers across one or more report days."""
    if payload.target_status not in {"ada", "qaza", "none", "unlogged"}:
        raise HTTPException(status_code=400, detail="وضعیت نماز معتبر نیست.")
    if not payload.items or len(payload.items) > 200:
        raise HTTPException(status_code=400, detail="بین ۱ تا ۲۰۰ نماز را انتخاب کنید.")

    grouped: Dict[str, Dict[str, str]] = {}
    valid_prayers = {"sobh", "zohr", "asr", "maghreb", "eshsa"}
    for item in payload.items:
        try:
            normalized_date = datetime.strptime(item.date_iso, "%Y-%m-%d").date().isoformat()
        except ValueError:
            raise HTTPException(status_code=400, detail="تاریخ یکی از نمازها معتبر نیست.")
        if item.prayer_key not in valid_prayers:
            raise HTTPException(status_code=400, detail="نوع یکی از نمازها معتبر نیست.")
        grouped.setdefault(normalized_date, {})[item.prayer_key] = payload.target_status

    def update_group(date_iso: str, statuses: Dict[str, str]) -> Optional[Dict[str, Any]]:
        page = get_or_create_salah_day(date_iso, f"Salah - {date_iso}")
        if page.get("locked"):
            return {"date_iso": date_iso, "skipped_locked": True}
        page_id = str(page.get("id") or "")
        if not page_id:
            return None
        return bulk_update_salah_prayer_statuses(page_id, statuses)

    updated_days: List[Dict[str, Any]] = []
    skipped_locked_dates: List[str] = []
    for date_iso, statuses in grouped.items():
        updated = await asyncio.to_thread(update_group, date_iso, statuses)
        if not updated:
            raise HTTPException(status_code=500, detail=f"تغییر نمازهای {date_iso} انجام نشد.")
        if updated.get("skipped_locked"):
            skipped_locked_dates.append(date_iso)
            continue
        updated_days.append(updated)

    applied_count = sum(len(statuses) for date_iso, statuses in grouped.items() if date_iso not in skipped_locked_dates)
    return {
        "success": True,
        "updated_count": applied_count,
        "days": updated_days,
        "skipped_locked_dates": skipped_locked_dates,
    }


class PrayerSchedule(BaseModel):
    enabled: bool
    statuses: Dict[str, str]
    migrate: bool = False


@app.get("/api/spiritual/template")
def get_schedule(user: Dict[str, Any] = Depends(get_current_user)):
    return prayer_template.read()


@app.put("/api/spiritual/template")
def save_schedule(payload: PrayerSchedule, user: Dict[str, Any] = Depends(get_current_user)):
    statuses = payload.statuses
    if (set(statuses) != set(PRAYER_KEYS)
            or not set(statuses.values()) <= {"ada", "qaza", "none", "unlogged"}
            or (payload.enabled and set(statuses.values()) == {"none"})):
        raise HTTPException(400, "برای اجرای خودکار دست‌کم یک وضعیت انتخاب کنید.")
    settings = prayer_template.save(payload.enabled, statuses, payload.migrate)
    try:
        day = prayer_template.run_today()
    except Exception:
        logger.exception("Prayer template saved, scheduled retry pending")
        return {"settings": settings, "pending": True}
    return {"settings": settings, "day": day}


@app.post("/api/spiritual/apply-template")
async def api_apply_salah_template(
    payload: SpiritualTemplateRequest,
    user: Dict[str, Any] = Depends(get_current_user),
):
    today = datetime.now(timezone(timedelta(hours=3, minutes=30))).date().isoformat()
    if payload.date_iso != today:
        raise HTTPException(status_code=400, detail="قالب خودکار فقط برای امروز اجرا می‌شود.")
    if not payload.statuses or any(
        key not in PRAYER_KEYS or status not in {"ada", "qaza", "none", "unlogged"}
        for key, status in payload.statuses.items()
    ):
        raise HTTPException(status_code=400, detail="وضعیت نمازهای قالب معتبر نیست.")

    day = await asyncio.to_thread(apply_salah_template, today, payload.statuses)
    if day is None:
        raise HTTPException(status_code=500, detail="اعمال قالب خودکار انجام نشد.")
    return {"applied": day.pop("template_applied"), "day": day}


@app.post("/api/spiritual/day-lock")
async def api_spiritual_day_lock(
    payload: SpiritualDayLockRequest,
    user: Dict[str, Any] = Depends(get_current_user)
):
    if not payload.page_id or payload.page_id == "None":
        raise HTTPException(status_code=400, detail="شناسه صفحه معتبر نیست.")
    updated = await asyncio.to_thread(set_salah_day_locked, payload.page_id, payload.locked)
    if not updated:
        raise HTTPException(status_code=500, detail="تغییر قفل روز انجام نشد.")
    return {"success": True, "locked": bool(updated.get("locked")), "day": updated}


@app.post("/api/spiritual/bulk-reset")
async def api_bulk_reset(
    payload: SpiritualBulkRequest,
    user: Dict[str, Any] = Depends(get_current_user)
):
    """Resets all 5 prayers to uncompleted."""
    if not payload.page_id or payload.page_id == "None":
        raise HTTPException(status_code=400, detail="شناسه صفحه معتبر نیست.")

    success = await asyncio.to_thread(bulk_mark_salah_reset, payload.page_id)
    if not success:
        raise HTTPException(status_code=500, detail="خطا در بازنشانی وضعیت نمازها.")
    return {"success": True}


@app.post("/api/spiritual/bulk-range-ada")
async def api_bulk_range_ada(
    payload: SpiritualBulkRangeRequest,
    user: Dict[str, Any] = Depends(get_current_user)
):
    """Marks all 5 daily prayers as Ada across a date range."""
    s_iso = payload.start_date
    e_iso = payload.end_date

    if payload.preset:
        s_iso, e_iso, _ = get_preset_date_range(payload.preset)

    if not s_iso or not e_iso:
        today_iso = datetime.now().strftime("%Y-%m-%d")
        s_iso = s_iso or today_iso
        e_iso = e_iso or today_iso

    try:
        result = await asyncio.to_thread(bulk_mark_salah_range_ada, s_iso, e_iso)
        return {"success": True, "result": result}
    except Exception as e:
        logger.error(f"Error in api_bulk_range_ada: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/api/spiritual/update-notes")
async def api_update_spiritual_notes(
    payload: SpiritualNotesRequest,
    user: Dict[str, Any] = Depends(get_current_user)
):
    """Updates daily spiritual notes in Notion."""
    if not payload.page_id or payload.page_id == "None":
        raise HTTPException(status_code=400, detail="شناسه صفحه معتبر نیست.")

    success = await asyncio.to_thread(update_salah_notes, payload.page_id, payload.notes)
    if not success:
        raise HTTPException(status_code=500, detail="خطا در ذخیره یادداشت معنوی.")
    return {"success": True}


@app.post("/api/spiritual/quran/create")
async def api_create_quran_session(
    payload: QuranCreateRequest,
    user: Dict[str, Any] = Depends(get_current_user)
):
    """Creates a new Quran reading log in Notion."""
    tz = timezone(timedelta(hours=3, minutes=30))
    date_str = payload.date_iso or datetime.now(tz).strftime("%Y-%m-%d")
    title = payload.session_name or f"تلاوت {format_jalali_full_display(date_str)}"

    res = await asyncio.to_thread(
        add_quran_reading_entry,
        date_iso=date_str,
        pages_text=payload.pages,
        session_name=title
    )
    if not res:
        raise HTTPException(status_code=500, detail="خطا در ثبت لاگ تلاوت قرآن.")

    # Two-way sync: Also update Habit Tracker (read holy Quran habit & Quran Detail)
    try:
        habit_day = await asyncio.to_thread(get_or_create_habit_day, date_str, f"Day - {date_str}")
        if habit_day and habit_day.get("page_id"):
            h_pid = habit_day["page_id"]
            await asyncio.to_thread(update_habit_quran_detail, h_pid, payload.pages)
            await asyncio.to_thread(update_habit_entry, h_pid, "Read Holy Quran", "1-💪 کامل")
    except Exception as e:
        logger.warning(f"Could not sync Spiritual Quran session to Habit Tracker: {e}")

    return {"success": True, "page_id": res.get("id")}



@app.get("/api/spiritual/quran/history")
async def api_get_quran_history(user: Dict[str, Any] = Depends(get_current_user)):
    """Retrieves recent Quran reading logs."""
    try:
        entries = await asyncio.to_thread(query_quran_entries)
        return {"entries": entries}
    except Exception:
        logger.exception("Could not load Quran history")
        raise HTTPException(status_code=503, detail="دریافت تاریخچهٔ تلاوت از نوشن ممکن نشد.")


@app.delete("/api/spiritual/quran/delete/{page_id}")
async def api_delete_quran_entry(
    page_id: str,
    user: Dict[str, Any] = Depends(get_current_user)
):
    """Deletes/archives a Quran log."""
    success = await asyncio.to_thread(
        archive_notion_page,
        page_id,
        NOTION_DBID_QURAN,
    )
    if not success:
        raise HTTPException(status_code=500, detail="خطا در حذف لاگ قرآن.")
    return {"success": True}


@app.get("/api/spiritual/report")
async def api_get_spiritual_report(
    period: str = Query("7d"),
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    user: Dict[str, Any] = Depends(get_current_user)
):
    """Returns analytics report for prayers and Quran."""
    tz = timezone(timedelta(hours=3, minutes=30))
    today_d = datetime.now(tz).date()

    if start_date and end_date:
        s_iso, e_iso = start_date, end_date
    elif period == "7d":
        s_iso, e_iso, _ = get_preset_date_range("last_7_days")
    elif period == "month":
        s_iso, e_iso, _ = get_preset_date_range("this_month")
    elif period == "year":
        s_iso, e_iso, _ = get_preset_date_range("this_year")
    else:  # 30d
        s_d = today_d - timedelta(days=29)
        s_iso, e_iso = s_d.isoformat(), today_d.isoformat()

    try:
        report = await asyncio.to_thread(get_spiritual_report, s_iso, e_iso)
        return {"report": report}
    except Exception:
        logger.exception("Could not load spiritual report for %s to %s", s_iso, e_iso)
        raise HTTPException(status_code=503, detail="دریافت گزارش معنوی از نوشن ممکن نشد.")


@app.get("/api/reports/dashboard")
async def api_get_reports_dashboard(
    period: str = Query("7d"),
    user: Dict[str, Any] = Depends(get_current_user),
):
    """Builds one report payload for habits, life logs, and spiritual activity."""
    tz = timezone(timedelta(hours=3, minutes=30))
    today_d = datetime.now(tz).date()
    if period == "month":
        start_iso, end_iso, _ = get_preset_date_range("this_month")
        period_label = "ماه جاری"
    elif period == "year":
        start_iso, end_iso, _ = get_preset_date_range("this_year")
        period_label = "سال جاری"
    elif period == "90d":
        start_iso = (today_d - timedelta(days=89)).isoformat()
        end_iso = today_d.isoformat()
        period_label = "۹۰ روز اخیر"
    elif period == "30d":
        start_iso = (today_d - timedelta(days=29)).isoformat()
        end_iso = today_d.isoformat()
        period_label = "۳۰ روز اخیر"
    else:
        period = "7d"
        start_iso, end_iso, _ = get_preset_date_range("last_7_days")
        period_label = "۷ روز اخیر"

    warnings: List[str] = []
    life_entries: List[Dict[str, Any]] = []
    habit_history: List[Dict[str, Any]] = []
    spiritual_report: Dict[str, Any] = {}

    async def load_life() -> List[Dict[str, Any]]:
        return await asyncio.to_thread(query_life_tracker_entries, start_iso, end_iso)

    async def load_spiritual() -> Dict[str, Any]:
        return await asyncio.to_thread(get_spiritual_report, start_iso, end_iso)

    async def load_habits() -> List[Dict[str, Any]]:
        if not NOTION_DBID_HABITS:
            return []
        habit_limit = min(400, (today_d - datetime.strptime(start_iso, "%Y-%m-%d").date()).days + 1)
        return await asyncio.to_thread(query_habit_history, max(100, habit_limit))

    life_result, spiritual_result, habit_result = await asyncio.gather(
        load_life(),
        load_spiritual(),
        load_habits(),
        return_exceptions=True,
    )
    if isinstance(life_result, Exception):
        warnings.append("دیتابیس روزمرگی تنظیم نشده یا در دسترس نیست.")
    else:
        life_entries = life_result
    if isinstance(spiritual_result, Exception):
        warnings.append("گزارش معنوی در دسترس نیست.")
    else:
        spiritual_report = spiritual_result

    if NOTION_DBID_HABITS:
        if isinstance(habit_result, Exception):
            warnings.append("داده‌های عادت‌ها دریافت نشد.")
        else:
            habit_history = habit_result
    else:
        warnings.append("شناسه دیتابیس عادت‌ها در تنظیمات سرور وارد نشده است.")

    habit_matrix: Dict[str, Any] = {}
    habit_streaks: Dict[str, Any] = {}
    if habit_history:
        habit_matrix = calculate_consistency_matrix(
            period,
            habit_history,
            start_date=start_iso,
            end_date=end_iso,
        )
        habit_streaks = calculate_habit_streaks(habit_history, 100)

    type_counts = Counter(str(item.get("type") or "نامشخص") for item in life_entries)
    life_breakdown = [
        {
            "name": name,
            "count": count,
            "emoji": TYPE_EMOJIS.get(name, "🏷️"),
            "pct": round((count / len(life_entries)) * 100, 1) if life_entries else 0,
        }
        for name, count in type_counts.most_common()
    ]

    habit_days = {
        str(item.get("date_iso")): item
        for item in habit_matrix.get("daily_timeline", [])
        if item.get("date_iso")
    }
    life_days = Counter(str(item.get("date_iso") or "") for item in life_entries)
    life_types_by_day: Dict[str, List[str]] = {}
    for item in life_entries:
        date_key = str(item.get("date_iso") or "")
        type_name = str(item.get("type") or "")
        if date_key and type_name:
            life_types_by_day.setdefault(date_key, []).append(type_name)
    salah_days = {
        str(item.get("date_iso")): item
        for item in spiritual_report.get("daily_salah", [])
        if item.get("date_iso")
    }
    quran_days = Counter(
        str(item.get("date_iso") or "").split("T")[0]
        for item in spiritual_report.get("quran_sessions", [])
    )

    daily_timeline: List[Dict[str, Any]] = []
    cursor = datetime.strptime(start_iso, "%Y-%m-%d").date()
    end_date = datetime.strptime(end_iso, "%Y-%m-%d").date()
    while cursor <= end_date:
        iso = cursor.isoformat()
        habit_day = habit_days.get(iso, {})
        salah_day = salah_days.get(iso, {})
        prayer_statuses = {
            key: str((salah_day.get("prayers", {}).get(key) or {}).get("status") or "none")
            for key in ["sobh", "zohr", "asr", "maghreb", "eshsa"]
        }
        daily_timeline.append({
            "date_iso": iso,
            "date_label": format_jalali_full_display(iso),
            "habit_pct": round(float(habit_day.get("progress", 0)) * 100),
            "life_count": life_days.get(iso, 0),
            "prayer_ada": int(salah_day.get("ada_count", 0)),
            "prayer_qaza": int(salah_day.get("qaza_count", 0)),
            "quran_count": quran_days.get(iso, 0),
            "habit_statuses": habit_day.get("habits", {}),
            "life_types": sorted(set(life_types_by_day.get(iso, []))),
            "prayer_statuses": prayer_statuses,
            "has_salah_data": bool(salah_day),
        })
        cursor += timedelta(days=1)

    return {
        "period": {
            "key": period,
            "label": period_label,
            "start_date": start_iso,
            "end_date": end_iso,
        },
        "summary": {
            "habit_consistency_pct": round(float(habit_matrix.get("overall_consistency_pct", 0)), 1),
            "habit_logged_days": int(habit_matrix.get("logged_days_count", 0)),
            "life_records": len(life_entries),
            "life_active_days": len({item.get("date_iso") for item in life_entries if item.get("date_iso")}),
            "prayer_ada_rate": float(spiritual_report.get("overall_ada_rate", 0)),
            "quran_sessions": int(spiritual_report.get("quran_sessions_count", 0)),
        },
        "habits": {
            "matrix": habit_matrix,
            "streaks": habit_streaks,
        },
        "life": {
            "breakdown": life_breakdown,
            "recent": life_entries[:12],
            "entries": life_entries,
            "available_types": [
                {"name": name, "emoji": TYPE_EMOJIS.get(name, "🌱")}
                for name in LIFE_TRACKER_TYPES
            ],
        },
        "spiritual": spiritual_report,
        "daily_timeline": daily_timeline,
        "warnings": warnings,
    }


# ==========================================
# 🌐 STATIC FILES & FRONTEND
# ==========================================


STATIC_DIR = os.path.join(os.path.dirname(__file__), "static")
if not os.path.exists(STATIC_DIR):
    os.makedirs(STATIC_DIR, exist_ok=True)

app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


@app.get("/api/backup/habit-days")
async def backup_habit_days(user: Dict[str, Any] = Depends(get_current_user)):
    return {"days": await asyncio.to_thread(query_habit_history, None)}


@app.get("/api/backup/prayer-days")
async def backup_prayer_days(user: Dict[str, Any] = Depends(get_current_user)):
    return {"days": await asyncio.to_thread(query_salah_entries)}


@app.get("/health", include_in_schema=False)
async def health_check():
    return {"status": "ok", "service": "notionyar"}


@app.get("/api/app-version", include_in_schema=False)
async def get_app_version():
    with open(os.path.join(STATIC_DIR, "index.html"), encoding="utf-8") as index_file:
        index_html = index_file.read()
    match = re.search(r'<meta name="app-version" content="([^"]+)"', index_html)
    if not match:
        raise HTTPException(status_code=503, detail="نسخه برنامه مشخص نیست.")
    return JSONResponse({"version": match.group(1)}, headers={"Cache-Control": "no-store"})


@app.get("/manifest.webmanifest", include_in_schema=False)
async def serve_manifest():
    return FileResponse(
        os.path.join(STATIC_DIR, "manifest.webmanifest"),
        media_type="application/manifest+json",
    )


@app.get("/service-worker.js", include_in_schema=False)
async def serve_service_worker():
    return FileResponse(
        os.path.join(STATIC_DIR, "service-worker.js"),
        media_type="application/javascript",
        headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
    )


@app.get("/")
async def serve_index():
    index_file = os.path.join(STATIC_DIR, "index.html")
    if os.path.exists(index_file):
        return FileResponse(
            index_file,
            headers={
                "Cache-Control": "no-cache, no-store, must-revalidate",
                "Pragma": "no-cache",
                "Expires": "0"
            }
        )
    return JSONResponse({"status": "running", "message": "NotionYar Mini App API is ready"})
