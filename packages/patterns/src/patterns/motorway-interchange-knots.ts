import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'roadWidth', label: 'Road Width', min: 0.75, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'interlace', label: 'Interlace (plain crossing to full knot)', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'traffic', label: 'Traffic (Sunday morning to holiday start)', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.75 }),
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

// ── The knots. A plot reaches from -1 to 1, and its roads leave in the middle of each side. ─────────

interface Strand {
  points: readonly Dot[];
  ring?: boolean;
}
const turned = (points: readonly Dot[]): Dot[] => points.map(([x, y]) => [-y, x]);
const circle = (x: number, y: number, r: number): Strand => ({ ring: true, points: Array.from({ length: 12 }, (_, i) => polar(r, (i / 12) * TAU + 0.2, x, y)) });
const ACROSS: readonly Dot[] = [[-1, 0], [-0.6, 0], [0, 0], [0.6, 0], [1, 0]];
const PINWHEEL: readonly Dot[] = [[-1, 0], [-0.75, 0.06], [-0.6, 0.3], [-0.36, 0.6], [0.02, 0.6], [0.22, 0.3], [0, 0], [-0.22, -0.3], [-0.02, -0.6], [0.36, -0.6], [0.6, -0.3], [0.75, -0.06], [1, 0]];
/** From a plain crossing to the ones that nobody has ever left */
const KNOTS: readonly (readonly Strand[])[] = [
  // Two roads and a slip road round them
  [{ points: ACROSS }, { points: turned(ACROSS) }, circle(0, 0, 0.52)],
  // One road takes a turn round the other
  [{ points: [[-1, 0], [-0.72, 0.04], [-0.42, 0.42], [0.1, 0.56], [0.52, 0.32], [0.52, -0.2], [0.12, -0.5], [-0.38, -0.42], [-0.5, -0.02], [-0.12, 0.08], [0.4, 0.04], [0.76, 0], [1, 0]] }, { points: turned(ACROSS) }],
  // Two rings linked like a chain
  [{ points: ACROSS }, { points: turned(ACROSS) }, circle(-0.2, -0.2, 0.595), circle(0.2, 0.2, 0.595)],
  // A loop in every corner
  [{ points: ACROSS }, { points: turned(ACROSS) }, { ring: true, points: [1, 2, 3, 0].flatMap((q) => ([[0, -0.4], [0.36, -0.38], [0.68, -0.4], [0.86, -0.58], [0.8, -0.8], [0.58, -0.86], [0.4, -0.68], [0.38, -0.36]] as Dot[]).map((dot) => [...Array(q + 3)].reduce<Dot>(([x, y]) => [-y, x], dot))) }],
  // A pinwheel round a ring
  [{ points: PINWHEEL }, { points: turned(PINWHEEL) }, circle(0, 0, 0.4)],
  // A pretzel with a road through it
  [{ points: [[-1, 0], [-0.7, 0], [-0.36, -0.26], [0.02, -0.56], [0.44, -0.66], [0.68, -0.34], [0.42, 0.06], [0, 0.18], [-0.42, 0.06], [-0.68, -0.34], [-0.44, -0.66], [-0.02, -0.56], [0.36, -0.26], [0.7, 0], [1, 0]] }, { points: [[0, -1], [-0.14, -0.8], [-0.27, -0.64], [-0.29, -0.45], [-0.24, -0.1], [-0.16, 0.3], [-0.06, 0.65], [0, 1]] }],
  // Two curls that hold each other
  [{ points: [[-1, 0], [-0.7, -0.02], [-0.3, -0.36], [0.16, -0.62], [0.58, -0.46], [0.58, -0.02], [0.14, 0.2], [-0.3, 0.02], [-0.62, 0.32], [-0.4, 0.66], [0.08, 0.6], [0.5, 0.3], [0.74, 0.03], [1, 0]] }, { points: turned(ACROSS) }],
];

/** A road as many short pieces, with the way that lies behind each of them */
interface Road {
  dots: readonly Dot[];
  run: readonly number[];
  long: number;
  ring: boolean;
}
const layRoad = ({ points, ring }: Strand): Road => {
  // Every road leaves its plot straight, so that it goes on in the next one
  const [first, last] = [points[0], points[points.length - 1]];
  const straight = ([x, y]: Dot, by: number): Dot => [x * by, y * by];
  const loop = ring ? [last, ...points, first, points[1]] : [first, straight(first, 0.96), straight(first, 0.9), ...points.slice(1, -1), straight(last, 0.9), straight(last, 0.96), last];
  const steps = 14;
  let dots = sampleLimb(loop, [0], steps).map(([x, y]): Dot => [x, y]);
  if (ring) dots = dots.slice(steps, dots.length - steps);
  const run = [0];
  for (let i = 1; i < dots.length; i++) run.push(run[i - 1] + Math.hypot(dots[i][0] - dots[i - 1][0], dots[i][1] - dots[i - 1][1]));
  return { dots, run, long: run[run.length - 1], ring: ring === true };
};
interface Crossing {
  over: number;
  /** How far along the upper road */
  at: number;
  /** How much of the upper road is a bridge, in road widths */
  reach: number;
}
interface Knot {
  roads: readonly Road[];
  crossings: readonly Crossing[];
}
/** Finds where roads meet and sends every road over and under in turn */
function tie(strands: readonly Strand[]): Knot {
  const roads = strands.map(layRoad);
  const met: { a: number; b: number; atA: number; atB: number; reach: number }[] = [];
  roads.forEach((first, a) => roads.slice(a).forEach((second, k) => {
    const b = a + k;
    for (let i = 1; i < first.dots.length; i++) for (let j = a === b ? i + 6 : 1; j < second.dots.length; j++) {
      const [p, q, r, s] = [first.dots[i - 1], first.dots[i], second.dots[j - 1], second.dots[j]];
      const [ux, uy, vx, vy] = [q[0] - p[0], q[1] - p[1], s[0] - r[0], s[1] - r[1]];
      const cross = ux * vy - uy * vx;
      if (Math.abs(cross) < 1e-9) continue;
      const t = ((r[0] - p[0]) * vy - (r[1] - p[1]) * vx) / cross;
      const w = ((r[0] - p[0]) * uy - (r[1] - p[1]) * ux) / cross;
      if (t < 0 || t >= 1 || w < 0 || w >= 1) continue;
      const slant = Math.abs(cross) / (Math.hypot(ux, uy) * Math.hypot(vx, vy));
      met.push({ a, b, atA: first.run[i - 1] + t * (first.run[i] - first.run[i - 1]), atB: second.run[j - 1] + w * (second.run[j] - second.run[j - 1]), reach: 0.62 / Math.max(0.55, slant) });
    }
  }));
  // Along each road the crossings in their order
  const stops = roads.map((_, road) => met.flatMap((m, id) => [...(m.a === road ? [{ id, first: true, at: m.atA }] : []), ...(m.b === road ? [{ id, first: false, at: m.atB }] : [])]).sort((x, y) => x.at - y.at));
  const top: (boolean | undefined)[] = met.map(() => undefined);
  const done = roads.map(() => false);
  for (let round = 0; round < roads.length; round++) {
    // Go on with a road that already meets a settled crossing
    const known = roads.findIndex((_, road) => !done[road] && stops[road].some(({ id }) => top[id] !== undefined));
    const road = known >= 0 ? known : done.indexOf(false);
    done[road] = true;
    const settled = stops[road].findIndex(({ id }) => top[id] !== undefined);
    const phase = settled < 0 ? 0 : (settled + (top[stops[road][settled].id] === stops[road][settled].first ? 0 : 1)) % 2;
    stops[road].forEach(({ id, first }, i) => {
      if (top[id] === undefined) top[id] = (i + phase) % 2 === 0 ? first : !first;
    });
  }
  return { roads, crossings: met.map((m, id) => (top[id] ? { over: m.a, at: m.atA, reach: m.reach } : { over: m.b, at: m.atB, reach: m.reach })) };
}
const TIED = KNOTS.map(tie);

/** The largest round places between the roads of a knot, away from the corners of its plot */
function clearings({ roads }: Knot, half: number): { corner: number; spots: [number, number, number][] } {
  const dots = roads.flatMap(({ dots }) => dots.filter((_, i) => i % 3 === 0));
  const corner = Math.min(0.56, ...dots.map(([x, y]) => Math.hypot(1 - Math.abs(x), 1 - Math.abs(y)) - half));
  const spots: [number, number, number][] = [];
  for (let i = 0; i <= 26; i++) for (let k = 0; k <= 26; k++) {
    const [x, y] = [mix(-0.92, 0.92, i / 26), mix(-0.92, 0.92, k / 26)];
    // Neither into the corner nor over the border, where the next plot has its own
    let room = Math.min(Math.hypot(1 - Math.abs(x), 1 - Math.abs(y)) - corner, 1 - Math.max(Math.abs(x), Math.abs(y)));
    for (const [dx, dy] of dots) room = Math.min(room, Math.hypot(x - dx, y - dy) - half);
    if (room > 0.055) spots.push([x, y, Math.min(room, 0.32)]);
  }
  const taken: [number, number, number][] = [];
  for (const spot of spots.sort((a, b) => b[2] - a[2])) {
    if (taken.length < 9 && taken.every(([x, y, r]) => Math.hypot(x - spot[0], y - spot[1]) > (r + spot[2]) * 1.15)) taken.push(spot);
  }
  return { corner, spots: taken };
}

/** A place on a road and the direction it has there */
function along({ dots, run, long, ring }: Road, at: number): [number, number, number] {
  const way = ring ? ((at % long) + long) % long : Math.max(0, Math.min(long, at));
  let i = 1;
  while (i < run.length - 1 && run[i] < way) i++;
  const t = (way - run[i - 1]) / Math.max(1e-6, run[i] - run[i - 1]);
  const [a, b] = [dots[i - 1], dots[i]];
  return [mix(a[0], b[0], t), mix(a[1], b[1], t), Math.atan2(b[1] - a[1], b[0] - a[0])];
}
/** The piece of a road between two places */
const stretch = (road: Road, from: number, to: number): Dot[] => {
  const steps = 10;
  return Array.from({ length: steps + 1 }, (_, i) => {
    const [x, y] = along(road, mix(from, to, i / steps));
    return [x, y];
  });
};

interface Place {
  pen: Pen;
  own: readonly number[];
  color: (index: number) => string;
  leaf: readonly string[];
  meadow: string;
  /** Colours of what stands on the meadow */
  wool: string;
  dark: string;
}

// ── Vehicles from above, one unit long, they drive to the right ─────────

const wheels = (pen: Pen, spots: readonly number[], w = 0.25) => {
  for (const x of spots) for (const side of [-1, 1]) pen.flat(pen.look.ink, x - 0.07, side * w - 0.05, 0.14, 0.1, 0.03);
};
const glass = (pen: Pen, x: number, w = 0.32, long = 0.12) => pen.flat(lerpColor(pen.look.ink, near(pen.look, 205, 0.7), 0.45), x, -w / 2, long, w, 0.03);
const lamps = (pen: Pen, x: number, w = 0.19) => {
  for (const side of [-1, 1]) pen.disc(lerpColor(pen.look.pale, near(pen.look, 50, 0.9), 0.5), x, side * w, 0.035, 0.05);
};
type Vehicle = (place: Place, main: string, trim: string) => void;
const cab = (pen: Pen, color: string) => {
  pen.box(color, 0.26, -0.23, 0.26, 0.46, [0.03, 0.09, 0.09, 0.03]);
  glass(pen, 0.38, 0.36, 0.08);
};
const VEHICLES: readonly Vehicle[] = [
  // A car
  ({ pen }, main) => {
    wheels(pen, [-0.24, 0.24]);
    pen.box(main, -0.42, -0.24, 0.84, 0.48, [0.12, 0.17, 0.17, 0.12]);
    glass(pen, 0.08);
    glass(pen, -0.33, 0.32, 0.09);
    pen.flat(light(pen.look, main, 0.3), -0.2, -0.17, 0.26, 0.34, 0.05);
    lamps(pen, 0.4, 0.16);
  },
  // A lorry with boxes
  ({ pen }, main, trim) => {
    wheels(pen, [-0.38, -0.2, 0.36], 0.26);
    cab(pen, trim);
    pen.box(main, -0.56, -0.26, 0.78, 0.52, 0.03);
    for (const x of [-0.4, -0.24, -0.08, 0.08]) pen.line(deep(pen.look, main, 0.25), 0.035, [x, -0.2], [x, 0.2]);
  },
  // The wedding party
  ({ pen, color }, main) => {
    const { look } = pen;
    wheels(pen, [-0.36, 0.36], 0.28);
    cab(pen, look.pale);
    pen.box(lerpColor(look.pale, main, 0.2), -0.6, -0.29, 0.84, 0.58, 0.05);
    for (let i = 0; i < 7; i++) for (const side of [-1, 1]) pen.disc(color(i), -0.54 + i * 0.12, side * 0.28, 0.055);
    for (const [x, y, i] of [[-0.44, -0.1, 0], [-0.42, 0.12, 1], [0.08, -0.12, 2], [0.06, 0.12, 3]]) {
      pen.line(color(i + 1), 0.07, [x - 0.02, y - 0.1], [x + 0.04, y + 0.1]);
      pen.disc(look.hairs[i], x, y, 0.06);
    }
    pen.disc(look.pale, -0.18, -0.08, 0.12, 0.11);
    pen.disc(look.hairs[1], -0.17, -0.08, 0.055);
    pen.disc(look.ink, -0.18, 0.1, 0.09, 0.08);
    pen.disc(look.hairs[4], -0.17, 0.1, 0.055);
  },
  // A bus
  ({ pen }, main) => {
    wheels(pen, [-0.38, 0.38], 0.27);
    pen.box(main, -0.6, -0.27, 1.2, 0.54, 0.09);
    glass(pen, 0.45, 0.42, 0.09);
    for (const x of [-0.46, -0.2, 0.06]) pen.box(light(pen.look, main, 0.55), x, -0.13, 0.17, 0.26, 0.04, 0);
    pen.line(pen.look.pale, 0.035, [-0.52, -0.21], [0.4, -0.21]);
    pen.line(pen.look.pale, 0.035, [-0.52, 0.21], [0.4, 0.21]);
  },
  // A camper with a boat on the roof
  ({ pen }, main, trim) => {
    const { look } = pen;
    wheels(pen, [-0.32, 0.32], 0.26);
    pen.box(light(look, main, 0.72), -0.5, -0.26, 0.98, 0.52, 0.08);
    pen.flat(main, -0.5, -0.26, 0.14, 0.52, 0.06);
    glass(pen, 0.32, 0.4, 0.09);
    pen.form(trim, (c) => {
      c.moveTo(-0.38, -0.12);
      c.quadraticCurveTo(0.06, -0.24, 0.26, 0);
      c.quadraticCurveTo(0.06, 0.24, -0.38, 0.12);
      c.closePath();
    });
    pen.line(look.pale, 0.05, [-0.2, -0.1], [-0.2, 0.1]);
    pen.line(look.pale, 0.05, [0, -0.1], [0, 0.1]);
  },
  // A motorbike with a sidecar
  ({ pen, color }, main) => {
    const { look } = pen;
    pen.limb(look.ink, [[-0.26, -0.1], [0.26, -0.1]], [0.05, 0.05], 0);
    pen.line(look.pale, 0.04, [0.12, -0.24], [0.12, 0.04]);
    pen.ball(color(2), -0.04, -0.1, 0.13, 0.12);
    pen.disc(look.pale, 0.02, -0.1, 0.07);
    pen.ball(main, 0, 0.16, 0.2, 0.11);
    pen.disc(lerpColor(near(look, 30, 0.5), look.pale, 0.2), 0.02, 0.16, 0.07);
  },
  // A tanker
  ({ pen }, main, trim) => {
    wheels(pen, [-0.4, -0.22, 0.36], 0.26);
    cab(pen, main);
    pen.box(light(pen.look, trim, 0.4), -0.6, -0.25, 0.82, 0.5, 0.22);
    pen.line(pen.look.pale, 0.06, [-0.46, -0.1], [0.08, -0.1]);
    for (const x of [-0.36, -0.02]) pen.line(trim, 0.05, [x, -0.22], [x, 0.22]);
  },
  // A tractor with hay is why everybody waits
  ({ pen }, main) => {
    const { look } = pen;
    const hay = near(look, 45, 0.74);
    for (const side of [-1, 1]) {
      pen.box(look.ink, 0.02, side * 0.24 - 0.06, 0.26, 0.12, 0.04, 0);
      pen.box(look.ink, 0.38, side * 0.16 - 0.04, 0.12, 0.08, 0.03, 0);
    }
    pen.box(main, 0.02, -0.13, 0.5, 0.26, 0.05);
    pen.disc(hay, 0.14, 0, 0.09);
    pen.box(hay, -0.62, -0.28, 0.58, 0.56, 0.08);
    for (let i = 0; i < 7; i++) pen.line(deep(look, hay, 0.3), 0.025, [-0.56 + i * 0.075, -0.2 + ((i * 0.755) % 1) * 0.3], [-0.52 + i * 0.075, -0.08 + ((i * 0.755) % 1) * 0.3]);
  },
  // An ice cream van
  ({ pen }, main) => {
    const { look } = pen;
    wheels(pen, [-0.26, 0.26], 0.25);
    pen.box(light(look, main, 0.55), -0.42, -0.25, 0.86, 0.5, 0.08);
    glass(pen, 0.27, 0.38, 0.09);
    for (const y of [-0.17, -0.02, 0.13]) pen.flat(main, -0.38, y, 0.1, 0.09);
    pen.facet(near(look, 35, 0.62), [-0.26, -0.09], [-0.26, 0.09], [0.0, 0]);
    pen.ball(look.pale, -0.26, 0, 0.11, 0.11);
    pen.disc(near(look, 0, 0.45), -0.29, 0, 0.045);
  },
  // An open car with a dog
  ({ pen, color }, main) => {
    const { look } = pen;
    wheels(pen, [-0.26, 0.26]);
    pen.box(main, -0.44, -0.24, 0.9, 0.48, [0.14, 0.2, 0.2, 0.14]);
    pen.flat(deep(look, main, 0.5), -0.24, -0.17, 0.34, 0.34, 0.06);
    pen.line(look.pale, 0.05, [0.12, -0.17], [0.12, 0.17]);
    pen.disc(color(1), -0.08, -0.08, 0.09, 0.08);
    pen.disc(look.hairs[1], -0.06, -0.08, 0.055);
    const fur = lerpColor(near(look, 30, 0.6), look.pale, 0.2);
    pen.disc(fur, -0.04, 0.09, 0.08, 0.06);
    for (const y of [0.03, 0.15]) pen.disc(deep(look, fur, 0.4), -0.12, y, 0.06, 0.025);
    lamps(pen, 0.42, 0.15);
  },
  // A small car with too much luggage
  ({ pen, color }, main) => {
    wheels(pen, [-0.22, 0.22]);
    pen.box(main, -0.36, -0.24, 0.74, 0.48, 0.14);
    glass(pen, 0.14, 0.34, 0.09);
    pen.box(color(2), -0.3, -0.18, 0.2, 0.18, 0.02, 0.02);
    pen.box(color(3), -0.28, 0.02, 0.28, 0.15, 0.02, 0.02);
    pen.box(color(4), -0.08, -0.16, 0.16, 0.16, 0.02, 0.02);
    lamps(pen, 0.36, 0.15);
  },
];

// ── What lies inside the loops. Things have a radius of one and stand upright. ─────────

function drawTree(place: Place, x: number, y: number, size: number, kind: number) {
  const { pen, leaf } = place;
  const { look } = pen;
  pen.at(x, y, size, (tree) => {
    tree.disc(withAlpha(look.ink, 0.2), 0.16, 0.03, 0.42, 0.14);
    tree.line(deep(look, near(look, 28, 0.36), 0.1), 0.14, [0, 0], [0, -0.4]);
    const green = leaf[wrap(kind, leaf.length)];
    if (kind % 3 === 0) {
      tree.poly(green, [[0, -1.42], [0.44, -0.26], [-0.44, -0.26]], 0.045);
      tree.facet(light(look, green, 0.16), [0, -1.42], [-0.44, -0.26], [-0.1, -0.26]);
    } else {
      tree.ball(green, 0, -0.78, 0.46, kind % 3 === 1 ? 0.5 : 0.6, 0, 0.045);
      tree.disc(light(look, green, 0.2), -0.13, -0.96, 0.17, 0.15);
      if (kind % 4 === 1) for (const [fx, fy] of [[0.2, -0.86], [-0.2, -0.62], [0.12, -0.54], [0.04, -1.08]] as Dot[]) tree.disc(place.color(1), fx, fy, 0.075);
    }
  });
}
function drawSheep(pen: Pen, x: number, y: number, size: number, wool: string, back: boolean, eating = false) {
  const { look } = pen;
  pen.at(x, y, size, (sheep) => {
    sheep.disc(withAlpha(look.ink, 0.18), 0, 0.02, 0.5, 0.1);
    for (const lx of [-0.24, -0.1, 0.14, 0.27]) sheep.line(look.ink, 0.075, [lx, -0.25], [lx, 0]);
    sheep.blob(wool, [[-0.48, -0.42], [-0.34, -0.7], [-0.08, -0.72], [0.18, -0.74], [0.42, -0.6], [0.42, -0.34], [0.2, -0.2], [-0.12, -0.2], [-0.4, -0.24]], 0.05);
    const [hx, hy] = eating ? [0.56, -0.2] : [0.54, -0.62];
    sheep.ball(lerpColor(look.ink, look.pale, 0.14), hx, hy, 0.17, 0.13, eating ? 1 : 0.35, 0);
    sheep.disc(wool, hx - 0.1, hy - 0.1, 0.1, 0.07);
  }, 0, back);
}
const drawCow = (pen: Pen, x: number, y: number, size: number, back: boolean) => {
  const { look } = pen;
  pen.at(x, y, size, (cow) => {
    const coat = look.pale;
    const spot = lerpColor(look.ink, near(look, 25, 0.35), 0.4);
    for (const lx of [-0.36, -0.22, 0.2, 0.34]) cow.line(spot, 0.09, [lx, -0.3], [lx, 0]);
    cow.box(coat, -0.46, -0.74, 0.92, 0.46, 0.14, 0.05);
    cow.disc(spot, -0.2, -0.6, 0.16, 0.11);
    cow.disc(spot, 0.18, -0.46, 0.13, 0.11);
    cow.line(spot, 0.045, [-0.45, -0.66], [-0.58, -0.3]);
    cow.box(coat, 0.4, -0.94, 0.32, 0.34, 0.1, 0.05);
    cow.disc(lerpColor(near(look, 355, 0.7), look.pale, 0.2), 0.64, -0.68, 0.11, 0.08);
    cow.disc(look.ink, 0.55, -0.82, 0.035);
    cow.line(spot, 0.06, [0.42, -0.92], [0.32, -0.98]);
  }, 0, back);
};
function drawHouse(place: Place, x: number, y: number, size: number, wall: string, roof: string, barn = false) {
  const { pen } = place;
  const { look } = pen;
  pen.at(x, y, size, (house) => {
    house.poly(withAlpha(look.ink, 0.18), [[-0.4, 0], [0.62, 0], [0.86, 0.14], [-0.1, 0.14]], 0);
    house.box(wall, -0.42, -0.52, 0.84, 0.52, 0, 0.04);
    if (barn) {
      house.poly(roof, [[-0.52, -0.5], [-0.36, -0.86], [0, -1.04], [0.36, -0.86], [0.52, -0.5]], 0.04);
      house.box(look.pale, -0.2, -0.4, 0.4, 0.4, 0, 0.03);
      house.line(wall, 0.06, [-0.18, -0.38], [0.18, -0.02]);
      house.line(wall, 0.06, [0.18, -0.38], [-0.18, -0.02]);
    } else {
      house.box(roof, 0.16, -0.98, 0.14, 0.3, 0, 0.03);
      house.poly(roof, [[-0.54, -0.48], [-0.32, -0.88], [0.32, -0.88], [0.54, -0.48]], 0.04);
      house.flat(deep(look, wall, 0.55), -0.08, -0.32, 0.18, 0.32, [0.06, 0.06, 0, 0]);
      for (const wx of [-0.32, 0.2]) house.flat(lerpColor(look.pale, near(look, 50, 0.9), 0.5), wx, -0.36, 0.14, 0.16);
    }
  });
}
const blobGround = (pen: Pen, color: string, r: number, seed: number, flat = 1) =>
  pen.blob(color, Array.from({ length: 9 }, (_, i): Dot => {
    const [x, y] = polar(r * (0.9 + (((i * 0.755 + seed) % 1) - 0.5) * 0.24), (i / 9) * TAU);
    return [x, y * flat];
  }), 0);

const SIGHTS: readonly ((place: Place) => void)[] = [
  // The farm in the middle
  (place) => {
    const { pen, color, own } = place;
    const { look } = pen;
    blobGround(pen, lerpColor(place.meadow, near(look, 42, 0.76), 0.5), 0.96, own[3]);
    pen.box(light(look, color(2), 0.5), -0.76, -0.62, 0.28, 0.66, [0.14, 0.14, 0, 0], 0.03);
    drawHouse(place, -0.2, 0.06, 0.86, near(look, 4, 0.42), light(look, near(look, 4, 0.42), 0.5), true);
    drawHouse(place, 0.52, -0.02, 0.6, look.pale, color(1));
    drawCow(pen, 0.34, 0.6, 0.52, own[4] < 0.5);
    drawTree(place, -0.62, 0.62, 0.5, 1);
    for (const x of [-0.3, -0.16, -0.02]) pen.line(look.pale, 0.035, [x, 0.36], [x, 0.56]);
    pen.line(look.pale, 0.03, [-0.36, 0.44], [0.04, 0.44]);
  },
  // A pond
  ({ pen, own, leaf, color }) => {
    const { look } = pen;
    const water = toned(look, near(look, 205, 0.6), look.night ? 0.44 : 0.62);
    blobGround(pen, lerpColor(look.pale, near(look, 45, 0.8), 0.5), 0.98, own[3]);
    blobGround(pen, water, 0.86, own[3]);
    for (const [x, y] of [[-0.4, -0.3], [0.3, 0.42], [0.42, -0.42]] as Dot[]) pen.arc(light(look, water, 0.4), 0.035, x, y, 0.16, 0.15 * Math.PI, 0.85 * Math.PI);
    pen.form(color(0), (c) => {
      c.moveTo(-0.4, -0.02);
      c.lineTo(0.3, -0.02);
      c.quadraticCurveTo(0.24, 0.2, 0.06, 0.2);
      c.lineTo(-0.2, 0.2);
      c.quadraticCurveTo(-0.36, 0.18, -0.4, -0.02);
    }, 0.035);
    pen.line(look.ink, 0.04, [-0.06, 0], [-0.06, -0.64]);
    pen.poly(look.pale, [[-0.02, -0.62], [0.32, -0.12], [-0.02, -0.12]], 0.03);
    pen.poly(color(1), [[-0.1, -0.56], [-0.32, -0.12], [-0.1, -0.12]], 0.03);
    for (const [x, y] of [[0.5, 0.2], [0.34, 0.6], [-0.5, 0.46]] as Dot[]) {
      pen.disc(look.pale, x, y, 0.11, 0.07);
      pen.disc(look.pale, x + 0.09, y - 0.08, 0.05);
      pen.facet(near(look, 35, 0.6), [x + 0.13, y - 0.1], [x + 0.2, y - 0.07], [x + 0.13, y - 0.05]);
    }
    for (const x of [-0.74, -0.66, -0.58]) pen.line(deep(look, leaf[0], 0.2), 0.05, [x, 0.12], [x + 0.03, -0.24 + (x + 0.7)]);
  },
  // Sheep
  (place) => {
    const { pen, own, leaf, wool } = place;
    blobGround(pen, light(pen.look, leaf[1], 0.24), 0.96, own[3]);
    const flock: Dot[] = [[-0.42, -0.4], [0.34, -0.5], [0.0, -0.02], [-0.56, 0.24], [0.52, 0.2], [0.02, 0.62]];
    flock.forEach(([x, y], i) => drawSheep(pen, x, y, 0.5, i === 3 ? place.dark : wool, i % 2 === 0, i % 3 === 1));
    drawTree(place, 0.72, -0.06, 0.5, 2);
  },
  // This driver took the wrong lane in spring. By now there are tomatoes
  (place) => {
    const { pen, own, color, leaf } = place;
    const { look } = pen;
    blobGround(pen, light(look, leaf[0], 0.2), 0.96, own[3]);
    pen.at(-0.36, -0.42, 0.8, (car) => VEHICLES[10]({ ...place, pen: car }, color(0), color(1)), -0.3);
    const post = deep(look, near(look, 28, 0.4), 0.2);
    pen.line(post, 0.05, [0.04, -0.2], [0.04, -0.76]);
    pen.line(post, 0.05, [0.8, -0.1], [0.8, -0.66]);
    pen.curve(look.pale, 0.025, [[0.04, -0.72], [0.42, -0.6], [0.8, -0.62]]);
    pen.box(color(2), 0.14, -0.68, 0.2, 0.26, 0.02, 0.025);
    pen.poly(look.pale, [[0.42, -0.62], [0.62, -0.62], [0.62, -0.3], [0.54, -0.3], [0.52, -0.46], [0.5, -0.3], [0.42, -0.3]], 0.025);
    for (let i = 0; i < 4; i++) {
      const [x, y] = [-0.68 + i * 0.21, 0.36 + (i % 2) * 0.16];
      pen.line(post, 0.03, [x, y], [x, y - 0.36]);
      pen.ball(leaf[2 % leaf.length], x, y - 0.2, 0.1, 0.15, 0, 0.02);
      for (const [dx, dy] of [[-0.04, -0.26], [0.05, -0.18], [-0.02, -0.12]] as Dot[]) pen.disc(near(look, 4, 0.45), x + dx, y + dy, 0.034);
    }
    const wear = wearOf(look, forkRand(() => own[5]), place.meadow);
    pen.at(0.5, 0.62, 0.86, (who) => {
      who.poly(color(3), [[-0.34, -0.5], [-0.26, -0.54], [-0.06, -0.12], [0.22, -0.12], [0.22, -0.06], [-0.1, -0.05]], 0.02);
      drawPerson(who, { ...wear, cut: 'trousers', child: false }, posed({ hip: [-0.04, -0.16], neck: [-0.22, -0.46], feet: [[0.36, 0], [0.4, 0.02]], hands: [[0.02, -0.3], [0.04, -0.28]], face: 0.6, legs: [-1, -1] }), { mood: 'closed' });
    });
  },
  // A ploughed field and a scarecrow
  (place) => {
    const { pen, own, color } = place;
    const { look } = pen;
    const soil = lerpColor(near(look, 28, look.night ? 0.32 : 0.52), place.meadow, 0.2);
    pen.at(0, 0, 1, (field) => {
      const trace = (c: Ctx) => c.roundRect(-0.76, -0.62, 1.52, 1.24, 0.12);
      field.form(soil, trace, 0);
      field.clip(trace, () => {
        for (let i = 0; i < 8; i++) field.line(i % 2 ? deep(look, soil, 0.18) : light(look, place.leaf[1], 0.1), 0.075, [-0.9, -0.55 + i * 0.16], [0.9, -0.55 + i * 0.16]);
      });
    }, (own[3] - 0.5) * 0.5);
    pen.line(deep(look, near(look, 28, 0.4), 0.2), 0.07, [0, 0.36], [0, -0.5]);
    pen.line(deep(look, near(look, 28, 0.4), 0.2), 0.06, [-0.42, -0.26], [0.42, -0.26]);
    pen.poly(color(0), [[-0.36, -0.36], [0.36, -0.36], [0.36, -0.18], [0.16, -0.18], [0.2, 0.14], [-0.2, 0.14], [-0.16, -0.18], [-0.36, -0.18]], 0.03);
    pen.ball(near(look, 45, 0.78), 0, -0.52, 0.16, 0.16, 0, 0.03);
    pen.ball(color(1), 0, -0.64, 0.28, 0.06, 0, 0.03);
    pen.box(color(1), -0.14, -0.84, 0.28, 0.2, 0.05, 0.03);
    pen.at(0.4, -0.27, 0.3, (bird) => {
      bird.ball(look.ink, 0, -0.3, 0.34, 0.24, -0.3, 0);
      bird.disc(look.ink, 0.28, -0.56, 0.17);
      bird.facet(near(look, 40, 0.65), [0.4, -0.62], [0.66, -0.52], [0.4, -0.48]);
    });
  },
  // A wood with a tent
  (place) => {
    const { pen, own, color } = place;
    const { look } = pen;
    blobGround(pen, light(look, place.leaf[0], 0.1), 0.96, own[3]);
    const first = Math.floor(own[4] * 6);
    ([[-0.52, -0.24], [0.02, -0.36], [0.52, -0.2], [-0.7, 0.24]] as Dot[]).forEach(([x, y], i) => drawTree(place, x, y, 0.6, first + i));
    pen.poly(color(0), [[-0.2, 0.5], [0.16, -0.06], [0.54, 0.5]], 0.03);
    pen.facet(deep(look, color(0), 0.6), [0.04, 0.5], [0.16, 0.04], [0.28, 0.5]);
    drawTree(place, 0.72, 0.46, 0.5, first + 5);
  },
  // Lunch with a view
  (place) => {
    const { pen, own, color, leaf } = place;
    const { look } = pen;
    blobGround(pen, light(look, leaf[1], 0.16), 0.96, own[3]);
    pen.poly(look.pale, [[-0.6, 0.12], [0.44, 0.02], [0.66, 0.5], [-0.42, 0.62]], 0.03);
    for (const t of [0.25, 0.5, 0.75]) pen.line(color(0), 0.05, [mix(-0.6, 0.44, t), mix(0.12, 0.02, t)], [mix(-0.42, 0.66, t), mix(0.62, 0.5, t)]);
    pen.line(color(0), 0.05, [-0.51, 0.37], [0.55, 0.26]);
    [-0.3, 0.34].forEach((x, i) => {
      const wear = wearOf(look, forkRand(() => own[5 + i]), place.meadow);
      pen.at(x, 0.34, 0.92, (who) => drawPerson(who, { ...wear, cut: 'trousers' }, posed({ hip: [0, -0.1], neck: [0, -0.42], feet: [[0.26, 0.02], [0.3, 0.04]], hands: [[0.2, -0.24], [0.16, -0.46]], face: 0.8, legs: [-1, -1] }), { mood: i ? 'laugh' : 'smile' }), 0, i === 1);
    });
    pen.box(near(look, 35, 0.6), -0.12, 0.2, 0.24, 0.2, 0.03, 0.025);
    drawTree(place, 0.0, -0.3, 0.72, 5);
  },
  // A windmill
  (place) => {
    const { pen, own, color, leaf } = place;
    const { look } = pen;
    blobGround(pen, light(look, leaf[2 % leaf.length], 0.24), 0.96, own[3]);
    pen.poly(look.pale, [[-0.26, 0.58], [-0.17, -0.3], [0.17, -0.3], [0.26, 0.58]], 0.03);
    pen.form(color(0), (c) => c.ellipse(0, -0.28, 0.21, 0.24, 0, Math.PI, TAU), 0.03);
    pen.flat(deep(look, color(0), 0.4), -0.07, 0.34, 0.14, 0.24, [0.07, 0.07, 0, 0]);
    for (let i = 0; i < 4; i++) pen.at(0, -0.34, 1, (sail) => {
      sail.line(look.ink, 0.04, [0, 0], [0.62, 0]);
      sail.box(color(1), 0.16, 0.01, 0.44, 0.14, 0.01, 0.025);
    }, i * (Math.PI / 2) + own[6]);
    pen.disc(look.ink, 0, -0.34, 0.055);
    for (let i = 0; i < 10; i++) {
      const [x, y] = [-0.72 + ((i * 0.755 + own[7]) % 1) * 1.44, 0.4 + ((i * 0.57) % 1) * 0.36];
      if (Math.abs(x) > 0.3) pen.disc(color(i % 3), x, y, 0.06);
    }
  },
];
/** For the small gaps */
const TRIFLES: readonly ((place: Place) => void)[] = [
  (place) => drawTree(place, 0, 0.7, 1.16, Math.floor(place.own[3] * 6)),
  ({ pen, wool, own }) => drawSheep(pen, -0.06, 0.6, 1.25, wool, own[3] < 0.5),
  ({ pen }) => {
    const hay = near(pen.look, 45, 0.74);
    pen.disc(withAlpha(pen.look.ink, 0.18), 0.1, 0.5, 0.7, 0.2);
    pen.form(hay, (c) => c.ellipse(0, 0.5, 0.62, 1, 0, Math.PI, TAU), 0.07);
    for (const x of [-0.3, 0, 0.3]) pen.line(deep(pen.look, hay, 0.3), 0.06, [x, 0.36], [x * 0.6, -0.2]);
  },
  (place) => {
    drawTree(place, -0.36, 0.44, 0.84, 1 + Math.floor(place.own[3] * 5));
    drawTree(place, 0.34, 0.74, 0.8, Math.floor(place.own[4] * 5));
  },
];

export const motorwayInterchangeKnots: PatternGenerator = {
  name: 'motorway-interchange-knots',
  displayName: 'Motorway Interchange Knots',
  description: 'Motorway crossings that have grown into knots: broad roads go over and under each other in loops and rings, with cars, buses and a wedding party on a lorry. Farms, ponds and picnics lie inside the loops, and sheep have a bridge of their own.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const [places, order, corners, edges] = [forkPlaces(rand), forkRand(rand), forkPlaces(rand), forkPlaces(rand)];
    const [slideX, slideY, firstColor, firstKnot, firstSight, firstVehicle, slant] = rolls(order, 8);
    const wide = getParam(options, paramDefs, 'roadWidth') * 0.225;
    const interlace = getParam(options, paramDefs, 'interlace');
    const traffic = getParam(options, paramDefs, 'traffic');
    const look = lookOf(bg, fgColors);
    const { ink, pale, brights, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.345, 96);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const turn = (slant - 0.5) * 0.5;
    ctx.rotate(turn);
    const reach = (Math.abs(Math.cos(turn)) * width + Math.abs(Math.sin(turn)) * height) / 2 / unit;
    const depth = (Math.abs(Math.sin(turn)) * width + Math.abs(Math.cos(turn)) * height) / 2 / unit;
    const pen = new Pen(ctx, look, unit, 0.012);

    const shades = look.single ? [0.55, 0.35, 0.75, 0.45, 0.65].map((level) => toned(look, brights[0], level)) : brights;
    const color = (n: number) => shades[wrap(n + Math.floor(firstColor * 12), shades.length)];
    const green = near(look, 110, night ? 0.36 : 0.62);
    const meadow = lerpColor(bg, green, night ? 0.4 : 0.5);
    const leaf = [toned(look, green, night ? 0.42 : 0.42), toned(look, near(look, 90, 0.5), night ? 0.5 : 0.52), toned(look, near(look, 150, 0.5), night ? 0.36 : 0.36)];
    const place = (own: readonly number[], at: Pen, shift: number): Place => ({ pen: at, own, color: (n) => color(n + shift), leaf, meadow, wool: lerpColor(pale, near(look, 45, 0.8), 0.14), dark: lerpColor(ink, pale, 0.24) });
    /** Tar, tinted in another colour for every road */
    const tar = (n: number) => (look.single ? toned(look, brights[0], night ? [0.5, 0.62, 0.4][wrap(n, 3)] : [0.16, 0.28, 0.08][wrap(n, 3)]) : lerpColor(lerpColor(ink, pale, night ? 0.44 : 0.16), color(n), night ? 0.42 : 0.4));
    const rail = night ? lerpColor(pale, bg, 0.12) : pale;

    // ── The land: fields between the roads ─────────
    pen.flat(meadow, -reach, -depth, reach * 2, depth * 2);
    const [cols, rows] = [Math.ceil(reach / 2) + 2, Math.ceil(depth / 2) + 2];
    const xOf = (col: number) => (col + slideX) * 2;
    const yOf = (row: number) => (row + slideY) * 2;
    const each = (more: number, draw: (col: number, row: number, x: number, y: number) => void) => {
      for (let row = -rows; row <= rows; row++) for (let col = -cols; col <= cols; col++) {
        const [x, y] = [xOf(col), yOf(row)];
        if (Math.abs(x) > reach + more || Math.abs(y) > depth + more) continue;
        // The land lies askew, so look at the frame itself, too
        const [sx, sy] = [x * Math.cos(turn) - y * Math.sin(turn), x * Math.sin(turn) + y * Math.cos(turn)];
        if (Math.abs(sx) < width / 2 / unit + more * 1.3 && Math.abs(sy) < height / 2 / unit + more * 1.3) draw(col, row, x, y);
      }
    };
    each(2.05, (col, row, x, y) => {
      const own = rolls(corners(col, row), 6);
      const soils = [lerpColor(meadow, near(look, 48, 0.76), 0.42), lerpColor(meadow, leaf[2], 0.34), lerpColor(meadow, near(look, 28, 0.6), 0.34), lerpColor(meadow, pale, night ? 0.08 : 0.24), meadow];
      const kind = wrap(col * 2 + row + Math.floor(firstKnot * 5), 5);
      const soil = soils[kind];
      const line = kind % 2 ? light(look, soil, night ? 0.09 : 0.22) : deep(look, soil, night ? 0.22 : 0.1);
      const field = (c: Ctx) => c.rect(x, y, 2, 2);
      pen.form(soil, field, 0);
      pen.clip(field, () => {
        if (kind === 0 || kind === 2) for (let i = 0; i < 22; i++) pen.line(line, 0.03, own[1] < 0.5 ? [x + i * 0.1, y] : [x, y + i * 0.1], own[1] < 0.5 ? [x + i * 0.1, y + 2] : [x + 2, y + i * 0.1]);
        else if (kind === 1) for (let i = 0; i < 10; i++) pen.curve(line, 0.028, [[x - 0.1, y + i * 0.22], [x + 0.5, y + i * 0.22 + 0.08], [x + 1, y + i * 0.22], [x + 1.5, y + i * 0.22 - 0.08], [x + 2.1, y + i * 0.22]]);
        else for (let i = 0; i < 64; i++) pen.disc(line, x + ((i * 0.755 + own[2]) % 1) * 2, y + ((i * 0.57 + own[3]) % 1) * 2, 0.022, 0.03);
      });
      pen.line(deep(look, meadow, night ? 0.3 : 0.24), 0.035, [x, y], [x + 2, y]);
      pen.line(deep(look, meadow, night ? 0.3 : 0.24), 0.035, [x, y], [x, y + 2]);
    });

    // ── The roads ─────────
    const choice = 1 + Math.round(interlace * (KNOTS.length - 1));
    const half = wide * 0.5;
    const rooms = TIED.slice(0, choice).map((knot) => clearings(knot, half * 1.2));
    const paint = (dots: readonly Dot[], from: number, tone: string, bridge: boolean) => {
      const trace = (c: Ctx) => {
        for (const dot of dots) c.lineTo(...dot);
      };
      const stroke = (paintColor: string, w: number, dash?: number[]) => {
        ctx.beginPath();
        trace(ctx);
        ctx.lineCap = 'butt';
        ctx.lineJoin = 'round';
        ctx.lineWidth = w;
        ctx.strokeStyle = paintColor;
        if (dash) {
          ctx.setLineDash(dash);
          ctx.lineDashOffset = from;
        }
        ctx.stroke();
        ctx.setLineDash([]);
      };
      if (bridge) {
        stroke(withAlpha(ink, 0.2), wide * 1.62);
        stroke(withAlpha(ink, 0.26), wide * 1.4);
      } else stroke(withAlpha(ink, night ? 0.3 : 0.16), wide * 1.34);
      stroke(deep(look, tone, 0.7), wide * 1.17);
      stroke(rail, wide * 1.1);
      stroke(deep(look, rail, 0.45), wide * 1.1, [0.012, 0.075]);
      stroke(tone, wide * 0.98);
      stroke(lerpColor(tone, pale, 0.66), wide * 0.86);
      stroke(tone, wide * 0.815);
      stroke(lerpColor(tone, pale, 0.86), wide * 0.09);
      stroke(deep(look, tone, 0.3), wide * 0.04);
    };
    interface Plot {
      col: number;
      row: number;
      kind: number;
      own: readonly number[];
      tone: (road: number) => string;
      cars: { road: number; at: number; side: number; kind: number; tint: number }[];
      enter: (draw: (pen: Pen, turn: number) => void) => void;
    }
    const kindOf = (col: number, row: number) => wrap(col + row * 2 + Math.floor(firstKnot * KNOTS.length), KNOTS.length) % choice;
    const plots: Plot[] = [];
    each(1.2, (col, row, x, y) => {
      const next = places(col, row);
      const own = rolls(next, 24);
      const kind = kindOf(col, row);
    const quarter = Math.floor(own[0] * 4);
      const flip = own[1] < 0.5;
      const lying = quarter % 2 === 1;
      const knot = TIED[kind];
      const tone = (road: number) => tar(road === 0 ? (lying ? col * 2 + 1 : row * 2) : road === 1 ? (lying ? row * 2 : col * 2 + 1) : road + col + row + 1);
      const cars = knot.roads.flatMap((road, r) => {
        const slots = Math.floor(road.long / 0.33);
        return Array.from({ length: slots * 2 }, (_, i) => {
          const chance = (i * 0.755 + own[2 + r] + own[6]) % 1;
          const at = ((Math.floor(i / 2) + 0.5 + (((i * 0.57 + own[3 + r]) % 1) - 0.5) * 0.3) / slots) * road.long;
          return { road: r, at, side: i % 2 ? 1 : -1, kind: wrap(i * 4 + r * 3 + col * 5 + row * 7 + Math.floor(firstVehicle * VEHICLES.length), VEHICLES.length), tint: i * 3 + r + col, chance };
        }).filter(({ chance }) => chance < traffic * 0.86);
      });
      plots.push({ col, row, kind, own, tone, cars, enter: (draw) => pen.at(x, y, 1, (own2) => draw(own2, quarter * (Math.PI / 2) * (flip ? -1 : 1)), quarter * (Math.PI / 2), flip) });
    });
    const drive = (own: Pen, road: Road, { at, side, kind, tint }: Plot['cars'][number], shift: number) => {
      const [x, y, heading] = along(road, at);
      const lane = side * wide * 0.235;
      const paintwork = distinct(tar(shift), [color(tint), color(tint + 1), pale], 70);
      own.at(x - Math.sin(heading) * lane, y + Math.cos(heading) * lane, wide * 0.62, (car) => VEHICLES[kind]({ ...place([], car, tint), pen: car }, paintwork, distinct(paintwork, [color(tint + 2), color(tint + 3), pale], 80)), heading + (side > 0 ? 0 : Math.PI), false, 0.05);
    };
    for (const { kind, tone, enter } of plots) enter(() => TIED[kind].roads.forEach((road, r) => paint(road.dots, 0, tone(r), false)));
    for (const { kind, cars, enter, col } of plots) enter((own) => cars.forEach((car) => drive(own, TIED[kind].roads[car.road], car, col)));

    // ── The land inside the loops ─────────
    for (const { col, row, kind, own, enter } of plots) enter((plot, back) => {
      const mirrored = own[1] < 0.5;
      rooms[kind].spots.forEach(([x, y, r], i) => {
        const pool = r > 0.13 ? SIGHTS : TRIFLES;
        const serial = i * 3 + col * 5 + row * 3 + Math.floor(firstSight * 24);
        plot.at(x, y, 1, (upright) => upright.at(0, 0, 1, (straight) => straight.at(0, 0, r * 0.94, (spot) => pool[wrap(serial, pool.length)](place(own.slice(8 + (i % 5)), spot, serial)), -turn), 0, mirrored), -back);
      });
    });

    // ── Bridges, each with its road in full ─────────
    for (const { kind, tone, cars, enter, col } of plots) enter((own) => {
      const knot = TIED[kind];
      for (const { over, at, reach: far } of knot.crossings) {
        const road = knot.roads[over];
        const span = wide * far * 1.28;
        paint(stretch(road, at - span, at + span), at - span, tone(over), true);
        for (const car of cars) {
          const gap = Math.abs(car.at - at);
          if (car.road === over && Math.min(gap, road.ring ? road.long - gap : gap) < span + wide * 0.4) drive(own, road, car, col);
        }
      }
    });

    // ── Where four fields meet, and where a road leaves its plot ─────────
    each(1.6, (col, row, x, y) => {
      const own = rolls(corners(col + 500, row), 10);
      const serial = col * 3 + row * 5 + Math.floor(firstSight * SIGHTS.length);
      const room = Math.min(...[[0, 0], [1, 0], [0, 1], [1, 1]].map(([c, r]) => rooms[kindOf(col + c, row + r)].corner));
      if (room > 0.16) pen.at(x + 1, y + 1, room * 0.92, (spot) => SIGHTS[wrap(serial, SIGHTS.length)](place(own, spot, serial)), -turn);
      const edge = rolls(edges(col, row), 4);
      if (edge[0] < 0.4) pen.at(x + 1, y, 1, (bridge) => {
        // A bridge of grass, for sheep only
        const w = wide * 0.62;
        bridge.poly(withAlpha(ink, 0.3), [[-w * 0.7, -wide * 1.02], [w * 0.8, -wide * 1.02], [w * 0.8, wide * 1.02], [-w * 0.7, wide * 1.02]], 0);
        const grass = light(look, leaf[1], 0.14);
        bridge.form(grass, (c) => {
          c.moveTo(-w * 0.95, -wide * 1.06);
          c.quadraticCurveTo(-w * 0.35, 0, -w * 0.95, wide * 1.06);
          c.lineTo(w * 0.95, wide * 1.06);
          c.quadraticCurveTo(w * 0.35, 0, w * 0.95, -wide * 1.06);
          c.closePath();
        }, 0.014, rail);
        for (const [sx, sy] of [[-0.02, -0.6], [0.03, 0.02], [-0.03, 0.62]] as Dot[]) drawSheep(bridge, sx, sy * wide + 0.03, wide * 0.46, place(own, bridge, 0).wool, edge[1] < 0.5);
      });
    });
    ctx.restore();
  },
};
