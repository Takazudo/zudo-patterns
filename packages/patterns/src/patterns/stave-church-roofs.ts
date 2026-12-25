import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hallSize', label: 'Hall Size', min: 0.85, max: 1.12, step: 0.01, defaultValue: 1 },
  { type: 'slider', key: 'tiers', label: 'Roof Tiers', min: 6, max: 9, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'winter', label: 'Winter', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.9 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const mod = (value: number, by: number) => ((value % by) + by) % by;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const lightness = (color: string) => contrastRatio(color, '#000000');

/** Add a smooth line through the points to the current path. */
function through(ctx: Ctx, points: readonly Dot[], closed = false) {
  const n = points.length;
  const at = (i: number) => (closed ? points[mod(i, n)] : points[clamp(i, 0, n - 1)]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly ink: string,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.012,
  ) {}
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, this.ink, this.pixel * size, rim));
    ctx.restore();
  }
  /** The rim of a colour. See-through colours get a see-through rim. */
  dark(color: string) {
    return color.startsWith('#') ? lerpColor(color, this.ink, 0.76) : withAlpha(this.ink, 0.5);
  }
  form(color: string, trace: (ctx: Ctx) => void, rim = this.rim) {
    const { ctx } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = 2 * Math.max(rim, 0.6 / this.pixel);
      ctx.strokeStyle = this.dark(color);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => through(ctx, points, true), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.8 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    through(ctx, points);
    ctx.stroke();
  }
  /** A round line with a dark rim */
  limb(color: string, width: number, ...points: Dot[]) {
    this.line(this.dark(color), width + 2 * Math.max(this.rim, 0.6 / this.pixel), ...points);
    this.line(color, width, ...points);
  }
  clip(trace: (ctx: Ctx) => void, draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

type Stop = readonly [x: number, y: number, halfWidth: number];
interface Rib {
  x: number;
  y: number;
  tx: number;
  ty: number;
  w: number;
}

/** A body along a smooth spine */
function sweep(stops: readonly Stop[], perSpan = 7): Rib[] {
  const ribs: Rib[] = [];
  const at = (i: number) => stops[clamp(i, 0, stops.length - 1)];
  for (let i = 0; i < stops.length - 1; i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    for (let k = i === 0 ? 0 : 1; k <= perSpan; k++) {
      const t = k / perSpan;
      const curve = (j: 0 | 1 | 2) =>
        0.5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t ** 3);
      ribs.push({ x: curve(0), y: curve(1), tx: 1, ty: 0, w: Math.max(0.003, curve(2)) });
    }
  }
  ribs.forEach((rib, i) => {
    const [p, q] = [ribs[Math.max(0, i - 1)], ribs[Math.min(ribs.length - 1, i + 1)]];
    const long = Math.hypot(q.x - p.x, q.y - p.y) || 1;
    rib.tx = (q.x - p.x) / long;
    rib.ty = (q.y - p.y) / long;
  });
  return ribs;
}

/** The point at `t` along the body and `v` across it, from edge -1 to edge 1 */
function onBody(ribs: readonly Rib[], t: number, v: number): Dot {
  const f = clamp(t) * (ribs.length - 1);
  const i = Math.min(ribs.length - 2, Math.floor(f));
  const [a, b] = [ribs[i], ribs[i + 1]];
  const k = f - i;
  const w = mix(a.w, b.w, k) * v;
  return [mix(a.x, b.x, k) - mix(a.ty, b.ty, k) * w, mix(a.y, b.y, k) + mix(a.tx, b.tx, k) * w];
}

function traceHull(ctx: Ctx, ribs: readonly Rib[], v = 1) {
  ribs.forEach(({ x, y, tx, ty, w }, i) => (i ? ctx.lineTo(x - ty * w * v, y + tx * w * v) : ctx.moveTo(x - ty * w * v, y + tx * w * v)));
  [...ribs].reverse().forEach(({ x, y, tx, ty, w }) => ctx.lineTo(x + ty * w * v, y - tx * w * v));
  ctx.closePath();
}

/**
 * The palette colour nearest to a hue. A palette of greys has no hues, so it gives tones instead:
 * rank 0 stands out most from the ground, rank 1 least.
 */
function paintBox(brights: readonly string[], ground: string) {
  const grey = brights.length > 1 && brights.every((color) => rgbToHsl(...hexToRgb(color)).s < 12);
  const ranked = [...brights].sort((a, b) => contrastRatio(b, ground) - contrastRatio(a, ground));
  return (hue: number, rank: number) => (grey ? ranked[Math.round(rank * (ranked.length - 1))] : nearestHue(brights, hue));
}

/** Lightest and darkest colour, the strong ones between them, and skin that belongs to the palette */
function readPalette(bg: string, fgColors: readonly string[]) {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
  const strong = withoutColor(withoutColor(fgColors, ink), pale);
  const single = new Set([ink, pale, ...strong]).size < 3;
  const brights = single ? (night ? [0.8, 0.42, 0.62] : [0.16, 0.5, 0.32]).map((by) => lerpColor(ink, pale, by)) : [...new Set(strong)];
  const warm = hasWarmth(fgColors) && !single;
  const skins = warm ? ['#8a573a', '#d39a70', '#6b4027', '#efc19a'] : [0.86, 0.56, 0.72].map((by) => lerpColor(ink, pale, by));
  const hairs = warm ? ['#2b1c18', '#4a2a1c', lerpColor(ink, '#5a3a28', 0.4)] : [ink, lerpColor(ink, pale, 0.2)];
  return { pale, ink, night, single, brights, warm, skins, hairs, paint: paintBox(brights, bg) };
}
type PaletteReading = ReturnType<typeof readPalette>;

// ── People ──────────────────────────────────────────────────────────────────
// One unit high, feet on y = 0, facing right.

interface Cast {
  skin: string;
  hair: string;
  top: string;
  low: string;
  shoe: string;
}
interface Pose {
  hip: Dot;
  neck: Dot;
  /** Knee and foot of the far and the near leg */
  legs: readonly (readonly [Dot, Dot])[];
  /** Elbow and hand of the far and the near arm */
  arms: readonly (readonly [Dot, Dot])[];
}
const STAND: Pose = { hip: [0, -0.44], neck: [0, -0.75], legs: [[[0.05, -0.23], [0.05, -0.03]], [[-0.05, -0.23], [-0.05, -0.03]]], arms: [[[0.12, -0.58], [0.2, -0.47]], [[-0.13, -0.57], [-0.08, -0.42]]] };
const WALK: Pose = { hip: [0, -0.43], neck: [0.02, -0.74], legs: [[[0.1, -0.25], [0.16, -0.03]], [[-0.04, -0.23], [-0.15, -0.05]]], arms: [[[0.13, -0.6], [0.23, -0.53]], [[-0.11, -0.57], [-0.02, -0.45]]] };
const SIT: Pose = { hip: [0, -0.3], neck: [0, -0.61], legs: [[[0.2, -0.31], [0.21, -0.03]], [[0.22, -0.28], [0.24, -0.03]]], arms: [[[0.1, -0.45], [0.22, -0.44]], [[0.02, -0.42], [0.17, -0.4]]] };

/** Head with face and hair about its own centre, about 0.2 high */
function drawHead(pen: Pen, cast: Cast, style: number, mood: 'smile' | 'asleep' | 'gasp' = 'smile') {
  const { skin, hair } = cast;
  const line = contrastingColor(skin, [pen.ink, hair], 2);
  if (style >= 0.72) pen.blob(hair, [[-0.06, -0.09], [0.03, -0.1], [0.02, 0.05], [-0.02, 0.15], [-0.12, 0.17], [-0.12, 0.02]]);
  if (style >= 0.5 && style < 0.72) pen.ball(hair, -0.1, -0.075, 0.05);
  pen.ball(skin, 0.092, 0.018, 0.022, 0.02);
  pen.ball(skin, 0, 0, 0.09, 0.1);
  pen.disc(skin, 0.084, 0.018, 0.02, 0.018);
  pen.form(hair, (ctx) => {
    ctx.moveTo(0.075, -0.062);
    ctx.bezierCurveTo(0.05, -0.135, -0.075, -0.13, -0.1, -0.045);
    ctx.bezierCurveTo(-0.112, 0, -0.1, 0.045, -0.076, 0.062);
    ctx.bezierCurveTo(-0.05, 0.03, -0.055, 0, -0.03, -0.02);
    ctx.bezierCurveTo(0, -0.034, 0.05, -0.03, 0.075, -0.062);
  });
  pen.disc(skin, -0.036, 0.014, 0.018, 0.022);
  if (mood === 'asleep') pen.line(line, 0.012, [0.028, 0.0], [0.043, 0.008], [0.058, 0.0]);
  else pen.disc(line, 0.043, -0.004, 0.0125, 0.0165);
  if (mood === 'gasp') pen.disc(line, 0.05, 0.054, 0.016, 0.022);
  else pen.line(line, 0.01, [0.03, 0.05], [0.05, 0.057], [0.066, 0.044]);
}

/** `hem` turns trousers into a skirt or robe that ends at that height. */
function drawPerson(pen: Pen, cast: Cast, pose: Pose, options: { hem?: number; hair?: number; mood?: 'smile' | 'asleep' | 'gasp'; tilt?: number; sleeve?: boolean; behindArm?: () => void } = {}) {
  const { hip, neck, legs, arms } = pose;
  const { hem, hair = 0.2, mood, tilt = 0, sleeve = true, behindArm } = options;
  const { skin, top, low, shoe } = cast;
  const shoulder: Dot = [neck[0], neck[1] + 0.055];
  const arm = ([elbow, hand]: readonly [Dot, Dot], color: string) => {
    pen.ball(skin, hand[0], hand[1], 0.034);
    if (sleeve) pen.limb(color, 0.066, shoulder, elbow, [mix(elbow[0], hand[0], 0.72), mix(elbow[1], hand[1], 0.72)]);
    else {
      pen.limb(skin, 0.052, shoulder, elbow, hand);
      pen.limb(color, 0.07, shoulder, [mix(shoulder[0], elbow[0], 0.5), mix(shoulder[1], elbow[1], 0.5)]);
    }
  };
  arm(arms[0], lerpColor(top, pen.ink, 0.22));
  legs.forEach(([knee, foot], i) => {
    pen.blob(shoe, [[foot[0] - 0.045, foot[1] - 0.03], [foot[0] + 0.02, foot[1] - 0.034], [foot[0] + 0.095, foot[1] + 0.008], [foot[0] + 0.085, foot[1] + 0.03], [foot[0] - 0.045, foot[1] + 0.03]]);
    pen.limb(hem === undefined ? (i ? low : lerpColor(low, pen.ink, 0.22)) : skin, hem === undefined ? 0.09 : 0.055, hip, knee, [foot[0], foot[1] - 0.035]);
  });
  const [dx, dy] = [neck[0] - hip[0], neck[1] - hip[1]];
  const long = Math.hypot(dx, dy) || 1;
  const across = (x: number, y: number, by: number): Dot => [x - (dy / long) * by, y + (dx / long) * by];
  if (hem !== undefined) {
    const sway = (pose.legs[0][1][0] + pose.legs[1][1][0]) / 2;
    const spread = 0.13 + Math.abs(hem - hip[1]) * 0.18;
    pen.blob(low, [across(...hip, 0.08), across(hip[0], hip[1] - 0.06, 0.07), across(hip[0], hip[1] - 0.06, -0.07), across(...hip, -0.08), [sway - spread, hem - 0.01], [sway, hem + 0.022], [sway + spread, hem - 0.01]]);
    for (const k of [-0.45, 0.1, 0.55]) pen.line(lerpColor(low, pen.ink, 0.36), 0.01, [hip[0] + k * 0.06, hip[1] + 0.03], [sway + k * spread, hem - 0.012]);
  }
  pen.limb(skin, 0.05, neck, [neck[0] + 0.012, neck[1] - 0.05]);
  pen.blob(top, [across(hip[0], hip[1] + 0.02, 0.078), across(hip[0], hip[1] + 0.02, -0.078), across(mix(hip[0], neck[0], 0.5), mix(hip[1], neck[1], 0.5), -0.084), across(neck[0], neck[1] + 0.03, -0.086), across(neck[0], neck[1] - 0.005, -0.03), across(neck[0], neck[1] - 0.005, 0.03), across(neck[0], neck[1] + 0.03, 0.086), across(mix(hip[0], neck[0], 0.5), mix(hip[1], neck[1], 0.5), 0.08)]);
  behindArm?.();
  pen.at(neck[0] + 0.022, neck[1] - 0.122, 1, (p) => drawHead(p, cast, hair, mood), tilt);
  arm(arms[1], top);
}

interface Look extends PaletteReading {
  sky: string;
  snow: string;
  shade: string;
  tar: string;
  /** Freshly carved wood, lighter than the tarred boards */
  carved: string;
  glow: string;
  gold: string;
  red: string;
  green: string;
  blue: string;
  /** 0 to 1 */
  winter: number;
}

const castOf = (look: Look, ground: string, rand: Rand): Cast => {
  const [s, h, t, l] = rolls(rand, 4);
  const top = contrastingColor(ground, [pick(look.brights, t), ...look.brights, look.ink], 1.6);
  const skin = contrastingColor(top, [pick(look.skins, s), ...look.skins], 1.35);
  return {
    skin,
    hair: contrastingColor(skin, [pick(look.hairs, h), look.ink, look.pale], 1.6),
    top,
    low: contrastingColor(top, [pick(look.brights, l), look.ink, look.pale], 1.5),
    shoe: look.ink,
  };
};

// ── Carving ─────────────────────────────────────────────────────────────────

/** Two strands that climb from (x, 0) to (x, -long) over and under each other */
function drawInterlace(pen: Pen, x: number, long: number, half: number, width: number, colors: readonly [string, string]) {
  const turns = Math.max(2, Math.round(long / (half * 3.4)));
  const step = long / turns;
  const strand = (side: number, i: number, from: number, to: number): Dot[] =>
    Array.from({ length: 6 }, (_, k) => {
      const t = mix(from, to, k / 5);
      return [x + side * half * Math.sin(t * Math.PI), -(i + t) * step];
    });
  for (let i = 0; i < turns; i++) {
    const over = i % 2 ? 1 : -1;
    const lean = i % 2 ? -1 : 1;
    pen.limb(colors[over > 0 ? 0 : 1], width, ...strand(over * lean, i, 0.06, 0.94));
    pen.limb(colors[over > 0 ? 1 : 0], width, ...strand(-over * lean, i, -0.12, 1.12));
  }
}

/** A carved dragon head that leans out to the right from (0, 0), about one unit long */
function drawDragonHead(pen: Pen, look: Look) {
  const { carved, ink } = look;
  const neck = sweep([[-0.1, 0.14, 0.17], [0.16, -0.06, 0.16], [0.34, -0.34, 0.13], [0.42, -0.62, 0.12]]);
  for (let i = 1; i < 6; i++) {
    const [p, q, tip] = [onBody(neck, i / 6 - 0.07, -0.8), onBody(neck, i / 6 + 0.07, -0.8), onBody(neck, i / 6 + 0.1, -2.1)];
    pen.poly(look.red, [p, tip, q]);
  }
  pen.form(carved, (c) => traceHull(c, neck));
  for (let i = 1; i < 6; i++) pen.line(lerpColor(carved, ink, 0.5), 0.03, onBody(neck, i / 6, 0.85), onBody(neck, i / 6 + 0.05, 0.1), onBody(neck, i / 6, -0.6));
  // Jaws with a curled lip
  pen.blob(look.red, [[0.62, -0.6], [0.86, -0.54], [1.06, -0.62], [1.02, -0.48], [0.84, -0.46], [0.64, -0.52]]);
  pen.blob(carved, [[0.38, -0.48], [0.62, -0.5], [0.84, -0.42], [0.92, -0.32], [0.76, -0.34], [0.52, -0.36], [0.36, -0.4]]);
  pen.blob(carved, [[0.3, -0.62], [0.32, -0.86], [0.52, -0.94], [0.72, -0.84], [0.92, -0.84], [1.0, -1.0], [1.1, -0.94], [1.06, -0.76], [0.92, -0.67], [0.66, -0.62], [0.44, -0.52]]);
  pen.poly(look.pale, [[0.72, -0.63], [0.76, -0.54], [0.8, -0.65]]);
  pen.poly(look.pale, [[0.87, -0.66], [0.9, -0.58], [0.94, -0.69]]);
  pen.blob(look.gold, [[0.36, -0.84], [0.3, -1.02], [0.14, -1.12], [0.1, -1.02], [0.2, -0.9], [0.28, -0.76]]);
  pen.ball(look.pale, 0.56, -0.78, 0.065, 0.06);
  pen.disc(ink, 0.58, -0.78, 0.03);
  pen.line(lerpColor(carved, ink, 0.6), 0.03, [0.46, -0.88], [0.58, -0.88], [0.66, -0.82]);
}

// ── Roofs ───────────────────────────────────────────────────────────────────

/** Six cuts of shingle, hanging from (0, 0), one unit wide and about one unit long */
const SHINGLES: readonly ((c: Ctx) => void)[] = [
  (c) => {
    c.moveTo(-0.5, -0.5);
    c.lineTo(-0.5, 0.4);
    c.bezierCurveTo(-0.5, 1.08, 0.5, 1.08, 0.5, 0.4);
    c.lineTo(0.5, -0.5);
  },
  (c) => {
    for (const p of [[-0.5, -0.5], [-0.5, 0.45], [0, 1.05], [0.5, 0.45], [0.5, -0.5]] as Dot[]) c.lineTo(...p);
    c.closePath();
  },
  (c) => {
    for (const p of [[-0.5, -0.5], [-0.5, 0.62], [-0.24, 0.95], [0.24, 0.95], [0.5, 0.62], [0.5, -0.5]] as Dot[]) c.lineTo(...p);
    c.closePath();
  },
  (c) => {
    c.moveTo(-0.5, -0.5);
    c.lineTo(-0.5, 0.5);
    c.bezierCurveTo(-0.5, 0.86, -0.1, 0.7, 0, 1.12);
    c.bezierCurveTo(0.1, 0.7, 0.5, 0.86, 0.5, 0.5);
    c.lineTo(0.5, -0.5);
  },
  (c) => c.rect(-0.5, -0.5, 1, 1.4),
  (c) => {
    for (const p of [[-0.5, -0.5], [-0.5, 0.9], [-0.18, 0.9], [0, 0.62], [0.18, 0.9], [0.5, 0.9], [0.5, -0.5]] as Dot[]) c.lineTo(...p);
    c.closePath();
  },
];

interface Slope {
  /** Half widths and heights at the eave and at the top */
  eave: number;
  top: number;
  low: number;
  high: number;
}
const traceSlope = ({ eave, top, low, high }: Slope) => (c: Ctx) => {
  const bend = mix(low, high, 0.42);
  c.moveTo(-eave, low);
  c.quadraticCurveTo(mix(-eave, -top, 0.68), bend, -top, high);
  c.lineTo(top, high);
  c.quadraticCurveTo(mix(eave, top, 0.68), bend, eave, low);
  c.quadraticCurveTo(0, low + eave * 0.05, -eave, low);
};
/** Half the width of the roof at height share `t` */
const slopeAt = ({ eave, top }: Slope, t: number) => (1 - t) ** 2 * eave + 2 * t * (1 - t) * mix(eave, top, 0.68) + t * t * top;

function drawSnowOn(pen: Pen, look: Look, slope: Slope, depth: number, roll: number) {
  const { low, high } = slope;
  const reach = (0.16 + depth * 0.5) * (low - high);
  const [t] = [clamp(reach / (low - high), 0, 0.8)];
  const w = slopeAt(slope, 1 - t);
  const waves = Math.max(3, Math.round(w / 0.035));
  pen.form(look.snow, (c) => {
    c.moveTo(-slope.top - 0.006, high - 0.012);
    c.quadraticCurveTo(-mix(slope.top, w, 0.4) - 0.012, high + reach * 0.5, -w - 0.006, high + reach);
    for (let i = 0; i < waves; i++) {
      const [x0, x1] = [mix(-w, w, i / waves), mix(-w, w, (i + 1) / waves)];
      const drip = high + reach * (1 + 0.42 * mod(roll * 7 + i * 0.618, 1));
      c.bezierCurveTo(x0 + 0.004, drip + 0.008, x1 - 0.004, drip + 0.008, x1, high + reach * 0.9);
    }
    c.quadraticCurveTo(mix(slope.top, w, 0.4) + 0.012, high + reach * 0.5, slope.top + 0.006, high - 0.012);
    c.quadraticCurveTo(0, high - 0.02 - depth * 0.012, -slope.top - 0.006, high - 0.012);
  });
  pen.line(look.shade, 0.005, [-w * 0.6, high + reach * 0.72], [-w * 0.2, high + reach * 0.82], [w * 0.1, high + reach * 0.7]);
}

/** Rows of shingles from the eave up. The caller clips them to the roof. */
function drawShingles(pen: Pen, look: Look, slope: Slope, cut: number, size: number, roll: number) {
  const { ctx } = pen;
  const { low, high, eave } = slope;
  ctx.fillStyle = lerpColor(look.tar, look.ink, 0.5);
  ctx.fillRect(-eave, high, eave * 2, low - high + size);
  const rows = Math.max(2, Math.ceil((low - high) / (size * 0.72)));
  const course = (low - high) / rows;
  const rim = Math.max(0.09, 1.1 / (pen.pixel * size));
  for (let row = 0; row < rows; row++) {
    const y = low - (row + 1) * course + course * 0.15;
    const half = slopeAt(slope, clamp((low - y - course) / (low - high))) + size;
    const count = Math.ceil(half / size);
    for (let i = -count; i <= count; i++) {
      const tone = mod(roll * 9 + row * 0.41 + i * 0.618, 1);
      const color = tone < 0.18 ? lerpColor(look.tar, look.carved, 0.55) : lerpColor(look.tar, tone < 0.6 ? look.ink : look.carved, tone < 0.6 ? (tone - 0.18) * 0.6 : (tone - 0.6) * 0.6);
      ctx.save();
      ctx.translate((i + mod(row, 2) / 2) * size, y);
      ctx.scale(size, course * 1.25);
      ctx.beginPath();
      SHINGLES[cut](ctx);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = lerpColor(color, look.ink, 0.66);
      ctx.lineWidth = rim;
      ctx.stroke();
      ctx.restore();
    }
  }
}

function drawRoof(pen: Pen, look: Look, slope: Slope, cut: number, size: number, roll: number) {
  const { low, eave } = slope;
  pen.form(look.tar, traceSlope(slope));
  pen.clip(traceSlope(slope), () => drawShingles(pen, look, slope, cut, size, roll));
  // Carved board along the eave
  pen.limb(look.carved, size * 0.32, [-eave - size * 0.1, low], [0, low + eave * 0.05], [eave + size * 0.1, low]);
}

function drawPortal(pen: Pen, look: Look, half: number, tall: number) {
  const spring = -tall + half;
  const arch = (grow: number) => (c: Ctx) => {
    c.moveTo(-half - grow, 0);
    c.lineTo(-half - grow, spring);
    c.arc(0, spring, half + grow, Math.PI, TAU);
    c.lineTo(half + grow, 0);
    c.closePath();
  };
  pen.form(lerpColor(look.tar, look.ink, 0.35), arch(half * 0.62));
  for (const side of [-1, 1]) pen.at(side * half * 1.32, 0, 1, (p) => drawInterlace(p, 0, tall * 0.86, half * 0.17, half * 0.13, [look.carved, look.gold]));
  for (let i = 0; i <= 8; i++) {
    const a = Math.PI + (i / 8) * Math.PI;
    pen.ball(i % 2 ? look.gold : look.carved, Math.cos(a) * half * 1.3, spring + Math.sin(a) * half * 1.3, half * 0.15);
  }
  pen.form(look.red, arch(0));
  pen.clip(arch(0), () => {
    for (const x of [-0.5, 0, 0.5]) pen.line(pen.dark(look.red), 0.005, [x * half, 0], [x * half, -tall]);
  });
  // Iron work: hinges that end in curls
  for (const side of [-1, 1]) for (const y of [0.26, 0.6]) {
    pen.line(look.ink, half * 0.1, [side * half * 0.94, -tall * y], [side * half * 0.3, -tall * y]);
    pen.line(look.ink, half * 0.08, [side * half * 0.36, -tall * y], [side * half * 0.16, -tall * y - half * 0.16], [side * half * 0.34, -tall * y - half * 0.3]);
    pen.line(look.ink, half * 0.08, [side * half * 0.36, -tall * y], [side * half * 0.16, -tall * y + half * 0.16], [side * half * 0.34, -tall * y + half * 0.3]);
  }
  pen.ball(look.gold, half * 0.12, -tall * 0.43, half * 0.08);
}

/** Triangle front of a roof: shingled, with carved boards, a round window and two heads that look out */
function drawGable(pen: Pen, look: Look, half: number, foot: number, tall: number, cut: number, size: number, roll: number, window: number) {
  const peak = foot - tall;
  const face: Slope = { eave: half, top: 0.002, low: foot, high: peak };
  const triangle = (c: Ctx) => {
    c.moveTo(-half, foot);
    c.lineTo(0, peak);
    c.lineTo(half, foot);
    c.closePath();
  };
  pen.clip(triangle, () => drawShingles(pen, look, face, cut, size, roll));
  if (window > 0) {
    const y = foot - tall * 0.42;
    pen.ball(look.carved, 0, y, window * 1.5);
    for (let i = 0; i < 10; i++) pen.disc(i % 2 ? look.red : look.ink, Math.cos(i * 0.6283) * window * 1.24, y + Math.sin(i * 0.6283) * window * 1.24, window * 0.14);
    pen.ball(look.glow, 0, y, window);
    for (let i = 0; i < 3; i++) pen.line(look.ink, window * 0.16, [Math.cos(i * 1.047) * window, y + Math.sin(i * 1.047) * window], [-Math.cos(i * 1.047) * window, y - Math.sin(i * 1.047) * window]);
  }
  const long = Math.hypot(half, tall);
  const [nx, ny] = [tall / long, half / long];
  const board = clamp(half * 0.12, 0.013, 0.03);
  for (const side of [-1, 1]) {
    const at = (t: number, out: number): Dot => [side * (half * (1.12 - 1.12 * t) + nx * out), foot + tall * 0.12 - tall * 1.12 * t - ny * out];
    pen.poly(look.carved, [at(0, 0), at(1, 0), at(1, board), at(0, board)]);
    const beads = Math.max(4, Math.round(long / (board * 1.7)));
    for (let i = 1; i < beads; i++) pen.disc(i % 2 ? look.red : look.ink, ...at(i / beads, board * 0.5), board * 0.22);
    // Snow lies on the upper side of the boards.
    const deep = 0.008 + look.winter * 0.026 * (0.5 + half);
    pen.blob(look.snow, [at(0.1, board * 0.8), at(0.12, board + deep * 0.8), at(0.4, board + deep), at(0.7, board + deep * 0.9), at(0.94, board + deep * 0.7), at(0.96, board * 0.8), at(0.5, board * 0.9)]);
  }
  for (const side of [-1, 1]) pen.at(side * half * 0.05, peak + 0.004, 0.022 + half * 0.36, (p) => drawDragonHead(p, look), side * (0.28 + roll * 0.14), side < 0, 0.03);
}

/** The hall: one unit high to the tip of the spire, door on y = 0. Skirts and gables take turns, a spire ends them. */
function drawHall(pen: Pen, look: Look, tiers: number, rand: Rand) {
  const [cutRoll, tone, vane] = rolls(rand, 3);
  const cutOf = (k: number) => mod(k + Math.floor(cutRoll * 6), 6);
  const toneOf = (k: number) => mod(tone + k * 0.37, 1);
  const shrink = (0.066 / 0.33) ** (2 / (tiers - 1));
  type Tier = { kind: 'skirt' | 'spire'; slope: Slope; half: number; foot: number } | { kind: 'gable'; half: number; foot: number; tall: number };
  const parts: Tier[] = [{ kind: 'skirt', slope: { eave: 0.455, top: 0.33, low: -0.135, high: -0.225 }, half: 0.385, foot: 0 }];
  let [y, w] = [-0.225, 0.33];
  for (let k = 1; k < tiers - 1; k++) {
    if (k % 2) {
      parts.push({ kind: 'gable', half: w * 0.88, foot: y - w * 0.09, tall: w * 1.08 });
      continue;
    }
    const wall = y;
    const low = y - w * 0.74;
    w *= shrink;
    y = low - w * 0.42;
    parts.push({ kind: 'skirt', slope: { eave: w * 1.42, top: w, low, high: y }, half: w * 1.12, foot: wall });
  }
  const last = tiers % 2 ? y - w * 0.74 : y - w * 0.3;
  const top = tiers % 2 ? w * shrink : w * 0.9;
  parts.push({ kind: 'spire', slope: { eave: top * 1.3, top: 0.003, low: last, high: last - top * 2.7 - 0.06 }, half: top * 0.86, foot: y });
  const tip = last - top * 2.7 - 0.06;

  pen.at(0, 0, 1 / (0.14 - tip), (p) => {
    // Upper tiers first, so that every roof throws its shadow on the wall below
    for (let k = tiers - 1; k >= 0; k--) {
      const part = parts[k];
      if (part.kind === 'gable') {
        const size = clamp(0.016 + part.half * 0.075, 0.02, 0.042);
        drawGable(p, look, part.half, part.foot, part.tall, cutOf(k), size, toneOf(k), part.half * 0.2);
        continue;
      }
      const { slope, half, foot } = part;
      const size = clamp(0.016 + slope.eave * 0.06, 0.018, 0.042);
      p.box(lerpColor(look.tar, look.ink, 0.36), -half, slope.low - 0.01, half * 2, foot - slope.low + 0.014, 0);
      if (k === 0) drawGallery(p, look, half, -slope.low);
      else {
        const count = Math.max(1, Math.round(half / 0.028));
        for (let i = -count; i < count; i++) p.box(mod(i, 3) === 1 ? look.ink : look.glow, ((i + 0.5) / count) * half - 0.007, slope.low + 0.03, 0.014, 0.034, [0.007, 0.007, 0, 0], 0.0025);
      }
      p.poly(withAlpha(look.ink, 0.5), [[-half, slope.low], [half, slope.low], [half, slope.low + 0.024], [-half, slope.low + 0.024]], 0);
      drawRoof(p, look, slope, cutOf(k), size, toneOf(k));
      drawSnowOn(p, look, slope, look.winter * (k ? 0.8 : 0.62), toneOf(k + 3));
    }
    p.limb(look.carved, 0.007, [0, tip + 0.01], [0, tip - 0.075]);
    p.ball(look.gold, 0, tip - 0.012, 0.011);
    p.at(0, tip - 0.066, 0.07, (q) => drawVane(q, look, vane));
    // Porch
    p.box(lerpColor(look.tar, look.ink, 0.2), -0.108, -0.2, 0.216, 0.2, 0);
    drawGable(p, look, 0.125, -0.185, 0.13, cutOf(3), 0.024, toneOf(5), 0);
    p.at(0, 0, 1, (q) => drawPortal(q, look, 0.06, 0.19));
    for (let i = -14; i < 14; i++) if (Math.abs(i + 0.5) > 2) p.ball(lerpColor(look.shade, look.ink, 0.3 + 0.18 * mod(i * 0.618, 1)), (i + 0.5) * 0.029, 0.007, 0.0155, 0.01);
    p.box(lerpColor(look.shade, look.ink, 0.25), -0.085, -0.002, 0.17, 0.016, 0.003);
  });
}

/** Weather vane: a bird, a ship or a fish */
function drawVane(pen: Pen, look: Look, kind: number) {
  if (kind < 0.34) pen.blob(look.gold, [[-0.6, 0.1], [-0.7, -0.34], [-0.2, -0.12], [0.2, -0.4], [0.56, -0.38], [0.86, -0.24], [0.5, -0.12], [0.26, 0.2], [-0.24, 0.26]], 0.05);
  else if (kind < 0.67) {
    pen.poly(look.gold, [[-0.06, -0.1], [-0.02, -0.72], [0.52, -0.14]], 0.05);
    pen.blob(look.gold, [[-0.8, -0.32], [-0.5, 0.02], [0.4, 0.04], [0.82, -0.34], [0.56, 0.3], [-0.5, 0.3]], 0.05);
  } else pen.blob(look.gold, [[-0.8, -0.3], [-0.4, -0.04], [0.1, -0.28], [0.62, 0], [0.1, 0.28], [-0.4, 0.04], [-0.8, 0.3], [-0.66, 0]], 0.05);
}

/** Open gallery behind carved posts */
function drawGallery(pen: Pen, look: Look, half: number, wall: number) {
  const bays = 4;
  for (const side of [-1, 1]) for (let i = 0; i < bays; i++) {
    const [x0, x1] = [side * mix(0.1, half, i / bays), side * mix(0.1, half, (i + 1) / bays)];
    const mid = (x0 + x1) / 2;
    const r = Math.abs(x1 - x0) * 0.36;
    pen.form(i === 1 || i === 2 ? look.glow : lerpColor(look.ink, look.glow, 0.25), (c) => {
      c.moveTo(mid - r, -wall * 0.36);
      c.lineTo(mid - r, -wall * 0.6);
      c.arc(mid, -wall * 0.6, r, Math.PI, TAU);
      c.lineTo(mid + r, -wall * 0.36);
      c.closePath();
    });
    pen.poly(look.carved, [[mid - r, -wall * 0.1], [mid, -wall * 0.3], [mid + r, -wall * 0.1]], 0.003);
    pen.limb(look.carved, 0.012, [x1 * 0.99, 0], [x1 * 0.99, -wall * 0.92]);
    pen.ball(look.gold, x1 * 0.99, -wall * 0.56, 0.011, 0.009);
  }
}

/** A storehouse on stilts with a turf roof under the snow, about 0.42 high */
function drawStore(pen: Pen, look: Look, roll: number) {
  for (const x of [-0.13, 0, 0.13]) {
    pen.poly(lerpColor(look.shade, look.ink, 0.45), [[x - 0.018, 0.004], [x - 0.012, -0.05], [x + 0.012, -0.05], [x + 0.018, 0.004]]);
    pen.box(lerpColor(look.shade, look.ink, 0.3), x - 0.03, -0.062, 0.06, 0.014, 0.004);
  }
  for (let i = 0; i < 4; i++) pen.box(lerpColor(look.tar, i % 2 ? look.carved : look.ink, 0.16), -0.16, -0.095 - i * 0.031, 0.32, 0.031, 0.012);
  pen.box(roll < 0.5 ? look.red : look.blue, -0.05, -0.168, 0.066, 0.106, 0.003);
  pen.line(look.gold, 0.007, [0.002, -0.12], [0.002, -0.112]);
  pen.box(look.carved, -0.19, -0.216, 0.38, 0.03, 0.006);
  for (let i = 0; i < 4; i++) pen.box(lerpColor(look.tar, i % 2 ? look.ink : look.carved, 0.16), -0.18 + i * 0.012, -0.246 - i * 0.03, 0.36 - i * 0.024, 0.03, 0.01);
  for (const x of [-0.09, 0.05]) pen.box(look.glow, x, -0.296, 0.044, 0.048, 0.003);
  pen.poly(lerpColor(look.tar, look.ink, 0.16), [[-0.15, -0.36], [0, -0.45], [0.15, -0.36]]);
  pen.poly(look.carved, [[-0.24, -0.325], [0, -0.45], [0.24, -0.325], [0.24, -0.35], [0, -0.478], [-0.24, -0.35]]);
  const deep = 0.02 + look.winter * 0.034;
  pen.blob(look.snow, [[-0.25, -0.35], [-0.13, -0.415 - deep], [-0.02, -0.474 - deep], [0.02, -0.474 - deep], [0.13, -0.415 - deep], [0.25, -0.35], [0.12, -0.41], [0, -0.474], [-0.12, -0.41]]);
  for (const side of [-1, 1]) pen.at(side * 0.23, -0.35, 0.08, (p) => drawDragonHead(p, look), side * 0.35, side < 0, 0.036);
}

/** A spruce under snow, one unit high */
function drawSpruce(pen: Pen, look: Look, color: string, roll: number) {
  pen.box(lerpColor(look.tar, look.ink, 0.4), -0.035, -0.14, 0.07, 0.15, 0);
  const layers = 5;
  for (let k = 0; k < layers; k++) {
    const [y, w, h] = [-0.1 - k * 0.165, 0.27 * (1 - k * 0.16), 0.29];
    pen.form(lerpColor(color, look.ink, 0.16 - k * 0.03), (c) => {
      c.moveTo(0, y - h);
      c.quadraticCurveTo(w * 0.34, y - h * 0.4, w, y);
      for (let i = 0; i < 6; i++) c.quadraticCurveTo(w * (0.84 - i * 0.333), y + (i % 2 ? 0.045 : 0.02), w * (0.667 - i * 0.333), y - 0.012);
      c.quadraticCurveTo(-w * 0.34, y - h * 0.4, 0, y - h);
    });
    const s = 0.35 + look.winter * 0.5;
    pen.blob(look.snow, [[0, y - h - 0.006], [w * 0.36 * s + 0.02, y - h * 0.5], [w * 0.74 * s + 0.03, y - h * 0.18], [w * 0.36 * s, y - h * 0.26], [w * 0.1, y - h * 0.16 * (0.6 + roll)], [-w * 0.16, y - h * 0.34], [-w * 0.44 * s, y - h * 0.24], [-w * 0.2 - 0.01, y - h * 0.54]], 0.006);
  }
}

// ── Winter life. One unit is a grown person. ────────────────────────────────

function drawHat(pen: Pen, look: Look, x: number, y: number, color: string) {
  pen.blob(color, [[x - 0.1, y], [x - 0.09, y - 0.09], [x, y - 0.14], [x + 0.09, y - 0.09], [x + 0.1, y]]);
  pen.box(look.pale, x - 0.105, y - 0.03, 0.21, 0.04, 0.02);
  pen.ball(look.pale, x, y - 0.15, 0.035);
}
function drawLantern(pen: Pen, look: Look, x: number, y: number) {
  for (const [r, alpha] of [[0.42, 0.12], [0.26, 0.2]]) pen.disc(withAlpha(look.glow, alpha), x, y + 0.07, r);
  pen.line(look.ink, 0.014, [x - 0.03, y + 0.02], [x, y - 0.02], [x + 0.03, y + 0.02]);
  pen.box(look.glow, x - 0.045, y + 0.02, 0.09, 0.1, 0.01);
  pen.box(look.ink, x - 0.052, y + 0.012, 0.104, 0.022, 0.008);
  pen.box(look.ink, x - 0.052, y + 0.11, 0.104, 0.022, 0.008);
  pen.line(look.ink, 0.012, [x, y + 0.03], [x, y + 0.11]);
}
function drawSledge(pen: Pen, look: Look, x: number, long: number, color: string) {
  pen.line(pen.dark(color), 0.056, [x - long, -0.02], [x + long * 0.8, -0.02], [x + long * 1.1, -0.1], [x + long * 0.96, -0.17]);
  pen.line(color, 0.03, [x - long, -0.02], [x + long * 0.8, -0.02], [x + long * 1.1, -0.1], [x + long * 0.96, -0.17]);
  for (const t of [-0.6, 0.3]) pen.limb(look.tar, 0.026, [x + long * t, -0.03], [x + long * t, -0.12]);
  pen.box(look.carved, x - long * 0.95, -0.16, long * 1.75, 0.045, 0.01);
}

type Walker = (pen: Pen, look: Look, cast: Cast, roll: number) => void;
const WALKERS: readonly Walker[] = [
  // With a lantern
  (pen, look, cast, roll) => {
    drawPerson(pen, cast, { ...WALK, arms: [[[0.13, -0.62], [0.27, -0.6]], WALK.arms[1]] }, { hem: roll < 0.5 ? -0.12 : undefined, hair: roll });
    pen.limb(contrastingColor(cast.top, [look.red, look.gold, look.pale], 1.4), 0.05, [-0.06, -0.73], [0.03, -0.71], [0.09, -0.74]);
    drawHat(pen, look, 0.035, -0.93, cast.low);
    drawLantern(pen, look, 0.28, -0.58);
  },
  // Pulls firewood home
  (pen, look, cast, roll) => {
    drawSledge(pen, look, -0.62, 0.34, look.red);
    for (const [x, y] of [[-0.86, -0.22], [-0.74, -0.22], [-0.62, -0.22], [-0.5, -0.22], [-0.8, -0.32], [-0.68, -0.32], [-0.56, -0.32], [-0.74, -0.42], [-0.62, -0.42]]) {
      pen.ball(look.tar, x, y, 0.06);
      pen.ball(look.carved, x, y, 0.042, 0.042, 0, 0.006);
      pen.disc(look.tar, x, y, 0.014);
    }
    pen.line(look.tar, 0.018, [-0.26, -0.14], [-0.1, -0.36], [0.0, -0.44]);
    drawPerson(pen, cast, WALK, { hair: roll * 0.5, tilt: 0.08 });
    drawHat(pen, look, 0.035, -0.93, look.blue);
  },
  // Downhill at last
  (pen, look, cast, roll) => {
    drawSledge(pen, look, 0, 0.36, look.gold);
    pen.at(-0.06, -0.13, 0.78, (p) => {
      drawPerson(p, cast, { ...SIT, hip: [0, -0.1], neck: [-0.06, -0.41], legs: [[[0.18, -0.2], [0.36, -0.06]], [[0.16, -0.18], [0.34, -0.03]]], arms: [[[0.1, -0.42], [0.2, -0.58]], [[-0.18, -0.46], [-0.24, -0.64]]] }, { hair: roll, tilt: -0.1 });
      p.blob(look.red, [[-0.1, -0.41], [-0.03, -0.35], [-0.2, -0.4], [-0.46, -0.52], [-0.44, -0.42], [-0.26, -0.34], [-0.06, -0.31]]);
      drawHat(p, look, -0.045, -0.6, cast.low);
    });
  },
  // Reindeer
  (pen, look) => {
    const fur = lerpColor(look.carved, look.ink, 0.1);
    const dark = lerpColor(fur, look.ink, 0.35);
    for (const [x, by] of [[-0.24, 0.03], [0.2, -0.03]]) pen.limb(dark, 0.045, [x, -0.4], [x + by, -0.2], [x, -0.01]);
    pen.blob(fur, [[-0.36, -0.42], [-0.32, -0.62], [-0.02, -0.63], [0.22, -0.66], [0.34, -0.5], [0.22, -0.38], [-0.1, -0.36]]);
    pen.blob(look.pale, [[0.16, -0.66], [0.32, -0.76], [0.38, -0.62], [0.3, -0.42], [0.18, -0.46]], 0.006);
    for (const [x, by] of [[-0.32, -0.04], [0.26, 0.04]]) pen.limb(fur, 0.05, [x, -0.42], [x + by, -0.2], [x, -0.01]);
    for (const side of [0, 1]) {
      const base: Dot = [0.31 + side * 0.06, -0.92];
      pen.limb(look.carved, 0.028, base, [base[0] - 0.13, -1.02 - side * 0.04], [base[0] - 0.12 + side * 0.08, -1.24]);
      pen.limb(look.carved, 0.022, [base[0] - 0.11, -1.06], [base[0] - 0.24, -1.14]);
      pen.limb(look.carved, 0.022, [base[0] - 0.02, -0.95], [base[0] + 0.09, -1.08]);
    }
    pen.blob(fur, [[0.24, -0.72], [0.28, -0.92], [0.4, -0.94], [0.58, -0.8], [0.56, -0.72], [0.38, -0.68]]);
    pen.poly(fur, [[0.29, -0.88], [0.17, -0.95], [0.24, -0.84]]);
    pen.disc(look.ink, 0.42, -0.85, 0.018);
    pen.disc(look.red, 0.58, -0.76, 0.03);
    pen.limb(look.red, 0.04, [0.2, -0.66], [0.3, -0.62], [0.38, -0.66]);
    pen.ball(look.gold, 0.31, -0.57, 0.035);
  },
  // On skis
  (pen, look, cast, roll) => {
    pen.limb(look.red, 0.024, [-0.44, 0.0], [0.1, 0.01], [0.5, 0.0], [0.6, -0.06]);
    drawPerson(pen, cast, { hip: [-0.04, -0.4], neck: [0.1, -0.68], legs: [[[0.14, -0.26], [0.12, -0.04]], [[0.02, -0.22], [-0.12, -0.05]]], arms: [[[0.24, -0.5], [0.36, -0.56]], [[0.02, -0.46], [-0.08, -0.4]]] }, { hair: roll });
    pen.limb(look.tar, 0.014, [0.36, -0.6], [0.24, 0]);
    pen.limb(look.tar, 0.014, [-0.07, -0.42], [-0.34, 0]);
    drawHat(pen, look, 0.115, -0.86, look.gold);
  },
  // Someone they made themselves
  (pen, look) => {
    pen.ball(look.snow, 0, -0.18, 0.24, 0.21);
    pen.ball(look.snow, 0, -0.5, 0.18, 0.16);
    pen.ball(look.snow, 0, -0.75, 0.125, 0.12);
    pen.limb(look.tar, 0.022, [0.15, -0.54], [0.34, -0.66], [0.42, -0.62]);
    pen.limb(look.tar, 0.022, [-0.15, -0.54], [-0.32, -0.7]);
    for (const x of [-0.03, 0.06]) pen.disc(look.ink, x, -0.78, 0.016);
    pen.poly(look.red, [[0.02, -0.75], [0.17, -0.72], [0.02, -0.71]]);
    for (const y of [-0.56, -0.47]) pen.disc(look.ink, 0.02, y, 0.016);
    pen.limb(look.blue, 0.05, [-0.1, -0.64], [0.02, -0.61], [0.12, -0.65]);
    pen.poly(look.tar, [[-0.12, -0.85], [0.12, -0.85], [0.08, -1.02], [-0.08, -1.02]]);
  },
];

type Piece = 'hall' | 'store' | 'trees' | 'folk';
const SPACE: Record<Piece, number> = { hall: 0.86, store: 0.4, trees: 0.3, folk: 0.26 };
const WALKS: readonly (readonly Piece[])[] = [
  ['hall', 'folk', 'store', 'trees'],
  ['hall', 'trees', 'folk', 'store'],
  ['hall', 'store', 'folk', 'trees'],
];
const WALK_LENGTH = Object.values(SPACE).reduce((sum, w) => sum + w, 0);

// scheme-mode: semantic — sky from the blue and the dark colour, snow from the lightest, tarred wood, strong colours for light, doors and clothes
export const staveChurchRoofs: PatternGenerator = {
  name: 'stave-church-roofs',
  displayName: 'Dragon Gable Halls',
  description:
    'Old Nordic wooden halls with roofs over roofs in tarred shingles of many cuts, carved dragon heads on the gables, a door between twined snakes, snow, spruces, sledges, reindeer, lanterns and northern lights. Stave church, Viking, winter village.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hallSize = getParam(options, paramDefs, 'hallSize');
    const tiers = Math.round(getParam(options, paramDefs, 'tiers'));
    const winter = getParam(options, paramDefs, 'winter');
    // Halls shrink more slowly than the slider grows, so shingles and heads stay readable.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.7;
    const place = forkPlaces(rand);
    const { width, height } = enterVisibleFrame(ctx, options);
    const unit = Math.max(Math.min(width, height) / granularity, 84);

    const palette = readPalette(bg, fgColors);
    const { pale, ink, night, single, paint } = palette;
    const [red, gold, green, blue] = [paint(5, 0.4), paint(44, 0), paint(125, 0.6), paint(212, 0.8)];
    const sky = single ? lerpColor(ink, pale, night ? 0.02 : 0.1) : lerpColor(ink, blue, night ? 0.3 : 0.62);
    const snow = lerpColor(pale, single ? ink : blue, 0.06);
    const tar = single ? lerpColor(ink, pale, 0.42) : lerpColor(lerpColor(red, gold, 0.45), ink, 0.5);
    const look: Look = {
      ...palette,
      sky,
      snow,
      shade: lerpColor(pale, single ? ink : lerpColor(blue, ink, 0.2), 0.3),
      tar,
      carved: single ? lerpColor(ink, pale, 0.7) : lerpColor(lerpColor(gold, red, 0.25), pale, 0.22),
      glow: single ? lerpColor(ink, pale, 0.9) : lerpColor(gold, pale, 0.16),
      gold,
      red,
      green,
      blue,
      winter,
    };
    const [mirror, slide, moonRoll] = rolls(place(0), 3);

    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(mirror < 0.5 ? unit : -unit, unit);
    const pen = new Pen(ctx, ink, unit, 0.0034);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const PITCH = 0.98;
    const FLOOR = -halfY + 0.9;
    const lastRow = Math.ceil((halfY + 1 - FLOOR) / PITCH);

    // Stars, moon and northern lights
    const horizon = FLOOR - 0.24;
    for (let i = Math.floor(-halfX / 0.11) - 1; i * 0.11 < halfX + 0.11; i++) for (let k = 0; -halfY + k * 0.11 < horizon; k++) {
      const [u, v, size, keep] = rolls(place(1, i, k), 4);
      if (keep < 0.6) pen.disc(lerpColor(sky, pale, 0.5 + size * 0.5), (i + u) * 0.11, -halfY + (k + v) * 0.11, 0.0016 + size * 0.0026);
    }
    const ribbons = single ? [pale, lerpColor(ink, pale, 0.6)] : [green, nearestHue(palette.brights, 175), nearestHue(palette.brights, 300)];
    for (let k = 0; k < 4; k++) {
      const [phase, sway, tone, lift] = rolls(place(2, k), 4);
      const color = lerpColor(ribbons[(k + Math.floor(tone * 2)) % ribbons.length], pale, night ? 0.05 : 0.25);
      const path = (x: number) => -halfY + 0.2 + k * 0.1 + lift * 0.08 + 0.07 * Math.sin(x * 2.1 + phase * TAU) + 0.03 * Math.sin(x * 5.7 + sway * TAU);
      // Whole pixels, so that no seams show between the rays
      const step = Math.max(2, Math.round(0.005 * unit)) / unit;
      for (let x = -halfX; x < halfX; x += step) {
        const y = path(x);
        const fold = 0.5 + 0.5 * Math.sin(x * 9 + phase * 9 + 2.4 * Math.sin(x * 3.1 + sway * 8));
        const tall = 0.14 + 0.16 * fold;
        const ray = ctx.createLinearGradient(0, y - tall, 0, y + 0.012);
        ray.addColorStop(0, withAlpha(color, 0));
        ray.addColorStop(0.8, withAlpha(color, 0.14 + fold * 0.34));
        ray.addColorStop(1, withAlpha(color, 0));
        ctx.fillStyle = ray;
        ctx.fillRect(x, y - tall, step, tall + 0.012);
      }
    }
    const [moonX, moonY] = [(moonRoll - 0.5) * halfX * 1.6, -halfY + 0.13];
    for (const [r, alpha] of [[0.14, 0.1], [0.1, 0.16]]) pen.disc(withAlpha(pale, alpha), moonX, moonY, r);
    pen.form(lerpColor(look.glow, pale, 0.5), (c) => {
      c.arc(moonX, moonY, 0.058, 0.5, 5);
      c.bezierCurveTo(moonX - 0.03, moonY - 0.03, moonX - 0.012, moonY + 0.04, moonX + 0.051, moonY + 0.028);
    }, 0);

    const land = (crest: (x: number) => number, color: string, down: number, edge = 0) => {
      const trace = (c: Ctx) => {
        c.moveTo(-halfX - 0.05, down);
        for (let x = -halfX - 0.05; x < halfX + 0.08; x += 0.03) c.lineTo(x, crest(x));
        c.lineTo(halfX + 0.08, down);
        c.closePath();
      };
      pen.form(color, trace, edge);
    };
    // Mountains with white tops
    const peak = lerpColor(sky, pale, 0.24);
    for (let i = Math.floor(-halfX / 0.42) - 1; i * 0.42 < halfX + 0.42; i++) {
      const [u, h, lean] = rolls(place(3, i), 3);
      const [x, y, w] = [(i + u) * 0.42, horizon + 0.1, 0.34];
      const top: Dot = [x + (lean - 0.5) * 0.1, y - 0.26 - h * 0.14];
      pen.poly(peak, [[x - w, y], top, [x + w, y]], 0);
      const at = (side: number, t: number): Dot => [mix(top[0], x + side * w, t), mix(top[1], y, t)];
      pen.poly(lerpColor(peak, pale, 0.5), [top, at(1, 0.42), at(0.5, 0.3), at(0.24, 0.46), at(-0.1, 0.3), at(-0.42, 0.44), at(-1, 0.34)], 0);
    }

    for (let row = 0; row <= lastRow; row++) {
      const floor = FLOOR + row * PITCH;
      // Nobody wants a picture that ends in the tips of spires.
      if (row > 0 && floor - 0.86 * hallSize > halfY - 0.2) break;
      const [walkSlide, walkRoll, wave] = rolls(place(4, row), 3);
      const crest = (x: number) => floor - 0.03 - 0.016 * Math.sin(x * 2.6 + wave * TAU) - 0.008 * Math.sin(x * 6.1 + wave * 11);
      const back = (x: number) => floor - 0.2 - 0.045 * Math.sin(x * 1.9 + wave * 8) - 0.016 * Math.sin(x * 4.7 + wave * 5);
      const far = lerpColor(snow, single ? sky : lerpColor(sky, blue, 0.6), row === 0 ? 0.36 : 0.26);
      if (row > 0) land((x) => back(x) - PITCH * 0.55, lerpColor(snow, sky, 0.34), floor);
      land(back, far, floor + 0.05, 0.002);
      // Far spruces in ranks
      const spruce = single ? lerpColor(ink, pale, 0.2) : lerpColor(lerpColor(green, ink, 0.42), sky, 0.18);
      for (const [layer, size, lift] of row > 0 ? ([[0, 0.17, 0.5], [1, 0.22, 0.24], [2, 0.26, 0]] as const) : ([[2, 0.23, 0]] as const)) {
        const gap = size * 0.52;
        for (let i = Math.floor(-halfX / gap) - 1; i * gap < halfX + gap; i++) {
          const [u, s, keep, tone] = rolls(place(5, row, layer, i), 4);
          if (keep > 0.7) continue;
          const x = (i + u) * gap;
          pen.at(x, back(x) + 0.03 - lift * 0.86 * (0.9 + s * 0.2), size * (0.7 + s * 0.5), (p) => drawSpruce(p, look, lerpColor(spruce, sky, 0.24 - layer * 0.08), tone), 0, false, 0.008);
        }
      }
      land(crest, snow, floor + PITCH * 0.5, 0.0025);

      const walk = pick(WALKS, walkRoll);
      // The first hall always stands well inside the picture.
      const from = row ? walkSlide * WALK_LENGTH : (slide - 0.5) * Math.min(0.9, halfX * 1.1) - SPACE.hall / 2;
      const starts: number[] = [];
      walk.reduce((x, piece) => (starts.push(x), x + SPACE[piece]), 0);
      const front: (() => void)[] = [];
      for (let lap = Math.floor((-halfX - from) / WALK_LENGTH) - 1; lap * WALK_LENGTH + from < halfX + 0.6; lap++) {
        walk.forEach((piece, i) => {
          const x = lap * WALK_LENGTH + from + starts[i] + SPACE[piece] / 2;
          if (Math.abs(x) > halfX + 0.6) return;
          const own = place(6, row, lap, i);
          const [a, b, c] = rolls(own, 3);
          const y = floor + 0.004;
          // Blue shade on the snow
          const shadow = (w: number) => pen.blob(withAlpha(look.shade, 0.8), [[x - w, y], [x - w * 0.4, y - 0.012], [x + w * 0.6, y - 0.01], [x + w * 1.35, y + 0.012], [x + w * 0.5, y + 0.034], [x - w * 0.7, y + 0.026]], 0);
          if (piece === 'hall') {
            shadow(0.42);
            pen.at(x, y, 0.86 * hallSize, (p) => drawHall(p, look, tiers, own), 0, false, 0.0036);
          } else if (piece === 'store') {
            shadow(0.17);
            pen.at(x, y + 0.004, 0.94 * hallSize, (p) => drawStore(p, look, a), 0, b < 0.5, 0.004);
          } else {
            const count = piece === 'trees' ? 3 : 2;
            for (let k = 0; k < count; k++) {
              const s = [0.44, 0.3, 0.36][k] * (0.85 + mod(a * 3 + k * 0.4, 1) * 0.3);
              const dx = piece === 'trees' ? [-0.08, 0.1, 0.02][k] : [-0.13, 0.13][k];
              pen.at(x + dx, y + k * 0.008 - (piece === 'folk' ? 0.02 : 0), s * (piece === 'folk' ? 0.8 : 1), (p) => drawSpruce(p, look, single ? lerpColor(ink, pale, 0.26) : lerpColor(green, ink, 0.3), mod(b + k * 0.3, 1)), 0, false, 0.008);
            }
          }
          // Folk in front of everything
          for (let k = 0; k < (piece === 'hall' ? 2 : 1); k++) {
            const who = Math.floor(mod(c * 6 + k * 3 + i + lap, 6));
            const cast = castOf(look, snow, own);
            const [u, v, face] = rolls(own, 3);
            const fx = x + (piece === 'hall' ? (k ? 0.24 : -0.24) : 0) + (u - 0.5) * 0.12;
            const fy = floor + 0.035 + v * 0.03;
            front.push(() => {
              pen.disc(withAlpha(look.shade, 0.8), fx, fy, 0.05, 0.007);
              pen.at(fx, fy, 0.17, (p) => WALKERS[who](p, look, cast, face), 0, face < 0.5, 0.015);
            });
          }
        });
      }
      front.forEach((draw) => draw());
      // Tracks and drifts
      for (let i = Math.floor(-halfX / 0.3) - 1; i * 0.3 < halfX + 0.3; i++) {
        const [u, v, keep] = rolls(place(7, row, i), 3);
        if (keep < 0.7) pen.line(look.shade, 0.004, [(i + u) * 0.3, floor + 0.06 + v * 0.05], [(i + u) * 0.3 + 0.07, floor + 0.054 + v * 0.05], [(i + u) * 0.3 + 0.16, floor + 0.062 + v * 0.05]);
      }
    }

    // Falling snow
    const flake = Math.max(0.0032, 0.9 / unit);
    for (let i = Math.floor(-halfX / 0.09) - 1; i * 0.09 < halfX + 0.09; i++) for (let k = Math.floor(-halfY / 0.09) - 1; k * 0.09 < halfY + 0.09; k++) {
      const [u, v, size, keep] = rolls(place(8, i, k), 4);
      if (keep < winter * 0.62) pen.disc(pale, (i + u) * 0.09, (k + v) * 0.09, flake * (0.7 + size * 0.9));
    }
    ctx.restore();
  },
};
