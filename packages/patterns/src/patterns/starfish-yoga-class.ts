import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'starSize', label: 'Starfish Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bending', label: 'Bending (stiff to supple)', min: 0.35, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'class', label: 'Class (few to full)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Starfish: arms are 1 long, up is negative ─────────

/** One arm: the angle where it leaves the body, how far it turns until the tip, and its length. In degrees */
type Arm = readonly [angle: number, turn: number, long?: number];
interface Pose {
  arms: readonly Arm[];
  /** Lies on the sand and is seen from above */
  flat?: boolean;
  /** Stands on something */
  on?: 'stone' | 'block';
  /** Lines that show a wobble */
  wobble?: boolean;
  face?: 'calm' | 'effort' | 'sleep' | 'oops';
  lean?: number;
}

const POSES: readonly Pose[] = [
  // Tree: one leg, the other foot rests on the knee, hands meet above the head
  { arms: [[-90, 0, 0.72], [-22, -84, 1.1], [84, 8, 1.06], [150, -120, 0.98], [202, 84, 1.1]], face: 'calm' },
  // Warrior: a long step, arms out
  { arms: [[-90, 6, 0.8], [-6, 6, 1.02], [38, 52, 1.05], [140, -14, 1.12], [186, -6, 1.02]], face: 'effort' },
  // Bridge: bends backwards until hands and feet stand on the sand
  { arms: [[-92, 60, 0.7], [-8, 98, 1.12], [30, 62, 1.02], [150, -62, 1.02], [188, -98, 1.12]] },
  // Handstand with legs that swing
  { arms: [[70, 14, 0.95], [110, -14, 0.95], [-26, -74, 1.05], [-92, 34, 1.02], [204, 92, 1.05]], wobble: true },
  // Lotus seat
  { arms: [[-90, 0, 0.82], [4, 96, 0.96], [44, 128, 0.98], [136, -128, 0.98], [176, -96, 0.96]], face: 'calm' },
  // The flyer: one arm on a stone
  { arms: [[90, 0, 0.95], [18, -46, 1.05], [-44, -22, 1], [222, 24, 1], [160, 50, 1.05]], on: 'stone', lean: 10, face: 'calm' },
  // Dog: hips up, all others down
  { arms: [[-86, -34, 0.9], [22, 40, 1.05], [52, 24, 1], [128, -24, 1], [158, -40, 1.05]] },
  // Boat: sits on the tail end, everything else up
  { arms: [[92, -70, 0.55], [-24, -22, 1.08], [-52, -10, 1.05], [226, 12, 1.05], [204, 26, 1.08]], wobble: true, face: 'effort' },
  // Falls over
  { arms: [[-62, 62, 1], [-4, -66, 1], [62, 48, 1], [128, -92, 0.95], [204, 74, 1]], lean: 24, wobble: true, face: 'oops' },
  // Splits
  { arms: [[-90, 0, 0.76], [-40, -62, 1.06], [22, -26, 1.1], [158, 26, 1.1], [220, 62, 1.06]], face: 'calm' },
  // Side plank
  { arms: [[62, 24, 1.02], [168, -26, 1.12], [186, -44, 1.12], [-96, 8, 1.05], [-30, 32, 0.84]], face: 'effort' },
  // Cobra: lies on its belly and looks up
  { arms: [[-58, -46, 1.06], [20, 74, 0.92], [58, 30, 0.74], [160, 12, 1.16], [196, -30, 1.12]], face: 'calm' },
  // Dancer on a block: one leg swings up behind and meets the hand
  { arms: [[88, 4, 1.02], [14, -112, 1.16], [-58, 66, 0.98], [196, -6, 1.06], [-112, -14, 0.8]], on: 'block' },
  // Half moon: one leg, one hand, one leg far out
  { arms: [[74, 12, 1.02], [122, -10, 1.02], [182, 14, 1.16], [-84, 0, 1.08], [-18, 14, 0.8]], lean: -6, face: 'calm' },
  // Sleeps after all this
  { arms: [[-96, 26], [-22, 34], [50, -30], [128, 26], [196, -36]], flat: true, face: 'sleep' },
  // Stretch on the mat
  { arms: [[-90, -10, 1.05], [-14, 22], [58, 16], [122, -16], [194, -22]], flat: true },
];

interface Limb {
  points: Dot[];
  widths: number[];
}

/** Bends the arms of a pose, puts its lowest point on y = 0 and says where it touches the ground. */
function takePose({ arms, flat, lean = 0 }: Pose, bending: number): { limbs: Limb[]; middle: Dot; feet: number[] } {
  const steps = 8;
  const raw = arms.map(([angle, turn, long = 1]): Limb => {
    let [x, y] = [0, 0];
    const points: Dot[] = [[0, 0]];
    for (let i = 0; i < steps; i++) {
      const a = ((angle + lean + turn * bending * ((i + 0.5) / steps) ** 1.15) * Math.PI) / 180;
      [x, y] = polar(long / steps, a, x, y);
      points.push([x, y]);
    }
    return { points, widths: points.map((_, i) => mix(0.25, 0.082, (i / steps) ** 0.8)) };
  });
  if (flat) return { limbs: raw, middle: [0, 0], feet: [] };
  const low = Math.max(0.3, ...raw.flatMap(({ points, widths }) => points.map(([, y], i) => y + widths[i])));
  const limbs = raw.map(({ points, widths }) => ({ points: points.map(([x, y]): Dot => [x, y - low]), widths }));
  const feet = limbs.flatMap(({ points }) => {
    const [x, y] = points[steps];
    return y > -0.28 ? [x] : [];
  });
  return { limbs, middle: [0, -low], feet: feet.length > 0 ? feet : [0] };
}

type Skin = 'dots' | 'plates' | 'bands' | 'knobs' | 'spine' | 'tips' | 'net' | 'rows';
const SKINS: readonly Skin[] = ['dots', 'plates', 'bands', 'knobs', 'spine', 'tips', 'net', 'rows'];

interface Coat {
  main: string;
  trim: string;
  spot: string;
  skin: Skin;
}

function drawStarfish(pen: Pen, pose: Pose, bending: number, coat: Coat, own: number) {
  const { look } = pen;
  const { main, trim, spot, skin } = coat;
  const { limbs, middle } = takePose(pose, bending);
  const outline = [...limbs.map(({ points, widths }) => limbOf(points, widths, 3)), ballOf(...middle, 0.3)];
  pen.form(main, outline);
  const fine = pen.pixel > 46;
  // Shade on the lower side of every arm
  for (const { points, widths } of limbs) pen.clip(limbOf(points, widths, 3), () => {
    pen.form(deep(look, main, 0.2), limbOf(points.map(([x, y]): Dot => [x + 0.03, y + 0.1]), widths.map((wide) => wide * 0.9), 3), 0);
    pen.form(main, limbOf(points.map(([x, y]): Dot => [x - 0.015, y - 0.055]), widths.map((wide) => wide * 0.96), 3), 0);
  });
  pen.disc(main, middle[0], middle[1], 0.24);
  for (const { points, widths } of limbs) {
    const n = points.length - 1;
    const along = (t: number): [x: number, y: number, a: number, wide: number] => {
      const i = Math.min(n - 1, Math.floor(t * n));
      const [p, q] = [points[i], points[i + 1]];
      return [...between(p, q, t * n - i), Math.atan2(q[1] - p[1], q[0] - p[0]), mix(widths[i], widths[i + 1], t * n - i)];
    };
    const side = (t: number, k: number): Dot => {
      const [x, y, a, wide] = along(t);
      return polar(wide * k, a + Math.PI / 2, x, y);
    };
    if (skin === 'bands') for (const t of [0.34, 0.52, 0.7, 0.87]) pen.line(trim, 0.075 * (1.2 - t * 0.6), side(t, -0.92), side(t + 0.03, 0), side(t, 0.92));
    if (skin === 'tips') {
      pen.form(trim, limbOf(points.slice(5), widths.slice(5).map((wide) => wide * 0.99), 3), 0);
      if (fine) for (const t of [0.3, 0.44]) pen.disc(spot, ...side(t, 0), 0.045 * (1.3 - t));
    }
    if (skin === 'spine') {
      pen.curve(trim, 0.06, [0.2, 0.45, 0.7, 0.92].map((t) => side(t, 0)));
      if (fine) for (const t of [0.3, 0.45, 0.6, 0.75]) for (const s of [-1, 1]) pen.line(trim, 0.024, side(t, 0), side(t + 0.08, s * 0.72));
    }
    if (skin === 'plates') for (let i = 0; i < 6; i++) {
      const t = 0.26 + i * 0.125;
      const [x, y, a, wide] = along(t);
      pen.form(i % 2 ? spot : trim, polyOf([polar(wide * 0.62, a - 1.57, x, y), polar(wide * 0.5 + 0.03, a, x, y), polar(wide * 0.62, a + 1.57, x, y), polar(wide * 0.5 + 0.03, a + 3.14, x, y)]), 0);
    }
    if (skin === 'dots') for (let i = 0; i < 6; i++) {
      const t = 0.24 + i * 0.135;
      pen.disc(trim, ...side(t, 0), 0.05 * (1.35 - t));
      if (fine) for (const s of [-1, 1]) pen.disc(spot, ...side(t + 0.06, s * 0.62), 0.028 * (1.3 - t * 0.7));
    }
    if (skin === 'knobs') for (let i = 0; i < 5; i++) for (const s of [-1, 1]) {
      const [x, y] = side(0.26 + i * 0.15 + (s > 0 ? 0.07 : 0), s * 0.42);
      const r = 0.055 * (1.3 - i * 0.14);
      pen.disc(deep(look, main, 0.4), x + 0.008, y + 0.014, r);
      pen.disc(trim, x, y, r * 0.86);
    }
    if (skin === 'net') for (let i = 0; i < 6; i++) for (const s of [-1, 1]) pen.line(trim, 0.024, side(0.18 + i * 0.13, -0.9 * s), side(0.31 + i * 0.13, 0.9 * s));
    if (skin === 'rows') for (const k of [-0.52, 0, 0.52]) pen.curve(k ? trim : spot, 0.036, [0.18, 0.4, 0.62, 0.86].map((t) => side(t, k)));
  }
  const [mx, my] = middle;
  if (pose.face && pen.pixel > 30) {
    pen.disc(light(look, main, 0.3), mx, my, 0.2);
    const ink = distinct(light(look, main, 0.3), [look.ink, look.pale], 110);
    if (pose.face === 'oops') {
      for (const s of [-1, 1]) pen.disc(ink, mx + s * 0.075, my - 0.03, 0.028, 0.034);
      pen.disc(ink, mx, my + 0.075, 0.03, 0.035);
    } else {
      for (const s of [-1, 1]) pen.arc(ink, 0.026, mx + s * 0.078, my - (pose.face === 'effort' ? 0.015 : 0.045), 0.04, pose.face === 'effort' ? 1.12 * Math.PI : 0.12 * Math.PI, pose.face === 'effort' ? 1.88 * Math.PI : 0.88 * Math.PI);
      if (pose.face === 'effort') pen.line(ink, 0.024, [mx - 0.045, my + 0.07], [mx, my + 0.06], [mx + 0.045, my + 0.07]);
      else pen.arc(ink, 0.022, mx, my + 0.03, 0.052, 0.15 * Math.PI, 0.85 * Math.PI);
    }
    if (pose.face === 'sleep') {
      for (const [k, r] of [[0, 0.035], [1, 0.05], [2, 0.07]]) pen.ball(light(look, trim, 0.7), mx + 0.24 + k * 0.13, my - 0.22 - k * 0.15, r, r, 0, pen.rim * 0.6);
    }
  } else {
    for (let k = 0; k < 5; k++) pen.disc(trim, ...polar(0.13, k * 1.257 + own * 6, mx, my), 0.036);
    pen.disc(spot, mx, my, 0.055);
  }
}

// ── What else is on the beach ─────────

interface Kit {
  look: Look;
  red: string;
  gold: string;
  blue: string;
  green: string;
  plum: string;
  stone: string;
  shell: string;
}

/** The teacher, 2 wide, on a flat stone. Both claws are folded above the head. */
function drawCrab(pen: Pen, { look, red, stone, green }: Kit) {
  pen.form(stone, blobOf([[-0.95, -0.02], [-0.78, -0.28], [0, -0.36], [0.78, -0.28], [0.95, -0.02], [0.6, 0.12], [-0.6, 0.12]]));
  pen.form(light(look, stone, 0.35), blobOf([[-0.72, -0.18], [0, -0.32], [0.72, -0.18], [0, -0.08]]), 0);
  pen.at(0, -0.3, 1, (p) => {
    const dark = deep(look, red, 0.3);
    for (const s of [-1, 1]) for (let k = 0; k < 4; k++) {
      const [kx, ky] = [s * (0.62 + k * 0.07), -0.42 + k * 0.12];
      p.limb(dark, [[s * 0.36, -0.22 + k * 0.04], [kx, ky], [s * (0.68 + k * 0.03), -0.04 + k * 0.03]], [0.06, 0.055, 0.025]);
    }
    for (const s of [-1, 1]) {
      p.limb(red, [[s * 0.4, -0.44], [s * 0.66, -0.78], [s * 0.32, -1.1]], [0.075, 0.08, 0.075]);
      p.form(red, [blobOf([[s * 0.34, -1.04], [s * 0.36, -1.3], [s * 0.16, -1.52], [s * 0.05, -1.5], [s * 0.12, -1.26], [s * 0.18, -1.06]]), blobOf([[s * 0.2, -1.06], [s * 0.06, -1.14], [s * 0.03, -1.32], [s * 0.1, -1.22], [s * 0.24, -1.14]])]);
    }
    p.form(red, blobOf([[-0.56, -0.3], [-0.42, -0.56], [0, -0.66], [0.42, -0.56], [0.56, -0.3], [0.36, -0.08], [0, -0.02], [-0.36, -0.08]]));
    for (const [x, y] of [[-0.32, -0.42], [0.32, -0.42], [-0.22, -0.5], [0.22, -0.5]]) p.disc(light(look, red, 0.45), x, y, 0.035);
    for (const s of [-1, 1]) {
      p.line(dark, 0.07, [s * 0.14, -0.6], [s * 0.15, -0.78]);
      p.ball(look.pale, s * 0.15, -0.84, 0.1);
      p.arc(look.ink, 0.032, s * 0.15, -0.86, 0.055, 0.08 * Math.PI, 0.92 * Math.PI);
    }
    p.arc(look.ink, 0.032, 0, -0.34, 0.14, 0.15 * Math.PI, 0.85 * Math.PI);
    // A seaweed headband
    p.curve(green, 0.06, [[-0.34, -0.56], [0, -0.665], [0.34, -0.56]]);
  });
}

function drawUrchin(pen: Pen, { look, plum, gold, blue }: Kit) {
  // The ball has met the spines
  pen.form(gold, blobOf([[0.32, 0.02], [0.36, -0.16], [0.62, -0.26], [0.78, -0.18], [1.0, -0.3], [1.28, -0.16], [1.34, 0.04], [0.8, 0.12]]));
  for (const [a, b] of [[0.5, 0.56], [0.86, 0.84], [1.16, 1.1]]) pen.curve(light(look, gold, 0.6), 0.06, [[a, -0.2], [(a + b) / 2 + 0.04, -0.08], [b, 0.06]]);
  for (const [x, y, dx, dy] of [[0.62, -0.38, -0.05, -0.16], [0.8, -0.36, 0.04, -0.2], [0.98, -0.44, 0.13, -0.13]]) pen.line(look.ink, 0.03, [x, y], [x + dx, y + dy]);
  const spikes: Trace = (c) => {
    for (let k = 0; k < 24; k++) {
      const a = Math.PI * (0.94 + (k / 23) * 1.12);
      const [x0, y0] = polar(0.3, a - 0.09, -0.25, -0.24);
      c.moveTo(x0, y0);
      c.lineTo(...polar(k % 2 ? 0.66 : 0.56, a, -0.25, -0.24));
      c.lineTo(...polar(0.3, a + 0.09, -0.25, -0.24));
    }
  };
  pen.form(plum, [spikes, ballOf(-0.25, -0.24, 0.35, 0.31)]);
  pen.disc(light(look, plum, 0.22), -0.25, -0.2, 0.27, 0.22);
  for (const s of [-1, 1]) {
    pen.disc(look.pale, -0.25 + s * 0.1, -0.27, 0.062);
    pen.disc(look.ink, -0.23 + s * 0.1, -0.25, 0.032);
  }
  pen.arc(look.ink, 0.028, -0.25, -0.06, 0.07, 1.2 * Math.PI, 1.8 * Math.PI);
  pen.disc(light(look, blue, 0.6), -0.06, -0.17, 0.022, 0.036);
}

/** A hermit crab that comes late with its mat */
function drawLate(pen: Pen, { look, red, shell, green, gold }: Kit) {
  for (const x of [-0.05, 0.12, 0.3]) pen.line(deep(look, red, 0.2), 0.07, [x, -0.16], [x + 0.1, 0.0]);
  pen.form(shell, blobOf([[-0.62, -0.1], [-0.6, -0.5], [-0.3, -0.76], [0.06, -0.66], [0.2, -0.32], [0.06, -0.06]]));
  pen.curve(deep(look, shell, 0.45), 0.045, range(0, 12).map((k) => polar(0.29 - k * 0.022, k * 0.72 + 0.6, -0.22, -0.38)));
  pen.form(red, blobOf([[0.04, -0.3], [0.34, -0.4], [0.48, -0.24], [0.36, -0.08], [0.06, -0.08]]));
  for (const [x, y] of [[0.3, -0.62], [0.44, -0.6]]) {
    pen.line(red, 0.045, [x + 0.02, -0.36], [x, y]);
    pen.disc(look.pale, x, y, 0.065);
    pen.disc(look.ink, x + 0.02, y, 0.036);
  }
  pen.form(red, blobOf([[0.44, -0.2], [0.62, -0.32], [0.74, -0.2], [0.62, -0.18], [0.68, -0.08], [0.5, -0.1]]));
  pen.at(-0.28, -0.82, 0.62, (p) => drawRoll(p, green, gold), -0.1);
}

/** A rolled mat of seaweed, 1.3 long */
function drawRoll(pen: Pen, green: string, band: string) {
  const { look } = pen;
  pen.form(green, (c) => {
    c.moveTo(-0.6, -0.36);
    c.lineTo(0.55, -0.36);
    c.ellipse(0.55, -0.16, 0.14, 0.2, 0, -Math.PI / 2, Math.PI / 2);
    c.lineTo(-0.6, 0.04);
    c.ellipse(-0.6, -0.16, 0.14, 0.2, 0, Math.PI / 2, Math.PI * 1.5);
    c.closePath();
  });
  for (const x of [-0.2, 0.24]) pen.stroke(band, 0.07, (c) => c.ellipse(x, -0.16, 0.12, 0.195, 0, -Math.PI / 2, Math.PI / 2));
  pen.form(light(look, green, 0.3), ballOf(-0.6, -0.16, 0.13, 0.19), pen.rim * 0.8);
  pen.curve(deep(look, green, 0.4), 0.028, range(0, 9).map((k): Dot => [-0.6 + Math.cos(k * 0.9) * (0.1 - k * 0.01), -0.16 + Math.sin(k * 0.9) * (0.15 - k * 0.015)]));
}

/** A mat on the sand, seen at a slant, with a frilled edge */
function drawMat(pen: Pen, color: string, trim: string, own: number, flat: boolean) {
  const { look } = pen;
  const deepness = flat ? 1.02 : 0.32;
  const edge: Dot[] = [];
  const corner = (x: number, y: number): Dot => [x + (flat ? 0 : -y * 0.5), y * deepness];
  const run = (x0: number, y0: number, x1: number, y1: number, n: number) => {
    for (let i = 0; i < n; i++) {
      const [x, y] = [mix(x0, x1, i / n), mix(y0, y1, i / n)];
      const out = (i % 2 ? 0.05 : -0.01) * (y0 === y1 ? Math.sign(x1 - x0) : 0);
      const outX = (i % 2 ? 0.05 : -0.01) * (x0 === x1 ? Math.sign(y0 - y1) : 0);
      edge.push(corner(x - outX, y - out * (flat ? 1 : 2)));
    }
  };
  run(-1.12, -0.88, 1.12, -0.88, 14);
  run(1.12, -0.88, 1.12, 0.88, 8);
  run(1.12, 0.88, -1.12, 0.88, 14);
  run(-1.12, 0.88, -1.12, -0.88, 8);
  const mat = blobOf(edge);
  pen.form(color, mat);
  pen.clip(mat, () => {
    if (own < 0.4) for (const x of [-0.92, -0.8, 0.8, 0.92]) pen.line(trim, 0.06, corner(x, -1.1), corner(x, 1.1));
    else if (own < 0.7) for (const y of [-0.66, 0.66]) pen.curve(trim, 0.05, range(0, 24).map((i) => corner(-1.3 + i * 0.113, y + (i % 2 ? 0.09 : -0.09))));
    else for (const x of [-1, 0, 1]) pen.line(trim, 0.045, corner(x * 0.4 - 0.7, -1.1), corner(x * 0.4 - 0.7, 1.1));
    pen.line(deep(look, color, 0.25), 0.03, corner(-1.3, 0), corner(1.3, 0));
  });
}

type Shell = (pen: Pen, color: string) => void;
const SHELLS: readonly Shell[] = [
  (p, color) => {
    p.form(color, blobOf([[-0.12, 0.5], [-0.8, -0.05], [-0.55, -0.6], [0, -0.78], [0.55, -0.6], [0.8, -0.05], [0.12, 0.5]]));
    for (const a of [-0.8, -0.4, 0, 0.4, 0.8]) p.line(deep(p.look, color, 0.32), 0.07, [a * 0.15, 0.36], [a * 0.72, -0.56]);
  },
  (p, color) => {
    p.form(color, blobOf([[-0.9, 0.22], [-0.3, -0.36], [0.24, -0.46], [0.6, -0.2], [0.58, 0.26], [0.2, 0.42], [-0.3, 0.34]]));
    for (const x of [-0.45, -0.12, 0.2]) p.curve(deep(p.look, color, 0.35), 0.07, [[x - 0.05, -0.36 - x * 0.2], [x + 0.1, 0], [x, 0.36]]);
  },
  (p, color) => {
    p.ball(color, 0, 0, 0.7, 0.6);
    for (let k = 0; k < 5; k++) p.disc(deep(p.look, color, 0.4), ...polar(0.32, k * 1.257 - 1.57), 0.11, 0.055, k * 1.257 - 1.57);
  },
];

// scheme-mode: semantic — starfish in all colours, sand and water in their nearest hues
export const starfishYogaClass: PatternGenerator = {
  name: 'starfish-yoga-class',
  displayName: 'Starfish Yoga Class',
  description:
    'Starfish take a yoga class on the sand. They stand on one arm, bend backwards, balance on a stone and fall over, on mats of seaweed and with a calm crab as the teacher. A sea urchin has a flat ball, a hermit crab comes late, and one starfish sleeps.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const starSize = getParam(options, paramDefs, 'starSize');
    const bending = getParam(options, paramDefs, 'bending');
    const full = getParam(options, paramDefs, 'class');
    const place = forkPlaces(rand);
    const layout = forkRand(rand);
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

    const sand = lerpColor(near(look, 40, level(0.86, 0.4)), night ? near(look, 215, 0.3) : bg, level(0.25, 0.55));
    const sea = lerpColor(near(look, 195, level(0.6, 0.32)), near(look, 155, level(0.62, 0.34)), 0.45);
    const kit: Kit = {
      look,
      red: near(look, 6, 0.52),
      gold: near(look, 46, 0.76),
      blue: near(look, 212, 0.46),
      green: near(look, 135, level(0.46, 0.4)),
      plum: near(look, 285, 0.4),
      stone: near(look, 215, level(0.56, 0.5)),
      shell: near(look, 20, 0.72),
    };

    // ── The sand with raked waves, and tongues of water that come in at an angle
    pen.flat(sand, -w, -h, w * 2, h * 2);
    const slope = (scene[0] < 0.5 ? -1 : 1) * (0.3 + scene[1] * 0.75);
    const [across, along]: Dot[] = [[-Math.sin(slope), Math.cos(slope)], [Math.cos(slope), Math.sin(slope)]];
    const period = 1.72;
    const tide = 0.12;
    const start = (scene[2] - 0.5) * 0.8 + 0.62;
    const onBeach = (u: number, v: number): Dot => [along[0] * u + across[0] * v, along[1] * u + across[1] * v];
    const far = Math.hypot(w, h);
    const rake = 0.062;
    for (let k = Math.floor(-far / rake); k <= far / rake; k++) {
      const points: Dot[] = [];
      for (let s = Math.floor(-far / 0.1); s <= far / 0.1; s++) {
        const u = s * 0.1;
        const v = k * rake + Math.sin(u * 4.6 + k * 0.3 + scene[3] * 6) * 0.045 + Math.sin(u * 9 + k * 0.7) * 0.01;
        const point = onBeach(u, v);
        if (Math.abs(point[0]) < w + 0.15 && Math.abs(point[1]) < h + 0.15) points.push(point);
      }
      if (points.length > 2) pen.curve(k % 2 ? light(look, sand, level(0.45, 0.16)) : deep(look, sand, level(0.12, 0.2)), 0.0055, points);
    }
    for (let k = Math.floor((-far - start) / period); k <= (far - start) / period + 1; k++) {
      const middle = start + k * period;
      const strip = (more: number, phase: number): Trace => {
        const line = (sign: number) => range(Math.floor(-far / 0.1) - 1, Math.ceil(far / 0.1) + 1).map((s): Dot => {
          const u = s * 0.1;
          const v = middle + sign * (tide + more + Math.abs(Math.sin(u * 3.1 + scene[4] * 6 + sign + phase)) * 0.085 + Math.sin(u * 1.1 + k) * 0.03);
          return onBeach(u, v);
        });
        return (c) => {
          const [top, bottom] = [line(-1), line(1).reverse()];
          traceSmooth(c, top, false);
          for (const point of bottom) c.lineTo(...point);
          c.closePath();
        };
      };
      pen.form(deep(look, sand, 0.16), strip(0.05, 0.14), 0);
      pen.form(pale, strip(0.012, 0), 0);
      pen.form(lerpColor(sea, pale, 0.4), strip(-0.012, 0.03), 0);
      pen.form(sea, strip(-0.055, 0.12), 0);
      for (let s = Math.floor(-far / 0.2); s <= far / 0.2; s++) {
        const own = rolls(place(5, s, k), 2);
        const [u, v] = [(s + own[0]) * 0.2, middle + (own[1] - 0.5) * 0.14];
        const at = (du: number, dv: number) => onBeach(u + du, v + dv);
        pen.curve(lerpColor(sea, pale, 0.5), 0.006, [at(-0.06, 0), at(-0.02, -0.012), at(0.03, 0.008), at(0.08, -0.004)]);
      }
    }

    // ── Who has come: rows along the water, small ones in the gaps
    const beach = period - 2 * (tide + 0.13);
    const rows = Math.max(2, Math.round(beach / (0.39 * starSize)));
    const [stepU, stepV] = [0.41 * starSize, beach / rows];
    const guests: { x: number; y: number; r: number; small: boolean; col: number; row: number; own: number[] }[] = [];
    for (let k = Math.floor((-far - start) / period) - 1; k <= (far - start) / period + 1; k++) for (let j = 0; j < rows; j++) {
      const row = k * rows + j;
      const shift = (wrapIndex(j, 2) * 0.5 + scene[3]) * stepU;
      for (let col = Math.floor((-far - shift) / stepU) - 1; col <= (far - shift) / stepU + 1; col++) for (const small of [false, true]) {
        const own = rolls(place(small ? 7 : 6, col, row), 12);
        const [x, y] = onBeach((col + (small ? 0.5 : 0) + (own[8] - 0.5) * 0.18) * stepU + shift, start + k * period + tide + 0.13 + (j + 0.5 + (small ? 0.42 : 0) + (own[9] - 0.5) * 0.2) * stepV);
        const r = (small ? 0.082 : 0.2) * starSize * (0.92 + own[10] * 0.2);
        if (small && j === rows - 1) continue;
        if (own[11] > (small ? full * 0.62 : 0.6 + full * 0.48) || Math.abs(x) > w + r * 1.4 || Math.abs(y) > h + r * 1.5) continue;
        guests.push({ x, y, r, small, col, row, own });
      }
    }
    const first = Math.floor(scene[5] * POSES.length);
    const coatOf = (i: number, own: number): Coat => {
      const paint = toned(look, nth(brights, i + Math.floor(scene[7] * 8)), nth([0.52, 0.66, 0.44, 0.6], i));
      const main = distinct(sand, [paint, toned(look, paint, 0.4), deep(look, paint, 0.5)], 95);
      const others = range(1, brights.length).map((k) => nth(brights, i + k * 2 + 1));
      const trim = distinct(main, [i % 3 === 1 ? deep(look, main, 0.6) : pale, light(look, main, 0.75), ink], 100);
      return { main, trim, spot: distinct(main, [...others.map((color) => toned(look, color, i % 2 ? 0.76 : 0.34)), trim], 90), skin: nth(SKINS, i * 3 + Math.floor(own * 2)) };
    };
    const matColors = [kit.green, lerpColor(near(look, 135, level(0.56, 0.46)), kit.gold, 0.32), near(look, 165, level(0.4, 0.34))];

    // Two or three only float. That is a pose too.
    for (let k = Math.floor((-far - start) / period); k <= (far - start) / period + 1; k++) for (let s = Math.floor(-far / 0.62) - 1; s <= far / 0.62 + 1; s++) {
      const own = rolls(place(8, s, k), 6);
      const [x, y] = onBeach((s + own[0] * 0.5) * 0.62, start + k * period + Math.sin((s + own[0] * 0.5) * 0.62 * 1.1 + k) * 0.03);
      if (Math.abs(x) > w + 0.2 || Math.abs(y) > h + 0.2 || own[1] > 0.3 + full * 0.6) continue;
      const pose: Pose = { arms: [[-90, 14, 0.96], [-18, 20], [54, -18], [126, 18], [198, -20]], flat: true, face: 'calm' };
      pen.at(x, y, 0.098, (p) => {
        for (const [r0, a] of [[1.24, 0.3], [1.5, 2.4], [1.24, 3.6], [1.5, 5.3]]) p.arc(lerpColor(sea, pale, 0.62), 0.05, 0, 0, r0, a, a + 1.1);
        drawStarfish(p, pose, bending, coatOf(s * 3 + k, own[2]), own[3]);
      }, own[4] * 1.4 - 0.7, false, 0.04);
    }

    interface Star { x: number; y: number; r: number; own: number[]; pose: Pose; coat: Coat; mat: boolean }
    const drawStar = ({ x, y, r, own, pose, coat, mat }: Star) => {
      const size = r * 0.9;
      const mirror = own[1] < 0.5;
      const { limbs, middle, feet } = takePose(pose, bending);
      const rest = pose.on === 'stone' ? 0.42 : pose.on === 'block' ? 0.3 : 0;
      const ground = pose.flat ? 0 : r * 0.78;
      if (mat) pen.at(x, y + (pose.flat ? 0 : ground - r * 0.02), size, (p) => drawMat(p, nth(matColors, own[2] * 9), light(look, nth(matColors, own[2] * 9), 0.4), own[3], pose.flat === true), pose.flat ? own[4] * 1.2 - 0.6 : 0, mirror, 0.022);
      const turn = pose.flat ? own[4] * 1.2 - 0.6 : 0;
      const shade = withAlpha(ink, night ? 0.45 : 0.24);
      pen.at(x, y + ground, size, (p) => {
        // The shadow falls to the right on the sand
        const { ctx: c } = p;
        const body = [...limbs.map(({ points, widths }) => limbOf(points, widths, 3)), ballOf(...middle, 0.3)];
        c.save();
        if (pose.flat) c.translate(0.08, 0.1);
        else c.transform(1, 0, mirror ? 0.62 : -0.62, 0.24, 0, -rest * 0.24);
        c.fillStyle = shade;
        c.beginPath();
        for (const trace of body) trace(c);
        c.fill();
        c.restore();
        if (pose.on === 'stone') {
          p.form(kit.stone, blobOf([[-0.46, 0.04], [-0.4, -0.3], [-0.1, -0.44], [0.26, -0.42], [0.46, -0.18], [0.44, 0.06], [0, 0.12]]));
          p.form(light(look, kit.stone, 0.3), blobOf([[-0.3, -0.26], [-0.06, -0.38], [0.24, -0.36], [0.06, -0.24]]), 0);
        } else if (pose.on === 'block') {
          p.box(kit.gold, -0.62, -0.3, 1.24, 0.36, 0.05);
          p.flat(light(look, kit.gold, 0.4), -0.58, -0.28, 1.16, 0.09, 0.03);
        } else for (const fx of feet) p.disc(withAlpha(ink, 0.25), fx, 0.0, 0.17, 0.05);
        if (pose.wobble && p.pixel > 30) for (const s of [-1, 1]) for (const k of [0, 1]) p.arc(deep(look, sand, 0.5), 0.03, middle[0], middle[1], 1.02 + k * 0.13, s > 0 ? -0.62 : Math.PI + 0.42, s > 0 ? -0.42 : Math.PI + 0.62);
        p.at(0, -rest, 1, (q) => drawStarfish(q, pose, bending, coat, own[5]));
      }, turn, mirror, 0.03);
    };
    const things: { y: number; draw: () => void }[] = [];
    for (const { x, y, r, small, col, row, own } of guests) {
      const turn = nth(POSES, first + col * 5 + row * 3);
      const coat = coatOf(col * 2 + row * 3 + (small ? 1 : 0), own[0]);
      if (!small) {
        const teacher = wrapIndex(col * 3 + row * 4 + Math.floor(scene[6] * 13), 13) === 0;
        if (teacher) things.push({ y: y + r * 0.7, draw: () => pen.at(x, y + r * 0.72, r * 0.98, (p) => {
          p.disc(withAlpha(ink, 0.22), 0.14, 0.06, 1.0, 0.16);
          drawCrab(p, kit);
        }, 0, false, 0.03) });
        else things.push({ y: turn.flat ? y - r * 0.9 : y + r * 0.78, draw: () => drawStar({ x, y, r, own, pose: turn, coat, mat: turn.flat || own[7] < full * 0.8 }) });
        continue;
      }
      const kind = wrapIndex(col + row * 2, 5);
      things.push({ y: y + r * 0.6, draw: () => {
        if (kind > 2) return drawStar({ x, y, r: r * 1.25, own, pose: nth(POSES, first + col * 3 + 1), coat, mat: false });
        pen.at(x, y + r * 0.6, r, (p) => {
          p.disc(withAlpha(ink, 0.2), 0.1, 0.05, 0.85, 0.12);
          if (kind === 0) p.at(-0.3, 0, 1.1, (q) => drawUrchin(q, kit));
          else if (kind === 1) drawLate(p, kit);
          else {
            drawRoll(p, nth(matColors, own[2] * 9), kit.gold);
            p.at(0.12, -0.34, 0.86, (q) => drawRoll(q, nth(matColors, own[2] * 9 + 1), kit.red), 0.08);
          }
        }, 0, own[1] < 0.5, 0.04);
      } });
    }
    for (const item of tossLayout(layout, { width, height, granularity: Math.min(width, height) / unit, gap: 0.03, tiers: [{ radius: 0.022, jitter: 0.35, fill: 0.55 }] })) {
      const [x, y, r] = [(item.x - width / 2) / unit, (item.y - height / 2) / unit, item.r / unit];
      const own = rolls(item.rand, 3);
      const v = x * across[0] + y * across[1] - start;
      if (Math.abs(v - Math.round(v / period) * period) < tide + 0.09) continue;
      pen.at(x + r * 0.15, y + r * 0.2, r * 0.8, (p) => p.disc(withAlpha(ink, 0.18), 0, 0, 0.85, 0.7));
      if (own[0] < 0.62) pen.at(x, y, r * 0.8, (p) => SHELLS[Math.floor(own[1] * SHELLS.length)](p, light(look, nth([kit.shell, kit.gold, kit.plum, kit.red], own[2] * 9), 0.5)), item.rotation, false, 0.09);
      else pen.at(x, y, r * 0.7, (p) => p.form(light(look, kit.stone, own[2] * 0.4), blobOf([[-0.9, 0.1], [-0.4, -0.6], [0.5, -0.55], [0.9, 0.1], [0.3, 0.6], [-0.5, 0.55]])), item.rotation, false, 0.09);
    }
    things.sort((a, b) => a.y - b.y);
    for (const { draw } of things) draw();
    ctx.restore();
  },
};
