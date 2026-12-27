// Themes: every UI colour is a CSS custom property. Light and Dark are built in;
// a VS Code colour theme (.json, JSONC allowed) can be imported and mapped onto
// the same variables. Pure functions only (the DOM side lives in app.js).
//
// VS Code theme format: { name, type: "dark"|"light"|"hc-black"|"hc-light", colors: { "<key>": "#rrggbb[aa]" } }
// https://code.visualstudio.com/api/references/theme-color

export const THEME_VARS = [
  '--paper', '--paper-2', '--card', '--input', '--hover', '--ink', '--ink-2', '--ink-3', '--line', '--rule',
  '--accent', '--accent-ink', '--accent-hover', '--accent-soft', '--link', '--select-bg', '--select-fg', '--focus', '--shadow', '--error',
  '--viewport-top', '--viewport-bottom', '--viewport-dot',
];

export const BUILTIN = {
  light: {
    '--paper': '#efece4', '--paper-2': '#e7e3d8', '--card': '#f7f5ef', '--input': '#f7f5ef', '--hover': '#e7e3d8',
    '--ink': '#1d1c19', '--ink-2': '#5f5b51', '--ink-3': '#8f8a7d', '--line': '#1d1c19', '--rule': '#d3cdbf',
    '--accent': '#e5531a', '--accent-ink': '#ffffff', '--accent-hover': '#c8430f', '--accent-soft': '#f6d9cb', '--link': '#e5531a',
    '--select-bg': '#dbe6ff', '--select-fg': '#1d1c19', '--focus': '#1e6bff', '--shadow': 'rgba(29,28,25,.12)', '--error': '#c2304a',
    '--viewport-top': '#efece4', '--viewport-bottom': '#e6e2d8', '--viewport-dot': 'rgba(29,28,25,.11)',
  },
  // panels dark; the 3D work area a mid-grey gradient (like Fusion's dark theme) so dark parts stay visible
  dark: {
    '--paper': '#1e1f21', '--paper-2': '#2a2c2f', '--card': '#26282b', '--input': '#303235', '--hover': '#2f3236',
    '--ink': '#e6e4df', '--ink-2': '#a9a59c', '--ink-3': '#75716a', '--line': '#5a5d62', '--rule': '#3a3d41',
    '--accent': '#f06a33', '--accent-ink': '#ffffff', '--accent-hover': '#ff8150', '--accent-soft': '#4a2a1c', '--link': '#f06a33',
    '--select-bg': '#1f3a66', '--select-fg': '#e6e4df', '--focus': '#4c8dff', '--shadow': 'rgba(0,0,0,.35)', '--error': '#f4838f',
    '--viewport-top': '#9a9ea4', '--viewport-bottom': '#63676d', '--viewport-dot': 'rgba(0,0,0,.10)',
  },
};

// ---- JSONC -----------------------------------------------------------------------
// drop // and /* */ comments and trailing commas, leaving string contents alone
export function stripJsonc(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < n && src[j] !== '"') j += src[j] === '\\' ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j + 1;
    } else if (ch === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') i++;
    } else if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end < 0 ? n : end + 2;
    } else {
      out += ch;
      i++;
    }
  }
  // trailing commas: a comma followed only by whitespace before } or ] (strings are intact, so
  // do it with a second string-aware pass)
  let res = '';
  for (let k = 0; k < out.length; k++) {
    const ch = out[k];
    if (ch === '"') {
      let j = k + 1;
      while (j < out.length && out[j] !== '"') j += out[j] === '\\' ? 2 : 1;
      res += out.slice(k, j + 1);
      k = j;
    } else if (ch === ',') {
      let j = k + 1;
      while (j < out.length && /\s/.test(out[j])) j++;
      if (out[j] !== '}' && out[j] !== ']') res += ch;
    } else res += ch;
  }
  return res;
}

export function parseThemeText(text) {
  let o;
  try { o = JSON.parse(stripJsonc(String(text))); } catch (e) { throw new Error(`not a JSON theme file: ${e.message}`); }
  if (!o || typeof o !== 'object' || !o.colors || typeof o.colors !== 'object') throw new Error('no "colors" map: is this a VS Code colour theme?');
  return o;
}

// ---- colours ---------------------------------------------------------------------
export function parseColor(s) {
  if (typeof s !== 'string') return null;
  const m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(s.trim());
  if (!m) return null;
  let h = m[1];
  if (h.length <= 4) h = [...h].map((c) => c + c).join('');
  const v = (i) => parseInt(h.slice(i, i + 2), 16);
  return { r: v(0), g: v(2), b: v(4), a: h.length === 8 ? v(6) / 255 : 1 };
}

const hex2 = (x) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, '0');
export const toHex = (c) => `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}`;

// a (possibly translucent) colour flattened over an opaque background
export function over(fg, bg) {
  const f = parseColor(fg), b = parseColor(bg);
  if (!f) return null;
  if (!b || f.a >= 1) return toHex(f);
  return toHex({ r: f.r * f.a + b.r * (1 - f.a), g: f.g * f.a + b.g * (1 - f.a), b: f.b * f.a + b.b * (1 - f.a) });
}

// t = 0 -> a, t = 1 -> b
export function mix(a, b, t) {
  const x = parseColor(a), y = parseColor(b);
  if (!x || !y) return a;
  return toHex({ r: x.r + (y.r - x.r) * t, g: x.g + (y.g - x.g) * t, b: x.b + (y.b - x.b) * t });
}

function toHsl(c) {
  const r = c.r / 255, g = c.g / 255, b = c.b / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h / 6, s, l };
}

function fromHsl({ h, s, l }) {
  const f = (p, q, t) => {
    if (t < 0) t += 1; if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  if (s === 0) return { r: l * 255, g: l * 255, b: l * 255 };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  return { r: f(p, q, h + 1 / 3) * 255, g: f(p, q, h) * 255, b: f(p, q, h - 1 / 3) * 255 };
}

export function lightness(s) { const c = parseColor(s); return c ? toHsl(c).l : NaN; }

const relLum = (c) => (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255;

// WCAG contrast ratio of two opaque colours, 1..21
export function contrast(a, b) {
  const lum = (s) => {
    const c = parseColor(s);
    const [r, g, bl] = [c.r, c.g, c.b].map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const bestTextOn = (color) => (contrast('#ffffff', color) > contrast('#000000', color) ? '#ffffff' : '#000000');

// The accent and link roles of theme-guide's spec, with this app's own accent as the fallback:
// https://github.com/dvystrcil/theme-guide/blob/main/docs/roles.md
const MIN_CONTRAST = 3; // against the editor background
function accentRoles(c, bg, builtinAccent) {
  const readable = (...keys) => {
    for (const key of keys) {
      const color = over(c[key], bg);
      if (color && contrast(color, bg) >= MIN_CONTRAST) return { key, color };
    }
    return null;
  };
  const found = readable('button.background', 'focusBorder', 'textLink.foreground');
  const accent = found?.color || builtinAccent;
  const isButton = found?.key === 'button.background';
  return {
    accent, isButton, fromTheme: !!found,
    ink: (isButton && over(c['button.foreground'], accent)) || bestTextOn(accent),
    link: readable('textLink.foreground')?.color || accent,
  };
}

// the 3D work area: for a dark theme a lighter, desaturated shade of the editor background
// in a mid-grey range (dark parts stay visible); for a light theme the background itself, a touch darker below
export function viewportFor(bg, type) {
  const c = parseColor(bg);
  if (!c) return { top: BUILTIN[type === 'light' ? 'light' : 'dark']['--viewport-top'], bottom: BUILTIN[type === 'light' ? 'light' : 'dark']['--viewport-bottom'] };
  const { h, s, l } = toHsl(c);
  if (type === 'light') {
    const top = Math.max(l, 0.86);
    return { top: toHex(fromHsl({ h, s, l: top })), bottom: toHex(fromHsl({ h, s, l: Math.max(top - 0.07, 0.78) })) };
  }
  const sat = Math.min(s, 0.14);
  return { top: toHex(fromHsl({ h, s: sat, l: 0.58 })), bottom: toHex(fromHsl({ h, s: sat, l: 0.40 })) };
}

function themeType(t) {
  const ty = String(t.type || '').toLowerCase();
  if (ty === 'light' || ty === 'hc-light') return 'light';
  if (ty === 'dark' || ty === 'hc-black' || ty === 'hc') return 'dark';
  const bg = parseColor(t.colors?.['editor.background']);
  return bg && relLum(bg) > 0.5 ? 'light' : 'dark';
}

// VS Code theme object -> { name, type, vars }
export function vscodeToTheme(t) {
  const type = themeType(t);
  const base = BUILTIN[type];
  const c = t.colors || {};
  const col = (k) => (parseColor(c[k]) ? c[k] : null);
  const editorBg = col('editor.background') ? over(c['editor.background'], base['--card']) : null;
  const paper = col('sideBar.background') ? over(c['sideBar.background'], editorBg || base['--paper']) : editorBg || base['--paper'];
  const on = (k, bg = paper) => (col(k) ? over(c[k], bg) : null);
  const fg = on('editor.foreground') || on('foreground');
  const ink = fg || base['--ink'];
  const role = accentRoles(c, editorBg || base['--card'], base['--accent']);
  const accent = role.accent;
  const vars = {
    '--paper': paper,
    '--paper-2': on('sideBarSectionHeader.background') || base['--paper-2'],
    '--card': editorBg || base['--card'],
    '--input': on('input.background') || editorBg || base['--input'],
    '--hover': on('list.hoverBackground') || base['--hover'],
    '--ink': ink,
    '--ink-2': on('descriptionForeground') || (fg ? mix(ink, paper, 0.3) : base['--ink-2']),
    '--ink-3': fg ? mix(ink, paper, 0.5) : base['--ink-3'],
    '--line': on('contrastBorder') || (fg ? mix(ink, paper, type === 'dark' ? 0.6 : 0.2) : base['--line']),
    '--rule': on('panel.border') || (fg ? mix(ink, paper, 0.8) : base['--rule']),
    '--accent': accent,
    '--accent-ink': role.ink,
    '--accent-hover': (role.isButton && on('button.hoverBackground')) || (role.fromTheme ? mix(accent, type === 'dark' ? '#ffffff' : '#000000', 0.15) : base['--accent-hover']),
    '--accent-soft': role.fromTheme ? mix(accent, paper, 0.75) : base['--accent-soft'],
    '--link': role.link,
    '--select-bg': on('list.activeSelectionBackground') || base['--select-bg'],
    '--select-fg': on('list.activeSelectionForeground') || (fg ? ink : base['--select-fg']),
    '--focus': on('focusBorder') || base['--focus'],
    '--shadow': base['--shadow'],
    '--error': base['--error'],
    '--viewport-dot': base['--viewport-dot'],
  };
  if (editorBg) {
    const vp = viewportFor(editorBg, type);
    vars['--viewport-top'] = vp.top; vars['--viewport-bottom'] = vp.bottom;
  } else {
    vars['--viewport-top'] = base['--viewport-top']; vars['--viewport-bottom'] = base['--viewport-bottom'];
  }
  return { name: String(t.name || 'Imported theme'), type, vars };
}
