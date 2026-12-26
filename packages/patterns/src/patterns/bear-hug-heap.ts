import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bearSize', label: 'Bear Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'squeeze', label: 'Squeeze (loose to tight)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'guests', label: 'Small Guests', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.75 }),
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
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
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
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, blobOf(points), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, polyOf(points), rim);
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

// ── Cells that press against each other ─────────

interface Site {
  x: number;
  y: number;
  /** Bigger bears push the border away from themselves */
  weight: number;
}

/** The part of the plane that belongs to `site`: a box cut by the borders to all neighbours */
function cellOf(site: Site, others: readonly Site[], reach: number): Dot[] {
  let cell: Dot[] = [[-reach, -reach], [reach, -reach], [reach, reach], [-reach, reach]];
  for (const other of others) {
    const [dx, dy] = [other.x - site.x, other.y - site.y];
    const limit = (dx * dx + dy * dy + site.weight - other.weight) / 2;
    const side = ([x, y]: Dot) => x * dx + y * dy - limit;
    const next: Dot[] = [];
    cell.forEach((a, i) => {
      const b = cell[(i + 1) % cell.length];
      const [sa, sb] = [side(a), side(b)];
      if (sa <= 0) next.push(a);
      if (sa < 0 !== sb < 0 && sa !== sb) next.push(between(a, b, sa / (sa - sb)));
    });
    cell = next;
    if (cell.length < 3) return [];
  }
  return cell;
}

/** A polygon as a soft body: straight where neighbours press, round at the corners */
const softOf = (cell: readonly Dot[], shrink: number, round: number): Trace => (c) => {
  const points = cell.map(([x, y]): Dot => {
    const far = Math.hypot(x, y) || 1;
    return [x * (1 - shrink / far), y * (1 - shrink / far)];
  });
  points.forEach((point, i) => {
    const [before, after] = [points[(i + points.length - 1) % points.length], points[(i + 1) % points.length]];
    const [a, b] = [between(point, before, round), between(point, after, round)];
    if (i) c.lineTo(...a);
    else c.moveTo(...a);
    c.quadraticCurveTo(...point, ...b);
  });
  c.closePath();
};

// ── Bears: sizes in steps of the heap, the head is about 0.56 wide ─────────

type Coat = 'plain' | 'moon' | 'panda' | 'ticks' | 'stripes' | 'patches' | 'dots' | 'glasses';
interface Fur {
  coat: Coat;
  main: string;
  /** Muzzle, belly and pads of the ears */
  soft: string;
  dark: string;
  /** Second colour of the coat */
  mark: string;
}
type Mood = 'sleep' | 'bliss' | 'awake' | 'help';

/** Fur strokes and spots inside the body, `reach` wide on every side */
function drawCoat(pen: Pen, fur: Fur, reach: number, own: number) {
  const { coat, main, mark, dark, soft } = fur;
  if (coat === 'stripes') for (let k = -4; k < 5; k++) pen.curve(mark, 0.075, [[-reach, k * 0.2 + 0.06], [-reach * 0.4, k * 0.2 - 0.03], [reach * 0.4, k * 0.2 + 0.05], [reach, k * 0.2 - 0.04]]);
  if (coat === 'dots') for (let j = -4; j < 5; j++) for (let i = -4; i < 5; i++) pen.disc(mark, (i + (j & 1) * 0.5) * 0.2, j * 0.16, 0.04);
  if (coat === 'patches') for (let k = 0; k < 7; k++) {
    const [x, y] = [(frac(own + k * 0.7549) - 0.5) * reach * 2, (frac(own * 3 + k * 0.5698) - 0.5) * reach * 2];
    pen.form(mark, blobOf([[x - 0.14, y], [x - 0.04, y - 0.12], [x + 0.12, y - 0.07], [x + 0.13, y + 0.07], [x - 0.02, y + 0.11]]), 0);
  }
  if (coat === 'panda') pen.form(mark, blobOf([[-reach * 1.2, -0.08], [0, 0.02], [reach * 1.2, -0.08], [reach * 1.2, 0.2], [0, 0.26], [-reach * 1.2, 0.2]]), 0);
  if (coat === 'moon') pen.curve(soft, 0.085, [[-0.24, 0.12], [-0.1, 0.24], [0.1, 0.24], [0.24, 0.12]]);
  if (coat === 'plain' || coat === 'glasses' || coat === 'moon' || coat === 'ticks') {
    const tone = coat === 'ticks' ? mark : lerpColor(main, dark, 0.65);
    pen.stroke(tone, coat === 'ticks' ? 0.022 : 0.016, (c) => {
      for (let j = -5; j < 6; j++) for (let i = -5; i < 6; i++) {
        const x = (i + (j & 1) * 0.5) * 0.16 + Math.sin(i * 7 + j * 3 + own * 9) * 0.03;
        const y = j * 0.125 + Math.cos(i * 5 + j * 11) * 0.025;
        c.moveTo(x - 0.022, y - 0.02);
        c.quadraticCurveTo(x, y + 0.035, x + 0.022, y - 0.02);
      }
    });
  }
}

/** Head from the front, the middle at (0, 0) */
function drawHead(pen: Pen, fur: Fur, mood: Mood, blush: string) {
  const { look } = pen;
  const { coat, main, soft, dark, mark } = fur;
  const ear = coat === 'panda' ? mark : main;
  for (const s of [-1, 1]) {
    pen.ball(ear, s * 0.2, -0.185, 0.092, 0.088);
    pen.disc(coat === 'panda' ? light(look, mark, 0.25) : soft, s * 0.2, -0.18, 0.052, 0.048);
  }
  const skull = blobOf([[0, -0.262], [0.16, -0.225], [0.268, -0.085], [0.283, 0.055], [0.2, 0.18], [0, 0.23], [-0.2, 0.18], [-0.283, 0.055], [-0.268, -0.085], [-0.16, -0.225]]);
  pen.form(main, skull);
  pen.clip(skull, () => {
    pen.form(lerpColor(main, dark, 0.55), blobOf([[-0.4, 0.05], [-0.2, 0.14], [0, 0.185], [0.2, 0.14], [0.4, 0.05], [0.3, 0.4], [-0.3, 0.4]]), 0);
    if (coat === 'stripes') for (const [x, y, wide] of [[0, -0.22, 0.09], [0, -0.165, 0.055]]) pen.curve(mark, 0.026, [[x - wide, y], [x, y + 0.016], [x + wide, y]]);
    if (coat === 'patches') pen.form(mark, blobOf([[0.02, -0.14], [0.12, -0.24], [0.27, -0.12], [0.24, 0.05], [0.1, 0.02]]), 0);
    if (coat === 'dots') for (const [x, y] of [[-0.06, -0.2], [0.06, -0.2], [0, -0.15]]) pen.disc(mark, x, y, 0.022);
    if (coat === 'panda') for (const s of [-1, 1]) pen.disc(mark, s * 0.112, -0.028, 0.06, 0.078, s * 0.55);
    if (coat === 'glasses') for (const s of [-1, 1]) pen.arc(soft, 0.038, s * 0.112, -0.03, 0.078, s > 0 ? 0.75 * Math.PI : -0.55 * Math.PI, s > 0 ? 2.45 * Math.PI : 1.15 * Math.PI);
    if (coat === 'ticks' || coat === 'plain') for (const x of [-0.045, 0, 0.045]) pen.line(coat === 'ticks' ? mark : dark, 0.016, [x, -0.235], [x * 0.8, -0.19]);
  });
  for (const s of [-1, 1]) pen.disc(withAlpha(blush, 0.6), s * 0.192, 0.062, 0.042, 0.03);
  pen.form(soft, blobOf([[-0.12, 0.085], [-0.07, 0.02], [0.07, 0.02], [0.12, 0.085], [0.075, 0.155], [-0.075, 0.155]]), 0);
  const line = coat === 'panda' ? soft : look.ink;
  for (const s of [-1, 1]) {
    const x = s * 0.112;
    if (mood === 'sleep') pen.arc(line, 0.021, x, -0.05, 0.043, 0.1 * Math.PI, 0.9 * Math.PI);
    else if (mood === 'bliss') pen.arc(line, 0.021, x, -0.012, 0.043, 1.1 * Math.PI, 1.9 * Math.PI);
    else {
      if (coat !== 'panda') pen.disc(light(look, main, 0.6), x, -0.03, 0.042, 0.044);
      pen.disc(coat === 'panda' ? look.pale : look.ink, x, -0.028, 0.027, 0.031);
      pen.disc(coat === 'panda' ? look.ink : look.pale, x + 0.009, -0.038, 0.01);
      pen.line(line, 0.016, [x - 0.04, mood === 'help' ? -0.093 + s * -0.014 : -0.095], [x + 0.04, mood === 'help' ? -0.093 + s * 0.014 : -0.095]);
    }
  }
  pen.form(look.ink, blobOf([[-0.044, 0.028], [0, 0.018], [0.044, 0.028], [0.016, 0.066], [-0.016, 0.066]]), 0);
  pen.disc(look.pale, -0.012, 0.031, 0.011, 0.006);
  if (mood === 'help') pen.ball(look.ink, 0, 0.11, 0.024, 0.027, 0, 0);
  else {
    pen.line(look.ink, 0.014, [0, 0.06], [0, 0.09]);
    for (const s of [-1, 1]) pen.arc(look.ink, 0.014, s * 0.029, 0.086, 0.029, s > 0 ? 0.05 * Math.PI : 0.1 * Math.PI, s > 0 ? 0.9 * Math.PI : 0.95 * Math.PI);
  }
}

/** The badger who joined by mistake */
function drawBadger(pen: Pen) {
  const { look } = pen;
  const [white, black, grey] = [look.pale, lerpColor(look.ink, look.pale, 0.1), lerpColor(look.ink, look.pale, 0.45)];
  for (const s of [-1, 1]) {
    pen.ball(black, s * 0.17, -0.18, 0.06, 0.055);
    pen.disc(white, s * 0.175, -0.19, 0.032, 0.028);
  }
  const skull = blobOf([[0, -0.235], [0.15, -0.19], [0.225, -0.03], [0.13, 0.12], [0.075, 0.22], [0, 0.245], [-0.075, 0.22], [-0.13, 0.12], [-0.225, -0.03], [-0.15, -0.19]]);
  pen.form(white, skull);
  pen.clip(skull, () => {
    for (const s of [-1, 1]) {
      pen.form(black, blobOf([[s * 0.05, -0.26], [s * 0.14, -0.22], [s * 0.16, -0.04], [s * 0.1, 0.14], [s * 0.03, 0.2], [s * 0.05, 0.02]]), 0);
      pen.form(grey, blobOf([[s * 0.19, -0.12], [s * 0.3, -0.1], [s * 0.2, 0.12], [s * 0.15, 0.1]]), 0);
    }
  });
  for (const s of [-1, 1]) {
    pen.disc(lerpColor(look.ink, look.pale, 0.75), s * 0.1, -0.035, 0.036);
    pen.disc(look.ink, s * 0.1 + 0.008, -0.03, 0.02);
    pen.line(white, 0.014, [s * 0.075, -0.1 - s * 0.012], [s * 0.13, -0.1 + s * 0.012]);
  }
  pen.form(look.ink, blobOf([[-0.045, 0.165], [0, 0.15], [0.045, 0.165], [0.018, 0.205], [-0.018, 0.205]]), 0);
  pen.line(look.ink, 0.014, [-0.035, 0.226], [0.035, 0.222]);
}

/** An arm with its paw. The paw lies flat and shows four claws, or shows its pads. */
function drawArm(pen: Pen, fur: Fur, path: readonly Dot[], open = false, size = 1) {
  const { look } = pen;
  const color = fur.coat === 'panda' ? fur.mark : fur.main;
  const [from, to] = [path[path.length - 2], path[path.length - 1]];
  const a = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const wide = 0.1 * size;
  const widths = path.map((_, i) => wide * mix(1.12, 0.88, i / (path.length - 1)));
  pen.form(withAlpha(look.ink, 0.2), limbOf(path.map(([x, y]): Dot => [x + 0.012, y + 0.04]), widths), 0);
  const claws = [-0.62, -0.2, 0.2, 0.62].map((k) => limbOf([polar(wide * 0.92, a + k, ...to), polar(wide * 1.42, a + k * 0.9, ...to)], [wide * 0.17, wide * 0.05]));
  if (!open) pen.form(lerpColor(look.ink, look.pale, 0.72), claws, pen.rim * 0.7);
  const paw = [-0.62, -0.2, 0.2, 0.62].map((k) => ballOf(...polar(wide * 0.78, a + k, ...to), wide * 0.36));
  pen.form(color, [limbOf(path, widths), ballOf(...to, wide * 0.98), ...paw]);
  if (fur.coat === 'stripes') pen.clip(limbOf(path, widths), () => {
    for (let k = 1; k < 6; k++) {
      const p = between(path[0], path[path.length - 1], k / 6);
      pen.line(fur.mark, 0.035, polar(0.2, a + 1.57, ...p), polar(0.2, a - 1.57, ...p));
    }
  });
  if (open) {
    const pad = light(look, fur.soft, 0.1);
    pen.disc(pad, ...polar(-wide * 0.1, a, ...to), wide * 0.5, wide * 0.6, a);
    for (const k of [-0.62, -0.2, 0.2, 0.62]) pen.disc(pad, ...polar(wide * 0.86, a + k, ...to), wide * 0.2);
  } else if (pen.pixel > 90) for (const k of [-0.42, 0, 0.42]) pen.line(deep(look, color, 0.4), 0.012, polar(wide * 0.62, a + k, ...to), polar(wide * 1.02, a + k, ...to));
}

/** The sole of a foot, 0.24 high, toes up */
function drawSole(pen: Pen, fur: Fur, x: number, y: number, turn: number, size = 1) {
  pen.at(x, y, size, (p) => {
    const color = fur.coat === 'panda' ? fur.mark : fur.main;
    const pad = fur.coat === 'panda' ? light(p.look, fur.mark, 0.4) : fur.soft;
    p.form(color, [blobOf([[-0.1, -0.03], [-0.075, -0.115], [0.075, -0.115], [0.1, -0.03], [0.075, 0.105], [-0.075, 0.105]]), ...[-0.075, -0.026, 0.026, 0.075].map((dx) => ballOf(dx, -0.115 + Math.abs(dx) * 0.35, 0.036))]);
    p.disc(pad, 0, 0.022, 0.056, 0.066);
    for (const dx of [-0.072, -0.026, 0.026, 0.072]) p.disc(pad, dx, -0.1 + Math.abs(dx) * 0.35, 0.02, 0.023);
  }, turn);
}

// ── Small guests: about 0.3 high, looking out of a gap at (0, 0) ─────────

interface Kit {
  look: Look;
  red: string;
  gold: string;
  blue: string;
  green: string;
  plum: string;
  rose: string;
}
type Guest = (pen: Pen, kit: Kit) => void;
const eyes = (pen: Pen, x: number, y: number, r = 0.012) => {
  for (const s of [-1, 1]) pen.disc(pen.look.ink, s * x, y, r, r * 1.2);
};
const GUESTS: readonly Guest[] = [
  // Mouse
  (p, { look, rose }) => {
    const fur = lerpColor(look.ink, look.pale, 0.66);
    for (const s of [-1, 1]) {
      p.ball(fur, s * 0.085, -0.17, 0.062);
      p.disc(rose, s * 0.085, -0.168, 0.038);
    }
    p.blob(fur, [[-0.095, 0.03], [-0.095, -0.08], [0, -0.155], [0.095, -0.08], [0.095, 0.03], [0, 0.07]]);
    eyes(p, 0.036, -0.075);
    p.disc(rose, 0, -0.04, 0.015);
    for (const s of [-1, 1]) {
      p.line(look.ink, 0.006, [s * 0.025, -0.035], [s * 0.085, -0.045]);
      p.ball(rose, s * 0.045, 0.035, 0.02, 0.016, 0, p.rim * 0.7);
    }
  },
  // Hedgehog
  (p, { look, gold }) => {
    const spine = lerpColor(deep(look, gold, 0.55), look.ink, 0.2);
    p.poly(spine, range(0, 25).map((i) => polar(i % 2 ? 0.11 : 0.165, Math.PI * (0.92 + (i / 25) * 1.16), 0, -0.02)));
    p.blob(light(look, gold, 0.62), [[-0.085, 0.045], [-0.09, -0.05], [0, -0.1], [0.09, -0.05], [0.085, 0.045], [0, 0.075]]);
    eyes(p, 0.038, -0.03);
    p.disc(look.ink, 0, 0.01, 0.018, 0.014);
  },
  // Chick
  (p, { look, gold, red }) => {
    p.blob(gold, [[-0.1, 0.05], [-0.115, -0.05], [-0.07, -0.16], [0, -0.185], [0.07, -0.16], [0.115, -0.05], [0.1, 0.05], [0, 0.08]]);
    p.curve(gold, 0.018, [[0, -0.18], [0.015, -0.22], [0.045, -0.225]]);
    eyes(p, 0.042, -0.095);
    p.poly(red, [[-0.028, -0.07], [0.028, -0.07], [0, -0.03]], p.rim * 0.7);
    p.arc(deep(look, gold, 0.3), 0.01, -0.07, 0.0, 0.04, 0.2, 2);
    p.arc(deep(look, gold, 0.3), 0.01, 0.07, 0.0, 0.04, 1.1, 2.9);
  },
  // Rabbit
  (p, { look, rose }) => {
    const fur = lerpColor(look.pale, look.ink, 0.06);
    for (const s of [-1, 1]) {
      p.limb(fur, [[s * 0.04, -0.12], [s * 0.06, -0.24], [s * (s > 0 ? 0.1 : 0.05), -0.33]], [0.03, 0.036, 0.024]);
      p.line(rose, 0.018, [s * 0.05, -0.17], [s * (s > 0 ? 0.085 : 0.052), -0.29]);
    }
    p.blob(fur, [[-0.1, 0.03], [-0.1, -0.08], [0, -0.155], [0.1, -0.08], [0.1, 0.03], [0, 0.07]]);
    eyes(p, 0.045, -0.06);
    p.disc(rose, 0, -0.028, 0.016, 0.012);
    p.curve(look.ink, 0.008, [[-0.02, 0], [0, -0.012], [0.02, 0]]);
  },
  // Frog
  (p, { look, green }) => {
    p.form(green, [ballOf(-0.06, -0.12, 0.04), ballOf(0.06, -0.12, 0.04), blobOf([[-0.115, 0.01], [-0.09, -0.09], [0.09, -0.09], [0.115, 0.01], [0.07, 0.07], [-0.07, 0.07]])]);
    for (const s of [-1, 1]) {
      p.disc(look.pale, s * 0.06, -0.125, 0.025);
      p.disc(look.ink, s * 0.06, -0.122, 0.014);
    }
    p.arc(look.ink, 0.01, 0, -0.045, 0.055, 0.1 * Math.PI, 0.9 * Math.PI);
  },
  // Owl
  (p, { look, plum, gold }) => {
    p.blob(plum, [[-0.11, 0.05], [-0.115, -0.08], [-0.1, -0.2], [-0.05, -0.16], [0.05, -0.16], [0.1, -0.2], [0.115, -0.08], [0.11, 0.05], [0, 0.08]]);
    for (const s of [-1, 1]) {
      p.disc(light(look, plum, 0.55), s * 0.048, -0.085, 0.045);
      p.arc(look.ink, 0.011, s * 0.048, -0.092, 0.024, 0.1 * Math.PI, 0.9 * Math.PI);
    }
    p.poly(gold, [[-0.018, -0.065], [0.018, -0.065], [0, -0.03]], p.rim * 0.7);
    for (const [x, y] of [[-0.04, 0.0], [0, 0.01], [0.04, 0.0], [-0.02, 0.035], [0.02, 0.035]]) p.arc(light(look, plum, 0.45), 0.009, x, y, 0.017, 0.1, 3);
  },
];

type Act = 'hug' | 'lean' | 'pillow' | 'cub' | 'out' | 'badger' | 'mother' | 'cap' | 'honey';

// scheme-mode: semantic — fur in every colour of the palette, neighbours always differ
export const bearHugHeap: PatternGenerator = {
  name: 'bear-hug-heap',
  displayName: 'Bear Hug Heap',
  description:
    'The whole bear family hugs at once. Bears of every colour press together until no gap is left, each with its arms round the next one. One cub hangs upside down, one bear holds a pillow, one wants out, and a badger has joined by mistake.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bearSize = getParam(options, paramDefs, 'bearSize');
    const squeeze = getParam(options, paramDefs, 'squeeze');
    const guests = getParam(options, paramDefs, 'guests');
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 8);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const S = 0.4 * bearSize;
    // Everything below is measured in steps of the heap
    const unit = unitOf(Math.min(width, height) / getOversampleScale(options), getParam(options, paramDefs, 'granularity'), 90) * S;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.0125);

    const furOf = (coat: Coat, main: string, mark: string): Fur => ({ coat, main, mark, dark: deep(look, main, 0.3), soft: light(look, main, 0.62) });
    const bright = (i: number, tone: number) => toned(look, nth(brights, i + Math.floor(scene[0] * 8)), tone);
    const brown = near(look, 24, 0.42);
    const honey = near(look, 42, 0.7);
    const cream = lerpColor(pale, near(look, 40, 0.85), 0.3);
    const night0 = lerpColor(ink, pale, 0.13);
    const furs: Fur[] = [
      furOf('plain', brown, brown),
      furOf('dots', bright(0, 0.62), light(look, bright(0, 0.62), 0.5)),
      { ...furOf('panda', cream, night0), dark: deep(look, cream, 0.2), soft: pale },
      furOf('stripes', bright(1, 0.5), deep(look, bright(1, 0.5), 0.35)),
      furOf('ticks', honey, deep(look, honey, 0.38)),
      { ...furOf('moon', night0, night0), dark: ink, soft: lerpColor(night0, pale, 0.72) },
      furOf('patches', bright(2, 0.66), light(look, bright(2, 0.66), 0.55)),
      furOf('glasses', bright(3, 0.4), bright(3, 0.4)),
      { ...furOf('plain', cream, cream), dark: deep(look, cream, 0.2), soft: pale },
      furOf('ticks', bright(4, 0.52), light(look, bright(4, 0.52), 0.4)),
    ];
    const kit: Kit = {
      look,
      red: near(look, 6, 0.52),
      gold: near(look, 46, 0.76),
      blue: near(look, 212, 0.46),
      green: near(look, 135, 0.5),
      plum: near(look, 285, 0.42),
      rose: near(look, 350, 0.72),
    };

    interface Bear extends Site {
      col: number;
      row: number;
      own: number[];
      size: number;
      act: Act;
      fur: Fur;
      tilt: number;
    }
    const ACTS: readonly Act[] = ['hug', 'pillow', 'lean', 'cap', 'cub', 'hug', 'honey', 'out', 'lean', 'mother', 'hug', 'badger', 'lean'];
    const [stepX, stepY] = [1, 0.86];
    const bears = new Map<string, Bear>();
    const bearAt = (col: number, row: number): Bear => {
      const key = `${col} ${row}`;
      const known = bears.get(key);
      if (known) return known;
      const own = rolls(place(1, col, row), 14);
      const act = nth(ACTS, col * 5 + row * 4 + Math.floor(scene[1] * ACTS.length));
      const size = act === 'cub' ? 0.86 : act === 'badger' ? 0.92 : act === 'mother' ? 1.14 : 0.92 + own[2] * 0.24;
      const tilt = act === 'cub' ? Math.PI + (own[3] - 0.5) * 0.4 : act === 'lean' ? (own[3] < 0.5 ? -1 : 1) * (0.3 + squeeze * 0.28) : (own[3] - 0.5) * 0.4;
      const bear: Bear = {
        x: (col + wrapIndex(row, 2) * 0.5 + scene[2] + (own[0] - 0.5) * 0.2) * stepX,
        y: (row + scene[3] + (own[1] - 0.5) * 0.16) * stepY,
        weight: (size - 1) * 0.55,
        col, row, own, size, act, tilt,
        fur: nth(furs, col * 3 + row * 4 + Math.floor(scene[4] * furs.length)),
      };
      bears.set(key, bear);
      return bear;
    };

    pen.flat(deep(look, brown, night ? 0.75 : 0.62), -w, -h, w * 2, h * 2);
    const rows = range(Math.floor(-h / stepY - scene[3]) - 1, Math.ceil(h / stepY - scene[3]) + 1);
    const cols = range(Math.floor(-w - scene[2]) - 2, Math.ceil(w - scene[2]) + 1);

    // ── First all bodies, so that heads and arms lie on the neighbours
    const lows = new Map<Bear, Dot>();
    for (const row of rows) for (const col of cols) {
      const bear = bearAt(col, row);
      const others: Bear[] = [];
      for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) if (dr || dc) others.push(bearAt(col + dc, row + dr));
      const cell = cellOf(bear, others, 0.95);
      if (cell.length < 3) continue;
      lows.set(bear, cell.reduce((low, corner) => (corner[1] > low[1] ? corner : low)));
      const { fur, act, own } = bear;
      const color = act === 'badger' ? lerpColor(ink, pale, 0.4) : fur.main;
      pen.at(bear.x, bear.y, 1, (p) => {
        const shape = softOf(cell, mix(0.06, 0.0, squeeze), mix(0.46, 0.22, squeeze));
        p.form(color, shape, 0.014);
        p.clip(shape, () => {
          p.form(act === 'badger' ? deep(look, color, 0.3) : lerpColor(color, fur.dark, 0.75), shape, 0);
          p.at(-0.015, -0.05, 0.96, (q) => q.form(color, shape, 0));
          if (p.pixel > 40 && act !== 'badger') drawCoat(p, fur, 0.75, own[5]);
          if (act === 'badger') p.disc(light(look, color, 0.4), 0, 0.3, 0.25, 0.3);
          // Folds where the others press
          if (p.pixel > 70) cell.forEach((corner, i) => {
            const next = cell[(i + 1) % cell.length];
            if (Math.hypot(next[0] - corner[0], next[1] - corner[1]) < 0.3) return;
            for (const [t, long] of [[0.38, 0.12], [0.56, 0.17]]) {
              const [ex, ey] = between(corner, next, t);
              p.curve(deep(look, color, 0.4), 0.011 + 0.006 * squeeze, [[ex * 0.985, ey * 0.985], [ex * (1 - long * 0.5) + 0.02, ey * (1 - long * 0.5)], [ex * (1 - long * (0.5 + squeeze * 0.6)), ey * (1 - long)]]);
            }
          });
        });
      });
    }

    // ── Then arms, heads, feet and guests from the back to the front
    const scarf = (p: Pen, color: string) => {
      p.limb(color, [[-0.2, 0.16], [0, 0.235], [0.2, 0.16]], [0.048, 0.055, 0.048]);
      p.limb(color, [[0.11, 0.22], [0.15, 0.34], [0.13, 0.42]], [0.045, 0.05, 0.05]);
      for (const [x, y] of [[-0.12, 0.2], [0, 0.235], [0.13, 0.32]]) p.disc(light(look, color, 0.6), x, y, 0.018);
    };
    const nightcap = (p: Pen, color: string) => {
      const cap = blobOf([[-0.2, -0.17], [-0.16, -0.33], [0.0, -0.46], [0.2, -0.44], [0.34, -0.28], [0.33, -0.18], [0.27, -0.26], [0.19, -0.29], [0.2, -0.17], [0, -0.225]]);
      p.form(color, cap);
      p.clip(cap, () => {
        for (let k = 0; k < 6; k++) p.line(light(look, color, 0.62), 0.035, [-0.25 + k * 0.12, -0.1], [-0.1 + k * 0.13, -0.5]);
      });
      p.limb(pale, [[-0.21, -0.155], [0, -0.215], [0.21, -0.155]], [0.034, 0.036, 0.034]);
      p.ball(pale, 0.33, -0.15, 0.048);
    };
    const drawBear = (bear: Bear, part: 'back' | 'front') => {
      const { x, y, size, act, fur, tilt, own, col, row } = bear;
      const [left, right] = [bearAt(col - 1, row), bearAt(col + 1, row)];
      const hold = act === 'pillow' || act === 'mother' || act === 'honey';
      const upside = act === 'cub';
      const skin = act === 'badger' ? { ...fur, coat: 'plain' as Coat, main: lerpColor(ink, pale, 0.16), soft: lerpColor(ink, pale, 0.6) } : fur;
      const arm = (path: readonly Dot[], open = false) => pen.at(x, y, 1, (p) => drawArm(p, skin, path, open, size * 0.98));
      if (part === 'back') {
        if (act === 'out') {
          arm([[-0.2 * size, 0.02], [-0.34 * size, -0.26], [-0.28 * size, -0.52]], true);
          arm([[0.2 * size, 0.02], [0.37 * size, -0.24], [0.33 * size, -0.5]], true);
        } else if (!hold && !upside) {
          // The left arm goes round the shoulders of the neighbour, the right one round the belly
          const to: Dot = [left.x + 0.24 * left.size - x, left.y + 0.13 - y];
          arm([[-0.16 * size, 0.1], [mix(-0.16, to[0], 0.5), Math.min(0.1, to[1]) - 0.06], [mix(-0.2, to[0], 0.62 + squeeze * 0.3), to[1]]]);
        }
        pen.at(x, y + (upside ? 0.16 : -0.1) * size, size, (p) => {
          if (act === 'badger') return drawBadger(p);
          const mood: Mood = act === 'out' ? 'help' : act === 'honey' ? 'awake' : own[7] < 0.62 ? 'sleep' : 'bliss';
          drawHead(p, fur, mood, kit.rose);
          if (act === 'cap') nightcap(p, [kit.red, kit.blue, kit.plum][Math.floor(own[8] * 3)]);
          else if (own[8] < 0.3 && !upside && !hold) scarf(p, [kit.red, kit.blue, kit.green, kit.plum][Math.floor(own[8] * 13)]);
          if (mood === 'sleep' && own[9] < 0.5) {
            p.stroke(light(look, kit.blue, 0.8), 0.012, ballOf(0.075, 0.035, 0.045));
            p.disc(withAlpha(light(look, kit.blue, 0.7), 0.45), 0.075, 0.035, 0.045);
          }
          if (act === 'out') for (const [dx, dy] of [[0.3, -0.12], [0.34, 0.0], [-0.31, -0.08]]) p.form(light(look, kit.blue, 0.7), blobOf([[dx, dy - 0.045], [dx + 0.02, dy + 0.005], [dx, dy + 0.022], [dx - 0.02, dy + 0.005]]), p.rim * 0.6);
        }, tilt);
        return;
      }
      if (upside) {
        // Feet at the top, both arms hang down over the others
        arm([[-0.24, -0.08], [-0.36, 0.1], [-0.34, 0.36]]);
        arm([[0.24, -0.08], [0.37, 0.1], [0.36, 0.34]]);
        for (const s of [-1, 1]) pen.at(x, y, size, (p) => drawSole(p, fur, s * 0.155, -0.42, s * 0.3, 1.08));
        return;
      }
      if (act === 'pillow') pen.at(x, y + 0.3 * size, size, (p) => {
        const [a, b] = [kit.blue, light(look, kit.blue, 0.72)];
        const cushion = blobOf([[-0.32, -0.19], [0, -0.155], [0.32, -0.19], [0.285, 0], [0.32, 0.19], [0, 0.16], [-0.32, 0.19], [-0.285, 0]]);
        p.form(b, cushion);
        p.clip(cushion, () => range(-4, 4).forEach((k) => p.flat(a, k * 0.09 - 0.02, -0.3, 0.036, 0.6)));
        for (const [cx, cy] of [[-0.32, -0.19], [0.32, -0.19], [-0.32, 0.19], [0.32, 0.19]]) p.ball(kit.gold, cx, cy, 0.026);
      }, (own[10] - 0.5) * 0.5);
      if (act === 'mother') {
        const child: Fur = { ...fur, main: light(look, fur.main, 0.22), coat: fur.coat === 'moon' ? 'plain' : fur.coat };
        pen.at(x, y + 0.31, 0.6, (p) => {
          p.blob(child.main, [[-0.26, 0.4], [-0.27, 0.1], [0, 0.0], [0.27, 0.1], [0.26, 0.4], [0, 0.48]]);
          p.at(0, 0, 1, (q) => drawHead(q, child, 'sleep', kit.rose), (own[10] - 0.5) * 0.7);
        });
      }
      if (act === 'honey') pen.at(x, y + 0.31 * size, size, (p) => {
        const pot = blobOf([[-0.15, -0.12], [-0.2, 0.02], [-0.14, 0.17], [0.14, 0.17], [0.2, 0.02], [0.15, -0.12]]);
        p.form(kit.red, pot);
        p.clip(pot, () => p.curve(light(look, kit.red, 0.6), 0.04, [[-0.22, 0.05], [-0.08, 0.02], [0.08, 0.06], [0.22, 0.03]]));
        p.form(kit.gold, blobOf([[-0.15, -0.14], [0, -0.18], [0.15, -0.14], [0.16, -0.05], [0.1, 0.02], [0.06, -0.07], [-0.02, -0.04], [-0.07, -0.08], [-0.14, -0.05]]));
      });
      if (hold) {
        const low = act === 'mother' ? 0.42 : 0.34;
        arm([[-0.25 * size, 0.08], [-0.4 * size, 0.26], [-0.15 * size, low]]);
        arm([[0.25 * size, 0.08], [0.4 * size, 0.24], [0.15 * size, low - 0.05]]);
      } else if (act !== 'out') {
        const to: Dot = [right.x - 0.2 * right.size - x, right.y + 0.3 - y];
        arm([[0.17 * size, 0.15], [mix(0.17, to[0], 0.45), Math.max(0.2, to[1]) + 0.05], [mix(0.2, to[0], 0.66 + squeeze * 0.34), to[1]]]);
      }
    };
    for (const row of rows) {
      for (const col of cols) drawBear(bearAt(col, row), 'back');
      for (const col of cols) drawBear(bearAt(col, row), 'front');
      // The gap below each bear holds its feet or a guest. The heads of the next row come later and lie on top.
      for (const col of cols) {
        const bear = bearAt(col, row);
        const [lx, ly] = lows.get(bear) ?? [0, 0.4];
        const { own, fur, size, x, y } = bear;
        const visitor = own[11] < guests * 0.62;
        if (visitor) pen.at(x + lx, y + ly - 0.03, 1.12, (p) => GUESTS[Math.floor(own[12] * GUESTS.length)](p, kit), (own[13] - 0.5) * 0.5);
        else if (bear.act !== 'cub' && bear.act !== 'mother') pen.at(x + lx * 0.75, y + ly - 0.05, 1, (p) => {
          const skin = bear.act === 'badger' ? { ...fur, coat: 'plain' as Coat, main: lerpColor(ink, pale, 0.16), soft: lerpColor(ink, pale, 0.6) } : fur;
          for (const s of [-1, 1]) drawSole(p, skin, s * 0.115, 0, s * (0.16 + own[13] * 0.2), size * 0.98);
        });
      }
    }
    ctx.restore();
  },
};
