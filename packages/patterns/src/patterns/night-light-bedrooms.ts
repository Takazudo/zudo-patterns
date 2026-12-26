import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'roomSize', label: 'Room Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lampGlow', label: 'Lamp Glow (faint to bright)', min: 0.4, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'nightLife', label: 'Night Life (asleep to awake)', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Cloth ─────────

/** Leads from the plane of a cloth to the picture, so that a print bends with the cloth */
type Lay = (s: number, t: number) => Dot;
const PRINTS = 13;

/** Adds a shape to the path. Its edges are bent by the cloth. */
function traceOn(ctx: Ctx, lay: Lay, points: readonly Dot[], steps = 2) {
  points.forEach((from, i) => {
    const to = points[(i + 1) % points.length];
    for (let k = 0; k < steps; k++) {
      const spot = lay(...between(from, to, k / steps));
      if (i + k === 0) ctx.moveTo(...spot);
      else ctx.lineTo(...spot);
    }
  });
  ctx.closePath();
}

/** A printed or woven cloth of `wide` by `long` squares, drawn over a base that is already there */
function drawPrint(pen: Pen, kind: number, colors: readonly string[], lay: Lay, wide: number, long: number) {
  const { ctx } = pen;
  const shapes = (color: string, trace: (add: (...points: Dot[]) => void) => void) => {
    ctx.beginPath();
    trace((...points) => traceOn(ctx, lay, points));
    ctx.fillStyle = color;
    ctx.fill();
  };
  const round = (s: number, t: number, r: number, corners = 8, inner = 1): Dot[] => Array.from({ length: corners }, (_, i) => polar(i % 2 ? r * inner : r, (i / corners) * TAU - Math.PI / 2, s, t));
  const [a, b, c] = [colors[0], colors[1 % colors.length], colors[2 % colors.length]];
  const cells = (use: (i: number, j: number) => void, step = 1) => {
    for (let j = 0; j < long / step; j++) for (let i = 0; i < wide / step; i++) use(i, j);
  };
  if (kind === 0) for (let j = 0; j < long; j++) shapes([a, b, c][j % 3], (add) => add([0, j + 0.12], [wide, j + 0.12], [wide, j + (j % 3 ? 0.42 : 0.68)], [0, j + (j % 3 ? 0.42 : 0.68)]));
  else if (kind === 1) for (let i = 0; i < wide * 2; i++) shapes([a, b][i % 2], (add) => {
    for (let j = 0; j < long; j++) add([i / 2 + 0.06, j], [i / 2 + (i % 2 ? 0.2 : 0.34), j], [i / 2 + (i % 2 ? 0.2 : 0.34), j + 1.02], [i / 2 + 0.06, j + 1.02]);
  });
  else if (kind === 2) shapes(a, (add) => cells((i, j) => (i + j) % 2 && add([i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1])));
  else if (kind === 3) for (const k of [0, 1]) shapes([a, b][k], (add) => cells((i, j) => (i + j) % 2 === k && add(...round(i + 0.5, j + 0.5, k ? 0.2 : 0.32))));
  else if (kind === 4) for (const k of [0, 1]) shapes([a, b][k], (add) => cells((i, j) => {
    const r = k ? 0.24 : 0.5;
    add([i + 0.5, j + 0.5 - r], [i + 0.5 + r, j + 0.5], [i + 0.5, j + 0.5 + r], [i + 0.5 - r, j + 0.5]);
  }));
  else if (kind === 5) for (let j = -1; j < long; j++) shapes([a, b, c][wrap(j, 3)], (add) => {
    for (let i = 0; i < wide; i++) add([i, j + 0.5], [i + 0.5, j], [i + 1, j + 0.5], [i + 1, j + 0.92], [i + 0.5, j + 0.42], [i, j + 0.92]);
  });
  else if (kind === 6) cells((i, j) => {
    const k = (i * 5 + j * 3 + ((i * j) % 4)) % 4;
    if (k < 3) shapes([a, b, c][k], (add) => add([i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]));
    shapes([b, c, a, a][k], (add) => (k % 2 ? add(...round(i + 0.5, j + 0.5, 0.26)) : add([i + 0.2, j + 0.2], [i + 0.8, j + 0.8], [i + 0.2, j + 0.8])));
  });
  else if (kind === 7) for (const [k, r] of [[0, 0.5], [1, 0.3], [2, 0.13]]) shapes([a, b, c][k], (add) => cells((i, j) => {
    const x = i + (j % 2 ? 0.5 : 0);
    add(...Array.from({ length: 7 }, (_, n) => polar(r, (n / 6) * Math.PI, x + 0.5, j + 0.1)));
  }));
  else if (kind === 8) for (const k of [0, 1]) shapes([a, b][k], (add) => cells((i, j) => (i + j) % 2 === k && add([i + 0.08, j + 0.9], [i + 0.5, j + 0.12], [i + 0.92, j + 0.9])));
  else if (kind === 9) for (const k of [0, 1]) shapes([a, b][k], (add) => cells((i, j) => {
    if ((i + j) % 2 !== k) return;
    for (const t of [0.12, 0.42, 0.72]) add(...((k ? [[i + 0.08, j + t], [i + 0.92, j + t], [i + 0.92, j + t + 0.17], [i + 0.08, j + t + 0.17]] : [[i + t, j + 0.08], [i + t + 0.17, j + 0.08], [i + t + 0.17, j + 0.92], [i + t, j + 0.92]]) as Dot[]));
  }));
  else if (kind === 10) for (const k of [0, 1]) shapes([a, b][k], (add) => cells((i, j) => (i + j) % 2 === k && add(...round(i + 0.5, j + 0.5, 0.44, 10, 0.45))));
  else if (kind === 11) for (const side of [-1, 1]) shapes(side < 0 ? a : b, (add) => cells((i, j) => {
    const x = i + 0.5;
    add([x, j + 0.95], [x + side * 0.12, j + 0.5], [x + side * 0.42, j + 0.12], [x + side * 0.4, j + 0.6]);
  }));
  else {
    for (let j = 0; j < long; j++) shapes(withAlpha(a, 0.62), (add) => add([0, j + 0.1], [wide, j + 0.1], [wide, j + 0.56], [0, j + 0.56]));
    for (let i = 0; i < wide; i++) shapes(withAlpha(a, 0.62), (add) => {
      for (let j = 0; j < long; j++) add([i + 0.1, j], [i + 0.56, j], [i + 0.56, j + 1.02], [i + 0.1, j + 1.02]);
    });
    for (let j = 0; j < long; j++) shapes(b, (add) => add([0, j + 0.74], [wide, j + 0.74], [wide, j + 0.84], [0, j + 0.84]));
    for (let i = 0; i < wide; i++) shapes(b, (add) => {
      for (let j = 0; j < long; j++) add([i + 0.74, j], [i + 0.84, j], [i + 0.84, j + 1.02], [i + 0.74, j + 1.02]);
    });
  }
}
/** Three colours for a print that are easy to tell from its base */
function printColors(look: Look, base: string, colors: readonly string[], roll: number): string[] {
  const from = Math.floor(roll * colors.length);
  const turned = [...colors.slice(from), ...colors.slice(0, from)].filter((color) => color !== base);
  const first = distinct(base, [look.pale, ...turned, look.ink], 95);
  const second = distinct(base, [...turned, look.ink, look.pale].filter((color) => color !== first), 70);
  const third = distinct(base, [...turned.slice(1), look.ink, look.pale].filter((color) => color !== first && color !== second), 60);
  return [first, second, third];
}

// ── Children in pyjamas, one unit tall, with a big head ─────────

interface KidPose {
  hip: Dot;
  neck: Dot;
  /** The one on the left first */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** Where elbows and knees are, when they should not be worked out */
  elbows?: readonly [Dot, Dot];
  knees?: readonly [Dot, Dot];
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  face?: number;
  nod?: number;
  mood?: Mood;
  /** The legs lie in front of the body */
  sits?: boolean;
}

function drawKid(pen: Pen, wear: Wear, pose: KidPose, held: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null] = [null, null], lap?: (pen: Pen) => void) {
  const { hip, neck, hands, feet, face = 0, nod = 0, mood = 'smile', sits = false, arms = [1, -1], legs = [1, -1] } = pose;
  const { top, trim, skin } = wear;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  const on = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const lean = Math.atan2(-ux, uy);
  const leg = (i: 0 | 1) => {
    const start = on(1, (i ? 1 : -1) * 0.055);
    const knee = pose.knees?.[i] ?? elbow(start, feet[i], 0.185, 0.185, legs[i]);
    const turn = Math.atan2(feet[i][1] - knee[1], feet[i][0] - knee[0]);
    pen.at(feet[i][0], feet[i][1], 1, (p) => p.limb(skin, [[-0.01, 0], [0.035, 0], [0.05, 0.035]], [0.034, 0.04, 0.026]), turn);
    pen.limb(top, [start, knee, between(knee, feet[i], 0.9)], [0.078, 0.066, 0.056]);
    pen.line(trim, 0.024, polar(0.05, turn + Math.PI / 2, ...between(knee, feet[i], 0.86)), polar(0.05, turn - Math.PI / 2, ...between(knee, feet[i], 0.86)));
  };
  const arm = (i: 0 | 1) => {
    const start = on(0.13, (i ? 1 : -1) * 0.085);
    const joint = pose.elbows?.[i] ?? elbow(start, hands[i], 0.155, 0.15, arms[i]);
    const reach = pose.elbows ? 1 : Math.min(1, 0.305 / Math.max(0.01, Math.hypot(hands[i][0] - start[0], hands[i][1] - start[1])));
    const end = between(start, hands[i], reach);
    pen.limb(top, [start, joint, between(joint, end, 0.78)], [0.054, 0.05, 0.045]);
    const thing = held[i];
    if (thing) pen.at(end[0], end[1], 1, thing);
    pen.ball(skin, end[0], end[1], 0.042);
  };
  const [rear, front] = (face > 0 ? [0, 1] : [1, 0]) as [0 | 1, 0 | 1];
  if (!sits) {
    leg(rear);
    leg(front);
  }
  const body = [on(-0.02, 0), on(0.05, 0.075), on(0.3, 0.115), on(0.75, 0.13), on(1.06, 0.115), on(1.14, 0), on(1.06, -0.115), on(0.75, -0.13), on(0.3, -0.115), on(0.05, -0.075)];
  pen.blob(top, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    if (wear.cloth % 2) for (const t of [0.24, 0.5, 0.76, 1.02]) pen.line(trim, 0.035, on(t, -0.16), on(t, 0.16));
    else for (const [t, s] of [[0.3, -0.06], [0.3, 0.06], [0.56, 0], [0.56, -0.1], [0.56, 0.1], [0.82, -0.06], [0.82, 0.06]]) pen.disc(trim, ...on(t, s), 0.02);
  });
  if (sits) {
    leg(0);
    leg(1);
  }
  pen.limb(skin, [on(0.04, 0), on(-0.12, 0)], [0.036, 0.036], 0);
  lap?.(pen);
  const tilt = lean * 0.7 + nod;
  pen.at(neck[0] + Math.sin(tilt) * 0.165, neck[1] - Math.cos(tilt) * 0.165, 0.152, (head) => drawHead(head, wear, face, false, mood), tilt, false, 0.13);
  arm(rear);
  arm(front);
}

const CROSS: KidPose = { hip: [0, -0.1], neck: [0, -0.42], hands: [[-0.17, -0.17], [0.17, -0.17]], feet: [[0.03, -0.02], [-0.03, -0.02]], knees: [[-0.25, -0.13], [0.25, -0.13]], sits: true };
const UPRIGHT: KidPose = { hip: [0, -0.38], neck: [0, -0.68], hands: [[-0.2, -0.44], [0.2, -0.44]], feet: [[-0.07, -0.04], [0.07, -0.04]] };

// ── Toys, one unit tall, they stand at y = 0 ─────────

type Toy = (pen: Pen, color: string, other: string) => void;

const eyes = (pen: Pen, color: string, x: number, y: number, apart: number, r = 0.03) => {
  const dark = distinct(color, [pen.look.ink, pen.look.pale], 80);
  for (const side of [-1, 1]) pen.disc(dark, x + side * apart, y, r, r * 1.2);
};
const TOYS: Record<string, Toy> = {
  bear: (pen, color, other) => {
    for (const side of [-1, 1]) {
      pen.ball(color, side * 0.17, -0.08, 0.13, 0.1);
      pen.limb(color, [[side * 0.17, -0.42], [side * 0.31, -0.26]], [0.075, 0.07]);
      pen.ball(color, side * 0.2, -0.88, 0.1);
    }
    pen.ball(color, 0, -0.3, 0.24, 0.27);
    pen.disc(light(pen.look, color, 0.4), 0, -0.27, 0.14, 0.17);
    pen.ball(color, 0, -0.7, 0.27, 0.24);
    pen.disc(light(pen.look, color, 0.5), 0, -0.62, 0.12, 0.09);
    eyes(pen, color, 0, -0.74, 0.1);
    pen.disc(deep(pen.look, color, 0.75), 0, -0.65, 0.04, 0.03);
    pen.facet(other, [0, -0.47], [-0.14, -0.54], [-0.14, -0.4]);
    pen.facet(other, [0, -0.47], [0.14, -0.54], [0.14, -0.4]);
  },
  rabbit: (pen, color, other) => {
    for (const side of [-1, 1]) {
      pen.blob(color, [[side * 0.04, -0.76], [side * 0.03, -1.0], [side * 0.14, -1.22], [side * 0.22, -1.0], [side * 0.16, -0.76]]);
      pen.ball(color, side * 0.12, -0.06, 0.13, 0.07);
      pen.limb(color, [[side * 0.13, -0.38], [side * 0.24, -0.22]], [0.055, 0.055]);
    }
    pen.poly(other, [[-0.1, -0.5], [0.1, -0.5], [0.22, -0.1], [-0.22, -0.1]]);
    pen.ball(color, 0, -0.65, 0.21, 0.19);
    eyes(pen, color, 0, -0.67, 0.09, 0.026);
    pen.disc(near(pen.look, 5, 0.5), 0, -0.59, 0.03, 0.022);
  },
  robot: (pen, color, other) => {
    const metal = distinct(color, [light(pen.look, color, 0.5), pen.look.pale], 50);
    for (const side of [-1, 1]) {
      pen.box(metal, side * 0.12 - 0.05, -0.16, 0.1, 0.14);
      pen.box(color, side * 0.13 - 0.08, -0.06, 0.16, 0.06, 0.02);
      pen.line(deep(pen.look, metal, 0.4), 0.05, [side * 0.2, -0.42], [side * 0.34, -0.36], [side * 0.34, -0.22]);
      pen.ball(other, side * 0.34, -0.2, 0.05);
    }
    pen.box(color, -0.22, -0.5, 0.44, 0.36, 0.05);
    pen.box(metal, -0.13, -0.42, 0.26, 0.16, 0.03);
    for (const [k, x] of [-0.07, 0, 0.07].entries()) pen.disc(k === 1 ? other : deep(pen.look, color, 0.4), x, -0.34, 0.025);
    pen.line(deep(pen.look, metal, 0.4), 0.03, [0, -0.84], [0, -0.98]);
    pen.ball(other, 0, -1.0, 0.05);
    pen.box(color, -0.19, -0.86, 0.38, 0.32, 0.07);
    pen.box(metal, -0.14, -0.79, 0.28, 0.14, 0.05);
    eyes(pen, metal, 0, -0.72, 0.07, 0.03);
  },
  giraffe: (pen, color, other) => {
    for (const x of [-0.24, -0.13, 0.03, 0.13]) pen.limb(color, [[x, -0.3], [x, -0.04]], [0.05, 0.045]);
    pen.blob(color, [[-0.32, -0.34], [-0.2, -0.46], [0.06, -0.48], [0.14, -1.0], [0.26, -1.02], [0.24, -0.5], [0.2, -0.28], [-0.2, -0.24]]);
    for (const [x, y] of [[-0.16, -0.36], [0.0, -0.34], [0.12, -0.42], [0.15, -0.6], [0.19, -0.76], [0.18, -0.9]]) pen.disc(other, x, y, 0.04, 0.034);
    pen.blob(color, [[0.12, -1.12], [0.24, -1.16], [0.44, -1.04], [0.44, -0.95], [0.26, -0.96], [0.12, -1.0]]);
    for (const x of [0.16, 0.24]) pen.line(deep(pen.look, color, 0.5), 0.03, [x, -1.13], [x - 0.01, -1.24]);
    eyes(pen, color, 0.27, -1.07, 0, 0.026);
  },
  duck: (pen, color, other) => {
    pen.blob(color, [[-0.42, -0.36], [-0.2, -0.3], [0.04, -0.4], [0.06, -0.62], [0.24, -0.74], [0.4, -0.6], [0.36, -0.42], [0.36, -0.14], [0.16, 0], [-0.2, 0], [-0.38, -0.14]]);
    pen.blob(light(pen.look, color, 0.35), [[-0.24, -0.22], [0.02, -0.26], [0.14, -0.16], [-0.04, -0.07]], 0.02);
    pen.poly(other, [[0.36, -0.62], [0.58, -0.55], [0.36, -0.49]]);
    eyes(pen, color, 0.26, -0.61, 0, 0.032);
  },
  dino: (pen, color, other) => {
    for (const [x, y] of [[-0.4, -0.22], [-0.24, -0.44], [-0.09, -0.62], [-0.04, -0.82]]) pen.poly(other, [[x - 0.07, y + 0.07], [x - 0.09, y - 0.1], [x + 0.08, y - 0.02]]);
    pen.blob(color, [[-0.68, -0.04], [-0.44, -0.16], [-0.2, -0.4], [-0.04, -0.7], [0.02, -0.92], [0.24, -0.98], [0.44, -0.84], [0.42, -0.72], [0.2, -0.68], [0.18, -0.5], [0.22, -0.24], [0.2, 0], [0.04, 0], [0, -0.1], [-0.12, 0], [-0.24, 0], [-0.26, -0.06], [-0.46, -0.02]]);
    pen.limb(color, [[0.12, -0.46], [0.26, -0.42], [0.3, -0.48]], [0.035, 0.03, 0.024]);
    eyes(pen, color, 0.17, -0.86, 0, 0.034);
  },
  clown: (pen, color, other) => {
    const [cloth, face] = [distinct(color, [other, pen.look.pale], 60), pen.look.skins[1]];
    for (const side of [-1, 1]) {
      pen.limb(cloth, [[side * 0.06, -0.26], [side * 0.11, -0.05]], [0.06, 0.05]);
      pen.limb(color, [[side * 0.1, -0.5], [side * 0.27, -0.36]], [0.05, 0.04]);
      pen.ball(face, side * 0.28, -0.35, 0.035);
    }
    pen.poly(color, [[-0.1, -0.54], [0.1, -0.54], [0.17, -0.22], [-0.17, -0.22]]);
    pen.ball(face, 0, -0.67, 0.14);
    for (const side of [-1, 1]) pen.ball(cloth, side * 0.15, -0.68, 0.07);
    pen.poly(color, [[-0.13, -0.76], [0.13, -0.76], [0.03, -1.06]]);
    pen.ball(cloth, 0.03, -1.06, 0.045);
    eyes(pen, face, 0, -0.68, 0.05, 0.02);
  },
};

// ── Lamps: they stand at y = 0 and are about one unit tall ─────────

type Lamp = (pen: Pen, shine: (hue: number, level?: number) => string, glow: string) => void;

const LAMPS: Record<string, Lamp> = {
  moon: (pen, shine, glow) => {
    const { look } = pen;
    pen.box(deep(look, near(look, 28, 0.45), 0.1), -0.2, -0.1, 0.4, 0.1, 0.04);
    pen.form(glow, (c) => {
      c.arc(0, -0.56, 0.46, -1.0, Math.PI * 1.02);
      c.quadraticCurveTo(-0.24, -0.26, 0.06, -0.36);
      c.quadraticCurveTo(0.42, -0.52, 0.25, -0.95);
      c.closePath();
    });
    const fur = shine(5, 0.95);
    pen.blob(fur, [[-0.32, -0.38], [-0.28, -0.6], [-0.1, -0.64], [0.06, -0.5], [0.06, -0.34], [-0.12, -0.28]]);
    pen.ball(fur, -0.24, -0.72, 0.13, 0.12);
    for (const [x, turn] of [[-0.2, 0.2], [-0.12, 0.5]]) pen.ball(fur, x + 0.02, -0.92, 0.045, 0.14, turn);
    pen.disc(look.ink, -0.29, -0.73, 0.024);
    pen.ball(fur, 0.08, -0.42, 0.05);
  },
  mushroom: (pen, shine, glow) => {
    pen.blob(lerpColor(glow, pen.look.pale, 0.4), [[-0.14, 0], [-0.1, -0.3], [-0.13, -0.56], [0.13, -0.56], [0.1, -0.3], [0.15, 0]]);
    pen.form(shine(8, 0.62), (c) => {
      c.moveTo(-0.5, -0.5);
      c.bezierCurveTo(-0.46, -1.16, 0.46, -1.16, 0.5, -0.5);
      c.quadraticCurveTo(0, -0.38, -0.5, -0.5);
    });
    for (const [x, y, r] of [[-0.26, -0.68, 0.07], [0.02, -0.84, 0.09], [0.28, -0.64, 0.075], [0.03, -0.58, 0.05]]) pen.disc(glow, x, y, r, r * 0.85);
  },
  whale: (pen, shine, glow) => {
    const body = shine(205, 0.72);
    for (const [a, h] of [[-0.5, 0.2], [0, 0.3], [0.5, 0.2]]) {
      pen.curve(glow, 0.045, [[-0.14, -0.56], [-0.14 + a * 0.24, -0.7 - h * 0.4], [-0.14 + a * 0.56, -0.66 - h * 0.6]]);
      pen.disc(glow, -0.14 + a * 0.68, -0.58 - h * 0.6, 0.045);
    }
    pen.blob(body, [[-0.54, -0.24], [-0.4, -0.48], [-0.1, -0.56], [0.2, -0.42], [0.42, -0.36], [0.5, -0.56], [0.66, -0.68], [0.68, -0.44], [0.6, -0.22], [0.36, -0.02], [-0.14, 0], [-0.46, -0.06]]);
    pen.blob(glow, [[-0.52, -0.18], [-0.2, -0.17], [0.16, -0.14], [0.3, -0.05], [-0.14, -0.025], [-0.44, -0.07]], 0);
    pen.disc(pen.look.ink, -0.32, -0.29, 0.035);
  },
  fish: (pen, shine, glow) => {
    pen.box(shine(200, 0.36), -0.3, -0.08, 0.6, 0.08, 0.03);
    pen.box(glow, -0.27, -0.72, 0.54, 0.64, 0.05);
    for (const [x, y] of [[-0.1, -0.56], [0.12, -0.4], [-0.08, -0.23]]) fishShape(pen, shine(200, 0.4), x, y, 0.24);
    pen.box(shine(200, 0.36), -0.3, -0.78, 0.6, 0.08, 0.03);
    pen.arc(shine(200, 0.36), 0.03, 0, -0.78, 0.16, Math.PI, TAU);
  },
  star: (pen, shine, glow) => {
    pen.poly(glow, Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.25 : 0.5, (i / 10) * TAU - Math.PI / 2, 0, -0.45)));
    for (const side of [-1, 1]) {
      pen.arc(pen.look.ink, 0.035, side * 0.11, -0.46, 0.05, 0.1 * Math.PI, 0.9 * Math.PI);
      pen.disc(shine(8, 0.7), side * 0.18, -0.36, 0.045, 0.03);
    }
    pen.arc(pen.look.ink, 0.035, 0, -0.4, 0.06, 0.15 * Math.PI, 0.85 * Math.PI);
  },
  house: (pen, shine, glow) => {
    pen.box(shine(30, 0.6), -0.34, -0.56, 0.68, 0.56, 0.02);
    pen.poly(shine(8, 0.5), [[-0.44, -0.54], [0, -0.96], [0.44, -0.54]]);
    pen.box(shine(8, 0.4), 0.18, -0.96, 0.1, 0.22);
    for (const [x, y] of [[-0.24, -0.46], [0.08, -0.46], [0.08, -0.2]]) pen.box(glow, x, y, 0.16, 0.16, 0.02);
    pen.box(glow, -0.24, -0.22, 0.16, 0.22, [0.08, 0.08, 0, 0]);
    pen.disc(glow, 0, -0.68, 0.08);
  },
  owl: (pen, shine, glow) => {
    const { look } = pen;
    const [body, wing] = [shine(275, 0.55), shine(275, 0.38)];
    for (const side of [-1, 1]) pen.poly(body, [[side * 0.12, -0.84], [side * 0.32, -1.0], [side * 0.34, -0.7]]);
    pen.blob(body, [[0, -0.92], [0.32, -0.8], [0.37, -0.4], [0.24, -0.05], [0, 0], [-0.24, -0.05], [-0.37, -0.4], [-0.32, -0.8]]);
    pen.blob(glow, [[0, -0.48], [0.18, -0.4], [0.18, -0.16], [0, -0.06], [-0.18, -0.16], [-0.18, -0.4]], 0);
    for (const side of [-1, 1]) {
      pen.blob(wing, [[side * 0.3, -0.56], [side * 0.42, -0.34], [side * 0.28, -0.1], [side * 0.22, -0.34]]);
      pen.ball(glow, side * 0.14, -0.67, 0.13);
      pen.disc(look.ink, side * 0.12, -0.67, 0.055);
    }
    pen.poly(shine(38, 0.5), [[-0.05, -0.6], [0.05, -0.6], [0, -0.48]], 0.02);
  },
  cloud: (pen, _shine, glow) => {
    const puffs = (more: number) => (c: Ctx) => {
      for (const [x, y, r] of [[-0.32, -0.62, 0.2], [-0.06, -0.78, 0.26], [0.24, -0.68, 0.22], [0.42, -0.56, 0.14], [0.04, -0.56, 0.24]]) {
        c.moveTo(x + r + more, y);
        c.arc(x, y, r + more, 0, TAU);
      }
    };
    pen.form(deep(pen.look, glow, 0.6), puffs(0.03), 0);
    pen.form(glow, puffs(0), 0);
    for (const [x, y] of [[-0.3, -0.22], [-0.06, -0.12], [0.18, -0.24], [0.38, -0.16]]) {
      pen.line(deep(pen.look, glow, 0.3), 0.014, [x, y - 0.14], [x, -0.5]);
      pen.blob(glow, [[x, y - 0.13], [x + 0.055, y], [x, y + 0.05], [x - 0.055, y]], 0.02);
    }
  },
  tortoise: (pen, shine, glow) => {
    const skin = shine(130, 0.5);
    pen.blob(skin, [[0.36, -0.2], [0.44, -0.46], [0.62, -0.52], [0.72, -0.38], [0.6, -0.26], [0.48, -0.08]]);
    for (const x of [-0.32, 0.26]) pen.box(skin, x - 0.08, -0.16, 0.16, 0.16, 0.05);
    pen.form(shine(35, 0.6), (c) => {
      c.moveTo(-0.5, -0.12);
      c.bezierCurveTo(-0.46, -0.8, 0.42, -0.8, 0.46, -0.12);
      c.closePath();
    });
    for (const [x, y, r] of [[-0.02, -0.4, 0.13], [-0.28, -0.26, 0.09], [0.24, -0.26, 0.09]]) pen.poly(glow, Array.from({ length: 6 }, (_, i) => polar(r, (i / 6) * TAU, x, y)), 0.02);
    pen.disc(pen.look.ink, 0.6, -0.41, 0.03);
  },
  duck: (pen, shine, glow) => TOYS.duck(pen, glow, shine(25, 0.6)),
};

function fishShape(pen: Pen, color: string, x: number, y: number, size: number, turn = 0, mirror = false) {
  pen.at(x, y, size, (p) => {
    p.form(color, (c) => {
      c.moveTo(0.5, 0);
      c.quadraticCurveTo(0.14, -0.4, -0.24, -0.06);
      c.lineTo(-0.5, -0.24);
      c.lineTo(-0.42, 0);
      c.lineTo(-0.5, 0.24);
      c.lineTo(-0.24, 0.06);
      c.quadraticCurveTo(0.14, 0.4, 0.5, 0);
    }, 0);
  }, turn, mirror);
}

// ── Rooms: one unit high, the wall meets the floor at y = FLOOR ─────────

const FLOOR = 0.82;

interface Room {
  pen: Pen;
  look: Look;
  wide: number;
  /** Two children and a grown-up */
  people: readonly Wear[];
  /** Strong colours that are easy to see in this room */
  colors: readonly string[];
  wall: string;
  /** The light and the colours that it shines through */
  glow: string;
  shine: (hue: number, level?: number) => string;
  print: number;
  /** For shadows on the wall */
  shade: string;
}
interface Scene {
  lamp: Dot;
  /** How far the lamp shines */
  reach?: number;
  /** Behind the light */
  back?: () => void;
  /** Large and soft, on the wall */
  shadow?: () => void;
  front: () => void;
  window?: number;
}

const lampAt = ({ pen, shine, glow }: Room, kind: string, x: number, y: number, size: number, mirror = false) => pen.at(x, y, size, (p) => LAMPS[kind](p, shine, glow), 0, mirror, 0.05);
const toyAt = ({ pen, colors }: Room, kind: string, x: number, y: number, size: number, k: number, turn = 0, mirror = false) => pen.at(x, y, size, (p) => TOYS[kind](p, colors[wrap(k, colors.length)], colors[wrap(k + 1, colors.length)]), turn, mirror, 0.05);
const kidAt = ({ pen, people }: Room, who: number, x: number, y: number, size: number, pose: KidPose, mirror = false, held?: Parameters<typeof drawKid>[3], lap?: (pen: Pen) => void, turn = 0) => pen.at(x, y, size, (p) => drawKid(p, people[who], pose, held, lap), turn, mirror, 0.03);

/** A blanket from x0 to x1, `heights` from the shoulders to the feet */
function cover({ pen, look, print }: Room, color: string, printed: readonly string[], x0: number, x1: number, heights: readonly number[], hang: number) {
  const last = heights.length - 1;
  const topAt = (t: number) => {
    const at = Math.max(0, Math.min(last - 0.001, t * last));
    const i = Math.floor(at);
    const s = at - i;
    return -mix(heights[i], heights[i + 1], s * s * (3 - 2 * s));
  };
  const trace = (c: Ctx) => {
    c.moveTo(x0, hang);
    for (let i = 0; i <= 14; i++) c.lineTo(mix(x0, x1, i / 14), topAt(i / 14));
    for (let i = 0; i < 6; i++) c.quadraticCurveTo(mix(x1, x0, (i + 0.5) / 6), hang + 0.03, mix(x1, x0, (i + 1) / 6), hang);
    c.closePath();
  };
  pen.form(color, trace, 0.014);
  pen.clip(trace, () => {
    const [wide, long] = [Math.max(3, Math.round((x1 - x0) / 0.085)), 4];
    drawPrint(pen, print, printed, (s, t) => [mix(x0, x1, s / wide), mix(topAt(Math.max(0, Math.min(1, s / wide))), hang + 0.02, t / long)], wide, long);
    pen.flat(distinct(color, [look.pale, printed[1]], 70), x0 - 0.02, -0.5, 0.055, 1);
  });
}
/** A bed from the side: its head on the left, `y` is the floor. Draws what lies in it before the blanket. */
function bedAt(room: Room, x: number, y: number, long: number, k: number, lies: ((pen: Pen) => void) | null, over?: (pen: Pen) => void, heights: readonly number[] = [0.09, 0.13, 0.1, 0.12, 0.06], mirror = false) {
  const { look, colors, wall } = room;
  const wood = distinct(wall, [near(look, 28, 0.5), look.pale], 60);
  const color = distinct(wall, [colors[wrap(k, colors.length)], look.pale], 60);
  room.pen.at(x, y, 1, (pen) => {
    pen.box(wood, -0.045, -0.46, 0.06, 0.46, [0.03, 0.03, 0, 0]);
    pen.box(wood, long - 0.015, -0.36, 0.06, 0.36, [0.03, 0.03, 0, 0]);
    pen.box(light(look, wall, 0.75), 0.01, -0.27, long - 0.02, 0.08, 0.02);
    pen.blob(look.pale, [[0.02, -0.32], [0.12, -0.35], [0.25, -0.33], [0.25, -0.26], [0.12, -0.25], [0.02, -0.26]]);
    pen.at(0, -0.26, 1, (p) => {
      lies?.(p);
      cover({ ...room, pen: p }, color, printColors(look, color, colors, (k % 7) / 7), 0.25, long + 0.005, heights, 0.09);
    });
    pen.box(deep(look, wood, 0.15), 0, -0.2, long, 0.055, 0.01);
    over?.(pen);
  }, 0, mirror);
}
const asleep = ({ people }: Room, who: number, mood: Mood = 'closed') => (pen: Pen) => pen.at(0.145, -0.105, 0.088, (head) => drawHead(head, people[who], 0, false, mood), -1.2, false, 0.13);

function rug({ pen, look, colors, wall }: Room, x: number, y: number, rx: number, k: number) {
  const base = distinct(wall, [colors[wrap(k, colors.length)], look.pale], 50);
  pen.ball(base, x, y, rx, 0.055, 0, 0.012);
  pen.stroke(distinct(base, [look.pale, colors[wrap(k + 1, colors.length)]], 60), 0.012, (c) => c.ellipse(x, y, rx * 0.8, 0.036, 0, 0, TAU));
}
function stool({ pen, look, wall }: Room, x: number, y: number, wide: number, high: number) {
  const wood = distinct(wall, [near(look, 28, 0.42), light(look, wall, 0.5)], 45);
  for (const side of [-1, 1]) pen.box(wood, x + side * wide * 0.36 - 0.015, y - high, 0.03, high);
  pen.box(wood, x - wide / 2, y - high - 0.02, wide, 0.04, 0.012);
}
function chest({ pen, look, colors, wall }: Room, x: number, y: number, wide: number, high: number, k: number) {
  const paint = distinct(wall, [colors[wrap(k, colors.length)], look.pale], 60);
  pen.box(paint, x - wide / 2, y - high, wide, high, 0.015);
  for (let i = 0; i < 2; i++) {
    pen.box(light(look, paint, 0.2), x - wide * 0.4, y - high + 0.03 + (i * (high - 0.03)) / 2, wide * 0.8, (high - 0.07) / 2, 0.01, 0.009);
    pen.disc(look.pale, x, y - high + 0.03 + ((i + 0.5) * (high - 0.04)) / 2, 0.014);
  }
}

/** Everybody sleeps, only the lamp does not */
function quiet(room: Room, [kind, toy]: readonly [string, string], k: number): Scene {
  const { wide } = room;
  const left = k % 2 > 0;
  const x = left ? 0.28 : wide - 0.28;
  const start = left ? wide - 0.08 : 0.08;
  return {
    lamp: [x, 0.52],
    front: () => {
      bedAt(room, start, 0.93, wide - 0.62, k, (pen) => {
        asleep(room, 0)(pen);
        pen.at(0.3, -0.1, 0.2, (p) => TOYS[toy](p, room.colors[wrap(k + 2, room.colors.length)], room.colors[wrap(k + 3, room.colors.length)]), -0.3, false, 0.06);
      }, undefined, undefined, left);
      chest(room, x, 0.92, 0.3, 0.28, k + 1);
      lampAt(room, kind, x, 0.64, 0.27, left);
    },
    window: left ? wide * 0.62 : wide * 0.36,
  };
}

type Story = (room: Room, k: number) => Scene;
const STORIES: readonly Story[] = [
  // A mushroom big enough to read under
  (room, k) => {
    const { pen, wide, look, shade } = room;
    const x = wide * 0.5;
    return {
      lamp: [x + 0.12, 0.52],
      reach: 1.1,
      shadow: () => pen.blob(shade, [[x - 0.52, FLOOR], [x - 0.6, 0.5], [x - 0.5, 0.2], [x - 0.32, 0.12], [x - 0.16, 0.22], [x - 0.14, 0.5], [x - 0.1, FLOOR]], 0),
      front: () => {
        rug(room, x, 0.93, 0.5, k + 2);
        lampAt(room, 'mushroom', x + 0.14, 0.9, 0.62);
        kidAt(room, 0, x - 0.24, 0.96, 0.62, { ...CROSS, hands: [[-0.15, -0.2], [0.15, -0.2]], face: 0.35, nod: 0.12, mood: 'open' }, false, undefined, (p) => {
          p.poly(look.pale, [[-0.2, -0.24], [0, -0.17], [0.2, -0.24], [0.22, -0.06], [0, 0.0], [-0.22, -0.06]]);
          p.line(deep(look, look.pale, 0.4), 0.014, [0, -0.17], [0, 0]);
        });
        toyAt(room, 'rabbit', x + 0.36, 0.97, 0.26, k, 0.08);
        toyAt(room, 'bear', x + 0.52, 0.94, 0.24, k + 2, -0.05);
      },
      window: 0.22,
    };
  },
  // The bed is a boat, the lamp a whale
  (room, k) => {
    const { pen, wide, look, colors, wall, shade } = room;
    const x = wide * 0.4;
    const hull = distinct(wall, [near(look, 20, 0.5), colors[0]], 60);
    return {
      lamp: [wide - 0.3, 0.72],
      reach: 1.1,
      shadow: () => pen.facet(shade, [x - 0.02, 0.1], [x - 0.02, 0.66], [x - 0.5, 0.6]),
      front: () => {
        for (const [y, dx] of [[0.86, 0], [0.93, 0.08]]) for (let i = 0; i < 9; i++) pen.arc(near(look, 205, 0.55), 0.014, dx + i * 0.19, y, 0.08, 0.12 * Math.PI, 0.88 * Math.PI);
        pen.line(deep(look, hull, 0.3), 0.03, [x + 0.05, 0.12], [x + 0.05, 0.72]);
        const sail: readonly Dot[] = [[x + 0.02, 0.14], [x + 0.02, 0.58], [x - 0.34, 0.54]];
        pen.poly(look.pale, sail);
        pen.clip((c) => { for (const point of sail) c.lineTo(...point); c.closePath(); }, () => { for (const y of [0.28, 0.4, 0.52]) pen.line(near(look, 8, 0.5), 0.035, [x - 0.5, y], [x + 0.1, y]); });
        kidAt(room, 0, x + 0.2, 0.86, 0.62, { ...UPRIGHT, hands: [[0.2, -0.86], [0.3, -0.84]], arms: [-1, -1], face: 0.7, mood: 'open' }, false, [null, (p) => {
          p.at(0, 0, 1, (tube) => {
            tube.box(near(look, 45, 0.7), -0.16, -0.045, 0.2, 0.08, 0.02);
            tube.box(near(look, 45, 0.6), 0.04, -0.06, 0.18, 0.11, 0.02);
          }, -0.12);
        }]);
        pen.form(hull, (c) => {
          c.moveTo(x - 0.4, 0.62);
          c.quadraticCurveTo(x, 0.72, x + 0.46, 0.6);
          c.quadraticCurveTo(x + 0.4, 0.9, x + 0.24, 0.92);
          c.lineTo(x - 0.24, 0.92);
          c.quadraticCurveTo(x - 0.38, 0.86, x - 0.4, 0.62);
        });
        for (const y of [0.74, 0.82]) pen.curve(deep(look, hull, 0.3), 0.012, [[x - 0.38, y - 0.02], [x, y + 0.04], [x + 0.42, y - 0.02]]);
        pen.poly(colors[wrap(k, colors.length)], [[x - 0.16, 0.66], [x + 0.04, 0.68], [x + 0.06, 0.84], [x - 0.04, 0.8], [x - 0.14, 0.86]]);
        toyAt(room, 'bear', x - 0.27, 0.72, 0.22, k + 1);
        lampAt(room, 'whale', wide - 0.27, 0.94, 0.42);
      },
      window: wide - 0.34,
    };
  },
  // A lamp that paints fish on the ceiling
  (room, k) => {
    const { pen, wide, glow, wall, look, shine } = room;
    return {
      lamp: [wide * 0.56, 0.62],
      reach: 1.25,
      shadow: () => {
        for (const [x, y, s, turn] of [[0.14, 0.4, 0.2, -0.9], [0.24, 0.14, 0.24, -0.5], [0.5, 0.09, 0.18, 0.1], [0.44, 0.29, 0.2, -0.3], [0.72, 0.2, 0.26, 0.2], [0.93, 0.1, 0.2, 0.5], [0.98, 0.33, 0.24, 0.8]] as const) {
          fishShape(pen, lerpColor(glow, look.pale, 0.2), x * wide, y, s, turn);
          pen.disc(deep(look, wall, 0.2), x * wide + Math.cos(turn) * s * 0.26, y + Math.sin(turn) * s * 0.26, 0.009);
        }
      },
      front: () => {
        bedAt(room, 0.07, 0.94, 0.66, k, (p) => {
          p.at(0.13, -0.12, 0.088, (head) => drawHead(head, room.people[0], 0.5, false, 'open'), -0.95, false, 0.13);
          p.limb(room.people[0].top, [[0.25, -0.1], [0.34, -0.24], [0.32, -0.3]], [0.03, 0.028, 0.026]);
          p.limb(room.people[0].skin, [[0.318, -0.32], [0.33, -0.36], [0.35, -0.41]], [0.02, 0.018, 0.009], 0.012);
        });
        stool(room, wide * 0.56 + 0.14, 0.92, 0.24, 0.16);
        lampAt(room, 'fish', wide * 0.56 + 0.14, 0.74, 0.26);
        catAt(pen, distinct(wall, [shine(25, 0.55), look.pale], 60), wide - 0.2, 0.95, 0.5);
      },
    };
  },
  // The monster under the bed needs the light more
  (room, k) => {
    const { pen, wide, colors, wall, look } = room;
    const x = wide * 0.5;
    const fur = distinct(wall, [near(look, 280, 0.5), near(look, 150, 0.5), look.pale], 60);
    return {
      lamp: [x + 0.12, 0.78],
      reach: 0.95,
      front: () => {
        pen.flat(withAlpha(look.ink, 0.35), x - 0.42, 0.62, 0.9, 0.3);
        const points = Array.from({ length: 26 }, (_, i) => polar(i % 2 ? 0.92 : 1.06, (i / 26) * TAU)).map(([px, py]): Dot => [x + 0.02 + px * 0.23, 0.82 + py * 0.135]);
        pen.poly(fur, points);
        for (const side of [-1, 1]) {
          pen.poly(look.pale, [[x + 0.02 + side * 0.06, 0.71], [x + 0.02 + side * 0.12, 0.64], [x + 0.02 + side * 0.13, 0.73]]);
          pen.ball(look.pale, x + 0.0 + side * 0.055, 0.775, 0.036, 0.04, 0, 0.012);
          pen.disc(look.ink, x + 0.01 + side * 0.055, 0.772, 0.017, 0.02);
        }
        pen.arc(look.ink, 0.012, x, 0.87, 0.03, 1.2 * Math.PI, 1.8 * Math.PI);
        lampAt(room, 'star', x + 0.17, 0.965, 0.2);
        for (const [ax, bx] of [[x - 0.12, x + 0.08], [x + 0.24, x + 0.245]]) pen.limb(fur, [[ax, 0.86], [(ax + bx) / 2, 0.93], [bx, 0.9]], [0.035, 0.032, 0.03]);
        const color = distinct(wall, [colors[wrap(k, colors.length)], look.pale], 60);
        const wood = distinct(wall, [near(look, 28, 0.5), look.pale], 60);
        for (const px of [x - 0.5, x + 0.44]) pen.box(wood, px, 0.36, 0.06, 0.58, [0.03, 0.03, 0, 0]);
        pen.box(light(look, wall, 0.75), x - 0.44, 0.55, 0.88, 0.09, 0.02);
        pen.at(x - 0.44, 0.56, 1, (p) => cover({ ...room, pen: p }, color, printColors(look, color, colors, (k % 5) / 5), 0.42, 0.89, [0.08, 0.13, 0.08, 0.1, 0.05], 0.05));
        // The child looks down over the edge and brings a teddy
        const wear = room.people[0];
        pen.limb(wear.top, [[x - 0.02, 0.5], [x - 0.12, 0.47], [x - 0.24, 0.53]], [0.06, 0.062, 0.05]);
        pen.at(x - 0.25, 0.66, 0.092, (head) => drawHead(head, wear, 0.5, false, 'smile'), 2.55, false, 0.13);
        pen.limb(wear.top, [[x - 0.2, 0.53], [x - 0.12, 0.64], [x - 0.13, 0.72]], [0.034, 0.03, 0.026]);
        toyAt(room, 'bear', x - 0.12, 0.93, 0.2, k + 2, -0.2);
        pen.ball(wear.skin, x - 0.13, 0.735, 0.024, 0.024, 0, 0.012);
        pen.box(deep(look, wood, 0.15), x - 0.02, 0.62, 0.48, 0.05, 0.01);
      },
      window: wide * 0.74,
    };
  },
  // Father has read himself to sleep
  (room, k) => {
    const { pen, wide, people, look, colors, wall } = room;
    const x = wide * 0.5;
    const man: Wear = { ...people[2], cut: 'trousers', style: people[2].style % 2 ? 7 : 0, beard: people[2].beard || 1, wide: 1.25 };
    return {
      lamp: [wide - 0.22, 0.6],
      reach: 1.1,
      front: () => {
        rug(room, x - 0.05, 0.93, wide * 0.42, k + 1);
        chest(room, wide - 0.2, 0.88, 0.26, 0.2, k);
        lampAt(room, 'house', wide - 0.2, 0.68, 0.28);
        kidAt(room, 0, x + 0.02, 0.92, 0.6, { ...UPRIGHT, hip: [0, -0.32], neck: [-0.08, -0.6], hands: [[-0.26, -0.36], [0.02, -0.26]], feet: [[0.02, -0.04], [0.16, -0.04]], legs: [-1, -1], face: -0.5, nod: -0.16, mood: 'smile' });
        pen.at(x - 0.42, 0.9, 0.98, (p) => drawPerson(p, man, { hip: [0.02, -0.42], neck: [0, -0.76], hands: [[0.12, -0.5], [0.1, -0.6]], feet: [[0.02, 0.06], [0.05, 0.04]], face: 0.2, arms: [-1, -1], legs: [0, 0], nod: 0.1 }, {
          mood: 'talk',
          lap: (q) => q.at(0.1, -0.6, 1, (b) => b.poly(look.pale, [[0.0, -0.14], [0.05, 0], [0.0, 0.14], [-0.035, 0.13], [0.0, 0], [-0.035, -0.13]], 0.014)),
        }), -Math.PI / 2 + Math.PI, true, 0.02);
        const color = distinct(wall, [colors[wrap(k + 3, colors.length)], look.pale], 60);
        pen.at(x - 0.1, 0.94, 1, (p) => cover({ ...room, pen: p }, color, printColors(look, color, colors, 0.4), 0, 0.34, [0.13, 0.15, 0.13, 0.12], 0.02));
        toyAt(room, 'duck', 0.16, 0.985, 0.17, k + 2);
      },
      window: wide * 0.3,
    };
  },
  // The toys hold a meeting
  (room, k) => {
    const { pen, wide, look, colors, shade } = room;
    const x = wide * 0.5;
    return {
      lamp: [x + 0.02, 0.76],
      reach: 1.05,
      shadow: () => {
        for (const [dx, h, r] of [[-0.44, 0.5, 0.13], [0.42, 0.56, 0.11]]) {
          pen.ball(shade, x + dx, FLOOR - h, r, r * 0.95, 0, 0);
          pen.blob(shade, [[x + dx - r * 0.8, FLOOR], [x + dx - r * 0.5, FLOOR - h], [x + dx + r * 0.5, FLOOR - h], [x + dx + r * 0.8, FLOOR]], 0);
        }
      },
      front: () => {
        bedAt(room, 0.09, FLOOR + 0.02, wide - 0.2, k, asleep(room, 0));
        lampAt(room, 'moon', x + 0.02, 0.93, 0.2);
        pen.box(look.pale, x + 0.22, 0.6, 0.2, 0.16, 0.01, 0.01);
        pen.line(near(look, 8, 0.5), 0.012, [x + 0.25, 0.72], [x + 0.3, 0.66], [x + 0.34, 0.69], [x + 0.39, 0.63]);
        toyAt(room, 'giraffe', x - 0.42, 0.93, 0.32, k);
        toyAt(room, 'bear', x + 0.52, 0.95, 0.34, k + 1);
        pen.line(deep(look, look.pale, 0.3), 0.012, [x + 0.42, 0.86], [x + 0.36, 0.71]);
        toyAt(room, 'robot', x - 0.24, 0.96, 0.26, k + 3);
        toyAt(room, 'rabbit', x + 0.24, 0.975, 0.22, k + 4);
        toyAt(room, 'duck', x - 0.08, 0.99, 0.15, k + 2);
        for (const [dx, c] of [[-0.6, 1], [0.0, 3]]) pen.box(colors[wrap(k + c, colors.length)], x + dx, 0.94, 0.07, 0.055, 0.01, 0.01);
      },
      window: wide * 0.72,
    };
  },
  // Two hands and a lamp make a bird
  (room, k) => {
    const { pen, wide, shade } = room;
    return {
      lamp: [wide - 0.24, 0.68],
      reach: 1.3,
      shadow: () => pen.form(shade, (c) => {
        // Wide wings, a small head that looks to the left
        const [x, y] = [wide * 0.4, 0.3];
        const right = [[0.06, -0.06], [0.16, -0.2], [0.32, -0.24], [0.5, -0.16], [0.44, -0.13], [0.46, -0.05], [0.37, -0.04], [0.36, 0.05], [0.27, 0.03], [0.22, 0.11], [0.12, 0.1], [0.07, 0.17]] as const;
        const left = [[-0.08, 0.14], [-0.16, 0.08], [-0.25, 0.12], [-0.29, 0.03], [-0.38, 0.03], [-0.39, -0.06], [-0.48, -0.07], [-0.46, -0.13], [-0.54, -0.18], [-0.36, -0.25], [-0.18, -0.2], [-0.07, -0.05]] as const;
        for (const [px, py] of [[-0.05, -0.12], [-0.16, -0.12], [-0.06, -0.17], [-0.03, -0.22], [0.03, -0.23], [0.07, -0.18], ...right, [0.12, 0.3], [0, 0.27], [-0.12, 0.3], ...left]) c.lineTo(x + px, y + py);
        c.closePath();
      }, 0),
      front: () => {
        stool(room, wide - 0.2, 0.92, 0.24, 0.14);
        lampAt(room, 'owl', wide - 0.2, 0.76, 0.28);
        kidAt(room, 0, wide * 0.56, 0.95, 0.62, { ...CROSS, hands: [[-0.06, -0.62], [0.1, -0.62]], neck: [0.02, -0.4], elbows: [[-0.2, -0.42], [0.22, -0.42]], face: -0.6, mood: 'laugh', nod: -0.1 }, false, [(p) => {
          for (const a of [-0.9, -0.4, 0.05]) p.limb(room.people[0].skin, [[0, 0], polar(0.1, a - Math.PI / 2)], [0.024, 0.016], 0.014);
        }, (p) => {
          for (const a of [0.9, 0.4, -0.05]) p.limb(room.people[0].skin, [[0, 0], polar(0.1, a - Math.PI / 2)], [0.024, 0.016], 0.014);
        }]);
        kidAt(room, 1, wide * 0.2, 0.95, 0.56, { ...CROSS, hands: [[-0.1, -0.5], [0.14, -0.5]], elbows: [[-0.2, -0.28], [0.22, -0.28]], face: 0.3, nod: -0.16, mood: 'open' });
        toyAt(room, 'dino', wide * 0.38, 0.98, 0.17, k + 1);
      },
    };
  },
  // A cloud rains light over the one who does not want to sleep
  (room, k) => {
    const { pen, wide, people, look, wall, glow } = room;
    const x = wide * 0.36;
    const wood = distinct(wall, [near(look, 30, 0.62), look.pale], 60);
    const mother: Wear = { ...people[2], beard: 0, cut: 'coat', style: people[2].style === 6 ? 2 : people[2].style };
    return {
      lamp: [wide * 0.6, 0.3],
      reach: 1.25,
      back: () => pen.line(deep(look, glow, 0.5), 0.01, [wide * 0.6, 0], [wide * 0.6, 0.12]),
      front: () => {
        lampAt(room, 'cloud', wide * 0.6, 0.46, 0.4);
        rug(room, x, 0.94, 0.3, k);
        pen.at(x, 0.95, 0.72, (p) => drawPerson(p, mother, { ...STAND, hands: [[0.1, -0.68], [0.12, -0.52]], feet: [[-0.07, 0], [0.09, 0]], legs: [1, -1], arms: [-1, -1], face: 0.4, nod: 0.12 }, {
          mood: 'closed',
          lap: (q) => {
            q.blob(look.pale, [[0.02, -0.72], [0.16, -0.76], [0.2, -0.6], [0.14, -0.44], [0.02, -0.46]], 0.018);
            q.at(0.15, -0.8, 0.075, (head) => drawHead(head, { ...people[0], style: 0, beard: 0, specs: false }, 0.7, false, 'open'), 0.2, false, 0.16);
          },
        }), 0, false, 0.024);
        // The cot
        const [a, b] = [wide - 0.5, wide - 0.1];
        pen.box(light(look, wall, 0.6), a, 0.74, b - a, 0.09, 0.01);
        toyAt(room, 'rabbit', a + 0.26, 0.76, 0.2, k + 2, 0.2);
        for (let i = 0; i <= 5; i++) pen.box(wood, a + (i * (b - a)) / 5 - 0.01, 0.58, 0.02, 0.27, 0, 0.01);
        pen.box(wood, a - 0.02, 0.56, b - a + 0.04, 0.035, 0.015, 0.012);
        pen.box(wood, a - 0.02, 0.84, b - a + 0.04, 0.04, 0.015, 0.012);
        for (const px of [a, b]) pen.box(wood, px - 0.018, 0.54, 0.036, 0.41, 0.01, 0.012);
      },
      window: wide * 0.16,
    };
  },
  // A telephone from two tins and a string
  (room, k) => {
    const { pen, wide, look } = room;
    const tin = near(look, 210, 0.7);
    const cup = (p: Pen) => p.box(tin, -0.02, -0.05, 0.13, 0.12, 0.02);
    const listens: KidPose = { ...CROSS, hands: [[0.1, -0.14], [0.17, -0.54]], elbows: [[-0.14, -0.22], [0.25, -0.34]], face: 0.4 };
    return {
      lamp: [wide * 0.5, 0.6],
      reach: 1.15,
      front: () => {
        chest(room, wide * 0.5, 0.88, 0.3, 0.22, k);
        lampAt(room, 'tortoise', wide * 0.49, 0.66, 0.27);
        kidAt(room, 0, 0.24, 0.96, 0.62, { ...listens, mood: 'talk' }, false, [null, cup]);
        kidAt(room, 1, wide - 0.24, 0.96, 0.62, { ...listens, mood: 'laugh' }, true, [null, cup]);
        pen.curve(look.pale, 0.01, [[0.24 + 0.17, 0.62], [wide * 0.5, 0.7], [wide - 0.24 - 0.17, 0.62]]);
        toyAt(room, 'clown', wide * 0.5 - 0.06, 0.99, 0.22, k + 1, -0.1);
      },
      window: wide * 0.5,
    };
  },
  // Grandmother knits until morning
  (room, k) => {
    const { pen, wide, people, look, colors, wall, print } = room;
    const x = wide - 0.32;
    const chair = distinct(wall, [colors[wrap(k, colors.length)], look.pale], 60);
    const wool = distinct(chair, [colors[wrap(k + 2, colors.length)], colors[wrap(k + 1, colors.length)], look.pale], 90);
    const granny: Wear = { ...people[2], beard: 0, cut: 'dress', style: 1, specs: true, hair: distinct(people[2].skin, [look.hairs[5], look.pale], 40) };
    return {
      lamp: [0.2, 0.62],
      reach: 1.25,
      front: () => {
        chest(room, 0.18, 0.88, 0.24, 0.2, k + 1);
        lampAt(room, 'mushroom', 0.18, 0.68, 0.28);
        pen.box(chair, x - 0.17, 0.34, 0.4, 0.52, [0.12, 0.12, 0.03, 0.03]);
        pen.at(x + 0.02, 0.92, 0.72, (p) => drawPerson(p, granny, { hip: [0.02, -0.32], neck: [0, -0.64], hands: [[-0.17, -0.42], [-0.03, -0.41]], feet: [[-0.16, 0], [-0.04, 0]], face: -0.4, nod: -0.1, arms: [1, -1], legs: [0, 0] }, {
          mood: 'smile',
          held: [(q) => q.line(look.pale, 0.014, [-0.05, 0.05], [0.1, -0.12]), (q) => q.line(look.pale, 0.014, [0.05, 0.05], [-0.1, -0.12])],
        }), 0, false, 0.024);
        for (const dx of [-0.2, 0.2]) pen.box(chair, x + 0.03 + dx - 0.05, 0.62, 0.1, 0.27, 0.05);
        // The scarf has become a blanket
        const scarf = [[x - 0.1, 0.63], [x - 0.08, 0.72], [x - 0.12, 0.88], [x - 0.3, 0.95], [0.5, 0.98], [0.44, 0.92], [0.46, 0.82], [0.56, 0.76], [x - 0.3, 0.74], [x - 0.2, 0.72]] as const;
        pen.blob(look.pale, [[0.3, 0.86], [0.44, 0.84], [0.54, 0.88], [0.52, 0.97], [0.4, 0.99], [0.29, 0.96]]);
        pen.at(0.42, 0.86, 0.092, (head) => drawHead(head, people[0], 0, false, 'closed'), -1.2, false, 0.13);
        pen.blob(wool, scarf);
        pen.clip((c) => traceSmooth(c, scarf), () => drawPrint(pen, [0, 5, 0][print % 3], [look.pale, colors[wrap(k + 3, colors.length)], look.pale], (u, v) => [mix(0.4, x, u / 7), mix(0.6, 1.0, v / 5)], 7, 5));
        pen.ball(wool, x - 0.02, 0.96, 0.05, 0.05, 0, 0.012);
        catAt(pen, distinct(wall, [near(look, 30, 0.55), look.pale], 60), 0.26, 0.985, 0.32);
      },
      window: wide * 0.4,
    };
  },
  // Somebody has to go to the bathroom, and nobody goes alone
  (room, k) => {
    const { pen, wide, look, wall, colors, shade, glow } = room;
    const door = distinct(wall, [colors[wrap(k + 3, colors.length)], look.pale], 50);
    return {
      lamp: [wide - 0.36, 0.62],
      reach: 1.15,
      back: () => {
        pen.box(light(look, wall, 0.3), wide - 0.32, 0.2, 0.27, FLOOR - 0.2, 0.01);
        pen.flat(look.ink, wide - 0.29, 0.23, 0.21, FLOOR - 0.23);
        pen.poly(door, [[wide - 0.08, 0.23], [wide - 0.02, 0.16], [wide - 0.02, 0.92], [wide - 0.08, FLOOR]]);
      },
      shadow: () => {
        for (const [x, h, r] of [[wide - 0.86, 0.5, 0.12], [wide - 1.12, 0.36, 0.1]]) {
          pen.disc(shade, x, FLOOR - h, r);
          for (const side of [-1, 1]) pen.disc(shade, x + side * r * 0.7, FLOOR - h - r * 0.8, r * 0.4);
          pen.facet(shade, [x - r * 0.9, FLOOR], [x - r * 0.6, FLOOR - h], [x + r * 0.6, FLOOR - h], [x + r * 0.9, FLOOR]);
        }
      },
      front: () => {
        kidAt(room, 0, wide - 0.58, 0.95, 0.66, { ...UPRIGHT, hands: [[-0.2, -0.36], [0.27, -0.58]], feet: [[-0.13, -0.05], [0.13, -0.04]], face: 0.6, mood: 'open' }, false, [null, (p) => {
          for (const [r, a] of [[0.34, 0.2], [0.24, 0.3]]) p.disc(withAlpha(glow, a), 0.1, 0.0, r);
          p.at(0.06, 0.03, 0.28, (q) => LAMPS.duck(q, room.shine, glow), 0, false, 0.06);
        }]);
        toyAt(room, 'bear', wide - 0.86, 0.95, 0.31, k);
        toyAt(room, 'robot', wide - 1.06, 0.955, 0.27, k + 2);
        toyAt(room, 'dino', wide - 1.28, 0.96, 0.25, k + 1);
      },
      window: wide * 0.34,
    };
  },
  // A tent that glows from inside
  (room, k) => {
    const { pen, wide, look, colors, glow, wall, people } = room;
    const x = wide * 0.5;
    const cloth = distinct(wall, [colors[wrap(k, colors.length)], look.pale], 60);
    const tent = (c: Ctx) => {
      c.moveTo(x - 0.54, 0.93);
      c.quadraticCurveTo(x - 0.3, 0.7, x - 0.25, 0.3);
      c.quadraticCurveTo(x, 0.38, x + 0.25, 0.3);
      c.quadraticCurveTo(x + 0.3, 0.7, x + 0.54, 0.93);
      c.closePath();
    };
    return {
      lamp: [x, 0.7],
      reach: 1.05,
      front: () => {
        for (const side of [-1, 1]) {
          const wood = distinct(wall, [near(look, 28, 0.45), light(look, wall, 0.5)], 45);
          pen.box(wood, x + side * 0.27 - 0.02, 0.22, 0.04, 0.7, 0.01);
          pen.ball(wood, x + side * 0.27, 0.21, 0.032);
        }
        pen.form(cloth, tent);
        pen.clip(tent, () => {
          for (const dx of [-0.42, -0.14, 0.14, 0.42]) pen.facet(light(look, cloth, 0.4), [x + dx * 0.6 - 0.03, 0.2], [x + dx * 0.6 + 0.03, 0.2], [x + dx * 1.2 + 0.05, 1], [x + dx * 1.2 - 0.05, 1]);
          for (const [r, a] of [[0.46, 0.4], [0.34, 0.45], [0.22, 0.6]]) pen.disc(withAlpha(glow, a), x, 0.7, r);
        });
        pen.form(glow, (c) => {
          c.moveTo(x - 0.26, 0.94);
          c.quadraticCurveTo(x - 0.1, 0.7, x, 0.42);
          c.quadraticCurveTo(x + 0.1, 0.7, x + 0.26, 0.94);
          c.closePath();
        });
        pen.at(x - 0.08, 0.95, 0.5, (p) => drawKid(p, people[0], { ...CROSS, face: 0.3, mood: 'laugh' }), 0, false, 0.03);
        lampAt(room, 'star', x + 0.12, 0.95, 0.17);
        for (const side of [-1, 1]) pen.blob(light(look, cloth, 0.2), [[x + side * 0.0, 0.42], [x + side * 0.16, 0.66], [x + side * 0.28, 0.94], [x + side * 0.36, 0.94], [x + side * 0.24, 0.6], [x + side * 0.05, 0.4]]);
        // Little brother has only his feet inside
        for (const [dx, dy] of [[0.36, 0], [0.42, 0.012]]) pen.at(x + dx, 0.95 + dy, 1, (p) => p.limb(people[1].skin, [[0, 0], [0.07, -0.005], [0.09, -0.035]], [0.022, 0.022, 0.016], 0.012));
        toyAt(room, 'robot', x - 0.47, 0.98, 0.27, k + 1);
        toyAt(room, 'rabbit', x - 0.34, 0.985, 0.2, k + 2);
      },
      window: 0.18,
    };
  },
];
const QUIET: readonly (readonly [string, string])[] = [['moon', 'bear'], ['whale', 'rabbit'], ['mushroom', 'dino'], ['star', 'bear'], ['cloud', 'giraffe'], ['house', 'rabbit'], ['owl', 'robot'], ['duck', 'bear'], ['tortoise', 'clown'], ['fish', 'duck'], ['moon', 'rabbit'], ['owl', 'dino']];

/** Reaches up for the fish on the wall, or sits and listens */
function catAt(pen: Pen, color: string, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    const { look } = p;
    p.limb(color, [[0.12, -0.06], [0.3, -0.05], [0.34, -0.24]], [0.04, 0.04, 0.026]);
    p.blob(color, [[-0.04, -0.42], [0.1, -0.36], [0.18, -0.1], [0.12, 0], [-0.12, 0], [-0.15, -0.16], [-0.12, -0.36]]);
    p.limb(color, [[-0.09, -0.34], [-0.2, -0.46], [-0.24, -0.6]], [0.045, 0.04, 0.036]);
    p.limb(color, [[-0.07, -0.16], [-0.1, -0.02]], [0.045, 0.042]);
    for (const side of [-1, 1]) p.poly(color, [[-0.02 + side * 0.03, -0.6], [-0.02 + side * 0.12, -0.7], [-0.02 + side * 0.13, -0.52]]);
    p.ball(color, -0.02, -0.5, 0.14, 0.12);
    const dark = distinct(color, [look.ink, look.pale], 90);
    for (const side of [-1, 1]) p.disc(dark, -0.05 + side * 0.05, -0.52, 0.018, 0.024);
    p.disc(near(look, 5, 0.5), -0.05, -0.48, 0.02, 0.014);
  }, 0, false, 0.036);
}

// scheme-mode: semantic
export const nightLightBedrooms: PatternGenerator = {
  name: 'night-light-bedrooms',
  displayName: 'Night Light Bedrooms',
  description:
    'Bedrooms at night, each with one small lamp: a moon rabbit, a whale, a mushroom to read under and a lamp that paints fish on the ceiling, while toys hold a meeting, father sleeps on the carpet and a monster under the bed borrows the light.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const lampGlow = getParam(options, paramDefs, 'lampGlow');
    const nightLife = getParam(options, paramDefs, 'nightLife');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.395 * getParam(options, paramDefs, 'roomSize'), 88);
    const setup = forkRand(rand);
    const [slideX, slideY, firstHue] = rolls(setup, 3);
    const order = rolls(setup, STORIES.length).map((roll, i) => [roll, i]).sort((a, b) => a[0] - b[0]).map(([, i]) => i);
    const pairAt = forkPlaces(rand);
    const roomAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down, gap] = [1.36, 1.075, 0.075];
    const [offX, offY] = [(slideX - 0.5) * across * 4, (slideY - 0.5) * down];

    // The house between the rooms
    const frame = single ? (night ? lerpColor(bg, pale, 0.2) : bg) : night ? lerpColor(bg, near(look, 30, 0.6), 0.3) : bg;
    pen.flat(frame, -halfX, -halfY, halfX * 2, halfY * 2);

    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down); row++) {
      const top = offY + row * down;
      const shift = offX + row * across * 0.55;
      for (let i = Math.floor((-halfX - shift) / across) - 1; i <= Math.ceil((halfX - shift) / across); i++) {
        const [give] = rolls(pairAt(row, Math.floor(i / 2)), 1);
        const more = (give - 0.5) * 0.24;
        const x = shift + i * across + (wrap(i, 2) ? more : 0);
        const wide = across - gap + (wrap(i, 2) ? -more : more);
        const own = roomAt(row, i);
        const wallHue = near(look, 225, 0.5);
        const hues = single ? [ink] : look.brights;
        const tint = hues[wrap(i * 2 + row * 3 + Math.floor(firstHue * 5), hues.length)];
        const wall = single ? lerpColor(ink, pale, 0.16 + 0.05 * wrap(i + row, 3)) : toned(look, lerpColor(tint, wallHue, 0.16), 0.19);
        const people = [0, 1, 2].map(() => wearOf(look, own, wall));
        const [awake, print, paper, top2, sky, star, light1] = rolls(own, 7);
        if (x > halfX + 0.05 || x + wide < -halfX - 0.05) continue;
        const colors = [...(single ? [0.4, 0.62, 0.8].map((t) => lerpColor(ink, pale, t)) : look.brights.map((color) => toned(look, color, Math.max(0.4, Math.min(0.72, Math.log(lightness(color)) / Math.log(21)))))), pale];
        const glow = single ? pale : lerpColor(near(look, pick([44, 38, 48, 33], light1), 0.84), pale, 0.12);
        const shine = (hue: number, level = 0.6) => (single ? lerpColor(ink, pale, 0.35 + level * 0.5) : lerpColor(near(look, hue, level), glow, hue > 90 && hue < 300 ? 0.08 : 0.2));
        const deck = order[wrap(i + row * 4, order.length)];
        const k = i * 3 + row * 5 + 60;
        pen.at(x, top, 1, (p) => {
          const room: Room = { pen: p, look, wide, people: people.map((wear, n) => (n > 1 ? { ...wear, child: false } : { ...wear, child: true, beard: 0, specs: wear.specs, style: wear.style === 6 ? 4 : wear.style, hair: wear.hair === look.hairs[5] ? look.hairs[0] : wear.hair })), colors, wall, glow, shine, print: Math.floor(print * PRINTS), shade: withAlpha(ink, 0.34) };
          const scene = awake < nightLife ? STORIES[deck](room, k) : quiet(room, QUIET[deck], k);
          const shape = (c: Ctx) => {
            // A flat, a round and a pointed ceiling
            if (top2 < 0.4) c.roundRect(0, 0, wide, 1, [0.09, 0.09, 0.03, 0.03]);
            else {
              c.moveTo(0, 0.97);
              c.lineTo(0, 0.24);
              if (top2 < 0.75) c.bezierCurveTo(0, -0.08, wide, -0.08, wide, 0.24);
              else {
                c.lineTo(wide * 0.5 - 0.06, 0.02);
                c.quadraticCurveTo(wide * 0.5, 0, wide * 0.5 + 0.06, 0.02);
                c.lineTo(wide, 0.24);
              }
              c.lineTo(wide, 0.97);
              c.quadraticCurveTo(wide, 1, wide - 0.03, 1);
              c.lineTo(0.03, 1);
              c.quadraticCurveTo(0, 1, 0, 0.97);
            }
          };
          p.form(wall, shape, 0.03, lerpColor(ink, wall, 0.15));
          p.clip(shape, () => {
            const faint = withAlpha(pale, 0.07);
            if (paper < 0.35) for (let n = 0; n < wide / 0.12; n++) p.flat(faint, n * 0.12, 0, 0.055, FLOOR);
            else if (paper < 0.75) for (let n = 0; n < 60; n++) p.disc(faint, (n % 10) * 0.16 + (Math.floor(n / 10) % 2) * 0.08, 0.06 + Math.floor(n / 10) * 0.14, 0.022);
            const boards = single ? lerpColor(ink, pale, 0.34) : toned(look, near(look, 28, 0.4), 0.3);
            p.flat(boards, 0, FLOOR, wide, 0.2);
            for (let n = 0; n < 9; n++) p.line(deep(look, boards, 0.3), 0.008, [n * 0.19 + 0.03, FLOOR], [n * 0.21 - 0.04, 1]);
            p.flat(lerpColor(wall, pale, 0.25), 0, FLOOR - 0.035, wide, 0.035);
            if (scene.window !== undefined) windowAt(p, look, wall, Math.max(0.2, Math.min(wide - 0.2, scene.window)), 0.3, sky, star);
            scene.back?.();
            // Clear steps of light
            const reach = (scene.reach ?? 1) * (0.55 + 0.45 * lampGlow);
            const strong = Math.min(1.35, 0.5 + 0.5 * lampGlow);
            for (const [r, a] of [[0.78, 0.1], [0.6, 0.14], [0.42, 0.22], [0.26, 0.32]]) p.disc(withAlpha(glow, a * strong), scene.lamp[0], scene.lamp[1], r * reach);
            scene.shadow?.();
            scene.front();
            p.form(withAlpha(ink, 0.24), (c) => {
              c.rect(-0.1, -0.1, wide + 0.2, 1.2);
              c.arc(scene.lamp[0], scene.lamp[1], 0.82 * reach, TAU, 0, true);
            }, 0);
          });
        });
      }
    }
    ctx.restore();
  },
};

/** A small window with the night in it */
function windowAt(pen: Pen, look: Look, wall: string, x: number, y: number, sky: number, star: number) {
  const { ink, pale, single } = look;
  const night = single ? lerpColor(ink, pale, 0.06) : toned(look, near(look, 225, 0.3), 0.1);
  const frame = lerpColor(wall, pale, 0.4);
  const [w, h] = [0.15, 0.17];
  pen.box(frame, x - w - 0.02, y - h - 0.02, w * 2 + 0.04, h * 2 + 0.04, [0.06, 0.06, 0.01, 0.01]);
  const pane = (c: Ctx) => c.roundRect(x - w, y - h, w * 2, h * 2, [0.045, 0.045, 0, 0]);
  pen.form(night, pane, 0.008);
  pen.clip(pane, () => {
    for (let i = 0; i < 6; i++) pen.disc(pale, x - w + ((i * 0.37 + star) % 1) * w * 2, y - h + ((i * 0.61 + sky) % 1) * h * 1.3, 0.007);
    if (sky < 0.5) {
      pen.disc(pale, x + 0.05, y - 0.06, 0.055);
      pen.disc(night, x + 0.078, y - 0.075, 0.048);
    }
    const roof = lerpColor(night, pale, 0.18);
    if (star < 0.5) pen.facet(roof, [x - w, y + h], [x - w, y + 0.08], [x - 0.06, y + 0.02], [x + 0.03, y + 0.1], [x + 0.03, y + h]);
    else for (const [dx, r] of [[-0.1, 0.09], [0.02, 0.075], [0.12, 0.1]]) pen.disc(roof, x + dx, y + h, r);
  });
  pen.line(frame, 0.016, [x, y - h], [x, y + h]);
  pen.line(frame, 0.016, [x - w, y], [x + w, y]);
}
