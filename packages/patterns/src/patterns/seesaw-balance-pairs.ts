import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boardSize', label: 'Board Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'balance', label: 'Balance (hopeless to perfect)', min: 0, max: 1, step: 0.05, defaultValue: 0.3 },
  { type: 'slider', key: 'players', label: 'Players (few to many)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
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

// ── A seesaw: the board is 2 long and turns about (0, -PIVOT), the ground is y = 0 ─────────

const PIVOT = 0.34;
const STEEP = 0.33;
interface Play {
  pen: Pen;
  own: readonly number[];
  color: (index: number) => string;
  who: (index: number, change?: Partial<Wear>) => Wear;
  ground: string;
  /** 0 to 1 */
  crowd: number;
}
/** One side of a board: the pen stands on the board, y = 0 is its upper edge, x points away from the middle */
type Side = (pen: Pen, play: Play) => void;
interface Pair {
  heavy: Side;
  light: Side;
  /** Which side goes down when it is a joke */
  joke?: boolean;
  /** How far down, 1 is all the way */
  weight?: number;
  /** In the middle */
  mid?: Side;
}

const seat = (play: Play, pen: Pen, index: number, x: number, change: Partial<Wear> = {}, extra: Extras = {}, pose: Partial<Pose> = {}, size = 0.56) =>
  pen.at(x, 0, size, (p) => drawPerson(p, play.who(index, change), posed({ face: -1, hip: [0, -0.07], neck: [0.04, -0.4], hands: [[-0.2, -0.13], [-0.16, -0.1]], feet: [[-0.13, 0.22], [-0.05, 0.25]], legs: [1, 1], arms: [-1, -1], ...pose }), extra), 0, false, 0.01 / size);
const onFeet = (play: Play, pen: Pen, index: number, x: number, y: number, pose: Partial<Pose>, extra: Extras = {}, change: Partial<Wear> = {}, size = 0.56) =>
  pen.at(x, y, size, (p) => drawPerson(p, play.who(index, change), posed(pose), extra), 0, false, 0.01 / size);

// Animals and things. Each stands at y = 0 and is about one unit tall, and looks to the left, to the middle.

function elephant(pen: Pen, skin: string, cloth: string) {
  const { look } = pen;
  const dark = deep(look, skin, 0.22);
  for (const x of [0.02, 0.62]) pen.box(dark, x, -0.3, 0.17, 0.3, 0.05);
  pen.limb(skin, [[0.8, -0.62], [0.94, -0.46], [0.92, -0.3]], [0.03, 0.022, 0.016]);
  pen.blob(skin, [[-0.1, -0.5], [0.05, -0.84], [0.46, -0.94], [0.8, -0.76], [0.86, -0.4], [0.7, -0.24], [0.3, -0.2], [0, -0.26]]);
  for (const x of [-0.08, 0.48]) {
    pen.box(skin, x, -0.32, 0.19, 0.32, 0.06);
    for (const d of [0.04, 0.09, 0.14]) pen.disc(light(look, skin, 0.5), x + d, -0.025, 0.02, 0.025);
  }
  pen.form(cloth, (c) => {
    c.moveTo(0.2, -0.92);
    c.quadraticCurveTo(0.46, -0.99, 0.66, -0.88);
    c.lineTo(0.7, -0.5);
    c.quadraticCurveTo(0.44, -0.44, 0.2, -0.52);
    c.closePath();
  });
  pen.curve(light(look, cloth, 0.5), 0.03, [[0.22, -0.58], [0.45, -0.51], [0.67, -0.56]]);
  // The trunk is up, out of worry
  pen.limb(skin, [[-0.32, -0.62], [-0.52, -0.5], [-0.62, -0.72], [-0.52, -0.92]], [0.1, 0.075, 0.055, 0.045]);
  pen.blob(skin, [[-0.46, -0.72], [-0.34, -0.98], [-0.08, -1.02], [0.08, -0.84], [0.04, -0.56], [-0.18, -0.46], [-0.4, -0.52]]);
  pen.blob(dark, [[-0.06, -0.98], [0.2, -1.04], [0.32, -0.8], [0.2, -0.52], [0.02, -0.56], [-0.08, -0.74]]);
  pen.disc(look.ink, -0.27, -0.8, 0.028, 0.034);
  pen.arc(look.ink, 0.022, -0.27, -0.9, 0.05, 3.7, 5.4);
  pen.limb(look.pale, [[-0.3, -0.56], [-0.42, -0.48], [-0.46, -0.54]], [0.03, 0.025, 0.012]);
}

function mouse(pen: Pen, coat: string, shirt?: string) {
  const { look } = pen;
  const pink = distinct(coat, [near(look, 350, 0.72), look.pale], 50);
  pen.curve(pink, 0.05, [[0.24, -0.08], [0.5, -0.04], [0.62, -0.24]]);
  pen.blob(coat, [[-0.2, -0.02], [-0.24, -0.4], [0, -0.62], [0.24, -0.4], [0.26, -0.02]]);
  if (shirt) pen.blob(shirt, [[-0.21, -0.12], [-0.22, -0.4], [0.02, -0.52], [0.23, -0.4], [0.25, -0.12]]);
  pen.ball(pink, 0.12, -0.92, 0.17);
  pen.blob(coat, [[-0.42, -0.62], [-0.16, -0.88], [0.14, -0.84], [0.22, -0.62], [0.02, -0.46], [-0.24, -0.5]]);
  pen.ball(pink, -0.08, -0.93, 0.16);
  pen.disc(distinct(coat, [look.ink, look.pale], 90), -0.2, -0.69, 0.035, 0.045);
  pen.disc(look.ink, -0.43, -0.62, 0.045);
  for (const x of [-0.12, 0.1]) pen.ball(pink, x, -0.02, 0.08, 0.04);
}

function cat(pen: Pen, coat: string, asleep = false) {
  const { look } = pen;
  const mark = distinct(coat, [look.ink, look.pale], 85);
  const dark = lerpColor(coat, mark, 0.35);
  pen.limb(coat, [[0.3, -0.08], [0.56, -0.02], [0.62, 0.3], [0.48, 0.46]], [0.06, 0.055, 0.05, 0.035]);
  pen.blob(coat, [[-0.24, 0], [-0.26, -0.3], [-0.12, -0.6], [0.16, -0.6], [0.36, -0.34], [0.38, 0]]);
  for (const y of [-0.5, -0.36, -0.22]) pen.limb(dark, [[0.36, y + 0.08], [0.2, y]], [0.022, 0.012], 0);
  for (const x of [-0.12, 0.06]) pen.limb(coat, [[x, -0.34], [x, -0.03]], [0.06, 0.055]);
  pen.form(coat, (c) => {
    c.moveTo(-0.38, -1.1);
    c.lineTo(-0.2, -0.95);
    c.lineTo(0.08, -0.95);
    c.lineTo(0.24, -1.1);
    c.quadraticCurveTo(0.36, -0.5, -0.07, -0.5);
    c.quadraticCurveTo(-0.5, -0.5, -0.38, -1.1);
  });
  for (const x of [-0.2, 0.06]) if (asleep) pen.arc(mark, 0.03, x, -0.78, 0.055, 0.15, Math.PI - 0.15);
  else {
    pen.disc(distinct(coat, [near(look, 60, 0.8), look.pale], 60), x, -0.77, 0.06, 0.05);
    pen.disc(look.ink, x, -0.77, 0.018, 0.048);
    pen.line(mark, 0.028, [x - 0.06, -0.835], [x + 0.06, -0.825]);
  }
  pen.disc(near(look, 350, 0.62), -0.07, -0.68, 0.034, 0.025);
  pen.arc(mark, 0.022, -0.115, -0.655, 0.045, 0.2, 2.4);
  pen.arc(mark, 0.022, -0.025, -0.655, 0.045, 0.75, 2.9);
  for (const side of [-1, 1]) for (const d of [-0.03, 0.05]) pen.line(mark, 0.012, [-0.07 + side * 0.16, -0.67 + d * 0.4], [-0.07 + side * 0.36, -0.68 + d]);
}

function hippo(pen: Pen, skin: string, suit: string) {
  const { look } = pen;
  pen.blob(skin, [[-0.3, 0], [-0.36, -0.36], [-0.1, -0.7], [0.36, -0.68], [0.56, -0.3], [0.5, 0]]);
  pen.blob(suit, [[-0.33, -0.08], [-0.35, -0.34], [-0.2, -0.54], [0.1, -0.5], [0.42, -0.54], [0.55, -0.28], [0.51, -0.06]]);
  for (const [x, y] of [[-0.2, -0.36], [0.02, -0.18], [0.26, -0.38], [0.4, -0.16], [-0.18, -0.12], [0.08, -0.4]]) pen.disc(distinct(suit, [look.pale, look.ink], 80), x, y, 0.035);
  pen.blob(skin, [[-0.62, -0.74], [-0.56, -0.92], [-0.3, -0.98], [-0.1, -1.14], [0.18, -1.06], [0.24, -0.78], [0, -0.6], [-0.4, -0.56]]);
  for (const x of [-0.06, 0.16]) pen.ball(skin, x, -1.12, 0.05, 0.06);
  pen.disc(look.ink, -0.1, -0.96, 0.028, 0.034);
  for (const x of [-0.52, -0.42]) pen.disc(deep(look, skin, 0.45), x, -0.86, 0.022, 0.028);
  pen.curve(deep(look, skin, 0.6), 0.022, [[-0.58, -0.68], [-0.34, -0.66], [-0.14, -0.74]]);
  pen.limb(skin, [[-0.2, -0.44], [-0.42, -0.34], [-0.44, -0.16]], [0.08, 0.07, 0.06]);
  pen.ball(skin, -0.2, 0.0, 0.14, 0.08);
  pen.ball(skin, 0.24, 0.0, 0.14, 0.08);
}

function bird(pen: Pen, coat: string) {
  const { look } = pen;
  for (const x of [-0.05, 0.1]) pen.line(near(look, 35, 0.55), 0.04, [x, -0.2], [x, 0]);
  pen.blob(coat, [[0.62, -0.3], [0.26, -0.52], [-0.06, -0.86], [-0.34, -0.78], [-0.36, -0.46], [-0.14, -0.18], [0.2, -0.18]]);
  pen.blob(deep(look, coat, 0.25), [[0.5, -0.32], [0.14, -0.52], [-0.04, -0.38], [0.16, -0.24]]);
  pen.facet(near(look, 42, 0.6), [-0.35, -0.72], [-0.62, -0.62], [-0.36, -0.56]);
  pen.disc(distinct(coat, [look.ink, look.pale], 80), -0.22, -0.68, 0.045);
}

function pumpkin(pen: Pen, x: number, y: number, r: number, skin: string) {
  const { look } = pen;
  for (const d of [-0.62, 0.62, 0]) pen.ball(d ? deep(look, skin, 0.12) : skin, x + d * r, y - r * 0.8, r * (d ? 0.52 : 0.56), r * 0.8);
  pen.limb(near(look, 110, 0.4), [[x, y - r * 1.5], [x + r * 0.1, y - r * 1.85], [x + r * 0.4, y - r * 1.9]], [r * 0.12, r * 0.1, r * 0.08]);
}

function cakeTower(pen: Pen, icing: string, sponge: string, cherry: string) {
  const { look } = pen;
  pen.box(look.pale, -0.5, -0.05, 1, 0.05, 0.02);
  for (const [i, [w, h]] of [[0.42, 0.3], [0.3, 0.26], [0.18, 0.22]].entries()) {
    const y = -0.05 - [0, 0.3, 0.56][i];
    pen.box(i % 2 ? icing : sponge, -w, y - h, w * 2, h, 0.03);
    pen.form(i % 2 ? sponge : icing, (c) => {
      c.moveTo(-w - 0.02, y - h - 0.02);
      c.lineTo(w + 0.02, y - h - 0.02);
      const drops = 5 - i;
      for (let k = 0; k < drops; k++) {
        const [a, b] = [w + 0.02 - (k / drops) * (w * 2 + 0.04), w + 0.02 - ((k + 1) / drops) * (w * 2 + 0.04)];
        c.bezierCurveTo(a, y - h + 0.16, b, y - h + 0.16, b, y - h + 0.04);
      }
      c.closePath();
    });
  }
  pen.ball(cherry, 0, -0.9, 0.07);
  pen.curve(deep(look, cherry, 0.5), 0.02, [[0, -0.96], [0.03, -1.06], [0.1, -1.1]]);
}

function feather(pen: Pen, color: string) {
  const { look } = pen;
  pen.blob(color, [[-0.42, 0], [-0.24, -0.16], [0.16, -0.22], [0.5, -0.12], [0.3, 0.04], [-0.1, 0.08]]);
  pen.curve(deep(look, color, 0.45), 0.022, [[-0.62, 0.05], [-0.3, -0.03], [0.1, -0.09], [0.46, -0.11]]);
  for (const x of [-0.2, 0, 0.2]) {
    pen.line(deep(look, color, 0.3), 0.014, [x, -0.06 - x * 0.1], [x + 0.13, -0.17]);
    pen.line(deep(look, color, 0.3), 0.014, [x, -0.05 - x * 0.1], [x + 0.13, 0.01]);
  }
}

const hue = ({ pen: { look } }: Play, angle: number, level: number) => near(look, angle, level);
const PAIRS: readonly Pair[] = [
  // An elephant against as many mice as there are
  {
    heavy: (pen, play) => pen.at(0.38, 0, 0.84, (p) => elephant(p, distinct(play.ground, [lerpColor(hue(play, 215, 0.5), lerpColor(p.look.ink, p.look.pale, 0.55), 0.6), p.look.ink], 60), play.color(1))),
    light: (pen, play) => {
      const coat = distinct(play.ground, [lerpColor(p0(pen).ink, p0(pen).pale, 0.5), p0(pen).pale, p0(pen).ink], 70);
      const layers = [6, 5, 4, 3, 2, 1].slice(0, Math.round(mix(3, 6, play.crowd)));
      const base = layers.length;
      for (let row = 0; row < base; row++) for (let i = 0; i < base - row; i++) pen.at(0.66 + (i - (base - row - 1) / 2) * 0.14, -row * 0.155, 0.2, (p) => mouse(p, i % 3 === 1 ? lerpColor(coat, p.look.pale, 0.3) : coat, (i + row) % 2 ? play.color(i + row * 2) : undefined), 0, (i * 5 + row) % 4 === 0, 0.045);
      pen.line(p0(pen).ink, 0.012, [0.66, -base * 0.155 - 0.02], [0.66, -base * 0.155 - 0.2]);
      pen.poly(play.color(2), [[0.66, -base * 0.155 - 0.2], [0.82, -base * 0.155 - 0.155], [0.66, -base * 0.155 - 0.1]]);
    },
    weight: 0.35,
  },
  // The feather wins
  {
    heavy: (pen, play) => {
      pen.at(0.78, -0.05, 0.36, (p) => feather(p, distinct(play.ground, [p.look.pale, play.color(3), p.look.ink], 50)));
    },
    light: (pen, play) => {
      pen.at(0.72, 0, 0.74, (p) => cakeTower(p, hue(play, 345, 0.75), distinct(hue(play, 345, 0.75), [hue(play, 35, 0.5), p.look.pale, p.look.ink], 70), hue(play, 0, 0.5)));
      if (play.crowd > 0.5) onFeet(play, pen, 2, 0.28, 0, { face: 1, hands: [[0.14, -0.72], [0.18, -0.6]], feet: [[-0.07, 0], [0.08, 0]], arms: [1, 1] }, { mood: 'open', hat: (h) => chefHat(h) }, { child: false }, 0.42);
    },
    joke: true,
  },
  // Twins, and nobody goes up
  {
    heavy: (pen, play) => {
      const twin: Partial<Wear> = { ...play.who(0), style: 3, beard: 0, child: true, cut: 'dress' };
      seat(play, pen, 0, 0.72, twin, { mood: 'smile' });
    },
    light: (pen, play) => {
      const twin: Partial<Wear> = { ...play.who(0), style: 3, beard: 0, child: true, cut: 'dress', top: distinct(play.who(0).top, [play.color(2), play.color(3), play.color(4)], 90) };
      seat(play, pen, 0, 0.72, twin, { mood: 'laugh' });
    },
    weight: 0.12,
  },
  // One baby against the harvest
  {
    heavy: (pen, play) => {
      const { look } = pen;
      const wear = play.who(1, { child: true, style: 6, beard: 0, specs: false });
      pen.at(0.76, 0, 1, (p) => {
        for (const side of [-1, 1]) p.limb(wear.skin, [[side * 0.05, -0.08], [side * 0.17, -0.02], [side * 0.2, -0.08]], [0.04, 0.038, 0.032]);
        p.ball(look.pale, 0, -0.07, 0.13, 0.085);
        p.blob(wear.top, [[-0.09, -0.08], [-0.1, -0.24], [0, -0.28], [0.1, -0.24], [0.09, -0.08]]);
        for (const side of [-1, 1]) p.limb(wear.top, [[side * 0.08, -0.22], [side * 0.18, -0.26], [side * 0.22, -0.36]], [0.034, 0.03, 0.028]);
        for (const side of [-1, 1]) p.ball(wear.skin, side * 0.22, -0.37, 0.028);
        p.at(0, -0.4, 0.15, (h) => {
          drawHead(h, { ...wear, hair: lerpColor(wear.skin, look.ink, 0.12) }, 0, false, 'laugh');
          h.curve(deep(look, wear.hair, 0.3), 0.1, [[0, -0.98], [0.1, -1.24], [-0.1, -1.36]]);
        }, 0, false, 0.08);
      });
    },
    light: (pen, play) => {
      const orange = distinct(play.ground, [pen.look.single ? play.color(2) : toned(pen.look, lerpColor(nearestHue(pen.look.brights, 8), nearestHue(pen.look.brights, 45), 0.45), 0.55), play.color(2)], 60);
      const spots: Dot[] = [[0.42, 0], [0.7, 0], [0.96, 0], [0.56, -0.21], [0.83, -0.21], [0.7, -0.42]];
      for (const [i, [x, y]] of spots.slice(0, Math.round(mix(3, 6, play.crowd))).entries()) pumpkin(pen, x, y, 0.15, i % 3 === 1 ? light(pen.look, orange, 0.2) : i % 3 === 2 ? distinct(play.ground, [hue(play, 90, 0.5), orange], 60) : orange);
    },
    joke: true,
  },
  // The cat does not come down, the dog has time
  {
    heavy: (pen, play) => pen.at(0.74, 0, 0.72, (p) => waitingDog(p, distinct(play.ground, [hue(play, 30, 0.45), p.look.ink, p.look.pale], 80), play.color(1))),
    light: (pen, play) => pen.at(0.72, 0, 0.62, (p) => cat(p, distinct(play.ground, [play.color(2), play.color(3), p.look.ink], 90))),
  },
  // A bookworm and a strong man
  {
    heavy: (pen, play) => {
      const { look } = pen;
      const covers = [0, 1, 2, 3, 4].slice(0, Math.round(mix(2, 5, play.crowd)));
      for (const i of covers) {
        const [x, y, w] = [0.52 + ((i * 0.37) % 0.1), -i * 0.085, 0.36];
        pen.box(play.color(i), x, y - 0.085, w, 0.085, 0.015);
        pen.flat(look.pale, x + 0.02, y - 0.07, 0.04, 0.055);
        pen.line(light(look, play.color(i), 0.5), 0.012, [x + 0.1, y - 0.045], [x + w - 0.06, y - 0.045]);
      }
      const top = -covers.length * 0.085;
      pen.at(0.72, top, 1, (p) => seat(play, p, 3, 0, { child: true, specs: true, beard: 0 }, { mood: 'calm', held: [(h) => {
        h.poly(play.color(4), [[-0.16, -0.12], [0, -0.07], [0.16, -0.12], [0.16, 0.08], [0, 0.13], [-0.16, 0.08]]);
        h.line(look.pale, 0.016, [0, -0.06], [0, 0.12]);
      }, null] }, { hands: [[-0.2, -0.24], [-0.14, -0.24]], nod: -0.15 }));
    },
    light: (pen, play) => {
      const { look } = pen;
      const steel = distinct(play.ground, [lerpColor(look.ink, look.pale, 0.2), look.pale], 80);
      seat(play, pen, 4, 0.72, { child: false, beard: 1, style: 6, cut: 'trousers', cloth: 1, wide: 1.6 }, { mood: 'open' }, { face: 0, hands: [[-0.24, -0.76], [0.24, -0.76]], arms: [1, -1], neck: [0, -0.4], feet: [[-0.14, 0.24], [0.14, 0.24]], legs: [1, -1] }, 0.62);
      pen.at(0.72, -0.5, 1, (p) => {
        p.limb(steel, [[-0.34, 0], [0.34, 0]], [0.018, 0.018]);
        for (const side of [-1, 1]) p.ball(steel, side * 0.36, 0, 0.115);
        for (const side of [-1, 1]) p.arc(light(look, steel, 0.4), 0.018, side * 0.36, 0, 0.075, 3.4, 4.6);
      });
    },
    joke: true,
  },
  // Dancers know where the middle is
  {
    heavy: (pen, play) => pen.at(0.66, 0, 0.62, (p) => hippo(p, distinct(play.ground, [hue(play, 300, 0.55), hue(play, 215, 0.5), p.look.ink], 60), play.color(1))),
    light: (pen, play) => {
      const { look } = pen;
      const coat = distinct(play.ground, [play.color(3), play.color(4), look.pale], 80);
      for (const [i, x] of [0.36, 0.52, 0.68, 0.84, 0.98].slice(5 - Math.round(mix(2, 5, play.crowd))).entries()) pen.at(x, 0, 0.19, (p) => bird(p, i % 2 ? coat : play.color(i + 1)), 0, false, 0.05);
    },
    mid: (pen, play) => onFeet(play, pen, 5, 0, 0, { face: 0, hip: [0, -0.47], neck: [0, -0.79], hands: [[-0.31, -0.74], [0.31, -0.74]], feet: [[-0.01, 0], [0.13, -0.24]], legs: [0, -1], arms: [1, -1] }, { mood: 'closed' }, { child: false, cut: 'dress', beard: 0, style: 1 }, 0.6),
    weight: 0.9,
  },
  // They have brought everything for a long stay
  {
    heavy: (pen, play) => {
      const { look } = pen;
      const cloth = play.color(1);
      onFeet(play, pen, 1, 0.92, 0, { face: -1, hip: [0, -0.07], neck: [0.02, -0.4], hands: [[-0.2, -0.3], [0.1, -0.1]], feet: [[-0.2, 0.2], [-0.12, 0.22]], legs: [1, 1], arms: [-1, 1] }, { mood: 'smile', held: [(p) => cup(p, play.color(3)), null] }, { child: false, wide: 1.3 });
      pen.box(cloth, 0.46, -0.24, 0.3, 0.24, 0.02);
      for (const x of [0.53, 0.61, 0.69]) pen.line(light(look, cloth, 0.55), 0.02, [x, -0.23], [x, -0.01]);
      pen.ball(play.color(2), 0.6, -0.31, 0.085, 0.07);
      pen.curve(play.color(2), 0.022, [[0.52, -0.31], [0.47, -0.36], [0.45, -0.37]]);
      pen.arc(play.color(2), 0.018, 0.69, -0.31, 0.035, -1.4, 1.4);
    },
    light: (pen, play) => {
      const { look } = pen;
      const wood = hue(play, 32, 0.5);
      onFeet(play, pen, 2, 0.88, 0, { face: -1, hip: [0, -0.07], neck: [0.02, -0.4], hands: [[-0.18, -0.34], [-0.1, -0.1]], feet: [[-0.2, 0.2], [-0.12, 0.22]], legs: [1, 1], arms: [-1, 1] }, { mood: 'smile', held: [(p) => cup(p, play.color(4)), null] }, { child: false });
      if (play.crowd > 0.4) {
        pen.line(wood, 0.022, [0.42, 0], [0.42, -0.5]);
        pen.form(play.color(2), (c) => {
          c.moveTo(0.18, -0.42);
          c.quadraticCurveTo(0.42, -0.74, 0.66, -0.42);
          c.quadraticCurveTo(0.42, -0.5, 0.18, -0.42);
        });
        pen.disc(look.pale, 0.42, -0.57, 0.03);
      }
    },
    weight: 0.25,
  },
  // The last one always sits too far out
  {
    heavy: (pen, play) => {
      const count = Math.round(mix(2, 4, play.crowd));
      for (let i = 0; i < count; i++) seat(play, pen, i, 0.94 - i * 0.2, { child: i % 2 === 0, beard: 0 }, { mood: pick(['laugh', 'smile', 'open', 'laugh'] as const, i / 4) }, { hands: [[-0.22, -0.26], [-0.18, -0.2]] }, i % 2 ? 0.56 : 0.48);
    },
    light: (pen, play) => seat(play, pen, 5, 0.8, { child: true, beard: 0 }, { mood: 'open' }, { hip: [0.02, -0.2], neck: [0.1, -0.5], hands: [[-0.16, -0.02], [-0.1, 0]], feet: [[0.2, -0.36], [0.28, -0.24]], legs: [1, 1], arms: [-1, -1] }, 0.5),
  },
  // One board rests on the other
  {
    heavy: (pen, play) => {
      const count = play.crowd > 0.55 ? 2 : 1;
      for (let i = 0; i < count; i++) seat(play, pen, i + 1, 0.86 - i * 0.24, { child: false, wide: 1.4 }, { mood: i ? 'laugh' : 'smile' }, {}, 0.6);
    },
    light: (pen, play) => pen.at(0.66, 0, 0.42, (p) => {
      const { look } = p;
      const stand = play.color(3);
      p.poly(stand, [[0, -0.36], [0.24, 0], [-0.24, 0]], 0.028);
      p.at(0, -0.36, 1, (q) => {
        q.at(-0.72, -0.04, 0.62, (c) => cat(c, distinct(play.ground, [play.color(4), look.ink, look.pale], 90), true), 0, true, 0.045);
        for (const [i, x] of [0.5, 0.72, 0.94].slice(0, Math.round(mix(1, 3, play.crowd))).entries()) q.at(x, -0.04, 0.36, (b) => bird(b, play.color(i + 2)), 0, false, 0.07);
        q.box(play.color(1), -1.05, -0.04, 2.1, 0.12, 0.05, 0.028);
      }, -0.2);
      p.ball(look.pale, 0, -0.34, 0.06, 0.06, 0, 0.028);
    }),
  },
  // Whose stone is it
  {
    heavy: (pen, play) => {
      const { look } = pen;
      const rock = distinct(play.ground, [lerpColor(look.ink, look.pale, 0.45), look.ink], 60);
      pen.blob(rock, [[0.38, 0], [0.4, -0.3], [0.58, -0.52], [0.84, -0.48], [1.04, -0.24], [1.02, 0]]);
      pen.facet(light(look, rock, 0.25), [0.48, -0.3], [0.6, -0.46], [0.78, -0.44], [0.7, -0.28]);
      pen.curve(deep(look, rock, 0.4), 0.018, [[0.78, -0.42], [0.84, -0.28], [0.78, -0.16], [0.86, -0.06]]);
      pen.at(0.72, -0.5, 0.2, (p) => bird(p, play.color(1)), 0, false, 0.05);
    },
    light: (pen, play) => {
      onFeet(play, pen, 1, 0.84, 0, { face: -1, hip: [0, -0.36], neck: [-0.02, -0.68], hands: [[-0.2, -0.86], [0.2, -0.84]], feet: [[-0.12, 0], [0.1, 0]], legs: [1, -1], arms: [-1, -1] }, { mood: 'open' }, { child: false }, 0.6);
      if (play.crowd > 0.45) onFeet(play, pen, 2, 0.5, 0, { face: -1, hands: [[-0.12, -0.52], [0.14, -0.52]], arms: [1, -1] }, { mood: 'sour' }, { child: true, beard: 0 }, 0.5);
    },
  },
];
const p0 = (pen: Pen) => pen.look;

function chefHat(pen: Pen) {
  const { pale } = pen.look;
  for (const [x, y, r] of [[-0.6, -1.6, 0.5], [0.6, -1.6, 0.5], [0, -1.85, 0.6]]) pen.ball(pale, x, y, r);
  pen.box(pale, -0.8, -1.5, 1.6, 0.85, 0.1);
}
function cup(pen: Pen, color: string) {
  pen.box(color, -0.07, -0.1, 0.12, 0.11, [0, 0, 0.04, 0.04]);
  pen.arc(color, 0.02, 0.06, -0.05, 0.03, -1.4, 1.4);
}
function waitingDog(pen: Pen, coat: string, collar: string) {
  const { look } = pen;
  const dark = deep(look, coat, 0.35);
  const line = distinct(coat, [look.ink, look.pale], 80);
  pen.limb(coat, [[0.3, -0.06], [0.52, -0.1], [0.62, -0.26]], [0.05, 0.045, 0.03]);
  pen.blob(coat, [[-0.22, 0], [-0.24, -0.34], [-0.1, -0.64], [0.12, -0.62], [0.36, -0.28], [0.36, 0]]);
  pen.blob(dark, [[0.1, 0], [0.12, -0.24], [0.3, -0.26], [0.38, 0]], 0.02);
  for (const x of [-0.16, 0]) pen.limb(coat, [[x, -0.4], [x - 0.02, -0.03]], [0.065, 0.055]);
  pen.limb(collar, [[-0.24, -0.58], [0, -0.52], [0.16, -0.6]], [0.035, 0.035, 0.035]);
  pen.blob(coat, [[-0.6, -0.78], [-0.34, -0.96], [-0.12, -1.12], [0.14, -1.04], [0.22, -0.78], [0.04, -0.6], [-0.3, -0.6], [-0.54, -0.64]]);
  pen.blob(dark, [[0.02, -1.08], [0.26, -1.0], [0.34, -0.7], [0.22, -0.54], [0.1, -0.7]]);
  pen.disc(look.ink, -0.6, -0.8, 0.055, 0.045);
  pen.disc(line, -0.2, -0.88, 0.032, 0.04);
  pen.curve(line, 0.022, [[-0.52, -0.66], [-0.36, -0.68], [-0.24, -0.74]]);
}

/** Beside the seesaw, about half a unit wide, 0.3 high */
const EXTRAS: readonly ((play: Play) => void)[] = [
  ({ pen, color }) => {
    const { look } = pen;
    pen.poly(color(3), [[-0.1, -0.16], [0.1, -0.16], [0.08, 0], [-0.08, 0]]);
    pen.arc(look.night ? look.pale : look.ink, 0.012, 0, -0.16, 0.09, Math.PI, 0);
    pen.limb(color(1), [[0.2, 0.01], [0.3, -0.16]], [0.012, 0.012]);
    pen.blob(color(1), [[0.27, -0.14], [0.36, -0.12], [0.36, -0.26], [0.29, -0.28]]);
  },
  ({ pen, color }) => {
    pen.ball(color(2), 0, -0.13, 0.13);
    pen.clip((c) => c.arc(0, -0.13, 0.13, 0, TAU), () => {
      pen.facet(distinct(color(2), [pen.look.pale, pen.look.ink], 60), [-0.05, -0.3], [0.05, -0.3], [0.08, 0.03], [-0.08, 0.03]);
    });
  },
  (play) => {
    const { pen, who } = play;
    onFeet(play, pen, 9, 0, 0, { face: 1, hands: [[0.1, -0.52], [0.16, -0.6]], feet: [[-0.07, 0], [0.08, 0]], arms: [1, 1] }, { mood: 'open' }, { ...who(9), child: true, beard: 0 }, 0.42);
  },
  (play) => play.pen.at(0, 0, 0.3, (p) => cat(p, distinct(play.ground, [play.color(1), p.look.ink, p.look.pale], 90), true), 0, false, 0.035),
  (play) => play.pen.at(0, 0, 0.17, (p) => bird(p, distinct(play.ground, [play.color(2), p.look.ink], 80)), 0, true, 0.055),
];

export const seesawBalancePairs: PatternGenerator = {
  name: 'seesaw-balance-pairs',
  displayName: 'Seesaw Balance Pairs',
  description: 'Seesaws in perfect or hopeless balance: an elephant against a pyramid of mice, a cake against a feather that wins, twins, the whole harvest against one baby, and a cat that has decided not to come down.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const [places, order, people, bits] = [forkPlaces(rand), forkRand(rand), forkPlaces(rand), forkPlaces(rand)];
    const [slideX, slideY, firstPair, firstColor, firstExtra] = rolls(order, 5);
    const boardSize = getParam(options, paramDefs, 'boardSize');
    const balance = getParam(options, paramDefs, 'balance');
    const crowd = getParam(options, paramDefs, 'players');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), boardSize * 0.33, 96);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // Stripes of lawn and sand
    const lawn = look.single ? lerpColor(bg, brights[0], night ? 0.26 : 0.24) : lerpColor(bg, near(look, 130, night ? 0.3 : 0.78), night ? 0.62 : 0.72);
    const sand = look.single ? lerpColor(bg, brights[0], night ? 0.12 : 0.1) : lerpColor(bg, near(look, 42, night ? 0.26 : 0.86), night ? 0.5 : 0.62);
    ctx.fillStyle = lawn;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [stepX, stepY] = [2.5, 1.3];
    const [cols, rows] = [Math.ceil(halfX / stepX) + 2, Math.ceil(halfY / stepY) + 2];
    for (let row = -rows; row <= rows; row++) {
      const y = (row + slideY - 0.5) * stepY + 0.55;
      if (y < -halfY - 0.5 || y > halfY + 1.4) continue;
      const sandy = wrap(row, 2) === 1;
      const ground = sandy ? sand : lawn;
      const shown = brights.filter((color) => contrastRatio(color, sand) >= 1.35 && contrastRatio(color, lawn) >= 1.25);
      // One colour in the dark needs all of its light
      const pool = look.single && night ? [0.86, 0.64, 1].map((by) => lerpColor(ink, pale, by)) : shown.length > 1 ? shown : [...shown, night ? pale : ink, lerpColor(ink, pale, 0.5)];
      const top = y - stepY + 0.24;
      ctx.fillStyle = ground;
      ctx.beginPath();
      ctx.moveTo(-halfX - 1, y + stepY);
      const from = Math.floor(-halfX / 0.6) - 1;
      for (let i = from; i * 0.6 < halfX + 1.2; i++) ctx.lineTo(i * 0.6, top + Math.sin(i * 1.3 + row * 2) * 0.035);
      ctx.lineTo(halfX + 1.2, y + stepY);
      ctx.fill();
      // Tufts or ripples
      const mark = lerpColor(ground, night ? pale : ink, night ? 0.13 : 0.1);
      for (let i = from; i * 0.6 < halfX + 0.6; i++) for (const k of [0, 1, 2]) {
        const own = rolls(bits(i * 3 + k, row), 2);
        const [bx, by] = [(i + own[0]) * 0.6, top + 0.12 + (k + own[1] * 0.8) * 0.4];
        if (sandy) pen.curve(mark, 0.013, [[bx - 0.08, by], [bx - 0.03, by - 0.02], [bx + 0.03, by + 0.01], [bx + 0.08, by - 0.01]]);
        else for (const lean of [-0.05, 0, 0.05]) pen.line(mark, 0.013, [bx + lean * 0.3, by], [bx + lean, by - 0.07]);
      }
      const shade = lerpColor(ground, night ? '#000000' : ink, night ? 0.32 : 0.16);
      for (let col = -cols; col <= cols; col++) {
        const own = rolls(places(col, row), 12);
        const x = (col + slideX - 0.5 + (wrap(row, 2) ? 0.5 : 0)) * stepX + (own[8] - 0.5) * 0.14;
        if (Math.abs(x) > halfX + 1.7) continue;
        const color = (index: number) => pool[wrap(index + col + row * 2 + Math.floor(firstColor * 7), pool.length)];
        const { heavy, light: raised, weight = 1, mid } = PAIRS[wrap(col * 3 + row * 4 + Math.floor(firstPair * PAIRS.length), PAIRS.length)];
        const down = own[0] < 0.5 ? -1 : 1;
        const lean = down * STEEP * weight * (1 - balance * 0.92);
        const yy = y + (own[9] - 0.5) * 0.1;
        const makePlay = (p: Pen): Play => ({
          pen: p,
          own,
          color,
          ground,
          crowd,
          who: (index, change) => {
            const wear = wearOf(look, people(col * 12 + index, row), ground, pool);
            const young = change?.child ?? wear.child;
            return { ...wear, ...(young ? { style: wear.style % 6, hair: distinct(wear.skin, [look.hairs[wrap(index + col, 5)], ...look.hairs], 55) } : {}), ...change };
          },
        });
        pen.at(x + stepX / 2 + (own[7] - 0.5) * 0.12, yy - 0.06, 1, (p) => {
          p.disc(shade, 0.03, 0.01, 0.2, 0.035);
          EXTRAS[wrap(col * 2 + row * 3 + Math.floor(firstExtra * EXTRAS.length), EXTRAS.length)](makePlay(p));
        });
        pen.at(x, yy, 1, (p) => {
          p.disc(shade, 0.06, 0.02, 1.02, 0.07);
          const board = color(0);
          const stand = distinct(board, [color(1), color(2), color(3), night ? pale : ink], night ? 60 : 95);
          // The stand is a bold triangle with a lighter face
          p.poly(deep(look, stand, 0.28), [[0, -PIVOT - 0.05], [0.35, 0.02], [-0.27, 0.02]]);
          p.facet(stand, [0, -PIVOT - 0.05], [0.24, 0.02], [-0.27, 0.02]);
          p.facet(ground, [-0.01, -PIVOT + 0.13], [0.1, -0.05], [-0.12, -0.05]);
          p.at(0, -PIVOT, 1, (q) => {
            for (const side of [-1, 1]) {
              const load = side === down ? heavy : raised;
              // What sits there stays upright, only a little less than the board leans
              q.at(0, -0.035, 1, (s) => load(s, makePlay(s)), 0, side < 0);
            }
            mid?.(q, makePlay(q));
            q.box(board, -1.08, -0.035, 2.16, 0.085, 0.035);
            q.flat(light(look, board, 0.35), -1.05, -0.028, 2.1, 0.022);
            for (const side of [-1, 1]) {
              q.box(distinct(board, [pale, ink], 70), side * 1.0 - 0.055, -0.035, 0.11, 0.085, 0.02);
              if (!mid) q.arc(ink, 0.02, side * 0.36, -0.035, 0.07, Math.PI, 0);
            }
          }, lean);
          p.ball(distinct(stand, [pale, ink], 80), 0, -PIVOT + 0.005, 0.04);
        });
      }
    }
    ctx.restore();
  },
};
