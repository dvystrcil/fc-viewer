# fc-viewer

fc-viewer is a small self-hosted viewer for CAD files (FreeCAD `.FCStd` and STEP) with a
revision history, meant for one person on a trusted LAN. It does three jobs:

1. **Revisions.** Every push of a name becomes its next revision. You can pick any two
   revisions and compare them side by side (with one shared camera) or overlaid, with
   each part coloured as changed, moved, added, removed or the same.
2. **Assemblies.** It shows the real nested tree of an `.FCStd` with decoded names, a
   show/hide eye, isolate, a section plane and an exploded view. You can select a part
   and **send it to OrcaSlicer** (or download it as STL).
3. **Inspecting.** Six standard views plus iso, a view navigator like OrcaSlicer's, an
   orbit pivot you can put anywhere on the model, a per-document orientation (turn it
   ±90° or lay a face flat), and a Measure tool (distance, edge length,
   diameter/radius). Light and dark themes, or an imported VS Code colour theme. The
   model list shows a thumbnail of each.

All CAD work (unzipping, tessellating, measuring) runs in the browser. The server is a
small Python standard-library program that stores the files and their revisions.

Status: a working prototype. It has no auth and no TLS.

**See it live:** <https://fc-gallery.sirddail.net>. This is what the public-facing site
looks like: the read-only mode below, showing the revisions shared from my own fc-viewer.

![The example assembly: a nested tree on the left, the model in the 3D view](docs/screens/02-assembly.png)

## Requirements

- Python 3 (standard library only)
- Node.js and npm, only to install the pinned front-end packages
- A browser with WebGL and Web Workers

## Running it

```sh
./run.sh                 # then open http://localhost:8642
```

`run.sh` runs `npm ci --ignore-scripts` if `node_modules/` is missing. On the first run
(no `data/store/` yet) it seeds the store with the two example models below. It then starts
`python3 server.py`. Use `./run.sh --host 0.0.0.0` to serve the LAN, `--port N` to change
the port and `--data DIR` to put the store somewhere else.

The store is `data/` (gitignored): `data/store/<name>/<n>.<ext>` plus `revisions.json`.
Push a file with **Push a revision** on the Models page, drop one anywhere on that page, or
seed revisions from files you already have. Each file becomes the next revision, in the order given:

```sh
python3 tools/seed.py demo-assembly examples/demo-assembly-r1.FCStd examples/demo-assembly-r2.FCStd
python3 tools/seed.py my-bracket ~/cad/bracket-v1.step ~/cad/bracket-v2.step
```

### With Docker Compose

```sh
git clone https://github.com/dvystrcil/fc-viewer.git && cd fc-viewer
docker compose up -d             # then open http://<this host>:8642
docker compose up -d --build     # after a git pull
```

[`compose.yaml`](compose.yaml) builds the image from your checkout (no registry involved),
keeps the store in the named volume `fc-viewer-data`, and runs with a read-only root
filesystem. It publishes port 8642 on every interface, so your LAN can reach it. **Don't
forward that port to the internet**: see [Limits](#limits). To keep it to one machine,
change the port line to `"127.0.0.1:8642:8642"`. The settings below go under `environment:`.

### In a container

```sh
docker build -t fc-viewer .
docker run -p 8642:8642 -v fc-viewer-data:/data fc-viewer
```

The image runs as uid 10001, keeps everything it writes in `/data` (mount a volume there),
works with a read-only root filesystem, and answers `GET /healthz`. An empty `/data` is
seeded with the example models on first start (`FC_VIEWER_SEED_EXAMPLES=0` skips that).
Settings are environment variables:

| Variable | Default in the image | |
|---|---|---|
| `FC_VIEWER_HOST` | `0.0.0.0` | address to bind (`server.py` alone defaults to `127.0.0.1`) |
| `FC_VIEWER_PORT` | `8642` | port |
| `FC_VIEWER_DATA` | `/data` | the store, thumbnails, imported themes and slicer exports |
| `FC_VIEWER_PUBLIC_URL` | unset | the URL browsers use, e.g. `https://cad.example` |
| `FC_VIEWER_TRASH_DAYS` | `90` | days until a deleted model is removed for good (`0`: never) |
| `FC_VIEWER_MODE` | `private` | `public`: the read-only public mode (see [Sharing revisions publicly](#sharing-revisions-publicly-read-only-mode)) |
| `FC_VIEWER_CONVERTER_URL` | unset | an [fc-convert](https://github.com/dvystrcil/fc-convert) service, e.g. `http://fc-convert:8645`: turns on [Make solid](#make-solid-stl-to-freecad-and-step) (`--converter-url`) |

Set `FC_VIEWER_PUBLIC_URL` when a reverse proxy sits in front (TLS, another host name or
port). **Send to slicer** builds its download link from it; unset, the link is
`http://<the request's Host header>/export/…`, which is wrong behind a TLS proxy. It is
`--public-url` on the command line.

The server needs no internet access. Importing a theme from a URL is a download by the
browser, from Open VSX.

## Sharing revisions publicly (read-only mode)

The server above is for your LAN only: every write is open. To show chosen revisions to
people outside, run a **second** server on the same store in read-only mode, and put only
that one behind your reverse proxy or tunnel (<https://fc-gallery.sirddail.net> is one, running
exactly this):

```sh
python3 server.py --public --port 8643 --host 0.0.0.0     # or FC_VIEWER_MODE=public
```

1. **Pick what to share, on the LAN server.** Open a revision and click **Share** at the top
   right. It turns into a green **Public** (click it again to make the revision private).
   Shared revisions get a green underline on their `r…` chip, and the model list says
   `public N`. From a script: `PUT /api/models/<name>/meta` with `{"public": [3, 4]}`
   (`null` shares nothing). The list is kept in the name's `meta.json`.

   ![On the LAN server: r2 shared, its button reads Public and its chip is underlined green](docs/screens/15-share-public.png)
2. **What the public server serves:** only names with at least one shared revision, and of
   those only the shared revisions (`latest` is the newest shared one). Comparing works
   between two shared revisions. Anything else answers 404, so it doesn't reveal which other
   names exist. Revision numbers stay the same as on the LAN (r3 and r5, say), so a link
   works on both servers.
3. **What it refuses:** every write (`POST`, `PUT`, `DELETE`) answers `405`: no pushes,
   orientation, thumbnails, themes or slicer exports. The page leaves those controls out.
   Download STL still works: it runs in the browser, from a file the page already has.
   Themes: the public page offers the themes imported on the LAN server, read-only (a
   visitor's pick stays in their own browser). Import them on the LAN server: the public one
   never fetches anything from outside.

   ![The public server: only the shared r2, no orient toolbar, no Send to slicer](docs/screens/16-public-viewer.png)
4. **Caching:** revision files are sent with `Cache-Control: public, max-age=600`. After you
   make a revision private, a cache in front (Cloudflare, say) can keep serving it for up to
   10 minutes. Anything you share can be downloaded and kept: treat Share as publishing.
   The page itself (`/`, `app.js`, `lib/`, `style.css`, the worker) is sent `no-cache` with an
   ETag, so a browser checks it on every visit and gets a cheap `304` when nothing changed: a new
   release shows on the next load. The libraries under `/vendor/` are requested at a path with
   their version in it (`/vendor/occt@0.0.23/occt-import-js.wasm`; the server reads the version
   from `node_modules` and writes it into the page) and are cached for a year, `immutable`, so
   the 7.6 MB wasm is downloaded once per version. A CDN in front must pass the origin's
   `Cache-Control` through: on Cloudflare, set Browser Cache TTL to "Respect Existing Headers"
   (or a cache rule that does) for the gallery's host name, or it rewrites `no-cache` to hours.
5. **Read-only store:** it never writes, so mount the store read-only. It needs an existing
   `store/` folder (start the LAN server once first).

With Docker Compose, add a second service to `compose.yaml` on the same volume:

```yaml
  fc-gallery:
    build: .
    image: fc-viewer:local
    restart: unless-stopped
    depends_on: [fc-viewer]
    ports:
      - "127.0.0.1:8643:8642"   # only your proxy or tunnel connects to it
    volumes:
      - fc-viewer-data:/data:ro
    read_only: true
    environment:
      FC_VIEWER_MODE: public
      FC_VIEWER_SEED_EXAMPLES: "0"
```

Then point your proxy or tunnel at port 8643, never at 8642. The public server (here
`fc-gallery`) has no login: anyone with the address sees every shared revision. To limit it
to people you name, put an access layer in front (Cloudflare Access, an authenticating proxy).

## Example models

`examples/` holds one small made-up assembly in two revisions, as `.FCStd` and as STEP.
The seeded names are `demo-assembly` (the `.FCStd` files) and `demo-assembly-step`.

```
Assembly            App::Part at (10, 5, 0)
  Base plate        80x50x6 plate with two Ø6 holes, Ø10 counterbores
  Pin               Ø4 shank + Ø7 head
  Post              Ø8 x 30 cylinder
  Stop block        12x12x10 box            (r2: moved 28 mm along Y)
  Bracket           App::Part at (40, 25, 36), turned 30° about Z
    Arm             40x10x5 box
    Tip             App::Part at (30, 0, 5)
      Cone
      Knob          sphere                  (r2 only)
```

The nested containers have non-zero placements, so a reader that drops a container's
placement draws Arm, Cone and Knob in the wrong place. Comparing r1 → r2 gives 1 moved,
1 added and 5 the same. They are regenerated with FreeCAD from `tools/make-examples.py`:
run `FreeCAD tools/make-examples.py` from the repo root for coloured parts, or
`freecadcmd tools/make-examples.py` headless (no colours).

## Using it

- **Models** (the home page): one row per name with its latest revision. Click a row to
  open it. You can push a file from the form at the bottom, or drop one on it.
- **Viewer**: the left side holds the tree.
  - Click a row to select it, or click the part in the 3D view.
  - Hover a row to get two buttons: the **eye** hides or shows it, and **◎** isolates
    it. Double-clicking a row also isolates it. While a part is isolated, a banner at
    the top offers **Show all**.
  - **Show all** (the default) shows every part. **As saved** uses the visibility
    stored in the file, so parts that FreeCAD saved hidden stay hidden.
  - **Filter parts** searches by name.
  - **Parts list**, above the tree, when the file has one (see
    [Build guides](#build-guides-parts-list-and-explode-directions)): each entry and how many.
  - The two toolbars at the bottom:
    - lower: **Fit**, the views (**front back left right top bottom iso**), **Pivot**,
      **Measure** and **edges**;
    - upper: **section** (off/X/Y/Z, a slider, and ⇄ to flip; the cut faces turn amber),
      **explode** (a slider; the explosion is hierarchical, by tree level, and a part can say which way it
      moves: see [Build guides](#build-guides-parts-list-and-explode-directions)) and
      **orient** (see below).
  - The card for the selected item offers Isolate, Hide, Zoom, **Send to slicer** and
    **Download STL**.
- **Revisions**: the `r1 r2 …` chips are at the top right. **Compare** opens
  `rN-1 → rN` side by side. In compare mode you pick A and B from the selects and switch
  between **Side by side** and **Overlay**.
  - In overlay, A is drawn as a grey ghost and its removed parts are drawn red.
  - Each status has a mark as well as a colour: `~` changed, `→` moved, `+` added, `−` removed, `=` same.
  - The legend counts each status. Click one to fade every other part; click it again to
    bring them back. **ghost unchanged** fades the parts that did not change.
  - The tree shows B's parts with their status mark, then a list headed "Removed since rA".
  - Hide, isolate and select act on both sides at once.

![Compare r1 → r2 as an overlay: the Stop block moved, the Knob was added](docs/screens/07-compare-overlay.png)

URLs can be bookmarked: `#/m/<name>/2`, `#/m/<name>/1..2?side`, `#/m/<name>/1..2?overlay`.

### Build guides: parts list and explode directions

A FreeCAD file can tell the viewer what to list and how to come apart, so someone building
the thing from the gallery sees what to buy or print and the order it goes together. Both
are ordinary FreeCAD properties, added in the property editor (right-click → Add property)
or from a script:

| Property | Type | On | What the viewer does |
| --- | --- | --- | --- |
| `BOM` | `App::PropertyString` | a part, or a group bought as one | lists it under **Parts list**, counted with every other part whose `BOM` is the same text; a group with a `BOM` counts once and its insides aren't listed |
| `License`, `LicenseURL` | `App::PropertyString` | a part or a group under other terms | listed under "Under their own terms" and shown on its card (see [Licence](#licence)) |
| `ExplodeDirection` | `App::PropertyVector` | a part or a group | the explode moves it along this vector (the document's axes; the length is the move in mm at the full slider) instead of away from its parent's centre; `0,0,0` keeps it where it is |

- Fasteners-workbench parts list themselves without a `BOM`, as their own label and
  standard, e.g. `M3x12-Screw ISO7380-1`.
- Parts with neither (a desk or a keyboard drawn for context) are left out of the list.
- Without `ExplodeDirection` the explode is radial, as before. A screw needs one: radially
  it flies off sideways from its group's centre instead of backing out of its hole.
- Inside a group with an `ExplodeDirection`, its members still move radially from its centre unless they have their own.

Example: `dvystrcil/cyd-media-remote` `cad/kbmount_fc.py` (`annotate_build()`) writes both
for a keyboard-edge display mount.

### Licence

A FreeCAD document has its own `License` and `LicenseURL` (File → Project information;
FreeCAD fills in **All rights reserved** for a new document). The viewer shows them:

- **In the bar**, next to the revision: the model's licence, linked to its text.
- **On a part's card**: the licence that part is under (its own, an enclosing group's, or the
  model's), so someone who downloads its STL from the gallery sees the terms.
- **Under the parts list**, "Under their own terms": the parts whose `License` (an
  `App::PropertyString` on the object, with an optional `LicenseURL`) differs from the
  model's, such as a vendor's board model inside your assembly.

An SPDX id (`CC-BY-NC-4.0`, `CC-BY-4.0`, `CC-BY-SA-4.0`, `GPL-3.0-or-later`, `MIT`, ...) is
shown by name and links to its text when the file gives no URL; any other text is shown as
written. In a bundle, each file's licence goes on that file's parts.

The document's `Comment` (File → Project information) is shown beside the licence: one line
in the bar, the whole text on a click. That is where a remix credits the models it is based
on, as BY and BY-SA licences ask; https://github.com/dvystrcil/3d-models writes it there.

### Mouse and keys

| Input | Does |
|---|---|
| left drag | orbit (turntable about Z, stops at straight up/down) |
| right drag, middle drag, shift + left drag | pan |
| wheel | zoom toward the point under the cursor (it stops short of the surface) |
| Alt + click | set the orbit pivot there |
| `0` `1` `2` `3` `4` `5` `6` | iso, front, top, right, back, bottom, left (FreeCAD's numbers) |
| `F` | fit |
| `M` | Measure on/off |
| `P` | pick a pivot |
| `Esc` | clear measurements, then leave the tool |

The camera controls are this project's own (`web/lib/controls.js`), not three.js
`OrbitControls`: middle, right and shift+left all pan, as in FreeCAD or Fusion, and
orbiting about a picked pivot does not make the view jump.

### Navigator

The cube in the bottom-left corner follows the camera. Click a face for that view, an
edge band or a corner for the view between (26 directions), or drag it to orbit. It
follows the design of OrcaSlicer 2.5.3's "3D Navigator" (`GLCanvas3D::_render_3d_navigator()`,
which uses ImGuizmo's `ViewManipulate`): a plain labelled grey cube, each face cut 3×3,
with red, green and blue X/Y/Z lines from one corner. It is drawn on a 2D canvas
(`web/lib/navcube.js`). No code was copied from OrcaSlicer or ImGuizmo.

### Pivot

**Pivot** (or `P`), then click the model, or Alt+click at any time: the orbit pivot moves
to that point, a small blue ring marks it, and the camera does not move. Orbiting then
turns about that point, and it stays still on screen. **Reset pivot** goes back to
orbiting about the centre of the visible model, again without moving the camera. **Fit**
also resets it.

### Orientation

**orient X+ X− Y+ Y− Z+ Z−** turn the whole model 90° about that world axis. **Lay flat**,
then a click on a flat face, turns the model so that face points down (−Z), like Orca's
"lay on face". **Reset** returns to the file's orientation. The orientation is per
document (per name, every revision). It is saved on the server in
`data/store/<name>/meta.json` and never written into the source file. It applies to
everything: both sides of a compare, section planes, explode, measurement, fit, the views,
thumbnails, and **Send to slicer**, so the face you laid flat is the one on the bed.

### Measure

**Measure** (or `M`) opens a panel with two modes:
- **Edge / Ø**: click an edge for its length. A circular edge (or arc) gives **Ø and R**,
  plus its circumference. Clicking a face instead gives the **Ø and R** of a cylindrical
  face (with its length along the axis), or the area of a flat face.
- **Distance**: click two points. A click within 10 px of a B-rep vertex, or of the
  centre of a circular edge on the clicked face, snaps to it, so hole-to-hole distances
  work. It also gives ΔX/ΔY/ΔZ.

Results are in mm with 2 decimals. They show as numbered labels in the view and as a list
in the panel. `×` removes one result, and `Esc` clears them all.

![Measure: a hole's Ø6 and its counterbore's Ø10 in the example base plate](docs/screens/14-measure-hole-diameter.png)

How it works: occt-import-js returns **no B-rep edges**, only `brep_faces` (the triangle
range of each B-rep face). `web/lib/measure.js` welds the per-face vertices, finds the
triangle sides that separate two B-rep faces, and chains them into polylines: these are
the B-rep edges, and their ends are the vertices. OCCT samples curves exactly, so a circle
fitted to an edge's points (a plane fit, then an algebraic circle fit) gives the true
diameter. A cylinder is found by the direction every vertex normal is perpendicular to.
Checked against FreeCAD `PartDesign::Hole` features and Fasteners screws, the measured
diameters matched the values in the file.

### Themes

The menu at the top right offers **Auto** (follows the system's light/dark setting),
**Light** and **Dark**. ☾/☀ flips between light and dark. The choice is kept in
`localStorage`. Every UI colour is a CSS variable (`web/style.css` `:root`,
`web/lib/theme.js`).

![Dark theme, with a part selected](docs/screens/09-dark-mode.png)

**Import VS Code theme…** reads a VS Code colour theme file (`.json`, JSONC allowed).
Its `colors` map onto the variables:

| VS Code key | Used for |
|---|---|
| `sideBar.background` (else `editor.background`) | panels, top bar |
| `editor.background` | cards, toolbars; the 3D background is a lighter, greyer shade of it in a dark theme |
| `editor.foreground` (`descriptionForeground`) | text (secondary text) |
| `sideBarSectionHeader.background` | section headers |
| `list.hoverBackground` / `list.activeSelectionBackground` (`…Foreground`) | tree hover / selection |
| `focusBorder` | focus rings |
| `button.background`, else `focusBorder`, else `textLink.foreground`: the first with at least 3:1 contrast | the accent: primary buttons, sliders |
| `button.foreground` / `button.hoverBackground`, if the accent is `button.background`; else derived from the accent | text on the accent / its hover |
| `textLink.foreground` with at least 3:1 contrast, else the accent | licence links |
| `input.background` | inputs and selects |
| `panel.border` | rules |

The accent and link rules are [theme-guide's roles](https://github.com/dvystrcil/theme-guide/blob/main/docs/roles.md);
contrast is measured against `editor.background`. Translucent colours (`#rrggbbaa`) are
flattened over the panel colour (accent and link: over `editor.background`). Any missing key
falls back to the built-in Light or Dark, chosen by the theme's `type`. The file import
fetches nothing. Try `test/fixtures/harbour-night.color-theme.jsonc`.

**Import theme from URL…** takes a link to a theme and fetches it for you. Accepted:

- a [vscodethemes.com](https://vscodethemes.com) link: `https://vscodethemes.com/e/<publisher>.<extension>/<theme-slug>`
- a Marketplace link: `https://marketplace.visualstudio.com/items?itemName=<publisher>.<extension>`
- an Open VSX link: `https://open-vsx.org/extension/<publisher>/<extension>`
- or just `<publisher>.<extension>`

Whichever form you use, the extension must be on [Open VSX](https://open-vsx.org). One that is
only on the Marketplace is refused with a message; import its theme `.json` file instead.

Your **browser** downloads the extension (`web/lib/vsix.js`) and sends the server only the
chosen theme's name, type and colours. Safeguards:

- **Fetch:** https only, to `open-vsx.org` and `openvsx.eclipsecontent.org`, checked before
  each request and again where its redirects end. A 60 s limit per request, and 30 MB at
  most, counted while reading. Closing the dialog stops the download.
- **Unpack:** the `.vsix` is read as a zip in memory. Only `extension/package.json`, the
  files `contributes.themes` lists and their `include` chain are read (8 files deep at most,
  no loops). Paths that leave `extension/` are refused. Each member is capped at 4 MB,
  whatever its zip header claims.
- **Parse:** the JSON is parsed and nothing else. No code from the extension runs.
- **Save:** the server keeps only the known fields, and only colours that are hex values.

If the extension has several themes, the dialog lists them and you pick one. The chosen
theme is stored as plain JSON in `data/themes/<id>.json`, appears in the menu under
**Imported from URL**, and works offline.

### Thumbnails

Opening a revision renders a 256 px iso PNG of it after it loads, in the current
orientation, and posts it to the server (`data/store/<name>/<rev>.thumb.png`). Until then
the model list uses the `thumbnails/Thumbnail.png` that FreeCAD saves inside most `.FCStd`
files. A STEP file has no thumbnail until it is opened once.

### Finding and deleting models

The Models page shows 15 models at a time, the newest push first. **Search models** matches
every word you type against the name, the latest message and the file name. The search and
the page number are in the address, so Back from a model returns to them.

The bin at the end of a row deletes that model, after a confirmation: its whole directory
moves to `data/trash/<ms since 1970>-<name>/`, and a shared model leaves the public page at
once. **Undo**, or **Trash** beside the search, puts it back, unless another model has taken
the name. **90 days after it was deleted, a model is removed for good** and its space is freed;
**Trash** shows how long each one has left. `FC_VIEWER_TRASH_DAYS` sets another number of days,
and `0` keeps deleted models for ever. The server looks when it starts and every 6 hours.

### Print files (3MF)

A FreeCAD revision can carry the 3MF made by **Export for Printing** in
[Print Preflight](https://github.com/dvystrcil/fc-print-preflight). It holds the parts the right way up,
with the pointed reliefs, slopes and chamfers that help them print. fc-viewer can't make those itself, so
it keeps the file FreeCAD made.

- **Add one:** `tools/push.py` sends it along when `<project>-print` is beside the project (`--no-print` leaves
  it out). Or open the revision, click **Add 3MF**, and choose the `.3mf` and every `.receipt.json` from that folder.
- **Use it:** the button now reads **3MF**: **Download 3MF** or **Send to slicer**.
- **On the public server,** visitors can download the 3MF of a shared revision. The receipts, which hold your notes, stay private.
- **It has to match.** A 3MF made from another version of the project is refused, and so is one with a part that
  needs a fix. So is a 3MF saved by a slicer, because it can hold your presets.
- **An assembly** can carry a 3MF of parts that have projects of their own: `tools/push.py <name> assembly.FCStd --print-from part.FCStd`,
  or **Add it** when the page asks. The page then names those projects. fc-viewer can't check that the assembly holds those versions of the parts.
- **A plate for a whole assembly:** save the assembly, click **Make a Plate** in Print Preflight, then push the assembly.
  `tools/push.py` sends the 3MF in `<assembly>-plate` along. The page counts every part on the plate. Nothing is asked:
  the plate names the version of the assembly it was made for, and it is refused for any other version.
- **[A linked assembly](#assemblies-that-link-to-other-files)** holds its parts' projects, so there fc-viewer does check them: a 3MF from another
  version of a part is refused.

It is kept in `data/store/<name>/<rev>.print/`. **Send to slicer** and **Download STL** on a part still give the part as drawn.

## Pushing a revision from a script

```sh
# raw body (simplest)
curl --data-binary @bracket.step \
  "http://localhost:8642/api/models/bracket?filename=bracket.step&message=thicker+wall"

# multipart
curl -F file=@bracket.step -F message="thicker wall" http://localhost:8642/api/models/bracket

# or the bundled client
tools/push.py bracket bracket.step -m "thicker wall" --url http://localhost:8642
```

The response is the stored revision: `{"rev": 2, "filename": ..., "message": ..., "created": ..., "sha256": ...}`
with status 201. A push identical to the latest revision stores nothing, and returns that
revision with `"unchanged": true`. Accepted types are `.FCStd`, `.step/.stp`, `.iges/.igs`,
`.brep/.brp`, `.stl`, and `.zip` for a [bundle](#bundles) of them. Names may contain letters, digits, spaces and `._()+-`.

API: `GET /api/models`, `GET /api/models/<name>` (revisions, each with
`"thumbnail": "rendered"|"embedded"|null`, plus `meta`), `GET /api/models/<name>/<rev|latest>`,
`POST|PUT /api/models/<name>`, `GET|POST /api/models/<name>/<rev>/thumbnail` (PNG only,
512 KiB at most), `GET|PUT /api/models/<name>/meta` (`{"orientation": [x, y, z, w]}`, a unit
quaternion; `null` clears it), `POST /api/exports?filename=<f>.stl` and `GET /export/<token>/<file>`.
`DELETE /api/models/<name>` moves a model to the trash, `GET /api/trash` lists it and
`POST /api/trash/<id>/restore` puts it back (409 if the name is taken).
Themes: `POST /api/themes` with `{"extension": "publisher.extension", "label", "name", "type":
"light"|"dark", "colors": {…}}` stores a theme (201). Also `GET /api/themes`, and `GET|DELETE /api/themes/<id>`.

## Assemblies that link to other files

In FreeCAD, an assembly can link to parts that are in files of their own (`App::Link`: **Make Link**
in the toolbar, or **Insert Component** in the Assembly workbench). Then a changed part changes in every
assembly that uses it. Push such an assembly with `tools/push.py`:

```sh
python3 tools/push.py stand ~/cad/stand/stand.FCStd -m "longer leg"
# fc-viewer: stand/stand.FCStd links to parts/leg.FCStd, sub/pair.FCStd: sending them together
# fc-viewer: OK stand r4: http://localhost:8642/#/m/stand/4
```

- It finds every linked file, also through a sub-assembly, and sends them as one revision. A file that
  is linked twice goes once. When a linked file isn't there, it sends nothing and names the file.
- The page draws each link where FreeCAD puts it: with the link's placement, **Link Transform**, scale and
  elements (a link array). In the tree, a link holds the part it links to.
- A linked file's [licence](#licence) goes on its parts, when it isn't the assembly's own.
- Pushing the same files again makes no new revision. A change in any linked file does.
- **The zip keeps the folders** that the files have to each other, from the innermost folder that holds them all. So
  a downloaded revision opens in FreeCAD: unpack it, and open the assembly. People who can download the revision
  see those folder names, on a public server too.
- **The assembly on its own** (the push form, `curl`) has no linked parts to draw. The page then says
  how many are missing, and from which files.
- **By hand:** a `.zip` of the `.FCStd` files in their folders, with a `bundle.json` that names the
  assembly: `{"assembly": "stand/stand.FCStd"}`.

## Bundles

A machine is often several files: the frame in one, the electronics box in another, both
drawn in the same coordinates. Push them as **one revision**, a `.zip` of the model files,
and fc-viewer draws them all in one tree:

```sh
zip -0 -j printer.zip frame.FCStd ebox.FCStd       # -0: the .FCStd files are zips already
curl --data-binary @printer.zip "http://localhost:8642/api/models/printer?filename=printer.zip&message=r12"
```

- The files sit at the top level of the zip: no folders, no zip inside. The server checks
  that when you push, and refuses anything else with a 400.
- **Without a `bundle.json`**, the files load sorted by name, and each one's own top-level
  groups go straight into the tree. A part's path is the same as in its own file, so the
  next revision compares part by part (and file names like `frame-12.FCStd` →
  `frame-13.FCStd` don't matter).
- **A `bundle.json`** sets the order, and a `label` wraps that file's tree in one group:
  `{"files": [{"file": "frame.FCStd"}, {"file": "ebox.FCStd", "label": "E-box"}]}`. Keep a
  label the same between revisions, or every part under it compares as removed and added.
- The files load one after another in the browser. Load time adds up: a 48 MB printer took
  about a minute, so a bundle of 80 MB takes roughly a minute and a half.

## Send to slicer (OrcaSlicer)

Select a part (or a group) and click **Send to slicer**. The page re-tessellates the part
finely in the browser, POSTs a binary STL to `/api/exports`, then opens
`orcaslicer://open?file=<url-encoded export URL>`. OrcaSlicer, if it is registered as the
`orcaslicer://` handler, downloads the STL and adds it to the plate. The browser usually
asks the first time whether to open the link with OrcaSlicer. A toast stays up for 15 s
with a **Download it** link to the same URL.

If nothing happens, use **Download STL** and **File → Import** in OrcaSlicer. Upstream
OrcaSlicer 2.5.3 (`src/slic3r/GUI/Downloader.cpp`) accepts
`^(orcaslicer|prusaslicer|bambustudio|cura)://open/?\?file=`. **Unverified:** whether
OrcaSlicer accepts a plain `http://` or `localhost` URL there, and whether a sandboxed
(flatpak) OrcaSlicer can reach `localhost`.

Details:
- **Quality:** an export does not reuse the display mesh. It re-tessellates the part's
  B-rep at `linearDeflection` 0.01 mm (absolute) and `angularDeflection` 0.1 rad (about
  5.7°), with `EXPORT_TESSELLATION` in `web/lib/slicer.js`: a maximum chord error of
  10 µm, far below a 0.4 mm nozzle and a 0.1 mm layer. Expect 3–8× the display triangles.
- **Frame:** a single `.FCStd` part is exported in its own frame. A mesh feature uses its
  unplaced points. A STEP part keeps its assembly orientation, because occt-import-js
  bakes locations into the triangles. A selected group is exported with its parts'
  relative positions. In every case the result is centred on X/Y with its bottom at Z=0.
- **Why not STEP:** nothing in the browser can write one part's STEP. The server would
  need OCCT or FreeCAD.
- Exports are kept for an hour under `data/exports/<random token>/`, then removed.

## Make solid (STL to FreeCAD and STEP)

An STL is only triangles: no solid, no faces to pick, no units. **Make solid** turns an STL
revision into a checked solid, as a FreeCAD file (`.FCStd`) and a STEP file. It is there
only when the converter setting is set (see the settings table above), and never in the
public mode.

1. Open an STL revision.
2. Click **Make solid** in the top bar.
3. Optional: tick **Try to repair the mesh**, or set the STL's units (metres or inches).
4. Click **Make solid**. The result shows its solids, faces, volume and size.
5. Click **Download FreeCAD** or **Download STEP**.

The conversion runs in [fc-convert](https://github.com/dvystrcil/fc-convert), a separate
FreeCAD service (GPL-3.0-or-later), which fc-viewer calls over HTTP. It refuses a mesh
that is not closed, manifold and free of self-crossings, and the reason shows in the
popover, for example "crosses itself (712 crossings)". A refused mesh can be tried
again, for example with repair ticked. A solid is made once per revision and kept beside it
as `data/store/<name>/<rev>.solid/` (the two files and `report.json`).

- Flat sides become single faces. Curved sides stay faceted: it doesn't rebuild real
  cylinders.
- Units are read as millimetres. A part under 1 mm across is refused as "probably metres"
  until you pick the units.
- fc-convert takes up to 50,000 triangles and 300 s, one conversion at a time. A curved part
  of 40,000 triangles takes about 160 s.

API: `POST /api/models/<name>/<rev>/solid?repair=0|1&scale=F` makes it (201, or 422 with
the reason), `GET /api/models/<name>/<rev>/solid` returns the result and its file links, and
`GET /api/models/<name>/<rev>/solid/<file>` downloads one.

With Docker Compose, build fc-convert's image from its repo, then start both:
`docker compose --profile converter up -d` (see `compose.yaml`).

## How it reads the files

It is built on **three.js + occt-import-js directly**. An early spike tried the stock
Online3DViewer 0.18.0 engine (`spike/`), but on `.FCStd` files it ignores `App::Part`
placements, skips objects saved hidden and `Mesh::Feature` objects, shows STEP-escaped
names raw (`\X2\…\X0\`), and flattens the tree. It also has no section planes, explode or
two-model compare.

The `.FCStd` reader is `web/lib/fcstd.js` and `web/lib/xml.js`, about 250 lines. It reads
`Document.xml` and:
- nests App::Parts and their placements (the containers' placements composed with each
  shape's `.brp`)
- draws `Mesh::Feature` `.bms` kernels with their placement
- treats FeaturePython objects (such as Fasteners screws) as ordinary shapes
- skips features consumed by a PartDesign Body or a boolean
- reads colours from `ShapeAppearance`
- decodes STEP string escapes in labels (`\X2\ \X4\ \X\ \S\`), which FreeCAD keeps from
  STEP imports

Shapes are tessellated in a pool of up to 6 reusable occt-import-js Web Workers.

## How compare decides

Parts are matched by their label path in the tree, with `#2`, `#3`… for repeated labels.
Each part is reduced to a world-space signature: its bounding box, surface area and volume.
- **same:** shape and place agree within tolerance (1% area/volume, 0.02 mm box). The
  tolerance absorbs re-tessellation noise.
- **moved:** the same shape in a different place.
- **changed:** a different shape.
- **added / removed:** the label path exists on one side only.

This is a heuristic. A renamed part shows as removed plus added, and a change that keeps
area, volume and box (a hole moved inside a part) shows as "same". It is in
`web/lib/compare.js`.

## Tests

```sh
npm ci --ignore-scripts
npm test        # node --test 'test/*.test.mjs'  +  python3 -m unittest
```

- `test/names.test.mjs`: STEP `\X2\ \X4\ \X\ \S\` decoding.
- `test/bundle.test.mjs`: a bundle's files, their order and labels, with and without
  `bundle.json`, and the bundles it refuses.
- `test/fcstd.test.mjs`: the XML reader; the tree (nesting, decoded labels, Body features
  dropped, container matrices, mesh placement, saved visibility, colours, App::Link copies
  in each form FreeCAD writes, `<Link>` and FreeCAD 1.x's `<XLink file="">`); the placement
  maths; the `.bms` parser.
- `test/compare.test.mjs`: signatures and same/moved/changed/added/removed, and tolerance
  to tessellation noise.
- `test/status-cues.test.mjs`: every compare status has its own readable mark, the legend pick
  leaves only its parts solid, and error text reaches 4.5:1 in both built-in themes.
- `test/slicer.test.mjs`: the `orcaslicer://` URL against Orca's regex, export file names,
  and the binary STL writer.
- `test/theme.test.mjs`: JSONC stripping, colour parsing, the built-in themes, the VS Code
  key mapping, fallbacks by `type`, and the fixture theme file end to end.
- `test/orient.test.mjs`: ±90° turns about world axes, snapping, lay a face down.
- `test/measure.test.mjs`: circle fits, B-rep edges/vertices from `brep_faces` on a box and
  a cylinder, cylinder and plane faces, vertex snapping.
- `test/navcube.test.mjs`: the views, the keys, visible faces and hit-testing.
- `test/controls.test.mjs`: orbit about an off-axis pivot, no roll, no tipping over the
  pole, pan by pixels, and zooming never passes through the surface.
- `test/test_server.py`: list, push, get, dedupe, bad names and types, static files and
  path traversal, exports (and their link behind a proxy via `FC_VIEWER_PUBLIC_URL`),
  thumbnails, meta and `/healthz`.
- `test/test_public.py`: the public mode: per-revision flags (patching only the keys sent,
  bad values refused), only shared names and revisions served, `latest` as the newest shared
  one, unpublishing at once, every write `405` with nothing changed on disk, the LAN's
  imported themes offered read-only, no exports, and a start on a read-only store.
- `test/test_bundle.py`: pushing a bundle, and the ones the server refuses (not a zip, no
  model file, a zip or a folder inside, a bad `bundle.json`).
- `test/test_print.py` and `test/printfiles.test.mjs`: print files kept, replaced, refused and shared, and sent by `tools/push.py`
- `test/test_solid.py`: Make solid against a stub fc-convert: off when unset, a solid stored
  beside its revision and made once, a refusal stored and shown then retried with repair,
  `scale` passed on, a non-STL `400`, a busy or broken converter `503`/`502` with nothing
  stored, a zip with a stray file refused, and the public mode never converting.
- `test/test_packaging.py`: the licence table against `package.json`, and `compose.yaml`.
- `test/test_dockerfile.py`: the image's contract, read from the `Dockerfile`: bases pinned
  by digest, `npm ci --ignore-scripts`, a numeric non-root user, `/data`, the health check.
- `test/vsix.test.mjs`: theme import from URL, with the network mocked (hosts, redirects,
  timeouts, cancelling, size caps, forged zip headers, include loops, `../` escapes).
- `test/test_version.py`: the version in `/api/config` and the top bar comes from `package.json`,
  and the image has that file.
- `test/test_model_list.py`: the model list, and that building it reads no file twice.
- `test/register.test.mjs` and `test/test_trash.py`: the Models page's search and paging, and
  deleting and restoring a model.
- `test/test_themes.py`: saving, listing and deleting imported themes, and what is refused.
- `tools/check-print.mjs`: print files end to end in a headless browser, on the LAN and the public server
- `tools/check-solid.mjs` + `tools/check_solid_fc.py`: Make solid end to end in a headless
  browser against a running fc-viewer and fc-convert (upload, convert, download both files,
  a refused mesh retried with repair), then each download opened in FreeCAD as one valid
  solid. Not in `npm test`: it needs both services.

The browser scripts in `tools/` drive the real UI in headless Chromium through
`playwright-core`, against the example models. They need the server running with the
examples seeded, and a Chromium: by default Playwright's cached Chromium 1217 under
`~/.cache/ms-playwright/`, or set `CHROME` to a Chromium or Chrome binary:

```sh
python3 server.py --port 8650 --data /tmp/fcv &   # a scratch store
python3 tools/seed.py --data /tmp/fcv demo-assembly examples/demo-assembly-r1.FCStd examples/demo-assembly-r2.FCStd
python3 tools/seed.py --data /tmp/fcv demo-assembly-step examples/demo-assembly-r1.step examples/demo-assembly-r2.step
node tools/check-ui.mjs http://127.0.0.1:8650                     # pan, views, navigator, pivot, measure, lay flat
node tools/check-export.mjs http://127.0.0.1:8650 demo-assembly 2 Pin   # Send to slicer -> a valid STL
node tools/check-bundle.mjs http://127.0.0.1:8650                 # a .zip of two files: one tree, compares part by part
node tools/check-links.mjs http://127.0.0.1:8650                  # an App::Link copy (XLink) draws, placed by the link
node tools/shoot.mjs http://127.0.0.1:8650 docs/screens            # the screenshots in docs/screens/
```

`check-ui.mjs` writes an orientation and resets it, so use a scratch store as above.
`tools/check-public.mjs` needs a second server on the same store in public mode:

```sh
python3 server.py --port 8651 --data /tmp/fcv --public &
node tools/check-public.mjs http://127.0.0.1:8650 http://127.0.0.1:8651   # Share on the LAN, read-only public page
```

CI (`.github/workflows/test.yaml`) runs `npm test` on every pull request and push to `main`.

## Releasing

A release is by hand (fc-viewer has no release workflow of its own). After the feature PRs are merged:

1. **Version PR:** `package.json` and `package-lock.json` to the new version, nothing else (`fc-viewer X.Y.Z`; minor
   for a feature, patch for a fix). Merge it.
2. **Tag** the merge commit on main: `git tag -a vX.Y.Z -m "fc-viewer X.Y.Z: <what>" && git push origin vX.Y.Z`.
3. **GitHub Release:** `gh release create vX.Y.Z --repo dvystrcil/fc-viewer --verify-tag --title vX.Y.Z --generate-notes --latest`.
   Every version since v1.2.0 has one; the notes list the PRs.
4. **Image:** run `fc-viewer-deploy`'s build (`gh workflow run build.yaml --repo dvystrcil/fc-viewer-deploy -f tag=vX.Y.Z`).
   It builds `harbor.sirddail.net/ai/fc-viewer:X.Y.Z` and opens the bump PR (AUTO_DEPLOY is false).
5. **Deploy:** merge the bump PR; check the pod runs `X.Y.Z` and both the viewer and the gallery serve the new code.

## Limits

- No auth and no TLS. It is meant for a trusted LAN only. **Don't expose it to the internet**,
  not even behind a reverse proxy or a tunnel: anyone who can reach the server can push and
  delete files, change a model's orientation, and add or delete themes. To share
  chosen revisions outside, use the read-only public mode:
  [Sharing revisions publicly](#sharing-revisions-publicly-read-only-mode).
- Theme import always takes the extension's latest version, from Open VSX only, and reads only `colors`.
- `App::Link` is handled (the linked subtree under the link's placement) but untested.
  Link arrays (`ElementCount`) are not expanded.
- No section caps as solid polygons: cut faces are back faces painted amber.
- Measure needs B-rep faces: on meshes (`Mesh::Feature`, STL) only point-to-point distance
  works. There are no angle measurements.
- The camera is perspective only.
- STEP parts can't be exported in their own frame (occt-import-js bakes the assembly
  placement in).
- Very large files (100 MB+) are untested. Load time is dominated by OCCT.
- A model is deleted whole. One revision can't be deleted, and nothing can be renamed.
- Make solid: up to 50,000 triangles, and curved sides stay faceted (see
  [Make solid](#make-solid-stl-to-freecad-and-step)).

## Licence

fc-viewer is released under the [MIT License](LICENSE). That includes the example models
in `examples/` and the screenshots in `docs/screens/`, which were made for this repo.

Its dependencies are installed from npm with `npm ci --ignore-scripts` and are **not**
committed to this repository. The server serves them from `node_modules/` as-is.
Their versions are pinned in `package.json` and `package-lock.json`, not repeated here.
`test/test_packaging.py` checks each licence below against the one the installed
package declares, so a version bump needs no edit here unless the licence changes.

| Package | Licence | Use |
|---|---|---|
| three | MIT | rendering |
| occt-import-js | LGPL-2.1 | STEP/IGES/BREP → triangles, in a Web Worker |
| fflate | MIT | unzipping `.FCStd` |
| @fontsource/ibm-plex-mono | OFL-1.1 | font, served locally |
| @fontsource/ibm-plex-sans-condensed | OFL-1.1 | font, served locally |
| online-3d-viewer | MIT | dev only, for the spike |
| @simonwep/pickr, core-js, nanopop | MIT | dev only, pulled in by online-3d-viewer |
| playwright-core | Apache-2.0 | dev only, for the headless browser scripts |

The octocat in the top bar (the link to this repo) is the one from
[github-corners](https://github.com/tholman/github-corners) by Tim Holman, MIT, turned
upright, with its wave on hover. It's inlined in `web/index.html`, not installed from npm.

**occt-import-js (LGPL-2.1)** wraps Open CASCADE Technology (also LGPL-2.1). This repo
contains none of its code: it is used unmodified as a separate library, its own `.js` and
`.wasm` files loaded by a Web Worker. If you redistribute fc-viewer together with
`node_modules` (for example in a container image), the LGPL asks you to keep the library
replaceable (it is: separate files at `/vendor/occt@<version>/`), to include its licence texts
(`node_modules/occt-import-js/dist/license.occt-import-js.txt` and `license.occt.txt`),
and to say where its source is (<https://github.com/kovacsv/occt-import-js>).
