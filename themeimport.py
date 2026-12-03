"""Import a VS Code colour theme from its extension (.vsix), server side.

The browser can't fetch a .vsix itself (CORS), so the server does, defensively:
  - only https, only these hosts, checked again on every redirect;
  - a timeout, and a download cap enforced while reading (and again after gunzip);
  - the .vsix is read as a zip in memory: extension/package.json and the theme files
    it lists (plus their "include" chain), nothing else, never extracted to disk;
  - member paths must stay inside extension/; each member's real size is capped;
  - JSON(C) is parsed, nothing from the extension runs.

Sources, in order (both checked by hand on 2026-12-03):
  Open VSX     https://open-vsx.org/api/<pub>/<ext>/latest -> files.download
               (open-vsx.org/api/.../file/x.vsix answers 302 -> openvsx.eclipsecontent.org)
  Marketplace  https://marketplace.visualstudio.com/_apis/public/gallery/publishers/<pub>/
               vsextensions/<ext>/latest/vspackage  (200, Content-Encoding: gzip, no redirect seen)
"""
import http.client
import io
import json
import posixpath
import re
import urllib.parse
import zipfile
import zlib

ALLOWED_HOSTS = {"open-vsx.org", "openvsx.eclipsecontent.org", "marketplace.visualstudio.com"}
# VS Code's own gallery CDN; not seen in a redirect while checking, allowed in case the Marketplace uses it
ALLOWED_SUFFIXES = (".gallery.vsassets.io",)
MAX_DOWNLOAD = 30 << 20
MAX_API_JSON = 1 << 20
MAX_MEMBER = 4 << 20
MAX_INCLUDES = 8
MAX_REDIRECTS = 5
TIMEOUT = 20
USER_AGENT = "fc-viewer theme import"
NAME = r"[A-Za-z0-9][A-Za-z0-9_-]{0,99}"


class ThemeImportError(Exception):
    pass


# ---- references ---------------------------------------------------------------------
def parse_ref(s):
    """(publisher, extension, vscodethemes slug or None) from a URL or a bare pub.ext"""
    s = (s or "").strip()
    m = re.fullmatch(rf"({NAME})\.({NAME})", s)
    if m:
        return m.group(1), m.group(2), None
    u = urllib.parse.urlsplit(s)
    if u.scheme != "https":
        raise ThemeImportError("give an https:// URL or publisher.extension")
    host = (u.hostname or "").lower()
    if host in ("vscodethemes.com", "www.vscodethemes.com"):
        m = re.fullmatch(rf"/e/({NAME})\.({NAME})(?:/([a-z0-9-]{{1,200}}))?/?", u.path)
        if m:
            return m.group(1), m.group(2), m.group(3)
    elif host == "marketplace.visualstudio.com" and u.path.rstrip("/") == "/items":
        item = urllib.parse.parse_qs(u.query).get("itemName", [""])[0]
        m = re.fullmatch(rf"({NAME})\.({NAME})", item)
        if m:
            return m.group(1), m.group(2), None
    elif host in ("open-vsx.org", "www.open-vsx.org"):
        m = re.fullmatch(rf"/extension/({NAME})/({NAME})(?:/[A-Za-z0-9._-]*)?/?", u.path)
        if m:
            return m.group(1), m.group(2), None
    raise ThemeImportError("not a vscodethemes.com, Marketplace or Open VSX extension URL")


def slugify(label):
    return re.sub(r"[^a-z0-9]+", "-", (label or "").lower()).strip("-")


# ---- fetching -------------------------------------------------------------------------
def host_allowed(host):
    host = (host or "").lower()
    return host in ALLOWED_HOSTS or any(host.endswith(s) for s in ALLOWED_SUFFIXES)


def default_connect(host):
    return http.client.HTTPSConnection(host, timeout=TIMEOUT)


def _read_capped(resp, limit):
    out = bytearray()
    while True:
        chunk = resp.read(min(65536, limit + 1 - len(out)))
        if not chunk:
            return bytes(out)
        out += chunk
        if len(out) > limit:
            raise ThemeImportError(f"download too large (over {limit} bytes)")


def _gunzip_capped(data, limit):
    d = zlib.decompressobj(16 + zlib.MAX_WBITS)
    out = bytearray()
    buf = data
    while buf:
        out += d.decompress(buf, limit + 1 - len(out))
        if len(out) > limit:
            raise ThemeImportError(f"download too large after gunzip (over {limit} bytes)")
        buf = d.unconsumed_tail
    out += d.flush()
    if len(out) > limit:
        raise ThemeImportError(f"download too large after gunzip (over {limit} bytes)")
    return bytes(out)


def fetch(url, limit, connect=default_connect, accept="*/*"):
    """GET url following redirects only to allowed https hosts; returns (bytes, final url)"""
    for _ in range(MAX_REDIRECTS + 1):
        u = urllib.parse.urlsplit(url)
        if u.scheme != "https":
            raise ThemeImportError(f"refusing a non-https URL: {url}")
        if not host_allowed(u.hostname):
            raise ThemeImportError(f"refusing host {u.hostname!r}: not an extension registry")
        conn = connect(u.hostname)
        try:
            path = u.path + (f"?{u.query}" if u.query else "")
            conn.request("GET", path or "/", headers={"User-Agent": USER_AGENT, "Accept": accept,
                                                      "Accept-Encoding": "gzip", "Host": u.hostname})
            resp = conn.getresponse()
            if resp.status in (301, 302, 303, 307, 308):
                loc = resp.getheader("Location")
                if not loc:
                    raise ThemeImportError("redirect without a Location")
                url = urllib.parse.urljoin(url, loc)
                continue
            if resp.status != 200:
                raise ThemeImportError(f"HTTP {resp.status} from {u.hostname}")
            data = _read_capped(resp, limit)
            if (resp.getheader("Content-Encoding") or "").lower() == "gzip":
                data = _gunzip_capped(data, limit)
            return data, url
        except (OSError, http.client.HTTPException) as e:
            raise ThemeImportError(f"{u.hostname}: {e}") from e
        finally:
            conn.close()
    raise ThemeImportError("too many redirects")


def download_vsix(pub, ext, connect=default_connect):
    """(vsix bytes, the URL it came from): Open VSX first, then the Marketplace"""
    errors = []
    try:
        meta, _ = fetch(f"https://open-vsx.org/api/{pub}/{ext}/latest", MAX_API_JSON, connect, "application/json")
        dl = json.loads(meta).get("files", {}).get("download")
        if not dl:
            raise ThemeImportError("Open VSX: no download link")
        return fetch(dl, MAX_DOWNLOAD, connect)
    except (ThemeImportError, ValueError, AttributeError) as e:
        errors.append(f"Open VSX: {e}")
    try:
        return fetch(f"https://marketplace.visualstudio.com/_apis/public/gallery/publishers/{pub}/vsextensions/{ext}/latest/vspackage",
                     MAX_DOWNLOAD, connect)
    except ThemeImportError as e:
        errors.append(f"Marketplace: {e}")
    raise ThemeImportError(f"could not get {pub}.{ext}: " + "; ".join(errors))


# ---- reading the vsix --------------------------------------------------------------------
def strip_jsonc(src):
    """drop // and /* */ comments and trailing commas outside strings (same as web/lib/theme.js)"""
    out, i, n = [], 0, len(src)
    while i < n:
        c = src[i]
        if c == '"':
            j = i + 1
            while j < n and src[j] != '"':
                j += 2 if src[j] == "\\" else 1
            out.append(src[i:j + 1]); i = j + 1
        elif src.startswith("//", i):
            while i < n and src[i] != "\n":
                i += 1
        elif src.startswith("/*", i):
            e = src.find("*/", i + 2); i = n if e < 0 else e + 2
        else:
            out.append(c); i += 1
    s, res, k = "".join(out), [], 0
    while k < len(s):
        c = s[k]
        if c == '"':
            j = k + 1
            while j < len(s) and s[j] != '"':
                j += 2 if s[j] == "\\" else 1
            res.append(s[k:j + 1]); k = j + 1; continue
        if c == ",":
            j = k + 1
            while j < len(s) and s[j].isspace():
                j += 1
            if j < len(s) and s[j] in "}]":
                k += 1; continue
        res.append(c); k += 1
    return "".join(res)


def _zip(data):
    try:
        return zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as e:
        raise ThemeImportError(f"not a .vsix (zip): {e}") from e


def _member_path(base_dir, rel):
    """a path inside extension/ from a path relative to base_dir, or an error"""
    if not isinstance(rel, str) or not rel or "\\" in rel or "\0" in rel or rel.startswith("/"):
        raise ThemeImportError(f"bad path {rel!r}")
    p = posixpath.normpath(posixpath.join(base_dir, rel))
    if not p.startswith("extension/") or p.startswith("extension/../"):
        raise ThemeImportError(f"path {rel!r} points outside the extension")
    return p


def _read_member(z, name):
    try:
        info = z.getinfo(name)
    except KeyError:
        raise ThemeImportError(f"{name} is not in the .vsix")
    if info.file_size > MAX_MEMBER:
        raise ThemeImportError(f"{name} is too large ({info.file_size} bytes)")
    try:
        with z.open(info) as f:
            data = f.read(MAX_MEMBER + 1)  # the header's size is not trusted
    except (zipfile.BadZipFile, zlib.error, OSError, NotImplementedError) as e:
        raise ThemeImportError(f"{name}: {e}") from e
    if len(data) > MAX_MEMBER:
        raise ThemeImportError(f"{name} is too large")
    return data


def _read_json(z, name):
    try:
        return json.loads(strip_jsonc(_read_member(z, name).decode("utf-8-sig")))
    except (UnicodeDecodeError, ValueError) as e:
        raise ThemeImportError(f"{name}: not JSON ({e})") from e


def list_themes(vsix):
    """[{index, label, uiTheme, path}] from extension/package.json contributes.themes"""
    z = _zip(vsix)
    pkg = _read_json(z, "extension/package.json")
    themes = (pkg.get("contributes") or {}).get("themes") if isinstance(pkg, dict) else None
    if not isinstance(themes, list) or not themes:
        raise ThemeImportError("this extension has no colour themes")
    return [{"index": i, "label": str(t.get("label") or t.get("id") or f"theme {i + 1}"),
             "uiTheme": str(t.get("uiTheme") or ""), "path": t.get("path")}
            for i, t in enumerate(themes) if isinstance(t, dict)]


def load_theme(vsix, index):
    """{name, type, colors, label, uiTheme} with the include chain merged (the including file wins)"""
    themes = list_themes(vsix)
    if not isinstance(index, int) or not 0 <= index < len(themes):
        raise ThemeImportError("no such theme in this extension")
    t = themes[index]
    z = _zip(vsix)
    path = _member_path("extension", t["path"])
    chain, seen = [], set()
    while path:
        if path in seen or len(chain) >= MAX_INCLUDES:
            raise ThemeImportError("theme include chain loops or is too long")
        seen.add(path)
        doc = _read_json(z, path)
        if not isinstance(doc, dict):
            raise ThemeImportError(f"{path}: not a theme object")
        chain.append(doc)
        inc = doc.get("include")
        path = _member_path(posixpath.dirname(path), inc) if inc else None
    colors = {}
    for doc in reversed(chain):
        c = doc.get("colors")
        if isinstance(c, dict):
            colors.update({k: v for k, v in c.items() if isinstance(k, str) and isinstance(v, str) and len(v) <= 64})
    top = chain[0]
    ty = str(top.get("type") or "").lower()
    if ty not in ("light", "dark", "hc-light", "hc-black"):
        ty = {"vs": "light", "vs-dark": "dark", "hc-black": "dark", "hc-light": "light"}.get(t["uiTheme"], "")
    ty = "light" if ty in ("light", "hc-light") else "dark" if ty else ""
    return {"name": str(top.get("name") or t["label"])[:200], "type": ty or "dark", "colors": colors,
            "label": t["label"], "uiTheme": t["uiTheme"]}


def preselect(themes, slug):
    """(index, how) of the theme a vscodethemes.com slug names, else (None, None)"""
    if len(themes) == 1:
        return 0, "only theme"
    if not slug:
        return None, None
    for t in themes:
        if slugify(t["label"]) == slug:
            return t["index"], "label"
    hits = [t for t in themes if slugify(t["label"]).startswith(slug + "-") or slugify(t["label"]).startswith(slug)]
    if len(hits) == 1:
        return hits[0]["index"], "label prefix"
    return None, None
