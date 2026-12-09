import unittest
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient
from notion_client.errors import APIResponseError

from app import webapp
from app.services.notion_service import record_notion_failure


def notion_validation_error():
    return APIResponseError(
        code="validation_error",
        status=400,
        message="Type is not a property of this data source",
        headers=httpx.Headers(),
        raw_body_text="{}",
    )


class MutationErrorTests(unittest.TestCase):
    def setUp(self):
        webapp.app.dependency_overrides[webapp.get_current_user] = lambda: {"id": 1}
        self.addCleanup(webapp.app.dependency_overrides.clear)
        self.client = TestClient(webapp.app, raise_server_exceptions=False)
        self.addCleanup(self.client.close)

    def test_create_reports_notion_validation_reason(self):
        with patch.object(webapp, "add_life_tracker_entry", side_effect=notion_validation_error()):
            response = self.client.post("/api/life-tracker/create", json={"event_type": "خرید", "date_iso": "2026-12-09"})
        self.assertEqual(response.status_code, 422)
        self.assertIn("Type is not a property", response.json()["detail"])

    def test_swallowed_service_error_is_reported(self):
        def fail_update(*args):
            record_notion_failure(notion_validation_error())
            return False

        with patch.object(webapp, "update_habit_entry", side_effect=fail_update):
            response = self.client.post("/api/habits/update-status", json={"page_id": "page", "habit_key": "bt", "select_val": "1-💪 کامل"})
        self.assertEqual(response.status_code, 422)
        self.assertIn("Type is not a property", response.json()["detail"])


if __name__ == "__main__":
    unittest.main()
