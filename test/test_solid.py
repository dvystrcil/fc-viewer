"""Solids from STL revisions (#44): the server against a stub fc-convert (stdlib only, no FreeCAD)."""
import io
import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import server  # noqa: E402

CUBE = b"solid cube\nendsolid cube\n"       # the stub reads only the words below, not the mesh
REFUSE = b"solid open REFUSE\nendsolid open\n"
BADZIP = b"solid x BADZIP\nendsolid x\n"
BUSY = b"solid x BUSY\nendsolid x\n"


class StubConverter(BaseHTTPRequestHandler):
    """stands in for fc-convert: POST /convert answers by a word in the STL; every request is recorded"""
    calls = []

    def log_message(self, *a):
        pass

    def do_POST(self):
        u = urllib.parse.urlsplit(self.path)
        q = dict(urllib.parse.parse_qsl(u.query))
        body = self.rfile.read(int(self.headers["Content-Length"]))
        StubConverter.calls.append((u.path, q, body))
        if b"BUSY" in body:
            return self.answer(503, "application/json", json.dumps({"ok": False, "reason": "another conversion is running"}).encode())
        if b"REFUSE" in body and q.get("repair") != "1":
            rep = {"ok": False, "reason": "not closed (holes or missing triangles): try repair=1", "log": ["read"]}
            return self.answer(422, "application/json", json.dumps(rep).encode())
        if b"BADZIP" in body:
            return self.answer(200, "application/zip", b"not a zip")
        stem = q["name"]
        rep = {"ok": True, "files": [f"{stem}.FCStd", f"{stem}.step"], "solids": 1, "faces": 6,
               "volume_mm3": 1000.0, "size_mm": [10, 10, 10], "log": ["ok"]}
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr(f"{stem}.FCStd", b"PK fake fcstd")
            z.writestr(f"{stem}.step", b"ISO-10303-21; fake")
            z.writestr("report.json", json.dumps(rep))
        self.answer(200, "application/zip", buf.getvalue())

    def answer(self, status, ctype, body):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class Solid(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.conv = ThreadingHTTPServer(("127.0.0.1", 0), StubConverter)
        cls.conv_url = f"http://127.0.0.1:{cls.conv.server_address[1]}"
        threading.Thread(target=cls.conv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.conv.shutdown()
        cls.conv.server_close()

    def setUp(self):
        StubConverter.calls.clear()
        self.tmp = tempfile.TemporaryDirectory()
        self.servers = []
        self.base = self.start(converter_url=self.conv_url)

    def tearDown(self):
        for h in self.servers:
            h.shutdown()
            h.server_close()
        self.tmp.cleanup()

    def start(self, **kw):
        h = server.make_server(("127.0.0.1", 0), data_dir=self.tmp.name, **kw)
        self.servers.append(h)
        threading.Thread(target=h.serve_forever, daemon=True).start()
        return f"http://127.0.0.1:{h.server_address[1]}"

    def req(self, method, path, data=None, base=None):
        r = urllib.request.Request((base or self.base) + path, data=data, method=method)
        try:
            with urllib.request.urlopen(r) as resp:
                return resp.status, resp.headers, resp.read()
        except urllib.error.HTTPError as e:
            with e:
                return e.code, e.headers, e.read()

    def json(self, method, path, data=None, base=None):
        st, _, body = self.req(method, path, data, base)
        return st, json.loads(body)

    def push(self, name, filename, body):
        q = urllib.parse.urlencode({"filename": filename, "message": "m"})
        st, rec = self.json("POST", f"/api/models/{urllib.parse.quote(name, safe='')}?{q}", body)
        self.assertIn(st, (200, 201))
        return rec

    def store_dir(self, name):
        return os.path.join(self.tmp.name, "store", name)

    # --- the setting ----------------------------------------------------------

    def test_off_when_unset(self):
        base = self.start()
        self.assertEqual(self.json("GET", "/api/config", base=base), (200, {"mode": "private", "converter": False, "version": server.VERSION}))
        self.push("part", "part.stl", CUBE)
        st, body = self.json("POST", "/api/models/part/1/solid", b"", base=base)
        self.assertEqual(st, 404)
        self.assertIn("FC_VIEWER_CONVERTER_URL", body["error"])
        self.assertIsNone(self.json("GET", "/api/models/part", base=base)[1]["revisions"][0]["solid"])
        self.assertEqual(StubConverter.calls, [])

    def test_on_when_set(self):
        self.assertEqual(self.json("GET", "/api/config"), (200, {"mode": "private", "converter": True, "version": server.VERSION}))

    def test_converter_url_setting(self):
        self.assertIsNone(server.converter_url_from({}))
        self.assertEqual(server.converter_url_from({"FC_VIEWER_CONVERTER_URL": "http://fc-convert:8645/"}),
                         "http://fc-convert:8645")
        with self.assertRaises(SystemExit):
            server.converter_url_from({"FC_VIEWER_CONVERTER_URL": "fc-convert:8645"})

    # --- converting -------------------------------------------------------------

    def test_200_stores_the_solid_beside_the_revision(self):
        self.push("arm", "Loop arm (r6).stl", CUBE)
        st, out = self.json("POST", "/api/models/arm/1/solid")
        self.assertEqual(st, 201, out)
        self.assertTrue(out["ok"])
        self.assertEqual((out["faces"], out["volume_mm3"]), (6, 1000.0))
        self.assertEqual([f["name"] for f in out["files"]], ["Loop_arm_r6.FCStd", "Loop_arm_r6.step"])
        path, q, body = StubConverter.calls[0]
        self.assertEqual((path, q["name"], q["repair"], body), ("/convert", "Loop_arm_r6", "0", CUBE))
        d = os.path.join(self.store_dir("arm"), "1.solid")
        self.assertEqual(sorted(os.listdir(d)), ["Loop_arm_r6.FCStd", "Loop_arm_r6.step", "report.json"])
        st, hdr, data = self.req("GET", out["files"][1]["url"])
        self.assertEqual((st, data), (200, b"ISO-10303-21; fake"))
        self.assertIn("attachment", hdr["Content-Disposition"])
        self.assertEqual(self.json("GET", "/api/models/arm/1/solid")[1]["files"], out["files"])
        self.assertEqual(self.json("GET", "/api/models/arm")[1]["revisions"][0]["solid"], "ok")

    def test_a_solid_is_made_once(self):
        self.push("arm", "arm.stl", CUBE)
        self.assertEqual(self.json("POST", "/api/models/arm/1/solid")[0], 201)
        st, out = self.json("POST", "/api/models/arm/1/solid?repair=1")
        self.assertEqual((st, out["ok"]), (200, True))
        self.assertEqual(len(StubConverter.calls), 1)

    def test_422_is_stored_and_shown_then_repair_retries(self):
        self.push("open", "open.stl", REFUSE)
        st, out = self.json("POST", "/api/models/open/1/solid")
        self.assertEqual(st, 422)
        self.assertFalse(out["ok"])
        self.assertIn("not closed", out["reason"])
        self.assertEqual(out["files"], [])
        self.assertEqual(self.json("GET", "/api/models/open/1/solid")[1]["reason"], out["reason"])
        self.assertEqual(self.json("GET", "/api/models/open")[1]["revisions"][0]["solid"], "refused")
        self.assertEqual(self.req("GET", "/api/models/open/1/solid/open.step")[0], 404)
        st, out = self.json("POST", "/api/models/open/1/solid?repair=1")
        self.assertEqual((st, out["ok"], out["options"]["repair"]), (201, True, True))
        self.assertEqual(self.json("GET", "/api/models/open")[1]["revisions"][0]["solid"], "ok")

    def test_scale_is_passed_on_and_checked(self):
        self.push("tiny", "tiny.stl", CUBE)
        self.assertEqual(self.json("POST", "/api/models/tiny/1/solid?scale=abc")[0], 400)
        self.assertEqual(self.json("POST", "/api/models/tiny/1/solid?repair=yes")[0], 400)
        self.assertEqual(StubConverter.calls, [])
        self.assertEqual(self.json("POST", "/api/models/tiny/1/solid?scale=1000")[0], 201)
        self.assertEqual(StubConverter.calls[0][1]["scale"], "1000")

    def test_not_an_stl_is_400(self):
        self.push("plate", "plate.step", b"ISO-10303-21; a plate")
        st, out = self.json("POST", "/api/models/plate/1/solid")
        self.assertEqual(st, 400)
        self.assertIn(".step", out["error"])
        self.assertIsNone(self.json("GET", "/api/models/plate")[1]["revisions"][0]["solid"])

    def test_no_such_revision_is_404(self):
        self.push("arm", "arm.stl", CUBE)
        self.assertEqual(self.json("POST", "/api/models/arm/2/solid")[0], 404)
        self.assertEqual(self.json("GET", "/api/models/arm/1/solid")[0], 404)

    def test_busy_converter_is_503_and_nothing_is_stored(self):
        self.push("b", "b.stl", BUSY)
        st, out = self.json("POST", "/api/models/b/1/solid")
        self.assertEqual(st, 503)
        self.assertIn("another conversion", out["error"])
        self.assertFalse(os.path.exists(os.path.join(self.store_dir("b"), "1.solid")))

    def test_bad_answer_is_502_and_nothing_is_stored(self):
        self.push("z", "z.stl", BADZIP)
        st, out = self.json("POST", "/api/models/z/1/solid")
        self.assertEqual(st, 502)
        self.assertIn("not a zip", out["error"])
        self.assertEqual([n for n in os.listdir(self.store_dir("z")) if "solid" in n], [])

    def test_unreachable_converter_is_502(self):
        base = self.start(converter_url="http://127.0.0.1:9")
        self.push("u", "u.stl", CUBE)
        st, out = self.json("POST", "/api/models/u/1/solid", base=base)
        self.assertEqual(st, 502)
        self.assertIn("did not answer", out["error"])

    def test_zip_with_a_stray_file_is_refused(self):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("../../evil.step", b"x")
            z.writestr("report.json", json.dumps({"ok": True, "files": ["../../evil.step"]}))
        stub = ThreadingHTTPServer(("127.0.0.1", 0), type("Evil", (StubConverter,), {
            "do_POST": lambda self: (self.rfile.read(int(self.headers["Content-Length"])),
                                     self.answer(200, "application/zip", buf.getvalue()))}))
        threading.Thread(target=stub.serve_forever, daemon=True).start()
        try:
            base = self.start(converter_url=f"http://127.0.0.1:{stub.server_address[1]}")
            self.push("e", "e.stl", CUBE)
            st, out = self.json("POST", "/api/models/e/1/solid", base=base)
        finally:
            stub.shutdown()
            stub.server_close()
        self.assertEqual(st, 502)
        self.assertIn("unexpected file", out["error"])
        self.assertFalse(os.path.exists(os.path.join(self.tmp.name, "evil.step")))

    # --- the public mode ------------------------------------------------------------

    def test_public_mode_never_converts_or_serves_solids(self):
        self.push("arm", "arm.stl", CUBE)
        self.assertEqual(self.json("POST", "/api/models/arm/1/solid")[0], 201)
        self.assertEqual(self.json("PUT", "/api/models/arm/meta", json.dumps({"public": [1]}).encode())[0], 200)
        pub = self.start(public=True, converter_url=self.conv_url)
        self.assertEqual(self.json("GET", "/api/config", base=pub), (200, {"mode": "public", "converter": False}))
        st, hdr, _ = self.req("POST", "/api/models/arm/1/solid", b"", base=pub)
        self.assertEqual((st, hdr["Allow"]), (405, "GET, HEAD"))
        self.assertEqual(self.json("GET", "/api/models/arm/1/solid", base=pub)[0], 404)
        self.assertEqual(self.req("GET", "/api/models/arm/1/solid/arm.step", base=pub)[0], 404)
        self.assertNotIn("solid", self.json("GET", "/api/models/arm", base=pub)[1]["revisions"][0])
        self.assertEqual(len(StubConverter.calls), 1)


if __name__ == "__main__":
    unittest.main()
