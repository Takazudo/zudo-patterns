import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'frogSize', label: 'Frog Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bouts', label: 'Bouts (few to many)', min: 0.4, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'public', label: 'Public', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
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

/** The first colour that is easy to tell from `base`, by hue or by brightness */
function distinct(base: string, candidates: readonly string[], far = 105): string {
  const [r, g, b] = hexToRgb(base);
  const distance = (color: string) => {
    const [r2, g2, b2] = hexToRgb(color);
    return Math.hypot(r - r2, g - g2, b - b2);
  };
  return candidates.find((color) => distance(color) >= far) ?? contrastingColor(base, candidates);
}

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

// ── Brush: every outline is heavier at the lower right, as if the hand pressed there ─────────

function inked(pen: Pen, color: string, traces: Trace | readonly Trace[], heavy = 1) {
  const { ctx, look } = pen;
  if (pen.pixel > 34) {
    ctx.save();
    ctx.translate(0.008 * heavy, 0.012 * heavy);
    pen.form(look.ink, traces, 0.03 * heavy, look.ink);
    ctx.restore();
  }
  pen.form(color, traces, 0.012 * heavy, look.ink);
}

/** One stroke that starts thin, swells and runs out */
const brush = (pen: Pen, color: string, width: number, points: readonly Dot[]) => pen.form(color, limbOf(points, points.map((_, i) => width * Math.max(0.12, Math.sin(((i + 0.35) / points.length) * Math.PI)) ** 1.2), 5), 0);

/** The knee or elbow between two places */
function jointOf([ax, ay]: Dot, [bx, by]: Dot, long: number, bend: number): Dot {
  const far = Math.hypot(bx - ax, by - ay);
  const out = Math.sqrt(Math.max(0, long * long - (far * far) / 4)) * bend;
  return [(ax + bx) / 2 + ((by - ay) / (far || 1)) * out, (ay + by) / 2 - ((bx - ax) / (far || 1)) * out];
}

// ── Frogs: about 1 high, feet on y = 0, they look to the right ─────────

type Face = 'push' | 'laugh' | 'shock' | 'calm';
interface Pose {
  hip: Dot;
  chest: Dot;
  head: Dot;
  tilt?: number;
  /** The far one first */
  feet: readonly [Dot, Dot];
  hands: readonly [Dot, Dot];
  bends?: readonly [number, number];
  face: Face;
}
interface Skin {
  main: string;
  belly: string;
  patch: string;
  belt: string;
  mark: string;
  design: number;
}

function drawFoot(pen: Pen, color: string, [x, y]: Dot, turn = 0) {
  pen.at(x, y, 1, (p) => inked(p, color, blobOf([[-0.05, -0.05], [0.05, -0.07], [0.2, -0.045], [0.16, -0.015], [0.225, 0.012], [0.13, 0.014], [0.12, 0.045], [0.02, 0.022], [-0.07, 0.015]]), 0.8), turn);
}

function drawHand(pen: Pen, color: string, [x, y]: Dot, angle: number) {
  if (pen.pixel < 30) {
    pen.ball(color, x, y, 0.065);
    return;
  }
  inked(pen, color, [-0.55, 0, 0.55].map((a) => limbOf([[x, y], polar(0.085, angle + a, x, y)], [0.036, 0.028])), 0.8);
  pen.disc(color, x, y, 0.045);
}

function drawLeg(pen: Pen, color: string, hip: Dot, foot: Dot, bend: number) {
  const knee = jointOf(hip, foot, 0.27, bend);
  drawFoot(pen, color, foot);
  inked(pen, color, limbOf([hip, knee, [foot[0] - 0.02, foot[1] - 0.045]], [0.15, 0.105, 0.045]));
}

function drawArm(pen: Pen, color: string, shoulder: Dot, hand: Dot, bend: number) {
  const elbow = jointOf(shoulder, hand, Math.max(0.24, Math.hypot(hand[0] - shoulder[0], hand[1] - shoulder[1]) * 0.53), bend);
  drawHand(pen, color, hand, Math.atan2(hand[1] - elbow[1], hand[0] - elbow[0]));
  inked(pen, color, limbOf([shoulder, elbow, hand], [0.088, 0.066, 0.045]));
}

function drawHead(pen: Pen, { main, belly, patch }: Skin, face: Face) {
  const { look } = pen;
  const skull = blobOf([[-0.21, 0.02], [-0.18, -0.09], [-0.02, -0.135], [0.17, -0.1], [0.27, -0.01], [0.24, 0.085], [0.08, 0.15], [-0.12, 0.13]]);
  const eyes: Dot[] = [[-0.05, -0.14], [0.13, -0.135]];
  inked(pen, main, [...eyes.map(([x, y]) => ballOf(x, y, 0.08)), skull]);
  pen.clip(skull, () => {
    pen.disc(belly, 0.12, 0.16, 0.24, 0.115, -0.12);
    pen.disc(patch, -0.16, -0.02, 0.06, 0.045);
    pen.disc(patch, -0.1, 0.055, 0.03);
  });
  eyes.forEach(([x, y], i) => {
    pen.ball(look.pale, x + 0.008, y + 0.004, 0.056, 0.056, 0, 0.01);
    if (face === 'laugh') pen.arc(look.ink, 0.02, x + 0.01, y + 0.02, 0.034, 1.1 * Math.PI, 1.9 * Math.PI);
    else pen.disc(look.ink, x + (face === 'push' ? 0.026 : 0.014), y + (face === 'push' ? 0.012 : 0), face === 'shock' ? 0.02 : 0.034, face === 'shock' ? 0.024 : 0.026);
    // Brows of an effort
    if (face === 'push') brush(pen, look.ink, 0.017, [[x - 0.06 + i * 0.012, y - 0.05 + i * 0.03], [x + 0.01, y - 0.02], [x + 0.07 - i * 0.02, y - 0.02 - i * 0.025]]);
  });
  if (face === 'shock') pen.ball(deep(look, belly, 0.7), 0.15, 0.062, 0.06, 0.05, 0, 0.012);
  else if (face === 'laugh') {
    pen.form(deep(look, main, 0.75), blobOf([[-0.02, 0.03], [0.14, 0.05], [0.25, 0.01], [0.2, 0.085], [0.09, 0.105]]), 0);
    pen.disc(near(look, 5, 0.6), 0.12, 0.085, 0.05, 0.018);
  } else brush(pen, look.ink, 0.013, face === 'push' ? [[-0.05, 0.075], [0.08, 0.03], [0.18, 0.03], [0.25, 0.055]] : [[-0.05, 0.02], [0.08, 0.06], [0.19, 0.05], [0.26, 0.01]]);
  pen.disc(look.ink, 0.235, -0.035, 0.009);
  if (face === 'push') for (const [x, y] of [[-0.2, -0.24], [-0.28, -0.14]]) pen.form(light(look, near(look, 200, 0.75), 0.4), blobOf([[x, y - 0.045], [x + 0.022, y + 0.01], [x, y + 0.03], [x - 0.022, y + 0.01]]), 0.01);
}

/** What lies behind, the body with belt and head, or the near arm */
function drawFrog(pen: Pen, skin: Skin, pose: Pose, part: 'far' | 'body' | 'arm') {
  const { look } = pen;
  const { hip, chest, head, tilt = 0, feet, hands, bends = [1, 1], face } = pose;
  const { main, belly, patch, belt, mark, design } = skin;
  const a = Math.atan2(chest[1] - hip[1], chest[0] - hip[0]);
  const [ax, ay] = [Math.cos(a), Math.sin(a)];
  // From the hips along the back, and to the belly side
  const on = (t: number, v: number): Dot => [hip[0] + ax * t - ay * v, hip[1] + ay * t + ax * v];
  const shoulder = between(hip, chest, 0.95);
  if (part === 'far') {
    const far = deep(look, main, 0.2);
    drawArm(pen, far, [shoulder[0] + 0.05, shoulder[1]], hands[0], bends[0]);
    drawLeg(pen, far, [hip[0] - 0.02, hip[1] + 0.02], feet[0], 1);
    return;
  }
  if (part === 'arm') {
    drawArm(pen, main, shoulder, hands[1], bends[1]);
    return;
  }
  const long = Math.hypot(chest[0] - hip[0], chest[1] - hip[1]);
  const torso = limbOf([hip, on(long * 0.5, 0.045), chest], [0.235, 0.275, 0.18], 8);
  inked(pen, main, torso);
  pen.clip(torso, () => {
    pen.form(belly, blobOf([on(-0.3, 0.12), on(0.1, 0.13), on(long, 0.06), on(long + 0.2, 0.2), on(long * 0.5, 0.42), on(-0.2, 0.4)]), 0);
    for (const [t, v, r] of [[0.02, -0.19, 0.055], [0.16, -0.14, 0.036], [0.26, -0.2, 0.055], [0.4, -0.1, 0.04], [0.12, -0.24, 0.03]]) pen.disc(patch, ...on(t, v), r, r * 0.8);
    // The belt: the only thing a wrestler wears
    pen.form(belt, polyOf([on(0.04, -0.4), on(0.23, -0.4), on(0.2, 0), on(0.16, 0.4), on(-0.02, 0.4), on(0.02, 0)]), 0.014, look.ink);
    for (let k = -3; k < 4; k++) {
      const v = k * 0.095;
      if (design === 0) pen.facet(mark, on(0.04, v), on(0.11, v - 0.045), on(0.19, v), on(0.11, v + 0.045));
      else if (design === 1) pen.line(mark, 0.024, on(0.04, v - 0.03), on(0.19, v + 0.03));
      else if (design === 2) pen.disc(mark, ...on(0.115, v), 0.034);
      else pen.line(mark, 0.022, on(0.05, v - 0.047), on(0.17, v), on(0.05, v + 0.047));
    }
  });
  // Knot at the back
  inked(pen, belt, [ballOf(...on(0.19, -0.3), 0.055, 0.034, a + 0.5), ballOf(...on(0.05, -0.3), 0.055, 0.034, a - 0.5), ballOf(...on(0.12, -0.27), 0.038)], 0.7);
  drawLeg(pen, main, [hip[0] + 0.03, hip[1] + 0.04], feet[1], 1);
  pen.at(...head, 1.12, (p) => drawHead(p, skin, face), tilt);
}

// ── Everybody else ─────────

/** The referee: a hare in a wide jacket, 1 high to the ears, feet on y = 0 */
function drawHare(pen: Pen, jacket: string, mark: string, fan: string) {
  const { look } = pen;
  const fur = lerpColor(look.pale, look.night ? '#ffffff' : look.bg, 0.12);
  const far = deep(look, fur, 0.14);
  for (const [x, color] of [[-0.1, far], [0.08, fur]] as const) inked(pen, color, limbOf([[x, -0.14], [x + 0.01, -0.03], [x + 0.13, -0.012]], [0.055, 0.04, 0.035]), 0.8);
  // Ears first, one of them folded
  inked(pen, far, limbOf([[0.03, -0.72], [-0.02, -0.88], [-0.14, -0.93]], [0.035, 0.045, 0.02]), 0.8);
  inked(pen, fur, limbOf([[0.1, -0.72], [0.12, -0.88], [0.09, -1.04]], [0.035, 0.05, 0.018]), 0.8);
  pen.form(near(look, 5, 0.68), limbOf([[0.105, -0.78], [0.115, -0.88], [0.1, -0.97]], [0.01, 0.022, 0.006]), 0);
  const coat = blobOf([[-0.12, -0.54], [0.12, -0.54], [0.2, -0.34], [0.25, -0.1], [0, -0.06], [-0.24, -0.1], [-0.19, -0.34]]);
  inked(pen, jacket, coat);
  pen.clip(coat, () => {
    for (let r = 0; r < 3; r++) for (let k = -2; k < 3; k++) pen.arc(mark, 0.018, (k + (r % 2) * 0.5) * 0.12, -0.08 - r * 0.1, 0.045, Math.PI, TAU);
    pen.form(mark, polyOf([[-0.3, -0.33], [0.3, -0.33], [0.3, -0.27], [-0.3, -0.27]]), 0);
    pen.line(fur, 0.05, [-0.09, -0.56], [0.04, -0.4], [0.12, -0.56]);
  });
  // Sleeve, paw and the fan
  inked(pen, jacket, polyOf([[0.06, -0.52], [0.15, -0.46], [0.36, -0.56], [0.31, -0.7], [0.16, -0.62]]), 0.9);
  pen.at(0.35, -0.64, 1, (p) => {
    p.line(look.ink, 0.034, [0, 0.03], [0, -0.13]);
    inked(p, fan, blobOf([[0, -0.1], [0.11, -0.13], [0.16, -0.23], [0.09, -0.32], [0.0, -0.29], [-0.09, -0.32], [-0.16, -0.23], [-0.11, -0.13]]), 0.9);
    for (let k = 0; k < 5; k++) p.disc(mark, ...polar(0.052, k * 1.257 - 1.57, 0, -0.205), 0.027);
  }, 0.35);
  inked(pen, fur, ballOf(0.345, -0.635, 0.045), 0.7);
  inked(pen, fur, limbOf([[-0.1, -0.48], [-0.2, -0.38], [-0.12, -0.3]], [0.05, 0.045, 0.035]), 0.8);
  const face = blobOf([[-0.09, -0.6], [-0.06, -0.73], [0.06, -0.77], [0.18, -0.7], [0.23, -0.6], [0.15, -0.53], [0.02, -0.51]]);
  inked(pen, fur, face, 0.9);
  pen.disc(look.ink, 0.1, -0.66, 0.018, 0.024);
  pen.disc(withAlpha(near(look, 5, 0.62), 0.55), 0.05, -0.585, 0.034, 0.024);
  pen.disc(near(look, 5, 0.5), 0.225, -0.625, 0.017, 0.013);
  // He calls
  pen.form(deep(look, near(look, 5, 0.4), 0.4), blobOf([[0.13, -0.575], [0.2, -0.58], [0.17, -0.54]]), 0);
  for (const y of [-0.61, -0.59]) pen.line(look.ink, 0.008, [0.14, y], [0.02, y + (y + 0.6) * 2.4]);
}

/** A monkey with bowls of rice, 1 high, walks to the right */
function drawMonkey(pen: Pen, jacket: string, mark: string, tall: number) {
  const { look } = pen;
  const fur = look.skins.length > 3 ? '#a9835f' : lerpColor(look.ink, look.pale, 0.45);
  const skin = look.skins[0];
  const face = lerpColor(skin, near(look, 5, 0.55), 0.35);
  const dark = deep(look, fur, 0.2);
  brush(pen, look.ink, 0.05, [[-0.12, -0.2], [-0.36, -0.16], [-0.46, -0.36], [-0.38, -0.52]]);
  brush(pen, fur, 0.035, [[-0.12, -0.2], [-0.36, -0.16], [-0.46, -0.36], [-0.38, -0.5]]);
  for (const [x, to, color] of [[-0.08, -0.2, dark], [0.06, 0.16, fur]] as const) inked(pen, color, limbOf([[x, -0.2], [(x + to) / 2 + 0.05, -0.12], [to, -0.03], [to + 0.1, -0.02]], [0.075, 0.06, 0.042, 0.036]), 0.8);
  const bowl = (x: number, y: number) => pen.at(x, y, 1, (p) => {
    inked(p, look.pale, blobOf([[-0.13, 0], [-0.1, -0.09], [0, -0.14], [0.1, -0.09], [0.13, 0]]), 0.8);
    for (const [dx, dy] of [[-0.05, -0.06], [0.02, -0.09], [0.06, -0.04], [-0.01, -0.03]]) p.line(deep(look, look.pale, 0.25), 0.012, [dx, dy], [dx + 0.018, dy - 0.012]);
    const cup: Trace = (c) => {
      c.moveTo(-0.16, -0.015);
      c.lineTo(0.16, -0.015);
      c.quadraticCurveTo(0.14, 0.12, 0.05, 0.13);
      c.lineTo(-0.05, 0.13);
      c.quadraticCurveTo(-0.14, 0.12, -0.16, -0.015);
      c.closePath();
    };
    inked(p, mark, cup, 0.8);
    p.line(jacket, 0.022, [-0.13, 0.04], [0.13, 0.04]);
  });
  const coat = blobOf([[-0.12, -0.52], [0.09, -0.54], [0.17, -0.36], [0.16, -0.16], [0, -0.12], [-0.19, -0.16], [-0.18, -0.36]]);
  inked(pen, jacket, coat);
  pen.clip(coat, () => {
    for (let k = -2; k < 4; k++) pen.line(mark, 0.022, [k * 0.1 - 0.05, -0.6], [k * 0.1 - 0.05, -0.05]);
  });
  // A stack on the head and one in the hands
  for (let k = 0; k < tall; k++) bowl(0.02 + (k % 2) * 0.02, -0.98 - k * 0.145);
  bowl(0.36, -0.42);
  inked(pen, fur, [ballOf(-0.16, -0.68, 0.055), ballOf(0.2, -0.69, 0.05), ballOf(0.02, -0.7, 0.17, 0.16)], 0.9);
  pen.form(face, blobOf([[0.04, -0.62], [-0.04, -0.7], [-0.02, -0.79], [0.06, -0.78], [0.14, -0.79], [0.18, -0.7], [0.14, -0.6], [0.08, -0.57]]), 0);
  for (const x of [0.02, 0.12]) pen.disc(look.ink, x, -0.71, 0.016, 0.02);
  pen.arc(look.ink, 0.013, 0.08, -0.65, 0.035, 0.15 * Math.PI, 0.85 * Math.PI);
  inked(pen, fur, limbOf([[-0.02, -0.46], [0.12, -0.34], [0.27, -0.34]], [0.055, 0.048, 0.04]), 0.8);
}

/** A squatting toad who throws pollen, 1 wide */
function drawToad(pen: Pen, color: string, belt: string, mark: string) {
  const { look } = pen;
  const belly = light(look, color, 0.55);
  const wart = deep(look, color, 0.3);
  const pollen = near(look, 48, 0.78);
  // The cloud he throws
  for (let i = 0; i < 46; i++) {
    const t = Math.sqrt(frac(i * 0.7549));
    const [x, y] = polar(0.5 + t * 0.62, -1.0 + (frac(i * 0.5698) - 0.5) * 1.1 * t + t * 0.2, 0.12, -0.35);
    pen.disc(i % 3 ? pollen : light(look, pollen, 0.5), x, y, 0.016 + 0.026 * frac(i * 0.618));
  }
  drawFoot(pen, deep(look, color, 0.2), [-0.34, -0.04], Math.PI + 0.2);
  inked(pen, color, blobOf([[-0.36, -0.06], [-0.42, -0.34], [-0.28, -0.62], [0, -0.7], [0.27, -0.62], [0.38, -0.34], [0.34, -0.06], [0, 0]]));
  pen.form(belly, blobOf([[-0.18, -0.08], [-0.2, -0.36], [0.02, -0.46], [0.24, -0.36], [0.22, -0.08]]), 0);
  pen.form(belt, polyOf([[-0.35, -0.2], [0.35, -0.2], [0.34, -0.1], [-0.35, -0.1]]), 0.014, look.ink);
  for (let k = -4; k < 5; k++) pen.disc(mark, k * 0.075, -0.15, 0.022);
  for (const s of [-1, 1]) {
    inked(pen, color, blobOf([[s * 0.2, -0.02], [s * 0.22, -0.26], [s * 0.42, -0.3], [s * 0.5, -0.12], [s * 0.42, 0]]));
    drawFoot(pen, color, [s * 0.36, 0.02], s < 0 ? Math.PI : 0);
  }
  for (const [x, y] of [[-0.3, -0.42], [-0.22, -0.55], [0.28, -0.48], [-0.34, -0.3], [-0.4, -0.16], [0.42, -0.18]]) pen.disc(wart, x, y, 0.024);
  // Basket with more
  pen.at(-0.52, 0, 1, (p) => {
    p.disc(pollen, 0, -0.17, 0.14, 0.07);
    inked(p, near(look, 35, 0.55), polyOf([[-0.16, -0.16], [0.16, -0.16], [0.11, 0.02], [-0.11, 0.02]]), 0.8);
    for (const y of [-0.11, -0.05]) p.line(deep(look, near(look, 35, 0.55), 0.35), 0.014, [-0.13, y], [0.13, y]);
  });
  drawArm(pen, color, [-0.28, -0.46], [-0.44, -0.24], 1);
  drawArm(pen, color, [0.26, -0.48], [0.5, -0.84], 1);
  pen.at(-0.02, -0.72, 1.05, (p) => {
    const skull = blobOf([[-0.27, 0.02], [-0.22, -0.1], [0, -0.13], [0.22, -0.1], [0.27, 0.02], [0.18, 0.12], [0, 0.15], [-0.18, 0.12]]);
    inked(p, color, [ballOf(-0.14, -0.13, 0.08), ballOf(0.14, -0.13, 0.08), skull]);
    p.disc(belly, 0, 0.1, 0.17, 0.045);
    for (const s of [-1, 1]) {
      p.ball(look.pale, s * 0.14 + 0.006, -0.13, 0.054, 0.054, 0, 0.01);
      p.disc(look.ink, s * 0.14 + 0.022, -0.135, 0.032, 0.022);
      p.disc(wart, s * 0.2, 0.0, 0.017);
      p.disc(wart, s * 0.13, -0.035, 0.012);
    }
    brush(p, look.ink, 0.014, [[-0.2, 0.0], [-0.08, 0.06], [0.08, 0.06], [0.2, 0.0]]);
  }, 0.08);
}

/** The public: small frogs and mice, 1 high, y = 0 is the water line */
function drawGuest(pen: Pen, kind: number, colors: readonly [string, string, string]) {
  const { look } = pen;
  const [skin, cloth, mark] = colors;
  if (kind === 0) {
    // Somebody leaned too far: only two legs are left
    const water = light(look, near(look, 195, 0.75), 0.5);
    for (const s of [-1, 1]) {
      inked(pen, skin, limbOf([[s * 0.1, 0.05], [s * 0.3, -0.3], [s * 0.2, -0.62]], [0.12, 0.08, 0.05]), 1.6);
      pen.at(s * 0.2, -0.64, 1.7, (p) => drawFoot(p, skin, [0, 0], s < 0 ? -2.2 : -0.9));
      for (const [x, y, r] of [[0.42, -0.36, 0.06], [0.6, -0.2, 0.05], [0.52, -0.56, 0.04], [0.32, -0.16, 0.05]]) pen.ball(water, s * x, y, r, r * 1.2, 0, 0.03);
    }
    pen.form(water, blobOf([[-0.6, 0.04], [-0.44, -0.18], [-0.26, 0], [-0.1, -0.12], [0.06, 0], [0.26, -0.16], [0.42, 0], [0.6, -0.1], [0.62, 0.1], [0, 0.18]]), 0.04);
    return;
  }
  if (kind === 1) {
    // A frog cheers with both arms
    for (const s of [-1, 1]) {
      inked(pen, skin, limbOf([[s * 0.2, -0.3], [s * 0.42, -0.46], [s * 0.4, -0.86]], [0.08, 0.07, 0.055]), 1.6);
      for (const a of [-2.1, -1.55, -1]) pen.limb(skin, [[s * 0.4, -0.86], polar(0.13, a, s * 0.4, -0.86)], [0.036, 0.034], 0.03);
    }
    inked(pen, cloth, blobOf([[-0.24, -0.38], [0.24, -0.38], [0.32, 0.06], [-0.32, 0.06]]), 1.6);
    pen.line(mark, 0.06, [-0.24, -0.14], [0.24, -0.14]);
    pen.at(0, -0.56, 1.35, (p) => {
      inked(p, skin, [ballOf(-0.12, -0.12, 0.08), ballOf(0.12, -0.12, 0.08), blobOf([[-0.24, 0.02], [-0.18, -0.1], [0, -0.12], [0.18, -0.1], [0.24, 0.02], [0.14, 0.13], [-0.14, 0.13]])], 1.2);
      for (const s of [-1, 1]) {
        p.disc(look.pale, s * 0.12, -0.125, 0.052);
        p.disc(look.ink, s * 0.11, -0.13, 0.028);
      }
      p.form(deep(look, skin, 0.75), blobOf([[-0.14, 0.01], [0.14, 0.01], [0.07, 0.09], [-0.07, 0.09]]), 0);
    });
    return;
  }
  if (kind === 2) {
    // From behind, in a straw hat, with a pennant
    const straw = near(look, 45, 0.74);
    pen.line(look.ink, 0.045, [0.36, 0], [0.4, -1.2]);
    inked(pen, cloth, polyOf([[0.4, -1.2], [0.92, -1.04], [0.39, -0.84]]), 1.6);
    pen.disc(mark, 0.53, -1.03, 0.07);
    inked(pen, cloth, blobOf([[-0.26, -0.4], [0.26, -0.4], [0.36, 0.06], [-0.36, 0.06]]), 1.6);
    for (const x of [-0.14, 0, 0.14]) pen.line(mark, 0.04, [x, -0.34], [x * 1.4, 0.02]);
    inked(pen, skin, limbOf([[0.22, -0.28], [0.34, -0.36]], [0.08, 0.07]), 1.4);
    inked(pen, skin, blobOf([[-0.28, -0.52], [0, -0.66], [0.28, -0.52], [0.2, -0.36], [-0.2, -0.36]]), 1.4);
    inked(pen, straw, blobOf([[-0.44, -0.52], [-0.18, -0.74], [0, -0.94], [0.18, -0.74], [0.44, -0.52], [0, -0.44]]), 1.6);
    for (const x of [-0.24, -0.08, 0.08, 0.24]) pen.line(deep(look, straw, 0.35), 0.026, [0, -0.88], [x, -0.52]);
    return;
  }
  // A mouse with a paper fan
  const fur = lerpColor(lerpColor(look.ink, look.pale, 0.55), near(look, 25, 0.5), 0.25);
  inked(pen, cloth, blobOf([[-0.2, -0.4], [0.2, -0.4], [0.3, 0.06], [-0.3, 0.06]]), 1.6);
  for (const y of [-0.26, -0.1]) pen.line(mark, 0.045, [-0.2, y], [0.2, y]);
  inked(pen, fur, [ballOf(-0.24, -0.8, 0.16), ballOf(0.24, -0.8, 0.16), blobOf([[-0.26, -0.56], [-0.16, -0.76], [0.16, -0.76], [0.26, -0.56], [0.1, -0.38], [-0.1, -0.38]])], 1.6);
  for (const s of [-1, 1]) {
    pen.disc(near(look, 5, 0.66), s * 0.24, -0.8, 0.09);
    pen.disc(look.ink, s * 0.1, -0.6, 0.036, 0.042);
  }
  pen.disc(near(look, 5, 0.5), 0, -0.47, 0.04);
  pen.at(0.44, -0.42, 1, (p) => {
    p.line(look.ink, 0.045, [0, 0.12], [0, -0.06]);
    inked(p, mark, ballOf(0, -0.22, 0.2, 0.18), 1.5);
    p.facet(cloth, [0, -0.06], [-0.13, -0.32], [-0.02, -0.38]);
    p.facet(cloth, [0, -0.06], [0.06, -0.38], [0.15, -0.3]);
  }, 0.3);
  inked(pen, fur, limbOf([[0.2, -0.3], [0.42, -0.36]], [0.06, 0.06]), 1.2);
}

type Bout = 'push' | 'start' | 'lift' | 'throw' | 'bump' | 'kids';
type Side = 'salt' | 'monkeys' | 'rest';

/** Two poses each. The second frog is mirrored. */
const POSES: Record<Exclude<Bout, 'kids'>, readonly [Pose, Pose, number]> = {
  push: [
    { hip: [-0.26, -0.36], chest: [0.12, -0.5], head: [0.36, -0.56], tilt: 0.25, feet: [[-0.66, -0.05], [0.02, 0.03]], hands: [[0.76, -0.5], [0.86, -0.36]], bends: [-1, -1], face: 'push' },
    { hip: [-0.22, -0.38], chest: [0.12, -0.62], head: [0.3, -0.86], tilt: 0.05, feet: [[-0.6, -0.05], [0.04, 0.03]], hands: [[0.8, -0.34], [0.84, -0.52]], bends: [-1, -1], face: 'push' },
    0.42,
  ],
  start: [
    { hip: [-0.22, -0.32], chest: [0.12, -0.42], head: [0.32, -0.6], feet: [[-0.42, -0.05], [-0.02, 0.03]], hands: [[0.34, -0.02], [0.24, 0.02]], bends: [-1, -1], face: 'push' },
    { hip: [-0.22, -0.32], chest: [0.12, -0.44], head: [0.32, -0.63], feet: [[-0.42, -0.05], [-0.02, 0.03]], hands: [[0.34, -0.02], [0.22, -0.26]], bends: [-1, 1], face: 'push' },
    0.6,
  ],
  lift: [
    { hip: [-0.1, -0.36], chest: [0.02, -0.66], head: [0.06, -0.9], tilt: -0.15, feet: [[-0.36, -0.05], [0.12, 0.03]], hands: [[0.58, -0.56], [0.6, -0.48]], bends: [-1, -1], face: 'push' },
    { hip: [0, -0.58], chest: [0.1, -0.92], head: [0.2, -1.16], tilt: -0.1, feet: [[-0.42, -0.42], [-0.16, -0.2]], hands: [[0.5, -0.94], [0.56, -0.8]], bends: [-1, -1], face: 'shock' },
    0.36,
  ],
  throw: [
    { hip: [-0.2, -0.38], chest: [0.04, -0.64], head: [0.22, -0.84], tilt: 0.1, feet: [[-0.56, -0.05], [0.1, 0.03]], hands: [[0.5, -0.62], [0.46, -0.44]], bends: [-1, -1], face: 'push' },
    { hip: [0.16, -0.66], chest: [-0.12, -0.42], head: [-0.34, -0.26], tilt: 2.5, feet: [[0.42, -1.02], [0.06, -1.06]], hands: [[-0.5, -0.06], [-0.26, 0.02]], bends: [1, -1], face: 'shock' },
    0.4,
  ],
  bump: [
    { hip: [-0.06, -0.38], chest: [-0.12, -0.7], head: [-0.06, -0.94], tilt: -0.3, feet: [[-0.4, -0.05], [0.14, 0.03]], hands: [[0.3, -0.98], [-0.52, -0.82]], bends: [1, 1], face: 'laugh' },
    { hip: [-0.06, -0.38], chest: [-0.12, -0.7], head: [-0.06, -0.94], tilt: -0.3, feet: [[-0.36, -0.05], [0.16, 0.03]], hands: [[0.24, -1.02], [-0.5, -0.88]], bends: [1, 1], face: 'laugh' },
    0.35,
  ],
};
const REST: Pose = { hip: [-0.06, -0.24], chest: [-0.02, -0.56], head: [0.04, -0.82], feet: [[0.44, -0.04], [0.4, 0.05]], hands: [[0.3, -0.62], [0.32, -0.5]], bends: [-1, -1], face: 'calm' };

// scheme-mode: semantic — frogs and belts in all colours of the palette, leaves and water in its nearest hues
export const frogWrestlingRing: PatternGenerator = {
  name: 'frog-wrestling-ring',
  displayName: 'Frog Wrestling Ring',
  description:
    'The frogs hold their great wrestling day on the lily leaves. Two heavy ones push with all their weight, a hare with a fan is the referee, a toad throws salt that is really pollen, monkeys bring bowls of rice, and the public leans too far and falls into the water.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const frogSize = getParam(options, paramDefs, 'frogSize');
    const bouts = getParam(options, paramDefs, 'bouts');
    const crowd = getParam(options, paramDefs, 'public');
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

    const size = 0.25 * frogSize;
    const [stepX, stepY] = [size * 2.72, size * 1.86];
    // Paper with a thin wash of water
    const paper = lerpColor(bg, near(look, 42, level(0.92, 0.16)), 0.4);
    const wash = lerpColor(paper, lerpColor(near(look, 205, level(0.7, 0.36)), near(look, 165, level(0.76, 0.34)), 0.35), look.single ? 0.24 : 0.62);
    const leaf = lerpColor(near(look, 125, level(0.6, 0.36)), wash, look.single ? 0.35 : 0.12);
    const rope = near(look, 45, level(0.82, 0.66));
    const skins = range(0, 7).map((i): Skin => {
      const main = toned(look, nth([near(look, 120, 0.5), near(look, 45, 0.62), near(look, 200, 0.5), near(look, 10, 0.52), near(look, 95, 0.66), near(look, 28, 0.42), near(look, 170, 0.6), near(look, 300, 0.5)], i), (look.single ? [0.8, 0.42, 0.68, 0.34, 0.86, 0.5, 0.36, 0.74] : [0.52, 0.68, 0.46, 0.56, 0.7, 0.4, 0.62, 0.5])[i]);
      const belt = distinct(main, range(0, brights.length - 1).map((k) => toned(look, nth(brights, i * 2 + k + Math.floor(scene[2] * 8)), i % 2 ? 0.34 : 0.62)), 120);
      return { main, belly: light(look, main, 0.66), patch: deep(look, main, 0.28), belt, mark: distinct(belt, [pale, near(look, 45, 0.8), ink], 120), design: i % 4 };
    });
    const skinOf = (i: number) => nth(skins, i);

    pen.flat(paper, -w, -h, w * 2, h * 2);
    // Water in wide brush strokes
    const wave = 0.115 * frogSize;
    for (let j = Math.floor(-h / wave) - 1; j <= h / wave + 1; j++) for (let i = Math.floor(-w / 0.7) - 1; i <= w / 0.7 + 1; i++) {
      const own = rolls(place(1, i, j), 4);
      const [x, y] = [(i + own[0]) * 0.7, (j + own[1] * 0.5) * wave];
      const long = 0.32 + own[2] * 0.4;
      const swing = (t: number): Dot => [x + (t - 0.5) * long, y + Math.sin(t * 9 + own[3] * 6) * 0.014];
      pen.form(wash, limbOf(range(0, 7).map((k) => swing(k / 7)), [0.004, 0.016, 0.026, 0.03, 0.03, 0.024, 0.014, 0.002], unit > 200 ? 4 : 2), 0);
      if (own[3] < 0.5 && unit > 130) brush(pen, deep(look, wash, level(0.3, 0.02)), 0.0035, range(0, 5).map((k): Dot => [swing(k / 8 + 0.2)[0], swing(k / 8 + 0.2)[1] + 0.012]));
    }

    const [r0, r1] = [Math.floor(-h / stepY - scene[0]) - 1, Math.ceil(h / stepY - scene[0]) + 1];
    const reach = Math.ceil(w / stepX) + 1;
    const BOUTS: readonly Bout[] = ['push', 'lift', 'kids', 'push', 'throw', 'start', 'bump'];
    const SIDES: readonly Side[] = ['salt', 'monkeys', 'rest'];

    for (let row = r0; row <= r1; row++) {
      for (let q = -reach; q <= reach; q++) {
        const own = rolls(place(2, q, row), 12);
        const x = (q + scene[1] + wrapIndex(row, 2) * 0.5) * stepX + (own[0] - 0.5) * size * 0.2;
        const y = (row + scene[0]) * stepY + (own[1] - 0.5) * size * 0.22;
        if (Math.abs(x) > w + size * 1.75 || y - size * 1.4 > h || y + size * 0.6 < -h) continue;
        const turn = wrapIndex(q * 2 + row * 3 + Math.floor(scene[3] * 7), 7);
        const quiet = own[2] > bouts || wrapIndex(q + row * 2 + Math.floor(scene[4] * 4), 4) === 0;
        const [one, two] = [skinOf(q * 3 + row * 5), skinOf(q * 3 + row * 5 + 1 + Math.floor(own[3] * 3))];
        const flip = own[4] < 0.5;

        // Pennants and grass behind the leaf
        pen.at(x, y - size * 0.3, size, (p) => {
          for (let k = 0; k < 7; k++) {
            const gx = -1.35 + k * 0.05 + (k % 2) * 0.03;
            brush(p, k % 2 ? leaf : deep(look, leaf, 0.3), 0.026, [[gx, 0.1], [gx + 0.03, -0.3], [gx + (k - 3) * 0.05, -0.62 - 0.12 * (k % 3)], [gx + (k - 3) * 0.11 + 0.05, -0.8 - 0.14 * (k % 3)]]);
          }
          if (own[5] < 0.7) for (const [k, px] of [[0, 1.2], [1, 1.46]]) {
            const cloth = nth(skins, q + row + k * 3 + Math.floor(own[6] * 4)).belt;
            const mark = distinct(cloth, [pale, near(look, 45, 0.8), ink], 120);
            p.line(ink, 0.03, [px, 0.1], [px, -0.98]);
            const flag = blobOf([[px, -0.96], [px + 0.1, -0.94], [px + 0.2, -0.96], [px + 0.22, -0.6], [px + 0.19, -0.24], [px + 0.1, -0.22], [px, -0.24], [px + 0.015, -0.6]]);
            inked(p, cloth, flag, 0.9);
            for (let m = 0; m < 4; m++) {
              if ((q + k) % 2) p.disc(mark, px + 0.11, -0.86 + m * 0.18, 0.055);
              else p.facet(mark, [px + 0.11, -0.94 + m * 0.18], [px + 0.175, -0.86 + m * 0.18], [px + 0.11, -0.78 + m * 0.18], [px + 0.045, -0.86 + m * 0.18]);
            }
          }
        }, 0, flip);

        // The leaf is the ring
        pen.at(x, y, size, (p) => {
          const notch = 0.9 + own[7] * 1.2;
          const rim = range(0, 26).map((k): Dot => {
            const a = notch + 0.16 + (k / 26) * (TAU - 0.32);
            const r = 1 + 0.025 * Math.sin(k * 1.7 + own[8] * 6);
            return [Math.cos(a) * 1.3 * r, Math.sin(a) * 0.5 * r - 0.08];
          });
          const shape: Trace = (c) => {
            traceSmooth(c, rim, false);
            c.lineTo(Math.cos(notch) * 0.5, Math.sin(notch) * 0.2 - 0.08);
            c.closePath();
          };
          p.ctx.save();
          p.ctx.translate(0, 0.05);
          p.form(deep(look, leaf, 0.34), shape, 0.03, ink);
          p.ctx.restore();
          p.form(leaf, shape, 0.014, ink);
          for (let k = 0; k < 13; k++) {
            const a = notch + 0.3 + (k / 12) * (TAU - 0.6);
            brush(p, deep(look, leaf, 0.2), 0.014, [[Math.cos(a) * 0.3, Math.sin(a) * 0.12 - 0.08], [Math.cos(a) * 0.75, Math.sin(a) * 0.29 - 0.08], [Math.cos(a) * 1.2, Math.sin(a) * 0.46 - 0.08]]);
          }
          p.stroke(deep(look, rope, 0.45), 0.075, ballOf(0, -0.05, 1.02, 0.31));
          p.stroke(rope, 0.052, ballOf(0, -0.055, 1.02, 0.31));
          for (let k = 0; k < 44; k++) {
            const [rx, ry] = [Math.cos((k / 44) * TAU) * 1.02, Math.sin((k / 44) * TAU) * 0.31 - 0.055];
            p.line(deep(look, rope, 0.4), 0.012, [rx - 0.018, ry + 0.018], [rx + 0.018, ry - 0.018]);
          }
        });

        pen.at(x, y, size, (p) => {
          const shadow = withAlpha(ink, 0.2);
          if (quiet) {
            const act = SIDES[wrapIndex(q + row + Math.floor(scene[5] * 3), 3)];
            p.disc(shadow, 0, 0.02, 0.72, 0.13);
            if (act === 'salt') {
              p.at(-0.3, 0.06, 1.06, (s) => drawToad(s, near(look, 30, 0.46), one.belt, one.mark));
            } else if (act === 'monkeys') {
              p.at(-0.5, -0.05, 0.92, (s) => drawMonkey(s, one.belt, one.mark, 2));
              p.at(0.42, 0.08, 0.98, (s) => drawMonkey(s, two.belt, two.mark, 3));
            } else {
              // A champion rests on a cushion, a small one fans
              inked(p, two.belt, blobOf([[-0.62, 0.06], [-0.66, -0.08], [-0.2, -0.12], [0.34, -0.08], [0.32, 0.06], [-0.16, 0.12]]));
              p.at(-0.16, -0.04, 1.06, (s) => {
                drawFrog(s, one, REST, 'far');
                drawFrog(s, one, REST, 'body');
                s.at(0.36, -0.52, 0.95, (b) => {
                  inked(b, pale, blobOf([[-0.13, 0], [-0.08, -0.1], [0, -0.13], [0.08, -0.1], [0.13, 0]]), 0.8);
                  inked(b, two.main, blobOf([[-0.16, -0.01], [0.16, -0.01], [0.09, 0.12], [-0.09, 0.12]]), 0.8);
                });
                drawFrog(s, one, REST, 'arm');
              });
              p.at(0.78, 0.08, 0.56, (s) => drawGuest(s, 3, [two.main, one.belt, pale]), 0, true);
            }
            return;
          }
          const act = BOUTS[turn];
          if (act === 'kids') {
            // Three small ones against one who does not even notice
            p.disc(shadow, 0, 0.02, 0.9, 0.13);
            const big: Pose = { hip: [-0.06, -0.38], chest: [-0.02, -0.68], head: [0.08, -0.94], feet: [[-0.34, -0.05], [0.12, 0.03]], hands: [[0.26, -0.66], [-0.36, -0.42]], bends: [-1, 1], face: 'laugh' };
            const small = POSES.push[0];
            p.at(-0.5, 0.0, 0.5, (s) => (['far', 'body', 'arm'] as const).forEach((part) => drawFrog(s, skinOf(q + row * 3 + 2), small, part)));
            p.at(0.42, 0.02, 1.14, (s) => (['far', 'body', 'arm'] as const).forEach((part) => drawFrog(s, one, big, part)), 0, true);
            p.at(-0.42, 0.12, 0.56, (s) => (['far', 'body', 'arm'] as const).forEach((part) => drawFrog(s, two, small, part)));
            p.at(-0.92, 0.1, 0.54, (s) => (['far', 'body', 'arm'] as const).forEach((part) => drawFrog(s, skinOf(q + row * 3 + 4), { ...small, face: 'laugh' }, part)));
          } else {
            const [a, b, gap] = POSES[act];
            p.disc(shadow, 0, 0.02, gap + 0.5, 0.13);
            const [left, right] = [(part: 'far' | 'body' | 'arm') => p.at(-gap, 0, 1, (s) => drawFrog(s, one, a, part)), (part: 'far' | 'body' | 'arm') => p.at(gap, 0, 1, (s) => drawFrog(s, two, b, part), 0, true)];
            left('far');
            right('far');
            right('body');
            left('body');
            right('arm');
            left('arm');
            if (act === 'bump') for (let k = 0; k < 7; k++) brush(p, ink, 0.016, [polar(0.16, -2.35 + k * 0.26, 0, -0.62), polar(0.24, -2.35 + k * 0.26, 0, -0.62), polar(0.32, -2.35 + k * 0.26, 0, -0.62)]);
          }
        }, 0, flip);
        if (!quiet && own[9] < 0.75) pen.at(x + (flip ? 1 : -1) * size * 1.12, y - size * 0.14, size * 0.86, (p) => drawHare(p, nth(skins, q + row * 2 + 3).belt, nth(skins, q + row * 2 + 3).mark, near(look, 45, 0.78)), 0, !flip);
      }
      // The public in front of the leaves
      for (let i = Math.floor((-w - stepX) / (size * 0.52)); i <= (w + stepX) / (size * 0.52); i++) {
        const own = rolls(place(3, i, row), 6);
        if (own[0] > crowd * 0.92) continue;
        const kind = Math.floor(own[1] * 4);
        const skin = nth(skins, Math.floor(own[2] * 8));
        const x = (i + own[3] * 0.5) * size * 0.52;
        const y = (row + scene[0]) * stepY + size * (0.72 + own[4] * 0.14);
        if (Math.abs(x) > w + size * 0.5 || y - size * 0.6 > h || y + size * 0.1 < -h) continue;
        pen.at(x, y, size * 0.44, (p) => {
          p.disc(withAlpha(pale, 0.5), 0, 0.06, 0.62, 0.1);
          drawGuest(p, kind, [skin.main, nth(skins, Math.floor(own[5] * 8)).belt, nth(skins, Math.floor(own[5] * 8)).mark]);
        }, 0, own[4] < 0.5);
      }
    }
    ctx.restore();
  },
};
