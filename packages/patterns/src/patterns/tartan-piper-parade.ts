import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'piperSize', label: 'Piper Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tartan', label: 'Tartan (fine to bold)', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'marching', label: 'Marching', min: 0.1, max: 1, step: 0.05, defaultValue: 0.75 },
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

// ── Tartan: a true 2/2 twill, warp over weft in diagonal ribs ─────────

type Band = readonly [string, number];
interface Sett {
  bands: readonly Band[];
  /** Length of one repeat in units */
  long: number;
}

/** A sett of its own for everybody: ten ways to space the stripes, any two colours, one or two fine lines */
function settOf(look: Look, own: readonly number[], long: number): Sett {
  const pool = look.single ? [look.brights[1], look.brights[0], look.ink, look.brights[2]] : look.brights;
  const ground = pick(pool, own[0]);
  const second = distinct(ground, [pick(pool, own[1]), pick(pool, (own[1] + 0.37) % 1), look.ink, look.pale], 70);
  const line = distinct(second, [pick([look.pale, near(look, 45, 0.78), near(look, 4, 0.54)], own[2]), look.pale, look.ink].filter((color) => distinct(ground, [color], 70) === color).concat(look.pale, look.ink), 70);
  const dark = distinct(ground, [look.ink, deep(look, second, 0.5), look.pale], 60);
  const ways: readonly (readonly Band[])[] = [
    [[ground, 8], [line, 1.3], [ground, 8], [second, 11]],
    [[ground, 11], [second, 3], [ground, 2.4], [second, 3], [ground, 11], [line, 1.5]],
    [[ground, 7], [second, 7], [line, 1.4], [second, 7], [ground, 7], [dark, 4]],
    [[second, 11], [dark, 2], [ground, 5], [line, 1.4], [ground, 5], [dark, 2]],
    [[ground, 15], [line, 1.3], [second, 2], [line, 1.3]],
    [[ground, 10], [second, 10]],
    [[dark, 8], [ground, 9], [dark, 2], [ground, 2], [dark, 2], [ground, 9]],
    [[ground, 13], [second, 4], [line, 1.4], [second, 4]],
    [[ground, 6], [line, 1.3], [ground, 2], [line, 1.3], [ground, 6], [second, 7], [dark, 2], [second, 7]],
    [[second, 6], [ground, 14], [dark, 2.4], [ground, 3], [line, 1.3], [ground, 3], [dark, 2.4]],
  ];
  const bands = pick(ways, own[3]);
  const sum = bands.reduce((total, [, wide]) => total + wide, 0);
  return { bands: bands.map(([color, wide]) => [color, (wide / sum) * long] as const), long };
}

/** Fills a rectangle with cloth. `u` and `v` move the sett under it. */
function weave({ ctx, pixel }: Pen, { bands, long }: Sett, x0: number, y0: number, x1: number, y1: number, u = 0, v = 0) {
  const runs = (from: number, to: number, shift: number) => {
    const list: [string, number, number][] = [];
    for (let lap = Math.floor((from - shift) / long); shift + lap * long < to; lap++) {
      let at = shift + lap * long;
      for (const [color, wide] of bands) {
        if (at + wide > from && at < to) list.push([color, Math.max(from, at), Math.min(to, at + wide)]);
        at += wide;
      }
    }
    return list;
  };
  for (const [color, a, b] of runs(y0, y1, v)) {
    ctx.fillStyle = color;
    ctx.fillRect(x0, a, x1 - x0, b - a + 0.6 / pixel);
  }
  const rib = Math.max(0.0135, 2.6 / pixel);
  const fine = rib * pixel < 9 && (y1 - y0) * pixel > 14;
  for (const [color, a, b] of runs(x0, x1, u)) {
    if (!fine) {
      ctx.fillStyle = withAlpha(color, 0.5);
      ctx.fillRect(a, y0, b - a, y1 - y0);
      continue;
    }
    // Ribs run on from stripe to stripe, so each of them starts where the diagonal through zero wants it
    ctx.strokeStyle = color;
    ctx.lineCap = 'butt';
    ctx.lineWidth = rib * 0.36 * 1.414;
    ctx.beginPath();
    for (let k = Math.floor((y0 - b) / rib); k * rib + a < y1; k++) {
      ctx.moveTo(a, k * rib + a);
      ctx.lineTo(b, k * rib + b);
    }
    ctx.stroke();
  }
}
const plaidIn = (pen: Pen, sett: Sett, trace: (ctx: Ctx) => void, [x0, y0, x1, y1]: readonly [number, number, number, number], u = 0, v = 0) => {
  pen.form(sett.bands[0][0], trace);
  pen.clip(trace, () => weave(pen, sett, x0, y0, x1, y1, u, v));
  // The outline once more, because the cloth covers its inner half
  pen.stroke(deep(pen.look, sett.bands[0][0], 0.7), pen.rim * 0.6, trace);
};

/** A kilt from waist to hem: a flat front, and pleats at the back that break the sett as they swing */
function drawKilt(pen: Pen, sett: Sett, waist: number, hem: number, swing: number, seed: number, wide = 1, front = 0.42) {
  const { ctx, look } = pen;
  const count = 10;
  const top = (t: number): Dot => [mix(-0.093, 0.093, t) * wide, waist + 0.012 * Math.sin(t * Math.PI)];
  const flare = (t: number): Dot => {
    const back = (1 - t) ** 1.5;
    return [mix(-0.205 - swing * 0.1, 0.185 + swing * 0.02, t) * wide, hem + 0.022 * Math.sin(t * Math.PI) - back * swing * 0.085 + (t < 1 - front ? 0.007 * Math.sin(t * 30 + seed * 9) : 0)];
  };
  const outline = (c: Ctx) => {
    c.moveTo(...top(0));
    for (let i = 1; i <= count; i++) c.lineTo(...top(i / count));
    for (let i = count; i >= 0; i--) c.lineTo(...flare(i / count));
    c.closePath();
  };
  pen.form(sett.bands[0][0], outline);
  ctx.save();
  ctx.beginPath();
  outline(ctx);
  ctx.clip();
  const tall = hem - waist;
  for (let i = 0; i < count; i++) {
    const [t0, t1] = [i / count, (i + 1) / count];
    const [a, b, c, d] = [top(t0), top(t1), flare(t0), flare(t1)];
    const pleat = t1 <= 1 - front + 0.001;
    const w = (b[0] - a[0] + (d[0] - c[0])) / 2;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(...a);
    ctx.lineTo(b[0] + 0.004, b[1]);
    ctx.lineTo(d[0] + 0.004, d[1] + 0.03);
    ctx.lineTo(c[0], c[1] + 0.03);
    ctx.clip();
    // Along the pleat, with its middle width
    ctx.transform(1, (d[1] - c[1]) / Math.max(0.001, d[0] - c[0]), (c[0] - a[0]) / tall, (c[1] - a[1]) / tall, a[0], a[1]);
    const u = pleat ? -((i * 0.391 + seed) % 1) * sett.long : -(t0 - (1 - front)) * 0.34 * wide;
    weave(pen, sett, -0.012, 0, w * 1.5 + 0.02, tall + 0.03, u, 0);
    if (pleat) {
      ctx.fillStyle = withAlpha(look.ink, 0.3);
      ctx.fillRect(w * 0.82, 0, w * 0.7, tall + 0.03);
      ctx.fillStyle = withAlpha(look.pale, 0.16);
      ctx.fillRect(0, 0, w * 0.24, tall + 0.03);
    }
    ctx.restore();
  }
  const edge = top(1 - front);
  const low = flare(1 - front);
  pen.line(withAlpha(look.ink, 0.6), 0.012, edge, low);
  ctx.restore();
  pen.stroke(deep(look, sett.bands[0][0], 0.72), pen.rim * 0.7, outline);
  pen.line(look.ink, 0.034, [-0.092 * wide, waist], [0, waist + 0.013], [0.092 * wide, waist]);
  pen.box(near(look, 45, 0.74), 0.026 * wide, waist - 0.018, 0.044, 0.036, 0.006, 0.008);
}

// ── Players walk to the right. They are one unit tall. ─────────

interface Kit {
  look: Look;
  own: readonly number[];
  rand: Rand;
  sett: Sett;
  /** Another cloth, for shawls and bags */
  other: Sett;
  tint: (hue: number, level: number) => string;
  behind: string;
  march: number;
}
interface Player {
  wide: number;
  draw: (pen: Pen, kit: Kit) => void;
}
const soft = (pen: Pen, x: number, w: number) => pen.disc(withAlpha(pen.look.ink, 0.28), x, 0.012, w, w * 0.16);

const STEPS: readonly (readonly [Dot, Dot, number])[] = [
  [[-0.17, -0.03], [0.15, 0], 1],
  [[-0.05, 0], [0.13, -0.15], 0.7],
  [[-0.2, -0.09], [0.07, 0], 0.85],
];
const stepOf = ({ own, march }: Kit): readonly [Dot, Dot, number] => {
  const [a, b, swing] = pick(STEPS, own[4]);
  const by = mix(0.35, 1.15, march);
  return [[a[0] * by, a[1] * by], [b[0] * by, b[1] * by], swing * march];
};

const tam = (color: string, ball: string, feather?: string) => (head: Pen) => {
  if (feather) for (const k of [0, 1]) head.blob(k ? light(head.look, feather, 0.3) : feather, [[-0.5, -0.9], [-0.9 - k * 0.2, -1.6], [-1.5 - k * 0.3, -2.0 + k * 0.4], [-1.1 - k * 0.2, -1.4], [-0.3, -0.8]]);
  head.blob(color, [[-1.35, -0.78], [-0.7, -1.28], [0.2, -1.34], [1.0, -1.05], [1.15, -0.7], [0, -0.56]]);
  head.ball(ball, -0.1, -1.34, 0.24, 0.24);
  // A diced band
  head.box(head.look.pale, -0.94, -0.76, 1.88, 0.3, 0.08);
  for (let i = 0; i < 6; i++) for (const k of [0, 1]) if ((i + k) % 2) head.flat(head.look.ink, -0.9 + i * 0.3, -0.75 + k * 0.14, 0.3, 0.14);
};
const bearskin = (head: Pen) => {
  const fur = distinct(head.look.pale, [lerpColor(head.look.ink, head.look.pale, 0.08)], 40);
  const points: Dot[] = [];
  for (let i = 0; i <= 14; i++) {
    const a = Math.PI * (1.04 + (i / 14) * 0.92);
    points.push([Math.cos(a) * 1.15 * (i % 2 ? 1.07 : 0.97), -0.95 + Math.sin(a) * 1.7 * (i % 2 ? 1.05 : 0.97)]);
  }
  head.poly(fur, [...points, [0.95, -0.3], [-0.95, -0.3]]);
  for (const x of [-0.5, 0, 0.5]) head.curve(lerpColor(fur, head.look.pale, 0.25), 0.06, [[x, -1.9], [x * 1.2, -1.5], [x * 1.1, -1.0]]);
  head.limb(near(head.look, 4, 0.54), [[-0.9, -1.0], [-1.25, -1.6], [-1.1, -2.3]], [0.16, 0.2, 0.08]);
};

/** Bare knees, socks, shoes, jacket and a kilt; the rest comes from the caller. */
function drawMarcher(pen: Pen, kit: Kit, wear: Wear, pose: Partial<Pose>, extra: Extras & { swing?: number; over?: (pen: Pen) => void; kiltWide?: number } = {}) {
  const { look, sett, own, tint } = kit;
  const [back, fore, swing] = stepOf(kit);
  const all = posed({ feet: [back, fore], legs: [-1, -1], face: 0.7, arms: [-1, -1], ...pose });
  const wool = distinct(wear.skin, [pick([look.pale, tint(212, 0.4), tint(4, 0.5), tint(140, 0.4)], own[5]), look.pale, look.ink], 70);
  const garter = distinct(wool, [tint(4, 0.52), tint(45, 0.74), look.pale], 80);
  drawPerson(pen, { ...wear, cut: 'skirt', low: sett.bands[0][0] }, all, {
    ...extra,
    lap: (p) => {
      for (const i of [0, 1] as const) {
        const hip: Dot = [all.hip[0] + (i ? 0.036 : -0.036), all.hip[1]];
        const foot: Dot = [all.feet[i][0], all.feet[i][1] - 0.05];
        const knee = elbow(hip, foot, 0.225, 0.225, -1);
        // Every third sock has slipped down
        const slipped = (own[6] * 3 + i) % 3 < 1;
        const up = between(knee, foot, slipped ? 0.58 : 0.2);
        p.limb(wool, [up, between(up, foot, 0.5), foot], slipped ? [0.044, 0.046, 0.034] : [0.036, 0.041, 0.029]);
        if (slipped) for (const t of [0.15, 0.45, 0.75]) {
          const [x, y] = between(up, foot, t);
          p.arc(deep(look, wool, 0.35), 0.01, x, y - 0.02, 0.034, 0.5, Math.PI - 0.5);
        } else {
          p.limb(light(look, wool, 0.3), [[up[0] - 0.036, up[1]], [up[0] + 0.036, up[1] + 0.006]], [0.016, 0.016]);
          p.facet(garter, [up[0] + 0.02, up[1] + 0.01], [up[0] + 0.062, up[1] + 0.07], [up[0] + 0.03, up[1] + 0.066]);
        }
      }
      drawKilt(p, sett, all.hip[1] - 0.085, all.hip[1] + 0.235, extra.swing ?? swing, own[7], (extra.kiltWide ?? 1) * wear.wide);
      // Sporran
      const [sx, sy] = [all.hip[0] + 0.066 * wear.wide, all.hip[1] + 0.045];
      const fur = distinct(sett.bands[0][0], [look.pale, tint(25, 0.34), look.ink], 80);
      p.line(look.ink, 0.01, [all.hip[0] - 0.09, all.hip[1] - 0.06], [sx, sy], [all.hip[0] + 0.095, all.hip[1] - 0.06]);
      p.blob(fur, [[sx - 0.04, sy - 0.01], [sx, sy - 0.03], [sx + 0.04, sy - 0.01], [sx + 0.044, sy + 0.06], [sx, sy + 0.09], [sx - 0.044, sy + 0.06]]);
      p.box(tint(45, 0.74), sx - 0.036, sy - 0.028, 0.072, 0.028, 0.012, 0.008);
      for (const k of [-1, 0, 1]) p.line(look.ink, 0.01, [sx + k * 0.022, sy + 0.012], [sx + k * 0.024, sy + 0.055]);
      extra.over?.(p);
    },
  });
}
const marcherWear = ({ look, rand, behind, sett }: Kit, change: Partial<Wear> = {}): Wear => {
  const wear = wearOf(look, rand, behind);
  const top = distinct(sett.bands[0][0], [wear.top, look.ink, look.pale, ...look.brights].filter((color) => distinct(behind, [color], 60) === color && distinct(wear.skin, [color], 70) === color).concat(look.ink, look.pale), 80);
  return { ...wear, child: false, top, cloth: 0, trim: distinct(top, [look.pale, near(look, 45, 0.74), look.ink], 80), wide: Math.min(1.2, wear.wide), shoe: look.ink, ...change };
};
const lace = (kit: Kit) => (body: Pen) => {
  const { look } = kit;
  for (const y of [0.1, 0.16, 0.22]) body.ball(near(look, 45, 0.76), 0.035, y, 0.011, 0.011, 0, 0.006);
  body.blob(look.pale, [[-0.005, 0.0], [0.06, 0.0], [0.07, 0.05], [0.04, 0.1], [0.01, 0.05]], 0.01);
};

/** The bag puffs itself up into an animal: 0 pig, 1 sheep, 2 fish, 3 cat, 4 bird, 5 elephant. */
function drawBag(pen: Pen, { look, tint, other, own }: Kit, kind: number) {
  const cloth = other;
  const line = look.ink;
  const body: Dot[] = [[-0.2, -0.02], [-0.12, -0.13], [0.04, -0.14], [0.15, -0.06], [0.14, 0.06], [0.0, 0.12], [-0.14, 0.09]];
  const trace = (c: Ctx) => traceSmooth(c, body);
  const eye = (x: number, y: number) => {
    pen.disc(look.pale, x, y, 0.019);
    pen.disc(line, x + 0.004, y, 0.011);
  };
  const coat = pick([tint(350, 0.66), look.pale, tint(200, 0.56), tint(30, 0.58), look.ink, tint(212, 0.6)], (kind + 0.5) / 6);
  const skin = distinct(cloth.bands[0][0], [coat, look.pale, look.ink], 60);
  const mark = distinct(skin, [line, look.pale], 90);
  if (kind !== 2 && kind !== 4) for (const [x, y] of [[-0.12, 0.1], [0.05, 0.12]]) pen.limb(skin, [[x, y], [x - 0.015, y + 0.055]], [0.022, 0.019]);
  if (kind === 0) pen.curve(skin, 0.022, [[-0.18, -0.03], [-0.25, -0.07], [-0.23, -0.12], [-0.2, -0.08], [-0.27, -0.03]]);
  if (kind === 3) pen.limb(skin, [[-0.17, 0], [-0.28, -0.04], [-0.27, -0.16]], [0.02, 0.019, 0.013]);
  if (kind === 2) pen.poly(skin, [[-0.16, 0], [-0.29, -0.09], [-0.26, 0], [-0.29, 0.08]]);
  if (kind === 4) pen.poly(skin, [[-0.15, -0.02], [-0.3, -0.08], [-0.28, 0.02]]);
  if (kind === 2) for (let i = 0; i < 13; i++) {
    const a = 0.7 + i * 0.36;
    pen.facet(skin, polar(0.135, a - 0.12, -0.02, -0.01), polar(0.2, a, -0.02, -0.01), polar(0.135, a + 0.12, -0.02, -0.01));
  }
  if (kind === 1) {
    for (let i = 0; i < 13; i++) pen.ball(skin, ...polar(0.15, (i / 13) * TAU, -0.02, -0.01), 0.042, 0.036);
    pen.disc(skin, -0.02, -0.01, 0.16, 0.13);
    plaidIn(pen, cloth, (c) => { c.moveTo(-0.11, -0.13); c.lineTo(0.06, -0.14); c.lineTo(0.08, 0.05); c.quadraticCurveTo(-0.02, 0.09, -0.12, 0.05); c.closePath(); }, [-0.13, -0.16, 0.1, 0.1], own[8] * 0.1);
  } else plaidIn(pen, cloth, trace, [-0.22, -0.16, 0.17, 0.14], own[8] * 0.1, own[9] * 0.1);
  if (kind === 0) {
    pen.blob(skin, [[0.12, -0.12], [0.24, -0.12], [0.27, -0.03], [0.2, 0.04], [0.11, 0.0]]);
    pen.blob(skin, [[0.13, -0.11], [0.11, -0.19], [0.19, -0.14]]);
    pen.ball(deep(look, skin, 0.16), 0.275, -0.045, 0.022, 0.034);
    for (const y of [-0.055, -0.035]) pen.disc(line, 0.279, y, 0.006);
    pen.disc(mark, 0.2, -0.075, 0.011);
  }
  if (kind === 1) {
    pen.blob(line, [[0.12, -0.13], [0.21, -0.12], [0.25, -0.02], [0.2, 0.03], [0.12, -0.02]]);
    pen.blob(line, [[0.12, -0.11], [0.05, -0.12], [0.09, -0.07]]);
    eye(0.18, -0.08);
  }
  if (kind === 2) {
    pen.ball(distinct(skin, [look.pale], 60), 0.09, -0.06, 0.034, 0.034);
    pen.disc(line, 0.1, -0.06, 0.017);
    pen.ball(skin, 0.155, 0.01, 0.02, 0.03);
    pen.poly(skin, [[-0.06, -0.12], [0.0, -0.21], [0.06, -0.13]]);
  }
  if (kind === 3) {
    pen.blob(skin, [[0.09, -0.17], [0.13, -0.13], [0.2, -0.13], [0.25, -0.18], [0.27, -0.05], [0.19, 0.02], [0.1, -0.03]]);
    for (const x of [0.15, 0.22]) pen.arc(mark, 0.011, x, -0.07, 0.014, 0.2, Math.PI - 0.2);
    for (const k of [-1, 1]) pen.line(mark, 0.007, [0.19, -0.035], [0.3, -0.035 + k * 0.022]);
  }
  if (kind === 4) {
    pen.ball(skin, 0.17, -0.1, 0.072, 0.066);
    pen.poly(tint(45, 0.74), [[0.22, -0.12], [0.33, -0.09], [0.225, -0.06]]);
    pen.ball(look.pale, 0.185, -0.115, 0.024, 0.024, 0, 0.008);
    pen.disc(line, 0.19, -0.115, 0.012);
    pen.blob(skin, [[-0.1, -0.03], [0.04, -0.06], [0.02, 0.04], [-0.08, 0.05]]);
  }
  if (kind === 5) {
    pen.blob(skin, [[0.1, -0.13], [0.21, -0.14], [0.25, -0.05], [0.18, 0.03], [0.1, 0.0]]);
    pen.limb(skin, [[0.23, -0.06], [0.29, 0.0], [0.27, 0.07], [0.33, 0.09]], [0.03, 0.024, 0.018, 0.014]);
    pen.blob(deep(look, skin, 0.14), [[0.08, -0.12], [0.16, -0.11], [0.15, 0.02], [0.06, 0.03], [0.04, -0.06]]);
    pen.disc(line, 0.215, -0.08, 0.012);
  }
}
/** Three long pipes over the shoulder, with rings, tassels and ribbons in the wind */
function drawDrones(pen: Pen, { look, tint, own, behind, march }: Kit, x: number, y: number) {
  const wood = distinct(behind, [lerpColor(look.ink, tint(25, 0.3), 0.4), look.pale], 60);
  const ring = tint(45, 0.76);
  for (const [k, [dx, dy]] of ([[-0.35, -0.42], [-0.25, -0.52], [-0.12, -0.57]] as const).entries()) {
    const end: Dot = [x + dx, y + dy];
    const at = (t: number) => between([x, y], end, t);
    pen.limb(wood, [[x, y], at(0.55)], [0.013, 0.016]);
    pen.limb(wood, [at(0.5), end], [0.021, 0.018]);
    const turn = Math.atan2(dy, dx);
    for (const [t, w] of [[0.28, 0.03], [0.52, 0.034], [0.76, 0.03]] as const) pen.at(...at(t), 1, (p) => p.box(ring, -0.013, -w, 0.026, w * 2, 0.008, 0.01), turn);
    pen.at(...end, 1, (p) => p.box(look.pale, -0.02, -0.036, 0.04, 0.072, 0.012, 0.012), turn);
    // Ribbons
    const color = distinct(behind, [pick(look.brights, (own[2] + k * 0.31) % 1), look.pale, look.ink], 70);
    const wave = 0.05 + march * 0.05;
    const from = at(0.76);
    const points: Dot[] = [from, [from[0] - 0.1, from[1] + wave * 0.6], [from[0] - 0.21, from[1] - wave * 0.4 + 0.03], [from[0] - 0.32 - march * 0.06, from[1] + wave + 0.05]];
    pen.limb(color, points, [0.014, 0.024, 0.02, 0.026], 0.012);
  }
}
const pipeHands: readonly [Dot, Dot] = [[0.19, -0.5], [0.215, -0.59]];
function drawPiper(pen: Pen, kit: Kit, bag: number, wear: Wear, hat: (pen: Pen) => void, mood: Mood = 'calm') {
  const { look, tint } = kit;
  soft(pen, 0, 0.2);
  drawDrones(pen, kit, 0.02, -0.7);
  drawMarcher(pen, kit, wear, { hands: pipeHands, neck: [-0.02, -0.79] }, {
    mood, hat, torso: lace(kit),
    over: (p) => {
      p.limb(look.ink, [[0.1, -0.7], [0.075, -0.79], [0.055, -0.845]], [0.012, 0.011, 0.01]);
      p.limb(lerpColor(look.ink, tint(25, 0.3), 0.4), [[0.17, -0.62], [0.225, -0.44]], [0.014, 0.017]);
      p.ball(look.pale, 0.228, -0.435, 0.026, 0.014, -0.3);
      p.at(0.0, -0.62, 1.08, (q) => drawBag(q, kit, bag), 0.16, true);
    },
  });
}

const PLAYERS: readonly Player[] = [
  { wide: 0.8, draw: (pen, kit) => drawPiper(pen, kit, 0, marcherWear(kit, { beard: 2, style: 0 }), tam(kit.tint(212, 0.38), kit.tint(4, 0.52), kit.look.pale), 'closed') },
  { wide: 0.8, draw: (pen, kit) => drawPiper(pen, kit, 1, marcherWear(kit, { style: 2, beard: 0 }), tam(kit.tint(140, 0.4), kit.look.pale), 'smile') },
  { wide: 0.94, draw: (pen, kit) => { // The big drum
    const { look, tint, own, march } = kit;
    soft(pen, 0.04, 0.26);
    const hands: readonly [Dot, Dot] = [[0.0, -0.94], [0.36, mix(-0.7, -0.9, march)]];
    drawMarcher(pen, kit, marcherWear(kit, { wide: 1.2, beard: 1 }), { hip: [-0.06, -0.47], neck: [-0.12, -0.78], hands, arms: [1, 1] }, { mood: 'laugh', hat: tam(tint(4, 0.5), look.pale, tint(45, 0.74)), over: (p) => {
      const wood = distinct(kit.behind, [pick([tint(4, 0.52), tint(212, 0.42), tint(140, 0.42)], own[8]), look.pale], 80);
      const [x, y, r] = [0.14, -0.56, 0.235];
      p.form(wood, (c) => { c.ellipse(x - 0.12, y, r * 0.95, r, 0, Math.PI / 2, Math.PI * 1.5); c.lineTo(x, y - r); c.lineTo(x, y + r); c.closePath(); });
      for (const dy of [-0.16, -0.05, 0.06, 0.17]) p.line(look.pale, 0.014, [x - 0.12 - Math.sqrt(Math.max(0, r * r - dy * dy)) * 0.8, dy + y], [x - 0.08, dy + y + (dy > 0 ? 0.03 : -0.03)]);
      p.ball(tint(45, 0.74), x, y, r, r);
      p.ball(look.pale, x, y, r * 0.88, r * 0.88);
      plaidIn(p, kit.other, (c) => c.arc(x, y, r * 0.56, 0, TAU), [x - r, y - r, x + r, y + r]);
    } });
    for (const [i, [x, y]] of hands.entries()) {
      const tip: Dot = [x + (i ? 0.02 : 0.12), y - 0.14];
      pen.limb(tint(30, 0.6), [[x, y], tip], [0.011, 0.011]);
      pen.ball(look.pale, ...tip, 0.046, 0.042);
    }
  } },
  { wide: 0.8, draw: (pen, kit) => drawPiper(pen, kit, 2, marcherWear(kit, { style: 1, beard: 0, specs: true, hair: kit.look.hairs[5] }), tam(kit.tint(285, 0.44), kit.tint(45, 0.76)), 'closed') },
  { wide: 1.0, draw: (pen, kit) => { // The goat plays too
    const { look, tint, sett, march, own, behind } = kit;
    const fur = distinct(behind, [look.pale, tint(35, 0.7), look.ink], 70);
    const horn = tint(35, 0.6);
    soft(pen, 0, 0.2);
    const [back, fore, swing] = stepOf(kit);
    for (const [i, foot] of [back, fore].entries()) {
      const hip: Dot = [i ? 0.03 : -0.05, -0.42];
      const knee = elbow(hip, [foot[0], foot[1] - 0.04], 0.21, 0.21, i ? -1 : 1);
      pen.limb(fur, [hip, knee, [foot[0], foot[1] - 0.05]], [0.06, 0.036, 0.026]);
      pen.poly(look.ink, [[foot[0] - 0.034, foot[1]], [foot[0] + 0.042, foot[1]], [foot[0] + 0.026, foot[1] - 0.055], [foot[0] - 0.026, foot[1] - 0.055]]);
    }
    pen.limb(fur, [[-0.12, -0.46], [-0.24, -0.52], [-0.25, -0.6]], [0.03, 0.03, 0.012]);
    pen.limb(fur, [[0.06, -0.68], [0.2, -0.6], [0.3, -0.7]], [0.05, 0.036, 0.03]);
    pen.blob(fur, [[-0.1, -0.72], [0.06, -0.78], [0.13, -0.64], [0.1, -0.44], [-0.12, -0.42], [-0.14, -0.6]]);
    drawKilt(pen, sett, -0.52, -0.24, swing, own[7], 1.12);
    // Head with horns, ears and a beard
    for (const k of [0, 1]) pen.limb(k ? horn : deep(look, horn, 0.2), [[0.04 + k * 0.05, -0.98], [-0.02 + k * 0.05, -1.12], [-0.13 + k * 0.05, -1.14], [-0.17 + k * 0.05, -1.05]], [0.026, 0.024, 0.018, 0.008]);
    pen.limb(fur, [[0.02, -0.7], [0.06, -0.88]], [0.066, 0.056]);
    pen.blob(fur, [[-0.02, -0.98], [0.08, -1.02], [0.17, -0.94], [0.26, -0.84], [0.23, -0.77], [0.1, -0.79], [0.0, -0.86]]);
    pen.blob(fur, [[0.0, -0.94], [-0.14, -0.96], [-0.16, -0.89], [-0.03, -0.87]]);
    pen.blob(look.pale === fur ? lerpColor(fur, look.ink, 0.16) : look.pale, [[0.14, -0.78], [0.21, -0.77], [0.2, -0.66], [0.16, -0.62], [0.13, -0.7]]);
    pen.disc(distinct(fur, [look.ink, look.pale], 90), 0.115, -0.93, 0.015, 0.02);
    pen.disc(look.ink, 0.24, -0.83, 0.012);
    // A shawm, played with force
    pen.limb(lerpColor(look.ink, tint(25, 0.3), 0.5), [[0.25, -0.8], [0.42, -0.62]], [0.013, 0.019]);
    pen.poly(tint(45, 0.74), [[0.39, -0.63], [0.44, -0.67], [0.53, -0.56], [0.45, -0.49]]);
    pen.limb(fur, [[-0.03, -0.66], [0.16, -0.54], [0.34, -0.66]], [0.046, 0.034, 0.026]);
    pen.poly(look.ink, [[0.31, -0.68], [0.35, -0.72], [0.38, -0.68], [0.34, -0.64]]);
    for (const [k, [x, y]] of ([[0.6, -0.72], [0.68, -0.9]] as const).entries()) drawNote(pen, distinct(behind, [look.pale, look.ink], 90), x, y, 0.9 + k * 0.2 + march * 0.1);
  } },
  { wide: 0.72, draw: (pen, kit) => { // A child with a triangle
    const { look, tint } = kit;
    soft(pen, 0, 0.15);
    const wear = marcherWear(kit, { child: true, style: 3, beard: 0 });
    pen.at(0, 0, 0.76, (p) => {
      drawMarcher(p, kit, wear, { hands: [[-0.02, -1.02], [0.3, -0.76]], arms: [1, -1], neck: [0, -0.78] }, { mood: 'laugh', hat: tam(tint(45, 0.72), tint(4, 0.52)), torso: lace(kit), kiltWide: 1.1 });
      p.line(look.ink, 0.01, [-0.02, -1.03], [0.1, -1.0]);
      p.stroke(deep(look, tint(200, 0.6), 0.4), 0.046, (c) => { c.moveTo(0.2, -0.8); c.lineTo(0.03, -0.82); c.lineTo(0.12, -0.98); c.lineTo(0.215, -0.86); });
      p.stroke(light(look, tint(200, 0.7), 0.3), 0.024, (c) => { c.moveTo(0.2, -0.8); c.lineTo(0.03, -0.82); c.lineTo(0.12, -0.98); c.lineTo(0.215, -0.86); });
      p.limb(tint(30, 0.6), [[0.3, -0.76], [0.2, -0.86]], [0.01, 0.01]);
    });
  } },
  { wide: 0.8, draw: (pen, kit) => drawPiper(pen, kit, 3, marcherWear(kit, { style: 4, beard: 0 }), tam(kit.look.ink, kit.tint(4, 0.52), kit.tint(140, 0.46)), 'smile') },
  { wide: 0.84, draw: (pen, kit) => { // In front of everybody, with a staff
    const { look, tint, march } = kit;
    soft(pen, 0, 0.2);
    pen.at(0.27, -0.82, 1, (p) => {
      p.limb(lerpColor(look.ink, tint(25, 0.3), 0.5), [[0, -0.42], [0, 0.62]], [0.013, 0.011]);
      p.ball(tint(45, 0.76), 0, -0.47, 0.055, 0.055);
      p.ball(tint(45, 0.76), 0, -0.4, 0.036, 0.016);
      for (const side of [-1, 1]) p.curve(tint(45, 0.72), 0.012, [[0, -0.38], [side * 0.03, -0.2], [0, 0], [-side * 0.03, 0.2]]);
    }, mix(0.02, 0.24, march));
    drawMarcher(pen, kit, marcherWear(kit, { wide: 1.2, beard: 2 }), { hands: [[-0.26, -0.56], [0.27, -0.82]], arms: [1, 1], neck: [-0.03, -0.8] }, { mood: 'calm', hat: bearskin, torso: lace(kit), over: (p) => {
      // The plaid over the shoulder
      plaidIn(p, kit.other, (c) => { c.moveTo(-0.1, -0.79); c.quadraticCurveTo(0.0, -0.79, 0.09, -0.55); c.lineTo(0.04, -0.5); c.quadraticCurveTo(-0.03, -0.66, -0.12, -0.7); c.closePath(); }, [-0.14, -0.82, 0.12, -0.48]);
      plaidIn(p, kit.other, (c) => { c.moveTo(-0.12, -0.78); c.quadraticCurveTo(-0.22, -0.6, -0.24 - march * 0.1, -0.36); c.lineTo(-0.1 - march * 0.08, -0.34); c.quadraticCurveTo(-0.06, -0.6, -0.04, -0.76); c.closePath(); }, [-0.36, -0.8, 0, -0.32]);
      p.ball(tint(45, 0.76), -0.06, -0.76, 0.024, 0.024);
    } });
  } },
  { wide: 1.2, draw: (pen, kit) => { // A shaggy cow with a bell
    const { look, tint, march, own, other, behind } = kit;
    const fur = distinct(behind, [tint(25, 0.56), look.pale, look.ink], 60);
    const dark = deep(look, fur, 0.24);
    soft(pen, 0, 0.46);
    for (const [i, x] of [-0.36, -0.2, 0.12, 0.26].entries()) {
      const lift = (i % 2 ? 0.05 : 0) * march;
      pen.limb(i % 2 ? fur : dark, [[x, -0.3], [x + (i % 2 ? 0.05 : -0.03) * march, -0.05 - lift]], [0.056, 0.042]);
      pen.flat(look.ink, x + (i % 2 ? 0.05 : -0.03) * march - 0.045, -0.045 - lift, 0.09, 0.045, [0.01, 0.01, 0.004, 0.004]);
    }
    pen.limb(fur, [[-0.42, -0.54], [-0.52, -0.44], [-0.5, -0.26]], [0.02, 0.018, 0.034]);
    const fringe = (points: Dot[], x0: number, x1: number, y: number, tall: number, steps: number) => {
      for (let i = 0; i <= steps; i++) points.push([mix(x0, x1, i / steps), y + (i % 2 ? tall : 0)]);
      return points;
    };
    pen.poly(fur, fringe([[-0.44, -0.46], [-0.4, -0.62], [-0.2, -0.66], [0.12, -0.68], [0.34, -0.6], [0.36, -0.36]], 0.34, -0.42, -0.26, 0.07, 14));
    plaidIn(pen, other, (c) => { c.moveTo(-0.33, -0.66); c.quadraticCurveTo(-0.1, -0.71, 0.1, -0.69); c.lineTo(0.12, -0.32); c.lineTo(-0.35, -0.32); c.closePath(); }, [-0.36, -0.72, 0.14, -0.3], own[8] * 0.1);
    for (let i = 0; i < 9; i++) pen.line(other.bands[0][0], 0.018, [-0.34 + i * 0.057, -0.31], [-0.34 + i * 0.057, -0.275]);
    const horn = lerpColor(look.pale, tint(35, 0.7), 0.3);
    for (const side of [-1, 1]) pen.limb(horn, [[0.4 + side * 0.09, -0.78], [0.4 + side * 0.24, -0.8], [0.4 + side * 0.3, -0.94]], [0.026, 0.023, 0.008]);
    pen.blob(fur, [[0.27, -0.76], [0.4, -0.83], [0.53, -0.76], [0.52, -0.56], [0.47, -0.44], [0.34, -0.44], [0.28, -0.56]]);
    pen.ball(lerpColor(fur, look.pale, 0.5), 0.41, -0.46, 0.082, 0.06);
    for (const side of [-1, 1]) pen.disc(look.ink, 0.41 + side * 0.03, -0.47, 0.011);
    pen.poly(light(look, fur, 0.2), fringe([[0.28, -0.76], [0.4, -0.84], [0.52, -0.76]], 0.52, 0.28, -0.6, 0.07, 8), 0.012);
    pen.arc(tint(4, 0.52), 0.03, 0.38, -0.5, 0.13, 0.5, 2.6);
    pen.poly(tint(45, 0.74), [[0.35, -0.38], [0.41, -0.38], [0.44, -0.27], [0.32, -0.27]]);
    pen.ball(look.ink, 0.38, -0.26, 0.018);
    const bird = distinct(behind, [tint(4, 0.52), look.pale], 80);
    pen.blob(bird, [[-0.2, -0.76], [-0.1, -0.74], [-0.02, -0.82], [0.05, -0.77], [0.0, -0.69], [-0.1, -0.67]]);
    pen.facet(tint(45, 0.74), [0.04, -0.8], [0.1, -0.77], [0.04, -0.75]);
    pen.disc(look.ink, 0.01, -0.79, 0.008);
  } },
  { wide: 0.8, draw: (pen, kit) => drawPiper(pen, kit, 4, marcherWear(kit, { style: 5, beard: 0 }), tam(kit.tint(4, 0.5), kit.tint(45, 0.76), kit.look.ink), 'closed') },
  { wide: 0.86, draw: (pen, kit) => { // A small drum
    const { look, tint, own } = kit;
    soft(pen, 0, 0.2);
    drawMarcher(pen, kit, marcherWear(kit, { style: 3, beard: 0 }), { hands: [[0.1, -0.62], [0.3, -0.62]], arms: [1, 1], neck: [-0.03, -0.79] }, { mood: 'open', hat: tam(tint(212, 0.4), look.pale, tint(4, 0.52)), over: (p) => {
      const wood = distinct(kit.behind, [pick([look.pale, tint(45, 0.72), tint(4, 0.5)], own[8]), look.ink], 80);
      p.line(look.pale, 0.022, [-0.08, -0.76], [0.1, -0.52]);
      p.form(wood, (c) => { c.moveTo(0.06, -0.52); c.lineTo(0.08, -0.36); c.quadraticCurveTo(0.22, -0.31, 0.36, -0.36); c.lineTo(0.38, -0.52); c.closePath(); });
      for (let i = 0; i < 5; i++) p.line(distinct(wood, [tint(4, 0.52), tint(212, 0.4)], 80), 0.011, [0.08 + i * 0.06, -0.5], [0.11 + i * 0.055, -0.345], [0.14 + i * 0.06, -0.5]);
      p.ball(tint(45, 0.74), 0.22, -0.52, 0.166, 0.046);
      p.ball(look.pale, 0.22, -0.526, 0.14, 0.034);
    } });
    for (const [x, y, tx, ty] of [[0.1, -0.62, 0.22, -0.55], [0.3, -0.62, 0.22, -0.74]]) pen.limb(tint(30, 0.6), [[x, y], [tx, ty]], [0.011, 0.012]);
  } },
  { wide: 0.86, draw: (pen, kit) => { // A dancer
    const { look, tint, march } = kit;
    soft(pen, 0, 0.14);
    pen.at(0, -0.05 - march * 0.05, 1, (p) => drawMarcher(p, kit, marcherWear(kit, { style: 1, beard: 0 }), {
      hands: [[-0.2, -1.04], [0.2, -1.04]], arms: [-1, 1], feet: [[0.0, -0.0], [0.12, -0.24]], face: 0.2, neck: [0, -0.79],
    }, { mood: 'laugh', swing: 0.9, torso: lace(kit), over: (q) => {
      q.limb(tint(4, 0.52), [[-0.08, -0.6], [-0.2, -0.52], [-0.28, -0.56]], [0.016, 0.022, 0.02], 0.012);
    } }));
    for (const x of [-0.13, 0.15]) pen.line(withAlpha(distinct(kit.behind, [look.pale, look.ink], 80), 0.8), 0.014, [x, -0.02], [x * 1.4, -0.06]);
  } },
  { wide: 0.9, draw: (pen, kit) => { // The dog has somebody's sock
    const { look, tint, own, other, march, behind } = kit;
    const fur = distinct(behind, [pick([look.ink, look.pale, tint(35, 0.72)], own[8]), look.pale], 70);
    const mark = distinct(fur, [look.ink, look.pale], 90);
    soft(pen, 0, 0.26);
    for (const [x, dx] of [[-0.2, -0.09], [-0.14, 0.05], [0.12, 0.1], [0.17, -0.04]]) pen.limb(fur, [[x, -0.16], [x + dx * march, -0.02]], [0.034, 0.024]);
    pen.limb(fur, [[-0.24, -0.28], [-0.32, -0.36], [-0.3, -0.46]], [0.024, 0.022, 0.01]);
    pen.blob(fur, [[-0.26, -0.28], [-0.1, -0.34], [0.14, -0.33], [0.22, -0.24], [0.12, -0.13], [-0.2, -0.13]]);
    plaidIn(pen, other, (c) => { c.moveTo(-0.17, -0.34); c.lineTo(0.08, -0.35); c.lineTo(0.1, -0.13); c.lineTo(-0.18, -0.13); c.closePath(); }, [-0.2, -0.37, 0.12, -0.11]);
    pen.blob(fur, [[0.12, -0.44], [0.2, -0.5], [0.3, -0.46], [0.42, -0.38], [0.41, -0.32], [0.28, -0.29], [0.16, -0.27]]);
    for (const [x, turn] of [[0.17, -0.2], [0.26, 0.2]]) pen.at(x, -0.47, 1, (p) => p.poly(fur, [[-0.035, 0.01], [0, -0.1], [0.04, 0.01]]), turn);
    pen.blob(fur, [[0.3, -0.33], [0.38, -0.33], [0.36, -0.24], [0.33, -0.21]]);
    pen.disc(mark, 0.29, -0.41, 0.013);
    pen.ball(look.ink, 0.425, -0.37, 0.02, 0.017, 0, 0);
    const wool = distinct(behind, [tint(4, 0.52), look.pale], 80);
    pen.blob(wool, [[0.36, -0.33], [0.46, -0.31], [0.47, -0.16], [0.56, -0.12], [0.54, -0.05], [0.4, -0.08]]);
    for (const y of [-0.27, -0.2]) pen.line(look.pale, 0.02, [0.385, y], [0.46, y + 0.01]);
  } },
  { wide: 0.8, draw: (pen, kit) => drawPiper(pen, kit, 5, marcherWear(kit, { style: 0, beard: 1, specs: true }), tam(kit.tint(140, 0.38), kit.tint(4, 0.52), kit.tint(285, 0.5)), 'calm') },
  { wide: 1.02, draw: (pen, kit) => { // An old lady on a scooter, pipes and all
    const { look, tint, behind } = kit;
    const metal = distinct(behind, [tint(4, 0.52), look.pale], 80);
    soft(pen, 0.04, 0.34);
    drawDrones(pen, kit, 0.0, -0.76);
    pen.limb(metal, [[0.38, -0.08], [0.32, -0.62]], [0.016, 0.015]);
    pen.limb(look.ink, [[0.25, -0.63], [0.38, -0.62]], [0.016, 0.016]);
    pen.box(metal, -0.3, -0.12, 0.62, 0.045, 0.02);
    for (const x of [-0.3, 0.38]) {
      pen.ball(look.ink, x, -0.06, 0.066);
      pen.ball(look.pale, x, -0.06, 0.03);
    }
    pen.at(-0.02, -0.12, 0.92, (p) => drawMarcher(p, kit, marcherWear(kit, { style: 1, beard: 0, specs: true, hair: look.hairs[5] }), { hands: [[0.24, -0.52], [0.34, -0.54]], feet: [[-0.26, -0.12], [0.06, 0]], neck: [0.02, -0.79] }, { mood: 'laugh', swing: 0.8, hat: tam(tint(212, 0.4), tint(45, 0.76)), torso: lace(kit), over: (q) => q.at(-0.01, -0.62, 1, (b) => drawBag(b, kit, Math.floor(kit.own[8] * 6)), 0.16, true) }));
  } },
];

function drawNote(pen: Pen, color: string, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    p.disc(color, 0, 0, 0.034, 0.026, -0.4);
    p.curve(color, 0.014, [[0.03, -0.006], [0.03, -0.13], [0.085, -0.1]]);
  });
}

function drawThistle(pen: Pen, bloom: string, leaf: string) {
  for (const [x, y, r] of [[-0.09, -0.2, 0.034], [0.09, -0.23, 0.036], [0, -0.32, 0.046]]) {
    pen.limb(leaf, [[0, 0], [x * 0.7, y * 0.5], [x, y]], [0.011, 0.01, 0.009], 0.01);
    pen.facet(leaf, [x * 0.5, y * 0.4], [x * 0.5 + 0.075, y * 0.4 - 0.05], [x * 0.6, y * 0.5 - 0.01]);
    pen.facet(leaf, [x * 0.5, y * 0.4], [x * 0.5 - 0.075, y * 0.4 - 0.04], [x * 0.6, y * 0.5 - 0.01]);
    pen.poly(bloom, [[x - r * 0.6, y - r * 0.6], [x - r * 1.1, y - r * 2], [x - r * 0.5, y - r * 1.7], [x, y - r * 2.3], [x + r * 0.5, y - r * 1.7], [x + r * 1.1, y - r * 2], [x + r * 0.6, y - r * 0.6]], 0.01);
    pen.ball(leaf, x, y - r * 0.2, r, r * 0.92, 0, 0.01);
  }
}

/** An old stone house. Its foot lies at zero. */
function drawHouse(pen: Pen, look: Look, stone: string, own: readonly number[], w: number, h: number) {
  const shade = lerpColor(stone, look.ink, 0.12);
  const lines = lerpColor(stone, look.ink, 0.3);
  const bright = lerpColor(stone, look.pale, 0.55);
  const steps = 4;
  const gable: Dot[] = [[-w / 2, 0.4], [-w / 2, -h]];
  const rise = w * 0.42;
  for (let i = 0; i < steps; i++) gable.push([-w / 2 + (i * w) / (steps * 2 + 1), -h - ((i + 1) * rise) / steps], [-w / 2 + ((i + 1) * w) / (steps * 2 + 1), -h - ((i + 1) * rise) / steps]);
  for (let i = steps - 1; i >= 0; i--) gable.push([w / 2 - ((i + 1) * w) / (steps * 2 + 1), -h - ((i + 1) * rise) / steps], [w / 2 - (i * w) / (steps * 2 + 1), -h - ((i + 1) * rise) / steps]);
  gable.push([w / 2, -h], [w / 2, 0.4]);
  pen.box(shade, w * 0.16, -h - rise * 1.1, w * 0.17, rise, 0.01, 0.01);
  pen.poly(stone, gable, 0.012);
  for (let i = 0; i < 9; i++) pen.flat(shade, -w * 0.42 + ((own[0] * 7 + i * 0.37) % 1) * w * 0.74, -h * 0.98 + ((own[1] * 5 + i * 0.29) % 1) * h * 0.9, w * 0.13, 0.035, 0.008);
  const window = (x: number, y: number, lit: boolean) => {
    pen.box(bright, x - 0.075, y - 0.11, 0.15, 0.22, 0.008, 0.01);
    pen.flat(lit ? near(look, 45, look.night ? 0.8 : 0.84) : lerpColor(stone, look.ink, 0.45), x - 0.055, y - 0.09, 0.11, 0.18);
    pen.line(bright, 0.012, [x, y - 0.09], [x, y + 0.09]);
    pen.line(bright, 0.012, [x - 0.055, y], [x + 0.055, y]);
  };
  for (let y = -h + 0.06; y < -0.3; y += 0.34) for (const x of w > 0.62 ? [-w * 0.3, 0, w * 0.3] : [-w * 0.24, w * 0.24]) window(x, y, ((own[2] * 9 + x * 5 + y * 7) % 1 + 1) % 1 < 0.45);
  pen.line(lines, 0.012, [-w / 2, -h], [w / 2, -h]);
}

// scheme-mode: semantic — bright kilts before muted hills and stone houses
export const tartanPiperParade: PatternGenerator = {
  name: 'tartan-piper-parade',
  displayName: 'Tartan Piper Parade',
  description:
    'Pipers march through hilly streets, everybody in a tartan of their own. Pleats swing, socks slip, bagpipes puff themselves up into pigs, sheep and fish, drums thunder, a goat plays along and a dog runs off with a sock.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const piperSize = getParam(options, paramDefs, 'piperSize');
    const tartan = getParam(options, paramDefs, 'tartan');
    const marching = getParam(options, paramDefs, 'marching');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.47 * piperSize, 112);
    const [slideX, slideY, first, strideRoll, hueRoll, phase, slant] = rolls(forkRand(rand), 7);
    const rowAt = forkPlaces(rand);
    const placeAt = forkPlaces(rand);
    const houseAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.017);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const tint = (hue: number, level: number) => near(look, hue, level);

    const down = 1.52;
    const steep = (slant < 0.5 ? -1 : 1) * mix(0.1, 0.17, (slant * 2) % 1);
    const offY = mix(0.5, 0.95, slideY);
    const count = PLAYERS.length;
    const period = PLAYERS.reduce((sum, { wide }) => sum + wide, 0);
    const stride = pick([1, 2, 4, 8], strideRoll);
    const hills = look.single ? [night ? lerpColor(bg, pale, 0.1) : lerpColor(bg, ink, 0.3), night ? lerpColor(bg, pale, 0.18) : lerpColor(bg, ink, 0.2)] : [140, 285, 205, 350].map((hue) => lerpColor(toned(look, nearestHue(look.brights, hue), night ? 0.22 : 0.62), night ? bg : pale, 0.12));
    const stones = look.single ? [0.42, 0.52, 0.34].map((by) => lerpColor(bg, night ? pale : ink, night ? by * 0.6 : by * 0.5)) : [215, 35, 300, 180].map((hue) => lerpColor(toned(look, nearestHue(look.brights, hue), night ? 0.3 : 0.72), lerpColor(ink, pale, night ? 0.24 : 0.66), 0.6));
    pen.flat(hills[0], -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const spread = Math.abs(steep) * halfX + 0.3;
    for (let row = Math.floor((-halfY - spread - offY) / down) - 1; offY + row * down < halfY + spread + down; row++) {
      const [shift, turnRoll] = rolls(rowAt(row), 2);
      const road = (x: number) => offY + row * down + x * steep + 0.1 * Math.sin(x * 1.25 + phase * TAU + row * 1.9);
      const trace = (dy: number, wave: number, c: Ctx) => {
        c.moveTo(-halfX - 0.2, halfY + 0.4);
        for (let x = -halfX - 0.2; x < halfX + 0.4; x += 0.16) c.lineTo(x, road(x) + dy + (wave ? wave * Math.sin(x * 1.7 + row * 2.3) : 0));
        c.lineTo(halfX + 0.4, halfY + 0.4);
        c.closePath();
      };
      const visible = (x: number, up: number) => road(x) > -halfY - 0.3 && road(x) - up < halfY;
      const hill = hills[wrap(row + Math.floor(hueRoll * 4), hills.length)];
      pen.form(hill, (c) => trace(-1.2, 0.06, c), 0.014);
      // Dry stone walls and bushes on the hill
      const far = lerpColor(hill, ink, 0.12);
      for (let i = Math.floor((-halfX - 0.6) / 0.34); i * 0.34 < halfX + 0.6; i++) {
        const [a, b, c] = rolls(houseAt(i, row, 1), 3);
        const x = (i + a) * 0.34;
        if (visible(x, 1.3)) pen.disc(b < 0.6 ? far : lerpColor(hill, pale, 0.2), x, road(x) - 0.98 + c * 0.2, 0.05 + b * 0.06, 0.04 + b * 0.04);
      }

      // ── Houses along the street
      const plot = 0.86;
      for (let i = Math.floor((-halfX - shift * plot) / plot) - 1; (shift + i - 1) * plot < halfX; i++) {
        const own = rolls(houseAt(i, row), 5);
        const x = (shift + i + (own[3] - 0.5) * 0.1) * plot;
        if (own[4] < 0.14 || !visible(x, 1.7)) continue;
        pen.at(x, road(x) - 0.08, 1, (p) => drawHouse(p, look, stones[wrap(i * 2 + row, stones.length)], own, mix(0.56, 0.78, own[3]), mix(0.5, 0.82, own[2])));
      }

      // ── The street itself with its stones
      const street = lerpColor(toned(look, look.single ? ink : nearestHue(look.brights, 285), night ? 0.2 : 0.5), lerpColor(ink, pale, night ? 0.2 : 0.5), 0.6);
      pen.form(street, (c) => trace(-0.1, 0, c), 0.016);
      pen.form(lerpColor(street, pale, night ? 0.12 : 0.24), (c) => {
        for (let k = 0; k < 3; k++) for (let i = Math.floor((-halfX - 0.1) / 0.15); i * 0.15 < halfX + 0.2; i++) {
          const x = (i + (k % 2) * 0.5) * 0.15;
          const y = road(x) - 0.055 + k * 0.075;
          if (y < -halfY - 0.1 || y > halfY + 0.1) continue;
          c.moveTo(x + 0.06, y);
          c.ellipse(x, y, 0.06, 0.026, steep, 0, TAU);
        }
      }, 0);
      // A dry stone wall holds the street, and thistles grow on it
      const wall = lerpColor(street, ink, 0.3);
      pen.form(wall, (c) => trace(0.17, 0, c), 0.012);
      pen.form(lerpColor(wall, pale, night ? 0.1 : 0.2), (c) => {
        for (let k = 0; k < 4; k++) for (let i = Math.floor((-halfX - 0.1) / 0.19); i * 0.19 < halfX + 0.2; i++) {
          const [a] = rolls(houseAt(i, row, 2 + k), 1);
          const x = (i + (k % 2) * 0.5) * 0.19;
          const y = road(x) + 0.225 + k * 0.088;
          if (y < -halfY - 0.1 || y > halfY + 0.1) continue;
          const [w, dy] = [0.07 + a * 0.018, steep * 0.08];
          c.moveTo(x - w, y - 0.032 - dy);
          c.lineTo(x + w, y - 0.032 + dy);
          c.lineTo(x + w * 0.96, y + 0.03 + dy);
          c.lineTo(x - w * 0.94, y + 0.032 - dy);
          c.closePath();
        }
      }, 0);
      for (let i = Math.floor((-halfX - 0.3) / 0.62); i * 0.62 < halfX + 0.3; i++) {
        const [a, b, c] = rolls(houseAt(i, row, 7), 3);
        const x = (i + a) * 0.62;
        if (b < 0.66 && visible(x, 0.4)) pen.at(x, road(x) + 0.52, 1.1 + c * 0.4, (p) => drawThistle(p, distinct(wall, [tint(285, 0.62), pale], 70), distinct(wall, [tint(140, 0.5), tint(140, 0.7), pale], 60)), (a - 0.5) * 0.3);
      }

      // ── The parade. Neighbouring streets walk against each other.
      const mirror = wrap(row + (turnRoll < 0.5 ? 1 : 0), 2) === 1;
      const order = Array.from({ length: count }, (_, i) => (i * stride + Math.floor(first * count) + wrap(row, count) * 4) % count);
      const from = (shift + slideX - 1) * 1.6 - PLAYERS[order[0]].wide / 2;
      for (let lap = Math.floor((-halfX - from) / period) - 1; from + lap * period < halfX + 1; lap++) {
        let left = from + lap * period;
        for (const [i, kind] of order.entries()) {
          const player = PLAYERS[kind];
          const x = left + player.wide / 2;
          left += player.wide;
          if (x < -halfX - 0.8 || x > halfX + 0.8 || !visible(x, 1.4)) continue;
          const own = rolls(placeAt(lap * count + i, row), 12);
          const clothOf = (more: number) => settOf(look, [0, 1, 2, 3].map((k) => (own[k + more] + (k === 0 ? 0 : 0.5 * (k === 3 ? wrap(i, 2) : 0))) % 1), 0.15 * tartan);
          const kit: Kit = { look, own, rand: placeAt(lap * count + i, row, 1), sett: clothOf(0), other: clothOf(6), tint, behind: hill, march: marching };
          pen.at(x, road(x) + 0.09, 1, (p) => player.draw(p, kit), 0, mirror);
        }
      }
    }
    ctx.restore();
  },
};
