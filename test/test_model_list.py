"""GET /api/models reads each model's small files once: over a network disk every extra read is a wait."""
import builtins
import io
import os
import sys
import tempfile
import unittest
import zipfile
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import server  # noqa: E402

PNG = server.PNG_MAGIC + b"x"


def fcstd(thumb):
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w") as z:
        z.writestr("Document.xml", "<x/>")
        if thumb:
            z.writestr("thumbnails/Thumbnail.png", PNG)
    return b.getvalue()


class ModelList(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.s = s = server.Store(t.name)
        s.add("step", "a.step", b"one", created=1)
        s.add("step", "a.step", b"two", "second", created=5)
        s.add("rendered", "a.step", b"x", created=4)
        s.set_thumbnail("rendered", 1, PNG)
        s.add("embedded", "a.FCStd", fcstd(True), created=3)
        s.add("no thumb", "a.FCStd", fcstd(False), created=2)
        s.set_meta("step", {"public": [1]})
        os.makedirs(os.path.join(s.root, "empty"))
        os.makedirs(os.path.join(s.root, "bad~name"))

    def opened(self, public_only=False):
        real, seen = builtins.open, []
        with mock.patch("builtins.open", lambda p, *a, **k: (seen.append(p), real(p, *a, **k))[1]):
            out = self.s.names(public_only)
        return out, seen

    def test_the_answer(self):
        out = self.s.names()
        self.assertEqual([(m["name"], m["revisions"], m["latest"]["rev"], m["public"]) for m in out],
                         [("step", 2, 2, 1), ("rendered", 1, 1, 0), ("embedded", 1, 1, 0), ("no thumb", 1, 1, 0)])
        self.assertEqual([m["thumbnail"] for m in out],
                         [None, "/api/models/rendered/1/thumbnail", "/api/models/embedded/1/thumbnail", None])
        pub = self.s.names(public_only=True)
        self.assertEqual([(m["name"], m["revisions"], m["latest"]["rev"], "public" in m) for m in pub], [("step", 1, 1, False)])

    def test_no_file_is_read_twice_and_no_picture_is_read(self):
        for public in (False, True):
            _, seen = self.opened(public)
            seen = [str(p) for p in seen]
            self.assertEqual(len(seen), len(set(seen)), seen)
            self.assertFalse([p for p in seen if p.endswith(".png")])

    def test_a_change_shows_at_once(self):
        self.s.names()
        self.s.add("step", "a.step", b"three", created=6)
        self.s.set_thumbnail("step", 3, PNG)
        self.s.set_meta("step", {"public": None})
        self.s.delete("rendered")
        m = {x["name"]: x for x in self.s.names()}
        self.assertEqual((m["step"]["revisions"], m["step"]["public"], bool(m["step"]["thumbnail"])), (3, 0, True))
        self.assertNotIn("rendered", m)


if __name__ == "__main__":
    unittest.main()
