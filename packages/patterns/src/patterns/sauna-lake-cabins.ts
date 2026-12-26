import { type ParamDef, type PatternGenerator, type PatternOptions, contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cabinSize', label: 'Cabin Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'steam', label: 'Steam', min: 0.1, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'bathers', label: 'Bathers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

interface Colors {
  red: string;
  orange: string;
  yellow: string;
  green: string;
  blue: string;
  white: string;
  dark: string;
  glow: string;
  bark: string;
  plank: string;
  plankDark: string;
  steel: string;
  leaves: readonly string[];
  vapor: string;
}

// ── Knitted towels. Invented motifs in rows, `k` chooses the order. The area is 0.4 wide and 0.42 high. ─────────

type Row = (p: Pen, a: string, b: string, y: number) => void;
const STITCH = [-4, -3, -2, -1, 0, 1, 2, 3, 4] as const;
const ROWS: readonly Row[] = [
  (p, a, _b, y) => p.line(a, 0.02, ...STITCH.map((i): Dot => [i * 0.045, y + (i % 2 ? 0.02 : -0.02)])),
  (p, a, b, y) => { for (const i of STITCH) p.facet(i % 2 ? a : b, [i * 0.05, y - 0.03], [i * 0.05 + 0.025, y], [i * 0.05, y + 0.03], [i * 0.05 - 0.025, y]); },
  (p, a, b, y) => { for (const i of STITCH) { p.flat(a, i * 0.07 - 0.008, y - 0.03, 0.016, 0.06); p.flat(a, i * 0.07 - 0.026, y - 0.008, 0.052, 0.016); p.flat(b, i * 0.07 - 0.008, y - 0.008, 0.016, 0.016); } },
  (p, a, b, y) => { p.flat(a, -0.25, y - 0.022, 0.5, 0.044); for (const i of STITCH) p.flat(b, i * 0.045 - 0.009, y - 0.009, 0.018, 0.018); },
  (p, a, b, y) => { for (const i of STITCH) { p.facet(a, [i * 0.06 - 0.03, y + 0.03], [i * 0.06 + 0.03, y + 0.03], [i * 0.06, y - 0.03]); p.flat(b, i * 0.06 - 0.006, y + 0.012, 0.012, 0.012); } },
];
function knit(p: Pen, k: number, a: string, b: string) {
  for (let i = 0; i < 5; i++) ROWS[(k * (i % 2 ? 3 : 1) + i * 2) % ROWS.length](p, i % 2 ? b : a, i % 2 ? a : b, 0.035 + i * 0.087);
}

interface Cloth {
  base: string;
  a: string;
  b: string;
  kind: number;
}

// ── A log cabin with a carved gable. The middle of its foot is the origin, it is 1.1 wide. ─────────

interface Cabin {
  wall: string;
  dark: string;
  trim: string;
  roof: string;
  kind: number;
}

function cabin(p: Pen, c: Colors, { wall, dark, trim, roof, kind }: Cabin, open = false) {
  // Chimney of field stones
  p.box(c.steel, 0.2, -1.28, 0.15, 0.5, 0.02);
  for (const [x, y] of [[0.24, -1.2], [0.3, -1.12], [0.24, -1.04], [0.3, -0.96]]) p.disc(deep(p.look, c.steel, 0.24), x, y, 0.028, 0.02);
  p.box(dark, 0.18, -1.31, 0.19, 0.05, 0.015);
  const house: readonly Dot[] = [[-0.45, 0], [-0.45, -0.62], [0, -1.08], [0.45, -0.62], [0.45, 0]];
  p.poly(wall, house);
  p.clip((g) => { for (const spot of house) g.lineTo(...spot); g.closePath(); }, () => {
    for (let k = 0; k < 11; k++) { p.line(dark, 0.014, [-0.46, -k * 0.1], [0.46, -k * 0.1]); p.line(lerpColor(wall, p.look.pale, 0.2), 0.016, [-0.46, -k * 0.1 - 0.066], [0.46, -k * 0.1 - 0.066]); }
  });
  for (const side of [-1, 1]) for (let k = 0; k < 6; k++) { p.ball(c.plank, side * 0.45, -0.052 - k * 0.1, 0.048, 0.046, 0, 0.012); p.arc(dark, 0.01, side * 0.45, -0.052 - k * 0.1, 0.022, 0, TAU); }
  // Roof edge: a carved board that ends in two heads above the gable
  for (const side of [-1, 1]) {
    p.poly(roof, [[0, -1.27], [side * 0.66, -0.6], [side * 0.58, -0.52], [0, -1.12]]);
    p.poly(trim, [[0, -1.13], [side * 0.59, -0.53], [side * 0.55, -0.47], [0, -1.03]]);
    for (let k = 0; k < 8; k++) { const [x, y] = between([side * 0.05, -1.03], [side * 0.55, -0.52], k / 7); if (kind % 2) p.disc(trim, x, y + 0.03, 0.034); else p.facet(trim, [x - 0.036, y - side * 0.03], [x + 0.036, y + side * 0.03], [x, y + 0.075]); p.disc(dark, x, y - 0.012, 0.011); }
    if (kind % 3 === 0) p.limb(trim, [[0, -1.1], [side * 0.1, -1.27], [side * 0.2, -1.36], [side * 0.29, -1.32]], [0.03, 0.034, 0.034, 0.012], 0.014);
    else if (kind % 3 === 1) p.limb(trim, [[0, -1.1], [side * 0.07, -1.24], [side * 0.05, -1.36], [side * 0.14, -1.4], [side * 0.17, -1.33]], [0.03, 0.03, 0.026, 0.022, 0.01], 0.014);
    else p.poly(trim, [[side * -0.02, -1.12], [side * 0.05, -1.14], [side * 0.17, -1.37], [side * 0.08, -1.35]]);
    // Moss, flowers or rime on the roof
    for (let k = 0; k < 6; k++) { const [x, y] = between([side * 0.05, -1.235], [side * 0.62, -0.655], (k + 0.4) / 6); if (kind % 3 === 1) { p.line(roof, 0.018, [x, y], [x + 0.02, y - 0.07]); if (k % 2) p.disc(c.yellow, x + 0.02, y - 0.08, 0.018); } else p.line(lerpColor(roof, p.look.ink, 0.35), 0.014, [x, y + 0.02], [x - side * 0.05, y + 0.1]); }
  }
  // Something carved in the gable
  p.at(0, -0.8, 1, (g) => {
    if (kind % 4 === 0) { for (let k = 0; k < 6; k++) g.disc(trim, ...polar(0.05, k * 1.047), 0.034, 0.017, k * 1.047); }
    else if (kind % 4 === 1) { g.disc(trim, 0, 0, 0.07); g.disc(c.glow, 0, 0, 0.045); g.line(trim, 0.012, [-0.06, 0], [0.06, 0]); g.line(trim, 0.012, [0, -0.06], [0, 0.06]); }
    else if (kind % 4 === 2) { for (const s of [-1, 1]) g.curve(trim, 0.02, [[0, 0.06], [s * 0.08, 0.03], [s * 0.08, -0.05], [s * 0.03, -0.03]]); }
    else g.form(trim, (s) => { s.moveTo(0, 0.08); s.bezierCurveTo(-0.16, -0.04, -0.06, -0.12, 0, -0.03); s.bezierCurveTo(0.06, -0.12, 0.16, -0.04, 0, 0.08); }, 0);
  });
  p.box(trim, -0.21, -0.57, 0.34, 0.57, [0.05, 0.05, 0, 0]);
  p.flat(c.glow, -0.175, -0.535, 0.27, 0.535, [0.03, 0.03, 0, 0]);
  if (open) p.poly(c.plankDark, [[-0.175, -0.535], [-0.35, -0.58], [-0.35, 0.04], [-0.175, 0]]);
  else { p.flat(c.plankDark, -0.175, -0.535, 0.27, 0.535, [0.03, 0.03, 0, 0]); for (const x of [-0.085, 0.005]) p.line(dark, 0.012, [x, -0.52], [x, 0]); p.form(c.glow, (s) => { s.moveTo(-0.04, -0.33); s.bezierCurveTo(-0.16, -0.41, -0.08, -0.48, -0.04, -0.41); s.bezierCurveTo(0, -0.48, 0.08, -0.41, -0.04, -0.33); }, 0.012); p.disc(c.yellow, 0.06, -0.25, 0.016); }
  p.box(trim, 0.2, -0.5, 0.18, 0.2, 0.02);
  p.flat(c.glow, 0.22, -0.48, 0.14, 0.16);
  p.line(trim, 0.014, [0.29, -0.49], [0.29, -0.31]);
  p.line(trim, 0.014, [0.21, -0.4], [0.37, -0.4]);
}
/** A bundle of birch twigs, it hangs or is held by its grip at the origin */
const whisk = (p: Pen, c: Colors) => { p.line(c.bark, 0.022, [0, 0], [0, 0.08]); p.line(c.red, 0.026, [-0.01, 0.055], [0.012, 0.055]); for (let k = 0; k < 9; k++) p.ball(c.leaves[k % 2 ? 3 : 0], ((k % 3) - 1) * 0.036, 0.11 + Math.floor(k / 3) * 0.042, 0.032, 0.02, k * 1.3, 0.008); };
/** One cloud of many balls */
const balls = (spots: readonly (readonly [number, number, number])[]) => (g: Ctx) => { for (const [x, y, r] of spots) { g.moveTo(x + r, y); g.arc(x, y, r, 0, TAU); } };
const puff = (p: Pen, c: Colors, x: number, y: number, s: number, alpha = 0.8) => p.form(withAlpha(c.vapor, alpha), balls(([[0, 0, 0.1], [0.11, -0.05, 0.12], [0.24, -0.02, 0.1], [0.12, 0.05, 0.1]] as const).map(([dx, dy, r]) => [x + dx * s, y + dy * s, r * s] as const)), 0);
const mug = (p: Pen, c: Colors) => { p.arc(c.white, 0.016, 0.035, -0.012, 0.022, -1.5, 1.5); p.box(c.red, -0.03, -0.045, 0.06, 0.07, 0.012, 0.012); p.disc(withAlpha(c.vapor, 0.8), 0, -0.08, 0.018, 0.028); };
const feltHat = (color: string, band: string) => (h: Pen) => { h.form(color, (g) => { g.moveTo(-1.3, -0.3); g.quadraticCurveTo(-0.9, -0.62, -0.78, -0.9); g.quadraticCurveTo(-0.5, -1.75, 0.12, -2.05); g.quadraticCurveTo(0.6, -1.6, 0.78, -0.9); g.quadraticCurveTo(0.9, -0.62, 1.3, -0.3); g.quadraticCurveTo(0, -0.72, -1.3, -0.3); }); h.curve(band, 0.16, [[-0.82, -0.86], [0, -1.04], [0.82, -0.86]]); };
const turban = (color: string, stripe: string) => (h: Pen) => { h.blob(color, [[-1.06, -0.4], [-1.1, -1.0], [-0.4, -1.6], [0.5, -1.55], [1.12, -0.95], [1.06, -0.4], [0, -0.66]]); h.curve(stripe, 0.12, [[-0.9, -0.62], [-0.2, -1.1], [0.5, -1.5]]); h.curve(stripe, 0.12, [[0.0, -0.72], [0.6, -0.98], [1.0, -1.1]]); };

function moose(p: Pen, c: Colors, coat: string, towel: Cloth) {
  const [dark, pale2] = [lerpColor(coat, p.look.ink, 0.3), lerpColor(coat, p.look.pale, 0.42)];
  const legs = (color: string, spots: readonly number[]) => { for (const x of spots) { p.limb(color, [[x, -0.44], [x + 0.015, -0.24], [x - 0.005, -0.05]], [0.06, 0.034, 0.028]); p.box(c.dark, x - 0.04, -0.05, 0.08, 0.05, [0.03, 0.03, 0, 0]); } };
  legs(dark, [-0.24, 0.2]);
  p.blob(coat, [[-0.42, -0.62], [-0.2, -0.78], [0.1, -0.94], [0.34, -0.82], [0.4, -0.5], [0.1, -0.4], [-0.28, -0.42], [-0.44, -0.5]]);
  legs(coat, [-0.33, 0.29]);
  p.ball(coat, -0.44, -0.6, 0.04, 0.07, 0.5);
  // Antlers like open hands
  for (const side of [-1, 1]) {
    p.blob(pale2, side < 0 ? [[0.42, -1.12], [0.22, -1.2], [0.06, -1.36], [0.12, -1.5], [0.22, -1.42], [0.26, -1.56], [0.36, -1.42], [0.44, -1.52], [0.5, -1.34], [0.5, -1.16]] : [[0.54, -1.14], [0.6, -1.32], [0.72, -1.5], [0.8, -1.38], [0.92, -1.46], [0.92, -1.3], [1.02, -1.28], [0.88, -1.16], [0.7, -1.1]]);
  }
  p.limb(coat, [[0.24, -0.72], [0.4, -0.9], [0.5, -1.02]], [0.17, 0.13, 0.12]);
  p.ball(coat, 0.36, -1.08, 0.1, 0.045, 0.4);
  p.blob(coat, [[0.38, -1.12], [0.54, -1.17], [0.68, -1.04], [0.86, -0.92], [0.92, -0.78], [0.8, -0.7], [0.66, -0.76], [0.52, -0.86], [0.4, -0.94]]);
  p.blob(pale2, [[0.76, -0.93], [0.9, -0.88], [0.93, -0.76], [0.8, -0.7], [0.7, -0.77]], 0);
  p.ball(c.white, 0.6, -1.0, 0.036); p.disc(c.dark, 0.61, -0.995, 0.022);
  p.ball(c.dark, 0.87, -0.83, 0.014, 0.02, 0.3, 0);
  p.curve(c.dark, 0.014, [[0.7, -0.76], [0.78, -0.735], [0.87, -0.755]]);
  p.limb(dark, [[0.5, -0.82], [0.5, -0.72], [0.48, -0.64]], [0.03, 0.035, 0.012]);
  // It brought its own towel
  const cover = (g: Ctx) => { g.moveTo(-0.22, -0.78); g.quadraticCurveTo(-0.06, -0.88, 0.1, -0.945); g.quadraticCurveTo(0.16, -0.7, 0.14, -0.5); g.lineTo(-0.2, -0.5); g.closePath(); };
  p.form(towel.base, cover); p.clip(cover, () => p.at(-0.04, -0.93, 1.05, (q) => knit(q, towel.kind, towel.a, towel.b)));
}

// ── Bathers. Everybody wears a towel, a robe or a striped suit. ─────────

interface Guest {
  wear: Wear;
  towel: Cloth;
  mode: number;
  hat: ((h: Pen) => void) | undefined;
}

/** A person 1 high. The towel reaches from the chest to the knee, or `long` below the hip. */
function bather(p: Pen, guest: Guest, change: Partial<Pose>, extra: Extras = {}, long = 0.2) {
  const pose = posed(change);
  const { wear, towel, mode } = guest;
  if (mode) { // Robe or striped suit
    const own: Wear = mode === 1 ? { ...wear, top: towel.base, trim: towel.a, cut: long < 0.1 ? 'trousers' : 'coat', low: towel.base, cloth: 4 } : { ...wear, top: towel.base, trim: towel.a, low: towel.base, cut: 'trousers', cloth: 1 };
    drawPerson(p, own, pose, { hat: guest.hat, ...extra });
    return;
  }
  const bare: Wear = { ...wear, top: wear.skin, low: wear.skin, trim: wear.skin, cut: 'trousers', cloth: 0 };
  drawPerson(p, bare, pose, {
    hat: guest.hat,
    ...extra,
    lap: (q) => {
      const { hip, neck, feet } = pose;
      const sway = ((feet[0][0] + feet[1][0]) / 2 - hip[0]) * 0.4;
      const [w, y0, y1] = [wear.wide * 0.09, neck[1] + 0.085, hip[1] + long];
      const wrapAt = (g: Ctx) => { g.moveTo(neck[0] - w, y0 + 0.01); g.quadraticCurveTo(neck[0], y0 - 0.025, neck[0] + w, y0 + 0.01); g.quadraticCurveTo(hip[0] + w * 1.05, hip[1], hip[0] + w * 1.3 + sway, y1); g.quadraticCurveTo(hip[0] + sway, y1 + 0.025, hip[0] - w * 1.3 + sway, y1); g.quadraticCurveTo(hip[0] - w * 1.05, hip[1], neck[0] - w, y0 + 0.01); };
      q.form(towel.base, wrapAt);
      q.clip(wrapAt, () => q.at((neck[0] + hip[0]) / 2 + sway * 0.5, y0, (y1 - y0) / 0.43, (r) => knit(r, towel.kind, towel.a, towel.b)));
      extra.lap?.(q);
    },
  });
}
const WALK: Partial<Pose> = { hip: [0, -0.47], neck: [0.02, -0.79], feet: [[-0.13, -0.02], [0.13, 0]], face: 1, legs: [-1, -1], arms: [1, 1] };
const SIT: Partial<Pose> = { hip: [0, -0.06], neck: [0, -0.37], hands: [[-0.16, -0.03], [0.16, -0.03]], feet: [[-0.07, 0.24], [0.07, 0.24]], face: 0 };

const SIZE = 0.6;
/** Places a guest */
type Put = (n: number, x: number, y: number, change: Partial<Pose>, extra?: Extras, mirror?: boolean, long?: number) => void;
type Scene = (p: Pen, c: Colors, put: Put, guests: readonly Guest[]) => void;

/** In front of the cabin, whose door is at x = -0.04 */
const SHORE: readonly Scene[] = [
  (p, c, put) => { // Soup is ready
    put(0, -0.5, 0.12, { ...WALK, hands: [[0.17, -0.6], [0.23, -0.6]] }, { mood: 'laugh', lap: (q) => { q.box(c.plank, 0.08, -0.6, 0.26, 0.026, 0.01); q.box(c.dark, 0.11, -0.74, 0.2, 0.14, [0.01, 0.01, 0.05, 0.05]); q.disc(c.orange, 0.21, -0.74, 0.095, 0.022); q.line(c.steel, 0.018, [0.25, -0.74], [0.32, -0.88]); puff(q, c, 0.14, -0.86, 0.6); } });
    put(1, 0.4, 0.12, { face: -1, hands: [[-0.22, -0.62], [0.05, -0.56]] }, { mood: 'open', held: [(q) => { q.form(c.white, (g) => { g.arc(0, 0, 0.055, 0, Math.PI); g.closePath(); }); }, null] });
    p.box(c.plank, 0.14, 0.02, 0.05, 0.12, 0.01); p.box(c.plank, 0.1, 0, 0.13, 0.03, 0.01);
  },
  (p, c, put, guests) => { // Next please
    p.disc(withAlpha(c.dark, 0.18), -0.62, 0.13, 0.42, 0.04);
    p.at(-0.74, 0.13, 0.78, (q) => moose(q, c, p.look.single ? lerpColor(p.look.ink, p.look.pale, 0.44) : lerpColor(near(p.look, 24, 0.36), p.look.ink, 0.12), { ...guests[2].towel, base: c.red, a: c.white, b: c.yellow }));
    put(1, 0.28, 0.12, { face: -1, hands: [[0.1, -0.6], [-0.1, -0.62]], neck: [0.01, -0.79] }, { mood: 'calm' });
  },
  (p, c, put) => { // Cold water for a friend
    p.box(c.plankDark, -0.5, -0.02, 0.24, 0.15, 0.02);
    put(0, -0.38, -0.02, { ...WALK, feet: [[-0.06, 0], [0.07, 0]], legs: [0, 0], hands: [[0.2, -0.98], [0.25, -0.9]], neck: [0.03, -0.79] }, { mood: 'laugh', held: [null, (q) => { q.at(0.03, -0.03, 1, (b) => { b.poly(c.plank, [[-0.08, -0.08], [0.08, -0.08], [0.06, 0.08], [-0.06, 0.08]]); b.line(c.dark, 0.014, [-0.075, -0.03], [0.075, -0.03]); }, 1.9); }] });
    p.blob(c.white, [[-0.16, -0.6], [-0.06, -0.62], [0.06, -0.48], [0.14, -0.3], [0.04, -0.32], [-0.02, -0.44]], 0);
    p.blob(c.blue, [[-0.13, -0.59], [-0.06, -0.59], [0.03, -0.47], [0.1, -0.34], [0.02, -0.38], [-0.04, -0.48]], 0);
    put(1, 0.12, 0.13, { hands: [[-0.2, -0.9], [0.2, -0.9]], feet: [[-0.09, 0], [0.09, 0]] }, { mood: 'open' });
    for (const [x, y] of [[-0.14, -0.3], [0.36, -0.34], [0.32, -0.48], [-0.1, -0.18]]) p.disc(c.white, x, y, 0.018, 0.026);
  },
  (p, c, put) => { // A bench in the evening
    for (const x of [0.1, 0.62]) p.box(c.plankDark, x, -0.08, 0.06, 0.2, 0.01);
    p.box(c.plank, 0.04, -0.13, 0.7, 0.06, 0.02);
    put(0, 0.22, -0.1, { ...SIT, hands: [[-0.1, -0.12], [0.1, -0.22]] }, { mood: 'closed', held: [null, (q) => mug(q, c)] });
    put(1, 0.56, -0.1, { ...SIT, hands: [[-0.1, -0.22], [0.13, -0.04]] }, { mood: 'laugh', held: [(q) => mug(q, c), null] });
    p.at(-0.42, -0.42, 1.1, (q) => whisk(q, c));
  },
  (p, c, put) => { // Quick, before the courage is gone
    for (const [y, l] of [[-0.12, 0.16], [-0.26, 0.22], [-0.38, 0.13]]) p.line(c.white, 0.014, [-0.46 - l, y], [-0.46, y]);
    put(0, -0.16, 0.1, { hip: [0, -0.5], neck: [0.1, -0.8], hands: [[-0.16, -0.68], [0.32, -0.74]], feet: [[-0.3, -0.2], [0.24, -0.08]], legs: [-1, -1], arms: [1, -1], face: 1 }, { mood: 'laugh' });
    put(1, 0.6, 0.12, { face: -1, hands: [[-0.2, -0.86], [0.12, -0.46]] }, { mood: 'open' });
  },
  (p, c, put) => { // Is there still room?
    puff(p, c, -0.24, -0.5, 1.4); puff(p, c, -0.2, -0.2, 1.2, 0.6);
    put(0, -0.02, 0.02, { neck: [0.06, -0.79], hands: [[-0.1, -0.5], [0.24, -0.86]] }, { mood: 'open' });
    put(1, 0.5, 0.13, { face: -1, hands: [[-0.12, -0.6], [0.1, -0.5]] }, { held: [(q) => { q.ball(c.yellow, -0.03, 0, 0.07, 0.045); q.ball(c.yellow, -0.075, -0.05, 0.036); q.disc(c.dark, -0.085, -0.055, 0.008); q.facet(c.orange, [-0.105, -0.055], [-0.145, -0.04], [-0.105, -0.032]); }, null] });
  },
  (p, c, put) => { // Birch twigs are good for the back
    put(0, 0.5, 0.12, { face: 1, hands: [[-0.12, -0.92], [0.13, -0.5]], arms: [-1, 1] }, { mood: 'closed', held: [(q) => q.at(0, 0, 1.3, (t) => whisk(t, c), 0.7), null] });
    for (let k = 0; k < 3; k++) p.ball(c.leaves[k], 0.2 + k * 0.05, -0.2 + k * 0.11, 0.03, 0.018, k);
    p.at(-0.42, -0.42, 1.1, (q) => whisk(q, c));
    p.at(0.13, -0.42, 0.9, (q) => whisk(q, c));
  },
  (p, c, put) => { // More wood, says the stove
    for (let row = 0; row < 3; row++) for (let k = 0; k < 5 - row; k++) { p.ball(c.plank, 0.34 + k * 0.09 + row * 0.045, 0.07 - row * 0.078, 0.046, 0.044, 0, 0.012); p.arc(c.plankDark, 0.01, 0.34 + k * 0.09 + row * 0.045, 0.07 - row * 0.078, 0.02, 0, TAU); }
    put(0, -0.46, 0.12, { ...WALK, hands: [[0.17, -0.58], [0.2, -0.55]] }, { mood: 'smile', lap: (q) => { for (let k = 0; k < 4; k++) q.box(c.plank, 0.06, -0.62 - k * 0.055, 0.24, 0.055, 0.02); } });
  },
];

/** On the jetty, whose front edge is at y = 0 and 0.62 wide */
const JETTY: readonly Scene[] = [
  (_p, _c, put) => { put(2, -0.17, 0.0, SIT, { mood: 'closed' }, false, 0.1); put(3, 0.17, 0.0, { ...SIT, hands: [[-0.1, -0.1], [0.1, -0.1]] }, { mood: 'laugh' }, false, 0.1); },
  (p, c, put) => { put(2, 0.04, -0.08, { hands: [[-0.1, -1.08], [0.1, -1.08]], feet: [[-0.05, 0], [0.05, 0]] }, { mood: 'open' }); p.box(c.white, -0.26, -0.12, 0.14, 0.06, 0.02); p.flat(c.red, -0.26, -0.1, 0.14, 0.018); },
  (p, c, put) => { // The toe says no, the duck says yes
    put(2, -0.08, -0.05, { ...WALK, hip: [0, -0.46], neck: [-0.03, -0.78], feet: [[-0.03, 0], [0.2, 0.12]], hands: [[0.05, -0.62], [0.07, -0.58]] }, { mood: 'sour' });
    for (const x of [-0.27, 0.22]) p.curve(c.white, 0.014, [[x, -0.42], [x + 0.02, -0.38], [x - 0.02, -0.34], [x, -0.3]]);
  },
  (p, c, put) => { put(2, -0.2, 0.0, SIT, { mood: 'smile' }, false, 0.1); p.box(c.plankDark, 0.02, -0.16, 0.12, 0.12, 0.02); p.box(c.plank, 0.0, -0.18, 0.16, 0.03, 0.01); p.disc(withAlpha(c.vapor, 0.8), 0.08, -0.25, 0.03, 0.05); },
  (_p, _c, put) => { put(2, -0.13, -0.06, { hands: [[-0.17, -0.46], [0.15, -0.56]], face: 1 }, { mood: 'laugh' }); put(3, 0.18, -0.03, { hands: [[-0.14, -0.58], [0.14, -0.48]], face: -1 }, { mood: 'closed' }); },
];

const ripple = (p: Pen, c: Colors, x: number, y: number, r: number) => { for (const [s, a] of [[1, 0.9], [1.45, 0.5]]) p.stroke(withAlpha(c.white, a), 0.014, (g) => g.ellipse(x, y, r * s, r * s * 0.24, 0, 0, TAU)); };
const headIn = (p: Pen, c: Colors, guest: Guest, x: number, y: number, mood: Mood, face = 0) => { ripple(p, c, x, y + 0.045, 0.13); p.clip((g) => g.rect(x - 0.3, y - 0.4, 0.6, 0.44), () => { p.box(guest.wear.skin, x - 0.07, y, 0.14, 0.1, 0.04); p.at(x, y - 0.035, 0.066, (h) => drawHead(h, guest.wear, face, false, mood, guest.hat), 0, false, 0.16); }); };
/** In the water before the cabin */
const LAKE: readonly Scene[] = [
  (p, c, _put, guests) => { // Floats like a log, the hat stays on
    const g = guests[4];
    ripple(p, c, 0, 0.03, 0.4);
    p.limb(g.wear.skin, [[0.1, 0.01], [0.3, 0.0]], [0.035, 0.024]); p.ball(g.wear.skin, 0.33, -0.03, 0.022, 0.04);
    p.ball(g.towel.base, 0.0, 0.0, 0.17, 0.07); p.clip((q) => q.ellipse(0, 0, 0.165, 0.065, 0, 0, TAU), () => { for (let k = 0; k < 4; k++) p.line(g.towel.a, 0.022, [-0.12 + k * 0.08, -0.08], [-0.12 + k * 0.08, 0.08]); });
    p.limb(g.wear.skin, [[-0.1, 0.0], [-0.02, -0.05], [0.05, -0.045]], [0.026, 0.024, 0.02]);
    p.at(-0.22, -0.02, 0.075, (h) => drawHead(h, g.wear, 0.4, false, 'closed', g.hat ?? feltHat(c.red, c.white)), -0.5, false, 0.16);
  },
  (p, c, _put, guests) => { headIn(p, c, guests[4], -0.16, 0, 'laugh', 0.6); headIn(p, c, guests[5], 0.2, 0.08, 'open', -0.6); },
  (p, c) => { for (const [x, y, s] of [[-0.24, 0, 1], [0.0, 0.06, 0.7], [0.17, 0.02, 0.7], [0.32, 0.07, 0.7]]) p.at(x, y, s, (d) => { ripple(d, c, 0, 0.03, 0.13); d.blob(c.plank, [[-0.12, -0.05], [-0.02, -0.06], [0.1, -0.02], [0.08, 0.03], [-0.08, 0.03]]); d.ball(c.green, -0.1, -0.11, 0.042); d.disc(c.dark, -0.115, -0.12, 0.009); d.facet(c.yellow, [-0.135, -0.115], [-0.19, -0.1], [-0.135, -0.09]); d.line(c.white, 0.016, [-0.02, -0.02], [0.05, 0.0]); }); },
  (p, c, _put, guests) => { ripple(p, c, 0, 0.05, 0.22); headIn(p, c, guests[4], 0, -0.03, 'smile'); p.form(c.white, (g) => { g.ellipse(0, 0.035, 0.18, 0.06, 0, 0, TAU); g.ellipse(0, 0.015, 0.1, 0.025, 0, 0, TAU, true); }); for (const s of [-1, 1]) { p.disc(c.red, s * 0.145, 0.03, 0.03, 0.028); p.ball(guests[4].wear.skin, s * 0.09, 0.028, 0.024); } },
  (p, c) => { // Somebody was here just now
    ripple(p, c, 0, 0.05, 0.2);
    for (const s of [-1, 1]) { p.blob(c.white, [[s * 0.05, 0.05], [s * 0.1, -0.16], [s * 0.22, -0.28], [s * 0.19, -0.12], [s * 0.17, 0.05]], 0); p.disc(c.white, s * 0.27, -0.32, 0.022, 0.03); p.disc(c.white, s * 0.13, -0.34, 0.018, 0.024); }
    p.blob(c.white, [[-0.07, 0.06], [-0.03, -0.24], [0.02, -0.34], [0.05, -0.2], [0.08, 0.06]], 0);
    p.at(0.3, 0.03, 0.075, (h) => feltHat(c.red, c.white)(h), 0.3, false, 0.16);
  },
  (p, c, _put, guests) => headIn(p, c, guests[5], 0.05, 0, 'closed'),
];

function birch(p: Pen, c: Colors, own: readonly number[]) {
  const lean = (own[0] - 0.5) * 0.24;
  const high = 1.12 + own[1] * 0.24;
  for (const [t, dx, dy] of [[0.45, -0.24, -0.2], [0.55, 0.26, -0.22], [0.72, -0.18, -0.2]]) p.limb(c.white, [[lean * t, -high * t], [lean * t + dx, -high * t + dy]], [0.022, 0.01], 0.014);
  p.limb(c.white, [[0, 0.02], [lean * 0.4, -high * 0.5], [lean, -high]], [0.055, 0.042, 0.016]);
  for (let k = 0; k < 8; k++) { const t = 0.05 + k * 0.105; p.line(c.bark, 0.018, [lean * t + (k % 2 ? 0.0 : -0.035), -high * t], [lean * t + (k % 2 ? 0.035 : 0.005), -high * t - 0.006]); }
  const color = c.leaves[Math.floor(own[2] * 3)];
  p.form(color, balls(Array.from({ length: 17 }, (_, k) => { const [a, far] = [k * 2.4 + own[1] * 6, Math.sqrt((k + 0.3) / 17)]; return [lean + Math.cos(a) * far * 0.33, high * (-0.93 + Math.sin(a) * far * 0.3), 0.105 + ((k * 5) % 4) * 0.012] as const; })), 0.026);
  for (let k = 0; k < 16; k++) { const [x, y] = [lean + Math.sin(k * 2.4) * (0.06 + (k % 5) * 0.07), high * (-0.94 + Math.cos(k * 1.7) * 0.28)]; p.disc(k % 3 ? c.leaves[(Math.floor(own[2] * 3) + 1) % 3] : lerpColor(color, p.look.ink, 0.24), x, y, 0.034, 0.02, k); }
}

export const saunaLakeCabins: PatternGenerator = {
  name: 'sauna-lake-cabins',
  displayName: 'Sauna Lake Cabins',
  description:
    'Small saunas stand around a quiet lake in autumn, with steam from every chimney. People in knitted towels cool down on the jetties, one runs, one floats with a hat on, one brings soup, and a moose waits for a free place.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const steam = getParam(options, paramDefs, 'steam');
    const bathers = getParam(options, paramDefs, 'bathers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.255, 80) * getParam(options, paramDefs, 'cabinSize');
    const [slideX, slideY, first, wave] = rolls(forkRand(rand), 4);
    const guestAt = forkPlaces(rand);
    const treeAt = forkPlaces(rand);
    const lakeAt = forkPlaces(rand);
    const wardrobe = forkRand(rand);

    const tone = (level: number) => lerpColor(ink, pale, level);
    const c: Colors = {
      red: near(look, 6, 0.46),
      orange: near(look, 26, 0.62),
      yellow: near(look, 46, 0.82),
      green: near(look, 150, 0.4),
      blue: near(look, 214, 0.4),
      white: pale,
      dark: tone(0.05),
      glow: single ? tone(0.96) : lerpColor(near(look, 44, 0.86), pale, 0.2),
      bark: tone(0.12),
      plank: single ? tone(0.72) : lerpColor(near(look, 34, 0.7), pale, night ? 0 : 0.16),
      plankDark: single ? tone(0.42) : lerpColor(near(look, 20, 0.46), ink, 0.08),
      steel: single ? tone(0.6) : lerpColor(near(look, 205, 0.6), near(look, 30, 0.6), 0.5),
      leaves: single ? [tone(0.62), tone(0.78), tone(0.5), tone(0.36)] : [near(look, 40, 0.78), near(look, 22, 0.62), near(look, 6, 0.52), near(look, 110, 0.5)],
      vapor: single || night ? lerpColor(pale, ink, night ? 0.16 : 0) : pale,
    };
    const water = single ? tone(night ? 0.12 : 0.78) : night ? near(look, 214, 0.2) : lerpColor(near(look, 200, 0.72), pale, 0.16);
    const land = single ? tone(night ? 0.3 : 0.92) : night ? lerpColor(near(look, 160, 0.3), ink, 0.1) : lerpColor(near(look, 60, 0.8), pale, 0.26);
    const hills = single ? [tone(night ? 0.2 : 0.84), tone(night ? 0.25 : 0.88)] : night ? [near(look, 285, 0.24), near(look, 200, 0.28)] : [lerpColor(near(look, 24, 0.76), pale, 0.36), lerpColor(near(look, 40, 0.82), pale, 0.3)];
    const cabins = (single ? [[0.36, 0.9], [0.56, 0.94], [0.24, 0.8]].map(([a, b]): [string, string, string] => [tone(a), tone(b), tone(a * 0.6)]) : [
      [near(look, 8, 0.42), pale, near(look, 150, 0.36)],
      [lerpColor(near(look, 30, 0.58), ink, 0.1), c.yellow, near(look, 8, 0.36)],
      [near(look, 205, 0.46), pale, lerpColor(near(look, 24, 0.36), ink, 0.15)],
      [near(look, 150, 0.36), c.yellow, near(look, 214, 0.28)],
    ] as [string, string, string][]).map(([wall, trim, roof], kind): Cabin => ({ wall, trim, roof, kind, dark: lerpColor(wall, ink, 0.45) }));
    const cloths = single ? [tone(0.96), tone(0.14), tone(0.62)] : [c.red, c.white, c.blue, c.yellow, c.green, near(look, 330, 0.62), near(look, 205, 0.66)];
    const hatColors = single ? [tone(0.9), tone(0.3)] : [lerpColor(c.white, c.plank, 0.4), c.red, c.green, c.yellow];
    const guests = Array.from({ length: 24 }, (_, k): Guest => {
      const own = wearOf(look, wardrobe, land, cloths);
      const wear: Wear = { ...own, child: k % 8 === 5, beard: k % 8 === 5 ? 0 : k % 4 === 1 ? 1 + (k % 2) : k % 7 === 2 ? 2 : 0, shoe: own.skin, specs: false };
      const base = distinct(wear.skin, [cloths[k % cloths.length], ...cloths], 90);
      const a = distinct(base, [cloths[(k * 2 + 1) % cloths.length], pale, ink], 105);
      const hat = hatColors[k % hatColors.length];
      return { wear, towel: { base, a, b: distinct(base, [cloths[(k * 3 + 2) % cloths.length], a], 80), kind: k }, mode: [0, 0, 1, 0, 2, 0][k % 6], hat: k % 3 === 0 ? feltHat(hat, distinct(hat, [c.blue, c.white, c.dark], 80)) : k % 3 === 1 && k % 2 ? turban(base, a) : undefined };
    });

    ctx.fillStyle = water;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const pen = new Pen(ctx, look, unit, 0.016);

    const STEP = 1.72;
    const ROW = 2.72;
    const slots = (step: number, margin: number, shift: number, draw: (x: number, k: number) => void) => {
      for (let k = Math.floor((-halfX - margin) / step - shift) - 1; (k + shift) * step < halfX + margin; k++) if ((k + shift) * step > -halfX - margin) draw((k + shift) * step, k);
    };
    const band = (color: string, y: number, down: number, size: number, turn: number) => {
      pen.form(color, (g) => {
        g.moveTo(-halfX - 0.5, down);
        const from = Math.floor(-halfX / 0.2) - 3;
        for (let i = from; i * 0.2 < halfX + 0.6; i++) g.lineTo(i * 0.2, y + Math.sin(i * 0.31 + turn) * size + Math.sin(i * 0.83 + turn * 2) * size * 0.4);
        g.lineTo(halfX + 0.5, down);
        g.closePath();
      }, 0);
    };
    for (let row = Math.floor(-halfY / ROW) - 2; ; row++) {
      const foot = (row + (slideY - 0.5) * 0.4) * ROW + 0.32;
      if (foot - 2.2 > halfY) break;
      if (foot + 2 < -halfY) continue;
      const shift = slideX + (wrap(row, 2) ? 0.5 : 0);
      const turn = wave * 9 + row * 2.3;
      ctx.save();
      ctx.translate(0, foot);
      // The other shore: hills with autumn trees and spruces
      band(hills[wrap(row, 2)], -1.05, 0.2, 0.1, turn);
      slots(0.23, 0.4, shift, (x, k) => {
        const own = rolls(treeAt(row + 300, k), 4);
        const [y, h] = [-0.78 + own[0] * 0.14, 0.24 + own[1] * 0.2];
        const color = lerpColor(own[2] < 0.45 ? c.leaves[3] : c.leaves[Math.floor(own[3] * 3)], hills[wrap(row, 2)], night ? 0.42 : 0.4);
        if (own[2] < 0.45) for (const t of [0, 0.3, 0.58]) pen.facet(color, [x - 0.11 * (1 - t * 0.7), y - h * t], [x + 0.11 * (1 - t * 0.7), y - h * t], [x, y - h * (t + 0.62)]);
        else { pen.line(lerpColor(color, ink, 0.3), 0.016, [x, y], [x, y - h * 0.6]); pen.disc(color, x, y - h * 0.8, 0.105, h * 0.5); }
      });
      band(land, -0.72, 0.2, 0.05, turn + 2);
      slots(0.3, 0.3, shift, (x, k) => { const own = rolls(treeAt(row + 600, k), 3); const y = -0.6 + own[0] * 0.55; for (const d of [-0.03, 0, 0.03]) pen.line(lerpColor(land, night ? pale : ink, 0.22), 0.012, [x + d, y], [x + d * 1.7, y - 0.05]); if (own[1] < 0.4) pen.disc(c.leaves[Math.floor(own[2] * 3)], x + 0.1, y + 0.03, 0.026, 0.016, own[2] * 6); });

      // Still water carries everything upside down
      const kindOf = (k: number) => cabins[wrap(k + row * 2, cabins.length)];
      pen.flat(water, -halfX - 0.5, 0.16, width / unit + 1, 1.9);
      ctx.save();
      ctx.beginPath();
      ctx.rect(-halfX - 0.5, 0.16, width / unit + 1, 1.9);
      ctx.clip();
      ctx.translate(0, 0.2);
      ctx.scale(1, -0.82);
      slots(STEP, 1.2, shift + 0.5, (x, k) => pen.at(x + 0.08, 0, 0.98, (p) => birch(p, c, rolls(treeAt(row, k), 3))));
      slots(STEP, 1, shift, (x, k) => pen.at(x, 0, 1, (p) => cabin(p, c, kindOf(k))));
      ctx.restore();
      pen.flat(withAlpha(water, single ? 0.72 : 0.62), -halfX - 0.5, 0.16, width / unit + 1, 1.9);
      slots(0.34, 0.6, shift, (x, k) => {
        const own = rolls(lakeAt(row + 300, k), 6);
        for (let i = 0; i < 3; i++) pen.line(i % 2 ? withAlpha(pale, 0.5) : lerpColor(water, night ? pale : c.blue, 0.2), 0.014, [x + own[i] * 0.2, 0.34 + i * 0.32 + own[i + 3] * 0.24], [x + own[i] * 0.2 + 0.14 + own[i + 3] * 0.2, 0.34 + i * 0.32 + own[i + 3] * 0.24]);
      });
      if (steam > 0.3) slots(0.9, 1, shift + 0.2, (x, k) => { const own = rolls(lakeAt(row + 600, k), 3); pen.disc(withAlpha(c.vapor, 0.1 + steam * 0.22), x + own[0] * 0.4, 0.95 + own[1] * 0.3, 0.5 + own[2] * 0.4, 0.045 + steam * 0.03); });
      band(lerpColor(land, ink, 0.28), 0.2, 0.1, 0.018, turn);
      pen.flat(land, -halfX - 0.5, -0.1, width / unit + 1, 0.27);
      slots(0.24, 0.3, shift, (x, k) => { const own = rolls(lakeAt(row + 900, k), 3); if (own[0] < 0.75) { pen.ball(lerpColor(c.steel, own[1] < 0.5 ? pale : ink, 0.2), x, 0.18, 0.05 + own[1] * 0.06, 0.035 + own[2] * 0.03, 0, 0.012); } });

      slots(STEP, 1.2, shift + 0.5, (x, k) => pen.at(x + 0.08, -0.06, 0.98, (p) => birch(p, c, rolls(treeAt(row, k), 3))));
      const serialOf = (k: number) => Math.floor(first * 40) + k * 3 + row * 5;
      const team = (k: number, x: number, y: number, p: Pen): [Put, readonly Guest[]] => {
        const group = Array.from({ length: 6 }, (_, i) => guests[wrap(k * 7 + row * 5 + i, guests.length)]);
        return [(n, dx, dy, change, extra, mirror, long) => p.at(x + dx, y + dy, SIZE, (q) => bather(q, group[n], change, extra, long), 0, mirror), group];
      };
      slots(STEP, 1.4, shift, (x, k) => {
        const own = rolls(guestAt(row, k), 5);
        const scene = wrap(serialOf(k), SHORE.length);
        // Smoke and steam, first thin, then a cloud
        pen.form(withAlpha(c.vapor, 0.84), balls(Array.from({ length: 9 }, (_, i) => { const t = i / 8; return [x + 0.275 + t * (0.18 + steam * 0.5) + Math.sin(i * 1.9 + own[3] * 6) * 0.05 * (0.4 + t), -1.36 - t * (0.16 + steam * 0.34), 0.05 + Math.sin(Math.min(1, t * 1.25) * 2.4) * (0.05 + steam * 0.12)] as const; })), 0);
        pen.disc(withAlpha(ink, 0.16), x, 0.02, 0.62, 0.05);
        pen.at(x, 0, 1, (p) => {
          cabin(p, c, kindOf(k), scene === 5);
          p.box(c.plankDark, -0.24, -0.01, 0.4, 0.05, 0.01);
          if (own[0] < 0.1 + bathers) SHORE[scene](p, c, ...team(k, 0, 0, p));
          else p.at(-0.42, -0.42, 1.1, (q) => whisk(q, c));
        });
        if (own[1] < bathers * 0.95) pen.at(x - 0.02, 0.72 + own[2] * 0.14, 1.15, (p) => { const [put, group] = team(k, 0, 0, p); LAKE[wrap(k + row * 2 + Math.floor(first * 6), LAKE.length)](p, c, put, group); });
      });
      // Jetties between the cabins
      slots(STEP, 1, shift + 0.5, (x, k) => {
        const own = rolls(guestAt(row + 500, k), 3);
        pen.at(x, 0, 1, (p) => {
          const edge = 0.62;
          for (const s of [-1, 1]) { p.flat(withAlpha(c.plankDark, 0.4), s * 0.29 - 0.035, edge, 0.07, 0.42); p.box(c.plankDark, s * 0.29 - 0.035, edge - 0.02, 0.07, 0.22, 0.01); }
          p.poly(c.plank, [[-0.25, 0.08], [0.25, 0.08], [0.35, edge], [-0.35, edge]]);
          for (let i = 1; i < 6; i++) { const t = i / 6; p.line(c.plankDark, 0.012, [-mix(0.25, 0.35, t), mix(0.08, edge, t)], [mix(0.25, 0.35, t), mix(0.08, edge, t)]); }
          p.box(c.plank, -0.36, edge - 0.01, 0.72, 0.065, 0.012);
          if (own[0] < 0.08 + bathers) p.at(0, edge, 1, (q) => JETTY[wrap(serialOf(k) + k, JETTY.length)](q, c, ...team(k, 0, 0, q)));
          if (own[1] < steam) puff(p, c, -0.3 + own[2] * 0.3, -0.02, 0.7, 0.5);
        });
      });
      ctx.restore();
    }
    ctx.restore();
  },
};
