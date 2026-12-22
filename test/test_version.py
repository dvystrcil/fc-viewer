"""The running version: from package.json, in GET /api/config, shown in the page's top bar, present in the image."""
import json
import os
import sys
import tempfile
import unittest

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
sys.path.insert(0, ROOT)
import server  # noqa: E402


def read(path):
    with open(os.path.join(ROOT, path)) as f:
        return f.read()


class Version(unittest.TestCase):
    def test_it_is_package_json_s_version(self):
        self.assertRegex(server.VERSION, r"^\d+\.\d+\.\d+$")
        self.assertEqual(server.VERSION, json.loads(read("package.json"))["version"])

    def test_a_missing_or_broken_package_json_is_no_version_not_a_crash(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "package.json")
            self.assertIsNone(server.read_version(p))
            for bad in ("not json", "[]", "{}", '{"version": 3}'):
                with open(p, "w") as f:
                    f.write(bad)
                self.assertIsNone(server.read_version(p), bad)

    def test_the_final_image_has_package_json(self):
        final = read("Dockerfile").split("\nFROM ")[-1]
        self.assertRegex(final, r"(?m)^COPY (?!--from)[^\n]*\bpackage\.json\b[^\n]* \./$")

    def test_the_page_shows_it(self):
        self.assertIn('id="ver"', read("web/index.html"))
        self.assertRegex(read("web/app.js"), r"showVersion\(cfg\.version\)")


if __name__ == "__main__":
    unittest.main()
