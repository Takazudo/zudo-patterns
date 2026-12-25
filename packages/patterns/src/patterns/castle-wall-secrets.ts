import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stoneSize', label: 'Stone Size', min: 0.8, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'openings', label: 'Openings', min: 0.45, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'secrets', label: 'Secrets', min: 0.5, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.7 }),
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
  stone: string;
  mortar: string;
  gold: string;
  red: string;
  green: string;
  blue: string;
  timber: string;
  metal: string;
  flame: string;
}
/** A room: floor on y = 0, about one unit high, from -0.7 to 0.7 across. */
interface Room {
  pen: Pen;
  look: Look;
  wall: string;
  /** Two strong colours that stand out from the wall */
  a: string;
  b: string;
  rand: Rand;
}

const castOf = ({ look, wall }: Room, rand: Rand): Cast => {
  const [s, h, t, l] = rolls(rand, 4);
  const skin = contrastingColor(wall, [pick(look.skins, s), ...look.skins], 1.3);
  const top = contrastingColor(wall, [pick(look.brights, t), ...look.brights, look.pale], 1.5);
  return {
    skin: contrastingColor(top, [skin, ...look.skins], 1.35),
    hair: contrastingColor(skin, [pick(look.hairs, h), look.ink, look.pale], 1.6),
    top,
    low: contrastingColor(top, [pick(look.brights, l), look.pale, look.ink], 1.5),
    shoe: look.ink,
  };
};

function drawFlame(pen: Pen, look: Look, x: number, y: number, size: number) {
  pen.blob(look.flame, [[x - size * 0.3, y], [x - size * 0.34, y - size * 0.4], [x + size * 0.05, y - size], [x + size * 0.34, y - size * 0.36], [x + size * 0.28, y]], size * 0.05);
  pen.blob(look.pale, [[x - size * 0.13, y - size * 0.05], [x - size * 0.13, y - size * 0.3], [x + size * 0.02, y - size * 0.58], [x + size * 0.15, y - size * 0.28], [x + size * 0.12, y - size * 0.05]], 0);
}

function drawCandle(pen: Pen, look: Look, x: number, y: number, h = 0.1) {
  pen.disc(withAlpha(look.flame, 0.28), x, y - h - 0.04, 0.13);
  pen.box(look.pale, x - 0.018, y - h, 0.036, h, 0.006);
  drawFlame(pen, look, x, y - h, 0.075);
}

function drawMouse(pen: Pen, look: Look, color: string, crown = false) {
  // About one unit long, facing right
  pen.line(lerpColor(color, look.red, 0.3), 0.05, [-0.4, -0.1], [-0.62, -0.06], [-0.72, -0.26], [-0.88, -0.24]);
  pen.blob(color, [[-0.45, -0.02], [-0.44, -0.32], [-0.1, -0.5], [0.22, -0.4], [0.3, -0.02]], 0.035);
  pen.ball(color, 0.02, -0.6, 0.13, 0.13, 0, 0.035);
  pen.disc(lerpColor(color, look.red, 0.4), 0.02, -0.6, 0.08);
  pen.blob(color, [[0.02, -0.28], [0.06, -0.54], [0.3, -0.58], [0.6, -0.36], [0.36, -0.22]], 0.035);
  pen.ball(color, 0.24, -0.62, 0.13, 0.13, 0, 0.035);
  pen.disc(look.ink, 0.36, -0.42, 0.04);
  pen.disc(look.ink, 0.6, -0.37, 0.045);
  if (crown) pen.poly(look.gold, [[0.02, -0.66], [0.0, -0.9], [0.1, -0.78], [0.16, -0.94], [0.24, -0.78], [0.34, -0.88], [0.31, -0.64]], 0.03);
}

function drawCat(pen: Pen, look: Look, color: string) {
  pen.limb(color, 0.1, [-0.3, -0.1], [-0.62, -0.16], [-0.56, -0.5], [-0.72, -0.62]);
  pen.blob(color, [[-0.36, 0], [-0.32, -0.4], [0, -0.72], [0.22, -0.56], [0.26, 0]], 0.03);
  pen.poly(color, [[-0.1, -0.86], [-0.14, -1.2], [0.06, -1.02], [0.2, -1.02], [0.38, -1.18], [0.38, -0.84]], 0.03);
  pen.ball(color, 0.13, -0.84, 0.27, 0.23, 0, 0.03);
  const eye = contrastingColor(color, [look.gold, look.pale, look.ink], 2);
  pen.disc(eye, 0.05, -0.86, 0.05, 0.065);
  pen.disc(eye, 0.24, -0.86, 0.05, 0.065);
  pen.disc(look.ink === color ? look.pale : look.ink, 0.15, -0.77, 0.03, 0.022);
}

// ── Twelve and more secrets ─────────────────────────────────────────────────

const stairs = (room: Room) => {
  const { pen, look, rand } = room;
  const [cat] = rolls(rand, 1);
  pen.form(lerpColor(look.ink, look.blue, 0.3), (c) => {
    c.moveTo(0.3, -0.62);
    c.lineTo(0.3, -0.92);
    c.arc(0.48, -0.94, 0.18, Math.PI, TAU);
    c.lineTo(0.66, -0.62);
  });
  pen.disc(look.pale, 0.5, -0.9, 0.07);
  const steps = 8;
  for (let i = 0; i < steps; i++) {
    const [x, y] = [-0.62 + i * 0.12, -(i + 1) * 0.078];
    pen.box(i % 2 ? look.stone : lerpColor(look.stone, look.pale, 0.3), x, y, 0.8, 0.085, 0.005);
    pen.line(lerpColor(look.stone, look.pale, 0.75), 0.012, [x + 0.012, y + 0.012], [x + 0.11, y + 0.012]);
  }
  pen.at(-0.42, -0.156, 0.26, (p) => drawCat(p, look, contrastingColor(room.wall, cat < 0.5 ? [look.ink, look.pale] : [look.pale, look.ink], 2)));
  const cast = castOf(room, rand);
  pen.at(-0.03, -0.39, 0.5, (p) => {
    drawPerson(p, { ...cast, top: look.pale, low: look.pale }, { ...WALK, arms: [[[0.14, -0.6], [0.28, -0.62]], [[-0.1, -0.57], [0.04, -0.5]]] }, { hem: -0.1, hair: 0.8 });
    drawCandle(p, look, 0.31, -0.62, 0.12);
    p.blob(room.a, [[-0.1, -0.93], [0.03, -1], [0.11, -0.93], [0.02, -0.92]]);
    p.blob(room.a, [[-0.1, -0.93], [0.02, -1.0], [-0.12, -1.05], [-0.26, -0.92], [-0.2, -0.9]]);
    p.ball(look.pale, -0.25, -0.9, 0.035);
  });
};

const dragon = (room: Room) => {
  const { pen, look, rand } = room;
  const [tint, awake] = rolls(rand, 2);
  const hide = contrastingColor(room.wall, tint < 0.6 ? [look.green, look.red, look.pale] : [look.red, look.green, look.pale], 1.5);
  const belly = lerpColor(hide, look.pale, 0.55);
  const spike = contrastingColor(hide, [look.gold, look.pale], 1.3);
  pen.blob(look.gold, [[-0.72, 0.02], [-0.6, -0.14], [-0.3, -0.2], [0, -0.26], [0.34, -0.2], [0.62, -0.12], [0.74, 0.02]]);
  const body = sweep([[0.7, -0.44, 0.006], [0.64, -0.24, 0.03], [0.48, -0.2, 0.06], [0.28, -0.36, 0.12], [0.02, -0.4, 0.16], [-0.18, -0.36, 0.11], [-0.32, -0.48, 0.075], [-0.36, -0.64, 0.06]]);
  for (let i = 1; i < 13; i++) {
    const [p, q, tip] = [onBody(body, i / 13.6 - 0.022, 0.86), onBody(body, i / 13.6 + 0.022, 0.86), onBody(body, i / 13.6, i < 3 ? 2.2 : 1.45)];
    pen.poly(spike, [p, tip, q]);
  }
  pen.form(hide, (c) => traceHull(c, body));
  pen.clip((c) => traceHull(c, body), () => {
    for (let i = 3; i < 26; i++) pen.line(belly, 0.026, onBody(body, i / 26, -1), onBody(body, i / 26 - 0.012, -0.42));
  });
  pen.blob(lerpColor(hide, look.ink, 0.25), [[0.02, -0.46], [0.1, -0.78], [0.34, -0.84], [0.32, -0.68], [0.46, -0.64], [0.36, -0.52], [0.42, -0.42], [0.2, -0.36]]);
  for (const to of [[0.32, -0.8], [0.42, -0.62], [0.38, -0.44]] as Dot[]) pen.line(lerpColor(hide, look.pale, 0.25), 0.014, [0.06, -0.47], to);
  pen.limb(hide, 0.07, [-0.12, -0.3], [-0.2, -0.2], [-0.32, -0.17]);
  // Head, chin on its hoard
  pen.at(-0.37, -0.68, 1, (p) => {
    p.poly(spike, [[0.05, -0.08], [0.2, -0.2], [0.12, -0.03]]);
    p.poly(spike, [[-0.01, -0.1], [0.09, -0.26], [0.07, -0.07]]);
    p.blob(hide, [[0.11, -0.05], [0.02, -0.12], [-0.1, -0.09], [-0.24, -0.06], [-0.29, 0], [-0.24, 0.06], [-0.08, 0.075], [0.08, 0.08]]);
    p.line(lerpColor(hide, look.ink, 0.6), 0.013, [-0.27, 0.025], [-0.16, 0.035], [-0.06, 0.012]);
    p.disc(look.ink, -0.245, -0.025, 0.014);
    p.ball(look.pale, -0.045, -0.045, 0.04, 0.042);
    p.disc(look.ink, -0.052, -0.04, 0.013, 0.034);
    if (awake < 0.6) p.form(hide, (c) => c.arc(-0.045, -0.045, 0.042, Math.PI, TAU));
    for (const [i, r] of [0.03, 0.042, 0.054].entries()) p.ball(withAlpha(look.pale, 0.75), -0.33 - i * 0.05, -0.07 - i * 0.075, r, r, 0, 0);
  });
  for (let i = 0; i < 15; i++) {
    const x = -0.62 + i * 0.088;
    pen.ball(lerpColor(look.gold, look.pale, i % 3 ? 0.12 : 0.5), x, -0.045 - 0.07 * Math.abs(Math.sin(i * 1.7)), 0.034, 0.028);
  }
  pen.poly(room.b, [[0.4, -0.18], [0.46, -0.25], [0.53, -0.18], [0.465, -0.1]]);
  pen.box(look.metal, -0.63, -0.25, 0.1, 0.11, [0, 0, 0.05, 0.05]);
};

function drawGhost(pen: Pen, look: Look, body: string, gaze: 'bored' | 'wide', hem = 0.1) {
  pen.form(body, (c) => {
    c.moveTo(-0.24, 0);
    c.bezierCurveTo(-0.26, -0.3, -0.26, -0.78, 0, -0.8);
    c.bezierCurveTo(0.26, -0.78, 0.26, -0.3, 0.27, 0);
    for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.21 - i * 0.127, i % 2 ? hem : -hem * 0.6, 0.15 - i * 0.13, 0);
    c.closePath();
  });
  const line = contrastingColor(body, [look.ink, look.pale], 2.5);
  for (const x of [-0.07, 0.1]) {
    pen.disc(line, x, -0.54, 0.04, 0.054);
    if (gaze === 'bored') {
      pen.box(body, x - 0.05, -0.61, 0.1, 0.07, 0, 0);
      pen.line(line, 0.014, [x - 0.048, -0.54], [x + 0.048, -0.54]);
    }
  }
  if (gaze === 'bored') pen.line(line, 0.016, [-0.03, -0.41], [0.015, -0.42], [0.06, -0.405]);
  else pen.disc(line, 0.015, -0.42, 0.028, 0.04);
}

const ghost = (room: Room) => {
  const { pen, look } = room;
  pen.box(look.timber, -0.36, -0.3, 0.72, 0.3, 0.02);
  pen.form(lerpColor(look.timber, look.ink, 0.2), (c) => {
    c.moveTo(-0.38, -0.3);
    c.bezierCurveTo(-0.38, -0.44, 0.38, -0.44, 0.38, -0.3);
    c.closePath();
  });
  for (const x of [-0.26, 0.2]) pen.box(look.metal, x, -0.4, 0.06, 0.4, 0);
  pen.box(look.gold, -0.05, -0.35, 0.1, 0.11, 0.02);
  const body = contrastingColor(room.wall, [look.pale, look.ink], 1.4);
  pen.at(0, -0.34, 0.78, (p) => {
    drawGhost(p, look, body, 'bored', 0.05);
    p.limb(body, 0.09, [0.17, -0.2], [0.2, -0.08], [0.09, -0.32]);
    p.limb(body, 0.08, [-0.2, -0.32], [-0.36, -0.22], [-0.42, -0.34]);
  });
  pen.line(room.b, 0.012, [-0.33, -0.6], [-0.35, -0.3], [-0.42, -0.13]);
  pen.ball(room.a, -0.42, -0.11, 0.06);
  pen.disc(look.pale, -0.42, -0.11, 0.02);
  for (const [x, turn] of [[0.44, 0.3], [0.53, -0.1], [0.62, 0.2]]) pen.at(x, -0.06, 0.1, (p) => {
    p.box(look.pale, -0.4, -0.55, 0.8, 1.1, 0.1, 0.07);
    p.poly(room.a, [[0, -0.3], [0.22, 0], [0, 0.3], [-0.22, 0]], 0);
  }, turn);
};

const knight = (room: Room) => {
  const { pen, look } = room;
  const [steel, dark] = [look.metal, lerpColor(look.metal, look.ink, 0.35)];
  pen.box(look.timber, -0.68, -0.52, 0.06, 0.52, 0.02);
  pen.box(look.timber, 0.6, -0.36, 0.06, 0.36, 0.02);
  pen.box(look.timber, -0.64, -0.2, 1.26, 0.08, 0);
  pen.box(room.a, -0.62, -0.29, 1.22, 0.1, 0.04);
  pen.blob(look.pale, [[-0.6, -0.28], [-0.62, -0.42], [-0.46, -0.44], [-0.28, -0.38], [-0.28, -0.28]]);
  // Legs with knee caps and pointed iron shoes
  pen.limb(dark, 0.1, [0.02, -0.34], [0.24, -0.38], [0.44, -0.32]);
  pen.blob(dark, [[0.41, -0.28], [0.41, -0.38], [0.44, -0.55], [0.5, -0.52], [0.5, -0.3]]);
  pen.limb(steel, 0.11, [0, -0.36], [0.18, -0.5], [0.36, -0.34]);
  pen.ball(steel, 0.18, -0.5, 0.075);
  pen.blob(steel, [[0.33, -0.29], [0.33, -0.4], [0.36, -0.57], [0.42, -0.54], [0.43, -0.31]]);
  pen.blob(steel, [[-0.32, -0.3], [-0.32, -0.46], [-0.16, -0.54], [0.02, -0.46], [0.06, -0.3]]);
  for (const x of [-0.03, 0.02]) pen.line(dark, 0.012, [x, -0.44], [x + 0.03, -0.32]);
  // A toy bear in his arm
  const bear = contrastingColor(steel, [look.timber, look.red, look.ink], 1.5);
  pen.at(-0.12, -0.52, 1, (p) => {
    p.ball(bear, 0, -0.02, 0.07, 0.075);
    for (const x of [-0.05, 0.05]) p.ball(bear, x, -0.16, 0.026);
    p.ball(bear, 0, -0.11, 0.062, 0.056);
    p.disc(look.pale, 0, -0.095, 0.026, 0.02);
    for (const x of [-0.022, 0.022]) p.disc(look.ink, x, -0.12, 0.008);
  });
  pen.limb(steel, 0.09, [-0.26, -0.44], [-0.2, -0.36], [-0.05, -0.44]);
  pen.ball(steel, -0.27, -0.45, 0.07);
  pen.at(-0.44, -0.46, 1, (p) => {
    p.blob(room.b, [[-0.08, -0.08], [-0.2, -0.18], [-0.24, -0.06], [-0.2, 0.04], [-0.1, 0.0]]);
    p.ball(steel, 0, 0, 0.115, 0.105);
    p.poly(lerpColor(steel, look.pale, 0.35), [[0.01, -0.1], [0.12, -0.06], [0.15, 0.03], [0.05, 0.1], [0.0, 0.02]]);
    p.line(look.ink, 0.018, [0.035, -0.03], [0.12, -0.02]);
    for (const y of [0.02, 0.05]) p.disc(look.ink, 0.085, y, 0.007);
  }, -0.9);
  pen.ball(withAlpha(look.pale, 0.55), -0.28, -0.72, 0.085);
  pen.line(look.pale, 0.014, [-0.33, -0.74], [-0.3, -0.78]);
  pen.disc(look.pale, -0.37, -0.6, 0.016);
  for (const x of [-0.5, -0.37]) pen.blob(look.red, [[x, 0], [x, -0.04], [x + 0.05, -0.055], [x + 0.11, -0.03], [x + 0.11, 0]]);
  pen.at(0.52, -0.62, 1, (p) => {
    p.box(look.metal, -0.018, -0.28, 0.036, 0.36, 0.01);
    p.box(look.gold, -0.07, 0.07, 0.14, 0.03, 0.01);
    p.box(look.timber, -0.014, 0.1, 0.028, 0.08, 0.01);
  }, Math.PI);
};

const kitchen = (room: Room) => {
  const { pen, look, rand } = room;
  pen.form(look.stone, (c) => {
    c.moveTo(0.02, 0);
    c.lineTo(0.02, -0.56);
    c.lineTo(0.12, -0.7);
    c.lineTo(0.18, -1.05);
    c.lineTo(0.56, -1.05);
    c.lineTo(0.62, -0.7);
    c.lineTo(0.72, -0.56);
    c.lineTo(0.72, 0);
  });
  pen.form(lerpColor(look.ink, look.red, 0.16), (c) => {
    c.moveTo(0.1, 0);
    c.lineTo(0.1, -0.36);
    c.bezierCurveTo(0.14, -0.54, 0.6, -0.54, 0.64, -0.36);
    c.lineTo(0.64, 0);
  });
  for (const [x, s] of [[0.25, 0.2], [0.49, 0.22], [0.37, 0.27]]) drawFlame(pen, look, x, -0.02, s);
  pen.limb(look.timber, 0.045, [0.18, -0.02], [0.56, -0.02]);
  pen.line(look.metal, 0.014, [0.37, -0.48], [0.37, -0.38]);
  pen.blob(look.metal, [[0.21, -0.36], [0.2, -0.24], [0.28, -0.16], [0.46, -0.16], [0.54, -0.24], [0.53, -0.36]]);
  pen.box(lerpColor(look.metal, look.pale, 0.3), 0.18, -0.39, 0.38, 0.04, 0.02);
  for (const [x, y, r] of [[0.28, -0.41, 0.03], [0.37, -0.43, 0.04], [0.45, -0.41, 0.03]]) pen.ball(room.b, x, y, r);
  // Sausages and pans
  pen.line(look.timber, 0.014, [-0.68, -0.95], [-0.42, -0.86], [-0.1, -0.96]);
  for (let i = 0; i < 5; i++) pen.ball(look.red, -0.6 + i * 0.105, -0.85 + 0.02 * Math.cos(i * 1.6), 0.026, 0.055, i % 2 ? 0.3 : -0.3);
  const cast = castOf(room, rand);
  pen.at(-0.14, 0, 0.74, (p) => {
    drawPerson(p, { ...cast, low: look.pale }, { ...STAND, arms: [[[0.16, -0.62], [0.34, -0.62]], [[0.04, -0.55], [0.24, -0.6]]] }, { hem: -0.08, hair: 0.1 });
    p.limb(look.timber, 0.028, [0.22, -0.52], [0.36, -0.63], [0.62, -0.62]);
    p.box(look.pale, -0.08, -1.05, 0.17, 0.09, 0.02);
    p.blob(look.pale, [[-0.1, -1.03], [-0.13, -1.14], [0, -1.2], [0.13, -1.14], [0.1, -1.03]]);
  });
  pen.box(look.timber, -0.7, -0.32, 0.34, 0.045, 0.01);
  for (const x of [-0.66, -0.43]) pen.box(look.timber, x, -0.28, 0.035, 0.28, 0);
  pen.blob(lerpColor(look.gold, look.timber, 0.3), [[-0.66, -0.33], [-0.64, -0.41], [-0.54, -0.45], [-0.43, -0.41], [-0.41, -0.33]]);
  for (const x of [-0.6, -0.54, -0.48]) pen.line(look.ink, 0.01, [x, -0.42], [x + 0.012, -0.39]);
};

const spiders = (room: Room) => {
  const { pen, look } = room;
  const thread = contrastingColor(room.wall, [look.pale, look.ink], 1.8);
  const [hx, hy] = [-0.34, -0.7];
  const spokes = Array.from({ length: 10 }, (_, i) => (i / 10) * TAU + 0.2);
  for (const a of spokes) pen.line(withAlpha(thread, 0.8), 0.008, [hx, hy], [hx + Math.cos(a) * 0.5, hy + Math.sin(a) * 0.5]);
  for (const r of [0.1, 0.18, 0.27, 0.37]) spokes.forEach((a, i) => {
    const next = spokes[(i + 1) % 10] + (i === 9 ? TAU : 0);
    const m = (a + next) / 2;
    pen.line(withAlpha(thread, 0.8), 0.008, [hx + Math.cos(a) * r, hy + Math.sin(a) * r], [hx + Math.cos(m) * r * 0.86, hy + Math.sin(m) * r * 0.86], [hx + Math.cos(next) * r, hy + Math.sin(next) * r]);
  });
  // The big one sits in a chair and knits
  const body = contrastingColor(room.wall, [look.ink, look.pale], 2);
  const sock = room.a;
  pen.box(look.timber, -0.1, -0.24, 0.5, 0.06, 0.02);
  pen.box(look.timber, 0.36, -0.72, 0.05, 0.72, 0.02);
  for (const x of [-0.07, 0.36]) pen.box(look.timber, x, -0.2, 0.045, 0.2, 0);
  for (const side of [-1, 1]) for (let i = 0; i < 4; i++) {
    const foot: Dot = i === 0 ? [0.12 + side * 0.06, -0.3] : [0.14 + side * (0.3 + i * 0.06), -0.32 + i * 0.11];
    const knee: Dot = [0.14 + side * (0.24 + i * 0.045), -0.62 + i * 0.08];
    pen.limb(body, 0.028, [0.14 + side * 0.1, -0.42], knee, foot);
    if (i) pen.limb(i % 2 ? sock : room.b, 0.045, [mix(knee[0], foot[0], 0.65), mix(knee[1], foot[1], 0.65)], foot);
  }
  pen.ball(body, 0.14, -0.4, 0.17, 0.15);
  pen.ball(body, 0.14, -0.6, 0.125, 0.11);
  const eye = contrastingColor(body, [look.pale, look.ink], 3);
  for (const [x, y, r] of [[0.09, -0.61, 0.034], [0.19, -0.61, 0.034], [0.06, -0.67, 0.016], [0.22, -0.67, 0.016]]) {
    pen.disc(eye, x, y, r);
    pen.disc(body, x + 0.004, y + 0.008, r * 0.5);
  }
  pen.line(eye, 0.012, [0.11, -0.54], [0.14, -0.53], [0.17, -0.54]);
  pen.blob(room.b, [[0.02, -0.66], [0.04, -0.75], [0.14, -0.78], [0.24, -0.75], [0.26, -0.66], [0.14, -0.7]]);
  for (let i = 0; i < 6; i++) pen.box(i % 2 ? room.b : sock, 0.05, -0.32 + i * 0.05, 0.14, 0.055, 0.005);
  pen.limb(look.metal, 0.012, [0.0, -0.4], [0.2, -0.28]);
  pen.limb(look.metal, 0.012, [0.26, -0.4], [0.06, -0.28]);
  pen.ball(sock, -0.34, -0.08, 0.085);
  for (const t of [-0.4, 0.2, 0.7]) pen.line(lerpColor(sock, look.pale, 0.4), 0.012, [-0.41, -0.08 + t * 0.05], [-0.34, -0.1 + t * 0.08], [-0.27, -0.06 + t * 0.05]);
  for (const [x, y] of [[-0.58, -0.38], [0.58, -0.62]]) {
    pen.line(thread, 0.008, [x, -1.1], [x, y]);
    pen.ball(body, x, y, 0.045, 0.05);
    for (const s of [-1, 1]) for (const k of [0, 1, 2]) pen.line(body, 0.012, [x, y], [x + s * 0.07, y - 0.04 + k * 0.03], [x + s * 0.085, y + 0.03 + k * 0.03]);
    pen.box(room.b, x - 0.03, y - 0.1, 0.06, 0.05, 0);
  }
};

const prisoner = (room: Room) => {
  const { pen, look, rand } = room;
  pen.box(lerpColor(look.blue, look.ink, 0.5), -0.6, -0.95, 0.3, 0.3, 0.02);
  pen.disc(look.pale, -0.48, -0.82, 0.05);
  for (const x of [-0.53, -0.45, -0.37]) pen.limb(look.metal, 0.018, [x, -0.96], [x, -0.64]);
  // The way out
  pen.blob(look.ink, [[0.22, 0], [0.2, -0.3], [0.3, -0.52], [0.5, -0.56], [0.66, -0.42], [0.7, 0]]);
  pen.blob(lerpColor(look.ink, look.flame, 0.35), [[0.36, -0.04], [0.36, -0.24], [0.46, -0.38], [0.58, -0.24], [0.6, -0.04]], 0);
  pen.at(0.49, -0.02, 0.2, (p) => {
    drawMouse(p, look, look.metal);
    drawCandle(p, look, 0.14, -0.72, 0.2);
  }, 0, true);
  for (const [x, y, r] of [[0.1, -0.03, 0.07], [0.2, -0.04, 0.06], [0.14, -0.11, 0.055], [0.03, -0.02, 0.04]]) pen.ball(look.stone, x, y, r, r * 0.8);
  const cast = castOf(room, rand);
  const robe = contrastingColor(room.wall, [look.pale, look.ink], 1.4);
  pen.at(-0.24, 0, 0.78, (p) => {
    p.limb(look.metal, 0.02, [0.18, -0.03], [-0.08, -0.02], [-0.3, -0.05]);
    p.ball(look.metal, -0.36, -0.08, 0.09);
    drawPerson(p, { ...cast, top: robe, low: robe }, { ...SIT, hip: [0, -0.13], neck: [0.02, -0.44], legs: [[[0.18, -0.2], [0.3, -0.03]], [[0.16, -0.16], [0.24, -0.03]]], arms: [[[0.1, -0.3], [0.2, -0.24]], [[0.13, -0.4], [0.2, -0.56]]] }, { hair: 0.3 });
    for (const y of [-0.36, -0.29, -0.22, -0.15]) p.line(room.a, 0.026, [-0.07, y], [0.09, y - 0.006]);
    p.limb(look.metal, 0.022, [0.2, -0.5], [0.23, -0.72]);
    p.ball(lerpColor(look.metal, look.pale, 0.4), 0.24, -0.8, 0.05, 0.08, 0.14);
    for (const [a, r] of [[-2.2, 0.17], [-1.4, 0.18], [-0.6, 0.17]]) p.line(look.gold, 0.016, [0.24 + Math.cos(a) * r * 0.75, -0.8 + Math.sin(a) * r * 0.75], [0.24 + Math.cos(a) * r, -0.8 + Math.sin(a) * r]);
  });
};

const wizard = (room: Room) => {
  const { pen, look, rand } = room;
  const cast = castOf(room, rand);
  for (const y of [-0.62, -0.86]) {
    pen.box(look.timber, 0.2, y, 0.48, 0.03, 0);
    for (let i = 0; i < 4; i++) {
      const color = pick([look.red, look.blue, look.green, look.gold], ((i * 0.37 + (y < -0.7 ? 0.5 : 0)) % 1));
      if ((i + (y < -0.7 ? 1 : 0)) % 2) pen.blob(color, [[0.24 + i * 0.11, y], [0.23 + i * 0.11, y - 0.07], [0.265 + i * 0.11, y - 0.1], [0.3 + i * 0.11, y - 0.07], [0.29 + i * 0.11, y]]);
      else pen.box(color, 0.24 + i * 0.11, y - 0.13, 0.06, 0.13, 0.004);
    }
  }
  pen.at(-0.24, -0.02, 0.82, (p) => {
    drawPerson(p, { ...cast, top: room.a, low: room.a }, { ...STAND, arms: [[[0.16, -0.62], [0.34, -0.72]], [[-0.16, -0.64], [-0.2, -0.82]]] }, { hem: -0.02 });
    p.blob(look.pale, [[0.06, -0.85], [0.115, -0.8], [0.12, -0.64], [0.05, -0.48], [-0.02, -0.62], [-0.05, -0.8], [0.02, -0.83]]);
    p.ball(cast.skin, 0.122, -0.862, 0.03);
    p.blob(room.b, [[-0.16, -0.93], [0.02, -0.97], [0.2, -0.93], [0.02, -0.9]]);
    p.blob(room.b, [[-0.1, -0.94], [-0.06, -1.12], [-0.14, -1.28], [0.02, -1.18], [0.12, -0.95]]);
    p.disc(look.gold, 0.01, -1.05, 0.024);
    p.line(look.timber, 0.02, [-0.18, -0.78], [-0.24, -0.98]);
    for (let i = 0; i < 5; i++) p.line(look.gold, 0.018, [-0.25 + Math.cos(i * 1.257) * 0.05, -1.02 + Math.sin(i * 1.257) * 0.05], [-0.25 + Math.cos(i * 1.257) * 0.1, -1.02 + Math.sin(i * 1.257) * 0.1]);
  });
  pen.box(look.timber, -0.12, -0.34, 0.72, 0.05, 0.01);
  for (const x of [-0.06, 0.5]) pen.box(look.timber, x, -0.3, 0.045, 0.3, 0);
  // Flask that boils over
  pen.at(0.18, -0.35, 1, (p) => {
    p.form(withAlpha(look.pale, 0.85), (c) => {
      c.moveTo(-0.03, -0.26);
      c.lineTo(-0.03, -0.17);
      c.bezierCurveTo(-0.14, -0.13, -0.13, 0, -0.06, 0);
      c.lineTo(0.06, 0);
      c.bezierCurveTo(0.13, 0, 0.14, -0.13, 0.03, -0.17);
      c.lineTo(0.03, -0.26);
      c.closePath();
    });
    p.blob(look.green, [[-0.1, -0.07], [0.1, -0.075], [0.07, -0.008], [-0.07, -0.008]], 0);
    for (const [x, y, r] of [[0.02, -0.31, 0.04], [-0.05, -0.38, 0.05], [0.05, -0.42, 0.036], [-0.02, -0.5, 0.055]]) p.ball(withAlpha(look.green, 0.85), x, y, r);
  });
  pen.poly(look.pale, [[0.3, -0.37], [0.42, -0.35], [0.54, -0.37], [0.54, -0.41], [0.42, -0.39], [0.3, -0.41]]);
  pen.at(-0.58, 0, 0.32, (p) => drawCat(p, look, contrastingColor(room.wall, [look.ink, look.pale], 2)));
};

const feast = (room: Room) => {
  const { pen, look } = room;
  const furs = [look.metal, lerpColor(look.timber, look.pale, 0.4), look.pale];
  const fur = (i: number) => contrastingColor(room.wall, [furs[i % 3], ...furs, look.ink], 1.3);
  for (const x of [-0.46, 0, 0.46]) pen.box(look.timber, x - 0.1, -0.26, 0.2, 0.26, 0.03);
  pen.form(look.pale, (c) => {
    c.moveTo(-0.66, -0.31);
    c.lineTo(0.66, -0.31);
    for (let i = 0; i < 8; i++) c.quadraticCurveTo(0.58 - i * 0.165, -0.1, 0.495 - i * 0.165, -0.19);
    c.closePath();
  });
  pen.at(0, -0.3, 0.4, (p) => drawMouse(p, look, fur(0), true));
  pen.at(-0.46, -0.3, 0.3, (p) => drawMouse(p, look, fur(1)));
  pen.at(0.48, -0.3, 0.3, (p) => drawMouse(p, look, fur(2)), 0, true);
  // Cheese as big as a guest
  pen.poly(look.gold, [[0.14, -0.32], [0.14, -0.48], [0.34, -0.42], [0.34, -0.32]]);
  for (const [x, y, r] of [[0.19, -0.4, 0.022], [0.27, -0.37, 0.018], [0.2, -0.345, 0.012]]) pen.disc(lerpColor(look.gold, look.ink, 0.4), x, y, r);
  for (const x of [-0.24, 0.62, -0.63]) drawCandle(pen, look, x, -0.31, 0.12);
  for (let i = 0; i < 6; i++) pen.poly(i % 2 ? room.a : room.b, [[-0.63 + i * 0.22, -0.9 + Math.sin(i) * 0.02], [-0.49 + i * 0.22, -0.9 + Math.sin(i + 1) * 0.02], [-0.56 + i * 0.22, -0.76]]);
  pen.at(-0.2, 0, 0.2, (p) => drawMouse(p, look, fur(2)));
};

const bath = (room: Room) => {
  const { pen, look, rand } = room;
  const cast = castOf(room, rand);
  pen.at(0.02, -0.12, 0.86, (p) => {
    p.limb(cast.skin, 0.075, [-0.12, -0.42], [-0.26, -0.5], [-0.3, -0.72]);
    p.limb(look.timber, 0.035, [-0.3, -0.72], [-0.12, -0.9]);
    p.ball(look.gold, -0.1, -0.92, 0.06, 0.045, -0.7);
    p.blob(cast.skin, [[-0.15, -0.2], [-0.15, -0.46], [0, -0.53], [0.15, -0.46], [0.15, -0.2]]);
    p.at(0.02, -0.63, 1.15, (h) => {
      drawHead(h, { ...cast, hair: look.metal }, 0.2);
      h.blob(look.metal, [[-0.02, 0.04], [0.07, 0.035], [0.09, 0.1], [0.02, 0.17], [-0.05, 0.11]]);
      h.poly(look.gold, [[-0.095, -0.07], [-0.12, -0.2], [-0.05, -0.13], [0, -0.22], [0.05, -0.13], [0.115, -0.2], [0.09, -0.07]]);
    });
  });
  for (const [x, y, r] of [[-0.3, -0.36, 0.09], [-0.16, -0.38, 0.08], [0.18, -0.38, 0.09], [0.32, -0.36, 0.085], [0.02, -0.36, 0.09], [-0.08, -0.34, 0.07]]) pen.ball(look.pale, x, y, r);
  pen.poly(look.timber, [[-0.46, -0.36], [0.46, -0.36], [0.38, 0], [-0.38, 0]]);
  for (let i = -3; i <= 3; i++) pen.line(lerpColor(look.timber, look.ink, 0.45), 0.01, [i * 0.115, -0.35], [i * 0.1, -0.01]);
  for (const y of [-0.29, -0.09]) pen.box(look.metal, -0.45 - y * 0.14 - 0.02, y, 0.94 + y * 0.28, 0.035, 0);
  pen.at(0.33, -0.42, 0.16, (p) => {
    p.blob(look.gold, [[-0.5, -0.1], [-0.4, -0.36], [0, -0.3], [0.3, -0.1], [0.1, 0.12], [-0.3, 0.12]], 0.05);
    p.ball(look.gold, 0.16, -0.48, 0.24, 0.24, 0, 0.05);
    p.poly(look.red, [[0.38, -0.52], [0.66, -0.42], [0.38, -0.34]], 0.04);
    p.disc(look.ink, 0.22, -0.54, 0.05);
  });
  for (const [x, y, r] of [[-0.5, -0.66, 0.05], [-0.38, -0.86, 0.035], [0.46, -0.72, 0.045], [0.6, -0.9, 0.03]]) pen.ball(withAlpha(look.pale, 0.5), x, y, r);
  pen.poly(look.metal, [[0.52, -0.16], [0.7, -0.16], [0.67, 0], [0.55, 0]]);
};

const chess = (room: Room) => {
  const { pen, look, rand } = room;
  const cast = castOf(room, rand);
  for (const x of [-0.42, 0.42]) {
    pen.box(look.timber, x - 0.13, -0.24, 0.26, 0.05, 0.01);
    pen.box(look.timber, x + (x < 0 ? -0.13 : 0.09), -0.78, 0.04, 0.78, 0.01);
    pen.box(look.timber, x + (x < 0 ? 0.09 : -0.13), -0.2, 0.04, 0.2, 0.01);
  }
  pen.at(-0.42, 0, 0.84, (p) => {
    drawPerson(p, { ...cast, low: cast.top }, { ...SIT, arms: [[[0.12, -0.46], [0.28, -0.52]], [[0.06, -0.4], [0.16, -0.58]]] }, { hair: 0.8 });
    p.blob(cast.top, [[-0.09, -0.34], [0.2, -0.36], [0.3, -0.2], [0.32, -0.01], [0.02, -0.01], [-0.02, -0.2]]);
    p.poly(look.gold, [[-0.07, -0.8], [-0.09, -0.92], [-0.03, -0.86], [0.02, -0.95], [0.06, -0.86], [0.13, -0.91], [0.1, -0.79]]);
  });
  // Her partner is all bones and very patient
  const bone = contrastingColor(room.wall, [look.pale, look.ink], 1.4);
  pen.at(0.42, 0, 0.84, (p) => {
    p.limb(bone, 0.028, [0, -0.3], [0.2, -0.31], [0.21, -0.03], [0.29, -0.02]);
    p.limb(bone, 0.028, [0, -0.32], [0, -0.62]);
    for (const [i, w] of [0.1, 0.11, 0.1, 0.075].entries()) p.limb(bone, 0.022, [-w, -0.55 + i * 0.055], [0, -0.525 + i * 0.055], [w, -0.55 + i * 0.055]);
    p.ball(bone, 0, -0.3, 0.07, 0.04);
    p.limb(bone, 0.026, [0.02, -0.58], [0.14, -0.42], [0.17, -0.64]);
    p.box(bone, -0.03, -0.75, 0.12, 0.09, 0.03);
    p.ball(bone, 0.02, -0.8, 0.1, 0.095);
    const hole = contrastingColor(bone, [look.ink, look.pale], 3);
    for (const x of [0, 0.075]) p.disc(hole, x, -0.79, 0.026, 0.03);
    for (const x of [0.01, 0.04, 0.07]) p.line(hole, 0.008, [x, -0.7], [x, -0.672]);
    p.blob(room.b, [[-0.13, -0.87], [-0.04, -0.95], [0.1, -0.93], [0.13, -0.86], [0, -0.88]]);
  }, 0, true);
  pen.box(look.timber, -0.05, -0.38, 0.1, 0.38, 0);
  pen.box(look.timber, -0.15, -0.03, 0.3, 0.035, 0.01);
  pen.box(room.a, -0.2, -0.42, 0.4, 0.045, 0.005);
  for (const [i, x] of [-0.15, -0.08, 0.02, 0.09, 0.16].entries()) {
    const color = i % 2 ? look.ink : look.pale;
    const h = 0.07 + (i % 3) * 0.02;
    pen.poly(color, [[x - 0.025, -0.42], [x - 0.01, -0.42 - h * 0.6], [x + 0.01, -0.42 - h * 0.6], [x + 0.025, -0.42]]);
    pen.ball(color, x, -0.42 - h * 0.72, 0.019);
  }
  drawCandle(pen, look, 0, -0.86, 0.09);
  pen.line(look.metal, 0.016, [-0.08, -0.85], [0, -0.82], [0.08, -0.85]);
};

const nest = (room: Room) => {
  const { pen, look } = room;
  const straw = lerpColor(look.gold, look.timber, 0.25);
  const shell = contrastingColor(room.wall, [room.a, look.pale], 1.3);
  pen.ball(shell, 0.08, -0.36, 0.25, 0.32);
  for (const [x, y, r] of [[-0.04, -0.4, 0.045], [0.12, -0.28, 0.05], [0.2, -0.44, 0.04], [0.03, -0.22, 0.035]]) pen.disc(room.b, x, y, r, r * 1.1);
  pen.blob(straw, [[-0.5, 0], [-0.46, -0.16], [-0.2, -0.13], [0.1, -0.12], [0.4, -0.16], [0.62, -0.14], [0.6, 0]]);
  for (let i = 0; i < 16; i++) pen.line(lerpColor(straw, i % 2 ? look.pale : look.ink, 0.4), 0.012, [-0.46 + i * 0.066, -0.03 - (i % 3) * 0.02], [-0.4 + i * 0.066, -0.12 + (i % 4) * 0.03]);
  // A proud hen on top
  pen.at(0.08, -0.6, 0.52, (p) => {
    const white = contrastingColor(room.wall, [look.pale, look.ink], 1.3);
    p.blob(white, [[-0.34, -0.12], [-0.5, -0.44], [-0.3, -0.36], [-0.04, -0.3], [0.1, -0.56], [0.28, -0.52], [0.32, -0.22], [0.16, 0.04], [-0.16, 0.06]], 0.02);
    p.blob(lerpColor(white, look.ink, 0.2), [[-0.24, -0.16], [-0.02, -0.26], [0.1, -0.14], [-0.04, -0.02]], 0.014);
    p.blob(look.red, [[0.08, -0.53], [0.06, -0.66], [0.15, -0.61], [0.2, -0.7], [0.25, -0.61], [0.32, -0.64], [0.28, -0.5]], 0.016);
    p.poly(look.gold, [[0.3, -0.45], [0.42, -0.4], [0.3, -0.35]], 0.016);
    p.blob(look.red, [[0.29, -0.35], [0.34, -0.3], [0.3, -0.24], [0.25, -0.3]], 0.012);
    p.disc(look.ink, 0.22, -0.44, 0.024);
  });
  // One has hatched already
  pen.at(-0.42, -0.1, 0.34, (p) => {
    const hide = contrastingColor(room.wall, [look.green, look.red, look.pale], 1.5);
    p.limb(hide, 0.09, [-0.16, -0.08], [-0.42, -0.06], [-0.52, -0.3]);
    p.blob(hide, [[-0.24, 0], [-0.2, -0.36], [0.04, -0.46], [0.22, -0.3], [0.22, 0]], 0.03);
    p.blob(lerpColor(hide, look.pale, 0.5), [[0.02, -0.02], [0.04, -0.3], [0.18, -0.26], [0.19, -0.02]], 0);
    p.blob(hide, [[-0.1, -0.44], [-0.08, -0.72], [0.14, -0.8], [0.44, -0.62], [0.42, -0.48], [0.1, -0.4]], 0.03);
    p.poly(shell, [[-0.12, -0.7], [-0.02, -0.96], [0.2, -0.94], [0.26, -0.7], [0.18, -0.76], [0.1, -0.68], [0.0, -0.76]], 0.03);
    p.ball(look.pale, 0.16, -0.62, 0.07, 0.07, 0, 0.02);
    p.disc(look.ink, 0.18, -0.61, 0.036);
    p.line(look.ink, 0.024, [0.24, -0.49], [0.34, -0.51], [0.4, -0.55]);
  });
};

const laundry = (room: Room) => {
  const { pen, look, rand } = room;
  const [cat] = rolls(rand, 1);
  pen.line(look.timber, 0.016, [-0.72, -0.94], [-0.1, -0.84], [0.72, -0.96]);
  // The king's long underwear
  const cloth = contrastingColor(room.wall, [look.pale, look.ink], 1.3);
  pen.poly(cloth, [[-0.48, -0.86], [-0.34, -0.85], [-0.29, -0.8], [-0.24, -0.85], [-0.1, -0.84], [0.02, -0.62], [-0.05, -0.57], [-0.13, -0.68], [-0.14, -0.5], [-0.1, -0.22], [-0.21, -0.22], [-0.27, -0.44], [-0.32, -0.22], [-0.43, -0.22], [-0.44, -0.5], [-0.45, -0.68], [-0.53, -0.57], [-0.6, -0.62]]);
  for (let i = 0; i < 12; i++) pen.disc(room.a, -0.43 + (i % 4) * 0.09, -0.74 + Math.floor(i / 4) * 0.12 + (i % 2) * 0.03, 0.02);
  for (const y of [-0.74, -0.66, -0.58]) pen.disc(look.gold, -0.285, y, 0.012);
  for (const [i, x] of [0.14, 0.32].entries()) {
    const color = i ? room.a : room.b;
    pen.blob(color, [[x, -0.88], [x + 0.1, -0.88], [x + 0.1, -0.68], [x + 0.19, -0.62], [x + 0.17, -0.55], [x + 0.05, -0.57], [x, -0.66]]);
    for (const y of [-0.84, -0.79]) pen.line(look.pale, 0.016, [x + 0.004, y], [x + 0.096, y]);
  }
  pen.poly(look.gold, [[0.54, -0.72], [0.52, -0.88], [0.57, -0.81], [0.61, -0.91], [0.65, -0.81], [0.7, -0.88], [0.68, -0.72]]);
  for (const x of [-0.46, -0.12, 0.05, 0.19, 0.37]) pen.box(look.timber, x - 0.008, -0.92, 0.018, 0.07, 0.004);
  // Basket with a cat in it
  pen.at(0.34, -0.12, 0.42, (p) => drawCat(p, look, contrastingColor(room.wall, cat < 0.5 ? [look.ink, look.pale] : [lerpColor(look.gold, look.red, 0.4), look.ink], 1.7)));
  pen.poly(look.timber, [[0.12, -0.24], [0.6, -0.24], [0.54, 0], [0.18, 0]]);
  for (let i = 0; i < 3; i++) for (let k = 0; k < 6; k++) pen.line(lerpColor(look.timber, look.pale, 0.35), 0.012, [0.17 + k * 0.07 + (i % 2) * 0.03, -0.2 + i * 0.07], [0.2 + k * 0.07 + (i % 2) * 0.03, -0.2 + i * 0.07]);
  pen.blob(room.b, [[0.4, -0.22], [0.46, -0.32], [0.58, -0.28], [0.66, -0.12], [0.56, -0.14], [0.5, -0.2]]);
};

const barrels = (room: Room) => {
  const { pen, look } = room;
  // Nobody home but barrels, a candle and someone's eyes
  for (const [x, y] of [[-0.44, 0], [0.06, 0], [-0.19, -0.33]]) {
    pen.blob(look.timber, [[x - 0.16, y], [x - 0.21, y - 0.17], [x - 0.16, y - 0.34], [x + 0.16, y - 0.34], [x + 0.21, y - 0.17], [x + 0.16, y]]);
    for (const k of [-0.09, 0, 0.09]) pen.line(lerpColor(look.timber, look.ink, 0.45), 0.01, [x + k, y - 0.33], [x + k * 1.25, y - 0.17], [x + k, y - 0.01]);
    for (const k of [-0.27, -0.08]) pen.box(look.metal, x - 0.185, y + k, 0.37, 0.028, 0.01);
  }
  drawCandle(pen, look, 0.08, -0.34, 0.1);
  pen.blob(lerpColor(room.wall, look.ink, 0.65), [[0.34, 0], [0.32, -0.4], [0.5, -0.56], [0.68, -0.4], [0.7, 0]], 0);
  for (const x of [0.45, 0.57]) {
    pen.disc(look.gold, x, -0.32, 0.04, 0.048);
    pen.disc(look.ink, x, -0.32, 0.014, 0.034);
  }
};

const armoury = (room: Room) => {
  const { pen, look } = room;
  pen.box(look.timber, -0.66, -0.5, 1.32, 0.05, 0.01);
  for (const [i, x] of [-0.56, -0.38, 0.4, 0.58].entries()) {
    pen.limb(look.timber, 0.026, [x, 0], [x + 0.02, -0.98]);
    if (i % 2) pen.poly(look.metal, [[x + 0.02, -1.08], [x + 0.06, -0.96], [x + 0.02, -0.88], [x - 0.02, -0.96]]);
    else pen.blob(look.metal, [[x + 0.02, -0.98], [x + 0.14, -1], [x + 0.17, -0.88], [x + 0.13, -0.78], [x + 0.02, -0.84]]);
  }
  for (const [x, y, s, color, trim] of [[-0.16, -0.3, 0.26, room.a, look.pale], [0.2, -0.26, 0.22, room.b, look.gold]] as const) pen.at(x, y, s, (p) => {
    const shield = (c: Ctx) => {
      c.moveTo(-0.6, -0.8);
      c.quadraticCurveTo(0, -1.02, 0.6, -0.8);
      c.bezierCurveTo(0.66, 0.2, 0.3, 0.76, 0, 1);
      c.bezierCurveTo(-0.3, 0.76, -0.66, 0.2, -0.6, -0.8);
    };
    p.form(color, shield, 0.04);
    p.clip(shield, () => {
      p.poly(trim, [[-0.8, 0.2], [0, -0.4], [0.8, 0.2], [0.8, 0.62], [0, 0.02], [-0.8, 0.62]], 0);
    });
    p.ball(look.metal, 0, -0.1, 0.13, 0.13, 0, 0.04);
  });
  pen.at(0.02, -0.02, 0.17, (p) => drawMouse(p, look, look.metal));
};

const larder = (room: Room) => {
  const { pen, look } = room;
  for (const y of [-0.42, -0.74]) {
    pen.box(look.timber, -0.6, y, 1.2, 0.04, 0.006);
    for (let i = 0; i < 6; i++) {
      const x = -0.5 + i * 0.2;
      const jar = (i * 3 + (y < -0.6 ? 1 : 0)) % 4;
      if (jar === 0) pen.ball(look.red, x, y - 0.07, 0.07, 0.066);
      else if (jar === 1) pen.box(look.metal, x - 0.055, y - 0.17, 0.11, 0.17, 0.03);
      else if (jar === 2) pen.blob(look.gold, [[x - 0.08, y], [x - 0.07, y - 0.1], [x, y - 0.13], [x + 0.07, y - 0.1], [x + 0.08, y]]);
      else pen.blob(room.b, [[x - 0.05, y], [x - 0.075, y - 0.09], [x - 0.03, y - 0.15], [x - 0.03, y - 0.2], [x + 0.03, y - 0.2], [x + 0.03, y - 0.15], [x + 0.075, y - 0.09], [x + 0.05, y]]);
    }
  }
  for (const [x, w, h] of [[-0.42, 0.17, 0.26], [-0.08, 0.15, 0.22]]) {
    const sack = lerpColor(look.gold, look.pale, 0.45);
    pen.blob(sack, [[x - w, 0], [x - w * 1.08, -h * 0.5], [x - w * 0.5, -h], [x + w * 0.5, -h], [x + w * 1.08, -h * 0.5], [x + w, 0]]);
    pen.blob(sack, [[x - 0.04, -h], [x - 0.09, -h - 0.07], [x + 0.09, -h - 0.07], [x + 0.04, -h]]);
  }
  for (const [x, y] of [[0.2, -0.05], [0.31, -0.05], [0.42, -0.05], [0.26, -0.14], [0.37, -0.14], [0.31, -0.23]]) pen.ball(look.green, x, y, 0.06, 0.055);
  drawCandle(pen, look, 0.58, 0, 0.2);
};

const PLAIN_ROOMS = [barrels, armoury, larder];
const ROOMS: readonly ((room: Room) => void)[] = [dragon, kitchen, knight, ghost, spiders, prisoner, wizard, feast, stairs, bath, chess, nest, laundry];

// ── Small secrets on the wall itself ────────────────────────────────────────

/** Who looks out of an arched window. Sill on y = 0, one unit high. */
function drawAtWindow(room: Room, kind: number) {
  const { pen, look, rand } = room;
  const cast = castOf(room, rand);
  if (kind < 0.22) {
    pen.at(-0.05, 0.72, 1.35, (p) => drawPerson(p, cast, { ...STAND, arms: [[[0.14, -0.72], [0.22, -0.88]], [[0.04, -0.64], [0.2, -0.82]]] }, { hair: 0.1 }));
    pen.limb(look.gold, 0.1, [0.12, -0.46], [0.36, -0.56]);
    pen.limb(look.metal, 0.14, [0.32, -0.545], [0.46, -0.6]);
  } else if (kind < 0.42) {
    // Owl
    const down = contrastingColor(room.wall, [look.timber, look.pale, look.ink], 1.5);
    pen.blob(down, [[-0.22, 0], [-0.27, -0.36], [-0.24, -0.72], [-0.1, -0.62], [0.1, -0.62], [0.24, -0.72], [0.27, -0.36], [0.22, 0]], 0.02);
    pen.blob(lerpColor(down, look.pale, 0.5), [[-0.13, -0.02], [-0.14, -0.26], [0, -0.36], [0.14, -0.26], [0.13, -0.02]], 0);
    for (const y of [-0.24, -0.15, -0.07]) for (const x of [-0.07, 0, 0.07]) pen.line(down, 0.02, [x - 0.02, y], [x, y + 0.025], [x + 0.02, y]);
    for (const x of [-0.1, 0.1]) {
      pen.ball(look.pale, x, -0.48, 0.1, 0.1, 0, 0.018);
      pen.disc(look.ink, x, -0.48, 0.045);
    }
    pen.poly(look.gold, [[-0.04, -0.43], [0.04, -0.43], [0, -0.33]], 0.014);
  } else if (kind < 0.62) {
    pen.at(0, 0, 0.56, (p) => drawCat(p, look, contrastingColor(room.wall, [look.ink, look.pale], 2)));
  } else if (kind < 0.8) {
    pen.at(0, 0.1, 0.92, (p) => drawGhost(p, look, contrastingColor(room.wall, [look.pale, look.ink], 1.4), 'wide'));
  } else {
    // She lets her plait down
    pen.at(-0.02, 0.76, 1.35, (p) => drawPerson(p, { ...cast, hair: look.gold }, { ...STAND, arms: [[[0.14, -0.6], [0.2, -0.54]], [[-0.13, -0.62], [-0.02, -0.55]]] }, { hair: 0.6 }));
  }
}

function drawPlait(pen: Pen, look: Look, long: number) {
  for (let i = 0; i < long; i++) {
    pen.ball(look.gold, -0.02 + (i % 2) * 0.05, 0.02 + i * 0.13, 0.08, 0.09, i % 2 ? 0.5 : -0.5, 0.018);
  }
  pen.ball(look.red, 0.0, 0.02 + long * 0.13, 0.08, 0.05, 0, 0.018);
  pen.blob(look.gold, [[-0.06, 0.06 + long * 0.13], [0.06, 0.06 + long * 0.13], [0.1, 0.24 + long * 0.13], [0, 0.2 + long * 0.13], [-0.1, 0.25 + long * 0.13]], 0.018);
}

function drawTorch(pen: Pen, look: Look) {
  for (const [r, alpha] of [[1.1, 0.1], [0.75, 0.16], [0.45, 0.2]]) pen.disc(withAlpha(look.flame, alpha), 0, -0.6, r);
  pen.box(look.metal, -0.1, 0.1, 0.2, 0.26, 0.04, 0.04);
  pen.poly(look.timber, [[-0.09, -0.32], [0.09, -0.32], [0.05, 0.4], [-0.05, 0.4]], 0.04);
  pen.box(look.metal, -0.16, -0.38, 0.32, 0.12, 0.03, 0.04);
  drawFlame(pen, look, 0, -0.36, 0.8);
}

/** An arrow slit with two eyes, a hand with a flag, a mouse at its door or a loose stone */
function drawSmallSecret(pen: Pen, look: Look, kind: number, tone: number, found: boolean) {
  const dark = lerpColor(look.ink, look.blue, 0.15);
  const light = lerpColor(look.stone, look.pale, 0.55);
  if (kind < 0.5) {
    pen.box(light, -0.3, -1, 0.6, 2, 0.04, 0.03);
    pen.form(dark, (c) => {
      c.roundRect(-0.1, -0.85, 0.2, 1.7, 0.1);
      c.roundRect(-0.24, -0.12, 0.48, 0.2, 0.08);
    }, 0);
    if (!found) return;
    if (tone < 0.6) for (const x of [-0.12, 0.12]) {
      pen.disc(look.pale, x, -0.02, 0.085);
      pen.disc(look.ink, x + 0.025, -0.02, 0.04);
    } else {
      pen.limb(look.timber, 0.05, [0, 0], [0.5, -0.3]);
      pen.poly(look.red, [[0.46, -0.32], [0.98, -0.7], [0.72, -0.86], [0.8, -1.12], [0.3, -0.76]], 0.03);
    }
  } else if (kind < 0.75) {
    pen.form(dark, (c) => {
      c.moveTo(-0.42, 0.6);
      c.lineTo(-0.42, 0.1);
      c.arc(0, 0.1, 0.42, Math.PI, TAU);
      c.lineTo(0.42, 0.6);
    }, 0.04);
    if (found) pen.at(-0.05, 0.6, 0.86, (p) => drawMouse(p, look, look.metal));
  } else {
    pen.box(dark, -0.6, -0.36, 1.2, 0.72, 0.03, 0.03);
    if (found) {
      pen.ball(look.gold, 0.28, 0, 0.17, 0.17, 0, 0.03);
      pen.disc(dark, 0.28, 0, 0.08);
      pen.limb(look.gold, 0.08, [0.1, 0], [-0.4, 0]);
      for (const x of [-0.36, -0.22]) pen.limb(look.gold, 0.07, [x, 0], [x, 0.16]);
    }
    pen.poly(light, [[-0.68, 0.5], [0.5, 0.38], [0.62, 0.98], [-0.54, 1.08]], 0.03);
  }
}

/** A hole behind boards, about one unit around (0, 0), and somebody who looks out */
function drawBoards(pen: Pen, look: Look, who: number, tone: number, found: boolean) {
  pen.poly(lerpColor(look.ink, look.stone, 0.12), [[-0.92, 0.5], [-0.98, -0.1], [-0.7, -0.14], [-0.72, -0.62], [-0.1, -0.66], [-0.08, -0.8], [0.62, -0.78], [0.64, -0.42], [0.98, -0.38], [0.94, 0.28], [0.7, 0.3], [0.68, 0.7], [-0.3, 0.74], [-0.32, 0.52]], 0.04);
  if (found) for (const [x, y, r] of who < 0.5 ? [[-0.16, -0.08, 0.13], [0.2, -0.08, 0.13]] : [[-0.5, -0.1, 0.08], [-0.28, -0.1, 0.08], [0.24, -0.06, 0.1], [0.5, -0.06, 0.1]]) {
    pen.disc(look.flame, x, y, r);
    pen.disc(look.ink, x + 0.02, y, r * 0.36, r * 0.8);
  }
  for (const [x, y, w, turn] of [[0, -0.48, 2.1, 0.09 - tone * 0.1], [0.02, 0.32, 2.15, -0.1 + tone * 0.16], [0.05, 0.02, 2.3, 0.62]].slice(0, found ? 2 : 3)) {
    pen.at(x, y, 1, (p) => {
      p.poly(lerpColor(look.timber, look.pale, 0.12), [[-w / 2, -0.13], [w / 2 - 0.04, -0.13], [w / 2 + 0.03, -0.03], [w / 2 - 0.03, 0.04], [w / 2, 0.13], [-w / 2 + 0.03, 0.13], [-w / 2 - 0.03, 0.02]], 0.03);
      p.line(lerpColor(look.timber, look.ink, 0.3), 0.024, [-w * 0.36, -0.03], [0, 0.03], [w * 0.34, -0.01]);
      for (const s of [-1, 1]) p.disc(look.metal, s * (w / 2 - 0.14), 0, 0.045);
    }, turn);
  }
}

/** A hanging with a crowned beast. Somebody hides behind it, but not well. */
function drawTapestry(pen: Pen, look: Look, who: number, tone: number, found: boolean) {
  const cloth = pick([look.red, look.blue, look.green], who);
  const trim = contrastingColor(cloth, [look.gold, look.pale], 1.6);
  if (found) for (const s of [-1, 1]) pen.blob(look.timber, [[s * 0.2 - 0.12, 1.06], [s * 0.2 - 0.12, 0.8], [s * 0.2 + 0.1, 0.8], [s * 0.2 + 0.12, 0.94], [s * 0.2 + s * 0.24, 1.0], [s * 0.2 + s * 0.24, 1.07]], 0.03);
  pen.form(cloth, (c) => {
    c.moveTo(-0.72, -0.9);
    c.lineTo(0.72, -0.9);
    c.bezierCurveTo(0.66, -0.3, found ? 0.9 : 0.74, 0.3, 0.7, 0.9);
    for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.7 - (i + 0.5) * 0.35, 1.04, 0.7 - (i + 1) * 0.35, 0.9);
    c.bezierCurveTo(found ? -0.9 : -0.74, 0.3, -0.66, -0.3, -0.72, -0.9);
  }, 0.035);
  for (const y of [-0.74, 0.76]) pen.line(trim, 0.06, [-0.68, y], [0, y + 0.02], [0.68, y]);
  // Lion, upright
  pen.at(0, 0.02, 0.95, (p) => {
    p.line(trim, 0.07, [-0.24, 0.34], [-0.46, 0.2], [-0.4, -0.08], [-0.5, -0.2]);
    p.blob(trim, [[-0.26, 0.42], [-0.22, 0], [0, -0.26], [0.2, -0.1], [0.1, 0.24], [0.02, 0.4]], 0);
    for (const [a, b, d] of [[[0.12, -0.12], [0.36, -0.2], [0.44, -0.32]], [[0.1, 0.04], [0.34, 0.06], [0.44, -0.04]], [[-0.16, 0.36], [-0.22, 0.54], [-0.06, 0.58]], [[0, 0.34], [0.14, 0.46], [0.28, 0.56]]] as [Dot, Dot, Dot][]) p.line(trim, 0.09, a, b, d);
    for (let i = 0; i < 9; i++) p.disc(trim, 0.06 + Math.cos(i * 0.7) * 0.17, -0.33 + Math.sin(i * 0.7) * 0.17, 0.075);
    p.disc(cloth, 0.08, -0.33, 0.12);
    p.disc(trim, 0.09, -0.33, 0.095);
    p.disc(cloth, 0.11, -0.35, 0.022);
    p.poly(trim, [[-0.1, -0.52], [-0.12, -0.7], [-0.02, -0.6], [0.06, -0.72], [0.14, -0.6], [0.24, -0.7], [0.22, -0.52]], 0);
  }, 0, tone < 0.5);
  pen.limb(look.timber, 0.07, [-0.86, -0.92], [0.86, -0.92]);
  for (const s of [-1, 1]) pen.ball(look.gold, s * 0.9, -0.92, 0.075);
}

/** Shield over two swords, and perhaps a mouse on guard */
function drawArms(pen: Pen, look: Look, who: number, tone: number, found: boolean) {
  for (const s of [-1, 1]) pen.at(0, 0, 1, (p) => {
    p.poly(look.metal, [[-0.055, 0.6], [-0.055, -1.0], [0, -1.14], [0.055, -1.0], [0.055, 0.6]], 0.028);
    p.limb(look.gold, 0.07, [-0.2, 0.62], [0.2, 0.62]);
    p.limb(look.timber, 0.075, [0, 0.68], [0, 0.9]);
    p.ball(look.gold, 0, 0.98, 0.07);
  }, s * 0.86);
  const [one, two] = who < 0.34 ? [look.red, look.pale] : who < 0.67 ? [look.blue, look.gold] : [look.green, look.pale];
  const shield = (c: Ctx) => {
    c.moveTo(-0.5, -0.56);
    c.quadraticCurveTo(0, -0.7, 0.5, -0.56);
    c.bezierCurveTo(0.56, 0.1, 0.36, 0.5, 0, 0.74);
    c.bezierCurveTo(-0.36, 0.5, -0.56, 0.1, -0.5, -0.56);
  };
  pen.form(one, shield, 0.05);
  pen.clip(shield, () => {
    if (tone < 0.34) for (const [x, y] of [[-0.6, -0.8], [0, 0]]) pen.box(two, x, y, 0.6, 0.8, 0, 0);
    else if (tone < 0.67) for (const y of [-0.42, -0.06, 0.3]) pen.poly(two, [[-0.6, y + 0.24], [0, y], [0.6, y + 0.24], [0.6, y + 0.4], [0, y + 0.16], [-0.6, y + 0.4]], 0);
    else pen.poly(two, [[-0.64, -0.4], [-0.3, -0.76], [0.66, 0.32], [0.3, 0.72]], 0);
  });
  pen.ball(look.gold, 0, -0.02, 0.1);
  if (found) pen.at(0.04, -0.62, 0.5, (p) => drawMouse(p, look, look.metal, true), 0, who < 0.5);
}

const IVY: readonly Dot[] = [[0, 0], [-0.4, 0.16], [-0.62, -0.22], [-0.36, -0.42], [-0.42, -0.82], [-0.14, -0.72], [0, -1.12], [0.14, -0.72], [0.42, -0.82], [0.36, -0.42], [0.62, -0.22], [0.4, 0.16]];

/** Climbs `long` units up from (0, 0). */
function drawIvy(pen: Pen, look: Look, long: number, size: number, roll: number) {
  const ribs = sweep(Array.from({ length: 6 }, (_, i): Stop => [Math.sin(i * 1.7 + roll * 9) * 0.035, (-i / 5) * long, 0.01]));
  pen.limb(lerpColor(look.timber, look.green, 0.4), 0.006, ...Array.from({ length: 12 }, (_, i) => onBody(ribs, i / 11, 0)));
  const count = Math.round((long / size) * 2.6);
  for (let i = 0; i < count; i++) {
    const t = (i + 0.5) / count;
    const jitter = mod(roll * 7 + i * 0.618, 1);
    const side = i % 2 ? 1 : -1;
    const [x, y] = onBody(ribs, t, side * (1.2 + jitter * 3.4) * (1.15 - t * 0.6));
    const leaf = lerpColor(look.green, jitter < 0.4 ? look.ink : look.gold, jitter < 0.4 ? 0.28 : jitter * 0.24);
    pen.at(x, y, size * (0.72 + jitter * 0.4) * (1.1 - t * 0.35), (p) => {
      p.poly(leaf, IVY, 0.07);
      p.line(lerpColor(leaf, look.pale, 0.42), 0.07, [0, 0], [0, -0.8]);
    }, side * (0.9 + jitter * 0.7));
  }
}

// ── The wall ────────────────────────────────────────────────────────────────

const CELL_X = 0.6;
const CELL_Y = 0.47;
/** Half the width and the height of the part of a room that no stone may hide */
const CORE_X = 0.212;
const CORE_Y = 0.3;
interface Opening {
  kind: 'hole' | 'arch' | 'patch';
  x: number;
  floor: number;
  scale: number;
  rand: Rand;
  /** Which secret waits here */
  secret: number;
  found: boolean;
}
interface Stone {
  x: number;
  y: number;
  w: number;
  h: number;
  tone: number;
  mark: number;
}

// scheme-mode: semantic — the wall is made of the lightest and the background colour, the rooms behind it get the strong colours
export const castleWallSecrets: PatternGenerator = {
  name: 'castle-wall-secrets',
  displayName: 'Castle Wall Secrets',
  description:
    'Thick castle walls of hewn stone, broken open here and there: a dragon in the cellar, a bored ghost, a knight asleep in his armour, a kitchen, knitting spiders, a prisoner with a spoon, hidden stairs, arrow slits, torches and ivy. Medieval fortress.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand, width, height } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stoneSize = getParam(options, paramDefs, 'stoneSize');
    const openings = getParam(options, paramDefs, 'openings');
    const secrets = getParam(options, paramDefs, 'secrets');
    const place = forkPlaces(rand);
    const short = Math.min(width, height);
    const unit = Math.max(short / getParam(options, paramDefs, 'granularity'), 78);
    const dealer = place(0);
    const [slideX, slideY] = rolls(dealer, 2);
    const deck = [...ROOMS];
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(dealer() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }

    const palette = readPalette(bg, fgColors);
    const { pale, ink, night, single, paint } = palette;
    const [red, gold, green, blue] = [paint(5, 0.4), paint(44, 0), paint(125, 0.6), paint(212, 0.8)];
    const stone = night ? lerpColor(lerpColor(bg, pale, single ? 0.24 : 0.42), blue, single ? 0 : 0.14) : lerpColor(lerpColor(pale, gold, single ? 0 : 0.12), ink, 0.17);
    const look: Look = {
      ...palette,
      stone,
      mortar: lerpColor(stone, ink, 0.52),
      gold,
      red,
      green: contrastingColor(stone, [green, lerpColor(green, ink, 0.4), ink], 1.7),
      blue,
      timber: single ? lerpColor(ink, pale, 0.4) : lerpColor(lerpColor(red, gold, 0.5), ink, 0.45),
      metal: lerpColor(lerpColor(ink, pale, 0.58), blue, single ? 0 : 0.12),
      flame: single ? lerpColor(ink, pale, 0.85) : gold,
    };

    ctx.fillStyle = look.mortar;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const pen = new Pen(ctx, ink, unit, 0.0034);

    // Courses in three heights that repeat
    const heights = [0.15, 0.122, 0.17].map((h) => h * stoneSize);
    const period = heights[0] + heights[1] + heights[2];
    const bandTop = (band: number) => Math.floor(band / 3) * period + heights.slice(0, mod(band, 3)).reduce((sum, h) => sum + h, 0) + (slideY - 0.5) * 0.1;
    const bandOf = (y: number) => {
      let band = Math.floor((y - 0.05) / period) * 3 - 1;
      while (bandTop(band + 1) <= y) band++;
      return band;
    };

    const cells = new Map<string, Opening>();
    const cellAt = (i: number, j: number): Opening => {
      const key = `${i},${j}`;
      const known = cells.get(key);
      if (known) return known;
      const own = place(1, i, j);
      const [open, kind, dx, dy, found] = rolls(own, 5);
      // Steps of 1 and 5 through the thirteen rooms keep the same secret at least three rooms apart.
      const secret = mod(i + j * 5, deck.length);
      const y = (j + 0.72 + (dy - 0.5) * 0.12) * CELL_Y;
      const cell: Opening = {
        kind: open > openings ? 'patch' : kind < 0.24 ? 'arch' : 'hole',
        x: (i + mod(j, 2) / 2 + (slideX - 0.5) + (dx - 0.5) * 0.12) * CELL_X,
        floor: bandTop(bandOf(y) + 1),
        scale: 0.335,
        rand: own,
        secret,
        found: found < secrets,
      };
      cells.set(key, cell);
      return cell;
    };
    const near: Opening[] = [];
    for (let j = Math.floor(-halfY / CELL_Y) - 2; j * CELL_Y < halfY + CELL_Y; j++) for (let i = Math.floor(-halfX / CELL_X) - 2; i * CELL_X < halfX + CELL_X * 2; i++) near.push(cellAt(i, j));

    const isInside = (hole: Opening, x: number, y: number) => y < hole.floor && ((Math.abs(x - hole.x) / 0.25) ** 2.6 + (Math.abs(y - hole.floor + 0.165) / 0.205) ** 2.6 < 1);

    // Hewn blocks: large ones, pairs of courses and small rubble
    const stones: Stone[] = [];
    const pitch = 0.215 * stoneSize;
    for (let band = bandOf(-halfY) - 1; bandTop(band) < halfY; band++) {
      const [top, tall] = [bandTop(band), bandTop(band + 1) - bandTop(band)];
      const edge = (i: number) => (i + (rolls(place(2, band, i), 1)[0] - 0.5) * 0.5) * pitch;
      for (let i = Math.floor(-halfX / pitch) - 2; i * pitch < halfX + pitch; i++) {
        const [x0, x1] = [edge(i), edge(i + 1)];
        const [kind, u, v, ...rest] = rolls(place(3, band, i), 15);
        const add = (x: number, y: number, w: number, h: number, n: number) => stones.push({ x, y, w, h, tone: rest[n * 2], mark: rest[n * 2 + 1] });
        const w = x1 - x0;
        if (kind < 0.36) add(x0, top, w, tall, 0);
        else if (kind < 0.82) {
          const cut = 0.42 + v * 0.16;
          const split = 0.36 + u * 0.28;
          add(x0, top, w * split, tall * cut, 0);
          add(x0 + w * split, top, w * (1 - split), tall * cut, 1);
          if (v < 0.5) add(x0, top + tall * cut, w, tall * (1 - cut), 2);
          else {
            add(x0, top + tall * cut, w * (1 - split), tall * (1 - cut), 2);
            add(x0 + w * (1 - split), top + tall * cut, w * split, tall * (1 - cut), 3);
          }
        } else for (let k = 0; k < 6; k++) add(x0 + ((k % 2) * w) / 2 + (k % 2 ? 0.012 : 0) * (u - 0.5), top + (Math.floor(k / 2) * tall) / 3, w / 2, tall / 3, k);
      }
    }
    const holes = near.filter((cell) => cell.kind === 'hole');
    const removed = new Map<Opening, Stone[]>(holes.map((hole) => [hole, []]));
    const rim = new Map<Opening, Stone[]>(holes.map((hole) => [hole, []]));
    const kept: Stone[] = [];
    for (const block of stones) {
      const [cx, cy] = [block.x + block.w / 2, block.y + block.h / 2];
      let gone = false;
      for (const hole of holes) {
        if (Math.abs(cx - hole.x) > 0.5 || Math.abs(cy - hole.floor + 0.17) > 0.42) continue;
        if (isInside(hole, cx, cy)) {
          removed.get(hole)!.push(block);
          gone = true;
          break;
        }
        // A stone that would hide the secret is broken off.
        const [side, top] = [cx < hole.x ? hole.x - CORE_X : hole.x + CORE_X, hole.floor - CORE_Y];
        const overlaps = block.x < hole.x + CORE_X && block.x + block.w > hole.x - CORE_X && block.y + block.h > top && block.y < hole.floor - 0.01;
        if (overlaps) {
          const [x, y, right, bottom] = [block.x, block.y, block.x + block.w, block.y + block.h];
          if (cy < top) {
            removed.get(hole)!.push({ ...block, y: top, h: bottom - top });
            block.h = top - y;
          } else if (cx < hole.x) {
            removed.get(hole)!.push({ ...block, x: side, w: right - side });
            block.w = Math.max(0.02, side - x);
          } else {
            removed.get(hole)!.push({ ...block, w: side - x });
            block.x = Math.min(right - 0.02, side);
            block.w = right - block.x;
          }
        }
        rim.get(hole)!.push(block);
      }
      if (!gone) kept.push(block);
    }

    const roomWalls = palette.brights;
    const furnish = (cell: Opening, scale: number, wallRoll: number, draw: (room: Room) => void, x = cell.x, y = cell.floor) => {
      const base = pick(roomWalls, wallRoll);
      const wall = single ? lerpColor(ink, pale, night ? 0.66 : 0.52) : night ? lerpColor(lerpColor(base, ink, 0.45), look.flame, 0.1) : lerpColor(lerpColor(base, pale, 0.56), look.flame, 0.12);
      const others = withoutColor(palette.brights, base);
      const a = contrastingColor(wall, [pick(others, mod(wallRoll * 7, 1)), ...others, pale, ink], 1.6);
      const b = contrastingColor(wall, [...withoutColor(others, a), pale, ink], 1.4);
      pen.at(x, y, scale, (p) => {
        p.disc(wall, 0, -0.5, 1.3);
        for (const [r, by] of [[0.8, 0.16], [0.55, 0.3]]) p.disc(lerpColor(wall, look.flame, night ? by * 0.8 : by), 0, -0.55, r);
        const joint = lerpColor(wall, ink, 0.2);
        for (let row = 1; row < 7; row++) for (let k = -3; k < 4; k++) if ((row * 5 + k * 3 + 30) % 4) p.line(joint, 0.007, [k * 0.26 + (row % 2) * 0.13 - 0.09, -row * 0.17], [k * 0.26 + (row % 2) * 0.13 + 0.1, -row * 0.17]);
        const floor = lerpColor(look.stone, ink, 0.28);
        p.box(floor, -1.2, -0.012, 2.4, 0.3, 0, 0.006);
        draw({ pen: p, look, wall, a, b, rand: cell.rand });
      }, 0, false, 0.0085);
    };

    for (const hole of holes) {
      const gap = removed.get(hole)!;
      if (gap.length === 0) continue;
      const [wallRoll, rubble] = rolls(hole.rand, 2);
      ctx.save();
      ctx.beginPath();
      for (const { x, y, w, h } of gap) ctx.rect(x - 0.008, y - 0.008, w + 0.016, h + 0.016);
      ctx.clip();
      furnish(hole, hole.scale, wallRoll, hole.found ? deck[hole.secret] : PLAIN_ROOMS[hole.secret % 3]);
      // The thickness of the wall, from its far side to the front
      const layers = 5;
      for (let k = layers; k >= 0; k--) {
        const s = 1 - k * 0.022;
        ctx.fillStyle = lerpColor(look.stone, ink, k === layers ? 0.72 : 0.3 + k * 0.07);
        for (const { x, y, w, h } of rim.get(hole)!) {
          if (y >= hole.floor - 0.01) continue;
          ctx.fillRect(hole.x + (x - hole.x) * s, hole.floor - 0.17 + (y - hole.floor + 0.17) * s, w * s, h * s);
        }
      }
      ctx.restore();
      hole.rand = place(4, Math.round(hole.x * 1000), Math.round(rubble * 1000));
    }

    const small = unit < 200;
    for (const { x, y, w, h, tone, mark } of kept) {
      if (x > halfX + 0.05 || x + w < -halfX - 0.05 || y > halfY + 0.05 || y + h < -halfY - 0.05) continue;
      const joint = 0.0045;
      const color = tone < 0.12 ? lerpColor(look.stone, blue, 0.16) : tone < 0.24 ? lerpColor(look.stone, gold, 0.16) : lerpColor(look.stone, tone < 0.62 ? pale : ink, tone < 0.62 ? (0.62 - tone) * 0.55 : (tone - 0.62) * 0.36);
      const [bx, by, bw, bh] = [x + joint, y + joint, w - joint * 2, h - joint * 2];
      const r = Math.min(bw, bh) * 0.12;
      ctx.fillStyle = lerpColor(color, ink, 0.3);
      ctx.beginPath();
      ctx.roundRect(bx, by, bw, bh, r);
      ctx.fill();
      ctx.fillStyle = lerpColor(color, pale, 0.42);
      ctx.beginPath();
      ctx.roundRect(bx, by, bw - 0.004, bh - 0.004, r);
      ctx.fill();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.roundRect(bx + 0.004, by + 0.004, bw - 0.008, bh - 0.008, r);
      ctx.fill();
      if (small && mark > 0.4) continue;
      // Marks of the chisel
      const chip = lerpColor(color, mark < 0.5 ? ink : pale, 0.24);
      const count = Math.max(1, Math.round(bw * bh * 260));
      for (let i = 0; i < count; i++) {
        const [u, v] = [mod(mark * 13 + i * 0.618, 1), mod(mark * 29 + i * 0.382 * 1.7, 1)];
        const [px, py] = [bx + bw * (0.14 + u * 0.66), by + bh * (0.2 + v * 0.55)];
        pen.line(chip, 0.0032, [px, py + 0.012], [px + 0.01, py]);
      }
    }

    // Warm light on the stones around each opening
    for (const hole of holes) {
      const glow = ctx.createRadialGradient(hole.x, hole.floor - 0.16, 0.16, hole.x, hole.floor - 0.16, 0.42);
      glow.addColorStop(0, withAlpha(look.flame, night ? 0.3 : 0.2));
      glow.addColorStop(1, withAlpha(look.flame, 0));
      ctx.save();
      ctx.beginPath();
      ctx.rect(hole.x - 0.45, hole.floor - 0.6, 0.9, 0.9);
      for (const { x, y, w, h } of removed.get(hole)!) {
        ctx.moveTo(x, y);
        ctx.lineTo(x, y + h);
        ctx.lineTo(x + w, y + h);
        ctx.lineTo(x + w, y);
        ctx.closePath();
      }
      ctx.clip();
      ctx.fillStyle = glow;
      ctx.fillRect(hole.x - 0.45, hole.floor - 0.6, 0.9, 0.9);
      ctx.restore();
    }

    // Arched windows and old holes that someone has bricked up
    const lightStone = lerpColor(look.stone, pale, 0.5);
    for (const cell of near) {
      if (cell.kind === 'hole' || Math.abs(cell.x) > halfX + 0.4) continue;
      const [who, wallRoll, tilt] = rolls(cell.rand, 3);
      const [x, y] = [cell.x, cell.floor - 0.02];
      if (cell.kind === 'arch') {
        const [r, spring] = [0.098, y - 0.16];
        const shape = (grow: number) => (c: Ctx) => {
          c.moveTo(x - r - grow, y);
          c.lineTo(x - r - grow, spring);
          c.arc(x, spring, r + grow, Math.PI, TAU);
          c.lineTo(x + r + grow, y);
          c.closePath();
        };
        for (let i = 0; i < 9; i++) {
          const [a, b] = [Math.PI + (i / 9) * Math.PI, Math.PI + ((i + 1) / 9) * Math.PI];
          const out = r + (i === 4 ? 0.075 : 0.052);
          pen.poly(i % 2 ? lightStone : lerpColor(look.stone, pale, 0.2), [[x + Math.cos(a) * r, spring + Math.sin(a) * r], [x + Math.cos(a) * out, spring + Math.sin(a) * out], [x + Math.cos(b) * out, spring + Math.sin(b) * out], [x + Math.cos(b) * r, spring + Math.sin(b) * r]]);
        }
        for (const side of [-1, 1]) for (let k = 0; k < 3; k++) {
          const wide = k % 2 ? 0.044 : 0.062;
          pen.box(k % 2 ? lightStone : lerpColor(look.stone, pale, 0.2), side < 0 ? x - r - wide : x + r, y - (k + 1) * 0.0533, wide, 0.0533, 0.003);
        }
        pen.form(lerpColor(look.stone, ink, 0.6), shape(0.002));
        ctx.save();
        ctx.beginPath();
        shape(-0.014)(ctx);
        ctx.clip();
        furnish(cell, 0.25, wallRoll, (room) => drawAtWindow(room, cell.found ? who : who < 0.5 ? 0.5 : 0.3), x, y);
        ctx.restore();
        pen.box(lightStone, x - r - 0.07, y - 0.004, r * 2 + 0.14, 0.03, 0.004);
        if (cell.found && who >= 0.8) pen.at(x + 0.02, y, 0.25, (p) => drawPlait(p, look, 6), 0, false, 0.014);
      } else if (cell.secret % 4 > 0) {
        const cover = [drawBoards, drawTapestry, drawArms][(cell.secret % 4) - 1];
        pen.at(x, y - 0.14, 0.15, (p) => cover(p, look, who, wallRoll, cell.found), (tilt - 0.5) * 0.08);
      } else {
        // Brick instead of stone, laid by someone in a hurry
        const brick = single ? lerpColor(look.stone, night ? pale : ink, 0.34) : contrastingColor(look.stone, [lerpColor(red, stone, 0.3), lerpColor(red, ink, 0.3), ink], 1.25);
        const [bw, bh] = [0.058, 0.026];
        const wall: [Dot, number][] = [];
        for (let row = -5; row < 5; row++) for (let k = -4; k < 5; k++) {
          const tone = mod(tilt * 11 + row * 0.37 + k * 0.618, 1);
          const [bx, by] = [(k + mod(row, 2) / 2) * bw, row * bh];
          if ((bx / 0.19) ** 2 + (by / 0.13) ** 2 < 0.82 + tone * 0.3) wall.push([[bx, by], tone]);
        }
        ctx.save();
        ctx.translate(x, y - 0.13);
        ctx.rotate((tilt - 0.5) * 0.1);
        ctx.fillStyle = look.mortar;
        for (const [[bx, by]] of wall) ctx.fillRect(bx - bw / 2 - 0.008, by - bh / 2 - 0.008, bw + 0.016, bh + 0.016);
        for (const [[bx, by], tone] of wall) pen.box(lerpColor(brick, tone < 0.5 ? pale : ink, tone < 0.5 ? tone * 0.36 : (tone - 0.5) * 0.4), bx - bw / 2 + 0.002, by - bh / 2 + 0.002, bw - 0.004, bh - 0.004, 0.003, 0.0012);
        ctx.restore();
        pen.at(x, y - 0.13, 0.085, (p) => drawSmallSecret(p, look, 0.6 + who * 0.4, tilt, cell.found));
      }
    }

    // Between the openings: slits, torches, ivy
    for (const cell of near) {
      const own = place(5, Math.round(cell.x * 997), Math.round(cell.floor * 997));
      const [kind, which, tone, up, found] = rolls(own, 5);
      const [x, y] = [cell.x + CELL_X / 2, cell.floor - 0.12];
      if (kind < 0.36) pen.at(x, y - 0.02 + up * 0.05, 0.075, (p) => drawTorch(p, look), 0, false, 0.03);
      else if (kind < 0.62) pen.at(x, y + up * 0.06, 0.068, (p) => drawSmallSecret(p, look, which, tone, found < secrets));
      else if (kind < 0.9) pen.at(x, cell.floor + 0.03, 1, (p) => drawIvy(p, look, 0.34 + up * 0.1, small ? 0.048 : 0.036, tone));
    }
    ctx.restore();
  },
};
