import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hippoSize', label: 'Hippo Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dentists', label: 'Dentists', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'river', label: 'River Life', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const frac = (value: number) => value - Math.floor(value);
const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const range = (from: number, to: number) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
const lightness = (color: string) => contrastRatio(color, '#000000');

// ── Colours ─────────

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
  skins: string[];
  hairs: string[];
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  let [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  // A palette of equal colours gets black or white as its second tone.
  if (contrastRatio(pale, ink) < 2) [pale, ink] = night ? ['#ffffff', ink] : [pale, '#000000'];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  const warm = hasWarmth(fgColors) && !single;
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.98, 0.7, 0.84]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#2a2224', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp(Math.log(lightness(color) / lightness(ink)) / span);
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

/** The palette's colour closest to a hue, at a given brightness */
const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

// ── Drawing ─────────

/** Adds a smooth line through the points, closed or open. */
function traceSmooth(ctx: Ctx, points: readonly Dot[], closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[Math.max(0, Math.min(n - 1, i))]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

/** Points along a smooth line, with a half width at each of them. */
function sampleLimb(points: readonly Dot[], widths: readonly number[], steps: number): [number, number, number][] {
  const at = <T,>(list: readonly T[], i: number) => list[Math.max(0, Math.min(list.length - 1, i))];
  const result: [number, number, number][] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [at(points, i - 1), at(points, i), at(points, i + 1), at(points, i + 2)];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const spline = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
      result.push([spline(0), spline(1), mix(at(widths, i), at(widths, i + 1), t)]);
    }
  }
  const last = points.length - 1;
  result.push([points[last][0], points[last][1], at(widths, last)]);
  return result;
}

/** Outline of an arm, a neck or a tail: half widths at each point, round ends */
const limbOf = (points: readonly Dot[], widths: readonly number[], steps = 6): Trace => (ctx) => {
  const spots = sampleLimb(points, widths, points.length < 3 ? 1 : steps);
  const last = spots.length - 1;
  const heading = spots.map((_, i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  spots.forEach(([x, y, w], i) => {
    const [px, py] = [x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w];
    if (i) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
  });
  const [x1, y1, w1] = spots[last];
  ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
  for (let i = last; i >= 0; i--) {
    const [x, y, w] = spots[i];
    ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
  }
  const [x0, y0, w0] = spots[0];
  ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
  ctx.closePath();
};

const blobOf = (points: readonly Dot[]): Trace => (ctx) => traceSmooth(ctx, points);

const ballOf = (x: number, y: number, rx: number, ry = rx, turn = 0): Trace => (ctx) => {
  ctx.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
};

const polyOf = (points: readonly Dot[]): Trace => (ctx) => {
  points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point)));
  ctx.closePath();
};

const boxOf = (x: number, y: number, w: number, h: number, r: number | number[] = 0): Trace => (ctx) => ctx.roundRect(x, y, w, h, r);

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.03,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  /** One shape made of one or more outlines: the rim goes round all of them together. */
  form(color: string | CanvasGradient, traces: Trace | readonly Trace[], rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    const list = typeof traces === 'function' ? [traces] : traces;
    if (rim > 0) {
      // Round corners cost much and do not show on small things
      ctx.lineJoin = pixel < 60 ? 'bevel' : 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      for (const trace of list) {
        ctx.beginPath();
        trace(ctx);
        ctx.stroke();
      }
    }
    ctx.fillStyle = color;
    for (const trace of list) {
      ctx.beginPath();
      trace(ctx);
      ctx.fill();
    }
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, ballOf(x, y, rx, ry, turn), rim);
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, boxOf(x, y, w, h, r), rim);
  }
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim?: number) {
    this.form(color, limbOf(points, widths, this.pixel > 110 ? 7 : 4), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.form(color, boxOf(x, y, w, h, r), 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.form(color, ballOf(x, y, rx, ry, turn), 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point))));
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: string, width: number, x: number, y: number, r: number, from = 0, to = TAU) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: Trace) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  /** Ornament inside an outline */
  clip(traces: Trace | readonly Trace[], draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    for (const trace of typeof traces === 'function' ? [traces] : traces) trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

/** Pixels per short side. Things shrink more slowly than the slider grows, so faces stay readable. */
const unitOf = (short: number, granularity: number, smallest: number) => Math.max(short / (granularity > 1 ? granularity ** 0.64 : granularity), Math.min(short, smallest));

interface Skin {
  main: string;
  dark: string;
  soft: string;
}
interface Kit {
  look: Look;
  gum: string;
  throat: string;
  tongue: string;
  tooth: string;
  red: string;
  gold: string;
  blue: string;
  green: string;
  plum: string;
  fur: string;
  wood: string;
}

// ── The river dentists: each about 1 high, standing on (0, 0) ─────────

type Tool = 'brush' | 'lamp' | 'flower' | 'floss' | 'none';

function drawBrush(pen: Pen, { look, blue }: Kit, color = blue) {
  pen.limb(color, [[-0.42, 0.02], [0.1, 0], [0.4, 0]], [0.045, 0.04, 0.055]);
  pen.box(look.pale, 0.18, -0.2, 0.26, 0.17, 0.03);
  for (const x of [0.26, 0.35]) pen.line(deep(look, look.pale, 0.35), 0.02, [x, -0.18], [x, -0.05]);
}

/** A round little bird, beak to the right */
function drawBird(pen: Pen, kit: Kit, color: string, tool: Tool, flying: boolean, own: number) {
  const { look, gold, red } = kit;
  const wing = deep(look, color, 0.3);
  if (!flying) for (const x of [-0.1, 0.08]) {
    pen.line(gold, 0.05, [x, -0.26], [x, 0]);
    pen.line(gold, 0.045, [x - 0.07, 0], [x + 0.1, 0]);
  }
  pen.form(wing, blobOf([[-0.3, -0.42], [-0.62, -0.52], [-0.66, -0.38], [-0.32, -0.28]]));
  if (flying) pen.form(wing, blobOf([[-0.02, -0.55], [-0.28, -1.0], [-0.02, -1.08], [0.16, -0.68]]));
  pen.form(color, blobOf([[-0.38, -0.44], [-0.26, -0.2], [0.05, -0.17], [0.26, -0.36], [0.3, -0.66], [0.2, -0.86], [0, -0.88], [-0.14, -0.7]]));
  pen.form(light(look, color, 0.72), blobOf([[-0.12, -0.24], [0.08, -0.2], [0.24, -0.38], [0.2, -0.54], [0, -0.46]]), 0);
  pen.form(own < 0.5 ? red : gold, polyOf([[0.27, -0.74], [0.52, -0.64], [0.27, -0.57]]));
  pen.disc(look.pale, 0.14, -0.7, 0.075);
  pen.disc(look.ink, 0.155, -0.7, 0.045);
  // A tiny dentist's cap
  pen.form(look.pale, blobOf([[-0.12, -0.8], [-0.1, -0.97], [0.12, -1.0], [0.2, -0.86], [0.04, -0.86]]));
  pen.disc(red, 0.05, -0.92, 0.035);
  if (tool === 'brush') pen.at(0.42, -0.32, 0.95, (p) => drawBrush(p, kit, own < 0.5 ? kit.blue : kit.plum), -0.35);
  if (tool === 'lamp') {
    pen.disc(withAlpha(light(look, gold, 0.5), 0.35), 0.6, -0.36, 0.34);
    pen.form(gold, blobOf([[0.42, -0.42], [0.52, -0.56], [0.7, -0.56], [0.8, -0.42], [0.78, -0.28], [0.44, -0.28]]));
    pen.disc(look.pale, 0.61, -0.28, 0.12, 0.07);
  }
  if (tool === 'flower') {
    pen.line(kit.green, 0.045, [0.36, -0.1], [0.44, -0.56]);
    for (let k = 0; k < 5; k++) pen.ball(red, ...polar(0.1, k * 1.257, 0.45, -0.66), 0.075, 0.075, 0, pen.rim * 0.6);
    pen.disc(gold, 0.45, -0.66, 0.06);
  }
  pen.form(wing, flying ? blobOf([[0.04, -0.5], [-0.12, -0.96], [0.14, -1.1], [0.24, -0.62]]) : tool === 'none' || tool === 'floss' ? blobOf([[-0.22, -0.58], [0.02, -0.56], [0.06, -0.38], [-0.2, -0.3], [-0.34, -0.4]]) : limbOf([[-0.12, -0.5], [0.1, -0.36], [0.36, -0.32]], [0.1, 0.09, 0.05]));
}

/** The frog counts teeth with beads on a frame */
function drawFrog(pen: Pen, kit: Kit, tool: boolean) {
  const { look, green, red, gold, wood } = kit;
  const skin = green;
  for (const s of [-1, 1]) {
    pen.form(skin, blobOf([[s * 0.2, -0.06], [s * 0.5, -0.3], [s * 0.58, -0.12], [s * 0.44, 0.02]]));
    pen.form(skin, limbOf([[s * 0.4, -0.02], [s * 0.66, 0]], [0.05, 0.045]));
  }
  pen.form(skin, blobOf([[-0.34, -0.06], [-0.34, -0.42], [-0.2, -0.62], [0.2, -0.62], [0.34, -0.42], [0.34, -0.06], [0, 0.02]]));
  pen.form(light(look, skin, 0.6), ballOf(0, -0.22, 0.2, 0.18), 0);
  pen.form(skin, [ballOf(-0.2, -0.86, 0.13), ballOf(0.2, -0.86, 0.13), blobOf([[-0.4, -0.66], [-0.3, -0.84], [0.3, -0.84], [0.4, -0.66], [0.24, -0.5], [-0.24, -0.5]])]);
  for (const s of [-1, 1]) {
    pen.disc(look.pale, s * 0.2, -0.88, 0.085);
    pen.disc(look.ink, s * 0.2 + 0.02, -0.87, 0.045);
  }
  pen.arc(look.ink, 0.03, 0, -0.74, 0.17, 0.12 * Math.PI, 0.88 * Math.PI);
  if (tool) {
    pen.form(wood, (c) => c.roundRect(-0.36, -0.42, 0.72, 0.4, 0.05));
    pen.flat(light(look, wood, 0.75), -0.3, -0.36, 0.6, 0.28);
    for (const [row, y] of [-0.3, -0.22, -0.14].entries()) {
      pen.line(look.ink, 0.014, [-0.3, y], [0.3, y]);
      for (let k = 0; k < 5; k++) pen.disc(row % 2 ? gold : red, k < 2 + row ? -0.25 + k * 0.075 : 0.25 - (4 - k) * 0.075, y, 0.036);
    }
  }
  for (const s of [-1, 1]) pen.form(skin, limbOf([[s * 0.36, -0.42], [s * 0.48, -0.26], [s * 0.36, -0.2]], [0.06, 0.055, 0.06]));
}

/** A monkey that reaches to the right with a round mirror. `hang` lets it hold on by its tail. */
function drawMonkey(pen: Pen, kit: Kit, hang: boolean, own: number) {
  const { look, fur, red, blue, gold } = kit;
  const face = light(look, fur, 0.62);
  pen.curve(deep(look, fur, 0.72), 0.085, hang ? [[-0.1, -0.3], [-0.42, -0.5], [-0.44, -0.95], [-0.2, -1.3], [0.0, -1.42]] : [[-0.18, -0.12], [-0.5, -0.06], [-0.62, -0.4], [-0.42, -0.56], [-0.36, -0.38]]);
  pen.curve(fur, 0.055, hang ? [[-0.1, -0.3], [-0.42, -0.5], [-0.44, -0.95], [-0.2, -1.3], [0.0, -1.42]] : [[-0.18, -0.12], [-0.5, -0.06], [-0.62, -0.4], [-0.42, -0.56], [-0.36, -0.38]]);
  for (const [x, turn] of [[-0.12, 0], [0.12, 0.04]]) pen.form(fur, limbOf([[x, -0.2], [x + 0.13, -0.12 + turn], [x + 0.06, -0.02]], [0.09, 0.07, 0.06]));
  // Mirror first, the hand closes over its handle
  pen.line(look.ink, 0.06, [0.5, -0.44], [0.72, -0.54]);
  pen.line(gold, 0.034, [0.5, -0.44], [0.72, -0.54]);
  pen.ball(gold, 0.84, -0.6, 0.16, 0.14);
  pen.disc(light(look, blue, 0.72), 0.84, -0.6, 0.115, 0.1);
  pen.line(look.pale, 0.03, [0.79, -0.6], [0.86, -0.67]);
  pen.form(fur, blobOf([[-0.24, -0.1], [-0.22, -0.4], [-0.1, -0.56], [0.12, -0.56], [0.24, -0.38], [0.22, -0.1], [0, -0.04]]));
  // White coat, open in front
  pen.form(look.pale, blobOf([[-0.24, -0.08], [-0.23, -0.4], [-0.1, -0.55], [0.0, -0.44], [-0.02, -0.06]]), pen.rim * 0.8);
  pen.form(look.pale, blobOf([[0.24, -0.08], [0.24, -0.38], [0.12, -0.55], [0.03, -0.44], [0.07, -0.06]]), pen.rim * 0.8);
  pen.form(look.pale, limbOf([[0.16, -0.42], [0.3, -0.38], [0.42, -0.42]], [0.08, 0.065, 0.06]));
  pen.ball(fur, 0.5, -0.45, 0.062);
  pen.form(look.pale, limbOf([[-0.16, -0.42], [-0.24, -0.26], [-0.12, -0.2]], [0.075, 0.065, 0.055]));
  pen.ball(fur, -0.08, -0.19, 0.055);
  for (const s of [-1, 1]) {
    pen.ball(fur, s * 0.27 + 0.02, -0.76, 0.085);
    pen.disc(face, s * 0.27 + 0.02, -0.76, 0.05);
  }
  pen.ball(fur, 0.02, -0.78, 0.25, 0.23);
  pen.form(face, blobOf([[-0.12, -0.86], [0.03, -0.83], [0.18, -0.86], [0.22, -0.74], [0.15, -0.62], [-0.08, -0.62], [-0.16, -0.74]]), 0);
  for (const x of [-0.05, 0.12]) pen.disc(look.ink, x, -0.78, 0.028, 0.034);
  pen.arc(look.ink, 0.024, 0.04, -0.72, 0.065, 0.15 * Math.PI, 0.85 * Math.PI);
  // Head lamp
  pen.curve(own < 0.5 ? red : blue, 0.055, [[-0.2, -0.88], [0.02, -0.94], [0.24, -0.88]]);
  pen.ball(gold, 0.04, -0.95, 0.06, 0.055, 0, pen.rim * 0.7);
}

/** A turtle on the water with the rinsing bucket */
function drawTurtle(pen: Pen, kit: Kit) {
  const { look, green, gold, blue, wood } = kit;
  const skin = lerpColor(green, gold, 0.4);
  pen.form(skin, [limbOf([[0.44, -0.2], [0.68, -0.42]], [0.12, 0.12]), ballOf(0.74, -0.46, 0.16, 0.14)]);
  pen.disc(look.ink, 0.8, -0.5, 0.03);
  pen.arc(look.ink, 0.022, 0.8, -0.44, 0.06, 0.1, 1.6);
  const shell = blobOf([[-0.62, -0.04], [-0.5, -0.34], [-0.16, -0.52], [0.2, -0.5], [0.5, -0.28], [0.58, -0.04], [0, 0.04]]);
  pen.form(wood, shell);
  pen.clip(shell, () => {
    for (const x of [-0.36, 0, 0.36]) {
      pen.form(deep(look, wood, 0.35), polyOf(range(0, 5).map((k) => polar(0.2, k * 1.047 + 0.5, x, -0.24))), 0);
      pen.form(light(look, wood, 0.3), polyOf(range(0, 5).map((k) => polar(0.13, k * 1.047 + 0.5, x, -0.24))), 0);
    }
  });
  pen.form(blue, polyOf([[-0.24, -0.86], [0.24, -0.86], [0.17, -0.48], [-0.17, -0.48]]));
  pen.ball(light(look, blue, 0.7), 0, -0.86, 0.24, 0.07);
  pen.stroke(look.ink, 0.03, (c) => c.arc(0, -0.86, 0.25, Math.PI * 1.08, Math.PI * 1.92));
}

// ── Hippos: about 1 wide, the water line at y = 0 ─────────

type Mood = 'brave' | 'calm' | 'sleepy' | 'worried';

function drawEye(pen: Pen, x: number, y: number, skin: Skin, mood: Mood, size = 1) {
  const { look } = pen;
  if (mood === 'calm') pen.arc(look.ink, 0.016 * size, x, y - 0.01, 0.036 * size, 0.1 * Math.PI, 0.9 * Math.PI);
  else {
    pen.disc(look.ink, x, y, 0.03 * size, 0.034 * size);
    pen.disc(look.pale, x + 0.011 * size, y - 0.012 * size, 0.011 * size);
    if (mood === 'sleepy') pen.form(skin.dark, (c) => {
      c.arc(x, y, 0.042 * size, Math.PI * 0.98, Math.PI * 2.02);
      c.closePath();
    }, 0);
    if (mood === 'worried') pen.line(look.ink, 0.013 * size, [x - 0.036 * size, y - 0.05 * size], [x + 0.036 * size, y - 0.062 * size]);
  }
}

const mirrored = (points: readonly Dot[]): Dot[] => [...points, ...[...points].reverse().map(([x, y]): Dot => [-x, y])];

/** From the front, with the mouth as wide as it goes */
function drawGape(pen: Pen, kit: Kit, skin: Skin, mood: Mood) {
  const { look, gum, throat, tongue, tooth } = kit;
  const { main, dark, soft } = skin;
  pen.form(dark, blobOf(mirrored([[-0.3, 0.1], [-0.5, 0.0], [-0.5, -0.26], [-0.33, -0.48], [-0.12, -0.55]])));
  for (const s of [-1, 1]) {
    pen.form(main, blobOf([[s * 0.2, -0.84], [s * 0.25, -0.97], [s * 0.33, -0.96], [s * 0.33, -0.86], [s * 0.26, -0.8]]));
    pen.form(kit.gum, blobOf([[s * 0.25, -0.87], [s * 0.27, -0.93], [s * 0.31, -0.92], [s * 0.3, -0.86]]), 0);
  }
  pen.form(main, blobOf(mirrored([[-0.25, -0.76], [-0.23, -0.92], [-0.13, -0.985], [-0.04, -0.93]])));
  for (const s of [-1, 1]) drawEye(pen, s * 0.125, -0.905, skin, mood);
  const head = blobOf(mirrored([[-0.14, 0.13], [-0.32, 0.07], [-0.37, -0.09], [-0.3, -0.29], [-0.31, -0.47], [-0.38, -0.62], [-0.32, -0.79], [-0.14, -0.845]]));
  pen.form(main, head);
  pen.clip(head, () => {
    pen.form(soft, blobOf(mirrored([[-0.3, -0.72], [-0.24, -0.82], [-0.1, -0.84]])), 0);
    pen.form(dark, blobOf(mirrored([[-0.2, 0.14], [-0.4, 0.06], [-0.4, -0.02], [-0.14, 0.055]])), 0);
  });
  for (const s of [-1, 1]) {
    pen.disc(deep(look, main, 0.6), s * 0.125, -0.755, 0.032, 0.021, s * -0.35);
    if (pen.pixel > 120) for (const [x, y] of [[0.27, -0.68], [0.31, -0.62], [0.25, -0.62]]) pen.disc(dark, s * (x + 0.03), y, 0.007);
  }
  const mouth = blobOf(mirrored([[-0.1, 0.03], [-0.24, 0.0], [-0.285, -0.11], [-0.215, -0.29], [-0.225, -0.46], [-0.285, -0.57], [-0.21, -0.67], [-0.08, -0.688]]));
  pen.form(gum, mouth);
  pen.clip(mouth, () => {
    pen.form(lerpColor(gum, throat, 0.45), blobOf(mirrored([[-0.12, -0.12], [-0.2, -0.26], [-0.19, -0.46], [-0.09, -0.56]])), 0);
    pen.form(throat, blobOf(mirrored([[-0.08, -0.2], [-0.135, -0.3], [-0.12, -0.42], [-0.05, -0.47]])), 0);
    if (pen.pixel > 90) for (const y of [-0.6, -0.56, -0.525]) pen.curve(lerpColor(gum, throat, 0.4), 0.012, [[-0.15, y + 0.012], [0, y - 0.012], [0.15, y + 0.012]]);
    pen.form(tongue, blobOf(mirrored([[-0.07, 0.03], [-0.15, -0.01], [-0.165, -0.14], [-0.1, -0.26], [-0.02, -0.275]])), pen.rim * 0.6);
    pen.line(lerpColor(tongue, throat, 0.4), 0.012, [0, -0.2], [0, -0.05]);
  });
  for (const s of [-1, 1]) {
    pen.form(tooth, limbOf([[s * 0.21, -0.03], [s * 0.232, -0.13], [s * 0.212, -0.215]], [0.045, 0.043, 0.03]));
    pen.form(tooth, limbOf([[s * 0.2, -0.64], [s * 0.205, -0.555]], [0.04, 0.032]));
    pen.form(tooth, boxOf(s * 0.055 - 0.028, -0.085, 0.056, 0.1, 0.022));
    pen.form(tooth, boxOf(s * 0.075 - 0.032, -0.68, 0.064, 0.082, 0.024));
  }
}

const UP = -0.86;
const DOWN = 0.1;
/** Turns a place on the raised upper half or on the lower jaw into a place beside the hinge */
const turned = ([x, y]: Dot, angle: number): Dot => [x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle)];

/** Head from the side with open jaws, the hinge at (0, 0) */
function drawJaws(pen: Pen, kit: Kit, skin: Skin, mood: Mood) {
  const { look, gum, throat, tongue, tooth } = kit;
  const { main, dark, soft } = skin;
  const upper = (p: Dot) => turned(p, UP);
  const lower = (p: Dot) => turned(p, DOWN);
  // The far cheek and the throat
  pen.form(gum, blobOf([upper([0.5, 0.0]), upper([0.24, 0.02]), upper([0.02, 0.06]), lower([0.02, -0.04]), lower([0.26, -0.03]), lower([0.5, -0.05]), polar(0.33, (UP + DOWN) / 2 + 0.3), polar(0.25, (UP + DOWN) / 2), polar(0.33, (UP + DOWN) / 2 - 0.3)]));
  pen.form(throat, blobOf([upper([0.2, 0.04]), upper([0.02, 0.02]), lower([0.02, -0.02]), lower([0.2, -0.05]), polar(0.17, (UP + DOWN) / 2)]), 0);
  pen.at(0, 0, 1, (p) => {
    p.form(tongue, blobOf([[0.08, 0.02], [0.14, -0.08], [0.3, -0.1], [0.37, -0.07], [0.39, 0.02]]), p.rim * 0.6);
    p.form(tooth, limbOf([[0.41, 0.0], [0.45, -0.1], [0.425, -0.18]], [0.042, 0.04, 0.028]));
    p.form(tooth, limbOf([[0.5, 0.0], [0.535, -0.09]], [0.03, 0.024]));
    for (const x of [0.14, 0.215, 0.29]) p.form(tooth, boxOf(x - 0.032, -0.055, 0.064, 0.08, 0.02));
    const jaw = blobOf([[-0.13, 0.02], [0.06, 0.02], [0.24, 0.0], [0.36, -0.035], [0.5, -0.03], [0.565, 0.06], [0.5, 0.17], [0.26, 0.18], [0.02, 0.19], [-0.12, 0.12]]);
    p.form(main, jaw);
    p.clip(jaw, () => p.form(dark, blobOf([[-0.2, 0.12], [0.2, 0.13], [0.45, 0.11], [0.62, 0.08], [0.6, 0.24], [0, 0.26]]), 0));
  }, DOWN);
  pen.at(0, 0, 1, (p) => {
    p.form(tooth, limbOf([[0.4, -0.01], [0.405, 0.1]], [0.038, 0.03]));
    p.form(tooth, limbOf([[0.5, -0.04], [0.51, 0.055]], [0.03, 0.024]));
    for (const x of [0.14, 0.215, 0.29]) p.form(tooth, boxOf(x - 0.032, -0.02, 0.064, 0.075, 0.02));
    p.form(main, blobOf([[-0.15, -0.2], [-0.2, -0.36], [-0.09, -0.39], [-0.03, -0.25]]));
    p.form(gum, blobOf([[-0.12, -0.24], [-0.15, -0.33], [-0.09, -0.345], [-0.065, -0.26]]), 0);
    const top = [blobOf([[0.0, -0.2], [0.01, -0.32], [0.1, -0.33], [0.15, -0.22]]), blobOf([[-0.18, 0.08], [-0.2, -0.13], [-0.1, -0.27], [0.08, -0.27], [0.24, -0.225], [0.36, -0.28], [0.49, -0.275], [0.57, -0.17], [0.55, -0.03], [0.45, 0.02], [0.3, 0.0], [0.18, 0.0], [0.04, 0.03]])];
    p.form(main, top);
    p.clip(top[1], () => p.form(soft, blobOf([[0.0, -0.24], [0.24, -0.195], [0.4, -0.235], [0.52, -0.2], [0.5, -0.3], [0.2, -0.3]]), 0));
    p.disc(deep(look, main, 0.6), 0.475, -0.225, 0.028, 0.019, 0.5);
    for (const [x, y] of [[0.43, -0.12], [0.49, -0.11], [0.46, -0.06]]) p.disc(dark, x, y, 0.008);
    // The eye stays level while the head leans back
    p.at(0.075, -0.265, 1, (e) => drawEye(e, 0, 0, skin, mood), -UP * 0.6);
  }, UP);
}

function drawSide(pen: Pen, kit: Kit, skin: Skin, mood: Mood) {
  const { main, dark, soft } = skin;
  const body = blobOf([[-0.66, 0.1], [-0.68, -0.16], [-0.52, -0.38], [-0.26, -0.44], [0.0, -0.36], [0.1, -0.16], [0.08, 0.12]]);
  pen.form(main, body);
  pen.clip(body, () => {
    pen.form(dark, blobOf([[-0.8, -0.02], [-0.3, -0.08], [0.2, 0.0], [0.2, 0.2], [-0.8, 0.2]]), 0);
    pen.form(soft, blobOf([[-0.48, -0.34], [-0.26, -0.4], [-0.08, -0.35], [-0.26, -0.33]]), 0);
  });
  pen.form(dark, blobOf([[-0.12, -0.12], [0.2, -0.08], [0.5, -0.03], [0.56, 0.06], [0.4, 0.14], [-0.12, 0.14]]));
  pen.at(0.06, -0.2, 1, (p) => drawJaws(p, kit, skin, mood));
}

/** Seen from the front with the mouth shut, 0.52 wide, chin at y = 0.2 */
function drawHead(pen: Pen, kit: Kit, skin: Skin, mood: Mood, extra: 'none' | 'scarf' | 'nightcap') {
  const { look, gum, tooth, red, plum } = kit;
  const { main, dark, soft } = skin;
  for (const s of [-1, 1]) {
    pen.form(main, blobOf([[s * 0.1, -0.22], [s * 0.13, -0.35], [s * 0.21, -0.34], [s * 0.2, -0.22]]));
    pen.form(gum, blobOf([[s * 0.135, -0.24], [s * 0.15, -0.31], [s * 0.185, -0.3], [s * 0.18, -0.23]]), 0);
  }
  pen.form(main, [blobOf(mirrored([[-0.2, 0.02], [-0.18, -0.18], [-0.08, -0.275]])), blobOf(mirrored([[-0.13, 0.2], [-0.26, 0.13], [-0.27, 0.0], [-0.14, -0.08]]))]);
  pen.form(soft, blobOf(mirrored([[-0.12, 0.05], [-0.23, 0.03], [-0.2, -0.03], [-0.1, -0.055]])), 0);
  for (const s of [-1, 1]) {
    pen.disc(deep(look, main, 0.6), s * 0.1, -0.01, 0.03, 0.021, s * -0.4);
    pen.form(tooth, boxOf(s * 0.105 - 0.026, 0.075, 0.052, 0.055, 0.018), pen.rim * 0.8);
    drawEye(pen, s * 0.088, -0.155, skin, mood);
  }
  pen.curve(deep(look, main, 0.68), 0.015, mood === 'worried' ? [[-0.19, 0.12], [-0.07, 0.1], [0.07, 0.115], [0.19, 0.095]] : [[-0.21, 0.09], [-0.1, 0.13], [0.1, 0.13], [0.21, 0.09]]);
  if (extra === 'scarf') {
    // A cloth round a sore cheek
    pen.stroke(deep(look, red, 0.72), 0.07, (c) => traceSmooth(c, [[-0.2, -0.2], [-0.285, 0.0], [-0.17, 0.2], [0.17, 0.2], [0.285, 0.0], [0.2, -0.2], [0, -0.29]]));
    pen.stroke(red, 0.05, (c) => traceSmooth(c, [[-0.2, -0.2], [-0.285, 0.0], [-0.17, 0.2], [0.17, 0.2], [0.285, 0.0], [0.2, -0.2], [0, -0.29]]));
    for (const s of [-1, 1]) pen.form(red, blobOf([[0, -0.29], [s * 0.05, -0.4], [s * 0.14, -0.4], [s * 0.09, -0.29]]));
    pen.ball(red, 0, -0.3, 0.035);
    pen.disc(dark, 0.2, 0.08, 0.001);
  }
  if (extra === 'nightcap') drawNightcap(pen, plum, 0, -0.24);
}

function drawNightcap(pen: Pen, color: string, x: number, y: number) {
  const { look } = pen;
  pen.at(x, y, 1, (p) => {
    const cap = blobOf([[-0.17, 0.02], [-0.13, -0.14], [0.02, -0.24], [0.2, -0.2], [0.31, -0.04], [0.24, -0.06], [0.16, -0.08], [0.17, 0.02]]);
    p.form(color, cap);
    p.clip(cap, () => {
      for (let k = 0; k < 5; k++) p.line(light(look, color, 0.6), 0.03, [-0.2 + k * 0.11, 0.06], [-0.08 + k * 0.12, -0.3]);
    });
    p.form(look.pale, boxOf(-0.19, -0.02, 0.38, 0.06, 0.03));
    p.ball(look.pale, 0.3, -0.01, 0.045);
  });
}

/** Sits on the bank with a magazine, 1 high */
function drawWaiting(pen: Pen, kit: Kit, skin: Skin, act: number, own: number) {
  const { look, red, gold, blue, green, plum, tooth } = kit;
  const { main, dark, soft } = skin;
  pen.form(main, blobOf(mirrored([[-0.14, 0.02], [-0.32, -0.02], [-0.38, -0.2], [-0.3, -0.42], [-0.12, -0.52]])));
  pen.form(soft, blobOf(mirrored([[-0.1, -0.04], [-0.24, -0.1], [-0.24, -0.28], [-0.1, -0.38]])), 0);
  for (const s of [-1, 1]) {
    pen.form(dark, ballOf(s * 0.24, 0.0, 0.13, 0.1));
    for (const k of [-1, 0, 1]) pen.disc(light(look, main, 0.55), s * 0.24 + k * 0.055, 0.045, 0.024, 0.02);
  }
  const mood: Mood = act === 1 ? 'worried' : act === 3 ? 'calm' : 'sleepy';
  pen.at(0, -0.62, 1.12, (p) => drawHead(p, kit, skin, mood, act === 1 ? 'scarf' : 'none'), (own - 0.5) * 0.16);
  if (act === 3) {
    pen.ball(light(look, blue, 0.7), 0.23, -0.56, 0.07, 0.065, 0, pen.rim * 0.7);
  } else {
    // The cover shows a picture, never a word
    const cover = [red, blue, gold, plum][Math.floor(own * 4)];
    const pages = polyOf([[-0.23, -0.4], [0, -0.36], [0.23, -0.4], [0.23, -0.12], [0, -0.08], [-0.23, -0.12]]);
    pen.form(cover, pages);
    pen.line(deep(look, cover, 0.45), 0.012, [0, -0.36], [0, -0.08]);
    pen.form(light(look, cover, 0.72), boxOf(0.045, -0.335, 0.14, 0.15, 0.015), 0);
    if (own < 0.5) {
      pen.form(tooth, blobOf([[0.08, -0.29], [0.115, -0.275], [0.15, -0.29], [0.155, -0.24], [0.135, -0.2], [0.115, -0.23], [0.095, -0.2], [0.075, -0.24]]), pen.rim * 0.6);
    } else {
      pen.form(green, [blobOf([[0.07, -0.26], [0.11, -0.3], [0.155, -0.26], [0.11, -0.22]]), polyOf([[0.075, -0.26], [0.05, -0.3], [0.05, -0.22]])], 0);
    }
    for (const y of [-0.31, -0.25, -0.19]) pen.line(light(look, cover, 0.6), 0.016, [-0.17, y + 0.01], [-0.06, y + 0.025]);
  }
  for (const s of [-1, 1]) pen.form(main, limbOf(act === 3 ? [[s * 0.3, -0.34], [s * 0.3, -0.2], [s * 0.12, -0.15]] : [[s * 0.31, -0.36], [s * 0.35, -0.22], [s * 0.24, -0.2]], [0.08, 0.075, 0.07]));
}

// scheme-mode: semantic — hides, gums and water are mixed from the nearest hues of the palette
export const hippoYawnDentists: PatternGenerator = {
  name: 'hippo-yawn-dentists',
  displayName: 'Hippo Yawn Dentists',
  description:
    'Hippos hold their mouths wide open for the dentists of the river: small birds with brushes, a monkey with a mirror, a frog who counts the teeth on beads and a turtle with the rinsing bucket. Others wait on the bank with a magazine, and one hippo only yawned.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hippoSize = getParam(options, paramDefs, 'hippoSize');
    const dentists = getParam(options, paramDefs, 'dentists');
    const river = getParam(options, paramDefs, 'river');
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 8);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const level = (day: number, dark: number) => (night ? dark : day);
    const unit = unitOf(Math.min(width, height) / getOversampleScale(options), getParam(options, paramDefs, 'granularity'), 90);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.004);

    const Z = 0.385 * hippoSize;
    const [stepX, stepY] = [Z * 1.42, Z * 1.02];
    const water = lerpColor(lerpColor(near(look, 185, level(0.62, 0.26)), near(look, 150, level(0.66, 0.28)), 0.5), bg, look.single ? 0.5 : 0.08);
    const [wave, foam] = [deep(look, water, level(0.16, 0.3)), light(look, water, level(0.5, 0.3))];
    const mud = near(look, 32, level(0.62, 0.36));
    const skins = [[290, 0.46], [350, 0.6], [225, 0.5], [18, 0.44], [320, 0.56]].map(([hue, tone]): Skin => {
      const main = lerpColor(near(look, hue, tone), near(look, 300, tone), 0.35);
      return { main, dark: deep(look, main, 0.24), soft: light(look, main, 0.24) };
    });
    const gum = near(look, 355, 0.7);
    const kit: Kit = {
      look,
      gum,
      throat: deep(look, near(look, 350, 0.4), 0.35),
      tongue: light(look, near(look, 350, 0.62), 0.12),
      tooth: lerpColor(pale, near(look, 45, 0.9), 0.25),
      red: near(look, 6, 0.5),
      gold: near(look, 45, 0.76),
      blue: near(look, 212, 0.44),
      green: near(look, 130, 0.46),
      plum: near(look, 285, 0.38),
      fur: near(look, 26, 0.4),
      wood: near(look, 24, 0.5),
    };
    const plumage = [kit.red, kit.gold, kit.blue, kit.plum, ...brights.map((color) => toned(look, color, 0.55))];
    const reed = near(look, 110, level(0.46, 0.42));

    pen.flat(water, -w, -h, w * 2, h * 2);
    const lane = (row: number, x: number) => (row + scene[0]) * stepY + Math.sin(x * 1.6 + scene[1] * 6 + row * 0.9) * 0.05 * hippoSize;
    // Long soft ripples over the whole river
    const rippleStep = 0.075;
    for (let j = Math.floor(-h / rippleStep) - 1; j <= h / rippleStep + 1; j++) for (let i = Math.floor(-w / 0.34) - 1; i <= w / 0.34 + 1; i++) {
      const own = rolls(place(1, i, j), 4);
      if (own[0] > 0.3 + river * 0.45) continue;
      const [x, y, long] = [(i + own[1]) * 0.34, (j + own[2] * 0.6) * rippleStep, 0.05 + own[3] * 0.09];
      pen.curve(own[3] < 0.55 ? wave : foam, 0.0055, [[x - long, y], [x - long * 0.4, y - 0.008], [x + long * 0.2, y + 0.005], [x + long, y - 0.002]]);
    }

    /** Draws a thing that stands in the water: cut off at the water line, with rings around it */
    const wade = (p: Pen, half: number, draw: () => void, x = 0) => {
      p.ctx.save();
      p.ctx.beginPath();
      p.ctx.rect(-4, -6, 8, 6);
      p.ctx.ellipse(x, 0, half, 0.075, 0, 0, Math.PI);
      p.ctx.clip();
      draw();
      p.ctx.restore();
      p.stroke(foam, 0.017, (c) => c.ellipse(x, 0.004, half * 1.02, 0.082, 0, 0.02 * Math.PI, 0.98 * Math.PI));
      p.stroke(wave, 0.012, (c) => c.ellipse(x, 0.012, half * 1.16, 0.115, 0, 0.12 * Math.PI, 0.84 * Math.PI));
      p.stroke(foam, 0.009, (c) => c.ellipse(x, 0.016, half * 1.3, 0.15, 0, 0.3 * Math.PI, 0.62 * Math.PI));
    };
    const drawReeds = (p: Pen, own: number) => {
      for (let k = -3; k < 4; k++) {
        const high = 0.55 + 0.45 * frac(own * 9 + k * 0.618);
        const lean = k * 0.09 + (own - 0.5) * 0.2;
        p.form(k % 2 ? deep(look, reed, 0.22) : reed, blobOf([[k * 0.055 - 0.025, 0.04], [k * 0.07 + lean * 0.3 - 0.03, -high * 0.55], [k * 0.05 + lean, -high], [k * 0.07 + lean * 0.3 + 0.03, -high * 0.5], [k * 0.055 + 0.025, 0.04]]), p.rim * 0.7);
        if (k % 3 === 0) {
          p.line(deep(look, reed, 0.3), 0.022, [k * 0.055, 0], [k * 0.05 - lean * 0.4, -high * 1.02]);
          p.limb(kit.wood, [[k * 0.05 - lean * 0.4, -high * 0.98], [k * 0.05 - lean * 0.44, -high * 1.2]], [0.036, 0.034]);
        }
      }
    };

    type Act = 'count' | 'mirror' | 'floss' | 'hang' | 'brush' | 'done' | 'yawn' | 'rinse' | 'team' | 'lamp';
    const ACTS: readonly Act[] = ['count', 'mirror', 'hang', 'floss', 'team', 'brush', 'yawn', 'rinse', 'lamp', 'done'];
    const birds = (own: readonly number[]) => (p: Pen, x: number, y: number, size: number, tool: Tool, k: number, mirror = false, flying = false, turn = 0) =>
      p.at(x, y, size, (q) => drawBird(q, kit, nth(plumage, own[2] * 20 + k * 3), tool, flying, frac(own[3] + k * 0.41)), turn, mirror, 0.06);

    const drawPatient = (p: Pen, act: Act, skin: Skin, own: readonly number[]) => {
      const bird = birds(own);
      /** Helpers come in the order of their importance */
      const here = (rank: number) => own[4] * 0.3 + rank * 0.24 < dentists;
      const frog = (x: number, y: number, size: number, tool = true) => p.at(x, y, size, (q) => drawFrog(q, kit, tool), 0, false, 0.055);
      const monkey = (x: number, y: number, size: number, mirror = false, hang = false, turn = 0) => p.at(x, y, size, (q) => drawMonkey(q, kit, hang, own[5]), turn, mirror, 0.05);
      const foamAt = (x: number, y: number) => {
        for (const [dx, dy, r] of [[0, 0, 0.034], [0.04, -0.025, 0.026], [-0.036, -0.02, 0.024], [0.01, -0.045, 0.022]]) p.ball(pale, x + dx, y + dy, r, r, 0, p.rim * 0.5);
      };
      switch (act) {
        case 'count':
        case 'hang':
        case 'team':
        case 'yawn':
        case 'lamp': {
          wade(p, 0.52, () => {
            drawGape(p, kit, skin, act === 'yawn' ? 'sleepy' : act === 'team' ? 'worried' : act === 'hang' ? 'calm' : 'brave');
            if (act === 'yawn') drawNightcap(p, kit.plum, 0, -0.96);
          });
          if (act === 'count') {
            if (here(0)) frog(0.01, -0.03, 0.3);
            if (here(1)) bird(p, -0.33, -0.08, 0.24, 'brush', 0);
            if (here(2)) bird(p, 0.17, -0.835, 0.22, 'none', 1, true);
          } else if (act === 'hang') {
            if (here(0)) monkey(-0.06, -0.12, 0.38, false, true);
            if (here(1)) bird(p, 0.36, -0.08, 0.23, 'lamp', 0, true);
          } else if (act === 'team') {
            for (const [k, x, y, m] of [[0, -0.36, -0.07, false], [1, 0.37, -0.07, true], [2, -0.24, -0.83, false]] as const) if (here(k)) {
              if (k < 2) foamAt(k ? 0.2 : -0.2, -0.2);
              bird(p, x, y, 0.25, k < 2 ? 'brush' : 'none', k, m);
            }
            if (here(3)) frog(0.0, 0.0, 0.24, false);
          } else if (act === 'yawn') {
            // Nobody has told the staff
            if (here(0)) bird(p, 0.52, -0.52, 0.25, 'brush', 0, false, true, -0.3);
            if (here(1)) bird(p, -0.52, -0.6, 0.23, 'none', 1, true, true, 0.3);
          } else {
            if (here(0)) bird(p, -0.02, -0.06, 0.27, 'lamp', 0);
            if (here(1)) bird(p, 0.39, -0.07, 0.24, 'brush', 1, true);
            if (here(2)) bird(p, -0.1, -0.835, 0.22, 'none', 2);
          }
          break;
        }
        case 'mirror':
        case 'brush':
        case 'rinse': {
          p.at(-0.08, 0, 1, (q) => {
            wade(q, 0.66, () => drawSide(q, kit, skin, act === 'rinse' ? 'calm' : act === 'mirror' ? 'worried' : 'brave'), -0.03);
            const tip = turned([0.46, -0.03], DOWN);
            const nose = turned([0.52, -0.24], UP);
            const jaw: Dot = [0.06 + tip[0], -0.2 + tip[1]];
            if (act === 'mirror') {
              if (here(0)) q.at(jaw[0] + 0.09, jaw[1] + 0.02, 0.4, (m) => drawMonkey(m, kit, false, own[5]), 0, true, 0.05);
              if (here(1)) bird(q, 0.06 + nose[0], -0.2 + nose[1], 0.24, 'none', 0, true);
            } else if (act === 'brush') {
              if (here(0)) bird(q, jaw[0] + 0.06, jaw[1] + 0.01, 0.27, 'brush', 0, true);
              if (here(1)) q.at(jaw[0] - 0.26, jaw[1] - 0.02, 0.25, (f) => drawFrog(f, kit, true), 0, false, 0.055);
              if (here(2)) bird(q, -0.26, -0.43, 0.23, 'flower', 1);
            } else {
              // Gargling
              q.curve(light(look, kit.blue, 0.62), 0.03, [[0.26, -0.3], [0.32, -0.56], [0.46, -0.66], [0.56, -0.48]]);
              for (const [x, y, r] of [[0.5, -0.72, 0.03], [0.58, -0.62, 0.022], [0.38, -0.72, 0.022], [0.6, -0.4, 0.02]]) q.ball(light(look, kit.blue, 0.62), x, y, r, r * 1.15, 0, q.rim * 0.5);
              if (here(0)) q.at(0.62, 0.0, 0.3, (t) => wade(t, 0.62, () => drawTurtle(t, kit)), 0, true, 0.045);
              if (here(1)) bird(q, -0.3, -0.43, 0.24, 'brush', 0);
            }
          });
          break;
        }
        case 'floss': {
          // Only the head comes out of the water, and the mouth points at the sky
          wade(p, 0.4, () => p.at(-0.03, -0.08, 1.08, (q) => drawJaws(q, kit, skin, 'brave'), -0.95));
          const a = turned([0.53, -0.04], DOWN - 0.95);
          const b = turned([0.56, -0.1], UP - 0.95);
          const [from, to]: Dot[] = [[a[0] * 1.08 - 0.03, a[1] * 1.08 - 0.08], [b[0] * 1.08 - 0.03, b[1] * 1.08 - 0.08]];
          if (here(1)) {
            p.curve(deep(look, pale, 0.6), 0.02, [[from[0] + 0.18, from[1] - 0.2], [0.06, -0.42], [to[0] - 0.12, to[1] - 0.18]]);
            p.curve(pale, 0.012, [[from[0] + 0.18, from[1] - 0.2], [0.06, -0.42], [to[0] - 0.12, to[1] - 0.18]]);
          }
          if (here(0)) bird(p, from[0] + 0.05, from[1] - 0.02, 0.27, 'floss', 0, true);
          if (here(1)) bird(p, to[0] + 0.02, to[1] - 0.01, 0.27, 'floss', 1);
          break;
        }
        default: {
          wade(p, 0.46, () => {
            p.form(skin.dark, blobOf(mirrored([[-0.3, 0.1], [-0.46, 0], [-0.44, -0.26], [-0.2, -0.42]])));
            p.at(0, -0.2, 1.35, (q) => drawHead(q, kit, skin, 'calm', 'none'));
          });
          // The teeth shine
          for (const [x, y, r] of [[-0.2, -0.14, 0.06], [0.19, -0.04, 0.045]]) p.form(pale, polyOf(range(0, 7).map((k) => polar(k % 2 ? r * 0.3 : r, k * 0.785, x, y))), p.rim * 0.5);
          if (here(0)) bird(p, 0.02, -0.565, 0.27, 'flower', 0);
        }
      }
    };

    const bankAt = Math.floor(scene[2] * 4);
    const isBank = (row: number) => wrapIndex(row - bankAt, 4) === 0;
    const [r0, r1] = [Math.floor(-h / stepY - scene[0]) - 1, Math.ceil(h / stepY - scene[0]) + 2];
    for (let row = r0; row <= r1; row++) {
      const bank = isBank(row);
      const step = bank ? Z * 0.98 : stepX;
      const shift = (wrapIndex(row, 2) * 0.5 + scene[3]) * step;
      const [c0, c1] = [Math.floor((-w - shift) / step) - 1, Math.ceil((w - shift) / step) + 1];
      if (bank) {
        const xs = range(Math.floor(-w / 0.09) - 1, Math.ceil(w / 0.09) + 1).map((i) => i * 0.09);
        const edge = (x: number, k: number) => Math.sin(x * 5 + k * 3 + scene[4] * 6) * 0.018 + Math.sin(x * 9 + k) * 0.008;
        const strip = (top: number, bottom: number): Trace => (c) => {
          xs.forEach((x, i) => (i ? c.lineTo(x, lane(row, x) + top + edge(x, 1)) : c.moveTo(x, lane(row, x) + top + edge(x, 1))));
          for (const x of [...xs].reverse()) c.lineTo(x, lane(row, x) + bottom + edge(x, 2));
          c.closePath();
        };
        pen.form(foam, strip(-Z * 0.4, Z * 0.21), 0);
        pen.form(deep(look, mud, 0.35), strip(-Z * 0.36, Z * 0.17), 0);
        pen.form(mud, strip(-Z * 0.36, Z * 0.12), 0.004);
        // The bench is one long log
        for (const [dy, tone, thick] of [[-0.05, deep(look, kit.wood, 0.5), 0.17], [-0.06, kit.wood, 0.14], [-0.09, light(look, kit.wood, 0.3), 0.03]] as const) pen.stroke(tone, Z * thick, (c) => xs.forEach((x, i) => (i ? c.lineTo(x, lane(row, x) + dy * Z) : c.moveTo(x, lane(row, x) + dy * Z))));
      }
      for (let col = c0; col <= c1; col++) {
        const own = rolls(place(2, col, row), 12);
        const x = (col + (bank ? 0 : (own[0] - 0.5) * 0.12)) * step + shift;
        const y = lane(row, x) + (bank ? 0 : (own[1] - 0.5) * 0.1 * Z);
        const skin = nth(skins, col * 2 + row * 3 + Math.floor(scene[5] * 5));
        if (own[6] < river) pen.at(x + step * 0.5, y - Z * (bank ? 0.28 : 0.16), Z * (0.42 + own[7] * 0.24), (p) => (bank ? drawReeds(p, own[8]) : wade(p, 0.3, () => drawReeds(p, own[8]))), 0, false, 0.02);
        if (bank) {
          const act = wrapIndex(col + row + Math.floor(scene[6] * 5), 5);
          pen.at(x, y, Z * 0.94, (p) => {
            p.disc(withAlpha(ink, 0.2), 0, 0.05, 0.42, 0.08);
            drawWaiting(p, kit, skin, act, own[9]);
          }, 0, false, 0.013);
        } else pen.at(x, y, Z, (p) => drawPatient(p, nth(ACTS, col * 3 + row * 4 + Math.floor(scene[7] * ACTS.length)), skin, own), 0, own[10] < 0.5, 0.012);
        // Lily pads float in front
        if (!bank && own[11] < river * 0.75) pen.at(x - step * (0.36 + own[9] * 0.2), y + Z * (0.2 + own[8] * 0.12), Z * (0.13 + own[7] * 0.06), (p) => {
          for (const [px, py, r] of [[0, 0, 1], [1.5, 0.35, 0.68]]) {
            p.form(reed, (c) => {
              c.moveTo(px, py);
              c.ellipse(px, py, r, r * 0.42, 0, 0.35, TAU - 0.25);
              c.closePath();
            });
            for (const a of [1.4, 2.6, 3.8, 5]) p.line(deep(look, reed, 0.28), 0.05, [px, py], [px + Math.cos(a) * r * 0.75, py + Math.sin(a) * r * 0.32]);
          }
          if (own[9] < 0.55) for (const a of [-1, 1, -0.5, 0.5, 0]) p.form(light(look, kit.red, 0.55), blobOf([[0, -0.05], polar(0.4, a - 1.9, 0, -0.05), polar(0.72, a - 1.57, 0, -0.05), polar(0.4, a - 1.24, 0, -0.05)]));
        }, 0, own[9] < 0.3, 0.06);
      }
    }
    ctx.restore();
  },
};
