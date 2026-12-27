import copy
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from app.services import reminder_settings_service, state_store
import app.webapp as webapp


class FakeStateStore:
    def __init__(self, initial=None):
        self.data = copy.deepcopy(initial or {})

    def is_db_configured(self):
        return True

    def get_json(self, key, *, force_refresh=False):
        val = self.data.get(key)
        return copy.deepcopy(val) if val is not None else None

    def set_json(self, key, value):
        self.data[key] = copy.deepcopy(value)


class StateStoreTests(unittest.TestCase):
    def test_normalize_database_url_adds_sslmode_for_supabase(self):
        url = "postgres://user:pass@aws-0-us-west-2.pooler.supabase.com:5432/postgres"
        normalized = state_store.normalize_database_url(url)
        self.assertTrue(normalized.startswith("postgresql://"))
        self.assertIn("sslmode=require", normalized)

    def test_normalize_database_url_keeps_localhost_without_sslmode(self):
        url = "postgresql://user:pass@localhost:5432/notionyar"
        normalized = state_store.normalize_database_url(url)
        self.assertEqual(normalized, url)

    def test_reminders_use_db_and_seed_from_legacy_file_once(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            legacy_file = Path(tmpdir) / "reminder_settings.json"
            legacy_file.write_text(
                json.dumps(
                    {
                        "reminders": [
                            {
                                "id": "legacy-1",
                                "name": "یادآور قدیمی",
                                "time": "21:15",
                                "enabled": True,
                                "model": "compact",
                                "questions": ["habits", "prayers"],
                            }
                        ]
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            fake_db = FakeStateStore()
            with (
                mock.patch.object(reminder_settings_service, "REMINDER_SETTINGS_FILE", str(legacy_file)),
                mock.patch.object(reminder_settings_service, "state_store", fake_db),
            ):
                loaded = reminder_settings_service.list_reminders()
                self.assertEqual(len(loaded), 1)
                self.assertEqual(loaded[0]["id"], "legacy-1")
                self.assertIn("reminder_settings", fake_db.data)

                # Delete legacy file — subsequent reads & writes must work purely from DB
                legacy_file.unlink()
                saved = reminder_settings_service.save_reminder(
                    {
                        "name": "یادآور صبحگاهی",
                        "time": "08:00",
                        "enabled": True,
                        "model": "questions",
                        "questions": ["quran"],
                    },
                    reminder_id="morning-1",
                )
                self.assertEqual(saved["id"], "morning-1")
                self.assertFalse(legacy_file.exists())

                all_items = reminder_settings_service.list_reminders()
                self.assertEqual([item["id"] for item in all_items], ["morning-1", "legacy-1"])

                self.assertTrue(reminder_settings_service.delete_reminder("legacy-1"))
                self.assertEqual([item["id"] for item in reminder_settings_service.list_reminders()], ["morning-1"])

    def test_web_credentials_and_session_secret_persist_in_db_without_volume(self):
        fake_db = FakeStateStore()
        with tempfile.TemporaryDirectory() as tmpdir:
            missing_creds = str(Path(tmpdir) / "nonexistent" / "web_credentials.json")
            missing_secret = str(Path(tmpdir) / "nonexistent" / "web_session_secret.txt")
            with (
                mock.patch.object(webapp, "state_store", fake_db),
                mock.patch.object(webapp, "WEB_CREDENTIALS_FILE", missing_creds),
                mock.patch.object(webapp, "WEB_SESSION_SECRET_FILE", missing_secret),
                mock.patch.object(webapp, "WEB_SESSION_SECRET", ""),
                mock.patch.object(webapp, "_runtime_web_session_secret", None),
            ):
                webapp.configure_web_credentials("mahdi_admin", "SuperSecretPass123")
                self.assertIn("web_credentials", fake_db.data)
                self.assertIn("web_session_secret", fake_db.data)
                self.assertFalse(Path(missing_creds).exists())
                self.assertFalse(Path(missing_secret).exists())

                creds = webapp._load_web_credentials()
                self.assertIsNotNone(creds)
                self.assertEqual(creds["username"], "mahdi_admin")
                self.assertTrue(webapp._verify_web_password("SuperSecretPass123", creds))
                self.assertFalse(webapp._verify_web_password("WrongPassword", creds))

                token = webapp._create_web_session("mahdi_admin")
                # Simulate fresh container restart (clear runtime secret cache)
                webapp._runtime_web_session_secret = None
                self.assertEqual(webapp._verify_web_session(token), "mahdi_admin")

    def test_file_fallback_works_when_database_url_is_empty(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            rem_file = Path(tmpdir) / "reminder_settings.json"
            with (
                mock.patch.object(reminder_settings_service, "REMINDER_SETTINGS_FILE", str(rem_file)),
                mock.patch.object(state_store, "DATABASE_URL", ""),
            ):
                reminders = reminder_settings_service.list_reminders()
                self.assertEqual(len(reminders), 1)
                self.assertTrue(rem_file.exists())


if __name__ == "__main__":
    unittest.main()
