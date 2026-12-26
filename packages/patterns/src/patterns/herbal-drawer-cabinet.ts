import { type ParamDef, type PatternGenerator, type PatternOptions, contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'drawerSize', label: 'Drawer Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'contents', label: 'Contents (mostly closed to wide open)', min: 0.25, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'shop', label: 'Shop (quiet to busy)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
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

interface Paints {
  red: string;
  rose: string;
  orange: string;
  yellow: string;
  green: string;
  leaf: string;
  blue: string;
  sky: string;
  violet: string;
  lilac: string;
  wood: string;
  clay: string;
  dark: string;
  grey: string;
  brass: string;
}

function paintsOf(look: Look): Paints {
  const { ink, pale } = look;
  return {
    red: near(look, 6, 0.42),
    rose: near(look, 350, 0.66),
    orange: near(look, 26, 0.6),
    yellow: near(look, 45, 0.76),
    green: near(look, 145, 0.42),
    leaf: near(look, 120, 0.6),
    blue: near(look, 214, 0.4),
    sky: near(look, 205, 0.68),
    violet: near(look, 290, 0.38),
    lilac: near(look, 285, 0.64),
    wood: look.single ? toned(look, look.brights[0], 0.56) : lerpColor(near(look, 40, 0.56), near(look, 8, 0.5), 0.4),
    clay: look.single ? toned(look, look.brights[0], 0.42) : lerpColor(near(look, 26, 0.42), ink, 0.12),
    dark: lerpColor(ink, pale, 0.09),
    grey: lerpColor(ink, pale, 0.62),
    brass: near(look, 44, 0.72),
  };
}

// ── Things that lie in heaps: each about one unit high, from the middle ─────────

interface Thing {
  /** Stands upright, or lies in any direction */
  stands: boolean;
  /** Space it needs beside the next one */
  wide: number;
  draw: (p: Pen, c: Paints, roll: number) => void;
}

const leafShape = (p: Pen, color: string, x: number, y: number, long: number, turn: number, fat = 0.3) =>
  p.at(x, y, long, (q) => {
    q.form(color, (c) => { c.moveTo(0, 0); c.quadraticCurveTo(0.45, -fat * 1.4, 1, 0); c.quadraticCurveTo(0.45, fat * 1.4, 0, 0); });
    if (q.pixel > 16) q.line(deep(p.look, color, 0.4), 0.05, [0.1, 0], [0.82, 0]);
  }, turn, false, p.rim / long);

const THINGS: readonly Thing[] = [
  { stands: false, wide: 0.42, draw: (p, c, roll) => { // Petals
    const color = roll < 0.6 ? c.rose : roll < 0.85 ? c.red : p.look.pale;
    p.blob(color, [[0, 0.42], [-0.34, 0.12], [-0.36, -0.24], [-0.1, -0.36], [0, -0.26], [0.12, -0.36], [0.36, -0.22], [0.32, 0.14]]);
    p.curve(deep(p.look, color, 0.22), 0.05, [[0, 0.3], [-0.03, 0.05], [0, -0.14]]);
  } },
  { stands: true, wide: 0.62, draw: (p, c, roll) => { // A root that looks cross
    for (const [x, y, t] of [[-0.12, -0.3, -2.2], [0, -0.34, -1.57], [0.12, -0.3, -0.9]]) leafShape(p, c.green, x, y, 0.4, t);
    p.limb(c.clay, [[-0.2, 0.16], [-0.32, 0.36], [-0.28, 0.56]], [0.1, 0.07, 0.03]);
    p.limb(c.clay, [[0.18, 0.16], [0.26, 0.38], [0.36, 0.52]], [0.1, 0.06, 0.03]);
    p.limb(c.clay, [[-0.24, -0.06], [-0.44, 0.02], [-0.46, -0.16]], [0.07, 0.05, 0.02]);
    p.blob(c.clay, [[0, -0.36], [0.24, -0.26], [0.28, 0.02], [0.2, 0.3], [0, 0.36], [-0.22, 0.28], [-0.28, 0], [-0.22, -0.28]]);
    for (const s of [-1, 1]) {
      p.disc(p.look.pale, s * 0.1, -0.06, 0.065);
      p.disc(p.look.ink, s * 0.1 + (roll - 0.5) * 0.05, -0.05, 0.035);
      p.line(p.look.ink, 0.045, [s * 0.18, -0.19], [s * 0.05, -0.13]);
    }
    p.arc(p.look.ink, 0.04, 0, 0.17, 0.07, Math.PI * 1.15, Math.PI * 1.85);
  } },
  { stands: false, wide: 0.46, draw: (p, c, roll) => { // Buttons
    const color = pick([c.blue, c.red, c.yellow, p.look.pale, c.violet], roll);
    p.ball(color, 0, 0, 0.34);
    p.arc(deep(p.look, color, 0.35), 0.045, 0, 0, 0.24, 0, TAU);
    for (const [x, y] of [[-0.08, -0.08], [0.08, -0.08], [-0.08, 0.08], [0.08, 0.08]]) p.disc(p.look.ink, x, y, 0.04);
  } },
  { stands: false, wide: 0.46, draw: (p, c) => { // Acorns
    p.blob(c.orange, [[-0.24, -0.06], [0.24, -0.06], [0.2, 0.24], [0, 0.44], [-0.2, 0.24]]);
    p.form(c.clay, (k) => { k.moveTo(-0.3, -0.02); k.quadraticCurveTo(-0.28, -0.32, 0, -0.32); k.quadraticCurveTo(0.28, -0.32, 0.3, -0.02); k.closePath(); });
    p.line(c.clay, 0.08, [0, -0.32], [0.05, -0.46]);
    p.line(light(p.look, c.orange), 0.05, [-0.1, 0.08], [-0.08, 0.22]);
  } },
  { stands: true, wide: 0.56, draw: (p, c, roll) => { // Mushrooms
    const cap = roll < 0.7 ? c.red : c.orange;
    p.form(p.look.pale, (k) => { k.moveTo(-0.1, -0.1); k.quadraticCurveTo(-0.08, 0.3, -0.16, 0.5); k.lineTo(0.16, 0.5); k.quadraticCurveTo(0.08, 0.3, 0.1, -0.1); k.closePath(); });
    p.form(cap, (k) => { k.moveTo(-0.42, -0.04); k.bezierCurveTo(-0.36, -0.56, 0.36, -0.56, 0.42, -0.04); k.quadraticCurveTo(0, 0.1, -0.42, -0.04); });
    for (const [x, y, r] of [[-0.18, -0.2, 0.07], [0.04, -0.32, 0.06], [0.2, -0.16, 0.07], [0, -0.1, 0.045]]) p.disc(p.look.pale, x, y, r, r * 0.8);
  } },
  { stands: true, wide: 0.36, draw: (p, c, roll) => { // Feathers
    const color = pick([c.blue, c.green, p.look.pale, c.orange], roll);
    p.form(color, (k) => { k.moveTo(0, 0.36); k.bezierCurveTo(-0.32, 0.1, -0.24, -0.4, 0.06, -0.54); k.bezierCurveTo(0.26, -0.3, 0.24, 0.12, 0, 0.36); });
    p.curve(deep(p.look, color, 0.5), 0.045, [[0, 0.58], [0, 0.1], [0.05, -0.44]]);
    for (const y of [-0.2, 0, 0.18]) p.line(deep(p.look, color, 0.4), 0.03, [0.01, y], [-0.15, y - 0.12]);
    p.disc(c.yellow, 0.03, -0.24, 0.09, 0.12);
    p.disc(c.violet, 0.03, -0.24, 0.045, 0.06);
  } },
  { stands: true, wide: 0.66, draw: (p, c, roll) => { // Snails
    const shell = roll < 0.5 ? c.yellow : c.rose;
    p.limb(c.grey, [[0.34, 0.4], [0, 0.42], [-0.32, 0.36], [-0.38, 0.04]], [0.05, 0.1, 0.1, 0.08]);
    for (const x of [-0.45, -0.32]) { p.line(c.grey, 0.04, [-0.38, 0.04], [x, -0.18]); p.disc(p.look.ink, x, -0.2, 0.045); }
    p.ball(shell, 0.08, 0.1, 0.33);
    p.stroke(deep(p.look, shell, 0.45), 0.055, (k) => { for (let i = 0; i < 20; i++) k.lineTo(...polar(0.03 + i * 0.0125, i * 0.62, 0.08, 0.1)); });
  } },
  { stands: false, wide: 0.44, draw: (p, c, roll) => { // Eggs
    const color = pick([c.sky, p.look.pale, c.leaf], roll);
    p.form(color, (k) => { k.moveTo(0, -0.4); k.bezierCurveTo(0.3, -0.36, 0.42, 0.36, 0, 0.36); k.bezierCurveTo(-0.42, 0.36, -0.3, -0.36, 0, -0.4); });
    for (let i = 0; i < 9; i++) p.disc(deep(p.look, color, 0.5), ...polar(0.05 + ((i * 0.37) % 1) * 0.18, i * 2.4, 0, 0.04), 0.028);
  } },
  { stands: false, wide: 0.52, draw: (p, c) => { // Star anise
    for (let k = 0; k < 8; k++) leafShape(p, c.clay, 0, 0, 0.42, (k / 8) * TAU, 0.2);
    for (let k = 0; k < 8; k++) p.disc(c.yellow, ...polar(0.24, (k / 8) * TAU), 0.045);
    p.disc(p.look.ink, 0, 0, 0.06);
  } },
  { stands: true, wide: 0.56, draw: (p, c) => { // Cinnamon in bundles
    for (const x of [-0.18, 0, 0.18]) {
      p.box(c.clay, x - 0.095, -0.44 + Math.abs(x) * 0.4, 0.19, 1, 0.04);
      p.ball(light(p.look, c.clay, 0.3), x, -0.42 + Math.abs(x) * 0.4, 0.095, 0.05);
      p.arc(p.look.ink, 0.03, x, -0.42 + Math.abs(x) * 0.4, 0.04, 0, 4);
    }
    p.line(c.red, 0.09, [-0.28, 0.08], [0.28, 0.08]);
    for (const s of [-1, 1]) p.blob(c.red, [[0, 0.08], [s * 0.2, -0.04], [s * 0.2, 0.18]]);
  } },
  { stands: true, wide: 0.3, draw: (p, c) => { // Lavender
    p.line(c.green, 0.05, [0, 0.56], [0, -0.1]);
    for (let k = 0; k < 6; k++) for (const s of [-1, 1]) p.ball(k % 2 ? c.violet : c.lilac, s * 0.07, 0.02 - k * 0.085, 0.075, 0.06, s * 0.5, p.rim * 0.6);
    p.ball(c.violet, 0, -0.5, 0.06, 0.08);
  } },
  { stands: true, wide: 0.5, draw: (p, c) => { // Poppy heads
    p.line(c.green, 0.06, [0.02, 0.56], [0, 0.02]);
    p.ball(c.leaf, 0, -0.12, 0.25, 0.24);
    for (const x of [-0.1, 0.02, 0.13]) p.curve(deep(p.look, c.leaf, 0.35), 0.03, [[x * 0.5, -0.32], [x * 1.3, -0.12], [x * 0.5, 0.08]]);
    p.form(c.clay, (k) => { for (let i = 0; i < 9; i++) k.lineTo(-0.22 + i * 0.055, i % 2 ? -0.44 : -0.36); k.lineTo(0.12, -0.3); k.lineTo(-0.12, -0.3); k.closePath(); });
  } },
  { stands: true, wide: 0.5, draw: (p, c, roll) => { // Bottles
    const color = pick([c.red, c.sky, c.leaf, c.violet, c.yellow], roll);
    p.box(c.wood, -0.09, -0.54, 0.18, 0.18, 0.03);
    const body = (k: Ctx) => { k.moveTo(-0.1, -0.4); k.lineTo(0.1, -0.4); k.lineTo(0.1, -0.2); k.quadraticCurveTo(0.26, -0.12, 0.26, 0.06); k.lineTo(0.26, 0.56); k.lineTo(-0.26, 0.56); k.lineTo(-0.26, 0.06); k.quadraticCurveTo(-0.26, -0.12, -0.1, -0.2); k.closePath(); };
    p.form(light(p.look, color, 0.72), body);
    p.clip(body, () => p.flat(color, -0.3, 0.02, 0.6, 0.6));
    p.line(p.look.pale, 0.05, [-0.16, 0.1], [-0.16, 0.34]);
  } },
  { stands: false, wide: 0.56, draw: (p, c, roll) => { // Slices of the moon
    p.form(c.yellow, (k) => { k.arc(0, 0, 0.4, 0.6, Math.PI * 2 - 0.6); k.quadraticCurveTo(-0.06, -0.14, -0.02, 0.02); k.quadraticCurveTo(0, 0.16, 0.33, 0.226); k.closePath(); });
    p.disc(p.look.ink, -0.18, -0.08, 0.035);
    p.arc(p.look.ink, 0.035, -0.12, 0.08, 0.07, 0.6, 2.4);
    if (roll < 0.6) for (const [x, y] of [[0.24, -0.02], [0.4, -0.3]]) for (const t of [0, 1.57]) p.line(c.yellow, 0.04, polar(0.09, t, x, y), polar(-0.09, t, x, y));
  } },
  { stands: false, wide: 0.5, draw: (p, c, roll) => { // Slices of orange
    const color = roll < 0.65 ? c.orange : c.yellow;
    p.ball(color, 0, 0, 0.38);
    p.disc(light(p.look, color, 0.75), 0, 0, 0.31);
    for (let k = 0; k < 7; k++) p.at(0, 0, 1, (q) => q.facet(color, [0.05, 0], [0.27, -0.09], [0.28, 0.09]), (k / 7) * TAU);
  } },
  { stands: true, wide: 0.52, draw: (p, c) => { // Garlic
    p.curve(c.wood, 0.08, [[0, -0.2], [0.04, -0.4], [-0.02, -0.56]]);
    p.form(p.look.pale, (k) => { k.moveTo(0, -0.34); k.bezierCurveTo(0.1, -0.1, 0.36, -0.06, 0.34, 0.2); k.bezierCurveTo(0.3, 0.42, -0.3, 0.42, -0.34, 0.2); k.bezierCurveTo(-0.36, -0.06, -0.1, -0.1, 0, -0.34); });
    for (const x of [-0.16, 0, 0.16]) p.curve(c.lilac, 0.035, [[x * 0.2, -0.2], [x * 1.1, 0.06], [x * 0.8, 0.32]]);
  } },
  { stands: true, wide: 0.62, draw: (p, c, roll) => { // Moths that leave
    const color = pick([c.lilac, c.orange, c.sky], roll);
    for (const s of [-1, 1]) {
      p.blob(color, [[0, -0.08], [s * 0.2, -0.42], [s * 0.46, -0.34], [s * 0.36, 0]]);
      p.blob(deep(p.look, color, 0.2), [[0, 0], [s * 0.34, 0.02], [s * 0.28, 0.3], [s * 0.06, 0.2]]);
      p.disc(p.look.pale, s * 0.28, -0.22, 0.07);
      p.disc(p.look.ink, s * 0.28, -0.22, 0.03);
      p.curve(p.look.ink, 0.03, [[0, -0.2], [s * 0.06, -0.4], [s * 0.16, -0.48]]);
    }
    p.limb(c.dark, [[0, -0.18], [0, 0.24]], [0.05, 0.035], 0);
  } },
  { stands: false, wide: 0.42, draw: (p, c) => { // Chillies
    p.form(c.red, (k) => { k.moveTo(-0.14, -0.26); k.quadraticCurveTo(0.2, -0.34, 0.2, 0); k.quadraticCurveTo(0.18, 0.3, -0.1, 0.46); k.quadraticCurveTo(0.02, 0.1, -0.14, -0.26); });
    p.line(p.look.pale, 0.045, [0.08, -0.14], [0.11, 0.04]);
    p.curve(c.green, 0.09, [[0.02, -0.28], [0, -0.4], [0.12, -0.5]]);
  } },
];

// ── Drawers with a world of their own: half a width `w`, up to a unit high, y = 0 at the front ─────────

type Scene = (p: Pen, c: Paints, w: number, roll: number) => void;
const across = (w: number, step: number, draw: (x: number, k: number) => void) => {
  const n = Math.max(1, Math.round((w * 2) / step));
  for (let k = 0; k < n; k++) draw(-w + ((k + 0.5) / n) * w * 2, k);
};
const flake = (p: Pen, x: number, y: number, r: number, color: string) => { for (let k = 0; k < 3; k++) p.line(color, r * 0.24, polar(r, k * 1.05, x, y), polar(-r, k * 1.05, x, y)); };

const SCENES: readonly Scene[] = [
  (p, c, w) => { // The mouse sleeps
    const s = Math.min(1, w * 1.3);
    p.flat(c.lilac, -w, -0.3, w * 2, 0.5);
    p.blob(p.look.pale, [[-w * 0.94, -0.1], [-w * 0.9, -0.46], [-w * 0.4, -0.52], [-w * 0.1, -0.4], [-w * 0.1, 0]]);
    p.at(-w * 0.42, -0.4, s, (m) => {
      m.ball(c.grey, 0.2, -0.3, 0.19);
      m.disc(c.rose, 0.2, -0.29, 0.12);
      m.blob(c.grey, [[-0.36, 0.06], [-0.2, -0.16], [0.08, -0.28], [0.36, -0.16], [0.42, 0.14], [0.1, 0.24], [-0.2, 0.18]]);
      m.ball(c.grey, 0.0, -0.26, 0.17);
      m.disc(c.rose, 0, -0.25, 0.105);
      m.disc(c.red, -0.37, 0.05, 0.055);
      m.arc(p.look.ink, 0.035, -0.12, 0.02, 0.06, 0.2, 2.9);
      for (const y of [0.06, 0.12]) m.line(p.look.ink, 0.018, [-0.28, y], [-0.46, y + 0.06]);
    });
    p.blob(c.red, [[-w * 0.16, 0.2], [-w * 0.12, -0.36], [w * 0.3, -0.56], [w * 0.86, -0.42], [w * 0.98, 0.2]]);
    across(w * 0.44, 0.24, (x, k) => p.disc(k % 2 ? c.yellow : p.look.pale, x + w * 0.4, -0.24 - (k % 2) * 0.1, 0.05));
    p.blob(p.look.pale, [[-w * 0.18, 0.1], [-w * 0.15, -0.38], [-w * 0.02, -0.44], [w * 0.05, 0.1]]);
  },
  (p, c, w) => { // A thunderstorm
    const night = lerpColor(c.blue, p.look.ink, 0.5);
    p.flat(night, -w, -0.5, w * 2, 0.6);
    across(w * 0.95, 0.13, (x, k) => p.line(c.sky, 0.028, [x, -0.36 + (k % 3) * 0.1], [x - 0.06, -0.2 + (k % 3) * 0.1]));
    for (const [x, flip] of w > 0.8 ? [[-w * 0.45, 1], [w * 0.4, -1]] : [[0, 1]]) p.at(x, -0.5, 1, (q) => q.poly(c.yellow, [[-0.04, 0], [0.14, 0], [0.05, 0.18], [0.18, 0.17], [-0.12, 0.52], [-0.02, 0.27], [-0.14, 0.28]]), 0, flip < 0);
    const cloud = lerpColor(c.blue, c.grey, 0.45);
    const bumps: number[][] = [];
    across(w * 0.88, 0.32, (x, k) => bumps.push([x, -0.62 - (k % 2) * 0.14 - (1 - Math.abs(x) / w) * 0.08, 0.23 + ((k * 0.37) % 1) * 0.06]));
    for (const [x, y, r] of bumps) p.ball(cloud, x, y, r);
    for (const [x, y, r] of bumps) p.disc(light(p.look, cloud, 0.24), x - 0.02, y - 0.03, r * 0.86);
    p.disc(cloud, 0, -0.56, w * 0.82, 0.1);
  },
  (p, c, w) => { // The small sea
    p.at(w > 0.8 ? -w * 0.4 : 0, -0.4, 0.9, (b) => {
      b.line(c.dark, 0.035, [0, -0.62], [0, 0]);
      b.form(p.look.pale, (k) => { k.moveTo(0.03, -0.58); k.quadraticCurveTo(0.34, -0.34, 0.3, -0.08); k.lineTo(0.03, -0.08); k.closePath(); });
      b.form(c.red, (k) => { k.moveTo(-0.03, -0.5); k.quadraticCurveTo(-0.1, -0.2, -0.26, -0.08); k.lineTo(-0.03, -0.08); k.closePath(); });
      b.form(c.orange, (k) => { k.moveTo(-0.36, -0.03); k.lineTo(0.4, -0.03); k.quadraticCurveTo(0.34, 0.2, 0.2, 0.22); k.lineTo(-0.2, 0.22); k.quadraticCurveTo(-0.34, 0.16, -0.36, -0.03); });
    }, 0.1);
    if (w > 0.8) p.at(w * 0.5, -0.36, 1, (t) => t.form(c.dark, (k) => { k.moveTo(-0.07, 0.2); k.quadraticCurveTo(-0.02, -0.06, -0.06, -0.14); k.quadraticCurveTo(-0.32, -0.12, -0.36, -0.36); k.quadraticCurveTo(-0.1, -0.4, 0, -0.24); k.quadraticCurveTo(0.1, -0.4, 0.36, -0.36); k.quadraticCurveTo(0.32, -0.12, 0.06, -0.14); k.quadraticCurveTo(0.04, 0, 0.09, 0.2); k.closePath(); }));
    for (const [row, color] of [c.sky, lerpColor(c.sky, c.blue, 0.5), c.blue].entries()) {
      const y = -0.3 + row * 0.13;
      const n = Math.max(3, Math.round(w * 6));
      p.form(color, (k) => {
        k.moveTo(-w, 0.3);
        k.lineTo(-w, y);
        for (let i = 0; i < n; i++) {
          const [a, b] = [-w + (i / n) * w * 2, -w + ((i + 1) / n) * w * 2];
          k.quadraticCurveTo((a + b) / 2 + (row % 2 ? 0.04 : -0.04), y + 0.14, b, y);
        }
        k.lineTo(w, 0.3);
        k.closePath();
      });
    }
    across(w * 0.8, 0.5, (x) => p.disc(p.look.pale, x, -0.04, 0.05, 0.02));
  },
  (p, c, w, roll) => { // The cat fits
    const coat = pick([c.orange, c.dark, c.grey], roll);
    const s = Math.min(1.05, w * 1.15);
    const line = lightness(coat) < 3 ? p.look.pale : p.look.ink;
    if (w > 0.8) p.limb(coat, [[w * 0.5, 0], [w * 0.72, -0.4], [w * 0.6, -0.74]], [0.1, 0.08, 0.06]);
    p.blob(coat, [[-0.5 * s, 0.1], [-0.4 * s, -0.4], [0, -0.5], [0.5 * s, -0.36], [0.6 * s, 0.1]]);
    p.at(-0.06, -0.46, s, (h) => {
      for (const t of [-1, 1]) {
        h.poly(coat, [[t * 0.08, -0.26], [t * 0.32, -0.46], [t * 0.36, -0.06]]);
        h.facet(c.rose, [t * 0.17, -0.24], [t * 0.28, -0.35], [t * 0.31, -0.14]);
      }
      h.ball(coat, 0, 0, 0.4, 0.33);
      for (const t of [-1, 1]) {
        h.arc(line, 0.04, t * 0.17, -0.05, 0.075, 0.2, Math.PI - 0.2);
        for (const y of [0.06, 0.13]) h.line(line, 0.016, [t * 0.2, y], [t * 0.46, y + 0.03]);
      }
      h.disc(c.rose, 0, 0.05, 0.05, 0.035);
      h.stroke(line, 0.028, (k) => { k.arc(-0.05, 0.09, 0.05, 0.1, 2.9); k.moveTo(0.1, 0.095); k.arc(0.05, 0.09, 0.05, 0.1, 2.9); });
    });
    for (const x of [-0.32, 0.2]) p.ball(coat, x * s, -0.02, 0.14 * s, 0.1);
  },
  (p, c, w) => { // A village with a garden
    p.blob(c.leaf, [[-w * 1.02, 0.2], [-w, -0.2], [-w * 0.4, -0.34], [w * 0.2, -0.22], [w * 0.7, -0.36], [w * 1.02, -0.16], [w * 1.02, 0.2]]);
    const house = (x: number, y: number, s: number, roof: string) => p.at(x, y, s, (h) => {
      h.box(roof, 0.12, -0.62, 0.1, 0.24);
      h.box(p.look.pale, -0.24, -0.34, 0.48, 0.4);
      h.poly(roof, [[-0.32, -0.32], [0, -0.64], [0.32, -0.32]]);
      h.flat(c.blue, -0.16, -0.22, 0.12, 0.13);
      h.box(c.clay, 0.03, -0.2, 0.13, 0.26, [0.06, 0.06, 0, 0]);
    });
    const tree = (x: number, y: number, s: number) => p.at(x, y, s, (t) => {
      t.line(c.clay, 0.09, [0, 0.06], [0, -0.3]);
      t.ball(c.green, 0, -0.46, 0.24, 0.27);
      for (const [a, b] of [[-0.08, -0.5], [0.09, -0.4], [0.02, -0.62]]) t.disc(c.red, a, b, 0.045);
    });
    house(-w * 0.28, -0.24, 0.9, c.red);
    if (w > 0.8) { house(w * 0.4, -0.22, 0.75, c.blue); tree(w * 0.76, -0.26, 0.9); tree(-w * 0.76, -0.22, 0.8); }
    tree(w * 0.12, -0.2, 0.9);
    across(w * 0.94, 0.14, (x) => p.box(p.look.pale, x - 0.03, -0.17, 0.06, 0.3, [0.03, 0.03, 0, 0], p.rim * 0.6));
  },
  (p, c, w) => { // Winter
    p.flat(c.sky, -w, -0.3, w * 2, 0.4);
    p.blob(p.look.pale, [[-w * 1.02, 0.2], [-w, -0.22], [-w * 0.3, -0.3], [w * 0.4, -0.2], [w * 1.02, -0.32], [w * 1.02, 0.2]]);
    p.at(w > 0.8 ? -w * 0.35 : -0.1, -0.2, 1, (s) => {
      s.ball(p.look.pale, 0, 0, 0.24);
      s.ball(p.look.pale, 0, -0.3, 0.17);
      s.facet(c.orange, [0, -0.32], [0.2, -0.27], [0, -0.26]);
      for (const x of [-0.06, 0.06]) s.disc(p.look.ink, x, -0.36, 0.025);
      s.line(c.red, 0.08, [-0.13, -0.17], [0.13, -0.17]);
      s.line(c.red, 0.08, [0.08, -0.16], [0.13, 0.02]);
      s.box(c.dark, -0.13, -0.66, 0.26, 0.2);
      s.line(c.dark, 0.05, [-0.2, -0.46], [0.2, -0.46]);
    });
    for (const x of w > 0.8 ? [w * 0.3, w * 0.62] : [w * 0.56]) for (let k = 0; k < 3; k++) p.poly(c.green, [[x - 0.2 + k * 0.045, -0.2 - k * 0.16], [x, -0.46 - k * 0.16], [x + 0.2 - k * 0.045, -0.2 - k * 0.16]]);
    across(w * 0.95, 0.34, (x, k) => flake(p, x + 0.05, -0.62 - ((k * 0.43) % 1) * 0.36, 0.055, light(p.look, c.sky, 0.6)));
  },
  (p, c, w) => { // The sun comes up
    for (let k = 0; k <= 8; k++) {
      const a = Math.PI * (1 + k / 8);
      p.line(k % 2 ? c.orange : c.yellow, 0.07, polar(0.56, a, 0, -0.16), polar(k % 2 ? 0.7 : 0.8, a, 0, -0.16));
    }
    p.ball(c.yellow, 0, -0.16, 0.46);
    for (const s of [-1, 1]) {
      p.arc(p.look.ink, 0.04, s * 0.17, -0.28, 0.07, Math.PI + 0.2, TAU - 0.2);
      p.disc(c.orange, s * 0.27, -0.17, 0.07, 0.05);
    }
    p.arc(p.look.ink, 0.04, 0, -0.22, 0.09, 0.3, 2.84);
    for (const [x, r] of [[-w * 0.8, 0.2], [-w * 0.52, 0.16], [w * 0.82, 0.2], [w * 0.54, 0.15]]) p.ball(p.look.pale, x, -0.06, r, r);
  },
  (p, c, w) => { // Bees at home
    const hive = w > 0.8 ? -w * 0.3 : -0.08;
    for (const [k, r] of [0.42, 0.42, 0.37, 0.28, 0.16].entries()) p.box(k % 2 ? c.yellow : c.orange, hive - r, -0.12 - k * 0.16, r * 2, 0.19, 0.09);
    p.ball(c.dark, hive, -0.16, 0.1, 0.12);
    const bees = w > 0.8 ? [[w * 0.3, -0.5], [w * 0.62, -0.76], [w * 0.75, -0.26], [-w * 0.8, -0.66]] : [[w * 0.62, -0.74], [-w * 0.74, -0.6]];
    for (const [x, y] of bees) p.at(x, y, 1, (b) => {
      b.curve(c.grey, 0.02, [[-0.16, 0.06], [-0.3, 0.12], [-0.34, 0.02], [-0.26, 0]]);
      for (const t of [-0.4, 0.3]) b.ball(p.look.pale, 0.02 + t * 0.1, -0.12, 0.06, 0.1, t);
      const body = (k: Ctx) => k.ellipse(0, 0, 0.15, 0.1, 0, 0, TAU);
      b.form(c.yellow, body);
      b.clip(body, () => { for (const t of [-0.06, 0.03]) b.flat(p.look.ink, t, -0.12, 0.045, 0.24); });
      b.disc(p.look.ink, 0.1, -0.02, 0.02);
    });
    if (w > 0.8) p.ball(c.yellow, w * 0.5, 0, 0.2, 0.16);
  },
  (p, c, w) => { // The pond
    p.flat(c.blue, -w, -0.24, w * 2, 0.4);
    for (const s of [-1, 1]) for (const [k, up] of [0.8, 0.6].entries()) {
      const x = s * w * (0.88 - k * 0.16);
      p.line(c.green, 0.04, [x, 0], [x + s * 0.03, -up]);
      p.box(c.clay, x + s * 0.03 - 0.045, -up - 0.16, 0.09, 0.24, 0.045);
    }
    p.at(0, -0.24, Math.min(1, w * 1.4), (f) => {
      f.blob(c.leaf, [[-0.42, 0.2], [-0.36, -0.12], [0, -0.26], [0.36, -0.12], [0.42, 0.2]]);
      for (const t of [-1, 1]) {
        f.ball(c.leaf, t * 0.2, -0.27, 0.13);
        f.disc(p.look.pale, t * 0.2, -0.28, 0.085);
        f.disc(p.look.ink, t * 0.2, -0.27, 0.05);
      }
      f.curve(p.look.ink, 0.04, [[-0.28, -0.06], [0, 0.04], [0.28, -0.06]]);
      for (const t of [-1, 1]) f.disc(c.rose, t * 0.3, 0.02, 0.05, 0.035);
    });
    for (const x of w > 0.8 ? [-w * 0.6, w * 0.56] : [w * 0.66]) {
      p.ball(c.green, x, -0.05, 0.2, 0.08);
      for (const t of [-0.6, 0, 0.6]) p.at(x, -0.1, 1, (q) => q.ball(c.rose, 0, -0.08, 0.05, 0.1), t);
    }
  },
];

// ── Bundles of dry plants, hanging from the origin, about 1.2 long ─────────

function bundle(p: Pen, c: Paints, kind: number, roll: number) {
  p.line(c.wood, 0.035, [0, -0.02], [0, 0.24]);
  const stems = kind === 1 ? 5 : 7;
  if (kind < 4) {
    for (let k = 0; k < stems; k++) {
      const t = (k / (stems - 1) - 0.5) * 2;
      const [x, y] = [t * 0.34, 0.98 - Math.abs(t) * 0.16 + ((k * 0.37) % 1) * 0.08];
      p.curve(k % 2 ? c.green : c.leaf, 0.045, [[-t * 0.1, 0.12], [t * 0.05, 0.36], [x, y]]);
      if (kind === 0) for (let i = 0; i < 5; i++) p.ball((i + k) % 2 ? c.violet : c.lilac, x * (1 - i * 0.07) + (i % 2 ? 0.03 : -0.03), y - i * 0.085, 0.062, 0.06, 0, p.rim * 0.7);
      if (kind === 1) {
        const color = roll < 0.5 ? c.red : c.rose;
        for (let i = 0; i < 5; i++) p.ball(deep(p.look, color, 0.14), ...polar(0.08, i * 1.257 + k, x, y), 0.085);
        p.ball(color, x, y, 0.09);
        p.arc(deep(p.look, color, 0.5), 0.022, x, y, 0.045, 0.4, 4.6);
        p.disc(deep(p.look, color, 0.5), x, y, 0.016);
        for (const s of [-1, 1]) leafShape(p, c.green, x * 0.62, 0.62, 0.17, s * 0.9 + Math.PI / 2, 0.3);
      }
      if (kind === 2) for (let i = 0; i < 4; i++) for (const s of [-1, 1]) leafShape(p, i % 2 ? c.leaf : c.green, x * (1 - i * 0.18), y - i * 0.15, 0.17, s * 0.8 + Math.PI / 2, 0.34);
      if (kind === 3) for (let i = 0; i < 4; i++) for (const s of [-1, 1]) p.ball(c.yellow, x * (1 - i * 0.08) + s * 0.035, y - i * 0.07, 0.035, 0.06, -s * 0.4, p.rim * 0.7);
    }
    p.box(roll < 0.5 ? c.red : c.blue, -0.08, 0.27, 0.16, 0.09, 0.03);
    for (const s of [-1, 1]) p.blob(roll < 0.5 ? c.red : c.blue, [[0, 0.31], [s * 0.17, 0.22], [s * 0.18, 0.4]]);
  } else if (kind === 4) {
    // Chillies on a string
    for (let i = 0; i < 13; i++) p.at((i % 3 - 1) * 0.1, 0.24 + i * 0.062, 0.42, (q) => THINGS[17].draw(q, c, 0), (i % 3 - 1) * -0.6 + 0.1, i % 2 === 0, p.rim / 0.42);
  } else {
    // A braid of garlic
    for (let i = 0; i < 7; i++) p.at((i % 2 ? 0.13 : -0.13) * (i === 6 ? 0 : 1), 0.3 + i * 0.12, 0.42, (q) => THINGS[15].draw(q, c, 0), i % 2 ? -0.4 : 0.4, false, p.rim / 0.42);
    p.line(c.wood, 0.05, [0, 0.1], [0, 0.3]);
  }
}

// ── What stands on the shelf, y = 0 is the board ─────────

function balance(p: Pen, c: Paints, roll: number) {
  const tip = (roll - 0.5) * 0.3 + (roll < 0.5 ? -0.08 : 0.08);
  p.form(c.brass, (k) => { k.moveTo(-0.3, 0); k.quadraticCurveTo(-0.26, -0.12, -0.05, -0.14); k.lineTo(-0.035, -1); k.lineTo(0.035, -1); k.lineTo(0.05, -0.14); k.quadraticCurveTo(0.26, -0.12, 0.3, 0); k.closePath(); });
  const arm = (s: number): Dot => [Math.cos(tip) * 0.62 * s, -0.98 + Math.sin(tip) * 0.62 * s];
  p.line(p.look.ink, 0.085, arm(-1), arm(1));
  p.line(c.brass, 0.05, arm(-1), arm(1));
  p.ball(c.brass, 0, -1.0, 0.075);
  for (const s of [-1, 1]) {
    const [x, y] = arm(s);
    for (const t of [-0.24, 0.24]) p.line(p.look.ink, 0.02, [x, y], [x + t, y + 0.46]);
    if (s < 0) for (const [k, t] of [[-0.12, 0.2], [0, 0.7], [0.12, 0.1]].entries()) p.at(x + t[0], y + 0.4 - (k === 1 ? 0.06 : 0), 0.3, (q) => THINGS[0].draw(q, c, t[1]), k, false, p.rim / 0.3);
    else {
      p.ball(c.grey, x, y + 0.36, 0.13, 0.13);
      p.arc(p.look.ink, 0.022, x - 0.04, y + 0.35, 0.03, 0.2, 2.9);
      p.arc(p.look.ink, 0.022, x + 0.05, y + 0.35, 0.03, 0.2, 2.9);
    }
    p.form(c.brass, (k) => { k.moveTo(x - 0.27, y + 0.45); k.quadraticCurveTo(x, y + 0.72, x + 0.27, y + 0.45); k.closePath(); });
  }
}
function jar(p: Pen, c: Paints, roll: number, thing: number, tall: number) {
  const body = (k: Ctx) => k.roundRect(-0.24, -tall, 0.48, tall, 0.07);
  p.form(light(p.look, c.sky, 0.6), body);
  p.clip(body, () => {
    for (let row = 0; row < Math.floor((tall - 0.12) / 0.16); row++) for (const x of [-0.17, 0, 0.17]) p.at(x + (row % 2) * 0.05 - 0.02, -0.08 - row * 0.16, 0.3, (q) => THINGS[thing].draw(q, c, (roll * 7 + row * 0.31 + x * 3 + 1) % 1), THINGS[thing].stands ? 0 : row * 2 + x * 9, false, p.rim / 0.4);
  });
  p.line(p.look.pale, 0.045, [-0.17, -tall + 0.1], [-0.17, -tall * 0.4]);
  p.box(roll < 0.5 ? c.wood : c.red, -0.2, -tall - 0.1, 0.4, 0.13, 0.04);
}
function mortar(p: Pen, c: Paints) {
  p.limb(c.wood, [[0.05, -0.36], [0.3, -0.86]], [0.055, 0.075]);
  for (const [x, t] of [[-0.14, -2], [0, -1.5], [0.02, -1.0]]) leafShape(p, c.leaf, x, -0.4, 0.3, t);
  p.form(p.look.pale, (k) => { k.moveTo(-0.36, -0.44); k.lineTo(0.36, -0.44); k.quadraticCurveTo(0.34, -0.1, 0.14, -0.08); k.lineTo(0.2, 0); k.lineTo(-0.2, 0); k.lineTo(-0.14, -0.08); k.quadraticCurveTo(-0.34, -0.1, -0.36, -0.44); });
  p.line(c.blue, 0.05, [-0.33, -0.34], [0.33, -0.34]);
}
function kettle(p: Pen, c: Paints) {
  p.arc(p.look.ink, 0.075, 0, -0.42, 0.28, Math.PI * 1.08, Math.PI * 1.92);
  p.form(c.red, (k) => { k.moveTo(0.28, -0.3); k.quadraticCurveTo(0.44, -0.34, 0.5, -0.54); k.lineTo(0.6, -0.5); k.quadraticCurveTo(0.54, -0.2, 0.3, -0.1); k.closePath(); });
  p.form(c.red, (k) => { k.moveTo(-0.36, 0); k.bezierCurveTo(-0.44, -0.62, 0.44, -0.62, 0.36, 0); k.closePath(); });
  p.ball(p.look.ink, 0, -0.49, 0.05);
  p.curve(p.look.pale, 0.05, [[-0.24, -0.16], [-0.2, -0.32], [-0.1, -0.38]]);
  for (const x of [0.56, 0.68]) p.curve(c.grey, 0.03, [[x, -0.6], [x + 0.06, -0.72], [x, -0.84], [x + 0.06, -0.96]]);
}

export const herbalDrawerCabinet: PatternGenerator = {
  name: 'herbal-drawer-cabinet',
  displayName: 'Herbal Drawer Cabinet',
  description:
    'A wall of painted drawers in an old herb shop. Open ones show petals, cross roots, buttons, a sleeping mouse, a thunderstorm and a small sea, and one is pulled shut from the inside. Dry bundles hang about the scale and the ladder.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const drawerSize = getParam(options, paramDefs, 'drawerSize');
    const contents = getParam(options, paramDefs, 'contents');
    const shop = getParam(options, paramDefs, 'shop');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const c = paintsOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.2, 34) * drawerSize;
    const [slideX, slideY, tone, firstThing, firstScene, ladderSlide] = rolls(forkRand(rand), 6);
    const rowAt = forkPlaces(rand);
    const cellAt = forkPlaces(rand);
    const shelfAt = forkPlaces(rand);
    const ladderAt = forkPlaces(rand);
    const wearRand = forkRand(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.026);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // The cabinet is painted. Dark yellow would be mud, so it is left out.
    const calm = look.single ? [look.brights[1]] : look.brights.filter((color) => { const { h } = rgbToHsl(...hexToRgb(color)); return h < 20 || h > 85; });
    const paint = calm[Math.floor(tone * calm.length)] ?? look.brights[0];
    const frame = toned(look, paint, 0.2);
    const fronts = [toned(look, paint, 0.44), toned(look, paint, 0.5), toned(look, paint, 0.38)];
    const wall = look.single ? lerpColor(ink, pale, 0.86) : lerpColor(pale, c.yellow, 0.24);
    pen.flat(frame, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);

    // Rows from the middle outwards: four of drawers, then a shelf
    const BLOCK = 5;
    const SHELF = 1.95;
    const heightOf = (row: number) => (wrap(row, BLOCK) === 0 ? SHELF : pick([1, 1.24, 0.84, 1.08], rowAt(row, 0)()));
    const rows: { row: number; y: number; h: number }[] = [];
    const start = -slideY * 5.4;
    for (let row = 0, y = start; y < halfY + 1.4; row++) {
      const h = heightOf(row);
      rows.push({ row, y, h });
      y += h;
    }
    // Upwards one block more, because a ladder comes down from there
    for (let row = -1, y = start; y > -halfY - 8; row--) {
      const h = heightOf(row);
      y -= h;
      rows.push({ row, y, h });
    }
    rows.sort((a, b) => a.y - b.y);

    const openShare = 0.1 + contents * 0.52;
    const knob = (p: Pen, x: number, y: number, r: number) => {
      p.disc(withAlpha(ink, 0.35), x + r * 0.3, y + r * 0.5, r * 1.1);
      p.ball(c.brass, x, y, r);
      p.disc(light(look, c.brass, 0.6), x - r * 0.3, y - r * 0.32, r * 0.3);
    };
    /** A drawer front with its enamel plate */
    const front = (p: Pen, x: number, y: number, w: number, h: number, color: string, serial: number, small: (q: Pen) => void) => {
      p.box(color, x, y, w, h, 0.05);
      p.line(light(look, color, 0.3), 0.03, [x + 0.05, y + 0.035], [x + w - 0.05, y + 0.035]);
      p.stroke(deep(look, color, 0.4), 0.026, (k) => k.roundRect(x + 0.085, y + 0.085, w - 0.17, h - 0.17, 0.05));
      p.stroke(light(look, color, 0.2), 0.012, (k) => k.roundRect(x + 0.105, y + 0.105, w - 0.21, h - 0.21, 0.04));
      const r = Math.min(0.3, h * 0.29);
      const plate = (at: number) => {
        const [px, py] = [x + w * at, y + h * 0.42];
        const oval = (grow: number) => (k: Ctx) => k.ellipse(px, py, r * 1.12 + grow, r + grow, 0, 0, TAU);
        p.form(c.brass, oval(0.03));
        p.form(serial % 3 ? pale : light(look, c.sky, 0.62), oval(0), 0.012);
        p.clip(oval(-0.01), () => p.at(px, py, 1, small));
      };
      if (w > 1.75) {
        plate(0.5);
        knob(p, x + w * 0.17, y + h * 0.56, 0.075);
        knob(p, x + w * 0.83, y + h * 0.56, 0.075);
      } else {
        plate(0.5);
        knob(p, x + w * 0.5, y + h * 0.84, 0.065);
      }
    };

    const later: (() => void)[] = [];
    for (const { row, y, h } of rows) {
      if (y + h < -halfY - 1.4) continue;
      if (wrap(row, BLOCK) === 0) {
        // The shelf with its back wall, and a rail for the bundles
        pen.flat(wall, -halfX - 1, y + 0.08, halfX * 2 + 2, h - 0.2);
        pen.flat(withAlpha(ink, 0.13), -halfX - 1, y + 0.08, halfX * 2 + 2, 0.2);
        const spot = 0.92;
        for (let k = Math.floor(-halfX / spot) - 2; k * spot < halfX + 1.5; k++) {
          const own = rolls(shelfAt(row, k), 8);
          const x = (k + (slideX - 0.5) + (own[0] - 0.5) * 0.24) * spot;
          const floor = y + h - 0.14;
          const kind = wrap(k * 5 + row + Math.floor(own[1] * 2), 7);
          if (wrap(k, 2) === 0 || own[2] < 0.25 + shop * 0.7) pen.at(x, floor, 0.92, (p) => {
            p.disc(withAlpha(ink, 0.2), 0.05, 0, kind === 0 ? 0.42 : 0.34, 0.05);
            if (kind === 0) p.at(0, 0, 0.98, (q) => balance(q, c, own[3]));
            else if (kind === 3) mortar(p, c);
            else if (kind === 5) kettle(p, c);
            else jar(p, c, own[3], pick([2, 3, 7, 8, 14, 17], own[4]), pick([0.5, 0.64, 0.78], own[5]));
          });
          // Bundles hang where the scale does not stand
          if (kind !== 0 && own[6] < 0.2 + shop * 0.75) later.push(() => pen.at(x + 0.46 * spot, y + 0.06, 0.86 + own[7] * 0.2, (p) => bundle(p, c, Math.floor(own[7] * 97) % 6, own[3]), (own[0] - 0.5) * 0.16));
        }
        later.push(() => {
          pen.box(c.wood, -halfX - 1, y - 0.03, halfX * 2 + 2, 0.12);
          pen.flat(withAlpha(ink, 0.24), -halfX - 1, y + h, halfX * 2 + 2, 0.12);
          pen.box(c.wood, -halfX - 1, y + h - 0.14, halfX * 2 + 2, 0.15);
        });
        continue;
      }
      // Cells from the middle outwards
      const cells: { x: number; w: number; col: number; own: number[] }[] = [];
      const origin = (rowAt(row, 1)() + slideX - 1) * 2.6;
      const cell = (col: number) => {
        const own = rolls(cellAt(row, col), 14);
        return { own, w: pick([0.92, 1.3, 1.3, 1.85, 2.5], own[0]) * (0.7 + h * 0.3) };
      };
      for (let col = 0, x = origin; x < halfX + 0.4; col++) {
        const { own, w } = cell(col);
        cells.push({ x, w, col, own });
        x += w;
      }
      for (let col = -1, x = origin; x > -halfX - 0.4; col--) {
        const { own, w } = cell(col);
        x -= w;
        cells.push({ x, w, col, own });
      }
      for (const { x, w, col, own } of cells) {
        if (x > halfX + 0.3 || x + w < -halfX - 0.3) continue;
        const serial = wrap(col * 5 + row * 11 + Math.floor(firstThing * 18), 997);
        const color = fronts[Math.floor(own[1] * 3)];
        const scenic = own[2] < 0.42 && w > 1.1;
        const scene = SCENES[wrap(col + row * 2 + Math.floor(firstScene * SCENES.length), SCENES.length)];
        const thing = THINGS[wrap(serial, THINGS.length)];
        const small = (q: Pen) => {
          if (scenic) q.at(0, 0.24, 0.42, (s) => scene(s, c, 0.75, own[3]), 0, false, q.rim / 0.55);
          else q.at(0, 0, 0.5, (s) => thing.draw(s, c, own[3]), thing.stands ? 0 : 0.3, false, q.rim / 0.6);
        };
        const [gx, gy, gw, gh] = [x + 0.045, y + 0.045, w - 0.09, h - 0.09];
        const inside = own[4] < 0.05 && w > 1.1;
        const opened = own[5] < openShare || inside;
        if (!opened) {
          pen.flat(deep(look, frame, 0.4), gx - 0.02, gy - 0.02, gw + 0.04, gh + 0.04, 0.06);
          front(pen, gx, gy, gw, gh, color, serial, small);
          if (own[6] < shop * 0.16 && h > 0.9) later.push(() => pen.at(x + w / 2, y + h * 0.42, 0.95, (p) => bundle(p, c, Math.floor(own[7] * 6), own[3]), (own[8] - 0.5) * 0.2));
          continue;
        }
        later.push(() => {
          const pull = inside ? 0.45 : 0.75 + own[9] * 0.35;
          const drop = 0.4 * h * pull;
          const [lipY, mid] = [gy + 0.06 + drop, gx + gw / 2];
          const [near2, bottom] = [gw / 2 + 0.05, gy + gh + drop * 0.78];
          // Its shadow falls on the drawers below
          pen.flat(withAlpha(ink, 0.34), mid - near2 + 0.07, lipY + 0.14, near2 * 2 + 0.02, bottom - lipY + 0.02, 0.06);
          pen.box(lerpColor(ink, frame, 0.25), gx - 0.02, gy - 0.02, gw + 0.04, gh * 0.9, 0.03);
          const floorTone = deep(look, c.wood, 0.45);
          pen.facet(floorTone, [gx + 0.04, gy + 0.1], [gx + gw - 0.04, gy + 0.1], [mid + near2, lipY + 0.05], [mid - near2, lipY + 0.05]);
          for (const s of [-1, 1]) pen.poly(c.wood, [[mid + s * (gw / 2 - 0.05), gy + 0.1], [mid + s * (gw / 2 - 0.0), gy + 0.1], [mid + s * near2, lipY + 0.05], [mid + s * (near2 - 0.07), lipY + 0.05]], 0.014);
          const half = gw / 2 - 0.06;
          if (inside) {
            // Somebody would like it shut
            for (const s of [-1, 1]) {
              pen.disc(pale, mid + s * 0.13, gy + 0.13, 0.075, 0.06);
              pen.disc(ink, mid + s * 0.13, gy + 0.14, 0.035);
            }
          } else if (scenic) pen.at(mid, lipY + 0.06, h * 0.92, (p) => {
            p.clip((k) => { k.rect(-half / (h * 0.92), -3, (half * 2) / (h * 0.92), 3.2); }, () => scene(p, c, half / (h * 0.92), own[3]));
          }, 0, false, 0.026 / (h * 0.92));
          else {
            const s = Math.min(0.72, h * 0.62);
            const step = thing.wide * s * 0.86;
            const n = Math.max(1, Math.floor((half * 2 - s * 0.5) / step) + 1);
            for (const [layer, up] of (thing.stands ? [0.38, 0.14] : [0.52, 0.32, 0.12]).entries()) {
              const count = Math.max(1, n - (layer === 0 ? 1 : 0));
              for (let k = 0; k < count; k++) {
                const roll = wrap(own[10] * 31 + k * 0.618 + layer * 0.37, 1);
                pen.at(mid + (k - (count - 1) / 2) * step, lipY + 0.06 - up * s - roll * 0.07, s, (p) => thing.draw(p, c, roll), thing.stands ? (roll - 0.5) * 0.4 : roll * 17, false, 0.026 / s);
              }
            }
            // One of them gets away
            pen.at(mid + (own[11] - 0.5) * gw * 0.7, gy - 0.14 - own[12] * 0.12, s * 0.8, (p) => (thing.stands ? undefined : thing.draw(p, c, own[13])), own[13] * 9, false, 0.026 / s);
          }
          front(pen, mid - near2, lipY, near2 * 2, bottom - lipY, light(look, color, 0.06), serial, small);
          if (inside) for (const s of [-1, 1]) for (let k = 0; k < 4; k++) pen.limb(look.skins[Math.floor(own[3] * look.skins.length)], [[mid + s * (0.34 + k * 0.066), lipY - 0.05], [mid + s * (0.34 + k * 0.066), lipY + 0.13 - (k === 3 ? 0.035 : 0)]], [0.034, 0.031], 0.016);
        });
      }
    }
    for (const draw of later) draw();

    // Ladders reach from shelf to shelf
    const wears = Array.from({ length: 5 }, () => wearOf(look, wearRand, fronts[0]));
    const LADDER = 8.6;
    for (const { row, y, h } of rows) {
      if (wrap(row, BLOCK) !== 0) continue;
      for (let k = Math.floor(-halfX / LADDER) - 1; k * LADDER < halfX + LADDER; k++) {
        const own = rolls(ladderAt(row, k), 8);
        const x = (k + ladderSlide + (own[0] - 0.5) * 0.3 + (wrap(row / BLOCK, 2) ? 0.5 : 0)) * LADDER;
        if (Math.abs(x) > halfX + 1.4 || own[1] > 0.25 + shop * 0.9) continue;
        // It stands on the shelf below this block
        const top = y + h - 0.5;
        const foot = top + 6.1;
        const turn = (own[2] - 0.5) * 0.14;
        pen.at(x, foot, 1, (p) => {
          const up = foot - top;
          for (const s of [-1, 1]) p.line(withAlpha(ink, 0.26), 0.12, [s * 0.44 + 0.12, 0.1], [s * 0.36 + 0.12, -up + 0.1]);
          for (let r = 1; r * 0.42 < up; r++) p.box(light(look, c.wood, 0.2), -0.42, -r * 0.42 - 0.035, 0.84, 0.075, 0.02);
          for (const s of [-1, 1]) p.limb(c.wood, [[s * 0.44, 0], [s * 0.36, -up]], [0.055, 0.05]);
          const side = own[3] < 0.5 ? -1 : 1;
          const rung = (4 + Math.floor(own[4] * 4)) * 0.42;
          const wear: Wear = { ...wears[Math.floor(own[5] * 5)], child: false, wide: 1.15, style: own[6] < 0.45 ? 6 : 1, beard: own[6] < 0.45 ? 2 : 0, specs: true, cut: 'trousers' };
          const apron = distinct(wear.top, [pale, c.green, c.red], 90);
          p.at(0, -rung - 0.04, 2.35, (q) => drawPerson(q, wear, posed({
            hip: [0.01, -0.47],
            neck: [0.03, -0.78],
            hands: own[7] < 0.5 ? [[-0.15, -0.72], [0.33, -0.98]] : [[-0.16, -0.68], [0.36, -0.72]],
            feet: [[-0.06, 0], [0.07, -0.177]],
            arms: [1, 1],
            legs: [0, -1],
            face: 0.32,
            nod: 0.06,
          }), {
            mood: own[7] < 0.5 ? 'open' : 'smile',
            torso: (t) => {
              t.form(apron, (k) => { k.moveTo(-0.05, 0.05); k.lineTo(0.05, 0.05); k.lineTo(0.085, 0.2); k.quadraticCurveTo(0.1, 0.36, 0.095, 0.46); k.lineTo(-0.095, 0.46); k.quadraticCurveTo(-0.1, 0.36, -0.085, 0.2); k.closePath(); });
              t.line(deep(look, apron, 0.4), 0.014, [-0.05, 0.27], [0.05, 0.27]);
            },
            held: [null, (g) => (own[7] < 0.5 ? g.at(0.02, -0.03, 0.2, (b) => { leafShape(b, c.leaf, 0, 0, 0.7, -1.2); leafShape(b, c.green, 0, 0, 0.8, -0.5); leafShape(b, c.leaf, 0, 0, 0.7, 0.2); }, 0, false, 0.05) : g.at(0, -0.06, 0.2, (b) => THINGS[12].draw(b, c, own[5]), 0, false, 0.05))],
          }), 0, side < 0, 0.012);
        }, turn);
      }
    }
    ctx.restore();
  },
};
