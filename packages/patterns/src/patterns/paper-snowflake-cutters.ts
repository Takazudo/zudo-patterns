import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'flakeSize', label: 'Flake Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cutouts', label: 'Cutouts (few to many)', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'snips', label: 'Snips (tidy to untidy)', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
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

// ── Cuts. The flake has a radius of one, y points out along the arm. ─────────

/**
 * One cut in the folded paper. It comes back six times, on the arms or in the
 * valleys between them, or twelve times when it lies beside the fold.
 */
interface Cut {
  on: 'arm' | 'valley' | 'pair';
  points: readonly Dot[];
}
const smoothed = (points: readonly Dot[]): Dot[] =>
  points.flatMap((b, i) => {
    const [a, c, d] = [points[wrap(i - 1, points.length)], points[(i + 1) % points.length], points[(i + 2) % points.length]];
    return [0, 0.25, 0.5, 0.75].map((t): Dot => {
      const spline = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
      return [spline(0), spline(1)];
    });
  });
/** Both halves of a shape on the fold, from its right half */
const both = (half: readonly Dot[]): Dot[] => [...half, ...half.filter(([x]) => x > 0.0001).reverse().map(([x, y]): Dot => [-x, y])];
const straight = (on: Cut['on'], points: readonly Dot[]): Cut => ({ on, points });
const folded = (on: 'arm' | 'valley', half: readonly Dot[]): Cut => ({ on, points: both(half) });
const soft = (on: 'arm' | 'valley', half: readonly Dot[]): Cut => ({ on, points: smoothed(both(half)) });
const curvy = (points: readonly Dot[]): Cut => ({ on: 'pair', points: smoothed(points) });
const oval = (on: Cut['on'], x: number, y: number, rx: number, ry = rx, turn = 0): Cut => ({
  on,
  points: Array.from({ length: 14 }, (_, i): Dot => {
    const [u, v] = [Math.cos((i / 14) * TAU) * rx, Math.sin((i / 14) * TAU) * ry];
    return [x + u * Math.cos(turn) - v * Math.sin(turn), y + u * Math.sin(turn) + v * Math.cos(turn)];
  }),
});
const gem = (on: Cut['on'], x: number, y: number, rx: number, ry: number, turn = 0): Cut => ({
  on,
  points: [[0, -ry], [rx, 0], [0, ry], [-rx, 0]].map(([u, v]): Dot => [x + u * Math.cos(turn) - v * Math.sin(turn), y + u * Math.sin(turn) + v * Math.cos(turn)]),
});
const strip = (on: Cut['on'], line: readonly Dot[], widths: readonly number[]): Cut => {
  const spots = sampleLimb(line, widths, line.length < 3 ? 1 : 4);
  const side = (sign: number) =>
    spots.map(([x, y, w], i): Dot => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(spots.length - 1, i + 1)]];
      const heading = Math.atan2(b[1] - a[1], b[0] - a[0]);
      return [x + Math.sin(heading) * w * sign, y - Math.cos(heading) * w * sign];
    });
  return { on, points: [...side(1), ...side(-1).reverse()] };
};
/** The tip points out */
const heart = (on: 'arm' | 'valley', y: number, r: number): Cut => soft(on, [[0, y + r * 0.62], [r * 0.5, y + r * 1.05], [r * 1.02, y + r * 0.55], [r * 0.62, y - r * 0.32], [0.001, y - r]]);
const star = (on: 'arm' | 'valley', y: number, r: number, points = 6): Cut => ({ on, points: Array.from({ length: points * 2 }, (_, i): Dot => polar(i % 2 ? r * 0.48 : r, (i / points) * Math.PI + Math.PI / 2, 0, y)) });

interface Theme {
  paper: readonly Cut[];
  /** Holes that make the picture */
  holes: readonly Cut[];
  /** Paper that stays inside a hole */
  inside?: readonly Cut[];
  /** More holes, the first ones come first */
  extra?: readonly Cut[];
}

/** The middle: from a hexagon with a few cuts to lace */
const HEARTS: readonly (readonly Cut[])[] = [
  [gem('arm', 0, 0.2, 0.055, 0.13), gem('valley', 0, 0.31, 0.04, 0.065), oval('arm', 0, 0.07, 0.022, 0.03), oval('arm', 0, 0.385, 0.022)],
  [soft('arm', [[0, 0.09], [0.075, 0.24], [0, 0.31]]), soft('valley', [[0, 0.21], [0.045, 0.32], [0, 0.37]]), oval('valley', 0, 0.1, 0.02), oval('arm', 0, 0.38, 0.02)],
  [heart('arm', 0.24, 0.085), gem('valley', 0, 0.17, 0.028, 0.08), oval('valley', 0, 0.32, 0.03), oval('arm', 0, 0.09, 0.018)],
  [folded('arm', [[0, 0.1], [0.09, 0.2], [0, 0.17]]), folded('arm', [[0, 0.24], [0.13, 0.32], [0, 0.31]]), gem('valley', 0, 0.27, 0.026, 0.09), oval('valley', 0, 0.1, 0.02)],
];
const middle = (arm: number, valley: number): Cut => ({ on: 'arm', points: Array.from({ length: 12 }, (_, i): Dot => polar(i % 2 ? valley : arm, (i / 12) * TAU + Math.PI / 2)) });

const THEMES: readonly Theme[] = [
  {
    // Foxes, and their tails
    paper: [middle(0.5, 0.44), folded('arm', [[0, 0.36], [0.09, 0.45], [0.27, 0.6], [0.225, 0.74], [0.25, 1], [0.1, 0.875], [0, 0.86]]), soft('valley', [[0, 0.36], [0.035, 0.42], [0.05, 0.66], [0.15, 0.84], [0.1, 0.98], [0, 1.04]])],
    holes: [curvy([[0.055, 0.665], [0.1, 0.72], [0.165, 0.735], [0.12, 0.68]]), folded('arm', [[0, 0.41], [0.045, 0.475], [0, 0.49]]), straight('pair', [[0.215, 0.94], [0.135, 0.865], [0.195, 0.81]]), folded('valley', [[0, 0.84], [0.05, 0.8], [0.1, 0.85], [0.075, 0.93], [0, 0.985]])],
    extra: [straight('pair', [[0.12, 0.53], [0.215, 0.61], [0.2, 0.64], [0.1, 0.57]]), gem('arm', 0, 0.79, 0.025, 0.05), oval('valley', 0, 0.7, 0.016, 0.05)],
  },
  {
    // A street of houses with stars above
    paper: [middle(0.47, 0.5), folded('arm', [[0, 0.36], [0.2, 0.38], [0.2, 0.66], [0.285, 0.655], [0.03, 0.95], [0.03, 1.02], [0, 1.05]]), straight('pair', [[0.1, 0.8], [0.1, 0.96], [0.17, 0.96], [0.17, 0.74]]), strip('valley', [[0, 0.4], [0, 0.86]], [0.02, 0.016]), star('valley', 0.88, 0.14)],
    holes: [folded('arm', [[0, 0.41], [0.05, 0.41], [0.05, 0.52], [0.03, 0.555], [0, 0.565]]), straight('pair', [[0.085, 0.5], [0.155, 0.5], [0.155, 0.62], [0.085, 0.62]]), oval('arm', 0, 0.735, 0.055)],
    inside: [strip('pair', [[0.12, 0.49], [0.12, 0.63]], [0.007, 0.007]), strip('pair', [[0.08, 0.56], [0.16, 0.56]], [0.007, 0.007]), strip('arm', [[0, 0.67], [0, 0.8]], [0.007, 0.007]), strip('arm', [[-0.06, 0.735], [0.06, 0.735]], [0.007, 0.007])],
    extra: [oval('valley', 0, 0.88, 0.035), strip('pair', [[0.07, 0.645], [0.17, 0.645]], [0.008, 0.008]), gem('arm', 0, 0.86, 0.018, 0.035), oval('valley', 0, 0.6, 0.01, 0.04)],
  },
  {
    // Dancers hand in hand
    paper: [middle(0.42, 0.36), strip('pair', [[0.06, 0.34], [0.07, 0.5]], [0.022, 0.03]), soft('arm', [[0, 0.44], [0.12, 0.43], [0.25, 0.475], [0.15, 0.6], [0.055, 0.68], [0.085, 0.77], [0.03, 0.8], [0, 0.8]]), strip('pair', [[0.05, 0.76], [0.2, 0.71], [0.33, 0.77], [0.44, 0.762]], [0.032, 0.028, 0.024, 0.026]), oval('arm', 0, 0.88, 0.085, 0.09), oval('pair', 0.085, 0.95, 0.045), heart('valley', 0.93, 0.085)],
    holes: [heart('arm', 0.575, 0.055), oval('pair', 0.032, 0.875, 0.013, 0.017), strip('arm', [[-0.026, 0.838], [0, 0.828], [0.026, 0.838]], [0.006, 0.008, 0.006])],
    extra: [oval('pair', 0.06, 0.475, 0.016), oval('pair', 0.13, 0.482, 0.016), oval('pair', 0.19, 0.5, 0.014), oval('arm', 0, 0.735, 0.014), heart('valley', 0.93, 0.03)],
  },
  {
    // Fir trees with hares between them
    paper: [middle(0.46, 0.44), folded('arm', [[0, 0.36], [0.045, 0.36], [0.045, 0.48], [0.25, 0.47], [0.13, 0.62], [0.19, 0.62], [0.09, 0.76], [0.14, 0.765], [0.045, 0.89], [0.07, 0.91], [0, 1.03]]), strip('valley', [[0, 0.4], [0, 0.72]], [0.03, 0.03]), soft('valley', [[0, 0.64], [0.085, 0.66], [0.095, 0.76], [0.07, 0.83], [0.075, 0.99], [0.03, 0.99], [0.02, 0.87], [0, 0.865]])],
    holes: [oval('pair', 0.034, 0.795, 0.011, 0.016), folded('arm', [[0, 0.51], [0.1, 0.51], [0, 0.6]]), folded('arm', [[0, 0.655], [0.07, 0.655], [0, 0.735]]), folded('arm', [[0, 0.8], [0.045, 0.8], [0, 0.87]])],
    extra: [oval('valley', 0, 0.71, 0.03, 0.025), oval('pair', 0.16, 0.51, 0.016), oval('arm', 0, 0.43, 0.014), oval('valley', 0, 0.54, 0.01, 0.05)],
  },
  {
    // Swans that make a heart
    paper: [middle(0.46, 0.4), curvy([[0, 0.42], [0.12, 0.4], [0.24, 0.44], [0.33, 0.6], [0.23, 0.575], [0.13, 0.6], [0.02, 0.55]]), strip('pair', [[0.045, 0.5], [0.1, 0.62], [0.185, 0.74], [0.16, 0.87], [0.07, 0.9], [0.028, 0.835]], [0.055, 0.04, 0.03, 0.028, 0.034, 0.022]), strip('pair', [[0.045, 0.85], [0, 0.79]], [0.022, 0.012]), strip('valley', [[0, 0.36], [0, 0.8]], [0.018, 0.016]), soft('valley', [[0, 0.68], [0.05, 0.78], [0.04, 0.92], [0, 1.0]])],
    holes: [oval('pair', 0.085, 0.89, 0.011), strip('pair', [[0.1, 0.5], [0.17, 0.485], [0.24, 0.52]], [0.007, 0.014, 0.005]), oval('valley', 0, 0.85, 0.014, 0.06)],
    extra: [strip('pair', [[0.1, 0.545], [0.17, 0.53], [0.23, 0.55]], [0.005, 0.011, 0.004]), oval('arm', 0, 0.43, 0.014), oval('valley', 0, 0.42, 0.01, 0.03)],
  },
  {
    // Cats from behind, and their fish
    paper: [middle(0.47, 0.42), curvy([[0.05, 0.42], [0.21, 0.43], [0.235, 0.52], [0.2, 0.66], [0.13, 0.7], [0.06, 0.66], [0.025, 0.52]]), straight('pair', [[0.05, 0.7], [0.045, 0.79], [0.035, 0.9], [0.09, 0.855], [0.15, 0.858], [0.215, 0.91], [0.205, 0.78], [0.18, 0.7], [0.12, 0.665]]), strip('pair', [[0.2, 0.46], [0.29, 0.54], [0.3, 0.68], [0.36, 0.74], [0.4, 0.68]], [0.032, 0.03, 0.026, 0.024, 0.02]), strip('valley', [[0, 0.7], [0, 0.85]], [0.012, 0.01]), soft('valley', [[0, 0.8], [0.06, 0.87], [0.05, 0.95], [0.015, 0.99], [0.06, 1.05], [0, 1.025]])],
    holes: [strip('arm', [[0, 0.52], [0, 0.6]], [0.004, 0.018]), strip('pair', [[0.125, 0.5], [0.125, 0.62]], [0.005, 0.01]), straight('pair', [[0.055, 0.865], [0.085, 0.84], [0.06, 0.82]]), oval('pair', 0.022, 0.86, 0.01)],
    extra: [strip('pair', [[0.085, 0.64], [0.125, 0.625], [0.17, 0.64]], [0.004, 0.008, 0.004]), oval('valley', 0, 0.92, 0.014, 0.03), oval('pair', 0.085, 0.48, 0.012), oval('pair', 0.165, 0.48, 0.012)],
  },
  {
    // Owls on leafy twigs
    paper: [middle(0.46, 0.42), soft('arm', [[0, 0.4], [0.12, 0.42], [0.225, 0.58], [0.2, 0.8], [0.215, 0.99], [0.09, 0.92], [0, 0.91]]), strip('valley', [[0, 0.38], [0, 0.98]], [0.02, 0.012]), strip('pair', [[0.24, 0.42], [0.3, 0.52]], [0.01, 0.01]), ...[0.72, 0.85].map((y): Cut => ({ on: 'valley', points: smoothed([[0, y - 0.04], [0.06, y - 0.02], [0.12, y + 0.08], [0.04, y + 0.05], [0, y + 0.02], [-0.04, y + 0.05], [-0.12, y + 0.08], [-0.06, y - 0.02]]) }))],
    holes: [oval('pair', 0.085, 0.79, 0.068), folded('arm', [[0, 0.65], [0.028, 0.725], [0, 0.735]]), strip('pair', [[0.16, 0.5], [0.175, 0.6], [0.16, 0.68]], [0.004, 0.012, 0.004])],
    inside: [oval('pair', 0.08, 0.79, 0.034)],
    extra: [strip('arm', [[-0.04, 0.6], [0, 0.575], [0.04, 0.6]], [0.004, 0.011, 0.004]), strip('pair', [[0.045, 0.545], [0.08, 0.52], [0.115, 0.545]], [0.004, 0.01, 0.004]), strip('arm', [[-0.04, 0.5], [0, 0.475], [0.04, 0.5]], [0.004, 0.011, 0.004]), oval('valley', 0, 0.56, 0.009, 0.05)],
  },
  {
    // Snowmen in top hats
    paper: [middle(0.45, 0.42), oval('arm', 0, 0.52, 0.175), oval('arm', 0, 0.75, 0.115), folded('arm', [[0, 0.84], [0.15, 0.84], [0.15, 0.87], [0.09, 0.87], [0.1, 1.02], [0, 1.02]]), strip('pair', [[0.14, 0.56], [0.27, 0.65], [0.41, 0.71]], [0.018, 0.015, 0.016]), strip('valley', [[0, 0.78], [0, 1.0]], [0.018, 0.012]), strip('pair', [[0.4, 0.7], [0.4, 0.87]], [0.012, 0.01]), strip('pair', [[0.33, 0.675], [0.34, 0.78]], [0.01, 0.008])],
    holes: [oval('pair', 0.042, 0.775, 0.014, 0.018), folded('arm', [[0, 0.69], [0.022, 0.75], [0, 0.755]]), folded('arm', [[0, 0.885], [0.085, 0.885], [0.088, 0.905], [0, 0.905]]), strip('pair', [[0.03, 0.645], [0.1, 0.665]], [0.008, 0.014]), oval('arm', 0, 0.57, 0.02), oval('arm', 0, 0.49, 0.02)],
    extra: [oval('arm', 0, 0.42, 0.018), star('valley', 0.52, 0.04), strip('pair', [[0.09, 0.44], [0.135, 0.52], [0.12, 0.6]], [0.004, 0.01, 0.004])],
  },
  {
    // Hares and their carrots
    paper: [middle(0.47, 0.44), soft('arm', [[0, 0.37], [0.11, 0.42], [0.195, 0.54], [0.15, 0.68], [0.105, 0.74], [0.16, 0.92], [0.125, 1.05], [0.06, 0.98], [0.03, 0.76], [0, 0.74]]), soft('valley', [[0, 0.4], [0.03, 0.52], [0.075, 0.74], [0.04, 0.8], [0, 0.8]]), strip('valley', [[0, 0.78], [0, 1.02]], [0.014, 0.022]), strip('pair', [[0.395, 0.68], [0.36, 0.84]], [0.012, 0.022])],
    holes: [oval('pair', 0.07, 0.6, 0.02, 0.028), folded('arm', [[0, 0.485], [0.03, 0.525], [0, 0.53]]), strip('pair', [[0.105, 0.98], [0.1, 0.88], [0.08, 0.79]], [0.012, 0.018, 0.004]), folded('arm', [[0.004, 0.43], [0.022, 0.43], [0.022, 0.47], [0.004, 0.47]])],
    extra: [strip('pair', [[0.06, 0.505], [0.14, 0.52]], [0.004, 0.006]), strip('pair', [[0.06, 0.475], [0.125, 0.468]], [0.004, 0.006]), strip('valley', [[-0.03, 0.72], [0.012, 0.715]], [0.004, 0.007]), strip('valley', [[0.028, 0.65], [-0.01, 0.645]], [0.004, 0.007])],
  },
  {
    // Deer with antlers like twigs
    paper: [middle(0.46, 0.4), soft('arm', [[0, 0.36], [0.055, 0.39], [0.07, 0.48], [0.11, 0.6], [0.085, 0.7], [0, 0.72]]), curvy([[0.08, 0.62], [0.17, 0.58], [0.27, 0.62], [0.2, 0.68], [0.09, 0.69]]), strip('pair', [[0.04, 0.69], [0.1, 0.78], [0.2, 0.83], [0.24, 0.96]], [0.024, 0.022, 0.02, 0.012]), strip('pair', [[0.1, 0.78], [0.085, 0.9], [0.1, 1.03]], [0.02, 0.018, 0.01]), strip('pair', [[0.16, 0.815], [0.165, 0.93]], [0.016, 0.01]), strip('pair', [[0.09, 0.88], [0.03, 0.95]], [0.014, 0.008]), strip('valley', [[0, 0.36], [0, 0.98]], [0.018, 0.012]), strip('valley', [[-0.09, 0.8], [0, 0.71], [0.09, 0.8]], [0.012, 0.018, 0.012]), gem('valley', 0, 0.95, 0.045, 0.08)],
    holes: [oval('pair', 0.05, 0.6, 0.016, 0.024), folded('arm', [[0, 0.4], [0.032, 0.425], [0, 0.455]]), strip('pair', [[0.13, 0.638], [0.22, 0.625]], [0.012, 0.006])],
    extra: [gem('arm', 0, 0.655, 0.015, 0.03), oval('valley', 0, 0.54, 0.008, 0.07), gem('valley', 0, 0.95, 0.018, 0.035)],
  },
  {
    // The old kind, all twigs and lace
    paper: [middle(0.44, 0.5), strip('arm', [[0, 0.3], [0, 0.94]], [0.04, 0.026]), ...[[0.5, 0.2], [0.66, 0.17], [0.8, 0.11]].map(([y, r]) => strip('pair', [[0, y], [r * 0.87, y + r * 0.6]], [0.028, 0.02])), gem('arm', 0, 0.96, 0.055, 0.085), gem('pair', 0.19, 0.64, 0.035, 0.05, -0.96), star('valley', 0.62, 0.1), oval('pair', 0.17, 0.78, 0.028)],
    holes: [oval('valley', 0, 0.62, 0.028), gem('arm', 0, 0.96, 0.02, 0.035)],
    extra: [oval('arm', 0, 0.46, 0.014, 0.03), gem('valley', 0, 0.45, 0.024, 0.045), oval('arm', 0, 0.74, 0.009, 0.03)],
  },
  {
    // Butterflies over tulips
    paper: [middle(0.45, 0.42), strip('arm', [[0, 0.36], [0, 0.9]], [0.026, 0.024]), curvy([[0.01, 0.68], [0.1, 0.86], [0.24, 0.97], [0.31, 0.86], [0.24, 0.72], [0.1, 0.65]]), curvy([[0.01, 0.67], [0.13, 0.67], [0.22, 0.6], [0.2, 0.49], [0.1, 0.49], [0.02, 0.58]]), strip('pair', [[0.01, 0.88], [0.035, 0.97], [0.09, 1.01]], [0.009, 0.008, 0.012]), strip('valley', [[0, 0.36], [0, 0.86]], [0.016, 0.014]), folded('valley', [[0, 0.8], [0.055, 0.84], [0.075, 0.98], [0.035, 0.93], [0, 1.0]])],
    holes: [curvy([[0.12, 0.83], [0.22, 0.91], [0.255, 0.85], [0.2, 0.76]]), oval('pair', 0.14, 0.565, 0.042, 0.032, 0.5)],
    extra: [oval('pair', 0.095, 0.755, 0.016, 0.03, -0.8), oval('valley', 0, 0.88, 0.014, 0.03), oval('pair', 0.27, 0.8, 0.012), oval('arm', 0, 0.44, 0.012, 0.03)],
  },
];

function traceCuts(ctx: Ctx, cuts: readonly Cut[]) {
  for (const { on, points } of cuts) {
    for (let arm = 0; arm < 6; arm++) {
      const angle = ((arm + (on === 'valley' ? 0.5 : 0)) * TAU) / 6;
      const [c, s] = [Math.cos(angle), Math.sin(angle)];
      for (const side of on === 'pair' ? [1, -1] : [1]) {
        points.forEach(([x, y], i) => {
          const spot: Dot = [x * side * c + y * s, x * side * s - y * c];
          if (i) ctx.lineTo(...spot);
          else ctx.moveTo(...spot);
        });
        ctx.closePath();
      }
    }
  }
}

interface Paper {
  front: string;
  back: string;
  table: string;
  shade: string;
}

/** A flake of radius one. What was cut away shows the table and a narrow shade. */
function drawFlake(pen: Pen, theme: Theme, heartOf: readonly Cut[], share: number, { front, table, shade }: Paper, lift = 0.035) {
  const { ctx, look } = pen;
  const edge = deep(look, front, look.single ? 0.35 : 0.3);
  const rim = Math.max(0.008, 0.6 / pen.pixel);
  const fill = (cuts: readonly Cut[], color: string, line?: string) => {
    ctx.beginPath();
    traceCuts(ctx, cuts);
    if (line) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = rim * 2;
      ctx.strokeStyle = line;
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  };
  ctx.save();
  ctx.translate(lift * 0.6, lift);
  fill(theme.paper, shade);
  ctx.restore();
  fill(theme.paper, front, edge);
  // Folds: every second face lies in a little shade. Too fine for a very small flake
  const fine = pen.pixel > 56;
  if (fine) {
    ctx.save();
    ctx.beginPath();
    traceCuts(ctx, theme.paper);
    ctx.clip();
    for (let i = 0; i < 6; i++) pen.facet(deep(look, front, 0.11), [0, 0], polar(1.3, (i / 6) * TAU - Math.PI / 2), polar(1.3, ((i + 0.5) / 6) * TAU - Math.PI / 2));
    for (let i = 0; i < 12; i++) pen.line(i % 2 ? deep(look, front, 0.2) : light(look, front, 0.35), 0.006, [0, 0], polar(1.2, (i / 12) * TAU - Math.PI / 2));
    ctx.restore();
  }
  const more = (cuts: readonly Cut[], least: number) => cuts.slice(0, Math.round(least + (cuts.length - least) * share));
  const holes = [...theme.holes, ...more(heartOf, 0), ...more(theme.extra ?? [], 0)];
  fill(holes, table, edge);
  if (fine) {
    ctx.save();
    ctx.beginPath();
    traceCuts(ctx, holes);
    ctx.clip();
    ctx.translate(lift * 0.3, lift * 0.45);
    ctx.beginPath();
    traceCuts(ctx, holes);
    ctx.fillStyle = shade;
    ctx.rect(-1.3, -1.3, 2.6, 2.6);
    ctx.fill('evenodd');
    ctx.restore();
  }
  if (theme.inside) fill(theme.inside, front);
}

/** The paper is still folded once: one half lies flat, the other one comes up. */
function drawOpening(pen: Pen, theme: Theme, heartOf: readonly Cut[], share: number, paper: Paper) {
  const { ctx } = pen;
  const half = (up: number, draw: () => void) => {
    ctx.save();
    ctx.beginPath();
    ctx.rect(-1.3, up < 0 ? -1.3 : 0, 2.6, 1.3);
    ctx.clip();
    draw();
    ctx.restore();
  };
  half(-1, () => drawFlake(pen, theme, heartOf, share, paper));
  ctx.save();
  ctx.transform(1, 0, 0.16, -0.36, 0, 0);
  half(1, () => drawFlake(pen, theme, heartOf, share, { ...paper, front: paper.back, table: paper.table }, 0.02));
  ctx.restore();
  pen.line(deep(pen.look, paper.front, 0.45), 0.014, [-0.98, 0], [0.98, 0]);
}

// ── Tools and helpers ─────────

/** Scissors for children, from the point (0, -1) to the grips (0, 1) */
function drawScissors(pen: Pen, grip: string, open: number) {
  const { look } = pen;
  const steel = look.night ? lerpColor(look.pale, look.ink, 0.16) : lerpColor(look.pale, look.ink, 0.24);
  for (const side of [-1, 1]) {
    pen.at(0, 0, 1, (p) => {
      p.form(steel, (c) => {
        c.moveTo(-0.015, 0.16);
        c.lineTo(-0.02, -0.86);
        c.quadraticCurveTo(0, -1.02, 0.09, -0.98);
        c.quadraticCurveTo(0.2, -0.92, 0.2, -0.7);
        c.lineTo(0.13, 0.12);
        c.closePath();
      });
      p.line(light(look, steel, 0.7), 0.03, [0.12, -0.72], [0.075, -0.05]);
      p.stroke(deep(look, grip, 0.72), 0.19, (c) => c.ellipse(-0.2, 0.66, 0.2, 0.3, 0.25, 0, TAU));
      p.limb(grip, [[0.05, 0.08], [0.0, 0.3], [-0.06, 0.44]], [0.085, 0.07, 0.06]);
      p.stroke(grip, 0.13, (c) => c.ellipse(-0.2, 0.66, 0.2, 0.3, 0.25, 0, TAU));
    }, side * open, side < 0);
  }
  pen.ball(steel, 0, 0, 0.075);
  pen.line(look.ink, 0.025, [-0.035, -0.03], [0.035, 0.03]);
}

/** The folded paper before it is opened: the point is at (0, 0), the arm runs up. */
function drawWedge(pen: Pen, theme: Theme, paper: Paper) {
  const { ctx, look } = pen;
  const { front, back, shade, table } = paper;
  pen.facet(shade, [0.03, 0.05], [-0.35, -1.0], [-0.05, -1.08], [0.31, -0.98]);
  for (const [i, shift] of [0.05, 0.025, 0].entries()) pen.poly(i === 1 ? back : lerpColor(front, look.ink, 0.12 - i * 0.06), [[0, 0], [-0.3 + shift * 0.6, -1.0 + shift], [0.02 + shift, -1.06 + shift], [0.29 + shift, -1.0 + shift]], 0.018);
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(0, 0);
  for (const [x, y] of [[-0.29, -0.98], [0.02, -1.04], [0.28, -0.98]]) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.clip();
  // Half of the first cuts, at the fold
  for (const { points } of theme.holes.slice(0, 3)) pen.poly(table, points.map(([x, y]): Dot => [Math.abs(x) * 0.95 - 0.29 * y, -y * 0.96]), 0.012);
  ctx.restore();
  pen.line(light(look, front, 0.5), 0.012, [0.02, -1.02], [0, -0.06]);
}

const SNIPS: readonly ((pen: Pen, color: string) => void)[] = [
  (p, c) => p.poly(c, [[-0.8, 0.6], [0.9, 0.5], [0, -0.9]], 0.1),
  (p, c) => p.poly(c, [[0, -1], [0.6, 0], [0, 1], [-0.6, 0]], 0.1),
  (p, c) => p.form(c, (k) => {
    k.moveTo(0, 0.9);
    k.bezierCurveTo(-1.3, 0, -0.8, -1, 0, -0.4);
    k.bezierCurveTo(0.8, -1, 1.3, 0, 0, 0.9);
  }, 0.1),
  (p, c) => p.form(c, (k) => {
    k.arc(0, 0, 0.85, 0.5, 4.2);
    k.quadraticCurveTo(0.2, 0.1, 0.746, 0.407);
  }, 0.1),
  (p, c) => p.poly(c, [[-0.9, -0.3], [0.7, -0.6], [0.95, 0.1], [-0.5, 0.6]], 0.1),
  (p, c) => p.ball(c, 0, 0, 0.55, 0.55, 0, 0.1),
];

/** A place among the flakes: 0.4 high and wide, its ground at y = 0.17 */
interface Corner {
  pen: Pen;
  own: readonly number[];
  paper: Paper;
  other: Paper;
  theme: Theme;
  heartOf: readonly Cut[];
  person: (index: number, change?: Partial<Wear>) => Wear;
  snips: number;
}
const SMALL = 0.32;
const FLAKE = 0.42;
const heap = ({ pen, own, paper, other, snips }: Corner, x: number, y: number, wide: number) => {
  const count = Math.round(4 + snips * 9);
  for (let i = 0; i < count; i++) {
    const t = (own[i % 8] * 7.3 + i * 0.618) % 1;
    const level = i / count;
    pen.at(x + (t - 0.5) * wide * (1 - level * 0.7), y - level * wide * 0.36, 0.026, (p) => SNIPS[(i * 5 + 1) % SNIPS.length](p, [paper.front, other.front, paper.back][i % 3]), t * 9);
  }
};
const handScissors = (grip: string, turn: number, size = 0.13) => (p: Pen) => p.at(0, 0, size, (q) => q.at(0, -0.66, 1, (r) => drawScissors(r, grip, 0.24)), turn, false, 0.07);

const CORNERS: readonly ((corner: Corner) => void)[] = [
  // Two at one pair of scissors
  (corner) => {
    const { pen, paper, other, theme, person } = corner;
    pen.at(0.105, 0.02, 0.2, (p) => drawWedge(p, theme, paper), 0.5);
    pen.at(-0.02, -0.01, 0.17, (p) => drawScissors(p, other.front, 0.3), 1.35, false, 0.045);
    pen.at(-0.15, 0.17, SMALL * 0.92, (p) => drawPerson(p, person(0), posed({ face: 1, hip: [-0.05, -0.46], neck: [0.02, -0.78], hands: [[0.16, -0.6], [0.2, -0.52]], feet: [[-0.13, 0], [0.09, 0]] }), { mood: 'open' }));
    heap(corner, 0.1, 0.17, 0.16);
  },
  // Sweeping
  (corner) => {
    const { pen, other, person } = corner;
    heap(corner, 0.12, 0.17, 0.2);
    pen.at(-0.07, 0.17, SMALL, (p) => {
      drawPerson(p, person(1), posed({ face: 1, hip: [-0.04, -0.46], neck: [0.05, -0.77], hands: [[0.16, -0.66], [0.26, -0.42]], feet: [[-0.15, 0], [0.08, 0]] }), {
        lap: (q) => {
          q.limb(near(q.look, 32, 0.42), [[0.05, -0.92], [0.42, -0.1]], [0.014, 0.014]);
          q.poly(near(q.look, 45, 0.66), [[0.36, -0.16], [0.46, -0.2], [0.6, 0.0], [0.4, 0.02]]);
          q.line(other.front, 0.03, [0.37, -0.12], [0.48, -0.17]);
        },
      });
    });
  },
  // A small flake as a wheel
  (corner) => {
    const { pen, paper, theme, heartOf, person, own } = corner;
    pen.at(-0.1, 0.17, SMALL, (p) => drawPerson(p, person(2), posed({ face: 1, hip: [-0.03, -0.46], neck: [0.03, -0.77], hands: [[0.24, -0.6], [0.26, -0.48]], feet: [[-0.16, 0], [0.13, 0]] }), { mood: 'laugh' }));
    pen.at(0.08, 0.035, 0.135, (p) => drawFlake(p, theme, heartOf, 0.4, paper), own[3] * TAU);
  },
  // Sits on the grips and thinks
  (corner) => {
    const { pen, other, person } = corner;
    pen.at(-0.02, 0.12, 0.23, (p) => drawScissors(p, other.front, 0.24), -1.5, false, 0.035);
    pen.at(0.1, 0.17, SMALL * 0.95, (p) => drawPerson(p, person(3), posed({ face: -1, hip: [0.02, -0.34], neck: [0.0, -0.66], hands: [[-0.08, -0.6], [-0.12, -0.36]], feet: [[-0.2, 0], [-0.13, 0.01]], legs: [1, 1], arms: [-1, -1] }), { mood: 'calm' }));
  },
  // A cat that has dressed up as a snowdrift
  (corner) => {
    const { pen, paper, other, own } = corner;
    const { look } = pen;
    const fur = distinct(paper.table, [near(look, 28, 0.6), lerpColor(look.ink, look.pale, 0.35), look.ink], 90);
    pen.at(0, 0.14, 0.15, (p) => {
      p.disc(paper.shade, 0, 0.2, 1.3, 0.16);
      p.limb(fur, [[0.8, 0], [1.2, 0.1], [0.9, 0.22], [0.2, 0.2]], [0.16, 0.14, 0.12, 0.1]);
      p.blob(fur, [[-0.9, 0.2], [-0.95, -0.3], [-0.2, -0.75], [0.7, -0.6], [1.0, 0.0], [0.7, 0.24]]);
      for (const x of [0.15, 0.4, 0.65]) p.line(deep(look, fur, 0.35), 0.07, [x, -0.68 + (x - 0.3) ** 2], [x + 0.06, -0.4]);
      p.blob(fur, [[-1.25, -0.5], [-1.22, -1.0], [-0.95, -0.82], [-0.65, -0.82], [-0.42, -1.0], [-0.35, -0.45], [-0.8, -0.08]]);
      const line = distinct(fur, [look.ink, look.pale], 60);
      for (const x of [-1.0, -0.6]) p.arc(line, 0.05, x, -0.52, 0.1, 0.1 * Math.PI, 0.9 * Math.PI);
      p.facet(near(look, 350, 0.55), [-0.87, -0.38], [-0.73, -0.38], [-0.8, -0.3]);
      for (const side of [-1, 1]) p.line(line, 0.03, [-0.8 + side * 0.16, -0.32], [-0.8 + side * 0.55, -0.36]);
      for (let i = 0; i < 7; i++) p.at(-0.7 + i * 0.24, (i < 2 ? -0.98 : -0.72) + Math.abs(i - 3) * 0.05, 0.15, (q) => SNIPS[(i + 1) % SNIPS.length](q, i % 2 ? other.front : paper.front), own[i % 8] * 7);
    });
  },
  // Looks through a hole
  (corner) => {
    const { pen, paper, theme, heartOf, person } = corner;
    pen.at(0, 0.17, SMALL, (p) => {
      drawPerson(p, person(4), posed({ hands: [[-0.24, -0.72], [0.24, -0.72]], feet: [[-0.08, 0], [0.08, 0]] }), { mood: 'laugh' });
      p.at(0, -1.12, 0.42, (q) => drawFlake(q, theme, heartOf, 0.5, paper), 0.2);
      for (const x of [-0.24, 0.24]) p.ball(person(4).skin, x, -0.76, 0.034);
    });
  },
  // The wedge that is taller than its cutter
  (corner) => {
    const { pen, paper, other, theme, person } = corner;
    pen.at(0.09, 0.17, 0.36, (p) => drawWedge(p, theme, paper), -0.04);
    pen.at(-0.09, 0.17, SMALL * 0.9, (p) => drawPerson(p, person(5), posed({ face: 1, hands: [[0.2, -0.72], [0.17, -0.5]], hip: [-0.02, -0.46], neck: [0, -0.78], feet: [[-0.1, 0], [0.08, 0]] }), { held: [handScissors(other.front, 1.1, 0.17), null] }));
    heap(corner, 0.02, 0.17, 0.13);
  },
  // Only scissors
  ({ pen, other, own }) => pen.at(0, 0, 0.2, (p) => drawScissors(p, other.front, 0.32), own[2] * TAU, false, 0.04),
  // A crown and a paper garland
  (corner) => {
    const { pen, paper, other, person } = corner;
    pen.at(0, 0.17, SMALL * 0.95, (p) => {
      const hat = (q: Pen) => q.poly(paper.front, [[-0.85, -0.6], [-1.0, -1.4], [-0.45, -1.0], [0, -1.6], [0.45, -1.0], [1.0, -1.4], [0.85, -0.6]]);
      drawPerson(p, person(6, { child: true }), posed({ hands: [[-0.34, -0.78], [0.34, -0.78]], arms: [-1, 1] }), { mood: 'smile', hat });
      for (let i = 0; i < 7; i++) {
        const x = (i - 3) * 0.13;
        p.at(x, -0.5 - (x * x) * 1.6, 0.075, (q) => {
          q.ball(i % 2 ? other.front : paper.front, 0, -0.62, 0.4, 0.42, 0, 0.12);
          q.poly(i % 2 ? other.front : paper.front, [[0, -0.6], [0.85, 0.7], [-0.85, 0.7]], 0.12);
        });
      }
    });
  },
  // A folded one and what came out of it
  (corner) => {
    const { pen, paper, theme } = corner;
    pen.at(-0.02, 0.17, 0.32, (p) => drawWedge(p, theme, paper), 0.35);
    heap(corner, -0.04, 0.15, 0.22);
  },
];

export const paperSnowflakeCutters: PatternGenerator = {
  name: 'paper-snowflake-cutters',
  displayName: 'Paper Snowflake Cutters',
  description: 'Folded paper becomes snowflakes: foxes, houses, dancers and fir trees hide in six arms, while small people cut, swing on the points and sweep up the snips.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const [places, order, details] = [forkPlaces(rand), forkRand(rand), forkPlaces(rand)];
    const [firstColor, firstTheme, firstCorner, slideX, slideY] = rolls(order, 5);
    const flakeSize = getParam(options, paramDefs, 'flakeSize');
    const cutouts = getParam(options, paramDefs, 'cutouts');
    const snips = getParam(options, paramDefs, 'snips');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), flakeSize * 0.54, 190);

    const table = lerpColor(bg, near(look, 215, night ? 0.24 : 0.8), night ? 0.25 : 0.3);
    const shade = lerpColor(table, ink, night ? 0.5 : 0.2);
    ctx.fillStyle = table;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0075);

    const clear = brights.filter((color) => contrastRatio(color, table) >= 1.7);
    const pool = [...(clear.length > 0 ? clear : [night ? pale : lerpColor(ink, pale, 0.2)]), ...(night ? [lerpColor(pale, table, 0.06)] : contrastRatio(pale, table) > 1.25 ? [pale] : [])];
    const paperAt = (index: number): Paper => {
      const front = pool[wrap(index + Math.floor(firstColor * 11), pool.length)];
      return { front, back: light(look, front, 0.55), table, shade };
    };
    // Flakes stand on a turned lattice, and the helpers in the middle of four of them
    const pitch = 1.04;
    const [cos, sin] = [Math.cos(0.38) * pitch, Math.sin(0.38) * pitch];
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const reach = Math.ceil(Math.hypot(halfX, halfY) / pitch) + 2;
    const seen = (x: number, y: number, room: number) => Math.abs(x) < halfX + room && Math.abs(y) < halfY + room;
    const spotOf = (i: number, j: number): Dot => [(i + slideX - 0.5) * cos - (j + slideY - 0.5) * sin, (i + slideX - 0.5) * sin + (j + slideY - 0.5) * cos];
    const flakes: (() => void)[] = [];
    const helpers: (() => void)[] = [];
    for (let j = -reach; j <= reach; j++) for (let i = -reach; i <= reach; i++) {
      const [x, y] = spotOf(i, j);
      if (!seen(x, y, 1.3)) continue;
      const own = rolls(places(i, j), 12);
      // Neighbours differ
      const serial = pool.length === 2 ? i + j : i + j * 2;
      const [paper, other] = [paperAt(serial), paperAt(serial + 1)];
      const theme = THEMES[wrap(i + j * 4 + Math.floor(firstTheme * 12), THEMES.length)];
      const heartOf = pick(HEARTS, own[1]);
      const person = (index: number, change: Partial<Wear> = {}): Wear => ({ ...wearOf(look, details(i * 16 + index, j), table), ...change });
      const [fx, fy] = [x + (own[2] - 0.5) * 0.06, y + (own[3] - 0.5) * 0.06];
      const turn = (own[4] - 0.5) * 0.6;
      const opening = own[5] < 0.14;
      if (seen(fx, fy, FLAKE * 1.12)) flakes.push(() => pen.at(fx, fy, FLAKE, (p) => (opening ? drawOpening(p, theme, heartOf, cutouts, paper) : drawFlake(p, theme, heartOf, cutouts, paper)), turn));
      if (!opening && own[6] < 0.42 && seen(fx, fy, FLAKE + 0.4)) {
        // Somebody swings on a lower point
        const side = own[7] < 0.5 ? 1 : -1;
        const tip = polar(FLAKE * 0.96, turn - Math.PI / 2 + (side * TAU) / 3, fx, fy);
        helpers.push(() =>
          pen.at(tip[0], tip[1], 1, (p) => {
            const rope = lerpColor(table, night ? pale : ink, 0.7);
            p.line(rope, 0.007, [-0.012, -0.02], [-0.03, 0.27]);
            p.line(rope, 0.007, [0.012, -0.02], [0.035, 0.27]);
            p.stroke(rope, 0.01, (c) => c.ellipse(0, -0.02, 0.028, 0.016, 0, 0, TAU));
            p.box(near(look, 30, 0.5), -0.055, 0.265, 0.11, 0.018, 0.006);
            p.at(0, 0.35, 0.3, (q) => drawPerson(q, person(7), posed({ face: 1, hip: [0, -0.31], neck: [-0.05, -0.62], hands: [[-0.02, -0.72], [0.08, -0.64]], feet: [[0.26, -0.22], [0.28, -0.1]], arms: [1, 1] }), { mood: 'laugh' }), 0, side < 0);
          }, side * (own[8] * 0.5 - 0.1)),
        );
      }
      const [cx, cy] = spotOf(i + 0.5, j + 0.5);
      const corner = CORNERS[wrap(i * 3 + j * 4 + Math.floor(firstCorner * 10), CORNERS.length)];
      if (seen(cx, cy, 0.4)) helpers.push(() => pen.at(cx, cy, 1.15, (p) => corner({ pen: p, own, paper: other, other: paper, theme: THEMES[wrap(i * 5 + j * 7 + 3, THEMES.length)], heartOf, person, snips }), 0, own[9] < 0.5));
      // What fell down
      const drops = details(i, j, 1);
      for (let k = 0; k < 36; k++) {
        const roll = rolls(drops, 6);
        const [a, b] = [roll[0] - 0.5, roll[1] - 0.5];
        if (roll[5] > snips || Math.hypot(a, b) * pitch < FLAKE + 0.05 || Math.hypot(Math.abs(a) - 0.5, Math.abs(b) - 0.5) * pitch < 0.25) continue;
        const [sx, sy] = spotOf(i + a, j + b);
        if (!seen(sx, sy, 0.05)) continue;
        const from = paperAt(serial + k);
        pen.disc(shade, sx + 0.004, sy + 0.007, 0.02);
        pen.at(sx, sy, 0.024 + roll[2] * 0.014, (p) => pick(SNIPS, roll[3])(p, k % 3 ? from.front : from.back), roll[4] * TAU);
      }
    }
    for (const draw of [...flakes, ...helpers]) draw();
    ctx.restore();
  },
};
