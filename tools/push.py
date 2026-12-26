#!/usr/bin/env python3
"""Push a file as the next revision of a name. Plain python 3, no packages.

  push.py <name> <file> -m "<message>" [--url http://localhost:8642]   (or FC_VIEWER_URL)

Prints "fc-viewer: OK <name> r<n>: <url>" (or "... unchanged" when the file equals the latest revision).
For a FreeCAD project with a <project>-print folder beside it (Print Preflight's Export for Printing), the 3MF in it goes
along, unless it was made from another version of the project. --no-print leaves it out.

Without the 3MF, the same as: curl --data-binary @<file> "<url>/api/models/<name>?filename=<file>&message=<message>"
"""
import argparse, io, json, os, sys, urllib.error, urllib.parse, urllib.request, zipfile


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


def print_files(path):
    """a zip of the 3MF and the receipts in <project>-print beside a FreeCAD project, or None"""
    stem, ext = os.path.splitext(path)
    folder = stem + "-print"
    if ext.lower() != ".fcstd" or not os.path.isfile(os.path.join(folder, os.path.basename(stem) + ".3mf")):
        return None
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        for n in sorted(os.listdir(folder)):
            if n == os.path.basename(stem) + ".3mf" or n.endswith(".receipt.json"):
                z.write(os.path.join(folder, n), n)
    return out.getvalue()


def push_print(url, name, rev, data):
    """"" when the server took the 3MF, else why not"""
    req = urllib.request.Request(f"{url.rstrip('/')}/api/models/{urllib.parse.quote(name, safe='')}/{rev}/print", data=data, method="POST",
                                 headers={"Content-Type": "application/zip"})
    try:
        with urllib.request.urlopen(req):
            return ""
    except urllib.error.HTTPError as e:
        try:
            return json.loads(e.read())["error"]
        except (ValueError, KeyError, TypeError):
            return f"HTTP {e.code} (an older fc-viewer?)"


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("name"); ap.add_argument("file")
    ap.add_argument("-m", "--message", default="")
    ap.add_argument("--url", default=os.environ.get("FC_VIEWER_URL", "http://localhost:8642"))
    ap.add_argument("--no-print", action="store_true", help="leave out the 3MF in <project>-print")
    a = ap.parse_args(argv)
    prints = None if a.no_print else print_files(a.file)
    r = push(a.url, a.name, a.file, a.message)
    link = f"{a.url.rstrip('/')}/#/m/{urllib.parse.quote(a.name, safe='')}/{r['rev']}"
    print(f"fc-viewer: OK {a.name} r{r['rev']}: {link}" + (" (unchanged)" if r.get("unchanged") else ""))
    if prints:
        why = push_print(a.url, a.name, r["rev"], prints)
        print(f"fc-viewer: 3MF not sent: {why}" if why else f"fc-viewer: OK r{r['rev']} with its 3MF")
    return 0


if __name__ == "__main__":
    sys.exit(main())
