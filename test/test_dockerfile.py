"""The container image's contract, read from the Dockerfile (stdlib only).

These are the promises a deployment relies on: reproducible bases, no install
scripts, a non-root numeric user, data under /data, a health check, and the
server listening beyond loopback. Building and running the image is the job of
whoever builds it; this only keeps the file from drifting.
"""
import os
import re
import unittest

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")


def read(name):
    with open(os.path.join(ROOT, name)) as f:
        return f.read()


def instructions(text):
    """(INSTRUCTION, args) per logical line: comments dropped, continuations joined"""
    out, buf = [], ""
    for line in text.splitlines():
        if not buf and line.lstrip().startswith("#"):
            continue
        buf += line.rstrip("\\").strip() + " " if line.rstrip().endswith("\\") else line.strip()
        if not line.rstrip().endswith("\\"):
            if buf.strip():
                word, _, rest = buf.strip().partition(" ")
                out.append((word.upper(), rest.strip()))
            buf = ""
    return out


class Dockerfile(unittest.TestCase):
    def setUp(self):
        self.text = read("Dockerfile")
        self.ins = instructions(self.text)

    def args(self, word):
        return [a for w, a in self.ins if w == word]

    def test_every_base_is_pinned_by_digest(self):
        froms = self.args("FROM")
        self.assertGreaterEqual(len(froms), 1)
        for f in froms:
            image = f.split()[0]
            self.assertRegex(image, r"@sha256:[0-9a-f]{64}$", f"FROM {f} is not pinned by digest")

    def test_npm_never_runs_install_scripts(self):
        npm = [a for a in self.args("RUN") if re.search(r"\bnpm\b", a)]
        self.assertTrue(npm, "no npm step")
        for a in npm:
            self.assertIn("npm ci", a)
            self.assertIn("--ignore-scripts", a)

    def test_runs_as_a_numeric_non_root_user(self):
        users = self.args("USER")
        self.assertTrue(users, "no USER")
        uid = users[-1].split(":")[0]
        self.assertTrue(uid.isdigit() and int(uid) != 0, f"USER {users[-1]}: want a numeric non-zero uid")

    def test_data_lives_in_a_volume_at_slash_data(self):
        env = " ".join(self.args("ENV"))
        self.assertRegex(env, r"FC_VIEWER_DATA=/data\b")
        self.assertTrue(any("/data" in v for v in self.args("VOLUME")), "no VOLUME /data")

    def test_listens_beyond_loopback(self):
        self.assertRegex(" ".join(self.args("ENV")), r"FC_VIEWER_HOST=0\.0\.0\.0\b")
        self.assertTrue(self.args("EXPOSE"))

    def test_has_a_healthcheck_on_healthz(self):
        hc = self.args("HEALTHCHECK")
        self.assertEqual(len(hc), 1)
        self.assertIn("/healthz", hc[0])

    def test_no_bytecode_writes_so_the_root_filesystem_can_be_read_only(self):
        self.assertRegex(" ".join(self.args("ENV")), r"PYTHONDONTWRITEBYTECODE=1\b")

    def test_dockerignore_keeps_local_state_out_of_the_context(self):
        ignored = {l.strip().rstrip("/") for l in read(".dockerignore").splitlines()
                   if l.strip() and not l.startswith("#")}
        for p in ("node_modules", "data", ".git"):
            self.assertIn(p, ignored)


if __name__ == "__main__":
    unittest.main()
