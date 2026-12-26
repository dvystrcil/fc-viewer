"""Linked assemblies: a FreeCAD assembly pushed with the files it links to, as one zip that keeps their folders. The server
checks it, and tools/push.py makes it. The files in fixtures/linked are FreeCAD's own (tools/make-linked-fixture.py)."""
import contextlib
import io
import json
import os
import shutil
import sys
import tempfile
import threading
import unittest
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, ".."))
sys.path.insert(0, os.path.join(HERE, "..", "tools"))
import push  # noqa: E402
import server  # noqa: E402

LINKED = os.path.join(HERE, "fixtures", "linked")
STAND = {"stand/stand.FCStd", "parts/leg.FCStd", "parts/bracket.FCStd", "sub/pair.FCStd"}


def zipped(files):
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w") as z:
        for n, d in files.items():
            z.writestr(n, d)
    return b.getvalue()


def assembly(name, *others):
    return zipped({"bundle.json": json.dumps({"assembly": name}), **{n: b"x" for n in others}})


class Server(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.store = server.Store(tmp.name)

    def test_an_assembly_keeps_its_folders(self):
        rec, _ = self.store.add("stand", "stand.zip", assembly("stand/stand.FCStd", "stand/stand.FCStd", "parts/leg.FCStd"))
        self.assertEqual((rec["rev"], rec["ext"]), (1, "zip"))

    def test_bad_assemblies_are_refused(self):
        bad = {
            "a missing assembly": assembly("a.FCStd", "b.FCStd"),
            "an assembly that isn't FreeCAD's": assembly("a.step", "a.step"),
            "a name that isn't text": zipped({"bundle.json": '{"assembly": 3}', "a.FCStd": b"x"}),
            "files as well": zipped({"bundle.json": '{"assembly": "a.FCStd", "files": [{"file": "a.FCStd"}]}', "a.FCStd": b"x"}),
            "a path out": assembly("a.FCStd", "a.FCStd", "../b.FCStd"),
            "a path out, further in": assembly("a.FCStd", "a.FCStd", "x/../../b.FCStd"),
            "an absolute path": assembly("a.FCStd", "a.FCStd", "/tmp/b.FCStd"),
            "a drive": assembly("a.FCStd", "a.FCStd", "C:/b.FCStd"),
            "a backslash": assembly("a.FCStd", "a.FCStd", "x\\b.FCStd"),
            "a hidden folder": assembly("a.FCStd", "a.FCStd", ".x/b.FCStd"),
            "another kind of file": assembly("a.FCStd", "a.FCStd", "x/run.sh"),
        }
        for why, data in bad.items():
            with self.subTest(why), self.assertRaises(server.BadRequest):
                self.store.add("stand", "stand.zip", data)
        self.assertIsNone(self.store.record("stand", 1))

    def test_folders_are_only_for_an_assembly(self):
        with self.assertRaises(server.BadRequest):
            self.store.add("stand", "stand.zip", zipped({"sub/a.FCStd": b"x"}))


class Push(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = os.path.join(tmp.name, "linked")
        shutil.copytree(LINKED, self.dir)
        s = server.make_server(("127.0.0.1", 0), data_dir=os.path.join(tmp.name, "data"))
        s.quiet = True
        threading.Thread(target=s.serve_forever, daemon=True).start()
        self.addCleanup(s.server_close)
        self.addCleanup(s.shutdown)
        self.store, self.url = s.store, f"http://127.0.0.1:{s.server_address[1]}"

    def push(self, path, *more):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            push.main(["stand", os.path.join(self.dir, path), "--url", self.url, *more])
        return out.getvalue()

    def stored(self, rev=1):
        with zipfile.ZipFile(self.store.path("stand", str(rev))[0]) as z:
            return {n: z.read(n) for n in z.namelist()}

    def test_an_assembly_goes_with_every_file_it_links_to(self):
        out = self.push("stand/stand.FCStd")
        got = self.stored()
        self.assertEqual(json.loads(got.pop("bundle.json")), {"assembly": "stand/stand.FCStd"})
        self.assertEqual(set(got), STAND)      # pair links to the leg too: it goes once
        for n, data in got.items():
            with open(os.path.join(LINKED, n), "rb") as f:
                self.assertEqual(data, f.read())
        self.assertEqual(self.store.record("stand", 1)["filename"], "stand.zip")
        for n in STAND:
            self.assertIn(n, out)              # it says what it sent

    def test_the_same_files_again_are_no_new_revision(self):
        self.push("stand/stand.FCStd")
        for n in STAND:
            os.utime(os.path.join(self.dir, n), (1, 1))
        self.assertIn("(unchanged)", self.push("stand/stand.FCStd"))

    def test_a_changed_part_is_a_new_revision(self):
        self.push("stand/stand.FCStd")
        shutil.copyfile(os.path.join(self.dir, "parts/bracket.FCStd"), os.path.join(self.dir, "parts/leg.FCStd"))
        self.assertIn("r2", self.push("stand/stand.FCStd"))

    def test_a_file_that_links_to_nothing_goes_as_it_is(self):
        self.push("parts/leg.FCStd")
        self.assertEqual(self.store.record("stand", 1)["ext"], "fcstd")

    def test_a_missing_file_stops_the_push_and_is_named(self):
        os.remove(os.path.join(self.dir, "parts/leg.FCStd"))
        with self.assertRaises(SystemExit) as e:
            self.push("stand/stand.FCStd")
        self.assertRegex(str(e.exception), r"leg\.FCStd.*(stand|pair)\.FCStd")
        self.assertIsNone(self.store.record("stand", 1))

    def test_files_that_link_each_other_go_once(self):
        def fc(path, to):
            with zipfile.ZipFile(os.path.join(self.dir, path), "w") as z:
                z.writestr("Document.xml", f'<Document><ObjectData><Object name="L"><Properties><Property name="LinkedObject"><XLink file="{to}" name="L"/></Property></Properties></Object></ObjectData></Document>')
        fc("a.FCStd", "b.FCStd")
        fc("b.FCStd", "a.FCStd")
        self.push("a.FCStd")
        self.assertEqual(set(self.stored()), {"bundle.json", "a.FCStd", "b.FCStd"})

    def test_a_file_that_is_no_project_goes_as_it_is(self):
        path = os.path.join(self.dir, "odd.FCStd")
        with open(path, "wb") as f:
            f.write(b"PK not a zip")
        self.push("odd.FCStd")
        self.assertEqual(self.store.record("stand", 1)["ext"], "fcstd")


if __name__ == "__main__":
    unittest.main()
