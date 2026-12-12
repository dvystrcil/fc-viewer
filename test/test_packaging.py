"""The README's licence table has a row for every package.json dependency, and each row's
licence is the one the installed package declares. Versions are not in the table: they live
in package.json and package-lock.json, so a Renovate bump needs no README edit and the test
fails only when a licence really changes. compose.yaml builds this checkout and keeps the
store in a volume. Stdlib only: python3 -m unittest discover -s test (after npm ci)"""
import json
import os
import re
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read(name):
    with open(os.path.join(ROOT, name), encoding="utf-8") as f:
        return f.read()


def licence_rows(readme):
    """{package: licence} from the table under '## Licence'. A row may name several
    packages, comma-separated, that share a licence."""
    rows = {}
    for line in readme[readme.index("## Licence"):].splitlines():
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if not line.startswith("|") or len(cells) != 3 or cells[0] in ("Package", "") or set(cells[0]) <= set("-"):
            continue
        for name in cells[0].split(","):
            rows[name.strip()] = cells[1]
    return rows


def installed_licence(name):
    path = os.path.join(ROOT, "node_modules", name, "package.json")
    if not os.path.exists(path):
        raise AssertionError(f"{path} is missing: run `npm ci --ignore-scripts` first")
    with open(path, encoding="utf-8") as f:
        return json.load(f)["license"]


class LicenceTable(unittest.TestCase):
    def setUp(self):
        self.rows = licence_rows(read("README.md"))

    def test_every_dependency_has_a_row(self):
        pkg = json.loads(read("package.json"))
        deps = {**pkg.get("dependencies", {}), **pkg.get("devDependencies", {})}
        self.assertTrue(deps)
        for name in deps:
            with self.subTest(package=name):
                self.assertIn(name, self.rows, f"README licence table has no row for {name}")

    def test_no_row_carries_a_version(self):
        # A version here goes stale on the next Renovate bump (fc-viewer#39).
        for name in self.rows:
            with self.subTest(package=name):
                self.assertNotRegex(name, r"\s\d", f"README licence table: drop the version from '{name}'")

    def test_each_npm_row_states_the_installed_packages_licence(self):
        npm = [n for n in self.rows if os.path.exists(os.path.join(ROOT, "node_modules", n))]
        pkg = json.loads(read("package.json"))
        self.assertGreaterEqual(len(npm), len(pkg.get("dependencies", {})) + len(pkg.get("devDependencies", {})),
                                "node_modules is missing or incomplete: run `npm ci --ignore-scripts` first")
        for name in npm:
            with self.subTest(package=name):
                self.assertEqual(self.rows[name], installed_licence(name),
                                 f"README licence table: {name} declares {installed_licence(name)}")

    def test_a_changed_licence_is_caught(self):
        rows = licence_rows("## Licence\n\n| Package | Licence | Use |\n|---|---|---|\n"
                            "| three | GPL-3.0 | rendering |\n| a, b | MIT | x |\n")
        self.assertEqual(rows, {"three": "GPL-3.0", "a": "MIT", "b": "MIT"})
        self.assertNotEqual(rows["three"], installed_licence("three"))


class Compose(unittest.TestCase):
    def test_builds_this_checkout_and_keeps_the_store_in_a_volume(self):
        c = read("compose.yaml")
        self.assertRegex(c, r"(?m)^\s+build:\s*\.\s*$")
        self.assertRegex(c, r"(?m)^\s+-\s*fc-viewer-data:/data\s*$")
        self.assertRegex(c, r"(?m)^\s+read_only:\s*true\s*$")
        self.assertIn('"8642:8642"', c)


if __name__ == "__main__":
    unittest.main()
