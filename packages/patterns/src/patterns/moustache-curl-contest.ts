import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'curlSize', label: 'Curl Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'extravagance', label: 'Extravagance', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'contest', label: 'Contest (jury and prizes)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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

// ── Moustaches. The pen stands on the upper lip, a row of the picture is one unit high. ─────────

/** One lock: from the lip outwards, then round and round towards `at` */
interface Curl {
  at: Dot;
  r: number;
  turns: number;
  /** Rolls up at the end, or down */
  up: boolean;
  wide: number;
  /** Where the lock leaves the lip */
  from?: Dot;
  /** How far it dips (or rises) on its way */
  dip?: number;
}

function curlPath({ at, r, turns, up, wide, from = [0.012, 0], dip = 0 }: Curl): { points: Dot[]; widths: number[] } {
  const way = up ? -1 : 1;
  const start = up ? Math.PI / 2 + 0.75 : -Math.PI / 2 - 0.75;
  const steps = Math.max(6, Math.round(turns * 9));
  const points: Dot[] = [from];
  const widths = [wide * 0.62];
  const entry = polar(r, start, ...at);
  points.push([mix(from[0], entry[0], 0.5), mix(from[1], entry[1], 0.5) + dip]);
  widths.push(wide);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    points.push(polar(r * (1 - t) ** 0.86 + r * 0.1, start + way * turns * TAU * t ** 0.9, ...at));
    widths.push(mix(wide * 0.98, wide * 0.24, t ** 1.1));
  }
  return { points, widths };
}

/** Hair: a lock with strands that follow it */
function lock(pen: Pen, hair: string, points: readonly Dot[], widths: readonly number[]) {
  const { look, ctx } = pen;
  pen.limb(hair, points, widths);
  if (pen.flatColor) return;
  const spots = sampleLimb(points, widths, 3);
  const heading = spots.map((_, i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(spots.length - 1, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  const bright = lightness(hair) < 4;
  for (const [k, tone, end] of [[-0.55, light(look, hair, bright ? 0.5 : 0.62), 0.94], [-0.1, light(look, hair, bright ? 0.26 : 0.34), 0.8], [0.34, deep(look, hair, 0.45), 0.7], [0.66, deep(look, hair, 0.6), 0.9]] as const) {
    ctx.beginPath();
    for (let i = 1; i < spots.length * end; i++) {
      const [x, y, w] = spots[i];
      ctx.lineTo(x + Math.sin(heading[i]) * w * k * -1, y + Math.cos(heading[i]) * w * k);
    }
    ctx.strokeStyle = tone;
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(0.0045, 0.7 / pen.pixel);
    ctx.stroke();
  }
}

interface Tache {
  pen: Pen;
  hair: string;
  size: number;
  /** 0 to 1 */
  extra: number;
  accent: string;
  tint: (hue: number, level: number) => string;
}

/** The same lock on both sides. Size grows about the lip, extravagance adds turns. */
function pair({ pen, hair, size, extra }: Tache, curls: readonly Curl[]) {
  for (const side of [-1, 1]) for (const curl of curls) {
    const { points, widths } = curlPath({ ...curl, at: [curl.at[0] * mix(1, size, 0.6), curl.at[1] * mix(1, size, 0.6)], r: curl.r * size, turns: curl.turns * mix(0.6, 1.12, extra) });
    lock(pen, hair, points.map(([x, y]): Dot => [x * side, y]), widths);
  }
  pen.ball(hair, 0, -0.004, 0.022, 0.026, 0, 0);
}

const bow = (pen: Pen, color: string, x: number, y: number, r: number, turn = 0) => pen.at(x, y, r, (p) => {
  for (const side of [-1, 1]) {
    p.poly(color, [[0, 0], [side * 0.5, 1.3], [side * 0.9, 1.0]], 0.14);
    p.blob(color, [[0, 0], [side * 0.9, -0.66], [side * 1.1, 0], [side * 0.9, 0.6]], 0.14);
  }
  p.ball(color, 0, 0, 0.28, 0.28, 0, 0.14);
}, turn);

/** A small bird that looks to the right */
const bird = (pen: Pen, color: string, x: number, y: number, r: number, mirror = false) => pen.at(x, y, r, (p) => {
  p.poly(color, [[-0.7, -0.5], [-1.5, -0.9], [-1.4, -0.4], [-0.7, -0.1]], 0.12);
  p.blob(color, [[-0.9, -0.5], [-0.2, -0.9], [0.1, -1.5], [0.66, -1.5], [0.8, -1.0], [0.5, -0.2], [-0.2, 0], [-0.8, -0.16]], 0.12);
  p.poly(near(p.look, 40, 0.7), [[0.76, -1.3], [1.2, -1.12], [0.78, -1.0]], 0.1);
  p.disc(distinct(color, [p.look.ink, p.look.pale]), 0.46, -1.2, 0.12);
  p.blob(light(p.look, color, 0.45), [[-0.6, -0.5], [0, -0.7], [0.16, -0.4], [-0.3, -0.2]], 0.08);
}, 0, mirror);

const teacup = (pen: Pen, color: string, x: number, y: number, r: number) => pen.at(x, y, r, (p) => {
  p.arc(p.look.ink, 0.42, 0.95, -0.8, 0.34, -1.6, 1.6);
  p.arc(color, 0.2, 0.95, -0.8, 0.34, -1.6, 1.6);
  p.ball(p.look.pale, 0, -0.02, 1.5, 0.2, 0, 0.12);
  p.form(color, (c) => {
    c.moveTo(-0.95, -1.4);
    c.lineTo(0.95, -1.4);
    c.quadraticCurveTo(0.95, -0.1, 0.3, -0.1);
    c.lineTo(-0.3, -0.1);
    c.quadraticCurveTo(-0.95, -0.1, -0.95, -1.4);
  }, 0.12);
  p.ball(deep(p.look, near(p.look, 25, 0.4), 0.2), 0, -1.4, 0.95, 0.2, 0, 0.12);
  p.disc(p.look.pale, 0, -0.75, 0.2);
  for (const k of [-0.35, 0.25]) p.curve(p.look.pale, 0.16, [[k, -1.8], [k + 0.24, -2.2], [k - 0.12, -2.6], [k + 0.12, -3]]);
});

const TACHES: readonly ((tache: Tache) => void)[] = [
  (t) => pair(t, [{ at: [0.285, -0.075], r: 0.165, turns: 2.1, up: true, wide: 0.036 }]), // One grand spiral
  (t) => pair(t, [ // Three storeys of curls
    { at: [0.17, 0.155], r: 0.085, turns: 1.6, up: false, wide: 0.024 },
    { at: [0.34, 0.08], r: 0.085, turns: 1.6, up: true, wide: 0.026 },
    { at: [0.275, -0.115], r: 0.1, turns: 1.8, up: true, wide: 0.032 },
  ]),
  (t) => { // A long shelf for tea
    pair(t, [{ at: [0.4, -0.05], r: 0.062, turns: 1.5, up: true, wide: 0.03, dip: -0.012 }, { at: [0.2, 0.1], r: 0.06, turns: 1.5, up: false, wide: 0.018 }]);
    const { pen, tint, extra } = t;
    for (const [i, x] of [-0.2, 0.2, -0.32, 0.32].entries()) if (i < 2 + extra * 2.4) teacup(pen, i % 2 ? tint(200, 0.7) : tint(350, 0.72), x, -0.012, 0.036);
  },
  (t) => { // A perch for birds, with a nest
    pair(t, [{ at: [0.4, -0.06], r: 0.07, turns: 1.4, up: true, wide: 0.032 }]);
    const { pen, tint, extra, accent } = t;
    const perch = [[-0.31, -0.0, 210], [0.19, -0.006, 45], [-0.19, -0.006, 5], [0.3, 0.0, 130]] as const;
    for (const [i, [x, y, hue]] of perch.entries()) if (i < 1 + extra * 3.4) bird(pen, hue === 130 ? accent : tint(hue, 0.58), x, y, 0.045, x > 0);
    const twig = tint(32, 0.4);
    for (const side of [-1, 1]) for (const k of [-1, 0, 1]) pen.ball(pen.look.pale, side * 0.4 + k * 0.024, -0.118, 0.017, 0.022, 0, 0.005);
    for (const side of [-1, 1]) pen.form(twig, (c) => {
      c.moveTo(side * 0.4 - 0.062, -0.115);
      c.quadraticCurveTo(side * 0.4, -0.045, side * 0.4 + 0.062, -0.115);
      c.quadraticCurveTo(side * 0.4, -0.095, side * 0.4 - 0.062, -0.115);
    });
  },
  (t) => { // Really a cat
    const { pen, tint, extra, size } = t;
    const { look } = pen;
    const fur = t.hair;
    const stripe = lightness(fur) > 4 ? deep(look, fur, 0.5) : light(look, fur, 0.35);
    const s = mix(0.86, 1.14, (size - 0.75) / 0.5);
    pen.at(0, 0.044, s * 0.94, (p) => {
      lock(p, fur, [[0.1, 0.02], [0.24, 0.05], [0.37, 0.0], [0.41, -0.11], [0.35, -0.2], [0.27, -0.17], [0.28, -0.1]], [0.042, 0.034, 0.03, 0.027, 0.024, 0.02, 0.012]);
      for (const [x, y] of [[-0.12, 0.05], [0.09, 0.05]]) p.limb(fur, [[x, y - 0.02], [x - 0.012, y + 0.05]], [0.02, 0.016]);
      p.blob(fur, [[-0.2, -0.03], [-0.06, -0.05], [0.1, -0.045], [0.17, 0.0], [0.12, 0.05], [-0.04, 0.045], [-0.18, 0.05]]);
      for (const x of [-0.08, -0.02, 0.05, 0.11]) p.curve(stripe, 0.01, [[x, -0.043], [x + 0.012, -0.018], [x + 0.004, 0.01]]);
      p.blob(fur, [[-0.33, -0.125], [-0.285, -0.09], [-0.215, -0.09], [-0.17, -0.125], [-0.16, -0.02], [-0.205, 0.045], [-0.295, 0.045], [-0.34, -0.02]]);
      for (const side of [-1, 1]) {
        p.disc(tint(80, 0.84), -0.25 + side * 0.036, -0.022, 0.021, 0.022);
        p.disc(look.ink, -0.25 + side * 0.036, -0.022, 0.007, 0.019);
        for (const k of [0, 1, 2]) p.curve(stripe, 0.005, [[-0.25 + side * 0.04, 0.012 + k * 0.008], [-0.25 + side * 0.1, 0.002 + k * 0.018], [-0.25 + side * (0.14 + extra * 0.03), 0.012 + k * 0.026]]);
      }
      p.facet(tint(350, 0.62), [-0.262, 0.004], [-0.238, 0.004], [-0.25, 0.018]);
    });
  },
  (t) => pair(t, [ // An iron gate: scrolls above and below
    { at: [0.13, -0.075], r: 0.045, turns: 1.3, up: true, wide: 0.016 },
    { at: [0.3, 0.13], r: 0.085, turns: 1.7, up: false, wide: 0.024 },
    { at: [0.16, 0.17], r: 0.06, turns: 1.4, up: false, wide: 0.018 },
    { at: [0.33, -0.1], r: 0.12, turns: 1.9, up: true, wide: 0.032 },
  ]),
  (t) => { // Two long plaits with bows
    const { pen, hair, size, extra, accent } = t;
    const { look } = pen;
    for (const side of [-1, 1]) {
      const count = Math.round(5 + extra * 4);
      lock(pen, hair, [[side * 0.01, 0], [side * 0.09, -0.012], [side * 0.17, 0.03]], [0.026, 0.034, 0.03]);
      const place = (i: number): Dot => [side * (0.17 + Math.sin((i / count) * 2.4) * 0.12 * size), 0.03 + (i / count) * 0.36 - (i / count) ** 3 * 0.05];
      for (let i = 0; i <= count; i++) {
        const [x, y] = place(i);
        const r = mix(0.037, 0.024, i / count) * mix(0.9, 1.1, size - 0.5);
        pen.ball(hair, x + (i % 2 ? 0.008 : -0.008), y, r, r * 0.78, i % 2 ? 0.6 : -0.6);
        pen.curve(light(look, hair, 0.45), 0.005, [[x - r * 0.5, y - r * 0.1], [x, y + r * 0.24], [x + r * 0.5, y - r * 0.1]]);
      }
      const [x, y] = place(count);
      lock(pen, hair, [[x, y + 0.02], [x + side * 0.02, y + 0.06], [x + side * 0.055, y + 0.045]], [0.018, 0.016, 0.004]);
      bow(pen, accent, x, y + 0.012, 0.034);
    }
  },
  (t) => { // A peacock's tail of small rolls
    pair(t, ([[0.41, 0.1, true], [0.43, -0.03, true], [0.35, -0.145, true], [0.215, -0.17, true], [0.31, 0.2, false], [0.185, 0.2, false]] as const).map(([x, y, up]) => ({ at: [x, y] as Dot, r: 0.054, turns: 1.35, up, wide: 0.019, from: [0.15, 0.012] as Dot, dip: up ? 0.02 : -0.01 })));
    for (const side of [-1, 1]) {
      lock(t.pen, t.hair, [[side * 0.01, 0], [side * 0.08, -0.006], [side * 0.17, 0.014]], [0.026, 0.036, 0.032]);
      t.pen.ball(t.accent, side * 0.165, 0.014, 0.03, 0.03, 0, 0.007);
      t.pen.disc(light(t.pen.look, t.accent, 0.6), side * 0.165 - 0.008, 0.006, 0.009);
    }
  },
  (t) => { // A sea with a ship on it
    pair(t, [{ at: [0.13, -0.002], r: 0.05, turns: 1.1, up: true, wide: 0.02 }, { at: [0.26, 0.0], r: 0.062, turns: 1.3, up: true, wide: 0.024, dip: 0.05 }, { at: [0.4, -0.02], r: 0.076, turns: 1.6, up: true, wide: 0.03, dip: 0.075 }]);
    const { pen, tint, extra } = t;
    const { look } = pen;
    for (const [x, y, r] of extra > 0.55 ? [[-0.26, -0.07, 0.1], [0.4, -0.105, 0.062]] : [[-0.26, -0.07, 0.1]]) pen.at(x, y, r, (p) => {
      p.line(look.ink, 0.08, [0, 0], [0, -1.4]);
      p.form(look.pale, (c) => {
        c.moveTo(0.08, -1.3);
        c.quadraticCurveTo(0.9, -0.9, 0.7, -0.24);
        c.lineTo(0.08, -0.24);
        c.closePath();
      }, 0.07);
      p.form(tint(5, 0.54), (c) => {
        c.moveTo(-0.08, -1.1);
        c.quadraticCurveTo(-0.7, -0.7, -0.6, -0.24);
        c.lineTo(-0.08, -0.24);
        c.closePath();
      }, 0.07);
      p.poly(tint(28, 0.42), [[-0.9, -0.12], [0.95, -0.12], [0.6, 0.3], [-0.6, 0.3]], 0.07);
    });
  },
  (t) => { // Hearts
    const { pen, hair, size, accent, extra } = t;
    const big = mix(0.86, 1.16, (size - 0.75) / 0.5);
    for (const side of [-1, 1]) {
      const at = ([x, y]: Dot): Dot => [side * x * big, y * big];
      lock(pen, hair, ([[0.01, 0], [0.1, 0.06], [0.22, 0.11], [0.29, 0.14], [0.19, 0.03], [0.13, -0.08], [0.18, -0.16], [0.26, -0.14], [0.29, -0.06], [0.32, -0.14], [0.4, -0.16], [0.45, -0.08], [0.39, 0.03], [0.3, 0.135], [0.34, 0.2], [0.42, 0.19], [0.44, 0.13]] as Dot[]).map(at), [0.024, 0.03, 0.028, 0.022, 0.024, 0.027, 0.027, 0.024, 0.016, 0.024, 0.027, 0.027, 0.024, 0.02, 0.018, 0.014, 0.006]);
      if (extra > 0.45) bow(pen, accent, ...at([0.292, 0.14]), 0.036);
    }
    pen.ball(hair, 0, 0, 0.022, 0.026, 0, 0);
  },
  (t) => { // Fairy lights
    pair(t, [{ at: [0.3, -0.1], r: 0.15, turns: 1.5, up: true, wide: 0.032 }, { at: [0.15, 0.13], r: 0.07, turns: 1.4, up: false, wide: 0.02 }]);
    const { pen, tint, size, extra } = t;
    const [r, cx, cy] = [0.15 * size, 0.3 * mix(1, size, 0.6), -0.1 * mix(1, size, 0.6)];
    const count = Math.round(4 + extra * 5);
    for (const side of [-1, 1]) for (let i = 0; i < count; i++) {
      const a = Math.PI / 2 + 0.3 - i * (4.6 / count);
      const [x, y] = polar(r * (1.24 - i * 0.022), a, cx, cy);
      const glow = tint([48, 5, 200, 130][i % 4], 0.76);
      pen.disc(withAlpha(glow, 0.26), side * x, y, 0.034);
      pen.ball(glow, side * x, y, 0.0155, 0.019, side * (a - Math.PI / 2), 0.005);
    }
  },
  (t) => pair(t, [ // Handlebar, straight and proud
    { at: [0.37, -0.105], r: 0.1, turns: 1.25, up: true, wide: 0.046, dip: 0.022 },
  ]),
  (t) => { // Loops tied with ribbons
    pair(t, [{ at: [0.21, -0.12], r: 0.115, turns: 1.45, up: true, wide: 0.026 }, { at: [0.36, 0.1], r: 0.105, turns: 1.75, up: false, wide: 0.03, dip: -0.03 }]);
    const { pen, accent } = t;
    for (const side of [-1, 1]) bow(pen, accent, side * 0.125, 0.0, 0.034, side * 0.2);
  },
  (t) => { // Flowers grow in it
    pair(t, [{ at: [0.33, -0.04], r: 0.13, turns: 1.8, up: true, wide: 0.034 }, { at: [0.17, 0.15], r: 0.07, turns: 1.4, up: false, wide: 0.022 }]);
    const { pen, tint, extra } = t;
    for (const side of [-1, 1]) for (const [i, [x, y, hue]] of ([[0.13, 0.03, 345], [0.21, 0.09, 45], [0.43, 0.06, 5], [0.46, -0.07, 280], [0.36, -0.18, 345]] as const).entries()) if (i < 2 + extra * 3.4) {
      for (const k of [-1, 1]) pen.blob(tint(130, 0.42), [[side * x, y], [side * x + k * 0.03, y + 0.012], [side * x + k * 0.046, y + 0.03], [side * x + k * 0.018, y + 0.028]], 0.004);
      for (let k = 0; k < 5; k++) pen.ball(tint(hue, 0.62), ...polar(0.019, k * 1.257 + i, side * x, y), 0.0145, 0.0145, 0, 0.004);
      pen.disc(pen.look.pale, side * x, y, 0.009);
    }
  },
];

// ── Who wears them ─────────

type Who = 'man' | 'woman' | 'walrus' | 'statue' | 'child';
interface Contestant {
  who: Who;
  tache: number;
  hat: number;
  style: number;
  collar: number;
}

const CONTESTANTS: readonly Contestant[] = [
  { who: 'man', tache: 0, hat: 1, style: 0, collar: 0 },
  { who: 'woman', tache: 1, hat: 2, style: 1, collar: 2 },
  { who: 'walrus', tache: 11, hat: 0, style: 0, collar: 0 },
  { who: 'man', tache: 2, hat: 3, style: 7, collar: 1 },
  { who: 'woman', tache: 9, hat: -1, style: 5, collar: 3 },
  { who: 'man', tache: 4, hat: -1, style: 6, collar: 1 },
  { who: 'statue', tache: 5, hat: -1, style: 4, collar: 4 },
  { who: 'man', tache: 3, hat: 4, style: 0, collar: 0 },
  { who: 'woman', tache: 12, hat: -1, style: 4, collar: 2 },
  { who: 'man', tache: 6, hat: 5, style: 0, collar: 3 },
  { who: 'man', tache: 8, hat: 6, style: 0, collar: 1 },
  { who: 'child', tache: 7, hat: -1, style: 3, collar: 3 },
  { who: 'man', tache: 10, hat: 0, style: 0, collar: 0 },
  { who: 'woman', tache: 13, hat: 4, style: 2, collar: 2 },
  { who: 'walrus', tache: 7, hat: 6, style: 0, collar: 1 },
  { who: 'man', tache: 11, hat: 1, style: 0, collar: 3 },
];

/** Hats on a head of radius one */
const HATS: readonly ((pen: Pen, a: string, b: string) => void)[] = [
  (pen, a, b) => { // Bowler
    pen.form(a, (c) => {
      c.moveTo(-0.96, -0.62);
      c.bezierCurveTo(-1.0, -1.86, 1.0, -1.86, 0.96, -0.62);
      c.closePath();
    });
    pen.facet(b, [-0.95, -0.84], [0.95, -0.84], [0.97, -0.6], [-0.97, -0.6]);
    pen.ball(a, 0, -0.58, 1.36, 0.17);
  },
  (pen, a, b) => { // Top hat
    pen.form(a, (c) => {
      c.moveTo(-0.8, -0.64);
      c.lineTo(-0.92, -2.05);
      c.quadraticCurveTo(0, -2.2, 0.92, -2.05);
      c.lineTo(0.8, -0.64);
      c.closePath();
    });
    pen.facet(b, [-0.83, -1.0], [0.83, -1.0], [0.8, -0.68], [-0.8, -0.68]);
    pen.ball(a, 0, -0.62, 1.4, 0.19);
  },
  (pen, a, b) => { // A garden on a wide brim
    pen.ball(a, 0, -0.9, 0.84, 0.6);
    pen.ball(a, 0, -0.62, 1.7, 0.27);
    for (const [x, y, r] of [[-0.66, -0.9, 0.3], [-0.12, -1.0, 0.36], [0.46, -0.92, 0.3]]) {
      for (let i = 0; i < 5; i++) pen.ball(b, ...polar(r * 0.6, i * 1.257, x, y), r * 0.46, r * 0.46, 0, 0.05);
      pen.disc(pen.look.pale, x, y, r * 0.32);
    }
  },
  (pen, a, b) => { // Boater
    pen.box(a, -0.84, -1.24, 1.68, 0.62, 0.06);
    pen.flat(b, -0.84, -0.94, 1.68, 0.26);
    pen.ball(a, 0, -0.6, 1.46, 0.17);
  },
  (pen, a) => { // Beret
    pen.blob(a, [[-1.26, -0.7], [-0.9, -1.2], [0.2, -1.36], [1.1, -1.0], [1.04, -0.6], [0, -0.54]]);
    pen.line(pen.look.ink, 0.14, [0.1, -1.32], [0.2, -1.56]);
  },
  (pen, a, b) => { // Knitted, with a bobble
    pen.form(a, (c) => {
      c.moveTo(-1.02, -0.46);
      c.bezierCurveTo(-1.04, -1.6, 1.04, -1.6, 1.02, -0.46);
      c.closePath();
    });
    for (let i = 0; i < 5; i++) pen.line(b, 0.1, [-0.7 + i * 0.35, -1.02], [-0.52 + i * 0.35, -0.82]);
    pen.box(b, -1.12, -0.7, 2.24, 0.34, 0.17);
    pen.ball(b, 0, -1.46, 0.3);
  },
  (pen, a, b) => { // A captain's cap
    pen.ball(pen.look.pale, 0, -1.08, 1.2, 0.4);
    pen.box(a, -0.96, -0.94, 1.92, 0.4, 0.08);
    pen.form(pen.look.ink, (c) => {
      c.moveTo(-0.76, -0.54);
      c.quadraticCurveTo(0, -0.2, 0.76, -0.54);
      c.closePath();
    });
    pen.disc(b, 0, -0.76, 0.16);
  },
];

/** The upper part of a body, the neck at the origin */
function drawBust(pen: Pen, kind: number, who: Who, cloth: string, second: string, skin: string, prize: string | null) {
  const { look } = pen;
  const w = who === 'walrus' ? 1.3 : who === 'child' ? 0.78 : 1;
  const trace = (c: Ctx) => {
    c.moveTo(-0.045 * w, -0.03);
    c.bezierCurveTo(-0.07 * w, 0.03, -0.2 * w, 0.02, -0.215 * w, 0.12);
    c.lineTo(-0.225 * w, 0.5);
    c.lineTo(0.225 * w, 0.5);
    c.lineTo(0.215 * w, 0.12);
    c.bezierCurveTo(0.2 * w, 0.02, 0.07 * w, 0.03, 0.045 * w, -0.03);
    c.closePath();
  };
  pen.limb(skin, [[0, -0.07], [0, 0.03]], [0.044, 0.05], 0);
  if (kind === 4) {
    // A marble bust ends in a foot
    pen.blob(cloth, [[-0.05, -0.02], [-0.19, 0.03], [-0.2, 0.13], [-0.1, 0.2], [0.1, 0.2], [0.2, 0.13], [0.19, 0.03], [0.05, -0.02]]);
    for (const k of [0, 1, 2]) pen.curve(deep(look, cloth, 0.24), 0.008, [[-0.15 + k * 0.03, 0.03 + k * 0.03], [-0.02, 0.12 + k * 0.028], [0.15 - k * 0.02, 0.05 + k * 0.03]]);
    pen.poly(cloth, [[-0.05, 0.19], [0.05, 0.19], [0.1, 0.5], [-0.1, 0.5]]);
    return;
  }
  pen.form(cloth, trace);
  pen.clip(trace, () => {
    if (kind === 0) { // Dinner jacket, shirt and bow tie
      pen.facet(look.pale, [-0.06, -0.04], [0.06, -0.04], [0.035, 0.34], [-0.035, 0.34]);
      for (const side of [-1, 1]) pen.poly(light(look, cloth, 0.16), [[side * 0.05, -0.03], [side * 0.105, 0.03], [side * 0.075, 0.13], [side * 0.02, 0.36]], 0.005);
      for (const y of [0.14, 0.2, 0.26]) pen.disc(look.ink, 0, y, 0.007);
    } else if (kind === 1) { // Stripes
      for (let i = 0; i < 8; i++) pen.flat(second, -0.4, 0.05 + i * 0.06, 0.8, 0.028);
    } else if (kind === 2) { // Dots and a yoke of lace
      for (let i = 0; i < 40; i++) pen.disc(second, -0.24 + (i % 8) * 0.066 + (Math.floor(i / 8) % 2) * 0.033, 0.1 + Math.floor(i / 8) * 0.062, 0.01);
    } else { // A waistcoat with braid
      pen.facet(second, [-0.1, -0.04], [0.1, -0.04], [0.08, 0.5], [-0.08, 0.5]);
      for (const y of [0.08, 0.15, 0.22, 0.29]) for (const [tone, r] of [[look.ink, 0.013], [near(look, 45, 0.76), 0.009]] as const) pen.disc(tone, 0, y, r);
    }
    pen.flat(withAlpha(look.ink, 0.12), 0.13 * w, 0, 0.2, 0.5);
  });
  if (kind === 0 || kind === 1) bow(pen, second === cloth ? look.pale : second, 0, 0.012, 0.032);
  if (kind === 2) for (let i = 0; i < 7; i++) pen.ball(look.pale, -0.096 + i * 0.032, 0.012 + Math.sin((i / 6) * Math.PI) * 0.026, 0.023, 0.026, 0, 0.005);
  if (kind === 3) pen.limb(look.pale, [[-0.06, -0.012], [0, 0.012], [0.06, -0.012]], [0.02, 0.022, 0.02]);
  if (prize) rosette(pen, prize, -0.13 * w, 0.17, 0.05);
}

const rosette = (pen: Pen, color: string, x: number, y: number, r: number) => pen.at(x, y, r, (p) => {
  const { look } = p;
  for (const side of [-1, 1]) p.poly(color, [[side * 0.1, 0.4], [side * 0.75, 2.2], [side * 0.36, 2.0], [side * 0.05, 2.25]], 0.13);
  p.form(color, (c) => {
    for (let i = 0; i < 24; i++) c.lineTo(...polar(i % 2 ? 1.1 : 0.88, (i / 24) * TAU));
    c.closePath();
  }, 0.13);
  p.ball(look.pale, 0, 0, 0.6, 0.6, 0, 0.08);
  for (const side of [-1, 1]) p.limb(look.ink, [[0, 0.04], [side * 0.22, 0.1], [side * 0.42, -0.12]], [0.09, 0.1, 0.03], 0);
});

/** A walrus with a kind face; the head has a radius of one */
function drawWalrus(pen: Pen, hide: string) {
  const { look } = pen;
  pen.blob(hide, [[0, -1.05], [0.8, -0.75], [1.2, 0.1], [1.0, 0.9], [0, 1.24], [-1.0, 0.9], [-1.2, 0.1], [-0.8, -0.75]]);
  for (const side of [-1, 1]) {
    pen.poly(look.pale, [[side * 0.2, 0.75], [side * 0.5, 0.75], [side * 0.4, 1.9]]);
    pen.ball(light(look, hide, 0.35), side * 0.38, 0.5, 0.48, 0.4);
    pen.disc(look.ink, side * 0.46, -0.24, 0.11, 0.13);
    pen.arc(deep(look, hide, 0.5), 0.07, side * 0.46, -0.32, 0.24, Math.PI * 1.15, Math.PI * 1.85);
  }
  pen.ball(look.ink, 0, 0.12, 0.24, 0.15, 0, 0);
}

// ── Jury and prizes ─────────

function cup(pen: Pen, gold: string) {
  const { look } = pen;
  for (const side of [-1, 1]) {
    pen.arc(deep(look, gold, 0.72), 0.17, side * 0.42, -0.96, 0.2, 0, TAU);
    pen.arc(gold, 0.09, side * 0.42, -0.96, 0.2, 0, TAU);
  }
  pen.box(look.ink, -0.32, -0.2, 0.64, 0.2, 0.03, 0);
  pen.poly(gold, [[-0.07, -0.66], [0.07, -0.66], [0.2, -0.2], [-0.2, -0.2]]);
  pen.form(gold, (c) => {
    c.moveTo(-0.44, -1.24);
    c.lineTo(0.44, -1.24);
    c.quadraticCurveTo(0.42, -0.56, 0, -0.56);
    c.quadraticCurveTo(-0.42, -0.56, -0.44, -1.24);
  });
  pen.flat(light(look, gold, 0.6), -0.32, -1.14, 0.09, 0.36, 0.04);
  for (const side of [-1, 1]) pen.limb(deep(look, gold, 0.75), [[0, -0.88], [side * 0.12, -0.84], [side * 0.24, -0.98]], [0.04, 0.05, 0.015], 0);
}

const TOOLS: readonly ((pen: Pen, a: string, b: string) => void)[] = [
  (pen) => cup(pen, near(pen.look, 45, 0.72)),
  (pen, a, b) => { // A tin of wax and its lid
    const { look } = pen;
    pen.ball(a, 0.36, -0.3, 0.32, 0.32);
    pen.ball(light(look, a, 0.7), 0.36, -0.3, 0.23, 0.23, 0, 0);
    for (const side of [-1, 1]) pen.limb(look.ink, [[0.36, -0.28], [0.36 + side * 0.08, -0.26], [0.36 + side * 0.16, -0.36]], [0.03, 0.036, 0.012], 0);
    pen.box(b, -0.46, -0.24, 0.6, 0.24, 0.04);
    pen.ball(light(look, near(look, 45, 0.8), 0.4), -0.16, -0.24, 0.3, 0.07);
  },
  (pen, a) => { // A comb in a glass
    const { look } = pen;
    pen.at(0.1, -0.2, 1, (p) => {
      p.box(a, -0.1, -0.78, 0.1, 0.84, 0.04);
      for (let i = 0; i < 9; i++) p.line(a, 0.036, [0, -0.72 + i * 0.075], [0.16, -0.72 + i * 0.075]);
    }, 0.3);
    pen.limb(near(look, 28, 0.4), [[-0.08, -0.14], [-0.2, -0.76]], [0.045, 0.045]);
    pen.box(look.ink, -0.3, -1.0, 0.18, 0.24, 0.05, 0);
    pen.box(light(look, near(look, 200, 0.8), 0.3), -0.24, -0.44, 0.48, 0.44, [0.02, 0.02, 0.08, 0.08]);
  },
  (pen, a) => { // Scissors
    const { look } = pen;
    for (const side of [-1, 1]) {
      pen.limb(light(look, near(look, 210, 0.66), 0.3), [[side * -0.14, -0.86], [0, -0.42], [side * 0.07, -0.28]], [0.02, 0.06, 0.05]);
      pen.arc(deep(look, a, 0.72), 0.17, side * 0.17, -0.14, 0.12, 0, TAU);
      pen.arc(a, 0.09, side * 0.17, -0.14, 0.12, 0, TAU);
    }
    pen.disc(look.ink, 0, -0.42, 0.035);
  },
  (pen, a, b) => { // A hand mirror on a stand
    const { look } = pen;
    pen.poly(b, [[-0.05, -0.4], [0.05, -0.4], [0.2, 0], [-0.2, 0]]);
    pen.ball(a, 0, -0.72, 0.38, 0.42);
    pen.ball(light(look, near(look, 200, 0.8), 0.4), 0, -0.72, 0.28, 0.32, 0, 0.03);
    pen.line(look.pale, 0.05, [-0.14, -0.66], [0.02, -0.88]);
  },
];

/** `span` is where a judge can reach a curl, seen from the feet, in heights of the person. */
const JUDGES: readonly ((pen: Pen, wear: Wear, tint: Tache['tint']) => void)[] = [
  (pen, wear, tint) => { // Combs from a ladder
    const { look } = pen;
    const wood = tint(35, 0.6);
    for (const x of [-0.13, 0.13]) pen.limb(wood, [[x * 1.4, 0], [x, -0.72]], [0.022, 0.02]);
    for (let i = 0; i < 4; i++) pen.limb(wood, [[-0.17 + i * 0.012, -0.1 - i * 0.17], [0.17 - i * 0.012, -0.1 - i * 0.17]], [0.017, 0.017]);
    pen.at(0, -0.4, 1, (p) => drawPerson(p, wear, posed({ back: true, hands: [[-0.2, -0.98], [0.14, -0.9]], arms: [-1, 1], feet: [[-0.06, -0.02], [0.06, -0.02]] }), {
      held: [(h) => {
        h.box(tint(5, 0.52), -0.09, -0.05, 0.2, 0.034, 0.012, 0.01);
        for (let i = 0; i < 7; i++) h.line(look.ink, 0.01, [-0.075 + i * 0.027, -0.05], [-0.075 + i * 0.027, -0.1]);
      }, null],
    }));
  },
  (pen, wear, tint) => { // Looks very closely
    drawPerson(pen, wear, posed({ face: 0.8, hip: [-0.05, -0.46], neck: [0.03, -0.76], hands: [[-0.16, -0.5], [0.24, -0.86]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1] }), {
      mood: 'open',
      held: [null, (h) => {
        h.line(pen.look.ink, 0.036, [0, 0.03], [0.02, -0.08]);
        h.ball(light(pen.look, tint(200, 0.8), 0.4), 0.035, -0.16, 0.085, 0.085, 0, 0.03);
        h.arc(pen.look.pale, 0.014, 0.035, -0.16, 0.055, 3.3, 4.6);
      }],
    });
  },
  (pen, wear, tint) => { // Takes a photograph
    const { look } = pen;
    drawPerson(pen, wear, posed({ face: 0.7, hip: [-0.12, -0.46], neck: [-0.1, -0.77], hands: [[0.02, -0.7], [0.08, -0.66]], feet: [[-0.2, 0], [-0.04, 0]], arms: [-1, -1] }));
    for (const x of [0.04, 0.16, 0.28]) pen.line(look.ink, 0.024, [0.16, -0.62], [x, 0]);
    pen.box(tint(24, 0.36), 0.04, -0.82, 0.2, 0.2, 0.02);
    pen.poly(look.ink, [[0.24, -0.79], [0.33, -0.83], [0.33, -0.63], [0.24, -0.66]], 0);
    pen.ball(tint(200, 0.76), 0.33, -0.73, 0.03, 0.075);
    pen.form(tint(48, 0.9), (c) => {
      for (let i = 0; i < 18; i++) c.lineTo(...polar(i % 2 ? 0.07 : 0.15, (i / 18) * TAU, 0.14, -0.98));
      c.closePath();
    }, 0.012);
  },
  (pen, wear, tint) => { // Holds up a round board: full marks
    drawPerson(pen, wear, posed({ hands: [[-0.15, -0.5], [0.12, -1.02]], arms: [1, 1] }), { mood: 'laugh' });
    pen.line(pen.look.ink, 0.03, [0.12, -0.98], [0.12, -1.2]);
    pen.ball(pen.look.pale, 0.12, -1.3, 0.16, 0.16, 0, 0.02);
    pen.form(tint(5, 0.52), (c) => {
      const [x, y, r] = [0.12, -1.29, 0.085];
      c.moveTo(x, y + r);
      c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.5, x, y - r * 0.45);
      c.bezierCurveTo(x + r * 0.9, y - r * 1.5, x + r * 1.9, y - r * 0.2, x, y + r);
    }, 0);
    pen.ball(wear.skin, 0.12, -1.02, 0.031);
  },
  (pen, wear) => drawPerson(pen, wear, posed({ back: true, hands: [[-0.1, -0.82], [0.1, -0.82]], arms: [-1, 1] })), // Applauds
];

// scheme-mode: semantic — bg for the wallpaper, hair, clothes and prizes from the foregrounds
export const moustacheCurlContest: PatternGenerator = {
  name: 'moustache-curl-contest',
  displayName: 'Moustache Curl Contest',
  description:
    'A contest for the grandest moustache: giant spirals, handlebars, plaits and scrolls on men, women, a walrus and a marble bust. One carries teacups, one is a perch for birds and one is really a cat. The jury combs, measures and hands out rosettes.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const curlSize = getParam(options, paramDefs, 'curlSize');
    const extravagance = getParam(options, paramDefs, 'extravagance');
    const contest = getParam(options, paramDefs, 'contest');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.52, 112);
    const [slideX, slideY, first, firstHue, stepRoll] = rolls(forkRand(rand), 5);
    const stride = pick([1, 3, 5, 7, 9, 11, 13], stepRoll);
    const personAt = forkPlaces(rand);
    const tableAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.007);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = look.single ? [look.brights[0], ink, look.brights[2]] : look.brights;
    const tint = (hue: number, level: number) => near(look, hue, level);
    const [across, down] = [0.98, 1.02];
    const [offX, offY] = [(slideX - 0.5) * across, -0.5 + (slideY - 0.5) * 0.24];
    const [headY, table] = [0.42, 0.86];
    const reach = halfX + 0.1;

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down); row++) {
      const top = offY + row * down;
      if (top > halfY || top + down < -halfY) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const hue = colors[wrap(row + Math.floor(firstHue * 7), colors.length)];
      const wall = night ? toned(look, lerpColor(bg, look.single ? pale : hue, 0.3), 0.2) : lerpColor(bg, look.single ? ink : hue, look.single ? 0.12 : 0.22);
      const print = night ? lerpColor(wall, pale, 0.09) : lerpColor(wall, look.single ? ink : hue, 0.16);
      pen.flat(wall, -reach, top, reach * 2, down);
      // Stripes with small moustaches between them
      const step = 0.196;
      for (let i = Math.floor((-reach - shift) / step) - 1; i * step + shift < reach + step; i++) pen.flat(lerpColor(wall, print, 0.55), shift + i * step, top, step * 0.5, down);
      if (unit * step > 14) pen.form(print, (c) => {
        for (let j = 0; j < 6; j++) for (let i = Math.floor((-reach - shift) / step) - 1; i * step + shift < reach + step; i++) {
          const [x, y] = [shift + (i + 0.25 + (j % 2) * 0.5) * step, top + 0.07 + j * 0.15];
          c.moveTo(x, y);
          for (const side of [1, -1]) {
            c.bezierCurveTo(x + side * 0.016, y - 0.016, x + side * 0.034, y + 0.016, x + side * 0.056, y - 0.012);
            c.bezierCurveTo(x + side * 0.046, y + 0.03, x + side * 0.014, y + 0.024, x, y + 0.01);
            c.lineTo(x, y);
          }
        }
      }, 0);

      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      const line = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        const [skinRoll, hairRoll, clothRoll, tune, prize, accentRoll, hatRoll] = rolls(personAt(row, col), 7);
        const one = CONTESTANTS[wrap((col + row * 5) * stride + Math.floor(first * CONTESTANTS.length), CONTESTANTS.length)];
        const marble = lerpColor(pale, near(look, 210, 0.7), 0.14);
        const vivid = [pick(colors, (hairRoll * 1.7) % 1), night ? pick(colors, (hairRoll * 5.3) % 1) : ink, pick(colors, (tune * 6.1) % 1), pick(look.hairs, hairRoll)];
        const skin = one.who === 'statue' ? marble : distinct(wall, [pick(look.skins, skinRoll), ...look.skins], 34);
        const hair = one.who === 'statue' ? lerpColor(marble, ink, 0.2) : distinct(wall, [...[...vivid.slice(Math.floor(tune * 4)), ...vivid].filter((color) => contrastRatio(color, skin) > 1.5 && contrastRatio(color, wall) > 1.7), ink, pale], 80);
        const cloth = one.who === 'statue' ? marble : distinct(wall, [pick(colors, clothRoll), ...colors, ink], 90);
        const second = distinct(cloth, [pick(colors, accentRoll), pale, ink], 90);
        const hat = distinct(hair, [pick([...colors, ink], hatRoll), ...colors, ink, pale], 80);
        return { x: shift + col * across, col, one, skin, hair, cloth, second, hat, prize, accentRoll };
      });

      // ── A round of light behind each head
      for (const { x, col } of line) {
        const glow = colors[wrap(col + row + Math.floor(firstHue * 7), colors.length)];
        const disc = night ? lerpColor(wall, glow, 0.34) : lerpColor(wall, pale, 0.62);
        pen.disc(disc, x, top + headY + 0.02, 0.36);
        pen.stroke(night ? lerpColor(wall, glow, 0.6) : lerpColor(wall, look.single ? ink : glow, 0.42), 0.012, (c) => c.arc(x, top + headY + 0.02, 0.385, 0, TAU));
      }

      for (const { x, one, skin, hair, cloth, second, hat, prize, accentRoll } of line) {
        if (x - 0.62 > halfX || x + 0.62 < -halfX) continue;
        const y = top + headY;
        const r = one.who === 'walrus' ? 0.15 : one.who === 'child' ? 0.135 : 0.142;
        const wins = prize < contest * 0.8;
        const hide = distinct(wall, [near(look, 24, 0.5), near(look, 210, 0.5), ...colors], 60);
        pen.at(x, y + (one.who === 'walrus' ? 0.2 : 0.17), 1, (p) => drawBust(p, one.collar, one.who, cloth, second, one.who === 'walrus' ? hide : skin, wins ? distinct(cloth, [near(look, [45, 5, 210][Math.floor(prize * 97) % 3], 0.6), ...colors, pale], 80) : null));
        pen.at(x, y, r, (head) => {
          if (one.who === 'walrus') drawWalrus(head, hide);
          else drawHead(head, { skin, hair, style: one.style, beard: 3, specs: one.tache === 5 && one.who !== 'statue' }, 0, false, one.who === 'statue' ? 'calm' : prize * 97 % 1 < 0.4 ? 'closed' : 'smile');
          if (one.hat >= 0) HATS[one.hat](head, hat, distinct(hat, [second, pale, ink], 80));
        }, 0, false, 0.09);
        const tacheHair = one.who === 'walrus' ? distinct(hide, [light(look, hide, 0.7), pale, ink], 70) : hair;
        const accent = distinct(tacheHair, [near(look, 5, 0.54), pick(colors, accentRoll), pale], 90);
        pen.at(x, y + r * 0.42, 1, (p) => {
          const paint = (tip: Pen) => TACHES[one.tache]({ pen: tip, hair: tacheHair, size: curlSize, extra: extravagance, accent, tint });
          if (unit > 90) p.at(0.012, 0.02, 1, (q) => paint(new Pen(ctx, look, q.pixel, 0, lerpColor(night ? wall : lerpColor(wall, pale, 0.3), ink, night ? 0.45 : 0.24))));
          paint(p);
        });
      }

      // ── The judges' table with a cloth
      const linen = night ? toned(look, hue, 0.4) : hue;
      const hem = distinct(linen, [colors[wrap(row + 2 + Math.floor(firstHue * 7), colors.length)], pale, ink], 80);
      pen.flat(deep(look, wall, 0.5), -reach, top + table + 0.05, reach * 2, down - table - 0.05);
      pen.flat(withAlpha(ink, 0.18), -reach, top + table - 0.014, reach * 2, 0.02);
      pen.box(pale, -reach, top + table, reach * 2, 0.03, 0, 0.006);
      const scallop = 0.14;
      for (let i = Math.floor((-halfX - shift) / scallop) - 1; i * scallop + shift < halfX + scallop; i++) pen.form(i % 2 ? linen : light(look, linen, 0.24), (c) => {
        const x = shift + i * scallop;
        c.moveTo(x, top + table + 0.03);
        c.lineTo(x + scallop, top + table + 0.03);
        c.lineTo(x + scallop, top + table + 0.09);
        c.quadraticCurveTo(x + scallop * 0.5, top + table + 0.168, x, top + table + 0.09);
        c.closePath();
      }, 0.006);
      for (let i = Math.floor((-halfX - shift) / scallop) - 1; i * scallop + shift < halfX + scallop; i++) pen.disc(hem, shift + (i + 0.5) * scallop, top + table + 0.08, 0.016);

      // ── Jury, prizes and tools between the contestants
      for (const { x, col } of line) {
        const [there, kind, who, left, right, toolA, toolB, tape] = rolls(tableAt(row, col), 8);
        const gap = x + across / 2;
        const y = top + table + 0.012;
        const paints = [colors[Math.floor(toolA * colors.length)], colors[(Math.floor(toolA * colors.length) + 1) % colors.length]] as const;
        if (tape < contest * 0.4) {
          // A tape measure over the whole width, with marks but without numbers
          const yellow = near(look, 48, 0.82);
          const [a, b, ty] = [x - 0.4, x + 0.4, top + headY + 0.33];
          const sag = (t: number): Dot => [mix(a, b, t), ty + 0.05 * (1 - (2 * t - 1) ** 2)];
          for (const [tone, w] of [[ink, 0.036], [yellow, 0.024]] as const) pen.curve(tone, w, [0, 0.25, 0.5, 0.75, 1].map(sag));
          for (let i = 1; i < 32; i++) {
            const [px, py] = sag(i / 32);
            pen.line(ink, 0.004, [px, py - 0.011], [px, py - (i % 4 ? 0.003 : -0.009)]);
          }
          for (const px of [a, b]) pen.box(near(look, 5, 0.5), px - 0.018, ty - 0.026, 0.036, 0.052, 0.01);
        }
        if (there < contest) {
          const wear = wearOf(look, forkRand(() => who), wall);
          pen.disc(withAlpha(ink, 0.24), gap, y, 0.08, 0.01);
          pen.at(gap, y, 0.36, (p) => JUDGES[Math.floor(kind * JUDGES.length)](p, wear, tint), 0, left < 0.5, 0.018);
        } else pen.at(gap, y, 0.2, (p) => TOOLS[0](p, ...paints), 0, false, 0.035);
        if (left < 0.35 + contest * 0.6) pen.at(gap - 0.17, y, 0.125, (p) => TOOLS[Math.floor(toolA * TOOLS.length)](p, ...paints), 0, false, 0.05);
        if (right < 0.35 + contest * 0.6) pen.at(gap + 0.17, y, 0.125, (p) => TOOLS[Math.floor(toolB * TOOLS.length)](p, paints[1], paints[0]), 0, false, 0.05);
      }
    }
    ctx.restore();
  },
};
