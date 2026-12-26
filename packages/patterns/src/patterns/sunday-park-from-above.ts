import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'parkScale', label: 'Park Scale', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'visitors', label: 'Visitors', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'shadows', label: 'Shadows', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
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
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim, inside?: () => void) {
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
    if (inside && !flatColor) {
      ctx.save();
      ctx.clip();
      inside();
      ctx.restore();
    }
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
  cut: 'trousers' | 'skirt' | 'dress' | 'coat' | 'jacket';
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
  /** Another head than a human one, radius one */
  skull?: (pen: Pen) => void;
  /** Behind everything, standing at the hip */
  tail?: (pen: Pen) => void;
  /** Cloth on the body and the skirt */
  print?: (pen: Pen) => void;
  /** Cloth on the arms and on the legs */
  sleeves?: (pen: Pen) => void;
  trousers?: (pen: Pen) => void;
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
    pen.limb(bare ? skin : low, [start, knee, foot], bare ? [0.036, 0.031, 0.024] : [0.054, 0.046, 0.036], pen.rim, extra.trousers && !bare ? () => extra.trousers?.(pen) : undefined);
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
    pen.limb(face && i === (face > 0 ? 0 : 1) ? deep(look, top, 0.16) : top, [start, joint, between(joint, hand, 0.74)], [0.042, 0.035, 0.031], pen.rim, extra.sleeves && (() => extra.sleeves?.(pen)));
    pen.ball(skin, hand[0], hand[1], 0.031);
    const held = extra.held?.[i];
    if (held) pen.at(hand[0], hand[1], 1, held);
  };
  if (extra.tail) pen.at(hip[0], hip[1], 1, extra.tail);
  const [rear, front] = (face < 0 ? [1, 0] : [0, 1]) as [0 | 1, 0 | 1];
  if (back) {
    arm(0);
    arm(1);
  } else if (face) arm(rear);
  leg(rear);
  leg(front);
  const [w0, w1] = [0.078 * slim, 0.072 * slim];
  const hem = cut === 'dress' ? 0.3 : cut === 'coat' ? 0.24 : cut === 'jacket' ? 0.075 : cut === 'skirt' ? 0.22 : 0;
  const flare = cut === 'coat' ? 0.105 : cut === 'jacket' ? 0.098 : 0.16;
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
  if (extra.print) pen.clip(trunk, () => extra.print?.(pen));
  else if (pen.pixel > 45) pen.clip(trunk, () => {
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
  const crown = (): void => pen.at(neck[0] + Math.sin(tilt) * size * 1.15 + face * 0.014, neck[1] + 0.012 - Math.cos(tilt) * size * 1.15, size, (head) => {
    if (extra.skull) {
      extra.skull(head);
      extra.hat?.(head);
    } else drawHead(head, wear, face, back, extra.mood ?? 'smile', extra.hat);
  }, tilt, false, Math.max(0.1, pen.rim / size));
  crown();
  if (!back) {
    if (!face) arm(0);
    arm(face ? front : 1);
  }
}



// ── Cloth ─────────

type Area = readonly [number, number, number, number];

/** Fills an area with one of sixteen prints. Call it inside a clip. */
function fabric(pen: Pen, kind: number, [x0, y0, x1, y1]: Area, base: string, a: string, b: string, size: number) {
  const { ctx } = pen;
  pen.flat(base, x0, y0, x1 - x0, y1 - y0);
  const s = Math.max(size, 5 / pen.pixel);
  const [c0, c1, r0, r1] = [Math.floor(x0 / s), Math.ceil(x1 / s), Math.floor(y0 / s), Math.ceil(y1 / s)];
  const cells = (color: string, step: number, trace: (ctx: Ctx, x: number, y: number, c: number, r: number) => void) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let r = Math.floor(r0 / step) * step; r <= r1; r += step) for (let c = Math.floor(c0 / step) * step; c <= c1; c += step) trace(ctx, c * s, r * s, c, r);
    ctx.fill();
  };
  const across = (color: string, width: number, at: number, upright: boolean) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    if (upright) for (let c = c0 - 1; c <= c1; c++) ctx.rect((c + at) * s, y0, width * s, y1 - y0);
    else for (let r = r0 - 1; r <= r1; r++) ctx.rect(x0, (r + at) * s, x1 - x0, width * s);
    ctx.fill();
  };
  const dot = (color: string, radius: number, dx = 0.5, dy = 0.5) => cells(color, 1, (c, x, y, i, j) => {
    const cx = x + (dx + (wrap(j, 2) ? 0.5 : 0)) * s;
    c.moveTo(cx + radius * s, y + dy * s);
    c.arc(cx, y + dy * s, radius * s, 0, TAU);
    void i;
  });
  const path = (color: string, width: number, trace: (c: Ctx, r: number) => void) => pen.stroke(color, width * s, (c) => {
    for (let r = r0 - 1; r <= r1; r++) trace(c, r);
  });
  if (kind === 0) { // Window panes
    across(a, 0.16, 0.4, true);
    across(a, 0.16, 0.4, false);
  } else if (kind === 1) { // Broad stripes
    across(a, 0.46, 0, true);
    across(b, 0.12, 0.66, true);
  } else if (kind === 2) { // Slanted stripes
    const run = Math.ceil((y1 - y0) / s) + 1;
    ctx.fillStyle = a;
    ctx.beginPath();
    for (let c = c0 - run; c <= c1; c++) {
      ctx.moveTo(c * s, y1);
      ctx.lineTo((c + 0.5) * s, y1);
      ctx.lineTo((c + 0.5) * s + (y1 - y0), y0);
      ctx.lineTo(c * s + (y1 - y0), y0);
      ctx.closePath();
    }
    ctx.fill();
  } else if (kind === 3) dot(a, 0.27);
  else if (kind === 4) cells(a, 1, (c, x, y) => { // Dog's tooth
    c.rect(x, y, s * 0.5, s * 0.5);
    c.moveTo(x + s * 0.5, y);
    c.lineTo(x + s, y - s * 0.5);
    c.lineTo(x + s, y - s * 0.25);
    c.lineTo(x + s * 0.5, y + s * 0.25);
    c.closePath();
    c.moveTo(x, y + s * 0.5);
    c.lineTo(x - s * 0.5, y + s);
    c.lineTo(x - s * 0.25, y + s);
    c.lineTo(x + s * 0.25, y + s * 0.5);
    c.closePath();
  });
  else if (kind === 5) { // Diamonds with a thread
    cells(a, 1, (c, x, y, i, j) => {
      if (wrap(i + j, 2)) return;
      c.moveTo(x + s * 0.5, y - s * 0.5);
      c.lineTo(x + s, y + s * 0.5);
      c.lineTo(x + s * 0.5, y + s * 1.5);
      c.lineTo(x, y + s * 0.5);
      c.closePath();
    });
    dot(b, 0.1);
  } else if (kind === 6) path(a, 0.3, (c, r) => { // Waves
    c.moveTo((c0 - 1) * s, (r + 0.5) * s);
    for (let i = c0 - 1; i <= c1; i++) c.quadraticCurveTo((i + 0.5) * s, (r + (wrap(i, 2) ? 0 : 1)) * s, (i + 1) * s, (r + 0.5) * s);
  });
  else if (kind === 7) { // Rings
    dot(a, 0.44);
    dot(base, 0.3);
    dot(b, 0.17);
  } else if (kind === 8) cells(a, 1, (c, x, y, i, j) => {
    if (wrap(i + j, 2)) c.rect(x, y, s, s);
  });
  else if (kind === 9) path(a, 0.28, (c, r) => { // Zigzag
    c.moveTo((c0 - 1) * s, (r + (wrap(c0 - 1, 2) ? 0.8 : 0.2)) * s);
    for (let i = c0; i <= c1 + 1; i++) c.lineTo(i * s, (r + (wrap(i, 2) ? 0.8 : 0.2)) * s);
  });
  else if (kind === 10) { // Flowers
    for (let k = 0; k < 5; k++) dot(a, 0.17, 0.5 + Math.cos(k * 1.257) * 0.23, 0.5 + Math.sin(k * 1.257) * 0.23);
    dot(b, 0.13);
  } else if (kind === 11) across(a, 0.12, 0.44, true);
  else if (kind === 12) { // Tartan
    across(withAlpha(a, 0.7), 0.42, 0, true);
    across(withAlpha(a, 0.7), 0.42, 0, false);
    across(b, 0.07, 0.68, true);
    across(b, 0.07, 0.68, false);
  } else if (kind === 13) cells(a, 1, (c, x, y, i, j) => { // Leaves
    const way = wrap(i + j, 2) ? 1 : -1;
    const [cx, cy] = [x + s * 0.5, y + s * 0.5];
    c.moveTo(cx - way * s * 0.36, cy + s * 0.36);
    c.quadraticCurveTo(cx - way * s * 0.36, cy - s * 0.3, cx + way * s * 0.36, cy - s * 0.36);
    c.quadraticCurveTo(cx + way * s * 0.36, cy + s * 0.3, cx - way * s * 0.36, cy + s * 0.36);
  });
  else if (kind === 14) { // Scales
    path(a, 0.16, (c, r) => {
      const off = wrap(r, 2) ? 0.5 : 0;
      for (let i = c0 - 1; i <= c1; i++) {
        c.moveTo((i + off) * s, r * s);
        c.arc((i + 0.5 + off) * s, r * s, s * 0.5, Math.PI, 0, true);
      }
    });
    dot(b, 0.12, 0.5, 0.16);
  } else { // Triangles
    cells(a, 1, (c, x, y, i, j) => {
      const way = wrap(j, 2) ? 0.5 : 0;
      c.moveTo(x + s * way, y + s * 0.92);
      c.lineTo(x + s * (way + 0.5), y + s * 0.08);
      c.lineTo(x + s * (way + 1), y + s * 0.92);
      c.closePath();
      void i;
    });
    dot(b, 0.1, 0.5, 0.68);
  }
}


/** Where drawing happens: about the middle of the canvas, in units of the thing that matters */
function openScene(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number, rim: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit, unit };
}

/** The list in another order, the same for the same numbers */
function mixed<T>(list: readonly T[], rand: Rand): T[] {
  const result = [...list];
  const order = rolls(rand, list.length);
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(order[i] * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/** Counts through the repeats of a pattern that can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.floor((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.ceil((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

// ── People as pigeons see them. A pair of shoulders is 0.3 wide. ─────────

type Stance = 'walk' | 'stand' | 'sit' | 'run';

interface Folk {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  hat: string;
  band: string;
  /** 0 straw hat, 1 cap, 2 hair with a parting, 3 bun, 4 curls, 5 bald, 6 sun hat with dots, 7 tails, 8 beret */
  kind: number;
}

/** Seen from straight above, looking to the right */
function folk(pen: Pen, who: Folk, stance: Stance, reach = 0) {
  const { look } = pen;
  const { skin, hair, top, low, trim, hat, band, kind } = who;
  const stride = stance === 'run' ? 0.17 : stance === 'walk' ? 0.11 : 0.02;
  const shoe = deep(look, low, 0.45);
  if (stance === 'sit') for (const k of [-1, 1]) {
    pen.limb(low, [[0.02, k * 0.06], [0.16, k * 0.085], [0.3, k * 0.06]], [0.05, 0.045, 0.036]);
    pen.ball(shoe, 0.33, k * 0.065, 0.045, 0.032);
  } else for (const k of [-1, 1]) {
    pen.limb(low, [[0, k * 0.055], [k * stride, k * 0.055]], [0.045, 0.04]);
    pen.ball(shoe, k * stride + 0.03, k * 0.055, 0.055, 0.032);
  }
  for (const k of [-1, 1]) {
    const hand: Dot = reach ? [0.2 + reach * 0.06, k * (0.12 - reach * 0.05)] : stance === 'sit' ? [0.13, k * 0.17] : [-k * stride * 0.9 + 0.02, k * 0.19];
    pen.limb(top, [[0, k * 0.125], [hand[0] * 0.5, k * 0.18], hand], [0.045, 0.036, 0.03]);
    pen.ball(skin, hand[0] + 0.012, hand[1], 0.032);
  }
  const trunk = (c: Ctx) => c.ellipse(0, 0, 0.085, 0.165, 0, 0, TAU);
  pen.form(top, trunk);
  if (pen.pixel > 40) pen.clip(trunk, () => {
    for (const y of [-0.12, 0, 0.12]) pen.line(trim, 0.03, [-0.1, y], [0.1, y]);
  });
  const r = 0.088;
  pen.ball(skin, 0.02, 0, r, r);
  pen.disc(skin, 0.105, 0, 0.02);
  if (kind === 0 || kind === 6) {
    pen.ball(hat, 0, 0, 0.155);
    if (kind === 6) for (let i = 0; i < 7; i++) pen.disc(band, ...polar(0.115, i * 0.898), 0.019);
    else pen.stroke(deep(look, hat, 0.22), 0.012, (c) => c.arc(0, 0, 0.122, 0, TAU));
    pen.disc(band, 0, 0, 0.088);
    pen.disc(hat, 0, 0, 0.068);
  } else if (kind === 1) {
    pen.blob(hat, [[0.06, -0.075], [0.17, -0.055], [0.19, 0], [0.17, 0.055], [0.06, 0.075]]);
    pen.ball(hat, 0, 0, 0.094);
    for (const a of [0, 1.05, 2.1]) pen.line(deep(look, hat, 0.25), 0.01, polar(0.085, a), polar(-0.085, a));
    pen.disc(band, 0, 0, 0.018);
  } else if (kind === 8) {
    pen.ball(hat, -0.02, 0.01, 0.112, 0.105);
    pen.disc(deep(look, hat, 0.4), -0.02, 0.01, 0.018);
  } else if (kind === 4) {
    for (let i = 0; i < 7; i++) pen.ball(hair, ...polar(0.072, i * 0.898, -0.01, 0), 0.05, 0.05, 0, pen.rim * 0.6);
    pen.disc(hair, -0.01, 0, 0.08);
  } else if (kind === 5) {
    pen.arc(hair, 0.04, 0.005, 0, 0.082, 1.2, TAU - 1.2);
    pen.disc(light(look, skin, 0.5), 0.02, -0.03, 0.02);
  } else {
    if (kind === 3) pen.ball(hair, -0.11, 0, 0.055);
    if (kind === 7) for (const k of [-1, 1]) pen.limb(hair, [[-0.03, k * 0.08], [-0.1, k * 0.14]], [0.03, 0.02]);
    pen.ball(hair, -0.008, 0, 0.096, 0.094);
    pen.line(light(look, hair, 0.3), 0.012, [0.08, 0.02], [-0.08, 0.01]);
    pen.arc(skin, 0.03, 0.01, 0, 0.086, -0.6, 0.6);
  }
}

/** Somebody's shadow, longer in the evening */
function shade(pen: Pen, color: string, long: number, stance: Stance) {
  const half = stance === 'sit' ? 0.5 : 1;
  const l = long * half;
  pen.facet(color, [0, -0.05], [0, 0.05], [l * 0.5, 0.03], [l * 0.5, -0.03]);
  if (stance !== 'sit') for (const k of [-1, 1]) pen.limb(color, [[k * 0.05, k * 0.05], [l * 0.45, k * 0.02]], [0.03, 0.04], 0);
  pen.limb(color, [[l * 0.4, 0], [l * 0.8, 0]], [0.06, 0.085], 0);
  for (const k of [-1, 1]) pen.limb(color, [[l * 0.78, k * 0.08], [l * 0.5, k * 0.13]], [0.032, 0.024], 0);
  pen.disc(color, l * 0.98, 0, 0.1, 0.085);
}

function parasol(pen: Pen, r: number, a: string, b: string) {
  const n = 8;
  pen.form(a, (c) => {
    for (let i = 0; i < n; i++) {
      const [x, y] = polar(r, (i / n) * TAU);
      if (i) c.quadraticCurveTo(...polar(r * 0.93, ((i - 0.5) / n) * TAU), x, y);
      else c.moveTo(x, y);
    }
    c.quadraticCurveTo(...polar(r * 0.93, -0.5 / n * TAU), ...polar(r, 0));
    c.closePath();
  });
  for (let i = 0; i < n; i += 2) pen.form(b, (c) => {
    c.moveTo(0, 0);
    c.lineTo(...polar(r, (i / n) * TAU));
    c.quadraticCurveTo(...polar(r * 0.93, ((i + 0.5) / n) * TAU), ...polar(r, ((i + 1) / n) * TAU));
    c.closePath();
  }, 0);
  pen.ball(a, 0, 0, r * 0.1);
}

function treeTop(pen: Pen, r: number, green: string, fruit: string | null, turn: number) {
  const { look } = pen;
  const bumps = (size: number, n: number, x = 0, y = 0) => (c: Ctx) => {
    for (let i = 0; i < n; i++) {
      const [px, py] = polar(size * 0.74, turn + (i / n) * TAU, x, y);
      c.moveTo(px + size * 0.36, py);
      c.arc(px, py, size * 0.36, 0, TAU);
    }
    c.moveTo(x + size * 0.8, y);
    c.arc(x, y, size * 0.8, 0, TAU);
  };
  pen.form(green, bumps(r, 9));
  pen.form(light(look, green, 0.13), bumps(r * 0.7, 8, -r * 0.1, -r * 0.12), 0);
  pen.form(light(look, green, 0.28), bumps(r * 0.36, 6, -r * 0.18, -r * 0.22), 0);
  if (fruit) for (let i = 0; i < 9; i++) pen.ball(fruit, ...polar(r * (0.35 + (i % 3) * 0.22), turn + i * 2.4), r * 0.07);
}

/** A dog that runs to the right */
function dog(pen: Pen, coat: string, ear: string) {
  for (const [x, k] of [[0.13, 1], [0.15, -1], [-0.14, 1], [-0.16, -1]] as const) pen.limb(coat, [[x, k * 0.03], [x + (x > 0 ? 0.08 : -0.08), k * 0.085]], [0.026, 0.02]);
  pen.curve(deep(pen.look, coat, 0.6), 0.045, [[-0.16, 0], [-0.26, 0.03], [-0.31, -0.03]]);
  pen.curve(coat, 0.03, [[-0.16, 0], [-0.26, 0.03], [-0.31, -0.03]]);
  pen.limb(coat, [[-0.14, 0], [0.12, 0]], [0.062, 0.07]);
  pen.disc(ear, -0.04, 0.01, 0.06, 0.045);
  pen.blob(coat, [[0.15, -0.07], [0.25, -0.055], [0.35, -0.02], [0.35, 0.02], [0.25, 0.055], [0.15, 0.07]]);
  pen.ball(pen.look.ink, 0.355, 0, 0.018, 0.022);
  for (const k of [-1, 1]) {
    pen.blob(ear, [[0.2, k * 0.05], [0.24, k * 0.1], [0.14, k * 0.13], [0.13, k * 0.07]]);
    pen.disc(pen.look.ink, 0.28, k * 0.03, 0.011);
  }
}

// ── The park ─────────

interface Park {
  look: Look;
  grass: string;
  white: string;
  sand: string;
  things: readonly string[];
  dim: string;
  roll: (k: number) => number;
  /** 0 ground, 1 shadows, 2 things, 3 people, 4 what is above them. Places are counted from the middle of the lawn. */
  put: (layer: number, x: number, y: number, draw: (pen: Pen) => void, turn?: number) => void;
  person: (x: number, y: number, turn: number, stance: Stance, k: number, change?: Partial<Folk>, reach?: number) => void;
  blanket: (x: number, y: number, turn: number, k: number, wide?: number, high?: number) => void;
  parasol: (x: number, y: number, r: number, k: number) => void;
  tree: (x: number, y: number, r: number, k: number) => void;
  /** Somebody who lies in the grass and looks at us */
  lying: (x: number, y: number, turn: number, k: number, pose: Partial<Pose>, extra?: Extras) => void;
}
type Lawn = (park: Park) => void;

const lunch = (park: Park, x: number, y: number, k: number) => {
  const { look, white, things } = park;
  park.put(2, x, y, (p) => {
    const wicker = lerpColor(near(look, 34, 0.56), look.ink, 0.06);
    p.box(wicker, -0.1, -0.075, 0.2, 0.15, 0.03);
    p.line(deep(look, wicker, 0.4), 0.014, [0, -0.07], [0, 0.07]);
    p.arc(deep(look, wicker, 0.4), 0.02, 0, 0, 0.06, 0, Math.PI);
    for (const [px, py, i] of [[0.2, -0.1, 0], [-0.19, 0.12, 1]] as const) {
      p.ball(white, px, py, 0.066);
      p.disc(things[wrap(k + i, things.length)], px, py, 0.036);
    }
  }, park.roll(k) * 6);
};

const PICNICS: readonly Lawn[] = [
  (park) => { // A dog draws a line through three of them
    const spots = [[-0.86, -0.5, 0.2], [0.08, 0.02, -0.25], [0.96, 0.46, 0.12], [0.86, -0.56, 0.4], [-0.84, 0.56, -0.12]] as const;
    spots.forEach(([x, y, turn], i) => park.blanket(x, y, turn, i));
    const run: Dot[] = [[-1.3, -0.78], [-0.86, -0.42], [-0.4, -0.28], [0.08, 0.06], [0.5, 0.18], [0.82, 0.36]];
    park.put(2, 0, 0, (p) => {
      for (const [x, y] of sampleLimb(run, [1], 7)) for (const k of [-1, 1]) p.disc(withAlpha(park.look.ink, 0.6), x + k * 0.022, y - k * 0.03, 0.02);
      const sausages: Dot[] = [[0.98, 0.42], [0.74, 0.26], [0.56, 0.24], [0.38, 0.12]];
      for (let i = 0; i < 3; i++) p.limb(near(park.look, 8, 0.44), [between(sausages[i], sausages[i + 1], 0.1), between(sausages[i], sausages[i + 1], 0.9)], [0.034, 0.034]);
    });
    park.put(3, 1.06, 0.46, (p) => p.at(0, 0, 1.15, (q) => dog(q, lerpColor(near(park.look, 30, 0.62), park.look.pale, 0.2), near(park.look, 20, 0.3))), 0.45);
    park.person(-1.06, -0.62, 0.7, 'sit', 1);
    park.person(-0.62, -0.42, 2.9, 'sit', 2);
    park.person(-0.1, 0.18, -0.6, 'sit', 3);
    park.person(0.3, -0.14, 2.6, 'sit', 4, {}, 1);
    park.person(0.72, 0.62, -0.7, 'sit', 5, {}, 1);
    park.person(0.98, -0.72, 1.6, 'sit', 6);
    park.person(0.66, -0.5, 0.1, 'sit', 7);
    park.person(-1.0, 0.68, -0.6, 'sit', 8);
    park.person(-0.6, 0.62, 3.6, 'sit', 9);
    lunch(park, 0.92, -0.42, 3);
    lunch(park, -0.8, 0.44, 4);
    park.person(-0.18, -0.36, 0.5, 'run', 10, {}, 1);
  },
  (park) => { // One lies as a star in the grass
    [[-0.92, 0.48, -0.2], [0.94, -0.46, 0.25], [0.9, 0.56, -0.3], [0.1, 0.62, 0.08]].forEach(([x, y, turn], i) => park.blanket(x, y, turn, i + 2));
    park.lying(-0.42, -0.3, -0.3, 1, { hands: [[-0.32, -0.96], [0.32, -0.96]], arms: [-1, 1], feet: [[-0.22, -0.04], [0.22, -0.04]], legs: [0, 0] }, { mood: 'closed' });
    for (const [x, y] of [[-1.16, -0.5], [-0.98, -0.1], [0.24, -0.62], [0.3, -0.1], [-0.6, 0.12]]) park.put(0, x, y, (p) => {
      for (let i = 0; i < 5; i++) p.disc(park.white, ...polar(0.034, i * 1.257), 0.024);
      p.disc(near(park.look, 46, 0.76), 0, 0, 0.022);
    });
    park.person(-1.1, 0.6, -0.4, 'sit', 2);
    park.person(-0.7, 0.4, 2.8, 'sit', 3);
    park.lying(0.94, -0.44, 1.3, 4, { hands: [[-0.1, -0.92], [0.1, -0.92]], arms: [-1, 1] }, { mood: 'closed' });
    park.person(0.72, 0.66, -0.5, 'sit', 5);
    park.person(1.1, 0.46, 2.8, 'sit', 6);
    park.person(0.1, 0.5, 1.5, 'sit', 7);
    lunch(park, -0.94, 0.42, 1);
    lunch(park, 0.92, 0.6, 2);
    lunch(park, 0.12, 0.76, 5);
  },
  (park) => { // Umbrellas are domes, and somebody reads
    [[-0.88, -0.44, 0.3], [0, -0.52, -0.1], [0.92, -0.4, 0.2], [-0.5, 0.52, -0.3], [0.56, 0.5, 0.16]].forEach(([x, y, turn], i) => park.blanket(x, y, turn, i + 5));
    park.person(-0.78, -0.3, 3.6, 'sit', 1);
    park.person(-0.02, -0.36, -1.5, 'sit', 2, {}, 1);
    park.person(0.94, -0.24, -2.1, 'sit', 3);
    park.person(1.12, -0.54, 2.6, 'sit', 4);
    park.lying(-0.5, 0.54, 1.1, 5, { hands: [[-0.09, -0.62], [0.09, -0.62]], arms: [1, -1] }, { lap: (p) => {
      p.box(park.white, -0.11, -0.7, 0.22, 0.13, 0.01);
      p.line(park.look.ink, 0.01, [0, -0.7], [0, -0.57]);
    } });
    park.person(0.4, 0.6, -0.5, 'sit', 6);
    park.person(0.78, 0.36, 2.7, 'sit', 7);
    lunch(park, 0.58, 0.52, 1);
    lunch(park, 0.02, -0.66, 2);
    park.parasol(-1.2, -0.66, 0.3, 1);
    park.parasol(0.46, -0.72, 0.28, 2);
    park.parasol(0.04, 0.66, 0.28, 4);
  },
];

const rowboat = (park: Park, x: number, y: number, turn: number, k: number, crew: number) => {
  const { look, white, things } = park;
  const tone = things[wrap(k, things.length)];
  park.put(1, x, y, (p) => {
    for (const s of [-1, 1]) p.curve(withAlpha(white, 0.8), 0.022, [[-0.3, s * 0.1], [-0.55, s * 0.18], [-0.78, s * 0.3]]);
  }, turn);
  park.put(2, x, y, (p) => {
    const hull = (g: number): Dot[] => [[0.46 - g, 0], [0.2, -0.2 + g], [-0.3 + g * 0.4, -0.17 + g], [-0.38 + g, 0], [-0.3 + g * 0.4, 0.17 - g], [0.2, 0.2 - g]];
    for (const s of [-1, 1]) {
      p.limb(lerpColor(near(look, 30, 0.6), look.pale, 0.2), [[0, s * 0.1], [-0.1, s * 0.46]], [0.013, 0.016]);
      p.ball(white, -0.115, s * 0.5, 0.03, 0.075, 0.25 * s);
    }
    p.blob(tone, hull(0));
    p.blob(lerpColor(near(look, 30, 0.6), look.pale, 0.24), hull(0.05), p.rim * 0.7);
    for (const bx of [-0.14, 0.12]) p.flat(lerpColor(near(look, 26, 0.4), look.ink, 0.05), bx - 0.03, -0.14, 0.06, 0.28);
  }, turn);
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  park.person(x + c * 0.1, y + s * 0.1, turn + Math.PI, 'sit', k + 20);
  if (crew > 1) park.person(x - c * 0.24, y - s * 0.24, turn, 'stand', k + 30);
};

const OTHERS: readonly Lawn[] = [
  (park) => { // The pond has traffic
    const { look, white } = park;
    const water = lerpColor(near(look, 200, look.night ? 0.42 : 0.6), look.bg, 0.08);
    const shore: Dot[] = [[-1.3, -0.1], [-1.0, -0.72], [-0.3, -0.62], [0.4, -0.86], [1.12, -0.66], [1.32, 0.04], [1.0, 0.7], [0.3, 0.66], [-0.4, 0.88], [-1.1, 0.62]];
    park.put(0, 0, 0, (p) => {
      p.blob(park.sand, shore.map(([x, y]): Dot => [x * 1.04, y * 1.06]));
      p.blob(water, shore.map(([x, y]): Dot => [x * 0.97, y * 0.95]));
      p.clip((c) => traceSmooth(c, shore.map(([x, y]): Dot => [x * 0.97, y * 0.95])), () => {
        for (const [x, y, w] of [[-0.8, -0.4, 0.3], [0.5, -0.6, 0.36], [-0.3, 0.62, 0.3], [0.9, 0.3, 0.26], [-1, 0.24, 0.2]]) p.curve(lerpColor(water, white, 0.4), 0.02, [[x - w, y], [x - w / 2, y - 0.03], [x, y], [x + w / 2, y + 0.03], [x + w, y]]);
      });
    });
    rowboat(park, -0.56, -0.26, 0.3, 0, 2);
    rowboat(park, 0.62, 0.3, 3.4, 1, 1);
    rowboat(park, 0.56, -0.4, -0.35, 2, 2);
    for (const [i, x] of [-0.62, -0.42, -0.26, -0.1].entries()) park.put(2, x, 0.46 - i * 0.045, (p) => p.at(0, 0, i === 3 ? 1.5 : 1, (q) => { // Ducks have the right of way
      const down = i === 3 ? white : near(look, 48, 0.78);
      q.blob(down, [[-0.12, 0], [-0.04, -0.055], [0.05, -0.04], [0.07, 0], [0.05, 0.04], [-0.04, 0.055]]);
      q.ball(near(look, 28, 0.62), 0.12, 0, 0.03, 0.02);
      q.ball(down, 0.07, 0, 0.038);
    }), -0.22);
    for (const [x, y, r] of [[1.0, -0.36, 0.1], [1.06, -0.14, 0.075], [-0.98, 0.42, 0.1], [-0.78, 0.62, 0.075]]) park.put(1, x, y, (p) => {
      p.form(near(look, 130, 0.52), (c) => {
        c.moveTo(0, 0);
        c.arc(0, 0, r, 0.4, TAU - 0.1);
        c.closePath();
      });
      if (r > 0.09) for (let i = 0; i < 6; i++) p.disc(near(look, 350, 0.72), ...polar(0.035, i * 1.047), 0.022, 0.014, i * 1.047);
    });
    park.person(-1.32, 0.3, 0.1, 'stand', 6);
    park.person(1.3, -0.56, 2.7, 'stand', 7);
    park.person(0.1, 0.86, -1.5, 'sit', 8);
  },
  (park) => { // Two paths for one ball
    const { look, white, things, grass } = park;
    park.put(0, 0, 0, (p) => {
      for (let i = 0; i < 6; i++) p.flat(light(look, grass, i % 2 ? 0.12 : 0.02), -1.2 + i * 0.4, -0.78, 0.4, 1.56);
      p.stroke(white, 0.032, (c) => {
        c.rect(-1.2, -0.78, 2.4, 1.56);
        c.moveTo(0, -0.78);
        c.lineTo(0, 0.78);
        c.moveTo(0.28, 0);
        c.arc(0, 0, 0.28, 0, TAU);
        for (const k of [-1, 1]) {
          c.moveTo(k * 1.2, -0.36);
          c.lineTo(k * 0.86, -0.36);
          c.lineTo(k * 0.86, 0.36);
          c.lineTo(k * 1.2, 0.36);
        }
      });
    });
    const [a, b] = [things[0], distinct(things[0], [...things.slice(1), white, look.ink], 120)];
    const team = (x: number, y: number, turn: number, k: number) => park.person(x, y, turn, 'run', k, { top: k % 2 ? a : b, trim: k % 2 ? a : b, low: white, kind: [2, 4, 5, 3, 7, 1][k % 6] });
    ([[-0.5, 0.4, -0.7], [-0.22, -0.46, 0.4], [0.52, 0.5, 3.6], [0.76, -0.28, 2.8], [-0.72, -0.16, 0], [0.28, 0.12, 3.3], [1.1, 0.04, 3.1], [-1.1, 0, 0]] as const).forEach(([x, y, turn], k) => team(x, y, turn, k));
    park.put(2, 0, 0, (p) => {
      for (const path of [[[-0.4, 0.28], [-0.12, 0.02], [0.3, -0.3], [0.6, -0.62]], [[-0.4, 0.28], [0.0, 0.44], [0.34, 0.34], [0.74, 0.16]]] as Dot[][]) {
        const spots = sampleLimb(path, [1], 6);
        spots.forEach(([x, y], i) => i % 2 && p.line(white, 0.028, [x, y], [spots[Math.min(i + 1, spots.length - 1)][0], spots[Math.min(i + 1, spots.length - 1)][1]]));
      }
      for (const [x, y] of [[0.63, -0.65], [0.8, 0.13]]) {
        p.ball(white, x, y, 0.058);
        p.disc(look.ink, x, y, 0.02);
        for (let i = 0; i < 5; i++) p.disc(look.ink, ...polar(0.046, i * 1.257, x, y), 0.01);
      }
    });
  },
  (park) => { // Flower beds around a fountain
    const { look, white, things } = park;
    const water = near(look, 200, 0.62);
    park.put(0, 0, 0, (p) => {
      p.ball(park.sand, 0, 0, 0.84);
      for (let k = 0; k < 6; k++) {
        const from = k * 1.047 + 0.14;
        const bed = (r0: number, r1: number, g: number) => (c: Ctx) => {
          c.arc(0, 0, r1, from + g, from + 0.78 - g);
          c.arc(0, 0, r0, from + 0.78 - g * 1.6, from + g * 1.6, true);
          c.closePath();
        };
        p.form(near(look, 130, 0.36), bed(0.4, 0.74, 0));
        for (const [ring, r] of [0.47, 0.57, 0.67].entries()) for (let i = 0; i < 4 + ring; i++) {
          const spot = polar(r, from + 0.1 + (i / (3 + ring)) * 0.58);
          p.disc(ring % 2 ? white : things[wrap(k + ring, things.length)], ...spot, 0.042);
          p.disc(ring % 2 ? things[wrap(k, things.length)] : white, ...spot, 0.016);
        }
      }
      p.ball(white, 0, 0, 0.27);
      p.ball(water, 0, 0, 0.225);
      for (let i = 0; i < 8; i++) p.limb(white, [polar(0.06, i * 0.785), polar(0.17, i * 0.785)], [0.01, 0.02], 0);
      p.ball(white, 0, 0, 0.055);
    });
    park.person(0.36, -0.02, 3.1, 'stand', 1, {}, 1);
    park.person(-0.1, 0.35, -1.3, 'stand', 2);
    for (const [x, y, turn, k] of [[-1.06, 0, 0, 3], [1.06, 0.06, 3.14, 5]] as const) {
      park.put(2, x, y, (p) => {
        for (const dx of [-0.07, 0, 0.07]) p.box(lerpColor(near(look, 26, 0.46), look.pale, 0.16), dx - 0.03, -0.36, 0.055, 0.72, 0.01);
      }, turn);
      park.person(x, y - 0.17, turn, 'sit', k);
      park.person(x, y + 0.17, turn, 'sit', k + 1);
    }
    park.person(0.94, -0.7, 2.4, 'walk', 7);
    park.person(-0.92, 0.7, -0.6, 'walk', 8);
  },
  (park) => { // Coffee below the domes, and two who are one shadow
    const { look, white } = park;
    for (const [x, y, k] of [[0.9, -0.42, 1], [0.24, 0.4, 2], [1.02, 0.5, 3]] as const) {
      for (const [i, a] of [0.5, 2.6, 4.6].entries()) park.person(x + Math.cos(a) * 0.4, y + Math.sin(a) * 0.36, a + Math.PI, 'stand', k * 4 + i, {}, 1);
      park.parasol(x, y, 0.34, k);
    }
    park.put(1, -0.72, -0.16, (p) => {
      p.limb(park.dim, [[0, 0], [0.5, 0], [0.86, 0]], [0.12, 0.13, 0.16], 0);
      p.form(park.dim, (c) => {
        c.moveTo(0.84, 0);
        c.bezierCurveTo(0.98, -0.28, 1.3, -0.16, 1.1, 0);
        c.bezierCurveTo(1.3, 0.16, 0.98, 0.28, 0.84, 0);
      }, 0);
    }, SUN);
    park.person(-0.72, -0.28, 1.2, 'stand', -1);
    park.person(-0.72, -0.04, -1.2, 'stand', -2);
    park.blanket(-0.86, 0.58, 0.2, 3);
    park.lying(-0.86, 0.6, 1.5, 6, { hands: [[-0.2, -0.56], [0.2, -0.56]] }, { mood: 'closed' });
    park.put(1, -0.1, -0.6, (p) => { // A kite and its line
      p.poly(park.things[0], [[0, -0.2], [0.14, 0], [0, 0.24], [-0.14, 0]]);
      p.facet(white, [0, -0.2], [0.14, 0], [0, 0]);
      p.facet(white, [0, 0.24], [-0.14, 0], [0, 0]);
      p.curve(look.ink, 0.012, [[0, 0.24], [0.08, 0.36], [0, 0.46], [0.08, 0.58]]);
    }, 0.6);
  },
];
/** The way all shadows fall */
const SUN = 0.62;

// scheme-mode: semantic — lawns, water and sand, with visitors in the colours of the palette
export const sundayParkFromAbove: PatternGenerator = {
  name: 'sunday-park-from-above',
  displayName: 'Sunday Park From Above',
  description:
    'The park on Sunday as the pigeons see it: blankets are fields, umbrellas are domes, a football has two paths, a dog draws a line through three picnics, a couple is one shadow, the pond has traffic, and one lies as a star in the grass.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const parkScale = getParam(options, paramDefs, 'parkScale');
    const visitors = getParam(options, paramDefs, 'visitors');
    const shadows = getParam(options, paramDefs, 'shadows');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, bend, firstLawn, tone] = rolls(forkRand(rand), 5);
    const others = mixed(OTHERS, forkRand(rand));
    const picnics = mixed(PICNICS, forkRand(rand));
    const lawnAt = forkPlaces(rand);
    const folkAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity') / parkScale ** 0.9, 0.225, 74, 0.011);

    const one = look.brights[0];
    const things = look.single ? [toned(look, one, 0.3), toned(look, one, 0.84), toned(look, one, 0.56)] : look.brights;
    const mono = (hue: number, level: number) => (look.single ? toned(look, one, level) : near(look, hue, level));
    const white = lerpColor(pale, '#ffffff', 0.35);
    const greens = [0, 1, 2].map((i) => lerpColor(mono([128, 100, 150][i], (night ? [0.36, 0.42, 0.32] : [0.62, 0.7, 0.56])[i]), bg, 0.12));
    const sand = lerpColor(mono(42, night ? 0.6 : 0.88), bg, 0.16);
    const leaves = [mono(135, night ? 0.3 : 0.4), mono(110, night ? 0.36 : 0.48), mono(night ? 28 : 20, 0.5)];

    const [W, H] = [3.44, 2.62];
    const [baseX, baseY] = [slideX * W, slideY * H];
    const across = (x: number, r: number) => baseY + r * H + Math.sin(x * 1.15 + r * 2.3 + bend * TAU) * 0.15 + Math.sin(x * 0.5 + r) * 0.08;
    const down = (y: number, c: number) => baseX + c * W + Math.sin(y * 1.3 + c * 1.9 + bend * 9) * 0.17;
    const queue: { layer: number; draw: () => void }[] = [];
    const long = 0.24 + shadows * 0.62;
    const dimOf = (ground: string) => lerpColor(ground, ink, 0.3);
    const rowsSeen = repeats(baseY + H / 2, H, halfY, H * 0.6);
    const colsSeen = repeats(baseX + W / 2, W, halfX, W * 0.6);

    const folkOf = (c: number, r: number, k: number, ground: string): Folk => {
      const wear = wearOf(look, folkAt(c, r, k), ground, things);
      const own = rolls(folkAt(c, r, k + 500), 3);
      const hat = distinct(wear.top, [things[Math.floor(own[0] * things.length)], white, mono(44, 0.78), ink], 80);
      return { skin: wear.skin, hair: wear.hair, top: wear.top, low: wear.low, trim: own[2] < 0.5 ? wear.trim : wear.top, hat, band: distinct(hat, [wear.top, ink, white], 80), kind: Math.floor(own[1] * 9) };
    };
    const stand = (x: number, y: number, turn: number, stance: Stance, who: Folk, dim: string, reach = 0, cast = true) => {
      if (Math.abs(x) > halfX + 1.2 || Math.abs(y) > halfY + 1.2) return;
      if (cast) queue.push({ layer: 1, draw: () => pen.at(x, y, 1, (p) => shade(p, dim, long, stance), SUN) });
      queue.push({ layer: 3, draw: () => pen.at(x, y, 0.88, (p) => folk(p, who, stance, reach), turn) });
    };

    // ── Lawns
    pen.flat(greens[0], -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (const r of rowsSeen) for (const c of colsSeen) {
      const n = 8;
      const step = (i: number) => i / n;
      pen.form(greens[wrap(c + r * 2 + Math.floor(tone * 3), 3)], (k) => {
        for (let i = 0; i <= n; i++) {
          const x = baseX + (c + step(i)) * W;
          k.lineTo(x, across(x, r));
        }
        for (let i = 0; i <= n; i++) {
          const y = baseY + (r + step(i)) * H;
          k.lineTo(down(y, c + 1), y);
        }
        for (let i = n; i >= 0; i--) {
          const x = baseX + (c + step(i)) * W;
          k.lineTo(x, across(x, r + 1));
        }
        for (let i = n; i >= 0; i--) {
          const y = baseY + (r + step(i)) * H;
          k.lineTo(down(y, c), y);
        }
        k.closePath();
      }, 0);
    }
    // ── Paths
    const paths = (width: number, color: string) => pen.stroke(color, width, (k) => {
      for (const r of repeats(baseY, H, halfY, 0.6)) for (let i = -Math.ceil(halfX / 0.2) - 1; i <= Math.ceil(halfX / 0.2) + 1; i++) {
        const spot: Dot = [i * 0.2, across(i * 0.2, r)];
        if (i === -Math.ceil(halfX / 0.2) - 1) k.moveTo(...spot);
        else k.lineTo(...spot);
      }
      for (const c of repeats(baseX, W, halfX, 0.6)) for (let i = -Math.ceil(halfY / 0.2) - 1; i <= Math.ceil(halfY / 0.2) + 1; i++) {
        const spot: Dot = [down(i * 0.2, c), i * 0.2];
        if (i === -Math.ceil(halfY / 0.2) - 1) k.moveTo(...spot);
        else k.lineTo(...spot);
      }
    });
    paths(0.47, deep(look, greens[0], 0.35));
    paths(0.43, sand);

    for (const r of rowsSeen) for (const c of colsSeen) {
      const ground = greens[wrap(c + r * 2 + Math.floor(tone * 3), 3)];
      const dim = dimOf(ground);
      const [midX, midY] = [baseX + (c + 0.5) * W, baseY + (r + 0.5) * H];
      const own = rolls(lawnAt(c, r), 24);
      const flipX = own[20] < 0.5 ? 1 : -1;
      const flipY = own[21] < 0.5 ? 1 : -1;
      // A mirrored place keeps its people and its shadows the right way round
      const place = (x: number, y: number): Dot => [midX + x * flipX, midY + y * flipY];
      const facing = (turn: number) => Math.atan2(Math.sin(turn) * flipY, Math.cos(turn) * flipX);
      const start = Math.floor(own[22] * things.length);
      const park: Park = {
        look,
        grass: ground,
        white,
        sand,
        things: things.map((_, i) => things[wrap(i + start, things.length)]),
        dim,
        roll: (k) => own[wrap(k, 20)],
        put: (layer, x, y, draw, turn = 0) => queue.push({ layer, draw: () => pen.at(...place(x, y), 1, (p) => {
          p.ctx.scale(flipX, flipY);
          draw(p);
        }, layer === 1 && turn === SUN ? SUN : 0) }),
        person: (x, y, turn, stance, k, change = {}, reach = 0) => {
          if (k >= 0 && k % 3 && rolls(folkAt(c, r, k + 900), 1)[0] > visitors) return;
          stand(...place(x, y), facing(turn), stance, { ...folkOf(c, r, k, ground), ...change }, dim, reach, k >= 0);
        },
        blanket: (x, y, turn, k, wide = 0.92, high = 0.68) => {
          const base = distinct(ground, [things[wrap(start + k, things.length)], things[wrap(start + k + 1, things.length)], white], 90);
          const a = distinct(base, [k % 2 ? white : things[wrap(start + k + 2, things.length)], white, ink], 90);
          const b = distinct(base, [things[wrap(start + k + 3, things.length)], white, ink], 80);
          const kind = [2, 8, 10, 12, 9, 7, 3, 15, 13, 5, 1, 14][wrap(k + Math.floor(own[23] * 12) + c, 12)];
          queue.push({ layer: 0.5, draw: () => pen.at(...place(x, y), 1, (p) => {
            const cloth = (k2: Ctx) => k2.roundRect(-wide / 2, -high / 2, wide, high, 0.03);
            p.flat(dim, -wide / 2 + 0.03, -high / 2 + 0.03, wide, high, 0.03);
            p.form(base, cloth);
            p.clip(cloth, () => fabric(p, kind, [-wide / 2, -high / 2, wide / 2, high / 2], base, a, b, 0.17));
            p.stroke(a, 0.035, (k2) => k2.roundRect(-wide / 2 + 0.03, -high / 2 + 0.03, wide - 0.06, high - 0.06, 0.02));
          }, turn * flipX * flipY) });
        },
        parasol: (x, y, size, k) => {
          const [px, py] = place(x, y);
          const a = distinct(ground, [things[wrap(start + k, things.length)], things[wrap(start + k + 1, things.length)], white], 90);
          queue.push({ layer: 1, draw: () => pen.disc(dim, px + Math.cos(SUN) * long * 0.7, py + Math.sin(SUN) * long * 0.7, size) });
          queue.push({ layer: 4, draw: () => pen.at(px, py, 1, (p) => parasol(p, size, a, distinct(a, [white, ...things, ink], 100)), own[k] * 0.7) });
        },
        tree: (x, y, size, k) => {
          const [px, py] = place(x, y);
          queue.push({ layer: 1, draw: () => pen.limb(dim, [[px, py], [px + Math.cos(SUN) * long * 0.9, py + Math.sin(SUN) * long * 0.9]], [size * 0.6, size * 0.94], 0) });
          queue.push({ layer: 5, draw: () => pen.at(px, py, 1, (p) => treeTop(p, size, leaves[own[k] < 0.18 ? 2 : k % 2], own[k + 4] < 0.3 ? mono(8, 0.52) : null, own[k + 1] * 6)) });
        },
        lying: (x, y, turn, k, pose, extra = {}) => {
          const wear = { ...wearOf(look, folkAt(c, r, k), ground, things), cut: 'trousers' as const };
          queue.push({ layer: 3, draw: () => pen.at(...place(x, y), 0.86, (p) => {
            p.at(0.03, 0.53, 1, (q) => drawPerson(new Pen(q.ctx, look, q.pixel, 0, dim), wear, posed(pose), {}));
            p.at(0, 0.5, 1, (q) => drawPerson(q, wear, posed(pose), extra));
          }, turn) });
        },
      };
      const even = wrap(c + r, 2) === 0;
      const which = Math.floor((c - r) / 2) + r * 3;
      (even ? picnics[wrap(which + Math.floor(firstLawn * 12), picnics.length)] : others[wrap(which + Math.floor(firstLawn * 12), others.length)])(park);
      // Trees along the paths
      park.tree(-1.34, -0.98, 0.33 + own[8] * 0.12, 1);
      if (even) park.tree(1.4, 0.0 + own[9] * 0.3, 0.3 + own[10] * 0.1, 2);
      park.tree(-0.44 + own[11] * 0.3, 1.12, 0.26 + own[12] * 0.08, 3);
      // Sunday walkers
      for (let k = 0; k < 4; k++) {
        if (rolls(folkAt(c, r, k + 700), 1)[0] > visitors) continue;
        const t = (k + 0.3 + own[13 + k] * 0.4) / 4;
        const way = own[(k * 3) % 20] < 0.5 ? 0 : Math.PI;
        const walker = folkOf(c, r, k + 60, sand);
        const lane = (way ? -1 : 1) * 0.1;
        if (k % 2) {
          const x = baseX + (c + t) * W;
          stand(x, across(x, r) + lane, way + 0.05, 'walk', walker, dimOf(sand));
        } else {
          const y = baseY + (r + t) * H;
          stand(down(y, c) + lane, y, way + Math.PI / 2, 'walk', walker, dimOf(sand));
        }
      }
    }
    queue.sort((a, b) => a.layer - b.layer);
    for (const { draw } of queue) draw();
    ctx.restore();
  },
};
