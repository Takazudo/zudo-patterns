import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'photoSize', label: 'Photo Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'mishaps', label: 'Mishaps (a nice trip to a memorable one)', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'keepsakes', label: 'Keepsakes (few to many)', min: 0, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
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

// ── Snapshots. The window is one unit high, 1.36 wide, or the other way round. ─────────

interface Shot {
  p: Pen;
  own: readonly number[];
  /** The palette's nearest colour to a hue */
  hue: (degrees: number, level: number) => string;
  color: (index: number) => string;
  person: (index: number, change?: Partial<Wear>) => Wear;
}
interface Photo {
  tall?: boolean;
  draw: (shot: Shot) => void;
}

const human = (shot: Shot, index: number, x: number, y: number, size: number, pose: Partial<Pose> = {}, extra: Extras = {}, change: Partial<Wear> = {}, turn = 0) =>
  shot.p.at(x, y, size, (p) => drawPerson(p, shot.person(index, change), posed(pose), extra), turn, false, 0.0085 / size);
const scenery = ({ p }: Shot, sky: string, ground: string, horizon: number, bend = 0) => {
  p.flat(sky, -0.8, -0.8, 1.6, 1.6);
  p.form(ground, (c) => {
    c.moveTo(-0.8, horizon);
    c.quadraticCurveTo(0, horizon - bend, 0.8, horizon);
    c.lineTo(0.8, 0.8);
    c.lineTo(-0.8, 0.8);
    c.closePath();
  }, 0);
};
const puff = (p: Pen, color: string, x: number, y: number, r: number) => {
  for (const [dx, dy, s] of [[-1, 0.1, 0.6], [0, -0.25, 0.9], [1, 0.1, 0.65]]) p.disc(color, x + dx * r, y + dy * r, s * r, s * r * 0.85);
  p.flat(color, x - r * 1.4, y - r * 0.1, r * 2.8, r * 0.75, r * 0.37);
};
const peak = (p: Pen, color: string, snow: string, x: number, y: number, wide: number, high: number) => {
  p.poly(color, [[x - wide, y], [x, y - high], [x + wide, y]], 0);
  p.facet(deep(p.look, color, 0.14), [x, y - high], [x + wide, y], [x + wide * 0.16, y]);
  p.facet(snow, [x, y - high], [x + wide * 0.32, y - high * 0.68], [x + wide * 0.14, y - high * 0.74], [x, y - high * 0.6], [x - wide * 0.16, y - high * 0.74], [x - wide * 0.32, y - high * 0.68]);
};
const fir = (p: Pen, color: string, x: number, y: number, high: number) => {
  p.line(p.look.ink, high * 0.07, [x, y], [x, y - high * 0.3]);
  for (const [at, w] of [[0.15, 0.32], [0.4, 0.25], [0.63, 0.17]]) p.poly(color, [[x - high * w, y - high * at], [x, y - high * (at + 0.4)], [x + high * w, y - high * at]], 0.006);
};
const ripples = (p: Pen, color: string, y: number, count: number, from = -0.6, to = 0.6) => {
  for (let i = 0; i < count; i++) {
    const x = mix(from, to, ((i * 0.618) % 1));
    p.line(color, 0.011, [x, y + (i % 4) * 0.07], [x + 0.13, y + (i % 4) * 0.07]);
  }
};
const scoop = (p: Pen, cone: string, ice: string | null, x: number, y: number, r: number, turn = 0) =>
  p.at(x, y, r, (q) => {
    q.poly(cone, [[-0.75, 0], [0.75, 0], [0, 2.4]], 0.14);
    q.line(deep(q.look, cone, 0.25), 0.12, [-0.4, 0.3], [0.3, 1.2]);
    q.line(deep(q.look, cone, 0.25), 0.12, [0.4, 0.3], [-0.3, 1.2]);
    if (ice) q.ball(ice, 0, -0.45, 0.95, 0.9, 0, 0.14);
  }, turn);
const FRONT: Partial<Pose> = { face: 0, legs: [0, 0], arms: [1, -1], feet: [[-0.08, 0], [0.08, 0]] };

const MISHAPS: readonly Photo[] = [
  // A thumb
  {
    draw: (shot) => {
      const { p, hue, color, own } = shot;
      scenery(shot, hue(205, 0.82), hue(210, 0.58), -0.08);
      puff(p, p.look.pale, 0.34, -0.3, 0.09);
      ripples(p, hue(205, 0.78), 0.0, 6);
      p.blob(hue(42, 0.8), [[-0.9, 0.22], [-0.3, 0.16], [0.3, 0.26], [0.9, 0.22], [0.9, 0.7], [-0.9, 0.7]], 0);
      p.poly(p.look.pale, [[-0.5, 0.12], [-0.45, -0.24], [-0.33, -0.24], [-0.28, 0.12]], 0.01);
      for (const y of [-0.16, 0.0]) p.facet(color(1), [-0.462 - y * 0.1, y], [-0.318 + y * 0.1, y], [-0.305 + y * 0.1, y + 0.08], [-0.475 - y * 0.1, y + 0.08]);
      p.box(hue(48, 0.8), -0.44, -0.32, 0.1, 0.08, 0.01, 0.01);
      p.poly(color(1), [[-0.47, -0.32], [-0.39, -0.4], [-0.31, -0.32]], 0.01);
      human(shot, 0, -0.1, 0.36, 0.42, { ...FRONT, hands: [[-0.26, -0.98], [0.14, -0.46]], arms: [-1, -1] }, { mood: 'laugh' });
      human(shot, 1, 0.1, 0.36, 0.4, { ...FRONT, hands: [[-0.14, -0.46], [0.24, -0.96]], arms: [1, 1] }, { mood: 'laugh' });
      // Far too near
      const skin = lerpColor(pick(p.look.skins, own[0]), hue(5, 0.6), 0.16);
      for (const [grow, alpha] of [[0.05, 0.3], [0.025, 0.5]]) p.limb(withAlpha(skin, alpha), [[1.1, 0.62], [0.68, 0.3], [0.3, 0.0]], [0.36 + grow, 0.27 + grow, 0.2 + grow], 0);
      p.limb(skin, [[1.1, 0.62], [0.68, 0.3], [0.3, 0.0]], [0.36, 0.27, 0.2], 0);
      p.at(0.27, -0.02, 1, (q) => {
        q.box(light(q.look, skin, 0.4), -0.15, -0.125, 0.3, 0.25, [0.12, 0.05, 0.05, 0.12], 0);
        q.box(light(q.look, skin, 0.72), -0.16, -0.115, 0.06, 0.23, [0.1, 0, 0, 0.1], 0);
        q.arc(deep(q.look, skin, 0.16), 0.016, 0.04, 0, 0.125, -1.3, 1.3);
        for (const x of [0.36, 0.41, 0.46]) q.arc(deep(q.look, skin, 0.16), 0.014, x - 0.3, 0, 0.3, -0.42, 0.42);
      }, 0.69);
    },
  },
  // Who is that in front?
  {
    draw: (shot) => {
      const { p, hue, color } = shot;
      const { ink, pale } = p.look;
      scenery(shot, hue(200, 0.84), hue(100, 0.6), -0.02, 0.14);
      peak(p, hue(215, 0.62), pale, -0.4, -0.04, 0.34, 0.3);
      peak(p, hue(215, 0.68), pale, 0.1, -0.05, 0.3, 0.22);
      p.form(hue(100, 0.6), (c) => c.ellipse(0, 0.5, 1.2, 0.58, 0, 0, TAU), 0);
      human(shot, 0, -0.52, 0.28, 0.36, { ...FRONT, hands: [[-0.2, -0.94], [0.12, -0.46]], arms: [-1, -1] }, { mood: 'open' });
      human(shot, 1, -0.36, 0.26, 0.34, { ...FRONT, hands: [[-0.12, -0.46], [0.22, -0.92]], arms: [1, 1] }, { mood: 'open' });
      const hide = distinct(hue(100, 0.6), [pale, hue(25, 0.5)], 70);
      const spot = distinct(hide, [hue(22, 0.36), ink], 90);
      const pink = light(p.look, hue(8, 0.7), 0.4);
      p.at(0.2, 0.06, 1, (q) => {
        q.blob(hide, [[-0.3, 0.9], [-0.34, 0.3], [0.34, 0.3], [0.36, 0.9]], 0.012);
        for (const side of [-1, 1]) {
          q.blob(spot, [[side * 0.2, -0.17], [side * 0.36, -0.28], [side * 0.48, -0.18], [side * 0.4, -0.08], [side * 0.22, -0.06]], 0.012);
          q.disc(pink, side * 0.35, -0.17, 0.06, 0.035, side * 0.2);
          q.limb(light(q.look, hue(45, 0.8), 0.4), [[side * 0.12, -0.3], [side * 0.2, -0.42], [side * 0.17, -0.5]], [0.036, 0.028, 0.01], 0.012);
        }
        q.blob(hide, [[0, -0.36], [0.2, -0.3], [0.26, -0.08], [0.2, 0.2], [0, 0.3], [-0.2, 0.2], [-0.26, -0.08], [-0.2, -0.3]], 0.012);
        q.blob(spot, [[0.04, -0.34], [0.2, -0.29], [0.25, -0.08], [0.2, 0.08], [0.08, 0.02]], 0);
        q.ball(pink, 0, 0.24, 0.27, 0.19, 0, 0.012);
        for (const side of [-1, 1]) {
          q.disc(deep(q.look, pink, 0.6), side * 0.11, 0.18, 0.036, 0.05, side * 0.4);
          const eye = side > 0 ? distinct(spot, [pale, ink], 60) : ink;
          q.disc(eye, side * 0.14, -0.08, 0.04, 0.054);
          q.disc(distinct(eye, [pale, ink], 60), side * 0.14 - 0.012, -0.1, 0.013);
        }
        q.curve(deep(q.look, pink, 0.55), 0.016, [[-0.14, 0.32], [0, 0.36], [0.14, 0.32]]);
        for (const [x, y] of [[-0.06, -0.38], [0.02, -0.42], [0.08, -0.36]]) q.ball(spot, x, y, 0.05, 0.05, 0, 0.01);
        q.limb(hue(110, 0.42), [[0.12, 0.34], [0.34, 0.42]], [0.012, 0.012], 0.01);
        for (let i = 0; i < 6; i++) q.ball(pale, ...polar(0.05, i * 1.05, 0.37, 0.43), 0.03, 0.03, 0, 0.008);
        q.disc(hue(48, 0.7), 0.37, 0.43, 0.03);
      });
      p.disc(color(1), -0.6, 0.42, 0.02);
    },
  },
  // The wave was a little larger than usual
  {
    draw: (shot) => {
      const { p, hue, color } = shot;
      const { pale } = p.look;
      const sea = hue(205, 0.48);
      scenery(shot, hue(200, 0.8), hue(42, 0.8), 0.22);
      p.blob(sea, [[-0.9, 0.24], [-0.9, -0.2], [-0.5, -0.36], [-0.1, -0.4], [0.3, -0.32], [0.52, -0.12], [0.4, -0.02], [0.3, -0.12], [0.12, -0.14], [0.2, 0.1], [0.5, 0.24]], 0.012);
      p.curve(pale, 0.05, [[-0.9, -0.2], [-0.5, -0.36], [-0.1, -0.4], [0.3, -0.32], [0.52, -0.12], [0.4, -0.02]]);
      for (const [x, y] of [[0.56, -0.24], [0.62, -0.06], [0.44, -0.4], [0.2, -0.45]]) p.ball(pale, x, y, 0.022, 0.022, 0, 0.006);
      p.disc(light(p.look, sea, 0.45), 0, 0.42, 0.56, 0.09);
      const weed = hue(140, 0.42);
      human(shot, 0, -0.32, 0.42, 0.68, { ...FRONT, hands: [[-0.24, -0.5], [0.22, -0.5]] }, { mood: 'sour', hat: (h) => {
        h.blob(weed, [[-1.1, -0.4], [0, -1.35], [1.1, -0.4], [1.3, 0.5], [0.95, 0.3], [0.8, -0.3], [0, -0.7], [-0.7, -0.3], [-0.9, 0.7], [-1.2, 0.4]]);
      } });
      human(shot, 1, 0.02, 0.42, 0.64, { ...FRONT, hands: [[-0.2, -0.52], [0.2, -0.86]], arms: [1, 1] }, { mood: 'calm', held: [null, (h) => {
        h.line(h.look.ink, 0.02, [0, 0.1], [0, -0.3]);
        for (const [x, y] of [[-0.24, -0.52], [-0.1, -0.6], [0.08, -0.6], [0.24, -0.5]]) h.line(h.look.ink, 0.014, [0, -0.28], [x, y]);
        h.poly(color(2), [[0, -0.28], [-0.24, -0.52], [-0.17, -0.47], [-0.1, -0.6], [0, -0.5], [0.08, -0.6], [0.16, -0.46], [0.24, -0.5]]);
      }] });
      human(shot, 2, 0.32, 0.42, 0.46, { ...FRONT, hands: [[-0.22, -0.8], [0.22, -0.8]], arms: [-1, 1] }, { mood: 'laugh', hat: (h) => h.poly(hue(18, 0.6), Array.from({ length: 10 }, (_, i): Dot => polar(i % 2 ? 0.34 : 0.85, i * 0.628 - 1.57, 0.1, -1.15))) }, { child: true });
      for (const [x, y] of [[-0.48, 0.12], [-0.17, 0.12], [-0.1, 0.3], [0.15, 0.24], [0.43, 0.22], [0.22, 0.2]]) p.limb(sea, [[x, y], [x, y + 0.07]], [0.006, 0.015], 0);
    },
  },
  // The tent goes on without us
  {
    draw: (shot) => {
      const { p, hue, color } = shot;
      scenery(shot, hue(215, 0.6), hue(95, 0.5), 0.2, 0.08);
      for (const [x, y, w] of [[-0.6, -0.3, 0.5], [-0.3, -0.12, 0.4], [-0.62, 0.02, 0.36], [0.24, 0.06, 0.34]]) p.curve(light(p.look, hue(205, 0.8), 0.4), 0.014, [[x, y], [x + w * 0.4, y - 0.035], [x + w * 0.75, y + 0.02], [x + w, y - 0.03]]);
      fir(p, hue(140, 0.36), 0.56, 0.24, 0.4);
      p.at(0.14, -0.2, 1, (q) => {
        const cloth = color(0);
        for (const [a, b] of [[[-0.3, 0.13], [-0.42, 0.32]], [[0.3, 0.13], [0.26, 0.36]], [[0.02, 0.15], [-0.1, 0.36]]] as const) {
          q.curve(q.look.pale, 0.01, [a, [(a[0] + b[0]) / 2 + 0.03, (a[1] + b[1]) / 2], b]);
          q.line(q.look.ink, 0.018, b, [b[0] + 0.02, b[1] + 0.05]);
        }
        q.poly(cloth, [[-0.32, 0.14], [-0.06, -0.24], [0.3, 0.14]], 0.012);
        q.poly(deep(q.look, cloth, 0.2), [[-0.06, -0.24], [0.2, -0.2], [0.46, 0.08], [0.3, 0.14]], 0.012);
        q.poly(deep(q.look, cloth, 0.6), [[-0.05, -0.12], [0.1, 0.14], [-0.14, 0.14]], 0.01);
      }, 0.34);
      for (const [i, x, y] of [[0, -0.36, 0.38], [1, -0.08, 0.42]]) p.at(x, y, 1, (q) => {
        const bag = color(i + 1);
        q.limb(bag, [[-0.16, 0], [0.0, -0.01], [0.13, 0]], [0.05, 0.075, 0.08], 0.012);
        for (const t of [-0.1, -0.02, 0.05]) q.line(deep(q.look, bag, 0.25), 0.01, [t, -0.06], [t, 0.06]);
        const wear = shot.person(i);
        q.at(0.2, -0.045, 0.078, (h) => drawHead(h, { ...wear, beard: 0 }, i ? -0.3 : 0.2, false, i ? 'open' : 'closed'), -0.4, false, 0.11);
      });
      p.box(p.look.pale, 0.28, 0.38, 0.1, 0.07, 0.015, 0.01);
      p.limb(p.look.pale, [[0.36, 0.4], [0.44, 0.38]], [0.01, 0.01], 0.01);
    },
  },
  // It looked larger in the brochure
  {
    draw: (shot) => {
      const { p, hue, color } = shot;
      scenery(shot, hue(200, 0.85), hue(90, 0.62), 0.02);
      puff(p, p.look.pale, -0.36, -0.32, 0.08);
      puff(p, p.look.pale, 0.44, -0.24, 0.06);
      p.disc(deep(p.look, hue(90, 0.62), 0.14), 0.0, 0.36, 0.26, 0.05);
      peak(p, hue(225, 0.48), p.look.pale, 0, 0.35, 0.17, 0.22);
      p.line(p.look.ink, 0.008, [0, 0.13], [0, 0.03]);
      p.poly(color(0), [[0, 0.03], [0.08, 0.055], [0, 0.085]], 0.006);
      const pack = (side: number, tone: string) => (q: Pen) => {
        q.box(tone, side * 0.2 - 0.1, -0.86, 0.2, 0.44, 0.05);
        q.limb(q.look.pale, [[side * 0.2 - 0.1, -0.92], [side * 0.2 + 0.1, -0.92]], [0.05, 0.05]);
      };
      p.at(-0.42, 0.42, 0.72, (q) => pack(-1, color(1))(q), 0, false, 0.012);
      human(shot, 0, -0.42, 0.42, 0.72, { face: 1, neck: [0.04, -0.78], hands: [[0.12, -0.5], [0.22, -0.66]], feet: [[-0.1, 0], [0.09, 0]], nod: 0.35, legs: [-1, -1] }, { mood: 'sour', held: [null, (q) => q.limb(near(q.look, 32, 0.5), [[0, -0.1], [0.06, 0.64]], [0.012, 0.012])] });
      p.at(0.4, 0.42, 0.68, (q) => pack(1, color(2))(q), 0, false, 0.012);
      human(shot, 1, 0.4, 0.42, 0.68, { face: -1, neck: [-0.04, -0.78], hands: [[-0.26, -0.86], [-0.12, -0.5]], feet: [[-0.09, 0], [0.1, 0]], nod: -0.3, legs: [1, 1], arms: [-1, -1] }, { mood: 'open' });
      p.limb(hue(32, 0.45), [[0.62, 0.44], [0.62, 0.02]], [0.013, 0.013], 0.01);
      p.poly(hue(40, 0.72), [[0.68, 0.0], [0.5, 0.0], [0.45, 0.045], [0.5, 0.09], [0.68, 0.09]], 0.01);
    },
  },
  // One scoop to go
  {
    draw: (shot) => {
      const { p, hue, color } = shot;
      const { pale } = p.look;
      scenery(shot, hue(190, 0.82), hue(210, 0.55), 0.02);
      ripples(p, hue(200, 0.8), 0.08, 7);
      p.flat(hue(38, 0.72), -0.8, 0.28, 1.6, 0.5);
      for (const y of [0.34, 0.42]) p.line(hue(32, 0.55), 0.01, [-0.8, y], [0.8, y]);
      for (const x of [-0.6, -0.34, 0.5]) p.limb(pale, [[x, 0.3], [x, 0.06]], [0.013, 0.013], 0.008);
      p.limb(pale, [[-0.8, 0.07], [0.8, 0.07]], [0.012, 0.012], 0.008);
      human(shot, 0, -0.2, 0.46, 0.82, { face: 1, hip: [-0.02, -0.46], neck: [-0.02, -0.78], hands: [[0.12, -0.96], [0.24, -0.6]], feet: [[-0.1, 0], [0.1, 0]], arms: [1, 1], nod: -0.2 }, { mood: 'open', held: [null, (q) => scoop(q, near(q.look, 36, 0.64), null, 0, -0.06, 0.062)] });
      // The thief
      p.at(0.36, -0.22, 0.2, (q) => {
        const wing = lerpColor(pale, hue(215, 0.55), 0.45);
        q.blob(wing, [[0.1, -0.1], [0.5, -0.9], [1.2, -1.25], [0.9, -0.5], [0.6, 0.1]]);
        q.blob(pale, [[-0.85, 0.05], [-0.5, -0.2], [0.4, -0.2], [1.2, 0.2], [0.5, 0.45], [-0.4, 0.35]]);
        q.blob(wing, [[-0.1, 0.0], [-0.5, -0.9], [-0.1, -1.5], [0.25, -0.8], [0.6, 0.0]]);
        q.ball(pale, -0.85, -0.05, 0.36);
        q.disc(q.look.ink, -0.94, -0.14, 0.055);
        q.line(q.look.ink, 0.05, [-1.06, -0.28], [-0.84, -0.22]);
        q.ball(color(1), -1.62, 0.3, 0.36, 0.34);
        q.limb(color(1), [[-1.66, 0.6], [-1.7, 0.95]], [0.05, 0.08], 0);
        q.poly(near(q.look, 40, 0.66), [[-1.12, -0.16], [-1.5, 0.08], [-1.44, 0.18], [-1.08, 0.1]]);
        for (const x of [0.2, 0.4]) q.line(near(q.look, 40, 0.6), 0.07, [x, 0.4], [x + 0.35, 0.66]);
      }, 0.08, false, 0.05);
    },
  },
  // Everybody jump! Not yet!
  {
    draw: (shot) => {
      const { p, hue, own } = shot;
      scenery(shot, hue(30, 0.8), hue(80, 0.5), 0.26, 0.05);
      p.disc(light(p.look, hue(48, 0.85), 0.4), 0.1, 0.06, 0.2);
      peak(p, lerpColor(hue(30, 0.8), hue(270, 0.45), 0.5), light(p.look, hue(30, 0.8), 0.5), -0.44, 0.27, 0.34, 0.24);
      p.form(hue(80, 0.5), (c) => c.ellipse(0, 0.68, 1.4, 0.46, 0, 0, TAU), 0);
      const late = Math.floor(own[0] * 4);
      const jumps: Partial<Pose>[] = [
        { ...FRONT, hands: [[-0.26, -1.04], [0.26, -1.04]], arms: [-1, 1], feet: [[-0.24, -0.1], [0.26, -0.06]], legs: [1, -1] },
        { ...FRONT, hands: [[-0.32, -0.86], [0.24, -1.08]], arms: [-1, 1], feet: [[-0.16, -0.24], [0.12, -0.16]], legs: [1, -1] },
        { ...FRONT, hands: [[-0.2, -1.08], [0.34, -0.8]], arms: [-1, 1], feet: [[-0.3, -0.18], [0.2, -0.02]], legs: [1, -1] },
      ];
      [-0.48, -0.16, 0.16, 0.48].forEach((x, i) => {
        const up = i !== late;
        const y = up ? 0.2 - ((i * 7) % 3) * 0.04 : 0.42;
        p.disc(deep(p.look, hue(80, 0.5), 0.3), x, 0.43, up ? 0.07 : 0.11, 0.018);
        human(shot, i, x, y, 0.52, up ? jumps[i % 3] : { face: 0, hip: [0, -0.32], neck: [0, -0.62], hands: [[-0.2, -0.3], [0.2, -0.3]], feet: [[-0.1, 0], [0.1, 0]], legs: [1, -1], arms: [1, -1] }, { mood: up ? 'laugh' : 'open' });
      });
    },
  },
  // Only the most necessary things
  {
    draw: (shot) => {
      const { p, hue, color } = shot;
      const { ink, pale } = p.look;
      scenery(shot, hue(195, 0.8), hue(100, 0.55), 0.12, 0.1);
      p.flat(lerpColor(ink, pale, 0.46), -0.8, 0.32, 1.6, 0.4);
      for (const x of [-0.5, -0.1, 0.3]) p.flat(pale, x, 0.4, 0.2, 0.022);
      const body = color(0);
      const high: [string, number, number, number, number, number][] = [
        [hue(28, 0.45), -0.26, -0.04, 0.5, 0.1, 0.03],
        [color(1), -0.3, -0.13, 0.3, 0.1, -0.05],
        [color(2), 0.02, -0.14, 0.24, 0.1, 0.06],
        [hue(45, 0.66), -0.2, -0.22, 0.34, 0.09, 0.02],
      ];
      for (const [tone, x, y, w, h, turn] of high) p.at(x + w / 2, y + h / 2, 1, (q) => {
        q.box(tone, -w / 2, -h / 2, w, h, 0.02, 0.012);
        for (const t of [-0.3, 0.3]) q.line(deep(q.look, tone, 0.35), 0.014, [t * w, -h / 2], [t * w, h / 2]);
      }, turn);
      p.at(-0.06, -0.27, 1, (q) => q.blob(color(3), [[-0.46, -0.05], [-0.3, 0.04], [0.3, 0.04], [0.46, -0.05], [0.3, 0.0], [-0.3, 0.0]], 0.012), -0.06);
      p.stroke(ink, 0.014, (c) => c.arc(0.2, -0.33, 0.07, 0, TAU));
      p.stroke(ink, 0.014, (c) => c.arc(0.36, -0.3, 0.07, 0, TAU));
      p.line(color(1), 0.016, [0.2, -0.33], [0.29, -0.42], [0.36, -0.3]);
      // A dog has the best seat
      p.at(-0.2, -0.36, 0.1, (q) => {
        const fur = near(q.look, 30, 0.56);
        q.blob(fur, [[-0.6, 0.6], [-0.5, -0.2], [0.1, -0.5], [0.4, 0.6]], 0.1);
        q.ball(fur, 0.15, -0.7, 0.42, 0.4, 0, 0.1);
        q.ball(light(q.look, fur, 0.4), 0.46, -0.56, 0.26, 0.2, 0, 0.09);
        q.disc(ink, 0.66, -0.66, 0.09);
        q.disc(ink, 0.24, -0.78, 0.06);
        q.limb(deep(q.look, fur, 0.35), [[-0.1, -0.9], [-0.55, -1.0], [-0.8, -0.8]], [0.13, 0.15, 0.1], 0.08);
      });
      p.form(body, (c) => {
        c.moveTo(-0.44, 0.34);
        c.lineTo(-0.44, 0.18);
        c.quadraticCurveTo(-0.42, 0.13, -0.3, 0.12);
        c.lineTo(-0.23, 0.02);
        c.quadraticCurveTo(-0.21, -0.0, -0.17, 0.0);
        c.lineTo(0.18, 0.0);
        c.quadraticCurveTo(0.24, 0.02, 0.29, 0.12);
        c.quadraticCurveTo(0.5, 0.14, 0.52, 0.24);
        c.lineTo(0.52, 0.36);
        c.closePath();
      }, 0.013);
      for (const [x, w] of [[-0.19, 0.17], [0.03, 0.18]]) p.box(light(p.look, hue(200, 0.8), 0.35), x, 0.03, w, 0.1, 0.02, 0.011);
      for (const [i, x] of [-0.12, 0.13].entries()) p.at(x, 0.09, 0.052, (q) => drawHead(q, { ...shot.person(i), beard: 0 }, 0.5, false, i ? 'smile' : 'laugh'), 0, false, 0.14);
      p.flat(body, -0.22, 0.13, 0.5, 0.05);
      p.line(deep(p.look, body, 0.4), 0.01, [0.0, 0.02], [0.0, 0.33]);
      p.disc(light(p.look, hue(48, 0.85), 0.5), 0.49, 0.23, 0.026);
      p.limb(pale, [[-0.46, 0.33], [0.54, 0.36]], [0.016, 0.016], 0.01);
      for (const x of [-0.27, 0.34]) {
        p.ball(ink, x, 0.36, 0.09, 0.076, 0, 0.012);
        p.disc(pale, x, 0.36, 0.036);
      }
      for (const [x, r] of [[-0.54, 0.035], [-0.62, 0.05]]) p.ball(lerpColor(pale, ink, 0.18), x, 0.32, r, r, 0, 0.008);
    },
  },
  // A picture of me, and of whom else?
  {
    draw: (shot) => {
      const { p, hue, color } = shot;
      scenery(shot, hue(195, 0.8), hue(95, 0.55), 0.0, 0.1);
      for (const [x, h] of [[-0.58, 0.5], [-0.4, 0.36], [0.62, 0.54]]) fir(p, hue(140, 0.38), x, 0.06, h);
      p.poly(color(2), [[0.02, 0.32], [0.6, 0.32], [0.72, 0.5], [-0.04, 0.5]], 0.01);
      // The guest at the picnic
      const fur = distinct(hue(95, 0.55), [hue(25, 0.4), p.look.ink], 60);
      p.at(0.36, 0.3, 0.3, (q) => {
        q.blob(fur, [[-0.62, 0.3], [-0.7, -0.3], [-0.3, -0.8], [0.3, -0.8], [0.7, -0.3], [0.62, 0.3], [0, 0.42]]);
        for (const side of [-1, 1]) {
          q.ball(fur, side * 0.34, -1.36, 0.16);
          q.disc(light(q.look, fur, 0.35), side * 0.34, -1.36, 0.08);
          q.ball(fur, side * 0.44, 0.34, 0.24, 0.17);
        }
        q.disc(light(q.look, fur, 0.22), 0, -0.14, 0.36, 0.42);
        q.ball(fur, 0, -1.04, 0.46, 0.42);
        q.disc(light(q.look, fur, 0.45), 0, -0.9, 0.23, 0.18);
        q.disc(q.look.ink, 0, -0.98, 0.08, 0.06);
        const line = distinct(fur, [q.look.ink, q.look.pale], 60);
        for (const x of [-0.18, 0.18]) q.disc(line, x, -1.12, 0.045, 0.055);
        q.arc(q.look.ink, 0.04, 0, -0.92, 0.12, 0.2, Math.PI - 0.2);
        q.poly(color(3), [[-0.4, -1.32], [0.4, -1.32], [0, -1.86]]);
        q.limb(fur, [[-0.5, -0.5], [-0.72, -0.1], [-0.4, -0.05]], [0.17, 0.16, 0.13]);
        q.limb(fur, [[0.5, -0.5], [0.85, -0.7], [0.95, -1.06]], [0.17, 0.15, 0.13]);
        q.poly(near(q.look, 40, 0.74), [[-0.56, -0.12], [-0.12, -0.2], [-0.24, 0.12]]);
      }, 0, false, 0.036);
      // The one who takes the picture
      human(shot, 0, -0.3, 1.0, 1.32, { ...FRONT, hands: [[-0.13, -0.6], [0.12, -0.5]], arms: [1, -1] }, { mood: 'laugh' }, { child: false });
      p.limb(shot.person(0).top, [[-0.4, 0.07], [-0.52, 0.28], [-0.76, 0.6]], [0.058, 0.085, 0.14], 0.012);
    },
  },
  // Hold still
  {
    draw: (shot) => {
      const { p, hue, color, own } = shot;
      const { ink } = p.look;
      scenery(shot, hue(45, 0.84), hue(105, 0.52), 0.08, 0.06);
      puff(p, p.look.pale, -0.42, -0.34, 0.07);
      p.box(hue(20, 0.6), 0.3, -0.24, 0.3, 0.34, 0, 0.012);
      p.poly(hue(0, 0.44), [[0.25, -0.24], [0.45, -0.42], [0.65, -0.24]], 0.012);
      p.box(p.look.pale, 0.4, -0.16, 0.1, 0.1, 0, 0.01);
      for (const [i, x] of [-0.42, -0.14, 0.16].entries()) human(shot, i, x, 0.34, 0.62, { ...FRONT, hands: [[-0.13, -0.46], [0.13, -0.46]] }, { mood: (['smile', 'open', 'laugh'] as const)[i] });
      const fur = distinct(hue(105, 0.52), [hue(28, 0.6), p.look.pale, ink], 80);
      const turn = -0.06;
      for (const [shift, alpha] of [[0.4, 0.22], [0.27, 0.32], [0.14, 0.45]]) p.at(shift, 0.2, 1, (q) => q.blob(withAlpha(fur, alpha), [[-0.5, 0.0], [-0.3, -0.13], [0.3, -0.12], [0.5, -0.06], [0.44, 0.1], [0, 0.14], [-0.4, 0.12]], 0), turn);
      p.at(-0.06, 0.2, 1, (q) => {
        for (const [x, y] of [[0.24, 0.2], [0.34, 0.17], [-0.18, 0.21], [-0.28, 0.17]]) q.limb(fur, [[x * 0.8, 0.05], [x, y - 0.02], [x + (x > 0 ? 0.13 : -0.13), y + 0.02]], [0.05, 0.034, 0.024], 0.012);
        q.limb(fur, [[0.3, -0.03], [0.48, -0.1], [0.62, -0.06]], [0.04, 0.036, 0.02], 0.012);
        q.blob(fur, [[-0.34, -0.02], [-0.1, -0.12], [0.26, -0.1], [0.36, 0.0], [0.26, 0.09], [-0.1, 0.12], [-0.3, 0.08]], 0.012);
        q.limb(color(0), [[-0.3, -0.07], [-0.27, 0.08]], [0.018, 0.018], 0.01);
        q.blob(fur, [[-0.64, -0.02], [-0.5, -0.14], [-0.36, -0.13], [-0.28, 0.0], [-0.38, 0.09], [-0.58, 0.07]], 0.012);
        q.limb(deep(q.look, fur, 0.32), [[-0.38, -0.1], [-0.22, -0.18], [-0.1, -0.17]], [0.034, 0.042, 0.02], 0.012);
        q.limb(hue(355, 0.6), [[-0.54, 0.06], [-0.44, 0.13], [-0.34, 0.14]], [0.022, 0.026, 0.02], 0.01);
        q.disc(ink, -0.645, -0.03, 0.034, 0.028);
        q.disc(distinct(fur, [ink, q.look.pale], 60), -0.48, -0.06, 0.018, 0.024);
      }, turn + (own[1] - 0.5) * 0.08);
      for (const y of [0.1, 0.18, 0.28]) p.line(withAlpha(p.look.pale, 0.7), 0.012, [0.36, y], [0.66, y - 0.02]);
    },
  },
  // Grandpa takes the group picture
  {
    draw: (shot) => {
      const { p, hue, color } = shot;
      scenery(shot, hue(200, 0.8), hue(38, 0.74), 0.16);
      p.poly(hue(15, 0.66), [[-0.8, -0.8], [0.8, -0.8], [0.8, 0.1], [-0.8, 0.1]], 0);
      for (const x of [-0.5, 0.06, 0.6]) {
        p.box(hue(205, 0.5), x - 0.09, -0.36, 0.18, 0.3, 0, 0.01);
        p.line(p.look.pale, 0.012, [x, -0.36], [x, -0.06]);
        p.box(hue(28, 0.44), x - 0.11, -0.08, 0.22, 0.05, 0, 0.01);
        for (const d of [-0.06, 0, 0.06]) p.ball(color(d > 0 ? 1 : 2), x + d, -0.1, 0.035, 0.035, 0, 0.006);
      }
      for (const [i, x] of [-0.5, -0.24, 0.22, 0.5].entries()) human(shot, i, x, 0.44, 1.14, { ...FRONT, hands: i % 2 ? [[-0.12, -0.46], [0.12, -0.46]] : [[-0.02, -0.5], [0.05, -0.5]], face: 0 }, { mood: 'smile' }, { child: false, beard: 0 });
      human(shot, 5, 0.0, 0.46, 0.5, { ...FRONT, hands: [[-0.2, -0.62], [0.22, -0.96]], arms: [1, 1] }, { mood: 'laugh', held: [(q) => scoop(q, near(q.look, 36, 0.64), color(0), 0, -0.08, 0.075), null] }, { child: true });
    },
  },
  // Who took this one?
  {
    draw: (shot) => {
      const { p, hue, color } = shot;
      const { ink, pale, look } = { ...p.look, look: p.look };
      const dark = lerpColor(hue(235, 0.16), ink, 0.45);
      p.flat(dark, -0.8, -0.8, 1.6, 1.6);
      for (let i = 0; i < 12; i++) p.disc(light(look, hue(50, 0.85), 0.5), -0.64 + ((i * 0.618) % 1) * 1.28, -0.46 + ((i * 0.37) % 1) * 0.3, 0.007);
      p.disc(lerpColor(dark, hue(90, 0.6), 0.45), 0.02, 0.34, 0.66, 0.2);
      p.poly(lerpColor(color(0), dark, 0.25), [[-0.72, 0.24], [-0.44, -0.18], [-0.12, 0.24]], 0.012);
      p.poly(light(look, hue(45, 0.8), 0.3), [[-0.44, -0.06], [-0.34, 0.24], [-0.54, 0.24]], 0.01);
      p.box(color(1), -0.02, 0.06, 0.24, 0.3, 0.06, 0.012);
      p.box(deep(look, color(1), 0.2), 0.02, 0.2, 0.16, 0.12, 0.03, 0.01);
      p.poly(ink, [[-0.03, 0.09], [0.1, -0.02], [0.23, 0.09]], 0.01);
      const grey = lerpColor(look.night ? pale : ink, look.night ? ink : pale, 0.5);
      for (const [i, x, y, s] of [[0, -0.14, 0.32, 0.115], [1, 0.36, 0.32, 0.125], [2, 0.11, -0.05, 0.095]] as const) p.at(x, y, s, (q) => {
        if (i < 2) {
          q.limb(grey, [[i ? 0.5 : -0.5, 0.7], [i ? 1.2 : -1.2, 0.5], [i ? 1.45 : -1.45, -0.2]], [0.24, 0.26, 0.14], 0.1);
          q.blob(grey, [[-0.7, 1.0], [-0.74, 0.4], [0, 0.1], [0.74, 0.4], [0.7, 1.0]], 0.1);
        }
        for (const side of [-1, 1]) q.poly(grey, [[side * 0.4, -0.86], [side * 0.92, -1.2], [side * 0.95, -0.4]], 0.1);
        q.blob(light(look, grey, 0.35), [[0, -0.95], [0.8, -0.7], [1.12, 0.0], [0.5, 0.5], [0, 0.66], [-0.5, 0.5], [-1.12, 0.0], [-0.8, -0.7]], 0.1);
        for (const side of [-1, 1]) {
          q.blob(ink, [[side * 0.12, -0.2], [side * 0.5, -0.4], [side * 0.98, 0.02], [side * 0.5, 0.18], [side * 0.16, 0.1]], 0);
          q.disc(light(look, hue(50, 0.85), 0.4), side * 0.42, -0.12, 0.13);
        }
        q.disc(ink, 0, 0.36, 0.13, 0.1);
        if (i === 1) q.poly(hue(42, 0.74), [[-0.7, 0.5], [0.0, 0.42], [-0.2, 0.9]], 0.1);
        if (i === 0) for (let k = 0; k < 3; k++) q.limb(hue(12, 0.5), [[0.2 + k * 0.42, 0.84], [0.5 + k * 0.42, 0.92]], [0.13, 0.13], 0.09);
      });
    },
  },
  // It stood for two thousand years
  {
    draw: (shot) => {
      const { p, hue } = shot;
      scenery(shot, hue(200, 0.78), hue(42, 0.72), 0.14);
      p.form(hue(110, 0.5), (c) => c.ellipse(-0.4, 0.16, 0.5, 0.1, 0, 0, TAU), 0);
      const stone = light(p.look, hue(40, 0.82), 0.35);
      const column = (x: number, y: number, turn: number) => p.at(x, y, 1, (q) => {
        q.box(stone, -0.075, -0.62, 0.15, 0.58, 0, 0.012);
        for (const t of [-0.035, 0, 0.035]) q.line(deep(q.look, stone, 0.22), 0.011, [t, -0.6], [t, -0.06]);
        q.box(stone, -0.11, -0.68, 0.22, 0.065, 0.01, 0.012);
        q.box(stone, -0.1, -0.05, 0.2, 0.055, 0.01, 0.012);
      }, turn);
      column(0.62, 0.32, 1.35);
      column(0.36, 0.34, 0.98);
      column(0.1, 0.36, 0.52);
      column(-0.12, 0.4, 0.18);
      for (const [x, y] of [[0.0, 0.42], [0.3, 0.43], [0.48, 0.4]]) p.poly(stone, [[x - 0.04, y + 0.02], [x - 0.02, y - 0.03], [x + 0.035, y - 0.01], [x + 0.03, y + 0.03]], 0.01);
      human(shot, 0, -0.36, 0.44, 0.76, { face: 0, hip: [-0.02, -0.46], neck: [0.03, -0.78], hands: [[-0.12, -0.45], [0.3, -0.74]], feet: [[-0.1, 0], [0.02, 0]], arms: [1, 1] }, { mood: 'closed', hat: (h) => {
        h.ball(near(h.look, 42, 0.72), 0, -0.6, 1.5, 0.3);
        h.box(near(h.look, 42, 0.72), -0.75, -1.3, 1.5, 0.75, 0.3);
      } });
    },
  },
  // Left or right of the tree?
  {
    draw: (shot) => {
      const { p, hue, color } = shot;
      const { pale, ink } = p.look;
      const snow = lerpColor(pale, hue(205, 0.8), 0.12);
      p.flat(hue(208, 0.62), -0.8, -0.8, 1.6, 1.6);
      peak(p, hue(222, 0.5), pale, 0.46, 0.0, 0.42, 0.42);
      p.poly(snow, [[-0.9, -0.36], [0.9, 0.16], [0.9, 0.9], [-0.9, 0.9]], 0.01);
      const track = lerpColor(snow, hue(215, 0.45), 0.5);
      for (const side of [-1, 1]) p.curve(track, 0.02, [[-0.72, -0.27 + side * 0.012], [-0.42, -0.12 + side * 0.024], [-0.2, 0.0 + side * 0.13], [0.06, 0.13 + side * 0.03], [0.24, 0.22 + side * 0.016]]);
      fir(p, hue(145, 0.36), -0.16, 0.06, 0.42);
      p.ball(snow, 0.34, 0.32, 0.16, 0.08, 0, 0.01);
      const wear = shot.person(0);
      for (const [x, lean] of [[0.3, -0.12], [0.4, 0.16]]) {
        p.limb(wear.low, [[x, 0.29], [x + lean * 0.5, 0.12]], [0.035, 0.028], 0.012);
        p.at(x + lean * 0.5, 0.09, 1, (q) => {
          q.box(ink, -0.03, -0.03, 0.1, 0.06, 0.02, 0.01);
          q.limb(color(1), [[-0.03, 0.2], [-0.03, -0.18], [0.0, -0.22]], [0.013, 0.013, 0.01], 0.01);
        }, lean);
      }
      p.ball(snow, 0.36, 0.37, 0.15, 0.07, 0, 0);
      human(shot, 1, -0.42, 0.4, 0.56, { face: 1, hands: [[0.08, -0.92], [0.24, -0.68]], feet: [[-0.09, 0], [0.09, 0]], arms: [1, 1] }, { mood: 'open', hat: (h) => {
        h.blob(color(2), [[-1.05, -0.2], [-0.7, -1.2], [0.7, -1.2], [1.05, -0.2], [0, -0.45]]);
        h.ball(pale, 0, -1.35, 0.32);
      } });
      for (const y of [0.4, 0.425]) p.limb(color(2), [[-0.62, y], [-0.22, y], [-0.17, y - 0.03]], [0.011, 0.011, 0.009], 0.008);
    },
  },
  // The boat has a small problem
  {
    draw: (shot) => {
      const { p, hue, color } = shot;
      const lake = hue(198, 0.52);
      p.flat(hue(200, 0.84), -0.8, -0.8, 1.6, 1.6);
      peak(p, hue(230, 0.55), p.look.pale, -0.34, -0.02, 0.42, 0.36);
      peak(p, hue(230, 0.62), p.look.pale, 0.3, -0.02, 0.4, 0.27);
      p.flat(hue(130, 0.42), -0.8, -0.06, 1.6, 0.08);
      p.flat(lake, -0.8, 0.0, 1.6, 0.8);
      ripples(p, light(p.look, lake, 0.35), 0.06, 8);
      p.at(0, 0.02, 1, () => {
        human(shot, 0, -0.32, 0.56, 0.6, { ...FRONT, face: 0.6, hip: [0, -0.3], neck: [0, -0.62], hands: [[0.1, -0.5], [0.2, -0.7]], feet: [[0, 0], [0.1, 0]], arms: [1, 1] }, { mood: 'smile', hat: (h) => h.box(near(h.look, 42, 0.75), -1.1, -0.95, 2.2, 0.42, 0.2) }, { child: false });
        human(shot, 1, 0.0, 0.56, 0.58, { ...FRONT, hip: [0, -0.3], neck: [0, -0.62], hands: [[-0.14, -0.4], [0.2, -0.84]], feet: [[0, 0], [0.1, 0]], arms: [1, 1] }, { mood: 'calm', held: [null, (q) => {
          q.line(q.look.ink, 0.018, [0, 0.06], [0, -0.36]);
          q.form(color(0), (c) => {
            c.moveTo(-0.32, -0.3);
            c.quadraticCurveTo(0, -0.72, 0.32, -0.3);
            c.closePath();
          });
        }] }, { child: false });
        human(shot, 2, 0.3, 0.54, 0.54, { ...FRONT, face: -0.6, hip: [0, -0.3], neck: [0, -0.62], hands: [[-0.2, -0.66], [-0.1, -0.5]], feet: [[0, 0], [0.1, 0]], arms: [-1, -1] }, { mood: 'open' }, { child: true });
      });
      p.poly(withAlpha(lake, 0.86), [[-0.8, 0.31], [0.8, 0.31], [0.8, 0.9], [-0.8, 0.9]], 0);
      p.stroke(light(p.look, lake, 0.55), 0.014, (c) => c.ellipse(-0.02, 0.315, 0.52, 0.045, 0, 0, TAU));
      p.blob(hue(28, 0.44), [[0.42, 0.33], [0.6, 0.2], [0.63, 0.24], [0.56, 0.34]], 0.012);
      for (const [x, y] of [[-0.52, 0.4], [-0.58, 0.3]]) p.stroke(p.look.pale, 0.01, (c) => c.arc(x, y, 0.02, 0, TAU));
      p.at(-0.5, 0.2, 0.07, (q) => {
        q.blob(color(1), [[-1.2, 0.1], [-0.6, -0.1], [0.2, -0.2], [0.5, -1.0], [1.0, -1.0], [1.0, -0.4], [0.8, 0.3], [-0.6, 0.6]], 0.12);
        q.facet(hue(40, 0.66), [1.0, -0.9], [1.6, -0.7], [1.0, -0.55]);
        q.disc(q.look.ink, 0.75, -0.8, 0.1);
      });
    },
  },
  // Which one is the statue?
  {
    tall: true,
    draw: (shot) => {
      const { p, hue } = shot;
      const { pale, ink } = p.look;
      scenery(shot, hue(200, 0.8), hue(100, 0.55), 0.4);
      for (const [x, h] of [[-0.42, 0.42], [0.44, 0.5]]) {
        p.limb(hue(30, 0.42), [[x, 0.42], [x, 0.2]], [0.02, 0.02], 0.01);
        p.ball(hue(130, 0.46), x, 0.42 - h, 0.16, 0.22, 0, 0.012);
      }
      const stone = lerpColor(pale, ink, 0.34);
      const hero: Partial<Pose> = { face: 1, hip: [0, -0.47], neck: [0.0, -0.79], hands: [[-0.16, -0.48], [0.28, -0.98]], feet: [[-0.12, 0], [0.1, 0]], arms: [1, 1], legs: [-1, -1] };
      p.box(stone, -0.04, 0.12, 0.42, 0.4, 0, 0.012);
      p.box(stone, -0.08, 0.07, 0.5, 0.06, 0, 0.012);
      const grey = { skin: stone, hair: deep(p.look, stone, 0.12), top: stone, low: stone, trim: stone, shoe: stone };
      human(shot, 0, 0.17, 0.08, 0.6, hero, { mood: 'calm' }, { ...grey, cut: 'coat', cloth: 0, beard: 1, style: 0, child: false, specs: false });
      human(shot, 1, -0.24, 0.56, 0.66, hero, { mood: 'calm' }, { child: false });
      for (const [x, y] of [[0.17, -0.56], [-0.24, -0.15]]) p.at(x, y, 0.06, (q) => {
        const dove = lerpColor(hue(215, 0.55), pale, 0.3);
        q.blob(dove, [[-1.3, -0.1], [-0.4, -0.7], [0.3, -0.8], [0.5, -1.4], [1.0, -1.4], [1.0, -0.7], [0.6, 0.0], [-0.4, 0.2]], 0.14);
        q.facet(hue(40, 0.66), [1.0, -1.2], [1.4, -1.0], [1.0, -0.9]);
        q.disc(ink, 0.75, -1.15, 0.1);
      });
    },
  },
  // The proud angler
  {
    draw: (shot) => {
      const { p, hue } = shot;
      const { ink, pale } = p.look;
      const water = hue(200, 0.5);
      scenery(shot, hue(35, 0.82), water, -0.04);
      p.disc(light(p.look, hue(30, 0.8), 0.5), -0.44, -0.12, 0.1);
      ripples(p, light(p.look, water, 0.35), 0.02, 6);
      const scale = distinct(water, [hue(170, 0.62), hue(340, 0.6), pale], 60);
      p.at(0.28, 0.12, 1, (q) => {
        q.blob(scale, [[-0.4, 0.28], [-0.42, 0.0], [-0.28, -0.26], [0.04, -0.36], [0.34, -0.2], [0.5, 0.28]], 0.013);
        q.blob(deep(q.look, scale, 0.15), [[-0.02, -0.35], [0.14, -0.5], [0.24, -0.42], [0.22, -0.28]], 0.012);
        q.blob(light(q.look, scale, 0.4), [[-0.4, 0.28], [-0.38, 0.1], [-0.1, 0.12], [0.1, 0.28]], 0);
        q.curve(deep(q.look, scale, 0.6), 0.018, [[-0.4, 0.04], [-0.24, 0.1], [-0.06, 0.02]]);
        q.disc(distinct(scale, [ink, pale], 80), -0.18, -0.12, 0.036, 0.046);
        for (const [x, y] of [[0.16, -0.1], [0.28, 0.0], [0.14, 0.06], [0.3, 0.14]]) q.arc(deep(q.look, scale, 0.25), 0.014, x, y, 0.05, -1.2, 1.2);
      });
      p.stroke(light(p.look, water, 0.6), 0.016, (c) => c.ellipse(0.32, 0.4, 0.5, 0.05, 0, Math.PI, TAU));
      p.box(hue(30, 0.48), -0.8, 0.36, 0.92, 0.07, 0, 0.012);
      for (const x of [-0.6, -0.36, -0.1]) p.line(hue(30, 0.32), 0.01, [x, 0.36], [x, 0.43]);
      p.limb(hue(30, 0.4), [[0.05, 0.4], [0.05, 0.7]], [0.03, 0.03], 0.012);
      human(shot, 0, -0.38, 0.37, 0.72, { face: 0, hip: [0, -0.47], neck: [0, -0.79], hands: [[-0.2, -0.5], [0.24, -0.82]], feet: [[-0.09, 0], [0.09, 0]], arms: [1, 1] }, { mood: 'laugh', held: [(q) => {
        q.limb(near(q.look, 32, 0.45), [[0, 0.12], [-0.12, -0.7]], [0.012, 0.007]);
      }, (q) => {
        q.line(ink, 0.01, [0, 0], [0.02, 0.13]);
        q.at(0.025, 0.17, 0.05, (f) => {
          f.blob(near(f.look, 25, 0.62), [[0, -0.8], [0.4, -0.2], [0.2, 0.5], [0.5, 1.0], [-0.5, 1.0], [-0.2, 0.5], [-0.4, -0.2]], 0.16);
          f.disc(ink, 0.1, -0.4, 0.09);
        });
      }] });
    },
  },
  // It was a very good hat
  {
    tall: true,
    draw: (shot) => {
      const { p, hue, color } = shot;
      const { ink, pale } = p.look;
      scenery(shot, hue(200, 0.82), hue(60, 0.64), 0.2);
      peak(p, hue(18, 0.6), pale, -0.24, 0.22, 0.46, 0.44);
      peak(p, hue(18, 0.68), pale, 0.4, 0.22, 0.34, 0.3);
      p.flat(hue(60, 0.64), -0.8, 0.2, 1.6, 0.8);
      const wool = distinct(hue(18, 0.6), [pale, hue(30, 0.5)], 60);
      const straw = hue(44, 0.74);
      p.at(0.2, 0.1, 1, (q) => {
        for (const x of [0.06, 0.24]) q.limb(wool, [[x, 0.3], [x, 0.56]], [0.05, 0.04], 0.012);
        q.blob(wool, [[-0.1, 0.36], [-0.12, 0.12], [0.0, 0.0], [0.3, 0.02], [0.5, 0.2], [0.44, 0.42]], 0.012);
        q.limb(wool, [[0.0, 0.2], [0.02, -0.14], [-0.02, -0.4]], [0.13, 0.095, 0.09], 0.012);
        for (const x of [-0.06, 0.06]) q.limb(wool, [[x, -0.48], [x + 0.02, -0.63]], [0.026, 0.016], 0.012);
        q.blob(wool, [[-0.1, -0.52], [0.06, -0.5], [0.08, -0.36], [-0.06, -0.3], [-0.24, -0.32], [-0.25, -0.41]], 0.012);
        for (const [x, y] of [[-0.02, -0.55], [0.04, -0.52], [-0.07, -0.53]]) q.ball(wool, x, y, 0.045, 0.045, 0, 0.01);
        q.disc(ink, -0.06, -0.43, 0.018, 0.024);
        for (const d of [-0.03, 0.0, 0.03]) q.line(ink, 0.008, [-0.07 + d * 0.6, -0.455], [-0.08 + d, -0.485]);
        q.limb(color(0), [[-0.1, -0.12], [0.02, -0.08], [0.12, -0.12]], [0.03, 0.03, 0.03], 0.01);
        for (const x of [-0.06, 0.02, 0.09]) q.ball(color(1), x, -0.05, 0.028, 0.028, 0, 0.008);
      });
      human(shot, 0, -0.18, 0.58, 0.72, { ...FRONT, hands: [[-0.14, -0.46], [0.16, -0.46]] }, { mood: 'smile' }, { child: false });
      p.at(-0.14, -0.21, 1, (q) => {
        q.ball(straw, 0, 0, 0.17, 0.05, -0.22, 0.012);
        q.blob(straw, [[-0.09, -0.01], [-0.07, -0.1], [0.06, -0.12], [0.09, -0.04]], 0.012);
        q.limb(color(2), [[-0.085, -0.02], [0.0, -0.03], [0.09, -0.05]], [0.014, 0.014, 0.014], 0.008);
        q.facet(hue(200, 0.82), [0.12, -0.08], [0.2, -0.02], [0.1, 0.0]);
      }, -0.2);
    },
  },
  // Dad has become a mermaid
  {
    draw: (shot) => {
      const { p, hue, color } = shot;
      scenery(shot, hue(195, 0.82), hue(42, 0.78), -0.1);
      p.flat(hue(205, 0.52), -0.8, -0.24, 1.6, 0.16);
      p.curve(p.look.pale, 0.02, [[-0.8, -0.08], [-0.4, -0.1], [0, -0.07], [0.4, -0.1], [0.8, -0.08]]);
      p.line(p.look.ink, 0.016, [-0.5, 0.14], [-0.42, -0.34]);
      p.form(color(0), (c) => {
        c.moveTo(-0.7, -0.26);
        c.quadraticCurveTo(-0.44, -0.62, -0.12, -0.18);
        c.closePath();
      }, 0.012);
      p.facet(color(1), [-0.42, -0.45], [-0.5, -0.24], [-0.32, -0.21]);
      const sand = deep(p.look, hue(42, 0.78), 0.14);
      p.blob(sand, [[-0.22, 0.12], [0.1, 0.1], [0.34, 0.2], [0.46, 0.1], [0.62, 0.02], [0.58, 0.22], [0.64, 0.42], [0.44, 0.34], [0.2, 0.38], [-0.16, 0.38], [-0.32, 0.26]], 0.012);
      for (const [x, y] of [[0.06, 0.2], [0.18, 0.2], [0.12, 0.28], [0.24, 0.28], [0.0, 0.28], [0.3, 0.24]]) p.arc(deep(p.look, sand, 0.25), 0.012, x, y, 0.05, 0.1, Math.PI - 0.1);
      for (const [x, y] of [[-0.12, 0.2], [-0.1, 0.3]]) {
        p.ball(hue(345, 0.66), x, y, 0.045, 0.05, 0, 0.01);
        for (const d of [-0.02, 0, 0.02]) p.line(hue(345, 0.45), 0.007, [x + d, y - 0.035], [x + d * 0.4, y + 0.04]);
      }
      const father = shot.person(0, { child: false, cut: 'trousers' });
      p.at(-0.38, 0.22, 0.125, (q) => drawHead(q, { ...father, beard: 1 }, 0.1, false, 'closed'), -0.35, false, 0.08);
      // A crab has moved in
      p.at(0.42, 0.18, 0.055, (q) => {
        const red = near(q.look, 8, 0.52);
        for (const side of [-1, 1]) {
          q.limb(red, [[side * 0.8, -0.2], [side * 1.3, -0.7]], [0.12, 0.12], 0.12);
          q.ball(red, side * 1.4, -0.95, 0.4, 0.32, 0, 0.14);
          for (const y of [0.2, 0.5]) q.line(red, 0.16, [side * 0.7, y], [side * 1.4, y + 0.4]);
          q.line(red, 0.14, [side * 0.3, -0.5], [side * 0.3, -1.0]);
          q.disc(q.look.ink, side * 0.3, -1.05, 0.15);
        }
        q.ball(red, 0, 0, 1, 0.7, 0, 0.14);
      });
      human(shot, 2, 0.04, 0.12, 0.42, { face: -1, hands: [[-0.2, -0.86], [-0.16, -0.5]], arms: [-1, -1], feet: [[-0.09, 0], [0.09, 0]], legs: [1, 1] }, { mood: 'laugh', held: [null, (q) => {
        q.limb(near(q.look, 32, 0.5), [[0, -0.16], [-0.02, 0.24]], [0.018, 0.018]);
        q.blob(color(2), [[-0.09, 0.22], [0.05, 0.22], [0.04, 0.38], [-0.03, 0.44], [-0.09, 0.36]]);
      }] }, { child: true });
    },
  },
];

/** The pictures that they show to the neighbours */
const NICE: readonly Photo[] = [
  {
    draw: (shot) => {
      const { p, hue } = shot;
      scenery(shot, hue(22, 0.72), hue(265, 0.38), 0.06);
      p.disc(light(p.look, hue(45, 0.85), 0.3), 0.12, 0.06, 0.2);
      p.flat(hue(265, 0.38), -0.8, 0.06, 1.6, 0.8);
      for (let i = 0; i < 5; i++) p.line(hue(38, 0.76), 0.02, [0.12 - 0.17 + i * 0.03, 0.12 + i * 0.06], [0.12 + 0.17 - i * 0.03, 0.12 + i * 0.06]);
      const dark = deep(p.look, hue(265, 0.24), 0.4);
      p.blob(dark, [[-0.9, 0.5], [-0.8, 0.3], [-0.3, 0.32], [0.0, 0.46], [0.1, 0.9], [-0.9, 0.9]], 0);
      p.limb(dark, [[-0.5, 0.36], [-0.42, 0.0], [-0.3, -0.24]], [0.03, 0.022, 0.018], 0);
      for (const a of [-2.9, -2.3, -1.5, -0.7, 0.0]) p.limb(dark, [[-0.3, -0.24], polar(0.16, a, -0.3, -0.27), polar(0.27, a + (Math.cos(a) > 0 ? 0.4 : -0.4), -0.3, -0.24)], [0.014, 0.034, 0.006], 0);
    },
  },
  {
    draw: (shot) => {
      const { p, hue, color } = shot;
      p.flat(hue(200, 0.8), -0.8, -0.8, 1.6, 1.6);
      puff(p, p.look.pale, 0.4, -0.34, 0.07);
      peak(p, hue(222, 0.5), p.look.pale, -0.22, 0.02, 0.46, 0.44);
      peak(p, hue(222, 0.6), p.look.pale, 0.34, 0.02, 0.4, 0.3);
      p.flat(hue(192, 0.5), -0.8, 0.02, 1.6, 0.8);
      p.facet(lerpColor(hue(192, 0.5), hue(222, 0.5), 0.5), [-0.62, 0.02], [0.18, 0.02], [-0.22, 0.32]);
      ripples(p, hue(192, 0.75), 0.1, 6);
      p.blob(hue(105, 0.48), [[-0.9, 0.36], [-0.3, 0.3], [0.2, 0.42], [0.5, 0.8], [-0.9, 0.8]], 0);
      for (const [x, h] of [[-0.56, 0.36], [-0.4, 0.28]]) fir(p, hue(140, 0.36), x, 0.38, h);
      p.poly(p.look.pale, [[0.3, 0.2], [0.3, -0.08], [0.46, 0.18]], 0.01);
      p.poly(color(0), [[0.28, 0.2], [0.28, 0.0], [0.18, 0.18]], 0.01);
      p.blob(hue(20, 0.44), [[0.14, 0.21], [0.5, 0.21], [0.44, 0.28], [0.2, 0.28]], 0.01);
    },
  },
  {
    draw: (shot) => {
      const { p, hue, color } = shot;
      scenery(shot, hue(48, 0.86), hue(105, 0.52), 0.1, 0.1);
      p.poly(p.look.pale, [[0.16, 0.14], [0.21, -0.2], [0.39, -0.2], [0.44, 0.14]], 0.012);
      p.poly(hue(5, 0.46), [[0.18, -0.2], [0.3, -0.32], [0.42, -0.2]], 0.012);
      for (let i = 0; i < 4; i++) p.at(0.3, -0.18, 1, (q) => {
        q.line(hue(30, 0.4), 0.014, [0, 0], [0.3, 0]);
        q.box(p.look.pale, 0.08, 0.0, 0.22, 0.07, 0, 0.009);
      }, i * 1.571 + 0.4);
      for (let i = 0; i < 26; i++) {
        const [x, y] = [-0.68 + ((i * 0.618) % 1) * 1.36, 0.2 + ((i * 0.37) % 1) * 0.3];
        p.line(hue(120, 0.36), 0.008, [x, y], [x, y + 0.05]);
        p.ball(color(i % 3), x, y, 0.018 + y * 0.03, 0.018 + y * 0.03, 0, 0.005);
      }
    },
  },
  {
    draw: (shot) => {
      const { p, hue, color } = shot;
      scenery(shot, hue(200, 0.8), hue(38, 0.7), 0.24);
      for (const [i, x] of [-0.62, -0.32, 0.02, 0.34].entries()) {
        const h = 0.42 + ((i * 0.37) % 1) * 0.16;
        const wall = [color(0), hue(45, 0.78), color(1), light(p.look, color(2), 0.3)][i];
        p.box(wall, x, 0.26 - h, 0.29, h, 0, 0.011);
        p.poly(hue(12, 0.44), [[x - 0.03, 0.26 - h], [x + 0.145, 0.12 - h], [x + 0.32, 0.26 - h]], 0.011);
        for (const [dx, dy] of [[0.05, 0.08], [0.17, 0.08]]) p.box(light(p.look, hue(205, 0.75), 0.2), x + dx, 0.26 - h + dy, 0.075, 0.1, 0, 0.008);
        p.box(hue(28, 0.36), x + 0.1, 0.13, 0.09, 0.13, [0.045, 0.045, 0, 0], 0.009);
      }
      p.curve(p.look.ink, 0.008, [[-0.8, -0.3], [-0.3, -0.16], [0.2, -0.2], [0.8, -0.34]]);
      for (let i = 0; i < 9; i++) {
        const x = -0.66 + i * 0.165;
        const y = -0.19 - Math.abs(x + 0.05) ** 2 * 0.22;
        p.poly(color(i), [[x - 0.045, y], [x + 0.045, y], [x, y + 0.09]], 0.006);
      }
      human(shot, 0, -0.04, 0.42, 0.4, { ...FRONT, hands: [[-0.14, -0.46], [0.24, -0.92]], arms: [1, 1] }, { mood: 'smile' });
    },
  },
  // Balloons in the morning
  {
    draw: (shot) => {
      const { p, hue, color } = shot;
      scenery(shot, hue(350, 0.76), hue(95, 0.5), 0.2, 0.12);
      p.form(hue(120, 0.38), (c) => c.ellipse(-0.5, 0.46, 0.6, 0.26, 0, 0, TAU), 0);
      p.form(hue(80, 0.56), (c) => c.ellipse(0.5, 0.5, 0.7, 0.24, 0, 0, TAU), 0);
      for (const [i, x, y, r] of [[0, -0.28, -0.1, 0.23], [1, 0.36, -0.22, 0.16], [2, 0.1, 0.1, 0.09]] as const) p.at(x, y, r, (q) => {
        const cloth = distinct(hue(350, 0.76), [color(i), color(i + 1), q.look.pale], 70);
        for (const side of [-1, 1]) q.line(q.look.ink, 0.03, [side * 0.4, 0.9], [side * 0.18, 1.35]);
        q.box(hue(30, 0.44), -0.22, 1.3, 0.44, 0.3, 0.05, 0.04);
        const skin = (c: Ctx) => {
          c.moveTo(-0.32, 1.02);
          c.bezierCurveTo(-1.5, -0.2, -0.9, -1.15, 0, -1.15);
          c.bezierCurveTo(0.9, -1.15, 1.5, -0.2, 0.32, 1.02);
          c.closePath();
        };
        q.form(cloth, skin, 0.05);
        q.clip(skin, () => {
          for (const side of [-1, 1]) q.facet(distinct(cloth, [q.look.pale, color(i + 2)], 70), [side * 0.05, -1.3], [side * 0.62, -0.9], [side * 0.8, -0.1], [side * 0.24, 1.1], [side * 0.12, 1.1], [side * 0.3, -0.2]);
        });
      });
    },
  },
  // Up by cable car
  {
    draw: (shot) => {
      const { p, hue, color } = shot;
      const { pale, ink } = p.look;
      p.flat(hue(205, 0.7), -0.8, -0.8, 1.6, 1.6);
      peak(p, hue(250, 0.56), pale, 0.3, 0.3, 0.62, 0.62);
      peak(p, hue(250, 0.46), pale, -0.44, 0.4, 0.5, 0.5);
      p.form(pale, (c) => c.ellipse(0.1, 0.62, 1.2, 0.3, 0, 0, TAU), 0);
      for (const [x, y, h] of [[-0.5, 0.42, 0.3], [-0.24, 0.46, 0.26], [0.52, 0.42, 0.36], [0.3, 0.47, 0.24]]) fir(p, hue(150, 0.36), x, y, h);
      p.line(ink, 0.009, [-0.8, 0.08], [0.8, -0.44]);
      p.at(0.0, -0.18, 1, (q) => {
        q.line(ink, 0.016, [0, 0], [0, 0.1]);
        q.box(color(0), -0.15, 0.08, 0.3, 0.2, 0.05, 0.011);
        q.box(light(q.look, hue(200, 0.8), 0.4), -0.12, 0.11, 0.24, 0.08, 0.02, 0.009);
        for (const [i, x] of [-0.07, 0.0, 0.07].entries()) q.at(x, 0.165, 0.028, (h) => drawHead(h, { ...shot.person(i), beard: 0 }, 0, false, 'smile'), 0, false, 0.16);
        q.flat(color(0), -0.13, 0.185, 0.26, 0.05);
      });
    },
  },
  // The harbour at noon
  {
    draw: (shot) => {
      const { p, hue, color } = shot;
      const { pale } = p.look;
      scenery(shot, hue(198, 0.84), hue(205, 0.5), 0.06);
      p.blob(hue(110, 0.52), [[0.1, 0.08], [0.3, -0.06], [0.6, -0.12], [0.9, -0.1], [0.9, 0.1]], 0);
      p.poly(pale, [[0.44, -0.08], [0.47, -0.36], [0.57, -0.36], [0.6, -0.08]], 0.01);
      p.facet(color(0), [0.455, -0.2], [0.585, -0.2], [0.592, -0.13], [0.448, -0.13]);
      p.poly(color(0), [[0.45, -0.36], [0.52, -0.45], [0.59, -0.36]], 0.01);
      ripples(p, hue(200, 0.76), 0.12, 7);
      for (const [i, x, y, s] of [[1, -0.34, 0.2, 1], [2, 0.16, 0.3, 0.8]] as const) p.at(x, y, s, (q) => {
        q.line(hue(30, 0.4), 0.018, [0, 0], [0, -0.42]);
        q.poly(i === 1 ? pale : hue(45, 0.78), [[0.02, -0.4], [0.24, -0.04], [0.02, -0.04]], 0.011);
        q.poly(color(i + 1), [[-0.02, -0.36], [-0.18, -0.04], [-0.02, -0.04]], 0.011);
        q.blob(color(i), [[-0.26, 0], [0.3, 0], [0.22, 0.09], [-0.18, 0.09]], 0.011);
      });
    },
  },
];

// ── What else is glued in ─────────

type Keepsake = (p: Pen, a: string, b: string) => void;
const teeth = (c: Ctx, w: number, h: number, r: number) => {
  const [nx, ny] = [Math.round((w * 2) / (r * 3)), Math.round((h * 2) / (r * 3))];
  c.moveTo(-w, -h);
  for (const [count, from, to] of [[nx, [-w, -h], [w, -h]], [ny, [w, -h], [w, h]], [nx, [w, h], [-w, h]], [ny, [-w, h], [-w, -h]]] as const) {
    const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
    for (let i = 0; i < count; i++) {
      const [x, y] = between(from, to, (i + 0.5) / count);
      c.arc(x, y, r, angle + Math.PI, angle, true);
    }
    c.lineTo(...to);
  }
  c.closePath();
};
const KEEPSAKES: readonly Keepsake[] = [
  // Pressed leaf
  (p, a) => {
    p.form(a, (c) => traceSmooth(c, [[0, -1], [0.22, -0.55], [0.62, -0.62], [0.52, -0.2], [0.86, 0.1], [0.4, 0.26], [0.3, 0.62], [0, 0.5], [-0.3, 0.62], [-0.4, 0.26], [-0.86, 0.1], [-0.52, -0.2], [-0.62, -0.62], [-0.22, -0.55]]));
    const vein = deep(p.look, a, 0.3);
    p.line(vein, 0.05, [0, -0.8], [0, 1.0]);
    for (const [x, y] of [[0.6, 0.06], [0.4, -0.42]]) for (const side of [-1, 1]) p.line(vein, 0.035, [0, y + 0.35], [x * side, y]);
  },
  // Ticket with a balloon
  (p, a, b) => {
    p.form(light(p.look, a, 0.4), (c) => {
      c.moveTo(-0.95, -0.5);
      c.lineTo(0.95, -0.5);
      c.arc(0.95, 0, 0.16, -Math.PI / 2, Math.PI / 2, true);
      c.lineTo(0.95, 0.5);
      c.lineTo(-0.95, 0.5);
      c.arc(-0.95, 0, 0.16, Math.PI / 2, -Math.PI / 2, true);
      c.closePath();
    });
    for (let i = 0; i < 6; i++) p.disc(deep(p.look, a, 0.4), 0.46, -0.4 + i * 0.16, 0.028);
    p.ball(b, -0.24, -0.12, 0.26, 0.27, 0, 0.03);
    p.facet(p.look.pale, [-0.3, -0.38], [-0.18, -0.38], [-0.16, 0.13], [-0.32, 0.13]);
    p.box(near(p.look, 32, 0.45), -0.32, 0.24, 0.16, 0.12, 0.02, 0.025);
    for (const y of [-0.2, 0.0, 0.2]) p.line(deep(p.look, a, 0.4), 0.05, [0.62, y], [0.76, y]);
  },
  // Stamp with a snail
  (p, a, b) => {
    p.form(p.look.pale, (c) => teeth(c, 0.66, 0.8, 0.075));
    p.flat(light(p.look, a, 0.2), -0.5, -0.64, 1.0, 1.28);
    p.limb(b, [[-0.36, 0.34], [0.1, 0.34], [0.34, 0.1]], [0.07, 0.1, 0.09], 0.03);
    p.ball(distinct(a, [b, p.look.pale], 60), -0.04, 0.08, 0.28, 0.28, 0, 0.035);
    p.curve(deep(p.look, b, 0.45), 0.045, Array.from({ length: 9 }, (_, i): Dot => polar(0.22 - i * 0.022, i * 0.85, -0.04, 0.08)));
    for (const x of [0.28, 0.42]) p.line(b, 0.04, [0.34, 0.06], [x, -0.2]);
  },
  // Stamp with a mountain
  (p, a, b) => {
    p.form(p.look.pale, (c) => teeth(c, 0.82, 0.62, 0.075));
    p.flat(a, -0.66, -0.46, 1.32, 0.92);
    peak(p, b, p.look.pale, -0.14, 0.46, 0.46, 0.66);
    p.disc(light(p.look, near(p.look, 48, 0.8), 0.3), 0.4, -0.2, 0.15);
    p.stroke(withAlpha(p.look.ink, 0.6), 0.03, (c) => {
      for (let i = 0; i < 3; i++) {
        c.moveTo(0.2, 0.1 + i * 0.16);
        c.bezierCurveTo(0.5, -0.02 + i * 0.16, 0.7, 0.24 + i * 0.16, 1.05, 0.08 + i * 0.16);
      }
    });
  },
  // Pressed flower with tape
  (p, a, b) => {
    p.curve(near(p.look, 110, 0.45), 0.06, [[0, -0.4], [0.08, 0.2], [-0.06, 0.95]]);
    p.limb(near(p.look, 110, 0.45), [[0.04, 0.3], [0.3, 0.2], [0.46, 0.0]], [0.03, 0.09, 0.02], 0.03);
    for (let i = 0; i < 7; i++) p.ball(a, ...polar(0.3, i * 0.898, 0, -0.5), 0.2, 0.13, i * 0.898, 0.03);
    p.disc(b, 0, -0.5, 0.14);
    p.flat(withAlpha(light(p.look, near(p.look, 48, 0.8), 0.5), 0.75), -0.34, 0.5, 0.68, 0.2);
  },
  // Shell
  (p, a) => {
    const shell = light(p.look, a, 0.3);
    p.form(shell, (c) => {
      c.moveTo(-0.18, 0.7);
      c.quadraticCurveTo(-1.05, 0.2, -0.76, -0.4);
      for (let i = 0; i < 5; i++) c.quadraticCurveTo(-0.76 + i * 0.304 + 0.15, -0.8 - Math.sin((i + 0.5) * 0.628) * 0.2, -0.76 + (i + 1) * 0.304, -0.4 - Math.sin((i + 1) * 0.628) * 0.24);
      c.quadraticCurveTo(1.05, 0.2, 0.18, 0.7);
      c.closePath();
    });
    for (let i = 0; i < 4; i++) p.line(deep(p.look, shell, 0.25), 0.04, [(i - 1.5) * 0.08, 0.6], [(i - 1.5) * 0.36, -0.44]);
  },
  // A piece of the map
  (p, a, b) => {
    p.poly(p.look.pale, [[-0.9, -0.6], [-0.3, -0.66], [-0.1, -0.58], [0.5, -0.66], [0.92, -0.56], [0.86, 0.2], [0.94, 0.6], [0.2, 0.56], [-0.2, 0.64], [-0.86, 0.56], [-0.8, 0]]);
    p.clip((c) => c.rect(-0.84, -0.58, 1.68, 1.12), () => {
      p.blob(lerpColor(near(p.look, 200, 0.7), p.look.pale, 0.3), [[0.2, -0.8], [1.2, -0.8], [1.2, 0.3], [0.7, 0.1], [0.5, -0.2]], 0);
      p.blob(lerpColor(near(p.look, 110, 0.7), p.look.pale, 0.3), [[-1, 0.0], [-0.4, 0.1], [0, 0.5], [-0.2, 0.9], [-1, 0.9]], 0);
    });
    p.curve(a, 0.06, [[-0.7, 0.4], [-0.3, 0.1], [-0.4, -0.2], [0.1, -0.1], [0.3, 0.3], [0.6, 0.36]]);
    p.disc(b, -0.7, 0.4, 0.08);
    for (const t of [0.785, -0.785]) p.line(b, 0.09, polar(0.12, t, 0.6, 0.36), polar(-0.12, t, 0.6, 0.36));
  },
  // Feather
  (p, a) => {
    p.at(0, 0, 1, (q) => {
      q.blob(light(q.look, a, 0.25), [[0, -1], [0.24, -0.6], [0.26, 0.1], [0.06, 0.6], [-0.14, 0.4], [-0.24, -0.2], [-0.16, -0.7]]);
      q.curve(deep(q.look, a, 0.4), 0.045, [[0.02, -0.9], [0.05, 0], [0.0, 1.05]]);
      for (const [y, side] of [[-0.3, 1], [0.1, -1], [0.2, 1]]) q.line(deep(q.look, a, 0.4), 0.03, [0.04, y + 0.12], [0.2 * side, y - 0.06]);
    }, 0.4);
  },
];

export const holidayPhotoAlbum: PatternGenerator = {
  name: 'holiday-photo-album',
  displayName: 'Holiday Photo Album',
  description: 'Pages of an old album with the pictures that everybody remembers: a thumb, a cow that looks into the camera, a tent that flies away, a very small mountain and a gull with an ice cream, held by paper corners and tape between leaves, tickets and stamps.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const [places, order, people, glue] = [forkPlaces(rand), forkRand(rand), forkPlaces(rand), forkPlaces(rand)];
    const [slideX, slideY, firstShot, firstNice, firstThing, firstColor] = rolls(order, 6);
    const photoSize = getParam(options, paramDefs, 'photoSize');
    const mishaps = getParam(options, paramDefs, 'mishaps');
    const keepsakes = getParam(options, paramDefs, 'keepsakes');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), photoSize * 0.5, 155);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // Strong album paper with fibres
    const paper = night ? lerpColor(bg, near(look, 30, 0.3), 0.3) : lerpColor(bg, near(look, 32, 0.56), 0.5);
    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.01);
    const shade = lerpColor(paper, ink, night ? 0.55 : 0.36);
    const pool = brights.length > 1 ? brights : [...brights, lerpColor(ink, pale, 0.3), lerpColor(ink, pale, 0.7)];
    const print = lerpColor(pale, near(look, 45, 0.85), 0.1);
    const [stepX, stepY] = [1.34, 1.06];
    const spotOf = (col: number, row: number): Dot => [(col + slideX - 0.5 + (row % 2 ? 0.5 : 0)) * stepX, (row + slideY - 0.5) * stepY];
    const [cols, rows] = [Math.ceil(halfX / stepX) + 2, Math.ceil(halfY / stepY) + 2];

    const loose: (() => void)[] = [];
    const prints: (() => void)[] = [];
    for (let row = -rows; row <= rows; row++) for (let col = -cols; col <= cols; col++) {
      const spot = spotOf(col, row);
      if (Math.abs(spot[0]) > halfX + 1.2 || Math.abs(spot[1]) > halfY + 1.2) continue;
      const bits = rolls(glue(col, row), 40);
      for (let i = 0; i < 9; i++) {
        const [x, y] = [spot[0] + (bits[i] - 0.5) * stepX, spot[1] + (bits[i + 9] - 0.5) * stepY];
        pen.line(lerpColor(paper, i % 2 ? ink : pale, 0.13), 0.004, [x, y], polar(0.02 + bits[i + 18] * 0.03, bits[i + 27] * TAU, x, y));
      }
      const own = rolls(places(col, row), 16);
      const color = (index: number) => pool[wrap(index + col + row * 2 + Math.floor(firstColor * 7), pool.length)];
      const serial = col + row * 4;
      const nice = own[0] >= 0.3 + mishaps * 0.7;
      const photo = nice ? NICE[wrap(serial + Math.floor(firstNice * NICE.length), NICE.length)] : MISHAPS[wrap(serial * 5 + Math.floor(firstShot * MISHAPS.length), MISHAPS.length)];
      // A nice picture can still be glued in the wrong way round
      const wrong = nice && own[1] < mishaps * 0.7;
      const [w, h] = photo.tall ? [0.5, 0.68] : [0.68, 0.5];
      const size = photo.tall ? 0.75 : 0.8;
      const [x, y] = [spot[0] + (own[2] - 0.5) * 0.12, spot[1] + (own[3] - 0.5) * 0.1];
      const turn = (own[4] - 0.5) * 0.26;
      prints.push(() => pen.at(x, y, size, (p) => {
        const edge = 0.055;
        p.flat(shade, -w - edge + 0.022, -h - edge + 0.034, (w + edge) * 2, (h + edge) * 2, 0.012);
        p.box(print, -w - edge, -h - edge, (w + edge) * 2, (h + edge) * 2, 0.012, 0.009);
        p.clip((c) => c.rect(-w, -h, w * 2, h * 2), () => {
          const shot = (q: Pen) => photo.draw({
            p: q,
            own,
            hue: (degrees, level) => near(look, degrees, level),
            color,
            person: (index, change = {}) => ({ ...wearOf(look, people(col * 8 + index, row), near(look, 205, 0.8), pool), ...change }),
          });
          if (wrong) p.at(0, 0, 1, shot, Math.PI);
          else shot(p);
          // The old print has a soft light from one side
          p.facet(withAlpha(pale, 0.1), [-w, -h], [-w + 0.42, -h], [-w, h * 0.4]);
        });
        p.stroke(withAlpha(ink, 0.35), 0.007, (c) => c.rect(-w, -h, w * 2, h * 2));
        const strip = withAlpha(light(look, near(look, 48, 0.8), 0.45), 0.72);
        if (own[5] < 0.3) {
          for (const side of own[6] < 0.5 ? [-1, 1] : [0]) p.at(side * (w + edge - 0.03), -h - edge + (side ? 0.03 : 0), 1, (q) => {
            q.flat(strip, -0.13, -0.042, 0.26, 0.084);
            for (const end of [-1, 1]) q.line(withAlpha(ink, 0.18), 0.006, [end * 0.13, -0.042], [end * 0.13, 0.042]);
          }, side * 0.75);
        } else {
          // Paper corners. Sometimes one has given up
          const corner = distinct(paper, [night ? lerpColor(ink, pale, 0.42) : lerpColor(ink, pale, 0.16), color(1)], 60);
          for (const [i, [sx, sy]] of [[-1, -1], [1, -1], [1, 1], [-1, 1]].entries()) {
            if (own[7] < 0.22 && i === 3) continue;
            const [cx, cy] = [sx * (w + edge + 0.02), sy * (h + edge + 0.02)];
            p.poly(corner, [[cx, cy], [cx - sx * 0.17, cy], [cx, cy - sy * 0.17]], 0.008);
            p.line(light(look, corner, 0.3), 0.007, [cx - sx * 0.125, cy - sy * 0.02], [cx - sx * 0.02, cy - sy * 0.125]);
          }
        }
      }, turn));
      // Keepsakes lie where four pictures meet
      for (const [k, dx, dy] of [[0, 0.5, 0.05], [1, 0.02, 0.5]] as const) {
        if (own[8 + k] > keepsakes * (k ? 0.75 : 1)) continue;
        const [kx, ky] = [spot[0] + dx * stepX + (own[10 + k] - 0.5) * 0.12, spot[1] + dy * stepY + (own[12 + k] - 0.5) * 0.16];
        const thing = KEEPSAKES[wrap(col * 3 + row * 5 + k * 4 + Math.floor(firstThing * KEEPSAKES.length), KEEPSAKES.length)];
        const a = distinct(paper, [color(k + 2), color(k + 3), color(k + 1), pale], 70);
        const b = distinct(a, [color(k + 1), color(k + 4), ink], 80);
        const lean = (own[14 + k] - 0.5) * 1.4;
        loose.push(() => {
          new Pen(ctx, look, unit, 0, shade).at(kx + 0.007, ky + 0.012, 0.15, (p) => thing(p, a, b), lean);
          pen.at(kx, ky, 0.15, (p) => thing(p, a, b), lean, false, 0.05);
        });
      }
    }
    for (const draw of [...prints, ...loose]) draw();
    ctx.restore();
  },
};
