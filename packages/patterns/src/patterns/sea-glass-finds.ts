import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'glassSize', label: 'Glass Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'clarity', label: 'Clarity (frosted to clear)', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'tide', label: 'Tide (low to high)', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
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

type Mood = 'smile' | 'open' | 'closed' | 'sour' | 'laugh' | 'calm' | 'talk';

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
    if (mood === 'closed' || mood === 'talk' || mood === 'laugh') pen.arc(line, 0.09, x, eyeY + (mood === 'laugh' ? 0.08 : -0.06), 0.14, (mood === 'laugh' ? 1.1 : 0.1) * Math.PI, (mood === 'laugh' ? 1.9 : 0.9) * Math.PI);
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
  if (mood === 'open' || mood === 'talk') pen.disc(line, s, y + 0.02, 0.15, 0.17);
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

// ── Glass. Every form has a radius of about one. ─────────

type Form = (roll: number) => readonly Dot[];
const ring = (count: number, r: (i: number) => number, turn = 0): Dot[] => Array.from({ length: count }, (_, i) => polar(r(i), turn + (i / count) * TAU));
const FORMS: Record<string, Form> = {
  pebble: (roll) => ring(7, (i) => 0.84 + Math.sin(i * 2.3 + roll * 9) * 0.14),
  corner: (roll) => [[-0.86, 0.62], [-0.92, 0.3], [-0.22, -0.82 + roll * 0.1], [0.16, -0.9], [0.9, 0.34], [0.84, 0.68], [0.0, 0.76]],
  long: (roll) => [[-1.1, -0.18], [-0.5, -0.5 + roll * 0.16], [0.6, -0.42], [1.12, -0.1], [1.06, 0.26], [0.2, 0.44], [-0.8, 0.42], [-1.14, 0.12]],
  half: () => [[-1.0, 0.36], [-0.96, -0.1], [-0.5, -0.68], [0.1, -0.84], [0.72, -0.56], [1.0, 0.0], [0.94, 0.4], [0.0, 0.5]],
  tile: (roll) => [[-0.78, -0.66], [0.0, -0.78], [0.76, -0.7 + roll * 0.12], [0.86, 0.0], [0.74, 0.74], [-0.06, 0.8], [-0.8, 0.68], [-0.84, 0.0]],
  heart: () => [[0, -0.42], [0.44, -0.8], [0.92, -0.42], [0.72, 0.24], [0, 0.88], [-0.72, 0.24], [-0.92, -0.42], [-0.44, -0.8]],
  drop: () => [[0.02, -1.08], [0.3, -0.5], [0.68, 0.1], [0.56, 0.68], [0, 0.88], [-0.56, 0.68], [-0.68, 0.1], [-0.28, -0.5]],
  bean: (roll) => [[-0.98, 0.1], [-0.76, -0.54], [-0.16, -0.62], [0.24, -0.34], [0.72, -0.46], [1.04, 0.04], [0.7, 0.56], [0.0, 0.52 + roll * 0.14], [-0.68, 0.6]],
  round: () => ring(10, () => 0.92),
};
/** What was pressed into the glass long ago, as lines from -0.6 to 0.6 */
const RELIEFS: readonly ((line: (points: readonly Dot[], closed?: boolean) => void) => void)[] = [
  (line) => { // A sun
    line(ring(8, () => 0.24), true);
    for (let i = 0; i < 9; i++) line([polar(0.36, (i / 9) * TAU), polar(0.56, (i / 9) * TAU)]);
  },
  (line) => { // A fish
    line([[0.5, 0], [0.1, -0.26], [-0.28, 0], [0.1, 0.26]], true);
    line([[-0.26, 0], [-0.54, -0.22], [-0.46, 0], [-0.54, 0.22], [-0.26, 0]]);
    line([[0.12, -0.14], [0.05, 0], [0.12, 0.14]]);
    line([[0.28, -0.06], [0.31, -0.05]]);
  },
  (line) => { // A leaf
    line([[-0.4, 0.44], [-0.36, -0.16], [0.42, -0.46], [0.2, 0.2]], true);
    line([[-0.48, 0.54], [-0.1, 0.06], [0.3, -0.34]]);
  },
  (line) => { // Waves
    for (const y of [-0.34, 0, 0.34]) line([[-0.56, y], [-0.28, y - 0.13], [0, y], [0.28, y + 0.13], [0.56, y]]);
  },
  (line) => { // Ribs
    for (const x of [-0.42, -0.14, 0.14, 0.42]) line([[x, -0.44], [x + 0.03, 0], [x, 0.44]]);
  },
  (line) => { // A flower
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * TAU;
      line([polar(0.12, a), polar(0.42, a - 0.36), polar(0.56, a), polar(0.42, a + 0.36)], true);
    }
  },
  (line) => { // Rings
    for (const r of [0.22, 0.44]) line(ring(9, () => r), true);
  },
];

interface Light {
  /** 0 is frosted, 1 is clear */
  clarity: number;
}
/** One polished piece with the light inside. The pen stands in its middle. */
function drawGlass(pen: Pen, { clarity }: Light, color: string, outline: readonly Dot[], relief: number, turn: number, hole = 0) {
  const { look } = pen;
  const fine = pen.pixel > 22;
  // The light always comes from the upper left, however the piece lies
  const at = (x: number, y: number): Dot => [x * Math.cos(turn) + y * Math.sin(turn), -x * Math.sin(turn) + y * Math.cos(turn)];
  const shape = (by: Dot, grow: number) => (c: Ctx) => {
    traceSmooth(c, outline.map(([x, y]): Dot => [x * grow + by[0], y * grow + by[1]]));
    if (hole) {
      c.moveTo(by[0] + hole, by[1]);
      c.ellipse(by[0], by[1], hole / grow, hole / grow, 0, TAU, 0, true);
    }
  };
  // The shade on the sand has the colour of the glass, with a bright spot where the light comes together
  pen.form(withAlpha(look.ink, 0.2), shape(at(0.13, 0.17), 1.0), 0);
  pen.form(withAlpha(toned(look, color, 0.62), 0.55), shape(at(0.2, 0.26), 1.0), 0);
  if (fine && !hole) pen.form(withAlpha(light(look, color, 0.62), 0.55), shape(at(0.42, 0.55), 0.42), 0);
  pen.form(withAlpha(color, mix(0.97, 0.7, clarity)), shape([0, 0], 1), 0);
  pen.clip(shape([0, 0], 1), () => {
    pen.stroke(withAlpha(deep(look, color, 0.4), 0.32), 0.36, shape([0, 0], 1));
    for (const [grow, by] of [[0.8, 0.08], [0.58, 0.16], [0.34, 0.24]]) pen.form(withAlpha(light(look, color, 0.3 + clarity * 0.42), 0.36), shape(at(by, by * 1.2), grow), 0);
    if (relief >= 0 && fine) {
      const draw = (paint: string, dx: number) => RELIEFS[relief % RELIEFS.length]((points, closed) => {
        const [ox, oy] = at(dx, dx);
        pen.curve(paint, 0.075, points.map(([x, y]): Dot => [x + ox, y + oy]), closed);
      });
      draw(withAlpha(deep(look, color, 0.6), 0.6), 0.045);
      draw(withAlpha(light(look, color, 0.7), 0.9), 0);
    }
    if (fine) for (let i = 0; i < 9; i++) pen.disc(withAlpha(look.pale, 0.42), Math.sin(i * 2.7 + relief) * 0.72, Math.cos(i * 1.9 + relief) * 0.66, 0.026);
  });
  pen.stroke(deep(look, color, 0.5), 0.13, shape([0, 0], 1));
  pen.stroke(light(look, color, 0.62), 0.075, shape([0, 0], 1));
  if (!hole) {
    const [a, b, c] = [at(-0.56, -0.3), at(-0.42, -0.5), at(-0.16, -0.62)];
    pen.curve(withAlpha(look.pale, 0.85), 0.1, [a, b, c]);
  }
}
/** A piece where nobody has a story to tell about it */
function anyGlass(pen: Pen, light1: Light, color: string, kind: number, roll: number, turn: number) {
  const names = ['pebble', 'corner', 'tile', 'long', 'round', 'half', 'bean', 'drop', 'heart', 'mouth', 'pebble', 'marble'];
  const name = names[kind % names.length];
  if (name === 'mouth') drawGlass(pen, light1, color, ring(12, () => 0.86), -1, turn, 0.46);
  else if (name === 'marble') {
    drawGlass(pen, light1, color, ring(10, () => 0.7), -1, turn);
    pen.clip((c) => c.arc(0, 0, 0.66, 0, TAU), () => {
      pen.blob(withAlpha(pen.look.pale, 0.85), [[-0.66, 0.2], [-0.1, -0.14], [0.3, -0.6], [0.44, -0.44], [0.06, 0.08], [-0.5, 0.42]], 0);
      pen.blob(withAlpha(near(pen.look, 12, 0.5), 0.85), [[-0.5, 0.5], [0.1, 0.16], [0.52, -0.32], [0.6, -0.12], [0.2, 0.36], [-0.3, 0.62]], 0);
    });
    pen.disc(withAlpha(pen.look.pale, 0.9), -0.26, -0.3, 0.12, 0.08, -0.6);
  } else drawGlass(pen, light1, color, (FORMS[name] ?? FORMS.pebble)(roll), roll < 0.62 && ['tile', 'round', 'half', 'pebble', 'corner'].includes(name) ? Math.floor(roll * 11.2) : -1, turn);
}

// ── Other finds ─────────

const shade = (pen: Pen, x: number, y: number, rx: number, ry: number) => pen.disc(withAlpha(pen.look.ink, 0.22), x + 0.07, y + 0.08, rx, ry);
function scallop(pen: Pen, color: string) {
  const { look } = pen;
  shade(pen, 0, 0, 0.9, 0.84);
  pen.blob(color, [[-0.26, 0.66], [-0.16, 0.86], [0.16, 0.86], [0.26, 0.66]], 0.07);
  const tips = Array.from({ length: 8 }, (_, i) => polar(0.95, Math.PI * (1.1 + i * 0.114), 0, 0.12));
  pen.form(color, (c) => {
    c.moveTo(0, 0.8);
    c.lineTo(...tips[0]);
    for (let i = 1; i < tips.length; i++) c.quadraticCurveTo(...polar(1.14, Math.PI * (1.1 + (i - 0.5) * 0.114), 0, 0.12), ...tips[i]);
    c.closePath();
  }, 0.07);
  for (let i = 1; i < 7; i++) pen.line(deep(look, color, 0.36), 0.05, [0, 0.72], [tips[i][0] * 0.93, tips[i][1] * 0.93]);
  for (const r of [0.42, 0.68]) pen.stroke(light(look, color, 0.55), 0.06, (c) => c.arc(0, 0.5, r * 1.25, Math.PI * 1.2, Math.PI * 1.8));
}
function snail(pen: Pen, color: string) {
  const { look } = pen;
  shade(pen, 0.05, 0.1, 0.9, 0.5);
  const turns: readonly (readonly [number, number, number])[] = [[0.5, 0.1, 0.42], [0.1, 0.02, 0.36], [-0.24, -0.05, 0.28], [-0.52, -0.11, 0.2], [-0.74, -0.15, 0.13], [-0.88, -0.18, 0.07]];
  for (const [i, [x, y, r]] of turns.entries()) {
    pen.ball(i % 2 ? light(look, color, 0.3) : color, x, y, r * 0.78, r, 0.2, 0.06);
    pen.stroke(deep(look, color, 0.35), 0.04, (c) => c.ellipse(x - r * 0.1, y, r * 0.4, r * 0.86, 0.2, -1.2, 1.2));
  }
  pen.ball(deep(look, color, 0.6), 0.66, 0.2, 0.17, 0.26, 0.35, 0.05);
}
function starfish(pen: Pen, color: string) {
  const { look } = pen;
  const points = Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.4 : 1, (i / 10) * TAU - 1.4));
  pen.at(0.09, 0.12, 1, (p) => p.blob(withAlpha(look.ink, 0.22), points, 0));
  pen.blob(color, points, 0.07);
  for (let i = 0; i < 5; i++) for (const r of [0.2, 0.42, 0.62, 0.8]) pen.disc(light(look, color, 0.6), ...polar(r, (i / 5) * TAU - 1.4), 0.055 * (1.2 - r * 0.6));
}
/** A twisted rope along a line */
function rope(pen: Pen, points: readonly Dot[], width: number, color: string) {
  const { look } = pen;
  pen.at(0.05, 0.07, 1, (p) => p.curve(withAlpha(look.ink, 0.22), width * 1.1, points));
  pen.curve(deep(look, color, 0.65), width * 1.25, points);
  pen.curve(color, width, points);
  const way = sampleLimb(points, points.map(() => width), Math.max(5, Math.round(26 / points.length) + 4));
  for (let i = 1; i < way.length; i++) {
    const [[x0, y0], [x1, y1]] = [way[i - 1], way[i]];
    const a = Math.atan2(y1 - y0, x1 - x0);
    const [nx, ny] = [-Math.sin(a) * width * 0.44, Math.cos(a) * width * 0.44];
    const [tx, ty] = [Math.cos(a) * width * 0.4, Math.sin(a) * width * 0.4];
    pen.line(deep(look, color, 0.45), width * 0.13, [x1 + nx - tx, y1 + ny - ty], [x1 - nx + tx, y1 - ny + ty]);
  }
}
function driftwood(pen: Pen, color: string) {
  const { look } = pen;
  const body: Dot[] = [[-1.25, 0.1], [-1.1, -0.12], [-0.4, -0.17], [0.2, -0.1], [0.5, -0.34], [0.64, -0.3], [0.52, -0.08], [1.1, -0.04], [1.28, 0.08], [0.9, 0.17], [0.1, 0.17], [-0.7, 0.16]];
  pen.at(0.07, 0.09, 1, (p) => p.blob(withAlpha(look.ink, 0.24), body, 0));
  pen.blob(color, body, 0.03);
  for (const [y, a, b] of [[-0.05, -1.0, -0.1], [0.04, -0.7, 0.9], [0.1, -0.2, 0.8], [0.01, 0.3, 1.1]]) pen.curve(deep(look, color, 0.32), 0.02, [[a, y], [(a + b) / 2, y + 0.03], [b, y]]);
  pen.stroke(deep(look, color, 0.4), 0.02, (c) => c.ellipse(-0.5, 0.0, 0.1, 0.05, 0.1, 0, TAU));
}

// ── Finds with a story. Each has room for about 2.2 by 1.6 around the middle. ─────────

interface Beach {
  pen: Pen;
  look: Look;
  glass: readonly string[];
  colors: readonly string[];
  people: readonly Wear[];
  light: Light;
  sand: string;
  wood: string;
  k: number;
}
const young = (look: Look, wear: Wear, cut: Wear['cut'] = 'trousers'): Wear => ({ ...wear, cut, child: true, beard: 0, style: wear.style === 6 ? 4 : wear.style, hair: wear.hair === look.hairs[5] ? look.hairs[0] : wear.hair });
const KNEEL: Pose = { hip: [0, -0.13], neck: [0, -0.46], hands: [[-0.2, -0.24], [0.2, -0.24]], feet: [[0.12, 0], [-0.12, 0.01]], face: 0, arms: [1, -1], legs: [1, -1] };
const piece = ({ pen, light: shine, glass }: Beach, form: keyof typeof FORMS | 'mouth', x: number, y: number, size: number, k: number, turn = 0, relief = -1) => pen.at(x, y, size, (p) => (form === 'mouth' ? drawGlass(p, shine, glass[wrap(k, glass.length)], ring(12, () => 0.86), -1, turn, 0.46) : drawGlass(p, shine, glass[wrap(k, glass.length)], FORMS[form](0.4), relief, turn)), turn);

type Story = (beach: Beach) => void;
const STORIES: readonly Story[] = [
  // The hermit crab has moved into a green one
  ({ pen, look, light: shine }) => {
    const red = near(look, 12, 0.52);
    const green = toned(look, near(look, 150, 0.5), 0.5);
    for (const side of [-1, 1]) for (const [n, a] of [0.5, 0.95, 1.4].entries()) {
      const foot: Dot = [0.1 + side * (0.34 + n * 0.22), 0.62 - n * 0.1];
      pen.limb(red, [[0.05 + side * 0.18, 0.24], [0.08 + side * (0.4 + n * 0.16), 0.16 + a * 0.05], foot], [0.05, 0.042, 0.02], 0.03);
    }
    pen.at(-0.14, -0.2, 0.74, (p) => drawGlass(p, shine, green, [[-0.8, 0.66], [-0.98, 0.0], [-0.7, -0.7], [0, -0.98], [0.72, -0.72], [0.98, 0.0], [0.8, 0.66], [0, 0.78]], 4, 0));
    pen.ball(deep(look, green, 0.6), 0.1, 0.24, 0.42, 0.2, 0, 0.03);
    pen.ball(red, 0.12, 0.3, 0.3, 0.19, 0, 0.03);
    for (const side of [-1, 1]) {
      pen.line(red, 0.05, [0.12 + side * 0.09, 0.2], [0.12 + side * 0.13, -0.02]);
      pen.ball(look.ink, 0.12 + side * 0.13, -0.04, 0.055, 0.06, 0, 0.02);
      pen.disc(look.pale, 0.105 + side * 0.13, -0.06, 0.018);
      pen.curve(red, 0.02, [[0.12 + side * 0.04, 0.16], [0.12 + side * 0.24, -0.04], [0.12 + side * 0.5, -0.08]]);
      const [cx, cy, r] = side < 0 ? [-0.38, 0.5, 0.2] : [0.62, 0.42, 0.15];
      pen.limb(red, [[0.12 + side * 0.24, 0.32], [(cx + 0.12) / 2 + side * 0.1, 0.46], [cx, cy]], [0.06, 0.055, 0.07], 0.03);
      pen.form(red, (c) => {
        c.arc(cx + side * 0.04, cy - 0.03, r, side < 0 ? -2.2 : -0.5, side < 0 ? -2.2 + 5.2 : -0.5 + 5.2);
        c.lineTo(cx + side * 0.04, cy - 0.05);
        c.closePath();
      }, 0.03);
    }
    pen.arc(deep(look, red, 0.7), 0.026, 0.12, 0.32, 0.08, 0.15 * Math.PI, 0.85 * Math.PI);
  },
  // Sorted by feeling, with closed eyes
  (beach) => {
    const { pen, look, people, colors, k, sand } = beach;
    const cloth = distinct(sand, [colors[wrap(k, colors.length)], ...colors], 80);
    shade(pen, 0.05, 0.4, 1.12, 0.36);
    pen.poly(cloth, [[-1.0, 0.12], [0.86, 0.06], [1.14, 0.72], [-1.16, 0.78]], 0.024);
    for (let i = 0; i < 12; i++) pen.line(look.pale, 0.024, [-1.13 + i * 0.2, 0.775 - i * 0.004], [-1.14 + i * 0.2, 0.85 - i * 0.004]);
    pen.curve(look.pale, 0.03, [[-0.93, 0.2], [0.82, 0.15], [1.02, 0.63], [-1.04, 0.69], [-0.93, 0.2]]);
    pen.at(0.0, 0.2, 1.55, (p) => {
      drawPerson(p, { ...people[0], child: false }, posed({ hands: [[-0.21, -0.32], [0.21, -0.32]] }, KNEEL), { mood: 'closed', hat: (h) => {
        const felt = distinct(people[0].hair, [near(look, 46, 0.78), look.pale], 60);
        h.ball(felt, 0, -0.62, 1.6, 0.36);
        h.blob(felt, [[-0.84, -0.66], [-0.6, -1.36], [0.6, -1.36], [0.84, -0.66]]);
        h.line(cloth, 0.18, [-0.78, -0.84], [0.78, -0.84]);
      } });
    });
    for (const [n, [x, y, form]] of ([[-0.33, -0.36, 'heart'], [0.33, -0.36, 'drop']] as const).entries()) {
      piece(beach, form, x, y, 0.15, k + n);
      for (const [dx, dy] of [[-0.08, 0.13], [-0.03, 0.15], [0.03, 0.15], [0.08, 0.13]]) pen.ball(people[0].skin, x + dx, y + dy, 0.024, 0.045, 0, 0.014);
    }
    for (const [n, [x, y, form]] of ([[-0.82, 0.42, 'heart'], [-0.64, 0.56, 'heart'], [-0.5, 0.36, 'heart'], [-0.08, 0.52, 'round'], [0.12, 0.42, 'round'], [0.14, 0.6, 'round'], [0.54, 0.38, 'drop'], [0.72, 0.54, 'drop'], [0.86, 0.36, 'drop']] as const).entries()) piece(beach, form, x, y, 0.115, k + n * 2, n * 0.7);
  },
  // One was the eye of a dragon
  ({ pen, look, light: shine, k, glass }) => {
    const lid = near(look, 150, 0.36);
    const out = (more: number): Dot[] => [[-1.02 - more, 0.06], [-0.5, -0.5 - more], [0.12, -0.6 - more], [0.7, -0.36 - more], [1.02 + more, 0.1], [0.5, 0.52 + more], [-0.1, 0.6 + more], [-0.66, 0.42 + more]];
    pen.at(0.08, 0.1, 1, (p) => p.blob(withAlpha(look.ink, 0.24), out(0.16), 0));
    pen.blob(lid, out(0.14), 0.03);
    for (let i = 0; i < 16; i++) {
      const [x, y] = polar(1, (i / 16) * TAU);
      pen.ball(light(look, lid, 0.2), x * 1.06, y * 0.66, 0.1, 0.075, (i / 16) * TAU, 0.02);
    }
    pen.at(0, 0, 0.9, (p) => {
      drawGlass(p, shine, near(look, 46, 0.72), out(0).map(([x, y]): Dot => [x, y]), -1, 0);
      const heat = near(look, 20, 0.52);
      p.disc(withAlpha(heat, 0.75), 0, 0.0, 0.5, 0.5);
      for (let i = 0; i < 18; i++) p.line(light(look, heat, 0.45), 0.026, polar(0.2, (i / 18) * TAU), polar(0.44, (i / 18) * TAU));
      p.blob(look.ink, [[0, -0.5], [0.12, 0], [0, 0.5], [-0.12, 0]], 0);
      p.disc(look.pale, -0.2, -0.22, 0.1, 0.075, -0.5);
    });
    pen.at(0.98, 0.62, 0.17, (p) => drawGlass(p, shine, glass[wrap(k, glass.length)], FORMS.pebble(0.2), -1, 0));
  },
  // One was a lamp, and still is a little
  ({ pen, look, light: shine, colors, k }) => {
    const glow = lerpColor(near(look, 46, 0.86), look.pale, 0.3);
    for (const [r, a] of [[1.02, 0.2], [0.76, 0.26], [0.5, 0.34]]) pen.disc(withAlpha(glow, a), 0, 0.28, r, r * 0.62);
    pen.at(-0.05, -0.12, 0.72, (p) => {
      drawGlass(p, shine, colors[wrap(k, colors.length)], [[-1.12, 0.6], [-0.9, -0.02], [-0.5, -0.58], [0, -0.78], [0.5, -0.58], [0.9, -0.02], [1.12, 0.6], [0.56, 0.72], [0, 0.6], [-0.56, 0.72]], -1, 0);
      for (const x of [-0.62, 0, 0.62]) p.curve(withAlpha(look.pale, 0.75), 0.05, [[x * 0.3, -0.66], [x * 0.9, -0.1], [x * 1.1, 0.58]]);
      p.box(near(look, 40, 0.6), -0.2, -0.98, 0.4, 0.24, 0.06, 0.05);
    });
    pen.ball(glow, -0.05, 0.44, 0.15, 0.17, 0, 0.026);
    pen.line(near(look, 20, 0.5), 0.02, [-0.1, 0.42], [-0.05, 0.48], [0.0, 0.42]);
    // Beach fleas and a moth hold their evening here
    for (const [x, y, a] of [[0.5, 0.5, 0.4], [-0.62, 0.56, -0.5]]) pen.at(x, y, 0.2, (p) => {
      for (const side of [-1, 1]) p.blob(light(look, near(look, 40, 0.7), 0.3), [[side * 0.06, 0], [side * 0.6, -0.5], [side * 0.8, 0.0], [side * 0.3, 0.3]], 0.08);
      p.limb(near(look, 25, 0.36), [[0, -0.3], [0, 0.34]], [0.12, 0.08], 0.06);
    }, a);
  },
  // Built this morning, with real windows
  (beach) => {
    const { pen, look, people, sand, k, colors } = beach;
    const wall = look.night ? light(look, sand, 0.42) : deep(look, sand, 0.17);
    shade(pen, -0.1, 0.62, 1.0, 0.16);
    const tower = (x: number, w: number, h: number) => {
      pen.poly(wall, [[x - w / 2 - 0.05, 0.62], [x - w / 2, 0.62 - h], [x + w / 2, 0.62 - h], [x + w / 2 + 0.05, 0.62]], 0.024);
      for (let i = 0; i < 3; i++) pen.box(wall, x - w / 2 - 0.02 + i * (w / 2.4), 0.62 - h - 0.09, w / 4.2, 0.11, 0.01, 0.024);
      pen.facet(withAlpha(look.ink, 0.12), [x + w * 0.16, 0.62 - h], [x + w / 2, 0.62 - h], [x + w / 2 + 0.05, 0.62], [x + w * 0.2, 0.62]);
    };
    tower(-0.72, 0.42, 0.78);
    tower(0.24, 0.42, 0.9);
    pen.box(wall, -0.52, 0.1, 0.6, 0.52, 0, 0.024);
    tower(-0.24, 0.34, 1.12);
    for (const [n, [x, y, s]] of ([[-0.72, 0.06, 0.12], [-0.24, -0.24, 0.12], [0.24, -0.04, 0.12], [-0.4, 0.3, 0.09], [-0.08, 0.3, 0.09]] as const).entries()) piece(beach, n % 2 ? 'round' : 'tile', x, y, s, k + n);
    pen.form(deep(look, wall, 0.65), (c) => {
      c.arc(-0.24, 0.44, 0.1, Math.PI, TAU);
      c.lineTo(-0.14, 0.62);
      c.lineTo(-0.34, 0.62);
      c.closePath();
    }, 0.02);
    pen.line(near(look, 28, 0.4), 0.026, [-0.24, -0.56], [-0.24, -0.84]);
    pen.poly(colors[wrap(k + 1, colors.length)], [[-0.23, -0.84], [0.02, -0.76], [-0.23, -0.68]], 0.018);
    pen.at(0.86, 0.66, 1.12, (p) => drawPerson(p, young(look, people[0]), posed({ hands: [[-0.3, -0.4], [0.16, -0.2]], face: -0.5, arms: [1, -1] }, KNEEL), { mood: 'smile' }));
    piece(beach, 'corner', 0.52, 0.17, 0.1, k + 3);
  },
  // The gull has found something as well
  (beach) => {
    const { pen, look, k } = beach;
    const grey = lerpColor(look.pale, near(look, 215, 0.45), 0.42);
    const beak = near(look, 42, 0.72);
    shade(pen, 0.1, 0.62, 0.62, 0.12);
    for (const x of [-0.04, 0.16]) pen.line(near(look, 14, 0.55), 0.04, [x, 0.3], [x, 0.62], [x - 0.12, 0.65]);
    pen.blob(look.pale, [[-0.42, -0.32], [-0.2, -0.22], [0.2, -0.2], [0.66, 0.1], [0.3, 0.36], [-0.12, 0.36], [-0.42, 0.1]], 0.028);
    pen.blob(grey, [[-0.18, -0.06], [0.2, -0.14], [0.6, 0.06], [0.98, 0.2], [0.5, 0.3], [0.1, 0.24]], 0.028);
    pen.facet(look.ink, [0.74, 0.12], [1.02, 0.2], [0.76, 0.26]);
    pen.ball(look.pale, -0.36, -0.38, 0.23, 0.21, 0, 0.028);
    pen.disc(look.ink, -0.42, -0.42, 0.034);
    pen.poly(beak, [[-0.54, -0.44], [-0.88, -0.34], [-0.86, -0.27], [-0.56, -0.28]], 0.022);
    piece(beach, 'heart', -0.96, -0.24, 0.17, k, 0.3);
    for (const [x, y] of [[0.5, 0.7], [0.72, 0.6], [0.94, 0.72]]) for (const a of [-0.5, 0, 0.5]) pen.line(deep(look, beach.sand, 0.34), 0.024, [x, y], polar(0.09, Math.PI + a, x, y));
  },
  // A fish made of what the sea gave back
  (beach) => {
    const { pen, look, people, k } = beach;
    for (let row = 0; row < 3; row++) for (let i = 0; i < 5 - (row % 2 ? 0 : 1); i++) {
      const x = -0.62 + i * 0.26 + (row % 2 ? 0 : 0.13);
      piece(beach, 'half', x, -0.16 + row * 0.2, 0.135, k + i + row, Math.PI * 0.5);
    }
    piece(beach, 'corner', -0.88, 0.04, 0.2, k + 1, -Math.PI / 2);
    piece(beach, 'corner', 0.78, -0.12, 0.17, k + 3, 2.3);
    piece(beach, 'corner', 0.78, 0.24, 0.17, k + 3, 0.6);
    for (const [x, y, r] of [[-1.18, -0.24, 0.08], [-1.08, -0.46, 0.06], [-1.2, -0.62, 0.045]]) pen.at(x, y, r, (p) => drawGlass(p, beach.light, near(look, 205, 0.7), FORMS.round(0), -1, 0));
    pen.disc(look.ink, -0.86, 0.0, 0.05);
    pen.at(0.3, 0.82, 1.1, (p) => drawPerson(p, young(look, people[0], 'dress'), posed({ hip: [0, -0.14], neck: [0, -0.46], hands: [[-0.26, -0.58], [0.16, -0.22]], face: -0.3, nod: 0.1, arms: [-1, -1] }, KNEEL), { mood: 'open' }));
  },
  // Three crabs, one rope, one bottle neck
  (beach) => {
    const { pen, look, k, wood } = beach;
    pen.at(-0.1, -0.24, 0.92, (p) => driftwood(p, wood), 0.08);
    rope(pen, [[-1.0, 0.36], [-0.4, 0.42], [0.2, 0.36], [0.74, 0.42]], 0.09, near(look, 40, 0.68));
    piece(beach, 'mouth', 0.98, 0.42, 0.27, k);
    for (const [n, x] of [-0.92, -0.34, 0.22].entries()) pen.at(x, 0.42, 0.5, (p) => {
      const red = n === 1 ? near(look, 28, 0.6) : near(look, 10, 0.5);
      for (const side of [-1, 1]) {
        for (const a of [0.1, 0.5, 0.9]) p.limb(red, [[side * 0.22, 0.06], [side * 0.46, -0.04 + a * 0.12], [side * (0.52 + a * 0.04), 0.14 + a * 0.2]], [0.05, 0.04, 0.02], 0.04);
        p.line(red, 0.06, [side * 0.1, -0.12], [side * 0.13, -0.3]);
        p.ball(look.ink, side * 0.13, -0.32, 0.055, 0.06, 0, 0.03);
      }
      p.ball(red, 0, 0.04, 0.34, 0.22, 0, 0.05);
      p.limb(red, [[0.2, -0.06], [0.36, -0.16], [0.44, -0.08]], [0.06, 0.06, 0.09], 0.05);
      p.arc(look.ink, 0.04, 0, 0.06, 0.1, 0.15 * Math.PI, 0.85 * Math.PI);
    });
  },
];

// scheme-mode: semantic
export const seaGlassFinds: PatternGenerator = {
  name: 'sea-glass-finds',
  displayName: 'Sea Glass Finds',
  description:
    'What the sea has polished: soft pieces of glass in every colour, with the light inside, lie between shells and ropes. One was a lamp, one the eye of a dragon, a hermit crab lives in a green one, a collector sorts by feeling, and the next wave brings a spoon.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const size = getParam(options, paramDefs, 'glassSize');
    const clarity = getParam(options, paramDefs, 'clarity');
    const tide = getParam(options, paramDefs, 'tide');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.172, 46);
    const setup = forkRand(rand);
    const [slideX, slideY, side, slideColor, wave] = rolls(setup, 5);
    const order = rolls(setup, STORIES.length).map((roll, i) => [roll, i]).sort((a, b) => a[0] - b[0]).map(([, i]) => i);
    const pieceAt = forkPlaces(rand);
    const storyAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.022);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const strong = single ? [0.3, 0.55, 0.78].map((t) => lerpColor(ink, pale, t)) : look.brights.map((color) => toned(look, color, Math.max(0.36, Math.min(0.68, Math.log(lightness(color)) / Math.log(21)))));
    const sand = single ? (night ? lerpColor(ink, pale, 0.2) : lerpColor(pale, ink, 0.1)) : night ? lerpColor(bg, near(look, 34, 0.55), 0.34) : lerpColor(lerpColor(near(look, 40, 0.8), near(look, 20, 0.7), 0.35), pale, 0.62);
    const glass = [...strong.map((color) => distinct(sand, [toned(look, color, night ? 0.62 : 0.5), color], 40)), ...strong.map((color) => distinct(sand, [light(look, color, 0.3), color], 50)), single ? lerpColor(ink, pale, 0.9) : lerpColor(near(look, 205, 0.8), pale, 0.45)];
    const wood = lerpColor(near(look, 28, 0.5), sand, 0.25);
    const water = single ? lerpColor(ink, pale, night ? 0.44 : 0.5) : lerpColor(near(look, 200, night ? 0.44 : 0.62), near(look, 180, 0.6), night ? 0.35 : 0.2);

    // The sea comes in at the top or at the bottom. Far away the next beach begins.
    const period = 13;
    const facing = side < 0.5 ? 1 : -1;
    const shore = (x: number, more = 0) => 1.95 - tide * 1.3 + more + Math.sin(x * 0.42 + wave * TAU) * 0.3 + Math.sin(x * 1.05 + wave * 11) * 0.13 + (slideY - 0.5) * 0.3;
    /** How deep a place lies in the sea, below zero on dry sand */
    const depthAt = (x: number, y: number) => {
      const own = y * facing;
      const at = own - Math.floor((own + period / 2) / period) * period;
      return Math.min(at - shore(x), 4.1 + shore(x + 5) * 0.3 - at);
    };

    pen.flat(sand, -halfX, -halfY, halfX * 2, halfY * 2);
    // Ripples and grains
    const grain = deep(look, sand, 0.2);
    for (let j = Math.floor(-halfY / 0.5) - 1; j <= halfY / 0.5 + 1; j++) for (let i = Math.floor(-halfX / 0.9) - 1; i <= halfX / 0.9 + 1; i++) {
      const [a, b, c] = rolls(pieceAt(i, j, 9), 3);
      const [x, y] = [i * 0.9 + a * 0.6, j * 0.5 + b * 0.3];
      if (c < 0.55) pen.curve(lerpColor(sand, pale, 0.4), 0.036, [[x - 0.34, y], [x - 0.1, y - 0.06], [x + 0.14, y], [x + 0.36, y - 0.05]]);
      for (let n = 0; n < 4; n++) pen.disc(n % 2 ? grain : lerpColor(grain, pale, 0.5), x + Math.sin(n * 3 + a * 9) * 0.4, y + Math.cos(n * 5 + b * 9) * 0.22, 0.016 + (n % 2) * 0.008);
    }

    // Where the stories are
    interface Spot { x: number; y: number; row: number; i: number }
    const spots: Spot[] = [];
    const [wide, high] = [3.3, 2.5];
    const [offX, offY] = [(slideX - 0.5) * wide, (slideY - 0.5) * 0.7 - facing * 0.55];
    for (let row = Math.floor((-halfY - offY) / high) - 1; row <= Math.ceil((halfY - offY) / high) + 1; row++) for (let i = Math.floor((-halfX - offX) / wide) - 2; i <= Math.ceil((halfX - offX) / wide) + 1; i++) {
      const [a, b] = rolls(storyAt(row, i, 1), 2);
      const spot = { x: offX + (i + wrap(row, 2) * 0.5) * wide + (a - 0.5) * 0.3, y: offY + row * high + (b - 0.5) * 0.24, row, i };
      if (depthAt(spot.x, spot.y) < -0.55) spots.push(spot);
    }
    const taken = (x: number, y: number, r: number) => spots.some((spot) => ((x - spot.x) / (1.14 + r * 0.6)) ** 2 + ((y - spot.y) / (0.8 + r * 0.6)) ** 2 < 1);

    // Pieces, shells and ropes, small ones below large ones
    const step = 0.6;
    interface Find { x: number; y: number; r: number; draw: (pen: Pen) => void; turn: number }
    const finds: Find[] = [];
    for (let j = Math.floor(-halfY / step) - 2; j <= halfY / step + 2; j++) for (let i = Math.floor(-halfX / step) - 2; i <= halfX / step + 2; i++) {
      const [a, b, c, d, e, f, g] = rolls(pieceAt(i, j, 0), 7);
      const [x, y] = [(i + (wrap(j, 2) ? 0.5 : 0) + (a - 0.5) * 0.5) * step, (j + (b - 0.5) * 0.5) * step];
      const what = wrap(i * 5 + j * 3 + Math.floor(e * 2), 13);
      const r = (c < 0.3 ? 0.2 + c * 0.3 : 0.29 + c * 0.17) * size;
      const turn = (g - 0.5) * TAU;
      const color = glass[wrap(i * 2 + j * 5 + Math.floor(d * 3) + Math.floor(slideColor * 9), glass.length)];
      if (taken(x, y, r)) continue;
      const shell = strong[Math.floor(d * strong.length)];
      if (what === 4) finds.push({ x, y, r: 0.24, turn: (g - 0.5) * 1.6, draw: (p) => scallop(p, light(look, shell, 0.45)) });
      else if (what === 9 && e < 0.7) finds.push({ x, y, r: 0.27, turn, draw: (p) => snail(p, lerpColor(shell, pale, 0.5)) });
      else if (what === 11 && e < 0.4) finds.push({ x, y, r: 0.3, turn, draw: (p) => starfish(p, near(look, pick([14, 30, 350], d), 0.56)) });
      else finds.push({ x, y, r, turn, draw: (p) => anyGlass(p, { clarity }, color, Math.floor(f * 12), d, turn) });
    }
    for (const { x, y, r, draw, turn } of finds.sort((a, b) => a.r - b.r || a.y - b.y || a.x - b.x)) pen.at(x, y, r, draw, turn, false, 0.07);

    // Ropes and wood lie across it all
    for (const { x, y, row, i } of spots) {
      const [kind, bend] = rolls(storyAt(row, i, 2), 2);
      const [cx, cy] = [x + wide * 0.5, y + (bend - 0.5) * 0.3];
      if (depthAt(cx, cy) > -0.35) continue;
      const flip = bend < 0.5 ? -1 : 1;
      if (kind < 0.24) rope(pen, [[-0.2, -1.0], [0.24, -0.62], [0.1, -0.1], [-0.3, 0.2], [-0.12, 0.6], [0.26, 0.86]].map(([dx, dy]): Dot => [cx + dx * flip, cy + dy]), 0.11, near(look, 40, 0.68));
      else if (kind < 0.46) rope(pen, [[0.36, -0.9], [-0.1, -0.6], [-0.36, 0], [-0.08, 0.42], [0.32, 0.12], [0.06, -0.24], [-0.16, 0.1], [0.04, 0.6], [0.4, 0.86]].map(([dx, dy]): Dot => [cx + dx * flip, cy + dy]), 0.1, light(look, near(look, 14, 0.52), 0.12));
      else if (kind < 0.68) pen.at(cx, cy + 0.2, 0.62, (p) => driftwood(p, wood), 1.2 + bend * 0.6);
    }
    for (const { x, y, row, i } of spots) {
      const own = storyAt(row, i, 3);
      const people = [0, 1].map(() => wearOf(look, own, sand));
      if (x < -halfX - 1.6 || x > halfX + 1.6 || y < -halfY - 1.6 || y > halfY + 1.6) continue;
      pen.at(x, y, 1, (p) => STORIES[order[wrap(i + row * 3, order.length)]]({ pen: p, look, glass, colors: strong, people, light: { clarity }, sand, wood, k: i * 3 + row * 5 + 60 }));
    }

    // The sea: wet sand, clear shallow water, foam in clear edges
    const xs = Array.from({ length: Math.ceil(halfX / 0.045) + 3 }, (_, n) => -halfX - 0.1 + n * 0.09);
    const foam = lerpColor(pale, water, 0.06);
    for (let n = Math.floor((-halfY - 6) / period); n <= Math.ceil((halfY + 6) / period); n++) {
      const edge = (x: number, more: number) => (n * period + shore(x, more)) * facing;
      const back = (x: number) => (n * period + 4.1 + shore(x + 5) * 0.3) * facing;
      const lap = (x: number, scale: number, phase: number) => Math.sqrt(Math.abs(Math.sin(x * scale + phase + Math.sin(x * 0.7 + phase) * 0.5))) * 0.24;
      const area = (color: string, more: (x: number) => number, rim = 0) => pen.form(color, (c) => {
        for (const x of xs) c.lineTo(x, edge(x, more(x)));
        for (const x of [...xs].reverse()) c.lineTo(x, back(x));
        c.closePath();
      }, rim);
      area(withAlpha(ink, 0.13), (x) => -0.3 - lap(x, 0.8, 2) * 0.5);
      area(withAlpha(water, 0.5), (x) => -lap(x, 2.3, 0));
      area(withAlpha(water, 0.5), (x) => 0.62 - lap(x, 1.8, 1.2));
      area(withAlpha(deep(look, water, 0.25), 0.34), (x) => 1.5 - lap(x, 1.5, 2.2));
      const ribbon = (more: (x: number) => number, thick: (x: number) => number) => {
        for (const [by, color] of [[0.05, withAlpha(ink, 0.2)], [0, foam]] as const) pen.form(color, (c) => {
          for (const x of xs) c.lineTo(x + by, edge(x, more(x)) + by);
          for (const x of [...xs].reverse()) c.lineTo(x + by, edge(x, more(x) + thick(x)) + by);
          c.closePath();
        }, 0);
      };
      ribbon((x) => -lap(x, 2.3, 0), (x) => 0.15 + 0.06 * Math.sin(x * 2.7 + 1));
      ribbon((x) => 0.62 - lap(x, 1.8, 1.2), (x) => 0.08 + 0.03 * Math.sin(x * 2.1));
      ribbon((x) => 1.5 - lap(x, 1.5, 2.2), (x) => 0.07 + 0.025 * Math.sin(x * 1.7 + 2));
      // The beach on the other side has foam too
      pen.form(foam, (c) => {
        for (const x of xs) c.lineTo(x, back(x) - 0.03 * facing);
        for (const x of [...xs].reverse()) c.lineTo(x, back(x) + (0.1 + lap(x, 1.7, 0.6) * 0.6) * facing);
        c.closePath();
      }, 0);
      // Fish and small crests where it is deep
      for (let i = Math.floor(-halfX / 1.1) - 1; i <= halfX / 1.1 + 1; i++) {
        const [a, b, c, d] = rolls(pieceAt(i, n, 6), 4);
        const x = (i + a * 0.7) * 1.1;
        const y = mix(edge(x, 1.95), back(x), 0.08 + b * 0.72);
        if (c < 0.5) pen.curve(foam, 0.05, [[x - 0.34, y + 0.05], [x - 0.17, y - 0.05], [x, y + 0.05], [x + 0.17, y - 0.05], [x + 0.34, y + 0.05]]);
        else pen.at(x, y, 0.3 + d * 0.12, (p) => {
          const scales = light(look, strong[Math.floor(d * strong.length)], 0.15);
          p.poly(scales, [[0.5, 0], [1.0, -0.36], [0.88, 0], [1.0, 0.36]], 0.07);
          p.blob(scales, [[-0.9, 0.02], [-0.3, -0.42], [0.3, -0.3], [0.64, 0], [0.3, 0.3], [-0.3, 0.42]], 0.07);
          for (const stripe of [-0.16, 0.16]) p.curve(pale, 0.09, [[stripe, -0.26], [stripe + 0.08, 0], [stripe, 0.26]]);
          p.disc(ink, -0.52, -0.08, 0.075);
        }, 0, d < 0.5);
      }
      for (let i = Math.floor(-halfX / 0.34); i <= halfX / 0.34; i++) {
        const [a, b, c] = rolls(pieceAt(i, n, 5), 3);
        const x = (i + a) * 0.34;
        pen.ball(foam, x, edge(x, 0.24 + b * 0.34), 0.03 + c * 0.05, 0.03 + c * 0.05, 0, 0.012);
      }
      // The next wave brings a spoon
      for (let i = Math.floor((-halfX - offX) / 6) - 1; i <= (halfX - offX) / 6 + 1; i++) {
        const x = offX + i * 6 + 2.4;
        const y = edge(x, 0.52);
        const silver = lerpColor(pale, near(look, 215, 0.5), 0.3);
        pen.at(x, y, 1, (p) => {
          p.at(0.05, 0.08, 1, (q) => {
            q.disc(withAlpha(ink, 0.26), -0.52, 0, 0.27, 0.19);
            q.limb(withAlpha(ink, 0.26), [[-0.3, 0], [0.6, 0]], [0.04, 0.06], 0);
          });
          p.limb(silver, [[-0.3, 0], [0.2, -0.02], [0.52, 0], [0.7, 0]], [0.04, 0.036, 0.055, 0.075], 0.026);
          p.ball(silver, -0.52, 0, 0.28, 0.19, 0, 0.026);
          p.disc(deep(look, silver, 0.24), -0.52, 0.015, 0.21, 0.13);
          p.disc(lerpColor(silver, pale, 0.6), -0.58, 0.05, 0.12, 0.055);
          for (const dx of [0.5, 0.6, 0.7]) p.disc(deep(look, silver, 0.4), dx, 0, 0.017);
          p.curve(foam, 0.05, [[-0.9, 0.16], [-0.6, 0.26], [-0.3, 0.17], [0.0, 0.14], [0.3, 0.13], [0.6, 0.17], [0.86, 0.1]]);
        }, -0.22 * facing);
      }
    }
    ctx.restore();
  },
};
