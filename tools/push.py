#!/usr/bin/env python3
"""Push a file as the next revision of a name. Plain python 3, no packages.

  push.py <name> <file> -m "<message>" [--url http://localhost:8642]   (or FC_VIEWER_URL)

Prints "fc-viewer: OK <name> r<n>: <url>" (or "... unchanged" when the file equals the latest revision).
An assembly that links to parts in other FreeCAD files (App::Link) goes with those files, as one zip that keeps their folders.
For a FreeCAD project with a <project>-print folder beside it (Print Preflight's Export for Printing), the 3MF in it goes
along, unless it was made from another version of the project. --no-print leaves it out.
An assembly's plate, in <assembly>-plate (Print Preflight's Make a Plate), goes along the same way.
For an assembly, --print-from part.FCStd sends the 3MF of a part in it, from that part's own project.

Without links and 3MF, the same as: curl --data-binary @<file> "<url>/api/models/<name>?filename=<file>&message=<message>"
"""
import argparse, hashlib, io, json, os, sys, urllib.error, urllib.parse, urllib.request, zipfile
import xml.etree.ElementTree as ET


def links(path):
    """the other FreeCAD files that the App::Links in a FreeCAD file point at, as full paths"""
    if not path.lower().endswith(".fcstd"):
        return []
    out = []
    try:
        with zipfile.ZipFile(path) as z, z.open("Document.xml") as f:
            for _, e in ET.iterparse(f):
                if e.tag == "Property":
                    if e.get("name") == "LinkedObject":
                        out += [x.get("file") for x in e.iter() if x.get("file")]
                    e.clear()
    except (zipfile.BadZipFile, KeyError, ET.ParseError):      # not a project: the viewer says so when it opens it
        return []
    return [os.path.normpath(os.path.join(os.path.dirname(path), n)) for n in dict.fromkeys(out)]


def with_links(path):
    """[path, and every FreeCAD file it links to, also through another]. A missing one stops the push"""
    found = [os.path.abspath(path)]
    for f in found:                        # it grows while it runs
        for n in links(f):
            if n not in found:
                if not os.path.isfile(n):
                    raise SystemExit(f"fc-viewer: nothing sent. {n} isn't there, and {os.path.basename(f)} links to it")
                found.append(n)
    return found


def assembly_zip(files):
    """(the zip, the names in it) for an assembly, files[0], and the files it links to. The same files always give the same bytes"""
    try:
        root = os.path.commonpath([os.path.dirname(f) for f in files])
    except ValueError:
        raise SystemExit("fc-viewer: nothing sent. The assembly and its parts are on different drives")
    names = [os.path.relpath(f, root).replace(os.sep, "/") for f in files]
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:   # stored: an .FCStd is a zip already
        z.writestr(zipfile.ZipInfo("bundle.json"), json.dumps({"assembly": names[0]}))
        for n, f in sorted(zip(names, files)):
            with open(f, "rb") as g:
                z.writestr(zipfile.ZipInfo(n), g.read())
    return out.getvalue(), names


def push(url, name, path, message):
    files = with_links(path)
    filename = os.path.basename(path)
    if len(files) > 1:
        data, names = assembly_zip(files)
        filename = os.path.splitext(filename)[0] + ".zip"
        print(f"fc-viewer: {names[0]} links to {', '.join(sorted(names[1:]))}: sending them together")
    else:
        with open(path, "rb") as f:
            data = f.read()
    q = urllib.parse.urlencode({"filename": filename, "message": message})
    req = urllib.request.Request(f"{url.rstrip('/')}/api/models/{urllib.parse.quote(name, safe='')}?{q}",
                                 data=data, method="POST", headers={"Content-Type": "application/octet-stream"})
    try:
        with urllib.request.urlopen(req) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        raise SystemExit(f"fc-viewer: HTTP {e.code} {e.read()[:300]!r}")


def print_files(path, folder="-print"):
    """a zip of the 3MF and the receipts in <project>-print (or -plate, with its list) beside a FreeCAD project, or None"""
    stem, ext = os.path.splitext(path)
    folder = stem + folder
    if ext.lower() != ".fcstd" or not os.path.isfile(os.path.join(folder, os.path.basename(stem) + ".3mf")):
        return None
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        for n in sorted(os.listdir(folder)):
            if n == os.path.basename(stem) + ".3mf" or n.endswith((".receipt.json", ".plate.json")):
                z.write(os.path.join(folder, n), n)
    return out.getvalue()


def stale(path, data):
    """is this export from another version of the project at `path`?"""
    with open(path, "rb") as f:
        sha = hashlib.sha256(f.read()).hexdigest()
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        lists = [n for n in z.namelist() if n.endswith(".plate.json")]      # a plate names its assembly there; its receipts name the parts
        return any(json.loads(z.read(n)).get("project_sha256") != sha for n in lists or z.namelist() if n.endswith(".json"))


def push_print(url, name, rev, data, assembly=False):
    """"" when the server took the 3MF, else why not"""
    req = urllib.request.Request(f"{url.rstrip('/')}/api/models/{urllib.parse.quote(name, safe='')}/{rev}/print{'?assembly=1' if assembly else ''}", data=data, method="POST",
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
    ap.add_argument("--print-from", metavar="PART.FCStd", help="for an assembly: send the 3MF of this part's own project")
    ap.add_argument("--no-print", action="store_true", help="leave out the 3MF in <project>-print or <assembly>-plate")
    a = ap.parse_args(argv)
    part = a.print_from
    found = [] if a.no_print else [p for p in ([print_files(part)] if part else [print_files(a.file, "-plate"), print_files(a.file)]) if p]
    prints = next((p for p in found if not stale(part or a.file, p)), found[0] if found else None)
    why = ""
    if part and not a.no_print:
        why = f"no 3MF in the -print folder beside {part}" if not prints else f"{part} was saved after the export: export it again" if stale(part, prints) else ""
    r = push(a.url, a.name, a.file, a.message)
    link = f"{a.url.rstrip('/')}/#/m/{urllib.parse.quote(a.name, safe='')}/{r['rev']}"
    print(f"fc-viewer: OK {a.name} r{r['rev']}: {link}" + (" (unchanged)" if r.get("unchanged") else ""))
    if prints or why:
        why = why or push_print(a.url, a.name, r["rev"], prints, bool(part))
        print(f"fc-viewer: 3MF not sent: {why}" if why else f"fc-viewer: OK r{r['rev']} with its 3MF")
    return 0


if __name__ == "__main__":
    sys.exit(main())
