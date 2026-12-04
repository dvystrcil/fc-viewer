"""The README's licence table names every package.json dependency at its pinned version
(Renovate bumps package.json, and the table has to follow), and compose.yaml builds this
checkout and keeps the store in a volume. Stdlib only: python3 -m unittest discover -s test"""
import json
import os
import re
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read(name):
    with open(os.path.join(ROOT, name), encoding="utf-8") as f:
        return f.read()


class LicenceTable(unittest.TestCase):
    def test_every_dependency_is_listed_at_its_pinned_version(self):
        pkg = json.loads(read("package.json"))
        readme = read("README.md")
        table = readme[readme.index("## Licence"):]
        deps = {**pkg.get("dependencies", {}), **pkg.get("devDependencies", {})}
        self.assertTrue(deps)
        for name, version in deps.items():
            with self.subTest(package=name):
                self.assertRegex(table, rf"\|\s*{re.escape(name)} {re.escape(version)}\s*\|",
                                 f"README licence table: {name} {version}")


class Compose(unittest.TestCase):
    def test_builds_this_checkout_and_keeps_the_store_in_a_volume(self):
        c = read("compose.yaml")
        self.assertRegex(c, r"(?m)^\s+build:\s*\.\s*$")
        self.assertRegex(c, r"(?m)^\s+-\s*fc-viewer-data:/data\s*$")
        self.assertRegex(c, r"(?m)^\s+read_only:\s*true\s*$")
        self.assertIn('"8642:8642"', c)


if __name__ == "__main__":
    unittest.main()
