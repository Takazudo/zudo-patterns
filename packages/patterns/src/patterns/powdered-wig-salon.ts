import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'wigSize', label: 'Wig Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'extravagance', label: 'Extravagance', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'powder', label: 'Powder', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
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
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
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
  cut: 'trousers' | 'skirt' | 'dress' | 'coat';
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
    pen.limb(bare ? skin : low, [start, knee, foot], bare ? [0.036, 0.031, 0.024] : [0.054, 0.046, 0.036]);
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
    pen.limb(face && i === (face > 0 ? 0 : 1) ? deep(look, top, 0.16) : top, [start, joint, between(joint, hand, 0.74)], [0.042, 0.035, 0.031]);
    pen.ball(skin, hand[0], hand[1], 0.031);
    const held = extra.held?.[i];
    if (held) pen.at(hand[0], hand[1], 1, held);
  };
  const [rear, front] = (face < 0 ? [1, 0] : [0, 1]) as [0 | 1, 0 | 1];
  if (back) {
    arm(0);
    arm(1);
  } else if (face) arm(rear);
  leg(rear);
  leg(front);
  const [w0, w1] = [0.078 * slim, 0.072 * slim];
  const hem = cut === 'dress' ? 0.3 : cut === 'coat' ? 0.24 : cut === 'skirt' ? 0.22 : 0;
  const flare = cut === 'coat' ? 0.105 : 0.16;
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
  if (pen.pixel > 45) pen.clip(trunk, () => {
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
  const crown = (): void => pen.at(neck[0] + Math.sin(tilt) * size * 1.15 + face * 0.014, neck[1] + 0.012 - Math.cos(tilt) * size * 1.15, size, (head) => drawHead(head, wear, face, back, extra.mood ?? 'smile', extra.hat), tilt, false, Math.max(0.1, pen.rim / size));
  crown();
  if (!back) {
    if (!face) arm(0);
    arm(face ? front : 1);
  }
}

// ── The salon. One unit is about the width of a dress. ─────────

interface Kit {
  look: Look;
  own: readonly number[];
  rand: Rand;
  /** The wall behind */
  back: string;
  tint: (hue: number, level: number) => string;
  /** Bright colours that show before the wall and on the wig */
  any: (k: number) => string;
  wig: string;
  gold: string;
  white: string;
  /** Two colours for clothes, others than next door */
  silk: readonly string[];
  extravagance: number;
  powder: number;
  wigSize: number;
}
type Draw = (pen: Pen, kit: Kit) => void;

/** A lock rolled up, seen from its end */
function curl(pen: Pen, color: string, x: number, y: number, r: number, way = 1) {
  pen.ball(color, x, y, r, r, 0, pen.rim * 0.8);
  const line = deep(pen.look, color, 0.3);
  pen.stroke(line, r * 0.2, (c) => {
    c.arc(x, y, r * 0.58, way > 0 ? 0.4 : Math.PI - 0.4, way > 0 ? 5.4 : Math.PI - 5.4, way < 0);
    c.moveTo(x + r * 0.2, y);
    c.arc(x, y, r * 0.2, 0, 4.4 * way, way < 0);
  });
  pen.arc(light(pen.look, color, 0.6), r * 0.16, x, y, r * 0.76, 3.7, 4.7);
}
/** A long roll with a snail at each end */
function roll(pen: Pen, color: string, x: number, y: number, long: number, r: number, turn = 0) {
  pen.at(x, y, 1, (p) => {
    p.box(color, -long / 2, -r, long, r * 2, r, pen.rim * 0.8);
    const line = deep(p.look, color, 0.24);
    const count = Math.max(1, Math.round(long / (r * 1.5)));
    for (let i = 1; i < count; i++) {
      const at = -long / 2 + (i / count) * long;
      p.curve(line, r * 0.13, [[at - r * 0.1, -r * 0.8], [at + r * 0.26, 0], [at - r * 0.1, r * 0.8]]);
    }
    p.line(light(p.look, color, 0.6), r * 0.2, [-long / 2 + r, -r * 0.5], [long / 2 - r, -r * 0.5]);
  }, turn);
}
/** A corkscrew that hangs down */
function ringlet(pen: Pen, color: string, x: number, y: number, long: number, r: number) {
  const count = Math.max(2, Math.round(long / (r * 1.3)));
  for (let i = count - 1; i >= 0; i--) {
    const k = r * (1 - (i / count) * 0.42);
    pen.ball(color, x + (i % 2 ? 0.15 : -0.15) * r, y + (i + 0.5) * (long / count), k, k * 0.74, 0.35, pen.rim * 0.7);
    pen.line(light(pen.look, color, 0.6), r * 0.18, [x - k * 0.5, y + (i + 0.36) * (long / count)], [x + k * 0.2, y + (i + 0.5) * (long / count)]);
  }
}
function flower(pen: Pen, x: number, y: number, r: number, color: string, heart: string) {
  for (let i = 0; i < 5; i++) pen.ball(color, ...polar(r * 0.62, i * 1.257 - 0.4, x, y), r * 0.5, r * 0.5, 0, pen.rim * 0.6);
  pen.disc(heart, x, y, r * 0.36);
}
function bow(pen: Pen, x: number, y: number, r: number, color: string) {
  for (const side of [-1, 1]) {
    pen.limb(color, [[x, y], [x + side * r * 0.5, y + r * 1.1]], [r * 0.12, r * 0.2], pen.rim * 0.6);
    pen.blob(color, [[x, y - r * 0.1], [x + side * r * 0.9, y - r * 0.62], [x + side * r * 1.05, y + r * 0.3], [x, y + r * 0.16]], pen.rim * 0.7);
  }
  pen.ball(color, x, y, r * 0.24, r * 0.28, 0, pen.rim * 0.6);
}
function feather(pen: Pen, x: number, y: number, long: number, turn: number, color: string) {
  pen.at(x, y, long, (p) => {
    p.blob(color, [[0, 0], [-0.17, -0.34], [-0.2, -0.78], [0.02, -1.04], [0.3, -0.92], [0.24, -0.78], [0.14, -0.72], [0.17, -0.3]]);
    p.curve(deep(p.look, color, 0.3), 0.03, [[0, 0], [-0.03, -0.5], [0.08, -0.9]]);
    for (const t of [0.3, 0.5, 0.7]) p.line(deep(p.look, color, 0.2), 0.022, [-0.01, -t + 0.06], [-0.15, -t - 0.02]);
  }, turn);
}
const pearls = (pen: Pen, color: string, points: readonly Dot[], r: number) => {
  for (let i = 0; i + 1 < points.length; i++) {
    const count = Math.max(1, Math.round(Math.hypot(points[i + 1][0] - points[i][0], points[i + 1][1] - points[i][1]) / (r * 2.1)));
    for (let k = 0; k < count; k++) pen.ball(color, ...between(points[i], points[i + 1], k / count), r, r, 0, pen.rim * 0.5);
  }
};
/** A soft cloud in one piece, so that it stays clear */
function cloud(pen: Pen, x: number, y: number, size: number, color: string, own: readonly number[]) {
  pen.form(color, (c) => {
    for (let i = 0; i < 9; i++) {
      const [px, py] = polar(size * (i ? 0.62 : 0), i * 0.785, x, y);
      const r = size * (0.34 + own[i % own.length] * 0.26);
      c.moveTo(px + r, py * 1);
      c.arc(px, y + (py - y) * 0.66, r, 0, TAU);
      c.closePath();
    }
  }, 0);
}
const mouse = (pen: Pen, fur: string, x: number, y: number, size: number) => pen.at(x, y, size, (p) => {
  const { look } = p;
  p.curve(fur, 0.09, [[-0.3, -0.1], [-0.7, -0.06], [-0.84, -0.36]]);
  p.blob(fur, [[-0.42, 0], [-0.4, -0.46], [0.0, -0.66], [0.42, -0.4], [0.4, 0]]);
  for (const side of [-1, 1]) {
    p.ball(fur, 0.1 + side * 0.26, -1.06, 0.22, 0.22);
    p.disc(near(look, 350, 0.7), 0.1 + side * 0.26, -1.05, 0.12);
  }
  p.blob(fur, [[-0.24, -0.62], [-0.18, -0.96], [0.14, -1.04], [0.44, -0.88], [0.56, -0.68], [0.2, -0.54]]);
  p.disc(look.ink, 0.56, -0.7, 0.07);
  p.disc(look.ink, 0.2, -0.8, 0.055);
  p.limb(fur, [[0.2, -0.42], [0.44, -0.44]], [0.08, 0.07]);
});

// ── Small worlds in the hair. Those on top stand at zero; the others fill an arch 0.42 wide and high. ─────────

const TOPS: Record<string, Draw> = {
  ship: (pen, { look, tint, white, gold }) => {
    const wood = tint(22, 0.42);
    for (const [x, h, w] of [[-0.13, 0.36, 0.1], [0.02, 0.46, 0.12], [0.16, 0.32, 0.09]]) {
      pen.line(look.ink, 0.016, [x, -0.1], [x, -0.14 - h]);
      for (const [k, s] of [[0, 1], [0.5, 0.74]]) {
        const [y0, y1] = [-0.17 - h * k, -0.15 - h * (k + 0.44)];
        pen.blob(white, [[x - w * 0.7 * s, y1], [x + w * 0.7 * s, y1], [x + w * 1.15 * s, (y0 + y1) / 2], [x + w * 0.9 * s, y0], [x - w * 0.8 * s, y0], [x - w * 0.42 * s, (y0 + y1) / 2]]);
      }
      pen.facet(tint(4, 0.52), [x, -0.14 - h], [x - 0.07, -0.165 - h], [x, -0.19 - h]);
    }
    pen.blob(wood, [[-0.3, -0.17], [-0.2, -0.13], [0.16, -0.13], [0.34, -0.2], [0.24, 0.05], [-0.2, 0.05]]);
    pen.line(gold, 0.02, [-0.25, -0.08], [0.27, -0.1]);
    for (let i = 0; i < 5; i++) pen.disc(gold, -0.16 + i * 0.09, -0.035, 0.017);
  },
  cage: (pen, { look, gold, tint, any }) => {
    const bird = tint(4, 0.54);
    pen.disc(withAlpha(look.pale, 0.36), 0, -0.24, 0.19, 0.23);
    pen.line(look.ink, 0.014, [-0.12, -0.13], [0.12, -0.13]);
    pen.limb(bird, [[-0.04, -0.2], [-0.15, -0.12]], [0.035, 0.022]);
    pen.blob(bird, [[-0.09, -0.2], [0.0, -0.31], [0.08, -0.3], [0.09, -0.22], [0.02, -0.14]]);
    pen.facet(tint(45, 0.76), [0.08, -0.29], [0.14, -0.27], [0.08, -0.24]);
    pen.disc(look.ink, 0.055, -0.27, 0.012);
    for (const x of [-0.2, -0.1, 0, 0.1, 0.2]) pen.curve(gold, 0.018, [[x, -0.02], [x * 1.05, -0.28], [x * 0.6, -0.45], [0, -0.52]]);
    pen.line(gold, 0.018, [-0.2, -0.26], [0.2, -0.26]);
    pen.box(gold, -0.23, -0.045, 0.46, 0.05, 0.015);
    pen.stroke(gold, 0.018, (c) => c.arc(0, -0.555, 0.033, 0, TAU));
    bow(pen, 0, -0.5, 0.075, any(0));
    // Another one is out already
    const free = tint(212, 0.5);
    pen.blob(free, [[0.27, -0.4], [0.36, -0.44], [0.4, -0.36], [0.32, -0.31]]);
    pen.blob(light(look, free, 0.4), [[0.31, -0.4], [0.2, -0.54], [0.35, -0.44]]);
    pen.facet(tint(45, 0.76), [0.39, -0.41], [0.45, -0.38], [0.39, -0.36]);
  },
  garden: (pen, { look, tint, any, white }) => {
    const green = tint(140, 0.42);
    pen.ball(light(look, green, 0.2), 0, 0, 0.34, 0.07);
    for (const [x, h] of [[-0.25, 0.34], [0.25, 0.3]]) {
      pen.limb(tint(25, 0.36), [[x, 0], [x, -0.1]], [0.016, 0.016]);
      for (let i = 0; i < 3; i++) pen.ball(green, x, -0.12 - (i * h) / 3.4, 0.08 - i * 0.02, 0.07 - i * 0.014);
    }
    const stone = white;
    const water = tint(205, 0.6);
    pen.blob(stone, [[-0.13, -0.06], [0.13, -0.06], [0.09, 0.02], [-0.09, 0.02]]);
    pen.limb(stone, [[0, -0.05], [0, -0.2]], [0.02, 0.016]);
    pen.blob(stone, [[-0.075, -0.22], [0.075, -0.22], [0.03, -0.17], [-0.03, -0.17]]);
    for (const side of [-1, 1]) {
      pen.curve(water, 0.018, [[0, -0.22], [side * 0.04, -0.34], [side * 0.09, -0.26], [side * 0.11, -0.09]]);
      pen.curve(water, 0.014, [[0, -0.22], [side * 0.02, -0.38], [side * 0.05, -0.3]]);
    }
    for (let i = 0; i < 7; i++) flower(pen, -0.3 + i * 0.1, 0.03 + (i % 2) * 0.02, 0.032, any(i), look.pale);
  },
  mill: (pen, { look, tint, white }) => {
    pen.ball(tint(140, 0.5), 0, 0.02, 0.32, 0.1);
    pen.poly(white, [[-0.09, 0], [-0.06, -0.27], [0.06, -0.27], [0.09, 0]]);
    pen.form(tint(4, 0.5), (c) => { c.moveTo(-0.085, -0.26); c.quadraticCurveTo(0, -0.42, 0.085, -0.26); c.closePath(); });
    pen.box(tint(25, 0.36), -0.03, -0.1, 0.06, 0.1, [0.03, 0.03, 0, 0]);
    pen.box(look.ink, -0.018, -0.19, 0.036, 0.04, 0.005, 0);
    for (let i = 0; i < 4; i++) pen.at(0, -0.29, 1, (p) => {
      p.line(look.ink, 0.014, [0, 0], [0, -0.24]);
      p.poly(look.pale, [[0.008, -0.07], [0.066, -0.07], [0.066, -0.24], [0.008, -0.24]], 0.01);
      for (const y of [-0.12, -0.18]) p.line(look.ink, 0.007, [0.01, y], [0.064, y]);
    }, 0.4 + i * (Math.PI / 2));
    for (const [x, y] of [[-0.24, 0.0], [0.21, 0.02]]) {
      for (const k of [-0.03, 0.03]) pen.line(look.ink, 0.013, [x + k, y], [x + k, y + 0.04]);
      for (const [dx, dy] of [[-0.035, 0], [0, -0.018], [0.035, 0], [0, 0.012]]) pen.ball(white, x + dx, y - 0.02 + dy, 0.034, 0.03, 0, 0.008);
      pen.ball(look.ink, x - 0.07, y - 0.035, 0.022, 0.018, 0, 0);
    }
  },
  balloon: (pen, { look, any, tint }) => {
    for (const x of [-0.05, 0.05]) pen.line(look.ink, 0.01, [x, -0.14], [x * 3, -0.32]);
    const skin = any(0);
    const shape = (c: Ctx) => { c.moveTo(-0.05, -0.22); c.bezierCurveTo(-0.36, -0.48, -0.2, -0.78, 0, -0.78); c.bezierCurveTo(0.2, -0.78, 0.36, -0.48, 0.05, -0.22); c.closePath(); };
    pen.form(skin, shape);
    pen.clip(shape, () => {
      for (const x of [-0.17, 0, 0.17]) pen.blob(any(1), [[x * 0.3, -0.8], [x - 0.045, -0.54], [x * 0.3, -0.2], [x + 0.045, -0.54]], 0);
      pen.curve(look.pale, 0.03, [[-0.26, -0.5], [0, -0.44], [0.26, -0.5]]);
    });
    pen.stroke(deep(look, skin, 0.7), 0.014, shape);
    for (const [k, x] of [-0.03, 0.04].entries()) pen.ball(look.skins[k + 1], x, -0.17, 0.034, 0.036, 0, 0.01);
    pen.box(tint(30, 0.56), -0.09, -0.13, 0.18, 0.12, 0.02);
    for (const y of [-0.09, -0.05]) pen.line(tint(30, 0.4), 0.01, [-0.08, y], [0.08, y]);
    for (const side of [-1, 1]) pen.curve(look.ink, 0.01, [[side * 0.08, -0.04], [side * 0.16, 0.03], [side * 0.14, 0.1]]);
  },
  carousel: (pen, { look, any, gold, white }) => {
    for (const x of [-0.2, 0, 0.2]) pen.line(gold, 0.02, [x, 0], [x, -0.26]);
    for (const [i, x] of [-0.2, 0, 0.2].entries()) pen.at(x, -0.09 - (i % 2) * 0.045, 0.2, (p) => {
      const horse = i % 2 ? white : any(i);
      p.blob(horse, [[-0.4, -0.12], [-0.2, -0.22], [0.12, -0.2], [0.24, -0.6], [0.4, -0.66], [0.58, -0.44], [0.4, -0.4], [0.34, 0.02], [-0.34, 0.06]]);
      for (const k of [-0.28, 0.24]) p.limb(horse, [[k, 0], [k + 0.1, 0.24]], [0.06, 0.05]);
      p.blob(any(i + 1), [[-0.14, -0.24], [0.1, -0.22], [0.08, 0], [-0.1, 0]]);
    });
    pen.ball(any(1), 0, 0.01, 0.33, 0.05);
    pen.poly(any(0), [[-0.34, -0.25], [0, -0.48], [0.34, -0.25]]);
    for (const x of [-0.2, 0.07]) pen.facet(look.pale, [x, -0.255], [x + 0.13, -0.255], [0, -0.465]);
    for (let i = 0; i < 7; i++) pen.ball(i % 2 ? any(1) : look.pale, -0.3 + i * 0.1, -0.245, 0.052, 0.036, 0, 0.01);
    pen.ball(gold, 0, -0.5, 0.03, 0.03);
  },
  nest: (pen, { look, tint, white }) => {
    const straw = tint(35, 0.56);
    for (const [x, turn] of [[-0.12, -0.1], [0.1, 0.12]]) pen.ball(white, x, -0.1, 0.07, 0.09, turn);
    // The stork has come to stay
    pen.limb(tint(4, 0.54), [[0.02, -0.06], [0.02, -0.26]], [0.012, 0.012]);
    pen.blob(white, [[-0.16, -0.28], [-0.02, -0.36], [0.1, -0.34], [0.1, -0.24], [-0.02, -0.2]]);
    pen.blob(look.ink, [[-0.24, -0.24], [-0.1, -0.32], [0.02, -0.27], [-0.08, -0.21]]);
    pen.limb(white, [[0.07, -0.31], [0.14, -0.42], [0.08, -0.52]], [0.036, 0.026, 0.026]);
    pen.ball(white, 0.09, -0.55, 0.05, 0.045);
    pen.facet(tint(4, 0.54), [0.12, -0.575], [0.33, -0.5], [0.12, -0.525]);
    pen.disc(look.ink, 0.1, -0.56, 0.011);
    pen.blob(straw, [[-0.3, -0.08], [0, -0.03], [0.3, -0.08], [0.22, 0.06], [-0.22, 0.06]]);
    for (let i = 0; i < 9; i++) pen.line(deep(look, straw, 0.36), 0.013, [-0.27 + i * 0.066, -0.05 + (i % 2) * 0.03], [-0.2 + i * 0.062, 0.01 + (i % 3) * 0.014]);
  },
  mountain: (pen, { look, white, tint, any }) => {
    const rock = lerpColor(tint(212, 0.5), look.pale, 0.2);
    pen.poly(rock, [[-0.34, 0.04], [-0.17, -0.26], [-0.1, -0.2], [0.04, -0.5], [0.17, -0.24], [0.23, -0.3], [0.36, 0.04]]);
    pen.poly(white, [[-0.07, -0.265], [0.04, -0.5], [0.15, -0.28], [0.09, -0.32], [0.04, -0.24], [-0.02, -0.32]]);
    pen.poly(white, [[-0.23, -0.15], [-0.17, -0.26], [-0.11, -0.2], [-0.15, -0.15]]);
    // One runs down, one has lost a ski
    for (const [k, [x, y, turn]] of ([[0.1, -0.1, 0.5], [-0.2, 0.0, -0.4]] as const).entries()) pen.at(x, y, 1, (p) => {
      for (const dy of [0, 0.02]) p.line(any(k), 0.014, [-0.09, dy], [0.09, dy]);
      p.limb(look.ink, [[-0.02, -0.01], [0.02, -0.05], [-0.01, -0.08]], [0.017, 0.017, 0.02]);
      p.limb(any(k + 1), [[-0.01, -0.08], [0.02, -0.14]], [0.03, 0.028]);
      p.ball(look.skins[k * 2 + 1], 0.035, -0.185, 0.03, 0.03, 0, 0.01);
      p.line(look.ink, 0.01, [0.04, -0.12], [0.1, -0.02]);
    }, turn);
  },
  castle: (pen, { look, tint, any, white }) => {
    const stone = lerpColor(white, tint(285, 0.6), 0.24);
    for (const [x, w, h] of [[-0.2, 0.12, 0.26], [0.2, 0.12, 0.3], [0, 0.15, 0.42]]) {
      pen.box(stone, x - w / 2, -h, w, h + 0.03, 0.005);
      pen.poly(any(0), [[x - w * 0.68, -h + 0.005], [x, -h - w * 1.35], [x + w * 0.68, -h + 0.005]]);
      pen.box(look.ink, x - 0.018, -h + 0.06, 0.036, 0.06, [0.018, 0.018, 0, 0], 0);
      pen.facet(any(1), [x, -h - w * 1.3], [x + 0.08, -h - w * 1.3 - 0.035], [x, -h - w * 1.3 - 0.06]);
    }
    pen.box(stone, -0.24, -0.15, 0.48, 0.18, 0.005);
    for (let i = 0; i < 6; i++) pen.box(stone, -0.235 + i * 0.084, -0.185, 0.05, 0.045, 0.004, 0.01);
    pen.box(tint(25, 0.36), -0.05, -0.1, 0.1, 0.13, [0.05, 0.05, 0, 0]);
  },
  tea: (pen, { look, any, white, tint }) => {
    pen.at(-0.02, -0.27, 1, (p) => {
      const pot = any(0);
      p.arc(deep(look, pot, 0.6), 0.05, -0.19, 0, 0.085, 1.5, 4.8);
      p.arc(pot, 0.026, -0.19, 0, 0.085, 1.5, 4.8);
      p.limb(pot, [[0.13, 0.02], [0.23, -0.04], [0.28, -0.14]], [0.045, 0.03, 0.026]);
      p.ball(pot, 0, 0, 0.17, 0.145);
      p.ball(light(look, pot, 0.3), 0, -0.14, 0.08, 0.026);
      p.ball(pot, 0, -0.18, 0.026, 0.026);
      for (const [x, y] of [[-0.07, -0.03], [0.05, -0.04], [-0.01, 0.06]]) flower(p, x, y, 0.03, white, any(1));
    }, 0.42);
    const tea = tint(22, 0.44);
    pen.curve(deep(look, tea, 0.3), 0.032, [[0.3, -0.27], [0.34, -0.18], [0.33, -0.06]]);
    pen.arc(white, 0.022, 0.42, -0.03, 0.04, -1.4, 1.5);
    pen.blob(white, [[0.23, -0.08], [0.43, -0.08], [0.38, 0.04], [0.28, 0.04]]);
    pen.ball(tea, 0.33, -0.08, 0.085, 0.018, 0, 0.008);
    pen.ball(white, 0.33, 0.05, 0.14, 0.022);
    for (const x of [-0.26, -0.16]) pen.box(white, x, -0.04, 0.07, 0.07, 0.01);
  },
};

const INSIDE: Record<string, { back: (kit: Kit) => string; draw: Draw }> = {
  theatre: { back: ({ tint }) => tint(212, 0.3), draw: (pen, { look, tint, gold, white, any }) => {
    pen.disc(tint(48, 0.84), 0.1, -0.32, 0.035);
    pen.poly(tint(140, 0.4), [[-0.21, -0.08], [-0.1, -0.2], [0, -0.08]], 0.01);
    pen.flat(tint(25, 0.44), -0.24, -0.08, 0.48, 0.1);
    // A lady, and a wolf who kneels before her
    pen.blob(any(0), [[-0.1, -0.05], [-0.06, -0.17], [-0.02, -0.17], [0.03, -0.05]], 0.012);
    pen.ball(look.skins[2], -0.04, -0.2, 0.034, 0.034, 0, 0.01);
    pen.disc(look.hairs[2], -0.045, -0.23, 0.034, 0.02);
    const wolf = lerpColor(look.pale, look.ink, 0.5);
    pen.blob(wolf, [[0.06, -0.05], [0.07, -0.14], [0.12, -0.15], [0.14, -0.05]], 0.012);
    pen.blob(wolf, [[0.12, -0.17], [0.12, -0.25], [0.085, -0.21], [0.03, -0.18], [0.08, -0.15]], 0.012);
    const cloth = tint(4, 0.48);
    for (const side of [-1, 1]) {
      pen.blob(cloth, [[side * 0.24, -0.46], [side * 0.05, -0.46], [side * 0.13, -0.24], [side * 0.15, -0.03], [side * 0.24, -0.03]]);
      for (const x of [0.17, 0.21]) pen.line(deep(look, cloth, 0.3), 0.01, [side * x, -0.42], [side * x, -0.05]);
      pen.disc(gold, side * 0.135, -0.235, 0.018);
    }
    for (let i = 0; i < 5; i++) pen.ball(cloth, -0.2 + i * 0.1, -0.4, 0.06, 0.055, 0, 0.012);
    for (let i = 0; i < 6; i++) pen.ball(white, -0.17 + i * 0.068, -0.025, 0.021, 0.018, 0, 0.008);
  } },
  cake: { back: ({ tint }) => tint(350, 0.44), draw: (pen, { tint, white, any }) => {
    pen.ball(white, 0, -0.045, 0.19, 0.035);
    pen.poly(tint(38, 0.66), [[-0.16, -0.24], [0.14, -0.2], [0.14, -0.06], [-0.16, -0.06]]);
    pen.poly(tint(38, 0.54), [[0.14, -0.2], [0.17, -0.24], [0.17, -0.08], [0.14, -0.06]]);
    pen.flat(tint(4, 0.5), -0.155, -0.155, 0.295, 0.03);
    pen.poly(white, [[-0.17, -0.25], [0.1, -0.29], [0.175, -0.235], [0.14, -0.19], [0.08, -0.2], [0.04, -0.17], [0, -0.21], [-0.05, -0.18], [-0.1, -0.215], [-0.17, -0.2]]);
    pen.ball(tint(4, 0.5), -0.08, -0.3, 0.04, 0.04);
    pen.curve(tint(140, 0.4), 0.012, [[-0.08, -0.335], [-0.06, -0.38], [-0.02, -0.39]]);
    pen.limb(any(1), [[0.12, -0.38], [0.02, -0.3]], [0.014, 0.012]);
  } },
  mouse: { back: ({ tint }) => tint(35, 0.62), draw: (pen, { look, tint, any, white }) => {
    for (let i = 0; i < 6; i++) pen.flat(tint(35, 0.7), -0.22 + i * 0.08, -0.46, 0.03, 0.42);
    pen.flat(tint(25, 0.4), -0.24, -0.05, 0.48, 0.06);
    pen.box(white, -0.17, -0.36, 0.12, 0.11, 0.01);
    pen.ball(tint(45, 0.72), -0.11, -0.305, 0.034, 0.026, 0, 0.008);
    // Armchair, book and lamp
    pen.line(look.ink, 0.012, [0.17, -0.05], [0.17, -0.27]);
    pen.poly(tint(45, 0.82), [[0.13, -0.26], [0.21, -0.26], [0.19, -0.34], [0.15, -0.34]], 0.012);
    pen.blob(any(0), [[-0.18, -0.03], [-0.19, -0.2], [-0.1, -0.26], [0.0, -0.18], [0.09, -0.11], [0.1, -0.03]]);
    mouse(pen, lerpColor(look.pale, look.ink, 0.42), -0.05, -0.07, 0.15);
    pen.poly(any(1), [[0.02, -0.15], [0.08, -0.17], [0.09, -0.09], [0.03, -0.08]], 0.01);
  } },
  fish: { back: ({ tint }) => tint(200, 0.62), draw: (pen, { look, tint, white, any }) => {
    pen.disc(tint(45, 0.74), 0, 0.02, 0.24, 0.07);
    for (const [x, h] of [[-0.15, 0.2], [-0.1, 0.13], [0.15, 0.24]]) pen.curve(tint(140, 0.42), 0.022, [[x, -0.02], [x + 0.02, -h * 0.5], [x - 0.015, -h]]);
    for (const [k, [x, y, size, way]] of ([[-0.03, -0.27, 0.085, 1], [0.08, -0.15, 0.065, -1]] as const).entries()) {
      const fish = k ? any(1) : tint(22, 0.6);
      pen.poly(fish, [[x - way * size * 0.8, y], [x - way * size * 1.6, y - size * 0.6], [x - way * size * 1.5, y + size * 0.6]], 0.01);
      pen.ball(fish, x, y, size, size * 0.62, 0, 0.012);
      pen.line(white, 0.018, [x, y - size * 0.5], [x, y + size * 0.5]);
      pen.disc(look.ink, x + way * size * 0.55, y - size * 0.12, 0.011);
    }
    for (const [x, y, r] of [[0.07, -0.34, 0.016], [0.1, -0.38, 0.012], [-0.12, -0.36, 0.014]]) pen.ball(withAlpha(look.pale, 0.7), x, y, r, r, 0, 0.006);
    pen.blob(white, [[-0.05, 0.0], [-0.04, -0.05], [0, -0.07], [0.04, -0.05], [0.05, 0.0]], 0.01);
  } },
  swing: { back: ({ tint }) => tint(140, 0.6), draw: (pen, { look, tint, any, white }) => {
    pen.disc(tint(140, 0.46), -0.16, -0.06, 0.16, 0.14);
    pen.disc(tint(140, 0.46), 0.18, -0.04, 0.14, 0.12);
    pen.at(0.05, -0.47, 1.12, (p) => {
      for (const x of [-0.06, 0.06]) p.line(tint(25, 0.36), 0.014, [x, 0], [x, 0.31]);
      p.box(tint(25, 0.36), -0.09, 0.31, 0.18, 0.022, 0.005, 0.006);
      for (const [x, y] of [[0.13, 0.3], [0.12, 0.345]]) {
        p.limb(look.skins[1], [[0.03, 0.32], [x, y]], [0.016, 0.012], 0.008);
        p.disc(any(1), x + 0.02, y - 0.004, 0.022, 0.015);
      }
      p.blob(any(0), [[-0.1, 0.33], [-0.03, 0.22], [0.03, 0.22], [0.09, 0.3], [0.07, 0.36], [-0.07, 0.37]], 0.012);
      p.limb(any(0), [[0, 0.25], [0, 0.18]], [0.034, 0.032], 0.01);
      for (const side of [-1, 1]) p.limb(any(0), [[side * 0.028, 0.18], [side * 0.06, 0.15]], [0.013, 0.012], 0.008);
      p.ball(look.skins[1], 0, 0.12, 0.04, 0.04, 0, 0.01);
      for (const side of [-1, 1]) p.disc(look.ink, side * 0.014, 0.122, 0.006);
      for (const [x, y] of [[-0.03, 0.095], [0.03, 0.095], [0, 0.085], [-0.015, 0.06], [0.018, 0.06]]) p.ball(white, x, y, 0.024, 0.024, 0, 0.008);
    }, 0.3);
    for (const [x, y] of [[-0.18, -0.12], [-0.1, -0.05], [0.2, -0.09], [0.12, -0.03]]) flower(pen, x, y, 0.026, any(2), look.pale);
  } },
  clock: { back: ({ tint }) => tint(25, 0.36), draw: (pen, { look, white, gold, tint }) => {
    pen.ball(gold, 0, -0.17, 0.155, 0.155);
    pen.ball(white, 0, -0.17, 0.12, 0.12, 0, 0.01);
    for (let i = 0; i < 12; i++) pen.line(look.ink, i % 3 ? 0.008 : 0.016, polar(0.092, i * 0.5236, 0, -0.17), polar(0.108, i * 0.5236, 0, -0.17));
    pen.line(look.ink, 0.016, [0, -0.17], [-0.045, -0.215]);
    pen.line(look.ink, 0.011, [0, -0.17], [0.02, -0.255]);
    // The cuckoo is late
    const bird = tint(45, 0.74);
    pen.blob(bird, [[-0.08, -0.33], [0, -0.43], [0.08, -0.41], [0.09, -0.34], [0, -0.31]]);
    pen.facet(tint(4, 0.5), [0.08, -0.4], [0.155, -0.38], [0.085, -0.35]);
    pen.disc(look.ink, 0.05, -0.39, 0.011);
  } },
};

interface Wig {
  /** Half the width, from the head (0) to the top (1) */
  shape: (t: number) => number;
  /** What the layers are made of: 0 curls, 1 combed roll, 2 rope, 3 two rolls, 4 waves */
  layers: readonly number[];
  high: number;
  top?: string;
  inside?: string;
  /** Where the arch begins */
  sill?: number;
  hue: number;
  man?: boolean;
  /** What the hands do: 0 lap, 1 fan, 2 mirror, 3 cup, 4 holds on to the wig */
  hand: number;
}
const egg = (t: number) => 0.2 + 0.13 * Math.sin(Math.PI * (0.12 + 0.72 * t));
const flare = (t: number) => 0.18 + 0.15 * t;
const waist = (t: number) => 0.27 - 0.1 * Math.sin(Math.PI * t * 0.94) + 0.05 * t;
const cone = (t: number) => 0.31 - 0.14 * t;
const bulbs = (t: number) => 0.21 + 0.085 * Math.abs(Math.sin(t * TAU));
const WIGS: readonly Wig[] = [
  { shape: flare, layers: [0, 4], high: 0.62, top: 'ship', hue: 205, hand: 1 },
  { shape: egg, layers: [1, 0, 2], high: 1.02, inside: 'theatre', hue: 45, hand: 0 },
  { shape: waist, layers: [3, 0], high: 0.68, top: 'garden', hue: 350, hand: 3 },
  { shape: egg, layers: [0], high: 0.98, inside: 'mouse', hue: 285, hand: 2, man: true },
  { shape: bulbs, layers: [2, 1], high: 0.56, top: 'cage', hue: 140, hand: 0 },
  { shape: egg, layers: [4, 0, 1], high: 1.0, inside: 'cake', hue: 350, hand: 3 },
  { shape: cone, layers: [1, 1, 0], high: 0.42, top: 'balloon', hue: 45, hand: 4 },
  { shape: flare, layers: [3, 2, 0], high: 0.66, top: 'mill', hue: 205, hand: 1, man: true },
  { shape: egg, layers: [0, 2], high: 1.04, inside: 'swing', hue: 285, hand: 0 },
  { shape: flare, layers: [0, 0, 1], high: 0.6, top: 'carousel', hue: 350, hand: 2 },
  { shape: egg, layers: [4], high: 0.96, inside: 'fish', hue: 175, hand: 1 },
  { shape: bulbs, layers: [0, 1], high: 0.58, top: 'nest', hue: 45, hand: 3, man: true },
  { shape: cone, layers: [4, 4, 0], high: 0.64, top: 'mountain', hue: 205, hand: 0 },
  { shape: egg, layers: [3, 1], high: 1.0, inside: 'clock', hue: 140, hand: 2 },
  { shape: waist, layers: [2, 0, 3], high: 0.66, top: 'castle', hue: 350, hand: 1 },
  { shape: flare, layers: [1, 0], high: 0.7, top: 'tea', hue: 285, hand: 0, man: true },
];

/** The pen stands on the head. Returns the height of the hair. */
function drawWig(pen: Pen, kit: Kit, spec: Wig) {
  const { look, own, wig, extravagance, any, white } = kit;
  const { shape, layers, top, inside } = spec;
  const high = spec.high * mix(inside ? 0.74 : 0.5, 1, extravagance);
  const count = Math.max(3, Math.round(high / 0.108));
  const step = high / count;
  const lean = (own[0] - 0.5) * 0.12;
  const middle = (t: number) => lean * t * t;
  const wide = mix(0.9, 1.06, extravagance);
  const half = (t: number) => shape(t) * wide;
  const dark = deep(look, wig, 0.2);

  if (!top) { // Feathers behind an even top
    const plume = 2 + Math.round(extravagance * 3);
    for (let i = 0; i < plume; i++) feather(pen, middle(1) + (i - (plume - 1) / 2) * 0.09, -high + 0.06, 0.3 + (i % 2) * 0.06, (i - (plume - 1) / 2) * 0.34, i % 2 ? white : any(i));
  } else pen.at(middle(1), -high + (top === 'balloon' ? -0.1 : top === 'ship' ? 0.03 : -0.025), 0.96, (p) => TOPS[top](p, kit), lean * 1.4);

  const sides = Array.from({ length: 9 }, (_, i) => i / 8);
  pen.blob(dark, [...sides.map((t): Dot => [middle(t) - half(t) * 0.94, -t * high]), ...sides.reverse().map((t): Dot => [middle(t) + half(t) * 0.94, -t * high])]);
  // Ringlets at the back of the neck
  for (const side of [-1, 1]) ringlet(pen, wig, side * 0.15, 0.06, spec.man ? 0.14 : 0.24, 0.042);

  for (let row = count - 1; row >= 0; row--) {
    const t = (row + 0.5) / count;
    const [x, y, w, r] = [middle(t), -(row + 0.5) * step, half(t), step * 0.6];
    const kind = layers[row % layers.length];
    if (kind === 0) {
      const n = Math.max(3, Math.round((w * 2) / (r * 1.72)));
      for (let i = 0; i < n; i++) curl(pen, wig, x + ((i + 0.5) / n - 0.5) * w * 2, y, Math.min(r * 1.08, (w / n) * 1.16), i < n / 2 ? -1 : 1);
    } else if (kind === 1) roll(pen, wig, x, y, w * 2.06, r);
    else if (kind === 2) {
      pen.box(wig, x - w, y - r, w * 2, r * 2, r, pen.rim * 0.8);
      const n = Math.round((w * 2) / (r * 1.1));
      for (let i = 1; i < n; i++) {
        const at = x - w + (i / n) * w * 2;
        pen.curve(deep(look, wig, 0.26), r * 0.16, [[at - r * 0.5, y + r * 0.86], [at + r * 0.05, y + r * 0.2], [at + r * 0.5, y - r * 0.86]]);
      }
    } else if (kind === 3) for (const side of [-1, 1]) {
      roll(pen, wig, x + side * w * 0.5, y, w * 1.02, r, side * 0.16);
      curl(pen, wig, x + side * w * 0.98, y + 0.01, r * 0.94, side);
    } else {
      pen.box(wig, x - w, y - r, w * 2, r * 2, r, pen.rim * 0.8);
      const n = Math.max(3, Math.round((w * 2) / 0.12));
      for (let i = 0; i < n; i++) {
        const [a, b] = [x - w + (i / n) * w * 2, x - w + ((i + 1) / n) * w * 2];
        pen.curve(deep(look, wig, 0.26), r * 0.17, [[a + 0.012, y - r * 0.3], [(a + b) / 2, y + r * 0.7], [b - 0.012, y - r * 0.3]]);
        pen.curve(light(look, wig, 0.6), r * 0.15, [[a + 0.024, y - r * 0.6], [(a + b) / 2, y + r * 0.24], [b - 0.024, y - r * 0.6]]);
      }
    }
  }

  if (inside) {
    // An arch in the hair, set with small curls
    const world = INSIDE[inside];
    const sill = -high * 0.26;
    const size = Math.min(1, (high * 0.6) / 0.46);
    pen.at(middle(0.5), sill, size, (p) => {
      const arch = (c: Ctx) => { c.moveTo(-0.205, 0); c.lineTo(-0.205, -0.25); c.arc(0, -0.25, 0.205, Math.PI, 0); c.lineTo(0.205, 0); c.closePath(); };
      p.form(world.back(kit), arch);
      p.clip(arch, () => world.draw(p, kit));
      p.stroke(deep(look, wig, 0.6), 0.02, arch);
      const ring = 11;
      for (let i = 0; i < ring; i++) {
        const a = Math.PI + (i / (ring - 1)) * Math.PI;
        curl(p, wig, ...polar(0.235, a, 0, -0.25), 0.042, i < ring / 2 ? -1 : 1);
      }
      for (const side of [-1, 1]) for (const y of [-0.17, -0.09]) curl(p, wig, side * 0.235, y, 0.042, side);
      roll(p, wig, 0, 0.018, 0.54, 0.04);
    });
  } else if (extravagance > 0.3) {
    // A string of pearls and flowers wind round it
    const [a, b] = [0.32, 0.72];
    pearls(pen, white, [0, 1, 2, 3, 4, 5, 6].map((i): Dot => {
      const [t, k] = [mix(a, b, i / 6), i / 3 - 1];
      return [middle(t) + k * half(t) * 0.96, -t * high + (1 - k * k) * 0.05];
    }), 0.016);
  }
  const blooms = Math.round(extravagance * 5);
  for (let i = 0; i < blooms; i++) {
    const t = 0.1 + ((i * 0.618 + own[1]) % 1) * 0.84;
    const side = i % 2 ? 1 : -1;
    const [x, y] = [middle(t) + side * half(t) * 0.9, -t * high];
    if (i % 3 === 1) bow(pen, x, y, 0.062, any(i + 1));
    else flower(pen, x, y, 0.05, any(i), look.pale);
  }
  // Rolls above the ears
  for (const side of [-1, 1]) for (const k of [0, 1]) roll(pen, wig, side * (0.175 + k * 0.012), 0.015 + k * 0.085, 0.15, 0.042, side * 0.3);
  // A small tenant looks out
  if (inside !== 'mouse' && own[2] < 0.5) mouse(pen, lerpColor(look.pale, look.ink, 0.42), middle(0.2) + (own[2] < 0.25 ? 1 : -1) * 0.09, -high * 0.2 + 0.03, 0.075);
}

const HEAD = 0.118;
const CHIN = -0.99;
function drawFace(pen: Pen, kit: Kit, wear: Wear, face: number, mood: Mood) {
  pen.at(0, CHIN, HEAD, (head) => {
    drawHead(head, { skin: wear.skin, hair: kit.wig, style: 6, beard: 0, specs: wear.specs }, face, false, mood);
    head.disc(head.look.ink, -0.5 + face * 0.2, 0.52, 0.07);
  }, 0, false, 0.11);
}

/** What a hand holds; the pen stands in the hand */
const HELD: readonly ((pen: Pen, kit: Kit) => void)[] = [
  () => {},
  (pen, { any, look }) => { // Fan
    pen.form(any(1), (c) => { c.moveTo(0, 0); c.arc(0, 0, 0.17, Math.PI * 1.08, Math.PI * 1.92); c.closePath(); });
    for (let i = 0; i < 6; i++) pen.line(look.pale, 0.01, [0, 0], polar(0.16, Math.PI * (1.14 + i * 0.144)));
    pen.arc(look.pale, 0.02, 0, 0, 0.12, Math.PI * 1.1, Math.PI * 1.9);
  },
  (pen, { gold, look }) => { // Hand mirror
    pen.limb(gold, [[0, 0.03], [0, -0.06]], [0.013, 0.013]);
    pen.ball(gold, 0, -0.14, 0.085, 0.1);
    pen.ball(lerpColor(near(look, 205, 0.8), look.pale, 0.4), 0, -0.14, 0.06, 0.075, 0, 0.008);
    pen.line(look.pale, 0.014, [-0.025, -0.13], [0.015, -0.18]);
  },
  (pen, { white, any }) => { // Cup
    pen.arc(white, 0.014, 0.06, -0.035, 0.026, -1.5, 1.5);
    pen.blob(white, [[-0.05, -0.07], [0.055, -0.07], [0.03, 0], [-0.025, 0]]);
    pen.disc(any(0), 0, -0.04, 0.014);
    pen.ball(white, 0, 0.005, 0.07, 0.014);
  },
];

function drawLady(pen: Pen, kit: Kit, spec: Wig) {
  const { look, own, rand, back, any, white, gold } = kit;
  const wear = wearOf(look, rand, back, kit.silk);
  const cloth = wear.top;
  const inner = distinct(cloth, [lerpColor(cloth, look.pale, 0.68), look.pale, wear.trim], 60);
  const dark = deep(look, cloth, 0.3);
  const lift = spec.hand === 4;
  pen.disc(withAlpha(look.ink, 0.26), 0.03, 0.01, 0.56, 0.05);
  // Wide skirt over hoops
  const skirt = (c: Ctx) => {
    c.moveTo(-0.085, -0.56);
    c.bezierCurveTo(-0.2, -0.58, -0.45, -0.56, -0.47, -0.4);
    c.bezierCurveTo(-0.5, -0.26, -0.53, -0.12, -0.54, -0.02);
    c.lineTo(0.54, -0.02);
    c.bezierCurveTo(0.53, -0.12, 0.5, -0.26, 0.47, -0.4);
    c.bezierCurveTo(0.45, -0.56, 0.2, -0.58, 0.085, -0.56);
    c.closePath();
  };
  for (const side of [-1, 1]) pen.ball(wear.shoe, side * 0.07, 0.0, 0.05, 0.022);
  pen.form(cloth, skirt);
  pen.clip(skirt, () => {
    const pattern = Math.floor(own[3] * 3);
    if (pattern === 0) for (let i = 0; i < 12; i++) pen.line(lerpColor(cloth, inner, 0.5), 0.026, [-0.3 + i * 0.055, -0.6], [-0.66 + i * 0.12, 0]);
    if (pattern === 1) for (const side of [-1, 1]) for (const [px, py] of [[0.2, -0.47], [0.33, -0.49], [0.28, -0.2], [0.42, -0.15], [0.25, -0.08], [0.37, -0.06], [0.47, -0.25], [0.49, -0.06]]) flower(pen, side * px, py, 0.036, inner, any(0));
    if (pattern === 2) for (const x of [-0.42, -0.3, 0.3, 0.42]) pen.curve(dark, 0.014, [[x * 0.5, -0.54], [x * 1.02, -0.34], [x * 1.14, 0]]);
    pen.poly(inner, [[-0.05, -0.58], [0.05, -0.58], [0.2, 0.02], [-0.2, 0.02]]);
    for (const [k, y] of [-0.36, -0.2, -0.06].entries()) for (let i = -3; i <= 3; i++) if (Math.abs(i * 0.055) < 0.2 + y * 0.26) pen.ball(k % 2 ? white : lerpColor(inner, cloth, 0.3), i * 0.055, y, 0.032, 0.026, 0, 0.008);
  });
  pen.stroke(deep(look, cloth, 0.66), pen.rim, skirt);
  // Ruffles, garlands and bows
  for (const side of [-1, 1]) {
    for (let i = 0; i < 8; i++) pen.ball(white, side * mix(0.055, 0.205, i / 7), mix(-0.53, -0.04, i / 7), 0.026, 0.026, 0, 0.008);
    const swag = (k: number): Dot => [side * mix(0.13, 0.45, k), mix(-0.34, -0.38, k) + Math.sin(k * Math.PI) * 0.09];
    for (let i = 0; i <= 6; i++) pen.ball(i % 2 ? near(look, 140, 0.44) : any(i / 2), ...swag(i / 6), 0.026, 0.026, 0, 0.008);
    bow(pen, side * 0.46, -0.4, 0.062, wear.trim);
    bow(pen, side * 0.15, -0.36, 0.05, wear.trim);
  }
  for (let i = 0; i < 13; i++) pen.ball(white, -0.52 + i * 0.0867, -0.015, 0.048, 0.032, 0, 0.01);
  // Bodice, collar and head
  const trunk = (c: Ctx) => {
    c.moveTo(-0.1, -0.79);
    c.quadraticCurveTo(-0.11, -0.66, -0.07, -0.56);
    c.quadraticCurveTo(0, -0.5, 0.07, -0.56);
    c.quadraticCurveTo(0.11, -0.66, 0.1, -0.79);
    c.quadraticCurveTo(0.05, -0.835, 0, -0.83);
    c.quadraticCurveTo(-0.05, -0.835, -0.1, -0.79);
    c.closePath();
  };
  pen.form(cloth, trunk);
  pen.clip(trunk, () => pen.facet(inner, [-0.055, -0.85], [0.055, -0.85], [0, -0.5]));
  pen.limb(wear.skin, [[0, -0.8], [0, -0.9]], [0.036, 0.034], 0);
  for (let i = -2; i <= 2; i++) pen.ball(white, i * 0.038, -0.81 + Math.abs(i) * 0.008, 0.028, 0.024, 0, 0.008);
  pen.line(wear.trim, 0.018, [-0.034, -0.862], [0.034, -0.862]);
  const hands: readonly [Dot, Dot] = lift ? [[-0.2, -1.12], [0.2, -1.12]] : spec.hand ? [[-0.1, -0.5], [0.23, -0.72]] : [[-0.05, -0.53], [0.06, -0.52]];
  const arm = (i: 0 | 1) => {
    const side = i ? 1 : -1;
    const shoulder: Dot = [side * 0.09, -0.765];
    const joint = elbow(shoulder, hands[i], 0.17, 0.16, lift ? side : -side);
    const cuff = between(joint, hands[i], 0.2);
    pen.limb(wear.skin, [joint, hands[i]], [0.026, 0.021]);
    pen.limb(cloth, [shoulder, joint, cuff], [0.05, 0.043, 0.042]);
    for (const k of [-1, 0, 1]) pen.ball(white, cuff[0] + k * 0.03, cuff[1] + 0.014, 0.03, 0.034, 0, 0.008);
    pen.ball(wear.skin, ...hands[i], 0.029, 0.027);
  };
  if (!lift) {
    arm(0);
    arm(1);
    pen.at(hands[1][0], hands[1][1] - 0.01, 1, (p) => HELD[spec.hand](p, kit));
  }
  for (const y of [-0.74, -0.665, -0.6]) bow(pen, 0, y, 0.034, wear.trim);
  drawFace(pen, kit, wear, (own[4] - 0.5) * 0.7, lift ? 'open' : pick(['calm', 'closed', 'smile'] as const, own[5]));
  for (const side of [-1, 1]) pen.ball(gold, side * 0.125, -0.935, 0.016, 0.024, 0, 0.006);
  // The balloon has begun to pull
  pen.at(0, -1.075 - (lift ? 0.08 : 0), kit.wigSize, (p) => drawWig(p, kit, spec));
  if (lift) {
    arm(0);
    arm(1);
  }
}

function drawLord(pen: Pen, kit: Kit, spec: Wig) {
  const { look, own, rand, back, white } = kit;
  const wear: Wear = { ...wearOf(look, rand, back, kit.silk), child: false, cut: 'coat', cloth: 0, style: 6, beard: 0, hair: kit.wig, wide: 1.25 };
  const cane = spec.hand === 1 || spec.hand === 0;
  pen.disc(withAlpha(look.ink, 0.26), 0.03, 0.01, 0.3, 0.04);
  pen.at(0, 0, 1.105, (p) => drawPerson(p, wear, posed({ hands: [[-0.17, -0.47], [cane ? 0.21 : 0.2, cane ? -0.5 : -0.63]], face: (own[4] - 0.5) * 0.5, arms: [1, -1] }), {
    mood: pick(['calm', 'smile', 'closed'] as const, own[5]),
    torso: (t) => {
      for (const [x, y, r] of [[0, 0.02, 0.035], [-0.025, 0.055, 0.034], [0.025, 0.06, 0.034], [0, 0.1, 0.032]]) t.ball(white, x, y, r, r * 0.8, 0, 0.008);
      for (const y of [0.17, 0.23, 0.29]) t.disc(kit.gold, 0, y, 0.012);
    },
    held: [null, (h) => {
      if (!cane) h.at(0, -0.01, 0.92, (q) => HELD[spec.hand](q, kit));
      else {
        h.line(near(look, 25, 0.36), 0.018, [0, -0.02], [0.03, 0.5]);
        h.ball(kit.gold, 0, -0.03, 0.026, 0.026);
      }
    }],
  }));
  for (const side of [-1, 1]) pen.ball(kit.gold, side * 0.075, -0.035, 0.024, 0.017, 0, 0.007);
  pen.at(0, -1.07, kit.wigSize, (p) => drawWig(p, kit, spec));
}

/** Two rails and rungs up to a height */
function ladder(pen: Pen, kit: Kit, x: number, high: number, lean: number) {
  const wood = distinct(kit.back, [kit.tint(35, 0.62), kit.look.pale], 40);
  for (const side of [-1, 1]) pen.limb(wood, [[x + side * 0.15, 0], [x + side * 0.11 + lean, -high]], [0.022, 0.018]);
  const count = Math.round(high / 0.17);
  for (let i = 1; i < count; i++) {
    const t = i / count;
    pen.limb(wood, [[x - mix(0.15, 0.11, t) + lean * t, -high * t], [x + mix(0.15, 0.11, t) + lean * t, -high * t]], [0.015, 0.015]);
  }
}
const servant = ({ look, rand, back }: Kit, change: Partial<Wear> = {}): Wear => ({ ...wearOf(look, rand, back), child: false, cut: 'trousers', ...change });

interface Item {
  wide: number;
  draw: Draw;
}
const HELPERS: readonly Item[] = [
  { wide: 0.72, draw: (pen, kit) => { // Up the ladder with a comb
    const { gold, wigSize, look } = kit;
    ladder(pen, kit, 0, 1.36 * wigSize + 0.1, 0.02);
    pen.at(0.01, -0.86 * wigSize, 0.92, (p) => drawPerson(p, servant(kit), posed({ hands: [[0.27, -0.74], [0.3, -0.92]], feet: [[-0.06, 0], [0.07, -0.15]], face: 0.6, arms: [-1, -1], legs: [-1, -1], nod: 0.1 }), { mood: 'calm', held: [null, (h) => {
      h.box(gold, -0.02, -0.03, 0.2, 0.04, 0.01);
      for (let i = 0; i < 8; i++) h.line(gold, 0.011, [-0.005 + i * 0.024, 0.01], [-0.005 + i * 0.024, 0.07]);
    }] }));
    pen.box(near(look, 4, 0.5), -0.1, -0.09, 0.2, 0.09, 0.02);
  } },
  { wide: 0.9, draw: (pen, kit) => { // Powder, from a bellows
    const { any, white, own, powder, tint } = kit;
    pen.at(-0.14, 0, 1.12, (p) => drawPerson(p, servant(kit, { cloth: 4 }), posed({ hands: [[0.12, -0.74], [0.17, -0.62]], feet: [[-0.13, 0], [0.09, 0]], face: 0.5, arms: [-1, -1], neck: [-0.03, -0.78] }), { mood: 'closed', lap: (q) => q.at(0.2, -0.72, 1, (b) => {
      b.limb(tint(25, 0.36), [[-0.12, -0.02], [-0.04, 0]], [0.014, 0.014]);
      b.blob(any(0), [[-0.06, 0], [0.02, -0.09], [0.13, -0.06], [0.17, 0], [0.13, 0.05], [0.02, 0.07]]);
      for (const x of [0.02, 0.07]) b.line(deep(b.look, any(0), 0.4), 0.012, [x, -0.075], [x, 0.055]);
      b.limb(kit.gold, [[0.16, 0], [0.24, -0.04]], [0.018, 0.012]);
    }, -0.6) }));
    if (powder > 0.02) {
      const size = 0.12 + powder * 0.16;
      cloud(pen, 0.3, -1.12, size, withAlpha(white, 0.86), own);
      cloud(pen, 0.34, -1.12 - size * 1.5, size * 0.64, withAlpha(white, 0.66), own);
    }
  } },
  { wide: 0.84, draw: (pen, kit) => { // Holds up the great mirror
    const { gold, look } = kit;
    pen.at(-0.05, 0, 1.12, (p) => drawPerson(p, servant(kit, { cut: 'dress' }), posed({ hands: [[-0.12, -0.7], [0.16, -0.7]], face: -0.3, arms: [1, -1] }), { mood: 'smile' }));
    pen.at(0.02, -0.52, 1, (p) => {
      for (let i = 0; i < 12; i++) p.ball(gold, ...polar(1, (i / 12) * TAU).map((v, k) => v * (k ? 0.31 : 0.235)) as [number, number], 0.045, 0.045);
      p.ball(gold, 0, 0, 0.23, 0.305);
      const glass = lerpColor(near(look, 205, 0.76), look.pale, 0.4);
      p.ball(glass, 0, 0, 0.18, 0.255, 0, 0.012);
      p.clip((c) => c.ellipse(0, 0, 0.176, 0.25, 0, 0, TAU), () => {
        // It shows somebody whose hair does not fit in
        p.blob(near(look, 285, 0.5), [[-0.14, 0.28], [-0.08, 0.14], [0.08, 0.14], [0.14, 0.28]], 0.012);
        for (const [x, y] of [[-0.08, -0.1], [0, -0.13], [0.08, -0.1], [-0.09, -0.2], [0, -0.22], [0.09, -0.2]]) curl(p, look.pale, x, y, 0.055, x < 0 ? -1 : 1);
        p.at(0, 0.03, 0.09, (h) => drawHead(h, { skin: look.skins[Math.floor(kit.own[6] * 5)], hair: look.pale, style: 6, beard: 0, specs: false }, 0, false, 'smile'), 0, false, 0.12);
        p.line(withAlpha(look.pale, 0.8), 0.03, [-0.15, 0.06], [-0.05, -0.2]);
      });
    });
  } },
  { wide: 0.7, draw: (pen, kit) => { // The poodle was next
    const { look, any, gold, wig, white } = kit;
    pen.disc(withAlpha(look.ink, 0.26), 0.02, 0.01, 0.27, 0.035);
    for (const side of [-1, 1]) pen.limb(gold, [[side * 0.17, -0.18], [side * 0.2, -0.01]], [0.024, 0.016]);
    pen.box(any(0), -0.24, -0.27, 0.48, 0.12, 0.05);
    for (const x of [-0.24, 0.24]) pen.ball(gold, x, -0.16, 0.024, 0.034);
    const fur = distinct(kit.back, [white, look.ink], 40);
    pen.curve(fur, 0.03, [[-0.13, -0.32], [-0.22, -0.38], [-0.23, -0.46]]);
    pen.ball(fur, -0.23, -0.5, 0.055, 0.055);
    pen.blob(fur, [[-0.17, -0.27], [-0.15, -0.44], [-0.02, -0.58], [0.1, -0.56], [0.13, -0.27]]);
    for (const [x, y] of [[0.0, -0.52], [0.08, -0.5], [0.03, -0.44], [0.1, -0.42]]) curl(pen, fur, x, y, 0.06);
    for (const x of [0.03, 0.11]) {
      pen.limb(fur, [[x, -0.42], [x + 0.01, -0.28]], [0.026, 0.022]);
      pen.ball(fur, x + 0.015, -0.28, 0.036, 0.026);
    }
    pen.blob(fur, [[0.0, -0.6], [0.0, -0.74], [0.12, -0.76], [0.17, -0.68], [0.28, -0.66], [0.28, -0.61], [0.14, -0.57]]);
    pen.disc(look.ink, 0.285, -0.645, 0.02, 0.016);
    pen.arc(distinct(fur, [look.ink, look.pale], 90), 0.014, 0.12, -0.7, 0.02, 0.2, Math.PI - 0.2);
    for (const y of [-0.66, -0.6, -0.54]) curl(pen, fur, -0.01, y, 0.046, -1);
    // His own tower
    for (const [k, w] of [0.13, 0.115, 0.1, 0.085, 0.06].entries()) for (const x of [-0.5, 0.5]) curl(pen, wig, 0.05 + x * w - k * 0.01, -0.8 - k * 0.085, w * 0.56, x);
    bow(pen, 0.03, -1.22, 0.075, any(1));
  } },
  { wide: 0.8, draw: (pen, kit) => { // One too many boxes
    const { any, white, look } = kit;
    pen.at(-0.04, 0, 1.1, (p) => drawPerson(p, servant(kit), posed({ hands: [[0.12, -0.5], [0.24, -0.5]], feet: [[-0.12, -0.03], [0.1, 0]], face: 0.5, arms: [-1, -1], neck: [-0.05, -0.78], nod: -0.12 }), { mood: 'open' }));
    let y = -0.53;
    for (const [i, [w, h, dx]] of ([[0.34, 0.17, 0], [0.28, 0.15, 0.03], [0.3, 0.13, -0.01], [0.2, 0.14, 0.05]] as const).entries()) {
      pen.at(0.26 + dx, y, 1, (p) => {
        p.box(any(i), -w / 2, -h, w, h, 0.012);
        for (const x of [-0.26, 0, 0.26]) p.flat(light(look, any(i), 0.4), x * w - 0.014, -h, 0.028, h);
        p.box(light(look, any(i), 0.2), -w * 0.54, -h - 0.02, w * 1.08, 0.05, 0.012);
      }, (i - 1) * 0.05);
      y -= h + 0.025;
    }
    curl(pen, white, 0.22, y - 0.03, 0.05);
    curl(pen, white, 0.32, y - 0.025, 0.05, -1);
    curl(pen, white, 0.27, y - 0.09, 0.046);
  } },
  { wide: 0.78, draw: (pen, kit) => { // Scissors and tongs on the short ladder
    const { wigSize, gold, look, any } = kit;
    ladder(pen, kit, 0, 0.86 * wigSize + 0.1, -0.02);
    pen.at(-0.02, -0.5 * wigSize, 0.98, (p) => drawPerson(p, servant(kit, { cloth: 1, specs: true }), posed({ hands: [[-0.28, -0.84], [0.22, -0.52]], feet: [[-0.06, 0], [0.06, -0.14]], face: -0.6, arms: [1, 1], legs: [1, 1] }), { mood: 'smile', held: [(h) => {
      for (const side of [-1, 1]) {
        h.line(lerpColor(look.pale, look.ink, 0.3), 0.018, [0, 0], [-0.14 + side * 0.02, -0.08 - side * 0.045]);
        h.stroke(gold, 0.014, (c) => c.arc(0.03, side * 0.03, 0.024, 0, TAU));
      }
    }, (h) => {
      h.at(0.03, 0.02, 1, (q) => bow(q, 0, 0, 0.06, any(1)));
    }] }));
    for (const [x, color] of [[-0.22, 0], [0.2, 2]] as const) {
      pen.ball(any(color), x, -0.07, 0.075, 0.07);
      pen.box(look.pale, x - 0.035, -0.17, 0.07, 0.05, 0.01);
    }
  } },
];

/** Panels, mirrors and candles between them */
function drawPanel(pen: Pen, look: Look, wall: string, gold: string, own: readonly number[], high: number, kind: number) {
  const line = lerpColor(wall, look.pale, look.night ? 0.2 : 0.42);
  const inner = lerpColor(wall, look.pale, look.night ? 0.07 : 0.13);
  const [w, top, foot] = [0.56, -high + 0.2, -0.36];
  const frame = (c: Ctx) => {
    c.moveTo(-w + 0.1, foot);
    c.quadraticCurveTo(-w, foot, -w, foot - 0.1);
    c.lineTo(-w, top + 0.14);
    c.quadraticCurveTo(-w, top + 0.04, -w + 0.12, top + 0.05);
    c.quadraticCurveTo(-0.16, top + 0.06, 0, top - 0.05);
    c.quadraticCurveTo(0.16, top + 0.06, w - 0.12, top + 0.05);
    c.quadraticCurveTo(w, top + 0.04, w, top + 0.14);
    c.lineTo(w, foot - 0.1);
    c.quadraticCurveTo(w, foot, w - 0.1, foot);
    c.closePath();
  };
  pen.form(inner, frame, 0);
  pen.stroke(line, 0.026, frame);
  pen.flat(inner, -w, -0.28, w * 2, 0.2, 0.02);
  pen.stroke(line, 0.02, (c) => c.roundRect(-w, -0.28, w * 2, 0.2, 0.02));
  // Soft curls of plaster
  const scroll = (x: number, y: number, size: number, sx: number, sy: number) => pen.stroke(line, size * 0.2, (c) => {
    c.moveTo(x, y);
    c.bezierCurveTo(x + sx * size * 1.6, y - sy * size * 0.2, x + sx * size * 1.9, y + sy * size * 1.3, x + sx * size * 0.9, y + sy * size * 1.2);
    c.bezierCurveTo(x + sx * size * 0.3, y + sy * size * 1.1, x + sx * size * 0.5, y + sy * size * 0.4, x + sx * size * 1.0, y + sy * size * 0.62);
  });
  for (const side of [-1, 1]) {
    scroll(side * 0.05, top + 0.12, 0.13, side, 1);
    scroll(side * (w - 0.08), foot - 0.1, 0.1, -side, -1);
  }
  const y = mix(top, foot, 0.4);
  if (kind === 0) {
    for (let i = 0; i < 14; i++) curl(pen, gold, Math.cos((i / 14) * TAU) * 0.27, y + Math.sin((i / 14) * TAU) * 0.4, 0.05, i < 4 || i > 10 ? 1 : -1);
    const glass = lerpColor(near(look, 205, look.night ? 0.44 : 0.76), wall, 0.2);
    pen.ball(glass, 0, y, 0.25, 0.38);
    pen.clip((c) => c.ellipse(0, y, 0.245, 0.375, 0, 0, TAU), () => {
      for (const x of [-0.06, 0.05]) pen.poly(withAlpha(look.pale, 0.4), [[x - 0.03, y - 0.42], [x + 0.03, y - 0.42], [x - 0.16, y + 0.42], [x - 0.22, y + 0.42]], 0);
    });
  } else if (kind === 1) {
    pen.disc(withAlpha(near(look, 48, 0.9), look.night ? 0.2 : 0.34), 0, y - 0.1, 0.32, 0.3);
    for (const side of [-1, 1]) {
      pen.curve(deep(look, gold, 0.5), 0.036, [[0, y + 0.16], [side * 0.1, y + 0.2], [side * 0.17, y + 0.1]]);
      pen.curve(gold, 0.022, [[0, y + 0.16], [side * 0.1, y + 0.2], [side * 0.17, y + 0.1]]);
      pen.box(look.pale, side * 0.17 - 0.02, y - 0.06, 0.04, 0.14, 0.005);
      pen.ball(gold, side * 0.17, y + 0.09, 0.045, 0.018);
      pen.blob(near(look, 45, 0.82), [[side * 0.17 - 0.024, y - 0.09], [side * 0.17, y - 0.17], [side * 0.17 + 0.024, y - 0.09], [side * 0.17, y - 0.06]], 0.008);
    }
    pen.ball(gold, 0, y + 0.13, 0.05, 0.08);
  }
}

// scheme-mode: semantic — pale powdered hair before rooms of a deeper colour
export const powderedWigSalon: PatternGenerator = {
  name: 'powdered-wig-salon',
  displayName: 'Powdered Wig Salon',
  description:
    'A salon where wigs reach the ceiling: towers of curls carry a ship, a birdcage, a garden, a small theatre, a slice of cake and a mouse who has moved in. Hairdressers climb ladders through clouds of powder.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const wigSize = getParam(options, paramDefs, 'wigSize');
    const extravagance = getParam(options, paramDefs, 'extravagance');
    const powder = getParam(options, paramDefs, 'powder');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37, 104);
    const [slideY, firstWig, firstHelper, wallRoll] = rolls(forkRand(rand), 4);
    const rowAt = forkPlaces(rand);
    const placeAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.015);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const tint = (hue: number, level: number) => near(look, hue, level);

    // Six pairs of wigs with one helper after each pair
    const order = Array.from({ length: 24 }, (_, i) => (i % 3 === 2 ? { helper: (Math.floor(i / 3) + Math.floor(firstHelper * 6)) % 6, wig: -1 } : { helper: -1, wig: ((i - Math.floor(i / 3)) * 5 + Math.floor(firstWig * 16)) % 16 }));
    const wideOf = ({ helper, wig }: (typeof order)[number]) => (helper >= 0 ? HELPERS[helper].wide * 0.86 : WIGS[wig].man ? 0.8 : 1.08);
    const period = order.reduce((sum, place) => sum + wideOf(place), 0);
    const tall = 1.13 + 1.24 * wigSize;
    const down = tall + 0.3;
    const offY = mix(0.72, 1.3, slideY);
    const hues = [175, 345, 212, 285];
    for (let row = Math.floor((-halfY - offY) / down) - 1; offY + row * down < halfY + down; row++) {
      const base = offY + row * down;
      if (base + 0.3 < -halfY || base - tall - 0.1 > halfY) continue;
      const [shift, panelShift] = rolls(rowAt(row), 2);
      const hue = hues[wrap(row + Math.floor(wallRoll * 4), 4)];
      const deepTone = look.single ? lerpColor(bg, night ? pale : ink, night ? 0.1 : 0.42) : lerpColor(toned(look, nearestHue(look.brights, hue), night ? 0.24 : 0.5), near(look, hue, night ? 0.24 : 0.52), 0.5);
      // Rose would shout as loud as the dresses
      const wall = hue === 345 && !look.single ? lerpColor(deepTone, night ? ink : pale, 0.3) : deepTone;
      const gold = distinct(wall, [tint(45, 0.74), pale], 50);
      pen.flat(wall, -halfX - 0.1, base - tall, halfX * 2 + 0.2, tall);
      for (let i = Math.floor((-halfX - 1.3) / 1.3); i * 1.3 < halfX + 1.4; i++) pen.at((i + panelShift) * 1.3, base - 0.05, 1, (p) => drawPanel(p, look, wall, gold, [], tall, wrap(i + row, 3)));

      // ── Cornice above, boards below
      const plaster = lerpColor(wall, pale, night ? 0.24 : 0.66);
      pen.flat(plaster, -halfX - 0.1, base - tall, halfX * 2 + 0.2, 0.1);
      for (let i = Math.floor((-halfX - 0.2) / 0.16); i * 0.16 < halfX + 0.2; i++) pen.ball(plaster, i * 0.16 + 0.08, base - tall + 0.1, 0.074, 0.05, 0, 0.012);
      pen.line(lerpColor(plaster, ink, 0.3), 0.014, [-halfX - 0.1, base - tall + 0.05], [halfX + 0.1, base - tall + 0.05]);
      const wood = lerpColor(tint(28, night ? 0.34 : 0.54), wall, 0.24);
      pen.flat(lerpColor(wall, pale, night ? 0.16 : 0.5), -halfX - 0.1, base - 0.13, halfX * 2 + 0.2, 0.05);
      pen.flat(wood, -halfX - 0.1, base - 0.08, halfX * 2 + 0.2, 0.38);
      const step = 0.28;
      for (let i = Math.floor((-halfX - 0.4) / step); i * step < halfX + 0.4; i++) {
        const x = i * step;
        pen.facet(lerpColor(wood, i % 2 ? pale : ink, 0.12), [x, base - 0.08], [x + step, base - 0.08], [x + step * 0.5, base + 0.11]);
        pen.facet(lerpColor(wood, i % 2 ? ink : pale, 0.08), [x, base + 0.3], [x + step, base + 0.3], [x + step * 0.5, base + 0.11]);
      }

      // ── The guests
      const from = (shift - 0.5) * 1.2 - wideOf(order[0]) / 2 + wrap(row, 3) * 2.6;
      const places: { x: number; own: number[]; wig: number; helper: number; index: number }[] = [];
      for (let lap = Math.floor((-halfX - from) / period) - 1; from + lap * period < halfX + 2; lap++) {
        let left = from + lap * period;
        for (const [i, place] of order.entries()) {
          const x = left + wideOf(place) / 2;
          left += wideOf(place);
          if (x > -halfX - 1.4 && x < halfX + 1.4) places.push({ x, own: rolls(placeAt(lap * 24 + i, row), 10), ...place, index: lap * 24 + i });
        }
      }
      const draw = ({ x, own, wig, helper, index }: (typeof places)[number]) => {
        const spec = WIGS[Math.max(0, wig)];
        const wigHue = wig < 0 ? 350 : spec.hue;
        const wigColor = distinct(wall, [lerpColor(near(look, wigHue, 0.74), pale, mix(0.2, 0.86, powder)), pale], night ? 60 : 30);
        const pool = look.single ? [ink, look.brights[1], look.brights[0]] : look.brights;
        const shown = pool.filter((color) => contrastRatio(color, wall) > 1.25).concat(pale);
        const kit: Kit = {
          silk: [shown[wrap(index, shown.length)]],
          look, own, rand: placeAt(index, row, 1), back: wall, tint, wig: wigColor, gold, extravagance, powder, wigSize,
          any: (k) => distinct(wigColor, [pool[(Math.floor(own[7] * pool.length) + Math.floor(k)) % pool.length], ...pool, ink], 80),
          white: lerpColor(pale, '#ffffff', 0.4),
        };
        pen.at(x, base + 0.05, 1, (p) => (wig < 0 ? HELPERS[helper].draw(p, kit) : (spec.man ? drawLord : drawLady)(p, kit, spec)), 0, own[8] < 0.5 && wig !== 5);
      };
      for (const place of places) if (place.wig >= 0) draw(place);
      for (const place of places) if (place.wig < 0) draw(place);

      // ── Powder hangs in the air
      for (const { x, own, index } of places) if (own[9] < powder * 0.8) {
        const [a, b, size, ...rest] = rolls(placeAt(index, row, 2), 9);
        const [px, py] = [x + (a < 0.5 ? -0.42 : 0.42) + (b - 0.5) * 0.1, base - 1.1 - b * 0.9 * wigSize];
        const cloudSize = (0.09 + size * 0.09) * (0.7 + powder * 0.7);
        cloud(pen, px, py, cloudSize, withAlpha(pale, 0.58), rest);
        cloud(pen, px - cloudSize * 0.24, py - cloudSize * 0.2, cloudSize * 0.56, withAlpha(pale, 0.6), rest);
        for (const [i, k] of rest.entries()) pen.disc(withAlpha(pale, 0.8), ...polar(cloudSize * (1.3 + k * 0.8), i * 1.05 + a * 6, px, py), 0.012 + k * 0.01);
      }
    }
    ctx.restore();
  },
};
