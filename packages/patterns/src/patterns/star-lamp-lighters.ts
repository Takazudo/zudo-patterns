import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'starSize', label: 'Star Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ladders', label: 'Ladders', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'nightCrew', label: 'Night Crew', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Stars as lamps ─────────

/** Points of the outline of radius one, first the one at the top, outer and inner ones in turn */
function starPoints(kind: number): Dot[] {
  const [count, inner, second] = ([[5, 0.46, 1], [8, 0.5, 0.74], [4, 0.36, 1], [6, 0.4, 0.74], [12, 0.66, 1], [7, 0.6, 1], [8, 0.34, 0.56], [5, 0.62, 1]] as const)[kind];
  return Array.from({ length: count * 2 }, (_, i) => polar(i % 2 ? inner : i % 4 ? second : 1, (i / (count * 2)) * TAU - Math.PI / 2));
}

interface Glass {
  /** Two colours of the panes, and the light in the middle */
  a: string;
  b: string;
  core: string;
  frame: string;
  lit: boolean;
}

/** A lamp of radius one with panes, frame and a ring to hang it up */
function starLamp(pen: Pen, kind: number, glass: Glass) {
  const { look } = pen;
  const { a, b, core, frame, lit } = glass;
  const points = starPoints(kind);
  const n = points.length;
  const at = (i: number) => points[wrap(i, n)];
  const soft = kind === 7;
  const outline = (c: Ctx) => {
    if (soft) for (let i = 0; i < n; i += 2) {
      const [p, q, r] = [at(i - 1), at(i), at(i + 1)];
      if (!i) c.moveTo(...p);
      c.bezierCurveTo(...between(p, q, 1.05), ...between(r, q, 1.05), ...r);
    } else for (const p of points) c.lineTo(...p);
    c.closePath();
  };
  pen.box(frame, -0.09, -1.16, 0.18, 0.22, 0.04);
  pen.arc(deep(look, frame, 0.6), 0.11, 0, -1.23, 0.1, 0, TAU);
  pen.arc(frame, 0.06, 0, -1.23, 0.1, 0, TAU);
  pen.form(a, outline);
  pen.clip(outline, () => {
    // Every ray has a light and a dark side
    for (let i = 0; i < n; i += 2) {
      pen.facet(i % 4 && n % 4 === 0 ? b : a, [0, 0], at(i - 1), at(i), at(i + 1));
      pen.facet(deep(look, i % 4 && n % 4 === 0 ? b : a, lit ? 0.16 : 0.3), [0, 0], at(i), at(i + 1));
    }
    const middle = points.map(([x, y], i): Dot => (i % 2 ? [x * 0.74, y * 0.74] : [x * 0.4, y * 0.4]));
    pen.facet(lit ? core : lerpColor(b, look.ink, 0.12), ...middle);
    if (lit) {
      pen.disc(withAlpha(look.pale, 0.6), 0, 0, 0.24);
      pen.disc(look.pale, 0, 0, 0.14);
    } else {
      pen.disc(deep(look, a, 0.5), 0, 0.02, 0.15);
      pen.limb(light(look, a, 0.5), [[-0.13, -0.32], [-0.07, -0.16]], [0.03, 0.04], 0);
    }
    pen.stroke(frame, 0.045, (c) => {
      for (let i = 0; i < n; i++) {
        c.moveTo(...middle[i]);
        c.lineTo(...at(i));
      }
      middle.forEach((p, i) => c[i ? 'lineTo' : 'moveTo'](...p));
      c.closePath();
    });
  });
  pen.stroke(deep(look, frame, 0.6), 0.115, outline);
  pen.stroke(frame, 0.065, outline);
  for (let i = 0; i < n; i += 2) if (n < 20) pen.ball(frame, at(i)[0] * (soft ? 0.86 : 1), at(i)[1] * (soft ? 0.86 : 1), 0.065, 0.065, 0, 0.03);
}

function ladder(pen: Pen, wood: string, x: number, y: number, long: number, turn: number) {
  pen.at(x, y, 1, (p) => {
    const dark = deep(pen.look, wood, 0.25);
    for (let i = 0; i < long / 0.13 - 1; i++) p.limb(dark, [[-0.09, 0.1 + i * 0.13], [0.09, 0.1 + i * 0.13]], [0.012, 0.012], 0.01);
    for (const k of [-1, 1]) p.limb(wood, [[k * 0.1, 0], [k * 0.1, long]], [0.017, 0.017], 0.012);
  }, turn);
}

function cloud(pen: Pen, color: string, wide: number) {
  pen.at(0, 0, wide, (p) => {
    const shape = (c: Ctx) => {
      c.arc(-0.36, 0.02, 0.16, Math.PI * 0.5, Math.PI * 1.65);
      c.arc(-0.1, -0.04, 0.2, Math.PI * 1.15, Math.PI * 1.8);
      c.arc(0.18, -0.01, 0.17, Math.PI * 1.3, Math.PI * 1.85);
      c.arc(0.4, 0.05, 0.13, Math.PI * 1.35, Math.PI * 2.5);
      c.closePath();
    };
    p.form(color, shape);
    p.clip(shape, () => p.disc(lerpColor(color, p.look.pale, 0.4), -0.06, -0.12, 0.42, 0.1));
  }, 0, false, pen.rim / wide);
}

// ── The crew ─────────

interface Shift {
  look: Look;
  frame: string;
  wood: string;
  gold: string;
  glow: string;
  cloudTone: string;
  any: (k: number) => string;
  lamp: (pen: Pen, x: number, y: number, r: number, k: number, lit: boolean, turn?: number) => void;
  crew: (pen: Pen, k: number, pose: Partial<Pose>, change?: Partial<Wear>, extra?: Extras) => void;
}

interface Job {
  /** Whether the star of this place is burning, and how it hangs */
  lit: boolean;
  turn?: number;
  bare?: boolean;
  /** Whoever works stands on a ladder at the left, or on a cloud below */
  on: 'ladder' | 'cloud' | 'none';
  draw: (pen: Pen, shift: Shift) => void;
}

const flame = (pen: Pen, gold: string, x: number, y: number, s: number) => {
  pen.disc(withAlpha(gold, 0.3), x, y - s * 0.5, s * 1.9);
  pen.blob(gold, [[x, y - s * 1.6], [x + s * 0.6, y - s * 0.4], [x, y + s * 0.2], [x - s * 0.6, y - s * 0.4]]);
  pen.disc(pen.look.pale, x, y - s * 0.3, s * 0.26, s * 0.38);
};

/** Where feet are on the ladder */
const STEP: Dot = [-0.58, 0.5];

const JOBS: readonly Job[] = [
  { lit: true, on: 'ladder', draw: (pen, s) => { // Lights it with a long taper
    pen.at(...STEP, 0.76, (p) => s.crew(p, 1, { hands: [[-0.1, -0.5], [0.24, -0.66]], arms: [1, 1], face: 0.6, feet: [[-0.07, 0], [0.08, -0.06]], legs: [0, -1] }, {}, { held: [null, (h) => {
      h.limb(s.wood, [[-0.12, 0.12], [0.2, -0.2]], [0.012, 0.01]);
      flame(h, s.gold, 0.21, -0.22, 0.05);
    }] }));
  } },
  { lit: false, turn: 0.5, on: 'cloud', draw: (pen, s) => { // This one is stuck
    const rope = light(s.look, s.wood, 0.55);
    pen.limb(rope, [[0.1, 0.34], [0.0, 0.46], [-0.32, 0.5]], [0.013, 0.013, 0.013]);
    pen.at(-0.34, 0.96, 0.7, (p) => s.crew(p, 1, { hip: [-0.1, -0.4], neck: [-0.26, -0.68], hands: [[0.0, -0.62], [0.06, -0.66]], arms: [1, 1], face: 0.5, feet: [[-0.1, 0], [0.14, 0]], legs: [-1, -1] }, {}, { mood: 'sour' }));
    pen.at(0.42, 0.98, 0.7, (p) => s.crew(p, 2, { hip: [0.02, -0.46], neck: [-0.04, -0.77], hands: [[-0.26, -0.86], [-0.14, -0.88]], arms: [-1, -1], face: -0.5, feet: [[-0.08, 0], [0.12, 0]], legs: [1, 1] }, {}, { mood: 'open' }));
    for (const a of [-0.7, -0.3, 0.1]) pen.limb(s.glow, [polar(0.52, a), polar(0.6, a)], [0.012, 0.018], 0.01);
  } },
  { lit: false, on: 'ladder', draw: (pen, s) => { // Dusted once a year
    pen.at(...STEP, 0.76, (p) => s.crew(p, 1, { hands: [[-0.13, -0.5], [0.24, -0.74]], arms: [1, 1], face: 0.6, feet: [[-0.07, 0], [0.08, -0.06]], legs: [0, -1] }, { cut: 'dress', style: 1 }, { mood: 'closed', held: [null, (h) => {
      h.limb(s.wood, [[-0.08, 0.06], [0.1, -0.07]], [0.012, 0.011]);
      h.blob(s.any(2), [[0.08, -0.06], [0.1, -0.2], [0.2, -0.26], [0.32, -0.2], [0.3, -0.08], [0.2, 0.0]]);
      for (const [a, b] of [[0.2, -0.2], [0.26, -0.13], [0.2, -0.06]]) h.line(light(s.look, s.any(2), 0.5), 0.012, [0.12, -0.09], [a, b]);
    }] }));
    for (const [x, y, r] of [[-0.12, -0.44, 0.03], [-0.02, -0.52, 0.02], [-0.22, -0.54, 0.022]]) pen.ball(s.look.pale, x, y, r, r, 0, 0.008);
  } },
  { lit: true, on: 'cloud', draw: (pen, s) => { // One star is missing from the box, and his pocket glows
    pen.at(0.02, 0.98, 0.66, (p) => {
      for (const [r, by] of [[0.4, 0.2], [0.28, 0.28]] as const) p.disc(withAlpha(s.glow, by), 0.05, -0.4, r);
      s.crew(p, 1, { hands: [[-0.17, -0.44], [0.19, -0.5]], face: -0.2, feet: [[-0.07, 0], [0.08, 0]] }, { child: true, cut: 'trousers', beard: 0, wide: 1.2 }, { mood: 'smile', lap: (q) => {
        s.lamp(q, 0.055, -0.45, 0.085, 0, true, 0.2);
        q.box(distinct(s.gold, [s.any(1), s.any(2), s.look.ink], 80), 0.0, -0.43, 0.11, 0.1, [0, 0, 0.03, 0.03]);
      } });
    });
  } },
  { lit: true, on: 'ladder', draw: (pen, s) => { // The cat has come up as well
    const coat = coatOf(s.look, distinct(s.cloudTone, [near(s.look, 28, 0.58), s.look.ink], 60));
    pen.at(...STEP, 0.76, (p) => s.crew(p, 1, { hands: [[-0.16, -0.5], [0.24, -0.6]], arms: [1, 1], face: 0.4, nod: -0.1, feet: [[-0.07, 0], [0.08, -0.06]], legs: [0, -1] }, { child: false }, { mood: 'laugh' }));
    pen.at(-0.02, -0.38, 0.42, (c) => sitCat(c, coat, -0.4, 'smile'));
  } },
  { lit: false, bare: true, on: 'ladder', draw: (pen, s) => { // Out with the old one, in with the new
    s.lamp(pen, 0.02, 0.06, 0.36, 5, true, 0.12);
    pen.at(...STEP, 0.76, (p) => {
      s.crew(p, 1, { hands: [[-0.14, -0.4], [0.27, -0.62]], arms: [1, 1], face: 0.6, feet: [[-0.07, 0], [0.08, -0.06]], legs: [0, -1] }, { child: false }, { mood: 'open' });
      p.poly(s.wood, [[-0.32, -0.4], [0.0, -0.4], [-0.05, -0.18], [-0.27, -0.18]]);
      p.clip((c) => c.rect(-0.5, -0.9, 0.7, 0.52), () => s.lamp(p, -0.16, -0.42, 0.15, 3, false, 0.5));
    });
  } },
  { lit: true, on: 'cloud', draw: (pen, s) => { // They carry the next one across
    pen.limb(s.wood, [[-0.46, 0.56], [0.5, 0.52]], [0.016, 0.016]);
    for (const [x, k, child] of [[-0.42, 1, false], [0.44, 2, true]] as const) pen.at(x, 1.0, 0.58, (p) => s.crew(p, k, { hands: [[-0.05, -0.72], [0.12, -0.78]], arms: [1, 1], face: 0.6, feet: [[-0.13, 0], [0.12, 0]], legs: [-1, -1] }, { child }));
    s.lamp(pen, 0, 0.77, 0.19, 1, false);
  } },
  { lit: true, on: 'none', draw: (pen, s) => { // A swing for the break
    for (const x of [-0.13, 0.13]) pen.line(light(s.look, s.wood, 0.6), 0.016, [x * 1.4, 0.14], [x, 0.8]);
    pen.box(s.wood, -0.18, 0.79, 0.36, 0.04, 0.01);
    pen.at(0, 0.82, 0.6, (p) => s.crew(p, 1, { hip: [0, -0.06], neck: [-0.03, -0.38], hands: [[-0.2, -0.46], [0.2, -0.46]], arms: [-1, 1], face: 0.2, feet: [[0.08, 0.26], [0.2, 0.2]], legs: [-1, -1] }, { child: true, style: 3, beard: 0 }, { mood: 'laugh' }));
  } },
  { lit: true, on: 'ladder', draw: (pen, s) => { // A drop of oil against the squeaking
    pen.at(...STEP, 0.76, (p) => s.crew(p, 1, { hands: [[-0.15, -0.5], [0.22, -0.84]], arms: [1, 1], face: 0.5, feet: [[-0.07, 0], [0.08, -0.06]], legs: [0, -1] }, { child: false, style: 6, beard: 2, hair: distinct(s.look.skins[0], [lerpColor(s.look.pale, s.look.ink, 0.14)], 0) }, { mood: 'calm', held: [null, (h) => {
      h.poly(s.any(1), [[-0.07, 0.03], [0.07, 0.03], [0.03, -0.1], [-0.03, -0.1]]);
      h.limb(s.frame, [[0, -0.1], [0.08, -0.17], [0.22, -0.18]], [0.014, 0.011, 0.007]);
      h.ball(s.gold, 0.24, -0.13, 0.018, 0.024);
    }] }));
  } },
  { lit: true, on: 'cloud', draw: (pen, s) => { // Counts them all with the telescope
    pen.at(-0.2, 1.0, 0.66, (p) => {
      for (const k of [-1, 0, 1]) p.limb(s.wood, [[0.3, -0.56], [0.3 + k * 0.13, 0]], [0.014, 0.012]);
      s.crew(p, 1, { hip: [-0.03, -0.45], neck: [-0.01, -0.77], hands: [[0.12, -0.68], [0.24, -0.62]], arms: [1, 1], face: 0.6, feet: [[-0.1, 0], [0.06, 0]] }, { child: false, cut: 'coat' }, { mood: 'closed' });
      p.at(0.3, -0.7, 1, (t) => {
        t.box(s.any(1), -0.18, -0.045, 0.2, 0.09, 0.01);
        t.box(s.any(2), 0, -0.06, 0.24, 0.12, 0.012);
        t.box(s.gold, 0.22, -0.075, 0.045, 0.15, 0.01);
      }, -0.5);
    });
  } },
  { lit: false, on: 'cloud', draw: (pen, s) => { // Too early. This one sleeps
    pen.at(-0.05, 0.98, 0.7, (p) => {
      s.crew(p, 1, { hip: [-0.1, -0.08], neck: [-0.16, -0.4], hands: [[-0.2, -0.12], [0.06, -0.16]], arms: [1, -1], face: 0.3, nod: 0.3, feet: [[0.24, -0.01], [0.3, 0]], legs: [-1, -1] }, { child: false }, { mood: 'closed' });
      p.poly(s.any(1), [[-0.06, -0.24], [0.3, -0.14], [0.36, 0.0], [-0.1, 0.02], [-0.18, -0.1]]);
      for (const x of [0.02, 0.14]) p.line(light(s.look, s.any(1), 0.5), 0.02, [x, -0.2 + x * 0.24], [x - 0.02, 0.0]);
    });
  } },
  { lit: true, on: 'ladder', draw: (pen, s) => { // Polishes until he can see his face in it
    pen.at(...STEP, 0.76, (p) => s.crew(p, 1, { hands: [[-0.14, -0.4], [0.26, -0.64]], arms: [1, 1], face: 0.6, feet: [[-0.07, 0], [0.08, -0.06]], legs: [0, -1] }, { child: false, cloth: 1 }, { mood: 'smile', held: [(h) => {
      h.poly(s.frame, [[-0.09, 0.02], [0.09, 0.02], [0.065, 0.19], [-0.065, 0.19]]);
      for (const [x, y] of [[-0.04, 0.01], [0.03, -0.01], [0.06, 0.02]]) h.ball(s.look.pale, x, y, 0.04, 0.036, 0, 0.008);
    }, (h) => h.blob(s.any(2), [[-0.05, -0.04], [0.04, -0.08], [0.09, 0], [0.05, 0.1], [-0.02, 0.08]])] }));
  } },
];

/** The moon with its door, where the spare ones lie on shelves */
function storeroom(pen: Pen, s: Shift, moon: string) {
  const { look, wood, any } = s;
  pen.ball(moon, 0, 0, 0.98);
  pen.clip((c) => c.arc(0, 0, 0.98, 0, TAU), () => {
    pen.form(deep(look, moon, 0.13), (c) => {
      c.arc(0, 0, 1.1, -0.9, 1.9);
      c.arc(-0.24, -0.16, 0.98, 1.75, -0.75, true);
      c.closePath();
    }, 0);
    for (const [x, y, r] of [[-0.66, -0.36, 0.13], [-0.5, 0.56, 0.1], [0.64, -0.46, 0.12], [0.1, -0.82, 0.09], [-0.78, 0.12, 0.07]]) {
      pen.disc(deep(look, moon, 0.2), x, y, r, r * 0.86);
      pen.disc(deep(look, moon, 0.1), x + 0.02, y + 0.025, r * 0.8, r * 0.66);
    }
  });
  const arch = (grow: number) => (c: Ctx) => {
    c.moveTo(-0.34 - grow, 0.6);
    c.lineTo(-0.34 - grow, -0.24);
    c.arc(0, -0.24, 0.34 + grow, Math.PI, 0);
    c.lineTo(0.34 + grow, 0.6);
    c.closePath();
  };
  pen.form(wood, arch(0.06));
  pen.form(lerpColor(look.ink, s.gold, 0.2), arch(0), 0);
  for (const y of [-0.22, 0.06]) pen.box(wood, -0.33, y, 0.66, 0.035, 0);
  for (const [x, y, k, lit] of [[-0.2, -0.33, 0, 1], [0.02, -0.34, 2, 0], [0.22, -0.33, 4, 1], [-0.22, -0.05, 6, 0], [0.24, -0.05, 1, 1]] as const) s.lamp(pen, x, y, 0.09, k, !!lit);
  pen.poly(any(1), [[0.36, -0.2], [0.76, -0.32], [0.76, 0.72], [0.36, 0.6]]);
  pen.poly(light(look, any(1), 0.2), [[0.43, -0.1], [0.69, -0.18], [0.69, 0.16], [0.43, 0.16]]);
  pen.ball(s.gold, 0.42, 0.28, 0.028);
  pen.at(-0.08, 0.6, 0.78, (p) => s.crew(p, 1, { hands: [[-0.2, -0.5], [0.24, -0.62]], arms: [1, 1], face: 0.4, feet: [[-0.07, 0], [0.08, 0]] }, { child: false, specs: true, cut: 'coat' }, { mood: 'open', held: [null, (h) => s.lamp(h, 0.04, -0.1, 0.13, 5, true, 0.2)] }));
  pen.box(wood, -0.46, 0.6, 1.24, 0.06, 0.02);
}

// scheme-mode: semantic — evening sky from the coolest colour, glass in the bright ones, warm light
export const starLampLighters: PatternGenerator = {
  name: 'star-lamp-lighters',
  displayName: 'Star Lamp Lighters',
  description:
    'Every evening a crew goes up the long ladders and lights the stars: one is stuck, one is dusted, one is changed for a new one, a boy has put a small one in his pocket and glows, a cat has followed, and the moon is the storeroom with a door.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const starSize = getParam(options, paramDefs, 'starSize');
    const climbing = getParam(options, paramDefs, 'ladders');
    const crowd = getParam(options, paramDefs, 'nightCrew');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, firstJob, firstKind, moonRoll] = rolls(forkRand(rand), 5);
    const jobs = mixed(JOBS, forkRand(rand));
    const placeAt = forkPlaces(rand);
    const peopleAt = forkPlaces(rand);
    const dustAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.32, 78, 0.013);

    const colors = look.brights;
    const one = colors[0];
    const blue = look.single ? one : nearestHue(colors, 228);
    const sky = lerpColor(toned(look, blue, night ? 0.17 : 0.36), bg, night ? 0.3 : 0.06);
    const warm = look.single ? toned(look, one, 0.9) : near(look, 46, 0.8);
    const glow = lerpColor(warm, pale, 0.3);
    const frame = look.single ? toned(look, one, 0.74) : lerpColor(near(look, 40, 0.6), lerpColor(ink, pale, 0.6), 0.3);
    const wood = look.single ? toned(look, one, 0.6) : lerpColor(near(look, 14, 0.52), pale, 0.1);
    const cloudTone = lerpColor(sky, pale, night ? 0.5 : 0.72);
    const things = look.single ? [toned(look, one, 0.84), toned(look, one, 0.14), toned(look, one, 0.62)] : colors;
    const clear = (k: number) => distinct(sky, [things[wrap(k, things.length)], light(look, things[wrap(k, things.length)], 0.5), things[wrap(k + 1, things.length)], pale], 80);

    const glassOf = (k: number, lit: boolean): Glass => {
      const [a, b] = [clear(k), clear(k + 1)];
      return lit
        ? { a: lerpColor(a, warm, 0.08), b: lerpColor(b, warm, 0.1), core: glow, frame, lit }
        : { a: lerpColor(a, sky, 0.5), b: lerpColor(b, sky, 0.55), core: sky, frame: lerpColor(frame, sky, 0.24), lit };
    };
    const shiftOf = (c: number, r: number, k0: number): Shift => ({
      look,
      frame,
      wood,
      gold: warm,
      glow,
      cloudTone,
      any: (k) => clear(k0 + k),
      lamp: (p, x, y, radius, k, lit, turn = 0) => p.at(x, y, radius, (q) => starLamp(q, wrap(k, 8), glassOf(k0 + k, lit)), turn, false, 0.05),
      crew: (p, k, pose, change = {}, extra = {}) => {
        const wear = { ...wearOf(look, peopleAt(c, r, k), sky, things), ...change };
        const band = distinct(wear.top, [warm, pale, ink], 70);
        drawPerson(p, wear, posed(pose), { hat: (h) => {
          h.form(wear.top, (g) => {
            g.moveTo(-1.06, -0.34);
            g.bezierCurveTo(-1.02, -1.5, 1.02, -1.5, 1.06, -0.34);
            g.closePath();
          });
          h.box(band, -1.02, -0.52, 2.04, 0.24, 0.12);
          h.ball(band, 0, -1.26, 0.18, 0.18);
        }, ...extra });
      },
    });

    // ── The evening sky in broad bows, with far lights
    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [stepX, stepY] = [1.42, 1.62];
    const [baseX, baseY] = [(slideX - 0.5) * stepX, (slideY - 0.5) * stepY];
    const rows = repeats(baseY, stepY, halfY, stepY * 1.2);
    const columns = repeats(baseX, stepX, halfX, stepX);
    const far = lerpColor(sky, night ? pale : ink, 0.09);
    for (const r of rows) for (const c of columns) {
      const x = baseX + (c + 0.25) * stepX;
      const y = baseY + (r + 0.4) * stepY;
      pen.arc(far, 0.09, x, y, 0.62, Math.PI, TAU);
      pen.arc(far, 0.09, x, y, 0.4, Math.PI, TAU);
    }
    for (const r of repeats(baseY, 0.46, halfY)) for (const c of repeats(baseX, 0.52, halfX)) {
      const [a, b, size] = rolls(dustAt(c, r), 3);
      if (size < 0.4) continue;
      const [x, y, s] = [baseX + (c + a) * 0.52, baseY + (r + b) * 0.46, 0.012 + size * 0.02];
      pen.facet(lerpColor(sky, glow, 0.6), [x, y - s * 1.7], [x + s * 0.5, y], [x, y + s * 1.7], [x - s * 0.5, y]);
    }

    // ── Where everything is
    interface Place { x: number; y: number; c: number; r: number; own: number[]; job: Job | null; moon: boolean; lit: boolean; turn: number }
    const places: Place[] = [];
    for (const r of rows) for (const c of columns) {
      const own = rolls(placeAt(c, r), 10);
      const moon = wrap(c + r * 4 + Math.floor(moonRoll * 9), 9) === 0;
      const x = baseX + (c + wrap(r, 2) * 0.5 + (own[0] - 0.5) * 0.12) * stepX;
      const y = baseY + r * stepY + (own[1] - 0.5) * 0.22 - 0.2;
      if (Math.abs(x) > halfX + 1.2 || y < -halfY - 1.4 || y > halfY + 1.2) continue;
      const job = jobs[wrap(c + r * 5 + Math.floor(firstJob * 60), jobs.length)];
      places.push({ x, y, c, r, own, job: own[2] < crowd ? job : null, moon, lit: own[2] < crowd ? job.lit : own[3] < 0.62, turn: own[2] < crowd ? job.turn ?? 0 : (own[4] - 0.5) * 0.12 });
    }
    // ── Cords to hang them on
    for (const r of rows) {
      const y = baseY + r * stepY - 0.96;
      const cord: Dot[] = [];
      for (const c of columns) cord.push([baseX + (c + wrap(r, 2) * 0.5) * stepX, y], [baseX + (c + wrap(r, 2) * 0.5 + 0.5) * stepX, y + 0.13]);
      pen.curve(deep(look, frame, 0.6), 0.034, cord);
      pen.curve(frame, 0.018, cord);
    }
    // ── Long ladders behind the lamps
    for (const { x, y, own, job, moon } of places) {
      if (moon) continue;
      const need = job?.on === 'ladder';
      if (!need && own[5] >= climbing) continue;
      const turn = (own[6] < 0.5 ? -1 : 1) * (0.14 + own[7] * 0.12);
      const mirror = own[8] < 0.5 ? -1 : 1;
      if (need) ladder(pen, wood, x + mirror * STEP[0] + Math.sin(turn) * 0.86, y + STEP[1] - Math.cos(turn) * 0.86, climbing > 0.05 ? 1.5 + climbing * 2.1 : 1.3, turn);
      else ladder(pen, wood, x - mirror * 0.6, y - 0.7, 2.2 + own[7], turn * 1.6);
    }
    // ── Light in clear steps
    for (const { x, y, lit, moon, job } of places) {
      if (!moon && !lit && !job?.bare) continue;
      const size = moon ? 1.06 : 0.52 * starSize;
      for (const [grow, by] of (moon ? [[1.12, 0.12], [0.96, 0.16]] : [[1.62, 0.13], [1.26, 0.26], [0.92, 0.9]]) as [number, number][]) pen.disc(withAlpha(!moon && grow < 1.1 ? lerpColor(warm, pale, 0.42) : lerpColor(glow, pale, 0.6), by), x, y, size * grow);
    }
    for (const { x, y, c, r, own, job, moon, lit, turn } of places) {
      const k0 = wrap(c * 2 + r * 3 + Math.floor(own[9] * 3), 60);
      const shift = shiftOf(c, r, k0);
      if (moon) {
        pen.at(x, y + 0.1, 0.84, (p) => storeroom(p, shift, lerpColor(pale, warm, 0.24)), 0, own[8] < 0.5);
        continue;
      }
      const radius = 0.42 * starSize;
      const kind = wrap(c * 3 + r * 5 + Math.floor(firstKind * 8), 8);
      const hook = baseY + r * stepY - 0.96;
      pen.line(deep(look, frame, 0.5), 0.026, [x, hook], [x, y - radius * 1.2]);
      pen.arc(frame, 0.03, x, hook + 0.03, 0.045, 0, TAU);
      const mirror = own[8] < 0.5;
      if (job?.on === 'cloud') pen.at(x, y + 1.04, 1, (p) => cloud(p, cloudTone, 1.42), 0, mirror);
      if (!job?.bare) pen.at(x, y, radius, (p) => starLamp(p, kind, glassOf(k0, lit)), turn, false, 0.036);
      if (job) pen.at(x, y, 1, (p) => job.draw(p, shift), 0, mirror);
    }
    ctx.restore();
  },
};
