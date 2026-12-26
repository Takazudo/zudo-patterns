import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'patternPlay', label: 'Pattern Play', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'nightLife', label: 'Night Life', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.6 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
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
  facet(color: string, ...points: Dot[]) {
    this.form(color, polyOf(points), 0);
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

// ── The tiling ─────────

/*
 * Bats and owls sit like the two colours of a chess board, so a bat has only owls around it. The right side
 * of a bat is the left side of an owl, and the lower side of a bat is the crown of an owl. The bat is wide at
 * the top and the owl at the bottom. Every edge is drawn once and used by both.
 */
const HIGH = 1.12;
const sideOf = (parts: readonly (readonly Dot[])[], steps: number): Dot[] => parts.flatMap((part) => sampleLimb(part, [0], steps).map(([x, y]): Dot => [x, y * HIGH]));
const flip = (points: readonly Dot[]) => points.map(([x, y]): Dot => [-x, y]).reverse();
const move = (points: readonly Dot[], dx: number, dy: number) => points.map(([x, y]): Dot => [x + dx, y + dy * HIGH]);

const TIP: Dot = [0.67, -0.46];
const HEM: Dot = [0.34, 0.54];
const TOP: readonly (readonly Dot[])[] = [
  [[0, -0.565], [0.045, -0.57]],
  [[0.045, -0.57], [0.07, -0.65], [0.135, -0.72]],
  [[0.135, -0.72], [0.175, -0.62], [0.185, -0.5], [0.165, -0.41]],
  [[0.165, -0.41], [0.22, -0.375], [0.33, -0.39], [0.48, -0.47], TIP],
];
const SIDE: readonly (readonly Dot[])[] = [
  [TIP, [0.635, -0.375], [0.585, -0.27], [0.625, -0.16]],
  [[0.625, -0.16], [0.5, -0.13], [0.415, -0.01], [0.42, 0.13], [0.5, 0.24]],
  [[0.5, 0.24], [0.41, 0.29], [0.36, 0.4], HEM],
];
const LOW: readonly (readonly Dot[])[] = [[HEM, [0.265, 0.625], [0.17, 0.645], [0.08, 0.665]], [[0.08, 0.665], [0.04, 0.7], [0, 0.715]]];

/** Both outlines, with more or fewer points */
function outlinesOf(steps: number): { bat: Trace; owl: Trace } {
  const [top, side, low] = [TOP, SIDE, LOW].map((parts) => sideOf(parts, steps));
  return {
    bat: polyOf([...flip(top), ...top, ...side, ...low, ...flip(low), ...flip(side)]),
    owl: polyOf([...move(low, 0, -1), ...move(flip(low), 0, -1), ...move(side, -1, 0), ...move(flip(top), 0, 1), ...move(top, 0, 1), ...move(flip(side), 1, 0)]),
  };
}
const LARGE = outlinesOf(7);
const SMALL = outlinesOf(2);
/** Where the fingers of the wing end */
const FINGERS: readonly Dot[] = [[0.67, -0.515], [0.625, -0.18], [0.5, 0.268], [0.34, 0.605]];
const WRIST: Dot = [0.33, -0.36];

interface Coat {
  main: string;
  second: string;
  third: string;
  spot: string;
}
type BatAct = 'lamp' | 'patches' | 'stars' | 'turned' | 'asleep' | 'scarf' | 'dots' | 'book';
type OwlAct = 'scales' | 'spectacles' | 'heart' | 'asleep' | 'pullover' | 'cloak' | 'tea' | 'wink';

/** A star with five soft points */
const starOf = (x: number, y: number, r: number, turn = 0): Trace => (ctx) => {
  for (let k = 0; k < 10; k++) {
    const point = polar(k % 2 ? r * 0.46 : r, turn - Math.PI / 2 + (k * Math.PI) / 5, x, y);
    if (k) ctx.lineTo(...point);
    else ctx.moveTo(...point);
  }
  ctx.closePath();
};

function drawBatFace(pen: Pen, { second, third }: Coat, shut: boolean, up: boolean) {
  const { look } = pen;
  const rose = lerpColor(near(look, 5, 0.62), third, 0.3);
  // Ears are part of the outline, only their inside is new
  if (up) for (const s of [-1, 1]) pen.blob(rose, [[s * 0.075, -0.66], [s * 0.13, -0.745], [s * 0.16, -0.65], [s * 0.125, -0.6]], 0);
  const y = -0.5;
  pen.blob(third, [[0, y - 0.03], [0.06, y - 0.075], [0.125, y - 0.04], [0.12, y + 0.05], [0.06, y + 0.115], [-0.06, y + 0.115], [-0.12, y + 0.05], [-0.125, y - 0.04], [-0.06, y - 0.075]], 0);
  for (const s of [-1, 1]) {
    if (shut) pen.arc(look.ink, 0.017, s * 0.066, y - 0.012, 0.034, 0.25, Math.PI - 0.25);
    else {
      pen.disc(look.ink, s * 0.066, y, 0.036, 0.042);
      pen.disc(look.pale, s * 0.066 + 0.013, y - 0.016, 0.013);
    }
  }
  pen.blob(deep(look, second, 0.5), [[-0.03, y + 0.036], [0, y + 0.028], [0.03, y + 0.036], [0, y + 0.062]], 0);
  pen.arc(look.ink, 0.012, 0, y + 0.05, 0.045, 0.45, Math.PI - 0.45);
  if (pen.pixel > 42) for (const s of [-1, 1]) pen.facet(look.pale, [s * 0.034 - 0.011, y + 0.082], [s * 0.034 + 0.011, y + 0.082], [s * 0.034, y + 0.108]);
}

function drawBat(pen: Pen, coat: Coat, act: BatAct, play: number, glow: string) {
  const { look } = pen;
  const { main, second, third, spot } = coat;
  const fine = pen.pixel > 60;
  const tiny = pen.pixel < 42;
  const { bat } = tiny ? SMALL : LARGE;
  pen.form(main, bat, 0);
  pen.clip(bat, () => {
    for (const s of [-1, 1]) {
      // The skin between the fingers
      const [wx, wy] = [WRIST[0] * s, WRIST[1]];
      const ends = [...FINGERS.map(([x, y]): Dot => [x * s, y]), [s * 0.1, 0.75] as Dot];
      ends.slice(0, -1).forEach((end, k) => {
        const next = ends[k + 1];
        const cloth = act === 'patches' && play > 0.2 ? [second, spot, third, second][k] : k % 2 ? second : main;
        pen.facet(cloth, [wx, wy], [wx + (end[0] - wx) * 1.2, wy + (end[1] - wy) * 1.2], [wx + (next[0] - wx) * 1.2, wy + (next[1] - wy) * 1.2]);
      });
      if (act === 'scarf' && play > 0.3) for (const r of [0.16, 0.27, 0.38, 0.49]) pen.arc(third, 0.03, wx, wy, r);
      if (act === 'stars') for (const [x, y, r] of [[0.51, -0.31, 0.055], [0.3, -0.14, 0.055], [0.32, 0.2, 0.06], [0.24, 0.45, 0.045], [0.4, -0.2, 0.03], [0.25, 0.04, 0.03]]) pen.form(spot, starOf(x * s, y, r, x * 3), 0);
      if (act === 'dots') for (const [x, y, r] of [[0.51, -0.31, 0.045], [0.41, -0.2, 0.04], [0.29, -0.08, 0.05], [0.31, 0.12, 0.045], [0.33, 0.32, 0.05], [0.23, 0.48, 0.04]]) {
        pen.disc(spot, x * s, y, r * 1.1);
        if (fine) pen.disc(second, x * s, y, r * 0.5);
      }
      if (!tiny) for (const [x, y] of ends.slice(0, -1)) pen.curve(third, 0.02, [[wx, wy], [mix(wx, x, 0.5) + s * 0.02, mix(wy, y, 0.5) - 0.015], [x, y]]);
      pen.curve(third, 0.03, [[s * 0.08, -0.26], [s * 0.2, -0.33], [wx, wy]]);
      pen.disc(third, wx, wy, 0.028);
    }
    // The body
    pen.blob(main, [[-0.15, -0.44], [0.15, -0.44], [0.19, -0.18], [0.17, 0.2], [0.1, 0.52], [0, 0.66], [-0.1, 0.52], [-0.17, 0.2], [-0.19, -0.18]], 0.016);
    const belly = blobOf([[-0.09, -0.32], [0.09, -0.32], [0.12, -0.1], [0.1, 0.24], [0, 0.46], [-0.1, 0.24], [-0.12, -0.1]]);
    pen.form(act === 'asleep' ? spot : second, belly, 0);
    if (fine) pen.clip(belly, () => {
      if (act === 'asleep') for (let y = -0.3; y < 0.5; y += 0.09) pen.line(second, 0.035, [-0.2, y], [0.2, y + 0.02]);
      else for (let r = 0; r < 6; r++) for (const x of r % 2 ? [-0.05, 0.05] : [-0.1, 0, 0.1]) pen.line(third, 0.012, [x, -0.22 + r * 0.1], [x, -0.17 + r * 0.1]);
    });
    pen.form(main, [ballOf(0, -0.52, 0.19, 0.16), ...[-1, 1].map((s) => polyOf([[s * 0.02, -0.6], [s * 0.14, -0.85], [s * 0.22, -0.5]]))], 0);
    if (!tiny) for (const s of [-1, 1]) pen.limb(third, [[s * 0.055, 0.5], [s * 0.05, 0.6]], [0.022, 0.018], 0);
  });
  if (act === 'turned') {
    // Head down is the right way up for a bat
    pen.ball(main, 0, 0.47, 0.17, 0.15, 0, 0.018);
    pen.at(0, 0, 1, (p) => {
      for (const s of [-1, 1]) {
        p.poly(third, [[s * 0.03, -0.6], [s * 0.13, -0.71], [s * 0.18, -0.52]], 0.016);
        p.facet(lerpColor(near(look, 5, 0.62), third, 0.3), [s * 0.07, -0.6], [s * 0.125, -0.67], [s * 0.145, -0.57]);
      }
      p.ball(second, 0, -0.5, 0.17, 0.145, 0, 0);
      drawBatFace(p, coat, false, false);
    }, Math.PI);
    for (const s of [-1, 1]) for (const k of [-1, 0, 1]) pen.limb(third, [[s * 0.11, -0.56], [s * (0.11 + k * 0.03), -0.64]], [0.02, 0.014], 0);
    return;
  }
  drawBatFace(pen, coat, act === 'asleep', true);
  if (act === 'lamp') {
    pen.disc(withAlpha(glow, 0.3), 0, 0.02, 0.26);
    pen.disc(withAlpha(glow, 0.35), 0, 0.02, 0.17);
    pen.arc(look.ink, 0.02, 0, -0.1, 0.05, Math.PI, 0);
    pen.box(glow, -0.07, -0.08, 0.14, 0.18, 0.03, 0.02);
    pen.box(look.ink, -0.085, -0.1, 0.17, 0.035, 0.012, 0);
    pen.box(look.ink, -0.085, 0.09, 0.17, 0.035, 0.012, 0);
    pen.blob(look.pale, [[0, -0.05], [0.03, 0.02], [0, 0.06], [-0.03, 0.02]], 0);
    for (const s of [-1, 1]) pen.limb(third, [[s * 0.17, -0.2], [s * 0.13, -0.09], [s * 0.05, -0.11]], [0.026, 0.024, 0.022], 0.014);
  }
  if (act === 'book') {
    for (const s of [-1, 1]) {
      pen.poly(spot, [[0, 0.1], [s * 0.2, 0.05], [s * 0.2, -0.16], [0, -0.11]], 0.018);
      if (fine) for (const y of [-0.08, -0.02, 0.04]) pen.line(deep(look, spot, 0.45), 0.012, [s * 0.05, y - 0.012], [s * 0.15, y - 0.036]);
      pen.ball(third, s * 0.2, -0.02, 0.035, 0.035, 0, 0.012);
    }
  }
  if (act === 'scarf') {
    pen.limb(spot, [[0.06, -0.34], [0.11, -0.2], [0.09, -0.06]], [0.04, 0.045, 0.045], 0.016);
    pen.limb(spot, [[-0.16, -0.39], [0, -0.335], [0.16, -0.39]], [0.04, 0.05, 0.04], 0.016);
  }
  if (act === 'dots') pen.poly(spot, [[0, -0.33], [0.12, -0.39], [0.12, -0.27], [0, -0.33], [-0.12, -0.39], [-0.12, -0.27]], 0.016);
}

function drawOwl(pen: Pen, coat: Coat, act: OwlAct, play: number, glow: string) {
  const { look } = pen;
  const { main, second, third, spot } = coat;
  const fine = pen.pixel > 60;
  const tiny = pen.pixel < 42;
  const { owl } = tiny ? SMALL : LARGE;
  pen.form(main, owl, 0);
  pen.clip(owl, () => {
    // The breast, with a pattern of its own
    const breast = blobOf([[-0.3, -0.1], [0, -0.04], [0.3, -0.1], [0.4, 0.2], [0.36, 0.56], [0.2, 0.72], [0, 0.6], [-0.2, 0.72], [-0.36, 0.56], [-0.4, 0.2]]);
    pen.form(second, breast, 0);
    if (tiny) {
      if (act === 'pullover' || act === 'cloak') pen.form(deep(look, spot, 0.2), breast, 0);
    } else pen.clip(breast, () => {
      const rows = range(0, 6).flatMap((r) => range(-3, 3).map((k): Dot => [(k + (r % 2) * 0.5) * 0.15, 0.0 + r * 0.12]));
      if (act === 'pullover') {
        pen.flat(spot, -0.5, -0.2, 1, 1);
        for (const y of [0.06, 0.24, 0.42, 0.6]) {
          pen.line(second, 0.032, ...range(-6, 6).map((k): Dot => [k * 0.075, y + (k % 2 ? 0.045 : -0.02)]));
          if (play > 0.4) for (const k of range(-4, 4)) pen.disc(third, k * 0.1, y + 0.1, 0.016);
        }
      } else if (act === 'heart') for (const [x, y] of rows) pen.disc(third, x, y + 0.04, 0.022, 0.034);
      else if (act === 'asleep') for (const x of range(-4, 4)) pen.line(spot, 0.045, [x * 0.1, -0.2], [x * 0.12, 0.8]);
      else if (act === 'cloak') {
        pen.flat(deep(look, spot, 0.45), -0.5, -0.2, 1, 1);
        rows.forEach(([x, y], i) => i % 2 === 0 && pen.form(glow, starOf(x, y + 0.05, i % 3 ? 0.03 : 0.045, i), 0));
      } else if (act === 'wink') for (const [x, y] of rows) pen.line(third, 0.024, [x - 0.035, y + 0.03], [x, y + 0.065], [x + 0.035, y + 0.03]);
      else for (const [x, y] of rows) pen.arc(third, 0.022, x, y, 0.066, 0.12, Math.PI - 0.12);
    });
    // Wings fold round the sides
    for (const s of [-1, 1]) {
      const wing = blobOf([[s * 0.36, -0.17], [s * 0.6, -0.14], [s * 0.66, 0.05], [s * 0.54, 0.28], [s * 0.33, 0.44], [s * 0.3, 0.2], [s * 0.27, -0.02]]);
      pen.form(third, wing, 0.02);
      if (play > 0.15 && !tiny) pen.clip(wing, () => {
        for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) pen.arc(r % 2 && play > 0.6 ? spot : main, 0.022, s * (0.62 - k * 0.1 - (r % 2) * 0.05), -0.05 + r * 0.11, 0.05, 0, Math.PI);
      });
      // Tail feathers at the side
      if (fine) for (const k of [0, 1, 2]) pen.line(third, 0.02, [s * (0.44 + k * 0.07), 0.38 + k * 0.03], [s * (0.47 + k * 0.08), 0.6]);
      // Feet
      if (!tiny) for (const k of [-1, 0, 1]) pen.limb(near(look, 45, 0.6), [[s * 0.25 + k * 0.05, 0.62], [s * 0.25 + k * 0.066, 0.7]], [0.026, 0.022], 0.012);
    }
    // Ears and brow in one bow
    pen.form(third, [blobOf([[-0.42, -0.58], [-0.31, -0.42], [-0.12, -0.32], [0, -0.17], [0.12, -0.32], [0.31, -0.42], [0.42, -0.58], [0.2, -0.56], [0, -0.42], [-0.2, -0.56]])], 0);
  });
  const face = act === 'heart' ? look.pale : light(look, second, 0.45);
  if (act === 'heart') pen.blob(face, [[0, -0.24], [0.13, -0.33], [0.28, -0.25], [0.25, -0.06], [0.1, 0.06], [0, 0.1], [-0.1, 0.06], [-0.25, -0.06], [-0.28, -0.25], [-0.13, -0.33]], 0.014);
  else pen.form(face, [-1, 1].map((s) => ballOf(s * 0.145, -0.17, 0.155, 0.15)), 0.014);
  for (const s of [-1, 1]) {
    const x = s * (act === 'heart' ? 0.12 : 0.145);
    const shut = act === 'asleep' || (act === 'wink' && s > 0);
    if (shut) {
      pen.arc(look.ink, 0.024, x, -0.19, 0.075, 0.2, Math.PI - 0.2);
      if (fine) for (const k of [0.6, 1.57, 2.5]) pen.line(look.ink, 0.014, polar(0.075, k, x, -0.19), polar(0.112, k, x, -0.19));
    } else {
      if (act !== 'heart') pen.ball(glow, x, -0.17, 0.1, 0.1, 0, 0.014);
      pen.disc(look.ink, x, -0.17, act === 'heart' ? 0.056 : 0.062);
      pen.disc(look.pale, x + 0.022, -0.195, 0.02);
    }
  }
  pen.blob(near(look, 38, 0.55), [[-0.042, -0.12], [0, -0.15], [0.042, -0.12], [0, 0.0]], 0.014);
  if (act === 'spectacles') {
    for (const s of [-1, 1]) {
      pen.arc(spot, 0.034, s * 0.145, -0.17, 0.142);
      pen.line(spot, 0.03, [s * 0.285, -0.2], [s * 0.36, -0.23]);
    }
    pen.poly(spot, [[-0.2, 0.12], [0, 0.17], [0.2, 0.12], [0.2, 0.32], [0, 0.37], [-0.2, 0.32]], 0.018);
    pen.poly(look.pale, [[-0.17, 0.09], [0, 0.14], [0.17, 0.09], [0.17, 0.28], [0, 0.33], [-0.17, 0.28]], 0.012);
    pen.line(deep(look, look.pale, 0.35), 0.014, [0, 0.14], [0, 0.33]);
    if (fine) for (const s of [-1, 1]) for (const y of [0.17, 0.22]) pen.line(deep(look, look.pale, 0.35), 0.011, [s * 0.035, y + 0.01], [s * 0.135, y - 0.018]);
  }
  if (act === 'tea') {
    pen.arc(spot, 0.03, 0.12, 0.2, 0.05, -1.4, 1.4);
    pen.poly(spot, [[-0.12, 0.12], [0.12, 0.12], [0.09, 0.27], [-0.09, 0.27]], 0.018);
    pen.ball(light(look, spot, 0.6), 0, 0.12, 0.12, 0.028, 0, 0.012);
    if (fine) for (const x of [-0.045, 0.045]) pen.curve(withAlpha(look.pale, 0.8), 0.016, [[x, 0.09], [x + 0.02, 0.06], [x - 0.01, 0.03]]);
  }
}

function drawMoth(pen: Pen, wing: string, spot: string) {
  const { look } = pen;
  for (const s of [-1, 1]) {
    pen.blob(wing, [[0, 0.02], [s * 0.3, 0.06], [s * 0.4, 0.3], [s * 0.18, 0.4], [s * 0.04, 0.2]], 0.05);
    pen.blob(wing, [[0, -0.1], [s * 0.34, -0.38], [s * 0.56, -0.3], [s * 0.44, 0.02], [s * 0.05, 0.1]], 0.05);
    pen.disc(spot, s * 0.36, -0.18, 0.08);
    pen.disc(spot, s * 0.22, 0.2, 0.05);
    pen.curve(look.ink, 0.035, [[s * 0.03, -0.24], [s * 0.1, -0.4], [s * 0.2, -0.44]]);
  }
  pen.ball(deep(look, spot, 0.4), 0, 0, 0.07, 0.24, 0, 0.03);
}

// scheme-mode: semantic — bats in the dark and owls in the light versions of all colours
export const batAndOwlTiles: PatternGenerator = {
  name: 'bat-and-owl-tiles',
  displayName: 'Bat and Owl Tiles',
  description:
    'Bats and owls fit into each other without a gap: the wing of the bat is the shoulder of the owl. Some owls read with spectacles, some bats carry a tiny lamp, a moth passes, and one bat has turned the wrong way up, which is of course the right one.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const play = getParam(options, paramDefs, 'patternPlay');
    const nightLife = getParam(options, paramDefs, 'nightLife');
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 6);

    const look = lookOf(bg, fgColors);
    const { brights, pale, night, ink, single } = look;
    const unit = unitOf(Math.min(width, height) / getOversampleScale(options), getParam(options, paramDefs, 'granularity'), 90);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.004);

    const size = 0.31 * tileSize;
    const glow = near(look, 47, 0.86);
    const shift = Math.floor(scene[2] * 16);
    const joint = night ? lerpColor(bg, ink, 0.5) : lerpColor(ink, near(look, 260, 0.2), 0.3);
    const coats = (level: readonly number[]) => brights.map((color, i): Coat => ({
      main: toned(look, color, level[0]),
      second: toned(look, color, level[1]),
      third: toned(look, color, level[2]),
      spot: toned(look, nth(brights, i + 2), level[3]),
    }));
    const bats = coats(single ? [0.2, 0.32, 0.5, 0.8] : [0.2, 0.31, 0.48, 0.74]);
    const owls = coats(single ? [0.72, 0.9, 0.56, 0.4] : [0.72, 0.87, 0.53, 0.42]);

    pen.flat(joint, -w, -h, w * 2, h * 2);
    const [x0, y0] = [scene[0] * size, scene[1] * size * HIGH];
    const line = Math.max(0.03, 1.6 / (unit * size));
    const [c0, c1] = [Math.floor((-w - x0) / size - 0.75), Math.ceil((w - x0) / size + 0.75)];
    const [r0, r1] = [Math.floor((-h - y0) / (size * HIGH) - 0.75), Math.ceil((h - y0) / (size * HIGH) + 0.75)];
    const BATS: readonly BatAct[] = ['lamp', 'patches', 'stars', 'asleep', 'turned', 'dots', 'lamp', 'scarf', 'book'];
    const OWLS: readonly OwlAct[] = ['spectacles', 'scales', 'pullover', 'heart', 'tea', 'cloak', 'wink', 'asleep'];
    for (let row = r0; row <= r1; row++) for (let q = c0; q <= c1; q++) {
      const own = rolls(place(1, q, row), 5);
      const bat = wrapIndex(q + row, 2) === 0;
      pen.at(x0 + q * size, y0 + row * size * HIGH, size, (p) => {
        const half = Math.floor((q + row) / 2);
        if (bat) {
          let act = nth(BATS, half * 2 + row * 3 + shift);
          if (act === 'lamp' && own[0] > nightLife * 1.15) act = 'asleep';
          drawBat(p, nth(bats, half * 2 + row + shift), act, play, glow);
        } else {
          let act = nth(OWLS, half * 3 + row * 2 + shift);
          if (own[0] > nightLife * 1.2 + 0.2) act = 'asleep';
          drawOwl(p, nth(owls, half + row * 2 + shift), act, play, glow);
        }
        const lines = p.pixel < 42 ? SMALL : LARGE;
        p.stroke(joint, line, bat ? lines.bat : lines.owl);
      });
    }
    // Moths look for the lamps
    for (let row = r0 - 1; row <= r1; row++) for (let q = c0 - 1; q <= c1; q++) {
      const own = rolls(place(2, q, row), 6);
      if (own[0] > 0.02 + nightLife * 0.13) continue;
      const [x, y] = [x0 + (q + 0.5 + (own[1] - 0.5) * 0.3) * size, y0 + (row + 0.35 + own[2] * 0.3) * size * HIGH];
      const turn = (own[3] - 0.5) * 1.6;
      const from = range(1, 5).map((k) => polar(size * (0.16 + k * 0.075), turn + Math.PI / 2 + Math.sin(k * 1.1) * 0.35, x, y));
      for (const point of from) pen.disc(pale, ...point, size * 0.014);
      pen.at(x, y, size * 0.27, (p) => drawMoth(p, light(look, nth(brights, q + shift), 0.72), nth(brights, q + shift + 1)), turn);
    }
    ctx.restore();
  },
};
