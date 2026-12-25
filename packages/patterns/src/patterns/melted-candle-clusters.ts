import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'candleSize', label: 'Candle Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'melted', label: 'Melted', min: 0.15, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'lights', label: 'Lights', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
/** A point of an outline. A third value of 1 makes a sharp corner. */
type Pt = readonly [number, number, 1?];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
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
  tube(points: readonly Pt[], color: string, wide: number, edge = this.edge) {
    this.line(points, edge, wide + this.rim * 2);
    this.line(points, color, wide);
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
  wall: string;
  fire: string;
  ember: string;
  glow: string;
  spark: string;
  brass: string;
  glass: string;
  wood: string;
  wax: string[];
  covers: string[];
  melted: number;
  lights: number;
  /** Which way the draught blows, from -1 to 1. */
  draught: number;
}
interface Candle {
  x: number;
  /** Where it stands. */
  y: number;
  /** Half its width. */
  half: number;
  tall: number;
  color: string;
  lit: boolean;
  r: readonly number[];
  twisted?: boolean;
}

const shadeOf = (look: Look, color: string, t: number) => lerpColor(color, look.wall, t);

/** A run of wax: wide where it leaves the rim, thin on its way, with a heavy drop at the end. */
function drip(p: Pen, x: number, y: number, long: number, wide: number, color: string, light: string) {
  const w = wide / 2;
  const reach = Math.max(long, w * 2.2);
  const points: Pt[] = [[x - w * 1.5, y], [x - w * 0.8, y + reach * 0.24], [x - w * 0.66, y + reach * 0.62], [x - w, y + reach - w * 0.9], [x, y + reach], [x + w, y + reach - w * 0.9], [x + w * 0.66, y + reach * 0.62], [x + w * 0.8, y + reach * 0.24], [x + w * 1.5, y]];
  p.line(points, p.edge, p.rim * 2);
  p.fill(points, color);
  if (wide < p.fine * 3) return;
  p.line([[x - w * 0.3, y + reach * 0.12], [x - w * 0.26, y + reach * 0.7]], light, w * 0.34);
  p.oval(x - w * 0.3, y + reach - w * 0.95, w * 0.26, w * 0.4, 0, light);
}

function drawFlame(p: Pen, x: number, y: number, tall: number, lean: number, look: Look) {
  const shape = (k: number, wide: number, up = 0): Pt[] => {
    const h = tall * k;
    const at = (u: number, t: number, sharp?: 1): Pt => [x + u * tall * wide + (lean * h * h * t * t * 0.5) / tall, y - up * tall - h * t, sharp];
    return [at(0, 0), at(-0.24, 0.16), at(-0.25, 0.42), at(-0.12, 0.74), at(0.02, 1, 1), at(0.14, 0.7), at(0.26, 0.4), at(0.22, 0.14)];
  };
  p.fill(shape(1.06, 1.12, -0.05), look.fire);
  p.fill(shape(0.84, 0.88), look.glow);
  p.fill(shape(0.56, 0.62, 0.06), look.spark);
  p.line([[x, y + tall * 0.06], [x + lean * tall * 0.02, y - tall * 0.2]], look.ink, tall * 0.055);
}

function drawHalo(p: Pen, x: number, y: number, size: number, look: Look, strength: number) {
  const { ctx } = p;
  const light = ctx.createRadialGradient(x, y, 0, x, y, size);
  light.addColorStop(0, withAlpha(look.glow, 0.58 * strength));
  light.addColorStop(0.22, withAlpha(look.fire, 0.27 * strength));
  light.addColorStop(0.55, withAlpha(look.ember, 0.09 * strength));
  light.addColorStop(1, withAlpha(look.ember, 0));
  ctx.fillStyle = light;
  ctx.fillRect(x - size, y - size, size * 2, size * 2);
}

function drawCandle(p: Pen, look: Look, c: Candle) {
  const { ctx } = p;
  const { x, y, half: w, tall, color, r } = c;
  const top = y - tall;
  const warm = c.lit ? lerpColor(color, look.glow, 0.5) : lerpColor(color, look.white, 0.12);
  const dull = shadeOf(look, color, 0.42);
  const sag = w * 0.16 * look.melted;
  const body: Pt[] = [[x - w, top, 1], [x - w * 0.96 - sag * r[0], mix(top, y, 0.3)], [x - w * 1.02 - sag * r[1], mix(top, y, 0.65)], [x - w * 1.12 - sag, y - 0.004], [x, y + w * 0.3], [x + w * 1.12 + sag, y - 0.004], [x + w * 1.02 + sag * r[2], mix(top, y, 0.65)], [x + w * 0.96 + sag * r[3], mix(top, y, 0.3)], [x + w, top, 1]];
  const detail = w > p.fine * 4;
  p.line(body, p.edge, p.rim * 2, true);
  p.clip(body, () => {
    const light = ctx.createLinearGradient(0, top, 0, y);
    light.addColorStop(0, warm);
    light.addColorStop(clamp((w * 1.5) / tall, 0.08, 0.4), lerpColor(color, warm, 0.4));
    light.addColorStop(clamp((w * 4) / tall, 0.3, 0.85), color);
    light.addColorStop(1, dull);
    ctx.fillStyle = light;
    ctx.fillRect(x - w * 1.6, top - 0.01, w * 3.2, tall + w);
    if (c.twisted) for (let k = -1; k * w * 1.1 < tall; k++) p.line([[x - w * 1.2, top + k * w * 1.1 + w * 0.7], [x, top + k * w * 1.1 + w * 0.35], [x + w * 1.2, top + k * w * 1.1 - w * 0.5]], withAlpha(look.ink, 0.32), w * 0.2);
    p.fill([[x + w * 0.42, top - 0.01, 1], [x + w * 1.6, top - 0.01, 1], [x + w * 1.6, y + w, 1], [x + w * 0.56, y + w, 1]], withAlpha(look.ink, 0.2));
    if (detail) p.line([[x - w * 0.62, top + w * 0.5], [x - w * 0.66, mix(top, y, 0.8)]], withAlpha(look.white, 0.3), w * 0.16);
  });
  // Wax that ran down: old runs first, fresh ones over them
  const runs = Math.round(mix(2, 7, look.melted) * clamp(w / 0.03, 0.6, 1.4));
  for (const fresh of [0, 1]) {
    for (let i = fresh; i < runs; i += 2) {
      const u = -1 + (2 * (i + 0.5)) / runs + (r[(i + 4) % r.length] - 0.5) * 0.24;
      const long = tall * clamp(look.melted * mix(0.45, 1.25, r[(i * 3 + 5) % r.length]) - fresh * 0.18, 0.1, 0.98);
      const lit = lerpColor(color, warm, fresh ? 0.62 : 0.2);
      drip(p, x + u * w * 0.98, top + w * 0.16 * Math.sqrt(Math.max(0, 1 - u * u)), long, w * mix(0.34, 0.5, r[(i + 9) % r.length]), fresh ? lit : shadeOf(look, lit, 0.14), lerpColor(lit, look.white, 0.5));
    }
  }
  // A mound of cold wax at the foot
  if (look.melted > 0.25) {
    const m = w * mix(1.15, 1.62, look.melted);
    const mound: Pt[] = [[x - m, y + w * 0.12], [x - m * 0.74, y - w * 0.34], [x - m * 0.42, y - w * 0.12], [x - m * 0.12, y - w * mix(0.3, 0.7, r[6])], [x + m * 0.24, y - w * 0.1], [x + m * 0.62, y - w * 0.42], [x + m, y + w * 0.12], [x + m * 0.5, y + w * 0.36], [x - m * 0.5, y + w * 0.36]];
    p.form(mound, shadeOf(look, color, 0.2));
    if (detail) p.line([[x - m * 0.8, y - w * 0.12], [x - m * 0.68, y - w * 0.24], [x - m * 0.5, y - w * 0.08]], lerpColor(color, look.white, 0.4), w * 0.12);
  }
  // The rim with its lake of clear wax
  const flat = w * 0.3;
  p.oval(x, top, w * 1.03, flat * 1.08, 0, lerpColor(warm, look.white, 0.24), p.edge);
  p.oval(x, top + flat * 0.1, w * 0.8, flat * 0.74, 0, c.lit ? lerpColor(warm, look.fire, 0.34) : lerpColor(color, look.ink, 0.24));
  if (c.lit && detail) p.oval(x + w * 0.26, top + flat * 0.24, w * 0.26, flat * 0.22, 0, look.spark);
  if (c.lit) return;
  p.line([[x, top + flat * 0.2], [x + w * 0.05, top - 0.012], [x + w * 0.2 * look.draught, top - 0.02]], look.ink, 0.0055);
  // A thread of smoke
  if (!detail) return;
  const s = look.draught;
  p.line([[x + 0.004 * s, top - 0.024], [x + 0.016 * s, top - 0.046], [x + 0.006 * s, top - 0.07], [x + 0.034 * s, top - 0.1], [x + 0.026 * s, top - 0.13]], withAlpha(look.white, 0.42), 0.0045);
}

const flameOf = (c: Candle): number => clamp(c.half * 2.5, 0.05, 0.085) * mix(0.85, 1.2, c.r[8]);

// ── What candles stand on ──

function drawBooks(p: Pen, x: number, y: number, count: number, look: Look, r: readonly number[]): number {
  const thick = 0.032;
  for (let i = 0; i < count; i++) {
    const wide = 0.095 - i * 0.008;
    const [bx, by] = [x + (r[i] - 0.5) * 0.024, y - i * thick];
    const cover = pick(look.covers, r[i + 3]);
    p.form([[bx - wide, by - thick, 1], [bx + wide, by - thick, 1], [bx + wide, by, 1], [bx - wide, by, 1], [bx - wide - 0.008, by - thick / 2]], cover);
    p.fill(box(bx - wide * 0.86, by - thick * 0.8, bx + wide, by - thick * 0.2), lerpColor(look.white, look.fire, 0.22));
    for (const k of [0.4, 0.6]) p.line([[bx - wide * 0.8, by - thick * k], [bx + wide * 0.96, by - thick * k]], lerpColor(look.white, look.ink, 0.45), 0.0012);
    p.line([[bx - wide * 0.94, by - thick * 0.9], [bx + wide * 0.98, by - thick * 0.9]], lerpColor(cover, look.glow, 0.4), 0.003);
  }
  return y - count * thick;
}

function drawBottle(p: Pen, x: number, y: number, size: number, look: Look): number {
  const at = (u: number, v: number, s?: 1): Pt => [x + u * size, y - v * size, s];
  const half: Pt[] = [at(0.29, 0, 1), at(0.31, 0.1), at(0.31, 0.62), at(0.24, 0.8), at(0.12, 0.94), at(0.105, 1.2), at(0.13, 1.22, 1), at(0.13, 1.3, 1)];
  const outline = [...half, ...half.map(([a, b, s]): Pt => [2 * x - a, b, s]).reverse()];
  p.form(outline, look.glass);
  p.clip(outline, () => {
    p.fill([at(0.12, 0), at(0.16, 0.7), at(0.02, 1.0), at(0.06, 1.4), at(0.4, 1.4), at(0.4, 0)], withAlpha(look.ink, 0.3));
    p.line([at(-0.21, 0.1), at(-0.21, 0.62), at(-0.12, 0.84)], lerpColor(look.glass, look.white, 0.55), size * 0.045);
  });
  p.form([at(-0.24, 0.14, 1), at(0.24, 0.14, 1), at(0.24, 0.46, 1), at(-0.24, 0.46, 1)], lerpColor(look.white, look.fire, 0.24));
  p.line([at(-0.19, 0.19, 1), at(0.19, 0.19, 1), at(0.19, 0.41, 1), at(-0.19, 0.41, 1)], look.covers[0], size * 0.014, true);
  p.oval(x, y - 0.3 * size, size * 0.085, size * 0.07, 0, look.covers[0]);
  return y - 1.28 * size;
}

/** A brass foot with a cup on top; three cups when it is a branched one. */
function drawStick(p: Pen, x: number, y: number, tall: number, arms: number, look: Look): [number, number][] {
  const { brass } = look;
  const shine = lerpColor(brass, look.white, 0.55);
  const dark = lerpColor(brass, look.ink, 0.4);
  p.form([[x - 0.052, y + 0.004, 1], [x - 0.05, y - 0.012], [x - 0.014, y - 0.03], [x + 0.014, y - 0.03], [x + 0.05, y - 0.012], [x + 0.052, y + 0.004, 1]], brass);
  p.line([[x - 0.036, y - 0.012], [x - 0.012, y - 0.022]], shine, 0.0045);
  p.tube([[x, y - 0.025], [x, y - tall]], brass, 0.015);
  p.line([[x - 0.003, y - 0.03], [x - 0.003, y - tall]], shine, 0.0035);
  for (const [t, s] of [[0.3, 0.016], [0.52, 0.021], [0.72, 0.014]]) {
    p.disc(x, y - tall * t, s, brass, p.edge);
    p.disc(x - s * 0.3, y - tall * t - s * 0.3, s * 0.34, shine);
  }
  const tops: [number, number][] = [[x, y - tall]];
  if (arms > 0) for (const k of [-1, 1]) {
    p.tube([[x, y - tall * 0.55], [x + k * 0.04, y - tall * 0.4], [x + k * 0.092, y - tall * 0.5], [x + k * 0.096, y - tall * 0.82]], brass, 0.012);
    p.line([[x + k * 0.016, y - tall * 0.48], [x + k * 0.045, y - tall * 0.42], [x + k * 0.086, y - tall * 0.52]], shine, 0.003);
    tops.push([x + k * 0.096, y - tall * 0.82]);
  }
  for (const [cx, cy] of tops) {
    p.form([[cx - 0.036, cy - 0.004, 1], [cx + 0.036, cy - 0.004, 1], [cx + 0.02, cy + 0.012], [cx, cy + 0.017], [cx - 0.02, cy + 0.012]], brass);
    p.fill([[cx + 0.01, cy, 1], [cx + 0.034, cy, 1], [cx + 0.016, cy + 0.012]], dark);
  }
  return tops.map(([cx, cy]) => [cx, cy - 0.002]);
}

function drawSaucer(p: Pen, x: number, y: number, look: Look, color: string) {
  p.ring(x + 0.098, y - 0.018, 0.022, p.edge, 0.012 + p.rim * 2);
  p.ring(x + 0.098, y - 0.018, 0.022, color, 0.012);
  p.form([[x - 0.09, y - 0.016, 1], [x + 0.09, y - 0.016, 1], [x + 0.06, y + 0.008], [x, y + 0.012], [x - 0.06, y + 0.008]], color);
  p.oval(x, y - 0.016, 0.088, 0.013, 0, lerpColor(color, look.white, 0.3), p.edge);
  p.oval(x, y - 0.014, 0.07, 0.008, 0, lerpColor(color, look.ink, 0.25));
}

function drawJar(p: Pen, x: number, y: number, look: Look, color: string, lit: boolean, lean: number, half: number) {
  const { ctx } = p;
  const tall = half * 2.3;
  const jar: Pt[] = [[x - half, y - tall, 1], [x - half * 1.04, y - tall * 0.5], [x - half * 0.94, y, 1], [x + half * 0.94, y, 1], [x + half * 1.04, y - tall * 0.5], [x + half, y - tall, 1]];
  p.form(jar, lerpColor(look.wall, color, 0.3));
  p.clip(jar, () => {
    const light = ctx.createLinearGradient(0, y - tall * 0.6, 0, y);
    light.addColorStop(0, lit ? lerpColor(color, look.glow, 0.7) : lerpColor(color, look.white, 0.2));
    light.addColorStop(1, shadeOf(look, color, 0.3));
    ctx.fillStyle = light;
    ctx.fillRect(x - half * 1.2, y - tall * 0.52, half * 2.4, tall * 0.6);
    p.oval(x, y - tall * 0.52, half * 0.98, half * 0.17, 0, lit ? look.glow : lerpColor(color, look.white, 0.3));
  });
  if (lit) drawFlame(p, x, y - tall * 0.5, half * 1.05, lean * 0.4, look);
  p.line([[x - half * 0.72, y - tall * 0.9], [x - half * 0.74, y - tall * 0.16]], withAlpha(look.white, 0.6), half * 0.13);
  p.line([[x + half * 0.76, y - tall * 0.8], [x + half * 0.76, y - tall * 0.5]], withAlpha(look.white, 0.4), half * 0.08);
  p.oval(x, y - tall, half * 1.02, half * 0.18, 0, withAlpha(look.white, 0.34), p.edge);
}

function drawMoth(p: Pen, x: number, y: number, size: number, turn: number, color: string, look: Look) {
  p.in(x, y, size, size, turn, (q) => {
    const light = lerpColor(color, look.white, 0.5);
    for (const k of [-1, 1]) {
      q.form([[0, -0.1, 1], [k * 0.5, -0.62], [k * 1.05, -0.62, 1], [k * 0.86, -0.02], [k * 0.3, 0.16]], light);
      q.form([[0, 0.05, 1], [k * 0.4, 0.06], [k * 0.7, 0.4], [k * 0.4, 0.72], [k * 0.08, 0.4]], lerpColor(color, look.white, 0.26));
      if (q.fine > 0.2) continue;
      q.disc(k * 0.62, -0.32, 0.13, look.ink);
      q.disc(k * 0.62, -0.32, 0.06, look.glow);
      q.line([[k * 0.36, -0.42], [k * 0.5, -0.12], [k * 0.44, 0.06]], lerpColor(color, look.ink, 0.3), 0.06);
      q.line([[k * 0.04, -0.34], [k * 0.16, -0.66], [k * 0.36, -0.82]], look.white, 0.05);
    }
    q.oval(0, 0.06, 0.13, 0.46, 0, lerpColor(color, look.ink, 0.35), q.edge);
    q.oval(0, -0.26, 0.15, 0.16, 0, look.white);
  });
}

function drawMatches(p: Pen, x: number, y: number, look: Look, r: readonly number[]) {
  const cover = pick(look.covers, r[0]);
  p.form([[x - 0.042, y - 0.024, 1], [x + 0.03, y - 0.024, 1], [x + 0.044, y - 0.034, 1], [x - 0.028, y - 0.034, 1]], lerpColor(cover, look.white, 0.4));
  p.form(box(x - 0.042, y - 0.024, x + 0.03, y), cover);
  p.fill(box(x - 0.036, y - 0.016, x + 0.024, y - 0.007), lerpColor(cover, look.ink, 0.55));
  p.fill([[x + 0.03, y - 0.024, 1], [x + 0.044, y - 0.034, 1], [x + 0.044, y - 0.01, 1], [x + 0.03, y, 1]], lerpColor(cover, look.ink, 0.35));
  for (let i = 0; i < 2; i++) {
    const [mx, my] = [x + 0.06 + i * 0.012, y + 0.002 + i * 0.007];
    const [dx, dy] = spoke(-0.25 + r[i + 1] * 0.5, 0.05);
    p.line([[mx, my], [mx + dx, my + dy]], lerpColor(look.white, look.fire, 0.3), 0.005);
    p.disc(mx + dx, my + dy, 0.0055, i ? look.ink : look.fire);
  }
}

const ROW = 0.64;
const CELL = 0.6;

// scheme-mode: semantic — dusk on every palette: the wall is the darkest colour, flames the warmest, wax takes the others
export const meltedCandleClusters: PatternGenerator = {
  name: 'melted-candle-clusters',
  displayName: 'Melted Candle Clusters',
  description:
    'Crowded ledges of half-melted candles glowing in the dusk: pillars, tapers and stubs with wax drips over older drips, curtains and pools, set on bottles, saucers, brass holders and old books. Flames lean in the draught and moths circle. Cozy, gothic, cellar, warm light.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const candleSize = getParam(options, paramDefs, 'candleSize');
    const melted = getParam(options, paramDefs, 'melted');
    const lights = getParam(options, paramDefs, 'lights');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const unit = Math.min(width, height) / granularity;
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [shiftX, shiftY, blow, heroRoll, waxRoll] = rolls(place(0), 5);

    // ── Colours ──
    const { night, pale, ink, strong, hue } = readTones(bg, fgColors);
    const white = lerpColor(pale, '#ffffff', 0.4);
    const fire = hue(30, 0.5);
    const glow = lerpColor(hue(46, 0.72), white, 0.36);
    const cool = hue(270, 0.05, [fire]);
    const wall = night ? lerpColor(bg, cool, 0.12) : lerpColor(ink, cool, 0.2);
    const readable = (color: string) => {
      let tone = color;
      for (let i = 0; i < 6 && contrastRatio(tone, wall) < 2.6; i++) tone = lerpColor(tone, white, 0.18);
      return tone;
    };
    const look: Look = {
      ink,
      white,
      wall,
      fire,
      ember: lerpColor(fire, hue(8, 0.4), 0.45),
      glow,
      spark: lerpColor(glow, '#ffffff', 0.75),
      brass: lerpColor(hue(42, 0.55), ink, 0.12),
      glass: lerpColor(hue(135, 0.2, [fire]), ink, 0.32),
      wood: lerpColor(lerpColor(hue(20, 0.2), ink, 0.45), wall, 0.2),
      wax: [lerpColor(white, fire, 0.14), ...strong.map(readable), lerpColor(white, fire, 0.05)],
      covers: strong.map((color) => lerpColor(color, ink, 0.24)),
      melted,
      lights,
      draught: blow < 0.5 ? -1 : 1,
    };

    ctx.save();
    ctx.fillStyle = wall;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const pen = new Pen(ctx, 1 / unit, lerpColor(ink, wall, 0.15), 0.0013);
    const wide = CELL * mix(0.88, 1.16, clamp((candleSize - 0.75) / 0.55));

    // ── Bricks that catch the light ──
    const line = lerpColor(wall, fire, 0.16);
    const course = ROW / 8;
    for (let j = Math.floor(-halfY / course) - 9; (j + shiftY * 8) * course < halfY; j++) {
      const y = (j + shiftY * 8) * course;
      pen.line([[-halfX - 0.1, y], [halfX + 0.1, y]], line, 0.0022);
      if (pen.fine > 0.006) continue;
      const lead = shiftX * wide + (j & 1) * 0.085;
      for (let k = Math.floor((-halfX - lead) / 0.17) - 1; k * 0.17 + lead < halfX; k++) pen.line([[k * 0.17 + lead, y], [k * 0.17 + lead, y + course]], line, 0.0022);
    }

    for (let row = Math.floor((-halfY - 0.3) / ROW); (row + shiftY - 0.75) * ROW < halfY; row++) {
      const ledge = (row + shiftY) * ROW;
      if (ledge < -halfY - 0.3) continue;
      const offset = (shiftX + (row & 1) * 0.5) * wide;
      const from = Math.floor((-halfX - offset) / wide) - 1;
      const to = Math.ceil((halfX - offset) / wide) + 1;

      // ── Who stands where ──
      const back: Candle[] = [];
      const front: Candle[] = [];
      const stands: (() => void)[] = [];
      const extras: (() => void)[] = [];
      const halos: [number, number, number][] = [];
      const add = (list: Candle[], x: number, y: number, half: number, tall: number, r: readonly number[], more: Partial<Candle> = {}) => {
        const candle: Candle = { x, y, half, tall, color: pick(look.wax, (r[10] + waxRoll) % 1), lit: r[11] < 0.12 + lights * 0.9, r, ...more };
        list.push(candle);
        if (candle.lit) halos.push([x, y - tall - 0.03, flameOf(candle) * 3.4]);
        return candle;
      };
      for (let col = from; col <= to; col++) {
        const x0 = col * wide + offset;
        const stream = place(1, col, row);
        const shrink = (roll: number) => mix(1, mix(0.5, 1, roll), melted);
        const middle = x0 + wide * mix(0.42, 0.58, stream());
        for (let i = 0; i < 5; i++) {
          const r = rolls(stream, 14);
          const slim = r[0] < 0.4;
          const u = (i + 0.5) / 5 - 0.5 + (r[1] - 0.5) * 0.1;
          const half = (slim ? mix(0.015, 0.019, r[2]) : mix(0.03, 0.048, r[2])) * candleSize;
          add(back, middle + u * wide * 0.82, ledge - 0.034, half, mix(slim ? 0.27 : 0.18, slim ? 0.45 : 0.42, r[3]) * (1 - 1.05 * Math.abs(u)) * shrink(r[4]), r, { twisted: slim && r[5] < 0.4 });
        }
        const r = rolls(stream, 30);
        const hx = middle + (r[0] - 0.5) * 0.12;
        const color = pick(look.wax, (r[1] + waxRoll) % 1);
        const kind = wrapIndex(col * 3 + row * 4 + Math.floor(heroRoll * 7), 7);
        const more = rolls(stream, 14);
        if (kind === 0) {
          const size = 0.2 * mix(0.9, 1.1, r[2]);
          stands.push(() => {
            drawBottle(pen, hx, ledge - 0.008, size, look);
            for (let i = 0; i < 9; i++) drip(pen, hx + (i / 8 - 0.5) * size * 0.34, ledge - 0.008 - size * 1.26, size * mix(0.2, 1.1, r[i + 3]) * (0.4 + melted), size * 0.075, shadeOf(look, pick(look.wax, (r[i + 12] + waxRoll) % 1), 0.12), white);
          });
          add(front, hx, ledge - 0.008 - size * 1.26, 0.021, 0.14 * shrink(r[3]) + 0.02, more, { color });
        } else if (kind === 1) {
          const count = 2 + Math.floor(r[2] * 2);
          stands.push(() => drawBooks(pen, hx, ledge - 0.004, count, look, r.slice(4)));
          add(front, hx - 0.03, ledge - 0.006 - count * 0.032, 0.046 * candleSize, 0.16 * shrink(r[3]), more, { color });
          add(front, hx + 0.052, ledge - 0.004 - count * 0.032, 0.026 * candleSize, 0.06, rolls(stream, 14));
        } else if (kind === 2 || kind === 5) {
          const arms = kind === 2 ? 1 : 0;
          const tall = arms ? 0.25 : 0.17;
          stands.push(() => drawStick(pen, hx, ledge, tall, arms, look));
          const tops: [number, number][] = arms ? [[hx - 0.096, ledge - tall * 0.82], [hx + 0.096, ledge - tall * 0.82], [hx, ledge - tall]] : [[hx, ledge - tall]];
          for (const [cx, cy] of tops) add(front, cx, cy - 0.004, 0.0185, (arms ? 0.1 : 0.19) * shrink(r[3]) + 0.025, rolls(stream, 14), { color, twisted: r[4] < 0.4 });
        } else if (kind === 3) {
          stands.push(() => drawSaucer(pen, hx, ledge + 0.002, look, pick(look.covers, r[2])));
          add(front, hx, ledge - 0.012, 0.043 * candleSize, 0.17 * shrink(r[3]), more, { color });
        } else if (kind === 4) {
          const lit = r[5] < 0.12 + lights * 0.9;
          const half = 0.056 * candleSize;
          if (lit) halos.push([hx, ledge - 0.09, 0.26]);
          stands.push(() => drawJar(pen, hx, ledge + 0.002, look, color, lit, look.draught, half));
        } else {
          // The oldest of them all: as wide as a tree and burnt down on one side
          add(front, hx, ledge + 0.002, 0.082 * candleSize, 0.2 * shrink(r[3]), more, { color });
        }
        for (let i = 0; i < 3; i++) {
          const s = rolls(stream, 14);
          add(front, middle + ((i + 0.5) / 3 - 0.5) * wide * 0.8 + (s[1] - 0.5) * 0.1, ledge + 0.009 + s[2] * 0.004, mix(0.024, 0.038, s[3]) * candleSize, mix(0.022, 0.095, s[4]), s);
        }
        const m = rolls(stream, 8);
        if (m[0] < 0.4) extras.push(() => drawMatches(pen, x0 + (m[1] - 0.5) * 0.12, ledge + 0.014, look, m.slice(2)));
        extras.push(() => drawMoth(pen, x0 + m[3] * wide, ledge - mix(0.36, 0.5, m[4]), 0.024, (m[5] - 0.5) * 1.8, pick(strong, m[6]), look));
      }

      // ── Light on the wall, then everything from the back to the front ──
      for (const [x, y, size] of halos) drawHalo(pen, x, y, Math.max(size, 0.2) * mix(0.8, 1.25, lights), look, mix(0.6, 1, lights));
      pen.fill(box(-halfX - 0.1, ledge - 0.045, halfX + 0.1, ledge + 0.02), lerpColor(look.wood, fire, 0.2));
      // Pools of old wax on the ledge; they run over its lip further down
      const curtains = [0, 1, 2].flatMap((layer) =>
        Array.from({ length: to - from + 1 }, (_, i) => {
          const col = from + i;
          const r = rolls(place(2, col, row, layer), 60);
          const step = 0.034;
          const count = layer === 0 ? Math.ceil(wide / step) + 2 : layer === 1 ? 7 + Math.floor(r[1] * 4) : 3 + Math.floor(r[1] * 3);
          const x0 = col * wide + offset + (layer === 0 ? -step : r[0] * (wide - count * step));
          const color = shadeOf(look, pick(look.wax, (r[2] + waxRoll) % 1), [0.4, 0.2, 0.05][layer]);
          const hem: Pt[] = [];
          for (let k = 0; k < count; k++) {
            const x = x0 + (k + 0.5) * step;
            const belly = Math.sin((Math.PI * (k + 0.8)) / (count + 0.6));
            const d = 0.012 + (layer === 0 ? 0.05 + 0.2 * belly : 0.17 * belly) * melted * r[4 + k] ** 1.5;
            const w = step * mix(0.28, 0.42, r[30 + k]);
            const lip = ledge + 0.024;
            hem.push([x - w * 0.8, lip + d * 0.4], [x - w, lip + d - w * 0.5], [x, lip + d + w * 0.4], [x + w, lip + d - w * 0.5], [x + w * 0.8, lip + d * 0.4], [x + step / 2, lip + 0.008 * r[(k * 7) % 60]]);
          }
          const [x1, y1] = [x0 + count * step, ledge + 0.014];
          const sheet: Pt[] = [[x1, y1, 1], [x0, y1, 1]];
          const far = ledge - [0.04, 0.03, 0.006][layer];
          const pool: Pt[] = [[x0, y1 + 0.012, 1], [x0 - 0.012, ledge], [x0 + step, far + 0.006], [mix(x0, x1, 0.35), far], [mix(x0, x1, 0.6), far + 0.008], [x1 - step, far + 0.002], [x1 + 0.012, ledge], [x1, y1 + 0.012, 1]];
          return { sheet, hem, color, pool };
        }),
      );
      for (const { pool, color } of curtains) pen.fill(pool, lerpColor(color, glow, 0.12));
      const show = (list: Candle[]) => {
        for (const c of list) {
          drawCandle(pen, look, c);
          if (!c.lit) continue;
          const tall = flameOf(c);
          const top = c.y - c.tall;
          drawHalo(pen, c.x, top - tall * 0.4, tall * 1.6, look, 0.62);
          drawFlame(pen, c.x, top - tall * 0.02, tall, look.draught * mix(0.25, 1, c.r[12]), look);
        }
      };
      show(back);
      for (const draw of stands) draw();
      show(front.sort((a, b) => a.y - b.y));

      // ── The lip of the ledge and the wax that ran over it ──
      pen.fill(box(-halfX - 0.1, ledge + 0.02, halfX + 0.1, ledge + 0.062), look.wood);
      pen.line([[-halfX - 0.1, ledge + 0.021], [halfX + 0.1, ledge + 0.021]], lerpColor(look.wood, glow, 0.5), 0.004);
      pen.line([[-halfX - 0.1, ledge + 0.062], [halfX + 0.1, ledge + 0.062]], ink, 0.005);
      for (const { sheet, hem, color } of curtains) {
        pen.line(hem, pen.edge, pen.rim * 2);
        pen.fill([...sheet, ...hem], color);
        const shine = lerpColor(color, glow, 0.55);
        if (pen.fine < 0.005) for (let i = 2; i < hem.length; i += 6) {
          const [x, y] = hem[i];
          pen.line([[x - 0.005, ledge + 0.026], [x - 0.004, Math.max(ledge + 0.028, y - 0.022)]], shine, 0.0036);
          pen.oval(x - 0.0035, y - 0.011, 0.0034, 0.0052, 0, shine);
        }
      }
      for (const draw of extras) draw();
    }
    ctx.restore();
  },
};
