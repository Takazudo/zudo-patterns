import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'mirrorSize', label: 'Mirror Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'reflections', label: 'Reflections', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'crew', label: 'Crew', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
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

/** A star with `points` rays */
const starDots = (points: number, r: number, inner = 0.45, x = 0, y = 0, turn = -Math.PI / 2): Dot[] => Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, turn + (i / points) * Math.PI, x, y));

const SIT = posed({ hip: [0, -0.24], neck: [0.01, -0.56], feet: [[0.22, 0], [0.27, 0]], legs: [-1, -1], face: 0.6, arms: [-1, -1], hands: [[0.18, -0.36], [0.22, -0.36]] });

interface Site {
  look: Look;
  colors: readonly string[];
  air: string;
  /** The sky in the glass: outer ring, middle ring, centre */
  glass: readonly [string, string, string];
  serial: number;
  crew: number;
  /** How clearly the glass shows things, 0 to 1 */
  clear: number;
  /** Who is there, and a number from 0 to 1 that says how early they come to work */
  someone: (k: number) => Outfit;
  early: (k: number) => number;
}

const toneOf = ({ look, colors, serial }: Site, ground: string, k: number) => distinct(ground, [colors[wrap(serial + k, colors.length)], ...colors, look.pale, look.ink], 75);

const upright = (pen: Pen, draw: () => void) => {
  pen.ctx.save();
  pen.ctx.scale(1, -1);
  draw();
  pen.ctx.restore();
};

const star = (pen: Pen, color: string, x: number, y: number, r: number, points = 5) => pen.poly(color, starDots(points, r, points === 4 ? 0.36 : 0.46, x, y), 0.008);

function moon(pen: Pen, { look }: Site, x: number, y: number, r: number, squash = 1) {
  const color = near(look, 50, 0.88);
  pen.ball(color, x, y, r, r * squash);
  for (const [dx, dy, s] of [[-0.4, -0.3, 0.2], [0.35, 0.3, 0.26], [0.1, -0.5, 0.12]]) pen.disc(deep(look, color, 0.12), x + dx * r, y + dy * r * squash, s * r, s * r * squash);
}

// ── The crew. Feet at zero. ─────────

type Job = (pen: Pen, site: Site, k: number) => void;

const felt = (site: Site, outfit: Outfit): Wear => ({ ...outfit.wear, cut: 'trousers', low: distinct(site.glass[1], [site.look.pale, site.look.ink], 60), shoe: near(site.look, 5, 0.5) });

/** Large soft shoes */
const slippers = (pen: Pen, site: Site, ...feet: readonly Dot[]) => {
  const color = toneOf(site, site.glass[1], 1);
  for (const [x, y] of feet) {
    pen.box(color, x - 0.1, y - 0.06, 0.2, 0.065, [0.05, 0.05, 0.015, 0.015]);
    pen.ball(site.look.pale, x + 0.07, y - 0.06, 0.026);
  }
};

const cloth = (color: string) => (pen: Pen) => pen.blob(color, [[-0.11, -0.03], [0, -0.05], [0.12, -0.03], [0.15, 0.05], [0.05, 0.035], [-0.03, 0.06], [-0.14, 0.045]]);

const JOBS: readonly Job[] = [
  (pen, site, k) => { // Skates
    const outfit = site.someone(k);
    drawPerson(pen, felt(site, outfit), posed({ hip: [0.02, -0.47], neck: [0.1, -0.78], feet: [[-0.3, -0.12], [0.1, 0]], legs: [-1, -1], arms: [1, -1], hands: [[-0.24, -0.72], [0.4, -0.82]], face: 0.7 }), {
      ...worn(outfit.print),
      mood: 'laugh',
      held: [null, cloth(toneOf(site, site.glass[1], 2))],
    });
    slippers(pen, site, [0.12, 0.01]);
  },
  (pen, site, k) => { // Rubs with both hands
    const outfit = site.someone(k);
    drawPerson(pen, { ...felt(site, outfit), child: false }, posed({ hip: [-0.18, -0.4], neck: [0.12, -0.5], feet: [[-0.26, 0], [-0.02, 0]], legs: [1, 1], arms: [1, 1], hands: [[0.28, -0.1], [0.4, -0.09]], face: 0.7, nod: 0.2 }), { ...worn(outfit.print), mood: 'calm' });
    pen.at(0.34, -0.03, 1.1, cloth(toneOf(site, site.glass[1], 3)));
    slippers(pen, site, [-0.24, 0.01], [0, 0.01]);
  },
  (pen, site, k) => { // Lifts the hat to the one below
    const outfit = site.someone(k);
    const hat = toneOf(site, site.glass[1], 2);
    drawPerson(pen, felt(site, outfit), posed({ hip: [0, -0.46], neck: [0.05, -0.79], feet: [[-0.09, 0], [0.09, 0]], arms: [1, -1], hands: [[-0.16, -0.48], [0.32, -1.06]], face: 0.5, nod: 0.25 }), {
      ...worn(outfit.print),
      mood: 'smile',
      held: [null, (p) => p.at(0, -0.04, 0.12, (h) => drawHat(h, 'bowler', hat, site.look.pale), 0.5, false, 0.08)],
    });
    slippers(pen, site, [-0.09, 0.01], [0.11, 0.01]);
  },
  (pen, site, k) => { // Has a broad mop
    const outfit = site.someone(k);
    const { look } = site;
    const mop = toneOf(site, site.glass[1], 3);
    pen.box(mop, 0.26, -0.09, 0.42, 0.1, [0.04, 0.04, 0.01, 0.01]);
    for (const x of [0.33, 0.42, 0.51, 0.6]) pen.line(look.pale, 0.016, [x, -0.07], [x, -0.01]);
    pen.line(near(look, 32, 0.5), 0.034, [0.02, -0.76], [0.47, -0.09]);
    drawPerson(pen, felt(site, outfit), posed({ hip: [-0.07, -0.46], neck: [0.0, -0.78], feet: [[-0.26, 0], [0.04, 0]], legs: [-1, -1], arms: [1, 1], hands: [[0.09, -0.65], [0.2, -0.48]], face: 0.7 }), { ...worn(outfit.print), mood: 'smile' });
    slippers(pen, site, [-0.24, 0.01], [0.06, 0.01]);
  },
  (pen, site, k) => { // Pulls a child on a cushion
    const { look } = site;
    const [one, two] = [site.someone(k), site.someone(k + 40)];
    const rope = near(look, 40, 0.68);
    const pillow = toneOf(site, site.glass[1], 0);
    pen.curve(rope, 0.022, [[0.22, -0.6], [-0.1, -0.36], [-0.36, -0.12]]);
    drawPerson(pen, { ...felt(site, one), child: false }, posed({ hip: [0.2, -0.46], neck: [0.32, -0.76], feet: [[0.06, 0], [0.38, 0]], legs: [-1, -1], arms: [1, 1], hands: [[0.18, -0.6], [0.26, -0.62]], face: 0.8 }), { ...worn(one.print), mood: 'open' });
    slippers(pen, site, [0.08, 0.01], [0.4, 0.01]);
    pen.blob(pillow, [[-0.72, -0.02], [-0.66, -0.13], [-0.4, -0.13], [-0.32, -0.03], [-0.4, 0.03], [-0.64, 0.03]]);
    pen.at(-0.52, 0.04, 0.72, (p) => drawPerson(p, { ...two.wear, child: true, beard: 0, cut: 'trousers' }, { ...SIT, hands: [[-0.28, -0.98], [0.28, -0.98]], arms: [-1, 1] }, { ...worn(two.print), mood: 'laugh' }));
  },
  (pen, site, k) => { // Has found a star, and wipes it away
    const outfit = site.someone(k);
    const gold = near(site.look, 48, 0.8);
    star(pen, gold, 0.38, -0.02, 0.15);
    pen.clip((c) => c.rect(0.36, -0.3, 0.5, 0.5), () => pen.disc(site.glass[1], 0.48, 0, 0.13, 0.16));
    drawPerson(pen, { ...felt(site, outfit), child: false }, posed({ hip: [-0.16, -0.36], neck: [0.05, -0.56], feet: [[-0.3, 0], [0.02, 0]], legs: [-1, -1], arms: [1, 1], hands: [[-0.02, -0.3], [0.44, -0.12]], face: 0.7, nod: 0.25 }), { ...worn(outfit.print), mood: 'open' });
    pen.at(0.46, -0.06, 1, cloth(toneOf(site, site.glass[1], 2)));
    for (const [x, y] of [[0.62, -0.16], [0.7, -0.04], [0.6, 0.06]]) star(pen, gold, x, y, 0.035, 4);
    slippers(pen, site, [-0.28, 0.01], [0.04, 0.01]);
  },
  (pen, site) => { // Fixes the feathers
    const { look } = site;
    pen.at(0, 0, 0.42, (p) => plumpBird(p, toneOf(site, site.glass[1], 1), toneOf(site, site.glass[1], 3), near(look, 34, 0.62), { comb: near(look, 2, 0.5), mood: 'closed', tail: 0.4 }), 0, false, 0.03);
  },
];

const RY = 0.42;

/** A mirror that lies like a pond. Its middle is at zero, its radius is one, and it is seen at a slant. */
function pond(pen: Pen, site: Site) {
  const { look, glass, crew, clear } = site;
  const [a, b] = [toneOf(site, site.air, 0), distinct(toneOf(site, site.air, 0), [look.pale, look.ink], 90)];
  const oval = (r: number, dy = 0) => (c: Ctx) => c.ellipse(0, dy, r, r * RY, 0, 0, TAU);
  pen.disc(withAlpha(look.ink, 0.22), 0.03, 0.2, 1.2, 1.2 * RY);
  for (const x of [-0.8, -0.3, 0.3, 0.8]) pen.limb(lerpColor(look.ink, look.pale, 0.4), [[x, 0.3], [x, 0.44 + Math.sqrt(1 - x * x) * 0.13]], [0.05, 0.065]);
  pen.form(deep(look, a, 0.35), oval(1.14, 0.1));
  pen.form(a, oval(1.14));
  segments(pen, b, 1.135, 1.0, RY, 24);
  pen.form(glass[0], oval(1));
  const face = oval(1);
  const spots = [[-0.62, -0.03], [0.6, -0.08], [0.0, -0.21], [-0.22, 0.16], [0.42, 0.18]] as const;
  const jobs = spots.map((_, i) => wrap(site.serial * 2 + i * 3, JOBS.length));
  const team = spots.map(([x, y], i) => ({ x, y, i, job: jobs[i], left: x > 0.1 })).filter(({ i }) => site.early(i) < crew).sort((p, q) => p.y - q.y);
  pen.clip(face, () => {
    pen.disc(glass[1], 0, 0, 0.78, 0.78 * RY);
    pen.disc(glass[2], 0, 0, 0.44, 0.44 * RY);
    pen.at(0, 0, 1, (p) => moon(p, site, -0.12, 0.24, 0.15, 0.6));
    for (const [x, y, r] of [[-0.8, 0.12, 0.05], [0.2, 0.32, 0.045], [0.75, 0.14, 0.05], [0.28, -0.3, 0.035], [-0.42, -0.28, 0.035], [-0.5, 0.26, 0.04]]) star(pen, near(look, 48, 0.86), x, y, r, 4);
    if (clear > 0) for (const { x, y, i, job, left } of team) pen.at(x, y + 0.02, 0.56, (p) => upright(p, () => JOBS[job](p, site, i)), 0, left, 0.018);
    pen.form(withAlpha(glass[1], 1 - clear * 0.72), face, 0);
    // Broad light on the glass
    for (const [x, w] of [[-0.5, 0.13], [-0.28, 0.05]]) pen.facet(withAlpha(look.pale, 0.28), [x + 0.5, -0.5], [x + 0.5 + w, -0.5], [x + w - 0.1, 0.5], [x - 0.1, 0.5]);
  });
  for (const { x, y, i, job, left } of team) pen.at(x, y, 0.56, (p) => JOBS[job](p, site, i), 0, left, 0.018);
}

/** Bold pieces in a ring from r1 to r0 */
function segments(pen: Pen, color: string, r1: number, r0: number, squash: number, count: number) {
  const { ctx } = pen;
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < count; i += 2) {
    const [t0, t1] = [(i / count) * TAU, ((i + 1) / count) * TAU];
    ctx.moveTo(Math.cos(t0) * r1, Math.sin(t0) * r1 * squash);
    ctx.ellipse(0, 0, r1, r1 * squash, 0, t0, t1);
    ctx.ellipse(0, 0, r0, r0 * squash, 0, t1, t0, true);
    ctx.closePath();
  }
  ctx.fill();
}

/** A mirror that hangs on ropes and shows a large face upside down. The ground is at zero. */
function hanging(pen: Pen, site: Site) {
  const { look, glass, crew, clear } = site;
  const r = 0.72;
  const wood = near(look, 28, 0.44);
  const [a, b] = [toneOf(site, site.air, 1), distinct(toneOf(site, site.air, 1), [look.pale, look.ink], 90)];
  pen.disc(withAlpha(look.ink, 0.22), 0, 0.02, 0.85, 0.06);
  for (const s of [-1, 1]) pen.limb(wood, [[s * 0.94, 0], [s * 0.8, -1.72]], [0.05, 0.045]);
  pen.box(wood, -0.92, -1.78, 1.84, 0.1, 0.02);
  for (const s of [-1, 1]) pen.line(near(look, 42, 0.7), 0.028, [s * 0.38, -1.7], [s * 0.38, -1.4]);
  const one = site.someone(11);
  pen.at(0, -0.88, 1, (p) => {
    p.form(a, (c) => c.arc(0, 0, r + 0.1, 0, TAU));
    segments(p, b, r + 0.095, r, 1, 20);
    p.form(glass[0], (c) => c.arc(0, 0, r, 0, TAU));
    p.clip((c) => c.arc(0, 0, r, 0, TAU), () => {
      p.disc(glass[1], 0, 0, r * 0.76);
      p.disc(glass[2], 0, 0, r * 0.45);
      moon(p, site, -0.38, 0.32, 0.17);
      for (const [x, y, s] of [[0.46, 0.34, 0.075], [-0.5, -0.1, 0.055], [0.1, 0.52, 0.05], [0.5, -0.28, 0.055], [-0.22, -0.46, 0.05]]) star(p, near(look, 48, 0.86), x, y, s, 4);
      // The one on the ladder, large and on the head
      if (clear > 0) {
        p.at(0.1, -1.44, 1.7, (q) => upright(q, () => drawPerson(q, { ...one.wear, child: false }, posed({ hip: [0, 0.3 - 0.8], neck: [0, -0.8], hands: [[-0.26, -0.6], [0.22, -0.92]], arms: [1, 1], face: -0.3 }), { ...worn(one.print), mood: 'open' })), 0, false, 0.008);
        p.form(withAlpha(glass[1], 0.88 - clear * 0.8), (c) => c.arc(0, 0, r, 0, TAU), 0);
      }
      for (const [x, w] of [[-0.3, 0.12], [-0.1, 0.04]]) p.facet(withAlpha(look.pale, 0.3), [x + 0.4, -0.8], [x + 0.4 + w, -0.8], [x - 0.4 + w, 0.8], [x - 0.4, 0.8]);
    });
  });
  // Ladder with the real one
  const rail = near(look, 40, 0.62);
  for (const x of [0.52, 0.78]) pen.line(rail, 0.036, [x + 0.08, 0], [x - 0.02, -1.14]);
  for (let i = 1; i < 8; i++) pen.line(rail, 0.028, [0.6 - i * 0.0125, -i * 0.145], [0.86 - i * 0.0125, -i * 0.145]);
  if (site.early(5) < crew) pen.at(0.68, -0.43, 0.62, (p) => drawPerson(p, { ...one.wear, child: false }, posed({ hip: [0, -0.46], neck: [-0.04, -0.78], feet: [[-0.09, 0], [0.09, -0.12]], legs: [-1, 1], arms: [-1, -1], hands: [[-0.42, -1.0], [0.14, -0.5]], face: -0.6 }), { ...worn(one.print), mood: 'open', held: [cloth(toneOf(site, glass[1], 2)), null] }), 0, false, 0.018);
  // Holds the rope, or the pail
  if (site.early(6) < crew) {
    const two = site.someone(12);
    pen.at(-0.82, 0.05, 0.62, (p) => {
      drawPerson(p, { ...two.wear, cut: 'trousers' }, posed({ arms: [1, -1], hands: [[-0.2, -0.46], [0.34, -1.04]], face: 0.5 }), { ...worn(two.print), mood: 'smile', held: [null, cloth(toneOf(site, glass[1], 3))] });
      const pail = lerpColor(look.ink, look.pale, 0.62);
      p.poly(pail, [[-0.34, -0.24], [-0.08, -0.24], [-0.12, 0], [-0.3, 0]]);
      for (const [x, y, s] of [[-0.29, -0.27, 0.05], [-0.2, -0.3, 0.06], [-0.12, -0.26, 0.045]]) p.ball(look.pale, x, y, s, s, 0, 0.01);
    }, 0, false, 0.018);
  }
}

/** The dome. The night waits at its door until the glass is dry. */
function dome(pen: Pen, site: Site) {
  const { look } = site;
  const wall = distinct(site.air, [look.pale, lerpColor(look.ink, look.pale, 0.5)], 30);
  const roof = toneOf(site, site.air, 2);
  pen.form(roof, (c) => {
    c.moveTo(-0.66, -0.68);
    c.bezierCurveTo(-0.66, -1.62, 0.66, -1.62, 0.66, -0.68);
    c.closePath();
  });
  const rib = deep(look, roof, 0.25);
  for (const s of [-1, 1]) pen.curve(rib, 0.018, [[s * 0.5, -0.7], [s * 0.45, -1.1], [s * 0.18, -1.38]]);
  const gap = lerpColor(look.ink, near(look, 230, 0.3), 0.4);
  pen.limb(lerpColor(look.ink, look.pale, 0.3), [[0.02, -0.82], [0.36, -1.52]], [0.09, 0.1]);
  pen.form(gap, (c) => {
    c.moveTo(-0.13, -0.7);
    c.quadraticCurveTo(-0.13, -1.2, 0.0, -1.385);
    c.quadraticCurveTo(0.13, -1.38, 0.2, -1.33);
    c.quadraticCurveTo(0.13, -1.0, 0.13, -0.7);
    c.closePath();
  });
  const tube = near(look, 46, 0.66);
  pen.limb(tube, [[0.03, -0.86], [0.42, -1.56]], [0.075, 0.1]);
  pen.disc(look.pale, 0.425, -1.57, 0.085, 0.04, 0.5);
  pen.box(wall, -0.62, -0.7, 1.24, 0.7, 0.02);
  for (let i = 0; i < 12; i++) if (i % 2) pen.flat(roof, -0.62 + (i * 1.24) / 12, -0.67, 1.24 / 12, 0.075);
  pen.box(gap, -0.42, -0.5, 0.36, 0.5, [0.18, 0.18, 0, 0]);
  pen.disc(withAlpha(near(look, 48, 0.8), 0.9), -0.24, -0.34, 0.05);
  for (const x of [0.16, 0.42]) {
    pen.ball(near(look, 48, 0.84), x, -0.32, 0.09);
    pen.line(look.ink, 0.014, [x, -0.41], [x, -0.23]);
    pen.line(look.ink, 0.014, [x - 0.09, -0.32], [x + 0.09, -0.32]);
  }
  // The night: a long cloak with stars and a moon for a face
  const cloak = distinct(wall, [near(look, 235, 0.32), look.ink, look.pale], 70);
  pen.at(-0.5, 0.05, 0.92, (p) => {
    const trace = (c: Ctx) => {
      c.moveTo(-0.08, -0.66);
      c.bezierCurveTo(-0.26, -0.6, -0.26, -0.2, -0.34, 0);
      c.lineTo(0.3, 0);
      c.bezierCurveTo(0.24, -0.24, 0.24, -0.6, 0.08, -0.66);
      c.closePath();
    };
    p.form(cloak, trace);
    const gold = distinct(cloak, [near(look, 48, 0.85), look.pale, look.ink], 60);
    p.clip(trace, () => {
      for (const [x, y, s] of [[-0.1, -0.48, 0.045], [0.1, -0.36, 0.05], [-0.14, -0.22, 0.055], [0.06, -0.12, 0.045], [-0.24, -0.06, 0.04], [0.2, -0.2, 0.03]]) star(p, gold, x, y, s);
    });
    const skin = near(look, 50, 0.88);
    p.ball(skin, 0, -0.8, 0.17);
    const line = distinct(skin, [look.ink, look.pale], 90);
    for (const s of [-1, 1]) p.arc(line, 0.016, 0.04 + s * 0.065, -0.82, 0.028, 0.1, Math.PI - 0.1);
    p.arc(line, 0.016, 0.04, -0.76, 0.035, 0.2, Math.PI - 0.2);
    p.poly(cloak, [[-0.2, -0.9], [0.18, -0.93], [0.02, -1.08], [-0.16, -1.24]]);
    star(p, gold, -0.17, -1.25, 0.05);
    // A lantern that is not lit yet
    p.limb(cloak, [[0.13, -0.5], [0.24, -0.4], [0.32, -0.46]], [0.05, 0.035]);
    p.line(look.ink, 0.014, [0.33, -0.46], [0.33, -0.38]);
    p.box(gold, 0.27, -0.38, 0.12, 0.15, 0.02);
  });
}

const ITEMS: readonly { wide: number; draw: (pen: Pen, site: Site) => void; up: number }[] = [
  { wide: 2.62, draw: pond, up: -0.42 },
  { wide: 2.0, draw: hanging, up: 0.06 },
  { wide: 2.62, draw: pond, up: -0.42 },
  { wide: 1.5, draw: dome, up: 0 },
];

// scheme-mode: semantic — evening sky and mountains in cool tints, glass in blue, rings and people in the full palette
export const telescopeMirrorPolishers: PatternGenerator = {
  name: 'telescope-mirror-polishers',
  displayName: 'Telescope Mirror Polishers',
  description:
    'On the mountain a mirror as large as a pond is polished: the crew slides over it in felt shoes and everybody sees himself upside down, one has found a star and wipes it away by mistake, a bird fixes its feathers, and the night waits at the door.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const size = getParam(options, paramDefs, 'mirrorSize');
    const clear = getParam(options, paramDefs, 'reflections');
    const crew = getParam(options, paramDefs, 'crew');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const crewAt = forkPlaces(rand);
    const skyAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.37, 108, 0.012);

    const colors = look.brights;
    const start = Math.floor(first * 40);
    const down = 2.12;
    const offY = 0.9 + (slideY - 0.5) * 0.5;
    const reach = halfX + 0.1;
    const blue = single ? lerpColor(ink, pale, 0.55) : near(look, 212, 0.52);
    const glass: Site['glass'] = [lerpColor(blue, ink, 0.25), blue, lerpColor(blue, pale, 0.24)];
    for (const row of repeats(offY, down, halfY, 0.7)) {
      const base = offY + row * down;
      const [from, shift] = rolls(skyAt(row, 0), 2);
      const air = single ? lerpColor(bg, night ? pale : ink, 0.06) : lerpColor(bg, near(look, [262, 25, 205][wrap(row + start, 3)], 0.6), night ? 0.16 : 0.3);
      pen.flat(air, -reach, base + 0.42 - down, reach * 2, down);
      const spark = distinct(air, [near(look, 48, 0.8), pale, ink], 40);
      for (const i of repeats(shift, 0.46, halfX)) {
        const [dx, dy, r] = rolls(skyAt(row, i, 1), 3);
        star(pen, spark, shift + (i + dx) * 0.46, base - 1.6 + dy * 0.7, 0.028 + r * 0.045, r < 0.3 ? 5 : 4);
      }
      // Mountains with snow
      const rock = lerpColor(air, single ? ink : near(look, 225, 0.42), night ? 0.34 : 0.42);
      for (const i of repeats(shift, 1.15, halfX, 1.2)) {
        const [h, dx] = rolls(skyAt(row, i, 2), 2);
        const [x, top] = [shift + (i + dx * 0.3) * 1.15, base - 0.72 - h * 0.42];
        pen.facet(rock, [x - 0.95, base], [x, top], [x + 0.95, base]);
        const w = 0.95 / (base - top);
        pen.facet(lerpColor(rock, pale, night ? 0.35 : 0.7), [x, top], [x + 0.2 * w, top + 0.2], [x + 0.07 * w, top + 0.15], [x - 0.02, top + 0.25], [x - 0.09 * w, top + 0.15], [x - 0.2 * w, top + 0.2]);
      }
      const ground = lerpColor(lerpColor(bg, single ? (night ? pale : ink) : near(look, 40, 0.6), night ? 0.3 : 0.4), ink, night ? 0.2 : 0.02);
      pen.flat(ground, -reach, base - 0.24, reach * 2, 0.67);
      for (const i of repeats(shift, 0.37, halfX)) {
        const [dx, dy] = rolls(skyAt(row, i, 3), 2);
        pen.disc(lerpColor(ground, ink, 0.14), shift + (i + dx) * 0.37, base - 0.14 + dy * 0.52, 0.035, 0.014);
      }
      for (const { item, x, index } of chain(ITEMS, (slideX + from) * 8.7, halfX, 1.5)) {
        const place = (k: number) => crewAt(row, index, k);
        const site: Site = {
          look, colors, air, glass, crew, clear,
          serial: index + row * 3 + start,
          someone: (k) => outfitOf(look, place(k + 1), glass[1], index * 2 + k + row),
          early: (k) => rolls(place(100 + k), 1)[0],
        };
        pen.at(x, base + item.up + (item.draw === pond ? 0.3 : 0), size, (p) => item.draw(p, site));
      }
    }
    ctx.restore();
  },
};
