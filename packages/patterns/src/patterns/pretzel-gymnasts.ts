import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gymnastSize', label: 'Gymnast Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bends', label: 'Bends', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'contest', label: 'Contest', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Knots: closed lines with every crossing over and under in turn ─────────

interface Spot {
  x: number;
  y: number;
  /** Unit vector along the line */
  dx: number;
  dy: number;
}
interface Loop {
  spots: Spot[];
  /** Where the head and the feet are, as places in `spots` */
  head: number;
  feet: number;
}
interface Knot {
  loops: Loop[];
  /** Pieces that lie on top: which loop, and the place of the crossing */
  over: { loop: number; at: number }[];
  thick: number;
}
type Curve = (t: number) => Dot;

/** Closed lines, `t` from 0 to 1. `feet` is the share of the line from the head to the feet. */
const CURVES: readonly { curves: readonly Curve[]; thick: number; feet?: number; wild: number }[] = [
  { curves: [(t) => [Math.sin(t * TAU) + 2 * Math.sin(2 * t * TAU), -Math.cos(t * TAU) + 2 * Math.cos(2 * t * TAU)]], thick: 1, wild: 0.2 }, // Three leaves
  { curves: [(t) => [Math.sin(t * TAU), Math.sin(2 * t * TAU) * 0.62]], thick: 1.1, feet: 0.44, wild: 0 }, // An eight that lies down
  { curves: [(t) => { // One loop inside the other
    const [x, y] = polar(1 + 2.7 * Math.cos(t * TAU), t * TAU);
    return [y, x];
  }], thick: 1.06, feet: 0.92, wild: 0 },
  { curves: [(t) => { // A pretzel, as the baker makes it
    const points: Dot[] = [[0, -0.52], [-0.5, -0.86], [-1, -0.46], [-0.88, 0.24], [-0.3, 0.72], [0.26, 0.3], [0.12, -0.02], [-0.12, -0.02], [-0.26, 0.3], [0.3, 0.72], [0.88, 0.24], [1, -0.46], [0.5, -0.86]];
    const n = points.length;
    const at = t * n;
    const i = Math.floor(at);
    const u = at - i;
    const [a, b, c, d] = [-1, 0, 1, 2].map((k) => points[wrap(i + k, n)]);
    return [0, 1].map((k) => 0.5 * (2 * b[k] + (c[k] - a[k]) * u + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * u * u + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * u ** 3)) as unknown as Dot;
  }], thick: 0.96, wild: 0.2 },
  { curves: [(t) => polar(2 + Math.cos(2.5 * t * 2 * TAU) * 0.86, t * 2 * TAU + Math.PI / 10)], thick: 0.8, wild: 0.6 }, // Five leaves
  { curves: [(t) => [(2 + Math.cos(2 * t * TAU)) * Math.cos(3 * t * TAU), (2 + Math.cos(2 * t * TAU)) * Math.sin(3 * t * TAU)]], thick: 0.76, wild: 0.8 }, // Sailors call it a figure of eight
  { curves: [(t) => { // Four petals, turned so that they stand like a clover
    const [x, y] = [Math.cos(t * TAU) + 0.92 * Math.cos(-3 * t * TAU), Math.sin(t * TAU) + 0.92 * Math.sin(-3 * t * TAU)];
    return [x - y, x + y];
  }], thick: 0.94, wild: 0.4 },
  { curves: [(t) => [Math.sin(2 * t * TAU) * 1.02, Math.sin(3 * t * TAU)]], thick: 0.66, wild: 0.7 }, // A net
  { curves: [(t) => [Math.sin(2 * t * TAU) * 0.56, Math.cos(t * TAU) * 1.06]], thick: 1.1, wild: 0 }, // An eight that stands
  { curves: [(t) => [Math.sin(3 * t * TAU) * 0.46 * (1.1 + 0.2 * Math.cos(t * TAU * 2)), Math.cos(t * TAU) * 1.05]], thick: 0.9, wild: 0.5 }, // A plait
  { curves: [ // Two who share a medal
    (t) => [-0.42 + Math.cos(t * TAU) * 0.72, Math.sin(t * TAU) * 0.8],
    (t) => [0.42 + Math.cos(-t * TAU) * 0.72, Math.sin(-t * TAU) * 0.8],
  ], thick: 0.96, feet: 0.52, wild: 0 },
];
const PAIR = CURVES.length - 1;
const COUNT = 112;

function knotOf({ curves, thick, feet = 0.62 }: (typeof CURVES)[number]): Knot {
  const raw = curves.map((curve) => Array.from({ length: 401 }, (_, i) => curve(i / 400)));
  const all = raw.flat();
  const [x0, x1] = [Math.min(...all.map((p) => p[0])), Math.max(...all.map((p) => p[0]))];
  const [y0, y1] = [Math.min(...all.map((p) => p[1])), Math.max(...all.map((p) => p[1]))];
  const scale = Math.min(1.12 / (x1 - x0), 1.06 / (y1 - y0));
  const lines = raw.map((points) => {
    // Even steps along the line
    const sized = points.map(([x, y]): Dot => [(x - (x0 + x1) / 2) * scale, (y - y1) * scale]);
    const far = [0];
    for (let i = 1; i < sized.length; i++) far.push(far[i - 1] + Math.hypot(sized[i][0] - sized[i - 1][0], sized[i][1] - sized[i - 1][1]));
    let k = 0;
    const even = Array.from({ length: COUNT }, (_, i): Dot => {
      const goal = (i / COUNT) * far[400];
      while (far[k + 1] < goal) k++;
      return between(sized[k], sized[k + 1], (goal - far[k]) / Math.max(1e-6, far[k + 1] - far[k]));
    });
    return even.map(([x, y], i): Spot => {
      const [a, b] = [even[wrap(i - 1, COUNT)], even[(i + 1) % COUNT]];
      const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return { x, y, dx: (b[0] - a[0]) / long, dy: (b[1] - a[1]) / long };
    });
  });
  // Crossings
  const cuts: { a: readonly [number, number]; b: readonly [number, number] }[] = [];
  const side = (p: Spot, q: Spot, r: Spot) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  lines.forEach((one, l) => lines.forEach((two, m) => {
    if (m < l) return;
    for (let i = 0; i < COUNT; i++) for (let j = l === m ? i + 3 : 0; j < COUNT; j++) {
      if (l === m && wrap(i - j, COUNT) < 3) continue;
      const [p, q, r, s] = [one[i], one[(i + 1) % COUNT], two[j], two[(j + 1) % COUNT]];
      if (side(p, q, r) * side(p, q, s) < 0 && side(r, s, p) * side(r, s, q) <= 0) cuts.push({ a: [l, i], b: [m, j] });
    }
  }));
  const over: Knot['over'] = [];
  const done = new Map<number, boolean>();
  lines.forEach((_, l) => {
    const visits = cuts.flatMap(({ a, b }, id) => [a, b].filter(([loop]) => loop === l).map(([, at]) => ({ id, at }))).sort((p, q) => p.at - q.at);
    let up = true;
    for (const { id, at } of visits) {
      const before = done.get(id);
      if (before !== undefined) up = !before;
      else done.set(id, up);
      if (up) over.push({ loop: l, at });
      up = !up;
    }
  });
  const loops = lines.map((spots, l): Loop => {
    const marks = cuts.flatMap(({ a, b }) => [a, b]).filter(([loop]) => loop === l).map(([, at]) => at);
    const room = (i: number) => Math.min(COUNT, ...marks.map((at) => Math.min(wrap(i - at, COUNT), wrap(at - i, COUNT))));
    const best = (score: (i: number) => number) => spots.reduce((top, _, i) => (score(i) > score(top) ? i : top), 0);
    const head = best((i) => -spots[i].y * 1.2 + Math.min(room(i), 9) * 0.05);
    const goal = Math.round(head + feet * COUNT);
    const near2 = best((i) => Math.min(room(i), 8) * 0.8 - Math.min(wrap(i - goal, COUNT), wrap(goal - i, COUNT)));
    return { spots, head, feet: near2 };
  });
  return { loops, over, thick };
}

// ── Bodies that are long enough for it ─────────

interface Suit {
  skin: string;
  base: string;
  a: string;
  b: string;
  kind: number;
  wear: Pick<Wear, 'skin' | 'hair' | 'style' | 'beard' | 'specs'>;
  mood: Mood;
}

function body(pen: Pen, { loops, over, thick }: Knot, suits: readonly Suit[]) {
  const { ctx, look } = pen;
  const long = loops.map(({ head, feet }) => wrap(feet - head, COUNT));
  /** Half the width at a place, counted from the head */
  const half = (l: number, n: number) => {
    const legs = long[l];
    if (n <= legs) {
      const t = n / legs;
      return thick * (t < 0.12 ? mix(0.07, 0.092, t / 0.12) : t < 0.4 ? mix(0.092, 0.1, (t - 0.12) / 0.28) : mix(0.1, 0.052, (t - 0.4) / 0.6));
    }
    const t = (n - legs) / (COUNT - legs);
    return thick * mix(0.042, 0.072, t);
  };
  const edge = (l: number, n: number, k: number): Dot => {
    const { spots, head } = loops[l];
    const { x, y, dx, dy } = spots[wrap(head + n, COUNT)];
    const w = half(l, wrap(n, COUNT)) * k;
    return [x - dy * w, y + dx * w];
  };
  const quad = (c: Ctx, l: number, n0: number, n1: number, k0: number, k1: number) => {
    c.moveTo(...edge(l, n0, k0));
    for (let n = n0 + 1; n <= n1; n++) c.lineTo(...edge(l, n, k0));
    for (let n = n1; n >= n0; n--) c.lineTo(...edge(l, n, k1));
    c.closePath();
  };
  const fill = (color: string, trace: (c: Ctx) => void) => pen.form(color, trace, 0);
  const strand = (l: number, from: number, to: number, shade: boolean) => {
    const { skin, base, a, b, kind } = suits[l % suits.length];
    const legs = long[l];
    const cuff = Math.round(legs * 0.86);
    const sleeve = Math.round(COUNT - (COUNT - legs) * 0.42);
    if (shade) pen.clip((c) => loops.forEach((_, m) => quad(c, m, 0, COUNT, -1, 1)), () => pen.stroke(withAlpha(look.ink, 0.28), half(l, wrap((from + to) >> 1, COUNT)) * 2 + 0.075, (c) => {
      for (let n = from + 1; n < to; n++) c.lineTo(...edge(l, n, 0));
    }));
    // Rims at both sides, none at the ends
    const rim = Math.max(pen.rim, 1.2 / pen.pixel);
    for (const k of [-1, 1]) pen.stroke(deep(look, base, 0.75), rim * 2, (c) => {
      for (let n = from; n <= to; n++) c.lineTo(...edge(l, n, k));
    });
    const parts: { from: number; to: number; color: string }[] = [
      { from: 0, to: cuff, color: base },
      { from: cuff, to: sleeve, color: skin },
      { from: sleeve, to: COUNT, color: base },
    ];
    for (const lap of [-COUNT, 0, COUNT]) for (const part of parts) {
      const [p, q] = [Math.max(from, part.from + lap), Math.min(to, part.to + lap)];
      if (p < q) fill(part.color, (c) => quad(c, l, p, q, -1, 1));
    }
    ctx.lineCap = 'butt';
    const suited = (n: number) => wrap(n, COUNT) < cuff || wrap(n, COUNT) >= sleeve;
    // The suit
    const each = (step: number, draw: (n: number, i: number) => void) => {
      for (let i = Math.floor(from / step) - 1; i * step <= to; i++) {
        const n = i * step;
        if (n + step > from && n < to && suited(n) && suited(n + step)) draw(n, wrap(i, 1e6));
      }
    };
    const cells = (color: string, step: number, trace: (c: Ctx, n: number, i: number) => void) => fill(color, (c) => each(step, (n, i) => trace(c, n, i)));
    const suitPrint = () => {
      if (kind === 0) cells(a, 2, (c, n, i) => i % 2 && quad(c, l, n, n + 2, -1, 1)); // Rings
      else if (kind === 1) for (const [k, tone] of [[0.5, a], [-0.5, b]] as const) cells(tone, 1, (c, n) => quad(c, l, n, n + 1, k - 0.2, k + 0.2)); // Two lines
      else if (kind === 2) { // Checks
        cells(a, 2, (c, n, i) => quad(c, l, n, n + 2, i % 2 ? -1 : 0, i % 2 ? 0 : 1));
      } else if (kind === 3) each(4, (n, i) => pen.disc(i % 2 ? a : b, ...edge(l, n + 2, 0), half(l, wrap(n + 2, COUNT)) * 0.5)); // Dots
      else if (kind === 4) cells(a, 4, (c, n) => { // Arrows
        c.moveTo(...edge(l, n, -1));
        c.lineTo(...edge(l, n + 2, 0));
        c.lineTo(...edge(l, n, 1));
        c.lineTo(...edge(l, n + 2, 1));
        c.lineTo(...edge(l, n + 4, 0));
        c.lineTo(...edge(l, n + 2, -1));
        c.closePath();
      });
      else if (kind === 5) cells(a, 4, (c, n) => { // Diamonds
        c.moveTo(...edge(l, n, 0));
        c.lineTo(...edge(l, n + 2, 0.86));
        c.lineTo(...edge(l, n + 4, 0));
        c.lineTo(...edge(l, n + 2, -0.86));
        c.closePath();
      });
      else if (kind === 6) cells(a, 1, (c, n) => quad(c, l, n, n + 1, 0, 1)); // Half and half
      else if (kind === 7) cells(a, 4, (c, n, i) => { // Teeth
        const k = i % 2 ? 1 : -1;
        c.moveTo(...edge(l, n, k));
        c.lineTo(...edge(l, n + 2, -k * 0.5));
        c.lineTo(...edge(l, n + 4, k));
        c.closePath();
      });
      else cells(a, 6, (c, n, i) => i % 2 && quad(c, l, n, n + 6, -1, 1)); // Broad blocks
    }
    if (shade) pen.clip((c) => quad(c, l, from, to, -1, 1), suitPrint);
    else suitPrint();
    // The line between two legs, and between two arms
    const split = Math.round(legs * 0.5);
    const pair = (n: number) => wrap(n, COUNT) >= split && wrap(n, COUNT) < COUNT - 5;
    pen.stroke(deep(look, base, 0.75), pen.rim * 0.9, (c) => {
      let on = false;
      for (let n = from; n <= to; n++) {
        if (!pair(n)) on = false;
        else {
          if (on) c.lineTo(...edge(l, n, 0));
          else c.moveTo(...edge(l, n, 0));
          on = true;
        }
      }
    });
  };
  loops.forEach((_, l) => {
    // Overlapping pieces, so that a line can close
    strand(l, 0, COUNT, false);
  });
  const reach = Math.ceil((0.14 * thick + 0.05) / (Math.hypot(loops[0].spots[1].x - loops[0].spots[0].x, loops[0].spots[1].y - loops[0].spots[0].y) || 1));
  for (const { loop, at } of over) {
    const n = wrap(at - loops[loop].head, COUNT);
    strand(loop, n - reach, n + reach + 1, true);
  }
  // Hands that hold the feet, and the head
  loops.forEach(({ spots, head, feet }, l) => {
    const { skin, wear, mood } = suits[l % suits.length];
    const { x, y, dx, dy } = spots[feet];
    pen.at(x, y, thick, (p) => {
      for (const k of [-1, 1]) {
        p.blob(skin, [[-0.07, k * 0.012], [-0.05, k * 0.066], [0.05, k * 0.076], [0.15, k * 0.09], [0.17, k * 0.045], [0.08, k * 0.008]]);
        if (p.pixel > 60) for (const t of [0.03, 0.05, 0.07]) p.line(deep(look, skin, 0.35), 0.008, [0.155, k * t + k * 0.008], [0.135, k * t + k * 0.004]);
      }
      for (const k of [-1, 1]) {
        p.ball(skin, -0.05, k * 0.05, 0.034, 0.046, k * 0.3);
        for (const t of [-0.07, -0.05, -0.03]) p.line(deep(look, skin, 0.35), 0.007, [t, k * 0.034], [t, k * 0.066]);
      }
    }, Math.atan2(dy, dx));
    const top = spots[head];
    const out = top.dx > 0 ? 1 : -1;
    const [ox, oy] = [top.dy * out, -top.dx * out];
    const r = 0.145;
    pen.limb(skin, [[top.x, top.y], [top.x + ox * 0.13, top.y + oy * 0.13]], [0.045, 0.04]);
    pen.at(top.x + ox * 0.2, top.y + oy * 0.2, r, (h) => drawHead(h, wear, 0, false, mood), Math.atan2(ox, -oy) * 0.5, false, Math.max(0.09, pen.rim / r));
  });
}

// ── The contest ─────────

interface Hall {
  look: Look;
  white: string;
  gold: string;
  dough: string;
  any: (k: number) => string;
  person: (pen: Pen, k: number, pose: Partial<Pose>, change?: Partial<Wear>, extra?: Extras) => void;
}

const pretzelLine: Curve = CURVES[3].curves[0];
function realPretzel(pen: Pen, x: number, y: number, size: number, dough: string, salt: string) {
  pen.at(x, y, size, (p) => {
    const points = Array.from({ length: 40 }, (_, i) => pretzelLine(i / 40)).map(([a, b]): Dot => [a * 0.5, b * 0.5]);
    p.curve(deep(p.look, dough, 0.72), 0.25, points, true);
    p.curve(dough, 0.2, points, true);
    p.curve(deep(p.look, dough, 0.72), 0.25, points.slice(12, 18));
    p.curve(dough, 0.2, points.slice(11, 19));
    p.curve(light(p.look, dough, 0.4), 0.035, points.slice(1, 9).map(([a, b]): Dot => [a * 1.05, b * 1.05 - 0.01]));
    for (let i = 0; i < 40; i += 3) p.box(salt, points[i][0] + (i % 2 ? 0.02 : -0.05), points[i][1] + (i % 4 ? 0.02 : -0.04), 0.035, 0.035, 0.005, 0.008);
  });
}
const CARDS: readonly ((pen: Pen, hall: Hall) => void)[] = [
  (p, h) => p.form(h.gold, (c) => {
    for (let i = 0; i < 10; i++) c.lineTo(...polar(i % 2 ? 0.024 : 0.055, (i / 10) * TAU - Math.PI / 2));
    c.closePath();
  }, 0.008),
  (p, h) => p.form(near(h.look, 4, 0.54), (c) => {
    c.moveTo(0, 0.055);
    c.bezierCurveTo(-0.09, -0.01, -0.05, -0.07, 0, -0.03);
    c.bezierCurveTo(0.05, -0.07, 0.09, -0.01, 0, 0.055);
  }, 0.008),
  (p, h) => realPretzel(p, 0, 0, 0.12, h.dough, h.dough),
  (p, h) => {
    p.ball(h.gold, 0, 0, 0.055, 0.055, 0, 0.008);
    for (const k of [-1, 1]) p.disc(h.look.ink, k * 0.02, -0.012, 0.008);
    p.arc(h.look.ink, 0.009, 0, 0.005, 0.028, 0.3, 2.84);
  },
];

const SCENES: readonly ((pen: Pen, hall: Hall) => void)[] = [
  (pen, h) => { // The jury
    [-0.34, 0, 0.34].forEach((x, i) => pen.at(x, 0.04, 0.94, (p) => h.person(p, i + 1, { hands: i % 2 ? [[-0.14, -0.5], [0.05, -1.13]] : [[-0.05, -1.13], [0.14, -0.5]], arms: i % 2 ? [1, 1] : [-1, -1], face: 0 }, { child: false, specs: i === 1 }, { mood: (['smile', 'open', 'laugh'] as const)[i], held: (() => {
      const card = (q: Pen) => {
        q.box(h.white, -0.09, -0.2, 0.18, 0.2, 0.015);
        q.at(0, -0.1, 1.15, (z) => CARDS[(i + 1) % 4](z, h));
      };
      return i % 2 ? [null, card] as const : [card, null] as const;
    })() })));
    pen.box(h.any(0), -0.6, -0.42, 1.2, 0.42, 0.02);
    for (let i = 0; i < 6; i++) pen.facet(h.any(1), [-0.6 + i * 0.2, -0.37], [-0.5 + i * 0.2, -0.2], [-0.4 + i * 0.2, -0.37]);
    pen.box(h.white, -0.63, -0.46, 1.26, 0.07, 0.02);
  },
  (pen, h) => { // Salt is chalk
    pen.at(-0.14, 0, 0.98, (p) => h.person(p, 1, { hands: [[0.06, -0.58], [0.2, -0.6]], arms: [1, -1], face: 0.5 }, { child: false, beard: 0, cut: 'trousers' }, { mood: 'closed' }));
    pen.poly(h.any(0), [[0.02, 0], [0.3, 0], [0.24, -0.38], [0.08, -0.38]]);
    pen.blob(h.white, [[0.0, -0.4], [0.1, -0.5], [0.2, -0.49], [0.32, -0.4], [0.16, -0.36]]);
    pen.poly(h.any(1), [[-0.04, -0.42], [0.36, -0.42], [0.28, -0.32], [0.04, -0.32]]);
    for (const [x, y] of [[0.0, -0.7], [0.12, -0.76], [0.24, -0.7], [0.32, -0.6], [0.06, -0.62], [0.18, -0.64]]) pen.box(h.white, x, y, 0.04, 0.04, 0.005, 0.008);
  },
  (pen, h) => { // The real one gets the full score
    pen.box(h.white, -0.32, -0.34, 0.64, 0.34, 0.02);
    pen.box(h.any(0), -0.32, -0.34, 0.64, 0.08, 0.02);
    pen.at(0, -0.15, 1.1, (p) => CARDS[0](p, h));
    pen.arc(h.gold, 0.03, 0, -0.64, 0.4, -2.6, -0.54);
    realPretzel(pen, 0, -0.62, 0.62, h.dough, h.white);
    for (const k of [-1, 1]) for (const a of [0.2, 0.5]) pen.line(h.gold, 0.024, polar(0.44, -a, 0, -0.64).map((v, i) => (i ? v : v * k)) as unknown as Dot, polar(0.54, -a, 0, -0.64).map((v, i) => (i ? v : v * k)) as unknown as Dot);
  },
  (pen, h) => { // The coach has untied worse
    pen.at(0, 0, 1, (p) => h.person(p, 1, { hands: [[-0.28, -0.88], [-0.22, -0.7]], arms: [-1, 1], face: -0.6, neck: [0.04, -0.77], feet: [[-0.1, 0], [0.12, 0]], legs: [-1, -1] }, { child: false, cut: 'trousers', beard: 1, style: 6, low: h.any(0), top: h.any(0), trim: h.white, cloth: 4 }, { mood: 'sour', torso: (q) => {
      q.curve(h.gold, 0.016, [[-0.04, 0], [0, 0.17], [0.04, 0]]);
      q.ball(h.gold, 0, 0.19, 0.026);
    } }));
  },
  (pen, h) => { // Applause
    for (const [x, k] of [[-0.18, 1], [0.18, 2]] as const) pen.at(x, 0, 0.78, (p) => h.person(p, k, { hands: k > 1 ? [[-0.2, -1.0], [0.2, -1.0]] : [[-0.04, -0.66], [0.04, -0.66]], arms: k > 1 ? [-1, 1] : [1, -1] }, { child: true, beard: 0 }, { mood: 'laugh' }));
  },
];

// scheme-mode: semantic — bodies in the colours of the palette before a quiet hall
export const pretzelGymnasts: PatternGenerator = {
  name: 'pretzel-gymnasts',
  displayName: 'Pretzel Gymnasts',
  description:
    'The gymnasts are so supple that they have become pretzels: a coach unties one, two are linked and share a medal, one scratches his ear with a foot and wins, a real pretzel gets the full score, and the salt is chalk for the hands.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const gymnastSize = getParam(options, paramDefs, 'gymnastSize');
    const bends = getParam(options, paramDefs, 'bends');
    const contest = getParam(options, paramDefs, 'contest');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, firstKnot, firstScene, hallRoll] = rolls(forkRand(rand), 5);
    const order = mixed(CURVES.map((_, i) => i), forkRand(rand));
    const scenes = mixed(SCENES, forkRand(rand));
    const bodyAt = forkPlaces(rand);
    const peopleAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.268, 84, 0.012);

    const one = look.brights[0];
    const things = look.single ? [toned(look, one, 0.3), toned(look, one, 0.84), toned(look, one, 0.56)] : look.brights;
    const mono = (hue: number, level: number) => (look.single ? toned(look, one, level) : near(look, hue, level));
    const white = lerpColor(pale, '#ffffff', 0.35);
    const gold = mono(46, 0.76);
    const dough = look.single ? toned(look, one, 0.5) : lerpColor(near(look, 28, 0.5), near(look, 40, 0.5), 0.3);
    const halls = [0, 1, 2].map((i) => {
      const wall = lerpColor(mono([200, 46, 350][wrap(i + Math.floor(hallRoll * 3), 3)], night ? 0.26 : 0.86), bg, 0.36);
      return { wall, line: lerpColor(wall, night ? pale : ink, 0.1), floor: lerpColor(mono([34, 20, 40][i], night ? 0.36 : 0.7), bg, 0.2) };
    });
    // The simple ones first when nobody wants to bend far
    const wild = [...order].sort((a, b) => Number(CURVES[a].wild > bends) - Number(CURVES[b].wild > bends));
    const use = wild.slice(0, Math.max(5, CURVES.filter((curve) => curve.wild <= bends).length));
    const knots = new Map(use.map((i) => [i, knotOf(CURVES[i])]));

    const [stepX, stepY] = [1.5, 1.62];
    const [baseX, baseY] = [slideX * stepX, slideY * stepY];
    const [left, wide] = [-halfX - 0.1, halfX * 2 + 0.2];
    for (const r of repeats(baseY, stepY, halfY, stepY)) {
      const y = baseY + r * stepY;
      if (y < -halfY - 0.6 || y - stepY > halfY) continue;
      const { wall, line, floor } = halls[wrap(r, 3)];
      const colX = (c: number) => baseX + (c + wrap(r, 2) / 2) * stepX;
      const cols = repeats(baseX + (wrap(r, 2) * stepX) / 2, stepX, halfX, stepX);
      pen.flat(wall, left, y - stepY + 0.18, wide, stepY);
      // Wall bars and a row of pennants
      for (const c of cols) {
        const x = colX(c) + stepX / 2;
        for (const k of [-0.27, 0.27]) pen.flat(line, x + k - 0.02, y - 1.22, 0.04, 1.1);
        for (let i = 0; i < 6; i++) pen.flat(line, x - 0.27, y - 1.16 + i * 0.17, 0.54, 0.035);
      }
      for (const c of repeats(baseX, 0.25, halfX)) pen.facet(lerpColor(things[wrap(c, things.length)], wall, 0.35), [baseX + c * 0.25, y - stepY + 0.18], [baseX + (c + 0.92) * 0.25, y - stepY + 0.18], [baseX + (c + 0.46) * 0.25, y - stepY + 0.34]);
      pen.box(floor, left, y - 0.16, wide, 0.36);
      pen.line(light(look, floor, 0.4), 0.02, [left, y + 0.13], [left + wide, y + 0.13]);

      for (const c of cols) {
        const own = rolls(bodyAt(c, r), 8);
        const x = colX(c);
        if (Math.abs(x) > halfX + 0.9) continue;
        const index = use[wrap(c + r * 4 + Math.floor(firstKnot * 40), use.length)];
        const start = Math.floor(own[0] * things.length);
        const suitOf = (k: number): Suit => {
          const base = distinct(wall, [things[wrap(start + k, things.length)], things[wrap(start + k + 1, things.length)], ink, pale], 80);
          const a = distinct(base, [k || own[1] < 0.5 ? white : gold, things[wrap(start + k + 2, things.length)], ink, white], 90);
          const wear = wearOf(look, bodyAt(c, r, k + 1), wall);
          return {
            skin: wear.skin,
            base,
            a,
            b: distinct(base, [things[wrap(start + k + 3, things.length)], gold, white, ink], 80),
            kind: wrap(c + r * 4 + k * 4 + Math.floor(own[2] * 2), 9),
            wear: { ...wear, beard: wear.style === 2 || wear.style === 3 || wear.style === 1 ? 0 : wear.beard },
            mood: (['smile', 'closed', 'laugh', 'smile', 'calm'] as const)[Math.floor(own[3 + k] * 5)],
          };
        };
        // Mats, or a beam
        const mat = distinct(floor, [things[wrap(start + 2, things.length)], white, ink], 60);
        if (wrap(r, 2)) {
          for (const k of [-0.42, 0.42]) pen.poly(deep(look, dough, 0.4), [[x + k - 0.03, y - 0.06], [x + k + 0.03, y - 0.06], [x + k + 0.09, y + 0.09], [x + k - 0.09, y + 0.09]]);
          pen.box(dough, x - 0.68, y - 0.12, 1.36, 0.09, 0.02);
        } else {
          pen.box(mat, x - 0.6, y - 0.07, 1.2, 0.13, 0.04);
          for (let i = 0; i < 5; i++) pen.flat(light(look, mat, 0.5), x - 0.5 + i * 0.22, y - 0.07, 0.07, 0.13);
        }
        const size = 1.02 * gymnastSize;
        pen.at(x, y - 0.13 - 0.05 * size, size, (p) => {
          const suits = [suitOf(0), suitOf(1)];
          if (index === 2) suits[0].mood = 'laugh';
          body(p, knots.get(index) as Knot, suits);
          if (index === 2) { // It itches, and it wins
            const { x: hx, y: hy } = (knots.get(index) as Knot).loops[0].spots[(knots.get(index) as Knot).loops[0].feet];
            for (const k of [0, 1, 2]) p.arc(ink, 0.012, hx, hy, 0.2 + k * 0.045, -2.5, -1.9);
          }
          if (index === 2 || index === PAIR) { // Medals
            const heads = (knots.get(index) as Knot).loops.map(({ spots, head }) => spots[head]);
            const [mx, my] = index === PAIR ? [0, -0.72] : [heads[0].x, heads[0].y + 0.34];
            for (const spot of heads) for (const k of heads.length > 1 ? [0] : [-1, 1]) p.line(near(look, 4, 0.52), 0.032, [spot.x + k * 0.07 + (heads.length > 1 ? -Math.sign(spot.x) * 0.08 : 0), spot.y - 0.04], [mx, my]);
            p.ball(gold, mx, my + 0.05, 0.085);
            p.at(mx, my + 0.05, 1, (q) => q.form(white, (z) => {
              for (let i = 0; i < 10; i++) z.lineTo(...polar(i % 2 ? 0.022 : 0.05, (i / 10) * TAU - Math.PI / 2));
              z.closePath();
            }, 0));
          }
        });
      }
      // ── Jury, coach, chalk and friends
      for (const c of cols) {
        const own = rolls(peopleAt(c, r), 2);
        const x = colX(c) + stepX / 2;
        if (own[0] > contest || Math.abs(x) > halfX + 0.7) continue;
        const start = Math.floor(own[1] * 20);
        const scene = scenes[wrap(c + r * 3 + Math.floor(firstScene * 20), scenes.length)];
        pen.disc(withAlpha(ink, 0.16), x, y + 0.15, 0.3, 0.035);
        pen.at(x, y + 0.15, 0.64, (p) => scene(p, {
          look,
          white,
          gold,
          dough,
          any: (k) => distinct(wall, [things[wrap(start + k, things.length)], things[wrap(start + k + 1, things.length)], ink, white], 70),
          person: (q, k, pose, change = {}, extra = {}) => {
            const wear = wearOf(look, peopleAt(c, r, k), wall);
            drawPerson(q, { ...wear, ...(change.child ? { hair: distinct(wear.skin, [look.hairs[wrap(c + k, 5)], look.hairs[0], look.hairs[4]], 55) } : {}), ...change }, posed(pose), extra);
          },
        }));
      }
    }
    ctx.restore();
  },
};
