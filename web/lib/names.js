// Decode ISO 10303-21 (STEP) string escapes into plain Unicode.
//
// CAD files that passed through a STEP import keep these escapes in their
// labels (an .FCStd label can literally read "\X2\041a043e...\X0\ PTC").
// Lens showed them raw; we decode every name we display.
//
//   \X2\hhhh...\X0\      UCS-2 code units (4 hex digits each)
//   \X4\hhhhhhhh...\X0\  UCS-4 code points (8 hex digits each)
//   \X\hh                one ISO-8859-1 byte
//   \S\c                 c + 128 (ISO-8859-1 upper half)
//   \P?\                 code page switch (ignored)
//   \\                   a literal backslash
const ESCAPE = /\\X2\\((?:[0-9A-Fa-f]{4})*)\\X0\\|\\X4\\((?:[0-9A-Fa-f]{8})*)\\X0\\|\\X\\([0-9A-Fa-f]{2})|\\S\\(.)|\\P[A-I]\\|\\\\/gs;

export function decodeStepName(s) {
  if (s === null || s === undefined) return '';
  s = String(s);
  if (s.indexOf('\\') === -1) return s;
  return s.replace(ESCAPE, (m, x2, x4, x1, sh) => {
    if (x2 !== undefined) {
      let out = '';
      for (let i = 0; i < x2.length; i += 4) out += String.fromCharCode(parseInt(x2.slice(i, i + 4), 16));
      return out;
    }
    if (x4 !== undefined) {
      let out = '';
      for (let i = 0; i < x4.length; i += 8) out += String.fromCodePoint(parseInt(x4.slice(i, i + 8), 16));
      return out;
    }
    if (x1 !== undefined) return String.fromCharCode(parseInt(x1, 16));
    if (sh !== undefined) return String.fromCharCode(sh.charCodeAt(0) + 128);
    if (m === '\\\\') return '\\';
    return ''; // \P?\ page switch
  });
}
