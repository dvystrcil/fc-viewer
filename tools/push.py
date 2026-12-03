#!/usr/bin/env python3
"""Push a file as the next revision of a name. Plain python 3, no packages.

  push.py <name> <file> -m "<message>" [--url http://localhost:8642]   (or FC_VIEWER_URL)

Prints "fc-viewer: OK <name> r<n>: <url>" (or "... unchanged" when the file equals the latest revision).
The same as: curl --data-binary @<file> "<url>/api/models/<name>?filename=<file>&message=<message>"
"""
import argparse, json, os, sys, urllib.error, urllib.parse, urllib.request


def push(url, name, path, message):
    q = urllib.parse.urlencode({"filename": os.path.basename(path), "message": message})
    with open(path, "rb") as f:
        req = urllib.request.Request(f"{url.rstrip('/')}/api/models/{urllib.parse.quote(name, safe='')}?{q}",
                                     data=f.read(), method="POST", headers={"Content-Type": "application/octet-stream"})
    try:
        with urllib.request.urlopen(req) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        raise SystemExit(f"fc-viewer: HTTP {e.code} {e.read()[:300]!r}")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("name"); ap.add_argument("file")
    ap.add_argument("-m", "--message", default="")
    ap.add_argument("--url", default=os.environ.get("FC_VIEWER_URL", "http://localhost:8642"))
    a = ap.parse_args(argv)
    r = push(a.url, a.name, a.file, a.message)
    link = f"{a.url.rstrip('/')}/#/m/{urllib.parse.quote(a.name, safe='')}/{r['rev']}"
    print(f"fc-viewer: OK {a.name} r{r['rev']}: {link}" + (" (unchanged)" if r.get("unchanged") else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main())
