"""Public read-only mode (issue #8): per-revision public flags set on the LAN server, and a
--public server on the same store that serves only those revisions and refuses every write.
Stdlib only."""
import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import server  # noqa: E402

PNG = server.PNG_MAGIC + b"\0" * 32


class Client:
    def __init__(self, httpd):
        self.httpd = httpd
        self.base = f"http://127.0.0.1:{httpd.server_address[1]}"
        threading.Thread(target=httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()

    def req(self, method, path, data=None, headers=None):
        r = urllib.request.Request(self.base + path, data=data, method=method, headers=headers or {})
        try:
            with urllib.request.urlopen(r) as resp:
                return resp.status, resp.headers, resp.read()
        except urllib.error.HTTPError as e:
            with e:
                return e.code, e.headers, e.read()

    def json(self, method, path, data=None):
        st, _, body = self.req(method, path, data)
        return st, json.loads(body)

    def push(self, name, filename, body):
        q = urllib.parse.urlencode({"filename": filename, "message": f"{filename} msg"})
        return self.json("POST", f"/api/models/{urllib.parse.quote(name, safe='')}?{q}", body)

    def set_meta(self, name, patch):
        return self.json("PUT", f"/api/models/{urllib.parse.quote(name, safe='')}/meta", json.dumps(patch).encode())


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.lan = Client(server.make_server(("127.0.0.1", 0), data_dir=self.tmp.name))
        # bracket r1 r2 r3 (r1 and r3 public); draft r1 (none public)
        for i in (1, 2, 3):
            self.lan.push("bracket", f"bracket-{i}.step", f"rev {i}".encode())
        self.lan.push("draft", "draft.step", b"secret")
        self.q = [0, 0, 0.7071067811865476, 0.7071067811865476]

    def tearDown(self):
        self.lan.close()
        if getattr(self, "pub", None):
            self.pub.close()
        self.tmp.cleanup()

    def start_public(self):
        self.pub = Client(server.make_server(("127.0.0.1", 0), data_dir=self.tmp.name, public=True))
        return self.pub


class Flags(Base):
    """the LAN server sets and shows the flags"""

    def test_public_flags_round_trip_and_show_on_revisions_and_names(self):
        st, m = self.lan.set_meta("bracket", {"public": [3, 1, 3]})
        self.assertEqual((st, m), (200, {"public": [1, 3]}))
        _, info = self.lan.json("GET", "/api/models/bracket")
        self.assertEqual([r["public"] for r in info["revisions"]], [True, False, True])
        self.assertEqual(info["meta"], {"public": [1, 3]})
        names = {m["name"]: m for m in self.lan.json("GET", "/api/models")[1]["models"]}
        self.assertEqual((names["bracket"]["public"], names["draft"]["public"]), (2, 0))

    def test_a_patch_touches_only_its_own_keys(self):
        self.lan.set_meta("bracket", {"orientation": self.q})
        self.lan.set_meta("bracket", {"public": [2]})
        self.assertEqual(self.lan.json("GET", "/api/models/bracket/meta")[1], {"orientation": self.q, "public": [2]})
        self.lan.set_meta("bracket", {"orientation": None})
        self.assertEqual(self.lan.json("GET", "/api/models/bracket/meta")[1], {"public": [2]})
        self.lan.set_meta("bracket", {"public": None})
        self.assertEqual(self.lan.json("GET", "/api/models/bracket/meta")[1], {})

    def test_bad_public_values_are_refused(self):
        for bad in ([4], [0], ["1"], [True], "1", 1, {"1": True}):
            self.assertEqual(self.lan.set_meta("bracket", {"public": bad})[0], 400, bad)
        self.assertEqual(self.lan.json("GET", "/api/models/bracket/meta")[1], {})

    def test_mode_is_private_on_the_lan_server(self):
        self.assertEqual(self.lan.json("GET", "/api/config")[1], {"mode": "private", "converter": False, "version": server.VERSION})


class PublicMode(Base):
    """the --public server on the same store"""

    def setUp(self):
        super().setUp()
        self.lan.set_meta("bracket", {"public": [1, 3], "orientation": self.q})
        self.lan.req("POST", "/api/models/bracket/2/thumbnail", PNG)
        self.lan.req("POST", "/api/models/bracket/3/thumbnail", PNG)
        self.start_public()

    def test_static_caching_is_the_same_as_on_the_lan(self):
        """issue #28: the gallery behind Cloudflare gets validators, no-cache app code, immutable vendor files"""
        with open(os.path.join(server.ROOT, "node_modules", "occt-import-js", "package.json")) as f:
            wasm = f"/vendor/occt@{json.load(f)['version']}/occt-import-js.wasm"
        self.assertIn(wasm.rsplit("/", 1)[0] + "/", self.pub.req("GET", "/occt-worker.js")[2].decode())
        for path, cache in (("/", "no-cache"), ("/app.js", "no-cache"), (wasm, "public, max-age=31536000, immutable")):
            st, h, _ = self.pub.req("GET", path)
            self.assertEqual((st, h["Cache-Control"]), (200, cache), path)
            st, _, body = self.pub.req("GET", path, headers={"If-None-Match": h["ETag"]})
            self.assertEqual((st, body), (304, b""), path)

    def test_mode_is_public(self):
        self.assertEqual(self.pub.json("GET", "/api/config")[1], {"mode": "public", "converter": False})

    def test_lists_only_names_with_public_revisions_and_counts_only_those(self):
        models = self.pub.json("GET", "/api/models")[1]["models"]
        self.assertEqual([m["name"] for m in models], ["bracket"])
        self.assertEqual((models[0]["revisions"], models[0]["latest"]["rev"]), (2, 3))
        self.assertNotIn("public", models[0])
        self.assertEqual(models[0]["thumbnail"], "/api/models/bracket/3/thumbnail")

    def test_a_name_shows_only_its_public_revisions_and_its_orientation(self):
        st, info = self.pub.json("GET", "/api/models/bracket")
        self.assertEqual(st, 200)
        self.assertEqual([r["rev"] for r in info["revisions"]], [1, 3])
        self.assertEqual(info["meta"], {"orientation": self.q})
        self.assertEqual(self.pub.json("GET", "/api/models/bracket/meta")[1], {"orientation": self.q})

    def test_names_without_public_revisions_are_404_everywhere(self):
        for path in ("/api/models/draft", "/api/models/draft/meta", "/api/models/draft/1", "/api/models/draft/latest",
                     "/api/models/draft/1/thumbnail", "/api/models/nope", "/api/models/nope/1"):
            self.assertEqual(self.pub.req("GET", path)[0], 404, path)

    def test_files_and_thumbnails_of_private_revisions_are_404(self):
        st, h, body = self.pub.req("GET", "/api/models/bracket/1")
        self.assertEqual((st, body), (200, b"rev 1"))
        self.assertEqual(h["Cache-Control"], f"public, max-age={server.PUBLIC_MAX_AGE}")
        self.assertEqual(self.pub.req("GET", "/api/models/bracket/2")[0], 404)
        self.assertEqual(self.pub.req("GET", "/api/models/bracket/2/thumbnail")[0], 404)
        self.assertEqual(self.pub.req("GET", "/api/models/bracket/3/thumbnail")[0], 200)
        self.assertEqual(self.pub.req("GET", "/api/models/bracket/latest")[2], b"rev 3")

    def test_latest_is_the_newest_public_revision(self):
        self.lan.set_meta("bracket", {"public": [1]})
        self.assertEqual(self.pub.req("GET", "/api/models/bracket/latest")[2], b"rev 1")

    def test_unpublishing_takes_effect_at_once(self):
        self.lan.set_meta("bracket", {"public": None})
        self.assertEqual(self.pub.req("GET", "/api/models/bracket/1")[0], 404)
        self.assertEqual(self.pub.json("GET", "/api/models")[1]["models"], [])

    def test_every_write_is_refused_and_changes_nothing(self):
        before = sorted(os.walk(self.tmp.name))
        writes = [("POST", "/api/models/bracket?filename=x.step", b"new"), ("PUT", "/api/models/bracket?filename=x.step", b"new"),
                  ("POST", "/api/models/newname?filename=x.step", b"new"),
                  ("PUT", "/api/models/bracket/meta", json.dumps({"public": [1, 2, 3]}).encode()),
                  ("POST", "/api/models/bracket/1/thumbnail", PNG), ("POST", "/api/themes", b"{}"),
                  ("DELETE", "/api/themes/x", None), ("DELETE", "/api/models/bracket", None), ("POST", "/api/exports?filename=a.stl", b"solid")]
        for method, path, body in writes:
            st, h, _ = self.pub.req(method, path, body)
            self.assertEqual(st, 405, (method, path))
            self.assertEqual(h["Allow"], "GET, HEAD")
        self.assertEqual(sorted(os.walk(self.tmp.name)), before)
        self.assertEqual(self.lan.json("GET", "/api/models/bracket/meta")[1]["public"], [1, 3])

    def test_themes_imported_on_the_lan_are_offered_read_only(self):
        theme = {"id": "pub-ext-dark", "name": "Dark", "type": "dark", "vars": {"--paper": "#000"},
                 "source": {"extension": "pub.ext"}}
        with open(os.path.join(self.tmp.name, "themes", "pub-ext-dark.json"), "w") as f:
            json.dump(theme, f)
        self.assertEqual(self.pub.json("GET", "/api/themes")[1],
                         {"themes": [{"id": "pub-ext-dark", "name": "Dark", "type": "dark", "extension": "pub.ext"}]})
        self.assertEqual(self.pub.json("GET", "/api/themes/pub-ext-dark")[1], theme)
        self.assertEqual(self.pub.req("GET", "/api/themes/anything")[0], 404)
        self.assertEqual(self.pub.req("DELETE", "/api/themes/pub-ext-dark")[0], 405)
        self.assertTrue(os.path.isfile(os.path.join(self.tmp.name, "themes", "pub-ext-dark.json")))

    def test_no_slicer_exports(self):
        self.assertEqual(self.pub.req("GET", "/export/abcdefgh/a.stl")[0], 404)

    def test_still_serves_the_app_and_healthz(self):
        self.assertEqual(self.pub.req("GET", "/")[0], 200)
        self.assertEqual(self.pub.json("GET", "/healthz")[1], {"ok": True})


@unittest.skipIf(hasattr(os, "geteuid") and os.geteuid() == 0, "root ignores file permissions")
class ReadOnlyStore(unittest.TestCase):
    def test_public_mode_starts_on_a_read_only_store_without_exports_or_themes(self):
        tmp = tempfile.TemporaryDirectory()
        lan = server.make_server(("127.0.0.1", 0), data_dir=tmp.name)
        lan.store.add("bracket", "b.step", b"one")
        lan.store.set_meta("bracket", {"public": [1]})
        lan.server_close()
        for d in ("exports", "themes"):
            os.rmdir(os.path.join(tmp.name, d))
        modes = []
        for root, dirs, files in os.walk(tmp.name):
            modes.append(root)
        try:
            for p in modes:
                os.chmod(p, 0o555)
            pub = Client(server.make_server(("127.0.0.1", 0), data_dir=tmp.name, public=True))
            try:
                self.assertEqual(pub.req("GET", "/api/models/bracket/1")[2], b"one")
                self.assertEqual(pub.json("GET", "/healthz")[1], {"ok": True})
                self.assertEqual(pub.json("GET", "/api/themes")[1], {"themes": []})
            finally:
                pub.close()
        finally:
            for p in modes:
                os.chmod(p, 0o755)
            tmp.cleanup()


if __name__ == "__main__":
    unittest.main()
