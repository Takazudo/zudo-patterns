import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boardSize', label: 'Board Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'calls', label: 'Calls', min: 0.35, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'operators', label: 'Operators', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── Who is on the phone. A picture has a radius of one. ─────────

/** `tint` gives a colour near a hue at a brightness, `sky` fills the ground behind. */
interface Portrait {
  pen: Pen;
  tint: (hue: number, level: number) => string;
  sky: (color: string) => void;
}

const dots = (pen: Pen, x: number, y: number, gap: number, r = 0.075, color = pen.look.ink) => {
  for (const side of [-1, 1]) pen.disc(color, x + side * gap, y, r, r * 1.25);
};
const grin = (pen: Pen, x: number, y: number, r: number, color = pen.look.ink) => pen.arc(color, 0.075, x, y, r, 0.15 * Math.PI, 0.85 * Math.PI);

const CALLERS: readonly ((portrait: Portrait) => void)[] = [
  ({ pen, tint, sky }) => { // A whale
    sky(tint(200, 0.86));
    const body = tint(215, 0.36);
    for (const [dx, up] of [[-0.24, 0.1], [0, 0], [0.24, 0.1]]) pen.curve(tint(200, 0.62), 0.11, [[-0.12, -0.26], [-0.12 + dx * 0.6, -0.62 + up], [-0.12 + dx * 1.7, -0.56 + up]]);
    pen.blob(body, [[0.62, 0.28], [0.9, -0.16], [0.64, -0.3], [0.96, -0.52], [1.18, -0.24], [1.0, 0.36], [0.6, 0.86], [-0.7, 0.9], [-0.86, 0.3], [-0.6, -0.14], [-0.1, -0.24], [0.34, 0.02]]);
    pen.blob(light(pen.look, body, 0.75), [[-0.86, 0.42], [-0.3, 0.5], [0.3, 0.66], [0.2, 0.92], [-0.74, 0.92]], 0);
    pen.disc(pen.look.pale, -0.46, 0.18, 0.1);
    pen.disc(pen.look.ink, -0.48, 0.18, 0.055);
    pen.box(tint(200, 0.7), -1.2, 0.68, 2.4, 0.6, 0, 0);
    for (let i = -3; i < 4; i++) pen.arc(pen.look.pale, 0.06, i * 0.34, 0.66, 0.17, 0.1, Math.PI - 0.1);
  },
  ({ pen, tint, sky }) => { // Grandmother
    const { look } = pen;
    sky(tint(340, 0.8));
    pen.blob(tint(280, 0.42), [[-0.95, 1.2], [-0.7, 0.62], [0, 0.44], [0.7, 0.62], [0.95, 1.2]]);
    for (let i = 0; i < 4; i++) pen.line(tint(45, 0.75), 0.05, [-0.6 + i * 0.1, 0.72 + i * 0.12], [0.6 - i * 0.1, 0.72 + i * 0.12]);
    pen.at(-0.04, -0.06, 0.6, (p) => drawHead(p, { skin: look.skins[0], hair: light(look, look.hairs[0], 0.72), style: 1, beard: 0, specs: true }, 0, false, 'laugh'), 0, false, 0.12);
  },
  ({ pen, tint, sky }) => { // A lighthouse at night
    const { look } = pen;
    sky(tint(225, 0.26));
    const beam = tint(48, 0.86);
    pen.facet(withAlpha(beam, 0.75), [0, -0.44], [1.3, -0.9], [1.3, -0.16]);
    pen.facet(withAlpha(beam, 0.75), [0, -0.44], [-1.3, -0.9], [-1.3, -0.16]);
    pen.blob(tint(130, 0.36), [[-1.1, 1.1], [-0.8, 0.6], [0, 0.44], [0.8, 0.62], [1.1, 1.1]]);
    const tower = (c: Ctx) => {
      c.moveTo(-0.3, 0.7);
      c.lineTo(-0.2, -0.3);
      c.lineTo(0.2, -0.3);
      c.lineTo(0.3, 0.7);
      c.closePath();
    };
    pen.form(look.pale, tower);
    pen.clip(tower, () => {
      for (const y of [-0.14, 0.2, 0.54]) pen.flat(tint(8, 0.48), -0.4, y, 0.8, 0.17);
    });
    pen.box(beam, -0.15, -0.58, 0.3, 0.26);
    pen.poly(tint(8, 0.48), [[-0.24, -0.56], [0, -0.86], [0.24, -0.56]]);
    pen.box(look.ink, -0.28, -0.35, 0.56, 0.08, 0.03, 0);
  },
  ({ pen, tint, sky }) => { // The bakery
    const { look } = pen;
    sky(tint(45, 0.84));
    pen.box(tint(20, 0.66), -0.68, -0.5, 1.36, 1.6);
    pen.box(tint(200, 0.88), -0.52, 0.0, 1.04, 0.56, 0.04);
    for (const [x, y] of [[-0.3, 0.38], [0.02, 0.38], [0.32, 0.38]]) pen.ball(tint(32, 0.52), x, y, 0.17, 0.12);
    for (const x of [-0.34, -0.26, 0, 0.06, 0.3, 0.38]) pen.line(look.pale, 0.04, [x, 0.3], [x + 0.03, 0.4]);
    pen.box(tint(20, 0.3), -0.6, 0.56, 1.2, 0.12);
    for (let i = 0; i < 6; i++) pen.form(i % 2 ? look.pale : tint(5, 0.5), (c) => {
      const x = -0.84 + i * 0.28;
      c.moveTo(x * 0.86, -0.36);
      c.lineTo((x + 0.28) * 0.86, -0.36);
      c.lineTo(x + 0.28, -0.04);
      c.arc(x + 0.14, -0.04, 0.14, 0, Math.PI);
      c.closePath();
    }, 0.05);
    // A pretzel for a sign
    for (const [tone, w] of [[look.ink, 0.17], [tint(32, 0.46), 0.1]] as const) pen.curve(tone, w, [[-0.2, -0.5], [0.1, -0.72], [0.22, -0.92], [0.04, -0.94], [0, -0.78], [-0.04, -0.94], [-0.22, -0.92], [-0.1, -0.72], [0.2, -0.5]]);
  },
  ({ pen, tint, sky }) => { // A cat
    const { look } = pen;
    sky(tint(30, 0.78));
    const fur = look.ink;
    pen.blob(fur, [[-0.7, 1.2], [-0.5, 0.5], [0.5, 0.5], [0.7, 1.2]]);
    pen.blob(fur, [[-0.66, -0.74], [-0.28, -0.42], [0.28, -0.42], [0.66, -0.74], [0.68, 0.14], [0.36, 0.5], [-0.36, 0.5], [-0.68, 0.14]]);
    for (const side of [-1, 1]) {
      pen.disc(tint(75, 0.84), side * 0.27, 0.02, 0.15, 0.16);
      pen.disc(look.ink, side * 0.27, 0.02, 0.045, 0.14);
      for (const k of [0, 1]) pen.line(look.pale, 0.035, [side * 0.3, 0.26 + k * 0.08], [side * 0.86, 0.18 + k * 0.18]);
    }
    pen.facet(tint(350, 0.66), [-0.08, 0.2], [0.08, 0.2], [0, 0.29]);
    pen.box(tint(8, 0.5), -0.36, 0.5, 0.72, 0.14, 0.06, 0.04);
  },
  ({ pen, tint, sky }) => { // An astronaut
    const { look } = pen;
    sky(tint(240, 0.2));
    for (const [x, y] of [[-0.7, -0.5], [0.72, -0.34], [0.5, -0.8], [-0.8, 0.24]]) pen.disc(look.pale, x, y, 0.045);
    pen.box(look.pale, -0.62, 0.42, 1.24, 0.9, 0.3);
    pen.box(tint(8, 0.5), -0.24, 0.62, 0.48, 0.24, 0.05);
    pen.ball(look.pale, 0, -0.08, 0.68, 0.66);
    pen.ball(tint(205, 0.4), 0, -0.06, 0.52, 0.46);
    pen.at(0, 0, 0.36, (p) => drawHead(p, { skin: look.skins[1], hair: look.hairs[0], style: 7, beard: 0, specs: false }, 0, false, 'open'), 0, false, 0.1);
    pen.curve(withAlpha(look.pale, 0.8), 0.07, [[-0.4, -0.1], [-0.34, -0.28], [-0.2, -0.38]]);
  },
  ({ pen, tint, sky }) => { // A penguin beside an igloo
    const { look } = pen;
    sky(tint(200, 0.76));
    pen.flat(look.pale, -1.2, 0.56, 2.4, 0.8);
    pen.form(light(look, tint(200, 0.8), 0.5), (c) => {
      c.arc(-0.42, 0.6, 0.56, Math.PI, TAU);
      c.closePath();
    });
    pen.form(tint(215, 0.36), (c) => {
      c.arc(-0.42, 0.6, 0.2, Math.PI, TAU);
      c.closePath();
    }, 0);
    pen.blob(look.ink, [[0.3, -0.64], [0.66, -0.5], [0.76, 0.1], [0.72, 0.74], [0.3, 0.86], [-0.1, 0.74], [-0.14, 0.1], [-0.06, -0.5]]);
    pen.blob(look.pale, [[0.3, -0.12], [0.54, 0.1], [0.56, 0.6], [0.3, 0.76], [0.06, 0.6], [0.08, 0.1]], 0);
    for (const side of [-1, 1]) {
      pen.disc(look.pale, 0.3 + side * 0.15, -0.34, 0.13);
      pen.disc(look.ink, 0.3 + side * 0.13, -0.34, 0.055);
      pen.ball(tint(35, 0.62), 0.3 + side * 0.2, 0.86, 0.16, 0.07);
    }
    pen.poly(tint(35, 0.62), [[0.18, -0.2], [0.42, -0.2], [0.3, -0.02]], 0.05);
  },
  ({ pen, tint, sky }) => { // A king
    const { look } = pen;
    sky(tint(285, 0.44));
    pen.blob(tint(5, 0.44), [[-1, 1.2], [-0.74, 0.62], [0, 0.44], [0.74, 0.62], [1, 1.2]]);
    pen.limb(look.pale, [[-0.64, 0.72], [0, 0.92], [0.64, 0.72]], [0.15, 0.17, 0.15]);
    for (const x of [-0.46, -0.1, 0.28]) pen.disc(look.ink, x, 0.88 - Math.abs(x) * 0.2, 0.05, 0.075);
    pen.at(0, -0.02, 0.56, (p) => {
      drawHead(p, { skin: look.skins[3], hair: look.hairs[1], style: 0, beard: 2, specs: false }, 0, false, 'calm');
      p.poly(tint(46, 0.72), [[-0.86, -0.56], [-1.0, -1.44], [-0.46, -1.02], [0, -1.66], [0.46, -1.02], [1.0, -1.44], [0.86, -0.56]]);
      for (const x of [-0.5, 0, 0.5]) p.disc(tint(5, 0.5), x, -0.78, 0.1);
    }, 0, false, 0.12);
  },
  ({ pen, tint, sky }) => { // A robot
    const { look } = pen;
    sky(tint(50, 0.76));
    const tin = tint(195, 0.6);
    pen.box(tin, -0.6, 0.56, 1.2, 0.8, 0.12);
    pen.line(look.ink, 0.07, [0, -0.5], [0, -0.78]);
    pen.ball(tint(5, 0.5), 0, -0.82, 0.1);
    pen.box(tin, -0.6, -0.54, 1.2, 0.98, 0.16);
    pen.box(look.pale, -0.46, -0.34, 0.92, 0.36, 0.14);
    dots(pen, 0, -0.16, 0.22, 0.1);
    for (let i = 0; i < 5; i++) pen.flat(look.ink, -0.32 + i * 0.13, 0.14, 0.09, 0.14);
    for (const side of [-1, 1]) pen.ball(tint(5, 0.5), side * 0.62, -0.06, 0.12, 0.15);
  },
  ({ pen, tint, sky }) => { // A snail with a house
    const { look } = pen;
    sky(tint(130, 0.72));
    pen.blob(tint(40, 0.72), [[-1.0, 0.72], [-0.6, 0.5], [0.3, 0.5], [0.42, -0.2], [0.7, -0.36], [0.88, 0.0], [0.8, 0.6], [0.5, 0.8], [-0.9, 0.82]]);
    pen.ball(tint(12, 0.5), -0.24, 0.02, 0.6, 0.6);
    pen.curve(look.pale, 0.09, Array.from({ length: 20 }, (_, i) => polar(0.48 - i * 0.023, i * 0.62, -0.24, 0.02)));
    for (const x of [0.54, 0.78]) {
      pen.line(look.ink, 0.06, [x, -0.3], [x + (x - 0.6) * 0.5, -0.62]);
      pen.disc(look.ink, x + (x - 0.6) * 0.5, -0.64, 0.08);
    }
    grin(pen, 0.68, -0.02, 0.12);
  },
  ({ pen, tint, sky }) => { // A ghost
    const { look } = pen;
    sky(tint(270, 0.32));
    pen.form(look.pale, (c) => {
      c.moveTo(-0.56, 0.86);
      c.bezierCurveTo(-0.6, -0.2, -0.6, -0.74, 0, -0.74);
      c.bezierCurveTo(0.6, -0.74, 0.6, -0.2, 0.56, 0.86);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.42 - i * 0.28, i % 2 ? 1.02 : 0.56, 0.28 - i * 0.28, 0.82);
      c.closePath();
    });
    dots(pen, 0, -0.24, 0.2, 0.1);
    pen.disc(look.ink, 0, 0.1, 0.12, 0.15);
    for (const side of [-1, 1]) pen.disc(tint(350, 0.72), side * 0.36, 0.02, 0.1, 0.07);
  },
  ({ pen, tint, sky }) => { // A cactus
    const { look } = pen;
    sky(tint(28, 0.76));
    pen.disc(tint(48, 0.84), 0.5, -0.5, 0.24);
    const green = tint(140, 0.42);
    pen.limb(green, [[-0.18, 0.1], [-0.58, 0.02], [-0.56, -0.34]], [0.13, 0.14, 0.13]);
    pen.limb(green, [[0.18, 0.26], [0.56, 0.18], [0.54, -0.1]], [0.12, 0.13, 0.12]);
    pen.limb(green, [[0, 0.7], [0, -0.46]], [0.3, 0.28]);
    for (const x of [-0.18, 0, 0.18]) for (let y = -0.56; y < 0.5; y += 0.18) if (x || y > 0.1 || y < -0.3) pen.line(look.pale, 0.03, [x - 0.03, y - 0.04], [x + 0.03, y + 0.04]);
    dots(pen, 0, -0.18, 0.13, 0.055);
    grin(pen, 0, -0.1, 0.12);
    pen.ball(tint(345, 0.62), 0, -0.8, 0.16, 0.12);
    pen.poly(tint(12, 0.46), [[-0.46, 0.54], [0.46, 0.54], [0.34, 1.1], [-0.34, 1.1]]);
  },
  ({ pen, tint, sky }) => { // The moon in a nightcap
    const { look } = pen;
    sky(tint(230, 0.24));
    pen.ball(tint(48, 0.86), 0, 0.14, 0.62);
    for (const [x, y, r] of [[-0.36, 0.44, 0.1], [0.36, -0.08, 0.08], [0.24, 0.54, 0.07]]) pen.disc(tint(44, 0.7), x, y, r);
    for (const side of [-1, 1]) pen.arc(look.ink, 0.07, side * 0.22, 0.08, 0.12, 0.1 * Math.PI, 0.9 * Math.PI);
    pen.disc(look.ink, 0, 0.42, 0.075, 0.1);
    pen.blob(tint(5, 0.5), [[-0.62, -0.12], [-0.3, -0.62], [0.24, -0.78], [0.84, -0.4], [0.78, -0.2], [0.4, -0.44], [0.6, -0.1], [0, -0.3]]);
    pen.ball(look.pale, 0.8, -0.22, 0.13);
  },
  ({ pen, tint, sky }) => { // A dog
    const { look } = pen;
    sky(tint(170, 0.7));
    const fur = tint(36, 0.66);
    pen.blob(look.pale, [[-0.62, 1.2], [-0.42, 0.5], [0.42, 0.5], [0.62, 1.2]]);
    pen.blob(fur, [[0, -0.66], [0.5, -0.46], [0.54, 0.1], [0.34, 0.52], [-0.34, 0.52], [-0.54, 0.1], [-0.5, -0.46]]);
    for (const side of [-1, 1]) pen.blob(tint(24, 0.32), [[side * 0.32, -0.62], [side * 0.72, -0.5], [side * 0.86, 0.16], [side * 0.62, 0.32], [side * 0.46, -0.1]]);
    pen.ball(look.pale, 0, 0.24, 0.32, 0.26, 0, 0);
    dots(pen, 0, -0.12, 0.2);
    pen.disc(look.ink, 0, 0.12, 0.13, 0.09);
    pen.blob(tint(352, 0.6), [[-0.1, 0.34], [0.1, 0.34], [0.09, 0.62], [-0.09, 0.62]], 0.04);
    pen.box(tint(5, 0.48), -0.36, 0.56, 0.72, 0.13, 0.06, 0.05);
  },
  ({ pen, tint, sky }) => { // An owl
    const { look } = pen;
    sky(tint(215, 0.32));
    const plume = tint(30, 0.44);
    pen.blob(plume, [[-0.56, -0.78], [0, -0.54], [0.56, -0.78], [0.66, 0.1], [0.5, 0.74], [-0.5, 0.74], [-0.66, 0.1]]);
    for (let j = 0; j < 3; j++) for (let i = 0; i < 4 - (j % 2); i++) pen.arc(light(look, plume, 0.55), 0.06, -0.33 + i * 0.22 + (j % 2) * 0.11, 0.24 + j * 0.15, 0.09, 0.1, Math.PI - 0.1);
    for (const side of [-1, 1]) {
      pen.ball(look.pale, side * 0.27, -0.2, 0.27, 0.27, 0, 0.05);
      pen.disc(look.ink, side * 0.25, -0.2, 0.12);
    }
    pen.poly(tint(44, 0.7), [[-0.1, -0.06], [0.1, -0.06], [0, 0.16]], 0.05);
    pen.limb(tint(24, 0.28), [[-1.1, 0.8], [1.1, 0.74]], [0.12, 0.12]);
  },
  ({ pen, tint, sky }) => { // A diver
    const { look } = pen;
    sky(tint(190, 0.5));
    const brass = tint(42, 0.62);
    pen.box(tint(18, 0.46), -0.68, 0.56, 1.36, 0.8, 0.2);
    pen.ball(brass, 0, 0.56, 0.6, 0.16);
    pen.ball(brass, 0, -0.06, 0.62, 0.62);
    pen.ball(tint(200, 0.86), 0, -0.04, 0.36, 0.36, 0, 0.09);
    dots(pen, 0, -0.08, 0.13);
    grin(pen, 0, 0.02, 0.12);
    for (const side of [-1, 1]) pen.ball(brass, side * 0.62, -0.04, 0.12, 0.16);
    for (const [x, y, r] of [[-0.74, -0.52, 0.09], [-0.62, -0.78, 0.06], [0.76, -0.6, 0.1]]) pen.arc(look.pale, 0.05, x, y, r, 0, TAU);
  },
  ({ pen, tint, sky }) => { // A giraffe; most of it does not fit
    const { look } = pen;
    sky(tint(110, 0.8));
    const [hide, spot] = [tint(44, 0.72), tint(24, 0.42)];
    pen.limb(hide, [[-0.5, 1.2], [-0.2, 0.3], [0.02, -0.32]], [0.3, 0.24, 0.2]);
    for (const [x, y, r] of [[-0.42, 0.86, 0.13], [-0.16, 0.66, 0.1], [-0.3, 0.42, 0.1], [-0.06, 0.24, 0.09], [-0.14, 0.02, 0.07]]) pen.disc(spot, x, y, r, r * 1.2, 0.4);
    for (const x of [-0.12, 0.12]) {
      pen.line(look.ink, 0.1, [x, -0.6], [x - 0.02, -0.84]);
      pen.ball(spot, x - 0.02, -0.86, 0.08);
    }
    pen.blob(hide, [[-0.24, -0.6], [0.14, -0.68], [0.5, -0.38], [0.74, -0.2], [0.68, 0.04], [0.36, 0.06], [-0.04, -0.12]]);
    pen.blob(hide, [[-0.2, -0.56], [-0.56, -0.66], [-0.5, -0.42]]);
    pen.disc(look.ink, 0.16, -0.4, 0.075, 0.09);
    pen.disc(look.ink, 0.62, -0.14, 0.04);
    pen.curve(look.ink, 0.05, [[0.4, -0.02], [0.54, -0.02], [0.68, -0.06]]);
  },
  ({ pen, tint, sky }) => { // Goldfish in a bowl
    const { look } = pen;
    sky(tint(320, 0.76));
    pen.ball(tint(200, 0.84), 0, 0.12, 0.72, 0.66);
    pen.form(tint(200, 0.66), (c) => {
      c.ellipse(0, 0.12, 0.7, 0.64, 0, 0.02, Math.PI - 0.02);
      c.closePath();
    }, 0);
    const gold = tint(22, 0.58);
    pen.poly(gold, [[0.2, 0.2], [0.54, -0.02], [0.5, 0.44]], 0.05);
    pen.ball(gold, -0.08, 0.2, 0.36, 0.24, 0, 0.05);
    pen.disc(look.ink, -0.24, 0.14, 0.06);
    pen.curve(tint(135, 0.4), 0.08, [[0.36, 0.7], [0.3, 0.52], [0.42, 0.4]]);
    pen.ball(light(look, tint(200, 0.84), 0.5), 0, -0.46, 0.42, 0.1);
    for (const y of [-0.1, -0.26]) pen.arc(look.pale, 0.04, -0.42, y, 0.055, 0, TAU);
  },
  ({ pen, tint, sky }) => { // A knight
    const { look } = pen;
    sky(tint(140, 0.5));
    const steel = lerpColor(tint(215, 0.66), look.pale, 0.25);
    pen.blob(tint(5, 0.5), [[0, -0.6], [0.1, -0.98], [0.62, -0.92], [0.86, -0.4], [0.5, -0.5], [0.2, -0.46]]);
    pen.blob(steel, [[-0.86, 1.2], [-0.62, 0.62], [0.62, 0.62], [0.86, 1.2]]);
    pen.blob(steel, [[0, -0.72], [0.5, -0.5], [0.56, 0.3], [0.3, 0.7], [-0.3, 0.7], [-0.56, 0.3], [-0.5, -0.5]]);
    pen.box(look.ink, -0.44, -0.2, 0.88, 0.22, 0.08, 0);
    dots(pen, 0, -0.09, 0.18, 0.06, look.pale);
    for (const x of [-0.18, 0, 0.18]) pen.line(look.ink, 0.05, [x, 0.22], [x, 0.44]);
    pen.line(deep(look, steel, 0.4), 0.05, [-0.52, 0.12], [0, 0.18], [0.52, 0.12]);
  },
  ({ pen, tint, sky }) => { // A baby
    const { look } = pen;
    sky(tint(190, 0.78));
    pen.blob(tint(50, 0.8), [[-0.8, 1.2], [-0.56, 0.6], [0.56, 0.6], [0.8, 1.2]]);
    const skin = look.skins[0];
    pen.ball(skin, 0, 0, 0.66, 0.62);
    pen.curve(look.hairs[0], 0.09, [[-0.02, -0.6], [0.14, -0.8], [0.02, -0.88], [-0.06, -0.78]]);
    dots(pen, 0, -0.04, 0.26, 0.07, distinct(skin, [look.ink, look.pale], 55));
    for (const side of [-1, 1]) pen.disc(lerpColor(skin, tint(5, 0.5), 0.3), side * 0.4, 0.18, 0.12, 0.09);
    pen.ball(tint(215, 0.44), 0, 0.26, 0.19, 0.12, 0, 0.05);
    pen.arc(tint(215, 0.44), 0.06, 0, 0.34, 0.12, 0.1, Math.PI - 0.1);
  },
];

/** The handset, in the colour of its cord */
const handset = (pen: Pen, color: string, x: number, y: number, size: number, turn: number) => pen.at(x, y, size, (p) => {
  p.limb(color, [[0.02, -0.42], [0.24, 0], [0.02, 0.42]], [0.11, 0.12, 0.11], 0.1);
  for (const side of [-1, 1]) p.box(color, -0.2, side * 0.44 - 0.17, 0.28, 0.34, 0.1, 0.1);
}, turn);

// ── Operators ─────────

/** Band, ear cups and a horn to speak into, on a head of radius one */
const headset = (pen: Pen, cup: string, face: number, back: boolean) => {
  const { ink, pale } = pen.look;
  for (const [tone, w] of [[ink, 0.24], [pale, 0.12]] as const) pen.stroke(tone, w, (c) => c.ellipse(0, 0, 1.06, 1.14, 0, Math.PI * 1.04, Math.PI * 1.96));
  for (const side of face ? [face < 0 ? 1 : -1] : [-1, 1]) pen.ball(cup, side * (face ? 0.62 : 1.03), 0.1, face ? 0.3 : 0.2, 0.32);
  if (back) return;
  const way = face < 0 ? -1 : 1;
  pen.curve(ink, 0.1, [[-way * (face ? 0.6 : 1), 0.32], [-way * 0.5, 0.9], [way * 0.1, 0.94]]);
  pen.ball(cup, way * 0.16, 0.92, 0.17, 0.14);
};

const plugAt = (pen: Pen, color: string, x: number, y: number, turn: number) => pen.at(x, y, 1, (p) => {
  p.box(near(p.look, 45, 0.76), -0.008, -0.05, 0.016, 0.04, 0.004, 0.005);
  p.box(color, -0.0165, -0.016, 0.033, 0.06, [0.008, 0.008, 0.014, 0.014], 0.007);
}, turn);

function stool(pen: Pen, color: string, metal: string) {
  pen.line(pen.look.ink, 0.05, [0, -0.36], [0, -0.03]);
  pen.line(metal, 0.028, [0, -0.36], [0, -0.03]);
  pen.stroke(pen.look.ink, 0.022, (c) => c.ellipse(0, -0.13, 0.11, 0.024, 0, 0, TAU));
  for (const x of [-0.13, 0.13]) pen.limb(pen.look.ink, [[0, -0.045], [x, -0.012]], [0.016, 0.014], 0);
  pen.box(color, -0.13, -0.42, 0.26, 0.068, 0.034);
}

/** Sits at the board and works */
const WORK: readonly Pose[] = [
  posed({ back: true, hip: [0, -0.42], neck: [0, -0.74], hands: [[-0.2, -0.98], [0.16, -0.86]], feet: [[-0.07, -0.1], [0.07, -0.1]], arms: [-1, 1] }),
  posed({ back: true, hip: [0, -0.42], neck: [0.02, -0.74], hands: [[-0.2, -0.62], [0.2, -1]], feet: [[-0.07, -0.1], [0.07, -0.1]], arms: [1, 1] }),
  posed({ face: 0.7, hip: [0, -0.42], neck: [0, -0.74], hands: [[0.12, -0.58], [0.21, -0.98]], feet: [[0.06, -0.1], [0.15, -0.08]], arms: [-1, 1], legs: [-1, -1] }),
  posed({ face: -0.7, hip: [0, -0.42], neck: [0, -0.74], hands: [[-0.2, -0.96], [-0.12, -0.6]], feet: [[-0.15, -0.08], [-0.05, -0.1]], arms: [-1, 1], legs: [1, 1] }),
];

/** Somebody knits a scarf with the cords. */
function knitter(pen: Pen, wear: Wear, cords: readonly string[], cup: string) {
  const { look } = pen;
  const pose = posed({ hip: [0, -0.42], neck: [0, -0.74], hands: [[-0.1, -0.56], [0.1, -0.56]], feet: [[-0.08, -0.06], [0.08, -0.06]], arms: [1, -1] });
  drawPerson(pen, wear, pose, { mood: 'closed', hat: (h) => headset(h, cup, 0, false) });
  // Three cords run in from the board
  for (const [i, x] of [-0.3, 0.27, 0.36].entries()) for (const [tone, w] of [[look.ink, 0.034], [cords[i % cords.length], 0.02]] as const) pen.curve(tone, w, [[x, -1.02], [x * 1.12, -0.8], [x * 0.7, -0.62], [x * 0.2, -0.56]]);
  const [w, long] = [0.1, 0.5];
  const rows = 10;
  for (let j = 0; j < rows; j++) {
    const [y, bend] = [-0.54 + (j * long) / rows, Math.sin(j * 0.5) * 0.02];
    const tone = cords[Math.floor(j / 2) % cords.length];
    pen.flat(deep(look, tone, 0.35), bend - w, y, w * 2, long / rows + 0.004);
    pen.stroke(tone, 0.017, (c) => {
      for (let i = 0; i < 6; i++) {
        const x = bend - w + 0.017 + i * 0.033;
        c.moveTo(x - 0.012, y + 0.006);
        c.lineTo(x, y + 0.034);
        c.lineTo(x + 0.012, y + 0.006);
      }
    });
  }
  pen.stroke(look.ink, 0.012, (c) => {
    c.moveTo(-w, -0.54);
    for (let j = 0; j <= rows; j++) c.lineTo(Math.sin(j * 0.5) * 0.02 - w, -0.54 + (j * long) / rows);
    for (let j = rows; j >= 0; j--) c.lineTo(Math.sin(j * 0.5) * 0.02 + w, -0.54 + (j * long) / rows);
  });
  for (const side of [-1, 1]) {
    pen.line(look.ink, 0.034, [side * -0.12, -0.52], [side * 0.2, -0.64]);
    pen.line(near(look, 45, 0.76), 0.018, [side * -0.12, -0.52], [side * 0.2, -0.64]);
    pen.ball(wear.skin, side * 0.1, -0.565, 0.034);
    pen.ball(near(look, 8, 0.5), side * 0.215, -0.645, 0.022);
  }
}

/** Eight arms are useful here. */
function octopus(pen: Pen, skin: string, cords: readonly string[], cup: string) {
  const { look } = pen;
  const spots = light(look, skin, 0.4);
  const reach: readonly Dot[][] = [
    [[-0.1, -0.5], [-0.34, -0.42], [-0.4, -0.7], [-0.31, -0.92]],
    [[0.1, -0.5], [0.34, -0.42], [0.4, -0.7], [0.3, -0.96]],
    [[-0.06, -0.5], [-0.24, -0.58], [-0.25, -0.8], [-0.16, -1.02]],
    [[0.06, -0.5], [0.25, -0.56], [0.26, -0.8], [0.15, -1.0]],
    [[-0.12, -0.46], [-0.28, -0.3], [-0.24, -0.08], [-0.36, -0.04]],
    [[0.12, -0.46], [0.27, -0.28], [0.22, -0.08], [0.34, -0.03]],
  ];
  for (const [i, path] of reach.entries()) {
    if (i < 4) {
      const [x, y] = path[3];
      for (const [tone, w] of [[look.ink, 0.034], [cords[i % cords.length], 0.02]] as const) pen.curve(tone, w, [[x, y], [x * 1.3, y + 0.2], [x * 0.9, -0.5]]);
      plugAt(pen, cords[i % cords.length], x, y - 0.02, 0);
    }
    pen.limb(skin, path, [0.055, 0.045, 0.032, 0.016]);
    for (const t of [0.35, 0.6, 0.85]) {
      const at = between(path[1], path[2], t);
      pen.disc(spots, at[0], at[1], 0.012);
    }
  }
  pen.blob(skin, [[0, -1.06], [0.2, -0.96], [0.21, -0.72], [0.13, -0.56], [0.17, -0.42], [-0.17, -0.42], [-0.13, -0.56], [-0.21, -0.72], [-0.2, -0.96]]);
  for (const [x, y, r] of [[-0.1, -0.95, 0.024], [0.09, -0.98, 0.018], [0.13, -0.88, 0.022]]) pen.disc(spots, x, y, r);
  pen.at(0, -0.74, 0.19, (h) => headset(h, cup, 0, false), 0, false, 0.08);
  for (const side of [-1, 1]) pen.ball(look.pale, side * 0.075, -0.74, 0.05, 0.055, 0, 0.012);
  for (const side of [-1, 1]) pen.disc(look.ink, side * 0.07, -0.76, 0.022, 0.028);
}

// scheme-mode: semantic — bg for the wall, foregrounds for boards, cords and people
export const switchboardOperators: PatternGenerator = {
  name: 'switchboard-operators',
  displayName: 'Switchboard Operators',
  description:
    'An old telephone exchange: operators with headsets plug coloured cords into a wall of sockets and connect a whale with a grandmother, a lighthouse with a bakery and a ghost with the moon. One of them knits with the cords.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boardSize = getParam(options, paramDefs, 'boardSize');
    const calls = getParam(options, paramDefs, 'calls');
    const operators = getParam(options, paramDefs, 'operators');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.585, 104);
    const [slideX, slideY, firstCaller, firstHue, stepRoll, seatRoll] = rolls(forkRand(rand), 6);
    const stride = pick([1, 3, 7, 9, 11, 13], stepRoll);
    const pairAt = forkPlaces(rand);
    const seatAt = forkPlaces(rand);
    const lampAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.007);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = look.single ? [look.brights[0], look.brights[2], look.brights[1]] : look.brights;
    const tint = (hue: number, level: number) => near(look, hue, level);
    const brass = near(look, 45, 0.7);

    const B = boardSize;
    const pitch = 0.37 * B;
    const round = 0.138 * B;
    // Heights within a storey, from its ceiling
    const [faceY, socketY, desk] = [0.05 + 0.18 * B, 0.05 + 0.38 * B, 0.08 + 0.68 * B];
    const floor = desk + 0.47;
    const down = floor + 0.13;
    const seatGap = 0.56;
    const [offX, offY] = [(slideX - 0.5) * pitch * 6, -0.56 - (slideY - 0.5) * 0.3];
    const reach = halfX + 0.1;

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down); row++) {
      const top = offY + row * down;
      if (top > halfY || top + down < -halfY) continue;
      const shift = offX + wrap(row, 2) * pitch * 0.5;
      const hue = colors[wrap(row + Math.floor(firstHue * 7), colors.length)];
      const other = colors[wrap(row + 1 + Math.floor(firstHue * 7), colors.length)];
      const board = toned(look, look.single ? lerpColor(ink, pale, 0.2) : lerpColor(hue, ink, 0.3), night ? 0.2 : 0.17);
      const panel = light(look, board, night ? 0.1 : 0.13);
      const wood = toned(look, look.single ? ink : lerpColor(near(look, 28, 0.4), ink, 0.12), night ? 0.4 : 0.34);
      const wall = night ? toned(look, lerpColor(bg, other, 0.5), 0.3) : lerpColor(bg, look.single ? ink : other, look.single ? 0.16 : 0.34);
      const lit = near(look, 48, 0.9);

      // ── The board
      pen.flat(board, -reach, top, reach * 2, desk);
      const from = Math.floor((-halfX - shift) / pitch) - 7;
      const to = Math.ceil((halfX - shift) / pitch) + 7;
      const inView = (x: number, r: number) => x + r > -halfX && x - r < halfX;
      for (let i = from; i <= to; i++) {
        const x = shift + i * pitch;
        if (!inView(x, pitch)) continue;
        pen.box(panel, x - pitch * 0.47, top + 0.05, pitch * 0.94, desk - 0.09, 0.02, 0.006);
      }
      // Rows of free sockets, dark holes in brass rings
      const holeGap = pitch / 5;
      const holeRows = Math.max(2, Math.floor((desk - 0.05 - socketY - 0.03) / 0.075));
      const holes: Dot[] = [];
      for (let i = Math.floor((-halfX - shift) / holeGap) - 1; i * holeGap + shift < halfX + holeGap; i++) {
        if (wrap(i - 2, 5) === 0) continue;
        for (let j = 0; j < holeRows; j++) holes.push([shift + i * holeGap, top + socketY + 0.07 + j * 0.075]);
      }
      const ring = lerpColor(panel, brass, 0.6);
      pen.form(ring, (c) => {
        for (const [x, y] of holes) {
          c.moveTo(x + 0.0165, y);
          c.arc(x, y, 0.0165, 0, TAU);
        }
      }, 0);
      pen.form(deep(look, board, 0.7), (c) => {
        for (const [x, y] of holes) {
          c.moveTo(x + 0.009, y);
          c.arc(x, y, 0.009, 0, TAU);
        }
      }, 0);

      // ── Who talks to whom: three pairs in every six places
      const cords: { a: number; b: number; color: string; sag: number }[] = [];
      const lineOf = new Map<number, string>();
      for (let block = Math.floor(from / 6) - 1; block <= Math.ceil(to / 6); block++) {
        const own = rolls(pairAt(row, block), 9);
        const mates = pick([[[0, 3], [1, 5], [2, 4]], [[0, 2], [1, 4], [3, 5]], [[0, 4], [1, 3], [2, 5]], [[0, 5], [1, 3], [2, 4]], [[0, 3], [1, 4], [2, 5]]] as const, own[0]);
        for (const [k, [a, b]] of mates.entries()) {
          if (own[1 + k] > calls) continue;
          const paint = colors[wrap(block * 3 + k + Math.floor(own[7] * 2) + Math.floor(firstHue * 7), colors.length)];
          const color = distinct(panel, [paint, toned(look, paint, 0.6), toned(look, paint, 0.74), pale], 105);
          const [i, j] = [block * 6 + a, block * 6 + b];
          lineOf.set(i, color);
          lineOf.set(j, color);
          cords.push({ a: i, b: j, color, sag: 0.1 + (b - a) * 0.035 + own[4 + k] * 0.15 });
        }
      }

      // ── Callers in round frames, with a lamp and a socket
      for (let i = from; i <= to; i++) {
        const x = shift + i * pitch;
        if (!inView(x, pitch)) continue;
        const [turn, side, glow] = rolls(lampAt(row, i), 3);
        const line = lineOf.get(i);
        const y = top + faceY;
        pen.disc(withAlpha(ink, 0.4), x + 0.012, y + 0.016, round * 1.12);
        pen.ball(line ?? lerpColor(panel, pale, 0.35), x, y, round * 1.1, round * 1.1, 0, 0.008);
        const caller = CALLERS[wrap((i + row * 7) * stride + Math.floor(firstCaller * CALLERS.length), CALLERS.length)];
        const inner = (c: Ctx) => c.arc(x, y, round * 0.93, 0, TAU);
        pen.clip(inner, () => pen.at(x, y, round * 0.93, (p) => {
          caller({ pen: p, tint, sky: (color) => p.flat(color, -1.1, -1.1, 2.2, 2.2) });
          if (line) handset(p, line, turn < 0.5 ? -0.74 : 0.74, 0.12 + side * 0.16, 0.62, turn < 0.5 ? 0.12 : Math.PI - 0.12);
          else p.flat(withAlpha(board, 0.3), -1.1, -1.1, 2.2, 2.2);
        }, 0, false, 0.055));
        pen.stroke(ink, 0.006, inner);
        // The lamp burns while the line is busy.
        const [lx, ly] = [x - round * 0.86, y + round * 0.98];
        if (line) {
          pen.disc(withAlpha(lit, 0.28), lx, ly, 0.045);
          if (glow < 0.7) for (let k = 0; k < 8; k++) pen.line(lit, 0.007, polar(0.036, k * 0.785, lx, ly), polar(0.052, k * 0.785, lx, ly));
        }
        pen.ball(line ? lit : deep(look, lit, 0.62), lx, ly, 0.022, 0.022, 0, 0.007);
        pen.ball(brass, x, top + socketY, 0.034, 0.034, 0, 0.007);
        pen.disc(ink, x, top + socketY, 0.018);
      }

      // ── The desk
      pen.flat(wall, -reach, top + desk, reach * 2, floor - desk);
      for (let i = Math.floor((-halfX - shift) / (pitch * 0.5)) - 1; i * pitch * 0.5 + shift < halfX + 0.2; i++) pen.box(lerpColor(wall, look.single ? ink : other, night ? 0.24 : 0.2), shift + i * pitch * 0.5 + 0.018, top + desk + 0.1, pitch * 0.5 - 0.036, floor - desk - 0.14, 0.012, 0.004);
      pen.flat(withAlpha(ink, 0.3), -reach, top + desk + 0.05, reach * 2, 0.036);
      pen.flat(light(look, wood, 0.34), -reach, top + desk - 0.028, reach * 2, 0.034);
      pen.flat(wood, -reach, top + desk + 0.006, reach * 2, 0.05);
      pen.line(ink, 0.006, [-reach, top + desk + 0.056], [reach, top + desk + 0.056]);
      pen.line(ink, 0.006, [-reach, top + desk - 0.028], [reach, top + desk - 0.028]);
      // Plugs that wait on the desk
      for (let i = Math.floor((-halfX - shift) / 0.075) - 1; i * 0.075 + shift < halfX + 0.1; i++) {
        const [there, paint] = rolls(lampAt(row, i, 7), 2);
        if (there < 0.6) plugAt(pen, toned(look, pick(colors, paint), night ? 0.66 : 0.52), shift + i * 0.075, top + desk - 0.05, 0);
      }

      // ── Cords, each a true line from socket to socket
      const lines = cords.map(({ a, b, color, sag }) => {
        const [x0, x1, y] = [shift + a * pitch, shift + b * pitch, top + socketY];
        const steps = 18;
        const path = Array.from({ length: steps + 1 }, (_, k): Dot => {
          const t = k / steps;
          return [mix(x0, x1, t), y + 0.05 + sag * (1 - Math.abs(2 * t - 1) ** 2.5)];
        });
        return { path, color, x0, x1, y };
      }).filter(({ x0, x1 }) => x1 > -halfX - 0.1 && x0 < halfX + 0.1);
      for (const { path } of lines) pen.curve(withAlpha(ink, 0.34), 0.034, path.map(([x, y]): Dot => [x + 0.016, y + 0.036]));
      const thick = Math.max(0.036, 3 / unit);
      for (const { path, color, x0, x1, y } of lines) {
        pen.curve(deep(look, color, 0.78), thick + Math.max(0.013, 1.8 / unit), path);
        pen.curve(color, thick, path);
        if (unit > 110) {
          ctx.setLineDash([0.012, 0.016]);
          pen.curve(deep(look, color, 0.34), thick * 0.42, path.map(([px, py]): Dot => [px, py + thick * 0.2]));
          ctx.setLineDash([]);
          pen.curve(light(look, color, 0.6), thick * 0.18, path.map(([px, py]): Dot => [px, py - thick * 0.24]));
        }
        for (const [x, lean] of [[x0, -0.16], [x1, 0.16]]) pen.at(x, y, 1.35, (p) => {
          p.box(near(look, 45, 0.8), -0.012, -0.012, 0.024, 0.03, 0.006, 0.005);
          p.box(color, -0.019, 0.004, 0.038, 0.062, [0.008, 0.008, 0.018, 0.018], 0.007);
          p.flat(light(look, color, 0.55), -0.012, 0.012, 0.007, 0.042, 0.003);
        }, lean);
      }

      // ── Floor and operators
      const tile = night ? toned(look, lerpColor(pale, hue, 0.4), 0.5) : lerpColor(pale, hue, look.single ? 0.1 : 0.14);
      const tile2 = night ? toned(look, hue, 0.26) : toned(look, look.single ? ink : hue, 0.34);
      pen.flat(tile, -reach, top + floor - 0.06, reach * 2, 0.19);
      for (let j = 0; j < 2; j++) for (let i = Math.floor(-reach / 0.17) - 2; i * 0.17 < reach + 0.2; i++) if (wrap(i + j, 2) === 0) {
        const [y0, y1] = [top + floor - 0.06 + j * 0.08, top + floor + 0.02 + j * 0.11];
        const lean = (y: number) => (y - top - floor) * 0.5;
        pen.facet(tile2, [i * 0.17 + lean(y0), y0], [(i + 1) * 0.17 + lean(y0), y0], [(i + 1) * 0.17 + lean(y1), y1], [i * 0.17 + lean(y1), y1]);
      }
      pen.line(ink, 0.006, [-reach, top + floor - 0.06], [reach, top + floor - 0.06]);
      pen.flat(deep(look, wood, 0.35), -reach, top + floor + 0.09, reach * 2, 0.045);

      const seatShift = shift + seatRoll * seatGap;
      const lively = colors;
      for (let i = Math.floor((-halfX - seatShift) / seatGap) - 1; i * seatGap + seatShift < halfX + 0.5; i++) {
        const [there, dress, act, move, cushion, extra, extraKind, mood] = rolls(seatAt(row, i), 8);
        const [x, y] = [seatShift + i * seatGap + (move - 0.5) * 0.06, top + floor + 0.02];
        const wear = wearOf(look, forkRand(() => dress), wall, lively);
        const cup = distinct(wear.hair, [near(look, 8, 0.52), ...lively, pale], 90);
        const pad = lively[Math.floor(cushion * lively.length)];
        const trio = [lively[i % 2 === 0 ? 0 : 1 % lively.length], pale, lively[wrap(i + 2, lively.length)]];
        pen.disc(withAlpha(ink, 0.3), x, y, 0.13, 0.022);
        pen.at(x, y, 0.72, (seat) => {
          stool(seat, pad, brass);
          if (there > operators) {
            // Somebody else likes the warm seat
            const fur = distinct(wall, [cushion < 0.5 ? ink : near(look, 28, 0.5), ink, pale], 90);
            seat.limb(fur, [[0.08, -0.46], [0.18, -0.4], [0.16, -0.26]], [0.026, 0.024, 0.016]);
            seat.blob(fur, [[-0.15, -0.42], [-0.12, -0.52], [0.02, -0.56], [0.14, -0.5], [0.15, -0.42]]);
            seat.blob(fur, [[-0.21, -0.56], [-0.16, -0.52], [-0.1, -0.52], [-0.05, -0.56], [-0.05, -0.47], [-0.13, -0.43], [-0.21, -0.47]]);
            for (const k of [-0.16, -0.1]) seat.arc(distinct(fur, [pale, ink]), 0.009, k, -0.495, 0.016, 0.2, Math.PI - 0.2);
            return;
          }
          const kind = wrap(i * 5 + row * 3, 9);
          if (kind === 4) knitter(seat, { ...wear, beard: 0 }, trio, cup);
          else if (kind === 7) octopus(seat, distinct(panel, [near(look, 300, 0.6), near(look, 340, 0.62), pale], 80), [...lively, pale], brass);
          else {
            const pose = pick(WORK, act);
            const paint = lively[wrap(i + 1, lively.length)];
            // The hand that reaches up holds a plug on its cord.
            for (const hand of pose.hands) if (hand[1] < -0.8) {
              for (const [tone, w] of [[ink, 0.034], [paint, 0.02]] as const) seat.curve(tone, w, [hand, [hand[0] * 1.35, hand[1] + 0.2], [hand[0] * 1.2, -0.5]]);
              plugAt(seat, paint, hand[0], hand[1] - 0.03, 0);
            }
            drawPerson(seat, { ...wear, beard: act < 0.5 ? 0 : wear.beard }, pose, { mood: pick(['open', 'smile', 'laugh', 'calm'] as const, mood), hat: (h) => headset(h, cup, pose.face, !!pose.back) });
          }
        }, 0, false, 0.014);

        // Between the stools: someone on roller skates, a pot of tea, a cat with a cord
        const [ex, ey] = [x + seatGap / 2, y + 0.045];
        if (extra > 0.62) continue;
        if (extraKind < 0.3) {
          const boss = wearOf(look, forkRand(() => extraKind * 3), wall, lively);
          pen.disc(withAlpha(ink, 0.3), ex, ey, 0.12, 0.018);
          pen.at(ex, ey - 0.012, 0.6, (p) => {
            drawPerson(p, { ...boss, cut: 'coat', low: ink, shoe: distinct(boss.top, [near(look, 8, 0.5), pale], 80), cloth: 0 }, posed({ face: 0.8, hip: [-0.02, -0.46], neck: [0.05, -0.77], hands: [[-0.2, -0.66], [0.25, -0.66]], feet: [[-0.24, -0.09], [0.08, -0.02]], arms: [1, -1], legs: [-1, -1] }), {
              hat: (h) => headset(h, cup, 0.8, false),
              held: [null, (h) => {
                h.box(pale, -0.02, -0.075, 0.14, 0.02, 0.01, 0.01);
                h.form(near(look, 8, 0.52), (c) => {
                  c.moveTo(0.01, -0.15);
                  c.lineTo(0.09, -0.15);
                  c.quadraticCurveTo(0.09, -0.075, 0.05, -0.075);
                  c.quadraticCurveTo(0.01, -0.075, 0.01, -0.15);
                }, 0.01);
                h.curve(pale, 0.012, [[0.05, -0.17], [0.07, -0.2], [0.04, -0.23], [0.06, -0.26]]);
              }],
            });
            for (const [fx, fy] of [[-0.24, -0.09], [0.08, -0.02]]) for (const w of [-0.02, 0.055]) p.ball(brass, fx + w, fy + 0.02, 0.018, 0.018, 0, 0.01);
          }, 0, move < 0.5, 0.014);
        } else if (extraKind < 0.65) pen.at(ex, ey, 0.19, (p) => {
          // A tea trolley's worth of tea
          const pot = lively[Math.floor(extraKind * 17) % lively.length];
          p.disc(withAlpha(ink, 0.3), 0, 0, 0.5, 0.08);
          p.box(wood, -0.42, -0.34, 0.84, 0.34, 0.03, 0.04);
          p.arc(ink, 0.1, 0.34, -0.62, 0.15, -1.4, 1.4);
          p.limb(pot, [[-0.24, -0.5], [-0.46, -0.62], [-0.52, -0.82]], [0.09, 0.06, 0.05], 0.05);
          p.ball(pot, 0, -0.6, 0.34, 0.27, 0, 0.05);
          p.ball(pale, 0, -0.88, 0.16, 0.06, 0, 0.05);
          p.disc(ink, 0, -0.96, 0.05);
        });
        else {
          const fur = distinct(tile, [near(look, 28, 0.46), ink, pale], 100);
          pen.at(ex, ey, 0.26, (p) => {
            for (const [tone, w] of [[ink, 0.1], [lively[wrap(i, lively.length)], 0.055]] as const) p.curve(tone, w, [[-0.9, 0.02], [-0.6, 0.08], [-0.44, -0.12], [-0.3, -0.2]]);
            p.limb(fur, [[0.2, -0.08], [0.5, -0.06], [0.56, -0.3], [0.44, -0.42]], [0.07, 0.06, 0.05, 0.035]);
            p.blob(fur, [[-0.08, -0.6], [0.12, -0.56], [0.3, -0.24], [0.28, 0], [-0.2, 0], [-0.16, -0.3]]);
            p.limb(fur, [[-0.08, -0.36], [-0.28, -0.22]], [0.055, 0.05]);
            p.blob(fur, [[-0.28, -0.96], [-0.12, -0.86], [0.06, -0.86], [0.2, -0.96], [0.2, -0.64], [0.06, -0.52], [-0.14, -0.52], [-0.28, -0.64]]);
            for (const k of [-0.14, 0.05]) p.disc(distinct(fur, [near(look, 70, 0.86), pale], 80), k, -0.72, 0.035, 0.045);
          }, 0, false, 0.03);
        }
      }
    }
    ctx.restore();
  },
};
