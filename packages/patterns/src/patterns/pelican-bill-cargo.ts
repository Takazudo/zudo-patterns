import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pelicanSize', label: 'Pelican Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cargo', label: 'Cargo', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'seaState', label: 'Sea (calm to rough)', min: 0, max: 1, step: 0.05, defaultValue: 0.45 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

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

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  skirt: boolean;
  /** Which hair, 0 to 6; 6 is a beard */
  style: number;
  /** Stripes, dots or a plain top */
  cloth: number;
}

type Mood = 'smile' | 'open' | 'closed' | 'sour';

/** Head with its centre at the origin, 0.15 tall */
function drawHead(pen: Pen, { skin, hair, style }: Pick<Wear, 'skin' | 'hair' | 'style'>, face: number, mood: Mood = 'smile') {
  const { look, pixel } = pen;
  if (style === 2 || style === 5) {
    const drop = style === 2 ? 0.17 : 0.1;
    for (const side of [-1, 1]) pen.form(hair, (c) => {
      c.moveTo(side * 0.03, -0.06);
      c.lineTo(side * 0.074, -0.03);
      c.bezierCurveTo(side * 0.105, drop * 0.5, side * 0.075, drop * 0.8, side * 0.1, drop);
      c.quadraticCurveTo(side * 0.05, drop * 1.12, side * 0.034, drop * 0.72);
      c.closePath();
    });
  }
  if (style === 3) pen.ball(hair, -face * 0.045, -0.1, 0.038);
  if (style === 4) for (let i = 0; i < 9; i++) pen.ball(hair, Math.cos(i * 0.52 + 2.6) * 0.066, -0.02 + Math.sin(i * 0.52 + 2.6) * 0.07, 0.026);
  pen.ball(skin, 0, 0, 0.066, 0.075);
  if (style === 6) pen.form(hair, (c) => {
    c.moveTo(-0.066, 0);
    c.bezierCurveTo(-0.07, 0.12, 0.07, 0.12, 0.066, 0);
    c.quadraticCurveTo(face * 0.02, 0.05, -0.066, 0);
  });
  else pen.form(hair, (c) => {
    c.moveTo(-0.07, 0.012 + face * 0.014);
    c.bezierCurveTo(-0.09, -0.105, 0.09, -0.105, 0.07, 0.012 - face * 0.014);
    c.quadraticCurveTo(0.045, -0.036, face * 0.03, -0.034);
    c.quadraticCurveTo(-0.04, -0.03, -0.07, 0.012 + face * 0.014);
  });
  if (pixel < 60) return;
  const fx = face * 0.02;
  const line = look.ink;
  for (const side of [-1, 1]) {
    if (mood === 'closed') pen.arc(line, 0.0075, fx + side * 0.025, 0.002, 0.011, 0.1 * Math.PI, 0.9 * Math.PI);
    else pen.disc(line, fx + side * 0.024, 0.005, 0.0085, 0.0105);
    pen.disc(lerpColor(skin, near(look, 8, 0.6), 0.55), fx + side * 0.041, 0.026, 0.011, 0.008);
  }
  if (style === 6) return;
  if (mood === 'open') pen.disc(line, fx, 0.038, 0.013, 0.016);
  else if (mood === 'sour') pen.arc(line, 0.0075, fx, 0.05, 0.016, 1.2 * Math.PI, 1.8 * Math.PI);
  else pen.arc(line, 0.0075, fx, 0.026, 0.018, 0.12 * Math.PI, 0.88 * Math.PI);
}

// ── Cargo: it stands on y = 0, about one unit wide and up to 1.2 tall ─────────

interface Kit {
  red: string;
  gold: string;
  blue: string;
  green: string;
  plum: string;
  wood: string;
  pale: string;
  ink: string;
  own: readonly number[];
}
interface Freight {
  /** Width and height that the pouch has to stretch around */
  wide: number;
  deep: number;
  /** Corners make the pouch angular, 0 to 1 */
  square: number;
  draw: (pen: Pen, kit: Kit) => void;
}

function drawFish(pen: Pen, color: string, x: number, y: number, size: number, turn: number) {
  pen.at(x, y, size, (p) => {
    p.form(color, [blobOf([[-0.42, 0], [-0.1, -0.2], [0.3, -0.13], [0.5, 0.02], [0.28, 0.15], [-0.12, 0.18]]), polyOf([[-0.34, 0], [-0.66, -0.22], [-0.56, 0.02], [-0.66, 0.24]]), polyOf([[-0.08, -0.16], [0.02, -0.32], [0.18, -0.14]])]);
    p.arc(deep(p.look, color, 0.4), 0.03, 0.14, 0.01, 0.13, -1, 1);
    for (const dx of [-0.22, -0.06]) p.arc(deep(p.look, color, 0.3), 0.025, dx, 0.01, 0.07, -1.1, 1.1);
    p.disc(p.look.pale, 0.34, -0.03, 0.05);
    p.disc(p.look.ink, 0.35, -0.03, 0.026);
  }, turn, false, pen.rim / size);
}

const FREIGHT: readonly Freight[] = [
  // The catch of the day
  { wide: 0.86, deep: 0.62, square: 0, draw: (p, { red, gold, blue, green }) => {
    drawFish(p, blue, -0.2, -0.5, 0.62, -1.2);
    drawFish(p, green, 0.28, -0.56, 0.6, -1.9);
    drawFish(p, red, 0.02, -0.62, 0.66, -1.5);
    drawFish(p, gold, -0.1, -0.2, 0.7, 0.2);
    drawFish(p, blue, 0.16, -0.16, 0.6, 2.9);
  } },
  // A fisher with a rod
  { wide: 0.7, deep: 0.55, square: 0.15, draw: (p, kit) => {
    const { own, gold, blue, ink, pale, red } = kit;
    const skin = pick(p.look.skins, own[0]);
    p.line(ink, 0.026, [0.24, -0.5], [0.86, -1.18]);
    p.curve(pale, 0.012, [[0.86, -1.18], [0.95, -0.8], [0.93, -0.3]]);
    p.form(gold, blobOf([[-0.24, -0.02], [-0.2, -0.5], [-0.08, -0.62], [0.1, -0.62], [0.22, -0.48], [0.26, -0.02]]));
    p.form(gold, limbOf([[0.08, -0.5], [0.2, -0.32], [0.33, -0.56]], [0.08, 0.075, 0.055]));
    p.form(skin, ballOf(0.34, -0.6, 0.055));
    for (const y of [-0.42, -0.28]) p.disc(blue, 0, y, 0.026);
    p.at(0.02, -0.76, 2.1, (head) => drawHead(head, { skin, hair: pick(p.look.hairs, own[1]), style: own[2] < 0.5 ? 6 : 5 }, 0.8), 0, false, p.rim / 2.1);
    p.form(gold, [ballOf(0.03, -0.86, 0.27, 0.05, 0.04), (c) => {
      c.moveTo(-0.15, -0.86);
      c.bezierCurveTo(-0.15, -1.08, 0.19, -1.08, 0.19, -0.85);
      c.closePath();
    }]);
    p.line(red, 0.035, [-0.13, -0.9], [0.18, -0.89]);
  } },
  // Sofa
  { wide: 1, deep: 0.5, square: 1, draw: (p, { plum, gold, wood }) => {
    const seat = light(p.look, plum, 0.2);
    for (const x of [-0.36, 0.36]) p.form(wood, limbOf([[x, -0.08], [x, -0.02]], [0.035, 0.022]));
    p.form(plum, boxOf(-0.42, -0.68, 0.84, 0.56, [0.16, 0.16, 0.04, 0.04]));
    for (const x of [-0.22, 0, 0.22]) p.disc(deep(p.look, plum, 0.35), x, -0.54, 0.022);
    for (const x of [-0.19, 0.19]) p.form(seat, boxOf(x - 0.19, -0.36, 0.38, 0.17, 0.05));
    for (const s of [-1, 1]) p.form(plum, boxOf(s * 0.42 - 0.09, -0.46, 0.18, 0.38, [0.09, 0.09, 0.03, 0.03]));
    p.form(gold, boxOf(-0.3, -0.52, 0.2, 0.18, 0.04));
  } },
  // Rowing boat with crossed oars
  { wide: 1.12, deep: 0.42, square: 0.3, draw: (p, { red, wood, pale, gold }) => {
    for (const s of [-1, 1]) {
      p.line(p.look.ink, 0.055, [s * 0.36, -0.86], [-s * 0.2, -0.2]);
      p.line(wood, 0.034, [s * 0.36, -0.86], [-s * 0.2, -0.2]);
      p.form(gold, limbOf([[s * 0.36, -0.86], [s * 0.45, -0.98]], [0.04, 0.055]));
    }
    p.form(red, (c) => {
      c.moveTo(-0.6, -0.5);
      c.bezierCurveTo(-0.52, -0.08, -0.36, 0, -0.1, 0);
      c.lineTo(0.2, 0);
      c.bezierCurveTo(0.42, -0.02, 0.56, -0.2, 0.64, -0.56);
      c.quadraticCurveTo(0, -0.36, -0.6, -0.5);
      c.closePath();
    });
    p.curve(pale, 0.05, [[-0.56, -0.4], [0, -0.28], [0.59, -0.44]]);
    p.curve(deep(p.look, red, 0.35), 0.022, [[-0.46, -0.2], [0, -0.13], [0.5, -0.22]]);
  } },
  // A baby pelican that looks out
  { wide: 0.7, deep: 0.6, square: 0, draw: (p, { gold, red, pale, ink }) => {
    const down = lerpColor(pale, gold, 0.22);
    p.form(down, [ballOf(0, -0.3, 0.32, 0.3), limbOf([[-0.02, -0.5], [0.04, -0.72]], [0.17, 0.15])]);
    for (const a of [-2.1, -1.7, -1.3]) p.form(down, limbOf([polar(0.12, a, 0.02, -0.78), polar(0.26, a - 0.1, 0.02, -0.78)], [0.035, 0.012]));
    p.form(red, blobOf([[0.12, -0.72], [0.3, -0.62], [0.54, -0.66], [0.34, -0.52], [0.15, -0.58]]));
    p.form(gold, polyOf([[0.1, -0.82], [0.62, -0.7], [0.58, -0.66], [0.12, -0.7]]));
    p.disc(ink, 0.08, -0.8, 0.034, 0.04);
    p.disc(pale, 0.09, -0.815, 0.012);
    p.form(light(p.look, down, 0.4), blobOf([[-0.2, -0.36], [0.02, -0.4], [0.1, -0.24], [-0.1, -0.12]]), p.rim * 0.7);
  } },
  // Chandelier
  { wide: 0.96, deep: 0.5, square: 0.1, draw: (p, { gold, pale, blue }) => {
    p.line(p.look.ink, 0.072, [0, -1.0], [0, -0.3]);
    p.line(gold, 0.05, [0, -1.0], [0, -0.3]);
    for (const [r, y] of [[0.42, -0.42], [0.24, -0.66]] as const) {
      p.stroke(p.look.ink, 0.062, (c) => c.ellipse(0, y, r, r * 0.42, 0, 0, Math.PI));
      p.stroke(gold, 0.04, (c) => c.ellipse(0, y, r, r * 0.42, 0, 0, Math.PI));
      for (const t of [-1, -0.5, 0.5, 1]) {
        p.form(pale, boxOf(t * r - 0.026, y - 0.17, 0.052, 0.16, 0.01));
        p.form(gold, blobOf([[t * r - 0.024, y - 0.2], [t * r, y - 0.28], [t * r + 0.024, y - 0.2], [t * r, y - 0.17]]), p.rim * 0.7);
      }
    }
    for (let k = -3; k < 4; k++) p.form(k % 2 ? light(p.look, blue, 0.7) : pale, blobOf([[k * 0.11, -0.3 + Math.abs(k) * 0.03], [k * 0.11 + 0.035, -0.18 + Math.abs(k) * 0.03], [k * 0.11, -0.12 + Math.abs(k) * 0.03], [k * 0.11 - 0.035, -0.18 + Math.abs(k) * 0.03]]), p.rim * 0.7);
  } },
  // Crates
  { wide: 0.94, deep: 0.66, square: 1, draw: (p, { wood, red, gold }) => {
    for (const [x, y, s, color] of [[-0.23, 0, 0.44, wood], [0.24, 0, 0.44, light(p.look, wood, 0.25)], [0.02, -0.44, 0.42, wood]] as const) {
      p.form(color, boxOf(x - s / 2, y - s, s, s, 0.015));
      p.line(deep(p.look, color, 0.45), 0.024, [x - s * 0.36, y - s * 0.86], [x + s * 0.36, y - s * 0.14]);
      p.stroke(deep(p.look, color, 0.45), 0.024, (c) => c.rect(x - s * 0.38, y - s * 0.88, s * 0.76, s * 0.76));
    }
    p.form(red, blobOf([[-0.02, -0.88], [-0.1, -0.96], [0, -1.02], [0.08, -0.94]]));
    p.disc(gold, 0.24, -0.22, 0.05);
  } },
  // Anchor with its rope
  { wide: 0.86, deep: 0.62, square: 0, draw: (p, { blue, gold }) => {
    const iron = deep(p.look, blue, 0.25);
    const body: Trace[] = [limbOf([[0, -0.94], [0, -0.1]], [0.05, 0.065]), limbOf([[-0.24, -0.78], [0.24, -0.78]], [0.045, 0.045]), limbOf([[-0.4, -0.38], [-0.26, -0.12], [0, -0.05], [0.26, -0.12], [0.4, -0.38]], [0.03, 0.065, 0.07, 0.065, 0.03]), polyOf([[-0.5, -0.3], [-0.4, -0.5], [-0.26, -0.3]]), polyOf([[0.5, -0.3], [0.4, -0.5], [0.26, -0.3]])];
    p.form(iron, body);
    p.arc(p.look.ink, 0.09, 0, -1.02, 0.08);
    p.arc(iron, 0.055, 0, -1.02, 0.08);
    p.curve(gold, 0.045, [[0.04, -1.0], [0.3, -0.94], [0.12, -0.62], [-0.16, -0.5], [0.14, -0.3], [0.42, -0.62]]);
  } },
  // Birthday cake
  { wide: 0.86, deep: 0.5, square: 0.7, draw: (p, { red, pale, gold, blue, plum }) => {
    const icing = light(p.look, red, 0.5);
    for (const [wide, y, tall, color] of [[0.8, 0, 0.34, icing], [0.56, -0.34, 0.28, pale]] as const) {
      p.form(color, boxOf(-wide / 2, y - tall, wide, tall, 0.03));
      p.form(color === pale ? icing : pale, Array.from({ length: 6 }, (_, i) => ballOf(((i + 0.5) / 6 - 0.5) * wide, y - tall + 0.02, wide / 11, 0.05)), p.rim * 0.6);
    }
    for (let k = 0; k < 4; k++) {
      const x = -0.18 + k * 0.12;
      p.form(k % 2 ? blue : plum, boxOf(x - 0.016, -0.8, 0.032, 0.18, 0.006), p.rim * 0.7);
      p.form(gold, blobOf([[x - 0.022, -0.83], [x, -0.92], [x + 0.022, -0.83], [x, -0.8]]), p.rim * 0.7);
    }
    for (let k = -3; k < 4; k++) p.disc(red, k * 0.11, -0.12, 0.03);
  } },
  // Bicycle
  { wide: 1.04, deep: 0.5, square: 0, draw: (p, { red, ink, pale, gold }) => {
    for (const x of [-0.31, 0.31]) {
      p.arc(ink, 0.05, x, -0.25, 0.23);
      p.arc(pale, 0.012, x, -0.25, 0.19);
      for (let k = 0; k < 6; k++) p.line(pale, 0.01, [x, -0.25], polar(0.19, k * 1.047, x, -0.25));
    }
    const frame: Dot[] = [[-0.31, -0.25], [-0.12, -0.58], [0.2, -0.6], [0, -0.25], [-0.31, -0.25]];
    p.line(ink, 0.07, ...frame);
    p.line(red, 0.045, ...frame);
    p.line(red, 0.045, [0, -0.25], [-0.15, -0.68]);
    p.line(red, 0.045, [0.31, -0.25], [0.18, -0.74]);
    p.curve(ink, 0.04, [[0.18, -0.74], [0.26, -0.82], [0.34, -0.76]]);
    p.form(ink, limbOf([[-0.24, -0.7], [-0.08, -0.7]], [0.04, 0.026]));
    p.form(gold, boxOf(0.2, -0.72, 0.24, 0.17, 0.03));
  } },
  // Palm tree
  { wide: 0.62, deep: 0.5, square: 0.4, draw: (p, { green, wood, red }) => {
    p.form(wood, limbOf([[0, -0.3], [0.05, -0.6], [0, -0.92]], [0.05, 0.04, 0.032]));
    for (const [a, l] of [[-2.9, 0.42], [-2.35, 0.44], [-1.6, 0.4], [-0.85, 0.44], [-0.25, 0.42], [0.15, 0.32], [3.3, 0.34]] as const) {
      const [ex, ey] = polar(l, a, 0, -0.92);
      p.form(a < -1.7 ? green : light(p.look, green, 0.15), limbOf([[0, -0.92], [ex * 0.6, -0.92 + (ey + 0.92) * 0.8 - 0.05], [ex, ey + 0.12]], [0.03, 0.06, 0.01]));
    }
    p.form(red, polyOf([[-0.24, -0.34], [0.24, -0.34], [0.18, 0], [-0.18, 0]]));
    p.form(light(p.look, red, 0.2), boxOf(-0.28, -0.4, 0.56, 0.09, 0.02));
  } },
  // Cat asleep in a basket
  { wide: 0.94, deep: 0.4, square: 0.4, draw: (p, { gold, plum, wood, ink }) => {
    p.form(plum, limbOf([[-0.4, -0.36], [0, -0.3], [0.4, -0.36]], [0.05, 0.08, 0.05]));
    p.form(gold, blobOf([[-0.34, -0.36], [-0.24, -0.6], [0.04, -0.68], [0.28, -0.54], [0.34, -0.34], [0, -0.26]]));
    p.form(gold, [polyOf([[0.08, -0.56], [0.1, -0.74], [0.22, -0.62]]), polyOf([[0.24, -0.6], [0.36, -0.72], [0.38, -0.52]]), ballOf(0.23, -0.48, 0.16, 0.13)]);
    for (const x of [-0.18, -0.06, 0.06]) p.curve(deep(p.look, gold, 0.42), 0.03, [[x, -0.64], [x + 0.02, -0.54], [x - 0.01, -0.46]]);
    for (const x of [0.18, 0.29]) p.arc(ink, 0.016, x, -0.5, 0.03, 0.1 * Math.PI, 0.9 * Math.PI);
    p.disc(ink, 0.24, -0.45, 0.014);
    p.form(wood, blobOf([[-0.46, -0.36], [0, -0.3], [0.46, -0.36], [0.4, -0.06], [0, 0], [-0.4, -0.06]]));
    p.stroke(deep(p.look, wood, 0.4), 0.02, (c) => {
      for (let k = -4; k < 5; k++) {
        c.moveTo(k * 0.1, -0.29);
        c.lineTo(k * 0.09, -0.03);
      }
      c.moveTo(-0.43, -0.2);
      c.quadraticCurveTo(0, -0.12, 0.43, -0.2);
    });
  } },
  // Octopus who does not want to be sold
  { wide: 0.82, deep: 0.5, square: 0, draw: (p, { plum, ink, pale }) => {
    const skin = light(p.look, plum, 0.18);
    for (const [x, tx, ty] of [[-0.24, -0.62, -0.56], [0.24, 0.66, -0.5], [-0.12, -0.42, -0.1], [0.14, 0.42, -0.08]]) p.form(skin, limbOf([[x, -0.36], [(x + tx) * 0.55, -0.18], [tx, ty], [tx * 0.86, ty - 0.12]], [0.1, 0.075, 0.045, 0.02]));
    p.form(skin, blobOf([[-0.28, -0.4], [-0.32, -0.76], [0, -0.98], [0.32, -0.76], [0.28, -0.4], [0, -0.26]]));
    for (const s of [-1, 1]) {
      p.form(pale, ballOf(s * 0.11, -0.6, 0.085, 0.1), p.rim * 0.7);
      p.disc(ink, s * 0.11 + 0.02, -0.58, 0.04, 0.05);
    }
    p.arc(ink, 0.022, 0, -0.36, 0.06, 1.15 * Math.PI, 1.85 * Math.PI);
    for (const [x, y] of [[-0.18, -0.82], [0.04, -0.88], [0.2, -0.8]]) p.disc(deep(p.look, skin, 0.3), x, y, 0.03);
  } },
  // Trunk with an umbrella
  { wide: 0.98, deep: 0.52, square: 1, draw: (p, { blue, gold, wood, red }) => {
    p.line(p.look.ink, 0.03, [0.2, -0.5], [0.36, -1.06]);
    p.form(red, limbOf([[0.22, -0.56], [0.3, -0.82], [0.35, -1.0]], [0.045, 0.06, 0.015]));
    p.form(blue, boxOf(-0.46, -0.5, 0.92, 0.5, 0.03));
    p.form(blue, (c) => {
      c.moveTo(-0.47, -0.48);
      c.bezierCurveTo(-0.44, -0.74, 0.44, -0.74, 0.47, -0.48);
      c.closePath();
    });
    for (const x of [-0.3, 0.24]) p.flat(wood, x, -0.62, 0.07, 0.62);
    for (const [x, y] of [[-0.42, -0.06], [0.36, -0.06], [-0.42, -0.44], [0.36, -0.44]]) p.flat(gold, x, y - 0.02, 0.07, 0.06);
    p.form(gold, boxOf(-0.06, -0.54, 0.12, 0.13, 0.02));
  } },
  // Tuba
  { wide: 0.8, deep: 0.55, square: 0.1, draw: (p, { gold, ink }) => {
    p.stroke(ink, 0.17, (c) => traceSmooth(c, [[-0.28, -0.72], [-0.3, -0.24], [-0.08, -0.1], [0.18, -0.2], [0.16, -0.74]], false));
    p.stroke(gold, 0.13, (c) => traceSmooth(c, [[-0.28, -0.72], [-0.3, -0.24], [-0.08, -0.1], [0.18, -0.2], [0.16, -0.74]], false));
    p.form(gold, polyOf([[0.08, -0.66], [0.24, -0.66], [0.46, -1.06], [-0.12, -1.06]]));
    p.form(ink, ballOf(0.17, -1.06, 0.29, 0.06));
    for (const x of [-0.17, -0.06, 0.05]) p.form(light(p.look, gold, 0.5), boxOf(x - 0.035, -0.56, 0.07, 0.3, 0.02));
    p.curve(gold, 0.05, [[-0.28, -0.72], [-0.38, -0.84], [-0.5, -0.8]]);
  } },
];

// ── Pelicans, facing right, the water at y = 0 ─────────

type Wings = 'fold' | 'up' | 'down' | 'glide' | 'brake' | 'half';
interface Pose {
  /** Middle of the body */
  body: Dot;
  lean: number;
  /** From the breast to the head, in the plane of the picture */
  neck: readonly Dot[];
  /** Tilt of the lower bill, and how far the upper bill opens */
  bill: number;
  open: number;
  wings: Wings;
  /** Feet, when they show */
  feet?: readonly [Dot, Dot];
  sleepy?: boolean;
}

const POSES = {
  // On the water
  swim: { body: [0, -0.12], lean: -0.06, neck: [[0.24, -0.16], [0.4, -0.34], [0.26, -0.55], [0.34, -0.74]], bill: 0.12, open: 0.42, wings: 'fold' },
  heavy: { body: [0, -0.1], lean: 0.1, neck: [[0.24, -0.1], [0.38, -0.22], [0.33, -0.4], [0.42, -0.52]], bill: 0.22, open: 0.5, wings: 'fold' },
  proud: { body: [0, -0.13], lean: -0.16, neck: [[0.22, -0.2], [0.36, -0.42], [0.22, -0.66], [0.28, -0.86]], bill: -0.05, open: 0.36, wings: 'half' },
  paddle: { body: [0, -0.12], lean: -0.1, neck: [[0.24, -0.15], [0.44, -0.24], [0.44, -0.44], [0.54, -0.58]], bill: 0.05, open: 0.4, wings: 'half' },
  // In the air
  soar: { body: [0, -0.3], lean: -0.1, neck: [[0.24, -0.34], [0.38, -0.44], [0.32, -0.56], [0.42, -0.64]], bill: 0.12, open: 0.4, wings: 'up' },
  beat: { body: [0, -0.3], lean: -0.02, neck: [[0.24, -0.32], [0.4, -0.38], [0.38, -0.52], [0.48, -0.6]], bill: 0.2, open: 0.42, wings: 'down' },
  glide: { body: [0, -0.3], lean: 0.05, neck: [[0.24, -0.3], [0.38, -0.36], [0.34, -0.48], [0.44, -0.56]], bill: 0.15, open: 0.38, wings: 'glide' },
  // Skids over the water
  land: { body: [0, -0.26], lean: -0.5, neck: [[0.2, -0.38], [0.36, -0.54], [0.3, -0.72], [0.4, -0.84]], bill: 0.02, open: 0.5, wings: 'brake', feet: [[0.34, -0.01], [0.24, 0.0]] },
  start: { body: [0, -0.32], lean: -0.32, neck: [[0.22, -0.4], [0.38, -0.48], [0.36, -0.64], [0.46, -0.72]], bill: 0.14, open: 0.42, wings: 'up', feet: [[-0.26, -0.02], [0.06, 0]] },
  // On something solid
  stand: { body: [0, -0.38], lean: -0.32, neck: [[0.2, -0.46], [0.34, -0.62], [0.2, -0.84], [0.28, -1.0]], bill: 0.2, open: 0.4, wings: 'fold', feet: [[0.05, 0], [-0.03, 0]] },
  bend: { body: [0, -0.37], lean: 0.12, neck: [[0.24, -0.38], [0.4, -0.44], [0.4, -0.6], [0.5, -0.68]], bill: 0.3, open: 0.5, wings: 'half', feet: [[0.05, 0], [-0.05, 0]] },
  doze: { body: [0, -0.36], lean: -0.1, neck: [[0.2, -0.42], [0.3, -0.56], [0.18, -0.7], [0.22, -0.76]], bill: 0.5, open: 0, wings: 'fold', feet: [[0.03, 0], [0.03, 0]], sleepy: true },
} satisfies Record<string, Pose>;
type PoseName = keyof typeof POSES;

interface Plumage {
  body: string;
  tips: string;
  bill: string;
  pouch: string;
  crest: string;
  cap: string | null;
}

/** An open wing: long feathers fan out from a bone with one bend */
function drawWing(pen: Pen, root: Dot, bend: Dot, tip: Dot, back: number, cover: string, plume: string, tips: string) {
  const count = 11;
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const from = t < 0.5 ? between(root, bend, t * 2) : between(bend, tip, (t - 0.5) * 1.5);
    const away = Math.atan2(tip[1] - bend[1], tip[0] - bend[0]);
    // The shortest turn from "backwards" to the direction of the tip
    const turn = Math.atan2(Math.sin(away - back), Math.cos(away - back));
    const [ex, ey] = polar(0.3 + 0.16 * t, back + turn * t ** 1.6 * 0.86, ...from);
    pen.form(t > 0.52 ? tips : plume, limbOf([from, between(from, [ex, ey], 0.6), [ex, ey]], [0.04, 0.045, 0.02]), pen.rim * 0.8);
  }
  // Short feathers over the roots of the long ones, then the arm of the wing
  for (let i = 0; i < 8; i++) {
    const t = i / 7;
    const from = t < 0.6 ? between(root, bend, t / 0.6) : between(bend, tip, (t - 0.6) * 1.6);
    const away = Math.atan2(tip[1] - bend[1], tip[0] - bend[0]);
    const turn = Math.atan2(Math.sin(away - back), Math.cos(away - back));
    pen.form(i % 2 ? cover : light(pen.look, cover, 0.14), limbOf([from, polar(0.17 + 0.05 * t, back + turn * t ** 1.6 * 0.8, ...from)], [0.05, 0.034]), pen.rim * 0.7);
  }
  pen.form(cover, limbOf([root, bend, between(bend, tip, 0.7)], [0.075, 0.062, 0.022]), pen.rim * 0.8);
  pen.form(cover, ballOf(root[0], root[1] + 0.01, 0.085, 0.1), 0);
  if (pen.pixel > 90) for (const t of [0.2, 0.5, 0.8]) {
    const [x, y] = between(root, bend, t);
    pen.arc(deep(pen.look, cover, 0.3), 0.01, x, y, 0.035, 0.1, 2.4);
  }
}

function drawPelican(pen: Pen, plumage: Plumage, name: PoseName, freight: Freight | null, kit: Kit) {
  const { look } = pen;
  const { ink, pale } = look;
  const { body, tips, bill, pouch, crest, cap } = plumage;
  const pose: Pose = POSES[name];
  const [bx, by] = pose.body;
  const [cos, sin] = [Math.cos(pose.lean), Math.sin(pose.lean)];
  const out = ([x, y]: Dot): Dot => [bx + x * cos - y * sin, by + x * sin + y * cos];
  const far = deep(look, body, 0.2);
  const shoulder = out([0.1, -0.08]);
  const wing = (near: boolean) => {
    const [cover, plume, dark] = near ? [body, light(look, body, 0.3), tips] : [far, deep(look, body, 0.14), deep(look, tips, 0.2)];
    const [sx, sy] = [shoulder[0] + (near ? 0 : 0.07), shoulder[1]];
    const spread: Record<string, readonly [Dot, Dot, number]> = {
      up: [[near ? -0.02 : 0.1, -0.34], [near ? -0.26 : 0.0, -0.66], 2.9],
      down: [[near ? -0.02 : 0.08, 0.2], [near ? -0.22 : -0.1, 0.46], 3.2],
      glide: [[near ? -0.14 : 0.1, near ? 0.14 : -0.22], [near ? -0.5 : -0.1, near ? 0.26 : -0.46], 3.1],
      brake: [[near ? -0.18 : -0.02, -0.26], [near ? -0.52 : -0.28, -0.42], 2.6],
    };
    const place = spread[pose.wings];
    if (place) drawWing(pen, [sx, sy], [sx + place[0][0], sy + place[0][1]], [sx + place[1][0], sy + place[1][1]], place[2], cover, plume, dark);
  };
  wing(false);
  if (pose.feet) for (const k of [0, 1]) {
    const [x, y] = pose.feet[k];
    const color = k ? bill : deep(look, bill, 0.25);
    pen.form(color, limbOf([out([-0.02, 0.1]), between(out([-0.02, 0.1]), [x, y], 0.55), [x, y - 0.02]], [0.045, 0.026, 0.022]));
    pen.form(color, polyOf([[x - 0.03, y - 0.03], [x + 0.13, y - 0.012], [x + 0.11, y + 0.012], [x - 0.03, y + 0.01]]));
  }
  // Tail, body and neck in one
  const [head] = pose.neck.slice(-1);
  const trunk: Trace[] = [
    blobOf(([[-0.34, -0.06], [-0.18, -0.17], [0.06, -0.19], [0.25, -0.1], [0.29, 0.03], [0.16, 0.15], [-0.08, 0.17], [-0.28, 0.07]] as Dot[]).map(out)),
    limbOf([out([-0.26, -0.03]), out([-0.46, -0.08])], [0.07, 0.03]),
    limbOf([out([0.14, -0.02]), ...pose.neck], [0.13, 0.115, 0.075, 0.056, 0.06]),
  ];
  pen.form(body, trunk);
  if (pose.wings === 'fold' || pose.wings === 'half') {
    const rise = pose.wings === 'half' ? 0.16 : 0;
    for (const [k, y] of [[0, 0.05], [1, 0.0], [2, -0.05]]) pen.form(k ? light(look, body, 0.3) : tips, limbOf([out([0.0, y - 0.02]), out([-0.22, y - 0.02 - rise * 0.6]), out([-0.42 + k * 0.03, y - 0.03 - rise])], [0.05, 0.05, 0.016]), pen.rim * 0.8);
    pen.form(light(look, body, 0.15), blobOf(([[0.14, -0.06], [0.02, -0.15], [-0.16, -0.13 - rise * 0.5], [-0.27, -0.05 - rise], [-0.12, 0.04 - rise * 0.4], [0.07, 0.07]] as Dot[]).map(out)), pen.rim * 0.8);
    if (pen.pixel > 90) for (const [x, y] of [[0.03, -0.06], [-0.07, -0.02], [-0.07, -0.09]]) pen.arc(deep(look, body, 0.3), 0.01, ...out([x, y - rise * 0.3]), 0.035, 0.4, 2.6);
  }
  wing(true);

  // ── Head, bill and what the pouch holds
  const long = 0.66;
  const load = freight && !pose.sleepy ? freight : null;
  const size = 0.5;
  const inside = load ? load.deep * size : 0.07;
  const half = load ? (load.wide * size) / 2 : 0.16;
  const cx = 0.36;
  const jaw = 0.05;
  for (const [a, l] of [[2.5, 0.13], [2.8, 0.15], [3.15, 0.12]]) pen.form(crest, limbOf([head, polar(l, a + pose.bill * 0.5, ...head)], [0.026, 0.009]), pen.rim * 0.7);
  pen.at(head[0], head[1], 1, (p) => {
    const corner = load?.square ?? 0;
    const w = half + 0.035;
    const skin: Trace = blobOf([
      [-0.02, jaw - 0.02], [cx - w * (0.86 + corner * 0.12), jaw + inside * 0.42], [cx - w * (0.68 + corner * 0.26), jaw + inside * (0.86 + corner * 0.12)],
      [cx, jaw + inside + 0.035], [cx + w * (0.68 + corner * 0.26), jaw + inside * (0.86 + corner * 0.12)], [cx + w * (0.86 + corner * 0.12), jaw + inside * 0.42], [long, jaw - 0.03], [cx, jaw - 0.015],
    ]);
    // Upper bill, lifted by the load
    const lift = load ? -pose.open * 1.05 : -0.02;
    const upper = () => p.at(0.03, 0.0, 1, (b) => {
      b.form(bill, blobOf([[-0.03, -0.045], [0.12, -0.04], [0.42, -0.022], [long - 0.03, -0.012], [long, 0.02], [long - 0.03, 0.045], [long - 0.06, 0.016], [0.3, 0.02], [0, 0.03]]));
      b.line(light(look, bill, 0.55), 0.012, [0.08, -0.018], [long - 0.12, -0.002]);
    }, lift);
    if (load) {
      upper();
      p.form(deep(look, pouch, 0.45), skin);
      p.at(cx, jaw + inside + 0.012, size, (box) => load.draw(box, kit), -pose.bill * 0.6, false, p.rim / size);
      // The load shows through the stretched skin
      p.clip(skin, () => p.flat(withAlpha(pouch, look.night ? 0.36 : 0.4), -0.2, -0.2, 1.2, 1));
      p.stroke(deep(look, pouch, 0.7), p.rim, skin);
      if (p.pixel > 90) for (const s of [-1, 1]) p.curve(light(look, pouch, 0.5), 0.009, [[cx + s * w * 0.55, jaw + 0.03], [cx + s * w * 0.74, jaw + inside * 0.45], [cx + s * w * 0.6, jaw + inside * 0.8]]);
    } else p.form(pouch, skin);
    p.form(deep(look, bill, 0.08), limbOf([[0.0, jaw - 0.012], [cx, jaw + 0.004], [long, jaw - 0.02]], [0.022, 0.016, 0.01]));
    if (!load) upper();
    p.form(body, ballOf(0, 0, 0.088, 0.078));
    p.form(light(look, pouch, 0.35), ballOf(0.028, -0.014, 0.04, 0.036), p.rim * 0.6);
    if (pose.sleepy) p.arc(ink, 0.012, 0.03, -0.02, 0.024, 0.1 * Math.PI, 0.9 * Math.PI);
    else {
      p.disc(ink, 0.034, -0.014, 0.018, 0.021);
      p.disc(pale, 0.04, -0.02, 0.006);
    }
    if (cap) {
      p.form(cap, [limbOf([[-0.075, -0.055], [0.06, -0.078]], [0.022, 0.022]), ballOf(-0.012, -0.105, 0.062, 0.032, -0.16)]);
      p.form(deep(look, cap, 0.5), limbOf([[0.05, -0.066], [0.1, -0.06]], [0.012, 0.009]), p.rim * 0.7);
      p.disc(kit.gold, 0.0, -0.075, 0.012);
    }
  }, pose.bill);
}

// ── Harbour ─────────

function drawBuoy(pen: Pen, kind: number, color: string, kit: Kit) {
  const { pale, ink, gold } = kit;
  if (kind === 0) {
    pen.form(color, polyOf([[-0.2, 0.06], [-0.07, -0.5], [0.07, -0.5], [0.2, 0.06]]));
    pen.clip(polyOf([[-0.2, 0.06], [-0.07, -0.5], [0.07, -0.5], [0.2, 0.06]]), () => {
      pen.flat(pale, -0.3, -0.36, 0.6, 0.13);
      pen.flat(pale, -0.3, -0.1, 0.6, 0.1);
    });
    pen.form(ink, boxOf(-0.03, -0.6, 0.06, 0.1, 0));
    pen.form(gold, ballOf(0, -0.65, 0.07));
  } else if (kind === 1) {
    pen.form(color, blobOf([[-0.26, 0.02], [-0.22, -0.16], [0, -0.22], [0.22, -0.16], [0.26, 0.02], [0, 0.1]]));
    for (const s of [-1, 1]) pen.line(ink, 0.026, [s * 0.15, -0.17], [s * 0.04, -0.62]);
    for (const y of [-0.34, -0.5]) pen.line(ink, 0.018, [-0.1, y], [0.1, y]);
    pen.form(gold, [ballOf(0, -0.36, 0.07, 0.06), polyOf([[-0.085, -0.3], [0.085, -0.3], [0.05, -0.38], [-0.05, -0.38]])]);
    pen.form(pale, ballOf(0, -0.66, 0.05));
  } else {
    pen.form(color, ballOf(0, -0.08, 0.2, 0.2));
    pen.clip(ballOf(0, -0.08, 0.2, 0.2), () => {
      for (const x of [-0.13, 0.05]) pen.flat(pale, x, -0.4, 0.09, 0.6);
    });
    pen.arc(ink, 0.03, 0, -0.31, 0.045);
  }
}

function drawCrate(pen: Pen, x: number, y: number, size: number, color: string) {
  pen.form(color, boxOf(x - size / 2, y - size, size, size, 0.01));
  const dark = deep(pen.look, color, 0.42);
  pen.stroke(dark, size * 0.05, (c) => c.rect(x - size * 0.4, y - size * 0.9, size * 0.8, size * 0.8));
  pen.line(dark, size * 0.05, [x - size * 0.38, y - size * 0.88], [x + size * 0.38, y - size * 0.12]);
}

/** A landing stage with posts in the water */
function drawJetty(pen: Pen, wood: string, kit: Kit) {
  const { look } = pen;
  for (const x of [-0.52, -0.18, 0.2, 0.54]) pen.form(deep(look, wood, 0.3), limbOf([[x, -0.2], [x, 0.12]], [0.034, 0.034]));
  for (let k = 0; k < 7; k++) pen.form(k % 2 ? wood : light(look, wood, 0.18), boxOf(-0.64 + k * 0.184, -0.27, 0.176, 0.085, 0.008));
  drawCrate(pen, -0.46, -0.27, 0.24, kit.wood);
  drawCrate(pen, -0.4, -0.51, 0.19, light(look, kit.wood, 0.25));
  pen.form(look.ink, limbOf([[0.56, -0.26], [0.56, -0.74]], [0.017, 0.015]));
  pen.form(kit.gold, polyOf([[0.5, -0.76], [0.62, -0.76], [0.6, -0.9], [0.52, -0.9]]));
  pen.form(look.ink, polyOf([[0.48, -0.9], [0.64, -0.9], [0.56, -0.98]]));
}

type Act = { kind: 'sea' | 'air' | 'land' | 'buoy' | 'crate' | 'jetty' | 'pile'; pose: PoseName };
const ACTS: readonly Act[] = [
  { kind: 'sea', pose: 'swim' }, { kind: 'air', pose: 'soar' }, { kind: 'sea', pose: 'heavy' }, { kind: 'buoy', pose: 'stand' }, { kind: 'land', pose: 'land' },
  { kind: 'sea', pose: 'proud' }, { kind: 'air', pose: 'beat' }, { kind: 'jetty', pose: 'bend' }, { kind: 'sea', pose: 'paddle' }, { kind: 'air', pose: 'glide' },
  { kind: 'pile', pose: 'doze' }, { kind: 'land', pose: 'start' }, { kind: 'crate', pose: 'stand' },
];

// scheme-mode: semantic — the sea in the bluest colour, birds near the pale end, cargo in all colours
export const pelicanBillCargo: PatternGenerator = {
  name: 'pelican-bill-cargo',
  displayName: 'Pelican Bill Cargo',
  description:
    'Pelicans run a delivery service over a harbour of scallop waves. Their stretched bills show what they carry: a sofa, a fisher, a rowing boat, a chandelier, a cake or a baby pelican. They fly, paddle, doze on buoys and need a very long landing. Foam, crates.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pelicanSize = getParam(options, paramDefs, 'pelicanSize');
    const cargo = getParam(options, paramDefs, 'cargo');
    const seaState = getParam(options, paramDefs, 'seaState');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 8);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const level = (day: number, dark: number) => (night ? dark : day);
    // Birds shrink more slowly than the slider grows, so the cargo stays readable.
    const short = Math.min(width, height) / getOversampleScale(options);
    const unit = Math.max(short / granularity ** 0.62, Math.min(short, 84));
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.0045);

    const sea = near(look, 205, level(0.48, 0.28));
    const tones = [sea, deep(look, sea, 0.14), light(look, sea, level(0.18, 0.1))];
    const foam = lerpColor(sea, pale, level(0.92, 0.72));
    const S = 0.37 * pelicanSize;
    const pitch = 0.102;
    const rows = 4;
    const stepY = pitch * rows;
    const stepX = 0.26 + 0.44 * pelicanSize;
    const shift = (scene[0] - 0.5) * stepY;
    const wave = 0.25;
    const swell = 0.035 + 0.05 * seaState;
    /** Height of the water in a row of waves */
    const level2 = (row: number, x: number) => shift + row * pitch + Math.sin(x * 2.3 + row * 1.9 + scene[1] * 6) * 0.034 * seaState;

    const coats = [lerpColor(pale, near(look, 30, 0.8), 0.06), lerpColor(pale, near(look, 350, 0.7), 0.3), lerpColor(pale, near(look, 25, 0.5), 0.5), lerpColor(pale, near(look, 215, 0.5), 0.36)];
    const kitOf = (own: readonly number[]): Kit => ({
      red: near(look, 4, 0.5), gold: near(look, 46, 0.76), blue: near(look, 215, 0.36), green: near(look, 140, 0.42), plum: near(look, 300, 0.36), wood: near(look, 26, 0.5), pale, ink, own,
    });
    pen.flat(sea, -w, -h, w * 2, h * 2);
    const firstRow = Math.floor((-h - shift) / pitch) - 2;
    const lastRow = Math.ceil((h - shift) / pitch) + 2;
    const loads = Math.floor(scene[3] * FREIGHT.length);
    const acts = Math.floor(scene[4] * ACTS.length);
    interface Bird { x: number; y: number; act: Act; way: boolean; own: number[]; load: Freight | null; plumage: Plumage; index: number }
    const birdsOf = (j: number): Bird[] => {
      const list: Bird[] = [];
      for (let i = Math.floor(-w / stepX) - 2; (i - 2) * stepX < w; i++) {
        const own = rolls(place(1, j, i), 16);
        const x = (i + wrapIndex(j, 2) * 0.5 + scene[2] + (own[0] - 0.5) * 0.24) * stepX;
        const index = i * 5 + j * 3;
        const act = nth(ACTS, index + acts);
        const pouch = pick([near(look, 28, 0.66), near(look, 10, 0.6), near(look, 345, 0.62)], own[1]);
        const plumage: Plumage = {
          body: nth(coats, i * 3 + j + own[2] * 2),
          tips: near(look, 230, level(0.14, 0.24)),
          bill: near(look, 42, 0.74),
          pouch,
          crest: near(look, 38, 0.8),
          cap: own[3] < 0.4 ? toned(look, pick(brights, own[4]), 0.4) : null,
        };
        list.push({ x, y: level2(j * rows, x) + (own[5] - 0.5) * 0.05, act, way: own[6] < 0.5, own, load: own[7] < 0.12 + cargo * 0.9 ? nth(FREIGHT, i * 7 + j * 4 + loads) : null, plumage, index });
      }
      return list;
    };
    const inSight = ({ x, y }: Bird, reach = 1) => x > -w - S * reach && x < w + S * reach && y > -h - S * 0.4 && y < h + S * 1.35;

    for (let row = firstRow; row <= lastRow + Math.ceil((S * 1.3) / pitch); row++) {
      // ── One row of waves, each a scallop with foam on its crest
      const tone = tones[wrapIndex(row, 3)];
      const offset = (wrapIndex(row, 2) * 0.5 + scene[5] + Math.floor(row / 2) * 0.13) * wave;
      const k0 = Math.floor((-w - offset) / wave) - 1;
      const k1 = Math.ceil((w - offset) / wave) + 1;
      const y0 = level2(row, 0);
      if (y0 - swell * 2 < h && y0 + pitch * 2.2 > -h) {
        const crest = (c: Ctx, dy: number, grow: number) => {
          for (let k = k0; k <= k1; k++) {
            const x = offset + k * wave;
            const y = level2(row, x + wave / 2) + dy;
            if (k === k0) c.moveTo(x, y);
            c.bezierCurveTo(x + wave * (0.12 + 0.12 * seaState), y - swell * 1.5 * grow, x + wave * (0.74 + 0.16 * seaState), y - swell * 1.55 * grow, x + wave, level2(row, x + wave * 1.5) + dy);
          }
        };
        pen.stroke(foam, 0.02, (c) => crest(c, -0.003, 1));
        ctx.fillStyle = tone;
        ctx.beginPath();
        crest(ctx, 0.006, 1);
        ctx.lineTo(w + wave * 2, y0 + pitch * 2.4);
        ctx.lineTo(-w - wave * 2, y0 + pitch * 2.4);
        ctx.fill();
        pen.stroke(light(look, tone, level(0.34, 0.24)), 0.0055, (c) => {
          for (const dy of [0.034, 0.058]) crest(c, dy, 0.9);
        });
        // Foam runs down from the crest in small drops
        const drops: Trace[] = [];
        for (let k = k0; k <= k1; k++) {
          const own = rolls(place(2, row, k), 4);
          const x = offset + (k + 0.44) * wave;
          const y = level2(row, x) - swell * 1.1;
          if (own[0] < 0.25 + seaState * 0.6) for (const [dx, r] of [[-0.036, 0.011], [-0.012, 0.016], [0.014, 0.013], [0.036, 0.009]]) drops.push(ballOf(x + dx + (own[1] - 0.5) * 0.03, y + 0.012, r, r * 1.1));
          if (own[2] < seaState * 0.5) for (const [dx, dy, r] of [[0.03, -0.03, 0.007], [0.05, -0.018, 0.005], [0.012, -0.044, 0.005]]) drops.push(ballOf(x + dx, y + dy, r));
        }
        pen.form(foam, drops, 0);
      }
      // ── What swims behind the next row
      if (wrapIndex(row, rows) !== 0) continue;
      const birds = birdsOf(row / rows);
      for (const bird of birds) {
        const { x, y, act, way, own, load, plumage } = bird;
        if (!inSight(bird)) continue;
        const kit = kitOf(own.slice(8));
        const draw = (p: Pen, lift = 0) => p.at(0, -lift, 1, (q) => drawPelican(q, plumage, act.pose, load, kit));
        const color = toned(look, pick(brights, own[9]), level(0.5, 0.6));
        if (act.kind === 'sea') pen.at(x + (way ? S : -S) * 0.2, y + 0.03, S, (p) => {
          p.form(withAlpha(ink, 0.25), ballOf(0, 0.04, 0.44, 0.05), 0);
          draw(p);
          p.curve(foam, 0.022, [[-0.62, 0.05], [-0.3, 0.075], [0, 0.06], [0.34, 0.075], [0.46, 0.03]]);
        }, 0, way, 0.012);
        else if (act.kind === 'buoy') pen.at(x + (way ? S : -S) * 0.2, y + 0.03, S, (p) => {
          p.form(color, blobOf([[-0.34, 0.06], [-0.3, -0.1], [0, -0.16], [0.3, -0.1], [0.34, 0.06], [0, 0.12]]));
          p.curve(pale, 0.05, [[-0.32, -0.01], [0, 0.05], [0.32, -0.01]]);
          draw(p, 0.14);
        }, 0, way, 0.012);
        else if (act.kind === 'crate') pen.at(x + (way ? S : -S) * 0.2, y + 0.03, S, (p) => {
          p.at(0, 0.1, 1, (q) => drawCrate(q, 0, 0, 0.46, kit.wood), 0.08);
          draw(p, 0.35);
        }, 0, way, 0.012);
        else if (act.kind === 'jetty') pen.at(x + (way ? S : -S) * 0.2, y + 0.03, S, (p) => {
          drawJetty(p, near(look, 28, level(0.44, 0.5)), kit);
          draw(p, 0.27);
        }, 0, way, 0.012);
        else if (act.kind === 'pile') pen.at(x + (way ? S : -S) * 0.2, y + 0.03, S, (p) => {
          for (const dx of [-0.14, 0.02, 0.16]) p.form(deep(look, near(look, 28, 0.44), dx === 0.02 ? 0 : 0.2), limbOf([[dx * 1.4, 0.1], [dx * 0.8, dx === 0.02 ? -0.36 : -0.28]], [0.07, 0.066]));
          p.form(kit.gold, limbOf([[-0.17, -0.1], [0, -0.07], [0.2, -0.1]], [0.022, 0.022, 0.022]));
          draw(p, 0.38);
        }, 0, way, 0.012);
        else if (act.kind === 'air') pen.disc(deep(look, sea, 0.3), x, y + 0.02, S * 0.42, S * 0.06);
        // Buoys and jumping fish in the gaps
        if (own[10] < 0.62) pen.at(x + stepX * 0.5, level2(row, x + stepX * 0.5) + 0.02, S * (own[11] < 0.6 ? 0.62 : 0.5), (p) => {
          if (own[11] < 0.6) drawBuoy(p, Math.floor(own[12] * 3), color, kit);
          else {
            drawFish(p, distinct(sea, [color, kit.gold, pale], 90), 0, -0.3, 0.62, -0.7);
            p.curve(foam, 0.03, [[-0.4, 0.04], [-0.3, -0.12], [-0.22, 0.03]]);
          }
        }, (own[13] - 0.5) * 0.3, own[13] < 0.5, 0.018);
      }
    }
    // ── In the air and on the last metres, in front of all waves
    const j0 = Math.floor(firstRow / rows) - 1;
    const j1 = Math.ceil((lastRow + (S * 1.6) / pitch) / rows) + 1;
    for (let j = j0; j <= j1; j++) for (const bird of birdsOf(j)) {
      const { x, act, way, own, load, plumage } = bird;
      if ((act.kind !== 'air' && act.kind !== 'land') || !inSight(bird, 2.6)) continue;
      const kit = kitOf(own.slice(8));
      const y = bird.y - (act.kind === 'air' ? S * (0.06 + own[14] * 0.14) : 0);
      pen.at(x, y, S, (p) => {
        if (act.kind === 'land') {
          // A long wake behind the feet
          const long = act.pose === 'land' ? 2.1 : 1.1;
          for (const [dy, tone] of [[0.0, foam], [0.07, light(look, sea, 0.5)]] as const) p.curve(tone, 0.035, Array.from({ length: 12 }, (_, k): Dot => [0.05 - (k / 11) * long, 0.02 + dy + (k % 2 ? -0.02 : 0.018) * (0.4 + k * 0.1)]));
          for (let k = 0; k < 6; k++) {
            const [sx, tall] = [0 - k * long * 0.16, 0.2 * (1 - k * 0.13)];
            p.form(foam, blobOf([[sx - 0.04, 0.03], [sx - 0.1, -tall], [sx - 0.02, -tall * 0.55], [sx + 0.03, -tall * 0.8], [sx + 0.045, 0.03]]), p.rim * 0.7, deep(look, sea, 0.4));
          }
        }
        p.at(-0.2, 0, 1, (q) => drawPelican(q, plumage, act.pose, load, kit));
      }, 0, way, 0.012);
    }
    ctx.restore();
  },
};
