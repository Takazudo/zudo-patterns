import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stitchSize', label: 'Stitch Size', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'landscape', label: 'Landscape (gentle to steep)', min: 0, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'yarnWork', label: 'Yarn Work (plain knitting to every trick)', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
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

// ── Stitches ─────────

/** All stitches of one yarn: place, turn and shape one after the other */
type Yarn = Map<string, number[]>;
const [KNIT, PURL] = [0, 1];
function addStitch(yarn: Yarn, color: string, x: number, y: number, turn: number, kind: number) {
  const list = yarn.get(color);
  if (list) list.push(x, y, turn, kind);
  else yarn.set(color, [x, y, turn, kind]);
}
/** Lays every yarn in two strokes of the brush: one for the legs in the light, one for the others */
function knit(ctx: Ctx, look: Look, yarn: Yarn, w: number, h: number) {
  for (const [color, list] of yarn) for (const side of [-1, 1]) {
    ctx.beginPath();
    for (let i = 0; i < list.length; i += 4) {
      const [x, y, turn, kind] = [list[i], list[i + 1], list[i + 2], list[i + 3]];
      const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
      const px = (a: number, b: number) => x + a * w * cos - b * h * sin;
      const py = (a: number, b: number) => y + a * w * sin + b * h * cos;
      if (kind === KNIT) {
        ctx.moveTo(px(side * 0.46, -0.5), py(side * 0.46, -0.5));
        ctx.quadraticCurveTo(px(side * 0.62, 0.2), py(side * 0.62, 0.2), px(side * 0.03, 0.72), py(side * 0.03, 0.72));
        ctx.quadraticCurveTo(px(side * -0.04, -0.06), py(side * -0.04, -0.06), px(side * 0.46, -0.5), py(side * 0.46, -0.5));
      } else if (side < 0) {
        ctx.moveTo(px(-0.52, 0.14), py(-0.52, 0.14));
        ctx.quadraticCurveTo(px(0, -0.72), py(0, -0.72), px(0.52, 0.14), py(0.52, 0.14));
        ctx.quadraticCurveTo(px(0, 0.1), py(0, 0.1), px(-0.52, 0.14), py(-0.52, 0.14));
      } else {
        ctx.moveTo(px(-0.52, 0.3), py(-0.52, 0.3));
        ctx.quadraticCurveTo(px(0, 0.06), py(0, 0.06), px(0.52, 0.3), py(0.52, 0.3));
        ctx.quadraticCurveTo(px(0, 0.72), py(0, 0.72), px(-0.52, 0.3), py(-0.52, 0.3));
      }
    }
    ctx.fillStyle = side < 0 ? light(look, color, 0.14) : color;
    ctx.fill();
  }
}
/** Felt, sewn on with short stitches along its edge */
function felt(pen: Pen, color: string, trace: (ctx: Ctx) => void, thread = pen.look.pale) {
  const { ctx } = pen;
  pen.form(color, trace);
  if (pen.pixel < 60) return;
  pen.clip(trace, () => {
    ctx.beginPath();
    trace(ctx);
    ctx.strokeStyle = thread;
    ctx.lineCap = 'butt';
    ctx.lineWidth = 0.05;
    ctx.setLineDash([0.011, 0.034]);
    ctx.stroke();
    ctx.setLineDash([]);
  });
}
const shape = (points: readonly Dot[]) => (c: Ctx) => {
  for (const point of points) c.lineTo(...point);
  c.closePath();
};
/** A ball of wool with a radius of one */
function drawWool(pen: Pen, color: string) {
  const { look } = pen;
  pen.ball(color, 0, 0, 1, 1, 0, 0.09);
  pen.clip((c) => c.arc(0, 0, 1, 0, TAU), () => {
    const line = deep(look, color, 0.35);
    for (const k of [-0.6, -0.3, 0, 0.3, 0.6]) pen.curve(line, 0.07, [[-1, k - 0.3], [0, k * 1.4 + 0.1], [1, k + 0.5]]);
    for (const k of [-0.1, 0.2, 0.5]) pen.curve(light(look, color, 0.45), 0.08, [[k - 0.6, -1], [k + 0.2, -0.3], [k + 0.3, 0.5]]);
  });
}

// ── What stands on the hills. Feet at y = 0, one unit is the height of three hills. ─────────

interface Place {
  pen: Pen;
  own: readonly number[];
  color: (index: number) => string;
  leaf: readonly string[];
  /** The yarn of the hill below */
  ground: string;
  ink: string;
}
type Thing = (place: Place) => void;
const person = ({ pen, own, ground }: Place, x: number, size: number, pose: Partial<Pose>, extra: Extras = {}) => {
  const wear = wearOf(pen.look, forkRand(() => own[4]), ground);
  pen.at(x, 0, size, (who) => drawPerson(who, { ...wear, cut: 'trousers', style: wear.child ? wear.style % 6 : wear.style }, posed(pose), extra));
};
function drawTuft(pen: Pen, x: number, y: number, r: number, color: string) {
  // A bobble is a tree
  pen.at(x, y, r, (bobble) => {
    bobble.ball(color, 0, 0, 1, 0.94, 0, 0.1);
    for (const [a, b] of [[-0.5, -0.45], [0.05, -0.55], [0.55, -0.35], [-0.3, 0.05], [0.28, 0.08], [-0.6, 0.35], [0, 0.5], [0.6, 0.42]]) bobble.stroke(light(bobble.look, color, 0.28), 0.13, (c) => {
      c.moveTo(a - 0.18, b - 0.13);
      c.lineTo(a, b + 0.1);
      c.lineTo(a + 0.18, b - 0.13);
    });
  });
}
function drawSheep(place: Place, x: number, size: number, back: boolean, wool: string) {
  const { pen, ink } = place;
  const { look } = pen;
  pen.at(x, 0, size, (sheep) => {
    for (const lx of [-0.2, -0.08, 0.12, 0.24]) sheep.line(ink, 0.06, [lx, -0.2], [lx, 0]);
    // The end of its own wool hangs down behind and it looks round at it
    sheep.curve(wool, 0.05, [[0.36, -0.36], [0.52, -0.2], [0.44, -0.04], [0.62, 0], [0.8, -0.03]]);
    sheep.blob(wool, [[-0.36, -0.34], [-0.3, -0.58], [0, -0.64], [0.3, -0.56], [0.4, -0.34], [0.2, -0.16], [-0.18, -0.16]], 0.035);
    for (const [cx, cy] of [[-0.2, -0.46], [0, -0.52], [0.2, -0.46], [-0.12, -0.3], [0.1, -0.34], [0.28, -0.3]] as Dot[]) sheep.arc(deep(look, wool, 0.28), 0.03, cx, cy, 0.07, 0.6, 5.4);
    sheep.ball(lerpColor(ink, look.pale, 0.12), -0.22, -0.66, 0.16, 0.12, -0.25, 0.03);
    sheep.disc(wool, -0.26, -0.76, 0.1, 0.07);
    for (const ex of [-0.18, -0.1]) sheep.disc(look.pale, ex, -0.68, 0.02);
    sheep.disc(lerpColor(ink, look.pale, 0.3), -0.38, -0.66, 0.07, 0.035, 0.5);
  }, 0, back);
}
const THINGS: readonly Thing[] = [
  // A felt house, warm inside
  ({ pen, color, own }) => {
    const { look } = pen;
    const wall = light(look, color(0), 0.55);
    pen.curve(look.pale, 0.03, [[0.1, -0.44], [0.16, -0.54], [0.06, -0.6], [0.18, -0.7], [0.1, -0.78]]);
    felt(pen, deep(look, color(1), 0.2), shape([[0.06, -0.46], [0.14, -0.46], [0.14, -0.28], [0.06, -0.28]]));
    felt(pen, wall, shape([[-0.2, -0.26], [0.2, -0.26], [0.2, 0.03], [-0.2, 0.03]]), color(1));
    felt(pen, color(1), shape([[-0.27, -0.22], [0, -0.46], [0.27, -0.22]]));
    pen.box(color(2), -0.13, -0.15, 0.1, 0.18, [0.05, 0.05, 0, 0], 0.014);
    pen.box(lerpColor(look.pale, near(look, 50, 0.9), 0.6), 0.03, -0.17, 0.11, 0.1, 0.01, 0.014);
    pen.line(color(1), 0.012, [0.085, -0.17], [0.085, -0.07]);
    if (own[3] < 0.5) drawTuft(pen, 0.33, -0.09, 0.1, near(look, 130, 0.42));
  },
  // Sheep who have noticed what the hill is made of
  (place) => {
    const wool = lerpColor(place.pen.look.pale, near(place.pen.look, 45, 0.85), 0.12);
    drawSheep(place, -0.18, 0.4, place.own[3] < 0.5, wool);
    if (place.own[5] < 0.7) drawSheep(place, 0.2, 0.32, place.own[3] < 0.3, place.own[6] < 0.4 ? deep(place.pen.look, wool, 0.55) : wool);
  },
  // Trees are bobbles
  ({ pen, leaf, own }) => {
    const trunk = near(pen.look, 28, 0.36);
    for (const [x, r, i] of [[-0.24, 0.12, 0], [0.24, 0.13, 1], [0, 0.17, 2]]) {
      pen.line(trunk, 0.04, [x, 0.02], [x, -r * 1.4]);
      drawTuft(pen, x, -r * 1.9 - (own[3 + i] - 0.5) * 0.05, r, leaf[(i + Math.floor(own[6] * 3)) % leaf.length]);
    }
  },
  // Needles as tall as towers
  ({ pen, color, own }) => {
    const { look } = pen;
    [-1, 1].forEach((side, i) => pen.at(side * 0.1, 0.12, 1, (needle) => {
      const metal = i ? color(2) : near(look, 40, 0.68);
      const tall = 1.12 + own[4 + i] * 0.3;
      needle.poly(metal, [[-0.03, 0], [0.03, 0], [0.034, -tall], [-0.034, -tall]]);
      needle.line(light(look, metal, 0.5), 0.012, [-0.01, -0.1], [-0.012, -tall + 0.08]);
      needle.ball(color(i + 3), 0, -tall, 0.09, 0.09);
      needle.disc(light(look, color(i + 3), 0.6), -0.03, -tall - 0.03, 0.022);
      // The first row still hangs on them
      for (let k = 0; k < 5; k++) needle.limb(color(1), [[-0.045, -0.24 - k * 0.062], [0.045, -0.27 - k * 0.062]], [0.024, 0.024], 0.012);
    }, side * -0.24));
  },
  // The cat has found the other end
  ({ pen, color, own, ink }) => {
    const { look } = pen;
    const coat = [near(look, 28, 0.58), look.pale, lerpColor(ink, look.pale, 0.34)][Math.floor(own[3] * 3)];
    pen.curve(color(0), 0.022, [[0.24, -0.04], [0.36, 0], [0.42, -0.05], [0.5, 0.01], [0.66, -0.02]]);
    pen.at(0.18, -0.12, 0.13, (ball) => drawWool(ball, color(0)));
    pen.limb(coat, [[-0.3, -0.05], [-0.4, -0.16], [-0.36, -0.28]], [0.022, 0.022, 0.016], 0.014);
    pen.blob(coat, [[-0.3, 0.01], [-0.28, -0.18], [-0.12, -0.24], [0, -0.12], [0, 0.01]], 0.016);
    pen.limb(coat, [[-0.04, -0.14], [0.06, -0.2]], [0.028, 0.026], 0.014);
    pen.at(-0.08, -0.28, 0.095, (head) => {
      for (const side of [-1, 1]) head.poly(coat, [[side * 0.85, -0.3], [side * 0.8, -1.25], [side * 0.15, -0.8]], 0.14);
      head.ball(coat, 0, 0, 1, 0.84, 0, 0.14);
      const line = distinct(coat, [ink, look.pale], 80);
      for (const x of [-0.2, 0.5]) head.disc(line, x, -0.05, 0.12, 0.17);
      head.facet(near(look, 355, 0.6), [0.04, 0.2], [0.26, 0.2], [0.15, 0.34]);
    });
  },
  // A snail with a ball of wool for a house
  ({ pen, color, own, ink }) => {
    const { look } = pen;
    const body = light(look, near(look, 60, 0.7), 0.35);
    pen.at(0, 0, 1, (snail) => {
      snail.limb(body, [[-0.3, -0.02], [0, -0.04], [0.2, -0.06], [0.26, -0.22]], [0.016, 0.04, 0.05, 0.05], 0.016);
      snail.at(-0.04, -0.2, 0.17, (ball) => drawWool(ball, color(2)));
      for (const x of [0.23, 0.3]) {
        snail.line(body, 0.018, [x + 0.01, -0.25], [x, -0.34]);
        snail.disc(ink, x, -0.35, 0.018);
      }
      snail.arc(ink, 0.012, 0.28, -0.2, 0.03, 0.2, 2.4);
    }, 0, own[3] < 0.5);
  },
  // Buttons in flower
  ({ pen, color, leaf, own }) => {
    const { look } = pen;
    for (let i = 0; i < 5; i++) {
      const [x, y] = [-0.28 + i * 0.14, -0.2 - ((i * 0.755 + own[3]) % 1) * 0.22];
      pen.curve(leaf[0], 0.022, [[x, 0.02], [x + 0.02, y * 0.5], [x, y]]);
      pen.limb(leaf[1], [[x, y * 0.35], [x + 0.06, y * 0.35 - 0.05]], [0.012, 0.022], 0.01);
      const tone = color(i);
      pen.ball(tone, x, y, 0.075, 0.075, 0, 0.016);
      pen.stroke(light(look, tone, 0.5), 0.012, (c) => c.arc(x, y, 0.055, 0, TAU));
      for (const [dx, dy] of [[-0.018, -0.018], [0.018, -0.018], [-0.018, 0.018], [0.018, 0.018]]) pen.disc(deep(look, tone, 0.65), x + dx, y + dy, 0.01);
    }
  },
  // A windmill with quilted sails
  ({ pen, color, own }) => {
    const { look } = pen;
    felt(pen, look.pale, shape([[-0.12, 0.03], [-0.075, -0.42], [0.075, -0.42], [0.12, 0.03]]), color(0));
    felt(pen, color(0), (c) => {
      c.arc(0, -0.4, 0.1, Math.PI, TAU);
      c.closePath();
    });
    pen.box(color(1), -0.035, -0.09, 0.07, 0.12, [0.035, 0.035, 0, 0], 0.012);
    for (let i = 0; i < 4; i++) pen.at(0, -0.42, 1, (sail) => {
      sail.line(near(look, 28, 0.36), 0.018, [0, 0], [0.32, 0]);
      sail.box(color(2), 0.08, 0.008, 0.23, 0.085, 0.01, 0.014);
      for (const x of [0.12, 0.18, 0.24]) sail.line(look.pale, 0.01, [x, 0.02], [x + 0.03, 0.08]);
    }, i * (Math.PI / 2) + 0.3 + own[3]);
    pen.disc(look.ink, 0, -0.42, 0.022);
  },
  // Firs of felt
  ({ pen, leaf, own }) => {
    const { look } = pen;
    for (const [x, s, i] of [[-0.22, 0.8, 0], [0.2, 0.9, 1], [-0.02, 1.15, 2]]) pen.at(x, 0.02, s, (fir) => {
      fir.line(near(look, 28, 0.36), 0.04, [0, 0], [0, -0.1]);
      const green = leaf[(i + Math.floor(own[4] * 3)) % leaf.length];
      felt(fir, green, shape([[-0.15, -0.07], [0, -0.27], [0.15, -0.07]]));
      felt(fir, light(look, green, 0.1), shape([[-0.11, -0.2], [0, -0.42], [0.11, -0.2]]));
    });
  },
  // A tent and somebody who can knit
  (place) => {
    const { pen, color } = place;
    const { look } = pen;
    felt(pen, color(1), shape([[-0.34, 0.03], [-0.12, -0.34], [0.1, 0.03]]));
    pen.facet(deep(look, color(1), 0.6), [-0.19, 0.03], [-0.12, -0.24], [-0.05, 0.03]);
    person(place, 0.24, 0.42, { hip: [0, -0.16], neck: [0, -0.48], feet: [[-0.26, 0], [-0.3, 0]], hands: [[-0.19, -0.33], [-0.13, -0.34]], face: -0.4, legs: [1, 1], arms: [1, -1] }, { mood: 'smile' });
    pen.line(look.pale, 0.012, [0.12, -0.18], [0.23, -0.1]);
    pen.line(look.pale, 0.012, [0.23, -0.18], [0.13, -0.1]);
    pen.box(color(3), 0.115, -0.13, 0.1, 0.09, 0.01, 0.014);
    for (const y of [-0.105, -0.07]) pen.line(look.pale, 0.012, [0.12, y], [0.21, y]);
  },
  // A cow of felt
  ({ pen, own, ink }) => {
    const { look } = pen;
    pen.at(0, 0, 1, (cow) => {
      const spot = lerpColor(ink, near(look, 25, 0.35), 0.4);
      for (const lx of [-0.16, -0.09, 0.09, 0.16]) cow.line(look.pale, 0.045, [lx, -0.12], [lx, 0]);
      cow.curve(spot, 0.02, [[-0.2, -0.28], [-0.28, -0.2], [-0.26, -0.1]]);
      felt(cow, look.pale, (c) => c.roundRect(-0.22, -0.34, 0.44, 0.24, 0.07), spot);
      cow.disc(spot, -0.09, -0.26, 0.07, 0.05);
      cow.disc(spot, 0.08, -0.17, 0.055, 0.04);
      cow.box(look.pale, 0.17, -0.44, 0.16, 0.17, 0.05, 0.02);
      cow.disc(lerpColor(near(look, 355, 0.7), look.pale, 0.2), 0.28, -0.31, 0.06, 0.04);
      cow.disc(ink, 0.23, -0.38, 0.016);
      for (const x of [0.18, 0.28]) cow.line(spot, 0.024, [x, -0.44], [x - 0.02 + (x - 0.23) * 0.6, -0.49]);
    }, 0, own[3] < 0.5);
  },
];
const [NEEDLES, WALKER, TRAIN] = [3, -1, -2];

/** The train goes over three rails of yarn */
function drawTrain({ pen, color, ink }: Place) {
  const { look } = pen;
  const wheel = (x: number, r = 0.05) => {
    pen.ball(lerpColor(ink, look.pale, 0.2), x, -r, r, r, 0, 0.014);
    for (const [dx, dy] of [[-0.014, -0.014], [0.014, 0.014]]) pen.disc(look.pale, x + dx, -r + dy, 0.009);
  };
  for (let i = 0; i < 3; i++) {
    const x = -0.62 + i * 0.34;
    if (i < 2) {
      const load = color(i + 3);
      pen.at(x + 0.08, -0.25, 0.1, (ball) => drawWool(ball, load));
      pen.at(x + 0.2, -0.24, 0.085, (ball) => drawWool(ball, color(i + 1)));
      felt(pen, color(i), shape([[x - 0.02, -0.23], [x + 0.29, -0.23], [x + 0.26, -0.06], [x + 0.01, -0.06]]));
    } else {
      felt(pen, color(2), shape([[x, -0.36], [x + 0.29, -0.36], [x + 0.29, -0.06], [x, -0.06]]));
      for (const wx of [0.04, 0.17]) pen.box(lerpColor(look.pale, near(look, 50, 0.9), 0.5), x + wx, -0.3, 0.09, 0.1, 0.01, 0.012);
    }
    pen.line(ink, 0.02, [x + 0.28, -0.09], [x + 0.36, -0.09]);
    wheel(x + 0.06);
    wheel(x + 0.22);
  }
  const x = 0.42;
  const red = color(4);
  pen.curve(look.pale, 0.05, [[x + 0.27, -0.42], [x + 0.2, -0.52], [x + 0.28, -0.58], [x + 0.1, -0.66], [x - 0.06, -0.62]]);
  felt(pen, red, (c) => c.roundRect(x + 0.08, -0.28, 0.32, 0.22, [0.02, 0.09, 0.03, 0]));
  felt(pen, deep(look, red, 0.2), shape([[x - 0.02, -0.4], [x + 0.13, -0.4], [x + 0.13, -0.06], [x - 0.02, -0.06]]));
  pen.box(light(look, red, 0.6), x + 0.015, -0.35, 0.08, 0.1, 0.01, 0.012);
  pen.poly(ink, [[x + 0.24, -0.28], [x + 0.22, -0.4], [x + 0.33, -0.4], [x + 0.31, -0.28]], 0.012);
  wheel(x + 0.04, 0.06);
  wheel(x + 0.18, 0.06);
  wheel(x + 0.32, 0.06);
}

/** In the sky. Things have their middle at 0 */
const SKY: readonly Thing[] = [
  // The sun is crocheted
  ({ pen }) => {
    const { look } = pen;
    const gold = near(look, 48, 0.8);
    [[0.34, 16, lerpColor(gold, near(look, 20, 0.6), 0.55)], [0.26, 13, gold], [0.17, 9, light(look, gold, 0.4)]].forEach(([r, n, tone]) => pen.form(tone as string, (c) => {
      for (let i = 0; i < (n as number); i++) {
        const [x, y] = polar(r as number, (i / (n as number)) * TAU);
        c.moveTo(x + 0.066, y);
        c.arc(x, y, 0.066, 0, TAU);
      }
      c.moveTo(r as number, 0);
      c.arc(0, 0, r as number, 0, TAU);
    }, 0.02));
    pen.disc(lerpColor(gold, near(look, 20, 0.6), 0.55), 0, 0, 0.07);
    for (let i = 0; i < 9; i++) pen.line(lerpColor(gold, near(look, 20, 0.6), 0.55), 0.018, polar(0.1, (i / 9) * TAU), polar(0.18, (i / 9) * TAU));
  },
  // Clouds of wool that nobody has spun yet
  ({ pen, own }) => {
    const { look } = pen;
    const wool = lerpColor(look.pale, look.bg, look.night ? 0.12 : 0);
    pen.form(wool, (c) => {
      for (const [x, y, r] of [[-0.32, 0.06, 0.13], [-0.14, -0.05, 0.18], [0.1, -0.03, 0.19], [0.32, 0.06, 0.13], [0, 0.09, 0.14]]) {
        c.moveTo(x + r, y);
        c.arc(x, y, r, 0, TAU);
      }
    }, 0.02);
    for (let i = 0; i < 8; i++) pen.arc(deep(look, wool, 0.2), 0.014, -0.32 + i * 0.09, -0.02 + (((i * 0.755 + own[3]) % 1) - 0.5) * 0.16, 0.05, i, i + 4.4);
    pen.curve(wool, 0.02, [[0.4, 0.12], [0.5, 0.18], [0.44, 0.24], [0.56, 0.28]]);
  },
  // Birds of felt with a thread for the nest
  ({ pen, color }) => {
    const { look } = pen;
    for (const [x, y, i] of [[-0.24, 0.06, 0], [0.2, -0.1, 1]]) pen.at(x, y, 1, (bird) => {
      bird.facet(color(i + 1), [-0.12, 0], [-0.26, -0.05], [-0.24, 0.06]);
      felt(bird, color(i), (c) => c.ellipse(0, 0, 0.15, 0.09, -0.1, 0, TAU));
      bird.ball(color(i), 0.14, -0.06, 0.065, 0.06, 0, 0.016);
      bird.facet(near(look, 35, 0.66), [0.19, -0.08], [0.27, -0.05], [0.19, -0.03]);
      bird.disc(look.ink, 0.155, -0.075, 0.012);
      felt(bird, color(i + 1), shape([[-0.06, -0.03], [0.07, -0.03], [-0.06, -0.21]]));
      if (i === 0) bird.curve(color(3), 0.018, [[0.25, -0.05], [0.33, 0.06], [0.26, 0.14], [0.34, 0.22]]);
    });
  },
  // A balloon, which is a ball of wool, too
  (place) => {
    const { pen, color } = place;
    const { look } = pen;
    for (const x of [-0.1, 0.1]) pen.line(look.pale, 0.012, [x * 1.7, 0.02], [x, 0.3]);
    pen.at(0, -0.12, 0.26, (ball) => drawWool(ball, color(0)));
    const wear = wearOf(look, forkRand(() => place.own[4]), look.bg);
    pen.at(0, 0.47, 0.3, (who) => drawPerson(who, wear, posed({ hands: [[-0.27, -0.94], [0.14, -0.5]] }), { mood: 'laugh' }));
    pen.box(near(look, 33, 0.56), -0.11, 0.28, 0.22, 0.17, 0.03, 0.018);
    for (const y of [0.33, 0.39]) pen.line(deep(look, near(look, 33, 0.56), 0.3), 0.012, [-0.1, y], [0.1, y]);
  },
];

// ── The land ─────────

/** One piece of knitting from the sky down to its hem */
const PIECE = 3.1;
/** Where the hills of a piece begin */
const TOPS = [0, 0.94, 1.2, 1.66, 2.02, 2.4, 2.82];
const [PEAKS, FIELDS, WALK, HEM] = [1, 3, 4, 6];
const SLOT = 0.94;

export const knittedLandscapeHills: PatternGenerator = {
  name: 'knitted-landscape-hills',
  displayName: 'Knitted Landscape Hills',
  description: 'A landscape knitted in one piece: hills in cable stitch, fields in stripes, bobbles for trees and a river that is a dropped stitch. Needles stand like towers, sheep look at their own wool, a train carries yarn and a walker pulls at a loose thread.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const [places, order, hills, rivers] = [forkPlaces(rand), forkRand(rand), forkPlaces(rand), forkPlaces(rand)];
    const [slideX, slideY, firstColor, firstThing, firstSky, firstYarn] = rolls(order, 8);
    const stitch = getParam(options, paramDefs, 'stitchSize');
    const steep = getParam(options, paramDefs, 'landscape');
    const work = getParam(options, paramDefs, 'yarnWork');
    const look = lookOf(bg, fgColors);
    const { ink, pale, brights, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.345, 118);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [reach, depth] = [width / 2 / unit, height / 2 / unit];
    const pen = new Pen(ctx, look, unit, 0.018);
    const w = Math.max(0.074, 5 / unit) * stitch;
    const h = w * 0.8;

    const shades = look.single ? [0.55, 0.35, 0.75, 0.45, 0.65].map((level) => toned(look, brights[0], level)) : night ? brights.map((color) => toned(look, color, 0.6)) : brights;
    const color = (n: number) => shades[wrap(n + Math.floor(firstColor * 12), shades.length)];
    const leaf = [toned(look, near(look, 125, 0.4), night ? 0.46 : 0.4), toned(look, lerpColor(near(look, 125, 0.5), near(look, 60, 0.6), 0.42), night ? 0.56 : 0.54), toned(look, near(look, 155, 0.36), night ? 0.38 : 0.32)];
    const air = lerpColor(bg, near(look, 205, night ? 0.34 : 0.7), night ? 0.5 : 0.86);
    const water = near(look, 208, night ? 0.5 : 0.5);

    const pieces = Math.ceil(depth / PIECE) + 2;
    const slots = Math.ceil(reach / SLOT) + 3;
    const [cFrom, cTo] = [Math.floor((-reach - 0.1) / w - slideX), Math.ceil((reach + 0.1) / w - slideX)];
    for (let piece = -pieces; piece <= pieces; piece++) {
      const zero = (piece + slideY - 0.5) * PIECE;
      if (zero - 0.6 > depth || zero + PIECE + 0.6 < -depth) continue;
      const swing = TOPS.map((_, layer) => rolls(hills(layer, piece), 6));
      /** The ground of a hill, without the row that the walker has pulled out */
      const ground = (layer: number, x: number) => {
        const [a, b, c] = swing[layer];
        if (layer === 0) return zero - 0.12;
        const flat = layer === HEM ? 0.25 : layer === FIELDS ? 0.6 : 1;
        const high = mix(0.03, 0.34, steep) * flat;
        if (layer === PEAKS) {
          const t = (x + a * 7) / 1.55;
          const ridge = (v: number) => 1 - 2 * Math.abs(v - Math.floor(v) - 0.5);
          return zero + TOPS[layer] - (ridge(t) * 0.62 + ridge(t * 0.63 + b) * 0.38 - 0.3) * mix(0.18, 0.86, steep);
        }
        return zero + TOPS[layer] + (Math.sin(x * (1.15 + b * 0.5) + a * TAU) * 0.62 + Math.sin(x * (2.3 + c * 0.6) + b * TAU) * 0.38) * high;
      };
      const seat = (col: number, layer: number) => (col + slideX + swing[layer][3] - 0.5) * SLOT * (layer === FIELDS ? 1.15 : 1);
      // The walker has the end of a thread, and the hill gets shorter
      const walkers: number[] = [];
      for (let col = -slots; col <= slots; col++) if (wrap(col + piece, 4) === 0) walkers.push(seat(col, WALK));
      const missing = (x: number) => {
        let rows = 0;
        for (const from of walkers) {
          const t = (x - from - 0.34) / 1.15;
          if (t > 0 && t < 1) rows = Math.max(rows, Math.round(Math.min(4, 5 * Math.min(1, t * 6, (1 - t) * 2.4))));
        }
        return rows;
      };
      const edge = (layer: number, x: number) => ground(layer, x) + (layer === WALK ? missing(x) * h : 0);
      // The rivers of this piece
      const river = (col: number, y: number): [number, number] => {
        const own = rolls(rivers(col, piece), 3);
        const t = (y - zero - TOPS[2]) / (PIECE - TOPS[2]);
        return [(col + 0.5 + slideX + (own[0] - 0.5) * 0.4) * 4.3 + Math.sin(t * 5 + own[1] * TAU) * 0.3, mix(0.05, 0.17, t)];
      };
      const streams: number[] = [];
      for (let col = -Math.ceil(reach / 4.3) - 2; col <= Math.ceil(reach / 4.3) + 2; col++) if (Math.abs(river(col, zero + 2)[0]) < reach + 0.8) streams.push(col);

      /** Cables keep away from the water */
      const nearRiver = (x: number, y: number) => streams.some((col) => {
        const [rx, wide] = river(col, y);
        return Math.abs(x - rx) < wide + w * 2.6;
      });

      for (let layer = 0; layer < TOPS.length; layer++) {
        const next = layer < HEM ? (x: number) => ground(layer + 1, x) + h * 4.5 : () => zero + PIECE;
        const style = wrap(layer + piece * 2 + Math.floor(firstYarn * 4), 4);
        const main = layer === 0 ? air : layer === PEAKS ? lerpColor(near(look, 265, night ? 0.36 : 0.5), air, 0.3) : layer === HEM ? near(look, 20, night ? 0.44 : 0.46) : layer === FIELDS ? lerpColor(near(look, 48, night ? 0.6 : 0.72), leaf[1], 0.15) : leaf[wrap(layer + piece, 3)];
        const second = layer === FIELDS ? near(look, 14, night ? 0.5 : 0.5) : layer === HEM ? light(look, near(look, 45, 0.72), 0.2) : light(look, main, night ? 0.24 : 0.36);
        const place = (own: readonly number[], at: Pen, shift: number): Place => ({ pen: at, own, color: (n) => color(n + shift), leaf, ground: main, ink });

        // Needles and pullers stand behind the edge of their hill
        const things = [];
        if (layer > PEAKS && layer < HEM) for (let col = -slots; col <= slots; col++) {
          const x = seat(col, layer);
          if (Math.abs(x) > reach + 1) continue;
          const own = rolls(places(col, piece * 8 + layer), 8);
          const kind = layer === WALK && wrap(col + piece, 4) === 0 ? WALKER : layer === FIELDS && wrap(col + piece, 4) === 0 ? TRAIN : wrap(col * 3 + layer * 4 + piece * 5 + Math.floor(firstThing * THINGS.length), THINGS.length);
          // The other rows that the thread came from stay empty
          if (layer === WALK && wrap(col + piece, 4) === 1) continue;
          // A train needs its room
          if (layer === FIELDS && wrap(col + piece, 4) % 2 === 1) continue;
          things.push({ x: x + (own[0] - 0.5) * 0.16, own, kind, col });
        }
        for (const { x, own, kind, col } of things) if (kind === NEEDLES) pen.at(x, edge(layer, x) + 0.05, 1, (spot) => THINGS[NEEDLES](place(own, spot, col + layer)));

        // The yarn in the back, which shows between the stitches
        const step = w * 1.5;
        const dark = deep(look, main, night ? 0.5 : 0.34);
        const area = (c: Ctx) => {
          c.moveTo(-reach - 0.2, zero + PIECE + 0.1);
          for (let x = -reach - 0.2; x <= reach + 0.2 + step; x += step) c.lineTo(x, edge(layer, x));
          c.lineTo(reach + 0.4, zero + PIECE + 0.1);
          c.closePath();
        };
        if (layer === 0) pen.flat(dark, -reach - 0.1, zero - 0.2, reach * 2 + 0.2, TOPS[2] + 0.4);
        else pen.form(dark, area, 0.03);

        // Grass is a fringe
        if ((layer === 2 || layer === 5) && work > 0.25) for (let i = cFrom; i <= cTo; i++) {
          const x = (i + slideX) * w;
          const y = edge(layer, x);
          const lean = Math.sin(i * 2.4) * 0.3;
          const tall = (0.09 + (Math.abs(i * 0.755) % 1) * 0.07) * (0.5 + work * 0.6);
          pen.line(i % 3 === 0 ? second : main, 0.017, [x, y + 0.03], [x + lean * tall, y - tall * 0.6], [x + lean * tall * 2.2, y - tall]);
        }

        const yarn: Yarn = new Map();
        const cables: [number, number][] = [];
        const cabled = layer === 2 && work > 0.1;
        for (let i = cFrom; i <= cTo; i++) {
          const x = (i + slideX) * w;
          const top = ground(layer, x);
          const turn = Math.atan(((ground(layer, x + w) - ground(layer, x - w)) / (2 * w)) * 0.8);
          const skip = layer === WALK ? missing(x) : 0;
          const last = Math.min(next(x), depth + h);
          const patch = Math.floor((x + swing[layer][4] * 3) / 1.24);
          // Six stitches make a cable, two more lie between it and the next one
          const braid = wrap(i, 8);
          const isCable = cabled && braid < 6;
          if (isCable && braid === 3) cables.push([x - w * 0.5, top]);
          for (let j = skip; ; j++) {
            const y = top + (j + 0.5) * h;
            if (y > last) break;
            if (y < -depth - h) continue;
            if (layer > PEAKS && streams.some((col) => {
              const [rx, wide] = river(col, y);
              return Math.abs(x - rx) < wide;
            })) continue;
            let tone = main;
            let kind = KNIT;
            if (layer === 0) {
              // The sky gets paler towards the land, one row after the other
              const t = (j * h) / 1.1 + (((i * 7 + j * 3) % 5) / 5) * 0.12;
              tone = t > 0.78 ? lerpColor(air, pale, night ? 0.16 : 0.5) : t > 0.45 ? lerpColor(air, pale, night ? 0.08 : 0.24) : air;
            } else if (layer === PEAKS) {
              if (j < 2 + (i % 3 === 0 ? 1 : 0) + Math.round(Math.max(0, zero + TOPS[1] - 0.2 - top) * 12)) tone = lerpColor(pale, air, 0.12);
              else if (work > 0.15 && wrap(i, 4) > 1) kind = PURL;
            } else if (layer === FIELDS) {
              const ways = wrap(patch, 4);
              if (ways === 0) tone = Math.floor(j / 2) % 2 ? second : main;
              else if (ways === 1) tone = wrap(i, 4) < 2 ? leaf[0] : leaf[1];
              else if (ways === 2) tone = (Math.floor(j / 2) + Math.floor(i / 2)) % 2 ? main : light(look, main, 0.5);
              else tone = j % 3 === 0 ? near(look, 340, 0.5) : j % 3 === 1 ? leaf[1] : leaf[0];
            } else if (layer === HEM) {
              tone = j > 2 && j < 5 ? second : main;
              kind = wrap(i, 4) < 2 ? KNIT : PURL;
            } else if (cabled) {
              if (!isCable) kind = PURL;
              else if (!nearRiver(x - (braid - 2.5) * w, y)) continue;
            } else if (work > 0.3) {
              // Patterns in two colours, rows of purl, or moss stitch
              if (style === 0) {
                const [a, b] = [wrap(i, 8), wrap(j, 9)];
                if (Math.abs(a - 4) + Math.abs(b - 4) === 3 || (a === 4 && b === 4)) tone = second;
              } else if (style === 1) kind = wrap(j, 6) > 3 ? PURL : KNIT;
              else if (style === 2) {
                if ((wrap(j, 5) === 1 && i % 2 === 0) || wrap(j, 10) === 4) tone = second;
              } else kind = (i + j) % 2 ? PURL : KNIT;
            }
            addStitch(yarn, tone, x, y, turn, kind);
          }
        }
        knit(ctx, look, yarn, w, h);

        // Cables run down the hill
        for (const [x, top] of cables) {
          const last = Math.min(next(x), depth + 0.2);
          const long = h * 1.9;
          for (let k = 0; ; k++) {
            const y = top + (k + 0.9) * long;
            if (y - long > last) break;
            if (y < -depth - long || nearRiver(x, y)) continue;
            const side = k % 2 ? 1 : -1;
            pen.at(x + side * w * 0.95, y, 1, (rope) => {
              rope.form(main, (c) => c.ellipse(0, 0, w * 1.45, h * 2.5, side * 0.72, 0, TAU), 0.022);
              rope.clip((c) => c.ellipse(0, 0, w * 1.45, h * 2.5, side * 0.72, 0, TAU), () => {
                const small: Yarn = new Map();
                for (let a = -2; a <= 1; a++) for (let b = -3; b <= 3; b++) {
                  const [u, v] = [(a + 0.5) * w * 0.86, b * h * 0.92];
                  const [cos, sin] = [Math.cos(side * 0.72), Math.sin(side * 0.72)];
                  addStitch(small, second, u * cos - v * sin, u * sin + v * cos, side * 0.72, KNIT);
                }
                rope.disc(dark, 0, 0, w * 3, h * 3);
                knit(ctx, look, small, w * 0.9, h * 0.95);
              });
            });
          }
        }

        // The river: where a stitch was dropped only the rungs are left
        if (layer > PEAKS) for (const col of streams) {
          const from = ground(layer, river(col, zero + TOPS[layer])[0]);
          const until = zero + PIECE;
          const banks = (side: number) => {
            const line: Dot[] = [];
            for (let y = from; y <= until + 0.06; y += 0.09) {
              const [rx, wide] = river(col, y);
              line.push([rx + side * (wide + w * 0.15), y]);
            }
            return line;
          };
          const [left, right] = [banks(-1), banks(1).reverse()];
          pen.clip((c) => {
            c.rect(-reach - 0.1, zero, 0, 0);
            area(c);
          }, () => {
            pen.poly(water, [...left, ...right], 0);
            for (let y = from - h; y < until; y += h * 0.98) {
              const [rx, wide] = river(col, y);
              pen.curve(light(look, water, 0.55), h * 0.2, [[rx - wide - w * 0.2, y], [rx - wide * 0.3, y + h * 0.42], [rx + wide * 0.4, y + h * 0.36], [rx + wide + w * 0.2, y]]);
            }
          });
        }
        if (layer === 5) for (const col of streams) {
          const y = zero + TOPS[5] + 0.3;
          const [rx] = river(col, y);
          pen.at(rx, y, 1, (boat) => {
            boat.line(near(look, 28, 0.3), 0.02, [0, 0], [0, -0.3]);
            felt(boat, pale, shape([[0.015, -0.29], [0.16, -0.05], [0.015, -0.05]]), color(0));
            felt(boat, color(col), shape([[-0.17, -0.03], [0.18, -0.03], [0.11, 0.08], [-0.11, 0.08]]));
          }, -0.06);
        }

        // Loops that wait to be picked up, along the row that is gone
        if (layer === WALK) {
          for (let i = cFrom; i <= cTo; i++) {
            const x = (i + slideX) * w;
            if (missing(x) > 0) pen.arc(second, 0.018, x, edge(layer, x) - h * 0.1, w * 0.36, Math.PI * 0.9, Math.PI * 2.1);
          }
          for (const from of walkers) {
            if (Math.abs(from) > reach + 1.6) continue;
            const end = from + 0.34 + 1.05;
            const line: Dot[] = [[from + 0.13, ground(layer, from) - 0.25]];
            for (const t of [0.25, 0.5, 0.75, 1]) line.push([mix(from + 0.2, end, t), ground(layer, mix(from + 0.2, end, t)) - 0.12 - Math.sin(t * Math.PI) * 0.16 + (t === 1 ? 0.16 : 0)]);
            pen.curve(deep(look, second, 0.5), 0.04, line);
            pen.curve(second, 0.026, line);
          }
        }
        // The piece above ends in a crocheted edge
        if (layer === 0) {
          const [lace, r] = [near(look, 20, night ? 0.44 : 0.46), 0.15];
          const from = Math.floor((-reach - 0.2) / (r * 2) - slideX);
          for (let i = from; (i + slideX) * r * 2 < reach + 0.4; i++) {
            const x = (i + slideX) * r * 2;
            pen.form(lace, (c) => {
              c.moveTo(x - r, zero - 0.2);
              c.lineTo(x - r, zero - 0.1);
              c.arc(x, zero - 0.1, r, Math.PI, 0, true);
              c.lineTo(x + r, zero - 0.2);
              c.closePath();
            });
            pen.arc(light(look, near(look, 45, 0.72), 0.2), 0.024, x, zero - 0.1, r * 0.66, 0.1, Math.PI - 0.1);
            pen.disc(deep(look, lace, 0.4), x, zero - 0.09, 0.03);
          }
        }

        // Who lives here
        if (layer === 0) for (let col = -slots; col <= slots; col++) {
          const own = rolls(places(col, piece * 8), 8);
          const x = (col + slideX + (own[0] - 0.5) * 0.3) * 1.2;
          if (Math.abs(x) > reach + 0.7) continue;
          const kind = wrap(col + piece * 2 + Math.floor(firstSky * SKY.length), SKY.length);
          pen.at(x, zero + 0.4 + (own[1] - 0.5) * 0.22, kind === 0 ? 1.05 : 0.94, (spot) => SKY[kind](place(own, spot, col)));
        }
        for (const { x, own, kind, col } of things) {
          const y = edge(layer, x) + 0.05;
          const spot = (draw: (at: Pen) => void, size = 1, tilt = 0) => pen.at(x, y, size, draw, tilt);
          if (kind === TRAIN) spot((at) => drawTrain(place(own, at, col)), 0.92, Math.atan((ground(layer, x + 0.3) - ground(layer, x - 0.3)) / 0.6));
          else if (kind === WALKER) pen.at(seat(col, WALK), ground(layer, seat(col, WALK)) + 0.05, 1, (at) => person(place(own, at, col), 0, 0.5, { hip: [-0.1, -0.44], neck: [-0.18, -0.74], hands: [[0.2, -0.62], [0.24, -0.56]], feet: [[-0.1, 0], [0.16, 0]], face: 0.8, legs: [-1, -1] }, { mood: 'open' }));
          else if (kind !== NEEDLES) spot((at) => THINGS[kind](place(own, at, col + layer)), 0.96);
        }
      }
    }
    ctx.restore();
  },
};
