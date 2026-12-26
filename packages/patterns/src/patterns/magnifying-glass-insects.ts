import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, hasWarmth, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'glassSize', label: 'Glass Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'magnify', label: 'Magnify', min: 2.8, max: 4.8, step: 0.1, defaultValue: 4 },
  { type: 'slider', key: 'meadow', label: 'Meadow', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const span = (count: number) => Array.from({ length: count }, (_, i) => i);
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Pixels per radius of a glass, which is `share` of the picture's short side. Glasses
 * shrink more slowly than the granularity grows and hardly below `smallest` pixels. The
 * backing scale is taken out here, so the oversample law is `none`.
 */
function unitOf(options: PatternOptions, granularity: number, share: number, smallest: number): number {
  const full = (Math.min(options.width, options.height) / getOversampleScale(options)) * share;
  return Math.max(full / (granularity > 1 ? granularity ** 0.68 : granularity), Math.min(full * 0.85, smallest));
}

interface Look {
  dark: string;
  light: string;
  red: string;
  gold: string;
  blue: string;
  leaf: string;
  hues: readonly string[];
  skins: readonly string[];
}

/** The picture in the glass ends at 1, and this is how far it could be pushed out */
const EDGE = 1.2;
/** Reach of a glass that does not enlarge */
const REACH = (1 - EDGE ** -3) ** (-1 / 3);

/** A round glass of radius 1: `power` times larger in the middle, squeezed at the edge */
interface Lens {
  x: number;
  y: number;
  power: number;
}
function through({ x, y, power }: Lens, px: number, py: number): Dot {
  const far = Math.hypot(px - x, py - y) * power;
  const k = power / (1 + (far / EDGE) ** 3) ** (1 / 3);
  return [x + (px - x) * k, y + (py - y) * k];
}

/** Pixels. What is smaller is left out, because nobody can see it. */
const SPECK = 0.42;

interface Frame {
  x: number;
  y: number;
  size: number;
  turn: number;
  flip: number;
}

/**
 * Draws on the meadow. With a lens every point goes through the glass, so the same
 * drawing serves the true thing and what the glass makes of it.
 */
class Quill {
  readonly cos: number;
  readonly sin: number;
  /** Pixels per unit of the thing */
  readonly pixel: number;
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    readonly unit: number,
    readonly frame: Frame = { x: 0, y: 0, size: 1, turn: 0, flip: 1 },
    readonly lens?: Lens,
  ) {
    this.cos = Math.cos(frame.turn) * frame.size;
    this.sin = Math.sin(frame.turn) * frame.size;
    this.pixel = unit * frame.size * (lens?.power ?? 1);
  }
  private world(x: number, y: number): Dot {
    const { frame, cos, sin } = this;
    const fx = x * frame.flip;
    return [frame.x + fx * cos - y * sin, frame.y + fx * sin + y * cos];
  }
  private spot(x: number, y: number): Dot {
    const at = this.world(x, y);
    return this.lens ? through(this.lens, ...at) : at;
  }
  at(x: number, y: number, size: number, draw: (quill: Quill) => void, turn = 0, mirror = false) {
    const { frame } = this;
    const [wx, wy] = this.world(x, y);
    draw(new Quill(this.ctx, this.look, this.unit, { x: wx, y: wy, size: frame.size * size, turn: frame.turn + turn * frame.flip, flip: frame.flip * (mirror ? -1 : 1) }, this.lens));
  }
  private path(points: readonly Dot[]) {
    this.ctx.beginPath();
    for (const [i, [x, y]] of points.entries()) if (i) this.ctx.lineTo(...this.spot(x, y));
    else this.ctx.moveTo(...this.spot(x, y));
  }
  poly(color: string, points: readonly Dot[]) {
    const cuts = this.lens ? 5 : 1;
    this.path(points.flatMap(([x, y], i) => {
      const [nx, ny] = points[(i + 1) % points.length];
      return span(cuts).map((k): Dot => [mix(x, nx, k / cuts), mix(y, ny, k / cuts)]);
    }));
    this.ctx.fillStyle = color;
    this.ctx.fill();
  }
  box(color: string, x: number, y: number, w: number, h: number) {
    this.poly(color, [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);
  }
  soft(color: string, points: readonly Dot[]) {
    const n = points.length;
    const cuts = this.pixel > 60 ? 7 : this.pixel > 14 ? 4 : 2;
    this.path(points.flatMap((_, i) => {
      const [a, b, c, d] = [-1, 0, 1, 2].map((k) => points[wrapIndex(i + k, n)]);
      return span(cuts).map((k): Dot => {
        const t = k / cuts;
        const part = (j: 0 | 1) => 0.5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t ** 3);
        return [part(0), part(1)];
      });
    }));
    this.ctx.fillStyle = color;
    this.ctx.fill();
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    if (Math.max(rx, ry) * this.pixel < SPECK) return;
    const n = Math.max(6, Math.min(40, Math.round(4 + Math.sqrt(Math.max(rx, ry) * this.pixel) * 3.4)));
    const [c, s] = [Math.cos(turn), Math.sin(turn)];
    this.path(span(n).map((i): Dot => {
      const [px, py] = [Math.cos((i / n) * TAU) * rx, Math.sin((i / n) * TAU) * ry];
      return [x + px * c - py * s, y + px * s + py * c];
    }));
    this.ctx.fillStyle = color;
    this.ctx.fill();
  }
  line(color: string, points: readonly Dot[], width: number) {
    if (width * this.pixel < SPECK) return;
    const { ctx } = this;
    const all: Dot[] = [points[0]];
    for (const i of span(points.length - 1)) {
      const [a, b, c, d] = [Math.max(0, i - 1), i, i + 1, Math.min(points.length - 1, i + 2)].map((k) => points[k]);
      const cuts = points.length === 2 && !this.lens ? 1 : this.pixel > 24 ? 4 : 2;
      for (let k = 1; k <= cuts; k++) {
        const t = k / cuts;
        const part = (j: 0 | 1) => 0.5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t ** 3);
        all.push([part(0), part(1)]);
      }
    }
    this.path(all);
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width * this.frame.size * (this.lens?.power ?? 1), 0.8 / this.unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
  }
}

// ── What lives in the meadow. Everything is about one unit to each side of its middle. ─────────

const eye = (q: Quill, x: number, y: number, r: number, lookX = 0.3, lookY = 0.1) => {
  q.disc(q.look.light, x, y, r);
  q.disc(q.look.dark, x + r * lookX, y + r * lookY, r * 0.52);
};

/** Caught in its underwear, and suddenly as big as a cow */
function ant(q: Quill) {
  const { dark, light, red } = q.look;
  const body = lerpColor(dark, red, 0.24);
  for (const s of [-1, 1]) {
    q.line(dark, [[s * 0.12, -0.02], [s * 0.6, 0.08], [s * 0.72, 0.42]], 0.07);
    q.line(dark, [[s * 0.12, 0.42], [s * 0.36, 0.66], [s * 0.26, 0.93], [s * 0.42, 0.95]], 0.08);
    q.line(dark, [[s * 0.1, -0.72], [s * 0.22, -0.98], [s * 0.46, -0.94]], 0.05);
    q.disc(dark, s * 0.46, -0.94, 0.055);
  }
  q.disc(body, 0, 0.38, 0.4, 0.46);
  q.disc(body, 0, -0.06, 0.22, 0.24);
  // Dotted shorts
  q.soft(light, [[-0.4, 0.34], [0, 0.4], [0.4, 0.34], [0.42, 0.6], [0.3, 0.84], [0.06, 0.76], [0, 0.66], [-0.06, 0.76], [-0.3, 0.84], [-0.42, 0.6]]);
  for (const [x, y] of [[-0.26, 0.5], [0, 0.52], [0.26, 0.5], [-0.16, 0.68], [0.17, 0.68]] as const) q.disc(red, x, y, 0.055);
  q.disc(body, 0, -0.5, 0.38, 0.34);
  for (const s of [-1, 1]) {
    eye(q, s * 0.15, -0.56, 0.115, -0.5, 0.35);
    q.disc(red, s * 0.26, -0.37, 0.1, 0.065);
    // Hands on the cheeks
    q.line(dark, [[s * 0.18, -0.08], [s * 0.5, -0.14], [s * 0.34, -0.34]], 0.07);
  }
  q.line(light, [[-0.08, -0.31], [-0.03, -0.34], [0.03, -0.3], [0.09, -0.34]], 0.035);
  for (const [x, y] of [[-0.62, -0.62], [0.62, -0.6], [0.7, -0.36]] as const) q.soft(q.look.blue, [[x, y - 0.08], [x + 0.05, y + 0.03], [x, y + 0.07], [x - 0.05, y + 0.03]]);
}

/** Petals are the stands, the middle is the pitch */
function daisy(q: Quill) {
  const { dark, light, gold, red, blue, leaf } = q.look;
  for (const i of span(13)) {
    const a = (i / 13) * TAU;
    q.disc(lerpColor(light, dark, 0.26), Math.cos(a) * 0.68, Math.sin(a) * 0.68 + 0.03, 0.34, 0.17, a);
    q.disc(light, Math.cos(a) * 0.68, Math.sin(a) * 0.68, 0.32, 0.145, a);
  }
  if (q.pixel > 50) for (const i of span(13)) for (const k of span(7)) {
    // The crowd, two in each row
    const a = (i / 13) * TAU + (k % 2 ? 0.085 : -0.085) * (k === 6 ? 0 : 1);
    const r = 0.55 + Math.floor(k / 2) * 0.125;
    q.disc([red, blue, dark, leaf][(i * 3 + k) % 4], Math.cos(a) * r, Math.sin(a) * r, 0.034);
  }
  q.disc(lerpColor(gold, dark, 0.3), 0, 0.02, 0.46);
  q.disc(gold, 0, 0, 0.44);
  if (q.pixel < 50) return;
  q.line(light, [[-0.32, -0.22], [0.32, -0.22], [0.32, 0.22], [-0.32, 0.22], [-0.32, -0.22]].flatMap(([x, y]): Dot[] => [[x, y], [x, y]]), 0.022);
  q.line(light, [[0, -0.22], [0, 0.22]], 0.02);
  q.line(light, span(13).map((i): Dot => [Math.cos((i / 12) * TAU) * 0.085, Math.sin((i / 12) * TAU) * 0.085]), 0.018);
  for (const s of [-1, 1]) q.line(light, [[s * 0.32, -0.08], [s * 0.32, -0.08], [s * 0.42, -0.08], [s * 0.42, -0.08], [s * 0.42, 0.08], [s * 0.42, 0.08], [s * 0.32, 0.08]], 0.02);
  for (const [i, [x, y]] of ([[-0.2, -0.1], [-0.12, 0.12], [0.05, -0.12], [0.18, 0.08], [0.23, -0.1], [-0.25, 0.08]] as const).entries()) {
    const shirt = i % 2 ? red : blue;
    q.line(dark, [[x - 0.02, y + 0.07], [x, y], [x + 0.03, y + 0.065]], 0.02);
    q.line(shirt, [[x, y - 0.035], [x, y + 0.02]], 0.05);
    q.disc(dark, x, y - 0.085, 0.028);
  }
  q.disc(light, 0.09, 0.03, 0.026);
}

/** Seen from above, with a ship on its back that it does not regret */
function beetle(q: Quill) {
  const { dark, light, red, gold, blue } = q.look;
  for (const s of [-1, 1]) {
    for (const [y, out] of [[-0.3, -0.62], [0.1, 0.14], [0.45, 0.86]] as const) q.line(dark, [[s * 0.4, y], [s * 0.76, mix(y, out, 0.5)], [s * 0.88, out]], 0.085);
    q.line(dark, [[s * 0.12, -0.8], [s * 0.26, -0.98], [s * 0.5, -0.9]], 0.05);
  }
  q.disc(dark, 0, -0.68, 0.27, 0.2);
  for (const s of [-1, 1]) eye(q, s * 0.15, -0.76, 0.085, 0, -0.4);
  q.disc(lerpColor(red, dark, 0.45), 0, -0.45, 0.43, 0.2);
  q.disc(lerpColor(red, dark, 0.35), 0, 0.22, 0.61, 0.69);
  q.disc(red, 0, 0.19, 0.58, 0.66);
  q.line(dark, [[0, -0.44], [0, -0.22]], 0.035);
  // The tattoo
  q.poly(dark, [[-0.36, 0.38], [0.36, 0.38], [0.24, 0.56], [-0.26, 0.56]]);
  q.line(dark, [[0, 0.4], [0, -0.2]], 0.04);
  q.poly(light, [[-0.04, -0.14], [-0.04, 0.31], [-0.34, 0.31]]);
  q.poly(gold, [[0.04, -0.2], [0.04, 0.31], [0.36, 0.31]]);
  q.line(blue, [[-0.4, 0.64], [-0.26, 0.6], [-0.13, 0.66], [0, 0.6], [0.13, 0.66], [0.26, 0.6], [0.4, 0.64]], 0.05);
  q.line(light, [[-0.38, -0.12], [-0.3, -0.22], [-0.24, -0.14], [-0.17, -0.23], [-0.11, -0.16]], 0.03);
}

/** Its house has a lamp on, and a letter box */
function snail(q: Quill) {
  const { dark, light, red, gold, leaf } = q.look;
  const skin = lerpColor(gold, light, 0.4);
  const deep = lerpColor(skin, dark, 0.62);
  q.soft(deep, [[-0.95, 0.72], [-0.5, 0.42], [0.42, 0.42], [0.5, -0.1], [0.76, -0.24], [0.96, -0.02], [0.9, 0.5], [0.62, 0.78], [-0.3, 0.8]]);
  q.soft(skin, [[-0.84, 0.7], [-0.46, 0.5], [0.48, 0.5], [0.57, -0.04], [0.76, -0.17], [0.89, 0], [0.82, 0.46], [0.58, 0.71], [-0.3, 0.73]]);
  for (const [x, tip] of [[0.66, 0.58], [0.82, 0.92]] as const) {
    q.line(deep, [[x, -0.12], [mix(x, tip, 0.6), -0.36], [tip, -0.5]], 0.055);
    eye(q, tip, -0.55, 0.1);
  }
  q.line(dark, [[0.68, 0.14], [0.77, 0.2], [0.86, 0.13]], 0.04);
  q.disc(lerpColor(red, dark, 0.45), -0.16, 0.02, 0.62, 0.6);
  q.disc(red, -0.18, 0, 0.57, 0.55);
  q.line(lerpColor(red, light, 0.5), span(17).map((i): Dot => [-0.18 + Math.cos(i * 0.42 + 0.9) * (0.5 - i * 0.004), Math.sin(i * 0.42 + 0.9) * (0.48 - i * 0.004)]), 0.045);
  // Chimney, window, door
  q.box(dark, -0.52, -0.78, 0.18, 0.34);
  q.disc(light, -0.34, -0.9, 0.09);
  q.disc(light, -0.18, -0.97, 0.065);
  q.disc(dark, -0.3, -0.12, 0.2);
  q.disc(gold, -0.3, -0.12, 0.155);
  q.line(dark, [[-0.3, -0.27], [-0.3, 0.03]], 0.03);
  q.line(dark, [[-0.45, -0.12], [-0.15, -0.12]], 0.03);
  q.soft(leaf, [[0, 0.5], [-0.01, 0.1], [0.12, -0.02], [0.25, 0.1], [0.24, 0.5]]);
  q.disc(light, 0.18, 0.28, 0.03);
}

/** Two shoes done, ten to go */
function caterpillar(q: Quill) {
  const { dark, light, red, gold, leaf, blue } = q.look;
  const green = lerpColor(leaf, light, 0.15);
  const deep = lerpColor(leaf, dark, 0.55);
  const parts: readonly Dot[] = [[-0.78, 0.36], [-0.5, 0.2], [-0.2, 0.12], [0.1, 0.18], [0.36, 0.1]];
  for (const [i, [x, y]] of parts.entries()) {
    q.line(deep, [[x, y + 0.1], [x, 0.66]], 0.08);
    if (i > 1) {
      q.soft([red, blue][i % 2], [[x - 0.1, 0.62], [x + 0.03, 0.6], [x + 0.17, 0.72], [x + 0.16, 0.8], [x - 0.11, 0.8]]);
      q.line(light, [[x - 0.02, 0.67], [x + 0.06, 0.73]], 0.03);
    }
    q.disc(deep, x, y, 0.27, 0.29);
    q.disc(i % 2 ? green : lerpColor(green, gold, 0.55), x, y, 0.225, 0.245);
  }
  q.disc(deep, 0.6, -0.26, 0.36, 0.35);
  q.disc(green, 0.6, -0.26, 0.315, 0.305);
  for (const s of [-1, 1]) {
    q.line(deep, [[0.6 + s * 0.12, -0.52], [0.6 + s * 0.2, -0.76]], 0.05);
    q.disc(red, 0.6 + s * 0.2, -0.79, 0.07);
    eye(q, 0.6 + s * 0.12, -0.32, 0.095, -0.3, 0.5);
  }
  q.line(dark, [[0.52, -0.12], [0.6, -0.1], [0.68, -0.12]], 0.035);
  // The next pair, still without a foot
  for (const [k, x] of [-0.86, -0.58].entries()) {
    q.soft(k ? red : blue, [[x - 0.1, 0.72], [x + 0.03, 0.7], [x + 0.17, 0.82], [x + 0.16, 0.9], [x - 0.11, 0.9]]);
    q.line(light, [[x - 0.02, 0.78], [x + 0.06, 0.83]], 0.03);
  }
  q.line(light, [[0.42, 0.24], [0.2, 0.36], [0.24, 0.58], [0.06, 0.68]], 0.035);
}

/** A drop of dew is a swimming pool */
function dewdrop(q: Quill) {
  const { dark, light, red, blue, gold } = q.look;
  q.disc(lerpColor(blue, dark, 0.4), 0, 0.05, 0.93, 0.8);
  q.disc(lerpColor(blue, light, 0.25), 0, 0, 0.9, 0.77);
  q.disc(lerpColor(blue, light, 0.45), 0, 0.02, 0.76, 0.63);
  for (const [x, y] of [[-0.42, -0.36], [0.36, 0.42], [-0.34, 0.44]] as const) q.line(light, [[x - 0.14, y], [x - 0.07, y + 0.05], [x, y], [x + 0.07, y + 0.05], [x + 0.14, y]], 0.035);
  // Somebody very small in a ring
  q.at(0.16, 0.1, 1.35, (m) => {
    m.disc(red, 0, 0.02, 0.37, 0.3);
    for (const i of span(4)) m.disc(light, Math.cos(i * 1.57 + 0.6) * 0.28, 0.02 + Math.sin(i * 1.57 + 0.6) * 0.22, 0.075, 0.065);
    m.disc(dark, 0, 0, 0.23, 0.22);
    for (const s of [-1, 1]) {
      m.line(dark, [[s * 0.16, 0], [s * 0.42, -0.12], [s * 0.52, 0.04]], 0.065);
      eye(m, s * 0.09, -0.08, 0.085, 0, -0.3);
      m.line(dark, [[s * 0.08, -0.19], [s * 0.16, -0.34]], 0.04);
    }
    m.line(light, [[-0.08, 0.06], [0, 0.11], [0.08, 0.06]], 0.035);
  });
  // Ladder and spring board
  for (const x of [-0.72, -0.56]) q.line(dark, [[x, -0.66], [x, -0.12]], 0.045);
  for (const y of [-0.5, -0.36, -0.22]) q.line(dark, [[-0.72, y], [-0.56, y]], 0.035);
  q.line(gold, [[-0.8, -0.68], [-0.28, -0.62]], 0.08);
  q.disc(withAlpha(light, 0.9), 0.52, -0.42, 0.15, 0.07, 0.6);
}

/** Plays the evening piece already at noon */
function grasshopper(q: Quill) {
  const { dark, light, red, gold, leaf } = q.look;
  const green = lerpColor(leaf, light, 0.12);
  const deep = lerpColor(leaf, dark, 0.55);
  q.line(deep, [[-0.3, 0.3], [-0.72, -0.4], [-0.6, 0.86], [-0.42, 0.88]], 0.12);
  q.line(deep, [[0.1, 0.34], [0.26, 0.6], [0.2, 0.86], [0.36, 0.88]], 0.08);
  q.soft(deep, [[-0.94, 0.6], [-0.44, 0.14], [0.1, -0.22], [0.34, -0.1], [0.3, 0.32], [-0.1, 0.5], [-0.5, 0.58]]);
  q.soft(green, [[-0.82, 0.56], [-0.42, 0.22], [0.1, -0.14], [0.27, -0.06], [0.24, 0.27], [-0.1, 0.43], [-0.5, 0.51]]);
  q.line(deep, [[-0.55, 0.42], [-0.1, 0.2], [0.18, 0.04]], 0.035);
  q.soft(deep, [[0.02, -0.34], [0.14, -0.72], [0.46, -0.76], [0.58, -0.46], [0.42, -0.16], [0.16, -0.12]]);
  q.soft(green, [[0.08, -0.34], [0.18, -0.65], [0.43, -0.69], [0.52, -0.45], [0.39, -0.22], [0.18, -0.19]]);
  for (const x of [0.2, 0.36]) q.line(deep, [[x, -0.7], [x - 0.08, -0.92], [x - 0.36, -0.98]], 0.04);
  // Eyes closed, for the slow part
  for (const x of [0.22, 0.4]) q.line(dark, [[x - 0.055, -0.52], [x, -0.47], [x + 0.055, -0.52]], 0.04);
  q.line(dark, [[0.28, -0.34], [0.33, -0.31], [0.38, -0.35]], 0.03);
  // The bow tie, the violin and the bow
  q.poly(red, [[0.16, -0.16], [0.3, -0.09], [0.44, -0.2], [0.44, 0], [0.3, -0.07], [0.16, 0]]);
  q.soft(lerpColor(red, dark, 0.35), [[0.3, -0.02], [0.44, -0.14], [0.56, -0.02], [0.68, -0.02], [0.72, 0.18], [0.56, 0.24], [0.5, 0.16], [0.36, 0.16]]);
  q.line(dark, [[0.64, 0.12], [0.94, 0.3]], 0.06);
  q.line(deep, [[0.12, 0.08], [0.42, 0.42], [0.86, 0.28]], 0.07);
  q.line(deep, [[0.18, 0], [0.5, -0.24], [0.68, -0.34]], 0.07);
  q.line(gold, [[0.76, -0.5], [0.4, 0.34]], 0.045);
  for (const [x, y] of [[-0.3, -0.52], [-0.62, -0.7], [0.82, -0.72]] as const) {
    q.disc(dark, x, y, 0.07, 0.055);
    q.line(dark, [[x + 0.055, y], [x + 0.055, y - 0.24], [x + 0.15, y - 0.18]], 0.03);
  }
  q.disc(light, 0.38, 0.05, 0.025);
}

/** A strawberry is a mountain with a view, for two with a parasol */
function strawberry(q: Quill) {
  const { dark, light, red, gold, leaf, blue } = q.look;
  const shape = (k: number): Dot[] => ([[-0.62, -0.02], [-0.3, -0.2], [0.3, -0.2], [0.62, -0.02], [0.52, 0.46], [0, 0.94], [-0.52, 0.46]] as const).map(([x, y]) => [x * k, (y - 0.3) * k + 0.3]);
  q.soft(lerpColor(red, dark, 0.42), shape(1.08));
  q.soft(red, shape(1));
  for (const [x, y] of [[-0.38, 0.18], [0, 0.2], [0.38, 0.18], [-0.2, 0.42], [0.2, 0.42], [0, 0.66], [-0.42, 0.42], [0.42, 0.42]] as const) q.soft(gold, [[x, y - 0.06], [x + 0.035, y + 0.02], [x, y + 0.05], [x - 0.035, y + 0.02]]);
  for (const i of span(7)) {
    const x = (i - 3) * 0.17;
    q.soft(lerpColor(leaf, dark, i % 2 ? 0.2 : 0.42), [[x - 0.1, -0.2], [x + 0.1, -0.2], [x * 1.35, 0.1 - Math.abs(i - 3) * 0.03]]);
  }
  q.line(dark, [[0.02, -0.22], [0.02, -0.88]], 0.04);
  for (const i of span(4)) q.poly(i % 2 ? light : blue, [[0.02, -0.98], [-0.56 + i * 0.29, -0.62], [-0.27 + i * 0.29, -0.62]]);
  for (const s of [-1, 1]) {
    const x = 0.02 + s * 0.27;
    for (const k of [-1, 1]) q.line(dark, [[x, -0.3], [x + k * 0.13, -0.3], [x + k * 0.15, -0.18]], 0.04);
    q.disc(s < 0 ? dark : lerpColor(dark, blue, 0.4), x, -0.36, 0.14, 0.15);
    for (const k of [-1, 1]) eye(q, x + k * 0.055, -0.4, 0.05, -s * 0.5);
    q.line(light, [[x - 0.045, -0.31], [x, -0.285], [x + 0.045, -0.31]], 0.024);
  }
}

/** Not to be woken before the clover opens */
function bee(q: Quill) {
  const { dark, light, gold, red, blue, leaf } = q.look;
  // A bed of a leaf, with a pillow
  q.soft(lerpColor(leaf, dark, 0.5), [[-0.98, 0.3], [-0.6, 0.12], [0.7, 0.12], [0.98, 0.34], [0.6, 0.84], [-0.6, 0.84]]);
  q.soft(light, [[-0.86, 0.02], [-0.6, -0.12], [-0.12, -0.04], [-0.06, 0.3], [-0.4, 0.4], [-0.82, 0.32]]);
  for (const [x, turn] of [[0.12, -0.5], [0.34, 0.05]] as const) {
    q.disc(lerpColor(blue, dark, 0.3), x + 0.04, -0.4, 0.2, 0.4, turn);
    q.disc(lerpColor(blue, light, 0.78), x + 0.04, -0.4, 0.16, 0.36, turn);
  }
  q.disc(dark, 0.26, 0.16, 0.58, 0.4);
  q.disc(gold, 0.26, 0.16, 0.53, 0.35);
  for (const x of [0.12, 0.4]) q.line(dark, [[x, -0.16], [x + 0.05, 0.16], [x, 0.46]], 0.12);
  q.disc(dark, -0.38, 0.06, 0.34, 0.32);
  q.disc(gold, -0.38, 0.06, 0.295, 0.275);
  for (const s of [-1, 1]) q.line(dark, [[-0.4 + s * 0.12 - 0.07, 0.07], [-0.4 + s * 0.12, 0.12], [-0.4 + s * 0.12 + 0.07, 0.07]], 0.04);
  q.disc(dark, -0.4, 0.22, 0.045, 0.05);
  // Night cap
  q.soft(red, [[-0.68, -0.14], [-0.42, -0.24], [-0.14, -0.12], [-0.3, -0.5], [-0.66, -0.72], [-0.88, -0.46], [-0.7, -0.44]]);
  q.line(light, [[-0.68, -0.12], [-0.42, -0.2], [-0.14, -0.1]], 0.09);
  q.disc(light, -0.88, -0.42, 0.09);
  // The blanket
  const cover = lerpColor(blue, light, 0.1);
  q.soft(lerpColor(cover, dark, 0.35), [[-0.3, 0.38], [0.2, 0.3], [0.88, 0.22], [0.94, 0.56], [0.6, 0.9], [-0.3, 0.86]]);
  q.soft(cover, [[-0.24, 0.43], [0.2, 0.36], [0.83, 0.28], [0.88, 0.55], [0.57, 0.84], [-0.25, 0.8]]);
  for (const [x, y] of [[0, 0.6], [0.3, 0.52], [0.62, 0.44], [0.24, 0.74], [0.56, 0.68]] as const) q.disc(light, x, y, 0.05);
  for (const [x, y, r] of [[-0.12, -0.5, 0.05], [0, -0.68, 0.07], [0.16, -0.88, 0.1]] as const) q.disc(light, x, y, r);
}

/** Somebody down there has a glass as well, and looks back */
function watcher(q: Quill) {
  const { dark, light, red, gold, blue } = q.look;
  for (const s of [-1, 1]) for (const y of [0.3, 0.56]) q.line(dark, [[s * 0.2, y], [s * 0.6, y + 0.02], [s * 0.7, y + 0.32]], 0.075);
  q.disc(dark, -0.06, 0.42, 0.4, 0.44);
  q.soft(blue, [[-0.42, 0.3], [-0.06, 0.2], [0.3, 0.3], [0.34, 0.6], [-0.06, 0.86], [-0.46, 0.6]]);
  for (const y of [0.42, 0.62]) q.disc(gold, -0.06, y, 0.045);
  q.disc(dark, -0.12, -0.24, 0.5, 0.46);
  // The hat of a detective
  q.soft(red, [[-0.6, -0.5], [-0.42, -0.86], [0.04, -0.94], [0.32, -0.6], [0.3, -0.48], [-0.14, -0.6]]);
  q.line(light, [[-0.58, -0.5], [-0.14, -0.62], [0.32, -0.48]], 0.08);
  eye(q, -0.36, -0.22, 0.12, 0.2, 0);
  q.line(light, [[-0.26, 0.05], [-0.16, 0.1], [-0.04, 0.06]], 0.04);
  q.line(gold, [[0.44, 0.14], [0.68, 0.52]], 0.12);
  q.line(dark, [[0.3, 0.34], [0.5, 0.46], [0.6, 0.4]], 0.085);
  q.disc(gold, 0.2, -0.22, 0.46);
  q.disc(light, 0.2, -0.22, 0.38);
  q.disc(blue, 0.22, -0.22, 0.25);
  q.disc(dark, 0.23, -0.22, 0.145);
  q.disc(light, 0.3, -0.31, 0.055);
}

/** Lies in the grass, too large for a small glass that makes everything small */
function cow(q: Quill) {
  const { dark, light, red, gold, skins } = q.look;
  const [hide, shade, nose] = [light, lerpColor(light, dark, 0.28), lerpColor(skins[0], red, 0.35)];
  q.line(hide, [[1.3, -0.4], [1.72, -0.1], [1.62, 0.5]], 0.09);
  q.disc(dark, 1.6, 0.6, 0.12, 0.2);
  for (const x of [-0.7, 0.72]) {
    q.line(shade, [[x, 0.62], [x - 0.4, 0.98], [x - 0.86, 0.96]], 0.24);
    q.disc(dark, x - 0.94, 0.96, 0.13, 0.12);
  }
  q.soft(shade, [[-1.12, -0.5], [-0.4, -0.82], [0.9, -0.8], [1.46, -0.42], [1.5, 0.5], [0.9, 0.98], [-0.6, 0.98], [-1.14, 0.5]]);
  q.soft(hide, [[-1.1, -0.52], [-0.4, -0.84], [0.88, -0.83], [1.42, -0.44], [1.4, 0.4], [0.8, 0.78], [-0.6, 0.8], [-1.1, 0.4]]);
  q.soft(dark, [[-0.5, -0.8], [0.1, -0.83], [0.14, -0.3], [-0.24, -0.1], [-0.56, -0.36]]);
  q.soft(dark, [[0.62, -0.1], [1.0, -0.28], [1.4, -0.36], [1.42, 0.34], [0.94, 0.42]]);
  q.soft(dark, [[-0.3, 0.32], [0.1, 0.24], [0.2, 0.62], [-0.2, 0.7]]);
  // The head
  for (const s of [-1, 1]) {
    q.line(gold, [[-1.32 + s * 0.22, -0.72], [-1.32 + s * 0.4, -0.86], [-1.32 + s * 0.36, -1.06]], 0.09);
    q.disc(s < 0 ? dark : shade, -1.32 + s * 0.46, -0.52, 0.21, 0.11, s * 0.35);
  }
  q.soft(shade, [[-1.7, -0.62], [-1.32, -0.82], [-0.94, -0.62], [-1.02, -0.06], [-1.32, 0.1], [-1.62, -0.06]]);
  q.soft(hide, [[-1.67, -0.62], [-1.32, -0.79], [-0.98, -0.62], [-1.07, -0.1], [-1.32, 0.04], [-1.6, -0.1]]);
  q.soft(dark, [[-1.67, -0.62], [-1.42, -0.77], [-1.38, -0.5], [-1.48, -0.26], [-1.63, -0.3]]);
  q.disc(nose, -1.32, 0.02, 0.32, 0.2);
  for (const s of [-1, 1]) {
    q.disc(dark, -1.32 + s * 0.12, 0, 0.045, 0.06);
    eye(q, -1.32 + s * 0.17, -0.42, 0.09, 0.4, 0.2);
  }
  q.line(q.look.leaf, [[-1.2, 0.14], [-1.02, 0.26], [-0.86, 0.2]], 0.05);
  q.disc(red, -0.9, 0.18, 0.09);
}

/** Lies on the back below the glass and looks up. The head is in the middle. */
function child(q: Quill, own: number) {
  const { dark, light, red, gold, blue, skins } = q.look;
  const skin = skins[Math.floor(own * skins.length) % skins.length];
  const hair = lerpColor(dark, red, own < 0.5 ? 0.12 : 0.34);
  for (const s of [-1, 1]) {
    q.line(blue, [[s * 0.18, 1.35], [s * 0.26, 1.7], [s * 0.22, 1.98]], 0.22);
    q.line(skin, [[s * 0.22, 1.96], [s * 0.22, 2.12]], 0.13);
    q.disc(red, s * 0.27, 2.2, 0.17, 0.11, s * 0.3);
    // Both hands at the rim
    q.line(gold, [[s * 0.3, 0.72], [s * 1.02, 1.04], [s * 1.24, 0.62]], 0.2);
    q.disc(skin, s * 1.26, 0.48, 0.13);
  }
  q.soft(gold, [[-0.36, 0.5], [0, 0.42], [0.36, 0.5], [0.42, 1.0], [0.38, 1.46], [-0.38, 1.46], [-0.42, 1.0]]);
  for (const y of [0.8, 1.02, 1.24]) q.line(light, [[-0.36, y], [0, y + 0.02], [0.36, y]], 0.07);
  q.box(blue, -0.36, 1.32, 0.72, 0.2);
  q.soft(hair, [[-0.46, 0.18], [-0.56, -0.2], [-0.34, -0.5], [0, -0.58], [0.36, -0.5], [0.56, -0.18], [0.46, 0.2], [0, 0.34]]);
  for (const s of [-1, 1]) q.disc(skin, s * 0.42, 0.02, 0.08, 0.1);
  q.disc(skin, 0, 0.02, 0.4, 0.42);
  q.soft(hair, [[-0.42, -0.08], [-0.36, -0.42], [0, -0.52], [0.38, -0.4], [0.42, -0.08], [0.2, -0.26], [-0.06, -0.24], [-0.24, -0.28]]);
  for (const s of [-1, 1]) {
    q.disc(light, s * 0.16, -0.02, 0.115, 0.125);
    q.disc(blue, s * 0.15, -0.02, 0.078);
    q.disc(dark, s * 0.15, -0.02, 0.045);
    q.disc(light, s * 0.15 + 0.022, -0.045, 0.018);
    q.disc(withAlpha(red, 0.45), s * 0.25, 0.17, 0.06, 0.04);
  }
  q.line(lerpColor(skin, dark, 0.45), [[-0.02, 0.06], [0.03, 0.11], [-0.03, 0.13]], 0.022);
  q.soft(dark, [[-0.12, 0.2], [0, 0.22], [0.12, 0.2], [0.06, 0.32], [-0.06, 0.32]]);
  q.box(light, -0.05, 0.215, 0.1, 0.035);
}

type Story = (q: Quill, own: number) => void;
/** Neighbours in the deck lie next to each other in the meadow */
const DECK: readonly Story[] = [ant, cow, daisy, child, beetle, dewdrop, watcher, snail, strawberry, caterpillar, bee, grasshopper];

/** How far the glasses are apart, in radii. Handles lie in the gaps of the next row. */
const [ACROSS, DOWN] = [3.3, 2.3];
/** Size of the small things on the meadow */
const SMALL = 0.245;

interface Glass {
  x: number;
  y: number;
  story: Story;
  lens: Lens;
  own: number[];
  /** Direction of the handle */
  handle: number;
  /** Where others of the same kind are, who are not below a glass */
  friends: Dot[];
}

// scheme-mode: semantic — the greenest colour is the meadow, the others dress its people, light and dark are the outermost colours
export const magnifyingGlassInsects: PatternGenerator = {
  name: 'magnifying-glass-insects',
  displayName: 'Magnifying Glass Insects',
  description:
    'Magnifying glasses on a meadow of bold leaves, and below each the world jumps: an ant as big as a cow is embarrassed, a daisy is a stadium, a beetle has a ship on its back, a cow is tiny and a child looks up.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const glassSize = getParam(options, paramDefs, 'glassSize');
    const magnify = getParam(options, paramDefs, 'magnify');
    const meadow = getParam(options, paramDefs, 'meadow');
    const base = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.166, 44);
    const unit = base * glassSize;

    const all = [bg, ...fgColors].filter((color, i, list) => list.indexOf(color) === i).sort((a, b) => lightness(b) - lightness(a));
    let [light, dark] = [all[0], all[all.length - 1]];
    if (contrastRatio(light, dark) < 6) [light, dark] = [lerpColor(light, '#ffffff', 0.75), lerpColor(dark, '#000000', 0.75)];
    const night = lightness(bg) < contrastRatio(bg, '#ffffff');
    const hues = all.filter((color) => contrastRatio(color, light) > 1.3 && contrastRatio(color, dark) > 1.35);
    const single = hues.length < 2;
    for (const t of [0.5, 0.32, 0.66, 0.2]) if (hues.length < 4) hues.push(lerpColor(light, dark, t));
    const pick = (list: readonly string[], k: readonly [number, number, number]) => {
      const score = (color: string) => hexToRgb(color).reduce((sum, part, i) => sum + part * k[i], 0);
      return [...list].sort((a, b) => score(b) - score(a))[0];
    };
    const leaf = pick(hues, [-1, 1, -0.45]);
    const rest = hues.filter((color) => color !== leaf);
    const red = pick(rest, [1, -0.7, -0.7]);
    const gold = pick(rest.filter((color) => color !== red), [0.7, 0.8, -1]);
    const blue = pick(rest.filter((color) => color !== red && color !== gold).concat(rest.length < 3 ? [lerpColor(red, dark, 0.4)] : []), [-1, -0.1, 1]);
    const look: Look = {
      dark, light, red, gold, blue, leaf, hues,
      skins: hasWarmth([bg, ...fgColors]) ? ['#f0c9a8', '#8d5a3b', '#d9a577', '#5f3a28', '#b87b52', '#75472f'] : [0.12, 0.6, 0.3, 0.72, 0.44, 0.66].map((t) => lerpColor(light, dark, t)),
    };
    const green = single ? lerpColor(light, dark, night ? 0.72 : 0.42) : contrastRatio(leaf, dark) < 2.4 ? lerpColor(leaf, light, 0.18) : leaf;
    const ground = lerpColor(green, dark, night ? 0.72 : 0.5);
    const tones = night
      ? [lerpColor(green, dark, 0.56), lerpColor(green, dark, 0.42), lerpColor(lerpColor(green, blue, 0.45), dark, 0.5)]
      : [lerpColor(green, dark, 0.16), lerpColor(green, light, 0.12), lerpColor(lerpColor(green, gold, 0.3), dark, 0.08)];

    const [slideX, slideY, deckRoll, wayRoll, stepRoll] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const page = new Quill(ctx, look, unit);

    // Leaves do not grow with the glasses
    const LEAF = 0.62 / glassSize;
    // The same few colours for thousands of leaves
    const blends = new Map<string, string>();
    const blend = (a: string, b: string, t: number) => {
      const key = `${a}${b}${t}`;
      const known = blends.get(key) ?? lerpColor(a, b, t);
      blends.set(key, known);
      return known;
    };
    const grown = new Map<string, number[]>();
    /** Leaf and flower together reach this far */
    const LEAF_REACH = LEAF * 0.8;
    const leafAt = (q: Quill, i: number, j: number, pale: number, seen: (x: number, y: number) => boolean) => {
      const key = `${i},${j}`;
      const own = grown.get(key) ?? rolls(placeAt(i, j, 1), 10);
      grown.set(key, own);
      const x = (i + wrapIndex(j, 2) * 0.5 + (own[0] - 0.5) * 0.24) * LEAF;
      const y = (j + (own[1] - 0.5) * 0.24) * LEAF * 0.72;
      if (!seen(x, y)) return;
      const tint = (color: string) => (pale ? blend(color, light, pale) : color);
      const kind = wrapIndex(i + j * 3 + Math.floor(own[2] * 1.4), 7);
      const tone = tones[wrapIndex(i * 2 + j, 3)];
      if (kind === 6 && own[3] < 0.35 + meadow * 0.65) {
        // Clover
        q.at(x, y, LEAF * 0.4, (c) => {
          for (const k of span(3)) {
            const a = (k / 3) * TAU - Math.PI / 2;
            c.disc(tint(ground), Math.cos(a) * 0.48, Math.sin(a) * 0.48, 0.52);
            c.disc(tint(tones[1]), Math.cos(a) * 0.46, Math.sin(a) * 0.46, 0.46);
            c.line(tint(lerpColor(tones[1], light, 0.4)), [[Math.cos(a - 0.6) * 0.5, Math.sin(a - 0.6) * 0.5], [Math.cos(a) * 0.62, Math.sin(a) * 0.62], [Math.cos(a + 0.6) * 0.5, Math.sin(a + 0.6) * 0.5]], 0.07);
          }
        }, own[4] * TAU);
      } else q.at(x, y, LEAF * 0.72, (c) => {
        c.soft(tint(ground), [[-0.98, 0], [-0.45, -0.4], [0.25, -0.38], [1.02, 0], [0.25, 0.4], [-0.45, 0.42]]);
        c.soft(tint(tone), [[-0.92, 0], [-0.44, -0.34], [0.24, -0.32], [0.95, 0], [0.24, 0.32], [-0.44, 0.34]]);
        c.soft(tint(blend(tone, night ? light : dark, 0.13)), [[-0.92, 0], [-0.4, 0], [0.3, 0], [0.95, 0], [0.24, 0.32], [-0.44, 0.34]]);
        const vein = tint(blend(tone, light, night ? 0.24 : 0.36));
        c.line(vein, [[-0.98, 0], [0.76, 0]], 0.045);
        if (c.pixel > 15) for (const k of [-0.42, -0.06, 0.3]) for (const s of [-1, 1]) c.line(vein, [[k, 0], [k + 0.2, s * 0.2]], 0.034);
      }, (wrapIndex(i + j, 2) ? 0.62 : -0.62) + (own[5] - 0.5) * 0.5 + (own[6] < 0.5 ? Math.PI : 0));
      if (own[7] < meadow * 0.34) q.at(x + LEAF * 0.4, y + LEAF * 0.3, LEAF * (0.12 + own[8] * 0.08), (c) => {
        // Small flowers
        const color = tint([light, gold, red][Math.floor(own[9] * 3)]);
        for (const k of span(5)) c.disc(color, Math.cos((k / 5) * TAU) * 0.62, Math.sin((k / 5) * TAU) * 0.62, 0.46);
        c.disc(tint(own[9] > 0.34 && own[9] < 0.67 ? red : gold), 0, 0, 0.4);
      });
    };
    const leaves = (q: Quill, x: number, y: number, rx: number, ry: number, pale: number) => {
      const seen = (lx: number, ly: number) => (q.lens ? Math.hypot(lx - x, ly - y) < rx + LEAF_REACH : Math.abs(lx - x) < rx + LEAF_REACH && Math.abs(ly - y) < ry + LEAF_REACH);
      const step = LEAF * 0.72;
      for (let j = Math.floor((y - ry) / step) - 1; j <= Math.ceil((y + ry) / step) + 1; j++) for (let i = Math.floor((x - rx) / LEAF) - 2; i <= Math.ceil((x + rx) / LEAF) + 1; i++) leafAt(q, i, j, pale, seen);
    };

    const [offX, offY] = [(slideX - 0.5) * 1.6, (slideY - 0.5) * 1.2];
    const start = Math.floor(deckRoll * DECK.length);
    // Another order of the same stories for another seed
    const [way, step] = [wayRoll < 0.5 ? 1 : -1, stepRoll < 0.5 ? 5 : 7];
    const storyAt = (col: number, row: number) => {
      const story = DECK[wrapIndex(col * way + row * step + start, DECK.length)];
      const up = wrapIndex(col * 2 + wrapIndex(row, 2) + start, 5) === 0;
      // In a column of raised handles there is no room for a body
      return { story: story === child && up ? watcher : story, up };
    };
    /** Whether a friend can be seen beside this glass, its handle and what sticks out from below */
    const free = ([px, py]: Dot, { x, y, story, handle }: Glass) => {
      const [dx, dy] = [px - x, py - y];
      if (Math.hypot(dx, dy) < 1.4) return false;
      if (story === child && Math.abs(dx) < 0.75 && dy > 0 && dy < 2.5) return false;
      if (story === cow && Math.abs(dx) < 2.05 && Math.abs(dy) < 1.25) return false;
      const along = Math.max(1, Math.min(2.2, dx * Math.cos(handle) + dy * Math.sin(handle)));
      return Math.hypot(dx - Math.cos(handle) * along, dy - Math.sin(handle) * along) > 0.36;
    };
    const glasses: Glass[] = [];
    for (let row = Math.floor((-halfY - offY) / DOWN) - 2; row * DOWN + offY < halfY + 3.4; row++) for (let col = Math.floor((-halfX - offX) / ACROSS) - 1; col * ACROSS + offX < halfX + 3.4; col++) {
      const own = rolls(placeAt(col, row, 2), 10);
      const x = (col + wrapIndex(row, 2) / 2) * ACROSS + offX + (own[0] - 0.5) * 0.16;
      const y = row * DOWN + offY + (own[1] - 0.5) * 0.12;
      const { story, up } = storyAt(col, row);
      // Two handles share a gap above a child
      const tilt = story === child ? 0.17 : storyAt(col, row + 2).story === child ? 0.15 : (own[2] - 0.5) * 0.3;
      const power = story === cow ? 1.65 / magnify : story === child ? 1.1 + magnify * 0.2 : magnify * (0.94 + own[3] * 0.1);
      glasses.push({ x, y, story, own, lens: { x, y, power }, handle: up || story === child ? -Math.PI / 2 + tilt : Math.PI / 2 + tilt, friends: [] });
    }
    const taken: Dot[] = [];
    for (const glass of glasses) {
      const { x, y, story, own } = glass;
      const near = glasses.filter((other) => Math.abs(other.x - x) < 5 && Math.abs(other.y - y) < 5);
      if (story === cow || story === child) continue;
      const wanted = own[6] < 0.75 ? 2 : 1;
      for (const k of span(8)) {
        const a = [0.3, Math.PI - 0.3, -0.3, Math.PI + 0.3, 0.75, Math.PI - 0.75, -0.75, Math.PI + 0.75][wrapIndex(k + Math.floor(own[7] * 4), 8)];
        const at: Dot = [x + Math.cos(a) * 1.44, y + Math.sin(a) * 1.44];
        if (glass.friends.length < wanted && taken.every(([tx, ty]) => Math.hypot(at[0] - tx, at[1] - ty) > 0.62) && near.every((other) => free(at, other))) {
          glass.friends.push(at);
          taken.push(at);
        }
      }
    }

    // Everything true, at its true size. The glasses look at the same drawings again.
    const people = (q: Quill, near?: Lens) => {
      const reach = near ? REACH / near.power : 0;
      const seen = (x: number, y: number, r: number) => (near ? Math.hypot(x - near.x, y - near.y) < reach + r : Math.abs(x) < halfX + r && Math.abs(y) < halfY + r);
      for (const { x, y, story, own, friends } of glasses) {
        if (story === cow || story === child) {
          if (seen(x, y, 2.3)) q.at(x, y, story === cow ? 1.02 : 0.92, (c) => story(c, own[4]), 0, story === cow && own[5] < 0.5);
          continue;
        }
        // Without the glass nobody sees the one below it
        if (near && seen(x, y, 0.3)) q.at(x, y, SMALL, (c) => story(c, own[4]));
        for (const [k, [fx, fy]] of friends.entries()) if (seen(fx, fy, 0.4)) {
          // They sit on a leaf that is light enough to see them
          const pad = lerpColor(tones[1], light, 0.55);
          q.at(fx, fy, SMALL * 1.18, (c) => {
            for (const [color, k] of [[near ? lerpColor(ground, light, 0.4) : ground, 1.08], [pad, 1]] as const) c.soft(color, ([[-1.22, 0.3], [-0.72, -0.72], [0.1, -0.98], [0.86, -0.7], [1.3, -0.4], [0.94, 0.5], [0.3, 0.96], [-0.6, 0.86]] as const).map(([lx, ly]): Dot => [lx * k, ly * k]));
            c.line(lerpColor(pad, light, 0.5), [[-1.1, 0.3], [0, 0.06], [1.15, -0.36]], 0.06);
          }, 0, k === 1);
          q.at(fx, fy, SMALL, (c) => story(c, own[4]), (own[5] - 0.5) * 0.4, k === 1);
        }
      }
    };

    leaves(page, 0, 0, halfX, halfY, 0);
    // The sun falls through a tree
    for (const { x, y, own } of glasses) for (const k of [0, 1, 2]) page.disc(withAlpha(light, night ? 0.1 : 0.17), x + 1.1 + own[k] * 1.1, y + 0.7 + own[k + 4] * 0.9, 0.12 + own[k + 1] * 0.16);
    people(page);

    for (const { x, y, story, lens, own, handle } of glasses) {
      if (Math.abs(x) > halfX + 2.6 || Math.abs(y) > halfY + 2.6) continue;
      const rim = [red, gold, dark, blue][Math.floor(own[9] * 4)];
      const [hx, hy] = [Math.cos(handle), Math.sin(handle)];
      const along = (far: number, side = 0): Dot => [x + hx * far - hy * side, y + hy * far + hx * side];
      const bar = (color: string, from: number, to: number, wide: number, dx = 0, dy = 0) => page.poly(color, [along(from, -wide), along(to, -wide), along(to, wide), along(from, wide)].map(([px, py]): Dot => [px + dx, py + dy]));
      const wood = rim === red ? gold : red;
      const shade = withAlpha(dark, 0.42);
      const end = along(2.12);
      page.disc(shade, x + 0.1, y + 0.13, 1.13);
      bar(shade, 1.2, 2.12, 0.13, 0.08, 0.1);
      page.disc(shade, end[0] + 0.08, end[1] + 0.1, 0.13);
      bar(lerpColor(light, dark, 0.35), 1.02, 1.4, 0.075);
      bar(wood, 1.3, 2.12, 0.125);
      page.disc(wood, end[0], end[1], 0.125);
      bar(lerpColor(wood, light, 0.42), 1.42, 2.08, 0.022);
      for (const far of [1.3, 1.94]) bar(dark, far, far + 0.06, 0.13);

      // Only the handle reaches into the picture
      if (Math.abs(x) > halfX + 1.35 || Math.abs(y) > halfY + 1.35) continue;
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, 1.02, 0, TAU);
      ctx.clip();
      ctx.fillStyle = lerpColor(ground, light, 0.62);
      ctx.fillRect(x - 1.1, y - 1.1, 2.2, 2.2);
      const inside = new Quill(ctx, look, unit, undefined, lens);
      const reach = REACH / lens.power;
      leaves(inside, x, y, reach, reach, story === cow ? 0.48 : 0.64);
      people(inside, lens);
      ctx.restore();

      const ring = (color: string, r: number, wide: number, from = 0, to = TAU) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = wide;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(x, y, r, from, to);
        ctx.stroke();
      };
      ring(withAlpha(dark, 0.22), 0.97, 0.06);
      ring(dark, 1.06, 0.17);
      ring(rim === dark ? lerpColor(dark, light, 0.25) : rim, 1.06, 0.125);
      ring(lerpColor(rim, light, 0.55), 1.075, 0.03, -2.7, -1.2);
      ring(withAlpha(light, 0.85), 0.86, 0.055, -2.75, -2.1);
      ring(withAlpha(light, 0.85), 0.86, 0.055, -1.92, -1.82);
      ring(withAlpha(light, 0.6), 0.88, 0.035, 0.5, 0.95);
    }
    ctx.restore();
  },
};
