import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'leafSize', label: 'Leaf Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'branching', label: 'Branching', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'trains', label: 'Trains', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

/** Sits and looks at us */
function sittingCat(pen: Pen, fur: string, stripes: string, awake = true) {
  const { look } = pen;
  pen.limb(fur, [[-0.12, -0.03], [-0.25, -0.03], [-0.27, -0.15], [-0.2, -0.22]], [0.026, 0.026, 0.022, 0.018]);
  pen.blob(fur, [[-0.15, 0], [-0.16, -0.18], [-0.06, -0.34], [0.07, -0.34], [0.13, -0.15], [0.12, 0]]);
  for (const x of [0.02, 0.085]) pen.limb(fur, [[x, -0.14], [x + 0.005, -0.015]], [0.027, 0.026]);
  for (const y of [-0.11, -0.18, -0.25]) pen.curve(stripes, 0.02, [[-0.15, y], [-0.09, y - 0.02], [-0.045, y + 0.01]]);
  pen.at(0.04, -0.43, 0.125, (h) => {
    for (const s of [-1, 1]) h.poly(fur, [[s * 0.9, -0.4], [s * 0.86, -1.36], [s * 0.2, -0.86]], 0.1);
    h.ball(fur, 0, 0, 1.06, 0.92, 0, 0.1);
    for (const x of [-0.3, 0, 0.3]) h.line(stripes, 0.13, [x, -0.84], [x * 0.8, -0.5]);
    for (const s of [-1, 1]) {
      if (awake) h.disc(look.ink, s * 0.42, -0.08, 0.12, 0.17);
      else h.arc(look.ink, 0.12, s * 0.42, -0.1, 0.17, 0.1 * Math.PI, 0.9 * Math.PI);
    }
    h.disc(look.ink, 0, 0.2, 0.12, 0.09);
    h.curve(look.ink, 0.09, [[-0.26, 0.42], [-0.1, 0.46], [0, 0.32], [0.1, 0.46], [0.26, 0.42]]);
  });
}

// ── Small animals. Side view, look right, feet at y = 0, about one unit tall ─────────

interface Critter {
  /** Colour of a garment */
  dress?: string;
  /** Where the paws are */
  hands?: readonly [Dot, Dot];
  held?: (pen: Pen) => void;
  hat?: (pen: Pen) => void;
  asleep?: boolean;
}

/** Stands on its hind legs */
function mouse(pen: Pen, fur: string, { dress, hands = [[0.22, -0.4], [0.3, -0.36]], held, hat, asleep }: Critter = {}) {
  const { look } = pen;
  const inner = lerpColor(fur, near(look, 350, 0.72), 0.6);
  pen.curve(inner, 0.035, [[-0.18, -0.06], [-0.42, -0.02], [-0.52, -0.2], [-0.68, -0.24]]);
  for (const x of [-0.08, 0.12]) pen.ball(inner, x + 0.04, -0.025, 0.1, 0.035);
  pen.limb(deep(look, fur, 0.2), [[0.02, -0.5], [0.13, -0.42], hands[0]], [0.05, 0.042, 0.034]);
  pen.blob(dress ?? fur, [[-0.24, -0.06], [-0.24, -0.3], [-0.12, -0.56], [0.1, -0.56], [0.2, -0.3], [0.2, -0.06], [0, -0.02]]);
  if (dress) pen.curve(light(look, dress, 0.6), 0.03, [[-0.23, -0.1], [0, -0.06], [0.19, -0.1]]);
  pen.ball(fur, -0.12, -0.86, 0.15, 0.16, -0.2);
  pen.ball(inner, -0.12, -0.86, 0.09, 0.1, -0.2, 0);
  pen.blob(fur, [[-0.16, -0.68], [-0.06, -0.82], [0.12, -0.8], [0.32, -0.66], [0.36, -0.59], [0.2, -0.54], [-0.06, -0.53]]);
  pen.ball(fur, 0.09, -0.87, 0.12, 0.14, 0.2);
  pen.ball(inner, 0.095, -0.865, 0.07, 0.085, 0.2, 0);
  pen.disc(near(look, 350, 0.5), 0.37, -0.61, 0.035);
  if (asleep) pen.arc(look.ink, 0.024, 0.17, -0.69, 0.035, 0.1 * Math.PI, 0.9 * Math.PI);
  else pen.disc(look.ink, 0.17, -0.68, 0.028, 0.034);
  for (const y of [-0.6, -0.56]) pen.line(look.ink, 0.01, [0.24, y - 0.01], [0.44, y + (y + 0.58) * 2]);
  held?.(pen);
  pen.limb(dress ? deep(look, dress, 0.12) : fur, [[-0.02, -0.48], [0.1, -0.36], hands[1]], [0.055, 0.045, 0.034]);
  pen.ball(inner, hands[1][0], hands[1][1], 0.04);
  hat?.(pen);
}

function ant(pen: Pen, color: string, { hands = [[0.36, -0.36], [0.4, -0.3]], held, hat }: Critter = {}) {
  const { look } = pen;
  for (const [x, dx] of [[-0.02, -0.1], [0.06, 0.04]]) pen.line(color, 0.042, [x, -0.34], [x + dx, -0.2], [x + dx + 0.02, 0]);
  pen.ball(color, -0.26, -0.27, 0.23, 0.16, 0.35);
  pen.line(light(look, color, 0.4), 0.024, [-0.34, -0.4], [-0.24, -0.4]);
  pen.ball(color, 0.03, -0.42, 0.13, 0.12);
  for (const hand of hands) pen.line(color, 0.038, [0.06, -0.44], [mix(0.06, hand[0], 0.55), Math.max(-0.44, hand[1]) + 0.08], hand);
  pen.ball(color, 0.14, -0.68, 0.17, 0.155);
  pen.disc(look.pale, 0.21, -0.7, 0.05);
  pen.disc(look.ink, 0.225, -0.7, 0.024);
  pen.arc(look.pale, 0.02, 0.22, -0.64, 0.05, 0.3, 1.8);
  for (const dx of [0, 0.12]) pen.line(color, 0.028, [0.12 + dx * 0.4, -0.8], [0.18 + dx, -0.95], [0.3 + dx, -0.93]);
  held?.(pen);
  hat?.(pen);
}

/** Sits and looks at us a little from the side */
function frog(pen: Pen, skin: string, belly: string, { held, hat, asleep }: Critter = {}) {
  const { look } = pen;
  for (const s of [-1, 1]) {
    pen.blob(skin, [[s * 0.16, -0.34], [s * 0.42, -0.34], [s * 0.46, -0.12], [s * 0.3, -0.02], [s * 0.12, -0.06]]);
    pen.limb(skin, [[s * 0.24, -0.05], [s * 0.5, -0.02]], [0.05, 0.035]);
  }
  pen.blob(skin, [[-0.22, -0.06], [-0.26, -0.4], [-0.16, -0.6], [0.16, -0.6], [0.26, -0.4], [0.22, -0.06], [0, -0.01]]);
  pen.blob(belly, [[-0.14, -0.08], [-0.17, -0.34], [0, -0.48], [0.17, -0.34], [0.14, -0.08]], 0);
  for (const s of [-1, 1]) pen.limb(skin, [[s * 0.2, -0.42], [s * 0.26, -0.2], [s * 0.18, -0.03]], [0.055, 0.045, 0.045]);
  for (const s of [-1, 1]) {
    pen.ball(skin, s * 0.17, -0.88, 0.11, 0.11);
  }
  pen.blob(skin, [[-0.3, -0.66], [-0.2, -0.82], [0, -0.86], [0.2, -0.82], [0.3, -0.66], [0.2, -0.54], [0, -0.51], [-0.2, -0.54]]);
  for (const s of [-1, 1]) {
    if (asleep) pen.arc(look.ink, 0.026, s * 0.17, -0.9, 0.06, 0.1 * Math.PI, 0.9 * Math.PI);
    else {
      pen.disc(look.pale, s * 0.17, -0.89, 0.075);
      pen.disc(look.ink, s * 0.17 + 0.015, -0.885, 0.04);
    }
  }
  pen.curve(look.ink, 0.026, [[-0.2, -0.67], [-0.1, -0.62], [0.1, -0.62], [0.2, -0.67]]);
  held?.(pen);
  hat?.(pen);
}

/** Makes somebody a child: a large head and no grey hair */
const young = (look: Look, wear: Wear, change: Partial<Wear> = {}): Wear => {
  const hairs = look.hairs.slice(0, -1);
  return { ...wear, hair: distinct(wear.skin, [hairs[(wear.style * 3) % hairs.length], ...hairs], 55), child: true, beard: 0, specs: false, ...change };
};

type Tint = (hue: number, level: number) => string;
type Line = (t: number) => Dot;

const LONG = 7.1;

/** Place, direction and the side that is up, on a line */
const spot = (line: Line, t: number) => {
  const [a, b] = [line(Math.max(0, t - 0.01)), line(Math.min(1, t + 0.01))];
  return { at: line(t), angle: Math.atan2(b[1] - a[1], b[0] - a[0]) };
};
/** Two rails on sleepers along a line */
const track = (p: Pen, line: Line, from: number, to: number, w: number, bed: string, wood: string, rail: string, sleepers: number) => {
  const bold = w * p.pixel > 3;
  const steps = bold || sleepers > 24 ? 18 : 6;
  const dots = Array.from({ length: steps + 1 }, (_, k) => line(mix(from, to, k / steps)));
  p.curve(p.look.ink, w * 1.62, dots);
  p.curve(bed, w * 1.62 - p.rim * 1.6, dots);
  const planks = bold ? sleepers : Math.ceil(sleepers / 2);
  p.stroke(wood, w * 0.2, (c) => {
    for (let k = 0; k < planks; k++) {
      const { at: [x, y], angle } = spot(line, mix(from, to, (k + 0.5) / planks));
      const [nx, ny] = [-Math.sin(angle) * w * 0.68, Math.cos(angle) * w * 0.68];
      c.moveTo(x - nx, y - ny);
      c.lineTo(x + nx, y + ny);
    }
  });
  if (bold) for (const s of [-1, 1]) p.curve(rail, w * 0.13, Array.from({ length: steps + 1 }, (_, k) => {
    const { at: [x, y], angle } = spot(line, mix(from, to, k / steps));
    return [x - Math.sin(angle) * w * 0.4 * s, y + Math.cos(angle) * w * 0.4 * s];
  }));
};

/** The wheels stand on y = 0 and it goes to the right; about 1.1 long */
function engine(p: Pen, color: string, trim: string, brass: string, driver?: (p: Pen) => void) {
  const { look } = p;
  p.poly(look.ink, [[0.5, -0.24], [0.72, -0.04], [0.48, -0.04]]);
  p.box(deep(look, color, 0.4), -0.52, -0.28, 1.06, 0.12, 0.02);
  p.box(color, -0.12, -0.64, 0.62, 0.4, 0.12);
  for (const x of [0.06, 0.3]) p.line(brass, 0.045, [x, -0.63], [x, -0.26]);
  p.poly(look.ink, [[0.3, -0.62], [0.27, -0.94], [0.47, -0.94], [0.42, -0.62]]);
  p.box(trim, 0.24, -1.0, 0.26, 0.08, 0.02);
  p.ball(brass, 0.02, -0.67, 0.09, 0.08);
  p.box(color, -0.54, -0.98, 0.46, 0.74, 0.02);
  p.box(light(look, near(look, 200, 0.82), 0.4), -0.46, -0.88, 0.3, 0.34, 0.02);
  if (driver) p.clip((c) => c.rect(-0.46, -0.98, 0.3, 0.44), () => p.at(-0.31, -0.13, 0.62, driver));
  p.box(trim, -0.62, -1.06, 0.62, 0.1, 0.04);
  p.ball(brass, 0.52, -0.46, 0.06);
  for (const [x, r] of [[-0.32, 0.17], [0.08, 0.13], [0.36, 0.13]]) { p.ball(trim, x, -r + 0.02, r); p.disc(look.ink, x, -r + 0.02, r * 0.3); p.arc(look.pale, 0.02, x, -r + 0.02, r * 0.66, 0, TAU); }
}
function wagon(p: Pen, color: string, trim: string, load: (p: Pen) => void) {
  const { look } = p;
  load(p);
  p.line(look.ink, 0.05, [0.42, -0.2], [0.62, -0.2]);
  p.box(color, -0.44, -0.5, 0.88, 0.34, 0.05);
  p.box(trim, -0.47, -0.54, 0.94, 0.08, 0.03);
  for (const x of [-0.22, 0, 0.22]) p.disc(trim, x, -0.32, 0.045);
  for (const x of [-0.26, 0.26]) { p.ball(trim, x, -0.1, 0.12); p.disc(look.ink, x, -0.1, 0.045); }
}
/** The same with fewer parts, for a side line */
const small = (p: Pen, color: string, trim: string, lead: boolean) => {
  if (lead) { p.box(color, -0.42, -0.86, 0.36, 0.62, 0.02); p.box(color, -0.12, -0.6, 0.54, 0.36, 0.1); p.box(p.look.ink, 0.2, -0.86, 0.14, 0.28, 0.02); p.box(trim, -0.48, -0.94, 0.48, 0.1, 0.02); } else { p.ball(p.look.pale, -0.16, -0.56, 0.13); p.ball(near(p.look, 28, 0.6), 0.16, -0.56, 0.13); p.box(color, -0.42, -0.5, 0.84, 0.3, 0.04); }
  for (const x of [-0.24, 0.24]) p.ball(trim, x, -0.1, 0.13);
};
const steam = (p: Pen, x: number, y: number, size: number) => { for (const [dx, dy, r] of [[0, 0, 0.09], [-0.16, -0.14, 0.13], [-0.4, -0.24, 0.17], [-0.7, -0.26, 0.12]]) p.ball(p.look.pale, x + dx * size, y + dy * size, r * size, r * size * 0.86, 0, p.rim * 0.8); };

// scheme-mode: semantic — leaves are green tints, tracks sand and ink, trains and clothes take the foreground colours
export const fernLeafRailways: PatternGenerator = {
  name: 'fern-leaf-railways',
  displayName: 'Fern Leaf Railways',
  description:
    'A railway laid like a fern: side lines leave the main line, smaller ones leave those, and the trains get smaller with every switch until an ant pulls the last one. A guard waves with a grain of pollen, and the timetable is a spiral at the tip.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const leafSize = getParam(options, paramDefs, 'leafSize');
    const branching = getParam(options, paramDefs, 'branching');
    const trains = getParam(options, paramDefs, 'trains');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.15 * leafSize, 58);
    const tint: Tint = (hue, level) => near(look, hue, level);
    const [slideX, slideY, turnGreen, turnDye, turnLoad] = rolls(forkRand(rand), 5);
    const frondAt = forkPlaces(rand);
    const lineAt = forkPlaces(rand);
    const airAt = forkPlaces(rand);

    const frame = enterVisibleFrame(ctx, options);
    const air = night ? lerpColor(ink, tint(230, 0.36), 0.24) : lerpColor(pale, tint(45, 0.84), single ? 0 : 0.24);
    ctx.fillStyle = air;
    ctx.fillRect(-1, -1, frame.width + 2, frame.height + 2);
    ctx.translate(frame.width / 2, frame.height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.016);
    const [halfX, halfY] = [frame.width / 2 / unit, frame.height / 2 / unit];

    const greens = night ? [tint(140, 0.42), tint(165, 0.46), tint(100, 0.5)] : [tint(140, single ? 0.5 : 0.4), tint(165, single ? 0.62 : 0.5), tint(105, single ? 0.56 : 0.56)];
    const dyes = [tint(4, 0.52), tint(215, 0.42), tint(45, 0.74), tint(290, 0.48), tint(345, 0.64)];
    const bed = night ? lerpColor(pale, tint(35, 0.6), 0.4) : lerpColor(pale, tint(38, 0.78), 0.4);
    const wood = tint(26, 0.4);
    const rail = ink;
    const brass = tint(45, 0.76);

    const [stepX, stepY] = [LONG + 0.95, 2.62];
    interface Frond { x: number; y: number; mirror: boolean; tilt: number; bow: number; id: number; row: number; green: string; own: Rand }
    const fronds: Frond[] = [];
    for (let row = Math.floor(-halfY / stepY) - 1; row <= halfY / stepY + 1; row++) for (let id = Math.floor(-halfX / stepX) - 2; id <= halfX / stepX + 1; id++) {
      const own = frondAt(id, row);
      const [dx, dy, tilt, bow] = rolls(own, 4);
      const mirror = wrapIndex(row, 2) === 1;
      const x = (id + slideX + wrapIndex(row, 2) * 0.5 + (dx - 0.5) * 0.04) * stepX;
      const y = (row + 0.15 + slideY * 0.7 + (dy - 0.5) * 0.06) * stepY + 0.4;
      if (y < -halfY - 2.2 || y > halfY + 2.4 || x > halfX + 1.4 || x + LONG < -halfX - 1.4) continue;
      fronds.push({ x: mirror ? x + LONG : x, y, mirror, tilt: (tilt - 0.5) * 0.09, bow: mix(0.4, 0.75, bow), id, row, green: greens[wrapIndex(id * 2 + row + Math.floor(turnGreen * 3), 3)], own: forkRand(own) });
    }

    // ── Pollen in the air
    for (let i = Math.floor(-halfX / 0.8) - 1; i <= halfX / 0.8 + 1; i++) for (let j = Math.floor(-halfY / 0.8) - 1; j <= halfY / 0.8 + 1; j++) {
      const [dx, dy, r] = rolls(airAt(i, j), 3);
      pen.disc(night ? withAlpha(brass, 0.6) : light(look, brass, 0.2), (i + dx) * 0.8, (j + dy) * 0.8, 0.02 + r * 0.03);
    }

    const spineOf = ({ bow }: Frond): Line => (t) => [t * LONG * 0.93, -Math.sin(Math.PI * t * 0.9) * bow + t * 0.1];
    /** One side line of every order: where it leaves, its length and how it bends */
    const branch = (line: Line, t: number, side: number, long: number, spread: number): Line => {
      const { at: [x, y], angle } = spot(line, t);
      const a = angle + side * spread;
      const [ux, uy] = [Math.cos(a), Math.sin(a)];
      const [fx, fy] = [Math.cos(angle), Math.sin(angle)];
      return (q) => [x + (ux * q + fx * q * q * 0.3) * long, y + (uy * q + fy * q * q * 0.3) * long];
    };
    const pairs = 5 + Math.round(branching * 5);
    // Leaflets of a few pixels: fewer, and wider for it
    const plain = unit < 45;
    const twigs = Math.ceil((3 + Math.round(branching * 4)) * (plain ? 0.6 : 1));
    const reach = (t: number) => 1.86 * Math.min(1, 0.62 + t * 2.2) * (1 - t) ** 0.72 + 0.12;

    const later: (() => void)[] = [];
    for (const frond of fronds) {
      const spine = spineOf(frond);
      const { green, own } = frond;
      const seedLine = Math.floor(own() * 9973);
      const leafTones = [green, light(look, green, 0.17), deep(look, green, 0.16)];
      const lines = Array.from({ length: pairs * 2 }, (_, k) => {
        const side = k % 2 ? 1 : -1;
        const t = 0.07 + ((k >> 1) + (k % 2) * 0.5) / pairs * 0.86;
        return { k, side, t, line: branch(spine, t, side, reach(t), 1.08 - t * 0.12), long: reach(t) };
      });
      const lean = frond.tilt * (frond.mirror ? -1 : 1);
      /** Whether a circle on the leaf touches the picture */
      const seen = ([x, y]: Dot, r: number) => {
        const across = frond.mirror ? -x : x;
        const [px, py] = [frond.x + across * Math.cos(lean) - y * Math.sin(lean), frond.y + across * Math.sin(lean) + y * Math.cos(lean)];
        return Math.abs(px) < halfX + r && Math.abs(py) < halfY + r;
      };
      const stand = (p: Pen) => {
        // Leaflets are fields, each on the smallest of the lines
        for (const { k, line, long } of lines) {
          if (!seen(line(0.5), long)) continue;
          for (let m = twigs * 2 - 1; m >= 0; m--) {
            const side = m % 2 ? 1 : -1;
            const q = 0.16 + ((m >> 1) + (m % 2) * 0.4) / twigs * 0.76;
            const twig = branch(line, q, side, (long * 0.36 * (1 - q * 0.72) * 7) / (twigs + 3.4) + 0.05, 1.1);
            const base = spot(twig, 0.02);
            const size = Math.hypot(twig(1)[0] - twig(0)[0], twig(1)[1] - twig(0)[1]);
            if (!seen(base.at, size * 1.3)) continue;
            const wide = Math.min(size * 0.42, (long * 0.36) / twigs + 0.02);
            const tone = leafTones[(k + m) % 3];
            p.at(base.at[0], base.at[1], 1, (f) => {
              // Three pairs of lobes make the last level
              f.form(tone, (c) => {
                c.moveTo(0, 0);
                if (plain) {
                  c.quadraticCurveTo(size * 0.4, -wide * 1.9, size * 1.1, 0);
                  c.quadraticCurveTo(size * 0.4, wide * 1.9, 0, 0);
                  return;
                }
                for (const [a, w] of [[0.3, 1], [0.6, 0.86], [0.86, 0.62]]) c.quadraticCurveTo(size * (a - 0.24), -wide * w * 1.5, size * a, -wide * w * 0.72);
                c.quadraticCurveTo(size * 1.14, -wide * 0.3, size * 1.14, 0);
                c.quadraticCurveTo(size * 1.14, wide * 0.3, size * 0.86, wide * 0.45);
                for (const [a, w] of [[0.6, 0.86], [0.3, 1], [0, 0]]) c.quadraticCurveTo(size * (a + 0.06), wide * Math.max(w, 0.9) * 1.5, size * a, wide * w * 0.72);
                c.closePath();
              }, 0.011);
              const furrow = light(look, tone, 0.34);
              const fine = unit * size > 12;
              if (fine) f.stroke(furrow, 0.014, (c) => {
                for (const a of [0.22, 0.46, 0.7]) for (const s of [-1, 1]) {
                  c.moveTo(size * a, 0);
                  c.lineTo(size * (a + 0.14), s * wide * 0.8);
                }
              });
              f.line(bed, 0.034, [0, 0], [size * 0.94, 0]);
              if (fine) f.stroke(wood, 0.012, (c) => {
                for (let n = 1; n < 6; n++) {
                  c.moveTo(size * n * 0.16, -0.03);
                  c.lineTo(size * n * 0.16, 0.03);
                }
              });
            }, base.angle);
          }
        }
        for (const { line, long } of lines) if (seen(line(0.5), long * 0.7 + 0.15)) track(p, line, 0, 1, 0.088, bed, wood, rail, Math.round(long * 11));
        track(p, spine, 0, 1, 0.2, bed, wood, rail, 54);
        // The tip rolls up: the timetable
        const [end, before] = [spine(1), spine(0.98)];
        const heading = Math.atan2(end[1] - before[1], end[0] - before[0]);
        const curl: Line = (t) => { const r = 0.46 * (1 - t * 0.6); const a = heading + Math.PI / 2 - t * TAU * 1.4; return [end[0] + Math.cos(heading - Math.PI / 2) * 0.46 + Math.cos(a) * r, end[1] + Math.sin(heading - Math.PI / 2) * 0.46 + Math.sin(a) * r]; };
        const hub: Dot = [end[0] + Math.cos(heading - Math.PI / 2) * 0.46, end[1] + Math.sin(heading - Math.PI / 2) * 0.46];
        if (!seen(hub, 0.75)) return;
        p.ball(green, hub[0], hub[1], 0.6);
        track(p, curl, 0, 1, 0.11, bed, wood, rail, 26);
        p.ball(pale, hub[0], hub[1], 0.15, 0.15, 0, 0.02);
        for (let n = 0; n < 8; n++) p.disc(ink, ...polar(0.115, (n / 8) * TAU, ...hub), 0.011);
        p.line(ink, 0.022, polar(0.09, -1.9, ...hub), hub, polar(0.07, 0.5, ...hub));
      };
      pen.at(frond.x, frond.y, 1, stand, lean, frond.mirror);

      const ride = (p: Pen) => {
        const [showMain, start, show2] = rolls(lineAt(seedLine, 1), 3);
        const crew = forkRand(lineAt(seedLine, 2));
        const guest = (change: Partial<Wear> = {}) => ({ ...wearOf(look, crew, green), ...change });
        const dye = Math.floor(turnDye * 5) + frond.id + frond.row * 2;
        const color = (n: number) => dyes[wrapIndex(dye + n, 5)];
        const place = (line: Line, t: number, size: number, lift: number, draw: (q: Pen) => void) => {
          const { at: [x, y], angle } = spot(line, t);
          p.at(x + Math.sin(angle) * lift, y - Math.cos(angle) * lift, size, draw, angle);
        };
        const lead = mix(0.52, 0.8, start);
        const main = showMain < 0.4 + trains * 0.6;
        // The smallest: an ant pulls one wagon over the last leaf
        for (const { k, line, long, t } of lines) {
          const [show, at, hue, kind, folk] = rolls(lineAt(seedLine, 10 + k), 5);
          const who = forkRand(lineAt(seedLine, 100 + k));
          if (long < 0.85) continue;
          const inside = seen(line(0.5), long + 0.8);
          if (inside && show < trains * 0.4) {
            const head = mix(0.52, 0.86, at);
            const s = 0.3;
            for (let n = 2; n >= 0; n--) place(line, head - (n * 0.31) / long, s, 0.06, (q) => small(q, dyes[wrapIndex(Math.floor(hue * 5) + (n ? 2 : 0), 5)], n ? ink : pale, !n));
            const { at: [x, y] } = spot(line, head);
            steam(p, x - 0.02, y - 0.36, 0.55);
          } else if (inside && show < trains * 0.75) {
            const twig = branch(line, 0.42, kind < 0.5 ? -1 : 1, long * 0.36, 1.1);
            place(twig, 0.85, 0.2, 0.02, (q) => ant(q, night ? tint(20, 0.3) : ink, { hands: [[-0.2, -0.36], [-0.24, -0.34]] }));
            place(twig, 0.3, 0.17, 0.02, (q) => { small(q, dyes[Math.floor(hue * 5)], pale, false); q.line(ink, 0.05, [0.4, -0.3], [1.3, -0.4]); });
          }
          // Travellers wait beside the main line
          if (t > 0.1 && t < 0.86 && folk < 0.34 && k % 2 === 0 && Math.abs(t - lead + 0.16) > 0.34) later.push(() => pen.at(frond.x, frond.y, 1, (outer) => {
            const [x, y] = spine(t + 0.035);
            if (!seen([x, y - 0.5], 1)) return;
            const wear = { ...wearOf(look, who, green), child: false };
            outer.at(x, y - 0.16, 0.8, (q) => {
              q.box(bed, -0.42, -0.02, 0.84, 0.08, 0.01);
              if (kind < 0.34) { // The guard has a grain of pollen
                drawPerson(q, { ...wear, cut: 'trousers', top: tint(215, 0.34), low: tint(215, 0.28), trim: brass, cloth: 0 }, posed({ hands: [[-0.14, -0.48], [0.24, -0.92]], arms: [1, 1] }), { mood: 'open', hat: (h) => { h.form(tint(4, 0.5), (c) => { c.moveTo(-0.98, -0.36); c.lineTo(-1.04, -1.12); c.lineTo(1.04, -1.12); c.lineTo(0.98, -0.36); c.closePath(); }); h.line(ink, 0.2, [-0.98, -0.36], [1.24, -0.32]); }, held: [null, (h) => { h.line(wood, 0.024, [0, 0.06], [0.04, -0.2]); h.ball(brass, 0.05, -0.28, 0.1); for (let n = 0; n < 7; n++) h.disc(brass, ...polar(0.11, (n / 7) * TAU, 0.05, -0.28), 0.024); }] });
              } else if (kind < 0.67) {
                drawPerson(q, wear, posed({ hands: [[-0.17, -0.42], [0.18, -0.42]] }), { mood: 'smile' });
                q.box(dyes[Math.floor(hue * 5)], 0.18, -0.34, 0.26, 0.32, 0.03);
                q.line(ink, 0.024, [0.25, -0.34], [0.25, -0.4], [0.37, -0.4], [0.37, -0.34]);
              } else {
                q.at(-0.14, 0, 1, (a) => drawPerson(a, wear, posed({ hands: [[-0.16, -0.5], [0.2, -0.94]], arms: [1, 1] }), { mood: 'laugh' }));
                q.at(0.26, 0, 0.66, (a) => drawPerson(a, young(look, wearOf(look, who, green)), posed({ hands: [[-0.16, -0.96], [0.16, -0.96]], arms: [-1, 1] }), { mood: 'open' }));
              }
            });
          }, lean, frond.mirror));
        }
        if (!main) return;
        const size = 0.78;
        const cars = 3 + (show2 < trains ? 1 : 0);
        for (let n = cars; n >= 1; n--) if (seen(spine(lead - (n * 1.06 * size) / (LONG * 0.95)), 1.2)) place(spine, lead - (n * 1.06 * size) / (LONG * 0.95), size, 0.12, (q) => wagon(q, color(n), n % 2 ? pale : brass, (r) => {
          const kind = wrapIndex(n + frond.id * 2 + frond.row + Math.floor(turnLoad * 5), 5);
          const sits = (x: number, change: Partial<Pose> = {}, mood: Mood = 'smile', wear = guest({ child: false })) => r.at(x, -0.16, 0.86, (a) => drawPerson(a, wear, { ...posed({ hands: [[-0.12, -0.42], [0.14, -0.4]] }), hip: [0, -0.2], neck: [0, -0.5], feet: [[-0.05, 0], [0.05, 0]], ...change }, { mood }));
          if (kind === 0) { sits(-0.22, { hands: [[-0.14, -0.4], [0.18, -0.72]], arms: [1, 1] }, 'laugh'); sits(0.2, {}, 'smile'); }
          else if (kind === 1) { r.at(-0.2, -0.4, 0.74, (a) => sittingCat(a, tint(30, 0.62), pale)); sits(0.2, {}, 'closed'); }
          else if (kind === 2) for (const [x, y, k] of [[-0.24, -0.58, 0], [0.02, -0.6, 1], [0.26, -0.58, 2], [-0.1, -0.78, 1], [0.14, -0.79, 0]]) { r.ball(brass, x, y, 0.16); for (let m = 0; m < 5; m++) r.disc(deep(look, brass, 0.3), ...polar(0.1, (m / 5) * TAU + k, x, y), 0.018); }
          else if (kind === 3) { r.at(-0.18, -0.36, 0.62, (a) => frog(a, tint(120, 0.6), pale)); r.at(0.22, -0.36, 0.6, (a) => mouse(a, tint(30, 0.6), { dress: dyes[wrapIndex(dye + n + 2, 5)] })); }
          else { sits(-0.2, {}, 'open', young(look, guest())); sits(0.22, { hands: [[-0.14, -0.7], [0.16, -0.72]], arms: [-1, 1] }, 'laugh', young(look, guest())); }
        }));
        if (!seen(spine(lead), 2.6)) return;
        const driver = guest({ child: false });
        place(spine, lead, size, 0.12, (q) => engine(q, color(0), wrapIndex(dye, 5) === 2 ? tint(4, 0.5) : brass, brass, (d) => drawPerson(d, driver, posed({}), { mood: 'smile', hat: (h) => { h.box(tint(215, 0.34), -0.9, -1.2, 1.8, 0.7, 0.2); h.line(tint(215, 0.34), 0.2, [-0.9, -0.5], [1.3, -0.46]); } })));
        const { at: [ex, ey], angle } = spot(spine, lead);
        const chimney = [ex + 0.38 * size * Math.cos(angle) + 1.05 * size * Math.sin(angle), ey - 0.12 - 1.05 * size * Math.cos(angle) + 0.38 * size * Math.sin(angle)];
        steam(p, chimney[0], chimney[1] - 0.06, 1.25);
      };
      later.push(() => pen.at(frond.x, frond.y, 1, ride, lean, frond.mirror));
    }
    // Trains push their travellers onto the list while it runs, so count again each time
    for (let n = 0; n < later.length; n++) later[n]();
    ctx.restore();
  },
};
