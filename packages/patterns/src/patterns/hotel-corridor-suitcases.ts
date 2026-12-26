import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'corridorWidth', label: 'Corridor Width', min: 0.85, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'doors', label: 'Doors (few to many)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'guests', label: 'Guests (quiet to fully booked)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

type Mood = 'smile' | 'open' | 'closed' | 'sour' | 'laugh' | 'calm' | 'talk';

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
    if (mood === 'closed' || mood === 'talk' || mood === 'laugh') pen.arc(line, 0.09, x, eyeY + (mood === 'laugh' ? 0.08 : -0.06), 0.14, (mood === 'laugh' ? 1.1 : 0.1) * Math.PI, (mood === 'laugh' ? 1.9 : 0.9) * Math.PI);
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
  if (mood === 'open' || mood === 'talk') pen.disc(line, s, y + 0.02, 0.15, 0.17);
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

// ── The plan: u runs down to the right, v down to the left, z up ─────────

const slant = (u: number, v: number, z = 0): Dot => [(u - v) * 0.87, (u + v) * 0.5 - z];
/** Thickness and height of the walls */
const [THICK, HIGH] = [0.13, 0.62];
const BLOCK = 5;
/** The four ways out of a cell: up left, up right, down right, down left */
const WAYS = [[-1, 0], [0, -1], [1, 0], [0, 1]] as const;

/** Ways inside one block of the hotel: a tree, so that all corridors belong together. Bit k is open when way k is. */
function growTree(rand: Rand): number[] {
  const cells = new Array<number>(BLOCK * BLOCK).fill(0);
  const seen = new Set([Math.floor(rand() * cells.length)]);
  const active = [...seen];
  const own = rolls(rand, BLOCK * BLOCK * 6);
  for (let step = 0; active.length > 0; step++) {
    const [which, way] = [own[(step * 2) % own.length], own[(step * 2 + 1) % own.length]];
    // Mostly on from the newest cell, which gives long corridors, sometimes from an older one
    const at = which < 0.62 ? active.length - 1 : Math.floor(((which - 0.62) / 0.38) * active.length);
    const cell = active[at];
    const [i, j] = [cell % BLOCK, Math.floor(cell / BLOCK)];
    const free = [0, 1, 2, 3].filter((k) => {
      const [i2, j2] = [i + WAYS[k][0], j + WAYS[k][1]];
      return i2 >= 0 && j2 >= 0 && i2 < BLOCK && j2 < BLOCK && !seen.has(j2 * BLOCK + i2);
    });
    if (free.length === 0) {
      active.splice(at, 1);
      continue;
    }
    const k = pick(free, way);
    const next = (j + WAYS[k][1]) * BLOCK + i + WAYS[k][0];
    cells[cell] |= 1 << k;
    cells[next] |= 1 << (k + 2) % 4;
    seen.add(next);
    active.push(next);
  }
  return cells;
}
/** The whole hotel. Each block has one way to each of its neighbours. */
function buildHotel(blockAt: (...place: number[]) => Rand) {
  interface Block { cells: number[]; east: number; south: number }
  const known = new Map<string, Block>();
  const block = (a: number, b: number): Block => {
    const key = `${a},${b}`;
    let found = known.get(key);
    if (!found) {
      const own = blockAt(a, b);
      found = { cells: growTree(own), east: Math.floor(own() * BLOCK), south: Math.floor(own() * BLOCK) };
      known.set(key, found);
    }
    return found;
  };
  return (i: number, j: number): number => {
    const [a, b, x, y] = [Math.floor(i / BLOCK), Math.floor(j / BLOCK), wrap(i, BLOCK), wrap(j, BLOCK)];
    const own = block(a, b);
    let ways = own.cells[y * BLOCK + x];
    if (x === BLOCK - 1 && own.east === y) ways |= 4;
    if (y === BLOCK - 1 && own.south === x) ways |= 8;
    if (x === 0 && block(a - 1, b).east === y) ways |= 1;
    if (y === 0 && block(a, b - 1).south === x) ways |= 2;
    return ways;
  };
}

// ── What stands in the corridors. One unit is the height of a person. ─────────

interface Wing {
  look: Look;
  carpet: string;
  trim: string;
  paper: string;
  low: string;
  door: string;
  gold: string;
  uniform: string;
  colors: readonly string[];
}

function suitcase(pen: Pen, x: number, y: number, w: number, h: number, color: string, k: number) {
  const { look } = pen;
  const strap = distinct(color, [near(look, 30, 0.35), look.pale, look.ink], 60);
  pen.arc(strap, 0.022, x, y - h, w * 0.13, Math.PI, TAU);
  pen.box(color, x - w / 2, y - h, w, h, 0.03);
  if (k % 3 === 0) for (const side of [-1, 1]) pen.flat(strap, x + side * w * 0.28 - 0.016, y - h, 0.032, h);
  else if (k % 3 === 1) {
    for (const sx of [-1, 1]) for (const sy of [0, 1]) pen.disc(strap, x + sx * (w / 2 - 0.025), y - h * sy + (sy ? 0.025 : -0.025), 0.028);
    pen.flat(strap, x - w / 2, y - h * 0.55, w, 0.014);
  } else for (const [dx, dy, r] of [[-0.2, 0.62, 0.035], [0.14, 0.36, 0.045]]) pen.disc(dx < 0 ? look.pale : strap, x + dx * w, y - h * dy, r);
}
/** A tower that leans, but not enough to fall today */
function tower(pen: Pen, colors: readonly string[], x: number, y: number, count: number, k: number): Dot {
  let [cx, cy] = [x, y];
  for (let n = 0; n < count; n++) {
    const [w, h] = [0.4 - n * 0.026 - ((k + n * 3) % 4) * 0.025, 0.13 + ((k * 5 + n * 7) % 3) * 0.03];
    suitcase(pen, cx, cy, w, h, colors[wrap(k + n * 2 + (n % 3), colors.length)], k + n);
    cx += Math.sin(n * 1.35 + k) * 0.035;
    cy -= h + 0.006;
  }
  return [cx, cy];
}
function palm(pen: Pen, pot: string) {
  const { look } = pen;
  const leaf = near(look, 140, 0.42);
  pen.poly(pot, [[-0.13, -0.24], [0.13, -0.24], [0.09, 0], [-0.09, 0]]);
  pen.line(near(look, 30, 0.35), 0.03, [0, -0.24], [0.01, -0.46]);
  for (const [k, a] of [-2.9, -2.4, -1.9, -1.2, -0.7, -0.2].entries()) {
    const tip = polar(0.34, a, 0.01, -0.44);
    const mid = polar(0.2, a, 0.01, -0.52);
    pen.blob(k % 2 ? leaf : light(look, leaf, 0.22), [[0.01, -0.46], [mid[0] - 0.03, mid[1] - 0.05], tip, [mid[0] + 0.03, mid[1] + 0.03]], 0.018);
  }
}
const cap = (color: string, trim: string) => (pen: Pen) => {
  pen.poly(color, [[-0.62, -0.72], [0.62, -0.72], [0.56, -1.36], [-0.56, -1.36]]);
  pen.line(trim, 0.13, [-0.6, -0.8], [0.6, -0.8]);
  pen.disc(trim, 0, -1.38, 0.1);
};

type Put = (along: number, across: number, draw: (pen: Pen) => void, mirror?: boolean) => void;
interface Cast {
  wing: Wing;
  /** Three guests in their own clothes */
  people: readonly Wear[];
  staff: Wear;
  put: Put;
  k: number;
}
const WALK: Pose = { hip: [0, -0.47], neck: [0.02, -0.79], hands: [[-0.15, -0.5], [0.17, -0.52]], feet: [[-0.13, -0.01], [0.13, 0]], face: 0.5, arms: [-1, -1], legs: [-1, -1] };
const SEATED: Pose = { hip: [0, -0.25], neck: [0, -0.57], hands: [[-0.1, -0.28], [0.12, -0.28]], feet: [[0.14, 0], [0.24, 0]], face: 0.4, arms: [-1, -1], legs: [-1, -1] };
const ink = (pen: Pen) => pen.look.ink;
const young = (look: Look, wear: Wear, cut: Wear['cut']): Wear => ({ ...wear, cut, child: true, beard: 0, style: wear.style === 6 ? 4 : wear.style, hair: wear.hair === look.hairs[5] ? look.hairs[0] : wear.hair });

function tray(pen: Pen, look: Look) {
  pen.box(look.pale, -0.2, -0.02, 0.4, 0.03, 0.01, 0.014);
  pen.box(light(look, near(look, 205, 0.6), 0.3), -0.17, -0.15, 0.1, 0.13, 0.02, 0.014);
  for (const dx of [0, 0.045]) pen.box(near(look, 34, 0.6), -0.02 + dx, -0.12, 0.035, 0.1, 0.01, 0.012);
  pen.ball(look.pale, 0.13, -0.05, 0.04, 0.05, 0, 0.012);
  pen.disc(near(look, 44, 0.75), 0.13, -0.08, 0.022, 0.014);
}
function ghost(pen: Pen, look: Look) {
  const sheet = lerpColor(look.pale, near(look, 210, 0.7), 0.16);
  pen.disc(withAlpha(look.pale, 0.22), 0.02, -0.5, 0.4, 0.52);
  pen.limb(sheet, [[0.1, -0.58], [0.26, -0.62], [0.42, -0.66]], [0.07, 0.055, 0.035]);
  pen.form(sheet, (c) => {
    c.moveTo(-0.24, -0.1);
    c.bezierCurveTo(-0.24, -0.6, -0.2, -0.98, 0.02, -0.98);
    c.bezierCurveTo(0.24, -0.98, 0.22, -0.6, 0.22, -0.12);
    for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.22 - (i + 0.5) * 0.115, i % 2 ? -0.16 : 0.0, 0.22 - (i + 1) * 0.115, -0.08);
    c.closePath();
  });
  for (const x of [0.0, 0.12]) pen.disc(look.ink, x, -0.74, 0.024, 0.036);
  pen.arc(look.ink, 0.018, 0.06, -0.68, 0.05, 0.15 * Math.PI, 0.85 * Math.PI);
  pen.limb(sheet, [[-0.1, -0.56], [-0.2, -0.44], [-0.27, -0.4]], [0.06, 0.05, 0.034]);
  // A lantern, because the guests see so badly
  pen.box(near(look, 46, 0.85), -0.33, -0.36, 0.11, 0.14, 0.02, 0.018);
  pen.line(look.ink, 0.018, [-0.33, -0.36], [-0.275, -0.42], [-0.22, -0.36]);
}

type Story = (cast: Cast) => void;
const STORIES: Record<string, Story> = {
  porter: ({ wing, staff, put, k }) => {
    put(-0.3, 0, (p) => drawPerson(p, staff, posed({ hands: [[0.24, -0.6], [0.26, -0.56]], neck: [0.07, -0.78], face: 0.7 }, WALK), { mood: 'calm', hat: cap(wing.uniform, wing.gold) }));
    put(0.18, 0, (p) => {
      for (const x of [-0.18, 0.18]) p.ball(ink(p), x, -0.04, 0.045);
      p.box(wing.gold, -0.25, -0.13, 0.5, 0.05, 0.015);
      p.stroke(deep(wing.look, wing.gold, 0.3), 0.03, (c) => {
        c.moveTo(-0.23, -0.12);
        c.lineTo(-0.25, -0.62);
      });
      const [x, y] = tower(p, wing.colors, 0, -0.13, 7, k);
      // A cage on top, with a passenger
      p.arc(wing.gold, 0.02, x, y - 0.13, 0.09, Math.PI, TAU);
      p.box(withAlpha(wing.look.pale, 0.5), x - 0.09, y - 0.14, 0.18, 0.14, 0.01, 0);
      p.disc(near(wing.look, 48, 0.75), x, y - 0.06, 0.045, 0.04);
      for (const dx of [-0.09, -0.045, 0, 0.045, 0.09]) p.line(wing.gold, 0.012, [x + dx, y - 0.18], [x + dx, y]);
      p.line(wing.gold, 0.03, [x - 0.1, y], [x + 0.1, y]);
    });
  },
  robe: ({ wing, people, put }) => {
    const { look } = wing;
    const cloth = distinct(wing.carpet, [look.pale, near(look, 205, 0.75)], 60);
    const wear: Wear = { ...people[0], cut: 'coat', top: cloth, trim: distinct(cloth, [near(look, 205, 0.5), look.ink], 60), cloth: 0, low: cloth, child: false };
    put(0, 0, (p) => drawPerson(p, wear, posed({ hands: [[-0.2, -0.66], [0.21, -0.72]], arms: [1, -1], legs: [0, 0], face: 0.15 }), {
      mood: 'open',
      hat: (h) => {
        h.blob(cloth, [[-1.02, -0.3], [-0.9, -1.2], [0, -1.62], [0.9, -1.2], [1.02, -0.3], [0, -0.62]]);
        h.curve(deep(look, cloth, 0.3), 0.08, [[-0.8, -0.6], [0, -1.1], [0.7, -1.2]]);
      },
      torso: (t) => t.line(deep(look, cloth, 0.4), 0.014, [-0.04, 0.0], [0.02, 0.18]),
      held: [(q) => {
        // The key has a tag that says nothing
        q.line(wing.gold, 0.02, [0, -0.02], [0, -0.1]);
        q.ball(wing.gold, 0, -0.13, 0.03, 0.03, 0, 0.014);
        q.blob(look.pale, [[-0.05, 0.03], [0.05, 0.03], [0.05, 0.16], [0, 0.2], [-0.05, 0.16]], 0.014);
      }, null],
    }));
  },
  breakfast: ({ wing, staff, put }) => {
    const { look } = wing;
    put(0, 0, (p) => {
      drawPerson(p, { ...staff, beard: 1, cut: 'trousers', trim: look.pale, cloth: 3 }, posed({ hands: [[-0.13, -0.5], [0.24, -0.76]], arms: [-1, 1], face: 0.6 }, WALK), {
        mood: 'closed',
        held: [(q) => q.box(look.pale, -0.02, 0, 0.06, 0.16, 0.01, 0.012), null],
      });
      p.at(0.26, -0.79, 1.1, (q) => tray(q, look));
      p.ball(p.look.skins[1], 0.24, -0.765, 0.03, 0.026, 0, 0.012);
    });
  },
  ghost: ({ wing, put }) => put(0, 0, (p) => ghost(p, wing.look)),
  map: ({ wing, people, put }) => {
    const { look } = wing;
    put(-0.17, 0, (p) => drawPerson(p, { ...people[0], child: false }, posed({ hands: [[0.12, -0.62], [0.22, -0.58]], face: 0.4, nod: 0.16, arms: [-1, -1], legs: [0, 0] }), { mood: 'sour' }));
    put(0.17, 0, (p) => {
      drawPerson(p, { ...people[1], child: false }, posed({ hands: [[-0.16, -0.6], [0.2, -0.78]], face: -0.4, arms: [1, 1], legs: [0, 0] }), { mood: 'open' });
      const sheet: Dot[] = [[-0.42, -0.72], [-0.3, -0.68], [-0.18, -0.72], [-0.06, -0.67], [-0.08, -0.45], [-0.2, -0.5], [-0.32, -0.46], [-0.44, -0.5]];
      p.poly(look.pale, sheet);
      p.curve(near(look, 5, 0.45), 0.016, [[-0.38, -0.54], [-0.3, -0.62], [-0.22, -0.56], [-0.13, -0.63]]);
      for (const x of [-0.31, -0.19]) p.line(deep(look, look.pale, 0.3), 0.01, [x, -0.69], [x - 0.01, -0.48]);
    });
  },
  swimmers: ({ wing, people, put }) => {
    const { look, colors } = wing;
    for (const [n, along] of [[0, -0.34], [1, 0], [2, 0.32]] as const) put(along, 0, (p) => {
      const wear: Wear = n ? young(look, people[n], 'dress') : { ...people[0], child: false, cut: 'dress' };
      p.at(0, 0, n ? 0.72 : 1, (q) => {
        drawPerson(q, wear, posed({ hands: [[-0.17, -0.5], [0.17, -0.5]], face: 0.4 }, WALK), { mood: n ? 'laugh' : 'smile', lap: (r) => {
          const ring = distinct(wear.top, [colors[wrap(n + 1, colors.length)], look.pale], 70);
          r.ball(ring, 0, -0.5, 0.21, 0.09);
          for (const a of [0.5, 1.6, 2.7]) r.facet(look.pale, polar(0.21, a - 0.16, 0, -0.5).map((v, i) => (i ? -0.5 + (v + 0.5) * 0.43 : v)) as unknown as Dot, polar(0.21, a + 0.16, 0, -0.5).map((v, i) => (i ? -0.5 + (v + 0.5) * 0.43 : v)) as unknown as Dot, [Math.cos(a) * 0.12, -0.5 + Math.sin(a) * 0.05]);
        } });
        if (!n) q.poly(near(look, 45, 0.7), [[-0.17, -0.88], [0.2, -0.88], [0.04, -1.03]]);
      });
    });
  },
  detective: ({ wing, people, put }) => {
    const { look } = wing;
    put(0, 0, (p) => {
      const coat: Wear = { ...people[0], cut: 'coat', top: near(look, 34, 0.55), low: deep(look, near(look, 34, 0.45), 0.3), cloth: 0, child: false };
      drawPerson(p, coat, { hip: [-0.1, -0.33], neck: [0.12, -0.55], hands: [[0.06, -0.16], [0.36, -0.22]], feet: [[-0.26, 0], [0.04, 0]], face: 0.7, nod: 0.24, arms: [-1, -1], legs: [-1, -1] }, {
        mood: 'calm',
        hat: (h) => {
          h.poly(coat.low, [[-1.1, -0.5], [1.4, -0.44], [1.3, -0.62], [0.74, -0.7], [0.6, -1.3], [-0.6, -1.3], [-0.8, -0.7]]);
          h.line(look.pale, 0.12, [-0.74, -0.78], [0.7, -0.78]);
        },
        held: [null, (q) => {
          q.line(look.ink, 0.03, [0, 0], [0.06, 0.05]);
          q.ball(withAlpha(near(look, 205, 0.8), 0.75), 0.13, 0.1, 0.085, 0.085, 0, 0.03);
        }],
      });
      for (const [x, y] of [[0.44, 0.0], [0.58, 0.04], [0.7, -0.02]]) p.disc(deep(look, wing.carpet, 0.5), x, y, 0.035, 0.018);
    });
  },
  duster: ({ wing, staff, put, k }) => {
    const { look, colors } = wing;
    put(-0.2, 0, (p) => drawPerson(p, { ...staff, cut: 'dress', trim: look.pale, beard: 0 }, posed({ hands: [[-0.2, -0.86], [0.2, -0.56]], face: 0.4, arms: [-1, -1] }), {
      mood: 'smile',
      torso: (t) => t.box(look.pale, -0.055, 0.12, 0.13, 0.36, [0.02, 0.02, 0.05, 0.05], 0.014),
      held: [(q) => {
        q.line(near(look, 30, 0.4), 0.02, [0, 0.03], [-0.03, -0.12]);
        for (const [dx, dy] of [[-0.09, -0.19], [0.02, -0.22], [-0.04, -0.27], [-0.03, -0.16]]) q.ball(colors[wrap(k, colors.length)], dx, dy, 0.055, 0.055, 0, 0.016);
      }, null],
    }));
    put(0.22, 0, (p) => {
      for (const x of [-0.16, 0.16]) p.ball(ink(p), x, -0.03, 0.035);
      p.box(wing.gold, -0.2, -0.46, 0.4, 0.4, 0.02);
      for (const [n, y] of [-0.09, -0.27].entries()) for (let i = 0; i < 3; i++) p.box(i % 2 ? look.pale : colors[wrap(k + n + i, colors.length)], -0.17, y - i * 0.045 - 0.04, 0.34, 0.04, 0.015, 0.01);
      for (const [x, h] of [[-0.12, 0.14], [-0.02, 0.1], [0.1, 0.16]]) p.box(colors[wrap(k + Math.round(h * 50), colors.length)], x - 0.03, -0.46 - h, 0.06, h, 0.015, 0.014);
    });
  },
  dog: ({ wing, people, put, k }) => {
    const { look, colors } = wing;
    put(-0.14, 0, (p) => drawPerson(p, { ...people[0], cut: 'coat', child: false }, posed({ hands: [[-0.15, -0.46], [0.22, -0.52]] }, WALK), {
      mood: 'smile',
      hat: (h) => {
        const felt = distinct(people[0].hair, [colors[wrap(k, colors.length)], look.pale], 60);
        h.ball(felt, 0, -0.66, 1.5, 0.3);
        h.blob(felt, [[-0.8, -0.7], [-0.6, -1.4], [0.6, -1.4], [0.8, -0.7]]);
        h.blob(look.pale, [[0.5, -0.9], [0.9, -1.6], [1.4, -1.8], [1.0, -1.1]], 0.08);
      },
    }));
    put(0.24, 0, (p) => {
      const fur = distinct(wing.carpet, [near(look, 30, 0.6), look.pale], 60);
      p.curve(wing.gold, 0.014, [[-0.26, -0.52], [-0.08, -0.3], [0.08, -0.24]]);
      for (const x of [-0.12, -0.07, 0.07, 0.12]) p.line(fur, 0.04, [x, -0.12], [x + 0.01, -0.02]);
      p.blob(fur, [[-0.17, -0.2], [0, -0.23], [0.13, -0.24], [0.15, -0.12], [-0.02, -0.1], [-0.16, -0.12]]);
      p.limb(fur, [[-0.15, -0.18], [-0.23, -0.28]], [0.022, 0.014]);
      p.ball(fur, 0.17, -0.29, 0.085, 0.075);
      p.ball(fur, 0.25, -0.265, 0.05, 0.035);
      p.blob(deep(look, fur, 0.4), [[0.1, -0.36], [0.15, -0.34], [0.12, -0.2], [0.06, -0.24]], 0.014);
      for (const [x, y, r] of [[0.19, -0.3, 0.014], [0.295, -0.275, 0.016]]) p.disc(look.ink, x, y, r);
    });
  },
  asleep: ({ wing, people, put, k }) => {
    const { colors } = wing;
    put(0, 0, (p) => {
      suitcase(p, 0.02, 0, 0.44, 0.24, distinct(people[0].low, [colors[wrap(k, colors.length)], ...colors], 70), k);
      drawPerson(p, { ...people[0], child: false }, posed({ hands: [[0.06, -0.28], [0.14, -0.28]], nod: 0.34, neck: [0.05, -0.57] }, SEATED), { mood: 'closed' });
      suitcase(p, -0.3, 0.01, 0.2, 0.17, colors[wrap(k + 2, colors.length)], k + 1);
    });
  },
  bass: ({ wing, people, put }) => {
    const { look } = wing;
    put(0, 0, (p) => {
      const shell = distinct(wing.carpet, [near(look, 24, 0.36), look.ink, look.pale], 60);
      drawPerson(p, { ...people[0], child: false }, posed({ hands: [[-0.22, -0.74], [-0.1, -0.36]], neck: [0.1, -0.76], face: 0.5, arms: [1, 1] }, WALK), {
        mood: 'open',
      });
      p.at(-0.17, -0.04, 1, (q) => {
        q.blob(shell, [[0, 0], [0.18, -0.04], [0.23, -0.24], [0.13, -0.4], [0.18, -0.56], [0.09, -0.72], [0.05, -1.04], [-0.05, -1.04], [-0.09, -0.72], [-0.18, -0.56], [-0.13, -0.4], [-0.23, -0.24], [-0.18, -0.04]]);
        for (const [x, y] of [[0.18, -0.2], [0.14, -0.55]]) q.box(wing.gold, x - 0.02, y, 0.05, 0.04, 0.01, 0.01);
        q.box(wing.gold, -0.05, -0.3, 0.1, 0.03, 0.01, 0.01);
      }, -0.24);
      p.ball(people[0].skin, -0.12, -0.36, 0.03, 0.03, 0, 0.014);
    });
  },
  rider: ({ wing, people, put, k }) => {
    const { colors } = wing;
    put(0, 0, (p) => {
      for (const x of [-0.16, 0.18]) p.ball(ink(p), x, -0.03, 0.032);
      suitcase(p, 0.01, -0.05, 0.46, 0.18, distinct(people[1].low, colors, 70), k);
      p.at(0.0, -0.18, 0.72, (q) => drawPerson(q, young(wing.look, people[1], 'trousers'), posed({ hands: [[-0.2, -0.86], [0.24, -0.84]], arms: [-1, 1], feet: [[0.2, -0.02], [0.3, 0.02]] }, SEATED), { mood: 'laugh' }));
      for (const y of [-0.16, -0.32, -0.46]) p.line(wing.look.pale, 0.016, [-0.44, y], [-0.3, y]);
    });
    put(-0.42, 0, (p) => drawPerson(p, { ...people[2], child: false }, posed({ hands: [[0.12, -0.92], [0.28, -0.66]], neck: [0.06, -0.77], arms: [1, -1] }, WALK), { mood: 'open' }));
  },
  thread: ({ wing, people, put }) => {
    const { look } = wing;
    const wool = distinct(wing.carpet, [near(look, 48, 0.75), look.pale], 80);
    put(0, 0, (p) => {
      p.curve(wool, 0.024, [[-0.8, 0.03], [-0.62, -0.03], [-0.42, 0.04], [-0.26, -0.02], [-0.02, -0.03], [0.1, -0.3], [0.17, -0.5]]);
      drawPerson(p, { ...people[0], child: false }, posed({ hands: [[-0.14, -0.6], [0.2, -0.56]], face: 0.3, nod: 0.12 }, WALK), {
        mood: 'smile',
        held: [null, (q) => {
          q.ball(wool, 0.02, -0.08, 0.1, 0.095, 0, 0.02);
          for (const a of [-0.5, 0.1, 0.7]) q.arc(deep(look, wool, 0.3), 0.012, 0.02 + a * 0.05, -0.08, 0.075, a + 2.4, a + 4.2);
        }],
      });
    });
  },
  camp: ({ wing, people, put, k }) => {
    const { look, colors } = wing;
    const cloth = distinct(wing.carpet, [colors[wrap(k, colors.length)], ...colors], 80);
    put(-0.16, 0, (p) => {
      p.poly(deep(look, cloth, 0.25), [[0, -0.62], [0.3, -0.56], [0.46, 0], [0.24, 0.02]]);
      p.poly(cloth, [[-0.34, 0.02], [0, -0.62], [0.24, 0.02]]);
      p.facet(deep(look, cloth, 0.7), [-0.12, 0.02], [0, -0.44], [0.1, 0.02]);
    });
    put(0.3, 0, (p) => {
      drawPerson(p, { ...people[0], child: false, cut: 'trousers' }, posed({ hip: [0, -0.14], neck: [-0.02, -0.45], hands: [[0.14, -0.3], [0.2, -0.34]], feet: [[0.2, 0], [0.3, 0.02]] }, SEATED), { mood: 'calm', held: [null, (q) => q.box(look.pale, -0.03, -0.08, 0.08, 0.09, 0.015, 0.014)] });
    });
  },
  bump: ({ wing, people, put, k }) => {
    const { look, colors } = wing;
    put(-0.24, 0, (p) => drawPerson(p, { ...people[0], child: false }, posed({ hands: [[0.12, -0.56], [0.24, -0.52]], neck: [0.05, -0.78] }, WALK), { mood: 'open', held: [null, (q) => suitcase(q, 0.03, 0.2, 0.26, 0.2, colors[wrap(k, colors.length)], k)] }));
    put(0.24, 0, (p) => drawPerson(p, { ...people[1], child: false }, posed({ hands: [[-0.16, -0.98], [0.2, -0.9]], face: -0.5, arms: [1, -1], legs: [1, 1], feet: [[-0.1, 0], [0.13, -0.02]] }), { mood: 'open', hat: (h) => h.at(0.1, -1.5, 1, (q) => {
      q.poly(look.ink, [[-0.9, 0], [0.9, 0], [0.9, -0.16], [0.56, -0.16], [0.6, -0.96], [-0.6, -0.96], [-0.56, -0.16], [-0.9, -0.16]]);
      q.line(colors[wrap(k + 1, colors.length)], 0.16, [-0.54, -0.3], [0.54, -0.3]);
    }, 0.2) }));
  },
};
const DECK = ['porter', 'robe', 'breakfast', 'map', 'ghost', 'dog', 'swimmers', 'asleep', 'detective', 'thread', 'duster', 'bass', 'rider', 'bump', 'camp'];

// Rooms at the end of a corridor, seen through the wall that is not there
const ROOMS: readonly Story[] = [
  // Somebody sleeps through it all
  ({ wing, people, put, k }) => {
    const { look, colors } = wing;
    put(-0.1, 0, (p) => {
      const wood = near(look, 28, 0.42);
      p.box(wood, -0.52, -0.6, 0.08, 0.6, 0.03);
      p.box(look.pale, -0.46, -0.3, 0.98, 0.2, 0.03);
      p.blob(look.pale, [[-0.44, -0.36], [-0.3, -0.4], [-0.16, -0.36], [-0.16, -0.28], [-0.44, -0.28]]);
      const wear = people[0];
      p.at(-0.3, -0.42, 0.115, (h) => {
        drawHead(h, wear, 0, false, 'talk');
        h.box(colors[wrap(k, colors.length)], -0.8, -0.24, 1.6, 0.46, 0.2, 0.1);
      }, -1.2, false, 0.14);
      p.blob(colors[wrap(k + 1, colors.length)], [[-0.16, -0.36], [0.06, -0.48], [0.3, -0.42], [0.52, -0.38], [0.54, -0.1], [0.2, -0.07], [-0.14, -0.09]]);
      p.curve(look.pale, 0.05, [[-0.13, -0.36], [-0.12, -0.22], [-0.12, -0.11]]);
      p.box(wood, 0.5, -0.46, 0.07, 0.46, 0.03);
      p.box(wood, -0.46, -0.12, 0.98, 0.06, 0.01);
    });
  },
  // The ball is only for two
  ({ wing, people, put }) => {
    put(-0.02, 0, (p) => {
      p.at(-0.13, 0, 1, (q) => drawPerson(q, { ...people[0], child: false, cut: 'trousers' }, posed({ hands: [[0.26, -0.56], [0.36, -0.82]], face: 0.7, arms: [-1, -1], legs: [1, -1] }), { mood: 'closed' }));
      p.at(0.15, 0, 1, (q) => drawPerson(q, { ...people[1], child: false, cut: 'dress', beard: 0 }, posed({ hands: [[-0.18, -0.7], [0.08, -0.84]], face: -0.7, neck: [0.02, -0.79], arms: [1, -1], legs: [1, 1] }), { mood: 'closed' }));
      p.line(wing.gold, 0.02, [0.42, -1.02], [0.42, -0.9]);
      p.ball(wing.gold, 0.395, -0.89, 0.035, 0.026, -0.3, 0.012);
    });
  },
  // Here all lost suitcases come together
  ({ wing, people, put, k }) => {
    put(-0.2, 0, (p) => {
      tower(p, wing.colors, -0.3, 0, 5, k);
      tower(p, wing.colors, 0.26, 0.02, 6, k + 2);
    });
    put(0.1, 0, (p) => {
      suitcase(p, -0.22, 0.02, 0.4, 0.17, wing.colors[wrap(k + 1, wing.colors.length)], k);
      p.at(0.12, 0.04, 1, (q) => drawPerson(q, { ...people[0], child: false }, posed({ hands: [[-0.12, -0.84], [0.14, -0.84]], arms: [-1, 1] }), { mood: 'sour' }));
    });
  },
  // Breakfast is still being thought about
  ({ wing, staff, put }) => {
    const { look } = wing;
    put(-0.24, 0, (p) => drawPerson(p, { ...staff, top: look.pale, trim: look.ink, cut: 'trousers', beard: 1, wide: 1.4 }, posed({ hands: [[-0.2, -0.54], [0.2, -0.7]], arms: [1, 1] }), { mood: 'calm', hat: (h) => {
      h.blob(look.pale, [[-0.7, -0.8], [-1.1, -1.4], [-0.6, -1.9], [0, -2.0], [0.6, -1.9], [1.1, -1.4], [0.7, -0.8]]);
      h.box(look.pale, -0.7, -0.96, 1.4, 0.36, 0.06);
    } }));
    put(0.12, 0, (p) => {
      p.box(near(look, 28, 0.42), -0.42, -0.36, 0.84, 0.36, 0.02);
      p.box(look.pale, -0.46, -0.4, 0.92, 0.06, 0.02);
      for (const [n, x] of [-0.3, 0, 0.3].entries()) p.at(x, -0.41, 0.8, (q) => (n === 1 ? tray(q, look) : [0, 1, 2, 3].forEach((i) => q.box(near(look, 36, 0.6), -0.1, -0.05 * (i + 1), 0.2, 0.045, 0.02, 0.012))));
    });
  },
  // A tiger has booked for the whole winter
  ({ wing, put, k }) => {
    const { look, colors } = wing;
    put(0, 0, (p) => {
      const fur = near(look, 28, 0.6);
      p.box(colors[wrap(k, colors.length)], -0.32, -0.72, 0.64, 0.66, [0.16, 0.16, 0.04, 0.04]);
      p.blob(fur, [[-0.16, -0.5], [0.16, -0.5], [0.22, -0.14], [0, -0.06], [-0.22, -0.14]]);
      for (const side of [-1, 1]) {
        p.limb(fur, [[side * 0.1, -0.14], [side * 0.17, -0.1], [side * 0.16, 0]], [0.08, 0.075, 0.06]);
        p.box(colors[wrap(k, colors.length)], side * 0.33 - 0.07, -0.36, 0.14, 0.36, 0.06);
        p.poly(fur, [[side * 0.06, -0.84], [side * 0.17, -0.92], [side * 0.18, -0.74]]);
      }
      p.ball(fur, 0, -0.7, 0.19, 0.17);
      for (const [x, y, w] of [[0, -0.82, 0.05], [0, -0.77, 0.035], [-0.15, -0.7, 0.04], [0.15, -0.7, 0.04]]) p.line(look.ink, 0.022, [x - w, y], [x + w, y]);
      p.disc(look.pale, 0, -0.63, 0.09, 0.065);
      for (const side of [-1, 1]) p.disc(look.ink, side * 0.07, -0.71, 0.02, 0.026);
      p.disc(near(look, 5, 0.45), 0, -0.655, 0.028, 0.02);
      p.poly(look.pale, [[-0.28, -0.5], [0, -0.45], [0.28, -0.5], [0.28, -0.2], [0, -0.14], [-0.28, -0.2]]);
      for (const y of [-0.4, -0.34, -0.28]) for (const side of [-1, 1]) p.line(deep(look, look.pale, 0.45), 0.014, [side * 0.05, y + 0.04], [side * 0.23, y]);
      for (const side of [-1, 1]) p.ball(fur, side * 0.28, -0.34, 0.05);
    });
  },
];

// scheme-mode: semantic
export const hotelCorridorSuitcases: PatternGenerator = {
  name: 'hotel-corridor-suitcases',
  displayName: 'Hotel Corridor Suitcases',
  description:
    'A grand hotel from above whose corridors turn, cross and come back: carpets with arrows that lie, a page boy behind a tower of suitcases, somebody in a bath robe who looks for a room, breakfast that has been on its way since noon, and a ghost who knows the way.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const doors = getParam(options, paramDefs, 'doors');
    const guests = getParam(options, paramDefs, 'guests');

    const look = lookOf(bg, fgColors);
    const { pale, single, night } = look;
    const dark = look.ink;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.19, 46);
    const setup = forkRand(rand);
    const [slideU, slideV, firstHue, firstStory, firstRoom] = rolls(setup, 5);
    const waysAt = buildHotel(forkPlaces(rand));
    const cellAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const pitch = 1.24 * getParam(options, paramDefs, 'corridorWidth') + THICK;
    const [offU, offV] = [(slideU - 0.5) * BLOCK, (slideV - 0.5) * BLOCK];

    // Three wings with their own carpet and wallpaper
    const tones = single ? [0.42, 0.7, 0.56].map((t) => lerpColor(dark, pale, t)) : look.brights;
    const colors = [...(single ? [0.3, 0.55, 0.78].map((t) => lerpColor(dark, pale, t)) : look.brights), pale];
    const gold = single ? lerpColor(dark, pale, 0.8) : near(look, 44, 0.72);
    const wings: Wing[] = [0, 1, 2].map((n) => {
      const at = n + Math.floor(firstHue * tones.length);
      const carpet = single ? lerpColor(dark, pale, [0.34, 0.46, 0.4][n]) : toned(look, tones[wrap(at, tones.length)], Math.max(0.36, Math.min(0.6, Math.log(lightness(tones[wrap(at, tones.length)])) / Math.log(21))));
      const paper = single ? lerpColor(dark, pale, [0.78, 0.68, 0.86][n]) : lerpColor(toned(look, distinct(carpet, [tones[wrap(at + 2, tones.length)], ...tones], 80), 0.62), pale, 0.2);
      return {
        look,
        carpet,
        trim: distinct(carpet, [gold, pale], 70),
        paper,
        low: lerpColor(paper, pale, 0.62),
        door: distinct(paper, [single ? lerpColor(dark, pale, 0.2) : toned(look, tones[wrap(at + 1, tones.length)], 0.34), near(look, 25, 0.3), dark], 70),
        gold,
        uniform: distinct(carpet, [single ? lerpColor(dark, pale, 0.12) : near(look, 350, 0.38), near(look, 215, 0.32), pale], 60),
        colors,
      };
    });
    const wingOf = (i: number, j: number) => wings[wrap(Math.floor(i / BLOCK) + Math.floor(j / BLOCK) * 2, 3)];
    const marble = night ? lerpColor(bg, pale, 0.24) : lerpColor(bg, dark, 0.05);
    const marble2 = lerpColor(marble, dark, 0.12);
    const crown = night ? lerpColor(dark, pale, 0.86) : lerpColor(dark, wings[0].door, 0.25);

    // Cells that can be seen, from the back to the front
    interface Cell { i: number; j: number; x: number; y: number; ways: number; room: boolean }
    const cells: Cell[] = [];
    const reach = Math.ceil((halfX / 0.87 + halfY * 2) / pitch / 1.4) + 6;
    for (let s = -reach * 2; s <= reach * 2; s++) for (let d = -reach * 2; d <= reach * 2; d++) {
      if ((s + d) % 2) continue;
      const [i, j] = [(s + d) / 2 + Math.round(offU), (s - d) / 2 + Math.round(offV)];
      const [x, y] = slant((i - offU + 0.5) * pitch, (j - offV + 0.5) * pitch);
      if (Math.abs(x) > halfX + pitch * 1.1 || y < -halfY - pitch * 0.8 || y > halfY + pitch * 0.8 + 1.7) continue;
      const ways = waysAt(i, j);
      cells.push({ i, j, x, y, ways, room: [1, 2, 4, 8].includes(ways) });
    }

    const mat = (color: string, u0: number, v0: number, u1: number, v1: number, rim = 0) => pen.poly(color, [slant(u0, v0), slant(u1, v0), slant(u1, v1), slant(u0, v1)], rim);
    // Floors
    for (const { i, j, room } of cells) {
      const [u, v] = [(i - offU) * pitch, (j - offV) * pitch];
      const wing = wingOf(i, j);
      const boards = single ? lerpColor(dark, pale, 0.55) : lerpColor(toned(look, near(look, 30, 0.5), 0.5), marble, 0.25);
      mat(room ? boards : marble, u - 0.01, v - 0.01, u + pitch + 0.01, v + pitch + 0.01);
      if (room) {
        for (let n = 1; n < 7; n++) pen.line(deep(look, boards, 0.25), 0.012, slant(u, v + (n / 7) * pitch), slant(u + pitch, v + (n / 7) * pitch));
        pen.at(...slant(u + pitch / 2, v + pitch / 2), 1, (p) => {
          p.ball(wing.carpet, 0, 0, pitch * 0.5, pitch * 0.29);
          p.stroke(wing.trim, 0.03, (c) => c.ellipse(0, 0, pitch * 0.42, pitch * 0.24, 0, 0, TAU));
        });
      } else {
        const step = pitch / 4;
        for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) if ((a + b) % 2) mat(marble2, u + a * step, v + b * step, u + (a + 1) * step, v + (b + 1) * step);
      }
    }
    // Carpets: the edge first, then the border, then the field
    const strip = (color: string, half: number, k: 0 | 1) => {
      for (const { i, j, ways, room } of cells) {
        const [cu, cv] = [(i - offU + 0.5) * pitch, (j - offV + 0.5) * pitch];
        const wing = wingOf(i, j);
        const paint = color || (k ? wing.carpet : wing.trim);
        if (!room) mat(paint, cu - half, cv - half, cu + half, cv + half);
        for (const [n, [du, dv]] of WAYS.entries()) {
          if (!(ways & (1 << n))) continue;
          const [from, to] = [room ? pitch / 2 - 0.1 : 0, pitch / 2 + 0.01];
          const [a, b] = [[cu + du * from, cv + dv * from], [cu + du * to, cv + dv * to]];
          const [wu, wv] = [dv ? half : 0, du ? half : 0];
          mat(paint, Math.min(a[0], b[0]) - wu, Math.min(a[1], b[1]) - wv, Math.max(a[0], b[0]) + wu, Math.max(a[1], b[1]) + wv);
        }
      }
    };
    const half = pitch * 0.3;
    strip(lerpColor(dark, wings[0].carpet, 0.3), half + 0.018, 0);
    strip('', half, 0);
    strip('', half - 0.055, 1);
    for (const { i, j, ways, room } of cells) {
      const wing = wingOf(i, j);
      const [cu, cv] = [(i - offU + 0.5) * pitch, (j - offV + 0.5) * pitch];
      const turn = cellAt(i, j, 1)();
      if (room) continue;
      // The arrows point anywhere but to the way out
      const [du, dv] = WAYS[Math.floor(turn * 4)];
      const at = (a: number, b: number): Dot => slant(cu + (du * a - dv * b) * half, cv + (dv * a + du * b) * half);
      pen.facet(wing.trim, at(-1.05, -0.2), at(0.15, -0.2), at(0.15, -0.56), at(1.05, 0), at(0.15, 0.56), at(0.15, 0.2), at(-1.05, 0.2), at(-0.8, 0));
      for (const [n, [eu, ev]] of WAYS.entries()) if (ways & (1 << n)) {
        const [mu, mv] = [cu + eu * pitch * 0.5, cv + ev * pitch * 0.5];
        for (const k of [-0.5, 0, 0.5]) pen.disc(wing.trim, ...slant(mu + ev * k * half, mv + eu * k * half), 0.045, 0.026);
      }
    }

    /** Draws on a wall as if it stood in front of us. The left end is at x = 0, the floor at y = 0. */
    const onWall = (u: number, v: number, side: 0 | 1, draw: (long: number) => void) => {
      const long = pitch - THICK;
      const [x, y] = side ? slant(u + THICK / 2, v + THICK / 2) : slant(u + THICK / 2, v + pitch - THICK / 2);
      ctx.save();
      ctx.transform(0.87, side ? 0.5 : -0.5, 0, 1, x, y);
      draw(long);
      ctx.restore();
    };
    const wall = (wing: Wing, long: number, side: 0 | 1, own: number[], k: number) => {
      const shade = (color: string) => (side ? color : deep(look, color, 0.17));
      const [paper, low, wood] = [shade(wing.paper), shade(wing.low), shade(wing.door)];
      pen.box(paper, 0, -HIGH, long, HIGH, 0, 0.014);
      const line = lerpColor(paper, pale, 0.34);
      for (let n = 0; n < long / 0.12; n++) pen.flat(line, n * 0.12 + 0.02, -HIGH, 0.045, HIGH);
      pen.flat(low, 0, -0.2, long, 0.2);
      pen.flat(deep(look, low, 0.3), 0, -0.215, long, 0.022);
      pen.flat(deep(look, low, 0.5), 0, -0.035, long, 0.035);
      const lamp = (x: number) => {
        for (const [r, a] of [[0.17, 0.25], [0.1, 0.4]]) pen.disc(withAlpha(lerpColor(gold, pale, 0.6), a), x, -0.42, r);
        pen.line(shade(gold), 0.022, [x, -0.3], [x, -0.36]);
        pen.poly(lerpColor(gold, pale, 0.6), [[x - 0.05, -0.36], [x + 0.05, -0.36], [x + 0.03, -0.46], [x - 0.03, -0.46]], 0.012);
      };
      const places = long > 1.05 ? [0.27, 0.73] : [0.3, 0.72];
      for (const [n, at] of places.entries()) {
        const [x, roll, more] = [long * at, own[n * 2], own[n * 2 + 1]];
        if (roll < doors) {
          pen.box(shade(lerpColor(wing.low, pale, 0.3)), x - 0.17, -0.53, 0.34, 0.53, [0.03, 0.03, 0, 0], 0.014);
          if (more < 0.12) {
            // Somebody looks out and closes the door again
            pen.flat(dark, x - 0.135, -0.495, 0.27, 0.495);
            const peek = wearOf(look, cellAt(k, n, 7), dark);
            pen.at(x + 0.06, -0.33, 0.082, (h) => drawHead(h, { ...peek, beard: 0 }, 0.5, false, 'open'), 0.12, false, 0.13);
            pen.box(wood, x - 0.135, -0.495, 0.15, 0.495, 0, 0.012);
            pen.ball(peek.skin, x + 0.015, -0.23, 0.026, 0.024, 0, 0.012);
          } else {
            pen.box(wood, x - 0.135, -0.495, 0.27, 0.495, [0.015, 0.015, 0, 0], 0.012);
            const inner = light(look, wood, 0.16);
            pen.flat(inner, x - 0.095, -0.45, 0.19, 0.17);
            pen.flat(inner, x - 0.095, -0.2, 0.19, 0.14);
            // A plate without a number
            pen.disc(shade(gold), x, -0.245, 0.03, 0.02);
            pen.disc(shade(gold), x + 0.1, -0.235, 0.017);
            if (more > 0.88) for (const dx of [-0.05, 0.03]) pen.blob(shade(colors[wrap(k + n, colors.length)]), [[x + dx - 0.03, 0.02], [x + dx - 0.03, -0.09], [x + dx + 0.02, -0.09], [x + dx + 0.05, 0], [x + dx + 0.05, 0.02]], 0.012);
          }
        } else if (more < 0.8) {
          pen.at(x, -0.4, 1, (p) => {
            p.box(shade(gold), -0.12, -0.09, 0.24, 0.18, 0.01, 0.012);
            p.flat(shade(colors[wrap(k + n, colors.length)]), -0.095, -0.065, 0.19, 0.13);
            p.disc(pale, -0.04, -0.02, 0.022);
            p.facet(deep(look, colors[wrap(k + n, colors.length)], 0.45), [-0.095, 0.065], [-0.02, 0.0], [0.03, 0.03], [0.06, -0.01], [0.095, 0.065]);
          }, (more - 0.4) * 0.35);
        }
      }
      lamp(long * 0.5);
    };

    for (const { i, j, ways, room } of cells.sort((a, b) => a.i + a.j - b.i - b.j || a.i - b.i)) {
      const [u, v] = [(i - offU) * pitch, (j - offV) * pitch];
      const wing = wingOf(i, j);
      const own = rolls(cellAt(i, j, 0), 18);
      const seat = cellAt(i, j, 2);
      const people = [0, 1, 2].map(() => wearOf(look, seat, wing.carpet));
      const staffWear = wearOf(look, seat, wing.carpet);
      const t = THICK / 2;
      const block = (u0: number, v0: number, u1: number, v1: number) => {
        pen.poly(deep(look, wing.paper, 0.2), [slant(u1, v0, HIGH), slant(u1, v1, HIGH), slant(u1, v1), slant(u1, v0)], 0.014);
        pen.poly(wing.paper, [slant(u0, v1, HIGH), slant(u1, v1, HIGH), slant(u1, v1), slant(u0, v1)], 0.014);
      };
      const roof = (u0: number, v0: number, u1: number, v1: number) => pen.poly(crown, [slant(u0, v0, HIGH), slant(u1, v0, HIGH), slant(u1, v1, HIGH), slant(u0, v1, HIGH)], 0.012);
      block(u - t, v - t, u + t, v + t);
      roof(u - t, v - t, u + t, v + t);
      const k = i * 3 + j * 5;
      if (!(ways & 1)) {
        block(u - t, v + t, u + t, v + pitch - t);
        onWall(u, v, 0, (long) => wall(wing, long, 0, own.slice(0, 4), k));
        roof(u - t, v - t, u + t, v + pitch);
      }
      if (!(ways & 2)) {
        block(u + t, v - t, u + pitch - t, v + t);
        onWall(u, v, 1, (long) => wall(wing, long, 1, own.slice(4, 8), k + 1));
        roof(u - t, v - t, u + pitch, v + t);
      }
      // Who is here? They stand in the direction in which the corridor goes.
      const [here, jitter, mirrored, plant, plantSide, extra] = own.slice(8);
      const alongU = (ways & 5) !== 0 && ((ways & 10) === 0 || jitter < 0.5);
      const flip = alongU ? mirrored < 0.2 : mirrored < 0.8;
      const put: Put = (along, across, draw, mirror = false) => {
        const go = along * (flip === alongU ? -1 : 1);
        const [au, av] = alongU ? [go, across] : [across, go];
        const [x, y] = slant(u + pitch / 2 + au, v + pitch / 2 + av);
        spots.push([y, () => {
          pen.disc(withAlpha(dark, 0.22), x, y + 0.01, 0.17, 0.06);
          pen.at(x, y, 0.6, draw, 0, flip !== mirror, 0.024);
        }]);
      };
      const spots: [number, () => void][] = [];
      const staff: Wear = { ...staffWear, top: wing.uniform, trim: wing.gold, low: distinct(wing.uniform, [dark, pale], 60), cloth: 4, cut: 'trousers', child: false, beard: 0 };
      const cast: Cast = { wing, people, staff, put, k: k + 90 };
      if (room) {
        if (here < guests + 0.15) ROOMS[wrap(i + j * 3 + Math.floor(firstRoom * 5), ROOMS.length)](cast);
      } else if (here < guests * 0.86) STORIES[DECK[wrap(i * 4 + j * 7 + Math.floor(firstStory * 15), DECK.length)]](cast);
      if (plant < 0.45 && !room) {
        const [pu, pv] = [[0.16, 0.16], [0.16, pitch - 0.18], [pitch - 0.18, 0.16]][Math.floor(plantSide * 3)];
        const [x, y] = slant(u + pu, v + pv);
        spots.push([y, () => pen.at(x, y, 0.62, (p) => palm(p, colors[Math.floor(extra * colors.length)]), 0, false, 0.024)]);
      }
      for (const [, draw] of spots.sort((a, b) => a[0] - b[0])) draw();
    }
    ctx.restore();
  },
};
