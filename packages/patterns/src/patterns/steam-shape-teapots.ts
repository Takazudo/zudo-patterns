import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'potSize', label: 'Pot Size', min: 0.85, max: 1.15, step: 0.01, defaultValue: 1 },
  { type: 'slider', key: 'steam', label: 'Steam', min: 0.4, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'visions', label: 'Visions', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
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
  wall: string;
  red: string;
  gold: string;
  green: string;
  blue: string;
  wood: string;
}

// ── Visions: silhouettes about one unit wide, right way up, y down ──────────

/** Outline of a limb along a path that is `wide[i]` thick at its points */
function strip(path: readonly Dot[], wide: readonly number[]): Dot[] {
  const sides = path.map(([x, y], i): [Dot, Dot] => {
    const [a, b] = [path[Math.max(0, i - 1)], path[Math.min(path.length - 1, i + 1)]];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const by = wide[Math.min(i, wide.length - 1)] / 2 / (Math.hypot(dx, dy) || 1);
    return [[x - dy * by, y + dx * by], [x + dy * by, y - dx * by]];
  });
  return [...sides.map(([left]) => left), ...sides.map(([, right]) => right).reverse()];
}
const ball = (x: number, y: number, rx: number, ry = rx): Dot[] => Array.from({ length: 12 }, (_, i) => [x + Math.cos((i / 12) * TAU) * rx, y + Math.sin((i / 12) * TAU) * ry]);

interface Vision {
  parts: readonly (readonly Dot[])[];
  holes?: readonly (readonly Dot[])[];
  /** Where the steam comes in */
  root: Dot;
}
const VISIONS: Record<string, Vision> = {
  whale: {
    root: [0, 0.2],
    parts: [
      [[-0.44, -0.12], [-0.3, 0.02], [-0.16, -0.08], [0.08, -0.17], [0.32, -0.13], [0.48, 0.02], [0.45, 0.16], [0.26, 0.25], [0, 0.23], [-0.22, 0.14], [-0.38, 0]],
      [[-0.4, -0.02], [-0.5, -0.12], [-0.62, -0.12], [-0.54, -0.22], [-0.44, -0.22], [-0.38, -0.32], [-0.3, -0.2], [-0.34, -0.08]],
      [[0.12, 0.18], [0.14, 0.36], [0.0, 0.33], [-0.04, 0.2]],
      strip([[0.22, -0.14], [0.2, -0.28], [0.1, -0.38], [0.0, -0.33]], [0.035, 0.045, 0.05, 0.03]),
      strip([[0.24, -0.14], [0.27, -0.28], [0.37, -0.36], [0.46, -0.3]], [0.035, 0.045, 0.05, 0.03]),
    ],
    holes: [ball(0.33, 0.03, 0.026), strip([[0.47, 0.1], [0.34, 0.14], [0.2, 0.1]], [0.012, 0.022, 0.012])],
  },
  dancer: {
    root: [0, 0.32],
    parts: [
      ball(0.03, -0.31, 0.055, 0.062), ball(-0.02, -0.38, 0.034),
      strip([[0.02, -0.27], [0.01, -0.17], [-0.02, -0.06]], [0.06, 0.1, 0.075]),
      [[-0.27, -0.01], [-0.16, -0.1], [0, -0.12], [0.16, -0.1], [0.25, -0.02], [0.12, 0.01], [-0.02, 0.05], [-0.14, 0.03]],
      strip([[0, 0], [0.02, 0.18], [0.0, 0.4]], [0.085, 0.055, 0.02]),
      strip([[-0.02, 0], [-0.2, 0.1], [-0.42, 0.02]], [0.085, 0.055, 0.02]),
      strip([[0.03, -0.23], [0.16, -0.28], [0.22, -0.4]], [0.05, 0.036, 0.024]),
      strip([[0, -0.23], [-0.13, -0.24], [-0.26, -0.32]], [0.05, 0.036, 0.024]),
    ],
  },
  dragon: {
    root: [-0.14, 0.12],
    parts: [
      strip([[-0.54, 0.08], [-0.46, 0.24], [-0.3, 0.26], [-0.18, 0.12], [-0.06, 0], [0.1, 0.03], [0.24, 0], [0.32, -0.14], [0.34, -0.22]], [0.02, 0.06, 0.1, 0.15, 0.18, 0.17, 0.13, 0.1, 0.09]),
      [[0.26, -0.2], [0.28, -0.31], [0.4, -0.34], [0.58, -0.25], [0.6, -0.19], [0.46, -0.15], [0.34, -0.12]],
      strip([[0.34, -0.29], [0.26, -0.38], [0.18, -0.4]], [0.05, 0.03, 0.012]),
      [[-0.02, -0.02], [0, -0.2], [-0.1, -0.4], [-0.2, -0.28], [-0.3, -0.36], [-0.3, -0.2], [-0.42, -0.2], [-0.24, -0.06], [-0.12, 0.04]],
      strip([[0.12, 0.08], [0.16, 0.2], [0.28, 0.22]], [0.08, 0.05, 0.03]),
      strip([[-0.14, 0.12], [-0.08, 0.26], [0.04, 0.28]], [0.1, 0.055, 0.03]),
    ],
    holes: [ball(0.41, -0.255, 0.022), strip([[-0.06, -0.06], [-0.12, -0.2], [-0.12, -0.32]], [0.012, 0.014, 0.008]), strip([[-0.12, -0.02], [-0.22, -0.14], [-0.27, -0.27]], [0.012, 0.014, 0.008])],
  },
  mountains: {
    root: [0, 0.26],
    parts: [
      [[-0.56, 0.28], [-0.42, 0.08], [-0.34, 0.1], [-0.2, -0.14], [-0.13, -0.08], [0.0, -0.36], [0.06, -0.3], [0.15, -0.08], [0.22, -0.16], [0.36, 0.06], [0.42, 0.04], [0.56, 0.28], [0, 0.31]],
      ball(0.36, -0.27, 0.075),
    ],
    holes: [strip([[-0.1, -0.1], [-0.05, -0.17], [-0.02, -0.12], [0.02, -0.18], [0.06, -0.11], [0.11, -0.13]], [0.02]), strip([[-0.3, 0.05], [-0.22, -0.02], [-0.17, 0.05], [-0.1, 0]], [0.016]), strip([[0.18, 0], [0.24, -0.06], [0.28, 0.02], [0.33, 0]], [0.016])],
  },
  train: {
    root: [0.05, 0.14],
    parts: [
      [[-0.06, -0.14], [0.26, -0.14], [0.36, -0.1], [0.36, 0.04], [0.26, 0.08], [-0.06, 0.08]],
      [[-0.2, -0.24], [-0.02, -0.24], [-0.02, 0.09], [-0.2, 0.09]],
      strip([[-0.25, -0.26], [0.03, -0.26]], [0.045]),
      strip([[0.23, -0.12], [0.23, -0.2], [0.23, -0.28]], [0.05, 0.05, 0.1]),
      ball(0.24, 0.13, 0.065), ball(0.1, 0.13, 0.065), ball(-0.1, 0.11, 0.092),
      [[0.32, 0.04], [0.46, 0.18], [0.32, 0.18]],
      [[-0.54, -0.14], [-0.29, -0.14], [-0.29, 0.09], [-0.54, 0.09]], ball(-0.48, 0.14, 0.05), ball(-0.35, 0.14, 0.05),
      strip([[-0.32, 0.06], [-0.18, 0.06]], [0.03]),
      ball(0.12, -0.36, 0.052), ball(0.0, -0.4, 0.062), ball(-0.14, -0.4, 0.05),
    ],
    holes: [[[-0.16, -0.18], [-0.06, -0.18], [-0.06, -0.07], [-0.16, -0.07]], [[-0.5, -0.09], [-0.43, -0.09], [-0.43, 0], [-0.5, 0]], [[-0.4, -0.09], [-0.33, -0.09], [-0.33, 0], [-0.4, 0]], ball(0.24, 0.13, 0.022), ball(0.1, 0.13, 0.022), ball(-0.1, 0.11, 0.03)],
  },
  ship: {
    root: [0, 0.3],
    parts: [
      [[-0.4, 0.06], [-0.2, 0.1], [0.2, 0.1], [0.44, 0.04], [0.32, 0.25], [0, 0.28], [-0.26, 0.25]],
      strip([[0, 0.1], [0, -0.42]], [0.024]),
      [[0.04, -0.38], [0.16, -0.26], [0.32, -0.04], [0.28, 0.03], [0.04, 0.03]],
      [[-0.04, -0.34], [-0.14, -0.2], [-0.3, 0.0], [-0.04, 0.03]],
      [[0, -0.42], [-0.12, -0.4], [-0.02, -0.36]],
      strip([[-0.54, 0.34], [-0.42, 0.29], [-0.3, 0.34], [-0.18, 0.3], [-0.06, 0.35], [0.06, 0.3], [0.18, 0.35], [0.3, 0.3], [0.42, 0.34], [0.54, 0.29]], [0.03]),
    ],
    holes: [ball(-0.12, 0.17, 0.024), ball(0.02, 0.18, 0.024), ball(0.16, 0.17, 0.024)],
  },
  swan: {
    root: [-0.05, 0.24],
    parts: [
      [[-0.48, -0.08], [-0.32, -0.16], [-0.12, -0.12], [0.06, 0.0], [0.2, 0.02], [0.24, 0.14], [0.08, 0.26], [-0.2, 0.27], [-0.38, 0.16]],
      strip([[0.14, 0.12], [0.26, 0], [0.24, -0.14], [0.16, -0.26], [0.22, -0.36]], [0.15, 0.1, 0.075, 0.07, 0.08]),
      [[0.18, -0.4], [0.28, -0.42], [0.36, -0.35], [0.5, -0.29], [0.36, -0.28], [0.24, -0.3]],
    ],
    holes: [ball(0.29, -0.355, 0.016), strip([[-0.4, 0], [-0.2, 0.0], [-0.02, 0.1]], [0.008, 0.018, 0.01]), strip([[-0.34, 0.09], [-0.18, 0.08], [-0.04, 0.17]], [0.008, 0.018, 0.01])],
  },
  horse: {
    root: [-0.04, 0.06],
    parts: [
      strip([[-0.28, -0.05], [-0.16, -0.05], [0, -0.02], [0.18, -0.07]], [0.17, 0.21, 0.18, 0.2]),
      strip([[0.14, -0.08], [0.26, -0.22], [0.32, -0.3]], [0.19, 0.13, 0.1]),
      [[0.24, -0.34], [0.3, -0.44], [0.34, -0.37], [0.42, -0.28], [0.52, -0.18], [0.46, -0.12], [0.34, -0.2], [0.26, -0.24]],
      strip([[0.22, -0.36], [0.12, -0.3], [0.02, -0.32]], [0.07, 0.06, 0.01]), strip([[0.18, -0.26], [0.08, -0.2], [-0.02, -0.22]], [0.07, 0.05, 0.01]),
      strip([[-0.34, -0.1], [-0.46, -0.18], [-0.6, -0.08]], [0.05, 0.09, 0.015]),
      strip([[0.18, -0.02], [0.36, 0.02], [0.34, 0.16]], [0.1, 0.055, 0.035]), strip([[0.12, 0], [0.28, 0.14], [0.44, 0.13]], [0.1, 0.055, 0.035]),
      strip([[-0.28, 0], [-0.34, 0.14], [-0.5, 0.14]], [0.14, 0.06, 0.035]), strip([[-0.2, 0.02], [-0.2, 0.2], [-0.34, 0.3]], [0.13, 0.06, 0.035]),
    ],
    holes: [ball(0.37, -0.28, 0.016)],
  },
  octopus: {
    root: [0, 0.06],
    parts: [
      ball(0, -0.18, 0.2, 0.21),
      ...[-1, 1].flatMap((s): Dot[][] => [
        strip([[s * 0.06, 0], [s * 0.16, 0.14], [s * 0.36, 0.1], [s * 0.46, -0.04], [s * 0.38, -0.1]], [0.12, 0.08, 0.065, 0.045, 0.02]),
        strip([[s * 0.05, 0], [s * 0.14, 0.2], [s * 0.32, 0.28], [s * 0.48, 0.2]], [0.1, 0.08, 0.06, 0.02]),
        strip([[s * 0.03, 0], [s * 0.06, 0.2], [s * 0.14, 0.36], [s * 0.26, 0.38]], [0.1, 0.07, 0.05, 0.02]),
      ]),
    ],
    holes: [ball(-0.075, -0.12, 0.034), ball(0.075, -0.12, 0.034), strip([[-0.05, -0.03], [0, -0.012], [0.05, -0.03]], [0.01, 0.018, 0.01])],
  },
  elephant: {
    root: [-0.1, 0.1],
    parts: [
      ball(-0.12, -0.06, 0.29, 0.21), ball(0.22, -0.14, 0.15, 0.16),
      strip([[0.32, -0.1], [0.42, 0.04], [0.4, 0.2], [0.5, 0.26]], [0.12, 0.085, 0.06, 0.04]),
      ...[[-0.32, 0.02], [-0.16, 0.06], [0.02, 0.06], [0.14, 0.02]].map(([x, y]) => strip([[x, y], [x + 0.01, 0.2], [x + 0.015, 0.31]], [0.13, 0.1, 0.11])),
      strip([[-0.38, -0.08], [-0.48, 0.02], [-0.5, 0.14]], [0.03, 0.02, 0.035]),
      strip([[0.3, 0.0], [0.42, -0.02], [0.52, -0.1]], [0.05, 0.03, 0.012]),
    ],
    holes: [ball(0.29, -0.17, 0.02), strip([[0.16, -0.27], [0.03, -0.22], [0.02, -0.06], [0.12, 0.02], [0.18, -0.06]], [0.018])],
  },
  cat: {
    root: [0, 0.28],
    parts: [
      [[-0.2, 0.34], [-0.24, 0.14], [-0.12, -0.08], [0.1, -0.08], [0.18, 0.12], [0.2, 0.34], [0, 0.37]],
      ball(0.0, -0.2, 0.17, 0.145), [[-0.16, -0.24], [-0.16, -0.42], [-0.04, -0.33]], [[0.16, -0.24], [0.16, -0.42], [0.04, -0.33]],
      strip([[-0.14, 0.3], [-0.36, 0.3], [-0.44, 0.1], [-0.34, -0.06], [-0.42, -0.18]], [0.08, 0.09, 0.075, 0.065, 0.03]),
      ...[-1, 1].map((s) => strip([[s * 0.12, -0.18], [s * 0.32, -0.21]], [0.018, 0.012])),
    ],
    holes: [ball(-0.07, -0.21, 0.026, 0.034), ball(0.07, -0.21, 0.026, 0.034), strip([[-0.04, -0.13], [0, -0.115], [0.04, -0.13]], [0.014]), strip([[0, 0.12], [0, 0.35]], [0.014])],
  },
  balloon: {
    root: [0.02, 0.32],
    parts: [
      [[0, -0.42], [0.2, -0.36], [0.28, -0.18], [0.2, 0], [0.07, 0.13], [-0.07, 0.13], [-0.2, 0], [-0.28, -0.18], [-0.2, -0.36]],
      [[-0.075, 0.22], [0.075, 0.22], [0.06, 0.34], [-0.06, 0.34]],
      strip([[-0.07, 0.12], [-0.06, 0.24]], [0.016]), strip([[0.07, 0.12], [0.06, 0.24]], [0.016]),
      [[0.3, 0.16], [0.36, 0.08], [0.44, 0.1], [0.5, 0.06], [0.58, 0.13], [0.54, 0.2], [0.36, 0.21]],
      [[-0.56, -0.02], [-0.5, -0.1], [-0.42, -0.08], [-0.36, -0.02], [-0.4, 0.04], [-0.52, 0.04]],
    ],
    holes: [strip([[-0.03, -0.38], [-0.13, -0.18], [-0.04, 0.1]], [0.012, 0.018, 0.012]), strip([[0.03, -0.38], [0.13, -0.18], [0.04, 0.1]], [0.012, 0.018, 0.012])],
  },
  curl: {
    root: [0, 0.3],
    parts: [strip([[0, 0.4], [0.06, 0.24], [-0.08, 0.1], [-0.2, -0.08], [-0.12, -0.28], [0.08, -0.3], [0.16, -0.16], [0.06, -0.06], [-0.02, -0.14]], [0.02, 0.05, 0.08, 0.1, 0.1, 0.08, 0.06, 0.05, 0.02])],
  },
};
const NAMES = Object.keys(VISIONS).filter((name) => name !== 'curl');

/** Points along a closed smooth line through the given ones */
function smooth(points: readonly Dot[]): Dot[] {
  const n = points.length;
  return points.flatMap((b, i) => {
    const [a, c, d] = [points[mod(i - 1, n)], points[(i + 1) % n], points[(i + 2) % n]];
    return [0, 1 / 3, 2 / 3].map((t): Dot => {
      const at = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
      return [at(0), at(1)];
    });
  });
}

/** How far it is to the edge of a silhouette: below 0 inside, above 0 outside */
class Distance {
  static readonly COLUMNS = 66;
  static readonly ROWS = 52;
  static readonly LEFT = -0.72;
  static readonly TOP = -0.56;
  static readonly STEP = 0.0222;
  readonly values: Float32Array;
  constructor({ parts, holes = [] }: Vision) {
    const { COLUMNS, ROWS, LEFT, TOP, STEP } = Distance;
    this.values = new Float32Array(COLUMNS * ROWS);
    const outlines = [...parts, ...holes].map(smooth);
    const far = (outline: readonly Dot[], x: number, y: number) => {
      let [best, inside] = [Infinity, false];
      for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
        const [[ax, ay], [bx, by]] = [outline[j], outline[i]];
        const [dx, dy] = [bx - ax, by - ay];
        const t = clamp(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1));
        best = Math.min(best, (x - ax - dx * t) ** 2 + (y - ay - dy * t) ** 2);
        if (ay > y !== by > y && x < (dx * (y - ay)) / dy + ax) inside = !inside;
      }
      return Math.sqrt(best) * (inside ? -1 : 1);
    };
    for (let row = 0; row < ROWS; row++) for (let column = 0; column < COLUMNS; column++) {
      const [x, y] = [LEFT + column * STEP, TOP + row * STEP];
      let value = Infinity;
      outlines.forEach((outline, i) => {
        value = i < parts.length ? Math.min(value, far(outline, x, y)) : Math.max(value, -far(outline, x, y));
      });
      this.values[row * COLUMNS + column] = value;
    }
  }
  at(x: number, y: number) {
    const { COLUMNS, ROWS, LEFT, TOP, STEP } = Distance;
    const [u, v] = [clamp((x - LEFT) / STEP, 0, COLUMNS - 1.001), clamp((y - TOP) / STEP, 0, ROWS - 1.001)];
    const [i, k] = [Math.floor(u), Math.floor(v)];
    const [s, t] = [u - i, v - k];
    const at = k * COLUMNS + i;
    return mix(mix(this.values[at], this.values[at + 1], s), mix(this.values[at + COLUMNS], this.values[at + COLUMNS + 1], s), t);
  }
}

/** The same number between 0 and 1 for the same place */
const grit = (i: number, k: number) => mod(Math.sin(i * 127.1 + k * 311.7) * 43758.5453, 1);

/**
 * Steam as threads that keep their distance. Near the edge of the silhouette they run along it, further away
 * they drift upwards, so the figure is only made of the flow. `gap` is the space between two threads.
 */
function drawVision(pen: Pen, field: Distance, vision: Vision, gap: number, colors: readonly [string, string], roll: number, amount: number) {
  const { ctx } = pen;
  const drift = (x: number, y: number) => -Math.PI / 2 + 0.75 * Math.sin(x * 4.1 + roll * 9 + y * 3) + 0.7 * Math.sin(y * 6.3 + roll * 21 - x * 2.1);
  const heading = (x: number, y: number, hug: number): Dot => {
    const e = 0.012;
    const [gx, gy] = [field.at(x + e, y) - field.at(x - e, y), field.at(x, y + e) - field.at(x, y - e)];
    const steep = Math.hypot(gx, gy) || 1;
    const near = Math.exp(-((field.at(x, y) / hug) ** 2));
    const a = drift(x, y);
    const [dx, dy] = [mix(Math.cos(a), -gy / steep, near), mix(Math.sin(a), gx / steep, near)];
    const long = Math.hypot(dx, dy) || 1;
    return [dx / long, dy / long];
  };
  const lines: { points: Dot[]; tone: number }[] = [];
  const weave = (space: number, step: number, longest: number, hug: number, free: (far: number) => boolean, tone: (x: number, y: number, far: number) => number, salt: number) => {
    const [columns, rows] = [Math.ceil(1.44 / space), Math.ceil(1.14 / space)];
    const taken = new Int16Array(columns * rows);
    const cellOf = (x: number, y: number) => {
      const [i, k] = [Math.floor((x + 0.72) / space), Math.floor((y + 0.56) / space)];
      return i < 0 || k < 0 || i >= columns || k >= rows ? -1 : k * columns + i;
    };
    let id = 0;
    const seeds = Array.from({ length: columns * rows }, (_, at) => at).filter((at) => mod(at % columns, 2) === mod(Math.floor(at / columns), 2));
    seeds.sort((a, b) => grit(a, salt) - grit(b, salt));
    // The edge goes first, so the figure is clear.
    const spots = seeds.map((at): [number, number, number] => {
      const [x, y] = [(at % columns + 0.5) * space - 0.72, (Math.floor(at / columns) + 0.5) * space - 0.56];
      return [x, y, field.at(x, y)];
    }).filter(([, , far]) => free(far));
    for (const [x, y] of [...spots.filter(([, , far]) => Math.abs(far) < space * 1.5), ...spots.filter(([, , far]) => Math.abs(far) >= space * 1.5)]) {
      if (taken[cellOf(x, y)]) continue;
      id++;
      const walk = (way: number) => {
        const points: Dot[] = [];
        let [px, py] = [x, y];
        for (let n = 0; n < longest; n++) {
          const [dx, dy] = heading(px, py, hug);
          [px, py] = [px + dx * step * way, py + dy * step * way];
          const cell = cellOf(px, py);
          if (cell < 0 || (taken[cell] && taken[cell] !== id) || !free(field.at(px, py))) break;
          taken[cell] = id;
          points.push([px, py]);
        }
        return points;
      };
      taken[cellOf(x, y)] = id;
      const points = [...walk(-1).reverse(), [x, y] as Dot, ...walk(1)];
      if (points.length > 3) lines.push({ points, tone: tone(...points[Math.floor(points.length / 2)], field.at(...points[Math.floor(points.length / 2)])) });
    }
  };
  const fade = (y: number) => 1 - 0.62 * clamp((-y - 0.08) / 0.34);
  // Loose steam around the figure
  weave(gap * mix(4.6, 2.6, amount), gap * 1.6, 40, 0.035, (far) => far > gap * 1.4 && far < 0.22, (_, y, far) => 0.42 * fade(y) * (1 - far / 0.26), 3);
  // Soft body
  ctx.fillStyle = withAlpha(colors[0], 0.2);
  ctx.beginPath();
  for (const part of vision.parts) through(ctx, part, true);
  ctx.fill('nonzero');
  weave(gap, gap * 0.8, 70, 0.05, (far) => far < -gap * 0.25, (x, y, far) => (0.76 + 0.2 * Math.sin(x * 9 + y * 7 + roll * 6) + (far > -gap * 2 ? 0.08 : 0)) * fade(y), 7);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const LEVELS = 7;
  for (let level = 0; level < LEVELS; level++) for (const tint of [0, 1] as const) {
    const own = lines.filter(({ tone }, i) => clamp(Math.floor(tone * LEVELS), 0, LEVELS - 1) === level && (i % 5 === 2 ? 1 : 0) === tint);
    if (!own.length) continue;
    const tone = (level + 0.6) / LEVELS;
    ctx.strokeStyle = withAlpha(colors[tint], clamp(0.14 + tone * 0.86));
    ctx.lineWidth = Math.max(gap * mix(0.34, 0.68, tone), 0.7 / pen.pixel);
    ctx.beginPath();
    for (const { points } of own) points.forEach(([x, y], n) => (n ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.stroke();
  }
}

// ── Pots, about one unit wide, standing on y = 0. `spout` lets the steam out. ─

interface Pot {
  spout: Dot;
  draw: (pen: Pen, look: Look, a: string, b: string) => void;
}
const shine = (pen: Pen, look: Look, color: string, ...points: Dot[]) => pen.line(lerpColor(color, look.pale, 0.6), 0.035, ...points);
const POTS: readonly Pot[] = [
  {
    // Round teapot with dots
    spout: [0.6, -0.56],
    draw: (pen, look, a, b) => {
      pen.limb(a, 0.07, [-0.28, -0.44], [-0.52, -0.46], [-0.54, -0.2], [-0.3, -0.14]);
      pen.blob(a, [[0.26, -0.12], [0.46, -0.24], [0.52, -0.46], [0.62, -0.58], [0.54, -0.6], [0.4, -0.5], [0.28, -0.42]]);
      pen.ball(a, 0, -0.29, 0.35, 0.29);
      pen.box(a, -0.18, -0.04, 0.36, 0.05, 0.02);
      for (const [x, y] of [[-0.2, -0.32], [-0.06, -0.18], [0.1, -0.34], [0.22, -0.2], [-0.06, -0.44], [-0.2, -0.14]]) pen.ball(b, x, y, 0.045);
      pen.blob(b, [[-0.2, -0.53], [-0.12, -0.62], [0.12, -0.62], [0.2, -0.53]]);
      pen.ball(b, 0, -0.66, 0.05);
      shine(pen, look, a, [-0.27, -0.32], [-0.22, -0.44], [-0.14, -0.5]);
    },
  },
  {
    // Tall coffee pot with a swan neck
    spout: [0.5, -0.78],
    draw: (pen, look, a, b) => {
      pen.limb(b, 0.06, [-0.16, -0.72], [-0.42, -0.7], [-0.4, -0.36], [-0.22, -0.26]);
      pen.limb(a, 0.075, [0.18, -0.24], [0.36, -0.34], [0.34, -0.66], [0.48, -0.76]);
      pen.blob(a, [[-0.26, 0], [-0.3, -0.18], [-0.18, -0.5], [-0.15, -0.78], [0.15, -0.78], [0.18, -0.5], [0.3, -0.18], [0.26, 0], [0, 0.02]]);
      for (const y of [-0.62, -0.56]) pen.line(b, 0.024, [-0.16, y], [0, y + 0.03], [0.16, y]);
      for (let i = -1; i <= 1; i++) pen.blob(b, [[i * 0.15, -0.34], [i * 0.15 + 0.05, -0.24], [i * 0.15, -0.14], [i * 0.15 - 0.05, -0.24]], 0.008);
      pen.poly(a, [[-0.17, -0.78], [0, -0.98], [0.17, -0.78]]);
      pen.ball(b, 0, -1.0, 0.045);
      shine(pen, look, a, [-0.17, -0.2], [-0.12, -0.44]);
    },
  },
  {
    // Iron kettle with a high handle
    spout: [0.54, -0.4],
    draw: (pen, look, _, b) => {
      const iron = lerpColor(look.ink, look.pale, 0.2);
      pen.limb(iron, 0.05, [-0.26, -0.4], [-0.24, -0.74], [0, -0.84], [0.24, -0.74], [0.26, -0.4]);
      pen.limb(look.wood, 0.075, [-0.1, -0.83], [0, -0.845], [0.1, -0.83]);
      pen.blob(iron, [[0.28, -0.22], [0.46, -0.3], [0.56, -0.44], [0.48, -0.46], [0.3, -0.38]]);
      pen.blob(iron, [[-0.4, -0.16], [-0.34, -0.36], [-0.16, -0.44], [0.16, -0.44], [0.34, -0.36], [0.4, -0.16], [0.26, 0], [-0.26, 0]]);
      for (let row = 0; row < 3; row++) for (let i = -4; i <= 4; i++) pen.disc(lerpColor(iron, look.pale, 0.42), i * 0.076 + (row % 2) * 0.038, -0.3 + row * 0.07, 0.016);
      pen.blob(iron, [[-0.18, -0.43], [-0.1, -0.5], [0.1, -0.5], [0.18, -0.43]]);
      pen.ball(b, 0, -0.53, 0.04);
    },
  },
  {
    // Samovar: the steam comes from the crown.
    spout: [0, -1.06],
    draw: (pen, look, a, b) => {
      const metal = look.gold;
      pen.box(metal, -0.2, -0.08, 0.4, 0.08, 0.02);
      pen.box(metal, -0.07, -0.18, 0.14, 0.12, 0.01);
      for (const s of [-1, 1]) pen.limb(a, 0.05, [s * 0.26, -0.64], [s * 0.44, -0.62], [s * 0.4, -0.44], [s * 0.26, -0.46]);
      pen.blob(metal, [[-0.12, -0.17], [-0.3, -0.42], [-0.28, -0.72], [-0.16, -0.8], [0.16, -0.8], [0.28, -0.72], [0.3, -0.42], [0.12, -0.17]]);
      pen.box(metal, -0.2, -0.86, 0.4, 0.07, 0.02);
      pen.box(a, -0.1, -0.96, 0.2, 0.1, 0.02);
      for (const x of [-0.16, 0, 0.16]) pen.line(pen.dark(metal), 0.012, [x * 0.7, -0.24], [x * 1.3, -0.5], [x, -0.77]);
      pen.ball(b, 0, -0.56, 0.085);
      pen.limb(metal, 0.05, [0.0, -0.32], [0.0, -0.26]);
      pen.limb(a, 0.036, [-0.06, -0.36], [0.06, -0.36]);
      shine(pen, look, metal, [-0.22, -0.46], [-0.21, -0.68]);
    },
  },
  {
    // Whistling kettle with a bird on its beak
    spout: [0.56, -0.62],
    draw: (pen, look, a, b) => {
      pen.limb(look.ink, 0.06, [-0.24, -0.46], [-0.2, -0.76], [0.14, -0.8], [0.24, -0.5]);
      pen.blob(a, [[0.22, -0.2], [0.42, -0.34], [0.54, -0.48], [0.46, -0.54], [0.2, -0.44]]);
      pen.blob(a, [[-0.42, -0.02], [-0.4, -0.2], [-0.26, -0.46], [0, -0.55], [0.26, -0.46], [0.4, -0.2], [0.42, -0.02], [0, 0.01]]);
      pen.box(b, -0.42, -0.1, 0.84, 0.06, 0.02);
      pen.ball(look.ink, 0, -0.58, 0.045);
      pen.blob(b, [[0.42, -0.52], [0.46, -0.64], [0.56, -0.64], [0.6, -0.56], [0.52, -0.5]]);
      pen.poly(look.gold, [[0.59, -0.62], [0.68, -0.6], [0.59, -0.57]]);
      pen.disc(look.ink, 0.55, -0.6, 0.014);
      shine(pen, look, a, [-0.3, -0.2], [-0.2, -0.38], [-0.08, -0.46]);
    },
  },
  {
    // Glass pot with a flower that opens
    spout: [0.52, -0.6],
    draw: (pen, look, a, b) => {
      const glass = lerpColor(look.blue, look.pale, 0.72);
      pen.limb(glass, 0.05, [-0.28, -0.5], [-0.5, -0.46], [-0.48, -0.2], [-0.3, -0.14]);
      pen.blob(glass, [[0.26, -0.22], [0.42, -0.36], [0.54, -0.62], [0.46, -0.62], [0.26, -0.42]]);
      const body: Dot[] = [[-0.3, -0.02], [-0.36, -0.28], [-0.2, -0.56], [0.2, -0.56], [0.36, -0.28], [0.3, -0.02], [0, 0]];
      pen.blob(glass, body);
      pen.clip((c) => through(c, body, true), () => {
        pen.box(lerpColor(look.gold, look.red, 0.3), -0.5, -0.4, 1, 0.5, 0, 0);
        for (let i = 0; i < 7; i++) {
          const t = -Math.PI * (0.12 + (i / 6) * 0.76);
          pen.blob(i % 2 ? a : look.pale, [[0, -0.06], [Math.cos(t - 0.2) * 0.14, -0.06 + Math.sin(t - 0.2) * 0.14], [Math.cos(t) * 0.24, -0.06 + Math.sin(t) * 0.24], [Math.cos(t + 0.2) * 0.14, -0.06 + Math.sin(t + 0.2) * 0.14]], 0.008);
        }
      });
      pen.box(b, -0.2, -0.62, 0.4, 0.07, 0.025);
      pen.ball(b, 0, -0.66, 0.045);
      pen.line(look.pale, 0.03, [-0.26, -0.24], [-0.24, -0.4], [-0.17, -0.5]);
    },
  },
  {
    // Cat pot: the paw pours, the tail is the handle.
    spout: [0.52, -0.62],
    draw: (pen, look, a, b) => {
      pen.limb(a, 0.08, [-0.24, -0.14], [-0.5, -0.12], [-0.52, -0.42], [-0.36, -0.56]);
      pen.limb(a, 0.11, [0.2, -0.26], [0.42, -0.36], [0.48, -0.56]);
      pen.blob(a, [[-0.3, 0], [-0.32, -0.26], [-0.18, -0.48], [0.18, -0.48], [0.32, -0.26], [0.3, 0], [0, 0.02]]);
      pen.blob(b, [[-0.14, 0], [-0.16, -0.2], [0, -0.32], [0.16, -0.2], [0.14, 0]]);
      for (const s of [-1, 1]) pen.blob(a, [[s * 0.22, -0.62], [s * 0.24, -0.9], [s * 0.06, -0.78]]);
      pen.ball(a, 0, -0.62, 0.25, 0.19);
      for (const s of [-1, 1]) {
        pen.line(look.ink, 0.026, [s * 0.13, -0.63], [s * 0.09, -0.66], [s * 0.05, -0.63]);
        for (const y of [-0.58, -0.54]) pen.line(look.ink, 0.012, [s * 0.14, y], [s * 0.3, y - 0.02 + (y + 0.56) * 1.4]);
      }
      pen.blob(look.red, [[-0.03, -0.6], [0.03, -0.6], [0, -0.565]], 0.006);
      pen.line(look.ink, 0.014, [-0.05, -0.53], [0, -0.55], [0.05, -0.53]);
    },
  },
  {
    // Cottage: the chimney smokes.
    spout: [0.2, -0.96],
    draw: (pen, look, a, b) => {
      pen.limb(a, 0.06, [-0.3, -0.42], [-0.5, -0.4], [-0.48, -0.14], [-0.3, -0.1]);
      pen.blob(a, [[0.28, -0.14], [0.44, -0.24], [0.56, -0.46], [0.48, -0.48], [0.28, -0.32]]);
      pen.box(a, -0.32, -0.46, 0.64, 0.46, 0.05);
      pen.box(look.wood, -0.09, -0.26, 0.18, 0.26, 0.07);
      pen.disc(look.gold, 0.05, -0.12, 0.016);
      for (const s of [-1, 1]) {
        pen.box(look.pale, s * 0.21 - 0.065, -0.34, 0.13, 0.13, 0.02);
        pen.line(pen.dark(a), 0.014, [s * 0.21, -0.33], [s * 0.21, -0.22]);
      }
      pen.box(b, 0.14, -0.94, 0.12, 0.3, 0.01);
      pen.poly(b, [[-0.42, -0.44], [-0.02, -0.86], [0.42, -0.44]]);
      for (const [x, y] of [[-0.16, -0.55], [0, -0.55], [0.16, -0.55], [-0.08, -0.65], [0.08, -0.65], [0, -0.75]]) pen.line(lerpColor(b, look.pale, 0.55), 0.02, [x - 0.05, y - 0.02], [x, y + 0.02], [x + 0.05, y - 0.02]);
    },
  },
  {
    // Two pots, one on the other
    spout: [0.42, -0.94],
    draw: (pen, look, a, b) => {
      pen.limb(look.wood, 0.075, [-0.28, -0.34], [-0.52, -0.38]);
      pen.blob(a, [[0.24, -0.12], [0.42, -0.24], [0.52, -0.42], [0.44, -0.44], [0.24, -0.3]]);
      pen.blob(a, [[-0.3, 0], [-0.36, -0.2], [-0.22, -0.46], [0.22, -0.46], [0.36, -0.2], [0.3, 0], [0, 0.01]]);
      pen.limb(look.wood, 0.06, [-0.16, -0.76], [-0.38, -0.82]);
      pen.blob(b, [[0.14, -0.64], [0.3, -0.74], [0.42, -0.96], [0.34, -0.96], [0.14, -0.78]]);
      pen.blob(b, [[-0.18, -0.48], [-0.24, -0.64], [-0.14, -0.84], [0.14, -0.84], [0.24, -0.64], [0.18, -0.48]]);
      pen.blob(a, [[-0.12, -0.84], [-0.06, -0.92], [0.06, -0.92], [0.12, -0.84]]);
      pen.ball(look.gold, 0, -0.95, 0.034);
      for (let i = -2; i <= 2; i++) pen.ball(b, i * 0.11, -0.2 + Math.abs(i) * 0.012, 0.034);
      shine(pen, look, b, [-0.15, -0.62], [-0.09, -0.76]);
    },
  },
  {
    // Stove pot with eight sides
    spout: [0.34, -0.9],
    draw: (pen, look, a, b) => {
      pen.limb(look.ink, 0.075, [-0.16, -0.82], [-0.4, -0.78], [-0.36, -0.5]);
      pen.poly(a, [[-0.26, 0], [-0.19, -0.42], [0.19, -0.42], [0.26, 0]]);
      pen.poly(a, [[-0.2, -0.5], [-0.24, -0.88], [0.34, -0.92], [0.2, -0.5]]);
      pen.box(b, -0.21, -0.5, 0.42, 0.08, 0.01);
      for (const x of [-0.08, 0.08]) {
        pen.line(pen.dark(a), 0.014, [x * 1.3, -0.02], [x, -0.4]);
        pen.line(pen.dark(a), 0.014, [x, -0.52], [x * 1.25, -0.86]);
      }
      pen.poly(b, [[-0.23, -0.89], [0, -1.0], [0.27, -0.91]]);
      pen.ball(look.ink, 0, -1.03, 0.045);
      shine(pen, look, a, [-0.17, -0.1], [-0.13, -0.36]);
    },
  },
  {
    // Big cup on a saucer
    spout: [0, -0.5],
    draw: (pen, look, a, b) => {
      pen.ball(b, 0, -0.03, 0.46, 0.05);
      pen.limb(a, 0.065, [0.28, -0.4], [0.5, -0.4], [0.46, -0.18], [0.22, -0.14]);
      pen.blob(a, [[-0.33, -0.48], [-0.3, -0.24], [-0.14, -0.05], [0.14, -0.05], [0.3, -0.24], [0.33, -0.48], [0, -0.5]]);
      pen.ball(look.wood, 0, -0.48, 0.32, 0.055);
      pen.line(b, 0.036, [-0.3, -0.34], [-0.15, -0.26], [0, -0.34], [0.15, -0.26], [0.3, -0.34]);
    },
  },
];

// ── Things between the pots, about one unit wide ────────────────────────────

type Treat = (pen: Pen, look: Look, roll: number) => void;
const biscuit = (pen: Pen, look: Look, x: number, y: number, kind: number) => {
  const dough = lerpColor(look.gold, look.wood, 0.36);
  if (kind === 0) {
    pen.ball(dough, x, y, 0.14, 0.13);
    for (const [dx, dy] of [[-0.05, -0.05], [0.05, -0.02], [-0.02, 0.05], [0.06, 0.06]]) pen.disc(look.ink, x + dx, y + dy, 0.022);
  } else if (kind === 1) {
    pen.form(dough, (c) => {
      for (let i = 0; i <= 24; i++) c.lineTo(x + Math.cos((i / 24) * TAU) * (i % 2 ? 0.15 : 0.12), y + Math.sin((i / 24) * TAU) * (i % 2 ? 0.14 : 0.115));
    });
    pen.ball(look.red, x, y, 0.06);
  } else {
    pen.line(pen.dark(dough), 0.09, [x - 0.02, y + 0.1], [x - 0.13, y], [x - 0.07, y - 0.1], [x + 0.02, y], [x + 0.08, y - 0.1], [x + 0.13, y], [x + 0.02, y + 0.1]);
    pen.line(dough, 0.06, [x - 0.02, y + 0.1], [x - 0.13, y], [x - 0.07, y - 0.1], [x + 0.02, y], [x + 0.08, y - 0.1], [x + 0.13, y], [x + 0.02, y + 0.1]);
  }
};
const TREATS: readonly Treat[] = [
  (pen, look, roll) => {
    // Plate of biscuits
    const first = Math.floor(roll * 3);
    [[-0.26, -0.18], [0.02, -0.17], [0.28, -0.18], [-0.12, -0.36], [0.16, -0.36], [0.02, -0.53]].forEach(([x, y], i) => biscuit(pen, look, x, y, (i + first) % 3));
    pen.blob(look.pale, [[-0.52, -0.1], [-0.3, -0.02], [0.3, -0.02], [0.52, -0.1], [0.3, 0.02], [-0.3, 0.02]]);
  },
  (pen, look, roll) => {
    // Cup of tea
    const color = pick(look.brights, roll);
    pen.ball(look.pale, 0, -0.03, 0.44, 0.055);
    pen.limb(color, 0.055, [0.22, -0.34], [0.4, -0.34], [0.36, -0.14], [0.16, -0.12]);
    pen.blob(color, [[-0.27, -0.42], [-0.24, -0.2], [-0.1, -0.05], [0.1, -0.05], [0.24, -0.2], [0.27, -0.42]]);
    pen.ball(lerpColor(look.gold, look.red, 0.3), 0, -0.42, 0.26, 0.045);
    pen.line(look.pale, 0.04, [-0.22, -0.28], [0, -0.22], [0.22, -0.28]);
  },
  (pen, look) => {
    // Cream cake with a cherry, one slice gone
    pen.ball(look.blue, 0, -0.03, 0.46, 0.05);
    pen.box(look.wood, -0.34, -0.4, 0.68, 0.36, 0.03);
    pen.box(look.red, -0.34, -0.26, 0.68, 0.07, 0, 0.006);
    pen.blob(look.pale, [[-0.37, -0.32], [-0.38, -0.48], [0.38, -0.48], [0.37, -0.32], [0.28, -0.4], [0.18, -0.3], [0.08, -0.39], [-0.04, -0.29], [-0.16, -0.39], [-0.27, -0.3]]);
    for (const x of [-0.24, 0, 0.24]) pen.ball(look.red, x, -0.52, 0.055);
  },
  (pen, look, roll) => {
    // Jam with a cloth cap
    const jam = roll < 0.5 ? look.red : lerpColor(look.gold, look.red, 0.4);
    pen.box(lerpColor(look.pale, look.blue, 0.2), -0.24, -0.5, 0.48, 0.5, 0.08);
    pen.box(jam, -0.21, -0.42, 0.42, 0.39, 0.06, 0);
    pen.box(look.pale, -0.13, -0.32, 0.26, 0.18, 0.02);
    pen.ball(jam, 0, -0.23, 0.05);
    pen.blob(look.green, [[-0.34, -0.44], [-0.2, -0.52], [-0.16, -0.64], [0.16, -0.64], [0.2, -0.52], [0.34, -0.44], [0.18, -0.49], [0, -0.45], [-0.18, -0.49]]);
  },
  (pen, look) => {
    // Sugar lumps with tongs
    pen.blob(look.gold, [[-0.36, -0.26], [-0.26, -0.06], [0, -0.01], [0.26, -0.06], [0.36, -0.26]]);
    for (const [x, y, a] of [[-0.18, -0.3, 0.2], [0.02, -0.31, -0.1], [0.2, -0.3, 0.3], [-0.08, -0.44, -0.2], [0.12, -0.45, 0.15]]) pen.at(x, y, 1, (p) => p.box(look.pale, -0.075, -0.075, 0.15, 0.15, 0.02), a);
    pen.limb(lerpColor(look.ink, look.pale, 0.5), 0.03, [0.2, -0.5], [0.42, -0.72], [0.3, -0.48]);
  },
  (pen, look) => {
    // Lemon and two slices
    pen.blob(look.gold, [[-0.34, -0.16], [-0.24, -0.3], [-0.04, -0.3], [0.08, -0.16], [-0.04, -0.03], [-0.24, -0.03]]);
    for (const [x, y] of [[0.16, -0.13], [0.34, -0.12]]) {
      pen.ball(look.gold, x, y, 0.13);
      pen.disc(look.pale, x, y, 0.1);
      for (let i = 0; i < 6; i++) pen.line(look.gold, 0.02, [x, y], [x + Math.cos((i / 6) * TAU) * 0.1, y + Math.sin((i / 6) * TAU) * 0.1]);
    }
  },
];

/** Patterns of the cloth that hangs down, between x = 0 and 1 and y = 0 and 1 */
type Cloth = (pen: Pen, wide: number, tall: number, a: string, b: string) => void;
const CLOTHS: readonly Cloth[] = [
  (pen, wide, tall, a) => {
    const step = 0.052;
    for (let x = -Math.ceil(wide / step); x * step < wide; x++) if (mod(x, 2)) pen.box(withAlpha(a, 0.55), x * step, 0, step, tall, 0, 0);
    for (let y = 0; y * step < tall; y++) if (y % 2 === 0) pen.box(withAlpha(a, 0.55), -wide, y * step, wide * 2, step, 0, 0);
  },
  (pen, wide, tall, a, b) => {
    for (let x = -Math.ceil(wide / 0.09); x * 0.09 < wide; x++) for (let y = 0; y < 3; y++) {
      const [cx, cy] = [(x + (y % 2) / 2) * 0.09, 0.03 + y * 0.055];
      if (cy > tall) continue;
      for (let k = 0; k < 5; k++) pen.disc(a, cx + Math.cos((k / 5) * TAU) * 0.012, cy + Math.sin((k / 5) * TAU) * 0.012, 0.0085);
      pen.disc(b, cx, cy, 0.007);
    }
  },
  (pen, wide, tall, a, b) => {
    const step = 0.07;
    for (let x = -Math.ceil(wide / step); x * step < wide; x++) {
      pen.poly(a, [[x * step, tall * 0.28], [(x + 0.5) * step, tall * 0.62], [(x + 1) * step, tall * 0.28]], 0);
      pen.disc(b, (x + 0.5) * step, tall * 0.32, 0.01);
    }
    for (const y of [0.14, 0.74]) pen.box(b, -wide, tall * y, wide * 2, 0.012, 0, 0);
  },
];

// scheme-mode: semantic — steam in the lightest colour before a deep wall, pots and cloths in the strong ones
export const steamShapeTeapots: PatternGenerator = {
  name: 'steam-shape-teapots',
  displayName: 'Steam Shape Teapots',
  description:
    'Teapots, kettles and a samovar let out steam whose fine threads turn into whales, dancers, dragons, trains and sailing ships before they fade, above tables with cloths, biscuits and a very surprised aunt. Flowing lines, tea time, dreams.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const potSize = getParam(options, paramDefs, 'potSize');
    const steam = getParam(options, paramDefs, 'steam');
    const visions = getParam(options, paramDefs, 'visions');
    // Tables shrink more slowly than the slider grows, so the figures stay readable.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.7;
    const place = forkPlaces(rand);
    const { width, height } = enterVisibleFrame(ctx, options);
    // Always whole tables one above the other, so none is cut at the bottom edge
    const storeys = Math.max(1, Math.round(height / Math.max(Math.min(width, height) / granularity, 96)));
    const unit = height / storeys;

    const palette = readPalette(bg, fgColors);
    const { pale, ink, night, single, brights, paint } = palette;
    const [red, gold, green, blue] = [paint(5, 0.4), paint(44, 0), paint(125, 0.6), paint(212, 0.8)];
    const [slide, wallRoll, deckRoll, clothRoll, potRoll] = rolls(place(0), 5);
    const hue = pick([blue, green, nearestHue(brights, 290), blue], wallRoll);
    const wall = single ? lerpColor(ink, pale, night ? 0.06 : 0.12) : lerpColor(hue, ink, night ? 0.66 : 0.46);
    const look: Look = { ...palette, wall, red, gold, green, blue, wood: single ? lerpColor(ink, pale, 0.42) : lerpColor(lerpColor(red, gold, 0.5), ink, 0.45) };

    ctx.fillStyle = wall;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, ink, unit, 0.0034);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const SLOT = 0.51;
    const SIZE = 0.52;
    const TABLE = 0.795;
    // Threads never come closer than the picture can show.
    const gap = Math.max(2.9 / unit, 0.0053) / SIZE;
    const known = new Map<string, Distance>();
    const fieldOf = (name: string) => {
      const field = known.get(name) ?? new Distance(VISIONS[name]);
      known.set(name, field);
      return field;
    };
    const names = [...NAMES];
    const dealer = place(1);
    for (let i = names.length - 1; i > 0; i--) {
      const j = Math.floor(dealer() * (i + 1));
      [names[i], names[j]] = [names[j], names[i]];
    }

    for (let row = 0; row < storeys; row++) {
      const top = -halfY + row;
      const table = top + TABLE;
      const [rowSlide, tone, clothTone] = rolls(place(2, row), 3);
      const start = (row ? rowSlide : slide * 0.5 + 0.25) * SLOT * 4;
      const wallHere = lerpColor(wall, tone < 0.5 ? ink : hue, single ? 0 : 0.1);
      ctx.fillStyle = wallHere;
      ctx.fillRect(-halfX, top, halfX * 2, 1);
      // Quiet wallpaper
      const paper = lerpColor(wallHere, single ? pale : hue, single ? 0.05 : 0.16);
      for (let i = Math.floor(-halfX / 0.1); i * 0.1 < halfX + 0.1; i++) {
        if (mod(i, 2)) pen.box(paper, i * 0.1, top, 0.1, 1, 0, 0);
        else for (let k = 0; k < 9; k++) pen.disc(paper, (i + 0.5) * 0.1, top + 0.05 + k * 0.1, 0.008, 0.013);
      }

      const slots: number[] = [];
      for (let i = Math.floor((-halfX - start) / SLOT) - 1; start + i * SLOT < halfX + SLOT; i++) slots.push(i);

      // Steam first, then those who look at it, then the table
      const pots = slots.map((i) => {
        const [there, face, roll, a, b, dy] = rolls(place(3, row, i), 6);
        const pot = POTS[mod(i * 4 + row * 3 + Math.floor(potRoll * 11), POTS.length)];
        const mirror = pot.spout[0] !== 0 && face < 0.4;
        const size = 0.26 * potSize;
        const first = pick(brights, a);
        const x = start + (i + 0.5) * SLOT - (mirror ? -1 : 1) * 0.02;
        return { i, x, pot, mirror, size, first, second: contrastingColor(first, [pick([pale, ...brights], b), pale, ink], 1.4), roll, dy, name: there < visions ? names[mod(i + row * 5 + Math.floor(deckRoll * 12), names.length)] : 'curl' };
      });
      for (const { i, x, pot, mirror, size, roll, dy, name, first } of pots) {
        if (Math.abs(x) > halfX + 0.4) continue;
        const vision = VISIONS[name];
        const flip = i % 2 !== 0 && name !== 'curl' ? -1 : 1;
        const [sx, sy] = [x + (mirror ? -1 : 1) * pot.spout[0] * size, table + 0.02 + pot.spout[1] * size];
        const [cx, cy] = [start + (i + 0.5) * SLOT, top + 0.262 + (dy - 0.5) * 0.03];
        const [ax, ay] = [cx + flip * vision.root[0] * SIZE, cy + vision.root[1] * SIZE];
        const colors = [pale, single ? pale : lerpColor(pale, first, 0.3)] as const;
        // From the spout to the figure
        ctx.lineCap = 'round';
        const strands = Math.round(9 + steam * 9);
        for (let n = 0; n < strands; n++) {
          const u = (n / (strands - 1)) * 2 - 1;
          const wave = 0.03 * Math.sin(roll * 9 + u * 2);
          ctx.strokeStyle = withAlpha(colors[n % 4 === 1 ? 1 : 0], 0.5 + 0.35 * (1 - Math.abs(u)));
          ctx.lineWidth = Math.max(gap * SIZE * 0.5, 0.7 / unit);
          ctx.beginPath();
          ctx.moveTo(sx + u * 0.007, sy);
          ctx.bezierCurveTo(sx + (mirror ? -1 : 1) * 0.02 * Math.abs(pot.spout[0]) + wave + u * 0.02, sy - (sy - ay) * 0.45, ax - wave * 1.4 + u * 0.05, ay + (sy - ay) * 0.5, ax + u * 0.055, ay - 0.01 + Math.abs(u) * 0.02);
          ctx.stroke();
        }
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(SIZE * flip, SIZE);
        drawVision(new Pen(ctx, ink, unit * SIZE), fieldOf(name), vision, gap / mix(0.72, 1.06, steam), colors, roll, steam);
        ctx.restore();
      }

      // The aunt, and others who have or have not seen it
      for (const i of slots) {
        const own = place(4, row, i);
        const [s, h, t, look2, face, who] = rolls(own, 6);
        const turn = mod(i + Math.floor(clothRoll * 2), 2);
        const x = start + i * SLOT;
        if (turn || Math.abs(x) > halfX + 0.2) continue;
        const aunt = mod(Math.floor(i / 2), 2) === 0;
        const shirt = contrastingColor(wallHere, [pick(brights, t), ...brights, pale], 1.5);
        const skin = contrastingColor(shirt, [pick(palette.skins, s), ...palette.skins], 1.3);
        const cast: Cast = { skin, hair: contrastingColor(skin, aunt ? [lerpColor(pale, ink, 0.24), ink] : [pick(palette.hairs, h), ink, pale], 1.5), top: shirt, low: shirt, shoe: ink };
        const size = aunt ? 0.6 : 0.52 + look2 * 0.06;
        pen.at(x, table + 0.72 * size - 0.13, size, (p) => {
          const pose: Pose = aunt
            ? { ...STAND, arms: [[[0.2, -0.6], [0.23, -0.82]], [[-0.2, -0.6], [-0.22, -0.84]]] }
            : who < 0.5 ? { ...STAND, arms: [[[0.18, -0.62], [0.3, -0.78]], [[-0.13, -0.57], [-0.02, -0.5]]] } : { ...STAND, arms: [[[0.12, -0.58], [0.14, -0.66]], [[-0.13, -0.6], [0.06, -0.66]]] };
          drawPerson(p, cast, pose, { hair: aunt ? 0.6 : pick([0.2, 0.8, 0.3], h), mood: aunt || who < 0.5 ? 'gasp' : 'smile', tilt: aunt ? -0.12 : who < 0.5 ? -0.24 : 0 });
          if (aunt) {
            // Glasses that have slipped, and beads
            p.line(look.gold, 0.012, [0.0, -0.878], [0.045, -0.872]);
            p.ctx.strokeStyle = look.gold;
            p.ctx.lineWidth = 0.013;
            p.ctx.beginPath();
            p.ctx.arc(0.07, -0.868, 0.034, 0, TAU);
            p.ctx.stroke();
            for (let k = 0; k < 6; k++) p.ball(look.gold, -0.055 + k * 0.024, -0.7 + Math.sin((k / 5) * Math.PI) * 0.045, 0.014, 0.014, 0, 0.005);
          } else if (who >= 0.5) {
            // A cup at the lips
            p.blob(look.pale, [[0.07, -0.8], [0.09, -0.7], [0.17, -0.7], [0.19, -0.8]]);
          }
        }, 0, face < 0.5, 0.0085);
      }

      // Table and cloth
      const cloth = single ? lerpColor(ink, pale, 0.9) : lerpColor(pale, pick([red, gold, blue, green], clothTone), 0.12);
      const [warp, weft] = [pick([red, blue, green], mod(clothTone * 3 + clothRoll, 1)), pick([gold, red, blue], mod(clothTone * 5, 1))];
      pen.box(lerpColor(look.wood, ink, 0.5), -halfX - 0.1, table + 0.1, halfX * 2 + 0.2, 0.2, 0, 0);
      for (let i = Math.floor(-halfX / 0.42); i * 0.42 < halfX + 0.42; i++) pen.box(look.wood, i * 0.42, table + 0.08, 0.045, 0.2, 0.004);
      const drop = 0.128;
      const hem = (c: Ctx) => {
        c.moveTo(-halfX - 0.1, table - 0.012);
        c.lineTo(halfX + 0.1, table - 0.012);
        for (let i = Math.ceil(halfX / 0.07) + 1; i > -Math.ceil(halfX / 0.07) - 2; i--) c.quadraticCurveTo((i - 0.5) * 0.07, table + drop + 0.032, (i - 1) * 0.07, table + drop);
        c.closePath();
      };
      pen.form(cloth, hem);
      pen.clip(hem, () => {
        ctx.save();
        ctx.translate(0, table + 0.03);
        CLOTHS[mod(row + Math.floor(clothRoll * 3), 3)](pen, halfX + 0.1, drop - 0.02, warp, weft);
        ctx.restore();
        pen.box(withAlpha(ink, 0.1), -halfX - 0.1, table + 0.03, halfX * 2 + 0.2, 0.012, 0, 0);
      });
      for (const { i, x, pot, mirror, size, first, second } of pots) {
        pen.disc(withAlpha(ink, 0.2), x, table + 0.018, size * 0.5, 0.011);
        pen.at(x, table + 0.018, size, (p) => pot.draw(p, look, first, second), 0, mirror, 0.014);
        const [one, two, dx] = rolls(place(5, row, i), 3);
        const busy = !mod(i + Math.floor(clothRoll * 2), 2);
        const spots: [number, number, number][] = [[start + i * SLOT + (busy ? 0.075 : 0.05) + dx * 0.02, one, 0.125], [start + i * SLOT - (busy ? 0.08 : 0.07) + dx * 0.02, two, 0.105]];
        for (const [at, [tx, choice, scale]] of spots.entries()) {
          pen.disc(withAlpha(ink, 0.18), tx, table + 0.03, scale * 0.46, 0.008);
          pen.at(tx, table + 0.03, scale, (p) => TREATS[mod(i * 2 + row + at + Math.floor(clothRoll * 6), TREATS.length)](p, look, choice), 0, false, 0.026);
        }
      }
    }
    ctx.restore();
  },
};
