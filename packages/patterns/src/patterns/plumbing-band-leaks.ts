import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pipeSize', label: 'Pipe Size', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'leaks', label: 'Leaks', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'band', label: 'Band', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Pipes ─────────

/** A pipe through these corners, with bends, shine and shade */
function tube(pen: Pen, color: string, wide: number, points: readonly Dot[], bend = wide * 1.1) {
  const { ctx, look } = pen;
  const run = (dx: number, dy: number) => (c: Ctx) => {
    points.forEach(([x, y], i) => {
      if (i === 0) c.moveTo(x + dx, y + dy);
      else if (i === points.length - 1) c.lineTo(x + dx, y + dy);
      else c.arcTo(x + dx, y + dy, points[i + 1][0] + dx, points[i + 1][1] + dy, bend);
    });
  };
  const layer = (tone: string, width: number, off: number) => {
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = pen.flatColor ?? tone;
    ctx.lineWidth = width;
    ctx.beginPath();
    run(off, off)(ctx);
    ctx.stroke();
  };
  layer(deep(look, color, 0.74), wide + Math.max(pen.rim, 1.2 / pen.pixel), 0);
  layer(deep(look, color, 0.24), wide, 0);
  layer(color, wide * 0.72, -wide * 0.13);
  layer(light(look, color, 0.6), wide * 0.14, -wide * 0.26);
}

/** The ring where two pipes meet */
function collar(pen: Pen, color: string, x: number, y: number, wide: number, upright: boolean) {
  pen.at(x, y, wide, (p) => {
    p.box(color, -0.26, -0.72, 0.52, 1.44, 0.1);
    p.flat(light(p.look, color, 0.5), -0.18, -0.5, 0.36, 0.18, 0.08);
    p.flat(deep(p.look, color, 0.3), -0.18, 0.36, 0.36, 0.2, 0.08);
  }, upright ? Math.PI / 2 : 0, false, pen.rim / wide);
}

/** A wheel to turn the water off, that nobody has turned */
function valve(pen: Pen, x: number, y: number, r: number, color: string, metal: string, turn: number) {
  pen.at(x, y, r, (p) => {
    const ring = (c: Ctx) => {
      for (let i = 0; i <= 48; i++) c.lineTo(...polar(0.94 + Math.cos(i * 1.047) * 0.08, (i / 48) * TAU));
      c.closePath();
      c.moveTo(0.66, 0);
      c.arc(0, 0, 0.66, 0, TAU, true);
    };
    for (let i = 0; i < 5; i++) p.limb(color, [[0, 0], polar(0.78, i * 1.257)], [0.12, 0.09]);
    p.form(color, ring);
    p.ball(metal, 0, 0, 0.24);
  }, turn, false, pen.rim / r);
}

/** A clock for the pressure, without numbers */
function gauge(pen: Pen, x: number, y: number, r: number, metal: string, hand: string, turn: number) {
  const { look } = pen;
  pen.ball(metal, x, y, r);
  pen.disc(look.pale, x, y, r * 0.78);
  for (let i = 0; i < 7; i++) pen.line(look.ink, r * 0.06, polar(r * 0.52, 2.4 + i * 0.77, x, y), polar(r * 0.68, 2.4 + i * 0.77, x, y));
  pen.limb(hand, [polar(-r * 0.14, turn, x, y), polar(r * 0.56, turn, x, y)], [r * 0.08, r * 0.03], 0);
  pen.disc(look.ink, x, y, r * 0.11);
}

function drop(pen: Pen, color: string, x: number, y: number, r: number) {
  pen.form(color, (c) => {
    c.moveTo(x, y - r * 1.9);
    c.quadraticCurveTo(x + r * 0.2, y - r * 1.1, x + r * 0.82, y - r * 0.5);
    c.arc(x, y, r, -0.6, Math.PI + 0.6);
    c.quadraticCurveTo(x - r * 0.2, y - r * 1.1, x, y - r * 1.9);
  });
  pen.disc(pen.look.pale, x - r * 0.34, y, r * 0.2, r * 0.3);
}

function note(pen: Pen, color: string, x: number, y: number, size: number, turn: number, pair: boolean) {
  pen.at(x, y, size, (p) => {
    p.limb(color, pair ? [[0.24, 0], [0.24, -1]] : [[0.24, 0], [0.24, -1], [0.62, -0.66]], [0.05, 0.05, 0.05]);
    p.ball(color, 0, 0, 0.27, 0.2, -0.35);
    if (pair) {
      p.limb(color, [[0.94, -0.1], [0.94, -1.1]], [0.05, 0.05]);
      p.poly(color, [[0.19, -1.05], [0.99, -1.16], [0.99, -0.94], [0.19, -0.82]]);
      p.ball(color, 0.7, -0.1, 0.27, 0.2, -0.35);
    }
  }, turn, false, pen.rim / size);
}

/** Pots of all sizes: 0 bucket, 1 saucepan, 2 tin bath, 3 flowerpot, 4 cup, 5 jug. Stands at zero. */
function pot(pen: Pen, kind: number, color: string, water: string) {
  const { look } = pen;
  const metal = deep(look, color, 0.3);
  const open = (y: number, rx: number, ry: number) => {
    pen.ball(metal, 0, y, rx, ry);
    pen.disc(water, 0, y + ry * 0.2, rx * 0.84, ry * 0.66);
  };
  if (kind === 0) {
    pen.poly(color, [[-0.17, -0.27], [0.17, -0.27], [0.125, 0], [-0.125, 0]]);
    pen.line(metal, 0.018, [-0.15, -0.15], [0.15, -0.15]);
    pen.arc(metal, 0.016, 0, -0.27, 0.17, 0.15, Math.PI - 0.15);
    open(-0.27, 0.17, 0.045);
  } else if (kind === 1) {
    pen.limb(metal, [[0.15, -0.14], [0.36, -0.18]], [0.02, 0.024]);
    pen.box(color, -0.18, -0.18, 0.36, 0.18, [0, 0, 0.05, 0.05]);
    pen.line(light(look, color, 0.5), 0.02, [-0.13, -0.13], [-0.13, -0.05]);
    open(-0.18, 0.18, 0.045);
  } else if (kind === 2) {
    for (const k of [-1, 1]) pen.ball(metal, k * 0.31, -0.15, 0.05, 0.035);
    pen.poly(color, [[-0.31, -0.19], [0.31, -0.19], [0.25, 0], [-0.25, 0]]);
    pen.line(metal, 0.016, [-0.27, -0.1], [0.27, -0.1]);
    open(-0.19, 0.31, 0.055);
  } else if (kind === 3) {
    pen.poly(color, [[-0.12, -0.2], [0.12, -0.2], [0.08, 0], [-0.08, 0]]);
    pen.box(color, -0.15, -0.25, 0.3, 0.08, 0.01);
    open(-0.25, 0.14, 0.035);
  } else if (kind === 4) {
    pen.arc(color, 0.035, 0.12, -0.09, 0.055, -1.4, 1.4);
    pen.box(color, -0.12, -0.17, 0.24, 0.17, [0, 0, 0.08, 0.08]);
    for (const x of [-0.05, 0.03]) pen.disc(look.pale, x, -0.08, 0.022);
    open(-0.17, 0.12, 0.034);
  } else {
    pen.arc(color, 0.034, 0.12, -0.2, 0.09, -1.5, 1.5);
    pen.blob(color, [[-0.1, -0.33], [0.1, -0.33], [0.1, -0.24], [0.15, -0.1], [0.09, 0], [-0.09, 0], [-0.15, -0.1], [-0.1, -0.24]]);
    open(-0.33, 0.11, 0.034);
  }
}

// ── The band ─────────

interface Stage {
  look: Look;
  metal: string;
  brass: string;
  wood: string;
  water: string;
  any: (k: number) => string;
  person: (pen: Pen, k: number, pose: Partial<Pose>, change?: Partial<Wear>, extra?: Extras) => void;
  /** Overall and cap of a plumber */
  plumber: (k: number) => { wear: Partial<Wear>; extra: Extras };
}
type Act = (pen: Pen, stage: Stage) => void;

const wrench = (metal: string) => (h: Pen) => {
  h.limb(metal, [[0, 0.07], [0.03, -0.2]], [0.018, 0.018]);
  h.poly(metal, [[-0.03, -0.18], [0.09, -0.2], [0.13, -0.29], [0.1, -0.36], [0.075, -0.27], [0.01, -0.26], [0.0, -0.35], [-0.05, -0.28]]);
};

/** The bell of a horn, opening upwards from a tube of radius `r` at zero */
function bell(pen: Pen, color: string, r: number, wide: number, high: number) {
  pen.form(color, (c) => {
    c.moveTo(-r, 0);
    c.quadraticCurveTo(-r, -high * 0.7, -wide, -high);
    c.lineTo(wide, -high);
    c.quadraticCurveTo(r, -high * 0.7, r, 0);
    c.closePath();
  });
  pen.ball(color, 0, -high, wide, wide * 0.26);
  pen.disc(deep(pen.look, color, 0.6), 0, -high + 0.004, wide * 0.8, wide * 0.17);
}

const ACTS: readonly Act[] = [
  (pen, s) => { // The tap is the drummer
    const { look, brass, metal } = s;
    pen.limb(metal, [[0.44, 0], [0.4, -0.52]], [0.014, 0.012]);
    pen.ball(brass, 0.4, -0.54, 0.17, 0.035, -0.12);
    pen.at(-0.36, 0, 1.1, (p) => pot(p, 1, s.any(1), s.water));
    pen.at(0.3, 0, 1.05, (p) => pot(p, 0, s.any(2), s.water));
    // Body, spout, wheel as a hat
    pen.box(metal, -0.12, -0.12, 0.24, 0.12, 0.02);
    pen.box(brass, -0.1, -0.66, 0.2, 0.58, 0.07);
    pen.limb(brass, [[0.02, -0.4], [0.2, -0.43], [0.24, -0.3]], [0.055, 0.055, 0.06]);
    pen.box(metal, -0.13, -0.42, 0.26, 0.06, 0.02);
    pen.box(metal, -0.035, -0.76, 0.07, 0.12, 0.01);
    for (const x of [-0.16, 0, 0.16]) pen.ball(s.any(0), x, -0.79, 0.07, 0.055);
    pen.limb(s.any(0), [[-0.14, -0.79], [0.14, -0.79]], [0.035, 0.035]);
    for (const k of [-1, 1]) {
      pen.disc(look.pale, k * 0.045, -0.56, 0.036, 0.042);
      pen.disc(look.ink, k * 0.045 + 0.008, -0.55, 0.018, 0.022);
    }
    pen.arc(look.ink, 0.014, 0, -0.5, 0.035, 0.2, Math.PI - 0.2);
    for (const [from, to, tip] of [[[-0.1, -0.36], [-0.26, -0.44], [-0.4, -0.24]], [[0.1, -0.46], [0.24, -0.62], [0.38, -0.6]]] as const) {
      pen.limb(brass, [from, between(from, to, 0.5), to], [0.024, 0.022, 0.024]);
      pen.limb(s.wood, [to, tip], [0.013, 0.013]);
      pen.ball(look.pale, tip[0], tip[1], 0.024);
      pen.ball(brass, to[0], to[1], 0.034);
    }
    drop(pen, s.water, 0.245, -0.17, 0.03);
  },
  (pen, s) => { // The conductor and the wrench
    const { wear, extra } = s.plumber(0);
    pen.box(s.any(1), -0.2, -0.16, 0.4, 0.16, 0.02);
    pen.box(s.any(2), -0.16, -0.12, 0.32, 0.07, 0.01);
    pen.at(0, -0.16, 0.84, (p) => s.person(p, 1, { hands: [[-0.28, -0.88], [0.27, -0.92]], arms: [-1, 1], face: 0, feet: [[-0.09, 0], [0.09, 0]] }, { ...wear, child: false, beard: 1 }, { ...extra, mood: 'closed', held: [null, wrench(s.metal)] }));
  },
  (pen, s) => { // The tuba is part of the pipes now
    const { brass, look } = s;
    const { wear, extra } = s.plumber(1);
    pen.at(-0.24, 0, 0.92, (p) => s.person(p, 1, { hands: [[-0.1, -0.5], [0.26, -0.5]], face: 0.5, feet: [[-0.09, 0], [0.1, 0]] }, { ...wear, child: false }, { ...extra, mood: 'open' }));
    tube(pen, brass, 0.11, [[0.7, 0.02], [0.42, 0.02], [0.42, -0.12], [0.1, -0.12], [0.1, -0.44], [0.44, -0.44], [0.44, -0.24], [0.24, -0.24], [0.24, -0.6]], 0.1);
    for (const y of [-0.27, -0.33, -0.39]) pen.ball(look.pale, 0.1, y, 0.022);
    pen.at(0.24, -0.56, 1, (p) => bell(p, brass, 0.055, 0.27, 0.36));
    pen.limb(brass, [[0.1, -0.44], [0.02, -0.62], [-0.08, -0.76]], [0.02, 0.018, 0.018]);
    pen.ball(brass, -0.1, -0.78, 0.034, 0.03);
  },
  (pen, s) => { // The lady from below: she came to complain and stayed to sing
    const { look } = s;
    pen.at(0, 0, 0.94, (p) => s.person(p, 1, { hands: [[-0.36, -0.7], [0.3, -0.72]], arms: [-1, 1], face: 0.1, nod: -0.08, feet: [[-0.07, 0], [0.09, 0]] }, { cut: 'dress', child: false, style: 6, beard: 0, specs: false, wide: 1.45, cloth: 0, skin: undefined }, {
      mood: 'open',
      print: (q) => {
        const base = s.any(0);
        fabric(q, 10, [-0.34, -0.84, 0.34, -0.12], light(look, base, 0.3), look.pale, s.any(1), 0.11);
        q.facet(look.pale, [-0.05, -0.8], [0.05, -0.8], [0, -0.6]);
        q.line(s.any(2), 0.035, [-0.2, -0.5], [0.2, -0.5]);
        for (const x of [-0.05, 0.05]) q.line(s.any(2), 0.022, [0, -0.5], [x, -0.36]);
      },
      hat: (h) => { // Curlers
        const curl = s.any(1);
        for (const [x, y] of [[-0.8, -0.55], [-0.42, -0.98], [0.1, -1.12], [0.6, -0.86], [0.9, -0.42]]) {
          h.box(curl, x - 0.24, y - 0.17, 0.48, 0.34, 0.12);
          h.line(light(look, curl, 0.5), 0.07, [x - 0.12, y - 0.1], [x - 0.12, y + 0.1]);
          h.line(light(look, curl, 0.5), 0.07, [x + 0.1, y - 0.1], [x + 0.1, y + 0.1]);
        }
      },
    }));
  },
  (pen, s) => { // Violin below an umbrella
    pen.limb(s.wood, [[-0.27, -0.1], [-0.27, -0.98]], [0.013, 0.013]);
    pen.at(0.06, 0, 0.9, (p) => {
      s.person(p, 2, { hands: [[0.3, -0.68], [0.2, -0.58]], arms: [1, 1], face: 0.5, nod: 0.1, feet: [[-0.09, 0], [0.08, 0]] }, { cut: 'dress', child: false, style: 1, beard: 0 }, { mood: 'closed', lap: (q) => q.at(0.13, -0.73, 1, (v) => {
        v.limb(deep(v.look, s.wood, 0.4), [[0.08, 0], [0.26, 0]], [0.014, 0.012]);
        v.blob(s.wood, [[-0.1, 0], [-0.08, -0.06], [0, -0.035], [0.07, -0.05], [0.1, 0], [0.07, 0.05], [0, 0.035], [-0.08, 0.06]]);
      }, -0.05) });
      p.limb(s.wood, [[0.18, -0.5], [0.2, -0.94]], [0.009, 0.008]);
    });
    const roof = s.any(1);
    pen.form(roof, (c) => {
      c.moveTo(-0.5, -0.98);
      c.bezierCurveTo(-0.44, -1.3, 0.2, -1.3, 0.3, -0.98);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.2 - i * 0.2, -1.06, 0.1 - i * 0.2, -0.98);
      c.closePath();
    });
    for (const x of [-0.3, 0.1]) pen.curve(deep(pen.look, roof, 0.4), 0.014, [[-0.1, -1.21], [x, -1.12], [x * 1.05 - 0.0, -0.99]]);
  },
  (pen, s) => { // The slide of the trombone is a pipe
    const { brass, metal } = s;
    const { wear, extra } = s.plumber(2);
    pen.at(-0.26, 0, 0.92, (p) => {
      s.person(p, 1, { hip: [-0.04, -0.46], neck: [-0.02, -0.78], hands: [[0.14, -0.7], [0.3, -0.72]], arms: [1, 1], face: 0.7, feet: [[-0.15, 0], [0.09, 0]], legs: [-1, -1] }, { ...wear, child: false }, { ...extra, mood: 'closed' });
    });
    tube(pen, metal, 0.05, [[-0.14, -0.76], [0.54, -0.86], [0.55, -0.74], [0.02, -0.66]], 0.04);
    pen.at(-0.02, -0.68, 0.8, (p) => bell(p, brass, 0.03, 0.17, 0.3), 1.42);
    pen.ball(s.look.skins[0], 0.04, -0.7, 0.028);
  },
  (pen, s) => { // Drops play the pots, she helps
    const pots: readonly (readonly [number, number, number])[] = [[-0.06, 1, 0.9], [0.24, 0, 0.72], [0.46, 3, 0.72]];
    for (const [i, [x, kind, size]] of pots.entries()) pen.at(x, -0.24, size, (p) => pot(p, kind, s.any(i), s.water));
    pen.box(s.wood, -0.24, -0.24, 0.84, 0.05, 0.01);
    for (const x of [-0.18, 0.54]) pen.limb(s.wood, [[x, -0.2], [x, 0]], [0.018, 0.016]);
    pen.at(-0.36, 0, 0.84, (p) => s.person(p, 1, { hands: [[0.18, -0.62], [0.24, -0.76]], arms: [1, 1], face: 0.6, feet: [[-0.08, 0], [0.07, 0]] }, { child: true, cut: 'skirt', style: 3, beard: 0 }, { mood: 'laugh', held: [1, 2].map(() => (h: Pen) => {
      h.limb(s.wood, [[0, 0], [0.14, 0.02]], [0.011, 0.012]);
      h.ball(s.any(1), 0.16, 0.02, 0.028);
    }) as unknown as Extras['held'] }));
  },
  (pen, s) => { // The neck of the bass goes into the wall
    const { metal, wood, look } = s;
    pen.at(-0.16, 0, 0.94, (p) => s.person(p, 1, { hands: [[0.12, -0.44], [0.34, -0.8]], arms: [-1, 1], face: 0.4, nod: 0.12, feet: [[-0.12, 0], [0.06, 0]] }, { cut: 'trousers', cloth: 3, child: false, specs: true }, { mood: 'closed' }));
    pen.at(0.18, 0, 1, (q) => {
      tube(q, metal, 0.06, [[0, -0.55], [0, -1.02], [0.2, -1.02], [0.2, -1.3]], 0.07);
      q.blob(wood, [[0, -0.66], [0.13, -0.58], [0.09, -0.42], [0.2, -0.18], [0.1, -0.02], [-0.1, -0.02], [-0.2, -0.18], [-0.09, -0.42], [-0.13, -0.58]]);
      for (const k of [-1, 1]) q.curve(look.ink, 0.013, [[k * 0.08, -0.36], [k * 0.05, -0.28], [k * 0.08, -0.2]]);
      for (const x of [-0.016, 0.016]) q.line(look.pale, 0.008, [x, -0.98], [x, -0.1]);
    });
    pen.limb(wood, [[-0.06, -0.38], [0.44, -0.44]], [0.01, 0.009], 0.008);
    pen.ball(look.skins[0], -0.045, -0.4, 0.028);
  },
  (pen, s) => { // Hammers in time while she mends it
    const { metal, wood } = s;
    for (const x of [-0.34, -0.06]) pen.limb(wood, [[x, 0], [x + 0.06, -1.05]], [0.018, 0.016]);
    for (const y of [-0.16, -0.34, -0.52, -0.7, -0.88]) pen.limb(wood, [[-0.33 - y * 0.06, y], [-0.05 - y * 0.06, y]], [0.013, 0.013]);
    const { wear, extra } = s.plumber(0);
    pen.at(-0.14, -0.34, 0.84, (p) => s.person(p, 1, { hip: [-0.02, -0.46], neck: [0.03, -0.78], hands: [[0.12, -0.62], [0.32, -0.7]], arms: [1, 1], face: 0.5, feet: [[-0.08, 0], [0.09, -0.2]], legs: [0, -1] }, { ...wear, child: false, style: 3, beard: 0 }, { ...extra, held: [null, (h) => {
      h.limb(wood, [[0, 0.07], [0.02, -0.12]], [0.014, 0.013]);
      h.box(metal, -0.06, -0.19, 0.17, 0.08, 0.015);
    }] }));
    tube(pen, s.brass, 0.13, [[0.38, -1.3], [0.38, -0.44], [0.62, -0.44], [0.62, 0]], 0.12);
    collar(pen, metal, 0.38, -0.76, 0.13, true);
    for (const a of [-0.5, 0, 0.5]) pen.limb(s.any(1), [polar(0.12, Math.PI + a, 0.34, -0.88), polar(0.19, Math.PI + a, 0.34, -0.88)], [0.012, 0.016]);
  },
  (pen, s) => { // The bend from below the sink is a good saxophone
    const { brass, look } = s;
    pen.at(-0.08, 0, 0.94, (p) => s.person(p, 1, { hip: [-0.02, -0.46], neck: [-0.05, -0.78], hands: [[0.13, -0.5], [0.16, -0.62]], arms: [-1, 1], face: 0.5, nod: -0.1, feet: [[-0.12, 0], [0.09, 0]], legs: [-1, -1] }, { cut: 'coat', child: false, style: 4, beard: 0 }, { mood: 'closed', lap: (q) => {
      tube(q, brass, 0.07, [[0.02, -0.84], [0.1, -0.88], [0.14, -0.3], [0.3, -0.28], [0.32, -0.44]], 0.07);
      q.at(0.32, -0.42, 0.74, (b) => bell(b, brass, 0.048, 0.14, 0.2), 0.14);
      for (const y of [-0.7, -0.56, -0.42]) q.ball(look.pale, 0.13, y, 0.018);
    } }));
  },
  (pen, s) => { // An accordion out of a ribbed hose
    const { look } = s;
    const bag = s.any(1);
    pen.at(0, 0, 0.94, (p) => {
      s.person(p, 1, { hands: [[-0.28, -0.56], [0.28, -0.56]], arms: [1, -1], face: 0, feet: [[-0.09, 0], [0.09, 0]] }, { cut: 'trousers', cloth: 1, child: false, beard: 2, style: 6 }, { mood: 'laugh', lap: (q) => {
        for (let i = 0; i < 8; i++) q.box(i % 2 ? bag : light(look, bag, 0.4), -0.2 + i * 0.05, -0.68 - Math.sin(i * 0.45) * 0.03, 0.05, 0.25, 0.012);
        for (const k of [-1, 1]) q.box(s.any(2), k * 0.24 - 0.05, -0.7, 0.1, 0.29, 0.02);
        for (const y of [-0.64, -0.57, -0.5]) q.disc(look.pale, 0.24, y, 0.016);
      } });
    });
  },
  (pen, s) => { // Somebody was still in the bath
    const { look, water } = s;
    const white = lerpColor(look.pale, '#ffffff', 0.4);
    pen.at(-0.12, -0.08, 0.9, (p) => s.person(p, 1, { hip: [0, -0.2], neck: [0, -0.52], hands: [[-0.24, -0.66], [0.3, -0.72]], arms: [-1, 1], face: 0.2, feet: [[0, 0], [0, 0]] }, { child: false, cut: 'trousers', style: 6, beard: 2, cloth: 1, skin: look.skins[1] }, { mood: 'open', sleeves: (q) => q.flat(look.skins[1], -1, -1.4, 2, 1.4), held: [null, (h) => {
      h.limb(s.wood, [[0, 0.04], [0.03, -0.12]], [0.014, 0.014]);
      h.box(light(look, s.wood, 0.5), -0.02, -0.21, 0.1, 0.1, 0.03);
    }] }));
    for (const [x, r] of [[-0.42, 0.08], [-0.28, 0.1], [-0.1, 0.09], [0.06, 0.1], [0.22, 0.08], [0.36, 0.07]]) pen.ball(white, x, -0.34, r);
    for (const k of [-1, 1]) pen.ball(s.brass, k * 0.34, -0.03, 0.05, 0.045);
    pen.form(s.any(0), (c) => {
      c.moveTo(-0.54, -0.32);
      c.lineTo(0.54, -0.32);
      c.bezierCurveTo(0.52, -0.02, 0.36, -0.04, 0, -0.04);
      c.bezierCurveTo(-0.36, -0.04, -0.52, -0.02, -0.54, -0.32);
    });
    pen.box(white, -0.57, -0.36, 1.14, 0.06, 0.03);
    drop(pen, water, 0.44, -0.2, 0.028);
    pen.at(0.38, -0.36, 0.22, (d) => plumpBird(d, near(look, 48, 0.78), near(look, 40, 0.66), near(look, 18, 0.56)), 0, true, 0.05);
  },
  (pen, s) => { // The oldest member plays the triangle, once
    const { metal } = s;
    pen.at(0.02, 0, 0.92, (p) => s.person(p, 1, { neck: [0.02, -0.76], hands: [[-0.22, -0.84], [0.22, -0.66]], arms: [-1, 1], face: -0.4, feet: [[-0.07, 0], [0.08, 0]] }, { cut: 'jacket', child: false, style: 6, hair: distinct(s.look.skins[1], [lerpColor(s.look.pale, s.look.ink, 0.12)], 0), beard: 1, specs: true }, { mood: 'calm', held: [(h) => {
      h.line(s.look.ink, 0.02, [0, 0], [0, 0.08]);
      h.stroke(deep(s.look, metal, 0.7), 0.044, (c) => {
        c.moveTo(0, 0.08);
        c.lineTo(0.11, 0.27);
        c.lineTo(-0.11, 0.27);
        c.closePath();
      });
      h.stroke(light(s.look, metal, 0.3), 0.024, (c) => {
        c.moveTo(0, 0.08);
        c.lineTo(0.11, 0.27);
        c.lineTo(-0.11, 0.27);
        c.closePath();
      });
    }, (h) => h.limb(metal, [[0.02, 0.03], [-0.12, -0.02]], [0.009, 0.009])] }));
  },
  (pen, s) => { // Two listen from the open end of a pipe
    const { look, brass, metal } = s;
    tube(pen, brass, 0.3, [[0.0, 0.05], [0.0, -0.3]], 0.1);
    collar(pen, metal, 0, -0.3, 0.3, true);
    pen.disc(deep(look, brass, 0.75), 0, -0.37, 0.17, 0.05);
    for (const [x, face, mood] of [[-0.1, -0.3, 'open'], [0.12, 0.3, 'laugh']] as const) {
      const fur = lerpColor(look.ink, look.pale, x < 0 ? 0.6 : 0.42);
      pen.at(x, -0.48 - (x < 0 ? 0.05 : 0), 0.125, (h) => drawBeast(h, 'mouse', coatOf(look, fur), face, mood), x * 0.8, false, 0.1);
      pen.ball(fur, x * 1.3, -0.36, 0.04, 0.03);
    }
    const coat = coatOf(look, lerpColor(near(look, 28, 0.6), look.pale, 0.1));
    pen.at(-0.42, 0, 0.62, (c) => sitCat(c, coat, 0.6, 'closed'), 0, true);
  },
];

/** A leak that somebody has thought of a use for: drops in one line fall into a pot */
function leak(pen: Pen, stage: Stage, own: readonly number[], high: number, amount: number) {
  const { water, look } = stage;
  const kind = Math.floor(own[0] * 6);
  pen.at(0, 0, 0.94, (p) => pot(p, kind, distinct(water, [stage.any(3), stage.any(4), stage.any(5), look.pale], 80), water));
  const [mouth, wide] = [[-0.25, -0.17, -0.18, -0.24, -0.16, -0.31][kind], [0.14, 0.15, 0.24, 0.11, 0.09, 0.09][kind]];
  for (const k of [-1, 1]) for (const [dx, dy] of [[0.5, -0.09], [0.95, -0.13]]) pen.ball(water, k * wide * dx, mouth + dy, 0.018, 0.024, k * 0.5);
  const count = 2 + Math.round(amount * 3);
  for (let i = 0; i < count; i++) drop(pen, water, 0, mix(mouth - 0.2, -high + 0.12, (i + own[1] * 0.4) / count), 0.034 + (i % 2) * 0.012);
  pen.line(look.ink, 0.02, [-0.09, -high - 0.05], [-0.04, -high - 0.02], [0, -high - 0.06], [0.05, -high - 0.02], [0.1, -high - 0.06]);
}

// scheme-mode: semantic — quiet papers from the background, pipes in metal and enamel, clear water
export const plumbingBandLeaks: PatternGenerator = {
  name: 'plumbing-band-leaks',
  displayName: 'Plumbing Band Leaks',
  description:
    'The pipes of the house have become a band: a tap plays the drums, every leak has a note and a pot of its own, a plumber conducts with a wrench, a tuba has been built in by mistake, and the lady from below came to complain and sings.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pipeSize = getParam(options, paramDefs, 'pipeSize');
    const leaks = getParam(options, paramDefs, 'leaks');
    const crowd = getParam(options, paramDefs, 'band');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, firstAct, paperRoll] = rolls(forkRand(rand), 4);
    const acts = mixed(ACTS, forkRand(rand));
    const bayAt = forkPlaces(rand);
    const peopleAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.31, 74, 0.013);

    const colors = look.brights;
    const one = colors[0];
    const tone = (hue: number, level: number, alone: number) => (look.single ? toned(look, one, alone) : near(look, hue, level));
    const metal = look.single ? toned(look, one, 0.68) : lerpColor(lerpColor(ink, pale, 0.62), near(look, 210, 0.6), 0.3);
    const brass = tone(44, 0.68, 0.84);
    const pipes = look.single ? [0.52, 0.78, 0.3, 0.66].map((level) => toned(look, one, level)) : [lerpColor(near(look, 22, 0.52), near(look, 36, 0.6), 0.4), brass, near(look, 8, 0.5), near(look, 160, 0.52), metal, near(look, 215, 0.5)];
    const papers = Array.from({ length: 3 }, (_, i) => {
      const hue = colors[wrap(Math.floor(paperRoll * colors.length) + i, colors.length)];
      const base = lerpColor(bg, toned(look, hue, night ? 0.24 : 0.84), 0.6);
      return { base, line: lerpColor(base, night ? pale : ink, 0.1), dot: lerpColor(base, hue, 0.3), kind: pick([1, 10, 13, 14, 5, 7], (paperRoll * 3 + i * 0.37) % 1) };
    });
    const wall = papers[0].base;
    const things = look.single ? [toned(look, one, 0.24), toned(look, one, 0.9), toned(look, one, 0.56)] : colors;
    const water = distinct(wall, [tone(200, 0.62, 0.9), tone(205, 0.42, 0.2), pale, ink], 60);

    const [bayX, bayY] = [1.42, 1.5];
    const [baseX, baseY] = [(slideX - 0.5) * bayX, (slideY - 0.5) * bayY];
    const wide = 0.2 * pipeSize;
    const rows = repeats(baseY, bayY, halfY, bayY);
    const columns = repeats(baseX, bayX, halfX, bayX);
    const top = halfX + 0.2;
    const pipeOf = (n: number) => pipes[wrap(n, pipes.length)];

    // ── Paper and skirting on the walls
    for (const r of rows) {
      const y = baseY + r * bayY;
      const { base, line, dot, kind } = papers[wrap(r, papers.length)];
      const area: Area = [-top, y - bayY, top, y];
      pen.clip((c) => c.rect(-top, y - bayY, top * 2, bayY), () => {
        fabric(pen, kind, area, base, line, dot, 0.26);
        // Tiles along the lower part
        const tile = lerpColor(base, night ? ink : pale, 0.45);
        pen.flat(tile, -top, y - 0.46, top * 2, 0.5);
        pen.stroke(lerpColor(tile, night ? pale : ink, 0.2), 0.012, (c) => {
          for (let i = 0; i < 3; i++) {
            c.moveTo(-top, y - 0.46 + i * 0.18);
            c.lineTo(top, y - 0.46 + i * 0.18);
          }
          for (let x = Math.floor(-top / 0.18) * 0.18; x < top; x += 0.18) {
            c.moveTo(x, y - 0.46);
            c.lineTo(x, y);
          }
        });
        pen.flat(lerpColor(dot, night ? pale : ink, 0.12), -top, y - 0.5, top * 2, 0.045);
      });
    }

    // ── The network: long pipes that carry the band, and others that join them
    const stageOf = (c: number, r: number, own: readonly number[]): Stage => {
      const any = (k: number) => distinct(wall, [things[wrap(Math.floor(own[2] * things.length) + k, things.length)], things[wrap(Math.floor(own[2] * things.length) + k + 1, things.length)], ink, pale], 50);
      return {
        look,
        metal,
        brass,
        water,
        wood: look.single ? toned(look, one, 0.3) : lerpColor(near(look, 24, 0.42), ink, 0.1),
        any,
        person: (p, k, pose, change = {}, extra = {}) => {
          const wear = wearOf(look, peopleAt(c, r, k), wall, things);
          drawPerson(p, { ...wear, ...change, skin: change.skin ?? wear.skin }, posed(pose), extra);
        },
        plumber: (k) => {
          const cloth = distinct(wall, [tone(212, 0.42, 0.24), any(k), ink, pale], 70);
          const shirt = distinct(cloth, [any(k + 1), any(k + 2), pale, ink], 90);
          return {
            wear: { top: shirt, low: cloth, trim: pale, cut: 'trousers', cloth: 0 },
            extra: {
              torso: (t) => {
                t.box(cloth, -0.058, 0.12, 0.116, 0.23, 0.01);
                for (const x of [-0.05, 0.05]) {
                  t.line(cloth, 0.022, [x, 0.13], [x * 1.1, -0.01]);
                  t.disc(brass, x * 0.86, 0.145, 0.011);
                }
                t.line(deep(look, cloth, 0.4), 0.01, [-0.03, 0.2], [0.03, 0.2]);
              },
              hat: (h) => {
                h.form(cloth, (g) => {
                  g.moveTo(-1.04, -0.36);
                  g.bezierCurveTo(-1, -1.5, 1, -1.5, 1.04, -0.36);
                  g.closePath();
                });
                h.box(shirt, -0.9, -0.5, 1.9, 0.24, 0.12);
              },
            },
          };
        },
      };
    };
    for (const r of rows) for (const c of columns) {
      const own = rolls(bayAt(c, r, 1), 8);
      const [x, y] = [baseX + c * bayX, baseY + r * bayY];
      const tint = pipeOf(c * 2 + r * 3 + 1);
      // Between two bays a pipe comes down, straight or with a step
      const side = x + bayX / 2;
      const step = own[0] < 0.4 ? 0 : own[0] < 0.7 ? 0.17 : -0.17;
      if (own[1] < 0.8) {
        const [y0, y1] = [y - bayY + 0.08, y + 0.06];
        tube(pen, tint, wide, step ? [[side, y0], [side, y0 + 0.34], [side + step * 1.2, y0 + 0.34], [side + step * 1.2, y1 - 0.5], [side, y1 - 0.5], [side, y1]] : [[side, y0], [side, y1]], wide * 0.55);
        const at = side + step * 1.2;
        if (own[2] < 0.55) {
          collar(pen, metal, at, y - 0.62, wide, true);
          collar(pen, metal, at, y - 0.94, wide, true);
          valve(pen, at, y - 0.78, 0.17, things[wrap(c + r, things.length)], brass, own[3] * 2);
        } else if (own[2] < 0.8) gauge(pen, at, y - 0.8, 0.17, brass, tone(6, 0.5, 0.2), own[3] * 4 - 3.6);
        else collar(pen, metal, at, y - 0.8, wide, true);
      }
      // A pipe that turns back on itself below the ceiling
      if (own[4] < 0.5) {
        const y0 = y - bayY + 0.08;
        const [a, b] = own[5] < 0.5 ? [-0.36, 0.1] : [0.36, -0.1];
        tube(pen, pipeOf(c + r * 2 + 3), wide * 0.62, [[x + a, y0], [x + a, y0 + 0.34], [x + b, y0 + 0.34], [x + b, y0]], wide * 0.6);
      }
    }
    for (const r of [...rows, rows[rows.length - 1] + 1]) {
      const y = baseY + r * bayY;
      const main = pipeOf(r * 2);
      tube(pen, main, wide * 1.12, [[-top, y + wide * 0.56], [top, y + wide * 0.56]]);
      for (const c of columns) for (const dx of [-0.2, 0.2]) collar(pen, metal, baseX + (c + 0.5) * bayX + dx, y + wide * 0.56, wide * 1.12, false);
    }

    // ── Players and leaks
    const counter = (c: number, r: number) => c + r * 5 + Math.floor(firstAct * 60);
    for (const r of rows) for (const c of columns) {
      const own = rolls(bayAt(c, r, 2), 12);
      const [x, y] = [baseX + c * bayX, baseY + r * bayY];
      const stage = stageOf(c, r, own);
      const plays = own[3] < crowd;
      const high = bayY - wide * 1.12;
      if (plays) {
        pen.disc(withAlpha(ink, 0.22), x, y - 0.005, 0.4, 0.03);
        pen.at(x, y, 1, (p) => acts[wrap(counter(c, r), acts.length)](p, stage), 0, own[4] < 0.5);
        for (const [i, dx] of [-0.36, 0.34].entries()) if (own[5 + i] < 0.6) note(pen, distinct(papers[wrap(r, papers.length)].base, [stage.any(i), ink, pale], 90), x + dx, y - 1.12 - own[7] * 0.06, 0.16, (own[8] - 0.5) * 0.6, own[9 + i] < 0.4);
      }
      for (const [i, dx] of (plays ? [0.54] : [-0.34, 0.02, 0.38]).entries()) if (own[(i * 3 + 10) % 12] < leaks) pen.at(x + dx, y, 0.86, (p) => leak(p, stage, [own[i], own[i + 6]], high / 0.86, leaks));
    }
    ctx.restore();
  },
};
