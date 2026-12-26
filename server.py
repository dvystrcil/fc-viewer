#!/usr/bin/env python3
"""fc-viewer: a tiny revision store + static server for the in-browser FreeCAD/STEP viewer.

  python3 server.py [--host 0.0.0.0] [--port 8642] [--data ./data] [--public-url https://cad.example] [--public]

Settings also come from the environment: FC_VIEWER_HOST, FC_VIEWER_PORT, FC_VIEWER_DATA and
FC_VIEWER_PUBLIC_URL. Set the public URL when a reverse proxy (TLS, another host name) sits in
front: the Send-to-slicer link is built from it instead of the request's Host header.

Revisions are plain files: <data>/store/<name>/<n>.<ext> plus <data>/store/<name>/revisions.json.
No database. Python stdlib only.

--public (env FC_VIEWER_MODE=public) serves the same store read-only, for the internet: only the
revisions a name's meta lists in "public" (set on the LAN server), only GETs. Every write answers 405,
a name or revision that isn't public answers 404, slicer exports are off, themes imported on the LAN
server are offered but none can be imported or deleted, and the store
can be mounted read-only. Revision files are sent with Cache-Control: public, max-age=PUBLIC_MAX_AGE,
so a revision taken off the list stops being served by a cache within that time.

Static files carry an ETag (a hash of their content) and answer a matching If-None-Match with 304.
The app's own files are no-cache. The vendored libraries are also served at
/vendor/<name>@<version>/ (version from node_modules/<package>/package.json), cached for a year as
immutable; the app's .html/.js/.css are sent with their /vendor/<name>/ references pinned to it.

API
  GET  /api/models                       names, each with its revision count and latest revision
  GET  /api/models/<name>                that name's revisions (rev, filename, ext, message, created, size)
  GET  /api/models/<name>/<rev|latest>   the file of one revision
  POST /api/models/<name>                push the next revision (PUT works too). Either
                                           a raw body + ?filename=<f>&message=<m>, or
                                           multipart/form-data with fields file (+ filename) and message.
                                         A .zip is a bundle of model files, or a FreeCAD assembly with the files it
                                           links to (bundle.json {"assembly": <path>}; tools/push.py makes it).
                                         An upload identical to the latest revision is not stored again.
  GET  /api/models/<name>/<rev>/thumbnail   a PNG: the one rendered by the browser, else the one inside
                                           the .FCStd (thumbnails/Thumbnail.png); 404 if neither
  POST /api/models/<name>/<rev>/thumbnail   store a browser-rendered PNG beside the revision (<= 512 KiB)
  GET  /api/models/<name>/meta           per-name metadata: {"orientation": [x, y, z, w]} (a unit quaternion),
                                           {"public": [rev, ...]} (the revisions --public serves)
  PUT  /api/models/<name>/meta           set the keys a JSON patch names; null clears a key. Kept in meta.json,
                                           never in the files.
  DELETE /api/models/<name>              move the whole model to <data>/trash/; returns {"id", "name"}
  GET  /api/trash                        {"trash": [{"id", "name", "deleted", "revisions", "latest"}]}, newest first
  POST /api/trash/<id>/restore           move it back; 409 if a model has that name now. The list also has
                                           "days": models are removed for good that long after deletion (0: never)
                                           (none of these three in the public mode)
  GET  /api/config                       {"mode": "private" | "public" (--public), "converter": true | false,
                                           "version": "x.y.z" (not in the public mode)}
  POST /api/themes                       {"extension": "pub.ext", "label", "uiTheme"?, "name", "type": "light" | "dark",
                                           "colors": {key: "#hex"}}: save a theme in <data>/themes/. The browser fetches it
                                           from Open VSX (web/lib/vsix.js); the server makes no request for it
  GET  /api/themes, GET|DELETE /api/themes/<id>   the cached themes (plain JSON, usable offline)
  POST /api/exports?filename=<part>.stl  park a mesh for the slicer for an hour; returns {"url": ...}
  GET  /export/<token>/<filename>        serve it (what OrcaSlicer downloads)
  GET  /healthz                          {"ok": true}: the process answers and the store is readable

Solids (issue #44), only when FC_VIEWER_CONVERTER_URL names an fc-convert service, and never in the public mode:
  POST /api/models/<name>/<rev>/solid?repair=0|1&scale=F   send an STL revision to fc-convert and keep what comes
                                           back beside it as <data>/store/<name>/<rev>.solid/ (.FCStd, .step,
                                           report.json). 201 a solid, 422 refused (the reason is kept and shown;
                                           a later POST, e.g. with repair=1, tries again), 200 already made (a
                                           solid is made once), 400 not an STL, 502/503 the converter failed/busy.
  GET  /api/models/<name>/<rev>/solid    the stored result: {"ok", "reason", "faces", "volume_mm3", "files": [...]}
  GET  /api/models/<name>/<rev>/solid/<file>   download one of its files
  /api/config then says "converter": true; a revision in GET /api/models/<name> carries "solid": "ok" | "refused".

Print files, made by Print Preflight's Export for Printing (https://github.com/dvystrcil/fc-print-preflight):
  POST /api/models/<name>/<rev>/print    keep a 3MF beside a FreeCAD revision, in <data>/store/<name>/<rev>.print/. The body
                                           is a zip of one .3mf and every .receipt.json of the export (tools/push.py sends it).
                                           201; it replaces an earlier one. 409 when a receipt is for another version of the
                                           project, or says that a part needs a fix. 400 for a 3MF that holds more than shapes:
                                           one saved by a slicer has its owner's presets in it.
                                           An assembly's parts have projects of their own: then the 409 carries "made_from", their
                                           file names, and ?assembly=1 takes the 3MF. Never for the revision's own file name.
                                           A linked assembly's zip holds its parts' projects, so they are matched by checksum.
                                           Make a Plate's <assembly>.plate.json may go along: it names the assembly's version
                                           and how many of each part are on the plate, so nothing is asked.
  GET  /api/models/<name>/<rev>/print/<name>-r<rev>.3mf   download it; the public mode too, for a public revision
  A revision with one carries "print": {"name", "url", "size", "parts", "layer_height", "supports"},
  and "made_from", [file name], when parts came from projects of their own.
"""
import argparse
import concurrent.futures
import email.parser
import email.policy
import hashlib
import io
import json
import mimetypes
import os
import re
import secrets
import shutil
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
import zlib
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


ROOT = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(ROOT, "web")


def read_version(path):
    """the "version" of a package.json, or None"""
    try:
        with open(path) as f:
            v = json.load(f)["version"]
        return v if isinstance(v, str) else None
    except (OSError, ValueError, KeyError, TypeError):
        return None


VERSION = read_version(os.path.join(ROOT, "package.json"))
NODE_MODULES = os.path.join(ROOT, "node_modules")
VENDOR = {  # /vendor/<name>/ -> (npm package, its directory served read-only, no listing)
    "three": ("three", ""),
    "occt": ("occt-import-js", "dist"),
    "fflate": ("fflate", "esm"),
    "fonts/plex-sans": ("@fontsource/ibm-plex-sans-condensed", "files"),
    "fonts/plex-mono": ("@fontsource/ibm-plex-mono", "files"),
}
# Caching (issue #28). Every static file carries a strong ETag (a hash of what is sent), so a
# conditional GET answers 304. The app's own code is no-cache: checked on every load, so a release
# shows on the next visit. Vendor files are also served at /vendor/<name>@<version>/, the version
# read from the package's package.json, and those are cached for a year: the app's files are sent
# with their /vendor/<name>/ references rewritten to that path, so bumping a library changes its URL.
IMMUTABLE = "public, max-age=31536000, immutable"
APP_TEXT = {".html", ".js", ".mjs", ".css"}  # app files whose /vendor/ references are rewritten
VENDOR_REF = re.compile(r"/vendor/(" + "|".join(re.escape(n) for n in sorted(VENDOR, key=len, reverse=True)) + r")/")
MODEL_EXTS = {"step", "stp", "fcstd", "brep", "brp", "iges", "igs", "stl", "zip"}
BUNDLE_MANIFEST = "bundle.json"


def check_bundle(data):
    """a .zip revision (a bundle): model files at its top level, no zip inside, and an optional
    bundle.json {"files": [{"file": <member>, "label"?: <text>}, ...]} naming only model files in it.
    Or a linked assembly: {"assembly": <member>}, an .FCStd, with the .FCStd files it links to in their folders.
    Raises BadRequest. The browser reads it the same way (web/lib/bundle.js)."""
    try:
        z = zipfile.ZipFile(io.BytesIO(data))
        names = [i.filename for i in z.infolist() if not i.is_dir()]
    except (zipfile.BadZipFile, ValueError) as e:
        raise BadRequest(f"bundle: not a readable zip ({e})")
    man = None
    if BUNDLE_MANIFEST in names:
        try:
            man = json.loads(z.read(BUNDLE_MANIFEST))
        except (ValueError, RuntimeError, NotImplementedError, zipfile.BadZipFile, zlib.error):
            pass
    if isinstance(man, dict) and "assembly" in man:
        return check_assembly(man, names)
    is_model = lambda n: "." in n and n.rsplit(".", 1)[-1].lower() in MODEL_EXTS - {"zip"}
    for n in names:
        if "/" in n or "\\" in n or n.startswith("."):
            raise BadRequest(f"bundle: {n!r}: files must sit at the top level of the zip")
        if n.lower().endswith(".zip"):
            raise BadRequest(f"bundle: {n!r}: no zip inside a bundle")
    if BUNDLE_MANIFEST in names:
        try:
            files = man["files"]
            assert isinstance(files, list) and files
        except (KeyError, TypeError, AssertionError):
            raise BadRequest('bundle: bundle.json must be {"files": [{"file": ..., "label"?: ...}, ...]}')
        for e in files:
            if not isinstance(e, dict) or not isinstance(e.get("file"), str):
                raise BadRequest("bundle: each bundle.json entry needs a \"file\"")
            if e["file"] not in names or not is_model(e["file"]):
                raise BadRequest(f"bundle: bundle.json names {e['file']!r}, not a model file in the zip")
            if "label" in e and not isinstance(e["label"], str):
                raise BadRequest(f"bundle: the label of {e['file']!r} must be text")
    elif not any(is_model(n) for n in names):
        raise BadRequest(f"bundle: no model file in the zip (one of {sorted(MODEL_EXTS - {'zip'})})")


def check_assembly(man, names):
    """a linked assembly's zip: only FreeCAD files, at paths that stay inside the folder somebody unpacks it in"""
    if "files" in man:
        raise BadRequest("bundle: bundle.json has either \"assembly\" or \"files\", not both")
    for n in names:
        if n == BUNDLE_MANIFEST:
            continue
        if "\\" in n or ":" in n or any(not p or p.startswith(".") for p in n.split("/")):
            raise BadRequest(f"bundle: {n!r}: not a plain path inside the zip")
        if not n.lower().endswith(".fcstd"):
            raise BadRequest(f"bundle: {n!r}: an assembly's zip holds only FreeCAD files")
    if man["assembly"] not in names or man["assembly"] == BUNDLE_MANIFEST:
        raise BadRequest(f"bundle: bundle.json names the assembly {man['assembly']!r}, not a FreeCAD file in the zip")


EXPORT_EXTS = {"stl", "3mf", "obj", "step", "stp"}
NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 ._()+-]{0,99}$")
MAX_UPLOAD = 1 << 30  # 1 GiB
MAX_DRAIN = 16 << 20  # how much of a refused body is read and dropped
MAX_THUMB = 512 << 10  # a 256 px PNG is ~20-80 KiB
MAX_META = 64 << 10
MAX_THEME = 256 << 10  # a theme's colours as JSON; a full theme is ~20-60 KiB
MAX_SOLID = 256 << 20  # the largest file accepted back from the converter
MAX_PRINT = 256 << 20  # a 3MF and its receipts, unpacked
CONVERT_TIMEOUT = 420  # seconds to wait for fc-convert (its own limit is 300 s, plus margin)
SOLID_FILE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(FCStd|step)$")
PUBLIC_MAX_AGE = 600  # seconds a cache may keep a public revision file: the most an unpublish waits
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
EXPORT_TTL = 3600
TRASH_DAYS = 90  # a deleted model is removed for good after this many days (FC_VIEWER_TRASH_DAYS)
TRASH_CHECK = 6 * 3600  # seconds between looks
TYPES = {".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm",
         ".css": "text/css", ".html": "text/html; charset=utf-8", ".json": "application/json",
         ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".stl": "model/stl", ".3mf": "model/3mf"}
VENDOR_PATH = re.compile(r"^/vendor/(" + "|".join(re.escape(n) for n in sorted(VENDOR, key=len, reverse=True))
                         + r")(?:@([^/]+))?/(.+)$")


def content_type(path):
    return TYPES.get(os.path.splitext(path)[1].lower()) or mimetypes.guess_type(path)[0] or "application/octet-stream"


class BadRequest(Exception):
    pass


class Conflict(Exception):
    """the request is well formed, but does not fit what is stored; `more` goes into the answer"""
    def __init__(self, msg, **more):
        super().__init__(msg)
        self.more = more


def vendor_version(name):
    """the installed version of /vendor/<name>/'s package, from its package.json"""
    with open(os.path.join(NODE_MODULES, VENDOR[name][0], "package.json")) as f:
        return json.load(f)["version"]


def vendor_dir(name):
    pkg, sub = VENDOR[name]
    return os.path.join(NODE_MODULES, pkg, sub)


def versioned_vendor(text):
    """an app file's text with each /vendor/<name>/ reference pinned to /vendor/<name>@<version>/"""
    versions = {}
    def pin(m):
        n = m.group(1)
        if n not in versions:
            versions[n] = vendor_version(n)
        return f"/vendor/{n}@{versions[n]}/"
    return VENDOR_REF.sub(pin, text)


_etags = {}  # (path, size, mtime_ns, inode) -> ETag of that file's bytes
_etags_lock = threading.Lock()


def etag_of(data):
    return '"' + hashlib.sha256(data).hexdigest()[:32] + '"'


def file_etag(path):
    """a strong ETag from the file's content, hashed once per process for each size+mtime+inode.
    Not size+mtime alone: npm and some image builds pin every mtime, so two releases of a file of
    the same size would look the same."""
    st = os.stat(path)
    key = (path, st.st_size, st.st_mtime_ns, st.st_ino)
    with _etags_lock:
        if key in _etags:
            return _etags[key]
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    tag = '"' + h.hexdigest()[:32] + '"'
    with _etags_lock:
        _etags[key] = tag
    return tag


def etag_matches(if_none_match, etag):
    """If-None-Match against our ETag, with the weak comparison RFC 9110 asks for: a cache that
    compressed the response may send it back as W/"..." """
    if if_none_match is None:
        return False
    if if_none_match.strip() == "*":
        return True
    strip = lambda t: t.strip()[2:] if t.strip().startswith("W/") else t.strip()
    return strip(etag) in (strip(t) for t in if_none_match.split(","))


def safe_filename(name, default="part.stl"):
    """a filename that is safe in a URL path and a file system: 'Cover (rev 2).stl' -> 'Cover_rev_2.stl'"""
    base, dot, ext = os.path.basename(name or "").rpartition(".")
    if not dot:
        base, ext = ext, ""
    base = re.sub(r"[^A-Za-z0-9._-]+", "_", base).strip("._") or os.path.splitext(default)[0]
    ext = re.sub(r"[^A-Za-z0-9]", "", ext).lower()
    return f"{base[:80]}.{ext}" if ext else base[:80]


PRINT_MEMBERS = {"[Content_Types].xml", "_rels/.rels", "3D/3dmodel.model"}  # all that Export for Printing writes in a 3MF


def read_plate(data, tmf, receipts):
    """a .plate.json (Make a Plate's list of what is on it) that belongs to this 3MF and these receipts, both as bytes. Raises BadRequest."""
    try:
        p = json.loads(data)
        rows = p["parts"]
        ok = (rows and p["plate_sha256"] == hashlib.sha256(tmf).hexdigest() and isinstance(p["project_sha256"], str)
              and all(type(r["count"]) is int and 1 <= r["count"] <= 999 for r in rows)
              and sorted(r["receipt_sha256"] for r in rows) == sorted(hashlib.sha256(b).hexdigest() for b in receipts))
    except (ValueError, KeyError, TypeError):
        ok = False
    if not ok:
        raise BadRequest("print files: the .plate.json is not the list of this 3MF and these receipts. Send the whole <assembly>-plate folder")
    return {"project_sha256": p["project_sha256"], "parts": [str(r.get("part")) for r in rows for _ in range(r["count"])]}


def read_print_files(data):
    """(the 3MF's name, its bytes, [receipt], the plate or None) from a zip of print files. Raises BadRequest."""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            infos = [i for i in z.infolist() if not i.is_dir()]
            if sum(i.file_size for i in infos) > MAX_PRINT:
                raise BadRequest(f"print files: too large (max {MAX_PRINT} bytes)")
            files = {i.filename: z.read(i) for i in infos}
    except (zipfile.BadZipFile, ValueError, RuntimeError, NotImplementedError, zlib.error) as e:
        raise BadRequest(f"print files: not a readable zip ({e})")
    receipts, tmf, lists = [], [], []
    for n, b in files.items():
        if n.endswith(".receipt.json"):
            try:
                r = json.loads(b)
            except ValueError:
                r = None
            if not isinstance(r, dict):
                raise BadRequest(f"print files: {n} is not a receipt")
            receipts.append(r)
        elif n.lower().endswith(".3mf"):
            tmf.append(n)
        elif n.endswith(".plate.json"):
            lists.append(b)
        else:
            raise BadRequest(f"print files: unexpected file {n!r}")
    if len(tmf) != 1:
        raise BadRequest(f"print files: give one 3MF, not {len(tmf)}")
    if not receipts:
        raise BadRequest("print files: no receipt (.receipt.json) beside the 3MF")
    try:
        with zipfile.ZipFile(io.BytesIO(files[tmf[0]])) as z:
            inside = set(z.namelist())
    except zipfile.BadZipFile:
        raise BadRequest(f"print files: {tmf[0]} is not a 3MF")
    if inside != PRINT_MEMBERS:
        raise BadRequest("print files: this 3MF is not the one from Export for Printing. One saved by a slicer can hold your presets")
    if len(lists) > 1:
        raise BadRequest("print files: give one .plate.json")
    plate = read_plate(lists[0], files[tmf[0]], [b for n, b in files.items() if n.endswith(".receipt.json")]) if lists else None
    return tmf[0], files[tmf[0]], receipts, plate


class Store:
    def __init__(self, data_dir, read_only=False):
        self.root = os.path.join(data_dir, "store")
        self.exports = os.path.join(data_dir, "exports")
        self.trash = os.path.join(data_dir, "trash")
        if read_only:  # the public mode: the store may be a read-only mount, and nothing is written
            if not os.path.isdir(self.root):
                raise SystemExit(f"no store at {self.root}")
        else:
            os.makedirs(self.root, exist_ok=True)
            os.makedirs(self.exports, exist_ok=True)
        self.lock = threading.Lock()
        self.readers = concurrent.futures.ThreadPoolExecutor(16, "list")
        self.embedded = set()  # the sha256 of each .FCStd known to hold a thumbnail

    # -- revisions ---------------------------------------------------------
    def _dir(self, name):
        if not NAME_RE.match(name or "") or ".." in name:
            raise BadRequest(f"bad name {name!r}: letters, digits, space and ._()+- only")
        return os.path.join(self.root, name)

    def revisions(self, name, public_only=False):
        try:
            with open(os.path.join(self._dir(name), "revisions.json")) as f:
                revs = json.load(f)
        except (FileNotFoundError, NotADirectoryError):
            return None
        if public_only:
            pub = self.public_revs(name)
            revs = [r for r in revs if r["rev"] in pub]
        return revs

    def public_revs(self, name):
        """the set of revision numbers the public mode serves"""
        return set(self.meta(name).get("public") or [])

    def is_public(self, name, rev):
        return isinstance(rev, str) and rev.isdigit() and int(rev) in self.public_revs(name)

    def names(self, public_only=False):
        # On a network disk each small read is a wait, so the models are read in parallel, each file once.
        found = self.readers.map(lambda n: self._summary(n, public_only), sorted(os.listdir(self.root)))
        return sorted((m for m in found if m), key=lambda m: m["latest"]["created"], reverse=True)

    def _summary(self, name, public_only):
        """one model's entry in the list, or None if it has nothing to show"""
        try:
            revs = self.revisions(name)
            shown = set(self.meta(name).get("public") or []) if revs else set()
        except BadRequest:
            return None
        if public_only:
            revs = [r for r in revs or [] if r["rev"] in shown]
        if not revs:
            return None
        latest = revs[-1]
        thumb = f"/api/models/{urllib.parse.quote(name, safe='')}/{latest['rev']}/thumbnail" if self.has_thumbnail(name, latest) else None
        m = {"name": name, "revisions": len(revs), "latest": latest, "thumbnail": thumb}
        return m if public_only else dict(m, public=len(shown))

    def has_thumbnail(self, name, rec):
        """whether thumbnail() would find one, without reading it"""
        if os.path.isfile(self._thumb_file(name, rec["rev"])):
            return True
        if rec["ext"] != "fcstd":
            return False
        # What is inside a file never changes, so a thumbnail found once is remembered. A miss is not: it may
        # have been a read error.
        if rec["sha256"] not in self.embedded and fcstd_thumbnail(os.path.join(self._dir(name), f"{rec['rev']}.fcstd")):
            self.embedded.add(rec["sha256"])
        return rec["sha256"] in self.embedded

    def add(self, name, filename, data, message="", created=None):
        """store data as the next revision of name; returns (revision record, created?)"""
        d = self._dir(name)
        ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
        if ext not in MODEL_EXTS:
            raise BadRequest(f"unsupported file type .{ext}: one of {sorted(MODEL_EXTS)}")
        if not data:
            raise BadRequest("empty file")
        if ext == "zip":
            check_bundle(data)
        sha = hashlib.sha256(data).hexdigest()
        with self.lock:
            revs = self.revisions(name) or []
            if revs and revs[-1]["sha256"] == sha:
                return dict(revs[-1], unchanged=True), False
            os.makedirs(d, exist_ok=True)
            rev = len(revs) + 1
            rec = {"rev": rev, "filename": os.path.basename(filename), "ext": ext, "message": message,
                   "created": created or time.time(), "size": len(data), "sha256": sha}
            _atomic_write(os.path.join(d, f"{rev}.{ext}"), data)
            _atomic_write(os.path.join(d, "revisions.json"), json.dumps(revs + [rec], indent=1).encode())
            return rec, True

    def path(self, name, rev):
        revs = self.revisions(name) or []
        if rev == "latest" and revs:
            r = revs[-1]
        else:
            try:
                r = revs[int(rev) - 1] if int(rev) >= 1 else None
            except (ValueError, IndexError):
                r = None
        if not r:
            return None, None
        return os.path.join(self._dir(name), f"{r['rev']}.{r['ext']}"), r

    def record(self, name, rev):
        """the revision record for an exact revision number (an int or its digits), else None"""
        if isinstance(rev, str):
            if not rev.isdigit():
                return None
            rev = int(rev)
        revs = self.revisions(name) or []
        return revs[rev - 1] if 1 <= rev <= len(revs) else None

    # -- thumbnails ------------------------------------------------------------
    def _thumb_file(self, name, rev):
        return os.path.join(self._dir(name), f"{int(rev)}.thumb.png")

    def thumbnail(self, name, rev):
        """(png bytes, "rendered" | "embedded") or (None, None)"""
        rec = self.record(name, rev)
        if not rec:
            return None, None
        p = self._thumb_file(name, rec["rev"])
        if os.path.isfile(p):
            with open(p, "rb") as f:
                return f.read(), "rendered"
        if rec["ext"] == "fcstd":
            png = fcstd_thumbnail(os.path.join(self._dir(name), f"{rec['rev']}.{rec['ext']}"))
            if png:
                return png, "embedded"
        return None, None

    def set_thumbnail(self, name, rev, data):
        rec = self.record(name, rev)
        if not rec:
            return None
        if not data or not data.startswith(PNG_MAGIC):
            raise BadRequest("thumbnail must be a PNG")
        if len(data) > MAX_THUMB:
            raise BadRequest(f"thumbnail too large (max {MAX_THUMB} bytes)")
        _atomic_write(self._thumb_file(name, rec["rev"]), data)
        return rec

    # -- solids made from STL revisions (#44) -------------------------------------
    def _solid_dir(self, name, rev):
        return os.path.join(self._dir(name), f"{int(rev)}.solid")

    def solid(self, name, rev):
        """the stored conversion of a revision: its report (ok, reason, files, ...), or None"""
        rec = self.record(name, rev)
        if not rec:
            return None
        p = os.path.join(self._solid_dir(name, rec["rev"]), "report.json")
        if not os.path.isfile(p):
            return None
        with open(p) as f:
            return json.load(f)

    def solid_file(self, name, rev, fn):
        rep = self.solid(name, rev)
        if not rep or not rep.get("ok") or fn not in (rep.get("files") or []):
            return None
        return os.path.join(self._solid_dir(name, rev), fn)

    def set_solid(self, name, rev, report, files):
        """keep a conversion: report.json + {filename: bytes}, built in a temp directory and renamed into place,
        so a reader never sees half of one. Only a refusal is ever replaced (the caller checks)."""
        d = self._solid_dir(name, rev)
        tmp = tempfile.mkdtemp(prefix=".solid-", dir=self._dir(name))
        try:
            for fn, data in files.items():
                with open(os.path.join(tmp, fn), "wb") as f:
                    f.write(data)
            with open(os.path.join(tmp, "report.json"), "w") as f:
                json.dump(report, f, indent=1)
            if os.path.isdir(d):
                shutil.rmtree(d)
            os.rename(tmp, d)
        except BaseException:
            shutil.rmtree(tmp, ignore_errors=True)
            raise

    # -- print files: a 3MF beside a FreeCAD revision -----------------------------
    def _print_dir(self, name, rev):
        return os.path.join(self._dir(name), f"{int(rev)}.print")

    def print_info(self, name, rev):
        """what the API shows of a revision's print files, or None. The receipts stay on the server: they hold the owner's notes"""
        try:
            with open(os.path.join(self._print_dir(name, rev), "print.json")) as f:
                return json.load(f)
        except (FileNotFoundError, NotADirectoryError):
            return None

    def projects(self, name, rec):
        """the FreeCAD projects in a revision, [(file name, sha256)], its own first: one, or a linked assembly's. [] when it's something else"""
        if rec["ext"] == "fcstd":
            return [(rec["filename"], rec["sha256"])]
        if rec["ext"] != "zip":
            return []
        with zipfile.ZipFile(os.path.join(self._dir(name), f"{rec['rev']}.zip")) as z:
            man = json.loads(z.read(BUNDLE_MANIFEST)) if BUNDLE_MANIFEST in z.namelist() else {}
            if "assembly" not in man:
                return []
            out = []
            for n in sorted((n for n in z.namelist() if n.lower().endswith(".fcstd")), key=lambda n: n != man["assembly"]):
                with z.open(n) as f:
                    out.append((n.rsplit("/", 1)[-1], hashlib.file_digest(f, "sha256").hexdigest()))
            return out

    def set_print(self, name, rec, tmf, data, receipts, plate=None, assembly=False):
        """keep a 3MF for a revision; raises Conflict when it isn't this revision's, or a part needs a fix"""
        own = self.projects(name, rec)
        if not own:
            raise BadRequest(f"print files go with a FreeCAD project or a linked assembly (this revision is .{rec['ext']})")
        if plate and plate["project_sha256"] != own[0][1]:
            raise Conflict(f"this plate was made from another version of the assembly than r{rec['rev']}: save the assembly, click Make a Plate again, then push")
        others = [r for r in receipts if r.get("project_sha256") not in {s for _, s in own}]
        names = [r["project"].replace("\\", "/").rsplit("/", 1)[-1][:120] if isinstance(r.get("project"), str) else "" for r in others]
        inside = {safe_filename(n).lower() for n, _ in own}
        if old := [n for n in names if not n or safe_filename(n).lower() in inside]:
            what = f"{old[0]} than the one in" if old[0] and len(own) > 1 else "the project than"
            raise Conflict(f"this 3MF was made from another version of {what} r{rec['rev']}: save the project, export it again, then push both")
        made_from = sorted(set(names))
        if made_from and not assembly and not plate:
            raise Conflict(f"this 3MF was made from {', '.join(made_from)}, not from {rec['filename']}", made_from=made_from)
        bad = [str(r.get("part")) for r in receipts if r.get("result") != "OK"]
        if bad:
            raise Conflict(f"the export says that these parts need a fix: {', '.join(bad)}")
        fn = f"{os.path.splitext(safe_filename(tmf))[0] or 'part'}-r{rec['rev']}.3mf"
        heights = {(r.get("profile") or {}).get("layer_height") for r in receipts}
        supports = any((r.get("note") or {}).get("support") == "slicer" and any(f.get("rule") == "air" for f in r.get("warns") or []) for r in receipts)
        info = {"name": fn, "url": f"/api/models/{urllib.parse.quote(name, safe='')}/{rec['rev']}/print/{fn}", "size": len(data),
                "parts": plate["parts"] if plate else [str(r.get("part")) for r in receipts], "layer_height": heights.pop() if len(heights) == 1 else None, "supports": supports}
        if made_from:
            info["made_from"] = made_from
        d = self._print_dir(name, rec["rev"])
        with self.lock:
            tmp = tempfile.mkdtemp(prefix=".print-", dir=self._dir(name))
            try:
                for n, b in (("print.3mf", data), ("receipts.json", json.dumps(receipts, indent=1).encode()), ("print.json", json.dumps(info, indent=1).encode())):
                    with open(os.path.join(tmp, n), "wb") as f:
                        f.write(b)
                os.chmod(tmp, 0o755)  # mkdtemp makes it private, and the public server may be another user
                if os.path.isdir(d):
                    shutil.rmtree(d)
                os.rename(tmp, d)
            except BaseException:
                shutil.rmtree(tmp, ignore_errors=True)
                raise
        return info

    # -- per-name metadata -------------------------------------------------------
    def meta(self, name):
        try:
            with open(os.path.join(self._dir(name), "meta.json")) as f:
                return json.load(f)
        except (FileNotFoundError, NotADirectoryError):
            return {}

    def set_meta(self, name, patch):
        """apply a patch: only the keys it names change, and null clears a key"""
        if not isinstance(patch, dict):
            raise BadRequest("meta must be a JSON object")
        unknown = set(patch) - {"orientation", "public"}
        if unknown:
            raise BadRequest(f"unknown meta keys {sorted(unknown)}")
        q = patch.get("orientation")
        if q is not None and not valid_orientation(q):
            raise BadRequest("orientation must be a unit quaternion [x, y, z, w]")
        pub = patch.get("public")
        if pub is not None:
            n = len(self.revisions(name) or [])
            if not (isinstance(pub, list) and all(type(r) is int and 1 <= r <= n for r in pub)):
                raise BadRequest(f"public must be a list of revision numbers (1..{n})")
        with self.lock:
            m = self.meta(name)
            old = m.get("orientation")
            if "orientation" in patch:
                if q is None or abs(abs(q[3]) - 1) < 1e-9:
                    m.pop("orientation", None)
                else:
                    m["orientation"] = q
            if "public" in patch:
                if pub:
                    m["public"] = sorted(set(pub))
                else:
                    m.pop("public", None)
            if m.get("orientation") != old:
                # every rendered thumbnail shows the old orientation now
                for r in self.revisions(name) or []:
                    p = self._thumb_file(name, r["rev"])
                    if os.path.exists(p):
                        os.remove(p)
            _atomic_write(os.path.join(self._dir(name), "meta.json"), json.dumps(m, indent=1).encode())
            return m

    # -- deleting ------------------------------------------------------------------
    # A deleted model is its directory moved, whole, to trash/<ms since 1970>-<name>.
    def _trash_name(self, tid):
        """the model name in a trash id, or None if it is not one"""
        m = re.fullmatch(r"\d{13}-(.+)", tid or "")
        return m.group(1) if m and NAME_RE.fullmatch(m.group(1)) and ".." not in m.group(1) else None

    def delete(self, name):
        """move a model to the trash; its trash id, or None if there is no such model"""
        d = self._dir(name)
        with self.lock:
            if not self.revisions(name):
                return None
            os.makedirs(self.trash, exist_ok=True)
            ms = int(time.time() * 1000)
            while os.path.exists(os.path.join(self.trash, f"{ms}-{name}")):
                ms += 1
            os.rename(d, os.path.join(self.trash, f"{ms}-{name}"))
            return f"{ms}-{name}"

    def trashed(self):
        out = []
        for tid in os.listdir(self.trash) if os.path.isdir(self.trash) else []:
            name = self._trash_name(tid)
            if not name:
                continue
            try:
                with open(os.path.join(self.trash, tid, "revisions.json")) as f:
                    revs = json.load(f)
                out.append({"id": tid, "name": name, "deleted": int(tid[:13]) / 1000, "revisions": len(revs), "latest": revs[-1]})
            except (OSError, ValueError, IndexError):
                continue
        return sorted(out, key=lambda t: t["id"], reverse=True)

    def restore(self, tid):
        """move a model back: its name, None if it is not in the trash, False if the name is taken"""
        name = self._trash_name(tid)
        src = os.path.join(self.trash, tid) if name else None
        with self.lock:
            if not src or not os.path.isdir(src):
                return None
            if os.path.exists(self._dir(name)):
                return False
            os.rename(src, self._dir(name))
            return name

    def purge_trash(self, days, now=None):
        """remove for good what was deleted more than this many days ago (0: nothing); returns the ids.
        The age is the time in the id, so copying or touching the files doesn't change it. Anything in
        trash/ that the app did not put there is left alone."""
        if not days or not os.path.isdir(self.trash):
            return []
        limit = ((now or time.time()) - days * 86400) * 1000
        for d in os.listdir(self.trash):  # what a stopped server left half removed
            if d.startswith("purge-") and self._trash_name(d[6:]):
                shutil.rmtree(os.path.join(self.trash, d))
        gone = []
        for tid in sorted(os.listdir(self.trash)):
            if not self._trash_name(tid) or int(tid[:13]) >= limit:
                continue
            doomed = os.path.join(self.trash, f"purge-{tid}")
            with self.lock:  # renamed first: from here it can't be restored, so never half of one is
                try:
                    os.rename(os.path.join(self.trash, tid), doomed)
                except FileNotFoundError:  # restored just now
                    continue
            shutil.rmtree(doomed)
            gone.append(tid)
        return gone

    # -- exports for the slicer ---------------------------------------------
    def add_export(self, filename, data):
        fn = safe_filename(filename)
        if fn.rsplit(".", 1)[-1] not in EXPORT_EXTS:
            raise BadRequest(f"export must be one of {sorted(EXPORT_EXTS)}")
        if not data:
            raise BadRequest("empty export")
        self.expire_exports()
        token = secrets.token_urlsafe(12)
        os.makedirs(os.path.join(self.exports, token))
        _atomic_write(os.path.join(self.exports, token, fn), data)
        return f"/export/{token}/{fn}"

    def export_path(self, token, fn):
        if not re.fullmatch(r"[A-Za-z0-9_-]{8,64}", token) or fn != safe_filename(fn):
            return None
        p = os.path.join(self.exports, token, fn)
        return p if os.path.isfile(p) else None

    def expire_exports(self, now=None):
        now = now or time.time()
        for t in os.listdir(self.exports):
            p = os.path.join(self.exports, t)
            if now - os.path.getmtime(p) > EXPORT_TTL:
                shutil.rmtree(p, ignore_errors=True)


def public_url_from(env):
    """FC_VIEWER_PUBLIC_URL without its trailing slash, None when unset; exits on a malformed one"""
    url = (env.get("FC_VIEWER_PUBLIC_URL") or "").strip()
    if not url:
        return None
    u = urllib.parse.urlsplit(url)
    if u.scheme not in ("http", "https") or not u.netloc or u.query or u.fragment or u.path.strip("/"):
        raise SystemExit(f"FC_VIEWER_PUBLIC_URL must be http(s)://host[:port], got {url!r}")
    return url.rstrip("/")


def converter_url_from(env):
    """FC_VIEWER_CONVERTER_URL (the fc-convert service) without its trailing slash, None when unset"""
    url = (env.get("FC_VIEWER_CONVERTER_URL") or "").strip()
    if not url:
        return None
    if not re.match(r"^https?://[^/\s]+(/[^\s]*)?$", url):
        raise SystemExit(f"FC_VIEWER_CONVERTER_URL must be http(s)://host[:port], got {url!r}")
    return url.rstrip("/")


class ConverterError(Exception):
    """fc-convert could not be reached, or answered something that is not a conversion"""


def convert_stl(url, data, stem, repair, scale, timeout=CONVERT_TIMEOUT):
    """POST an STL to fc-convert; -> (status, report, {filename: bytes}). 200 brings the files; 422 (refused), 503
    (busy) and the rest bring only a report. Raises ConverterError when there is no usable answer."""
    q = {"name": stem, "repair": repair}
    if scale:
        q["scale"] = scale
    req = urllib.request.Request(f"{url}/convert?{urllib.parse.urlencode(q)}", data=data, method="POST",
                                 headers={"Content-Type": "application/octet-stream"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            status, body = r.status, r.read()
    except urllib.error.HTTPError as e:
        with e:
            status, body = e.code, e.read()
    except (OSError, ValueError) as e:  # refused, unreachable, timed out
        raise ConverterError(f"the converter did not answer ({e})")
    if status != 200:
        try:
            report = json.loads(body)
        except ValueError:
            raise ConverterError(f"the converter answered {status}")
        return status, report if isinstance(report, dict) else {}, {}
    files, report = {}, None
    try:
        with zipfile.ZipFile(io.BytesIO(body)) as z:
            for info in z.infolist():
                if info.filename == "report.json":
                    report = json.loads(z.read(info))
                elif SOLID_FILE.match(info.filename) and info.file_size <= MAX_SOLID:
                    files[info.filename] = z.read(info)
                else:
                    raise ConverterError(f"unexpected file in the converter's answer: {info.filename!r}")
    except (zipfile.BadZipFile, ValueError) as e:
        raise ConverterError(f"the converter's answer is not a zip ({e})")
    if not isinstance(report, dict) or not report.get("ok") or sorted(report.get("files") or []) != sorted(files):
        raise ConverterError("the converter's files and report disagree")
    return 200, report, files


def trash_days_from(env):
    """FC_VIEWER_TRASH_DAYS: whole days, 0 to keep deleted models for ever; exits on anything else"""
    v = (env.get("FC_VIEWER_TRASH_DAYS") or str(TRASH_DAYS)).strip()
    if not re.fullmatch(r"[0-9]{1,5}", v):
        raise SystemExit(f"FC_VIEWER_TRASH_DAYS must be a whole number of days (0: keep for ever), got {v!r}")
    return int(v)


def keep_purging(store, days):
    while True:
        try:
            for tid in store.purge_trash(days):
                print(f"trash: removed {tid}, deleted more than {days} days ago", flush=True)
        except Exception as e:  # a disk error: say so and try again next time
            print(f"trash: could not remove old models: {e}", flush=True)
        time.sleep(TRASH_CHECK)


def mode_from(env):
    """FC_VIEWER_MODE: "private" (the default, the LAN server) or "public"; exits on anything else"""
    mode = (env.get("FC_VIEWER_MODE") or "private").strip().lower()
    if mode not in ("private", "public"):
        raise SystemExit(f"FC_VIEWER_MODE must be private or public, got {mode!r}")
    return mode


def valid_orientation(q):
    return (isinstance(q, list) and len(q) == 4
            and all(isinstance(c, (int, float)) and not isinstance(c, bool) and c == c and abs(c) != float("inf") for c in q)
            and abs(sum(c * c for c in q) ** 0.5 - 1) < 1e-6)


def fcstd_thumbnail(path):
    """the PNG FreeCAD saves inside an .FCStd (thumbnails/Thumbnail.png), or None"""
    try:
        with zipfile.ZipFile(path) as z:
            info = z.getinfo("thumbnails/Thumbnail.png")
            if info.file_size > 4 * MAX_THUMB:
                return None
            data = z.read(info)
    except (KeyError, OSError, zipfile.BadZipFile):
        return None
    return data if data.startswith(PNG_MAGIC) else None


def _atomic_write(path, data):
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".tmp-")
    with os.fdopen(fd, "wb") as f:
        f.write(data)
    os.chmod(tmp, 0o644)
    os.replace(tmp, path)


def parse_upload(headers, body, query):
    """(filename, data, message) from a raw body + query, or a multipart/form-data body"""
    ctype = headers.get("Content-Type", "")
    if ctype.startswith("multipart/form-data"):
        msg = email.parser.BytesParser(policy=email.policy.HTTP).parsebytes(
            b"Content-Type: " + ctype.encode() + b"\r\n\r\n" + body)
        fields, filename, data = {}, None, None
        for part in msg.iter_parts():
            n = part.get_param("name", header="content-disposition")
            payload = part.get_payload(decode=True) or b""
            if n == "file":
                filename, data = part.get_filename(), payload
            else:
                fields[n] = payload.decode("utf-8", "replace")
        filename = fields.get("filename") or filename or query.get("filename", "")
        return filename, data, fields.get("message", query.get("message", ""))
    return query.get("filename", ""), body, query.get("message", "")


class Themes:
    """VS Code themes imported from an extension, cached as plain JSON in <data>/themes/<id>.json"""
    ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,150}$")
    EXT_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,99}\.[A-Za-z0-9][A-Za-z0-9_-]{0,99}$")
    KEY_RE = re.compile(r"^[A-Za-z0-9._-]{1,100}$")
    COLOR_RE = re.compile(r"^#(?:[0-9A-Fa-f]{3,4}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$")

    def __init__(self, data_dir, read_only=False):
        self.dir = os.path.join(data_dir, "themes")
        if not read_only:
            os.makedirs(self.dir, exist_ok=True)

    def _path(self, tid):
        return os.path.join(self.dir, tid + ".json") if self.ID_RE.match(tid or "") else None

    def add(self, body):
        """save a theme the browser read from an extension; only the known fields and hex colours are kept"""
        if not isinstance(body, dict):
            raise BadRequest("give a theme object")
        ext, ty = body.get("extension"), body.get("type")
        if not isinstance(ext, str) or not self.EXT_RE.fullmatch(ext):
            raise BadRequest('"extension" must be publisher.extension')
        for k in ("label", "name"):
            if not isinstance(body.get(k), str) or not body[k].strip():
                raise BadRequest(f'"{k}" must be text')
        if ty not in ("light", "dark"):
            raise BadRequest('"type" must be light or dark')
        colors = body.get("colors")
        colors = {k: v.strip() for k, v in colors.items() if self.KEY_RE.fullmatch(k) and isinstance(v, str)
                  and self.COLOR_RE.fullmatch(v.strip())} if isinstance(colors, dict) else {}
        if not colors:
            raise BadRequest("the theme has no colours")
        label = body["label"][:200]
        tid = re.sub(r"[^a-z0-9]+", "-", f"{ext}-{label}".lower()).strip("-")[:150]
        rec = {"id": tid, "name": body["name"][:200], "type": ty, "colors": colors,
               "source": {"extension": ext, "label": label, "uiTheme": str(body.get("uiTheme") or "")[:20],
                          "url": "https://open-vsx.org/extension/" + ext.replace(".", "/"), "imported": time.time()}}
        _atomic_write(self._path(tid), json.dumps(rec, indent=1).encode())
        return rec

    def list(self):
        out = []
        if not os.path.isdir(self.dir):  # a read-only store the LAN server never imported a theme into
            return out
        for fn in sorted(os.listdir(self.dir)):
            if not fn.endswith(".json") or not self._path(fn[:-5]):
                continue
            try:
                with open(os.path.join(self.dir, fn)) as f:
                    r = json.load(f)
                out.append({"id": r["id"], "name": r["name"], "type": r["type"], "extension": r.get("source", {}).get("extension")})
            except (OSError, ValueError, KeyError):
                continue
        return out

    def get(self, tid):
        p = self._path(tid)
        if not p or not os.path.isfile(p):
            return None
        with open(p) as f:
            return json.load(f)

    def delete(self, tid):
        p = self._path(tid)
        if not p or not os.path.isfile(p):
            return False
        os.remove(p)
        return True


class Handler(BaseHTTPRequestHandler):
    server_version = "fc-viewer/0.1"

    @property
    def store(self):
        return self.server.store

    def log_message(self, fmt, *args):
        if not getattr(self.server, "quiet", False):
            super().log_message(fmt, *args)

    def send_json(self, obj, status=200):
        b = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(b)

    def not_modified(self, etag, cache):
        """answer 304 if the request's If-None-Match holds this ETag"""
        if not etag_matches(self.headers.get("If-None-Match"), etag):
            return False
        self.send_response(304)
        self.send_header("ETag", etag)
        self.send_header("Cache-Control", cache)
        self.end_headers()
        return True

    def send_bytes(self, data, ctype, cache="no-cache", etag=None):
        if etag and self.not_modified(etag, cache):
            return
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", cache)
        if etag:
            self.send_header("ETag", etag)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def send_file(self, path, download_name=None, cache="no-cache", etag=None):
        if etag and self.not_modified(etag, cache):
            return
        ctype = content_type(path)
        size = os.path.getsize(path)
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", cache)
        if etag:
            self.send_header("ETag", etag)
        if download_name:
            q = urllib.parse.quote(download_name)
            self.send_header("Content-Disposition", f"attachment; filename=\"{safe_filename(download_name)}\"; filename*=UTF-8''{q}")
        self.end_headers()
        if self.command != "HEAD":
            with open(path, "rb") as f:
                shutil.copyfileobj(f, self.wfile)

    def error(self, status, msg):
        self.send_json({"error": msg}, status)

    def route(self):
        u = urllib.parse.urlsplit(self.path)
        parts = [urllib.parse.unquote(p) for p in u.path.split("/")[1:]]
        query = dict(urllib.parse.parse_qsl(u.query))
        return u.path, parts, query

    def do_HEAD(self):
        self.do_GET()

    @property
    def public(self):
        return getattr(self.server, "public", False)

    def visible_meta(self, name):
        """a name's meta as this server shows it: the public mode keeps its list of public revisions to itself"""
        m = self.store.meta(name)
        return {k: v for k, v in m.items() if k != "public"} if self.public else m

    @property
    def converter_on(self):
        return bool(getattr(self.server, "converter_url", None)) and not self.public

    def solid_state(self, name, rec):
        if rec["ext"] != "stl" or not self.converter_on:
            return None
        rep = self.store.solid(name, rec["rev"])
        return None if rep is None else ("ok" if rep.get("ok") else "refused")

    def solid_view(self, name, rev, rep):
        """a stored conversion as the API shows it: the report, with a download URL for each file"""
        base = f"/api/models/{urllib.parse.quote(name, safe='')}/{int(rev)}/solid"
        keys = ("ok", "reason", "solids", "faces", "volume_mm3", "size_mm", "options", "log")
        out = {k: rep[k] for k in keys if k in rep}
        out["files"] = [{"name": fn, "url": f"{base}/{urllib.parse.quote(fn)}"} for fn in rep.get("files") or []]
        return out

    def make_solid(self, name, rev, query):
        """POST .../<rev>/solid: convert an STL revision with fc-convert and keep the result (#44)"""
        if not self.converter_on:
            return self.error(404, "no converter: set FC_VIEWER_CONVERTER_URL")
        rec = self.store.record(name, rev)
        if not rec:
            return self.error(404, "no such revision")
        if rec["ext"] != "stl":
            return self.error(400, f"only an STL revision can be made into a solid (this one is .{rec['ext']})")
        repair = query.get("repair", "0")
        if repair not in ("0", "1"):
            raise BadRequest("repair must be 0 or 1")
        scale = query.get("scale") or ""
        if scale:
            try:
                if not 1e-6 < float(scale) < 1e6:
                    raise ValueError
            except ValueError:
                raise BadRequest("scale must be a number such as 1000 (metres) or 25.4 (inches)")
        with self.server.solid_lock:  # one conversion at a time; a second POST for the same revision waits
            done = self.store.solid(name, rec["rev"])
            if done and done.get("ok"):
                return self.send_json(self.solid_view(name, rec["rev"], done), 200)
            p, _ = self.store.path(name, rec["rev"])
            with open(p, "rb") as f:
                data = f.read()
            stem = os.path.splitext(safe_filename(rec["filename"]))[0] or "part"
            try:
                status, report, files = convert_stl(self.server.converter_url, data, stem, repair, scale)
            except ConverterError as e:
                return self.error(502, str(e))
            if status in (200, 422):
                report = dict(report, ok=status == 200, options={"repair": repair == "1", "scale": scale or None})
                self.store.set_solid(name, rec["rev"], report, files)
                return self.send_json(self.solid_view(name, rec["rev"], report), 201 if status == 200 else 422)
            reason = report.get("reason") or report.get("error") or f"the converter answered {status}"
            return self.error(503 if status == 503 else 502, reason)

    def do_GET(self):
        path, parts, _ = self.route()
        pub = self.public
        try:
            if parts == ["api", "config"]:
                return self.send_json({"mode": "public" if pub else "private", "converter": self.converter_on,
                                       **({} if pub else {"version": VERSION})})
            if parts[:2] == ["api", "models"]:
                if len(parts) == 2 or parts[2] == "":
                    return self.send_json({"models": self.store.names(public_only=pub)})
                name = parts[2]
                revs = self.store.revisions(name, public_only=pub)
                if not revs:  # also every name with no public revision, in the public mode
                    return self.error(404, "no such name")
                if len(parts) == 3:
                    shown = self.store.public_revs(name)
                    revs = [dict(r, thumbnail=self.store.thumbnail(name, r["rev"])[1],
                                 **({} if pub else {"public": r["rev"] in shown, "solid": self.solid_state(name, r)}))
                            for r in revs]
                    for r in revs:
                        if r["ext"] in ("fcstd", "zip") and (info := self.store.print_info(name, r["rev"])):
                            r["print"] = info
                    return self.send_json({"name": name, "revisions": revs, "meta": self.visible_meta(name)})
                if len(parts) == 4 and parts[3] == "meta":
                    return self.send_json(self.visible_meta(name))
                rev = parts[3] if len(parts) >= 4 else None
                if pub and rev == "latest":
                    rev = str(revs[-1]["rev"])
                if pub and rev is not None and not self.store.is_public(name, rev):
                    return self.error(404, "no such revision")
                if len(parts) in (5, 6) and parts[4] == "solid":
                    rep = None if pub else self.store.solid(name, rev)
                    if not rep:
                        return self.error(404, "no solid for this revision")
                    if len(parts) == 5:
                        return self.send_json(self.solid_view(name, rev, rep))
                    p = self.store.solid_file(name, rev, parts[5])
                    return self.send_file(p, parts[5]) if p else self.error(404, "no such file")
                if len(parts) == 6 and parts[4] == "print":
                    info = self.store.print_info(name, rev) if rev.isdigit() else None
                    if not info or parts[5] != info["name"]:
                        return self.error(404, "no such file")
                    p = os.path.join(self.store._print_dir(name, rev), "print.3mf")  # a new export can replace it
                    return self.send_file(p, info["name"], cache=f"public, max-age={PUBLIC_MAX_AGE}" if pub else "no-cache", etag=file_etag(p))
                if len(parts) == 5 and parts[4] == "thumbnail":
                    png, _ = self.store.thumbnail(name, rev)
                    return self.send_bytes(png, "image/png") if png else self.error(404, "no thumbnail")
                if len(parts) == 4:
                    p, r = self.store.path(name, rev)
                    if pub:
                        cache = f"public, max-age={PUBLIC_MAX_AGE}"
                    else:
                        cache = "private, max-age=31536000, immutable" if rev != "latest" else "no-cache"
                    return self.send_file(p, r["filename"], cache=cache) if p else self.error(404, "no such revision")
                return self.error(404, "not found")
            if parts == ["api", "themes"]:
                return self.send_json({"themes": self.server.themes.list()})
            if parts[:2] == ["api", "themes"] and len(parts) == 3:
                t = self.server.themes.get(parts[2])
                return self.send_json(t) if t else self.error(404, "no such theme")
            if parts == ["api", "trash"] and not pub:
                return self.send_json({"trash": self.store.trashed(), "days": self.server.trash_days})
            if parts == ["healthz"]:
                os.listdir(self.store.root)
                return self.send_json({"ok": True})
            if parts[0] == "export" and len(parts) == 3 and not pub:
                p = self.store.export_path(parts[1], parts[2])
                return self.send_file(p, parts[2]) if p else self.error(404, "export expired or unknown")
            return self.static(path)
        except BadRequest as e:
            return self.error(400, str(e))

    def static(self, path):
        m = VENDOR_PATH.match(path)
        if m:
            name, version, rel = m.group(1), m.group(2), m.group(3)
            if version is None:  # the unversioned path: still served, for a page from before #28
                return self.serve_under(vendor_dir(name), rel)
            if version != vendor_version(name):
                return self.error(404, "not this version")
            return self.serve_under(vendor_dir(name), rel, cache=IMMUTABLE)
        if path.startswith("/vendor/"):
            return self.error(404, "not found")
        rel = "index.html" if path in ("/", "") else path.lstrip("/")
        p = self.resolve_under(WEB, rel)
        if p is None:
            return self.error(404, "not found")
        if os.path.splitext(p)[1].lower() in APP_TEXT:
            with open(p, encoding="utf-8") as f:
                data = versioned_vendor(f.read()).encode()
            return self.send_bytes(data, content_type(p), etag=etag_of(data))
        return self.send_file(p, etag=file_etag(p))

    @staticmethod
    def resolve_under(base, rel):
        base = os.path.realpath(base)
        p = os.path.realpath(os.path.join(base, urllib.parse.unquote(rel)))
        return p if p.startswith(base + os.sep) and os.path.isfile(p) else None

    def serve_under(self, base, rel, cache="no-cache"):
        p = self.resolve_under(base, rel)
        if p is None:
            return self.error(404, "not found")
        return self.send_file(p, cache=cache, etag=file_etag(p))

    def read_body(self, limit=MAX_UPLOAD):
        n = int(self.headers.get("Content-Length") or 0)
        if n > limit:
            # Read what was sent (within reason) before refusing it: closing on unread data resets the
            # connection, and the sender gets a broken pipe in place of the reason.
            left = min(n, MAX_DRAIN)
            while left and (chunk := self.rfile.read(min(left, 1 << 16))):
                left -= len(chunk)
            self.close_connection = True
            raise BadRequest(f"body too large (max {limit} bytes)")
        return self.rfile.read(n) if n else b""

    def refuse_write(self):
        """the public mode: every write is 405, before the body is read"""
        if not self.public:
            return False
        b = json.dumps({"error": "read-only"}).encode()
        self.send_response(405)
        self.send_header("Allow", "GET, HEAD")
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(b)
        self.close_connection = True
        return True

    def do_PUT(self):
        self.do_POST()

    def do_DELETE(self):
        if self.refuse_write():
            return
        _, parts, _ = self.route()
        if parts[:2] == ["api", "themes"] and len(parts) == 3 and self.server.themes.delete(parts[2]):
            return self.send_json({"deleted": parts[2]})
        if parts[:2] == ["api", "models"] and len(parts) == 3:
            try:
                tid = self.store.delete(parts[2])
            except BadRequest as e:
                return self.error(400, str(e))
            return self.send_json({"id": tid, "name": parts[2]}) if tid else self.error(404, "no such name")
        return self.error(404, "not found")

    def do_POST(self):
        if self.refuse_write():
            return
        _, parts, query = self.route()
        try:
            if parts[:2] == ["api", "models"] and len(parts) == 4 and parts[3] == "meta":
                if not self.store.revisions(parts[2]):
                    return self.error(404, "no such name")
                try:
                    patch = json.loads(self.read_body(MAX_META) or b"null")
                except ValueError:
                    raise BadRequest("meta must be JSON")
                return self.send_json(self.store.set_meta(parts[2], patch))
            if parts[:2] == ["api", "models"] and len(parts) == 5 and parts[4] == "solid":
                return self.make_solid(parts[2], parts[3], query)
            if parts[:2] == ["api", "models"] and len(parts) == 5 and parts[4] == "print":
                rec = self.store.record(parts[2], parts[3])
                body = self.read_body(MAX_PRINT)
                if not rec:
                    return self.error(404, "no such revision")
                try:
                    return self.send_json(self.store.set_print(parts[2], rec, *read_print_files(body), assembly=query.get("assembly") == "1"), 201)
                except Conflict as e:
                    return self.send_json({"error": str(e), **e.more}, 409)
            if parts[:2] == ["api", "models"] and len(parts) == 5 and parts[4] == "thumbnail":
                if not self.store.revisions(parts[2]):
                    return self.error(404, "no such name")
                rec = self.store.set_thumbnail(parts[2], parts[3], self.read_body(MAX_THUMB + 1))
                if not rec:
                    return self.error(404, "no such revision")
                url = f"/api/models/{urllib.parse.quote(parts[2], safe='')}/{rec['rev']}/thumbnail"
                return self.send_json({"thumbnail": url}, 201)
            if parts[:2] == ["api", "models"] and len(parts) == 3:
                filename, data, message = parse_upload(self.headers, self.read_body(), query)
                rec, created = self.store.add(parts[2], filename or "", data, message)
                return self.send_json(rec, 201 if created else 200)
            if parts == ["api", "themes"]:
                try:
                    body = json.loads(self.read_body(MAX_THEME) or b"null")
                except ValueError:
                    raise BadRequest("send JSON")
                return self.send_json(self.server.themes.add(body), 201)
            if parts[:2] == ["api", "trash"] and len(parts) == 4 and parts[3] == "restore":
                name = self.store.restore(parts[2])
                if name is None:
                    return self.error(404, "not in the trash")
                if name is False:
                    return self.error(409, "a model with this name exists now: delete it first")
                return self.send_json({"restored": name})
            if parts == ["api", "exports"]:
                url = self.store.add_export(query.get("filename", "part.stl"), self.read_body())
                base = (getattr(self.server, "public_url", None) or "").rstrip("/")
                if not base:
                    host = self.headers.get("Host") or f"{self.server.server_address[0]}:{self.server.server_address[1]}"
                    base = f"http://{host}"
                return self.send_json({"url": f"{base}{url}", "path": url}, 201)
            return self.error(404, "not found")
        except BadRequest as e:
            return self.error(400, str(e))


def make_server(addr, data_dir, public_url=None, public=False, converter_url=None, trash_days=TRASH_DAYS):
    httpd = ThreadingHTTPServer(addr, Handler)
    httpd.public_url = public_url
    httpd.public = public
    httpd.trash_days = trash_days
    httpd.converter_url = None if public else converter_url  # the public mode never converts (#44)
    httpd.solid_lock = threading.Lock()
    httpd.store = Store(data_dir, read_only=public)
    httpd.themes = Themes(data_dir, read_only=public)
    httpd.quiet = True
    return httpd


def main():
    ap = argparse.ArgumentParser(description="fc-viewer server")
    ap.add_argument("--host", default=os.environ.get("FC_VIEWER_HOST", "127.0.0.1"))
    ap.add_argument("--port", type=int, default=int(os.environ.get("FC_VIEWER_PORT", "8642")))
    ap.add_argument("--data", default=os.environ.get("FC_VIEWER_DATA", os.path.join(ROOT, "data")))
    ap.add_argument("--public-url", default=None,
                    help="the URL browsers and the slicer use, e.g. https://cad.example (env FC_VIEWER_PUBLIC_URL)")
    ap.add_argument("--converter-url", default=None,
                    help="the fc-convert service that makes solids from STL revisions (env FC_VIEWER_CONVERTER_URL)")
    ap.add_argument("--public", action="store_true", default=mode_from(os.environ) == "public",
                    help="read-only: serve only the revisions marked public, refuse every write (env FC_VIEWER_MODE=public)")
    a = ap.parse_args()
    public_url = public_url_from({"FC_VIEWER_PUBLIC_URL": a.public_url} if a.public_url else os.environ)
    converter_url = converter_url_from({"FC_VIEWER_CONVERTER_URL": a.converter_url} if a.converter_url else os.environ)
    trash_days = trash_days_from(os.environ)
    for d in map(vendor_dir, VENDOR):
        if not os.path.isdir(d):
            raise SystemExit(f"missing {d}: run `npm ci --ignore-scripts` first")
    httpd = make_server((a.host, a.port), a.data, public_url, public=a.public, converter_url=converter_url, trash_days=trash_days)
    httpd.quiet = False
    if trash_days and not a.public:
        threading.Thread(target=keep_purging, args=(httpd.store, trash_days), daemon=True).start()
    print(f"fc-viewer: serving http://{'localhost' if a.host in ('127.0.0.1', '0.0.0.0') else a.host}:{a.port}/  (data: {a.data}"
          f"{', public URL: ' + public_url if public_url else ''}{', PUBLIC READ-ONLY MODE' if a.public else ''}"
          f"{', converter: ' + converter_url if converter_url and not a.public else ''})", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
