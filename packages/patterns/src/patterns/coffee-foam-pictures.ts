import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cupSize', label: 'Cup Size', min: 0.85, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'foamArt', label: 'Foam Art', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'table', label: 'Table', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Pixels per drawing unit, when a unit is `share` of the picture's short side.
 * Motifs shrink more slowly than the granularity grows and hardly below `smallest`
 * pixels, so they stay readable. The backing scale is taken out here, so the
 * oversample law is `none`.
 */
function unitOf(options: PatternOptions, granularity: number, share: number, smallest: number): number {
  const full = (Math.min(options.width, options.height) / getOversampleScale(options)) * share;
  // At least seven tenths of the full size, so that the granularity still works on small pictures
  return Math.max(full / (granularity > 1 ? granularity ** 0.68 : granularity), Math.min(full * 0.7, smallest));
}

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
  const all = [bg, ...fgColors];
  // A palette without any contrast gets black or white as its second tone
  const flat = all.every((color) => contrastRatio(color, bg) < 1.4);
  const byLight = (flat ? [...all, contrastingColor(bg, ['#ffffff', '#111111'])] : all).sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  const warm = hasWarmth(fgColors) && !single;
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37'] : tones([0.98, 0.72, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / span));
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

/** Points along a smooth line, with a width at each of them. */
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
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string, more: number) => {
      ctx.fillStyle = fill;
      ctx.beginPath();
      spots.forEach(([x, y, w], i) => ctx.lineTo(x + Math.sin(heading[i]) * (w + more), y - Math.cos(heading[i]) * (w + more)));
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1 + more, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * (w + more), y + Math.cos(heading[i]) * (w + more));
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0 + more, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
      ctx.fill();
    };
    if (rim > 0) paint(deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
    paint(color, 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => {
      for (const point of points) ctx.lineTo(...point);
    });
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: (ctx: Ctx) => void) {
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

// ── Hands. The wrist is at (0, 0), the fingers point up, the thumb is on the left ─────────

interface Grip {
  /** How far the fingers bend towards the thumb */
  curl?: number;
  /** How far they stand apart */
  fan?: number;
  /** 1 = as long as they are */
  long?: number;
  nails?: boolean;
  thumb?: readonly Dot[] | null;
}
const THUMB: readonly Dot[] = [[-0.07, -0.07], [-0.145, -0.13], [-0.165, -0.215]];
function hand(p: Pen, skin: string, { curl = 0, fan = 0.12, long = 1, nails = true, thumb = THUMB }: Grip = {}) {
  const { look } = p;
  const nail = light(look, skin, 0.5);
  const back = deep(look, skin, 0.12);
  const fingers = [[-0.072, 0.15], [-0.024, 0.175], [0.025, 0.165], [0.071, 0.13]] as const;
  fingers.forEach(([x, reach], i) => {
    const a = (i - 1.5) * fan;
    const l = reach * long;
    const joint: Dot = [x + Math.sin(a) * l * 0.55 - curl * 0.02, -0.18 - Math.cos(a) * l * 0.55];
    const tip: Dot = [x + Math.sin(a) * l - curl * 0.085, -0.18 - Math.cos(a) * l * (1 - curl * 0.35)];
    p.limb(i % 2 ? skin : lerpColor(skin, back, 0.4), [[x, -0.15], joint, tip], [0.027, 0.0255, 0.022]);
    if (nails) p.disc(nail, tip[0], tip[1] - 0.006, 0.0125, 0.016, a - curl * 0.5);
  });
  p.blob(skin, [[-0.07, 0.03], [-0.096, -0.09], [-0.098, -0.18], [0, -0.21], [0.098, -0.175], [0.094, -0.08], [0.066, 0.03]]);
  for (const x of [-0.048, 0.0, 0.048]) p.line(back, 0.012, [x, -0.19], [x, -0.16]);
  if (thumb) thumbOf(p, skin, thumb, nails);
}
function thumbOf(p: Pen, skin: string, line: readonly Dot[] = THUMB, nail = true) {
  p.limb(skin, line, line.map((_, i) => 0.034 - i * 0.0035));
  // No edge between the ball of the thumb and the hand
  p.disc(skin, line[0][0] + 0.02, line[0][1] + 0.005, 0.034, 0.045);
  const [a, b] = [line[line.length - 2], line[line.length - 1]];
  if (nail) p.disc(light(p.look, skin, 0.5), b[0], b[1] - 0.004, 0.014, 0.018, Math.atan2(b[0] - a[0], a[1] - b[1]));
}
interface Arm {
  skin: string;
  cloth: string;
  trim: string;
  /** Stripes, dots, long stripes, flowers or plain */
  pattern: number;
  size: number;
}
/** An arm in its sleeve from `from` to the wrist */
function sleeve(p: Pen, { skin, cloth, trim, pattern, size }: Arm, from: Dot, wrist: Dot, bare = 0.1) {
  const turn = Math.atan2(wrist[0] - from[0], from[1] - wrist[1]);
  const long = Math.hypot(wrist[0] - from[0], wrist[1] - from[1]);
  p.at(from[0], from[1], 1, (q) => {
    const w = 0.105 * size;
    const end = -long + bare * size;
    q.limb(skin, [[0, end * 0.9], [0, -long]], [0.066 * size, 0.058 * size]);
    const shape = (c: Ctx) => {
      c.moveTo(-w * 1.25, 0.1);
      c.quadraticCurveTo(-w * 1.1, end * 0.5, -w, end);
      c.lineTo(w, end);
      c.quadraticCurveTo(w * 1.1, end * 0.5, w * 1.25, 0.1);
      c.closePath();
    };
    q.form(cloth, shape);
    if (pattern < 4) q.clip(shape, () => {
      if (pattern === 0) for (let y = 0.06; y > end; y -= 0.06) q.line(trim, 0.02, [-w * 1.3, y], [w * 1.3, y]);
      else if (pattern === 1) for (let k = 0; 0.06 - (k >> 2) * 0.075 > end; k++) q.disc(trim, -w + ((k % 4) + ((k >> 2) % 2) * 0.5) * w * 0.62, 0.06 - (k >> 2) * 0.075, 0.017);
      else if (pattern === 2) for (const x of [-0.7, -0.1, 0.5]) q.line(trim, 0.018, [x * w * 1.1, 0.1], [x * w, end]);
      else for (let k = 0; 0.05 - k * 0.055 > end; k++) {
        const [fx, fy] = [(k % 2 ? 0.45 : -0.4) * w, 0.05 - k * 0.055];
        for (let j = 0; j < 5; j++) q.disc(trim, ...polar(0.016, j * 1.257, fx, fy), 0.0125);
        q.disc(cloth, fx, fy, 0.009);
      }
    });
    q.box(pattern === 4 ? p.look.pale : trim, -w * 1.08, end - 0.02, w * 2.16, 0.055, 0.02);
  }, turn);
  return turn;
}

interface Kit {
  look: Look;
  ink: string;
  /** From milk to black coffee */
  foam: readonly [string, string, string, string, string];
  cups: readonly string[];
  woods: readonly string[];
  floor: string;
  skins: readonly string[];
  red: string;
  gold: string;
  ginger: string;
  green: string;
  steel: string;
  /** How many flowing bands follow the outline of a picture */
  bands: number;
}

// ── Pictures in the foam. The coffee is a disc with the radius 1 ─────────

type Trace = (c: Ctx) => void;
type Art = (p: Pen, kit: Kit, n: number) => void;

/** Milk that was poured around a shape: bands which repeat its outline */
function poured({ ctx }: Pen, { foam, bands }: Kit, trace: Trace, fill: number, wide = 0.085) {
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  trace(ctx);
  for (let k = bands * 2; k > 0; k--) {
    ctx.strokeStyle = k % 2 ? foam[3] : foam[k % 4 ? 1 : 2];
    ctx.lineWidth = wide * 2 * k * (0.86 + k * 0.03);
    ctx.stroke();
  }
  ctx.fillStyle = foam[fill];
  ctx.fill();
}
const smooth = (...points: Dot[]): Trace => (c) => traceSmooth(c, points);
/** A band that starts and ends in a point */
const crescent = (c: Ctx, a: Dot, b: Dot, outer: Dot, inner: Dot) => {
  c.moveTo(...a);
  c.quadraticCurveTo(...outer, ...b);
  c.quadraticCurveTo(...inner, ...a);
  c.closePath();
};
const flatLimb = (p: Pen, color: string, points: readonly Dot[], widths: readonly number[]) => p.limb(color, points, widths, 0);

const fern: Art = (p, { foam }) => {
  const { ctx } = p;
  for (let k = 0; k < 9; k++) {
    const y = 0.72 - k * 0.165;
    const w = [0.42, 0.68, 0.8, 0.84, 0.8, 0.7, 0.56, 0.42, 0.27][k];
    ctx.fillStyle = foam[k % 2 ? 1 : 0];
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(0, y + 0.09);
      ctx.bezierCurveTo(s * w * 0.5, y + 0.1, s * w * 0.95, y - 0.04, s * w, y - 0.26);
      ctx.bezierCurveTo(s * w * 0.8, y - 0.14, s * w * 0.4, y - 0.05, 0, y - 0.045);
      ctx.closePath();
      ctx.fill();
    }
  }
  p.blob(foam[0], [[0, -0.62], [-0.13, -0.79], [-0.05, -0.87], [0, -0.82], [0.05, -0.87], [0.13, -0.79]], 0);
  p.curve(foam[3], 0.035, [[0, 0.9], [0.015, 0.2], [0, -0.62]]);
};
const swan: Art = (p, kit) => {
  const { foam } = kit;
  const neck: Dot[] = [[-0.12, 0.42], [-0.46, 0.2], [-0.44, -0.1], [-0.26, -0.34], [-0.3, -0.6], [-0.5, -0.62]];
  const body = smooth([-0.4, 0.3], [-0.16, 0.1], [0.3, 0.06], [0.74, -0.16], [0.68, 0.32], [0.3, 0.56], [-0.14, 0.56]);
  poured(p, kit, body, 0);
  flatLimb(p, foam[3], neck, [0.2, 0.19, 0.17, 0.15, 0.16, 0.16]);
  flatLimb(p, foam[0], neck, [0.13, 0.115, 0.095, 0.08, 0.09, 0.095]);
  // Feathers of the wing
  p.clip(body, () => {
    for (const [k, r] of [0.62, 0.44, 0.26].entries()) p.form(foam[k % 2 ? 0 : 1], (c) => crescent(c, [-0.12, 0.36], [0.74, -0.2], [0.42 + r * 0.25, 0.36 + r * 0.55], [0.36, 0.1 + r * 0.45]), 0);
    for (const d of [0, 0.13, 0.26]) p.curve(foam[2], 0.03, [[0.06 + d, 0.36 - d * 0.3], [0.34 + d * 0.6, 0.26 - d * 0.5], [0.76, -0.12 + d * 0.5]]);
  });
  p.poly(foam[3], [[-0.56, -0.67], [-0.84, -0.53], [-0.54, -0.54]], 0);
  p.disc(foam[4], -0.47, -0.65, 0.032);
  for (const [k, y] of [0.7, 0.84].entries()) p.curve(foam[k ? 1 : 0], 0.055, [[-0.6 + k * 0.2, y], [-0.3, y - 0.05], [0, y + 0.02], [0.3, y - 0.04], [0.62 - k * 0.2, y]]);
};
const fox: Art = (p, kit) => {
  const { foam } = kit;
  const body = smooth([-0.62, 0.06], [-0.34, -0.42], [0.2, -0.54], [0.64, -0.2], [0.64, 0.3], [0.24, 0.6], [-0.34, 0.56]);
  poured(p, kit, body, 2);
  p.form(foam[3], (c) => crescent(c, [-0.3, -0.42], [0.62, 0.1], [0.44, -0.66], [0.34, -0.2]), 0);
  const tail: Dot[] = [[0.58, 0.02], [0.6, 0.42], [0.2, 0.62], [-0.24, 0.56], [-0.56, 0.36]];
  flatLimb(p, foam[4], tail, [0.14, 0.22, 0.24, 0.2, 0.06]);
  flatLimb(p, foam[1], tail, [0.1, 0.17, 0.19, 0.15, 0.03]);
  flatLimb(p, foam[0], [[-0.06, 0.6], [-0.26, 0.55], [-0.54, 0.37]], [0.17, 0.14, 0.03]);
  // The head lies on the tail
  p.at(-0.2, 0.1, 1.12, (q) => {
    const head = smooth([-0.36, -0.12], [-0.18, -0.24], [0.1, -0.22], [0.28, -0.04], [0.14, 0.14], [-0.06, 0.3], [-0.14, 0.31], [-0.3, 0.1]);
    for (const s of [0, 1]) {
      q.poly(foam[4], s ? [[0.02, -0.18], [0.24, -0.5], [0.3, -0.04]] : [[-0.38, -0.06], [-0.38, -0.46], [-0.1, -0.2]], 0);
      q.poly(foam[1], s ? [[0.09, -0.18], [0.21, -0.38], [0.24, -0.09]] : [[-0.33, -0.12], [-0.33, -0.35], [-0.17, -0.2]], 0);
    }
    q.form(foam[1], head, 0.05, foam[4]);
    q.clip(head, () => {
      q.blob(foam[0], [[-0.4, 0.02], [-0.22, 0.0], [-0.12, 0.16], [-0.1, 0.34], [-0.3, 0.3]], 0);
      q.blob(foam[0], [[0.3, 0.0], [0.08, 0.02], [-0.07, 0.16], [-0.1, 0.34], [0.2, 0.3]], 0);
    });
    q.disc(foam[4], -0.1, 0.28, 0.05, 0.04);
    q.arc(foam[4], 0.035, -0.22, 0.04, 0.07, 0.3, 2.9);
    q.arc(foam[4], 0.035, 0.07, 0.05, 0.07, 0.2, 2.8);
  });
};
const storm: Art = (p, { foam }) => {
  // Curls of cloud
  for (const [x, y, r, s] of [[-0.55, -0.6, 0.24, 1], [-0.1, -0.76, 0.26, -1], [0.45, -0.62, 0.28, 1]] as const) {
    p.disc(foam[1], x, y, r);
    p.stroke(foam[3], 0.05, (c) => {
      for (let i = 0; i <= 18; i++) c.lineTo(...polar(r * (0.9 - i * 0.045), s * (i * 0.55) + 1, x, y));
    });
  }
  p.poly(foam[0], [[0.42, -0.36], [0.22, -0.08], [0.36, -0.1], [0.24, 0.16], [0.58, -0.18], [0.42, -0.16], [0.56, -0.36]], 0);
  // Seas, one before the other
  const sea = (k: number, shift: number, high: number) => {
    const y = -0.02 + k * 0.28;
    p.form(foam[[2, 1, 3, 1][k]], (c) => {
      c.moveTo(-1.2, 1.3);
      c.lineTo(-1.2, y);
      for (let i = -3; i < 4; i++) {
        const x = i * 0.56 + shift;
        c.bezierCurveTo(x + 0.02, y + 0.14, x + 0.12, y - high, x + 0.4, y - high);
        c.bezierCurveTo(x + 0.56, y - high + 0.02, x + 0.52, y - 0.02, x + 0.4, y - 0.06);
        c.bezierCurveTo(x + 0.36, y + 0.06, x + 0.5, y + 0.1, x + 0.56, y + 0.05);
      }
      c.lineTo(1.4, 1.3);
      c.closePath();
    }, 0.075, foam[k === 2 ? 1 : 0]);
  };
  sea(0, 0.1, 0.2);
  p.at(-0.34, 0.1, 1.1, (q) => {
    q.poly(foam[0], [[0.0, -0.62], [0.0, -0.2], [0.3, -0.24]], 0);
    q.poly(foam[1], [[-0.05, -0.56], [-0.05, -0.2], [-0.24, -0.2]], 0);
    q.line(foam[4], 0.04, [-0.025, -0.66], [-0.025, -0.1]);
    q.poly(foam[4], [[-0.32, -0.15], [0.34, -0.17], [0.2, 0.08], [-0.2, 0.08]], 0);
    q.line(foam[1], 0.035, [-0.24, -0.06], [0.25, -0.08]);
  }, -0.22);
  sea(1, -0.12, 0.2);
  sea(2, 0.14, 0.17);
  sea(3, -0.04, 0.15);
};
const portrait: Art = (p, kit, n) => {
  const { foam } = kit;
  const kind = wrap(n, 3);
  const dark = wrap(n, 2) === 1;
  const [skin, shade] = dark ? [foam[2], foam[3]] : [foam[0], foam[1]];
  const hair = foam[dark ? 4 : 3];
  const cut = kind === 0
    ? smooth([-0.6, 0.66], [-0.66, 0.2], [-0.56, -0.4], [-0.2, -0.78], [0.26, -0.76], [0.56, -0.4], [0.64, 0.2], [0.62, 0.68], [0, 0.6])
    : kind === 1
      ? smooth([-0.66, 0.1], [-0.74, -0.36], [-0.42, -0.76], [0, -0.86], [0.44, -0.74], [0.74, -0.34], [0.64, 0.12], [0, 0.2])
      : smooth([-0.42, 0.0], [-0.46, -0.4], [-0.24, -0.62], [-0.2, -0.84], [0.0, -0.92], [0.2, -0.84], [0.24, -0.62], [0.46, -0.4], [0.42, 0.0], [0, 0.2]);
  poured(p, kit, cut, dark ? 4 : 3);
  // Long hair flows, curls are curls
  if (kind === 0) for (const s of [-1, 1]) for (const d of [0, 0.1, 0.2]) p.curve(foam[dark ? 3 : 2], 0.035, [[s * 0.1, -0.7 + d], [s * (0.52 - d * 0.5), -0.3 + d], [s * (0.58 - d), 0.2], [s * (0.5 - d * 0.6), 0.6]]);
  if (kind === 1) for (let k = 0; k < 15; k++) p.arc(foam[dark ? 3 : 2], 0.035, ...polar(k % 2 ? 0.62 : 0.46, -Math.PI * (0.02 + k * 0.069), 0, -0.2), 0.07, k, k + 4.2);
  p.blob(foam[dark ? 1 : 2], [[-0.76, 1.1], [-0.6, 0.66], [-0.2, 0.52], [0.2, 0.52], [0.6, 0.66], [0.76, 1.1]], 0);
  flatLimb(p, shade, [[0, 0.2], [0, 0.56]], [0.13, 0.15]);
  p.ball(skin, 0, -0.08, 0.36, 0.44, 0, 0.0);
  if (kind === 0) p.form(hair, (c) => crescent(c, [-0.38, -0.02], [0.38, -0.06], [-0.1, -1.0], [-0.16, -0.36]), 0);
  if (kind === 2) p.form(hair, (c) => crescent(c, [-0.38, -0.08], [0.38, -0.08], [0, -0.95], [0, -0.32]), 0);
  for (const s of [-1, 1]) {
    p.disc(foam[4], s * 0.15, -0.08, 0.036, 0.05);
    if (n % 2) p.arc(foam[4], 0.036, s * 0.16, -0.08, 0.12, 0, TAU);
    p.disc(shade, s * 0.24, 0.1, 0.07, 0.05);
  }
  if (n % 2) p.line(foam[4], 0.036, [-0.04, -0.09], [0.04, -0.09]);
  p.curve(foam[4], 0.034, [[0.0, -0.02], [0.05, 0.08], [-0.01, 0.1]]);
  p.arc(foam[4], 0.04, 0, 0.13, 0.12, 0.3, 2.84);
};
const mess: Art = (p, { foam }) => {
  p.blob(foam[1], [[-0.86, -0.2], [-0.5, -0.66], [-0.24, -0.4], [0.1, -0.82], [0.5, -0.5], [0.86, -0.36], [0.6, 0.1], [0.78, 0.5], [0.3, 0.42], [0.06, 0.86], [-0.3, 0.46], [-0.7, 0.56], [-0.5, 0.1]], 0);
  p.blob(foam[3], [[-0.5, -0.2], [-0.2, -0.36], [0.2, -0.42], [0.5, -0.2], [0.34, 0.2], [0.1, 0.3], [0.02, 0.56], [-0.2, 0.24], [-0.46, 0.2]], 0);
  p.blob(foam[0], [[-0.3, -0.5], [0.0, -0.2], [0.36, -0.36], [0.24, 0.0], [0.5, 0.3], [0.1, 0.12], [-0.2, 0.4], [-0.14, 0.02], [-0.5, -0.06]], 0);
  p.curve(foam[4], 0.05, [[-0.7, 0.3], [-0.3, -0.1], [0.0, 0.3], [0.2, -0.2], [-0.1, -0.3], [-0.06, 0.1], [0.5, 0.06], [0.7, -0.3]]);
  for (let k = 0; k < 13; k++) p.disc(foam[k % 3 ? 0 : 4], ...polar(0.56 + ((k * 0.37) % 0.36), k * 2.4), 0.03 + ((k * 0.61) % 1) * 0.05);
  flatLimb(p, foam[0], [[0.5, -0.5], [0.62, -0.2], [0.66, 0.24]], [0.05, 0.03, 0.055]);
  flatLimb(p, foam[4], [[-0.44, 0.3], [-0.42, 0.6], [-0.36, 0.72]], [0.03, 0.025, 0.05]);
};
const cat: Art = (p, kit) => {
  const { foam, ginger } = kit;
  poured(p, kit, (c) => {
    c.moveTo(-0.56, -0.04);
    c.lineTo(-0.58, -0.66);
    c.lineTo(-0.24, -0.42);
    c.quadraticCurveTo(0, -0.48, 0.24, -0.42);
    c.lineTo(0.58, -0.66);
    c.lineTo(0.56, -0.04);
    c.bezierCurveTo(0.62, 0.62, -0.62, 0.62, -0.56, -0.04);
    c.closePath();
  }, 0);
  for (const s of [-1, 1]) {
    p.poly(foam[2], [[s * 0.5, -0.5], [s * 0.48, -0.26], [s * 0.33, -0.36]], 0);
    p.disc(foam[4], s * 0.25, -0.08, 0.075, 0.1);
    p.disc(foam[0], s * 0.25 + 0.025, -0.12, 0.028);
    p.arc(foam[4], 0.04, s * 0.09, 0.17, 0.09, 0.2, 2.9);
    p.disc(foam[1], s * 0.36, 0.12, 0.09, 0.06);
  }
  for (const x of [-0.12, 0, 0.12]) p.line(foam[2], 0.05, [x, -0.42], [x * 0.8, -0.26]);
  p.poly(foam[4], [[-0.06, 0.07], [0.06, 0.07], [0, 0.14]], 0.02);
  for (const y of [0.12, 0.24]) p.line(foam[3], 0.025, [-0.3, y], [-0.82, y + (y - 0.14) * 0.9]);
  // This whisker is a real hair
  p.curve(foam[4], 0.05, [[0.24, 0.16], [0.66, 0.1], [1.06, -0.12], [1.42, 0.06], [1.6, -0.22]]);
  p.curve(ginger, 0.03, [[0.24, 0.16], [0.66, 0.1], [1.06, -0.12], [1.42, 0.06], [1.6, -0.22]]);
};
const heart: Art = (p, { foam }) => {
  const shape = (y: number, w: number): Trace => (c) => {
    c.moveTo(0, y + w * 0.95);
    c.bezierCurveTo(-w * 0.5, y + w * 0.5, -w * 1.12, y + w * 0.1, -w * 0.96, y - w * 0.42);
    c.bezierCurveTo(-w * 0.8, y - w * 0.86, -w * 0.16, y - w * 0.8, 0, y - w * 0.36);
    c.bezierCurveTo(w * 0.16, y - w * 0.8, w * 0.8, y - w * 0.86, w * 0.96, y - w * 0.42);
    c.bezierCurveTo(w * 1.12, y + w * 0.1, w * 0.5, y + w * 0.5, 0, y + w * 0.95);
  };
  for (const [k, w] of [0.88, 0.75, 0.62, 0.49, 0.36, 0.23].entries()) p.form(foam[[0, 3, 1, 3, 0, 2][k]], shape(-0.04 + k * 0.005, w), 0);
};
const owl: Art = (p, kit) => {
  const { foam } = kit;
  const body = smooth([-0.44, -0.6], [0, -0.52], [0.44, -0.6], [0.56, -0.1], [0.46, 0.46], [0, 0.74], [-0.46, 0.46], [-0.56, -0.1]);
  poured(p, kit, body, 1);
  p.clip(body, () => {
    for (let row = 0; row < 4; row++) for (let k = -3; k <= 3; k++) {
      const [x, y] = [(k + (row % 2) * 0.5) * 0.2, 0.62 - row * 0.15];
      p.disc(foam[3], x, y, 0.105, 0.13);
      p.disc(foam[row % 2 ? 1 : 0], x, y - 0.03, 0.095, 0.12);
    }
    for (const s of [-1, 1]) p.form(foam[3], (c) => crescent(c, [s * 0.5, -0.24], [s * 0.36, 0.66], [s * 0.76, 0.2], [s * 0.28, 0.14]), 0);
  });
  for (const s of [-1, 1]) {
    p.disc(foam[0], s * 0.2, -0.24, 0.23);
    p.arc(foam[2], 0.035, s * 0.2, -0.24, 0.17, 0, TAU);
    p.disc(foam[4], s * 0.18, -0.24, 0.1);
    p.disc(foam[0], s * 0.18 + 0.03, -0.28, 0.034);
  }
  p.poly(foam[3], [[-0.07, -0.17], [0.07, -0.17], [0, 0.0]], 0.02);
};
const whale: Art = (p, kit) => {
  const { foam } = kit;
  const body = smooth([-0.72, 0.1], [-0.56, -0.26], [-0.1, -0.34], [0.3, -0.12], [0.56, -0.2], [0.6, -0.5], [0.42, -0.62], [0.68, -0.6], [0.92, -0.68], [0.78, -0.44], [0.76, 0.04], [0.4, 0.4], [-0.2, 0.46], [-0.6, 0.36]);
  poured(p, kit, body, 3);
  p.clip(body, () => {
    p.blob(foam[0], [[-0.8, 0.16], [-0.3, 0.14], [0.3, 0.16], [0.6, 0.12], [0.4, 0.6], [-0.7, 0.6]], 0);
    for (let k = 0; k < 6; k++) p.curve(foam[2], 0.03, [[-0.7 + k * 0.05, 0.22 + k * 0.05], [-0.2, 0.24 + k * 0.06], [0.4 - k * 0.04, 0.2 + k * 0.05]]);
  });
  p.disc(foam[0], -0.44, 0.0, 0.055);
  p.disc(foam[4], -0.45, 0.0, 0.032);
  for (const s of [-1, 1]) p.curve(foam[0], 0.07, [[-0.3, -0.42], [-0.3 + s * 0.04, -0.64], [-0.3 + s * 0.2, -0.72], [-0.3 + s * 0.26, -0.56]]);
  for (const y of [0.64, 0.8]) p.curve(foam[y < 0.7 ? 0 : 1], 0.05, [[-0.6, y], [-0.3, y - 0.07], [0, y], [0.3, y - 0.07], [0.6, y]]);
};
const snail: Art = (p, kit) => {
  const { foam } = kit;
  poured(p, kit, smooth([-0.84, 0.5], [-0.7, 0.3], [-0.72, -0.1], [-0.54, -0.2], [-0.4, 0.0], [-0.24, 0.24], [0.3, 0.3], [0.86, 0.5], [0.4, 0.58], [-0.4, 0.58]), 0);
  p.disc(foam[3], 0.14, -0.08, 0.52);
  p.disc(foam[1], 0.14, -0.08, 0.47);
  p.stroke(foam[3], 0.085, (c) => {
    for (let i = 0; i <= 52; i++) c.lineTo(...polar(0.42 - i * 0.0078, i * 0.33 + 0.7, 0.14, -0.08));
  });
  p.stroke(foam[0], 0.05, (c) => {
    for (let i = 0; i <= 46; i++) c.lineTo(...polar(0.355 - i * 0.0075, i * 0.33 + 0.7, 0.14, -0.08));
  });
  for (const x of [-0.72, -0.52]) {
    p.line(foam[0], 0.05, [-0.62, -0.1], [x, -0.46]);
    p.disc(foam[0], x, -0.48, 0.06);
    p.disc(foam[4], x - 0.01, -0.48, 0.032);
  }
  p.arc(foam[4], 0.035, -0.62, -0.02, 0.07, 0.5, 2.6);
};
const peaks: Art = (p, { foam }) => {
  p.disc(foam[1], 0.24, -0.4, 0.36);
  p.disc(foam[0], 0.24, -0.4, 0.27);
  for (const [x, y] of [[-0.6, -0.5], [-0.3, -0.76], [-0.14, -0.46], [0.74, -0.14]] as const) p.poly(foam[0], [[x, y - 0.09], [x + 0.03, y - 0.03], [x + 0.09, y], [x + 0.03, y + 0.03], [x, y + 0.09], [x - 0.03, y + 0.03], [x - 0.09, y], [x - 0.03, y - 0.03]], 0);
  const range = (color: string, cap: string, points: readonly Dot[]) => {
    p.poly(color, [[-1.1, 1.1], ...points, [1.1, 1.1]], 0);
    for (let k = 1; k < points.length - 1; k += 2) {
      const [a, b, c] = [points[k - 1], points[k], points[k + 1]];
      p.poly(cap, [b, between(b, c, 0.42), between(b, [b[0], 1], 0.2), between(b, [b[0] - 0.05, 1], 0.36), between(b, a, 0.36)], 0);
    }
  };
  range(foam[2], foam[0], [[-1.1, 0.3], [-0.56, -0.3], [-0.14, 0.16], [0.3, -0.18], [0.66, 0.2], [1.0, -0.06], [1.2, 0.3]]);
  range(foam[4], foam[1], [[-1.1, 0.6], [-0.8, 0.24], [-0.4, 0.56], [0.0, 0.14], [0.44, 0.56], [0.8, 0.24], [1.2, 0.56]]);
  for (const [k, y] of [0.66, 0.8, 0.94].entries()) p.curve(foam[k % 2 ? 2 : 0], 0.06, [[-1, y], [-0.5, y - 0.05], [0, y + 0.03], [0.5, y - 0.05], [1, y]]);
};
const octopus: Art = (p, kit) => {
  const { foam } = kit;
  for (const pass of [0, 1]) for (let k = 0; k < 8; k++) {
    const s = k < 4 ? -1 : 1;
    const j = k % 4;
    const arm: Dot[] = [[s * (0.06 + j * 0.08), 0.0], [s * (0.14 + j * 0.16), 0.3 - j * 0.05], [s * (0.18 + j * 0.2), 0.62 - j * 0.17], [s * (0.34 + j * 0.17), 0.76 - j * 0.24], [s * (0.42 + j * 0.13), 0.6 - j * 0.22]];
    flatLimb(p, pass ? foam[j % 2 ? 1 : 0] : foam[3], arm, pass ? [0.085, 0.07, 0.055, 0.045, 0.03] : [0.13, 0.12, 0.1, 0.09, 0.08]);
  }
  poured(p, { ...kit, bands: 1 }, smooth([-0.34, 0.08], [-0.46, -0.3], [-0.3, -0.7], [0, -0.82], [0.3, -0.7], [0.46, -0.3], [0.34, 0.08], [0, 0.16]), 0);
  for (const s of [-1, 1]) {
    p.disc(foam[4], s * 0.17, -0.2, 0.075, 0.1);
    p.disc(foam[0], s * 0.17 + 0.02, -0.24, 0.03);
    p.disc(foam[1], s * 0.28, -0.04, 0.07, 0.045);
  }
  p.arc(foam[4], 0.04, 0, -0.08, 0.08, 0.3, 2.84);
  for (const [x, y] of [[-0.14, -0.56], [0.06, -0.66], [0.2, -0.5]] as const) p.disc(foam[1], x, y, 0.045);
};
/** Foam that stood up */
const bear: Art = (p, kit) => {
  const { foam, look } = kit;
  p.curve(foam[1], 0.07, [[-0.8, 0.3], [-0.4, 0.4], [0, 0.32], [0.4, 0.4], [0.8, 0.3]]);
  const edge = lerpColor(foam[2], foam[3], 0.6);
  const milk = lerpColor(foam[0], look.pale, 0.5);
  const lump = (x: number, y: number, rx: number, ry = rx) => p.form(milk, (c) => c.ellipse(x, y, rx, ry, 0, 0, TAU), 0.05, edge);
  lump(0, 0.36, 0.5, 0.42);
  for (const s of [-1, 1]) lump(s * 0.34, -0.62, 0.16);
  for (const s of [-1, 1]) p.disc(foam[1], s * 0.34, -0.61, 0.085);
  lump(0, -0.28, 0.5, 0.44);
  p.blob(foam[1], [[-0.4, 0.62], [0, 0.72], [0.4, 0.62], [0.3, 0.76], [-0.3, 0.76]], 0);
  p.disc(foam[1], 0, -0.14, 0.2, 0.15);
  p.disc(foam[4], 0, -0.21, 0.07, 0.05);
  p.arc(foam[4], 0.035, 0, -0.15, 0.08, 0.4, 2.74);
  for (const s of [-1, 1]) {
    p.disc(foam[4], s * 0.2, -0.32, 0.05, 0.06);
    lump(s * 0.46, 0.34, 0.15, 0.2);
  }
};
const ART: readonly Art[] = [fern, fox, storm, portrait, cat, swan, mess, octopus, heart, whale, portrait, owl, peaks, snail, bear];
const [CAT, MESS, BEAR] = [ART.indexOf(cat), ART.indexOf(mess), ART.indexOf(bear)];

// ── Cups from above. One unit is the way from cup to cup ─────────

const [SAUCER, CUP, COFFEE] = [0.56, 0.435, 0.375];
/** Milk and coffee that fold into each other */
function marble(p: Pen, { foam }: Kit, a: number, b: number) {
  p.at(0, 0, 1, (q) => {
    for (let k = 0; k < 9; k++) {
      const y = -1.1 + k * 0.27;
      const at = (x: number) => y + Math.sin(x * 2.3 + b * 6 + k * 0.5) * 0.17 + Math.sin(x * 4.1 + k * 1.3 + a * 5) * 0.06;
      q.form(foam[[3, 2, 3, 1][k % 4]], (c) => {
        for (let x = -1.1; x <= 1.12; x += 0.1) c.lineTo(x, at(x));
        for (let x = 1.1; x >= -1.12; x -= 0.1) c.lineTo(x, at(x) + 0.14 + Math.sin(x * 3 + k + a * 9) * 0.05);
        c.closePath();
      }, 0);
    }
  }, a * TAU);
}
function cup(p: Pen, kit: Kit, art: number, n: number, color: string, plate: string, own: readonly number[], handle: number) {
  const { look, foam, steel } = kit;
  // Saucer
  p.disc(withAlpha(look.ink, look.night ? 0.42 : 0.26), 0.05, 0.07, SAUCER * 1.02);
  p.ball(plate, 0, 0, SAUCER);
  const trim = distinct(plate, [color, kit.gold, kit.red], 70);
  if (n % 3 === 0) p.arc(trim, 0.03, 0, 0, SAUCER * 0.9, 0, TAU);
  else if (n % 3 === 1) for (let k = 0; k < 26; k++) p.disc(trim, ...polar(SAUCER * 0.9, (k / 26) * TAU), 0.017);
  else for (let k = 0; k < 20; k++) p.line(trim, 0.02, polar(SAUCER * 0.84, (k / 20) * TAU), polar(SAUCER * 0.96, (k / 20) * TAU));
  // Spoon
  p.at(0, 0, 1, (q) => {
    const back = deep(look, steel, 0.5);
    q.limb(steel, [[0.485, -0.3], [0.49, 0.0], [0.485, 0.3]], [0.022, 0.013, 0.012], 0.012);
    q.ball(steel, 0.482, -0.32, 0.048, 0.075, 0, 0.014);
    q.disc(back, 0.488, -0.315, 0.028, 0.05);
    q.disc(light(look, steel, 0.6), 0.472, -0.34, 0.012, 0.03);
  }, handle + 1.9 + own[2] * 0.6);
  if (art === MESS) {
    // Sold
    p.ball(kit.red, ...polar(SAUCER * 0.86, 2.5), 0.05, 0.05, 0, 0.012);
    p.disc(light(look, kit.red, 0.5), ...polar(SAUCER * 0.88, 2.52), 0.012);
  }
  // Handle and body
  p.at(0, 0, 1, (q) => {
    q.disc(withAlpha(look.ink, 0.24), 0.5, 0.04, 0.12, 0.05);
    q.form(color, (c) => c.roundRect(CUP * 0.9, -0.055, 0.245, 0.11, 0.05));
    q.flat(light(look, color, 0.35), CUP + 0.02, -0.03, 0.13, 0.022, 0.01);
  }, handle);
  p.disc(withAlpha(look.ink, 0.22), 0.03, 0.045, CUP * 1.02);
  p.ball(color, 0, 0, CUP);
  p.arc(light(look, color, 0.45), 0.022, 0, 0, CUP - 0.024, 2.6, 4.9);
  p.disc(deep(look, color, 0.34), 0, 0, COFFEE + 0.012);
  // Coffee
  const round: Trace = (c) => c.arc(0, 0, COFFEE, 0, TAU);
  const paint = () => p.at(0, 0, COFFEE, (q) => {
    if (art < 0) {
      // Only a dream of a picture
      const turn = n % 2 ? 1 : -1;
      q.stroke(foam[0], 0.1, (c) => {
        for (let i = 0; i <= 90; i++) c.lineTo(...polar(0.74 - i * 0.0076, turn * (i * 0.16 + own[0] * 6)));
      });
      q.stroke(foam[4], 0.05, (c) => {
        for (let i = 0; i <= 80; i++) c.lineTo(...polar(0.63 - i * 0.0076, turn * (i * 0.16 + own[0] * 6)));
      });
    } else if (art !== CAT && art !== BEAR) ART[art](q, kit, n);
  });
  p.disc(foam[2], 0, 0, COFFEE);
  p.clip(round, () => {
    p.at(0, 0, COFFEE, (q) => {
      marble(q, kit, own[0], own[1]);
      if (art === CAT) poured(q, kit, smooth([-0.56, -0.5], [0, -0.44], [0.56, -0.5], [0.5, 0.3], [0, 0.5], [-0.5, 0.3]), 0);
    });
    paint();
  });
  if (art === CAT || art === BEAR) p.at(0, 0, COFFEE * (art === BEAR ? 1.05 : 0.86), (q) => ART[art](q, { ...kit, bands: 0 }, n));
  // Bubbles along the rim
  p.arc(foam[1], 0.02, 0, 0, COFFEE - 0.012, 0, TAU);
  for (let k = 0; k < 9; k++) p.disc(foam[0], ...polar(COFFEE - 0.03 - (k % 2) * 0.012, own[3] * 6 + k * 0.13 + (k > 5 ? 2.4 : 0)), 0.011 + (k % 3) * 0.004);
}

// ── On the table ─────────

const THINGS: readonly ((p: Pen, kit: Kit) => void)[] = [
  (p, { look, gold }) => { // Biscuit with a bite
    const dough = lerpColor(gold, look.ink, 0.16);
    p.form(dough, (c) => {
      c.arc(0, 0, 0.13, -0.3, 4.9);
      c.arc(0.07, -0.11, 0.055, 3.2, 0.7, true);
      c.closePath();
    });
    for (let k = 0; k < 7; k++) p.disc(deep(look, dough, 0.6), ...polar(0.03 + (k % 3) * 0.03, k * 2.4 + 1.6), 0.017);
    for (let k = 0; k < 6; k++) p.disc(dough, 0.12 + (k % 3) * 0.035, -0.14 - ((k * 5) % 7) * 0.012, 0.009 + (k % 2) * 0.005);
  },
  (p, { look, ink }) => { // Sugar
    for (const [x, y, turn] of [[-0.06, 0.02, 0.2], [0.07, 0.05, -0.4], [0.02, -0.08, 0.7]] as const) p.at(x, y, 1, (q) => {
      q.box(look.pale, -0.045, -0.045, 0.09, 0.09, 0.012);
      q.flat(lerpColor(look.pale, ink, 0.16), -0.036, 0.015, 0.072, 0.022, 0.008);
    }, turn);
  },
  (p, { look, gold }) => { // Croissant
    const dough = lerpColor(gold, look.ink, 0.2);
    p.limb(dough, [[-0.17, 0.08], [-0.13, -0.05], [0, -0.1], [0.13, -0.05], [0.17, 0.08]], [0.02, 0.065, 0.085, 0.065, 0.02]);
    for (const x of [-0.1, -0.035, 0.035, 0.1]) p.curve(deep(look, dough, 0.42), 0.014, [[x * 0.9, -0.17 + Math.abs(x) * 0.7], [x * 1.12, -0.1 + Math.abs(x) * 0.5], [x * 0.9, -0.02 + Math.abs(x) * 0.4]]);
    p.curve(light(look, dough, 0.4), 0.013, [[-0.1, -0.09], [0, -0.135], [0.09, -0.1]]);
  },
  (p, { look, green, red, gold, cups }) => { // Little vase
    p.disc(withAlpha(look.ink, 0.22), 0.03, 0.04, 0.09);
    p.ball(cups[0], 0, 0, 0.075);
    p.disc(deep(look, cups[0], 0.5), 0, 0, 0.05);
    for (const a of [0.6, 2.7, 4.6]) p.ball(green, ...polar(0.09, a), 0.06, 0.028, a, 0.012);
    for (let k = 0; k < 6; k++) p.ball(k % 2 ? red : light(look, red, 0.3), ...polar(0.052, k * 1.047), 0.04, 0.03, k * 1.047, 0.01);
    p.disc(gold, 0, 0, 0.026);
  },
  (p, { look, foam, steel }) => { // Jug of milk
    p.disc(withAlpha(look.ink, 0.22), 0.03, 0.04, 0.12);
    p.box(steel, 0.07, -0.026, 0.13, 0.052, 0.024);
    p.form(steel, (c) => {
      c.moveTo(-0.165, 0);
      c.quadraticCurveTo(-0.11, -0.05, -0.08, -0.09);
      c.arc(0, 0, 0.12, -2.3, 2.3);
      c.quadraticCurveTo(-0.11, 0.05, -0.165, 0);
      c.closePath();
    });
    p.disc(lerpColor(foam[0], look.pale, 0.5), 0.0, 0, 0.09);
    p.arc(foam[1], 0.014, 0, 0, 0.06, 0, TAU);
    p.disc(foam[1], 0.0, 0, 0.022);
  },
];

// scheme-mode: semantic — coffee keeps its tones, foregrounds glaze cups and paint tables
export const coffeeFoamPictures: PatternGenerator = {
  name: 'coffee-foam-pictures',
  displayName: 'Coffee Foam Pictures',
  description:
    'Coffee cups seen from above whose milk foam has ideas: a fern, a swan, a sleeping fox, a storm with a tiny ship, a portrait of the guest, a mess that is sold as art, and a cat with one whisker that is a real cat hair.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cupSize = getParam(options, paramDefs, 'cupSize');
    const foamArt = getParam(options, paramDefs, 'foamArt');
    const full = getParam(options, paramDefs, 'table');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.4, 100) * cupSize;
    const [slideX, slideY, firstArt, firstTable, firstCup] = rolls(forkRand(rand), 5);
    const cupAt = forkPlaces(rand);
    const thingAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const base = brights[0];
    const hued = (hue: number, level: number) => (single ? toned(look, base, level) : near(look, hue, level));
    const brown = !single && hasWarmth(fgColors);
    const warm = (level: number, share: number) => (brown ? toned(look, lerpColor(near(look, 28, 0.5), '#8a5530', share), level) : hued(28, level));
    const kit: Kit = {
      look,
      ink: lerpColor(ink, base, 0.06),
      foam: single
        ? [toned(look, base, 0.98), toned(look, base, 0.72), toned(look, base, 0.5), toned(look, base, 0.3), toned(look, base, 0.1)]
        : [lerpColor(pale, brown ? '#fff3df' : '#ffffff', 0.5), warm(0.74, 0.6), warm(0.52, 0.7), warm(0.3, 0.85), warm(0.13, 0.85)],
      cups: single ? [0.94, 0.62, 0.8].map((level) => toned(look, base, level)) : [pale, ...brights.map((color, i) => toned(look, color, [0.56, 0.66, 0.5, 0.6][i % 4]))],
      woods: single ? [0.34, 0.5, 0.42].map((level) => toned(look, base, night ? level * 0.8 : level)) : [hued(205, night ? 0.36 : 0.52), hued(20, night ? 0.38 : 0.55), hued(150, night ? 0.34 : 0.5), hued(275, night ? 0.36 : 0.54)],
      floor: deep(look, hued(230, 0.3), 0.55),
      skins: look.skins,
      red: hued(4, 0.5),
      gold: hued(42, 0.74),
      ginger: hued(26, 0.6),
      green: hued(130, 0.46),
      steel: lerpColor(pale, ink, 0.32),
      bands: 1 + Math.round(foamArt * 2),
    };
    const { cups, woods } = kit;

    // Tables of two by two cups in rows, each row moved by half a table
    const [WIDE, HIGH, GAP] = [2.5, 2.38, 0.13];
    const [offX, offY] = [slideX * WIDE * 12, (slideY - 0.5) * 0.7 - HIGH * 0.5];
    pen.flat(kit.floor, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (let row = Math.floor((-halfY - offY) / HIGH) - 1; offY + row * HIGH < halfY + 0.4; row++) {
      const top = offY + row * HIGH;
      if (top + HIGH < -halfY - 0.4) continue;
      const left = offX + row * WIDE * 0.5;
      const [first, last] = [Math.floor((-halfX - left - 0.4) / WIDE), Math.floor((halfX - left + 0.4) / WIDE)];
      for (let i = first; i <= last; i++) {
        const x0 = left + i * WIDE;
        const wood = woods[wrap(i + row * 2 + Math.floor(firstTable * 12), Math.min(woods.length, 4))];
        const own = rolls(thingAt(row, i, 0), 6);
        const [w, h] = [WIDE - GAP, HIGH - GAP];
        const board: Trace = (c) => c.roundRect(x0, top, w, h, 0.16);
        pen.form(wood, board, 0.02);
        pen.clip(board, () => {
          // The grain flows around the knots
          const knots = [[x0 + (0.2 + own[0] * 0.6) * w, top + h * 0.2], [x0 + (0.2 + own[1] * 0.6) * w, top + h * 0.72]] as const;
          for (const [color, wide, shift] of [[deep(look, wood, 0.16), 0.03, 0], [light(look, wood, 0.1), 0.02, 0.05]] as const) pen.stroke(color, wide, (c) => {
            for (let k = 0; k < 20; k++) {
              const y = top + 0.04 + k * 0.12 + shift;
              for (let x = x0 - 0.05; x < x0 + w + 0.1; x += 0.12) {
                let push = Math.sin(x * 1.3 + k * 0.25 + own[2] * 6) * 0.03;
                for (const [kx, ky] of knots) push += (Math.sign(y - ky || 1) * 0.11) / (1 + ((x - kx) / 0.26) ** 2 + ((y - ky) / 0.2) ** 2);
                if (x < x0) c.moveTo(x, y + push);
                else c.lineTo(x, y + push);
              }
            }
          });
          for (const [kx, ky] of knots) {
            pen.disc(deep(look, wood, 0.34), kx, ky, 0.085, 0.045);
            pen.disc(deep(look, wood, 0.5), kx, ky, 0.05, 0.022);
          }
          for (const k of [1, 2, 3]) pen.line(deep(look, wood, 0.42), 0.016, [x0, top + (h * k) / 4], [x0 + w, top + (h * k) / 4]);
          pen.line(light(look, wood, 0.3), 0.03, [x0 + 0.1, top + 0.02], [x0 + w - 0.1, top + 0.02]);
        });
        // Crumbs, sugar, and what else was ordered
        for (const [k, [dx, dy]] of ([[0.5, 0.5], [0.0, 0.5], [0.5, 0.045], [0.5, 0.955], [1.0, 0.5]] as const).entries()) {
          const luck = rolls(thingAt(row, i, 1 + k), 5);
          const [x, y] = [x0 + mix(0.17, w - 0.17, dx), top + mix(0.13, h - 0.13, dy)];
          if (luck[0] > full * (k ? 0.75 : 1.2)) continue;
          pen.at(x + (luck[1] - 0.5) * 0.05, y, k ? 0.86 : 1.15, (p) => THINGS[wrap(i * 2 + row * 3 + k * 2 + Math.floor(firstCup * 5), THINGS.length)](p, kit), (luck[2] - 0.5) * 1.6, false, 0.014);
          ctx.fillStyle = light(look, kit.gold, 0.3);
          ctx.beginPath();
          for (let c = 0; c < 9; c++) {
            const [cx, cy] = polar(0.14 + ((c * 0.37 + luck[3]) % 1) * 0.12, c * 2.4 + luck[4] * 6, x, y);
            ctx.moveTo(cx + 0.012, cy);
            ctx.arc(cx, cy, 0.007 + (c % 3) * 0.004, 0, TAU);
          }
          ctx.fill();
        }
        for (const v of [0, 1]) for (const u of [0, 1]) {
          const luck = rolls(cupAt(row, i, u + v * 2), 9);
          const [x, y] = [x0 + w * (0.255 + u * 0.49) + (luck[0] - 0.5) * 0.04, top + h * (0.265 + v * 0.47) + (luck[1] - 0.5) * 0.05];
          if (Math.abs(x) > halfX + 0.75 || Math.abs(y) > halfY + 0.75) continue;
          const serial = i * 2 + u + (row * 2 + v) * 6 + Math.floor(firstArt * 30);
          const n = wrap(i * 2 + u + v * 3 + row * 5, 60);
          const color = distinct(wood, [0, 1, 2, 3].map((k) => cups[wrap(n + k + Math.floor(firstCup * 9), cups.length)]), 95);
          const plate = distinct(wood, [n % 2 ? light(look, color, 0.72) : pale, cups[wrap(n + 2, cups.length)]], 60);
          const side = u ? 1 : -1;
          const handle = (side > 0 ? 0 : Math.PI) + (v ? -1 : 1) * side * (0.5 + luck[2] * 0.3) * -1;
          pen.at(x, y, 1, (p) => cup(p, kit, luck[3] < 0.35 + foamArt * 0.7 ? wrap(serial, ART.length) : -1, n, color, plate, luck.slice(4), handle));
          // Somebody holds the handle
          if (luck[8] > full * 0.62) continue;
          const grip = polar(CUP + 0.15, handle, x, y);
          const from: Dot = [x + side * (0.68 + luck[7] * 0.1), v ? top + h + 0.4 : top - 0.4];
          const wrist: Dot = [grip[0] + side * 0.16, grip[1] + (v ? 0.24 : -0.24)];
          const arm: Arm = { skin: kit.skins[wrap(n * 3 + row, kit.skins.length)], cloth: distinct(wood, [1, 2, 3].map((k) => cups[wrap(n + k, cups.length)]), 95), trim: pale, pattern: wrap(n + row, 4), size: 1.15 };
          arm.trim = distinct(arm.cloth, [pale, kit.gold, kit.red], 90);
          // Guests reach in from between the tables
          pen.clip((c) => c.rect(x0 - 1, top - GAP, w + 2, h + GAP * 2), () => {
            sleeve(pen, arm, from, wrist);
            pen.at(wrist[0], wrist[1], arm.size, (q) => hand(q, arm.skin, { curl: 1, long: 0.62, fan: 0.03, thumb: [[-0.07, -0.07], [-0.14, -0.14], [-0.13, -0.24]] }), Math.atan2(grip[0] - wrist[0], wrist[1] - grip[1]) + side * 0.12 * (v ? 1 : -1), (side > 0) !== (v > 0));
          });
        }
      }
    }
    ctx.restore();
  },
};
