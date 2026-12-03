#!/usr/bin/env python3
"""Seed the local store with your own files (read-only: they are copied).

  python3 tools/seed.py [--data ./data] NAME FILE [FILE ...]

Each FILE becomes the next revision of NAME, in the order given, and each revision's
timestamp is the file's mtime. A file identical to a stored revision is skipped.
Missing files are skipped.

Example: python3 tools/seed.py demo-assembly examples/demo-assembly-r1.FCStd examples/demo-assembly-r2.FCStd
"""
import argparse, hashlib, os, sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import server  # noqa: E402


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--data", default=os.path.join(server.ROOT, "data"))
    ap.add_argument("name")
    ap.add_argument("files", nargs="+")
    a = ap.parse_args()
    store = server.Store(a.data)
    for p in (p for p in a.files if os.path.exists(p)):
        with open(p, "rb") as f:
            data = f.read()
        sha = hashlib.sha256(data).hexdigest()
        have = [r for r in store.revisions(a.name) or [] if r["sha256"] == sha]
        if have:
            print(f"{a.name} r{have[0]['rev']}: {os.path.basename(p)} already there")
            continue
        rec, _ = store.add(a.name, os.path.basename(p), data, os.path.basename(p), created=os.path.getmtime(p))
        print(f"{a.name} r{rec['rev']}: {os.path.basename(p)} stored")


if __name__ == "__main__":
    main()
