import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bagSize', label: 'Bag Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'squeeze', label: 'Squeeze', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'hikers', label: 'Hikers (calm to restless)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Cloth ─────────

/** Leads from the plane of a cloth to the picture, so that a print bends with the cloth */
type Lay = (s: number, t: number) => Dot;
const PRINTS = 13;

/** Adds a shape to the path. Its edges are bent by the cloth. */
function traceOn(ctx: Ctx, lay: Lay, points: readonly Dot[], steps = 2) {
  points.forEach((from, i) => {
    const to = points[(i + 1) % points.length];
    for (let k = 0; k < steps; k++) {
      const spot = lay(...between(from, to, k / steps));
      if (i + k === 0) ctx.moveTo(...spot);
      else ctx.lineTo(...spot);
    }
  });
  ctx.closePath();
}

/** A printed or woven cloth of `wide` by `long` squares, drawn over a base that is already there */
function drawPrint(pen: Pen, kind: number, colors: readonly string[], lay: Lay, wide: number, long: number) {
  const { ctx } = pen;
  const shapes = (color: string, trace: (add: (...points: Dot[]) => void) => void) => {
    ctx.beginPath();
    trace((...points) => traceOn(ctx, lay, points));
    ctx.fillStyle = color;
    ctx.fill();
  };
  const round = (s: number, t: number, r: number, corners = 8, inner = 1): Dot[] => Array.from({ length: corners }, (_, i) => polar(i % 2 ? r * inner : r, (i / corners) * TAU - Math.PI / 2, s, t));
  const [a, b, c] = [colors[0], colors[1 % colors.length], colors[2 % colors.length]];
  const cells = (use: (i: number, j: number) => void, step = 1) => {
    for (let j = 0; j < long / step; j++) for (let i = 0; i < wide / step; i++) use(i, j);
  };
  if (kind === 0) for (let j = 0; j < long; j++) shapes([a, b, c][j % 3], (add) => add([0, j + 0.12], [wide, j + 0.12], [wide, j + (j % 3 ? 0.42 : 0.68)], [0, j + (j % 3 ? 0.42 : 0.68)]));
  else if (kind === 1) for (let i = 0; i < wide * 2; i++) shapes([a, b][i % 2], (add) => {
    for (let j = 0; j < long; j++) add([i / 2 + 0.06, j], [i / 2 + (i % 2 ? 0.2 : 0.34), j], [i / 2 + (i % 2 ? 0.2 : 0.34), j + 1.02], [i / 2 + 0.06, j + 1.02]);
  });
  else if (kind === 2) shapes(a, (add) => cells((i, j) => (i + j) % 2 && add([i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1])));
  else if (kind === 3) for (const k of [0, 1]) shapes([a, b][k], (add) => cells((i, j) => (i + j) % 2 === k && add(...round(i + 0.5, j + 0.5, k ? 0.2 : 0.32))));
  else if (kind === 4) for (const k of [0, 1]) shapes([a, b][k], (add) => cells((i, j) => {
    const r = k ? 0.24 : 0.5;
    add([i + 0.5, j + 0.5 - r], [i + 0.5 + r, j + 0.5], [i + 0.5, j + 0.5 + r], [i + 0.5 - r, j + 0.5]);
  }));
  else if (kind === 5) for (let j = -1; j < long; j++) shapes([a, b, c][wrap(j, 3)], (add) => {
    for (let i = 0; i < wide; i++) add([i, j + 0.5], [i + 0.5, j], [i + 1, j + 0.5], [i + 1, j + 0.92], [i + 0.5, j + 0.42], [i, j + 0.92]);
  });
  else if (kind === 6) cells((i, j) => {
    const k = (i * 5 + j * 3 + ((i * j) % 4)) % 4;
    if (k < 3) shapes([a, b, c][k], (add) => add([i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]));
    shapes([b, c, a, a][k], (add) => (k % 2 ? add(...round(i + 0.5, j + 0.5, 0.26)) : add([i + 0.2, j + 0.2], [i + 0.8, j + 0.8], [i + 0.2, j + 0.8])));
  });
  else if (kind === 7) for (const [k, r] of [[0, 0.5], [1, 0.3], [2, 0.13]]) shapes([a, b, c][k], (add) => cells((i, j) => {
    const x = i + (j % 2 ? 0.5 : 0);
    add(...Array.from({ length: 7 }, (_, n) => polar(r, (n / 6) * Math.PI, x + 0.5, j + 0.1)));
  }));
  else if (kind === 8) for (const k of [0, 1]) shapes([a, b][k], (add) => cells((i, j) => (i + j) % 2 === k && add([i + 0.08, j + 0.9], [i + 0.5, j + 0.12], [i + 0.92, j + 0.9])));
  else if (kind === 9) for (const k of [0, 1]) shapes([a, b][k], (add) => cells((i, j) => {
    if ((i + j) % 2 !== k) return;
    for (const t of [0.12, 0.42, 0.72]) add(...((k ? [[i + 0.08, j + t], [i + 0.92, j + t], [i + 0.92, j + t + 0.17], [i + 0.08, j + t + 0.17]] : [[i + t, j + 0.08], [i + t + 0.17, j + 0.08], [i + t + 0.17, j + 0.92], [i + t, j + 0.92]]) as Dot[]));
  }));
  else if (kind === 10) for (const k of [0, 1]) shapes([a, b][k], (add) => cells((i, j) => (i + j) % 2 === k && add(...round(i + 0.5, j + 0.5, 0.44, 10, 0.45))));
  else if (kind === 11) for (const side of [-1, 1]) shapes(side < 0 ? a : b, (add) => cells((i, j) => {
    const x = i + 0.5;
    add([x, j + 0.95], [x + side * 0.12, j + 0.5], [x + side * 0.42, j + 0.12], [x + side * 0.4, j + 0.6]);
  }));
  else {
    for (let j = 0; j < long; j++) shapes(withAlpha(a, 0.62), (add) => add([0, j + 0.1], [wide, j + 0.1], [wide, j + 0.56], [0, j + 0.56]));
    for (let i = 0; i < wide; i++) shapes(withAlpha(a, 0.62), (add) => {
      for (let j = 0; j < long; j++) add([i + 0.1, j], [i + 0.56, j], [i + 0.56, j + 1.02], [i + 0.1, j + 1.02]);
    });
    for (let j = 0; j < long; j++) shapes(b, (add) => add([0, j + 0.74], [wide, j + 0.74], [wide, j + 0.84], [0, j + 0.84]));
    for (let i = 0; i < wide; i++) shapes(b, (add) => {
      for (let j = 0; j < long; j++) add([i + 0.74, j], [i + 0.84, j], [i + 0.84, j + 1.02], [i + 0.74, j + 1.02]);
    });
  }
}
/** Three colours for a print that are easy to tell from its base */
function printColors(look: Look, base: string, colors: readonly string[], roll: number): string[] {
  const from = Math.floor(roll * colors.length);
  const turned = [...colors.slice(from), ...colors.slice(0, from)].filter((color) => color !== base);
  const first = distinct(base, [look.pale, ...turned, look.ink], 95);
  const second = distinct(base, [...turned, look.ink, look.pale].filter((color) => color !== first), 70);
  const third = distinct(base, [...turned.slice(1), look.ink, look.pale].filter((color) => color !== first && color !== second), 60);
  return [first, second, third];
}

// ── Sleeping bags, seen from above. `lay` leads from the bag to the floor: across from -1 to 1, along from the head (0) to the feet (1). ─────────

interface Bag {
  lay: Lay;
  /** Half the width and the whole length on the floor */
  half: number;
  long: number;
  base: string;
  lining: string;
  print: number;
  printed: readonly string[];
  /** A hood around the head, or a blanket with a pillow above it */
  hood: boolean;
  /** Width at the feet */
  taper: number;
  seams: number;
}

function outlineOf({ half, long, taper, seams, hood }: Bag, from = 0): Dot[] {
  const cap = (half * 0.86) / long;
  const widthAt = (v: number) => {
    const end = Math.min(1, (v - from) / (hood ? cap : cap * 0.3), (1 - v) / (cap * 0.8));
    const round = Math.sqrt(Math.max(0, 1 - (1 - Math.max(0, end)) ** 2));
    const body = v < 0.3 ? mix(hood ? 0.86 : 0.98, 1, v / 0.3) : mix(1, taper, ((v - 0.3) / 0.7) ** 1.3);
    return round * body * (0.975 + 0.05 * Math.abs(Math.sin(v * seams * Math.PI)));
  };
  const steps = [0, 0.012, 0.035, 0.07, ...Array.from({ length: 17 }, (_, i) => 0.12 + i * 0.0475), 0.93, 0.965, 0.988, 1].map((t) => from + t * (1 - from));
  return [...steps.map((v): Dot => [widthAt(v), v]), ...steps.slice(1, -1).reverse().map((v): Dot => [-widthAt(v), v])];
}

/** Runs a drawing at a place of the bag. Down leads to the feet, one unit is one unit of the floor. */
function atBag(pen: Pen, { lay }: Bag, u: number, v: number, draw: (pen: Pen) => void, turn = 0) {
  const [x, y] = lay(u, v);
  const [x2, y2] = lay(u, v + 0.03);
  pen.at(x, y, 1, draw, Math.atan2(y2 - y, x2 - x) - Math.PI / 2 + turn);
}

function drawBag(pen: Pen, bag: Bag) {
  const { ink, pale } = pen.look;
  const { lay, base, lining, print, printed, half, long, seams, hood } = bag;
  const from = hood ? 0 : 0.36 / long;
  const edge = outlineOf(bag, from).map(([u, v]) => lay(u, v));
  const trace = (c: Ctx) => traceSmooth(c, edge);
  pen.form(base, trace, 0.03);
  pen.clip(trace, () => {
    const wide = Math.max(2, Math.round(half * 2 * 3.2));
    const top = hood ? 0.62 / long : from;
    const squares = Math.ceil(((1 - top) * long * wide) / (half * 2));
    drawPrint(pen, print, printed, (s, t) => lay((s / wide) * 2 - 1, top + (t / squares) * (1 - top)), wide, squares);
    // Soft rolls between the seams: light on the left, shade on the right and below each seam
    for (let k = 0; k <= seams; k++) {
      const v = k / seams;
      if (v < top * 0.9) continue;
      const row = (dv: number) => [-1.05, -0.5, 0, 0.5, 1.05].map((u) => lay(u, v + dv + (1 - u * u) * 0.012));
      pen.blob(withAlpha(ink, 0.17), [...row(-0.022), ...row(0.002).reverse()], 0);
      pen.curve(withAlpha(ink, 0.55), 0.014, row(0));
      pen.curve(withAlpha(pale, 0.4), 0.018, [-0.86, -0.5, -0.14].map((u) => lay(u, v + 0.024 + (1 - u * u) * 0.012)));
    }
    const side = (u0: number, u1: number) => [...[0, 0.2, 0.4, 0.6, 0.8, 1].map((v) => lay(u0, v)), ...[1, 0.8, 0.6, 0.4, 0.2, 0].map((v) => lay(u1, v))];
    pen.blob(withAlpha(ink, 0.2), side(0.68, 1.2), 0);
    pen.blob(withAlpha(pale, 0.2), side(-1.2, -0.8), 0);
    // Zip with its runner
    const zip = [0.24, 0.42, 0.6, 0.78].map((v) => lay(0.6, v));
    pen.curve(lerpColor(ink, base, 0.15), 0.04, zip);
    pen.curve(pale, 0.012, zip);
  });
  atBag(pen, bag, 0.6, 0.24, (p) => {
    p.box(lerpColor(pale, ink, 0.12), -0.028, -0.03, 0.056, 0.07, 0.02, 0.014);
    p.ball(lerpColor(pale, ink, 0.12), 0, 0.075, 0.024, 0.04, 0, 0.012);
  });
  if (!hood) {
    // The edge is folded back and shows the lining
    const fold = (v: number) => [-1.0, -0.5, 0, 0.5, 1.0].map((u) => lay(u * 0.99, from + v + (1 - u * u) * 0.012));
    pen.blob(lining, [...fold(-0.004), ...fold(0.24 / long).reverse()], 0.026);
    pen.curve(deep(pen.look, lining, 0.4), 0.014, fold(0.18 / long));
  }
}

// ── Sleepers. The pen stands in the middle of the face, down leads to the feet. ─────────

interface Sleeper {
  pen: Pen;
  look: Look;
  wear: Wear;
  bag: Bag;
  /** Radius of the head */
  size: number;
  colors: readonly string[];
}

function hand(pen: Pen, skin: string, x: number, y: number, r: number, turn = 0) {
  pen.at(x, y, r, (p) => {
    p.blob(skin, [[-0.9, 0.7], [-0.95, -0.2], [-0.62, -0.95], [0, -1.1], [0.62, -0.95], [0.95, -0.2], [0.9, 0.7], [0, 1]], 0.22);
    for (const k of [-0.42, 0, 0.42]) p.line(deep(pen.look, skin, 0.45), 0.13, [k, -0.95], [k * 0.9, -0.25]);
  }, turn);
}
function arm({ pen, wear, look }: Sleeper, points: readonly Dot[], turn: number) {
  pen.limb(wear.top, points, [0.075, 0.07, 0.062], 0.024);
  const [x, y] = points[points.length - 1];
  const before = points[points.length - 2];
  const cuff = between(before, [x, y], 0.8);
  pen.ball(light(look, wear.top, 0.5), cuff[0], cuff[1], 0.072, 0.072, 0, 0.02);
  hand(pen, wear.skin, x, y, 0.075, turn);
}
function eyelids(pen: Pen, wear: Wear, size: number) {
  // Mask for the night with two drawn lashes
  const mask = distinct(wear.skin, [wear.trim, wear.top, pen.look.ink], 90);
  pen.at(0, 0, size, (p) => {
    p.line(mask, 0.14, [-0.95, -0.05], [0.95, -0.05]);
    p.blob(mask, [[-0.78, -0.12], [-0.4, -0.34], [0, -0.2], [0.4, -0.34], [0.78, -0.12], [0.5, 0.3], [0, 0.1], [-0.5, 0.3]], 0.1);
    for (const s of [-1, 1]) p.arc(distinct(mask, [p.look.pale, p.look.ink], 90), 0.08, s * 0.38, -0.12, 0.17, 0.12 * Math.PI, 0.88 * Math.PI);
  });
}
function nightCap(color: string, trim: string, side: number) {
  return (p: Pen) => {
    const cap: Dot[] = [[-1.0, -0.46], [-0.7, -1.2], [0.1, -1.5], [side * 1.2, -1.62], [side * 1.75, -1.1], [side * 1.2, -1.2], [0.98, -0.52]];
    p.blob(color, cap);
    p.clip((c) => traceSmooth(c, cap), () => {
      for (const k of [-0.5, -0.05, 0.4, 0.85, 1.3]) p.line(trim, 0.17, [k * side, -1.9], [(k - 0.34) * side, -0.5]);
    });
    p.limb(trim, [[-1.0, -0.44], [0, -0.66], [1.0, -0.5]], [0.16, 0.16, 0.16]);
    p.ball(trim, side * 1.8, -0.98, 0.26);
  };
}
function headIn({ pen, wear, size }: Sleeper, mood: Mood, face = 0, tilt = 0, hat?: (pen: Pen) => void) {
  pen.at(0, 0, size, (head) => drawHead(head, wear, face, false, mood, hat), tilt, false, 0.1);
}

/** Opening of the hood or the pillow, with the edge that covers the chin */
function nest(s: Sleeper, face: () => void) {
  const { pen, look, bag, wear } = s;
  const { hood, lining, half } = bag;
  const r = Math.min(half * 0.74, 0.42);
  if (hood) {
    pen.ball(deep(look, bag.base, 0.3), 0, 0, r * 1.16, r * 1.24, 0, 0.022);
    pen.ball(lining, 0, 0.0, r, r * 1.08, 0, 0.02);
    for (let i = 0; i < 9; i++) pen.line(deep(look, lining, 0.35), 0.014, polar(r * 0.82, Math.PI * (1.05 + i * 0.1125)), polar(r * 1.0, Math.PI * (1.05 + i * 0.1125)));
    face();
    pen.limb(light(look, bag.base, 0.28), [[-r * 1.04, r * 0.42], [-r * 0.62, r * 0.96], [0, r * 1.12], [r * 0.62, r * 0.96], [r * 1.04, r * 0.42]], [0.03, 0.062, 0.07, 0.062, 0.03], 0.022);
    for (const side of [-1, 1]) pen.curve(look.pale, 0.018, [[side * 0.05, r * 1.16], [side * 0.1, r * 1.42], [side * 0.03, r * 1.6]]);
    return;
  }
  const slip = distinct(bag.base, [light(look, lining, 0.45), look.pale, wear.trim], 60);
  const w = Math.min(half * 0.92, 0.76);
  pen.blob(slip, [[-w, -0.3], [0, -0.34], [w, -0.3], [w * 0.97, 0], [w, 0.24], [0, 0.28], [-w, 0.24], [-w * 0.97, 0]], 0.024);
  for (const side of [-1, 1]) for (const y of [-0.24, 0.18]) pen.line(deep(look, slip, 0.3), 0.014, [side * w * 0.94, y], [side * w * 0.7, y * 0.62]);
  face();
}

const mug = (pen: Pen, color: string, x: number, y: number) => {
  pen.arc(color, 0.035, x + 0.12, y, 0.05, -1.3, 1.3);
  pen.ball(color, x, y, 0.1, 0.1, 0, 0.02);
  pen.disc(near(pen.look, 28, 0.25), x, y, 0.07);
  pen.arc(withAlpha(pen.look.pale, 0.8), 0.016, x, y, 0.045, 2.4, 4);
};

type Story = (sleeper: Sleeper) => void;
const STORIES: Record<string, Story> = {
  calm: (s) => {
    nest(s, () => headIn(s, 'closed', 0.25, 0.1));
    hand(s.pen, s.wear.skin, 0.14, 0.42, 0.07, -0.2);
  },
  dream: (s) => {
    nest(s, () => headIn(s, 'closed', -0.4, -0.22));
    hand(s.pen, s.wear.skin, -0.12, 0.42, 0.07, 0.2);
    hand(s.pen, s.wear.skin, 0.06, 0.44, 0.07, -0.1);
  },
  reader: (s) => {
    const { pen, look, wear, size } = s;
    const glow = near(look, 48, 0.9);
    const lamp = distinct(wear.hair, [look.pale, look.ink], 90);
    for (const [r, a] of [[0.98, 0.16], [0.74, 0.24], [0.5, 0.34]]) pen.disc(withAlpha(glow, a), 0, 0.5, r, r * 0.86);
    nest(s, () => headIn(s, 'smile', 0, 0, (p) => {
      p.limb(lamp, [[-0.98, -0.32], [0, -0.58], [0.98, -0.32]], [0.12, 0.12, 0.12]);
      p.ball(glow, 0, -0.6, 0.27, 0.27, 0, 0.12);
    }));
    pen.facet(withAlpha(glow, 0.5), [-0.05, -size * 0.5], [0.05, -size * 0.5], [0.34, 0.46], [-0.34, 0.46]);
    arm(s, [[-0.42, 0.98], [-0.5, 0.8], [-0.38, 0.66]], 0.5);
    arm(s, [[0.42, 0.98], [0.5, 0.8], [0.38, 0.66]], -0.5);
    pen.poly(wear.trim, [[-0.38, 0.4], [0, 0.45], [0.38, 0.4], [0.38, 0.86], [0, 0.92], [-0.38, 0.86]], 0.024);
    for (const side of [-1, 1]) {
      pen.poly(light(look, glow, 0.7), [[0, 0.45], [side * 0.34, 0.4], [side * 0.34, 0.8], [0, 0.86]], 0.014);
      for (const y of [0.52, 0.59, 0.66, 0.73]) pen.line(withAlpha(look.ink, 0.6), 0.013, [side * 0.06, y], [side * (y > 0.7 ? 0.2 : 0.28), y - 0.03]);
    }
    hand(pen, wear.skin, -0.37, 0.7, 0.07, 1.2);
    hand(pen, wear.skin, 0.37, 0.7, 0.07, -1.2);
  },
  snorer: (s) => {
    const { pen, look, size } = s;
    nest(s, () => headIn(s, 'closed', 0, -0.06, nightCap(distinct(s.wear.hair, s.colors, 80), distinct(s.wear.hair, [s.colors[(s.wear.style + 1) % s.colors.length], near(look, 48, 0.8), look.pale], 80), 1)));
    pen.disc(look.ink, 0, size * 0.62, size * 0.24, size * 0.27);
    pen.ball(withAlpha(near(look, 200, 0.85), 0.75), size * 0.5, size * 0.1, size * 0.42, size * 0.42, 0, 0.018);
    pen.arc(look.pale, 0.018, size * 0.5, size * 0.1, size * 0.26, 3.4, 4.6);
    for (const k of [0, 1, 2]) for (const side of [-1, 1]) pen.arc(look.pale, 0.03, 0, 0.1, 0.52 + k * 0.1, (side < 0 ? Math.PI : 0) - 0.34, (side < 0 ? Math.PI : 0) + 0.34);
  },
  awake: (s) => {
    const { pen, look, wear, size } = s;
    nest(s, () => headIn(s, 'sour', 0, 0));
    pen.at(0, 0, size, (p) => {
      for (const side of [-1, 1]) p.line(distinct(wear.skin, [look.ink, look.pale], 55), 0.1, [side * 0.18, -0.2], [side * 0.54, -0.34]);
    });
    // Presses the pillow against both ears
    for (const side of [-1, 1]) {
      pen.blob(light(look, s.bag.lining, 0.5), [[side * 0.24, -0.26], [side * 0.46, -0.24], [side * 0.5, 0.1], [side * 0.3, 0.3], [side * 0.22, 0.04]], 0.022);
      arm(s, [[side * 0.3, 0.72], [side * 0.52, 0.42], [side * 0.36, 0.1]], side * -0.4);
    }
  },
  teddy: (s) => {
    const { pen, look, wear } = s;
    nest(s, () => headIn(s, 'closed', 0.35, 0.16));
    const fur = distinct(s.bag.base, [near(look, 30, 0.5), look.pale, look.ink], 70);
    pen.at(0.2, 0.5, 0.17, (p) => {
      for (const side of [-1, 1]) p.ball(fur, side * 0.72, -0.72, 0.36, 0.36, 0, 0.12);
      p.ball(fur, 0, 1.15, 0.8, 0.9, 0, 0.12);
      p.ball(fur, 0, 0, 0.98, 0.9, 0, 0.12);
      p.disc(light(look, fur, 0.55), 0, 0.34, 0.42, 0.32);
      for (const side of [-1, 1]) p.disc(look.ink, side * 0.36, -0.06, 0.11);
      p.disc(look.ink, 0, 0.2, 0.15, 0.11);
    }, 0.2);
    arm(s, [[-0.36, 0.95], [-0.16, 0.74], [0.08, 0.72]], 1.3);
    pen.disc(wear.skin, 0.08, 0.72, 0.01);
  },
  masked: (s) => {
    nest(s, () => {
      headIn(s, 'calm', 0, 0.05);
      eyelids(s.pen, s.wear, s.size);
    });
    hand(s.pen, s.wear.skin, -0.16, 0.44, 0.07, 0.1);
    hand(s.pen, s.wear.skin, 0.16, 0.44, 0.07, -0.1);
  },
  /** Closed up to the tip of the nose */
  hidden: ({ pen, look, wear, bag }) => {
    const r = Math.min(bag.half * 0.7, 0.42);
    pen.ball(light(look, bag.base, 0.2), 0, 0, r * 1.1, r * 1.12, 0, 0.022);
    for (let i = 0; i < 16; i++) pen.curve(deep(look, bag.base, 0.42), 0.022, [0.34, 0.65, 0.98].map((k) => polar(r * k, (i / 16) * TAU + k * 0.4)));
    pen.ball(bag.lining, 0, 0, r * 0.4, r * 0.4, 0, 0.022);
    pen.ball(wear.skin, 0, 0.02, r * 0.25, r * 0.27, 0, 0.018);
    pen.disc(lerpColor(wear.skin, near(look, 6, 0.5), 0.4), 0, 0.05, r * 0.13, r * 0.11);
    for (const k of [-1, 0, 1]) pen.limb(wear.hair, [[k * 0.03, -r * 0.24], [k * 0.12, -r * 0.62], [k * 0.22, -r * (0.8 - Math.abs(k) * 0.1)]], [0.04, 0.03, 0.008], 0.014);
    for (const side of [-1, 1]) pen.curve(look.pale, 0.02, [[side * 0.05, r * 0.42], [side * 0.14, r * 1.0], [side * 0.04, r * 1.5]]);
  },
  cat: (s) => {
    const { pen, look, bag } = s;
    nest(s, () => headIn(s, 'closed', -0.3, -0.12));
    const fur = distinct(bag.base, [near(look, 24, 0.55), lerpColor(look.pale, look.ink, 0.3), look.pale], 95);
    const mark = deep(look, fur, 0.45);
    pen.at(0.02, 1.12, 0.36, (p) => {
      p.disc(withAlpha(look.ink, 0.25), 0.06, 0.1, 1.05, 0.9);
      p.ball(fur, 0, 0, 1, 0.86, 0, 0.07);
      for (const k of [-0.5, -0.1, 0.3]) p.limb(mark, [[k, -0.8], [k + 0.12, -0.45]], [0.09, 0.02], 0);
      p.limb(fur, [[0.86, 0.3], [0.4, 0.82], [-0.3, 0.8], [-0.62, 0.56]], [0.2, 0.2, 0.18, 0.13], 0.07);
      for (const side of [-1, 1]) p.poly(fur, [[-0.42 + side * 0.36, -0.16], [-0.42 + side * 0.42, -0.62], [-0.42 + side * 0.06, -0.3]], 0.07);
      p.ball(fur, -0.42, 0.12, 0.46, 0.4, 0, 0.07);
      for (const side of [-1, 1]) p.arc(look.ink === fur ? look.pale : distinct(fur, [look.ink, look.pale], 95), 0.06, -0.42 + side * 0.2, 0.06, 0.1, 0.1 * Math.PI, 0.9 * Math.PI);
      p.disc(near(look, 8, 0.5), -0.42, 0.24, 0.07, 0.05);
    }, 0.3);
  },
  cold: (s) => {
    const { pen, look, wear, colors } = s;
    const wool = distinct(wear.hair, [colors[wear.style % colors.length], ...colors, look.pale], 80);
    nest(s, () => headIn(s, 'closed', 0.2, 0.08, (p) => {
      p.form(wool, (c) => {
        c.moveTo(-1.06, -0.3);
        c.bezierCurveTo(-1.1, -1.7, 1.1, -1.7, 1.06, -0.3);
        c.quadraticCurveTo(0, -0.62, -1.06, -0.3);
      });
      const rib = light(look, wool, 0.45);
      p.limb(rib, [[-1.04, -0.32], [0, -0.56], [1.04, -0.32]], [0.18, 0.18, 0.18]);
      for (const k of [-0.7, -0.35, 0, 0.35, 0.7]) p.line(deep(look, wool, 0.3), 0.07, [k, -0.6], [k * 0.7, -1.1]);
      p.ball(rib, 0, -1.42, 0.32);
    }));
    pen.limb(wool, [[-0.24, 0.3], [0, 0.42], [0.26, 0.3]], [0.07, 0.08, 0.07], 0.022);
    pen.limb(wool, [[0.12, 0.38], [0.2, 0.62], [0.12, 0.86]], [0.07, 0.07, 0.07], 0.022);
    for (const k of [-1, 0, 1]) pen.line(wool, 0.026, [0.12 + k * 0.045, 0.9], [0.1 + k * 0.05, 1.0]);
  },
};
const DECK = ['reader', 'snorer', 'awake', 'teddy', 'masked', 'hidden', 'cat', 'cold', 'calm', 'dream', 'feet', 'calm', 'arm', 'dream', 'cold', 'calm', 'masked', 'hidden'];

/** Soles in knitted socks at the end of a bag */
function feet(pen: Pen, look: Look, colors: readonly string[], xs: readonly number[]) {
  xs.forEach((x, i) => {
    const wool = colors[(i * 2 + 1) % colors.length];
    const bare = i === 3 ? pick(look.skins, 0.3) : null;
    pen.at(x, 0.02, 1, (p) => {
      p.blob(bare ?? wool, [[-0.075, -0.2], [0.075, -0.2], [0.09, 0.06], [0.085, 0.2], [0, 0.26], [-0.085, 0.2], [-0.09, 0.06]], 0.024);
      if (bare) for (let k = 0; k < 5; k++) p.ball(bare, -0.075 + k * 0.038, 0.24 + (k === 0 ? 0.02 : 0.012 - k * 0.006), k === 0 ? 0.034 : 0.022, k === 0 ? 0.038 : 0.026, 0, 0.012);
      else {
        for (const y of [-0.06, 0.02, 0.1]) p.line(look.pale, 0.03, [-0.08, y], [0.08, y]);
        p.blob(distinct(wool, [look.pale, look.ink], 80), [[-0.085, 0.17], [0.085, 0.17], [0.05, 0.25], [-0.05, 0.25]], 0);
      }
    }, (i - 1.5) * -0.09);
  });
}

// ── Wide bags ─────────

const WIDE: readonly Story[] = [
  // A bear with a ticket: he has paid like everybody else
  ({ pen, look, bag }) => {
    const fur = distinct(bag.lining, [near(look, 26, 0.34), near(look, 26, 0.6), look.ink], 60);
    const nose = distinct(fur, [look.ink, look.pale], 60);
    const cap = distinct(fur, [bag.printed[1], bag.base, look.pale], 90);
    pen.ball(deep(look, bag.base, 0.3), 0, 0, 0.66, 0.64, 0, 0.026);
    pen.ball(bag.lining, 0, 0, 0.59, 0.57, 0, 0.022);
    pen.at(0, 0.02, 0.44, (p) => {
      for (const side of [-1, 1]) {
        p.ball(fur, side * 0.82, -0.72, 0.36, 0.36, 0, 0.06);
        p.disc(light(look, fur, 0.4), side * 0.82, -0.7, 0.2);
      }
      p.ball(fur, 0, 0, 1.12, 0.98, 0, 0.06);
      p.ball(light(look, fur, 0.5), 0, 0.36, 0.52, 0.42, 0, 0.04);
      p.blob(nose, [[-0.2, 0.12], [0, 0.06], [0.2, 0.12], [0, 0.32]], 0);
      p.curve(nose, 0.05, [[-0.2, 0.44], [0, 0.52], [0.2, 0.44]]);
      for (const side of [-1, 1]) p.arc(nose, 0.075, side * 0.46, -0.12, 0.17, 0.1 * Math.PI, 0.9 * Math.PI);
      p.blob(cap, [[-0.72, -0.62], [-0.4, -1.2], [0.3, -1.42], [1.1, -1.2], [1.46, -0.62], [0.9, -0.86], [0.66, -0.66]]);
      const trim = distinct(cap, [near(look, 48, 0.8), bag.printed[0], look.pale], 80);
      p.limb(trim, [[-0.74, -0.58], [0, -0.82], [0.72, -0.6]], [0.11, 0.11, 0.11]);
      for (const k of [-0.2, 0.3, 0.8]) p.disc(trim, k, -1.12, 0.09);
      p.ball(trim, 1.5, -0.5, 0.18);
    });
    pen.limb(light(look, bag.base, 0.28), [[-0.62, 0.24], [-0.34, 0.54], [0, 0.6], [0.34, 0.54], [0.62, 0.24]], [0.04, 0.075, 0.08, 0.075, 0.04], 0.024);
    const ticket = distinct(bag.base, [look.pale, look.ink], 90);
    pen.at(0.34, 0.86, 1, (p) => {
      p.form(ticket, (c) => {
        c.roundRect(-0.21, -0.32, 0.42, 0.3, 0.03);
      }, 0.02);
      for (let k = 0; k < 6; k++) p.disc(bag.base, 0.1, -0.29 + k * 0.05, 0.012);
      p.poly(near(look, 140, 0.45), [[-0.15, -0.08], [-0.06, -0.24], [0.03, -0.08]], 0);
      p.disc(near(look, 6, 0.5), 0.155, -0.17, 0.028);
    }, 0.14);
    for (const [x, turn] of [[-0.36, 0.2], [0.34, -0.1]]) pen.at(x, 0.82, 0.16, (p) => {
      p.ball(fur, 0, 0, 1, 0.9, 0, 0.12);
      for (const k of [-0.5, 0, 0.5]) p.line(nose, 0.12, [k, -0.86], [k * 0.94, -0.5]);
    }, turn);
  },
  // Two who share everything, blanket and breath
  (s) => {
    const { pen, wear, look, size } = s;
    const other: Wear = { ...wear, skin: distinct(wear.skin, look.skins, 45), hair: distinct(wear.hair, look.hairs, 45), style: (wear.style + 3) % 8, beard: 0 };
    nest(s, () => {
      pen.at(-0.28, 0.02, 1, (p) => headIn({ ...s, pen: p, size: size * 1.02 }, 'closed', 0.6, 0.24));
      pen.at(0.28, 0.0, 1, (p) => headIn({ ...s, pen: p, wear: other, size }, 'closed', -0.6, -0.22));
    });
    hand(pen, wear.skin, -0.12, 0.42, 0.07, 0.4);
    hand(pen, other.skin, 0.08, 0.42, 0.07, -0.4);
  },
  // A dog who takes more than half
  (s) => {
    const { pen, look, bag, size } = s;
    const fur = distinct(bag.lining, [look.pale, near(look, 34, 0.66), near(look, 26, 0.36)], 60);
    const ear = distinct(fur, [near(look, 26, 0.36), look.ink], 60);
    nest(s, () => {
      pen.at(-0.4, 0.0, 1, (p) => headIn({ ...s, pen: p, size: size * 0.96 }, 'calm', -0.5, -0.3));
      pen.at(0.18, 0.04, 0.32, (p) => {
        p.ball(fur, 0, 0, 0.96, 0.9, 0, 0.08);
        for (const side of [-1, 1]) p.blob(ear, [[side * 0.5, -0.8], [side * 1.06, -0.62], [side * 1.26, 0.1], [side * 0.98, 0.44], [side * 0.78, -0.1]], 0.08);
        p.ball(light(look, fur, 0.5), 0, 0.4, 0.44, 0.36, 0, 0.05);
        p.disc(look.ink, 0, 0.22, 0.17, 0.12);
        for (const side of [-1, 1]) p.arc(distinct(fur, [look.ink, look.pale], 90), 0.08, side * 0.38, -0.12, 0.15, 0.1 * Math.PI, 0.9 * Math.PI);
        p.blob(near(look, 4, 0.55), [[-0.1, 0.58], [0.12, 0.58], [0.16, 0.86], [0.02, 0.94], [-0.1, 0.84]], 0.05);
      }, 0.1);
    });
    for (const x of [0.02, 0.36]) pen.at(x, 0.42, 0.1, (p) => {
      p.ball(fur, 0, 0, 1, 0.86, 0, 0.18);
      for (const k of [-0.35, 0.35]) p.line(look.ink, 0.12, [k, -0.8], [k, -0.3]);
    });
  },
  // A grandmother between two children
  (s) => {
    const { pen, wear, look, size } = s;
    const child = (k: number): Wear => ({ ...wear, hair: look.hairs[k % look.hairs.length], style: [3, 4, 7][k], beard: 0, specs: false });
    const silver = distinct(wear.skin, [lerpColor(look.pale, look.ink, 0.2), look.ink], 50);
    nest(s, () => {
      pen.at(0, -0.04, 1, (p) => headIn({ ...s, pen: p, wear: { ...wear, hair: silver, style: 1, beard: 0, specs: true }, size }, 'closed', 0, 0));
      pen.at(-0.46, 0.08, 1, (p) => headIn({ ...s, pen: p, wear: child(1), size: size * 0.8 }, 'closed', 0.5, 0.3));
      pen.at(0.46, 0.08, 1, (p) => headIn({ ...s, pen: p, wear: child(2), size: size * 0.8 }, 'closed', -0.5, -0.3));
    });
  },
];

// ── What lies about ─────────

function boot(pen: Pen, leather: string, lace: string, x: number, y: number, turn: number, mirror: boolean) {
  const { look } = pen;
  pen.at(x, y, 1, (p) => {
    p.blob(deep(look, leather, 0.55), [[-0.14, 0.3], [-0.13, -0.1], [-0.16, -0.36], [0, -0.48], [0.13, -0.36], [0.12, -0.06], [0.14, 0.3], [0, 0.36]], 0.024);
    p.blob(leather, [[-0.12, 0.28], [-0.11, -0.1], [-0.135, -0.33], [0, -0.44], [0.11, -0.33], [0.1, -0.06], [0.12, 0.28], [0, 0.33]], 0);
    p.blob(light(look, leather, 0.22), [[-0.115, -0.24], [0, -0.44], [0.095, -0.26], [0, -0.2]], 0);
    p.ball(look.ink, 0, 0.17, 0.085, 0.115, 0, 0.026);
    p.disc(lerpColor(look.ink, leather, 0.3), 0, 0.2, 0.06, 0.07);
    for (let k = 0; k < 4; k++) p.line(lace, 0.022, [-0.065, -0.18 + k * 0.065], [0.065, -0.15 + k * 0.065]);
    p.curve(lace, 0.02, [[0.05, 0.05], [0.2, 0.04], [0.24, -0.08]]);
  }, turn, mirror);
}

const LITTER: readonly ((pen: Pen, look: Look, color: string, other: string) => void)[] = [
  (pen, look, color) => { // One lost sock
    pen.blob(color, [[-0.08, -0.2], [0.07, -0.2], [0.08, 0], [0.2, 0.1], [0.17, 0.2], [0.02, 0.2], [-0.08, 0.06]], 0.022);
    for (const y of [-0.16, -0.08, 0]) pen.line(look.pale, 0.028, [-0.075, y], [0.07, y]);
  },
  (pen, _look, color) => mug(pen, color, 0, 0),
  (pen, look, color) => { // Compass
    pen.ball(color, 0, 0, 0.14, 0.14, 0, 0.022);
    pen.disc(look.pale, 0, 0, 0.1);
    pen.facet(near(look, 4, 0.45), [-0.03, 0], [0.03, 0], [0.03, -0.09]);
    pen.facet(look.ink, [-0.03, 0], [0.03, 0], [-0.03, 0.09]);
  },
  (pen, look, color, other) => { // Folded map with a path
    pen.poly(look.pale, [[-0.26, -0.15], [-0.09, -0.19], [0.09, -0.15], [0.26, -0.19], [0.26, 0.15], [0.09, 0.19], [-0.09, 0.15], [-0.26, 0.19]], 0.02);
    pen.facet(withAlpha(near(look, 130, 0.5), 0.55), [-0.26, -0.15], [-0.09, -0.19], [-0.09, 0.02], [-0.26, 0.06]);
    pen.facet(withAlpha(near(look, 205, 0.55), 0.6), [0.09, 0.02], [0.26, -0.03], [0.26, 0.15], [0.09, 0.19]);
    for (const x of [-0.09, 0.09]) pen.line(withAlpha(look.ink, 0.5), 0.012, [x, x < 0 ? -0.19 : -0.15], [x, x < 0 ? 0.15 : 0.19]);
    pen.curve(other === color ? look.ink : color, 0.02, [[-0.2, 0.1], [-0.1, 0.0], [0.02, 0.04], [0.12, -0.08], [0.2, -0.1]]);
  },
  (pen, look, color) => { // Torch that has rolled away
    pen.box(color, -0.05, -0.16, 0.1, 0.24, 0.03, 0.02);
    pen.poly(lerpColor(look.pale, look.ink, 0.2), [[-0.05, 0.06], [0.05, 0.06], [0.085, 0.16], [-0.085, 0.16]], 0.02);
  },
  (pen, look) => { // An apple core and a crumb
    const red = near(look, 6, 0.45);
    for (const y of [-0.1, 0.1]) pen.ball(red, 0, y, 0.09, 0.045, 0, 0.02);
    pen.box(look.pale, -0.035, -0.09, 0.07, 0.18, 0.03, 0.014);
    pen.line(look.ink, 0.02, [0, -0.14], [0.03, -0.2]);
  },
];

function rucksack(pen: Pen, color: string, trim: string) {
  const { look } = pen;
  pen.box(distinct(color, [trim, look.pale], 70), -0.42, -0.5, 0.84, 0.18, 0.09, 0.026);
  pen.blob(color, [[-0.32, -0.38], [0, -0.44], [0.32, -0.38], [0.38, 0], [0.34, 0.4], [0, 0.46], [-0.34, 0.4], [-0.38, 0]], 0.028);
  pen.blob(deep(look, color, 0.2), [[-0.32, -0.36], [0, -0.42], [0.32, -0.36], [0.33, -0.08], [0, 0.0], [-0.33, -0.08]], 0.024);
  pen.box(light(look, color, 0.25), -0.2, 0.08, 0.4, 0.26, 0.06, 0.024);
  for (const x of [-0.13, 0.13]) pen.box(trim, x - 0.03, -0.36, 0.06, 0.5, 0.02, 0.018);
}

/** A lantern that stands on the boards, seen from above at a slant */
function lantern(pen: Pen, metal: string) {
  const { look } = pen;
  const glow = near(look, 46, 0.9);
  for (const [r, a] of [[1.2, 0.14], [0.86, 0.2], [0.56, 0.3]]) pen.disc(withAlpha(glow, a), 0, 0, r, r * 0.92);
  pen.arc(metal, 0.032, 0, -0.26, 0.2, Math.PI * 1.02, Math.PI * 1.98);
  pen.ball(deep(look, metal, 0.2), 0, 0.3, 0.27, 0.13, 0, 0.026);
  pen.blob(light(look, glow, 0.35), [[-0.16, -0.18], [0.16, -0.18], [0.24, 0.06], [0.18, 0.28], [-0.18, 0.28], [-0.24, 0.06]], 0.026);
  pen.blob(look.pale, [[0, -0.12], [0.08, 0.08], [0.05, 0.2], [-0.05, 0.2], [-0.08, 0.08]], 0);
  for (const side of [-1, 1]) pen.curve(metal, 0.026, [[side * 0.14, -0.2], [side * 0.25, 0.06], [side * 0.18, 0.28]]);
  pen.blob(metal, [[-0.19, -0.18], [-0.1, -0.34], [0.1, -0.34], [0.19, -0.18]], 0.026);
}

// scheme-mode: semantic
export const sleepingBagCampers: PatternGenerator = {
  name: 'sleeping-bag-campers',
  displayName: 'Sleeping Bag Campers',
  description:
    'A mountain hut from above, full of hikers in striped, quilted and patched sleeping bags that lie close as seeds in a pod: one has four feet, one reads with a lamp, one rolled over everybody, and a bear has paid too.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bagSize = getParam(options, paramDefs, 'bagSize');
    const squeeze = getParam(options, paramDefs, 'squeeze');
    const restless = getParam(options, paramDefs, 'hikers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.172 * bagSize, 34);
    const [slideX, slideY, wave1, wave2, wave3, firstColor, plankRoll] = rolls(forkRand(rand), 7);
    const groupAt = forkPlaces(rand);
    const bagAt = forkPlaces(rand);
    const floorAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // Boards of the hut
    const wood = single ? lerpColor(ink, pale, night ? 0.2 : 0.28) : toned(look, near(look, 28, 0.4), night ? 0.2 : 0.4);
    pen.flat(wood, -halfX, -halfY, halfX * 2, halfY * 2);
    const board = 0.52;
    for (let i = Math.floor(-halfY / board) - 1; i * board < halfY; i++) {
      const [tint, joint] = rolls(floorAt(i, 90), 2);
      const y = (i + plankRoll) * board;
      pen.flat(lerpColor(wood, tint < 0.5 ? ink : pale, Math.abs(tint - 0.5) * 0.24), -halfX, y, halfX * 2, board);
      pen.flat(deep(look, wood, 0.45), -halfX, y, halfX * 2, 0.022);
      for (let k = Math.floor((-halfX - joint * 4) / 4); k * 4 + joint * 4 < halfX; k++) {
        const x = (k + joint) * 4;
        pen.line(deep(look, wood, 0.45), 0.02, [x, y], [x, y + board]);
        for (const side of [-0.07, 0.07]) pen.disc(deep(look, wood, 0.55), x + side, y + board / 2, 0.018);
        pen.curve(withAlpha(ink, 0.16), 0.014, [[x + 0.5, y + 0.2], [x + 1.4, y + 0.27], [x + 2.6, y + 0.18]]);
      }
    }

    const cloths = single
      ? [0.36, 0.9, 0.2, 0.66, 0.98, 0.5].map((t) => lerpColor(ink, pale, t))
      : [...look.brights.map((color) => toned(look, color, Math.max(0.34, Math.min(0.66, Math.log(lightness(color)) / Math.log(21))))), pale];
    const plain = single ? cloths : look.brights;
    const [amount, slack] = [mix(0.06, 0.34, squeeze), mix(0.86, 1.02, squeeze)];
    const warp = (x: number, y: number): Dot => [
      x + amount * (Math.sin(y * 0.92 + x * 0.2 + wave1 * TAU) + 0.5 * Math.sin(y * 1.9 - x * 0.27 + wave2 * TAU)),
      y + amount * 0.7 * Math.sin(x * 0.75 + wave3 * TAU),
    ];
    const [rowLong, aisle, group] = [6.1, 1.25, 6.75];
    const down = rowLong + aisle;
    const [offX, offY] = [(slideX - 0.5) * group, (slideY - 0.5) * 3.6 + aisle / 2];

    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + 1; row++) {
      const top = offY + row * down;
      if (top + down < -halfY - 1) continue;
      const shift = offX + wrap(row, 2) * group * 0.5;
      const bags: { bag: Bag; story: string | Story; serial: number; place: Rand; head: number }[] = [];
      const later: (() => void)[] = [];
      for (let g = Math.floor((-halfX - 1.5 - shift) / group) - 1; g * group + shift < halfX + 1.5; g++) {
        const own = groupAt(row, g);
        const wideAt = Math.floor(own() * 6);
        const widths = Array.from({ length: 6 }, (_, i) => (i === wideAt ? 1.62 : 0.93 + own() * 0.2));
        const spare = (group - 1.62) / widths.reduce((sum, w, i) => (i === wideAt ? sum : sum + w), 0);
        const deck = DECK.map((story) => ({ story, order: own() })).sort((a, b) => a.order - b.order);
        const [splitWide, guest, crossing, crossRow] = rolls(own, 4);
        let x = shift + g * group;
        let card = 0;
        widths.forEach((raw, i) => {
          const wide = i === wideAt ? raw : raw * spare;
          const middle = x + wide / 2;
          const col = g * 6 + i;
          const [split, kids, flip1, flip2] = rolls(own, 4);
          x += wide;
          const parts = i === wideAt ? [0.46 + splitWide * 0.08, 1] : kids < 0.24 ? [0.46 + split * 0.06, 0.74, 1] : kids < 0.42 ? [0.27, 0.54, 1] : [0.42 + split * 0.16, 1];
          parts.forEach((end, k) => {
            const start = k ? parts[k - 1] : 0;
            const place = bagAt(row, col, k);
            const [flipRoll, print, hood, taper, shade, liningRoll] = rolls(place, 6);
            const upright = (k === 0 ? flip1 : flip2) + flipRoll * 0.2 < 0.86;
            const serial = card++;
            const isWide = i === wideAt;
            const story = isWide ? WIDE[wrap(g * 2 + row * 3 + k + Math.floor(guest * 2), WIDE.length)] : deck[serial % deck.length].story;
            const [gapStart, gapEnd] = [0.03, story === 'feet' ? 0.3 : 0.05];
            const long = (end - start) * rowLong - gapStart - gapEnd;
            const y0 = top + start * rowLong + (upright ? gapStart : gapEnd);
            const half = (wide / 2) * slack;
            const color = cloths[wrap(col * 2 + k * 3 + row + Math.floor(firstColor * 7), cloths.length)];
            const base = shade < 0.26 ? deep(look, color, 0.36) : shade < 0.42 ? light(look, color, 0.4) : color;
            const printed = printColors(look, base, plain, liningRoll);
            const bag: Bag = {
              lay: (u, v) => warp(middle + u * half, upright ? y0 + v * long : y0 + (1 - v) * long),
              half,
              long,
              base,
              lining: distinct(base, [printed[1], pale, ink], 70),
              print: wrap(col * 5 + k * 2 + Math.floor(print * 3), PRINTS),
              printed,
              hood: story === WIDE[0] || (!isWide && hood < 0.62) || story === 'hidden' || story === 'reader',
              taper: 0.72 + taper * 0.2,
              seams: Math.max(4, Math.round(long * 2.6)),
            };
            bags.push({ bag, story, serial, place, head: 0.46 });
          });
        });
        // One has rolled over everybody
        const lying = bagAt(row, g, 77);
        const [print, tint, bend, turn] = rolls(lying, 4);
        const [cx, cy] = [shift + (g + 0.18 + crossing * 0.64) * group, top + (crossRow < 0.5 ? 1.95 : 4.75)];
        const angle = (turn < 0.5 ? 1 : -1) * (1.2 + bend * 0.25);
        const base = cloths[wrap(Math.floor(tint * 7) + g, cloths.length)];
        const printed = printColors(look, base, plain, tint);
        const across: Bag = {
          lay: (u, v) => {
            const y = (v - 0.5) * 3.1;
            const x = u * 0.5 + 0.34 * Math.cos(v * Math.PI) * (bend - 0.5) * 2 - 0.3 * Math.sin(v * Math.PI);
            return [cx + x * Math.cos(angle) - y * Math.sin(angle), cy + x * Math.sin(angle) + y * Math.cos(angle)];
          },
          half: 0.5,
          long: 3.1,
          base,
          lining: distinct(base, [printed[1], pale, ink], 70),
          print: Math.floor(print * PRINTS),
          printed,
          hood: true,
          taper: 0.78,
          seams: 8,
        };
        if (crossing * 0.6 + 0.1 < restless) later.push(() => {
          const wear = { ...wearOf(look, lying, across.lining), child: false };
          pen.blob(withAlpha(ink, 0.34), outlineOf(across).map(([u, v]) => {
            const [px, py] = across.lay(u * 1.04, v);
            return [px + 0.1, py + 0.14] as const;
          }), 0);
          drawBag(pen, across);
          atBag(pen, across, 0, 0.15, (p) => {
            const s: Sleeper = { pen: p, look, wear, bag: across, size: 0.25, colors: plain };
            STORIES.dream(s);
            arm(s, [[0.34, 0.9], [0.66, 0.66], [0.72, 0.28]], 0.2);
          });
        });
      }

      const inView = ({ lay }: Bag) => [0, 0.5, 1].some((v) => {
        const [x, y] = lay(0, v);
        return Math.abs(x) < halfX + 1.2 && Math.abs(y) < halfY + 1.8;
      });
      const shown = bags.filter(({ bag }) => inView(bag));
      for (const { bag } of shown) pen.blob(withAlpha(ink, 0.4), outlineOf(bag).map(([u, v]) => {
        const [x, y] = bag.lay(u * 1.02, v);
        return [x + 0.06, y + 0.09] as const;
      }), 0);

      // The gangway, where the boots have to stay
      const gang = top + rowLong + aisle / 2 + 0.03;
      for (let i = Math.floor((-halfX - 1 - shift) / 1.12) - 1; i * 1.12 + shift < halfX + 1; i++) {
        const [what, tint, turn, dx, dy] = rolls(floorAt(row, i), 5);
        const x = shift + (i + 0.5 + (dx - 0.5) * 0.2) * 1.12;
        const color = distinct(wood, [pick(plain, tint), pale], 80);
        const trim = distinct(color, [plain[(Math.floor(tint * 7) + 2) % plain.length], pale, ink], 80);
        pen.at(warp(x, gang)[0], warp(x, gang)[1] + (dy - 0.5) * 0.1, 1.06, (p) => {
          if (wrap(i, 5) === 2 && what < 0.7) lantern(p, distinct(wood, [ink, pale], 60));
          else if (what < 0.2) {
            p.disc(withAlpha(ink, 0.35), 0.06, 0.1, 0.44, 0.46);
            rucksack(p, color, trim);
          } else {
            const pair = 0.19;
            for (const side of [-1, 1]) p.disc(withAlpha(ink, 0.35), side * pair + 0.05, 0, 0.17, 0.42);
            boot(p, color, trim, -pair, (tint - 0.5) * 0.12, (turn - 0.5) * 0.5 - 0.06, true);
            // Some boots are never in line
            boot(p, color, trim, pair, what > 0.86 ? 0.04 : 0, what > 0.86 ? 1.0 : (turn - 0.5) * 0.4 + 0.06, false);
          }
        }, (turn - 0.5) * 0.24);
      }

      for (const { bag, story, place, head, serial } of shown) {
        const wear = wearOf(look, place, bag.lining);
        const short = bag.long < 2.1;
        const [nap, armRoll, itemRoll, itemKind, itemTurn] = rolls(place, 5);
        const at = head / bag.long;
        if (story === 'feet') atBag(pen, bag, 0, 1, (p) => feet(p, look, plain, [-0.3, -0.1, 0.1, 0.3].map((x) => x * bag.half * 2)));
        drawBag(pen, bag);
        atBag(pen, bag, 0, at, (p) => {
          const size = Math.min(short ? 0.235 : 0.255, bag.half * 0.54);
          const s: Sleeper = { pen: p, look, wear: short ? { ...wear, beard: 0, child: true, style: wear.style === 6 ? 4 : wear.style, hair: distinct(wear.skin, [look.hairs[serial % 5], ...look.hairs], 55) } : wear, bag, size, colors: plain };
          if (typeof story !== 'string') story({ ...s, size: 0.27 });
          else {
            const lively = nap < restless || serial % 6 === 0;
            const act = STORIES[!lively ? (serial % 2 ? 'calm' : 'dream') : story === 'feet' || story === 'arm' ? 'calm' : short && (story === 'cat' || story === 'reader') ? 'teddy' : story];
            act(s);
          }
        });
        // An arm that belongs to the neighbour now
        if (story === 'arm' && nap < restless) later.unshift(() => atBag(pen, bag, 0, at, (p) => {
          const side = armRoll < 0.5 ? -1 : 1;
          arm({ pen: p, look, wear, bag, size: 0.25, colors: plain }, [[side * bag.half * 0.7, 0.82], [side * 0.8, 0.62], [side * 1.06, 0.2]], side * 0.3);
        }));
        if (itemRoll < 0.62) later.unshift(() => atBag(pen, bag, armRoll < 0.5 ? -1 : 1, 0.012, (p) => {
          const color = distinct(bag.base, [pick(plain, itemTurn), pale], 90);
          p.at(0, 0, 0.92, (item) => {
            item.disc(withAlpha(ink, 0.3), 0.03, 0.05, 0.17, 0.16);
            pick(LITTER, itemKind)(item, look, color, bag.base);
          }, itemTurn * TAU);
        }));
      }
      for (const draw of later) draw();
    }
    ctx.restore();
  },
};
