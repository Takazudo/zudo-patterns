import { type ParamDef, type PatternGenerator, type PatternOptions, contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'peopleSize', label: 'People Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'loads', label: 'Loads (light to towering)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'market', label: 'Market Bustle', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

// ── People, one unit tall, feet at y = 0 ─────────

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  /** Hair: 0 short, 1 bun, 2 long, 3 tails, 4 curls, 5 bob, 6 bald with a fringe of hair, 7 side parting */
  style: number;
  /** 0 none, 1 moustache, 2 full, 3 none but the mouth sits lower */
  beard: number;
  cut: 'trousers' | 'skirt' | 'dress' | 'coat';
  /** 0 plain, 1 stripes, 2 dots, 3 waistcoat, 4 one broad stripe */
  cloth: number;
  /** Width of the body, 1 is slim */
  wide: number;
  child: boolean;
  specs: boolean;
}
type Mood = 'smile' | 'open' | 'closed' | 'sour' | 'laugh' | 'calm';

/** A head of radius one. `face` turns it from -1 to 1. */
function drawHead(pen: Pen, wear: Pick<Wear, 'skin' | 'hair' | 'style' | 'beard' | 'specs'>, face: number, back: boolean, mood: Mood, hat?: (pen: Pen) => void) {
  const { look } = pen;
  const { skin, hair, style, beard, specs } = wear;
  const way = face < 0 ? -1 : 1;
  const sheen = light(look, hair, 0.22);
  if (style === 1) pen.ball(hair, -face * 0.5, -1.16, 0.46, 0.42);
  if (style === 3) for (const side of face ? [-way] : [-1, 1]) {
    pen.blob(hair, [[side * 0.8, -0.35], [side * 1.5, -0.45], [side * 1.72, 0.3], [side * 1.42, 0.95], [side * 1.05, 0.3]]);
    pen.ball(look.pale, side * 0.98, -0.16, 0.16, 0.2, 0, 0.05);
  }
  if (!back) {
    if (style === 2) pen.blob(hair, [[0, -1.1], [1.06, -0.6], [1.18, 0.5], [1.06, 1.36], [0, 1.2], [-1.06, 1.36], [-1.18, 0.5], [-1.06, -0.6]]);
    if (style === 5) pen.blob(hair, [[0, -1.1], [1.06, -0.6], [1.22, 0.2], [1.02, 0.72], [-1.02, 0.72], [-1.22, 0.2], [-1.06, -0.6]]);
    if (style === 4) for (let i = 0; i < 11; i++) pen.ball(hair, Math.cos(i * 0.4 + 2.72) * 0.94, -0.16 + Math.sin(i * 0.4 + 2.72) * 0.94, 0.38, 0.38, 0, pen.rim * 0.8);
  }
  for (const side of [-1, 1]) if (!face || side !== way) pen.ball(skin, side * 0.96 - face * 0.16, 0.1, 0.17, 0.22);
  pen.blob(skin, [[0, -1], [0.78, -0.68], [0.96, 0.06], [0.68, 0.74], [0, 1.02], [-0.68, 0.74], [-0.96, 0.06], [-0.78, -0.68]]);
  if (back) {
    const drop = style === 2 ? 1.36 : style === 5 ? 0.8 : style === 6 ? 0.5 : 0.62;
    if (style === 4) for (const [x, y, r] of [[-0.6, -0.6, 0.5], [0, -0.82, 0.52], [0.6, -0.6, 0.5], [-0.84, 0, 0.42], [0.84, 0, 0.42], [-0.5, 0.42, 0.44], [0.5, 0.42, 0.44], [0, 0.1, 0.7]]) pen.ball(hair, x, y, r, r, 0, pen.rim * 0.8);
    else pen.blob(hair, [[0, -1.12], [0.86, -0.74], [1.05, 0], [0.9, drop * 0.8], [0, drop], [-0.9, drop * 0.8], [-1.05, 0], [-0.86, -0.74]]);
    if (style !== 4) for (const x of [-0.45, 0, 0.45]) pen.curve(sheen, 0.06, [[x * 0.5, -0.8], [x * 1.3, -0.1], [x * 1.2, drop * 0.72]]);
    hat?.(pen);
    return;
  }
  const s = face * 0.3;
  if (style === 6) for (const side of [-1, 1]) pen.blob(hair, [[side * 0.86, -0.4], [side * 1.12, 0], [side * 1.0, 0.36], [side * 0.8, 0.1]]);
  else pen.form(hair, (c) => {
    c.moveTo(-1.02, 0.08);
    c.bezierCurveTo(-1.2, -1.38, 1.2, -1.38, 1.02, 0.08);
    if (style === 7) {
      c.quadraticCurveTo(0.94, -0.36, 0.72, -0.44);
      c.quadraticCurveTo(0, -0.34, -0.4 + s, -0.74);
      c.quadraticCurveTo(-0.86, -0.4, -1.02, 0.08);
    } else {
      c.quadraticCurveTo(0.9, -0.36, 0.42 + s, -0.5);
      c.quadraticCurveTo(-0.5 + s, -0.56, -0.8 + s * 0.6, -0.24);
      c.quadraticCurveTo(-0.94, -0.12, -1.02, 0.08);
    }
  });
  const line = distinct(skin, [look.ink, look.pale], 55);
  const blush = lerpColor(skin, look.single ? look.ink : near(look, 6, 0.5), 0.24);
  const [a, b] = [s - 0.35 * (1 + (face > 0 ? 0 : -Math.abs(face) * 0.3)), s + 0.35 * (1 + (face < 0 ? 0 : -Math.abs(face) * 0.3))];
  const eyeY = 0.02;
  for (const x of [a, b]) {
    pen.disc(blush, x + (x < s ? -0.2 : 0.2) * (1 - Math.abs(face) * 0.5), 0.36, 0.17, 0.12);
    if (mood === 'closed' || mood === 'laugh') pen.arc(line, 0.09, x, eyeY + (mood === 'laugh' ? 0.08 : -0.06), 0.14, (mood === 'laugh' ? 1.1 : 0.1) * Math.PI, (mood === 'laugh' ? 1.9 : 0.9) * Math.PI);
    else pen.disc(line, x, eyeY, 0.1, 0.13);
    if (specs) {
      pen.form(withAlpha(near(look, 200, 0.75), 0.45), (c) => c.ellipse(x, eyeY + 0.02, 0.26, 0.26, 0, 0, TAU), 0.09, line);
    }
  }
  if (specs) pen.line(line, 0.08, [a + 0.24, eyeY], [b - 0.24, eyeY]);
  pen.disc(lerpColor(skin, look.ink, 0.2), s * 1.35, 0.22, 0.1, 0.075);
  const y = beard ? 0.7 : 0.56;
  if (beard === 2) {
    pen.blob(hair, [[-0.96, 0.16], [-0.66, 0.5], [s, 0.36], [0.66, 0.5], [0.96, 0.16], [0.84, 0.94], [s, 1.4], [-0.84, 0.94]]);
    pen.disc(skin, s, 0.68, 0.3, 0.17);
  }
  if (beard === 1) for (const side of [-1, 1]) pen.limb(hair, [[s + side * 0.05, 0.4], [s + side * 0.34, 0.46], [s + side * 0.6, 0.26]], [0.12, 0.12, 0.04], 0.05);
  if (mood === 'open') pen.disc(line, s, y + 0.02, 0.15, 0.17);
  else if (mood === 'laugh') pen.form(line, (c) => {
    c.moveTo(s - 0.3, y - 0.1);
    c.quadraticCurveTo(s, y - 0.02, s + 0.3, y - 0.1);
    c.quadraticCurveTo(s, y + 0.44, s - 0.3, y - 0.1);
  }, 0);
  else if (mood === 'sour') pen.arc(line, 0.09, s, y + 0.2, 0.22, 1.2 * Math.PI, 1.8 * Math.PI);
  else if (mood === 'calm') pen.line(line, 0.09, [s - 0.16, y], [s + 0.16, y]);
  else pen.arc(line, 0.09, s, y - 0.2, 0.26, 0.16 * Math.PI, 0.84 * Math.PI);
  hat?.(pen);
}

interface Colors {
  red: string;
  orange: string;
  yellow: string;
  green: string;
  leaf: string;
  blue: string;
  sky: string;
  violet: string;
  rose: string;
  white: string;
  dark: string;
  wood: string;
  straw: string;
  clay: string;
}

// ── Printed cloth. Invented bold motifs, laid over an area half a unit wide and one unit high. ─────────

type Print = (p: Pen, a: string, b: string) => void;

const every = (from: number, to: number, step: number, draw: (v: number, k: number) => void) => {
  for (let v = from, k = 0; v <= to; v += step, k++) draw(v, k);
};
const PRINTS: readonly Print[] = [
  (p, a, b) => every(-0.95, 0, 0.13, (y, k) => p.line(k % 2 ? a : b, 0.045, ...Array.from({ length: 9 }, (_, i): Dot => [-0.32 + i * 0.08, y + (i % 2 ? 0.055 : 0)]))),
  (p, a, b) => every(-0.92, 0, 0.17, (y, k) => every(-0.34 + (k % 2) * 0.085, 0.36, 0.17, (x) => { p.disc(a, x, y, 0.068); p.disc(b, x, y, 0.036); })),
  (p, a, b) => every(-0.5, 0.95, 0.12, (x, k) => p.line(k % 2 ? a : b, k % 2 ? 0.055 : 0.026, [x - 0.9, 0.05], [x, -0.95])),
  (p, a, b) => every(-0.94, 0.05, 0.12, (y, k) => every(-0.36 + (k % 2) * 0.075, 0.36, 0.15, (x) => { p.facet(a, [x, y - 0.075], [x + 0.055, y], [x, y + 0.075], [x - 0.055, y]); p.disc(b, x, y, 0.018); })),
  (p, a, b) => every(-0.95, 0.1, 0.095, (y, k) => every(-0.36 + (k % 2) * 0.08, 0.4, 0.16, (x) => { p.arc(a, 0.026, x, y, 0.07, Math.PI, TAU); p.disc(b, x, y - 0.012, 0.025); })),
  (p, a, b) => every(-0.9, 0.05, 0.19, (y, k) => every(-0.3 + (k % 2) * 0.1, 0.36, 0.2, (x) => { for (const side of [-1, 1]) p.disc(a, x + side * 0.032, y - 0.01, 0.026, 0.062, side * 0.6); p.line(b, 0.016, [x, y - 0.07], [x, y + 0.075]); })),
  (p, a, b) => every(-0.96, 0, 0.11, (y, k) => every(-0.33, 0.33, 0.11, (x, i) => { if ((i + k) % 2) p.flat(a, x, y, 0.112, 0.112); else p.disc(b, x + 0.055, y + 0.055, 0.024); })),
  (p, a, b) => every(-0.95, 0.05, 0.13, (y, k) => every(-0.36, 0.36, 0.12, (x) => p.facet(k % 2 ? a : b, [x, y], [x + 0.12, y], [x + 0.06, y - 0.11]))),
  (p, a, b) => every(-0.92, 0.05, 0.16, (y, k) => every(-0.34 + (k % 2) * 0.12, 0.4, 0.24, (x) => { p.form(a, (c) => { c.moveTo(x - 0.1, y); c.quadraticCurveTo(x, y - 0.12, x + 0.1, y); c.quadraticCurveTo(x, y + 0.12, x - 0.1, y); }, 0); p.disc(b, x, y, 0.036); })),
  (p, a, b) => every(-0.96, 0.05, 0.1, (y, k) => p.curve(k % 2 ? a : b, 0.036, Array.from({ length: 9 }, (_, i): Dot => [-0.34 + i * 0.085, y + (i % 2 ? 0.03 : -0.03)]))),
  (p, a, b) => { for (const [x, y] of [[-0.02, -0.72], [0.04, -0.26]]) { for (let i = 0; i < 12; i++) p.facet(i % 2 ? a : b, polar(0.05, i * 0.5236 - 0.2, x, y), polar(0.05, i * 0.5236 + 0.2, x, y), polar(0.24, i * 0.5236, x, y)); p.disc(a, x, y, 0.06); } },
  (p, a, b) => every(-0.32, 0.34, 0.1, (x, k) => { p.line(k % 2 ? a : b, 0.03, [x, -0.96], [x, 0]); if (k % 2) every(-0.9, 0, 0.1, (y) => p.disc(b, x, y, 0.024)); }),
  (p, a, b) => every(-0.9, 0.05, 0.15, (y, k) => every(-0.3 + (k % 2) * 0.13, 0.4, 0.26, (x) => { p.disc(a, x, y, 0.075, 0.036); p.facet(a, [x + 0.055, y], [x + 0.115, y - 0.04], [x + 0.115, y + 0.04]); p.disc(b, x - 0.04, y - 0.006, 0.013); })),
  (p, a, b) => every(-0.94, 0, 0.21, (y, k) => every(-0.3 + (k % 2) * 0.09, 0.36, 0.18, (x) => { p.line(a, 0.03, [x - 0.055, y], [x + 0.055, y]); for (let i = 0; i < 4; i++) p.line(b, 0.018, [x - 0.048 + i * 0.032, y], [x - 0.048 + i * 0.032, y + 0.08]); })),
];

// ── What travels on heads. The ring on the head is y = 0. ─────────

type Load = (p: Pen, c: Colors) => void;

const basket = (p: Pen, c: Colors, top: number, foot: number, high: number, color = c.straw) => {
  p.form(color, (g) => { g.moveTo(-top, -high); g.lineTo(top, -high); g.quadraticCurveTo(top * 0.96, -high * 0.3, foot, 0); g.lineTo(-foot, 0); g.quadraticCurveTo(-top * 0.96, -high * 0.3, -top, -high); });
  for (const t of [0.3, 0.66]) p.line(c.wood, 0.018, [-mix(foot, top, t) * 1.02, -high * t], [mix(foot, top, t) * 1.02, -high * t]);
  for (let k = -3; k <= 3; k++) p.line(c.wood, 0.012, [k * foot * 0.28, -0.01], [k * top * 0.28, -high + 0.01]);
};
const bowl = (p: Pen, color: string, trim: string, y: number, r: number) => {
  p.form(color, (g) => { g.moveTo(-r, y - r * 0.5); g.bezierCurveTo(-r * 0.9, y + r * 0.06, -r * 0.5, y, 0, y); g.bezierCurveTo(r * 0.5, y, r * 0.9, y + r * 0.06, r, y - r * 0.5); g.closePath(); });
  p.line(trim, 0.024, [-r * 0.84, y - r * 0.26], [r * 0.84, y - r * 0.26]);
};

const LOADS: readonly Load[] = [
  (p, c) => { // Bowls, and one more
    const colors = [c.blue, c.yellow, c.red, c.white, c.green, c.orange];
    colors.forEach((color, k) => p.at(Math.sin(k * 1.1) * 0.022, -k * 0.115, 1, (q) => bowl(q, color, colors[(k + 3) % 6], 0, 0.3 - k * 0.022)));
  },
  (p, c) => { // Pineapples
    for (const [x, y] of [[-0.2, -0.3], [0.2, -0.3], [0, -0.38]]) {
      for (let k = -2; k <= 2; k++) p.poly(k % 2 ? c.leaf : c.green, [[x - 0.03, y - 0.15], [x + k * 0.06, y - 0.36 + Math.abs(k) * 0.045], [x + 0.03, y - 0.15]], 0.012);
      p.ball(c.yellow, x, y, 0.115, 0.17);
      for (let k = -1; k <= 1; k++) { p.line(c.orange, 0.014, [x - 0.1, y + k * 0.09 - 0.04], [x + 0.1, y + k * 0.09 + 0.05]); p.line(c.orange, 0.014, [x + 0.1, y + k * 0.09 - 0.04], [x - 0.1, y + k * 0.09 + 0.05]); }
    }
    basket(p, c, 0.36, 0.2, 0.24);
  },
  (p, c) => { // Folded cloth
    [c.violet, c.yellow, c.red, c.sky, c.white, c.green, c.rose].forEach((color, k) => {
      const x = Math.sin(k * 2.1) * 0.03;
      p.box(color, x - 0.3, -0.105 - k * 0.1, 0.6, 0.1, [0.05, 0.02, 0.02, 0.05]);
      const mark = [c.white, c.blue, c.yellow][k % 3];
      if (k % 2) for (let i = 0; i < 5; i++) p.disc(mark, x - 0.2 + i * 0.1, -0.055 - k * 0.1, 0.02);
      else for (let i = 0; i < 4; i++) p.facet(mark, [x - 0.22 + i * 0.12, -0.02 - k * 0.1], [x - 0.14 + i * 0.12, -0.02 - k * 0.1], [x - 0.18 + i * 0.12, -0.09 - k * 0.1]);
    });
  },
  (p, c) => { // A table, legs up, with the pots inside
    for (const x of [-0.36, -0.2, 0.2, 0.36]) p.box(c.wood, x - 0.025, -0.62, 0.05, 0.56, 0.02);
    p.ball(c.clay, 0, -0.24, 0.15, 0.15);
    p.box(c.clay, -0.07, -0.44, 0.14, 0.08, 0.02);
    p.line(c.white, 0.022, [-0.13, -0.24], [0.13, -0.24]);
    p.box(c.wood, -0.42, -0.08, 0.84, 0.08, 0.02);
    p.line(c.straw, 0.02, [-0.36, -0.4], [0.36, -0.4]);
  },
  (p, c) => { // The sewing machine
    p.box(c.wood, -0.36, -0.09, 0.72, 0.09, 0.02);
    p.form(c.dark, (g) => { g.moveTo(-0.3, -0.09); g.lineTo(-0.3, -0.42); g.quadraticCurveTo(-0.28, -0.5, -0.2, -0.5); g.lineTo(0.18, -0.5); g.quadraticCurveTo(0.27, -0.5, 0.27, -0.38); g.lineTo(0.27, -0.09); g.lineTo(0.13, -0.09); g.lineTo(0.13, -0.34); g.lineTo(-0.17, -0.34); g.lineTo(-0.17, -0.27); g.lineTo(-0.27, -0.27); g.lineTo(-0.27, -0.09); g.closePath(); });
    p.line(c.white, 0.02, [-0.22, -0.27], [-0.22, -0.12]);
    p.ball(c.red, 0.33, -0.38, 0.06, 0.13);
    p.disc(c.dark, 0.33, -0.38, 0.02, 0.05);
    p.curve(c.yellow, 0.022, [[-0.12, -0.43], [-0.02, -0.46], [0.06, -0.4], [0.16, -0.43]]);
    p.box(c.rose, -0.05, -0.58, 0.07, 0.08, 0.015);
    p.poly(c.sky, [[-0.42, -0.1], [-0.17, -0.13], [-0.12, -0.08], [-0.4, 0.02]]);
  },
  (p, c) => { // The rooster enjoys the view
    basket(p, c, 0.32, 0.2, 0.22, c.orange);
    for (const [color, a, r] of [[c.green, 0.4, 0.34], [c.blue, 0.12, 0.38], [c.red, -0.16, 0.36]] as const) p.limb(color, [[-0.12, -0.42], polar(r * 0.7, Math.PI + a + 0.7, -0.08, -0.4), polar(r, Math.PI + a, -0.1, -0.42)], [0.06, 0.05, 0.025]);
    p.blob(c.white, [[-0.18, -0.44], [-0.1, -0.28], [0.1, -0.26], [0.2, -0.42], [0.2, -0.68], [0.1, -0.72], [0.04, -0.52], [-0.08, -0.5]]);
    p.blob(c.orange, [[-0.14, -0.42], [0.02, -0.46], [0.08, -0.36], [-0.04, -0.31]]);
    p.blob(c.red, [[0.03, -0.72], [0.04, -0.84], [0.09, -0.79], [0.13, -0.87], [0.17, -0.79], [0.22, -0.82], [0.2, -0.7]]);
    p.ball(c.white, 0.13, -0.68, 0.085);
    p.facet(c.yellow, [0.2, -0.71], [0.31, -0.66], [0.2, -0.63]);
    p.disc(c.red, 0.2, -0.59, 0.028, 0.045);
    p.disc(c.dark, 0.15, -0.7, 0.018);
  },
  (p, c) => { // Three big pots
    for (const [k, r] of [0.25, 0.19, 0.13].entries()) {
      const y = [-0.21, -0.54, -0.8][k];
      p.ball([c.clay, c.wood, c.clay][k], 0, y, r, r * 0.84);
      p.line(c.white, 0.022, ...Array.from({ length: 9 }, (_, i): Dot => [-r * 0.86 + (i / 8) * r * 1.72, y + (i % 2 ? 0.03 : -0.03)]));
      p.box([c.clay, c.wood, c.clay][k], -r * 0.44, y - r * 0.98, r * 0.88, 0.05, 0.015);
    }
  },
  (p, c) => { // Bananas
    basket(p, c, 0.34, 0.2, 0.18);
    for (let row = 0; row < 3; row++) for (let k = 0; k < 5 - row; k++) { const x = -0.24 + row * 0.06 + k * 0.12; p.limb(k % 3 === 1 ? c.leaf : c.yellow, [[x - 0.05, -0.18 - row * 0.12], [x, -0.29 - row * 0.12], [x + 0.08, -0.32 - row * 0.12]], [0.022, 0.042, 0.018]); }
    p.limb(c.wood, [[0, -0.5], [0.05, -0.62]], [0.03, 0.025]);
  },
  (p, c) => { // Firewood
    for (const [x, y, r] of [[-0.3, -0.1, 0.09], [-0.1, -0.1, 0.1], [0.1, -0.09, 0.09], [0.29, -0.1, 0.09], [-0.2, -0.26, 0.09], [0, -0.27, 0.1], [0.2, -0.26, 0.09], [-0.1, -0.43, 0.09], [0.1, -0.43, 0.09]]) { p.ball(c.wood, x, y, r); p.disc(c.straw, x, y, r * 0.72); p.arc(c.wood, 0.014, x, y, r * 0.4, 0, TAU); }
    for (const x of [-0.2, 0.2]) p.curve(c.red, 0.035, [[x * 1.2, 0], [x, -0.26], [x * 0.5, -0.53]]);
  },
  (p, c) => { // Fish, very fresh
    for (const [x, turn, color] of [[-0.18, -0.35, c.sky], [0.02, 0.06, c.blue], [0.2, 0.42, c.rose]] as const) p.at(x, -0.16, 1, (q) => {
      q.poly(color, [[0, -0.36], [-0.1, -0.52], [0, -0.46], [0.1, -0.52]]);
      q.ball(color, 0, -0.17, 0.085, 0.24);
      for (const y of [-0.12, -0.2, -0.28]) q.arc(c.white, 0.014, 0, y, 0.045, Math.PI, TAU);
    }, turn);
    bowl(p, c.white, c.red, 0, 0.38);
  },
  (p, c) => { // Eggs, no jokes please
    for (let row = 0; row < 4; row++) {
      for (let k = 0; k < 6 - row; k++) p.ball(k % 3 === row % 3 ? c.straw : c.white, -0.3 + row * 0.06 + k * 0.12, -0.12 - row * 0.15, 0.054, 0.066);
      p.box(c.sky, -0.36 + row * 0.06, -0.08 - row * 0.15, 0.72 - row * 0.12, 0.05, 0.02);
    }
  },
  (p, c) => { // Melons
    for (const [x, y] of [[-0.2, -0.28], [0.18, -0.29], [-0.02, -0.52]]) {
      p.ball(c.green, x, y, 0.2, 0.17);
      for (const k of [-0.6, 0, 0.6]) p.curve(c.leaf, 0.028, [[x + k * 0.1, y - 0.15], [x + k * 0.24, y], [x + k * 0.1, y + 0.15]]);
    }
    basket(p, c, 0.38, 0.22, 0.17, c.rose);
  },
  (p, c) => { // A tree moves house
    p.limb(c.wood, [[0, -0.2], [0.03, -0.42], [-0.01, -0.6]], [0.035, 0.028, 0.022]);
    for (let k = 0; k < 9; k++) { const [x, y] = polar(0.26, k * 0.7, 0, -0.68); p.ball(k % 2 ? c.leaf : c.green, x * 0.82, y, 0.15, 0.075, k * 0.7); }
    for (const [x, y] of [[-0.12, -0.62], [0.13, -0.7], [0.0, -0.84]]) p.ball(c.orange, x, y, 0.048);
    p.poly(c.blue, [[-0.24, -0.24], [0.24, -0.24], [0.17, 0], [-0.17, 0]]);
    p.line(c.white, 0.024, [-0.21, -0.14], [0.21, -0.14]);
  },
  (p, c) => { // Chairs in chairs
    for (let k = 2; k >= 0; k--) {
      const color = [c.red, c.yellow, c.sky][k];
      const y = -k * 0.17;
      p.line(color, 0.045, [-0.24, y - 0.02], [-0.24, y - 0.26], [-0.28, y - 0.58]);
      p.line(color, 0.045, [0.24, y - 0.02], [0.22, y - 0.26]);
      p.box(color, -0.28, y - 0.29, 0.53, 0.06, 0.02);
      p.box(color, -0.31, y - 0.6, 0.08, 0.16, 0.02);
    }
  },
  (p, c) => { // The cat did not ask
    basket(p, c, 0.32, 0.2, 0.2, c.sky);
    p.blob(c.orange, [[-0.24, -0.2], [-0.24, -0.36], [-0.04, -0.42], [0.16, -0.36], [0.24, -0.2]]);
    p.poly(c.orange, [[0.02, -0.4], [0.02, -0.55], [0.11, -0.47]]);
    p.poly(c.orange, [[0.28, -0.4], [0.28, -0.55], [0.19, -0.47]]);
    p.ball(c.orange, 0.15, -0.37, 0.145, 0.12);
    for (const x of [0.09, 0.21]) p.arc(c.dark, 0.016, x, -0.39, 0.026, 0.2, Math.PI - 0.2);
    p.facet(c.rose, [0.13, -0.355], [0.17, -0.355], [0.15, -0.335]);
    for (const x of [-0.16, -0.08, 0]) p.line(c.red, 0.026, [x, -0.38], [x - 0.02, -0.28]);
    p.limb(c.orange, [[-0.24, -0.2], [-0.4, -0.12], [-0.36, 0.06]], [0.035, 0.03, 0.025]);
  },
  (p, c) => { // Drums for tonight
    for (const [x, y, r, color] of [[0, 0, 0.27, c.red], [0, -0.42, 0.19, c.blue]] as const) {
      p.form(color, (g) => { g.moveTo(-r, y - 0.38); g.quadraticCurveTo(-r * 0.4, y - 0.2, -r * 0.72, y); g.lineTo(r * 0.72, y); g.quadraticCurveTo(r * 0.4, y - 0.2, r, y - 0.38); g.closePath(); });
      for (let k = 0; k < 5; k++) p.line(c.yellow, 0.018, [-r * 0.8 + k * r * 0.4, y - 0.36], [-r * 0.6 + k * r * 0.3 + (k % 2 ? 0.05 : -0.03), y - 0.02]);
      p.ball(c.white, x, y - 0.38, r, 0.055);
    }
  },
  (p, c) => { // Bottles of red and yellow
    for (let k = 0; k < 5; k++) { const x = -0.26 + k * 0.13; const color = [c.red, c.yellow, c.green, c.orange, c.violet][k]; p.box(c.white, x - 0.02, -0.55, 0.04, 0.12, 0.01); p.form(color, (g) => { g.moveTo(x - 0.055, -0.06); g.lineTo(x - 0.055, -0.32); g.quadraticCurveTo(x - 0.05, -0.41, x - 0.022, -0.44); g.lineTo(x + 0.022, -0.44); g.quadraticCurveTo(x + 0.05, -0.41, x + 0.055, -0.32); g.lineTo(x + 0.055, -0.06); g.closePath(); }); }
    p.box(c.wood, -0.38, -0.12, 0.76, 0.12, 0.03);
    p.line(c.straw, 0.02, [-0.34, -0.06], [0.34, -0.06]);
  },
];

// ── The people. Feet at y = 0, the top of the head at 1.17. ─────────

interface Cloth {
  base: string;
  a: string;
  b: string;
  print: number;
  scarf: string;
  scarfMark: string;
  low: string;
  skin: string;
  hair: string;
  bead: string;
}

const CROWN = -1.18;

function walker(pen: Pen, cl: Cloth, side: boolean, man: boolean, step: number, up: boolean, mood: Mood, load: ((p: Pen) => void) | null, child = false) {
  const p = pen;
  const { look } = pen;
  const gait = 0.11 + step * 0.05;
  const shade = deep(look, cl.skin, 0.16);
  const foot = (x: number, y: number, way: number, color: string) => { p.limb(color, [[x * 0.72, -0.24], [x, -0.03]], [0.036, 0.026]); p.form(color, (g) => { g.ellipse(x + way * 0.034, y - 0.016, 0.06, 0.026, 0, 0, TAU); }); p.line(cl.bead, 0.02, [x + way * 0.03, y - 0.04], [x + way * 0.05, y - 0.01]); };
  const trousers = () => { for (const [x, color] of [[-gait * 1.1, deep(look, cl.low, 0.2)], [gait * 1.1, cl.low]] as const) p.limb(color, [[x * 0.4, -0.46], [x * 0.85, -0.24], [x, -0.07]], [0.075, 0.062, 0.05]); };
  const arm = (from: Dot, to: Dot, bend: number, color: string, sleeve: string) => {
    const joint = elbow(from, to, 0.21, 0.21, bend);
    p.limb(color, [from, joint, to], [0.036, 0.03, 0.022]);
    p.limb(sleeve, [from, between(from, joint, 0.62)], [0.052, 0.056]);
    p.ball(color, to[0], to[1], 0.032);
    const wrist = between(joint, to, 0.78);
    p.disc(cl.bead, wrist[0], wrist[1], 0.032, 0.02, Math.atan2(to[1] - joint[1], to[0] - joint[0]) + Math.PI / 2);
  };
  const shoulder = side ? 0.0 : 0.1;
  const high: Dot = [side ? 0.13 : 0.2, CROWN - 0.05];
  if (side) {
    foot(-gait, 0, 1, shade);
    foot(gait, 0, 1, cl.skin);
    arm([shoulder - 0.01, -0.82], child ? [-0.36, -0.74] : [0.2 + step * 0.08, -0.52], -1, shade, deep(look, cl.base, 0.2));
  } else {
    foot(-0.06, 0, -0.5, cl.skin);
    foot(0.075, -0.03 - step * 0.02, 0.5, cl.skin);
    arm([-shoulder, -0.82], child ? [-0.42, -0.78] : [-0.2 - step * 0.05, -0.46], 1, cl.skin, cl.base);
  }
  if (man) trousers();
  const hem = man ? -0.32 : -0.075;
  const robe = (g: Ctx) => {
    if (side) {
      const [back, front] = man ? [-0.16, 0.16] : [-gait - 0.055, gait + 0.055];
      g.moveTo(-0.055, -0.875);
      g.bezierCurveTo(-0.1, -0.8, -0.075, -0.66, -0.075, -0.6);
      g.bezierCurveTo(-0.15, -0.5, -0.15, -0.4, back, hem);
      g.quadraticCurveTo(0, hem + 0.045, front, hem - 0.01);
      g.bezierCurveTo(0.13, -0.36, 0.09, -0.5, 0.075, -0.6);
      g.bezierCurveTo(0.12, -0.7, 0.1, -0.82, 0.045, -0.875);
    } else {
      const w = man ? 0.18 : 0.155;
      const sway = step * 0.03;
      g.moveTo(-0.05, -0.885);
      g.quadraticCurveTo(-0.13, -0.87, -0.135, -0.79);
      g.quadraticCurveTo(-0.09, -0.7, man ? -0.12 : -0.082, -0.6);
      g.bezierCurveTo(-0.16, -0.5, -0.15, -0.36, -w + sway, hem);
      g.quadraticCurveTo(sway, hem + 0.05, w + sway, hem);
      g.bezierCurveTo(0.15, -0.36, 0.16, -0.5, man ? 0.12 : 0.082, -0.6);
      g.quadraticCurveTo(0.09, -0.7, 0.135, -0.79);
      g.quadraticCurveTo(0.13, -0.87, 0.05, -0.885);
    }
    g.closePath();
  };
  p.form(cl.base, robe);
  if (!p.flatColor) p.clip(robe, () => {
    PRINTS[cl.print](p, cl.a, cl.b);
    p.line(cl.a, 0.045, [-0.3, hem - 0.025], [0, hem + 0.012], [0.3, hem - 0.03]);
    if (!man) { p.line(cl.scarf, 0.07, [-0.2, -0.585], [0.2, -0.585]); p.line(cl.scarfMark, 0.016, [-0.2, -0.585], [0.2, -0.585]); }
    p.facet(withAlpha(look.ink, 0.13), [side ? -0.02 : 0.05, -0.9], [0.3, -0.9], [0.3, 0], [side ? 0.02 : 0.08, 0]);
  });
  if (load) p.at(0, CROWN + 0.005, 1, load);
  // A long neck, beads, and a cushion of cloth
  p.limb(cl.skin, [[0, -0.86], [side ? 0.014 : 0, -0.98]], [0.036, 0.032], p.rim * 0.7);
  for (const [k, w] of [0.05, 0.042].entries()) p.line(k ? cl.scarf : cl.bead, 0.02, [-w, -0.88 - k * 0.026], [w, -0.88 - k * 0.026]);
  p.at(side ? 0.018 : 0, -1.055, 0.092, (q) => drawHead(q, { skin: cl.skin, hair: cl.hair, style: 0, beard: man && !child && cl.print % 3 === 0 ? 1 : 0, specs: cl.print === 7 }, side ? 0.9 : 0.12, false, mood, (h) => {
    if (man && cl.print % 2) { h.form(cl.scarf, (g) => { g.moveTo(-0.98, -0.42); g.lineTo(-0.86, -1.12); g.lineTo(0.86, -1.12); g.lineTo(0.98, -0.42); g.quadraticCurveTo(0, -0.62, -0.98, -0.42); }); h.line(cl.scarfMark, 0.14, [-0.85, -0.8], [0.85, -0.8]); }
    else {
      h.blob(cl.scarf, [[-1.08, -0.24], [-1.16, -0.86], [-0.5, -1.24], [0.5, -1.24], [1.1, -0.86], [1.0, -0.36], [0, -0.56]]);
      h.curve(cl.scarfMark, 0.13, [[-1.0, -0.6], [0, -0.84], [1.02, -0.62]]);
      if (!man) h.blob(cl.scarf, side ? [[-0.9, -0.5], [-1.7, -0.9], [-1.86, -0.3], [-1.3, -0.05]] : [[0.86, -0.7], [1.5, -1.2], [1.8, -0.6], [1.2, -0.28]]);
    }
  }), 0, false, Math.max(0.1, p.rim / 0.092));
  p.ball(cl.a, 0, CROWN + 0.012, 0.1, 0.03);
  if (side) arm([shoulder - 0.005, -0.82], up ? high : child ? [0.36, -0.76] : [-0.18 - step * 0.09, -0.5], up ? -1 : 1, cl.skin, cl.base);
  else arm([shoulder, -0.82], up ? high : child ? [0.42, -0.78] : [0.2 + step * 0.05, -0.47], -1, cl.skin, cl.base);
}

/** An awning with something for everybody below */
function stall(pen: Pen, c: Colors, cloth: Cloth, kind: number, x: number, y: number) {
  pen.at(x, y, 1, (p) => {
    const [a, b] = [[c.red, c.white], [c.blue, c.yellow], [c.green, c.rose], [c.violet, c.orange]][kind % 4];
    p.flat(lerpColor(a, c.dark, 0.62), -0.8, -1.32, 1.6, 0.9);
    for (const s of [-0.82, 0.82]) p.line(c.wood, 0.05, [s, 0], [s, -1.3]);
    p.at(kind % 2 ? 0.3 : -0.3, 0.0, 0.94, (q) => walker(q, cloth, false, kind % 3 === 0, 0, false, 'laugh', null));
    // Goods hang from the beam
    for (let k = 0; k < 5; k++) { const gx = -0.62 + k * 0.31; p.line(c.straw, 0.012, [gx, -1.3], [gx, -1.06]); if (kind % 2) p.box([c.rose, c.sky, c.yellow][k % 3], gx - 0.07, -1.08, 0.14, 0.2, 0.02); else p.ball([c.orange, c.clay, c.leaf][k % 3], gx, -1.0, 0.07, 0.09); }
    p.box(c.wood, -0.86, -0.46, 1.72, 0.46, 0.02);
    for (let k = 0; k < 9; k++) p.facet(k % 2 ? a : b, [-0.84 + k * 0.187, -0.06], [-0.84 + (k + 1) * 0.187, -0.06], [-0.75 + k * 0.187, -0.38]);
    for (let heap = 0; heap < 4; heap++) { const hx = -0.63 + heap * 0.42; const color = [c.orange, c.leaf, c.red, c.yellow, c.violet][(heap + kind) % 5]; for (let row = 0; row < 3; row++) for (let k = 0; k < 3 - row; k++) p.ball(color, hx - 0.11 + row * 0.055 + k * 0.11, -0.52 - row * 0.09, 0.058, 0.054); }
    p.form(a, (g) => { g.moveTo(-0.78, -1.62); g.lineTo(0.78, -1.62); g.lineTo(0.98, -1.28); g.lineTo(-0.98, -1.28); g.closePath(); });
    for (let k = 0; k < 7; k++) {
      const [t0, t1] = [k / 7, (k + 1) / 7];
      const color = k % 2 ? b : a;
      if (k % 2) p.facet(color, [mix(-0.78, 0.78, t0), -1.62], [mix(-0.78, 0.78, t1), -1.62], [mix(-0.98, 0.98, t1), -1.28], [mix(-0.98, 0.98, t0), -1.28]);
      const [x0, x1] = [mix(-0.98, 0.98, t0), mix(-0.98, 0.98, t1)];
      p.form(color, (g) => { g.moveTo(x0, -1.285); g.lineTo(x1, -1.285); g.lineTo(x1, -1.2); g.quadraticCurveTo((x0 + x1) / 2, -1.08, x0, -1.2); g.closePath(); });
    }
  });
}

export const marketHeadCarriers: PatternGenerator = {
  name: 'market-head-carriers',
  displayName: 'Market Head Carriers',
  description:
    'Market day, and everything travels on heads: towers of bowls, pineapples, folded cloth, a table, a sewing machine and a rooster who enjoys the view. Straight backs, swinging arms, bold prints, and children who practise with one book.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const loads = getParam(options, paramDefs, 'loads');
    const market = getParam(options, paramDefs, 'market');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.245, 70) * getParam(options, paramDefs, 'peopleSize');
    const [slideX, slideY, firstLoad, firstPrint, wave] = rolls(forkRand(rand), 5);
    const walkerAt = forkPlaces(rand);
    const stallAt = forkPlaces(rand);
    const childAt = forkPlaces(rand);

    const c: Colors = {
      red: near(look, 6, 0.48),
      orange: near(look, 26, 0.62),
      yellow: near(look, 46, 0.8),
      green: near(look, 150, 0.36),
      leaf: near(look, 110, 0.56),
      blue: near(look, 214, 0.32),
      sky: near(look, 205, 0.66),
      violet: near(look, 290, 0.34),
      rose: near(look, 350, 0.7),
      white: pale,
      dark: lerpColor(ink, pale, 0.04),
      wood: single ? toned(look, look.brights[0], 0.34) : lerpColor(near(look, 24, 0.42), ink, 0.16),
      straw: near(look, 44, 0.84),
      clay: single ? toned(look, look.brights[0], 0.5) : lerpColor(near(look, 14, 0.52), near(look, 40, 0.5), 0.3),
    };
    const grounds = single
      ? (night ? [0.16, 0.24, 0.1] : [0.84, 0.92, 0.76]).map((level) => lerpColor(ink, pale, level))
      : night ? [near(look, 214, 0.22), near(look, 285, 0.24), near(look, 165, 0.24)] : [lerpColor(near(look, 46, 0.86), pale, 0.42), lerpColor(near(look, 24, 0.74), pale, 0.42), lerpColor(near(look, 46, 0.8), pale, 0.18)];
    const paints = single ? [0.06, 0.96, 0.34, 0.7, 0.18].map((level) => lerpColor(ink, pale, level)) : [c.red, c.blue, c.yellow, c.green, c.violet, c.white, c.rose, c.orange, c.sky, c.dark];
    const skins = single ? look.skins.slice(1, 3) : [look.skins[2], look.skins[4], lerpColor(look.skins[4], ink, 0.3), lerpColor(look.skins[2], ink, 0.14)];
    /** The clothes of the n-th person, so that neighbours differ */
    const dress = (serial: number, ground: string): Cloth => {
      const n = wrap(serial, 280);
      const base = distinct(ground, [0, 1, 2, 3, 4].map((i) => paints[(n * 3 + i) % paints.length]), 100);
      const a = distinct(base, [1, 2, 3, 4, 5].map((i) => paints[(n * 3 + i * 3 + 1) % paints.length]), 130);
      const b = distinct(base, [2, 1, 4, 3, 5].map((i) => paints[(n * 7 + i) % paints.length]).filter((color) => color !== a), 110);
      const scarf = distinct(ground, [a, b, base], 90);
      return { base, a, b, print: (n + Math.floor(firstPrint * 14)) % PRINTS.length, scarf, scarfMark: distinct(scarf, [b, base, a, pale], 90), low: distinct(base, [b, a, c.dark, c.white], 90), skin: skins[n % skins.length], hair: lerpColor(ink, skins[0], 0.12), bead: distinct(skins[n % skins.length], [c.yellow, c.white, c.dark], 80) };
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const pen = new Pen(ctx, look, unit, 0.02);
    const grow = 0.66 + loads * 0.42;

    const ROW = 2.52;
    const slots = (step: number, margin: number, shift: number, draw: (x: number, k: number) => void) => {
      for (let k = Math.floor((-halfX - margin) / step - shift) - 1; (k + shift) * step < halfX + margin; k++) if ((k + shift) * step > -halfX - margin) draw((k + shift) * step, k);
    };
    for (let row = Math.floor(-halfY / ROW) - 2; ; row++) {
      const foot = (row + slideY * 0.45 + 0.42) * ROW;
      if (foot - 2.5 > halfY) break;
      if (foot + ROW < -halfY - 0.3) continue;
      const ground = grounds[wrap(row, 3)];
      const shade = single ? lerpColor(ground, ink, night ? 0.5 : 0.2) : lerpColor(ground, night ? ink : near(look, 285, 0.4), night ? 0.36 : 0.24);
      const edge = (x: number) => foot - 0.78 + Math.sin(x * 0.7 + wave * 8 + row * 2) * 0.07;
      pen.form(ground, (g) => { const reach = Math.ceil(halfX * 2) + 2; for (let i = -reach; i <= reach; i++) g.lineTo(i / 2, edge(i / 2)); g.lineTo(halfX + 1, foot + ROW); g.lineTo(-halfX - 1, foot + ROW); g.closePath(); }, 0.024);
      const shift = slideX + (wrap(row, 2) ? 0.5 : 0);
      slots(3.5, 1.1, shift + 0.3, (x, k) => {
        const own = rolls(stallAt(row, k), 3);
        if (own[0] < market * 1.15) stall(pen, c, dress(k * 11 + row * 5 + 140, ground), wrap(k + row * 3, 12), x + (own[1] - 0.5) * 0.3, foot - 0.5);
      });
      // Pebbles and dust
      slots(0.42, 0.3, shift, (x, k) => {
        const own = rolls(stallAt(row + 500, k), 4);
        pen.disc(shade, x + own[0] * 0.3, foot + 0.1 + own[1] * 1.1, 0.02 + own[2] * 0.03, 0.012 + own[2] * 0.012);
        if (own[3] < market * 0.4) for (let i = 0; i < 3; i++) pen.disc(withAlpha(pale, night ? 0.14 : 0.5), x + i * 0.1, foot + 0.05 - (i % 2) * 0.05, 0.1 - i * 0.02, 0.05);
      });
      const people: { x: number; y: number; draw: (p: Pen) => void }[] = [];
      slots(0.86, 1.9, shift, (x, k) => {
        const own = rolls(walkerAt(row, k), 6);
        const serial = k + row * 4;
        const load = LOADS[wrap(serial * 5 + Math.floor(firstLoad * LOADS.length), LOADS.length)];
        const cloth = dress(serial + 60, ground);
        const [side, man, mirror] = [wrap(serial, 3) !== 1, wrap(serial * 3 + row, 5) < 2, own[0] < 0.45];
        const small = wrap(serial, 6) === 4;
        people.push({
          x: x + (own[1] - 0.5) * 0.12,
          y: foot + 0.02 + (wrap(k, 2) ? 0.2 : 0) + (own[2] - 0.5) * 0.06,
          draw: (p) => p.at(0, 0, 1, (q) => walker(q, cloth, side, man, own[3], own[4] < 0.3, pick(['smile', 'closed', 'calm', 'smile', 'open'] as const, own[5]), (l) => l.at(0, 0, (small ? 0.72 : 0.88) * grow, (t) => load(t, c), 0, mirror)), 0, mirror),
        });
      });
      slots(1.72, 1, shift + 0.25, (x, k) => {
        const own = rolls(childAt(row, k), 4);
        if (own[0] > 0.12 + market * 0.75) return;
        const cloth = dress(k * 5 + row * 3 + 33, ground);
        people.push({ x: x + 0.43 * 0.5, y: foot + 0.44 + own[1] * 0.06, draw: (p) => p.at(0, 0, 0.62, (q) => walker(q, cloth, own[2] < 0.5, own[3] < 0.5, own[1], false, 'open', (l) => { // One book, for now
          l.at(0, 0, 1.25, (t) => { t.box(c.white, -0.17, -0.07, 0.34, 0.06, 0.01); t.box(cloth.a, -0.19, -0.095, 0.38, 0.03, 0.01); t.box(cloth.a, -0.19, -0.02, 0.38, 0.03, 0.01); }, (own[3] - 0.5) * 0.16);
        }, true), 0, own[3] < 0.5) });
      });
      people.sort((a, b) => a.y - b.y || a.x - b.x);
      // The sun is low, the shadows are longer than the people
      const flat = new Pen(ctx, look, unit, 0, shade);
      for (const { x, y, draw } of people) {
        ctx.save();
        ctx.transform(1, 0, -0.62, -0.2, x, y);
        draw(flat);
        ctx.restore();
      }
      for (const { x, y, draw } of people) if (Math.abs(x) < halfX + 0.75) pen.at(x, y, 1, draw);
    }
    ctx.restore();
  },
};
