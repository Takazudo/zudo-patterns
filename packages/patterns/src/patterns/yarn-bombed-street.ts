import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stitchSize', label: 'Stitch Size', min: 0.75, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'coverage', label: 'Coverage', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'knitters', label: 'Knitters', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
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

interface Pose {
  hip: Dot;
  neck: Dot;
  /** The hand on the left (or behind), then the one on the right (or in front) */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** -1 looks left, 0 at us, 1 right */
  face: number;
  /** Seen from behind */
  back?: boolean;
  nod?: number;
  /** Which way elbows and knees bend, 1 or -1 */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
}

const STAND: Pose = { hip: [0, -0.47], neck: [0, -0.79], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.06, 0], [0.06, 0]], face: 0, arms: [1, -1], legs: [0, 0] };
const posed = (change: Partial<Pose>, base: Pose = STAND): Pose => ({ ...base, ...change });

type Mood = 'smile' | 'open' | 'closed' | 'sour' | 'laugh' | 'calm';

interface Extras {
  mood?: Mood;
  /** Drawn on the head (radius one), on the chest, or in the hands; the pen stands at that place */
  hat?: (pen: Pen) => void;
  torso?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  /** Between the body and the arm in front */
  lap?: (pen: Pen) => void;
}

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

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  const { look } = pen;
  const { skin, top, low, trim, shoe, cut, cloth, wide, child } = wear;
  const { hip, neck, hands, feet, face, back = false, nod = 0, arms = [1, -1], legs = [-1, -1] } = pose;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  /** A place on the torso: along the spine from neck (0) to hip (1), and across it */
  const on = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across * wide, neck[1] + uy * along - (ux / spine) * across * wide];
  const slim = 1 - Math.abs(face) * 0.3;
  const lean = Math.atan2(-ux, uy);
  const bare = cut === 'skirt' || cut === 'dress';
  const leg = (i: 0 | 1) => {
    const start = on(1, (i ? 1 : -1) * 0.036);
    const foot: Dot = [feet[i][0], feet[i][1] - 0.035];
    const knee = legs[i] ? elbow(start, foot, 0.225, 0.225, legs[i]) : between(start, foot, 0.5);
    pen.limb(bare ? skin : low, [start, knee, foot], bare ? [0.036, 0.031, 0.024] : [0.054, 0.046, 0.036]);
    const [x, y] = foot;
    if (Math.abs(face) < 0.3) pen.ball(shoe, x + (i ? 0.012 : -0.012), y + 0.014, 0.048, 0.03);
    else pen.form(shoe, (c) => {
      const w = face < 0 ? -1 : 1;
      c.moveTo(x - w * 0.042, y - 0.01);
      c.lineTo(x + w * 0.02, y - 0.014);
      c.quadraticCurveTo(x + w * 0.095, y, x + w * 0.09, y + 0.035);
      c.lineTo(x - w * 0.042, y + 0.035);
      c.closePath();
    });
  };
  const arm = (i: 0 | 1) => {
    const start = on(0.14, (i ? 1 : -1) * 0.076 * slim);
    const joint = elbow(start, hands[i], 0.16, 0.16, arms[i]);
    const reach = Math.min(1, 0.318 / Math.max(0.01, Math.hypot(hands[i][0] - start[0], hands[i][1] - start[1])));
    const hand = between(start, hands[i], reach);
    pen.limb(face && i === (face > 0 ? 0 : 1) ? deep(look, top, 0.16) : top, [start, joint, between(joint, hand, 0.74)], [0.042, 0.035, 0.031]);
    pen.ball(skin, hand[0], hand[1], 0.031);
    const held = extra.held?.[i];
    if (held) pen.at(hand[0], hand[1], 1, held);
  };
  const [rear, front] = (face < 0 ? [1, 0] : [0, 1]) as [0 | 1, 0 | 1];
  if (back) {
    arm(0);
    arm(1);
  } else if (face) arm(rear);
  leg(rear);
  leg(front);
  const [w0, w1] = [0.078 * slim, 0.072 * slim];
  const hem = cut === 'dress' ? 0.3 : cut === 'coat' ? 0.24 : cut === 'skirt' ? 0.22 : 0;
  const flare = cut === 'coat' ? 0.105 : 0.16;
  const sway = (feet[0][0] + feet[1][0]) / 2 - hip[0];
  const skirt = (c: Ctx, from: number) => {
    const y = hip[1] + hem;
    c.moveTo(...on(from, -w1 * 0.95));
    c.quadraticCurveTo(hip[0] - 0.085 * wide, hip[1] + 0.02, hip[0] - flare * wide + sway * 0.6, y);
    c.quadraticCurveTo(hip[0] + sway * 0.6, y + 0.04, hip[0] + flare * wide + sway * 0.6, y);
    c.quadraticCurveTo(hip[0] + 0.085 * wide, hip[1] + 0.02, ...on(from, w1 * 0.95));
    c.closePath();
  };
  const shoulders = (c: Ctx) => {
    c.moveTo(...on(0.06, -w0));
    c.quadraticCurveTo(...on(-0.02, -w0 * 0.9), ...on(-0.03, -0.026));
    c.lineTo(...on(-0.03, 0.026));
    c.quadraticCurveTo(...on(-0.02, w0 * 0.9), ...on(0.06, w0));
  };
  const trunk = (c: Ctx) => {
    shoulders(c);
    if (hem && cut !== 'skirt') {
      const [y, mid] = [hip[1] + hem, hip[0] + sway * 0.6];
      c.quadraticCurveTo(...on(0.5, w0 * 1.02), ...on(0.74, w1 * 0.94));
      c.quadraticCurveTo(hip[0] + 0.088 * wide, hip[1] + 0.03, mid + flare * wide, y);
      c.quadraticCurveTo(mid, y + 0.04, mid - flare * wide, y);
      c.quadraticCurveTo(hip[0] - 0.088 * wide, hip[1] + 0.03, ...on(0.74, -w1 * 0.94));
    } else {
      c.quadraticCurveTo(...on(0.5, w0 * 1.04), ...on(1.04, w1 * 1.04));
      c.quadraticCurveTo(...on(1.1, 0), ...on(1.04, -w1 * 1.04));
    }
    c.quadraticCurveTo(...on(0.5, -w0 * 1.02), ...on(0.06, -w0));
    c.closePath();
  };
  pen.form(top, trunk);
  if (pen.pixel > 45) pen.clip(trunk, () => {
    if (cloth === 1) for (const t of [0.2, 0.44, 0.68, 0.92]) pen.line(trim, 0.026, on(t, -0.13), on(t, 0.13));
    if (cloth === 2) for (let i = 0; i < 15; i++) pen.disc(trim, ...on(0.12 + Math.floor(i / 3) * 0.21, ((i % 3) - 1) * 0.055 + (Math.floor(i / 3) % 2) * 0.026), 0.012);
    if (cloth === 3 && !back) pen.facet(trim, on(0, -0.045 + face * 0.02), on(0, 0.045 + face * 0.02), on(0.6, face * 0.03));
    if (cloth === 4) pen.facet(trim, on(0.32, -0.13), on(0.32, 0.13), on(0.56, 0.13), on(0.56, -0.13));
  });
  if (cut === 'skirt') pen.form(low, (c) => skirt(c, 0.78));
  if (cut === 'dress') pen.clip(trunk, () => pen.curve(trim, 0.024, [[hip[0] - flare * wide * 1.1 + sway * 0.6, hip[1] + hem - 0.035], [hip[0] + sway * 0.6, hip[1] + hem - 0.012], [hip[0] + flare * wide * 1.1 + sway * 0.6, hip[1] + hem - 0.035]]));
  if (cut === 'coat') {
    pen.line(deep(look, top, 0.45), 0.012, on(0.7, 0), [hip[0] + sway * 0.6, hip[1] + hem + 0.015]);
    pen.line(trim, 0.024, on(0.86, -w1), on(0.86, w1));
  }
  if (extra.torso) pen.at(neck[0], neck[1], 1, extra.torso, lean);
  extra.lap?.(pen);
  pen.limb(skin, [on(0.04, 0), [neck[0] + Math.sin(lean) * 0.03, neck[1] - 0.04]], [0.028, 0.027], 0);
  const size = child ? 0.128 : 0.1;
  const tilt = lean * 0.6 + nod;
  const crown = (): void => pen.at(neck[0] + Math.sin(tilt) * size * 1.15 + face * 0.014, neck[1] + 0.012 - Math.cos(tilt) * size * 1.15, size, (head) => drawHead(head, wear, face, back, extra.mood ?? 'smile', extra.hat), tilt, false, Math.max(0.1, pen.rim / size));
  crown();
  if (!back) {
    if (!face) arm(0);
    arm(face ? front : 1);
  }
}

// ── Knitting that follows a form ─────────

/** A place on the cloth: `v` counts rows, `u` counts stitches of a row. */
interface Cloth {
  rows: number;
  cols: number;
  at: (v: number, u: number) => Dot;
  gauge: number;
  outline: (ctx: Ctx) => void;
}
const ROW = 0.84;

/** Cloth around a pipe, a trunk or a leg. Its stitches get narrow towards the sides, as on anything round. */
function sleeve(points: readonly Dot[], widths: readonly number[], gauge: number): Cloth {
  const fine = sampleLimb(points, widths, 10);
  const way = [0];
  for (let i = 1; i < fine.length; i++) way.push(way[i - 1] + Math.hypot(fine[i][0] - fine[i - 1][0], fine[i][1] - fine[i - 1][1]));
  const long = way[way.length - 1];
  const rows = Math.max(2, Math.round(long / (gauge * ROW)));
  const spine = Array.from({ length: rows * 2 + 3 }, (_, k) => {
    const want = Math.min(long, (k / 2 / rows) * long);
    let i = 1;
    while (i < fine.length - 1 && way[i] < want) i++;
    const t = (want - way[i - 1]) / Math.max(1e-6, way[i] - way[i - 1]);
    const [a, b] = [fine[i - 1], fine[i]];
    const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
    return { x: mix(a[0], b[0], t), y: mix(a[1], b[1], t), w: mix(a[2], b[2], t), nx: Math.sin(turn), ny: -Math.cos(turn) };
  });
  const cols = Math.max(4, Math.round((Math.PI * Math.max(...widths)) / gauge));
  const at = (v: number, u: number): Dot => {
    const { x, y, w, nx, ny } = spine[Math.max(0, Math.min(spine.length - 1, Math.round(v * 2)))];
    const off = Math.sin((u / cols - 0.5) * Math.PI) * w;
    return [x + nx * off, y + ny * off];
  };
  return {
    rows,
    cols,
    gauge,
    at,
    outline: (c) => {
      for (let k = 0; k <= rows * 2; k++) c.lineTo(...at(k / 2, 0));
      for (let k = rows * 2; k >= 0; k--) c.lineTo(...at(k / 2, cols));
      c.closePath();
    },
  };
}
/** Flat cloth over any outline. `place` maps the unit square to the picture. */
function blanket(outline: (ctx: Ctx) => void, wide: number, tall: number, gauge: number, place: (a: number, b: number) => Dot): Cloth {
  const [cols, rows] = [Math.max(4, Math.round(wide / gauge)), Math.max(3, Math.round(tall / (gauge * ROW)))];
  return { rows, cols, gauge, outline, at: (v, u) => place(u / cols, v / rows) };
}
/** Round cloth, worked from the middle */
function doily(x: number, y: number, r: number, gauge: number): Cloth {
  const [rows, cols] = [Math.max(3, Math.round(r / gauge)), Math.max(8, Math.round((r * 4.4) / gauge))];
  return { rows, cols, gauge, outline: (c) => c.ellipse(x, y, r, r, 0, 0, TAU), at: (v, u) => polar((v / rows) * r, (u / cols) * TAU, x, y) };
}

const HEART = ['.XX.XX.', 'XXXXXXX', 'XXXXXXX', '.XXXXX.', '..XXX..', '...X...'];
const TREE = ['...X...', '..XXX..', '.XXXXX.', '..XXX..', '.XXXXX.', 'XXXXXXX', '...X...'];
type Mark = 'v' | 'p' | 'o' | 'b';
/** Twelve ways to knit: the stitch and which yarn it takes. The cables of number 2 are laid on afterwards. */
function stitchOf(kind: number, i: number, j: number, seed: number): readonly [Mark, number] {
  const zig = Math.abs(wrap(i, 8) - 4);
  switch (kind) {
    case 0: return ['v', wrap(Math.floor(j / 3), 3)]; // Stripes
    case 1: { // Hearts or trees between two lines
      const picture = seed < 0.5 ? HEART : TREE;
      const row = wrap(j, 13);
      if (row === 0 || row === 2) return ['v', 2];
      if (row === 1) return ['v', i % 2 ? 1 : 2];
      return ['v', picture[row - 5]?.[wrap(i, 8)] === 'X' ? 1 : 0];
    }
    case 2: return [wrap(i, 9) > 1 && wrap(i, 9) < 7 ? 'v' : 'p', 0];
    case 3: return wrap(i, 4) < 2 ? ['v', 0] : ['p', 1]; // Ribs
    case 4: return ['p', wrap(Math.floor(j / 4), 3)]; // Garter stitch
    case 5: return [wrap(j, 4) === 1 && wrap(i + (wrap(Math.floor(j / 4), 2) ? 2 : 0), 4) === 1 ? 'b' : 'v', 0]; // Bobbles
    case 6: return ['v', wrap(Math.floor((j + zig) / 3), 3)]; // Chevrons
    case 7: return [wrap(j, 4) === 1 && wrap(i + Math.floor(j / 4) * 2, 4) === 1 ? 'o' : 'v', wrap(Math.floor(j / 8), 2)]; // Lace
    case 8: { // Diamonds with a thin line
      const [a, b] = [Math.abs(wrap(i, 8) - 4) / 4, Math.abs(wrap(j, 14) - 7) / 7];
      return ['v', Math.abs(a - b) < 0.09 ? 2 : a + b < 1 ? 1 : 0];
    }
    case 9: { // Squares worked from the middle
      const [ring, other] = [Math.max(Math.abs(wrap(i, 9) - 4), Math.abs(wrap(j, 9) - 4)), wrap(Math.floor(i / 9) + Math.floor(j / 9), 2)];
      return ['v', [2 - other, 3, 1 + other, 1 + other, 0][ring]];
    }
    case 10: return [(i + j) % 2 ? 'v' : 'p', wrap(Math.floor(j / 6), 2)]; // Moss stitch
    default: return ['v', wrap(Math.floor((j + 1.6 * Math.sin(i * 0.8)) / 2), 4)]; // Waves
  }
}

function knit(pen: Pen, cloth: Cloth, yarn: readonly string[], kind: number, seed = 0) {
  const { ctx, look, pixel } = pen;
  const { rows, cols, at, gauge, outline } = cloth;
  pen.form(deep(look, yarn[0], 0.42), outline);
  if (pen.flatColor) return;
  const legs = new Map<string, Dot[]>();
  const add = (color: string, a: Dot, b: Dot) => {
    const list = legs.get(color) ?? [];
    if (list.length === 0) legs.set(color, list);
    list.push(a, b);
  };
  const tones = [0, 1, 2, 3].map((k) => {
    const color = yarn[k % yarn.length];
    return [light(look, color, 0.14), color, deep(look, color, 0.12)] as const;
  });
  const [bobbles, holes]: [[Dot, string][], Dot[]] = [[], []];
  // Large stitches when there is hardly room for them
  const big = gauge * pixel < 5 ? 2 : 1;
  for (let j = 0; j < rows; j += big) for (let i = 0; i < cols; i += big) {
    const [mark, k] = stitchOf(kind, i, j, seed);
    const [bright, plain, dark] = tones[k];
    if (mark === 'o') {
      holes.push(at(j + 0.5, i + 0.5));
      continue;
    }
    if (mark === 'p') add(k === 0 && kind === 2 ? dark : wrap(j, 2) ? plain : bright, at(j + 0.5, i + 0.12), at(j + 0.5, i + 0.88 * big));
    else {
      const tip = at(j + big, i + 0.5 * big);
      add(bright, at(j + 0.05, i + 0.14 * big), tip);
      add(plain, at(j + 0.05, i + 0.86 * big), tip);
    }
    if (mark === 'b') bobbles.push([at(j + 0.5, i + 0.5), yarn[1 % yarn.length]]);
  }
  ctx.save();
  ctx.beginPath();
  outline(ctx);
  ctx.clip();
  ctx.lineCap = 'round';
  ctx.lineWidth = gauge * big * (kind === 4 || kind === 9 ? 0.68 : 0.46);
  for (const [color, points] of legs) {
    ctx.strokeStyle = color;
    ctx.beginPath();
    for (let i = 0; i < points.length; i += 2) {
      ctx.moveTo(...points[i]);
      ctx.lineTo(...points[i + 1]);
    }
    ctx.stroke();
  }
  for (const [x, y] of holes) pen.disc(deep(look, yarn[0], 0.6), x, y, gauge * 0.36);
  for (const [[x, y], color] of bobbles) pen.ball(color, x, y, gauge * 0.62, gauge * 0.62, 0, Math.min(pen.rim, gauge * 0.25));
  if (kind === 2) for (let left = 0; left < Math.max(1, Math.round(cols / 9)); left++) {
    // Two strands that cross, first one on top and then the other
    const middle = cols < 12 ? cols / 2 : left * 9 + 4.5;
    for (let k = -1; k * 5 < rows; k++) for (const s of [0, 1]) {
      const strand = (s + k) % 2 === 0 ? 0 : 1;
      const points = [0, 1.25, 2.5, 3.75, 5].map((v) => at(Math.max(0, Math.min(rows, k * 5 + v)), middle + 1.5 * Math.cos((Math.PI * (k * 5 + v)) / 5 + strand * Math.PI)));
      pen.limb(s ? tones[1][0] : tones[1][1], points, [gauge * 0.8, gauge * 0.86, gauge * 0.9, gauge * 0.86, gauge * 0.8], gauge * 0.3);
    }
  }
  ctx.restore();
  pen.stroke(deep(look, yarn[0], 0.68), pen.rim * 0.7, outline);
}

/** The ribbed end of a sleeve */
function hem(pen: Pen, a: Dot, b: Dot, thick: number, color: string) {
  pen.limb(color, [a, b], [thick, thick]);
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const long = Math.hypot(dx, dy) || 1;
  const count = Math.max(3, Math.round(long / (thick * 0.9)));
  for (let i = 0; i <= count; i++) {
    const [x, y] = between(a, b, i / count);
    pen.line(deep(pen.look, color, 0.34), thick * 0.24, [x - (dy / long) * thick * 0.66, y + (dx / long) * thick * 0.66], [x + (dy / long) * thick * 0.66, y - (dx / long) * thick * 0.66]);
  }
}
function pompom(pen: Pen, x: number, y: number, r: number, color: string) {
  const { look } = pen;
  const points: Dot[] = [];
  for (let i = 0; i < 22; i++) points.push(polar(r * (i % 2 ? 1.08 : 0.9), (i / 22) * TAU, x, y));
  pen.poly(color, points);
  pen.stroke(light(look, color, 0.34), r * 0.13, (c) => {
    for (let i = 0; i < 9; i++) {
      c.moveTo(...polar(r * 0.3, i * 0.7, x, y));
      c.lineTo(...polar(r * 0.78, i * 0.7, x, y));
    }
  });
}
function yarnBall(pen: Pen, x: number, y: number, r: number, color: string) {
  const { look } = pen;
  pen.disc(withAlpha(look.ink, 0.26), x + r * 0.2, y + r * 0.9, r * 1.1, r * 0.24);
  pen.ball(color, x, y, r, r);
  pen.clip((c) => c.arc(x, y, r * 0.97, 0, TAU), () => {
    for (const [dx, dy, tone] of [[-0.5, -0.9, 0], [0.9, 0.2, 1], [-0.7, 0.9, 1]] as const) for (let k = 0; k < 4; k++) pen.stroke(tone ? deep(look, color, 0.24) : light(look, color, 0.36), r * 0.09, (c) => c.arc(x + dx * r, y + dy * r, r * (0.5 + k * 0.24), 0, TAU));
  });
}

// ── The street. Everything stands at zero; a person is one unit tall. ─────────

interface Kit {
  look: Look;
  own: readonly number[];
  rand: Rand;
  back: string;
  tint: (hue: number, level: number) => string;
  gauge: number;
  /** Yarns for one part: every part takes others */
  yarn: (part: number) => string[];
  /** The way this part is knitted */
  kind: (part: number) => number;
  /** Whether the knitters got as far as this part */
  covered: (part: number) => boolean;
  metal: string;
  knitters: number;
}
const soft = (pen: Pen, x: number, w: number) => pen.disc(withAlpha(pen.look.ink, 0.24), x + 0.03, 0.012, w, w * 0.13);

/** A pipe, bare or in a sleeve with a hem at each end */
function pipe(pen: Pen, kit: Kit, part: number, points: readonly Dot[], widths: readonly number[], bare = kit.metal, ends: readonly [boolean, boolean] = [true, true]) {
  if (!kit.covered(part)) {
    pen.limb(bare, points, widths.map((w) => w * 0.8));
    return;
  }
  const cloth = sleeve(points, widths, kit.gauge);
  const yarn = kit.yarn(part);
  knit(pen, cloth, yarn, kit.kind(part), kit.own[2]);
  const edge = yarn[1];
  for (const [i, v] of [0, cloth.rows].entries()) if (ends[i]) {
    const [a, b] = [cloth.at(v, 0), cloth.at(v, cloth.cols)];
    hem(pen, between(a, b, -0.06), between(a, b, 1.06), Math.max(0.02, kit.gauge * 0.62), edge);
  }
}
const quad = (a: Dot, b: Dot, c: Dot, d: Dot) => ({
  place: (u: number, v: number): Dot => between(between(a, b, u), between(d, c, u), v),
  outline: (ctx: Ctx) => {
    for (const point of [a, b, c, d]) ctx.lineTo(...point);
    ctx.closePath();
  },
});
/** A piece of cloth with four corners, from the upper left one clockwise */
function patch(pen: Pen, kit: Kit, part: number, a: Dot, b: Dot, c: Dot, d: Dot, bare = kit.metal, kind = kit.kind(part)) {
  const { place, outline } = quad(a, b, c, d);
  if (!kit.covered(part)) {
    pen.form(bare, outline);
    return;
  }
  knit(pen, blanket(outline, Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(d[0] - a[0], d[1] - a[1]), kit.gauge, place), kit.yarn(part), kind, kit.own[2]);
}
const beanie = (color: string, ball: string) => (head: Pen) => {
  head.blob(color, [[-1.0, -0.42], [-0.92, -1.05], [0, -1.42], [0.92, -1.05], [1.0, -0.42], [0, -0.56]]);
  for (const x of [-0.6, -0.2, 0.2, 0.6]) head.curve(deep(head.look, color, 0.25), 0.07, [[x * 0.4, -1.3], [x, -0.9], [x * 1.15, -0.56]]);
  head.box(light(head.look, color, 0.3), -1.08, -0.68, 2.16, 0.32, 0.12);
  pompom(head, 0, -1.55, 0.34, ball);
};
/** Two needles and what hangs on them. The hand is at the origin. */
const needles = (kit: Kit, part: number, long: number) => (pen: Pen) => {
  patch(pen, { ...kit, covered: () => true, gauge: kit.gauge * 0.8 }, part, [-0.08, 0.0], [0.08, 0.0], [0.09, long], [-0.09, long]);
  for (const side of [-1, 1]) {
    pen.limb(near(pen.look, 30, 0.62), [[side * 0.13, -0.09], [-side * 0.09, 0.02]], [0.011, 0.009], 0.012);
    pen.ball(near(pen.look, 4, 0.52), side * 0.135, -0.095, 0.02, 0.02, 0, 0.01);
  }
};

interface Item {
  wide: number;
  draw: (pen: Pen, kit: Kit) => void;
}
const ITEMS: readonly Item[] = [
  { wide: 0.86, draw: (pen, kit) => { // Street lamp
    const { look, metal } = kit;
    soft(pen, 0, 0.18);
    const glow = near(look, 48, 0.9);
    pen.disc(withAlpha(glow, 0.36), 0.3, -1.1, 0.2);
    pen.poly(metal, [[-0.1, -0.02], [0.1, -0.02], [0.07, -0.14], [-0.07, -0.14]]);
    pipe(pen, kit, 0, [[0, -0.78], [0, -0.1]], [0.062, 0.07]);
    pipe(pen, kit, 1, [[0, -0.78], [0.0, -1.14], [0.1, -1.3], [0.24, -1.3], [0.3, -1.22]], [0.056, 0.05, 0.046, 0.042, 0.04]);
    pen.poly(glow, [[0.21, -1.17], [0.39, -1.17], [0.35, -1.0], [0.25, -1.0]]);
    pen.blob(metal, [[0.18, -1.15], [0.24, -1.24], [0.36, -1.24], [0.42, -1.15], [0.3, -1.13]]);
    if (kit.covered(1)) {
      pen.line(kit.yarn(1)[0], 0.014, [0.1, -1.28], [0.1, -1.06]);
      pompom(pen, 0.1, -1.02, 0.055, kit.yarn(1)[1]);
    }
  } },
  { wide: 1.16, draw: (pen, kit) => { // Tree
    const { look, tint, own, back } = kit;
    const bark = tint(25, 0.36);
    const leaf = distinct(back, [tint(140, 0.46), tint(140, 0.3)], 60);
    soft(pen, 0, 0.26);
    for (const [x, y, r] of [[-0.42, -1.08, 0.17], [-0.2, -1.26, 0.18], [0.1, -1.3, 0.2], [0.4, -1.12, 0.17]]) pen.ball(deep(look, leaf, 0.12), x, y, r, r * 0.86);
    const branch: readonly (readonly [readonly Dot[], readonly number[]])[] = [
      [[[-0.04, -0.6], [-0.22, -0.78], [-0.36, -0.8], [-0.46, -1.0]], [0.075, 0.06, 0.05, 0.04]],
      [[[0.05, -0.58], [0.22, -0.74], [0.32, -0.84], [0.42, -1.04]], [0.075, 0.06, 0.05, 0.042]],
      [[[0, -0.62], [0.02, -0.86], [-0.08, -1.02], [-0.06, -1.18]], [0.08, 0.062, 0.05, 0.042]],
    ];
    for (const [i, [points, widths]] of branch.entries()) pipe(pen, kit, i + 1, points, widths, bark, [false, true]);
    pipe(pen, kit, 0, [[0, -0.66], [0.02, -0.34], [0, -0.02]], [0.1, 0.095, 0.13], bark);
    for (const [x, y, r] of [[-0.5, -1.12, 0.11], [-0.1, -1.3, 0.12], [0.46, -1.16, 0.11], [0.24, -1.26, 0.09], [-0.32, -1.24, 0.08]]) {
      pen.ball(leaf, x, y, r, r * 0.86);
      pen.arc(light(look, leaf, 0.36), 0.016, x, y, r * 0.6, 3.4, 4.8);
    }
    for (const [i, [x, y]] of ([[-0.42, -0.86], [0.36, -0.9]] as const).entries()) if (kit.covered(i + 1)) {
      pen.line(kit.yarn(i)[1], 0.012, [x, y + 0.02], [x, y + 0.18]);
      pompom(pen, x, y + 0.23, 0.052, kit.yarn(i)[own[3] < 0.5 ? 1 : 2]);
    }
  } },
  { wide: 1.3, draw: (pen, kit) => { // Bicycle
    const { look, tint, metal, gauge, own, back } = kit;
    soft(pen, 0, 0.5);
    for (const [k, x] of [-0.34, 0.36].entries()) {
      pen.stroke(look.ink, 0.05, (c) => c.arc(x, -0.25, 0.235, 0, TAU));
      if (kit.covered(k)) {
        knit(pen, doily(x, -0.25, 0.2, gauge * 0.9), kit.yarn(k + 2), k ? 11 : 0);
        pompom(pen, x, -0.25, 0.045, kit.yarn(k + 2)[1]);
      } else {
        for (let i = 0; i < 6; i++) pen.line(look.pale, 0.01, polar(0.21, i * 0.524, x, -0.25), polar(0.21, i * 0.524 + Math.PI, x, -0.25));
        pen.ball(metal, x, -0.25, 0.035, 0.035);
      }
    }
    const [rear, crank, seat, head, front]: Dot[] = [[-0.34, -0.25], [-0.05, -0.24], [-0.13, -0.58], [0.24, -0.6], [0.36, -0.25]];
    for (const [i, [a, b]] of ([[rear, crank], [rear, seat], [front, head], [seat, crank], [crank, head], [seat, head]] as const).entries()) pipe(pen, kit, i, [a, b], [0.036, 0.036], metal, [false, false]);
    pen.ball(metal, ...crank, 0.05, 0.05);
    pen.limb(metal, [crank, [0.0, -0.12]], [0.014, 0.014]);
    pen.box(look.ink, -0.04, -0.13, 0.1, 0.03, 0.01);
    pen.limb(metal, [seat, [-0.15, -0.68]], [0.018, 0.018]);
    pen.blob(kit.covered(1) ? kit.yarn(4)[0] : look.ink, [[-0.28, -0.72], [-0.12, -0.74], [0.0, -0.7], [-0.12, -0.66], [-0.26, -0.65]]);
    pen.limb(metal, [head, [0.22, -0.74]], [0.018, 0.018]);
    pipe(pen, kit, 1, [[0.1, -0.82], [0.2, -0.77], [0.34, -0.78]], [0.03, 0.028, 0.03], metal, [false, false]);
    const wicker = distinct(back, [tint(35, 0.6), look.pale], 60);
    if (own[4] < 0.6) {
      const fur = distinct(back, [look.ink, tint(30, 0.58), look.pale], 80);
      pen.blob(fur, [[0.35, -0.94], [0.4, -0.88], [0.49, -0.88], [0.55, -0.94], [0.56, -0.76], [0.34, -0.76]]);
      for (const x of [0.41, 0.49]) pen.disc(distinct(fur, [look.pale, look.ink], 90), x, -0.82, 0.011);
    }
    pen.poly(wicker, [[0.29, -0.78], [0.61, -0.78], [0.57, -0.57], [0.33, -0.57]]);
    for (const y of [-0.73, -0.67, -0.61]) pen.line(deep(look, wicker, 0.3), 0.012, [0.31, y], [0.59, y]);
  } },
  { wide: 1.36, draw: (pen, kit) => { // Bus stop
    const { look, metal, tint, rand, back } = kit;
    soft(pen, 0, 0.6);
    pen.flat(withAlpha(near(look, 200, 0.84), 0.45), -0.46, -0.98, 0.84, 0.84);
    pen.line(light(look, near(look, 200, 0.84), 0.5), 0.02, [-0.3, -0.36], [-0.02, -0.86]);
    pipe(pen, kit, 0, [[-0.48, -1.0], [-0.48, -0.02]], [0.045, 0.045]);
    pipe(pen, kit, 1, [[0.4, -1.0], [0.4, -0.02]], [0.045, 0.045]);
    pipe(pen, kit, 2, [[-0.58, -1.05], [0.5, -1.05]], [0.07, 0.07]);
    if (kit.covered(2)) for (let i = 0; i < 6; i++) {
      pen.line(kit.yarn(2)[1], 0.012, [-0.5 + i * 0.18, -1.0], [-0.5 + i * 0.18, -0.93]);
      pompom(pen, -0.5 + i * 0.18, -0.9, 0.036, kit.yarn(2)[i % 3]);
    }
    for (const x of [-0.3, 0.2]) pen.limb(metal, [[x, -0.2], [x, 0]], [0.018, 0.018]);
    patch(pen, kit, 3, [-0.38, -0.27], [0.3, -0.27], [0.28, -0.14], [-0.36, -0.14]);
    pen.limb(metal, [[0.58, 0], [0.58, -0.94]], [0.016, 0.016]);
    const sign = distinct(back, [tint(45, 0.74), look.pale], 70);
    pen.ball(sign, 0.58, -1.02, 0.115, 0.115);
    pen.box(look.ink, 0.51, -1.075, 0.14, 0.085, 0.015, 0);
    for (const x of [0.525, 0.572, 0.618]) pen.flat(sign, x, -1.06, 0.03, 0.03);
    for (const x of [0.54, 0.62]) pen.disc(look.ink, x, -0.985, 0.017);
    const wear: Wear = { ...wearOf(look, rand, look.single ? back : near(look, 200, 0.8)), cut: 'dress', child: false, specs: true, style: 1, hair: look.hairs[5], beard: 0 };
    drawPerson(pen, wear, { hip: [-0.14, -0.3], neck: [-0.15, -0.61], hands: [[-0.02, -0.42], [0.02, -0.4]], feet: [[-0.04, 0], [0.05, 0]], face: 0.35, arms: [1, 1], legs: [-1, -1], nod: 0.1 }, { mood: 'calm', held: [null, needles(kit, 4, 0.24)] });
  } },
  { wide: 0.92, draw: (pen, kit) => { // The statue is warm at last
    const { look, gauge } = kit;
    const stone = lerpColor(look.pale, look.ink, look.night ? 0.34 : 0.26);
    soft(pen, 0, 0.3);
    pen.box(stone, -0.28, -0.08, 0.56, 0.08, 0.01);
    patch(pen, kit, 0, [-0.22, -0.4], [0.22, -0.4], [0.24, -0.08], [-0.24, -0.08], stone);
    pen.box(stone, -0.26, -0.45, 0.52, 0.06, 0.01);
    pen.at(0, -0.44, 0.96, (p) => {
      for (const [i, points] of ([[[-0.04, -0.4], [-0.08, -0.2], [-0.08, -0.04]], [[0.04, -0.4], [0.08, -0.2], [0.1, -0.04]]] as Dot[][]).entries()) {
        p.limb(stone, points, [0.055, 0.045, 0.04]);
        p.ball(stone, points[2][0] + 0.025, -0.02, 0.06, 0.028);
        pipe(p, kit, i + 1, [between(points[1], points[2], 0.1), points[2]], [0.054, 0.05], stone);
      }
      const shirt = { ...kit, gauge };
      pipe(p, shirt, 3, [[0, -0.73], [0, -0.55], [0, -0.36]], [0.105, 0.1, 0.12], stone, [false, true]);
      pipe(p, shirt, 3, [[-0.09, -0.7], [-0.18, -0.6], [-0.15, -0.46]], [0.05, 0.044, 0.04], stone, [false, true]);
      p.ball(stone, -0.14, -0.43, 0.035, 0.035);
      // The raised arm points far away
      pipe(p, shirt, 3, [[0.09, -0.7], [0.2, -0.8], [0.32, -0.9]], [0.05, 0.044, 0.04], stone, [false, true]);
      p.limb(stone, [[0.34, -0.92], [0.42, -0.98]], [0.03, 0.014]);
      p.limb(stone, [[0, -0.7], [0, -0.8]], [0.034, 0.034]);
      const plain: Wear = { skin: stone, hair: deep(look, stone, 0.22), top: stone, low: stone, trim: stone, shoe: stone, style: 0, beard: 2, cut: 'trousers', cloth: 0, wide: 1, child: false, specs: false };
      p.at(0.0, -0.87, 0.105, (h) => drawHead(h, plain, 0.4, false, 'smile', kit.covered(4) ? beanie(kit.yarn(4)[0], kit.yarn(4)[1]) : undefined), 0, false, 0.12);
      if (kit.covered(5)) {
        pipe(p, { ...kit, covered: () => true, gauge: gauge * 0.8 }, 5, [[-0.1, -0.75], [0, -0.71], [0.1, -0.75]], [0.034, 0.038, 0.034], stone, [false, false]);
        pipe(p, { ...kit, covered: () => true, gauge: gauge * 0.8 }, 5, [[-0.05, -0.73], [-0.2, -0.76], [-0.32, -0.68], [-0.42, -0.72]], [0.034, 0.036, 0.034, 0.034], stone, [false, true]);
      }
    });
  } },
  { wide: 1.72, draw: (pen, kit) => { // The snowplough with a warm blade
    const { look, tint, back, gauge } = kit;
    const paint = distinct(back, [tint(30, 0.62), tint(45, 0.72), look.pale], 80);
    soft(pen, 0.04, 0.78);
    pen.box(paint, -0.72, -0.56, 0.62, 0.36, 0.03);
    for (const x of [-0.6, -0.4, -0.2]) pen.line(deep(look, paint, 0.3), 0.018, [x, -0.54], [x, -0.24]);
    pen.poly(look.pale, [[-0.7, -0.56], [-0.56, -0.68], [-0.4, -0.64], [-0.28, -0.7], [-0.12, -0.56]]);
    pen.form(paint, (c) => { c.moveTo(-0.08, -0.2); c.lineTo(-0.08, -0.9); c.quadraticCurveTo(-0.06, -0.94, 0.0, -0.94); c.lineTo(0.24, -0.94); c.lineTo(0.34, -0.58); c.lineTo(0.5, -0.52); c.lineTo(0.52, -0.2); c.closePath(); });
    pen.poly(lerpColor(near(look, 200, 0.84), look.pale, 0.3), [[0.0, -0.86], [0.2, -0.86], [0.28, -0.58], [0.0, -0.58]]);
    const wear: Wear = { ...wearOf(look, kit.rand, look.pale), child: false };
    pen.clip((c) => { for (const point of [[0.01, -0.85], [0.195, -0.85], [0.27, -0.59], [0.01, -0.59]] as Dot[]) c.lineTo(...point); }, () => pen.at(0.13, -0.66, 0.1, (h) => drawHead(h, wear, 0.5, false, 'open', beanie(kit.yarn(5)[0], kit.yarn(5)[1])), 0, false, 0.12));
    pen.ball(tint(45, 0.76), 0.06, -0.97, 0.05, 0.04);
    pen.box(look.ink, -0.74, -0.24, 1.28, 0.07, 0.02);
    for (const [k, x] of [-0.5, 0.26].entries()) {
      pen.ball(look.ink, x, -0.15, 0.155, 0.15);
      if (kit.covered(k)) knit(pen, doily(x, -0.15, 0.1, gauge * 0.9), kit.yarn(k), 0);
      else pen.ball(look.pale, x, -0.15, 0.07, 0.07);
    }
    pen.limb(kit.metal, [[0.5, -0.24], [0.68, -0.24]], [0.03, 0.03]);
    // The blade is curved, so the rows bend with it
    const [x0, x1] = [0.6, 0.9];
    const place = (a: number, b: number): Dot => [mix(x0, x1, a) - 0.13 * Math.sin(b * Math.PI) + b * 0.03, mix(-0.62 - a * 0.1, -0.02 + a * 0.03, b)];
    const outline = (c: Ctx) => {
      for (let i = 0; i <= 10; i++) c.lineTo(...place(0, i / 10));
      for (let i = 10; i >= 0; i--) c.lineTo(...place(1, i / 10));
      c.closePath();
    };
    if (kit.covered(2)) {
      knit(pen, blanket(outline, 0.34, 0.68, gauge, place), kit.yarn(2), kit.kind(2), kit.own[2]);
      hem(pen, place(-0.03, 0), place(1.03, 0), 0.03, kit.yarn(2)[1]);
      hem(pen, place(-0.03, 1), place(1.03, 1), 0.03, kit.yarn(2)[1]);
      for (const b of [0.2, 0.5, 0.8]) pompom(pen, place(1.0, b)[0] + 0.02, place(1, b)[1], 0.048, kit.yarn(2)[2]);
    } else pen.form(kit.metal, outline);
  } },
  { wide: 0.6, draw: (pen, kit) => { // Fire hydrant in a bobble hat
    const { look, tint } = kit;
    const red = tint(4, 0.5);
    soft(pen, 0, 0.18);
    pen.box(red, -0.15, -0.06, 0.3, 0.06, 0.015);
    for (const side of [-1, 1]) {
      pen.box(red, side * 0.17 - 0.045, -0.4, 0.09, 0.12, 0.02);
      pen.ball(look.pale, side * 0.215, -0.34, 0.02, 0.05);
    }
    pipe(pen, kit, 0, [[0, -0.5], [0, -0.06]], [0.115, 0.125], red);
    pen.ball(red, 0, -0.32, 0.055, 0.055);
    pen.ball(look.pale, 0, -0.32, 0.024, 0.024);
    if (kit.covered(1)) pen.at(0, -0.44, 0.14, beanie(kit.yarn(1)[0], kit.yarn(1)[1]));
    else pen.form(red, (c) => { c.arc(0, -0.5, 0.12, Math.PI, 0); c.closePath(); });
  } },
  { wide: 0.72, draw: (pen, kit) => { // Letter box
    const { look, tint, gauge } = kit;
    const red = tint(212, 0.42);
    soft(pen, 0, 0.22);
    pen.box(look.ink, -0.2, -0.1, 0.4, 0.1, 0.01);
    pipe(pen, kit, 0, [[0, -0.76], [0, -0.1]], [0.19, 0.19], red);
    pen.box(look.pale, -0.12, -0.66, 0.24, 0.09, 0.015);
    pen.box(look.ink, -0.09, -0.635, 0.18, 0.035, 0.01, 0);
    pen.poly(look.pale, [[-0.02, -0.66], [0.07, -0.74], [0.11, -0.69], [0.05, -0.62]]);
    // A knitted roof with a duck on it
    if (kit.covered(1)) {
      const cap = (c: Ctx) => { c.moveTo(-0.24, -0.74); c.bezierCurveTo(-0.24, -0.96, 0.24, -0.96, 0.24, -0.74); c.closePath(); };
      knit(pen, blanket(cap, 0.48, 0.22, gauge, (a, b) => [(a - 0.5) * mix(0.3, 0.5, b), -0.92 + b * 0.2]), kit.yarn(1), 4);
      hem(pen, [-0.24, -0.745], [0.24, -0.745], 0.026, kit.yarn(1)[1]);
      for (const x of [-0.18, -0.06, 0.06, 0.18]) pompom(pen, x, -0.7, 0.03, kit.yarn(1)[2]);
      const duck = tint(45, 0.76);
      pen.blob(duck, [[-0.12, -0.96], [-0.04, -0.95], [0.03, -0.98], [0.1, -0.94], [0.08, -0.88], [-0.08, -0.88]]);
      pen.ball(duck, 0.06, -1.01, 0.052, 0.05);
      pen.facet(tint(22, 0.58), [0.1, -1.02], [0.16, -1.0], [0.1, -0.985]);
      pen.disc(look.ink, 0.075, -1.02, 0.009);
    } else pen.form(red, (c) => { c.moveTo(-0.23, -0.74); c.bezierCurveTo(-0.23, -0.92, 0.23, -0.92, 0.23, -0.74); c.closePath(); });
  } },
  { wide: 1.1, draw: (pen, kit) => { // Bollards dressed up as a small family
    const { look } = kit;
    soft(pen, 0, 0.46);
    for (const [i, [x, h]] of ([[-0.36, 0.42], [0, 0.56], [0.36, 0.36]] as const).entries()) {
      if (i < 2) pen.curve(kit.metal, 0.024, [[x, -h * 0.62], [x + 0.18, -0.14], [x + 0.36, -[0.42, 0.56, 0.36][i + 1] * 0.62]]);
      pipe(pen, kit, i, [[x, -h], [x, -0.02]], [0.085, 0.095]);
      const skin = look.skins[(i * 2 + Math.floor(kit.own[3] * 5)) % 5];
      if (kit.covered(i)) pen.at(x, -h - 0.04, 0.115, (head) => drawHead(head, { skin, hair: look.hairs[i], style: 0, beard: i === 1 ? 2 : 0, specs: false }, 0, false, i === 1 ? 'smile' : 'closed', beanie(kit.yarn(i)[1], kit.yarn(i)[0])), 0, false, 0.12);
      else pen.ball(kit.metal, x, -h - 0.03, 0.09, 0.08);
    }
  } },
  { wide: 1.5, draw: (pen, kit) => { // A small car, covered in squares
    const { look, gauge, tint, back } = kit;
    soft(pen, 0, 0.66);
    const body = (c: Ctx) => { c.moveTo(-0.62, -0.14); c.bezierCurveTo(-0.7, -0.44, -0.5, -0.46, -0.4, -0.48); c.bezierCurveTo(-0.32, -0.86, 0.24, -0.86, 0.34, -0.48); c.bezierCurveTo(0.56, -0.46, 0.68, -0.38, 0.64, -0.14); c.closePath(); };
    if (kit.covered(0)) knit(pen, blanket(body, 1.36, 0.72, gauge, (a, b) => [-0.68 + a * 1.36, -0.84 + b * 0.72 - 0.06 * Math.cos((a - 0.5) * 3)]), kit.yarn(0), 9);
    else pen.form(distinct(back, [tint(140, 0.5), look.pale], 80), body);
    const glass = lerpColor(near(look, 200, 0.84), look.pale, 0.3);
    pen.blob(glass, [[-0.29, -0.5], [-0.24, -0.68], [-0.06, -0.72], [-0.04, -0.5]]);
    pen.blob(glass, [[0.04, -0.5], [0.04, -0.72], [0.19, -0.67], [0.25, -0.5]]);
    for (const [k, x] of [-0.38, 0.38].entries()) {
      pen.ball(look.ink, x, -0.13, 0.135, 0.13);
      if (kit.covered(k + 1)) knit(pen, doily(x, -0.13, 0.085, gauge * 0.8), kit.yarn(k + 1), 0);
      else pen.ball(look.pale, x, -0.13, 0.06, 0.06);
    }
    pen.ball(tint(45, 0.8), 0.6, -0.32, 0.04, 0.055);
    if (kit.covered(0)) for (const x of [-0.24, -0.08, 0.08, 0.22]) pompom(pen, x, -0.77 + Math.abs(x) * 0.12, 0.034, kit.yarn(1)[Math.abs(Math.round(x * 6)) % 3]);
  } },
  { wide: 1.36, draw: (pen, kit) => { // The stone lion has got his mane back
    const { look, gauge } = kit;
    const stone = lerpColor(look.pale, look.ink, look.night ? 0.32 : 0.24);
    soft(pen, 0, 0.58);
    patch(pen, kit, 1, [-0.54, -0.26], [0.54, -0.26], [0.56, -0.02], [-0.56, -0.02], stone);
    pen.box(stone, -0.59, -0.31, 1.18, 0.06, 0.01);
    pen.limb(stone, [[-0.42, -0.42], [-0.58, -0.48], [-0.56, -0.68]], [0.03, 0.026, 0.024]);
    if (kit.covered(2)) pompom(pen, -0.56, -0.72, 0.066, kit.yarn(0)[1]);
    pen.blob(stone, [[-0.46, -0.31], [-0.46, -0.52], [-0.2, -0.62], [0.12, -0.64], [0.24, -0.31]]);
    pen.limb(stone, [[0.1, -0.36], [0.46, -0.34]], [0.055, 0.045]);
    if (kit.covered(3)) pipe(pen, kit, 3, [[-0.3, -0.57], [-0.02, -0.56]], [0.0, 0.0].map(() => 0.06), stone, [false, false]);
    const [x, y] = [0.24, -0.74];
    if (kit.covered(0)) {
      for (let i = 0; i < 14; i++) {
        const color = kit.yarn(0)[i % 3];
        const a = (i / 14) * TAU;
        pen.limb(color, [polar(0.16, a, x, y), polar(0.29, a + 0.12, x, y)], [0.045, 0.04]);
        pen.line(light(look, color, 0.4), 0.014, polar(0.19, a, x, y), polar(0.28, a + 0.12, x, y));
      }
      knit(pen, doily(x, y, 0.225, gauge), kit.yarn(0), 0);
    } else for (let i = 0; i < 12; i++) pen.ball(deep(look, stone, 0.14), ...polar(0.18, (i / 12) * TAU, x, y), 0.07, 0.07);
    for (const side of [-1, 1]) pen.ball(stone, x + side * 0.13, y - 0.13, 0.045, 0.045);
    pen.ball(stone, x, y, 0.155, 0.15);
    pen.ball(light(look, stone, 0.4), x, y + 0.06, 0.082, 0.06);
    pen.facet(look.ink, [x - 0.03, y + 0.015], [x + 0.03, y + 0.015], [x, y + 0.045]);
    for (const side of [-1, 1]) pen.arc(look.ink, 0.015, x + side * 0.062, y - 0.02, 0.022, 0.2, Math.PI - 0.2);
    pen.arc(look.ink, 0.013, x, y + 0.045, 0.036, 0.4, Math.PI - 0.4);
  } },
  { wide: 0.66, draw: (pen, kit) => { // Traffic light
    const { look } = kit;
    soft(pen, 0, 0.14);
    pipe(pen, kit, 0, [[0, -0.76], [0, -0.02]], [0.056, 0.06]);
    pen.box(look.ink, -0.115, -1.28, 0.23, 0.54, 0.05);
    for (const [i, hue] of [4, 45, 140].entries()) {
      const y = -1.17 + i * 0.165;
      pen.ball(near(look, hue, i === 2 ? 0.66 : 0.46), 0, y, 0.062, 0.062, 0, 0.01);
      if (kit.covered(1)) for (let k = 0; k < 7; k++) pen.ball(kit.yarn(1)[i % 3], ...polar(0.075, Math.PI * (1.02 + k * 0.16), 0, y), 0.02, 0.02, 0, 0.008);
    }
    if (kit.covered(1)) pen.at(0, -1.24, 0.125, beanie(kit.yarn(1)[0], kit.yarn(1)[2]));
  } },
  { wide: 1.3, draw: (pen, kit) => { // Railings, each in its own stitch
    soft(pen, 0, 0.56);
    for (const y of [-0.52, -0.14]) pen.limb(kit.metal, [[-0.6, y], [0.6, y]], [0.018, 0.018]);
    for (let i = 0; i < 7; i++) {
      const x = -0.51 + i * 0.17;
      pipe(pen, kit, i, [[x, -0.62], [x, -0.03]], [0.05, 0.05], kit.metal);
      if (kit.covered(i)) pompom(pen, x, -0.69, 0.05, kit.yarn(i)[1]);
      else pen.poly(kit.metal, [[x - 0.035, -0.6], [x, -0.74], [x + 0.035, -0.6]]);
    }
  } },
  { wide: 1.3, draw: (pen, kit) => { // A dachshund in a jumper that did not end in time
    const { look, tint, back } = kit;
    const fur = distinct(back, [tint(22, 0.36), look.pale], 70);
    soft(pen, 0, 0.56);
    for (const x of [-0.42, -0.32, 0.26, 0.36]) {
      pen.limb(fur, [[x, -0.16], [x, -0.03]], [0.036, 0.032]);
      pen.ball(fur, x + 0.018, -0.02, 0.042, 0.024);
    }
    pen.limb(fur, [[-0.48, -0.26], [-0.6, -0.36], [-0.62, -0.48]], [0.028, 0.022, 0.012]);
    pen.limb(fur, [[-0.42, -0.23], [0.36, -0.23]], [0.1, 0.1]);
    pipe(pen, { ...kit, covered: (part) => kit.covered(part) || kit.own[4] < 0.8 }, 0, [[-0.42, -0.23], [0, -0.22], [0.3, -0.25], [0.42, -0.36]], [0.112, 0.114, 0.112, 0.085], fur);
    pen.blob(fur, [[0.38, -0.42], [0.42, -0.56], [0.54, -0.56], [0.6, -0.46], [0.74, -0.42], [0.74, -0.36], [0.56, -0.32], [0.42, -0.34]]);
    pen.blob(deep(look, fur, 0.3), [[0.4, -0.54], [0.47, -0.5], [0.45, -0.34], [0.37, -0.3], [0.34, -0.42]]);
    pen.ball(look.ink, 0.745, -0.4, 0.024, 0.02, 0, 0);
    pen.disc(distinct(fur, [look.ink, look.pale], 90), 0.54, -0.48, 0.014);
  } },
  { wide: 1.3, draw: (pen, kit) => { // Knitters behind the hedge
    const { look, tint, rand, back, own, knitters } = kit;
    const leaf = distinct(back, [tint(140, 0.42), tint(140, 0.28)], 60);
    soft(pen, 0, 0.62);
    const count = own[5] < knitters + 0.1 ? (knitters > 0.6 ? 3 : 2) : knitters > 0 ? 1 : 0;
    const spots = [-0.36, 0.34, 0].slice(0, count);
    for (const [i, x] of spots.entries()) {
      const wear: Wear = { ...wearOf(look, rand, back), child: false, specs: i === 1 };
      const y = i === 2 ? -0.62 : -0.5;
      const yarn = kit.yarn(i + 2);
      pen.limb(wear.top, [[x, y + 0.14], [x, y + 0.4]], [0.13, 0.15]);
      pen.at(x, y - 0.02, 0.135, (h) => drawHead(h, wear, i === 2 ? 0 : -x * 1.4, false, (['open', 'smile', 'closed'] as const)[i], beanie(yarn[0], yarn[1])), 0, false, 0.1);
      if (i < 2) pen.at(x + (x < 0 ? 0.17 : -0.17), y + 0.12, 1, (p) => {
        needles(kit, i + 5, 0.2)(p);
        for (const side of [-1, 1]) p.ball(wear.skin, side * 0.07, -0.02, 0.036, 0.036);
      }, x * 0.4);
    }
    const top: Dot[] = [];
    for (let i = 0; i <= 12; i++) top.push([-0.62 + i * 0.103, -0.31 - (i % 2) * 0.045 - Math.sin((i / 12) * Math.PI) * 0.03]);
    pen.blob(leaf, [[-0.64, 0], ...top, [0.64, 0], [0, 0.02]]);
    for (let i = 0; i < 26; i++) pen.arc(i % 3 ? light(look, leaf, 0.24) : deep(look, leaf, 0.3), 0.016, -0.54 + ((i * 0.618) % 1) * 1.08, -0.05 - ((i * 0.381) % 1) * 0.22, 0.04, 3.4, 5.6);
    if (count > 0) yarnBall(pen, -0.52, -0.06, 0.09, kit.yarn(2)[0]);
  } },
  { wide: 0.96, draw: (pen, kit) => { // Caught in the act
    const { look, tint, rand, back, metal, knitters, own } = kit;
    soft(pen, 0.04, 0.3);
    pipe(pen, kit, 0, [[0.2, -1.2], [0.2, -0.56]], [0.07, 0.07], metal);
    pen.limb(metal, [[0.2, -0.54], [0.2, -0.02]], [0.045, 0.045]);
    pen.ball(metal, 0.2, -1.27, 0.08, 0.08);
    if (own[6] > knitters + 0.15) return;
    const wood = distinct(back, [tint(35, 0.6), look.pale], 50);
    for (const side of [-1, 1]) pen.limb(wood, [[-0.16 + side * 0.17, 0], [-0.16 + side * 0.09, -0.36]], [0.018, 0.016]);
    pen.box(wood, -0.28, -0.4, 0.24, 0.045, 0.01);
    pen.limb(wood, [[-0.3, -0.18], [-0.02, -0.18]], [0.013, 0.013]);
    const wear: Wear = { ...wearOf(look, rand, back), child: false, cut: 'trousers' };
    pen.at(-0.16, -0.39, 0.86, (p) => drawPerson(p, wear, posed({ hands: [[0.24, -0.72], [0.3, -0.5]], face: 0.7, arms: [-1, -1], neck: [0.02, -0.78] }), { mood: 'open', hat: beanie(kit.yarn(3)[0], kit.yarn(3)[1]) }));
    pen.curve(kit.yarn(0)[0], 0.018, [[0.14, -0.6], [0.02, -0.5], [0.0, -0.2], [0.08, -0.05]]);
    yarnBall(pen, 0.06, -0.06, 0.07, kit.yarn(0)[0]);
  } },
  { wide: 0.9, draw: (pen, kit) => { // Even the broom
    const { look, rand, back, tint } = kit;
    soft(pen, 0, 0.26);
    const wear: Wear = { ...wearOf(look, rand, back), child: false, cut: 'trousers', cloth: 4 };
    pen.poly(tint(40, 0.68), [[0.28, -0.12], [0.4, -0.12], [0.46, 0], [0.22, 0]]);
    drawPerson(pen, wear, posed({ hands: [[0.2, -0.56], [0.24, -0.76]], face: 0.6, arms: [-1, -1], nod: 0.14 }), { mood: 'sour', lap: (p) => pipe(p, { ...kit, covered: () => true, gauge: kit.gauge * 0.85 }, 0, [[0.2, -0.98], [0.34, -0.12]], [0.032, 0.032], tint(28, 0.5)) });
  } },
];

function drawHouse(pen: Pen, look: Look, wall: string, own: readonly number[], w: number, h: number, knitters: number, wools: readonly string[]) {
  const trim = lerpColor(wall, look.pale, look.night ? 0.16 : 0.5);
  const glass = lerpColor(wall, look.ink, look.night ? 0.4 : 0.2);
  pen.flat(wall, -w / 2, -h, w, h);
  pen.flat(lerpColor(wall, look.ink, 0.3), -w / 2, -h, w, 0.07);
  pen.flat(trim, -w / 2, -h + 0.07, w, 0.05);
  const columns = w > 1 ? 3 : 2;
  for (let i = 0; i < columns; i++) {
    const x = (((i + 0.5) / columns) - 0.5) * w * 0.94;
    const y = -0.92;
    const round = own[0] < 0.5 ? 0.085 : 0;
    const home = own[5 + i] < knitters * 0.42;
    pen.flat(trim, x - 0.115, y - 0.16, 0.23, 0.32, round ? [0.115, 0.115, 0, 0] : 0);
    pen.flat(home || own[2 + i] < 0.3 ? near(look, 45, look.night ? 0.7 : 0.88) : glass, x - 0.085, y - 0.13, 0.17, 0.27, [round, round, 0, 0]);
    if (home) {
      // One of them lives here, and the scarf is already too long
      const [one, two] = [wools[Math.floor(own[8 + i] * wools.length)], wools[(Math.floor(own[8 + i] * wools.length) + 2) % wools.length]];
      const skin = look.skins[Math.floor(own[8 + i] * 25) % 5];
      pen.clip((c) => c.roundRect(x - 0.085, y - 0.13, 0.17, 0.27, [round, round, 0, 0]), () => {
        pen.limb(one, [[x, y + 0.1], [x, y + 0.2]], [0.06, 0.07]);
        pen.at(x, y + 0.035, 0.066, (head) => drawHead(head, { skin, hair: look.hairs[Math.floor(own[8 + i] * 20) % 4], style: 0, beard: 0, specs: false }, own[8 + i] - 0.5, false, 'smile', beanie(two, one)), 0, false, 0.12);
      });
      pen.flat(trim, x - 0.14, y + 0.15, 0.28, 0.035);
      pen.box(two, x - 0.045, y + 0.145, 0.09, 0.22, 0.008, 0.01);
      for (let k = 0; k < 3; k++) pen.flat(one, x - 0.045, y + 0.175 + k * 0.066, 0.09, 0.03);
    } else {
      pen.flat(trim, x - 0.012, y - 0.13, 0.024, 0.27);
      pen.flat(trim, x - 0.14, y + 0.15, 0.28, 0.035);
    }
    if (i === Math.floor(own[1] * columns)) {
      pen.flat(trim, x - 0.15, -0.56, 0.3, 0.56);
      pen.flat(glass, x - 0.115, -0.52, 0.23, 0.52);
      pen.disc(trim, x + 0.08, -0.26, 0.016);
    } else {
      pen.flat(trim, x - 0.17, -0.5, 0.34, 0.36);
      pen.flat(glass, x - 0.14, -0.47, 0.28, 0.3);
    }
  }
}

// scheme-mode: semantic — bright wool in front of quiet house fronts
export const yarnBombedStreet: PatternGenerator = {
  name: 'yarn-bombed-street',
  displayName: 'Yarn-Bombed Street',
  description:
    'Overnight a whole street has been knitted in: lamp posts, trees, a bicycle, a bus stop, a statue, a stone lion and the blade of a snowplough wear stripes, cables and pompoms. The knitters hide behind the hedge.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stitchSize = getParam(options, paramDefs, 'stitchSize');
    const coverage = getParam(options, paramDefs, 'coverage');
    const knitters = getParam(options, paramDefs, 'knitters');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.32, 92);
    const [slideY, first, strideRoll, hueRoll] = rolls(forkRand(rand), 4);
    const rowAt = forkPlaces(rand);
    const placeAt = forkPlaces(rand);
    const houseAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.017);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const tint = (hue: number, level: number) => near(look, hue, level);
    const gauge = stitchSize * Math.max(0.044, 3.4 / unit);
    const wools = look.single ? [look.brights[1], pale, ink, look.brights[0], look.brights[2]] : [...look.brights, pale];

    const down = 1.78;
    const front = 1.34;
    const offY = mix(-0.2, 0.9, slideY);
    const count = ITEMS.length;
    const period = ITEMS.reduce((sum, { wide }) => sum + wide, 0);
    const stride = pick([1, 2, 3, 5], strideRoll);
    const walls = (look.single ? [0.12, 0.2, 0.07] : [210, 350, 140, 45, 285]).map((value) => (look.single ? lerpColor(bg, night ? pale : ink, value * (night ? 0.5 : 1)) : lerpColor(toned(look, nearestHue(look.brights, value), night ? 0.2 : 0.8), night ? bg : pale, night ? 0.4 : 0.42)));
    for (let row = Math.floor((-halfY - offY) / down) - 1; offY + row * down < halfY + down; row++) {
      const base = offY + row * down;
      if (base + 0.4 < -halfY || base - down > halfY) continue;
      const [shift, houseShift] = rolls(rowAt(row), 2);

      // ── Quiet house fronts, then pavement, kerb and road
      const plot = 1.12;
      for (let i = Math.floor((-halfX - houseShift * plot) / plot) - 1; (houseShift + i - 0.5) * plot < halfX; i++) pen.at((houseShift + i) * plot, base - 0.1, 1, (p) => drawHouse(p, look, walls[wrap(i * 2 + row * 3 + Math.floor(hueRoll * 5), walls.length)], rolls(houseAt(i, row), 11), plot + 0.004, front, knitters, wools));
      const stone = lerpColor(look.single ? bg : toned(look, nearestHue(look.brights, 285), night ? 0.3 : 0.66), lerpColor(ink, pale, night ? 0.24 : 0.7), look.single ? 0.24 : 0.68);
      pen.flat(stone, -halfX - 0.1, base - 0.1, halfX * 2 + 0.2, 0.28);
      const joint = lerpColor(stone, ink, 0.16);
      for (const y of [-0.1, 0.02]) pen.line(joint, 0.012, [-halfX - 0.1, base + y], [halfX + 0.1, base + y]);
      for (let i = Math.floor((-halfX - 0.4) / 0.3); i * 0.3 < halfX + 0.4; i++) {
        pen.line(joint, 0.012, [i * 0.3 + 0.03, base - 0.1], [i * 0.3, base + 0.02]);
        pen.line(joint, 0.012, [i * 0.3 + 0.15, base + 0.02], [i * 0.3 + 0.12, base + 0.13]);
      }
      pen.flat(lerpColor(stone, pale, 0.4), -halfX - 0.1, base + 0.13, halfX * 2 + 0.2, 0.05);
      pen.flat(lerpColor(stone, ink, 0.44), -halfX - 0.1, base + 0.18, halfX * 2 + 0.2, 0.28);
      for (let i = Math.floor(-halfX / 0.8) - 1; i * 0.8 < halfX; i++) pen.flat(lerpColor(stone, pale, 0.36), i * 0.8 + houseShift, base + 0.31, 0.36, 0.028);

      // ── What stands here
      const order = Array.from({ length: count }, (_, i) => (i * stride + Math.floor(first * count) + wrap(row, count) * 6) % count);
      const from = (shift - 0.5) * 1.5 - ITEMS[order[0]].wide / 2;
      const places: { x: number; wide: number; color: string; own: number[] }[] = [];
      for (let lap = Math.floor((-halfX - from) / period) - 1; from + lap * period < halfX + 2; lap++) {
        let left = from + lap * period;
        for (const [i, kind] of order.entries()) {
          const item = ITEMS[kind];
          const x = left + item.wide / 2;
          left += item.wide;
          if (x < -halfX - 2.4 || x > halfX + 2.4) continue;
          const own = rolls(placeAt(lap * count + i, row), 10);
          const wall = walls[0];
          const pool = wools.filter((color) => contrastRatio(color, wall) > 1.15);
          const yarn = (part: number) => {
            const at = Math.floor(own[0] * pool.length) + part * 2;
            const one = pool[at % pool.length];
            const two = distinct(one, [pool[(at + 1 + Math.floor(own[1] * 3)) % pool.length], ...pool, pale, ink], 90);
            const three = distinct(two, [pool[(at + 3) % pool.length], pale, ink].filter((color) => color !== one).concat(ink, pale), 80);
            return [one, two, three, pale];
          };
          const kit: Kit = {
            look, own, rand: placeAt(lap * count + i, row, 1), back: wall, tint, gauge, yarn, knitters,
            kind: (part) => (Math.floor(own[7] * 12) + part * 5) % 12,
            covered: (part) => ((own[8] + part * 0.618) % 1) < coverage,
            metal: distinct(wall, [lerpColor(ink, pale, night ? 0.5 : 0.22), lerpColor(ink, pale, 0.7)], 60),
          };
          places.push({ x, wide: item.wide, color: yarn(0)[0], own });
          if (Math.abs(x) < halfX + item.wide) pen.at(x, base + 0.03, 1, (p) => item.draw(p, kit), 0, kind !== 3 && own[9] < 0.5);
        }
      }

      // ── One thread runs along the whole street, from thing to thing
      for (const [k, place] of places.entries()) {
        const next = places[k + 1];
        if (!next) break;
        const [a, b, c] = [place.own[3], place.own[4], place.own[5]];
        const [x0, x1] = [place.x + place.wide * 0.18, next.x - next.wide * 0.18];
        const y = base + 0.1;
        const color = distinct(stone, [place.color, pale, ink], 70);
        const mid = mix(x0, x1, 0.35 + a * 0.3);
        const r = 0.07 + b * 0.05;
        const points: Dot[] = [[x0, base + 0.04], [mix(x0, mid, 0.5), y + 0.05]];
        // It curls once or twice
        for (let i = 0; i <= (c < 0.5 ? 8 : 14); i++) points.push([mid + (i / 14) * 0.14 + Math.sin(i * 0.9) * r, y + 0.09 - Math.cos(i * 0.9) * r * 0.62]);
        points.push([mix(mid, x1, 0.6) + 0.06, y + 0.04], [x1, base + 0.05]);
        pen.curve(deep(look, color, 0.6), 0.036, points);
        pen.curve(color, 0.022, points);
        if (c > 0.62) yarnBall(pen, mid - 0.16, y + 0.06, 0.085 + a * 0.03, color);
      }
    }
    ctx.restore();
  },
};
