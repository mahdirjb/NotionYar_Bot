"""Migrate NotionYar volume state files into PostgreSQL (Supabase).

Usage:
    python scripts/migrate_state_to_db.py --source-dir "C:\\path\\to\\volume-data"

Reads DATABASE_URL from the environment (or --database-url), creates the
`notionyar_app_state` table if needed, imports:
  - reminder_settings.json  -> key "reminder_settings"
  - web_credentials.json    -> key "web_credentials"
  - web_session_secret.txt  -> key "web_session_secret"
and verifies every imported key by reading it back from PostgreSQL.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parents[1]
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))


def main() -> int:
    parser = argparse.ArgumentParser(description="Migrate NotionYar state files to PostgreSQL.")
    parser.add_argument(
        "--source-dir",
        required=True,
        help="Directory containing reminder_settings.json, web_credentials.json, web_session_secret.txt",
    )
    parser.add_argument(
        "--database-url",
        default="",
        help="Optional DATABASE_URL override (otherwise uses DATABASE_URL env var).",
    )
    args = parser.parse_args()

    if args.database_url:
        os.environ["DATABASE_URL"] = args.database_url.strip()

    from app.services import state_store

    if args.database_url:
        state_store.DATABASE_URL = args.database_url.strip()

    if not state_store.is_db_configured():
        print("ERROR: DATABASE_URL is not set.", file=sys.stderr)
        return 1

    src = Path(args.source_dir)
    if not src.is_dir():
        print(f"ERROR: Source directory does not exist: {src}", file=sys.stderr)
        return 1

    state_store.ensure_schema()
    migrated: list[str] = []

    reminders_path = src / "reminder_settings.json"
    if reminders_path.is_file():
        data = json.loads(reminders_path.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("reminders"), list):
            state_store.set_json("reminder_settings", data)
            migrated.append("reminder_settings")

    creds_path = src / "web_credentials.json"
    if creds_path.is_file():
        data = json.loads(creds_path.read_text(encoding="utf-8"))
        if isinstance(data, dict) and data.get("username") and data.get("password_hash"):
            state_store.set_json("web_credentials", data)
            migrated.append("web_credentials")

    secret_path = src / "web_session_secret.txt"
    if secret_path.is_file():
        secret = secret_path.read_text(encoding="utf-8").strip()
        if len(secret) >= 32:
            state_store.set_json("web_session_secret", {"secret": secret})
            migrated.append("web_session_secret")

    if not migrated:
        print("WARNING: No state files found to migrate.", file=sys.stderr)
        return 1

    # Verify read-back cleanly from PostgreSQL without printing secret values
    state_store.clear_cache()
    for key in migrated:
        readback = state_store.get_json(key, force_refresh=True)
        if not isinstance(readback, dict):
            print(f"ERROR: Verification failed for key '{key}'", file=sys.stderr)
            return 1
        if key == "reminder_settings":
            print(f"VERIFIED {key}: {len(readback.get('reminders', []))} reminder(s)")
        elif key == "web_credentials":
            print(f"VERIFIED {key}: username='{readback.get('username')}', session_version={readback.get('session_version', 1)}")
        elif key == "web_session_secret":
            print(f"VERIFIED {key}: length={len(str(readback.get('secret', '')))} chars")

    print(f"Migration complete ({len(migrated)} keys stored in '{state_store.STATE_TABLE}').")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
