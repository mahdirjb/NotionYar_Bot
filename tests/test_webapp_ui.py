import re
import unittest
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path


STATIC = Path(__file__).resolve().parents[1] / "app" / "static"


class AppMarkup(HTMLParser):
    def __init__(self):
        super().__init__()
        self.ids = Counter()
        self.dialogs = {}
        self.references = set()
        self.assets = set()
        self.version = None
        self.current_dialog = None

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if "id" in attrs:
            self.ids[attrs["id"]] += 1
        for key in ("aria-controls", "aria-labelledby", "aria-describedby", "for"):
            self.references.update(attrs.get(key, "").split())
        if tag == "meta" and attrs.get("name") == "app-version":
            self.version = attrs["content"]
        if tag in ("script", "link"):
            self.assets.add(attrs.get("src") or attrs.get("href"))
        if tag == "dialog":
            self.current_dialog = attrs["id"]
            self.dialogs[self.current_dialog] = (attrs, set())
        if self.current_dialog:
            self.dialogs[self.current_dialog][1].update(attrs.get("class", "").split())

    def handle_endtag(self, tag):
        if tag == "dialog":
            self.current_dialog = None


class WebAppUiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.page = AppMarkup()
        cls.page.feed((STATIC / "index.html").read_text(encoding="utf-8"))
        cls.page.close()

    def test_control_references_are_unambiguous(self):
        self.assertEqual([key for key, count in self.page.ids.items() if count > 1], [])
        self.assertEqual(self.page.references.difference(self.page.ids), set())

    def test_dialogs_have_names_and_shared_sheets_have_controls(self):
        for key, (attrs, classes) in self.page.dialogs.items():
            with self.subTest(dialog=key):
                self.assertTrue(attrs.get("aria-labelledby") or attrs.get("aria-label"))
                if "app-sheet" in classes:
                    required = {"modal-header", "modal-body", "btn-modal-close"}
                    self.assertEqual(required - classes, set())

    def test_shell_cache_matches_loaded_assets(self):
        worker = (STATIC / "service-worker.js").read_text(encoding="utf-8")
        version = self.page.version
        self.assertTrue(version)
        self.assertRegex(worker, rf"""const APP_VERSION\s*=\s*["']{re.escape(version)}["']""")
        for filename in ("app.js", "backup.js", "app.css", "ui.css"):
            self.assertIn(f"/static/{filename}?v={version}", self.page.assets)
            self.assertIn(f"/static/{filename}?v=${{APP_VERSION}}", worker)
