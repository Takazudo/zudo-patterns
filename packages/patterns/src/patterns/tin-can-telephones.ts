import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tinSize', label: 'Tin Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'strings', label: 'Strings', min: 0.3, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'talks', label: 'Talks', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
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

/** Five petals around a middle */
function flower(pen: Pen, x: number, y: number, r: number, color: string, middle: string) {
  for (let k = 0; k < 5; k++) pen.ball(color, ...polar(r * 0.58, k * 1.257 - 1.57, x, y), r * 0.42, r * 0.42, 0, pen.rim * 0.7);
  pen.disc(middle, x, y, r * 0.34);
}

/** A star with `points` rays */
const starDots = (points: number, r: number, inner = 0.45, x = 0, y = 0, turn = -Math.PI / 2): Dot[] => Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, turn + (i / points) * Math.PI, x, y));

/** A puffy cloud about two units wide, standing on y = 0 */
const cloudTrace = (c: Ctx) => {
  c.moveTo(-1, 0);
  c.arc(-0.72, -0.24, 0.28, Math.PI * 0.6, Math.PI * 1.6);
  c.arc(-0.2, -0.46, 0.4, Math.PI * 1.05, Math.PI * 1.85);
  c.arc(0.42, -0.34, 0.32, Math.PI * 1.3, Math.PI * 1.95);
  c.arc(0.8, -0.2, 0.2, Math.PI * 1.4, Math.PI * 0.5);
  c.closePath();
};

const SIT = posed({ hip: [0, -0.24], neck: [0.01, -0.56], feet: [[0.22, 0], [0.27, 0]], legs: [-1, -1], face: 0.6, arms: [-1, -1], hands: [[0.18, -0.36], [0.22, -0.36]] });

// ── Small pictures, for the labels and for what is said ─────────

const PICTURES = 13;

/** A picture about two units wide */
function picture(pen: Pen, kind: number, x: number, y: number, r: number) {
  const { look } = pen;
  const [red, gold, green, blue] = [near(look, 5, 0.45), near(look, 46, 0.72), near(look, 130, 0.42), near(look, 210, 0.48)];
  const orange = near(look, 26, 0.6);
  pen.at(x, y, r, (p) => {
    const dot = (px: number, py: number) => p.disc(look.ink, px, py, 0.12);
    if (kind === 0) { // Tomato
      p.ball(red, 0, 0.12, 0.86, 0.76);
      p.poly(green, starDots(5, 0.5, 0.4, 0, -0.56));
    } else if (kind === 1) { // Fish
      p.poly(blue, [[0.45, 0], [1, -0.5], [1, 0.5]]);
      p.blob(blue, [[-0.95, 0], [-0.3, -0.52], [0.6, 0], [-0.3, 0.52]]);
      dot(-0.5, -0.1);
    } else if (kind === 2) { // Peas in their pod
      p.blob(green, [[-1, -0.3], [-0.3, 0.2], [0.4, 0.2], [1, -0.3], [0.5, 0.56], [-0.5, 0.56]]);
      for (const k of [-0.5, 0, 0.5]) p.ball(light(look, green, 0.5), k, 0.1, 0.27);
    } else if (kind === 3) { // Star
      p.poly(gold, starDots(5, 1, 0.48));
    } else if (kind === 4) { // Cat
      p.poly(orange, [[-0.8, 0.1], [-0.76, -0.9], [-0.2, -0.5], [0.2, -0.5], [0.76, -0.9], [0.8, 0.1], [0.4, 0.75], [-0.4, 0.75]]);
      dot(-0.3, 0);
      dot(0.3, 0);
      p.line(look.ink, 0.1, [-0.14, 0.34], [0.14, 0.34]);
    } else if (kind === 5) { // Cherries
      p.curve(green, 0.14, [[-0.45, 0.3], [-0.1, -0.5], [0.3, -0.9], [0.45, 0.3]]);
      for (const k of [-1, 1]) p.ball(red, k * 0.46, 0.44, 0.42);
    } else if (kind === 6) { // Mushroom
      p.box(look.pale, -0.28, -0.1, 0.56, 0.9, 0.2);
      p.form(red, (c) => c.ellipse(0, 0, 0.92, 0.85, 0, Math.PI, TAU));
      for (const [a, b] of [[-0.45, -0.32], [0.05, -0.55], [0.5, -0.28]]) p.disc(look.pale, a, b, 0.14);
    } else if (kind === 7) { // Moon
      p.form(gold, (c) => {
        c.arc(0, 0, 0.88, 0.7, TAU - 0.7);
        c.quadraticCurveTo(-0.35, 0, 0.67, 0.57);
      });
    } else if (kind === 8) { // Carrot
      for (const k of [-0.3, 0, 0.3]) p.line(green, 0.18, [0, -0.45], [k, -0.95]);
      p.poly(orange, [[-0.42, -0.45], [0.42, -0.45], [0, 0.98]]);
    } else if (kind === 9) { // Pear
      p.blob(light(look, green, 0.35), [[0, -0.7], [0.3, -0.3], [0.68, 0.34], [0.3, 0.86], [-0.3, 0.86], [-0.68, 0.34], [-0.3, -0.3]]);
      p.line(look.ink, 0.13, [0, -0.66], [0.14, -0.96]);
    } else if (kind === 10) { // A sock
      p.poly(blue, [[-0.42, -0.9], [0.3, -0.9], [0.3, 0.1], [0.9, 0.5], [0.7, 0.88], [-0.1, 0.72], [-0.42, 0.3]]);
      p.flat(look.pale, -0.4, -0.66, 0.68, 0.24);
    } else if (kind === 11) { // Hen
      p.poly(red, [[0.3, -0.62], [0.42, -1], [0.6, -0.76], [0.8, -0.9], [0.76, -0.5]]);
      p.blob(look.pale, [[0.5, -0.76], [0.8, -0.4], [0.6, 0.3], [0, 0.62], [-0.6, 0.3], [-0.95, -0.42], [-0.3, -0.12], [0.2, -0.3]]);
      p.facet(gold, [0.74, -0.52], [1.08, -0.36], [0.74, -0.24]);
      dot(0.5, -0.42);
    } else { // Pie
      p.form(orange, (c) => c.ellipse(0, 0, 0.82, 0.62, 0, Math.PI, TAU));
      p.poly(red, [[-0.96, 0], [0.96, 0], [0.66, 0.6], [-0.66, 0.6]]);
      for (const k of [-0.34, 0, 0.34]) p.line(look.ink, 0.1, [k, -0.24], [k, -0.42]);
    }
  }, 0, false, 0.12);
}

// ── A stretch of the street. Everybody has a fixed place, so that the strings meet the tins. ─────────

const CELL = 4.3;

interface Tin {
  /** Holds it at the mouth; otherwise at the ear */
  speaks: boolean;
  /** The place at the other end, and how many stretches further on it is */
  to: 'knot' | readonly [place: number, tin: number, cell?: number];
}

interface Place {
  x: number;
  /** Feet, or the sill of a window */
  y: number;
  size: number;
  how: 'window' | 'stand' | 'roof' | 'tree';
  child?: boolean;
  mood: Mood;
  tins: readonly Tin[];
  /** What is said, as numbers of pictures */
  says?: readonly number[];
}

const KNOT: Dot = [0.62, -2.0];
const SILL = -1.2;
const BABY = 5;

const PLACES: readonly Place[] = [
  // The joke gets longer from child to child
  { x: -1.72, y: 0, size: 0.72, how: 'stand', child: true, mood: 'laugh', tins: [{ speaks: true, to: [1, 0] }], says: [11] },
  { x: -0.6, y: 0.02, size: 0.7, how: 'stand', child: true, mood: 'smile', tins: [{ speaks: false, to: [0, 0] }, { speaks: true, to: [2, 0] }], says: [11, 10] },
  { x: 0.42, y: 0, size: 0.74, how: 'stand', child: true, mood: 'smile', tins: [{ speaks: false, to: [1, 1] }, { speaks: true, to: [3, 0] }], says: [11, 10, 12] },
  { x: 1.5, y: 0.02, size: 0.72, how: 'stand', child: true, mood: 'laugh', tins: [{ speaks: false, to: [2, 1] }], says: [11, 10, 12, 7] },
  // The best line
  { x: -1.3, y: SILL, size: 0.62, how: 'window', mood: 'laugh', tins: [{ speaks: false, to: [BABY, 0] }] },
  { x: -0.62, y: SILL, size: 0.66, how: 'window', child: true, mood: 'laugh', tins: [{ speaks: true, to: [4, 0] }], says: [3] },
  // Two strings in a knot: all four hear the recipe
  { x: -0.12, y: SILL, size: 0.62, how: 'window', mood: 'calm', tins: [{ speaks: false, to: 'knot' }] },
  { x: 1.32, y: SILL, size: 0.62, how: 'window', mood: 'open', tins: [{ speaks: false, to: 'knot' }] },
  { x: 0.5, y: -1.16, size: 0.52, how: 'tree', child: true, mood: 'smile', tins: [{ speaks: false, to: 'knot' }] },
  { x: -0.14, y: -1.76, size: 0.52, how: 'stand', mood: 'smile', tins: [{ speaks: true, to: 'knot' }], says: [8, 0] },
  // From roof to roof, with a bird on the news
  { x: -1.5, y: -1.9, size: 0.6, how: 'roof', mood: 'closed', tins: [{ speaks: false, to: [11, 0, -1] }] },
  { x: 1.6, y: -1.84, size: 0.6, how: 'roof', mood: 'open', tins: [{ speaks: true, to: [10, 0, 1] }] },
  // Across the roof
  { x: -0.68, y: -1.76, size: 0.5, how: 'stand', child: true, mood: 'smile', tins: [{ speaks: true, to: [13, 0] }] },
  { x: -1.9, y: SILL, size: 0.62, how: 'window', mood: 'closed', tins: [{ speaks: false, to: [12, 0] }] },
  // There are still peas in it
  { x: 1.83, y: SILL, size: 0.62, how: 'window', mood: 'smile', tins: [{ speaks: true, to: [15, 0] }] },
  { x: 0.99, y: -0.03, size: 0.88, how: 'stand', mood: 'sour', tins: [{ speaks: false, to: [14, 0] }] },
];
const PEAS = 15;

const NECK = { window: [0, -0.79], stand: [0, -0.79], tree: [0.01, -0.56], roof: [0.01, -0.56] } as const;

const feetOf = ({ y, how }: Place) => (how === 'window' ? y + 0.35 : y);

function headOf(place: Place): Dot {
  const [x, y] = NECK[place.how];
  return [place.x + x * place.size, feetOf(place) + (y - (place.child ? 0.135 : 0.103)) * place.size];
}

interface Held {
  at: Dot;
  turn: number;
  way: number;
  /** Where the string leaves */
  end: Dot;
}

function tinAt(place: Place, tin: Tin, size: number): Held {
  const [hx, hy] = headOf(place);
  const other = tin.to === 'knot' ? KNOT : headOf(PLACES[tin.to[0]]);
  const tx = other[0] + (tin.to === 'knot' ? 0 : (tin.to[2] ?? 0) * CELL);
  const way = tx < hx ? -1 : 1;
  const r = (place.child ? 0.128 : 0.1) * place.size;
  const slope = Math.max(-1.15, Math.min(1.15, Math.atan2(other[1] - hy, Math.abs(tx - hx)) + (tin.to === 'knot' ? 0 : 0.2)));
  const turn = way > 0 ? slope : Math.PI - slope;
  const half = 0.085 * size;
  const from: Dot = tin.speaks ? [hx + way * r * 0.62, hy + r * 0.62] : [hx + way * r * 1.02, hy + r * 0.1];
  const at = polar(half, turn, ...from);
  return { at, turn, way, end: polar(half * 2, turn, ...from) };
}

interface Town {
  look: Look;
  colors: readonly string[];
  sky: string;
  size: number;
  slack: number;
  steel: string;
}

function drawTin(pen: Pen, { look, colors, steel, size }: Town, { at, turn, way }: Held, k: number, gold: boolean) {
  pen.at(...at, size * (gold ? 1.3 : 1), (p) => {
    const label = gold ? near(look, 46, 0.72) : k % 4 === 3 ? look.pale : colors[wrap(k, colors.length)];
    p.box(steel, -0.085, -0.074, 0.17, 0.148, 0.014);
    p.flat(label, -0.058, -0.074, 0.116, 0.148);
    p.flat(light(look, steel, 0.6), -0.08, -0.05, 0.016, 0.1);
    p.disc(distinct(label, [look.pale, look.ink], 60), 0, 0, 0.052);
    p.at(0, 0, 1, (q) => picture(q, wrap(k * 5 + 1, PICTURES), 0, 0, 0.041), way > 0 ? 0 : Math.PI);
  }, turn);
}

function cord(pen: Pen, color: string, from: Dot, to: Dot, slack: number, width = 0.02): Dot {
  const long = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const [mx, my] = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2 + long * 0.34 * slack];
  const trace = (c: Ctx) => {
    c.moveTo(...from);
    c.quadraticCurveTo(mx, my, ...to);
  };
  pen.stroke(deep(pen.look, color, 0.72), width + pen.rim * 1.3, trace);
  pen.stroke(color, width, trace);
  return [mx, (my + (from[1] + to[1]) / 2) / 2];
}

function bubble(pen: Pen, { look, sky }: Town, [x, y]: Dot, says: readonly number[]) {
  const s = 0.15;
  const w = says.length * s + 0.07;
  const cx = x + (says.length > 3 ? 0.04 : w / 2 - 0.1);
  const paper = distinct(sky, [look.pale, look.ink], 30);
  pen.poly(paper, [[x + 0.01, y - 0.08], [x + 0.08, y - 0.08], [x - 0.01, y + 0.07]]);
  pen.box(paper, cx - w / 2, y - 0.23, w, 0.22, 0.07);
  pen.facet(paper, [x + 0.018, y - 0.03], [x + 0.054, y - 0.03], [x + 0.01, y + 0.03]);
  says.forEach((kind, i) => picture(pen, kind, cx + (i - (says.length - 1) / 2) * s, y - 0.12, 0.06));
}

// ── Houses ─────────

const HOUSES = [
  { x: -2.18, w: 1.17, top: -1.72, windows: [-1.9, -1.3], roof: 'gable' },
  { x: -0.95, w: 1.12, top: -1.72, windows: [-0.62, -0.12], roof: 'flat' },
  { x: 1.04, w: 1.06, top: -1.68, windows: [1.32, 1.83], roof: 'gable' },
] as const;

function house(pen: Pen, { look, colors, sky }: Town, k: number, color: string) {
  const { x, w, top, windows, roof } = HOUSES[k];
  const roofTone = distinct(color, [colors[wrap(k + 1, colors.length)], ...colors, look.ink], 80);
  const trim = distinct(color, [look.pale, look.ink], 45);
  const mid = x + w / 2;
  if (roof === 'gable') {
    pen.box(deep(look, color, 0.25), mid + 0.24, top - 0.42, 0.13, 0.4, 0.01);
    pen.poly(color, [[x, 0], [x, top], [mid, top - 0.32], [x + w, top], [x + w, 0]]);
    pen.poly(roofTone, [[x - 0.07, top + 0.05], [mid, top - 0.38], [x + w + 0.07, top + 0.05], [x + w + 0.07, top - 0.06], [mid, top - 0.5], [x - 0.07, top - 0.06]]);
    pen.ball(trim, mid, top - 0.13, 0.075);
    pen.disc(lerpColor(look.ink, sky, 0.3), mid, top - 0.13, 0.05);
  } else {
    pen.box(color, x, top, w, -top);
    pen.box(roofTone, x - 0.05, top - 0.05, w + 0.1, 0.1, 0.015);
    for (let i = 0; i < 9; i++) pen.line(roofTone, 0.02, [x + 0.04 + (i * (w - 0.08)) / 8, top - 0.05], [x + 0.04 + (i * (w - 0.08)) / 8, top - 0.24]);
    pen.box(roofTone, x, top - 0.27, w, 0.035, 0.01, 0.008);
  }
  for (const wx of windows) {
    const wide = 0.2;
    const shade = roofTone;
    pen.box(trim, wx - wide - 0.03, SILL - 0.46, wide * 2 + 0.06, 0.48, k === 1 ? [0.2, 0.2, 0, 0] : 0.015);
    pen.flat(lerpColor(look.ink, near(look, 215, 0.3), 0.45), wx - wide, SILL - 0.43, wide * 2, 0.43, k === 1 ? [0.18, 0.18, 0, 0] : 0);
    if (k !== 1) for (const s of [-1, 1]) pen.poly(shade, [[wx + s * wide, SILL - 0.45], [wx + s * (wide + 0.08), SILL - 0.47], [wx + s * (wide + 0.08), SILL + 0.02], [wx + s * wide, SILL]], 0.01);
  }
  // Ground floor
  const dark = lerpColor(look.ink, near(look, 215, 0.3), 0.45);
  pen.flat(deep(look, color, 0.14), x + 0.006, -0.12, w - 0.012, 0.12);
  if (k === 1) {
    pen.box(trim, x + 0.12, -0.78, w - 0.24, 0.66, 0.02);
    pen.flat(dark, x + 0.16, -0.74, w - 0.32, 0.58);
    for (let i = 0; i < 4; i++) for (const r of [0, 1]) picture(pen, wrap(i * 3 + r * 5 + 2, PICTURES), x + 0.27 + i * 0.2, -0.27 - r * 0.3, 0.075);
    for (const y of [-0.18, -0.48]) pen.flat(trim, x + 0.16, y, w - 0.32, 0.02);
    for (let i = 0; i < 8; i++) pen.form(i % 2 ? look.pale : roofTone, (c) => {
      const s = (w + 0.04) / 8;
      c.rect(x - 0.02 + i * s, -0.98, s, 0.13);
      c.arc(x - 0.02 + (i + 0.5) * s, -0.85, s / 2, 0, Math.PI);
    }, 0.008);
  } else {
    pen.box(trim, mid - 0.44, -0.7, 0.32, 0.7, [0.16, 0.16, 0, 0]);
    pen.flat(roofTone, mid - 0.41, -0.66, 0.26, 0.66, [0.13, 0.13, 0, 0]);
    pen.disc(trim, mid - 0.2, -0.32, 0.02);
    pen.box(trim, mid + 0.04, -0.72, 0.42, 0.42, 0.015);
    pen.flat(dark, mid + 0.07, -0.69, 0.36, 0.36);
    pen.flat(trim, mid + 0.24, -0.69, 0.02, 0.36);
    for (let i = 0; i < 4; i++) flower(pen, mid + 0.09 + i * 0.105, -0.32, 0.055, colors[wrap(i + k, colors.length)], look.pale);
    pen.box(roofTone, mid + 0.02, -0.3, 0.46, 0.08, 0.01);
  }
}

function tree(pen: Pen, { look }: Town, leaf: string) {
  const bark = near(look, 26, 0.32);
  pen.limb(bark, [[0.66, 0.02], [0.63, -0.7], [0.6, -1.2]], [0.075, 0.05, 0.045]);
  for (const s of [-1, 1]) pen.limb(bark, [[0.62, -0.75], [0.62 + s * 0.22, -1.1]], [0.035, 0.022]);
  pen.form(leaf, (c) => {
    for (const [x, y, r] of [[0.62, -1.62, 0.3], [0.36, -1.42, 0.24], [0.86, -1.42, 0.24], [0.42, -1.14, 0.2], [0.8, -1.14, 0.2], [0.61, -1.3, 0.24]]) {
      c.moveTo(x + r, y);
      c.arc(x, y, r, 0, TAU);
    }
  });
  for (const [x, y] of [[0.3, -1.5], [0.86, -1.56], [0.92, -1.3], [0.34, -1.2], [0.7, -1.76], [0.78, -1.08]]) {
    pen.ball(near(look, 5, 0.46), x, y, 0.036, 0.036, 0, 0.008);
  }
}

// ── People ─────────

function talker(pen: Pen, town: Town, k: number, { wear, print }: Outfit) {
  const place = PLACES[k];
  const { x, size, how, child = false } = place;
  const feet = feetOf(place);
  const held = place.tins.map((tin) => tinAt(place, tin, town.size));
  const local = ({ at }: Held, way: number): Dot => [(at[0] - x) / size + way * 0.01, (at[1] - feet) / size + 0.05];
  const { look, colors } = town;
  const seated = how === 'roof' || how === 'tree';
  const base = seated ? SIT : STAND;
  const way = held[held.length - 1].way;
  const hands: [Dot, Dot] = seated ? [[-0.12, -0.24], [0.14, -0.24]] : [[-0.15, -0.46], [0.15, -0.46]];
  const arms: [number, number] = [1, -1];
  for (const one of held) {
    const i = one.way > 0 ? 1 : 0;
    hands[i] = local(one, one.way);
    arms[i] = i ? 1 : -1;
  }
  const speaks = place.tins[place.tins.length - 1].speaks;
  const legs = seated ? { feet: [[-0.1, 0.02], [0.12, 0.0]] as const, legs: [-1, 1] as const, hip: [0, -0.24] as const, neck: [0.01, -0.56] as const } : {};
  const change = { ...wear, child, beard: child || !speaks ? 0 : wear.beard, style: child && wear.style === 6 ? 4 : wear.style, cut: seated ? ('trousers' as const) : wear.cut, specs: wear.specs && k !== BABY };
  if (k === BABY) Object.assign(change, { style: 0, hair: wear.skin });
  if (k === 4 || k === 13) Object.assign(change, { hair: lerpColor(look.pale, look.ink, 0.12) });
  const hats: Partial<Record<number, HatKind>> = { 1: 'knit', 3: 'cap', 7: 'scarf', 10: 'bowler', 11: 'straw', 14: 'cook', 15: 'fedora' };
  const hat = hats[k];
  const draw = () => pen.at(x, feet, size, (p) => drawPerson(p, change, posed({ ...legs, hands, arms, face: speaks ? way * 0.7 : place.tins.length > 1 ? 0.3 : -way * 0.25 }, base), {
    mood: place.mood,
    ...worn(print),
    torso: k === BABY ? (t) => t.ball(look.pale, 0.01, 0.07, 0.085, 0.075) : undefined,
    hat: hat ? (h) => drawHat(h, hat, distinct(change.hair, [colors[wrap(k, colors.length)], ...colors, look.pale], 70), look.pale) : k === BABY ? (h) => {
      h.curve(wear.hair, 0.16, [[0, -1], [0.1, -1.4], [0.35, -1.3], [0.2, -1.12]]);
    } : undefined,
  }), 0, false, pen.rim / size);
  if (how === 'window') {
    pen.clip((c) => c.rect(x - 1, SILL - 1, 2, 1), draw);
    pen.box(distinct(town.sky, [look.pale, look.ink], 40), x - 0.27, SILL - 0.01, 0.54, 0.05, 0.01);
  } else draw();
  held.forEach((one, i) => {
    drawTin(pen, town, one, k * 2 + i, k === BABY);
    // Fingers in front of the tin
    const [hx, hy] = [one.at[0] + one.way * 0.01 * size, one.at[1] + 0.055 * size];
    for (const d of [-1, 0, 1]) pen.ball(change.skin, hx + d * 0.026 * size, hy + 0.012, 0.016 * size, 0.032 * size, 0, 0.008);
  });
  if (k === PEAS) {
    const [px, py] = polar(-0.1 * town.size, held[0].turn, ...held[0].at);
    for (const [dx, dy] of [[-0.02, 0.06], [0.05, 0.14], [-0.05, 0.22], [0.03, 0.33], [-0.09, 0.42], [0.09, 0.5], [-0.02, 0.62], [0.12, 0.87], [-0.15, 0.87], [-0.04, 0.9]]) pen.ball(near(look, 120, 0.56), px + dx, py + dy, 0.026, 0.026, 0, 0.008);
  }
}

// scheme-mode: semantic — sky, street and houses are tints of the palette; strings, tins and clothes take it in full
export const tinCanTelephones: PatternGenerator = {
  name: 'tin-can-telephones',
  displayName: 'Tin Can Telephones',
  description:
    'The whole block talks through tins on strings: a joke travels from house to house and gets longer, a baby has the best line, birds sit on the news, two strings are in a knot so that four hear the recipe, and one tin still has peas in it.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const talks = getParam(options, paramDefs, 'talks');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, hueRoll] = rolls(forkRand(rand), 3);
    const peopleAt = forkPlaces(rand);
    const townAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.375, 84, 0.012);

    const colors = look.brights;
    const down = 2.74;
    const offY = 1.05 + (slideY - 0.5) * 0.3;
    const reach = halfX + 0.1;
    const second = night ? pale : ink;
    for (const row of repeats(offY, down, halfY, 0.8)) {
      const base = offY + row * down;
      const top = base + 0.2 - down;
      const [shift, mirror] = rolls(townAt(row, 0, 5), 2);
      const tint = colors[wrap(row + Math.floor(hueRoll * 9), colors.length)];
      const sky = look.single ? lerpColor(bg, second, 0.05) : lerpColor(bg, tint, night ? 0.12 : 0.24);
      const town: Town = {
        look,
        colors,
        sky,
        size: getParam(options, paramDefs, 'tinSize'),
        slack: getParam(options, paramDefs, 'strings'),
        steel: lerpColor(ink, pale, 0.72),
      };
      pen.flat(sky, -reach, top, reach * 2, down);
      const from = (row + slideX + shift * 0.4) * CELL * 0.41;
      const street = lerpColor(sky, second, night ? 0.18 : 0.14);
      pen.at(0, base, 1, (p) => {
        const cells = repeats(from, CELL, halfX, 2.7).map((i) => ({ i, x: from + i * CELL }));
        for (const { i, x } of cells) p.at(x, 0, 1, (q) => {
          const [a, b, hue] = rolls(townAt(row, i), 3);
          for (const [cx, cy, s] of [[0.75, -2.12, 0.24], [-1.9 + a * 0.2, -2.12 + b * 0.1, 0.2]]) q.at(cx, cy, s, (cloud) => cloud.form(lerpColor(sky, pale, night ? 0.16 : 0.6), cloudTrace, 0));
          // Hills of far houses
          for (let k = 0; k < 9; k++) q.flat(lerpColor(sky, second, 0.08), -2.2 + k * 0.48, -1.5 - wrap(k * 5, 7) * 0.05, 0.44, 1.6);
          tree(q, town, lerpColor(near(look, 130, night ? 0.4 : 0.5), sky, 0.18));
          HOUSES.forEach((_, k) => {
            const color = lerpColor(sky, colors[wrap(k + i * 3 + Math.floor(hue * 7), colors.length)], look.single ? 0.24 : night ? 0.42 : 0.5);
            house(q, town, k, color);
          });
        });
        p.flat(street, -reach - 0.1, -0.03, reach * 2 + 0.2, 0.26);
        p.flat(lerpColor(street, pale, night ? 0.2 : 0.5), -reach - 0.1, -0.05, reach * 2 + 0.2, 0.05);
        for (const j of repeats(shift, 0.42, halfX)) p.flat(lerpColor(street, second, 0.1), shift + j * 0.42, 0.1 + wrap(j, 2) * 0.05, 0.24, 0.025, 0.01);

        for (const { i, x } of cells) p.at(x, 0, 1, (q) => {
          PLACES.forEach((place, k) => place.tins.forEach((tin) => {
            const { end } = tinAt(place, tin, town.size);
            const color = distinct(sky, [colors[wrap(k * 2 + i, colors.length)], ...colors, pale, ink], 100);
            if (tin.to === 'knot') cord(q, color, end, KNOT, town.slack * 0.4);
            else {
              const [other, which, cell = 0] = tin.to;
              // Each string once
              if (cell < 0 || (cell === 0 && other < k)) return;
              const far = tinAt(PLACES[other], PLACES[other].tins[which], town.size).end;
              const [mx, my] = cord(q, color, end, [far[0] + cell * CELL, far[1]], town.slack * (k === 14 ? 0.3 : 1));
              if (cell > 0) for (const [d, s] of [[-0.13, 1], [0.1, 0.8]]) {
                const bird = distinct(sky, [colors[wrap(k + i + (d > 0 ? 1 : 2), colors.length)], ...colors, pale], 90);
                q.at(mx + d, my - 0.005 - Math.abs(d) * 0.05, 0.27 * s, (b) => plumpBird(b, bird, deep(look, bird, 0.25), near(look, 40, 0.6), { mood: d > 0 ? 'closed' : 'smile' }), 0, d > 0, 0.035);
              }
            }
          }));
          // The knot
          const rope = distinct(sky, [near(look, 5, 0.46), ...colors, pale, ink], 100);
          for (const s of [-1, 1]) q.stroke(deep(look, rope, 0.7), 0.04, (c) => c.ellipse(KNOT[0] + s * 0.07, KNOT[1] - 0.03, 0.075, 0.04, s * 0.5, 0, TAU));
          for (const s of [-1, 1]) q.stroke(rope, 0.024, (c) => c.ellipse(KNOT[0] + s * 0.07, KNOT[1] - 0.03, 0.075, 0.04, s * 0.5, 0, TAU));
          q.ball(rope, ...KNOT, 0.045);
        });
        for (const { i, x } of cells) p.at(x, 0, 1, (q) => {
          const own = rolls(peopleAt(i, row, 99), PLACES.length);
          const order = [10, 11, 13, 4, 5, 6, 7, 14, 8, 9, 12, 15, 0, 1, 2, 3];
          for (const k of order) {
            if (PLACES[k].how === 'stand' && PLACES[k].y > -1) q.disc(withAlpha(ink, night ? 0.4 : 0.2), PLACES[k].x, PLACES[k].y + 0.01, 0.16, 0.025);
            talker(q, town, k, outfitOf(look, peopleAt(i, row, k), sky, k * 3 + i));
          }
          // A dog listens too
          q.at(-1.2, 0.03, 0.42, (d) => fourLegs(d, 'dog', coatOf(look, distinct(sky, [near(look, 28, 0.55), pale, ink], 60)), { mood: 'open' }), 0, false, 0.028);
          order.forEach((k) => {
            const place = PLACES[k];
            if (!place.says || own[k] > talks) return;
            const [hx, hy] = headOf(place);
            bubble(q, town, [hx, hy - (place.child ? 0.2 : 0.16) * place.size], place.says);
          });
        });
      }, 0, mirror < 0.5);
    }
    ctx.restore();
  },
};
