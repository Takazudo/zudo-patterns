import { type ParamDef, type PatternGenerator, type PatternOptions, contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dragonSize', label: 'Dragon Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'folds', label: 'More or Fewer Folds', min: -1, max: 1, step: 1, defaultValue: 0 },
  { type: 'slider', key: 'parade', label: 'Parade (carriers, lamps, confetti)', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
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
  yellow: string;
  white: string;
  dark: string;
  throat: string;
  steel: string;
  strips: readonly string[];
}

interface Paper {
  base: string;
  shade: string;
  scale: string;
  fringe: string;
  horn: string;
}

// ── The body. A strip of paper is folded in half again and again and opened to right angles. ─────────

interface Folded {
  /** Corners on a square grid, the head follows after the last one, to the right */
  corners: readonly Dot[];
  left: number;
  top: number;
  wide: number;
  high: number;
}
const FOLDED = new Map<number, Folded>();

/** The paper-folding curve, turned so that its head looks to the right and has free space there */
function folded(depth: number): Folded {
  const known = FOLDED.get(depth);
  if (known) return known;
  const raw: Dot[] = [[0, 0], [1, 0]];
  let [dx, dy] = [1, 0];
  for (let i = 1; i < 2 ** depth; i++) {
    // Corner i turns by the bit above its lowest set bit, the rule of the paper-folding sequence
    [dx, dy] = ((i & -i) << 1) & i ? [-dy, dx] : [dy, -dx];
    const [x, y] = raw[raw.length - 1];
    raw.push([x + dx, y + dy]);
  }
  let best: Folded | undefined;
  let bestScore = -Infinity;
  for (const line of [raw, [...raw].reverse()]) for (let way = 0; way < 8; way++) {
    const corners = line.map(([x, y]): Dot => {
      const [a, b] = way & 4 ? [x, -y] : [x, y];
      return ([[a, b], [-b, a], [-a, -b], [b, -a]] as const)[way & 3];
    });
    const [xs, ys] = [corners.map(([x]) => x), corners.map(([, y]) => y)];
    const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const [end, before] = [corners[corners.length - 1], corners[corners.length - 2]];
    if (end[0] < before[0]) continue;
    const [wide, high] = [Math.max(1, right - left), Math.max(1, bottom - top)];
    // The less of the body lies where the head goes, the better
    const hidden = corners.filter(([x, y]) => x > end[0] - 0.1 * wide && x < end[0] + 0.45 * wide && Math.abs(y - end[1]) < 0.3 * high + 0.4).length / corners.length;
    const score = ((end[0] - right) / wide) * 2 - hidden * 4 + Math.min(1.4, wide / high) * 1.2 - ((end[1] - top) / high) * 0.9;
    if (score > bestScore) [best, bestScore] = [{ corners, left, top, wide, high }, score];
  }
  const result = best ?? { corners: raw, left: 0, top: 0, wide: 1, high: 1 };
  FOLDED.set(depth, result);
  return result;
}

/** Points on the band between two folds, corner `i` is rounded with a quarter circle of radius one half */
function rounded(corners: readonly Dot[], steps: number): Dot[] {
  const last = corners.length - 1;
  const points: Dot[] = [corners[0]];
  for (let i = 1; i < last; i++) {
    const [a, b, c] = [between(corners[i - 1], corners[i], 0.5), corners[i], between(corners[i], corners[i + 1], 0.5)];
    const middle: Dot = [a[0] + c[0] - b[0], a[1] + c[1] - b[1]];
    const [from, to] = [Math.atan2(a[1] - middle[1], a[0] - middle[0]), Math.atan2(c[1] - middle[1], c[0] - middle[0])];
    const turn = ((to - from + Math.PI * 3) % TAU) - Math.PI;
    for (let s = 0; s <= steps; s++) points.push(polar(0.5, from + (turn * s) / steps, ...middle));
  }
  points.push(corners[last]);
  return points;
}

function dragonBody(p: Pen, c: Colors, paper: Paper, { corners }: Folded, socks: readonly string[], step: number) {
  const { ctx, look, pixel } = p;
  const steps = pixel > 60 ? 10 : pixel > 28 ? 6 : 4;
  // The carriers under the paper: nothing but legs and sneakers
  for (let i = 0; i < corners.length - 1; i++) {
    const [a, b] = [corners[i], corners[i + 1]];
    if (a[1] !== b[1]) continue;
    const [x, y] = between(a, b, 0.5);
    const stride = (i + step) % 2 ? 0.1 : -0.02;
    for (const side of [-1, 1]) {
      const [fx, fy] = [x + side * 0.14 + stride * 0.6, y + 0.5 - (side > 0 ? stride * 0.5 : 0)];
      p.line(look.single ? c.dark : socks[(i + 1) % socks.length], 0.085, [x + side * 0.1, y + 0.1], [fx, fy - 0.06]);
      p.form(socks[i % socks.length], (g) => { g.moveTo(fx - 0.06, fy - 0.09); g.lineTo(fx + 0.03, fy - 0.09); g.quadraticCurveTo(fx + 0.15, fy - 0.05, fx + 0.14, fy); g.lineTo(fx - 0.06, fy); g.closePath(); }, 0.02);
      if (pixel > 40) p.line(c.white, 0.03, [fx - 0.06, fy], [fx + 0.14, fy]);
    }
  }
  const points = rounded(corners, steps);
  const stroke = (color: string, wide: number, dash: readonly number[] = [], line: readonly Dot[] = points) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = wide;
    ctx.setLineDash([...dash]);
    ctx.beginPath();
    for (const point of line) ctx.lineTo(...point);
    ctx.stroke();
  };
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'butt';
  const edge = deep(look, paper.base, 0.75);
  stroke(paper.fringe, 0.42, [0.055, 0.045]);
  stroke(edge, 0.29 + Math.max(0.035, 2 / pixel));
  stroke(paper.base, 0.29);
  // Standing pieces lie in the shade, so every fold can be seen
  const half = steps / 2;
  for (let i = 1; i < corners.length - 1; i++) {
    const start = 1 + (i - 1) * (steps + 1);
    if (corners[i][1] !== corners[i + 1][1]) stroke(paper.shade, 0.29, [], points.slice(start + half, start + steps + 2 + half));
  }
  if (corners[0][1] !== corners[1][1]) stroke(paper.shade, 0.29, [], points.slice(0, 2 + half));
  // Scales
  const each = pixel > 60 ? 0.13 : 0.2;
  let rest = each;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    const far = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (; rest < far; rest += each) {
      const [x, y] = between(a, b, rest / far);
      const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
      ctx.fillStyle = paper.scale;
      ctx.beginPath();
      ctx.arc(x, y, 0.095, turn + Math.PI / 2, turn + Math.PI * 1.5);
      ctx.fill();
      if (pixel > 60) { ctx.fillStyle = paper.base; ctx.beginPath(); ctx.arc(x, y, 0.045, turn + Math.PI / 2, turn + Math.PI * 1.5); ctx.fill(); }
    }
    rest -= far;
  }
  for (let i = 1; i < corners.length - 1; i++) {
    const [x, y] = points[1 + (i - 1) * (steps + 1) + half];
    const out = Math.atan2(corners[i][1] - y, corners[i][0] - x);
    p.line(edge, 0.022, polar(-0.145, out, x, y), polar(0.145, out, x, y));
  }
  ctx.restore();
}

/** Paper strips, the root is the origin, they blow to the left */
function tail(p: Pen, c: Colors, paper: Paper, turn: number) {
  p.at(0, 0, 1, (q) => {
    for (let k = 0; k < 7; k++) {
      const a = (k - 3) * 0.24;
      const color = k % 2 ? paper.fringe : c.strips[k % c.strips.length];
      q.limb(color, [[0.04, 0], polar(-0.24, a), [polar(-0.44, a)[0], polar(-0.44, a)[1] + 0.03], polar(-0.62 + Math.abs(k - 3) * 0.04, a * 1.2)], [0.05, 0.045, 0.04, 0.012], 0.014);
    }
    q.ball(paper.horn, 0, 0, 0.11);
    q.disc(paper.base, 0, 0, 0.055);
  }, turn);
}

type Face = 'hungry' | 'proud' | 'wild';

/** The head is one unit high, the neck is the origin, it looks to the right */
function dragonHead(p: Pen, c: Colors, paper: Paper, mood: Face, kind: number) {
  const { look } = p;
  const open = mood === 'proud' ? 0.02 : mood === 'wild' ? 0.24 : 0.16;
  for (let k = 0; k < 11; k++) {
    const a = 1.75 + k * 0.27;
    const far = 0.46 + (k % 2) * 0.12;
    p.limb(c.strips[(k + kind) % c.strips.length], [polar(0.1, a, 0.14, -0.1), polar(far * 0.6, a + 0.1, 0.12, -0.1), polar(far, a - 0.08, 0.12, -0.06)], [0.075, 0.065, 0.016], 0.016);
  }
  for (const side of [0, 1]) { // Horns
    const color = side ? paper.horn : deep(look, paper.horn, 0.2);
    p.limb(color, kind % 2 ? [[0.2 + side * 0.14, -0.4], [0.1 + side * 0.16, -0.62], [-0.06 + side * 0.18, -0.74], [-0.2 + side * 0.18, -0.68]] : [[0.2 + side * 0.14, -0.4], [0.16 + side * 0.15, -0.64], [0.02 + side * 0.17, -0.86]], [0.055, 0.048, 0.035, 0.014], 0.016);
    if (kind % 2 === 0) p.limb(color, [[0.16 + side * 0.15, -0.6], [0.26 + side * 0.15, -0.76]], [0.035, 0.014], 0.016);
  }
  // Lower jaw, tongue and what fell into it
  p.at(0.16, 0.06, 1, (jaw) => {
    for (let k = 0; k < 5; k++) jaw.limb(c.strips[(k + 2 + kind) % c.strips.length], [[0.16 + k * 0.1, 0.18], [0.12 + k * 0.1, 0.32], [0.17 + k * 0.1, 0.42 - (k % 2) * 0.06]], [0.045, 0.04, 0.01], 0.014);
    jaw.poly(c.throat, [[-0.06, -0.24], [0.6, -0.3], [0.68, 0.0], [0.1, 0.12]], 0);
    jaw.blob(paper.shade, [[-0.14, -0.06], [0.1, 0.02], [0.4, 0.02], [0.66, -0.06], [0.74, 0.04], [0.6, 0.18], [0.24, 0.24], [-0.08, 0.18]]);
    if (mood !== 'proud') jaw.limb(c.red, [[0.14, 0], [0.4, -0.05], [0.62, -0.03], [0.76, -0.1]], [0.05, 0.055, 0.05, 0.02], 0.014);
    for (let k = 0; k < 4; k++) jaw.facet(c.white, [0.26 + k * 0.1, 0.02], [0.33 + k * 0.1, 0.01], [0.295 + k * 0.1, -0.06]);
  }, open);
  // Upper part, a folded box with a broad snout
  const skull: Dot[] = [[-0.06, -0.02], [-0.06, -0.3], [0.1, -0.46], [0.34, -0.5], [0.5, -0.38], [0.68, -0.34], [0.84, -0.42], [0.98, -0.34], [1.0, -0.16], [0.88, -0.08], [0.5, -0.06], [0.3, 0.06], [0.08, 0.1]];
  p.at(0, 0, 1, (q) => {
    q.blob(paper.base, skull);
    q.clip((g) => traceSmooth(g, skull), () => {
      q.poly(paper.shade, [[-0.1, 0.12], [-0.1, -0.12], [0.3, -0.12], [0.52, -0.16], [1.04, -0.2], [1.04, 0.1]], 0);
      for (let k = 0; k < 7; k++) q.disc(paper.scale, 0.56 + k * 0.066, -0.24 + Math.sin(k * 1.3) * 0.02, 0.022);
    });
    for (let k = 0; k < 6; k++) q.poly(c.white, [[0.48 + k * 0.082, -0.075], [0.555 + k * 0.082, -0.085], [0.52 + k * 0.082, 0.02 + (k === 4 ? 0.05 : 0)]], 0.012);
    q.stroke(paper.horn, 0.036, (g) => { for (let k = 0; k <= 22; k++) g.lineTo(...polar(0.11 - k * 0.0046, k * 0.42 + 1, 0.12, -0.08)); });
    q.ball(paper.horn, 0.9, -0.36, 0.075, 0.06, 0.2);
    q.disc(c.dark, 0.91, -0.355, 0.03, 0.022, 0.2);
    // Eye and brow
    if (mood === 'proud') { q.ball(paper.scale, 0.33, -0.3, 0.13, 0.12); q.arc(c.dark, 0.03, 0.33, -0.31, 0.095, 0.15, Math.PI - 0.15); for (const x of [0.25, 0.33, 0.41]) q.line(c.dark, 0.022, [x, -0.22], [x + (x - 0.33) * 0.4, -0.18]); }
    else { q.ball(c.white, 0.33, -0.31, 0.135, 0.14); q.disc(c.dark, 0.365, -0.29, 0.065, 0.075); q.disc(c.white, 0.385, -0.32, 0.024); }
    q.limb(paper.horn, [[0.14, -0.46], [0.3, -0.53], [0.48, -0.46], [0.56, -0.52]], [0.028, 0.045, 0.035, 0.012], 0.014);
    for (const [bend, y] of [[-0.12, -0.24], [0.06, -0.18]]) { q.curve(paper.fringe, 0.026, [[0.94, y], [1.1, y + bend], [1.24, y + bend * 0.4], [1.3, y + bend * 1.6]]); q.disc(c.yellow, 1.3, y + bend * 1.6, 0.032); }
  }, mood === 'proud' ? -0.16 : -open * 0.45);
  if (mood === 'proud') { p.at(0.2, 0.36, 1, (q) => { q.poly(c.red, [[-0.07, -0.16], [0.0, -0.02], [0.07, -0.16]], 0.012); q.ball(c.yellow, 0, 0.06, 0.1); q.line(c.dark, 0.03, [0, 0.0], [0, 0.12]); q.line(c.dark, 0.026, [-0.03, 0.03], [0, 0.0]); }); }
}

function lamp(p: Pen, c: Colors, color: string, kind: number) {
  const mark = distinct(color, [c.yellow, c.white, c.red], 90);
  p.disc(withAlpha(c.yellow, 0.2), 0, 0.14, 0.24);
  p.line(c.dark, 0.012, [0, -0.02], [0, 0.03]);
  if (kind % 3 === 0) { p.ball(color, 0, 0.14, 0.12, 0.1); for (const x of [-0.055, 0.055]) p.form(withAlpha(mark, 0), (g) => g.ellipse(0, 0.14, Math.abs(x), 0.1, 0, 0, TAU), 0); for (const x of [-0.06, 0, 0.06]) p.stroke(mark, 0.012, (g) => g.ellipse(0, 0.14, Math.abs(x), 0.095, 0, x < 0 ? Math.PI / 2 : -Math.PI / 2, x < 0 ? Math.PI * 1.5 : Math.PI / 2)); }
  else if (kind % 3 === 1) { p.poly(color, [[-0.07, 0.04], [0.07, 0.04], [0.11, 0.24], [-0.11, 0.24]]); p.facet(mark, [-0.04, 0.14], [0, 0.08], [0.04, 0.14], [0, 0.2]); }
  else { p.poly(color, [[0, 0.02], [0.1, 0.09], [0.1, 0.19], [0, 0.26], [-0.1, 0.19], [-0.1, 0.09]]); p.disc(mark, 0, 0.14, 0.045); }
  p.box(c.dark, -0.05, 0.02, 0.1, 0.025, 0.008, 0);
  for (const x of [-0.03, 0, 0.03]) p.line(mark, 0.014, [x, kind % 3 === 1 ? 0.245 : 0.25], [x, 0.33]);
}

export const foldedDragonParade: PatternGenerator = {
  name: 'folded-dragon-parade',
  displayName: 'Folded Dragon Parade',
  description:
    'Paper dragons parade with bodies that one rule folds again and again at right angles. They fill the square with corners, eat their own confetti and walk on many small legs in sneakers. One of them only got to the third fold and is very proud.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const folds = Math.round(getParam(options, paramDefs, 'folds'));
    const parade = getParam(options, paramDefs, 'parade');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.48, 150) * getParam(options, paramDefs, 'dragonSize');
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const dragonAt = forkPlaces(rand);
    const bitAt = forkPlaces(rand);
    const lampAt = forkPlaces(rand);
    const wardrobe = forkRand(rand);

    const tone = (level: number) => lerpColor(ink, pale, level);
    const [red, orange, yellow, green, blue, sky, violet, rose] = ([[6, 0.48], [26, 0.62], [46, 0.82], [150, 0.44], [214, 0.38], [200, 0.68], [290, 0.42], [340, 0.68]] as const).map(([hue, level]) => near(look, hue, level));
    const c: Colors = {
      red: single ? tone(0.5) : red,
      yellow: single ? tone(0.86) : yellow,
      white: pale,
      dark: tone(0.05),
      throat: single ? tone(0.08) : lerpColor(near(look, 350, 0.2), ink, 0.3),
      steel: tone(0.5),
      strips: single ? [tone(0.94), tone(0.4), tone(0.7), tone(0.16)] : [yellow, rose, sky, orange, green, pale, red],
    };
    const papers: Paper[] = single
      ? [[0.3, 0.92, 0.6], [0.88, 0.2, 0.44], [0.16, 0.7, 0.9]].map(([a, b, d]) => ({ base: tone(a), shade: tone(a > 0.5 ? a - 0.16 : a + 0.12), scale: tone(b), fringe: tone(d), horn: tone(b) }))
      : ([[red, yellow, green, yellow], [green, yellow, rose, orange], [blue, sky, orange, yellow], [yellow, red, blue, red], [violet, rose, yellow, sky]] as const).map(([base, scale, fringe, horn]) => ({ base, shade: lerpColor(base, ink, 0.24), scale, fringe, horn }));
    const squares = single ? (night ? [0.1, 0.2] : [0.95, 0.86]).map(tone) : night ? [near(look, 285, 0.2), near(look, 214, 0.18)] : [lerpColor(near(look, 24, 0.84), pale, 0.44), lerpColor(near(look, 200, 0.8), pale, 0.4)];
    const socks = single ? [tone(0.2), tone(0.92), tone(0.5)] : [red, pale, blue, yellow, green];
    const clothes = Array.from({ length: 10 }, (_, k): Wear => ({ ...wearOf(look, wardrobe, squares[k % 2], single ? [tone(0.3), tone(0.9)] : [red, yellow, green, blue, violet, orange]), shoe: socks[k % socks.length], child: k % 4 === 3 }));

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const pen = new Pen(ctx, look, unit, 0.007);

    const STEP = 1.5;
    const ROW = 1.18;
    const slots = (step: number, margin: number, shift: number, draw: (x: number, k: number) => void) => {
      for (let k = Math.floor((-halfX - margin) / step - shift) - 1; (k + shift) * step < halfX + margin; k++) if ((k + shift) * step > -halfX - margin) draw((k + shift) * step, k);
    };
    // The third fold is as far as one of them came
    const DEPTHS = [6, 4, 7, 3, 5];
    for (let row = Math.floor(-halfY / ROW) - 2; ; row++) {
      const foot = (row + (slideY - 0.5) * 0.4) * ROW + 0.5;
      if (foot - 1.6 > halfY) break;
      if (foot + 0.6 < -halfY) continue;
      const shift = slideX + (wrap(row, 2) ? 0.5 : 0);
      const square = squares[wrap(row, 2)];
      ctx.save();
      ctx.translate(0, foot);
      pen.flat(square, -halfX - 0.5, -ROW + 0.08, halfX * 2 + 1, ROW * 2);
      // Paving
      for (let line = 0; line < 3; line++) {
        const y = -0.06 + line * 0.05;
        pen.line(lerpColor(square, night ? pale : ink, 0.12), 0.005, [-halfX - 0.5, y], [halfX + 0.5, y]);
        slots(0.2, 0.2, shift + line * 0.5, (x) => pen.line(lerpColor(square, night ? pale : ink, 0.12), 0.005, [x, y], [x - 0.02, y + 0.05]));
      }
      slots(0.085, 0.1, shift, (x, k) => {
        const own = rolls(bitAt(row, k), 5);
        for (let i = 0; i < 4; i++) {
          const y = -1.06 + ((own[i] + i) / 4) * 1.1;
          if (own[(i + 2) % 5] > 0.1 + parade * 0.55) continue;
          const color = c.strips[Math.floor(own[(i + 1) % 5] * c.strips.length)];
          pen.at(x + own[4] * 0.06, y, 1, (q) => { if (i % 2) q.disc(color, 0, 0, 0.009); else q.flat(color, -0.013, -0.006, 0.026, 0.012); }, own[(i + 3) % 5] * 6);
        }
      });
      // Lamps on a string
      const cord = (x: number) => -1.02 + Math.sin(((x / (STEP / 2) - shift) % 1) * Math.PI) ** 2 * 0.05;
      pen.stroke(lerpColor(square, night ? pale : ink, 0.6), 0.006, (g) => { for (let i = Math.floor(-halfX / 0.05) - 2; i * 0.05 < halfX + 0.1; i++) g.lineTo(i * 0.05, cord(i * 0.05)); });
      slots(STEP / 6, 0.2, shift, (x, k) => {
        const own = rolls(lampAt(row, k), 3);
        if (own[0] < 0.12 + parade * 0.7) pen.at(x, cord(x), 0.42, (q) => lamp(q, c, c.strips[wrap(k * 2 + row, c.strips.length)], k + 300), (own[1] - 0.5) * 0.16, false, 0.016);
      });

      const people: (() => void)[] = [];
      slots(STEP, 1.2, shift, (x, k) => {
        const own = rolls(dragonAt(row, k), 5);
        const serial = wrap(k + row * 2 + Math.floor(first * 5), 5);
        const depth = DEPTHS[serial] === 3 ? 3 : Math.max(3, Math.min(7, DEPTHS[serial] + folds));
        const proud = depth === 3;
        const paper = papers[wrap(k + row * 2 + Math.floor(first * 7), papers.length)];
        const shape = folded(depth);
        const size = Math.min(1.16 / (shape.wide + 0.5), 0.88 / (shape.high + 0.75));
        const [left, top] = [x - 0.78 + (1.12 - shape.wide * size) / 2, -0.02 - (shape.high + 0.52) * size];
        const onStreet = ([gx, gy]: Dot): Dot => [left + (gx - shape.left) * size, top + (gy - shape.top) * size];
        const [neck, end, next] = [onStreet(shape.corners[shape.corners.length - 1]), onStreet(shape.corners[0]), onStreet(shape.corners[1])];
        pen.disc(withAlpha(ink, 0.14), x - 0.1, 0.0, 0.62, 0.03);
        const turn = Math.atan2(next[1] - end[1], next[0] - end[0]);
        pen.at(...end, 0.24, (q) => tail(q, c, paper, turn), 0, false, 0.016);
        ctx.save();
        ctx.translate(left - shape.left * size, top - shape.top * size);
        ctx.scale(size, size);
        dragonBody(new Pen(ctx, look, unit * size, 0.02), c, paper, shape, socks, k + row + 100);
        ctx.restore();
        // Somebody has to hold the head up
        const at: Dot = [neck[0], Math.min(neck[1], -0.36)];
        const wear = clothes[wrap(k * 3 + row, clothes.length)];
        people.push(() => {
          const px = at[0] + 0.13;
          pen.line(c.dark, 0.022, [px, -0.24], [px, at[1]]);
          pen.line(c.yellow, 0.012, [px, -0.24], [px, at[1]]);
          if (own[1] < 0.35 + parade) pen.at(px - 0.06, 0.01, 0.3, (q) => drawPerson(q, wear, posed({ hands: [[0.2, -0.86], [0.2, -0.7]], feet: [[-0.12, -0.01], [0.13, 0]], hip: [0, -0.46], face: 1, legs: [-1, -1], arms: [1, 1] }), { mood: own[2] < 0.5 ? 'laugh' : 'open' }), 0, false, 0.024);
          pen.at(at[0] - 0.02, at[1], proud ? 0.36 : 0.32, (q) => dragonHead(q, c, paper, proud ? 'proud' : own[3] < 0.55 ? 'hungry' : 'wild', k + 300), 0, false, 0.018);
          if (!proud) for (let i = 0; i < 9; i++) pen.at(at[0] + 0.3 + (i % 4) * 0.045, at[1] - 0.12 + ((i * 7) % 9) * 0.02, 1, (q) => q.flat(c.strips[i % c.strips.length], -0.014, -0.008, 0.028, 0.016), i * 1.3);
        });
        // Lamp bearers and a drummer between the dragons
        if (own[4] < parade) people.push(() => pen.at(x + STEP / 2 + 0.0, 0.05, 0.31, (q) => {
          const guest = clothes[wrap(k * 3 + row + 5, clothes.length)];
          if (wrap(k + row, 3)) {
            drawPerson(q, guest, posed({ hands: [[0.1, -0.66], [0.2, -0.78]], feet: [[-0.12, -0.01], [0.13, 0]], face: 1, legs: [-1, -1], arms: [1, 1] }), { mood: 'smile', lap: (h) => h.line(c.dark, 0.022, [0.0, -0.5], [0.4, -1.12]) });
            q.at(0.4, -1.12, 1.1, (h) => lamp(h, c, c.strips[wrap(k + 1, c.strips.length)], k + 301));
          } else drawPerson(q, guest, posed({ hands: [[-0.2, -0.66], [0.22, -0.72]], feet: [[-0.12, -0.01], [0.13, 0]], face: 1, legs: [-1, -1] }), { mood: 'laugh', lap: (h) => { h.ball(c.red, 0.08, -0.5, 0.17, 0.17); h.ball(c.white, 0.08, -0.5, 0.12, 0.12); h.disc(c.yellow, 0.08, -0.5, 0.04); }, held: [(h) => h.line(c.dark, 0.024, [0, 0], [0.12, 0.08]), (h) => h.line(c.dark, 0.024, [0, 0], [-0.08, 0.12])] });
        }, 0, false, 0.024));
      });
      for (const draw of people) draw();
      ctx.restore();
    }
    ctx.restore();
  },
};
