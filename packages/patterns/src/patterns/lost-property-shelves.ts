import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shelfSize', label: 'Shelf Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'chaos', label: 'Chaos', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'visitors', label: 'Visitors', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.75 }),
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

// ── Lost things. The pen stands in the middle of the shelf, a compartment is one unit wide. ─────────

interface Kit {
  look: Look;
  own: readonly number[];
  rand: Rand;
  /** Colour of the wall behind */
  back: string;
  /** A colour near this hue that shows before the wall */
  tone: (hue: number, level: number) => string;
  any: (k: number) => string;
  gold: string;
  steel: string;
  white: string;
  chaos: number;
}
type Thing = (pen: Pen, kit: Kit) => void;

const hatTop = (pen: Pen, color: string, band: string, x: number, y: number, size: number, turn = 0) => pen.at(x, y, size, (p) => {
  p.blob(color, [[-0.3, 0], [-0.32, -0.46], [0, -0.52], [0.32, -0.46], [0.3, 0]]);
  p.poly(band, [[-0.3, -0.02], [0.3, -0.02], [0.305, -0.14], [-0.305, -0.14]]);
  p.ball(color, 0, 0, 0.5, 0.09);
  p.curve(light(p.look, color, 0.4), 0.025, [[-0.2, -0.42], [-0.19, -0.3], [-0.2, -0.2]]);
}, turn);
const hatRound = (pen: Pen, color: string, band: string, x: number, y: number, size: number, turn = 0) => pen.at(x, y, size, (p) => {
  p.form(color, (c) => { c.moveTo(-0.3, 0); c.bezierCurveTo(-0.32, -0.48, 0.32, -0.48, 0.3, 0); c.closePath(); });
  p.poly(band, [[-0.3, -0.02], [0.3, -0.02], [0.29, -0.13], [-0.29, -0.13]]);
  p.ball(color, 0, 0, 0.46, 0.085);
}, turn);
const hatSun = (pen: Pen, color: string, band: string, x: number, y: number, size: number, turn = 0) => pen.at(x, y, size, (p) => {
  p.ball(color, 0, 0, 0.62, 0.13);
  p.blob(color, [[-0.26, 0], [-0.2, -0.28], [0, -0.32], [0.2, -0.28], [0.26, 0], [0, 0.06]]);
  p.curve(band, 0.07, [[-0.26, -0.04], [0, 0.02], [0.26, -0.04]]);
  for (let i = 0; i < 6; i++) p.ball(band, ...polar(0.055, i * 1.047, 0.22, -0.06), 0.032, 0.032, 0, 0.015);
  p.disc(p.look.pale, 0.22, -0.06, 0.03);
}, turn);
const HATS = [hatTop, hatRound, hatSun];

function umbrella(pen: Pen, color: string, x: number, y: number, size: number, turn: number, open = false) {
  const { look } = pen;
  pen.at(x, y, size, (p) => {
    if (open) {
      p.line(look.ink, 0.03, [0, -0.1], [0, 0.5]);
      p.arc(look.ink, 0.035, 0.05, 0.5, 0.05, 0, Math.PI);
      p.form(color, (c) => {
        c.moveTo(-0.5, 0);
        c.bezierCurveTo(-0.46, -0.6, 0.46, -0.6, 0.5, 0);
        for (let i = 0; i < 5; i++) c.quadraticCurveTo(0.4 - i * 0.2, -0.09, 0.3 - i * 0.2, 0);
        c.closePath();
      });
      for (const rib of [-0.3, -0.1, 0.1, 0.3]) p.curve(deep(look, color, 0.3), 0.014, [[0, -0.45], [rib * 0.86, -0.28], [rib, -0.02]]);
      p.line(look.ink, 0.025, [0, -0.46], [0, -0.53]);
      return;
    }
    p.line(look.ink, 0.028, [0, 0], [0, 0.08]);
    p.blob(color, [[0, 0.06], [-0.07, -0.2], [-0.09, -0.62], [0, -0.66], [0.09, -0.62], [0.07, -0.2]]);
    p.curve(deep(look, color, 0.3), 0.014, [[-0.02, -0.02], [0.02, -0.3], [-0.01, -0.6]]);
    p.line(light(look, color, 0.5), 0.02, [-0.075, -0.44], [0.075, -0.4]);
    p.limb(near(look, 28, 0.44), [[0, -0.64], [0, -0.86], [0.07, -0.94], [0.13, -0.86]], [0.018, 0.02, 0.02, 0.018]);
  }, turn);
}
function teddy(pen: Pen, fur: string, x: number, y: number, size: number, bow: string, sad = false) {
  const { look } = pen;
  const snout = light(look, fur, 0.55);
  pen.at(x, y, size, (p) => {
    for (const side of [-1, 1]) {
      p.ball(fur, side * 0.2, -0.07, 0.12, 0.1);
      p.disc(snout, side * 0.23, -0.07, 0.06);
      p.limb(fur, [[side * 0.14, -0.36], [side * 0.26, -0.24]], [0.06, 0.055]);
      p.ball(fur, side * 0.17, -0.8, 0.085, 0.085);
      p.disc(snout, side * 0.17, -0.8, 0.045);
    }
    p.ball(fur, 0, -0.24, 0.2, 0.22);
    p.disc(snout, 0, -0.22, 0.12, 0.14);
    p.ball(fur, 0, -0.62, 0.24, 0.21);
    p.ball(snout, 0, -0.55, 0.1, 0.08, 0, 0.012);
    p.disc(look.ink, 0, -0.59, 0.035, 0.024);
    for (const side of [-1, 1]) p.disc(look.ink, side * 0.1, -0.66, 0.022);
    if (sad) p.arc(look.ink, 0.016, 0, -0.49, 0.04, Math.PI * 1.15, Math.PI * 1.85);
    else p.arc(look.ink, 0.016, 0, -0.56, 0.04, 0.2, Math.PI - 0.2);
    for (const side of [-1, 1]) p.poly(bow, [[0, -0.43], [side * 0.13, -0.49], [side * 0.13, -0.37]], 0.014);
    p.ball(bow, 0, -0.43, 0.03, 0.03, 0, 0.01);
  });
}
function suitcase(pen: Pen, color: string, x: number, y: number, w: number, h: number, look = pen.look) {
  pen.stroke(look.ink, 0.034, (c) => c.arc(x, y - h, 0.075, Math.PI, 0));
  pen.box(color, x - w / 2, y - h, w, h, 0.04);
  for (const dx of [-0.3, 0.3]) pen.flat(near(look, 28, 0.4), x + dx * w - 0.022, y - h, 0.044, h);
  for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) pen.disc(deep(look, color, 0.4), x + dx * (w / 2 - 0.035), y - h / 2 + dy * (h / 2 - 0.035), 0.03);
  pen.box(near(look, 45, 0.74), x - 0.03, y - h * 0.62, 0.06, 0.05, 0.01, 0.01);
}
const catLoaf = (pen: Pen, fur: string, x: number, y: number, size: number) => pen.at(x, y, size, (p) => {
  const line = distinct(fur, [p.look.ink, p.look.pale], 90);
  p.blob(fur, [[-0.5, 0], [-0.46, -0.26], [-0.1, -0.38], [0.3, -0.3], [0.46, -0.1], [0.4, 0.02]]);
  p.blob(fur, [[0.08, -0.52], [0.18, -0.42], [0.36, -0.42], [0.46, -0.52], [0.5, -0.24], [0.36, -0.08], [0.16, -0.1], [0.06, -0.26]]);
  for (const dx of [0.2, 0.36]) p.arc(line, 0.022, dx, -0.28, 0.04, 0.2, Math.PI - 0.2);
  p.limb(fur, [[-0.44, -0.04], [-0.2, 0.03], [0.1, 0.0]], [0.05, 0.05, 0.03]);
});

/** One compartment wide and high */
const SMALL: readonly Thing[] = [
  (pen, { tone, any }) => { // Umbrellas in a stand
    umbrella(pen, any(0), -0.12, -0.08, 0.72, -0.24);
    umbrella(pen, any(1), 0.02, -0.08, 0.74, 0.02);
    umbrella(pen, any(2), 0.14, -0.08, 0.68, 0.28);
    pen.poly(tone(212, 0.36), [[-0.2, -0.3], [0.2, -0.3], [0.15, 0], [-0.15, 0]]);
    for (const y of [-0.2, -0.1]) pen.line(pen.look.pale, 0.016, [-0.17, y], [0.17, y]);
  },
  (pen, { tone, look }) => { // One shoe
    const red = tone(2, 0.52);
    pen.box(look.pale, -0.32, -0.12, 0.64, 0.12, 0.02);
    pen.form(red, (c) => {
      c.moveTo(-0.27, -0.12); c.lineTo(-0.24, -0.4); c.quadraticCurveTo(-0.12, -0.46, -0.08, -0.36);
      c.quadraticCurveTo(0.06, -0.24, 0.28, -0.22); c.quadraticCurveTo(0.33, -0.12, 0.26, -0.12); c.lineTo(0.02, -0.13);
      c.quadraticCurveTo(-0.14, -0.16, -0.2, -0.26); c.lineTo(-0.23, -0.12); c.closePath();
    });
    pen.disc(deep(look, red, 0.4), -0.14, -0.37, 0.07, 0.03, 0.5);
    for (const a of [0, 1.05, 2.1]) pen.ball(tone(45, 0.78), ...polar(0.036, a * 2, 0.12, -0.27), 0.03, 0.03, 0, 0.01);
  },
  (pen, { look, tone, white }) => { // False teeth in a glass
    const water = withAlpha(near(look, 205, 0.78), 0.55);
    pen.form(withAlpha(look.pale, 0.55), (c) => { c.moveTo(-0.24, -0.6); c.lineTo(-0.19, 0); c.lineTo(0.19, 0); c.lineTo(0.24, -0.6); });
    pen.poly(water, [[-0.225, -0.46], [0.225, -0.46], [0.18, -0.03], [-0.18, -0.03]], 0);
    const gum = tone(350, 0.62);
    for (const side of [-1, 1]) {
      pen.form(gum, (c) => { c.ellipse(0, -0.23 + side * 0.02, 0.145, 0.12, 0, side < 0 ? Math.PI : 0, side < 0 ? TAU : Math.PI); c.closePath(); });
      for (const x of [-0.1, -0.05, 0, 0.05, 0.1]) pen.box(white, x - 0.024, side < 0 ? -0.27 : -0.225, 0.046, 0.055, 0.014, 0.008);
    }
    pen.disc(look.pale, 0.1, -0.4, 0.016);
    pen.disc(look.pale, 0.06, -0.46, 0.012);
    pen.line(look.pale, 0.02, [-0.17, -0.52], [-0.14, -0.2]);
    pen.ball(withAlpha(look.pale, 0.4), 0, -0.6, 0.24, 0.04);
  },
  (pen, { any, look }) => { // A tower of hats
    hatTop(pen, distinct(any(0), [look.ink, look.pale], 60), any(0), 0, -0.01, 0.62);
    hatRound(pen, any(1), look.pale, 0.02, -0.32, 0.6, 0.06);
    hatSun(pen, any(2), any(3), -0.02, -0.55, 0.5, -0.1);
  },
  (pen, { tone, any }) => { // A teddy with a suitcase, waiting
    teddy(pen, tone(30, 0.56), -0.08, 0, 0.76, any(0), true);
    suitcase(pen, any(1), 0.26, 0, 0.26, 0.22);
  },
  (pen, { look, any }) => { // Spectacles
    for (const [i, [x, y, turn]] of ([[-0.12, -0.08, 0.1], [0.12, -0.22, -0.2], [-0.1, -0.38, 0.25], [0.1, -0.54, -0.08]] as const).entries()) pen.at(x, y, 1, (p) => {
      for (const side of [-1, 1]) {
        p.form(withAlpha(look.pale, 0.55), (c) => (i % 2 ? c.roundRect(side * 0.11 - 0.085, -0.07, 0.17, 0.14, 0.04) : c.ellipse(side * 0.11, 0, 0.085, 0.085, 0, 0, TAU)), 0.034, any(i));
        p.line(look.pale, 0.014, [side * 0.11 - 0.04, 0.02], [side * 0.11 + 0.01, -0.04]);
        p.line(any(i), 0.024, [side * 0.19, -0.02], [side * 0.26, -0.07]);
      }
      p.line(any(i), 0.024, [-0.03, -0.01], [0.03, -0.01]);
    }, turn);
  },
  (pen, { look, gold, steel }) => { // Keys on hooks
    pen.box(near(look, 28, 0.44), -0.36, -0.66, 0.72, 0.1, 0.02);
    for (const [i, x] of [-0.25, -0.08, 0.09, 0.26].entries()) pen.at(x, -0.56, [0.9, 1.15, 0.8, 1.05][i], (p) => {
      const metal = i % 2 ? steel : gold;
      p.stroke(deep(look, metal, 0.66), 0.062, (c) => c.arc(0, 0.06, 0.055, 0, TAU));
      p.stroke(metal, 0.036, (c) => c.arc(0, 0.06, 0.055, 0, TAU));
      p.limb(metal, [[0, 0.12], [0, 0.38]], [0.017, 0.017], 0.018);
      for (const y of [0.3, 0.36]) p.box(metal, 0.01, y, 0.055 + (i % 3) * 0.012, 0.032, 0.004, 0.012);
    }, (i - 1.5) * 0.06);
  },
  (pen, { any, look }) => { // Single gloves on a line
    pen.curve(look.ink, 0.014, [[-0.42, -0.62], [0, -0.56], [0.42, -0.62]]);
    for (const [i, x] of [-0.26, 0, 0.26].entries()) pen.at(x, -0.57 - Math.abs(x) * 0.1, 0.86, (p) => {
      const wool = any(i);
      p.box(light(look, wool, 0.4), -0.08, -0.02, 0.16, 0.08, 0.02);
      p.blob(wool, [[-0.08, 0.06], [0.08, 0.06], [0.11, 0.24], [0.08, 0.4], [-0.08, 0.4], [-0.1, 0.24]]);
      if (i === 1) p.limb(wool, [[0.07, 0.14], [0.16, 0.22]], [0.035, 0.032]);
      else for (const k of [-0.075, -0.025, 0.025, 0.075]) p.limb(wool, [[k, 0.34], [k * 1.15, 0.48 - Math.abs(k) * 0.6]], [0.026, 0.024]);
      p.box(near(look, 28, 0.6), -0.015, -0.07, 0.03, 0.09, 0.006, 0.01);
    }, (i - 1) * 0.08);
  },
  (pen, { look, any, gold, white }) => { // An alarm clock that rings
    const color = any(0);
    for (const side of [-1, 1]) {
      pen.limb(look.ink, [[side * 0.12, -0.12], [side * 0.17, 0]], [0.018, 0.018]);
      pen.ball(gold, side * 0.14, -0.58, 0.085, 0.07, side * 0.6);
      for (const k of [0, 1]) pen.arc(look.pale, 0.016, side * 0.14, -0.56, 0.14 + k * 0.05, side < 0 ? Math.PI + 0.1 : -0.8, side < 0 ? Math.PI + 0.8 : -0.1);
    }
    pen.limb(look.ink, [[0, -0.56], [0, -0.66]], [0.014, 0.014]);
    pen.ball(color, 0, -0.32, 0.24, 0.24);
    pen.ball(white, 0, -0.32, 0.18, 0.18, 0, 0.014);
    for (let i = 0; i < 12; i++) pen.line(look.ink, i % 3 ? 0.01 : 0.02, polar(0.145, (i / 12) * TAU, 0, -0.32), polar(0.165, (i / 12) * TAU, 0, -0.32));
    pen.line(look.ink, 0.022, [0, -0.32], [-0.06, -0.4]);
    pen.line(look.ink, 0.016, [0, -0.32], [0.09, -0.38]);
    pen.disc(near(look, 4, 0.5), 0, -0.32, 0.016);
  },
  (pen, { look, tone, white }) => { // Bowling
    pen.ball(tone(212, 0.36), 0.12, -0.19, 0.19, 0.19);
    for (const [x, y] of [[0.08, -0.26], [0.15, -0.28], [0.12, -0.21]]) pen.disc(look.ink, x, y, 0.02);
    for (const [x, turn] of [[-0.2, -0.04], [0.32, 0.5]]) pen.at(x, x > 0 ? -0.02 : 0, 0.84, (p) => {
      p.blob(white, [[-0.07, 0], [0.07, 0], [0.12, -0.2], [0.05, -0.44], [0.075, -0.6], [0, -0.68], [-0.075, -0.6], [-0.05, -0.44], [-0.12, -0.2]]);
      for (const y of [-0.42, -0.47]) p.line(near(look, 4, 0.52), 0.022, [-0.05, y], [0.05, y]);
    }, turn);
  },
  (pen, { look, tone }) => { // Somebody's goldfish
    pen.ball(withAlpha(near(look, 205, 0.8), 0.7), 0, -0.28, 0.3, 0.28);
    pen.clip((c) => c.ellipse(0, -0.28, 0.29, 0.27, 0, 0, TAU), () => pen.flat(tone(45, 0.74), -0.3, -0.08, 0.6, 0.1));
    const fish = near(look, 22, 0.62);
    pen.poly(fish, [[-0.08, -0.3], [-0.2, -0.4], [-0.18, -0.22]]);
    pen.ball(fish, 0.02, -0.3, 0.12, 0.08);
    pen.disc(look.ink, 0.08, -0.32, 0.014);
    pen.curve(near(look, 140, 0.44), 0.024, [[-0.16, -0.06], [-0.13, -0.18], [-0.18, -0.26]]);
    for (const [x, y] of [[0.16, -0.38], [0.18, -0.45]]) pen.ball(withAlpha(look.pale, 0.7), x, y, 0.02, 0.02, 0, 0.008);
    pen.ball(withAlpha(look.pale, 0.5), 0, -0.53, 0.2, 0.034);
    pen.curve(look.pale, 0.022, [[-0.23, -0.38], [-0.25, -0.28], [-0.22, -0.18]]);
  },
  (pen, { look, tone, any }) => { // A cactus that feels the cold
    const green = tone(140, 0.44);
    pen.poly(tone(20, 0.5), [[-0.17, -0.2], [0.17, -0.2], [0.12, 0], [-0.12, 0]]);
    pen.limb(green, [[0, -0.2], [0, -0.58]], [0.1, 0.09]);
    pen.limb(green, [[0.08, -0.34], [0.2, -0.36], [0.2, -0.5]], [0.05, 0.05, 0.045]);
    for (let i = 0; i < 9; i++) pen.line(look.pale, 0.01, [((i % 3) - 1) * 0.055, -0.26 - Math.floor(i / 3) * 0.13], [((i % 3) - 1) * 0.055 + 0.014, -0.29 - Math.floor(i / 3) * 0.13]);
    pen.limb(any(0), [[-0.11, -0.46], [0, -0.42], [0.11, -0.46]], [0.034, 0.038, 0.034]);
    pen.limb(any(0), [[-0.07, -0.44], [-0.13, -0.3], [-0.1, -0.2]], [0.03, 0.034, 0.034]);
    for (const a of [0, 1.26, 2.5, 3.77, 5]) pen.ball(near(look, 350, 0.6), ...polar(0.036, a, 0.02, -0.68), 0.027, 0.027, 0, 0.01);
  },
  (pen, { look, any, white, gold }) => { // An old telephone
    const color = any(0);
    pen.blob(color, [[-0.26, 0], [-0.2, -0.2], [-0.12, -0.36], [0.12, -0.36], [0.2, -0.2], [0.26, 0]]);
    pen.ball(white, 0, -0.19, 0.115, 0.115);
    for (let i = 0; i < 9; i++) pen.disc(look.ink, ...polar(0.078, 0.9 + i * 0.56, 0, -0.19), 0.016);
    pen.disc(gold, 0, -0.19, 0.034);
    pen.limb(look.ink, [[-0.26, -0.44], [0, -0.52], [0.26, -0.44]], [0.04, 0.03, 0.04]);
    for (const side of [-1, 1]) pen.ball(look.ink, side * 0.27, -0.41, 0.07, 0.055, side * 0.5);
    pen.curve(look.ink, 0.018, [[0.28, -0.36], [0.36, -0.24], [0.27, -0.16], [0.36, -0.06], [0.24, -0.03]]);
  },
  (pen, { look, tone, any }) => { // A violin and its bow
    const wood = tone(22, 0.46);
    pen.at(-0.03, -0.04, 1, (p) => {
      p.blob(wood, [[0, 0.02], [-0.15, -0.03], [-0.15, -0.14], [-0.09, -0.21], [-0.12, -0.32], [0, -0.38], [0.12, -0.32], [0.09, -0.21], [0.15, -0.14], [0.15, -0.03]]);
      p.limb(look.ink, [[0, -0.2], [0, -0.62]], [0.02, 0.015]);
      p.ball(wood, 0, -0.65, 0.035, 0.03);
      for (const k of [-0.01, 0.01]) p.line(look.pale, 0.006, [k, -0.08], [k, -0.6]);
      for (const side of [-1, 1]) p.curve(look.ink, 0.012, [[side * 0.05, -0.12], [side * 0.065, -0.17], [side * 0.05, -0.22]]);
    }, 0.3);
    pen.line(near(look, 28, 0.44), 0.024, [-0.3, -0.02], [-0.22, -0.66]);
    pen.line(look.pale, 0.012, [-0.27, -0.03], [-0.2, -0.64]);
    pen.ball(any(1), 0.3, -0.06, 0.07, 0.05);
  },
  (pen, { look, any }) => { // A suitcase with a sleeve
    suitcase(pen, any(0), 0, 0, 0.66, 0.42);
    pen.limb(any(1), [[0.16, -0.42], [0.3, -0.34], [0.34, -0.16]], [0.055, 0.05, 0.052]);
    pen.ball(look.pale, 0.34, -0.12, 0.055, 0.024);
    pen.ball(any(2), -0.2, -0.2, 0.07, 0.07, 0, 0.012);
    pen.disc(look.pale, -0.2, -0.2, 0.035);
  },
  (pen, { any, look, gold }) => { // One roller skate
    pen.form(any(0), (c) => { c.moveTo(-0.24, -0.16); c.lineTo(-0.22, -0.56); c.lineTo(0.04, -0.56); c.lineTo(0.05, -0.34); c.quadraticCurveTo(0.3, -0.32, 0.3, -0.16); c.closePath(); });
    pen.flat(look.pale, -0.23, -0.52, 0.27, 0.045);
    for (const y of [-0.46, -0.4, -0.34]) pen.line(look.pale, 0.02, [-0.02, y], [0.07, y + 0.03]);
    pen.box(look.ink, -0.28, -0.17, 0.6, 0.045, 0.015);
    for (const x of [-0.2, 0.22]) {
      pen.ball(gold, x, -0.075, 0.075, 0.075);
      pen.disc(look.ink, x, -0.075, 0.025);
    }
  },
  (pen, { gold, tone, look }) => { // A bird at home in its cage
    pen.disc(withAlpha(look.pale, 0.3), 0, -0.34, 0.25, 0.3);
    const bird = tone(4, 0.54);
    pen.line(look.ink, 0.018, [-0.16, -0.2], [0.16, -0.2]);
    pen.blob(bird, [[-0.16, -0.26], [-0.02, -0.38], [0.1, -0.38], [0.13, -0.28], [0.02, -0.19]]);
    pen.facet(near(look, 45, 0.76), [0.12, -0.36], [0.19, -0.32], [0.12, -0.29]);
    pen.disc(look.ink, 0.075, -0.33, 0.013);
    for (const x of [-0.24, -0.13, 0, 0.13, 0.24]) pen.curve(gold, 0.018, [[x, -0.05], [x, -0.36], [x * 0.6, -0.58], [0, -0.66]]);
    pen.line(gold, 0.018, [-0.24, -0.34], [0.24, -0.34]);
    pen.box(gold, -0.27, -0.06, 0.54, 0.06, 0.02);
    pen.stroke(gold, 0.02, (c) => c.arc(0, -0.7, 0.04, 0, TAU));
  },
  (pen, { any, look }) => { // A lamp that is still on
    pen.poly(withAlpha(near(look, 48, 0.9), 0.42), [[-0.16, -0.42], [0.16, -0.42], [0.4, 0], [-0.4, 0]], 0);
    pen.limb(any(1), [[0, 0], [0, -0.14], [0, -0.42]], [0.1, 0.03, 0.024]);
    pen.ball(any(1), 0, -0.02, 0.15, 0.036);
    pen.poly(any(0), [[-0.13, -0.7], [0.13, -0.7], [0.25, -0.4], [-0.25, -0.4]]);
    for (const x of [-0.12, 0, 0.12]) pen.line(light(look, any(0), 0.5), 0.02, [x * 0.6, -0.68], [x * 1.3, -0.42]);
    pen.line(look.pale, 0.01, [0.14, -0.4], [0.14, -0.3]);
  },
  (pen, { look, any, steel }) => { // A camera
    pen.curve(near(look, 28, 0.4), 0.03, [[-0.28, -0.36], [-0.36, -0.12], [-0.2, -0.02], [0.2, -0.02], [0.36, -0.12], [0.28, -0.36]]);
    pen.box(steel, -0.1, -0.58, 0.2, 0.12, 0.03);
    pen.box(any(0), -0.3, -0.48, 0.6, 0.38, 0.04);
    pen.flat(steel, -0.3, -0.48, 0.6, 0.08, [0.04, 0.04, 0, 0]);
    pen.ball(look.ink, 0, -0.28, 0.145, 0.145);
    pen.ball(near(look, 212, 0.4), 0, -0.28, 0.09, 0.09, 0, 0.02);
    pen.disc(look.pale, -0.03, -0.31, 0.026);
    pen.ball(near(look, 4, 0.52), 0.22, -0.51, 0.036, 0.026);
  },
  (pen, { look, tone, white }) => { // A snow globe
    pen.ball(withAlpha(near(look, 205, 0.82), 0.7), 0, -0.36, 0.27, 0.27);
    pen.clip((c) => c.ellipse(0, -0.36, 0.26, 0.26, 0, 0, TAU), () => {
      pen.disc(white, 0, -0.12, 0.3, 0.1);
      pen.poly(tone(4, 0.52), [[-0.09, -0.18], [-0.09, -0.32], [0.09, -0.32], [0.09, -0.18]], 0.012);
      pen.poly(white, [[-0.13, -0.31], [0, -0.44], [0.13, -0.31]], 0.012);
      pen.poly(tone(140, 0.4), [[0.12, -0.17], [0.18, -0.36], [0.24, -0.17]], 0.01);
      for (let i = 0; i < 11; i++) pen.disc(white, -0.2 + ((i * 0.37) % 1) * 0.42, -0.58 + ((i * 0.61) % 1) * 0.36, 0.014);
    });
    pen.curve(look.pale, 0.024, [[-0.2, -0.46], [-0.21, -0.36], [-0.18, -0.26]]);
    pen.poly(tone(25, 0.36), [[-0.2, -0.13], [0.2, -0.13], [0.24, 0], [-0.24, 0]]);
  },
  (pen, { look, white, gold }) => { // Two chessmen in the middle of a game
    const side = look.ink;
    for (let i = 0; i < 4; i++) for (const k of [0, 1]) pen.facet((i + k) % 2 ? side : white, [-0.32 + i * 0.16, -0.05 + k * 0.03], [-0.16 + i * 0.16, -0.05 + k * 0.03], [-0.15 + i * 0.16, -0.02 + k * 0.03], [-0.33 + i * 0.16, -0.02 + k * 0.03]);
    pen.blob(side, [[-0.28, -0.05], [-0.06, -0.05], [-0.1, -0.2], [-0.02, -0.36], [-0.05, -0.44], [-0.16, -0.62], [-0.2, -0.54], [-0.32, -0.42], [-0.34, -0.36], [-0.2, -0.34], [-0.26, -0.2]]);
    pen.disc(gold, -0.2, -0.47, 0.018);
    pen.blob(white, [[0.08, -0.05], [0.32, -0.05], [0.25, -0.2], [0.22, -0.44], [0.32, -0.6], [0.08, -0.6], [0.18, -0.44], [0.15, -0.2]]);
    for (const x of [0.1, 0.2, 0.3]) pen.ball(white, x, -0.62, 0.032, 0.032, 0, 0.014);
  },
  (pen, { any, look, white }) => { // Tea, still warm
    const color = any(0);
    pen.arc(deep(look, color, 0.6), 0.06, 0.18, -0.26, 0.12, -1.3, 1.4);
    pen.arc(color, 0.034, 0.18, -0.26, 0.12, -1.3, 1.4);
    pen.limb(color, [[-0.22, -0.2], [-0.33, -0.28], [-0.36, -0.42]], [0.055, 0.038, 0.032]);
    pen.ball(color, -0.03, -0.24, 0.24, 0.22);
    pen.ball(light(look, color, 0.3), -0.03, -0.44, 0.12, 0.04);
    pen.ball(color, -0.03, -0.5, 0.034, 0.034);
    for (const [x, y] of [[-0.12, -0.26], [0.02, -0.3], [-0.04, -0.16], [0.1, -0.2]]) pen.disc(white, x, y, 0.026);
    pen.poly(white, [[0.22, -0.13], [0.42, -0.13], [0.38, 0], [0.26, 0]]);
    pen.curve(look.pale, 0.02, [[0.3, -0.19], [0.34, -0.26], [0.29, -0.33], [0.34, -0.4]]);
  },
  (pen, { gold, look, tone }) => { // A globe
    pen.arc(deep(look, gold, 0.5), 0.05, 0, -0.38, 0.3, -1.1, 2.2);
    pen.arc(gold, 0.028, 0, -0.38, 0.3, -1.1, 2.2);
    pen.ball(tone(212, 0.44), 0, -0.38, 0.24, 0.24);
    const land = near(look, 140, 0.5);
    pen.clip((c) => c.ellipse(0, -0.38, 0.235, 0.235, 0, 0, TAU), () => {
      pen.blob(land, [[-0.2, -0.54], [-0.04, -0.58], [0.0, -0.46], [-0.1, -0.4], [-0.08, -0.26], [-0.18, -0.32]], 0);
      pen.blob(land, [[0.06, -0.5], [0.2, -0.52], [0.26, -0.36], [0.16, -0.22], [0.1, -0.34]], 0);
    });
    pen.curve(look.pale, 0.02, [[-0.15, -0.5], [-0.18, -0.4], [-0.16, -0.3]]);
    pen.limb(gold, [[0, -0.1], [0, -0.04]], [0.02, 0.05]);
    pen.ball(gold, 0, -0.02, 0.17, 0.034);
  },
  (pen, { any, white, look }) => { // Balls of every kind
    pen.ball(white, -0.18, -0.17, 0.17, 0.17);
    for (let i = 0; i < 5; i++) pen.facet(look.ink, ...[0, 1, 2].map((k): Dot => polar(k === 1 ? 0.16 : 0.12, i * 1.257 + (k - 1) * 0.3, -0.18, -0.17)));
    pen.disc(look.ink, -0.18, -0.17, 0.05);
    pen.ball(any(0), 0.2, -0.15, 0.15, 0.15);
    pen.curve(look.pale, 0.02, [[0.08, -0.22], [0.2, -0.16], [0.33, -0.2]]);
    pen.ball(any(1), 0.03, -0.44, 0.15, 0.15);
    pen.clip((c) => c.arc(0.03, -0.44, 0.145, 0, TAU), () => {
      for (const a of [0, 2.1, 4.2]) pen.facet(white, [0.03, -0.44], polar(0.2, a, 0.03, -0.44), polar(0.2, a + 0.9, 0.03, -0.44));
    });
    pen.ball(near(look, 60, 0.76), 0.33, -0.36, 0.06, 0.06);
  },
  (pen, { tone, look }) => { // A tortoise that nobody misses
    const shell = tone(140, 0.4);
    const skin = tone(60, 0.62);
    for (const x of [-0.2, 0.14]) pen.limb(skin, [[x, -0.1], [x - 0.02, -0.02]], [0.05, 0.05]);
    pen.limb(skin, [[0.18, -0.16], [0.32, -0.24]], [0.05, 0.05]);
    pen.ball(skin, 0.34, -0.28, 0.08, 0.068);
    pen.arc(look.ink, 0.014, 0.36, -0.29, 0.024, 0.2, Math.PI - 0.2);
    pen.form(shell, (c) => { c.moveTo(-0.33, -0.1); c.bezierCurveTo(-0.3, -0.5, 0.2, -0.5, 0.24, -0.1); c.closePath(); });
    for (const [x, y, r] of [[-0.04, -0.27, 0.075], [-0.19, -0.2, 0.055], [0.1, -0.2, 0.055]]) pen.poly(light(look, shell, 0.4), [0, 1, 2, 3, 4, 5].map((k) => polar(r, k * 1.047, x, y)), 0.014);
    pen.limb(near(look, 4, 0.52), [[-0.14, -0.41], [0.04, -0.43]], [0.022, 0.022]);
  },
  (pen, { steel, look, tone }) => { // A tin robot
    pen.box(steel, -0.15, -0.38, 0.3, 0.28, 0.02);
    for (const side of [-1, 1]) {
      pen.box(steel, side * 0.08 - 0.05, -0.11, 0.1, 0.11, 0.01);
      pen.limb(steel, [[side * 0.16, -0.34], [side * 0.26, -0.26], [side * 0.24, -0.38]], [0.03, 0.028, 0.032]);
    }
    pen.box(steel, -0.12, -0.62, 0.24, 0.2, 0.02);
    for (const side of [-1, 1]) {
      pen.ball(look.pale, side * 0.055, -0.53, 0.036, 0.036, 0, 0.014);
      pen.disc(look.ink, side * 0.055, -0.53, 0.015);
    }
    pen.line(look.ink, 0.016, [-0.05, -0.46], [0.05, -0.46]);
    pen.limb(look.ink, [[0, -0.62], [0, -0.7]], [0.01, 0.01]);
    pen.ball(tone(4, 0.52), 0, -0.72, 0.03, 0.03);
    for (const [i, x] of [-0.07, 0, 0.07].entries()) pen.ball(near(look, [4, 45, 140][i], 0.6), x, -0.26, 0.024, 0.024, 0, 0.01);
    pen.stroke(near(look, 45, 0.74), 0.03, (c) => { c.arc(0.3, -0.18, 0.04, 0, TAU); });
  },
  (pen, { white, any, look, tone }) => { // Somebody has already had a slice
    pen.ball(white, 0, -0.03, 0.34, 0.06);
    pen.form(any(0), (c) => { c.moveTo(-0.25, -0.36); c.lineTo(-0.25, -0.08); c.quadraticCurveTo(0, 0, 0.25, -0.08); c.lineTo(0.25, -0.36); c.closePath(); });
    pen.ball(white, 0, -0.36, 0.25, 0.07);
    for (let i = 0; i < 5; i++) pen.ball(white, -0.21 + i * 0.105, -0.31 + Math.sin(i * 0.78) * 0.03, 0.05, 0.06, 0, 0);
    pen.poly(tone(28, 0.6), [[0, -0.36], [0.25, -0.35], [0.25, -0.08], [0.03, -0.05]]);
    pen.line(white, 0.03, [0.02, -0.21], [0.25, -0.22]);
    for (const x of [-0.14, -0.04]) {
      pen.flat(any(1), x - 0.014, -0.52, 0.028, 0.15);
      pen.blob(near(look, 40, 0.76), [[x - 0.022, -0.54], [x, -0.62], [x + 0.022, -0.54]], 0.008);
    }
  },
  (pen, { any, look }) => { // Mask, snorkel and one flipper
    pen.at(0.2, 0, 1, (p) => {
      p.blob(any(0), [[-0.07, 0], [0.07, 0], [0.13, -0.42], [0.05, -0.56], [-0.05, -0.56], [-0.13, -0.42]]);
      for (const x of [-0.05, 0, 0.05]) p.line(light(look, any(0), 0.4), 0.018, [x, -0.2], [x * 1.6, -0.48]);
    }, 0.14);
    pen.limb(any(1), [[-0.36, -0.56], [-0.36, -0.2], [-0.28, -0.1], [-0.2, -0.16]], [0.026, 0.026, 0.026, 0.026]);
    pen.box(look.ink, -0.3, -0.36, 0.4, 0.24, 0.09);
    pen.box(withAlpha(near(look, 200, 0.84), 1), -0.26, -0.32, 0.32, 0.16, 0.06, 0);
    pen.line(look.pale, 0.02, [-0.2, -0.2], [-0.12, -0.29]);
  },
  (pen, { gold, tone, look }) => { // A crown
    const red = tone(350, 0.5);
    pen.blob(red, [[-0.34, -0.02], [-0.32, -0.16], [0, -0.21], [0.32, -0.16], [0.34, -0.02], [0, 0.0]]);
    for (const side of [-1, 1]) pen.ball(near(look, 45, 0.76), side * 0.33, -0.09, 0.03, 0.03);
    pen.poly(gold, [[-0.22, -0.18], [-0.28, -0.48], [-0.13, -0.34], [0, -0.58], [0.13, -0.34], [0.28, -0.48], [0.22, -0.18]]);
    for (const [x, y] of [[-0.28, -0.5], [0, -0.6], [0.28, -0.5]]) pen.ball(look.pale, x, y, 0.034, 0.034);
    for (const [i, x] of [-0.13, 0, 0.13].entries()) pen.ball(near(look, [212, 4, 140][i], 0.46), x, -0.25, 0.034, 0.04, 0, 0.012);
  },
  (pen, { look, white }) => { // A small cloud, still raining
    for (const [x, y, r] of [[-0.18, -0.46, 0.12], [0.02, -0.54, 0.16], [0.2, -0.46, 0.12]]) pen.ball(white, x, y, r, r);
    pen.disc(white, 0.0, -0.44, 0.24, 0.08);
    for (const side of [-1, 1]) pen.arc(look.ink, 0.014, side * 0.06, -0.48, 0.02, 0.2, Math.PI - 0.2);
    for (let i = 0; i < 7; i++) pen.line(near(look, 205, 0.46), 0.02, [-0.2 + i * 0.066, -0.3 + (i % 2) * 0.08], [-0.21 + i * 0.066, -0.23 + (i % 2) * 0.08]);
    pen.disc(near(look, 205, 0.62), 0, -0.02, 0.3, 0.04);
  },
  (pen, { look, tone, white }) => { // An egg that could wait no longer
    pen.blob(tone(35, 0.56), [[-0.32, 0], [-0.34, -0.12], [0, -0.16], [0.34, -0.12], [0.32, 0]]);
    for (let i = 0; i < 9; i++) pen.line(deep(look, tone(35, 0.56), 0.3), 0.018, [-0.3 + i * 0.07, -0.02], [-0.24 + i * 0.068, -0.12]);
    pen.ball(near(look, 48, 0.8), 0, -0.36, 0.15, 0.16);
    pen.facet(near(look, 22, 0.6), [-0.035, -0.37], [0.035, -0.37], [0, -0.32]);
    for (const side of [-1, 1]) pen.disc(look.ink, side * 0.06, -0.4, 0.016);
    pen.poly(white, [[-0.2, -0.3], [-0.12, -0.24], [-0.05, -0.31], [0.02, -0.24], [0.1, -0.31], [0.2, -0.27], [0.18, -0.12], [0, -0.06], [-0.18, -0.12]]);
    pen.poly(white, [[-0.15, -0.46], [-0.08, -0.51], [0, -0.46], [0.08, -0.51], [0.15, -0.46], [0.07, -0.62], [-0.07, -0.62]]);
  },
  (pen, { any, look, tone }) => { // A pile of books and a mouse
    let y = 0;
    for (const [i, [w, h, dx]] of ([[0.62, 0.1, 0], [0.52, 0.08, 0.03], [0.58, 0.11, -0.02], [0.44, 0.08, 0.04]] as const).entries()) {
      pen.box(any(i), dx - w / 2, y - h, w, h, 0.012);
      pen.flat(look.pale, dx + w / 2 - 0.05, y - h + 0.014, 0.05, h - 0.028);
      pen.flat(light(look, any(i), 0.5), dx - w * 0.36, y - h, 0.03, h);
      y -= h;
    }
    const fur = tone(280, 0.6);
    pen.curve(fur, 0.018, [[-0.14, y - 0.04], [-0.26, y - 0.02], [-0.28, y + 0.08]]);
    pen.blob(fur, [[-0.16, y], [-0.12, y - 0.14], [0.06, y - 0.15], [0.2, y - 0.05], [0.18, y]]);
    pen.ball(near(look, 350, 0.66), 0.04, y - 0.15, 0.05, 0.05);
    pen.arc(look.ink, 0.012, 0.12, y - 0.08, 0.016, 0.2, Math.PI - 0.2);
  },
  (pen, { look, tone }) => { // An hourglass
    const wood = tone(25, 0.4);
    pen.form(withAlpha(look.pale, 0.6), (c) => { c.moveTo(-0.16, -0.6); c.bezierCurveTo(-0.16, -0.4, -0.02, -0.38, -0.02, -0.33); c.bezierCurveTo(-0.02, -0.28, -0.16, -0.26, -0.16, -0.06); c.lineTo(0.16, -0.06); c.bezierCurveTo(0.16, -0.26, 0.02, -0.28, 0.02, -0.33); c.bezierCurveTo(0.02, -0.38, 0.16, -0.4, 0.16, -0.6); c.closePath(); });
    const sand = near(look, 45, 0.74);
    pen.facet(sand, [-0.11, -0.46], [0.11, -0.46], [0.01, -0.34], [-0.01, -0.34]);
    pen.blob(sand, [[-0.14, -0.07], [0, -0.2], [0.14, -0.07]], 0);
    pen.line(sand, 0.014, [0, -0.34], [0, -0.12]);
    for (const x of [-0.2, 0.2]) pen.limb(wood, [[x, -0.62], [x, -0.04]], [0.018, 0.018]);
    for (const y of [-0.66, -0.06]) pen.box(wood, -0.25, y, 0.5, 0.06, 0.02);
  },
  (pen, { any, look }) => { // A rocking horse
    const wood = any(0);
    pen.arc(deep(look, any(1), 0.6), 0.07, 0, -0.62, 0.6, 0.27 * Math.PI, 0.73 * Math.PI);
    pen.arc(any(1), 0.044, 0, -0.62, 0.6, 0.27 * Math.PI, 0.73 * Math.PI);
    for (const [x0, x1] of [[-0.14, -0.24], [0.1, 0.2]]) pen.limb(wood, [[x0, -0.26], [x1, -0.08]], [0.036, 0.026]);
    pen.blob(wood, [[-0.2, -0.38], [0.06, -0.36], [0.14, -0.56], [0.24, -0.62], [0.36, -0.48], [0.32, -0.44], [0.22, -0.46], [0.18, -0.24], [-0.18, -0.24]]);
    pen.limb(look.ink, [[-0.19, -0.36], [-0.3, -0.32], [-0.3, -0.18]], [0.03, 0.034, 0.016]);
    pen.limb(look.ink, [[0.17, -0.62], [0.1, -0.5], [0.04, -0.4]], [0.026, 0.03, 0.02]);
    pen.disc(look.ink, 0.25, -0.53, 0.014);
    pen.blob(near(look, 4, 0.52), [[-0.1, -0.4], [0.06, -0.38], [0.04, -0.26], [-0.08, -0.26]]);
  },
  (pen, { any, look }) => { // A kite with a long tail
    pen.at(-0.04, -0.4, 1, (p) => {
      p.poly(any(0), [[0, -0.3], [0.2, 0], [0, 0.3], [-0.2, 0]]);
      p.facet(any(1), [0, -0.29], [0.19, 0], [0, 0]);
      p.facet(any(1), [0, 0.29], [-0.19, 0], [0, 0]);
      p.line(look.ink, 0.012, [0, -0.3], [0, 0.3]);
      p.line(look.ink, 0.012, [-0.2, 0], [0.2, 0]);
    }, 0.35);
    pen.curve(look.ink, 0.014, [[-0.14, -0.12], [0.04, -0.04], [0.2, -0.12], [0.34, -0.04]]);
    for (const [x, y] of [[0.02, -0.05], [0.18, -0.11], [0.32, -0.06]]) for (const side of [-1, 1]) pen.poly(any(2), [[x, y], [x + side * 0.055, y - 0.045], [x + side * 0.055, y + 0.035]], 0.012);
  },
  (pen, { steel, look, any }) => { // Trumpet with a flower in it
    const brass = near(look, 45, 0.72);
    pen.stroke(deep(look, brass, 0.66), 0.08, (c) => c.roundRect(-0.14, -0.3, 0.34, 0.16, 0.08));
    pen.stroke(brass, 0.05, (c) => c.roundRect(-0.14, -0.3, 0.34, 0.16, 0.08));
    pen.limb(brass, [[-0.38, -0.3], [0.14, -0.3], [0.26, -0.3]], [0.02, 0.024, 0.05]);
    pen.blob(brass, [[0.18, -0.34], [0.36, -0.46], [0.38, -0.16], [0.18, -0.26]]);
    pen.box(steel, -0.42, -0.33, 0.06, 0.06, 0.01);
    for (const x of [-0.04, 0.03, 0.1]) pen.box(steel, x - 0.022, -0.42, 0.044, 0.24, 0.01);
    pen.limb(near(look, 140, 0.44), [[0.36, -0.32], [0.42, -0.52]], [0.012, 0.012]);
    for (let i = 0; i < 6; i++) pen.ball(any(0), ...polar(0.045, i * 1.047, 0.42, -0.56), 0.03, 0.03, 0, 0.012);
    pen.disc(look.pale, 0.42, -0.56, 0.022);
    pen.box(near(look, 28, 0.4), -0.26, -0.1, 0.5, 0.1, 0.02);
  },
];

/** Two compartments wide */
const LONG: readonly Thing[] = [
  (pen, { gold, look }) => { // A tuba, asleep
    pen.at(-0.05, -0.02, 1, (p) => {
      const tube = (points: readonly Dot[], widths: readonly number[]) => p.limb(gold, points, widths);
      p.stroke(deep(look, gold, 0.66), 0.13, (c) => c.roundRect(-0.36, -0.52, 0.72, 0.4, 0.18));
      p.stroke(gold, 0.095, (c) => c.roundRect(-0.36, -0.52, 0.72, 0.4, 0.18));
      p.stroke(light(look, gold, 0.5), 0.02, (c) => c.roundRect(-0.38, -0.54, 0.72, 0.4, 0.18));
      tube([[-0.3, -0.12], [0.1, -0.12], [0.4, -0.26], [0.52, -0.34]], [0.05, 0.065, 0.1, 0.15]);
      p.blob(gold, [[0.46, -0.48], [0.68, -0.62], [0.74, -0.3], [0.64, -0.06], [0.5, -0.18]]);
      p.ball(deep(look, gold, 0.42), 0.69, -0.34, 0.06, 0.24, 0.12);
      for (const x of [-0.16, -0.04, 0.08]) {
        p.box(gold, x - 0.035, -0.46, 0.07, 0.28, 0.02);
        p.ball(look.pale, x, -0.48, 0.03, 0.02);
      }
      tube([[-0.36, -0.44], [-0.56, -0.54], [-0.62, -0.46]], [0.026, 0.022, 0.02]);
      p.ball(gold, -0.64, -0.44, 0.03, 0.05, 0.5);
    });
  },
  (pen, { tone, look, white }) => { // The stuffed pike
    const wood = near(look, 25, 0.38);
    pen.blob(wood, [[-0.72, -0.4], [-0.6, -0.62], [0, -0.7], [0.6, -0.62], [0.72, -0.4], [0.6, -0.16], [0, -0.08], [-0.6, -0.16]]);
    const fish = tone(140, 0.52);
    pen.poly(fish, [[-0.44, -0.4], [-0.64, -0.56], [-0.58, -0.4], [-0.64, -0.24]]);
    pen.poly(fish, [[-0.3, -0.48], [-0.24, -0.6], [-0.08, -0.52]]);
    pen.blob(fish, [[-0.46, -0.4], [-0.2, -0.5], [0.2, -0.53], [0.42, -0.45], [0.66, -0.42], [0.62, -0.38], [0.44, -0.36], [0.62, -0.32], [0.38, -0.27], [0.1, -0.24], [-0.2, -0.3]]);
    pen.blob(light(look, fish, 0.6), [[-0.4, -0.38], [0.1, -0.32], [0.36, -0.31], [0.1, -0.25], [-0.2, -0.3]], 0);
    for (let i = 0; i < 9; i++) pen.disc(light(look, fish, 0.45), -0.3 + i * 0.065, -0.43 + (i % 2) * 0.05, 0.016, 0.011);
    for (let i = 0; i < 5; i++) pen.facet(white, [0.46 + i * 0.035, -0.4], [0.48 + i * 0.035, -0.4], [0.47 + i * 0.035, -0.365]);
    pen.ball(white, 0.36, -0.44, 0.034, 0.034, 0, 0.012);
    pen.disc(look.ink, 0.368, -0.44, 0.017);
    pen.arc(deep(look, fish, 0.4), 0.018, 0.22, -0.38, 0.1, -1, 1);
  },
  (pen, { look, tone, white }) => { // A ship in a bottle
    pen.box(near(look, 25, 0.4), -0.5, -0.08, 0.14, 0.08, 0.01);
    pen.box(near(look, 25, 0.4), 0.26, -0.08, 0.14, 0.08, 0.01);
    const glass = (c: Ctx) => { c.moveTo(-0.6, -0.12); c.quadraticCurveTo(-0.7, -0.34, -0.6, -0.56); c.lineTo(0.3, -0.56); c.quadraticCurveTo(0.44, -0.52, 0.5, -0.42); c.lineTo(0.7, -0.42); c.lineTo(0.7, -0.26); c.lineTo(0.5, -0.26); c.quadraticCurveTo(0.44, -0.14, 0.3, -0.12); c.closePath(); };
    pen.form(withAlpha(near(look, 190, 0.84), 0.6), glass);
    pen.clip(glass, () => pen.blob(near(look, 212, 0.46), [[-0.7, -0.22], [-0.4, -0.25], [-0.2, -0.21], [0, -0.25], [0.2, -0.21], [0.5, -0.24], [0.5, -0.05], [-0.7, -0.05]], 0));
    pen.poly(tone(20, 0.42), [[-0.4, -0.3], [0.16, -0.3], [0.08, -0.2], [-0.32, -0.2]]);
    for (const [x, h] of [[-0.24, 0.17], [-0.08, 0.22], [0.06, 0.15]]) {
      pen.line(look.ink, 0.014, [x, -0.3], [x, -0.32 - h]);
      pen.blob(white, [[x - 0.05, -0.31 - h], [x + 0.06, -0.3 - h], [x + 0.09, -0.3 - h * 0.4], [x + 0.06, -0.33], [x - 0.05, -0.33]], 0.012);
    }
    pen.box(tone(30, 0.6), 0.68, -0.4, 0.09, 0.12, 0.02);
    pen.curve(look.pale, 0.024, [[-0.56, -0.48], [-0.2, -0.51], [0.2, -0.5]]);
  },
  (pen, { tone, look, any, chaos }) => { // The cat has found a very long scarf
    const wool = any(0);
    for (const [y, x0, x1] of [[-0.05, -0.62, 0.62], [-0.14, 0.58, -0.56]] as const) pen.limb(wool, [[x0, y], [(x0 + x1) / 2, y - 0.02], [x1, y]], [0.05, 0.055, 0.05]);
    pen.limb(wool, [[-0.56, -0.14], [-0.62, 0.02], [-0.6, 0.12 + chaos * 0.12]], [0.05, 0.05, 0.055]);
    for (let i = 0; i < 8; i++) pen.line(light(look, wool, 0.55), 0.03, [-0.48 + i * 0.14, -0.1], [-0.48 + i * 0.14, 0]);
    catLoaf(pen, tone(28, 0.6), 0.06, -0.18, 0.86);
  },
  (pen, { look, any, white }) => { // Hats, all in a row
    for (const [i, x] of [-0.62, -0.2, 0.22, 0.64].entries()) {
      const block = near(look, 28, 0.6);
      pen.limb(block, [[x, 0], [x, -0.2]], [0.024, 0.024]);
      pen.ball(block, x, 0, 0.09, 0.024);
      pen.ball(block, x, -0.28, 0.1, 0.11);
      HATS[(i + 1) % 3](pen, any(i), distinct(any(i), [white, any(i + 1), look.ink], 80), x, -0.31, [0.42, 0.34, 0.46, 0.4][i], [0.06, -0.05, 0, 0.08][i]);
    }
  },
  (pen, { any, look, gold }) => { // An accordion, stretched
    const color = any(0);
    for (let i = 0; i < 9; i++) pen.poly(i % 2 ? look.pale : deep(look, color, 0.3), [[-0.34 + i * 0.076, -0.5 + Math.sin(i * 0.39) * 0.05], [-0.26 + i * 0.076, -0.5 + Math.sin(i * 0.39 + 0.39) * 0.05], [-0.26 + i * 0.076, -0.06], [-0.34 + i * 0.076, -0.06]], 0.014);
    for (const side of [-1, 1]) {
      pen.box(color, side < 0 ? -0.56 : 0.34, -0.56, 0.22, 0.54, 0.05);
      for (let i = 0; i < 6; i++) if (side < 0) pen.box(i % 2 ? look.ink : look.pale, -0.55, -0.5 + i * 0.075, 0.1, 0.06, 0.008, 0.01);
      else for (const k of [0, 1]) pen.ball(gold, 0.41 + k * 0.08, -0.48 + i * 0.075, 0.022, 0.022, 0, 0.01);
    }
  },
];

/** Two compartments high; nobody in it */
const TALL: readonly Thing[] = [
  (pen, { white, look, any }) => { // A wedding dress
    const cloth = distinct(any(0), [white], 20);
    pen.limb(near(look, 28, 0.42), [[0, 0], [0, -0.5]], [0.026, 0.026]);
    pen.form(cloth, (c) => { c.moveTo(-0.09, -0.86); c.bezierCurveTo(-0.16, -0.6, -0.4, -0.3, -0.42, -0.05); c.quadraticCurveTo(-0.2, 0.03, 0, -0.03); c.quadraticCurveTo(0.2, 0.04, 0.42, -0.04); c.bezierCurveTo(0.4, -0.3, 0.16, -0.6, 0.09, -0.86); c.closePath(); });
    for (const x of [-0.24, -0.08, 0.1, 0.26]) pen.curve(lerpColor(cloth, look.ink, 0.16), 0.016, [[x * 0.3, -0.8], [x * 0.8, -0.44], [x * 1.2, -0.05]]);
    for (let i = 0; i < 7; i++) pen.ball(cloth, -0.36 + i * 0.12, -0.05 + (i % 2) * 0.02, 0.065, 0.045, 0, 0.012);
    pen.blob(cloth, [[-0.14, -1.14], [-0.06, -1.1], [0.06, -1.1], [0.14, -1.14], [0.13, -0.98], [0.09, -0.85], [-0.09, -0.85], [-0.13, -0.98]]);
    for (const side of [-1, 1]) pen.ball(cloth, side * 0.17, -1.1, 0.075, 0.09, side * 0.3);
    pen.limb(near(look, 28, 0.6), [[0, -1.12], [0, -1.22]], [0.045, 0.036]);
    pen.ball(near(look, 28, 0.42), 0, -1.27, 0.05, 0.045);
    pen.form(withAlpha(look.pale, 0.55), (c) => { c.moveTo(0, -1.36); c.bezierCurveTo(-0.3, -1.3, -0.44, -0.8, -0.46, -0.24); c.bezierCurveTo(-0.3, -0.5, -0.2, -0.9, 0, -1.24); c.bezierCurveTo(0.2, -0.9, 0.3, -0.5, 0.46, -0.24); c.bezierCurveTo(0.44, -0.8, 0.3, -1.3, 0, -1.36); }, 0.01);
    for (const x of [-0.08, 0, 0.08]) pen.ball(near(look, 350, 0.62), x, -1.34 - (x ? 0 : 0.02), 0.034, 0.034, 0, 0.01);
    pen.ball(near(look, 4, 0.52), 0, -0.86, 0.034, 0.03);
  },
  (pen, { any, look, tone }) => { // Coats that nobody came back for
    const wood = tone(25, 0.38);
    pen.limb(wood, [[0, 0], [0, -1.5]], [0.034, 0.03]);
    for (const side of [-1, 1]) {
      pen.limb(wood, [[0, -0.08], [side * 0.26, 0]], [0.026, 0.022]);
      pen.limb(wood, [[0, -1.34], [side * 0.2, -1.44], [side * 0.26, -1.54]], [0.022, 0.02, 0.018]);
      const coat = any(side + 1);
      pen.blob(coat, [[side * 0.14, -1.36], [side * 0.3, -1.3], [side * 0.4, -0.96], [side * 0.42, -0.5], [side * 0.1, -0.5], [side * 0.06, -1.0]]);
      pen.limb(coat, [[side * 0.32, -1.22], [side * 0.43, -0.94], [side * 0.42, -0.72]], [0.05, 0.05, 0.048]);
      for (const y of [-1.1, -0.92, -0.74]) pen.disc(look.pale, side * 0.15, y, 0.02);
    }
    hatTop(pen, any(1), look.pale, 0.24, -1.5, 0.4, 0.2);
    umbrella(pen, any(3), -0.06, -0.06, 0.7, 0.08);
  },
  (pen, { look, gold, white, tone }) => { // A clock that has stopped
    const wood = tone(20, 0.4);
    pen.box(wood, -0.28, -0.24, 0.56, 0.24, 0.02);
    pen.box(wood, -0.2, -1.04, 0.4, 0.82, 0.01);
    pen.box(wood, -0.28, -1.5, 0.56, 0.5, 0.03);
    pen.form(wood, (c) => { c.moveTo(-0.3, -1.5); c.quadraticCurveTo(-0.1, -1.52, 0, -1.68); c.quadraticCurveTo(0.1, -1.52, 0.3, -1.5); c.closePath(); });
    pen.ball(white, 0, -1.26, 0.19, 0.19);
    for (let i = 0; i < 12; i++) pen.line(look.ink, i % 3 ? 0.012 : 0.024, polar(0.145, (i / 12) * TAU, 0, -1.26), polar(0.17, (i / 12) * TAU, 0, -1.26));
    pen.line(look.ink, 0.024, [0, -1.26], [0.05, -1.35]);
    pen.line(look.ink, 0.016, [0, -1.26], [-0.11, -1.22]);
    pen.box(deep(look, wood, 0.6), -0.13, -0.96, 0.26, 0.64, 0.03, 0.01);
    pen.line(gold, 0.018, [0, -0.94], [0.05, -0.54]);
    pen.ball(gold, 0.055, -0.5, 0.075, 0.075);
  },
  (pen, { steel, look, any, gold }) => { // A suit of armour with a shopping bag
    for (const side of [-1, 1]) {
      pen.limb(steel, [[side * 0.1, -0.68], [side * 0.11, -0.36], [side * 0.11, -0.06]], [0.08, 0.066, 0.06]);
      pen.ball(steel, side * 0.11, -0.38, 0.075, 0.06);
      pen.blob(steel, [[side * 0.04, 0], [side * 0.05, -0.08], [side * 0.2, -0.08], [side * 0.26, 0]]);
      pen.limb(steel, [[side * 0.2, -1.14], [side * 0.3, -0.9], [side * 0.28, -0.7]], [0.064, 0.056, 0.05]);
      pen.ball(steel, side * 0.21, -1.16, 0.1, 0.085);
    }
    pen.blob(steel, [[-0.2, -1.2], [0, -1.26], [0.2, -1.2], [0.19, -0.9], [0.14, -0.66], [-0.14, -0.66], [-0.19, -0.9]]);
    pen.line(deep(look, steel, 0.4), 0.018, [0, -1.22], [0, -0.68]);
    pen.blob(any(1), [[0.02, -1.58], [0.0, -1.76], [0.22, -1.72], [0.32, -1.5], [0.16, -1.58]]);
    pen.blob(steel, [[-0.15, -1.26], [-0.17, -1.46], [0, -1.6], [0.17, -1.46], [0.15, -1.26], [0, -1.22]]);
    pen.box(look.ink, -0.12, -1.46, 0.24, 0.05, 0.01, 0);
    for (const x of [-0.06, 0, 0.06]) pen.line(look.ink, 0.014, [x, -1.36], [x, -1.29]);
    pen.arc(gold, 0.02, 0.29, -0.62, 0.07, Math.PI, 0);
    pen.poly(any(0), [[0.17, -0.62], [0.41, -0.62], [0.39, -0.34], [0.19, -0.34]]);
    for (const x of [0.22, 0.3, 0.37]) pen.line(light(look, any(0), 0.5), 0.016, [x, -0.6], [x, -0.36]);
  },
  (pen, { gold, look }) => { // A harp
    const points: readonly Dot[] = [[-0.3, -0.06], [-0.3, -1.42], [-0.12, -1.5], [0.06, -1.3], [0.3, -1.34], [0.34, -1.22]];
    for (let i = 0; i < 9; i++) {
      const t = i / 8;
      pen.line(look.pale, 0.01, [mix(-0.24, 0.3, t), mix(-1.38, -1.2, t)], [mix(-0.24, 0.24, t), mix(-0.14, -0.86, t)]);
    }
    pen.limb(gold, [[-0.3, -0.06], [0.0, -0.4], [0.34, -1.2]], [0.075, 0.06, 0.04]);
    pen.limb(gold, points, [0.045, 0.045, 0.05, 0.04, 0.045, 0.04]);
    pen.ball(gold, -0.3, -1.46, 0.08, 0.08);
    pen.box(gold, -0.42, -0.08, 0.44, 0.08, 0.02);
    for (const y of [-0.3, -0.6, -0.9, -1.2]) pen.line(light(look, gold, 0.6), 0.02, [-0.33, y], [-0.28, y - 0.06]);
  },
];

// ── People who look for something ─────────

const visitor = ({ look, rand, back }: Kit, change: Partial<Wear> = {}): Wear => ({ ...wearOf(look, rand, back), child: false, ...change });
const tear = (pen: Pen, x: number, y: number, r: number) => pen.form(near(pen.look, 205, 0.66), (c) => { c.moveTo(x, y - r * 2); c.quadraticCurveTo(x + r * 1.1, y - r * 0.4, x + r, y); c.arc(x, y, r, 0, Math.PI); c.quadraticCurveTo(x - r * 1.1, y - r * 0.4, x, y - r * 2); }, 0.008);
/** The people of this room are taller than its compartments. */
const LARGE = 1.62;
const person = (pen: Pen, wear: Wear, pose: Partial<Pose>, extra: Extras, x = 0, y = 0, size = LARGE) => pen.at(x, y, size, (p) => drawPerson(p, wear, posed(pose), extra), 0, false, 0.018);

const TALL_PEOPLE: readonly Thing[] = [
  (pen, kit) => { // Searches with a lantern
    const { look, gold, any } = kit;
    suitcase(pen, any(1), 0.24, 0, 0.36, 0.3);
    pen.disc(withAlpha(near(look, 48, 0.9), 0.4), 0.3, -1.1, 0.34);
    person(pen, visitor(kit, { cut: 'coat', specs: true }), { hands: [[-0.16, -0.5], [0.2, -0.78]], face: 0.6, arms: [1, -1], nod: 0.08 }, { mood: 'open', held: [null, (h) => {
      h.line(look.ink, 0.012, [0, 0], [0, 0.05]);
      h.box(near(look, 48, 0.88), -0.045, 0.07, 0.09, 0.11, 0.01);
      h.box(gold, -0.055, 0.045, 0.11, 0.03, 0.01);
      h.box(gold, -0.055, 0.17, 0.11, 0.03, 0.01);
    }] }, -0.12);
  },
  (pen, kit) => { // Found! And weeps with joy
    const { any, tone } = kit;
    person(pen, visitor(kit, { cut: 'dress', specs: false, beard: 0 }), { hands: [[0.08, -0.56], [-0.07, -0.6]], face: 0.1, arms: [-1, 1], nod: 0.16 }, { mood: 'laugh', lap: (p) => teddy(p, tone(30, 0.56), 0.0, -0.42, 0.34, any(1)) });
    for (const [x, y, r] of [[-0.26, -1.36, 0.036], [-0.34, -1.18, 0.03], [0.26, -1.34, 0.036], [0.36, -1.14, 0.03]]) tear(pen, x, y, r);
  },
  (pen, kit) => { // Has tried on every hat
    const { any, look, white } = kit;
    person(pen, visitor(kit, { cut: 'trousers' }), { hands: [[-0.15, -0.46], [0.19, -0.92]], face: 0, arms: [1, 1] }, { mood: 'calm' }, 0, 0, 1.2);
    for (let i = 0; i < 5; i++) HATS[(i + Math.floor(kit.own[3] * 3)) % 3](pen, any(i), distinct(any(i), [white, any(i + 1), look.ink], 80), Math.sin(i * 1.3) * 0.03, -1.17 - i * 0.115, 0.42 - i * 0.03, Math.sin(i * 2.1) * 0.12);
  },
  (pen, kit) => { // Only the legs are left
    const { look, any, tone, own } = kit;
    const wear = visitor(kit);
    for (const side of [-1, 1]) {
      const knee: Dot = [side * 0.12, -0.92];
      const foot: Dot = [side * 0.12 + 0.16 * (own[3] < 0.5 ? side : -side), -1.24];
      pen.limb(wear.low, [[side * 0.09, -0.5], knee, between(knee, foot, 0.5)], [0.095, 0.08, 0.07]);
      pen.limb(look.pale, [between(knee, foot, 0.45), foot], [0.05, 0.046]);
      for (const t of [0.6, 0.8]) pen.disc(any(2), ...between(knee, foot, t), 0.045, 0.02, -0.6 * side);
      pen.blob(wear.shoe, [[foot[0] - 0.07, foot[1] + 0.02], [foot[0] - 0.05, foot[1] - 0.09], [foot[0] + 0.06, foot[1] - 0.09], [foot[0] + side * 0.17, foot[1] - 0.07], [foot[0] + side * 0.17, foot[1] + 0.01]]);
    }
    const wood = tone(30, 0.56);
    pen.box(wood, -0.38, -0.52, 0.76, 0.52, 0.02);
    for (const y of [-0.35, -0.18]) pen.line(deep(look, wood, 0.4), 0.018, [-0.37, y], [0.37, y]);
    for (const x of [-0.3, 0.3]) pen.box(light(look, wood, 0.25), x - 0.05, -0.54, 0.1, 0.55, 0.01, 0.012);
    pen.ball(any(0), -0.28, -1.0, 0.07, 0.07);
    pen.limb(any(1), [[0.26, -0.56], [0.42, -0.48], [0.45, -0.3]], [0.04, 0.045, 0.05]);
  },
  (pen, kit) => { // Fell asleep, the balloon did not
    const { any, look, own } = kit;
    const red = any(0);
    pen.curve(look.ink, 0.012, [[0.14, -0.5], [0.24, -0.8], [0.14, -1.12]]);
    pen.ball(red, 0.13, -1.34, 0.21, 0.25);
    pen.facet(red, [0.1, -1.06], [0.17, -1.06], [0.135, -1.11]);
    pen.disc(light(look, red, 0.6), 0.06, -1.44, 0.04, 0.06, 0.4);
    suitcase(pen, any(1), -0.04, 0, 0.62, 0.28);
    const wear = visitor(kit, { child: true, cut: 'trousers', beard: 0, specs: false, style: own[4] < 0.5 ? 3 : 0 });
    person(pen, wear, { hip: [0, -0.27], neck: [-0.02, -0.57], hands: [[-0.02, -0.33], [0.12, -0.32]], feet: [[0.02, -0.02], [0.14, -0.02]], face: 0.2, nod: 0.36, arms: [1, 1], legs: [-1, -1] }, { mood: 'closed' }, -0.08, -0.06, 1.24);
  },
  (pen, kit) => { // The detective
    const { look, gold } = kit;
    const wear = visitor(kit, { cut: 'coat', cloth: 0, style: 0, beard: 1 });
    person(pen, wear, { hands: [[-0.13, -0.5], [0.23, -0.82]], face: 0.65, arms: [1, 1], neck: [0.02, -0.77] }, { mood: 'calm', hat: (h) => {
      const cloth = distinct(wear.hair, [near(look, 30, 0.56), look.pale], 70);
      h.blob(cloth, [[-1.05, -0.36], [-0.86, -1.1], [0, -1.38], [0.86, -1.1], [1.05, -0.36], [0, -0.52]]);
      for (const side of [-1, 1]) h.blob(cloth, [[side * 0.9, -0.46], [side * 1.5, -0.3], [side * 1.36, -0.16], [side * 0.8, -0.32]]);
      for (const x of [-0.5, 0, 0.5]) h.curve(deep(look, cloth, 0.3), 0.06, [[x * 0.4, -1.3], [x, -0.9], [x * 1.1, -0.5]]);
    }, held: [null, (h) => {
      h.limb(look.ink, [[0, 0], [0.03, -0.07]], [0.015, 0.013]);
      h.form(withAlpha(near(look, 200, 0.86), 0.7), (c) => c.arc(0.07, -0.16, 0.095, 0, TAU), 0.036, gold);
      h.ball(look.pale, 0.07, -0.16, 0.052, 0.04, 0, 0.01);
      h.disc(look.ink, 0.07, -0.16, 0.026);
    }] }, -0.1);
  },
  (pen, kit) => { // Two shoes, not a pair
    const { any, look } = kit;
    const shoe = (p: Pen, color: string) => {
      p.form(color, (c) => { c.moveTo(-0.07, 0.02); c.lineTo(-0.065, -0.07); c.lineTo(0.0, -0.06); c.quadraticCurveTo(0.04, -0.03, 0.1, -0.03); c.quadraticCurveTo(0.13, 0.02, 0.09, 0.02); c.closePath(); });
      p.line(look.pale, 0.012, [-0.05, -0.03], [0.0, -0.03]);
    };
    person(pen, visitor(kit, { cut: 'skirt', style: 1, beard: 0 }), { hands: [[-0.17, -0.6], [0.17, -0.62]], face: 0, arms: [1, -1], nod: 0.12 }, { mood: 'sour', held: [(h) => shoe(h, any(0)), (h) => shoe(h, any(2))] });
    pen.at(0.3, 0, 1.7, (p) => shoe(p, any(1)));
  },
  (pen, kit) => { // Plays it at once
    const { tone, look } = kit;
    const wear = visitor(kit, { cut: 'trousers', cloth: 3 });
    person(pen, wear, { hip: [0, -0.48], neck: [-0.02, -0.79], hands: [[0.2, -0.76], [0.12, -0.84]], feet: [[-0.12, 0], [0.2, -0.12]], face: 0.5, arms: [-1, 1], legs: [-1, -1], nod: 0.14 }, { mood: 'closed', lap: (p) => p.at(0.09, -0.76, 1, (v) => {
      const wood = distinct(wear.top, [tone(22, 0.46), look.pale], 70);
      v.blob(wood, [[-0.08, 0.02], [-0.07, -0.05], [0, -0.035], [0.05, -0.055], [0.09, 0], [0.05, 0.055], [0, 0.035], [-0.07, 0.06]]);
      v.limb(look.ink, [[0.04, 0], [0.2, 0]], [0.01, 0.009]);
    }, 0.06), held: [null, (h) => {
      h.line(tone(28, 0.44), 0.016, [-0.02, 0.02], [0.14, 0.2]);
    }] });
    for (const [x, y] of [[-0.32, -1.4], [0.36, -1.52]]) {
      const note = distinct(kit.back, [look.ink, look.pale], 90);
      pen.disc(note, x, y, 0.045, 0.034, -0.4);
      pen.curve(note, 0.018, [[x + 0.04, y - 0.01], [x + 0.04, y - 0.17], [x + 0.11, y - 0.13]]);
    }
  },
];

/** Two compartments wide and high */
const WIDE_PEOPLE: readonly Thing[] = [
  (pen, kit) => { // The clerk finds a door behind the hats
    const { look, any, white, gold, tone } = kit;
    const wood = distinct(kit.back, [tone(140, 0.42), tone(4, 0.46), look.pale], 60);
    // A lit passage with a stair and a moon
    pen.box(wood, 0.02, -1.5, 0.74, 1.5, 0.02);
    const shine = near(look, 48, 0.88);
    pen.box(shine, 0.09, -1.42, 0.6, 1.42, 0.01, 0.012);
    pen.poly(withAlpha(shine, 0.4), [[0.09, -1.42], [0.09, 0], [-0.84, 0], [-0.5, -0.9]], 0);
    const night = near(look, 215, 0.3);
    pen.clip((c) => c.rect(0.1, -1.41, 0.58, 1.4), () => {
      pen.flat(night, 0.1, -1.41, 0.58, 0.86);
      pen.disc(shine, 0.5, -1.18, 0.11);
      pen.disc(night, 0.46, -1.21, 0.09);
      for (const [x, y] of [[0.2, -1.28], [0.32, -1.06], [0.6, -0.94], [0.24, -0.86]]) pen.disc(white, x, y, 0.014);
      for (let i = 0; i < 5; i++) pen.box(lerpColor(shine, look.ink, 0.12 + i * 0.09), 0.1 + i * 0.05, -0.13 - i * 0.11, 0.6, 0.13, 0, 0.01);
    });
    pen.poly(wood, [[0.69, -1.44], [0.92, -1.56], [0.92, 0.04], [0.69, 0]]);
    pen.ball(gold, 0.86, -0.72, 0.034);
    // The hats that hid it hang on a rail that he pushes aside
    pen.limb(near(look, 28, 0.42), [[-0.9, -1.58], [0.9, -1.58]], [0.024, 0.024]);
    for (const [i, x] of [-0.74, -0.44, -0.12].entries()) {
      pen.line(look.ink, 0.014, [x, -1.58], [x, -1.4]);
      HATS[(i + 1) % 3](pen, any(i), distinct(any(i), [white, look.ink], 80), x, -1.3, 0.44, (i - 1) * 0.2);
    }
    person(pen, visitor(kit, { cut: 'trousers', cloth: 3, beard: 1, specs: true }), { hands: [[-0.17, -0.68], [0.24, -0.7]], face: 0.75, arms: [1, -1], neck: [-0.03, -0.79] }, { mood: 'open' }, -0.34, 0, 1.42);
    HATS[0](pen, any(3), any(1), -0.74, 0, 0.42, 0.1);
  },
  (pen, kit) => { // Both know this umbrella
    const { any } = kit;
    umbrella(pen, any(0), 0, -1.0, 1.1, 0.12, true);
    person(pen, visitor(kit, { cut: 'trousers' }), { hip: [-0.08, -0.45], neck: [-0.13, -0.76], hands: [[0.12, -0.62], [0.14, -0.58]], face: 0.7, arms: [-1, -1], feet: [[-0.1, 0], [0.1, 0]] }, { mood: 'sour' }, -0.4, 0, 1.4);
    const other = visitor(kit, { cut: 'dress', style: 2, beard: 0 });
    pen.at(0.4, 0, 1.4, (p) => drawPerson(p, other, posed({ hip: [-0.08, -0.45], neck: [-0.13, -0.76], hands: [[0.12, -0.62], [0.14, -0.58]], face: 0.7, arms: [-1, -1], feet: [[-0.1, 0], [0.1, 0]] }), { mood: 'sour' }), 0, true, 0.018);
  },
  (pen, kit) => { // It was as big as this!
    const { look, any, white, gold, tone } = kit;
    const bubble = distinct(kit.back, [white], 30);
    pen.blob(bubble, [[-0.72, -1.36], [-0.5, -1.62], [0, -1.68], [0.5, -1.62], [0.72, -1.36], [0.5, -1.14], [0, -1.08], [-0.5, -1.14]]);
    pen.poly(bubble, [[-0.4, -1.16], [-0.24, -1.12], [-0.36, -0.98]]);
    pen.flat(bubble, -0.42, -1.24, 0.22, 0.1);
    const fish = near(look, 212, 0.5);
    pen.poly(fish, [[-0.34, -1.38], [-0.56, -1.52], [-0.5, -1.37], [-0.56, -1.24]], 0.014);
    pen.blob(fish, [[-0.38, -1.38], [0, -1.54], [0.4, -1.46], [0.54, -1.36], [0.36, -1.26], [0, -1.22]], 0.014);
    pen.disc(white, 0.4, -1.4, 0.03);
    pen.disc(look.ink, 0.41, -1.4, 0.015);
    person(pen, visitor(kit, { cut: 'coat' }), { hands: [[-0.3, -0.66], [0.32, -0.66]], face: 0.4, arms: [1, -1] }, { mood: 'open' }, -0.44, 0, 1.12);
    person(pen, visitor(kit, { specs: true, cloth: 3 }), { hands: [[-0.17, -0.55], [0.12, -0.55]], face: -0.6, arms: [1, -1] }, { mood: 'calm' }, 0.42, 0, 1.12);
    const wood = tone(20, 0.42);
    pen.box(wood, 0.02, -0.52, 0.86, 0.52, 0.02);
    pen.box(light(look, wood, 0.24), -0.03, -0.58, 0.96, 0.07, 0.02);
    for (const x of [0.12, 0.48]) pen.box(light(look, wood, 0.12), x, -0.42, 0.3, 0.32, 0.02, 0.014);
    pen.form(gold, (c) => { c.arc(0.16, -0.59, 0.075, Math.PI, 0); c.closePath(); });
    pen.ball(gold, 0.16, -0.68, 0.018);
    hatRound(pen, any(1), look.pale, 0.72, -0.59, 0.3);
  },
  (pen, kit) => { // On the ladder, and too late
    const { look, tone, any } = kit;
    const wood = tone(35, 0.62);
    for (const side of [-1, 1]) pen.limb(wood, [[0.3 + side * 0.2, 0], [0.12 + side * 0.17, -1.66]], [0.026, 0.024]);
    for (let i = 0; i < 6; i++) pen.limb(wood, [[0.3 - i * 0.03 - 0.19, -0.18 - i * 0.26], [0.3 - i * 0.03 + 0.19, -0.18 - i * 0.26]], [0.02, 0.02]);
    person(pen, visitor(kit, { cut: 'trousers', specs: false }), { hands: [[-0.26, -0.98], [0.1, -0.68]], feet: [[-0.05, 0], [0.09, -0.16]], face: -0.6, arms: [-1, -1], legs: [1, 1] }, { mood: 'open' }, 0.2, -0.44, 1.12);
    HATS[2](pen, any(0), any(1), -0.42, -1.22, 0.44, 0.5);
    teddy(pen, tone(30, 0.56), -0.62, -0.66, 0.42, any(1));
    umbrella(pen, any(2), -0.24, -0.5, 0.56, 1.1);
    for (const [x, y] of [[-0.42, -1.44], [-0.66, -1.12], [-0.5, -1.0], [-0.12, -0.92]]) pen.line(distinct(kit.back, [look.pale, look.ink], 80), 0.018, [x, y], [x + 0.02, y - 0.12]);
    pen.ball(any(3), -0.7, -0.09, 0.1, 0.09);
    suitcase(pen, any(1), -0.4, 0, 0.4, 0.26);
  },
  (pen, kit) => { // The dress fits, so they dance
    const { white, look, any } = kit;
    const bride = visitor(kit, { cut: 'dress', top: white, low: white, cloth: 0, trim: lerpColor(white, look.ink, 0.14), beard: 0, specs: false });
    person(pen, visitor(kit, { cut: 'trousers', cloth: 3, style: 7 }), { hands: [[0.12, -0.6], [0.3, -0.76]], face: 0.6, arms: [-1, 1], feet: [[-0.12, 0], [0.09, 0]], neck: [0.03, -0.79] }, { mood: 'laugh' }, -0.3, 0, 1.4);
    pen.form(withAlpha(look.pale, 0.6), (c) => { c.moveTo(0.36, -1.28); c.bezierCurveTo(0.66, -1.1, 0.8, -0.5, 0.88, -0.14); c.quadraticCurveTo(0.6, -0.2, 0.44, -0.6); c.closePath(); }, 0.012);
    pen.at(0.34, 0, 1.36, (p) => drawPerson(p, bride, posed({ hands: [[0.12, -0.62], [0.28, -0.78]], face: 0.6, arms: [-1, 1], feet: [[-0.16, -0.05], [0.05, 0]], neck: [-0.04, -0.79] }), { mood: 'closed', hat: (h) => {
      for (const x of [-0.6, -0.2, 0.2, 0.6]) h.ball(near(look, 350, 0.62), x, -0.92 - (Math.abs(x) < 0.4 ? 0.14 : 0), 0.24, 0.24);
    } }), 0, true, 0.018);
    for (const [x, y, k] of [[-0.74, -1.3, 0], [-0.62, -1.52, 1], [0.0, -1.6, 2], [0.7, -1.46, 0], [0.84, -1.2, 1]]) pen.facet(any(k), [x, y], [x + 0.06, y + 0.02], [x + 0.03, y + 0.07]);
  },
];

/** A label on a string; its small picture says what is missed: heart, shoe, fish, star, umbrella, key, moon, cup */
function drawTag(pen: Pen, x: number, y: number, long: number, turn: number, kind: number, color: string) {
  const { look } = pen;
  const paper = lerpColor(look.pale, '#ffffff', 0.25);
  pen.line(look.ink, 0.012, [x, y], [x + Math.sin(-turn) * long, y + Math.cos(turn) * long]);
  pen.at(x, y, 1, (p) => {
    p.poly(paper, [[-0.045, long], [0.045, long], [0.085, long + 0.05], [0.085, long + 0.24], [-0.085, long + 0.24], [-0.085, long + 0.05]], 0.014);
    p.disc(look.ink, 0, long + 0.035, 0.013);
    p.at(0, long + 0.145, 0.062, (q) => {
      if (kind === 0) q.blob(color, [[0, 0.85], [-0.95, -0.1], [-0.6, -0.8], [0, -0.4], [0.6, -0.8], [0.95, -0.1]], 0);
      if (kind === 1) q.form(color, (c) => { c.moveTo(-0.9, 0.5); c.lineTo(-0.8, -0.6); c.lineTo(0, -0.5); c.quadraticCurveTo(0.3, 0, 1, 0.1); c.lineTo(1, 0.5); c.closePath(); }, 0);
      if (kind === 2) {
        q.disc(color, 0.15, 0, 0.75, 0.45);
        q.facet(color, [-0.4, 0], [-1, -0.5], [-1, 0.5]);
        q.disc(paper, 0.5, -0.1, 0.1);
      }
      if (kind === 3) q.poly(color, Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.42 : 1, (i / 10) * TAU - Math.PI / 2)), 0);
      if (kind === 4) {
        q.form(color, (c) => { c.arc(0, 0.05, 0.95, Math.PI, 0); c.closePath(); }, 0);
        q.line(color, 0.16, [0, 0], [0, 0.85]);
      }
      if (kind === 5) {
        q.stroke(color, 0.24, (c) => c.arc(-0.5, 0, 0.35, 0, TAU));
        q.line(color, 0.24, [-0.1, 0], [0.9, 0]);
        q.line(color, 0.2, [0.7, 0], [0.7, 0.4]);
      }
      if (kind === 6) {
        q.disc(color, 0, 0, 0.9);
        q.disc(paper, 0.4, -0.2, 0.75);
      }
      if (kind === 7) {
        q.poly(color, [[-0.8, -0.6], [0.5, -0.6], [0.3, 0.7], [-0.6, 0.7]], 0);
        q.arc(color, 0.18, 0.55, -0.05, 0.35, -1.4, 1.5);
      }
    });
  }, turn);
}

/** Four ways to divide a block of four by three: left, top, width, height */
const BLOCKS: readonly (readonly (readonly [number, number, number, number])[])[] = [
  [[0, 0, 2, 2], [2, 0, 1, 1], [3, 0, 1, 2], [2, 1, 1, 1], [0, 2, 1, 1], [1, 2, 2, 1], [3, 2, 1, 1]],
  [[0, 0, 1, 2], [1, 0, 2, 1], [3, 0, 1, 1], [1, 1, 1, 1], [2, 1, 1, 2], [3, 1, 1, 1], [0, 2, 1, 1], [1, 2, 1, 1], [3, 2, 1, 1]],
  [[0, 0, 1, 1], [1, 0, 1, 1], [2, 0, 2, 2], [0, 1, 1, 2], [1, 1, 1, 1], [1, 2, 1, 1], [2, 2, 1, 1], [3, 2, 1, 1]],
  [[0, 0, 1, 1], [1, 0, 1, 2], [2, 0, 1, 1], [3, 0, 1, 2], [0, 1, 1, 1], [2, 1, 1, 1], [0, 2, 2, 1], [2, 2, 1, 1], [3, 2, 1, 1]],
];

// scheme-mode: semantic — wooden shelves, each compartment with a wall of its own colour
export const lostPropertyShelves: PatternGenerator = {
  name: 'lost-property-shelves',
  displayName: 'Lost Property Shelves',
  description:
    'The shelves of a lost property office: umbrellas, one shoe, a tuba, false teeth in a glass, a stuffed pike and a wedding dress. Visitors search, find and weep with joy, and the clerk discovers a door behind the hats.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shelfSize = getParam(options, paramDefs, 'shelfSize');
    const chaos = getParam(options, paramDefs, 'chaos');
    const visitors = getParam(options, paramDefs, 'visitors');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.3 * shelfSize, 68);
    const [slideX, slideY, firstSmall, firstTall, firstWide, firstLong, layoutRoll, woodRoll] = rolls(forkRand(rand), 8);
    const cellAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const wood = look.single ? lerpColor(bg, night ? pale : ink, 0.3) : lerpColor(toned(look, nearestHue(look.brights, pick([25, 40, 10], woodRoll)), night ? 0.36 : 0.52), near(look, 35, night ? 0.36 : 0.5), 0.5);
    pen.flat(wood, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const colors = look.single ? [look.brights[1], pale, ink, look.brights[0]] : look.brights;
    const walls = look.single ? [0.08, 0.2, 0.32, 0.14].map((by) => lerpColor(bg, night ? pale : ink, night ? by * 0.6 : by)) : [212, 140, 350, 45, 285, 175].map((hue) => toned(look, nearestHue(look.brights, hue), night ? 0.25 : 0.7));
    const [offX, offY] = [(slideX - 0.5) * 4, (slideY - 0.5) * 3];
    const board = 0.075;

    const after: (() => void)[] = [];
    const [b0, b1] = [Math.floor((-halfY - offY) / 3), Math.floor((halfY - offY) / 3)];
    for (let by = b0; by <= b1; by++) {
      const push = wrap(by, 2) * 2 + wrap(by, 3) - 1;
      const [a0, a1] = [Math.floor((-halfX - offX - push) / 4), Math.floor((halfX - offX - push) / 4)];
      for (let bx = a0; bx <= a1; bx++) {
        const turn = wrap(bx + by * 3, 5040);
        const other = wrap(bx + by * 2, 5040);
        const seenOf = { small: 0, tall: 0, wide: 0, long: 0 };
        for (const [index, [cx, cy, w, h]] of BLOCKS[(wrap(bx + by * 2, 4) + Math.floor(layoutRoll * 4)) % 4].entries()) {
          const [x, y] = [offX + push + bx * 4 + cx, offY + by * 3 + cy];
          const own = rolls(cellAt(bx * 16 + index, by), 14);
          let thing: Thing;
          let people = false;
          const next = (list: readonly Thing[], key: keyof typeof seenOf, per: number, first: number, stride: number) => list[(((per > 2 ? turn : other) * per + seenOf[key]) * stride + Math.floor(first * list.length)) % list.length];
          if (w === 1 && h === 1) thing = next(SMALL, 'small', 6, firstSmall, 7);
          else if (h === 1) thing = next(LONG, 'long', 1, firstLong, 1);
          else {
            people = own[0] < visitors && (w === 2 || (other + seenOf.tall) % 4 !== 3);
            if (w === 2) thing = next(WIDE_PEOPLE, 'wide', 1, firstWide, 2);
            else thing = people ? next(TALL_PEOPLE, 'tall', 2, firstTall, 3) : next(TALL, 'tall', 2, firstTall, 2);
          }
          const empty = w === 2 && h === 2 && !people;
          seenOf[w === 1 && h === 1 ? 'small' : h === 1 ? 'long' : w === 2 ? 'wide' : 'tall']++;
          if (x > halfX + 0.1 || x + w < -halfX - 0.1 || y > halfY + 0.1 || y + h < -halfY - 0.1) continue;

          // ── A box with depth: back wall, sides, ceiling in the shade and a lit floor
          const wall = walls[wrap(cx + bx * 4 + (cy + by * 3) * 2 + Math.floor(own[1] * 2), walls.length)];
          const [l, t, r, b] = [x + board / 2, y + board / 2, x + w - board / 2, y + h - board / 2];
          const [dl, dt, dr, db] = [l + 0.07, t + 0.06, r - 0.07, b - 0.13];
          pen.flat(wall, l, t, r - l, b - t);
          const paper = lerpColor(wall, pale, night ? 0.06 : 0.16);
          if (own[2] < 0.4) for (let k = 0; dl + k * 0.14 < dr; k++) pen.flat(paper, dl + k * 0.14, dt, 0.06, db - dt);
          else if (own[2] < 0.75) pen.form(paper, (c) => {
            for (let j = 0; dt + 0.08 + j * 0.13 < db; j++) for (let i = 0; dl + 0.06 + i * 0.13 < dr; i++) {
              const px = dl + 0.06 + i * 0.13 + (j % 2) * 0.065;
              if (px > dr) continue;
              c.moveTo(px + 0.018, dt + 0.08 + j * 0.13);
              c.arc(px, dt + 0.08 + j * 0.13, 0.018, 0, TAU);
            }
          }, 0);
          pen.facet(lerpColor(wall, ink, 0.34), [l, t], [dl, dt], [dl, db], [l, b]);
          pen.facet(lerpColor(wall, ink, 0.14), [r, t], [dr, dt], [dr, db], [r, b]);
          pen.facet(lerpColor(wall, ink, 0.44), [l, t], [r, t], [dr, dt], [dl, dt]);
          pen.facet(withAlpha(ink, 0.16), [dl, dt], [dr, dt], [dr, dt + 0.12], [dl, dt + 0.16]);
          const floor = lerpColor(wood, pale, night ? 0.1 : 0.24);
          pen.facet(floor, [l, b], [r, b], [dr, db], [dl, db]);

          const cloth = [0, 1, 2, 3, 4, 5].map((k) => distinct(wall, [colors[(Math.floor(own[3] * colors.length) + k * 2 + (k > 2 ? 1 : 0)) % colors.length], colors[(Math.floor(own[3] * colors.length) + k * 2 + 1) % colors.length], pale, ink], 85));
          const tone = (hue: number, level: number) => distinct(wall, [near(look, hue, level), near(look, hue, level > 0.5 ? level - 0.2 : level + 0.24), pale, ink], 72);
          const kitOf = (): Kit => ({ look, own, rand: cellAt(bx * 16 + index, by, 1), back: wall, tone, any: (k) => cloth[k % 6], gold: tone(45, 0.72), steel: distinct(wall, [lerpColor(pale, ink, 0.26), pale], 50), white: lerpColor(pale, '#ffffff', 0.3), chaos });
          const lean = people || h === 2 ? 0 : (own[4] - 0.5) * 0.24 * chaos;
          const mirror = w === 1 && own[5] < 0.5;
          const [mx, my] = [x + w / 2, b - 0.055];
          const draw = empty ? next(LONG, 'long', 1, firstLong + 0.5, 1) : thing;
          const show = (p: Pen) => {
            draw(p, kitOf());
            if (empty) p.at(0, -0.78, 1, (q) => {
              q.box(floor, -0.86, 0, 1.72, 0.06, 0.01);
              LONG[(other + 3) % LONG.length](q, kitOf());
            });
          };
          ctx.save();
          ctx.beginPath();
          ctx.rect(l, t, r - l, b - t);
          ctx.clip();
          if (unit > 40) {
            // The same thing in one dark tone: its shadow on the back wall
            const shade = new Pen(ctx, look, unit, 0.018, lerpColor(wall, ink, night ? 0.45 : 0.26));
            shade.at(mx + 0.09, my - 0.05, 0.98, show, lean, mirror);
          }
          pen.disc(withAlpha(ink, 0.24), mx + 0.05, my + 0.012, w * 0.36, 0.035);
          ctx.restore();
          pen.at(mx, my, 1, show, lean, mirror);
          // The rail in front
          after.push(() => {
            const edge = lerpColor(wood, pale, night ? 0.12 : 0.2);
            const dark = lerpColor(wood, ink, 0.45);
            pen.flat(dark, x - board / 2, b + board * 0.62, w + board, board * 0.55);
            pen.box(edge, x - board / 2, b, w + board, board, 0.012, 0.012);
            pen.line(lerpColor(edge, pale, 0.4), 0.01, [x, b + 0.014], [x + w, b + 0.014]);
            for (const side of [x, x + w]) {
              pen.box(edge, side - board / 2, y - board / 2, board, h + board, 0.01, 0.012);
              pen.line(lerpColor(edge, pale, 0.4), 0.01, [side - board * 0.3, y], [side - board * 0.3, y + h]);
            }
          });
          after.push(() => {
            // What does not fit hangs over the rail
            const tagX = x + mix(0.18, w - 0.18, own[6]);
            if (own[7] < 0.88) drawTag(pen, tagX, b + board * 0.4, 0.05 + own[8] * 0.05, (own[9] - 0.5) * (0.2 + chaos * 0.7), Math.floor(own[10] * 8), distinct(pale, [colors[Math.floor(own[11] * colors.length)], ink], 80));
            if (own[12] < chaos * 0.4) {
              const sx = x + (own[6] < 0.5 ? w - 0.24 : 0.24);
              const wool = cloth[4];
              const drop = 0.2 + own[13] * 0.16;
              if (own[13] < 0.5) {
                pen.limb(wool, [[sx, b - 0.02], [sx + 0.01, b + drop * 0.5], [sx - 0.01, b + drop]], [0.055, 0.06, 0.055]);
                for (const k of [0.3, 0.6]) pen.line(light(look, wool, 0.5), 0.024, [sx - 0.05, b + drop * k], [sx + 0.055, b + drop * k]);
                for (const k of [-0.03, 0, 0.03]) pen.line(wool, 0.014, [sx + k - 0.01, b + drop + 0.03], [sx + k - 0.012, b + drop + 0.09]);
              } else pen.at(sx, b + 0.02, 0.4, (p) => {
                p.limb(wool, [[0, -0.1], [0, 0.4]], [0.13, 0.13]);
                p.limb(wool, [[0, 0.42], [0.2, 0.54]], [0.13, 0.11]);
                p.flat(light(look, wool, 0.5), -0.13, 0.02, 0.26, 0.1);
                p.disc(light(look, wool, 0.5), 0.22, 0.55, 0.09, 0.08);
              });
            }
          });
        }
      }
    }
    // Rails first, then all labels, so that no neighbour covers them
    for (const [i, draw] of after.entries()) if (i % 2 === 0) draw();
    for (const [i, draw] of after.entries()) if (i % 2 === 1) draw();
    ctx.restore();
  },
};
