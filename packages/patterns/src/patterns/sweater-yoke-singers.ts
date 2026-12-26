import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'singerSize', label: 'Singer Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'yokePattern', label: 'Yoke Pattern', min: 0.6, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'choir', label: 'Choir', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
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

// ── Laying out ─────────

/** Where drawing happens: about the middle of the canvas, in units of the thing that matters */
function openScene(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number, rim: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit, unit };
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
type HatKind = 'bowler' | 'fedora' | 'top' | 'boater' | 'beret' | 'wrap' | 'scarf' | 'cap' | 'knit' | 'straw' | 'cook' | 'none';

/** Hats sit on a head of radius one */
function drawHat(pen: Pen, kind: HatKind, color: string, band: string, tilt = 0.12) {
  if (kind === 'none') return;
  if (kind === 'scarf') {
    for (const k of [-1, 1]) pen.blob(color, [[0, 1.02], [k * 0.5, 1.12], [k * 0.44, 1.52], [k * 0.12, 1.3]]);
    pen.form(color, (c) => {
      c.moveTo(-0.62, 0.98);
      c.bezierCurveTo(-1.5, 0.5, -1.4, -1.32, 0, -1.3);
      c.bezierCurveTo(1.4, -1.32, 1.5, 0.5, 0.62, 0.98);
      c.bezierCurveTo(1.12, 0.2, 0.9, -0.6, 0, -0.6);
      c.bezierCurveTo(-0.9, -0.6, -1.12, 0.2, -0.62, 0.98);
      c.closePath();
    });
    for (const [x, y] of [[-0.82, -0.62], [-0.3, -0.94], [0.3, -0.94], [0.82, -0.62], [1.1, 0], [-1.1, 0]]) pen.disc(band, x, y, 0.11);
    return;
  }
  pen.at(0, -0.5, 1, (p) => {
    if (kind === 'cap' || kind === 'knit' || kind === 'cook') {
      if (kind === 'cook') {
        for (const [x, y, r] of [[-0.6, -0.95, 0.52], [0.6, -0.95, 0.5], [0, -1.2, 0.6]]) p.ball(color, x, y, r);
        p.box(color, -0.82, -0.9, 1.64, 0.9, 0.12);
        p.flat(color, -0.7, -1.05, 1.4, 0.4);
        return;
      }
      p.form(color, (c) => {
        c.moveTo(-1.04, 0.1);
        c.bezierCurveTo(-1.1, -1.12, 1.1, -1.12, 1.04, 0.1);
        c.quadraticCurveTo(0, -0.16, -1.04, 0.1);
      });
      if (kind === 'knit') {
        p.limb(band, [[-1, 0], [0, -0.16], [1, 0]], [0.19, 0.19, 0.19]);
        p.ball(band, 0, -0.98, 0.3);
      } else p.limb(band, [[0.1, -0.06], [0.9, -0.06], [1.55, 0.12]], [0.1, 0.13, 0.05]);
      return;
    }
    if (kind === 'beret') {
      p.blob(color, [[-1.05, 0], [-1.3, -0.5], [-0.3, -0.95], [0.9, -0.75], [1.05, -0.1], [0, -0.2]]);
      p.line(deep(p.look, color, 0.5), 0.12, [-0.1, -0.88], [0, -1.08]);
      return;
    }
    if (kind === 'wrap') {
      p.blob(color, [[-1.1, 0.12], [-1.15, -0.6], [-0.5, -1.25], [0.5, -1.35], [1.2, -0.8], [1.08, 0.08], [0, -0.22]]);
      for (const k of [0, 1, 2]) p.curve(band, 0.1, [[-1 + k * 0.2, -0.05 - k * 0.36], [0, -0.45 - k * 0.32], [1 - k * 0.04, -0.1 - k * 0.42]]);
      p.blob(color, [[0.3, -1.1], [0.2, -1.8], [0.75, -1.9], [0.7, -1.4], [1.3, -1.6], [1.35, -1.1], [0.7, -0.9]]);
      return;
    }
    const high = kind === 'top' ? 1.5 : kind === 'boater' ? 0.62 : kind === 'straw' ? 0.8 : kind === 'bowler' ? 0.92 : 0.95;
    const brim = kind === 'bowler' ? 1.34 : kind === 'fedora' ? 1.62 : kind === 'straw' ? 1.95 : 1.5;
    p.form(color, (c) => {
      if (kind === 'top') {
        c.moveTo(-0.84, 0);
        c.lineTo(-0.94, -high);
        c.lineTo(0.94, -high);
        c.lineTo(0.84, 0);
      } else if (kind === 'boater') c.rect(-0.86, -high, 1.72, high);
      else if (kind === 'bowler') c.ellipse(0, 0, 0.94, high, 0, Math.PI, TAU);
      else {
        c.moveTo(-0.9, 0);
        c.bezierCurveTo(-0.9, -high * 1.1, -0.5, -high * 1.15, 0, -high * 0.8);
        c.bezierCurveTo(0.5, -high * 1.15, 0.9, -high * 1.1, 0.9, 0);
      }
      c.closePath();
    });
    p.flat(band, -0.87, -0.36, 1.74, 0.26);
    p.form(color, (c) => {
      const lift = kind === 'boater' || kind === 'top' ? 0 : 0.16;
      c.moveTo(-brim, -lift);
      c.quadraticCurveTo(0, 0.3, brim, -lift);
      c.quadraticCurveTo(brim * 0.7, 0.02 - lift, 0.8, -0.1);
      c.lineTo(-0.8, -0.1);
      c.quadraticCurveTo(-brim * 0.7, 0.02 - lift, -brim, -lift);
      c.closePath();
    });
  }, tilt);
}

/** A note of music, about one unit high */
function note(pen: Pen, x: number, y: number, size: number, color: string, pair = false, turn = 0) {
  pen.at(x, y, size, (p) => {
    p.disc(color, 0, 0, 0.2, 0.15, -0.4);
    p.line(color, 0.09, [0.17, -0.04], [0.17, -0.85]);
    if (pair) {
      p.disc(color, 0.6, -0.08, 0.2, 0.15, -0.4);
      p.line(color, 0.09, [0.77, -0.12], [0.77, -0.93]);
      p.line(color, 0.17, [0.19, -0.82], [0.75, -0.9]);
    } else p.curve(color, 0.11, [[0.18, -0.82], [0.46, -0.6], [0.42, -0.34]]);
  }, turn);
}

interface Quay {
  look: Look;
  colors: readonly string[];
  air: string;
  /** Width of a stitch */
  stitch: number;
  serial: number;
  someone: (k: number) => Outfit;
}

// ── Knitting plans: a dot is the wool of the sweater, # and o are two other colours ─────────

const PLANS: readonly (readonly string[])[] = [
  ['..........', '..####....', '.#######..', '.######oo.', '.######oo.', '.######...', '..#...#...', '..........', 'o.o.o.o.o.'], // Sheep
  ['..........', '...##.....', '...###....', '#..##.....', '.#####....', '..####....', '...##.....', '..........', '#o#o#o#o#o'], // Birds
  ['....#...', '#..###..#'.slice(0, 8), '.#.###.#', '..#####.', '#######.', '..#####.', '.#.###.#', '#...#..#', 'oooooooo'], // Stars
  ['..........', '#...###...', '##.#####..', '.######o#.', '##.#####..', '#...###...', '..........', '.o..o..o..', 'o.oo.oo.oo'], // Fish
  ['...#....', '...#....', '..###...', '..###...', '.#####..', '.#####..', '#######.', '...o....', 'oooooooo'], // Trees
  ['##......', '.##..##.', '..####..', '...##...', 'oo......', '.oo..oo.', '..oooo..', '...oo...', '########'], // Waves
  ['.##.##..', '#######.', '#######.', '.#####..', '..###...', '...#....', '........', 'o.o.o.o.', '.o.o.o.o'], // Hearts
  ['....#.....', '....##....', '....###...', '....####..', '....#.....', '.oooooooo.', '..oooooo..', '#........#', '.########.'], // Boats
  ['...##...', '..####..', '.##..##.', '##.oo.##', '##.oo.##', '.##..##.', '..####..', '...##...', 'o..oo..o'], // Diamonds
  ['.#...#...', '.#####...', '.#o#o#...', '.#####..#', '..###..##', '..######.', '..######.', '..#...#..', 'ooooooooo'], // Cats
  ['..#.#...', '.##.##..', '..#.#...', '...o....', '..#.#...', '.##.##..', '..#.#...', '...o....', '.oooooo.'], // Flowers
  ['........', '..###...', '.##.....', '.#......', '.##...o.', '..###...', '........', '#..#..#.', '.##.##.#'], // Moons
  ['#.......', '##.....#', '###...##', '####.###', '########', 'o.o.o.o.', '........', '..o...o.', '.ooo.ooo'], // Hills
];

/** One sheep over the whole chest. It sings as well. */
const GREAT_SHEEP = ['....######....', '..##########..', '.############.', '#####oooo#####', '#o##oooooo##o#', 'oo##o*oo*o##oo', '####oooooo####', '####oo**oo####', '.###oo**oo###.', '..###oooo###..', '...########...', '....*....*....', '....*....*....'];

/** Stitches in circles around the neck */
function yoke(pen: Pen, plan: readonly string[], [a, b]: Pair, stitch: number, from: number) {
  const { ctx } = pen;
  const size = Math.max(stitch, 3 / pen.pixel);
  const rows = Math.min(plan.length, Math.floor(0.33 / size));
  const wide = plan[0].length;
  // As many stitches as fit in the middle circle, in whole repeats
  const count = Math.max(1, Math.round((Math.PI * (from + rows * size * 0.6)) / size / wide)) * wide;
  for (const [sign, color] of [['#', a], ['o', b]] as const) {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let r = 0; r < rows; r++) for (let i = -2; i < count + 2; i++) {
      if (plan[r][wrap(i, wide)] !== sign) continue;
      const [r0, r1] = [from + r * size, from + (r + 1.06) * size];
      const [t0, t1] = [Math.PI - ((i - 0.02) / count) * Math.PI, Math.PI - ((i + 1.03) / count) * Math.PI];
      ctx.moveTo(...polar(r0, t0));
      ctx.lineTo(...polar(r1, t0));
      ctx.lineTo(...polar(r1, t1));
      ctx.lineTo(...polar(r0, t1));
      ctx.closePath();
    }
    ctx.fill();
  }
}

type Pair = readonly [string, string];

function chart(pen: Pen, plan: readonly string[], tones: Readonly<Record<string, string>>, x: number, y: number, size: number) {
  const { ctx } = pen;
  for (const [sign, color] of Object.entries(tones)) {
    ctx.fillStyle = color;
    ctx.beginPath();
    plan.forEach((line, r) => {
      for (let i = 0; i < line.length; i++) if (line[i] === sign) ctx.rect(x + (i - line.length / 2) * size, y + r * size, size * 1.04, size * 1.04);
    });
    ctx.fill();
  }
}

// ── Singers. The neck is at zero, the hips are at 0.62. ─────────

interface Voice {
  /** Number of the plan; -1 is the great sheep */
  plan: number;
  mood: 'closed' | 'open';
  face: number;
  hat: HatKind;
  /** Hands: hold a book, on the chest, or up */
  does: 'book' | 'heart' | 'up' | 'rest';
  child?: boolean;
  beard?: number;
}

function singer(pen: Pen, quay: Quay, k: number, voice: Voice) {
  const { look, colors, serial, stitch } = quay;
  const { wear } = quay.someone(k);
  const wool = distinct(quay.air, [wrap(serial + k, 4) === 3 ? look.pale : colors[wrap(serial + k, colors.length)], ...colors, look.pale, look.ink], 75);
  const a = distinct(wool, [wrap(serial + k, 2) ? look.pale : look.ink, look.pale, look.ink], 110);
  const b = distinct(wool, [colors[wrap(serial + k + 2, colors.length)], ...colors, look.pale, look.ink], 90);
  const wide = 0.9 + wrap((serial + k) * 0.618, 1) * 0.28;
  const cuff = b;
  const arm = (s: number, to: Dot) => {
    const start: Dot = [s * 0.225 * wide, 0.12];
    const joint = elbow(start, to, 0.25, 0.25, s > 0 ? -1 : 1);
    pen.limb(deep(look, wool, 0.1), [start, joint, between(joint, to, 0.82)], [0.078, 0.062, 0.05]);
    pen.limb(cuff, [between(joint, to, 0.72), between(joint, to, 0.88)], [0.05, 0.048], 0.01);
    pen.ball(wear.skin, ...to, 0.046);
  };
  const { does } = voice;
  if (does === 'up') arm(1, [0.42 * wide, -0.2]);
  const body = (c: Ctx) => {
    c.moveTo(-0.08, -0.035);
    c.quadraticCurveTo(-0.24 * wide, 0.0, -0.285 * wide, 0.12);
    c.quadraticCurveTo(-0.25 * wide, 0.36, -0.25 * wide, 0.64);
    c.lineTo(0.25 * wide, 0.64);
    c.quadraticCurveTo(0.25 * wide, 0.36, 0.285 * wide, 0.12);
    c.quadraticCurveTo(0.24 * wide, 0.0, 0.08, -0.035);
    c.closePath();
  };
  pen.form(wool, body);
  pen.clip(body, () => {
    if (voice.plan < 0) chart(pen, GREAT_SHEEP, { '#': distinct(wool, [look.pale, look.ink], 60), o: distinct(look.pale, [near(look, 24, 0.5), look.ink], 60), '*': look.ink }, 0, 0.07, Math.max(0.033, 2.5 / pen.pixel));
    else {
      pen.at(0, -0.06, 1, (p) => yoke(p, PLANS[wrap(voice.plan, PLANS.length)], [a, b], stitch, 0.115));
      // Single stitches in the plain part, and a band at the hem
      const size = Math.max(stitch, 3 / pen.pixel);
      pen.ctx.fillStyle = a;
      pen.ctx.beginPath();
      for (let r = 0; r < 3; r++) for (let i = -5; i < 6; i++) if (pen.pixel > 60) pen.ctx.rect((i + (r % 2) * 0.5) * size * 2.6, 0.36 + r * size * 1.6, size, size);
      pen.ctx.fill();
    }
    pen.flat(b, -0.4, 0.55, 0.8, 0.1);
    for (let i = -8; i < 9; i++) pen.line(deep(look, b, 0.35), 0.01, [i * 0.036, 0.56], [i * 0.036, 0.64]);
  });
  // Collar in ribs
  pen.limb(wear.skin, [[0, 0], [0, -0.09]], [0.06, 0.058], 0);
  pen.form(b, (c) => c.ellipse(0, -0.04, 0.108, 0.052, 0, 0, TAU));
  pen.disc(deep(look, b, 0.4), 0, -0.058, 0.08, 0.026);
  const r = voice.child ? 0.152 : 0.138;
  pen.limb(wear.skin, [[0, -0.05], [0, -0.1]], [0.055, 0.055], 0);
  pen.at(voice.face * 0.02, -0.05 - r, r, (h) => {
    const hair = { ...wear, beard: voice.beard ?? 0, style: voice.child && wear.style === 6 ? 5 : wear.style };
    drawHead(h, hair, voice.face, false, voice.mood, (q) => {
      const s = voice.face * 0.3;
      const line = distinct(wear.skin, [look.ink, look.pale], 60);
      q.disc(line, s, 0.6, 0.27, 0.31);
      q.disc(near(look, 4, 0.52), s, 0.76, 0.17, 0.12);
      if (voice.hat !== 'none') drawHat(q, voice.hat, distinct(wear.hair, [b, wool, look.pale], 60), distinct(b, [a, look.pale, look.ink], 60), 0.05);
    });
  }, voice.face * 0.1, false, 0.1);
  if (does === 'book') {
    for (const s of [-1, 1]) arm(s, [s * 0.15, 0.4]);
    pen.poly(look.pale, [[-0.17, 0.25], [0, 0.29], [0.17, 0.25], [0.17, 0.42], [0, 0.46], [-0.17, 0.42]]);
    pen.line(look.ink, 0.012, [0, 0.29], [0, 0.46]);
    for (const s of [-1, 1]) for (const y of [0.31, 0.345, 0.38]) pen.line(lerpColor(look.ink, look.pale, 0.5), 0.01, [s * 0.035, y + 0.015], [s * 0.135, y - 0.005]);
    for (const s of [-1, 1]) pen.ball(wear.skin, s * 0.17, 0.39, 0.035, 0.045);
  } else if (does === 'heart') {
    arm(-1, [-0.03, 0.42]);
    arm(1, [0.05, 0.34]);
  } else if (does === 'up') arm(-1, [-0.27 * wide, 0.55]);
  else for (const s of [-1, 1]) arm(s, [s * 0.27 * wide, 0.57]);
}

/** So small that only the collar is seen */
function tiniest(pen: Pen, quay: Quay, k: number) {
  const { look } = quay;
  const { wear } = quay.someone(k);
  const wool = toneFor(quay, k);
  pen.at(0, 0.36, 1, (p) => {
    p.at(0, -0.12, 0.15, (h) => drawHead(h, { ...wear, style: 0, beard: 0, specs: false }, 0, false, 'open', (q) => {
      for (const dx of [-0.3, 0, 0.3]) q.curve(wear.hair, 0.18, [[dx, -1], [dx * 1.6, -1.35], [dx * 2.4, -1.4]]);
    }), 0, false, 0.1);
    p.form(wool, (c) => {
      c.moveTo(-0.19, -0.1);
      c.quadraticCurveTo(0, -0.02, 0.19, -0.1);
      c.lineTo(0.23, 0.3);
      c.lineTo(-0.23, 0.3);
      c.closePath();
    });
    for (let i = -4; i < 5; i++) p.line(deep(look, wool, 0.35), 0.014, [i * 0.043, -0.05 - Math.abs(i) * 0.008], [i * 0.048, 0.1]);
    for (const s of [-1, 1]) p.ball(wear.skin, s * 0.3, 0.22, 0.045, 0.04);
  });
}

const toneFor = ({ look, colors, air, serial }: Quay, k: number) => distinct(air, [colors[wrap(serial + k, colors.length)], ...colors, look.pale, look.ink], 80);

/** Seen from behind, on a crate, with a stick */
function conductor(pen: Pen, quay: Quay, k: number) {
  const { look, colors, stitch } = quay;
  const { wear } = quay.someone(k);
  const wool = distinct(quay.air, [look.pale, look.ink], 40);
  const [a, b] = [distinct(wool, [colors[wrap(quay.serial, colors.length)], ...colors, look.ink], 90), distinct(wool, [colors[wrap(quay.serial + 1, colors.length)], ...colors, look.ink], 90)];
  const crate = near(look, 28, 0.48);
  pen.box(crate, -0.3, -0.18, 0.6, 0.18, 0.01);
  for (const x of [-0.12, 0.12]) pen.line(deep(look, crate, 0.4), 0.014, [x, -0.16], [x, -0.02]);
  pen.at(0, -0.18, 1.08, (p) => drawPerson(p, { ...wear, top: wool, low: lerpColor(look.ink, look.pale, 0.12), cut: 'jacket', beard: 0, child: false, style: 4, wide: 1.25 }, posed({ back: true, hands: [[-0.29, -0.96], [0.29, -0.93]], arms: [-1, 1], feet: [[-0.09, 0], [0.09, 0]] }), {
    print: (q) => q.at(0, -0.83, 1, (y) => yoke(y, PLANS[2], [a, b], stitch * 0.62, 0.05)),
    held: [null, (h) => h.line(look.pale, 0.018, [0, 0.03], [0.1, -0.26])],
  }), 0, false, 0.012);
}

/** A seal knows the refrain */
function seal(pen: Pen, { look, air }: Quay) {
  const skin = distinct(air, [lerpColor(look.ink, look.pale, 0.35), look.ink, look.pale], 60);
  pen.blob(skin, [[-0.2, 0.7], [-0.19, 0.1], [-0.12, -0.24], [0.06, -0.38], [0.2, -0.26], [0.18, 0.1], [0.24, 0.7]]);
  pen.disc(light(look, skin, 0.4), 0.04, 0.34, 0.12, 0.26);
  pen.blob(light(look, skin, 0.5), [[0.06, -0.3], [0.3, -0.36], [0.28, -0.18], [0.1, -0.16]], 0.01);
  pen.disc(look.ink, 0.29, -0.33, 0.034, 0.028);
  pen.disc(near(look, 4, 0.5), 0.2, -0.19, 0.06, 0.036);
  for (const x of [-0.0, 0.13]) pen.disc(look.ink, x, -0.27, 0.022, 0.028);
  for (const y of [-0.3, -0.26, -0.22]) pen.line(look.pale, 0.009, [0.2, -0.26], [0.36, y + 0.02]);
  pen.limb(near(look, 4, 0.46), [[-0.17, -0.04], [0.02, 0.02], [0.2, -0.06]], [0.05, 0.055, 0.05], 0.012);
  pen.limb(near(look, 4, 0.46), [[-0.12, 0], [-0.2, 0.22]], [0.045, 0.05], 0.012);
}

// scheme-mode: semantic — harbour and hills in cool tints, houses and boats warm, the sweaters in the full palette
export const sweaterYokeSingers: PatternGenerator = {
  name: 'sweater-yoke-singers',
  displayName: 'Sweater Yoke Singers',
  description:
    'The choir from the islands wears its sweaters, and the patterns sing along: a sheep on a chest opens its mouth, a row of birds is half a tone too high, one singer is so small that only the collar is seen, and the wind takes the last note.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const size = getParam(options, paramDefs, 'singerSize');
    const fine = getParam(options, paramDefs, 'yokePattern');
    const choir = getParam(options, paramDefs, 'choir');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const singerAt = forkPlaces(rand);
    const townAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.5, 108, 0.012);

    const colors = look.brights;
    const second = night ? pale : ink;
    const start = Math.floor(first * 60);
    const down = 0.52 + 1.4 * size;
    const offY = 0.62 + (slideY - 0.5) * 0.4;
    const reach = halfX + 0.1;
    const step = 0.66 * size;
    const stitch = 0.031 / fine;
    for (const row of repeats(offY, down, halfY, 0.5)) {
      // The rail of the quay; the choir stands behind it
      const rail = offY + row * down;
      const top = rail + 0.34 - down;
      const [shift] = rolls(townAt(row, 0, 9), 1);
      const air = single ? lerpColor(bg, second, 0.05) : lerpColor(bg, near(look, [205, 38, 330][wrap(row + start, 3)], 0.7), night ? 0.12 : 0.28);
      const sea = single ? lerpColor(bg, second, 0.2) : lerpColor(near(look, 210, night ? 0.34 : 0.56), bg, 0.25);
      pen.flat(air, -reach, top, reach * 2, down);
      const shore = rail - 1.02 * size;
      // Hills, and a village at their feet
      for (const [n, h] of [[0, 0.5], [1, 0.34]] as const) for (const i of repeats(shift + n * 0.6, 1.5, halfX, 1.5)) {
        const [r] = rolls(townAt(row, i, n), 1);
        pen.disc(lerpColor(air, single ? second : near(look, 140, 0.45), 0.22 + n * 0.16), shift + n * 0.6 + i * 1.5, shore + 0.06, 1.05, h + r * 0.14);
      }
      for (const i of repeats(shift, 0.42, halfX, 0.3)) {
        const [there, tone, h, boat] = rolls(townAt(row, i, 3), 4);
        const x = shift + i * 0.42;
        if (there < 0.68) {
          const wall = lerpColor(pick(colors, tone), air, 0.22);
          const y = shore - 0.17 - h * 0.05;
          pen.poly(wall, [[x - 0.1, shore + 0.04], [x - 0.1, y], [x, y - 0.1], [x + 0.1, y], [x + 0.1, shore + 0.04]], 0.01);
          pen.line(deep(look, wall, 0.5), 0.026, [x - 0.12, y + 0.015], [x, y - 0.105], [x + 0.12, y + 0.015]);
          for (const dx of [-0.045, 0.045]) pen.flat(near(look, 48, 0.86), x + dx - 0.018, y + 0.05, 0.036, 0.045);
        }
        if (boat > 0.72) pen.at(x + 0.2, shore + 0.3, 0.2, (p) => {
          p.poly(pick(colors, wrap(tone + 0.4, 1)), [[-0.8, -0.1], [0.8, -0.1], [0.5, 0.3], [-0.55, 0.3]], 0.05);
          p.poly(pale, [[0, -1.2], [0.7, -0.24], [0, -0.24]], 0.05);
          p.poly(pale, [[-0.12, -1], [-0.12, -0.24], [-0.6, -0.24]], 0.05);
        });
      }
      pen.flat(sea, -reach, shore + 0.03, reach * 2, rail - shore);
      for (const n of [0, 1, 2]) for (const i of repeats(shift + n * 0.2, 0.55, halfX)) pen.arc(light(look, sea, 0.4), 0.018, shift + n * 0.2 + i * 0.55, shore + 0.02 + n * 0.16, 0.11, 0.6, Math.PI - 0.6);

      const plank = near(look, 28, night ? 0.4 : 0.5);
      for (const tier of [1, 0]) {
        const from = (slideX + row * 0.31 + tier * 0.5) * step;
        if (!tier) { // The back row stands behind a wall
          const wall = lerpColor(plank, single ? bg : pale, 0.3);
          pen.box(wall, -reach - 0.1, rail - 0.38 * size, reach * 2 + 0.2, 0.5 * size, 0, 0.012);
          for (const i of repeats(shift, 0.5, halfX)) pen.line(deep(look, wall, 0.25), 0.012, [shift + i * 0.5, rail - 0.36 * size], [shift + i * 0.5, rail]);
        }
        for (const i of repeats(from, step, halfX, 0.7)) {
          const [there, dx, dy, turn, moods, holds] = rolls(singerAt(row, i, tier), 6);
          const x = from + (i + (dx - 0.5) * 0.12) * step;
          const n = i + tier * 5 + row * 4 + start;
          const quay: Quay = { look, colors, air, stitch, serial: n * 2 + tier, someone: (k) => outfitOf(look, singerAt(row, i, tier, k + 1), air) };
          const role = wrap(n, 13);
          if (there > choir) continue;
          const y = rail - (tier ? 0.98 : 0.6) * size + 0.02 + (dy - 0.5) * 0.09;
          pen.at(x, y, size, (p) => {
            if (!tier && role === 4) tiniest(p, quay, 0);
            else if (!tier && role === 9) seal(p, quay);
            else singer(p, quay, 0, {
              plan: role === 1 ? -1 : wrap(n * 5 + tier, PLANS.length),
              mood: moods < 0.55 ? 'closed' : 'open',
              face: (turn - 0.5) * 1.5,
              hat: (['knit', 'none', 'cap', 'none', 'knit', 'none', 'scarf', 'none'] as const)[wrap(n * 3 + tier, 8)],
              does: tier || role === 1 ? 'rest' : (['book', 'heart', 'rest', 'book', 'up'] as const)[Math.floor(holds * 5)],
              child: wrap(n, 5) === 2,
              beard: wrap(n, 5) === 2 ? 0 : [0, 2, 0, 1][wrap(n, 4)],
            });
          });
        }
      }
      // Planks of the quay with a string of little flags
      pen.box(plank, -reach - 0.1, rail, reach * 2 + 0.2, 0.36, 0, 0.012);
      for (const y of [0.12, 0.24]) pen.flat(deep(look, plank, 0.3), -reach, rail + y, reach * 2, 0.014);
      for (const i of repeats(shift, 0.8, halfX)) {
        pen.curve(pale, 0.014, [[shift + i * 0.8, rail + 0.04], [shift + (i + 0.5) * 0.8, rail + 0.12], [shift + (i + 1) * 0.8, rail + 0.04]]);
        for (let k = 0; k < 5; k++) {
          const t = (k + 0.5) / 5;
          const [x, y] = [shift + (i + t) * 0.8, rail + 0.04 + Math.sin(t * Math.PI) * 0.075];
          pen.facet(distinct(plank, [colors[wrap(k + i, colors.length)], pale], 60), [x - 0.05, y], [x + 0.05, y], [x, y + 0.1]);
        }
      }
      // The one with the stick, and the notes that the wind takes
      for (const i of repeats(from2(slideX, row), 3.7, halfX, 1.4)) {
        const x = from2(slideX, row) + i * 3.7;
        const [there] = rolls(townAt(row, i, 6), 1);
        const quay: Quay = { look, colors, air, stitch, serial: i * 3 + row + start, someone: (k) => outfitOf(look, townAt(row, i, 20 + k), air) };
        if (there < choir) pen.at(x, rail + 0.34, size * 0.98, (p) => conductor(p, quay, 0));
        const tone = distinct(air, [ink, pale], 80);
        const loose = distinct(air, [near(look, 4, 0.46), ink, pale], 80);
        const sky = rail - 1.34 * size - 0.05;
        for (const [k, [dx, dy, s, turn]] of ([[-0.9, 0.1, 0.17, 0], [-0.5, 0.0, 0.19, -0.15], [-0.12, 0.08, 0.18, 0.1], [1.0, -0.05, 0.24, 0.7]] as const).entries()) note(pen, x + dx, sky + dy, s, k === 3 ? loose : tone, k % 2 === 1 && k < 3, turn);
        const wind = lerpColor(air, night ? pale : pale, night ? 0.4 : 0.85);
        for (const [k, dy] of [0.02, -0.1, -0.2].entries()) pen.stroke(wind, 0.026, (c) => {
          c.moveTo(x + 0.25 + k * 0.08, sky + dy);
          c.bezierCurveTo(x + 0.5, sky + dy - 0.08, x + 0.65, sky + dy + 0.08, x + 0.86 - k * 0.04, sky + dy - 0.02);
          c.bezierCurveTo(x + 0.98, sky + dy - 0.08, x + 0.9, sky + dy - 0.14, x + 0.84, sky + dy - 0.09);
        });
      }
    }
    ctx.restore();
  },
};

const from2 = (slide: number, row: number) => (slide + row * 0.47) * 3.7;
