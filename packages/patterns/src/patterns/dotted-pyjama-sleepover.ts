import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'figureSize', label: 'Figure Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dots', label: 'Dots (fine to bold)', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'mischief', label: 'Mischief', min: 0.1, max: 1, step: 0.05, defaultValue: 0.7 },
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

/** Clothes that stand out from the skin and from what lies behind */
function wearOf(look: Look, rand: Rand, behind: string, colors: readonly string[] = look.brights): Wear {
  const own = rolls(rand, 16);
  const { pale, ink } = look;
  const clear = (color: string) => contrastRatio(color, behind) >= 1.3;
  const shown = colors.filter(clear);
  const pool = shown.length > 0 ? shown : [clear(pale) ? pale : ink];
  const skin = distinct(behind, [pick(look.skins, own[0]), ...look.skins], 40);
  const top = distinct(skin, [pick(pool, own[1]), pick(pool, own[2]), ...pool, pale, ink], 92);
  const low = distinct(top, [pick(pool, own[3]), clear(ink) ? lerpColor(ink, pale, 0.12) : pale, pick(pool, own[4]), pale, ink], 85);
  const cut = pick(['trousers', 'trousers', 'skirt', 'dress', 'coat', 'trousers'] as const, own[8]);
  const child = own[11] < 0.22;
  return {
    skin,
    hair: distinct(skin, [pick(look.hairs, own[5]), ...look.hairs, ink], 55),
    top,
    low,
    trim: distinct(top, [pick(pool, own[6]), pale, ink], 85),
    shoe: distinct(low, [clear(ink) ? ink : pale, pick(pool, own[7]), pale], 60),
    style: Math.floor(own[9] * 8),
    beard: cut === 'trousers' && !child && own[12] < 0.4 ? 1 + Math.floor(own[13] * 2) : 0,
    cut,
    cloth: Math.floor(own[10] * 5),
    wide: 0.95 + own[14] * 0.4,
    child,
    specs: own[15] < 0.16,
  };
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

// ── Everything is dotted ─────────

interface Cloth {
  base: string;
  dot: string;
  /** Every other dot has this colour */
  other: string;
  /** Distance of the dots, and their radius as a share of it */
  space: number;
  size: number;
  ring: boolean;
}
type Area = readonly [number, number, number, number];

/** A form in dotted cloth. The dots stay in their grid, wherever the edge is. */
function dotted(pen: Pen, cloth: Cloth, trace: (ctx: Ctx) => void, [x0, y0, x1, y1]: Area, turn = 0.3, edge = 0) {
  const { ctx } = pen;
  pen.form(cloth.base, trace, edge);
  const space = Math.max(cloth.space, 4.2 / pen.pixel);
  const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
  const reach = Math.hypot(x1 - x0, y1 - y0) / 2 + space;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const [halfW, halfH] = [(x1 - x0) / 2 + space, (y1 - y0) / 2 + space];
  pen.clip(trace, () => {
    for (const pass of cloth.ring ? [0, 1, 2] : [0, 1]) {
      const r = space * cloth.size * (pass === 2 ? 0.45 : 1);
      ctx.beginPath();
      const rows = Math.ceil(reach / (space * 0.86));
      const cols = Math.ceil(reach / space) + 1;
      for (let j = -rows; j <= rows; j++) for (let i = -cols; i <= cols; i++) {
        if (pass < 2 && wrap(i + j * 2, 3) === 0 !== (pass === 1)) continue;
        const [u, v] = [(i + (wrap(j, 2) ? 0.5 : 0)) * space, j * space * 0.86];
        const [dx, dy] = [u * cos - v * sin, u * sin + v * cos];
        if (Math.abs(dx) > halfW || Math.abs(dy) > halfH) continue;
        ctx.moveTo(cx + dx + r, cy + dy);
        ctx.arc(cx + dx, cy + dy, r, 0, TAU);
      }
      ctx.fillStyle = pass === 2 ? cloth.base : pass ? cloth.other : cloth.dot;
      ctx.fill();
    }
  });
}
const areaOf = (points: readonly Dot[], more = 0.05): Area => {
  const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])];
  return [Math.min(...xs) - more, Math.min(...ys) - more, Math.max(...xs) + more, Math.max(...ys) + more];
};
const dottedBlob = (pen: Pen, cloth: Cloth, points: readonly Dot[], turn?: number, edge?: number) => dotted(pen, cloth, (c) => traceSmooth(c, points), areaOf(points), turn, edge);

function traceLimb(ctx: Ctx, points: readonly Dot[], widths: readonly number[], more = 0) {
  const spots = sampleLimb(points, widths, 7);
  const last = spots.length - 1;
  const heading = spots.map((_, i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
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
}
/** A sleeve or a trouser leg. A thin darker line parts it from the same cloth behind it. */
function dottedLimb(pen: Pen, cloth: Cloth, points: readonly Dot[], widths: readonly number[]) {
  const { ctx, look } = pen;
  ctx.fillStyle = deep(look, cloth.base, 0.5);
  ctx.beginPath();
  traceLimb(ctx, points, widths, Math.max(0.009, 0.8 / pen.pixel));
  ctx.fill();
  const [a, b] = [points[0], points[points.length - 1]];
  dotted(pen, cloth, (c) => traceLimb(c, points, widths), areaOf(points, 0.09), Math.atan2(b[1] - a[1], b[0] - a[0]) + 0.5);
}

// ── Children in pyjamas, about one unit tall, feet at y = 0 ─────────

interface Kid {
  wear: Wear;
  cloth: Cloth;
}
interface KidPose {
  hip: Dot;
  neck: Dot;
  /** The one on the left first */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** Where elbows and knees are, when they should not be worked out */
  elbows?: readonly [Dot | null, Dot | null];
  knees?: readonly [Dot | null, Dot | null];
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  face?: number;
  nod?: number;
  mood?: Mood;
  back?: boolean;
  /** The legs lie in front of the body */
  sits?: boolean;
}
interface KidExtras {
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  /** Between the body and the arms */
  lap?: (pen: Pen) => void;
  hat?: (pen: Pen) => void;
}

function drawKid(pen: Pen, { wear, cloth }: Kid, pose: KidPose, extra: KidExtras = {}) {
  const { look } = pen;
  const { hip, neck, hands, feet, face = 0, nod = 0, mood = 'smile', back = false, sits = false, arms = [1, -1], legs = [1, -1] } = pose;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  const on = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const lean = Math.atan2(-ux, uy);
  const foot = ([x, y]: Dot, from: Dot) => {
    const turn = Math.atan2(y - from[1], x - from[0]);
    pen.at(x, y, 1, (p) => {
      p.limb(wear.skin, [[-0.01, 0], [0.035, 0.0], [0.05, 0.035]], [0.034, 0.04, 0.026], 0);
    }, turn, false);
  };
  const leg = (i: 0 | 1) => {
    const start = on(1, (i ? 1 : -1) * 0.055);
    const end = feet[i];
    const knee = pose.knees?.[i] ?? elbow(start, end, 0.185, 0.185, legs[i]);
    foot(end, knee);
    dottedLimb(pen, cloth, [start, knee, between(knee, end, 0.9)], [0.078, 0.066, 0.056]);
  };
  const arm = (i: 0 | 1) => {
    const start = on(0.13, (i ? 1 : -1) * 0.085);
    const joint = pose.elbows?.[i] ?? elbow(start, hands[i], 0.155, 0.15, arms[i]);
    const reach = pose.elbows?.[i] ? 1 : Math.min(1, 0.305 / Math.max(0.01, Math.hypot(hands[i][0] - start[0], hands[i][1] - start[1])));
    const end = between(start, hands[i], reach);
    dottedLimb(pen, cloth, [start, joint, between(joint, end, 0.8)], [0.054, 0.05, 0.045]);
    const held = extra.held?.[i];
    if (held) pen.at(end[0], end[1], 1, held);
    pen.disc(wear.skin, end[0], end[1], 0.042);
  };
  if (back) for (const i of [0, 1] as const) arm(i);
  if (!sits) {
    leg(0);
    leg(1);
  }
  const body = [on(-0.02, 0), on(0.05, 0.075), on(0.3, 0.115), on(0.75, 0.13), on(1.06, 0.115), on(1.14, 0), on(1.06, -0.115), on(0.75, -0.13), on(0.3, -0.115), on(0.05, -0.075)];
  dottedBlob(pen, cloth, body, lean + 0.3);
  if (!back) {
    const trim = distinct(cloth.base, [cloth.dot, look.pale, look.ink], 90);
    for (const side of [-1, 1]) pen.facet(trim, on(-0.02, 0), on(0.02, side * 0.075), on(0.2, side * 0.05), on(0.16, side * 0.005));
    for (const k of [0.38, 0.62, 0.86]) pen.disc(trim, ...on(k, 0), 0.015);
  }
  if (sits) {
    leg(0);
    leg(1);
  }
  pen.limb(wear.skin, [on(0.04, 0), on(-0.12, 0)], [0.036, 0.036], 0);
  extra.lap?.(pen);
  const tilt = lean * 0.7 + nod;
  pen.at(neck[0] + Math.sin(tilt) * 0.165, neck[1] - Math.cos(tilt) * 0.165, 0.152, (head) => drawHead(head, wear, face, back, mood, extra.hat), tilt, false, 0);
  if (!back) for (const i of face > 0 ? [0, 1] as const : [1, 0] as const) arm(i);
}

const STANCE = {
  stand: { hip: [0, -0.38], neck: [0, -0.68], hands: [[-0.2, -0.44], [0.2, -0.44]], feet: [[-0.07, -0.04], [0.07, -0.04]], legs: [1, -1] },
  cross: { hip: [0, -0.1], neck: [0, -0.42], hands: [[-0.17, -0.17], [0.17, -0.17]], feet: [[0.03, -0.02], [-0.03, -0.02]], knees: [[-0.25, -0.13], [0.25, -0.13]], sits: true },
  hug: { hip: [0, -0.1], neck: [0, -0.42], hands: [[-0.1, -0.19], [0.1, -0.19]], elbows: [[-0.19, -0.24], [0.19, -0.24]], feet: [[-0.08, -0.03], [0.08, -0.03]], knees: [[-0.12, -0.23], [0.12, -0.23]], sits: true },
  swing: { hip: [-0.03, -0.38], neck: [0.05, -0.67], hands: [[0.24, -0.94], [0.34, -0.86]], feet: [[-0.19, -0.03], [0.14, -0.03]], face: 0.6, mood: 'laugh', nod: 0.05 },
  duck: { hip: [0.06, -0.26], neck: [-0.06, -0.52], hands: [[-0.25, -0.7], [-0.02, -0.86]], feet: [[-0.1, -0.03], [0.22, -0.03]], face: -0.5, mood: 'laugh', legs: [1, -1] },
  leap: { hip: [0, -0.62], neck: [0.02, -0.92], hands: [[-0.3, -1.08], [0.32, -1.1]], feet: [[-0.26, -0.52], [0.25, -0.46]], face: 0, mood: 'laugh', knees: [[-0.2, -0.68], [0.18, -0.6]] },
  topple: { hip: [0, -0.24], neck: [-0.26, -0.13], hands: [[-0.5, -0.36], [-0.22, -0.42]], feet: [[0.22, -0.52], [0.3, -0.34]], face: 0.3, mood: 'open', knees: [[0.16, -0.33], [0.2, -0.2]] },
  handstand: { hip: [0, -0.64], neck: [0, -0.35], hands: [[0.2, -0.03], [-0.2, -0.03]], feet: [[0.2, -0.98], [-0.1, -1.01]], elbows: [[0.2, -0.17], [-0.2, -0.17]], mood: 'laugh', legs: [1, -1] },
  crawl: { hip: [-0.16, -0.24], neck: [0.17, -0.27], hands: [[0.14, -0.03], [0.28, -0.03]], feet: [[-0.42, -0.04], [-0.36, -0.03]], knees: [[-0.22, -0.05], [-0.14, -0.05]], face: 0.7, nod: -0.75, mood: 'laugh' },
  tiptoe: { hip: [0, -0.41], neck: [-0.02, -0.71], hands: [[-0.16, -0.9], [0.13, -0.9]], feet: [[-0.09, -0.06], [0.1, -0.04]], face: 0.4, mood: 'open' },
  tell: { hip: [0, -0.1], neck: [0, -0.43], hands: [[-0.32, -0.6], [0.1, -0.24]], feet: [[0.03, -0.02], [-0.03, -0.02]], knees: [[-0.25, -0.13], [0.25, -0.13]], sits: true, mood: 'open' },
  toss: { hip: [0, -0.1], neck: [0.02, -0.42], hands: [[-0.17, -0.2], [0.26, -0.62]], feet: [[-0.3, -0.03], [-0.14, -0.03]], knees: [[-0.16, -0.15], [0.05, -0.16]], face: 0.5, nod: -0.24, mood: 'open', sits: true },
} satisfies Record<string, KidPose>;

// ── Things for the night ─────────

const CUSHION: readonly Dot[] = [[-0.21, -0.15], [0, -0.125], [0.21, -0.15], [0.185, 0], [0.21, 0.15], [0, 0.125], [-0.21, 0.15], [-0.185, 0]];
function cushion(pen: Pen, cloth: Cloth, x: number, y: number, size: number, turn: number) {
  pen.at(x, y, size, (p) => {
    dottedBlob(p, cloth, CUSHION, 0.2);
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) p.disc(cloth.dot, a * 0.21, b * 0.15, 0.024);
  }, turn);
}

/** The cat has the pattern as well */
function drawCat(pen: Pen, cloth: Cloth, runs: boolean) {
  const { look } = pen;
  const face = distinct(cloth.base, [look.ink, look.pale], 90);
  if (runs) {
    pen.limb(cloth.base, [[-0.24, -0.24], [-0.42, -0.36], [-0.5, -0.56]], [0.034, 0.034, 0.02], 0);
    for (const [a, b] of [[[-0.2, -0.17], [-0.42, -0.06]], [[-0.14, -0.15], [-0.32, -0.02]], [[0.16, -0.15], [0.38, -0.1]], [[0.12, -0.14], [0.3, -0.02]]] as const) pen.limb(cloth.base, [a, b], [0.04, 0.026], 0);
    dottedBlob(pen, cloth, [[-0.28, -0.22], [-0.12, -0.33], [0.12, -0.3], [0.26, -0.24], [0.2, -0.13], [-0.1, -0.12], [-0.26, -0.13]]);
  } else {
    pen.limb(cloth.base, [[0.1, -0.05], [0.28, -0.03], [0.34, -0.14]], [0.034, 0.034, 0.022], 0);
    dottedBlob(pen, cloth, [[-0.05, -0.34], [0.1, -0.3], [0.17, -0.08], [0.12, 0], [-0.12, 0], [-0.15, -0.14], [-0.12, -0.3]]);
  }
  const [x, y] = runs ? [0.32, -0.36] : [-0.03, -0.42];
  for (const side of [-1, 1]) pen.facet(cloth.base, [x + side * 0.02, y - 0.06], [x + side * 0.105, y - 0.18], [x + side * 0.115, y - 0.01]);
  dotted(pen, cloth, (c) => c.ellipse(x, y, 0.125, 0.105, 0, 0, TAU), [x - 0.14, y - 0.12, x + 0.14, y + 0.12]);
  pen.disc(cloth.base, x, y + 0.02, 0.085, 0.07);
  for (const side of [-1, 1]) pen.disc(face, x + side * 0.042, y, 0.013, runs ? 0.024 : 0.017);
  pen.disc(near(look, 5, 0.52), x, y + 0.034, 0.015, 0.011);
  for (const side of [-1, 1]) for (const k of [-0.014, 0.014]) pen.line(face, 0.005, [x + side * 0.05, y + 0.04 + k], [x + side * 0.15, y + 0.03 + k * 2.4]);
}

function popcorn(pen: Pen, x: number, y: number, r: number, k: number) {
  const { look } = pen;
  const warm = lerpColor(look.pale, near(look, 46, 0.8), 0.3);
  pen.disc(lerpColor(warm, look.ink, 0.22), x + r * 0.12, y + r * 0.2, r * 1.1);
  for (let i = 0; i < 4; i++) pen.disc(i % 2 ? look.pale : warm, ...polar(r * 0.55, k + (i / 4) * TAU, x, y), r * 0.66);
  pen.disc(near(look, 40, 0.6), x, y, r * 0.2);
}
function popcornTub(pen: Pen, cloth: Cloth, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    for (let i = 0; i < 9; i++) popcorn(p, -0.13 + (i % 5) * 0.065, -0.3 - Math.floor(i / 5) * 0.06 - (i % 2) * 0.03, 0.045, i);
    const tub: Dot[] = [[-0.17, -0.28], [0.17, -0.28], [0.12, 0], [-0.12, 0]];
    dotted(p, cloth, (c) => {
      for (const point of tub) c.lineTo(...point);
      c.closePath();
    }, areaOf(tub, 0.01), 0);
    p.box(cloth.dot, -0.185, -0.3, 0.37, 0.04, 0.02, 0);
  });
}

/** The light falls on the face from below, so it is drawn behind the head */
function torch(pen: Pen, turn: number, part: 'light' | 'torch') {
  const { look } = pen;
  const glow = near(look, 48, 0.9);
  pen.at(0, 0, 1, (p) => {
    if (part === 'light') for (const [w, a] of [[0.4, 0.24], [0.28, 0.34], [0.16, 0.5]]) p.facet(withAlpha(glow, a), [-0.03, -0.08], [0.03, -0.08], [w, -0.6], [0, -0.68], [-w, -0.6]);
    else {
      p.box(distinct(look.ink, [near(look, 4, 0.45), look.pale], 60), -0.03, -0.06, 0.06, 0.15, 0.015, 0);
      p.facet(look.pale, [-0.03, -0.05], [0.03, -0.05], [0.055, -0.1], [-0.055, -0.1]);
    }
  }, turn);
}

/** Asleep on the side, under a blanket: the head on the left, bare feet on the right */
function sleeper(pen: Pen, { wear, cloth }: Kid, pillow: Cloth, blanket: Cloth, long = 0.95) {
  cushion(pen, pillow, -0.02, -0.1, 1.15, 0.03);
  pen.limb(wear.skin, [[long - 0.05, -0.08], [long + 0.08, -0.12]], [0.036, 0.036], 0);
  pen.limb(wear.skin, [[long - 0.05, -0.05], [long + 0.1, -0.05]], [0.036, 0.036], 0);
  for (const [y, x] of [[-0.12, 0.09], [-0.05, 0.11]]) pen.limb(wear.skin, [[long + x, y], [long + x + 0.012, y - 0.06]], [0.036, 0.026], 0);
  pen.at(0.02, -0.22, 0.15, (head) => drawHead(head, wear, 0.1, false, 'closed'), -1.28, false, 0);
  dottedLimb(pen, cloth, [[0.2, -0.12], [0.26, -0.3], [0.1, -0.34]], [0.05, 0.05, 0.045]);
  pen.ball(wear.skin, 0.08, -0.35, 0.04, 0.04, 0, 0);
  const hill: Dot[] = [[0.2, -0.02], [0.2, -0.24], [0.4, -0.31], [0.62, -0.26], [long - 0.1, -0.2], [long + 0.02, -0.08], [long, 0.02], [0.6, 0.04]];
  dottedBlob(pen, blanket, hill, 0.1);
  pen.curve(distinct(blanket.base, [blanket.dot, pen.look.pale], 60), 0.035, [[0.2, 0], [0.18, -0.14], [0.22, -0.25]]);
}

// ── Beds that float through the night. The mattress is at y = 0, a bed is about three units wide. ─────────

interface Party {
  pen: Pen;
  look: Look;
  kid: (k: number) => Kid;
  cloth: (k: number) => Cloth;
  /** The blanket of this bed */
  blanket: Cloth;
  fur: Cloth;
}
const put = (party: Party, x: number, y: number, k: number, pose: KidPose, extra: KidExtras = {}, mirror = false, size = 1, turn = 0) => party.pen.at(x, y, size, (p) => drawKid(p, party.kid(k), pose, extra), turn, mirror);
const pillowIn = (party: Party, k: number, turn: number, size = 1.25) => (pen: Pen) => cushion(pen, party.cloth(k), 0.12, -0.1, size, turn);

const WILD: readonly ((party: Party) => void)[] = [
  // The pillow fight
  (party) => {
    const { pen, cloth, look } = party;
    put(party, -0.98, 0, 0, STANCE.swing, { held: [null, pillowIn(party, 7, 0.7)] });
    put(party, -0.1, 0.02, 1, STANCE.duck, { held: [null, pillowIn(party, 8, -0.5)] });
    cushion(pen, cloth(9), -0.3, -1.12, 1.3, 0.5);
    for (let i = 0; i < 9; i++) pen.disc(look.pale, ...polar(0.32 + (i % 3) * 0.08, i * 0.7, -0.3, -1.1), 0.018 + (i % 2) * 0.012);
    put(party, 0.52, 0.0, 2, STANCE.topple, {}, false, 1);
    put(party, 1.12, 0, 3, STANCE.leap, {}, true);
    pen.at(-1.44, 0, 0.95, (p) => drawCat(p, party.fur, true), 0, true);
  },
  // Handstands, a leap, and one who sleeps in the middle of it all
  (party) => {
    const { pen, cloth, blanket } = party;
    put(party, -1.12, 0, 0, STANCE.handstand);
    pen.at(-0.52, 0.02, 1, (p) => sleeper(p, party.kid(1), cloth(7), { ...cloth(8), base: cloth(8).base === blanket.base ? cloth(9).base : cloth(8).base }));
    put(party, 0.02, -0.28, 2, STANCE.leap, {}, false, 0.94);
    put(party, 1.0, 0, 3, STANCE.swing, { held: [null, pillowIn(party, 9, 0.4)] }, true);
    put(party, 1.42, 0.02, 4, STANCE.hug, {}, true, 0.86);
  },
  // An animal of blanket walks through the room: two go under it, one leads
  (party) => {
    const { pen, look, cloth, kid } = party;
    const hide = cloth(7);
    for (const [x, k] of [[-0.98, 0], [-0.72, 0], [-0.1, 1], [0.12, 1]]) {
      dottedLimb(pen, kid(k).cloth, [[x, -0.3], [x + 0.02, -0.08]], [0.075, 0.06]);
      pen.limb(kid(k).wear.skin, [[x + 0.02, -0.04], [x + 0.08, -0.03]], [0.038, 0.034], 0);
    }
    dottedBlob(pen, hide, [[-1.22, -0.36], [-1.12, -0.74], [-0.86, -0.86], [-0.5, -0.68], [-0.14, -0.86], [0.16, -0.96], [0.44, -0.9], [0.56, -0.7], [0.46, -0.56], [0.3, -0.5], [0.26, -0.26], [-0.02, -0.2], [-0.4, -0.26], [-0.8, -0.18], [-1.1, -0.24]], 0.1);
    pen.limb(hide.base, [[0.5, -0.74], [0.7, -0.62], [0.72, -0.36], [0.84, -0.3]], [0.085, 0.07, 0.055, 0.045], 0);
    dottedBlob(pen, { ...hide, space: hide.space * 0.7 }, [[0.08, -0.88], [0.24, -0.9], [0.3, -0.6], [0.18, -0.42], [0.04, -0.56]], 0.6, 0.012);
    const eye = distinct(hide.base, [look.ink, look.pale], 90);
    pen.disc(eye, 0.42, -0.76, 0.024, 0.032);
    pen.limb(hide.base, [[-1.18, -0.5], [-1.36, -0.42], [-1.4, -0.24]], [0.03, 0.024, 0.034], 0);
    put(party, 1.16, 0, 2, STANCE.tiptoe, { held: [pillowIn(party, 8, 0.1), null] }, true);
    put(party, -0.44, -0.72, 3, STANCE.cross, {}, false, 0.8);
  },
];
const CALM: readonly ((party: Party) => void)[] = [
  // The ghost story
  (party) => {
    const { pen, cloth, look } = party;
    pen.disc(withAlpha(near(look, 48, 0.9), 0.14), -0.02, -0.5, 0.72);
    pen.disc(withAlpha(near(look, 48, 0.9), 0.16), -0.02, -0.55, 0.48);
    put(party, -0.02, 0, 0, STANCE.tell, { held: [null, (p) => torch(p, -0.2, 'torch')], lap: (p) => p.at(0.1, -0.24, 1, (light) => torch(light, -0.2, 'light')) });
    put(party, -0.72, 0.01, 1, { ...STANCE.hug, face: 0.55, mood: 'open' });
    // Only the eyes look out
    const cave = cloth(8);
    pen.at(0.72, 0.01, 1, (p) => {
      p.at(-0.03, -0.32, 0.15, (head) => drawHead(head, party.kid(2).wear, -0.5, false, 'open'), 0, false, 0);
      dotted(p, cave, (c) => {
        c.moveTo(-0.4, 0);
        c.bezierCurveTo(-0.42, -0.5, -0.2, -0.7, 0.04, -0.68);
        c.bezierCurveTo(0.36, -0.66, 0.44, -0.3, 0.46, 0);
        c.closePath();
        c.ellipse(-0.06, -0.33, 0.13, 0.135, 0, TAU, 0, true);
      }, [-0.45, -0.7, 0.5, 0.02], 0.1);
    });
    put(party, 1.3, 0.01, 3, { ...STANCE.hug, face: -0.6, mood: 'smile' });
    put(party, -1.3, 0.01, 4, { ...STANCE.cross, face: 0.6, mood: 'calm' });
  },
  // Popcorn: one throws, one catches, one has fallen asleep on the tub
  (party) => {
    const { pen, cloth } = party;
    put(party, -1.12, 0, 0, STANCE.toss);
    for (let i = 0; i < 7; i++) popcorn(pen, -0.82 + i * 0.13, -0.78 - Math.sin((i / 6) * Math.PI) * 0.34, 0.044, i * 1.3);
    popcornTub(pen, cloth(7), -0.42, 0.01, 1.25);
    put(party, 0.1, 0, 1, { ...STANCE.toss, hands: [[-0.17, -0.2], [0.2, -0.2]] }, {}, true);
    pen.at(0.78, 0, 1, (p) => {
      drawKid(p, party.kid(2), { ...STANCE.cross, neck: [0.1, -0.38], nod: 0.9, mood: 'closed', hands: [[0.1, -0.12], [0.3, -0.2]] });
      popcornTub(p, cloth(9), 0.36, 0.02, 0.85);
    });
    pen.at(1.44, 0, 1, (p) => drawCat(p, party.fur, false));
  },
  // One blanket for four, and the feet have their own opinion
  (party) => {
    const { pen, cloth, kid, look } = party;
    const cover = cloth(8);
    cushion(pen, cloth(7), -1.0, -0.42, 1.7, 0.02);
    cushion(pen, cloth(9), -0.28, -0.42, 1.7, -0.03);
    cushion(pen, cloth(10), 0.42, -0.42, 1.7, 0.02);
    const moods: readonly Mood[] = ['closed', 'laugh', 'closed', 'calm'];
    for (let i = 0; i < 4; i++) {
      const x = -1.06 + i * 0.5;
      pen.at(x, -0.44 + (i % 2) * 0.03, 0.155, (head) => drawHead(head, kid(i).wear, i === 1 ? 0.5 : i === 3 ? -0.5 : 0, false, moods[i]), [0.14, 0.2, -0.16, -0.2][i], false, 0);
    }
    for (let i = 0; i < 6; i++) {
      const [x, y] = [-0.98 + i * 0.27, 0.045 - (i % 3) * 0.012];
      for (let toe = 0; toe < 4; toe++) pen.disc(kid(Math.floor(i / 2)).wear.skin, x - 0.045 + toe * 0.03, y + 0.052, 0.019);
      pen.disc(kid(Math.floor(i / 2)).wear.skin, x, y + 0.01, 0.062, 0.055);
    }
    dottedBlob(pen, cover, [[-1.32, -0.22], [-1.06, -0.3], [-0.8, -0.25], [-0.56, -0.29], [-0.3, -0.24], [-0.06, -0.29], [0.2, -0.24], [0.44, -0.28], [0.66, -0.2], [0.68, -0.02], [0.4, 0.015], [0, -0.005], [-0.5, 0.02], [-1.0, 0], [-1.34, 0.0]], 0.05);
    pen.curve(distinct(cover.base, [cover.dot, look.pale], 60), 0.045, [[-1.32, -0.21], [-1.06, -0.29], [-0.8, -0.24], [-0.56, -0.28], [-0.3, -0.23], [-0.06, -0.28], [0.2, -0.23], [0.44, -0.27], [0.66, -0.19]]);
    for (const i of [0, 1, 2, 3]) for (const side of [-0.09, 0.09]) pen.disc(kid(i).wear.skin, -1.06 + i * 0.5 + side, -0.27, 0.035);
    put(party, 1.16, 0, 4, STANCE.crawl, {}, true);
  },
  // Hair is plaited, a tower of pillows is measured
  (party) => {
    const { pen, cloth } = party;
    put(party, -1.22, 0, 0, { ...STANCE.cross, face: 0.1, mood: 'closed' });
    put(party, -0.62, 0, 1, { ...STANCE.stand, hands: [[-0.34, -0.5], [-0.28, -0.42]], face: -0.6, mood: 'smile' }, {}, false, 0.96);
    for (let i = 0; i < 4; i++) cushion(pen, cloth(7 + i), 0.18 + (i % 2) * 0.05, -0.12 - i * 0.24, 1.3, (i % 2 ? 1 : -1) * 0.07);
    pen.at(0.21, -1.0, 0.8, (p) => drawCat(p, party.fur, false));
    put(party, 0.72, 0, 2, { ...STANCE.tiptoe, hands: [[-0.26, -0.78], [0.13, -0.96]], face: -0.6 });
    put(party, 1.28, 0.01, 3, { ...STANCE.hug, mood: 'closed', nod: 0.16 });
  },
];

// scheme-mode: semantic
export const dottedPyjamaSleepover: PatternGenerator = {
  name: 'dotted-pyjama-sleepover',
  displayName: 'Dotted Pyjama Sleepover',
  description:
    'A sleepover on beds that float through the night, where pyjamas, pillows, blankets, the cat and the popcorn all have dots: pillows fly, a ghost story is told by torch light, one is asleep already, and some dots have come loose.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const figureSize = getParam(options, paramDefs, 'figureSize');
    const bold = getParam(options, paramDefs, 'dots');
    const mischief = getParam(options, paramDefs, 'mischief');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.33 * figureSize, 62);
    const [slideX, slideY, firstWild, firstCalm, firstColor, wave1, wave2, moonRoll] = rolls(forkRand(rand), 8);
    const bedAt = forkPlaces(rand);
    const kidAt = forkPlaces(rand);
    const skyAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // The night is printed with dots too: they swell and shrink like clouds
    const sky = single ? lerpColor(ink, pale, 0.12) : toned(look, near(look, 230, 0.2), 0.13);
    const mist = lerpColor(sky, single ? pale : near(look, 230, 0.6), 0.2);
    pen.flat(sky, -halfX, -halfY, halfX * 2, halfY * 2);
    const grid = Math.max(0.085 * bold, 5 / unit);
    ctx.fillStyle = mist;
    ctx.beginPath();
    for (let j = Math.floor(-halfY / grid) - 1; j * grid < halfY + grid; j++) for (let i = Math.floor(-halfX / grid) - 1; i * grid < halfX + grid; i++) {
      const [x, y] = [(i + (wrap(j, 2) ? 0.5 : 0)) * grid, j * grid];
      const swell = Math.sin(x * 1.1 + wave1 * TAU + Math.sin(y * 1.7 + wave2 * TAU)) + Math.sin(y * 2.3 - x * 0.6 + wave2 * TAU * 2);
      const r = grid * Math.max(0.09, 0.2 + swell * 0.13);
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
    ctx.fill();

    const colors = single ? [0.62, 0.94, 0.3, 0.78, 0.46].map((t) => lerpColor(ink, pale, t)) : look.brights.filter((color) => contrastRatio(color, sky) >= 1.35);
    const pool = [...(colors.length > 2 ? colors : look.brights), pale];
    /** Dots alone tell one cloth from the next: fine, bold, close, wide, as rings */
    const clothOf = (color: number, kind: number, scale: number): Cloth => {
      const base = pool[wrap(color, pool.length)];
      const turned = [...pool.slice(wrap(color + 2, pool.length)), ...pool];
      const dot = distinct(base, [...(kind % 3 === 1 ? [pale] : []), ...turned, pale, ink], 110);
      const [space, size, ring] = ([[0.1, 0.34, false], [0.062, 0.3, false], [0.15, 0.36, true], [0.085, 0.42, false], [0.125, 0.24, false], [0.075, 0.2, false], [0.17, 0.4, false]] as const)[wrap(kind, 7)];
      return { base, dot, other: kind % 2 ? dot : distinct(base, [...turned.filter((c) => c !== dot), pale, ink], 90), space: space * scale * bold, size, ring };
    };

    const coat = (base: string, dot: string): Cloth => ({ base, dot, other: dot, space: 0.06 * bold, size: 0.3, ring: false });
    const honey = single ? lerpColor(ink, pale, 0.7) : near(look, 40, 0.66);
    const coats = [coat(honey, deep(look, honey, 0.6)), coat(pale, ink), coat(lerpColor(ink, pale, 0.3), pale)];
    const [across, down] = [3.75, 1.62];
    const [offX, offY] = [(slideX - 0.5) * across, 0.44 + (slideY - 0.5) * 0.7];
    // Loose dots rise from every bed. The larger ones have become moons.
    const drift = (row: number, col: number, x: number, y: number) => {
      const own = skyAt(row, col);
      const plume = own();
      for (let i = 0; i < 46; i++) {
        const [rise, side, size, tint, there, ringed] = rolls(own, 6);
        if (there > 0.2 + mischief * 0.8) continue;
        const up = rise ** 0.8 * 1.75;
        const px = x + (plume - 0.5) * 2 + (side - 0.5) * (0.8 + up * 1.5) + Math.sin(up * 2.6 + plume * 6) * 0.24;
        const py = y - 0.12 - up;
        const r = (0.02 + size ** 3 * 0.085) * bold * (1.15 - up * 0.3);
        const color = pool[Math.floor(tint * pool.length)];
        pen.disc(color, px, py, r);
        if (r > 0.055) {
          if (ringed < 0.4) pen.stroke(distinct(color, [pale, ink], 60), 0.014, (c) => c.ellipse(px, py, r * 1.6, r * 0.45, -0.4, 0, TAU));
          else for (let k = 0; k < 5; k++) pen.disc(deep(look, color, 0.25), ...polar(r * 0.55, k * 1.3 + size * 5, px, py), r * 0.17);
        }
      }
    };
    // One moon, made of dots only
    const [mx, my] = [offX + (moonRoll < 0.5 ? -1.3 : 1.6), offY - 1.0];
    const glow = single ? pale : lerpColor(near(look, 48, 0.86), pale, 0.4);
    const step = 0.085 * bold;
    ctx.fillStyle = glow;
    ctx.beginPath();
    for (let j = -8; j <= 8; j++) for (let i = -8; i <= 8; i++) {
      const [x, y] = [(i + (wrap(j, 2) ? 0.5 : 0)) * step, j * step * 0.87];
      const far = Math.hypot(x, y) / 0.46;
      if (far > 1) continue;
      const r = step * (0.52 - far ** 3 * 0.3);
      ctx.moveTo(mx + x + r, my + y);
      ctx.arc(mx + x, my + y, r, 0, TAU);
    }
    ctx.fill();

    const [firstRow, lastRow] = [Math.floor((-halfY - offY) / down), Math.ceil((halfY + 1.4 - offY) / down)];
    const places: { row: number; col: number; x: number; y: number }[] = [];
    for (let row = firstRow; row <= lastRow; row++) {
      const shift = offX + wrap(row, 2) * across * 0.5;
      for (let col = Math.floor((-halfX - 2 - shift) / across); col * across + shift < halfX + 2; col++) places.push({ row, col, x: shift + col * across, y: offY + row * down + Math.sin(col * 2.4 + row * 1.7 + wave1 * 5) * 0.07 });
    }
    for (const { row, col, x, y } of places) drift(row, col, x, y);
    for (const { row, col, x, y } of places) {
      const own = bedAt(row, col);
      const [wildRoll, turn, hue, kind, sag, more] = rolls(own, 6);
      const serial = col + row * 2;
      const wild = wrap(serial, 2) === 0 ? wildRoll * 0.5 < mischief : wildRoll < mischief - 0.55;
      const scene = wild ? WILD[wrap(Math.floor(serial / 2) + Math.floor(firstWild * 3), WILD.length)] : CALM[wrap(Math.floor(serial / 2) * 3 + wrap(serial, 2) + row + Math.floor(firstCalm * 4), CALM.length)];
      const main = Math.floor(firstColor * 7) + serial * 3 + Math.floor(hue * 2);
      pen.at(x, y, 1, (bed) => {
        const blanket = clothOf(main, 6, 1.15);
        const sheet = clothOf(main + 1, kind < 0.5 ? 1 : 5, 1);
        const wide = 1.68;
        // Mattress, then the blanket that hangs over its edge
        const under = clothOf(main + 3, 4, 1.1);
        dotted(bed, under, (c) => c.roundRect(-wide, 0.02, wide * 2, 0.32, 0.14), [-wide, 0, wide, 0.36], 0);
        bed.disc(withAlpha(ink, 0.35), 0, 0.42, wide * 0.94, 0.05);
        bed.box(sheet.base, -wide - 0.02, -0.05, wide * 2 + 0.04, 0.14, 0.07, 0);
        const hem = (t: number) => 0.33 + 0.05 * Math.sin(t * 11 + sag * 6) + 0.05 * Math.sin(t * 4.3 + more * 6);
        const cover = (c: Ctx) => {
          c.moveTo(-wide * 0.93, -0.02);
          c.quadraticCurveTo(0, 0.05, wide * 0.93, -0.02);
          const folds = 12;
          for (let i = 0; i <= folds; i++) {
            const t = 1 - (i / folds) * 2;
            if (i === 0) c.lineTo(wide * 0.95, hem(1));
            else c.quadraticCurveTo(wide * 0.95 * (t + 1 / folds), hem(t + 1 / folds) + 0.07, wide * 0.95 * t, hem(t));
          }
          c.closePath();
        };
        dotted(bed, blanket, cover, [-wide, -0.05, wide, 0.55], 0.12);
        bed.clip(cover, () => {
          for (let i = 0; i < 12; i++) bed.facet(withAlpha(ink, 0.13), [wide * 0.95 * (i / 6 - 1), 0.02], [wide * 0.95 * (i / 6 - 1) + 0.09, 0.6], [wide * 0.95 * (i / 6 - 1) - 0.03, 0.6]);
        });
        for (const side of [-1, 1]) cushion(bed, clothOf(main + (side > 0 ? 2 : 4), side > 0 ? 3 : 2, 0.9), side * (wide - 0.06), -0.13, 1.2, side * 0.26);
        const party: Party = {
          pen: bed,
          look,
          blanket,
          cloth: (k) => clothOf(main + 2 + k * 2 + (k > 8 ? 1 : 0), k * 3 + Math.floor(kind * 5), 0.86),
          kid: (k) => {
            const wear = { ...wearOf(look, kidAt(row, col, k), sky), beard: 0, child: true };
            if (wear.style === 6) wear.style = 4;
            wear.hair = distinct(wear.skin, [pick(look.hairs.slice(0, 5), kidAt(row, col, k, 1)()), ...look.hairs], 55);
            const cloth = clothOf(main + 1 + k + (k > 3 ? 1 : 0), pick([0, 1, 3, 4, 5], ((k * 2 + Math.floor(turn * 5)) % 5) / 5), 0.74);
            const safe = distinct(wear.skin, [cloth.base, ...pool], 70);
            return { wear, cloth: safe === cloth.base ? cloth : { ...cloth, base: safe, dot: distinct(safe, [cloth.dot, pale, ink], 100), other: distinct(safe, [cloth.other, pale, ink], 80) } };
          },
          fur: coats[wrap(serial, coats.length)],
        };
        scene(party);
      }, (turn - 0.5) * 0.07, more < 0.5);
    }
    ctx.restore();
  },
};
