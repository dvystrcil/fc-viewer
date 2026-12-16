# Check the files tools/check-solid.mjs downloaded: each opens in FreeCAD as one valid solid of the expected volume.
#   CHECK_SOLID_DIR=<out dir> freecadcmd tools/check_solid_fc.py      prints one line per file, then CHECK-SOLID-FC-OK
import os
import FreeCAD
import Part

d = os.environ["CHECK_SOLID_DIR"]
bad = 0
for fn, volume in (("check-box.FCStd", 1000.0), ("check-box.step", 1000.0), ("check-open-repaired.step", 1000.0)):
    p = os.path.join(d, fn)
    if fn.endswith(".FCStd"):
        doc = FreeCAD.openDocument(p)
        shapes = [o.Shape for o in doc.Objects if hasattr(o, "Shape") and not o.Shape.isNull()]
        s = shapes[0] if len(shapes) == 1 else Part.makeCompound(shapes)
    else:
        s = Part.read(p)
    ok = s.isValid() and len(s.Solids) == 1 and abs(s.Volume - volume) < 0.01
    bad += not ok
    os.write(1, f"{'ok  ' if ok else 'FAIL'}  {fn}: valid {s.isValid()}, {len(s.Solids)} solid, {len(s.Faces)} faces, volume {s.Volume:.2f}\n".encode())
os.write(1, ("CHECK-SOLID-FC-OK\n" if not bad else "CHECK-SOLID-FC FAILED\n").encode())
os._exit(1 if bad else 0)
