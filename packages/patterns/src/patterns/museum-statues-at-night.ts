import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hallSize', label: 'Hall Size', min: 0.85, max: 1.12, step: 0.01, defaultValue: 1 },
  { type: 'slider', key: 'mischief', label: 'Mischief', min: 0.5, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'torchlight', label: 'Torchlight', min: 0.4, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 1 }),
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
  marble: string;
  shade: string;
  line: string;
  vein: string;
  wall: string;
  gold: string;
  red: string;
  green: string;
  blue: string;
  beam: string;
  wood: string;
}

// ── Marble people. One unit high, feet on y = 0, facing right. ──────────────

interface Dress {
  /** Height at which the robe ends */
  hem?: number;
  hair?: 'curls' | 'bun' | 'wreath';
  beard?: boolean;
  phones?: boolean;
  mood?: 'smile' | 'laugh' | 'hush';
  tilt?: number;
  /** Arms that broke off long ago */
  armless?: boolean;
  roll?: number;
}

function drawMarbleHead(pen: Pen, look: Look, { hair = 'curls', beard, phones, mood = 'smile' }: Dress) {
  const { marble, shade, line } = look;
  if (hair === 'bun') pen.ball(shade, -0.11, -0.05, 0.05);
  pen.blob(marble, [[0.07, -0.05], [0.115, 0.022], [0.075, 0.034]]);
  pen.ball(marble, 0, 0, 0.088, 0.1);
  pen.blob(marble, [[0.05, -0.055], [0.106, 0.018], [0.05, 0.03]], 0);
  if (beard) {
    for (const [x, y, r] of [[-0.03, 0.08, 0.04], [0.02, 0.12, 0.045], [0.065, 0.085, 0.036], [0.05, 0.155, 0.032]]) pen.ball(shade, x, y, r);
    pen.blob(marble, [[0.02, 0.0], [0.08, 0.02], [0.07, 0.055], [0.01, 0.05]], 0);
  }
  for (const [x, y, r] of [[-0.086, 0.035, 0.032], [-0.1, -0.02, 0.036], [-0.082, -0.075, 0.04], [-0.035, -0.105, 0.04], [0.02, -0.11, 0.036], [0.062, -0.085, 0.03]]) {
    pen.ball(shade, x, y, r);
    pen.line(line, 0.008, [x - r * 0.4, y + r * 0.1], [x, y - r * 0.36], [x + r * 0.3, y + r * 0.1]);
  }
  if (hair === 'wreath') for (let i = 0; i < 6; i++) pen.ball(marble, -0.09 + i * 0.032, -0.03 - i * 0.011, 0.024, 0.013, -0.9 + i * 0.1);
  if (phones) {
    pen.line(pen.dark(look.red), 0.032, [-0.045, 0.0], [-0.075, -0.12], [0.0, -0.165], [0.05, -0.12]);
    pen.line(look.red, 0.02, [-0.045, 0.0], [-0.075, -0.12], [0.0, -0.165], [0.05, -0.12]);
    pen.ball(look.red, -0.045, 0.01, 0.034, 0.044);
  }
  // Blank eyes, as sculptors left them
  pen.ball(lerpColor(marble, look.pale, 0.6), 0.044, -0.008, 0.017, 0.012, 0, 0.0055);
  pen.line(line, 0.009, [0.022, -0.034], [0.046, -0.042], [0.07, -0.032]);
  if (mood === 'laugh') pen.blob(line, [[0.022, 0.048], [0.076, 0.042], [0.06, 0.078], [0.036, 0.078]], 0);
  else if (mood === 'hush') pen.disc(line, 0.062, 0.056, 0.011);
  else if (!beard) pen.line(line, 0.01, [0.026, 0.05], [0.052, 0.058], [0.074, 0.044]);
}

function drawMarble(pen: Pen, look: Look, pose: Pose, dress: Dress = {}) {
  const { marble, shade, line, vein } = look;
  const { hem = -0.05, armless = false, tilt = 0, roll = 0.4 } = dress;
  const { hip, neck, legs, arms } = pose;
  const shoulder: Dot = [neck[0], neck[1] + 0.055];
  const arm = ([elbow, hand]: readonly [Dot, Dot], color: string) => {
    if (armless) {
      const stump: Dot = [mix(shoulder[0], elbow[0], 0.55), mix(shoulder[1], elbow[1], 0.55)];
      pen.limb(color, 0.062, shoulder, stump);
      pen.ball(lerpColor(color, look.pale, 0.6), stump[0], stump[1] + 0.014, 0.027, 0.018);
      return;
    }
    pen.ball(color, hand[0], hand[1], 0.034);
    pen.limb(color, 0.055, shoulder, elbow, hand);
  };
  arm(arms[0], shade);
  legs.forEach(([knee, foot], i) => {
    const color = i ? marble : shade;
    pen.blob(color, [[foot[0] - 0.04, foot[1] - 0.03], [foot[0] + 0.02, foot[1] - 0.036], [foot[0] + 0.1, foot[1] + 0.012], [foot[0] + 0.085, foot[1] + 0.03], [foot[0] - 0.04, foot[1] + 0.03]]);
    pen.limb(color, 0.062, hip, knee, [foot[0], foot[1] - 0.03]);
  });
  const [dx, dy] = [neck[0] - hip[0], neck[1] - hip[1]];
  const long = Math.hypot(dx, dy) || 1;
  const across = (t: number, by: number): Dot => [hip[0] + dx * t - (dy / long) * by, hip[1] + dy * t + (dx / long) * by];
  // The long robe follows both legs.
  const seated = Math.abs(legs[1][0][1] - hip[1]) < 0.09;
  const feet = [legs[0][1][0], legs[1][1][0]];
  const [back, front] = [Math.min(...feet) - 0.07, Math.max(...feet) + 0.06];
  const knees = Math.max(legs[0][0][0], legs[1][0][0]);
  const skirt: Dot[] = seated
    ? [across(0.16, 0.08), across(0.16, -0.08), [hip[0] - 0.12, hip[1] + 0.05], [knees - 0.06, hip[1] + 0.09], [back - 0.02, hem], [front, hem], [knees + 0.06, hip[1] + 0.02], [knees, hip[1] - 0.075]]
    : [across(0.16, 0.075), across(0.16, -0.075), across(-0.06, -0.09), [mix(hip[0] - 0.1, back, 0.6), mix(hip[1], hem, 0.6)], [back, hem], [(back + front) / 2, hem + 0.018], [front, hem], [mix(hip[0] + 0.1, front, 0.6), mix(hip[1], hem, 0.6)], across(-0.06, 0.09)];
  pen.blob(marble, skirt);
  pen.clip((c) => through(c, skirt, true), () => {
    const folds = 7;
    for (let i = 0; i < folds; i++) {
      const t = (i + 0.5) / folds;
      const top: Dot = seated ? [mix(hip[0] - 0.02, knees, t), hip[1] - 0.05 + 0.03 * t] : [hip[0] + (t - 0.5) * 0.15, hip[1] - 0.03];
      const end: Dot = [mix(back, front, t), hem + 0.01];
      const bow: Dot = seated ? [mix(knees - 0.1, knees + 0.02, t), mix(hip[1], hem, 0.35)] : [mix(top[0], end[0], 0.45) + 0.02 * Math.sin(i * 2.1 + roll * 6), mix(hip[1], hem, 0.55)];
      pen.line(i % 2 ? shade : line, i % 2 ? 0.026 : 0.009, top, bow, end);
    }
    pen.line(vein, 0.007, [back, hem - 0.16], [mix(back, front, 0.3), hem - 0.2], [mix(back, front, 0.45), hem - 0.12], [front, hem - 0.19]);
  });
  pen.limb(marble, 0.05, neck, [neck[0] + 0.012, neck[1] - 0.05]);
  pen.blob(marble, [across(0.08, 0.075), across(0.08, -0.075), across(0.5, -0.084), across(0.92, -0.086), across(1.01, -0.03), across(1.01, 0.03), across(0.92, 0.086), across(0.5, 0.08)]);
  // Drapery from the shoulder across the chest, and a girdle
  pen.blob(shade, [across(0.98, -0.075), across(0.94, -0.02), across(0.55, 0.05), across(0.2, 0.082), across(0.12, 0.05), across(0.42, -0.02), across(0.78, -0.08)], 0.008);
  for (const k of [-0.022, 0.012]) pen.line(line, 0.008, across(0.9, -0.05 + k), across(0.52, 0.012 + k), across(0.2, 0.06 + k * 0.6));
  pen.line(line, 0.016, across(0.14, 0.078), across(0.12, 0), across(0.14, -0.078));
  pen.line(vein, 0.006, across(0.84, 0.05), across(0.7, 0.066), across(0.6, 0.04));
  pen.at(neck[0] + 0.022, neck[1] - 0.122, 1, (p) => drawMarbleHead(p, look, dress), tilt);
  arm(arms[1], marble);
}

/** Block under a statue, 0.36 high and centred on x = 0. Someone who left has left traces. */
function drawPlinth(pen: Pen, look: Look, empty: boolean, tint: string) {
  const stone = lerpColor(look.marble, tint, 0.24);
  pen.box(stone, -0.23, -0.05, 0.46, 0.05, 0.006);
  pen.box(stone, -0.19, -0.3, 0.38, 0.25, 0);
  pen.box(lerpColor(stone, look.ink, 0.22), -0.15, -0.26, 0.3, 0.17, 0.004, 0.006);
  pen.box(look.gold, -0.07, -0.21, 0.14, 0.07, 0.008, 0.006);
  pen.box(stone, -0.23, -0.35, 0.46, 0.055, 0.008);
  pen.line(lerpColor(stone, look.pale, 0.7), 0.008, [-0.21, -0.338], [0.2, -0.338]);
  if (!empty) return;
  // Clean footprints in the dust, a chip and a warning-free cushion of cobweb
  pen.ball(lerpColor(stone, look.pale, 0.5), 0, -0.355, 0.16, 0.022, 0, 0.004);
  for (const x of [-0.05, 0.05]) pen.ball(look.line, x, -0.355, 0.034, 0.01, 0, 0);
  for (const [x, r] of [[-0.29, 0.02], [0.27, 0.026], [0.31, 0.015]]) pen.poly(stone, [[x - r, 0], [x - r * 0.4, -r * 1.5], [x + r, -r * 0.8], [x + r * 1.2, 0]]);
}

// ── What they do when nobody looks ──────────────────────────────────────────

type Act = (pen: Pen, look: Look, roll: number) => void;

const vase = (pen: Pen, look: Look, x: number, y: number, s: number, color: string) => {
  pen.blob(color, [[x - s * 0.18, y], [x - s * 0.42, y - s * 0.5], [x - s * 0.16, y - s * 0.86], [x + s * 0.16, y - s * 0.86], [x + s * 0.42, y - s * 0.5], [x + s * 0.18, y]]);
  pen.box(color, x - s * 0.24, y - s * 1.02, s * 0.48, s * 0.16, s * 0.05);
  pen.line(look.ink, s * 0.07, [x - s * 0.36, y - s * 0.52], [x - s * 0.12, y - s * 0.42], [x + s * 0.12, y - s * 0.52], [x + s * 0.36, y - s * 0.42]);
};

const bowls: Act = (pen, look) => {
  for (const [x, y] of [[0.42, -0.02], [0.52, 0], [0.62, -0.02], [0.47, 0.03], [0.57, 0.03]]) {
    pen.blob(look.pale, [[x - 0.028, y], [x - 0.036, y - 0.06], [x - 0.012, y - 0.12], [x - 0.018, y - 0.155], [x, y - 0.175], [x + 0.018, y - 0.155], [x + 0.012, y - 0.12], [x + 0.036, y - 0.06], [x + 0.028, y]]);
    pen.line(look.red, 0.013, [x - 0.012, y - 0.125], [x + 0.012, y - 0.125]);
  }
  drawMarble(pen, look, { hip: [-0.16, -0.4], neck: [0.02, -0.64], legs: [[[0.02, -0.26], [0.06, -0.03]], [[-0.24, -0.22], [-0.4, -0.05]]], arms: [[[-0.2, -0.62], [-0.32, -0.76]], [[0.1, -0.44], [0.2, -0.28]]] }, { hem: -0.22, hair: 'wreath', tilt: 0.12, mood: 'laugh' });
  pen.ball(look.red, 0.27, -0.09, 0.085);
  for (const [x, y] of [[0.25, -0.12], [0.285, -0.115], [0.27, -0.085]]) pen.disc(look.ink, x, y, 0.011);
  for (const y of [-0.13, -0.06]) pen.line(withAlpha(look.pale, 0.6), 0.009, [0.09, y], [0.16, y]);
};

const paints: Act = (pen, look, roll) => {
  // A portrait of the person who does not paint, by the one who usually sits still
  pen.limb(look.wood, 0.024, [0.3, 0], [0.42, -0.86]);
  pen.limb(look.wood, 0.024, [0.62, 0], [0.48, -0.86]);
  pen.box(look.pale, 0.25, -0.74, 0.4, 0.42, 0.008);
  pen.disc(look.blue, 0.45, -0.53, 0.15);
  pen.at(0.45, -0.42, 0.9, (p) => {
    p.blob(look.red, [[-0.1, 0.08], [-0.08, -0.02], [0.08, -0.02], [0.1, 0.08]], 0.006);
    p.at(0, -0.1, 0.8, (h) => drawMarbleHead(h, look, { hair: 'bun' }), 0, true, 0.01);
  });
  pen.box(look.wood, 0.24, -0.31, 0.42, 0.03, 0.004);
  drawMarble(pen, look, { ...STAND, arms: [[[0.1, -0.56], [0.12, -0.46]], [[0.12, -0.6], [0.24, -0.64]]] }, { hair: 'bun', roll });
  pen.line(look.wood, 0.016, [0.2, -0.62], [0.33, -0.67]);
  pen.ball(look.red, 0.335, -0.672, 0.018, 0.012);
  pen.blob(look.wood, [[0.03, -0.45], [0.12, -0.51], [0.22, -0.47], [0.2, -0.4], [0.08, -0.39]]);
  for (const [i, c] of [look.red, look.gold, look.blue].entries()) pen.disc(c, 0.08 + i * 0.045, -0.44 - (i % 2) * 0.02, 0.014);
};

const skates: Act = (pen, look, roll) => {
  pen.limb(look.red, 0.036, [-0.3, -0.1], [-0.2, -0.075], [0.22, -0.075], [0.32, -0.1]);
  for (const x of [-0.17, 0.19]) {
    pen.ball(look.gold, x, -0.032, 0.034);
    pen.disc(look.ink, x, -0.032, 0.011);
  }
  pen.at(0, -0.09, 0.94, (p) => {
    p.blob(look.shade, [[-0.05, -0.7], [-0.2, -0.72], [-0.42, -0.62], [-0.52, -0.66], [-0.46, -0.52], [-0.24, -0.5], [-0.06, -0.54]]);
    drawMarble(p, look, { hip: [-0.03, -0.38], neck: [0.03, -0.68], legs: [[[0.16, -0.24], [0.17, -0.03]], [[-0.04, -0.2], [-0.16, -0.03]]], arms: [[[0.18, -0.6], [0.34, -0.64]], [[-0.14, -0.6], [-0.3, -0.7]]] }, { beard: true, hem: -0.1, roll, mood: 'laugh' });
  });
  for (const [y, x] of [[-0.3, -0.52], [-0.18, -0.48], [-0.06, -0.44]]) pen.line(withAlpha(look.pale, 0.7), 0.012, [x, y], [x - 0.13, y]);
};

const waltz: Act = (pen, look, roll) => {
  pen.at(0.2, 0, 0.98, (p) => drawMarble(p, look, { ...WALK, arms: [[[0.14, -0.7], [0.2, -0.86]], [[0.1, -0.58], [0.2, -0.56]]] }, { hair: 'bun', roll }), 0, true);
  pen.at(-0.17, 0, 1, (p) => drawMarble(p, look, { ...WALK, arms: [[[0.14, -0.7], [0.2, -0.86]], [[0.1, -0.56], [0.24, -0.52]]] }, { hair: 'wreath', roll: roll + 0.4 }));
  for (const [x, y] of [[-0.42, -0.94], [0.44, -0.86], [0.38, -1.04]]) {
    pen.ball(look.gold, x, y, 0.03, 0.022, -0.4, 0.006);
    pen.line(look.gold, 0.012, [x + 0.026, y - 0.004], [x + 0.026, y - 0.1], [x + 0.06, y - 0.08]);
  }
};

const reads: Act = (pen, look, roll) => {
  pen.box(lerpColor(look.marble, look.blue, 0.24), -0.22, -0.28, 0.36, 0.28, 0.01);
  drawMarble(pen, look, { ...SIT, arms: [[[0.12, -0.44], [0.24, -0.5]], [[0.04, -0.42], [0.2, -0.46]]] }, { beard: true, phones: true, roll, tilt: 0.14 });
  pen.poly(look.gold, [[0.17, -0.62], [0.28, -0.57], [0.4, -0.64], [0.42, -0.46], [0.29, -0.4], [0.18, -0.45]]);
  pen.poly(look.pale, [[0.19, -0.61], [0.285, -0.56], [0.38, -0.62], [0.395, -0.48], [0.29, -0.425], [0.2, -0.465]], 0.005);
  pen.disc(look.red, 0.24, -0.53, 0.02);
  pen.poly(look.blue, [[0.31, -0.48], [0.34, -0.54], [0.37, -0.51]], 0);
};

const balances: Act = (pen, look, roll) => {
  // No arms, no problem
  drawMarble(pen, look, { ...STAND, neck: [0.02, -0.75] }, { armless: true, hair: 'bun', roll });
  vase(pen, look, 0.03, -0.97, 0.17, look.red);
  vase(pen, look, 0.05, -1.145, 0.13, look.blue);
  for (const [x, y] of [[-0.22, -1.0], [0.26, -1.02]]) pen.line(withAlpha(look.pale, 0.8), 0.011, [x, y - 0.05], [x + (x < 0 ? -0.03 : 0.03), y], [x, y + 0.05]);
};

const waters: Act = (pen, look, roll) => {
  pen.poly(look.red, [[0.34, -0.14], [0.56, -0.14], [0.52, 0], [0.38, 0]]);
  pen.line(look.green, 0.022, [0.45, -0.14], [0.45, -0.36]);
  for (const [x, y, a] of [[0.38, -0.3, -0.7], [0.52, -0.34, 0.7], [0.36, -0.42, -0.4], [0.53, -0.46, 0.5], [0.45, -0.5, 0]]) pen.ball(look.green, x, y, 0.045, 0.085, a);
  drawMarble(pen, look, { ...STAND, neck: [0.03, -0.74], arms: [[[0.18, -0.66], [0.26, -0.7]], [[0.1, -0.56], [0.2, -0.62]]] }, { hair: 'curls', roll, tilt: 0.1 });
  pen.at(0.27, -0.66, 0.24, (p) => {
    p.blob(look.marble, [[-0.2, 0.3], [-0.42, -0.1], [-0.2, -0.46], [0.2, -0.46], [0.42, -0.1], [0.2, 0.3]], 0.04);
    p.box(look.marble, -0.25, -0.66, 0.5, 0.22, 0.05, 0.04);
  }, 1.9);
  for (const k of [0, 0.03, 0.06]) pen.line(look.blue, 0.014, [0.38 + k * 0.7, -0.6 + k * 0.4], [0.42 + k * 0.5, -0.52], [0.43 + k * 0.5, -0.4 + k]);
};

const sphinx: Act = (pen, look, roll) => {
  const { marble, shade, line } = look;
  // Yarn all over the place
  pen.line(look.red, 0.016, [0.56, -0.1], [0.3, -0.03], [0.05, -0.05], [-0.3, 0.02], [-0.56, -0.03]);
  pen.limb(shade, 0.07, [-0.34, -0.2], [-0.56, -0.26], [-0.6, -0.5], [-0.5, -0.56]);
  pen.blob(marble, [[-0.46, 0], [-0.48, -0.22], [-0.3, -0.4], [0, -0.38], [0.16, -0.46], [0.24, -0.2], [0.2, 0]]);
  pen.blob(shade, [[-0.44, -0.02], [-0.42, -0.24], [-0.24, -0.28], [-0.14, -0.12], [-0.18, -0.02]]);
  pen.blob(marble, [[-0.3, 0.012], [-0.28, -0.07], [-0.06, -0.075], [-0.02, 0.012]]);
  for (const y of [-0.3, -0.24]) pen.line(line, 0.009, [-0.06, y - 0.04], [0.02, y], [0.04, y + 0.08]);
  pen.limb(shade, 0.09, [0.14, -0.24], [0.26, -0.1], [0.42, -0.06]);
  pen.limb(marble, 0.095, [0.12, -0.26], [0.28, -0.34], [0.44, -0.28]);
  for (const k of [-0.02, 0.012]) pen.line(line, 0.009, [0.45, -0.3 + k], [0.484, -0.292 + k]);
  pen.ball(look.red, 0.56, -0.12, 0.12);
  for (const t of [-0.5, 0, 0.5]) pen.line(lerpColor(look.red, look.pale, 0.42), 0.013, [0.46, -0.13 + t * 0.09], [0.56, -0.16 + t * 0.12], [0.66, -0.1 + t * 0.09]);
  // Striped head cloth
  const cloth: Dot[] = [[0.02, -0.38], [0.0, -0.6], [0.08, -0.74], [0.22, -0.74], [0.3, -0.62], [0.28, -0.52], [0.24, -0.4]];
  pen.blob(shade, cloth);
  pen.clip((c) => through(c, cloth, true), () => {
    for (let i = 0; i < 6; i++) pen.line(i % 2 ? marble : line, 0.014, [-0.04, -0.4 - i * 0.055], [0.1, -0.44 - i * 0.055], [0.3, -0.5 - i * 0.06]);
  });
  pen.at(0.18, -0.585, 1, (p) => {
    p.blob(marble, [[0.07, -0.04], [0.125, 0.022], [0.075, 0.034]]);
    p.ball(marble, 0.01, 0, 0.085, 0.095);
    p.blob(marble, [[0.06, -0.045], [0.115, 0.018], [0.05, 0.03]], 0);
    p.ball(look.pale, 0.05, -0.01, 0.018, 0.013, 0, 0.006);
    p.line(line, 0.011, [0.03, 0.05], [0.06, 0.056], [0.082, 0.04]);
  }, roll * 0.2 - 0.1);
};

const lion: Act = (pen, look) => {
  const { marble, shade, line } = look;
  // A cat is a cat: it sharpens its claws on the barrier post.
  pen.box(look.gold, 0.4, -0.62, 0.05, 0.6, 0.01);
  pen.ball(look.gold, 0.425, -0.66, 0.045);
  pen.box(look.gold, 0.34, -0.03, 0.17, 0.035, 0.012);
  pen.limb(shade, 0.045, [-0.4, -0.3], [-0.6, -0.36], [-0.62, -0.62]);
  pen.ball(shade, -0.62, -0.66, 0.06, 0.075);
  for (const x of [-0.36, -0.24]) pen.limb(x < -0.3 ? shade : marble, 0.09, [x + 0.02, -0.3], [x - 0.05, -0.16], [x + 0.03, -0.03]);
  pen.blob(marble, [[-0.42, -0.2], [-0.4, -0.42], [-0.12, -0.42], [0.12, -0.56], [0.24, -0.4], [0.08, -0.26], [-0.16, -0.18]]);
  for (const k of [0, 0.04, 0.08]) pen.line(line, 0.009, [-0.12 + k, -0.38 - k * 0.4], [-0.1 + k, -0.3], [-0.12 + k, -0.24]);
  pen.limb(shade, 0.08, [0.16, -0.42], [0.28, -0.4], [0.38, -0.5]);
  pen.limb(marble, 0.08, [0.14, -0.44], [0.26, -0.3], [0.4, -0.34]);
  pen.form(shade, (c) => {
    for (let i = 0; i <= 22; i++) c.lineTo(0.17 + Math.cos((i / 22) * TAU) * (i % 2 ? 0.145 : 0.18), -0.6 + Math.sin((i / 22) * TAU) * (i % 2 ? 0.145 : 0.18));
  });
  pen.ball(marble, 0.2, -0.59, 0.1);
  for (const x of [0.17, 0.25]) pen.line(line, 0.012, [x - 0.02, -0.62], [x, -0.632], [x + 0.02, -0.62]);
  pen.blob(line, [[0.19, -0.575], [0.25, -0.575], [0.22, -0.55]], 0);
  pen.line(line, 0.011, [0.18, -0.53], [0.22, -0.52], [0.26, -0.535]);
  for (const [x, y] of [[0.46, -0.44], [0.48, -0.36]]) pen.line(look.pale, 0.01, [x, y], [x + 0.05, y - 0.02]);
};

const child: Act = (pen, look) => {
  // Stone wings carry nobody, so he uses the lamp.
  pen.line(look.gold, 0.014, [0.02, -1.5], [0.02, -1.04]);
  pen.ball(look.gold, 0.02, -1.02, 0.055, 0.03);
  pen.at(0.02, -0.44, 0.62, (p) => {
    for (const [s, color] of [[1, look.shade], [0.8, look.marble]] as const) p.blob(color, [[-0.02, -0.56], [-0.2 * s, -0.86 * s], [-0.46 * s, -0.92 * s], [-0.5 * s, -0.72], [-0.38 * s, -0.56], [-0.2, -0.44]]);
    drawMarble(p, look, { hip: [0, -0.34], neck: [0, -0.6], legs: [[[0.12, -0.2], [0.26, -0.08]], [[-0.1, -0.18], [-0.24, -0.1]]], arms: [[[0.07, -0.72], [0.05, -0.92]], [[-0.07, -0.72], [-0.02, -0.92]]] }, { hem: -0.2, mood: 'laugh' });
  });
  for (const x of [-0.34, 0.36]) pen.line(withAlpha(look.pale, 0.7), 0.011, [x, -0.8], [x * 1.12, -0.68], [x, -0.56]);
};

const dusts: Act = (pen, look, roll) => {
  drawMarble(pen, look, { ...STAND, arms: [[[0.15, -0.62], [0.26, -0.7]], [[-0.14, -0.64], [-0.08, -0.84]]] }, { hair: 'wreath', roll });
  pen.line(look.wood, 0.018, [-0.08, -0.84], [-0.16, -0.98]);
  for (const [dx, dy] of [[-0.05, -0.02], [-0.02, -0.07], [0.02, -0.05], [-0.06, -0.07]]) pen.ball(look.gold, -0.18 + dx, -1.02 + dy, 0.045, 0.036, 0.6);
  // A looking glass in the other hand
  pen.limb(look.gold, 0.024, [0.27, -0.7], [0.31, -0.79]);
  pen.ball(look.gold, 0.34, -0.88, 0.085, 0.1, 0.3);
  pen.ball(lerpColor(look.blue, look.pale, 0.6), 0.34, -0.88, 0.062, 0.076, 0.3, 0.006);
  pen.line(look.pale, 0.012, [0.32, -0.86], [0.36, -0.92]);
};

const tiptoes: Act = (pen, look, roll) => {
  drawMarble(pen, look, { hip: [-0.04, -0.42], neck: [0.05, -0.71], legs: [[[0.14, -0.32], [0.2, -0.1]], [[-0.06, -0.22], [-0.14, -0.04]]], arms: [[[0.16, -0.62], [0.12, -0.72]], [[-0.1, -0.56], [-0.2, -0.46]]] }, { hair: 'curls', hem: -0.12, mood: 'hush', roll });
  // Finger on the lips, sandals in the hand
  pen.limb(look.marble, 0.02, [0.12, -0.73], [0.15, -0.78]);
  for (const k of [0, 0.05]) pen.blob(look.gold, [[-0.27 + k, -0.4], [-0.24 + k, -0.46], [-0.18 + k, -0.42], [-0.18 + k, -0.34], [-0.24 + k, -0.3]]);
};

const cards: Act = (pen, look, roll) => {
  const stone = lerpColor(look.marble, look.blue, 0.2);
  pen.at(-0.3, 0, 0.9, (p) => {
    p.box(stone, -0.18, -0.26, 0.3, 0.26, 0.01);
    drawMarble(p, look, { ...SIT, arms: [[[0.13, -0.46], [0.27, -0.5]], [[0.06, -0.42], [0.22, -0.52]]] }, { hair: 'wreath', roll });
    for (const a of [-0.4, 0, 0.4]) p.at(0.25, -0.53, 0.1, (q) => q.box(look.pale, -0.32, -1.1, 0.64, 1, 0.1, 0.06), a);
  });
  pen.at(0.34, 0, 0.9, (p) => {
    p.box(stone, -0.18, -0.26, 0.3, 0.26, 0.01);
    drawMarble(p, look, { ...SIT, arms: [[[0.13, -0.46], [0.27, -0.5]], [[0.06, -0.42], [0.2, -0.5]]] }, { hair: 'bun', mood: 'laugh', roll: roll + 0.3 });
    for (const a of [-0.4, 0, 0.4]) p.at(0.24, -0.52, 0.1, (q) => q.box(look.red, -0.32, -1.1, 0.64, 1, 0.1, 0.06), a);
  }, 0, true);
  pen.box(look.gold, -0.14, -0.3, 0.32, 0.03, 0.012);
  pen.box(look.gold, 0.0, -0.28, 0.04, 0.27, 0);
  pen.box(look.gold, -0.08, -0.025, 0.2, 0.03, 0.01);
  for (const [x, c] of [[-0.06, look.red], [0.04, look.blue], [0.1, look.green]] as const) pen.box(c, x - 0.02, -0.325, 0.045, 0.026, 0.01);
};

/** `room` is the width that an act takes, `mid` the middle of it. */
const ACTS: readonly { act: Act; room: number; mid?: number }[] = [
  { act: bowls, room: 1.05, mid: 0.12 },
  { act: tiptoes, room: 0.6 },
  { act: sphinx, room: 1.25 },
  { act: reads, room: 0.7, mid: 0.08 },
  { act: waltz, room: 0.8 },
  { act: skates, room: 0.85, mid: -0.08 },
  { act: paints, room: 0.95, mid: 0.24 },
  { act: balances, room: 0.55 },
  { act: cards, room: 1.1 },
  { act: dusts, room: 0.66, mid: 0.08 },
  { act: lion, room: 1.1, mid: -0.08 },
  { act: waters, room: 0.85, mid: 0.2 },
  { act: child, room: 0.65 },
];

/** How they stand by day */
const POSES: readonly Act[] = [
  (pen, look, roll) => {
    drawMarble(pen, look, { ...STAND, arms: [[[0.16, -0.68], [0.14, -0.88]], [[-0.13, -0.57], [-0.02, -0.46]]] }, { hair: 'bun', roll });
    vase(pen, look, 0.13, -0.9, 0.2, look.shade);
  },
  (pen, look, roll) => {
    drawMarble(pen, look, { ...STAND, arms: [[[0.14, -0.6], [0.26, -0.62]], [[-0.13, -0.57], [-0.02, -0.5]]] }, { beard: true, hair: 'wreath', roll });
    pen.box(look.marble, 0.23, -0.72, 0.07, 0.18, 0.03);
  },
  (pen, look, roll) => {
    drawMarble(pen, look, { ...STAND, arms: [[[0.15, -0.58], [0.2, -0.5]], [[0.06, -0.58], [0.2, -0.62]]] }, { hair: 'curls', roll });
    pen.blob(look.shade, [[0.17, -0.48], [0.14, -0.62], [0.18, -0.78], [0.23, -0.6], [0.29, -0.6], [0.34, -0.78], [0.38, -0.62], [0.34, -0.48]]);
    for (const x of [0.225, 0.26, 0.295]) pen.line(look.line, 0.006, [x, -0.74], [x, -0.52]);
    pen.line(look.line, 0.014, [0.18, -0.75], [0.35, -0.75]);
  },
];

// ── The room ────────────────────────────────────────────────────────────────

function drawGuard(pen: Pen, look: Look, cast: Cast) {
  drawPerson(pen, cast, { ...WALK, arms: [[[0.13, -0.6], [0.28, -0.56]], [[-0.11, -0.57], [-0.12, -0.42]]] }, { hair: 0.1 });
  for (const y of [-0.66, -0.58, -0.5]) pen.disc(look.gold, 0.06, y, 0.013);
  pen.box(look.ink, -0.08, -0.46, 0.16, 0.03, 0.006, 0);
  // Keys, cap and torch
  pen.line(look.gold, 0.012, [-0.05, -0.44], [-0.08, -0.36], [-0.03, -0.35], [-0.05, -0.44]);
  pen.box(look.gold, -0.09, -0.34, 0.022, 0.06, 0.004);
  pen.blob(cast.top, [[-0.09, -0.93], [-0.12, -1.02], [0.02, -1.06], [0.15, -1.0], [0.13, -0.93]]);
  pen.blob(look.ink, [[0.05, -0.935], [0.14, -0.94], [0.19, -0.9], [0.1, -0.905]]);
  pen.ball(look.gold, 0.07, -0.975, 0.02);
  pen.limb(look.ink, 0.042, [0.24, -0.56], [0.36, -0.57]);
  pen.poly(look.gold, [[0.36, -0.605], [0.42, -0.63], [0.42, -0.51], [0.36, -0.535]]);
}

/** A bust on its bracket, 0.5 high, with somebody else's hat */
function drawBust(pen: Pen, look: Look, roll: number, hat: boolean) {
  const { marble, shade, line } = look;
  pen.poly(shade, [[-0.2, 0], [0.2, 0], [0.12, 0.09], [0.05, 0.17], [-0.05, 0.17], [-0.12, 0.09]]);
  pen.box(marble, -0.24, -0.03, 0.48, 0.045, 0.01);
  pen.box(marble, -0.07, -0.12, 0.14, 0.095, 0.01);
  pen.blob(marble, [[-0.2, -0.13], [-0.22, -0.26], [-0.08, -0.33], [0.08, -0.33], [0.22, -0.26], [0.2, -0.13], [0, -0.09]]);
  for (const x of [-0.1, 0.0, 0.1]) pen.line(line, 0.009, [x * 0.6, -0.3], [x, -0.22], [x * 1.3, -0.13]);
  pen.limb(marble, 0.075, [0, -0.3], [0.015, -0.4]);
  pen.at(0.02, -0.48, 1.3, (p) => {
    drawMarbleHead(p, look, { beard: roll < 0.5, hair: roll < 0.5 ? 'wreath' : 'bun', mood: roll > 0.7 ? 'laugh' : 'smile' });
    if (!hat) return;
    const color = pick([look.red, look.blue, look.green, look.gold], mod(roll * 7, 1));
    if (mod(roll * 3.7, 1) < 0.34) {
      p.box(look.ink, -0.15, -0.105, 0.29, 0.026, 0.012);
      p.box(look.ink, -0.09, -0.27, 0.17, 0.17, 0.01);
      p.box(color, -0.09, -0.145, 0.17, 0.034, 0, 0.006);
    } else if (mod(roll * 3.7, 1) < 0.67) {
      p.blob(color, [[-0.12, -0.06], [-0.12, -0.17], [0, -0.22], [0.1, -0.16], [0.1, -0.08]]);
      p.ball(look.pale, 0, -0.23, 0.036);
      p.box(look.pale, -0.13, -0.09, 0.24, 0.04, 0.018);
    } else {
      p.blob(color, [[-0.2, -0.05], [-0.04, -0.1], [0.13, -0.08], [0.2, -0.04], [0.06, -0.06], [-0.1, -0.05]]);
      p.blob(color, [[-0.09, -0.08], [-0.07, -0.18], [0.03, -0.2], [0.09, -0.09]]);
      p.blob(look.pale, [[-0.06, -0.1], [-0.18, -0.24], [-0.26, -0.2], [-0.2, -0.12]]);
    }
  }, (roll - 0.5) * 0.2);
}

/** Picture of w by h around (0, 0). Even the sitters look at what goes on below. */
function drawPicture(pen: Pen, look: Look, w: number, h: number, kind: number, roll: number, cast: Cast) {
  const frame = 0.024;
  pen.box(look.gold, -w / 2 - frame, -h / 2 - frame, w + frame * 2, h + frame * 2, 0.008);
  pen.box(lerpColor(look.gold, look.ink, 0.4), -w / 2 - frame * 0.5, -h / 2 - frame * 0.5, w + frame, h + frame, 0.004, 0);
  for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) pen.ball(lerpColor(look.gold, look.pale, 0.3), sx * (w / 2 + frame * 0.6), sy * (h / 2 + frame * 0.6), 0.016, 0.016, 0, 0.003);
  const night = lerpColor(look.blue, look.ink, 0.4);
  const inside = (c: Ctx) => c.rect(-w / 2, -h / 2, w, h);
  pen.form(night, inside, 0.003);
  pen.clip(inside, () => {
    if (kind === 0) {
      // Ship by moonlight
      pen.disc(look.pale, w * 0.24, -h * 0.24, h * 0.11);
      pen.box(lerpColor(look.blue, look.pale, 0.2), -w / 2, h * 0.16, w, h, 0, 0);
      pen.poly(look.pale, [[-w * 0.12, -h * 0.34], [w * 0.1, h * 0.04], [-w * 0.12, h * 0.04]], 0.003);
      pen.poly(look.red, [[-w * 0.15, -h * 0.26], [-w * 0.15, h * 0.04], [-w * 0.3, h * 0.04]], 0.003);
      pen.blob(look.wood, [[-w * 0.34, h * 0.1], [w * 0.18, h * 0.1], [w * 0.1, h * 0.27], [-w * 0.24, h * 0.27]], 0.003);
      for (let i = 0; i < 4; i++) pen.line(look.pale, 0.004, [-w * 0.42 + i * w * 0.24, h * 0.34], [-w * 0.34 + i * w * 0.24, h * 0.31], [-w * 0.26 + i * w * 0.24, h * 0.34]);
    } else if (kind === 2) {
      pen.box(lerpColor(look.green, look.ink, 0.35), -w / 2, -h / 2, w, h, 0, 0);
      pen.at(0, h * 0.62, h * 1.24, (p) => {
        p.blob(cast.top, [[-0.3, 0.1], [-0.24, -0.2], [-0.08, -0.29], [0.08, -0.29], [0.24, -0.2], [0.3, 0.1]]);
        p.blob(look.pale, [[-0.1, -0.3], [0, -0.25], [0.1, -0.3], [0.08, -0.21], [-0.08, -0.21]]);
        p.at(0, -0.42, 1.5, (q) => drawHead(q, cast, mod(roll * 5, 1), roll < 0.4 ? 'gasp' : 'smile'));
      }, 0, roll < 0.5, 0.01);
    } else {
      // Hills and a house
      pen.disc(look.gold, -w * 0.2, -h * 0.2, h * 0.1);
      pen.blob(look.green, [[-w * 0.7, h * 0.7], [-w * 0.4, h * 0.02], [0, h * 0.16], [w * 0.3, -h * 0.06], [w * 0.7, h * 0.7]], 0.003);
      pen.box(look.pale, w * 0.12, -h * 0.02, w * 0.16, h * 0.18, 0, 0.003);
      pen.poly(look.red, [[w * 0.08, -h * 0.01], [w * 0.2, -h * 0.17], [w * 0.32, -h * 0.01]], 0.003);
      pen.line(look.pale, 0.008, [w * 0.2, h * 0.2], [w * 0.05, h * 0.34], [w * 0.16, h * 0.52]);
    }
  });
}

function drawColumn(pen: Pen, look: Look, x: number, floor: number, tall: number) {
  const stone = lerpColor(look.marble, look.wall, 0.34);
  const r = 0.044;
  pen.box(stone, x - r, floor - tall, r * 2, tall, 0);
  for (const k of [-0.62, -0.2, 0.24, 0.62]) pen.line(lerpColor(stone, k > 0 ? look.ink : look.wall, 0.4), 0.006, [x + k * r, floor - tall + 0.06], [x + k * r, floor - 0.05]);
  pen.line(lerpColor(stone, look.pale, 0.5), 0.006, [x - r * 0.4, floor - tall + 0.06], [x - r * 0.4, floor - 0.05]);
  for (const [y, w, h] of [[-0.028, 1.5, 0.03], [-0.05, 1.28, 0.024], [-tall, 1.55, 0.024], [-tall + 0.024, 1.3, 0.022]]) pen.box(stone, x - r * w, floor + y, r * w * 2, h, 0.008);
  for (const side of [-1, 1]) {
    pen.ball(stone, x + side * r * 1.18, floor - tall + 0.056, 0.017);
    pen.disc(look.ink, x + side * r * 1.18, floor - tall + 0.056, 0.005);
  }
}

// scheme-mode: semantic — a dark hall from the dark and strong colours, marble from the lightest, light and frames from the gold
export const museumStatuesAtNight: PatternGenerator = {
  name: 'museum-statues-at-night',
  displayName: 'Museum Statues at Night',
  description:
    'After closing time the marble statues climb off their plinths: they bowl, waltz, skate, play cards and paint, a sphinx chases yarn and a bust borrows a hat, while the guard points his torch the other way. Classical sculpture, gallery, columns.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hallSize = getParam(options, paramDefs, 'hallSize');
    const mischief = getParam(options, paramDefs, 'mischief');
    const torchlight = getParam(options, paramDefs, 'torchlight');
    // Statues shrink more slowly than the slider grows, so faces and folds stay readable.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.7;
    const place = forkPlaces(rand);
    const { width, height } = enterVisibleFrame(ctx, options);
    const PITCH = 0.98;
    // Always whole storeys, so no hall is cut at the bottom edge
    const storeys = Math.max(1, Math.round(height / Math.max(Math.min(width, height) / granularity, 84) / PITCH));
    const unit = height / storeys / PITCH;

    const palette = readPalette(bg, fgColors);
    const { pale, ink, night, single, paint } = palette;
    const [red, gold, green, blue] = [paint(5, 0.4), paint(44, 0), paint(125, 0.6), paint(212, 0.8)];
    const [mirror, slide, wallRoll, deckRoll, artRoll] = rolls(place(0), 5);
    const hue = pick([blue, green, nearestHue(palette.brights, 300), blue], wallRoll);
    const wall = single ? lerpColor(ink, pale, night ? 0.1 : 0.16) : lerpColor(hue, ink, night ? 0.72 : 0.5);
    const marble = lerpColor(pale, single ? ink : blue, 0.09);
    const look: Look = {
      ...palette,
      marble,
      shade: lerpColor(marble, single ? ink : lerpColor(blue, ink, 0.4), 0.28),
      line: lerpColor(marble, ink, 0.6),
      vein: lerpColor(marble, single ? ink : blue, 0.36),
      wall,
      gold: single ? lerpColor(ink, pale, 0.66) : gold,
      red,
      green,
      blue,
      beam: single ? pale : lerpColor(gold, pale, 0.5),
      wood: single ? lerpColor(ink, pale, 0.36) : lerpColor(lerpColor(red, gold, 0.5), ink, 0.5),
    };

    ctx.fillStyle = wall;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(mirror < 0.5 ? unit : -unit, unit);
    const pen = new Pen(ctx, ink, unit, 0.0034);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const FLOOR = -halfY + 0.84;
    const STEP = 0.29 * hallSize;
    const SLOTS = 8;
    const LAP = STEP * SLOTS;
    const GUARD = 3;

    for (let row = 0; row < storeys; row++) {
      const floor = FLOOR + row * PITCH;
      const ceiling = floor - 0.84;
      const [rowSlide, tone] = rolls(place(1, row), 2);
      // The guard always walks through the middle of the picture.
      const start = (row ? rowSlide - 0.5 : (slide - 0.5) * Math.min(0.5, halfX * 0.5)) * (row ? LAP : 1) - (GUARD + 0.5) * STEP;
      const wallHere = lerpColor(wall, tone < 0.5 ? ink : hue, 0.1);
      ctx.fillStyle = wallHere;
      ctx.fillRect(-halfX, ceiling, halfX * 2, 0.86);
      const laps: number[] = [];
      for (let lap = Math.floor((-halfX - start) / LAP) - 1; start + lap * LAP < halfX + 0.4; lap++) laps.push(lap);
      const inView = (x: number, reach: number) => Math.abs(x) < halfX + reach;

      // Damask, dado and cornice
      const flower = lerpColor(wallHere, hue, single ? 0 : 0.26);
      const motif = single ? lerpColor(wallHere, pale, 0.09) : flower;
      for (let i = Math.floor(-halfX / 0.075); i * 0.075 < halfX + 0.075; i++) for (let k = 0; k < 7; k++) {
        const [x, y] = [(i + (k % 2) / 2) * 0.075, ceiling + 0.07 + k * 0.078];
        pen.blob(motif, [[x, y - 0.026], [x + 0.014, y - 0.006], [x + 0.022, y + 0.008], [x + 0.005, y + 0.01], [x, y + 0.026], [x - 0.005, y + 0.01], [x - 0.022, y + 0.008], [x - 0.014, y - 0.006]], 0);
      }
      const panel = lerpColor(look.wood, wallHere, 0.45);
      pen.box(panel, -halfX - 0.1, floor - 0.24, halfX * 2 + 0.2, 0.24, 0);
      for (let i = Math.floor(-halfX / 0.145); i * 0.145 < halfX + 0.145; i++) pen.box(lerpColor(panel, ink, 0.24), i * 0.145 + 0.012, floor - 0.205, 0.12, 0.16, 0.004, 0.002);
      pen.box(lerpColor(look.gold, wallHere, 0.3), -halfX - 0.1, floor - 0.25, halfX * 2 + 0.2, 0.014, 0);
      pen.box(lerpColor(marble, wallHere, 0.45), -halfX - 0.1, ceiling - 0.02, halfX * 2 + 0.2, 0.05, 0);
      for (let i = Math.floor(-halfX / 0.03); i * 0.03 < halfX + 0.03; i++) pen.box(lerpColor(marble, wallHere, 0.62), i * 0.03, ceiling + 0.03, 0.017, 0.014, 0, 0.0015);

      // Shiny floor in perspective
      const boards = lerpColor(wallHere, single ? pale : lerpColor(look.wood, pale, 0.3), 0.32);
      pen.box(boards, -halfX - 0.1, floor, halfX * 2 + 0.2, PITCH - 0.84 + 0.02, 0);
      const tileRows = [0, 0.022, 0.054, 0.1, 0.16];
      ctx.fillStyle = lerpColor(boards, ink, 0.32);
      for (let k = 0; k < 4; k++) {
        const [y0, y1] = [floor + tileRows[k], floor + Math.min(tileRows[k + 1], PITCH - 0.84)];
        const spread = (y: number) => 1 + (y - floor) * 3.4;
        for (let i = Math.floor(-halfX / 0.09) - 2; i * 0.09 < halfX + 0.2; i++) {
          if (mod(i + k, 2)) continue;
          ctx.beginPath();
          ctx.moveTo(i * 0.09 * spread(y0), y0);
          ctx.lineTo((i + 1) * 0.09 * spread(y0), y0);
          ctx.lineTo((i + 1) * 0.09 * spread(y1), y1);
          ctx.lineTo(i * 0.09 * spread(y1), y1);
          ctx.fill();
        }
      }

      const castOf = (own: Rand): Cast => {
        const [s, h, t] = rolls(own, 3);
        const top = pick(palette.brights, t);
        const skin = contrastingColor(top, [pick(palette.skins, s), ...palette.skins], 1.35);
        return { skin, hair: contrastingColor(skin, [pick(palette.hairs, h), ink, pale], 1.6), top, low: ink, shoe: ink };
      };

      // Moonlit windows, pictures, busts and columns
      for (const lap of laps) {
        const left = start + lap * LAP;
        for (let i = 0; i < SLOTS; i += 2) {
          const own = place(2, row, lap, i);
          const cast = castOf(own);
          const [size, roll, hat] = rolls(own, 3);
          const order = lap * (SLOTS / 2) + i / 2 + row * 2 + Math.floor(artRoll * 40);
          const kind = mod(order, 4);
          const x = left + (i + 1) * STEP;
          if (!inView(x, 0.5)) continue;
          if (kind === 1) {
            const [w, top, foot] = [0.082, ceiling + 0.13, floor - 0.3];
            const arch = (g: number) => (c: Ctx) => {
              c.moveTo(x - w - g, foot + g);
              c.lineTo(x - w - g, top);
              c.arc(x, top, w + g, Math.PI, TAU);
              c.lineTo(x + w + g, foot + g);
              c.closePath();
            };
            const sky = single ? lerpColor(ink, pale, 0.42) : lerpColor(lerpColor(blue, pale, 0.24), ink, 0.12);
            pen.form(lerpColor(marble, wallHere, 0.4), arch(0.018));
            pen.form(sky, arch(0));
            pen.clip(arch(0), () => {
              pen.disc(pale, x + 0.02, top + 0.02, 0.042);
              for (const [dx, dy] of [[-0.05, 0.1], [0.05, 0.14], [-0.02, 0.2], [0.06, 0.24]]) pen.disc(pale, x + dx, top + dy, 0.004);
              pen.blob(lerpColor(ink, sky, 0.2), [[x - 0.12, foot + 0.04], [x - 0.08, foot - 0.07], [x - 0.02, foot - 0.03], [x + 0.05, foot - 0.09], [x + 0.12, foot + 0.04]], 0);
            });
            pen.line(lerpColor(marble, wallHere, 0.4), 0.008, [x, top - w], [x, foot]);
            for (const y of [top + 0.02, top + 0.14]) pen.line(lerpColor(marble, wallHere, 0.4), 0.007, [x - w, y], [x + w, y]);
            ctx.fillStyle = withAlpha(pale, night ? 0.08 : 0.11);
            ctx.beginPath();
            ctx.moveTo(x - w, top);
            ctx.lineTo(x + w, top - 0.02);
            ctx.lineTo(x + w + 0.3, floor + 0.09);
            ctx.lineTo(x - w + 0.2, floor + 0.09);
            ctx.fill();
          } else {
            const upright = kind === 2;
            const [w, h] = !upright ? [0.2 + size * 0.06, 0.15 + size * 0.03] : [0.14, 0.18 + size * 0.03];
            const y = ceiling + 0.2;
            pen.line(look.gold, 0.003, [x - w * 0.3, y - h / 2], [x, ceiling + 0.05], [x + w * 0.3, y - h / 2]);
            pen.at(x, y, 1, (p) => drawPicture(p, look, w, h, kind, mod(order * 0.37 + roll * 0.2, 1), cast), (roll - 0.5) * 0.09);
          }
          const bx = left + i * STEP;
          if (i % 4 === 0) drawColumn(pen, look, bx, floor, 0.8);
          else pen.at(bx, ceiling + 0.31, 0.31, (p) => drawBust(p, look, mod(order * 0.309 + artRoll, 1), hat < mischief), 0, size < 0.5, 0.01);
        }
      }

      // Barrier ropes along the wall
      const rope = contrastingColor(panel, [red, look.gold, pale], 1.5);
      const post = 0.29;
      for (let i = Math.floor(-halfX / post) - 1; i * post < halfX + post; i++) {
        const x = (i + 0.5) * post;
        pen.line(pen.dark(rope), 0.02, [x, floor - 0.1], [x + post / 2, floor - 0.058], [x + post, floor - 0.1]);
        pen.line(rope, 0.013, [x, floor - 0.1], [x + post / 2, floor - 0.058], [x + post, floor - 0.1]);
        pen.box(look.gold, x - 0.006, floor - 0.11, 0.012, 0.116, 0.003);
        pen.ball(look.gold, x, floor - 0.116, 0.012);
        pen.ball(look.gold, x, floor + 0.006, 0.022, 0.007);
      }

      // Statues. The two in the torchlight behave.
      const size = 0.49 * hallSize;
      const deck = ACTS.map((entry) => entry);
      const dealer = place(4, row);
      for (let i = deck.length - 1; i > 0; i--) {
        const j = Math.floor(dealer() * (i + 1));
        [deck[i], deck[j]] = [deck[j], deck[i]];
      }
      const front: { depth: number; draw: () => void }[] = [];
      const guardX = start + (GUARD + 0.5) * STEP;
      const cellAt = (n: number) => {
        const [lap, i] = [Math.floor(n / SLOTS), mod(n, SLOTS)];
        const [out, roll, face, tint, pose, peek] = rolls(place(5, row, lap, i), 6);
        const watched = i === GUARD + 1 || i === GUARD + 2;
        const loose = i !== GUARD && !watched && out < mischief;
        const act = deck[mod(n + Math.floor(deckRoll * 13), 13)];
        return { n, i, watched, loose, act, roll, tint, pose, peek, turned: watched ? false : face < 0.5, wide: Math.max(STEP, loose ? act.room * size : 0), x: 0 };
      };
      const cells = [{ ...cellAt(GUARD), x: guardX }];
      for (const way of [1, -1]) {
        let edge = guardX + (way * STEP) / 2;
        for (let n = GUARD + way; edge * way < halfX + 0.5; n += way) {
          const cell = cellAt(n);
          cells.push({ ...cell, x: edge + (way * cell.wide) / 2 });
          edge += way * cell.wide;
        }
      }
      for (const { n, i, x, loose, act, roll, tint, pose, peek, turned } of cells) {
        if (i === GUARD) {
          const cast = castOf(place(6, row, n));
          const uniform = contrastingColor(wallHere, [single ? lerpColor(ink, pale, 0.5) : lerpColor(blue, pale, 0.12), red, gold, pale], 1.7);
          front.push({ depth: 1, draw: () => {
            const [tx, ty] = [x + 0.42 * size, floor + 0.05 - 0.57 * size];
            const long = 0.42 + torchlight * 0.42;
            for (const [spread, alpha] of [[1, 0.17], [0.74, 0.15], [0.48, 0.13]]) {
              const ray = ctx.createLinearGradient(tx, 0, tx + long, 0);
              ray.addColorStop(0, withAlpha(look.beam, clamp(alpha * (0.9 + torchlight * 0.9))));
              ray.addColorStop(1, withAlpha(look.beam, alpha * 0.5));
              ctx.fillStyle = ray;
              ctx.beginPath();
              ctx.moveTo(tx, ty - 0.02);
              ctx.lineTo(tx + long, ty - (0.1 + long * 0.36) * spread);
              ctx.ellipse(tx + long, ty, 0.055 * spread, (0.1 + long * 0.36) * spread, 0, -Math.PI / 2, Math.PI / 2);
              ctx.lineTo(tx, ty + 0.02);
              ctx.fill();
            }
            pen.disc(withAlpha(ink, 0.35), x, floor + 0.052, 0.08, 0.01);
            pen.at(x, floor + 0.05, size, (p) => drawGuard(p, look, { ...cast, top: uniform, skin: contrastingColor(uniform, [cast.skin, ...palette.skins], 1.3), low: lerpColor(uniform, ink, 0.45) }), 0, false, 0.0085);
          } });
          continue;
        }
        pen.at(x, floor + 0.012, size * 0.94, (p) => {
          drawPlinth(p, look, loose, single ? ink : pick([blue, red, green], tint));
          if (!loose) p.at(0, -0.35, 0.86, (q) => POSES[mod(n + Math.floor(pose * 0.99 + deckRoll * 3), POSES.length)](q, look, roll), 0, turned);
        }, 0, false, 0.0085);
        if (!loose) continue;
        // A mouse uses the free place.
        if (peek < 0.3) pen.at(x, floor + 0.012 - 0.352 * size * 0.94, 0.045, (p) => {
          p.blob(look.gold, [[-0.5, 0], [-0.4, -0.5], [0.1, -0.66], [0.62, -0.3], [0.5, 0]], 0.05);
          p.ball(look.gold, 0.14, -0.7, 0.17, 0.17, 0, 0.05);
          p.disc(ink, 0.36, -0.4, 0.06);
          p.line(look.gold, 0.08, [-0.46, -0.1], [-0.8, -0.1], [-0.94, -0.36]);
        });
        const depth = mod(n * 0.37, 1);
        front.push({ depth, draw: () => {
          const fx = x - (turned ? -1 : 1) * (act.mid ?? 0) * size;
          const fy = floor + 0.04 + depth * 0.05;
          pen.disc(withAlpha(ink, 0.32), x, fy, act.room * size * 0.4, 0.011);
          pen.at(fx, fy, size, (p) => act.act(p, look, roll), 0, turned, 0.0085);
        } });
      }
      front.sort((a, b) => a.depth - b.depth).forEach(({ draw }) => draw());
    }
    ctx.restore();
  },
};
