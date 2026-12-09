import unittest
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from types import SimpleNamespace
from unittest.mock import patch

from app.services import notion_service as service


class LifeTrackerPersistenceTests(unittest.TestCase):
    def setUp(self):
        service.invalidate_life_entries_cache()
        self.addCleanup(service.invalidate_life_entries_cache)

    def test_create_uses_data_source_parent_and_invalidates_history(self):
        captured = {}

        def create(**kwargs):
            captured.update(kwargs)
            return {"id": "new-page"}

        with patch.object(service, "get_life_tracker_data_source_id", return_value="life-source"), \
             patch.object(service, "notion", SimpleNamespace(pages=SimpleNamespace(create=create))), \
             patch.object(service, "_query_life_tracker_entries_uncached", return_value=[{"id": "old-page"}]) as query:
            self.assertEqual(service.query_life_tracker_entries()[0]["id"], "old-page")
            self.assertEqual(service.add_life_tracker_entry("خرید", "خرید", "2026-12-09")["id"], "new-page")
            service.query_life_tracker_entries()
            self.assertEqual(query.call_count, 2)

        self.assertEqual(captured["parent"], {"data_source_id": "life-source"})

    def test_full_history_is_shared_within_cache_window(self):
        with patch.object(service, "_query_life_tracker_entries_uncached", return_value=[{"id": "a"}]) as query:
            first = service.query_life_tracker_entries()
            first[0]["id"] = "changed-locally"
            second = service.query_life_tracker_entries()
        self.assertEqual(second[0]["id"], "a")
        self.assertEqual(query.call_count, 1)

    def test_write_invalidation_does_not_wait_for_slow_history_read(self):
        started = Event()
        release = Event()

        def slow_query(*args):
            started.set()
            release.wait(5)
            return [{"id": "stale"}]

        with patch.object(service, "_query_life_tracker_entries_uncached", side_effect=slow_query):
            with ThreadPoolExecutor(max_workers=2) as pool:
                reading = pool.submit(service.query_life_tracker_entries)
                self.assertTrue(started.wait(1))
                invalidating = pool.submit(service.invalidate_life_entries_cache)
                try:
                    invalidating.result(timeout=0.5)
                finally:
                    release.set()
                reading.result(timeout=1)
        self.assertIsNone(service._life_entries_cache)


if __name__ == "__main__":
    unittest.main()
