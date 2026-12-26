import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'fishTypes', label: 'Fish Types', min: 2, max: 10, step: 1, defaultValue: 10 },
  { type: 'slider', key: 'visitors', label: 'Visitors', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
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

/** Leaves on a stem */
function sprig(pen: Pen, x: number, y: number, long: number, turn: number, color: string, count = 7) {
  pen.at(x, y, long, (p) => {
    p.curve(deep(p.look, color, 0.3), 0.05, [[0, 0], [0.05, -0.5], [0, -1]]);
    for (let i = 0; i < count; i++) {
      const t = 0.18 + (i / count) * 0.8;
      const k = i % 2 ? 1 : -1;
      p.ball(color, 0.04 + k * 0.17 * (1.2 - t * 0.6), -t - 0.06, 0.17 * (1.2 - t * 0.6), 0.075, -k * 0.6, p.rim);
    }
  }, turn, false, 0.03);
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

/** Lays things of different widths side by side, over and over, and returns those that can show */
function chain<T extends { wide: number }>(items: readonly T[], from: number, halfX: number, margin = 1): { item: T; x: number; index: number }[] {
  const period = items.reduce((sum, { wide }) => sum + wide, 0);
  const result: { item: T; x: number; index: number }[] = [];
  for (let lap = Math.floor((-halfX - margin - from) / period) - 1; from + lap * period < halfX + margin; lap++) {
    let left = from + lap * period;
    items.forEach((item, i) => {
      const x = left + item.wide / 2;
      left += item.wide;
      if (x > -halfX - margin && x < halfX + margin) result.push({ item, x, index: lap * items.length + i });
    });
  }
  return result;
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

/** The print on the body, for `drawPerson` */
const worn = (print: Print, sleeves = false): Pick<Extras, 'print' | 'sleeves'> => ({
  print: (pen) => fill(pen, print, [-0.45, -1.1, 0.45, 0]),
  sleeves: sleeves ? (pen) => fill(pen, print, [-0.45, -1.2, 0.45, 0]) : undefined,
});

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

const heartTrace = (x: number, y: number, r: number) => (c: Ctx) => {
  c.moveTo(x, y + r);
  c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.4, x, y - r * 0.4);
  c.bezierCurveTo(x + r * 0.9, y - r * 1.4, x + r * 1.9, y - r * 0.2, x, y + r);
};

interface Basin {
  look: Look;
  colors: readonly string[];
  /** Colour of the floor, and of the joints between the stones */
  floor: string;
  joint: string;
  /** Side of a stone */
  tile: number;
  serial: number;
}

const toneOf = ({ look, colors, floor, serial }: Basin, k: number) => distinct(floor, [colors[wrap(serial + k, colors.length)], ...colors, look.pale, look.ink], 90);

// ── Stones ─────────

/** Collects stones by colour, so that each colour is filled only once */
class Stones {
  private readonly sets = new Map<string, Dot[][]>();
  add(color: string, ...corners: Dot[]) {
    const set = this.sets.get(color);
    if (set) set.push(corners);
    else this.sets.set(color, [corners]);
  }
  /** Lays them, each a little smaller than its place, so that the joints stay open */
  lay({ ctx }: Pen, open = 0.84) {
    for (const [color, set] of this.sets) {
      ctx.fillStyle = color;
      ctx.beginPath();
      for (const corners of set) {
        const x = corners.reduce((sum, dot) => sum + dot[0], 0) / corners.length;
        const y = corners.reduce((sum, dot) => sum + dot[1], 0) / corners.length;
        corners.forEach((dot, i) => (i ? ctx.lineTo : ctx.moveTo).call(ctx, x + (dot[0] - x) * open, y + (dot[1] - y) * open));
        ctx.closePath();
      }
      ctx.fill();
    }
  }
}

/** Stones in a line that follow a shape */
function laid(pen: Pen, color: string, width: number, trace: (ctx: Ctx) => void, gap = 0.2, skip = 0) {
  const { ctx } = pen;
  ctx.save();
  ctx.setLineDash([width * (1 - gap * 0.5), width * (gap + skip)]);
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  trace(ctx);
  ctx.stroke();
  ctx.restore();
}

// ── Fish out of stones. They look right, and are about one unit long. ─────────

interface Kind {
  long: number;
  /** Half height along the body, from the nose (0) to the tail (1) */
  half: (t: number) => number;
  bend: number;
  waves?: number;
  /** Which of three colours a stone has */
  coat: (col: number, t: number, v: number) => number;
  tail: 'fork' | 'fan' | 'veil' | 'leaf' | 'none';
  fins: 'low' | 'high' | 'spikes' | 'long' | 'none';
  nose?: 'sword' | 'whiskers';
}

const arch = (t: number, high: number, peak = 0.4, end = 0.05) => (t < peak ? high * Math.sin((t / peak) * Math.PI * 0.5) ** 0.7 : mix(end, high, Math.cos(((t - peak) / (1 - peak)) * Math.PI * 0.5) ** 1.1));

const KINDS: readonly Kind[] = [
  { long: 0.76, half: (t) => arch(t, 0.22), bend: 0.03, coat: (col) => (col % 4 < 2 ? 0 : 1), tail: 'fork', fins: 'low' },
  { long: 0.98, half: (t) => arch(t, 0.13, 0.3), bend: 0.07, coat: (col, _t, v) => (v > 0.3 ? 2 : col % 3 === 0 && v < 0 ? 1 : 0), tail: 'fork', fins: 'low' },
  { long: 0.62, half: (t) => arch(t, 0.27, 0.5, 0.04), bend: 0, coat: (_col, t) => (Math.floor(t * 6) % 2 ? 1 : 0), tail: 'leaf', fins: 'high' },
  { long: 0.62, half: (t) => arch(t, 0.25, 0.45, 0.06), bend: 0, coat: (col, _t, v) => (v > 0.25 ? 2 : (col * 2 + Math.round(v * 5)) % 5 === 0 ? 1 : 0), tail: 'fan', fins: 'spikes' },
  { long: 1.25, half: (t) => arch(t, 0.085, 0.2, 0.025), bend: 0.13, waves: 1.6, coat: (col) => (col % 5 === 0 ? 1 : 0), tail: 'none', fins: 'none' },
  { long: 0.6, half: (t) => arch(t, 0.18, 0.4, 0.07), bend: 0.04, coat: (col, t) => (t > 0.4 && (col & 1) ? 1 : 0), tail: 'veil', fins: 'long' },
  { long: 0.9, half: (t) => arch(t, 0.13, 0.34, 0.03), bend: 0.03, coat: (_col, _t, v) => (v < -0.1 ? 0 : v < 0.35 ? 1 : 2), tail: 'fork', fins: 'high', nose: 'sword' },
  { long: 0.84, half: (t) => arch(t, 0.17, 0.26, 0.05), bend: 0.06, coat: (col, t, v) => (t < 0.28 ? 1 : (col + Math.round(v * 4)) % 4 === 0 ? 2 : 0), tail: 'fan', fins: 'low', nose: 'whiskers' },
  { long: 0.8, half: (t) => arch(t, 0.19, 0.45, 0.04), bend: 0.04, coat: (_col, t, v) => (Math.abs(Math.abs(t - 0.5) * 2.4 + Math.abs(v) * 0.9 - 0.7) < 0.24 ? 1 : 0), tail: 'leaf', fins: 'low' },
  { long: 0.86, half: (t) => arch(t, 0.16, 0.4, 0.05), bend: 0.05, coat: (_col, t) => (t < 0.33 ? 0 : t < 0.66 ? 1 : 2), tail: 'fork', fins: 'long' },
];

const nodesOf = (kind: Kind) => {
  const spine = (t: number) => Math.sin((t * (kind.waves ?? 0.8) + 0.1) * Math.PI * 2) * kind.bend * (0.3 + t);
  return (t: number, v: number): Dot => [(0.5 - t) * kind.long, spine(t) + v * kind.half(t)];
};

interface FishWay {
  tones?: readonly string[];
  mood?: Mood;
  /** Which stone is missing: along and across */
  lost?: Dot;
}

function mosaicFish(pen: Pen, basin: Basin, n: number, way: FishWay = {}) {
  const { look, joint, floor } = basin;
  const kind = KINDS[wrap(n, KINDS.length)];
  const at = nodesOf(kind);
  const first = toneOf(basin, n);
  const tones = way.tones ?? [first, distinct(first, [toneOf(basin, n + 2), look.pale, look.ink], 80), distinct(first, [look.pale, toneOf(basin, n + 3), look.ink], 60)];
  const tile = Math.max(basin.tile, 4.5 / pen.pixel);
  const cols = Math.max(5, Math.round(kind.long / tile));
  const stones = new Stones();
  const outline = (c: Ctx) => {
    for (let i = 0; i <= 12; i++) c.lineTo(...at(i / 12, -1));
    for (let i = 12; i >= 0; i--) c.lineTo(...at(i / 12, 1));
    c.closePath();
  };
  /** Stones in a fan: tail and fins */
  const fan = (from: Dot, a0: number, a1: number, r: number, color: (i: number, ring: number) => string, r0 = 0) => {
    const rings = Math.max(2, Math.round((r - r0) / (tile * 1.05)));
    for (let ring = 0; ring < rings; ring++) {
      const [q0, q1] = [mix(r0, r, ring / rings), mix(r0, r, (ring + 1) / rings)];
      const count = Math.max(1, Math.round((Math.abs(a1 - a0) * q1) / tile));
      for (let i = 0; i < count; i++) {
        const [b0, b1] = [mix(a0, a1, i / count), mix(a0, a1, (i + 1) / count)];
        stones.add(color(i, ring), polar(q0, b0, ...from), polar(q1, b0, ...from), polar(q1, b1, ...from), polar(q0, b1, ...from));
      }
    }
  };
  const alt = (i: number, ring: number) => tones[ring % 2 ? 1 : 0] ?? tones[i % 2];
  // A row of pale stones around the body, as in the old floors
  pen.stroke(joint, tile * 2.4, outline);
  laid(pen, lerpColor(floor, look.pale, look.night ? 0.35 : 0.75), tile * 0.86, (c) => {
    for (let i = 0; i <= 12; i++) c.lineTo(at(i / 12, -1)[0], at(i / 12, -1)[1] - tile * 0.62);
    for (let i = 12; i >= 0; i--) c.lineTo(at(i / 12, 1)[0], at(i / 12, 1)[1] + tile * 0.62);
    c.closePath();
  });
  const end = at(0.96, 0);
  const patch = (reach: number, a0: number, a1: number) => pen.facet(joint, end, ...Array.from({ length: 7 }, (_, i) => polar(reach + tile * 0.4, mix(a0 - 0.12, a1 + 0.12, i / 6), ...end)));
  if (kind.tail === 'fork') for (const s of [-1, 1]) {
    patch(0.27, Math.PI + s * 0.55 - 0.25, Math.PI + s * 0.55 + 0.25);
    fan(end, Math.PI + s * 0.55 - 0.25, Math.PI + s * 0.55 + 0.25, 0.27, alt, 0.03);
  } else if (kind.tail !== 'none') {
    const [r, a] = kind.tail === 'veil' ? [0.42, 0.78] : kind.tail === 'fan' ? [0.24, 0.8] : [0.24, 0.5];
    patch(r, Math.PI - a, Math.PI + a);
    fan(end, Math.PI - a, Math.PI + a, r, alt, 0.03);
  }
  const fin = (t: number, v: number, a0: number, a1: number, r: number) => {
    const root = at(t, v);
    pen.facet(joint, root, ...Array.from({ length: 6 }, (_, i) => polar(r + tile * 0.35, mix(a0 - 0.1, a1 + 0.1, i / 5), ...root)));
    fan(root, a0, a1, r, (_, ring) => tones[ring % 2], 0.02);
  };
  if (kind.fins === 'low' || kind.fins === 'long') {
    fin(0.42, -0.82, -Math.PI + 0.35, -Math.PI + 1.25, kind.fins === 'long' ? 0.24 : 0.16);
    fin(0.5, 0.82, Math.PI - 1.15, Math.PI - 0.35, kind.fins === 'long' ? 0.24 : 0.14);
  } else if (kind.fins === 'high') {
    fin(0.4, -0.85, -Math.PI + 0.5, -Math.PI + 1.3, 0.25);
    if (kind.nose !== 'sword') fin(0.4, 0.85, Math.PI - 1.3, Math.PI - 0.5, 0.25);
  } else if (kind.fins === 'spikes') for (let i = 0; i < 9; i++) for (const v of [-1, 1]) {
    const [x, y] = at(0.14 + i * 0.085, v);
    pen.facet(tones[1], [x + 0.03, y], [x - 0.03, y], [x - 0.01, y + v * 0.09]);
  }
  if (kind.nose === 'sword') for (let i = 0; i < 5; i++) {
    const [x, y] = [kind.long / 2 + i * 0.062, at(0, 0)[1]];
    const h = 0.034 - i * 0.005;
    pen.facet(joint, [x - 0.02, y - h - 0.012], [x + 0.074, y - h - 0.008], [x + 0.074, y + h + 0.008], [x - 0.02, y + h + 0.012]);
    stones.add(tones[i % 2], [x, y - h], [x + 0.062, y - h + 0.005], [x + 0.062, y + h - 0.005], [x, y + h]);
  }
  if (kind.nose === 'whiskers') for (const s of [-1, 0.2, 1]) pen.curve(tones[1], 0.02, [at(0.03, s * 0.5), [kind.long / 2 + 0.08, at(0, 0)[1] + s * 0.05 + 0.03], [kind.long / 2 + 0.13, at(0, 0)[1] + s * 0.14 + 0.06]]);
  pen.form(joint, outline, 0);
  let gap: Dot[] | null = null;
  for (let c = 0; c < cols; c++) {
    const [t0, t1] = [c / cols, (c + 1) / cols];
    const t = (t0 + t1) / 2;
    const count = Math.max(1, Math.round((kind.half(t) * 2) / tile));
    for (let r = 0; r < count; r++) {
      const [v0, v1] = [-1 + (r * 2) / count, -1 + ((r + 1) * 2) / count];
      const quad = [at(t0, v0), at(t1, v0), at(t1, v1), at(t0, v1)] as const;
      if (way.lost && Math.abs(t - way.lost[0]) <= 0.5 / cols && way.lost[1] >= v0 && way.lost[1] < v1) gap = [...quad];
      else stones.add(tones[kind.coat(c, t, (v0 + v1) / 2)], ...quad);
    }
  }
  stones.lay(pen);
  if (gap) pen.poly(look.ink, gap, 0.012);
  // Face
  const small = kind.long > 1.2;
  const [ex, ey] = at(small ? 0.07 : 0.2, -0.25);
  const e = small ? 0.045 : 0.062;
  pen.ball(look.pale, ex, ey, e, e, 0, 0.012);
  if (way.mood === 'closed') pen.arc(look.ink, 0.018, ex, ey - 0.01, e * 0.55, 0.1, Math.PI - 0.1);
  else pen.disc(look.ink, ex + 0.012, ey, e * 0.5, e * 0.58);
  if (!small) pen.arc(look.ink, 0.02, ...at(0.1, way.mood === 'sour' ? 0.85 : 0.12), 0.05, way.mood === 'sour' ? 3.5 : 0.4, way.mood === 'sour' ? 5.4 : 2.3);
  return tones;
}

/** This one is alive */
function liveFish(pen: Pen, basin: Basin) {
  const { look } = basin;
  const body = distinct(basin.floor, [near(look, 18, 0.56), ...basin.colors, look.pale], 90);
  const soft = light(look, body, 0.45);
  pen.disc(withAlpha(look.ink, 0.22), -0.04, 0.17, 0.42, 0.13);
  pen.blob(soft, [[-0.32, 0], [-0.56, -0.24], [-0.66, -0.16], [-0.56, 0.02], [-0.68, 0.16], [-0.54, 0.22]]);
  pen.blob(soft, [[0.1, -0.16], [-0.06, -0.34], [-0.26, -0.3], [-0.2, -0.12]]);
  pen.blob(body, [[0.42, 0.02], [0.24, -0.17], [-0.06, -0.19], [-0.36, -0.04], [-0.36, 0.05], [-0.06, 0.2], [0.24, 0.17]]);
  pen.blob(look.pale, [[0.1, -0.18], [-0.08, -0.18], [-0.02, 0.02], [0.12, 0.0]], 0);
  pen.blob(soft, [[0.06, 0.06], [-0.1, 0.24], [-0.18, 0.14], [-0.06, 0.04]]);
  pen.disc(near(look, 5, 0.55), 0.24, 0.06, 0.05, 0.035);
  pen.arc(look.ink, 0.022, 0.25, -0.02, 0.045, 0.1 + Math.PI, TAU - 0.1);
  pen.arc(look.ink, 0.018, 0.35, 0.04, 0.04, 0.5, 2.4);
}

// ── What happens on the floor ─────────

interface Item {
  wide: number;
  draw: (pen: Pen, basin: Basin, n: number) => void;
}

const heart = (pen: Pen, basin: Basin, x: number, y: number, r: number) => pen.form(near(basin.look, 2, 0.48), heartTrace(x, y, r));

const STORIES: readonly Item[] = [
  { wide: 1.75, draw: (pen, basin) => { // Has anybody seen this stone?
    const { look } = basin;
    const tones = mosaicFish(pen, basin, 8, { lost: [0.52, 0.1], mood: 'sour' });
    pen.at(0.66, 0.2, 1, (p) => p.poly(tones[0], [[-0.05, -0.05], [0.05, -0.05], [0.05, 0.05], [-0.05, 0.05]], 0.014), 0.4);
    const paper = distinct(basin.floor, [look.pale, look.ink], 40);
    pen.poly(paper, [[0.5, -0.12], [0.62, -0.12], [0.45, -0.01]]);
    pen.box(paper, 0.46, -0.36, 0.38, 0.26, 0.09);
    pen.poly(tones[0], [[0.6, -0.28], [0.7, -0.28], [0.7, -0.18], [0.6, -0.18]], 0.014);
  } },
  { wide: 2.05, draw: (pen, basin) => { // Loves a fish that was laid long ago
    pen.at(-0.5, 0.02, 1.02, (p) => liveFish(p, basin));
    pen.at(0.5, 0.02, 1, (p) => mosaicFish(p, basin, 0, { mood: 'closed' }), 0, true);
    heart(pen, basin, 0.02, -0.16, 0.075);
    heart(pen, basin, -0.1, -0.3, 0.05);
    heart(pen, basin, 0.13, -0.32, 0.055);
  } },
  { wide: 1.7, draw: (pen, basin) => { // A new moon
    const { look, floor } = basin;
    const gold = near(look, 46, 0.7);
    pen.disc(lerpColor(floor, look.pale, 0.35), 0, 0, 0.27);
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * TAU;
      pen.line(light(look, gold, 0.3), 0.028, polar(0.25, a), polar(0.31, a));
    }
    pen.ball(gold, 0, 0, 0.18);
    pen.stroke(deep(look, gold, 0.35), 0.022, (c) => c.arc(0, 0, 0.14, 0, TAU));
    pen.form(light(look, gold, 0.5), (c) => {
      c.arc(0.0, 0, 0.09, 0.8, TAU - 0.8);
      c.quadraticCurveTo(-0.02, 0, 0.063, 0.065);
    }, 0.012);
    for (const s of [-1, 1]) pen.at(s * 0.56, s * 0.05, 0.52, (p) => mosaicFish(p, { ...basin, tile: basin.tile * 1.5 }, s < 0 ? 9 : 2), 0, s > 0);
  } },
];

const fishItem = (kinds: number, k: number): Item => ({
  wide: KINDS[k % kinds].long + (KINDS[k % kinds].tail === 'veil' ? 0.5 : KINDS[k % kinds].nose === 'sword' ? 0.56 : 0.36),
  draw: (pen, basin) => pen.at(KINDS[k % kinds].tail === 'none' ? 0 : 0.08, 0, 1, (p) => mosaicFish(p, basin, k % kinds)),
});

// ── People at the edge. The top of the rim is at zero, the water begins at 0.3. ─────────

interface Guest {
  wide: number;
  draw: (pen: Pen, basin: Basin, someone: (k: number) => Outfit) => void;
}

function person(pen: Pen, basin: Basin, { wear, print }: Outfit, x: number, y: number, size: number, pose: Partial<Pose>, own: Partial<Extras> & { change?: Partial<Wear>; hatKind?: HatKind } = {}) {
  const { look } = basin;
  const cloth = distinct(wear.hair, [wear.trim, look.pale], 60);
  pen.at(x, y, size, (p) => drawPerson(p, { ...wear, child: false, ...own.change }, posed(pose), { ...worn(print), hat: own.hatKind ? (h) => drawHat(h, own.hatKind ?? 'none', cloth, distinct(cloth, [look.pale, look.ink], 60)) : undefined, ...own }), 0, false, pen.rim / size);
}

/** On the rim, with bare feet in the water */
const DANGLE: Partial<Pose> = { hip: [0, -0.06], neck: [0, -0.38], feet: [[-0.075, 0.42], [0.075, 0.4]], legs: [0, 0], hands: [[-0.17, -0.02], [0.17, -0.02]], arms: [1, -1], face: 0 };
const barefoot = (wear: Wear): Partial<Wear> => ({ shoe: wear.skin, low: wear.low, cut: 'jacket', beard: 0 });
const KID: Partial<Wear> = { child: true, beard: 0 };

const splash = (pen: Pen, { look }: Basin, x: number, y: number) => {
  pen.stroke(look.pale, 0.016, (c) => {
    for (const r of [0.07, 0.12]) {
      c.moveTo(x + r, y);
      c.ellipse(x, y, r, r * 0.3, 0, 0, TAU);
    }
  });
};

const sieve = (pen: Pen, basin: Basin, from: Dot, to: Dot) => {
  const { look } = basin;
  const wood = near(look, 28, 0.44);
  pen.limb(wood, [from, to], [0.018], 0.01);
  const [x, y] = to;
  pen.form(withAlpha(look.pale, 0.75), (c) => c.ellipse(x, y + 0.03, 0.19, 0.13, 0, 0, TAU), 0.04, wood);
  pen.stroke(lerpColor(look.ink, look.pale, 0.5), 0.01, (c) => {
    for (const k of [-0.1, -0.03, 0.04, 0.11]) {
      c.moveTo(x + k, y - 0.06);
      c.lineTo(x + k, y + 0.13);
      c.moveTo(x - 0.15, y + 0.03 + k * 0.7);
      c.lineTo(x + 0.15, y + 0.03 + k * 0.7);
    }
  });
};

const GUESTS: readonly Guest[] = [
  { wide: 1.25, draw: (pen, basin, someone) => { // Fishing with a sieve
    const [a, b] = [someone(0), someone(1)];
    person(pen, basin, a, -0.28, 0, 0.78, { ...DANGLE, hands: [[0.05, -0.14], [0.26, -0.06]], arms: [-1, -1], face: 0.5 }, { change: { ...barefoot(a.wear), ...KID }, mood: 'laugh' });
    person(pen, basin, b, 0.4, 0, 0.72, { ...DANGLE, hands: [[-0.12, -0.24], [0.12, -0.24]], face: -0.5, nod: -0.1 }, { change: { ...barefoot(b.wear), ...KID }, mood: 'open' });
    sieve(pen, basin, [-0.22, -0.16], [0.08, 0.52]);
    splash(pen, basin, -0.34, 0.32);
    splash(pen, basin, 0.4, 0.3);
  } },
  { wide: 0.95, draw: (pen, basin, someone) => { // Cools the feet
    const a = someone(0);
    person(pen, basin, a, 0, 0, 0.95, DANGLE, { change: barefoot(a.wear), mood: 'closed', hatKind: 'straw' });
    splash(pen, basin, 0, 0.38);
  } },
  { wide: 1.1, draw: (pen, basin, someone) => { // Reads, and forgets the water
    const { look } = basin;
    const a = someone(0);
    person(pen, basin, a, 0, 0, 0.95, { ...DANGLE, hands: [[-0.09, -0.2], [0.09, -0.2]], nod: 0.08 }, { change: { ...barefoot(a.wear), specs: true }, mood: 'calm', lap: (p) => {
      p.poly(look.pale, [[-0.15, -0.3], [0, -0.26], [0.15, -0.3], [0.15, -0.14], [0, -0.1], [-0.15, -0.14]]);
      p.line(look.ink, 0.01, [0, -0.26], [0, -0.1]);
    } });
    pen.at(0.38, 0, 0.45, (p) => sitCat(p, coatOf(look, distinct(basin.floor, [near(look, 28, 0.6), look.pale], 40)), -0.6, 'open'));
    splash(pen, basin, 0, 0.38);
  } },
  { wide: 1.2, draw: (pen, basin, someone) => { // Puts the hand in, very slowly
    const a = someone(0);
    person(pen, basin, a, -0.1, 0, 0.92, { hip: [-0.26, -0.13], neck: [0.05, -0.18], hands: [[0.12, 0.12], [0.23, 0.08]], arms: [1, 1], feet: [[-0.5, -0.02], [-0.56, 0]], legs: [1, 1], face: 0.7, nod: 0.5 }, { mood: 'open', change: { child: true, beard: 0, cut: 'trousers' } });
    splash(pen, basin, 0.03, 0.36);
  } },
  { wide: 1.15, draw: (pen, basin, someone) => { // Throws a coin and wishes
    const { look } = basin;
    person(pen, basin, someone(0), -0.08, -0.02, 0.98, { hands: [[-0.15, -0.5], [0.3, -0.72]], arms: [1, 1], face: 0.5 }, { mood: 'closed' });
    pen.stroke(near(look, 46, 0.7), 0.014, (c) => {
      c.setLineDash([0.05, 0.05]);
      c.moveTo(0.24, -0.78);
      c.quadraticCurveTo(0.5, -0.98, 0.52, -0.3);
    });
    pen.ctx.setLineDash([]);
    pen.ball(near(look, 46, 0.7), 0.52, -0.24, 0.05);
  } },
  { wide: 1.3, draw: (pen, basin) => { // The frog of stone does the rest
    const { look, floor } = basin;
    const stone = distinct(floor, [near(look, 120, 0.5), look.pale], 40);
    const jet = lerpColor(look.pale, near(look, 205, 0.6), 0.25);
    pen.box(lerpColor(look.ink, look.pale, 0.66), -0.42, -0.1, 0.5, 0.12, 0.02);
    for (const s of [-1, 1]) pen.ball(stone, -0.17 + s * 0.17, -0.14, 0.11, 0.07);
    pen.blob(stone, [[-0.34, -0.12], [-0.34, -0.36], [-0.18, -0.46], [0, -0.36], [0.0, -0.12]]);
    pen.at(-0.15, -0.46, 0.2, (h) => drawBeast(h, 'frog', coatOf(look, stone), 0.6, 'open'), 0, false, 0.06);
    for (const [k, w] of [[0, 0.06], [0.07, 0.035]]) pen.stroke(k ? look.pale : jet, w, (c) => {
      c.moveTo(-0.06, -0.44);
      c.bezierCurveTo(0.2, -0.86 - k, 0.46, -0.5, 0.5 - k * 0.3, 0.42);
    });
    splash(pen, basin, 0.5, 0.42);
  } },
  { wide: 1.35, draw: (pen, basin, someone) => { // Two share an ice cream and four feet
    const { look } = basin;
    const [a, b] = [someone(0), someone(1)];
    person(pen, basin, a, -0.23, 0, 0.94, { ...DANGLE, face: 0.4, hands: [[-0.17, -0.02], [0.21, -0.3]], arms: [1, -1] }, { change: barefoot(a.wear), mood: 'laugh', held: [null, (p) => {
      p.poly(near(look, 32, 0.6), [[-0.04, -0.04], [0.04, -0.04], [0, 0.1]]);
      p.ball(near(look, 340, 0.68), 0, -0.08, 0.055);
      p.ball(look.pale, 0, -0.16, 0.048);
    }] });
    person(pen, basin, b, 0.32, 0, 0.88, { ...DANGLE, face: -0.4, nod: -0.12 }, { change: { ...barefoot(b.wear), cut: 'dress' }, mood: 'open' });
    splash(pen, basin, -0.23, 0.38);
    splash(pen, basin, 0.32, 0.36);
  } },
];

// scheme-mode: semantic — the floor in the cool end of the palette, stones of the fish in all its colours, the plaza a tint of the background
export const fountainMosaicFish: PatternGenerator = {
  name: 'fountain-mosaic-fish',
  displayName: 'Fountain Mosaic Fish',
  description:
    'On the floor of the fountain the mosaic has begun to swim: one fish has lost a stone and asks for it back, a live fish loves one that was laid, children fish with a sieve, and a coin is treated as a new moon.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const fishTypes = Math.round(getParam(options, paramDefs, 'fishTypes'));
    const visitors = getParam(options, paramDefs, 'visitors');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const fishOrder = mixed(KINDS.map((_, k) => k), forkRand(rand));
    const guestOrder = mixed(GUESTS, forkRand(rand));
    const peopleAt = forkPlaces(rand);
    const floorAt = forkPlaces(rand);
    const { pen, halfX, halfY, unit } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.385, 88, 0.012);

    const colors = look.brights;
    const second = night ? pale : ink;
    const start = Math.floor(first * 40);
    const tile = Math.max(0.062 * tileSize, 4.5 / unit);
    const lane = 0.62;
    const deepness = lane * 3 + 0.12;
    const down = deepness + 1.3;
    const offY = -0.42 + (slideY - 0.5) * 0.4;
    const reach = halfX + 0.1;
    for (const row of repeats(offY, down, halfY, 0.5)) {
      // The top of the rim; people are above it, water is below it
      const rim = offY + row * down;
      const [shift, from] = rolls(floorAt(row, 0), 2);
      const plaza = look.single ? lerpColor(bg, second, 0.06) : lerpColor(bg, near(look, [38, 340, 24][wrap(row + start, 3)], 0.66), night ? 0.16 : 0.3);
      const cool = look.single ? lerpColor(bg, second, 0.22) : lerpColor(near(look, [205, 175, 220][wrap(row + start, 3)], night ? 0.36 : 0.62), bg, night ? 0.35 : 0.3);
      const joint = lerpColor(cool, ink, night ? 0.4 : 0.3);
      const basin: Basin = { look, colors, floor: cool, joint, tile, serial: row * 3 + start };
      pen.flat(plaza, -reach, rim - 1.1, reach * 2, 1.2);
      for (const i of repeats(shift, 1.5, halfX, 0.9)) sprig(pen, shift + i * 1.5, rim + 0.02, 0.62, 0.12 * (wrap(i, 3) - 1), lerpColor(near(look, 130, night ? 0.36 : 0.5), plaza, 0.45), 9);

      // The floor in waves of stones
      const [water, end] = [rim + 0.2, rim + 0.2 + deepness];
      pen.flat(joint, -reach, water, reach * 2, deepness);
      pen.clip((c) => c.rect(-reach, water, reach * 2, deepness), () => {
        const lines = Math.ceil(deepness / (tile * 1.16)) + 2;
        // Length of one wave, so that the stones lie at the same places on a canvas of any width
        const crest = Array.from({ length: 25 }, (_, i): Dot => [(0.7 * i) / 24, 0.24 * (i / 24) * (1 - i / 24)]);
        const long = crest.slice(1).reduce((sum, [x, y], i) => sum + Math.hypot(x - crest[i][0], y - crest[i][1]), 0) * 2;
        const laps = Math.floor((-reach - shift) / 1.4);
        const wave = (k: number) => (c: Ctx) => {
          const y = water + (k - 0.5) * tile * 1.16;
          const step = 0.7;
          const x0 = laps * step * 2 + shift;
          c.moveTo(x0, y);
          for (let x = x0, i = 0; x < reach; x += step, i++) c.quadraticCurveTo(x + step / 2, y + (i % 2 ? -1 : 1) * 0.12, x + step, y);
        };
        for (const [n, color] of [cool, lerpColor(cool, pale, night ? 0.14 : 0.3), lerpColor(cool, ink, 0.12)].entries()) {
          const { ctx: c } = pen;
          c.save();
          c.strokeStyle = color;
          c.lineCap = 'butt';
          c.lineWidth = tile;
          for (let k = 0; k <= lines; k++) {
            const [a, b] = [tile, tile * 0.16];
            c.setLineDash(n === 0 ? [a, b] : n === 1 ? [a, b + (a + b) * 3, a, b + (a + b) * 5] : [a, b + (a + b) * 6, a, b + (a + b) * 2]);
            c.lineDashOffset = laps * long - (a + b) * wrap(k * (n * 2 + 1) * 3 + n, 11);
            c.beginPath();
            wave(k)(c);
            c.stroke();
          }
          c.restore();
        }
      });

      // Three lanes of fish; every lane has one of the stories
      const fish: { wide: number; draw: Item['draw'] }[][] = [0, 1, 2].map((n) => {
        const items = Array.from({ length: 5 }, (_, k) => fishItem(fishTypes, fishOrder[wrap(k * 2 + n * 3 + row, KINDS.length)]));
        items.splice(1 + n, 0, STORIES[wrap(n + row + start, STORIES.length)]);
        return items;
      });
      fish.forEach((items, n) => {
        const y = water + 0.1 + lane * (n + 0.5);
        for (const { item, x, index } of chain(items, (from + n * 0.37) * 8 + row, halfX, 1.1)) {
          const own = rolls(floorAt(index, row, 10 + n), 3);
          pen.at(x, y + (own[0] - 0.5) * 0.07, 1, (p) => item.draw(p, { ...basin, serial: index * 2 + n * 3 + row + start }, index), (own[1] - 0.5) * 0.16, wrap(n + row, 2) > 0);
        }
      });

      // Light on the water
      const shine = withAlpha(pale, night ? 0.45 : 0.75);
      for (const i of repeats(0, 0.95, halfX)) for (const n of [0, 1, 2]) {
        const [dx, dy, r, there] = rolls(floorAt(i, row, 30 + n), 4);
        if (there > 0.4) continue;
        const [x, y] = [(i + dx) * 0.95, water + 0.1 + lane * (n + dy)];
        for (const k of [0, 1]) pen.arc(shine, 0.022, x, y + 0.2 + k * 0.06, 0.24 + r * 0.1 + k * 0.05, -2.1 + k * 0.2, -1.05 - k * 0.2);
      }

      // The rim out of large stones
      const stone = lerpColor(lerpColor(bg, near(look, 36, 0.7), look.single ? 0 : 0.3), night ? pale : ink, night ? 0.3 : 0.1);
      for (const [y, h] of [[rim, 0.2], [end, 0.14]] as const) {
        pen.flat(deep(look, stone, 0.35), -reach, y, reach * 2, h + 0.05);
        for (const i of repeats(shift, 0.62, halfX)) pen.box(i % 2 ? stone : light(look, stone, 0.2), shift + i * 0.62, y, 0.6, h, 0.03);
      }
      for (const { item, x, index } of chain(guestOrder, (from + 0.3) * 9, halfX, 0.9)) {
        const own = rolls(peopleAt(index, row), 2);
        if (own[0] < visitors) pen.at(x, rim + 0.03, 1, (p) => item.draw(p, basin, (k) => outfitOf(look, peopleAt(index, row, k + 1), plaza, index * 2 + row + k)), 0, own[1] < 0.5);
      }
    }
    ctx.restore();
  },
};
