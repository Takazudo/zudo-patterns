import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'lampSize', label: 'Lamp Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stems', label: 'Stems', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'visitors', label: 'Visitors', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Lamps ─────────

interface Garden {
  look: Look;
  back: string;
  stem: string;
  leaf: string;
  lead: string;
  glow: string;
  glass: readonly string[];
  lampSize: number;
  /** How far the stems swing out, and how many tendrils they have */
  swing: number;
  people: (k: number) => Rand;
  own: readonly number[];
  /** Light comes first, so that it lies behind everybody */
  glowOnly: boolean;
}

type Shade = 'dome' | 'cone' | 'lily' | 'tulip' | 'cap' | 'globe' | 'rain' | 'poppy';

/** Outline of a shade one unit wide each way. It hangs from zero, a tulip stands on it. */
function traceShade(c: Ctx, kind: Shade) {
  if (kind === 'dome') {
    c.moveTo(-0.14, 0);
    c.bezierCurveTo(-0.72, 0.04, -1, 0.44, -1, 0.86);
    for (let i = 0; i < 5; i++) c.quadraticCurveTo(-0.8 + i * 0.4, 1.06, -0.6 + i * 0.4, 0.86);
    c.bezierCurveTo(1, 0.44, 0.72, 0.04, 0.14, 0);
  } else if (kind === 'cone') {
    c.moveTo(-0.2, 0);
    c.quadraticCurveTo(-0.4, 0.44, -1.04, 0.8);
    c.quadraticCurveTo(0, 1.02, 1.04, 0.8);
    c.quadraticCurveTo(0.4, 0.44, 0.2, 0);
  } else if (kind === 'lily') {
    c.moveTo(-0.12, 0);
    c.bezierCurveTo(-0.5, 0.1, -0.46, 0.7, -0.94, 0.98);
    c.quadraticCurveTo(-0.6, 1.2, -0.36, 0.98);
    c.quadraticCurveTo(-0.2, 1.36, 0, 1.4);
    c.quadraticCurveTo(0.2, 1.36, 0.36, 0.98);
    c.quadraticCurveTo(0.6, 1.2, 0.94, 0.98);
    c.bezierCurveTo(0.46, 0.7, 0.5, 0.1, 0.12, 0);
  } else if (kind === 'tulip') {
    c.moveTo(-0.14, 0);
    c.bezierCurveTo(-0.92, -0.14, -0.72, -0.86, -0.86, -1.2);
    c.quadraticCurveTo(-0.5, -1.16, -0.34, -0.92);
    c.quadraticCurveTo(-0.16, -1.26, 0, -1.36);
    c.quadraticCurveTo(0.16, -1.26, 0.34, -0.92);
    c.quadraticCurveTo(0.5, -1.16, 0.86, -1.2);
    c.bezierCurveTo(0.72, -0.86, 0.92, -0.14, 0.14, 0);
  } else if (kind === 'cap') {
    c.moveTo(-0.1, 0);
    c.bezierCurveTo(-0.9, -0.02, -1.2, 0.36, -1.18, 0.56);
    c.quadraticCurveTo(0, 0.74, 1.18, 0.56);
    c.bezierCurveTo(1.2, 0.36, 0.9, -0.02, 0.1, 0);
  } else if (kind === 'globe') c.ellipse(0, 0.7, 0.7, 0.72, 0, 0, TAU);
  else if (kind === 'rain') {
    c.moveTo(-0.12, 0);
    c.bezierCurveTo(-0.8, 0, -0.98, 0.4, -0.94, 0.84);
    for (const [i, y] of [1.2, 0.98, 1.36, 1.1, 1.3, 0.94, 1.16].entries()) {
      const x = -0.94 + i * 0.2686;
      c.lineTo(x, y - 0.1);
      c.quadraticCurveTo(x + 0.134, y + 0.12, x + 0.2686, y - 0.1);
    }
    c.lineTo(0.94, 0.84);
    c.bezierCurveTo(0.98, 0.4, 0.8, 0, 0.12, 0);
  } else {
    c.moveTo(-0.1, 0);
    c.bezierCurveTo(-0.6, -0.1, -1.24, 0.3, -1.1, 0.78);
    c.quadraticCurveTo(-0.84, 1.08, -0.5, 0.8);
    c.quadraticCurveTo(-0.24, 1.16, 0, 0.86);
    c.quadraticCurveTo(0.24, 1.16, 0.5, 0.8);
    c.quadraticCurveTo(0.84, 1.08, 1.1, 0.78);
    c.bezierCurveTo(1.24, 0.3, 0.6, -0.1, 0.1, 0);
  }
  c.closePath();
}

const centre = (kind: Shade) => (kind === 'tulip' ? -0.66 : kind === 'cap' ? 0.34 : kind === 'globe' ? 0.7 : 0.55);

/** Two clear steps of light around a shade */
function drawGlow(pen: Pen, { look, glow }: Garden, kind: Shade) {
  const y = centre(kind);
  pen.disc(withAlpha(glow, look.night ? 0.13 : 0.3), 0, y, 1.86, 1.76);
  pen.disc(withAlpha(glow, look.night ? 0.2 : 0.42), 0, y, 1.44, 1.32);
}

/** Leaded glass: ribs from the top, bands around, and flowers or eyes between them */
function drawShade(pen: Pen, { look, lead, glow, glass }: Garden, kind: Shade, pickRoll: number, art: number) {
  const n = glass.length;
  const at = Math.floor(pickRoll * n);
  const [a, b, d] = [glass[at % n], glass[(at + 1) % n], glass[(at + 2) % n]];
  const trace = (c: Ctx) => traceShade(c, kind);
  const up = kind === 'tulip' ? -1 : 1;
  pen.form(a, trace, 0.09, lead);
  pen.clip(trace, () => {
    const low = kind === 'cap' ? 0.62 : kind === 'cone' ? 0.86 : 1;
    // Panels
    const ribs = kind === 'globe' ? 6 : 8;
    for (let i = 0; i < ribs; i += 2) pen.form(light(look, a, 0.34), (c) => {
      const [x0, x1] = [-1.3 + (i / ribs) * 2.6, -1.3 + ((i + 1) / ribs) * 2.6];
      c.moveTo(0, -0.1 * up);
      c.quadraticCurveTo(x0 * 0.9, 0.2 * up, x0, 1.5 * up);
      c.lineTo(x1, 1.5 * up);
      c.quadraticCurveTo(x1 * 0.9, 0.2 * up, 0, -0.1 * up);
    }, 0);
    pen.disc(withAlpha(glow, 0.62), 0, low * 0.62 * up, 0.5, 0.36);
    // A band around the lower edge
    pen.stroke(b, 0.3, (c) => {
      c.moveTo(-1.3, low * 0.66 * up);
      c.quadraticCurveTo(0, low * 0.98 * up, 1.3, low * 0.66 * up);
    });
    for (let i = 0; i < ribs + 1; i++) {
      const x = -1.3 + (i / ribs) * 2.6;
      pen.stroke(lead, 0.05, (c) => {
        c.moveTo(0, -0.1 * up);
        c.quadraticCurveTo(x * 0.9, 0.2 * up, x, 1.5 * up);
      });
    }
    for (const k of [0.5, 0.82]) pen.stroke(lead, 0.05, (c) => {
      c.moveTo(-1.3, low * k * up);
      c.quadraticCurveTo(0, low * (k + 0.32) * up, 1.3, low * k * up);
    });
    // Flowers, eyes or drops in the glass
    for (let i = 0; i < 5; i++) {
      const x = -0.8 + i * 0.4;
      const y = (low * 0.66 + 0.16 * (1 - (x / 1.3) ** 2)) * up;
      if (art < 0.34) {
        pen.ball(d, x, y, 0.15, 0.15, 0, 0.045);
        pen.disc(glow, x, y, 0.065);
      } else if (art < 0.67) {
        pen.ball(d, x, y, 0.09, 0.2, i % 2 ? 0.5 : -0.5, 0.045);
      } else {
        for (const k of [-1, 1]) pen.ball(d, x + k * 0.07, y, 0.1, 0.13, k * 0.4, 0.04);
      }
    }
    if (kind !== 'cap') for (const x of [-0.36, 0.36]) pen.ball(d, x, 0.34 * up, 0.1, 0.17, x, 0.045);
  });
  if (kind === 'cone' || kind === 'cap') for (let i = 0; i < 9; i++) {
    const x = -0.88 + i * 0.22;
    pen.ball(i % 2 ? b : glow, x * (kind === 'cap' ? 1.2 : 1), (kind === 'cap' ? 0.7 : 0.95) - x * x * 0.1, 0.055, 0.09, 0, 0.035);
  }
  // The metal cap
  pen.form(lead, (c) => c.ellipse(0, 0, 0.2, 0.12, 0, 0, TAU), 0);
}

/** A tendril that rolls up at its end */
function tendril(pen: Pen, color: string, x: number, y: number, size: number, way: number, width: number) {
  pen.stroke(color, width, (c) => {
    c.moveTo(x, y);
    c.bezierCurveTo(x + way * size * 0.5, y - size * 0.1, x + way * size * 1.3, y - size * 0.4, x + way * size * 1.1, y - size * 0.95);
    c.bezierCurveTo(x + way * size * 0.96, y - size * 1.34, x + way * size * 0.42, y - size * 1.2, x + way * size * 0.54, y - size * 0.86);
    c.quadraticCurveTo(x + way * size * 0.64, y - size * 0.66, x + way * size * 0.84, y - size * 0.82);
  });
}

/** A long leaf that turns over once */
function whipLeaf(pen: Pen, color: string, x: number, y: number, long: number, way: number) {
  pen.form(color, (c) => {
    c.moveTo(x, y);
    c.bezierCurveTo(x + way * long * 0.1, y - long * 0.7, x + way * long * 0.5, y - long * 1.05, x + way * long * 0.98, y - long * 0.62);
    c.bezierCurveTo(x + way * long * 0.6, y - long * 0.8, x + way * long * 0.36, y - long * 0.4, x, y);
  });
  pen.stroke(deep(pen.look, color, 0.36), 0.012, (c) => {
    c.moveTo(x, y);
    c.bezierCurveTo(x + way * long * 0.18, y - long * 0.6, x + way * long * 0.5, y - long * 0.9, x + way * long * 0.8, y - long * 0.7);
  });
}

function dragonfly(pen: Pen, garden: Garden, x: number, y: number, size: number, turn: number, color: string) {
  const { look, glowOnly } = garden;
  if (glowOnly) return;
  pen.at(x, y, size, (p) => {
    for (const k of [-1, 1]) for (const [a, long] of [[-0.3, 0.92], [0.24, 0.8]]) p.ball(withAlpha(lerpColor(color, look.pale, 0.72), 0.94), k * long * 0.56, a * 0.9 - 0.06, long * 0.52, 0.13, k * a * 0.8, 0.045);
    p.limb(color, [[0, -0.24], [0.02, 0.5], [0, 1.0]], [0.09, 0.05, 0.035], 0.05);
    for (const t of [0.24, 0.46, 0.68]) p.line(look.pale, 0.05, [-0.06, t], [0.07, t]);
    p.ball(color, 0, -0.34, 0.14, 0.12, 0, 0.05);
    for (const k of [-1, 1]) p.disc(look.ink, k * 0.09, -0.38, 0.055);
  }, turn);
}

interface LampPlan {
  kind: Shade;
  high: number;
  /** Where the shade hangs, from the foot */
  lean: number;
  size: number;
  roll: number;
  art: number;
  buds?: number;
  /** Leaves at the foot */
  leaves?: boolean;
}

/** Its light is drawn first, the lamp itself in the second round */
function lamp(pen: Pen, garden: Garden, x: number, plan: LampPlan): Dot {
  const { stem, leaf, glow, lampSize, swing } = garden;
  const { kind, high, lean, size, roll, art, buds = 0, leaves = true } = plan;
  const s = size * lampSize;
  const way = lean < 0 ? -1 : 1;
  const stands = kind === 'tulip';
  const reach = lean * (0.6 + swing * 0.6);
  const tip: Dot = [x + reach, stands ? -high + 1.2 * s : -high];
  const path: Dot[] = stands
    ? [[x, 0], [x - way * 0.13 * swing, tip[1] * 0.3], [x + reach + way * 0.1 * swing, tip[1] * 0.72], tip]
    : [[x, 0], [x - way * 0.2 * swing, -high * 0.42], [x + reach * 0.1, -high * 0.9], [x + reach * 0.62, -high - 0.13], [x + reach * 1.02, -high - 0.07], tip];
  if (garden.glowOnly) {
    pen.at(tip[0], tip[1], s, (p) => drawGlow(p, garden, kind));
    pen.disc(withAlpha(glow, garden.look.night ? 0.22 : 0.44), tip[0], 0.02, 1.2 * s, 0.05);
    return tip;
  }
  if (leaves) {
    whipLeaf(pen, deep(pen.look, leaf, 0.2), x, 0.02, 0.4 + swing * 0.1, -way);
    whipLeaf(pen, leaf, x, 0.02, 0.3, way);
  }
  pen.limb(stem, path, stands ? [0.034, 0.026, 0.022, 0.02] : [0.034, 0.028, 0.024, 0.02, 0.018, 0.016], 0.016);
  const mid = path[1];
  tendril(pen, stem, mid[0], mid[1], 0.17 * (0.6 + swing * 0.7), -way, 0.022);
  if (swing > 0.5) tendril(pen, stem, x + reach * 0.02, -high * 0.76, 0.13 * (0.5 + swing * 0.7), -way, 0.018);
  for (let i = 0; i < buds; i++) {
    const t = 0.24 + i * 0.2;
    const [bx, by] = [mid[0] + way * (0.2 + (i % 2) * 0.08), -high * (t + 0.14)];
    pen.curve(stem, 0.02, [[mid[0] + way * 0.02 * i, -high * t], [bx - way * 0.04, by - 0.02], [bx, by + 0.02]]);
    pen.at(bx, by, 0.1, (p) => {
      p.blob(garden.glass[(i + Math.floor(roll * 9)) % garden.glass.length], [[0, 0], [0.42, 0.4], [0.3, 0.9], [0, 1.24], [-0.3, 0.9], [-0.42, 0.4]], 0.12);
      p.blob(leaf, [[0, -0.1], [0.5, 0.2], [0.34, 0.62], [0, 0.36], [-0.34, 0.62], [-0.5, 0.2]], 0.1);
    }, 0.15 * way);
  }
  pen.at(tip[0], tip[1], s, (p) => drawShade(p, garden, kind, roll, art), way * 0.06);
  return tip;
}

// ── Visitors ─────────

/** Long hair and a long scarf that swing out behind */
function flow(pen: Pen, color: string, from: Dot, long: number, way: number, strands: number) {
  for (let i = strands - 1; i >= 0; i--) {
    const k = i - (strands - 1) / 2;
    pen.limb(i % 2 ? light(pen.look, color, 0.12) : color, [from, [from[0] + way * long * 0.22, from[1] + 0.12 + k * 0.05], [from[0] + way * long * 0.55, from[1] + 0.05 + k * 0.1], [from[0] + way * long * 0.86, from[1] + 0.17 + k * 0.1], [from[0] + way * long, from[1] + 0.06 + k * 0.13]], [0.06, 0.055, 0.042, 0.03, 0.006], 0.012);
  }
}

const KINDS: readonly Shade[] = ['dome', 'lily', 'cone', 'poppy', 'cap', 'rain', 'globe', 'tulip'];

interface Scene {
  wide: number;
  draw: (pen: Pen, garden: Garden, lit: (k: number) => LampPlan, dressed: (k: number) => Wear, guest: boolean) => void;
}

const SCENES: readonly Scene[] = [
  { wide: 1.02, draw: (pen, g, lit, dressed, guest) => { // She waters a lamp
    lamp(pen, g, 0.36, { ...lit(0), high: 0.98, lean: -0.1, size: 0.25, buds: 2 });
    if (!guest) return;
    const wear = { ...dressed(0), cut: 'dress' as const, style: 0, beard: 0, child: false };
    const can = g.glass[1 % g.glass.length];
    pen.at(-0.22, 0, 1, (p) => {
      flow(p, wear.hair, [-0.03, -0.93], 0.5, -1, 4);
      drawPerson(p, wear, posed({ hands: [[0.12, -0.6], [0.21, -0.55]], face: 0.6, nod: 0.12, arms: [-1, -1], feet: [[-0.07, 0], [0.09, 0]] }), { mood: 'closed', held: [null, (h) => {
        h.arc(deep(g.look, can, 0.3), 0.018, 0.01, 0.0, 0.07, Math.PI, TAU);
        h.limb(can, [[0.05, 0.08], [0.2, -0.02]], [0.02, 0.014], 0.01);
        h.box(can, -0.075, 0, 0.16, 0.13, [0.02, 0.02, 0.04, 0.04], 0.012);
        const water = near(g.look, 205, 0.76);
        for (const k of [0, 1, 2]) h.curve(water, 0.014, [[0.21, -0.02 + k * 0.01], [0.27 + k * 0.03, 0.02], [0.3 + k * 0.04, 0.16 + k * 0.02]]);
        for (const k of [0, 1, 2]) h.disc(water, 0.3 + k * 0.045, 0.24 + k * 0.03, 0.012, 0.02);
      }] });
    });
  } },
  { wide: 1.0, draw: (pen, g, lit, _, guest) => { // The frog reads below the green one
    const green = { ...g, glass: [g.look.single ? g.glass[0] : near(g.look, 135, 0.56), ...g.glass.slice(1)] };
    lamp(pen, green, -0.36, { ...lit(0), kind: 'dome', high: 0.98, lean: 0.38, size: 0.3, roll: 0 });
    if (!guest) return;
    const coat = coatOf(g.look, distinct(g.back, [near(g.look, 110, 0.62), near(g.look, 110, 0.82), near(g.look, 60, 0.8), g.look.pale], 50));
    const cap = near(g.look, 8, 0.52);
    pen.at(0.12, 0, 1, (p) => {
      p.box(g.look.pale, -0.05, -0.16, 0.1, 0.16, 0.02);
      p.form(cap, (c) => {
        c.moveTo(-0.2, -0.14);
        c.bezierCurveTo(-0.2, -0.28, 0.2, -0.28, 0.2, -0.14);
        c.closePath();
      });
      for (const x of [-0.1, 0.02, 0.12]) p.disc(g.look.pale, x, -0.19, 0.02, 0.014);
      for (const k of [-1, 1]) p.limb(coat.fur, [[k * 0.09, -0.28], [k * 0.19, -0.25], [k * 0.12, -0.08]], [0.045, 0.035, 0.024]);
      for (const k of [-1, 1]) p.ball(coat.fur, k * 0.15, -0.06, 0.055, 0.022);
      p.blob(coat.fur, [[0, -0.5], [0.12, -0.42], [0.14, -0.28], [0, -0.22], [-0.14, -0.28], [-0.12, -0.42]]);
      p.disc(coat.soft, 0, -0.34, 0.08, 0.1);
      p.at(0, -0.54, 0.145, (h) => drawBeast(h, 'frog', coat, 0, 'closed'), 0, false, 0.1);
      const cover = g.glass[2 % g.glass.length];
      for (const k of [-1, 1]) {
        p.poly(cover, [[0, -0.29], [k * 0.14, -0.33], [k * 0.14, -0.19], [0, -0.15]]);
        p.limb(coat.fur, [[k * 0.12, -0.4], [k * 0.19, -0.32], [k * 0.13, -0.25]], [0.03, 0.026, 0.024]);
      }
    });
  } },
  { wide: 1.12, draw: (pen, g, lit, dressed, guest) => { // A light for the table
    lamp(pen, g, 0.44, { ...lit(0), kind: 'globe', high: 1.08, lean: -0.2, size: 0.21, buds: 1 });
    if (!guest) return;
    const wear = { ...dressed(0), cut: 'trousers' as const, child: false };
    const wood = distinct(g.back, [near(g.look, 35, 0.66), g.look.pale], 50);
    for (const k of [-1, 1]) pen.limb(wood, [[-0.18 + k * 0.13, 0], [-0.15 + k * 0.09, -0.72]], [0.018, 0.015], 0.01);
    for (const y of [-0.12, -0.27, -0.42, -0.57]) pen.limb(wood, [[-0.3 - y * 0.05, y], [-0.05 + y * 0.03, y]], [0.013, 0.013], 0.01);
    pen.at(-0.16, -0.3, 0.86, (p) => drawPerson(p, wear, posed({ hands: [[0.24, -0.66], [0.27, -0.78]], face: 0.7, arms: [1, 1], feet: [[-0.05, 0], [0.06, -0.14]], legs: [-1, -1], nod: -0.08 }), { mood: 'smile', hat: (h) => {
      h.ball(near(g.look, 45, 0.76), 0, -0.55, 1.6, 0.32, -0.08, 0.1);
      h.form(near(g.look, 45, 0.76), (c) => c.ellipse(0, -0.6, 0.86, 0.78, -0.08, Math.PI, TAU), 0.1);
    }, held: [null, (h) => { // Garden scissors
      for (const k of [-1, 1]) {
        h.line(g.look.ink, 0.034, [0, k * 0.01], [0.13, -0.05 - k * 0.04]);
        h.line(g.look.pale, 0.018, [0.02, k * 0.008], [0.13, -0.05 - k * 0.04]);
        h.line(near(g.look, 5, 0.5), 0.026, [0, 0], [-0.07, 0.03 + k * 0.03]);
      }
    }] }));
    // The basket with what is cut already
    pen.at(-0.42, 0, 0.17, (b) => {
      b.ball(g.glow, -0.3, -0.86, 0.4, 0.42, 0, 0.08);
      b.ball(g.glass[0], 0.34, -0.8, 0.36, 0.4, 0, 0.08);
      b.box(wood, -0.7, -0.66, 1.4, 0.66, [0.05, 0.05, 0.3, 0.3], 0.08);
      for (const y of [-0.44, -0.22]) b.line(deep(g.look, wood, 0.4), 0.06, [-0.66, y], [0.66, y]);
    });
  } },
  { wide: 1.06, draw: (pen, g, lit, _, guest) => { // The moth asks for a dance
    const tip = lamp(pen, g, -0.3, { ...lit(0), kind: 'poppy', high: 0.94, lean: -0.05, size: 0.25 });
    if (!guest) return;
    const wing = distinct(g.back, [g.glass[2 % g.glass.length], g.look.pale], 80);
    const body = distinct(wing, [g.look.pale, g.look.ink], 80);
    pen.at(0.26, -0.42, 1, (p) => {
      for (const k of [-1, 1]) {
        p.blob(deep(g.look, wing, 0.14), [[0, 0.02], [k * 0.2, 0.06], [k * 0.3, 0.26], [k * 0.16, 0.36], [k * 0.03, 0.16]]);
        p.blob(wing, [[0, -0.1], [k * 0.2, -0.3], [k * 0.42, -0.3], [k * 0.4, -0.02], [k * 0.18, 0.12], [0, 0.06]]);
        p.ball(g.glow, k * 0.27, -0.13, 0.066, 0.066);
        p.disc(g.look.ink, k * 0.27, -0.13, 0.03);
        p.curve(g.lead, 0.014, [[k * 0.06, 0.03], [k * 0.22, 0.0], [k * 0.38, -0.05]]);
        p.curve(body, 0.022, [[k * 0.03, -0.32], [k * 0.08, -0.44], [k * 0.16, -0.46]]);
        p.limb(g.look.ink, [[k * 0.03, 0.14], [k * 0.05, 0.3], [k * 0.07, 0.41]], [0.014, 0.012, 0.012], 0);
      }
      p.limb(body, [[0, -0.14], [0, 0.06], [0, 0.2]], [0.06, 0.066, 0.03]);
      for (const y of [0.0, 0.07]) p.line(deep(g.look, body, 0.4), 0.018, [-0.05, y], [0.05, y]);
      const coat = { skin: lerpColor(body, g.look.pale, 0.2), hair: body, style: 6, beard: 0, specs: false };
      p.at(0, -0.26, 0.088, (h) => drawHead(h, coat, -0.5, false, 'smile'), -0.1, false, 0.12);
      // One hand to the lamp, one on the heart
      p.limb(body, [[-0.05, -0.12], [-0.2, -0.05], [-0.34, -0.12]], [0.018, 0.016, 0.018], 0.01);
      p.limb(body, [[0.05, -0.1], [0.1, -0.02], [0.02, -0.04]], [0.018, 0.016, 0.018], 0.01);
    }, 0.08);
    tendril(pen, g.stem, -0.26, -0.44, 0.2, 1, 0.024);
    for (const [i, y] of [-0.1, 0.02].entries()) pen.arc(withAlpha(g.look.pale, 0.8), 0.014, tip[0], tip[1] + 0.12 + y, 0.36 + i * 0.04, -0.2, 0.3);
  } },
  { wide: 1.0, draw: (pen, g, lit) => { // A tall one with dragonflies
    lamp(pen, g, 0.1, { ...lit(1), high: 0.7, lean: -0.36, size: 0.18, leaves: false });
    const tip = lamp(pen, g, 0.12, { ...lit(0), kind: 'cone', high: 1.12, lean: 0.12, size: 0.3 });
    dragonfly(pen, g, tip[0] + 0.12, tip[1] + 0.12, 0.17, 0.5, g.glass[1 % g.glass.length]);
    dragonfly(pen, g, tip[0] - 0.4, tip[1] - 0.02, 0.12, -0.7, g.glass[0]);
  } },
  { wide: 1.06, draw: (pen, g, lit, dressed, guest) => { // It smells of light
    lamp(pen, g, -0.34, { ...lit(0), kind: 'lily', high: 0.86, lean: 0.24, size: 0.23 });
    if (!guest) return;
    const wear = { ...dressed(0), cut: 'dress' as const, style: 0, beard: 0, child: false };
    pen.at(0.28, 0, 1, (p) => {
      flow(p, wear.hair, [-0.03, -0.92], 0.5, -1, 4);
      drawPerson(p, wear, posed({ hands: [[-0.08, -0.52], [0.2, -0.72]], neck: [0.06, -0.78], face: 0.7, nod: 0.3, arms: [1, 1], feet: [[-0.08, 0], [0.07, 0]] }), { mood: 'closed' });
    }, 0, true);
  } },
  { wide: 1.08, draw: (pen, g, lit, _, guest) => { // The cat counts moths
    lamp(pen, g, 0.38, { ...lit(1), kind: 'cap', high: 0.62, lean: -0.1, size: 0.2, leaves: false });
    lamp(pen, g, -0.2, { ...lit(0), kind: 'rain', high: 1.1, lean: 0.24, size: 0.27 });
    if (!guest) return;
    const coat = coatOf(g.look, distinct(g.back, [lerpColor(g.look.ink, g.look.pale, 0.16), near(g.look, 28, 0.62), g.look.pale], 60));
    pen.at(-0.3, 0, 0.52, (p) => sitCat(p, coat, 0.4, 'smile'), 0, false, 0.022);
    for (const [x, y] of [[-0.42, -0.72], [-0.3, -0.9], [0.52, -0.84]]) for (const k of [-1, 1]) pen.ball(g.look.pale, x + k * 0.032, y, 0.036, 0.024, k * -0.6, 0.008);
  } },
  { wide: 1.02, draw: (pen, g, lit, _, guest) => { // A snail has moved into a shade
    lamp(pen, g, 0.3, { ...lit(0), kind: 'tulip', high: 1.0, lean: 0.06, size: 0.24, buds: 1 });
    if (!guest) return;
    const skin = distinct(g.back, [near(g.look, 38, 0.76), g.look.pale], 60);
    pen.at(-0.2, 0, 1, (p) => {
      p.limb(skin, [[-0.34, -0.03], [0, -0.04], [0.24, -0.08], [0.32, -0.24], [0.33, -0.36]], [0.012, 0.045, 0.06, 0.05, 0.05]);
      for (const k of [0, 0.07]) {
        p.limb(skin, [[0.31 + k, -0.38], [0.32 + k * 1.6, -0.48]], [0.014, 0.012], 0.01);
        p.ball(g.look.ink, 0.32 + k * 1.6, -0.5, 0.02, 0.02, 0, 0);
      }
      p.arc(g.look.ink, 0.013, 0.36, -0.36, 0.03, 0.2, Math.PI - 0.5);
      p.at(0, -0.37, 0.34, (h) => drawShade(h, g, 'dome', g.own[3], 0.2), -0.08, false, 0.03);
    });
  } },
  { wide: 1.08, draw: (pen, g, lit, dressed, guest) => { // He is not sure it is a flower
    lamp(pen, g, 0.34, { ...lit(0), high: 0.84, lean: -0.1, size: 0.25, buds: 1 });
    if (!guest) return;
    const wear = { ...dressed(0), cut: 'coat' as const, style: 6, beard: 2, child: false, specs: true, hair: distinct(g.back, [lerpColor(g.look.ink, g.look.pale, 0.86), g.look.ink], 50) };
    pen.at(-0.26, 0, 1, (p) => {
      drawPerson(p, wear, posed({ hands: [[-0.1, -0.5], [0.2, -0.74]], neck: [0.05, -0.78], face: 0.7, arms: [1, 1], nod: 0.1 }), { mood: 'open', held: [null, (h) => {
        h.limb(near(g.look, 25, 0.4), [[0, 0.05], [0.03, -0.03]], [0.014, 0.01], 0.008);
        h.form(withAlpha(near(g.look, 200, 0.8), 0.6), (c) => c.arc(0.06, -0.1, 0.075, 0, TAU), 0.024, g.lead);
      }] });
      dragonfly(p, g, -0.03, -1.08, 0.13, 1.1, g.glass[0]);
    });
  } },
];

// scheme-mode: semantic — a garden at dusk in the palette's green, glass in all its colours
export const nouveauLampGarden: PatternGenerator = {
  name: 'nouveau-lamp-garden',
  displayName: 'Nouveau Lamp Garden',
  description:
    'The lamps of an elegant old house have grown into a garden: leaded shades bloom on whiplash stems, dragonflies rest on the glass, a lady waters a lamp, a frog reads below the green one, and the gardener cuts a light for the table.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const lampSize = getParam(options, paramDefs, 'lampSize');
    const swing = getParam(options, paramDefs, 'stems');
    const visitors = getParam(options, paramDefs, 'visitors');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideY, hueRoll] = rolls(forkRand(rand), 2);
    const order = mixed(SCENES, forkRand(rand));
    const peopleAt = forkPlaces(rand);
    const plantAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.44, 92, 0.013);

    const colors = look.brights;
    const down = 1.34;
    const offY = 0.46 + (slideY - 0.5) * 0.5;
    const dusk = look.single ? lerpColor(bg, night ? pale : colors[0], night ? 0.1 : 0.5) : lerpColor(toned(look, nearestHue(colors, hueRoll < 0.5 ? 165 : 215), night ? 0.2 : 0.42), bg, night ? 0.3 : 0.22);
    const glow = look.single ? pale : lerpColor(near(look, 48, 0.9), pale, 0.3);
    const lead = deep(look, dusk, 0.75);
    const glass = (look.single ? [toned(look, colors[0], 0.8), toned(look, colors[0], 0.5), toned(look, colors[0], 0.66)] : [...colors.map((color) => toned(look, color, night ? 0.72 : 0.66)), toned(look, nearestHue(colors, 45), 0.8)]).map((color) => distinct(dusk, [color, pale], 40));
    const leaf = distinct(dusk, [look.single ? toned(look, colors[0], night ? 0.5 : 0.76) : near(look, 130, night ? 0.44 : 0.62), near(look, 130, 0.3), pale], 34);
    const stem = distinct(dusk, [look.single ? pale : lerpColor(near(look, 42, 0.62), pale, 0.1), pale], 70);
    const reach = halfX + 0.1;
    for (const row of repeats(offY, down, halfY)) {
      const base = offY + row * down;
      const back = lerpColor(dusk, wrap(row, 2) ? ink : pale, night ? 0.05 : 0.08);
      pen.flat(back, -reach, base + 0.13 - down, reach * 2, down);
      // Whiplash lines on the evening air
      const shift = rolls(plantAt(row, 0, 9), 1)[0] * 2;
      const quiet = lerpColor(back, night ? pale : ink, night ? 0.09 : 0.12);
      for (const i of repeats(shift, 1.5, halfX)) for (const way of [-1, 1]) {
        const x = shift + i * 1.5;
        pen.stroke(quiet, 0.03, (c) => {
          c.moveTo(x, base);
          c.bezierCurveTo(x + way * 0.1, base - 0.5, x + way * 0.7, base - 0.5, x + way * 0.66, base - 0.86);
          c.bezierCurveTo(x + way * 0.62, base - 1.14, x + way * 0.3, base - 1.08, x + way * 0.36, base - 0.86);
          c.quadraticCurveTo(x + way * 0.42, base - 0.72, x + way * 0.52, base - 0.82);
        });
        for (const [px, py, t] of [[0.2, -0.42, 0.5], [0.52, -0.56, 0.9]]) pen.disc(quiet, x + way * px, base + py, 0.12, 0.045, -way * t);
      }
      const from = shift * 2.3 + row * 2.9;
      for (const glowOnly of [true, false]) for (const { item, x, index } of chain(order.map((scene) => ({ ...scene, wide: scene.wide * 0.94 })), from, halfX, 0.9)) {
        const own = rolls(plantAt(index, row), 6);
        const garden: Garden = { look, back, stem, leaf, lead, glow, glass, lampSize, swing, people: (k) => peopleAt(index, row, k), own, glowOnly };
        const lit = (k: number): LampPlan => {
          const [kind, high, roll, art] = rolls(peopleAt(index, row, 20 + k), 4);
          return { kind: KINDS[wrap(index * 3 + k + Math.floor(kind * 2), 7)], high: 0.9 + high * 0.2, lean: 0.2, size: 0.26, roll: wrap(roll + index * 0.382, 1), art };
        };
        const robes = colors.map((color) => toned(look, color, night ? 0.7 : 0.72));
        pen.at(x, base, 1, (p) => item.draw(p, garden, lit, (k) => wearOf(look, garden.people(k), back, robes), !glowOnly && own[0] < visitors), 0, own[1] < 0.5);
      }
      // A bed of leaves and small flowers in front
      const bed = lerpColor(dusk, ink, night ? 0.3 : 0.34);
      pen.form(bed, (c) => {
        c.moveTo(-reach, base + 0.2);
        c.lineTo(-reach, base + 0.03);
        for (const i of repeats(shift, 0.36, halfX, 0.8)) c.quadraticCurveTo(shift + (i + 0.5) * 0.36, base - 0.01 + wrap(i, 2) * 0.06, shift + (i + 1) * 0.36, base + 0.04);
        c.lineTo(reach + 0.8, base + 0.2);
        c.closePath();
      }, 0);
      for (const i of repeats(shift, 0.36, halfX)) {
        const [a, b, k] = rolls(plantAt(row, i, 5), 3);
        const x = shift + (i + a) * 0.36;
        whipLeaf(pen, lerpColor(leaf, bed, 0.3), x, base + 0.15, 0.13 + b * 0.05, a < 0.5 ? -1 : 1);
        if (k < 0.5) {
          const tone = glass[Math.floor(b * glass.length)];
          for (let j = 0; j < 5; j++) pen.disc(tone, ...polar(0.024, j * 1.257, x + 0.09, base + 0.07), 0.018);
          pen.disc(glow, x + 0.09, base + 0.07, 0.014);
        }
      }
    }
    ctx.restore();
  },
};
