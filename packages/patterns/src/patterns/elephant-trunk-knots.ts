import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'trunkSize', label: 'Trunk Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tangle', label: 'Tangle', min: 0.1, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'herd', label: 'Herd', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

type Tint = (hue: number, level: number) => string;
interface Dress {
  skin: string;
  cloth: string;
  trim: string;
  third: string;
  weave: number;
  old: boolean;
}

/** A woven cloth, with a border along the edge of the shape */
const woven = (p: Pen, { cloth, trim, third, weave }: Dress, trace: (c: Ctx) => void, [x0, y0, x1, y1]: readonly [number, number, number, number]) => {
  p.form(cloth, trace);
  p.clip(trace, () => {
    const [w, h] = [x1 - x0, y1 - y0];
    if (weave === 0) for (let k = 0; k < 5; k++) for (let i = 0; i < 6; i++) p.facet(k % 2 ? trim : third, [x0 + (i / 6) * w, y0 + ((k + 0.8) / 5) * h], [x0 + ((i + 1) / 6) * w, y0 + ((k + 0.8) / 5) * h], [x0 + ((i + 0.5) / 6) * w, y0 + ((k + 0.1) / 5) * h]);
    if (weave === 1) for (let k = 0; k < 4; k++) for (let i = 0; i < 5; i++) { const [x, y] = [x0 + ((i + 0.5 + (k % 2) * 0.5) / 5) * w, y0 + ((k + 0.5) / 4) * h]; p.disc(trim, x, y, w * 0.075); p.disc(third, x, y, w * 0.036); }
    if (weave === 2) for (let k = 0; k < 6; k++) p.flat(k % 2 ? trim : third, x0, y0 + ((k + 0.15) / 6) * h, w, (h / 6) * 0.45);
    if (weave === 3) for (let k = 0; k < 4; k++) p.line(k % 2 ? trim : third, h * 0.085, ...Array.from({ length: 9 }, (_, i): Dot => [x0 + (i / 8) * w, y0 + ((k + (i % 2 ? 0.75 : 0.2)) / 4) * h]));
    p.stroke(trim, 0.13, trace);
    p.stroke(cloth, 0.05, trace);
  });
};

/** Faces us. The trunk begins at the origin and is drawn elsewhere. */
function fromFront(p: Pen, dress: Dress, tint: Tint) {
  const { look } = p;
  const { skin } = dress;
  const shade = deep(look, skin, 0.24);
  for (const s of [-1, 1]) { p.limb(shade, [[s * 0.42, -0.3], [s * 0.44, 0.42]], [0.24, 0.21]); for (const k of [-0.1, 0.02, 0.14]) p.ball(look.pale, s * 0.44 + k - 0.02, 0.57, 0.05, 0.045, 0, 0.01); }
  p.ball(shade, 0, -0.72, 0.84, 0.86);
  const back = (c: Ctx) => { c.moveTo(-0.86, -0.5); c.bezierCurveTo(-0.86, -1.95, 0.86, -1.95, 0.86, -0.5); c.closePath(); };
  woven(p, dress, back, [-0.9, -1.62, 0.9, -0.4]);
  for (const s of [-1, 1]) {
    p.blob(skin, [[s * 0.3, -0.95], [s * 0.72, -1.14], [s * 1.02, -0.84], [s * 0.96, -0.3], [s * 0.7, 0.04], [s * 0.42, -0.16]]);
    p.blob(lerpColor(skin, tint(350, 0.7), 0.4), [[s * 0.44, -0.8], [s * 0.7, -0.94], [s * 0.86, -0.72], [s * 0.8, -0.36], [s * 0.64, -0.14], [s * 0.48, -0.3]], 0);
    p.arc(tint(45, 0.76), 0.035, s * 0.76, 0.06, 0.07, 0, TAU);
  }
}
/** Head, over the ears; the root of the trunk comes later */
function face(p: Pen, dress: Dress, tint: Tint, mood: 'smile' | 'closed' | 'worried') {
  const { look } = p;
  const { skin } = dress;
  p.blob(skin, [[0, -1.12], [0.34, -1.06], [0.47, -0.66], [0.36, -0.16], [0.2, 0.12], [-0.2, 0.12], [-0.36, -0.16], [-0.47, -0.66], [-0.34, -1.06]]);
  const cap = (c: Ctx) => { c.moveTo(-0.44, -0.86); c.bezierCurveTo(-0.3, -1.2, 0.3, -1.2, 0.44, -0.86); c.lineTo(0.2, -0.76); c.lineTo(0, -0.5); c.lineTo(-0.2, -0.76); c.closePath(); };
  woven(p, { ...dress, weave: 2 }, cap, [-0.4, -1.15, 0.4, -0.5]);
  p.ball(tint(45, 0.76), 0, -0.47, 0.055);
  const line = distinct(skin, [look.ink, look.pale], 60);
  for (const s of [-1, 1]) {
    if (mood === 'closed') p.arc(line, 0.03, s * 0.25, -0.44, 0.075, 0.08 * Math.PI, 0.92 * Math.PI);
    else p.disc(line, s * 0.25, -0.42, 0.04, 0.052);
    if (mood === 'worried') p.line(line, 0.026, [s * 0.17, -0.58], [s * 0.32, -0.52]);
    if (dress.old) { p.limb(look.pale, [[s * 0.16, -0.55], [s * 0.34, -0.56]], [0.028, 0.02], 0.008); for (const k of [0, 1]) p.arc(withAlpha(line, 0.6), 0.016, s * 0.25, -0.42, 0.13 + k * 0.05, 0.2 * Math.PI, 0.8 * Math.PI); }
    p.disc(withAlpha(tint(6, 0.6), look.single ? 0 : 0.35), s * 0.3, -0.24, 0.07, 0.05);
  }
}
const mouth = (p: Pen, dress: Dress, mood: string) => {
  const line = distinct(dress.skin, [p.look.ink, p.look.pale], 60);
  for (const s of [-1, 1]) {
    p.limb(p.look.pale, [[s * 0.23, -0.06], [s * 0.34, 0.12], [s * 0.4, 0.3]], [0.05, 0.042, 0.012]);
    if (mood === 'worried') p.arc(line, 0.024, s * 0.24, -0.06, 0.07, 1.1 * Math.PI, 1.9 * Math.PI);
    else p.arc(line, 0.024, s * 0.26, -0.15, 0.08, 0.1 * Math.PI, 0.9 * Math.PI);
  }
};

/** Seen from above, the head is up and the trunk begins at the origin */
function fromAbove(p: Pen, dress: Dress, tint: Tint) {
  const { look } = p;
  const { skin } = dress;
  p.disc(withAlpha(look.ink, 0.2), 0.12, 1.28, 0.78, 0.98);
  for (const [x, y] of [[-0.6, 0.86], [0.6, 0.86], [-0.6, 1.72], [0.6, 1.72]]) p.ball(deep(look, skin, 0.24), x, y, 0.2, 0.24);
  p.curve(look.ink, 0.085, [[0, 2.0], [0.1, 2.24], [-0.04, 2.42]]);
  p.curve(skin, 0.055, [[0, 2.0], [0.1, 2.24], [-0.04, 2.42]]);
  p.ball(skin, 0, 1.28, 0.7, 0.86);
  const rug = (c: Ctx) => c.roundRect(-0.6, 0.78, 1.2, 0.98, 0.14);
  woven(p, dress, rug, [-0.6, 0.78, 0.6, 1.76]);
  for (const x of [-0.6, 0.6]) for (const y of [0.92, 1.1, 1.28, 1.46, 1.64]) p.disc(tint(45, 0.76), x, y, 0.04);
  for (const s of [-1, 1]) {
    p.blob(skin, [[s * 0.24, 0.3], [s * 0.6, 0.12], [s * 0.98, 0.3], [s * 0.96, 0.66], [s * 0.6, 0.8], [s * 0.26, 0.66]]);
    p.curve(deep(look, skin, 0.24), 0.026, [[s * 0.42, 0.36], [s * 0.72, 0.34], [s * 0.8, 0.54]]);
  }
}
const headAbove = (p: Pen, dress: Dress) => {
  const { look } = p;
  for (const s of [-1, 1]) p.limb(look.pale, [[s * 0.18, 0.2], [s * 0.3, 0.0], [s * 0.3, -0.18]], [0.05, 0.042, 0.012]);
  p.blob(dress.skin, [[0, -0.02], [0.18, 0.06], [0.36, 0.34], [0.32, 0.68], [0, 0.82], [-0.32, 0.68], [-0.36, 0.34], [-0.18, 0.06]]);
  const cap = (c: Ctx) => { c.moveTo(-0.27, 0.7); c.lineTo(0, 0.22); c.lineTo(0.27, 0.7); c.closePath(); };
  woven(p, { ...dress, weave: 2 }, cap, [-0.3, 0.2, 0.3, 0.75]);
  const line = distinct(dress.skin, [look.ink, look.pale], 60);
  for (const s of [-1, 1]) p.disc(line, s * 0.25, 0.27, 0.032, 0.04);
};

/** From the side, looks to the right; the trunk reaches for `end` */
function calf(p: Pen, dress: Dress, tint: Tint, end: Dot) {
  const { look } = p;
  const { skin } = dress;
  p.curve(skin, 0.035, [[-0.5, -0.5], [-0.62, -0.4], [-0.6, -0.24]]);
  for (const [x, foot, back] of [[-0.3, -0.4, 1], [0.16, 0.0, 1], [-0.2, -0.28, 0], [0.26, 0.1, 0]]) p.limb(back ? deep(look, skin, 0.24) : skin, [[x, -0.34], [foot, -0.05]], [0.11, 0.095]);
  p.blob(skin, [[-0.52, -0.5], [-0.26, -0.76], [0.16, -0.74], [0.34, -0.5], [0.3, -0.24], [-0.1, -0.2], [-0.46, -0.26]]);
  const rug = (c: Ctx) => { c.moveTo(-0.3, -0.77); c.quadraticCurveTo(-0.06, -0.82, 0.14, -0.77); c.lineTo(0.14, -0.4); c.lineTo(-0.3, -0.4); c.closePath(); };
  woven(p, { ...dress, weave: 2 }, rug, [-0.3, -0.8, 0.14, -0.4]);
  p.limb(skin, [[0.5, -0.62], [0.68, -0.5], [mix(0.7, end[0], 0.6), mix(-0.44, end[1], 0.5) + 0.06], end], [0.12, 0.085, 0.065, 0.05]);
  p.ball(skin, 0.4, -0.76, 0.27, 0.26);
  p.blob(skin, [[0.3, -0.94], [0.14, -1.0], [0.02, -0.78], [0.1, -0.5], [0.3, -0.56]]);
  p.blob(lerpColor(skin, tint(350, 0.7), 0.4), [[0.25, -0.86], [0.15, -0.88], [0.09, -0.74], [0.15, -0.6], [0.26, -0.64]], 0);
  const line = distinct(skin, [look.ink, look.pale], 60);
  p.arc(line, 0.024, 0.5, -0.8, 0.045, 1.1 * Math.PI, 1.9 * Math.PI);
  p.arc(line, 0.022, 0.46, -0.6, 0.06, 0.1, 2);
}

function bird(p: Pen, body: string, wing: string, upset = false) {
  const { look } = p;
  p.poly(wing, [[-0.3, -0.14], [-0.66, -0.22], [-0.6, -0.04]]);
  p.blob(body, [[-0.36, -0.14], [-0.1, -0.32], [0.12, -0.46], [0.32, -0.42], [0.36, -0.24], [0.2, 0.02], [-0.12, 0.05]]);
  p.blob(wing, [[-0.34, -0.12], [-0.06, -0.24], [0.1, -0.12], [-0.06, 0.0]]);
  p.poly(near(look, 38, 0.66), [[0.34, -0.38], [0.52, -0.31], [0.35, -0.26]]);
  p.disc(look.ink, 0.22, -0.34, 0.032);
  if (upset) for (const [x, y] of [[0.1, -0.66], [0.26, -0.7], [0.42, -0.62]]) p.line(look.pale, 0.035, [x, y], [x + (x - 0.26) * 0.7, y - 0.13]);
}

/** How a trunk may run: sideways and down, from the root to the tip. Every bend is wider than the trunk. */
const FORMS: readonly (readonly Dot[])[] = [
  [[0, 0], [0, 0.35], [0.12, 0.82], [0.6, 1.3], [1.25, 1.36], [1.66, 0.98], [1.4, 0.52], [0.86, 0.56], [0.62, 1.05], [0.86, 1.62], [1.5, 1.92], [2.15, 1.74], [2.45, 1.25]],
  [[0, 0], [0, 0.4], [0.28, 0.95], [0.95, 1.32], [1.62, 1.08], [2.14, 0.64], [2.78, 0.72], [3.02, 1.28], [2.6, 1.74], [2.0, 1.6], [1.72, 1.1]],
  [[0, 0], [0, 0.4], [-0.08, 1.0], [0.32, 1.62], [1.0, 1.76], [1.46, 1.32], [1.18, 0.78], [0.55, 0.82], [0.1, 1.32], [-0.42, 1.78], [-1.06, 1.72], [-1.34, 1.2]],
  [[0, 0], [0.02, 0.4], [0.4, 0.86], [1.1, 0.86], [1.7, 1.12], [1.78, 1.7], [1.24, 1.98], [0.74, 1.62], [0.86, 1.06], [1.4, 0.56], [2.05, 0.5], [2.5, 0.88]],
];
/** A place on a smooth line through the dots */
const along = (dots: readonly Dot[], t: number): Dot => {
  const at = Math.min(0.9999, Math.max(0, t)) * (dots.length - 1);
  const k = Math.floor(at);
  const q = at - k;
  const [a, b, c, d] = [dots[Math.max(0, k - 1)], dots[k], dots[k + 1], dots[Math.min(dots.length - 1, k + 2)]];
  const mixed = (i: 0 | 1) => 0.5 * (2 * b[i] + (c[i] - a[i]) * q + (2 * a[i] - 5 * b[i] + 4 * c[i] - d[i]) * q * q + (3 * b[i] - a[i] - 3 * c[i] + d[i]) * q ** 3);
  return [mixed(0), mixed(1)];
};

// scheme-mode: semantic — each elephant has its own grey, cloths take the foreground colours, the ground is a sand tint
export const elephantTrunkKnots: PatternGenerator = {
  name: 'elephant-trunk-knots',
  displayName: 'Elephant Trunk Knots',
  description:
    'Elephants in patterned cloths have greeted each other with their trunks, and now nobody can go: long bands with fine folds go over and under in true knots, with a bird in a bow, a calf at the wrong end and a trunk that has stolen a hat.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const trunkSize = getParam(options, paramDefs, 'trunkSize');
    const tangle = getParam(options, paramDefs, 'tangle');
    const herd = getParam(options, paramDefs, 'herd');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.158, 58);
    const tint: Tint = (hue, level) => near(look, hue, level);
    const [slide, turnSkin, turnCloth, turnTip] = rolls(forkRand(rand), 4);
    const beastAt = forkPlaces(rand);
    const groundAt = forkPlaces(rand);

    const frame = enterVisibleFrame(ctx, options);
    const ground = night ? lerpColor(ink, tint(25, 0.45), 0.42) : lerpColor(pale, tint(38, 0.74), single ? 0.12 : 0.6);
    const clearing = night ? lerpColor(ink, tint(25, 0.45), 0.24) : lerpColor(pale, tint(38, 0.78), single ? 0 : 0.22);
    ctx.fillStyle = ground;
    ctx.fillRect(-1, -1, frame.width + 2, frame.height + 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.017);
    const [wide, high] = [frame.width / unit, frame.height / unit];

    const steps = night ? [0.6, 0.72, 0.5, 0.8] : [0.5, 0.62, 0.4, 0.72];
    const greys = [215, 260, 25, 190, 345].map((hue, k) => lerpColor(lerpColor(ink, pale, steps[k % 4]), tint(hue, steps[k % 4]), single ? 0.2 : 0.62));
    const dyes = [tint(4, 0.52), tint(45, 0.74), tint(215, 0.4), tint(290, 0.46), tint(150, 0.42)];

    const bands = Math.max(1, Math.round(high / 6.3));
    const tall = high / bands;
    const gap = 2.06;
    const many = Math.ceil(wide / gap) + 2;
    interface Strand { dots: Dot[]; half: number[]; dress: Dress; box: readonly [number, number, number, number]; root: Dot; up: boolean; id: number; mood: 'smile' | 'closed' | 'worried'; }

    for (let band = 0; band < bands; band++) {
      const y0 = band * tall;
      const [top, bottom] = [y0 + tall * 0.29, y0 + tall * 0.7];
      const zone = bottom - top;
      // ── Trodden ground, dust and grass
      pen.form(clearing, (c) => { c.moveTo(-1, top + 0.3); for (let x = -1; x < wide + 1; x += 1.6) c.quadraticCurveTo(x + 0.8, top - 0.1, x + 1.6, top + 0.3); c.lineTo(wide + 2, bottom + 0.2); for (let x = wide + 2; x > -2; x -= 1.6) c.quadraticCurveTo(x - 0.8, bottom + 0.5, x - 1.6, bottom + 0.1); c.closePath(); }, 0);
      for (let i = 0; i < wide / 0.7 + 1; i++) for (let j = 0; j < 9; j++) {
        const [show, dx, dy, kind] = rolls(groundAt(i, band * 20 + j), 4);
        if (show > 0.5) continue;
        const [x, y] = [(i + dx) * 0.7, y0 + ((j + dy) / 9) * tall];
        if (kind < 0.5) for (const s of [-1, 0, 1]) pen.line(tint(90, night ? 0.44 : 0.5), 0.026, [x, y], [x + s * 0.07, y - 0.13]);
        else if (kind < 0.8) pen.disc(withAlpha(ink, 0.14), x, y, 0.06, 0.035);
        else for (const s of [0, 0.12, 0.26]) pen.ball(withAlpha(pale, night ? 0.24 : 0.7), x + s, y, 0.09 - s * 0.1, 0.07 - s * 0.08, 0, 0);
      }

      const strands: Strand[] = [];
      for (const up of [false, true]) for (let k = -1; k < many; k++) {
        const own = beastAt(k, band * 2 + (up ? 1 : 0));
        const [show, dx, dirRoll, reach, turns, level, phase, moodRoll] = rolls(own, 8);
        const x = (k + slide + (up ? 0.5 : 0) + (dx - 0.5) * 0.12) * gap;
        if (x < -1.6 || x > wide + 1.6) continue;
        const skip = show > 0.58 + herd * 0.5;
        if (skip) continue;
        const dress: Dress = {
          skin: greys[wrapIndex(k * 2 + (up ? 1 : 0) + band + Math.floor(turnSkin * 5), 5)],
          cloth: dyes[wrapIndex(k * 2 + (up ? 3 : 0) + band + Math.floor(turnCloth * 5), 5)],
          trim: pale,
          third: dyes[wrapIndex(k * 2 + (up ? 3 : 0) + band + 2 + Math.floor(turnCloth * 5), 5)],
          weave: wrapIndex(k * 3 + (up ? 2 : 0) + band, 4),
          old: wrapIndex(k * 2 + (up ? 1 : 0) + band * 3 + Math.floor(turnSkin * 7), 7) === 2,
        };
        const s = (wrapIndex(band + (up ? 1 : 0), 2) ? 1 : -1) * (turnCloth < 0.5 ? 1 : -1) * (dirRoll < 0.92 ? 1 : -1);
        const form = FORMS[wrapIndex(Math.floor(turnTip * FORMS.length) + band + (up ? 2 : 0) + (phase < 0.2 ? 1 : 0), FORMS.length)];
        const [stretch, depth] = [mix(0.92, 1.12, reach) * gap * 0.49, (zone / 2.58) * mix(0.92, 1.06, level)];
        const count = 90;
        const far = Math.min(1, mix(0.32, 1.12, tangle) * mix(0.9, 1.08, turns));
        const dots = Array.from({ length: count + 1 }, (_, n): Dot => {
          const [u, v] = along(form, (n / count) * far);
          return [x + u * s * stretch, up ? bottom - v * depth : top + v * depth];
        });
        const half = dots.map((_, n) => mix(0.2, 0.095, (n / count) ** 0.8) * trunkSize);
        const xs = dots.map((d) => d[0]);
        const ys = dots.map((d) => d[1]);
        strands.push({ dots, half, dress, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], root: [x, up ? bottom : top], up, id: k, mood: dress.old ? 'closed' : moodRoll < 0.45 ? 'worried' : 'smile' });
      }

      strands.sort((p, q) => p.root[0] - q.root[0]);
      for (const { root, up, dress, mood } of strands) {
        if (up) pen.at(root[0], root[1], 1, (p) => fromAbove(p, dress, tint));
        else pen.at(root[0], root[1], 1, (p) => { fromFront(p, dress, tint); face(p, dress, tint, mood); });
      }

      // ── Trunks: draw them all, find where they meet, then lift every second one over the other
      const lay = ({ dots, half, dress }: Strand, a: number, b: number) => {
        const [lo, hi] = [Math.max(0, a), Math.min(dots.length - 1, b)];
        const part = dots.slice(lo, hi + 1);
        const widths = half.slice(lo, hi + 1);
        const edge = (side: number) => part.map(([x, y], n): Dot => {
          const [p, q] = [dots[Math.max(0, lo + n - 1)], dots[Math.min(dots.length - 1, lo + n + 1)]];
          const run = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
          return [x - ((q[1] - p[1]) / run) * widths[n] * side, y + ((q[0] - p[0]) / run) * widths[n] * side];
        });
        const [left, right] = [edge(1), edge(-1)];
        const body = (c: Ctx) => {
          for (const dot of left) c.lineTo(...dot);
          if (hi === dots.length - 1) { const [x, y] = dots[hi]; const p = left[left.length - 1]; const angle = Math.atan2(p[1] - y, p[0] - x); c.arc(x, y, half[hi], angle, angle + Math.PI, true); }
          for (const dot of [...right].reverse()) c.lineTo(...dot);
          c.closePath();
        };
        pen.form(dress.skin, body, 0);
        const sides = (c: Ctx) => {
          for (const [n, dot] of left.entries()) if (n) c.lineTo(...dot); else c.moveTo(...dot);
          if (hi === dots.length - 1) { const [x, y] = dots[hi]; const p = left[left.length - 1]; const angle = Math.atan2(p[1] - y, p[0] - x); c.arc(x, y, half[hi], angle, angle + Math.PI, true); }
          for (const [n, dot] of right.entries()) if (n) c.lineTo(...dot); else c.moveTo(...dot);
        };
        pen.stroke(ink, 0.03, sides);
        const fold = deep(look, dress.skin, 0.3);
        for (let n = 1; n < part.length - 1; n++) if ((lo + n) % 2 === 0) {
          const [cx, cy] = part[n];
          const back = part[n - 1];
          pen.curve(fold, 0.018, [between([cx, cy], left[n], 0.92), [cx + (back[0] - cx) * -0.5, cy + (back[1] - cy) * -0.5], between([cx, cy], right[n], 0.92)]);
        }
        if (hi === dots.length - 1) { const [x, y] = dots[hi]; pen.ball(lerpColor(dress.skin, tint(350, 0.72), 0.5), x, y, half[hi] * 0.72, half[hi] * 0.72, 0, 0); for (const d of [-1, 1]) pen.disc(ink, x + d * half[hi] * 0.3, y, half[hi] * 0.2); }
      };

      const slant = (p: Dot, q: Dot, r: Dot, s: Dot) => {
        const size = Math.hypot(q[0] - p[0], q[1] - p[1]) * Math.hypot(s[0] - r[0], s[1] - r[1]);
        return { cos: Math.abs((q[0] - p[0]) * (s[0] - r[0]) + (q[1] - p[1]) * (s[1] - r[1])) / size, sin: Math.abs((q[0] - p[0]) * (s[1] - r[1]) - (q[1] - p[1]) * (s[0] - r[0])) / size };
      };
      const meets: { a: number; i: number; b: number; j: number; at: Dot; cos: number; sin: number }[] = [];
      for (let a = 0; a < strands.length; a++) for (let b = a; b < strands.length; b++) {
        const [A, B] = [strands[a], strands[b]];
        if (A.box[0] > B.box[2] || B.box[0] > A.box[2] || A.box[1] > B.box[3] || B.box[1] > A.box[3]) continue;
        for (let i = 0; i < A.dots.length - 1; i++) for (let j = a === b ? i + 5 : 0; j < B.dots.length - 1; j++) {
          const [p, q, r, s] = [A.dots[i], A.dots[i + 1], B.dots[j], B.dots[j + 1]];
          const det = (q[0] - p[0]) * (s[1] - r[1]) - (q[1] - p[1]) * (s[0] - r[0]);
          if (!det) continue;
          const t = ((r[0] - p[0]) * (s[1] - r[1]) - (r[1] - p[1]) * (s[0] - r[0])) / det;
          const u = ((r[0] - p[0]) * (q[1] - p[1]) - (r[1] - p[1]) * (q[0] - p[0])) / det;
          if (t >= 0 && t < 1 && u >= 0 && u < 1) meets.push({ a, i, b, j, at: between(p, q, t), ...slant(p, q, r, s) });
        }
      }
      // Along each trunk over and under take turns; the first trunk to come through decides
      const over = new Map<(typeof meets)[number], 'a' | 'b'>();
      for (const [n] of strands.entries()) {
        const visits = meets.flatMap((meet) => [...(meet.a === n ? [{ meet, step: meet.i, side: 'a' as const }] : []), ...(meet.b === n ? [{ meet, step: meet.j, side: 'b' as const }] : [])]).sort((p, q) => p.step - q.step);
        let above = n % 2 === 0;
        for (const { meet, side } of visits) {
          const known = over.get(meet);
          if (known) above = known === side;
          else over.set(meet, above ? side : side === 'a' ? 'b' : 'a');
          above = !above;
        }
      }
      // In short pieces, so that a trunk also crosses itself cleanly
      for (const strand of strands) for (let n = 0; n < strand.dots.length - 1; n += 6) lay(strand, n, n + 7);
      for (const meet of meets) {
        const first = over.get(meet) === 'a';
        if (first === (meet.a === meet.b ? meet.i > meet.j : meet.a > meet.b)) continue;
        const [strand, under] = first ? [strands[meet.a], strands[meet.b]] : [strands[meet.b], strands[meet.a]];
        const [step, other] = first ? [meet.i, meet.j] : [meet.j, meet.i];
        const [w, v] = [strand.half[step], under.half[other]];
        const r = Math.sqrt(w * w + v * v + 2 * w * v * meet.cos) / Math.max(0.1, meet.sin) + 0.03;
        // Where three trunks lie on one heap, or two run side by side, the later one stays on top
        if (r > 0.62 || meets.some((near) => near !== meet && Math.hypot(near.at[0] - meet.at[0], near.at[1] - meet.at[1]) < r + 0.06)) continue;
        pen.clip((c) => c.arc(meet.at[0], meet.at[1], r, 0, TAU), () => { for (let n = Math.max(0, step - 18); n < Math.min(strand.dots.length - 1, step + 18); n += 6) lay(strand, n, n + 7); });
      }

      for (const { root, up, dress, mood } of strands) pen.at(root[0], root[1], 1, (p) => { if (up) headAbove(p, dress); else mouth(p, dress, mood); });

      // ── What happens at the ends
      for (const [n, { dots, dress, id, up, root }] of strands.entries()) {
        const [x, y] = dots[dots.length - 1];
        const kind = wrapIndex(id * 3 + (up ? 5 : 0) + band + Math.floor(turnTip * 10), 10);
        const on = wrapIndex(n * 5 + 3, 10) < herd * 11;
        if (!on) continue;
        const other = strands[(n + 3) % strands.length].dress;
        if (kind === 0) pen.at(x, y - 0.02, 0.3, (p) => { hatOf(p, tint(24, 0.36), tint(4, 0.52)); }, up ? 0.3 : -0.2); // Stolen in all the confusion
        else if (kind === 1) { // The wrong end
          const side = x > root[0] ? 1 : -1;
          const size = 0.86;
          const foot: Dot = [x + side * 0.92, Math.min(bottom + 0.25, Math.max(top + 0.9, y + 0.5))];
          pen.disc(withAlpha(ink, 0.2), foot[0], foot[1], 0.5, 0.07);
          pen.at(foot[0], foot[1], size, (p) => calf(p, { ...other, skin: light(look, other.skin, 0.16) }, tint, [(foot[0] - x) * side / size, (y - foot[1]) / size]), 0, side > 0);
        } else if (kind === 2) pen.at(x, y - 0.1, 1, (p) => { for (const [k, hue] of [4, 45, 345].entries()) { const a = -0.5 + k * 0.5; const [fx, fy] = [Math.sin(a) * 0.36, -Math.cos(a) * 0.36]; p.line(tint(130, 0.42), 0.03, [0, 0.06], [fx, fy]); for (let m = 0; m < 5; m++) p.disc(tint(hue, 0.6), ...polar(0.07, (m / 5) * TAU, fx, fy), 0.05); p.disc(pale, fx, fy, 0.035); } });
        else if (kind === 4) pen.at(x, y - 0.08, 0.7, (p) => bird(p, tint(45, 0.75), tint(4, 0.52)));
        else if (kind === 5) pen.at(x, y, 1, (p) => { const drops = tint(205, 0.62); for (const a of [-0.9, -0.45, 0, 0.45, 0.9]) for (const r of [0.22, 0.36]) p.ball(drops, Math.sin(a) * r, -Math.cos(a) * r, 0.035, 0.05, a, 0.008); });
        // A bird sits in the bow and has an opinion
        if (n % 4 === 1) { const own = meets.find((meet) => meet.a === n && meet.b === n); if (own) { const loop = dots.slice(own.i, own.j); const cx = loop.reduce((sum, d) => sum + d[0], 0) / loop.length; const cy = loop.reduce((sum, d) => sum + d[1], 0) / loop.length; pen.at(cx, cy + 0.12, 0.62, (p) => bird(p, tint(345, 0.64), tint(290, 0.5), true)); } }
      }
      // Birds on the backs, and a keeper with no hat
      for (const { root, up, id } of strands) {
        const [show, flip] = rolls(beastAt(id, band * 2 + 500 + (up ? 1 : 0)), 2);
        const guest = wearOf(look, forkRand(beastAt(id, band * 2 + 900 + (up ? 1 : 0))), ground);
        if (show > herd) continue;
        if (up) { if (show < 0.5) pen.at(root[0] + 0.1, root[1] + 1.3, 0.6, (p) => bird(p, pale, lerpColor(pale, ink, 0.4)), 0, flip < 0.5); }
        else if (show < 0.62) pen.at(root[0] + gap / 2, root[1] + 0.16, 1.02, (p) => { p.disc(withAlpha(ink, 0.2), 0, 0, 0.2, 0.04); drawPerson(p, { ...guest, child: false, cut: guest.cut === 'coat' ? 'dress' : guest.cut }, posed(show < 0.3 ? { hands: [[-0.12, -0.98], [0.12, -0.98]], arms: [-1, 1] } : { hands: [[-0.15, -0.5], [0.24, -0.96]], arms: [1, 1] }), { mood: show < 0.3 ? 'open' : 'smile' }); }, 0, flip < 0.5);
      }
    }
    ctx.restore();
  },
};

const hatOf = (p: Pen, color: string, band: string) => {
  p.ball(color, 0, 0, 1.2, 0.26, 0, 0.05);
  p.form(color, (c) => { c.moveTo(-0.66, -0.04); c.bezierCurveTo(-0.76, -1.0, -0.2, -1.0, 0, -0.82); c.bezierCurveTo(0.2, -1.0, 0.76, -1.0, 0.66, -0.04); c.closePath(); }, 0.05);
  p.line(band, 0.18, [-0.64, -0.16], [0.64, -0.16]);
};
