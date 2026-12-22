"""The themes store: a theme the browser read from an extension, saved, listed, served, deleted."""
import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import server  # noqa: E402

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
THEME = {"extension": "acme.fixture-themes", "label": "Fixture Dark (by Acme)", "uiTheme": "vs-dark", "name": "Fixture Dark",
         "type": "dark", "colors": {"editor.background": "#202020", "focusBorder": "#ff00ff"}}


class Api(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.httpd = server.make_server(("127.0.0.1", 0), data_dir=self.tmp.name)
        self.base = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.tmp.cleanup()

    def call(self, method, path, obj=None):
        data = json.dumps(obj).encode() if obj is not None else None
        r = urllib.request.Request(self.base + path, data=data, method=method, headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(r) as resp:
                return resp.status, json.loads(resp.read())
        except urllib.error.HTTPError as e:
            with e:
                return e.code, json.loads(e.read())

    def test_saved_listed_served_and_deleted(self):
        st, t = self.call("POST", "/api/themes", THEME)
        self.assertEqual(st, 201)
        self.assertEqual(t["id"], "acme-fixture-themes-fixture-dark-by-acme")
        self.assertEqual((t["name"], t["type"], t["colors"]), ("Fixture Dark", "dark", THEME["colors"]))
        self.assertEqual(t["source"]["extension"], "acme.fixture-themes")
        self.assertEqual(t["source"]["url"], "https://open-vsx.org/extension/acme/fixture-themes")
        self.assertEqual(os.listdir(os.path.join(self.tmp.name, "themes")), [t["id"] + ".json"])
        self.assertEqual(self.call("GET", "/api/themes")[1], {"themes": [
            {"id": t["id"], "name": "Fixture Dark", "type": "dark", "extension": "acme.fixture-themes"}]})
        self.assertEqual(self.call("GET", f"/api/themes/{t['id']}")[1], t)
        self.assertEqual(self.call("DELETE", f"/api/themes/{t['id']}")[0], 200)
        self.assertEqual(self.call("GET", f"/api/themes/{t['id']}")[0], 404)

    def test_the_same_theme_again_replaces_it(self):
        self.call("POST", "/api/themes", THEME)
        self.call("POST", "/api/themes", {**THEME, "colors": {"editor.background": "#111111"}})
        themes = self.call("GET", "/api/themes")[1]["themes"]
        self.assertEqual(len(themes), 1)
        self.assertEqual(self.call("GET", "/api/themes/" + themes[0]["id"])[1]["colors"], {"editor.background": "#111111"})

    def test_only_hex_colours_are_kept(self):
        st, t = self.call("POST", "/api/themes", {**THEME, "extra": "x", "colors": {
            "editor.background": "#202020", "a": "red;}</style>", "b": 5, "<script>": "#ffffff", "input.background": "#fff8"}})
        self.assertEqual(st, 201)
        self.assertEqual(t["colors"], {"editor.background": "#202020", "input.background": "#fff8"})
        self.assertNotIn("extra", t)

    def test_bad_bodies_are_400_and_store_nothing(self):
        for bad in ([], {"url": "acme.fixture-themes"}, {**THEME, "extension": "../../etc"}, {**THEME, "extension": "acme"},
                    {**THEME, "extension": None}, {**THEME, "type": "blue"}, {**THEME, "type": ["dark"]}, {**THEME, "name": 5},
                    {**THEME, "label": ""}, {**THEME, "colors": []}, {**THEME, "colors": {}}, {**THEME, "colors": {"a": "red"}},
                    {**THEME, "name": "x" * (300 << 10)}):
            self.assertEqual(self.call("POST", "/api/themes", bad)[0], 400, str(bad)[:80])
        self.assertEqual(os.listdir(os.path.join(self.tmp.name, "themes")), [])

    def test_ids_are_safe(self):
        self.assertEqual(self.call("GET", "/api/themes/..%2Fstore")[0], 404)
        self.assertEqual(self.call("DELETE", "/api/themes/..%2F..%2Fserver")[0], 404)


class NoDownloader(unittest.TestCase):
    """The browser fetches themes (web/lib/vsix.js), so a server with no internet access can still import them."""

    def test_the_server_has_no_theme_downloader(self):
        self.assertFalse(os.path.exists(os.path.join(ROOT, "themeimport.py")))
        with open(os.path.join(ROOT, "server.py")) as f:
            src = f.read()
        for word in ("themeimport", "eclipsecontent", "marketplace.visualstudio.com"):
            self.assertNotIn(word, src)


if __name__ == "__main__":
    unittest.main()
