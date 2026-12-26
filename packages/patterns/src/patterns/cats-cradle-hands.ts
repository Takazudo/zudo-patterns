import { type ParamDef, type PatternGenerator, type PatternOptions, contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'handSize', label: 'Hand Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'figures', label: 'Figures (easy to artful)', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'players', label: 'Players', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.8 }),
];
const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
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
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.96, 0.76, 0.6, 0.86, 0.68]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e', '#cfc6bd'] : tones([0.08, 0.3, 0.02, 0.4, 0.18, 0.5]),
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
    /** Draws everything in this one colour, for shadows */
    readonly flatColor?: string,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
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
  facet(color: string | CanvasGradient, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const trace = (more: number) => {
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
    if (rim > 0 && !flatColor) {
      ctx.fillStyle = color.startsWith('#') ? deep(look, color, 0.72) : look.ink;
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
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
    ctx.strokeStyle = this.flatColor ?? color;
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

// ── Hands, seen from the back. The wrist is the origin, the fingers point up, the thumb to the right. ─────────

/** Knuckle, two joints and the tip, then the half width */
interface Finger {
  bones: readonly [Dot, Dot, Dot, Dot];
  wide: number;
}

/** From a knuckle: the direction, the bend at both joints (clockwise), the length and the half width */
const finger = (x: number, y: number, lean: number, bend: number, long: number, wide: number): Finger => {
  const go = (from: Dot, turn: number, far: number): Dot => [from[0] + Math.sin(turn) * far, from[1] - Math.cos(turn) * far];
  const base: Dot = [x, y];
  const pip = go(base, lean, long * 0.46);
  const dip = go(pip, lean + bend * 0.6, long * 0.3);
  return { bones: [base, pip, dip, go(dip, lean + bend, long * 0.24)], wide };
};

/** Thumb, index, middle, ring and little finger */
type Grip = readonly Finger[];
const OPEN: Grip = [
  { bones: [[0.1, -0.12], [0.27, -0.25], [0.37, -0.39], [0.42, -0.52]], wide: 0.063 },
  finger(0.17, -0.47, 0.3, 0.16, 0.42, 0.054),
  finger(0.06, -0.51, 0.05, 0.14, 0.48, 0.056),
  finger(-0.055, -0.49, -0.19, 0.16, 0.44, 0.053),
  finger(-0.16, -0.42, -0.46, 0.2, 0.35, 0.046),
];
/** Thumb and index meet, the others wave */
const PINCH: Grip = [
  { bones: [[0.1, -0.12], [0.3, -0.31], [0.38, -0.55], [0.32, -0.8]], wide: 0.06 },
  { bones: [[0.17, -0.47], [0.22, -0.68], [0.24, -0.81], [0.24, -0.93]], wide: 0.053 },
  finger(0.05, -0.51, -0.06, -0.5, 0.42, 0.055),
  finger(-0.06, -0.49, -0.3, -0.62, 0.37, 0.051),
  finger(-0.165, -0.41, -0.62, -0.62, 0.3, 0.045),
];
const TIP: Dot = [0.275, -0.93];
const PALM: readonly Dot[] = [[-0.135, 0.02], [-0.19, -0.2], [-0.215, -0.42], [-0.07, -0.53], [0.09, -0.545], [0.225, -0.46], [0.2, -0.24], [0.15, -0.06], [0.13, 0.02]];

type Extra = 'rings' | 'plaster' | 'bangles' | 'ring' | 'watch' | 'glove' | 'none';
const EXTRAS: readonly Extra[] = ['rings', 'none', 'plaster', 'glove', 'none', 'bangles', 'watch', 'none', 'ring'];

interface Skin {
  skin: string;
  polish: string;
  /** Sleeve, its ornament, the cuff */
  sleeve: string;
  print: string;
  cuff: string;
  cloth: number;
  hem: number;
  extra: Extra;
  metal: string;
}

/** Several rounded parts with one common outline */
function mass(pen: Pen, color: string, rim: number, limbs: readonly (readonly [readonly Dot[], readonly number[]])[], blob?: readonly Dot[]) {
  const edge = deep(pen.look, color, 0.72);
  const more = Math.max(rim, 1.2 / pen.pixel);
  for (const [points, widths] of limbs) pen.limb(edge, points, widths.map((w) => w + more), 0);
  if (blob) pen.blob(color, blob, more * 2);
  for (const [points, widths] of limbs) pen.limb(color, points, widths, 0);
}

function sleeveOf(pen: Pen, own: Skin, long: number) {
  const { look } = pen;
  const { sleeve, print, cuff, cloth, hem } = own;
  const top = 0.24;
  const body = (c: Ctx) => {
    c.moveTo(-0.185, top);
    c.quadraticCurveTo(-0.22, long * 0.6, -0.27, long);
    c.lineTo(0.27, long);
    c.quadraticCurveTo(0.22, long * 0.6, 0.185, top);
    c.closePath();
  };
  pen.form(sleeve, body);
  pen.clip(body, () => {
    const dark = deep(look, sleeve, 0.24);
    if (cloth === 0) for (let y = top + 0.12; y < long; y += 0.17) pen.curve(print, 0.075, [[-0.32, y - 0.01], [0, y + 0.035], [0.32, y - 0.01]]);
    if (cloth === 1) for (let row = 0; row * 0.125 + top < long; row++) for (let k = -3; k <= 3; k++) pen.disc(print, (k + (row % 2) / 2) * 0.14, top + 0.09 + row * 0.125, 0.038);
    if (cloth === 2) for (let y = top + 0.08; y < long + 0.1; y += 0.16) pen.line(print, 0.05, ...Array.from({ length: 9 }, (_, k): Dot => [-0.32 + k * 0.08, y + (k % 2) * 0.075]));
    if (cloth === 3) {
      for (let k = -2; k <= 2; k++) pen.line(print, 0.05, [k * 0.125, top], [k * 0.15, long]);
      for (let y = top + 0.12; y < long; y += 0.13) pen.line(withAlpha(print, 0.55), 0.05, [-0.32, y], [0.32, y]);
    }
    if (cloth === 4) for (let row = 0; row * 0.15 + top < long; row++) for (let k = -2; k <= 2; k++) {
      const [x, y] = [(k + (row % 2) / 2) * 0.2, top + 0.1 + row * 0.15];
      for (let p = 0; p < 5; p++) pen.disc(print, x + Math.cos(p * 1.257) * 0.034, y + Math.sin(p * 1.257) * 0.034, 0.024);
      pen.disc(cuff, x, y, 0.02);
    }
    if (cloth === 5) for (let k = -3; k <= 3; k++) pen.line(dark, 0.022, [k * 0.07, top], [k * 0.088, long]);
    pen.facet(withAlpha(look.ink, 0.17), [-0.4, top], [-0.12, top], [-0.17, long], [-0.4, long]);
  });
  // The cuff
  if (hem === 0) {
    pen.box(cuff, -0.215, top - 0.06, 0.43, 0.13, 0.03);
    pen.disc(print, 0.13, top + 0.005, 0.026);
    pen.line(deep(look, cuff, 0.3), 0.012, [-0.2, top + 0.045], [0.2, top + 0.045]);
  } else if (hem === 1) {
    pen.box(cuff, -0.205, top - 0.07, 0.41, 0.16, 0.055);
    for (let k = -4; k <= 4; k++) pen.line(deep(look, cuff, 0.3), 0.014, [k * 0.042, top - 0.045], [k * 0.042, top + 0.065]);
  } else if (hem === 2) {
    // A frill
    const wave = Array.from({ length: 13 }, (_, k): Dot => [-0.27 + k * 0.045, top - 0.1 + (k % 2) * 0.055]);
    pen.form(cuff, (c) => {
      c.moveTo(-0.19, top + 0.07);
      traceSmooth({ moveTo: (x: number, y: number) => c.lineTo(x, y), bezierCurveTo: (...p: [number, number, number, number, number, number]) => c.bezierCurveTo(...p), closePath: () => {} } as unknown as Ctx, wave, false);
      c.lineTo(0.19, top + 0.07);
      c.closePath();
    });
    for (let k = 1; k < 12; k += 2) pen.line(deep(look, cuff, 0.3), 0.012, [-0.27 + k * 0.045, top - 0.03], [(-0.27 + k * 0.045) * 0.74, top + 0.06]);
    pen.box(print, -0.2, top + 0.045, 0.4, 0.045, 0.02);
  } else {
    pen.box(sleeve, -0.2, top - 0.05, 0.4, 0.1, 0.02);
    for (const x of [-0.13, -0.05, 0.03]) pen.ball(own.metal, x, top + 0.075, 0.026, 0.026, 0, 0.012);
  }
}

function drawHand(pen: Pen, grip: Grip, own: Skin, long: number) {
  const { look } = pen;
  const { skin, polish, extra, metal } = own;
  const rim = 0.016;
  const shade = lerpColor(skin, look.single ? look.ink : near(look, 8, 0.25), 0.24);
  const crease = deep(look, skin, 0.42);
  pen.limb(skin, [[0, long], [0, 0.2], [0, 0.02]], [0.19, 0.15, 0.13], rim * 2);
  const limbs = grip.map(({ bones, wide }, i) => [bones, i ? [wide * 1.12, wide * 1.08, wide * 0.98, wide * 0.84] : [wide * 1.35, wide * 1.12, wide * 1.04, wide * 0.8]] as const);
  mass(pen, shade, rim, limbs, PALM);
  pen.limb(shade, [[0, 0.22], [0, -0.2]], [0.142, 0.14], 0);
  // Light from the right: the same parts again, a little smaller and to the right
  const lit = (d: Dot): Dot => [d[0] + 0.009, d[1] - 0.005];
  pen.blob(skin, PALM.map(([x, y]): Dot => [x * 0.93 + 0.012, y * 0.985 - 0.004]), 0);
  pen.limb(skin, [[0.014, 0.26], [0.012, -0.2]], [0.132, 0.13], 0);
  for (const [bones, widths] of limbs) pen.limb(skin, bones.map(lit), widths.map((w) => w * 0.86), 0);
  if (extra === 'glove') {
    // Knitted, without finger tips
    const wool = distinct(skin, [own.print, own.cuff, own.sleeve], 70);
    const short = grip.map(({ bones, wide }) => [[bones[0], between(bones[0], bones[1], 0.62)], [wide * 1.2, wide * 1.22]] as const);
    mass(pen, wool, rim, [...short, [[[0, 0.24], [0, -0.1]], [0.16, 0.16]]], PALM.map(([x, y]): Dot => [x * 1.04, y]));
    pen.limb(wool, [[0, 0.24], [0, -0.2]], [0.16, 0.16], 0);
    for (let k = 0; k < 6; k++) pen.curve(deep(look, wool, 0.26), 0.014, [[-0.19 + k * 0.012, -0.36 + k * 0.075], [0, -0.38 + k * 0.075], [0.17 - k * 0.006, -0.36 + k * 0.075]]);
    for (const { bones, wide } of grip) {
      const a = Math.atan2(bones[1][1] - bones[0][1], bones[1][0] - bones[0][0]) + Math.PI / 2;
      const [x, y] = between(bones[0], bones[1], 0.72);
      pen.line(light(look, wool, 0.5), 0.03, [x - Math.cos(a) * wide * 1.05, y - Math.sin(a) * wide * 1.05], [x + Math.cos(a) * wide * 1.05, y + Math.sin(a) * wide * 1.05]);
    }
  }
  // Knuckles, folds and nails
  for (const [i, { bones, wide }] of grip.entries()) {
    const [base, pip, dip, tip] = bones;
    const turn = Math.atan2(tip[1] - dip[1], tip[0] - dip[0]);
    if (i && extra !== 'glove') pen.arc(crease, 0.011, base[0], base[1] + 0.035, wide * 0.72, Math.PI * 1.15, Math.PI * 1.85);
    for (const [joint, next, size] of [[pip, dip, 0.55], [dip, tip, 0.45]] as const) {
      const a = Math.atan2(next[1] - joint[1], next[0] - joint[0]) + Math.PI / 2;
      for (const d of size > 0.5 ? [-0.13, 0.13] : [0]) {
        const [x, y] = [joint[0] + Math.sin(a) * d * wide * 2, joint[1] - Math.cos(a) * d * wide * 2];
        pen.line(crease, 0.009, [x - Math.cos(a) * wide * size, y - Math.sin(a) * wide * size], [x + Math.cos(a) * wide * size, y + Math.sin(a) * wide * size]);
      }
    }
    pen.at(tip[0], tip[1], wide, (nail) => {
      nail.box(polish, -0.62, -0.46, 1.16, 0.92, [0.3, 0.45, 0.45, 0.3], 0.13);
      nail.flat(withAlpha(look.pale, 0.55), -0.36, -0.3, 0.6, 0.2, 0.1);
    }, turn);
  }
  if (extra !== 'glove') pen.curve(crease, 0.011, [[0.115, -0.05], [0.155, -0.14], [0.21, -0.2]]);
  // What the hand wears
  const band = (i: number, at: number, stone: number) => {
    const { bones, wide } = grip[i];
    const [x, y] = between(bones[0], bones[1], at);
    pen.at(x, y, wide, (r) => {
      r.box(metal, -0.24, -1.14, 0.48, 2.28, 0.2, 0.16);
      if (stone === 1) r.ball(polish, 0, 0, 0.62, 0.62, 0, 0.2);
      if (stone === 2) r.poly(own.print, [[-0.7, 0], [0, -0.7], [0.7, 0], [0, 0.7]], 0.2);
      if (stone === 3) for (const d of [-0.6, 0, 0.6]) r.ball(look.pale, 0, d, 0.36, 0.36, 0, 0.16);
      if (stone) r.disc(withAlpha(look.pale, 0.8), -0.12, -0.2, 0.17);
    }, Math.atan2(bones[1][1] - bones[0][1], bones[1][0] - bones[0][0]));
  };
  if (extra === 'rings') {
    for (const [i, at, stone] of [[1, 0.35, 1], [1, 0.72, 0], [2, 0.32, 2], [2, 0.62, 3], [2, 0.88, 0], [3, 0.36, 1], [3, 0.74, 2], [4, 0.42, 3], [0, 0.95, 2]] as const) band(i, at, stone);
  } else if (extra === 'ring') band(3, 0.42, 1);
  else if (extra === 'plaster') {
    const { bones, wide } = grip[2];
    const [x, y] = between(bones[0], bones[1], 0.78);
    const strip = distinct(skin, [near(look, 30, 0.82), look.pale, polish], 45);
    pen.at(x, y, wide, (r) => {
      r.box(strip, -0.62, -1.2, 1.24, 2.4, 0.3, 0.16);
      r.flat(lerpColor(strip, look.ink, 0.14), -0.42, -0.5, 0.84, 1, 0.12);
      for (const [dx, dy] of [[-0.3, 0.85], [0.3, 0.85], [-0.3, -0.85], [0.3, -0.85]]) r.disc(deep(look, strip, 0.4), dx, dy, 0.09);
    }, Math.atan2(bones[1][1] - bones[0][1], bones[1][0] - bones[0][0]));
    pen.at(-0.03, -0.22, 0.07, (r) => {
      for (const turn of [0.7, -0.7]) r.at(0, 0, 1, (s) => s.box(strip, -1.5, -0.42, 3, 0.84, 0.4, 0.14), turn);
    });
  } else if (extra === 'watch') {
    pen.box(own.print, -0.15, 0.03, 0.3, 0.1, 0.02);
    pen.ball(metal, 0, 0.08, 0.1);
    pen.disc(look.pale, 0, 0.08, 0.075);
    pen.line(look.ink, 0.016, [0.03, 0.1], [0, 0.08], [0, 0.035]);
  } else if (extra === 'bangles') for (const [k, y] of [0.02, 0.07, 0.12].entries()) pen.curve(deep(look, k === 1 ? own.print : metal, 0.6), 0.046, [[-0.14, y - 0.012], [0, y + 0.02], [0.14, y - 0.012]]);
  if (extra === 'bangles') for (const [k, y] of [0.02, 0.07, 0.12].entries()) pen.curve(k === 1 ? own.print : metal, 0.026, [[-0.14, y - 0.012], [0, y + 0.02], [0.14, y - 0.012]]);
  sleeveOf(pen, own, long);
}

/** A cat's paw in the same place, with its soft side to us */
const TOES: Grip = [
  { bones: [[0.12, -0.2], [0.22, -0.26], [0.28, -0.3], [0.33, -0.34]], wide: 0.085 },
  finger(0.17, -0.4, 0.5, 0, 0.3, 0.092),
  finger(0.05, -0.47, 0.13, 0, 0.31, 0.098),
  finger(-0.09, -0.46, -0.2, 0, 0.3, 0.096),
  finger(-0.18, -0.36, -0.62, 0, 0.27, 0.086),
];

function drawPaw(pen: Pen, own: Skin, long: number) {
  const { look } = pen;
  const { skin, print, metal } = own;
  const mark = distinct(skin, [lerpColor(skin, look.ink, 0.34), lerpColor(skin, look.pale, 0.24)], 40);
  const pad = distinct(skin, [light(look, near(look, 355, 0.62), 0.25), look.pale, look.ink], 80);
  const limbs = TOES.map(({ bones, wide }) => [bones, [wide * 0.96, wide, wide * 1.06, wide * 1.02]] as const);
  for (const { bones, wide } of TOES) {
    const [, , dip, tip] = bones;
    const out = between(dip, tip, 1.6);
    pen.limb(look.pale, [out, between(dip, tip, 1.75 + 0.05 / wide)], [0.026, 0.005], 0.022);
  }
  pen.limb(skin, [[0, long], [0, 0.3], [0, 0]], [0.24, 0.19, 0.165], 0.032);
  mass(pen, skin, 0.016, limbs, PALM.map(([x, y]): Dot => [x * 1.1, y * 0.95]));
  pen.limb(skin, [[0, long], [0, 0.3], [0, -0.2]], [0.24, 0.19, 0.165], 0);
  for (let y = 0.1; y < long; y += 0.16) for (const side of [-1, 1]) pen.limb(mark, [[side * (0.185 + y * 0.05), y - 0.03], [side * 0.12, y + 0.015], [side * 0.045, y + 0.03]], [0.034, 0.026, 0.008], 0);
  pen.blob(pad, [[0, -0.33], [0.075, -0.3], [0.11, -0.22], [0.15, -0.13], [0.08, -0.08], [0, -0.1], [-0.08, -0.08], [-0.15, -0.13], [-0.11, -0.22], [-0.075, -0.3]], 0.014);
  pen.disc(withAlpha(look.pale, 0.5), -0.035, -0.265, 0.035, 0.02, -0.4);
  for (const { bones, wide } of TOES) {
    const [, pip, dip, tip] = bones;
    const [x, y] = between(pip, tip, 0.86);
    const turn = Math.atan2(tip[1] - dip[1], tip[0] - dip[0]);
    pen.ball(pad, x, y, wide * 0.66, wide * 0.5, turn, 0.014);
    pen.disc(withAlpha(look.pale, 0.5), x + Math.cos(turn) * wide * 0.2 - 0.01, y + Math.sin(turn) * wide * 0.2, wide * 0.2, wide * 0.13, turn);
  }
  // A bell on a ribbon
  pen.box(print, -0.215, 0.16, 0.43, 0.08, 0.03);
  pen.ball(metal, 0.02, 0.27, 0.062);
  pen.line(look.ink, 0.016, [-0.015, 0.28], [0.055, 0.28]);
  pen.disc(look.ink, 0.02, 0.302, 0.014);
}

/** Somebody who has to see it, with the chin on the lower edge. A head has a radius of one. */
const PEEKERS: readonly ((pen: Pen, own: Skin) => void)[] = [
  (pen, { skin, print, polish }) => { // A cat
    const { look } = pen;
    const line = distinct(skin, [look.ink, look.pale], 90);
    for (const side of [-1, 1]) {
      pen.blob(skin, [[side * 0.3, -0.7], [side * 0.62, -1.42], [side * 0.86, -1.4], [side * 0.98, -0.3]]);
      pen.blob(lerpColor(skin, near(look, 355, 0.7), 0.6), [[side * 0.5, -0.74], [side * 0.68, -1.18], [side * 0.78, -1.14], [side * 0.86, -0.5]], 0);
    }
    pen.blob(skin, [[0, -0.92], [0.72, -0.72], [1.02, 0], [0.8, 0.9], [-0.8, 0.9], [-1.02, 0], [-0.72, -0.72]]);
    for (const x of [-0.22, 0, 0.22]) pen.limb(lerpColor(skin, line, 0.4), [[x, -0.88], [x * 0.8, -0.56]], [0.07, 0.02], 0);
    for (const side of [-1, 1]) {
      pen.ball(distinct(skin, [near(look, 90, 0.8), look.pale], 60), side * 0.42, -0.12, 0.25, 0.28, 0, 0.07);
      pen.disc(look.ink, side * 0.42, -0.2, 0.13, 0.19);
      pen.disc(look.pale, side * 0.42 + 0.05, -0.28, 0.05);
      for (const k of [0, 1]) pen.line(line, 0.045, [side * 0.42, 0.36 + k * 0.1], [side * 1.24, 0.24 + k * 0.24]);
    }
    pen.poly(polish, [[-0.11, 0.2], [0.11, 0.2], [0, 0.32]], 0.06);
    pen.box(print, -0.8, 0.78, 1.6, 0.3, 0.1);
  },
  (pen, own) => { // A child with a fringe
    const { look } = pen;
    const { skin, print, sleeve } = own;
    const hair = distinct(skin, [pick(look.hairs, (own.cloth + 0.5) / 6), ...look.hairs], 60);
    for (const side of [-1, 1]) if (own.hem % 2) pen.blob(hair, [[side * 0.86, -0.7], [side * 1.5, -0.8], [side * 1.6, 0], [side * 1.3, 0.5], [side * 0.98, 0]]);
    else pen.ball(hair, side * 0.86, -0.86, 0.42);
    for (const side of [-1, 1]) if (own.hem % 2) pen.ball(print, side * 0.98, -0.5, 0.17);
    pen.ball(skin, 0, 0, 0.98, 1);
    pen.form(hair, (c) => {
      c.moveTo(-1.03, 0.1);
      c.bezierCurveTo(-1.16, -1.4, 1.16, -1.4, 1.03, 0.1);
      c.quadraticCurveTo(0.95, -0.24, 0.78, -0.36);
      c.lineTo(-0.78, -0.36);
      c.quadraticCurveTo(-0.95, -0.24, -1.03, 0.1);
    });
    const line = distinct(skin, [look.ink, look.pale], 90);
    for (const side of [-1, 1]) {
      pen.disc(line, side * 0.36, -0.08, 0.1, 0.14);
      pen.disc(lerpColor(skin, near(look, 6, 0.5), 0.3), side * 0.62, 0.24, 0.17, 0.12);
    }
    pen.disc(lerpColor(skin, look.ink, 0.2), 0, 0.12, 0.1, 0.08);
    pen.disc(line, 0, 0.5, 0.15, 0.18);
    // Fingers on the edge
    for (const side of [-1, 1]) for (let k = 0; k < 4; k++) pen.box(skin, side * 1.62 + (k - 2) * 0.2, 0.62, 0.2, 0.5, 0.1, 0.07);
    for (const side of [-1, 1]) pen.box(sleeve, side * 1.62 - 0.45, 0.94, 0.9, 0.5, 0.1);
  },
  (pen, own) => { // Glasses and a moustache
    const { look } = pen;
    const { skin, print } = own;
    const hair = light(look, distinct(skin, [...look.hairs].reverse(), 60), 0.3);
    for (const side of [-1, 1]) {
      pen.ball(skin, side * 0.98, 0.06, 0.2, 0.26);
      pen.ball(hair, side * 0.94, -0.3, 0.26, 0.4);
    }
    pen.ball(skin, 0, 0, 0.96, 1.06);
    const line = distinct(skin, [look.ink, look.pale], 90);
    for (const side of [-1, 1]) {
      pen.disc(line, side * 0.38, -0.14, 0.09, 0.12);
      pen.form(withAlpha(near(look, 200, 0.75), 0.4), (c) => c.ellipse(side * 0.38, -0.08, 0.3, 0.28, 0, 0, TAU), 0.09, print);
      pen.limb(hair, [[side * 0.2, -0.56], [side * 0.42, -0.66], [side * 0.64, -0.54]], [0.06, 0.08, 0.04], 0.05);
    }
    pen.line(print, 0.09, [-0.1, -0.1], [0.1, -0.1]);
    pen.ball(lerpColor(skin, near(look, 6, 0.5), 0.25), 0, 0.2, 0.17, 0.15, 0, 0.05);
    for (const side of [-1, 1]) pen.limb(hair, [[side * 0.06, 0.44], [side * 0.42, 0.42], [side * 0.86, 0.56]], [0.16, 0.18, 0.05], 0.07);
  },
];

/** First prize, of course */
function rosette(pen: Pen, color: string, pale: string, star: string) {
  for (const side of [-1, 1]) pen.poly(deep(pen.look, color, 0.2), [[side * 0.1, 0.4], [side * 0.62, 0.4], [side * 0.86, 1.9], [side * 0.5, 1.62], [side * 0.22, 1.9]]);
  pen.form(color, (c) => traceSmooth(c, Array.from({ length: 28 }, (_, i) => polar(i % 2 ? 1.04 : 0.86, (i / 28) * TAU))));
  pen.ball(pale, 0, 0, 0.62);
  pen.poly(star, Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.19 : 0.44, (i / 10) * TAU - Math.PI / 2)), 0.05);
}

// ── String figures. One closed loop each: fingers by name, or a place between the hands, where
// x goes from -1 to 1 and y from the middle fingers (-1) down to the thumbs (1). ─────────

type Hold = `${'L' | 'R'}${1 | 2 | 3 | 4 | 5}` | 'T';
type Knot = Hold | Dot;
interface Figure {
  loop: readonly Knot[];
  /** Held at the top by a third hand */
  top?: Dot;
  /** Hangs loosely */
  loose?: boolean;
}

const EASY: readonly Figure[] = [
  // Ladder
  { loop: ['L3', 'R3', [0.63, 1], [0.21, -1], [-0.21, 1], [-0.63, -1], 'L1', 'R1', [0.63, -1], [0.21, 1], [-0.21, -1], [-0.63, 1]] },
  // Fan
  { loop: ['L3', [-0.8, -0.56], [-0.44, -1.12], [0, -1.32], [0.44, -1.12], [0.8, -0.56], 'R3', [0.8, -0.46], [0.02, 1.02], [0.44, -1.08], [0, 1.02], [0, -1.3], [0, 1.02], [-0.44, -1.08], [-0.02, 1.02], 'L1', 'R1', [0, 1.08], [-0.8, -0.46]] },
  // Cup and saucer
  { loop: ['L1', 'R1', [0.26, 0.58], [-0.26, 0.58], [-0.5, -0.86], 'L3', 'R3', [0.5, -0.86], [0.26, 0.48], [-0.26, 0.48]] },
  // Star
  { top: [0, -1.35], loop: ['T', [0.46, 0.95], 'R1', [0.46, 0.9], [-0.7, -0.45], 'L3', [-0.7, -0.5], [0.7, -0.5], 'R3', [0.7, -0.45], [-0.46, 0.9], 'L1', [-0.46, 0.95]] },
  // Tower
  { top: [0, -1.75], loop: ['T', [0.1, -0.95], [0.2, -0.25], [0.4, 0.45], 'R1', [-0.4, 0.45], [0.2, -0.25], [-0.1, -0.95], 'T', [0.1, -0.95], [-0.2, -0.25], [0.4, 0.45], 'L1', [-0.4, 0.45], [-0.2, -0.25], [-0.1, -0.95]] },
];

const ARTFUL: readonly Figure[] = [
  // Fish in a dish
  { loop: ['L3', [-0.56, -0.42], [0.08, 0.44], [0.55, 0.06], 'R2', [0.55, -0.06], [0.08, -0.44], [-0.56, 0.42], 'L1', [-0.4, 1.12], [0.4, 1.12], 'R1', 'R3', [0.4, -1.12], [-0.4, -1.12]] },
  // House in one line
  { loop: ['L1', [-0.46, 1], [-0.46, -0.12], 'L3', [-0.46, -0.2], [0.46, -0.2], 'R3', [0.46, -0.12], [0.46, 1], [-0.46, -0.16], [0, -1.15], [0.46, -0.16], [-0.46, 1], [0.46, 1.06], 'R1'] },
  // Butterfly
  { loop: ['L3', [-0.62, -1.05], [-0.16, -0.62], [0.12, 0.3], [0.5, 1.05], 'R1', [0.62, 0.45], [0.08, 0.02], [-0.7, -0.2], 'L3', [-0.7, -0.2], [-0.08, 0.02], [-0.62, 0.45], 'L1', [-0.5, 1.05], [-0.12, 0.3], [0.16, -0.62], [0.62, -1.05], 'R3', [0.7, -0.2], [0, -0.1]] },
  // Heart
  { loop: ['L1', [0, 1.2], [-0.66, -0.3], 'L3', [-0.66, -0.42], [-0.48, -1.18], [-0.2, -1.12], [0, -0.46], [0.2, -1.12], [0.48, -1.18], [0.66, -0.42], 'R3', [0.66, -0.3], [0, 1.2], 'R1', [0, 1.38]] },
  // Boat
  { loop: ['L3', [0, -1.35], 'R3', [0, -1.25], [0.5, 0.1], [0.03, 0.2], [0.03, 0.42], [0.72, 0.4], 'R1', [0.42, 1.05], [-0.42, 1.05], 'L1', [-0.72, 0.4], [-0.03, 0.42], [-0.03, 0.2], [-0.42, 0.1], [0, -1.05]] },
];

/** Only the paws can do this one: a cat's face */
const CAT: Figure = { loop: ['L1', [0, 0.36], 'R1', [0.52, 0.72], [0.26, 1.18], [-0.26, 1.18], [-0.52, 0.72], [-0.7, -0.1], [-0.6, -1.5], 'L3', [-0.6, -1.42], [-0.26, -0.72], [0.26, -0.72], [0.6, -1.42], 'R3', [0.6, -1.5], [0.7, -0.1], [0.52, 0.8], [0.24, 1.26], [-0.24, 1.26], [-0.52, 0.8]] };
/** And this one happens to beginners */
const TANGLE: Figure = { loose: true, loop: ['L3', [-0.2, -0.7], [0.5, 0.2], [0.1, 1], [-0.45, 0.4], [0.1, -0.5], [0.55, -0.3], 'R3', [0.3, 0.6], [-0.3, 0.9], [-0.6, 0.1], [0, 0], [0.4, 0.9], 'R1', [0.2, 1.7], [-0.15, 0.6], [0.25, 0.1], [-0.2, 0.3], [-0.25, 1.5], 'L1', [-0.4, 0.2], [0.3, -0.2], [-0.1, -1.1]] };

interface Seat {
  /** Where the string lies on this finger, and the way to the tip */
  at: Dot;
  turn: number;
  wide: number;
}

/** The string: straight between its places, with a true over and under at every crossing */
function drawString(pen: Pen, points: readonly Dot[], seats: readonly (Seat | null)[], loose: boolean, color: string, edge: string, thick: number) {
  const { look } = pen;
  const count = points.length;
  // Around a finger the string has an upper and a lower end
  const ends = points.map((p, i): readonly [Dot, Dot] => {
    const seat = seats[i];
    if (!seat) return [p, p];
    const [before, after] = [points[(i + count - 1) % count], points[(i + 1) % count]];
    const [ux, uy] = [Math.cos(seat.turn), Math.sin(seat.turn)];
    const side = Math.sign((before[0] - p[0]) * -uy + (before[1] - p[1]) * ux + ((after[0] - p[0]) * -uy + (after[1] - p[1]) * ux)) || 1;
    const along = (d: Dot) => (d[0] - p[0]) * ux + (d[1] - p[1]) * uy;
    const high = along(before) > along(after) ? 1 : -1;
    const rim = (k: number): Dot => [p[0] + ux * k * thick * 0.75 - uy * side * seat.wide, p[1] + uy * k * thick * 0.75 + ux * side * seat.wide];
    return [rim(high), rim(-high)];
  });
  const line: Dot[][] = [];
  if (loose) {
    const path = ends.flatMap(([a, b], i) => (seats[i] ? [a, b] : [a]));
    const spots = sampleLimb([...path, path[0]], [0], 12).map(([x, y]): Dot => [x, y]);
    for (let i = 0; i + 1 < spots.length; i++) line.push([spots[i], spots[i + 1]]);
  } else for (let i = 0; i < count; i++) line.push([ends[i][1], ends[(i + 1) % count][0]]);
  // Around the back of each finger comes one band over its front
  const bands = seats.flatMap((seat, i) => {
    if (!seat) return [];
    const [a, b] = ends[i];
    const [cx, cy] = [seat.at[0] * 2 - (a[0] + b[0]) / 2, seat.at[1] * 2 - (a[1] + b[1]) / 2];
    return [[a, [mix(a[0], cx, 0.5), mix(a[1], cy, 0.5)], [mix(a[0], cx, 0.93), mix(a[1], cy, 0.93)]] as Dot[]];
  });
  const rim = thick + Math.max(0.012, 1.7 / pen.pixel);
  const cord = (path: readonly Dot[], tone: string, w: number) => {
    const { ctx } = pen;
    ctx.strokeStyle = tone;
    ctx.lineWidth = w;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    path.forEach(([x, y]) => ctx.lineTo(x, y));
    ctx.stroke();
  };
  // Outline first and then the string, so that bends have no seam
  const whole = (c: Ctx) => {
    for (const [a, b] of line) {
      c.moveTo(...a);
      c.lineTo(...b);
    }
  };
  pen.stroke(withAlpha(look.ink, 0.24), thick * 1.2, (c) => {
    for (const [a, b] of line) {
      c.moveTo(a[0] + thick * 0.5, a[1] + thick * 1.3);
      c.lineTo(b[0] + thick * 0.5, b[1] + thick * 1.3);
    }
  });
  for (const band of bands) cord(band, edge, rim);
  pen.stroke(edge, rim, whole);
  for (const band of bands) cord(band, color, thick);
  pen.stroke(color, thick, whole);
  // Crossings in the order of the string, over and under in turn
  const hits: { on: number; t: number; mate: number }[] = [];
  for (let i = 0; i < line.length; i++) for (let j = i + 2; j < line.length; j++) {
    const [[a, b], [c, d]] = [line[i], line[j]];
    const [rx, ry, sx, sy] = [b[0] - a[0], b[1] - a[1], d[0] - c[0], d[1] - c[1]];
    const cross = rx * sy - ry * sx;
    if (Math.abs(cross) < 1e-7) continue;
    const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / cross;
    const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / cross;
    if (t < 0.03 || t > 0.97 || u < 0.03 || u > 0.97) continue;
    hits.push({ on: i, t, mate: hits.length + 1 }, { on: j, t: u, mate: hits.length });
  }
  const order = hits.map((_, i) => i).sort((p, q) => hits[p].on - hits[q].on || hits[p].t - hits[q].t);
  const rank = new Map(order.map((id, place) => [id, place]));
  for (const [id, { on, t, mate }] of hits.entries()) {
    const over = rank.get(id)! % 2 === 0;
    if (!over || (rank.get(mate)! % 2 === 0 && mate > id)) continue;
    const [a, b] = line[on];
    const half = (thick * 1.5) / Math.max(0.001, Math.hypot(b[0] - a[0], b[1] - a[1]));
    const piece = [between(a, b, Math.max(0, t - half)), between(a, b, Math.min(1, t + half))];
    cord(piece, edge, rim);
    cord(piece, color, thick);
  }
  // A light twist
  if (pen.pixel * thick > 4) {
    pen.ctx.setLineDash([thick * 0.5, thick * 0.9]);
    pen.stroke(lerpColor(color, edge, 0.34), thick * 0.26, whole);
    pen.ctx.setLineDash([]);
  }
}

/** How bright a colour is between ink (0) and pale (1) */
const light01 = ({ ink, pale }: Look, color: string) => Math.log(lightness(color) / lightness(ink)) / Math.max(0.05, Math.log(lightness(pale) / lightness(ink)));

// ── Grounds ─────────

const GROUNDS: readonly ((pen: Pen, tone: string, w: number, h: number) => void)[] = [
  (pen, tone, w, h) => {
    for (let i = 0; i < 24; i += 2) pen.facet(tone, [0, 0], polar(w + h, (i / 24) * TAU + 0.07), polar(w + h, ((i + 1) / 24) * TAU + 0.07));
  },
  (pen, tone, w, h) => {
    for (let r = 0.06; r < (w + h) / 2; r += 0.09) pen.arc(tone, 0.022, 0, 0, r, 0, TAU);
  },
  (pen, tone, w, h) => {
    for (let y = -Math.ceil(h / 0.1); y <= h / 0.1; y++) for (let x = -Math.ceil(w / 0.1); x <= w / 0.1; x++) if (wrap(x + y, 2) === 0) pen.disc(tone, x * 0.055, y * 0.055, 0.0105);
  },
  (pen, tone, w, h) => {
    for (let x = -w; x < w + h; x += 0.085) pen.line(tone, 0.024, [x, h / 2], [x - h * 0.6, -h / 2]);
  },
  (pen, tone, w, h) => {
    for (let y = -h / 2; y < h / 2 + 0.06; y += 0.062) pen.line(tone, 0.012, ...Array.from({ length: 30 }, (_, k): Dot => [-w / 2 + (k / 29) * w * 1.02, y + (k % 2) * 0.026]));
  },
];

export const catsCradleHands: PatternGenerator = {
  name: 'cats-cradle-hands',
  displayName: "Cat's Cradle Hands",
  description:
    "Large hands play string games on bright cards: the loop becomes a ladder, a fan, a star, a heart and a fish in a dish. A third hand reaches in, one wears too many rings, one a plaster, and the cat's paws are winning.",
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const handSize = getParam(options, paramDefs, 'handSize');
    const figures = getParam(options, paramDefs, 'figures');
    const players = getParam(options, paramDefs, 'players');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.92, 130);
    const [slideX, slideY, firstHue, firstEasy, firstArt, pawAt] = rolls(forkRand(rand), 6);
    const cardAt = forkPlaces(rand);
    const handAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.006);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = look.single ? [look.brights[0], ink, look.brights[1]] : look.brights;
    const down = 0.54;
    const across = 0.8;
    const gap = 0.018;
    const offY = (slideY - 0.5) * 0.2;
    const metal = near(look, 45, 0.68);

    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down); row++) {
      const shift = (slideX - 0.5) * across + wrap(row, 2) * across * 0.5;
      const from = Math.floor((-halfX - shift) / across) - 1;
      const to = Math.ceil((halfX - shift) / across) + 1;
      const edgeAt = (col: number) => shift + (col + (cardAt(row, col, 1)() - 0.5) * 0.2) * across;
      for (let col = from; col <= to; col++) {
        const [x0, x1] = [edgeAt(col) + gap / 2, edgeAt(col + 1) - gap / 2];
        const [y0, y1] = [offY + row * down + gap / 2, offY + (row + 1) * down - gap / 2];
        if (x1 < -halfX - 0.1 || x0 > halfX + 0.1 || y1 < -halfY - 0.1 || y0 > halfY + 0.1) continue;
        const [w, h] = [x1 - x0, y1 - y0];
        const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
        const [level, ground, artful, take, takeSide, cordRoll, waver] = rolls(cardAt(row, col), 7);
        const serial = col + row * 3;
        const hue = colors[wrap(serial + Math.floor(firstHue * 7), colors.length)];
        const other = colors[wrap(serial + 2 + Math.floor(firstHue * 7), colors.length)];
        const card = look.single
          ? lerpColor(ink, pale, [0.02, 0.3, 0.86][wrap(serial, 3)])
          : toned(look, hue, light01(look, hue) > 0.5 ? (level < 0.6 ? 0.68 : 0.84) : level < 0.4 ? 0.24 : level < 0.75 ? 0.4 : 0.8);
        const darkCard = contrastRatio(card, pale) > contrastRatio(card, ink);
        const isPaw = wrap(col * 2 + row * 5 + Math.floor(pawAt * 11), 11) === 0;
        const isTangle = !isPaw && wrap(col * 2 + row * 5 + Math.floor(pawAt * 11), 11) === 5 && figures < 0.9;
        const figure = isPaw ? CAT : isTangle ? TANGLE : artful < figures * 0.8 ? ARTFUL[wrap(serial + Math.floor(firstArt * 5), ARTFUL.length)] : EASY[wrap(serial + Math.floor(firstEasy * 5), EASY.length)];
        const string = darkCard ? distinct(card, [cordRoll < 0.6 ? pale : light(look, metal, 0.4), pale], 110) : distinct(card, [cordRoll < 0.6 ? ink : toned(look, near(look, 5, 0.4), 0.3), ink], 110);

        const paint = (side: number, seat: number): Skin => {
          const own = rolls(handAt(row, col, seat), 9);
          const skins = look.skins;
          const skin = distinct(card, [skins[wrap(serial * 2 + (side > 0 && own[0] < 0.4 ? 1 : 0) + seat, skins.length)], ...skins], 62);
          const pool = colors.filter((c) => contrastRatio(c, card) > 1.25);
          const wools = pool.length ? pool : [pale, ink];
          const sleeve = distinct(card, [wools[Math.floor(own[1] * wools.length)], ...wools, pale, ink], 80);
          const print = distinct(sleeve, [colors[Math.floor(own[2] * colors.length)], pale, metal, ink], 95);
          return {
            skin, sleeve, print, metal,
            cuff: distinct(sleeve, [own[3] < 0.5 ? pale : other, pale, ink], 80),
            polish: own[4] < 0.45 ? lerpColor(skin, pale, 0.55) : distinct(skin, [colors[Math.floor(own[5] * colors.length)], pale], 70),
            cloth: Math.floor(own[6] * 6),
            hem: Math.floor(own[7] * 4),
            extra: EXTRAS[wrap(serial * 3 + (side > 0 ? 4 : 0) + seat + Math.floor(own[8] * 2), EXTRAS.length)],
          };
        };
        const fur = distinct(card, [near(look, 28, 0.62), ink, pale], 90);

        const size = 0.31 * handSize;
        const reach = 0.33 + (w - across) * 0.3;
        const lean = 0.42;
        const seatY = 0.155 * handSize + (figure.top ? 0.035 : 0);
        /** A place on the left hand, in the card */
        const placed = ([x, y]: Dot, side: number): Dot => {
          const [c, s] = [Math.cos(lean), Math.sin(lean)];
          return [side * (-reach + (x * c - y * s) * size), seatY + (x * s + y * c) * size];
        };
        const grip = isPaw ? TOES : OPEN;
        const seatOf = (name: string): Seat => {
          const { bones, wide } = grip[Number(name[1]) - 1];
          const side = name[0] === 'L' ? 1 : -1;
          const here = isPaw ? between(bones[2], bones[3], 0.2) : between(bones[1], bones[2], 0.5);
          const [a, b] = [placed(here, side), placed(isPaw ? bones[3] : bones[2], side)];
          return { at: a, turn: Math.atan2(b[1] - a[1], b[0] - a[0]), wide: wide * size * 1.05 };
        };
        const [index, thumb] = [seatOf('L3').at, seatOf('L1').at];
        const inner = Math.min(-seatOf('L2').at[0], -thumb[0]) - 0.02;
        const [midY, halfHigh] = [(index[1] + thumb[1]) / 2, (thumb[1] - index[1]) / 2 + 0.012];
        const spot = ([x, y]: Dot): Dot => [x * inner, midY + y * halfHigh];
        const topSpot = figure.top ? spot(figure.top) : null;
        const seats = figure.loop.map((k) => (typeof k === 'string' && k !== 'T' ? seatOf(k) : null));
        const points = figure.loop.map((k, i): Dot => (typeof k === 'string' ? (k === 'T' ? topSpot! : seats[i]!.at) : spot(k)));

        const frame = (c: Ctx) => c.roundRect(-w / 2, -h / 2, w, h, 0.02);
        pen.at(cx, cy, 1, (p) => {
          p.form(card, frame);
          p.clip(frame, () => {
            GROUNDS[Math.floor(ground * GROUNDS.length)](p, look.single ? lerpColor(card, darkCard ? pale : ink, 0.13) : lerpColor(card, lightness(card) > 7 ? other : light(look, hue, 0.3), 0.24), w, h);
            for (const side of [-1, 1]) p.at(side * reach, seatY, size, (hand) => {
              const own = paint(side, isPaw ? 0 : side + 2);
              if (isPaw) drawPaw(hand, { ...own, skin: fur }, 1.1);
              else drawHand(hand, OPEN, own, 1.1);
            }, side < 0 ? lean : -lean, side > 0, 0.03);
            drawString(p, points, seats, !!figure.loose, string, darkCard ? deep(look, card, 0.75) : lerpColor(card, pale, 0.7), Math.max(0.0105, 2 / unit));
            // The third hand
            const third = (x: number, y: number, turn: number, mirror: boolean) => p.at(x, y, size * 0.92, (hand) => {
              hand.at(-TIP[0], -TIP[1], 1, (turned) => drawHand(turned, PINCH, paint(1, 5), 1.1));
            }, turn, mirror, 0.03);
            if (topSpot) third(topSpot[0], topSpot[1] + 0.012, Math.PI - (waver - 0.5) * 0.5, waver < 0.5);
            if (isPaw) p.at(-w / 2 + 0.085, -h / 2 + 0.07, 0.046, (r) => rosette(r, distinct(card, [near(look, 5, 0.5), near(look, 215, 0.4), pale], 90), pale, metal), 0, false, 0.1);
            if (take < players * 0.45 && !isPaw && !topSpot) third(spot([takeSide < 0.5 ? -0.2 : 0.2, 0])[0], midY + halfHigh * (isTangle ? 0.9 : 1), (takeSide - 0.5) * 0.5, takeSide < 0.5);
            else if (take < players && !figure.top) p.at((takeSide - 0.5) * w * 0.3, h / 2 - 0.035, 0.078, (head) => {
              const own = paint(1, 6);
              const kind = Math.floor(waver * PEEKERS.length);
              PEEKERS[kind](head, kind ? own : { ...own, skin: distinct(card, [ink, near(look, 28, 0.55), pale], 90) });
            }, 0, false, 0.08);
          });
        });
      }
    }
    ctx.restore();
  },
};
