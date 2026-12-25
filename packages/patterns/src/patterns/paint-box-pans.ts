import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boxSize', label: 'Box Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'usedUp', label: 'Used Up', min: 0.1, max: 1, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'mess', label: 'Mess', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
/** A point of an outline. A third value of 1 makes a sharp corner. */
type Pt = readonly [number, number, 1?];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const spoke = (angle: number, r: number): [number, number] => [Math.cos(angle) * r, Math.sin(angle) * r];

function trace(ctx: Ctx, points: readonly Pt[], closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[wrapIndex(i, n)] : points[clamp(i, 0, n - 1)]);
  const lean = (i: number): [number, number] => (at(i)[2] ? [0, 0] : [(at(i + 1)[0] - at(i - 1)[0]) / 6, (at(i + 1)[1] - at(i - 1)[1]) / 6]);
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, la, lb] = [at(i), at(i + 1), lean(i), lean(i + 1)];
    ctx.bezierCurveTo(a[0] + la[0], a[1] + la[1], b[0] - lb[0], b[1] - lb[1], b[0], b[1]);
  }
  if (closed) ctx.closePath();
}

/** Draws shapes in local units and knows how large a pixel is there, so no line gets thinner than that. */
class Pen {
  readonly ctx: Ctx;
  readonly fine: number;
  readonly edge: string;
  readonly rim: number;
  constructor(ctx: Ctx, fine: number, edge: string, rim: number) {
    this.ctx = ctx;
    this.fine = fine;
    this.edge = edge;
    this.rim = Math.max(rim, fine * 0.7);
  }
  fill(points: readonly Pt[], color: string) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    trace(this.ctx, points);
    this.ctx.fill();
  }
  line(points: readonly Pt[], color: string, wide: number, closed = false) {
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = Math.max(wide, this.fine);
    this.ctx.beginPath();
    trace(this.ctx, points, closed);
    this.ctx.stroke();
  }
  /** A filled shape with an outline around it. */
  form(points: readonly Pt[], color: string, edge = this.edge) {
    this.line(points, edge, this.rim * 2, true);
    this.fill(points, color);
  }
  oval(x: number, y: number, rx: number, ry: number, turn: number, color: string, edge?: string) {
    this.ctx.beginPath();
    this.ctx.ellipse(x, y, Math.max(rx, this.fine * 0.5), Math.max(ry, this.fine * 0.5), turn, 0, TAU);
    if (edge) {
      this.ctx.strokeStyle = edge;
      this.ctx.lineWidth = this.rim * 2;
      this.ctx.stroke();
    }
    this.ctx.fillStyle = color;
    this.ctx.fill();
  }
  disc(x: number, y: number, r: number, color: string, edge?: string) {
    this.oval(x, y, r, r, 0, color, edge);
  }
  ring(x: number, y: number, r: number, color: string, wide: number, from = 0, to = TAU) {
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = Math.max(wide, this.fine);
    this.ctx.beginPath();
    this.ctx.arc(x, y, r, from, to);
    this.ctx.stroke();
  }
  /** Draw in a moved, scaled and turned frame. */
  in(x: number, y: number, sx: number, sy: number, turn: number, draw: (pen: Pen) => void) {
    this.ctx.save();
    this.ctx.translate(x, y);
    if (turn) this.ctx.rotate(turn);
    this.ctx.scale(sx, sy);
    draw(new Pen(this.ctx, this.fine / Math.abs(sy), this.edge, this.rim / Math.abs(sy)));
    this.ctx.restore();
  }
  clip(points: readonly Pt[], draw: () => void) {
    this.ctx.save();
    this.ctx.beginPath();
    trace(this.ctx, points);
    this.ctx.clip();
    draw();
    this.ctx.restore();
  }
}

const box = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0, 1], [x1, y0, 1], [x1, y1, 1], [x0, y1, 1]];

interface Tones {
  night: boolean;
  pale: string;
  ink: string;
  /** Colours with a hue of their own, or tints when the palette has a single one. */
  strong: string[];
  /** The palette colour nearest to a hue. `tint` is used instead when there is only one colour. */
  hue: (degrees: number, tint: number, without?: readonly string[]) => string;
}

function readTones(bg: string, fgColors: readonly string[]): Tones {
  const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
  const tones = [bg, ...fgColors].sort((a, b) => contrastRatio(a, '#ffffff') - contrastRatio(b, '#ffffff'));
  let [pale, ink] = [tones[0], tones[tones.length - 1]];
  if (contrastRatio(pale, ink) < 4) {
    if (night) pale = lerpColor(pale, '#ffffff', 0.8);
    else ink = lerpColor(ink, '#000000', 0.8);
  }
  const middle = [...new Set(fgColors)].filter((color) => contrastRatio(color, pale) >= 1.2 && contrastRatio(color, ink) >= 1.2);
  const single = middle.length < 2;
  const base = lerpColor(middle[0] ?? ink, ink, 0.3);
  return {
    night,
    pale,
    ink,
    strong: single ? [0, 0.42, 0.66, 0.2, 0.54].map((t) => lerpColor(base, pale, t)) : middle,
    hue: (degrees, tint, without = []) => {
      if (single) return lerpColor(base, pale, tint);
      return nearestHue(without.reduce<string[]>((list, color) => withoutColor(list, color), middle), degrees);
    },
  };
}

interface Look {
  ink: string;
  white: string;
  paper: string;
  shade: string;
  metal: string;
  wood: string;
  strong: string[];
  /** Every paint in the shop: pure colours, their mixtures, tints and shades. */
  paints: string[];
  usedUp: number;
  mess: number;
}

/** Corners rounded with a radius, as points for the pen. */
function roundBox(x0: number, y0: number, x1: number, y1: number, r: number): Pt[] {
  const corner = (x: number, y: number, from: number): Pt[] => [0, 1, 2, 3].map((i): Pt => {
    const [dx, dy] = spoke(from + (i / 3) * (Math.PI / 2), r);
    return [x + dx, y + dy, 1];
  });
  return [...corner(x0 + r, y0 + r, Math.PI), ...corner(x1 - r, y0 + r, -Math.PI / 2), ...corner(x1 - r, y1 - r, 0), ...corner(x0 + r, y1 - r, Math.PI / 2)];
}
const blob = (x: number, y: number, rx: number, ry: number, r: readonly number[], n = 10, rough = 0.36): Pt[] =>
  Array.from({ length: n }, (_, i): Pt => {
    const k = 1 - rough / 2 + rough * r[i % r.length];
    return [x + Math.cos((i / n) * TAU) * rx * k, y + Math.sin((i / n) * TAU) * ry * k];
  });

/** A wash of watercolour: pale in the middle, dark where its edge has dried. */
function wash(p: Pen, points: readonly Pt[], color: string, paper: string, strength: number) {
  const tone = lerpColor(paper, color, strength);
  p.fill(points, tone);
  const n = points.length;
  const [cx, cy] = [0, 1].map((axis) => points.reduce((sum, q) => sum + q[axis as 0 | 1], 0) / n);
  p.fill(points.map(([x, y, s]): Pt => [mix(cx, x, 0.76), mix(cy, y, 0.76), s]), lerpColor(paper, color, strength * 0.72));
  p.line(points, lerpColor(paper, color, Math.min(1, strength * 1.5)), p.rim * 1.6, true);
}

/** Two puddles; where they touch, a third colour is born. */
function puddles(p: Pen, x: number, y: number, rx: number, ry: number, a: string, b: string, r: readonly number[], paper: string) {
  const one = blob(x - rx * 0.34, y - ry * 0.12, rx * 0.62, ry * 0.74, r);
  const two = blob(x + rx * 0.4, y + ry * 0.18, rx * 0.56, ry * 0.66, r.slice(5));
  wash(p, one, a, paper, mix(0.55, 0.9, r[1]));
  wash(p, two, b, paper, mix(0.5, 0.85, r[2]));
  p.clip(one, () => {
    p.fill(two, lerpColor(paper, lerpColor(a, b, 0.5), 0.95));
    p.line(two, lerpColor(a, b, 0.6), p.rim * 1.6, true);
  });
  if (p.fine > rx * 0.06) return;
  // Blooms: a drop of clean water has pushed the colour aside
  p.oval(x - rx * 0.46, y - ry * 0.18, rx * 0.17, ry * 0.2, 0.4, lerpColor(paper, a, 0.34));
  p.oval(x + rx * 0.56, y + ry * 0.26, rx * 0.12, ry * 0.15, 0.2, lerpColor(paper, b, 0.3));
  p.line([[x - rx * 0.78, y - ry * 0.3], [x - rx * 0.66, y - ry * 0.52], [x - rx * 0.46, y - ry * 0.64]], withAlpha('#ffffff', 0.8), rx * 0.05);
}

/** One pan, two units wide: a china cup with a cake of paint, worn by the brush down to the bottom. */
function drawPan(p: Pen, color: string, wear: number, stain: string, r: readonly number[], look: Look) {
  p.form(roundBox(-1, -1, 1, 1, 0.2), look.white);
  const cake = roundBox(-0.8, -0.8, 0.8, 0.8, 0.16);
  p.fill(cake, color);
  if (p.fine > 0.22) {
    if (wear > 0.5) p.oval(0, 0, wear * 0.62, wear * 0.52, 0, lerpColor(look.metal, look.white, 0.35));
    return;
  }
  p.clip(cake, () => {
    p.line([[-0.8, 0.82], [-0.82, -0.8], [0.8, -0.82]], lerpColor(color, look.ink, 0.36), 0.16);
    p.line([[-0.6, 0.76], [0.76, 0.76], [0.76, -0.6]], lerpColor(color, look.white, 0.4), 0.09);
    const [cx, cy] = [(r[0] - 0.5) * 0.36, (r[1] - 0.5) * 0.36];
    const size = mix(0.2, 0.86, wear);
    if (wear > 0.18) {
      p.fill(blob(cx, cy, size, size * 0.86, r.slice(2)), lerpColor(color, look.ink, 0.22));
      p.fill(blob(cx + 0.05, cy + 0.07, size * 0.82, size * 0.7, r.slice(2)), lerpColor(color, look.ink, 0.08));
    }
    if (wear > 0.5) {
      // Down to the metal
      const bare = blob(cx + 0.03, cy + 0.04, size * mix(0.34, 1.02, (wear - 0.5) * 2), size * mix(0.3, 0.92, (wear - 0.5) * 2), r.slice(3), 9, 0.5);
      p.form(bare, lerpColor(lerpColor(look.metal, look.white, 0.35), color, 0.1), lerpColor(color, look.ink, 0.45));
      p.line([[cx - size * 0.24, cy + size * 0.1], [cx + size * 0.1, cy - size * 0.2]], look.white, 0.06);
    } else if (r[4] < 0.4) {
      // Dried out and cracked
      const crack = lerpColor(color, look.ink, 0.5);
      p.line([[-0.76, -0.2 + r[5] * 0.5, 1], [-0.24, -0.06, 1], [0.1, 0.24, 1], [0.76, 0.1, 1]], crack, 0.055);
      p.line([[0.1, 0.24, 1], [0.0, 0.78, 1]], crack, 0.05);
    } else p.oval(-0.36, -0.42, 0.26, 0.11, -0.5, lerpColor(color, look.white, 0.6));
    if (r[6] < look.mess * 0.8) p.fill(blob(r[7] * 1.2 - 0.6, 0.62, 0.42, 0.24, r.slice(4), 8, 0.7), lerpColor(stain, color, 0.25));
  });
}

/** A brush along x: its tip at 0, its handle to the right. */
function drawBrush(p: Pen, long: number, thick: number, paint: string, handle: string, look: Look, shadow: boolean) {
  const t = thick;
  const outline: Pt[] = [[t * 3.4, -t * 0.62], [t * 7.4, -t * 0.5], [t * 9.5, -t * 0.74], [long * 0.62, -t * 0.42], [long, -t * 0.16], [long + t * 0.2, 0], [long, t * 0.16], [long * 0.62, t * 0.42], [t * 9.5, t * 0.74], [t * 7.4, t * 0.5], [t * 3.4, t * 0.62]];
  const hair: Pt[] = [[0, 0, 1], [t * 1.3, -t * 0.42], [t * 2.8, -t * 0.66], [t * 3.8, -t * 0.5, 1], [t * 3.8, t * 0.5, 1], [t * 2.8, t * 0.66], [t * 1.3, t * 0.42]];
  if (shadow) {
    p.fill(outline, look.shade);
    p.fill(hair, look.shade);
    return;
  }
  p.form(hair, lerpColor(look.wood, look.ink, 0.5));
  p.fill([[0, 0, 1], [t * 1.3, -t * 0.42], [t * 2.2, -t * 0.58], [t * 1.8, 0], [t * 2.2, t * 0.58], [t * 1.3, t * 0.42]], paint);
  p.form(outline, handle);
  p.line([[t * 9.6, -t * 0.34], [long * 0.62, -t * 0.16], [long * 0.94, -t * 0.05]], lerpColor(handle, look.white, 0.5), t * 0.16);
  p.form([[t * 3.4, -t * 0.62, 1], [t * 7.4, -t * 0.54, 1], [t * 7.4, t * 0.54, 1], [t * 3.4, t * 0.62, 1]], look.metal);
  p.line([[t * 3.6, -t * 0.26], [t * 7.2, -t * 0.22]], look.white, t * 0.18);
  for (const x of [5.6, 6.4]) p.line([[t * x, -t * 0.56], [t * x, t * 0.56]], lerpColor(look.metal, look.ink, 0.45), t * 0.12);
}

const brushAt = (p: Pen, x: number, y: number, a: number, long: number, thick: number, paint: string, handle: string, look: Look) => {
  p.in(x + 0.012, y + 0.018, 1, 1, a, (q) => drawBrush(q, long, thick, paint, handle, look, true));
  p.in(x, y, 1, 1, a, (q) => drawBrush(q, long, thick, paint, handle, look, false));
};

/** A paint tin, one unit wide, open: wells in the lid above, pans in the tray below. */
function drawTin(p: Pen, rows: number, r: readonly number[], start: number, look: Look, tin: string) {
  const cols = rows === 2 ? 6 : 8;
  const enamel = lerpColor(look.white, look.metal, 0.08);
  const dip = lerpColor(enamel, look.ink, 0.14);
  p.fill(roundBox(-0.475, -0.405, 0.545, 0.5, 0.05), look.shade);
  for (const [y0, y1] of [[-0.45, -0.012], [0.012, 0.45]]) {
    p.form(roundBox(-0.5, y0, 0.5, y1, 0.045), tin);
    p.line([[-0.46, y0 + 0.012], [0.46, y0 + 0.012]], lerpColor(tin, look.white, 0.5), 0.007);
    p.form(roundBox(-0.476, y0 + 0.024, 0.476, y1 - 0.024, 0.03), enamel);
  }
  for (const x of [-0.3, 0.3]) p.form(box(x - 0.05, -0.02, x + 0.05, 0.02), look.metal);
  // Wells
  const wells = rows === 2 ? 3 : 4;
  for (let i = 0; i < wells; i++) {
    const w = 0.92 / wells;
    const [x0, x1] = [-0.46 + i * w + 0.012, -0.46 + (i + 1) * w - 0.012];
    const well = roundBox(x0, -0.408, x1, -0.056, 0.03);
    p.fill(well, dip);
    p.fill(roundBox(x0 + 0.008, -0.398, x1, -0.056, 0.03), lerpColor(enamel, look.white, 0.7));
    const k = i * 5;
    const [a, b] = [look.paints[(start + Math.floor(r[k] * 24)) % 24], look.paints[(start + Math.floor(r[k + 1] * 24)) % 24]];
    p.clip(well, () => {
      const s = mix(0.66, 1.12, look.mess);
      puddles(p, (x0 + x1) / 2, -0.23 + (r[k + 2] - 0.5) * 0.06, w * 0.46 * s, 0.155 * s, a, b, r.slice(k), look.white);
    });
  }
  // Pans
  const [pw, ph] = [0.93 / cols, rows === 2 ? 0.158 : 0.128];
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const n = j * cols + i;
    const y = rows === 2 ? (j ? 0.34 : 0.122) : 0.1 + j * 0.131;
    const at = (k: number) => r[(n * 7 + k * 3) % r.length];
    const wear = clamp(look.usedUp * mix(0.25, 1.65, at(0)));
    p.in(-0.465 + (i + 0.5) * pw, y, pw * 0.46, ph * 0.46, 0, (q) => drawPan(q, look.paints[(start + n * (rows === 2 ? 2 : 1)) % 24], wear, look.paints[(start + n * 5 + 7) % 24], Array.from({ length: 14 }, (_, k) => at(k + 1)), look));
  }
  if (rows === 2) {
    p.fill(roundBox(-0.45, 0.208, 0.45, 0.254, 0.02), dip);
    p.in(-0.4, 0.231, 1, 1, 0, (q) => drawBrush(q, 0.78, 0.024, look.paints[(start + 5) % 24], look.strong[start % look.strong.length], look, false));
  }
}

/** A china palette, one unit wide: a flower of wells around a middle one. */
function drawChina(p: Pen, r: readonly number[], start: number, look: Look) {
  const petals = 8;
  const rim: Pt[] = Array.from({ length: petals * 2 }, (_, i): Pt => spoke((i / (petals * 2)) * TAU, i % 2 ? 0.45 : 0.49));
  p.fill(rim.map(([x, y]): Pt => [x + 0.035, y + 0.045]), look.shade);
  p.form(rim, lerpColor(look.white, look.metal, 0.08));
  p.line(rim.map(([x, y]): Pt => [x * 0.95, y * 0.95]), look.strong[start % look.strong.length], 0.009, true);
  for (let i = 0; i <= petals; i++) {
    const [x, y] = i === petals ? [0, 0] : spoke(((i + 0.5) / petals) * TAU + 0.196, 0.32);
    const size = i === petals ? 0.165 : 0.104;
    p.disc(x, y, size, lerpColor(look.white, look.ink, 0.2));
    p.disc(x + size * 0.05, y + size * 0.06, size * 0.94, look.white);
    const a = look.paints[(start + i * 3) % 24];
    p.ctx.save();
    p.ctx.beginPath();
    p.ctx.arc(x, y, size * 0.94, 0, TAU);
    p.ctx.clip();
    puddles(p, x, y, size * 0.95, size * 0.95, a, look.paints[(start + i * 3 + 2 + Math.floor(r[i] * 6)) % 24], r.slice(i), look.white);
    p.ctx.restore();
  }
}

// ── Small finished pictures, 2 wide and 1.5 high ──

type Scene = (p: Pen, c: readonly string[], look: Look) => void;
const wide = (y: number, dy: number, base: number): Pt[] => [[-1, base, 1], [-1, y, 1], [-0.5, y - dy], [0, y + dy * 0.4], [0.5, y - dy * 0.7], [1, y, 1], [1, base, 1]];
const SCENES: Scene[] = [
  // Mountains over a lake
  (p, c, l) => {
    p.disc(0.5, -0.38, 0.16, lerpColor(l.paper, c[1], 0.8));
    wash(p, [[-1, 0.1, 1], [-0.62, -0.42, 1], [-0.3, -0.06, 1], [0.1, -0.56, 1], [0.6, 0.0, 1], [0.8, -0.16, 1], [1, 0.1, 1]], c[0], l.paper, 0.55);
    p.fill([[0.1, -0.56, 1], [-0.02, -0.38, 1], [0.1, -0.32, 1], [0.2, -0.4, 1], [0.24, -0.38, 1]], l.paper);
    p.fill(box(-1, 0.1, 1, 0.75), lerpColor(l.paper, c[2], 0.5));
    for (const [x, y, w] of [[-0.5, 0.28, 0.3], [0.3, 0.4, 0.4], [-0.2, 0.56, 0.3]]) p.line([[x - w, y], [x + w, y]], l.paper, 0.045);
  },
  // A sailing boat
  (p, c, l) => {
    p.fill(box(-1, -0.75, 1, 0.3), lerpColor(l.paper, c[2], 0.22));
    wash(p, [[-0.04, -0.6, 1], [-0.04, 0.12, 1], [-0.56, 0.12, 1]], c[1], l.paper, 0.85);
    wash(p, [[0.06, -0.44, 1], [0.06, 0.12, 1], [0.46, 0.12, 1]], c[3], l.paper, 0.6);
    p.fill([[-0.62, 0.18, 1], [0.6, 0.18, 1], [0.4, 0.42], [-0.42, 0.42]], c[0]);
    wash(p, [[-1, 0.4, 1], [-0.6, 0.32], [-0.2, 0.42], [0.2, 0.32], [0.6, 0.42], [1, 0.34, 1], [1, 0.75, 1], [-1, 0.75, 1]], c[2], l.paper, 0.75);
  },
  // Flowers in a vase
  (p, c, l) => {
    for (const [x, y] of [[-0.4, -0.3], [0, -0.46], [0.4, -0.26]]) p.line([[x, y], [x * 0.3, 0.2]], c[3], 0.05);
    wash(p, [[-0.22, 0.1, 1], [0.22, 0.1, 1], [0.32, 0.4], [0.16, 0.66, 1], [-0.16, 0.66, 1], [-0.32, 0.4]], c[2], l.paper, 0.75);
    for (const [x, y, i] of [[-0.4, -0.3, 0], [0, -0.46, 1], [0.4, -0.26, 0]]) {
      for (let k = 0; k < 5; k++) p.disc(x + spoke((k / 5) * TAU, 0.13)[0], y + spoke((k / 5) * TAU, 0.13)[1], 0.105, lerpColor(l.paper, c[i], 0.78));
      p.disc(x, y, 0.07, c[1 - i]);
    }
    for (const k of [-1, 1]) p.fill([[k * 0.1, 0.0, 1], [k * 0.36, -0.1], [k * 0.56, 0.08, 1], [k * 0.32, 0.12]], c[3]);
  },
  // A bird on a twig
  (p, c, l) => {
    p.line([[-0.96, 0.4], [-0.2, 0.3], [0.9, 0.42]], lerpColor(l.wood, l.ink, 0.3), 0.075);
    for (const [x, y] of [[-0.7, 0.18], [0.66, 0.2], [0.3, 0.52]]) p.oval(x, y, 0.17, 0.08, -0.6, lerpColor(l.paper, c[3], 0.8));
    wash(p, [[-0.42, -0.16], [-0.26, -0.44], [0.02, -0.4], [0.2, -0.1], [0.62, 0.2, 1], [0.16, 0.3], [-0.2, 0.2]], c[0], l.paper, 0.85);
    p.fill([[-0.36, 0.0], [-0.1, -0.08], [0.02, 0.18], [-0.18, 0.22]], lerpColor(l.paper, c[1], 0.85));
    p.fill([[-0.4, -0.24, 1], [-0.62, -0.17, 1], [-0.4, -0.12, 1]], l.ink);
    p.disc(-0.24, -0.27, 0.042, l.ink);
  },
  // A house below a tree
  (p, c, l) => {
    wash(p, wide(0.36, 0.08, 0.75), c[3], l.paper, 0.55);
    wash(p, box(-0.62, -0.12, 0.06, 0.44), c[1], l.paper, 0.55);
    wash(p, [[-0.74, -0.1, 1], [-0.28, -0.52, 1], [0.18, -0.1, 1]], c[0], l.paper, 0.9);
    p.fill(box(-0.38, 0.12, -0.18, 0.44), l.ink);
    p.line([[0.56, 0.5], [0.56, 0.0]], l.wood, 0.09);
    wash(p, blob(0.56, -0.2, 0.34, 0.36, [0.2, 0.8, 0.4, 0.9, 0.3, 0.7]), c[3], l.paper, 0.85);
  },
  // A pear and an apple
  (p, c, l) => {
    p.oval(0.02, 0.5, 0.82, 0.11, 0, lerpColor(l.paper, l.ink, 0.2));
    wash(p, [[-0.34, -0.5], [-0.18, -0.26], [0.02, 0.14], [-0.1, 0.46], [-0.5, 0.48], [-0.68, 0.16], [-0.5, -0.24]], c[1], l.paper, 0.85);
    wash(p, [[0.38, -0.04], [0.62, -0.1], [0.8, 0.14], [0.66, 0.46], [0.4, 0.48], [0.14, 0.46], [0.02, 0.18], [0.14, -0.08]], c[0], l.paper, 0.9);
    p.line([[-0.34, -0.5], [-0.28, -0.66]], l.ink, 0.05);
    p.line([[0.38, -0.02], [0.44, -0.24]], l.ink, 0.05);
    p.oval(0.6, -0.26, 0.15, 0.07, -0.4, c[3]);
  },
  // Moon over hills
  (p, c, l) => {
    p.fill(box(-1, -0.75, 1, 0.75), lerpColor(c[2], l.ink, 0.5));
    p.disc(-0.4, -0.3, 0.2, l.paper);
    p.disc(-0.32, -0.34, 0.17, lerpColor(c[2], l.ink, 0.5));
    for (const [x, y] of [[0.1, -0.5], [0.5, -0.36], [0.76, -0.58], [0.3, -0.16], [-0.76, -0.56]]) p.disc(x, y, 0.03, l.paper);
    p.fill(wide(0.12, 0.14, 0.75), lerpColor(c[3], l.ink, 0.35));
    p.fill(wide(0.4, -0.1, 0.75), lerpColor(c[0], l.ink, 0.3));
  },
  // A fish
  (p, c, l) => {
    p.fill(box(-1, -0.75, 1, 0.75), lerpColor(l.paper, c[2], 0.35));
    wash(p, [[-0.66, 0.02], [-0.3, -0.34], [0.2, -0.26], [0.44, 0, 1], [0.8, -0.32, 1], [0.7, 0], [0.8, 0.32, 1], [0.44, 0.04, 1], [0.2, 0.28], [-0.3, 0.36]], c[0], l.paper, 0.9);
    for (const [x, y] of [[-0.14, -0.14], [0.1, -0.1], [-0.02, 0.05], [0.24, 0.04], [-0.16, 0.2], [0.1, 0.18]]) p.disc(x, y, 0.06, c[1]);
    p.disc(-0.44, -0.06, 0.055, l.ink);
    for (const [x, y] of [[-0.8, -0.3], [-0.72, -0.52]]) p.ring(x, y, 0.07, l.paper, 0.035);
  },
];

function drawPicture(p: Pen, kind: number, r: readonly number[], look: Look) {
  p.fill(box(-1.12, -0.86, 1.24, 1.0), look.shade);
  p.form(box(-1.2, -0.95, 1.2, 0.95), look.paper);
  const frame = box(-1, -0.75, 1, 0.75);
  p.fill(frame, lerpColor(look.paper, look.strong[0], 0.08));
  const n = look.strong.length;
  const c = [0, 1, 2, 3].map((i) => look.strong[(Math.floor(r[0] * n) + i) % n]);
  p.clip(frame, () => SCENES[kind](p, c, look));
}

/** A strip of paper with one colour in all its strengths, from pure to nearly nothing. */
function drawStrip(p: Pen, r: readonly number[], look: Look) {
  p.fill(box(-1.22, -0.36, 1.32, 0.52), look.shade);
  p.form([[-1.3, -0.44, 1], [1.24, -0.44, 1], [1.3, -0.2, 1], [1.24, 0.06, 1], [1.3, 0.44, 1], [-1.3, 0.44, 1]], look.paper);
  const color = look.paints[Math.floor(r[0] * 24)];
  const other = look.paints[Math.floor(r[1] * 24)];
  for (let i = 0; i < 6; i++) {
    const x = -1.02 + i * 0.41;
    const t = 1 - i * 0.155;
    if (r[2] < 0.5) wash(p, roundBox(x - 0.17, -0.3, x + 0.17, 0.3, 0.06), r[3] < 0.5 ? color : lerpColor(color, other, i / 5), look.paper, r[3] < 0.5 ? t : 0.8);
    else wash(p, blob(x, 0, 0.18, 0.24, r.slice(4 + i), 8), color, look.paper, t);
  }
}

/** The water glass from above, with the colour of the last brush in it. */
function drawGlass(p: Pen, r: readonly number[], look: Look) {
  const a = look.paints[Math.floor(r[0] * 24)];
  const b = look.paints[Math.floor(r[1] * 24)];
  const water = lerpColor(look.white, a, 0.42);
  p.disc(0.16, 0.2, 1.02, look.shade);
  p.disc(0.3, 0.34, 0.6, withAlpha(water, 0.7));
  p.disc(0, 0, 1, lerpColor(look.white, a, 0.14), p.edge);
  p.disc(0, 0, 0.85, water, lerpColor(a, look.ink, 0.3));
  p.line([[-0.5, 0.3], [-0.2, 0.52], [0.3, 0.4], [0.42, 0.02], [0.1, -0.2], [-0.16, 0.02], [0.04, 0.16]], lerpColor(water, b, 0.55), 0.13);
  p.line([[-0.44, -0.3], [-0.1, -0.52], [0.4, -0.42]], lerpColor(water, b, 0.35), 0.09);
  p.ring(0, 0, 0.92, look.white, 0.09, 3.5, 4.7);
  p.ring(0, 0, 0.72, withAlpha(look.white, 0.8), 0.05, 0.4, 1.2);
}

function drawTube(p: Pen, r: readonly number[], look: Look) {
  const color = look.paints[Math.floor(r[0] * 24)];
  // An empty tube is rolled up from its tail
  const tail = mix(-1.25, -0.1, clamp(look.usedUp * mix(0.6, 1.3, r[8]) - 0.12));
  const high = (x: number) => mix(0.52, 0.36, (x + 1.06) / 1.56);
  const body: Pt[] = [[tail, -0.5, 1], [tail + 0.19, -0.52, 1], [0.5, -0.36], [0.72, -0.2, 1], [0.72, 0.2, 1], [0.5, 0.36], [tail + 0.19, 0.52, 1], [tail, 0.5, 1]];
  p.fill(body.map(([x, y, s]): Pt => [x + 0.1, y + 0.14, s]), look.shade);
  p.fill(blob(1.42, 0.06, 0.3, 0.2, r.slice(1), 8, 0.5), color);
  p.line([[0.95, 0], [1.2, 0.06], [1.4, 0.04]], color, 0.2);
  p.form(body, look.metal);
  p.form(box(0.72, -0.17, 0.95, 0.17), lerpColor(look.metal, look.ink, 0.25));
  const [from, to] = [Math.max(-0.86, tail + 0.2), Math.max(-0.4, tail + 0.3)];
  p.form([[from, -high(from), 1], [0.3, -high(0.3), 1], [0.3, high(0.3), 1], [from, high(from), 1]], look.paper);
  p.fill([[from, -high(from), 1], [to, -high(to), 1], [to, high(to), 1], [from, high(from), 1]], color);
  if (tail < -0.7) for (const y of [-0.12, 0.12]) p.line([[-0.2, y], [0.12, y]], color, 0.07);
  p.line([[tail + 0.21, -0.32], [0.46, -0.24]], withAlpha(look.white, 0.75), 0.07);
  if (tail < -1.1) p.line([[-1.12, -0.5], [-1.12, 0.5]], lerpColor(look.metal, look.ink, 0.4), 0.05);
  else {
    p.form(roundBox(tail - 0.12, -0.56, tail + 0.17, 0.56, 0.08), look.metal);
    p.line([[tail - 0.04, -0.5], [tail - 0.04, 0.5]], lerpColor(look.metal, look.white, 0.6), 0.07);
    p.line([[tail + 0.08, -0.5], [tail + 0.08, 0.5]], lerpColor(look.metal, look.ink, 0.4), 0.05);
  }
}

function splash(p: Pen, x: number, y: number, size: number, color: string, paper: string, r: readonly number[]) {
  wash(p, blob(x, y, size, size * 0.9, r, 9, 0.7), color, paper, 0.75);
  for (let i = 0; i < 4; i++) {
    const [dx, dy] = spoke(r[i] * TAU, size * mix(1.3, 2.1, r[i + 4]));
    p.disc(x + dx, y + dy, size * mix(0.1, 0.24, r[i + 2]), lerpColor(paper, color, 0.8));
  }
}

const [CELL_W, CELL_H] = [0.83, 0.76];

// scheme-mode: semantic — board from the background, every other palette colour becomes a row of paints with mixtures and tints
export const paintBoxPans: PatternGenerator = {
  name: 'paint-box-pans',
  displayName: 'Paint Box Pans',
  description:
    'A watercolour desk from above: open tins with rows of paint pans, some worn down to the metal, mixing wells full of puddles that run together, brushes, a china palette, swatch strips, tubes, water glasses and small finished paintings. Art supplies, studio, painter.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boxSize = getParam(options, paramDefs, 'boxSize');
    const usedUp = getParam(options, paramDefs, 'usedUp');
    const mess = getParam(options, paramDefs, 'mess');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const layoutRand = forkRand(rand);
    const unit = Math.min(width, height) / granularity;
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [shiftX, shiftY, kindRoll, sceneRoll] = rolls(place(0), 4);

    // ── Colours ──
    const { night, pale, ink, strong, hue } = readTones(bg, fgColors);
    const white = lerpColor(pale, '#ffffff', 0.72);
    const paints = Array.from({ length: 24 }, (_, i) => {
      const n = strong.length;
      const [base, next] = [strong[Math.floor((i * n) / 24) % n], strong[(Math.floor((i * n) / 24) + 1) % n]];
      const step = Math.floor((((i * n) / 24) % 1) * 4);
      return [base, lerpColor(base, next, 0.45), lerpColor(base, white, 0.38), lerpColor(base, ink, 0.3)][Math.min(3, step)];
    });
    const look: Look = {
      ink,
      white,
      paper: lerpColor(pale, '#ffffff', 0.5),
      shade: withAlpha(ink, night ? 0.5 : 0.24),
      metal: lerpColor(lerpColor(pale, ink, 0.3), hue(210, 0.4), 0.12),
      wood: lerpColor(hue(28, 0.5), ink, 0.24),
      strong,
      paints,
      usedUp,
      mess,
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const pen = new Pen(ctx, 1 / unit, lerpColor(ink, bg, night ? 0 : 0.08), 0.0013);

    // ── A drawing board with a printed grid ──
    const grid = lerpColor(bg, night ? pale : ink, 0.1);
    const mesh = 0.062;
    for (const [half, along] of [[halfX, 0], [halfY, 1]]) {
      for (let i = Math.floor(-half / mesh); i * mesh < half; i++) {
        if (i % 5 !== 0 && mesh < pen.fine * 9) continue;
        const at = i * mesh;
        pen.line(along ? [[-halfX, at], [halfX, at]] : [[at, -halfY], [at, halfY]], grid, i % 5 === 0 ? 0.0032 : 0.0014);
      }
    }

    // ── Where the boxes lie ──
    const scale = 0.56 * boxSize;
    const [cellW, cellH] = [CELL_W, CELL_H].map((size) => size * mix(0.9, 1.12, (boxSize - 0.75) / 0.5));
    const boxAt = (col: number, row: number) => {
      const r = rolls(place(1, col, row), 6);
      const kind = wrapIndex(col * 2 + row * 3 + Math.floor(kindRoll * 5), 5);
      return {
        x: (col + shiftX + (row & 1) * 0.5) * cellW + (r[0] - 0.5) * 0.07,
        y: (row + shiftY) * cellH + (r[1] - 0.5) * 0.07,
        turn: (r[2] - 0.5) * 0.62 + (r[3] < 0.22 ? Math.PI : 0),
        kind,
        start: Math.floor(r[4] * 24),
        size: scale * (kind === 4 ? 0.8 : 1),
      };
    };
    const around = (x: number, y: number) => {
      const row = Math.round(y / cellH - shiftY);
      return [-1, 0, 1].flatMap((j) => {
        const col = Math.round(x / cellW - shiftX - ((row + j) & 1) * 0.5);
        return [-1, 0, 1].map((i) => boxAt(col + i, row + j));
      });
    };
    /** How far a point is from the nearest box. */
    const clear = (x: number, y: number) =>
      Math.min(
        ...around(x, y).map((b) => {
          const [dx, dy] = [x - b.x, y - b.y];
          if (b.kind === 4) return Math.hypot(dx, dy) - b.size * 0.5;
          const [u, v] = [Math.abs(dx * Math.cos(b.turn) + dy * Math.sin(b.turn)), Math.abs(dy * Math.cos(b.turn) - dx * Math.sin(b.turn))];
          return Math.hypot(Math.max(0, u - b.size * 0.5), Math.max(0, v - b.size * 0.45));
        }),
      );

    const things = tossLayout(layoutRand, {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [
        { radius: 0.105, fill: 1, jitter: 0.08 },
        { radius: 0.058, fill: 1, jitter: 0.12 },
        { radius: 0.026, fill: 0.9, jitter: 0.3 },
      ],
      accept: (px, py, pr) => clear((px - width / 2) / unit, (py - height / 2) / unit) > (pr / unit) * 0.86,
    });
    things.sort((a, b) => b.tier - a.tier || a.y - b.y || a.x - b.x);
    for (const item of things) {
      const [x, y, size] = [(item.x - width / 2) / unit, (item.y - height / 2) / unit, item.r / unit];
      if (size < pen.fine * 2) continue;
      const r = rolls(item.rand, 18);
      const lean = (r[1] - 0.5) * 0.9;
      const paint = paints[Math.floor(r[2] * 24)];
      if (item.tier === 0) {
        if (r[0] < 0.56) pen.in(x, y, size * 0.76, size * 0.76, lean, (p) => drawPicture(p, wrapIndex(Math.floor(r[3] * 8 + sceneRoll * 8), 8), r.slice(4), look));
        else if (r[0] < 0.8) {
          pen.in(x, y, size * 0.8, size * 0.8, 0, (p) => drawGlass(p, r.slice(3), look));
          const a = r[4] * TAU;
          brushAt(pen, x - Math.cos(a) * size * 0.3, y - Math.sin(a) * size * 0.3, a, 0.27, 0.011, paint, strong[Math.floor(r[5] * strong.length)], look);
        } else pen.in(x, y, size * 0.72, size * 0.72, item.rotation, (p) => drawTube(p, r.slice(3), look));
      } else if (item.tier === 1) {
        if (r[0] < 0.45) pen.in(x, y, size * 0.8, size * 0.8, lean * 2, (p) => drawStrip(p, r.slice(3), look));
        else if (r[0] < 0.75) {
          pen.in(x + 0.008, y + 0.01, size * 0.66, size * 0.66, lean, (p) => p.fill(roundBox(-1, -1, 1, 1, 0.2), look.shade));
          pen.in(x, y, size * 0.66, size * 0.66, lean, (p) => drawPan(p, paint, clamp(usedUp * mix(0.3, 1.6, r[4])), paints[Math.floor(r[5] * 24)], r.slice(4), look));
        } else pen.in(x, y, size * 0.72, size * 0.72, item.rotation, (p) => drawTube(p, r.slice(3), look));
      } else if (r[0] < mess) splash(pen, x, y, size * 0.6, paint, night ? lerpColor(bg, white, 0.12) : bg, r.slice(3));
    }

    // ── The boxes, each with a brush that has just been put down ──
    for (let row = Math.floor((-halfY - 0.5) / cellH - shiftY); (row + shiftY) * cellH < halfY + 0.5; row++) {
      for (let col = Math.floor((-halfX - 0.5) / cellW - shiftX) - 1; (col + shiftX) * cellW < halfX + 0.5; col++) {
        const b = boxAt(col, row);
        const r = rolls(place(2, col, row), 61);
        if (Math.abs(b.x) > halfX + 0.7 || Math.abs(b.y) > halfY + 0.7) continue;
        const tin = strong[(b.start + col) % strong.length] ?? strong[0];
        pen.in(b.x, b.y, b.size, b.size, b.turn, (p) => {
          if (b.kind === 4) drawChina(p, r, b.start, look);
          else drawTin(p, b.kind % 2 ? 3 : 2, r, b.start, look, lerpColor(tin, ink, 0.3));
        });
        const spots = Math.round(mess * 5);
        for (let i = 0; i < spots; i++) {
          const [dx, dy] = [(r[20 + i] - 0.5) * 0.9 * b.size, (r[26 + i] - 0.5) * 0.8 * b.size];
          pen.disc(b.x + dx, b.y + dy, mix(0.003, 0.0085, r[32 + i]), withAlpha(paints[(b.start + i * 7) % 24], 0.85));
        }
        const [c, s] = [Math.cos(b.turn), Math.sin(b.turn)];
        const [u, v] = b.kind === 4 ? [0.05, 0.02] : [(r[40] - 0.5) * 0.5, -0.22];
        const a = b.turn + (r[41] < 0.5 ? -0.5 : Math.PI + 0.5) + (r[42] - 0.5) * 0.7;
        brushAt(pen, b.x + (u * c - v * s) * b.size, b.y + (u * s + v * c) * b.size, a, 0.42, 0.0145, paints[(b.start + Math.floor(r[43] * 24)) % 24], strong[Math.floor(r[44] * strong.length)], look);
      }
    }
    ctx.restore();
  },
};
