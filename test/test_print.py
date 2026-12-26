"""Print files (a 3MF from Print Preflight beside a FreeCAD revision): the server and tools/push.py (stdlib only)."""
import contextlib
import hashlib
import io
import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import zipfile

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
sys.path.insert(0, os.path.join(HERE, "..", "tools"))
import push  # noqa: E402
import server  # noqa: E402

FC = b"PK a FreeCAD project"
MEMBERS = ("[Content_Types].xml", "_rels/.rels", "3D/3dmodel.model")


def serve(case, data, public=False):
    s = server.make_server(("127.0.0.1", 0), data_dir=data, public=public)
    s.quiet = True
    threading.Thread(target=s.serve_forever, daemon=True).start()
    case.addCleanup(s.server_close)
    case.addCleanup(s.shutdown)
    return s


class Client:
    def __init__(self, s):
        self.base = f"http://127.0.0.1:{s.server_address[1]}"

    def raw(self, path, data=None):
        try:
            with urllib.request.urlopen(urllib.request.Request(self.base + path, data=data)) as r:
                return r.status, r.read(), r.headers
        except urllib.error.HTTPError as e:
            with e:
                return e.code, e.read(), e.headers

    def get(self, path):
        st, body, _ = self.raw(path)
        return st, json.loads(body)

    def post(self, path, data):
        st, body, _ = self.raw(path, data)
        return st, json.loads(body)


def zipped(files):
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w") as z:
        for n, d in files.items():
            z.writestr(n, d)
    return b.getvalue()


def mf(extra=()):
    return zipped({n: b"<x/>" for n in (*MEMBERS, *extra)})


def receipt(content=FC, **k):
    return dict({"project_sha256": hashlib.sha256(content).hexdigest(), "part": "Hook", "result": "OK", "note": {"why_up": "private words"},
                 "profile": {"layer_height": 0.2}, "warns": []}, **k)


def folder(tmf=None, receipts=None, **more):
    """what <project>-print/ holds, as {name: bytes}"""
    rs = [receipt()] if receipts is None else receipts
    return {"hook.3mf": tmf or mf(), **{f"hook-{i}.receipt.json": json.dumps(r).encode() for i, r in enumerate(rs)}, **more}


class Print(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.data = os.path.join(t.name, "data")
        self.dir = t.name
        self.c = Client(serve(self, self.data))
        self.c.post("/api/models/hook?filename=hook.FCStd", FC)

    def add(self, files=None, rev=1):
        return self.c.post(f"/api/models/hook/{rev}/print", zipped(files or folder()))

    def rev(self, c=None, n=0):
        return (c or self.c).get("/api/models/hook")[1]["revisions"][n]

    def test_it_is_kept_beside_the_revision_and_downloaded(self):
        self.assertNotIn("print", self.rev())
        st, got = self.add()
        self.assertEqual((st, got["name"], got["parts"], got["layer_height"], got["supports"]), (201, "hook-r1.3mf", ["Hook"], 0.2, False))
        self.assertEqual(self.rev()["print"], got)
        st, body, head = self.c.raw(got["url"])
        self.assertEqual((st, body, head["Content-Type"]), (200, mf(), "model/3mf"))
        self.assertIn('filename="hook-r1.3mf"', head["Content-Disposition"])
        self.assertEqual(self.c.raw(got["url"].replace("r1.3mf", "r2.3mf"))[0], 404)

    def test_a_new_export_replaces_it_and_is_seen_at_once(self):
        """other answers in About Your Part give another 3MF from the same project"""
        url = self.add()[1]["url"]
        new = zipped({n: b"<y/>" for n in MEMBERS})
        self.assertEqual(self.add(folder(new))[0], 201)
        st, body, head = self.c.raw(url)
        self.assertEqual((body, head["Cache-Control"]), (new, "no-cache"))

    def test_files_from_another_version_of_the_project_are_refused(self):
        for bad in ([receipt(b"older")], [receipt(), receipt(b"older")]):
            st, got = self.add(folder(receipts=bad))
            self.assertEqual(st, 409)
            self.assertIn("another version of the project", got["error"])
        self.assertNotIn("print", self.rev())

    def test_an_assembly_can_carry_the_3mf_of_a_part_in_it(self):
        """the part has a project of its own, so its receipt can't name the assembly's checksum"""
        files = folder(receipts=[receipt(b"the part", project="part.FCStd")])
        st, got = self.add(files)
        self.assertEqual((st, got["made_from"]), (409, ["part.FCStd"]))
        st, got = self.c.post("/api/models/hook/1/print?assembly=1", zipped(files))
        self.assertEqual((st, got["made_from"]), (201, ["part.FCStd"]))
        self.assertEqual(self.rev()["print"]["made_from"], ["part.FCStd"])

    def test_a_kit_can_carry_one_plate_with_parts_of_several_projects(self):
        """the magnet press: the anvil, the plug and the press each have a project"""
        rs = [receipt(b"plug", project="plug.FCStd", part="Plug"), receipt(b"anvil", project="anvil.FCStd", part="Anvil"), receipt()]
        st, got = self.c.post("/api/models/hook/1/print?assembly=1", zipped(folder(receipts=rs)))
        self.assertEqual((st, got["made_from"], got["parts"]), (201, ["anvil.FCStd", "plug.FCStd"], ["Plug", "Anvil", "Hook"]))

    def test_an_older_export_of_the_same_project_is_no_assembly(self):
        for rs in ([receipt(b"older", project="hook.FCStd")], [receipt(b"older", project="HOOK.fcstd")], [receipt(b"older")], [receipt(b"a", project="a.FCStd"), receipt(b"older", project="hook.FCStd")]):
            st, got = self.c.post("/api/models/hook/1/print?assembly=1", zipped(folder(receipts=rs)))
            self.assertEqual(st, 409)
            self.assertNotIn("made_from", got)
        self.assertNotIn("made_from", self.add()[1])

    def test_a_part_with_something_to_fix_is_refused(self):
        st, got = self.add(folder(receipts=[receipt(result="FAILED")]))
        self.assertEqual(st, 409)
        self.assertIn("Hook", got["error"])

    def test_only_what_the_workbench_writes_is_taken(self):
        """a 3MF saved by a slicer holds its owner's presets, and this one may be shared publicly"""
        for files, word in ((folder(mf(["Metadata/project_settings.config"])), "Export for Printing"), (folder(b"no zip"), "3MF"), (folder(receipts=[]), "receipt"),
                            (folder(**{"b.3mf": mf()}), "one 3MF"), (folder(**{"x.txt": b"x"}), "x.txt"), (folder(**{"b.receipt.json": b"["}), "b.receipt.json"),
                            (folder(**{"b.receipt.json": b"[]"}), "b.receipt.json"), ({"hook-0.receipt.json": json.dumps(receipt()).encode()}, "one 3MF")):
            st, got = self.add(files)
            self.assertEqual(st, 400, files.keys())
            self.assertIn(word, got["error"])
        self.assertEqual(self.c.post("/api/models/hook/1/print", b"nothing")[0], 400)
        self.assertNotIn("print", self.rev())

    def test_only_a_freecad_revision_that_exists(self):
        self.c.post("/api/models/hook?filename=hook.step", b"ISO")
        self.assertEqual((self.add(rev=2)[0], self.add(rev=3)[0], self.add(rev="latest")[0]), (400, 404, 404))

    def test_supports_are_said_when_the_file_turns_them_on(self):
        air = [{"rule": "air", "text": "starts in mid-air"}]
        self.assertTrue(self.add(folder(receipts=[receipt(), receipt(note={"support": "slicer"}, warns=air)]))[1]["supports"])
        self.assertFalse(self.add(folder(receipts=[receipt(note=None, warns=air)]))[1]["supports"])

    def test_the_public_server_gives_it_for_a_shared_revision_only(self):
        url = self.add()[1]["url"]
        self.c.post("/api/models/hook?filename=hook.FCStd", FC + b"2")
        pub = Client(serve(self, self.data, public=True))
        self.assertEqual(pub.raw(url)[0], 404)
        self.c.post("/api/models/hook/meta", json.dumps({"public": [1]}).encode())
        st, body, head = pub.raw(url)
        self.assertEqual((st, body, head["Cache-Control"]), (200, mf(), "public, max-age=600"))
        self.assertEqual(self.rev(pub)["print"]["name"], "hook-r1.3mf")
        self.assertNotIn("private words", json.dumps(pub.get("/api/models/hook")[1]))
        self.assertEqual(pub.post("/api/models/hook/1/print", zipped(folder()))[0], 405)

    # -- tools/push.py ----------------------------------------------------------
    def push(self, files, *more):
        p = os.path.join(self.dir, "hook.FCStd")
        with open(p, "wb") as f:
            f.write(FC)
        if files is not None:
            os.makedirs(os.path.join(self.dir, "hook-print"), exist_ok=True)
            for n, d in files.items():
                with open(os.path.join(self.dir, "hook-print", n), "wb") as f:
                    f.write(d)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = push.main(["hook", p, "--url", self.c.base, *more])
        return code, out.getvalue()

    def test_push_sends_the_print_folder_when_it_is_there(self):
        self.assertEqual(self.push(None)[1].count("\n"), 1)
        code, out = self.push(folder(**{"hook.stl": b"x", "hook.step": b"x", "partchain.log": b"x"}))
        self.assertEqual(code, 0)
        self.assertIn("with its 3MF", out)
        self.assertIn("print", self.rev())

    def test_push_says_why_it_left_the_3mf_out(self):
        code, out = self.push(folder(receipts=[receipt(b"older")]))
        self.assertEqual(code, 0)
        self.assertIn("fc-viewer: OK hook r1", out)
        self.assertIn("3MF not sent", out)
        self.assertIn("another version", out)
        self.assertNotIn("print", self.rev())

    def test_push_takes_the_3mf_from_the_parts_own_project(self):
        part = os.path.join(self.dir, "part.FCStd")
        os.makedirs(os.path.join(self.dir, "part-print"))
        for n, d in (("part.FCStd", b"the part"), ("part-print/part.3mf", mf()), ("part-print/part.receipt.json", json.dumps(receipt(b"the part", project="part.FCStd")).encode())):
            with open(os.path.join(self.dir, n), "wb") as f:
                f.write(d)
        self.assertIn("with its 3MF", self.push(None, "--print-from", part)[1])
        self.assertEqual(self.rev()["print"]["made_from"], ["part.FCStd"])
        with open(part, "wb") as f:
            f.write(b"the part, saved again")
        code, out = self.push(None, "--print-from", part)
        self.assertIn("3MF not sent", out)
        self.assertIn("export it again", out)
        self.assertIn("3MF not sent", self.push(None, "--print-from", os.path.join(self.dir, "none.FCStd"))[1])

    def test_push_leaves_it_out_when_asked(self):
        self.assertNotIn("3MF", self.push(folder(), "--no-print")[1])
        self.assertNotIn("print", self.rev())


if __name__ == "__main__":
    unittest.main()
