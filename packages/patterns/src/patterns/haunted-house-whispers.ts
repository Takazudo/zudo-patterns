import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'roomSize', label: 'Room Size', min: 0.88, max: 1.12, step: 0.01, defaultValue: 1 },
  { type: 'slider', key: 'whispers', label: 'Whispers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'ghosts', label: 'Ghosts', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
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
  red: string;
  gold: string;
  green: string;
  blue: string;
  wood: string;
  ghost: string;
  sheet: string;
}

// ── What is whispered, and what is heard. Little pictures about one unit big. ─

type Picture = (pen: Pen, look: Look) => void;
const RUMOURS: readonly (readonly [Picture, Picture])[] = [
  [
    // The moon becomes a banana.
    (pen, look) => {
      pen.blob(look.gold, [[0.16, -0.44], [-0.2, -0.34], [-0.38, 0], [-0.2, 0.34], [0.16, 0.44], [-0.02, 0.2], [-0.08, 0], [-0.02, -0.2]]);
      // Asleep, with a nightcap
      pen.poly(look.red, [[-0.3, -0.24], [-0.02, -0.56], [0.36, -0.3], [0.2, -0.34], [0.14, -0.36]], 0.03);
      pen.disc(look.pale, 0.36, -0.26, 0.07);
      pen.line(pen.ink, 0.035, [-0.28, 0.02], [-0.22, 0.06], [-0.15, 0.02]);
    },
    (pen, look) => {
      pen.blob(look.gold, [[0.24, -0.44], [0.32, -0.42], [0.36, -0.1], [0.14, 0.28], [-0.24, 0.42], [-0.4, 0.34], [-0.1, 0.12], [0.1, -0.14]]);
      pen.line(pen.dark(look.gold), 0.035, [0.27, -0.24], [0.14, 0.08], [-0.2, 0.32]);
      pen.disc(pen.ink, -0.38, 0.36, 0.05);
    },
  ],
  [
    // The bat becomes an umbrella.
    (pen, look) => {
      for (const s of [-1, 1]) pen.poly(look.blue, [[0, -0.12], [s * 0.2, -0.3], [s * 0.5, -0.2], [s * 0.4, 0.1], [s * 0.28, 0], [s * 0.16, 0.16], [0, 0.1]]);
      pen.blob(look.blue, [[-0.1, -0.12], [-0.12, -0.34], [0, -0.24], [0.12, -0.34], [0.1, -0.12], [0, 0.26]]);
      for (const x of [-0.045, 0.045]) pen.disc(look.pale, x, -0.12, 0.03);
    },
    (pen, look) => {
      pen.line(pen.ink, 0.05, [0, -0.36], [0, 0.32], [0.07, 0.42], [0.16, 0.34]);
      pen.poly(look.red, [[-0.46, 0], [-0.36, -0.24], [0, -0.4], [0.36, -0.24], [0.46, 0], [0.3, -0.08], [0.15, 0], [0, -0.08], [-0.15, 0], [-0.3, -0.08]]);
    },
  ],
  [
    // The candle becomes an ice cream.
    (pen, look) => {
      pen.box(look.pale, -0.13, -0.14, 0.26, 0.5, 0.03);
      pen.blob(look.gold, [[0, -0.48], [0.1, -0.28], [0, -0.17], [-0.1, -0.28]]);
      pen.blob(look.wood, [[-0.32, 0.3], [0.32, 0.3], [0.22, 0.44], [-0.22, 0.44]]);
    },
    (pen, look) => {
      pen.poly(look.gold, [[-0.18, 0.0], [0.18, 0], [0, 0.46]]);
      pen.ball(look.red, -0.1, -0.08, 0.16);
      pen.ball(look.pale, 0.12, -0.08, 0.16);
      pen.ball(look.green, 0, -0.27, 0.17);
    },
  ],
  [
    // The spider becomes a flower.
    (pen, look) => {
      for (const s of [-1, 1]) for (let i = 0; i < 4; i++) pen.line(pen.ink, 0.04, [s * 0.1, -0.06 + i * 0.07], [s * 0.3, -0.26 + i * 0.13], [s * 0.4, -0.08 + i * 0.15]);
      pen.ball(look.blue, 0, 0.1, 0.2, 0.21);
      pen.ball(look.blue, 0, -0.16, 0.13);
      for (const x of [-0.05, 0.05]) pen.disc(look.pale, x, -0.18, 0.034);
    },
    (pen, look) => {
      pen.line(look.green, 0.06, [0, 0], [0.02, 0.46]);
      pen.ball(look.green, 0.13, 0.3, 0.12, 0.06, -0.5);
      for (let i = 0; i < 8; i++) pen.ball(look.red, Math.cos((i / 8) * TAU) * 0.22, -0.14 + Math.sin((i / 8) * TAU) * 0.22, 0.12, 0.085, (i / 8) * TAU);
      pen.ball(look.gold, 0, -0.14, 0.12);
    },
  ],
  [
    // The witch's hat becomes a fir with lights.
    (pen, look) => {
      pen.blob(look.blue, [[-0.24, 0.24], [-0.1, -0.16], [-0.02, -0.4], [0.2, -0.44], [0.1, -0.24], [0.24, 0.24]]);
      pen.ball(look.blue, 0, 0.27, 0.46, 0.1);
      pen.box(look.gold, -0.22, 0.12, 0.44, 0.1, 0.02);
    },
    (pen, look) => {
      pen.box(look.wood, -0.06, 0.3, 0.12, 0.16, 0.01);
      for (const [y, w] of [[0.32, 0.38], [0.08, 0.3], [-0.14, 0.2]]) pen.poly(look.green, [[-w, y], [0, y - 0.32], [w, y]]);
      for (const [x, y] of [[-0.16, 0.22], [0.14, 0.24], [0, 0.04], [0.02, -0.2]]) pen.disc(look.gold, x, y, 0.045);
    },
  ],
  [
    // The bone becomes a sweet.
    (pen, look) => pen.at(0, 0, 1, (p) => {
      const bone = lerpColor(look.pale, look.gold, 0.16);
      for (const s of [-1, 1]) for (const k of [-1, 1]) p.ball(bone, s * 0.3, k * 0.09, 0.115);
      p.limb(bone, 0.14, [-0.28, 0], [0.28, 0]);
      for (const s of [-1, 1]) for (const k of [-1, 1]) p.disc(bone, s * 0.29, k * 0.08, 0.1);
    }, -0.5),
    (pen, look) => pen.at(0, 0, 1, (p) => {
      for (const s of [-1, 1]) p.poly(look.gold, [[s * 0.2, 0], [s * 0.46, -0.18], [s * 0.4, 0], [s * 0.46, 0.18]]);
      p.ball(look.red, 0, 0, 0.24, 0.19);
      for (const x of [-0.09, 0.07]) p.line(look.pale, 0.05, [x - 0.04, -0.13], [x + 0.04, 0.13]);
    }, -0.4),
  ],
  [
    // The cloud with lightning becomes a sheep.
    (pen, look) => {
      pen.poly(look.gold, [[0.02, 0.06], [-0.12, 0.3], [0, 0.28], [-0.06, 0.48], [0.16, 0.2], [0.04, 0.22], [0.12, 0.06]]);
      const grey = lerpColor(look.blue, look.pale, 0.45);
      pen.blob(grey, [[-0.44, 0.04], [-0.4, -0.16], [-0.2, -0.16], [-0.06, -0.36], [0.16, -0.26], [0.36, -0.2], [0.44, 0.02], [0.3, 0.12], [-0.3, 0.12]]);
    },
    (pen, look) => {
      for (const x of [-0.18, 0.12]) pen.limb(pen.ink, 0.06, [x, 0.14], [x, 0.4]);
      pen.blob(look.pale, [[-0.42, 0.02], [-0.38, -0.18], [-0.2, -0.18], [-0.04, -0.3], [0.14, -0.22], [0.28, -0.12], [0.3, 0.08], [0.16, 0.18], [-0.04, 0.2], [-0.24, 0.2], [-0.4, 0.14]]);
      pen.blob(lerpColor(look.ink, look.pale, 0.2), [[0.22, -0.2], [0.4, -0.18], [0.48, 0.0], [0.38, 0.06], [0.24, -0.02]]);
      pen.disc(look.pale, 0.35, -0.1, 0.03);
    },
  ],
  [
    // The broom becomes a paint brush.
    (pen, look) => pen.at(0, 0, 1, (p) => {
      p.limb(look.wood, 0.06, [0, -0.5], [0, 0.1]);
      p.blob(look.gold, [[-0.08, 0.06], [0.08, 0.06], [0.24, 0.46], [0, 0.42], [-0.24, 0.46]]);
      p.line(look.red, 0.05, [-0.1, 0.12], [0.1, 0.12]);
    }, 0.5),
    (pen, look) => pen.at(0, 0, 1, (p) => {
      p.limb(look.red, 0.09, [0, -0.46], [0, 0.02]);
      p.box(lerpColor(look.pale, look.ink, 0.3), -0.15, 0.0, 0.3, 0.14, 0.02);
      p.blob(look.blue, [[-0.15, 0.13], [0.15, 0.13], [0.16, 0.32], [0.04, 0.46], [-0.02, 0.36], [-0.1, 0.42], [-0.16, 0.3]]);
    }, 0.5),
  ],
  [
    // The key becomes a lollipop.
    (pen, look) => pen.at(0, 0, 1, (p) => {
      p.limb(look.gold, 0.08, [0, -0.1], [0, 0.42]);
      p.limb(look.gold, 0.08, [0, 0.4], [0.17, 0.4]);
      p.limb(look.gold, 0.08, [0, 0.24], [0.14, 0.24]);
      p.ball(look.gold, 0, -0.24, 0.2);
      p.disc(p.dark(look.gold), 0, -0.24, 0.09);
    }, 0.4),
    (pen, look) => pen.at(0, 0, 1, (p) => {
      p.limb(look.pale, 0.05, [0, 0], [0, 0.46]);
      p.ball(look.red, 0, -0.18, 0.27);
      p.line(look.pale, 0.05, [0, -0.18], [0.08, -0.14], [0.06, -0.27], [-0.08, -0.29], [-0.15, -0.16], [-0.05, -0.02], [0.12, -0.03]);
    }, 0.4),
  ],
  [
    // The fishbone becomes a fresh fish.
    (pen, look) => {
      const bone = lerpColor(look.pale, look.ink, 0.42);
      pen.line(bone, 0.05, [-0.2, 0], [0.3, 0]);
      for (let i = 0; i < 4; i++) pen.line(bone, 0.04, [-0.08 + i * 0.1, -0.16 + i * 0.02], [-0.04 + i * 0.1, 0], [-0.08 + i * 0.1, 0.16 - i * 0.02]);
      pen.poly(bone, [[0.28, 0], [0.46, -0.16], [0.4, 0], [0.46, 0.16]]);
      pen.blob(bone, [[-0.46, 0.02], [-0.32, -0.16], [-0.16, -0.12], [-0.16, 0.12], [-0.32, 0.16]]);
      pen.disc(look.pale, -0.3, -0.04, 0.045);
    },
    (pen, look) => {
      pen.poly(look.green, [[0.2, 0], [0.46, -0.22], [0.4, 0], [0.46, 0.22]]);
      pen.blob(look.green, [[-0.46, 0.02], [-0.24, -0.22], [0.08, -0.2], [0.3, 0], [0.08, 0.2], [-0.24, 0.22]]);
      pen.line(pen.dark(look.green), 0.035, [-0.16, -0.17], [-0.1, 0], [-0.16, 0.17]);
      pen.disc(look.pale, -0.3, -0.05, 0.055);
      pen.disc(pen.ink, -0.3, -0.05, 0.028);
    },
  ],
];

// ── Balloons: the form is the voice ─────────────────────────────────────────

type Voice = 'trembling' | 'thin' | 'torn' | 'dripping' | 'frosty' | 'loud' | 'smoky';
const VOICES: readonly Voice[] = ['trembling', 'dripping', 'thin', 'torn', 'smoky', 'frosty', 'loud'];

/** Outline about (0, 0). Straight ones have corners, the others are smooth. */
function voiceOutline(voice: Voice, w: number, h: number, roll: number): Dot[] {
  const oval = (a: number, grow = 1): Dot => {
    // Between an ellipse and a rounded box
    const [c, s] = [Math.cos(a), Math.sin(a)];
    return [Math.sign(c) * Math.abs(c) ** 0.72 * (w / 2) * grow, Math.sign(s) * Math.abs(s) ** 0.72 * (h / 2) * grow];
  };
  const ring = (count: number, by: (i: number) => number) => Array.from({ length: count }, (_, i): Dot => {
    const [x, y] = oval((i / count) * TAU);
    const long = Math.hypot(x, y) || 1;
    return [x + (x / long) * by(i), y + (y / long) * by(i)];
  });
  if (voice === 'trembling') return ring(52, (i) => (i % 2 ? 0.0042 : -0.0042));
  if (voice === 'loud') return ring(30, (i) => (i % 2 ? 0.011 + 0.009 * mod(roll * 7 + i * 0.37, 1) : -0.004));
  if (voice === 'smoky') return ring(22, (i) => (i % 2 ? 0.009 : -0.002));
  if (voice === 'dripping') return [
    ...Array.from({ length: 17 }, (_, i) => oval(Math.PI + (i / 16) * Math.PI)),
    ...Array.from({ length: 23 }, (_, i): Dot => {
      const [x, y] = oval(((i + 1) / 24) * Math.PI);
      return [x, y + (i % 4 === 2 ? 0.012 + 0.024 * mod(roll * 9 + i * 0.31, 1) : -0.002)];
    }),
  ];
  if (voice === 'frosty') return [
    ...Array.from({ length: 17 }, (_, i) => oval(Math.PI + (i / 16) * Math.PI)),
    ...Array.from({ length: 27 }, (_, i): Dot => {
      const [x, y] = oval(((i + 1) / 28) * Math.PI);
      return [x, y + (i % 3 === 1 ? 0.014 + 0.02 * mod(roll * 5 + i * 0.43, 1) : 0)];
    }),
  ];
  return ring(30, () => 0);
}

/**
 * A whisper from `mouth` that floats at (0, 0). What was said stands on the speaker's side `side`, and what arrives
 * on the other one.
 */
function drawWhisper(pen: Pen, look: Look, voice: Voice, w: number, h: number, side: number, mouth: Dot, ear: Dot | undefined, pictures: readonly Picture[], roll: number, upside = false) {
  const { ctx } = pen;
  const outline = voiceOutline(voice, w, h, roll);
  const sharp = voice === 'loud' || voice === 'frosty' || voice === 'trembling';
  const trace = (c: Ctx) => {
    if (sharp) {
      outline.forEach((dot, i) => (i ? c.lineTo(...dot) : c.moveTo(...dot)));
      c.closePath();
    } else through(c, outline, true);
  };
  const cloth = withAlpha(look.sheet, voice === 'thin' ? 0.66 : 0.92);
  const edge = pen.ink;
  const rim = Math.max(pen.rim * 1.3, 0.8 / pen.pixel);
  // Tail that wanders to the mouth
  const start: Dot = [side * w * 0.3, h * (mouth[1] < 0 ? -0.36 : 0.36)];
  const sway = (voice === 'smoky' ? 0.03 : 0.012) * (roll < 0.5 ? 1 : -1);
  const at = (t: number): Dot => [mix(start[0], mouth[0], t) + sway * Math.sin(t * (voice === 'smoky' ? 9 : 5)), mix(start[1], mouth[1], t)];
  const tail = Array.from({ length: 9 }, (_, i) => at(i / 8));
  const width = (i: number) => 0.021 * (1 - i / 8.6);
  const tailShape: Dot[] = [...tail.map(([x, y], i): Dot => [x - width(i) / 2, y]), ...tail.map(([x, y], i): Dot => [x + width(i) / 2, y]).reverse()];
  ctx.lineJoin = 'round';
  ctx.strokeStyle = edge;
  ctx.lineWidth = rim * 2;
  if (voice === 'thin') ctx.setLineDash([0.011, 0.008]);
  ctx.beginPath();
  through(ctx, tailShape, true);
  ctx.stroke();
  ctx.beginPath();
  trace(ctx);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = cloth;
  ctx.beginPath();
  through(ctx, tailShape, true);
  ctx.fill();
  ctx.beginPath();
  trace(ctx);
  ctx.fill();
  if (ear) for (const t of [0.25, 0.55, 0.82]) pen.ball(look.sheet, mix(-side * w * 0.34, ear[0], t), mix(h * 0.5, ear[1], t), 0.0095 * (1.25 - t * 0.7), undefined, 0, rim * 0.8);
  const size = h * 0.74;
  const places = pictures.length > 1 ? [side * w * 0.255, -side * w * 0.255] : [0];
  pictures.forEach((picture, i) => pen.at(places[i], (voice === 'dripping' ? -0.02 : 0) * h, size * (i && voice === 'thin' ? 0.9 : 1), (p) => picture(p, look), upside && !i ? Math.PI : (roll - 0.5) * 0.3, false, 0.022));
  if (pictures.length > 1 && voice !== 'torn') {
    // Halfway through the wall the words get mixed up.
    for (let i = 0; i < 3; i++) pen.line(withAlpha(pen.ink, 0.75), 0.0036, ...[-1, -0.5, 0, 0.5, 1].map((k): Dot => [(i - 1) * 0.012 + 0.004 * Math.sin(k * 5 + i), k * h * 0.2]));
  }
  if (voice === 'torn' && pictures.length > 1) {
    const rip = Array.from({ length: 9 }, (_, i): Dot => [-0.012 + (i % 2 ? 0.014 : -0.006) + (roll - 0.5) * 0.03, mix(-h * 0.5, h * 0.5, i / 8)]);
    pen.line(pen.ink, 0.012, ...rip);
    pen.line(lerpColor(look.ink, look.blue, 0.3), 0.006, ...rip);
  }
  if (voice === 'frosty') for (const [x, y] of [[-0.4, -0.3], [0.42, -0.24], [0.02, 0.36]]) for (let k = 0; k < 3; k++) {
    const [c, s] = [Math.cos((k / 3) * Math.PI) * 0.009, Math.sin((k / 3) * Math.PI) * 0.009];
    pen.line(look.blue, 0.0026, [x * w - c, y * h - s], [x * w + c, y * h + s]);
  }
}

// ── Ghosts, about one unit tall, floating with the hem at y = 0, facing right ─

type Extra = (pen: Pen, look: Look, body: string) => void;
const EXTRAS: readonly Extra[] = [
  () => {},
  (pen, look) => {
    // Bonnet with a bow
    pen.blob(look.red, [[-0.24, -0.74], [-0.27, -0.98], [-0.04, -1.1], [0.14, -1.0], [0.1, -0.9], [-0.06, -0.84], [-0.1, -0.64]]);
    for (const s of [-1, 1]) pen.blob(look.gold, [[-0.02, -0.56], [s * 0.13 - 0.02, -0.63], [s * 0.13 - 0.02, -0.5]]);
  },
  (pen, look) => {
    // Helmet with a plume
    const iron = lerpColor(look.ink, look.pale, 0.55);
    pen.blob(look.red, [[-0.04, -1.04], [-0.2, -1.2], [-0.42, -1.12], [-0.36, -0.94], [-0.2, -1.04]]);
    pen.blob(iron, [[-0.26, -0.68], [-0.26, -0.94], [0, -1.08], [0.24, -0.96], [0.27, -0.82], [-0.02, -0.86], [-0.06, -0.62]]);
  },
  (pen, look) => {
    // Cook with a spoon
    pen.blob(look.pale, [[-0.18, -0.9], [-0.28, -1.12], [-0.1, -1.24], [0.06, -1.24], [0.24, -1.14], [0.16, -0.92]]);
    pen.box(look.pale, -0.18, -0.96, 0.35, 0.1, 0.02);
    pen.limb(look.wood, 0.045, [0.36, -0.42], [0.46, -0.78]);
    pen.ball(look.wood, 0.48, -0.84, 0.07, 0.1, 0.2);
  },
  (pen, look) => {
    // Pirate
    pen.blob(look.ink, [[-0.34, -0.84], [-0.16, -1.1], [0.06, -1.14], [0.24, -1.04], [0.34, -0.84], [0, -0.9]]);
    pen.disc(look.pale, 0.02, -1.0, 0.055);
    pen.line(look.ink, 0.022, [-0.22, -0.84], [0.22, -0.66]);
    pen.ball(look.ink, 0.15, -0.71, 0.055);
  },
  (pen, look) => {
    // Night cap and candle
    pen.blob(look.blue, [[-0.24, -0.86], [-0.12, -1.06], [-0.3, -1.2], [-0.42, -1.04], [-0.26, -1.12], [0.12, -1.02], [0.2, -0.88], [0, -0.92]]);
    pen.ball(look.pale, -0.42, -1.0, 0.055);
    pen.box(look.pale, 0.36, -0.56, 0.08, 0.2, 0.01);
    pen.blob(look.gold, [[0.4, -0.76], [0.45, -0.64], [0.4, -0.58], [0.35, -0.64]]);
  },
  (pen, look) => {
    // Top hat and monocle
    pen.box(look.ink, -0.3, -0.94, 0.56, 0.055, 0.02);
    pen.box(look.ink, -0.2, -1.26, 0.36, 0.33, 0.02);
    pen.box(look.red, -0.2, -1.02, 0.36, 0.075, 0, 0.004);
    pen.ctx.strokeStyle = look.gold;
    pen.ctx.lineWidth = 0.024;
    pen.ctx.beginPath();
    pen.ctx.arc(0.15, -0.71, 0.075, 0, TAU);
    pen.ctx.stroke();
  },
  (pen, look) => {
    // Teddy
    pen.at(0.38, -0.34, 1, (p) => {
      for (const s of [-1, 1]) p.ball(look.wood, s * 0.075, -0.17, 0.045);
      p.ball(look.wood, 0, 0.04, 0.1, 0.12);
      p.ball(look.wood, 0, -0.11, 0.1);
      for (const x of [-0.035, 0.04]) p.disc(look.ink, x, -0.12, 0.016);
    }, 0.3);
  },
  (pen, look) => {
    // Curlers and a hand mirror
    for (const [x, y] of [[-0.2, -0.88], [-0.08, -0.98], [0.07, -0.97], [0.18, -0.87]]) pen.ball(look.red, x, y, 0.07, 0.05, x * 2);
    pen.limb(look.gold, 0.04, [0.36, -0.44], [0.4, -0.58]);
    pen.ball(look.gold, 0.43, -0.7, 0.1, 0.13, 0.2);
    pen.ball(lerpColor(look.blue, look.pale, 0.6), 0.43, -0.7, 0.07, 0.1, 0.2, 0.006);
  },
  (pen, look) => {
    // Ball and chain, worn with pride
    for (let i = 0; i < 4; i++) pen.ball(lerpColor(look.ink, look.pale, 0.5), -0.24 - i * 0.075, -0.12 + i * 0.02, 0.045, 0.028, i % 2 ? 1 : 0);
    pen.ball(lerpColor(look.ink, look.pale, 0.25), -0.6, 0.0, 0.13);
  },
];

function drawGhost(pen: Pen, look: Look, kind: number, roll: number) {
  const body = look.ghost;
  const cat = kind === 10;
  const flowing = kind === 11;
  const arm = (x: number, y: number, dx: number, dy: number, color: string) => pen.blob(color, [[x, y - 0.07], [x + dx * 0.6, y + dy * 0.5 - 0.075], [x + dx, y + dy - 0.03], [x + dx, y + dy + 0.045], [x + dx * 0.6, y + dy * 0.5 + 0.05], [x, y + 0.08]]);
  arm(0.16, -0.46, 0.24, 0.04, lerpColor(body, pen.ink, 0.16));
  const hem = Array.from({ length: 9 }, (_, i): Dot => [0.26 - i * 0.068 + (roll - 0.5) * 0.05 * i * 0.3, i % 2 ? -0.09 : 0.02 + 0.03 * Math.sin(i * 2 + roll * 6)]);
  const outline: Dot[] = flowing
    // Comes out of the floor like smoke from a lamp
    ? [[0, -0.98], [0.22, -0.88], [0.26, -0.62], [0.24, -0.4], [0.3, -0.24], [0.12, -0.12], [0.2, 0.0], [0.08, 0.06], [0.02, -0.02], [-0.06, -0.14], [0.06, -0.26], [-0.18, -0.4], [-0.25, -0.62], [-0.2, -0.88]]
    : [[0, -0.98], [0.2, -0.88], [0.27, -0.62], [0.26, -0.3], ...hem, [-0.28, -0.32], [-0.26, -0.62], [-0.2, -0.88]];
  if (cat) {
    for (const s of [-1, 1]) pen.poly(body, [[s * 0.22, -0.8], [s * 0.25, -1.14], [s * 0.03, -0.96]]);
    pen.limb(body, 0.09, [-0.22, -0.2], [-0.44, -0.26], [-0.46, -0.52], [-0.38, -0.6]);
  }
  pen.blob(body, outline);
  pen.clip((c) => through(c, outline, true), () => {
    for (const [x, sway] of [[-0.14, 0.03], [0.04, -0.02], [0.18, 0.02]]) pen.line(lerpColor(body, pen.ink, 0.18), 0.022, [x, -0.34], [x + sway, -0.18], [x - sway, 0.02]);
    pen.line(look.pale, 0.05, [-0.16, -0.62], [-0.15, -0.76], [-0.08, -0.86]);
  });
  // A face to whisper with
  for (const x of [-0.02, 0.15]) {
    pen.ball(pen.ink, x, -0.71, 0.036, 0.052, 0, 0);
    pen.disc(look.pale, x + 0.012, -0.73, 0.014);
  }
  pen.disc(pen.ink, 0.12, -0.56, 0.032, 0.042);
  for (const x of [-0.07, 0.215]) pen.disc(withAlpha(look.red, 0.5), x, -0.6, 0.032, 0.022);
  if (cat) for (const s of [-1, 1]) for (const y of [-0.63, -0.59]) pen.line(pen.ink, 0.012, [0.07 + s * 0.1, y], [0.07 + s * 0.28, y + (y + 0.61) * 2]);
  else EXTRAS[kind % EXTRAS.length](pen, look, body);
  // The near hand is a funnel for the whisper.
  arm(-0.1, -0.44, kind % 3 === 1 ? 0.24 : -0.22, kind % 3 === 1 ? -0.06 : -0.14 + roll * 0.2, body);
}

// ── Rooms: 0.44 wide and 0.28 high, with the middle of the floor at (0, 0) ───

interface Room {
  /** Things that stand in the room */
  draw: (pen: Pen, look: Look, roll: number) => void;
  /** Somebody alive in this room. Returns where the head is. */
  live: (pen: Pen, look: Look, cast: Cast, roll: number) => void;
  head: Dot;
}
const window4 = (pen: Pen, look: Look, x: number, y: number) => {
  pen.box(look.wood, x - 0.036, y - 0.05, 0.072, 0.1, 0.004);
  pen.box(lerpColor(look.blue, look.ink, 0.5), x - 0.029, y - 0.043, 0.058, 0.086, 0.002, 0.001);
  pen.disc(look.gold, x + 0.011, y - 0.022, 0.011);
  pen.line(look.wood, 0.006, [x, y - 0.043], [x, y + 0.043]);
  pen.line(look.wood, 0.006, [x - 0.029, y], [x + 0.029, y]);
};
const portrait = (pen: Pen, look: Look, x: number, y: number, tilt: number) => pen.at(x, y, 1, (p) => {
  p.box(look.gold, -0.033, -0.042, 0.066, 0.084, 0.004);
  p.box(lerpColor(look.green, look.ink, 0.5), -0.025, -0.034, 0.05, 0.068, 0.002, 0.001);
  p.blob(look.red, [[-0.02, 0.034], [-0.016, 0.012], [0.016, 0.012], [0.02, 0.034]], 0.001);
  p.ball(look.skins[1] ?? look.pale, 0, -0.004, 0.013, 0.015, 0, 0.001);
  for (const s of [-1, 1]) p.disc(p.ink, s * 0.005, -0.006, 0.002);
}, tilt);
const person = (pen: Pen, x: number, y: number, size: number, draw: (pen: Pen) => void, mirror = false) => pen.at(x, y, size, draw, 0, mirror, 0.013);
const LISTEN: Pose = { ...STAND, arms: [[[0.12, -0.58], [0.2, -0.47]], [[-0.16, -0.62], [-0.02, -0.8]]] };

const ROOMS: readonly Room[] = [
  {
    // Bedroom
    head: [-0.09, -0.118],
    draw: (pen, look, roll) => {
      portrait(pen, look, 0.06, -0.17, 0.12);
      window4(pen, look, 0.16, -0.16);
      const cover = pick([look.red, look.blue, look.green], roll);
      pen.box(look.wood, -0.18, -0.19, 0.016, 0.19, 0.003);
      pen.box(look.wood, 0.1, -0.11, 0.016, 0.11, 0.003);
      pen.box(look.wood, -0.17, -0.05, 0.28, 0.025, 0.002);
      pen.box(look.pale, -0.165, -0.078, 0.27, 0.03, 0.008);
      pen.blob(look.pale, [[-0.16, -0.075], [-0.16, -0.112], [-0.09, -0.114], [-0.075, -0.08]]);
      pen.blob(cover, [[-0.04, -0.04], [-0.05, -0.098], [0.0, -0.112], [0.06, -0.1], [0.108, -0.092], [0.108, -0.034]]);
      for (let i = 0; i < 4; i++) pen.disc(look.gold, -0.02 + i * 0.034, -0.068 - (i % 2) * 0.014, 0.006);
      pen.box(look.wood, 0.145, -0.06, 0.05, 0.06, 0.003);
      pen.disc(look.gold, 0.17, -0.032, 0.004);
    },
    live: (pen, look, cast) => {
      // Sits up in bed
      person(pen, -0.1, 0.018, 0.17, (p) => drawPerson(p, cast, { ...SIT, neck: [-0.02, -0.6], arms: [[[0.1, -0.5], [0.24, -0.5]], [[-0.1, -0.52], [0.0, -0.7]]], legs: [[[0.2, -0.34], [0.4, -0.32]], [[0.2, -0.32], [0.4, -0.3]]] }, { hair: 0.6, mood: 'gasp' }));
      pen.blob(look.red, [[-0.12, -0.04], [-0.1, -0.082], [0.0, -0.104], [0.06, -0.1], [0.108, -0.092], [0.108, -0.034]]);
    },
  },
  {
    // Bathroom
    head: [0.02, -0.16],
    draw: (pen, look) => {
      const tile = withAlpha(look.pale, 0.24);
      for (let i = -6; i < 6; i++) for (let k = 0; k < 4; k++) if (mod(i + k, 2)) pen.box(tile, i * 0.04, -0.04 - k * 0.04, 0.04, 0.04, 0, 0);
      pen.limb(look.gold, 0.007, [0.13, -0.03], [0.13, -0.2], [0.09, -0.21]);
      pen.poly(look.gold, [[0.07, -0.2], [0.11, -0.2], [0.115, -0.188], [0.065, -0.188]]);
      pen.box(look.gold, -0.2, -0.2, 0.05, 0.065, 0.02);
      pen.box(lerpColor(look.blue, look.pale, 0.6), -0.193, -0.193, 0.036, 0.051, 0.014, 0.001);
      for (const x of [-0.09, 0.09]) pen.ball(look.gold, x, -0.008, 0.012);
      pen.blob(look.pale, [[-0.15, -0.09], [-0.12, -0.02], [-0.06, -0.008], [0.06, -0.008], [0.12, -0.02], [0.15, -0.09], [0, -0.082]]);
      for (const [x, y, r] of [[-0.1, -0.09, 0.014], [-0.07, -0.1, 0.018], [-0.02, -0.094, 0.013], [0.06, -0.1, 0.018], [0.1, -0.09, 0.013]]) pen.ball(lerpColor(look.blue, look.pale, 0.8), x, y, r);
      pen.at(-0.1, -0.108, 0.04, (p) => {
        p.blob(look.gold, [[-0.5, -0.4], [-0.1, -0.3], [0.1, -0.9], [0.5, -0.9], [0.6, -0.4], [0.3, 0.1], [-0.3, 0.1]], 0.05);
        p.poly(look.red, [[0.5, -0.75], [0.85, -0.65], [0.5, -0.55]], 0.04);
      });
    },
    live: (pen, look, cast) => {
      pen.clip((c) => c.rect(-0.2, -0.3, 0.4, 0.206), () => person(pen, 0.0, -0.028, 0.17, (p) => drawPerson(p, { ...cast, top: cast.skin }, { ...LISTEN, hip: [0, -0.3], neck: [0, -0.62], arms: [[[0.14, -0.5], [0.26, -0.62]], [[-0.16, -0.5], [-0.02, -0.68]]] }, { hair: 0.3, mood: 'gasp' })));
      for (const [x, y, r] of [[-0.05, -0.094, 0.014], [0.0, -0.09, 0.018], [0.04, -0.095, 0.013]]) pen.ball(lerpColor(look.blue, look.pale, 0.8), x, y, r);
    },
  },
  {
    // Kitchen
    head: [-0.03, -0.15],
    draw: (pen, look) => {
      pen.box(look.wood, -0.2, -0.17, 0.12, 0.01, 0.002);
      for (const [x, c] of [[-0.18, look.red], [-0.145, look.gold], [-0.11, look.green]] as const) pen.box(c, x - 0.011, -0.198, 0.022, 0.028, 0.005);
      for (const [x, r] of [[-0.03, 0.017], [0.01, 0.022]]) {
        pen.line(pen.ink, 0.004, [x, -0.27], [x, -0.22]);
        pen.ball(look.gold, x, -0.205, r);
      }
      const iron = lerpColor(look.ink, look.pale, 0.24);
      pen.box(iron, 0.05, -0.105, 0.14, 0.105, 0.006);
      pen.box(iron, 0.15, -0.28, 0.026, 0.18, 0.002);
      pen.box(look.gold, 0.075, -0.062, 0.06, 0.042, 0.004);
      for (const x of [0.09, 0.105, 0.12]) pen.line(iron, 0.005, [x, -0.06], [x, -0.022]);
      pen.blob(look.red, [[0.06, -0.11], [0.058, -0.148], [0.13, -0.148], [0.128, -0.11]]);
      pen.line(look.pale, 0.005, [0.08, -0.16], [0.086, -0.176], [0.08, -0.19]);
      pen.line(look.pale, 0.005, [0.106, -0.16], [0.112, -0.178], [0.106, -0.196]);
    },
    live: (pen, look, cast) => {
      person(pen, -0.03, 0, 0.18, (p) => {
        drawPerson(p, cast, { ...LISTEN, arms: [[[0.16, -0.6], [0.42, -0.72]], [[-0.16, -0.62], [-0.02, -0.8]]] }, { hem: -0.2, hair: 0.6 });
        p.blob(look.pale, [[0.02, -0.66], [0.09, -0.6], [0.11, -0.24], [0.02, -0.22]]);
      });
      pen.limb(look.wood, 0.007, [0.045, -0.13], [0.088, -0.15]);
    },
  },
  {
    // Library
    head: [-0.055, -0.115],
    draw: (pen, look, roll) => {
      pen.box(look.wood, 0.05, -0.25, 0.15, 0.25, 0.003);
      for (let row = 0; row < 4; row++) {
        pen.box(lerpColor(look.wood, pen.ink, 0.5), 0.058, -0.242 + row * 0.06, 0.134, 0.05, 0, 0.001);
        for (let i = 0; i < 9; i++) {
          const tall = 0.03 + 0.014 * mod(roll * 7 + i * 0.37 + row * 0.21, 1);
          if (mod(i * 3 + row * 5 + Math.floor(roll * 9), 8) === 0) continue;
          pen.box(pick([look.red, look.gold, look.green, look.blue, look.pale], mod(i * 0.23 + row * 0.41 + roll, 1)), 0.061 + i * 0.0144, -0.193 + row * 0.06 - tall, 0.0125, tall, 0.001, 0.0008);
        }
      }
      // Armchair with ears
      pen.blob(look.green, [[-0.17, -0.02], [-0.18, -0.12], [-0.165, -0.18], [-0.11, -0.19], [-0.085, -0.15], [-0.08, -0.06], [-0.08, -0.02]]);
      pen.box(look.green, -0.15, -0.075, 0.13, 0.055, 0.018);
      for (const x of [-0.14, -0.035]) pen.box(look.wood, x, -0.022, 0.012, 0.022, 0.002);
    },
    live: (pen, look, cast) => {
      person(pen, -0.085, 0.0, 0.175, (p) => {
        drawPerson(p, cast, { ...SIT, hip: [0, -0.34], neck: [0.02, -0.65], legs: [[[0.24, -0.36], [0.26, -0.04]], [[0.26, -0.33], [0.3, -0.04]]], arms: [[[0.12, -0.48], [0.28, -0.46]], [[-0.12, -0.52], [0.0, -0.72]]] }, { hair: 0.3 });
        p.poly(look.red, [[0.2, -0.42], [0.32, -0.36], [0.46, -0.42], [0.46, -0.58], [0.32, -0.53], [0.2, -0.58]]);
        p.poly(look.pale, [[0.22, -0.44], [0.32, -0.39], [0.44, -0.44], [0.44, -0.6], [0.32, -0.55], [0.22, -0.6]], 0.006);
      });
      pen.box(look.green, -0.16, -0.085, 0.03, 0.06, 0.012);
    },
  },
  {
    // Music room
    head: [-0.075, -0.125],
    draw: (pen, look) => {
      portrait(pen, look, -0.14, -0.18, -0.1);
      pen.box(look.wood, 0.02, -0.15, 0.16, 0.15, 0.005);
      pen.box(look.wood, 0.008, -0.158, 0.184, 0.014, 0.003);
      pen.box(look.wood, -0.012, -0.088, 0.06, 0.02, 0.002);
      pen.box(look.pale, -0.012, -0.093, 0.05, 0.008, 0.001);
      for (const x of [0.0, 0.012, 0.024]) pen.disc(pen.ink, x, -0.091, 0.0024);
      pen.box(look.wood, -0.008, -0.07, 0.01, 0.07, 0.001);
      for (const x of [0.07, 0.13]) {
        pen.box(look.gold, x - 0.012, -0.164, 0.024, 0.007, 0.001);
        pen.box(look.pale, x - 0.005, -0.192, 0.01, 0.028, 0.001);
        pen.blob(look.gold, [[x, -0.216], [x + 0.007, -0.2], [x, -0.192], [x - 0.007, -0.2]]);
      }
      pen.ball(look.red, -0.085, -0.052, 0.03, 0.009);
      pen.line(look.wood, 0.008, [-0.085, -0.045], [-0.085, -0.004]);
    },
    live: (pen, _, cast) => person(pen, -0.095, 0.0, 0.18, (p) => drawPerson(p, cast, { ...SIT, hip: [0.04, -0.34], neck: [0.05, -0.66], legs: [[[0.26, -0.34], [0.24, -0.03]], [[0.28, -0.31], [0.3, -0.03]]], arms: [[[0.2, -0.52], [0.48, -0.54]], [[-0.1, -0.54], [0.02, -0.72]]] }, { hair: 0.8, mood: 'gasp' })),
  },
  {
    // Dining room
    head: [-0.135, -0.13],
    draw: (pen, look) => {
      pen.line(look.gold, 0.005, [0, -0.29], [0, -0.23]);
      pen.line(look.gold, 0.006, [-0.05, -0.215], [-0.03, -0.2], [0, -0.225], [0.03, -0.2], [0.05, -0.215]);
      for (const x of [-0.05, 0, 0.05]) pen.blob(look.gold, [[x, -0.25], [x + 0.007, -0.235], [x, -0.227], [x - 0.007, -0.235]]);
      for (const x of [-0.06, 0.13]) pen.box(look.wood, x, -0.07, 0.012, 0.07, 0.001);
      pen.blob(look.pale, [[-0.095, -0.088], [0.165, -0.088], [0.17, -0.045], [0.135, -0.052], [0.1, -0.042], [0.06, -0.052], [0.02, -0.042], [-0.02, -0.052], [-0.06, -0.042], [-0.1, -0.048]]);
      // Jelly that trembles too
      pen.blob(look.red, [[0.0, -0.09], [0.004, -0.12], [0.02, -0.137], [0.05, -0.137], [0.066, -0.12], [0.07, -0.09]]);
      pen.ball(look.gold, 0.035, -0.144, 0.009);
      pen.box(look.gold, 0.12, -0.125, 0.009, 0.036, 0.001);
      pen.blob(look.gold, [[0.124, -0.15], [0.131, -0.135], [0.124, -0.128], [0.117, -0.135]]);
    },
    live: (pen, look, cast) => {
      pen.box(look.wood, -0.185, -0.13, 0.01, 0.13, 0.002);
      person(pen, -0.155, 0, 0.18, (p) => drawPerson(p, cast, { ...SIT, neck: [0.02, -0.62], arms: [[[0.14, -0.52], [0.3, -0.56]], [[-0.12, -0.5], [0.0, -0.7]]] }, { hair: 0.2 }));
      pen.limb(lerpColor(look.ink, look.pale, 0.6), 0.005, [-0.1, -0.105], [-0.085, -0.13]);
    },
  },
  {
    // Nursery
    head: [0.045, -0.105],
    draw: (pen, look, roll) => {
      window4(pen, look, -0.14, -0.17);
      for (const [i, c] of [look.red, look.gold, look.blue].entries()) pen.box(c, 0.13 + (i === 2 ? 0.014 : i * 0.03), i === 2 ? -0.056 : -0.028, 0.028, 0.028, 0.003);
      // Rocking horse
      const horse = pick([look.red, look.green, look.blue], roll);
      pen.at(-0.09, 0, 1, (p) => {
        p.line(look.wood, 0.01, [-0.065, -0.016], [0, -0.002], [0.065, -0.016]);
        for (const x of [-0.035, 0.035]) p.limb(horse, 0.012, [x, -0.055], [x * 1.3, -0.008]);
        p.blob(horse, [[-0.05, -0.05], [-0.045, -0.085], [0.03, -0.085], [0.04, -0.125], [0.07, -0.12], [0.084, -0.1], [0.055, -0.09], [0.045, -0.05]]);
        p.line(look.gold, 0.01, [0.036, -0.128], [0.026, -0.1]);
        p.line(look.gold, 0.01, [-0.05, -0.08], [-0.07, -0.05]);
        p.disc(p.ink, 0.06, -0.112, 0.003);
      });
      for (let i = 0; i < 5; i++) pen.poly(pick([look.red, look.gold, look.green], i / 5), [[0.0 + i * 0.04, -0.245 + Math.sin(i) * 0.004], [0.03 + i * 0.04, -0.245], [0.015 + i * 0.04, -0.215]]);
    },
    live: (pen, look, cast) => {
      person(pen, 0.045, 0, 0.135, (p) => drawPerson(p, cast, LISTEN, { hem: -0.14, hair: 0.8, mood: 'gasp' }));
      person(pen, 0.1, 0, 0.12, (p) => drawPerson(p, { ...cast, top: look.gold, low: look.blue }, { ...STAND, arms: [[[-0.1, -0.6], [-0.2, -0.6]], [[-0.1, -0.56], [-0.22, -0.52]]] }, { hair: 0.2 }), true);
    },
  },
  {
    // Laundry in the cellar: which of these are sheets?
    head: [-0.105, -0.155],
    draw: (pen, look) => {
      pen.line(look.wood, 0.005, [-0.22, -0.225], [0, -0.205], [0.22, -0.225]);
      const sheet = (x: number, w: number, color: string) => {
        pen.blob(color, [[x, -0.212], [x + w, -0.212], [x + w + 0.004, -0.11], [x + w * 0.7, -0.102], [x + w * 0.4, -0.112], [x - 0.003, -0.104]]);
        for (const dx of [0.012, w - 0.012]) pen.box(look.gold, x + dx - 0.003, -0.224, 0.006, 0.016, 0.001);
      };
      sheet(-0.02, 0.075, look.ghost);
      sheet(0.075, 0.06, look.red);
      sheet(0.155, 0.05, look.gold);
      for (const x of [0.005, 0.028]) pen.disc(pen.ink, x + 0.002, -0.17, 0.005, 0.007);
      pen.blob(look.wood, [[0.05, -0.07], [0.17, -0.07], [0.15, -0.004], [0.07, -0.004]]);
      for (const y of [-0.052, -0.026]) pen.line(pen.dark(look.wood), 0.003, [0.06, y], [0.16, y]);
      pen.blob(look.pale, [[0.055, -0.068], [0.07, -0.1], [0.11, -0.092], [0.15, -0.102], [0.166, -0.068]]);
    },
    live: (pen, look, cast) => {
      person(pen, -0.105, 0, 0.18, (p) => drawPerson(p, cast, { ...LISTEN, arms: [[[0.16, -0.7], [0.3, -0.86]], [[-0.16, -0.62], [-0.02, -0.8]]] }, { hair: 0.6 }));
      pen.box(look.gold, -0.055, -0.17, 0.006, 0.016, 0.001);
    },
  },
  {
    // Hall with the old clock and a visitor
    head: [-0.075, -0.155],
    draw: (pen, look) => {
      pen.box(look.wood, 0.07, -0.24, 0.07, 0.24, 0.004);
      pen.poly(look.wood, [[0.062, -0.238], [0.105, -0.272], [0.148, -0.238]]);
      pen.ball(look.pale, 0.105, -0.203, 0.026);
      pen.line(pen.ink, 0.004, [0.105, -0.203], [0.105, -0.22]);
      pen.line(pen.ink, 0.004, [0.105, -0.203], [0.117, -0.197]);
      pen.box(lerpColor(look.wood, pen.ink, 0.5), 0.085, -0.16, 0.04, 0.12, 0.003, 0.001);
      pen.line(look.gold, 0.004, [0.105, -0.16], [0.112, -0.085]);
      pen.ball(look.gold, 0.113, -0.075, 0.012);
      portrait(pen, look, -0.01, -0.175, -0.14);
      pen.limb(look.wood, 0.007, [-0.19, 0], [-0.19, -0.2]);
      for (const s of [-1, 1]) pen.line(look.wood, 0.006, [-0.19, -0.17], [-0.19 + s * 0.022, -0.19]);
      pen.blob(look.red, [[-0.185, -0.17], [-0.16, -0.15], [-0.155, -0.075], [-0.19, -0.07]]);
      pen.blob(look.red, [[-0.2, -0.006], [0.05, -0.006], [0.062, 0.002], [-0.21, 0.002]], 0.001);
    },
    live: (pen, look, cast) => {
      person(pen, -0.075, 0, 0.18, (p) => {
        // Detective with a magnifying glass
        drawPerson(p, cast, { ...LISTEN, arms: [[[0.16, -0.62], [0.3, -0.66]], [[-0.16, -0.62], [-0.02, -0.8]]] }, { hair: 0.2 });
        p.limb(look.wood, 0.03, [0.3, -0.66], [0.34, -0.74]);
        p.ball(look.gold, 0.37, -0.82, 0.08);
        p.ball(lerpColor(look.blue, look.pale, 0.7), 0.37, -0.82, 0.055, 0.055, 0, 0.004);
        p.blob(look.wood, [[-0.1, -0.93], [-0.06, -1.02], [0.08, -1.02], [0.13, -0.94], [0.2, -0.91], [0.02, -0.92], [-0.15, -0.88]]);
      });
    },
  },
];

function drawTree(pen: Pen, look: Look, roll: number) {
  const bark = lerpColor(look.wood, pen.ink, 0.45);
  const lean = (roll - 0.5) * 0.08;
  for (const [y, s, long] of [[-0.24, -1, 0.1], [-0.3, 1, 0.12], [-0.4, -1, 0.09], [-0.46, 1, 0.07]]) {
    const x = lean * (-y / 0.5);
    pen.limb(bark, 0.012, [x, y], [x + s * long * 0.6, y - 0.05], [x + s * long, y - 0.04]);
    pen.limb(bark, 0.007, [x + s * long * 0.55, y - 0.046], [x + s * long * 0.7, y - 0.1]);
  }
  pen.blob(bark, [[-0.045, 0.01], [-0.02, -0.12], [lean * 0.6 - 0.013, -0.34], [lean, -0.56], [lean * 0.6 + 0.015, -0.34], [0.024, -0.12], [0.05, 0.01]]);
  // An owl who has heard everything
  pen.at(lean * 0.6 + 0.09, -0.352, 0.055, (p) => {
    p.blob(look.gold, [[-0.4, 0], [-0.46, -0.7], [-0.4, -1.1], [0, -0.95], [0.4, -1.1], [0.46, -0.7], [0.4, 0]], 0.05);
    for (const s of [-1, 1]) {
      p.ball(look.pale, s * 0.18, -0.68, 0.17, 0.17, 0, 0.04);
      p.disc(p.ink, s * 0.18, -0.68, 0.07);
    }
  });
}

// scheme-mode: semantic — a dark street, warm rooms for the living and cool ones for the ghosts, balloons in the lightest colour
export const hauntedHouseWhispers: PatternGenerator = {
  name: 'haunted-house-whispers',
  displayName: 'Haunted House Whispers',
  description:
    'Crooked old houses cut open at night: funny ghosts whisper through the walls in trembling, dripping, torn and see-through speech balloons, and what was a moon arrives next door as a banana. Fukidashi, comic, Halloween, spooky rooms.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const roomSize = getParam(options, paramDefs, 'roomSize');
    const whispers = getParam(options, paramDefs, 'whispers');
    const ghosts = getParam(options, paramDefs, 'ghosts');
    // Rooms shrink more slowly than the slider grows, so the small pictures stay readable.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.7;
    const place = forkPlaces(rand);
    const { width, height } = enterVisibleFrame(ctx, options);
    // Always whole streets one above the other, so no house is cut at the bottom edge
    const streets = Math.max(1, Math.round(height / Math.max(Math.min(width, height) / granularity, 110)));
    const unit = height / streets;

    const palette = readPalette(bg, fgColors);
    const { pale, ink, night, single, brights, paint } = palette;
    const [red, gold, green, blue] = [paint(5, 0.4), paint(44, 0), paint(125, 0.6), paint(212, 0.8)];
    const [slide, skyRoll, roomRoll, ghostRoll, rumourRoll, voiceRoll, quiet] = rolls(place(0), 7);
    const deep = (color: string, by: number) => (single ? lerpColor(ink, pale, (1 - by) * 0.7) : lerpColor(color, ink, by));
    const look: Look = {
      ...palette,
      red: single ? lerpColor(ink, pale, 0.3) : red,
      gold: single ? lerpColor(ink, pale, 0.82) : gold,
      green: single ? lerpColor(ink, pale, 0.42) : green,
      blue: single ? lerpColor(ink, pale, 0.34) : blue,
      wood: single ? lerpColor(ink, pale, 0.24) : lerpColor(lerpColor(red, gold, 0.45), ink, 0.52),
      ghost: single ? lerpColor(ink, pale, 0.88) : lerpColor(pale, blue, 0.16),
      sheet: pale,
    };
    const sky = deep(pick([blue, blue, nearestHue(brights, 290), green], skyRoll), night ? 0.7 : 0.58);

    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, ink, unit, 0.0026);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const ROOM = 0.45 * roomSize;
    const WIDE = ROOM * 2 + 0.04;
    const PITCH = WIDE + 0.15;
    /** Spreads the silent ghosts evenly over the houses */
    const silent = (n: number) => mod(quiet + n * 0.382, 1) > whispers;
    const STOREY = 0.305;

    for (let street = 0; street < streets; street++) {
      const top = -halfY + street;
      const ground = top + 0.965;
      const [streetSlide, moonRoll] = rolls(place(1, street), 2);
      const start = ((street ? streetSlide : 0.25 + slide * 0.5) - 0.5) * PITCH;
      ctx.fillStyle = sky;
      ctx.fillRect(-halfX, top, halfX * 2, 1);
      // Moon, mist and bats
      const moonX = (moonRoll - 0.5) * Math.min(halfX * 1.4, 1.6);
      for (const [r, by] of [[0.21, 0.1], [0.155, 0.2]]) pen.disc(lerpColor(sky, look.gold, by), moonX, top + 0.16, r);
      pen.disc(look.gold, moonX, top + 0.16, 0.105);
      for (const [dx, dy, r] of [[-0.03, -0.02, 0.02], [0.035, 0.03, 0.026], [0.02, -0.05, 0.012]]) pen.disc(lerpColor(look.gold, sky, 0.16), moonX + dx, top + 0.16 + dy, r);
      const mist = lerpColor(sky, single ? pale : blue, 0.16);
      for (let i = Math.floor(-halfX / 0.4) - 1; i * 0.4 < halfX + 0.4; i++) {
        const [dx, dy, s, flap] = rolls(place(2, street, i), 4);
        const [x, y] = [(i + dx) * 0.4, top + 0.06 + dy * 0.4];
        pen.blob(mist, [[x - 0.2 - s * 0.1, y], [x - 0.08, y - 0.03], [x + 0.06, y - 0.022], [x + 0.22 + s * 0.1, y], [x + 0.06, y + 0.018], [x - 0.08, y + 0.016]], 0);
        if (flap < 0.5) pen.at(x, top + 0.05 + s * 0.12, 0.07, (p) => {
          for (const side of [-1, 1]) p.poly(ink, [[0, -0.1], [side * 0.25, -0.3], [side * 0.55, -0.1], [side * 0.4, 0], [side * 0.26, 0.02], [side * 0.14, 0.12], [0, 0.12]], 0);
          p.blob(ink, [[-0.09, -0.1], [-0.1, -0.28], [0, -0.2], [0.1, -0.28], [0.09, -0.1], [0, 0.2]], 0);
        }, (flap - 0.25) * 0.8);
      }
      const soil = deep(green, 0.62);
      pen.box(soil, -halfX - 0.1, ground, halfX * 2 + 0.2, 0.06, 0);

      const houses: number[] = [];
      for (let n = Math.floor((-halfX - start) / PITCH) - 1; start + n * PITCH < halfX + PITCH; n++) houses.push(n);
      const words: (() => void)[] = [];
      for (const n of houses) {
        const own = place(3, street, n);
        const [leanRoll, bendRoll, roofRoll, woodRoll, swayRoll, chimney, treeRoll, attic] = rolls(own, 8);
        const middle = start + (n + 0.5) * PITCH;
        // Bare tree and fence between the houses
        const gapX = middle + PITCH / 2;
        for (let k = -3; k <= 3; k++) pen.poly(lerpColor(look.wood, pale, 0.2), [[gapX + k * 0.026 - 0.008, ground], [gapX + k * 0.026 - 0.008, ground - 0.06], [gapX + k * 0.026, ground - 0.074 - (k % 2) * 0.004], [gapX + k * 0.026 + 0.008, ground - 0.06], [gapX + k * 0.026 + 0.008, ground]]);
        pen.box(lerpColor(look.wood, pale, 0.2), gapX - 0.09, ground - 0.044, 0.18, 0.009, 0);
        pen.at(gapX, ground + 0.004, 0.98, (p) => drawTree(p, look, treeRoll));
        if (Math.abs(middle) > halfX + PITCH * 0.7) continue;

        // Nothing in these houses is straight.
        const lean = (leanRoll - 0.5) * 0.07;
        const tilt = (bendRoll - 0.5) * 0.04;
        const bend = ([x, y]: Dot): Dot => [
          middle + x * (1 + 0.05 * Math.sin(-y * 4 + swayRoll * 3)) + lean * (-y / 0.6) ** 1.4 + 0.012 * Math.sin(-y * 9 + swayRoll * 6) * Math.min(1, -y * 5),
          ground + y + (x * tilt + 0.01 * Math.sin(x * 7 + swayRoll * 6)) * Math.min(1, -y * 4),
        ];
        const shape = (dots: readonly Dot[]) => dots.map(([x, y]) => bend([x, Math.min(y, -0.0001)]));
        const eaves = -STOREY * 2;
        const half = WIDE / 2;
        const [woodColor, roofColor] = [deep(pick([red, nearestHue(brights, 290), blue, green], woodRoll), 0.55), deep(pick([red, blue, nearestHue(brights, 290), green], roofRoll), 0.36)];
        const line = (a: Dot, b: Dot, count = 6): Dot[] => Array.from({ length: count + 1 }, (_, k) => [mix(a[0], b[0], k / count), mix(a[1], b[1], k / count)]);

        // Chimney, then the walls
        const [cx, cy] = [(chimney < 0.5 ? -1 : 1) * half * 0.55, eaves - 0.2];
        pen.poly(deep(red, 0.4), shape([[cx - 0.034, cy + 0.12], [cx - 0.038, cy - 0.07], [cx + 0.038, cy - 0.07], [cx + 0.034, cy + 0.12]]));
        pen.poly(deep(red, 0.2), shape([[cx - 0.048, cy - 0.065], [cx - 0.048, cy - 0.09], [cx + 0.048, cy - 0.09], [cx + 0.048, cy - 0.065]]));
        pen.poly(woodColor, shape([...line([-half, 0], [-half, eaves]), ...line([half, eaves], [half, 0])]));
        for (let k = 1; k < 20; k++) pen.line(lerpColor(woodColor, ink, 0.4), 0.003, ...shape(line([-half, (k / 20) * eaves], [half, (k / 20) * eaves])));

        // Roof like a hat, with shingles and a hole in the gable
        const peak: Dot = [(roofRoll - 0.5) * 0.12, eaves - 0.302];
        const roof = shape([[-half - 0.06, eaves + 0.018], [-half * 0.62, eaves - 0.12], [-half * 0.3 + peak[0], eaves - 0.24], peak, [half * 0.3 + peak[0], eaves - 0.24], [half * 0.62, eaves - 0.12], [half + 0.06, eaves + 0.018]]);
        const roofTrace = (c: Ctx) => {
          c.moveTo(...roof[0]);
          c.bezierCurveTo(roof[1][0], roof[1][1] + 0.03, roof[2][0], roof[2][1] + 0.04, ...roof[3]);
          c.bezierCurveTo(roof[4][0], roof[4][1] + 0.04, roof[5][0], roof[5][1] + 0.03, ...roof[6]);
          c.closePath();
        };
        pen.form(roofColor, roofTrace);
        pen.clip(roofTrace, () => {
          for (let k = 0; k < 12; k++) for (let m = -10; m <= 10; m++) {
            const [x, y] = bend([(m + (k % 2) / 2) * 0.052, eaves - 0.31 + k * 0.03]);
            pen.blob(mod(m * 3 + k * 5, 7) === 0 ? lerpColor(roofColor, pale, 0.14) : roofColor, [[x - 0.026, y - 0.02], [x + 0.026, y - 0.02], [x + 0.024, y + 0.012], [x, y + 0.02], [x - 0.024, y + 0.012]], 0.0016);
          }
        });
        pen.line(ink, 0.005, bend(peak), bend([peak[0], peak[1] - 0.022]));
        const [vx, vy] = bend([peak[0], peak[1] - 0.026]);
        pen.poly(look.gold, [[vx - 0.03, vy], [vx + 0.02, vy - 0.012], [vx + 0.034, vy], [vx + 0.02, vy + 0.012]]);

        // Attic
        const [ax, ay] = bend([0, eaves - 0.012]);
        const loft = (c: Ctx) => {
          c.moveTo(ax - 0.17, ay);
          c.lineTo(ax - 0.135, ay - 0.09);
          c.quadraticCurveTo(ax - 0.05, ay - 0.175, ax + 0.005, ay - 0.19);
          c.quadraticCurveTo(ax + 0.06, ay - 0.165, ax + 0.135, ay - 0.085);
          c.lineTo(ax + 0.165, ay);
          c.closePath();
        };
        pen.form(deep(blue, 0.62), loft, 0.008);
        pen.clip(loft, () => {
          for (const s of [-1, 1]) pen.line(look.wood, 0.01, [ax + s * 0.15, ay - 0.06], [ax, ay - 0.17]);
          pen.at(ax - 0.1, ay, 1, (p) => {
            p.box(look.wood, -0.05, -0.05, 0.085, 0.05, 0.004);
            p.blob(look.wood, [[-0.054, -0.048], [-0.06, -0.09], [0.026, -0.096], [0.036, -0.05]]);
            p.box(look.gold, -0.014, -0.044, 0.014, 0.018, 0.002);
          });
          // Cobweb
          for (let k = 0; k < 4; k++) pen.line(withAlpha(pale, 0.6), 0.002, [ax + 0.15, ay - 0.09], [ax + 0.15 - 0.07 * Math.cos(k * 0.45), ay - 0.09 + 0.07 * Math.sin(k * 0.45)]);
          for (const r of [0.026, 0.048]) pen.line(withAlpha(pale, 0.6), 0.002, ...[0, 0.45, 0.9, 1.35].map((k): Dot => [ax + 0.15 - r * Math.cos(k), ay - 0.09 + r * Math.sin(k)]));
        });

        // Four rooms: on every floor one is haunted and one is lived in.
        const kinds: { x: number; floor: number; haunted: boolean; room: Room; roll: number; cast: Cast; own: Rand; wide: number }[] = [];
        for (let floor = 0; floor < 2; floor++) {
          const [who] = rolls(place(4, street, n, floor), 1);
          for (const side of [0, 1]) {
            const cell = place(5, street, n, floor * 2 + side);
            const [s, h, t, l, roll] = rolls(cell, 5);
            const shirt = pick(brights, t);
            const skin = contrastingColor(shirt, [pick(palette.skins, s), ...palette.skins], 1.3);
            const cast: Cast = { skin, hair: contrastingColor(skin, [pick(palette.hairs, h), ink, pale], 1.6), top: shirt, low: contrastingColor(shirt, [pick([ink, pale, ...brights], l), ink, pale], 1.3), shoe: ink };
            kinds.push({ x: (side - 0.5) * (ROOM + 0.012), floor, haunted: (who < 0.5) === (side === 0), room: ROOMS[mod((n * 2 + street * 3 + floor) * 4 + side * 2 + (side ? 3 : 0) + Math.floor(roomRoll * 9), ROOMS.length)], roll, cast, own: cell, wide: ROOM });
          }
        }
        for (const { x, floor, haunted, room, roll, cast } of kinds) {
          const base = -floor * STOREY - 0.012;
          const [l, r, u] = [x - ROOM / 2 + 0.008, x + ROOM / 2 - 0.008, base - STOREY + 0.026];
          const box = shape([...line([l, base], [l, u], 3), ...line([l, u], [r, u], 5), ...line([r, u], [r, base], 3), ...line([r, base], [l, base], 5)]);
          const paper = haunted ? deep(pick([blue, nearestHue(brights, 290), blue], roll), 0.5) : single ? lerpColor(ink, pale, 0.66) : lerpColor(pick([gold, green, red, gold], roll), pale, night ? 0.24 : 0.4);
          const trace = (c: Ctx) => {
            box.forEach((dot, k) => (k ? c.lineTo(...dot) : c.moveTo(...dot)));
            c.closePath();
          };
          pen.form(paper, trace, 0.006);
          pen.clip(trace, () => {
            const [fx, fy] = bend([x, base]);
            const [gx, gy] = bend([x + 0.1, base]);
            pen.at(fx, fy, ROOM / 0.45, (p) => {
              // Wallpaper with stripes or sprigs
              const motif = lerpColor(paper, haunted ? pale : ink, 0.12);
              for (let k = -6; k <= 6; k++) {
                if (roll < 0.5) p.box(motif, k * 0.04 - 0.01, -0.32, 0.016, 0.34, 0, 0);
                else for (let m = 0; m < 7; m++) p.blob(motif, [[(k + (m % 2) / 2) * 0.042, -0.02 - m * 0.044 - 0.012], [(k + (m % 2) / 2) * 0.042 + 0.007, -0.02 - m * 0.044], [(k + (m % 2) / 2) * 0.042, -0.02 - m * 0.044 + 0.012], [(k + (m % 2) / 2) * 0.042 - 0.007, -0.02 - m * 0.044]], 0);
              }
              p.box(lerpColor(look.wood, paper, 0.15), -0.3, -0.007, 0.6, 0.03, 0, 0.001);
              room.draw(p, look, roll);
              if (!haunted) room.live(p, look, cast, roll);
              else p.box(withAlpha(deep(blue, 0.6), 0.2), -0.3, -0.35, 0.6, 0.4, 0, 0);
            }, Math.atan2(gy - fy, gx - fx));
          });
        }

        // Ghosts and their whispers lie over the walls, because no wall stops them.
        for (let floor = 0; floor < 2; floor++) {
          const speaker = kinds.find((k) => k.floor === floor && k.haunted)!;
          const hearer = kinds.find((k) => k.floor === floor && !k.haunted)!;
          const [dx, dy, spin, extra, voiceShift] = rolls(speaker.own, 5);
          const way = Math.sign(hearer.x - speaker.x);
          const kind = mod(n * 5 + floor * 2 + street * 3 + Math.floor(ghostRoll * 12), 12);
          const base = -floor * STOREY - 0.012;
          const [gx, gy] = bend([speaker.x - way * (0.03 + dx * 0.05), base - 0.012 - dy * 0.02]);
          const upside = spin < 0.2;
          const size = 0.165 * roomSize;
          words.push(() => {
            pen.at(gx, upside ? gy - size * 1.36 : gy, size, (p) => drawGhost(p, look, kind, dx), upside ? Math.PI : (dy - 0.5) * 0.16, upside ? way > 0 : way < 0, 0.014);
            if (extra < ghosts * 0.75) {
              // A small one looks through the floor or out of the wall.
              const [sx, sy] = bend([speaker.x - way * ROOM * 0.36, base + 0.035]);
              pen.clip((c) => c.rect(sx - 0.1, sy - 0.2, 0.2, 0.19), () => pen.at(sx, sy, 0.085, (p) => drawGhost(p, look, mod(kind + 5, 12), dy), 0.1, way < 0, 0.018));
            }
          });
          if (silent(n * 3 + floor + street * 5)) continue;
          const voice = VOICES[mod(n * 3 + floor * 2 + street + Math.floor(voiceRoll * 7 + voiceShift * 1.4), VOICES.length)];
          const pair = RUMOURS[mod(n * 3 + floor + street * 5 + Math.floor(rumourRoll * 10), RUMOURS.length)];
          words.push(() => {
            const [bx, by] = bend([way * 0.012, base - 0.224]);
            const [hx, hy] = bend([hearer.x + hearer.room.head[0] * roomSize, base + hearer.room.head[1] * roomSize]);
            const mouth: Dot = [gx + way * size * 0.13 - bx, (upside ? gy - size * 0.78 : gy - size * 0.58) - by];
            pen.at(bx, by, 1, (p) => drawWhisper(p, look, voice, 0.36 * roomSize, 0.142, -way, [mouth[0] + way * 0.018, mouth[1]], [hx - bx - way * 0.004, hy - by - 0.036], pair, dx, upside));
          });
        }
        // Up in the attic somebody talks to the cat on the roof.
        const [aRoll, aSide] = rolls(place(6, street, n), 2);
        if (attic < ghosts) words.push(() => {
          const side = chimney < 0.5 ? 1 : -1;
          pen.at(ax + side * 0.035, ay - 0.004, 0.125, (p) => drawGhost(p, look, mod(n * 5 + street * 3 + 7 + Math.floor(ghostRoll * 12), 12), aRoll), 0, side < 0, 0.018);
          const [rx, ry] = bend([side * half * 0.62, eaves - 0.125]);
          pen.at(rx, ry + 0.01, 0.085, (p) => {
            p.limb(ink, 0.1, [-0.2, -0.1], [-0.5, -0.16], [-0.56, -0.5]);
            p.blob(ink, [[-0.3, 0], [-0.3, -0.36], [-0.06, -0.62], [0.14, -0.56], [0.18, 0]], 0.02);
            for (const s of [-1, 1]) p.poly(ink, [[0.06 + s * 0.17, -0.8], [0.06 + s * 0.19, -1.06], [0.06 + s * 0.02, -0.92]], 0.02);
            p.ball(ink, 0.06, -0.74, 0.21, 0.18, 0, 0.02);
            for (const x of [0.0, 0.15]) {
              p.disc(look.gold, x, -0.76, 0.05, 0.06);
              p.disc(ink, x, -0.76, 0.018, 0.05);
            }
          }, side * 0.5, side > 0);
          if (silent(n * 3 + 2 + street * 5)) return;
          const [bx, by] = [ax + side * 0.2, top + 0.115 + aSide * 0.02];
          const picture = RUMOURS[mod(n * 3 + 2 + street * 5 + Math.floor(rumourRoll * 10), RUMOURS.length)][0];
          pen.at(bx, by, 1, (p) => drawWhisper(p, look, VOICES[mod(n * 3 + 4 + street + Math.floor(voiceRoll * 7), VOICES.length)], 0.165, 0.128, -side, [ax + side * 0.056 - bx, ay - 0.075 - by], undefined, [picture], aRoll));
        });
      }
      words.forEach((draw) => draw());
      // Grass in front
      for (let i = Math.floor(-halfX / 0.05); i * 0.05 < halfX + 0.05; i++) {
        const [dx, tall] = rolls(place(7, street, i), 2);
        const x = (i + dx) * 0.05;
        for (const k of [-1, 0, 1]) pen.line(lerpColor(soil, single ? pale : green, 0.4), 0.0045, [x + k * 0.005, ground + 0.022], [x + k * 0.011, ground + 0.004 - tall * 0.014]);
      }
    }
    ctx.restore();
  },
};
