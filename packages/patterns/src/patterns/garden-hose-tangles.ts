import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hoseWidth', label: 'Hose Width', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tangle', label: 'Tangle', min: 0.1, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'garden', label: 'Garden (lawn to jungle)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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

// ── Hoses ─────────

interface Style {
  color: string;
  stripe: string;
  width: number;
}
interface Hose extends Style {
  /** Points at equal distances of `STEP` */
  points: Dot[];
  /** Two random numbers of its own */
  luck: readonly number[];
}
const STEP = 0.028;

/** A smooth line through the points, cut into equal steps */
function evenly(points: readonly Dot[], step: number): Dot[] {
  const fine = sampleLimb(points, [0], 9);
  const result: Dot[] = [[fine[0][0], fine[0][1]]];
  let left = step;
  for (let i = 1; i < fine.length; i++) {
    let [x0, y0] = fine[i - 1];
    const [x1, y1] = fine[i];
    let long = Math.hypot(x1 - x0, y1 - y0);
    while (long >= left) {
      [x0, y0] = between([x0, y0], [x1, y1], left / long);
      result.push([x0, y0]);
      long -= left;
      left = step;
    }
    left -= long;
  }
  return result;
}

/** A stretch of hose with a dark edge, ribs, a coloured stripe and a line of light */
function drawTube(pen: Pen, points: readonly Dot[], { color, stripe, width }: Style, from = 0, to = points.length - 1, cap: CanvasLineCap = 'butt') {
  const { ctx, look, pixel } = pen;
  const run = (tone: string, wide: number, dx = 0, dy = 0) => {
    ctx.strokeStyle = tone;
    ctx.lineWidth = wide;
    ctx.beginPath();
    for (let i = from; i <= to; i++) ctx.lineTo(points[i][0] + dx, points[i][1] + dy);
    ctx.stroke();
  };
  ctx.save();
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  run(deep(look, color, 0.74), width + Math.max(0.02, 2.2 / pixel));
  run(deep(look, color, 0.24), width);
  run(color, width * 0.74, -width * 0.09, -width * 0.09);
  ctx.lineCap = 'butt';
  if (width * pixel > 7) {
    ctx.setLineDash([width * 0.1, width * 0.32]);
    ctx.lineDashOffset = from * STEP;
    run(withAlpha(look.ink, 0.26), width * 0.98);
    ctx.setLineDash([]);
  }
  run(stripe, width * 0.16, width * 0.14, width * 0.14);
  run(light(look, color, 0.5), width * 0.12, -width * 0.22, -width * 0.22);
  ctx.restore();
}

interface Meeting {
  /** Hose and point of the two strands */
  strands: readonly [readonly [number, number], readonly [number, number]];
  /** Sine of the angle between them */
  steep: number;
  /** Which of the two lies on top */
  over?: 0 | 1;
}

/** Finds every crossing, and lets each hose go over and under in turn. */
function weave(hoses: readonly Hose[]): { meetings: Meeting[]; along: number[][] } {
  const CELL = 0.16;
  const buckets = new Map<string, [number, number][]>();
  const meetings: Meeting[] = [];
  const events: [number, number][][] = hoses.map(() => []);
  for (const [h, { points }] of hoses.entries()) for (let i = 0; i < points.length - 1; i++) {
    const [a, b] = [points[i], points[i + 1]];
    const [x0, x1] = [Math.floor(Math.min(a[0], b[0]) / CELL), Math.floor(Math.max(a[0], b[0]) / CELL)];
    const [y0, y1] = [Math.floor(Math.min(a[1], b[1]) / CELL), Math.floor(Math.max(a[1], b[1]) / CELL)];
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const key = `${x},${y}`;
      const list = buckets.get(key) ?? [];
      buckets.set(key, list);
      for (const [g, j] of list) {
        if (g === h && i - j < 4) continue;
        const [c, d] = [hoses[g].points[j], hoses[g].points[j + 1]];
        const [rx, ry, sx, sy] = [b[0] - a[0], b[1] - a[1], d[0] - c[0], d[1] - c[1]];
        const cross = rx * sy - ry * sx;
        if (Math.abs(cross) < 1e-9) continue;
        const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / cross;
        const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / cross;
        if (t < 0 || t >= 1 || u < 0 || u >= 1) continue;
        // Counted only in the bucket that holds the crossing itself
        if (Math.floor((a[0] + rx * t) / CELL) !== x || Math.floor((a[1] + ry * t) / CELL) !== y) continue;
        events[h].push([i, meetings.length]);
        events[g].push([j, meetings.length]);
        meetings.push({ strands: [[h, i], [g, j]], steep: Math.abs(cross) / (Math.hypot(rx, ry) * Math.hypot(sx, sy)) });
      }
      list.push([h, i]);
    }
  }
  // A hose alternates along its own knots, and two hoses alternate where they meet.
  // So a crossing never depends on which other hoses are in the picture.
  for (const [h, list] of events.entries()) {
    list.sort((p, q) => p[0] - q[0]);
    const turns = new Map<number, boolean>();
    for (const [i, id] of list) {
      const meeting = meetings[id];
      const [[a, at], [b]] = meeting.strands;
      const top = !(turns.get(a === h ? b : a) ?? hoses[h].luck[0] < 0.5);
      turns.set(a === h ? b : a, top);
      const side = a === h && at === i ? 0 : 1;
      if (meeting.over === undefined && (a === b || h === Math.max(a, b))) meeting.over = top ? side : side ? 0 : 1;
      else if (a === b) turns.set(h, meeting.over === side);
    }
  }
  return { meetings, along: events.map((list) => list.map(([i]) => i)) };
}

function drawHoses(pen: Pen, hoses: readonly Hose[], shows: (x: number, y: number) => boolean, shade: string) {
  const { ctx, look } = pen;
  const { meetings, along } = weave(hoses);
  // Shadows on the lawn first, all of them together
  for (const { points, width } of hoses) pen.stroke(shade, width * 1.06, (c) => {
    for (const [x, y] of points) c.lineTo(x + width * 0.34, y + width * 0.5);
  });
  for (const hose of hoses) drawTube(pen, hose.points, hose, 0, hose.points.length - 1, 'round');
  for (const { strands, steep, over } of meetings) {
    const [h, i] = strands[over ?? 0];
    const [g, j] = strands[over ? 0 : 1];
    const [top, below] = [hoses[h], hoses[g]];
    if (!shows(...top.points[i])) continue;
    /** Half of the stretch that lies on top, never up to the next crossing */
    const half = (hose: Hose, index: number, list: readonly number[]) => {
      const need = (hose.width * 1.25) / Math.max(0.32, steep) / STEP;
      const [prev, next] = [Math.max(-1e9, ...list.filter((k) => k < index)), Math.min(1e9, ...list.filter((k) => k > index))];
      const limit = (gap: number) => Math.round(Math.max((hose.width * 0.62) / STEP, Math.min(need, gap * 0.5)));
      return [Math.max(0, index - limit(index - prev)), Math.min(hose.points.length - 1, index + 1 + limit(next - index))] as const;
    };
    const [from, to] = half(top, i, along[h]);
    // A shadow that falls only on the hose below
    const [start, end] = half(below, j, along[g]);
    ctx.save();
    ctx.beginPath();
    const edge = (k: number, side: number) => {
      const [a, b] = [below.points[Math.max(0, k - 1)], below.points[Math.min(below.points.length - 1, k + 1)]];
      const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      ctx.lineTo(below.points[k][0] - ((b[1] - a[1]) / long) * side, below.points[k][1] + ((b[0] - a[0]) / long) * side);
    };
    for (let k = start; k <= end; k++) edge(k, below.width / 2);
    for (let k = end; k >= start; k--) edge(k, -below.width / 2);
    ctx.clip();
    ctx.lineCap = 'butt';
    ctx.strokeStyle = withAlpha(look.ink, 0.38);
    ctx.lineWidth = top.width * 1.3;
    ctx.beginPath();
    for (let k = from; k <= to; k++) ctx.lineTo(top.points[k][0] + top.width * 0.2, top.points[k][1] + top.width * 0.3);
    ctx.stroke();
    ctx.restore();
    drawTube(pen, top.points, top, from, to);
  }
}

// ── Knots: lines around their own middle, about one unit wide ─────────

const curveOf = (count: number, from: number, to: number, at: (angle: number) => Dot): Dot[] => Array.from({ length: count + 1 }, (_, i) => at(mix(from, to, i / count) * TAU));
const KNOTS: readonly Dot[][] = [
  // Trefoil
  curveOf(22, -0.44, 0.44, (a) => [(Math.sin(a) + 2 * Math.sin(2 * a)) * 0.165, (Math.cos(a) - 2 * Math.cos(2 * a)) * -0.16]),
  // Bow
  curveOf(18, -0.46, 0.6, (a) => [Math.sin(a) * 0.5 + a * 0.012, Math.sin(2 * a) * 0.27]),
  // Pretzel
  curveOf(26, -0.27, 0.77, (a) => [Math.sin(2 * a) * 0.46, Math.sin(3 * a + 0.3) * 0.36]),
  // Rosette with five loops
  curveOf(34, 0.52, 1.6, (a) => [Math.cos(a) * 0.3 + Math.cos(a * 4) * 0.19, Math.sin(a) * 0.28 - Math.sin(a * 4) * 0.18]),
  // Curls beside each other
  curveOf(30, 0.5, 3.5, (a) => [Math.cos(a) * 0.24 + (a / TAU - 2) * 0.2, Math.sin(a) * 0.3]),
  // A wound-up coil whose end slips out
  curveOf(30, 0.5, 3.1, (a) => [Math.cos(a) * (0.44 - a * 0.012), Math.sin(a) * (0.36 - a * 0.01)]),
  // Four leaves
  curveOf(30, 0.14, 1.1, (a) => [Math.cos(a) * 0.28 + Math.cos(a * 3) * 0.24, Math.sin(a) * 0.26 - Math.sin(a * 3) * 0.22]),
];

// ── Garden things: feet at the origin, a person is one unit tall ─────────

interface Kit extends Style {
  look: Look;
  own: readonly number[];
  tint: (hue: number, level: number) => string;
  lawn: string;
  water: string;
  rand: Rand;
}
type Scene = (pen: Pen, kit: Kit) => void;

/** A short stretch of hose through a few points */
const loop = (pen: Pen, kit: Kit, points: readonly Dot[], cap: CanvasLineCap = 'round') => drawTube(pen, evenly(points, STEP), kit, 0, undefined, cap);
type Band = readonly [number, number, number];
/** Hose around a body: the far half is drawn before it, the near half after it */
const drawBands = (pen: Pen, kit: Kit, list: readonly Band[], side: 1 | -1) => {
  for (const [y, half, tilt] of list) loop(pen, kit, [-1, -0.92, -0.6, 0, 0.6, 0.92, 1].map((x): Dot => [x * half, y + tilt * x + side * half * 0.42 * Math.sqrt(1 - x * x)]));
};
const soft = (pen: Pen, x: number, w: number, h = w * 0.28) => pen.disc(withAlpha(pen.look.ink, pen.look.night ? 0.42 : 0.26), x + 0.03, 0.01, w, h);

function drop(pen: Pen, water: string, x: number, y: number, r: number) {
  pen.form(water, (c) => {
    c.moveTo(x, y - r * 1.9);
    c.bezierCurveTo(x + r * 0.3, y - r * 0.9, x + r, y - r * 0.5, x + r, y);
    c.arc(x, y, r, 0, Math.PI);
    c.bezierCurveTo(x - r, y - r * 0.5, x - r * 0.3, y - r * 0.9, x, y - r * 1.9);
  }, 0.008);
  pen.disc(pen.look.pale, x - r * 0.3, y - r * 0.1, r * 0.25);
}
const puddle = (pen: Pen, water: string, x: number, y: number, w: number, h = w * 0.36) => {
  const at = (more: number): Dot[] => [0.95, 1.08, 0.9, 1.04, 0.92, 1.1, 0.96, 1.02].map((r, i) => [x + Math.cos(i * 0.785) * w * r * more, y + Math.sin(i * 0.785) * h * r * more]);
  pen.blob(water, at(1), 0.012);
  pen.stroke(light(pen.look, water, 0.6), 0.012, (c) => c.ellipse(x - w * 0.1, y - h * 0.08, w * 0.6, h * 0.56, 0, 2.6, 5.2));
};

/** Water that flies out of a nozzle and falls: streams between two angles */
function spray(pen: Pen, water: string, x: number, y: number, angle: number, long: number, spread: number, fall = 0.4) {
  const { ctx, look } = pen;
  const count = Math.max(3, Math.round(spread * 5) + 2);
  const stream = (k: number, reach = 1) => {
    const a = angle - spread / 2 + (spread * k) / (count - 1);
    const [dx, dy] = [Math.cos(a) * long * reach, Math.sin(a) * long * reach];
    return { mid: [x + dx * 0.55, y + dy * 0.62] as Dot, end: [x + dx, y + dy + long * fall * reach * reach] as Dot };
  };
  ctx.beginPath();
  ctx.moveTo(x, y);
  const [first, last] = [stream(0), stream(count - 1)];
  ctx.quadraticCurveTo(...first.mid, ...first.end);
  for (let k = 1; k < count; k++) {
    const [p, q] = [stream(k - 1), stream(k)];
    ctx.quadraticCurveTo(...stream(k - 0.5, 1.1).end, ...q.end);
    if (k === 0) ctx.lineTo(...p.end);
  }
  ctx.quadraticCurveTo(...last.mid, x, y);
  ctx.fillStyle = withAlpha(water, 0.62);
  ctx.fill();
  for (let k = 0; k < count; k++) {
    const { mid, end } = stream(k, 0.98);
    pen.stroke(k % 2 ? light(look, water, 0.7) : light(look, water, 0.35), 0.02, (c) => {
      c.moveTo(x, y);
      c.quadraticCurveTo(...mid, ...end);
    });
  }
  for (let k = 0; k < count - 1; k++) {
    const { end } = stream(k + 0.5, 1.13 + (k % 2) * 0.12);
    drop(pen, water, end[0], end[1], 0.021);
  }
}

/** Eleven ends for a hose. They start at the origin and point to the right. */
function drawNozzle(pen: Pen, kind: number, color: string) {
  const { look } = pen;
  const metal = near(look, 45, 0.7);
  const dark = deep(look, color, 0.5);
  pen.box(metal, -0.05, -0.052, 0.08, 0.104, 0.016, 0.014);
  pen.flat(light(look, metal, 0.5), -0.04, -0.038, 0.06, 0.02, 0.01);
  const body = (long: number, a: number, b: number) => pen.poly(color, [[0.03, -a], [0.03 + long, -b], [0.03 + long, b], [0.03, a]], 0.014);
  if (kind === 0) { // Pistol
    pen.limb(color, [[0.06, 0], [0.14, -0.03], [0.22, -0.03]], [0.036, 0.034, 0.03], 0.014);
    pen.limb(dark, [[0.12, 0.02], [0.1, 0.1]], [0.02, 0.014], 0.012);
    pen.box(dark, 0.22, -0.076, 0.045, 0.092, 0.014, 0.012);
  } else if (kind === 1) { // Rose of a watering can
    body(0.1, 0.03, 0.026);
    pen.poly(color, [[0.13, -0.026], [0.22, -0.09], [0.22, 0.09], [0.13, 0.026]], 0.014);
    pen.ball(light(look, color, 0.35), 0.222, 0, 0.026, 0.092, 0, 0.012);
  } else if (kind === 2) { // Lance
    body(0.26, 0.018, 0.018);
    pen.box(dark, 0.08, -0.03, 0.08, 0.06, 0.02, 0.012);
    pen.ball(color, 0.3, 0, 0.03, 0.05, 0, 0.012);
  } else if (kind === 3) { // Brass cone
    body(0.18, 0.046, 0.02);
    for (const x of [0.07, 0.12]) pen.line(dark, 0.012, [x, -0.036], [x, 0.036]);
  } else if (kind === 4) { // Fan
    body(0.06, 0.03, 0.03);
    pen.form(color, (c) => { c.moveTo(0.08, -0.03); c.lineTo(0.18, -0.12); c.quadraticCurveTo(0.225, 0, 0.18, 0.12); c.lineTo(0.08, 0.03); c.closePath(); }, 0.014);
    for (const y of [-0.06, 0, 0.06]) pen.line(dark, 0.012, [0.12, y * 0.6], [0.18, y]);
  } else if (kind === 5) { // Flower
    body(0.1, 0.022, 0.022);
    for (let i = 0; i < 7; i++) pen.ball(color, ...polar(0.06, (i / 7) * TAU, 0.18, 0), 0.036, 0.036, 0, 0.012);
    pen.ball(metal, 0.18, 0, 0.036, 0.036, 0, 0.012);
  } else if (kind === 6) { // Whale
    pen.blob(color, [[0.04, 0], [0.1, -0.08], [0.2, -0.09], [0.27, -0.03], [0.25, 0.06], [0.12, 0.07]], 0.014);
    pen.poly(color, [[0.05, 0], [0, -0.09], [0.06, -0.06], [0.1, -0.1]], 0.012);
    pen.disc(look.ink, 0.21, -0.03, 0.012);
    pen.arc(look.ink, 0.01, 0.23, -0.01, 0.036, 1, 2.6);
  } else if (kind === 7) { // Shower ring
    body(0.08, 0.022, 0.022);
    pen.stroke(deep(look, color, 0.7), 0.064, (c) => c.ellipse(0.2, 0, 0.09, 0.09, 0, 0, TAU));
    pen.stroke(color, 0.04, (c) => c.ellipse(0.2, 0, 0.09, 0.09, 0, 0, TAU));
  } else { // Star
    body(0.08, 0.024, 0.024);
    const points: Dot[] = [];
    for (let i = 0; i < 10; i++) points.push(polar(i % 2 ? 0.052 : 0.11, (i / 10) * TAU, 0.18, 0));
    pen.poly(color, points, 0.014);
    pen.disc(dark, 0.18, 0, 0.024);
  }
}

/** Flowers: 0 daisy, 1 tulip, 2 bell, 3 poppy, 4 ball */
function drawFlower(pen: Pen, kind: number, x: number, y: number, tall: number, color: string, leaf: string, lean = 0) {
  const { look } = pen;
  const [tx, ty] = [x + lean * tall, y - tall];
  pen.curve(deep(look, leaf, 0.4), 0.026, [[x, y], [x + lean * tall * 0.3, y - tall * 0.5], [tx, ty]]);
  pen.curve(leaf, 0.014, [[x, y], [x + lean * tall * 0.3, y - tall * 0.5], [tx, ty]]);
  for (const side of [-1, 1]) pen.blob(leaf, [[x, y - tall * 0.1], [x + side * 0.06, y - tall * 0.32], [x + side * 0.1, y - tall * 0.5], [x + side * 0.03, y - tall * 0.3]], 0.01);
  if (kind === 1) pen.form(color, (c) => {
    c.moveTo(tx - 0.05, ty - 0.08);
    c.quadraticCurveTo(tx - 0.06, ty + 0.03, tx, ty + 0.03);
    c.quadraticCurveTo(tx + 0.06, ty + 0.03, tx + 0.05, ty - 0.08);
    c.lineTo(tx + 0.022, ty - 0.045);
    c.lineTo(tx, ty - 0.095);
    c.lineTo(tx - 0.022, ty - 0.045);
    c.closePath();
  }, 0.012);
  else if (kind === 2) for (const k of [0, 1, 2]) pen.blob(color, [[tx - 0.04 + k * 0.012, ty + k * 0.055 - 0.05], [tx + 0.04 - k * 0.012, ty + k * 0.055 - 0.05], [tx + 0.05, ty + k * 0.055 + 0.01], [tx - 0.05, ty + k * 0.055 + 0.01]], 0.01);
  else if (kind === 3) {
    for (const a of [0.4, 1.9, 3.5, 5]) pen.ball(color, ...polar(0.036, a, tx, ty), 0.046, 0.042, 0, 0.01);
    pen.disc(look.ink, tx, ty, 0.02);
  } else if (kind === 4) {
    pen.ball(color, tx, ty, 0.062, 0.062, 0, 0.012);
    for (let i = 0; i < 6; i++) pen.disc(light(look, color, 0.4), ...polar(0.036, i, tx, ty), 0.009);
  } else {
    for (let i = 0; i < 9; i++) pen.ball(color, ...polar(0.044, (i / 9) * TAU, tx, ty), 0.026, 0.017, (i / 9) * TAU, 0.008);
    pen.ball(near(look, 45, 0.72), tx, ty, 0.024, 0.024, 0, 0.008);
  }
}

function drawGnome(pen: Pen, { look, tint, own }: Kit, mood: Mood, arms: readonly [Dot, Dot], hat = 0) {
  const skin = look.skins[0];
  const coat = pick([tint(212, 0.42), tint(285, 0.44), tint(20, 0.5)], own[3]);
  const cap = distinct(coat, [tint(4, 0.5), tint(140, 0.4), tint(45, 0.7), look.pale], 90);
  for (const side of [-1, 1]) pen.ball(deep(look, tint(25, 0.3), 0.2), side * 0.075 + 0.01, -0.03, 0.075, 0.042);
  pen.blob(coat, [[0, -0.42], [0.14, -0.34], [0.19, -0.14], [0.12, -0.05], [-0.12, -0.05], [-0.19, -0.14], [-0.14, -0.34]]);
  pen.curve(deep(look, tint(25, 0.3), 0.3), 0.036, [[-0.18, -0.16], [0, -0.13], [0.18, -0.16]]);
  pen.box(tint(45, 0.72), -0.03, -0.165, 0.06, 0.05, 0.01, 0.012);
  for (const [i, side] of [[0, -1], [1, 1]] as const) {
    pen.limb(coat, [[side * 0.12, -0.31], between([side * 0.2, -0.24], arms[i], 0.3), arms[i]], [0.044, 0.04, 0.034]);
    pen.ball(skin, ...arms[i], 0.036);
  }
  pen.disc(skin, 0, -0.42, 0.125, 0.11);
  const line = look.ink;
  for (const side of [-1, 1]) {
    if (mood === 'closed') pen.arc(line, 0.012, side * 0.05, -0.44, 0.022, 0.1, Math.PI - 0.1);
    else pen.disc(line, side * 0.05, -0.435, 0.013, 0.018);
  }
  pen.blob(look.single ? look.pale : lerpColor(look.pale, '#ffffff', 0.3), [[-0.125, -0.42], [-0.05, -0.38], [0.05, -0.38], [0.125, -0.42], [0.1, -0.25], [0, -0.16], [-0.1, -0.25]]);
  if (mood === 'open') pen.disc(line, 0, -0.34, 0.02, 0.026);
  else pen.arc(line, 0.012, 0, -0.355, 0.03, 0.2, Math.PI - 0.2);
  pen.ball(lerpColor(skin, tint(6, 0.5), 0.35), 0, -0.4, 0.034, 0.03, 0, 0.012);
  pen.at(0, 0, 1, (p) => {
    p.blob(cap, [[-0.15, -0.46], [0, -0.5], [0.15, -0.46], [0.09, -0.64], [0.05 + hat * 0.4, -0.82], [-0.06, -0.66]]);
    p.curve(light(look, cap, 0.3), 0.014, [[-0.06, -0.54], [-0.02, -0.64], [0.03 + hat * 0.3, -0.76]]);
  });
}

function drawDuck(pen: Pen, x: number, y: number, size: number, body: string, beak: string) {
  pen.at(x, y, size, (p) => {
    p.blob(body, [[-0.5, -0.3], [-0.2, -0.24], [0.1, -0.34], [0.4, -0.2], [0.36, 0.1], [-0.2, 0.14]], 0.06);
    p.poly(beak, [[0.46, -0.5], [0.72, -0.42], [0.46, -0.36]], 0.05);
    p.ball(body, 0.28, -0.48, 0.23, 0.22, 0, 0.06);
    p.disc(p.look.ink, 0.35, -0.52, 0.045);
    p.curve(deep(p.look, body, 0.3), 0.05, [[-0.24, -0.08], [0, 0], [0.16, -0.12]]);
  });
}

function drawCat(pen: Pen, fur: string, x: number, y: number, size: number, mood: Mood) {
  const { look } = pen;
  const line = distinct(fur, [look.ink, look.pale], 90);
  pen.at(x, y, size, (p) => {
    p.limb(fur, [[-0.24, -0.08], [-0.5, -0.06], [-0.52, -0.34], [-0.4, -0.42]], [0.06, 0.06, 0.05, 0.03], 0.04);
    p.blob(fur, [[-0.2, -0.56], [0.2, -0.56], [0.3, -0.2], [0.26, 0], [-0.26, 0], [-0.3, -0.2]], 0.04);
    p.blob(fur, [[-0.3, -1.06], [-0.12, -0.96], [0.12, -0.96], [0.3, -1.06], [0.34, -0.72], [0.18, -0.52], [-0.18, -0.52], [-0.34, -0.72]], 0.04);
    for (const side of [-1, 1]) {
      if (mood === 'closed') p.arc(line, 0.035, side * 0.14, -0.78, 0.06, 0.2, Math.PI - 0.2);
      else p.disc(line, side * 0.14, -0.77, 0.038, 0.055);
      if (mood === 'sour') p.line(line, 0.03, [side * 0.22, -0.9], [side * 0.08, -0.85]);
      for (const k of [0, 1]) p.line(line, 0.016, [side * 0.18, -0.66 + k * 0.05], [side * 0.42, -0.7 + k * 0.1]);
    }
    p.facet(p.look.single ? line : near(look, 6, 0.6), [-0.04, -0.69], [0.04, -0.69], [0, -0.64]);
    p.arc(line, 0.028, 0, mood === 'sour' ? -0.55 : -0.64, 0.05, mood === 'sour' ? 3.5 : 0.3, mood === 'sour' ? 5.9 : Math.PI - 0.3);
    p.line(deep(look, fur, 0.4), 0.025, [0, -0.22], [0, -0.02]);
  });
}

const strawHat = (kit: Kit) => (head: Pen) => {
  const straw = kit.tint(45, 0.76);
  head.ball(straw, 0, -0.52, 1.7, 0.36);
  head.blob(straw, [[-0.8, -0.56], [-0.62, -1.24], [0, -1.4], [0.62, -1.24], [0.8, -0.56], [0, -0.42]]);
  head.blob(kit.color, [[-0.78, -0.66], [0, -0.54], [0.78, -0.66], [0.76, -0.86], [0, -0.74], [-0.76, -0.86]], 0.06);
};
const boots = (pen: Pen, color: string, x: number, y: number, size: number, turn = 0) => pen.at(x, y, size, (p) => {
  p.form(color, (c) => {
    c.moveTo(-0.13, -0.5);
    c.lineTo(0.1, -0.5);
    c.lineTo(0.1, -0.18);
    c.quadraticCurveTo(0.34, -0.16, 0.34, 0);
    c.lineTo(-0.13, 0);
    c.closePath();
  }, 0.04);
  p.flat(deep(p.look, color, 0.45), -0.13, -0.05, 0.47, 0.05);
  p.flat(light(p.look, color, 0.5), -0.07, -0.42, 0.045, 0.26, 0.02);
  p.ball(deep(p.look, color, 0.5), -0.015, -0.5, 0.115, 0.035, 0, 0.02);
}, turn);

interface Wrapped {
  /** Half axes of the ring of hose on the lawn */
  ring: Dot;
  turns: number;
  /** Hose around the thing itself: height, half width, slope */
  bands?: readonly Band[];
  draw: Scene;
}
const WRAPPED: readonly Wrapped[] = [
  { ring: [0.3, 0.15], turns: 2, bands: [[-0.23, 0.21, 0.02], [-0.13, 0.22, -0.02]], draw: (pen, kit) => { // A gnome, tied up
    soft(pen, 0, 0.24);
    drawGnome(pen, kit, 'open', [[-0.26, -0.4], [0.26, -0.42]]);
  } },
  { ring: [0.34, 0.16], turns: 2, bands: [[-0.18, 0.13, 0.03], [-0.34, 0.11, -0.03]], draw: (pen, kit) => { // Sunflowers
    const { tint, look, own } = kit;
    const leaf = tint(140, 0.42);
    soft(pen, 0, 0.26);
    for (const [x, tall, r, turn] of [[-0.24, 0.52, 0.13, -0.24], [0.24, 0.66, 0.14, 0.2], [0, 0.82, 0.19, 0.03]] as const) {
      const top: Dot = [x * 1.3 + turn * 0.2, -tall];
      pen.limb(leaf, [[x * 0.4, 0], [x * 0.8, -tall * 0.5], top], [0.024, 0.021, 0.018]);
      for (const side of [-1, 1]) pen.blob(leaf, [[x * 0.7, -tall * 0.36], [x * 0.7 + side * 0.09, -tall * 0.52], [x * 0.7 + side * 0.2, -tall * 0.46], [x * 0.7 + side * 0.1, -tall * 0.34]]);
      const gold = tint(45, 0.74);
      for (let i = 0; i < 14; i++) pen.ball(i % 2 ? gold : deep(look, gold, 0.14), ...polar(r * 0.86, (i / 14) * TAU, ...top), r * 0.38, r * 0.16, (i / 14) * TAU, 0.012);
      pen.ball(tint(25, 0.26), ...top, r * 0.66, r * 0.66, 0, 0.014);
      for (let i = 0; i < 16; i++) pen.disc(tint(30, 0.44), ...polar(r * 0.14 * Math.sqrt(i + 0.5), i * 2.4, ...top), r * 0.045);
      if (r > 0.18) {
        const pale = look.pale;
        for (const side of [-1, 1]) pen.disc(pale, top[0] + side * 0.045, top[1] - 0.02, 0.016, 0.022);
        pen.arc(pale, 0.013, top[0], top[1] + 0.02, 0.045, 0.3, Math.PI - 0.3);
      }
    }
  } },
  { ring: [0.36, 0.17], turns: 2, draw: (pen, kit) => { // The dog has the hose
    const { tint, look, own } = kit;
    const fur = distinct(kit.lawn, [pick([look.pale, tint(30, 0.6), tint(25, 0.36)], own[2]), look.pale], 80);
    const patch = distinct(fur, [tint(25, 0.32), look.pale, look.ink], 60);
    soft(pen, 0, 0.3);
    pen.limb(fur, [[-0.24, -0.08], [-0.38, -0.14], [-0.42, -0.32], [-0.36, -0.4]], [0.036, 0.034, 0.028, 0.016]);
    for (const k of [0, 1]) pen.arc(look.pale, 0.014, -0.38, -0.36, 0.1 + k * 0.05, 3.5, 4.6);
    pen.blob(fur, [[-0.28, -0.06], [-0.26, -0.26], [-0.06, -0.44], [0.12, -0.46], [0.16, -0.2], [0.16, 0], [-0.2, 0.01]]);
    pen.blob(patch, [[-0.22, -0.22], [-0.08, -0.38], [0.02, -0.28], [-0.08, -0.12]], 0);
    pen.limb(fur, [[0.08, -0.34], [0.12, -0.16], [0.12, -0.02]], [0.052, 0.04, 0.036]);
    pen.ball(fur, 0.15, -0.015, 0.05, 0.03);
    pen.ball(fur, -0.14, -0.02, 0.09, 0.036);
    pen.limb(tint(4, 0.52), [[-0.02, -0.46], [0.08, -0.4], [0.17, -0.44]], [0.022, 0.024, 0.022]);
    pen.blob(fur, [[-0.06, -0.62], [0.02, -0.76], [0.16, -0.76], [0.24, -0.64], [0.38, -0.6], [0.4, -0.5], [0.24, -0.44], [0.02, -0.46]]);
    pen.blob(patch, [[-0.02, -0.74], [0.06, -0.68], [0.04, -0.5], [-0.05, -0.42], [-0.1, -0.52]]);
    pen.disc(look.ink, 0.17, -0.65, 0.018, 0.024);
    pen.ball(look.ink, 0.4, -0.57, 0.034, 0.028, 0, 0);
    // The loop hangs from the mouth
    loop(pen, kit, [[0.2, -0.36], [0.26, -0.47], [0.34, -0.49], [0.42, -0.4], [0.46, -0.24], [0.4, -0.08]]);
    pen.curve(deep(look, fur, 0.6), 0.014, [[0.2, -0.5], [0.28, -0.52], [0.36, -0.52]]);
  } },
  { ring: [0.32, 0.16], turns: 2, bands: [[-0.2, 0.13, 0.03], [-0.1, 0.15, -0.02]], draw: (pen, kit) => { // The gardener looks for the end
    const wear: Wear = { ...wearOf(kit.look, kit.rand, kit.lawn), cut: 'trousers', child: false };
    soft(pen, 0, 0.2);
    pen.at(0, 0, 0.92, (p) => drawPerson(p, wear, posed({ hands: [[-0.2, -0.98], [0.25, -0.62]], feet: [[-0.08, 0], [0.08, 0]], face: 0.4, arms: [-1, -1], nod: 0.12 }), {
      mood: 'open',
      hat: strawHat(kit),
      held: [null, (h) => loop(h, kit, [[-0.02, 0.4], [0.05, 0.16], [0, 0], [0.12, -0.12], [0.24, 0.02], [0.18, 0.22], [0.26, 0.5]])],
    }));
    for (const [x, y] of [[-0.34, -0.8], [-0.4, -0.98], [-0.3, -1.12]]) pen.ball(kit.look.pale, x, y, 0.024 + (y + 1) * -0.06);
  } },
  { ring: [0.44, 0.24], turns: 1, draw: (pen, kit) => { // A round flower bed
    const { tint, look, own } = kit;
    pen.ball(tint(25, 0.28), 0, -0.06, 0.36, 0.17);
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * TAU + 0.1;
      if (Math.sin(a) < 0) pen.ball(i % 2 ? look.pale : lerpColor(look.pale, look.ink, 0.2), ...[Math.cos(a) * 0.37, -0.06 + Math.sin(a) * 0.18] as const, 0.045, 0.034, 0, 0.014);
    }
    const leaf = tint(140, 0.42);
    const flowers = [0, 1, 2, 3, 4].map((k) => pick(look.brights, (own[1] + k * 0.27) % 1));
    for (let i = 0; i < 15; i++) {
      const [x, y] = [((i % 5) - 2) * 0.13 + (Math.floor(i / 5) % 2) * 0.06 - 0.03, -0.15 + Math.floor(i / 5) * 0.075];
      drawFlower(pen, (i + Math.floor(own[2] * 5)) % 5, x, y, 0.3 - Math.abs(x) * 0.3 + ((i * 7) % 5) * 0.018, distinct(leaf, [flowers[i % 5], look.pale], 70), leaf, x * 0.5);
    }
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * TAU + 0.1;
      if (Math.sin(a) >= 0) pen.ball(i % 2 ? look.pale : lerpColor(look.pale, look.ink, 0.2), Math.cos(a) * 0.37, -0.06 + Math.sin(a) * 0.18, 0.045, 0.034, 0, 0.014);
    }
  } },
  { ring: [0.4, 0.15], turns: 1, draw: (pen, kit) => { // A wheelbarrow with somebody asleep
    const { tint, look, own } = kit;
    const wood = distinct(kit.lawn, [tint(4, 0.5), tint(212, 0.42), look.pale], 90);
    soft(pen, 0, 0.36, 0.07);
    for (const x of [-0.18, -0.1]) pen.limb(tint(25, 0.3), [[x + 0.06, -0.18], [x, 0]], [0.016, 0.014]);
    pen.limb(tint(25, 0.36), [[-0.5, -0.34], [-0.2, -0.2], [0.3, -0.12]], [0.018, 0.018, 0.018]);
    pen.ball(look.ink, 0.3, -0.1, 0.1, 0.1);
    pen.ball(tint(45, 0.7), 0.3, -0.1, 0.055, 0.055);
    if (own[2] < 0.55) for (const [x, y, r] of [[-0.16, -0.42, 0.12], [0.12, -0.42, 0.14], [0.3, -0.38, 0.09]]) {
      const orange = tint(28, 0.58);
      for (const k of [-0.6, 0.6, 0]) pen.ball(k ? deep(look, orange, 0.12) : orange, x + k * r, y, r * 0.6, r * 0.82, 0, 0.014);
      pen.limb(tint(140, 0.4), [[x, y - r * 0.7], [x + 0.02, y - r * 1.15]], [0.014, 0.012]);
    } else {
      drawCat(pen, distinct(wood, [tint(30, 0.6), look.pale], 70), 0.02, -0.28, 0.42, 'closed');
    }
    pen.poly(wood, [[-0.32, -0.36], [0.44, -0.36], [0.28, -0.14], [-0.2, -0.14]]);
    pen.line(light(look, wood, 0.4), 0.018, [-0.28, -0.32], [0.38, -0.32]);
    loop(pen, kit, [[-0.3, -0.02], [-0.22, -0.18], [-0.1, -0.4], [0.02, -0.36], [0.02, -0.14], [0.1, 0.02]]);
  } },
  { ring: [0.34, 0.15], turns: 1, bands: [[-0.3, 0.13, 0.02], [-0.42, 0.11, -0.02]], draw: (pen, kit) => { // Asleep in the garden chair
    const { tint, look, own } = kit;
    const cloth = distinct(kit.lawn, [pick(look.brights, own[4]), tint(4, 0.5), look.pale], 90);
    const wood = tint(30, 0.5);
    soft(pen, 0, 0.38, 0.08);
    pen.limb(wood, [[-0.34, 0], [0.26, -0.34]], [0.018, 0.018]);
    pen.limb(wood, [[0.3, 0], [-0.36, -0.62]], [0.018, 0.018]);
    pen.poly(cloth, [[-0.4, -0.62], [-0.32, -0.66], [0.02, -0.24], [0.3, -0.36], [0.32, -0.3], [-0.02, -0.14]]);
    pen.line(look.pale, 0.02, [-0.3, -0.52], [-0.02, -0.19]);
    const wear: Wear = { ...wearOf(look, kit.rand, cloth), child: false, cut: 'trousers' };
    drawPerson(pen, wear, { hip: [-0.02, -0.25], neck: [-0.27, -0.5], hands: [[-0.04, -0.36], [0.06, -0.34]], feet: [[0.42, -0.02], [0.5, -0.02]], face: 0.5, arms: [1, 1], legs: [-1, -1] }, { mood: 'closed', hat: strawHat(kit) });
    for (const k of [0, 1, 2]) pen.ball(look.pale, -0.2 + k * 0.09, -0.82 - k * 0.1, 0.018 + k * 0.012);
  } },
  { ring: [0.33, 0.15], turns: 2, bands: [[-0.12, 0.2, 0.02], [-0.46, 0.22, -0.03]], draw: (pen, kit) => { // A hedge cut into a bird
    const { tint, look } = kit;
    const leaf = distinct(kit.lawn, [tint(140, 0.3), tint(140, 0.5)], 60);
    soft(pen, 0, 0.24);
    pen.box(distinct(kit.lawn, [tint(20, 0.5), look.pale], 80), -0.18, -0.2, 0.36, 0.2, [0.02, 0.02, 0.06, 0.06]);
    pen.box(distinct(kit.lawn, [tint(20, 0.56), look.pale], 80), -0.21, -0.25, 0.42, 0.07, 0.02);
    pen.limb(tint(25, 0.3), [[0, -0.25], [0, -0.42]], [0.026, 0.026]);
    pen.blob(leaf, [[-0.42, -0.66], [-0.3, -0.62], [-0.08, -0.56], [0.12, -0.72], [0.14, -0.9], [0.26, -0.96], [0.32, -0.84], [0.3, -0.56], [0.12, -0.38], [-0.14, -0.38], [-0.34, -0.48]]);
    pen.facet(tint(45, 0.7), [0.31, -0.9], [0.44, -0.85], [0.32, -0.81]);
    pen.disc(look.pale, 0.24, -0.86, 0.02);
    for (let i = 0; i < 16; i++) pen.arc(light(look, leaf, 0.3), 0.014, -0.24 + ((i * 0.37) % 1) * 0.5, -0.6 + ((i * 0.61) % 1) * 0.18, 0.03, 3.6, 5.6);
  } },
  { ring: [0.3, 0.14], turns: 2, bands: [[-0.38, 0.19, 0.04], [-0.26, 0.19, -0.03]], draw: (pen, kit) => { // A scarecrow
    const { tint, look, own } = kit;
    const shirt = distinct(kit.lawn, [pick(look.brights, own[4]), look.pale], 90);
    soft(pen, 0, 0.16);
    pen.limb(tint(25, 0.36), [[0, 0], [0, -0.7]], [0.022, 0.02]);
    pen.limb(tint(25, 0.36), [[-0.42, -0.56], [0.42, -0.6]], [0.016, 0.016]);
    for (const side of [-1, 1]) for (const k of [-0.04, 0, 0.04]) pen.line(tint(45, 0.74), 0.016, [side * 0.36, -0.58], [side * 0.46, -0.55 + k * 1.6]);
    pen.poly(shirt, [[-0.36, -0.64], [0.36, -0.68], [0.36, -0.52], [0.15, -0.5], [0.17, -0.2], [-0.17, -0.2], [-0.15, -0.48], [-0.36, -0.48]]);
    pen.poly(distinct(shirt, [tint(45, 0.7), look.pale], 80), [[-0.1, -0.36], [0.02, -0.36], [0.02, -0.25], [-0.1, -0.25]], 0.01);
    pen.ball(tint(40, 0.8), 0, -0.76, 0.12, 0.12);
    for (const side of [-1, 1]) {
      pen.line(look.ink, 0.014, [side * 0.045 - 0.016, -0.8], [side * 0.045 + 0.016, -0.77]);
      pen.line(look.ink, 0.014, [side * 0.045 + 0.016, -0.8], [side * 0.045 - 0.016, -0.77]);
    }
    pen.curve(look.ink, 0.014, [[-0.05, -0.72], [0, -0.695], [0.05, -0.72]]);
    pen.at(0, -0.76, 0.12, strawHat(kit));
    // A bird that isn't afraid
    drawDuck(pen, 0.3, -0.68, 0.16, distinct(kit.lawn, [look.ink, look.pale], 80), tint(45, 0.72));
  } },
  { ring: [0.36, 0.17], turns: 2, draw: (pen, kit) => { // A mole comes up in the middle of it
    const { tint, look } = kit;
    const earth = tint(25, 0.3);
    soft(pen, 0, 0.32);
    pen.blob(earth, [[-0.34, 0], [-0.22, -0.16], [0, -0.22], [0.22, -0.16], [0.34, 0], [0, 0.06]]);
    const fur = look.single ? lerpColor(look.ink, look.pale, 0.3) : tint(280, 0.26);
    pen.blob(fur, [[-0.15, -0.14], [-0.15, -0.36], [0, -0.46], [0.15, -0.36], [0.15, -0.14], [0, -0.1]]);
    for (const side of [-1, 1]) {
      pen.ball(look.skins[0], side * 0.2, -0.17, 0.06, 0.046);
      for (const k of [-1, 0, 1]) pen.line(look.ink, 0.01, [side * 0.2 + k * 0.022, -0.16], [side * 0.2 + k * 0.028, -0.13]);
      pen.form(withAlpha(look.pale, 0.9), (c) => c.ellipse(side * 0.062, -0.34, 0.054, 0.054, 0, 0, TAU), 0.02, look.ink);
      pen.disc(look.ink, side * 0.056, -0.335, 0.015);
    }
    pen.ball(look.skins[0], 0, -0.27, 0.04, 0.03);
    pen.ball(tint(45, 0.72), 0, -0.45, 0.16, 0.05);
    pen.blob(tint(45, 0.72), [[-0.11, -0.46], [-0.08, -0.55], [0.08, -0.55], [0.11, -0.46]]);
    for (const [x, y, r] of [[-0.2, -0.06, 0.03], [0.1, -0.02, 0.034], [-0.04, 0.02, 0.024], [0.24, -0.04, 0.022]]) pen.disc(light(look, earth, 0.24), x, y, r, r * 0.7);
  } },
  { ring: [0.32, 0.14], turns: 1, draw: (pen, kit) => { // A flamingo in a tangle
    const { tint, look } = kit;
    const pink = distinct(kit.lawn, [tint(350, 0.62), look.pale], 90);
    soft(pen, 0, 0.18);
    pen.line(deep(look, pink, 0.4), 0.022, [-0.03, -0.32], [-0.03, 0]);
    pen.curve(deep(look, pink, 0.4), 0.022, [[0.05, -0.32], [0.14, -0.2], [0, -0.17]]);
    pen.blob(pink, [[-0.34, -0.42], [-0.16, -0.54], [0.12, -0.5], [0.2, -0.38], [0.06, -0.28], [-0.14, -0.29]]);
    for (const k of [0, 1, 2]) pen.curve(deep(look, pink, 0.24), 0.018, [[-0.22 + k * 0.07, -0.45 + k * 0.02], [-0.16 + k * 0.07, -0.37], [-0.06 + k * 0.07, -0.38]]);
    pen.limb(pink, [[0.13, -0.42], [0.3, -0.52], [0.16, -0.68], [0.12, -0.82], [0.24, -0.9]], [0.04, 0.036, 0.032, 0.03, 0.03]);
    pen.ball(pink, 0.26, -0.9, 0.062, 0.054);
    pen.blob(look.ink, [[0.31, -0.93], [0.41, -0.88], [0.38, -0.79], [0.33, -0.85]], 0);
    pen.disc(look.ink, 0.27, -0.915, 0.012);
    loop(pen, kit, [[0.14, -0.06], [0.0, -0.26], [0.08, -0.54], [0.3, -0.64], [0.32, -0.5], [0.1, -0.46], [-0.06, -0.58], [-0.24, -0.4], [-0.24, -0.02]]);
  } },
  { ring: [0.42, 0.16], turns: 1, draw: (pen, kit) => { // A snail with a hose for a shell
    const { tint, look } = kit;
    const skin = distinct(kit.lawn, [tint(35, 0.72), look.pale], 80);
    soft(pen, 0, 0.4, 0.07);
    pen.form(skin, (c) => {
      c.moveTo(-0.46, 0);
      c.quadraticCurveTo(-0.2, -0.12, 0.16, -0.12);
      c.quadraticCurveTo(0.2, -0.4, 0.34, -0.4);
      c.quadraticCurveTo(0.48, -0.38, 0.44, -0.2);
      c.quadraticCurveTo(0.42, 0.02, 0.24, 0.02);
      c.closePath();
    });
    for (const [x, y] of [[0.32, -0.56], [0.46, -0.54]]) {
      pen.limb(skin, [[0.38, -0.36], [x, y]], [0.018, 0.014]);
      pen.ball(look.pale, x, y, 0.034);
      pen.disc(look.ink, x + 0.01, y, 0.015);
    }
    pen.arc(look.ink, 0.014, 0.4, -0.26, 0.035, 0.1, 2.2);
    pen.disc(withAlpha(look.ink, 0.3), -0.1, -0.32, 0.3);
    loop(pen, kit, curveOf(30, 0.18, 2.75, (a) => polar(0.29 - a * 0.0145, a, -0.09, -0.33)));
  } },
  { ring: [0.31, 0.15], turns: 1, bands: [[-0.24, 0.09, 0.03], [-0.15, 0.1, -0.02]], draw: (pen, kit) => { // A bird bath
    const { tint, look } = kit;
    const stone = lerpColor(look.pale, look.ink, 0.2);
    soft(pen, 0, 0.2);
    pen.ball(stone, 0, -0.03, 0.18, 0.06);
    pen.poly(stone, [[-0.06, -0.36], [0.06, -0.36], [0.09, -0.04], [-0.09, -0.04]]);
    pen.blob(stone, [[-0.36, -0.48], [0.36, -0.48], [0.22, -0.34], [-0.22, -0.34]]);
    pen.ball(light(look, stone, 0.4), 0, -0.48, 0.36, 0.07);
    pen.disc(kit.water, 0, -0.475, 0.3, 0.048);
    drawDuck(pen, -0.12, -0.49, 0.22, distinct(stone, [tint(4, 0.5), look.ink], 80), tint(45, 0.72));
    pen.at(0.17, -0.49, 0.2, (p) => drawDuck(p, 0, 0, 1, distinct(stone, [tint(212, 0.44), look.ink], 80), tint(45, 0.72)), 0, true);
    for (const [x, y] of [[-0.3, -0.66], [0.02, -0.72], [0.32, -0.68], [-0.14, -0.76]]) drop(pen, kit.water, x, y, 0.022);
  } },
  { ring: [0.36, 0.16], turns: 1, draw: (pen, kit) => { // Rubber boots with a small jungle
    const { tint, look, own } = kit;
    const color = distinct(kit.lawn, [tint(45, 0.72), tint(4, 0.5), look.pale], 90);
    const leaf = tint(140, 0.42);
    soft(pen, 0.04, 0.34, 0.07);
    for (const [x, y] of [[-0.18, -0.04], [0.14, 0.02]]) {
      for (let k = 0; k < 4; k++) drawFlower(pen, (k + Math.floor(own[2] * 5)) % 5, x - 0.06 + k * 0.036, y - 0.4, 0.2 + ((k * 3) % 4) * 0.05, distinct(leaf, [pick(look.brights, (own[3] + k * 0.3) % 1), look.pale], 70), leaf, (k - 1.5) * 0.3);
      boots(pen, color, x, y, 0.84);
    }
    loop(pen, kit, [[-0.38, -0.08], [-0.3, -0.24], [-0.14, -0.26], [0.04, -0.16], [0.2, -0.26], [0.34, -0.16], [0.4, 0]]);
  } },
];

interface Ending {
  /** Way of the hose to its end. The hose comes from the left. */
  way: readonly Dot[];
  draw: Scene;
}
const nozzleOf = (kit: Kit, other = 0) => (Math.floor(kit.own[0] * 9) + other) % 9;
const nozzleColor = ({ look, color, lawn, tint }: Kit) => distinct(color, [tint(4, 0.52), tint(212, 0.42), tint(45, 0.72), look.pale].filter((tone) => contrastRatio(tone, lawn) > 1.25), 90);
const ENDINGS: readonly Ending[] = [
  { way: [[-0.5, 0.12], [-0.3, 0.2], [-0.12, 0.08], [-0.16, -0.16], [0.0, -0.36]], draw: (pen, kit) => { // A child has the nozzle
    const wear: Wear = { ...wearOf(kit.look, kit.rand, kit.lawn), child: true, cut: 'coat', style: 3 };
    soft(pen, -0.14, 0.18);
    pen.at(-0.16, 0, 0.72, (p) => drawPerson(p, wear, posed({ hands: [[0.16, -0.54], [0.22, -0.56]], feet: [[-0.1, 0], [0.08, 0]], face: 0.8, arms: [1, 1], neck: [-0.03, -0.76] }), { mood: 'laugh' }));
    pen.at(0.02, -0.4, 1, (p) => drawNozzle(p, 0, nozzleColor(kit)), -0.35);
    spray(pen, kit.water, 0.27, -0.5, -0.5, 0.5, 0.9);
  } },
  { way: [[-0.5, 0.14], [-0.2, 0.24], [0.1, 0.12], [0.1, -0.08], [-0.16, -0.04], [-0.3, -0.14], [-0.28, -0.34]], draw: (pen, kit) => { // The cat keeps an umbrella up
    const { tint, look } = kit;
    const roof = distinct(kit.lawn, [tint(4, 0.52), tint(285, 0.5), look.pale], 90);
    soft(pen, 0.28, 0.2);
    pen.at(-0.28, -0.38, 1, (p) => drawNozzle(p, nozzleOf(kit), nozzleColor(kit)), -1.0);
    drawCat(pen, distinct(kit.lawn, [look.ink, tint(30, 0.6), look.pale], 80), 0.28, 0, 0.42, 'sour');
    pen.line(look.ink, 0.02, [0.36, -0.16], [0.28, -0.72]);
    pen.form(roof, (c) => {
      c.moveTo(-0.06, -0.52);
      c.bezierCurveTo(-0.02, -0.86, 0.52, -0.9, 0.62, -0.56);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.535 - i * 0.17, -0.6, 0.45 - i * 0.17, -0.55 + i * 0.01);
      c.closePath();
    });
    for (const x of [0.1, 0.28, 0.46]) pen.curve(deep(look, roof, 0.3), 0.012, [[0.28, -0.8], [mix(0.28, x, 0.8), -0.7], [x, -0.57]]);
    spray(pen, kit.water, -0.16, -0.58, -0.85, 0.42, 0.8, 0.72);
    for (const [x, y] of [[-0.12, -0.42], [0.66, -0.42], [0.7, -0.22], [-0.1, -0.22]]) drop(pen, kit.water, x, y, 0.02);
  } },
  { way: [[-0.5, 0.1], [-0.3, -0.12], [-0.1, 0.06], [0.0, 0.1], [0, -0.02]], draw: (pen, kit) => { // A sprinkler, and a bird under the shower
    const { tint, look } = kit;
    puddle(pen, kit.water, 0, 0.04, 0.4, 0.12);
    for (const side of [-1, 1]) for (const k of [0, 1, 2]) spray(pen, kit.water, 0, -0.36, -Math.PI / 2 + side * (0.3 + k * 0.34), 0.42 + k * 0.05, 0.12, 0.9);
    pen.limb(look.ink, [[0, 0], [0, -0.3]], [0.022, 0.02]);
    for (const side of [-1, 1]) pen.limb(look.ink, [[0, -0.12], [side * 0.12, 0.02]], [0.014, 0.012]);
    pen.box(nozzleColor(kit), -0.14, -0.37, 0.28, 0.07, 0.03);
    pen.ball(tint(45, 0.72), 0, -0.38, 0.045, 0.045);
    drawDuck(pen, 0.26, 0.06, 0.34, distinct(kit.lawn, [tint(45, 0.76), look.pale], 80), tint(20, 0.56));
    pen.blob(look.pale, [[0.24, -0.16], [0.28, -0.28], [0.38, -0.27], [0.43, -0.15], [0.33, -0.12]], 0.014);
    for (const x of [0.29, 0.35, 0.39]) pen.disc(tint(350, 0.6), x, -0.2, 0.012);
  } },
  { way: [[-0.5, 0.16], [-0.2, 0.2], [0.1, 0.1], [0.12, -0.06], [-0.1, -0.1], [-0.08, -0.3], [0.1, -0.42], [0.06, -0.6]], draw: (pen, kit) => { // The hose dances to a flute
    const { tint, look } = kit;
    const tone = nozzleColor(kit);
    pen.at(0.05, -0.64, 1.15, (p) => {
      drawNozzle(p, 3, tone);
      for (const side of [-1, 1]) {
        p.ball(look.pale, 0.08, side * 0.034, 0.024, 0.024, 0, 0.012);
        p.disc(look.ink, 0.085, side * 0.034, 0.01);
      }
    }, -1.35);
    spray(pen, kit.water, 0.1, -0.88, -1.4, 0.3, 0.9, 0.7);
    pen.at(0.4, 0.06, 0.8, (p) => {
      soft(p, 0, 0.2);
      drawGnome(p, kit, 'closed', [[-0.14, -0.27], [-0.2, -0.21]], 0.2);
      p.limb(tint(45, 0.72), [[-0.03, -0.35], [-0.32, -0.16]], [0.018, 0.026]);
    });
    for (const [x, y] of [[0.24, -0.3], [0.3, -0.56]]) {
      pen.disc(look.ink, x, y, 0.024, 0.018, -0.4);
      pen.curve(look.ink, 0.012, [[x + 0.022, y - 0.004], [x + 0.022, y - 0.09], [x + 0.06, y - 0.07]]);
    }
  } },
  { way: [[-0.5, 0.06], [-0.34, 0.16], [-0.1, 0.18], [0.0, 0.04], [-0.14, -0.1], [-0.12, -0.34], [0.06, -0.44]], draw: (pen, kit) => { // A bath in the garden
    const { tint, look } = kit;
    const tub = lerpColor(look.pale, '#ffffff', 0.2);
    const wear: Wear = { ...wearOf(look, kit.rand, tub), child: false };
    soft(pen, 0.24, 0.36, 0.08);
    pen.at(0.3, -0.42, 0.115, (h) => drawHead(h, wear, -0.4, false, 'laugh', (c) => {
      c.blob(tint(212, 0.6), [[-1.0, -0.4], [-1.05, -1.0], [0, -1.5], [1.05, -1.0], [1.0, -0.4], [0, -0.6]]);
      for (const x of [-0.5, 0, 0.5]) c.disc(look.pale, x, -0.94, 0.12);
    }), 0, false, 0.12);
    pen.limb(wear.skin, [[0.42, -0.28], [0.56, -0.42], [0.54, -0.58]], [0.03, 0.027, 0.024]);
    pen.ball(wear.skin, 0.54, -0.6, 0.032);
    for (const [x, r] of [[0.06, 0.06], [0.16, 0.08], [0.28, 0.07], [0.4, 0.085], [0.5, 0.06]]) pen.ball(look.pale, x, -0.29, r, r * 0.9, 0, 0.012);
    pen.form(tub, (c) => {
      c.moveTo(-0.12, -0.28);
      c.lineTo(0.64, -0.28);
      c.quadraticCurveTo(0.6, -0.04, 0.44, -0.03);
      c.lineTo(0.06, -0.03);
      c.quadraticCurveTo(-0.08, -0.04, -0.12, -0.28);
    });
    pen.box(tub, -0.16, -0.31, 0.84, 0.05, 0.025);
    for (const x of [0.06, 0.44]) pen.ball(tint(45, 0.7), x, -0.02, 0.04, 0.03);
    pen.at(0.02, -0.42, 1, (p) => drawNozzle(p, nozzleOf(kit), nozzleColor(kit)), 0.1);
    spray(pen, kit.water, 0.2, -0.44, 0.5, 0.16, 0.7, 0.3);
  } },
  { way: [[-0.5, 0.1], [-0.24, 0.18], [0.02, 0.2], [0.14, 0.06], [-0.04, -0.06], [-0.2, -0.24], [-0.06, -0.44], [0.12, -0.44]], draw: (pen, kit) => { // A gnome rides on the wild end
    const { look } = kit;
    pen.at(0.16, -0.44, 1.3, (p) => drawNozzle(p, nozzleOf(kit, 1), nozzleColor(kit)), -0.12);
    spray(pen, kit.water, 0.46, -0.48, -0.2, 0.42, 0.8);
    pen.at(-0.04, -0.36, 0.72, (p) => drawGnome(p, kit, 'smile', [[0.2, -0.3], [-0.2, -0.58]], -0.3), 0.08);
    for (const [x, y] of [[-0.36, -0.5], [-0.4, -0.36], [-0.34, -0.22]]) pen.curve(look.pale, 0.018, [[x, y], [x + 0.07, y - 0.02], [x + 0.14, y]]);
  } },
  { way: [[-0.5, 0.12], [-0.3, 0.02], [-0.32, -0.3], [-0.18, -0.56], [0.0, -0.66]], draw: (pen, kit) => { // Hedgehogs under the shower
    const { tint, look } = kit;
    pen.limb(tint(25, 0.36), [[-0.2, 0.04], [-0.22, -0.76]], [0.026, 0.024]);
    pen.limb(tint(25, 0.3), [[-0.26, -0.6], [-0.14, -0.62]], [0.016, 0.016], 0.01);
    pen.at(0.02, -0.67, 1.1, (p) => drawNozzle(p, 1, nozzleColor(kit)), 0.85);
    spray(pen, kit.water, 0.18, -0.48, 1.1, 0.36, 0.8, 0.2);
    puddle(pen, kit.water, 0.26, 0.03, 0.32, 0.09);
    for (const [x, size, mirror] of [[0.12, 1, false], [0.44, 0.78, true]] as const) pen.at(x, 0.02, size, (p) => {
      const spikes = tint(25, 0.28);
      const points: Dot[] = [];
      for (let i = 0; i <= 18; i++) points.push(polar(i % 2 ? 0.13 : 0.18, Math.PI * (1 + i / 18), 0, -0.07));
      p.poly(spikes, [...points, [0.12, 0], [-0.12, 0]]);
      p.blob(look.skins[0], [[0.06, -0.13], [0.15, -0.12], [0.24, -0.05], [0.14, 0], [0.04, 0]]);
      p.disc(look.ink, 0.24, -0.055, 0.016);
      p.arc(look.ink, 0.012, 0.135, -0.08, 0.018, 0.2, Math.PI - 0.2);
      for (const u of [-0.08, 0.06]) p.ball(look.skins[0], u, 0.005, 0.03, 0.02);
    }, 0, mirror);
  } },
  { way: [[-0.5, 0.1], [-0.3, 0.2], [0.0, 0.22], [0.2, 0.1], [0.0, 0.0], [-0.24, -0.02], [-0.3, -0.18]], draw: (pen, kit) => { // Washing that will never be dry
    const { tint, look, own } = kit;
    for (const x of [-0.44, 0.5]) pen.limb(tint(25, 0.36), [[x, 0.02], [x, -0.76]], [0.02, 0.018]);
    pen.curve(look.ink, 0.014, [[-0.44, -0.74], [0.03, -0.67], [0.5, -0.74]]);
    for (const k of [0, 1, 2]) {
      const [x, y] = [-0.26 + k * 0.29, -0.69 + (k === 1 ? 0.015 : 0)];
      const cloth = distinct(kit.lawn, [pick(look.brights, (own[1] + k * 0.31) % 1), look.pale], 90);
      if (k === 0) pen.poly(cloth, [[x - 0.12, y], [x + 0.12, y], [x + 0.13, y + 0.26], [x + 0.02, y + 0.26], [x, y + 0.1], [x - 0.02, y + 0.26], [x - 0.13, y + 0.26]]);
      if (k === 1) {
        pen.poly(cloth, [[x - 0.07, y], [x + 0.07, y], [x + 0.17, y + 0.08], [x + 0.12, y + 0.16], [x + 0.08, y + 0.12], [x + 0.08, y + 0.32], [x - 0.08, y + 0.32], [x - 0.08, y + 0.12], [x - 0.12, y + 0.16], [x - 0.17, y + 0.08]]);
        for (const dy of [0.17, 0.25]) pen.line(light(look, cloth, 0.55), 0.024, [x - 0.07, y + dy], [x + 0.07, y + dy]);
      }
      if (k === 2) for (const dx of [-0.06, 0.06]) pen.poly(cloth, [[x + dx - 0.035, y], [x + dx + 0.035, y], [x + dx + 0.035, y + 0.2], [x + dx + 0.09, y + 0.26], [x + dx + 0.02, y + 0.29], [x + dx - 0.035, y + 0.22]]);
      for (const dx of [-0.07, 0.07]) pen.flat(tint(45, 0.74), x + dx - 0.01, y - 0.03, 0.02, 0.06);
      drop(pen, kit.water, x + 0.02, y + 0.42, 0.02);
    }
    pen.at(-0.3, -0.2, 1, (p) => drawNozzle(p, nozzleOf(kit, 3), nozzleColor(kit)), -1.0);
    spray(pen, kit.water, -0.18, -0.38, -0.75, 0.42, 0.9, 0.5);
    puddle(pen, kit.water, 0.12, 0.0, 0.26, 0.07);
  } },
];

/** A tap on a post. The hose starts at its mouth, 0.12 to the right and 0.4 above the ground. */
const TAP: Dot = [0.14, -0.3];
const drawTap: Scene = (pen, kit) => {
  const { tint, look, own } = kit;
  const wood = distinct(kit.lawn, [tint(25, 0.36), look.pale], 60);
  const brass = tint(45, 0.7);
  soft(pen, 0, 0.13);
  const kind = Math.floor(own[7] * 3);
  if (kind === 0) { // Wooden post
    pen.box(wood, -0.07, -0.58, 0.14, 0.58, 0.015);
    pen.poly(light(look, wood, 0.3), [[-0.1, -0.58], [0, -0.65], [0.1, -0.58]]);
    for (const y of [-0.5, -0.24, -0.1]) pen.line(deep(look, wood, 0.35), 0.01, [-0.04, y], [0.03, y - 0.01]);
  } else if (kind === 1) { // Bricks
    const brick = distinct(kit.lawn, [tint(15, 0.48), look.pale], 80);
    pen.box(light(look, brick, 0.5), -0.11, -0.56, 0.22, 0.56, 0.01);
    for (let k = 0; k < 6; k++) for (const x of k % 2 ? [-0.1, 0.005] : [-0.1, -0.045, 0.06]) pen.flat(brick, x, -0.545 + k * 0.09, k % 2 ? 0.095 : x === -0.1 ? 0.045 : x < 0 ? 0.095 : 0.04, 0.076, 0.008);
    pen.box(light(look, brick, 0.7), -0.14, -0.61, 0.28, 0.06, 0.012);
  } else { // Rain barrel
    pen.blob(wood, [[-0.13, -0.56], [0.13, -0.56], [0.18, -0.28], [0.13, 0], [-0.13, 0], [-0.18, -0.28]]);
    for (const x of [-0.07, 0, 0.07]) pen.curve(deep(look, wood, 0.35), 0.01, [[x * 0.8, -0.54], [x * 1.3, -0.28], [x * 0.8, -0.02]]);
    for (const y of [-0.46, -0.12]) pen.curve(lerpColor(look.ink, look.pale, 0.3), 0.03, [[-0.155, y], [0, y + 0.025], [0.155, y]]);
    pen.ball(kit.water, 0, -0.56, 0.13, 0.034);
  }
  pen.limb(brass, [[0, -0.44], [0.1, -0.44], [0.14, -0.4], [0.14, -0.32]], [0.032, 0.034, 0.034, 0.03]);
  pen.limb(brass, [[0.08, -0.46], [0.08, -0.53]], [0.012, 0.012]);
  for (let i = 0; i < 4; i++) pen.ball(tint(4, 0.5), ...polar(0.036, i * 1.571 + 0.4, 0.08, -0.55), 0.03, 0.024, 0, 0.012);
  loop(pen, kit, [TAP, [0.14, -0.24]], 'butt');
  pen.box(brass, 0.085, -0.31, 0.11, 0.05, 0.012, 0.014);
  const extra = Math.floor(own[5] * 5);
  if (extra === 0) drawDuck(pen, -0.02, -0.64, 0.2, distinct(kit.lawn, [tint(4, 0.52), look.pale], 80), tint(45, 0.72));
  if (extra === 1) {
    pen.poly(lerpColor(look.pale, look.ink, 0.3), [[-0.38, -0.2], [-0.16, -0.2], [-0.19, 0.02], [-0.35, 0.02]]);
    pen.ball(kit.water, -0.27, -0.2, 0.11, 0.03);
    pen.arc(look.ink, 0.012, -0.27, -0.2, 0.11, 3.3, 6.1);
  }
  if (extra === 2) drawCat(pen, distinct(kit.lawn, [tint(30, 0.6), look.ink, look.pale], 80), -0.28, 0.02, 0.34, 'smile');
  if (extra === 3) boots(pen, distinct(kit.lawn, [tint(45, 0.74), look.pale], 90), -0.28, 0.02, 0.6);
  if (extra === 4) for (const k of [0, 1, 2]) drawFlower(pen, k, -0.16 - k * 0.09, 0.02, 0.28 - k * 0.04, distinct(kit.lawn, [pick(look.brights, (own[2] + k * 0.3) % 1), look.pale], 80), tint(140, 0.36), -0.2);
  // A leak where the hose sits on the tap
  if (own[6] < 0.6) spray(pen, kit.water, 0.2, -0.29, -0.3, 0.16, 0.9, 0.5);
};

// scheme-mode: semantic — a green lawn, strong hoses, blue water
export const gardenHoseTangles: PatternGenerator = {
  name: 'garden-hose-tangles',
  displayName: 'Garden Hose Tangles',
  description:
    'Garden hoses tie themselves into knots on the lawn, around gnomes, sunflowers, a dog, a flamingo and a gardener who has lost the end. They leak, dance to a flute and fill a bath, and a small rainbow stands over the best knot.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hoseWidth = getParam(options, paramDefs, 'hoseWidth');
    const tangle = getParam(options, paramDefs, 'tangle');
    const garden = getParam(options, paramDefs, 'garden');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.33, 112);
    const [slideX, slideY, firstScene, firstEnd, firstKnot, hueRoll, mow] = rolls(forkRand(rand), 7);
    const hoseAt = forkPlaces(rand);
    const placeAt = forkPlaces(rand);
    const lawnAt = forkPlaces(rand);
    const braidAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const tint = (hue: number, level: number) => near(look, hue, level);
    const seen = pictureTest({ width, height }, { unit });

    // ── The lawn, mown in stripes
    const lawn = look.single ? (night ? toned(look, bg, 0.16) : lerpColor(bg, ink, 0.2)) : toned(look, nearestHue(look.brights, 140), night ? 0.24 : pick([0.66, 0.7, 0.74], hueRoll));
    pen.flat(lawn, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const reach = Math.hypot(halfX, halfY);
    ctx.save();
    ctx.rotate(mix(-0.5, 0.5, mow));
    const band = night ? lerpColor(lawn, pale, 0.07) : lerpColor(lawn, pale, 0.2);
    for (let k = Math.floor(-reach / 0.84); k * 0.84 < reach; k++) pen.flat(band, k * 0.84, -reach, 0.42, reach * 2);
    ctx.restore();

    const [across, down] = [1.22, 0.96];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    const [c0, c1] = [Math.floor((-halfX - offX) / across) - 1, Math.ceil((halfX - offX) / across) + 1];
    const [r0, r1] = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY) / down) + 1];
    /** Every second column sits half a step lower */
    const spot = (col: number, row: number): Dot => {
      const [jx, jy] = rolls(placeAt(col, row), 2);
      return [offX + (col + (jx - 0.5) * 0.16) * across, offY + (row + (wrap(col, 2) ? 0.5 : 0) + (jy - 0.5) * 0.12) * down];
    };

    // ── Grass, daisies and what else grows here
    const blade = night ? lerpColor(lawn, pale, 0.2) : deep(look, lawn, 0.26);
    const petals = [pale, tint(45, 0.78), tint(350, 0.7)];
    const step = 0.26;
    for (let j = Math.floor(-halfY / step) - 1; j * step < halfY + step; j++) for (let i = Math.floor(-halfX / step) - 1; i * step < halfX + step; i++) {
      const [a, b, kind, tone, size] = rolls(lawnAt(i, j), 5);
      const [x, y] = [(i + a) * step, (j + b) * step];
      if (kind < 0.42) for (const k of [-1, 0, 1]) pen.curve(blade, 0.013, [[x + k * 0.012, y], [x + k * 0.022, y - 0.03 - size * 0.02], [x + k * 0.042, y - 0.05 - size * 0.03]]);
      else if (kind < 0.42 + garden * 0.34) {
        const flower = distinct(lawn, [pick(petals, tone), pale, ink], 70);
        for (let k = 0; k < 5; k++) pen.disc(flower, ...polar(0.018, k * 1.257 + size, x, y), 0.013);
        pen.disc(flower === petals[1] ? pale : petals[1], x, y, 0.01);
      }
    }

    // ── Hoses: two of them braid through every pair of rows, tap, knot, scene and nozzle in turn
    const LONG = 4;
    const thick = 0.098 * hoseWidth;
    const colors: string[] = [];
    for (const color of look.single ? [look.brights[1], pale, ink] : [tint(4, 0.52), tint(45, 0.72), tint(212, 0.42), tint(285, 0.52), pale, tint(25, 0.6), ...look.brights]) {
      if (contrastRatio(color, lawn) > 1.18 && [lawn, ...colors].every((other) => distinct(other, [color], 70) === color)) colors.push(color);
    }
    if (colors.length < 2) colors.push(contrastingColor(lawn, [pale, ink]));
    interface Cell {
      at: Dot;
      role: number;
      serial: number;
      style: Style;
      mirror: boolean;
      hose: Hose;
      wrapped: Wrapped;
      ending: Ending;
      own: number[];
      col: number;
      row: number;
    }
    const cells: Cell[] = [];
    const hoses: Hose[] = [];
    const [p0, p1] = [Math.floor(r0 / 2), Math.ceil(r1 / 2)];
    for (let pair = p0; pair <= p1; pair++) for (const half of [0, 1]) {
      const strand = pair * 2 + half;
      const [shift, way] = rolls(hoseAt(strand), 2);
      const first = Math.floor(shift * LONG);
      for (let chain = Math.floor((c0 - first) / LONG); chain * LONG + first <= c1; chain++) {
        const start = chain * LONG + first;
        const own = rolls(hoseAt(strand, chain), 6);
        const forward = wrap(chain + Math.floor(way * 4) + (own[0] < 0.4 ? 1 : 0), 2) === 0;
        const color = colors[wrap(chain + strand * 2 + Math.floor(hueRoll * 7), colors.length)];
        const style: Style = { color, stripe: distinct(color, [pick([tint(45, 0.76), pale, tint(140, 0.4), tint(4, 0.52)], own[1]), pale, ink], 100), width: thick };
        const hose: Hose = { ...style, points: [], luck: [own[4], own[5]] };
        const track: Dot[] = [];
        for (let k = 0; k < LONG; k++) {
          const col = start + (forward ? k : LONG - 1 - k);
          const flip = rolls(braidAt(col, pair), 1)[0] < 0.5 ? 1 : 0;
          const row = pair * 2 + (flip ^ half);
          const at = spot(col, row);
          const mine = rolls(placeAt(col, row, 1), 12);
          const serial = wrap(col * 3 + row * 5, 5040);
          const cell: Cell = {
            at, role: k, style, mirror: !forward, hose, own: mine, col, row, serial,
            wrapped: WRAPPED[(wrap(col + row * 4, 5040) + Math.floor(firstScene * WRAPPED.length)) % WRAPPED.length],
            ending: ENDINGS[(wrap(col + row * 3, 5040) + Math.floor(firstEnd * ENDINGS.length)) % ENDINGS.length],
          };
          cells.push(cell);
          const side = forward ? 1 : -1;
          const put = (points: readonly Dot[], size: number, turn: number, dx = 0, dy = 0) => {
            const [cos, sin] = [Math.cos(turn) * size, Math.sin(turn) * size];
            for (const [x, y] of points) track.push([at[0] + (x * cos - y * sin + dx) * side, at[1] + x * sin + y * cos + dy]);
          };
          const knot = KNOTS[(serial + Math.floor(firstKnot * KNOTS.length)) % KNOTS.length];
          // A looser garden has open curls instead of knots
          const tight = mine[2] < tangle;
          const curl = tight ? knot : curveOf(12, 0.5, 1.5 + (mine[3] < tangle ? 1 : 0), (a) => [Math.cos(a) * 0.3 + (a / TAU - 1) * 0.16, Math.sin(a) * 0.26]);
          if (k === 0) {
            const post: Dot = [-0.34, 0.06];
            track.push([at[0] + (post[0] + TAP[0]) * side, at[1] + post[1] + TAP[1]], [at[0] + (post[0] + TAP[0]) * side, at[1] + post[1] - 0.12], [at[0] + (post[0] + 0.1) * side, at[1] + post[1] + 0.1]);
            put(curl, 0.72, (mine[4] - 0.5) * 0.8, 0.2, 0.04);
          } else if (k === 1) put(curl, mix(1.0, 1.16, mine[5]), (mine[4] - 0.5) * 1.2);
          else if (k === 2) {
            const [rx, ry] = cell.wrapped.ring;
            const turns = cell.wrapped.turns - (mine[2] < 0.4 + tangle ? 0 : 1);
            put(curveOf(8 + turns * 10, 0.5, 1.5 + turns, (a) => [Math.cos(a) * (rx + (a / TAU - 1) * 0.045), Math.sin(a) * (ry + (a / TAU - 1) * 0.03)]).slice(0, -3), 1, 0, 0, 0.26);
          } else put(cell.ending.way, 1, 0, 0, 0.26);
          // On the way to the next place it swings out
          if (k < 2) {
            const swing = (mine[7] < 0.5 ? -1 : 1) * mix(0.1, 0.36, mine[8]) * (mine[6] < tangle ? 1 : 0.5);
            track.push([at[0] + across * 0.5 * side, at[1] + swing], [at[0] + across * 0.62 * side, at[1] - swing * 0.5]);
          }
        }
        hose.points = evenly(track, STEP);
        hoses.push(hose);
      }
    }

    const shade = withAlpha(ink, night ? 0.5 : 0.28);
    const water = look.single ? lerpColor(lawn, pale, night ? 0.5 : 0.7) : distinct(lawn, [tint(205, 0.72), tint(205, 0.86), pale], 60);
    const shown = cells.filter(({ at }) => seen(at[0], at[1], 0.95));
    // Puddles below, then the hoses
    for (const { at, role, own } of shown) if (role === 1 && own[9] < 0.42) puddle(pen, water, at[0] + (own[10] - 0.5) * 0.4, at[1] + 0.1, 0.34 + own[11] * 0.12, 0.17);
    drawHoses(pen, hoses, (x, y) => seen(x, y, 0.3), shade);

    // ── Everything that stands on the lawn, from the back to the front
    shown.sort((a, b) => a.at[1] - b.at[1]);
    const best = shown.filter(({ role }) => role === 1).sort((a, b) => Math.hypot(a.at[0] + 0.3, a.at[1] - 0.1) - Math.hypot(b.at[0] + 0.3, b.at[1] - 0.1))[0];
    for (const cell of shown) {
      const { at, role, own, style, mirror, serial } = cell;
      const kit: Kit = { ...style, look, own, tint, lawn, water, rand: placeAt(cell.col, cell.row, 2) };
      if (role === 0) pen.at(at[0] + (mirror ? 0.34 : -0.34), at[1] + 0.06, 1, (p) => drawTap(p, kit), 0, mirror);
      if (role === 2) {
        if (own[2] <= 0.25 + garden || serial % 3 === 0) pen.at(at[0], at[1] + 0.26, 1, (p) => {
          const { bands = [], draw } = cell.wrapped;
          drawBands(p, kit, bands, -1);
          draw(p, kit);
          drawBands(p, kit, bands, 1);
        }, 0, own[3] < 0.5);
        else for (const k of [0, 1, 2]) drawFlower(pen, (serial + k) % 5, at[0] - 0.12 + k * 0.12, at[1] + 0.27, 0.34 - Math.abs(k - 1) * 0.08, distinct(lawn, [pick(look.brights, (own[1] + k * 0.3) % 1), pale], 80), tint(140, 0.36), (k - 1) * 0.3);
      }
      if (role === 3) pen.at(at[0], at[1] + 0.26, 1, (p) => cell.ending.draw(p, kit), 0, mirror);
      if (role !== 1) continue;
      // Little things beside the knots
      if (cell === best || (serial % 11 === 0 && Math.abs(at[0] - best.at[0]) > 3)) {
        const [x, y] = [at[0], at[1] + 0.34];
        const bow = look.single ? [pale, ink, look.brights[0], pale] : [tint(4, 0.56), tint(28, 0.64), tint(45, 0.78), tint(140, 0.56), tint(212, 0.5), tint(285, 0.54)];
        ctx.save();
        ctx.globalAlpha = 0.9;
        for (const [k, color] of bow.entries()) pen.arc(color, 0.05, x, y, 0.72 - k * 0.046, Math.PI * 1.04, Math.PI * 1.96);
        ctx.restore();
        for (const side of [-1, 1]) for (const [dx, dy, r] of [[-0.09, 0, 0.08], [0, -0.05, 0.1], [0.1, 0, 0.08]]) pen.disc(pale, x + side * 0.6 + dx, y - 0.02 + dy, r);
      } else if (own[9] < garden * 0.7) {
        const kind = serial % 4;
        const [x, y] = [at[0] + (own[10] < 0.5 ? -0.5 : 0.5), at[1] + 0.34];
        if (kind === 0) for (const k of [0, 1]) boots(pen, distinct(lawn, [tint(45, 0.74), tint(4, 0.52), pale], 90), x + k * 0.11, y + k * 0.03, 0.46, k ? 0 : -0.1);
        if (kind === 1) drawDuck(pen, x, y, 0.3, distinct(lawn, [tint(45, 0.76), pale], 80), tint(20, 0.56));
        if (kind === 2) for (const k of [0, 1, 2]) drawFlower(pen, (serial >> 2) % 5, x + (k - 1) * 0.1, y, 0.3 - Math.abs(k - 1) * 0.07, distinct(lawn, [pick(look.brights, own[1]), pale], 80), tint(140, 0.36), (k - 1) * 0.3);
        if (kind === 3) pen.at(x, y, 1, (p) => { // Watering can, out of work
          const tin = distinct(lawn, [tint(212, 0.5), lerpColor(pale, ink, 0.3)], 80);
          p.limb(tin, [[0.08, -0.1], [0.2, -0.2]], [0.016, 0.012], 0.014);
          p.ball(tin, 0.21, -0.215, 0.036, 0.022, 0.8, 0.014);
          p.arc(deep(look, tin, 0.5), 0.02, -0.03, -0.18, 0.09, 2.4, 6.0);
          p.box(tin, -0.11, -0.19, 0.2, 0.19, 0.02, 0.016);
          p.flat(light(look, tin, 0.4), -0.08, -0.16, 0.03, 0.13, 0.01);
        });
      }
    }

    // Leaks: small fountains from the middle of a hose
    for (const { points, luck: [where, more] } of hoses) {
      const point = points[Math.floor(mix(0.3, 0.62, where) * points.length)];
      if (more < 0.62 && seen(point[0], point[1], 0.3)) spray(pen, water, point[0], point[1] - thick * 0.2, -Math.PI / 2 + (where - 0.45) * 2, 0.28, 0.7, 0.75);
    }
    ctx.restore();
  },
};
