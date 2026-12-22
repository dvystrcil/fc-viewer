"""Deleting a model: it moves to data/trash, can be listed and restored, and the public mode has none of it."""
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

STEP = b"ISO-10303-21; one"


class Trash(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.base = self.start()

    def start(self, **kw):
        httpd = server.make_server(("127.0.0.1", 0), data_dir=self.tmp.name, **kw)
        threading.Thread(target=httpd.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        return f"http://127.0.0.1:{httpd.server_address[1]}"

    def call(self, method, path, data=None, base=None):
        r = urllib.request.Request((base or self.base) + path, data=data, method=method)
        try:
            with urllib.request.urlopen(r) as resp:
                body, st = resp.read(), resp.status
        except urllib.error.HTTPError as e:
            with e:
                body, st = e.read(), e.code
        try:
            return st, json.loads(body)
        except ValueError:
            return st, body

    def push(self, name, data=STEP):
        return self.call("POST", f"/api/models/{name}?filename=a.step&message=m", data)

    def names(self, base=None):
        return sorted(m["name"] for m in self.call("GET", "/api/models", base=base)[1]["models"])

    def test_delete_then_restore_brings_everything_back(self):
        self.push("my%20part")
        self.push("my%20part", STEP + b"2")
        self.push("other")
        self.call("PUT", "/api/models/my%20part/meta", b'{"public": [2]}')
        before = self.call("GET", "/api/models/my%20part")[1]
        st, r = self.call("DELETE", "/api/models/my%20part")
        self.assertEqual((st, r["name"]), (200, "my part"))
        self.assertEqual(self.names(), ["other"])
        self.assertEqual(self.call("GET", "/api/models/my%20part")[0], 404)
        items = self.call("GET", "/api/trash")[1]["trash"]
        self.assertEqual([(i["id"], i["name"], i["revisions"]) for i in items], [(r["id"], "my part", 2)])
        self.assertGreater(items[0]["deleted"], 1.7e9)
        st, back = self.call("POST", f"/api/trash/{urllib.request.quote(r['id'], safe='')}/restore", b"")
        self.assertEqual((st, back), (200, {"restored": "my part"}))
        self.assertEqual(self.call("GET", "/api/models/my%20part")[1], before)
        self.assertEqual(self.call("GET", "/api/models/my%20part/1")[1], STEP)
        self.assertEqual(self.call("GET", "/api/trash")[1]["trash"], [])

    def test_a_name_can_be_reused_and_deleted_again(self):
        self.push("part")
        a = self.call("DELETE", "/api/models/part")[1]["id"]
        self.assertEqual(self.push("part", STEP + b"new")[1]["rev"], 1)
        self.assertEqual(self.call("POST", f"/api/trash/{a}/restore", b"")[0], 409)  # never over a live model
        self.assertEqual(self.call("GET", "/api/models/part/1")[1], STEP + b"new")
        b = self.call("DELETE", "/api/models/part")[1]["id"]
        self.assertNotEqual(a, b)
        self.assertEqual([i["id"] for i in self.call("GET", "/api/trash")[1]["trash"]], [b, a])  # newest first
        self.assertEqual(self.call("POST", f"/api/trash/{a}/restore", b"")[0], 200)
        self.assertEqual(self.call("GET", "/api/models/part/1")[1], STEP)

    def test_what_is_refused(self):
        self.push("part")
        self.assertEqual(self.call("DELETE", "/api/models/nope")[0], 404)
        self.assertEqual(self.call("DELETE", "/api/models/part/1")[0], 404)  # whole models only
        self.assertEqual(self.call("DELETE", "/api/models")[0], 404)
        self.assertEqual(self.call("DELETE", "/api/models/")[0], 400)
        self.assertIn(self.call("DELETE", "/api/models/..%2Fthemes")[0], (400, 404))
        for bad in ("nope", "1-..", "..%2Fstore%2Fpart", "1766000000000-..%2F..%2Fstore%2Fpart"):
            self.assertEqual(self.call("POST", f"/api/trash/{bad}/restore", b"")[0], 404, bad)
        self.assertEqual(self.names(), ["part"])

    def test_the_public_mode_can_neither_delete_nor_see_the_trash(self):
        for n in ("part", "gone"):
            self.push(n)
            self.call("PUT", f"/api/models/{n}/meta", b'{"public": [1]}')
        pub = self.start(public=True)
        self.assertEqual(self.names(pub), ["gone", "part"])
        tid = self.call("DELETE", "/api/models/gone")[1]["id"]
        self.assertEqual(self.names(pub), ["part"])  # gone from the public page at once
        self.assertEqual(self.call("DELETE", "/api/models/part", base=pub)[0], 405)
        self.assertEqual(self.call("POST", f"/api/trash/{tid}/restore", b"", base=pub)[0], 405)
        self.assertEqual(self.call("GET", "/api/trash", base=pub)[0], 404)
        self.assertEqual(self.names(), ["part"])

    # -- removal after FC_VIEWER_TRASH_DAYS ---------------------------------------
    def age(self, tid, days):
        """make a trashed model look deleted that many days ago; its new id"""
        t = os.path.join(self.tmp.name, "trash")
        new = f"{int(tid[:13]) - round(days * 86400000)}{tid[13:]}"
        os.rename(os.path.join(t, tid), os.path.join(t, new))
        return new

    def trash(self, name, days=0):
        self.push(name)
        tid = self.call("DELETE", f"/api/models/{name}")[1]["id"]
        return self.age(tid, days) if days else tid

    def test_only_models_past_the_limit_are_removed(self):
        store = server.Store(self.tmp.name)
        old, edge, new = self.trash("old", 90.01), self.trash("edge", 89.99), self.trash("new")
        self.push("live")
        t = os.path.join(self.tmp.name, "trash")
        os.makedirs(os.path.join(t, "my-notes"))  # not made by the app: never touched
        self.assertEqual(store.purge_trash(90), [old])
        self.assertEqual(sorted(os.listdir(t)), sorted([edge, new, "my-notes"]))
        self.assertEqual(self.names(), ["live"])
        self.assertEqual(store.purge_trash(90), [])
        self.assertEqual(self.call("POST", f"/api/trash/{edge}/restore", b"")[0], 200)
        self.assertEqual(self.call("GET", "/api/models/edge/1")[1], STEP)

    def test_age_counts_from_the_deletion_not_from_the_file_dates(self):
        tid = self.trash("part")
        os.utime(os.path.join(self.tmp.name, "trash", tid), (0, 0))
        self.assertEqual(server.Store(self.tmp.name).purge_trash(90), [])

    def test_zero_days_keeps_everything_and_an_interrupted_removal_is_finished(self):
        store = server.Store(self.tmp.name)
        old = self.trash("old", 5000)
        self.assertEqual(store.purge_trash(0), [])
        self.assertEqual([i["id"] for i in self.call("GET", "/api/trash")[1]["trash"]], [old])
        t = os.path.join(self.tmp.name, "trash")
        os.makedirs(os.path.join(t, f"purge-{old}", "x"))  # the server stopped half way through one
        self.assertEqual(store.purge_trash(90), [old])
        self.assertEqual(os.listdir(t), [])

    def test_no_trash_yet(self):
        self.assertEqual(server.Store(self.tmp.name).purge_trash(90), [])

    def test_the_api_says_how_long_models_are_kept(self):
        self.assertEqual(self.call("GET", "/api/trash")[1]["days"], 90)
        self.assertEqual(self.call("GET", "/api/trash", base=self.start(trash_days=0))[1]["days"], 0)

    def test_the_setting(self):
        for v, want in ((None, 90), ("", 90), ("0", 0), (" 30 ", 30)):
            self.assertEqual(server.trash_days_from({} if v is None else {"FC_VIEWER_TRASH_DAYS": v}), want)
        for bad in ("9O", "-1", "1.5", "never"):
            with self.assertRaises(SystemExit):
                server.trash_days_from({"FC_VIEWER_TRASH_DAYS": bad})


if __name__ == "__main__":
    unittest.main()
