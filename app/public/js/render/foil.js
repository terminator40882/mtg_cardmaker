// Folien-Maske: Schwarz-Weiß-Bild deckungsgleich zur Karte (schwarz = foliert).
//
// Die Maske entsteht im selben Durchgang wie die Karte und folgt der Zeichenreihenfolge:
// Jedes Element (Rahmenebene, Text, Symbol …) wird auf ein Hilfs-Canvas gezeichnet, von dort
// auf die Karte übertragen und mit seiner Deckkraft in die Maske eingetragen – schwarz, wenn
// sein Teil angehakt ist, sonst ausgespart (weiß). Was später gezeichnet wird, liegt oben;
// so entscheidet je Pixel das oberste sichtbare Element, ob dort Folie ist.
import { mkCanvas as mkAny } from './canvas.js';

// Hilfs-Canvas wie die Karte (HTML-Canvas): OffscreenCanvas glättet Clip-Kanten anders, der
// Umweg über das Hilfs-Canvas soll die Karte aber pixelgleich lassen
const mkCanvas = (w, h) => {
  if (typeof document === 'undefined') return mkAny(w, h);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  return c;
};

/** Wählbare Teile: Rahmenbereiche (Masken der Card-Conjurer-Ebenen) und Elemente darauf. */
export const FOIL_PARTS = [
  { key: 'border', label: 'Rand', group: 'frame' },
  { key: 'frame', label: 'Rahmen', group: 'frame' },
  { key: 'pinline', label: 'Kontur (Pinline)', group: 'frame' },
  { key: 'title', label: 'Titelleiste', group: 'frame' },
  { key: 'type', label: 'Typleiste', group: 'frame' },
  { key: 'rules', label: 'Textfeld', group: 'frame' },
  { key: 'pt', label: 'P/T-Box', group: 'frame' },
  { key: 'crown', label: 'Legendary-Krone', group: 'frame' },
  { key: 'stamp', label: 'Holo-Stempel', group: 'frame' },
  { key: 'name', label: 'Name (Text in der Titelleiste)', group: 'ink' },
  { key: 'cost', label: 'Manakosten', group: 'ink' },
  { key: 'typeline', label: 'Typzeile (Text)', group: 'ink' },
  { key: 'setsym', label: 'Set-Symbol', group: 'ink' },
  { key: 'watermark', label: 'Wasserzeichen & Flavor-Trennlinie', group: 'ink' },
];
export const FOIL_DEFAULT = ['border', 'frame'];

// aktive Masken je Hilfs-Canvas-Kontext (für foilPart in tieferen Zeichenfunktionen)
const active = new WeakMap();

export class FoilMask {
  /** parts: angehakte Teile; cw/ch: Größe in Gerätepixeln */
  constructor(parts, cw, ch) {
    this.parts = new Set(parts || []);
    this.available = new Set();
    this.cw = cw; this.ch = ch;
    this.canvas = mkCanvas(cw, ch);
    this.mx = this.canvas.getContext('2d');
    this.scratch = [];
  }

  selected(key) { return this.parts.has(key); }
  mark(key) { this.available.add(key); }

  _scratch(depth) {
    let s = this.scratch[depth];
    if (!s) {
      const c = mkCanvas(this.cw, this.ch);
      s = { c, x: c.getContext('2d') };
      this.scratch[depth] = s;
    }
    s.x.setTransform(1, 0, 0, 1, 0, 0);
    s.x.globalCompositeOperation = 'source-over';
    s.x.globalAlpha = 1;
    s.x.clearRect(0, 0, this.cw, this.ch);
    return s;
  }

  /**
   * Trägt ein Bild (Gerätepixel, kartengroß) in die Maske ein: schwarz (foliert) oder ausgespart.
   * boost: mehrfach eintragen (für halbtransparente Elemente wie das Wasserzeichen).
   * Achtung: färbt src beim Folieren schwarz ein.
   */
  apply(src, key, { boost = 1 } = {}) {
    const m = this.mx;
    m.save();
    m.setTransform(1, 0, 0, 1, 0, 0);
    if (this.selected(key)) {
      const sx = src.getContext('2d');
      sx.save();
      sx.setTransform(1, 0, 0, 1, 0, 0);
      sx.globalCompositeOperation = 'source-in';
      sx.fillStyle = '#000';
      sx.fillRect(0, 0, this.cw, this.ch);
      sx.restore();
      m.globalCompositeOperation = 'source-over';
    } else {
      m.globalCompositeOperation = 'destination-out';
    }
    for (let i = 0; i < boost; i++) m.drawImage(src, 0, 0);
    m.restore();
  }

  /** Füllt einen Pfad (in den aktuellen Koordinaten von ctx) als Teil key in die Maske. */
  shape(ctx, key, path) {
    const m = this.mx;
    m.save();
    m.setTransform(ctx.getTransform());
    m.globalCompositeOperation = this.selected(key) ? 'source-over' : 'destination-out';
    m.fillStyle = '#000';
    m.beginPath();
    path(m);
    m.fill();
    m.restore();
  }

  /**
   * Zeichnet fn auf ein Hilfs-Canvas (gleiche Transformation wie ctx), überträgt es auf ctx und
   * trägt es als Teil key in die Maske ein. Funktioniert auch mit async-Funktionen.
   */
  capture(ctx, key, fn, opts = {}) {
    const depth = opts.depth ?? (active.get(ctx)?.depth ?? -1) + 1;
    const s = this._scratch(depth);
    s.x.setTransform(ctx.getTransform());
    active.set(s.x, { mask: this, depth, target: ctx });
    const finish = (v) => {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.drawImage(s.c, 0, 0);
      ctx.restore();
      this.apply(s.c, key, opts);
      active.delete(s.x);
      return v;
    };
    const r = fn(s.x);
    return r && typeof r.then === 'function' ? r.then(finish) : finish(r);
  }

  /** Ergebnis: reines Schwarz/Weiß (Schwelle 50 %), außerhalb der Kartenform weiß. */
  finish(clip) {
    const c = mkCanvas(this.cw, this.ch);
    const x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(this.canvas, 0, 0);
    if (clip) {
      x.save();
      x.globalCompositeOperation = 'destination-in';
      x.fillStyle = '#000';
      x.beginPath();
      clip(x);
      x.fill();
      x.restore();
    }
    const img = x.getImageData(0, 0, this.cw, this.ch);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const v = d[i + 3] >= 128 ? 0 : 255;
      d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = 255;
    }
    x.putImageData(img, 0, 0);
    return c;
  }
}

/**
 * Für Zeichenfunktionen tief im Renderer: zeichnet fn als eigenen Folien-Teil, wenn ctx gerade
 * für eine Folien-Maske aufgezeichnet wird (z. B. Flavor-Trennlinie im Regeltext, Hintergründe
 * der Planeswalker-Zeilen); sonst einfach fn(ctx). Nicht vorhandene Rahmenbereiche zählen zum Rahmen.
 */
export function foilPart(ctx, key, fn, opts = {}) {
  const a = active.get(ctx);
  if (!a) return fn(ctx);
  const mask = a.mask;
  const k = mask.available.has(key) || !FOIL_PARTS.some((p) => p.key === key && p.group === 'frame') ? key : 'frame';
  mask.mark(k);
  // direkt unter die laufende Aufzeichnung legen: auf das Ziel von ctx zeichnen
  return mask.capture(a.target, k, (x) => {
    x.setTransform(ctx.getTransform());
    return fn(x);
  }, { ...opts, depth: a.depth + 1 });
}
