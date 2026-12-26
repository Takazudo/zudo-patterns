import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'thoughtSize', label: 'Thought Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'imagination', label: 'Imagination (blank clouds to whole worlds)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'readers', label: 'Readers (few to every seat taken)', min: 0.5, max: 1, step: 0.05, defaultValue: 0.95 },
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

interface Thought {
  pen: Pen;
  own: readonly number[];
  color: (index: number) => string;
  /** The reader next to the one who thinks */
  other: Wear;
}
const sea = (look: Look, level: number) => near(look, 210, level);
const waves = (pen: Pen, color: string, y: number, high: number, shift: number) =>
  pen.form(color, (c) => {
    c.moveTo(-1.1, 0.8);
    c.lineTo(-1.1, y);
    for (let i = 0; i < 6; i++) {
      const x = -1.1 + i * 0.4 + shift;
      c.quadraticCurveTo(x + 0.1, y + high * 0.5, x + 0.2, y - high * 0.3);
      c.quadraticCurveTo(x + 0.27, y - high, x + 0.36, y - high * 0.7);
      c.quadraticCurveTo(x + 0.28, y - high * 0.1, x + 0.4, y);
    }
    c.lineTo(1.5, 0.8);
    c.closePath();
  });
const puff = (pen: Pen, color: string, x: number, y: number, size: number) =>
  pen.form(color, (c) => {
    for (const [dx, dy, r] of [[-0.7, 0.1, 0.42], [0, -0.1, 0.6], [0.68, 0.08, 0.44]]) {
      c.moveTo(x + (dx + r) * size, y + dy * size);
      c.arc(x + dx * size, y + dy * size, r * size, 0, TAU);
    }
  }, 0);
const sparkle = (pen: Pen, color: string, x: number, y: number, r: number) =>
  pen.poly(color, Array.from({ length: 8 }, (_, i) => polar(i % 2 ? r * 0.36 : r, (i / 8) * TAU - Math.PI / 2, x, y)), 0);

// ── Loud thoughts. A cloud reaches from -0.8 to 0.8 and from -0.5 to 0.5. ─────────

interface World {
  sky: (look: Look) => string;
  draw: (thought: Thought) => void;
  /** Who thinks this */
  who?: 'pair' | 'librarian';
}
const WORLDS: readonly World[] = [
  // A dragon toasts bread
  {
    sky: (look) => near(look, 45, 0.82),
    draw: ({ pen, color }) => {
      const { look } = pen;
      const skin = near(look, 140, 0.38);
      const belly = light(look, near(look, 90, 0.7), 0.4);
      pen.facet(near(look, 25, 0.6), [-1, 0.6], [-0.5, 0.1], [-0.1, 0.5], [0.3, 0.2], [0.8, 0.6]);
      pen.blob(near(look, 8, 0.4), [[0.02, -0.4], [0.3, -0.5], [0.62, -0.38], [0.4, -0.16], [0.2, -0.06]]);
      for (const x of [0.2, 0.36]) pen.curve(deep(look, near(look, 8, 0.4), 0.4), 0.02, [[0.12, -0.08], [x, -0.28], [x + 0.06, -0.42]]);
      pen.limb(skin, [[0.92, 0.12], [0.66, 0.38], [0.3, 0.3], [0.04, 0.16], [-0.06, -0.08], [-0.2, -0.24]], [0.02, 0.09, 0.21, 0.23, 0.13, 0.1]);
      pen.limb(belly, [[0.32, 0.4], [0.02, 0.28], [-0.12, 0]], [0.05, 0.1, 0.04], 0);
      for (const [x, y] of [[0.52, 0.17], [0.34, 0.04], [0.16, -0.08], [0.06, -0.25]] as Dot[]) pen.facet(near(look, 8, 0.4), [x - 0.07, y + 0.03], [x + 0.06, y - 0.1], [x + 0.08, y + 0.06]);
      pen.blob(skin, [[-0.1, -0.4], [-0.02, -0.2], [-0.16, -0.12], [-0.44, -0.12], [-0.46, -0.24], [-0.26, -0.3]]);
      for (const x of [-0.06, 0.02]) pen.limb(belly, [[x, -0.36], [x + 0.08, -0.46]], [0.03, 0.012], 0.014);
      pen.disc(look.pale, -0.16, -0.29, 0.05);
      pen.disc(look.ink, -0.175, -0.29, 0.025);
      pen.disc(look.ink, -0.42, -0.23, 0.016);
      pen.limb(skin, [[-0.02, 0.18], [-0.18, 0.2], [-0.26, 0.12]], [0.06, 0.05, 0.05]);
      for (const x of [0.12, 0.42]) pen.limb(skin, [[x, 0.34], [x - 0.04, 0.48]], [0.09, 0.08]);
      pen.blob(near(look, 14, 0.5), [[-0.46, -0.19], [-0.66, -0.36], [-0.7, -0.22], [-0.86, -0.18], [-0.7, -0.08], [-0.62, 0.04]], 0);
      pen.blob(near(look, 48, 0.85), [[-0.5, -0.18], [-0.64, -0.25], [-0.74, -0.17], [-0.62, -0.08]], 0);
      pen.line(near(look, 28, 0.36), 0.03, [-0.26, 0.12], [-0.6, 0.16]);
      pen.box(light(look, near(look, 35, 0.66), 0.2), -0.72, 0.06, 0.17, 0.17, 0.05);
      pen.disc(color(1), 0.62, -0.02, 0);
    },
  },
  // The umbrella that stayed on the tram sees the world
  {
    sky: (look) => sea(look, 0.66),
    draw: ({ pen, color }) => {
      const { look } = pen;
      puff(pen, look.pale, -0.5, -0.26, 0.2);
      puff(pen, look.pale, 0.56, -0.06, 0.16);
      for (let i = 0; i < 8; i++) {
        const [x, h] = [-0.92 + i * 0.24, 0.14 + ((i * 0.755) % 1) * 0.16];
        pen.box(lerpColor(color(i), sea(look, 0.5), 0.4), x, 0.5 - h, 0.22, 0.4, 0);
        pen.poly(deep(look, color(i + 1), 0.15), [[x - 0.02, 0.5 - h], [x + 0.11, 0.38 - h], [x + 0.24, 0.5 - h]]);
        pen.flat(light(look, near(look, 48, 0.85), 0.2), x + 0.08, 0.5 - h + 0.05, 0.06, 0.07);
      }
      const cloth = near(look, 2, 0.42);
      pen.at(0.02, -0.02, 1, (shade) => {
        shade.curve(near(look, 28, 0.35), 0.04, [[0, -0.36], [0, 0.18], [0.03, 0.25], [0.09, 0.24], [0.1, 0.18]]);
        const top = (c: Ctx) => {
          c.moveTo(-0.46, 0);
          c.bezierCurveTo(-0.42, -0.5, 0.42, -0.5, 0.46, 0);
          for (const x of [0.23, 0, -0.23]) c.quadraticCurveTo(x + 0.115, -0.09, x, 0);
          c.quadraticCurveTo(-0.345, -0.09, -0.46, 0);
        };
        shade.form(cloth, top);
        shade.clip(top, () => {
          shade.facet(light(look, cloth, 0.75), [0, -0.38], [-0.23, 0.02], [0, 0.02]);
          shade.facet(light(look, cloth, 0.75), [0, -0.38], [0.23, 0.02], [0.5, 0.02]);
        });
      }, 0.32);
      for (const [x, y] of [[-0.4, 0.04], [-0.54, -0.04], [-0.6, 0.12]] as Dot[]) pen.curve(look.ink, 0.022, [[x - 0.07, y - 0.03], [x - 0.03, y - 0.045], [x, y], [x + 0.03, y - 0.045], [x + 0.07, y - 0.03]]);
    },
  },
  // Lunch grows until somebody climbs it
  {
    sky: (look) => near(look, 175, 0.72),
    draw: ({ pen, own }) => {
      const { look } = pen;
      const crust = near(look, 33, 0.58);
      puff(pen, look.pale, -0.6, -0.16, 0.17);
      puff(pen, look.pale, 0.62, 0.02, 0.17);
      const layer = (color: string, y: number, w: number, h: number) => pen.box(color, -w, y, w * 2, h, h * 0.45);
      pen.box(crust, -0.52, 0.34, 1.04, 0.2, [0.03, 0.03, 0.1, 0.1]);
      const leaf = (y: number) => pen.blob(near(look, 110, 0.5), Array.from({ length: 13 }, (_, i): Dot => [-0.56 + i * 0.0933, y + (i % 2 ? 0.05 : -0.01)]).concat([[0.54, y - 0.03], [-0.54, y - 0.03]]));
      leaf(0.32);
      layer(near(look, 4, 0.42), 0.22, 0.5, 0.08);
      layer(near(look, 48, 0.8), 0.15, 0.53, 0.06);
      layer(light(look, crust, 0.35), 0.06, 0.48, 0.08);
      leaf(0.05);
      layer(near(look, 350, 0.62), -0.05, 0.5, 0.07);
      layer(look.pale, -0.11, 0.47, 0.06);
      layer(near(look, 4, 0.42), -0.18, 0.48, 0.06);
      leaf(-0.19);
      pen.form(crust, (c) => {
        c.moveTo(-0.5, -0.22);
        c.bezierCurveTo(-0.48, -0.44, 0.48, -0.44, 0.5, -0.22);
        c.closePath();
      });
      for (const [x, y] of [[-0.24, -0.29], [-0.05, -0.34], [0.2, -0.31], [0.34, -0.27]] as Dot[]) pen.disc(look.pale, x, y, 0.026, 0.016, 0.4);
      pen.line(look.pale, 0.012, [0.02, -0.38], [0.44, -0.12], [0.58, 0.3]);
      const wear = wearOf(look, forkRand(() => own[4]), look.pale);
      pen.at(-0.02, -0.365, 0.24, (who) => drawPerson(who, { ...wear, cut: 'trousers' }, posed({ hands: [[-0.16, -0.5], [0.24, -0.94]], feet: [[-0.09, 0], [0.09, 0]] }), { mood: 'laugh' }));
      pen.line(look.ink, 0.016, [0.04, -0.4], [0.04, -0.68]);
    },
  },
  // A storm at sea
  {
    sky: (look) => sea(look, 0.26),
    draw: ({ pen }) => {
      const { look } = pen;
      const dark = sea(look, 0.4);
      puff(pen, dark, -0.4, -0.38, 0.32);
      puff(pen, dark, 0.4, -0.42, 0.34);
      pen.facet(near(look, 50, 0.86), [0.5, -0.42], [0.32, -0.14], [0.44, -0.16], [0.36, 0.1], [0.62, -0.22], [0.5, -0.2], [0.62, -0.42]);
      waves(pen, sea(look, 0.44), 0.12, 0.17, -0.1);
      pen.at(-0.12, 0.12, 1, (ship) => {
        ship.line(near(look, 28, 0.3), 0.035, [0, 0], [0, -0.46]);
        ship.form(look.pale, (c) => {
          c.moveTo(0.02, -0.42);
          c.quadraticCurveTo(0.34, -0.26, 0.28, -0.05);
          c.lineTo(0.02, -0.05);
          c.closePath();
        });
        ship.form(near(look, 4, 0.45), (c) => {
          c.moveTo(-0.02, -0.38);
          c.quadraticCurveTo(-0.24, -0.24, -0.22, -0.07);
          c.lineTo(-0.02, -0.07);
          c.closePath();
        });
        ship.poly(near(look, 28, 0.42), [[-0.36, -0.03], [0.4, -0.03], [0.26, 0.17], [-0.24, 0.17]]);
        ship.line(look.pale, 0.025, [-0.31, 0.04], [0.34, 0.04]);
        for (const x of [-0.14, 0, 0.14]) ship.disc(near(look, 50, 0.86), x, 0.1, 0.026);
      }, -0.28);
      waves(pen, sea(look, 0.56), 0.28, 0.2, 0.06);
      waves(pen, light(look, sea(look, 0.6), 0.3), 0.44, 0.14, -0.14);
      for (let i = 0; i < 14; i++) pen.line(withAlpha(look.pale, 0.55), 0.012, [-0.8 + i * 0.13, -0.34 + ((i * 0.755) % 1) * 0.5], [-0.84 + i * 0.13, -0.24 + ((i * 0.755) % 1) * 0.5]);
    },
  },
  // Somebody very nice sits right there
  {
    who: 'pair',
    sky: (look) => near(look, 350, 0.7),
    draw: ({ pen, other }) => {
      const { look } = pen;
      const heart = (x: number, y: number, r: number, color: string) => pen.form(color, (c) => {
        c.moveTo(x, y + r);
        c.bezierCurveTo(x - r * 1.7, y - r * 0.2, x - r * 0.9, y - r * 1.3, x, y - r * 0.4);
        c.bezierCurveTo(x + r * 0.9, y - r * 1.3, x + r * 1.7, y - r * 0.2, x, y + r);
      }, 0);
      const tone = near(look, 355, 0.45);
      for (const [x, y, r] of [[-0.6, -0.12, 0.13], [0.58, -0.2, 0.15], [-0.42, 0.28, 0.08], [0.46, 0.24, 0.1], [-0.36, -0.36, 0.07], [0.3, -0.4, 0.06], [0.74, 0.1, 0.06]]) heart(x, y, r, tone);
      pen.limb(other.top, [[-0.24, 0.54], [0, 0.4], [0.24, 0.54]], [0.13, 0.16, 0.13]);
      pen.limb(other.skin, [[0, 0.32], [0, 0.18]], [0.07, 0.07], 0);
      pen.at(0, -0.02, 0.29, (head) => drawHead(head, other, -0.2, false, 'smile'), 0, false, 0.075);
    },
  },
  // Off to the ringed planet
  {
    sky: (look) => near(look, 270, 0.2),
    draw: ({ pen, color }) => {
      const { look } = pen;
      for (let i = 0; i < 16; i++) sparkle(pen, look.pale, -0.8 + ((i * 0.755) % 1) * 1.6, -0.46 + ((i * 0.57) % 1) * 0.92, 0.018 + (i % 3) * 0.012);
      const planet = near(look, 30, 0.62);
      pen.ball(planet, 0.4, -0.02, 0.24, 0.24);
      pen.clip((c) => c.arc(0.4, -0.02, 0.24, 0, TAU), () => {
        for (const y of [-0.16, 0, 0.13]) pen.line(light(look, planet, 0.4), 0.045, [0.1, y + 0.05], [0.7, y - 0.05]);
      });
      pen.stroke(look.pale, 0.045, (c) => c.ellipse(0.4, -0.02, 0.4, 0.1, -0.26, -0.25, Math.PI + 0.25));
      pen.at(-0.36, 0.02, 1, (ship) => {
        ship.blob(near(look, 14, 0.5), [[-0.08, 0.2], [0, 0.46], [0.08, 0.2]], 0);
        ship.blob(near(look, 50, 0.86), [[-0.04, 0.2], [0, 0.34], [0.04, 0.2]], 0);
        for (const side of [-1, 1]) ship.poly(near(look, 4, 0.45), [[side * 0.1, 0.02], [side * 0.25, 0.24], [side * 0.08, 0.2]]);
        ship.form(look.pale, (c) => {
          c.moveTo(0, -0.38);
          c.bezierCurveTo(0.17, -0.18, 0.15, 0.08, 0.1, 0.22);
          c.lineTo(-0.1, 0.22);
          c.bezierCurveTo(-0.15, 0.08, -0.17, -0.18, 0, -0.38);
        });
        ship.form(near(look, 4, 0.45), (c) => {
          c.moveTo(0, -0.38);
          c.quadraticCurveTo(0.1, -0.28, 0.115, -0.18);
          c.lineTo(-0.115, -0.18);
          c.quadraticCurveTo(-0.1, -0.28, 0, -0.38);
        });
        ship.ball(sea(look, 0.66), 0, -0.04, 0.07, 0.07);
      }, 0.62);
      pen.disc(color(0), -0.7, 0.34, 0.07);
    },
  },
  // Elephants play for a full house
  {
    sky: (look) => near(look, 2, 0.34),
    draw: ({ pen, color }) => {
      const { look } = pen;
      for (const side of [-1, 1]) for (const [a, b] of [[0.86, 0.6], [0.7, 0.5]]) pen.form(near(look, 2, a > 0.8 ? 0.42 : 0.5), (c) => {
        c.moveTo(side * a, -0.6);
        c.quadraticCurveTo(side * b, -0.1, side * (a + 0.04), 0.4);
        c.lineTo(side * 1.1, 0.4);
        c.lineTo(side * 1.1, -0.6);
        c.closePath();
      }, 0.014);
      pen.flat(near(look, 35, 0.58), -1, 0.34, 2, 0.3);
      const grey = lerpColor(sea(look, 0.55), look.pale, 0.35);
      const brass = near(look, 46, 0.72);
      for (const [x, back, tone] of [[-0.36, false, 0], [0.36, true, 1]] as const) pen.at(x, 0.36, 1, (animal) => {
        for (const lx of [-0.14, 0.1]) animal.box(deep(look, grey, 0.14), lx - 0.05, -0.16, 0.12, 0.18, 0.03);
        animal.ball(grey, -0.02, -0.26, 0.23, 0.2);
        animal.ball(grey, 0.1, -0.46, 0.17, 0.16);
        animal.limb(grey, [[0.2, -0.46], [0.32, -0.4], [0.3, -0.52]], [0.065, 0.045, 0.035]);
        animal.blob(deep(look, grey, 0.14), [[0.04, -0.6], [-0.18, -0.62], [-0.22, -0.4], [-0.06, -0.3], [0.05, -0.4]]);
        animal.disc(look.ink, 0.16, -0.5, 0.022);
        animal.poly(brass, [[0.28, -0.54], [0.32, -0.52], [0.5, -0.66], [0.38, -0.78]]);
        animal.ball(deep(look, brass, 0.35), 0.44, -0.72, 0.085, 0.05, 0.72);
        animal.poly(color(tone), [[0.02, -0.6], [0.18, -0.6], [0.12, -0.74]]);
      }, 0, back);
      for (const [x, y] of [[-0.08, -0.4], [0.1, -0.42], [0, -0.26]] as Dot[]) {
        pen.disc(look.pale, x, y, 0.035, 0.026, -0.3);
        pen.line(look.pale, 0.016, [x + 0.03, y], [x + 0.03, y - 0.12], [x + 0.08, y - 0.09]);
      }
    },
  },
  // Holidays
  {
    sky: (look) => near(look, 22, 0.68),
    draw: ({ pen, color }) => {
      const { look } = pen;
      pen.disc(near(look, 50, 0.88), 0.34, -0.02, 0.24, 0.24);
      pen.flat(sea(look, 0.5), -1, 0.06, 2, 0.5);
      for (const [x, y] of [[0.3, 0.12], [0.42, 0.18], [0.26, 0.22]] as Dot[]) pen.line(near(look, 50, 0.88), 0.022, [x - 0.1, y], [x + 0.08, y]);
      pen.ball(near(look, 45, 0.78), -0.3, 0.52, 0.72, 0.26);
      const trunk = near(look, 28, 0.42);
      pen.limb(trunk, [[-0.44, 0.34], [-0.42, 0.06], [-0.28, -0.22]], [0.045, 0.035, 0.03]);
      for (const [x, y] of [[0.24, -0.02], [0.22, 0.16], [-0.02, 0.24], [-0.3, 0.02], [-0.22, 0.18]] as Dot[]) pen.blob(near(look, 130, 0.38), [[-0.28, -0.24], [-0.28 + x * 0.6, -0.24 + y * 0.35 - 0.1], [-0.28 + x * 1.25, -0.24 + y * 1.2], [-0.28 + x * 0.5, -0.24 + y * 0.6]], 0.016);
      for (const x of [-0.32, -0.25]) pen.ball(near(look, 25, 0.34), x, -0.19, 0.036, 0.036, 0, 0.01);
      pen.poly(look.pale, [[-0.14, 0.2], [-0.06, 0.16], [0.08, 0.38], [0.3, 0.4], [0.3, 0.45], [0.04, 0.45]], 0.018);
      for (const x of [0, 0.24]) pen.line(trunk, 0.022, [x, 0.42], [x + 0.02, 0.52]);
      pen.poly(color(0), [[-0.12, 0.2], [-0.07, 0.175], [0.06, 0.38], [0.02, 0.42]], 0);
    },
  },
  // First place on a snail
  {
    sky: (look) => near(look, 95, 0.7),
    draw: ({ pen, own, color }) => {
      const { look } = pen;
      for (let i = 0; i < 10; i++) pen.poly(color(i), [[-0.8 + i * 0.17, -0.38 + Math.sin(i * 0.7) * 0.03], [-0.68 + i * 0.17, -0.38 + Math.sin(i * 0.7 + 0.5) * 0.03], [-0.74 + i * 0.17, -0.22]], 0.014);
      pen.flat(near(look, 25, 0.56), -1, 0.32, 2, 0.4);
      for (let i = 0; i < 7; i++) for (let k = 0; k < 2; k++) pen.flat((i + k) % 2 ? look.pale : look.ink, 0.5 + k * 0.06, 0.32 + i * 0.045, 0.06, 0.045);
      const body = light(look, near(look, 60, 0.7), 0.4);
      pen.limb(body, [[-0.56, 0.32], [-0.1, 0.3], [0.24, 0.24], [0.36, 0], [0.36, -0.1]], [0.03, 0.08, 0.1, 0.08, 0.09]);
      const shell = near(look, 285, 0.4);
      pen.ball(shell, -0.12, 0.06, 0.28, 0.26);
      pen.stroke(light(look, shell, 0.6), 0.04, (c) => {
        for (let i = 0; i <= 34; i++) c.lineTo(...polar(0.02 + i * 0.0062, i * 0.42 + 0.6, -0.12, 0.06));
      });
      for (const x of [0.3, 0.42]) {
        pen.line(body, 0.03, [x + 0.02, -0.12], [x, -0.28]);
        pen.disc(look.ink, x, -0.29, 0.03);
      }
      pen.arc(look.ink, 0.018, 0.4, -0.08, 0.05, 0.1 * Math.PI, 0.8 * Math.PI);
      const wear = wearOf(look, forkRand(() => own[4]), near(look, 95, 0.7));
      pen.at(-0.14, 0.05, 0.5, (who) => drawPerson(who, { ...wear, cut: 'trousers' }, posed({ hip: [0, -0.3], neck: [0.06, -0.62], feet: [[0.18, 0], [0.22, 0]], hands: [[0.3, -0.92], [0.3, -0.5]], face: 0.7, legs: [-1, -1] }), { mood: 'laugh' }));
      for (const y of [0.0, 0.1, 0.2]) pen.line(look.pale, 0.02, [-0.78, y], [-0.54 - y * 0.3, y]);
    },
  },
  // A whale in the teacup
  {
    sky: (look) => near(look, 330, 0.62),
    draw: ({ pen, color }) => {
      const { look } = pen;
      pen.ball(light(look, near(look, 28, 0.6), 0.3), 0, 0.52, 0.9, 0.16);
      const whale = sea(look, 0.38);
      pen.limb(whale, [[-0.26, 0.1], [-0.16, -0.14], [0.06, -0.22], [0.22, -0.06], [0.24, 0.1]], [0.14, 0.18, 0.2, 0.17, 0.1]);
      pen.limb(whale, [[0.24, 0.04], [0.42, -0.16], [0.44, -0.3]], [0.07, 0.04, 0.03]);
      for (const side of [-1, 1]) pen.blob(whale, [[0.44, -0.28], [0.44 + side * 0.12, -0.42], [0.44 + side * 0.17, -0.34]]);
      pen.disc(look.pale, -0.22, -0.08, 0.04);
      pen.disc(look.ink, -0.23, -0.08, 0.022);
      pen.arc(look.pale, 0.02, -0.26, -0.04, 0.12, 0.2 * Math.PI, 0.7 * Math.PI);
      for (const side of [-1, 1]) pen.curve(look.pale, 0.034, [[-0.02, -0.4], [side * 0.04, -0.5], [side * 0.13, -0.42]]);
      const cup = look.pale;
      pen.stroke(deep(look, cup, 0.5), 0.085, (c) => c.arc(0.45, 0.24, 0.13, -1.4, 1.5));
      pen.stroke(cup, 0.055, (c) => c.arc(0.45, 0.24, 0.13, -1.4, 1.5));
      pen.form(cup, (c) => {
        c.moveTo(-0.46, 0.06);
        c.quadraticCurveTo(0, 0.14, 0.46, 0.06);
        c.bezierCurveTo(0.44, 0.38, 0.26, 0.48, 0, 0.48);
        c.bezierCurveTo(-0.26, 0.48, -0.44, 0.38, -0.46, 0.06);
      });
      for (const x of [-0.26, 0, 0.26]) pen.at(x, 0.27, 0.075, (flower) => {
        for (let i = 0; i < 5; i++) flower.disc(color(0), ...polar(0.8, (i / 5) * TAU), 0.5);
        flower.disc(near(look, 50, 0.85), 0, 0, 0.4);
      });
    },
  },
  // The knight stands before the largest cake
  {
    sky: (look) => near(look, 200, 0.76),
    draw: ({ pen, color }) => {
      const { look } = pen;
      pen.flat(near(look, 110, 0.5), -1, 0.36, 2, 0.3);
      const cream = look.pale;
      [[0.44, 0.4, 0.26], [0.33, 0.14, 0.24], [0.2, -0.1, 0.2]].forEach(([w, y, h], i) => {
        const sponge = [near(look, 350, 0.62), near(look, 45, 0.76), near(look, 350, 0.5)][i];
        pen.box(sponge, 0.3 - w, y - h, w * 2, h, 0.03);
        pen.form(cream, (c) => {
          c.moveTo(0.3 - w - 0.02, y - h);
          c.lineTo(0.3 + w + 0.02, y - h);
          const n = Math.round(w * 14);
          for (let k = 0; k < n; k++) c.arc(0.3 + w + 0.02 - ((k + 0.5) / n) * (w * 2 + 0.04), y - h + 0.03 + (k % 2) * 0.03, (w + 0.02) / n, 0, Math.PI);
          c.closePath();
        }, 0.014);
      });
      pen.ball(near(look, 0, 0.4), 0.3, -0.35, 0.05, 0.05);
      const iron = lerpColor(look.ink, look.pale, 0.62);
      pen.at(-0.46, 0.44, 1, (knight) => {
        for (const x of [-0.06, 0.06]) knight.box(iron, x - 0.04, -0.18, 0.08, 0.18, 0.02);
        knight.box(iron, -0.12, -0.4, 0.24, 0.24, 0.06);
        knight.box(color(0), -0.09, -0.35, 0.18, 0.2, 0.02);
        knight.form(iron, (c) => c.roundRect(-0.1, -0.6, 0.2, 0.2, [0.1, 0.1, 0.04, 0.04]));
        knight.flat(look.ink, -0.01, -0.53, 0.11, 0.03);
        knight.limb(near(look, 4, 0.45), [[-0.02, -0.6], [-0.1, -0.72], [-0.22, -0.66]], [0.02, 0.05, 0.02], 0.014);
        knight.limb(iron, [[0.1, -0.34], [0.22, -0.38]], [0.035, 0.035]);
        knight.line(look.pale, 0.036, [0.24, -0.38], [0.24, -0.72]);
        for (const x of [0.2, 0.24, 0.28]) knight.line(look.pale, 0.018, [x, -0.7], [x, -0.82]);
      });
    },
  },
  // The librarian hears it all
  {
    who: 'librarian',
    sky: (look) => near(look, 50, 0.8),
    draw: ({ pen, color }) => {
      const { look } = pen;
      const skin = look.skins[1];
      for (const r of [0.44, 0.58, 0.72]) for (const side of [0, Math.PI]) pen.arc(near(look, 14, 0.52), 0.028, 0, 0, r, side - 0.42, side + 0.42);
      pen.blob(skin, [[-0.16, -0.22], [0.02, -0.4], [0.24, -0.26], [0.2, 0], [0.06, 0.16], [0, 0.36], [-0.16, 0.36], [-0.18, 0.1]]);
      const line = deep(look, skin, 0.45);
      pen.curve(line, 0.035, [[-0.08, -0.12], [0.02, -0.28], [0.14, -0.18], [0.1, 0], [-0.02, 0.1]]);
      pen.curve(line, 0.035, [[-0.02, -0.08], [0.05, -0.06], [0, 0.04]]);
      const items: ((small: Pen) => void)[] = [
        (small) => {
          small.line(look.ink, 0.07, [0, -0.3], [0, 0.4]);
          small.form(near(look, 2, 0.42), (c) => c.ellipse(0, 0, 0.5, 0.44, 0, Math.PI, TAU), 0.06);
        },
        (small) => {
          small.box(near(look, 33, 0.58), -0.46, 0.12, 0.92, 0.2, 0.06, 0.06);
          small.box(near(look, 110, 0.5), -0.5, 0, 1, 0.12, 0.05, 0.06);
          small.form(near(look, 33, 0.58), (c) => c.ellipse(0, 0, 0.46, 0.34, 0, Math.PI, TAU), 0.06);
        },
        (small) => {
          small.poly(near(look, 28, 0.42), [[-0.5, 0.1], [0.5, 0.1], [0.3, 0.38], [-0.3, 0.38]], 0.06);
          small.poly(look.pale, [[0.04, -0.46], [0.42, 0.02], [0.04, 0.02]], 0.06);
        },
        (small) => {
          small.blob(near(look, 140, 0.4), [[-0.46, 0], [-0.1, -0.36], [0.36, -0.3], [0.44, 0.16], [0, 0.34], [-0.44, 0.26]], 0.06);
          small.disc(look.pale, 0.06, -0.1, 0.11);
          small.disc(look.ink, 0.04, -0.1, 0.06);
        },
        (small) => sparkle(small, color(0), 0, 0, 0.5),
        (small) => small.poly(near(look, 14, 0.5), [[-0.4, 0.4], [-0.3, -0.3], [0, 0.05], [0.12, -0.5], [0.4, 0.4]], 0.06),
      ];
      items.forEach((draw, i) => pen.at([-0.62, -0.42, -0.58, 0.6, 0.44, 0.6][i], [-0.18, 0.14, 0.34, -0.2, 0.12, 0.34][i] - 0.06, 0.25, draw));
    },
  },
];

/** Small thoughts for small clouds, with a radius of one */
const NOTIONS: readonly ((pen: Pen, color: (index: number) => string) => void)[] = [
  (pen) => {
    // A fish
    const tone = near(pen.look, 20, 0.52);
    pen.poly(tone, [[0.3, 0], [0.74, -0.34], [0.74, 0.34]], 0.08);
    pen.ball(tone, -0.1, 0, 0.56, 0.36, 0, 0.08);
    pen.disc(pen.look.pale, -0.36, -0.08, 0.1);
    pen.disc(pen.look.ink, -0.38, -0.08, 0.06);
  },
  (pen) => {
    // An odd sock
    const tone = near(pen.look, 2, 0.46);
    pen.limb(tone, [[0, -0.62], [0.02, 0.12], [-0.42, 0.42]], [0.22, 0.22, 0.2], 0.08);
    for (const y of [-0.48, -0.22, 0.04]) pen.line(pen.look.pale, 0.1, [-0.2, y], [0.22, y]);
  },
  (pen) => {
    // Where is the key?
    const gold = near(pen.look, 46, 0.62);
    pen.stroke(gold, 0.18, (c) => c.arc(-0.36, 0, 0.24, 0, TAU));
    pen.line(gold, 0.17, [-0.1, 0], [0.66, 0]);
    pen.line(gold, 0.15, [0.38, 0], [0.38, 0.26]);
    pen.line(gold, 0.15, [0.6, 0], [0.6, 0.3]);
  },
  (pen) => {
    // Cake
    const cream = pen.look.pale;
    pen.poly(near(pen.look, 28, 0.5), [[-0.6, -0.1], [0.6, -0.1], [0.6, 0.5], [-0.6, 0.5]], 0.08);
    pen.flat(cream, -0.6, 0.14, 1.2, 0.12);
    pen.poly(near(pen.look, 350, 0.62), [[-0.6, -0.12], [0.3, -0.46], [0.6, -0.12]], 0.08);
    pen.ball(near(pen.look, 0, 0.42), 0.26, -0.52, 0.14, 0.14, 0, 0.06);
  },
  (pen, color) => {
    // A ball in the net
    pen.ball(pen.look.pale, 0, 0, 0.56, 0.56, 0, 0.09);
    for (let i = 0; i < 5; i++) pen.disc(color(0), ...polar(0.42, (i / 5) * TAU - Math.PI / 2), 0.13);
    pen.disc(color(0), 0, 0, 0.17);
  },
  (pen) => {
    // The sun, tomorrow
    const gold = near(pen.look, 48, 0.76);
    for (let i = 0; i < 9; i++) pen.line(gold, 0.13, polar(0.5, (i / 9) * TAU), polar(0.7, (i / 9) * TAU));
    pen.ball(gold, 0, 0, 0.36, 0.36, 0, 0.07);
  },
  (pen) => {
    // Round and round
    pen.stroke(near(pen.look, 280, 0.42), 0.13, (c) => {
      for (let i = 0; i <= 40; i++) c.lineTo(...polar(0.04 + i * 0.015, i * 0.42));
    });
  },
];

// ── The reading room. The table top is y = 0. ─────────

/** Bumps of a cloud: place and radius, for a cloud that is 1.6 wide and 1 high */
const BUMPS: readonly (readonly [number, number, number])[] = [
  [-0.56, 0.06, 0.29], [-0.44, -0.2, 0.27], [-0.14, -0.27, 0.3], [0.2, -0.26, 0.3], [0.5, -0.16, 0.28], [0.58, 0.1, 0.27], [0.34, 0.26, 0.25], [0.04, 0.3, 0.26], [-0.28, 0.27, 0.26],
];
const SMALL: readonly (readonly [number, number, number])[] = [[-0.5, 0.06, 0.58], [-0.1, -0.34, 0.62], [0.42, -0.14, 0.6], [0.3, 0.32, 0.52], [-0.2, 0.36, 0.52]];
function drawCloud(pen: Pen, bumps: typeof BUMPS, fill: string, rim: number, wobble: number, draw: () => void) {
  const { look } = pen;
  const trace = (more: number, dx = 0, dy = 0) => (c: Ctx) => {
    bumps.forEach(([x, y, r], i) => {
      const grown = r * (1 + (((i * 0.755 + wobble) % 1) - 0.5) * 0.16) + more;
      c.moveTo(x + dx + grown, y + dy);
      c.arc(x + dx, y + dy, grown, 0, TAU);
    });
    c.rect(-0.3 + dx, -0.2 + dy, 0.6, 0.4);
  };
  pen.form(withAlpha(look.ink, look.night ? 0.5 : 0.22), trace(rim + 0.012, 0.02, 0.05), 0);
  pen.form(deep(look, look.pale, 0.62), trace(rim + Math.max(0.012, 1.1 / pen.pixel)), 0);
  pen.form(look.pale, trace(rim), 0);
  pen.form(fill, trace(0), 0);
  pen.clip(trace(0), draw);
}
function drawLamp(pen: Pen, x: number, shade: string) {
  const { look } = pen;
  const brass = near(look, 46, 0.6);
  const glow = lerpColor(look.pale, near(look, 50, 0.88), 0.4);
  pen.at(x, 0, 1, (lamp) => {
    lamp.facet(withAlpha(glow, look.night ? 0.28 : 0.5), [-0.13, -0.27], [0.13, -0.27], [0.22, 0.015], [-0.22, 0.015]);
    lamp.line(brass, 0.022, [0, -0.02], [0, -0.32]);
    lamp.box(brass, -0.07, -0.025, 0.14, 0.03, 0.012, 0.012);
    lamp.form(shade, (c) => {
      c.moveTo(-0.15, -0.26);
      c.quadraticCurveTo(-0.13, -0.37, -0.06, -0.37);
      c.lineTo(0.06, -0.37);
      c.quadraticCurveTo(0.13, -0.37, 0.15, -0.26);
      c.closePath();
    }, 0.014);
    lamp.line(light(look, shade, 0.5), 0.014, [-0.09, -0.33], [0.05, -0.34]);
    lamp.line(brass, 0.012, [0.08, -0.26], [0.08, -0.19]);
  });
}
function drawBook(pen: Pen, color: string, trim: string, kind: number) {
  const { look } = pen;
  if (kind === 0) {
    // Held up: we see the cover
    pen.box(look.pale, -0.135, -0.29, 0.27, 0.19, 0.008, 0.012);
    pen.box(color, -0.15, -0.28, 0.144, 0.2, 0.012, 0.014);
    pen.box(color, 0.006, -0.28, 0.144, 0.2, 0.012, 0.014);
    pen.disc(trim, 0.078, -0.19, 0.036, 0.046);
    pen.line(trim, 0.012, [-0.125, -0.26], [-0.125, -0.1]);
    pen.line(deep(look, color, 0.45), 0.012, [0, -0.28], [0, -0.08]);
  } else {
    // Open on the table
    for (const side of [-1, 1]) {
      pen.form(look.pale, (c) => {
        c.moveTo(0, -0.012);
        c.quadraticCurveTo(side * 0.08, -0.075, side * 0.17, -0.04);
        c.lineTo(side * 0.185, 0.016);
        c.quadraticCurveTo(side * 0.09, -0.02, 0, 0.03);
        c.closePath();
      }, 0.012);
      for (const t of [0.3, 0.6]) pen.curve(deep(look, look.pale, 0.35), 0.007, [[side * 0.04, -0.036 + t * 0.03], [side * 0.1, -0.052 + t * 0.03], [side * 0.15, -0.042 + t * 0.03]]);
    }
    pen.line(color, 0.02, [-0.185, 0.022], [0, 0.036], [0.185, 0.022]);
  }
}
function drawPile(pen: Pen, x: number, color: (index: number) => string, count: number) {
  for (let i = 0; i < count; i++) {
    const shift = ((i * 0.755) % 1) * 0.04 - 0.02;
    pen.box(color(i), x - 0.1 + shift, -0.05 * (i + 1), 0.2, 0.05, 0.008, 0.012);
    pen.flat(pen.look.pale, x + 0.07 + shift, -0.05 * (i + 1) + 0.01, 0.034, 0.03);
  }
}
function drawCat(pen: Pen, coat: string) {
  const { look } = pen;
  const dark = distinct(coat, [deep(look, coat, 0.5), look.pale], 60);
  pen.curve(coat, 0.06, [[0.2, -0.05], [0.33, 0.0], [0.36, 0.1], [0.3, 0.15]]);
  pen.blob(coat, [[-0.24, 0], [-0.2, -0.2], [0, -0.26], [0.2, -0.18], [0.26, 0]], 0.016);
  for (const x of [0.02, 0.1, 0.18]) pen.curve(dark, 0.02, [[x, -0.23 + x * 0.3], [x + 0.02, -0.16], [x, -0.1]]);
  pen.at(-0.15, -0.22, 0.125, (head) => {
    for (const side of [-1, 1]) head.poly(coat, [[side * 0.85, -0.3], [side * 0.8, -1.25], [side * 0.15, -0.8]], 0.12);
    head.ball(coat, 0, 0, 1, 0.84, 0, 0.12);
    const line = distinct(coat, [look.ink, look.pale], 80);
    for (const side of [-1, 1]) {
      head.line(line, 0.13, [side * 0.2, -0.06], [side * 0.56, -0.06]);
      head.line(line, 0.05, [side * 0.6, 0.24], [side * 1.2, 0.18]);
    }
    head.facet(near(look, 355, 0.6), [-0.12, 0.16], [0.12, 0.16], [0, 0.3]);
    head.curve(line, 0.07, [[-0.22, 0.4], [0, 0.32], [0.22, 0.4]]);
  });
  pen.ball(coat, -0.12, -0.03, 0.06, 0.035, 0, 0.014);
}

/** Readers sit behind the table. A person is one unit tall when standing */
function drawReader(pen: Pen, wear: Wear, way: number, book: string, trim: string) {
  const [lift, base] = [0.4, posed({ hip: [0, -0.3], neck: [0, -0.62], feet: [[-0.06, 0], [0.06, 0]] })];
  const sit = (pose: Partial<Pose>, mood: Mood) => pen.clip((c) => c.rect(-0.6, -1.4, 1.2, 1.4), () => pen.at(0, lift - 0.12, 1, (who) => drawPerson(who, { ...wear, cut: wear.cut === 'coat' ? 'trousers' : wear.cut }, posed(pose, base), { mood })));
  const onTable = lift - 0.12;
  if (way === 0) {
    // Nose in the book
    sit({ hands: [[-0.15, -onTable - 0.17], [0.15, -onTable - 0.17]], nod: 0.04 }, 'calm');
    drawBook(pen, book, trim, 0);
    for (const side of [-1, 1]) pen.ball(wear.skin, side * 0.15, -0.15, 0.03, 0.036, 0, 0.012);
  } else if (way === 1) {
    // Chin in both hands
    drawBook(pen, book, trim, 1);
    sit({ hands: [[-0.17, -onTable - 0.05], [0.17, -onTable - 0.05]], nod: 0 }, 'smile');
    for (const side of [-1, 1]) {
      pen.limb(wear.top, [[side * 0.17, -0.04], [side * 0.13, -0.24]], [0.036, 0.031]);
      pen.ball(wear.skin, side * 0.105, -0.36, 0.034, 0.05, side * 0.3, 0.014);
      pen.limb(wear.skin, [[side * 0.13, -0.25], [side * 0.11, -0.33]], [0.024, 0.026], 0);
    }
  } else if (way === 2) {
    // Looks up from the page
    sit({ hands: [[-0.15, -onTable - 0.03], [0.15, -onTable - 0.03]], face: 0.55, nod: -0.16 }, 'open');
    drawBook(pen, book, trim, 1);
  } else {
    // Eyes closed, one hand on the page
    sit({ hands: [[-0.13, -onTable - 0.03], [0.1, -0.6]], arms: [1, 1], face: -0.4, nod: 0.12 }, 'closed');
    drawBook(pen, book, trim, 1);
  }
}

const WIDE = 1.5;
const TALL = 1.76;

export const silentLibraryThoughts: PatternGenerator = {
  name: 'silent-library-thoughts',
  displayName: 'Silent Library Thoughts',
  description: 'Nobody says a word in the reading room, but the thoughts are loud. Clouds push each other over the tables: a dragon, a storm at sea, a lost umbrella and a sandwich that gets bigger. Two readers think of each other, and the cat thinks of nothing.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const [places, order, people] = [forkPlaces(rand), forkRand(rand), forkPlaces(rand)];
    const [slideX, slideY, firstColor, firstWorld, firstNotion, firstPose] = rolls(order, 8);
    const size = getParam(options, paramDefs, 'thoughtSize');
    const imagination = getParam(options, paramDefs, 'imagination');
    const readers = getParam(options, paramDefs, 'readers');
    const look = lookOf(bg, fgColors);
    const { ink, pale, brights, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), size * 0.305, 82);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [reach, depth] = [width / 2 / unit, height / 2 / unit];
    const pen = new Pen(ctx, look, unit, 0.02);
    /** Larger thoughts do not make larger people */
    const human = size ** -0.7;

    const shades = look.single ? [0.5, 0.3, 0.72, 0.4, 0.6].map((level) => toned(look, brights[0], level)) : night ? brights.map((color) => toned(look, color, 0.62)) : brights;
    const color = (n: number) => shades[wrap(n + Math.floor(firstColor * 12), shades.length)];
    // The room is calm, so that the clouds can be loud
    const wood = near(look, 28, night ? 0.4 : 0.44);
    const room = lerpColor(lerpColor(bg, wood, night ? 0.24 : 0.34), look.single ? bg : near(look, 200, 0.5), 0.14);
    const quiet = (n: number) => lerpColor(room, color(n), night ? 0.24 : 0.3);
    const table = night ? wood : lerpColor(wood, pale, 0.08);
    const green = near(look, 145, night ? 0.5 : 0.4);

    const [cols, rows] = [Math.ceil(reach / WIDE) + 2, Math.ceil(depth / TALL) + 2];
    const xOf = (col: number, row: number) => (col + slideX - 0.5 + wrap(row, 2) * 0.5) * WIDE;
    const yOf = (row: number) => (row + slideY) * TALL;
    for (let row = -rows; row <= rows; row++) {
      const y = yOf(row);
      if (y - TALL - 0.2 > depth || y + 0.45 < -depth) continue;
      // Shelves of books, nearly the colour of the wall
      const top = y - TALL + 0.24;
      pen.flat(room, -reach - 0.1, top, reach * 2 + 0.2, TALL);
      const plank = lerpColor(room, wood, 0.5);
      for (let shelf = 0; shelf < 4; shelf++) {
        const floor = top + 0.34 + shelf * 0.37;
        const from = Math.floor((-reach - slideX) / 0.075) - 1;
        for (let i = from; (i + slideX) * 0.075 < reach + 0.1; i++) {
          const roll = (Math.abs(i * 0.755 + shelf * 0.31 + row * 0.17) % 1) * 0.12;
          if (wrap(i * 5 + shelf * 3 + row, 17) === 0) continue;
          pen.flat(quiet(i * 7 + shelf * 3 + (wrap(i, 3) === 0 ? 1 : 0)), (i + slideX) * 0.075, floor - 0.3 + roll, 0.066, 0.3 - roll, 0.008);
        }
        pen.flat(plank, -reach - 0.1, floor, reach * 2 + 0.2, 0.045);
      }
    }
    for (let row = -rows; row <= rows; row++) {
      const y = yOf(row);
      if (y - TALL - 0.2 > depth || y + 0.45 < -depth) continue;
      const seats = [];
      for (let col = -cols; col <= cols; col++) {
        const x = xOf(col, row);
        if (Math.abs(x) > reach + 1.7) continue;
        const own = rolls(places(col, row), 14);
        const world = WORLDS[wrap(col * 5 + row * 4 + Math.floor(firstWorld * WORLDS.length), WORLDS.length)];
        const cat = world.who !== 'pair' && wrap(col * 2 + row * 3, 7) === 0;
        const wearAt = (key: number): Wear => {
          const next = people(col, row * 2 + key);
          const wear = wearOf(look, next, room, shades);
          const old = own[9 + key] > 0.76;
          return { ...wear, child: old ? false : wear.child, style: wear.child && !old ? wear.style % 6 : wear.style, hair: old ? distinct(wear.skin, [look.hairs[5], pale], 40) : wear.child ? look.hairs[wrap(Math.floor(own[6] * 5) + key, 5)] : wear.hair };
        };
        const [one, two] = [wearAt(0), wearAt(1)];
        const vivid = own[2] < 0.12 + imagination * 0.9;
        const here = [own[0] < readers || world.who === 'pair', own[1] < readers || world.who === 'pair' || cat];
        seats.push({ col, x, own, world, cat, one: world.who === 'librarian' ? { ...one, child: false, specs: true, style: 1 } : one, two, vivid, here });
      }
      const pose = (n: number) => wrap(n + Math.floor(firstPose * 4), 4);
      // Everybody sits with a pile of books in front of the shelves
      for (const { x, col, one, two, here, cat, world } of seats) {
        if (here[0]) pen.at(x, y, human, (seat) => drawReader(seat, one, world.who === 'pair' ? 1 : pose(col + row), color(col), distinct(color(col), [color(col + 1), pale], 80)));
        if (here[1] && !cat) pen.at(x + WIDE / 2, y, human, (seat) => drawReader(seat, two, world.who === 'pair' ? 1 : pose(col + row + 2), color(col + 2), distinct(color(col + 2), [color(col + 3), pale], 80)));
      }
      // The table goes on and on
      pen.flat(withAlpha(ink, 0.25), -reach - 0.1, y + 0.2, reach * 2 + 0.2, 0.09);
      pen.flat(deep(look, table, 0.3), -reach - 0.1, y + 0.05, reach * 2 + 0.2, 0.17);
      pen.flat(light(look, table, 0.12), -reach - 0.1, y - 0.012, reach * 2 + 0.2, 0.07);
      pen.line(deep(look, table, 0.6), 0.016, [-reach - 0.1, y - 0.012], [reach + 0.1, y - 0.012]);
      for (const { x, col, own, cat } of seats) {
        for (const side of [-1, 1]) pen.box(deep(look, table, 0.16), x + side * WIDE * 0.25 - 0.3, y + 0.085, 0.6, 0.1, 0.015, 0.01);
        pen.at(x + WIDE * 0.25, y, human, (spot) => drawLamp(spot, 0, green));
        const free = own[7] < 0.5;
        pen.at(x - WIDE * 0.25, y, human, (spot) => (free ? drawPile(spot, 0, (n) => color(n + col), 2 + Math.floor(own[8] * 3)) : drawLamp(spot, 0, green)));
        if (cat) pen.at(x + WIDE / 2, y, human * 1.1, (spot) => drawCat(spot, look.single ? color(col) : [near(look, 28, 0.56), lerpColor(ink, pale, 0.3), light(look, near(look, 40, 0.7), 0.4)][wrap(col, 3)]));
      }
      // First the large clouds, then the small ones that squeeze in between
      const head = y - 0.52 * human;
      const trail = (x: number, from: number, to: number, bend: number) => {
        for (const [t, r] of [[0, 0.024], [0.5, 0.034], [1, 0.048]]) pen.ball(pale, x + bend * t, mix(from, to, t), r, r * 0.86, 0, 0.014);
      };
      const raised = y - TALL + 0.56;
      for (const { x, own, world, one, two, vivid, here, col } of seats) {
        if (!here[0]) continue;
        const swell = 0.94 + own[3] * 0.1;
        const cy = raised + (wrap(col, 2) - 0.5) * 0.1;
        trail(x + 0.12, head + 0.05, cy + 0.6, 0.03);
        const fill = vivid ? world.sky(look) : quiet(col + 1);
        pen.at(x, cy, swell, (cloud) => drawCloud(cloud, BUMPS, fill, 0.034, own[4], () => {
          if (vivid) world.draw({ pen: cloud, own, color: (n) => color(n + col), other: world.who === 'pair' ? two : one });
          else for (const dx of [-0.28, 0, 0.28]) cloud.disc(pale, dx, 0.02, 0.075);
        }), (own[5] - 0.5) * 0.08);
      }
      for (const { x, own, world, one, vivid, here, cat, col } of seats) {
        if (!here[1]) continue;
        const pair = world.who === 'pair';
        const r = (pair ? 0.27 : 0.215) * (0.94 + own[12] * 0.12);
        const [cx, cy] = [x + WIDE / 2 + 0.03, raised + 0.4 - (pair ? 0.06 : 0)];
        trail(cx + (cat ? -0.1 : 0.1), head + (cat ? 0.16 : 0.05), cy + r + 0.02, -0.03);
        const notion = NOTIONS[wrap(col * 3 + row * 2 + Math.floor(firstNotion * NOTIONS.length), NOTIONS.length)];
        pen.at(cx, cy, r, (cloud) => drawCloud(cloud, SMALL, cat ? pale : pair ? near(look, 350, 0.78) : light(look, color(col + 1), 0.72), 0.12, own[11], () => {
          if (cat || !vivid) return;
          if (pair) cloud.at(0, 0.1, 0.62, (face) => drawHead(face, one, 0.2, false, 'smile'), 0, false, 0.09);
          else cloud.at(0, 0, 0.92, (small) => notion(small, (n) => color(n + col)));
        }));
      }
    }
    ctx.restore();
  },
};
