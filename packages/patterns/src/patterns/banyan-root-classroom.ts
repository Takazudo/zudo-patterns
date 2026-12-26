import { type ParamDef, type PatternGenerator, type PatternOptions, contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'treeSize', label: 'Tree Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'roots', label: 'Hanging Roots', min: 0.1, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'pupils', label: 'Pupils', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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
  bark: string;
  barkLight: string;
  barkDark: string;
  leaf: string;
  leafLight: string;
  leafDark: string;
  slate: string;
  chalk: string;
  red: string;
  yellow: string;
  orange: string;
  blue: string;
  green: string;
  rose: string;
  violet: string;
  wood: string;
  paper: string;
  fur: string;
  cloths: readonly string[];
}

// ── Drawings on slates and roots, never a letter ─────────

const SIGNS: readonly ((p: Pen, color: string) => void)[] = [
  (p, c) => { p.stroke(c, 0.09, (g) => { g.moveTo(-0.6, 0); g.quadraticCurveTo(-0.1, -0.5, 0.35, 0); g.quadraticCurveTo(-0.1, 0.5, -0.6, 0); }); p.line(c, 0.09, [0.35, 0], [0.68, -0.28], [0.68, 0.28], [0.35, 0]); p.disc(c, -0.32, -0.06, 0.07); },
  (p, c) => { p.arc(c, 0.09, 0, 0, 0.26, 0, TAU); for (let k = 0; k < 8; k++) p.line(c, 0.09, polar(0.4, k * 0.785), polar(0.6, k * 0.785)); },
  (p, c) => { p.line(c, 0.09, [-0.42, 0.5], [-0.42, 0], [0, -0.48], [0.42, 0], [0.42, 0.5], [-0.42, 0.5]); p.line(c, 0.09, [-0.08, 0.5], [-0.08, 0.16], [0.14, 0.16], [0.14, 0.5]); },
  (p, c) => { for (let k = 0; k < 5; k++) { const [x, y] = polar(0.26, k * 1.257 - 1.57, 0, -0.14); p.arc(c, 0.08, x, y, 0.15, 0, TAU); } p.line(c, 0.09, [0, 0.1], [0, 0.6]); },
  (p, c) => { p.arc(c, 0.09, 0, 0.08, 0.36, 0, TAU); p.line(c, 0.09, [-0.34, -0.06], [-0.34, -0.5], [-0.08, -0.26]); p.line(c, 0.09, [0.34, -0.06], [0.34, -0.5], [0.08, -0.26]); for (const x of [-0.13, 0.13]) p.disc(c, x, 0.02, 0.055); p.arc(c, 0.07, 0, 0.14, 0.12, 0.3, Math.PI - 0.3); },
  (p, c) => { p.curve(c, 0.09, [[-0.6, 0.2], [-0.4, -0.1], [-0.1, 0.12], [0.2, -0.16], [0.56, -0.1]]); p.arc(c, 0.09, -0.02, -0.02, 0.4, Math.PI, TAU); p.line(c, 0.09, [-0.3, 0.12], [-0.3, 0.45]); p.line(c, 0.09, [0.28, 0], [0.28, 0.45]); },
];
const slate = (p: Pen, c: Colors, x: number, y: number, size: number, sign: number, turn = 0) => p.at(x, y, size, (q) => {
  q.box(c.wood, -0.9, -0.76, 1.8, 1.52, 0.1);
  q.flat(c.slate, -0.76, -0.62, 1.52, 1.24, 0.04);
  SIGNS[sign % SIGNS.length](q, c.chalk);
}, turn, false, 0.1);

// ── Everybody who learns here. Seated people are about 0.75 high, the ground is y = 0. ─────────

interface Seat {
  face?: number;
  mood?: Mood;
  hands?: readonly [Dot, Dot];
  hat?: (pen: Pen) => void;
  lap?: (pen: Pen) => void;
  nod?: number;
}

function sitter(p: Pen, wear: Wear, { face = 0, mood = 'smile', hands = [[-0.12, -0.17], [0.12, -0.17]], hat, lap, nod = 0 }: Seat = {}) {
  const { look } = p;
  const lean = face * 0.02;
  if (wear.cut === 'dress' || wear.cut === 'skirt') p.blob(wear.low, [[-0.25, 0.01], [-0.23, -0.1], [-0.08, -0.17], [0.08, -0.17], [0.23, -0.1], [0.25, 0.01], [0, 0.03]]);
  else for (const side of [-1, 1]) p.limb(side > 0 ? wear.low : deep(look, wear.low, 0.14), [[side * 0.06, -0.09], [side * 0.22, -0.06], [-side * 0.02, -0.015]], [0.055, 0.05, 0.034]);
  const trunk = (g: Ctx) => { g.moveTo(-0.035 + lean, -0.44); g.quadraticCurveTo(-0.105 + lean, -0.43, -0.11, -0.35); g.lineTo(-0.125, -0.06); g.quadraticCurveTo(0, -0.03, 0.125, -0.06); g.lineTo(0.11, -0.35); g.quadraticCurveTo(0.105 + lean, -0.43, 0.035 + lean, -0.44); g.closePath(); };
  p.form(wear.top, trunk);
  if (p.pixel > 40) p.clip(trunk, () => {
    if (wear.cloth === 0) p.line(wear.trim, 0.04, [-0.02, -0.46], [0.12, -0.05]);
    if (wear.cloth === 1) for (const y of [-0.36, -0.27, -0.18, -0.09]) p.line(wear.trim, 0.026, [-0.15, y], [0.15, y]);
    if (wear.cloth === 2) for (let k = 0; k < 14; k++) p.disc(wear.trim, -0.09 + (k % 4) * 0.06 + (Math.floor(k / 4) % 2) * 0.03, -0.38 + Math.floor(k / 4) * 0.09, 0.015);
    if (wear.cloth === 3) for (let k = 0; k < 4; k++) p.facet(wear.trim, [-0.13 + k * 0.07, -0.06], [-0.06 + k * 0.07, -0.06], [-0.095 + k * 0.07, -0.15]);
    if (wear.cloth === 4) for (const x of [-0.08, -0.03, 0.02, 0.07]) p.line(wear.trim, 0.016, [x, -0.45], [x, -0.03]);
  });
  p.limb(wear.skin, [[lean, -0.43], [lean * 1.4, -0.48]], [0.032, 0.03], 0);
  lap?.(p);
  for (const i of [0, 1] as const) {
    const start: Dot = [(i ? 0.09 : -0.09) + lean, -0.38];
    const joint = elbow(start, hands[i], 0.15, 0.15, i ? -1 : 1);
    p.limb(wear.top, [start, joint, between(joint, hands[i], 0.6)], [0.04, 0.036, 0.03]);
    p.ball(wear.skin, hands[i][0], hands[i][1], 0.03);
  }
  const size = wear.child ? 0.122 : 0.11;
  p.at(lean * 1.8, -0.585, size, (h) => drawHead(h, wear, face, false, mood, hat), nod, false, Math.max(0.1, p.rim / size));
}

function monkey(p: Pen, c: Colors, sign: number, mood: number) {
  p.curve(c.fur, 0.045, [[0.1, -0.06], [0.28, -0.08], [0.3, -0.26], [0.2, -0.3]]);
  p.ball(c.fur, 0, -0.16, 0.13, 0.17);
  p.ball(c.paper, 0.01, -0.15, 0.075, 0.11);
  for (const side of [-1, 1]) p.limb(c.fur, [[side * 0.06, -0.04], [side * 0.16, -0.02]], [0.04, 0.03]);
  slate(p, c, 0, -0.13, 0.13, sign, -0.08);
  for (const side of [-1, 1]) p.limb(c.fur, [[side * 0.09, -0.26], [side * 0.17, -0.18], [side * 0.11, -0.12]], [0.03, 0.028, 0.024]);
  for (const side of [-1, 1]) { p.ball(c.fur, side * 0.13, -0.41, 0.045); p.disc(c.paper, side * 0.13, -0.41, 0.022); }
  p.ball(c.fur, 0, -0.42, 0.115, 0.11);
  p.disc(c.paper, 0, -0.395, 0.085, 0.075);
  for (const x of [-0.035, 0.035]) p.disc(c.slate, x, -0.42, 0.013, 0.017);
  if (mood % 2) p.disc(c.slate, 0, -0.36, 0.018, 0.022);
  else p.arc(c.slate, 0.013, 0, -0.38, 0.035, 0.3, Math.PI - 0.3);
}
function goat(p: Pen, c: Colors) {
  for (const x of [-0.24, -0.15, 0.13, 0.22]) p.limb(c.paper, [[x, -0.24], [x, -0.03]], [0.032, 0.022]);
  p.blob(c.paper, [[-0.32, -0.36], [-0.2, -0.46], [0.12, -0.44], [0.28, -0.5], [0.3, -0.32], [0.16, -0.2], [-0.2, -0.2], [-0.32, -0.26]]);
  p.blob(c.fur, [[-0.2, -0.455], [0.0, -0.45], [0.02, -0.3], [-0.16, -0.28]], 0);
  p.limb(c.paper, [[-0.31, -0.38], [-0.4, -0.46]], [0.03, 0.014]);
  for (const x of [0.27, 0.33]) p.curve(c.barkDark, 0.035, [[x, -0.68], [x - 0.05, -0.8], [x - 0.13, -0.84]]);
  p.ball(c.paper, 0.22, -0.6, 0.08, 0.03, 0.4);
  p.limb(c.paper, [[0.26, -0.46], [0.31, -0.6], [0.46, -0.54]], [0.085, 0.085, 0.045]);
  p.disc(c.slate, 0.345, -0.61, 0.017, 0.02);
  p.facet(c.fur, [0.39, -0.5], [0.46, -0.5], [0.43, -0.37]);
  p.poly(c.yellow, [[0.44, -0.56], [0.66, -0.64], [0.7, -0.46], [0.6, -0.5], [0.56, -0.44], [0.5, -0.5]]);
  p.curve(c.slate, 0.014, [[0.54, -0.55], [0.58, -0.58], [0.63, -0.54]]);
}
function parrot(p: Pen, c: Colors, color: string, fly = false) {
  p.limb(color, [[-0.02, -0.06], [-0.05, 0.12], [-0.08, 0.26]], [0.05, 0.03, 0.012]);
  p.ball(color, 0, -0.1, 0.075, 0.12, 0.2);
  p.ball(c.leafDark, fly ? -0.1 : -0.03, fly ? -0.14 : -0.07, fly ? 0.16 : 0.045, fly ? 0.05 : 0.1, fly ? 0.5 : 0.25);
  p.ball(color, 0.035, -0.22, 0.068);
  p.arc(c.red, 0.022, 0.03, -0.2, 0.06, 0.6, 2.3);
  p.form(c.red, (g) => { g.moveTo(0.085, -0.255); g.quadraticCurveTo(0.17, -0.24, 0.125, -0.165); g.quadraticCurveTo(0.11, -0.2, 0.08, -0.2); g.closePath(); });
  p.disc(c.slate, 0.055, -0.235, 0.012);
}
const bag = (p: Pen, c: Colors, x: number, y: number, color: string) => {
  p.line(c.barkDark, 0.03, [x - 0.03, y - 0.2], [x + 0.03, y - 0.2]);
  p.curve(color, 0.022, [[x - 0.07, y], [x, y - 0.2], [x + 0.07, y]]);
  p.box(color, x - 0.1, y, 0.2, 0.19, [0.02, 0.02, 0.06, 0.06]);
  for (let k = 0; k < 3; k++) p.facet(c.paper, [x - 0.08 + k * 0.055, y + 0.12], [x - 0.03 + k * 0.055, y + 0.12], [x - 0.055 + k * 0.055, y + 0.05]);
};
const mat = (p: Pen, color: string, trim: string, x: number, y: number, w: number) => {
  p.poly(color, [[x - w * 0.46, y - 0.09], [x + w * 0.46, y - 0.09], [x + w * 0.54, y + 0.07], [x - w * 0.54, y + 0.07]], 0.016);
  const n = Math.round(w / 0.11);
  for (let k = 0; k < n; k++) p.line(trim, 0.024, [x + w * 0.92 * ((k + 0.5) / n - 0.5), y - 0.075], [x + w * 1.08 * ((k + 0.5) / n - 0.5), y + 0.055]);
};

interface Class {
  c: Colors;
  /** Clothes of the k-th pupil and of the teacher */
  pupil: (k: number) => Wear;
  teacher: Wear;
  elder: Wear;
  /** Is the k-th place taken today? */
  here: (k: number) => boolean;
  serial: number;
}

/** A row of pupils on a mat, all looking to one side */
function bench(p: Pen, k: Class, places: readonly number[], y: number, face: number, from: number, size = 0.82) {
  places.forEach((x, i) => {
    if (!k.here(from + i)) return;
    const wear = k.pupil(from + i);
    const kind = wrap(from + i * 2 + k.serial, 4);
    p.at(x, y, size, (q) => sitter(q, wear, {
      face: face * (kind === 3 ? 0.2 : 0.6), mood: (['smile', 'open', 'calm', 'laugh'] as const)[kind],
      hands: kind === 1 ? [[-0.12, -0.16], [0.2, -0.72]] : [[-0.13, -0.16], [0.13, -0.16]],
      lap: (h) => (kind === 1 ? undefined : slate(h, k.c, 0, -0.16, 0.14, k.serial + i + from)),
    }));
  });
}
const standing = (p: Pen, wear: Wear, x: number, y: number, face: number, hands: readonly [Dot, Dot], extra: Extras = {}, size = 1) => p.at(x, y, size, (q) => drawPerson(q, wear, posed({ face, hands, feet: [[-0.055, 0], [0.065, 0]] }), extra));
/** The end of a sari over the shoulder */
const drape = (color: string, trim: string) => (t: Pen) => { t.form(color, (g) => { g.moveTo(-0.075, 0.0); g.quadraticCurveTo(0, 0.02, 0.09, 0.24); g.lineTo(0.05, 0.31); g.quadraticCurveTo(-0.02, 0.14, -0.09, 0.09); g.closePath(); }, 0.012); t.line(trim, 0.014, [-0.08, 0.08], [0.0, 0.16], [0.05, 0.28]); };

/** The rooms are 2.1 wide, x = 0 is the middle, y = 0 the ground */
const LESSONS: readonly ((p: Pen, k: Class) => void)[] = [
  (p, k) => { // A fish on a root
    p.limb(k.c.bark, [[0.62, -2.1], [0.56, -1.2], [0.62, -0.02]], [0.2, 0.25, 0.1]);
    p.at(0.58, -1.02, 0.32, (q) => SIGNS[0](q, k.c.chalk));
    mat(p, k.c.rose, k.c.red, -0.42, 0.02, 1.0);
    standing(p, k.teacher, 0.16, -0.08, 0.7, [[-0.16, -0.5], [0.26, -0.92]], { mood: 'open', torso: drape(k.c.orange, k.c.yellow) });
    bench(p, k, [-0.72, -0.36], -0.1, 1, 0, 0.8);
    bench(p, k, [-0.56, -0.2, 0.2], 0.16, 1, 2);
  },
  (p, k) => { // The monkeys copy
    p.limb(k.c.bark, [[-1.0, -1.18], [-0.3, -1.08], [0.4, -1.12], [1.0, -1.24]], [0.09, 0.07, 0.065, 0.08]);
    for (const [i, x] of [-0.62, -0.22, 0.2, 0.6].entries()) if (k.here(i + 6) || i === 1) p.at(x, -1.17 - (i % 3 ? 0 : 0.03), 0.95, (q) => monkey(q, k.c, k.serial + i, i), 0, i % 2 === 1);
    mat(p, k.c.yellow, k.c.orange, -0.05, 0.05, 1.5);
    bench(p, k, [-0.6, -0.18, 0.24, 0.66], 0.1, 0, 0);
  },
  (p, k) => { // The goat hands in its homework
    p.at(-0.4, 0.06, 1.12, (q) => goat(q, k.c));
    standing(p, k.teacher, 0.62, 0, -0.7, [[-0.24, -0.56], [0.06, -0.86]], { mood: 'open', torso: drape(k.c.green, k.c.yellow) }, 1.02);
    mat(p, k.c.blue, k.c.paper, 0.3, 0.2, 0.9);
    bench(p, k, [0.02, 0.38, 0.74], 0.22, -1, 0, 0.78);
    p.box(k.c.wood, -0.92, -0.26, 0.26, 0.28, 0.02);
    for (let i = 0; i < 4; i++) p.flat([k.c.red, k.c.paper, k.c.blue, k.c.yellow][i], -0.9 + (i % 2) * 0.02, -0.33 - i * 0.055, 0.21, 0.05);
  },
  (p, k) => { // The swing
    const tilt = 0.3 - (k.serial % 2) * 0.6;
    p.at(-0.1, -2.1, 1, (q) => {
      for (const x of [-0.16, 0.16]) q.line(k.c.barkLight, 0.032, [x, 0], [x, 1.62]);
      q.box(k.c.wood, -0.24, 1.6, 0.48, 0.055, 0.02);
      q.at(0, 2.02, 0.95, (h) => drawPerson(h, k.pupil(0), posed({ hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.17, -0.84], [0.17, -0.84]], feet: [[0.17, -0.24], [0.3, -0.3]], face: 0.4, legs: [-1, -1] }), { mood: 'laugh' }));
    }, tilt);
    if (k.here(1)) standing(p, k.pupil(1), tilt > 0 ? 0.62 : -0.72, 0.02, tilt > 0 ? -0.7 : 0.7, tilt > 0 ? [[-0.26, -0.66], [-0.22, -0.56]] : [[0.22, -0.56], [0.26, -0.66]], { mood: 'open' }, 0.74);
    mat(p, k.c.orange, k.c.yellow, tilt > 0 ? -0.58 : 0.6, 0.2, 0.62);
    bench(p, k, tilt > 0 ? [-0.76, -0.4] : [0.42, 0.78], 0.22, tilt, 2);
  },
  (p, k) => { // Never too late
    mat(p, k.c.red, k.c.yellow, 0, 0.08, 1.5);
    p.at(-0.28, 0.06, 1.12, (q) => sitter(q, k.elder, { face: 0.4, mood: 'smile', hands: [[-0.1, -0.14], [0.14, -0.2]], lap: (h) => slate(h, k.c, 0.02, -0.17, 0.17, 1) }));
    p.at(0.3, 0.1, 0.86, (q) => sitter(q, k.pupil(0), { face: -0.7, mood: 'open', hands: [[-0.3, -0.24], [0.12, -0.16]] }));
    p.line(k.c.chalk, 0.03, [0.03, -0.12], [0.0, -0.16]);
    if (k.here(1)) standing(p, k.pupil(1), 0.72, -0.05, -0.6, [[-0.12, -0.4], [0.1, -0.4]], { mood: 'smile' }, 0.76);
    if (k.here(2)) standing(p, k.pupil(2), -0.78, -0.05, 0.6, [[-0.06, -0.62], [0.2, -0.96]], { mood: 'laugh' }, 0.76);
  },
  (p, k) => { // The song
    mat(p, k.c.green, k.c.yellow, 0.1, 0.12, 1.4);
    p.at(-0.6, 0.02, 1.04, (q) => sitter(q, k.teacher, { face: 0.6, mood: 'closed', hands: [[-0.02, -0.24], [0.22, -0.24]], lap: () => undefined }));
    for (const [x, r] of [[-0.66, 0.1], [-0.4, 0.12]]) { p.box(x < -0.5 ? k.c.red : k.c.blue, x - r * 0.9, -0.17, r * 1.8, 0.24, 0.05); p.ball(k.c.paper, x, -0.18, r, 0.035); p.disc(k.c.slate, x, -0.18, r * 0.4, 0.014); }
    [0.02, 0.38, 0.74].forEach((x, i) => { if (k.here(i)) p.at(x, 0.02 + (i % 2) * 0.12, 0.84, (q) => sitter(q, k.pupil(i), { face: -0.5, mood: 'open', hands: i % 2 ? [[-0.16, -0.7], [0.18, -0.7]] : [[-0.03, -0.3], [0.03, -0.3]] })); });
    for (const [x, y, s] of [[-0.12, -1.06, 1], [0.24, -1.24, 0.8], [0.6, -1.04, 1]]) p.at(x, y, s, (q) => { q.disc(k.c.red, 0, 0, 0.055, 0.042, -0.4); q.line(k.c.red, 0.024, [0.045, -0.01], [0.045, -0.2], [0.13, -0.16]); });
  },
  (p, k) => { // How many mangoes are left
    mat(p, k.c.violet, k.c.rose, 0, 0.1, 1.5);
    for (const [i, x] of [-0.3, -0.12, 0.06, 0.24].entries()) for (let n = 0; n <= i; n++) p.ball(i % 2 ? k.c.orange : k.c.yellow, x + (n % 2) * 0.07 - 0.02, 0.12 - Math.floor(n / 2) * 0.09, 0.05, 0.043);
    p.at(-0.66, 0.08, 0.86, (q) => sitter(q, k.pupil(0), { face: 0.7, mood: 'calm', hands: [[0.24, -0.18], [0.02, -0.5]] }));
    if (k.here(1)) p.at(0.66, 0.08, 0.86, (q) => sitter(q, k.pupil(1), { face: -0.7, mood: 'laugh', hands: [[-0.06, -0.48], [0.1, -0.2]] }));
    p.ball(k.c.orange, 0.62, -0.32, 0.05, 0.043);
    standing(p, k.teacher, 0.0, -0.12, 0, [[-0.2, -0.6], [0.2, -0.6]], { mood: 'smile', torso: drape(k.c.blue, k.c.paper) });
    if (k.here(2)) p.at(-0.34, -0.08, 0.72, (q) => sitter(q, k.pupil(2), { face: 0.4, mood: 'open' }));
    if (k.here(3)) p.at(0.38, -0.08, 0.72, (q) => sitter(q, k.pupil(3), { face: -0.4, mood: 'smile' }));
  },
  (p, k) => { // Quiet reading, and one who is only resting the eyes
    mat(p, k.c.blue, k.c.yellow, 0, 0.1, 1.6);
    [-0.68, -0.24, 0.2].forEach((x, i) => { if (k.here(i) || !i) p.at(x, 0.06 + (i % 2) * 0.08, 0.86, (q) => sitter(q, k.pupil(i), { face: 0.2 - i * 0.2, mood: i === 1 ? 'open' : 'calm', nod: 0.1, hands: [[-0.15, -0.2], [0.15, -0.2]], lap: (h) => { h.poly([k.c.red, k.c.green, k.c.orange][i], [[-0.2, -0.28], [0, -0.23], [0.2, -0.28], [0.2, -0.1], [0, -0.05], [-0.2, -0.1]]); h.poly(k.c.paper, [[-0.17, -0.28], [0, -0.24], [0.17, -0.28], [0.17, -0.13], [0, -0.09], [-0.17, -0.13]], 0.01); h.line(k.c.slate, 0.01, [0, -0.24], [0, -0.09]); } })); });
    p.at(0.68, 0.08, 0.9, (q) => sitter(q, k.pupil(4), { face: -0.3, mood: 'closed', nod: 0.4, hands: [[-0.1, -0.12], [0.1, -0.12]] }));
    for (let i = 0; i < 3; i++) p.disc(k.c.paper, 0.84 + i * 0.05, -0.66 - i * 0.12, 0.02 + i * 0.012);
  },
];

export const banyanRootClassroom: PatternGenerator = {
  name: 'banyan-root-classroom',
  displayName: 'Banyan Root Classroom',
  description:
    'School under a giant banyan tree: roots hang down like curtains and make rooms, and a class sits in each. A teacher draws a fish on a root, monkeys copy, a goat hands in its homework, somebody swings and a grandmother learns the first signs.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const roots = getParam(options, paramDefs, 'roots');
    const pupils = getParam(options, paramDefs, 'pupils');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.262, 78) * getParam(options, paramDefs, 'treeSize');
    const [slideX, slideY, firstLesson] = rolls(forkRand(rand), 3);
    const roomAt = forkPlaces(rand);
    const pillarAt = forkPlaces(rand);
    const rootAt = forkPlaces(rand);
    const leafAt = forkPlaces(rand);
    const wardrobe = forkRand(rand);

    const bark = single ? lerpColor(ink, pale, night ? 0.5 : 0.36) : lerpColor(near(look, 24, 0.5), ink, night ? 0.14 : 0.1);
    const c: Colors = {
      bark,
      barkLight: light(look, bark, 0.26),
      barkDark: deep(look, bark, 0.34),
      leaf: near(look, 140, night ? 0.34 : 0.38),
      leafLight: near(look, 110, night ? 0.5 : 0.56),
      leafDark: near(look, 155, night ? 0.24 : 0.27),
      slate: lerpColor(ink, pale, 0.06),
      chalk: pale,
      red: near(look, 6, 0.48),
      yellow: near(look, 46, 0.8),
      orange: near(look, 26, 0.64),
      blue: near(look, 214, 0.34),
      green: near(look, 150, 0.4),
      rose: near(look, 350, 0.7),
      violet: near(look, 290, 0.36),
      wood: single ? toned(look, look.brights[0], 0.42) : lerpColor(near(look, 34, 0.6), ink, 0.1),
      paper: pale,
      fur: single ? toned(look, look.brights[0], 0.44) : lerpColor(near(look, 26, 0.56), ink, 0.12),
      cloths: single ? [0.08, 0.5, 0.9, 0.28].map((level) => lerpColor(ink, pale, level)) : [near(look, 6, 0.5), near(look, 214, 0.36), near(look, 46, 0.8), near(look, 290, 0.38), near(look, 26, 0.64), near(look, 350, 0.72), near(look, 205, 0.6), pale],
    };
    const walls = single
      ? (night ? [0.14, 0.2, 0.08] : [0.95, 0.86, 0.9]).map((level) => lerpColor(ink, pale, level))
      : night ? [near(look, 214, 0.24), near(look, 285, 0.24), near(look, 200, 0.2), near(look, 6, 0.22)] : [lerpColor(near(look, 46, 0.86), pale, 0.45), lerpColor(near(look, 205, 0.76), pale, 0.4), lerpColor(near(look, 20, 0.76), pale, 0.45), lerpColor(near(look, 110, 0.72), pale, 0.35)];
    const earth = single ? lerpColor(ink, pale, night ? 0.3 : 0.7) : night ? lerpColor(near(look, 24, 0.32), ink, 0.3) : lerpColor(near(look, 40, 0.74), near(look, 24, 0.6), 0.35);
    const skins = single ? look.skins : [look.skins[1], look.skins[2], look.skins[3], look.skins[4]];
    const dressed = { ...look, skins, hairs: look.hairs.slice(0, 3) };
    const clothes = Array.from({ length: 24 }, (_, k): Wear => {
      const wear = wearOf(dressed, wardrobe, walls[0], c.cloths);
      return { ...wear, child: k % 6 !== 5, beard: k % 6 === 5 ? wear.beard : 0, style: [3, 0, 7, 5, 1, 2][k % 6], cut: k % 2 ? 'trousers' : 'dress', wide: 1 };
    });
    const teachers = Array.from({ length: 4 }, (_, k): Wear => ({ ...wearOf(dressed, wardrobe, walls[1], c.cloths), cut: k % 2 ? 'coat' : 'dress', style: k % 2 ? 7 : 1, beard: k % 2 ? 1 : 0, child: false, specs: k < 2, cloth: 2, wide: 1.05 }));
    const elder: Wear = { ...wearOf(dressed, wardrobe, walls[2], c.cloths), hair: single ? pale : lerpColor(pale, ink, 0.12), style: 1, cut: 'dress', beard: 0, specs: true, child: false, cloth: 3 };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const pen = new Pen(ctx, look, unit, 0.018);

    const ROOM = 2.12;
    const ROW = 3.14;
    const HIGH = 1.86;
    const slots = (step: number, margin: number, shift: number, draw: (x: number, k: number) => void) => {
      for (let k = Math.floor((-halfX - margin) / step - shift) - 1; (k + shift) * step < halfX + margin; k++) if ((k + shift) * step > -halfX - margin) draw((k + shift) * step, k);
    };
    for (let row = Math.floor(-halfY / ROW) - 2; ; row++) {
      const ground = (row + (slideY - 0.5) * 0.3) * ROW + 1.12;
      const roof = ground - HIGH;
      if (roof - 1.1 > halfY) break;
      if (ground + 0.9 < -halfY) continue;
      const shift = slideX + (wrap(row, 2) ? 0.5 : 0);
      slots(ROOM, 1.2, shift + 0.5, (x, k) => {
        pen.flat(walls[wrap(k + row * 2, walls.length)], x - ROOM / 2 - 0.01, roof - 0.3, ROOM + 0.02, HIGH + 0.3);
        const own = rolls(roomAt(row, k + 900), 5);
        // Roots far behind, and the sun between them
        for (let i = 0; i < 5; i++) { const rx = x + (i - 2) * 0.42 + own[i] * 0.2; pen.line(lerpColor(walls[wrap(k + row * 2, walls.length)], bark, 0.24), 0.05 + own[i] * 0.06, [rx, roof - 0.2], [rx + 0.05, roof + 1.0], [rx - 0.03, ground - 0.1]); }
        for (let i = 0; i < 2; i++) { const bx = x - 0.5 + i * 0.8 + own[i] * 0.2; pen.facet(withAlpha(single ? pale : near(look, 46, 0.9), night ? 0.12 : 0.36), [bx, roof - 0.1], [bx + 0.2, roof - 0.1], [bx - 0.1, ground], [bx - 0.5, ground]); }
      });
      pen.flat(earth, -halfX - 1, ground - 0.2, halfX * 2 + 2, 1.4);
      pen.line(deep(look, earth, 0.4), 0.018, [-halfX - 1, ground - 0.2], [halfX + 1, ground - 0.2]);
      slots(0.55, 0.5, shift, (x, k) => {
        const own = rolls(rootAt(row, k + 700), 3);
        pen.disc(light(look, earth, night ? 0.14 : 0.34), x + own[0] * 0.3, ground + own[1] * 0.4 - 0.1, 0.16 + own[2] * 0.12, 0.035 + own[2] * 0.02);
      });
      slots(ROOM, 1.2, shift + 0.5, (x, k) => {
        const own = rolls(roomAt(row, k), 10);
        const serial = wrap(k * 3 + row * 5 + Math.floor(firstLesson * 8), 24);
        pen.at(x, ground, 1, (p) => LESSONS[serial % LESSONS.length](p, { c, pupil: (i) => clothes[wrap(serial * 5 + i * 7, 24)], teacher: teachers[wrap(k + row, 4)], elder, here: (i) => own[wrap(i, 10)] < pupils, serial }), 0, own[9] < 0.3);
      });
      // Pillars: many roots that have grown together
      slots(ROOM, 0.8, shift, (x, k) => {
        const own = rolls(pillarAt(row, k), 9);
        for (const i of [0, 4, 1, 3, 2]) {
          const side = (i - 2) / 2;
          const w = 0.055 + own[i] * 0.05 + (i === 2 ? 0.05 : 0);
          const bend = Math.sin(i * 2 + own[5] * 6) * 0.06;
          pen.limb([c.bark, c.barkDark, c.barkLight, c.barkDark, c.bark][i], [[x + side * 0.16, roof - 0.3], [x - side * 0.05 + bend, roof + 0.7], [x + side * 0.13, ground - 0.7], [x + side * (0.26 + own[i] * 0.1), ground + 0.05]], [w * 0.9, w, w, w * 0.7]);
        }
        for (const side of [-1, 1]) pen.limb(c.bark, [[x + side * 0.12, ground - 0.62], [x + side * 0.22, ground - 0.2], [x + side * 0.36, ground - 0.01], [x + side * 0.56, ground + 0.07]], [0.05, 0.06, 0.045, 0.015]);
        for (let i = 0; i < 3; i++) pen.curve(c.barkDark, 0.016, [[x - 0.1 + i * 0.07, roof + 0.3 + own[i] * 0.4], [x - 0.07 + i * 0.07, roof + 0.7], [x - 0.09 + i * 0.07, roof + 1.0 + own[i + 1] * 0.3]]);
        if (own[6] < 0.75) pen.at(x + 0.05, ground - 0.86, 1, (p) => bag(p, c, 0, 0, c.cloths[wrap(k + row, c.cloths.length)]));
        if (own[7] < 0.5) pen.at(x - 0.15, roof + 0.62, 1.1, (p) => parrot(p, c, k % 2 ? c.leafLight : c.green), 0, own[8] < 0.5);
      });
      // Curtains of young roots
      slots(0.15, 0.3, shift, (x, k) => {
        const own = rolls(rootAt(row, k), 5);
        if (own[0] > roots) return;
        const long = 0.2 + own[1] ** 1.6 * (0.3 + roots * 0.6);
        const at = x + own[2] * 0.1;
        pen.limb(own[3] < 0.5 ? c.bark : c.barkLight, [[at, roof - 0.2], [at + (own[4] - 0.5) * 0.06, roof + long * 0.5], [at + (own[2] - 0.5) * 0.08, roof + long]], [0.026, 0.022, 0.008], 0.012);
        for (const side of [-1, 1]) pen.line(c.barkDark, 0.01, [at + (own[2] - 0.5) * 0.08, roof + long - 0.02], [at + (own[2] - 0.5) * 0.08 + side * 0.03, roof + long + 0.05]);
      });
      // The crown
      const crown = (dy: number, size: number, color: string, id: number, step: number) => slots(step, 0.6, shift + id * 0.31, (x, k) => {
        const own = rolls(leafAt(row * 8 + id, k), 4);
        pen.ball(color, x + (own[0] - 0.5) * 0.1, roof + dy + (own[1] - 0.5) * 0.12, size * (0.9 + own[2] * 0.3), size * (0.62 + own[3] * 0.2), 0, 0.02);
      });
      crown(-0.6, 0.38, c.leafDark, 0, 0.56);
      pen.flat(c.leafDark, -halfX - 1, roof - 0.62, halfX * 2 + 2, 0.52);
      crown(-0.4, 0.36, c.leaf, 1, 0.58);
      crown(-0.12, 0.3, c.leafDark, 2, 0.44);
      slots(0.2, 0.3, shift, (x, k) => {
        const own = rolls(leafAt(row, k + 4000), 6);
        for (let i = 0; i < 2; i++) {
          const [lx, ly, turn] = [x + own[i] * 0.2, roof - 0.82 + own[2 + i] * 0.82, (own[4 + i] - 0.5) * 2.4];
          pen.at(lx, ly, 1, (p) => { p.disc(i ? c.leafLight : own[0] < 0.5 ? c.leaf : c.leafLight, 0, 0, 0.09, 0.045); p.line(c.leafDark, 0.01, [-0.07, 0], [0.08, 0]); }, turn);
        }
        if (own[0] < 0.18) for (const dx of [-0.03, 0.03]) pen.ball(c.red, x + dx, roof - 0.5 + own[1] * 0.4, 0.032);
      });
      slots(3.3, 0.5, shift + 0.7, (x, k) => {
        const own = rolls(leafAt(row, k + 9000), 2);
        pen.at(x + own[0] * 0.5, roof - 0.5, 1.15, (p) => parrot(p, c, own[1] < 0.5 ? c.yellow : c.leafLight, true), -0.3, own[1] < 0.3);
      });
    }
    ctx.restore();
  },
};
