// The exploded view and the parts list, as plain functions (viewer3d.js applies them to three.js nodes).
//
// Explode: by default each node moves away from its parent's centre by (its centre - the parent's) x RADIAL x the
// slider, on top of its parent's move, so the explosion is hierarchical by tree level. A node whose FreeCAD object
// has an ExplodeDirection vector (App::PropertyVector, in the document's frame) moves along that vector instead: the
// vector is the move in mm at the full slider. That is how a screw backs out of its hole along its own axis, which no
// radial move can do. Its children still explode from its centre as usual.
//
// Parts list: a node whose object has a BOM string (App::PropertyString) is one line of the list, counted; a group
// with a BOM entry is a bought assembly and its insides are not listed. Fasteners-workbench parts get an entry from
// their own properties (fcstd.js). Anything without one (stand-ins, the desk) is left out.
import { qRotateVec } from './orient.js';

export const RADIAL = 1.6;

// center, parentCenter: world points; dir: the document-frame vector or null; rootQ: the model's orientation [x,y,z,w]
// (document frame -> world). Returns the world offset.
export function explodeOffset({ center, parentCenter, dir, rootQ }, f) {
  if (!(f > 0)) return [0, 0, 0];
  if (dir) return qRotateVec(rootQ, dir).map((c) => c * f);
  return [0, 1, 2].map((i) => (center[i] - parentCenter[i]) * RADIAL * f);
}

export function partsList(roots) {
  const n = new Map();
  const walk = (node) => {
    if (node.bom) { n.set(node.bom, (n.get(node.bom) || 0) + 1); return; }
    (node.children || []).forEach(walk);
  };
  roots.forEach(walk);
  return [...n].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name));
}
