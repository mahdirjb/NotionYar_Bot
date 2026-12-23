import copy
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from unittest.mock import patch

from app.services import notion_service as service


class FakePages:
    def __init__(self):
        self.page = {
            "id": "day-1",
            "properties": {
                **{meta["prop"]: {"checkbox": False} for meta in service.PRAYER_META.values()},
                "Ada?": {"multi_select": []},
            },
        }
        self.return_stale_update = False
        self.update_count = 0

    def retrieve(self, page_id):
        time.sleep(0.01)
        return copy.deepcopy(self.page)

    def update(self, page_id, properties):
        self.update_count += 1
        if self.return_stale_update:
            return copy.deepcopy(self.page)
        self.page["properties"].update(copy.deepcopy(properties))
        return copy.deepcopy(self.page)


class SalahWriteTests(unittest.TestCase):
    def setUp(self):
        self.pages = FakePages()
        self.patcher = patch.object(service, "notion", SimpleNamespace(pages=self.pages))
        self.patcher.start()
        self.addCleanup(self.patcher.stop)

    def test_simultaneous_prayers_keep_both_ada_names(self):
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(service.update_salah_prayer_status, "day-1", key, "ada")
                       for key in ("sobh", "zohr")]
            self.assertTrue(all(future.result() for future in futures))
        parsed = service.parse_salah_page(self.pages.page)
        self.assertEqual(parsed["prayers"]["sobh"]["status"], "ada")
        self.assertEqual(parsed["prayers"]["zohr"]["status"], "ada")

    def test_does_not_confirm_unapplied_write(self):
        self.pages.return_stale_update = True
        self.assertFalse(service.update_salah_prayer_status("day-1", "sobh", "ada"))
        self.assertIsNone(service.bulk_update_salah_prayer_statuses("day-1", {"sobh": "ada"}))

    def test_template_saves_mixed_statuses_once_and_preserves_existing_prayers(self):
        statuses = {"sobh": "ada", "zohr": "qaza", "asr": "unlogged", "maghreb": "none"}
        with patch.object(service, "get_or_create_salah_day", return_value={"id": "day-1"}):
            with ThreadPoolExecutor(max_workers=2) as pool:
                results = list(pool.map(lambda _: service.apply_salah_template("2026-12-08", statuses), range(2)))
            self.assertCountEqual([day["template_applied"] for day in results], [True, False])
            skipped = service.apply_salah_template("2026-12-08", {"sobh": "qaza"})
        self.assertFalse(skipped["template_applied"])
        self.assertEqual(self.pages.update_count, 1)
        self.assertEqual({key: skipped["prayers"][key]["status"] for key in statuses}, statuses)

    def test_template_skips_locked_blank_day(self):
        self.pages.page["properties"]["Ada?"]["multi_select"] = [{"name": service.SALAH_LOCK_MARKER}]
        with patch.object(service, "get_or_create_salah_day", return_value={"id": "day-1"}):
            result = service.apply_salah_template("2026-12-08", {"sobh": "ada"})
        self.assertFalse(result["template_applied"])
        self.assertEqual(self.pages.update_count, 0)

    def test_simultaneous_day_loads_create_one_page(self):
        created = []

        def query(**kwargs):
            time.sleep(0.01)
            return {"results": copy.deepcopy(created)}

        def create(**kwargs):
            page = {"id": "day-1", "properties": kwargs["properties"]}
            created.append(page)
            return copy.deepcopy(page)

        fake_notion = SimpleNamespace(
            data_sources=SimpleNamespace(query=query),
            pages=SimpleNamespace(create=create),
        )
        with patch.object(service, "notion", fake_notion), patch.object(service, "get_salah_data_source_id", return_value="source-1"):
            with ThreadPoolExecutor(max_workers=2) as pool:
                days = list(pool.map(lambda _: service.get_or_create_salah_day("2026-12-08"), range(2)))
        self.assertEqual(len(created), 1)
        self.assertEqual([day["id"] for day in days], ["day-1", "day-1"])


if __name__ == "__main__":
    unittest.main()
