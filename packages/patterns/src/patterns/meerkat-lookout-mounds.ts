import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'meerkatSize', label: 'Meerkat Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'watch', label: 'Watch (relaxed to every post taken)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'burrows', label: 'Burrows', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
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

/** How different two colours are, by hue or by brightness */
function apart(one: string, other: string): number {
  const [a, b] = [hexToRgb(one), hexToRgb(other)];
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** The first colour that is easy to tell from `base` */
const distinct = (base: string, candidates: readonly string[], far = 105) => candidates.find((color) => apart(base, color) >= far) ?? contrastingColor(base, candidates);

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

// ── Meerkats: 1 high, feet on y = 0 ─────────

interface Fur {
  main: string;
  belly: string;
  dark: string;
  stripe: string;
}
interface Meerkat {
  fur: Fur;
  /** How far the head stands to the right of the feet */
  lean?: number;
  /** Where the nose points: -1 left, 0 to the viewer, 1 right */
  face?: -1 | 0 | 1;
  /** Turn of the head */
  tilt?: number;
  hands?: readonly [Dot, Dot];
  eye?: 'open' | 'shut' | 'none';
  tail?: number;
  /** Drawn over the body, under the arms, with the place of the neck */
  wear?: (pen: Pen, neck: Dot) => void;
  /** Drawn around the middle of the head */
  hat?: (pen: Pen) => void;
  /** Drawn over the arms */
  hold?: (pen: Pen) => void;
}

function drawHead(pen: Pen, { main, belly, dark }: Fur, face: number, eye: Meerkat['eye']) {
  const { look } = pen;
  if (face === 0) {
    for (const s of [-1, 1]) pen.ball(dark, s * 0.098, -0.012, 0.03, 0.038);
    pen.form(main, blobOf([[0, -0.115], [0.085, -0.075], [0.105, 0.01], [0.055, 0.075], [0, 0.1], [-0.055, 0.075], [-0.105, 0.01], [-0.085, -0.075]]));
    pen.form(belly, blobOf([[0, -0.02], [0.042, 0.03], [0.03, 0.082], [0, 0.092], [-0.03, 0.082], [-0.042, 0.03]]), 0);
    for (const s of [-1, 1]) {
      if (eye === 'none') break;
      pen.disc(eye === 'shut' ? lerpColor(main, dark, 0.4) : dark, s * 0.05, -0.012, 0.03, 0.024, s * 0.35);
      if (eye === 'shut') pen.arc(look.ink, 0.01, s * 0.05, -0.022, 0.018, 0.3, 2.84);
      else {
        pen.disc(look.ink, s * 0.048, -0.012, 0.015);
        pen.disc(look.pale, s * 0.048 + 0.005, -0.018, 0.0055);
      }
    }
    pen.ball(look.ink, 0, 0.05, 0.019, 0.014, 0, 0);
    pen.arc(look.ink, 0.008, 0, 0.062, 0.018, 0.5, 2.64);
    return;
  }
  pen.form(main, blobOf([[-0.02, -0.112], [0.065, -0.075], [0.12, -0.012], [0.185, 0.028], [0.17, 0.058], [0.09, 0.07], [0.0, 0.088], [-0.075, 0.05], [-0.1, -0.03]]));
  pen.form(belly, blobOf([[0.04, 0.03], [0.12, 0.012], [0.172, 0.036], [0.155, 0.055], [0.08, 0.066], [0.02, 0.07]]), 0);
  if (eye !== 'none') {
    pen.disc(eye === 'shut' ? lerpColor(main, dark, 0.4) : dark, 0.052, -0.018, 0.034, 0.024, 0.3);
    if (eye === 'shut') pen.arc(look.ink, 0.01, 0.054, -0.028, 0.02, 0.3, 2.84);
    else {
      pen.disc(look.ink, 0.056, -0.018, 0.016);
      pen.disc(look.pale, 0.062, -0.024, 0.006);
    }
  }
  pen.ball(look.ink, 0.182, 0.034, 0.018, 0.015, 0, 0);
  pen.curve(look.ink, 0.008, [[0.168, 0.052], [0.13, 0.054], [0.105, 0.044]]);
  pen.ball(dark, -0.052, -0.01, 0.026, 0.034, 0.2);
}

function drawMeerkat(pen: Pen, { fur, lean = 0, face = 1, tilt = 0, hands, eye = 'open', tail = -1, wear, hat, hold }: Meerkat) {
  const { main, belly, dark, stripe } = fur;
  const side = face || 1;
  const neck: Dot = [lean * 0.92, -0.68];
  // The tail is the third leg
  pen.form(main, limbOf([[tail * 0.02, -0.1], [tail * 0.15, -0.035], [tail * 0.3, -0.015], [tail * 0.42, -0.05]], [0.03, 0.021, 0.015, 0.009]));
  pen.form(dark, limbOf([[tail * 0.35, -0.025], [tail * 0.42, -0.05]], [0.013, 0.01]), 0);
  const [near1, far1] = hands ?? [[neck[0] * 0.75 + side * 0.055, -0.36], [neck[0] * 0.75 + side * 0.085, -0.37]];
  const arm = (hand: Dot, dx: number) => {
    const from: Dot = [neck[0] * 0.95 + dx, -0.585];
    const bend = Math.hypot(hand[0] - from[0], hand[1] - from[1]) < 0.2 ? 0.05 : 0.025;
    pen.limb(main, [from, [(from[0] + hand[0]) / 2 + bend * side * -0.6, (from[1] + hand[1]) / 2 + bend], hand], [0.032, 0.025, 0.021]);
    pen.disc(dark, hand[0], hand[1], 0.017);
  };
  arm(far1, side * 0.05);
  for (const s of [-1, 1]) {
    pen.limb(main, [[s * 0.055, -0.1], [s * 0.06, -0.02]], [0.036, 0.024]);
    pen.limb(main, [[s * 0.058, -0.012], [s * 0.058 + side * 0.055, -0.008]], [0.018, 0.015]);
  }
  const spine: Dot[] = [[0, -0.13], [lean * 0.34, -0.34], [lean * 0.74, -0.56], neck, [lean * 0.98, -0.78]];
  const torso = limbOf(spine, [0.108, 0.108, 0.086, 0.06, 0.055], 7);
  pen.form(main, torso);
  pen.clip(torso, () => {
    pen.form(belly, limbOf(spine.map(([x, y]): Dot => [x + side * (face ? 0.06 : 0), y]), [0.07, 0.068, 0.05, 0.036, 0.03], 5), 0);
    if (pen.pixel > 40) for (let k = 0; k < 6; k++) {
      const y = -0.2 - k * 0.07;
      const x = lean * clamp((-y - 0.1) / 0.6);
      pen.line(stripe, 0.018, [x - side * 0.14, y - 0.012], [x - side * (face ? 0.035 : 0.075), y + 0.008]);
    }
  });
  wear?.(pen, neck);
  pen.at(lean * 1.04, -0.862, 1.12, (p) => {
    drawHead(p, fur, face < 0 ? 1 : face, eye);
    hat?.(p);
  }, tilt, face < 0);
  arm(near1, -side * 0.015);
  hold?.(pen);
}

const SCARF = (color: string, mark: string) => (pen: Pen, [x, y]: Dot) => {
  pen.limb(color, [[x + 0.03, y + 0.02], [x + 0.055, y + 0.12], [x + 0.03, y + 0.2]], [0.022, 0.026, 0.024]);
  pen.limb(color, [[x - 0.07, y - 0.01], [x, y + 0.022], [x + 0.07, y - 0.01]], [0.026, 0.032, 0.026]);
  pen.line(mark, 0.012, [x + 0.035, y + 0.11], [x + 0.07, y + 0.115]);
};
const VEST = (color: string, mark: string) => (pen: Pen, [x, y]: Dot) => {
  const cloth = blobOf([[x - 0.066, y + 0.02], [x + 0.066, y + 0.02], [x * 0.72 + 0.1, y + 0.2], [x * 0.5 + 0.118, y + 0.36], [x * 0.5 - 0.118, y + 0.36], [x * 0.72 - 0.1, y + 0.2]]);
  pen.form(color, cloth);
  pen.clip(cloth, () => {
    for (const k of [0.13, 0.22, 0.31]) pen.line(mark, 0.022, [x * 0.7 - 0.16, y + k], [x * 0.7 + 0.16, y + k]);
  });
};
const CAP = (color: string, mark: string) => (pen: Pen) => {
  pen.form(color, blobOf([[-0.095, -0.05], [-0.075, -0.125], [0.0, -0.155], [0.075, -0.12], [0.09, -0.052], [0, -0.07]]));
  pen.limb(mark, [[0.05, -0.062], [0.15, -0.045]], [0.014, 0.01]);
};

// ── What lies around ─────────

function drawBeetle(pen: Pen, color: string) {
  const { look } = pen;
  for (const [x, y] of [[-0.3, 0.02], [0, 0.04], [0.28, 0.02]]) pen.line(look.ink, 0.07, [x * 0.8, -0.16], [x * 1.4, y]);
  pen.ball(look.ink, 0.44, -0.24, 0.17, 0.15);
  pen.ball(color, 0, -0.3, 0.46, 0.3);
  pen.line(deep(look, color, 0.6), 0.05, [-0.44, -0.34], [0.36, -0.42]);
  pen.disc(light(look, color, 0.7), -0.1, -0.46, 0.13, 0.05, -0.1);
}

/** The eagle everybody is looking for, 1.5 high, sits behind the mound with a book. */
function drawEagle(pen: Pen, feather: string, cover: string, mark: string) {
  const { look } = pen;
  const dark = deep(look, feather, 0.32);
  const head = lerpColor(look.pale, look.bg, look.night ? 0 : 0.2);
  const gold = near(look, 45, 0.7);
  pen.form(dark, blobOf([[-0.5, 0.1], [-0.6, -0.4], [-0.42, -0.92], [0, -1.06], [0.42, -0.92], [0.6, -0.4], [0.5, 0.1]]));
  pen.form(feather, blobOf([[-0.32, 0.1], [-0.36, -0.42], [-0.24, -0.88], [0.24, -0.88], [0.36, -0.42], [0.32, 0.1]]));
  for (let r = 0; r < 4; r++) for (let k = -1; k < 2 + (r % 2); k++) pen.arc(dark, 0.022, (k - (r % 2) * 0.5) * 0.17, -0.74 + r * 0.16, 0.07, 0.1 * Math.PI, 0.9 * Math.PI);
  pen.form(head, blobOf([[-0.24, -0.86], [-0.26, -1.14], [-0.1, -1.36], [0.12, -1.36], [0.27, -1.14], [0.24, -0.86], [0.12, -0.78], [0, -0.86], [-0.12, -0.78]]));
  pen.form(gold, blobOf([[-0.08, -1.12], [0.08, -1.12], [0.075, -0.98], [0, -0.86], [-0.075, -0.98]]));
  // Reading glasses with tinted glass
  const glass = lerpColor(near(look, 200, 0.7), head, 0.35);
  for (const s of [-1, 1]) {
    pen.ball(glass, s * 0.13, -1.13, 0.085, 0.08, 0, 0.026);
    pen.line(look.ink, 0.022, [s * 0.075, -1.12], [s * 0.18, -1.12]);
    pen.line(dark, 0.034, [s * 0.05, -1.215], [s * 0.21, -1.255]);
  }
  pen.line(look.ink, 0.024, [-0.045, -1.14], [0.045, -1.14]);
  // The book
  for (const s of [-1, 1]) {
    pen.poly(cover, [[0, -0.36], [s * 0.42, -0.46], [s * 0.42, -0.9], [0, -0.78]]);
    pen.disc(mark, s * 0.21, -0.63, 0.075);
    pen.form(dark, limbOf([[s * 0.54, -0.5], [s * 0.5, -0.32], [s * 0.34, -0.5]], [0.1, 0.09, 0.045]));
    for (const k of [0, 1, 2]) pen.limb(dark, [[s * 0.4, -0.44 - k * 0.06], [s * (0.27 - k * 0.015), -0.48 - k * 0.075]], [0.032, 0.026]);
  }
}

interface Paints {
  earth: string;
  hole: string;
  grass: string;
  straw: string;
  wood: string;
}

type Scene = 'glasses' | 'tower' | 'asleep' | 'babies' | 'teacher' | 'eagle' | 'parasol' | 'map' | 'horn' | 'tea';
type Room = 'nap' | 'reading' | 'pantry' | 'digging' | 'nursery';

// scheme-mode: semantic — fur, earth and grass in the warm colours nearest to them, scarves and caps in all colours
export const meerkatLookoutMounds: PatternGenerator = {
  name: 'meerkat-lookout-mounds',
  displayName: 'Meerkat Lookout Mounds',
  description:
    'Meerkats stand guard on every mound: one holds the binoculars the wrong way round, one stands on two brothers, one is asleep on its feet. The babies guard a beetle, a teacher explains the eagle, and the eagle sits right behind them with a good book.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const meerkatSize = getParam(options, paramDefs, 'meerkatSize');
    const watch = getParam(options, paramDefs, 'watch');
    const burrows = getParam(options, paramDefs, 'burrows');
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 8);

    const look = lookOf(bg, fgColors);
    const { brights, pale, night, ink } = look;
    const level = (day: number, dark: number) => (night ? dark : day);
    const unit = unitOf(Math.min(width, height) / getOversampleScale(options), getParam(options, paramDefs, 'granularity'), 90);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.004);

    const size = 0.23 * meerkatSize;
    const [stepX, stepY] = [size * 2.55, size * 2.4];
    const plain = lerpColor(lerpColor(near(look, 46, level(0.88, 0.2)), near(look, 12, level(0.86, 0.2)), 0.42), bg, look.single ? 0.5 : level(0.42, 0.22));
    const paints: Paints = {
      earth: lerpColor(near(look, 18, level(0.5, look.single ? 0.64 : 0.34)), near(look, 38, level(0.52, look.single ? 0.64 : 0.34)), 0.55),
      hole: deep(look, near(look, 24, level(0.32, 0.2)), 0.3),
      grass: lerpColor(near(look, 48, level(0.64, 0.5)), near(look, 110, level(0.56, 0.44)), 0.42),
      straw: near(look, 48, 0.8),
      wood: near(look, 28, 0.42),
    };
    const furs = range(0, 3).map((i): Fur => {
      const main = lerpColor(near(look, 34, level([0.7, 0.62, 0.76, 0.66][i], [0.72, 0.64, 0.78, 0.68][i])), pale, 0.14);
      return { main, belly: light(look, main, 0.55), dark: deep(look, near(look, 26, 0.36), 0.42), stripe: deep(look, main, 0.3) };
    });
    const shift = Math.floor(scene[2] * 8);
    const colorOf = (i: number): [string, string] => {
      const color = toned(look, nth(brights, i + shift), wrapIndex(i, 2) ? 0.44 : 0.58);
      return [color, distinct(color, [pale, near(look, 45, 0.8), ink], 120)];
    };

    pen.flat(plain, -w, -h, w * 2, h * 2);
    const rowY = (row: number) => (row + scene[0]) * stepY;
    const xOf = (q: number, row: number) => (q + scene[1] + wrapIndex(row, 2) * 0.5) * stepX;
    const SCENES: readonly Scene[] = ['glasses', 'teacher', 'tower', 'eagle', 'asleep', 'babies', 'parasol', 'horn', 'map', 'tea'];
    const sceneOf = (q: number, row: number) => nth(SCENES, q * 3 + row * 4 + Math.floor(scene[3] * SCENES.length));
    const [r0, r1] = [Math.floor(-h / stepY - scene[0]) - 1, Math.ceil(h / stepY - scene[0]) + 1];
    const reach = Math.ceil(w / stepX) + 1;
    const small = unit < 200;
    const fine = small ? 0.028 : 0.014;

    for (let row = r0; row <= r1; row++) {
      if (rowY(row) - size * 1.9 > h || rowY(row) + size * 1.3 < -h) continue;
      // The ground rises to a mound at every lookout
      const heights = new Map<number, number>();
      const ground = (x: number) => {
        const at = x / stepX - scene[1] - wrapIndex(row, 2) * 0.5;
        const mound = Math.round(at);
        const from = Math.abs(at - mound);
        if (!heights.has(mound)) heights.set(mound, 0.3 + place(1, mound, row)() * 0.18);
        const rise = clamp(1 - (from - 0.24) / 0.25);
        return rowY(row) - size * heights.get(mound)! * rise * rise * (3 - 2 * rise) + Math.sin(x * 9 + row * 3) * size * 0.022;
      };
      const xs = range(Math.floor(-w / fine) - 2, Math.ceil(w / fine) + 2).map((i) => i * fine);
      const depth = (x: number) => rowY(row) + size * (0.72 + 0.09 * Math.sin(x * 4.3 + row * 1.7) + 0.05 * Math.sin(x * 11 + row));
      const strip = (from: number): Trace => (c) => {
        xs.forEach((x, i) => (i ? c.lineTo(x, ground(x) + from) : c.moveTo(x, ground(x) + from)));
        for (const x of [...xs].reverse()) c.lineTo(x, depth(x));
        c.closePath();
      };
      // Grass at the back, with its long shadows on the plain
      const step = 0.05;
      for (let i = Math.floor(-w / step) - 3; i <= w / step + 2; i++) {
        const own = rolls(place(2, i, row), 6);
        const x = (i + own[0]) * step;
        const y = rowY(row) - size * 1.05 - own[1] * size * 0.5;
        if (own[2] < 0.36 && Math.abs(y) < h + 0.06) for (let k = -1; k < 2; k++) pen.line(deep(look, plain, level(0.13, 0) + (night ? -0 : 0)), 0.0045, [x + k * 0.006, y], [x + k * 0.014 + 0.01, y - 0.03 - own[3] * 0.02]);
      }
      const shade = deep(look, plain, 0.12);
      for (let q = -reach; q <= reach; q++) {
        const x = xOf(q, row);
        for (const [dx, long] of [[-0.42, 1.5], [0, 1.9], [0.42, 1.6]]) if (!night) pen.form(shade, polyOf([[x + dx * size - size * 0.08, ground(x)], [x + dx * size + size * 0.08, ground(x)], [x + (dx + long * 0.72) * size, ground(x) - long * size * 0.34], [x + (dx + long * 0.6) * size, ground(x) - long * size * 0.37]]), 0);
      }

      // Everybody on the mounds
      for (let q = -reach; q <= reach; q++) {
        const x = xOf(q, row);
        if (Math.abs(x) > w + size * 1.7) continue;
        const own = rolls(place(3, q, row), 10);
        const act = sceneOf(q, row);
        const [a, aMark] = colorOf(q * 2 + row);
        const [b, bMark] = colorOf(q * 2 + row + 3);
        const [c, cMark] = colorOf(q * 2 + row + 5);
        const fur = (k: number) => nth(furs, q + row + k);
        const flip = own[0] < 0.5;
        const stand = (dx: number, big: number, one: Meerkat, up = 0) => pen.at(x + dx * size * (flip ? -1 : 1), ground(x + dx * size * (flip ? -1 : 1)) + size * 0.02 - up * size, size * big, (p) => drawMeerkat(p, one), 0, flip);
        const extra = (p: number) => own[p] < 0.15 + watch * 0.9;
        if (act === 'eagle') {
          pen.at(x + size * 0.1, ground(x) + size * 0.12, size, (p) => drawEagle(p, lerpColor(near(look, 24, 0.36), ink, 0.1), a, aMark), 0, false, 0.02);
          stand(-0.62, 0.92, { fur: fur(0), lean: -0.05, face: -1, tilt: -0.1, wear: SCARF(b, bMark), hands: [[-0.17, -0.84], [-0.02, -0.36]] });
          if (extra(1)) stand(0.72, 0.96, { fur: fur(1), lean: 0.06, face: 1, tail: -1, hat: CAP(c, cMark), hands: [[0.27, -0.88], [0.12, -0.4]] });
          if (extra(2)) stand(-0.3, 0.5, { fur: fur(2), lean: 0, face: -1 });
        } else if (act === 'glasses') {
          // The wide end belongs to the other side
          stand(0.02, 1.04, {
            fur: fur(0), lean: 0.05, face: 1, eye: 'none', wear: VEST(a, aMark), hands: [[0.2, -0.82], [0.23, -0.79]],
            hold: (p) => {
              p.poly(ink, [[0.115, -0.93], [0.2, -0.905], [0.31, -0.892], [0.31, -0.838], [0.2, -0.832], [0.115, -0.81]]);
              p.box(b, 0.1, -0.945, 0.035, 0.15, 0.012);
              p.box(b, 0.29, -0.898, 0.022, 0.066, 0.008);
            },
          });
          stand(-0.52, 0.9, { fur: fur(1), lean: -0.07, face: -1, tilt: 0.08, tail: 1 });
          if (extra(1)) stand(0.56, 0.84, { fur: fur(2), lean: 0.08, face: 0, wear: SCARF(c, cMark), tail: 1 });
        } else if (act === 'tower') {
          for (const s of [-1, 1]) stand(-0.05 + s * 0.17, 0.7, { fur: fur(s + 1), lean: s * -0.03, face: s === 1 ? 1 : -1, tail: s, wear: VEST(s === 1 ? a : b, s === 1 ? aMark : bMark), hands: [[s * 0.1, -0.44], [s * -0.17, -0.88]] });
          stand(-0.05, 0.62, { fur: fur(1), lean: 0, face: 0, tail: 1, wear: SCARF(b, bMark), hands: [[-0.18, -0.8], [0.18, -0.8]] }, 0.655);
          stand(-0.05, 0.6, { fur: fur(2), lean: 0.06, face: 1, hat: CAP(c, cMark), hands: [[0.21, -0.93], [0.13, -0.4]] }, 1.225);
          if (extra(1)) stand(0.6, 0.9, { fur: fur(1), lean: 0.05, face: -1, tilt: 0.45, hands: [[-0.05, -0.4], [-0.09, -0.41]] });
          if (extra(2)) stand(-0.68, 0.86, { fur: fur(0), lean: -0.06, face: -1, tail: 1 });
        } else if (act === 'asleep') {
          stand(0.04, 1, {
            fur: fur(0), lean: 0.1, face: 1, tilt: 0.5, eye: 'shut', wear: SCARF(a, aMark),
            hat: (p) => {
              p.form(b, blobOf([[-0.1, -0.03], [-0.07, -0.13], [-0.13, -0.24], [-0.24, -0.22], [-0.14, -0.18], [0.03, -0.14], [0.085, -0.06], [0, -0.075]]));
              p.ball(pale, -0.25, -0.215, 0.032);
            },
            hold: (p) => p.ball(withAlpha(pale, 0.7), 0.365, -0.715, 0.07, 0.07, 0, 0.012),
          });
          stand(-0.5, 0.94, { fur: fur(1), lean: -0.04, face: 1, wear: VEST(c, cMark), hands: [[0.24, -0.6], [0.1, -0.38]], tail: -1 });
          if (extra(1)) stand(0.62, 0.9, { fur: fur(2), lean: 0.07, face: 1 });
        } else if (act === 'babies') {
          pen.at(x + size * 0.02 * (flip ? -1 : 1), ground(x) + size * 0.02, size * 0.3, (p) => drawBeetle(p, near(look, 165, 0.4)), 0, false, 0.05);
          for (const [dx, face, k, big] of [[-0.34, 1, 0, 0.46], [0.36, -1, 1, 0.43], [-0.6, 0, 2, 0.42], [0.62, -1, 3, 0.48]] as const) if (k < 2 || extra(k)) {
            stand(dx, big, { fur: fur(k), lean: face * 0.07, face, tilt: face * 0.3, tail: face === 1 ? -1 : 1, hat: k % 2 ? CAP(b, bMark) : undefined, wear: k % 2 ? undefined : SCARF(c, cMark), hands: k === 1 ? [[-0.24, -0.6], [-0.1, -0.4]] : undefined });
          }
          stand(-0.95, 0.98, { fur: fur(2), lean: 0.05, face: 1, tilt: 0.2, wear: VEST(a, aMark), hands: [[0.08, -0.4], [0.06, -0.42]] });
        } else if (act === 'teacher') {
          pen.at(x + size * 0.12 * (flip ? -1 : 1), ground(x) + size * 0.02, size, (p) => {
            for (const s of [-1, 1]) p.line(paints.wood, 0.03, [s * 0.18, -0.55], [s * 0.25, 0]);
            p.box(paints.wood, -0.3, -0.98, 0.6, 0.48, 0.02);
            p.box(deep(look, near(look, 165, 0.34), 0.25), -0.265, -0.95, 0.53, 0.42, 0.01, 0);
            // The lesson of today
            p.form(pale, blobOf([[0, -0.68], [-0.07, -0.76], [-0.23, -0.8], [-0.19, -0.73], [-0.21, -0.69], [-0.07, -0.67], [-0.045, -0.59], [0.045, -0.59], [0.07, -0.67], [0.21, -0.69], [0.19, -0.73], [0.23, -0.8], [0.07, -0.76]]), 0);
            p.disc(pale, 0, -0.79, 0.032, 0.04);
          }, 0, false, 0.016);
          stand(-0.47, 1, { fur: fur(0), lean: 0, face: 1, wear: VEST(a, aMark), hands: [[0.24, -0.62], [0.05, -0.38]], hold: (p) => p.line(paints.wood, 0.018, [0.2, -0.59], [0.52, -0.78]) });
          stand(0.62, 0.52, { fur: fur(1), lean: -0.04, face: -1, tail: 1, tilt: -0.12, wear: SCARF(b, bMark) });
          if (extra(1)) stand(0.88, 0.5, { fur: fur(2), lean: 0.05, face: 1, hat: CAP(c, cMark) });
          if (extra(2)) stand(0.36, 0.44, { fur: fur(2), lean: -0.02, face: -1, tail: 1, hands: [[-0.1, -1.08], [-0.07, -0.4]] });
        } else if (act === 'parasol') {
          stand(-0.16, 1, {
            fur: fur(0), lean: 0, face: 1, wear: SCARF(b, bMark), hands: [[0.16, -0.6], [0.1, -0.38]],
            hold: (p) => {
              p.line(paints.wood, 0.024, [0.16, -0.36], [0.16, -1.2]);
              const shell: Trace = (k) => {
                k.moveTo(-0.26, -1.06);
                k.quadraticCurveTo(-0.16, -1.36, 0.16, -1.38);
                k.quadraticCurveTo(0.48, -1.36, 0.58, -1.06);
                for (let i = 0; i < 4; i++) k.quadraticCurveTo(0.58 - (i + 0.5) * 0.21, -1.13, 0.58 - (i + 1) * 0.21, -1.06);
                k.closePath();
              };
              p.form(a, shell);
              p.clip(shell, () => {
                for (const s of [-1, 1]) p.form(aMark, blobOf([[0.16, -1.4], [0.16 + s * 0.12, -1.24], [0.16 + s * 0.19, -1.02], [0.16 + s * 0.33, -1.02], [0.16 + s * 0.24, -1.26]]), 0);
              });
            },
          });
          stand(0.5, 0.96, {
            fur: fur(1), lean: 0.06, face: 1, eye: 'shut', wear: VEST(c, cMark), hands: [[0.24, -0.82], [0.33, -0.84]],
            hold: (p) => {
              p.poly(b, [[0.16, -0.9], [0.34, -0.93], [0.34, -0.84], [0.16, -0.85]]);
              p.poly(bMark, [[0.34, -0.945], [0.54, -0.98], [0.54, -0.85], [0.34, -0.825]]);
            },
          });
          if (extra(1)) stand(-0.68, 0.9, { fur: fur(2), lean: -0.07, face: -1, tail: 1 });
        } else if (act === 'map') {
          stand(-0.3, 0.98, {
            fur: fur(0), lean: 0.05, face: 1, tilt: 0.36, hat: CAP(a, aMark), hands: [[0.08, -0.5], [0.42, -0.52]],
            hold: (p) => {
              p.poly(light(look, near(look, 100, 0.8), 0.3), [[0.06, -0.66], [0.18, -0.62], [0.31, -0.67], [0.43, -0.63], [0.43, -0.38], [0.31, -0.42], [0.18, -0.37], [0.06, -0.41]]);
              p.line(near(look, 5, 0.5), 0.02, [0.1, -0.44], [0.19, -0.52], [0.28, -0.48], [0.38, -0.56]);
              p.line(deep(look, near(look, 100, 0.8), 0.3), 0.01, [0.18, -0.61], [0.18, -0.39]);
              p.line(deep(look, near(look, 100, 0.8), 0.3), 0.01, [0.31, -0.65], [0.31, -0.43]);
            },
          });
          stand(0.42, 1, { fur: fur(1), lean: -0.07, face: -1, tail: 1, wear: SCARF(b, bMark), hands: [[-0.36, -0.74], [0.04, -0.38]] });
          if (extra(1)) stand(0.76, 0.92, { fur: fur(2), lean: 0.09, face: 1, wear: VEST(c, cMark), hands: [[0.42, -0.72], [0.14, -0.4]] });
        } else if (act === 'horn') {
          stand(0.0, 1, {
            fur: fur(0), lean: -0.04, face: 1, tilt: -0.3, eye: 'shut', wear: VEST(a, aMark), hands: [[0.24, -0.88], [0.18, -0.8]],
            hold: (p) => {
              const brass = near(look, 46, 0.72);
              p.form(brass, polyOf([[0.17, -0.92], [0.36, -1.03], [0.52, -1.2], [0.62, -1.0], [0.38, -0.96], [0.18, -0.885]]));
              p.ball(deep(look, brass, 0.45), 0.57, -1.1, 0.03, 0.115, 0.46);
            },
          });
          stand(-0.52, 0.92, { fur: fur(1), lean: -0.05, face: -1, tail: 1, eye: 'shut', wear: SCARF(b, bMark), hands: [[-0.05, -0.92], [-0.13, -0.86]] });
          if (extra(1)) stand(0.62, 0.86, { fur: fur(2), lean: 0.12, face: -1, eye: 'shut', hands: [[0.14, -0.86], [0.02, -0.92]] });
        } else {
          stand(-0.36, 0.96, {
            fur: fur(0), lean: 0.02, face: 1, wear: VEST(a, aMark), hands: [[0.17, -0.62], [0.1, -0.42]],
            hold: (p) => {
              p.box(pale, 0.13, -0.72, 0.1, 0.085, 0.02);
              p.curve(withAlpha(pale, 0.85), 0.014, [[0.21, -0.74], [0.24, -0.78], [0.21, -0.82], [0.24, -0.87]]);
            },
          });
          pen.at(x + size * 0.1 * (flip ? -1 : 1), ground(x) + size * 0.02, size, (p) => {
            p.box(paints.wood, -0.17, -0.34, 0.34, 0.05, 0.015);
            for (const s of [-1, 1]) p.line(paints.wood, 0.03, [s * 0.12, -0.3], [s * 0.14, 0]);
            p.blob(b, [[-0.1, -0.35], [-0.12, -0.45], [0, -0.52], [0.1, -0.45], [0.1, -0.35]]);
            p.limb(b, [[0.09, -0.42], [0.16, -0.46], [0.18, -0.51]], [0.026, 0.018, 0.014]);
            p.ball(bMark, 0, -0.525, 0.022);
          }, 0, flip, 0.016);
          stand(0.5, 0.92, { fur: fur(1), lean: -0.05, face: -1, tail: 1, wear: SCARF(c, cMark), hands: [[-0.16, -0.6], [-0.08, -0.42]], hold: (p) => p.box(pale, -0.22, -0.68, 0.1, 0.085, 0.02) });
          if (extra(1)) stand(0.92, 0.9, { fur: fur(2), lean: 0.08, face: 1 });
        }
      }

      // The earth, cut open
      pen.form(paints.earth, strip(0), 0.006, deep(look, paints.earth, 0.55));
      pen.form(paints.grass, (k) => {
        xs.forEach((x, i) => (i ? k.lineTo(x, ground(x) - 0.004) : k.moveTo(x, ground(x) - 0.004)));
        for (const x of [...xs].reverse()) k.lineTo(x, ground(x) + size * (0.05 + 0.03 * wrapIndex(Math.round(x / fine), 4)));
        k.closePath();
      }, 0);
      for (let i = Math.floor(-w / 0.045) - 1; i <= w / 0.045 + 1; i++) {
        const own = rolls(place(4, i, row), 5);
        const x = (i + own[0]) * 0.045;
        const y = mix(ground(x) + size * 0.22, depth(x) - size * 0.07, own[1]);
        if (small && own[4] > 0.4) continue;
        pen.disc(own[2] < 0.5 ? deep(look, paints.earth, 0.2) : light(look, paints.earth, 0.2), x, y, 0.004 + own[3] * 0.006, 0.003 + own[3] * 0.004, own[4]);
      }
      for (let q = -reach - 1; q <= reach; q++) {
        const x = xOf(q, row);
        const own = rolls(place(5, q, row), 8);
        if (own[0] > burrows * 1.08) continue;
        const ROOMS: readonly Room[] = ['nap', 'reading', 'pantry', 'digging', 'nursery'];
        const room = nth(ROOMS, q * 2 + row * 3 + Math.floor(own[1] * 2));
        const [cx, cy] = [x + size * (own[2] - 0.5) * 0.3, rowY(row) + size * 0.3];
        const mouth = x + size * (own[3] < 0.5 ? -0.86 : 0.86);
        const link = own[4] < burrows && rolls(place(5, q + 1, row), 1)[0] <= burrows * 1.08;
        const tunnels = (extraWide: number): Trace[] => [
          limbOf([[cx, cy + size * 0.06], [(cx + mouth) / 2, cy + size * 0.12], [mouth, ground(mouth) + size * 0.16], [mouth + (mouth - x) * 0.1, ground(mouth) - size * 0.12]], [size * 0.13 + extraWide, size * 0.1 + extraWide, size * 0.095 + extraWide, size * 0.085 + extraWide]),
          ...(link ? [limbOf([[cx + size * 0.4, cy + size * 0.1], [cx + stepX * 0.5, cy + size * 0.24], [cx + stepX - size * 0.4, cy + size * 0.1]], [size * 0.085 + extraWide, size * 0.075 + extraWide, size * 0.085 + extraWide])] : []),
          ballOf(cx, cy, size * 0.56 + extraWide, size * 0.27 + extraWide),
        ];
        pen.clip(strip(0), () => {
          for (const trace of tunnels(size * 0.03)) pen.form(light(look, paints.earth, 0.24), trace, 0);
          for (const trace of tunnels(0)) pen.form(paints.hole, trace, 0);
        });
        const [color, mark] = colorOf(q + row * 3 + 1);
        pen.at(cx, cy + size * 0.23, size, (p) => {
          const fur = (k: number) => nth(furs, q + k);
          const lamp = near(look, 46, 0.82);
          const curled = (dx: number, dy: number, k: number, coat: string | null) => {
            p.form(fur(k).main, limbOf([[dx - 0.15, dy - 0.03], [dx - 0.2, dy - 0.0], [dx - 0.02, dy + 0.0]], [0.03, 0.022, 0.012]));
            p.form(coat ?? fur(k).main, blobOf([[dx - 0.17, dy - 0.01], [dx - 0.15, dy - 0.13], [dx, dy - 0.17], [dx + 0.13, dy - 0.1], [dx + 0.13, dy - 0.01]]));
            p.at(dx + 0.12, dy - 0.075, 0.9, (g) => drawHead(g, fur(k), 1, 'shut'), 0.25);
          };
          if (room === 'nap') {
            p.form(paints.straw, blobOf([[-0.44, 0.0], [-0.3, -0.07], [0.3, -0.07], [0.44, 0.0], [0, 0.03]]), 0);
            curled(-0.24, -0.02, 0, null);
            curled(0.16, -0.02, 1, color);
            curled(-0.04, -0.13, 2, null);
          } else if (room === 'reading') {
            p.disc(withAlpha(lamp, 0.3), 0.26, -0.3, 0.17);
            p.line(mark, 0.012, [0.26, -0.46], [0.26, -0.36]);
            p.ball(lamp, 0.26, -0.32, 0.045, 0.05);
            curled(-0.14, 0, 0, color);
            p.poly(pale, [[0.16, -0.02], [0.16, -0.15], [0.24, -0.12], [0.32, -0.15], [0.32, -0.02], [0.24, 0.01]]);
          } else if (room === 'pantry') {
            p.line(paints.wood, 0.022, [-0.36, -0.2], [0.36, -0.2]);
            for (const [k, dx] of [[0, -0.28], [1, -0.1], [2, 0.08], [3, 0.26]]) {
              if (k % 2) p.ball(light(look, near(look, 40, 0.8), 0.4), dx, -0.27, 0.045, 0.06);
              else p.at(dx, -0.21, 0.13, (g) => drawBeetle(g, k ? color : near(look, 165, 0.44)), 0, false, 0.08);
            }
            for (const [k, dx] of [[0, -0.24], [1, 0], [2, 0.24]]) {
              p.box(k === 1 ? color : mark, dx - 0.07, -0.13, 0.14, 0.13, 0.03);
              p.line(k === 1 ? mark : color, 0.018, [dx - 0.065, -0.07], [dx + 0.065, -0.07]);
            }
          } else if (room === 'digging') {
            for (const [dx, dy, r] of [[-0.3, -0.24, 0.032], [-0.38, -0.12, 0.04], [-0.2, -0.32, 0.024], [-0.42, -0.22, 0.02], [-0.28, -0.06, 0.03]]) p.ball(light(look, paints.earth, 0.16), dx, dy, r);
            p.form(fur(1).main, limbOf([[-0.1, -0.1], [-0.22, -0.2], [-0.2, -0.32]], [0.03, 0.02, 0.009]));
            for (const dx of [-0.06, 0.06]) p.limb(fur(1).main, [[dx, -0.08], [dx - 0.03, -0.01]], [0.035, 0.025]);
            p.limb(fur(1).main, [[-0.04, -0.12], [0.14, -0.13]], [0.09, 0.075]);
            p.limb(color, [[0.02, -0.13], [0.1, -0.13]], [0.092, 0.086]);
            p.at(0.26, -0.13, 0.95, (g) => drawHead(g, fur(1), 1, 'open'), 0.3);
            p.limb(fur(1).main, [[0.15, -0.08], [0.24, -0.02], [0.32, -0.03]], [0.028, 0.024, 0.022]);
          } else {
            for (const [k, dx] of [[0, -0.24], [1, 0.02], [2, 0.27]]) {
              p.box(k === 1 ? mark : color, dx - 0.115, -0.09, 0.23, 0.09, 0.035);
              p.at(dx - 0.04, -0.12, 0.6, (g) => drawHead(g, fur(k), 0, k === 1 ? 'open' : 'shut'));
              p.box(k === 1 ? color : mark, dx - 0.1, -0.075, 0.2, 0.07, 0.03);
            }
          }
        }, 0, own[5] < 0.5, 0.014);
      }
      // Grass in front
      for (let i = Math.floor(-w / 0.075) - 1; i <= w / 0.075 + 1; i++) {
        const own = rolls(place(6, i, row), 5);
        const x = (i + own[0]) * 0.075;
        if (own[1] > 0.5) continue;
        for (let k = -2; k < 3; k += small ? 2 : 1) pen.form(k % 2 ? paints.grass : deep(look, paints.grass, 0.24), limbOf([[x + k * 0.004, ground(x) + 0.008], [x + k * 0.007, ground(x) - 0.016 - own[2] * 0.01], [x + k * 0.013, ground(x) - 0.03 - own[2] * 0.03 + Math.abs(k) * 0.006]], [0.003, 0.0026, 0.0004], 3), 0);
      }
    }
    ctx.restore();
  },
};
