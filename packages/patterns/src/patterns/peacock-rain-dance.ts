import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'peacockSize', label: 'Peacock Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'fanPattern', label: 'Fan Pattern', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'rain', label: 'Rain', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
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

// ── Animals ─────────

type Beast = 'mouse' | 'cat' | 'dog' | 'pig' | 'frog' | 'bear' | 'rabbit' | 'goat' | 'donkey' | 'sheep';

interface Coat {
  fur: string;
  /** Stripes, patches and the like */
  mark: string;
  /** Muzzle and belly */
  soft: string;
  /** Nose and inside of the ears */
  pink: string;
}

/** An animal's head of radius one. `face` turns it from -1 to 1. */
function drawBeast(pen: Pen, kind: Beast, { fur, mark, soft, pink }: Coat, face = 0, mood: Mood = 'smile') {
  const { look } = pen;
  const line = distinct(fur, [look.ink, look.pale], 90);
  const s = face * 0.28;
  const sides = [-1, 1] as const;
  let [eyeY, gap, noseY] = [-0.06, 0.4, 0.28];
  if (kind === 'mouse') {
    for (const k of sides) {
      pen.ball(fur, k * 0.86 - s * 0.4, -0.78, 0.6, 0.62);
      pen.disc(pink, k * 0.86 - s * 0.4, -0.74, 0.38, 0.4);
    }
    pen.blob(fur, [[0, -0.92], [0.8, -0.5], [0.86, 0.16], [0.4 + s, 0.78], [s * 1.4, 0.98], [-0.4 + s, 0.78], [-0.86, 0.16], [-0.8, -0.5]]);
    pen.disc(soft, s * 1.3, 0.56, 0.42, 0.34);
    noseY = 0.42;
  } else if (kind === 'cat') {
    for (const k of sides) {
      pen.poly(fur, [[k * 0.98, 0], [k * 0.98, -1.34], [k * 0.2, -0.8]]);
      pen.facet(pink, [k * 0.84, -0.5], [k * 0.86, -1.06], [k * 0.5, -0.8]);
    }
    pen.ball(fur, 0, 0.02, 1.06, 0.9);
    for (const x of [-0.24, 0, 0.24]) pen.line(mark, 0.12, [x + s, -0.8], [x * 0.8 + s, -0.48]);
    for (const k of sides) pen.disc(soft, s * 1.2 + k * 0.2, 0.42, 0.26, 0.22);
  } else if (kind === 'dog') {
    pen.ball(fur, 0, 0, 0.92, 0.96);
    pen.disc(mark, 0.42 + s, -0.12, 0.38, 0.44);
    for (const k of sides) pen.blob(mark, [[k * 0.6, -0.86], [k * 1.12, -0.7], [k * 1.32, 0.1], [k * 1.06, 0.56], [k * 0.82, 0.1]]);
    pen.disc(soft, s * 1.3, 0.44, 0.52, 0.42);
    noseY = 0.24;
  } else if (kind === 'pig') {
    for (const k of sides) pen.blob(fur, [[k * 0.34, -0.8], [k * 0.7, -1.28], [k * 1.14, -1.02], [k * 0.94, -0.42]]);
    pen.ball(fur, 0, 0, 1.02, 0.94);
    pen.ball(mark, s * 1.5, 0.32, 0.44, 0.32);
    for (const k of sides) pen.disc(line, s * 1.5 + k * 0.16, 0.32, 0.07, 0.11);
    [eyeY, gap, noseY] = [-0.18, 0.46, 9];
  } else if (kind === 'frog') {
    for (const k of sides) pen.ball(fur, k * 0.56 + s * 0.6, -0.62, 0.42, 0.42);
    pen.ball(fur, 0, 0.06, 1.16, 0.8);
    pen.disc(soft, s * 0.6, 0.42, 0.84, 0.38);
    for (const k of sides) {
      const x = k * 0.56 + s * 0.6;
      if (mood === 'closed' || mood === 'laugh') pen.arc(line, 0.1, x, -0.62, 0.22, 0.1, Math.PI - 0.1);
      else {
        pen.disc(near(look, 52, 0.86), x, -0.64, 0.29, 0.29);
        pen.disc(look.ink, x + s * 0.4, -0.62, 0.17, 0.2);
        pen.disc(look.pale, x + s * 0.4 + 0.06, -0.7, 0.06, 0.06);
      }
      pen.disc(line, s * 1.4 + k * 0.12, -0.12, 0.05, 0.04);
    }
    const y = 0.16;
    if (mood === 'open') pen.ball(deep(look, pink, 0.4), s, y + 0.18, 0.4, 0.22, 0, 0.08);
    else if (mood === 'sour') pen.arc(line, 0.1, s, y + 0.72, 0.7, 1.28 * Math.PI, 1.72 * Math.PI);
    else pen.arc(line, 0.1, s, y - 0.62, 0.92, 0.2 * Math.PI, 0.8 * Math.PI);
    return;
  } else if (kind === 'bear') {
    for (const k of sides) {
      pen.ball(fur, k * 0.72, -0.76, 0.36, 0.36);
      pen.disc(pink, k * 0.72, -0.74, 0.19, 0.19);
    }
    pen.ball(fur, 0, 0, 1, 0.94);
    pen.disc(soft, s * 1.3, 0.4, 0.46, 0.38);
    noseY = 0.24;
  } else if (kind === 'rabbit') {
    for (const k of sides) {
      pen.blob(fur, [[k * 0.12, -0.7], [k * 0.2, -1.8], [k * 0.52, -2.1], [k * 0.72, -1.7], [k * 0.62, -0.6]]);
      pen.blob(pink, [[k * 0.28, -0.9], [k * 0.34, -1.6], [k * 0.5, -1.8], [k * 0.56, -1.5], [k * 0.48, -0.8]], 0);
    }
    pen.ball(fur, 0, 0, 0.94, 0.92);
    for (const k of sides) pen.disc(soft, s * 1.2 + k * 0.18, 0.44, 0.24, 0.2);
  } else {
    // Long faces
    const wool = kind === 'sheep';
    const up = kind === 'donkey';
    for (const k of sides) {
      if (kind === 'goat') pen.limb(mark, [[k * 0.26, -0.7], [k * 0.44, -1.5], [k * 0.86, -1.86]], [0.18, 0.14, 0.05]);
      if (up) {
        pen.blob(fur, [[k * 0.2, -0.7], [k * 0.3, -1.6], [k * 0.62, -2.06], [k * 0.86, -1.5], [k * 0.62, -0.5]]);
        pen.blob(pink, [[k * 0.38, -0.9], [k * 0.46, -1.5], [k * 0.61, -1.76], [k * 0.7, -1.4], [k * 0.54, -0.8]], 0);
      } else pen.blob(fur, [[k * 0.5, -0.5], [k * 1.2, -0.62], [k * 1.44, -0.26], [k * 0.66, -0.14]]);
    }
    pen.blob(fur, [[0, -0.9], [0.66, -0.64], [0.72, 0], [0.5 + s, 0.8], [s * 1.6, 1.12], [-0.5 + s, 0.8], [-0.72, 0], [-0.66, -0.64]]);
    pen.disc(soft, s * 1.5, 0.76, 0.46, 0.32);
    if (kind === 'goat') pen.blob(soft, [[s * 1.5 - 0.2, 1], [s * 1.5 + 0.2, 1], [s * 1.7, 1.62]]);
    if (wool) for (const [x, y, r] of [[-0.62, -0.62, 0.36], [0.62, -0.62, 0.36], [-0.3, -0.92, 0.4], [0.32, -0.92, 0.4], [0, -0.7, 0.4]]) pen.ball(mark, x, y, r, r, 0, pen.rim * 0.7);
    if (up) pen.blob(mark, [[-0.26, -0.7], [0, -1.24], [0.26, -0.7], [0.1 + s, -0.36]]);
    for (const k of sides) pen.disc(line, s * 1.5 + k * 0.16, 0.66, 0.055, 0.08);
    [eyeY, gap, noseY] = [-0.16, 0.42, 9];
  }
  for (const k of sides) {
    const x = s + k * gap;
    if (mood === 'closed' || mood === 'laugh') pen.arc(line, 0.1, x, eyeY + (mood === 'laugh' ? 0.08 : -0.06), 0.15, (mood === 'laugh' ? 1.1 : 0.1) * Math.PI, (mood === 'laugh' ? 1.9 : 0.9) * Math.PI);
    else {
      pen.disc(line, x, eyeY, 0.12, 0.155);
      pen.disc(distinct(line, [look.pale, look.ink], 90), x + 0.04, eyeY - 0.055, 0.04, 0.045);
    }
  }
  const m = s * 1.4;
  if (noseY < 5) {
    const dark = kind === 'dog' || kind === 'bear' ? look.ink : pink;
    pen.blob(dark, [[m - 0.15, noseY - 0.06], [m, noseY - 0.1], [m + 0.15, noseY - 0.06], [m, noseY + 0.1]], 0.05);
    const dim = distinct(soft, [look.ink, look.pale], 90);
    if (mood === 'open' || mood === 'laugh') pen.disc(dim, m, noseY + 0.3, 0.13, 0.15);
    else for (const k of sides) pen.arc(dim, 0.07, m + k * 0.13, noseY + 0.14, 0.13, mood === 'sour' ? 1.1 * Math.PI : 0.05, mood === 'sour' ? 1.9 * Math.PI : Math.PI - 0.05);
  } else {
    const y = kind === 'pig' ? 0.72 : 0.9;
    const dim = distinct(kind === 'pig' ? fur : soft, [look.ink, look.pale], 90);
    if (mood === 'open' || mood === 'laugh') pen.disc(dim, m, y, 0.15, 0.11);
    else pen.arc(dim, 0.08, m, y - 0.2, 0.24, 0.2 * Math.PI, 0.8 * Math.PI);
  }
  if (kind === 'cat' || kind === 'mouse') for (const k of sides) for (const y of [-0.06, 0.1]) pen.line(line, 0.035, [m + k * 0.42, noseY + 0.1 + y * 0.4], [m + k * 0.98, noseY + 0.06 + y * 1.6]);
}

/** A round bird that looks right, about one unit long, feet at zero */
function plumpBird(pen: Pen, color: string, wing: string, beak: string, own: { comb?: string; mood?: Mood; tail?: number } = {}) {
  const { look } = pen;
  for (const x of [-0.04, 0.1]) pen.line(beak, 0.035, [x, -0.2], [x, 0], [x + 0.09, 0]);
  pen.blob(wing, [[-0.24, -0.36], [-0.62, -0.5 - (own.tail ?? 0)], [-0.6, -0.34 - (own.tail ?? 0) * 0.6], [-0.3, -0.2]]);
  if (own.comb) for (const [x, y] of [[0.17, -0.92], [0.27, -0.95], [0.36, -0.9]]) pen.ball(own.comb, x, y, 0.06, 0.08);
  pen.poly(beak, [[0.4, -0.82], [0.58, -0.74], [0.4, -0.68]]);
  pen.blob(color, [[0.26, -0.92], [0.42, -0.8], [0.4, -0.6], [0.4, -0.36], [0.14, -0.14], [-0.2, -0.18], [-0.38, -0.4], [-0.1, -0.52], [0.1, -0.7], [0.14, -0.86]]);
  if (own.comb) pen.blob(own.comb, [[0.38, -0.68], [0.44, -0.6], [0.38, -0.52], [0.34, -0.6]]);
  pen.blob(wing, [[0.18, -0.46], [0.08, -0.26], [-0.2, -0.22], [-0.44, -0.36], [-0.12, -0.52]]);
  const line = distinct(color, [look.ink, look.pale], 90);
  if (own.mood === 'closed') pen.arc(line, 0.025, 0.3, -0.79, 0.04, 0.1, Math.PI - 0.1);
  else pen.disc(line, 0.3, -0.78, 0.035, 0.04);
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

// ── The fans, radius one, opened upwards ─────────

interface Plumes {
  /** The feathers, a second tone, the rings of the eyes from outside to inside */
  a: string;
  b: string;
  gold: string;
  iris: string;
  pupil: string;
}

const OPEN = 1.78;
/** Angle of a place on the fan from -1 to 1 */
const spread = (t: number) => -Math.PI / 2 + t * OPEN;
const row = (count: number) => Array.from({ length: count }, (_, i) => (count > 1 ? (i / (count - 1)) * 2 - 1 : 0));

function eye(pen: Pen, { gold, iris, pupil }: Plumes, r: number, t: number, size: number) {
  const angle = spread(t);
  const [x, y] = polar(r, angle);
  pen.disc(gold, x, y, size, size * 0.8, angle);
  if (pen.pixel * size < 3) return;
  pen.disc(iris, ...polar(r - size * 0.1, angle), size * 0.68, size * 0.56, angle);
  pen.disc(pupil, ...polar(r - size * 0.22, angle), size * 0.38, size * 0.32, angle);
}

/** A half ring between two radii */
const band = (inner: number, outer: number, from = -1, to = 1) => (c: Ctx) => {
  c.arc(0, 0, outer, spread(from), spread(to));
  c.arc(0, 0, inner, spread(to), spread(from), true);
  c.closePath();
};
const drop = (from: number, to: number, wide: number, t: number) => (c: Ctx) => {
  const angle = spread(t);
  const [nx, ny] = [-Math.sin(angle) * wide, Math.cos(angle) * wide];
  const [x0, y0] = polar(from, angle);
  const [x1, y1] = polar(to, angle);
  const [mx, my] = polar(mix(from, to, 0.72), angle);
  c.moveTo(x0, y0);
  c.quadraticCurveTo(mx + nx * 1.25, my + ny * 1.25, x1, y1);
  c.quadraticCurveTo(mx - nx * 1.25, my - ny * 1.25, x0, y0);
};

/** The outline with one bump for every feather */
const scallops = (count: number, r: number) => (c: Ctx) => {
  const wide = (r * OPEN) / (count - 1);
  c.moveTo(0, 0);
  for (const t of row(count)) {
    const angle = spread(t);
    const [x, y] = polar(r, angle);
    c.arc(x, y, wide * 1.02, angle - Math.PI / 2, angle + Math.PI / 2);
  }
  c.closePath();
};

const FANS: readonly ((pen: Pen, plumes: Plumes, detail: number) => void)[] = [
  (pen, plumes, detail) => { // Three rings of eyes on long quills
    const count = 11 + Math.round(detail * 4) * 2;
    pen.form(plumes.a, scallops(count, 0.88));
    pen.form(plumes.b, scallops(count - 4, 0.56), 0);
    for (const t of row(count)) pen.line(plumes.gold, 0.012, [0, 0], polar(0.86, spread(t)));
    row(count).forEach((t, i) => eye(pen, plumes, i % 2 ? 0.86 : 0.88, t, 0.105));
    for (const t of row(count - 3)) eye(pen, plumes, 0.65, t, 0.08);
    for (const t of row(count - 6)) eye(pen, plumes, 0.45, t, 0.058);
  },
  (pen, plumes, detail) => { // Broad leaves in two tones, each with one large eye
    const count = 9 + Math.round(detail * 2) * 2;
    for (const pass of [0, 1]) row(count).forEach((t, i) => {
      if (i % 2 === pass) return;
      pen.form(pass ? plumes.a : plumes.b, drop(0.05, pass ? 1.02 : 0.95, 0.19, t));
      for (const r of [0.24, 0.36, 0.48]) if (pass) for (const k of [-1, 1]) pen.line(plumes.gold, 0.014, polar(r, spread(t)), polar(r + 0.09, spread(t + k * 0.05)));
      eye(pen, plumes, pass ? 0.76 : 0.72, t, 0.115);
    });
  },
  (pen, plumes, detail) => { // Scales in rings
    const count = 11 + Math.round(detail * 3) * 2;
    [0.9, 0.72, 0.55, 0.39].forEach((r, ring) => {
      const n = count - ring * 2;
      pen.form(ring % 2 ? plumes.b : plumes.a, scallops(n, r), pen.rim * 0.7);
      for (const t of row(n)) {
        const angle = spread(t);
        const w = (r * OPEN) / (n - 1);
        pen.disc(ring % 2 ? plumes.iris : plumes.gold, ...polar(r + w * 0.35, angle), w * 0.5);
        pen.disc(plumes.pupil, ...polar(r + w * 0.35, angle), w * 0.24);
      }
    });
  },
  (pen, plumes, detail) => { // Bands with triangles, drops around them
    const count = 13 + Math.round(detail * 3) * 2;
    row(count).forEach((t, i) => {
      pen.form(i % 2 ? plumes.a : plumes.gold, drop(0.5, 1.04, 0.1, t), pen.rim * 0.7);
      pen.disc(i % 2 ? plumes.gold : plumes.iris, ...polar(0.87, spread(t)), 0.045);
    });
    pen.form(plumes.a, band(0, 0.74));
    pen.form(plumes.b, band(0, 0.56), 0);
    pen.form(plumes.gold, (c) => {
      for (const t of row(count - 1)) {
        c.moveTo(...polar(0.56, spread(t - 0.055)));
        c.lineTo(...polar(0.71, spread(t)));
        c.lineTo(...polar(0.56, spread(t + 0.055)));
        c.closePath();
      }
    }, 0);
    for (const t of row(count - 5)) eye(pen, plumes, 0.42, t, 0.075);
    pen.arc(plumes.gold, 0.03, 0, 0, 0.56, spread(-1), spread(1));
    pen.arc(plumes.gold, 0.02, 0, 0, 0.27, spread(-1), spread(1));
  },
  (pen, plumes, detail) => { // Large flowers on a striped fan
    const count = 7 + Math.round(detail) * 2;
    pen.form(plumes.a, band(0, 0.86));
    row(25).forEach((t, i) => {
      if (i % 2 && i < 24) pen.form(plumes.b, (c) => {
        c.moveTo(0, 0);
        c.arc(0, 0, 0.86, spread(t), spread(t + 2 / 24));
        c.closePath();
      }, 0);
    });
    for (const t of row(count)) {
      const [x, y] = polar(0.86, spread(t));
      for (let k = 0; k < 7; k++) pen.ball(plumes.gold, x + Math.cos(k * 0.898) * 0.095, y + Math.sin(k * 0.898) * 0.095, 0.052, 0.052, 0, pen.rim * 0.5);
      pen.disc(plumes.iris, x, y, 0.085);
      pen.disc(plumes.pupil, x, y, 0.045);
    }
    for (const t of row(count - 2)) eye(pen, plumes, 0.56, t, 0.085);
    pen.form(plumes.gold, band(0.3, 0.35), 0);
  },
  (pen, plumes, detail) => { // Zigzags that run around
    const count = 13 + Math.round(detail * 3) * 2;
    pen.form(plumes.a, scallops(count, 0.9));
    for (const t of row(count)) eye(pen, plumes, 0.9, t, 0.085);
    for (const [r, tone] of [[0.74, plumes.gold], [0.62, plumes.b], [0.5, plumes.gold], [0.38, plumes.iris]] as const) pen.stroke(tone, 0.055, (c) => {
      const n = 26;
      for (let i = 0; i <= n; i++) c.lineTo(...polar(r + (i % 2 ? 0.05 : -0.03), spread((i / n) * 2 - 1)));
    });
  },
  (pen, plumes, detail) => { // Checks, and a wreath of round eyes
    const n = 14 + Math.round(detail * 3) * 2;
    pen.form(plumes.b, band(0, 0.8));
    [0.24, 0.38, 0.52, 0.66].forEach((r, ring) => pen.form(plumes.a, (c) => {
      for (let i = ring % 2; i < n; i += 2) {
        const [from, to] = [spread((i / n) * 2 - 1), spread(((i + 1) / n) * 2 - 1)];
        c.moveTo(...polar(r, from));
        c.arc(0, 0, r + 0.14, from, to);
        c.arc(0, 0, r, to, from, true);
        c.closePath();
      }
    }, 0));
    for (const t of row(11 + Math.round(detail) * 2)) {
      pen.ball(plumes.a, ...polar(0.86, spread(t)), 0.135);
      eye(pen, plumes, 0.87, t, 0.1);
    }
  },
];

/** One feather that has to do for all of them */
const onlyFeather = (pen: Pen, plumes: Plumes) => {
  pen.curve(deep(pen.look, plumes.a, 0.3), 0.03, [[0, 0], [0.06, -0.4], [0, -0.8]]);
  for (let i = 0; i < 6; i++) for (const k of [-1, 1]) pen.limb(plumes.b, [[0.04, -0.3 - i * 0.07], [0.04 + k * 0.13, -0.4 - i * 0.07]], [0.016, 0.01], 0);
  pen.form(plumes.a, (c) => c.ellipse(0, -0.86, 0.17, 0.21, 0, 0, TAU));
  pen.disc(plumes.gold, 0, -0.85, 0.12, 0.14);
  pen.disc(plumes.iris, 0, -0.83, 0.08, 0.095);
  pen.disc(plumes.pupil, 0, -0.81, 0.045, 0.05);
};

/** The dancer in front of the fan, feet at zero, the root of the fan at 0.36 */
function dancer(pen: Pen, body: string, trim: string, step: number, mood: 'open' | 'closed', fan: (pen: Pen) => void) {
  const { look } = pen;
  const beak = near(look, 38, 0.66);
  pen.at(0, -0.36, 1, fan, step * 0.05);
  const foot = (x: number, lift: number) => {
    pen.limb(beak, [[x * 0.6, -0.24], [x * 1.5, -0.14 - lift * 0.5], [x, -lift]], [0.02, 0.016, 0.014]);
    for (const d of [-0.055, 0, 0.055]) pen.line(beak, 0.022, [x, -lift], [x + d, -lift + 0.028]);
  };
  foot(-0.09, step > 0 ? 0.1 : 0);
  foot(0.09, step > 0 ? 0 : 0.1);
  for (const k of [-1, 1]) pen.blob(near(look, 26, 0.5), [[k * 0.1, -0.44], [k * 0.3, -0.42], [k * 0.33, -0.28], [k * 0.16, -0.24]]);
  const chest: Dot[] = [[0, -0.6], [0.13, -0.5], [0.19, -0.33], [0.12, -0.18], [0, -0.14], [-0.12, -0.18], [-0.19, -0.33], [-0.13, -0.5]];
  pen.blob(body, chest);
  const s = step * 0.05;
  pen.limb(body, [[0, -0.42], [-s, -0.62], [s * 1.2, -0.8]], [0.12, 0.07, 0.055]);
  pen.clip((c) => traceSmooth(c, chest), () => {
    pen.disc(body, 0, -0.5, 0.11, 0.09);
    for (const [y, n] of [[-0.36, 2], [-0.28, 3], [-0.2, 2]] as const) for (let i = 0; i < n; i++) pen.arc(trim, 0.018, (i - (n - 1) / 2) * 0.1, y, 0.042, 0.15 * Math.PI, 0.85 * Math.PI);
  });
  pen.at(s * 1.2, -0.84, 1, (h) => {
    for (const a of [-0.5, -0.25, 0, 0.25, 0.5]) {
      const [x, y] = polar(0.19, a - Math.PI / 2);
      h.line(deep(look, body, 0.3), 0.012, [0, -0.05], [x, y]);
      h.disc(trim, x, y, 0.026);
    }
    h.ball(body, 0, 0, 0.088, 0.085);
    const white = lerpColor(look.pale, '#ffffff', 0.3);
    for (const k of [-1, 1]) {
      h.disc(white, k * 0.042, -0.012, 0.034, 0.036);
      if (mood === 'closed') h.arc(look.ink, 0.013, k * 0.042, -0.014, 0.02, 0.2, Math.PI - 0.2);
      else h.disc(look.ink, k * 0.04, -0.01, 0.017);
    }
    if (mood === 'open') h.poly(deep(look, beak, 0.35), [[-0.028, 0.03], [0.028, 0.03], [0, 0.1]], 0);
    h.poly(beak, [[-0.036, 0.018], [0.036, 0.018], [0, 0.066]], pen.rim * 0.6);
  }, step * 0.12);
}

// ── The audience ─────────

interface Court {
  look: Look;
  white: string;
  leaf: string;
  any: (k: number) => string;
  person: (pen: Pen, k: number, pose: Partial<Pose>, change?: Partial<Wear>, extra?: Extras) => void;
}
type Viewer = (pen: Pen, court: Court) => void;

const canopy = (pen: Pen, x: number, y: number, r: number, a: string, b: string, wood: string) => {
  pen.limb(wood, [[x, y + r * 1.5], [x, y]], [0.013, 0.013]);
  const dome = (c: Ctx) => {
    c.moveTo(x - r, y);
    c.bezierCurveTo(x - r * 0.9, y - r * 1.06, x + r * 0.9, y - r * 1.06, x + r, y);
    for (let i = 3; i >= -3; i -= 2) c.quadraticCurveTo(x + (i * r) / 4, y - r * 0.2, x + ((i - 1) * r) / 4, y);
    c.closePath();
  };
  pen.form(a, dome);
  pen.clip(dome, () => {
    for (const k of [-0.5, 0.5]) pen.form(b, (c) => {
      c.moveTo(x, y - r * 0.9);
      c.quadraticCurveTo(x + k * r * 0.8, y - r * 0.6, x + k * r * 0.96, y + 0.1);
      c.lineTo(x + k * r * 0.1, y + 0.1);
      c.closePath();
    }, 0);
    pen.stroke(b, 0.03, (c) => c.ellipse(x, y + 0.02, r * 0.97, r * 0.5, 0, Math.PI, TAU));
  });
};
const bigLeaf = (pen: Pen, x: number, y: number, long: number, leaf: string) => {
  pen.blob(leaf, [[x - long, y + 0.06], [x - long * 0.5, y - 0.14], [x + long * 0.3, y - 0.16], [x + long, y + 0.02], [x + long * 0.3, y + 0.03], [x - long * 0.4, y + 0.04]]);
  pen.curve(light(pen.look, leaf, 0.4), 0.018, [[x - long * 0.9, y + 0.04], [x, y - 0.06], [x + long * 0.9, y + 0.01]]);
};
const sash = (color: string) => (pen: Pen) => pen.limb(color, [[-0.06, 0.02], [0.03, 0.14], [0.08, 0.3]], [0.034, 0.04, 0.044], 0);

const VIEWERS: readonly Viewer[] = [
  (pen, h) => { // Two below one umbrella
    pen.at(-0.17, 0, 1, (p) => h.person(p, 1, { hands: [[-0.14, -0.48], [0.17, -0.62]], arms: [1, -1], face: 0.3, nod: -0.05 }, { child: false, cut: 'dress', style: 2, beard: 0 }, { torso: sash(h.any(2)) }));
    pen.at(0.19, 0, 0.96, (p) => h.person(p, 2, { hands: [[-0.15, -0.6], [0.14, -0.46]], arms: [1, -1], face: -0.2 }, { child: false }, { mood: 'laugh' }));
    canopy(pen, 0.01, -1.06, 0.46, h.any(0), distinct(h.any(0), [h.any(1), h.white], 90), deep(h.look, near(h.look, 28, 0.4), 0.2));
  },
  (pen, h) => { // The tailor takes notes
    const wool = h.any(0);
    pen.at(0, 0, 1, (p) => h.person(p, 1, { hands: [[-0.05, -0.55], [0.13, -0.58]], arms: [1, -1], face: 0.5, nod: -0.03 }, { child: false, specs: true, beard: 1, cut: 'jacket', style: 6, top: wool }, { mood: 'calm', torso: (q) => q.stroke(near(h.look, 46, 0.76), 0.024, (c) => {
      c.moveTo(-0.055, 0.3);
      c.quadraticCurveTo(-0.07, -0.02, 0, -0.005);
      c.quadraticCurveTo(0.07, -0.02, 0.055, 0.26);
    }) }));
    pen.at(0.13, -0.62, 1, (p) => {
      p.box(h.white, -0.13, -0.18, 0.27, 0.22, 0.015);
      const tone = near(h.look, 215, 0.4);
      p.poly(tone, [[-0.015, -0.12], [0.025, -0.12], [0.08, 0], [-0.07, 0]], 0.008);
      for (const x of [-0.04, 0.005, 0.05]) p.disc(near(h.look, 46, 0.76), x, -0.022, 0.012);
      p.limb(near(h.look, 6, 0.5), [[0.1, -0.02], [0.17, -0.13]], [0.01, 0.01]);
    }, 0.1);
  },
  (pen, h) => { // The hens discuss
    const comb = near(h.look, 4, 0.5);
    const beak = near(h.look, 40, 0.7);
    const brown = lerpColor(near(h.look, 22, 0.42), h.look.ink, 0.1);
    pen.at(-0.27, 0, 0.56, (p) => plumpBird(p, h.white, light(h.look, brown, 0.55), beak, { comb, tail: 0.1 }));
    pen.at(0.3, 0, 0.6, (p) => plumpBird(p, brown, deep(h.look, brown, 0.3), beak, { comb, mood: 'closed', tail: 0.12 }), 0, true);
    pen.at(0.02, 0.1, 0.34, (p) => plumpBird(p, near(h.look, 46, 0.78), near(h.look, 40, 0.66), beak));
  },
  (pen, h) => { // The frog keeps time
    const skin = h.leaf;
    const coat = { fur: skin, mark: deep(h.look, skin, 0.3), soft: light(h.look, skin, 0.6), pink: near(h.look, 8, 0.6) };
    pen.ball(lerpColor(h.look.ink, h.look.pale, 0.55), 0, -0.04, 0.3, 0.12);
    for (const k of [-1, 1]) {
      pen.limb(skin, [[k * 0.09, -0.26], [k * 0.25, -0.3], [k * 0.17, -0.12]], [0.07, 0.055, 0.035]);
      pen.ball(skin, k * 0.2, -0.12, 0.085, 0.03);
    }
    pen.blob(h.look.ink, [[0, -0.62], [0.15, -0.44], [0.14, -0.18], [0, -0.13], [-0.14, -0.18], [-0.15, -0.44]]);
    pen.facet(h.white, [-0.06, -0.56], [0.06, -0.56], [0, -0.26]);
    pen.poly(near(h.look, 4, 0.5), [[-0.06, -0.55], [0.06, -0.49], [0.06, -0.55], [-0.06, -0.49]], 0.01);
    pen.limb(skin, [[-0.12, -0.46], [-0.3, -0.48], [-0.34, -0.66]], [0.035, 0.03, 0.03]);
    pen.limb(skin, [[0.12, -0.46], [0.3, -0.56], [0.28, -0.76]], [0.035, 0.03, 0.03]);
    pen.limb(h.white, [[0.26, -0.72], [0.4, -1.02]], [0.012, 0.008]);
    for (const r of [0.13, 0.2]) pen.arc(h.white, 0.018, 0.38, -0.98, r, -1.2, 0.3);
    pen.at(0, -0.7, 0.2, (p) => drawBeast(p, 'frog', coat, 0, 'closed'), 0, false, pen.rim / 0.2);
  },
  (pen, h) => { // A fan of leaves does as well
    for (let i = -4; i <= 4; i++) pen.at(0, -0.36, 1, (p) => p.form(i % 2 ? h.leaf : light(h.look, h.leaf, 0.3), (c) => {
      c.moveTo(0, 0);
      c.quadraticCurveTo(0.12, -0.36, 0, -0.56);
      c.quadraticCurveTo(-0.12, -0.36, 0, 0);
    }), i * 0.36);
    pen.at(0, 0, 0.86, (p) => h.person(p, 1, { hands: [[-0.26, -0.62], [0.26, -0.62]], arms: [1, -1], feet: [[-0.07, 0], [0.13, -0.12]], legs: [0, -1], face: 0, nod: 0.08 }, { child: true, beard: 0, style: 3, cut: 'dress' }, { mood: 'laugh' }));
  },
  (pen, h) => { // The drummer
    pen.at(0, 0, 1, (p) => h.person(p, 1, { hands: [[-0.21, -0.48], [0.21, -0.48]], arms: [1, -1], face: 0, nod: 0.08 }, { child: false, beard: 1, cut: 'coat' }, { mood: 'closed', hat: (q) => {
      q.blob(h.any(1), [[-1.06, -0.3], [-0.9, -1.0], [0, -1.36], [0.9, -1.0], [1.06, -0.3], [0, -0.56]]);
      q.curve(h.white, 0.14, [[-0.9, -0.56], [0, -1.1], [0.84, -0.84]]);
    }, lap: (q) => {
      const shell = near(h.look, 14, 0.42);
      q.blob(shell, [[-0.2, -0.53], [0, -0.58], [0.2, -0.53], [0.2, -0.39], [0, -0.34], [-0.2, -0.39]]);
      for (const k of [-1, 1]) q.ball(h.white, k * 0.2, -0.46, 0.035, 0.08);
      for (const x of [-0.12, -0.04, 0.04, 0.12]) q.line(near(h.look, 46, 0.76), 0.014, [x - 0.03, -0.54], [x + 0.03, -0.38]);
    } }));
  },
  (pen, h) => { // Grandmother and grandchild below a leaf
    pen.at(0.21, 0, 0.88, (p) => h.person(p, 2, { hands: [[-0.17, -0.6], [0.24, -0.86]], arms: [1, 1], face: -0.4 }, { child: true, beard: 0 }, { mood: 'open' }));
    pen.at(-0.14, 0, 0.98, (p) => h.person(p, 1, { hands: [[-0.17, -0.94], [0.2, -0.54]], arms: [-1, -1], face: 0.35 }, { child: false, cut: 'dress', style: 1, beard: 0, specs: true, hair: lerpColor(h.look.pale, h.look.ink, 0.16) }, { torso: sash(h.white) }));
    bigLeaf(pen, 0, -1.02, 0.5, h.leaf);
  },
  (pen, h) => { // Into the puddle with both feet
    const drop = light(h.look, near(h.look, 205, 0.7), 0.4);
    pen.at(0, -0.14, 0.86, (p) => h.person(p, 1, { hands: [[-0.25, -0.98], [0.25, -0.98]], arms: [-1, 1], feet: [[-0.13, -0.06], [0.13, -0.06]], legs: [1, -1], face: 0 }, { child: true, beard: 0, cut: 'trousers' }, { mood: 'laugh' }));
    for (const k of [-1, 1]) for (const [x, y, r] of [[0.16, -0.06, 0.03], [0.27, -0.16, 0.034], [0.36, -0.06, 0.026]]) pen.ball(drop, k * x, y, r * 0.8, r * 1.2, k * 0.5, pen.rim * 0.5);
  },
];

const cloudFace = (pen: Pen, color: string, line: string) => {
  for (const pass of [1, 0]) for (const [x, y, r] of [[-0.42, 0.04, 0.2], [-0.2, -0.13, 0.25], [0.12, -0.17, 0.28], [0.42, 0, 0.23], [0, 0.08, 0.26]]) pen.ball(color, x, y, r, r, 0, pass ? pen.rim * 2 : 0);
  for (const k of [-1, 1]) {
    pen.arc(line, 0.026, k * 0.13, -0.05, 0.045, 1.1 * Math.PI, 1.9 * Math.PI);
    pen.disc(withAlpha(near(pen.look, 8, 0.6), 0.5), k * 0.22, 0.04, 0.045, 0.03);
  }
  pen.arc(line, 0.026, 0, 0.01, 0.08, 0.15 * Math.PI, 0.85 * Math.PI);
};

// scheme-mode: semantic — blue and green birds below a warm sky
export const peacockRainDance: PatternGenerator = {
  name: 'peacock-rain-dance',
  displayName: 'Peacock Rain Dance',
  description:
    'The first rain is coming and the peacocks dance in rows below the arches: a young one has only one feather and gives his all, a frog keeps time, a tailor takes notes, the hens discuss, and a cloud stays for the encore.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const peacockSize = getParam(options, paramDefs, 'peacockSize');
    const detail = getParam(options, paramDefs, 'fanPattern');
    const rain = getParam(options, paramDefs, 'rain');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, firstViewer, firstFan, wallRoll] = rolls(forkRand(rand), 5);
    const viewers = mixed(VIEWERS, forkRand(rand));
    const fans = mixed(FANS, forkRand(rand));
    const birdAt = forkPlaces(rand);
    const viewerAt = forkPlaces(rand);
    const dropAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.275, 74, 0.013);

    const one = look.brights[0];
    const white = lerpColor(pale, '#ffffff', 0.3);
    const mono = (level: number, hue: number) => (look.single ? toned(look, one, level) : near(look, hue, level));
    const sky = lerpColor(mono(night ? 0.5 : 0.82, night ? 22 : 36), bg, 0.18);
    const glowSky = lerpColor(mono(night ? 0.42 : 0.7, 14), bg, 0.14);
    const blue = mono(0.32, 220);
    const green = mono(0.46, 160);
    const gold = mono(0.78, 46);
    const leaf = mono(0.5, 125);
    const plumes: Plumes[] = [
      { a: green, b: deep(look, green, 0.35), gold, iris: mono(0.62, 190), pupil: deep(look, blue, 0.4) },
      { a: blue, b: mono(0.52, 195), gold, iris: mono(0.52, 10), pupil: deep(look, blue, 0.55) },
      { a: mono(0.4, 180), b: mono(0.6, 150), gold, iris: blue, pupil: white },
      { a: mono(0.34, 290), b: mono(0.5, 215), gold, iris: green, pupil: deep(look, blue, 0.5) },
      { a: white, b: lerpColor(white, mono(0.6, 200), 0.36), gold, iris: green, pupil: blue },
    ];
    const walls = [0, 1, 2].map((i) => {
      const base = lerpColor(mono((night ? [0.36, 0.5, 0.3] : [0.56, 0.86, 0.68])[i], [6, 46, 340][i]), bg, 0.12);
      return { base, a: lerpColor(base, i === 1 ? mono(0.5, 10) : pale, 0.42), b: lerpColor(base, ink, 0.3), kind: [10, 14, 3][i], trim: distinct(base, [white, gold, ink], 60) };
    });
    const floor = lerpColor(mono(night ? 0.28 : 0.5, 195), bg, 0.16);

    const [stepX, stepY] = [1.62, 1.86];
    const [baseX, baseY] = [slideX * stepX, slideY * stepY];
    const slant = 0.22;
    for (const r of repeats(baseY, stepY, halfY, stepY)) {
      const y = baseY + r * stepY;
      const wall = walls[wrap(r + Math.floor(wallRoll * 3), 3)];
      const [left, wide] = [-halfX - 0.1, halfX * 2 + 0.2];
      const top = y - stepY + 0.2;
      if (y < -halfY - 0.5 || top > halfY + 0.2) continue;
      // ── The sky behind the arches, in steps
      pen.flat(sky, left, top, wide, stepY);
      pen.flat(lerpColor(sky, glowSky, 0.5), left, y - 0.8, wide, 0.4);
      pen.flat(glowSky, left, y - 0.5, wide, 0.4);
      const cols = repeats(baseX + (wrap(r, 2) * stepX) / 2, stepX, halfX, stepX);
      const colX = (c: number) => baseX + (c + wrap(r, 2) / 2) * stepX;
      for (const c of cols) { // Trees far away
        const x = colX(c) + 0.62;
        pen.limb(deep(look, leaf, 0.5), [[x, y - 0.15], [x + 0.03, y - 0.75]], [0.035, 0.025], 0);
        for (const [dx, dy, s] of [[-0.18, -0.72, 0.2], [0.18, -0.76, 0.21], [0, -0.92, 0.24]]) pen.disc(lerpColor(leaf, glowSky, 0.24), x + dx, y + dy, s, s * 0.86);
      }
      // ── The wall with its openings
      const arch = (c: Ctx, x: number, more: number) => {
        const w = 0.68 + more;
        const [foot, spring, crown] = [y - 0.1, y - 0.86, y - 1.5 - more];
        c.moveTo(x - w, foot);
        c.lineTo(x - w, spring);
        // Three foils on each side and a point
        const points: Dot[] = [[-w, spring], [-w * 0.84, spring - 0.3], [-w * 0.46, spring - 0.5], [0, crown], [w * 0.46, spring - 0.5], [w * 0.84, spring - 0.3], [w, spring]];
        for (let i = 1; i < points.length; i++) {
          const [a, b] = [points[i - 1], points[i]];
          const [mx, my] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
          const out = Math.hypot(mx, my - spring) || 1;
          c.quadraticCurveTo(x + mx + (mx / out) * 0.13, my + ((my - spring) / out) * 0.13, x + b[0], b[1]);
        }
        c.lineTo(x + w, foot);
        c.closePath();
      };
      const { ctx: raw } = pen;
      raw.save();
      raw.beginPath();
      raw.rect(left, top, wide, y - 0.1 - top);
      for (const col of cols) arch(raw, colX(col), 0);
      raw.clip('evenodd');
      fabric(pen, wall.kind, [left, top, left + wide, y - 0.1], wall.base, wall.a, wall.b, 0.17);
      raw.restore();
      for (const c of cols) {
        pen.stroke(deep(look, wall.trim, 0.6), 0.085, (k) => arch(k, colX(c), 0.02));
        pen.stroke(wall.trim, 0.055, (k) => arch(k, colX(c), 0.02));
        const x = colX(c) + stepX / 2;
        pen.box(wall.trim, x - 0.13, y - 0.92, 0.26, 0.09, 0.02);
        pen.box(wall.trim, x - 0.13, y - 0.2, 0.26, 0.12, 0.02);
      }
      // ── The wet court
      pen.box(floor, left, y - 0.1, wide, 0.32);
      for (const c of repeats(baseX, 0.54, halfX)) {
        const [a, b, d] = rolls(dropAt(c, r, 1), 3);
        const x = baseX + (c + a) * 0.54;
        const at = y + 0.02 + b * 0.16;
        pen.disc(lerpColor(floor, pale, 0.2), x, at, 0.18 + d * 0.1, 0.035);
        if (d < rain) for (const s of [0.05, 0.1]) pen.stroke(lerpColor(floor, pale, 0.6), 0.012, (k) => k.ellipse(x, at, s, s * 0.3, 0, 0, TAU));
      }

      // ── The dancers
      for (const c of cols) {
        const own = rolls(birdAt(c, r), 6);
        const x = colX(c);
        if (Math.abs(x) > halfX + 1.1) continue;
        const kind = wrap(c + r * 3, 7);
        const feathers = plumes[wrap(c * 2 + r + Math.floor(own[0] * 2), plumes.length)];
        const body = feathers.a === blue || feathers.a === white ? mono(0.4, 205) : blue;
        const step = own[1] < 0.5 ? 1 : -1;
        if (kind === 5) { // The cloud stays for the encore
          pen.at(x, y - 0.98, 0.98, (p) => cloudFace(p, lerpColor(white, blue, 0.2), ink));
          pen.at(x, y + 0.04, 0.72, (p) => dancer(p, body, gold, step, 'closed', () => undefined));
          for (let i = 0; i < 5; i++) pen.limb(white, [[x - 0.4 + i * 0.2, y - 0.62], [x - 0.42 + i * 0.2, y - 0.55]], [0.012, 0.018], 0);
          continue;
        }
        pen.disc(withAlpha(ink, 0.2), x, y + 0.05, 0.42, 0.05);
        if (kind === 2) { // Only one feather, but how
          pen.at(x, y - 0.03, 0.9, (p) => {
            for (const k of [-1, 1]) for (const a of [0.45, 0.75, 1.05]) p.line(white, 0.03, polar(0.62, -Math.PI / 2 + k * a, 0, -0.42), polar(0.76, -Math.PI / 2 + k * a, 0, -0.42));
            dancer(p, body, gold, step, 'open', (q) => onlyFeather(q, plumes[0]));
          }, step * 0.1);
          continue;
        }
        const fan = fans[wrap(c + r * 2 + Math.floor(firstFan * 7), fans.length)];
        pen.at(x, y + 0.04, 0.9 * peacockSize, (p) => dancer(p, body, gold, step, own[2] < 0.35 ? 'closed' : 'open', (q) => fan(q, feathers, detail)), step * (0.02 + own[3] * 0.05));
      }
      // ── Everybody who has come to see it
      for (const c of cols) {
        const own = rolls(viewerAt(c, r), 3);
        const x = colX(c) + stepX / 2;
        if (Math.abs(x) > halfX + 0.6) continue;
        const start = Math.floor(own[0] * 20);
        const viewer = viewers[wrap(c + r * 5 + Math.floor(firstViewer * 40), viewers.length)];
        pen.disc(withAlpha(ink, 0.2), x, y + 0.17, 0.3, 0.045);
        pen.at(x, y + 0.17, 0.76, (p) => viewer(p, {
          look,
          white,
          leaf,
          any: (k) => distinct(wall.base, [look.brights[wrap(start + k, look.brights.length)], look.brights[wrap(start + k + 1, look.brights.length)], white, ink], 70),
          person: (q, k, pose, change = {}, extra = {}) => {
            const wear = wearOf(look, viewerAt(c, r, k), wall.base);
            drawPerson(q, { ...wear, ...(change.child ? { hair: distinct(wear.skin, [look.hairs[wrap(c + k, 5)], look.hairs[0], look.hairs[4]], 55) } : {}), ...change }, posed(pose), extra);
          },
        }), 0, own[1] < 0.5);
      }
    }
    // ── The rain falls across everything
    const wet = withAlpha(white, night ? 0.6 : 0.78);
    if (rain > 0) pen.stroke(wet, 0.017, (k) => {
      const gap = 0.42;
      for (const r of repeats(baseY, gap, halfY)) for (const c of repeats(baseX, gap, halfX)) {
        const [a, b, d, e] = rolls(dropAt(c, r, 2), 4);
        if (e > rain) continue;
        const [x, y] = [baseX + (c + a) * gap, baseY + (r + b) * gap];
        const long = 0.12 + d * 0.16;
        k.moveTo(x, y);
        k.lineTo(x - slant * long, y + long);
      }
    });
    ctx.restore();
  },
};
