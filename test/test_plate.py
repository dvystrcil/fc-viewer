"""The plate of an assembly (Print Preflight's Make a Plate): one 3MF with parts of several projects. The server matches it by
checksum, so nothing has to be asked, and tools/push.py sends it along (stdlib only)."""
import contextlib
import hashlib
import io
import json
import os
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, os.path.dirname(__file__))
from test_print import Client, mf, receipt, serve, zipped  # noqa: E402
import push  # noqa: E402

sha = lambda b: hashlib.sha256(b).hexdigest()


def project(*links, salt=""):
    """an .FCStd that links to other files"""
    objs = "".join(f'<Object name="L{i}"><Properties><Property name="LinkedObject"><XLink file="{f}" name="Body"/></Property></Properties></Object>' for i, f in enumerate(links))
    return zipped({"Document.xml": f"<Document><!--{salt}--><ObjectData>{objs}</ObjectData></Document>"})


LEG, ARM = project(salt="leg"), project(salt="arm")
STAND = project("parts/leg.FCStd", "parts/arm.FCStd")
FILES = {"stand.FCStd": STAND, "parts/leg.FCStd": LEG, "parts/arm.FCStd": ARM}


def plate(assembly=STAND, parts=((LEG, "parts/leg.FCStd", "Leg", 4), (ARM, "parts/arm.FCStd", "Arm", 1)), tmf=None, **more):
    """what <assembly>-plate/ holds: the 3MF, each part's receipt, and the list of what is on it"""
    tmf = tmf or mf()
    out, rows = {"stand.3mf": tmf}, []
    for data, path, part, count in parts:
        r = json.dumps(receipt(data, project=os.path.basename(path), part=part)).encode()
        out[f"{part}.receipt.json"] = r
        rows.append({"project": path, "project_sha256": sha(data), "part": part, "count": count, "receipt_sha256": sha(r)})
    out["stand.plate.json"] = json.dumps(dict({"version": 1, "project": "stand.FCStd", "project_sha256": sha(assembly), "plate_sha256": sha(tmf), "parts": rows}, **more)).encode()
    return out


def without_list(files):
    return {n: d for n, d in files.items() if not n.endswith(".plate.json")}


class Case(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.dir = t.name
        self.data = os.path.join(t.name, "data")
        self.c = Client(serve(self, self.data))

    def rev(self, n=0, c=None):
        return (c or self.c).get("/api/models/stand")[1]["revisions"][n]


class Server(Case):
    def setUp(self):
        super().setUp()
        self.c.post("/api/models/stand?filename=stand.zip", zipped({"bundle.json": json.dumps({"assembly": "stand.FCStd"}), **FILES}))

    def add(self, files, rev=1, q=""):
        return self.c.post(f"/api/models/stand/{rev}/print{q}", zipped(files))

    def test_a_linked_assembly_takes_its_plate_without_asking(self):
        st, got = self.add(plate())
        self.assertEqual((st, got.get("error")), (201, None))
        self.assertEqual((got["name"], got["parts"]), ("stand-r1.3mf", ["Leg"] * 4 + ["Arm"]))
        self.assertNotIn("made_from", got)           # its parts are in the revision
        self.assertEqual(self.rev()["print"], got)
        self.assertEqual(self.c.raw(got["url"])[:2], (200, mf()))

    def test_the_3mf_of_one_of_its_parts_needs_no_asking_either(self):
        self.assertEqual(self.add(without_list(plate(parts=[(LEG, "leg.FCStd", "Leg", 1)])))[0], 201)

    def test_a_part_saved_after_its_export_is_another_version(self):
        old = project(salt="older leg")
        for files in (plate(parts=[(old, "parts/leg.FCStd", "Leg", 1)]), without_list(plate(parts=[(old, "parts/leg.FCStd", "Leg", 1)]))):
            for q in ("", "?assembly=1"):
                st, got = self.add(files, q=q)
                self.assertEqual(st, 409)
                self.assertIn("leg.FCStd", got["error"])
                self.assertNotIn("made_from", got)
        self.assertNotIn("print", self.rev())

    def test_a_plate_of_another_version_of_the_assembly_is_refused(self):
        st, got = self.add(plate(assembly=b"older"), q="?assembly=1")
        self.assertEqual(st, 409)
        self.assertIn("Make a Plate", got["error"])

    def test_the_list_has_to_belong_to_the_files(self):
        other = plate()
        other["Leg.receipt.json"] += b" "
        fewer = plate()
        del fewer["Arm.receipt.json"]
        for files in (plate(plate_sha256="x"), other, fewer, plate(parts=[]), plate(parts=[(LEG, "leg.FCStd", "Leg", 0)]),
                      plate(parts=[(LEG, "leg.FCStd", "Leg", 10 ** 9)]), plate(parts=[(LEG, "leg.FCStd", "Leg", "4")]), {**plate(), "stand.plate.json": b"[]"}, {**plate(), "b.plate.json": b"{}"}):
            self.assertEqual(self.add(files)[0], 400)
        self.assertNotIn("print", self.rev())

    def test_a_plate_names_the_projects_that_are_not_in_the_revision(self):
        """an assembly with loose copies: its plate still knows which assembly it was made for"""
        self.c.post("/api/models/stand?filename=stand.FCStd", STAND)
        st, got = self.add(plate(), rev=2)
        self.assertEqual((st, got["made_from"]), (201, ["arm.FCStd", "leg.FCStd"]))

    def test_other_bundles_take_no_3mf(self):
        self.c.post("/api/models/stand?filename=stand.zip", zipped(dict(zip(("a.FCStd", "b.FCStd"), (LEG, ARM)))))
        self.assertEqual(self.add(plate(), rev=2)[0], 400)

    def test_the_public_server_gives_it(self):
        url = self.add(plate())[1]["url"]
        self.c.post("/api/models/stand/meta", json.dumps({"public": [1]}).encode())
        pub = Client(serve(self, self.data, public=True))
        self.assertEqual(pub.raw(url)[0], 200)
        self.assertEqual(len(self.rev(c=pub)["print"]["parts"]), 5)


class Push(Case):
    def write(self, files, folder=""):
        for n, d in files.items():
            p = os.path.join(self.dir, folder, n)
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, "wb") as f:
                f.write(d)

    def push(self, *more):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            push.main(["stand", os.path.join(self.dir, "stand.FCStd"), "--url", self.c.base, *more])
        return out.getvalue()

    def test_the_plate_goes_along(self):
        self.write(FILES)
        self.write({**plate(), "notes.txt": b"mine"}, "stand-plate")
        self.assertIn("with its 3MF", self.push())
        self.assertEqual(len(self.rev()["print"]["parts"]), 5)

    def test_an_old_plate_stays_home_and_says_why(self):
        self.write(FILES)
        self.write(plate(assembly=b"older"), "stand-plate")
        out = self.push()
        self.assertIn("OK stand r1", out)
        self.assertRegex(out, "3MF not sent.*Make a Plate")

    def test_a_current_export_goes_before_an_old_plate(self):
        self.write({"stand.FCStd": LEG})
        self.write(plate(assembly=b"older"), "stand-plate")
        self.write({"stand.3mf": mf(), "stand.receipt.json": json.dumps(receipt(LEG, project="stand.FCStd")).encode()}, "stand-print")
        self.assertIn("with its 3MF", self.push())
        self.assertEqual(self.rev()["print"]["parts"], ["Hook"])

    def test_no_print_leaves_it_out(self):
        self.write(FILES)
        self.write(plate(), "stand-plate")
        self.assertNotIn("3MF", self.push("--no-print"))


if __name__ == "__main__":
    unittest.main()
