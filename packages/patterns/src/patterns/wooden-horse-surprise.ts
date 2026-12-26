import { type ParamDef, type PatternGenerator, type PatternOptions, contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'horseSize', label: 'Horse Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'surprises', label: 'Surprises (closed to cut open)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'city', label: 'City Life', min: 0.1, max: 1, step: 0.05, defaultValue: 0.8 },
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
  olive: string;
  blue: string;
  sky: string;
  violet: string;
  rose: string;
  white: string;
  dark: string;
  bread: string;
  steel: string;
  rope: string;
  rooms: readonly string[];
}
interface Timber {
  base: string;
  light: string;
  dark: string;
  paint: string;
  mark: string;
}
interface Crew {
  c: Colors;
  wear: (i: number) => Wear;
  serial: number;
}

const fig = (p: Pen, wear: Wear, x: number, y: number, size: number, change: Partial<Pose>, extra?: Extras) => p.at(x, y, size, (q) => drawPerson(q, wear, posed(change), extra));
const coneHat = (color: string, dot: string) => (h: Pen) => { h.poly(color, [[-0.6, -0.72], [0.6, -0.72], [0.06, -2.0]]); h.ball(dot, 0.05, -2.0, 0.2); h.disc(dot, 0, -1.1, 0.14); };
/** A round helmet with a brush on top */
const helmet = (metal: string, brush: string) => (h: Pen) => {
  h.form(brush, (g) => { g.moveTo(-1.35, -0.3); g.bezierCurveTo(-1.5, -2.2, 0.7, -2.3, 0.9, -1.1); g.lineTo(0.5, -0.95); g.bezierCurveTo(0, -1.5, -0.9, -1.3, -0.95, -0.3); g.closePath(); });
  h.form(metal, (g) => { g.moveTo(-1.08, 0.3); g.bezierCurveTo(-1.25, -1.5, 1.25, -1.5, 1.08, 0.3); g.lineTo(0.8, 0.3); g.lineTo(0.78, -0.3); g.lineTo(0.12, -0.36); g.lineTo(0, -0.02); g.lineTo(-0.12, -0.36); g.lineTo(-0.78, -0.3); g.lineTo(-0.8, 0.3); g.closePath(); });
};
const bunch = (p: Pen, c: Colors, x: number, y: number, size: number) => p.at(x, y, size, (q) => {
  for (let k = -2; k <= 2; k++) q.line(c.green, 0.1, [0, 0.4], [k * 0.26, -0.3]);
  [[-0.5, -0.3, c.red], [0, -0.62, c.yellow], [0.5, -0.3, c.rose], [-0.24, -0.12, c.white], [0.26, -0.1, c.violet]].forEach(([fx, fy, color]) => { for (let i = 0; i < 5; i++) q.disc(color as string, ...polar(0.17, i * 1.257, fx as number, fy as number), 0.14); q.disc(c.orange, fx as number, fy as number, 0.1); });
  q.poly(c.white, [[-0.3, 0.06], [0.3, 0.06], [0.08, 0.6], [-0.08, 0.6]], 0.04);
});
const cat = (p: Pen, c: Colors, x: number, y: number, size: number, color: string, kind: number) => p.at(x, y, size, (q) => {
  if (kind % 3 === 2) { // Curled up
    q.ball(color, 0, -0.26, 0.5, 0.28);
    q.curve(lerpColor(color, c.dark, 0.35), 0.06, [[0.42, -0.12], [0.1, -0.02], [-0.3, -0.06]]);
  } else {
    q.limb(color, [[0.2, -0.08], [0.52, -0.1], [0.56, -0.4]], [0.08, 0.07, 0.05]);
    q.blob(color, [[-0.28, 0], [-0.28, -0.3], [-0.12, -0.62], [0.12, -0.62], [0.3, -0.3], [0.3, 0]]);
    if (kind % 2) q.disc(c.white, 0, -0.24, 0.13, 0.2);
  }
  const [hx, hy] = kind % 3 === 2 ? [-0.26, -0.34] : [0, -0.78];
  for (const side of [-1, 1]) q.poly(color, [[hx + side * 0.3, hy - 0.06], [hx + side * 0.28, hy - 0.42], [hx + side * 0.05, hy - 0.26]]);
  q.ball(color, hx, hy, 0.33, 0.27);
  const eye = distinct(color, [c.dark, c.white], 90);
  for (const side of [-1, 1]) if (kind % 3) q.arc(eye, 0.045, hx + side * 0.13, hy - 0.03, 0.06, 0.1, Math.PI - 0.1); else q.disc(eye, hx + side * 0.13, hy - 0.02, 0.05, 0.065);
  q.facet(c.rose, [hx - 0.045, hy + 0.06], [hx + 0.045, hy + 0.06], [hx, hy + 0.12]);
});
const garland = (p: Pen, c: Colors, x0: number, x1: number, y: number) => { const n = 9; for (let k = 0; k < n; k++) { const [a, b] = [k / n, (k + 1) / n]; const sag = (t: number) => y + Math.sin(t * Math.PI) * 0.05; p.facet([c.red, c.yellow, c.sky, c.white][k % 4], [mix(x0, x1, a), sag(a)], [mix(x0, x1, b), sag(b)], [mix(x0, x1, (a + b) / 2), sag((a + b) / 2) + 0.08]); } };

// ── What is inside: an upper floor at y = -1.24 and a lower one at -0.78, from x = -0.92 to 0.6 ─────────

const [UP, DOWN, LEFT, RIGHT] = [-1.24, -0.78, -0.92, 0.6];

const INSIDE: readonly ((p: Pen, k: Crew) => void)[] = [
  (p, { c, wear }) => { // Happy birthday
    garland(p, c, LEFT, RIGHT, -1.68);
    for (const [x, y, color] of [[-0.8, -1.5, c.red], [-0.68, -1.44, c.yellow], [0.5, -1.5, c.sky]] as const) { p.line(c.white, 0.008, [x, y], [x + 0.04, UP]); p.ball(color, x, y, 0.06, 0.075); }
    p.box(c.white, -0.42, UP - 0.13, 0.5, 0.05, 0.01);
    for (const x of [-0.36, 0.02]) p.line(c.dark, 0.02, [x, UP - 0.08], [x, UP]);
    p.box(c.rose, -0.29, UP - 0.24, 0.24, 0.11, 0.015);
    p.box(c.white, -0.25, UP - 0.32, 0.16, 0.08, 0.015);
    for (let k = 0; k < 4; k++) { p.line(c.red, 0.014, [-0.235 + k * 0.043, UP - 0.32], [-0.235 + k * 0.043, UP - 0.37]); p.disc(c.yellow, -0.235 + k * 0.043, UP - 0.385, 0.011, 0.017); }
    [[-0.56, 0.7, c.yellow], [0.2, -0.7, c.sky], [0.4, -0.5, c.red]].forEach(([x, face, hat], i) => fig(p, wear(i), x as number, UP, 0.34, { face: face as number, hands: i === 0 ? [[-0.12, -0.6], [0.24, -0.66]] : [[-0.2, -1.0], [0.2, -1.0]] }, { mood: 'laugh', hat: coneHat(hat as string, c.white) }));
    for (const [x, color, rib, h] of [[-0.78, c.blue, c.yellow, 0.2], [-0.56, c.red, c.white, 0.14], [-0.38, c.green, c.rose, 0.24]] as const) { p.box(color, x - 0.09, DOWN - h, 0.18, h, 0.01); p.line(rib, 0.024, [x, DOWN - h], [x, DOWN]); p.line(rib, 0.024, [x - 0.09, DOWN - h * 0.5], [x + 0.09, DOWN - h * 0.5]); for (const s of [-1, 1]) p.ball(rib, x + s * 0.035, DOWN - h - 0.022, 0.035, 0.022, s * 0.4, 0.008); }
    [[-0.1, 1], [0.12, -1], [0.38, 1]].forEach(([x, way], i) => fig(p, wear(i + 3), x, DOWN, 0.33, { face: way * 0.6, hands: [[-0.24, -0.92], [0.24, -0.86]], feet: [[-0.13, 0], [0.13, -0.08]] }, { mood: 'laugh', hat: i % 2 ? coneHat(c.violet, c.yellow) : undefined }));
  },
  (p, { c, wear }) => { // Fresh bread at dawn
    for (const y of [-1.54, -1.4]) { p.box(c.dark, LEFT + 0.04, y, 0.62, 0.025, 0); for (let k = 0; k < 5; k++) { p.ball(c.bread, LEFT + 0.12 + k * 0.115, y - 0.035, 0.052, 0.036); p.line(c.white, 0.01, [LEFT + 0.1 + k * 0.115, y - 0.05], [LEFT + 0.13 + k * 0.115, y - 0.03]); } }
    p.box(c.white, -0.88, UP - 0.12, 0.6, 0.12, 0.01);
    fig(p, wear(0), -0.08, UP, 0.36, { face: -0.6, hands: [[-0.26, -0.44], [-0.12, -0.42]] }, { mood: 'smile', torso: (t) => t.box(c.white, -0.06, 0.1, 0.12, 0.42, 0.02), hat: (h) => { h.ball(c.white, 0, -1.4, 1.0, 0.55); h.box(c.white, -0.72, -1.2, 1.44, 0.6, 0.1); } });
    p.ball(c.bread, -0.3, UP - 0.15, 0.09, 0.045);
    for (let k = 0; k < 4; k++) p.limb(c.bread, [[0.18 + k * 0.09, UP - 0.03], [0.2 + k * 0.1, UP - 0.34]], [0.028, 0.026], 0.012);
    p.box(c.rope, 0.14, UP - 0.16, 0.4, 0.16, 0.03);
    p.form(c.red, (g) => { g.moveTo(-0.9, DOWN); g.lineTo(-0.9, DOWN - 0.22); g.arc(-0.63, DOWN - 0.2, 0.27, Math.PI, 0); g.lineTo(-0.36, DOWN); g.closePath(); });
    p.form(c.dark, (g) => { g.moveTo(-0.78, DOWN - 0.04); g.arc(-0.63, DOWN - 0.12, 0.15, Math.PI, 0); g.lineTo(-0.48, DOWN - 0.04); g.closePath(); });
    for (const [x, h] of [[-0.7, 0.1], [-0.62, 0.14], [-0.55, 0.09]]) p.form(c.yellow, (g) => { g.moveTo(x - 0.035, DOWN - 0.05); g.quadraticCurveTo(x - 0.02, DOWN - h, x, DOWN - 0.06 - h); g.quadraticCurveTo(x + 0.03, DOWN - h, x + 0.035, DOWN - 0.05); g.closePath(); }, 0);
    p.line(c.rope, 0.022, [-0.42, DOWN - 0.12], [0.06, DOWN - 0.2]);
    fig(p, wear(1), 0.0, DOWN, 0.36, { face: -0.8, hands: [[-0.28, -0.46], [-0.02, -0.52]] }, { mood: 'open', torso: (t) => t.box(c.white, -0.06, 0.1, 0.12, 0.42, 0.02) });
    fig(p, wear(2), 0.4, DOWN, 0.35, { face: -0.5, hands: [[-0.16, -0.94], [0.16, -0.94]] }, { mood: 'smile' });
    p.box(c.rope, 0.27, DOWN - 0.4, 0.26, 0.03, 0.01);
    for (let k = 0; k < 3; k++) p.ball(c.bread, 0.32 + k * 0.08, DOWN - 0.42, 0.04, 0.028);
  },
  (p, { c, wear }) => { // The choir fell asleep
    for (const [floor, n] of [[UP, 5], [DOWN, 5]] as const) {
      p.box(c.rope, LEFT, floor - 0.07, RIGHT - LEFT, 0.07, 0);
      for (let k = 0; k < n; k++) fig(p, wear(k + (floor === UP ? 0 : 5)), LEFT + 0.18 + k * 0.29, floor - 0.06, 0.335, { nod: k % 2 ? 0.34 : -0.3, face: 0, hands: [[-0.08, -0.5], [0.08, -0.5]] }, { mood: 'closed', lap: (l) => { l.poly(c.white, [[-0.14, -0.62], [0, -0.58], [0.14, -0.62], [0.14, -0.44], [0, -0.4], [-0.14, -0.44]]); l.line(c.dark, 0.012, [-0.1, -0.54], [-0.03, -0.52]); l.line(c.dark, 0.012, [0.03, -0.52], [0.1, -0.54]); } });
    }
    for (const [x, y] of [[-0.62, -1.62], [0.0, -1.6], [0.42, -1.62], [-0.3, -1.16], [0.3, -1.17]]) for (let k = 0; k < 3; k++) p.arc(c.white, 0.012, x + k * 0.035, y + 0.04 - k * 0.04, 0.012 + k * 0.007, 0, TAU);
  },
  (p, { c, serial }) => { // Forty cats
    const furs = [c.orange, c.dark, c.white, c.steel, c.bread];
    for (const [floor, rows] of [[UP, 2], [DOWN, 2]] as const) for (let r = rows - 1; r >= 0; r--) for (let k = 0; k < 9 - r; k++) cat(p, c, LEFT + 0.11 + r * 0.08 + k * 0.166, floor - r * 0.14, 0.155, furs[(k * 2 + r * 3 + serial + (floor === UP ? 1 : 0)) % 5], (k * 5 + r * 2 + serial) % 7);
    cat(p, c, LEFT + 0.24, UP - 0.29, 0.14, c.orange, 3);
    cat(p, c, RIGHT - 0.3, UP - 0.29, 0.14, c.white, 0);
    p.curve(c.red, 0.012, [[-0.1, UP - 0.36], [-0.16, UP - 0.42], [-0.06, UP - 0.44], [0.02, UP - 0.36]]);
  },
  (p, { c, wear }) => { // One shy hero
    p.box(c.steel, -0.86, UP - 0.38, 0.2, 0.36, 0.09);
    p.line(c.white, 0.018, [-0.81, UP - 0.12], [-0.72, UP - 0.28]);
    fig(p, wear(0), 0.02, UP, 0.385, { face: 0.2, nod: 0.12, hands: [[-0.06, -0.62], [0.12, -0.62]], feet: [[-0.03, 0], [0.04, 0]] }, { mood: 'calm', held: [null, (h) => bunch(h, c, 0.0, -0.1, 0.24)], hat: helmet(c.steel, c.red) });
    for (const [x, y, s] of [[0.24, -1.56, 0.05], [0.36, -1.44, 0.035], [-0.26, -1.58, 0.04]]) p.form(c.rose, (g) => { g.moveTo(x, y + s); g.bezierCurveTo(x - s * 1.8, y - s * 0.4, x - s * 0.8, y - s * 1.5, x, y - s * 0.5); g.bezierCurveTo(x + s * 0.8, y - s * 1.5, x + s * 1.8, y - s * 0.4, x, y + s); }, 0);
    p.box(c.red, 0.36, UP - 0.12, 0.18, 0.12, 0.02);
    // Flowers that did not make it, and a list of what to say
    for (let k = 0; k < 5; k++) { const x = -0.8 + k * 0.2; bunch(p, c, x, DOWN - 0.22, 0.15); p.poly([c.blue, c.red, c.sky][k % 3], [[x - 0.06, DOWN - 0.16], [x + 0.06, DOWN - 0.16], [x + 0.045, DOWN], [x - 0.045, DOWN]]); }
    p.poly(c.white, [[0.2, DOWN - 0.38], [0.46, DOWN - 0.4], [0.48, DOWN - 0.06], [0.22, DOWN - 0.04]]);
    for (let k = 0; k < 4; k++) p.curve(c.dark, 0.012, [[0.25, DOWN - 0.32 + k * 0.07], [0.3, DOWN - 0.335 + k * 0.07], [0.36, DOWN - 0.32 + k * 0.07], [0.42, DOWN - 0.335 + k * 0.07]]);
  },
  (p, { c, wear }) => { // The reading room
    for (const floor of [UP, DOWN]) {
      p.box(c.dark, LEFT + 0.02, floor - 0.38, 0.5, 0.38, 0);
      for (let r = 0; r < 3; r++) for (let k = 0; k < 8; k++) p.flat([c.red, c.yellow, c.sky, c.green, c.white, c.violet][(k * 5 + r * 2 + (floor === UP ? 1 : 0)) % 6], LEFT + 0.045 + k * 0.057, floor - 0.255 + (r - 1) * 0.12 - (k % 3) * 0.012 + 0.012, 0.044, 0.09 + (k % 3) * 0.012);
    }
    fig(p, wear(0), -0.28, UP, 0.36, { face: -0.8, hands: [[-0.26, -0.92], [0.06, -0.5]] }, { mood: 'calm' });
    for (const [x, floor, i, way] of [[0.2, UP, 1, 1], [-0.12, DOWN, 2, -1], [0.34, DOWN, 3, 1]] as const) {
      p.box(c.rose, x - 0.13, floor - 0.12, 0.26, 0.12, 0.03);
      fig(p, wear(i), x, floor + 0.05, 0.37, { hip: [0, -0.45], neck: [-0.02 * way, -0.77], face: way * 0.4, hands: [[-0.1, -0.56], [0.12, -0.56]], feet: [[way * 0.2, -0.14], [way * 0.25, -0.13]], legs: [-way, -way] }, { mood: i === 2 ? 'laugh' : 'calm', lap: (l) => l.poly([c.red, c.blue, c.green][i - 1], [[-0.16, -0.66], [0, -0.61], [0.16, -0.66], [0.16, -0.48], [0, -0.43], [-0.16, -0.48]]) });
    }
    p.line(c.white, 0.014, [0.44, -1.7], [0.44, -1.56]);
    p.ball(c.yellow, 0.44, -1.52, 0.05);
  },
  (p, { c, wear }) => { // Everybody dances
    p.line(c.white, 0.01, [-0.16, -1.7], [-0.16, -1.62]);
    p.ball(c.steel, -0.16, -1.56, 0.07);
    for (let k = 0; k < 6; k++) p.disc(k % 2 ? c.white : c.sky, -0.2 + (k % 3) * 0.04, -1.58 + Math.floor(k / 3) * 0.045, 0.013);
    for (let k = 0; k < 4; k++) p.facet(withAlpha([c.yellow, c.rose, c.sky, c.white][k], 0.3), [-0.16, -1.52], [LEFT + k * 0.42, UP], [LEFT + 0.24 + k * 0.42, UP]);
    [-0.7, -0.36, 0.04, 0.4].forEach((x, i) => fig(p, wear(i), x, UP, 0.34, { face: i % 2 ? 0.5 : -0.5, hands: i % 2 ? [[-0.24, -0.98], [0.26, -0.62]] : [[-0.28, -0.6], [0.2, -1.02]], feet: i % 2 ? [[-0.16, 0], [0.12, -0.1]] : [[-0.12, -0.08], [0.16, 0]], hip: [i % 2 ? 0.03 : -0.03, -0.46] }, { mood: 'laugh' }));
    fig(p, wear(5), -0.72, DOWN, 0.35, { face: 0.5, hands: [[0.02, -0.62], [0.22, -0.62]] }, { mood: 'open' });
    for (const [x, r, color] of [[-0.44, 0.1, c.red], [-0.24, 0.075, c.yellow]] as const) { p.box(color, x - r, DOWN - 0.2, r * 2, 0.2, 0.02); p.ball(c.white, x, DOWN - 0.2, r, 0.028); }
    fig(p, wear(6), 0.06, DOWN, 0.35, { face: 0.6, hands: [[0.14, -0.78], [0.3, -0.74]] }, { mood: 'calm', held: [null, (h) => h.line(c.bread, 0.035, [-0.2, -0.05], [0.16, 0.02])] });
    fig(p, wear(7), 0.42, DOWN, 0.35, { face: -0.4, hands: [[-0.24, -0.7], [0.2, -0.98]] }, { mood: 'laugh' });
  },
  (p, { c, wear }) => { // The pillow fight
    [[-0.72, 0.7, 0], [-0.2, -0.6, 0.08], [0.32, -0.7, 0.03]].forEach(([x, face, lift], i) => fig(p, wear(i), x, UP - lift, 0.34, { face, hands: [[-0.2, -1.0], [0.18, -1.0]], feet: [[-0.13, lift ? -0.08 : 0], [0.12, 0]] }, { mood: 'laugh', held: [null, (h) => h.box([c.white, c.rose, c.sky][i], -0.26, -0.34, 0.42, 0.26, 0.09)] }));
    for (let k = 0; k < 16; k++) p.disc(c.white, LEFT + 0.05 + ((k * 0.37) % 1) * 1.4, -1.66 + ((k * 0.61) % 1) * 0.36, 0.022, 0.01, k);
    for (const [x, i] of [[-0.6, 3], [0.12, 4]] as const) {
      p.box(c.rope, x - 0.3, DOWN - 0.13, 0.62, 0.07, 0.02);
      for (const s of [-0.27, 0.27]) p.line(c.dark, 0.025, [x + s, DOWN - 0.08], [x + s, DOWN]);
      p.ball(c.white, x - 0.19, DOWN - 0.17, 0.1, 0.045);
      p.at(x - 0.18, DOWN - 0.23, 0.05, (h) => drawHead(h, wear(i), 0, false, i === 3 ? 'sour' : 'closed'), 0, false, 0.12);
      p.blob(i === 3 ? c.blue : c.red, [[x - 0.12, DOWN - 0.13], [x - 0.1, DOWN - 0.22], [x + 0.1, DOWN - 0.25], [x + 0.31, DOWN - 0.17], [x + 0.32, DOWN - 0.12]]);
      for (let k = 0; k < 3; k++) p.line(c.white, 0.016, [x - 0.03 + k * 0.1, DOWN - 0.23], [x - 0.02 + k * 0.1, DOWN - 0.13]);
    }
  },
];

// ── The horse: 2.6 tall, on wheels, looking to the right ─────────

const bodyTrace = (g: Ctx) => { g.moveTo(-0.92, -1.76); g.bezierCurveTo(-1.16, -1.78, -1.16, -0.7, -0.9, -0.7); g.lineTo(0.58, -0.7); g.bezierCurveTo(0.86, -0.72, 0.88, -1.3, 0.78, -1.62); g.lineTo(0.44, -1.78); g.quadraticCurveTo(-0.24, -1.68, -0.92, -1.76); g.closePath(); };
const roomTrace = (g: Ctx) => { g.moveTo(-0.88, -1.7); g.quadraticCurveTo(-0.24, -1.64, 0.4, -1.71); g.quadraticCurveTo(0.6, -1.7, 0.62, -1.5); g.lineTo(0.62, -0.84); g.quadraticCurveTo(0.6, -0.77, 0.52, -0.77); g.lineTo(-0.86, -0.77); g.quadraticCurveTo(-0.97, -0.8, -0.98, -1.2); g.quadraticCurveTo(-0.98, -1.66, -0.88, -1.7); g.closePath(); };
const neckTrace = (g: Ctx) => { g.moveTo(0.3, -1.72); g.bezierCurveTo(0.52, -1.86, 0.58, -2.16, 0.72, -2.4); g.lineTo(1.1, -2.2); g.bezierCurveTo(1.0, -1.98, 0.96, -1.72, 0.84, -1.36); g.quadraticCurveTo(0.6, -1.5, 0.3, -1.72); g.closePath(); };
const headTrace = (g: Ctx) => { g.moveTo(0.68, -2.44); g.lineTo(0.92, -2.6); g.lineTo(1.12, -2.5); g.lineTo(1.5, -2.12); g.quadraticCurveTo(1.56, -2.0, 1.44, -1.92); g.lineTo(1.3, -1.9); g.lineTo(1.04, -2.08); g.quadraticCurveTo(0.84, -2.16, 0.68, -2.44); g.closePath(); };

function horse(p: Pen, w: Timber, crew: Crew, open: boolean, smoke: boolean) {
  const { c, serial } = crew;
  const wheel = (x: number) => { p.ball(w.dark, x, -0.17, 0.19); p.disc(w.paint, x, -0.17, 0.14); for (let k = 0; k < 4; k++) { const a = k * 0.785 + serial; p.line(w.dark, 0.026, polar(0.14, a, x, -0.17), polar(-0.14, a, x, -0.17)); } p.ball(w.light, x, -0.17, 0.045); };
  const plank = (trace: (g: Ctx) => void, lines: readonly (readonly Dot[])[]) => { p.form(w.base, trace); p.clip(trace, () => { for (const [k, points] of lines.entries()) p.curve(k % 3 ? w.dark : w.light, k % 3 ? 0.014 : 0.03, points); }); };
  // The tail is all the rope that was left over
  for (let k = 0; k < 5; k++) p.curve(k % 2 ? c.rope : w.mark, 0.05, [[-1.04, -1.6], [-1.24 - k * 0.025, -1.5 + k * 0.04], [-1.3 + k * 0.03, -1.1], [-1.24 + k * 0.045, -0.76 - (k % 2) * 0.08]]);
  for (const x of [-0.72, 0.5]) p.poly(w.dark, [[x - 0.09, -0.8], [x + 0.13, -0.8], [x + 0.07, -0.3], [x - 0.05, -0.3]]);
  for (const x of [-0.56, 0.68]) { p.poly(w.base, [[x - 0.15, -0.8], [x + 0.13, -0.8], [x + 0.08, -0.3], [x - 0.09, -0.3]]); p.line(w.mark, 0.05, [x - 0.1, -0.46], [x + 0.1, -0.46]); }
  p.box(w.light, -1.12, -0.34, 2.12, 0.11, 0.02);
  for (let k = 0; k < 9; k++) p.disc(w.dark, -1.04 + k * 0.245, -0.285, 0.016);
  for (const x of [-0.8, -0.28, 0.24, 0.76]) wheel(x);
  // Mane from blocks
  for (let k = 0; k < 7; k++) { const t = k / 6; const [x, y] = [mix(0.28, 0.68, t ** 0.8), mix(-1.76, -2.44, t)]; p.at(x, y, 1, (q) => q.box(k % 2 ? w.paint : w.mark, -0.2, -0.06, 0.24, 0.12, 0.02), 0.35 + t * 0.4); }
  plank(neckTrace, Array.from({ length: 6 }, (_, k): Dot[] => [[0.36 + k * 0.1, -1.8 + k * 0.08], [0.56 + k * 0.09, -2.0 + k * 0.05], [0.76 + k * 0.075, -2.42 + k * 0.05]]));
  p.clip(neckTrace, () => { for (let k = 0; k < 6; k++) p.facet(k % 2 ? w.paint : w.mark, [0.52 + k * 0.09, -2.06 + k * 0.045], [0.61 + k * 0.09, -2.015 + k * 0.045], [0.6 + k * 0.09, -1.9 + k * 0.045]); });
  plank(headTrace, [[[0.7, -2.36], [1.0, -2.3], [1.44, -1.98]], [[0.8, -2.52], [1.1, -2.4], [1.5, -2.06]]]);
  for (const x of [0.8, 0.92]) p.poly(w.base, [[x - 0.07, -2.5], [x + 0.0, -2.76], [x + 0.08, -2.54]]);
  p.line(w.paint, 0.05, [1.18, -2.42], [1.12, -2.04]);
  p.curve(w.paint, 0.036, [[1.15, -2.2], [0.96, -2.12], [0.78, -2.3]]);
  p.ball(c.white, 1.0, -2.36, 0.075, 0.065);
  p.disc(c.dark, 1.02, -2.35, 0.036, 0.04);
  p.line(w.dark, 0.026, [0.92, -2.46], [1.07, -2.45]);
  p.disc(w.dark, 1.43, -2.06, 0.022, 0.032);
  p.curve(w.dark, 0.024, [[1.46, -1.97], [1.34, -1.99], [1.26, -2.03]]);
  if (smoke) for (let k = 0; k < 4; k++) p.disc(withAlpha(c.white, 0.8), 0.78 - k * 0.06, -2.82 - k * 0.1, 0.05 + k * 0.022);

  plank(bodyTrace, Array.from({ length: 6 }, (_, k): Dot[] => [[-1.2, -1.62 + k * 0.17], [-0.2, -1.58 + k * 0.17], [0.9, -1.62 + k * 0.17]]));
  if (open) {
    p.form(c.rooms[serial % c.rooms.length], roomTrace, 0.05, w.dark);
    p.clip(roomTrace, () => {
      p.flat(c.rooms[(serial + 1) % c.rooms.length], -1.1, UP + 0.04, 2, 0.6);
      p.box(w.light, -1.1, UP, 2, 0.045, 0);
      p.box(w.light, -1.1, DOWN, 2, 0.05, 0);
      INSIDE[serial % INSIDE.length](p, crew);
    });
  } else {
    p.clip(bodyTrace, () => { for (let k = 0; k < 14; k++) p.facet(k % 2 ? w.paint : w.mark, [-1.08 + k * 0.15, -1.1], [-0.93 + k * 0.15, -1.1], [-1.005 + k * 0.15, -0.94]); p.line(w.dark, 0.024, [-1.2, -1.12], [1, -1.12]); p.line(w.dark, 0.024, [-1.2, -0.92], [1, -0.92]); });
    for (const [k, x] of [-0.66, -0.16, 0.34].entries()) { // Nobody is in here, says a voice
      p.ball(c.dark, x, -1.38, 0.13);
      if (k !== serial % 3) for (const s of [-1, 1]) { p.disc(c.white, x + s * 0.05, -1.38, 0.036, 0.045); p.disc(c.dark, x + s * 0.05 + 0.012, -1.375, 0.018, 0.024); }
      else p.clip((g) => g.arc(x, -1.38, 0.125, 0, TAU), () => p.at(x, -1.33, 0.085, (h) => drawHead(h, crew.wear(k), 0, false, 'open'), 0, false, 0.12));
    }
  }
  for (let k = 0; k < 8; k++) p.disc(w.dark, -0.86 + k * 0.2, -0.735, 0.013);
  // Hatch, ladder, and somebody who needs air
  p.poly(w.light, [[-0.32, -0.72], [-0.06, -0.72], [-0.1, -0.52], [-0.4, -0.5]]);
  for (const x of [-0.04, 0.12]) p.line(w.light, 0.024, [x, -0.72], [x + 0.1, 0.02]);
  for (let k = 0; k < 5; k++) p.line(w.light, 0.02, [-0.03 + k * 0.022, -0.62 + k * 0.14], [0.15 + k * 0.022, -0.62 + k * 0.14]);
}

/** The wall of the city, its walk is at y = -1.5 */
function battlement(p: Pen, c: Colors, stone: string, joint: string, from: number, to: number) {
  p.flat(stone, from, -1.5, to - from, 1.5);
  p.line(joint, 0.02, [from, -1.5], [to, -1.5]);
  for (let row = 0; row < 8; row++) for (let k = Math.floor(from / 0.5) - 1; k * 0.5 < to; k++) { const x = k * 0.5 + (row % 2) * 0.25; if (x > from && x < to) p.line(joint, 0.014, [x, -1.34 + row * 0.18], [x, -1.16 + row * 0.18]); }
  for (let row = 0; row < 8; row++) p.line(joint, 0.014, [from, -1.34 + row * 0.18], [to, -1.34 + row * 0.18]);
  for (let k = Math.floor(from / 0.24) - 1; k * 0.24 < to; k++) p.facet(k % 2 ? c.red : c.yellow, [k * 0.24, -1.18], [k * 0.24 + 0.24, -1.18], [k * 0.24 + 0.12, -1.32]);
}
const merlons = (p: Pen, stone: string, from: number, to: number) => { for (let k = Math.floor(from / 0.44) - 1; k * 0.44 < to; k++) p.box(stone, k * 0.44, -1.72, 0.26, 0.24, 0.01); };

function gate(p: Pen, c: Colors, stone: string, timber: Timber, guard: Wear, x: number) {
  p.at(x, 0, 1, (q) => {
    q.box(stone, -0.72, -2.02, 1.44, 2.02, 0.02);
    for (let k = 0; k < 4; k++) q.box(stone, -0.74 + k * 0.4, -2.22, 0.27, 0.22, 0.01);
    for (let k = 0; k < 10; k++) q.facet(k % 2 ? c.blue : c.yellow, [-0.7 + k * 0.14, -1.72], [-0.56 + k * 0.14, -1.72], [-0.63 + k * 0.14, -1.88]);
    const arch = (g: Ctx) => { g.moveTo(-0.48, 0); g.lineTo(-0.48, -0.96); g.arc(0, -0.96, 0.48, Math.PI, 0); g.lineTo(0.48, 0); g.closePath(); };
    q.form(timber.base, arch, 0.07, c.dark);
    q.clip(arch, () => { for (let k = 0; k < 5; k++) q.line(timber.dark, 0.014, [-0.4 + k * 0.2, 0], [-0.4 + k * 0.2, -1.5]); });
    q.line(c.dark, 0.03, [0, 0], [0, -1.44]);
    for (const y of [-0.3, -0.92]) q.line(c.steel, 0.06, [-0.47, y], [0.47, y]);
    q.box(timber.light, -0.56, -0.68, 1.12, 0.11, 0.02);
    // No means no
    fig(q, guard, -0.12, 0.06, 0.62, { face: 0, hands: [[0.12, -0.6], [-0.12, -0.66]], feet: [[-0.09, 0], [0.09, 0]] }, { mood: 'sour', hat: helmet(c.steel, c.red) });
  });
}

function oliveTree(p: Pen, c: Colors, timber: Timber, x: number, y: number, size: number) {
  p.at(x, y, size, (q) => {
    q.limb(timber.dark, [[-0.04, 0], [0.06, -0.2], [-0.05, -0.4], [0.04, -0.62]], [0.1, 0.06, 0.06, 0.04]);
    q.limb(timber.dark, [[-0.04, -0.4], [-0.22, -0.62]], [0.045, 0.03]);
    for (const [bx, by, r] of [[-0.26, -0.78, 0.24], [0.2, -0.76, 0.25], [-0.02, -0.98, 0.27]]) q.ball(c.olive, bx, by, r, r * 0.8);
    for (let k = 0; k < 14; k++) { const [lx, ly] = polar(0.1 + (k % 4) * 0.09, k * 2.4, -0.02, -0.86); q.disc(k % 3 ? light(q.look, c.olive, 0.4) : c.green, lx, ly, 0.055, 0.02, k * 1.3); }
    for (const [ox, oy] of [[-0.3, -0.7], [0.12, -0.7], [0.0, -1.04], [0.28, -0.84]]) q.disc(c.violet, ox, oy, 0.03, 0.038);
  });
}

export const woodenHorseSurprise: PatternGenerator = {
  name: 'wooden-horse-surprise',
  displayName: 'Wooden Horse Surprise',
  description:
    'Gigantic wooden horses on wheels roll to the gate, cut open to show what is inside: a birthday party, a bakery, a sleeping choir, forty cats, one shy hero with flowers. The guards on the wall have been told not to open.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const surprises = getParam(options, paramDefs, 'surprises');
    const city = getParam(options, paramDefs, 'city');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.24, 74) * getParam(options, paramDefs, 'horseSize');
    const [slideX, slideY, first, wave] = rolls(forkRand(rand), 4);
    const horseAt = forkPlaces(rand);
    const guardAt = forkPlaces(rand);
    const wardrobe = forkRand(rand);

    const c: Colors = {
      red: near(look, 6, 0.48),
      orange: near(look, 26, 0.62),
      yellow: near(look, 46, 0.8),
      green: near(look, 150, 0.4),
      olive: single ? lerpColor(ink, pale, night ? 0.36 : 0.44) : lerpColor(near(look, 100, 0.5), pale, 0.12),
      blue: near(look, 214, 0.34),
      sky: near(look, 205, 0.66),
      violet: near(look, 290, 0.34),
      rose: near(look, 350, 0.72),
      white: pale,
      dark: lerpColor(ink, pale, 0.05),
      bread: single ? toned(look, look.brights[0], 0.6) : lerpColor(near(look, 34, 0.66), near(look, 20, 0.5), 0.2),
      steel: single ? lerpColor(ink, pale, 0.66) : lerpColor(near(look, 205, 0.7), pale, 0.2),
      rope: single ? toned(look, look.brights[0], 0.7) : lerpColor(near(look, 42, 0.76), pale, 0.2),
      rooms: single ? [0.16, 0.08, 0.22].map((level) => lerpColor(ink, pale, level)) : [near(look, 214, 0.24), near(look, 160, 0.26), near(look, 290, 0.24), near(look, 200, 0.4), near(look, 350, 0.28)],
    };
    const timber = (single ? [0.66, 0.5, 0.78].map((level) => lerpColor(ink, pale, level)) : [lerpColor(near(look, 30, 0.6), pale, 0.08), lerpColor(near(look, 14, 0.54), near(look, 40, 0.6), 0.3), lerpColor(near(look, 44, 0.76), near(look, 24, 0.6), 0.3)]).map((base, k): Timber => ({ base, light: light(look, base, 0.34), dark: deep(look, base, 0.5), paint: single ? pale : [c.blue, c.green, c.red][k], mark: single ? ink : [c.red, c.yellow, c.blue][k] }));
    const grounds = single
      ? (night ? [0.2, 0.28] : [0.92, 0.84]).map((level) => lerpColor(ink, pale, level))
      : night ? [near(look, 214, 0.22), near(look, 285, 0.22)] : [lerpColor(near(look, 46, 0.86), pale, 0.4), lerpColor(near(look, 100, 0.76), pale, 0.4)];
    const stone = single ? lerpColor(ink, pale, night ? 0.36 : 0.7) : night ? lerpColor(near(look, 285, 0.36), near(look, 214, 0.36), 0.4) : lerpColor(near(look, 24, 0.8), pale, 0.42);
    const joint = deep(look, stone, night ? 0.4 : 0.22);
    const cloths = single ? [0.1, 0.92, 0.5].map((level) => lerpColor(ink, pale, level)) : [c.red, c.yellow, c.sky, c.white, c.rose, c.green, c.orange];
    const clothes = Array.from({ length: 22 }, (_, k): Wear => {
      const wear = wearOf(look, wardrobe, c.rooms[k % c.rooms.length], cloths);
      return { ...wear, child: false, cut: k % 3 === 1 ? 'dress' : 'coat', cloth: [1, 2, 4, 1, 2][k % 5], specs: wear.specs && k % 2 === 0 };
    });
    const soldiers = Array.from({ length: 5 }, (_, k): Wear => {
      const wear = wearOf(look, wardrobe, stone, cloths);
      return { ...wear, child: false, cut: 'coat', cloth: 4, beard: k % 3, style: 0, specs: false };
    });

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const pen = new Pen(ctx, look, unit, 0.018);

    const STEP = 3.35;
    const ROW = 3.02;
    const slots = (step: number, margin: number, shift: number, draw: (x: number, k: number) => void) => {
      for (let k = Math.floor((-halfX - margin) / step - shift) - 1; (k + shift) * step < halfX + margin; k++) if ((k + shift) * step > -halfX - margin) draw((k + shift) * step, k);
    };
    for (let row = Math.floor(-halfY / ROW) - 2; ; row++) {
      const foot = (row + (slideY - 0.5) * 0.5) * ROW + 1.0;
      if (foot - 3.2 > halfY) break;
      if (foot + 1.2 < -halfY) continue;
      const shift = slideX + (wrap(row, 2) ? 0.5 : 0);
      const ground = grounds[wrap(row, 2)];
      const back = foot - 0.34;
      ctx.save();
      ctx.translate(0, back);
      const [from, to] = [-halfX - 0.5, halfX + 0.5];
      battlement(pen, c, stone, joint, from, to);
      // On the wall: curious people with strict orders
      slots(0.62, 0.5, shift, (x, k) => {
        const own = rolls(guardAt(row, k), 5);
        if (own[0] > 0.1 + city * 0.8) return;
        const [kind, wear] = [Math.floor(own[1] * 5), soldiers[wrap(k + row, 5)]];
        const hands: readonly [Dot, Dot] = kind === 0 ? [[-0.24, -0.98], [0.26, -0.96]] : kind === 1 ? [[0.02, -0.86], [0.2, -0.88]] : kind === 2 ? [[-0.12, -0.72], [0.1, -0.74]] : [[-0.2, -0.56], [0.22, -0.66]];
        fig(pen, wear, x, -1.36, 0.58, { face: (own[2] - 0.5) * 1.2, hands }, { mood: (['open', 'calm', 'open', 'sour', 'smile'] as const)[kind], hat: helmet(c.steel, [c.red, c.yellow, c.blue][wrap(k, 3)]), held: kind === 1 ? [null, (h) => { h.line(c.bread, 0.06, [-0.12, 0.01], [0.16, -0.04]); }] : kind > 2 ? [null, (h) => { h.line(c.bread, 0.03, [0, 0.6], [0, -0.62]); h.poly(c.steel, [[-0.05, -0.6], [0, -0.78], [0.05, -0.6]]); }] : undefined });
      });
      merlons(pen, stone, from, to);
      slots(STEP * 2, 1, (shift + 0.5) / 2, (x, k) => gate(pen, c, stone, timber[1], soldiers[wrap(k * 2 + row, 5)], x));
      ctx.restore();
      pen.form(ground, (g) => { const reach = Math.ceil(halfX) + 2; for (let i = -reach; i <= reach; i++) g.lineTo(i, back + Math.sin(i * 1.3 + wave * 8 + row) * 0.03); g.lineTo(halfX + 2, foot + 1.3); g.lineTo(-halfX - 2, foot + 1.3); g.closePath(); }, 0.018);
      const shade = deep(look, ground, night ? 0.45 : 0.16);
      // The gate stands at every second gap, an olive tree at the others
      slots(STEP, 0.9, shift + 0.5, (x, k) => {
        const own = rolls(horseAt(row, k + 700), 3);
        if (wrap(k, 2) && own[0] < 0.2 + city) oliveTree(pen, c, timber[0], x + 0.1, back + 0.1, 1.06 + own[1] * 0.16);
      });
      slots(0.34, 0.3, shift, (x, k) => {
        const own = rolls(guardAt(row, k + 5000), 4);
        if (own[3] < 0.4) for (let i = -1; i <= 1; i++) pen.line(c.green, 0.018, [x + i * 0.02, foot + 0.2 + own[1] * 0.4], [x + i * 0.05, foot + 0.12 + own[1] * 0.4]);
        else pen.disc(shade, x + own[0] * 0.2, foot + 0.12 + own[1] * 0.5, 0.03 + own[2] * 0.03, 0.014);
      });
      slots(STEP, 2, shift, (x0, k) => {
        const own = rolls(horseAt(row, k), 6);
        const serial = wrap(k * 3 + row * 5 + Math.floor(first * 16), 16);
        const crew: Crew = { c, wear: (i) => clothes[wrap(i * 5 + serial * 3, 22)], serial };
        const x = x0 + (own[0] - 0.5) * 0.2;
        const wood = timber[wrap(k + row, 3)];
        pen.disc(shade, x, foot + 0.02, 1.32, 0.1);
        // Two pull, one pushes
        pen.curve(c.rope, 0.026, [[x + 1.0, foot - 0.29], [x + 1.24, foot - 0.2], [x + 1.5, foot - 0.34], [x + 1.76, foot - 0.36]]);
        const open = own[1] < surprises;
        const cast = clothes[wrap(serial * 7 + 3, 22)];
        fig(pen, cast, x - 1.3, foot + 0.05, 0.56, { face: 0.8, hip: [-0.08, -0.45], neck: [0.06, -0.74], hands: [[0.34, -0.68], [0.34, -0.6]], feet: [[-0.26, 0], [0.0, 0]], legs: [-1, -1] }, { mood: 'closed' });
        pen.at(x, foot, 1, (p) => horse(p, wood, crew, open, open && serial % 8 === 1));
        for (const [i, dx] of [1.5, 1.8].entries()) fig(pen, clothes[wrap(serial * 7 + 8 + i * 5, 22)], x + dx, foot + 0.06, 0.56, { face: 0.7, hip: [0.02, -0.44], neck: [0.14, -0.72], hands: [[-0.06, -0.6], [0.06, -0.64]], feet: [[-0.2, 0], [0.12, 0]], legs: [-1, -1] }, { mood: i ? 'open' : 'smile' });
      });
    }
    ctx.restore();
  },
};
