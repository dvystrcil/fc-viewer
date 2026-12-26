"""Makes test/fixtures/linked/: a small assembly whose parts are in FreeCAD files of their own, linked with App::Link, and
truth.json: where FreeCAD itself puts each one (its bounding box, in the document's axes, and its volume). Run it from the repo root:

    freecadcmd tools/make-linked-fixture.py

  parts/leg.FCStd, parts/bracket.FCStd   a body; a body in an App::Part
  sub/pair.FCStd, sub/inner.FCStd        assemblies of their own, that link the leg
  stand/stand.FCStd                      links to all of those, in every way that moves the target differently
  stand/asm.FCStd                        the same with the Assembly workbench's own objects
"""
import json
import os

import AssemblyApp  # noqa: F401  (registers Assembly::*)
import FreeCAD as A
import Part

ROOT = os.path.join(os.getcwd(), "test", "fixtures", "linked")
V, R, P = A.Vector, A.Rotation, A.Placement
Z = V(0, 0, 1)
truth = {}


def save(doc, path):
    os.makedirs(os.path.dirname(os.path.join(ROOT, path)), exist_ok=True)
    doc.recompute()
    doc.saveAs(os.path.join(ROOT, path))


def body(doc, label, dims, placement):
    b = doc.addObject("PartDesign::Body", "Body")   # every file calls its body the same: a name only counts within its file
    box = b.newObject("PartDesign::AdditiveBox", "Box")
    box.Length, box.Width, box.Height = dims
    b.Placement, b.Label = placement, label
    return b


def link(parent, label, target, placement, **kw):
    ln = parent.Document.addObject("App::Link", "Link")
    ln.LinkedObject, ln.Label = target, label
    for k, v in kw.items():
        setattr(ln, k, v)
    ln.Placement = placement
    if parent.isDerivedFrom("App::Part"):
        parent.addObject(ln)
    return ln


def measure(path, top, objs):
    out = truth[path] = {}
    for o in objs:
        s = Part.getShape(top, o.Name + ".", needSubElement=False)
        b = s.BoundBox
        out[o.Label] = {"box": [round(x, 4) for x in (b.XMin, b.YMin, b.ZMin, b.XMax, b.YMax, b.ZMax)], "volume": round(s.Volume, 2)}


leg_doc = A.newDocument("leg")
leg = body(leg_doc, "Leg", (10, 20, 30), P(V(5, 0, 0), R()))
save(leg_doc, "parts/leg.FCStd")

bracket_doc = A.newDocument("bracket")
bracket = bracket_doc.addObject("App::Part", "Part")
bracket.Label, bracket.Placement = "Bracket", P(V(0, 7, 0), R(Z, 90))
bracket.addObject(body(bracket_doc, "Arm", (40, 5, 5), P(V(1, 2, 3), R())))
save(bracket_doc, "parts/bracket.FCStd")

pair_doc = A.newDocument("pair")
pair = pair_doc.addObject("App::Part", "Part")
pair.Label, pair.Placement = "Pair", P(V(0, 0, 100), R(V(1, 0, 0), 30))
save(pair_doc, "sub/pair.FCStd")      # a file must be saved before it can link to another
link(pair, "Left leg", leg, P(V(0, 0, 0), R()))
turned = link(pair, "Right leg", leg, P(V(50, 0, 0), R(Z, 45)))
save(pair_doc, "sub/pair.FCStd")

doc = A.newDocument("stand")
stand = doc.addObject("App::Part", "Part")
stand.Label, stand.Placement = "Stand", P(V(11, 12, 13), R(V(0, 1, 0), 20))
save(doc, "stand/stand.FCStd")
own = body(doc, "Own body", (3, 3, 3), P(V(-9, 0, 0), R()))
stand.addObject(own)
shown = [
    own,
    link(stand, "Leg", leg, P(V(100, 0, 0), R(Z, 30))),
    link(stand, "Leg, Link Transform", leg, P(V(200, 0, 0), R(Z, 30)), LinkTransform=True),
    link(stand, "Bracket", bracket, P(V(0, 100, 0), R(Z, 10))),
    link(stand, "Bracket, Link Transform", bracket, P(V(0, 200, 0), R(Z, 10)), LinkTransform=True),
    link(stand, "Pair", pair, P(V(0, 0, 300), R(Z, 15))),
    link(stand, "Link to a link", turned, P(V(-400, 0, 0), R())),
    link(stand, "Link to a feature", leg.Tip, P(V(-500, 0, 0), R())),
    link(stand, "Twice the size", leg, P(V(-300, 0, 0), R(Z, 30)), Scale=2),
]
row = link(stand, "Row", leg, P(V(-100, 0, 0), R(Z, 5)), ElementCount=3)
for i, e in enumerate(row.ElementList):
    e.Placement = P(V(0, 40 * i, 0), R(Z, 30 * i))
closed = link(stand, "Row, not expanded", leg, P(V(-200, 0, 0), R()), ShowElement=False, ElementCount=2)
closed.PlacementList = [P(V(0, 0, 0), R()), P(V(0, 40, 0), R(Z, 20))]
shown += [row, closed]
save(doc, "stand/stand.FCStd")
measure("stand/stand.FCStd", stand, shown)

inner_doc = A.newDocument("inner")
inner = inner_doc.addObject("Assembly::AssemblyObject", "Assembly")
inner.Label = "Inner"
save(inner_doc, "sub/inner.FCStd")
link(inner, "Inner leg", leg, P(V(0, 5, 0), R()))
save(inner_doc, "sub/inner.FCStd")

asm_doc = A.newDocument("asm")
asm = asm_doc.addObject("Assembly::AssemblyObject", "Assembly")
asm.Label, asm.Placement = "Assembly", P(V(0, 0, 50), R())
save(asm_doc, "stand/asm.FCStd")
one = link(asm, "Leg", leg, P(V(70, 0, 0), R()))
two = asm.newObject("Assembly::AssemblyLink", "Inner")
two.LinkedObject, two.Placement = inner, P(V(0, 0, 9), R())
save(asm_doc, "stand/asm.FCStd")
measure("stand/asm.FCStd", asm, [one, two])

with open(os.path.join(ROOT, "truth.json"), "w") as f:
    json.dump(truth, f, indent=1)
    f.write("\n")
for folder, _, names in os.walk(ROOT):     # the copies FreeCAD keeps of a file saved twice
    for n in names:
        if n.endswith(".FCBak"):
            os.remove(os.path.join(folder, n))
print("make-linked-fixture: OK")
