"""The top bar links to the source repo with the github-corners octocat (MIT, credited in
the README), on the LAN server and the public one alike. Stdlib only."""
import os
import re
import tempfile
import threading
import unittest
import urllib.request
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import server  # noqa: E402

REPO = "https://github.com/dvystrcil/fc-viewer"


def read(name):
    with open(os.path.join(ROOT, name), encoding="utf-8") as f:
        return f.read()


def link(html):
    m = re.search(r'<a\b[^>]*class="gh"[^>]*>.*?</a>', html, re.S)
    return m.group(0) if m else ""


class RepoLink(unittest.TestCase):
    def test_the_bar_links_to_the_repo_in_a_new_tab(self):
        a = link(read("web/index.html"))
        self.assertIn(f'href="{REPO}"', a)
        self.assertIn('target="_blank"', a)
        self.assertRegex(a, r'rel="[^"]*\bnoopener\b')
        self.assertRegex(a, r'aria-label="[^"]*GitHub')

    def test_it_is_the_octocat_with_an_arm_that_waves(self):
        a = link(read("web/index.html"))
        self.assertIn('class="octo-arm"', a)
        self.assertIn('class="octo-body"', a)
        css = read("web/style.css")
        self.assertRegex(css, r"\.gh:(hover|focus-visible)[^{]*\.octo-arm[^{]*\{[^}]*animation")
        self.assertIn("@keyframes octocat-wave", css)
        self.assertRegex(css, r"prefers-reduced-motion[^{]*\{[^}]*\.octo-arm")

    def test_the_readme_credits_github_corners(self):
        table = read("README.md")[read("README.md").index("## Licence"):]
        self.assertRegex(table, r"github-corners.*MIT")

    def test_both_servers_serve_it(self):
        with tempfile.TemporaryDirectory() as d:
            for public in (False, True):
                httpd = server.make_server(("127.0.0.1", 0), data_dir=d, public=public)
                threading.Thread(target=httpd.serve_forever, daemon=True).start()
                try:
                    with urllib.request.urlopen(f"http://127.0.0.1:{httpd.server_address[1]}/") as r:
                        self.assertIn(f'href="{REPO}"', r.read().decode(), "public" if public else "LAN")
                finally:
                    httpd.shutdown()
                    httpd.server_close()


if __name__ == "__main__":
    unittest.main()
