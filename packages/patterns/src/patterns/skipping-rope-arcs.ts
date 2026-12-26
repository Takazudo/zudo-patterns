import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ropeSize', label: 'Rope Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'jumpers', label: 'Jumpers (few to many)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'rhythm', label: 'Rhythm (slow to fast)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.7 },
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

// ── A rope and everybody around it. The ground is y = 0, the ends are 1.05 away from the middle. ─────────

const SPAN = 1.05;
const TALL = 0.52;
interface Yard {
  pen: Pen;
  ground: string;
  own: readonly number[];
  color: (index: number) => string;
  who: (index: number, change?: Partial<Wear>) => Wear;
  /** The rope is over the heads, otherwise under the feet */
  up: boolean;
  /** How many jump, 0 to 1 */
  crowd: number;
  /** Slow to fast, 0 to 1 */
  beat: number;
}
type Shape = (t: number) => Dot;

const act = ({ pen }: Yard, wear: Wear, x: number, y: number, pose: Partial<Pose>, extra: Extras = {}, size = TALL, mirror = false, turn = 0) =>
  pen.at(x, y, size, (p) => drawPerson(p, wear, posed(pose), extra), turn, mirror, 0.0095 / size);

/** From hand to hand; `high` is how far the middle is above the hands */
const swing = (left: Dot, right: Dot, high: number): Shape => (t) => {
  const bow = Math.sin(t * Math.PI);
  return [mix(left[0], right[0], t) - Math.sin(t * TAU) * 0.075 * Math.abs(high), mix(left[1], right[1], t) - bow ** 0.82 * high];
};
const sampled = (shape: Shape, count = 18): Dot[] => Array.from({ length: count + 1 }, (_, i) => shape(i / count));

function drawRope(pen: Pen, color: string, points: readonly Dot[], wide = 0.024) {
  pen.limb(color, points, [wide], 0.012);
  if (pen.flatColor || pen.pixel < 60) return;
  // The twist
  const twist = distinct(color, [light(pen.look, color, 0.5), deep(pen.look, color, 0.5)], 60);
  const spots = sampleLimb(points, [1], 4);
  for (let i = 1; i < spots.length - 1; i += 2) {
    const [a, b] = [spots[i - 1], spots[i + 1]];
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0]) - 0.95;
    const [dx, dy] = [Math.cos(angle) * wide * 0.8, Math.sin(angle) * wide * 0.8];
    pen.line(twist, 0.0105, [spots[i][0] - dx, spots[i][1] - dy], [spots[i][0] + dx, spots[i][1] + dy]);
  }
}

/** The room that the rope cuts out of the air, and the marks of its last places */
function drawSweep({ pen, beat, ground }: Yard, color: string, left: Dot, right: Dot, from: number, to: number) {
  if (pen.flatColor) return;
  const [a, b] = [sampled(swing(left, right, from)), sampled(swing(left, right, to))];
  const dim = pen.look.single && pen.look.night;
  const tint = lerpColor(ground, color, dim ? 0.62 : 0.5);
  pen.form(withAlpha(tint, dim ? 0.75 : 0.5), (c) => {
    for (const point of a) c.lineTo(...point);
    for (const point of [...b].reverse()) c.lineTo(...point);
    c.closePath();
  }, 0);
  const marks = Math.round(1 + beat * 5);
  for (let i = 1; i <= marks; i++) {
    const t = (i / (marks + 0.6)) ** 0.9;
    const shape = swing(left, right, mix(from, to, t));
    const [start, end] = [0.1 + t * 0.16, 0.9 - t * 0.16];
    pen.curve(lerpColor(ground, color, 0.8 - t * 0.35), 0.017 - t * 0.008, Array.from({ length: 13 }, (_, k) => shape(mix(start, end, k / 12))));
  }
}

const JUMPS: readonly Partial<Pose>[] = [
  { hands: [[-0.27, -0.98], [0.27, -0.98]], feet: [[-0.2, -0.05], [0.2, -0.05]], legs: [0, 0], arms: [1, -1] },
  { hip: [0, -0.5], neck: [0, -0.82], hands: [[-0.22, -0.66], [0.22, -0.66]], feet: [[-0.09, -0.2], [0.09, -0.2]], legs: [1, -1], arms: [1, -1] },
  { face: 1, hip: [0, -0.48], neck: [0.03, -0.8], hands: [[-0.2, -0.62], [0.24, -0.78]], feet: [[-0.24, -0.16], [0.13, -0.08]], legs: [-1, -1], arms: [1, 1] },
  { hands: [[-0.1, -1.08], [0.1, -1.08]], feet: [[-0.04, -0.02], [0.05, -0.02]], legs: [0, 0], arms: [1, -1] },
  { face: -1, hip: [0, -0.48], neck: [-0.03, -0.8], hands: [[-0.24, -0.84], [0.2, -0.66]], feet: [[-0.2, -0.24], [0.16, -0.02]], legs: [1, 1], arms: [-1, -1] },
  { hands: [[-0.24, -0.56], [0.26, -0.94]], feet: [[-0.13, -0.16], [0.08, -0.01]], legs: [1, 0], arms: [1, -1] },
  { face: 1, hip: [-0.02, -0.5], neck: [0.02, -0.82], hands: [[0.16, -0.94], [0.22, -0.88]], feet: [[-0.2, -0.3], [-0.12, -0.2]], legs: [-1, -1], arms: [1, 1] },
  { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.12, -0.5], [0.12, -0.5]], feet: [[-0.19, -0.2], [0.19, -0.2]], legs: [1, -1], arms: [1, -1] },
];
const LAND: Partial<Pose> = { hip: [0, -0.4], neck: [0, -0.72], hands: [[-0.2, -0.5], [0.2, -0.5]], feet: [[-0.09, 0], [0.09, 0]], legs: [1, -1], arms: [1, -1] };

const moodAt = (roll: number): Mood => pick(['laugh', 'smile', 'open', 'laugh', 'closed'] as const, roll);
/** Somebody in the air when the rope is low, and just off the ground when it is high */
function jumper(yard: Yard, index: number, x: number, size = 0.6, change: Partial<Wear> = {}, extra: Extras = {}, pose?: Partial<Pose>) {
  const { own, up, beat, who } = yard;
  const roll = (own[index % 8] * 7.3 + index * 0.37) % 1;
  const lift = up ? 0.03 + roll * 0.08 : 0.16 + roll * 0.12 + beat * 0.05;
  const chosen = pose ?? (up && roll < 0.3 ? LAND : JUMPS[wrap(Math.floor(own[6] * 8) + index * 3, JUMPS.length)]);
  act(yard, who(index, change), x, up && chosen === LAND ? 0 : -lift, chosen, { mood: moodAt(roll), ...extra }, size);
}

/** The one who turns the rope. Returns the place of the hand. */
const handOf = (side: number, up: boolean, size = TALL): Dot => [side * (SPAN - 0.27 * size), -(up ? 0.86 : 0.6) * size];
function turner(yard: Yard, index: number, side: number, change: Partial<Wear> = {}, extra: Extras = {}, pose: Partial<Pose> = {}) {
  const { up, who } = yard;
  const wear = who(index, { child: false, ...change });
  act(yard, wear, side * SPAN, 0, { face: 1, hip: [-0.02, -0.46], neck: [up ? -0.03 : 0.03, -0.78], hands: [[-0.17, -0.5], [0.27, up ? -0.86 : -0.6]], feet: [[-0.14, 0], [0.12, 0]], legs: [-1, -1], arms: [-1, 1], ...pose }, extra, TALL, side > 0);
}
const HIGH = 0.72;
const LOW = -0.29;

/** Rope with its sweep, the people in it are drawn by `inside` */
function turnRope(yard: Yard, color: string, inside: () => void, draw: (points: Dot[]) => void = (points) => drawRope(yard.pen, color, points), hands: readonly [Dot, Dot] = [handOf(-1, yard.up), handOf(1, yard.up)]) {
  const { up } = yard;
  drawSweep(yard, color, hands[0], hands[1], up ? HIGH : LOW, up ? LOW * 0.6 : HIGH * 0.9);
  const line = sampled(swing(hands[0], hands[1], up ? HIGH : LOW));
  if (!up) draw(line);
  inside();
  if (up) draw(line);
}

// ── Animals ─────────

/** One unit long, in the air, looks right */
function leapDog(pen: Pen, coat: string, collar: string) {
  const { look } = pen;
  const dark = deep(look, coat, 0.35);
  pen.limb(dark, [[-0.3, -0.05], [-0.52, 0.08], [-0.68, 0.02]], [0.07, 0.05, 0.035]);
  pen.limb(dark, [[0.22, -0.02], [0.42, 0.14], [0.6, 0.08]], [0.06, 0.045, 0.035]);
  pen.limb(coat, [[-0.42, -0.2], [-0.62, -0.34], [-0.62, -0.52]], [0.05, 0.04, 0.02]);
  pen.blob(coat, [[-0.46, -0.2], [-0.2, -0.3], [0.16, -0.32], [0.36, -0.22], [0.36, 0.02], [0.14, 0.08], [-0.14, 0], [-0.4, 0.06]]);
  pen.limb(coat, [[-0.34, -0.06], [-0.46, 0.16], [-0.64, 0.16]], [0.09, 0.055, 0.04]);
  pen.limb(coat, [[0.28, -0.04], [0.36, 0.18], [0.54, 0.22]], [0.065, 0.045, 0.038]);
  pen.limb(collar, [[0.26, -0.34], [0.42, -0.16]], [0.035, 0.035]);
  pen.blob(coat, [[0.24, -0.42], [0.36, -0.6], [0.54, -0.6], [0.66, -0.48], [0.84, -0.44], [0.86, -0.32], [0.66, -0.26], [0.42, -0.24]]);
  pen.blob(dark, [[0.36, -0.56], [0.22, -0.66], [0.06, -0.6], [0.02, -0.46], [0.16, -0.46], [0.3, -0.42]]);
  pen.disc(look.ink, 0.85, -0.42, 0.04, 0.035);
  pen.disc(distinct(coat, [look.ink, look.pale], 60), 0.56, -0.48, 0.03, 0.035);
  pen.curve(distinct(coat, [look.ink, look.pale], 60), 0.02, [[0.82, -0.36], [0.72, -0.32], [0.62, -0.34]]);
  pen.blob(near(look, 355, 0.6), [[0.7, -0.33], [0.77, -0.33], [0.76, -0.2], [0.7, -0.22]], 0.02);
}

/** One unit long, looks right */
function snail(pen: Pen, shell: string, skin: string) {
  const { look } = pen;
  pen.blob(skin, [[-0.62, 0], [-0.3, -0.12], [0.2, -0.14], [0.36, -0.42], [0.54, -0.48], [0.6, -0.3], [0.5, -0.02], [0.2, 0.02]]);
  for (const [x, y] of [[0.42, -0.72], [0.6, -0.7]]) {
    pen.limb(skin, [[x * 0.7 + 0.15, -0.42], [x, y]], [0.03, 0.022]);
    pen.disc(look.ink, x, y - 0.01, 0.04);
  }
  pen.ball(shell, -0.12, -0.38, 0.36, 0.34);
  pen.curve(distinct(shell, [look.pale, look.ink], 80), 0.05, Array.from({ length: 14 }, (_, i): Dot => polar(0.28 - i * 0.02, 2.4 + i * 0.75, -0.12, -0.38)));
  pen.arc(look.ink, 0.025, 0.5, -0.32, 0.07, 0.2, 1.4);
}

/** One unit long, jumps up to the right */
function frog(pen: Pen, skin: string) {
  const { look } = pen;
  const dark = deep(look, skin, 0.25);
  pen.limb(dark, [[-0.3, 0.1], [-0.62, 0.12], [-0.5, 0.42], [-0.82, 0.62]], [0.1, 0.07, 0.05, 0.04]);
  pen.blob(skin, [[-0.42, 0.14], [-0.2, -0.24], [0.2, -0.52], [0.46, -0.5], [0.56, -0.26], [0.36, 0.04], [0, 0.24], [-0.3, 0.28]]);
  pen.limb(skin, [[-0.24, 0.16], [-0.5, 0.3], [-0.26, 0.48], [-0.52, 0.76]], [0.12, 0.08, 0.05, 0.045]);
  pen.limb(skin, [[0.3, -0.06], [0.42, 0.18], [0.62, 0.2]], [0.06, 0.045, 0.04]);
  pen.blob(light(look, skin, 0.6), [[-0.1, 0.2], [0.2, 0], [0.48, -0.24], [0.4, 0], [0.1, 0.2]], 0);
  for (const [x, y] of [[0.24, -0.54], [0.44, -0.56]]) {
    pen.ball(skin, x, y, 0.09);
    pen.disc(look.ink, x + 0.02, y - 0.01, 0.045);
  }
  pen.curve(look.ink, 0.025, [[0.54, -0.32], [0.4, -0.3], [0.28, -0.36]]);
}

function sittingCat(pen: Pen, coat: string) {
  const { look } = pen;
  const mark = distinct(coat, [look.ink, look.pale], 80);
  pen.limb(coat, [[-0.18, -0.06], [-0.42, 0.06], [-0.4, 0.34]], [0.05, 0.045, 0.03]);
  pen.blob(coat, [[-0.24, 0], [-0.24, -0.3], [-0.08, -0.56], [0.14, -0.5], [0.2, -0.2], [0.2, 0]]);
  pen.form(coat, (c) => {
    c.moveTo(-0.22, -0.98);
    c.lineTo(-0.06, -0.84);
    c.lineTo(0.12, -0.84);
    c.lineTo(0.28, -0.98);
    c.quadraticCurveTo(0.36, -0.42, 0.03, -0.42);
    c.quadraticCurveTo(-0.3, -0.42, -0.22, -0.98);
  });
  for (const x of [-0.08, 0.14]) pen.arc(mark, 0.03, x, -0.68, 0.045, 0.15, Math.PI - 0.15);
  pen.disc(near(look, 350, 0.65), 0.03, -0.6, 0.03, 0.022);
}

// ── What happens at a rope ─────────

const SCENES: readonly ((yard: Yard) => void)[] = [
  // A whole class
  (yard) => {
    const count = Math.round(mix(3, 8, yard.crowd));
    turnRope(yard, yard.color(0), () => {
      for (let i = 0; i < count; i++) {
        const x = (i - (count - 1) / 2) * (1.2 / Math.max(3, count - 1));
        jumper(yard, i + 2, x, 0.43, { child: true, beard: 0 }, {}, undefined);
      }
    });
    turner(yard, 0, -1);
    turner(yard, 1, 1, {}, { mood: 'laugh' });
  },
  // The dog has the timing
  (yard) => {
    const { pen, color, up, who } = yard;
    const { look } = pen;
    turnRope(yard, color(0), () => {
      if (yard.crowd > 0.55) act(yard, who(4, { child: true, beard: 0 }), -0.42, up ? 0 : -0.16, up ? LAND : JUMPS[1], { mood: 'open' }, 0.4);
      const coat = distinct(yard.ground, [look.single ? look.brights[1] : near(look, 30, 0.42), look.ink, look.pale], 90);
      pen.at(0.08, up ? -0.26 : -0.38, 0.52, (p) => leapDog(p, coat, color(2)), up ? -0.12 : -0.28, false, 0.022);
      if (yard.crowd > 0.8) act(yard, who(5, { child: true, beard: 0 }), 0.58, up ? 0 : -0.16, up ? LAND : JUMPS[7], { mood: 'laugh' }, 0.38);
    });
    turner(yard, 0, -1, { child: true, beard: 0 }, { mood: 'laugh' });
    turner(yard, 1, 1);
  },
  // Two ropes at the same time
  (yard) => {
    const { color, up } = yard;
    const [low, high] = [handOf(-1, false), handOf(-1, true)];
    const [a, b] = [color(0), distinct(color(0), [color(1), color(2), color(3)], 90)];
    const [h1, h2]: [Dot, Dot] = up ? [high, [-low[0], low[1]]] : [low, [-high[0], high[1]]];
    drawSweep(yard, a, h1, h2, HIGH, 0);
    drawRope(yard.pen, b, sampled(swing([low[0], low[1]], [-low[0], low[1]], LOW)));
    const flip: Partial<Pose> = { face: 1, hip: [0, -0.52], neck: [0.03, -0.84], hands: [[-0.22, -0.94], [0.26, -0.9]], feet: [[-0.42, -0.34], [0.4, -0.3]], legs: [0, 0], arms: [1, 1] };
    const wide = { ...yard, up: false };
    if (yard.crowd > 0.4) {
      jumper(wide, 3, -0.36);
      jumper(wide, 4, 0.34);
    } else jumper(wide, 3, 0, 0.6, { cut: 'trousers' }, { mood: 'laugh' }, flip);
    if (yard.crowd > 0.85) jumper(wide, 5, 0, 0.4, { child: true, beard: 0 });
    drawRope(yard.pen, a, sampled(swing([high[0], high[1]], [-high[0], high[1]], HIGH)));
    const both: Partial<Pose> = { hands: [[0.27, -0.6], [0.27, -0.86]], arms: [1, 1] };
    turner(yard, 0, -1, {}, {}, both);
    turner(yard, 1, 1, {}, { mood: 'open' }, both);
  },
  // Scarves do it as well
  (yard) => {
    const { pen, color } = yard;
    const count = yard.crowd > 0.75 ? 4 : yard.crowd > 0.4 ? 3 : 2;
    turnRope(yard, color(1), () => {
      for (let i = 0; i < count; i++) jumper(yard, i + 2, (i - (count - 1) / 2) * 0.36);
    }, (points) => {
      const pieces = 6;
      const long = points.length - 1;
      for (let i = 0; i < pieces; i++) {
        const cloth = color(i);
        const part = points.slice(Math.round((i / pieces) * long), Math.round(((i + 1) / pieces) * long) + 1);
        pen.limb(cloth, part, [0.02, 0.05, 0.056, 0.022], 0.012);
        if (!pen.flatColor) for (let k = 1; k < part.length - 1; k++) {
          const [x, y] = part[k];
          const angle = Math.atan2(part[k + 1][1] - part[k - 1][1], part[k + 1][0] - part[k - 1][0]) + Math.PI / 2;
          pen.line(distinct(cloth, [pen.look.pale, color(i + 2), pen.look.ink], 80), 0.02, polar(0.038, angle, x, y), polar(-0.038, angle, x, y));
        }
        if (i) {
          const [x, y] = part[0];
          for (const turn of [-0.5, 0.4]) pen.limb(i % 2 ? cloth : color(i - 1), [[x, y], polar(0.09, turn - Math.PI / 2, x, y), polar(0.13, turn * 1.8 - Math.PI / 2, x, y)], [0.016, 0.026, 0.034], 0.011);
          pen.ball(cloth, x, y, 0.036, 0.036, 0, 0.012);
        }
      }
    });
    turner(yard, 0, -1);
    turner(yard, 1, 1);
  },
  // The snail is still thinking
  (yard) => {
    const { pen, color, who } = yard;
    const { look } = pen;
    const calm = { ...yard, up: true, beat: 0.05 };
    turnRope(calm, color(0), () => {
      pen.at(-0.02, 0, 0.44, (p) => snail(p, distinct(yard.ground, [color(2), color(3), look.ink], 90), distinct(yard.ground, [near(look, 60, 0.6), look.pale, look.ink], 60)), 0, false, 0.026);
      if (pen.flatColor) return;
      const cloud = distinct(yard.ground, [look.pale, look.ink], 40);
      for (const [x, y, r] of [[0.28, -0.4, 0.02], [0.32, -0.48, 0.03]]) pen.ball(cloud, x, y, r, r, 0, 0.01);
      for (const grow of [0.011, 0]) for (const [x, y, r] of [[0.16, -0.68, 0.1], [0.3, -0.73, 0.12], [0.45, -0.68, 0.1], [0.3, -0.64, 0.11]]) pen.disc(grow ? deep(look, cloud, 0.6) : cloud, x, y, r + grow);
      const mark = distinct(cloud, [color(2), look.ink, look.pale], 80);
      pen.arc(mark, 0.018, 0.3, -0.62, 0.11, Math.PI * 1.08, Math.PI * 1.92);
      for (const side of [-1, 1]) pen.line(mark, 0.022, [0.3 + side * 0.11, -0.65], [0.3 + side * 0.11, -0.61]);
    });
    turner(calm, 0, -1, {}, { mood: 'sour' });
    turner(calm, 1, 1, {}, { mood: 'closed' }, { nod: 0.3 });
    if (yard.crowd > 0.5) act(yard, who(3, { child: true, beard: 0 }), -0.52, 0, { face: 1, hip: [0, -0.17], neck: [0.02, -0.49], hands: [[0.1, -0.4], [0.13, -0.44]], feet: [[0.17, 0], [0.22, 0]], legs: [-1, -1], arms: [1, 1] }, { mood: 'open' }, 0.42);
  },
  // Grandmother does the double
  (yard) => {
    const { pen, color, who, beat } = yard;
    const { look } = pen;
    const rope = color(0);
    const y = -0.24 - beat * 0.06;
    const size = 0.66;
    const [lh, rh]: [Dot, Dot] = [[-0.21, y - 0.6 * size], [0.21, y - 0.6 * size]];
    const loop = (high: number, wide: number, from = 0): Dot[] => Array.from({ length: 15 }, (_, i) => {
      const t = from + (i / 14) * (1 - from);
      return [mix(lh[0], rh[0], t) - Math.sin(t * TAU) * wide, mix(lh[1], rh[1], t) - Math.sin(t * Math.PI) ** 0.9 * high];
    });
    if (!pen.flatColor) for (let i = 0; i < 2 + Math.round(beat * 3); i++) pen.curve(lerpColor(yard.ground, rope, 0.62 - i * 0.08), 0.015, loop(0.7 + i * 0.09, 0.4 + i * 0.11));
    drawRope(pen, rope, loop(0.62, 0.34), 0.02);
    const wear = who(2, { hair: look.hairs[look.hairs.length - 1], style: 1, specs: true, beard: 0, cut: 'dress', cloth: 2, child: false, wide: 1.25 });
    act(yard, wear, 0, y, { hands: [[-0.32, -0.6], [0.32, -0.6]], feet: [[-0.1, -0.12], [0.1, -0.12]], legs: [1, -1], arms: [1, -1] }, { mood: 'laugh' }, size);
    drawRope(pen, rope, loop(-0.56, 0.3), 0.02);
    for (const [hx, hy] of [lh, rh]) pen.limb(look.night ? look.pale : look.ink, [[hx, hy], [hx * 1.25, hy + 0.015]], [0.022, 0.02], 0.01);
    // Nobody can believe it
    act(yard, who(0), -SPAN + 0.12, 0, { face: 1, hands: [[0.08, -0.74], [0.12, -0.72]], feet: [[-0.08, 0], [0.09, 0]], arms: [1, 1] }, { mood: 'open' });
    if (yard.crowd > 0.35) act(yard, who(1), SPAN - 0.1, 0, { face: -1, hands: [[-0.16, -0.98], [0.2, -0.96]], feet: [[-0.09, 0], [0.09, 0]], arms: [-1, -1] }, { mood: 'laugh' });
    if (yard.crowd > 0.6) act(yard, who(3, { child: true, beard: 0 }), SPAN - 0.42, 0, { face: -1, hands: [[-0.08, -0.74], [-0.02, -0.72]], feet: [[-0.08, 0], [0.08, 0]], arms: [-1, -1] }, { mood: 'open' }, 0.38);
  },
  // One end is tied to a lamp, the lamp has nothing against it
  (yard) => {
    const { pen, color, who, up } = yard;
    const { look } = pen;
    const post = distinct(yard.ground, [look.night ? light(look, look.ink, 0.45) : lerpColor(look.ink, look.pale, 0.2), look.pale], 60);
    const tie: Dot = [-SPAN + 0.16, up ? -0.45 : -0.32];
    pen.limb(post, [[-SPAN + 0.12, 0], [-SPAN + 0.12, -1.3]], [0.035, 0.022]);
    pen.limb(post, [[-SPAN + 0.12, -1.26], [-SPAN + 0.17, -1.4], [-SPAN + 0.3, -1.42]], [0.022, 0.02, 0.016]);
    pen.poly(color(3), [[-SPAN + 0.23, -1.42], [-SPAN + 0.37, -1.42], [-SPAN + 0.42, -1.31], [-SPAN + 0.18, -1.31]]);
    pen.disc(near(look, 50, 0.85), -SPAN + 0.3, -1.3, 0.07, 0.03);
    pen.box(post, -SPAN + 0.05, -0.06, 0.14, 0.06, 0.02);
    turnRope(yard, color(0), () => {
      // In the lunch break
      jumper(yard, 3, yard.crowd > 0.5 ? -0.18 : 0, 0.62, { cut: 'trousers', cloth: 3, child: false }, { held: [null, (p) => {
        p.box(color(2), -0.13, 0.02, 0.28, 0.19, 0.03);
        p.stroke(look.ink, 0.022, (c) => c.arc(0.01, 0.02, 0.05, Math.PI, 0));
      }] }, JUMPS[5]);
      if (yard.crowd > 0.5) jumper(yard, 4, 0.36);
      if (!pen.flatColor) for (const [x, y, a] of [[0.12, -0.74, 0.4], [0.0, -0.92, -0.5], [0.28, -0.88, 0.9]]) pen.at(x, y, 1, (p) => p.box(look.pale, -0.045, -0.06, 0.09, 0.12, 0.01, 0.01), a);
    }, undefined, [tie, handOf(1, up)]);
    pen.ball(color(0), tie[0] - 0.03, tie[1], 0.045, 0.05, 0, 0.012);
    turner(yard, 1, 1);
  },
  // The frog has misunderstood the game
  (yard) => {
    const { pen, color } = yard;
    const { look } = pen;
    const count = yard.crowd > 0.75 ? 3 : yard.crowd > 0.35 ? 2 : 1;
    const high = { ...yard, up: true };
    turnRope(high, color(0), () => {
      for (let i = 0; i < count; i++) jumper(high, i + 2, (i - (count - 1) / 2) * 0.4, 0.58, {}, { mood: 'open' }, { ...LAND, nod: 0.1 });
    });
    const skin = distinct(yard.ground, [near(look, 120, 0.5), color(2), look.ink], 70);
    pen.at(0.12, -1.3, 0.34, (p) => frog(p, skin), 0, false, 0.034);
    if (!pen.flatColor) for (const [x, d] of [[-0.12, 0.1], [-0.05, 0.14], [0.03, 0.1]]) pen.line(lerpColor(yard.ground, look.night ? look.pale : look.ink, 0.5), 0.012, [x, -1.02], [x - 0.02, -1.02 + d * 0.7]);
    turner(high, 0, -1, {}, { mood: 'open' });
    turner(high, 1, 1, {}, { mood: 'laugh' });
  },
  // Too many ideas for one rope
  (yard) => {
    const { pen, color, who } = yard;
    const rope = color(0);
    const { look } = pen;
    const bow = (x: number, y: number, r: number, from: number, turns: number, squash = 0.8): Dot[] => Array.from({ length: Math.ceil(turns * 7) }, (_, i) => polar(r * (1 - i * 0.012), from + i * 0.92, x, y)).map(([px, py]) => [px, y + (py - y) * squash]);
    // Both ends come out of the same heap
    drawRope(pen, rope, [[-0.72, -0.4], [-0.56, -0.12], [-0.3, -0.04], [0, -0.16]], 0.021);
    act(yard, who(0), -0.88, 0, { face: 1, hands: [[0.16, -0.78], [0.3, -0.76]], feet: [[-0.1, 0], [0.1, 0]], arms: [1, 1] }, { mood: 'open' });
    act(yard, who(1), 0.86, 0, { face: -1, hip: [0.02, -0.46], neck: [0, -0.78], hands: [[-0.08, -1.02], [-0.26, -0.62]], feet: [[-0.09, 0], [0.09, 0]], arms: [1, -1] }, { mood: 'calm' }, 0.58);
    for (const [x, y, r, from] of [[-0.12, -0.3, 0.36, 0.4], [0.14, -0.26, 0.31, 2.1], [0, -0.42, 0.33, 4]] as const) drawRope(pen, rope, bow(x, y, r, from, 1.5), 0.024);
    pen.at(0.02, -0.12, 0.5, (p) => sittingCat(p, distinct(yard.ground, [color(3), look.ink, look.pale], 90)), 0, false, 0.022);
    for (const [x, y, r, from] of [[0.05, -0.16, 0.38, 1.2], [-0.06, -0.12, 0.3, 5]] as const) drawRope(pen, rope, bow(x, y, r, from, 0.62, 0.42), 0.024);
    drawRope(pen, rope, [[0.24, -0.1], [0.42, -0.02], [0.58, -0.12], [0.71, -0.36]], 0.021);
    if (yard.crowd > 0.5) act(yard, who(4, { child: true, beard: 0 }), -0.52, 0.02, { face: 1, hands: [[0.12, -0.66], [0.2, -0.6]], feet: [[-0.09, 0], [0.09, 0]], arms: [1, 1] }, { mood: 'laugh' }, 0.42);
  },
  // From the wheelchair it goes fastest
  (yard) => {
    const { pen, color, who, up } = yard;
    const { look } = pen;
    const count = yard.crowd > 0.7 ? 3 : 2;
    turnRope(yard, color(0), () => {
      for (let i = 0; i < count; i++) jumper(yard, i + 2, (i - (count - 1) / 2) * 0.38, i === 1 ? 0.45 : 0.6, i === 1 ? { child: true, beard: 0 } : {});
    });
    const steel = distinct(yard.ground, [lerpColor(look.ink, look.pale, 0.3), look.pale], 60);
    pen.limb(steel, [[-SPAN - 0.13, -0.42], [-SPAN - 0.12, -0.2], [-SPAN + 0.1, -0.2]], [0.02, 0.02, 0.02], 0.01);
    act(yard, who(0, { child: false, cut: 'trousers' }), -SPAN - 0.03, 0, { face: 1, hip: [0, -0.42], neck: [0.02, -0.74], hands: [[-0.1, -0.4], [0.32, up ? -0.86 : -0.6]], feet: [[0.24, -0.12], [0.3, -0.12]], legs: [-1, -1], arms: [-1, 1] }, { mood: 'laugh' });
    pen.stroke(steel, 0.03, (c) => c.arc(-SPAN - 0.02, -0.14, 0.135, 0, TAU));
    for (let i = 0; i < 4; i++) pen.line(steel, 0.008, polar(0.13, i * 0.785, -SPAN - 0.02, -0.14), polar(-0.13, i * 0.785, -SPAN - 0.02, -0.14));
    pen.disc(color(2), -SPAN - 0.02, -0.14, 0.03);
    pen.line(steel, 0.02, [-SPAN + 0.1, -0.2], [-SPAN + 0.17, -0.06]);
    pen.ball(steel, -SPAN + 0.17, -0.035, 0.03, 0.03, 0, 0.008);
    turner(yard, 1, 1);
  },
  // Father goes first
  (yard) => {
    const { color, who, up } = yard;
    turnRope(yard, color(0), () => {
      const lift = up ? -0.02 : -0.2;
      if (yard.crowd > 0.45) jumper(yard, 5, 0.44, 0.4, { child: true, beard: 0 });
      if (yard.crowd > 0.7) jumper(yard, 6, -0.46, 0.38, { child: true, beard: 0 });
      act(yard, who(3, { child: true, beard: 0 }), 0, lift - 0.56, { hip: [0, -0.16], neck: [0, -0.48], hands: [[-0.24, -0.68], [0.24, -0.68]], feet: [[-0.13, 0.2], [0.13, 0.2]], legs: [1, -1] }, { mood: 'laugh' }, 0.36);
      act(yard, who(2, { child: false, beard: 1, cut: 'trousers', wide: 1.45, style: 6 }), 0, lift, { hands: [[-0.15, -0.72], [0.15, -0.72]], feet: up ? [[-0.1, 0], [0.1, 0]] : [[-0.12, -0.12], [0.12, -0.12]], legs: [1, -1], arms: [1, -1] }, { mood: 'open' }, 0.62);
    });
    turner(yard, 0, -1, { child: true, beard: 0 });
    turner(yard, 1, 1);
  },
];

// ── Chalk on the ground, one unit wide ─────────

const CHALK: readonly ((pen: Pen, color: string) => void)[] = [
  (pen, color) => {
    for (const [x, y] of [[-0.45, 0], [-0.25, 0], [-0.05, -0.05], [-0.05, 0.05], [0.15, 0], [0.35, -0.05], [0.35, 0.05]]) pen.stroke(color, 0.016, (c) => c.rect(x - 0.1, y - 0.05, 0.2, 0.1));
  },
  (pen, color) => pen.curve(color, 0.016, Array.from({ length: 22 }, (_, i): Dot => [Math.cos(i * 0.62) * i * 0.016, Math.sin(i * 0.62) * i * 0.007])),
  (pen, color) => {
    pen.stroke(color, 0.016, (c) => c.ellipse(0, 0, 0.12, 0.055, 0, 0, TAU));
    for (let i = 0; i < 9; i++) pen.line(color, 0.016, [Math.cos(i * 0.7) * 0.17, Math.sin(i * 0.7) * 0.078], [Math.cos(i * 0.7) * 0.26, Math.sin(i * 0.7) * 0.12]);
  },
  (pen, color) => {
    for (let i = 0; i < 5; i++) pen.stroke(color, 0.015, (c) => c.ellipse(Math.cos(i * 1.257) * 0.13, Math.sin(i * 1.257) * 0.06, 0.08, 0.04, 0, 0, TAU));
    pen.disc(color, 0, 0, 0.05, 0.024);
  },
  (pen, color) => pen.curve(color, 0.016, Array.from({ length: 9 }, (_, i): Dot => [(i - 4) * 0.12, i % 2 ? 0.03 : -0.03])),
];

export const skippingRopeArcs: PatternGenerator = {
  name: 'skipping-rope-arcs',
  displayName: 'Skipping Rope Arcs',
  description: 'A yard full of skipping ropes that swing in high arcs. A whole class jumps, grandmother does the double, the dog has the timing, one rope is made of scarves and one waits for a snail that is still thinking.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const [places, order, people, marks] = [forkPlaces(rand), forkRand(rand), forkPlaces(rand), forkPlaces(rand)];
    const [slideX, slideY, firstScene, firstColor, fenceRow] = rolls(order, 5);
    const ropeSize = getParam(options, paramDefs, 'ropeSize');
    const crowd = getParam(options, paramDefs, 'jumpers');
    const beat = getParam(options, paramDefs, 'rhythm');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), ropeSize * 0.32, 96);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const ground = look.single ? lerpColor(bg, brights[0], night ? 0.16 : 0.12) : lerpColor(bg, near(look, 38, night ? 0.22 : 0.86), night ? 0.4 : 0.55);
    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const shown = brights.filter((color) => contrastRatio(color, ground) >= 1.35);
    // One colour in the dark needs all of its light
    const pool = look.single && night ? [0.86, 0.66, 1].map((by) => lerpColor(ink, pale, by)) : shown.length > 1 ? shown : [...shown, night ? pale : ink, lerpColor(ink, pale, 0.5)];
    const shade = lerpColor(ground, night ? '#000000' : ink, night ? 0.34 : 0.13);
    const chalk = lerpColor(ground, night ? pale : near(look, 200, 0.5), night ? 0.3 : 0.4);

    const [stepX, stepY] = [2.62, 1.26];
    const [cols, rows] = [Math.ceil(halfX / stepX) + 2, Math.ceil(halfY / stepY) + 2];
    for (let row = -rows; row <= rows; row++) {
      const line = (row + slideY - 0.5) * stepY + 0.5;
      if (line < -halfY - 0.6 || line > halfY + 1.7) continue;
      const fenced = wrap(row + Math.floor(fenceRow * 3), 3) === 0;
      const spots = Array.from({ length: cols * 2 + 1 }, (_, i) => {
        const col = i - cols;
        const own = rolls(places(col, row), 12);
        return { col, own, x: (col + slideX - 0.5 + (wrap(row, 2) ? 0.5 : 0)) * stepX + (own[8] - 0.5) * 0.12, y: line + (own[9] - 0.5) * 0.14 };
      }).filter(({ x }) => Math.abs(x) < halfX + 1.35);
      if (fenced) {
        // Nobody needs a coat
        const y = line - 0.34;
        const wood = lerpColor(ground, near(look, 30, night ? 0.55 : 0.5), 0.75);
        const fromX = Math.floor((-halfX - 0.4) / 0.42);
        for (let i = fromX; i * 0.42 < halfX + 0.4; i++) pen.box(wood, i * 0.42 - 0.025, y - 0.5, 0.05, 0.52, [0.025, 0.025, 0, 0]);
        for (const dy of [-0.42, -0.18]) pen.box(wood, -halfX - 0.4, y + dy, halfX * 2 + 0.8, 0.045);
        for (let i = fromX; i * 0.42 < halfX + 0.4; i++) {
          const own = rolls(marks(i, row * 2 + 1), 4);
          const cloth = pool[wrap(i * 3 + row + Math.floor(own[1] * 3), pool.length)];
          if (own[0] < 0.36) pen.at(i * 0.42, y - 0.42, 1, (p) => {
            p.blob(cloth, [[0, -0.03], [0.08, 0], [0.15, 0.2], [0.1, 0.24], [0.09, 0.36], [-0.09, 0.36], [-0.1, 0.24], [-0.15, 0.2], [-0.08, 0]]);
            p.line(deep(look, cloth, 0.4), 0.012, [0, 0.03], [0, 0.35]);
            for (const dy of [0.1, 0.18, 0.26]) p.disc(distinct(cloth, [pale, ink], 60), 0.025, dy, 0.011);
          }, (own[2] - 0.5) * 0.2);
          else if (own[0] < 0.5) pen.at(i * 0.42, y - 0.42, 1, (p) => {
            p.arc(deep(look, cloth, 0.3), 0.018, 0, 0.05, 0.07, Math.PI, 0);
            p.box(cloth, -0.1, 0.05, 0.2, 0.22, 0.05);
            p.box(distinct(cloth, [pool[wrap(i + 1, pool.length)], pale], 60), -0.07, 0.14, 0.14, 0.1, 0.02);
          });
          else if (own[0] > 0.93) pen.at(i * 0.42 + 0.2, y - 0.42, 0.34, (p) => sittingCat(p, distinct(ground, [ink, cloth, pale], 90)), 0, false, 0.034);
        }
      }
      for (const { col, x, y } of spots) {
        const own = rolls(marks(col, row * 2), 4);
        pen.at(x + stepX / 2 + (own[1] - 0.5) * 0.3, y - 0.12, 0.72 + own[2] * 0.4, (p) => CHALK[Math.floor(own[0] * CHALK.length)](p, chalk), (own[3] - 0.5) * 0.12);
      }
      const yards = spots.map(({ col, own, x, y }) => {
        const wears = new Map<number, Wear>();
        const yard: Omit<Yard, 'pen'> = {
          ground,
          own,
          color: (index) => pool[wrap(index + col + row * 2 + Math.floor(firstColor * 7), pool.length)],
          who: (index, change) => {
            const wear = wears.get(index) ?? wearOf(look, people(col * 12 + index, row), ground, pool);
            wears.set(index, wear);
            const young = change?.child ?? wear.child;
            return { ...wear, ...(young ? { style: wear.style % 6, hair: distinct(wear.skin, [look.hairs[wrap(index + col, 5)], ...look.hairs], 55) } : {}), ...change };
          },
          // Slow ropes swing together, fast ones do as they like
          up: wrap(col + row, 2) === 0 ? true : own[10] > beat * 0.85,
          crowd,
          beat,
        };
        return { x, y, yard, scene: SCENES[wrap(col * 3 + row * 4 + Math.floor(firstScene * SCENES.length), SCENES.length)] };
      });
      // The shadows jump along
      for (const { x, y, yard, scene } of yards) {
        ctx.save();
        ctx.transform(1, 0, -0.3, -0.36, x, y);
        scene({ ...yard, pen: new Pen(ctx, look, unit * 0.4, 0, shade) });
        ctx.restore();
      }
      for (const { x, y, yard, scene } of yards) pen.at(x, y, 1, (p) => scene({ ...yard, pen: p }));
    }
    ctx.restore();
  },
};
