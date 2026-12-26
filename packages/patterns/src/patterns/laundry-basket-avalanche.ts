import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'basketSize', label: 'Basket Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'clothes', label: 'Clothes', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'rescue', label: 'Rescue', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

/** Ways to lay a cat's coat on its body */
const coatOf = (look: Look, fur: string, mark?: string): Coat => ({
  fur,
  mark: mark ?? deep(look, fur, 0.34),
  soft: lerpColor(fur, look.pale, 0.62),
  pink: look.single ? lerpColor(fur, look.pale, 0.4) : near(look, 8, 0.62),
});

/** A cat that sits, about one unit tall, tail to the right */
function sitCat(pen: Pen, coat: Coat, face = 0.3, mood: Mood = 'smile', hat?: (pen: Pen) => void) {
  const { fur, mark, soft } = coat;
  pen.limb(fur, [[0.2, -0.08], [0.46, -0.06], [0.56, -0.26], [0.46, -0.44]], [0.07, 0.065, 0.055, 0.04]);
  const body: Dot[] = [[0, -0.66], [0.16, -0.5], [0.3, -0.18], [0.26, -0.01], [0, 0], [-0.26, -0.01], [-0.3, -0.18], [-0.16, -0.5]];
  pen.blob(fur, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.disc(soft, 0, -0.36, 0.12, 0.2);
    for (const k of [-1, 1]) for (const y of [-0.2, -0.3, -0.4]) pen.line(mark, 0.03, [k * 0.34, y], [k * 0.18, y - 0.03]);
  });
  for (const k of [-1, 1]) pen.limb(fur, [[k * 0.08, -0.34], [k * 0.08, -0.03]], [0.055, 0.05]);
  for (const k of [-1, 1]) pen.ball(soft, k * 0.09, -0.02, 0.07, 0.04);
  pen.at(0, -0.76, 0.235, (h) => {
    drawBeast(h, 'cat', coat, face, mood);
    hat?.(h);
  }, 0, false, pen.rim / 0.235);
}

/** An animal on four legs, looking right, about one unit long, with its back at 0.6 */
function fourLegs(pen: Pen, kind: Beast, coat: Coat, own: { mood?: Mood; step?: number; load?: (pen: Pen) => void; hat?: (pen: Pen) => void; low?: boolean } = {}) {
  const { fur, mark, soft } = coat;
  const { mood = 'smile', step = 0.05, low = false } = own;
  const short = kind === 'pig' || kind === 'sheep' ? 0.1 : 0;
  const legs = kind === 'sheep' ? fur : fur;
  const top = -0.62 + short;
  for (const [x, k, far] of [[-0.24, 1, 1], [0.24, -1, 1], [-0.32, -1, 0], [0.3, 1, 0]] as const) {
    pen.limb(far ? deep(pen.look, legs, 0.2) : legs, [[x, top + 0.24], [x + k * step * 0.5 - 0.02, top / 2 + 0.06], [x + k * step, -0.04]], [0.07, 0.045, 0.036]);
    pen.box(deep(pen.look, mark, 0.3), x + k * step - 0.045, -0.05, 0.1, 0.05, [0.02, 0.03, 0, 0]);
  }
  if (kind === 'pig') pen.curve(fur, 0.035, [[-0.44, top + 0.12], [-0.54, top + 0.04], [-0.5, top - 0.04], [-0.46, top + 0.03], [-0.58, top + 0.02]]);
  else if (kind === 'donkey') pen.limb(mark, [[-0.42, top + 0.06], [-0.54, top + 0.2], [-0.54, top + 0.42]], [0.03, 0.022, 0.05]);
  else if (kind === 'dog') pen.limb(fur, [[-0.4, top + 0.08], [-0.54, top - 0.06], [-0.5, top - 0.22]], [0.045, 0.036, 0.02]);
  else pen.limb(kind === 'sheep' ? mark : fur, [[-0.42, top + 0.06], [-0.52, top + 0.1]], [0.05, 0.03]);
  const [hx, hy] = low ? [0.62, top + 0.2] : [0.58, top - 0.22];
  if (kind !== 'pig') pen.limb(kind === 'sheep' ? mark : fur, [[0.3, top + 0.14], [hx - 0.06, hy + 0.06]], [0.13, 0.09]);
  if (kind === 'sheep') {
    for (let i = 0; i < 10; i++) pen.ball(mark, Math.cos(i * 0.63) * 0.34, top + 0.15 + Math.sin(i * 0.63) * 0.15, 0.13, 0.12);
    pen.disc(mark, 0, top + 0.15, 0.38, 0.18);
  } else {
    const wide = kind === 'pig' ? 0.24 : 0.17;
    pen.blob(fur, [[-0.42, top + 0.06], [-0.1, top], [0.32, top - 0.02], [0.44, top + 0.16], [0.28, top + wide * 1.8], [-0.1, top + wide * 2], [-0.4, top + wide * 1.7], [-0.47, top + 0.2]]);
    pen.disc(soft, 0, top + wide * 1.7, 0.24, 0.05);
  }
  own.load?.(pen);
  pen.at(hx + (kind === 'pig' ? -0.12 : 0), hy + (kind === 'pig' ? 0.24 : 0), kind === 'pig' ? 0.2 : 0.17, (h) => {
    drawBeast(h, kind, coat, 0.8, mood);
    own.hat?.(h);
  }, 0.08, false, pen.rim / 0.17);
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

// ── The laundry ─────────

interface Cloth {
  base: string;
  a: string;
  b: string;
  /** Print, see `fabric` */
  kind: number;
}

/** Pieces of clothing about one unit large, hanging down from zero: the outline, and lines on it */
const PIECES: readonly { edge: readonly Dot[]; lines: readonly (readonly Dot[])[]; cuffs?: readonly (readonly Dot[])[] }[] = [
  { edge: [[-0.14, -0.4], [0.14, -0.4], [0.52, -0.2], [0.4, 0.06], [0.26, -0.02], [0.27, 0.44], [-0.27, 0.44], [-0.26, -0.02], [-0.4, 0.06], [-0.52, -0.2]], lines: [[[0, -0.3], [0, 0.42]]], cuffs: [[[-0.16, -0.41], [0, -0.26], [0.16, -0.41], [0.1, -0.42], [0, -0.36], [-0.1, -0.42]]] }, // Shirt
  { edge: [[-0.22, -0.5], [0.22, -0.5], [0.28, 0.5], [0.06, 0.5], [0, -0.14], [-0.06, 0.5], [-0.28, 0.5]], lines: [[[0, -0.48], [0, -0.16]], [[-0.17, -0.34], [-0.1, -0.3]]], cuffs: [[[-0.23, -0.51], [0.23, -0.51], [0.24, -0.42], [-0.24, -0.42]]] }, // Trousers
  { edge: [[-0.12, -0.4], [0.12, -0.4], [0.13, 0.1], [0.4, 0.2], [0.44, 0.38], [0.2, 0.44], [-0.1, 0.34], [-0.13, 0.1]], lines: [[[-0.1, 0.12], [0.02, 0.22]]], cuffs: [[[-0.13, -0.42], [0.13, -0.42], [0.13, -0.28], [-0.13, -0.28]]] }, // Sock
  { edge: [[-0.12, -0.46], [-0.07, -0.34], [0.07, -0.34], [0.12, -0.46], [0.18, -0.3], [0.14, -0.06], [0.38, 0.46], [-0.38, 0.46], [-0.14, -0.06], [-0.18, -0.3]], lines: [[[-0.08, 0], [-0.2, 0.44]], [[0.08, 0], [0.2, 0.44]]], cuffs: [[[-0.15, -0.1], [0.15, -0.1], [0.16, -0.03], [-0.16, -0.03]]] }, // Dress
  { edge: [[-0.44, -0.3], [0.44, -0.32], [0.48, 0.28], [-0.42, 0.32]], lines: [[[-0.4, 0.2], [0.44, 0.17]]] }, // Towel
  { edge: [[-0.16, -0.36], [0.16, -0.36], [0.34, -0.26], [0.58, 0.2], [0.44, 0.3], [0.26, 0.0], [0.27, 0.4], [-0.27, 0.4], [-0.26, 0.0], [-0.44, 0.3], [-0.58, 0.2], [-0.34, -0.26]], lines: [[[-0.26, 0.31], [0.26, 0.31]]], cuffs: [[[-0.16, -0.37], [0.16, -0.37], [0.11, -0.27], [-0.11, -0.27]], [[0.44, 0.3], [0.58, 0.2], [0.55, 0.13], [0.41, 0.22]], [[-0.44, 0.3], [-0.58, 0.2], [-0.55, 0.13], [-0.41, 0.22]]] }, // Jumper
  { edge: [[-0.32, -0.26], [0.32, -0.26], [0.36, 0.26], [0.08, 0.28], [0, 0.08], [-0.08, 0.28], [-0.36, 0.26]], lines: [[[0, -0.22], [0, 0.08]]], cuffs: [[[-0.33, -0.28], [0.33, -0.28], [0.33, -0.19], [-0.33, -0.19]]] }, // Drawers
];

function garment(pen: Pen, piece: number, { base, a, b, kind }: Cloth) {
  const { edge, lines, cuffs = [] } = PIECES[piece];
  const { look } = pen;
  const trace = (c: Ctx) => {
    for (const p of edge) c.lineTo(...p);
    c.closePath();
  };
  pen.form(base, trace);
  if (pen.pixel > 20) pen.clip(trace, () => {
    fabric(pen, kind, [-0.6, -0.55, 0.6, 0.55], base, a, b, 0.16);
    pen.facet(withAlpha(look.ink, 0.14), [0.1, -0.6], [0.7, -0.6], [0.7, 0.6], [0.2, 0.6]);
  });
  for (const cuff of cuffs) pen.poly(a, cuff);
  if (pen.pixel > 26) for (const line of lines) pen.line(deep(look, base, 0.45), 0.02, ...line);
  pen.stroke(deep(look, base, 0.72), pen.rim, trace);
}

/** Wicker, one unit wide, open at the top. Stands at zero. */
function basket(pen: Pen, color: string) {
  const { look } = pen;
  const [dark, pale] = [deep(look, color, 0.35), light(look, color, 0.35)];
  pen.ball(dark, 0, -0.56, 0.5, 0.1);
  const front = (c: Ctx) => {
    c.moveTo(-0.5, -0.56);
    c.quadraticCurveTo(0, -0.38, 0.5, -0.56);
    c.lineTo(0.38, 0);
    c.quadraticCurveTo(0, 0.09, -0.38, 0);
    c.closePath();
  };
  pen.form(color, front);
  pen.clip(front, () => {
    for (let r = 0; r < 5; r++) for (let i = -4; i <= 4; i++) if ((i + r) & 1) pen.box(pale, i * 0.12 - 0.055, -0.47 + r * 0.115, 0.11, 0.075, 0.03, 0.012);
  });
  pen.curve(dark, 0.09, [[-0.5, -0.56], [0, -0.47], [0.5, -0.56]]);
  pen.curve(pale, 0.055, [[-0.5, -0.56], [0, -0.47], [0.5, -0.56]]);
}

// ── In and on the avalanche. The surface is at zero. ─────────

interface House {
  look: Look;
  white: string;
  wood: string;
  any: (k: number) => string;
  cloth: (k: number) => Cloth;
  person: (pen: Pen, k: number, pose: Partial<Pose>, change?: Partial<Wear>, extra?: Extras) => void;
}
type Event = (pen: Pen, house: House) => void;

const saucepan = (color: string) => (h: Pen) => { // Good enough as a helmet
  h.limb(color, [[0.9, -0.62], [1.9, -0.72]], [0.12, 0.12]);
  h.form(color, (c) => {
    c.moveTo(-1.0, -0.42);
    c.lineTo(-0.92, -1.2);
    c.quadraticCurveTo(0, -1.42, 0.92, -1.2);
    c.lineTo(1.0, -0.42);
    c.closePath();
  });
  h.box(light(h.look, color, 0.3), -1.1, -0.56, 2.2, 0.2, 0.08);
};
const peg = (pen: Pen, wood: string, long: number) => {
  for (const k of [-1, 1]) pen.poly(k < 0 ? wood : light(pen.look, wood, 0.2), [[k * 0.015, 0], [k * 0.075, 0], [k * 0.06, -long], [k * 0.03, -long * 0.96], [k * 0.012, -long * 0.6]]);
  pen.box(lerpColor(pen.look.ink, pen.look.pale, 0.55), -0.08, -long * 0.56, 0.16, 0.05, 0.02);
};

const EVENTS: readonly Event[] = [
  (pen, h) => { // The cat takes the duvet
    const { base, a, b, kind } = h.cloth(1);
    const quilt: Dot[] = [[-0.6, -0.1], [-0.36, -0.2], [0, -0.14], [0.36, -0.16], [0.64, -0.36], [0.72, -0.2], [0.5, 0.08], [0, 0.14], [-0.5, 0.12]];
    pen.blob(base, quilt);
    pen.clip((c) => traceSmooth(c, quilt), () => fabric(pen, kind, [-0.7, -0.45, 0.8, 0.2], base, a, b, 0.2));
    pen.stroke(deep(h.look, base, 0.72), pen.rim, (c) => traceSmooth(c, quilt));
    pen.at(-0.02, -0.12, 0.8, (p) => sitCat(p, coatOf(h.look, distinct(base, [near(h.look, 28, 0.6), h.look.pale, h.look.ink], 90)), 0.6, 'smile'), 0.1);
  },
  (pen, h) => { // Father, known by his socks
    const tone = h.any(0);
    const ring = distinct(tone, [h.white, h.look.ink], 80);
    for (const [x, t] of [[-0.16, -0.2], [0.1, 0.16]] as const) pen.at(x, 0.1, 1, (p) => {
      p.limb(h.look.skins[1], [[0, 0], [0, -0.3]], [0.055, 0.05]);
      p.limb(tone, [[0, -0.24], [0, -0.52], [0.15, -0.62]], [0.058, 0.055, 0.05], undefined, () => {
        for (const y of [-0.3, -0.4, -0.5]) p.line(ring, 0.045, [-0.1, y], [0.12, y]);
      });
      p.ball(ring, 0.17, -0.63, 0.05, 0.05, 0, 0);
    }, t);
    pen.at(0.46, 0.04, 0.74, (p) => h.person(p, 1, { hands: [[-0.26, -0.78], [0.13, -0.5]], arms: [-1, -1], face: -0.5 }, { child: true }, { mood: 'open' }));
  },
  (pen, h) => { // One sleeve waves for help
    const { base, a } = h.cloth(2);
    pen.limb(base, [[0, 0.16], [0.02, -0.22], [0.14, -0.5]], [0.09, 0.08, 0.07], undefined, () => {
      for (let i = 0; i < 6; i++) pen.line(a, 0.045, [-0.2, 0.06 - i * 0.11], [0.3, 0.0 - i * 0.11]);
    });
    pen.limb(h.look.skins[2], [[0.14, -0.5], [0.17, -0.62]], [0.045, 0.05]);
    for (const [dx, dy] of [[-0.06, -0.12], [-0.02, -0.16], [0.03, -0.16], [0.07, -0.12]]) pen.limb(h.look.skins[2], [[0.17 + dx * 0.5, -0.62], [0.17 + dx, -0.62 + dy]], [0.02, 0.018]);
    for (const k of [-1, 1]) for (const r of [0.2, 0.27]) pen.arc(h.look.pale, 0.02, 0.17, -0.66, r, (k < 0 ? Math.PI : 0) - 0.4, (k < 0 ? Math.PI : 0) + 0.4);
  },
  (pen, h) => { // The rescue team has pegs and a rope
    const steel = lerpColor(h.look.ink, h.look.pale, 0.66);
    pen.curve(h.white, 0.026, [[-0.4, -0.42], [0, -0.3], [0.38, -0.42]]);
    for (const [x, k, child] of [[-0.4, 1, false], [0.38, 2, true]] as const) pen.at(x, 0.08, 0.84, (p) => h.person(p, k, { hands: [[-0.17, -0.52], [0.24, -0.78]], arms: [1, 1], face: 0.4 }, { child, beard: 0 }, { mood: k > 1 ? 'open' : 'smile', hat: saucepan(k > 1 ? h.any(1) : steel), held: [null, (q) => q.at(0, 0.1, 1, (r) => peg(r, light(h.look, h.wood, 0.4), 0.46), 0.3)], lap: (q) => q.line(h.white, 0.036, [-0.09, -0.52], [0.09, -0.52]) }));
  },
  (pen, h) => { // Is there one clean shirt left?
    const towel = h.any(2);
    pen.at(0, 0.06, 0.94, (p) => h.person(p, 1, { hands: [[-0.24, -0.92], [0.24, -0.92]], arms: [-1, 1], face: 0, nod: -0.04 }, { child: false, cut: 'skirt', low: towel, top: h.white, cloth: 0, beard: 1, style: 0 }, { mood: 'open', held: [null, (q) => {
      q.limb(h.any(1), [[-0.05, 0.03], [0.1, -0.09]], [0.012, 0.012]);
      q.box(h.white, 0.07, -0.14, 0.05, 0.04, 0.01);
    }] }));
  },
  (pen, h) => { // Grandmother just folds
    for (let i = 0; i < 6; i++) {
      const { base, a } = h.cloth(i);
      pen.box(base, 0.2 - (i % 2) * 0.02, -0.1 - i * 0.09, 0.4, 0.09, 0.03);
      pen.line(a, 0.02, [0.25, -0.055 - i * 0.09], [0.52, -0.055 - i * 0.09]);
    }
    const { base, a, b, kind } = h.cloth(7);
    pen.at(-0.16, 0.05, 0.94, (p) => h.person(p, 1, { hands: [[-0.17, -0.6], [0.17, -0.6]], face: 0.1 }, { child: false, cut: 'dress', style: 1, specs: true, beard: 0, hair: distinct(h.look.skins[1], [lerpColor(h.look.pale, h.look.ink, 0.14)], 0) }, { mood: 'closed', lap: (q) => {
      q.poly(base, [[-0.17, -0.62], [0.17, -0.62], [0.16, -0.34], [-0.16, -0.34]]);
      q.clip((c) => c.rect(-0.155, -0.61, 0.31, 0.26), () => fabric(q, kind, [-0.2, -0.65, 0.2, -0.3], base, a, b, 0.09));
    } }));
  },
  (pen, h) => { // The ironing board is fast
    pen.at(0, 0, 1, (p) => {
      p.form(h.any(1), (c) => {
        c.moveTo(-0.6, -0.1);
        c.lineTo(0.4, -0.1);
        c.quadraticCurveTo(0.7, -0.1, 0.76, -0.2);
        c.quadraticCurveTo(0.72, 0, 0.4, 0);
        c.lineTo(-0.6, 0);
        c.closePath();
      });
      for (const x of [-0.4, -0.1, 0.2]) p.disc(h.white, x, -0.05, 0.028);
      p.at(-0.04, -0.09, 0.86, (q) => h.person(q, 1, { hip: [-0.04, -0.4], neck: [0.02, -0.7], hands: [[-0.28, -0.72], [0.3, -0.74]], arms: [1, -1], face: 0.6, feet: [[-0.2, 0], [0.18, 0]], legs: [-1, -1] }, { child: true, style: 3, beard: 0 }, { mood: 'laugh' }));
    }, 0.24);
  },
  (pen, h) => { // The dog has found something in its size
    const { base, a, b, kind } = h.cloth(3);
    const coat = coatOf(h.look, distinct(base, [near(h.look, 30, 0.58), h.look.pale, h.look.ink], 80), near(h.look, 22, 0.34));
    pen.at(0, 0.08, 0.92, (p) => fourLegs(p, 'dog', coat, { mood: 'open', step: 0.12, load: (q) => {
      const vest: Dot[] = [[-0.3, -0.66], [0.3, -0.68], [0.42, -0.5], [0.24, -0.3], [-0.2, -0.27], [-0.34, -0.44]];
      q.blob(base, vest);
      q.clip((c) => traceSmooth(c, vest), () => fabric(q, kind, [-0.45, -0.75, 0.5, -0.2], base, a, b, 0.13));
      q.stroke(deep(h.look, base, 0.72), q.rim, (c) => traceSmooth(c, vest));
    }, hat: (q) => {
      q.at(0.1, -0.86, 1.5, (r) => garment(r, 2, h.cloth(5)), 1.2, false, 0.05);
    } }));
  },
  (pen, h) => { // A good place to sit it out
    pen.at(0, 0.16, 0.94, (p) => {
      p.at(0, -0.12, 0.88, (q) => h.person(q, 1, { hip: [0, -0.2], neck: [0, -0.5], hands: [[-0.22, -0.72], [0.22, -0.72]], arms: [-1, 1], face: 0.1, feet: [[-0.04, 0], [0.04, 0]] }, { child: true, beard: 0 }, { mood: 'laugh', hat: (r) => {
        for (const k of [-1, 1]) r.at(k * 0.62, -1.1, 2.1, (z) => garment(z, 2, h.cloth(k + 4)), k * 0.3 + Math.PI, k > 0, 0.05);
      } }));
      basket(p, light(h.look, h.wood, 0.36));
    }, 0.12);
  },
  (pen, h) => { // With the snow shovel
    pen.at(-0.14, 0.06, 0.94, (p) => h.person(p, 1, { neck: [0.05, -0.77], hands: [[0.02, -0.5], [0.24, -0.56]], arms: [-1, 1], face: 0.5, feet: [[-0.14, 0], [0.09, 0]], legs: [-1, -1] }, { child: false, cut: 'trousers' }, { mood: 'sour' }));
    pen.limb(h.wood, [[-0.18, -0.4], [0.4, -0.64]], [0.017, 0.017]);
    pen.poly(h.any(3), [[0.34, -0.72], [0.7, -0.78], [0.74, -0.54], [0.42, -0.5]]);
    pen.at(0.56, -0.8, 0.42, (q) => garment(q, 6, h.cloth(6)), 0.3);
  },
];

// scheme-mode: semantic — quiet papers and stairs, the laundry in every colour there is
export const laundryBasketAvalanche: PatternGenerator = {
  name: 'laundry-basket-avalanche',
  displayName: 'Laundry Basket Avalanche',
  description:
    'The laundry has waited too long and comes down the stairs: a cat rides on a duvet, father is found by his socks, one sleeve waves for help, a rescue team works with pegs and a rope, somebody calls for the last clean shirt, and grandmother just folds.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const basketSize = getParam(options, paramDefs, 'basketSize');
    const amount = getParam(options, paramDefs, 'clothes');
    const crowd = getParam(options, paramDefs, 'rescue');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, firstEvent, paperRoll] = rolls(forkRand(rand), 4);
    const events = mixed(EVENTS, forkRand(rand));
    const stepAt = forkPlaces(rand);
    const heapAt = forkPlaces(rand);
    const peopleAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity') / basketSize ** 0.8, 0.3, 78, 0.013);

    const colors = look.brights;
    const one = colors[0];
    const white = lerpColor(pale, '#ffffff', 0.35);
    const wood = look.single ? toned(look, one, 0.36) : lerpColor(near(look, 28, 0.44), ink, 0.08);
    const things = look.single ? [toned(look, one, 0.3), toned(look, one, 0.84), toned(look, one, 0.56)] : colors;
    const clothOf = (n: number): Cloth => {
      const base = n % 4 === 3 ? white : things[wrap(n, things.length)];
      return { base, a: distinct(base, [things[wrap(n + 1 + (n % 3), things.length)], white, ink], 80), b: distinct(base, [n % 2 ? white : things[wrap(n + 3, things.length)], ink, pale], 60), kind: wrap(n * 7, 16) };
    };
    const papers = Array.from({ length: 3 }, (_, i) => {
      const color = colors[wrap(Math.floor(paperRoll * colors.length) + i * 2, colors.length)];
      const base = lerpColor(bg, toned(look, color, night ? 0.26 : 0.8), 0.5);
      return { base, line: lerpColor(base, night ? pale : ink, 0.08), dot: lerpColor(base, color, 0.24), kind: [1, 13, 10][i] };
    });
    const stairs = lerpColor(wood, night ? bg : pale, night ? 0.3 : 0.34);

    // ── Stairs that lead down to the right, one flight below the other
    const [run, rise] = [0.92, 0.46];
    const period = 2.42;
    const body = 0.94;
    const slope = rise / run;
    const [baseX, baseY] = [slideX * run, slideY * period];
    const flights = repeats(baseY, period, halfY + slope * halfX, period);
    const steps = repeats(baseX, run, halfX, run * 2);
    const treadY = (i: number, f: number) => baseY + f * period + i * rise;
    const floorAt = (x: number, f: number) => baseY + f * period + ((x - baseX) / run - 0.5) * rise;
    const seen = (y: number, more: number) => y > -halfY - more && y < halfY + more;
    const serial = (i: number, f: number) => i + f * 4;

    for (const f of flights) {
      const { base, line, dot, kind } = papers[wrap(f, papers.length)];
      // The part of this flight that crosses the canvas
      const reach = (y: number) => (y - floorAt(0, f)) / slope;
      const [xa, xb] = [Math.max(-halfX - 0.2, reach(-halfY - period)), Math.min(halfX + 0.2, reach(halfY + period))];
      if (xa >= xb) continue;
      const wall = (c: Ctx) => {
        c.moveTo(xa, floorAt(xa, f) - period + body - 0.2);
        c.lineTo(xb, floorAt(xb, f) - period + body - 0.2);
        c.lineTo(xb, floorAt(xb, f) + 0.5);
        c.lineTo(xa, floorAt(xa, f) + 0.5);
        c.closePath();
      };
      const top = Math.max(-halfY - 0.1, floorAt(xa, f) - period + body - 0.3);
      const low = Math.min(halfY + 0.1, floorAt(xb, f) + 0.6);
      if (low <= top) continue;
      pen.clip(wall, () => fabric(pen, kind, [xa, top, xb, low], base, line, dot, 0.24));
      // Pictures, lamps and a window follow the stairs
      for (const i of steps) {
        const own = rolls(stepAt(i, f), 6);
        const [x, y] = [baseX + (i + 0.5) * run, treadY(i, f) - 1.32];
        if (!seen(y, 0.8) || wrap(serial(i, f), 2)) continue;
        const frame = distinct(base, [wood, things[Math.floor(own[0] * things.length)], white], 60);
        if (own[1] < 0.62) {
          const [w, h] = own[2] < 0.5 ? [0.36, 0.44] : [0.46, 0.36];
          pen.box(frame, x - w / 2, y - h / 2, w, h, 0.01);
          pen.flat(white, x - w / 2 + 0.04, y - h / 2 + 0.04, w - 0.08, h - 0.08);
          const tone = things[Math.floor(own[3] * things.length)];
          if (own[4] < 0.5) pen.at(x, y + 0.02, 0.3, (p) => garment(p, Math.floor(own[5] * 7), clothOf(Math.floor(own[3] * 20))));
          else {
            pen.disc(tone, x + 0.05, y - 0.05, 0.06);
            pen.facet(lerpColor(tone, ink, 0.3), [x - w / 2 + 0.04, y + h / 2 - 0.04], [x - 0.06, y - 0.02], [x + 0.06, y + 0.08], [x + w / 2 - 0.04, y + h / 2 - 0.04]);
          }
        } else if (own[1] < 0.8) { // A lamp
          pen.limb(wood, [[x, y + 0.2], [x, y - 0.02]], [0.02, 0.018]);
          pen.disc(withAlpha(near(look, 48, 0.86), 0.3), x, y - 0.1, 0.3);
          pen.poly(near(look, 48, 0.82), [[x - 0.09, y - 0.24], [x + 0.09, y - 0.24], [x + 0.17, y], [x - 0.17, y]]);
        }
      }
      // The side of the flight, and machines below it
      const side = (c: Ctx) => {
        const [first, last] = [Math.floor((xa - baseX) / run) - 1, Math.ceil((xb - baseX) / run) + 1];
        for (let i = first; i <= last; i++) {
          c.lineTo(baseX + i * run, treadY(i, f));
          c.lineTo(baseX + (i + 1) * run, treadY(i, f));
        }
        c.lineTo(baseX + (last + 1) * run, treadY(last, f) + body + rise * 0.5);
        c.lineTo(baseX + first * run, treadY(first, f) + body - rise * 0.5);
        c.closePath();
      };
      pen.form(stairs, side);
      pen.stroke(deep(look, stairs, 0.3), 0.035, (c) => {
        c.moveTo(xa, floorAt(xa, f) + body - 0.07);
        c.lineTo(xb, floorAt(xb, f) + body - 0.07);
      });
      for (const i of steps) {
        const y = treadY(i, f);
        if (!seen(y, 1.2)) continue;
        const x = baseX + i * run;
        pen.box(light(look, stairs, 0.45), x - 0.05, y - 0.02, run + 0.05, 0.07, 0.015);
        if (wrap(serial(i, f), 3) === 0) { // Round window with foam behind it
          const [mx, my] = [x + run * 0.5, y + 0.53];
          const own = rolls(stepAt(i, f), 6);
          pen.box(white, mx - 0.3, my - 0.33, 0.6, 0.62, 0.05);
          pen.line(lerpColor(white, ink, 0.3), 0.016, [mx - 0.28, my - 0.22], [mx + 0.28, my - 0.22]);
          for (const [d, tone] of [[-0.21, things[0]], [-0.13, things[1 % things.length]], [0.19, ink]] as const) pen.disc(tone, mx + d, my - 0.275, 0.024);
          pen.ball(lerpColor(ink, pale, 0.6), mx, my + 0.03, 0.215);
          pen.disc(look.single ? toned(look, one, 0.66) : near(look, 205, 0.62), mx, my + 0.03, 0.17);
          pen.clip((c) => c.arc(mx, my + 0.03, 0.17, 0, TAU), () => {
            for (let k = 0; k < 3; k++) pen.at(mx + (own[k] - 0.5) * 0.2, my + 0.06 + (own[k + 2] - 0.5) * 0.18, 0.3, (p) => garment(p, Math.floor(own[k + 1] * 7), clothOf(Math.floor(own[k] * 30))), own[k + 3] * 6);
            for (const [dx, r] of [[-0.12, 0.06], [-0.02, 0.07], [0.09, 0.06], [0.16, 0.05]]) pen.disc(withAlpha(white, 0.85), mx + dx, my + 0.17, r);
          });
          pen.arc(white, 0.022, mx, my + 0.03, 0.13, 3.5, 4.5);
        }
      }

      // ── The avalanche itself
      const swell = (x: number) => 0.3 + amount * 0.3 + (Math.sin(x * 1.7 + f * 2) * 0.09 + Math.sin(x * 0.8 + f) * 0.06);
      const mass = clothOf(f * 5 + 60);
      const mid = lerpColor(mass.base, ink, 0.25);
      pen.form(mid, (c) => {
        const [from, to] = [Math.floor(xa / 0.2), Math.ceil(xb / 0.2)];
        for (let i = from; i <= to; i++) c.lineTo(i * 0.2, floorAt(i * 0.2, f) - swell(i * 0.2) + 0.08);
        for (let i = to; i >= from; i--) c.lineTo(i * 0.2, floorAt(i * 0.2, f) + 0.18 + Math.sin(i * 1.3) * 0.04);
        c.closePath();
      });
      const flow = Math.atan2(rise, run);
      const lay = (layer: number, spacing: number, height: (x: number) => number, size: number) => {
        for (const n of repeats(baseX, spacing, halfX, 0.7)) {
          const own = rolls(heapAt(n, f * 3 + layer), 6);
          const x = baseX + (n + own[0]) * spacing;
          const y = floorAt(x, f) - height(x) + (own[1] - 0.5) * 0.16;
          if (!seen(y, 0.6)) continue;
          pen.at(x, y, size * (0.85 + own[2] * 0.4), (p) => garment(p, wrap(n * 3 + layer + f * 2, PIECES.length), clothOf(wrap(n * 5 + f * 3 + layer * 7, 48))), flow - Math.PI / 2 + (own[3] - 0.5) * 1.7, own[4] < 0.5);
        }
      };
      lay(0, 0.36 / (0.55 + amount * 0.45), (x) => swell(x) - 0.1, 0.62);
      for (const i of steps) { // Baskets that have tipped over
        if (wrap(serial(i, f), 5) !== 2) continue;
        const x = baseX + (i + 0.5) * run;
        const y = floorAt(x, f) - swell(x) * 0.5;
        if (seen(y, 1)) pen.at(x, y, 0.98, (p) => basket(p, lerpColor(light(look, wood, 0.4), near(look, 40, 0.7), 0.3)), flow + 1.25);
      }
      lay(1, 0.4 / (0.55 + amount * 0.45), (x) => swell(x) * 0.62, 0.62);
      for (const i of steps) {
        const own = rolls(stepAt(i, f + 500), 5);
        const index = serial(i, f);
        if (wrap(index, 5) === 2 || own[0] > crowd) continue;
        const x = baseX + (i + 0.5 + (own[1] - 0.5) * 0.3) * run;
        const y = floorAt(x, f) - swell(x) + 0.16;
        if (!seen(y, 1.2) || Math.abs(x) > halfX + 0.9) continue;
        const event = events[wrap(index - Math.floor((index + 2) / 5) + f * 3 + Math.floor(firstEvent * 60), events.length)];
        const start = Math.floor(own[2] * 40);
        pen.at(x, y, 0.86, (p) => event(p, {
          look,
          white,
          wood,
          any: (k) => distinct(base, [things[wrap(start + k, things.length)], things[wrap(start + k + 1, things.length)], ink, white], 60),
          cloth: (k) => clothOf(start + k),
          person: (q, k, pose, change = {}, extra = {}) => {
            const wear = wearOf(look, peopleAt(i, f, k), base, things);
            drawPerson(q, { ...wear, ...(change.child && !change.hair ? { hair: distinct(wear.skin, [look.hairs[wrap(i + k, 5)], look.hairs[0], look.hairs[4]], 55), beard: 0 } : {}), ...change }, posed(pose), extra);
          },
        }));
      }
      lay(2, 0.4 / (0.55 + amount * 0.45), (x) => swell(x) * 0.22, 0.6);
      lay(3, 0.46 / (0.55 + amount * 0.45), () => -0.1, 0.54);
    }
    ctx.restore();
  },
};
