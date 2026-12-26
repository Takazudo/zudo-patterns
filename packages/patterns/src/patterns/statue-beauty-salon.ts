import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'statueSize', label: 'Statue Size', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'treatments', label: 'Treatments', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'salon', label: 'Salon', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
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

// ── Marble ─────────

/** The four tones of one block */
interface Stone {
  base: string;
  hair: string;
  fold: string;
  line: string;
}

interface Carved {
  /** Where the hands are. Without one the arm has been lost. */
  hands?: readonly [Dot | null, Dot | null];
  arms?: readonly [number, number];
  face?: number;
  nod?: number;
  mood?: Mood;
  style?: number;
  beard?: number;
  sash?: boolean;
  noNose?: boolean;
  hat?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
}

/** Draws in soft stone tones instead of ink */
const inStone = (pen: Pen, { line }: Stone, draw: (pen: Pen) => void) => draw(new Pen(pen.ctx, { ...pen.look, ink: line }, pen.pixel, pen.rim, pen.flatColor));

const crack = (p: Pen, stone: Stone, ...points: Dot[]) => p.line(stone.line, 0.011, ...points);

function stoneHead(p: Pen, stone: Stone, x: number, y: number, size: number, { face = 0, nod = 0, mood = 'calm', style = 4, beard = 0, noNose = false, hat }: Carved) {
  p.at(x, y, size, (h) => {
    drawHead(h, { skin: stone.base, hair: stone.hair, style, beard, specs: false }, face, false, mood);
    if (noNose) h.poly(stone.hair, [[face * 0.4 - 0.2, 0.3], [face * 0.4 - 0.08, 0.06], [face * 0.4 + 0.12, 0.12], [face * 0.4 + 0.18, 0.34]], 0.05);
    h.line(stone.line, 0.07, [0.5, -0.66], [0.36, -0.4], [0.52, -0.24]);
    hat?.(h);
  }, nod, false, Math.max(0.1, p.rim / size));
}

/** A standing figure in a long robe, one unit tall, feet at zero */
function statue(pen: Pen, stone: Stone, own: Carved = {}) {
  const { hands = [null, null], arms = [1, -1], face = 0, sash = true, held } = own;
  inStone(pen, stone, (p) => {
    const { base, hair, fold, line } = stone;
    const arm = (i: 0 | 1) => {
      const k = i ? 1 : -1;
      const start: Dot = [k * 0.092, -0.735];
      const to = hands[i];
      if (!to) {
        const end: Dot = [k * 0.135, -0.64];
        p.limb(base, [start, end], [0.042, 0.042]);
        p.ball(hair, end[0] + k * 0.008, end[1] + 0.02, 0.036, 0.022, -k * 0.35, 0.008);
        return;
      }
      const joint = elbow(start, to, 0.165, 0.165, arms[i]);
      p.limb(base, [start, joint, to], [0.042, 0.034, 0.025]);
      p.ball(base, to[0], to[1], 0.032);
      const thing = held?.[i];
      if (thing) pen.at(to[0], to[1], 1, thing);
    };
    for (const k of [-1, 1]) p.ball(base, k * 0.06 + face * 0.02, -0.014, 0.05, 0.026);
    if (face) arm(face > 0 ? 0 : 1);
    const robe = (c: Ctx) => {
      c.moveTo(-0.1, -0.76);
      c.quadraticCurveTo(-0.06, -0.81, 0, -0.8);
      c.quadraticCurveTo(0.06, -0.81, 0.1, -0.76);
      c.bezierCurveTo(0.12, -0.64, 0.07, -0.56, 0.09, -0.48);
      c.bezierCurveTo(0.15, -0.36, 0.13, -0.16, 0.16, -0.03);
      for (let i = 0; i < 6; i++) c.quadraticCurveTo(0.133 - i * 0.053, 0.012, 0.107 - i * 0.053, -0.03);
      c.bezierCurveTo(-0.13, -0.16, -0.15, -0.36, -0.09, -0.48);
      c.bezierCurveTo(-0.07, -0.56, -0.12, -0.64, -0.1, -0.76);
    };
    p.form(base, robe);
    p.clip(robe, () => {
      for (const [a, b, c] of [[-0.05, -0.07, -0.11], [-0.02, -0.02, -0.05], [0.02, 0.03, 0.01], [0.05, 0.08, 0.07], [0.07, 0.12, 0.12]]) p.curve(fold, 0.02, [[a, -0.54], [b, -0.3], [c, 0]]);
      for (const x of [-0.05, 0, 0.05]) p.curve(fold, 0.015, [[x * 1.4, -0.78], [x * 0.7, -0.66], [x * 1.1, -0.56]]);
      if (sash) {
        p.poly(hair, [[-0.14, -0.78], [-0.05, -0.8], [0.17, -0.44], [0.17, -0.2], [-0.02, -0.38], [-0.12, -0.6]]);
        for (const d of [0, 0.05, 0.1]) p.curve(line, 0.01, [[-0.1 + d * 0.3, -0.76 + d * 0.2], [0, -0.55 + d], [0.17, -0.38 + d]]);
      } else p.limb(hair, [[-0.12, -0.53], [0.12, -0.53]], [0.018, 0.018]);
    });
    crack(p, stone, [-0.13, -0.1], [-0.08, -0.16], [-0.09, -0.21], [-0.05, -0.25]);
    p.limb(base, [[0, -0.76], [0, -0.84]], [0.034, 0.03], 0);
    stoneHead(p, stone, face * 0.014, -0.9, 0.112, own);
    if (!face) arm(0);
    arm(face ? (face > 0 ? 1 : 0) : 1);
  });
}

/** Head and shoulders on a foot. Stands at zero, about 0.62 tall. */
function bust(pen: Pen, stone: Stone, own: Carved = {}) {
  inStone(pen, stone, (p) => {
    const { base, fold, hair } = stone;
    p.poly(hair, [[-0.1, 0], [0.1, 0], [0.05, -0.08], [-0.05, -0.08]]);
    const chest: Dot[] = [[0, -0.05], [-0.16, -0.12], [-0.21, -0.24], [-0.14, -0.3], [-0.05, -0.33], [0.05, -0.33], [0.14, -0.3], [0.21, -0.24], [0.16, -0.12]];
    p.blob(base, chest);
    p.clip((c) => traceSmooth(c, chest), () => {
      p.poly(hair, [[-0.24, -0.34], [-0.1, -0.33], [0.16, -0.04], [0, 0], [-0.24, -0.1]]);
      for (const d of [0, 0.05, 0.1]) p.curve(fold, 0.014, [[-0.13 - d, -0.32], [-0.04 - d, -0.18], [0.1 - d, -0.05]]);
    });
    p.limb(base, [[0, -0.28], [0, -0.38]], [0.05, 0.045], 0);
    crack(p, stone, [0.17, -0.26], [0.11, -0.22], [0.12, -0.17]);
    stoneHead(p, stone, 0, -0.47, 0.155, own);
  });
}

/** A block to stand on. The top is at -high. */
function plinth(pen: Pen, color: string, wide: number, high: number) {
  const edge = Math.min(0.05, high * 0.3);
  pen.box(color, -wide / 2 + 0.02, -high, wide - 0.04, high, 0);
  pen.flat(light(pen.look, color, 0.3), -wide / 2 + 0.05, -high + edge * 1.6, wide - 0.1, Math.max(0.01, high - edge * 3.2));
  pen.box(color, -wide / 2 - 0.01, -high, wide + 0.02, edge, 0.008);
  pen.box(color, -wide / 2 - 0.01, -edge, wide + 0.02, edge, 0.008);
}

// ── The salon ─────────

interface Salon {
  look: Look;
  stone: Stone;
  metal: string;
  wood: string;
  white: string;
  any: (k: number) => string;
  person: (pen: Pen, k: number, pose: Partial<Pose>, change?: Partial<Wear>, extra?: Extras) => void;
}
type Room = (pen: Pen, salon: Salon) => void;

const comb = (color: string) => (h: Pen) => {
  h.box(color, -0.02, -0.12, 0.035, 0.16, 0.01, 0.008);
  for (let i = 0; i < 5; i++) h.line(color, 0.012, [0.01, -0.11 + i * 0.027], [0.055, -0.11 + i * 0.027]);
};

/** The hood of a dryer on its stand. The middle of the opening is at zero. */
function dryer(pen: Pen, { metal, any, look }: Salon, k: number, foot: number) {
  const shell = any(k);
  pen.limb(metal, [[0.27, foot], [0.27, -0.2], [0.14, -0.3]], [0.017, 0.016, 0.016]);
  pen.ball(metal, 0.27, foot, 0.12, 0.025);
  pen.form(shell, (c) => {
    c.moveTo(-0.22, 0.03);
    c.bezierCurveTo(-0.24, -0.42, 0.24, -0.42, 0.22, 0.03);
    c.closePath();
  });
  pen.box(metal, -0.24, 0, 0.48, 0.05, 0.02);
  pen.limb(light(look, shell, 0.55), [[-0.15, -0.08], [-0.11, -0.2]], [0.014, 0.018], 0);
  for (const x of [0, 0.05, 0.1]) pen.disc(deep(look, shell, 0.5), x, -0.16, 0.013);
}

function chair(pen: Pen, color: string, metal: string) {
  pen.limb(metal, [[0, 0], [0, -0.24]], [0.03, 0.026]);
  pen.ball(metal, 0, -0.01, 0.17, 0.03);
  pen.box(color, 0.1, -0.68, 0.1, 0.48, 0.04);
  pen.box(color, -0.18, -0.32, 0.38, 0.1, 0.04);
}

const ROOMS: readonly Room[] = [
  (pen, s) => { // A new nose, please: five to choose from
    pen.at(-0.27, 0, 1, (p) => {
      plinth(p, s.stone.hair, 0.38, 0.12);
      p.at(0, -0.12, 1, (q) => statue(q, s.stone, { face: 0.5, noNose: true, style: 1, hands: [[-0.14, -0.46], [0.16, -0.7]], arms: [1, 1], mood: 'calm' }));
    });
    pen.at(0.36, 0, 0.88, (p) => s.person(p, 1, { hands: [[-0.2, -0.62], [0.1, -0.5]], arms: [1, -1], face: -0.5, feet: [[-0.09, 0], [0.08, 0]] }, { child: false, specs: true }, { lap: (q) => {
      q.poly(s.wood, [[-0.42, -0.78], [0.02, -0.7], [0.0, -0.42], [-0.44, -0.5]]);
      q.poly(s.white, [[-0.4, -0.75], [0, -0.68], [-0.02, -0.45], [-0.42, -0.52]], 0.008);
      const shapes: readonly (readonly [number, number, number, number])[] = [[-0.34, -0.66, 0.026, 0.05], [-0.23, -0.64, 0.04, 0.035], [-0.12, -0.62, 0.022, 0.06], [-0.28, -0.555, 0.045, 0.028], [-0.14, -0.53, 0.032, 0.04]];
      for (const [x, y, rx, ry] of shapes) q.poly(s.stone.hair, [[x, y - ry], [x + rx, y + ry * 0.6], [x + rx * 0.3, y + ry], [x - rx, y + ry * 0.7]], 0.012);
    } }));
  },
  (pen, s) => { // Curls of fresh plaster for the bust
    pen.at(0.22, 0, 1, (p) => {
      plinth(p, s.any(1), 0.42, 0.42);
      p.at(0, -0.42, 1.12, (q) => bust(q, s.stone, { face: -0.2, style: 6, mood: 'smile', hat: (h) => {
        for (const [x, y] of [[-0.86, -0.44], [-0.6, -0.86], [-0.14, -1.08], [0.36, -1.0], [0.76, -0.66]]) {
          h.ball(s.stone.base, x, y, 0.34, 0.34);
          h.stroke(s.stone.line, 0.08, (c) => {
            for (let i = 0; i <= 14; i++) c.lineTo(...polar(0.03 + i * 0.015, i * 0.7, x, y));
          });
        }
      } }));
    });
    pen.at(-0.34, 0, 1, (p) => {
      p.box(s.wood, -0.19, -0.2, 0.38, 0.06, 0.02);
      for (const x of [-0.13, 0.13]) p.limb(s.wood, [[x, -0.16], [x * 1.2, 0]], [0.02, 0.018]);
      p.at(0, -0.2, 0.84, (q) => s.person(q, 1, { neck: [0.03, -0.78], hands: [[-0.12, -0.5], [0.32, -0.88]], arms: [1, 1], face: 0.6, feet: [[-0.09, 0], [0.08, 0]] }, { child: false }, { held: [(h) => {
        h.form(s.any(2), (c) => {
          c.arc(0, -0.04, 0.1, 0, Math.PI);
          c.closePath();
        });
        h.ball(s.white, 0, -0.05, 0.1, 0.035);
      }, (h) => {
        h.ball(s.white, 0.04, -0.03, 0.05);
        h.arc(s.stone.line, 0.012, 0.04, -0.03, 0.026, 0, 4);
      }] }));
    });
  },
  (pen, s) => { // Which arms suit her
    pen.at(-0.34, 0, 1, (p) => {
      plinth(p, s.stone.hair, 0.36, 0.1);
      p.at(0, -0.1, 1, (q) => statue(q, s.stone, { face: 0.3, style: 1, mood: 'smile' }));
    });
    // The rack
    for (const x of [0.02, 0.62]) pen.limb(s.metal, [[x, 0], [x, -0.98]], [0.016, 0.014]);
    pen.limb(s.metal, [[0, -0.98], [0.64, -0.98]], [0.016, 0.016]);
    const bends: readonly Dot[][] = [[[0, 0], [0.03, 0.2], [0.1, 0.36]], [[0, 0], [-0.05, 0.17], [0.09, 0.28]], [[0, 0], [0.02, 0.2], [-0.04, 0.38]]];
    inStone(pen, s.stone, (q) => bends.forEach((bend, i) => q.at(0.13 + i * 0.13, -0.95, 1, (a) => {
      a.line(s.metal, 0.016, [0, -0.03], [0, 0.03]);
      a.limb(i % 2 ? s.stone.hair : s.stone.base, bend, [0.042, 0.034, 0.024]);
      const [hx, hy] = bend[2];
      a.ball(i % 2 ? s.stone.hair : s.stone.base, hx, hy, 0.032);
      for (const k of [-1, 0, 1]) a.limb(i % 2 ? s.stone.hair : s.stone.base, [[hx + k * 0.014, hy + 0.02], [hx + k * 0.024, hy + 0.055]], [0.009, 0.008], 0.008);
    })));
    pen.at(0.42, 0, 0.8, (p) => s.person(p, 2, { hands: [[-0.26, -0.62], [0.14, -0.5]], arms: [1, -1], face: -0.5, feet: [[-0.08, 0], [0.08, 0]] }, { cut: 'dress', child: false, style: 5 }, { held: [(h) => inStone(h, s.stone, (q) => {
      q.limb(s.stone.base, [[0.08, 0.05], [-0.1, 0.0], [-0.2, -0.16]], [0.044, 0.036, 0.026]);
      q.ball(s.stone.base, -0.21, -0.19, 0.036);
    }), null] }));
  },
  (pen, s) => { // The lion has his mane set
    const { stone, look } = s;
    pen.at(0.14, 0, 1, (p) => {
      plinth(p, s.any(0), 0.98, 0.18);
      p.at(0, -0.18, 1, (q) => inStone(q, stone, (l) => {
        l.limb(stone.base, [[0.4, -0.12], [0.52, -0.3], [0.44, -0.44]], [0.03, 0.026, 0.022]);
        l.ball(stone.hair, 0.43, -0.47, 0.06, 0.07);
        l.blob(stone.base, [[-0.2, -0.42], [0.1, -0.38], [0.36, -0.36], [0.46, -0.14], [0.4, 0], [-0.2, 0]]);
        l.blob(stone.base, [[0.14, -0.2], [0.32, -0.24], [0.42, -0.08], [0.3, 0], [0.12, -0.02]]);
        for (const x of [-0.42, -0.2]) {
          l.limb(stone.base, [[x + 0.16, -0.12], [x, -0.045]], [0.07, 0.05]);
          l.ball(stone.base, x - 0.02, -0.045, 0.075, 0.048);
        }
        l.at(-0.24, -0.52, 0.2, (h) => {
          for (let i = 0; i < 13; i++) {
            const [x, y] = polar(1.22, i * 0.4833 + 0.2);
            h.ball(stone.hair, x, y, 0.44, 0.44);
            h.arc(stone.line, 0.07, x, y, 0.2, 0, 4.4);
          }
          for (const k of [-1, 1]) h.ball(stone.base, k * 0.66, -0.76, 0.28);
          h.ball(stone.base, 0, 0, 0.98, 0.94);
          for (const k of [-1, 1]) {
            h.arc(stone.line, 0.1, k * 0.4, -0.2, 0.16, 0.1, Math.PI - 0.1);
            h.disc(light(look, stone.base, 0.6), k * 0.2, 0.4, 0.28, 0.24);
            h.arc(stone.line, 0.08, k * 0.15, 0.38, 0.15, 0.1, Math.PI - 0.1);
          }
          h.poly(stone.line, [[-0.18, 0.12], [0.18, 0.12], [0, 0.32]], 0);
          for (const [i, a] of [3.6, 4.3, 5.0, 5.7].entries()) {
            const [x, y] = polar(1.34, a);
            h.at(x, y, 1, (c) => c.box(s.any(1 + (i % 2)), -0.34, -0.2, 0.68, 0.4, 0.14), a + Math.PI / 2);
          }
        }, 0, false, 0.08);
      }));
    });
    pen.at(-0.55, 0, 0.88, (p) => s.person(p, 1, { neck: [0.02, -0.78], hands: [[-0.14, -0.48], [0.2, -0.82]], arms: [1, 1], face: 0.6, feet: [[-0.09, 0], [0.07, 0]] }, { child: false, cut: 'coat' }, { held: [null, (h) => {
      h.limb(s.wood, [[0, 0.02], [0.02, 0.1]], [0.02, 0.018]);
      h.poly(s.any(3), [[-0.05, -0.05], [0.1, -0.045], [0.16, -0.075], [0.16, 0.035], [0.1, 0.01], [-0.05, 0.02]]);
    }] }));
  },
  (pen, s) => { // The pigeon has to go
    pen.at(0.2, 0, 1, (p) => {
      plinth(p, s.stone.hair, 0.4, 0.1);
      p.at(0, -0.1, 1, (q) => statue(q, s.stone, { face: -0.3, style: 7, beard: 2, mood: 'sour', hands: [[-0.17, -0.5], [0.2, -0.52]] }));
    });
    pen.at(0.22, -1.1, 0.27, (b) => plumpBird(b, lerpColor(near(s.look, 215, 0.5), s.look.pale, 0.35), lerpColor(s.look.ink, s.look.pale, 0.4), s.any(2)), 0, true, 0.05);
    pen.at(-0.38, 0, 0.76, (p) => s.person(p, 1, { neck: [0.02, -0.78], hands: [[0.08, -0.62], [0.24, -0.8]], arms: [1, 1], face: 0.6, nod: -0.16, feet: [[-0.12, 0], [0.1, 0]] }, { child: true, beard: 0 }, { mood: 'open' }));
    pen.limb(s.wood, [[-0.38, -0.32], [-0.06, -0.94]], [0.014, 0.014]);
    pen.at(-0.05, -0.95, 1, (b) => {
      b.poly(near(s.look, 46, 0.74), [[-0.05, 0], [0.05, 0], [0.09, -0.2], [-0.09, -0.2]]);
      b.line(s.any(1), 0.022, [-0.06, -0.06], [0.06, -0.06]);
      for (const x of [-0.04, 0, 0.04]) b.line(deep(s.look, near(s.look, 46, 0.74), 0.4), 0.01, [x * 0.8, -0.08], [x * 1.4, -0.19]);
    }, 0.46);
  },
  (pen, s) => { // The discus thrower puts the plate down and has tea on it
    const { stone } = s;
    const [x, y] = [0.4, -0.4];
    pen.limb(s.metal, [[x, 0], [x, y]], [0.022, 0.02]);
    pen.ball(s.metal, x, -0.01, 0.15, 0.03);
    pen.ball(stone.hair, x, y - 0.01, 0.27, 0.07);
    pen.ball(stone.base, x, y - 0.03, 0.27, 0.066);
    pen.at(x - 0.1, y - 0.03, 0.72, (c) => pot5(c, s.any(1), s.white));
    pen.at(x + 0.13, y - 0.03, 1, (c) => {
      c.poly(s.white, [[-0.08, 0], [0.08, 0], [0.08, -0.08], [-0.08, -0.08]]);
      c.box(s.any(0), -0.08, -0.12, 0.16, 0.045, 0.01);
      c.ball(s.any(2), 0, -0.14, 0.026);
    });
    pen.at(-0.02, 0, 1, (p) => {
      chair(p, s.any(3), s.metal);
      inStone(p, stone, (q) => drawPerson(q, { skin: stone.base, hair: stone.hair, top: stone.base, low: stone.hair, trim: stone.fold, shoe: stone.base, style: 4, beard: 0, cut: 'skirt', cloth: 4, wide: 1.2, child: false, specs: false }, posed({ hip: [0, -0.36], neck: [0.05, -0.68], hands: [[-0.16, -0.38], [0.27, -0.5]], arms: [1, -1], face: 0.4, feet: [[0.12, 0], [0.2, 0]], legs: [-1, -1] }), { mood: 'smile' }));
    });
    pen.at(-0.46, 0, 0.82, (p) => s.person(p, 1, { neck: [0.03, -0.78], hands: [[0.18, -0.68], [0.28, -0.74]], arms: [1, 1], face: 0.6, feet: [[-0.09, 0], [0.08, 0]] }, { child: false, style: 3 }, { mood: 'smile', lap: (q) => {
      q.poly(s.any(1), [[0.14, -0.74], [0.3, -0.8], [0.36, -0.66], [0.32, -0.44], [0.18, -0.5]]);
      for (const t of [0.1, 0.3]) q.line(s.white, 0.018, [0.16 + t * 0.1, -0.5 - t * 0.1], [0.34, -0.5 - t * 0.6]);
    } }));
  },
  (pen, s) => { // Under the hood with a magazine
    const { stone } = s;
    pen.at(0.08, 0, 1, (p) => {
      chair(p, s.any(0), s.metal);
      inStone(p, stone, (q) => drawPerson(q, { skin: stone.base, hair: stone.hair, top: stone.hair, low: stone.hair, trim: stone.fold, shoe: stone.base, style: 5, beard: 0, cut: 'dress', cloth: 0, wide: 1.15, child: false, specs: false }, posed({ hip: [0, -0.36], neck: [0.02, -0.68], hands: [[-0.26, -0.46], [-0.2, -0.54]], arms: [1, 1], face: -0.3, feet: [[-0.2, 0], [-0.12, 0]], legs: [1, 1] }), { mood: 'smile', print: (t) => {
        for (const x of [-0.06, 0, 0.06]) t.curve(stone.line, 0.012, [[x, -0.66], [x * 0.7, -0.4], [x * 1.5, -0.08]]);
      }, lap: (t) => {
        t.poly(s.any(2), [[-0.36, -0.64], [-0.2, -0.6], [-0.16, -0.4], [-0.32, -0.44]]);
        t.poly(s.white, [[-0.2, -0.6], [-0.06, -0.63], [-0.03, -0.43], [-0.16, -0.4]]);
        t.disc(s.any(1), -0.27, -0.53, 0.035);
      } }));
      p.at(0.02, -0.87, 0.94, (d) => dryer(d, s, 1, 0.92));
    });
    // The youngest looks after the toes
    pen.at(-0.42, 0, 0.72, (p) => s.person(p, 1, { hip: [-0.04, -0.2], neck: [0.03, -0.5], hands: [[0.14, -0.2], [0.26, -0.18]], arms: [-1, -1], face: 0.6, nod: 0.12, feet: [[-0.14, 0], [0.12, 0]], legs: [-1, -1] }, { child: true, beard: 0 }, { held: [null, (h) => {
      h.limb(s.wood, [[0, 0], [0.09, 0.05]], [0.011, 0.01]);
      h.disc(s.any(0), 0.1, 0.055, 0.016);
    }] }));
  },
  (pen, s) => { // Two old friends and all the news
    plinth(pen, s.any(1), 1.04, 0.36);
    for (const [k, i] of [[-1, 0], [1, 1]] as const) pen.at(k * 0.27, -0.36, 1, (p) => {
      bust(p, i ? { ...s.stone, base: s.stone.hair, hair: s.stone.base } : s.stone, { face: -k * 0.7, style: 6, beard: i ? 0 : 2, mood: i ? 'laugh' : 'open' });
      if (i) p.at(0, -0.47, 0.155, (h) => { // A towel around the hair
        h.blob(s.any(0), [[-1.06, -0.2], [-0.9, -0.86], [-0.3, -1.3], [0.4, -1.7], [0.94, -1.3], [0.9, -0.7], [1.06, -0.2], [0, -0.52]]);
        h.curve(deep(s.look, s.any(0), 0.35), 0.09, [[-0.8, -0.6], [0, -0.9], [0.7, -1.34]]);
        h.curve(deep(s.look, s.any(0), 0.35), 0.09, [[0.8, -0.5], [0.2, -0.9], [-0.2, -1.2]]);
      }, 0, false, 0.09);
      else p.at(0, -0.6, 0.86, (d) => dryer(d, s, 2, 0.7), 0, true);
    });
    pen.at(0, -0.36, 0.5, (c) => pot5(c, s.any(3), s.white));
  },
  (pen, s) => { // Wings combed out
    const { stone } = s;
    pen.at(0.18, 0, 1, (p) => {
      plinth(p, s.any(2), 0.42, 0.34);
      p.at(0, -0.34, 0.76, (q) => {
        inStone(q, stone, (w) => {
          for (const k of [-1, 1]) {
            w.blob(stone.hair, [[k * 0.03, -0.7], [k * 0.2, -0.98], [k * 0.46, -0.96], [k * 0.42, -0.7], [k * 0.3, -0.46], [k * 0.12, -0.46]]);
            for (let i = 0; i < 4; i++) w.curve(stone.line, 0.016, [[k * (0.14 + i * 0.03), -0.84 + i * 0.05], [k * (0.3 + i * 0.01), -0.82 + i * 0.09], [k * (0.4 - i * 0.03), -0.72 + i * 0.07]]);
          }
        });
        inStone(q, stone, (w) => drawPerson(w, { skin: stone.base, hair: stone.hair, top: stone.base, low: stone.base, trim: stone.fold, shoe: stone.base, style: 4, beard: 0, cut: 'dress', cloth: 4, wide: 1.35, child: true, specs: false }, posed({ hands: [[-0.17, -0.5], [0.2, -0.6]], face: -0.2, feet: [[-0.07, 0], [0.09, 0]] }), { mood: 'laugh' }));
      });
    });
    pen.at(-0.36, 0, 0.94, (p) => s.person(p, 1, { neck: [0.02, -0.78], hands: [[-0.12, -0.48], [0.26, -0.8]], arms: [1, 1], face: 0.6, feet: [[-0.09, 0], [0.08, 0]] }, { child: false, cut: 'coat', style: 1, hair: distinct(s.look.skins[1], [lerpColor(s.look.pale, s.look.ink, 0.16)], 0) }, { mood: 'calm', held: [null, comb(s.any(1))] }));
  },
  (pen, s) => { // The philosopher gets his beard plaited
    pen.at(-0.2, 0, 1, (p) => {
      plinth(p, s.stone.hair, 0.42, 0.44);
      p.at(0, -0.44, 1.1, (q) => {
        bust(q, s.stone, { face: 0.2, style: 6, beard: 2, mood: 'calm' });
        inStone(q, s.stone, (b) => {
          for (const x of [-0.06, 0.03, 0.12]) {
            for (let i = 0; i < 4; i++) b.ball(s.stone.hair, x + (i % 2 ? 0.008 : -0.008), -0.3 + i * 0.045, 0.032 - i * 0.003, 0.028);
          }
        });
        for (const [i, x] of [-0.06, 0.03, 0.12].entries()) for (const k of [-1, 1]) q.poly(s.any(i), [[x, -0.12], [x + k * 0.04, -0.15], [x + k * 0.04, -0.09]], 0.008);
      });
    });
    pen.at(0.32, 0, 0.9, (p) => s.person(p, 1, { neck: [-0.03, -0.78], hands: [[-0.32, -0.66], [0.1, -0.52]], arms: [1, -1], face: -0.6, feet: [[-0.08, 0], [0.09, 0]] }, { child: false, cut: 'skirt', style: 2, beard: 0 }, { mood: 'smile', held: [null, comb(s.any(2))] }));
  },
  (pen, s) => { // Cracks are filled up on the ladder
    pen.at(0.2, 0, 1, (p) => {
      plinth(p, s.any(1), 0.42, 0.16);
      p.at(0, -0.16, 1.08, (q) => statue(q, s.stone, { face: -0.2, style: 1, mood: 'closed', hands: [[-0.15, -0.44], null] }));
    });
    for (const x of [-0.5, -0.22]) pen.limb(s.wood, [[x, 0], [x + 0.05, -0.62]], [0.018, 0.016]);
    for (const y of [-0.14, -0.3, -0.46, -0.6]) pen.limb(s.wood, [[-0.5 - y * 0.08, y], [-0.22 - y * 0.08, y]], [0.014, 0.014]);
    pen.at(-0.32, -0.46, 0.74, (p) => s.person(p, 1, { neck: [0.03, -0.78], hands: [[-0.12, -0.5], [0.3, -0.76]], arms: [1, 1], face: 0.6, feet: [[-0.08, 0], [0.09, 0]] }, { child: false, cut: 'trousers', beard: 1 }, { mood: 'closed', held: [(h) => {
      h.poly(s.metal, [[-0.09, -0.02], [0.09, -0.02], [0.07, 0.14], [-0.07, 0.14]]);
      h.ball(s.white, 0, -0.02, 0.09, 0.03);
    }, (h) => {
      h.limb(s.wood, [[-0.02, 0.02], [0.05, -0.04]], [0.014, 0.012]);
      h.poly(s.metal, [[0.04, -0.06], [0.08, -0.02], [0.14, -0.13]]);
    }] }));
  },
  (pen, s) => { // Colour on the cheeks, as in the old days
    pen.at(-0.22, 0, 1, (p) => {
      plinth(p, s.stone.hair, 0.4, 0.1);
      p.at(0, -0.1, 1, (q) => statue(q, s.stone, { face: 0.4, sash: false, style: 2, mood: 'smile', hands: [[-0.15, -0.46], [0.13, -0.6]], arms: [1, 1], held: [null, (h) => { // Hand mirror
        h.limb(s.metal, [[0, 0.05], [0.02, -0.06]], [0.013, 0.013]);
        h.ball(s.metal, 0.03, -0.15, 0.08, 0.1, 0.15);
        h.disc(lerpColor(s.white, near(s.look, 200, 0.7), 0.35), 0.03, -0.15, 0.058, 0.078, 0.15);
      }], hat: (h) => {
        for (const x of [-0.28, 0.5]) h.disc(withAlpha(near(s.look, 356, 0.5), 0.75), x + 0.04, 0.36, 0.2, 0.15);
        for (let i = 0; i < 7; i++) h.ball(i % 2 ? s.any(0) : s.any(1), Math.cos(3.4 + i * 0.42) * 0.98, -0.12 + Math.sin(3.4 + i * 0.42) * 0.98, 0.22, 0.22);
      } }));
    });
    pen.at(0.36, 0, 0.88, (p) => s.person(p, 1, { neck: [-0.02, -0.78], hands: [[-0.3, -0.82], [0.13, -0.52]], arms: [-1, -1], face: -0.6, feet: [[-0.09, 0], [0.08, 0]] }, { child: false, cut: 'trousers', cloth: 1 }, { mood: 'open', held: [(h) => {
      h.limb(s.wood, [[0.03, 0.02], [-0.08, -0.04]], [0.011, 0.01]);
      h.ball(near(s.look, 356, 0.5), -0.11, -0.05, 0.034, 0.026);
    }, (h) => {
      h.ball(s.wood, 0.02, -0.01, 0.12, 0.07, -0.2);
      for (const [i, dx] of [-0.05, 0, 0.06].entries()) h.disc(s.any(i), 0.02 + dx, -0.015 - dx * 0.2, 0.022, 0.017);
    }] }));
  },
];

/** A jug for tea or shampoo */
function pot5(pen: Pen, color: string, white: string) {
  pen.arc(color, 0.034, 0.13, -0.14, 0.08, -1.5, 1.5);
  pen.limb(color, [[-0.1, -0.1], [-0.2, -0.2]], [0.03, 0.02]);
  pen.blob(color, [[-0.08, -0.26], [0.08, -0.26], [0.15, -0.12], [0.09, 0], [-0.09, 0], [-0.15, -0.12]]);
  pen.disc(white, -0.05, -0.13, 0.025);
  pen.disc(white, 0.05, -0.13, 0.025);
  pen.ball(white, 0, -0.28, 0.03);
}

// scheme-mode: semantic — pale stone in every palette, rooms and smocks in the bright colours
export const statueBeautySalon: PatternGenerator = {
  name: 'statue-beauty-salon',
  displayName: 'Statue Beauty Salon',
  description:
    'Old marble statues come to the beauty salon: one chooses a new nose, a bust gets curls of fresh plaster, one looks for arms that suit her, a lion has his mane set, a pigeon is told to leave, and the discus thrower finally puts the plate down.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const statueSize = getParam(options, paramDefs, 'statueSize');
    const busy = getParam(options, paramDefs, 'treatments');
    const furnished = getParam(options, paramDefs, 'salon');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, firstRoom, wallRoll] = rolls(forkRand(rand), 4);
    const rooms = mixed(ROOMS, forkRand(rand));
    const roomAt = forkPlaces(rand);
    const peopleAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity') / statueSize ** 0.7, 0.31, 74, 0.013);

    const colors = look.brights;
    const one = colors[0];
    const white = lerpColor(pale, '#ffffff', 0.4);
    const cool = look.single ? ink : lerpColor(near(look, 215, 0.4), ink, 0.35);
    const stone: Stone = { base: lerpColor(white, cool, 0.07), hair: lerpColor(white, cool, 0.24), fold: lerpColor(white, cool, 0.36), line: lerpColor(white, cool, 0.74) };
    const walls = (look.single ? [0.5, 0.36, 0.58, 0.43] : [0, 1, 2, 3, 4]).map((level, i) => {
      if (look.single) return toned(look, one, level);
      const color = colors[wrap(Math.floor(wallRoll * colors.length) + i, colors.length)];
      return lerpColor(toned(look, color, night ? 0.34 : 0.62), night ? bg : pale, night ? 0.2 : 0.12);
    });
    const things = look.single ? [toned(look, one, 0.2), toned(look, one, 0.92), toned(look, one, 0.7)] : colors;
    const metal = look.single ? toned(look, one, 0.8) : lerpColor(near(look, 44, 0.7), lerpColor(ink, pale, 0.7), 0.25);
    const wood = look.single ? toned(look, one, 0.22) : lerpColor(near(look, 24, 0.36), ink, 0.12);

    const [roomX, roomY] = [1.72, 1.78];
    const [baseX, baseY] = [(slideX - 0.5) * roomX, (slideY - 0.5) * roomY];
    const rows = repeats(baseY, roomY, halfY, roomY);
    const columns = repeats(baseX, roomX, halfX, roomX);
    const edge = halfX + 0.2;
    const serial = (c: number, r: number) => c + r * 5 + Math.floor(firstRoom * 60);
    const wallOf = (c: number, r: number) => walls[wrap(c + r * 2, walls.length)];

    // ── Rooms, with what hangs on their walls
    for (const r of rows) for (const c of columns) {
      const [x, y] = [baseX + c * roomX, baseY + r * roomY];
      const own = rolls(roomAt(c, r, 1), 10);
      const wall = wallOf(c, r);
      const soft = lerpColor(wall, night ? pale : white, 0.13);
      pen.flat(wall, x - roomX / 2 - 0.01, y - roomY, roomX + 0.02, roomY + 0.01);
      pen.clip((g) => g.rect(x - roomX / 2, y - roomY + 0.2, roomX, roomY - 0.7), () => {
        ctx.fillStyle = soft;
        ctx.beginPath();
        if (wrap(c + r, 2)) for (let i = 0; i < 9; i++) ctx.rect(x - roomX / 2 + i * 0.2, y - roomY, 0.1, roomY);
        else for (let j = 0; j < 8; j++) for (let i = 0; i < 9; i++) {
          const [px, py] = [x - roomX / 2 + (i + (j % 2) * 0.5) * 0.2, y - roomY + 0.26 + j * 0.16];
          ctx.moveTo(px, py - 0.05);
          ctx.lineTo(px + 0.035, py);
          ctx.lineTo(px, py + 0.05);
          ctx.lineTo(px - 0.035, py);
          ctx.closePath();
        }
        ctx.fill();
      });
      pen.flat(lerpColor(wall, ink, 0.2), x - roomX / 2, y - 0.52, roomX, 0.52);
      pen.flat(lerpColor(wall, white, 0.45), x - roomX / 2, y - 0.54, roomX, 0.035);
      if (own[0] < 0.25 + furnished * 0.7) { // Mirror with lamps
        const mx = x + (own[1] - 0.5) * 0.36;
        const glass = lerpColor(lerpColor(white, near(look, 200, 0.7), 0.42), wall, night ? 0.45 : 0.25);
        const round = own[2] < 0.5;
        const frame = (g: Ctx, more: number) => round ? g.ellipse(mx, y - 0.98, 0.42 + more, 0.42 + more, 0, 0, TAU) : g.roundRect(mx - 0.4 - more, y - 1.4 - more, 0.8 + more * 2, 0.84 + more * 2, 0.08);
        pen.form(metal, (g) => frame(g, 0.06));
        pen.form(glass, (g) => frame(g, 0), 0);
        pen.clip((g) => frame(g, 0), () => {
          for (const [d, w] of [[-0.16, 0.12], [0.1, 0.05]]) pen.facet(withAlpha(white, 0.4), [mx + d, y - 1.6], [mx + d + w, y - 1.6], [mx + d + w - 0.5, y - 0.5], [mx + d - 0.5, y - 0.5]);
        });
        for (let i = 0; i < 8; i++) {
          const a = i * 0.785 + 0.39;
          const [lx, ly] = round ? polar(0.45, a, mx, y - 0.98) : [mx + (i < 4 ? -0.43 : 0.43), y - 1.33 + (i % 4) * 0.23];
          pen.ball(lerpColor(near(look, 48, 0.9), white, 0.4), lx, ly, 0.032, 0.032, 0, 0.01);
        }
      }
      for (const [i, k] of [-1, 1].entries()) if (own[3 + i] < furnished * 0.75) { // Shelf with pots
        const sx = x + k * 0.6;
        const sy = y - 0.86 - own[5] * 0.2;
        pen.box(wood, sx - 0.17, sy, 0.34, 0.035, 0.008);
        for (let j = 0; j < 3; j++) {
          const tone = distinct(wall, [things[wrap(c + j + i, things.length)], things[wrap(c + j + i + 1, things.length)], white], 60);
          const h = 0.08 + wrap(j * 2 + c, 3) * 0.035;
          pen.box(tone, sx - 0.15 + j * 0.1, sy - h, 0.08, h, 0.012);
          pen.box(white, sx - 0.135 + j * 0.1, sy - h - 0.03, 0.05, 0.032, 0.008);
        }
      }
      if (own[6] < furnished * 0.7) { // Plant
        const px = x + (own[7] < 0.5 ? -0.68 : 0.68);
        const green = look.single ? toned(look, one, 0.3) : near(look, 130, 0.42);
        for (const t of [-0.6, -0.3, 0, 0.3, 0.6]) pen.at(px, y - 0.17, 0.34 - Math.abs(t) * 0.1, (p) => p.form(green, (g) => {
          g.moveTo(0, 0);
          g.quadraticCurveTo(-0.24, -0.6, 0, -1);
          g.quadraticCurveTo(0.24, -0.6, 0, 0);
        }, 0.04), t);
        pen.poly(distinct(wall, [things[wrap(c, things.length)], white], 60), [[px - 0.1, y - 0.2], [px + 0.1, y - 0.2], [px + 0.07, y], [px - 0.07, y]]);
      }
    }
    // ── Floors with a moulding below
    for (const r of [...rows, rows[rows.length - 1] + 1]) {
      const y = baseY + r * roomY;
      const [a, b] = [stone.base, look.single ? toned(look, one, 0.3) : lerpColor(near(look, wrap(r, 2) ? 10 : 215, 0.4), ink, 0.15)];
      pen.box(a, -edge, y - 0.03, edge * 2, 0.17, 0);
      ctx.fillStyle = b;
      ctx.beginPath();
      for (const i of repeats(baseX, 0.24, halfX, 0.3)) for (const j of [0, 1]) {
        const x = baseX + (i + j * 0.5) * 0.24;
        const [y0, y1] = [y - 0.03 + j * 0.06, y + 0.03 + j * 0.08];
        ctx.moveTo(x + j * 0.03, y0);
        ctx.lineTo(x + 0.12 + j * 0.03, y0);
        ctx.lineTo(x + 0.15 + j * 0.04, y1);
        ctx.lineTo(x + 0.03 + j * 0.04, y1);
        ctx.closePath();
      }
      ctx.fill();
      pen.box(stone.hair, -edge, y + 0.14, edge * 2, 0.13, 0);
      for (const i of repeats(baseX, 0.14, halfX, 0.2)) pen.disc(i % 2 ? stone.line : stone.fold, baseX + i * 0.14, y + 0.205, i % 2 ? 0.014 : 0.046, 0.042);
      pen.box(stone.base, -edge, y + 0.27, edge * 2, 0.035, 0);
    }
    // ── Columns
    const fluted = (x: number, y: number) => {
      const top = y - roomY + 0.3;
      pen.box(stone.base, x - 0.09, top + 0.16, 0.18, roomY - 0.5, 0);
      for (const d of [-0.05, 0, 0.05]) pen.line(stone.fold, 0.018, [x + d, top + 0.24], [x + d, y - 0.14]);
      pen.box(stone.hair, x - 0.13, y - 0.11, 0.26, 0.07, 0.02);
      pen.box(stone.base, x - 0.15, y - 0.05, 0.3, 0.06, 0.01);
      pen.limb(stone.base, [[x - 0.1, top + 0.11], [x + 0.1, top + 0.11]], [0.05, 0.05]);
      for (const k of [-1, 1]) {
        pen.ball(stone.base, x + k * 0.12, top + 0.13, 0.065);
        pen.arc(stone.line, 0.016, x + k * 0.12, top + 0.13, 0.032, 0, 4.6);
      }
      pen.box(stone.hair, x - 0.17, top, 0.34, 0.06, 0.01);
    };
    for (const r of rows) for (const c of columns) fluted(baseX + (c + 0.5) * roomX, baseY + r * roomY);

    // ── Customers and stylists
    for (const r of rows) for (const c of columns) {
      const own = rolls(roomAt(c, r, 2), 6);
      const [x, y] = [baseX + c * roomX, baseY + r * roomY + 0.03];
      const wall = wallOf(c, r);
      const salon: Salon = {
        look,
        stone,
        metal,
        wood,
        white,
        any: (k) => distinct(wall, [things[wrap(Math.floor(own[0] * things.length) + k, things.length)], things[wrap(Math.floor(own[0] * things.length) + k + 1, things.length)], ink, white], 70),
        person: (p, k, pose, change = {}, extra = {}) => {
          const wear = { ...wearOf(look, peopleAt(c, r, k), wall, things), ...change };
          const smock = distinct(wear.top, [white, things[wrap(k + c, things.length)], ink], 80);
          drawPerson(p, wear, posed(pose), { torso: (t) => {
            t.box(smock, -0.058, 0.1, 0.116, 0.3, 0.02);
            for (const d of [-0.04, 0.04]) t.line(smock, 0.014, [d, 0.11], [d * 0.8, -0.005]);
            t.line(deep(look, smock, 0.35), 0.01, [-0.035, 0.24], [0.035, 0.24]);
          }, ...extra });
        },
      };
      pen.disc(withAlpha(ink, 0.24), x, y - 0.004, 0.62, 0.03);
      if (own[1] < busy) pen.at(x, y, 1, (p) => rooms[wrap(serial(c, r), rooms.length)](p, salon), 0, own[2] < 0.5);
      else pen.at(x, y, 1, (p) => { // Waits for its turn, on a block or in a towel
        if (own[3] < 0.45) {
          plinth(p, salon.any(0), 0.44, 0.14);
          p.at(0, -0.14, 1.04, (q) => statue(q, stone, { face: own[4] - 0.5, style: own[5] < 0.4 ? 1 : own[5] < 0.7 ? 4 : 7, beard: own[5] >= 0.7 ? 2 : 0, sash: own[5] < 0.5, mood: 'calm', hands: own[4] < 0.5 ? [[-0.16, -0.48], [0.16, -0.5]] : [null, [0.17, -0.5]] }));
          return;
        }
        plinth(p, salon.any(0), 0.42, 0.44);
        p.at(0, -0.44, 1.12, (q) => {
          bust(q, stone, { face: own[4] - 0.5, style: own[4] < 0.5 ? 4 : 1, beard: own[5] < 0.4 ? 2 : 0, mood: 'closed' });
          q.blob(salon.any(1), [[-0.23, -0.3], [-0.06, -0.33], [0.06, -0.33], [0.23, -0.3], [0.22, -0.14], [0.1, -0.2], [0, -0.17], [-0.1, -0.2], [-0.22, -0.14]]);
        });
      });
    }
    ctx.restore();
  },
};
