import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, hasWarmth, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'angelSize', label: 'Angel Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tracks', label: 'Tracks', min: 0.15, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'snow', label: 'Snow (thin to deep)', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.75 }),
];

type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const TAU = Math.PI * 2;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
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
  cut: 'trousers' | 'skirt' | 'dress' | 'coat' | 'shorts';
  /** 0 plain, 1 stripes, 2 dots, 3 waistcoat, 4 one broad stripe, 5 checks, 6 zigzag */
  cloth: number;
  /** Width of the body, 1 is slim */
  wide: number;
  child: boolean;
  specs: boolean;
  /** Mittens or gloves */
  glove?: string;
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
    cloth: Math.floor(own[10] * 7),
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
  /** Where the knees are, for those who sit with crossed legs */
  knees?: readonly [Dot, Dot];
  /** Skirts and coats spread on the ground instead of hanging down */
  seated?: boolean;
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
  const { hip, neck, hands, feet, face, back = false, nod = 0, arms = [1, -1], legs = [-1, -1], knees, seated = false } = pose;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  /** A place on the torso: along the spine from neck (0) to hip (1), and across it */
  const on = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across * wide, neck[1] + uy * along - (ux / spine) * across * wide];
  const slim = 1 - Math.abs(face) * 0.3;
  const lean = Math.atan2(-ux, uy);
  const bare = cut === 'skirt' || cut === 'dress' || cut === 'shorts';
  const leg = (i: 0 | 1) => {
    const start = on(1, (i ? 1 : -1) * 0.036);
    const foot: Dot = [feet[i][0], feet[i][1] - 0.035];
    const knee = knees ? knees[i] : legs[i] ? elbow(start, foot, 0.225, 0.225, legs[i]) : between(start, foot, 0.5);
    pen.limb(bare ? skin : low, [start, knee, foot], bare ? [0.036, 0.031, 0.024] : [0.054, 0.046, 0.036]);
    if (cut === 'shorts') pen.limb(low, [start, between(start, knee, 0.8)], [0.056, 0.056]);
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
    pen.ball(wear.glove ?? skin, hand[0], hand[1], wear.glove ? 0.037 : 0.031);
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
  const hem = (cut === 'dress' ? 0.3 : cut === 'coat' ? 0.24 : cut === 'skirt' ? 0.22 : 0) * (seated ? 0.3 : 1);
  const flare = seated ? 0.2 : cut === 'coat' ? 0.105 : 0.16;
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
    if (cloth === 5) {
      for (const t of [0.25, 0.75]) pen.line(trim, 0.036, on(t, -0.13), on(t, 0.13));
      for (const x of [-0.045, 0.045]) pen.line(trim, 0.024, on(0, x), on(1.1, x));
    }
    if (cloth === 6) for (const t of [0.24, 0.6]) pen.line(trim, 0.024, ...[-3, -2, -1, 0, 1, 2, 3].map((k) => on(t + (k % 2 ? 0.14 : 0), k * 0.036)));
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

// ── Clothes for the cold ─────────

/** Bobble hat, drawn on a head of radius one */
const bobble = (color: string, trim: string) => (h: Pen) => {
  h.form(color, (c) => {
    c.moveTo(-1.04, -0.3);
    c.bezierCurveTo(-1.1, -1.7, 1.1, -1.7, 1.04, -0.3);
    c.closePath();
  });
  h.line(trim, 0.2, [-0.86, -0.78], [0.86, -0.78]);
  h.box(trim, -1.12, -0.52, 2.24, 0.42, 0.2);
  h.ball(trim, 0, -1.52, 0.36, 0.34);
};

/** Scarf with a loose end; the pen stands at the neck */
const scarf = (color: string, trim: string, side = 1) => (p: Pen) => {
  p.limb(color, [[side * 0.03, 0.03], [side * 0.06, 0.14], [side * 0.05, 0.22]], [0.03, 0.032, 0.036], 0.012);
  p.line(trim, 0.02, [side * 0.025, 0.17], [side * 0.09, 0.17]);
  p.limb(color, [[-0.07, 0.0], [0, 0.03], [0.07, 0.0]], [0.032, 0.036, 0.032], 0.012);
};

/** Makes somebody a child: a large head and no grey hair */
const young = (look: Look, wear: Wear, change: Partial<Wear> = {}): Wear => {
  const hairs = look.hairs.slice(0, -1);
  return { ...wear, hair: distinct(wear.skin, [hairs[(wear.style * 3) % hairs.length], ...hairs], 55), child: true, beard: 0, specs: false, ...change };
};

interface Snow {
  look: Look;
  tint: (hue: number, level: number) => string;
  /** The untouched field, its hollows, the pressed floor of a print, its shaded wall and the bright rim */
  field: string;
  hollow: string;
  floor: string;
  wall: string;
  rim: string;
  shade: string;
  /** 0 thin, 1 deep */
  depth: number;
}

type Trace = (c: Ctx) => void;

/** Slice of a circle with round corners: where an arm or a leg has swept. Runs clockwise. */
function fan(c: Ctx, x: number, y: number, r: number, from: number, to: number, tip = 0.05) {
  const soft = tip / r;
  c.moveTo(x, y);
  c.lineTo(...polar(r - tip, from, x, y));
  c.quadraticCurveTo(...polar(r, from, x, y), ...polar(r, from + soft, x, y));
  c.arc(x, y, r, from + soft, to - soft);
  c.quadraticCurveTo(...polar(r, to, x, y), ...polar(r - tip, to, x, y));
  c.closePath();
}
const round = (c: Ctx, x: number, y: number, rx: number, ry = rx, turn = 0) => {
  c.moveTo(...polar(rx, turn, x, y));
  c.ellipse(x, y, rx, ry, turn, 0, TAU);
};

/** Presses a shape into the snow. The light always comes from the upper left of the picture. */
function press(pen: Pen, snow: Snow, turn: number, trace: Trace, detail?: (pen: Pen) => void) {
  const { ctx, pixel } = pen;
  const { depth, floor, wall, rim, shade } = snow;
  const local = (by: number): Dot => polar(by, 0.9 - turn);
  const grown = (color: string, by: number, [dx, dy]: Dot) => {
    ctx.save();
    ctx.translate(dx, dy);
    ctx.beginPath();
    trace(ctx);
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(by * 2, 1.4 / pixel);
    ctx.stroke();
    ctx.fill();
    ctx.restore();
  };
  grown(shade, 0.036 + depth * 0.02, local(0.016 + depth * 0.02));
  grown(rim, 0.032 + depth * 0.022, [0, 0]);
  pen.form(wall, trace, 0);
  pen.clip(trace, () => {
    grown(floor, 0, local(0.034 + depth * 0.04));
    detail?.(pen);
  });
}

/** The angel of a person of height one, feet at y = 0 */
const angelTrace = (reach: number, low: number, wide: number): Trace => (c) => {
  round(c, 0, -0.885, 0.118, 0.125);
  round(c, 0, -0.6, 0.12, 0.23);
  fan(c, 0.05, -0.72, 0.39 * reach, -1.12, low);
  fan(c, -0.05, -0.72, 0.39 * reach, Math.PI - low, Math.PI + 1.12);
  fan(c, 0, -0.52, 0.55, Math.PI / 2 - wide, Math.PI / 2 + wide, 0.07);
};
const angelLines = (snow: Snow, reach: number, low: number, wide: number) => (pen: Pen) => {
  for (const side of [0, 1]) for (const r of [0.2, 0.28, 0.345]) {
    pen.stroke(snow.wall, 0.017, (c) => (side ? c.arc(0.05, -0.72, r * reach, -0.95, low - 0.22) : c.arc(-0.05, -0.72, r * reach, Math.PI - low + 0.22, Math.PI + 0.95)));
  }
  for (const r of [0.32, 0.41, 0.49]) pen.stroke(snow.wall, 0.017, (c) => c.arc(0, -0.52, r, Math.PI / 2 - wide + 0.14, Math.PI / 2 + wide - 0.14));
  pen.disc(snow.wall, 0, -0.875, 0.084, 0.09);
  pen.disc(snow.wall, 0, -0.6, 0.075, 0.17);
};
function personAngel(pen: Pen, snow: Snow, turn: number, reach = 1, low = 0.75, wide = 0.52) {
  press(pen, snow, turn, angelTrace(reach, low, wide), angelLines(snow, reach, low, wide));
}

/** Four wings, two ears and a tail that never stopped */
function dogAngel(pen: Pen, snow: Snow, turn: number) {
  press(pen, snow, turn, (c) => {
    round(c, 0, -0.45, 0.13, 0.28);
    round(c, 0, -0.84, 0.115, 0.13);
    round(c, 0, -0.97, 0.06, 0.07);
    for (const s of [-1, 1]) round(c, s * 0.125, -0.82, 0.05, 0.12, -s * 0.5);
    fan(c, 0.06, -0.6, 0.36, -0.75, 0.42);
    fan(c, -0.06, -0.6, 0.36, Math.PI - 0.42, Math.PI + 0.75);
    fan(c, 0.06, -0.32, 0.36, -0.2, 0.95);
    fan(c, -0.06, -0.32, 0.36, Math.PI - 0.95, Math.PI + 0.2);
    fan(c, 0, -0.2, 0.26, Math.PI / 2 - 0.42, Math.PI / 2 + 0.42, 0.03);
  }, (p) => {
    for (const r of [0.2, 0.28]) {
      p.stroke(snow.wall, 0.017, (c) => c.arc(0.06, -0.6, r, -0.6, 0.28));
      p.stroke(snow.wall, 0.017, (c) => c.arc(-0.06, -0.6, r, Math.PI - 0.28, Math.PI + 0.6));
      p.stroke(snow.wall, 0.017, (c) => c.arc(0.06, -0.32, r, -0.05, 0.8));
      p.stroke(snow.wall, 0.017, (c) => c.arc(-0.06, -0.32, r, Math.PI - 0.8, Math.PI + 0.05));
    }
    p.disc(snow.wall, 0, -0.45, 0.08, 0.2);
    p.disc(snow.wall, 0, -0.84, 0.07, 0.08);
  });
}

/** Antlers take the most room */
function deerAngel(pen: Pen, snow: Snow, turn: number) {
  press(pen, snow, turn, (c) => {
    round(c, 0, -0.42, 0.13, 0.25);
    round(c, 0, -0.72, 0.075, 0.13);
    for (const s of [-1, 1]) {
      round(c, s * 0.1, -0.76, 0.03, 0.075, s * 1.1);
      // Beam and three points, each a slim ellipse
      for (const [x, y, rx, a] of [[0.15, -0.94, 0.17, -0.95], [0.14, -1.05, 0.1, -1.75], [0.26, -1.08, 0.11, -1.35], [0.29, -1.0, 0.1, -0.35]]) round(c, s * x, y, rx, 0.032, s > 0 ? a : Math.PI - a);
    }
    fan(c, 0.05, -0.56, 0.4, -0.35, 0.3, 0.03);
    fan(c, -0.05, -0.56, 0.4, Math.PI - 0.3, Math.PI + 0.35, 0.03);
    fan(c, 0.04, -0.26, 0.38, 0.45, 1.1, 0.03);
    fan(c, -0.04, -0.26, 0.38, Math.PI - 1.1, Math.PI - 0.45, 0.03);
  }, (p) => {
    p.disc(snow.wall, 0, -0.42, 0.075, 0.17);
    p.disc(snow.wall, 0, -0.7, 0.042, 0.08);
  });
}

/** The cat lay down, thought about it and got up again */
function catAngel(pen: Pen, snow: Snow, turn: number) {
  press(pen, snow, turn, (c) => {
    round(c, 0, -0.38, 0.23, 0.3);
    round(c, 0, -0.72, 0.15, 0.13);
    for (const s of [-1, 1]) round(c, s * 0.095, -0.84, 0.035, 0.08, s * 0.35);
    round(c, 0.22, -0.16, 0.17, 0.05, -0.5);
    round(c, 0.33, -0.3, 0.05, 0.1, 0.2);
  }, (p) => {
    p.stroke(snow.wall, 0.018, (c) => c.ellipse(0, -0.38, 0.14, 0.2, 0, 0, TAU));
    for (const s of [-1, 1]) p.disc(snow.wall, s * 0.09, -0.15, 0.04, 0.035);
  });
}

function rabbitAngel(pen: Pen, snow: Snow, turn: number) {
  press(pen, snow, turn, (c) => {
    round(c, 0, -0.34, 0.15, 0.22);
    round(c, 0, -0.62, 0.11, 0.11);
    for (const s of [-1, 1]) {
      round(c, s * 0.12, -0.86, 0.05, 0.2, s * 0.4);
      round(c, s * 0.15, -0.09, 0.065, 0.15, -s * 0.4);
    }
    fan(c, 0.05, -0.46, 0.27, -0.6, 0.4, 0.03);
    fan(c, -0.05, -0.46, 0.27, Math.PI - 0.4, Math.PI + 0.6, 0.03);
    round(c, 0, -0.09, 0.055, 0.05);
  }, (p) => {
    p.disc(snow.wall, 0, -0.34, 0.09, 0.14);
    for (const s of [-1, 1]) p.disc(snow.wall, s * 0.12, -0.86, 0.02, 0.13, s * 0.4);
  });
}

/** Every feather of the sparrow, and its two feet */
function sparrowAngel(pen: Pen, snow: Snow, turn: number) {
  press(pen, snow, turn, (c) => {
    round(c, 0, -0.5, 0.13, 0.2);
    round(c, 0, -0.74, 0.1, 0.1);
    for (const s of [-1, 1]) for (let i = 0; i < 5; i++) {
      const a = -0.75 + i * 0.32;
      const [x, y] = polar(0.3 - i * 0.012, a, 0.03, -0.55);
      round(c, s * x, y, 0.21 - i * 0.02, 0.055, s > 0 ? a : Math.PI - a);
    }
    for (const a of [-0.28, 0, 0.28]) round(c, Math.sin(a) * 0.28, -0.36 + Math.cos(a) * 0.2, 0.045, 0.14, -a);
  }, (p) => {
    p.disc(snow.wall, 0, -0.52, 0.07, 0.12);
    p.disc(snow.wall, 0, -0.74, 0.05, 0.05);
  });
}

/** It tried its best */
function hedgehogAngel(pen: Pen, snow: Snow, turn: number) {
  press(pen, snow, turn, (c) => {
    round(c, 0, -0.42, 0.27, 0.3);
    round(c, 0, -0.76, 0.07, 0.11);
    for (let i = 0; i < 17; i++) {
      const a = -1.2 + (i / 16) * (Math.PI + 2.4);
      const [x, y] = polar(0.31, a, 0, -0.42);
      round(c, x, y, 0.09, 0.024, a);
    }
  }, (p) => {
    for (let k = 0; k < 3; k++) for (let i = 0; i < 6 + k * 5; i++) p.disc(snow.wall, ...polar(0.07 + k * 0.08, (i / (6 + k * 5)) * TAU + k, 0, -0.42), 0.019);
  });
}

/** Broad wings and broad feet */
function duckAngel(pen: Pen, snow: Snow, turn: number) {
  press(pen, snow, turn, (c) => {
    round(c, 0, -0.42, 0.16, 0.24);
    round(c, 0, -0.74, 0.1, 0.11);
    round(c, 0, -0.88, 0.07, 0.06);
    fan(c, 0.06, -0.52, 0.42, -0.7, 0.5);
    fan(c, -0.06, -0.52, 0.42, Math.PI - 0.5, Math.PI + 0.7);
    for (const s of [-1, 1]) fan(c, s * 0.07, -0.24, 0.24, Math.PI / 2 - s * 0.35 - 0.38, Math.PI / 2 - s * 0.35 + 0.38, 0.02);
  }, (p) => {
    p.disc(snow.wall, 0, -0.42, 0.1, 0.16);
    p.disc(snow.wall, 0, -0.74, 0.05, 0.06);
    for (const r of [0.24, 0.33]) {
      p.stroke(snow.wall, 0.017, (c) => c.arc(0.06, -0.52, r, -0.55, 0.35));
      p.stroke(snow.wall, 0.017, (c) => c.arc(-0.06, -0.52, r, Math.PI - 0.35, Math.PI + 0.55));
    }
    for (const s of [-1, 1]) for (const a of [-0.22, 0, 0.22]) p.line(snow.wall, 0.014, [s * 0.07, -0.24], polar(0.21, Math.PI / 2 - s * 0.35 + a, s * 0.07, -0.24));
  });
}

function snowmanAngel(pen: Pen, snow: Snow, turn: number) {
  press(pen, snow, turn, (c) => {
    round(c, 0, -0.22, 0.25);
    round(c, 0, -0.56, 0.19);
    round(c, 0, -0.83, 0.135);
    fan(c, 0.08, -0.6, 0.38, -0.5, 0.3, 0.02);
    fan(c, -0.08, -0.6, 0.38, Math.PI - 0.3, Math.PI + 0.5, 0.02);
  }, (p) => {
    for (let i = 0; i < 6; i++) for (const s of [0, 1]) {
      const a = -0.45 + i * 0.14;
      p.line(snow.wall, 0.014, polar(0.1, s ? a : Math.PI - a, s ? 0.08 : -0.08, -0.6), polar(0.36, s ? a : Math.PI - a, s ? 0.08 : -0.08, -0.6));
    }
    for (const [y, r] of [[-0.22, 0.16], [-0.56, 0.11], [-0.83, 0.07]]) p.stroke(snow.wall, 0.016, (c) => c.arc(0, y, r, 0, TAU));
  });
}

/** An angel that forgot to take the skis off */
function skierAngel(pen: Pen, snow: Snow, turn: number) {
  press(pen, snow, turn, (c) => {
    for (const s of [-1, 1]) round(c, s * 0.1, -0.06, 0.033, 0.36, s * 0.42);
    for (const s of [-1, 1]) round(c, s * 0.37, -0.62, 0.016, 0.3, s * 0.15);
  });
  personAngel(pen, snow, turn, 0.92, 0.6, 0.36);
}

// ── Those who made them ─────────

/** Dressed for the snow, in strong colours */
function warmWear(snow: Snow, rand: Rand): Wear {
  const { look } = snow;
  const wear = wearOf(look, rand, snow.field);
  const [cut, cloth, hue] = rolls(rand, 3);
  return { ...wear, cut: cut < 0.6 ? 'trousers' : 'coat', cloth: pick([1, 2, 5, 6, 1], cloth), glove: distinct(wear.top, [snow.tint(hue * 360, 0.5), wear.trim, look.ink], 80), shoe: distinct(snow.field, [look.ink, look.pale]), beard: cut < 0.15 ? 2 : 0 };
}
const warm = (wear: Wear, more: Extras = {}): Extras => ({ hat: bobble(wear.glove ?? wear.top, wear.trim), torso: scarf(wear.trim, wear.top), ...more });

/** Flat on the back, arms and legs in full swing */
const SWEEP: Pose = { hip: [0, -0.47], neck: [0, -0.77], hands: [[-0.32, -0.93], [0.32, -0.88]], feet: [[-0.2, -0.05], [0.2, -0.05]], face: 0, arms: [1, -1], legs: [0, 0] };

function shadowOf(pen: Pen, snow: Snow, x: number, y: number, r: number) {
  pen.disc(snow.shade, x + r * 0.45, y + r * 0.1, r, r * 0.3, 0.12);
}
function stander(pen: Pen, snow: Snow, x: number, y: number, size: number, wear: Wear, pose: Pose, more: Extras = {}, mirror = false) {
  shadowOf(pen, snow, x, y, size * 0.24);
  pen.at(x, y, size, (p) => drawPerson(p, wear, pose, warm(wear, more)), 0, mirror);
}

/** Side view, paws at y = 0, looks right */
function dog(pen: Pen, snow: Snow, fur: string, coat: string) {
  const { look } = pen;
  const patch = distinct(fur, [deep(look, fur, 0.6), light(look, fur, 0.7)], 60);
  pen.limb(fur, [[-0.24, -0.34], [-0.36, -0.44], [-0.36, -0.58]], [0.035, 0.03, 0.02]);
  for (const x of [-0.14, 0.17]) pen.limb(deep(look, fur, 0.25), [[x, -0.2], [x + 0.01, -0.02]], [0.042, 0.036]);
  pen.blob(fur, [[-0.27, -0.36], [-0.1, -0.42], [0.18, -0.42], [0.25, -0.3], [0.18, -0.16], [-0.18, -0.16], [-0.28, -0.24]]);
  for (const x of [-0.2, 0.1]) pen.limb(fur, [[x, -0.22], [x, -0.025]], [0.05, 0.04]);
  const wrap: Trace = (c) => traceSmooth(c, [[-0.18, -0.425], [0.02, -0.435], [0.17, -0.44], [0.2, -0.3], [0.13, -0.15], [-0.12, -0.15], [-0.2, -0.28]]);
  pen.form(coat, wrap);
  pen.clip(wrap, () => {
    for (const x of [-0.13, -0.02, 0.09]) pen.line(look.pale, 0.03, [x, -0.5], [x, -0.1]);
  });
  pen.at(0.27, -0.5, 1, (p) => {
    p.blob(fur, [[-0.12, -0.13], [0.06, -0.15], [0.13, -0.03], [0.25, 0.02], [0.24, 0.09], [0.06, 0.12], [-0.1, 0.1]]);
    p.blob(patch, [[-0.08, -0.14], [0, -0.1], [-0.02, 0.1], [-0.12, 0.13], [-0.15, 0.0]]);
    p.disc(look.ink, 0.245, 0.03, 0.03, 0.026);
    p.disc(look.ink, 0.075, -0.04, 0.018, 0.023);
    p.arc(look.ink, 0.014, 0.17, 0.045, 0.045, 0.3, 2.2);
    p.limb(coat, [[-0.1, 0.13], [0.08, 0.14]], [0.03, 0.03]);
  });
  // Snow still on its back
  for (const [x, y] of [[-0.12, -0.44], [0.0, -0.45], [0.1, -0.45]]) pen.disc(snow.rim, x, y, 0.035, 0.02);
}

function sparrow(pen: Pen, snow: Snow) {
  const { look } = pen;
  const { tint } = snow;
  const back = tint(20, 0.42);
  for (const x of [-0.04, 0.06]) pen.line(look.ink, 0.03, [x, -0.1], [x + 0.01, 0]);
  pen.blob(back, [[-0.5, -0.42], [-0.24, -0.36], [-0.2, -0.22], [-0.46, -0.32]]);
  pen.blob(tint(35, 0.8), [[-0.28, -0.38], [-0.08, -0.62], [0.2, -0.6], [0.3, -0.36], [0.14, -0.1], [-0.14, -0.1]]);
  pen.blob(back, [[-0.3, -0.4], [-0.06, -0.56], [0.08, -0.4], [-0.08, -0.22], [-0.24, -0.26]]);
  pen.curve(light(look, back, 0.6), 0.03, [[-0.2, -0.34], [-0.06, -0.32], [0.03, -0.4]]);
  pen.ball(back, 0.18, -0.68, 0.2, 0.18);
  pen.blob(tint(35, 0.84), [[0.12, -0.66], [0.3, -0.7], [0.34, -0.58], [0.18, -0.53]], 0);
  pen.poly(tint(40, 0.7), [[0.34, -0.72], [0.5, -0.64], [0.34, -0.6]]);
  pen.disc(look.ink, 0.25, -0.71, 0.03);
}

function hedgehog(pen: Pen, snow: Snow) {
  const { look } = pen;
  const { tint } = snow;
  const [spine, face] = [tint(22, 0.3), tint(35, 0.74)];
  for (const x of [-0.12, 0.16]) pen.ball(face, x, -0.03, 0.06, 0.035);
  pen.poly(spine, Array.from({ length: 23 }, (_, i): Dot => polar(i % 2 ? 0.42 : 0.31, Math.PI * (0.98 + (i / 22) * 0.92), -0.04, -0.12)));
  pen.blob(spine, [[-0.36, -0.06], [-0.3, -0.32], [0, -0.44], [0.22, -0.3], [0.2, -0.05]], 0);
  for (const [x, y] of [[-0.2, -0.2], [-0.08, -0.32], [0.04, -0.2], [-0.06, -0.1], [0.1, -0.33]]) pen.line(light(look, spine, 0.45), 0.024, [x, y], [x - 0.05, y - 0.06]);
  pen.blob(face, [[0.12, -0.3], [0.28, -0.26], [0.48, -0.14], [0.42, -0.06], [0.14, -0.04]]);
  pen.disc(look.ink, 0.48, -0.14, 0.035);
  pen.disc(look.ink, 0.28, -0.18, 0.022);
  for (const [x, y] of [[-0.24, -0.38], [-0.02, -0.5], [0.14, -0.42]]) pen.ball(snow.rim, x, y, 0.07, 0.05, 0.2, 0.012);
}

function duck(pen: Pen, snow: Snow) {
  const { look } = pen;
  const { tint } = snow;
  const beak = tint(35, 0.6);
  for (const x of [-0.05, 0.08]) {
    pen.line(beak, 0.035, [x, -0.14], [x, -0.03]);
    pen.poly(beak, [[x - 0.04, 0.01], [x + 0.1, 0.01], [x + 0.01, -0.05]]);
  }
  const white = distinct(snow.field, [light(look, tint(45, 0.85), 0.3), tint(45, 0.7)], 50);
  pen.blob(white, [[-0.36, -0.38], [-0.2, -0.32], [0.04, -0.36], [0.2, -0.34], [0.2, -0.16], [0, -0.09], [-0.2, -0.14]]);
  pen.limb(white, [[0.12, -0.28], [0.15, -0.5], [0.16, -0.56]], [0.09, 0.055, 0.06]);
  pen.ball(tint(140, 0.38), 0.18, -0.62, 0.105, 0.095);
  pen.line(look.pale, 0.03, [0.09, -0.5], [0.21, -0.5]);
  pen.blob(beak, [[0.27, -0.65], [0.42, -0.6], [0.4, -0.55], [0.27, -0.57]]);
  pen.disc(look.ink, 0.21, -0.65, 0.018);
  pen.blob(tint(25, 0.45), [[-0.24, -0.29], [-0.02, -0.32], [0.08, -0.24], [-0.06, -0.15], [-0.2, -0.19]]);
}

function rabbit(pen: Pen, snow: Snow) {
  const { look } = pen;
  const fur = distinct(snow.field, [snow.tint(25, 0.55), look.ink], 60);
  for (const x of [-0.02, 0.09]) pen.limb(fur, [[x, -0.55], [x - 0.04, -0.85]], [0.05, 0.04]);
  pen.line(light(look, fur, 0.6), 0.03, [0.085, -0.6], [0.052, -0.82]);
  pen.blob(fur, [[-0.24, -0.02], [-0.26, -0.24], [-0.06, -0.42], [0.1, -0.4], [0.16, -0.2], [0.14, -0.02]]);
  pen.ball(look.pale, -0.27, -0.12, 0.07);
  pen.ball(fur, 0.07, -0.5, 0.15, 0.13);
  pen.ball(fur, -0.02, -0.04, 0.15, 0.045);
  pen.limb(fur, [[0.08, -0.28], [0.16, -0.2]], [0.035, 0.03]);
  pen.disc(look.ink, 0.12, -0.52, 0.018, 0.024);
  pen.disc(snow.tint(350, 0.6), 0.215, -0.48, 0.02);
}

function cat(pen: Pen, snow: Snow) {
  const { look } = pen;
  const fur = snow.tint(28, 0.58);
  const dark = deep(look, fur, 0.5);
  pen.limb(fur, [[-0.16, -0.05], [-0.34, -0.06], [-0.36, -0.22], [-0.28, -0.3]], [0.035, 0.035, 0.03, 0.025]);
  pen.blob(fur, [[-0.2, 0], [-0.22, -0.24], [-0.08, -0.46], [0.1, -0.46], [0.17, -0.2], [0.15, 0]]);
  for (const x of [0.03, 0.11]) pen.limb(fur, [[x, -0.2], [x + 0.01, -0.02]], [0.036, 0.034]);
  for (const y of [-0.16, -0.25, -0.34]) pen.curve(dark, 0.026, [[-0.2, y], [-0.12, y - 0.03], [-0.06, y + 0.01]]);
  pen.at(0.06, -0.58, 0.17, (h) => {
    for (const s of [-1, 1]) h.poly(fur, [[s * 0.9, -0.4], [s * 0.86, -1.36], [s * 0.2, -0.86]]);
    h.ball(fur, 0, 0, 1.06, 0.92);
    for (const x of [-0.3, 0, 0.3]) h.line(dark, 0.13, [x, -0.84], [x * 0.8, -0.5]);
    for (const s of [-1, 1]) h.arc(look.ink, 0.12, s * 0.42, -0.1, 0.17, 0.1 * Math.PI, 0.9 * Math.PI);
    h.disc(look.ink, 0, 0.2, 0.12, 0.09);
    h.curve(look.ink, 0.09, [[-0.26, 0.42], [-0.1, 0.46], [0, 0.32], [0.1, 0.46], [0.26, 0.42]]);
  });
}

/** Stands beside its print and is proud of it */
function deer(pen: Pen, snow: Snow) {
  const { look } = pen;
  const { tint } = snow;
  const hide = tint(22, 0.45);
  for (const x of [-0.2, 0.2]) pen.limb(deep(look, hide, 0.25), [[x + 0.05, -0.42], [x + 0.06, -0.2], [x + 0.05, -0.02]], [0.045, 0.026, 0.022]);
  pen.blob(hide, [[-0.34, -0.5], [-0.22, -0.62], [0.12, -0.6], [0.28, -0.64], [0.3, -0.46], [0.18, -0.36], [-0.22, -0.36], [-0.34, -0.42]]);
  pen.ball(look.pale, -0.34, -0.5, 0.045, 0.06);
  for (const x of [-0.26, 0.16]) {
    pen.limb(hide, [[x, -0.44], [x, -0.2], [x + 0.01, -0.03]], [0.055, 0.03, 0.024]);
    pen.disc(look.ink, x + 0.015, -0.015, 0.034, 0.02);
  }
  const horn = tint(38, 0.72);
  for (const [s, dim] of [[1, 0.2], [-1, 0]]) {
    const bone = deep(look, horn, dim);
    pen.limb(bone, [[0.36, -0.92], [0.36 + s * 0.14, -1.02], [0.36 + s * 0.17, -1.2]], [0.022, 0.02, 0.012]);
    pen.limb(bone, [[0.36 + s * 0.13, -1.01], [0.36 + s * 0.27, -1.1]], [0.016, 0.01]);
    pen.limb(bone, [[0.36 + s * 0.08, -0.98], [0.36 + s * 0.06, -1.13]], [0.016, 0.01]);
  }
  pen.limb(hide, [[0.22, -0.54], [0.32, -0.7], [0.36, -0.84]], [0.1, 0.07, 0.055]);
  pen.blob(hide, [[0.29, -0.93], [0.4, -0.94], [0.5, -0.87], [0.6, -0.82], [0.58, -0.75], [0.44, -0.75], [0.31, -0.8]]);
  pen.blob(hide, [[0.31, -0.91], [0.19, -0.95], [0.27, -0.86]]);
  pen.disc(look.ink, 0.595, -0.8, 0.032);
  pen.arc(look.ink, 0.014, 0.43, -0.87, 0.024, 0.1 * Math.PI, 0.95 * Math.PI);
  pen.limb(tint(5, 0.5), [[0.21, -0.68], [0.3, -0.62], [0.4, -0.64]], [0.035, 0.04, 0.035]);
  pen.limb(tint(5, 0.5), [[0.27, -0.6], [0.24, -0.42]], [0.032, 0.036]);
  for (const [x, y] of [[-0.18, -0.62], [-0.02, -0.62], [0.1, -0.62]]) pen.disc(snow.rim, x, y, 0.05, 0.026);
}

/** Lies in its own print; the twigs have done their part */
function snowman(pen: Pen, snow: Snow) {
  const { look } = pen;
  const { tint } = snow;
  for (const s of [-1, 1]) {
    pen.line(tint(25, 0.3), 0.03, [s * 0.12, -0.6], [s * 0.42, -0.74]);
    pen.line(tint(25, 0.3), 0.022, [s * 0.32, -0.7], [s * 0.38, -0.82]);
  }
  const body = light(look, snow.rim, 0.5);
  pen.ball(body, 0, -0.22, 0.21);
  pen.ball(body, 0, -0.55, 0.16);
  pen.ball(body, 0, -0.81, 0.12);
  for (const y of [-0.62, -0.54, -0.46, -0.24]) pen.disc(look.ink, 0, y, 0.018);
  for (const s of [-1, 1]) pen.disc(look.ink, s * 0.042, -0.835, 0.014);
  pen.poly(tint(28, 0.6), [[-0.014, -0.82], [0.1, -0.79], [-0.006, -0.785]]);
  pen.limb(tint(5, 0.5), [[-0.1, -0.7], [0, -0.67], [0.1, -0.7]], [0.032, 0.036, 0.032]);
  pen.limb(tint(5, 0.5), [[0.06, -0.68], [0.12, -0.5]], [0.032, 0.036]);
  pen.at(0, -0.81, 0.12, bobble(tint(215, 0.42), tint(45, 0.75)));
}

function hatAlone(pen: Pen, snow: Snow, hue: number) {
  pen.at(0, 0.04, 0.13, bobble(snow.tint(hue, 0.5), snow.tint(hue + 140, 0.72)), 0.35);
}

/** A round snowsuit on its back. Up is not possible. */
function stuck(pen: Pen, snow: Snow, wear: Wear) {
  const { look } = pen;
  const suit = snow.tint(4, 0.52);
  const seam = snow.tint(45, 0.78);
  const sole = distinct(suit, [look.ink, look.pale], 90);
  for (const s of [-1, 1]) {
    pen.limb(suit, [[s * 0.2, -0.58], [s * 0.4, -0.66], [s * 0.45, -0.82]], [0.105, 0.1, 0.085]);
    pen.ball(snow.tint(215, 0.42), s * 0.46, -0.9, 0.08, 0.085);
    pen.limb(suit, [[s * 0.13, -0.28], [s * 0.2, -0.1], [s * 0.19, 0.0]], [0.13, 0.125, 0.11]);
    pen.ball(sole, s * 0.19, 0.045, 0.095, 0.12, s * 0.16);
    for (const y of [-0.02, 0.04, 0.1]) pen.line(light(look, sole, 0.4), 0.018, [s * 0.19 - 0.05, y], [s * 0.19 + 0.05, y]);
  }
  pen.ball(suit, 0, -0.45, 0.3, 0.31);
  for (const y of [-0.6, -0.46, -0.32]) pen.curve(seam, 0.022, [[-0.26, y + 0.01], [0, y + 0.05], [0.26, y + 0.01]]);
  pen.line(look.ink, 0.018, [0, -0.7], [0, -0.17]);
  for (let i = 0; i < 9; i++) pen.ball(look.pale, ...polar(0.155, i * 0.42 - 0.12, 0, -0.84), 0.05, 0.05, 0, 0.01);
  pen.at(0, -0.86, 0.14, (h) => drawHead(h, { ...wear, style: 0, beard: 0 }, 0, false, 'sour'));
}

/** Pulls at something on the right with both hands */
const PULLS: Pose = { hip: [-0.12, -0.42], neck: [-0.24, -0.71], hands: [[0.03, -0.58], [0.06, -0.55]], feet: [[-0.02, 0], [0.12, -0.01]], face: 0.8, arms: [-1, -1], legs: [-1, -1] };
const LOOKS_DOWN: Pose = posed({ hands: [[-0.13, -0.47], [0.13, -0.47]], back: true, nod: 0.05 });
const PROUD: Pose = posed({ hands: [[-0.1, -0.52], [0.25, -0.98]], arms: [1, 1] });

interface Story {
  pen: Pen;
  snow: Snow;
  rand: Rand;
  /** How the print lies */
  turn: number;
  /** Whether the group is mirrored: -1 or 1 */
  way: number;
}
/** A print that lies around the origin: 1 is a grown-up */
const lay = (s: Story, x: number, y: number, size: number, turn: number, draw: (pen: Pen, snow: Snow, turn: number) => void, inside?: (pen: Pen) => void) =>
  s.pen.at(x, y, size, (p) => {
    p.at(0, 0.5, 1, (q) => draw(q, s.snow, turn));
    inside?.(p);
  }, turn);

const LARGE: readonly ((s: Story) => void)[] = [
  (s) => { // Father and daughter look at what they have done
    const { pen, snow, rand, way } = s;
    const [dad, girl] = [warmWear(snow, rand), warmWear(snow, rand)];
    lay(s, -way * 0.38, -0.34, 1.06, -way * 0.22, personAngel);
    lay(s, way * 0.52, -0.26, 0.66, way * 0.3, (p, w, t) => personAngel(p, w, t, 1, 0.75, 0.62));
    stander(pen, snow, way * 0.18, 0.92, 0.94, { ...dad, beard: 0, wide: 1.25, child: false }, posed({ back: true, hands: [[-0.15, -0.46], [0.15, -0.46]] }));
    stander(pen, snow, way * 0.47, 0.94, 0.62, young(snow.look, girl, { style: 3 }), posed({ back: true, hands: [[-0.17, -0.62], [0.27, -0.9]], arms: [1, 1] }));
  },
  (s) => { // One maker cannot get up
    const { pen, snow, rand, way } = s;
    const wear = warmWear(snow, rand);
    const [friend, other] = [warmWear(snow, rand), warmWear(snow, rand)];
    pen.at(way * 0.3, -0.02, 1.12, (p) => {
      p.at(0, 0.42, 1, (q) => {
        press(q, snow, way * 0.12, (c) => {
          angelTrace(1.25, 0.8, 0.6)(c);
          round(c, 0, -0.45, 0.36, 0.38);
        });
        stuck(q, snow, wear);
      });
    }, way * 0.12);
    pen.curve(snow.tint(45, 0.72), 0.05, [[-way * 0.56, -0.06], [-way * 0.38, -0.24], [-way * 0.2, -0.52]]);
    stander(pen, snow, -way * 0.62, 0.42, 0.86, { ...friend, beard: 0 }, PULLS, { mood: 'open' }, way < 0);
    stander(pen, snow, way * 0.86, 0.96, 0.7, young(snow.look, other), posed({ hands: [[-0.1, -0.62], [0.1, -0.62]] }), { mood: 'laugh' });
  },
  (s) => { // Three in a row, hand in hand, and one has gone home without its hat
    const { pen, snow, rand, way } = s;
    for (const [i, x] of [-0.68, 0.02, 0.7].entries()) {
      const wear = warmWear(snow, rand);
      const tilt = (i - 1) * 0.1;
      const gone = i === (way > 0 ? 2 : 0);
      lay(s, x, i === 1 ? -0.1 : 0.02, 0.9, tilt, (p, w, t) => personAngel(p, w, t, 1.02, 0.5, 0.42), (p) => {
        if (gone) p.at(0, -0.44, 1, (q) => hatAlone(q, snow, 5));
        else p.at(0, 0.5, 0.94, (q) => drawPerson(q, { ...wear, beard: 0, cut: 'trousers' }, { ...SWEEP, hands: [[-0.36, -0.74], [0.36, -0.74]] }, warm(wear, { mood: i === 1 ? 'laugh' : 'closed' })));
      });
    }
  },
  (s) => { // The deer had room for its antlers
    const { pen, snow, way } = s;
    lay(s, -way * 0.42, -0.05, 1.18, -way * 0.35, deerAngel);
    shadowOf(pen, snow, way * 0.5, 0.72, 0.36);
    pen.at(way * 0.5, 0.72, 1.06, (p) => deer(p, snow), 0, way > 0);
  },
];

const MIDDLE: readonly ((s: Story) => void)[] = [
  (s) => { // Still at work
    const wear = warmWear(s.snow, s.rand);
    lay(s, 0, 0, 0.96, s.turn, personAngel, (p) => p.at(0, 0.5, 0.95, (q) => drawPerson(q, { ...wear, beard: 0, cut: 'trousers' }, SWEEP, warm(wear, { mood: 'laugh' }))));
  },
  (s) => { // Four wings
    const { pen, snow, way, rand } = s;
    lay(s, -way * 0.18, -0.12, 0.86, -way * 0.5, dogAngel);
    shadowOf(pen, snow, way * 0.32, 0.52, 0.24);
    const [hue] = rolls(rand, 1);
    pen.at(way * 0.32, 0.52, 0.86, (p) => dog(p, snow, snow.tint(32, 0.62), snow.tint(hue * 360, 0.46)), 0, way < 0);
  },
  (s) => lay(s, 0, 0, 1, s.turn, personAngel, (p) => p.at(0.02, -0.4, 1.15, (q) => hatAlone(q, s.snow, 215))),
  (s) => { // Look what I did
    const { pen, snow, rand, way } = s;
    const wear = warmWear(snow, rand);
    lay(s, -way * 0.2, -0.12, 0.84, -way * 0.4, personAngel);
    stander(pen, snow, way * 0.4, 0.58, 0.82, { ...wear, beard: 0 }, PROUD, { mood: 'laugh' });
  },
  (s) => lay(s, 0, 0.02, 1.02, s.turn, snowmanAngel, (p) => p.at(0, 0.5, 1, (q) => snowman(q, s.snow))),
  (s) => { // With skis
    const { pen, snow, rand, way } = s;
    const wear = warmWear(snow, rand);
    lay(s, -way * 0.16, -0.1, 0.92, way * 0.5, skierAngel);
    stander(pen, snow, way * 0.46, 0.52, 0.8, wear, posed({ hands: [[-0.19, -0.56], [0.19, -0.56]] }), {
      held: [-1, 1].map((k) => (h: Pen) => h.line(pen.look.ink, 0.02, [0, -0.06], [k * 0.05, 0.54])) as [(p: Pen) => void, (p: Pen) => void],
    });
  },
  (s) => { // The cat has seen enough
    const { pen, snow, way } = s;
    lay(s, -way * 0.16, -0.06, 0.8, -way * 0.6, catAngel);
    shadowOf(pen, snow, way * 0.34, 0.42, 0.18);
    pen.at(way * 0.34, 0.42, 0.78, (p) => cat(p, snow), 0, way < 0);
  },
  (s) => { // Two who study a print from behind
    const { pen, snow, rand, way } = s;
    const wear = warmWear(snow, rand);
    lay(s, -way * 0.12, -0.16, 0.9, way * 0.25, personAngel);
    stander(pen, snow, way * 0.38, 0.6, 0.8, wear, LOOKS_DOWN);
  },
];

const LITTLE: readonly ((s: Story) => void)[] = [
  (s) => {
    lay(s, -s.way * 0.05, -0.04, 0.42, s.turn, sparrowAngel);
    shadowOf(s.pen, s.snow, s.way * 0.22, 0.24, 0.07);
    s.pen.at(s.way * 0.22, 0.24, 0.27, (p) => sparrow(p, s.snow), 0, s.way > 0);
  },
  (s) => {
    lay(s, -s.way * 0.05, -0.03, 0.5, -s.way * 0.4, hedgehogAngel);
    shadowOf(s.pen, s.snow, s.way * 0.23, 0.24, 0.1);
    s.pen.at(s.way * 0.23, 0.24, 0.32, (p) => hedgehog(p, s.snow), 0, s.way > 0);
  },
  (s) => {
    lay(s, -s.way * 0.07, -0.02, 0.56, s.way * 0.35, rabbitAngel);
    shadowOf(s.pen, s.snow, s.way * 0.24, 0.26, 0.09);
    s.pen.at(s.way * 0.24, 0.26, 0.42, (p) => rabbit(p, s.snow), 0, s.way > 0);
  },
  (s) => {
    lay(s, -s.way * 0.05, -0.04, 0.56, -s.way * 0.3, duckAngel);
    shadowOf(s.pen, s.snow, s.way * 0.23, 0.27, 0.08);
    s.pen.at(s.way * 0.23, 0.27, 0.36, (p) => duck(p, s.snow), 0, s.way > 0);
  },
  (s) => { // The youngest
    const wear = warmWear(s.snow, s.rand);
    lay(s, 0, 0, 0.56, s.turn, (p, w, t) => personAngel(p, w, t, 1, 0.7, 0.66), (p) => p.at(0, 0.46, 0.92, (q) => drawPerson(q, young(s.snow.look, wear, { cut: 'trousers', wide: 1.4 }), SWEEP, warm(wear, { mood: 'open' }))));
  },
];

/** A small fir tree under snow */
function fir(pen: Pen, snow: Snow) {
  const leaf = snow.tint(140, 0.36);
  shadowOf(pen, snow, 0, 0, 0.3);
  pen.flat(snow.tint(25, 0.3), -0.05, -0.12, 0.1, 0.14);
  for (const [y, w, h] of [[-0.1, 0.34, 0.36], [-0.34, 0.27, 0.32], [-0.56, 0.19, 0.3]]) {
    pen.poly(leaf, [[-w, y], [-w * 0.5, y + 0.05], [0, y], [w * 0.5, y + 0.05], [w, y], [0, y - h]]);
    pen.blob(snow.rim, [[0, y - h + 0.01], [w * 0.55, y - h * 0.4], [w * 0.2, y - h * 0.42], [0, y - h * 0.24], [-w * 0.25, y - h * 0.42], [-w * 0.55, y - h * 0.38]], 0.008);
  }
}

// scheme-mode: semantic — the snow is a tint of the palette, the clothes are its foreground colours
export const snowAngelField: PatternGenerator = {
  name: 'snow-angel-field',
  displayName: 'Snow Angel Field',
  description:
    'A fresh field of snow full of pressed snow angels in every size: a father and his daughter, a dog with four wings, a sparrow, a hedgehog, a deer with antlers, an angel with a hat left in it and one maker who cannot get up again.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const angelSize = getParam(options, paramDefs, 'angelSize');
    const tracks = getParam(options, paramDefs, 'tracks');
    const depth = getParam(options, paramDefs, 'snow');

    const look = lookOf(bg, fgColors);
    const { pale, ink, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.25 * angelSize, 84);
    const tint = (hue: number, level: number) => near(look, hue, level);
    const [deckA, deckB, deckC, wave] = rolls(forkRand(rand), 4);
    const layoutRand = forkRand(rand);
    const driftAt = forkPlaces(rand);
    const flakeAt = forkPlaces(rand);

    const cold = tint(212, night ? 0.44 : 0.5);
    const white = lerpColor(pale, '#ffffff', 0.8);
    const field = night ? lerpColor(ink, cold, single ? 0.55 : 0.82) : lerpColor(white, cold, 0.1);
    const snow: Snow = {
      look,
      tint,
      field,
      hollow: night ? lerpColor(field, ink, 0.16) : lerpColor(field, cold, 0.1),
      floor: night ? lerpColor(field, ink, 0.42) : lerpColor(field, cold, 0.46),
      wall: night ? lerpColor(field, ink, 0.68) : lerpColor(field, cold, 0.88),
      rim: night ? lerpColor(field, white, 0.62) : white,
      shade: night ? lerpColor(field, ink, 0.3) : lerpColor(field, cold, 0.22),
      depth,
    };

    const frame = enterVisibleFrame(ctx, options);
    ctx.fillStyle = field;
    ctx.fillRect(-1, -1, frame.width + 2, frame.height + 2);
    ctx.translate(frame.width / 2, frame.height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [frame.width / 2 / unit, frame.height / 2 / unit];

    // Drifts: long soft waves with a shaded side
    for (let row = Math.floor(-halfY / 0.9) - 1; row <= halfY / 0.9 + 1; row++) {
      for (let col = Math.floor(-halfX / 2.6) - 1; col <= halfX / 2.6 + 1; col++) {
        const [dx, dy, w, h] = rolls(driftAt(col, row), 4);
        const [x, y] = [(col + dx * 0.8 + (row % 2) * 0.4) * 2.6, (row + dy * 0.6) * 0.9];
        const [rx, ry] = [0.75 + w * 0.7, (0.1 + h * 0.12) * (0.5 + depth)];
        pen.form(snow.hollow, (c) => {
          c.moveTo(x - rx, y);
          c.bezierCurveTo(x - rx * 0.4, y - ry * 2.2, x + rx * 0.3, y - ry * 1.4, x + rx, y);
          c.bezierCurveTo(x + rx * 0.3, y - ry * 0.4, x - rx * 0.3, y - ry * 0.5, x - rx, y);
        }, 0);
      }
    }

    const items = tossLayout(layoutRand, {
      width: frame.width,
      height: frame.height,
      granularity: Math.min(frame.width, frame.height) / unit,
      tiers: [{ radius: 1.02, jitter: 0.02, fill: 0.62 }, { radius: 0.64, jitter: 0.04 }, { radius: 0.32, jitter: 0.08 }, { radius: 0.11, jitter: 0.3, fill: 0.5 }],
      gap: 0.03,
    }).map((item) => ({ ...item, x: (item.x - frame.width / 2) / unit, y: (item.y - frame.height / 2) / unit, r: item.r / unit }));
    const near2 = (a: { x: number; y: number }) => Math.hypot(a.x, a.y);
    const ranked = [0, 1, 2].map((tier) => items.filter((item) => item.tier === tier).sort((a, b) => near2(a) - near2(b)));

    // ── Tracks: each group has come from somewhere and walks around the others
    const groups = items.filter((item) => item.tier < 3);
    const boots = (p: Pen, side: number) => {
      p.disc(snow.wall, 0.0, side * 0.045, 0.036, 0.024);
      p.disc(snow.wall, -0.045, side * 0.045, 0.019, 0.02);
    };
    const paws = (p: Pen, side: number) => {
      p.disc(snow.wall, 0, side * 0.035, 0.022, 0.02);
      for (const a of [-0.7, 0, 0.7]) p.disc(snow.wall, 0.034 * Math.cos(a), side * 0.035 + 0.03 * Math.sin(a), 0.009);
    };
    const claws = (p: Pen, side: number) => {
      for (const a of [-0.6, 0, 0.6]) p.line(snow.wall, 0.013, [-0.02, side * 0.02], [-0.02 + 0.045 * Math.cos(a), side * 0.02 + 0.045 * Math.sin(a)]);
    };
    for (const item of groups) {
      const own = forkRand(item.rand);
      const [start, bend, wide] = rolls(own, 3);
      const kind = item.tier === 0 ? boots : item.tier === 1 ? (bend < 0.7 ? boots : paws) : bend < 0.5 ? claws : paws;
      const stride = kind === boots ? 0.115 : kind === paws ? 0.08 : 0.065;
      let heading = start * TAU;
      let [x, y] = polar(item.r * 0.8, heading, item.x, item.y);
      const steps = Math.round((tracks * (item.tier === 2 ? 1 : 3)) / stride);
      for (let i = 0; i < steps; i++) {
        heading += Math.sin(i * 0.11 + wide * 9) * 0.07;
        for (const other of groups) {
          const [dx, dy] = [x - other.x, y - other.y];
          const far = Math.hypot(dx, dy) - other.r;
          if (far > 0.34 || (other === item && i < 6)) continue;
          const away = Math.atan2(dy, dx) - heading;
          heading += Math.sin(away) * 0.5 * Math.min(1, (0.34 - far) * 3);
        }
        x += Math.cos(heading) * stride;
        y += Math.sin(heading) * stride;
        if (Math.abs(x) > halfX + 0.2 || Math.abs(y) > halfY + 0.2) continue;
        if (groups.some((other) => Math.hypot(x - other.x, y - other.y) < other.r * 0.86)) continue;
        pen.at(x, y, 1, (p) => kind(p, i % 2 ? 1 : -1), heading);
      }
    }

    // ── Crystals still come down
    const step = 0.42;
    for (let row = Math.floor(-halfY / step); row <= halfY / step; row++) for (let col = Math.floor(-halfX / step); col <= halfX / step; col++) {
      const [show, dx, dy, size, turn] = rolls(flakeAt(col, row), 5);
      if (show > depth * 0.42) continue;
      const r = 0.022 + size * 0.028;
      if (r * unit < 1.8) continue;
      const [x, y] = [(col + dx) * step, (row + dy) * step];
      const color = night ? withAlpha(white, 0.85) : withAlpha(snow.wall, 0.75);
      pen.stroke(color, 0.008, (c) => {
        for (let k = 0; k < 3; k++) {
          const a = turn + wave + (k * Math.PI) / 3;
          c.moveTo(...polar(r, a, x, y));
          c.lineTo(...polar(-r, a, x, y));
        }
      });
    }

    // ── The angels, from the back to the front
    const decks = [LARGE, MIDDLE, LITTLE];
    const cuts = [deckA, deckB, deckC];
    for (const item of [...items].sort((a, b) => a.y - b.y)) {
      const { x, y, r, tier } = item;
      if (Math.abs(x) > halfX + r * 1.3 || Math.abs(y) > halfY + r * 1.3) continue;
      const own = forkRand(item.rand);
      const [flip, kind, spin] = rolls(own, 3);
      pen.at(x, y, 1, (p) => {
        if (tier === 3) {
          const color = tint(spin * 360, 0.5);
          if (kind < 0.36) p.at(0, r, r * 3.6, (q) => fir(q, snow));
          else if (kind < 0.46) { // Ammunition
            shadowOf(p, snow, 0, 0.06, 0.12);
            for (const [bx, by] of [[-0.09, 0.02], [0, 0.035], [0.09, 0.02], [-0.045, -0.045], [0.045, -0.045], [0, -0.11]]) p.ball(snow.rim, bx, by, 0.05, 0.05, 0, 0.012);
          } else if (kind < 0.58) p.at(0, 0, 1.1, (q) => { // Lost mitten
            q.ball(color, 0, 0, 0.055, 0.065);
            q.ball(color, 0.055, 0.01, 0.024, 0.036, 0.6);
            q.box(light(look, color, 0.6), -0.045, 0.045, 0.09, 0.035, 0.012);
          }, spin * 6);
          else if (kind < 0.7) p.at(0, 0, 1.2, (q) => { // Sledge
            shadowOf(q, snow, 0, 0.07, 0.13);
            for (const sy of [0.045, -0.055]) q.curve(look.ink, 0.016, [[-0.17, sy], [0.13, sy], [0.19, sy - 0.03], [0.17, sy - 0.06]]);
            for (const sy of [-0.06, -0.02, 0.02]) q.box(color, -0.15, sy - 0.015, 0.28, 0.032, 0.01);
            q.curve(tint(spin * 360 + 150, 0.5), 0.012, [[0.17, -0.05], [0.26, 0.02], [0.2, 0.09], [0.28, 0.12]]);
          }, (spin - 0.5) * 0.7, flip < 0.5);
          return;
        }
        const rank = ranked[tier].indexOf(item);
        const deck = decks[tier];
        // Neighbours in rank lie close together, so the same story returns only far away
        const story = deck[(rank * (tier === 1 ? 3 : 1) + Math.floor(cuts[tier] * deck.length)) % deck.length];
        story({ pen: p, snow, rand: forkRand(own), turn: (spin - 0.5) * (tier === 2 ? 2.6 : 2.2), way: flip < 0.5 ? -1 : 1 });
      });
    }
    ctx.restore();
  },
};
