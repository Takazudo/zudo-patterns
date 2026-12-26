import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hutSize', label: 'Hut Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stripes', label: 'Stripes (broad to fine)', min: 0, max: 1, step: 0.05, defaultValue: 0.35 },
  { type: 'slider', key: 'holidays', label: 'Holidays', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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

/** On the ground with the legs straight out to the right */
const LEGS_OUT: Pose = { hip: [-0.02, -0.075], neck: [-0.07, -0.39], hands: [[0.08, -0.16], [0.14, -0.2]], feet: [[0.38, 0.0], [0.42, 0.02]], face: 0.75, arms: [-1, -1], legs: [-1, -1], seated: true };

/** On the knees, turned to the right */
const KNEELS: Pose = { hip: [-0.08, -0.14], neck: [-0.02, -0.46], hands: [[0.12, -0.2], [0.15, -0.18]], feet: [[-0.16, 0.0], [-0.14, 0.01]], knees: [[0.14, -0.045], [0.15, -0.035]], face: 0.75, arms: [-1, -1], seated: true };

/** On a chair, turned to the right */
const CHAIR: Pose = { hip: [-0.06, -0.27], neck: [-0.11, -0.59], hands: [[0.06, -0.38], [0.12, -0.36]], feet: [[0.16, 0], [0.2, 0.01]], face: 0.7, arms: [-1, -1], legs: [-1, -1], seated: true };

/** Walks to the right */
const WALK: Pose = { hip: [0, -0.47], neck: [0.02, -0.79], hands: [[-0.17, -0.5], [0.17, -0.52]], feet: [[-0.16, -0.02], [0.13, 0]], face: 0.8, arms: [-1, -1], legs: [-1, -1] };

/** Runs to the right */
const RUN: Pose = { hip: [-0.02, -0.46], neck: [0.09, -0.76], hands: [[-0.17, -0.52], [0.31, -0.6]], feet: [[-0.3, -0.16], [0.2, -0.02]], face: 0.8, arms: [-1, 1], legs: [-1, -1] };

/** Side view, sits, looks right, one unit is the height of a grown-up person */
function sittingDog(pen: Pen, fur: string, patch: string, collar: string, mood: 'calm' | 'happy' = 'happy') {
  const { look } = pen;
  pen.limb(fur, [[-0.16, -0.04], [-0.28, -0.08], [-0.3, -0.2]], [0.026, 0.024, 0.014]);
  pen.blob(fur, [[-0.18, 0], [-0.2, -0.14], [-0.08, -0.32], [0.06, -0.34], [0.12, -0.16], [0.09, 0]]);
  pen.ball(fur, -0.09, -0.07, 0.1, 0.075);
  for (const x of [0.02, 0.08]) pen.limb(fur, [[x, -0.2], [x + 0.02, -0.02]], [0.034, 0.03]);
  pen.limb(collar, [[-0.06, -0.33], [0.09, -0.31]], [0.026, 0.026]);
  pen.at(0.03, -0.44, 1, (p) => {
    p.blob(fur, [[-0.11, -0.11], [0.03, -0.14], [0.1, -0.05], [0.21, 0], [0.2, 0.07], [0.05, 0.1], [-0.09, 0.09]]);
    if (mood === 'happy') p.blob(near(look, 355, 0.6), [[0.09, 0.07], [0.15, 0.07], [0.15, 0.14], [0.11, 0.14]], 0.008);
    p.blob(patch, [[-0.07, -0.12], [0.0, -0.09], [-0.01, 0.09], [-0.09, 0.12], [-0.13, 0.0]]);
    p.disc(look.ink, 0.205, 0.015, 0.026, 0.022);
    p.disc(look.ink, 0.065, -0.035, 0.016, 0.02);
    p.arc(look.ink, 0.012, 0.13, 0.035, 0.045, 0.2, 2.2);
  });
}

/** Makes somebody a child: a large head and no grey hair */
const young = (look: Look, wear: Wear, change: Partial<Wear> = {}): Wear => {
  const hairs = look.hairs.slice(0, -1);
  return { ...wear, hair: distinct(wear.skin, [hairs[(wear.style * 3) % hairs.length], ...hairs], 55), child: true, beard: 0, specs: false, ...change };
};

/** Straw hat with a ribbon, on a head of radius one */
const strawHat = (color: string, band: string) => (h: Pen) => {
  h.ball(color, 0, -0.55, 1.6, 0.36);
  h.form(color, (c) => c.ellipse(0, -0.62, 0.86, 0.74, 0, Math.PI, TAU));
  h.line(band, 0.2, [-0.84, -0.7], [0.84, -0.7]);
};

/** Stands or walks to the right */
function gull(pen: Pen, wings = false) {
  const { look } = pen;
  const beak = near(look, 38, 0.66);
  const grey = lerpColor(look.pale, look.ink, 0.35);
  if (wings) for (const s of [1, -1]) pen.blob(s > 0 ? deep(look, grey, 0.15) : grey, [[-0.12, -0.38], [s * 0.24 - 0.1, -0.86], [s * 0.7 - 0.1, -1.0], [s * 0.46 - 0.06, -0.72], [0.16, -0.36]]);
  else for (const x of [-0.04, 0.08]) pen.line(beak, 0.035, [x, -0.18], [x, -0.01], [x + 0.08, -0.01]);
  pen.blob(look.pale, [[-0.5, -0.3], [-0.2, -0.44], [0.08, -0.46], [0.16, -0.66], [0.3, -0.7], [0.4, -0.58], [0.3, -0.3], [0.05, -0.16], [-0.2, -0.18]]);
  if (!wings) pen.blob(grey, [[-0.54, -0.31], [-0.2, -0.4], [0.06, -0.36], [0.0, -0.24], [-0.2, -0.24]]);
  pen.poly(beak, [[0.37, -0.62], [0.58, -0.54], [0.37, -0.52]]);
  pen.disc(look.ink, 0.3, -0.6, 0.026);
}

/** A crab, from the front */
function crab(pen: Pen, shell: string, claws: readonly [Dot, Dot] = [[-0.5, -0.5], [0.5, -0.5]]) {
  const { look } = pen;
  for (const s of [-1, 1]) for (const [x, y] of [[0.52, -0.02], [0.44, 0.0], [0.34, 0.01]]) pen.line(deep(look, shell, 0.25), 0.045, [s * 0.22, -0.18], [s * (x + 0.02), -0.2], [s * x, y]);
  for (const [i, s] of [-1, 1].entries()) {
    const [cx, cy] = claws[i];
    pen.limb(shell, [[s * 0.24, -0.24], [s * 0.42, -0.26], [cx, cy + 0.08]], [0.045, 0.045, 0.04]);
    pen.form(shell, (c) => {
      c.moveTo(cx, cy - 0.02);
      c.arc(cx, cy - 0.02, 0.14, -Math.PI / 2 + 0.45, Math.PI * 1.5 - 0.35);
      c.closePath();
    });
  }
  pen.blob(shell, [[-0.32, -0.2], [-0.24, -0.36], [0, -0.41], [0.24, -0.36], [0.32, -0.2], [0.18, -0.07], [-0.18, -0.07]]);
  for (const s of [-1, 1]) {
    pen.line(shell, 0.035, [s * 0.09, -0.36], [s * 0.1, -0.48]);
    pen.disc(look.pale, s * 0.1, -0.5, 0.055);
    pen.disc(look.ink, s * 0.1 + 0.01, -0.5, 0.028);
  }
  pen.arc(look.ink, 0.022, 0, -0.24, 0.09, 0.15 * Math.PI, 0.85 * Math.PI);
}

type Tint = (hue: number, level: number) => string;

const DECK = 0.13;
const WALL = 1.4;
const GABLE = 0.72;

/** Rhythms of stripes on a front that is `w` wide; `s` is the width of the broadest stripe */
const RHYTHMS: readonly ((p: Pen, a: string, b: string, w: number, s: number) => void)[] = [
  (p, _a, b, w, s) => { for (let x = -Math.ceil(w / s) * s; x < w; x += s * 2) p.flat(b, x - s / 2, -2.4, s, 2.4); },
  (p, _a, b, w, s) => { for (let x = -Math.ceil(w / s) * s; x < w; x += s * 1.9) { p.flat(b, x, -2.4, s, 2.4); p.flat(b, x + s * 1.3, -2.4, s * 0.28, 2.4); } },
  (p, _a, b, w, s) => { for (let y = -2.4; y < 0; y += s * 2) p.flat(b, -w, y, w * 2, s); },
  (p, _a, b, w, s) => { for (let x = -4; x < 3; x += s * 2.4) p.facet(b, [x - w, 0], [x + s * 1.2 - w, 0], [x + s * 1.2 + 2.4 - w, -2.4], [x + 2.4 - w, -2.4]); },
  (p, _a, b, w, s) => { for (let y = -2.9; y < 1; y += s * 2.2) p.facet(b, [-w, y + w * 0.7], [0, y], [w, y + w * 0.7], [w, y + w * 0.7 + s * 1.1], [0, y + s * 1.1], [-w, y + w * 0.7 + s * 1.1]); },
  (p, _a, b, w, s) => { for (let x = -Math.ceil(w / s) * s; x < w; x += s * 1.6) for (const d of [0, 0.42]) p.flat(b, x + d * s, -2.4, s * 0.22, 2.4); },
  (p, _a, b, _w, s) => { // Rays from the door
    const n = Math.round(7 / s / 2) * 2;
    for (let i = 0; i < n; i += 2) p.facet(b, [0, -0.7], polar(3, (i / n) * TAU, 0, -0.7), polar(3, ((i + 1) / n) * TAU, 0, -0.7));
  },
  (p, a, b, w, s) => { for (let x = -Math.ceil(w / s) * s, i = 0; x < w; x += s, i++) p.flat([b, a, light(p.look, b, 0.5)][i % 3], x, -2.4, s + 0.01, 2.4); },
  (p, _a, b, w, s) => { for (let y = -2.4, i = 0; y < 0; y += s, i++) p.flat(b, -w, y, w * 2, s * (0.24 + (i % 3) * 0.28)); },
  (p, a, b, w, s) => { p.flat(b, 0, -2.4, w, 2.4); for (let x = s / 2; x < w; x += s * 1.4) { p.flat(b, -x, -2.4, s * 0.4, 2.4); p.flat(a, x, -2.4, s * 0.4, 2.4); } },
  (p, _a, b, w, s) => { for (let y = -3.4; y < 1; y += s * 2.6) p.facet(b, [-w, y], [0, y + w * 0.8], [w, y], [w, y + s * 0.7], [0, y + w * 0.8 + s * 0.7], [-w, y + s * 0.7]); },
  (p, _a, b, w, s) => { for (let x = -Math.ceil(w / s) * s; x < w; x += s * 1.5) p.stroke(b, s * 0.6, (c) => { for (let y = 0; y > -2.4; y -= 0.08) c.lineTo(x + Math.sin(y * 9) * s * 0.35, y); }); },
];

interface Hut {
  pen: Pen;
  tint: Tint;
  rand: Rand;
  /** Width of the front, height of the door */
  w: number;
  door: number;
  /** Colour behind those inside, and of the hut */
  dark: string;
  a: string;
  b: string;
  /** Somebody in clothes that stand out from `behind` */
  guest: (behind: string, change?: Partial<Wear>) => Wear;
}
interface Holiday {
  /** Takes the sand on its right too */
  wide?: boolean;
  /** The door stands open, or stays shut */
  open: boolean;
  /** Behind the door posts; the floor is y = 0 */
  inside?: (h: Hut) => void;
  /** On the deck and on the sand in front; the sand is y = DECK */
  outside?: (h: Hut) => void;
}

const child = { cut: 'shorts' } as const;
const hatShape = (p: Pen, color: string, band: string, x: number, y: number, size: number, kind: number) => p.at(x, y, size, (h) => {
  if (kind % 3 === 0) strawHat(color, band)(h);
  else if (kind % 3 === 1) { h.box(color, -0.62, -1.5, 1.24, 1.0, 0.14); h.box(color, -1.15, -0.62, 2.3, 0.2, 0.1); h.flat(band, -0.62, -0.84, 1.24, 0.22); }
  else { h.form(color, (c) => { c.moveTo(-1.3, -0.4); c.quadraticCurveTo(-0.9, -1.5, 0, -1.5); c.quadraticCurveTo(0.9, -1.5, 1.3, -0.4); c.quadraticCurveTo(0, -0.7, -1.3, -0.4); }); h.disc(band, 0.5, -0.9, 0.26); h.disc(h.look.pale, 0.5, -0.9, 0.1); }
}, 0, false, 0.11);

const deckChair = (p: Pen, cloth: string, wood: string) => {
  p.limb(wood, [[-0.3, -0.62], [0.24, 0.0]], [0.018, 0.018]);
  p.limb(wood, [[0.32, -0.3], [-0.24, 0.0]], [0.018, 0.018]);
  p.form(cloth, (c) => { c.moveTo(-0.33, -0.63); c.quadraticCurveTo(-0.02, -0.08, 0.32, -0.33); c.lineTo(0.35, -0.29); c.quadraticCurveTo(-0.02, 0.0, -0.37, -0.59); c.closePath(); });
};
const book = (p: Pen, color: string, x: number, y: number, size = 1) => {
  p.poly(color, [[x - 0.1 * size, y - 0.07 * size], [x, y - 0.04 * size], [x + 0.1 * size, y - 0.07 * size], [x + 0.1 * size, y + 0.07 * size], [x, y + 0.1 * size], [x - 0.1 * size, y + 0.07 * size]]);
  p.line(p.look.pale, 0.014, [x, y - 0.03 * size], [x, y + 0.09 * size]);
};
const iceCream = (h: Pen) => {
  const { look } = h;
  h.poly(near(look, 35, 0.6), [[-0.034, -0.02], [0.034, -0.02], [0, 0.09]]);
  h.ball(near(look, 345, 0.7), 0, -0.05, 0.046);
};

const HOLIDAYS: readonly Holiday[] = [
  { // The aunt and her nine hats
    open: true,
    inside: ({ pen, tint, w }) => {
      for (const y of [-0.88, -0.52]) pen.flat(tint(30, 0.5), -w / 2, y, w, 0.03);
      for (let i = 0; i < 6; i++) hatShape(pen, tint([45, 4, 200, 130, 285, 345][i], 0.62), pen.look.pale, -0.3 + (i % 3) * 0.3, i < 3 ? -0.84 : -0.48, 0.105, i);
    },
    outside: ({ pen, tint, guest, a }) => {
      pen.at(0.02, 0.06, 0.98, (p) => drawPerson(p, guest(a, { cut: 'dress', style: 1, beard: 0, wide: 1.45, cloth: 2, child: false }), posed({ hands: [[-0.24, -0.62], [0.24, -0.62]], arms: [-1, 1] }), {
        mood: 'laugh',
        hat: (h) => { hatShape(h, tint(45, 0.74), tint(4, 0.5), 0, 0, 1, 0); hatShape(h, tint(200, 0.55), h.look.pale, 0.1, -0.72, 0.86, 1); },
        held: [(h) => hatShape(h, tint(345, 0.66), h.look.pale, 0, 0.04, 0.12, 2), null],
      }));
    },
  },
  { // The boat is wider than the door
    open: true,
    wide: true,
    outside: ({ pen, tint, guest, a }) => {
      const { look } = pen;
      const hull = distinct(a, [tint(4, 0.5), tint(200, 0.45), tint(45, 0.7)], 90);
      pen.disc(withAlpha(look.ink, 0.22), 0.45, 0.12, 0.85, 0.07);
      pen.line(tint(30, 0.5), 0.04, [0.1, -0.5], [0.1, -1.28]);
      pen.poly(look.pale, [[0.14, -1.24], [0.62, -0.66], [0.14, -0.62]]);
      pen.form(hull, (c) => {
        c.moveTo(-0.42, -0.62);
        c.quadraticCurveTo(0.1, -0.44, 1.12, -0.62);
        c.quadraticCurveTo(0.9, 0.02, 0.5, 0.06);
        c.lineTo(-0.2, 0.06);
        c.quadraticCurveTo(-0.4, -0.2, -0.42, -0.62);
      });
      pen.curve(look.pale, 0.05, [[-0.41, -0.48], [0.2, -0.36], [1.05, -0.48]]);
      for (const y of [-0.26, -0.12]) pen.curve(deep(look, hull, 0.35), 0.014, [[-0.34, y], [0.2, y + 0.05], [0.92 + y * 0.3, y]]);
      pen.at(1.3, 0.16, 0.92, (p) => drawPerson(p, guest(a, { cut: 'shorts', child: false, cloth: 1 }), posed({ hip: [0.06, -0.42], neck: [-0.1, -0.7], face: -0.8, hands: [[-0.36, -0.56], [-0.34, -0.5]], feet: [[0.0, 0], [0.26, 0]], arms: [1, 1], legs: [1, 1] }), { mood: 'open' }));
    },
  },
  { // Seven in one hut
    open: true,
    inside: ({ pen, guest, dark }) => {
      const spots: readonly (readonly [number, number, number, boolean])[] = [[-0.27, -0.28, 0.9, false], [0.27, -0.3, 0.9, false], [0.0, -0.22, 0.86, false], [-0.33, 0, 0.62, true], [0.33, 0, 0.66, true], [0.13, 0, 0.56, true], [-0.1, 0, 0.6, true]];
      for (const [i, [x, y, size, kid]] of spots.entries()) pen.at(x, y, size, (p) => {
        const wear = guest(dark);
        drawPerson(p, kid ? young(p.look, wear, child) : { ...wear, child: false }, posed({ hands: i === 2 ? [[-0.27, -0.98], [0.27, -0.98]] : [[-0.09, -0.46], [0.1, -0.46]], arms: i === 2 ? [-1, 1] : [1, -1] }), { mood: (['smile', 'laugh', 'open', 'laugh', 'smile', 'open', 'closed'] as const)[i] });
      });
    },
  },
  { // A crab has the best chair
    open: true,
    outside: ({ pen, tint }) => {
      const { look } = pen;
      pen.at(-0.02, 0.06, 1.15, (p) => {
        deckChair(p, tint(200, 0.5), tint(35, 0.7));
        p.at(-0.03, -0.18, 0.72, (q) => {
          crab(q, tint(4, 0.52), [[-0.5, -0.62], [0.52, -0.44]]);
          q.line(look.ink, 0.03, [-0.17, -0.51], [0.17, -0.51]);
          for (const s of [-1, 1]) q.ball(tint(215, 0.35), s * 0.1, -0.5, 0.075, 0.055, 0, 0.02);
        });
        p.at(0.36, -0.52, 1, (q) => { q.poly(light(look, tint(45, 0.8), 0.3), [[-0.05, -0.1], [0.05, -0.1], [0.036, 0.05], [-0.036, 0.05]]); q.line(tint(4, 0.5), 0.016, [0.0, -0.02], [0.05, -0.2]); q.ball(tint(130, 0.6), -0.05, -0.11, 0.035); });
      });
    },
  },
  { // One more chapter
    open: true,
    inside: ({ pen, tint, w }) => {
      for (const y of [-0.98, -0.66]) {
        pen.flat(tint(30, 0.5), -w / 2, y, w, 0.03);
        for (let i = 0; i < 9; i++) pen.flat(tint(i * 77, 0.42 + (i % 3) * 0.14), -w * 0.4 + i * 0.092, y - 0.16 - (i % 3) * 0.024, 0.07, 0.16 + (i % 3) * 0.024);
      }
    },
    outside: ({ pen, tint, guest, dark }) => {
      for (let i = 0; i < 4; i++) pen.box(tint(i * 100 + 5, 0.55), -0.4 + (i % 2) * 0.02, 0.0 - i * 0.055, 0.26, 0.055, 0.01);
      pen.at(0.08, 0.05, 1.02, (p) => {
        deckChair(p, tint(4, 0.5), tint(35, 0.7));
        drawPerson(p, guest(dark, { cut: 'dress', specs: true, beard: 0, child: false }), { ...CHAIR, hip: [0.02, -0.25], neck: [-0.13, -0.54], arms: [1, 1], hands: [[0.1, -0.5], [0.16, -0.48]], feet: [[0.38, -0.02], [0.44, 0.0]] }, { mood: 'open' });
        book(p, tint(200, 0.45), 0.17, -0.5);
      });
    },
  },
  { // Tea is ready, and the gulls know it
    open: true,
    outside: ({ pen, tint, guest, dark }) => {
      const { look } = pen;
      pen.at(-0.05, 0.0, 0.96, (p) => drawPerson(p, guest(dark, { cut: 'coat', beard: 1, style: 0, child: false, wide: 1.5, cloth: 0 }), posed({ hands: [[-0.12, -0.6], [0.24, -0.62]], arms: [1, 1] }), { mood: 'smile' }));
      pen.box(tint(30, 0.5), -0.46, -0.46, 0.92, 0.07, 0.01);
      for (let i = 0; i < 9; i++) pen.form(i % 2 ? look.pale : tint(4, 0.52), (c) => { c.moveTo(-0.46 + i * 0.102, -0.42); c.lineTo(-0.358 + i * 0.102, -0.42); c.lineTo(-0.358 + i * 0.102, -0.2); c.arc(-0.409 + i * 0.102, -0.2, 0.051, 0, Math.PI); c.closePath(); }, 0.008);
      pen.ball(tint(200, 0.5), -0.28, -0.55, 0.1, 0.09);
      pen.line(tint(200, 0.5), 0.035, [-0.2, -0.54], [-0.12, -0.62]);
      pen.disc(look.ink, -0.28, -0.65, 0.018);
      for (const x of [0.05, 0.16]) pen.poly(look.pale, [[x - 0.05, -0.46], [x + 0.05, -0.46], [x, -0.55]]);
      pen.at(0.4, -0.46, 0.36, (p) => gull(p), 0, true);
      pen.at(0.62, 0.12, 0.36, (p) => gull(p), 0, true);
    },
  },
  { // Asleep since Tuesday, and the gull waits for the hand to open
    open: true,
    outside: ({ pen, tint, guest, dark }) => {
      const { look } = pen;
      const wear = guest(dark, { child: false });
      const shorts = distinct(wear.top, [tint(200, 0.45), tint(45, 0.72)], 90);
      pen.limb(shorts, [[0.04, -0.62], [0.24, -0.62]], [0.09, 0.075]);
      for (const y of [0, 0.05]) {
        pen.limb(wear.skin, [[0.22, -0.6 - y], [0.38, -0.7 - y]], [0.04, 0.034]);
        pen.limb(wear.skin, [[0.38, -0.7 - y], [0.4, -0.83 - y]], [0.034, 0.026]);
      }
      const belly: Dot[] = [[-0.26, -0.5], [-0.2, -0.76], [-0.04, -0.88], [0.1, -0.78], [0.14, -0.5]];
      pen.blob(wear.top, belly);
      for (const x of [-0.16, -0.06, 0.04]) pen.curve(look.pale, 0.03, [[x - 0.01, -0.6], [x, -0.7], [x + 0.005, x === -0.16 ? -0.76 : -0.82]]);
      pen.ball(wear.skin, -0.3, -0.72, 0.105);
      pen.at(-0.3, -0.72, 1, (p) => hatShape(p, tint(45, 0.76), tint(4, 0.5), 0.0, 0.03, 0.115, 0), -0.5);
      pen.form(tint(4, 0.52), (c) => {
        c.moveTo(-0.5, -0.86);
        c.bezierCurveTo(-0.3, -0.6, 0.26, -0.56, 0.5, -0.86);
        c.bezierCurveTo(0.36, -0.3, -0.34, -0.26, -0.5, -0.86);
      });
      for (const k of [-0.24, -0.08, 0.08, 0.24]) pen.curve(look.pale, 0.035, [[k, -0.65 - Math.abs(k) * 0.1], [k * 0.98, -0.54], [k * 0.8, -0.44 - Math.abs(k) * 0.22]]);
      pen.limb(wear.skin, [[-0.16, -0.56], [-0.13, -0.34], [-0.14, -0.2]], [0.034, 0.03, 0.03]);
      pen.at(-0.14, -0.17, 1, iceCream, Math.PI * 0.62);
      pen.at(0.14, 0.0, 0.42, (p) => gull(p), 0, true);
    },
  },
  { // The board is longer than the hut is high
    open: false,
    outside: ({ pen, tint, guest, a }) => {
      const { look } = pen;
      const board = distinct(a, [tint(45, 0.76), look.pale, tint(4, 0.5)], 90);
      pen.at(0.34, 0.06, 1, (p) => {
        p.ball(board, 0, -1.02, 0.17, 1.04);
        p.line(tint(200, 0.45), 0.03, [0, -1.98], [0, -0.04]);
        p.clip((c) => c.ellipse(0, -1.02, 0.17, 1.04, 0, 0, TAU), () => { for (const y of [-1.6, -1.45]) p.flat(tint(4, 0.52), -0.3, y, 0.6, 0.07); });
      }, 0.12);
      pen.at(-0.12, 0.1, 0.95, (p) => drawPerson(p, guest(a, { cut: 'shorts', child: false, style: 2, cloth: 6 }), posed({ face: 0.5, hands: [[-0.16, -0.44], [0.3, -0.8]], arms: [1, 1] }), { mood: 'laugh' }));
    },
  },
  { // Cards since breakfast
    open: true,
    outside: ({ pen, tint, guest, dark }) => {
      const { look } = pen;
      const player = (x: number, mirror: boolean, mood: Mood) => pen.at(x, 0.04, 0.92, (p) => {
        p.box(tint(200, 0.45), -0.2, -0.27, 0.24, 0.045, 0.01);
        for (const k of [-0.17, 0.01]) p.line(look.ink, 0.022, [k, -0.23], [k, 0]);
        drawPerson(p, { ...guest(dark, { cut: 'shorts', child: false }), hair: lerpColor(look.pale, look.ink, 0.2) }, { ...CHAIR, hands: [[0.06, -0.44], [0.13, -0.47]], arms: [1, 1] }, { mood });
        for (const k of [-0.3, 0, 0.3]) p.at(0.15, -0.5, 1, (q) => q.box(look.pale, -0.024, -0.1, 0.048, 0.08, 0.008, 0.008), k);
      }, 0, mirror);
      player(-0.36, false, 'closed');
      player(0.38, true, 'sour');
      pen.box(tint(30, 0.56), -0.15, -0.32, 0.32, 0.04, 0.01);
      for (const x of [-0.1, 0.12]) pen.line(look.ink, 0.022, [x, -0.28], [x, 0.04]);
      pen.box(look.pale, -0.03, -0.345, 0.07, 0.025, 0.004, 0.008);
    },
  },
  { // Occupied. The swimsuit is nearly on.
    open: false,
    outside: ({ pen, tint, w, guest, a }) => {
      const { look } = pen;
      for (const [x, hue] of [[-0.3, 4], [0.3, 200]] as const) pen.form(tint(hue, 0.6), (c) => c.roundRect(x - 0.1, -1.1, 0.2, 0.42, 0.02));
      for (const y of [-0.95, -0.82]) { pen.flat(look.pale, -0.4, y, 0.2, 0.035); pen.flat(look.pale, 0.2, y, 0.2, 0.035); }
      pen.at(-w / 2 - 0.02, 0.12, 0.9, (p) => {
        const wear = guest(a, { cut: 'shorts' });
        drawPerson(p, wear, posed({ hands: [[-0.16, -0.52], [0.09, -0.5]], arms: [1, 1], legs: [1, 0], feet: [[-0.1, 0], [0.04, 0]] }), { mood: 'sour', torso: (q) => { q.form(tint(45, 0.75), (c) => c.roundRect(-0.12, 0.02, 0.24, 0.1, 0.03)); } });
      });
    },
  },
  { // The accordion player has the promenade to himself
    open: true,
    outside: ({ pen, tint, guest, dark }) => {
      const { look } = pen;
      pen.at(0, 0.05, 1, (p) => {
        drawPerson(p, guest(dark, { cut: 'trousers', beard: 2, style: 0, child: false, cloth: 1 }), posed({ hands: [[-0.24, -0.6], [0.24, -0.6]], arms: [1, -1] }), { mood: 'closed', hat: (h) => hatShape(h, look.pale, tint(4, 0.5), 0, 0, 0.92, 1) });
        const red = tint(4, 0.5);
        for (let i = 0; i < 6; i++) p.poly(i % 2 ? look.pale : red, [[-0.15 + i * 0.05, -0.7 + Math.abs(i - 2.5) * 0.008], [-0.1 + i * 0.05, -0.7 + Math.abs(i - 1.5) * 0.008], [-0.1 + i * 0.05, -0.46], [-0.15 + i * 0.05, -0.46]], 0.008);
        for (const s of [-1, 1]) { p.box(red, s * 0.19 - 0.045, -0.72, 0.09, 0.28, 0.02); for (let k = 0; k < 4; k++) p.disc(look.pale, s * 0.19, -0.67 + k * 0.06, 0.014); }
      });
      pen.at(0.44, 0.12, 0.72, (p) => sittingDog(p, tint(30, 0.6), look.ink, tint(200, 0.5)), 0, true);
    },
  },
  { // A seal has rented this one, with a bath
    open: true,
    outside: ({ pen, tint }) => {
      const { look } = pen;
      const skin = tint(215, 0.46);
      pen.at(0, 0.04, 1, (p) => {
        p.blob(skin, [[-0.2, -0.3], [-0.16, -0.7], [-0.06, -0.92], [0.12, -0.92], [0.2, -0.72], [0.2, -0.3]]);
        p.blob(light(look, skin, 0.5), [[0.0, -0.3], [0.02, -0.6], [0.12, -0.7], [0.17, -0.5], [0.16, -0.3]], 0);
        p.blob(skin, [[-0.12, -0.6], [-0.36, -0.62], [-0.42, -0.5], [-0.16, -0.46]]);
        p.ball(light(look, skin, 0.65), 0.08, -0.8, 0.1, 0.07, 0, 0.012);
        p.disc(look.ink, 0.09, -0.84, 0.03, 0.022);
        for (const x of [-0.02, 0.15]) p.disc(look.ink, x, -0.9, 0.022, 0.026);
        for (const s of [-1, 1]) for (const y of [0, 0.03]) p.line(look.ink, 0.008, [0.08 + s * 0.06, -0.79 + y], [0.08 + s * 0.2, -0.81 + y * 2]);
        p.form(tint(45, 0.74), (c) => { c.moveTo(-0.1, -0.98); c.bezierCurveTo(-0.08, -1.14, 0.16, -1.14, 0.2, -0.98); c.closePath(); });
        p.form(look.pale, (c) => { c.moveTo(-0.46, -0.36); c.lineTo(0.46, -0.36); c.quadraticCurveTo(0.44, -0.02, 0.26, -0.02); c.lineTo(-0.26, -0.02); c.quadraticCurveTo(-0.44, -0.02, -0.46, -0.36); });
        for (const [x, y, r] of [[-0.3, -0.39, 0.06], [-0.19, -0.42, 0.075], [0.28, -0.4, 0.07], [0.37, -0.37, 0.05]]) p.ball(light(look, tint(200, 0.8), 0.6), x, y, r, r, 0, 0.01);
        p.box(look.pale, -0.5, -0.39, 1.0, 0.05, 0.025);
      });
    },
  },
];

/** Between the huts and in front of them, on the sand; the origin is the sand */
const SANDY: readonly ((pen: Pen, tint: Tint, guest: Hut['guest'], sand: string) => void)[] = [
  (pen, tint, guest, sand) => { // Architect with castle
    const { look } = pen;
    const wall = deep(look, sand, 0.22);
    for (const [x, h] of [[0.16, 0.26], [0.36, 0.36], [0.56, 0.24]]) {
      pen.box(wall, x - 0.08, -h, 0.16, h, 0.01);
      for (const k of [-0.06, 0, 0.06]) pen.box(wall, x + k - 0.017, -h - 0.04, 0.034, 0.05, 0.004, 0.008);
    }
    pen.line(look.ink, 0.014, [0.36, -0.38], [0.36, -0.56]);
    pen.poly(tint(4, 0.52), [[0.365, -0.56], [0.48, -0.52], [0.365, -0.47]]);
    pen.at(-0.2, 0.02, 0.72, (p) => drawPerson(p, young(look, guest(sand), child), KNEELS, { mood: 'smile', hat: strawHat(tint(45, 0.76), tint(200, 0.45)) }));
  },
  (pen, tint, guest, sand) => { // Two run for the water
    const { look } = pen;
    pen.at(-0.16, 0, 0.7, (p) => drawPerson(p, young(look, guest(sand), child), RUN, { mood: 'laugh' }));
    pen.at(0.36, 0.05, 0.66, (p) => { drawPerson(p, young(look, guest(sand), child), RUN, { mood: 'open' }); p.stroke(look.ink, 0.13, (c) => c.ellipse(0.0, -0.5, 0.17, 0.1, 0.2, 0, TAU)); p.stroke(tint(45, 0.76), 0.1, (c) => c.ellipse(0.0, -0.5, 0.17, 0.1, 0.2, 0, TAU)); });
  },
  (pen, tint, guest, sand) => { // Ice cream, for now
    const { look } = pen;
    pen.at(0, 0, 0.92, (p) => drawPerson(p, guest(sand, { cut: 'dress', beard: 0, wide: 1.3, child: false }), posed({ hands: [[-0.16, -0.46], [0.2, -0.7]], arms: [1, 1] }), { hat: strawHat(tint(45, 0.78), tint(4, 0.5)), held: [null, iceCream] }));
    pen.at(0.4, 0.05, 0.4, (p) => gull(p), 0, true);
  },
  (pen, tint, guest, sand) => { // Towel and sun
    const { look } = pen;
    const cloth = tint(200, 0.55);
    pen.poly(cloth, [[-0.62, -0.1], [0.58, -0.1], [0.66, 0.1], [-0.54, 0.1]]);
    for (let i = 0; i < 5; i++) pen.facet(look.pale, [-0.52 + i * 0.24, -0.1], [-0.42 + i * 0.24, -0.1], [-0.34 + i * 0.24, 0.1], [-0.44 + i * 0.24, 0.1]);
    pen.at(-0.24, 0.04, 0.95, (p) => drawPerson(p, guest(cloth, { cut: 'shorts', child: false, cloth: 1, wide: 1.4 }), LEGS_OUT, { mood: 'closed', hat: (h) => { h.line(look.ink, 0.14, [-0.7, -0.05], [0.9, -0.05]); for (const x of [-0.12, 0.5]) h.ball(tint(215, 0.35), x, 0.02, 0.27, 0.22, 0, 0.08); } }));
  },
  (pen, tint, guest, sand) => { // The bucket is full of plans
    const { look } = pen;
    pen.at(0, 0, 0.68, (p) => drawPerson(p, young(look, guest(sand), child), WALK, { mood: 'laugh', held: [null, (h) => { h.arc(look.ink, 0.018, 0, 0.09, 0.07, Math.PI, TAU); h.poly(tint(4, 0.52), [[-0.09, 0.08], [0.09, 0.08], [0.065, 0.24], [-0.065, 0.24]]); }] }));
    pen.at(-0.36, 0.05, 0.7, (p) => sittingDog(p, tint(30, 0.58), tint(20, 0.3), tint(4, 0.5)));
  },
  (pen, tint, guest, sand) => { // Father carries everything
    const { look } = pen;
    pen.at(0, 0, 0.98, (p) => {
      p.limb(tint(4, 0.52), [[-0.36, -0.36], [-0.3, -0.8], [-0.25, -1.16]], [0.02, 0.07, 0.03]);
      p.line(tint(35, 0.6), 0.025, [-0.245, -1.16], [-0.23, -1.26]);
      drawPerson(p, guest(sand, { cut: 'shorts', child: false }), { ...WALK, hands: [[-0.2, -0.62], [0.24, -0.5]], arms: [1, 1] }, { mood: 'sour' });
      p.stroke(look.ink, 0.12, (c) => c.ellipse(-0.02, -0.5, 0.2, 0.1, 0.15, 0, TAU));
      p.stroke(tint(45, 0.76), 0.09, (c) => c.ellipse(-0.02, -0.5, 0.2, 0.1, 0.15, 0, TAU));
      p.box(tint(200, 0.5), 0.1, -0.46, 0.28, 0.2, 0.02);
      p.box(look.pale, 0.09, -0.5, 0.3, 0.06, 0.02);
      p.stroke(look.ink, 0.02, (c) => c.arc(0.24, -0.49, 0.07, Math.PI, TAU));
    });
  },
  (pen, tint, _guest, _sand) => { // A crab on the way to its appointment
    pen.at(0, 0.02, 0.5, (p) => { crab(p, tint(8, 0.55)); p.box(tint(25, 0.35), 0.44, -0.44, 0.24, 0.18, 0.03); });
  },
  (pen, tint, guest, sand) => { // Two old friends look at the sea
    const { look } = pen;
    for (const [x, hue] of [[-0.24, 4], [0.24, 130]] as const) pen.at(x, 0, 0.9, (p) => {
      const wear = guest(sand, { cut: x < 0 ? 'dress' : 'shorts', child: false, beard: 0 });
      drawPerson(p, { ...wear, hair: lerpColor(look.pale, look.ink, 0.2) }, posed({ hands: x < 0 ? [[-0.15, -0.46], [0.22, -0.52]] : [[-0.22, -0.52], [0.15, -0.46]] }), { mood: 'smile', hat: hue === 4 ? strawHat(tint(45, 0.78), tint(4, 0.5)) : undefined });
    });
  },
];

// scheme-mode: semantic — huts, towels and clothes take the foreground colours, sand and sea are tints
export const beachHutHolidays: PatternGenerator = {
  name: 'beach-hut-holidays',
  displayName: 'Beach Hut Holidays',
  description:
    'Rows of steep-roofed beach huts in many rhythms of stripes, and each has another holiday inside: an aunt with nine hats, a boat that is wider than the door, a family of seven, a crab in a deck chair and a hut that has walked into the sea.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hutSize = getParam(options, paramDefs, 'hutSize');
    const stripes = getParam(options, paramDefs, 'stripes');
    const holidays = getParam(options, paramDefs, 'holidays');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.176 * hutSize, 66);
    const tint: Tint = (hue, level) => near(look, hue, level);
    const [slideX, slideY, cutA, cutB, cutC] = rolls(forkRand(rand), 5);
    const hutAt = forkPlaces(rand);
    const sandAt = forkPlaces(rand);
    const seaAt = forkPlaces(rand);

    const sand = night ? lerpColor(ink, lerpColor(tint(290, 0.45), tint(35, 0.55), 0.4), 0.5) : single ? lerpColor(pale, ink, 0.1) : lerpColor(tint(42, 0.82), pale, 0.3);
    const grain = night ? lerpColor(sand, pale, 0.16) : lerpColor(sand, single ? ink : tint(35, 0.5), 0.24);
    const sea = [0.42, 0.5, 0.58].map((level) => tint(203, night ? level - 0.14 : level));

    const frame = enterVisibleFrame(ctx, options);
    ctx.fillStyle = sand;
    ctx.fillRect(-1, -1, frame.width + 2, frame.height + 2);
    ctx.translate(frame.width / 2, frame.height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.016);
    const [halfX, halfY] = [frame.width / 2 / unit, frame.height / 2 / unit];

    const guestOf = (stream: Rand): Hut['guest'] => (behind, change = {}) => {
      const wear = wearOf(look, stream, behind);
      const roll = stream();
      return { ...wear, cut: wear.cut === 'trousers' ? 'shorts' : wear.cut === 'coat' ? 'dress' : wear.cut, wide: 0.95 + roll * 0.55, cloth: wear.cloth === 3 ? 1 : wear.cloth, ...change };
    };

    /** Colours of a hut: two that stand out from each other */
    const dyes = [tint(4, 0.52), tint(210, 0.4), tint(45, 0.72), tint(140, 0.44), tint(290, 0.44), tint(345, 0.66)];

    const storyAt = (place: number, row: number) => HOLIDAYS[wrapIndex(place * 5 + row * 7 + Math.floor(cutA * HOLIDAYS.length), HOLIDAYS.length)];

    const hut = (place: number, row: number, x: number, y: number) => {
      const own = hutAt(place, row);
      const [wide, tall, dyeRoll, trimRoll, openRoll, finial, lampRoll] = rolls(own, 7);
      const stream = forkRand(own);
      const story = storyAt(place, row);
      const on = openRoll < holidays * 1.06;
      const [w, h] = [1.24 + wide * 0.16, WALL + (tall - 0.5) * 0.16];
      const a = dyes[wrapIndex(place * 2 + row * 3 + Math.floor(cutB * 6), 6)];
      const b = single ? pale : trimRoll < 0.62 ? light(look, pale, 0) : distinct(a, [dyes[wrapIndex(place * 2 + row * 3 + 3 + Math.floor(dyeRoll * 2), 6)], pale], 110);
      const trim = distinct(b, [dyes[wrapIndex(place + row + 2, 6)], ink], 80);
      const top = -h - GABLE;
      const dark = night ? lerpColor(ink, tint(35, 0.5), 0.2) : lerpColor(ink, tint(25, 0.4), 0.34);
      let outside: (() => void) | undefined;
      pen.at(x, y, 1, (p) => {
        p.poly(withAlpha(ink, 0.18), [[-w / 2, 0], [w / 2 + 0.1, 0], [w / 2 + 0.42, 0.1], [-w / 2 + 0.2, 0.12]], 0);
        // Side wall and roof, for depth
        p.poly(deep(look, a, 0.42), [[w / 2, -DECK], [w / 2 + 0.17, -DECK - 0.07], [w / 2 + 0.17, -h - 0.04], [w / 2, -h]]);
        p.poly(deep(look, trim, 0.35), [[0, top - 0.02], [0.17, top - 0.08], [w / 2 + 0.3, -h + 0.02], [w / 2 + 0.1, -h + 0.1]]);
        const front = (c: Ctx) => {
          c.moveTo(-w / 2, -DECK);
          c.lineTo(-w / 2, -h);
          c.lineTo(0, top);
          c.lineTo(w / 2, -h);
          c.lineTo(w / 2, -DECK);
          c.closePath();
        };
        p.form(a, front);
        p.clip(front, () => {
          p.at(0, -DECK, 1, (q) => RHYTHMS[wrapIndex(place * 5 + row * 3 + Math.floor(cutC * RHYTHMS.length), RHYTHMS.length)](q, a, b, w, mix(0.24, 0.1, stripes)));
          p.poly(withAlpha(ink, 0.2), [[-w / 2, -h + 0.0], [0, top], [w / 2, -h], [w / 2, -h + 0.13], [0, top + 0.13], [-w / 2, -h + 0.13]], 0);
        });
        p.form(withAlpha(a, 0), front, 0);
        // Deck and steps
        p.box(tint(30, night ? 0.4 : 0.58), -w / 2 - 0.06, -DECK, w + 0.14, 0.1, 0.012);
        p.box(tint(30, night ? 0.34 : 0.5), -0.36, -0.05, 0.72, 0.07, 0.01);
        const [dw, dh] = [w * 0.76, h * 0.8];
        const open = story.open && on;
        const state: Hut = { pen: p, tint, rand: stream, w: dw, door: dh, dark, a, b, guest: guestOf(stream) };
        const way = (c: Ctx) => c.rect(-dw / 2, -DECK - dh, dw, dh);
        if (open) {
          p.form(dark, way);
          p.clip(way, () => {
            p.poly(light(look, dark, 0.14), [[-dw / 2, -DECK], [dw / 2, -DECK], [dw / 2 - 0.1, -DECK - 0.12], [-dw / 2 + 0.1, -DECK - 0.12]], 0);
            for (const k of [-0.3, -0.1, 0.1, 0.3]) p.line(light(look, dark, 0.1), 0.012, [k, -DECK - 0.12], [k, -DECK - dh]);
            if (story.inside) p.at(0, -DECK, 1, (q) => story.inside?.({ ...state, pen: q }));
          });
          p.stroke(b === pale ? trim : pale, 0.05, way);
          // The doors are folded back
          for (const s of [-1, 1]) {
            const leafOf: Dot[] = [[s * dw / 2, -DECK], [s * (dw / 2 + 0.2), -DECK + 0.06], [s * (dw / 2 + 0.2), -DECK - dh + 0.06], [s * dw / 2, -DECK - dh]];
            p.poly(trim, leafOf);
            for (const t of [0.3, 0.7]) p.line(light(look, trim, 0.45), 0.02, [s * (dw / 2 + 0.2 * t), -DECK + 0.04 * t - 0.04], [s * (dw / 2 + 0.2 * t), -DECK - dh + 0.1]);
          }
        } else {
          p.form(trim, way);
          for (const s of [-1, 1]) {
            p.box(light(look, trim, 0.22), s * dw * 0.25 - dw * 0.19, -DECK - dh + 0.1, dw * 0.38, dh * 0.38, 0.01, 0.01);
            p.box(light(look, trim, 0.22), s * dw * 0.25 - dw * 0.19, -DECK - dh * 0.44, dw * 0.38, dh * 0.38, 0.01, 0.01);
          }
          p.line(deep(look, trim, 0.5), 0.02, [0, -DECK], [0, -DECK - dh]);
          p.ball(tint(45, 0.75), 0.06, -DECK - dh * 0.5, 0.026);
          p.stroke(b === pale ? trim : pale, 0.05, way);
        }
        // Boards along the roof, with a round window under the ridge
        for (const s of [-1, 1]) {
          p.limb(b === pale ? trim : pale, [[0, top - 0.02], [s * (w / 2 + 0.12), -h + 0.1]], [0.05, 0.05]);
          for (let k = 1; k < 7; k++) p.disc(b === pale ? pale : trim, mix(0, s * (w / 2 + 0.12), k / 7), mix(top - 0.02, -h + 0.1, k / 7), 0.02);
        }
        if (lampRoll < 0.6) {
          p.ball(pale, 0, -h - GABLE * 0.36, 0.12, 0.12, 0, 0.02);
          p.disc(tint(200, 0.7), 0, -h - GABLE * 0.36, 0.085);
          p.line(pale, 0.02, [-0.09, -h - GABLE * 0.36], [0.09, -h - GABLE * 0.36]);
          p.line(pale, 0.02, [0, -h - GABLE * 0.36 - 0.09], [0, -h - GABLE * 0.36 + 0.09]);
        } else p.form(b === pale ? trim : pale, (c) => {
          const cy = -h - GABLE * 0.3;
          c.moveTo(0, cy + 0.09);
          c.bezierCurveTo(-0.17, cy - 0.04, -0.08, cy - 0.16, 0, cy - 0.06);
          c.bezierCurveTo(0.08, cy - 0.16, 0.17, cy - 0.04, 0, cy + 0.09);
        });
        if (finial < 0.4) {
          p.line(pale, 0.026, [0, top], [0, top - 0.36]);
          const cloth = dyes[wrapIndex(place + 4, 6)];
          p.form(cloth, (c) => { c.moveTo(0.012, top - 0.36); c.quadraticCurveTo(0.12, top - 0.42, 0.2, top - 0.34); c.quadraticCurveTo(0.26, top - 0.3, 0.34, top - 0.34); c.lineTo(0.26, top - 0.25); c.lineTo(0.34, top - 0.17); c.quadraticCurveTo(0.26, top - 0.13, 0.2, top - 0.18); c.quadraticCurveTo(0.12, top - 0.25, 0.012, top - 0.18); c.closePath(); }, 0.012);
        } else if (finial < 0.7) p.at(0, top - 0.03, 0.34, (q) => gull(q), 0, finial < 0.55);
        else p.ball(trim, 0, top - 0.06, 0.06);
        outside = on ? () => pen.at(x, y, 1, (q) => story.outside?.({ ...state, pen: q })) : undefined;
      });
      return outside;
    };

    // ── Two rows of huts, then the sea, and so on
    const [rowTall, seaTall] = [2.62, 1.3];
    const period = rowTall * 2 + seaTall;
    const seaStart = halfY - seaTall * (0.75 + slideY * 0.2);
    const stepX = 1.84;
    const colsOut = Math.ceil(halfX / stepX) + 2;
    for (let block = -Math.ceil((halfY * 2 + 1) / period) - 1; block <= 1; block++) {
      const shore = seaStart + block * period;
      // The sea behind the first row of the next block is hidden by its roofs
      for (let row = 0; row < 2; row++) {
        const y = shore - (1 - row) * rowTall - 0.5;
        const rowId = block * 2 + row;
        if (y - 2.7 > halfY || y < -halfY - 0.6) continue;
        const shift = (slideX + wrapIndex(rowId, 2) * 0.76) * stepX;
        for (let i = Math.floor(-halfX / 0.6) - 1; i <= halfX / 0.6 + 1; i++) {
          const [kind, dx, dy, size] = rolls(sandAt(i, rowId), 4);
          const [sx, sy] = [(i + dx) * 0.6, y + 0.02 + dy * 0.55];
          if (kind < 0.55) pen.curve(grain, 0.014, [[sx - 0.16 - size * 0.1, sy], [sx, sy - 0.025], [sx + 0.16 + size * 0.1, sy + 0.005]]);
          else if (kind < 0.72) for (const a of [-0.5, 0, 0.5]) pen.line(grain, 0.014, [sx, sy], [sx + a * 0.08, sy - 0.06]);
          else if (kind < 0.8) pen.form(light(look, tint(345, 0.7), 0.3), (c) => { c.moveTo(sx, sy); c.arc(sx, sy, 0.05, Math.PI * 1.1, Math.PI * 1.9); c.closePath(); }, 0.01);
        }
        const life: ((() => void) | undefined)[] = [];
        for (let col = -colsOut; col <= colsOut; col++) {
          const x = col * stepX + shift;
          if (Math.abs(x) > halfX + 1.9) continue;
          life.push(hut(col, rowId, x, y));
        }
        for (const draw of life) draw?.();
        for (let col = -colsOut; col <= colsOut; col++) {
          const own = sandAt(col, rowId + 1000);
          const [show, kind, dx, flip] = rolls(own, 4);
          const stream = forkRand(own);
          const x = (col + 0.5) * stepX + shift + (dx - 0.5) * 0.2;
          if (Math.abs(x) > halfX + 0.9 || show > holidays * 0.86 || storyAt(col, rowId).wide) continue;
          const at = wrapIndex(col * 3 + rowId * 5 + Math.floor(kind * 1.4 + cutB * 8), SANDY.length);
          pen.disc(withAlpha(ink, 0.16), x + 0.05, y + 0.34, 0.34, 0.05);
          pen.at(x, y + 0.34, 1, (p) => SANDY[at](p, tint, guestOf(stream), sand), 0, flip < 0.5);
        }
      }
      if (shore > halfY + 0.4 || shore + seaTall < -halfY - 0.2) continue;
      // Wet sand, foam and three lines of waves
      const wave = (y0: number, high: number, long: number, phase: number, color: string, rim: string) => {
        const from = Math.floor((-halfX - 0.4) / long) - 1;
        const to = Math.ceil((halfX + 0.4) / long) + 1;
        const trace = (c: Ctx) => {
          c.moveTo(from * long + phase * long, y0);
          for (let i = from; i <= to; i++) c.quadraticCurveTo((i + 0.5 + phase) * long, y0 + high * 2, (i + 1 + phase) * long, y0);
        };
        pen.form(color, (c) => { trace(c); c.lineTo(halfX + 9, y0 + seaTall * 1.4); c.lineTo(-halfX - 9, y0 + seaTall * 1.4); c.closePath(); }, 0);
        pen.stroke(rim, 0.035, trace);
      };
      const [pa, pb, pc] = rolls(seaAt(block, 0), 3);
      pen.form(deep(look, sand, 0.2), (c) => c.rect(-halfX - 1, shore - 0.05, halfX * 2 + 2, seaTall + 0.1), 0);
      wave(shore + 0.02, 0.05, 0.9, pa, light(look, sea[2], 0.35), pale);
      wave(shore + 0.18, 0.045, 0.62, pb, sea[2], lerpColor(sea[2], pale, 0.7));
      wave(shore + 0.5, 0.05, 0.52, pc, sea[1], lerpColor(sea[1], pale, 0.6));
      const bathers = Math.ceil(halfX / 1.35) + 1;
      const walker = Math.round((pa - 0.5) * Math.min(3, halfX / 1.6));
      for (let i = -bathers; i <= bathers; i++) {
        const own = seaAt(i, block * 10 + 7);
        const [show, kind, dx, flip] = rolls(own, 4);
        const guest = guestOf(forkRand(own));
        const every = i === walker || (wrapIndex(i - walker, 6) === 0);
        const x = i * 1.35 + (dx - 0.5) * 0.3;
        if (every) {
          // This hut could not wait any longer
          pen.disc(withAlpha(ink, 0.2), x + 0.1, shore + 0.66, 0.62, 0.09);
          const wear = guest(sea[1]);
          for (const [s, up] of [[-1, 0.12], [1, 0]]) {
            pen.limb(wear.skin, [[x + s * 0.2, shore + 0.06], [x + s * 0.21, shore + 0.62 - up]], [0.07, 0.06]);
            pen.limb(tint(210, 0.35), [[x + s * 0.2, shore - 0.1], [x + s * 0.205, shore + 0.22]], [0.13, 0.14]);
            pen.limb(look.pale, [[x + s * 0.205 - 0.14, shore + 0.24], [x + s * 0.205 + 0.14, shore + 0.24]], [0.035, 0.035]);
            for (const r of [0.14, 0.22]) pen.stroke(pale, 0.02, (c) => c.ellipse(x + s * 0.21, shore + 0.64 - up, r, r * 0.35, 0, 0.1, Math.PI - 0.1));
          }
          pen.stroke(ink, 0.2, (c) => c.ellipse(x, shore - 0.08, 0.7, 0.16, 0, 0.15, Math.PI - 0.15));
          hut(9 + i * 3, 77 + block, x, shore - 0.04)?.();
          pen.stroke(ink, 0.19, (c) => c.ellipse(x, shore - 0.16, 0.74, 0.18, 0, 0.05, Math.PI - 0.05));
          pen.stroke(tint(4, 0.52), 0.16, (c) => c.ellipse(x, shore - 0.16, 0.74, 0.18, 0, 0.05, Math.PI - 0.05));
          ctx.setLineDash([0.16, 0.2]);
          ctx.lineCap = 'butt';
          pen.stroke(pale, 0.15, (c) => c.ellipse(x, shore - 0.16, 0.74, 0.18, 0, 0.05, Math.PI - 0.05));
          ctx.setLineDash([]);
          continue;
        }
        if (show > holidays * 0.85) continue;
        const y = shore + 0.62 + flip * 0.2;
        pen.at(x, y, 1, (p) => {
          const low = (draw: (q: Pen) => void) => p.clip((c) => c.rect(-1, -2, 2, 2), () => draw(p));
          if (kind < 0.35) { // Swimmer with a cap
            low((q) => q.at(0, 0.62, 1, (r) => drawPerson(r, guest(sea[1], { style: 6, beard: 0 }), posed({ hands: [[-0.26, -0.84], [0.26, -0.72]], arms: [-1, 1] }), { mood: 'laugh', hat: (h) => { h.form(tint(dx * 360, 0.55), (c) => { c.moveTo(-1.02, -0.1); c.bezierCurveTo(-1.1, -1.4, 1.1, -1.4, 1.02, -0.1); c.quadraticCurveTo(0, -0.7, -1.02, -0.1); }); h.line(pale, 0.14, [0, -1.02], [0, -0.45]); } })));
          } else if (kind < 0.6) { // Rubber ring
            low((q) => q.at(0, 0.55, 0.9, (r) => drawPerson(r, young(look, guest(sea[1]), child), posed({ hands: [[-0.28, -0.98], [0.28, -0.98]], arms: [-1, 1] }), { mood: 'open' })));
            p.stroke(ink, 0.13, (c) => c.ellipse(0, -0.06, 0.24, 0.09, 0, 0, Math.PI));
            p.stroke(tint(45, 0.76), 0.1, (c) => c.ellipse(0, -0.06, 0.24, 0.09, 0, 0, Math.PI));
          } else if (kind < 0.8) { // Air bed
            p.box(tint(345, 0.64), -0.56, -0.1, 1.12, 0.13, 0.06);
            for (const k of [-0.3, 0, 0.3]) p.line(pale, 0.03, [k, -0.09], [k, 0.02]);
            p.at(-0.3, -0.09, 0.9, (q) => drawPerson(q, guest(sea[1], { cut: 'shorts', child: false, cloth: 1 }), { ...LEGS_OUT, neck: [-0.18, -0.3], hands: [[0.0, -0.1], [0.1, -0.12]] }, { mood: 'closed', hat: strawHat(tint(45, 0.78), tint(200, 0.45)) }));
          } else { // Somebody else's sails
            p.form(tint(4, 0.5), (c) => { c.moveTo(-0.4, -0.14); c.lineTo(0.4, -0.14); c.quadraticCurveTo(0.34, 0.03, 0.2, 0.03); c.lineTo(-0.2, 0.03); c.quadraticCurveTo(-0.34, 0.03, -0.4, -0.14); });
            p.line(tint(30, 0.45), 0.03, [0, -0.14], [0, -0.96]);
            p.poly(pale, [[0.03, -0.94], [0.36, -0.24], [0.03, -0.24]]);
            p.poly(tint(45, 0.76), [[-0.03, -0.84], [-0.28, -0.24], [-0.03, -0.24]]);
          }
          for (const r of [0.34, 0.46]) p.stroke(lerpColor(sea[1], pale, 0.6), 0.018, (c) => c.ellipse(0, 0.02, r, r * 0.2, 0, 0.2, Math.PI - 0.2));
        }, 0, flip < 0.5);
      }
      wave(shore + 0.96, 0.05, 0.7, pb, sea[0], lerpColor(sea[0], pale, 0.5));
    }
    ctx.restore();
  },
};
