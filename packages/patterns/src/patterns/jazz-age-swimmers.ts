import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'swimmerSize', label: 'Swimmer Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'diving', label: 'Diving', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'bandstand', label: 'Band in the Water', min: 0.25, max: 1, step: 0.05, defaultValue: 0.75 },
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
  const rims = distinct(skin, [near(look, 44, 0.66), near(look, 5, 0.4), look.ink, look.pale], 70);
  const blush = lerpColor(skin, look.single ? look.ink : near(look, 6, 0.5), 0.24);
  const [a, b] = [s - 0.35 * (1 + (face > 0 ? 0 : -Math.abs(face) * 0.3)), s + 0.35 * (1 + (face < 0 ? 0 : -Math.abs(face) * 0.3))];
  const eyeY = 0.02;
  for (const x of [a, b]) {
    pen.disc(blush, x + (x < s ? -0.2 : 0.2) * (1 - Math.abs(face) * 0.5), 0.36, 0.17, 0.12);
    if (mood === 'closed' || mood === 'laugh') pen.arc(line, 0.09, x, eyeY + (mood === 'laugh' ? 0.08 : -0.06), 0.14, (mood === 'laugh' ? 1.1 : 0.1) * Math.PI, (mood === 'laugh' ? 1.9 : 0.9) * Math.PI);
    else pen.disc(line, x, eyeY, 0.1, 0.13);
    if (specs) {
      pen.form(withAlpha(near(look, 205, 0.4), 0.55), (c) => c.ellipse(x, eyeY + 0.02, 0.25, 0.25, 0, 0, TAU), 0.09, rims);
    }
  }
  if (specs) pen.line(rims, 0.08, [a + 0.24, eyeY], [b - 0.24, eyeY]);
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
    } else drawHead(head, child && wear.style === 6 ? { ...wear, style: 0 } : wear, face, back, extra.mood ?? 'smile', extra.hat);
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

// ── Laying out ─────────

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

interface Print {
  /** Number of the fabric */
  kind: number;
  base: string;
  a: string;
  b: string;
  size: number;
}

/** A person's clothes with the print on them */
interface Outfit {
  wear: Wear;
  print: Print;
}

/** A print whose colours are easy to tell from each other */
function printOf({ pale, ink }: Look, colors: readonly string[], base: string, kind: number, roll: number, size = 0.07): Print {
  const from = Math.floor(roll * colors.length);
  const a = distinct(base, [pick([pale, colors[from]], (roll * 7) % 1), ...colors.slice(from), pale, ink], 95);
  return { kind, base, a, b: distinct(base, [...colors.filter((color) => color !== a), pale, ink], 70), size };
}

const PRINTS = [0, 1, 12, 5, 4, 7, 9, 2, 3, 6, 10, 15, 11, 14, 8, 13];

function outfitOf(look: Look, rand: Rand, behind: string, serial = 0, colors: readonly string[] = look.brights): Outfit {
  const wear = wearOf(look, rand, behind, colors);
  const own = rolls(rand, 3);
  return { wear, print: printOf(look, colors, wear.top, PRINTS[wrap(serial * 5 + Math.floor(own[0] * 3), PRINTS.length)], own[1], 0.062 + own[2] * 0.03) };
}

const fill = (pen: Pen, { kind, base, a, b, size }: Print, area: Area) => fabric(pen, kind, area, base, a, b, size);

/** Five petals around a middle */
function flower(pen: Pen, x: number, y: number, r: number, color: string, middle: string) {
  for (let k = 0; k < 5; k++) pen.ball(color, ...polar(r * 0.58, k * 1.257 - 1.57, x, y), r * 0.42, r * 0.42, 0, pen.rim * 0.7);
  pen.disc(middle, x, y, r * 0.34);
}

// ── Bathers. The hip stands at zero. ─────────

interface Bather {
  outfit: Outfit;
  cap: string;
  bloom: string;
  /** 0 a flower, 1 a stripe, 2 plain with a strap, 3 a fan of petals */
  capKind: number;
}

const body = (hands: readonly [Dot, Dot], feet: readonly [Dot, Dot], own: Partial<Pose> = {}): Pose => ({ hip: [0, 0], neck: [0, -0.33], hands, feet, face: 0.25, arms: [-1, 1], legs: [0, 0], ...own });

interface Dive {
  pose: Pose;
  /** Turn of the whole body in the air */
  turn: number;
  mood: Mood;
}

const DIVES: readonly Dive[] = [
  { pose: body([[-0.32, -0.46], [0.32, -0.46]], [[-0.015, 0.47], [0.02, 0.47]]), turn: 2.2, mood: 'closed' }, // The swallow
  { pose: body([[-0.02, -0.72], [0.03, -0.72]], [[-0.02, 0.47], [0.02, 0.47]]), turn: 2.75, mood: 'calm' }, // The arrow
  { pose: body([[0.26, -0.24], [0.3, -0.2]], [[0.41, -0.2], [0.43, -0.16]], { neck: [0.05, -0.32], arms: [1, 1], face: 0.7, nod: 0.3 }), turn: 1.5, mood: 'smile' }, // The jackknife
  { pose: body([[0.2, -0.03], [0.22, 0.0]], [[0.1, 0.2], [0.13, 0.22]], { neck: [0.13, -0.29], arms: [1, 1], legs: [-1, -1], face: 0.7, nod: 0.35 }), turn: 0.7, mood: 'laugh' }, // The ball
  { pose: body([[-0.33, -0.44], [0.34, -0.38]], [[-0.27, 0.37], [0.3, 0.34]], { face: 0 }), turn: -0.3, mood: 'open' }, // The star, by mistake
  { pose: body([[-0.26, -0.5], [0.28, -0.52]], [[-0.3, 0.3], [0.34, 0.16]], { legs: [-1, -1], face: 0.7 }), turn: 0.25, mood: 'laugh' }, // Off at a run
  { pose: body([[0.0, -0.74], [0.08, -0.72]], [[-0.05, 0.42], [-0.2, 0.36]], { neck: [0.08, -0.31], legs: [1, 1], face: -0.5, nod: -0.3 }), turn: -2.0, mood: 'closed' }, // Backwards
  { pose: body([[-0.08, -0.02], [0.08, -0.02]], [[-0.03, 0.47], [0.03, 0.47]], { arms: [1, -1], face: 0 }), turn: 0.05, mood: 'calm' }, // Like a candle
  { pose: body([[0.05, -0.62], [0.05, -0.5]], [[-0.16, 0.43], [0.16, 0.2]], { legs: [-1, -1], arms: [1, -1], face: 0.5 }), turn: 1.15, mood: 'smile' }, // Holds the nose
  { pose: body([[-0.31, -0.28], [0.3, -0.52]], [[0.02, 0.47], [0.3, 0.33]], { face: 0.6, legs: [0, -1] }), turn: 2.35, mood: 'laugh' }, // One leg waves
  { pose: body([[-0.33, -0.36], [0.33, -0.36]], [[-0.22, 0.24], [0.22, 0.24]], { legs: [1, -1], face: 0 }), turn: 3.0, mood: 'smile' }, // The frog
  { pose: body([[-0.14, -0.66], [0.3, -0.42]], [[-0.38, 0.24], [0.42, 0.17]], { face: 0.4 }), turn: 0.1, mood: 'closed' }, // The split
  { pose: body([[-0.3, -0.12], [0.32, -0.5]], [[-0.1, 0.45], [0.12, 0.23]], { legs: [0, -1], arms: [1, 1], face: -0.5 }), turn: -1.1, mood: 'open' }, // Sideways
  { pose: body([[0.2, -0.56], [0.26, -0.48]], [[-0.24, 0.24], [-0.17, 0.28]], { neck: [0.1, -0.3], legs: [1, 1], face: 0.6, nod: -0.2 }), turn: 1.5, mood: 'smile' }, // The bow
];

/** A bather in a striped suit with bare arms and legs, light on one side and shade on the other */
function drawBather(pen: Pen, { outfit, cap, bloom, capKind }: Bather, pose: Pose, extra: Extras = {}) {
  const { look } = pen;
  const { wear, print } = outfit;
  const tint = lerpColor(wear.skin, look.ink, 0.17);
  drawPerson(pen, { ...wear, low: wear.skin, shoe: wear.skin, cut: 'jacket' }, pose, {
    print: (p) => {
      fill(p, print, [-0.5, -1.1, 0.5, 0.3]);
      p.flat(withAlpha(look.ink, 0.2), pose.hip[0], -1, 0.5, 1.3);
    },
    sleeves: (p) => p.flat(wear.skin, -1.5, -1.6, 3, 2.6),
    trousers: (p) => {
      p.flat(wear.skin, -1, -1, 2, 2);
      p.flat(tint, -1, pose.hip[1] - 0.04, 2, 0.09);
    },
    skull: (h) => h.at(0, 0.16, 0.86, (q) => drawHead(q, { ...wear, style: 6, hair: wear.skin }, pose.face, false, extra.mood ?? 'smile', (p) => {
      p.form(cap, (c) => {
        c.moveTo(-1.06, 0.16);
        c.bezierCurveTo(-1.2, -1.5, 1.2, -1.5, 1.06, 0.16);
        c.quadraticCurveTo(0.8, -0.44, 0, -0.44);
        c.quadraticCurveTo(-0.8, -0.44, -1.06, 0.16);
      });
      if (capKind === 1) p.curve(bloom, 0.2, [[-0.86, -0.5], [0, -0.8], [0.86, -0.5]]);
      else if (capKind === 0) flower(p, 0.5, -0.86, 0.46, bloom, distinct(bloom, [look.pale, look.ink], 90));
      else if (capKind === 3) for (let k = -2; k <= 2; k++) p.blob(k % 2 ? cap : bloom, [[k * 0.26, -0.96], [k * 0.44 - 0.17, -1.34], [k * 0.46, -1.54], [k * 0.44 + 0.17, -1.34]]);
    }), 0, false, 0.12),
    ...extra,
  });
}

interface Sea {
  look: Look;
  colors: readonly string[];
  wood: string;
  brass: string;
  size: number;
  bather: (k: number) => Bather;
}

// ── The band ─────────

type Player = (pen: Pen, sea: Sea, bather: Bather) => void;
const upright = (hands: readonly [Dot, Dot], own: Partial<Pose> = {}) => posed({ hip: [0, -0.48], neck: [0, -0.81], hands, face: 0.25, arms: [1, -1], legs: [1, -1], feet: [[-0.1, 0], [0.1, 0]], ...own });

const RUN_UP = upright([[-0.24, -0.7], [0.28, -0.98]], { arms: [1, 1], legs: [-1, -1], feet: [[-0.26, -0.1], [0.08, 0]], neck: [0.05, -0.8], face: 0.6 });

const PLAYERS: readonly Player[] = [
  (pen, { brass, look }, bather) => { // The big horn looks over everybody
    pen.limb(brass, [[0.06, -0.62], [0.24, -0.5], [0.16, -0.3], [-0.12, -0.34], [-0.24, -0.6], [-0.2, -1.05]], [0.025, 0.035, 0.045, 0.055, 0.065, 0.08]);
    pen.blob(brass, [[-0.26, -1.02], [-0.46, -1.32], [-0.18, -1.38], [0.1, -1.3], [-0.12, -1.02]]);
    pen.ball(deep(look, brass, 0.4), -0.18, -1.33, 0.25, 0.075, 0.03);
    drawBather(pen, bather, upright([[-0.18, -0.52], [0.17, -0.5]]), { mood: 'closed' });
    pen.limb(brass, [[0.03, -0.86], [0.13, -0.72], [0.16, -0.52], [0.02, -0.36], [-0.2, -0.42]], [0.014, 0.022, 0.032, 0.04, 0.046]);
  },
  (pen, { brass, look }, bather) => { // The curved one sings
    drawBather(pen, bather, upright([[0.07, -0.58], [0.15, -0.42]], { face: 0.6, neck: [-0.03, -0.8], nod: -0.2, arms: [1, -1] }), { mood: 'closed' });
    pen.limb(brass, [[0.05, -0.85], [0.12, -0.8], [0.13, -0.5], [0.2, -0.3], [0.32, -0.36], [0.35, -0.54]], [0.01, 0.016, 0.026, 0.038, 0.046, 0.075]);
    for (const y of [-0.7, -0.6, -0.5, -0.4]) pen.disc(look.pale, 0.13 + (y > -0.45 ? 0.03 : 0), y, 0.014);
  },
  (pen, { colors, look, brass }, bather) => { // The drum keeps dry
    drawBather(pen, bather, upright([[-0.2, -0.76], [0.26, -0.8]], { arms: [-1, 1], face: 0 }), { mood: 'laugh', held: [(p) => p.line(look.ink, 0.016, [0, 0], [0.12, 0.13]), (p) => p.line(look.ink, 0.016, [0, 0], [-0.12, 0.14])] });
    const drum = distinct(bather.outfit.print.base, [colors[0], colors[1 % colors.length], look.pale], 80);
    pen.box(drum, -0.2, -0.56, 0.4, 0.26, 0.02);
    for (let i = 0; i < 5; i++) pen.facet(look.pale, [-0.2 + i * 0.08, -0.54], [-0.16 + i * 0.08, -0.32], [-0.12 + i * 0.08, -0.54]);
    for (const y of [-0.58, -0.31]) pen.box(brass, -0.21, y, 0.42, 0.04, 0.015);
  },
  (pen, { brass, look }, bather) => { // The slide needs room
    drawBather(pen, bather, upright([[0.07, -0.74], [0.3, -0.78]], { face: 0.6, nod: -0.1, neck: [-0.02, -0.81], arms: [-1, 1] }), { mood: 'closed' });
    pen.limb(brass, [[0.08, -0.86], [0.7, -0.97]], [0.014, 0.014]);
    pen.limb(brass, [[0.1, -0.8], [0.7, -0.91], [0.73, -0.96], [0.7, -0.99]], [0.014, 0.014, 0.014, 0.014]);
    pen.limb(brass, [[0.12, -0.92], [-0.05, -1.08], [0.12, -1.13], [0.36, -1.12]], [0.014, 0.018, 0.024, 0.045]);
    pen.poly(brass, [[0.32, -1.16], [0.5, -1.24], [0.5, -1.0], [0.32, -1.08]]);
  },
  (pen, { wood, look }, bather) => { // The bass can swim
    pen.limb(look.ink, [[0.2, -0.6], [0.16, -1.16]], [0.018, 0.018]);
    drawBather(pen, bather, upright([[0.13, -0.98], [0.2, -0.46]], { face: 0.4, arms: [-1, -1] }), { mood: 'smile' });
    pen.blob(wood, [[0.2, -0.74], [0.34, -0.66], [0.31, -0.5], [0.4, -0.3], [0.3, -0.04], [0.08, -0.04], [-0.02, -0.28], [0.1, -0.48], [0.07, -0.66]]);
    for (const x of [0.18, 0.22]) pen.line(look.pale, 0.009, [x, -0.62], [x - 0.02, -0.16]);
    pen.ball(bather.outfit.wear.skin, 0.2, -0.46, 0.032);
  },
];

// ── Bathers in the water. The surface is at zero. ─────────

const SWIMMERS: readonly Player[] = [
  (pen, { look }, bather) => { // The newspaper stays dry
    drawBather(pen, bather, body([[-0.24, 0.02], [0.28, -0.54]], [[-0.3, 0.5], [-0.2, 0.5]], { hip: [-0.1, 0.24], neck: [0, -0.06], face: 0.5, arms: [1, 1] }), { mood: 'calm', held: [null, (p) => p.at(0.04, -0.12, 1, (q) => {
      q.poly(look.pale, [[-0.2, -0.14], [0, -0.1], [0.2, -0.15], [0.2, 0.13], [0, 0.17], [-0.2, 0.14]]);
      q.line(deep(look, look.pale, 0.4), 0.01, [0, -0.1], [0, 0.17]);
      for (const x of [-0.16, 0.04]) for (const y of [0, 0.045, 0.09]) q.line(deep(look, look.pale, 0.45), 0.013, [x, y], [x + 0.11, y + 0.005]);
      for (const x of [-0.16, 0.04]) q.flat(deep(look, look.pale, 0.3), x, -0.09, 0.11, 0.06);
    }, 0.06)] });
  },
  (pen, _, bather) => drawBather(pen, bather, body([[-0.2, 0.05], [0.24, -0.32]], [[0, 0.5], [0, 0.5]], { hip: [-0.14, 0.2], neck: [0.02, -0.03], face: 0.8, arms: [1, 1] }), { mood: 'open' }), // Crawls
  (pen, _, bather) => drawBather(pen, bather, body([[-0.3, 0.06], [0.3, 0.06]], [[0, 0.5], [0, 0.5]], { hip: [0, 0.3], neck: [0, 0.0], face: 0, arms: [-1, 1] }), { mood: 'smile' }), // Floats like a frog
  (pen, _, bather) => pen.at(0, 0.14, 1, (p) => drawBather(p, bather, body([[-0.3, -0.2], [0.3, -0.2]], [[-0.13, 0.45], [0.17, 0.41]], { legs: [0, 1] })), Math.PI + 0.08), // Only the legs are left
  (pen, { colors, look }, bather) => { // A ring for two
    drawBather(pen, bather, body([[-0.24, 0.02], [0.24, 0.02]], [[0, 0.5], [0, 0.5]], { hip: [0, 0.2], neck: [0, -0.12], face: 0.3 }), { mood: 'laugh' });
    for (let i = 0; i < 8; i++) {
      const at = (k: number): Dot => [Math.cos(Math.PI * (k / 8)) * 0.3, 0.03 + Math.sin(Math.PI * (k / 8)) * 0.09];
      pen.limb(i % 2 ? look.pale : colors[0], [at(i), at(i + 1)], [0.06, 0.06]);
    }
  },
];

// ── The beach ─────────

/** A round parasol seen from the side */
function sunshade(pen: Pen, x: number, y: number, r: number, a: string, b: string, turn: number) {
  pen.at(x, y, r, (p) => {
    p.limb(p.look.pale, [[0, 0], [0, -1.5]], [0.035, 0.035]);
    for (let i = 0; i < 6; i++) p.form(i % 2 ? b : a, (c) => {
      const [u, v] = [Math.cos(Math.PI * (1 - i / 6)), Math.cos(Math.PI * (1 - (i + 1) / 6))];
      c.moveTo(0, -2.2);
      c.quadraticCurveTo(u * 0.9, -2.05, u, -1.35);
      c.quadraticCurveTo((u + v) / 2, -1.5, v, -1.35);
      c.quadraticCurveTo(v * 0.9, -2.05, 0, -2.2);
    });
  }, turn, false, 0.03);
}

/** One row of fan-shaped waves; everything below its crests is covered */
function waves(pen: Pen, y: number, reach: number, from: number, r: number, tones: readonly string[], low: number) {
  const { ctx } = pen;
  const first = Math.floor((-reach - from) / (r * 2)) - 1;
  const last = Math.ceil((reach - from) / (r * 2)) + 1;
  pen.flat(tones[0], -reach, y, reach * 2, low);
  tones.forEach((tone, k) => {
    const size = r * (1 - k * 0.24);
    ctx.fillStyle = tone;
    ctx.beginPath();
    for (let i = first; i <= last; i++) {
      const x = from + i * r * 2;
      ctx.moveTo(x + size, y);
      ctx.arc(x, y, size, 0, Math.PI, true);
    }
    ctx.fill();
  });
}

// scheme-mode: semantic — flat poster colours: bg and its tints for sky and sand, blues for the water, the palette in full on suits and caps
export const jazzAgeSwimmers: PatternGenerator = {
  name: 'jazz-age-swimmers',
  displayName: 'Jazz Age Swimmers',
  description:
    'At the bathing beach of long ago all dive at once: striped suits and flowered rubber caps fall past a stepped sun, a band plays up to its knees in water, a dog on the high board thinks again, and a newspaper stays dry.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const size = getParam(options, paramDefs, 'swimmerSize');
    const diving = getParam(options, paramDefs, 'diving');
    const bandstand = getParam(options, paramDefs, 'bandstand');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, hueRoll, diveRoll] = rolls(forkRand(rand), 4);
    const dives = mixed(DIVES, forkRand(rand));
    const players = mixed(PLAYERS, forkRand(rand));
    const swimmers = mixed(SWIMMERS, forkRand(rand));
    const peopleAt = forkPlaces(rand);
    const beachAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.44, 100, 0.012);

    const colors = look.brights;
    const [across, down] = [3.3, 2.0];
    const offY = 0.42 + (slideY - 0.5) * 0.5;
    const reach = halfX + 0.1;
    const water = look.single ? colors[0] : near(look, 208, 0.4);
    const tones = night ? [toned(look, water, 0.34), toned(look, water, 0.6), toned(look, water, 0.24), toned(look, water, 0.8)] : [toned(look, water, 0.4), toned(look, water, 0.92), toned(look, water, 0.3), toned(look, water, 0.7)];
    const sand = look.single ? lerpColor(bg, night ? pale : ink, 0.12) : lerpColor(bg, near(look, 44, night ? 0.4 : 0.8), 0.45);
    const sunColor = look.single ? colors[2] : near(look, 40, night ? 0.72 : 0.74);
    const wood = near(look, 26, 0.46);
    const brass = near(look, 46, 0.74);

    for (const row of repeats(offY, down, halfY, 1.4)) {
      const line = offY + row * down;
      const top = line - 1.32;
      const hue = colors[wrap(row + Math.floor(hueRoll * 9), colors.length)];
      const sky = lerpColor(bg, look.single ? (night ? pale : ink) : hue, night ? 0.12 : 0.1);
      const ray = lerpColor(sky, look.single ? (night ? pale : ink) : sunColor, night ? 0.14 : 0.3);
      const [shiftRoll] = rolls(beachAt(row, 0, 5), 1);
      const shift = (slideX + shiftRoll + row * 0.5) * across;
      pen.flat(sky, -reach, top, reach * 2, 1.4);
      const cells = repeats(shift, across, halfX, across);
      // A stepped sun with rays behind every tower
      for (const col of cells) {
        const x = shift + col * across + 1.65;
        pen.clip((c) => c.rect(x - across / 2, top, across, line - top), () => {
          for (let i = 0; i < 9; i++) {
            const a = Math.PI + (i + 0.25) * (Math.PI / 9);
            pen.facet(ray, [x, line], polar(3, a, x, line), polar(3, a + Math.PI / 18, x, line));
          }
          [0.78, 0.62, 0.46].forEach((r, k) => pen.poly(lerpColor(sky, sunColor, 0.45 + k * 0.26), Array.from({ length: 13 }, (_, i): Dot[] => {
            const [a, b] = [Math.PI + (i / 13) * Math.PI, Math.PI + ((i + 1) / 13) * Math.PI];
            return [polar(r, a, x, line), polar(r * (i % 2 ? 1.07 : 1), (a + b) / 2, x, line), polar(r, b, x, line)];
          }).flat(), 0));
        });
      }
      const seaOf = (col: number): Sea => ({
        look, colors, wood, brass, size,
        bather: (k) => {
          const own = peopleAt(col, row, k);
          const outfit = outfitOf(look, own, k > 19 ? tones[0] : sky, k + col * 3 + row);
          const [capRoll, kindRoll, stripes] = rolls(own, 3);
          const cap = distinct(outfit.wear.skin, [pick(colors, capRoll), ...colors, pale], 80);
          return {
            outfit: { wear: { ...outfit.wear, beard: 0, child: false, specs: false }, print: { ...outfit.print, kind: pick([1, 9, 11, 1, 12, 3, 8, 2], stripes), size: 0.09 } },
            cap,
            bloom: distinct(cap, [colors[wrap(k + 1, colors.length)], pale, ...colors, ink], 90),
            capKind: Math.floor(kindRoll * 4),
          };
        },
      });

      // Towers and boards
      const steel = lerpColor(sky, look.single ? colors[1] : distinct(sky, [pale, ink], 60), night ? 0.62 : 0.9);
      const boards = [[-1, -0.98], [1, -0.7], [-1, -0.42]] as const;
      for (const col of cells) {
        const x = shift + col * across;
        const paint = colors[wrap(col + row, colors.length)];
        for (const s of [-1, 1]) pen.box(steel, x + s * 0.15 - 0.025, line - 1.04, 0.05, 1.2);
        for (let i = 0; i < 6; i++) pen.line(deep(look, steel, 0.4), 0.018, [x - 0.12, line - 0.96 + i * 0.17], [x + 0.12, line - 0.8 + i * 0.17]);
        for (const [s, y] of boards) {
          pen.poly(steel, [[x - s * 0.19, line + y + 0.045], [x + s * 0.34, line + y + 0.045], [x - s * 0.02, line + y + 0.17]]);
          pen.box(paint, Math.min(x - s * 0.22, x + s * 0.62), line + y, 0.84, 0.05, 0.012);
          for (let i = 0; i < 4; i++) pen.flat(pale, x + s * (0.4 + i * 0.06) - 0.014, line + y + 0.004, 0.028, 0.042);
        }
      }
      // Those on the boards
      for (const col of cells) {
        const x = shift + col * across;
        const sea = seaOf(col);
        const [dogRoll] = rolls(peopleAt(col, row, 99), 1);
        const s = 0.62 * size;
        const dog = distinct(sky, [near(look, 28, 0.6), pale, ink], 70);
        if (wrap(col + row, 2)) pen.at(x - 0.48, line - 0.98, s, (p) => drawBather(p, sea.bather(2), RUN_UP, { mood: 'laugh' }), 0, true, 0.019);
        else pen.at(x - 0.42, line - 0.98, 0.42 * size, (p) => fourLegs(p, 'dog', coatOf(look, dog), { mood: 'sour', step: 0.02 }), 0, true, 0.025);
        const waits = [
          upright([[-0.1, -1.1], [0.12, -1.1]], { arms: [-1, 1], feet: [[-0.04, 0], [0.05, 0]], face: 0.6 }),
          upright([[-0.16, -0.52], [0.16, -0.52]], { face: 0.6 }),
          upright([[0.02, -0.66], [0.1, -0.62]], { face: 0.6, arms: [1, -1], neck: [0.03, -0.79], hip: [-0.02, -0.46] }),
        ];
        pen.at(x + 0.44, line - 0.7, s, (p) => drawBather(p, sea.bather(0), pick(waits, dogRoll), { mood: 'calm' }), 0, false, 0.019);
        pen.at(x - 0.46, line - 0.42 - 0.44 * s, s, (p) => drawBather(p, sea.bather(1), body([[-0.12, -0.72], [0.12, -0.72]], [[-0.04, 0.47], [0.05, 0.46]], { face: 0 }), { mood: 'open' }), Math.PI, false, 0.019);
      }
      // Dives in the air
      const slots: readonly Dot[] = [[-0.93, -0.92], [1.12, -1.0], [-0.88, -0.36], [1.68, -0.98], [0.86, -0.42], [2.02, -0.5]];
      for (const col of cells) {
        const x = shift + col * across;
        const sea = seaOf(col);
        slots.forEach(([dx, dy], k) => {
          const [there, jx, jy, jt] = rolls(peopleAt(col, row, 40 + k), 4);
          if (there > diving) return;
          const { pose, turn, mood } = dives[wrap(Math.floor(diveRoll * 14) + (col + row * 3) * 7 + k, dives.length)];
          pen.at(x + dx + (jx - 0.5) * 0.14, line + dy + (jy - 0.5) * 0.1, 0.62 * size, (p) => drawBather(p, sea.bather(k + 2), pose, { mood }), (turn + (jt - 0.5) * 0.3) * (dx < 0 ? -1 : 1), dx < 0, 0.019);
        });
      }

      // Water in rows, with the band and the swimmers in between
      const r = 0.15;
      waves(pen, line + 0.02, reach, shift, r, tones, 0.4);
      for (const col of cells) {
        const x = shift + col * across;
        const sea = seaOf(col);
        const count = Math.max(1, Math.round(bandstand * 4));
        for (let k = 0; k < count; k++) {
          const player = players[wrap(k + col * 2 + row, players.length)];
          pen.at(x + 1.02 + k * 0.42, line + 0.21 + (k % 2) * 0.03, 0.56 * size, (p) => player(p, sea, sea.bather(20 + k)), 0, k === count - 1 && k > 0, 0.02);
        }
      }
      waves(pen, line + 0.16, reach, shift + r, r, tones, 0.4);
      const float = (y: number, k: number, dx: number) => {
        for (const col of cells) {
          const sea = seaOf(col);
          const [jx, turn] = rolls(peopleAt(col, row, 60 + k), 2);
          const swimmer = swimmers[wrap(k + col * 3 + row * 2, swimmers.length)];
          pen.at(shift + col * across + dx + (jx - 0.5) * 0.2, y, 0.62 * size, (p) => swimmer(p, sea, sea.bather(30 + k)), 0, turn < 0.35, 0.019);
        }
      };
      float(line + 0.15, 0, -0.85);
      float(line + 0.15, 1, 0.1);
      waves(pen, line + 0.32, reach, shift, r, tones, 0.4);
      float(line + 0.3, 2, -1.4);
      float(line + 0.3, 3, 0.62);
      waves(pen, line + 0.48, reach, shift + r, r, tones, 0.2);

      // Sand with parasols
      pen.form(sand, (c) => {
        c.moveTo(-reach, line + 0.72);
        c.lineTo(-reach, line + 0.56);
        for (const i of repeats(shift, 0.8, halfX, 1.6)) c.quadraticCurveTo(shift + (i + 0.5) * 0.8, line + (i % 2 ? 0.5 : 0.62), shift + (i + 1) * 0.8, line + 0.56);
        c.lineTo(reach, line + 0.72);
        c.closePath();
      }, 0);
      for (const i of repeats(shift, 0.62, halfX)) {
        const [kind, a, b, turn] = rolls(beachAt(row, i, 2), 4);
        const x = shift + i * 0.62;
        const color = pick(colors, a);
        if (kind < 0.62) sunshade(pen, x, line + 0.76, 0.17 + b * 0.05, color, distinct(color, [pale, ink], 80), (turn - 0.5) * 0.5);
        else {
          pen.ball(color, x, line + 0.6, 0.06, 0.06);
          pen.curve(distinct(color, [pale, ink], 90), 0.018, [[x - 0.045, line + 0.57], [x, line + 0.62], [x + 0.05, line + 0.6]]);
        }
      }
    }
    ctx.restore();
  },
};
