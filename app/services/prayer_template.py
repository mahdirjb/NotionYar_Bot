"""One daily template for the shared Notion Salah database."""
import json
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path
from threading import RLock

from app.config import WEB_CREDENTIALS_FILE
from app.services import state_store
from app.services.notion_service import apply_salah_template

_KEY = "prayer_template_v1"
_FILE = Path(WEB_CREDENTIALS_FILE).parent / "prayer_template.json"
_lock = RLock()


def read():
    with _lock:
        if state_store.is_db_configured():
            return state_store.get_json(_KEY, force_refresh=True) or {}
        return json.loads(_FILE.read_text("utf8")) if _FILE.exists() else {}


def _write(settings):
    if state_store.is_db_configured():
        state_store.set_json(_KEY, settings)
    else:
        _FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = _FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(settings), "utf8")
        os.replace(tmp, _FILE)


def save(enabled, statuses, migrate=False):
    with _lock:
        previous = read()
        if migrate and previous:
            return previous
        settings = dict(enabled=enabled, statuses=statuses, checked=previous.get("checked"))
        _write(settings)
        return settings


def run_today():
    with _lock:
        settings = read()
        today = datetime.now(timezone(timedelta(hours=3, minutes=30))).date().isoformat()
        if not settings.get("enabled") or settings.get("checked") == today:
            return
        day = apply_salah_template(today, settings["statuses"])
        if day is None:
            raise RuntimeError("Daily prayer template write failed")
        # Respect manual entries and locks for the remainder of this day.
        _write(dict(settings, checked=today))
        return day
