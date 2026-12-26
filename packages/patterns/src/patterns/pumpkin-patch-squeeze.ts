import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pumpkinSize', label: 'Pumpkin Size', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'squeeze', label: 'Squeeze', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'farmLife', label: 'Farm Life', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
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

/** Ways to lay a cat's coat on its body */
const coatOf = (look: Look, fur: string, mark?: string): Coat => ({
  fur,
  mark: mark ?? deep(look, fur, 0.34),
  soft: lerpColor(fur, look.pale, 0.62),
  pink: look.single ? lerpColor(fur, look.pale, 0.4) : near(look, 8, 0.62),
});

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

interface Plate {
  x: number;
  y: number;
  corners: Dot[];
  /** Radius of the largest circle around the middle */
  room: number;
}

/** The part of the plane that is nearer to this seed than to its neighbours, set in by half a gap */
function plateOf(seedAt: (c: number, r: number) => Dot, col: number, row: number, gap: number): Plate {
  const [x, y] = seedAt(col, row);
  let corners: Dot[] = [[-2, -2], [2, -2], [2, 2], [-2, 2]];
  for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) {
    if (!r && !c) continue;
    const [ox, oy] = seedAt(col + c, row + r);
    const [dx, dy] = [ox - x, oy - y];
    const far = Math.hypot(dx, dy);
    const [nx, ny, limit] = [dx / far, dy / far, far / 2 - gap / 2];
    const next: Dot[] = [];
    corners.forEach((p, i) => {
      const q = corners[(i + 1) % corners.length];
      const [a, b] = [p[0] * nx + p[1] * ny - limit, q[0] * nx + q[1] * ny - limit];
      if (a <= 0) next.push(p);
      if (a < 0 !== b < 0) next.push(between(p, q, a / (a - b)));
    });
    corners = next;
  }
  let [mx, my] = [0, 0];
  for (const [px, py] of corners) [mx, my] = [mx + px / corners.length, my + py / corners.length];
  const room = Math.min(...corners.map((p, i) => {
    const q = corners[(i + 1) % corners.length];
    const far = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    return Math.abs((q[0] - p[0]) * (my - p[1]) - (q[1] - p[1]) * (mx - p[0])) / far;
  }));
  return { x: x + mx, y: y + my, corners: corners.map(([px, py]): Dot => [px - mx, py - my]), room };
}

/** Straight edges with soft corners */
function tracePlate(c: Ctx, corners: readonly Dot[], grow: number, dy = 0, soft = 0.24) {
  corners.forEach((p, i) => {
    const [a, b] = [corners[(i + corners.length - 1) % corners.length], corners[(i + 1) % corners.length]];
    const [q0, q1] = [between(p, a, soft), between(p, b, soft)];
    c[i ? 'lineTo' : 'moveTo'](q0[0] * grow, q0[1] * grow + dy);
    c.quadraticCurveTo(p[0] * grow, p[1] * grow + dy, q1[0] * grow, q1[1] * grow + dy);
  });
  c.closePath();
}

// ── Pumpkins ─────────

interface Sort {
  skin: string;
  /** Second colour: stripes, spots, the lower half */
  mark: string;
  /** 0 plain, 1 broken stripes, 2 warts, 3 speckles, 4 lower half in another colour, 5 a cap like a turban, 6 a stripe on every second rib */
  kind: number;
  ribs: number;
}

interface Pumpkin {
  corners: readonly Dot[];
  soft: number;
  sort: Sort;
  /** Height of the top, the stem and the bottom, and the width at the middle */
  top: number;
  stem: Dot;
  bottom: number;
}

/** Where a level line leaves the shape on the left and on the right */
function spanAt(corners: readonly Dot[], y: number): Dot {
  let [left, right] = [9, -9];
  corners.forEach((p, i) => {
    const q = corners[(i + 1) % corners.length];
    if (p[1] < y === q[1] < y) return;
    const x = p[0] + ((q[0] - p[0]) * (y - p[1])) / (q[1] - p[1]);
    [left, right] = [Math.min(left, x), Math.max(right, x)];
  });
  return left > right ? [0, 0] : [left, right];
}

function pumpkinOf(corners: readonly Dot[], soft: number, sort: Sort): Pumpkin {
  const ys = corners.map(([, y]) => y);
  const [top, bottom] = [Math.min(...ys), Math.max(...ys)];
  const [a, b] = spanAt(corners, mix(top, bottom, 0.24));
  return { corners, soft, sort, top, stem: [(a + b) / 2, mix(top, bottom, 0.2)], bottom };
}

/** A place on the front: `k` goes from the left edge (-1) to the right one (1), `t` from the stem to the ground */
function onFront({ corners, stem, bottom }: Pumpkin, k: number, t: number): Dot {
  const y = mix(stem[1], bottom, t);
  // Softer than the straight edges
  const spans = [-0.16, 0, 0.16].map((dy) => spanAt(corners, Math.max(stem[1] - 0.04, Math.min(bottom - 0.12, y + dy))));
  const [a, b] = [0, 1].map((side) => (spans[0][side] + spans[1][side] + spans[2][side]) / 3);
  const open = Math.sin(Math.min(1, t * 1.9) * Math.PI * 0.5) ** 0.8;
  const close = 1 - Math.max(0, t - 0.7) ** 2 * 5;
  const lift = (1 - Math.abs(k)) * 0.03 * t;
  return [mix(stem[0], mix((a + b) / 2, k < 0 ? a : b, Math.abs(k)), open * close), y + lift - Math.abs(k) * 0.1 * Math.sin(t * Math.PI) * (1 - t)];
}

function drawPumpkin(pen: Pen, pumpkin: Pumpkin, own: readonly number[]) {
  const { look } = pen;
  const { corners, soft, sort, stem, top } = pumpkin;
  const { skin, mark, kind, ribs } = sort;
  const [shade, groove, sheen] = [deep(look, skin, 0.24), deep(look, skin, 0.52), light(look, skin, 0.42)];
  const outline = (c: Ctx) => tracePlate(c, corners, 1, 0, soft);
  const line = (k: number, more = 0): Dot[] => [0, 0.14, 0.32, 0.55, 0.8, 1].map((t) => onFront(pumpkin, k + more, t));
  pen.form(shade, outline);
  pen.clip(outline, () => {
    // Behind the stem
    for (let i = -2; i <= 2; i++) pen.line(groove, 0.018, stem, [stem[0] + i * 0.2, top - 0.02]);
    const lobe = (i: number) => {
      const [a, b] = [-1.08 + (i / ribs) * 2.16, -1.08 + ((i + 1) / ribs) * 2.16];
      return { a, b, mid: (a + b) / 2, points: [...line(a), ...line(b).reverse()] };
    };
    for (let i = 0; i < ribs; i++) {
      const { a, b, mid, points } = lobe(i);
      const base = kind === 5 && i % 2 ? mark : skin;
      pen.poly(lerpColor(base, look.ink, mid > 0.3 ? 0.16 : mid < -0.75 ? 0.08 : 0), points, 0);
      if (kind === 6 && i % 2) pen.facet(mark, ...line(mix(a, b, 0.3)), ...line(mix(a, b, 0.7)).reverse());
      if (kind === 1) for (let j = 0; j < 5; j++) {
        const wide = (b - a) * (0.16 + own[wrap(i + j, own.length)] * 0.22);
        const [t0, t1] = [0.1 + j * 0.18, 0.1 + j * 0.18 + 0.13];
        pen.facet(mark, onFront(pumpkin, mid - wide, t0), onFront(pumpkin, mid + wide, t0 + 0.02), onFront(pumpkin, mid + wide * 0.7, t1), onFront(pumpkin, mid - wide, t1 - 0.02));
      }
      if (kind === 3) for (let j = 0; j < 6; j++) {
        const [r1, r2] = [own[wrap(i * 3 + j, own.length)], own[wrap(i + j * 5 + 2, own.length)]];
        pen.disc(mark, ...onFront(pumpkin, mix(a, b, 0.2 + r1 * 0.6), 0.16 + j * 0.14), 0.014 + r2 * 0.016, 0.012 + r2 * 0.012);
      }
      if (mid < 0.5) pen.limb(light(look, base, 0.42), [onFront(pumpkin, mix(a, b, 0.34), 0.2), onFront(pumpkin, mix(a, b, 0.32), 0.42)], [0.01, 0.016], 0);
      pen.stroke(groove, 0.022, (c) => traceSmooth(c, line(b), false));
    }
    if (kind === 4) {
      const wave = Array.from({ length: 9 }, (_, i): Dot => onFront(pumpkin, -1.08 + i * 0.27, i % 2 ? 0.6 : 0.48));
      pen.facet(withAlpha(mark, 0.92), [-1.2, 1.2], ...wave, [1.2, 1.2]);
      for (let i = 0; i < ribs; i++) pen.stroke(deep(look, mark, 0.5), 0.02, (c) => traceSmooth(c, line(lobe(i).b).slice(3), false));
    }
    if (kind === 2) for (let i = 0; i < 13; i++) {
      const [x, y] = onFront(pumpkin, -0.85 + own[i % own.length] * 1.7, 0.16 + ((i * 0.37) % 0.7));
      pen.ball(i % 3 ? skin : mark, x, y, 0.024 + own[(i + 3) % own.length] * 0.024, undefined, 0, 0.012);
      pen.disc(sheen, x - 0.008, y - 0.01, 0.008);
    }
  });
  const bark = lerpColor(look.single ? toned(look, skin, 0.4) : near(look, 90, 0.42), look.ink, 0.1);
  pen.disc(withAlpha(look.ink, 0.35), stem[0], stem[1] + 0.012, 0.11, 0.035);
  const bend = own[0] < 0.5 ? -1 : 1;
  pen.limb(bark, [[stem[0], stem[1]], [stem[0] + bend * 0.015, stem[1] - 0.08], [stem[0] + bend * 0.07, stem[1] - 0.14]], [0.052, 0.032, 0.036]);
  pen.line(light(look, bark, 0.3), 0.01, [stem[0] - 0.012, stem[1]], [stem[0] + bend * 0.008 - 0.008, stem[1] - 0.08]);
}

/** A leaf with five points, about one unit wide */
function pumpkinLeaf(pen: Pen, color: string) {
  const edge: Dot[] = [[0, 0.1], [-0.3, 0.26], [-0.32, 0.02], [-0.52, -0.16], [-0.3, -0.26], [-0.24, -0.5], [-0.06, -0.42], [0, -0.66], [0.1, -0.42], [0.28, -0.48], [0.3, -0.24], [0.54, -0.14], [0.32, 0.04], [0.28, 0.27]];
  pen.poly(color, edge);
  for (const [x, y] of [[0, -0.5], [-0.38, -0.14], [0.38, -0.12], [-0.2, -0.36], [0.2, -0.34]]) pen.line(light(pen.look, color, 0.34), 0.03, [0, 0.06], [x, y]);
}

/** A tendril that ends in a curl */
function tendril(pen: Pen, color: string) {
  pen.curve(color, 0.022, [[0, 0], [0.12, -0.12], [0.28, -0.1], [0.36, -0.2], [0.28, -0.28], [0.21, -0.21], [0.27, -0.17]]);
}

// ── Life on the farm ─────────

interface Farm {
  look: Look;
  pumpkin: Pumpkin;
  room: number;
  any: (k: number) => string;
  tint: (hue: number, level: number) => string;
  wood: string;
  person: (pen: Pen, k: number, pose: Partial<Pose>, change?: Partial<Wear>, extra?: Extras) => void;
  small: (pen: Pen, k: number, size: number) => void;
}
type Scene = (pen: Pen, farm: Farm) => void;

const brim = (color: string, band: string) => (h: Pen) => {
  h.ball(color, 0, -0.62, 1.7, 0.36);
  h.form(color, (c) => {
    c.moveTo(-0.86, -0.66);
    c.bezierCurveTo(-0.8, -1.66, 0.8, -1.66, 0.86, -0.66);
    c.quadraticCurveTo(0, -0.42, -0.86, -0.66);
  });
  h.curve(band, 0.2, [[-0.8, -0.82], [0, -0.64], [0.8, -0.82]]);
};
const scarfOn = (color: string) => (h: Pen) => {
  h.form(color, (c) => {
    c.moveTo(-1.08, 0.42);
    c.bezierCurveTo(-1.4, -1.6, 1.4, -1.6, 1.08, 0.42);
    c.quadraticCurveTo(0.98, -0.5, 0, -0.62);
    c.quadraticCurveTo(-0.98, -0.5, -1.08, 0.42);
  });
};
const woolHat = (color: string, ball: string) => (h: Pen) => {
  h.form(color, (c) => {
    c.moveTo(-1.02, -0.3);
    c.bezierCurveTo(-1, -1.62, 1, -1.62, 1.02, -0.3);
    c.closePath();
  });
  h.box(ball, -1.1, -0.52, 2.2, 0.34, 0.16);
  h.ball(ball, 0, -1.42, 0.28, 0.28);
};

const SCENES: readonly Scene[] = [
  (pen, f) => { // Over the pumpkins to the house
    f.person(pen, 1, { hip: [0.02, -0.46], neck: [0.05, -0.78], hands: [[-0.26, -0.72], [0.3, -0.7]], arms: [1, 1], feet: [[-0.17, 0.04], [0.15, -0.07]], legs: [-1, -1], face: 0.6 }, { cut: 'trousers', cloth: 1, child: false, beard: 2, wide: 1.25 }, { hat: brim(f.tint(46, 0.76), f.any(1)), held: [(h) => {
      h.arc(f.wood, 0.016, 0, 0.05, 0.06, Math.PI, 0);
      h.poly(f.wood, [[-0.09, 0.05], [0.09, 0.05], [0.07, 0.17], [-0.07, 0.17]]);
      for (const x of [-0.05, 0, 0.05]) h.ball(f.any(2), x, 0.05, 0.034);
    }, null] });
  },
  (pen, f) => { // The pig has moved in
    const { look, pumpkin: { stem, bottom }, wood } = f;
    const [x, y] = [stem[0] * 0.5, bottom - 0.12];
    const dark = lerpColor(look.ink, f.tint(20, 0.2), 0.3);
    pen.box(f.any(0), x + 0.17, stem[1] - 0.18, 0.11, 0.24, 0.01);
    pen.box(wood, x + 0.15, stem[1] - 0.2, 0.15, 0.045, 0.01);
    for (const [dx, dy, r] of [[0.24, -0.29, 0.05], [0.3, -0.39, 0.065]]) pen.ball(look.pale, x + dx, stem[1] + dy, r, r * 0.8, 0, 0.008);
    const arch = (grow: number) => (c: Ctx) => {
      c.moveTo(x - 0.2 - grow, y);
      c.lineTo(x - 0.2 - grow, y - 0.24);
      c.arc(x, y - 0.24, 0.2 + grow, Math.PI, 0);
      c.lineTo(x + 0.2 + grow, y);
      c.closePath();
    };
    pen.form(wood, arch(0.04));
    pen.form(dark, arch(0), 0);
    const pink = look.single ? look.pale : f.tint(4, 0.74);
    const coat: Coat = { fur: pink, mark: deep(look, pink, 0.16), soft: light(look, pink), pink };
    pen.clip(arch(0), () => {
      pen.blob(f.any(1), [[x - 0.16, y + 0.05], [x - 0.13, y - 0.12], [x, y - 0.18], [x + 0.13, y - 0.12], [x + 0.16, y + 0.05]]);
      for (const k of [-1, 1]) pen.disc(look.pale, x + k * 0.05, y - 0.07, 0.014);
    });
    pen.at(x, y - 0.24, 0.135, (h) => drawBeast(h, 'pig', coat, 0.1, 'smile'), 0, false, 0.1);
    pen.box(wood, x - 0.24, y - 0.04, 0.48, 0.05, 0.01);
    for (const k of [-1, 1]) pen.ball(pink, x + k * 0.12, y - 0.045, 0.045, 0.034);
    pen.limb(wood, [[x + 0.33, y + 0.03], [x + 0.33, y - 0.16]], [0.014, 0.013]);
    pen.box(f.any(2), x + 0.25, y - 0.25, 0.17, 0.1, 0.03);
  },
  (pen, f) => { // The coach waits for midnight
    const { look, pumpkin: { bottom, stem } } = f;
    const gold = f.tint(46, 0.74);
    const y = bottom - 0.02;
    for (const [x, r] of [[-0.3, 0.17], [0.3, 0.17]]) {
      pen.ball(gold, x, y - 0.06, r);
      pen.disc(deep(look, gold, 0.6), x, y - 0.06, r * 0.74);
      for (let i = 0; i < 8; i++) pen.limb(gold, [[x, y - 0.06], polar(r * 0.8, i * 0.785 + 0.2, x, y - 0.06)], [0.011, 0.011], 0);
      pen.ball(gold, x, y - 0.06, 0.04);
    }
    const mid = stem[0] * 0.5;
    pen.form(gold, (c) => c.roundRect(mid - 0.19, -0.23, 0.38, 0.46, [0.19, 0.19, 0.03, 0.03]));
    pen.form(f.tint(350, 0.36), (c) => c.roundRect(mid - 0.15, -0.19, 0.3, 0.22, [0.15, 0.15, 0, 0]));
    for (const k of [-1, 1]) pen.facet(look.pale, [mid + k * 0.15, 0.03], [mid + k * 0.15, -0.09], [mid + k * 0.07, -0.18], [mid + k * 0.1, -0.02]);
    pen.box(gold, mid - 0.15, 0.03, 0.3, 0.17, 0.02);
    pen.ball(look.ink, mid + 0.1, 0.1, 0.02);
    // The clock that everybody looks at, and a mouse as the coachman
    pen.limb(gold, [[mid + 0.36, y - 0.1], [mid + 0.36, -0.3]], [0.018, 0.016]);
    pen.ball(gold, mid + 0.36, -0.4, 0.14);
    pen.disc(look.pale, mid + 0.36, -0.4, 0.105);
    pen.line(look.ink, 0.016, [mid + 0.36, -0.4], [mid + 0.36, -0.48]);
    pen.line(look.ink, 0.016, [mid + 0.36, -0.4], [mid + 0.325, -0.455]);
    const fur = lerpColor(look.ink, look.pale, 0.62);
    pen.at(mid - 0.14, -0.22, 0.62, (p) => f.person(p, 1, { hip: [0, -0.1], neck: [0, -0.42], hands: [[-0.16, -0.18], [0.22, -0.24]], feet: [[-0.06, 0.18], [0.1, 0.18]], legs: [-1, -1], face: 0.5 }, { cut: 'jacket', skin: fur, child: false, cloth: 0 }, {
      skull: (h) => h.at(0, 0, 1.3, (q) => drawBeast(q, 'mouse', coatOf(look, fur), 0.5, 'calm')),
      hat: (h) => {
        h.box(look.ink, -0.62, -2.1, 1.24, 1.05, 0.08);
        h.box(look.ink, -0.95, -1.16, 1.9, 0.2, 0.1);
        h.flat(gold, -0.6, -1.36, 1.2, 0.18);
      },
    }));
  },
  (pen, f) => { // One has been squeezed out
    const { pumpkin: { stem } } = f;
    const [x, y] = [stem[0], stem[1] - 0.2];
    for (const a of [-2.5, -2.05, -1.1, -0.65]) pen.limb(f.look.pale, [polar(0.26, a, x, y), polar(0.36, a, x, y)], [0.012, 0.018], 0.01);
    f.small(pen, 3, 0.17);
    pen.at(-0.27, 0.36, 0.66, (p) => f.person(p, 1, { hands: [[-0.2, -0.98], [0.2, -1.0]], arms: [-1, 1], face: 0.1, feet: [[-0.1, 0], [0.1, 0]], nod: -0.05 }, { child: true, cut: 'trousers', beard: 0 }, { mood: 'open', hat: woolHat(f.any(1), f.look.pale) }));
  },
  (pen, f) => { // How long is the scarf around it
    const wool = f.any(1);
    const other = distinct(wool, [f.look.pale, f.look.ink], 90);
    const [a, b] = spanAt(f.pumpkin.corners, 0.03);
    const band = (from: number, to: number): Dot => [mix(a, b, from) + 0, 0.03 + Math.sin(from * Math.PI) * 0.1 + to];
    const steps = Array.from({ length: 13 }, (_, i) => i / 12);
    pen.poly(wool, [...steps.map((t) => band(t, -0.055)), ...[...steps].reverse().map((t) => band(t, 0.055))]);
    for (let i = 0; i < 12; i += 2) pen.facet(other, band(i / 12, -0.05), band((i + 1) / 12, -0.05), band((i + 1) / 12, 0.05), band(i / 12, 0.05));
    pen.at(a + 0.1, 0.36, 0.58, (p) => f.person(p, 1, { hands: [[-0.16, -0.52], [0.18, -0.6]], face: 0.6, feet: [[-0.13, 0], [0.09, 0]] }, { child: true, style: 3, beard: 0 }, { mood: 'laugh' }));
    pen.at(b - 0.1, 0.36, 0.58, (p) => f.person(p, 2, { hands: [[-0.18, -0.6], [0.18, -0.52]], face: -0.6, feet: [[-0.09, 0], [0.13, 0]] }, { child: true, cut: 'trousers', beard: 0 }, { mood: 'open', hat: woolHat(f.any(2), wool) }));
    for (const [x, k] of [[a + 0.0, -1], [b - 0.0, 1]]) pen.limb(wool, [[x + k * 0.01, 0.06], [x + k * 0.04, 0.16], [x + k * 0.02, 0.27]], [0.045, 0.042, 0.045]);
  },
  (pen, f) => { // The house between them
    const { look, wood } = f;
    const wall = lerpColor(look.pale, f.tint(46, 0.8), 0.2);
    const roof = distinct(f.pumpkin.sort.skin, [f.tint(8, 0.36), f.tint(210, 0.34), look.ink], 80);
    pen.box(f.any(2), 0.14, -0.58, 0.1, 0.3, 0.01);
    pen.box(wall, -0.32, -0.28, 0.64, 0.62, 0.01);
    pen.poly(roof, [[-0.42, -0.24], [-0.25, -0.54], [0.25, -0.54], [0.42, -0.24]]);
    for (let r = 0; r < 3; r++) for (let i = 0; i < 6 - r; i++) pen.arc(light(look, roof, 0.3), 0.012, -0.29 + r * 0.05 + i * 0.115, -0.31 - r * 0.08, 0.045, 0.2, Math.PI - 0.2);
    pen.box(wood, -0.26, -0.02, 0.19, 0.36, 0.01);
    pen.ball(f.tint(46, 0.74), -0.11, 0.17, 0.014);
    pen.box(lerpColor(look.ink, f.tint(210, 0.3), 0.4), 0, -0.17, 0.26, 0.26, 0.01);
    pen.clip((c) => c.rect(-0.2, -0.8, 0.8, 0.88), () => pen.at(0.13, 0.42, 0.62, (p) => f.person(p, 1, { hands: [[-0.17, -0.56], [0.24, -1.0]], arms: [1, 1], face: -0.2 }, { cut: 'dress', child: false, style: 1, hair: distinct(look.ink, [lerpColor(look.pale, look.ink, 0.2), look.pale], 60) }, { mood: 'open' })));
    pen.box(f.any(1), -0.03, 0.07, 0.32, 0.07, 0.015);
    for (let i = 0; i < 4; i++) pen.ball([look.pale, f.any(3)][i % 2], 0.01 + i * 0.075, 0.06, 0.032);
  },
  (pen, f) => { // Is it ripe? She listens
    const { look } = f;
    pen.at(-0.14, 0.38, 0.72, (p) => f.person(p, 1, { hip: [-0.06, -0.42], neck: [0.07, -0.66], hands: [[0.18, -0.36], [0.31, -0.5]], arms: [-1, 1], face: 0.7, nod: 0.24, feet: [[-0.15, 0], [0.04, 0]], legs: [-1, -1] }, { cut: 'coat', child: false, style: 1, specs: true, cloth: 0, hair: distinct(look.ink, [lerpColor(look.pale, look.ink, 0.25), look.pale], 60) }, { mood: 'closed' }));
    for (const r of [0.06, 0.11, 0.16]) pen.arc(look.pale, 0.018, 0.14, -0.13, r, -0.7, 0.7);
  },
  (pen, f) => { // The cat has found the warmest one
    const { look, pumpkin: { stem } } = f;
    const coat = coatOf(look, distinct(f.pumpkin.sort.skin, [lerpColor(look.ink, look.pale, 0.3), look.pale, look.ink], 80));
    pen.at(stem[0], stem[1] + 0.03, 0.62, (p) => {
      p.limb(coat.fur, [[0.3, -0.1], [0.46, 0.04], [0.44, 0.24]], [0.06, 0.05, 0.036]);
      p.blob(coat.fur, [[-0.36, -0.02], [-0.32, -0.22], [0, -0.34], [0.32, -0.22], [0.38, -0.02], [0, 0.05]]);
      for (const x of [0.04, 0.14, 0.24]) p.curve(coat.mark, 0.032, [[x, -0.31], [x + 0.05, -0.18]]);
      p.limb(coat.fur, [[-0.1, -0.04], [-0.18, 0.16]], [0.055, 0.05]);
      p.at(-0.26, -0.14, 0.22, (h) => drawBeast(h, 'cat', coat, -0.2, 'closed'), -0.12, false, 0.09);
    });
  },
  (pen, f) => { // Soup, straight from the pumpkin
    const { look, pumpkin: { sort } } = f;
    const [x, y] = [0.1, -0.02];
    pen.ball(deep(look, sort.skin, 0.55), x, y, 0.23, 0.1);
    pen.disc(light(look, distinct(sort.skin, [f.tint(36, 0.7), f.any(0)], 40), 0.2), x, y + 0.015, 0.19, 0.07);
    pen.limb(f.wood, [[x + 0.02, y + 0.03], [x + 0.18, y - 0.34]], [0.02, 0.014]);
    for (const dx of [-0.08, 0.08]) pen.curve(withAlpha(look.pale, 0.9), 0.024, [[x + dx, y - 0.12], [x + dx + 0.04, y - 0.2], [x + dx - 0.03, y - 0.29], [x + dx + 0.03, y - 0.37]]);
    pen.at(-0.3, 0.36, 0.74, (p) => f.person(p, 1, { hands: [[-0.12, -0.48], [0.24, -0.62]], face: 0.6, feet: [[-0.1, 0], [0.08, 0]] }, { cut: 'dress', child: false, cloth: 2 }, { mood: 'smile', hat: scarfOn(f.any(1)), torso: (t) => t.box(look.pale, -0.06, 0.13, 0.12, 0.3, 0.02), held: [null, (h) => {
      h.form(look.pale, (c) => {
        c.arc(0.06, -0.02, 0.07, 0, Math.PI);
        c.closePath();
      });
    }] }));
  },
  (pen, f) => { // The scarecrow and a crow that is not afraid
    const { look, wood, pumpkin: { stem } } = f;
    const straw = f.tint(48, 0.76);
    const [x, y] = [stem[0], stem[1] + 0.06];
    pen.limb(wood, [[x, y], [x, y - 0.62]], [0.02, 0.018]);
    pen.limb(wood, [[x - 0.32, y - 0.38], [x + 0.32, y - 0.38]], [0.016, 0.016]);
    for (const k of [-1, 1]) for (let i = -1; i <= 1; i++) pen.line(straw, 0.018, [x + k * 0.28, y - 0.38], [x + k * 0.38, y - 0.38 + i * 0.05]);
    pen.poly(f.any(0), [[x - 0.29, y - 0.45], [x + 0.29, y - 0.45], [x + 0.29, y - 0.33], [x + 0.13, y - 0.31], [x + 0.16, y - 0.06], [x - 0.16, y - 0.06], [x - 0.13, y - 0.31], [x - 0.29, y - 0.33]]);
    pen.box(f.any(2), x - 0.09, y - 0.26, 0.09, 0.09, 0.005);
    pen.at(x, y - 0.55, 0.11, (h) => {
      h.ball(lerpColor(straw, look.pale, 0.5), 0, 0, 0.95, 0.95);
      for (const k of [-1, 1]) h.disc(look.ink, k * 0.34, -0.05, 0.12);
      h.arc(look.ink, 0.1, 0, 0.12, 0.42, 0.4, Math.PI - 0.4);
      brim(straw, f.any(1))(h);
    }, 0.06, false, 0.1);
    pen.at(x + 0.24, y - 0.4, 0.24, (b) => plumpBird(b, lerpColor(look.ink, look.pale, 0.1), look.ink, straw), 0, true, 0.05);
  },
  (pen, f) => { // Rolls the small ones downhill
    const { look } = f;
    const wheel = lerpColor(look.ink, look.pale, 0.2);
    pen.limb(f.wood, [[-0.16, 0.06], [0.06, 0.2], [0.3, 0.2]], [0.016, 0.016, 0.016]);
    pen.poly(f.any(2), [[-0.06, 0.02], [0.42, 0.02], [0.32, 0.2], [0.04, 0.2]]);
    for (const [k, x, r] of [[1, 0.04, 0.12], [2, 0.26, 0.14]]) pen.at(x, -0.05, 1, (p) => f.small(p, k, r * 0.8));
    pen.poly(f.any(2), [[-0.06, 0.02], [0.42, 0.02], [0.38, 0.09], [-0.01, 0.09]]);
    pen.ball(wheel, 0.32, 0.28, 0.09);
    pen.disc(look.pale, 0.32, 0.28, 0.04);
    pen.at(-0.32, 0.38, 0.74, (p) => f.person(p, 3, { neck: [0.06, -0.78], hands: [[0.12, -0.44], [0.24, -0.42]], face: 0.6, feet: [[-0.17, 0], [0.09, 0]], legs: [-1, -1] }, { cut: 'trousers', cloth: 3, child: false, beard: 0 }, { hat: brim(f.tint(46, 0.76), f.any(0)), mood: 'smile' }));
  },
  (pen, f) => { // He sits on the stem and has found his lunch
    const { look, pumpkin: { stem } } = f;
    pen.at(stem[0], stem[1] + 0.02, 0.68, (p) => f.person(p, 1, { hip: [0, -0.06], neck: [0, -0.38], hands: [[-0.12, -0.24], [0.13, -0.3]], feet: [[-0.12, 0.3], [0.12, 0.27]], legs: [1, -1], face: 0.15 }, { child: true, cut: 'trousers', beard: 0 }, { mood: 'laugh', held: [null, (h) => {
      h.poly(f.tint(30, 0.6), [[-0.11, 0.01], [0.09, -0.05], [0.05, 0.08]]);
      h.line(look.pale, 0.02, [-0.1, 0.0], [0.08, -0.05]);
    }] }));
  },
  (pen, f) => { // Two hedgehogs and an apple
    const { look, pumpkin: { stem } } = f;
    const back = lerpColor(f.tint(26, 0.3), look.ink, 0.2);
    const soft = lerpColor(f.tint(34, 0.7), look.pale, 0.4);
    for (const [x, y, s] of [[0.2, 0.1, 0.46], [-0.2, 0.13, 0.32]]) pen.at(stem[0] + x, stem[1] + y, s, (p) => {
      p.blob(soft, [[0.2, -0.36], [0.5, -0.2], [0.66, -0.06], [0.4, 0.04], [-0.3, 0.04]]);
      p.form(back, (c) => {
        for (let i = 0; i <= 18; i++) {
          const [px, py] = polar(i % 2 ? 0.6 : 0.46, Math.PI + (i / 18) * Math.PI * 0.9, -0.08, -0.02);
          c.lineTo(px, py);
        }
        c.closePath();
      });
      p.disc(look.ink, 0.42, -0.18, 0.04);
      p.disc(look.ink, 0.66, -0.07, 0.05);
      p.arc(look.ink, 0.03, 0.5, -0.09, 0.07, 0.3, 1.8);
      for (const fx of [-0.24, 0.26]) p.ball(soft, fx, 0.04, 0.09, 0.05);
    }, 0, false, 0.04);
    pen.ball(f.tint(4, 0.46), stem[0] + 0.14, stem[1] - 0.2, 0.06);
    pen.line(f.wood, 0.014, [stem[0] + 0.14, stem[1] - 0.25], [stem[0] + 0.16, stem[1] - 0.29]);
  },
];

// ── The patch ─────────

// scheme-mode: semantic — skins built around the warm colours, with green, white and grey sorts between them
export const pumpkinPatchSqueeze: PatternGenerator = {
  name: 'pumpkin-patch-squeeze',
  displayName: 'Pumpkin Patch Squeeze',
  description:
    'The pumpkins have grown so large that they touch each other everywhere: a farmer walks home over them, a pig has moved into one, a coach waits for midnight, a small one has been squeezed out, and children measure with a scarf.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pumpkinSize = getParam(options, paramDefs, 'pumpkinSize');
    const squeeze = getParam(options, paramDefs, 'squeeze');
    const life = getParam(options, paramDefs, 'farmLife');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, firstScene, firstSort] = rolls(forkRand(rand), 4);
    const scenes = mixed(SCENES, forkRand(rand));
    const seedOf = forkPlaces(rand);
    const plateAt = forkPlaces(rand);
    const peopleAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity') / pumpkinSize ** 0.6, 0.36, 84, 0.014);

    const colors = look.brights;
    const tint = (hue: number, level: number) => near(look, hue, level);
    const one = colors[0];
    const orange = look.single ? toned(look, one, 0.62) : lerpColor(near(look, 26, 0.62), near(look, 14, 0.58), 0.4);
    const sorts: Sort[] = look.single
      ? [0.62, 0.34, 0.9, 0.5, 0.76, 0.2, 0.7, 0.42, 0.56].map((level, i) => ({ skin: toned(look, one, level), mark: toned(look, one, level > 0.55 ? 0.25 : 0.85), kind: [0, 1, 0, 2, 3, 6, 4, 5, 6][i], ribs: [7, 6, 8, 7, 6, 7, 8, 7, 6][i] }))
      : [
        { skin: orange, mark: orange, kind: 0, ribs: 7 },
        { skin: lerpColor(tint(110, 0.38), ink, 0.08), mark: lerpColor(tint(70, 0.8), pale, 0.4), kind: 1, ribs: 6 },
        { skin: lerpColor(pale, tint(40, 0.76), 0.16), mark: orange, kind: 0, ribs: 8 },
        { skin: tint(12, 0.5), mark: light(look, tint(12, 0.5), 0.5), kind: 2, ribs: 6 },
        { skin: tint(46, 0.76), mark: tint(20, 0.52), kind: 3, ribs: 7 },
        { skin: lerpColor(tint(150, 0.56), lerpColor(ink, pale, 0.6), 0.45), mark: tint(120, 0.4), kind: 2, ribs: 8 },
        { skin: light(look, orange, 0.12), mark: tint(110, 0.4), kind: 4, ribs: 7 },
        { skin: tint(4, 0.44), mark: lerpColor(pale, tint(40, 0.76), 0.24), kind: 6, ribs: 9 },
        { skin: lerpColor(tint(30, 0.72), pale, 0.3), mark: tint(100, 0.44), kind: 1, ribs: 7 },
        { skin: tint(38, 0.68), mark: tint(16, 0.5), kind: 5, ribs: 8 },
      ];
    const leafTone = look.single ? toned(look, one, night ? 0.5 : 0.3) : tint(108, night ? 0.5 : 0.36);
    const earth = lerpColor(look.single ? toned(look, one, 0.1) : lerpColor(leafTone, near(look, 28, 0.2), 0.4), ink, 0.55);
    const things = look.single ? [toned(look, one, 0.24), pale, toned(look, one, 0.72)] : colors;
    const wood = look.single ? toned(look, one, 0.24) : lerpColor(near(look, 26, 0.38), ink, 0.12);
    pen.flat(earth, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const [stepX, stepY] = [1.12, 0.96];
    const seedAt = (c: number, r: number): Dot => {
      const [a, b] = rolls(seedOf(c, r), 2);
      const loose = 0.26 + squeeze * 0.12;
      return [(c + (wrap(r, 2) ? 0.5 : 0) + slideX + (a - 0.5) * loose) * stepX, (r + slideY + (b - 0.5) * loose) * stepY];
    };
    const patch: { x: number; y: number; col: number; row: number; own: number[]; room: number; pumpkin: Pumpkin }[] = [];
    for (let row = Math.floor(-halfY / stepY) - 2; row * stepY < halfY + stepY * 1.6; row++) for (let col = Math.floor(-halfX / stepX) - 3; col * stepX < halfX + stepX * 1.5; col++) {
      const { x, y, corners, room } = plateOf(seedAt, col, row, 0.05 + (1 - squeeze) * 0.06);
      if (Math.abs(x) > halfX + 1 || Math.abs(y) > halfY + 1.2) continue;
      const own = rolls(plateAt(col, row), 12);
      const sort = sorts[wrap(col * 3 + row * 4 + Math.floor(firstSort * sorts.length) + (own[1] < 0.3 ? 1 : 0), sorts.length)];
      patch.push({ x, y, col, row, own, room, pumpkin: pumpkinOf(corners, 0.37 + (1 - squeeze) * 0.1, sort) });
    }
    patch.sort((a, b) => a.y - b.y);
    // Leaves that look out between the skins lie below them, a few lie on top
    for (const { x, y, own, pumpkin: { corners } } of patch) for (const [i, corner] of corners.entries()) if (i % 2 === 0) pen.at(x + corner[0], y + corner[1], 0.3 + own[i % 12] * 0.12, (p) => pumpkinLeaf(p, i % 4 ? leafTone : light(look, leafTone, 0.24)), own[(i + 4) % 12] * 6);
    for (const { x, y, own, pumpkin } of patch) if (Math.abs(x) < halfX + 0.75 && Math.abs(y) < halfY + 0.75) pen.at(x, y, 1, (p) => drawPumpkin(p, pumpkin, own));
    for (const { x, y, own, pumpkin: { corners } } of patch) {
      const [cx, cy] = corners[Math.floor(own[2] * corners.length)];
      pen.at(x + cx, y + cy, 0.26 + own[3] * 0.1, (p) => pumpkinLeaf(p, own[4] < 0.5 ? leafTone : lerpColor(leafTone, orange, 0.42)), own[5] * 6);
      pen.at(x + cx, y + cy, 0.6, (p) => tendril(p, light(look, leafTone, 0.3)), own[6] * 6, own[7] < 0.5);
    }

    const counter = (c: number, r: number) => c * 3 + r * 5 + Math.floor(firstScene * 60);
    for (const { x, y, col, row, own, room, pumpkin } of patch) {
      if (own[8] > life) continue;
      const size = Math.min(1.12, Math.max(0.86, room * 2.2));
      const people = (k: number) => peopleAt(col, row, k);
      const farm: Farm = {
        look,
        pumpkin: { ...pumpkin, corners: pumpkin.corners.map(([px, py]): Dot => [px / size, py / size]), stem: [pumpkin.stem[0] / size, pumpkin.stem[1] / size], top: pumpkin.top / size, bottom: pumpkin.bottom / size },
        room,
        wood,
        tint,
        any: (k) => things[wrap(Math.floor(own[9] * things.length) + k, things.length)],
        person: (p, k, pose, change = {}, extra = {}) => {
          const wear = { ...wearOf(look, people(k), pumpkin.sort.skin, things), ...change };
          drawPerson(p, wear, posed(pose), extra);
        },
        small: (p, k, r) => {
          const sort = sorts[wrap(col + row + k * 3, sorts.length)];
          const round = Array.from({ length: 8 }, (_, i): Dot => polar(r, i * 0.785 + 0.39)).map(([px, py]): Dot => [px * 1.12, py * 0.94]);
          p.at(k === 3 ? pumpkin.stem[0] / size : 0, k === 3 ? pumpkin.stem[1] / size - 0.2 : 0, 1, (q) => q.at(0, 0, r / 0.42, (s) => drawPumpkin(s, pumpkinOf(round.map(([px, py]): Dot => [(px * 0.42) / r, (py * 0.42) / r]), 0.45, { ...sort, ribs: 6 }), own)), k === 3 ? 0.24 : 0);
        },
      };
      pen.at(x, y, size, (p) => scenes[wrap(counter(col, row), scenes.length)](p, farm));
    }
    ctx.restore();
  },
};
