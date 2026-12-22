"""Server + revision store behaviour, through the HTTP API (stdlib only)."""
import json
import os
import sys
import tempfile
import threading
import time
import unittest
import unittest.mock
import urllib.error
import urllib.request

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import server  # noqa: E402


class Api(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.httpd = server.make_server(("127.0.0.1", 0), data_dir=self.tmp.name)
        self.base = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.tmp.cleanup()

    def req(self, method, path, data=None, headers=None):
        r = urllib.request.Request(self.base + path, data=data, method=method, headers=headers or {})
        try:
            with urllib.request.urlopen(r) as resp:
                return resp.status, resp.headers, resp.read()
        except urllib.error.HTTPError as e:
            with e:
                return e.code, e.headers, e.read()

    def json(self, method, path, data=None, headers=None):
        st, _, body = self.req(method, path, data, headers)
        return st, json.loads(body)

    def push(self, name, filename, body, message="m"):
        q = urllib.parse.urlencode({"filename": filename, "message": message})
        return self.json("POST", f"/api/models/{urllib.parse.quote(name, safe="")}?{q}", body)

    # --- store -----------------------------------------------------------

    def test_empty_store_lists_no_names(self):
        self.assertEqual(self.json("GET", "/api/models"), (200, {"models": []}))

    def test_push_creates_revision_one_then_two(self):
        st, r1 = self.push("bracket", "bracket-r1.step", b"ISO-10303-21; one", "before")
        self.assertEqual((st, r1["rev"]), (201, 1))
        st, r2 = self.push("bracket", "bracket-r2.step", b"ISO-10303-21; two", "after")
        self.assertEqual((st, r2["rev"]), (201, 2))
        st, m = self.json("GET", "/api/models/bracket")
        self.assertEqual([r["rev"] for r in m["revisions"]], [1, 2])
        self.assertEqual([r["message"] for r in m["revisions"]], ["before", "after"])
        self.assertEqual(m["revisions"][0]["ext"], "step")
        # stored as <store>/<name>/<n>.<ext> plus a JSON of messages
        self.assertTrue(os.path.isfile(os.path.join(self.tmp.name, "store", "bracket", "2.step")))
        self.assertTrue(os.path.isfile(os.path.join(self.tmp.name, "store", "bracket", "revisions.json")))

    def test_get_revision_returns_the_bytes(self):
        self.push("bracket", "a.step", b"first")
        self.push("bracket", "b.step", b"second")
        st, h, body = self.req("GET", "/api/models/bracket/1")
        self.assertEqual((st, body), (200, b"first"))
        self.assertIn("a.step", h["Content-Disposition"])
        self.assertEqual(self.req("GET", "/api/models/bracket/latest")[2], b"second")
        self.assertEqual(self.req("GET", "/api/models/bracket/9")[0], 404)

    def test_list_names_with_latest_revision(self):
        self.push("bracket", "a.step", b"1")
        self.push("demo assembly", "c.FCStd", b"PK..", "first")
        st, out = self.json("GET", "/api/models")
        names = {m["name"]: m for m in out["models"]}
        self.assertEqual(set(names), {"bracket", "demo assembly"})
        self.assertEqual(names["demo assembly"]["latest"]["ext"], "fcstd")
        self.assertEqual(names["bracket"]["revisions"], 1)

    def test_identical_push_does_not_make_a_new_revision(self):
        self.push("bracket", "a.step", b"same")
        st, r = self.push("bracket", "a.step", b"same")
        self.assertEqual((st, r["rev"], r["unchanged"]), (200, 1, True))

    def test_multipart_push(self):
        b = "XyZ"
        body = (f'--{b}\r\nContent-Disposition: form-data; name="message"\r\n\r\nhello\r\n'
                f'--{b}\r\nContent-Disposition: form-data; name="file"; filename="part2.step"\r\n'
                f"Content-Type: application/octet-stream\r\n\r\n").encode() + b"\x00\x01data\r\n" + \
               f"\r\n--{b}--\r\n".encode()
        st, r = self.json("POST", "/api/models/part2", body,
                          {"Content-Type": f"multipart/form-data; boundary={b}"})
        self.assertEqual((st, r["rev"], r["message"], r["filename"]), (201, 1, "hello", "part2.step"))
        self.assertEqual(self.req("GET", "/api/models/part2/1")[2], b"\x00\x01data\r\n")

    def test_rejects_bad_names_and_types(self):
        self.assertEqual(self.push("../etc", "a.step", b"x")[0], 400)
        self.assertEqual(self.push(".hidden", "a.step", b"x")[0], 400)
        self.assertEqual(self.push("ok", "a.exe", b"x")[0], 400)
        self.assertEqual(self.push("ok", "a.step", b"")[0], 400)
        self.assertEqual(self.json("GET", "/api/models")[1], {"models": []})

    def test_push_client_pushes_a_revision(self):
        sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "tools"))
        import push
        f = os.path.join(self.tmp.name, "part.step")
        with open(f, "wb") as fh:
            fh.write(b"ISO-10303-21;")
        self.assertEqual(push.push(self.base, "my part", f, "first")["rev"], 1)
        self.assertTrue(push.push(self.base, "my part", f, "again").get("unchanged"))
        self.assertEqual(self.json("GET", "/api/models/my%20part")[1]["revisions"][0]["message"], "first")

    # --- static ----------------------------------------------------------

    def test_serves_the_app_and_vendor_files_but_not_outside(self):
        st, h, body = self.req("GET", "/")
        self.assertEqual(st, 200)
        self.assertIn(b"<!DOCTYPE html>", body)
        self.assertEqual(self.req("GET", "/vendor/three/build/three.module.js")[0], 200)
        self.assertEqual(self.req("GET", "/vendor/occt/occt-import-js.wasm")[1]["Content-Type"], "application/wasm")
        self.assertEqual(self.req("GET", "/vendor/occt/../../../package.json")[0], 404)
        self.assertEqual(self.req("GET", "/lib/../../server.py")[0], 404)

    # --- caching (issue #28) -------------------------------------------------

    APP_CODE = ("/", "/app.js", "/lib/fcstd.js", "/lib/loader.js", "/style.css", "/occt-worker.js")

    @staticmethod
    def version(pkg):
        with open(os.path.join(server.ROOT, "node_modules", pkg, "package.json")) as f:
            return json.load(f)["version"]

    def wasm(self):
        return f"/vendor/occt@{self.version('occt-import-js')}/occt-import-js.wasm"

    def test_static_files_carry_an_etag(self):
        for path in self.APP_CODE + (self.wasm(), "/vendor/three/build/three.module.js"):
            st, h, _ = self.req("GET", path)
            self.assertEqual(st, 200, path)
            self.assertRegex(h["ETag"] or "", r'^"[^"]+"$', path)
            self.assertEqual(self.req("HEAD", path)[1]["ETag"], h["ETag"], path)

    def test_a_matching_conditional_get_is_304_without_a_body_and_a_stale_one_200(self):
        for path in ("/app.js", self.wasm()):
            etag = self.req("GET", path)[1]["ETag"]
            # a cache that compressed the response weakens the tag (W/"..."); If-None-Match compares weakly
            for inm in (etag, "W/" + etag, f'"other", {etag}', "*"):
                st, h, body = self.req("GET", path, headers={"If-None-Match": inm})
                self.assertEqual((st, body), (304, b""), (path, inm))
                self.assertEqual(h["ETag"], etag)
                self.assertTrue(h["Cache-Control"])
            st, _, body = self.req("GET", path, headers={"If-None-Match": '"stale"'})
            self.assertEqual(st, 200, path)
            self.assertTrue(body)

    def test_the_etag_follows_the_content(self):
        with tempfile.TemporaryDirectory() as web:
            with open(os.path.join(web, "app.js"), "w") as f:
                f.write("one")
            with unittest.mock.patch.object(server, "WEB", web):
                e1 = self.req("GET", "/app.js")[1]["ETag"]
                # same size, mtime pinned: what a build that fixes every mtime would give
                with open(os.path.join(web, "app.js"), "w") as f:
                    f.write("two")
                os.utime(os.path.join(web, "app.js"), ns=(0, 0))
                st, h, body = self.req("GET", "/app.js", headers={"If-None-Match": e1})
        self.assertEqual((st, body), (200, b"two"))
        self.assertNotEqual(h["ETag"], e1)

    def test_app_code_stays_no_cache(self):
        for path in self.APP_CODE:
            self.assertEqual(self.req("GET", path)[1]["Cache-Control"], "no-cache", path)

    def test_the_app_asks_for_versioned_vendor_urls(self):
        v = {k: self.version(p) for k, p in (("three", "three"), ("occt", "occt-import-js"), ("fflate", "fflate"),
                                             ("sans", "@fontsource/ibm-plex-sans-condensed"),
                                             ("mono", "@fontsource/ibm-plex-mono"))}
        page = self.req("GET", "/")[2].decode()
        self.assertIn(f'"three": "/vendor/three@{v["three"]}/build/three.module.js"', page)
        self.assertIn(f'"three/addons/": "/vendor/three@{v["three"]}/examples/jsm/"', page)
        worker = self.req("GET", "/occt-worker.js")[2].decode()
        self.assertIn(f"importScripts('/vendor/occt@{v['occt']}/occt-import-js.js')", worker)
        self.assertIn(f"'/vendor/occt@{v['occt']}/' + p", worker)  # where the worker fetches the wasm
        self.assertIn(f"from '/vendor/fflate@{v['fflate']}/browser.js'", self.req("GET", "/lib/loader.js")[2].decode())
        css = self.req("GET", "/style.css")[2].decode()
        self.assertIn(f"/vendor/fonts/plex-sans@{v['sans']}/", css)
        self.assertIn(f"/vendor/fonts/plex-mono@{v['mono']}/", css)
        # and nothing the app serves still names an unversioned vendor path
        for root, _, files in os.walk(server.WEB):
            for fn in files:
                rel = os.path.relpath(os.path.join(root, fn), server.WEB).replace(os.sep, "/")
                body = self.req("GET", "/" + rel)[2].decode(errors="replace")
                self.assertNotRegex(body, r"/vendor/(three|occt|fflate|fonts/plex-sans|fonts/plex-mono)/", rel)

    def test_versioned_vendor_files_are_immutable_and_a_wrong_version_404(self):
        three = f"/vendor/three@{self.version('three')}/build/three.module.js"
        for path in (self.wasm(), three):
            st, h, _ = self.req("GET", path)
            self.assertEqual((st, h["Cache-Control"]), (200, "public, max-age=31536000, immutable"), path)
        self.assertEqual(self.req("GET", self.wasm())[1]["Content-Type"], "application/wasm")
        # an old page asking for another version must not get today's file cached for a year under that name
        self.assertEqual(self.req("GET", "/vendor/three@0.0.1/build/three.module.js")[0], 404)
        self.assertEqual(self.req("GET", f"/vendor/three@{self.version('three')}/../../package.json")[0], 404)
        # the unversioned path still answers, revalidated every time
        self.assertEqual(self.req("GET", "/vendor/three/build/three.module.js")[1]["Cache-Control"], "no-cache")

    def test_bumping_a_vendored_library_changes_its_url(self):
        with tempfile.TemporaryDirectory() as nm:
            for _, (pkg, sub) in server.VENDOR.items():
                os.makedirs(os.path.join(nm, pkg, sub), exist_ok=True)
                with open(os.path.join(nm, pkg, "package.json"), "w") as f:
                    json.dump({"version": "9.9.9" if pkg == "three" else "1.0.0"}, f)
            os.makedirs(os.path.join(nm, "three", "build"))
            with open(os.path.join(nm, "three", "build", "three.module.js"), "w") as f:
                f.write("export {}")
            with unittest.mock.patch.object(server, "NODE_MODULES", nm):
                self.assertIn('"/vendor/three@9.9.9/build/three.module.js"', self.req("GET", "/")[2].decode())
                self.assertEqual(self.req("GET", "/vendor/three@9.9.9/build/three.module.js")[0], 200)
                self.assertEqual(self.req("GET", f"/vendor/three@{self.version('three')}/build/three.module.js")[0], 404)

    # --- slicer exports ----------------------------------------------------

    def test_export_gives_an_absolute_url_that_serves_the_stl(self):
        stl = b"\x00" * 80 + (1).to_bytes(4, "little") + b"\x00" * 50
        st, r = self.json("POST", "/api/exports?filename=" + urllib.parse.quote("Cover (rev 2).stl"), stl)
        self.assertEqual(st, 201)
        self.assertTrue(r["url"].startswith(self.base + "/export/"), r["url"])
        self.assertTrue(r["url"].endswith("/Cover_rev_2.stl"), r["url"])
        path = r["url"][len(self.base):]
        st, h, body = self.req("GET", path)
        self.assertEqual((st, body), (200, stl))
        self.assertEqual(h["Content-Type"], "model/stl")

    def test_export_rejects_non_mesh_types_and_unknown_tokens(self):
        self.assertEqual(self.json("POST", "/api/exports?filename=x.exe", b"abc")[0], 400)
        self.assertEqual(self.req("GET", "/export/nope/x.stl")[0], 404)

    def test_exports_expire(self):
        st, r = self.json("POST", "/api/exports?filename=a.stl", b"solid a\nendsolid a\n")
        self.httpd.store.expire_exports(now=time.time() + 2 * 3600)
        self.assertEqual(self.req("GET", r["url"][len(self.base):])[0], 404)

    def test_export_url_uses_the_public_url_behind_a_reverse_proxy(self):
        # Behind a TLS-terminating proxy the request reaches the server as plain
        # http with the proxy's Host, so the slicer link must come from config.
        self.httpd.public_url = "https://cad.example.test/"
        st, r = self.json("POST", "/api/exports?filename=a.stl", b"solid a\nendsolid a\n",
                          headers={"Host": "internal:8642"})
        self.assertEqual(st, 201)
        self.assertTrue(r["url"].startswith("https://cad.example.test/export/"), r["url"])
        self.assertEqual(r["url"], "https://cad.example.test" + r["path"])
        self.assertEqual(self.req("GET", r["path"])[0], 200)

    def test_public_url_comes_from_the_environment(self):
        self.assertIsNone(server.public_url_from({}))
        self.assertIsNone(server.public_url_from({"FC_VIEWER_PUBLIC_URL": ""}))
        self.assertEqual(server.public_url_from({"FC_VIEWER_PUBLIC_URL": "https://cad.example.test/"}),
                         "https://cad.example.test")
        for bad in ("cad.example.test", "ftp://cad.example.test", "https://cad.example.test/sub?x=1"):
            with self.assertRaises(SystemExit, msg=bad):
                server.public_url_from({"FC_VIEWER_PUBLIC_URL": bad})

    def test_healthz(self):
        st, r = self.json("GET", "/healthz")
        self.assertEqual((st, r), (200, {"ok": True}))


    # --- thumbnails ----------------------------------------------------------

    def png(self, extra=b""):
        return server.PNG_MAGIC + b"\x00\x00\x00\rIHDR" + b"\x00" * 64 + extra

    def fcstd_zip(self, thumb=None):
        import io
        import zipfile
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("Document.xml", "<Document/>")
            if thumb is not None:
                z.writestr("thumbnails/Thumbnail.png", thumb)
        return buf.getvalue()

    def test_thumbnail_post_then_get_and_listed(self):
        self.push("bracket", "a.step", b"one")
        png = self.png(b"rendered")
        st, r = self.json("POST", "/api/models/bracket/1/thumbnail", png, {"Content-Type": "image/png"})
        self.assertEqual(st, 201)
        self.assertEqual(r["thumbnail"], "/api/models/bracket/1/thumbnail")
        st, h, body = self.req("GET", "/api/models/bracket/1/thumbnail")
        self.assertEqual((st, body, h["Content-Type"]), (200, png, "image/png"))
        # stored beside the revision
        self.assertTrue(os.path.isfile(os.path.join(self.tmp.name, "store", "bracket", "1.thumb.png")))
        self.assertEqual(self.json("GET", "/api/models/bracket")[1]["revisions"][0]["thumbnail"], "rendered")
        self.assertEqual(self.json("GET", "/api/models")[1]["models"][0]["thumbnail"], "/api/models/bracket/1/thumbnail")
        # a later render replaces it
        self.assertEqual(self.json("POST", "/api/models/bracket/1/thumbnail", self.png(b"v2"))[0], 201)
        self.assertEqual(self.req("GET", "/api/models/bracket/1/thumbnail")[2], self.png(b"v2"))

    def test_thumbnail_must_be_a_small_png(self):
        self.push("bracket", "a.step", b"one")
        self.assertEqual(self.json("POST", "/api/models/bracket/1/thumbnail", b"GIF89a....")[0], 400)
        self.assertEqual(self.json("POST", "/api/models/bracket/1/thumbnail", b"")[0], 400)
        big = self.png(b"\x00" * (server.MAX_THUMB + 1))
        self.assertEqual(self.json("POST", "/api/models/bracket/1/thumbnail", big)[0], 400)
        self.assertEqual(self.req("GET", "/api/models/bracket/1/thumbnail")[0], 404)
        self.assertEqual(self.json("GET", "/api/models/bracket")[1]["revisions"][0]["thumbnail"], None)
        self.assertEqual(self.json("GET", "/api/models")[1]["models"][0]["thumbnail"], None)

    def test_a_body_that_is_too_large_is_answered_not_cut_off(self):
        # refused without being read, a body larger than the socket buffers ends in a broken pipe at the sender
        self.push("bracket", "a.step", b"one")
        big = self.png(b"\x00" * (6 << 20))
        for _ in range(5):
            st, r = self.json("POST", "/api/models/bracket/1/thumbnail", big)
            self.assertEqual(st, 400)
            self.assertIn("too large", r["error"])

    def test_thumbnail_paths_are_safe(self):
        self.push("bracket", "a.step", b"one")
        png = self.png()
        self.assertEqual(self.json("POST", "/api/models/bracket/2/thumbnail", png)[0], 404)  # no such revision
        self.assertEqual(self.json("POST", "/api/models/bracket/0/thumbnail", png)[0], 404)
        self.assertEqual(self.json("POST", "/api/models/bracket/latest/thumbnail", png)[0], 404)  # numbers only
        self.assertEqual(self.json("POST", "/api/models/bracket/..%2F..%2Fx/thumbnail", png)[0], 404)
        self.assertEqual(self.json("POST", "/api/models/..%2Fbracket/1/thumbnail", png)[0], 400)
        self.assertEqual(self.json("POST", "/api/models/nope/1/thumbnail", png)[0], 404)
        self.assertEqual(self.req("GET", "/api/models/bracket/..%2F1/thumbnail")[0], 404)
        written = sorted(os.listdir(os.path.join(self.tmp.name, "store")))
        self.assertEqual(written, ["bracket"])
        self.assertEqual(sorted(os.listdir(os.path.join(self.tmp.name, "store", "bracket"))), ["1.step", "revisions.json"])

    def test_fcstd_embedded_thumbnail_is_the_fallback(self):
        embedded = self.png(b"from FreeCAD")
        self.push("box", "box.FCStd", self.fcstd_zip(embedded))
        st, h, body = self.req("GET", "/api/models/box/1/thumbnail")
        self.assertEqual((st, body), (200, embedded))
        self.assertEqual(self.json("GET", "/api/models/box")[1]["revisions"][0]["thumbnail"], "embedded")
        self.assertEqual(self.json("GET", "/api/models")[1]["models"][0]["thumbnail"], "/api/models/box/1/thumbnail")
        # a rendered one wins
        self.json("POST", "/api/models/box/1/thumbnail", self.png(b"rendered"))
        self.assertEqual(self.req("GET", "/api/models/box/1/thumbnail")[2], self.png(b"rendered"))
        # an FCStd without one, or with a non-PNG one, has none
        self.push("bare", "bare.FCStd", self.fcstd_zip())
        self.assertEqual(self.req("GET", "/api/models/bare/1/thumbnail")[0], 404)
        self.push("odd", "odd.FCStd", self.fcstd_zip(b"not a png"))
        self.assertEqual(self.req("GET", "/api/models/odd/1/thumbnail")[0], 404)
        self.push("broken", "broken.FCStd", b"PK not really a zip")
        self.assertEqual(self.req("GET", "/api/models/broken/1/thumbnail")[0], 404)

    # --- per-name metadata (orientation) ----------------------------------------

    def test_meta_orientation_round_trip(self):
        self.push("enclosure", "enclosure.step", b"one")
        self.assertEqual(self.json("GET", "/api/models/enclosure")[1]["meta"], {})
        q = [0.7071067811865476, 0, 0, 0.7071067811865476]
        st, m = self.json("PUT", "/api/models/enclosure/meta", json.dumps({"orientation": q}).encode(), {"Content-Type": "application/json"})
        self.assertEqual((st, m), (200, {"orientation": q}))
        self.assertEqual(self.json("GET", "/api/models/enclosure")[1]["meta"], {"orientation": q})
        self.assertEqual(self.json("GET", "/api/models/enclosure/meta")[1], {"orientation": q})
        # kept beside the revisions, not in the source file
        with open(os.path.join(self.tmp.name, "store", "enclosure", "meta.json")) as f:
            self.assertEqual(json.load(f)["orientation"], q)
        self.assertEqual(self.req("GET", "/api/models/enclosure/1")[2], b"one")
        # identity / null clears it
        st, m = self.json("PUT", "/api/models/enclosure/meta", json.dumps({"orientation": None}).encode())
        self.assertEqual((st, m), (200, {}))

    def test_meta_rejects_bad_values_and_unknown_names(self):
        self.push("enclosure", "enclosure.step", b"one")
        for bad in ([0, 0, 0, 2], [0, 0, 1], ["a", 0, 0, 1], "x", [float("nan"), 0, 0, 1]):
            body = json.dumps({"orientation": bad}).encode()
            self.assertEqual(self.json("PUT", "/api/models/enclosure/meta", body)[0], 400, bad)
        self.assertEqual(self.json("PUT", "/api/models/enclosure/meta", b"{not json")[0], 400)
        self.assertEqual(self.json("PUT", "/api/models/enclosure/meta", json.dumps({"colour": "red"}).encode())[0], 400)
        self.assertEqual(self.json("PUT", "/api/models/nope/meta", json.dumps({"orientation": None}).encode())[0], 404)

    def test_new_orientation_drops_stale_rendered_thumbnails(self):
        self.push("enclosure", "a.step", b"one")
        self.push("enclosure", "b.step", b"two")
        for r in (1, 2):
            self.json("POST", f"/api/models/enclosure/{r}/thumbnail", self.png())
        q = [0, 0, 0.7071067811865476, 0.7071067811865476]
        self.json("PUT", "/api/models/enclosure/meta", json.dumps({"orientation": q}).encode())
        self.assertEqual([r["thumbnail"] for r in self.json("GET", "/api/models/enclosure")[1]["revisions"]], [None, None])
        # setting the same orientation again keeps new thumbnails
        self.json("POST", "/api/models/enclosure/2/thumbnail", self.png())
        self.json("PUT", "/api/models/enclosure/meta", json.dumps({"orientation": q}).encode())
        self.assertEqual(self.json("GET", "/api/models/enclosure")[1]["revisions"][1]["thumbnail"], "rendered")


if __name__ == "__main__":
    unittest.main()
