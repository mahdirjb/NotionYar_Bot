import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

from app.services import prayer_template as template


class PrayerScheduleTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.enterContext(patch.object(template, "_FILE", Path(directory.name) / "settings.json"))
        self.enterContext(patch.object(template.state_store, "is_db_configured", return_value=False))
        self.clock = self.enterContext(patch.object(template, "datetime"))
        self.clock.now.return_value = datetime(2026, 12, 31, 23, 59)
        self.apply = self.enterContext(patch.object(template, "apply_salah_template"))
        self.apply.return_value = {"template_applied": True}
        template.save(True, {"sobh": "ada"})

    def test_once_per_day_even_after_edit(self):
        template.run_today()
        template.save(True, {"sobh": "qaza"})
        template.run_today()
        self.apply.assert_called_once_with("2026-12-31", {"sobh": "ada"})
        self.clock.now.return_value = datetime(2027, 1, 1, 0, 1)
        template.run_today()
        self.apply.assert_called_with("2027-01-01", {"sobh": "qaza"})
        self.assertEqual(self.apply.call_count, 2)

    def test_migration_does_not_override_disabled_schedule(self):
        template.save(False, {"sobh": "ada"})
        template.save(True, {"sobh": "qaza"}, migrate=True)
        template.run_today()
        self.apply.assert_not_called()

    def test_retries_failure_but_respects_skipped_day(self):
        self.apply.side_effect = [None, {"template_applied": False}]
        with self.assertRaises(RuntimeError):
            template.run_today()
        template.run_today()
        template.run_today()
        self.assertEqual(self.apply.call_count, 2)
