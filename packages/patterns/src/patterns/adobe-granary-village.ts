import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'houseSize', label: 'House Size', min: 0.85, max: 1.15, step: 0.01, defaultValue: 1 },
  { type: 'slider', key: 'ornament', label: 'Ornament', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'village', label: 'Village Life', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.8 }),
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
  clays: string[];
  straw: string;
  wood: string;
  cliff: string;
  gold: string;
  red: string;
  green: string;
  blue: string;
  white: string;
  /** 0 to 1 */
  ornament: number;
}

// ── Clay ────────────────────────────────────────────────────────────────────

/** A closed path with every corner rounded, as a hand would leave it */
const soft = (points: readonly Dot[], r: number) => (c: Ctx) => {
  const n = points.length;
  const first: Dot = [mix(points[n - 1][0], points[0][0], 0.5), mix(points[n - 1][1], points[0][1], 0.5)];
  c.moveTo(...first);
  for (let i = 0; i < n; i++) {
    const [a, b] = [points[i], points[(i + 1) % n]];
    c.arcTo(a[0], a[1], b[0], b[1], Math.min(r, Math.hypot(b[0] - a[0], b[1] - a[1]) * 0.45));
  }
  c.closePath();
};

interface House {
  clay: string;
  first: string;
  second: string;
  door: string;
  motif: number;
  roll: number;
}

/** A clay wall with a lit left side, a shaded right side and the lines of the fingers that smoothed it */
function drawWall(pen: Pen, look: Look, house: House, points: readonly Dot[], r = 0.05) {
  const trace = soft(points, r);
  const { clay, roll } = house;
  pen.form(clay, trace);
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const w = right - left;
  pen.clip(trace, () => {
    pen.blob(lerpColor(clay, look.ink, 0.17), [[right - w * 0.16, bottom + 0.1], [right - w * 0.1, mix(top, bottom, 0.6)], [right - w * 0.15, mix(top, bottom, 0.25)], [right - w * 0.08, top - 0.1], [right + 0.2, top - 0.1], [right + 0.2, bottom + 0.1]], 0);
    pen.line(lerpColor(clay, look.pale, 0.42), 0.018, [left + 0.02, bottom - 0.04], [left + 0.026, mix(top, bottom, 0.5)], [left + 0.02, top + 0.04]);
    if (pen.pixel < 70) return;
    const mark = lerpColor(clay, look.ink, 0.2);
    const rows = Math.round((bottom - top) / 0.13);
    const cols = Math.max(2, Math.round(w / 0.19));
    for (let row = 0; row < rows; row++) for (let i = 0; i < cols; i++) {
      const tone = mod(roll * 7 + row * 0.41 + i * 0.618, 1);
      if (tone < 0.42) continue;
      const [x, y] = [left + ((i + 0.3 + tone * 0.4) / cols) * w, top + ((row + 0.5) / rows) * (bottom - top)];
      for (let k = 0; k < 3; k++) pen.line(mark, 0.0055, [x - 0.035, y + k * 0.017], [x, y - 0.009 + k * 0.017], [x + 0.035, y + k * 0.017 + 0.002]);
    }
  });
}

/** Beam ends that stick out of the wall and throw a shadow */
function drawBeams(pen: Pen, look: Look, x0: number, x1: number, y: number, count: number) {
  for (let i = 0; i < count; i++) {
    const x = count === 1 ? (x0 + x1) / 2 : mix(x0, x1, i / (count - 1));
    pen.line(withAlpha(look.ink, 0.42), 0.02, [x + 0.008, y + 0.012], [x + 0.05, y + 0.082]);
    pen.limb(look.wood, 0.024, [x, y], [x - 0.016, y + 0.03]);
    pen.disc(lerpColor(look.wood, look.pale, 0.5), x - 0.018, y + 0.033, 0.01);
  }
}

/** Nine wall ornaments in a field from (x, y), `w` wide and `h` high */
function drawOrnament(pen: Pen, look: Look, motif: number, x: number, y: number, w: number, h: number, house: House) {
  const { first, second, clay } = house;
  // With less ornament some fields stay bare.
  if (mod(house.roll * 17 + motif * 5 + x * 3, 1) > 0.22 + look.ornament * 0.85) return;
  const m = y + h / 2;
  const step = (size: number) => {
    const count = Math.max(1, Math.round(w / size));
    return { count, gap: w / count };
  };
  const kind = Math.floor(motif * 8.999);
  if (kind === 0) {
    const { count, gap } = step(h * 0.8);
    for (const [dy, color] of [[-h * 0.2, first], [h * 0.2, second]] as const) {
      const points = Array.from({ length: count * 2 + 1 }, (_, i): Dot => [x + (i * gap) / 2, m + dy + (i % 2 ? -h * 0.2 : h * 0.2)]);
      pen.ctx.strokeStyle = color;
      pen.ctx.lineWidth = Math.max(h * 0.16, 1 / pen.pixel);
      pen.ctx.lineJoin = 'miter';
      pen.ctx.lineCap = 'butt';
      pen.ctx.beginPath();
      points.forEach((p) => pen.ctx.lineTo(...p));
      pen.ctx.stroke();
    }
  } else if (kind === 1) {
    const { count, gap } = step(h * 0.95);
    for (let i = 0; i < count; i++) {
      const cx = x + (i + 0.5) * gap;
      pen.poly(i % 2 ? second : first, [[cx, y], [cx + gap * 0.46, m], [cx, y + h], [cx - gap * 0.46, m]], 0);
      pen.poly(clay, [[cx, y + h * 0.24], [cx + gap * 0.24, m], [cx, y + h * 0.76], [cx - gap * 0.24, m]], 0);
      pen.disc(first, cx, m, h * 0.09);
    }
  } else if (kind === 2) {
    const { count, gap } = step(h * 0.42);
    for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) pen.disc((i + k) % 2 ? first : second, x + (i + 0.5) * gap, y + h * (0.16 + k * 0.34), h * 0.11);
  } else if (kind === 3) {
    const { count, gap } = step(h * 1.5);
    for (let i = 0; i < count; i++) for (const [k, r] of [0.48, 0.32, 0.16].entries()) {
      pen.ctx.fillStyle = [first, clay, second][k];
      pen.ctx.beginPath();
      pen.ctx.arc(x + (i + 0.5) * gap, y + h, gap * r, Math.PI, TAU);
      pen.ctx.fill();
    }
  } else if (kind === 4) {
    const { count, gap } = step(h * 0.34);
    for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) if ((i + k) % 2) pen.box(k === 1 ? second : first, x + i * gap, y + (k * h) / 3, gap, h / 3, 0, 0);
  } else if (kind === 5) {
    // Lizards
    const { count, gap } = step(h * 2.2);
    for (let i = 0; i < count; i++) pen.at(x + (i + 0.5) * gap, m, h * 0.62, (p) => {
      p.line(first, 0.2, [-0.9, -0.1], [-0.5, 0.14], [-0.1, 0], [0.4, 0]);
      p.line(first, 0.1, [-1.4, 0.2], [-1.1, -0.2], [-0.8, -0.06]);
      p.disc(first, 0.6, 0, 0.24, 0.18);
      for (const [px, s] of [[-0.42, 1], [-0.42, -1], [0.26, 1], [0.26, -1]]) p.line(first, 0.09, [px, 0], [px - 0.1, s * 0.42], [px + 0.14, s * 0.62]);
      p.disc(clay, 0.66, -0.06, 0.05);
    });
  } else if (kind === 6) {
    // Suns
    const { count, gap } = step(h * 1.25);
    for (let i = 0; i < count; i++) {
      const cx = x + (i + 0.5) * gap;
      for (let k = 0; k < 10; k++) pen.line(second, h * 0.07, [cx + Math.cos(k * 0.6283) * h * 0.3, m + Math.sin(k * 0.6283) * h * 0.3], [cx + Math.cos(k * 0.6283) * h * 0.47, m + Math.sin(k * 0.6283) * h * 0.47]);
      pen.disc(first, cx, m, h * 0.23);
      pen.disc(clay, cx, m, h * 0.1);
    }
  } else if (kind === 7) {
    const { count, gap } = step(h * 0.8);
    for (let i = 0; i < count; i++) {
      pen.poly(first, [[x + i * gap, y + h], [x + (i + 0.5) * gap, y], [x + (i + 1) * gap, y + h]], 0);
      pen.poly(second, [[x + (i + 0.26) * gap, y + h], [x + (i + 0.5) * gap, y + h * 0.5], [x + (i + 0.74) * gap, y + h]], 0);
    }
  } else {
    // Fishbone
    const { count, gap } = step(h * 0.3);
    for (let i = 0; i < count; i++) for (const s of [-1, 1]) pen.line(s < 0 ? first : second, h * 0.1, [x + (i + 0.1) * gap, m + s * h * 0.08], [x + (i + 0.9) * gap, m + s * h * 0.42]);
  }
}

/** Carved shutter or door, hinged on a pole */
function drawDoor(pen: Pen, look: Look, house: House, x: number, foot: number, w: number, h: number, arched = false) {
  const { door, roll } = house;
  const trace = (grow: number) => (c: Ctx) => {
    if (arched) {
      c.moveTo(x - w / 2 - grow, foot);
      c.lineTo(x - w / 2 - grow, foot - h + w / 2);
      c.arc(x, foot - h + w / 2, w / 2 + grow, Math.PI, TAU);
      c.lineTo(x + w / 2 + grow, foot);
      c.closePath();
    } else c.roundRect(x - w / 2 - grow, foot - h - grow, w + grow * 2, h + grow, grow * 0.6);
  };
  pen.form(lerpColor(house.clay, look.pale, 0.4), trace(w * 0.17));
  pen.form(door, trace(0));
  const carved = lerpColor(door, look.pale, 0.45);
  const cut = lerpColor(door, look.ink, 0.55);
  pen.clip(trace(0), () => {
    pen.line(cut, w * 0.05, [x, foot], [x, foot - h]);
    const rows = Math.max(2, Math.round(h / (w * 0.36)));
    for (let row = 0; row < rows; row++) for (const side of [-1, 1]) {
      const [cx, cy, s] = [x + side * w * 0.25, foot - ((row + 0.5) / rows) * h, w * 0.15];
      const kind = (row + Math.floor(roll * 3)) % 3;
      if (kind === 0) pen.poly(carved, [[cx, cy - s], [cx + s, cy], [cx, cy + s], [cx - s, cy]], 0);
      else if (kind === 1) {
        // A small figure with raised arms
        pen.disc(carved, cx, cy - s * 0.72, s * 0.32);
        pen.line(carved, s * 0.34, [cx, cy - s * 0.3], [cx, cy + s * 0.3]);
        for (const d of [-1, 1]) {
          pen.line(carved, s * 0.24, [cx, cy - s * 0.12], [cx + d * s * 0.6, cy - s * 0.2], [cx + d * s * 0.66, cy - s * 0.8]);
          pen.line(carved, s * 0.24, [cx, cy + s * 0.3], [cx + d * s * 0.42, cy + s * 0.95]);
        }
      } else for (const k of [-0.6, 0, 0.6]) pen.line(carved, s * 0.24, [cx - s, cy + k * s], [cx, cy + (k - 0.3) * s], [cx + s, cy + k * s]);
    }
  });
  pen.limb(look.wood, w * 0.09, [x + w * 0.1, foot - h * 0.46], [x + w * 0.4, foot - h * 0.46]);
}

/** Straw hat from the eave at `y` up to its knot */
function drawStraw(pen: Pen, look: Look, x: number, y: number, half: number, tall: number, roll: number) {
  const tip = y - tall;
  const lean = (roll - 0.5) * 0.12 * tall;
  const cone = (c: Ctx) => {
    c.moveTo(x - half, y);
    c.quadraticCurveTo(x - half * 0.36, y - tall * 0.5, x + lean - 0.012, tip);
    c.lineTo(x + lean + 0.012, tip);
    c.quadraticCurveTo(x + half * 0.36, y - tall * 0.5, x + half, y);
    const teeth = Math.max(5, Math.round(half / 0.032));
    for (let i = 0; i < teeth; i++) {
      const [x0, x1] = [x + half - (i / teeth) * half * 2, x + half - ((i + 1) / teeth) * half * 2];
      c.lineTo((x0 + x1) / 2 + 0.006, y + 0.026 + 0.02 * mod(i * 0.618 + roll, 1) + 0.02 * (1 - ((x0 - x) / half) ** 2));
      c.lineTo(x1, y + 0.014 * (1 - ((x1 - x) / half) ** 2));
    }
  };
  pen.form(look.straw, cone);
  pen.clip(cone, () => {
    pen.poly(lerpColor(look.straw, look.ink, 0.2), [[x + lean, tip], [x + half * 0.3, y + 0.1], [x + half * 1.2, y + 0.1], [x + half * 0.9, tip]], 0);
    const stalks = Math.round(half / 0.017);
    for (let i = -stalks; i <= stalks; i++) {
      const t = i / stalks;
      const wild = mod(i * 0.618 + roll * 5, 1);
      pen.line(lerpColor(look.straw, wild < 0.5 ? look.ink : look.pale, 0.34), 0.0065, [x + lean + t * 0.03, tip + tall * 0.1], [x + t * half * 0.42, y - tall * (0.46 - wild * 0.1)], [x + t * half * 1.02, y + 0.03]);
    }
  });
  pen.limb(look.wood, 0.02, [x + lean - half * 0.13, tip + tall * 0.16], [x + lean, tip + tall * 0.19], [x + lean + half * 0.13, tip + tall * 0.16]);
  pen.blob(look.straw, [[x + lean - 0.026, tip + tall * 0.1], [x + lean - 0.05, tip - tall * 0.07], [x + lean, tip - tall * 0.02], [x + lean + 0.05, tip - tall * 0.08], [x + lean + 0.026, tip + tall * 0.1]]);
}

const drawStone = (pen: Pen, look: Look, x: number, y: number, r: number) => pen.ball(lerpColor(look.cliff, look.pale, 0.3), x, y, r, r * 0.72);

// ── Houses. About one unit high, foot on y = 0. ─────────────────────────────

interface Form {
  /** Width of the plot */
  width: number;
  draw: (pen: Pen, look: Look, house: House) => void;
  /** Places on the roof for goats, millet and children */
  roof?: readonly Dot[];
}

const flatHouse: Form = {
  width: 0.98,
  roof: [[-0.1, -0.66], [0.2, -0.66]],
  draw: (pen, look, house) => {
    const { roll, motif, first } = house;
    drawWall(pen, look, house, [[-0.45, 0], [-0.4, -0.66], [-0.41, -0.8], [-0.33, -0.84], [-0.29, -0.7], [0.29, -0.7], [0.33, -0.84], [0.41, -0.8], [0.4, -0.66], [0.45, 0]]);
    drawOrnament(pen, look, motif, -0.35, -0.65, 0.7, 0.1, house);
    drawBeams(pen, look, -0.31, 0.31, -0.5, 6);
    drawDoor(pen, look, house, -0.08 + roll * 0.06, 0, 0.17, 0.32);
    for (const x of [-0.29, 0.25]) {
      pen.box(first, x - 0.055, -0.38, 0.11, 0.1, 0.02, 0);
      pen.box(look.ink, x - 0.036, -0.364, 0.072, 0.07, 0.01, 0);
    }
    if (look.ornament > 0.45) drawOrnament(pen, look, mod(motif + 0.4, 1), 0.13, -0.2, 0.24, 0.09, house);
  },
};

const roundHut: Form = {
  width: 0.84,
  draw: (pen, look, house) => {
    drawWall(pen, look, house, [[-0.33, 0], [-0.33, -0.48], [0.33, -0.48], [0.33, 0]], 0.09);
    pen.poly(withAlpha(look.ink, 0.35), [[-0.34, -0.5], [0.34, -0.5], [0.34, -0.39], [-0.34, -0.42]], 0);
    drawOrnament(pen, look, house.motif, -0.31, -0.37, 0.62, 0.11, house);
    drawDoor(pen, look, house, 0, 0, 0.17, 0.27, true);
    drawStraw(pen, look, 0, -0.44, 0.45, 0.52, house.roll);
  },
};

const tallGranary: Form = {
  width: 0.62,
  draw: (pen, look, house) => {
    for (const x of [-0.19, 0, 0.19]) drawStone(pen, look, x, -0.03, 0.07);
    for (const x of [-0.2, 0.2]) pen.limb(look.wood, 0.034, [x - 0.06, -0.085], [x + 0.06, -0.085]);
    drawWall(pen, look, house, [[-0.23, -0.1], [-0.25, -0.42], [-0.21, -0.72], [0.21, -0.72], [0.25, -0.42], [0.23, -0.1]], 0.04);
    for (const [x0, x1] of [[-0.246, -0.226], [0.226, 0.246]]) pen.limb(lerpColor(house.clay, look.pale, 0.2), 0.03, [x0, -0.14], [x0 < 0 ? -0.25 : x1 + 0.004, -0.42], [x0 < 0 ? -0.212 : 0.212, -0.7]);
    drawDoor(pen, look, house, 0, -0.38, 0.13, 0.15);
    if (look.ornament > 0.3) drawOrnament(pen, look, house.motif, -0.2, -0.29, 0.4, 0.11, house);
    drawBeams(pen, look, -0.16, 0.16, -0.62, 3);
    drawStraw(pen, look, 0, -0.68, 0.34, 0.46, house.roll);
  },
};

const jarGranary: Form = {
  width: 0.66,
  draw: (pen, look, house) => {
    for (const x of [-0.16, 0.02, 0.18]) drawStone(pen, look, x, -0.03, 0.07);
    drawWall(pen, look, house, [[-0.16, -0.06], [-0.3, -0.26], [-0.29, -0.5], [-0.17, -0.66], [0.17, -0.66], [0.29, -0.5], [0.3, -0.26], [0.16, -0.06]], 0.13);
    const rib = lerpColor(house.clay, look.ink, 0.24);
    for (const x of [-0.13, 0.13]) pen.line(rib, 0.012, [x * 0.8, -0.64], [x * 1.5, -0.38], [x * 0.8, -0.08]);
    drawDoor(pen, look, house, 0, -0.42, 0.14, 0.14);
    drawOrnament(pen, look, house.motif, -0.25, -0.37, 0.5, 0.1, house);
    if (look.ornament > 0.5) drawOrnament(pen, look, mod(house.motif + 0.55, 1), -0.17, -0.19, 0.34, 0.06, house);
    drawStraw(pen, look, 0, -0.61, 0.37, 0.4, house.roll);
  },
};

const nicheHouse: Form = {
  width: 1.12,
  roof: [[-0.2, -0.86], [0.18, -0.86]],
  draw: (pen, look, house) => {
    const { clay, first, second, motif } = house;
    drawWall(pen, look, house, [[-0.5, 0], [-0.47, -0.9], [0.47, -0.9], [0.5, 0]], 0.035);
    // A row of little domes along the edge
    for (let i = 0; i < 7; i++) pen.blob(clay, [[-0.47 + i * 0.139, -0.87], [-0.46 + i * 0.139, -0.95], [-0.415 + i * 0.139, -0.995], [-0.37 + i * 0.139, -0.95], [-0.36 + i * 0.139, -0.87]]);
    const niche = lerpColor(clay, look.ink, 0.52);
    for (let row = 0; row < 3; row++) for (let i = 0; i < 6; i++) {
      const [x, y] = [-0.41 + i * 0.146, -0.82 + row * 0.145];
      pen.box((i * 5 + row * 3 + Math.floor(motif * 9)) % 4 ? niche : pick([first, second, look.white], mod(i * 0.37 + row * 0.2, 1)), x, y, 0.09, 0.1, [0.045, 0.045, 0, 0], 0.005);
    }
    drawOrnament(pen, look, motif, -0.46, -0.365, 0.92, 0.08, house);
    drawDoor(pen, look, house, 0, 0, 0.18, 0.27);
    if (look.ornament > 0.4) for (const x of [-0.42, 0.18]) drawOrnament(pen, look, mod(motif + 0.33, 1), x, -0.21, 0.24, 0.12, house);
  },
};

const longHall: Form = {
  width: 1.3,
  draw: (pen, look, house) => {
    drawWall(pen, look, house, [[-0.58, 0], [-0.55, -0.62], [0.55, -0.62], [0.58, 0]], 0.03);
    const buttress = lerpColor(house.clay, look.pale, 0.16);
    drawBeams(pen, look, -0.34, 0.34, -0.5, 5);
    for (const [i, x] of [-0.52, -0.26, 0.26, 0.52].entries()) {
      const tall = i === 0 || i === 3 ? 0.8 : 0.72;
      pen.form(buttress, (c) => {
        c.moveTo(x - 0.075, 0);
        c.quadraticCurveTo(x - 0.05, -tall * 0.6, x - 0.05, -tall * 0.8);
        c.quadraticCurveTo(x - 0.03, -tall * 0.98, x, -tall);
        c.quadraticCurveTo(x + 0.03, -tall * 0.98, x + 0.05, -tall * 0.8);
        c.quadraticCurveTo(x + 0.05, -tall * 0.6, x + 0.075, 0);
      });
      for (const y of [0.34, 0.56]) drawBeams(pen, look, x - 0.012, x + 0.024, -tall * y - 0.06, 2);
      pen.limb(look.wood, 0.018, [x, -tall + 0.01], [x, -tall - 0.05]);
    }
    pen.form(buttress, (c) => {
      c.moveTo(-0.17, 0);
      c.lineTo(-0.15, -0.6);
      c.lineTo(-0.14, -0.82);
      c.quadraticCurveTo(-0.13, -0.9, -0.07, -0.83);
      c.quadraticCurveTo(0, -0.8, 0.07, -0.83);
      c.quadraticCurveTo(0.13, -0.9, 0.14, -0.82);
      c.lineTo(0.15, -0.6);
      c.lineTo(0.17, 0);
    });
    drawBeams(pen, look, -0.08, 0.1, -0.74, 3);
    drawOrnament(pen, look, house.motif, -0.135, -0.6, 0.27, 0.13, house);
    drawDoor(pen, look, house, 0, 0, 0.18, 0.36, true);
    for (const x of [-0.39, 0.39]) {
      if (look.ornament > 0.35) drawOrnament(pen, look, mod(house.motif + 0.22, 1), x - 0.055, -0.4, 0.11, 0.09, house);
      drawDoor(pen, look, { ...house, roll: 0.9 }, x, -0.06, 0.09, 0.17, true);
    }
  },
};

const stepHouse: Form = {
  width: 1.16,
  roof: [[0.3, -0.42], [-0.26, -0.8]],
  draw: (pen, look, house) => {
    const { motif } = house;
    drawWall(pen, look, house, [[-0.5, 0], [-0.47, -0.84], [-0.04, -0.84], [-0.02, 0]], 0.04);
    drawWall(pen, look, { ...house, clay: lerpColor(house.clay, look.pale, 0.12) }, [[-0.06, 0], [-0.05, -0.46], [0.5, -0.46], [0.53, 0]], 0.04);
    // Stairs along the lower house
    for (let i = 0; i < 6; i++) drawWall(pen, look, { ...house, roll: 0.05 }, [[0.06 + i * 0.075, 0], [0.06 + i * 0.075, -0.08 * (6 - i) + 0.03], [0.15 + i * 0.075, -0.08 * (6 - i) + 0.03], [0.15 + i * 0.075, 0]], 0.012);
    drawBeams(pen, look, -0.41, -0.1, -0.7, 4);
    drawOrnament(pen, look, motif, -0.45, -0.6, 0.39, 0.12, house);
    drawDoor(pen, look, house, -0.27, 0, 0.17, 0.32);
    if (look.ornament > 0.4) drawOrnament(pen, look, mod(motif + 0.6, 1), 0.02, -0.43, 0.46, 0.055, house);
  },
};

const twinTowers: Form = {
  width: 0.92,
  draw: (pen, look, house) => {
    drawWall(pen, look, house, [[-0.4, 0], [-0.37, -0.5], [0.37, -0.5], [0.4, 0]], 0.04);
    for (const side of [-1, 1]) {
      drawWall(pen, look, { ...house, roll: house.roll * (side < 0 ? 1 : 0.6) }, [[side * 0.25 - 0.14, 0], [side * 0.25 - 0.115, -0.68], [side * 0.25 + 0.115, -0.68], [side * 0.25 + 0.14, 0]], 0.05);
      drawOrnament(pen, look, house.motif, side * 0.25 - 0.1, -0.52, 0.2, 0.12, house);
      pen.box(look.ink, side * 0.25 - 0.03, -0.35, 0.06, 0.09, [0.03, 0.03, 0, 0], 0.006);
      drawStraw(pen, look, side * 0.25, -0.64, 0.19, 0.3, mod(house.roll + side * 0.2, 1));
    }
    drawDoor(pen, look, house, 0, 0, 0.13, 0.28, true);
    pen.box(house.first, -0.09, -0.43, 0.18, 0.03, 0.01, 0);
  },
};

const FORMS: readonly Form[] = [flatHouse, tallGranary, nicheHouse, roundHut, jarGranary, longHall, twinTowers, stepHouse];

// ── People, goats and the story teller ──────────────────────────────────────

type Cloth = (pen: Pen, x: number, y: number, w: number, h: number) => void;
/** Wrapped cloth with a printed pattern over the skirt of a person */
const cloths = (first: string, second: string): readonly Cloth[] => [
  (pen, x, y, w, h) => {
    for (let i = 0; i < 4; i++) pen.box(i % 2 ? second : first, x, y + (i * h) / 4 + h * 0.06, w, h * 0.1, 0, 0);
  },
  (pen, x, y, w, h) => {
    for (let row = 0; row < 4; row++) for (let i = 0; i < 5; i++) pen.disc((row + i) % 2 ? first : second, x + ((i + (row % 2) / 2) * w) / 4.5, y + ((row + 0.5) * h) / 4, 0.021);
  },
  (pen, x, y, w, h) => {
    for (let row = 0; row < 3; row++) pen.line(row % 2 ? second : first, 0.024, ...Array.from({ length: 9 }, (_, i): Dot => [x + (i * w) / 8, y + ((row + 0.5) * h) / 3 + (i % 2 ? -0.025 : 0.025)]));
  },
  (pen, x, y, w, h) => {
    for (let row = 0; row < 3; row++) for (let i = 0; i < 4; i++) {
      const [cx, cy] = [x + ((i + (row % 2 ? 0.2 : 0.6)) * w) / 4, y + ((row + 0.5) * h) / 3];
      pen.poly((row + i) % 2 ? first : second, [[cx, cy - 0.04], [cx + 0.03, cy], [cx, cy + 0.04], [cx - 0.03, cy]], 0);
    }
  },
];

interface Villager {
  cast: Cast;
  cloth: number;
  first: string;
  second: string;
  wrap: string;
  roll: number;
}
function drawVillager(pen: Pen, look: Look, who: Villager, pose: Pose, options: { hem?: number; mood?: 'smile' | 'gasp'; tilt?: number } = {}) {
  const { cast, cloth, first, second, wrap, roll } = who;
  const hem = options.hem;
  drawPerson(pen, cast, pose, { hair: 0.1, sleeve: roll > 0.5, ...options });
  if (hem !== undefined) {
    const spread = 0.13 + Math.abs(hem - pose.hip[1]) * 0.18;
    pen.clip((c) => {
      c.moveTo(pose.hip[0] - 0.08, pose.hip[1]);
      c.lineTo(pose.hip[0] + 0.08, pose.hip[1]);
      c.lineTo(pose.hip[0] + spread * 0.94, hem - 0.02);
      c.lineTo(pose.hip[0] - spread * 0.94, hem - 0.02);
    }, () => cloths(first, second)[cloth](pen, pose.hip[0] - spread, pose.hip[1] + 0.02, spread * 2, hem - pose.hip[1] - 0.03));
  }
  // Head wrap or cap
  const [hx, hy] = [pose.neck[0] + 0.022, pose.neck[1] - 0.122];
  if (roll < 0.62) {
    pen.blob(wrap, [[hx + 0.09, hy - 0.045], [hx + 0.06, hy - 0.13], [hx - 0.06, hy - 0.16], [hx - 0.14, hy - 0.08], [hx - 0.105, hy + 0.02], [hx - 0.03, hy - 0.03]]);
    pen.line(pen.dark(wrap), 0.01, [hx + 0.06, hy - 0.06], [hx - 0.03, hy - 0.08], [hx - 0.1, hy - 0.03]);
  } else pen.blob(wrap, [[hx + 0.09, hy - 0.04], [hx + 0.07, hy - 0.12], [hx, hy - 0.13], [hx - 0.08, hy - 0.115], [hx - 0.105, hy - 0.02]]);
}

function drawPot(pen: Pen, color: string, trim: string, x: number, y: number, s: number) {
  pen.blob(color, [[x - s * 0.24, y], [x - s * 0.5, y - s * 0.34], [x - s * 0.3, y - s * 0.7], [x + s * 0.3, y - s * 0.7], [x + s * 0.5, y - s * 0.34], [x + s * 0.24, y]]);
  pen.box(color, x - s * 0.28, y - s * 0.88, s * 0.56, s * 0.18, s * 0.06);
  pen.line(trim, s * 0.09, [x - s * 0.44, y - s * 0.42], [x - s * 0.22, y - s * 0.32], [x, y - s * 0.42], [x + s * 0.22, y - s * 0.32], [x + s * 0.44, y - s * 0.42]);
}
function drawBasket(pen: Pen, look: Look, x: number, y: number, s: number, fill: string) {
  pen.blob(fill, [[x - s * 0.5, y - s * 0.4], [x - s * 0.24, y - s * 0.66], [x + s * 0.2, y - s * 0.68], [x + s * 0.5, y - s * 0.4]]);
  pen.poly(look.straw, [[x - s * 0.6, y - s * 0.42], [x + s * 0.6, y - s * 0.42], [x + s * 0.4, y], [x - s * 0.4, y]]);
  for (let i = 0; i < 2; i++) for (let k = -3; k < 3; k++) pen.line(look.wood, s * 0.05, [x + (k + (i % 2) / 2) * s * 0.17, y - s * (0.3 - i * 0.15)], [x + (k + 0.6 + (i % 2) / 2) * s * 0.17, y - s * (0.24 - i * 0.15)]);
}

function drawGoat(pen: Pen, look: Look, coat: string, roll: number) {
  const dark = lerpColor(coat, look.ink, 0.3);
  for (const x of [-0.24, 0.2]) pen.limb(dark, 0.06, [x, -0.34], [x + 0.02, -0.16], [x, -0.01]);
  pen.blob(coat, [[-0.36, -0.36], [-0.34, -0.6], [0, -0.62], [0.26, -0.66], [0.32, -0.46], [0.22, -0.3], [-0.2, -0.28]]);
  if (roll < 0.5) pen.blob(look.white === coat ? dark : look.white, [[-0.2, -0.56], [0.02, -0.57], [0.06, -0.4], [-0.12, -0.36]], 0);
  for (const x of [-0.3, 0.26]) pen.limb(coat, 0.065, [x, -0.36], [x - 0.02, -0.18], [x, -0.01]);
  pen.limb(coat, 0.05, [-0.35, -0.54], [-0.45, -0.64]);
  pen.limb(lerpColor(look.wood, look.pale, 0.3), 0.045, [0.3, -0.86], [0.18, -1.02], [0.08, -0.98]);
  pen.blob(coat, [[0.16, -0.58], [0.26, -0.84], [0.4, -0.86], [0.58, -0.7], [0.54, -0.62], [0.38, -0.58], [0.3, -0.46]]);
  pen.blob(dark, [[0.3, -0.8], [0.14, -0.76], [0.12, -0.7], [0.28, -0.72]]);
  pen.poly(look.white, [[0.42, -0.59], [0.5, -0.6], [0.44, -0.46]]);
  pen.disc(look.ink, 0.42, -0.76, 0.02);
}

type Doing = (pen: Pen, look: Look, who: Villager) => void;
const DOINGS: readonly Doing[] = [
  // Pounds millet
  (pen, look, who) => {
    drawVillager(pen, look, who, { ...STAND, arms: [[[0.16, -0.72], [0.28, -0.84]], [[0.08, -0.62], [0.26, -0.68]]] }, { hem: -0.1 });
    pen.limb(look.wood, 0.045, [0.29, -1.06], [0.3, -0.28]);
    pen.poly(look.wood, [[0.16, -0.36], [0.46, -0.36], [0.38, -0.14], [0.44, 0], [0.18, 0], [0.24, -0.14]]);
    pen.ball(look.straw, 0.31, -0.36, 0.14, 0.035);
    pen.limb(lerpColor(look.wood, look.pale, 0.1), 0.045, [0.292, -1.0], [0.3, -0.36]);
    pen.ball(who.cast.skin, 0.29, -0.85, 0.036);
    pen.ball(who.cast.skin, 0.27, -0.68, 0.036);
  },
  // A jar on her head
  (pen, look, who) => {
    drawVillager(pen, look, who, { ...WALK, arms: [[[0.13, -0.6], [0.2, -0.48]], [[-0.14, -0.84], [-0.04, -1.02]]] }, { hem: -0.1 });
    drawPot(pen, who.first, look.white, 0.03, -0.98, 0.26);
  },
  // Smooths a wall with both hands
  (pen, look, who) => {
    pen.blob(look.clays[1], [[0.26, 0], [0.24, -0.4], [0.3, -0.62], [0.46, -0.66], [0.56, -0.4], [0.6, 0]]);
    for (const y of [-0.5, -0.36, -0.22]) for (const k of [0, 0.03]) pen.line(lerpColor(look.clays[1], look.ink, 0.3), 0.01, [0.32, y + k], [0.4, y - 0.02 + k], [0.48, y + k]);
    drawVillager(pen, look, who, { ...STAND, arms: [[[0.16, -0.64], [0.29, -0.6]], [[0.08, -0.56], [0.26, -0.42]]] });
    drawBasket(pen, look, -0.3, 0, 0.26, look.clays[1]);
  },
  // Carries a basket on the hip
  (pen, look, who) => {
    drawVillager(pen, look, who, WALK, { hem: -0.12 });
    drawBasket(pen, look, 0.16, -0.38, 0.3, look.green);
  },
  // Runs after a hoop
  (pen, look, who) => {
    pen.at(-0.1, 0, 0.8, (p) => {
      drawVillager(p, look, who, { hip: [0, -0.42], neck: [0.06, -0.72], legs: [[[0.16, -0.3], [0.1, -0.08]], [[-0.02, -0.22], [-0.24, -0.16]]], arms: [[[0.2, -0.6], [0.34, -0.56]], [[-0.1, -0.6], [-0.2, -0.5]]] }, { mood: 'gasp' });
      p.limb(look.wood, 0.024, [0.32, -0.56], [0.48, -0.42]);
    });
    const { ctx } = pen;
    for (const [color, w] of [[pen.dark(look.gold), 0.06], [look.gold, 0.034]] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.arc(0.48, -0.19, 0.17, 0, TAU);
      ctx.stroke();
    }
  },
  // Cooks over three stones
  (pen, look, who) => {
    drawVillager(pen, look, who, { hip: [-0.06, -0.2], neck: [0, -0.5], legs: [[[0.16, -0.3], [0.1, -0.03]], [[0.14, -0.24], [0.06, -0.03]]], arms: [[[0.14, -0.4], [0.3, -0.44]], [[0.08, -0.3], [0.28, -0.4]]] }, {});
    pen.limb(look.wood, 0.026, [0.29, -0.56], [0.42, -0.26]);
    for (const x of [0.32, 0.54]) drawStone(pen, look, x, -0.05, 0.07);
    pen.blob(look.gold, [[0.36, 0], [0.36, -0.08], [0.43, -0.16], [0.5, -0.08], [0.5, 0]]);
    drawPot(pen, lerpColor(look.ink, look.clays[2], 0.4), look.red, 0.43, -0.1, 0.32);
    for (const dx of [0, 0.08]) pen.line(withAlpha(look.pale, 0.8), 0.026, [0.39 + dx, -0.42], [0.43 + dx, -0.5], [0.38 + dx, -0.58], [0.42 + dx, -0.66]);
  },
];

function drawShelter(pen: Pen, look: Look, tellers: readonly Villager[], house: House) {
  // Low meeting place: thick roof of stalks on carved posts. The unit is the house unit.
  pen.box(lerpColor(look.cliff, look.ink, 0.5), -0.6, -0.44, 1.2, 0.44, 0.02, 0);
  for (let i = 0; i < 3; i++) drawStone(pen, look, -0.44 + i * 0.13, -0.02, 0.05);
  const listeners: readonly [number, number][] = [[-0.42, 0.28], [-0.24, 0.24], [-0.05, 0.28]];
  listeners.forEach(([x, s], i) => pen.at(x, 0, s, (p) => drawVillager(p, look, tellers[i + 1], { ...SIT, hip: [0, -0.12], neck: [0.02, -0.44], legs: [[[0.2, -0.22], [0.3, -0.03]], [[0.2, -0.1], [0.06, -0.03]]] }, { mood: i === 1 ? 'gasp' : 'smile', tilt: -0.12 }), 0, false, 0.026));
  // The story teller, arms wide, and the bird he tells about
  pen.box(look.wood, 0.27, -0.07, 0.13, 0.07, 0.01);
  pen.at(0.33, -0.05, 0.36, (p) => {
    drawVillager(p, look, { ...tellers[0], roll: 0.9 }, { ...SIT, hip: [0, -0.1], neck: [0, -0.44], legs: [[[0.18, -0.16], [0.24, 0.1]], [[0.2, -0.12], [0.28, 0.1]]], arms: [[[0.2, -0.46], [0.32, -0.66]], [[-0.16, -0.46], [-0.24, -0.64]]] }, { mood: 'gasp', tilt: 0.06 });
    p.blob(look.white, [[0.0, -0.53], [0.09, -0.52], [0.11, -0.46], [0.06, -0.42]]);
  }, 0, true, 0.024);
  pen.at(0.13, -0.33, 0.1, (p) => {
    p.blob(house.first, [[-0.8, 0.1], [-0.3, -0.2], [0.2, -0.24], [0.5, -0.4], [0.8, -0.24], [0.5, -0.06], [0.2, 0.2], [-0.3, 0.2]], 0.05);
    p.blob(house.second, [[-0.1, -0.14], [-0.4, -0.8], [0.1, -0.7], [0.26, -0.12]], 0.05);
  });
  for (const [i, x] of [-0.56, -0.145, 0.56].entries()) {
    pen.poly(look.wood, [[x - 0.04, 0], [x - 0.03, -0.2], [x - 0.06, -0.42], [x + 0.06, -0.42], [x + 0.03, -0.2], [x + 0.04, 0]]);
    pen.poly(i % 2 ? house.first : house.second, [[x, -0.36], [x + 0.022, -0.3], [x, -0.24], [x - 0.022, -0.3]], 0);
  }
  for (let layer = 0; layer < 3; layer++) {
    const [y, w] = [-0.43 - layer * 0.085, 0.68 - layer * 0.035];
    pen.box(lerpColor(look.straw, look.ink, layer * 0.05), -w, y - 0.09, w * 2, 0.095, 0.03);
    for (let i = 0; i < 26; i++) {
      const x = -w + 0.03 + (i / 25) * (w * 2 - 0.06);
      pen.line(lerpColor(look.straw, i % 2 ? look.ink : look.pale, 0.32), 0.008, [x, y - 0.075], [x + 0.006, y - 0.012]);
    }
    pen.line(look.wood, 0.012, [-w + 0.01, y - 0.044], [w - 0.01, y - 0.044]);
  }
}

function drawLadder(pen: Pen, look: Look, x: number, foot: number, tall: number, lean: number) {
  // Cut from one forked trunk
  pen.limb(look.wood, 0.014, [x, foot], [x + lean * 0.86, foot - tall * 0.86], [x + lean - 0.025, foot - tall]);
  pen.limb(look.wood, 0.013, [x + lean * 0.84, foot - tall * 0.84], [x + lean + 0.03, foot - tall * 1.01]);
  const steps = Math.max(4, Math.round(tall / 0.045));
  for (let i = 1; i < steps; i++) {
    const t = (i / steps) * 0.86;
    pen.poly(lerpColor(look.wood, look.pale, 0.35), [[x + lean * t - 0.019, foot - tall * t], [x + lean * t + 0.019, foot - tall * t], [x + lean * t + 0.012, foot - tall * t + 0.012], [x + lean * t - 0.012, foot - tall * t + 0.012]], 0.002);
  }
}

// scheme-mode: semantic — sky from the background, clay and straw from the warm colours, strong colours for wall painting and cloth
export const adobeGranaryVillage: PatternGenerator = {
  name: 'adobe-granary-village',
  displayName: 'Clay Granary Village',
  description:
    'A village under a cliff: clay houses, round and square granaries with pointed straw hats, painted walls, carved shutters, beam ends with shadows, ladders, drying millet, goats on the roofs, a story teller and people in patterned cloth. Mud brick, West African savanna.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const houseSize = getParam(options, paramDefs, 'houseSize');
    const ornament = getParam(options, paramDefs, 'ornament');
    const village = getParam(options, paramDefs, 'village');
    // Houses shrink more slowly than the slider grows, so faces and ornaments stay readable.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.7;
    const place = forkPlaces(rand);
    const { width, height } = enterVisibleFrame(ctx, options);
    const unit = Math.max(Math.min(width, height) / granularity, 90);

    const palette = readPalette(bg, fgColors);
    const { pale, ink, night, single, warm, paint } = palette;
    const [red, gold, green, blue] = [paint(8, 0.4), paint(44, 0), paint(125, 0.6), paint(212, 0.8)];
    const earth = single ? lerpColor(ink, pale, 0.62) : lerpColor(red, gold, 0.5);
    const clay = lerpColor(earth, pale, single ? 0.2 : 0.42);
    const sky = lerpColor(bg, single ? ink : blue, night ? 0.26 : 0.3);
    const cliff = single ? lerpColor(ink, pale, night ? 0.3 : 0.4) : lerpColor(lerpColor(earth, ink, night ? 0.5 : 0.36), blue, 0.12);
    const look: Look = {
      ...palette,
      skins: warm ? ['#6b4027', '#7d4c30', '#54301f'] : palette.skins,
      hairs: [ink],
      clays: single
        ? [0.86, 0.7, 0.78, 0.62].map((by) => lerpColor(ink, pale, by))
        : [clay, lerpColor(lerpColor(gold, pale, 0.42), ink, 0.05), lerpColor(lerpColor(red, pale, 0.36), gold, 0.16), lerpColor(clay, pale, 0.38), lerpColor(earth, pale, 0.22)],
      straw: single ? lerpColor(ink, pale, 0.5) : lerpColor(lerpColor(gold, pale, 0.2), ink, 0.12),
      wood: single ? lerpColor(ink, pale, 0.24) : lerpColor(earth, ink, 0.58),
      cliff,
      gold,
      red,
      green,
      blue,
      white: lerpColor(pale, single ? ink : gold, 0.05),
      ornament,
    };
    const [mirror, sunRoll, waveRoll] = rolls(place(0), 3);

    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(mirror < 0.5 ? unit : -unit, unit);
    const pen = new Pen(ctx, ink, unit, 0.0034);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const PITCH = 0.46;
    const FLOOR = -halfY + 0.475;
    const lastRow = Math.floor((halfY + 0.38 * houseSize - FLOOR) / PITCH);
    const small = unit < 250;

    // Sun, birds and the edge of the plateau
    const [sunX, sunY] = [(sunRoll - 0.5) * halfX * 1.4, -halfY + 0.09];
    for (const [r, alpha] of [[0.12, 0.2], [0.09, 0.28]]) pen.disc(withAlpha(single ? pale : gold, alpha), sunX, sunY, r);
    pen.disc(single ? pale : lerpColor(gold, pale, 0.2), sunX, sunY, 0.062);
    const rim = (x: number) => -halfY + 0.135 + 0.022 * Math.sin(x * 2.3 + waveRoll * TAU) + 0.01 * Math.sin(x * 7.1 + waveRoll * 11);
    for (let i = Math.floor(-halfX / 0.34) - 1; i * 0.34 < halfX + 0.34; i++) {
      const [u, size, kind] = rolls(place(1, i), 3);
      if (kind > 0.8) continue;
      const x = (i + u) * 0.34;
      const [bark, leaf] = [lerpColor(look.wood, sky, 0.12), lerpColor(green, sky, 0.18)];
      pen.at(x, rim(x) + 0.012, 0.1 + size * 0.045, (p) => {
        if (kind < 0.4) {
          // Baobab
          p.blob(bark, [[-0.16, 0], [-0.17, -0.34], [-0.12, -0.6], [0.12, -0.6], [0.17, -0.34], [0.17, 0]]);
          for (const [ax, ay] of [[-0.42, -0.86], [-0.16, -0.98], [0.14, -1], [0.44, -0.84]]) {
            p.limb(bark, 0.06, [ax * 0.24, -0.54], [ax * 0.7, -0.7], [ax, ay]);
            p.ball(leaf, ax, ay - 0.04, 0.17, 0.11);
          }
        } else {
          for (const ax of [-0.3, 0.05, 0.36]) p.limb(bark, 0.05, [0, 0], [ax * 0.3, -0.4], [ax, -0.76]);
          p.blob(leaf, [[-0.72, -0.72], [-0.4, -0.92], [0.1, -0.98], [0.56, -0.88], [0.76, -0.7], [0.1, -0.76]]);
        }
      }, 0, size < 0.5, 0.02);
    }
    const strata = (top: (x: number) => number, down: number, color: string) => {
      pen.form(color, (c) => {
        c.moveTo(-halfX - 0.05, down);
        for (let x = -halfX - 0.05; x < halfX + 0.08; x += 0.03) c.lineTo(x, top(x));
        c.lineTo(halfX + 0.08, down);
        c.closePath();
      }, 0.0025);
    };
    strata(rim, halfY + 0.1, cliff);

    for (let row = 0; row <= lastRow; row++) {
      const floor = FLOOR + row * PITCH;
      const [wave, slide, deckRoll] = rolls(place(2, row), 3);
      const ledge = (x: number) => floor - 0.012 * Math.sin(x * 2.9 + wave * TAU) - 0.006 * Math.sin(x * 7.3 + wave * 9);
      // Layers of rock behind the houses
      const top = row === 0 ? -halfY + 0.17 : floor - PITCH + 0.055;
      for (let k = 0; k < 5; k++) {
        const [phase, tone] = rolls(place(3, row, k), 2);
        const y = mix(top, floor, (k + 0.3) / 5);
        const color = lerpColor(cliff, tone < 0.5 ? ink : lerpColor(earth, pale, 0.3), 0.12 + tone * 0.1);
        pen.form(color, (c) => {
          const line = (x: number, dy: number) => y + dy + 0.012 * Math.sin(x * 3.1 + phase * TAU) + 0.006 * Math.sin(x * 8.3 + phase * 13);
          for (let x = -halfX - 0.05; x < halfX + 0.08; x += 0.04) c.lineTo(x, line(x, 0));
          for (let x = halfX + 0.08; x > -halfX - 0.06; x -= 0.04) c.lineTo(x, line(x, 0.016 + 0.018 * Math.sin(x * 2.3 + phase * 5) ** 2));
          c.closePath();
        }, 0);
      }
      for (let i = Math.floor(-halfX / 0.22) - 1; i * 0.22 < halfX + 0.22; i++) {
        const [u, v, keep] = rolls(place(4, row, i), 3);
        if (keep > 0.6) continue;
        const [x, y] = [(i + u) * 0.22, mix(top, floor, 0.1 + v * 0.7)];
        pen.line(lerpColor(cliff, ink, 0.36), 0.0045, [x, y], [x + 0.008, y + 0.03], [x - 0.006, y + 0.055], [x + 0.004, y + 0.085]);
      }
      // Ground of the ledge
      const ground = lerpColor(lerpColor(look.clays[0], cliff, 0.26), pale, 0.06);
      strata(ledge, floor + PITCH, lerpColor(cliff, ink, 0.1));
      pen.form(ground, (c) => {
        for (let x = -halfX - 0.05; x < halfX + 0.08; x += 0.04) c.lineTo(x, ledge(x) - 0.012);
        for (let x = halfX + 0.08; x > -halfX - 0.06; x -= 0.04) c.lineTo(x, ledge(x) + 0.044 + 0.008 * Math.sin(x * 5 + wave * 8));
        c.closePath();
      }, 0.0025);

      // Granaries further up, tucked under the rock
      const shelf = (x: number) => floor - 0.115 - 0.014 * Math.sin(x * 3.7 + wave * 5) - 0.008 * Math.sin(x * 9.1 + wave * 3);
      pen.form(lerpColor(ground, cliff, 0.42), (c) => {
        for (let x = -halfX - 0.05; x < halfX + 0.08; x += 0.04) c.lineTo(x, shelf(x) - 0.008);
        for (let x = halfX + 0.08; x > -halfX - 0.06; x -= 0.04) c.lineTo(x, shelf(x) + 0.03);
        c.closePath();
      }, 0.002);
      for (let i = Math.floor(-halfX / 0.135) - 1; i * 0.135 < halfX + 0.135; i++) {
        const [u, kind, tone, motif, roll, keep, door] = rolls(place(7, row, i), 7);
        if (keep > 0.86) continue;
        const x = (i + 0.25 + u * 0.5) * 0.135;
        const far = lerpColor(pick(look.clays, tone), cliff, 0.26);
        const house: House = { clay: far, motif, roll, first: contrastingColor(far, [look.white, ink], 1.5), second: contrastingColor(far, [red, ink, look.white], 1.5), door: lerpColor(pick([look.wood, blue, green, red], door), cliff, 0.2) };
        pen.at(x, shelf(x), (0.185 + roll * 0.04) * houseSize, (p) => pick([tallGranary, jarGranary, roundHut, tallGranary], kind).draw(p, look, house), 0, false, 0.012);
      }

      // A row of houses dealt from a deck
      const own = place(5, row);
      const deck = FORMS.map((form) => form);
      for (let i = deck.length - 1; i > 0; i--) {
        const j = Math.floor(own() * (i + 1));
        [deck[i], deck[j]] = [deck[j], deck[i]];
      }
      const shelterAt = Math.floor(deckRoll * deck.length);
      const size = 0.35 * houseSize;
      const GAP = 0.03;
      const scales = deck.map((form) => size * (form.width > 1 ? 0.98 : 0.92) + own() * size * 0.2);
      const widths = deck.map((form, i) => form.width * scales[i] + GAP);
      const shelterWidth = 1.4 * size + GAP;
      const lapLength = widths.reduce((sum, w) => sum + w, 0) + shelterWidth;
      const front: (() => void)[] = [];
      const start = (slide - 1) * lapLength;
      for (let lap = Math.floor((-halfX - start) / lapLength) - 1; start + lap * lapLength < halfX + 0.3; lap++) {
        let x = start + lap * lapLength;
        for (let i = 0; i < deck.length; i++) {
          const stream = place(6, row, lap, i);
          const [clayRoll, motif, one, two, doorRoll, roll, ladder, perch, keepPerch] = rolls(stream, 9);
          const base = pick(look.clays, clayRoll);
          const house: House = {
            clay: base,
            motif,
            roll,
            first: contrastingColor(base, [pick([look.white, red, ink, blue, green], one), look.white, ink], 1.5),
            second: contrastingColor(base, [pick([ink, red, look.white, gold], two), ink, look.white], 1.5),
            door: contrastingColor(base, [pick([look.wood, blue, green, red], doorRoll), look.wood, ink], 1.7),
          };
          const villager = (rand: Rand): Villager => {
            const [s, t, l, f, c, w, r] = rolls(rand, 7);
            const top1 = contrastingColor(ground, [pick(palette.brights, t), look.white, ink], 1.4);
            const low = contrastingColor(top1, [pick([...palette.brights, look.white], l), look.white, ink], 1.4);
            return {
              cast: { skin: contrastingColor(top1, [pick(look.skins, s), ...look.skins], 1.3), hair: ink, top: top1, low, shoe: lerpColor(look.wood, ink, 0.4) },
              cloth: Math.floor(c * 4),
              first: contrastingColor(low, [pick(palette.brights, f), look.white, ink], 1.5),
              second: contrastingColor(low, [look.white, gold, ink], 1.4),
              wrap: contrastingColor(ink, [pick(withoutColor(palette.brights, top1), w), gold, look.white], 1.6),
              roll: r,
            };
          };
          const plots: { width: number; draw: (cx: number, y: number) => void }[] = [];
          if (i === shelterAt) {
            const crowd = Array.from({ length: 4 }, () => villager(stream));
            plots.push({ width: shelterWidth, draw: (cx, y) => pen.at(cx, y, size * 1.02, (p) => drawShelter(p, look, crowd, house), 0, roll < 0.5, 0.009) });
          }
          const form = deck[i];
          plots.push({
            width: widths[i],
            draw: (cx, y) => {
              const s = scales[i];
              pen.poly(withAlpha(ink, 0.24), [[cx + form.width * s * 0.36, y], [cx + form.width * s * 0.42, y - s * 0.46], [cx + form.width * s * 0.62, y - s * 0.3], [cx + form.width * s * 0.62, y]], 0);
              pen.at(cx, y, s, (p) => form.draw(p, look, house), 0, false, 0.009);
              if (!form.roof) return;
              const [rx, ry] = form.roof[perch < 0.5 ? 0 : 1];
              const flip = roll < 0.5;
              if (keepPerch < village * 0.9) pen.at(cx + rx * s, y + ry * s, 0.088, (p) => {
                if (perch < 0.6) drawGoat(p, look, pick([look.white, lerpColor(look.wood, pale, 0.2), ink], motif), one);
                else {
                  // Millet in the sun
                  for (const k of [-0.5, 0, 0.5]) for (const [dx, a] of [[-0.12, -0.35], [0.02, 0], [0.16, 0.35]]) p.blob(k ? look.gold : red, [[k + dx, 0], [k + dx + a * 0.3 - 0.08, -0.3], [k + dx + a, -0.66], [k + dx + a * 0.3 + 0.1, -0.3]], 0.03);
                }
              }, 0, flip, 0.028);
              if (ladder < 0.62) front.push(() => drawLadder(pen, look, cx + (rx > 0 ? 0.1 : -0.12) - form.width * s * 0.2, ledge(cx) + 0.018, -ry * s + 0.035, 0.045));
            },
          });
          for (const plot of plots) {
            const cx = x + plot.width / 2;
            x += plot.width;
            if (Math.abs(cx) > halfX + 0.4) continue;
            plot.draw(cx, ledge(cx) + 0.004);
          }
          // Somebody busy in front of each plot
          const who = villager(stream);
          const [keep, face, dx, dy] = rolls(stream, 4);
          const doing = mod(i * 5 + lap + row * 2 + Math.floor(deckRoll * 6), 7);
          const px = x - widths[i] * 0.02 + (dx - 0.5) * 0.05;
          if (keep < village && Math.abs(px) < halfX + 0.2) front.push(() => {
            const y = ledge(px) + 0.024 + dy * 0.014;
            pen.disc(withAlpha(ink, 0.24), px, y, 0.05, 0.007);
            if (doing === 6) pen.at(px, y, 0.09, (p) => drawGoat(p, look, pick([look.white, ink, lerpColor(look.wood, pale, 0.2)], dx), dy), 0, face < 0.5, 0.026);
            else pen.at(px, y, small ? 0.155 : 0.142, (p) => DOINGS[doing](p, look, who), 0, face < 0.5, 0.017);
          });
        }
      }
      front.forEach((draw) => draw());
    }
    ctx.restore();
  },
};
