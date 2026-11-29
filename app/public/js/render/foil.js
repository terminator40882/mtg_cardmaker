// Folienmaske: Schwarz-Weiß-Bild für den zweiten Drucker (schwarz = foliert).
//
// Während die Karte gezeichnet wird, schreibt ein Stellvertreter-Kontext (Proxy um den
// Canvas-Kontext) jede Zeichenoperation zusätzlich in eine kartengroße Maske (600 dpi,
// 1500 × 2100). Jede Operation gehört zu einer Kategorie (Rand, Titelleiste, Kartenname …);
// je nach Auswahl wird sie in der Maske schwarz (foliert), weiß (ausgespart) oder gar nicht
// („wie Untergrund“) gezeichnet. Weil die Maske in derselben Reihenfolge entsteht wie die Karte,
// gilt immer das, was auf der fertigen Karte sichtbar obenauf liegt.
import { mkCanvas } from './canvas.js';

export const FOIL_W = 1500;
export const FOIL_H = 2100;
export const FOIL_DPI = 600;
export const MM = FOIL_DPI / 25.4; // Pixel je Millimeter

/** Flächen des Rahmens (Checkbox: foliert ja/nein). Standard: typischer „Foil-Frame“. */
export const FOIL_AREAS = [
  { id: 'border', label: 'Äußerer Rand', def: false },
  { id: 'frame', label: 'Rahmen (farbige Fläche)', def: true },
  { id: 'pinline', label: 'Zierlinien / Pinlines', def: true },
  { id: 'title', label: 'Titelleiste', def: true },
  { id: 'type', label: 'Typleiste', def: true },
  { id: 'textbox', label: 'Textfeld', def: false },
  { id: 'ptbox', label: 'P/T- bzw. Loyalitätsbox', def: true },
  { id: 'crown', label: 'Legendary-Krone', def: true },
  { id: 'artline', label: 'Kontur ums Artwork', def: true },
  { id: 'stamp', label: 'Holo-Stempel', def: true },
];

/** Elemente auf dem Rahmen: ausgespart (weiß), wie Untergrund (keine Änderung) oder foliert (schwarz). */
export const FOIL_ELEMENTS = [
  { id: 'name', label: 'Kartenname', def: 'cut' },
  { id: 'cost', label: 'Manakosten', def: 'cut' },
  { id: 'typeline', label: 'Typzeile (Text)', def: 'cut' },
  { id: 'setsym', label: 'Set-Symbol', def: 'cut' },
  { id: 'rules', label: 'Regeltext', def: 'cut' },
  { id: 'flavor', label: 'Flavortext', def: 'cut' },
  { id: 'pt', label: 'P/T- / Loyalitätswert', def: 'cut' },
  { id: 'info', label: 'Sammlerinfo, Künstler, Fußzeile', def: 'cut' },
  { id: 'watermark', label: 'Wasserzeichen', def: 'under' },
  { id: 'icons', label: 'Sonstige Symbole (DFC, Saga, Loyalität, Level, MDFC-Lasche)', def: 'cut' },
];
export const FOIL_MODES = [
  { id: 'cut', label: 'ausgespart' },
  { id: 'under', label: 'wie Untergrund' },
  { id: 'foil', label: 'foliert' },
];

export function defaultFoilSelection() {
  return {
    areas: Object.fromEntries(FOIL_AREAS.map((a) => [a.id, a.def])),
    elements: Object.fromEntries(FOIL_ELEMENTS.map((e) => [e.id, e.def])),
  };
}

const AREA_IDS = new Set(FOIL_AREAS.map((a) => a.id));
const BLACK = '#000000';
const WHITE = '#ffffff';

/** Farbe einer Kategorie in der Maske: schwarz, weiß oder null (nicht zeichnen). */
export function foilColor(sel, cat) {
  if (!cat || cat === 'none') return null;
  if (cat === 'art') return WHITE; // Artwork ist nie foliert
  if (AREA_IDS.has(cat)) return sel.areas[cat] ? BLACK : WHITE;
  const m = sel.elements[cat] || 'cut';
  return m === 'foil' ? BLACK : m === 'under' ? null : WHITE;
}

/** Setzt die Kategorie der folgenden Zeichenoperationen auf ctx; liefert die vorige (zum Zurücksetzen). */
export function foilCat(ctx, cat) {
  const r = ctx && ctx.__foil;
  if (!r) return null;
  const prev = r.cat;
  r.cat = cat;
  return prev;
}

/** Führt fn mit Kategorie cat aus und stellt die vorige wieder her. */
export function withFoilCat(ctx, cat, fn) {
  const r = ctx && ctx.__foil;
  if (!r) return fn();
  const prev = r.cat;
  r.cat = cat;
  try { return fn(); } finally { r.cat = prev; }
}

// Mischmodi (multiply, screen …) schattieren nur – sie ändern keine Form und bleiben in der Maske aus
const BLEND = new Set(['multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light',
  'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity', 'lighter']);
// Methoden, die nur lesen oder Pixel direkt bearbeiten (Farbabgleich) – nie in die Maske
const MAIN_ONLY = new Set(['getImageData', 'putImageData', 'measureText', 'isPointInPath', 'isPointInStroke',
  'getTransform', 'getLineDash', 'createImageData', 'getContextAttributes', 'drawFocusIfNeeded',
  'createLinearGradient', 'createRadialGradient', 'createConicGradient', 'createPattern', 'isContextLost']);
const PAINT = new Set(['fill', 'stroke', 'fillRect', 'strokeRect', 'fillText', 'strokeText', 'drawImage']);
// Eigenschaften, die die Maske selbst bestimmt
const OWN_PROPS = new Set(['fillStyle', 'strokeStyle', 'globalAlpha', 'shadowColor', 'shadowBlur', 'shadowOffsetX', 'shadowOffsetY', 'globalCompositeOperation']);

/** Deckkraft einer CSS-Farbe (Canvas normalisiert auf #rrggbb bzw. rgba(r, g, b, a)); Verläufe/Muster: 1. */
function styleAlpha(s) {
  if (typeof s !== 'string') return 1;
  const m = /^rgba\([^)]*,\s*([\d.]+)\)$/.exec(s);
  return m ? Number(m[1]) : s === 'transparent' ? 0 : 1;
}

const stencilCache = new WeakMap();
/** Bildquelle als einfarbige Silhouette (gleiche Größe, gleicher Alphakanal). */
function stencil(img, color) {
  const cacheable = (typeof HTMLImageElement !== 'undefined' && img instanceof HTMLImageElement)
    || (typeof ImageBitmap !== 'undefined' && img instanceof ImageBitmap);
  if (cacheable) {
    const per = stencilCache.get(img);
    if (per?.[color]) return per[color];
  }
  const w = img.naturalWidth || img.width || 1;
  const h = img.naturalHeight || img.height || 1;
  const c = mkCanvas(w, h);
  const x = c.getContext('2d');
  x.drawImage(img, 0, 0, w, h);
  x.globalCompositeOperation = 'source-in';
  x.fillStyle = color;
  x.fillRect(0, 0, w, h);
  if (cacheable) {
    const per = stencilCache.get(img) || {};
    per[color] = c;
    stencilCache.set(img, per);
  }
  return c;
}

/**
 * Stellvertreter für einen Canvas-Kontext: alles geht an main (falls vorhanden) und – als
 * Silhouette in der Farbe der aktuellen Kategorie – an die Maske.
 */
function teeContext(main, rec) {
  const m = rec.mx;
  const k = 1 / rec.scale; // Maske hat immer 600 dpi (Logik-Koordinaten), die Karte evtl. mehr
  const base = main || m;
  const fns = new Map();
  const paint = (name, args) => {
    if (rec.paused) return;
    const color = foilColor(rec.sel, rec.cat);
    if (!color) return;
    if (base.globalAlpha < 0.15) return;
    const op = base.globalCompositeOperation;
    if (BLEND.has(op)) return;
    const ga = m.globalAlpha;
    m.globalAlpha = 1; // Deckkraft zählt nicht: auch ein halbtransparentes Element ist eine Form
    try {
      if (name === 'drawImage') {
        const src = args[0];
        if (main && src === main.canvas) return;
        m.globalCompositeOperation = BLEND.has(op) ? 'source-over' : op;
        m.drawImage(stencil(src, color), ...args.slice(1));
        return;
      }
      const style = name.startsWith('stroke') ? base.strokeStyle : base.fillStyle;
      // sehr transparente Farben sind Schattierungen (Glanz, Vignette), keine Formen
      if (styleAlpha(style) < 0.35) return;
      m.globalCompositeOperation = op;
      m.fillStyle = color;
      m.strokeStyle = color;
      m[name](...args);
    } finally {
      m.globalAlpha = ga;
    }
  };
  const fnFor = (name) => {
    if (fns.has(name)) return fns.get(name);
    let f;
    if (name === 'setTransform') {
      f = (...a) => {
        if (main) main.setTransform(...a);
        let t = a.length === 1 ? a[0] : a.length === 0 ? null : { a: a[0], b: a[1], c: a[2], d: a[3], e: a[4], f: a[5] };
        if (!t) t = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
        if (main) m.setTransform(t.a * k, t.b * k, t.c * k, t.d * k, t.e * k, t.f * k);
        else m.setTransform(t.a, t.b, t.c, t.d, t.e, t.f);
      };
    } else if (name === 'resetTransform') {
      f = () => { if (main) { main.resetTransform(); m.setTransform(k, 0, 0, k, 0, 0); } else m.resetTransform(); };
    } else if (MAIN_ONLY.has(name)) {
      f = (...a) => base[name](...a);
    } else if (PAINT.has(name)) {
      f = (...a) => { const r = main ? main[name](...a) : undefined; paint(name, a); return r; };
    } else {
      f = (...a) => { const r = main ? main[name](...a) : undefined; m[name](...a); return r; };
    }
    fns.set(name, f);
    return f;
  };
  return new Proxy({}, {
    get(_, prop) {
      if (prop === '__foil') return rec;
      if (prop === '__raw') return main;
      const v = base[prop];
      return typeof v === 'function' ? fnFor(prop) : v;
    },
    set(_, prop, value) {
      if (main) main[prop] = value;
      if (prop === 'globalCompositeOperation') m[prop] = BLEND.has(value) ? 'source-over' : value;
      else if (String(prop).startsWith('shadow')) { /* Schatten nie in die Maske */ } else if (!OWN_PROPS.has(prop)) {
        try { m[prop] = value; } catch { /* egal */ }
      } else if (!main) {
        // reine Masken-Kontexte merken sich Stil/Deckkraft für die Prüfung in paint()
        try { m[prop] = value; } catch { /* egal */ }
      }
      return true;
    },
  });
}

/**
 * Startet die Aufzeichnung. Liefert den Stellvertreter-Kontext (statt main zu verwenden).
 * sel: { areas, elements } (Auswahl), scale: Auflösung von main relativ zu 600 dpi.
 */
export function beginFoil(main, scale, sel) {
  const mask = mkCanvas(FOIL_W, FOIL_H);
  const mx = mask.getContext('2d');
  mx.imageSmoothingQuality = 'high';
  const rec = { mask, mx, scale, sel, cat: 'none', paused: false };
  const proxy = teeContext(main, rec);
  mx.setTransform(1, 0, 0, 1, 0, 0);
  // Maske übernimmt den aktuellen Zustand von main (Transformation)
  const t = main.getTransform();
  mx.setTransform(t.a / scale, t.b / scale, t.c / scale, t.d / scale, t.e / scale, t.f / scale);
  rec.proxy = proxy;
  /** fn(maskCtx) zeichnet nur in die Maske, als Silhouetten in den Kategorie-Farben (aktueller Zustand). */
  rec.direct = (fn) => {
    const only = teeContext(null, rec);
    mx.save();
    try { return fn(only); } finally { mx.restore(); }
  };
  /** fn(rawMaskCtx): fertige Masken-Bilder direkt einzeichnen (aktueller Zustand). */
  rec.raw = (fn) => {
    mx.save();
    try { return fn(mx); } finally { mx.restore(); }
  };
  /** fn() zeichnet nur auf die Karte, nicht in die Maske. */
  rec.pause = (fn) => {
    const p = rec.paused;
    rec.paused = true;
    try { return fn(); } finally { rec.paused = p; }
  };
  return proxy;
}

/**
 * Schließt die Aufzeichnung ab: Maske auf Weiß, harte Schwelle (nur Schwarz/Weiß),
 * außerhalb der Kartenform weiß. Liefert { canvas, bits } (bits: 1 = foliert).
 */
export function finishFoil(ctx, radius = 75) {
  const rec = ctx.__foil;
  const out = mkCanvas(FOIL_W, FOIL_H);
  const o = out.getContext('2d', { willReadFrequently: true });
  o.fillStyle = WHITE;
  o.fillRect(0, 0, FOIL_W, FOIL_H);
  o.drawImage(rec.mask, 0, 0);
  // Ecken außerhalb der abgerundeten Karte nie folieren
  o.globalCompositeOperation = 'destination-in';
  o.beginPath();
  roundedRectPath(o, 0, 0, FOIL_W, FOIL_H, radius);
  o.fill();
  o.globalCompositeOperation = 'destination-over';
  o.fillStyle = WHITE;
  o.fillRect(0, 0, FOIL_W, FOIL_H);
  return binarize(out);
}

function roundedRectPath(x, l, t, w, h, r) {
  x.moveTo(l + r, t);
  x.arcTo(l + w, t, l + w, t + h, r);
  x.arcTo(l + w, t + h, l, t + h, r);
  x.arcTo(l, t + h, l, t, r);
  x.arcTo(l, t, l + w, t, r);
  x.closePath();
}

/** Canvas -> reines Schwarz/Weiß (Schwelle 50 % Helligkeit). */
function binarize(canvas) {
  const w = canvas.width; const h = canvas.height;
  const x = canvas.getContext('2d', { willReadFrequently: true });
  const img = x.getImageData(0, 0, w, h);
  const d = img.data;
  const bits = new Uint8Array(w * h);
  for (let i = 0, p = 0; p < bits.length; i += 4, p++) {
    const lum = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
    const on = d[i + 3] > 127 && lum < 128 ? 1 : 0;
    bits[p] = on;
    const v = on ? 0 : 255;
    d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = 255;
  }
  x.putImageData(img, 0, 0);
  return { canvas, bits, w, h };
}

function bitsToCanvas(bits, w, h) {
  const c = mkCanvas(w, h);
  const x = c.getContext('2d', { willReadFrequently: true });
  const img = x.createImageData(w, h);
  const d = img.data;
  for (let p = 0, i = 0; p < bits.length; p++, i += 4) {
    const v = bits[p] ? 0 : 255;
    d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = 255;
  }
  x.putImageData(img, 0, 0);
  return c;
}

// ---------- Kalibrierung des Foliendruckers ----------

export const DEFAULT_CALIB = { dx: 0, dy: 0, sx: 100, sy: 100, rot: 0, grow: 0 };

/** Wachsen (r > 0) bzw. Schrumpfen (r < 0) der Folienflächen um |r| Pixel (Achteck-Näherung eines Kreises). */
function morph(bits, w, h, r) {
  let a = bits;
  const n = Math.round(Math.abs(r));
  const grow = r > 0;
  for (let it = 0; it < n; it++) {
    const b = new Uint8Array(a.length);
    const diag = it % 2 === 1; // abwechselnd Kreuz und Quadrat -> annähernd rund
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const i = row + x;
        let v = a[i];
        const l = x > 0 ? a[i - 1] : 0; const rr = x < w - 1 ? a[i + 1] : 0;
        const u = y > 0 ? a[i - w] : 0; const dn = y < h - 1 ? a[i + w] : 0;
        if (grow) {
          v = v | l | rr | u | dn;
          if (diag && !v) v = (y > 0 && x > 0 ? a[i - w - 1] : 0) | (y > 0 && x < w - 1 ? a[i - w + 1] : 0)
            | (y < h - 1 && x > 0 ? a[i + w - 1] : 0) | (y < h - 1 && x < w - 1 ? a[i + w + 1] : 0);
        } else {
          v = v & l & rr & u & dn;
          if (diag && v) v = (y > 0 && x > 0 ? a[i - w - 1] : 0) & (y > 0 && x < w - 1 ? a[i - w + 1] : 0)
            & (y < h - 1 && x > 0 ? a[i + w - 1] : 0) & (y < h - 1 && x < w - 1 ? a[i + w + 1] : 0);
        }
        b[i] = v;
      }
    }
    a = b;
  }
  return a;
}

/**
 * Wendet die Kalibrierung an: Verbreitern/Verschmälern, Skalierung und Drehung um die
 * Kartenmitte, Versatz. Ergebnis wieder reines Schwarz/Weiß in Kartengröße (600 dpi).
 */
export function applyCalibration(mask, calib = DEFAULT_CALIB) {
  const c = { ...DEFAULT_CALIB, ...calib };
  let { bits } = mask;
  const { w, h } = mask;
  if (c.grow) bits = morph(bits, w, h, c.grow * MM);
  const src = bitsToCanvas(bits, w, h);
  const identity = !c.dx && !c.dy && c.sx === 100 && c.sy === 100 && !c.rot;
  if (identity) return binarize(src);
  const out = mkCanvas(w, h);
  const o = out.getContext('2d', { willReadFrequently: true });
  o.fillStyle = WHITE;
  o.fillRect(0, 0, w, h);
  o.imageSmoothingEnabled = true;
  o.imageSmoothingQuality = 'high';
  o.translate(w / 2 + c.dx * MM, h / 2 + c.dy * MM);
  o.rotate((c.rot * Math.PI) / 180);
  o.scale(c.sx / 100, c.sy / 100);
  o.drawImage(src, -w / 2, -h / 2);
  return binarize(out);
}

// ---------- Beschnittzugabe (MPC-Fill-Rand) ----------

/** MakePlayingCards: 36 px je Seite bei 300 dpi = 0,12 Zoll (≈ 3 mm) Beschnittzugabe. */
export const MPC_BLEED_IN = 0.12;
export const bleedPx = (dpi) => Math.round(MPC_BLEED_IN * dpi);

/**
 * Karte (Canvas mit runden, transparenten Ecken) mit Beschnittzugabe b px je Seite:
 * Randpixel werden nach außen fortgesetzt, die Ecken in der Randfarbe gefüllt
 * (MPC schneidet die runden Ecken selbst).
 */
export function padCard(src, b) {
  const w = src.width; const h = src.height;
  const out = mkCanvas(w + 2 * b, h + 2 * b);
  const x = out.getContext('2d');
  const k = Math.max(2, Math.round(w / 375)); // ein paar Pixel innerhalb der Kante (Kantenglättung meiden)
  const s = src.getContext('2d', { willReadFrequently: true }).getImageData(k, Math.round(h / 2), 1, 1).data;
  x.fillStyle = `rgb(${s[0]},${s[1]},${s[2]})`;
  x.fillRect(0, 0, out.width, out.height);
  x.drawImage(src, b, b);
  x.imageSmoothingEnabled = false;
  // Spalte/Zeile k Pixel innerhalb der Kante nach außen strecken – inklusive der äußersten k Pixel der
  // Karte (die sind oft etwas heller/geglättet und würden sonst als Saum sichtbar)
  const e = b + k;
  x.drawImage(src, k, 0, 1, h, 0, b, e, h);
  x.drawImage(src, w - 1 - k, 0, 1, h, w + b - k, b, e, h);
  x.drawImage(src, 0, k, w, 1, b, 0, w, e);
  x.drawImage(src, 0, h - 1 - k, w, 1, b, h + b - k, w, e);
  // Eckbereiche der Ränder: dort sind die Randspalten (runde Ecken) transparent -> Randfarbe bleibt
  return out;
}

/** Canvas mit weißem Rand (Testkarten). */
export function padWhite(src, b) {
  const out = mkCanvas(src.width + 2 * b, src.height + 2 * b);
  const x = out.getContext('2d');
  x.fillStyle = WHITE;
  x.fillRect(0, 0, out.width, out.height);
  x.drawImage(src, b, b);
  return out;
}

/**
 * Folienmaske mit Beschnittzugabe b px je Seite: Kanten nach außen fortgesetzt; die runden Ecken
 * bekommen den Wert des Rands (foliert, wenn der äußere Rand foliert ist) – wie bei der Farbkarte.
 * white = true: Rand einfach weiß (Testkarten).
 */
export function padMask(mask, b, { radius = 75, white = false } = {}) {
  const { w, h, bits } = mask;
  const W2 = w + 2 * b; const H2 = h + 2 * b;
  const out = new Uint8Array(W2 * H2);
  const k = 4;
  const edge = white ? 0 : bits[Math.round(h / 2) * w + k];
  const r = radius;
  const outside = (x, y) => {
    const cx = x < r ? r : x > w - 1 - r ? w - 1 - r : x;
    const cy = y < r ? r : y > h - 1 - r ? h - 1 - r : y;
    return (x - cx) ** 2 + (y - cy) ** 2 > r * r;
  };
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  for (let y2 = 0; y2 < H2; y2++) {
    const y = y2 - b;
    const inY = y >= 0 && y < h;
    for (let x2 = 0; x2 < W2; x2++) {
      const x = x2 - b;
      let v;
      if (inY && x >= 0 && x < w) v = outside(x, y) ? edge : bits[y * w + x];
      else if (white) v = 0;
      else {
        const sx = clamp(x, k, w - 1 - k); const sy = clamp(y, k, h - 1 - k);
        v = outside(sx, sy) ? edge : bits[sy * w + sx];
      }
      out[y2 * W2 + x2] = v;
    }
  }
  const canvas = bitsToCanvas(out, W2, H2);
  return { canvas, bits: out, w: W2, h: H2 };
}

// ---------- Testkarten zum Kalibrieren ----------

/** Messpunkte (Kartenkoordinaten, 600 dpi): Mitte, rechts, unten. */
export const CALIB_TARGETS = {
  c: { x: 750, y: 1050, label: 'Mitte' },
  r: { x: 1300, y: 1050, label: 'Rechts' },
  b: { x: 750, y: 1900, label: 'Unten' },
};

function cardOutline(x, color) {
  x.save();
  x.strokeStyle = color;
  x.lineWidth = 2;
  x.beginPath();
  roundedRectPath(x, 1, 1, FOIL_W - 2, FOIL_H - 2, 74);
  x.stroke();
  x.restore();
}

/** Testkarte für den Farbdrucker: Messraster (±3 mm, 0,5-mm-Linien) an jedem Messpunkt. */
export function colorTestCard() {
  const c = mkCanvas(FOIL_W, FOIL_H);
  const x = c.getContext('2d');
  x.fillStyle = WHITE;
  x.fillRect(0, 0, FOIL_W, FOIL_H);
  cardOutline(x, '#888');
  for (const t of Object.values(CALIB_TARGETS)) {
    const R = 3 * MM;
    for (let i = -6; i <= 6; i++) {
      const v = (i / 2) * MM;
      const major = i % 2 === 0;
      x.strokeStyle = i === 0 ? '#d4145a' : major ? '#1f6fd1' : '#8fb8ea';
      x.lineWidth = i === 0 ? 2 : major ? 2 : 1;
      x.beginPath();
      x.moveTo(t.x + v, t.y - R); x.lineTo(t.x + v, t.y + R);
      x.moveTo(t.x - R, t.y + v); x.lineTo(t.x + R, t.y + v);
      x.stroke();
    }
    x.fillStyle = '#1f6fd1';
    x.font = 'bold 24px sans-serif';
    x.textAlign = 'center';
    for (let mm = -3; mm <= 3; mm++) {
      if (!mm) continue;
      const lbl = String(Math.abs(mm));
      x.fillText(lbl, t.x + mm * MM, t.y - R - 12);
      x.textAlign = 'right';
      x.fillText(lbl, t.x - R - 10, t.y + mm * MM + 9);
      x.textAlign = 'center';
    }
    // Vorzeichen an den Achsenenden
    x.font = 'bold 30px sans-serif';
    x.fillText('−', t.x - R - 20, t.y - R - 40); x.fillText('+', t.x + R + 20, t.y - R - 40);
    x.fillText('−', t.x - R - 40, t.y - R + 10); x.fillText('+', t.x - R - 40, t.y + R + 10);
    x.fillStyle = '#222';
    x.font = 'bold 48px sans-serif';
    x.fillText(t.label, t.x, t.y + R + 64);
  }
  x.fillStyle = '#222';
  x.textAlign = 'left';
  x.font = 'bold 70px sans-serif';
  x.fillText('Testkarte 1: Farbdrucker', 110, 210);
  x.font = '44px sans-serif';
  const lines = [
    'Raster: Linien alle 0,5 mm, Zahlen in mm',
    '(x: + nach rechts, y: + nach unten).',
    '1. Diese Karte mit dem Farbdrucker drucken.',
    '2. Dasselbe Blatt in den Foliendrucker legen und',
    '    Testkarte 2 drucken (und folieren).',
    '3. Je Messpunkt ablesen, wo die Mitte des',
    '    Folienkreuzes auf dem Raster liegt.',
  ];
  lines.forEach((l, i) => x.fillText(l, 110, 300 + i * 62));
  return c;
}

/** Testkarte für den Foliendrucker: Kreuze an den Messpunkten und Kartenumriss (mit Kalibrierung). */
export function foilTestCard(calib, bleed = 0) {
  const c = mkCanvas(FOIL_W, FOIL_H);
  const x = c.getContext('2d', { willReadFrequently: true });
  x.fillStyle = WHITE;
  x.fillRect(0, 0, FOIL_W, FOIL_H);
  x.fillStyle = BLACK;
  x.strokeStyle = BLACK;
  // Umriss als Balken, damit grobe Abweichungen sofort auffallen
  x.lineWidth = 6;
  x.beginPath();
  roundedRectPath(x, 3, 3, FOIL_W - 6, FOIL_H - 6, 72);
  x.stroke();
  for (const t of Object.values(CALIB_TARGETS)) {
    const R = 4 * MM;
    x.fillRect(t.x - R, t.y - 2, 2 * R, 4);
    x.fillRect(t.x - 2, t.y - R, 4, 2 * R);
    x.lineWidth = 3;
    x.beginPath();
    x.arc(t.x, t.y, 1 * MM, 0, Math.PI * 2);
    x.stroke();
  }
  x.font = 'bold 70px sans-serif';
  x.fillText('Testkarte 2: Foliendrucker', 110, 1500);
  let bits = binarize(c);
  if (bleed) bits = padMask(bits, bleed, { white: true });
  // nur Lage/Größe/Drehung – Verbreitern würde die Kreuze nur dicker machen
  return applyCalibration(bits, { ...calib, grow: 0 }).canvas;
}

/**
 * Neue Kalibrierung aus den abgelesenen Abweichungen (mm, Folie relativ zum Farbdruck;
 * x nach rechts, y nach unten) an den drei Messpunkten. Korrigiert die aktuelle Kalibrierung.
 */
export function correctCalibration(calib, m) {
  const c = { ...DEFAULT_CALIB, ...calib };
  const T = CALIB_TARGETS;
  const lr = (T.r.x - T.c.x) / MM; // Abstand Mitte -> rechts in mm
  const lb = (T.b.y - T.c.y) / MM;
  const ex = (m.rx - m.cx) / lr; // Skalierungsfehler x
  const ey = (m.by - m.cy) / lb;
  const rot = ((m.ry - m.cy) / lr - (m.bx - m.cx) / lb) / 2; // Drehfehler (rad)
  // Messpunkt Mitte liegt in der Kartenmitte -> Abweichung dort = Versatz
  return {
    ...c,
    dx: round(c.dx - m.cx, 2),
    dy: round(c.dy - m.cy, 2),
    sx: round(c.sx / (1 + ex), 3),
    sy: round(c.sy / (1 + ey), 3),
    rot: round(c.rot - (rot * 180) / Math.PI, 3),
  };
}
const round = (v, n) => Math.round(v * 10 ** n) / 10 ** n;

// ---------- PNG mit 1 Bit je Pixel und 600 dpi ----------

let crcTable = null;
function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

async function zlib(data) {
  const cs = new CompressionStream('deflate');
  const stream = new Blob([data]).stream().pipeThrough(cs);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Schwarz-Weiß-Maske als 1-Bit-Graustufen-PNG mit pHYs = 600 dpi (Kartengröße 63,5 × 88,9 mm). */
export async function foilPng(mask) {
  const { w, h, bits } = mask;
  const stride = Math.ceil(w / 8);
  const raw = new Uint8Array((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    const o = y * (stride + 1);
    raw[o] = 0; // Filter: keiner
    for (let x = 0; x < w; x++) {
      // 1-Bit-Graustufen: 1 = weiß, 0 = schwarz
      if (!bits[y * w + x]) raw[o + 1 + (x >> 3)] |= 0x80 >> (x & 7);
    }
    // Füllbits am Zeilenende weiß
    for (let x = w; x < stride * 8; x++) raw[o + 1 + (x >> 3)] |= 0x80 >> (x & 7);
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w); dv.setUint32(4, h);
  ihdr[8] = 1; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const ppm = Math.round(FOIL_DPI / 0.0254); // Pixel je Meter
  const phys = new Uint8Array(9);
  const pv = new DataView(phys.buffer);
  pv.setUint32(0, ppm); pv.setUint32(4, ppm); phys[8] = 1;
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  return new Blob([sig, chunk('IHDR', ihdr), chunk('pHYs', phys), chunk('IDAT', await zlib(raw)), chunk('IEND', new Uint8Array(0))], { type: 'image/png' });
}

/** Beliebiges Canvas (Testkarte) als reines Schwarz/Weiß-PNG mit 600 dpi. */
export async function bwCanvasPng(canvas) {
  const m = binarize(canvas);
  return foilPng(m);
}

/** Farbiges Canvas als PNG mit pHYs (dpi), z. B. Testkarte für den Farbdrucker. */
export async function canvasPngWithDpi(canvas, dpi = FOIL_DPI) {
  const blob = canvas.convertToBlob ? await canvas.convertToBlob({ type: 'image/png' }) : await new Promise((r) => canvas.toBlob(r, 'image/png'));
  const buf = new Uint8Array(await blob.arrayBuffer());
  const ppm = Math.round(dpi / 0.0254);
  const phys = new Uint8Array(9);
  const pv = new DataView(phys.buffer);
  pv.setUint32(0, ppm); pv.setUint32(4, ppm); phys[8] = 1;
  // pHYs direkt nach IHDR einfügen (Signatur 8 + IHDR 25 Bytes)
  const head = buf.subarray(0, 33);
  const rest = buf.subarray(33);
  return new Blob([head, chunk('pHYs', phys), rest], { type: 'image/png' });
}

// ---------- Rahmen aus Card-Conjurer-Ebenen als Maske ----------

const layerFoilCache = new Map();
/**
 * Setzt die Card-Conjurer-Ebenen (oben -> unten) wie drawLayers zusammen, aber jede Ebene als
 * Silhouette in der Farbe ihrer Kategorie (l.foil). Ebenen ohne eigene Bereichsmaske
 * (ganzes Rahmenbild) werden über l.foilSplit in Bereiche aufgeteilt (Rechtecke bzw. Masken).
 * Ergebnis: Canvas w × h (Koordinaten der Ebenen), transparent außerhalb.
 */
export function foilLayers(layers, w, h, sel) {
  const key = `${w}x${h}|${JSON.stringify(sel.areas)}|${layers.map((l) => `${l.src || l.fill || JSON.stringify(l.patchColumn || '')}:${(l.masks || []).map((m) => (typeof m === 'string' ? m : m.key)).join(',')}:${JSON.stringify(l.bounds || '')}:${l.foil}:${JSON.stringify(l.foilSplit || '')}`).join(';')}`;
  if (layerFoilCache.has(key)) return layerFoilCache.get(key);
  const out = mkCanvas(w, h);
  const o = out.getContext('2d');
  const tmp = mkCanvas(w, h);
  const t = tmp.getContext('2d');
  const reg = mkCanvas(w, h);
  const rx = reg.getContext('2d');
  const paintAlpha = (src, cat, region) => {
    const color = foilColor(sel, cat || 'frame');
    if (!color) return;
    rx.globalCompositeOperation = 'copy';
    rx.drawImage(src, 0, 0);
    if (region) {
      rx.globalCompositeOperation = 'destination-in';
      if (region.image) rx.drawImage(region.image, 0, 0, w, h);
      else {
        rx.fillStyle = BLACK;
        rx.beginPath();
        if (region.outside) {
          rx.rect(0, 0, w, h);
          const r = region.outside;
          roundedRectPath(rx, r.x, r.y, r.w, r.h, r.r || 0);
          rx.fill('evenodd');
        } else {
          const r = region.rect;
          if (r.r) roundedRectPath(rx, r.x, r.y, r.w, r.h, Math.min(r.r, r.w / 2, r.h / 2));
          else rx.rect(r.x, r.y, r.w, r.h);
          rx.fill();
        }
      }
    }
    rx.globalCompositeOperation = 'source-in';
    rx.fillStyle = color;
    rx.fillRect(0, 0, w, h);
    o.drawImage(reg, 0, 0);
  };
  for (const l of [...layers].reverse()) {
    if (l.patchColumn) {
      // wie drawLayers: eine Pixelspalte der bisherigen Maske über [x0, x1] strecken
      const pc = l.patchColumn;
      const sy = Math.round(pc.y0 * h); const sh = Math.round((pc.y1 - pc.y0) * h);
      const col = mkCanvas(1, sh);
      col.getContext('2d').drawImage(out, Math.round(pc.sx * w), sy, 1, sh, 0, 0, 1, sh);
      o.save();
      o.imageSmoothingEnabled = false;
      o.drawImage(col, 0, 0, 1, sh, Math.round(pc.x0 * w), sy, Math.round((pc.x1 - pc.x0) * w), sh);
      o.restore();
      continue;
    }
    const b = l.bounds || { x: 0, y: 0, width: 1, height: 1 };
    t.globalCompositeOperation = 'copy';
    t.fillStyle = BLACK;
    t.fillRect(0, 0, w, h);
    t.globalCompositeOperation = 'source-in';
    for (const m of l.maskImages || []) t.drawImage(m, 0, 0, w, h);
    const rect = [b.x * w, b.y * h, b.width * w, b.height * h];
    if (l.image) t.drawImage(l.image, ...rect);
    else {
      t.fillStyle = BLACK;
      t.fillRect(...rect);
    }
    paintAlpha(tmp, l.foil);
    for (const s of l.foilSplit || []) {
      const image = s.mask ? l.foilSplitImages?.[l.foilSplit.indexOf(s)] : null;
      if (s.mask && !image) continue;
      paintAlpha(tmp, s.cat, image ? { image } : s);
    }
  }
  if (layerFoilCache.size >= 6) layerFoilCache.delete(layerFoilCache.keys().next().value);
  layerFoilCache.set(key, out);
  return out;
}
