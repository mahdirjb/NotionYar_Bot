# app/config.py

import os
from dotenv import load_dotenv

load_dotenv()

BOT_TOKEN = os.getenv("BOT_TOKEN")
NOTION_TOKEN = os.getenv("NOTION_TOKEN")
WEBAPP_URL = os.getenv("WEBAPP_URL", "").strip()
PORT = int(os.getenv("PORT", "8000"))

# Optional PostgreSQL URL (e.g. Supabase Session/Transaction Pooler) for stateless
# persistence of reminders, web login credentials, and web session secret.
DATABASE_URL = os.getenv("DATABASE_URL", "").strip()
DB_CONNECT_TIMEOUT = int(os.getenv("DB_CONNECT_TIMEOUT", "10"))

# Standalone web access. Prefer WEB_LOGIN_PASSWORD_HASH in production.
WEB_LOGIN_USERNAME = os.getenv("WEB_LOGIN_USERNAME", "").strip()
WEB_LOGIN_PASSWORD = os.getenv("WEB_LOGIN_PASSWORD", "")
WEB_LOGIN_PASSWORD_HASH = os.getenv("WEB_LOGIN_PASSWORD_HASH", "").strip()
WEB_SESSION_SECRET = os.getenv("WEB_SESSION_SECRET", "").strip()
WEB_SESSION_DAYS = int(os.getenv("WEB_SESSION_DAYS", "30"))
WEB_COOKIE_SECURE = os.getenv("WEB_COOKIE_SECURE", "true").lower() == "true"
WEB_CREDENTIALS_FILE = os.getenv(
    "WEB_CREDENTIALS_FILE",
    os.path.join("data", "web_credentials.json"),
).strip()
WEB_SESSION_SECRET_FILE = os.getenv(
    "WEB_SESSION_SECRET_FILE",
    os.path.join(os.path.dirname(WEB_CREDENTIALS_FILE) or ".", "web_session_secret.txt"),
).strip()
REMINDER_SETTINGS_FILE = os.getenv(
    "REMINDER_SETTINGS_FILE",
    os.path.join("data", "reminder_settings.json"),
).strip()
ALLOWED_HOSTS = [
    host.strip()
    for host in os.getenv("ALLOWED_HOSTS", "").split(",")
    if host.strip()
]


def _clean_database_id(raw_id: str | None) -> str | None:
    """
    Cleans Notion Database or Page ID by removing URL prefixes and query params (like ?v=...).
    """
    if not raw_id:
        return None
    cleaned = raw_id.strip()
    if "?" in cleaned:
        cleaned = cleaned.split("?")[0]
    if "/" in cleaned:
        cleaned = cleaned.split("/")[-1]
    return cleaned


NOTION_DBID_TIME_TRACKER = _clean_database_id(
    os.getenv("NOTION_DBID_TIME_TRACKER") or
    os.getenv("NOTION_DBID_Time_Tracker") or
    os.getenv("NOTION_DATABASE_ID")
)

NOTION_DBID_LIFE_TRACKER = _clean_database_id(os.getenv("NOTION_DBID_LIFE_TRACKER"))
NOTION_DBID_HABITS = _clean_database_id(os.getenv("NOTION_DBID_HABITS"))
NOTION_DBID_SALAH = _clean_database_id(os.getenv("NOTION_DBID_SALAH") or "1c4a75a2561481aab7fcc7314229e177")
NOTION_DBID_QURAN = _clean_database_id(os.getenv("NOTION_DBID_QURAN") or "1daa75a2561480948fcdc5efb2d392d9")
NOTION_DBID_NOTES = _clean_database_id(
    os.getenv("NOTION_DBID_NOTES") or "1cca75a2561481c58471ed3db4251405"
)


# Default Page ID for Life Tracker 'Intervals' relation field
NOTION_LIFE_TRACKER_INTERVALS_PAGE_ID = _clean_database_id(
    os.getenv("NOTION_LIFE_TRACKER_INTERVALS_PAGE_ID") or "1e3a75a2561480ba972bcecbf620304f"
)


def _parse_user_ids(env_var_name: str) -> list[int]:
    raw = os.getenv(env_var_name, "")
    return [int(uid.strip()) for uid in raw.split(",") if uid.strip().isdigit()]


# Role-based User ID Lists
ADMIN_USERS = _parse_user_ids("ADMIN_USERS")
MANAGER_USERS = _parse_user_ids("MANAGER_USERS")
MEMBER_USERS = _parse_user_ids("MEMBER_USERS")
GUEST_USERS = _parse_user_ids("GUEST_USERS")

# Fallback: Anyone in legacy ALLOWED_USERS defaults to admin if no explicit ADMIN_USERS set, or standard MEMBER
LEGACY_ALLOWED = _parse_user_ids("ALLOWED_USERS")
if not ADMIN_USERS and LEGACY_ALLOWED:
    ADMIN_USERS.extend(LEGACY_ALLOWED)

if LEGACY_ALLOWED:
    for uid in LEGACY_ALLOWED:
        if uid not in ADMIN_USERS and uid not in MANAGER_USERS and uid not in MEMBER_USERS and uid not in GUEST_USERS:
            MEMBER_USERS.append(uid)
