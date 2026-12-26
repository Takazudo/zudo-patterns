import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'crateSize', label: 'Crate Size', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cats', label: 'Cats', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'market', label: 'Market', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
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

/** Counts through the repeats of a pattern that can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.floor((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.ceil((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

// ── Fruit ─────────

interface Goods {
  look: Look;
  leaf: string;
  /** Orange, apple, lemon, pear, plum, strawberry */
  fruits: readonly string[];
}

/** One fruit, about one unit wide. Six kinds. */
function fruit(pen: Pen, { look, leaf, fruits }: Goods, kind: number) {
  const color = fruits[kind];
  const twig = deep(look, leaf, 0.5);
  if (kind === 0) {
    pen.ball(color, 0, 0, 0.46);
    pen.disc(light(look, color, 0.5), -0.16, -0.18, 0.1, 0.07, -0.6);
    pen.disc(leaf, 0, -0.34, 0.07);
  } else if (kind === 1) {
    pen.blob(color, [[0, -0.34], [0.3, -0.42], [0.48, -0.1], [0.3, 0.38], [0, 0.34], [-0.3, 0.38], [-0.48, -0.1], [-0.3, -0.42]]);
    pen.limb(twig, [[0, -0.32], [0.05, -0.52]], [0.03, 0.03], 0);
    pen.ball(leaf, 0.2, -0.5, 0.15, 0.07, -0.4);
    pen.disc(light(look, color, 0.5), -0.24, -0.16, 0.07, 0.1, 0.4);
  } else if (kind === 2) {
    pen.blob(color, [[-0.56, 0], [-0.4, -0.12], [0, -0.34], [0.4, -0.14], [0.54, 0], [0.4, 0.16], [0, 0.34], [-0.4, 0.14]]);
    pen.disc(light(look, color, 0.6), -0.12, -0.14, 0.14, 0.05, -0.3);
  } else if (kind === 3) {
    pen.blob(color, [[0, -0.5], [0.14, -0.36], [0.2, -0.1], [0.38, 0.16], [0.26, 0.44], [-0.26, 0.44], [-0.38, 0.16], [-0.2, -0.1], [-0.14, -0.36]]);
    pen.limb(twig, [[0, -0.46], [0.06, -0.64]], [0.03, 0.03], 0);
    pen.ball(leaf, 0.2, -0.56, 0.14, 0.07, 0.3);
  } else if (kind === 4) {
    for (const [x, y] of [[-0.22, 0.1], [0.22, 0.1], [0, -0.16], [0, 0.32]]) pen.ball(color, x, y, 0.24);
    pen.limb(twig, [[0, -0.3], [0.04, -0.52]], [0.03, 0.03], 0);
    pen.ball(leaf, 0.2, -0.44, 0.17, 0.09, 0.3);
  } else {
    pen.blob(color, [[0, -0.36], [0.34, -0.36], [0.42, -0.08], [0.2, 0.32], [0, 0.48], [-0.2, 0.32], [-0.42, -0.08], [-0.34, -0.36]]);
    for (const [x, y] of [[-0.2, -0.1], [0.04, -0.14], [0.24, -0.08], [-0.1, 0.1], [0.14, 0.12], [0, 0.28]]) pen.disc(look.pale, x, y, 0.03, 0.045);
    pen.poly(leaf, [[-0.34, -0.42], [-0.12, -0.36], [0, -0.54], [0.12, -0.36], [0.34, -0.42], [0.16, -0.22], [-0.16, -0.22]]);
  }
}

// ── Cats ─────────

interface Breed extends Coat {
  /** Colour of a patch over one ear, and of a second one */
  patch?: string;
  patch2?: string;
  /** Another colour for paws and tail */
  socks: string;
}

interface CatLook {
  face?: number;
  mood?: Mood;
  turn?: number;
  hat?: (pen: Pen) => void;
}

const HEAD = 0.215;

function catHead(pen: Pen, breed: Breed, x: number, y: number, { face = 0, mood = 'smile', turn = 0, hat }: CatLook = {}, size = HEAD) {
  pen.at(x, y, size, (h) => {
    drawBeast(h, 'cat', breed, face, mood);
    for (const [tone, k] of [[breed.patch, -1], [breed.patch2, 1]] as const) if (tone) {
      h.facet(tone, [k * 0.96, -0.3], [k * 0.96, -1.28], [k * 0.24, -0.82], [k * 0.12, -0.62], [k * 0.5, -0.36]);
      h.facet(breed.pink, [k * 0.84, -0.62], [k * 0.86, -1.06], [k * 0.52, -0.82]);
    }
    hat?.(h);
  }, turn, false, pen.rim / size);
}

const paw = (pen: Pen, { socks }: Breed, x: number, y: number, r = 0.062) => {
  pen.ball(socks, x, y, r, r * 0.8);
  for (const d of [-0.3, 0.3]) pen.line(deep(pen.look, socks, 0.4), 0.01, [x + d * r, y + r * 0.1], [x + d * r, y + r * 0.6]);
};

const tail = (pen: Pen, breed: Breed, points: readonly Dot[]) => {
  pen.limb(breed.fur, points, points.map((_, i) => 0.055 - i * 0.004));
  const end = points[points.length - 1];
  pen.ball(breed.socks, end[0], end[1], 0.046, 0.046, 0, 0);
};

interface Stall extends Goods {
  gold: string;
  straw: string;
  white: string;
  any: (k: number) => string;
  breed: (k: number) => Breed;
}

/** What is in a crate. Zero is the middle of the edge of the front board. */
interface Tenant {
  /** Behind the front board */
  inside: (pen: Pen, s: Stall) => void;
  /** Hangs over the front board */
  over?: (pen: Pen, s: Stall) => void;
}

const body = (pen: Pen, { fur, soft }: Breed, wide = 0.25, high = 0.3) => {
  pen.blob(fur, [[0, -high], [wide * 0.8, -high * 0.7], [wide, 0.1], [-wide, 0.1], [-wide * 0.8, -high * 0.7]]);
  pen.disc(soft, 0, -high * 0.24, wide * 0.42, high * 0.5);
};

const TENANTS: readonly Tenant[] = [
  { inside: (pen, s) => { // Looks out
    body(pen, s.breed(0));
    catHead(pen, s.breed(0), 0, -0.24, { face: -0.2 });
  }, over: (pen, s) => {
    for (const x of [-0.14, 0.14]) paw(pen, s.breed(0), x, 0.0);
  } },
  { inside: (pen, s) => { // Sleeps in a ring
    const b = s.breed(0);
    pen.blob(b.fur, [[-0.36, 0.05], [-0.34, -0.16], [0, -0.28], [0.34, -0.17], [0.37, 0.05]]);
    for (const x of [0.04, 0.14, 0.24]) pen.curve(b.mark, 0.028, [[x, -0.25], [x + 0.04, -0.12]]);
    tail(pen, b, [[0.34, 0.0], [0.2, -0.07], [-0.02, -0.04]]);
    catHead(pen, b, -0.19, -0.1, { mood: 'closed', turn: -0.14 }, 0.19);
  } },
  { inside: (pen, s) => { // Two with a contract
    for (const [x, k] of [[-0.21, 0], [0.21, 1]] as const) {
      pen.at(x, 0, 1, (p) => body(p, s.breed(k), 0.17, 0.26));
      catHead(pen, s.breed(k), x, -0.22, { face: -x * 2, mood: k ? 'closed' : 'smile', turn: x * 0.3 }, 0.185);
    }
  }, over: (pen, s) => {
    pen.poly(s.white, [[-0.14, -0.06], [0.14, -0.06], [0.15, 0.2], [-0.13, 0.2]]);
    for (const [x, tone] of [[-0.06, s.any(0)], [0.075, s.any(1)]] as const) { // Both have signed
      pen.disc(tone, x, 0.13, 0.026, 0.02);
      for (const d of [-0.026, 0, 0.026]) pen.disc(tone, x + d, 0.098 - (d ? 0 : 0.008), 0.0105);
    }
    for (const y of [0, 0.035]) pen.line(deep(s.look, s.white, 0.36), 0.01, [-0.09, y], [0.09, y]);
    paw(pen, s.breed(0), -0.18, 0.02, 0.05);
    paw(pen, s.breed(1), 0.18, 0.02, 0.05);
  } },
  { inside: (pen, s) => { // Fits perfectly, thank you
    const b = s.breed(0);
    pen.blob(b.fur, [[-0.46, 0.08], [-0.5, -0.18], [-0.24, -0.36], [0.24, -0.36], [0.5, -0.18], [0.46, 0.08]]);
  }, over: (pen, s) => {
    const b = s.breed(0);
    pen.blob(b.fur, [[-0.56, 0.06], [-0.55, -0.16], [-0.3, -0.2], [0.3, -0.2], [0.55, -0.16], [0.56, 0.06], [0.42, 0.16], [0.14, 0.09], [-0.16, 0.14], [-0.42, 0.13]]);
    for (const k of [-1, 1]) for (const y of [-0.1, -0.02, 0.06]) pen.line(b.mark, 0.026, [k * 0.52, y], [k * 0.38, y - 0.02]);
    pen.disc(b.soft, 0, 0.0, 0.2, 0.08);
    catHead(pen, b, 0, -0.27, { mood: 'calm' }, 0.23);
    for (const x of [-0.13, 0.13]) paw(pen, b, x, 0.07);
  } },
  { inside: (pen, s) => { // Turns its back on the whole matter
    const b = s.breed(0);
    pen.at(0, 0, 1, (p) => p.blob(b.fur, [[0, -0.36], [0.17, -0.26], [0.24, 0.1], [-0.24, 0.1], [-0.17, -0.26]]));
    for (const y of [-0.2, -0.1]) pen.curve(b.mark, 0.028, [[-0.09, y], [0, y - 0.03], [0.09, y]]);
    for (const k of [-1, 1]) pen.poly(b.fur, [[k * 0.2, -0.32], [k * 0.21, -0.57], [k * 0.04, -0.46]]);
    pen.ball(b.fur, 0, -0.34, 0.21, 0.17);
    for (const x of [-0.05, 0, 0.05]) pen.line(b.mark, 0.024, [x, -0.49], [x * 0.9, -0.4]);
  }, over: (pen, s) => tail(pen, s.breed(0), [[0.06, -0.04], [0.16, 0.1], [0.1, 0.24], [0.2, 0.31]]) },
  { inside: (pen, s) => { // Only the paws are at home
    const b = s.breed(0);
    pen.blob(b.fur, [[-0.34, 0.08], [-0.26, -0.14], [0, -0.2], [0.26, -0.14], [0.34, 0.08]]);
    for (const [x, y, t] of [[-0.16, -0.34, -0.2], [0.02, -0.4, 0.05], [0.2, -0.32, 0.24]] as const) {
      pen.limb(b.fur, [[x * 0.8, -0.08], [x + t * 0.1, y]], [0.055, 0.05]);
      pen.ball(b.socks, x + t * 0.1, y - 0.02, 0.058, 0.064);
      for (const [dx, dy] of [[-0.026, -0.03], [0, -0.042], [0.026, -0.03]]) pen.disc(b.pink, x + t * 0.1 + dx, y - 0.02 + dy, 0.011);
      pen.disc(b.pink, x + t * 0.1, y - 0.01, 0.024, 0.018);
    }
  }, over: (pen, s) => catHead(pen, s.breed(0), -0.27, 0.0, { mood: 'laugh', turn: 2.75 }, 0.18) },
  { inside: (pen, s) => { // Rules, on a cushion
    pen.blob(s.any(1), [[-0.4, 0.08], [-0.42, -0.08], [0, -0.05], [0.42, -0.08], [0.4, 0.08]]);
    pen.at(0, -0.02, 1, (p) => body(p, s.breed(0), 0.23, 0.32));
    catHead(pen, s.breed(0), 0, -0.29, { face: 0.1, mood: 'closed', hat: (h) => {
      h.poly(s.gold, [[-0.56, -0.72], [-0.68, -1.44], [-0.28, -1.08], [0, -1.6], [0.28, -1.08], [0.68, -1.44], [0.56, -0.72]]);
      for (const x of [-0.3, 0, 0.3]) h.ball(s.any(2), x, -0.9, 0.09, 0.09, 0, 0.03);
    } });
  }, over: (pen, s) => {
    for (const x of [-0.12, 0.12]) paw(pen, s.breed(0), x, -0.02);
    for (const x of [-0.42, 0.42]) pen.ball(s.gold, x, 0.03, 0.036);
  } },
  { inside: (pen, s) => { // Delivered by mistake
    body(pen, s.breed(0), 0.23, 0.28);
    catHead(pen, s.breed(0), 0.02, -0.25, { mood: 'open', face: 0.2 });
  }, over: (pen, s) => {
    const string = s.gold;
    pen.line(string, 0.03, [-0.47, 0.17], [0.47, 0.17]);
    for (const k of [-1, 1]) pen.curve(string, 0.026, [[0.28, 0.17], [0.28 + k * 0.1, 0.08], [0.28 + k * 0.12, 0.17], [0.28, 0.17]]);
    pen.box(s.white, -0.38, 0.03, 0.2, 0.22, 0.01);
    pen.at(-0.28, 0.13, 0.15, (p) => fruit(p, s, 4));
    for (const x of [-0.04, 0.12]) paw(pen, s.breed(0), x, 0.0);
  } },
  { inside: (pen, s) => { // The hen in the corner pays nothing
    for (const [x, y] of [[-0.2, -0.02], [0.0, -0.04], [0.2, -0.02]]) pen.ball(s.white, x, y, 0.075, 0.095);
    pen.at(-0.02, 0.06, 0.62, (p) => plumpBird(p, lerpColor(s.fruits[0], s.look.ink, 0.24), lerpColor(s.fruits[0], s.look.ink, 0.45), s.gold, { comb: s.fruits[1], mood: 'closed', tail: 0.14 }), 0, false, 0.02);
  }, over: (pen, s) => {
    for (let i = 0; i < 9; i++) pen.line(i % 2 ? s.straw : deep(s.look, s.straw, 0.2), 0.02, [-0.3 + i * 0.07, 0.03], [-0.34 + i * 0.085, i % 3 ? 0.09 : 0.12]);
  } },
  { inside: (pen, s) => { // A kitten and its mother
    body(pen, s.breed(0), 0.27, 0.32);
    catHead(pen, s.breed(0), -0.1, -0.27, { face: 0.4, mood: 'closed', turn: 0.12 }, 0.2);
    catHead(pen, { ...s.breed(0), patch: s.breed(1).fur }, 0.2, -0.1, { face: -0.2, mood: 'laugh', turn: -0.1 }, 0.145);
  }, over: (pen, s) => {
    for (const x of [0.12, 0.27]) paw(pen, s.breed(0), x, 0.02, 0.042);
  } },
  { inside: (pen, s) => { // Hunts what hangs from the crate above
    const b = s.breed(0);
    body(pen, b, 0.22, 0.26);
    pen.limb(b.fur, [[0.12, -0.12], [0.26, -0.24], [0.27, -0.42]], [0.055, 0.05, 0.045]);
    pen.ball(b.socks, 0.27, -0.44, 0.055);
    pen.line(s.white, 0.016, [0.33, -0.62], [0.35, -0.5]);
    pen.ball(s.any(1), 0.35, -0.47, 0.045);
    catHead(pen, b, -0.06, -0.24, { face: 0.5, mood: 'open', turn: 0.2 }, 0.2);
  }, over: (pen, s) => paw(pen, s.breed(0), -0.16, 0.0) },
  { inside: (pen, s) => { // Reads the paper that was under the oranges
    body(pen, s.breed(0), 0.24, 0.28);
    catHead(pen, s.breed(0), 0, -0.26, { hat: (h) => {
      for (const k of [-1, 1]) h.arc(s.gold, 0.1, k * 0.4, -0.04, 0.29, 0, TAU);
      h.line(s.gold, 0.1, [-0.12, -0.06], [0.12, -0.06]);
    } });
  }, over: (pen, s) => {
    pen.poly(s.white, [[-0.32, -0.12], [0, -0.08], [0.32, -0.12], [0.32, 0.15], [0, 0.19], [-0.32, 0.15]]);
    pen.line(deep(s.look, s.white, 0.4), 0.012, [0, -0.08], [0, 0.18]);
    pen.flat(s.any(0), -0.27, -0.06, 0.1, 0.09);
    for (const [x, y] of [[-0.13, -0.05], [-0.13, 0], [-0.27, 0.07], [-0.27, 0.11], [0.05, -0.04], [0.05, 0.01], [0.05, 0.06], [0.05, 0.11]]) pen.line(deep(s.look, s.white, 0.36), 0.014, [x, y], [x + (x < -0.2 ? 0.22 : x < 0 ? 0.09 : 0.21), y]);
    for (const x of [-0.31, 0.31]) paw(pen, s.breed(0), x, 0.03, 0.05);
  } },
];

const fruits = (kind: number): Tenant => ({ inside: (pen, s) => {
  for (const [x, y] of [[-0.3, -0.12], [-0.1, -0.15], [0.12, -0.14], [0.31, -0.11], [-0.2, 0.0], [0.02, 0.0], [0.23, 0.01], [-0.36, 0.02], [0.4, 0.03]]) pen.at(x, y, 0.24, (p) => fruit(p, s, kind), x * 1.4, false, 0.05);
} });

// scheme-mode: semantic — painted wood in many tones, cats in the colours of cats, fruit by hue
export const stackedCrateCats: PatternGenerator = {
  name: 'stacked-crate-cats',
  displayName: 'Stacked Crate Cats',
  description:
    'Behind the market every crate has a cat: one was delivered by mistake, one does not fit and denies it, two share and have signed a contract, one rules with a crown, a hen has the corner without rent, and a man only wanted his oranges.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const crateSize = getParam(options, paramDefs, 'crateSize');
    const crowd = getParam(options, paramDefs, 'cats');
    const market = getParam(options, paramDefs, 'market');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, firstTenant, firstTone, peopleRoll] = rolls(forkRand(rand), 5);
    const tenants = mixed(TENANTS, forkRand(rand));
    const crateAt = forkPlaces(rand);
    const peopleAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity') / crateSize ** 0.8, 0.27, 66, 0.013);

    const colors = look.brights;
    const one = colors[0];
    const white = lerpColor(pale, '#ffffff', 0.35);
    const by = (hue: number, level: number, alone: number) => (look.single ? toned(look, one, alone) : near(look, hue, level));
    const plank = by(32, night ? 0.5 : 0.62, 0.56);
    const goods: Goods = { look, leaf: by(120, 0.44, 0.3), fruits: [look.single ? toned(look, one, 0.7) : lerpColor(near(look, 44, 0.66), near(look, 10, 0.54), 0.4), by(4, 0.48, 0.42), by(52, 0.8, 0.9), by(80, 0.66, 0.78), by(290, 0.36, 0.24), by(352, 0.52, 0.5)] };
    const woods = Array.from({ length: 10 }, (_, i) => {
      if (look.single) return toned(look, one, 0.3 + ((i * 3) % 10) * 0.055);
      return i % 5 === 0 ? plank : i % 5 === 3 ? lerpColor(plank, i > 5 ? pale : ink, 0.24) : lerpColor(toned(look, colors[wrap(i, colors.length)], night ? 0.5 : 0.6), plank, 0.34);
    });
    const deepest = lerpColor(look.single ? toned(look, one, 0.12) : lerpColor(plank, ink, 0.6), ink, 0.45);
    const straw = by(48, 0.74, 0.82);
    const furOf = (level: number) => lerpColor(ink, pale, level);
    const ginger = by(28, 0.58, 0.62);
    const brown = by(24, 0.36, 0.34);
    const breeds: Breed[] = ([
      [ginger, deep(look, ginger, 0.3), light(look, ginger, 0.65), light(look, ginger, 0.65)],
      [furOf(0.52), furOf(0.3), furOf(0.86), furOf(0.86)],
      [furOf(0.1), furOf(0.2), furOf(0.32), furOf(0.1)],
      [white, furOf(0.84), white, white],
      [furOf(0.12), furOf(0.12), white, white],
      [white, white, white, white, ginger, furOf(0.16)],
      [lerpColor(white, brown, 0.16), lerpColor(white, brown, 0.16), lerpColor(brown, ink, 0.2), lerpColor(brown, ink, 0.2), lerpColor(brown, ink, 0.2), lerpColor(brown, ink, 0.2)],
      [lerpColor(white, ginger, 0.4), lerpColor(white, ginger, 0.7), white, white],
      [brown, deep(look, brown, 0.45), light(look, brown, 0.5), brown],
      [furOf(0.4), furOf(0.4), furOf(0.62), furOf(0.4)],
      [white, white, white, white, furOf(0.42)],
    ] as const).map(([fur, mark, soft, socks, patch, patch2]) => ({ ...coatOf(look, fur, mark), soft, socks, patch, patch2 }));
    const things = look.single ? [toned(look, one, 0.24), toned(look, one, 0.84), toned(look, one, 0.5)] : colors;

    pen.flat(deepest, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [stepX, stepY] = [1.04, 0.96];
    const [baseX, baseY] = [slideX * stepX, slideY * stepY];
    const rows = repeats(baseY, stepY, halfY);
    const columns = repeats(baseX, stepX, halfX);
    const place = (c: number, r: number) => {
      const own = rolls(crateAt(c, r), 9);
      return { own, x: baseX + c * stepX + (own[0] - 0.5) * 0.07, y: baseY + r * stepY };
    };
    const stallOf = (c: number, r: number, own: readonly number[]): Stall => ({
      ...goods,
      gold: by(46, 0.74, 0.8),
      straw,
      white,
      any: (k) => things[wrap(Math.floor(own[1] * things.length) + k, things.length)],
      breed: (k) => breeds[wrap(c * 3 + r * 4 + k * 5 + Math.floor(own[2] * 2), breeds.length)],
    });
    const tenantOf = (c: number, r: number, own: readonly number[]) => (own[3] < crowd ? tenants[wrap(c + r * 5 + Math.floor(firstTenant * 60), tenants.length)] : fruits(Math.floor(own[4] * 6)));

    // From the bottom up, so that heads and ears lie over the crate above
    for (const r of [...rows].reverse()) for (const c of columns) {
      const { own, x, y } = place(c, r);
      if (Math.abs(x) > halfX + 0.65 || y < -halfY - 0.1 || y > halfY + 1.1) continue;
      const wood = woods[wrap(c * 3 + r * 7 + Math.floor(firstTone * 10), woods.length)];
      const stall = stallOf(c, r, own);
      const tenant = tenantOf(c, r, own);
      const kind = Math.floor(own[5] * 6);
      const [dark, lit] = [deep(look, wood, 0.34), light(look, wood, 0.28)];
      pen.at(x, y, 1, (p) => {
        p.box(deepest, -0.48, -0.9, 0.96, 0.88, 0.01);
        for (const sy of [-0.76, -0.58]) p.flat(lerpColor(wood, deepest, 0.62), -0.44, sy, 0.88, 0.13);
        p.at(0, -0.36, 1, (q) => {
          for (let i = 0; i < 12 * (0.4 + market); i++) q.line(i % 2 ? straw : deep(look, straw, 0.25), 0.018, [-0.42 + i * 0.05 * (1.9 - market), 0.04], [-0.46 + i * 0.056 * (1.9 - market), -0.05 - (i % 3) * 0.02]);
          tenant.inside(q, stall);
        });
      }, (own[6] - 0.5) * 0.02);
      pen.at(x, y, 1, (p) => {
        for (const [sy, high] of [[-0.36, 0.165], [-0.175, 0.165]]) {
          p.box(wood, -0.49, sy, 0.98, high, 0.012);
          p.flat(lit, -0.47, sy + 0.012, 0.94, 0.018);
          p.curve(dark, 0.01, [[-0.4, sy + 0.1], [-0.1, sy + 0.085], [0.2, sy + 0.115], [0.42, sy + 0.1]]);
        }
        for (const k of [-1, 1]) {
          p.box(lit, k * 0.45 - 0.045, -0.92, 0.09, 0.92, 0.012);
          for (const ny of [-0.29, -0.1]) p.disc(dark, k * 0.45, ny, 0.014);
        }
        // Painted picture of what was in it
        if (own[7] < 0.3 + market * 0.7) {
          const paint = distinct(wood, [stall.any(3), white, stall.any(4), pale], 80);
          p.box(paint, -0.17, -0.33, 0.34, 0.3, [0.03, 0.03, 0.12, 0.12]);
          const shown = distinct(paint, [goods.fruits[kind]], 0) === goods.fruits[kind] ? kind : 0;
          p.disc(light(look, paint, 0.55), 0, -0.18, 0.125, 0.12);
          p.at(0, -0.175, 0.2, (q) => fruit(q, goods, shown), 0, false, 0.05);
        }
        tenant.over && p.at(0, -0.36, 1, (q) => tenant.over?.(q, stall));
      }, (own[6] - 0.5) * 0.02);
    }

    // ── Three who have business here
    const wall = plank;
    for (const r of repeats(baseY, stepY * 4, halfY, stepY * 4)) for (const c of repeats(baseX, stepX * 5, halfX, stepX * 2)) {
      const own = rolls(peopleAt(c, r, 1), 4);
      const x = baseX + (c + wrap(r, 2) * 0.5) * stepX * 5 + (0.5 + Math.floor(peopleRoll * 3)) * stepX;
      const y = baseY + r * stepY * 4 + 0.02;
      const kind = wrap(c + r * 2, 3);
      const goodsFor = stallOf(c * 5, r * 4, own.concat(own, own));
      pen.at(x, y, 1.5, (p) => {
        const wear = { ...wearOf(look, peopleAt(c, r, 2), wall, things), child: kind === 2 };
        if (kind === 0) { // He only wanted his oranges
          drawPerson(p, { ...wear, cut: 'trousers', beard: 1 }, posed({ hands: [[-0.17, -0.5], [0.17, -0.5]], face: 0.1 }), { mood: 'sour', lap: (q) => {
            q.box(plank, -0.24, -0.62, 0.48, 0.2, 0.01);
            for (const fx of [-0.17, -0.06, 0.06, 0.17]) q.at(fx, -0.64, 0.12, (o) => fruit(o, goods, 0), 0, false, 0.07);
            q.line(deep(look, plank, 0.4), 0.012, [-0.23, -0.52], [0.23, -0.52]);
          }, hat: (h) => {
            const cap = distinct(wear.hair, [goodsFor.any(1), goodsFor.any(2), white], 70);
            h.form(cap, (g) => {
              g.moveTo(-1.02, -0.38);
              g.bezierCurveTo(-0.96, -1.44, 0.96, -1.44, 1.02, -0.38);
              g.closePath();
            });
            h.box(cap, -0.3, -0.56, 1.7, 0.2, 0.1);
          } });
          p.at(0, -1.13, 0.3, (k) => { // And one is on top of him already
            const b = goodsFor.breed(0);
            k.limb(b.fur, [[0.3, -0.1], [0.62, 0.0], [0.7, 0.3]], [0.09, 0.08, 0.06]);
            k.blob(b.fur, [[-0.42, 0], [-0.4, -0.3], [0, -0.44], [0.4, -0.3], [0.42, 0], [0, 0.08]]);
            catHead(k, b, -0.28, -0.4, { mood: 'closed' }, 0.36);
          });
        } else if (kind === 1) { // The market woman has given up counting
          drawPerson(p, { ...wear, cut: 'dress', beard: 0, style: 1 }, posed({ hands: [[-0.17, -0.48], [0.22, -0.92]], arms: [1, 1], face: -0.1 }), { mood: 'laugh', torso: (t) => {
            t.box(white, -0.07, 0.1, 0.14, 0.42, 0.03);
            t.line(deep(look, white, 0.35), 0.012, [-0.045, 0.32], [0.045, 0.32]);
          }, held: [null, (h) => h.at(0.01, -0.09, 0.15, (o) => fruit(o, goods, 1), 0, false, 0.07)] });
        } else { // Has brought a fish, all are friends now
          drawPerson(p, { ...wear, beard: 0 }, posed({ hands: [[-0.16, -0.48], [0.24, -0.86]], arms: [1, 1], face: 0.4 }), { mood: 'smile', held: [null, (h) => {
            const skin = lerpColor(ink, pale, 0.68);
            h.poly(skin, [[0, 0.02], [-0.045, 0.09], [0.045, 0.09]]);
            h.ball(skin, 0, -0.1, 0.045, 0.12);
            h.disc(ink, 0.012, -0.17, 0.012);
          }] });
        }
      });
    }
    ctx.restore();
  },
};
