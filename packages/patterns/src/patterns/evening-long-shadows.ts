import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'figureSize', label: 'Figure Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'shadowPlay', label: 'Shadow Play (obedient to free)', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'square', label: 'Square (empty to lively)', min: 0, max: 1, step: 0.05, defaultValue: 0.65 },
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

// ── People from above. Half the width of the shoulders is one, they walk to the top. ─────────

interface Above {
  p: Pen;
  wear: Wear;
  /** Two colours for the things that they carry */
  a: string;
  b: string;
}
interface Kind {
  /** Left hand, right hand, from above */
  hands: readonly [Dot, Dot];
  under?: (above: Above) => void;
  over?: (above: Above) => void;
  hat?: (above: Above) => void;
  /** The same person as an outline, one unit tall */
  pose?: Partial<Pose>;
  extra?: Extras;
  behind?: (pen: Pen) => void;
}

function drawAbove(above: Above, { hands, under, over, hat }: Kind) {
  const { p, wear } = above;
  const { look } = p;
  const { skin, hair, top, trim, shoe, style, cloth } = wear;
  under?.(above);
  for (const [x, y] of [[-0.34, -0.52], [0.34, 0.46]]) p.ball(shoe, x, y, 0.2, 0.36);
  for (const i of [0, 1]) {
    const side = i ? 1 : -1;
    const shoulder: Dot = [side * 0.82, 0.02];
    const joint = elbow(shoulder, hands[i], 0.72, 0.68, side);
    p.limb(deep(look, top, 0.1), [shoulder, joint, hands[i]], [0.27, 0.23, 0.17]);
    p.ball(skin, hands[i][0], hands[i][1], 0.2);
  }
  const trunk = (c: Ctx) => c.ellipse(0, 0.04, 1.04, 0.52, 0, 0, TAU);
  p.form(top, trunk);
  p.clip(trunk, () => {
    if (cloth === 1) for (const x of [-0.8, -0.4, 0, 0.4, 0.8]) p.line(trim, 0.14, [x, -0.6], [x, 0.7]);
    if (cloth === 2) for (let i = 0; i < 12; i++) p.disc(trim, -0.88 + (i % 6) * 0.35, i < 6 ? -0.2 : 0.3, 0.07);
    if (cloth === 4) p.flat(trim, -1.1, 0.2, 2.2, 0.16);
  });
  p.poly(skin, [[-0.14, -0.62], [0, -0.84], [0.14, -0.62]]);
  for (const side of [-1, 1]) p.ball(skin, side * 0.58, -0.08, 0.13, 0.16);
  if (style === 1) p.ball(hair, 0, 0.56, 0.32, 0.28);
  if (style === 3) for (const side of [-1, 1]) p.blob(hair, [[side * 0.4, 0.2], [side * 0.78, 0.3], [side * 0.92, 0.72], [side * 0.6, 0.6]]);
  if (style === 2) p.blob(hair, [[-0.52, 0], [0.52, 0], [0.48, 0.6], [0, 0.82], [-0.48, 0.6]]);
  p.ball(style === 6 ? skin : hair, 0, -0.06, 0.6, 0.62);
  if (style === 6) p.stroke(hair, 0.16, (c) => c.arc(0, -0.04, 0.52, 0.1, Math.PI - 0.1));
  else if (style === 4) for (let i = 0; i < 8; i++) p.ball(hair, Math.cos(i * 0.785) * 0.42, -0.06 + Math.sin(i * 0.785) * 0.42, 0.25, 0.25, 0, 0.05);
  else {
    const sheen = light(look, hair, 0.24);
    p.curve(sheen, 0.055, [[0.06, -0.6], [0.1, -0.2], [0.02, 0.36]]);
    for (const side of [-1, 1]) p.curve(sheen, 0.045, [[side * 0.12, -0.3], [side * 0.36, -0.08], [side * 0.36, 0.26]]);
  }
  hat?.(above);
  over?.(above);
}

const brim = (p: Pen, color: string, band: string, r = 0.95) => {
  p.ball(color, 0, -0.04, r);
  p.stroke(deep(p.look, color, 0.2), 0.05, (c) => c.arc(0, -0.04, r * 0.82, 0, TAU));
  p.ball(band, 0, -0.04, 0.58);
  p.ball(color, 0, -0.04, 0.48);
};
const blossom = (p: Pen, color: string, middle: string, x: number, y: number, r: number) => {
  for (let i = 0; i < 6; i++) p.ball(color, ...polar(r * 0.7, (i / 6) * TAU, x, y), r * 0.42, r * 0.42, 0, r * 0.12);
  p.disc(middle, x, y, r * 0.36);
};

// ── Outlines. One unit tall, feet at y = 0. ─────────

const WALK: Partial<Pose> = { face: 1, hip: [0, -0.47], neck: [0.02, -0.79], hands: [[-0.17, -0.5], [0.2, -0.52]], feet: [[-0.17, 0], [0.18, 0]], arms: [1, 1], legs: [-1, -1] };
const flatHat = (p: Pen) => {
  p.limb(p.look.ink, [[-1.35, -0.62], [1.35, -0.62]], [0.12, 0.12]);
  p.box(p.look.ink, -0.72, -1.45, 1.44, 0.85, 0.2);
};
const rod = (width: number, ...points: Dot[]) => (p: Pen) => p.limb(p.look.ink, points, [width]);

const KINDS: readonly Kind[] = [
  // Umbrella, just in case
  {
    hands: [[-0.7, -0.5], [0.34, -0.62]],
    over: ({ p, a, b }) => {
      for (let i = 0; i < 8; i++) p.poly(i % 2 ? a : b, [[0.1, -0.2], polar(1.62, (i / 8) * TAU + 0.2, 0.1, -0.2), polar(1.5, ((i + 0.5) / 8) * TAU + 0.2, 0.1, -0.2), polar(1.62, ((i + 1) / 8) * TAU + 0.2, 0.1, -0.2)]);
      p.ball(p.look.ink, 0.1, -0.2, 0.1);
    },
    pose: { ...WALK, hands: [[-0.16, -0.5], [0.14, -0.72]] },
    extra: { held: [null, (p) => {
      p.line(p.look.ink, 0.02, [0, 0.08], [0, -0.5]);
      p.form(p.look.ink, (c) => {
        c.moveTo(-0.36, -0.36);
        c.quadraticCurveTo(-0.24, -0.68, 0, -0.68);
        c.quadraticCurveTo(0.24, -0.68, 0.36, -0.36);
        for (const x of [0.24, 0, -0.24]) c.quadraticCurveTo(x, -0.46, x - 0.12, -0.36);
      });
    }] },
  },
  // Suitcase
  {
    hands: [[-0.75, -0.5], [0.72, 0.62]],
    under: ({ p, a, b }) => {
      p.line(p.look.ink, 0.1, [0.66, 0.6], [0.66, 1.3]);
      p.line(p.look.ink, 0.1, [0.86, 0.6], [0.86, 1.3]);
      p.box(a, 0.2, 1.2, 1.1, 0.72, 0.14);
      for (const x of [0.46, 0.98]) p.line(b, 0.12, [x, 1.22], [x, 1.9]);
    },
    pose: { ...WALK, hands: [[-0.22, -0.4], [0.2, -0.55]] },
    behind: (p) => {
      p.line(p.look.ink, 0.02, [-0.22, -0.4], [-0.42, -0.24]);
      p.at(-0.5, -0.17, 1, (q) => {
        q.box(q.look.ink, -0.13, -0.16, 0.24, 0.32, 0.03);
        for (const x of [-0.08, 0.06]) q.disc(q.look.ink, x, 0.17, 0.03);
      }, 0.35);
    },
  },
  // Balloons
  {
    hands: [[-0.7, -0.45], [0.6, -0.75]],
    over: ({ p, a, b }) => {
      const spots: Dot[] = [[0.9, -2.0], [1.7, -1.5], [1.2, -1.1], [0.3, -1.5], [1.5, -2.3]];
      for (const spot of spots) p.line(p.look.ink, 0.035, [0.6, -0.75], spot);
      spots.forEach(([x, y], i) => {
        p.ball([a, b, p.look.pale][i % 3], x, y, 0.46, 0.5);
        p.disc(light(p.look, [a, b, p.look.pale][i % 3], 0.5), x - 0.16, y - 0.18, 0.1);
      });
    },
    pose: { ...WALK, hands: [[-0.16, -0.5], [0.16, -0.86]] },
    extra: { held: [null, (p) => {
      for (const [x, y] of [[-0.16, -0.5], [0.06, -0.62], [0.27, -0.48], [0.04, -0.38]]) {
        p.line(p.look.ink, 0.011, [0, 0], [x, y]);
        p.ball(p.look.ink, x, y, 0.1, 0.125);
      }
    }] },
  },
  // A tray for table seven
  {
    hands: [[-0.5, -0.5], [1.1, -0.7]],
    over: ({ p, a, b }) => {
      p.ball(lerpColor(p.look.pale, p.look.ink, 0.2), 1.15, -0.9, 0.82);
      p.disc(p.look.pale, 1.15, -0.9, 0.68);
      for (const [x, y, r] of [[0.85, -1.15, 0.24], [1.45, -1.05, 0.26], [1.1, -0.55, 0.28]]) {
        p.ball(a, x, y, r);
        p.disc(b, x, y, r * 0.62);
      }
    },
    pose: { ...WALK, hands: [[-0.12, -0.56], [0.24, -0.92]] },
    extra: { held: [null, (p) => {
      p.ball(p.look.ink, 0.02, -0.05, 0.22, 0.022);
      p.box(p.look.ink, -0.13, -0.2, 0.09, 0.14, 0.02);
      p.box(p.look.ink, 0.0, -0.3, 0.07, 0.24, 0.02);
      p.box(p.look.ink, 0.11, -0.18, 0.1, 0.12, 0.02);
    }] },
  },
  // Pram
  {
    hands: [[-0.34, -0.9], [0.34, -0.9]],
    under: ({ p, a, b, wear }) => {
      for (const [x, y] of [[-0.66, -1.5], [0.66, -1.5], [-0.66, -2.5], [0.66, -2.5]]) p.box(p.look.ink, x - 0.07, y - 0.24, 0.14, 0.48, 0.06);
      p.line(p.look.ink, 0.1, [-0.4, -0.9], [0.4, -0.9]);
      for (const x of [-0.4, 0.4]) p.line(p.look.ink, 0.08, [x, -0.9], [x, -1.4]);
      p.box(a, -0.56, -2.8, 1.12, 1.6, 0.4);
      p.ball(wear.skin, 0, -1.95, 0.26);
      p.box(p.look.pale, -0.42, -2.7, 0.84, 0.62, 0.24);
      p.form(b, (c) => {
        c.moveTo(-0.6, -1.7);
        c.lineTo(-0.6, -1.5);
        c.bezierCurveTo(-0.6, -1.0, 0.6, -1.0, 0.6, -1.5);
        c.lineTo(0.6, -1.7);
        c.quadraticCurveTo(0, -1.44, -0.6, -1.7);
      });
    },
    pose: { ...WALK, neck: [0.05, -0.79], hands: [[0.22, -0.52], [0.25, -0.5]] },
    behind: (p) => {
      p.line(p.look.ink, 0.02, [0.22, -0.52], [0.36, -0.34]);
      p.form(p.look.ink, (c) => {
        c.moveTo(0.32, -0.36);
        c.lineTo(0.72, -0.36);
        c.quadraticCurveTo(0.7, -0.13, 0.52, -0.13);
        c.quadraticCurveTo(0.34, -0.13, 0.32, -0.36);
        c.arc(0.44, -0.36, 0.15, Math.PI, Math.PI * 1.75);
        c.lineTo(0.44, -0.36);
      });
      for (const x of [0.41, 0.63]) p.disc(p.look.ink, x, -0.06, 0.06);
    },
  },
  // The cello goes along
  {
    hands: [[-0.72, -0.55], [0.72, -0.5]],
    over: ({ p, a, b }) => p.at(0, 0.72, 1, (q) => {
      q.blob(a, [[0, 1.5], [0.7, 1.24], [0.5, 0.72], [0.56, 0.2], [0.16, -0.06], [0.13, -0.8], [-0.13, -0.8], [-0.16, -0.06], [-0.56, 0.2], [-0.5, 0.72], [-0.7, 1.24]]);
      q.curve(b, 0.09, [[-0.4, 0.95], [0, 1.08], [0.4, 0.95]]);
      q.ball(b, 0, 0.34, 0.12);
    }, 0.5),
    pose: WALK,
    behind: (p) => p.at(-0.14, -0.62, 1, (q) => q.blob(q.look.ink, [[0, 0.42], [0.17, 0.34], [0.12, 0.18], [0.14, 0.04], [0.045, -0.06], [0.035, -0.5], [-0.035, -0.5], [-0.045, -0.06], [-0.14, 0.04], [-0.12, 0.18], [-0.17, 0.34]]), -0.18),
  },
  // Too many bags
  {
    hands: [[-1.1, 0.1], [1.1, 0.1]],
    over: ({ p, a, b }) => {
      for (const [x, y, color, turn] of [[-1.35, 0.42, a, 0.2], [1.35, 0.42, b, -0.2], [-1.5, -0.2, p.look.pale, -0.1]] as const) p.at(x, y, 1, (q) => {
        q.box(color, -0.26, -0.44, 0.52, 0.88, 0.05);
        q.flat(deep(q.look, color, 0.5), -0.15, -0.32, 0.3, 0.64, 0.04);
        q.arc(q.look.ink, 0.05, -0.02, 0, 0.18, -1.2, 1.2);
      }, turn);
      for (let i = 0; i < 3; i++) p.limb(near(p.look, 110, 0.55), [[1.35, 0.4], [1.2 + i * 0.16, 0.0]], [0.05, 0.09]);
    },
    pose: { ...WALK, hands: [[-0.22, -0.46], [0.24, -0.46]], arms: [1, -1] },
    extra: { held: [0, 1].map(() => (p: Pen) => {
      p.stroke(p.look.ink, 0.014, (c) => c.arc(0, 0.06, 0.05, Math.PI, 0));
      p.box(p.look.ink, -0.085, 0.06, 0.17, 0.21, 0.01);
    }) as [(p: Pen) => void, (p: Pen) => void] },
  },
  // By bicycle
  {
    hands: [[-0.62, -0.92], [0.62, -0.92]],
    under: ({ p, a }) => {
      for (const y of [-1.75, 1.5]) p.box(p.look.ink, -0.09, y - 0.62, 0.18, 1.24, 0.09);
      p.limb(a, [[0, -1.3], [0, 1.1]], [0.09, 0.09]);
      p.limb(lerpColor(p.look.ink, p.look.pale, 0.3), [[-0.68, -0.92], [0, -1.12], [0.68, -0.92]], [0.075, 0.075, 0.075]);
      p.box(near(p.look, 32, 0.55), -0.4, -1.8, 0.8, 0.5, 0.1);
      for (const x of [-0.18, 0.02, 0.2]) p.ball(near(p.look, 80, 0.62), x, -1.58, 0.15);
    },
    pose: { face: 1, hip: [-0.1, -0.5], neck: [0.06, -0.8], hands: [[0.26, -0.56], [0.27, -0.56]], feet: [[-0.02, -0.07], [0.08, -0.2]], arms: [1, 1], legs: [-1, -1] },
    behind: (p) => {
      for (const x of [-0.27, 0.32]) {
        p.stroke(p.look.ink, 0.03, (c) => c.arc(x, -0.2, 0.19, 0, TAU));
        for (let i = 0; i < 4; i++) p.line(p.look.ink, 0.01, polar(0.19, i * 0.785, x, -0.2), polar(-0.19, i * 0.785, x, -0.2));
      }
      p.line(p.look.ink, 0.026, [-0.27, -0.2], [0.02, -0.18], [0.23, -0.42], [-0.1, -0.42], [-0.27, -0.2]);
      p.line(p.look.ink, 0.026, [-0.1, -0.46], [0.02, -0.18]);
      p.line(p.look.ink, 0.026, [0.32, -0.2], [0.22, -0.55], [0.29, -0.56]);
    },
  },
  // A very large ice cream
  {
    hands: [[-0.7, -0.4], [0.3, -0.95]],
    over: ({ p, a, b }) => {
      p.ball(near(p.look, 34, 0.62), 0.3, -1.1, 0.42);
      p.ball(a, 0.16, -1.16, 0.32);
      p.ball(b, 0.46, -1.22, 0.32);
      p.ball(p.look.pale, 0.32, -0.98, 0.3);
      p.ball(near(p.look, 0, 0.5), 0.32, -1.04, 0.11);
    },
    pose: { ...WALK, hands: [[-0.16, -0.5], [0.2, -0.74]] },
    extra: { held: [null, (p) => {
      p.poly(p.look.ink, [[-0.08, -0.12], [0.08, -0.12], [0, 0.1]]);
      for (const [x, y] of [[-0.05, -0.17], [0.05, -0.17], [0, -0.27], [0.0, -0.36]]) p.disc(p.look.ink, x, y, 0.075 - (y < -0.3 ? 0.035 : 0));
    }] },
  },
  // Ladder, mind your heads
  {
    hands: [[-0.75, -0.4], [0.76, -0.35]],
    over: ({ p, b }) => p.at(0.72, -0.1, 1, (q) => {
      const wood = near(q.look, 34, 0.6);
      for (let i = -4; i <= 4; i++) q.limb(b, [[-0.2, i * 0.46], [0.2, i * 0.46]], [0.05, 0.05]);
      for (const x of [-0.22, 0.22]) q.limb(wood, [[x, -2.2], [x, 2.2]], [0.075, 0.075]);
    }, 0.1),
    pose: { ...WALK, hands: [[-0.16, -0.5], [0.12, -0.74]] },
    behind: (p) => p.at(0.02, -0.78, 1, (q) => {
      for (const y of [-0.055, 0.055]) q.line(q.look.ink, 0.024, [-0.52, y], [0.56, y]);
      for (let i = 0; i < 8; i++) q.line(q.look.ink, 0.018, [-0.45 + i * 0.135, -0.055], [-0.45 + i * 0.135, 0.055]);
    }, -0.08),
  },
  // Dinner for the whole office
  {
    hands: [[-0.62, -0.95], [0.62, -0.95]],
    over: ({ p, a, b }) => {
      for (const [d, turn] of [[0.14, 0.1], [0.07, -0.05], [0, 0.04]]) p.at(0, -1.5 + d, 1, (q) => q.box(q.look.pale, -0.72, -0.72, 1.44, 1.44, 0.06), turn);
      p.ball(a, 0, -1.5, 0.5);
      for (const [x, y] of [[-0.2, -1.62], [0.18, -1.7], [0.06, -1.3], [-0.2, -1.3]]) p.disc(b, x, y, 0.1);
    },
    pose: { ...WALK, hands: [[0.2, -0.58], [0.22, -0.55]] },
    extra: { lap: (p) => {
      for (let i = 0; i < 7; i++) p.at(0.3 + Math.sin(i * 0.9) * 0.018, -0.58 - i * 0.07, 1, (q) => q.box(q.look.ink, -0.14, -0.03, 0.28, 0.052, 0.008), Math.sin(i * 1.7) * 0.05);
    } },
  },
  // The one with the broom
  {
    hands: [[-0.3, -0.7], [0.44, -0.45]],
    over: ({ p, a }) => {
      p.limb(near(p.look, 34, 0.55), [[0.62, -0.1], [-0.75, -1.65]], [0.06, 0.06]);
      p.at(-0.82, -1.75, 1, (q) => {
        q.box(near(q.look, 45, 0.7), -0.55, -0.34, 1.1, 0.34, 0.06);
        q.box(a, -0.55, -0.06, 1.1, 0.18, 0.06);
      }, -0.72);
    },
    pose: { ...WALK, neck: [0.06, -0.78], hands: [[0.14, -0.68], [0.24, -0.48]] },
    extra: { lap: (p) => {
      p.line(p.look.ink, 0.024, [0.08, -0.86], [0.4, -0.12]);
      p.poly(p.look.ink, [[0.33, -0.14], [0.44, -0.19], [0.58, 0], [0.36, 0]]);
    } },
  },
  // Reads while walking
  {
    hands: [[-0.78, -0.95], [0.78, -0.95]],
    over: ({ p, b }) => {
      p.poly(p.look.pale, [[-1.05, -1.32], [0, -1.12], [1.05, -1.32], [1.05, -0.78], [0, -0.6], [-1.05, -0.78]]);
      p.line(lerpColor(p.look.pale, p.look.ink, 0.4), 0.04, [0, -1.12], [0, -0.6]);
      for (const side of [-1, 1]) {
        p.facet(b, [side * 0.2, -1.0], [side * 0.62, -1.08], [side * 0.62, -0.86], [side * 0.2, -0.78]);
        p.line(lerpColor(p.look.pale, p.look.ink, 0.45), 0.04, [side * 0.74, -1.12], [side * 0.92, -1.15]);
        p.line(lerpColor(p.look.pale, p.look.ink, 0.45), 0.04, [side * 0.74, -0.98], [side * 0.92, -1.01]);
      }
    },
    pose: { ...WALK, hands: [[0.17, -0.72], [0.2, -0.68]] },
    extra: { lap: (p) => p.poly(p.look.ink, [[0.16, -0.92], [0.34, -0.98], [0.36, -0.62], [0.17, -0.58]]) },
  },
  // Flowers for somebody
  {
    hands: [[-0.7, 0.35], [0.4, -0.85]],
    over: ({ p, a, b }) => {
      p.poly(p.look.pale, [[0.3, -0.6], [-0.2, -1.3], [0.95, -1.4]]);
      for (const [x, y, c] of [[0.0, -1.35, 0], [0.38, -1.2, 1], [0.76, -1.42, 0], [0.18, -1.7, 1], [0.6, -1.75, 0]] as const) blossom(p, c ? b : a, c ? a : p.look.pale, x, y, 0.28);
    },
    pose: { ...WALK, hands: [[-0.14, -0.56], [0.22, -0.7]] },
    extra: { held: [null, (p) => {
      p.poly(p.look.ink, [[0, 0.1], [-0.12, -0.18], [0.14, -0.18]]);
      for (const [x, y] of [[-0.12, -0.24], [0, -0.32], [0.13, -0.24], [0.02, -0.2]]) blossom(p, p.look.ink, p.look.ink, x, y, 0.075);
    }] },
  },
  // On a skateboard
  {
    hands: [[-1.35, -0.1], [1.35, 0.05]],
    under: ({ p, a, b }) => {
      for (const y of [-0.9, 0.9]) p.limb(p.look.pale, [[-0.42, y], [0.42, y]], [0.13, 0.13]);
      p.box(a, -0.36, -1.5, 0.72, 3, 0.36);
      p.line(b, 0.1, [-0.2, -1.2], [0.2, -0.8]);
      p.line(b, 0.1, [-0.2, 1.2], [0.2, 0.8]);
    },
    pose: { face: 1, hip: [0, -0.5], neck: [0.04, -0.8], hands: [[-0.3, -0.86], [0.34, -0.72]], feet: [[-0.13, -0.07], [0.15, -0.07]], arms: [-1, 1], legs: [-1, -1] },
    behind: (p) => {
      p.limb(p.look.ink, [[-0.3, -0.1], [-0.22, -0.055], [0.22, -0.055], [0.3, -0.1]], [0.018, 0.018]);
      for (const x of [-0.16, 0.16]) p.disc(p.look.ink, x, -0.022, 0.03);
    },
  },
  // A hat as large as a table
  {
    hands: [[-0.72, -0.4], [0.95, -0.3]],
    hat: ({ p, a, b }) => {
      brim(p, a, b, 1.32);
      for (const [x, y] of [[0.5, 0.25], [0.68, -0.06], [0.42, -0.36]]) blossom(p, b, p.look.pale, x, y, 0.2);
    },
    over: ({ p }) => p.at(1.2, -0.62, 1, (q) => {
      q.ball(near(q.look, 32, 0.52), 0, 0, 0.5, 0.36);
      for (const [x, y] of [[-0.2, 0], [0.05, -0.08], [0.24, 0.06]]) q.ball(near(q.look, 10, 0.55), x, y, 0.17);
      q.limb(near(q.look, 32, 0.4), [[0, -0.36], [0, 0.36]], [0.05, 0.05]);
    }, 0.3),
    pose: WALK,
    extra: {
      hat: (p) => {
        p.limb(p.look.ink, [[-2.1, -0.5], [0, -0.66], [2.1, -0.5]], [0.1, 0.13, 0.1]);
        p.blob(p.look.ink, [[-0.9, -0.6], [-0.7, -1.4], [0, -1.6], [0.7, -1.4], [0.9, -0.6]]);
        p.ball(p.look.ink, 0.8, -0.95, 0.32);
      },
      held: [null, (p) => {
        p.stroke(p.look.ink, 0.018, (c) => c.ellipse(0, 0.08, 0.1, 0.1, 0, Math.PI, 0));
        p.form(p.look.ink, (c) => c.ellipse(0, 0.08, 0.13, 0.12, 0, 0, Math.PI));
      }],
    },
  },
  // Three balls and no time to look
  {
    hands: [[-0.7, -0.85], [0.7, -0.85]],
    over: ({ p, a, b }) => {
      for (const [x, y, color] of [[-0.55, -1.35, a], [0.1, -1.75, b], [0.66, -1.3, p.look.pale]] as const) p.ball(color, x, y, 0.25);
      p.arc(p.look.pale, 0.05, 0, -1.0, 1.05, -2.3, -1.9);
    },
    pose: { ...WALK, face: 0, feet: [[-0.09, 0], [0.09, 0]], hands: [[-0.22, -0.68], [0.22, -0.68]], legs: [0, 0], arms: [1, -1] },
    extra: { lap: (p) => {
      for (const [x, y] of [[-0.28, -0.84], [-0.18, -1.1], [0.02, -1.22], [0.22, -1.08], [0.28, -0.82]]) p.disc(p.look.ink, x, y, 0.052);
    } },
  },
  // Fresh from the market
  {
    hands: [[-0.55, -0.9], [0.62, -0.8]],
    over: ({ p, a }) => p.at(0.05, -1.12, 1, (q) => {
      const scale = lerpColor(near(q.look, 200, 0.62), q.look.pale, 0.2);
      q.blob(scale, [[-1.3, -0.02], [-0.7, -0.4], [0.2, -0.36], [0.85, -0.08], [1.4, -0.42], [1.26, 0], [1.4, 0.42], [0.85, 0.08], [0.2, 0.32], [-0.7, 0.32]]);
      q.arc(deep(q.look, scale, 0.45), 0.06, -0.95, 0, 0.34, -0.9, 0.9);
      q.disc(q.look.ink, -0.92, -0.1, 0.06);
      q.line(a, 0.09, [0.1, -0.36], [0.1, 0.3]);
    }, -0.12),
    pose: { ...WALK, hands: [[0.12, -0.6], [0.22, -0.56]] },
    extra: { lap: (p) => p.at(0.2, -0.62, 1, (q) => q.blob(q.look.ink, [[-0.34, 0], [-0.2, -0.1], [0.06, -0.1], [0.24, -0.02], [0.4, -0.13], [0.36, 0], [0.4, 0.13], [0.24, 0.03], [0.06, 0.09], [-0.2, 0.08]]), -0.15) },
  },
];

/** What a shadow does when nobody looks. Feet at y = 0, about one unit tall. */
const FREE: readonly ((pen: Pen, wear: Wear) => void)[] = [
  // Dances on one leg
  (p, w) => {
    drawPerson(p, { ...w, cut: 'trousers', cloth: 0 }, posed({ face: 1, hip: [0.02, -0.5], neck: [-0.03, -0.81], hands: [[-0.26, -1.0], [0.27, -0.98]], feet: [[0, 0], [0.42, -0.58]], arms: [-1, 1], legs: [-1, -1] }));
    p.form(p.look.ink, (c) => {
      c.ellipse(0.02, -0.5, 0.31, 0.07, -0.12, 0, TAU);
      for (let i = 0; i < 9; i++) c.ellipse(-0.27 + i * 0.072, -0.49 - i * 0.008, 0.045, 0.06, 0, 0, TAU);
    });
  },
  // A deep bow, hat in hand
  (p, w) => drawPerson(p, { ...w, cut: 'trousers' }, posed({ face: 1, hip: [-0.08, -0.48], neck: [0.17, -0.6], hands: [[-0.32, -0.74], [0.32, -0.2]], feet: [[-0.14, 0], [0.14, 0]], arms: [-1, 1], legs: [-1, 0], nod: 0.7 }), { held: [null, (q) => {
    q.at(0.03, 0.05, 0.1, (h) => flatHat(h), 2.4);
  }] }),
  // Flies a kite
  (p, w) => {
    p.at(-0.12, 0, 0.72, (q) => drawPerson(q, w, posed({ ...WALK, neck: [-0.06, -0.78], hands: [[0.12, -0.92], [0.2, -0.84]] })));
    p.curve(p.look.ink, 0.011, [[0, -0.66], [0.12, -0.76], [0.2, -1.0]]);
    p.at(0.24, -1.12, 1, (q) => {
      q.poly(q.look.ink, [[0, -0.2], [0.13, -0.03], [0, 0.2], [-0.13, -0.03]]);
      q.curve(q.look.ink, 0.012, [[0, 0.2], [0.07, 0.3], [0.0, 0.38], [0.08, 0.48]]);
      for (const [x, y] of [[0.06, 0.29], [0.01, 0.38], [0.07, 0.47]]) q.poly(q.look.ink, [[x - 0.05, y - 0.03], [x + 0.05, y + 0.03], [x + 0.05, y - 0.03], [x - 0.05, y + 0.03]]);
    }, 0.35);
  },
  // A dinosaur, but a polite one
  (p) => {
    const { ink } = p.look;
    p.limb(ink, [[-0.02, -0.34], [-0.26, -0.2], [-0.5, -0.24], [-0.62, -0.4]], [0.16, 0.11, 0.055, 0.012]);
    p.limb(ink, [[0.02, -0.36], [0.06, -0.62], [0.12, -0.86]], [0.18, 0.15, 0.09]);
    for (const [x, d] of [[-0.06, -0.05], [0.1, 0.06]]) p.limb(ink, [[x, -0.28], [x + d + 0.07, -0.15], [x + d, -0.03], [x + d + 0.11, -0.02]], [0.1, 0.06, 0.042, 0.026]);
    p.blob(ink, [[0.02, -0.98], [0.16, -1.1], [0.4, -1.02], [0.46, -0.93], [0.24, -0.9], [0.1, -0.8]]);
    p.blob(ink, [[0.1, -0.88], [0.24, -0.86], [0.4, -0.8], [0.26, -0.77], [0.08, -0.78]]);
    for (const y of [-0.62, -0.56]) p.limb(ink, [[0.16, y], [0.27, y + 0.03], [0.31, y - 0.02]], [0.032, 0.022, 0.016]);
    for (const [x, y] of [[0.02, -0.98], [-0.03, -0.84], [-0.08, -0.7], [-0.15, -0.54], [-0.24, -0.38], [-0.38, -0.31]]) p.facet(ink, [x + 0.05, y - 0.07], [x - 0.11, y - 0.05], [x + 0.02, y + 0.08]);
  },
  // Stands on its hands: the shoes of its owner are now gloves
  (p, w) => p.at(0, -1.0, 1, (q) => drawPerson(q, { ...w, cut: 'trousers' }, posed({ face: 0, hip: [0, -0.5], neck: [0, -0.8], hands: [[-0.12, -1.0], [0.12, -1.0]], feet: [[-0.2, -0.1], [0.24, -0.02]], arms: [-1, 1], legs: [1, -1] })), Math.PI),
  // Wears a cape
  (p, w) => {
    p.blob(p.look.ink, [[0.02, -0.82], [-0.14, -0.78], [-0.4, -0.52], [-0.62, -0.2], [-0.44, -0.24], [-0.36, -0.12], [-0.22, -0.2], [-0.1, -0.1], [0.02, -0.4]]);
    drawPerson(p, { ...w, cut: 'trousers', cloth: 0 }, posed({ face: 1, hands: [[-0.16, -0.5], [0.24, -1.12]], feet: [[-0.15, 0], [0.15, 0]], arms: [1, 1], legs: [-1, -1] }));
    p.ball(p.look.ink, 0.23, -1.09, 0.05);
  },
  // Rides on a giraffe
  (p, w) => {
    const { ink } = p.look;
    for (const [x, d] of [[-0.2, -0.05], [-0.12, 0.05], [0.13, -0.04], [0.21, 0.06]]) p.limb(ink, [[x, -0.42], [x + d * 0.4, -0.2], [x + d, -0.01]], [0.042, 0.028, 0.028]);
    p.blob(ink, [[-0.3, -0.42], [-0.24, -0.56], [0.12, -0.62], [0.28, -0.56], [0.26, -0.38], [-0.1, -0.36]]);
    p.limb(ink, [[0.2, -0.5], [0.32, -0.8], [0.4, -1.14]], [0.1, 0.06, 0.045]);
    p.blob(ink, [[0.34, -1.12], [0.4, -1.22], [0.6, -1.14], [0.6, -1.08], [0.44, -1.06]]);
    for (const x of [0.38, 0.43]) p.limb(ink, [[x, -1.18], [x - 0.01, -1.3]], [0.012, 0.024]);
    p.limb(ink, [[-0.28, -0.48], [-0.36, -0.28]], [0.014, 0.026]);
    p.at(-0.02, -0.34, 0.6, (q) => drawPerson(q, w, posed({ face: 1, hip: [0, -0.4], neck: [-0.03, -0.72], hands: [[0.2, -0.66], [0.26, -1.04]], feet: [[0.1, -0.06], [0.14, -0.04]], arms: [1, 1] }), { hat: flatHat }));
  },
  // Too many arms for one job
  (p, w) => {
    const { ink } = p.look;
    drawPerson(p, w, posed({ hands: [[-0.2, -0.5], [0.2, -0.5]] }));
    for (const side of [-1, 1]) {
      for (const [a, b, c] of [[[0.2, -0.86], [0.34, -1.0], [0.3, -1.16]], [[0.26, -0.72], [0.44, -0.8], [0.5, -0.94]], [[0.24, -0.6], [0.42, -0.58], [0.52, -0.66]]] as const) p.limb(ink, [[side * 0.05, -0.72], [side * a[0], a[1]], [side * b[0], b[1]], [side * c[0], c[1]]], [0.05, 0.045, 0.035, 0.024]);
    }
    p.ball(ink, -0.3, -1.22, 0.07);
    p.box(ink, 0.24, -1.3, 0.13, 0.13, 0.02);
    p.poly(ink, [[0.5, -1.1], [0.42, -0.94], [0.6, -0.94]]);
    p.ball(ink, -0.52, -1.0, 0.06);
    p.limb(ink, [[0.44, -0.62], [0.62, -0.7]], [0.02, 0.04]);
    p.limb(ink, [[-0.52, -0.52], [-0.52, -0.8]], [0.014, 0.014]);
  },
  // Chases a butterfly
  (p, w) => {
    const { ink } = p.look;
    p.at(-0.12, 0, 0.94, (q) => drawPerson(q, w, posed({ face: 1, hip: [0, -0.5], neck: [0.08, -0.8], hands: [[-0.24, -0.72], [0.28, -0.94]], feet: [[-0.3, -0.16], [0.16, 0]], arms: [-1, 1], legs: [-1, -1] })));
    p.line(ink, 0.018, [0.1, -0.8], [0.3, -1.12]);
    p.stroke(ink, 0.02, (c) => c.ellipse(0.35, -1.2, 0.1, 0.09, 0.5, 0, TAU));
    p.blob(ink, [[0.28, -1.26], [0.16, -1.36], [0.06, -1.28], [0.2, -1.12]]);
    for (const side of [-1, 1]) p.blob(ink, [[0.56, -0.92], [0.56 + side * 0.09, -1.04], [0.56 + side * 0.14, -0.95], [0.56 + side * 0.05, -0.9], [0.56 + side * 0.1, -0.81]]);
  },
  // Skips
  (p, w) => {
    p.stroke(p.look.ink, 0.017, (c) => {
      c.moveTo(-0.26, -0.6);
      c.bezierCurveTo(-0.6, -1.5, 0.6, -1.5, 0.26, -0.6);
    });
    drawPerson(p, w, posed({ face: 0, hands: [[-0.26, -0.62], [0.26, -0.62]], feet: [[-0.08, 0], [0.12, -0.2]], legs: [0, -1], arms: [1, -1] }));
  },
  // Thinks it is a bird
  (p, w) => {
    const { ink } = p.look;
    for (const side of [-1, 1]) {
      p.blob(ink, [[side * 0.03, -0.78], [side * 0.28, -1.02], [side * 0.56, -1.08], [side * 0.6, -0.9], [side * 0.5, -0.86], [side * 0.5, -0.72], [side * 0.38, -0.72], [side * 0.36, -0.58], [side * 0.22, -0.62], [side * 0.05, -0.52]]);
    }
    drawPerson(p, w, posed({ face: 0, feet: [[-0.07, 0], [0.07, 0]], hands: [[-0.2, -0.9], [0.2, -0.9]], arms: [-1, 1] }));
    p.poly(ink, [[-0.05, -1.0], [-0.02, -1.14], [0.05, -1.0]]);
  },
  // Plays the double bass
  (p, w) => {
    const { ink } = p.look;
    p.at(0.2, -0.02, 1, (q) => {
      q.blob(ink, [[0, -0.02], [0.18, -0.08], [0.14, -0.26], [0.16, -0.4], [0.04, -0.5], [0.032, -0.98], [-0.032, -0.98], [-0.04, -0.5], [-0.16, -0.4], [-0.14, -0.26], [-0.18, -0.08]]);
      q.disc(ink, 0, -1.02, 0.06);
      q.line(ink, 0.016, [-0.3, -0.38], [0.3, -0.26]);
    }, 0.1);
    drawPerson(p, w, posed({ face: 1, hip: [-0.08, -0.47], neck: [-0.05, -0.79], hands: [[0.0, -0.4], [0.24, -0.8]], feet: [[-0.2, 0], [-0.02, 0]], arms: [1, 1], legs: [-1, -1] }), { hat: flatHat });
  },
];

// ── Trees, lamps, pigeons ─────────

const treeShade = (p: Pen, arm?: Dot) => {
  const { ink } = p.look;
  p.limb(ink, [[0, 0], [0.01, -0.3], [0, -0.62]], [0.075, 0.05, 0.05]);
  p.limb(ink, [[0, -0.4], [-0.16, -0.56], [-0.2, -0.7]], [0.03, 0.025, 0.02]);
  for (const [x, y, r] of [[0, -0.86, 0.25], [-0.22, -0.74, 0.17], [0.22, -0.78, 0.17], [-0.13, -1.0, 0.18], [0.14, -1.03, 0.17]]) p.disc(ink, x, y, r);
  for (let i = 0; i < 12; i++) p.disc(ink, ...polar(0.36, i * 0.52, 0, -0.86), 0.055);
  if (arm) {
    p.limb(ink, [[0.0, -0.36], [arm[0] * 0.55, arm[1] - 0.1], [arm[0], arm[1]]], [0.045, 0.036, 0.028]);
    for (const [dx, dy] of [[0.05, -0.05], [0.08, 0], [0.05, 0.045]]) p.limb(ink, [arm, [arm[0] + dx * Math.sign(arm[0]), arm[1] + dy]], [0.018, 0.013]);
  }
};
const lampShade = (p: Pen, bow: number) => {
  const { ink } = p.look;
  p.limb(ink, [[0, 0], [0, -0.45], [bow * 0.12, -0.86], [bow * 0.42, -0.98 + bow * 0.12]], [0.045, 0.026, 0.024, 0.024]);
  p.box(ink, -0.07, -0.05, 0.14, 0.06, 0.02);
  p.at(bow * 0.42, -0.98 + bow * 0.12, 1, (q) => {
    q.poly(ink, [[-0.1, 0.0], [0.1, 0.0], [0.07, 0.2], [-0.07, 0.2]]);
    q.poly(ink, [[-0.14, 0.01], [0.14, 0.01], [0, -0.11]]);
    if (bow > 0.3) q.at(0.02, -0.08, 0.1, flatHat);
  }, bow * 1.1);
};
const dogShade = (p: Pen) => {
  const { ink } = p.look;
  p.blob(ink, [[-0.2, -0.3], [0.12, -0.32], [0.2, -0.2], [0.12, -0.13], [-0.18, -0.13]]);
  for (const x of [-0.16, -0.1, 0.09, 0.15]) p.limb(ink, [[x, -0.18], [x, -0.01]], [0.028, 0.02]);
  p.limb(ink, [[-0.19, -0.28], [-0.28, -0.42]], [0.022, 0.012]);
  p.blob(ink, [[0.1, -0.3], [0.13, -0.42], [0.25, -0.42], [0.36, -0.34], [0.34, -0.29], [0.2, -0.27]]);
  p.limb(ink, [[0.14, -0.4], [0.09, -0.29]], [0.026, 0.034]);
};
const dragonShade = (p: Pen) => {
  const { ink } = p.look;
  p.limb(ink, [[-0.72, -0.16], [-0.5, -0.04], [-0.26, -0.14], [0, -0.34], [0.22, -0.5], [0.3, -0.74], [0.42, -0.86]], [0.012, 0.045, 0.09, 0.16, 0.13, 0.075, 0.06]);
  p.blob(ink, [[0.34, -0.9], [0.44, -1.0], [0.68, -0.93], [0.66, -0.86], [0.48, -0.83]]);
  p.blob(ink, [[0.38, -0.86], [0.56, -0.8], [0.62, -0.75], [0.44, -0.74]]);
  for (const [x, y] of [[0.36, -1.08], [0.44, -1.12]]) p.limb(ink, [[x + 0.04, -0.94], [x, y]], [0.024, 0.008]);
  for (const x of [-0.12, 0.12]) p.limb(ink, [[x, -0.3], [x + 0.05, -0.14], [x, -0.03], [x + 0.1, -0.02]], [0.08, 0.05, 0.036, 0.022]);
  p.blob(ink, [[0.02, -0.42], [-0.1, -0.8], [-0.44, -1.06], [-0.4, -0.84], [-0.56, -0.78], [-0.38, -0.66], [-0.46, -0.52], [-0.24, -0.5]]);
  p.facet(ink, [-0.72, -0.24], [-0.84, -0.14], [-0.68, -0.08]);
};
const eagleShade = (p: Pen) => {
  for (const side of [-1, 1]) p.blob(p.look.ink, [[0, -0.36], [side * 0.18, -0.56], [side * 0.46, -0.6], [side * 0.42, -0.46], [side * 0.32, -0.44], [side * 0.3, -0.34], [side * 0.2, -0.34], [side * 0.05, -0.2]]);
  p.blob(p.look.ink, [[0, -0.6], [0.07, -0.44], [0.06, -0.2], [0.09, 0], [-0.09, 0], [-0.06, -0.2], [-0.07, -0.44]]);
  p.facet(p.look.ink, [0.02, -0.6], [0.13, -0.56], [0.03, -0.51]);
};

const treeAbove = (p: Pen, leaf: string) => {
  const { look } = p;
  p.ball(lerpColor(look.ink, look.pale, 0.3), 0, 0, 1.5, 1.5, 0, 0);
  p.disc(near(look, 28, 0.4), 0, 0, 1.35);
  const crown = (r: number, color: string, count: number, lump: number, phase: number) => p.form(color, (c) => {
    for (let i = 0; i <= count * 4; i++) {
      const angle = (i / (count * 4)) * TAU;
      c.lineTo(...polar(r + Math.abs(Math.sin((angle * count) / 2 + phase)) * lump, angle));
    }
    c.closePath();
  });
  crown(1.75, leaf, 11, 0.34, 0);
  p.at(-0.12, 0.14, 1, () => crown(1.2, light(look, leaf, 0.16), 9, 0.28, 0.6));
  p.at(-0.2, 0.24, 1, () => crown(0.62, light(look, leaf, 0.32), 7, 0.24, 0.2));
};

interface Set {
  /** The pen stands at the feet, x runs across the shadows. Shadows go up. */
  shade: (n: number, draw: (pen: Pen) => void, size?: number) => void;
  /** Somebody or something from above; `n` across, `d` along the shadow */
  above: (n: number, d: number, size: number, draw: (pen: Pen) => void, turn?: number) => void;
  walker: (index: number) => { kind: Kind; wear: Wear; a: string; b: string; free: boolean };
  plain: (pen: Pen, index: number) => void;
  leaf: string;
  tint: (index: number) => string;
  own: readonly number[];
}
const PERSON = 0.118;
const stand = (set: Set, n: number, index: number, turn: number) => {
  const { kind, wear, a, b } = set.walker(index);
  set.above(n, 0, PERSON * (wear.child ? 0.8 : 1), (p) => drawAbove({ p, wear, a, b }, kind), turn);
};

/** Scenes for two, 1.1 units wide around n = 0 */
const PAIRS: readonly ((set: Set, free: boolean) => void)[] = [
  // How do you do, said the tree
  (set, free) => {
    set.shade(0.3, (p) => treeShade(p, free ? [-0.5, -0.6] : undefined));
    const { wear } = set.walker(1);
    if (free) set.shade(-0.3, (p) => drawPerson(p, wear, posed({ ...WALK, face: 1, neck: [0.06, -0.78], hands: [[-0.2, -0.9], [0.32, -0.6]], arms: [-1, 1], nod: 0.15 }), { held: [(q) => q.at(0, -0.02, 0.1, flatHat, -0.5), null] }));
    else set.shade(-0.3, (p) => set.plain(p, 1));
    set.above(0.3, 0, 0.115, (p) => treeAbove(p, set.leaf));
    stand(set, -0.3, 1, set.own[4] * 2 - 2.4);
  },
  // Two who do not know each other yet
  (set, free) => {
    const [one, two] = [set.walker(1), set.walker(2)];
    if (free) {
      set.shade(-0.25, (p) => drawPerson(p, { ...one.wear, cut: 'trousers' }, posed({ face: 1, neck: [0.08, -0.8], hands: [[0.24, -0.6], [0.36, -0.92]], feet: [[-0.1, 0], [0.13, 0]], arms: [1, 1], legs: [-1, -1] })));
      set.shade(0.25, (p) => drawPerson(p, { ...two.wear, cut: 'dress', style: 1 }, posed({ face: -1, neck: [0.04, -0.77], hands: [[-0.28, -0.92], [-0.2, -0.76]], feet: [[-0.09, 0], [0.24, -0.18]], arms: [-1, -1], legs: [1, 1], nod: 0.12 })));
    } else {
      set.shade(-0.25, (p) => set.plain(p, 1));
      set.shade(0.25, (p) => set.plain(p, 2));
    }
    stand(set, -0.25, 1, -1.5);
    stand(set, 0.25, 2, 1.7);
  },
  // The lamp takes off its hat to the dog
  (set, free) => {
    set.shade(-0.36, (p) => lampShade(p, free ? 0.9 : 0.12));
    if (free) set.shade(0.24, (p) => p.at(0, 0, 0.8, (q) => {
      // The dog stands up for that
      const { ink } = q.look;
      q.limb(ink, [[0, -0.2], [0.02, -0.5], [0, -0.74]], [0.14, 0.13, 0.09]);
      for (const x of [-0.09, 0.1]) q.limb(ink, [[x, -0.24], [x + 0.03, -0.02], [x - 0.09, -0.02]], [0.075, 0.045, 0.028]);
      q.limb(ink, [[0.1, -0.2], [0.26, -0.12], [0.34, -0.26]], [0.035, 0.03, 0.014]);
      q.blob(ink, [[0.1, -0.94], [-0.06, -1.02], [-0.3, -0.9], [-0.3, -0.83], [-0.1, -0.78], [0.08, -0.76]]);
      q.limb(ink, [[0.06, -0.96], [0.15, -0.76]], [0.045, 0.055]);
      q.limb(ink, [[-0.04, -0.66], [-0.24, -0.58], [-0.3, -0.7]], [0.045, 0.036, 0.03]);
    }));
    else set.shade(0.24, dogShade);
    set.above(-0.36, 0, 0.1, (p) => {
      const steel = lerpColor(p.look.ink, p.look.pale, 0.24);
      p.ball(steel, 0, 0, 0.62);
      p.limb(steel, [[0, 0], [0.5, -0.9]], [0.12, 0.1]);
      p.poly(light(p.look, near(p.look, 48, 0.8), 0.3), [0, 1, 2, 3, 4, 5].map((i) => polar(0.6, i * 1.047 + 0.3, 0.6, -1.05)));
      p.ball(steel, 0.6, -1.05, 0.16);
    });
    dogAbove(set, 0.24, 0, -1.1);
  },
  // A very small dog and what it thinks of itself
  (set, free) => {
    if (free) set.shade(-0.02, (p) => p.at(0, 0, 1.05, dragonShade));
    else set.shade(-0.02, dogShade);
    set.shade(0.42, (p) => set.plain(p, 2), 0.86);
    dogAbove(set, -0.02, 0, 0.7);
    const rope = set.tint(3);
    set.above(0, 0, 1, (p) => p.curve(rope, 0.014, [[0.05, 0.01], [0.2, 0.1], [0.34, -0.02]]));
    stand(set, 0.42, 2, 0.5);
  },
  // Pigeons
  (set, free) => {
    const spots: [number, number, number][] = [[-0.36, 0.05, 0.6], [0.02, 0.1, -0.5], [0.3, -0.02, 2.2], [-0.12, -0.16, 1.6]];
    spots.forEach(([n, d], i) => set.shade(n, (p) => p.at(0, -d, free ? [1.15, 0.8, 1, 0.62][i] : 0.36, free ? eagleShade : pigeonShade)));
    spots.forEach(([n, d, turn], i) => pigeonAbove(set, n, d, turn, i));
  },
  // Somebody sits, but the shadows play leapfrog
  (set, free) => {
    const [one, two] = [set.walker(1), set.walker(2)];
    const bench = (p: Pen) => {
      p.box(p.look.ink, -0.42, -0.34, 0.84, 0.06);
      p.box(p.look.ink, -0.42, -0.24, 0.84, 0.05);
      for (const x of [-0.34, 0.32]) p.line(p.look.ink, 0.035, [x, -0.3], [x, 0]);
    };
    if (free) {
      set.shade(0.2, (p) => drawPerson(p, { ...one.wear, cut: 'trousers' }, posed({ face: 1, hip: [-0.1, -0.42], neck: [0.14, -0.5], hands: [[0.12, -0.26], [0.2, -0.24]], feet: [[-0.1, 0], [0.12, 0]], arms: [-1, -1], legs: [-1, -1], nod: 0.6 })));
      set.shade(0.05, (p) => p.at(0.08, -0.42, 0.9, (q) => drawPerson(q, { ...two.wear, cut: 'trousers' }, posed({ face: 1, hip: [0, -0.3], neck: [0.16, -0.56], hands: [[0.1, -0.16], [0.18, -0.14]], feet: [[-0.38, -0.2], [0.34, -0.14]], arms: [-1, -1], legs: [1, -1], nod: 0.2 }))));
      set.shade(-0.2, bench);
    } else for (const [n, w] of [[-0.18, one], [0.2, two]] as const) set.shade(n, (p) => {
      bench(p);
      drawPerson(p, w.wear, posed({ face: 0, hip: [0, -0.34], neck: [0, -0.68], hands: [[-0.1, -0.36], [0.1, -0.36]], feet: [[-0.07, 0], [0.07, 0]] }));
    });
    set.above(0, 0, 0.118, (p) => {
      const wood = near(p.look, 30, 0.55);
      for (const y of [0.1, 0.44, 0.78]) p.box(wood, -4, y - 0.13, 8, 0.26, 0.08);
      for (const x of [-3.4, 3.4]) p.box(lerpColor(p.look.ink, p.look.pale, 0.2), x - 0.12, -0.12, 0.24, 1.1, 0.06);
    });
    for (const [n, w, i] of [[-0.2, one, 0], [0.2, two, 1]] as const) set.above(n, 0.03, PERSON, (p) => {
      for (const x of [-0.3, 0.3]) p.limb(w.wear.low, [[x, 0.1], [x, -0.9]], [0.27, 0.22]);
      for (const x of [-0.3, 0.3]) p.ball(w.wear.shoe, x, -1.12, 0.2, 0.32);
      drawAbove({ p, wear: { ...w.wear, shoe: w.wear.low }, a: w.a, b: w.b }, { hands: i ? [[-0.4, -0.55], [0.4, -0.55]] : [[-1.35, 0.3], [0.5, -0.5]] });
    });
  },
];
function dogAbove(set: Set, n: number, d: number, turn: number) {
  set.above(n, d, 0.1, (p) => {
    const fur = distinct(set.tint(9), [near(p.look, 28, 0.55), lerpColor(p.look.ink, p.look.pale, 0.3), p.look.pale], 70);
    p.limb(fur, [[0, 0.8], [0.12, 1.2], [0.02, 1.5]], [0.12, 0.1, 0.04]);
    for (const [x, y] of [[-0.36, -0.5], [0.36, -0.5], [-0.36, 0.55], [0.36, 0.55]]) p.ball(fur, x, y, 0.14, 0.2);
    p.ball(fur, 0, 0.05, 0.44, 0.86);
    p.disc(deep(p.look, fur, 0.4), 0.08, 0.3, 0.2, 0.26);
    p.limb(set.tint(4), [[-0.3, -0.62], [0.3, -0.62]], [0.09, 0.09]);
    p.ball(fur, 0, -0.98, 0.4, 0.42);
    p.ball(fur, 0, -1.36, 0.2, 0.26);
    p.disc(p.look.ink, 0, -1.56, 0.1, 0.08);
    for (const side of [-1, 1]) p.ball(deep(p.look, fur, 0.4), side * 0.38, -0.86, 0.15, 0.3, -side * 0.4);
  }, turn);
}
function pigeonShade(p: Pen) {
  p.blob(p.look.ink, [[-0.4, -0.3], [-0.1, -0.56], [0.12, -0.6], [0.16, -0.86], [0.3, -0.92], [0.38, -0.78], [0.3, -0.4], [0.06, -0.22]]);
  p.facet(p.look.ink, [0.36, -0.86], [0.5, -0.78], [0.36, -0.76]);
  for (const x of [0, 0.12]) p.line(p.look.ink, 0.035, [x, -0.3], [x, 0]);
}
function pigeonAbove(set: Set, n: number, d: number, turn: number, index: number) {
  set.above(n, d, 0.062, (p) => {
    const grey = distinct(set.tint(9), [lerpColor(near(p.look, 220, 0.6), p.look.pale, 0.25), lerpColor(p.look.ink, p.look.pale, 0.35), p.look.pale], 50);
    p.poly(deep(p.look, grey, 0.25), [[-0.3, 0.7], [0.3, 0.7], [0.4, 1.4], [-0.4, 1.4]], 0.07);
    p.ball(grey, 0, 0, 0.58, 0.95, 0, 0.07);
    for (const side of [-1, 1]) p.blob(light(p.look, grey, 0.25), [[side * 0.2, -0.5], [side * 0.62, -0.2], [side * 0.5, 0.7], [side * 0.18, 0.9]], 0.05);
    p.facet(near(p.look, 38, 0.65), [-0.1, -1.3], [0.1, -1.3], [0, -1.62]);
    p.ball(deep(p.look, near(p.look, index % 2 ? 150 : 280, 0.5), 0.1), 0, -1.02, 0.3, 0.36, 0, 0.07);
  }, turn);
}

/** What else a square has. The pen stands in the middle, one unit is a hand's width. */
interface Ware {
  /** Lies on the ground, below all shadows */
  flat?: (p: Pen, chalk: string) => void;
  shade?: (p: Pen) => void;
  above?: (p: Pen, a: string, b: string) => void;
}
const WARES: readonly Ware[] = [
  // Tub with flowers
  {
    shade: (p) => {
      p.poly(p.look.ink, [[-0.1, 0], [-0.13, -0.2], [0.13, -0.2], [0.1, 0]]);
      for (const [x, y] of [[-0.17, -0.3], [-0.09, -0.4], [0, -0.33], [0.08, -0.44], [0.17, -0.32]]) {
        p.limb(p.look.ink, [[x * 0.5, -0.18], [x, y]], [0.02, 0.01]);
        blossom(p, p.look.ink, p.look.ink, x, y, 0.045);
      }
    },
    above: (p, a, b) => {
      p.ball(near(p.look, 18, 0.5), 0, 0, 1.15);
      p.disc(deep(p.look, near(p.look, 100, 0.45), 0.2), 0, 0, 0.92);
      for (let i = 0; i < 6; i++) blossom(p, i % 2 ? a : b, i % 2 ? b : p.look.pale, ...polar(i ? 0.58 : 0, i * 1.26), 0.32);
    },
  },
  // Chalk: jump on one leg
  {
    flat: (p, chalk) => {
      for (const [x, y] of [[0, 1.5], [0, 0.75], [-0.38, 0], [0.38, 0], [0, -0.75]]) p.stroke(chalk, 0.09, (c) => c.rect(x - 0.36, y - 0.36, 0.72, 0.72));
      p.stroke(chalk, 0.09, (c) => c.arc(0, -1.14, 0.5, Math.PI, 0));
    },
    above: (p, a) => p.ball(a, 0.42, 0.06, 0.13, 0.1, 0.4),
  },
  // Lid
  {
    flat: (p) => {
      const iron = lerpColor(p.look.ink, p.look.pale, p.look.night ? 0.16 : 0.42);
      p.ball(iron, 0, 0, 1);
      for (let i = 0; i < 8; i++) p.line(deep(p.look, iron, 0.4), 0.09, polar(0.3, i * 0.785), polar(0.8, i * 0.785));
      p.stroke(deep(p.look, iron, 0.4), 0.08, (c) => c.arc(0, 0, 0.85, 0, TAU));
    },
  },
  // Table for two cups
  {
    shade: (p) => {
      p.limb(p.look.ink, [[-0.19, -0.42], [0.19, -0.42]], [0.026, 0.026]);
      p.line(p.look.ink, 0.034, [0, 0], [0, -0.42]);
      p.line(p.look.ink, 0.03, [-0.1, 0], [0.1, 0]);
      for (const x of [-0.09, 0.08]) p.box(p.look.ink, x - 0.03, -0.52, 0.065, 0.09, 0.015);
    },
    above: (p, a, b) => {
      for (const side of [-1, 1]) p.box(b, side * 1.45 - 0.42, -0.42, 0.84, 0.84, 0.24);
      p.ball(p.look.pale, 0, 0, 1.1);
      p.stroke(a, 0.12, (c) => c.arc(0, 0, 0.86, 0, TAU));
      for (const x of [-0.42, 0.42]) {
        p.ball(a, x, 0.05, 0.26);
        p.disc(near(p.look, 25, 0.35), x, 0.05, 0.16);
      }
    },
  },
  // Chalk flower, and the chalk
  {
    flat: (p, chalk) => {
      for (let i = 0; i < 7; i++) p.stroke(chalk, 0.1, (c) => c.ellipse(...polar(0.62, i * 0.898), 0.42, 0.24, i * 0.898, 0, TAU));
      p.stroke(chalk, 0.1, (c) => c.arc(0, 0, 0.24, 0, TAU));
      p.curve(chalk, 0.1, [[0, 1.0], [0.12, 1.6], [-0.1, 2.1]]);
    },
    above: (p, a, b) => {
      p.limb(a, [[0.9, 1.3], [1.2, 1.12]], [0.09, 0.09]);
      p.limb(b, [[1.0, 1.6], [1.3, 1.66]], [0.09, 0.09]);
    },
  },
  // Ball
  {
    shade: (p) => p.ball(p.look.ink, 0, -0.1, 0.1, 0.13),
    above: (p, a, b) => {
      p.ball(a, 0, 0, 0.7);
      p.clip((c) => c.arc(0, 0, 0.7, 0, TAU), () => {
        for (let i = 0; i < 3; i++) p.facet(b, [0.1, -0.1], polar(1, i * 2.09), polar(1, i * 2.09 + 1.05));
      });
      p.disc(p.look.pale, 0.1, -0.1, 0.14);
    },
  },
];

export const eveningLongShadows: PatternGenerator = {
  name: 'evening-long-shadows',
  displayName: 'Evening Long Shadows',
  description: 'A square in the evening sun, seen from above. The people are small and busy with trays, ladders and balloons. Their shadows are very long and have other plans: they dance, fly a kite, ride a giraffe and shake hands with the shadow of a tree.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const [places, order, people, stones] = [forkPlaces(rand), forkRand(rand), forkPlaces(rand), forkPlaces(rand)];
    const [slideN, slideD, firstKind, firstFree, firstPair, firstColor] = rolls(order, 6);
    const figureSize = getParam(options, paramDefs, 'figureSize');
    const shadowPlay = getParam(options, paramDefs, 'shadowPlay');
    const square = getParam(options, paramDefs, 'square');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), figureSize * 0.5, 165);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // Warm paving in low light, and the cool colour that the shadows have
    const sun = near(look, 36, night ? 0.5 : 0.86);
    // With a single foreground colour only the light itself can tell the ground from the shadows
    const ground = night ? (look.single ? toned(look, brights[0], 0.56) : lerpColor(lerpColor(bg, pale, 0.2), sun, 0.46)) : lerpColor(bg, sun, 0.42);
    const dusk = lerpColor(lerpColor(near(look, 280, night ? 0.12 : 0.36), near(look, 225, night ? 0.12 : 0.36), 0.5), ink, night ? 0.35 : 0.1);
    const tone = lerpColor(ground, dusk, night ? 0.82 : 0.7);
    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0075);
    const flat = new Pen(ctx, look, unit, 0, tone);

    // Slabs lie a little across the shadows
    const slab = 0.42;
    const slant = -0.16;
    const reach = Math.hypot(halfX, halfY) + slab;
    const slabs = Math.ceil(reach / slab);
    pen.at(0, 0, 1, (p) => {
      for (let row = -slabs; row < slabs; row++) for (let col = -slabs; col < slabs; col++) {
        const own = rolls(stones(col, row), 3);
        if (own[0] < 0.34) p.flat(own[0] < 0.17 ? lerpColor(ground, pale, night ? 0.07 : 0.2) : lerpColor(ground, dusk, night ? 0.14 : 0.055), (col + (row % 2 ? 0.5 : 0)) * slab, row * slab, slab, slab);
      }
    }, slant);

    // The shadows run up and to the right
    const lean = 0.42;
    const along: Dot = [Math.sin(lean), -Math.cos(lean)];
    const across: Dot = [Math.cos(lean), Math.sin(lean)];
    const [stepN, stepD] = [0.6, 1.2];
    const spotOf = (n: number, d: number): Dot => [across[0] * n + along[0] * d, across[1] * n + along[1] * d];
    const strong = brights.filter((color) => contrastRatio(color, ground) >= 1.4 && contrastRatio(color, tone) >= 1.15);
    const pool = strong.length > 1 ? strong : [...strong, pale, ink];
    const total = Math.ceil(reach / stepN) + 3;
    const lines = Math.ceil(reach / stepD) + 2;
    const grounds: (() => void)[] = [];
    const shades: (() => void)[] = [];
    const things: (() => void)[] = [];
    const kindStep = Math.floor(firstKind * KINDS.length);
    for (let line = -lines; line <= lines; line++) for (let place = -total; place <= total; place++) {
      const own = rolls(places(place, line), 12);
      let base = spotOf((place + slideN + (line % 2 ? 0.5 : 0) + (own[0] - 0.5) * 0.16) * stepN, (line + slideD + (own[1] - 0.5) * 0.12) * stepD);
      const seen = Math.abs(base[0]) < halfX + 1.3 && Math.abs(base[1]) < halfY + 1.4;
      if (!seen) continue;
      const tint = (index: number) => (index === 9 ? ground : pool[wrap(index + place + line * 2 + Math.floor(firstColor * 7), pool.length)]);
      const put = (n: number, d: number): Dot => {
        const [x, y] = spotOf(n, d);
        return [base[0] + x, base[1] + y];
      };
      const walker: Set['walker'] = (index) => {
        const wear = wearOf(look, people(place * 4 + index, line), ground, pool);
        const a = distinct(wear.top, [tint(index), tint(index + 1), tint(index + 2), pale], 80);
        return { kind: KINDS[wrap(place * 5 + line * 7 + index * 3 + kindStep, KINDS.length)], wear, a, b: distinct(a, [tint(index + 2), tint(index + 1), pale, ink], 80), free: own[3 + index] < shadowPlay };
      };
      const set: Set = {
        shade: (n, draw, size = 1) => shades.push(() => {
          const [x, y] = put(n, 0);
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(lean);
          ctx.scale(0.72 * size, 0.94 * size);
          draw(flat);
          ctx.restore();
        }),
        above: (n, d, size, draw, turn = 0) => things.push(() => pen.at(...put(n, d), size, draw, lean + turn, false, 0.0075 / size)),
        walker,
        plain: (p, index) => {
          const { kind, wear } = walker(index);
          kind.behind?.(p);
          drawPerson(p, wear, posed(kind.pose ?? WALK), kind.extra);
        },
        leaf: distinct(ground, [near(look, 120, night ? 0.45 : 0.5), tint(1)], 60),
        tint,
        own,
      };
      // Of four places in a row two belong together
      const seat = wrap(place + line * 2, 4);
      if (own[10] < square * 0.85) {
        const ware = WARES[wrap(place + line * 3, WARES.length)];
        const [n, d] = [(seat === 0 ? -0.02 : 0.3) - (seat === 1 ? 0.02 : 0), -0.2 - own[11] * 0.06];
        const [x, y] = put(n, d);
        if (ware.flat) grounds.push(() => pen.at(x, y, 0.1, (p) => ware.flat?.(p, lerpColor(ground, pale, night ? 0.5 : 0.85)), lean + own[8] - 0.5, false, 0.07));
        if (ware.shade) shades.push(() => {
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(lean);
          ctx.scale(0.8, 1);
          ware.shade?.(flat);
          ctx.restore();
        });
        if (ware.above) things.push(() => pen.at(x, y, 0.088, (p) => ware.above?.(p, tint(1), distinct(tint(1), [tint(2), tint(3), pale], 80)), lean + own[8] - 0.5, false, 0.085));
      }
      if (seat === 1) continue;
      if (seat === 0) {
        const shift: Dot = spotOf(stepN / 2, 0);
        base = [base[0] + shift[0], base[1] + shift[1]];
        PAIRS[wrap((place + line * 2) / 4 + line * 2 + Math.floor(firstPair * PAIRS.length), PAIRS.length)](set, own[2] < shadowPlay);
        continue;
      }
      const { wear, free } = walker(0);
      const act = FREE[wrap(place + line * 5 + Math.floor(firstFree * FREE.length), FREE.length)];
      set.shade(0, (p) => (free ? act(p, wear) : set.plain(p, 0)));
      stand(set, 0, 0, (own[6] - 0.5) * 5);
      // Leaves and small change
      if (own[7] < square) {
        const [x, y] = put((own[8] - 0.5) * 0.5, -0.2);
        things.push(() => pen.at(x, y, 0.035, (p) => p.blob(tint(2), [[0, -1.2], [0.7, -0.3], [0.4, 0.6], [0, 1], [-0.4, 0.6], [-0.7, -0.3]], 0.16), own[9] * TAU));
      }
    }
    for (const draw of [...grounds, ...shades]) draw();
    // Joints lie over the shadows too
    pen.at(0, 0, 1, (p) => {
      const joint = withAlpha(ink, night ? 0.3 : 0.13);
      for (let row = -slabs; row <= slabs; row++) {
        p.line(joint, 0.007, [-reach, row * slab], [reach, row * slab]);
        for (let col = -slabs; col <= slabs; col++) p.line(joint, 0.007, [(col + (row % 2 ? 0.5 : 0)) * slab, row * slab], [(col + (row % 2 ? 0.5 : 0)) * slab, (row + 1) * slab]);
      }
    }, slant);
    for (const draw of things) draw();
    ctx.restore();
  },
};
