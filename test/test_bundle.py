"""Bundles: one revision made of several model files in a .zip (an optional bundle.json gives
their order and labels). The server checks the zip when it's pushed; the browser draws every
file in one tree. Stdlib only."""
import io
import json
import os
import re
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import server  # noqa: E402


def bundle(members, comp=zipfile.ZIP_STORED):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", comp) as z:
        for name, data in members.items():
            z.writestr(name, data)
    return buf.getvalue()


class Push(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = server.Store(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_a_zip_of_model_files_is_a_revision(self):
        rec, _ = self.store.add("printer", "printer.zip", bundle({"a.FCStd": b"x", "b.step": b"y"}), "both")
        self.assertEqual((rec["rev"], rec["ext"]), (1, "zip"))

    def test_a_manifest_naming_its_files_is_fine(self):
        man = json.dumps({"files": [{"file": "b.step", "label": "B"}, {"file": "a.FCStd"}]})
        self.store.add("printer", "printer.zip", bundle({"bundle.json": man, "a.FCStd": b"x", "b.step": b"y"}))

    def test_bad_bundles_are_refused(self):
        bad = {
            "not a zip": b"PK not really",
            "no model file": bundle({"readme.txt": b"hi"}),
            "a zip inside": bundle({"a.FCStd": b"x", "inner.zip": bundle({"b.step": b"y"})}),
            "a path out": bundle({"../a.FCStd": b"x"}),
            "a folder": bundle({"sub/a.FCStd": b"x"}),
            "manifest not json": bundle({"bundle.json": b"{", "a.FCStd": b"x"}),
            "manifest names a missing file": bundle({"bundle.json": json.dumps({"files": [{"file": "z.step"}]}), "a.FCStd": b"x"}),
            "manifest names a non-model": bundle({"bundle.json": json.dumps({"files": [{"file": "n.txt"}]}), "n.txt": b"x"}),
            "manifest label not text": bundle({"bundle.json": json.dumps({"files": [{"file": "a.FCStd", "label": 3}]}), "a.FCStd": b"x"}),
        }
        for why, data in bad.items():
            with self.subTest(why), self.assertRaises(server.BadRequest):
                self.store.add("printer", "printer.zip", data)
        self.assertIsNone(self.store.record("printer", 1))

    def test_the_push_form_and_the_docs_offer_zip(self):
        root = os.path.join(os.path.dirname(__file__), "..")
        with open(os.path.join(root, "web", "app.js")) as f:
            self.assertTrue(re.search(r"accept: '[^']*\.zip", f.read()), "the push form's file input accepts .zip")
        with open(os.path.join(root, "README.md")) as f:
            self.assertIn("## Bundles", f.read())


if __name__ == "__main__":
    unittest.main()
