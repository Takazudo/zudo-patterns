import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'rainbowSize', label: 'Rainbow Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'repair', label: 'Repair (all done to much to do)', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'weather', label: 'Weather (clear to cloudy)', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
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

// ── Rainbows. The outer edge has a radius of one, the feet stand at y = 0. ─────────

const BANDS = 5;
const BAND = 0.1;
const TOP = Math.PI * 1.5;
const [LEFT_END, RIGHT_END] = [Math.PI, TAU];

interface Site {
  pen: Pen;
  /** From the outside to the inside */
  bands: readonly string[];
  sky: string;
  /** Faded paint */
  faint: string;
  steel: string;
  wood: string;
  cloud: string;
  own: readonly number[];
  crew: (index: number) => { wear: Wear; hat: (pen: Pen) => void; bib: (pen: Pen) => void };
  color: (index: number) => string;
}

const arcPiece = (pen: Pen, color: string, from: number, to: number, outer: number, inner: number, rim?: number) =>
  pen.form(color, (c) => {
    c.arc(0, 0, outer, from, to);
    c.arc(0, 0, inner, to, from, true);
    c.closePath();
  }, rim);
function drawBands({ pen, bands }: Site, from: number, to: number, skip: readonly number[] = []) {
  arcPiece(pen, pen.look.ink, from, to, 1, 1 - BANDS * BAND);
  for (let i = 0; i < BANDS; i++) if (!skip.includes(i)) arcPiece(pen, bands[i], from, to, 1 - i * BAND + 0.001, 1 - (i + 1) * BAND, 0);
}
const spotOn = (angle: number, r = 1): Dot => [Math.cos(angle) * r, Math.sin(angle) * r];

/** Puffs on a flat base, drawn as one form */
function drawCloud(pen: Pen, color: string, x: number, y: number, wide: number, bumps: number) {
  const { look } = pen;
  const puffs: [number, number, number][] = Array.from({ length: 5 }, (_, i) => {
    const t = i / 4;
    return [x + (t - 0.5) * wide * 1.5, y - Math.sin(t * Math.PI) * wide * 0.2 - ((bumps * (i + 3) * 7.7) % 1) * wide * 0.07, wide * (0.2 + Math.sin(t * Math.PI) * 0.16 + ((bumps * (i + 1) * 5.3) % 1) * 0.05)];
  });
  const rim = Math.max(0.011, 1 / pen.pixel);
  for (const [grow, tone] of [[rim, deep(look, color, look.night ? 0.5 : 0.36)], [0, color]] as const) {
    for (const [px, py, r] of puffs) pen.disc(tone, px, py, r + grow);
    pen.flat(tone, x - wide * 0.75, y - grow, wide * 1.5, wide * 0.2 + grow * 2, wide * 0.1);
  }
  for (const [px, py, r] of puffs.slice(1, 4)) pen.arc(deep(look, color, 0.13), 0.014, px, py, r * 0.72, 3.5, 4.6);
}

// ── Crews ─────────

const WORKER = 0.42;
const act = (site: Site, index: number, x: number, y: number, pose: Partial<Pose>, extra: Extras = {}, size = WORKER, turn = 0, mirror = false) => {
  const { wear, hat, bib } = site.crew(index);
  site.pen.at(x, y, size, (p) => drawPerson(p, wear, posed(pose), { hat, torso: bib, ...extra }), turn, mirror, 0.0085 / size);
};
const SIT: Partial<Pose> = { face: 1, hip: [0, -0.06], neck: [-0.03, -0.38], hands: [[0.1, -0.12], [0.18, -0.2]], feet: [[0.26, 0.12], [0.3, 0.08]], legs: [-1, -1], arms: [1, 1] };
const PULL: Partial<Pose> = { face: 1, hip: [-0.06, -0.46], neck: [-0.1, -0.78], hands: [[0.16, -0.62], [0.2, -0.58]], feet: [[-0.2, 0], [0.12, 0]], legs: [-1, -1], arms: [1, 1] };
const PUSH: Partial<Pose> = { face: 1, hip: [-0.06, -0.45], neck: [0.06, -0.74], hands: [[0.27, -0.66], [0.28, -0.56]], feet: [[-0.26, 0], [0.04, 0]], legs: [-1, -1], arms: [1, 1] };
const bucket = (pen: Pen, x: number, y: number, r: number, paint: string, steel: string) => {
  pen.stroke(deep(pen.look, steel, 0.5), 0.012, (c) => c.arc(x, y - r * 1.5, r * 0.9, Math.PI, 0));
  pen.poly(steel, [[x - r, y - r * 1.5], [x + r, y - r * 1.5], [x + r * 0.78, y], [x - r * 0.78, y]], 0.012);
  pen.ball(paint, x, y - r * 1.5, r, r * 0.3, 0, 0.012);
  pen.limb(paint, [[x - r * 0.4, y - r * 1.4], [x - r * 0.4, y - r * 0.8]], [r * 0.18, r * 0.16], 0);
};
const ladder = (pen: Pen, color: string, from: Dot, to: Dot, wide = 0.045) => {
  const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const [nx, ny] = [-Math.sin(angle) * wide, Math.cos(angle) * wide];
  const count = Math.round(Math.hypot(to[0] - from[0], to[1] - from[1]) / 0.075);
  for (let i = 1; i < count; i++) {
    const [x, y] = between(from, to, i / count);
    pen.line(deep(pen.look, color, 0.25), 0.014, [x - nx, y - ny], [x + nx, y + ny]);
  }
  for (const side of [-1, 1]) pen.limb(color, [[from[0] + nx * side, from[1] + ny * side], [to[0] + nx * side, to[1] + ny * side]], [0.0095, 0.0095], 0.012);
};
const drips = ({ pen }: Site, color: string, r: number, angles: readonly number[], long: number) => {
  for (const [i, angle] of angles.entries()) {
    const [x, y] = spotOn(angle, r);
    const length = long * (0.6 + ((i * 0.618) % 1) * 0.8);
    pen.limb(color, [[x, y - 0.03], [x, y + length * 0.6], [x, y + length]], [0.02, 0.012, 0.019], 0);
  }
};

/** What is wrong with a rainbow, and who takes care of it */
const REPAIRS: readonly ((site: Site) => void)[] = [
  // A band has lost its colour
  (site) => {
    const { pen, bands, faint, wood, steel, own } = site;
    const band = 1 + Math.floor(own[0] * 2.99);
    const edge = TOP + 0.12;
    drawBands(site, LEFT_END, RIGHT_END);
    arcPiece(pen, faint, edge, RIGHT_END, 1 - band * BAND, 1 - (band + 1) * BAND, 0);
    const r = 1 - (band + 0.5) * BAND;
    for (const [i, da] of [0.05, 0.1, 0.035].entries()) pen.disc(bands[band], ...spotOn(edge + da * 0.6, r + (i - 1) * 0.032), 0.028);
    drips(site, bands[band], r - 0.03, [TOP - 0.3, TOP - 0.12, TOP + 0.04], 0.17);
    // The roller has a long handle
    const at = spotOn(edge + 0.02, r);
    const hand: Dot = [at[0] + 0.24, -1.12];
    pen.line(deep(pen.look, wood, 0.2), 0.018, hand, [at[0] + 0.05, at[1] - 0.07], at);
    pen.at(at[0], at[1], 1, (p) => p.box(bands[band], -0.075, -0.034, 0.15, 0.068, 0.02, 0.012), edge - TOP);
    act(site, 0, 0.44, -0.9, { face: -1, hip: [0.04, -0.46], neck: [0.03, -0.78], hands: [[-0.2, -0.56], [-0.13, -0.7]], feet: [[-0.1, 0.02], [0.12, 0.1]], legs: [1, 1], arms: [-1, -1] });
    act(site, 1, -0.42, -0.91, { face: 1, hands: [[-0.16, -0.48], [0.18, -0.44]], feet: [[-0.15, 0.08], [0.13, -0.02]], legs: [-1, -1] }, { held: [null, (p) => bucket(p, 0, 0.23, 0.095, bands[band], steel)] });
    bucket(pen, 0.0, -1.0, 0.06, bands[band], steel);
  },
  // The end has to be screwed in
  (site) => {
    const { pen, steel, cloud, own, color } = site;
    const lift = -0.22;
    pen.at(-0.75, 0, 1, (p) => p.at(0.75, 0, 1, (q) => {
      drawBands({ ...site, pen: q }, LEFT_END, RIGHT_END);
      q.box(steel, 0.46, -0.01, 0.58, 0.08, 0.02, 0.014);
      q.poly(deep(q.look, steel, 0.14), [[0.6, 0.07], [0.9, 0.07], [0.86, 0.3], [0.64, 0.3]], 0.014);
      for (let i = 0; i < 4; i++) q.limb(steel, [[0.6 + i * 0.01, 0.105 + i * 0.05], [0.9 - i * 0.01, 0.085 + i * 0.05]], [0.014, 0.014], 0.012);
    }), lift);
    drawCloud(pen, cloud, 1.2, 0.2, 0.44, own[3]);
    // A spanner for two
    pen.at(0.77, -0.17, 1, (p) => {
      const tool = distinct(site.sky, [color(1), color(2), p.look.ink], 90);
      p.limb(tool, [[0.0, 0.02], [0.72, -0.05]], [0.026, 0.026], 0.012);
      p.ball(tool, -0.02, 0.02, 0.1, 0.085, 0, 0.012);
      p.disc(steel, -0.05, 0.02, 0.05);
      p.poly(steel, [[-0.2, -0.015], [0.03, -0.015], [0.03, 0.055], [-0.2, 0.055]], 0);
      p.ball(tool, 0.72, -0.05, 0.036, 0.036, 0, 0.012);
    });
    act(site, 0, 1.42, 0.1, { face: -1, hip: [0.08, -0.46], neck: [0.02, -0.76], hands: [[-0.02, -0.76], [0.04, -0.72]], feet: [[-0.12, 0], [0.22, 0]], legs: [1, 1], arms: [-1, -1] }, { mood: 'sour' });
    act(site, 1, 1.12, -0.23, { face: -1, hip: [0, -0.24], neck: [0, -0.56], hands: [[-0.2, -0.82], [0.2, -0.8]], feet: [[-0.13, 0.06], [0.12, 0.08]], legs: [1, 1], arms: [1, -1] }, { mood: 'laugh' }, WORKER * 0.92);
    act(site, 2, -0.36, -1.09, { ...SIT, hands: [[-0.14, -0.12], [0.16, -0.14]] }, { mood: 'open' });
  },
  // Rolled out like a carpet
  (site) => {
    const { pen, bands, sky, own } = site;
    const edge = TOP + 0.35 + own[1] * 0.2;
    // Where it will lie
    for (let i = 0; i <= 14; i++) {
      const a = mix(edge + 0.12, RIGHT_END, i / 14);
      for (const r of [0.99, 0.51]) pen.disc(lerpColor(sky, pen.look.night ? pen.look.pale : pen.look.ink, 0.4), ...spotOn(a, r), 0.011);
    }
    drawBands(site, LEFT_END, edge);
    pen.at(0, 0, 1, (p) => {
      const h = 0.125;
      p.box(deep(p.look, bands[0], 0.2), 0.49, -0.02, 0.52, h * 1.9, 0.06, 0.014);
      for (let i = 0; i < BANDS; i++) p.flat(deep(p.look, bands[i], 0.1), 1 - (i + 1) * BAND, 0, BAND, h * 1.8);
      for (let i = 0; i < BANDS; i++) p.flat(light(p.look, bands[i], 0.3), 1 - (i + 1) * BAND, 0.02, BAND, h * 0.4);
      p.ball(deep(p.look, bands[0], 0.25), 1.01, h * 0.9, 0.035, h * 0.95, 0, 0.014);
      p.curve(p.look.ink, 0.01, [[1.01, h * 0.3], [1.028, h * 0.9], [1.01, h * 1.4], [0.995, h * 0.95], [1.01, h * 0.7]]);
    }, edge - TAU);
    const hold = spotOn(edge - 0.16, 1.0);
    act(site, 0, hold[0] - 0.06, hold[1] + 0.02, { ...PUSH, feet: [[-0.27, -0.06], [0.0, 0.04]] }, { mood: 'open' });
    act(site, 1, -0.3, -0.95, { face: 1, hands: [[-0.24, -0.86], [0.24, -0.96]], arms: [-1, 1], feet: [[-0.1, 0.03], [0.1, -0.02]] }, { mood: 'laugh' });
    // The other one pulls
    const grip = spotOn(edge + 0.24, 1.0);
    pen.line(pen.look.night ? pen.look.pale : deep(pen.look, site.wood, 0.4), 0.012, grip, [1.24, -0.24]);
    act(site, 2, 1.32, 0.04, { face: -1, hip: [0.1, -0.44], neck: [0.17, -0.74], hands: [[-0.16, -0.68], [-0.12, -0.72]], feet: [[-0.16, 0], [0.12, 0]], legs: [1, 1], arms: [-1, -1] });
  },
  // The last piece comes from above
  (site) => {
    const { pen, cloud, own, color } = site;
    const gap = 0.27;
    drawBands(site, LEFT_END, TOP - gap);
    drawBands(site, TOP + gap, RIGHT_END);
    const rope = pen.look.night ? lerpColor(pen.look.pale, pen.look.ink, 0.2) : lerpColor(pen.look.ink, pen.look.pale, 0.25);
    const swing = (own[2] - 0.5) * 0.16;
    for (const x of [-0.2, 0.2]) pen.line(rope, 0.012, [x * 0.5, -1.5], [x + swing * 0.3, -1.17]);
    pen.at(0, -0.17, 1, (p) => drawBands({ ...site, pen: p }, TOP - gap * 0.94, TOP + gap * 0.94), swing);
    drawCloud(pen, cloud, 0, -1.48, 0.42, own[3]);
    pen.ball(color(1), 0, -1.45, 0.06, 0.06, 0, 0.012);
    pen.line(rope, 0.014, [0, -1.45], [0.04, -1.42]);
    act(site, 0, -0.52, -0.86, { face: 1, hands: [[0.12, -0.88], [0.26, -0.78]], feet: [[-0.17, 0.12], [0.09, -0.03]], arms: [1, 1], legs: [-1, -1] }, { mood: 'open' });
    act(site, 1, 0.54, -0.85, { face: -1, hands: [[-0.26, -0.72], [0.2, -0.96]], feet: [[-0.09, -0.03], [0.17, 0.12]], arms: [-1, -1], legs: [1, 1] }, { held: [null, (p) => {
      p.line(p.look.ink, 0.022, [0, 0.06], [0, -0.26]);
      p.poly(color(2), [[0.0, -0.26], [0.22, -0.2], [0.0, -0.1]]);
    }] });
  },
  // It is torn, and somebody can sew
  (site) => {
    const { pen, bands, color, own } = site;
    drawBands(site, LEFT_END, RIGHT_END);
    const { ink, pale } = pen.look;
    const tear = TOP - 0.55;
    pen.poly(site.sky, [spotOn(tear - 0.05, 1.012), spotOn(tear + 0.02, 0.86), spotOn(tear - 0.03, 0.78), spotOn(tear + 0.03, 0.66), spotOn(tear + 0.07, 0.8), spotOn(tear + 0.06, 0.88), spotOn(tear + 0.09, 1.012)], 0.012);
    for (const r of [0.94, 0.86, 0.78, 0.7]) pen.line(ink, 0.016, spotOn(tear - 0.11, r), spotOn(tear + 0.13, r - 0.02));
    // A patch from an old pair of trousers
    const patch = distinct(bands[2], [pale, color(3), ink], 80);
    pen.at(...spotOn(TOP + 0.42, 0.75), 1, (p) => {
      p.box(patch, -0.16, -0.15, 0.32, 0.3, 0.03, 0.012);
      for (const x of [-0.08, 0, 0.08]) p.line(deep(p.look, patch, 0.3), 0.014, [x, -0.14], [x, 0.14]);
      for (let i = 0; i < 4; i++) for (const side of [-1, 1]) {
        p.line(ink, 0.014, [side * 0.13, -0.105 + i * 0.07], [side * 0.2, -0.105 + i * 0.07]);
        p.line(ink, 0.014, [-0.105 + i * 0.07, side * 0.12], [-0.105 + i * 0.07, side * 0.19]);
      }
    }, 0.42 + (own[4] - 0.5) * 0.4);
    const thread = distinct(site.sky, [ink, pale], 100);
    act(site, 0, -0.18, -0.98, { ...SIT, face: -1, hands: [[-0.26, -0.36], [-0.12, -0.24]], feet: [[-0.28, 0.14], [-0.24, 0.18]], legs: [1, 1], arms: [-1, -1], neck: [0.02, -0.38] }, { mood: 'calm', held: [(p) => {
      p.line(p.look.ink, 0.034, [0.03, -0.17], [-0.12, 0.26]);
      p.line(site.steel, 0.02, [0.03, -0.17], [-0.12, 0.26]);
    }, null] });
    pen.curve(thread, 0.011, [[-0.28, -1.21], [-0.12, -1.36], [0.08, -1.22], [0.2, -1.3], [0.32, -1.18]]);
    act(site, 1, 0.42, -0.9, { face: -1, hands: [[-0.2, -0.66], [0.16, -0.62]], feet: [[-0.09, 0], [0.13, 0.12]], legs: [1, 1], arms: [-1, -1] }, { held: [(p) => {
      p.box(color(2), -0.09, -0.11, 0.18, 0.2, 0.02);
      for (const y of [-0.12, 0.1]) p.box(site.wood, -0.12, y - 0.02, 0.24, 0.045, 0.02);
    }, null] });
  },
  // The outer band has come loose
  (site) => {
    const { pen, bands, steel, faint } = site;
    const from = TOP - 0.1;
    drawBands(site, LEFT_END, RIGHT_END);
    arcPiece(pen, faint, from, RIGHT_END, 1.002, 1 - BAND, 0);
    for (let i = 0; i < 9; i++) pen.disc(deep(pen.look, faint, 0.2), ...spotOn(from + 0.14 + i * 0.15, 0.95), 0.014);
    const [x, y] = spotOn(from, 0.95);
    const loose: Dot[] = [[x, y], [0.22, -1.03], [0.56, -1.12], [0.92, -1.0], [1.12, -0.74], [1.02, -0.52], [0.86, -0.62], [0.95, -0.74]];
    pen.limb(bands[0], loose, [0.05, 0.05, 0.05, 0.05, 0.048, 0.045, 0.042, 0.036], 0.012);
    act(site, 0, 0.36, -0.9, { face: 1, hip: [-0.02, -0.4], neck: [-0.1, -0.7], hands: [[0.12, -0.62], [0.16, -0.58]], feet: [[-0.15, -0.03], [0.16, 0.1]], legs: [-1, -1], arms: [1, 1] }, { mood: 'sour', lap: (p) => p.limb(bands[0], [[-0.2, -0.56], [0.14, -0.6], [0.4, -0.54]], [0.12, 0.12, 0.12], 0.02) });
    act(site, 1, -0.4, -0.92, { face: 1, hip: [0, -0.3], neck: [0.1, -0.6], hands: [[-0.06, -0.24], [0.33, -0.3]], feet: [[-0.2, 0.08], [0.1, -0.02]], legs: [-1, -1], arms: [1, 1] }, { held: [null, (p) => {
      p.limb(site.wood, [[0, 0], [0.12, 0.12]], [0.02, 0.02]);
      p.poly(p.look.pale, [[0.09, 0.14], [0.15, 0.08], [0.23, 0.17], [0.16, 0.22]]);
    }] });
    bucket(pen, -0.13, -1.0, 0.055, pen.look.pale, steel);
    act(site, 2, 1.28, 0.02, { face: -1, hands: [[-0.24, -0.98], [-0.14, -0.96]], feet: [[-0.1, 0], [0.14, 0]], arms: [-1, -1], legs: [1, 1] }, { mood: 'open' });
    pen.line(pen.look.night ? pen.look.pale : pen.look.ink, 0.011, [1.18, -0.38], [1.06, -0.52]);
  },
  // Scaffolding on the left, all of it is very dusty
  (site) => {
    const { pen, bands, faint, wood, steel, color } = site;
    drawBands(site, LEFT_END, RIGHT_END);
    for (let i = 0; i < BANDS; i++) arcPiece(pen, lerpColor(bands[i], faint, 0.62), LEFT_END, LEFT_END + 0.72 + (i % 2) * 0.09, 1 - i * BAND + 0.001, 1 - (i + 1) * BAND, 0);
    const pole = lerpColor(steel, pen.look.ink, 0.15);
    for (const x of [-1.14, -0.76, -0.4]) pen.limb(pole, [[x, 0.06], [x, x < -1 ? -0.72 : -0.96]], [0.012, 0.012], 0.01);
    pen.line(pole, 0.014, [-1.14, 0], [-0.76, -0.38]);
    pen.line(pole, 0.014, [-0.76, 0], [-1.14, -0.38]);
    for (const [y, a, b] of [[-0.38, -1.22, -0.34], [-0.8, -0.86, -0.32]] as const) pen.box(wood, a, y, b - a, 0.035, 0.01, 0.012);
    act(site, 0, -0.98, -0.38, { face: 1, hands: [[0.2, -0.86], [0.24, -0.62]], feet: [[-0.12, 0], [0.1, 0]], arms: [1, 1], legs: [-1, -1] }, { held: [(p) => {
      p.box(color(2), -0.05, -0.1, 0.16, 0.1, 0.04);
      for (const [x, y, r] of [[0.02, -0.15, 0.06], [0.12, -0.12, 0.05], [0.1, -0.2, 0.04]]) p.ball(p.look.pale, x, y, r, r, 0, 0.012);
    }, null] });
    act(site, 1, -0.56, -0.8, { face: -1, hip: [0.02, -0.44], neck: [-0.05, -0.74], hands: [[-0.26, -0.44], [-0.12, -0.5]], feet: [[-0.1, 0], [0.16, 0]], arms: [-1, -1], legs: [1, 1] }, { mood: 'laugh', held: [(p) => {
      p.limb(site.wood, [[0.14, -0.1], [-0.1, 0.16]], [0.018, 0.018]);
      p.box(color(1), -0.2, 0.12, 0.18, 0.08, 0.02);
    }, null] });
    for (const [x, y, r] of [[-0.72, -0.62, 0.035], [-0.86, -0.7, 0.026], [-0.66, -0.5, 0.022], [-0.8, -0.56, 0.02]]) pen.ball(withAlpha(pen.look.pale, 0.75), x, y, r, r, 0, 0.008);
    bucket(pen, -0.62, -0.38, 0.055, near(pen.look, 200, 0.7), steel);
    act(site, 2, 0.3, -0.95, { ...SIT, hands: [[0.1, -0.12], [0.16, -0.32]] }, { held: [null, (p) => {
      p.box(p.look.pale, -0.02, -0.08, 0.09, 0.1, 0.02);
      p.stroke(p.look.pale, 0.02, (c) => c.arc(0.08, -0.03, 0.03, -1.5, 1.5));
    }] });
  },
];

/** What they do when a rainbow is ready */
const BREAKS: readonly ((site: Site) => void)[] = [
  // The best way home
  (site) => {
    const { pen, wood, cloud, own } = site;
    drawBands(site, LEFT_END, RIGHT_END);
    ladder(pen, wood, [-1.12, 0.1], [-0.72, -0.76]);
    for (const [i, angle, up] of [[0, TOP + 0.62, 1], [1, TOP + 1.12, 1], [2, TOP + 0.18, 0]] as const) {
      const [x, y] = spotOn(angle, 1.0);
      act(site, i, x, y, up ? { ...SIT, neck: [-0.1, -0.37], hands: [[-0.2, -0.66], [0.1, -0.72]], arms: [-1, 1], feet: [[0.32, 0.0], [0.34, -0.03]] } : { ...SIT, hands: [[-0.12, -0.06], [0.14, -0.1]] }, { mood: up ? 'laugh' : 'open' }, WORKER, (angle - TOP) * 0.95);
    }
    // One is already down
    const { wear } = site.crew(3);
    for (const x of [1.2, 1.31]) pen.limb(wear.low, [[x, 0.0], [x + 0.03, -0.2]], [0.026, 0.02], 0.01);
    for (const x of [1.24, 1.35]) pen.ball(wear.shoe, x, -0.225, 0.034, 0.022, -0.4, 0.01);
    drawCloud(pen, cloud, 1.2, 0.14, 0.42, own[3]);
    act(site, 4, -0.9, -0.36, { face: 1, back: false, hip: [-0.02, -0.46], neck: [0.03, -0.77], hands: [[0.14, -0.78], [0.12, -0.6]], feet: [[-0.03, 0.02], [0.08, -0.14]], legs: [-1, -1], arms: [1, 1] }, {}, WORKER, 0.2);
  },
  // Lunch with a view
  (site) => {
    const { pen, color, wood } = site;
    drawBands(site, LEFT_END, RIGHT_END);
    const seats: [number, Mood][] = [[-0.34, 'laugh'], [0, 'smile'], [0.34, 'closed']];
    for (const [i, [x, mood]] of seats.entries()) act(site, i, x, -Math.sqrt(1 - x * x) + 0.02, { face: 0, hip: [0, -0.05], neck: [0, -0.37], hands: i === 1 ? [[-0.12, -0.2], [0.16, -0.24]] : [[-0.1, -0.1], [i ? 0.12 : -0.02, -0.24]], feet: [[-0.08, 0.32], [0.08, 0.34]], legs: [0, 0], arms: [1, -1] }, {
      mood,
      held: [null, i === 0 ? (p) => {
        p.poly(near(p.look, 38, 0.72), [[-0.12, 0.02], [0.12, 0.02], [0.08, -0.05], [-0.08, -0.05]]);
        p.limb(near(p.look, 110, 0.55), [[-0.11, 0.035], [0, 0.05], [0.11, 0.035]], [0.02, 0.02]);
        p.poly(near(p.look, 38, 0.72), [[-0.12, 0.05], [0.12, 0.05], [0.12, 0.09], [-0.12, 0.09]]);
      } : i === 1 ? (p) => {
        p.box(color(2), -0.045, -0.2, 0.09, 0.2, 0.02);
        p.box(p.look.pale, -0.05, -0.25, 0.1, 0.06, 0.02);
      } : (p) => p.ball(near(p.look, 0, 0.5), 0, -0.05, 0.065)],
    });
    pen.box(color(1), 0.56, -0.93, 0.17, 0.11, 0.02, 0.012);
    pen.arc(pen.look.ink, 0.012, 0.645, -0.93, 0.04, Math.PI, 0);
    // A bird has seen the bread
    pen.at(-0.66, -0.8, 0.085, (p) => {
      p.blob(color(3), [[-1, -0.3], [-0.2, -0.7], [0.4, -1.2], [0.9, -0.9], [0.8, -0.2], [0.2, 0.3], [-0.7, 0.1]]);
      p.facet(near(p.look, 40, 0.65), [0.85, -0.95], [1.4, -0.75], [0.85, -0.6]);
      p.disc(p.look.ink, 0.5, -0.85, 0.1);
      for (const x of [0, 0.3]) p.line(wood, 0.12, [x, 0.2], [x, 0.7]);
    }, 0, false, 0.12);
  },
  // It has to shine
  (site) => {
    const { pen, color } = site;
    drawBands(site, LEFT_END, RIGHT_END);
    act(site, 0, 0.3, -0.95, { face: 1, hip: [-0.06, -0.24], neck: [0.12, -0.46], hands: [[0.3, -0.1], [0.36, 0.06]], feet: [[-0.3, 0.0], [-0.22, 0.03]], legs: [-1, -1], arms: [-1, 1] }, { held: [null, (p) => p.blob(color(2), [[-0.09, -0.04], [0.02, -0.06], [0.12, 0], [0.09, 0.06], [-0.08, 0.05]])] });
    act(site, 1, -0.36, -0.93, { face: 1, hands: [[-0.18, -0.5], [0.16, -0.86]], feet: [[-0.1, 0.05], [0.1, -0.02]], arms: [-1, 1] }, { mood: 'closed' });
    for (const [angle, r, s] of [[TOP + 0.85, 0.86, 0.1], [TOP - 0.7, 0.7, 0.08], [TOP + 0.1, 0.62, 0.07], [TOP + 1.3, 0.66, 0.06], [TOP - 1.2, 0.9, 0.06]]) {
      const [x, y] = spotOn(angle, r);
      pen.facet(pen.look.pale, ...Array.from({ length: 8 }, (_, i): Dot => polar(i % 2 ? s * 0.26 : s, i * 0.785, x, y)));
    }
  },
];

/** Below the arch: 0.8 wide, 0.45 high, the ground is a cloud at y = 0 */
const YARDS: readonly ((site: Site) => void)[] = [
  // The paint cart is older than the rainbow
  (site) => {
    const { pen, bands, wood, steel } = site;
    const old = deep(pen.look, wood, 0.2);
    for (const [i, x] of [-0.18, -0.06, 0.06, 0.18].entries()) bucket(pen, x + 0.06, -0.15 - (i % 2) * 0.012, 0.052, bands[(i * 2) % BANDS], steel);
    pen.at(0.06, -0.12, 1, (p) => {
      p.box(old, -0.29, -0.04, 0.58, 0.1, 0.01, 0.012);
      for (const y of [-0.005, 0.03]) p.line(deep(p.look, old, 0.35), 0.009, [-0.28, y], [0.28, y]);
      p.line(p.look.ink, 0.014, [-0.05, -0.03], [0.05, 0.04]);
      p.line(p.look.ink, 0.014, [0.05, -0.03], [-0.05, 0.04]);
    }, 0.05);
    for (const [x, r] of [[-0.12, 0.09], [0.25, 0.075]]) {
      pen.ball(wood, x, 0.0, r, r, 0, 0.012);
      pen.disc(site.cloud, x, 0.0, r * 0.68);
      for (let i = 0; i < 3; i++) pen.line(wood, 0.014, polar(r * 0.8, i * 1.05 + x, x, 0.0), polar(-r * 0.8, i * 1.05 + x, x, 0.0));
      pen.disc(deep(pen.look, wood, 0.5), x, 0.0, 0.02);
    }
    pen.line(old, 0.022, [-0.22, -0.12], [-0.36, -0.2]);
    act(site, 5, -0.4, 0.07, { face: -1, hip: [-0.02, -0.46], neck: [-0.08, -0.77], hands: [[0.12, -0.7], [0.14, -0.66]], feet: [[-0.2, 0], [0.12, 0]], legs: [1, 1], arms: [1, 1] }, {}, 0.38);
  },
  // Clouds on the line
  (site) => {
    const { pen, wood, cloud, color, own } = site;
    for (const x of [-0.42, 0.42]) pen.limb(wood, [[x, 0.08], [x, -0.42]], [0.013, 0.013], 0.01);
    pen.curve(pen.look.night ? pen.look.pale : pen.look.ink, 0.01, [[-0.42, -0.4], [0, -0.34], [0.42, -0.4]]);
    for (const [i, x] of [-0.26, 0.02, 0.28].entries()) {
      drawCloud(pen, i === 1 ? light(pen.look, near(pen.look, 340, 0.75), 0.5) : cloud, x, -0.24, 0.14, own[i + 4]);
      for (const d of [-0.05, 0.05]) pen.box(color(i), x + d - 0.009, -0.375, 0.018, 0.05, 0.004, 0.008);
      pen.limb(near(pen.look, 205, 0.65), [[x + 0.04, -0.16 + i * 0.02], [x + 0.04, -0.12 + i * 0.02]], [0.006, 0.013], 0);
    }
    act(site, 5, -0.06, 0.08, { face: 1, hands: [[0.08, -0.98], [0.2, -0.92]], feet: [[-0.08, 0], [0.08, 0]], arms: [1, 1], back: false }, {}, 0.36);
  },
  // The weekly wash
  (site) => {
    const { pen, wood, cloud, own, steel } = site;
    drawCloud(pen, light(pen.look, cloud, 0.4), 0.1, -0.17, 0.26, own[6]);
    pen.disc(lerpColor(cloud, pen.look.ink, 0.3), 0.02, -0.24, 0.035, 0.02);
    pen.disc(lerpColor(cloud, pen.look.ink, 0.3), 0.18, -0.2, 0.03, 0.02);
    pen.poly(wood, [[-0.16, -0.13], [0.36, -0.13], [0.3, 0.08], [-0.1, 0.08]], 0.012);
    for (const y of [-0.085, 0.02]) pen.line(steel, 0.018, [-0.13, y], [0.33, y]);
    for (const [x, y, r] of [[-0.12, -0.14, 0.05], [-0.03, -0.16, 0.04], [0.06, -0.13, 0.05], [0.17, -0.14, 0.045], [0.27, -0.15, 0.05], [0.35, -0.12, 0.035], [0.4, 0.03, 0.04]]) pen.ball(pen.look.pale, x, y, r, r, 0, 0.008);
    for (const [x, y, r] of [[-0.2, -0.36, 0.025], [0.3, -0.36, 0.03], [0.4, -0.26, 0.02]]) pen.stroke(pen.look.night ? pen.look.pale : near(pen.look, 205, 0.5), 0.01, (c) => c.arc(x, y, r, 0, TAU));
    act(site, 5, -0.28, 0.08, { face: 1, hip: [-0.05, -0.45], neck: [0.09, -0.72], hands: [[0.3, -0.52], [0.34, -0.66]], feet: [[-0.18, 0], [0.05, 0]], legs: [-1, -1], arms: [1, 1] }, { held: [null, (p) => {
      p.box(p.look.brights[0], -0.09, -0.02, 0.2, 0.06, 0.02);
      for (let i = 0; i < 6; i++) p.line(p.look.pale, 0.016, [-0.07 + i * 0.032, 0.04], [-0.07 + i * 0.032, 0.085]);
    }] }, 0.37);
  },
  // There is a duck in the violet
  (site) => {
    const { pen, bands, steel, wood } = site;
    const violet = bands[BANDS - 1];
    const back = light(pen.look, violet, 0.15);
    pen.at(0.16, -0.16, 1, (p) => {
      p.blob(back, [[-0.12, 0.04], [-0.15, -0.06], [-0.04, -0.05], [0.0, -0.13], [0.06, -0.18], [0.13, -0.15], [0.13, -0.08], [0.1, -0.02], [0.12, 0.04]], 0.012);
      p.facet(near(p.look, 38, 0.65), [0.12, -0.13], [0.21, -0.1], [0.12, -0.085]);
      p.disc(p.look.ink, 0.085, -0.125, 0.012);
      p.curve(deep(p.look, violet, 0.3), 0.012, [[-0.08, -0.02], [-0.02, 0.01], [0.04, -0.02]]);
    });
    bucket(pen, 0.16, 0.1, 0.15, violet, steel);
    pen.blob(back, [[0.05, -0.14], [0.08, -0.2], [0.24, -0.2], [0.27, -0.14], [0.16, -0.105]], 0);
    pen.ball(violet, -0.08, 0.1, 0.09, 0.024, 0, 0);
    pen.curve(deep(pen.look, wood, 0.2), 0.016, [[-0.26, -0.18], [-0.12, -0.36], [0.06, -0.44]]);
    pen.line(pen.look.night ? pen.look.pale : pen.look.ink, 0.008, [0.06, -0.44], [0.25, -0.33]);
    act(site, 5, -0.36, 0.09, { face: 1, hands: [[0.2, -0.66], [0.26, -0.74]], hip: [-0.04, -0.46], neck: [-0.07, -0.78], feet: [[-0.14, 0], [0.1, 0]], legs: [-1, -1], arms: [1, 1] }, { mood: 'open' }, 0.38);
  },
  // The plan says something else
  (site) => {
    const { pen, bands, color } = site;
    const paper = pen.look.pale;
    act(site, 5, -0.2, 0.08, { face: 1, hands: [[0.24, -0.72], [0.28, -0.56]], feet: [[-0.09, 0], [0.09, 0]], arms: [1, 1] }, { mood: 'sour' }, 0.38);
    act(site, 6, 0.32, 0.08, { face: -1, hands: [[-0.2, -0.6], [0.02, -0.92]], feet: [[-0.09, 0], [0.09, 0]], arms: [-1, 1] }, { mood: 'open' }, 0.38);
    pen.at(0.06, -0.2, 1, (p) => {
      p.box(paper, -0.15, -0.1, 0.3, 0.2, 0.01, 0.012);
      for (let i = 0; i < 3; i++) p.arc(bands[i * 2], 0.018, 0, -0.045, 0.11 - i * 0.026, 0, Math.PI);
      p.disc(color(1), 0.12, -0.075, 0.014);
    }, -0.08);
    act(site, 5, -0.2, 0.08, { face: 1, hands: [[0.24, -0.72], [0.28, -0.56]], feet: [[-0.09, 0], [0.09, 0]], arms: [1, 1] }, { mood: 'sour', hat: site.crew(5).hat }, 0.0001);
  },
  // The night shift
  (site) => {
    const { pen, color, wood, steel, bands } = site;
    for (const x of [-0.42, 0.42]) pen.line(wood, 0.014, [x * 1.12, -0.32], [x * 0.7, -0.2]);
    const cloth = color(2);
    const { wear, hat } = site.crew(5);
    pen.at(-0.21, -0.2, 0.075, (p) => drawHead(p, wear, 0.2, false, 'closed', hat), -0.75, false, 0.12);
    pen.form(cloth, (c) => {
      c.moveTo(-0.32, -0.21);
      c.quadraticCurveTo(0, 0.13, 0.32, -0.21);
      c.quadraticCurveTo(0, -0.12, -0.32, -0.21);
    }, 0.012);
    for (const x of [-0.12, 0, 0.12]) pen.curve(deep(pen.look, cloth, 0.25), 0.011, [[x, -0.165 + x * x * -0.6], [x * 1.05, -0.05 - x * x * 1.8]]);
    for (const [x, d] of [[0.27, 0.02], [0.31, -0.02]]) pen.ball(wear.shoe, x, -0.24 + d, 0.022, 0.036, 0.3, 0.01);
    bucket(pen, 0.14, 0.09, 0.05, bands[1], steel);
    bucket(pen, -0.06, 0.09, 0.055, bands[3], steel);
  },
];

export const rainbowRepairCrews: PatternGenerator = {
  name: 'rainbow-repair-crews',
  displayName: 'Rainbow Repair Crews',
  description: 'Somebody has to look after the rainbows. Crews in helmets repaint a faded band, screw in the end, roll out a new one like a carpet and hang wet clouds on the line, and in the violet bucket sits a duck.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const [places, order, people, air] = [forkPlaces(rand), forkRand(rand), forkPlaces(rand), forkPlaces(rand)];
    const [slideX, slideY, firstRepair, firstBreak, firstYard, firstColor] = rolls(order, 6);
    const rainbowSize = getParam(options, paramDefs, 'rainbowSize');
    const repair = getParam(options, paramDefs, 'repair');
    const weather = getParam(options, paramDefs, 'weather');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), rainbowSize * 0.29, 92);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const sky = lerpColor(bg, near(look, 205, night ? 0.3 : 0.78), night ? 0.32 : 0.62);
    const cloud = night ? lerpColor(sky, lerpColor(pale, near(look, 215, 0.8), 0.35), 0.66) : lerpColor(pale, sky, contrastRatio(pale, sky) < 1.12 ? 0 : 0.12);
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);

    // Red outside, violet inside. Neighbours that come out alike get another brightness
    const hues = [2, 32, 50, 140, 215, 285];
    const bands: string[] = [];
    for (let i = 0; i < BANDS; i++) {
      const hue = hues[i + (i > 1 ? 1 : 0)];
      const levels = night ? [0.6, 0.72, 0.5, 0.82, 0.4] : [0.5, 0.64, 0.38, 0.74, 0.3];
      const options = look.single ? [0.35, 0.75, 0.5, 0.9, 0.2].map((level) => toned(look, brights[0], level)).slice(i).concat(brights) : [nearestHue(brights, hue), ...levels.map((level) => near(look, hue, level))];
      const free = options.filter((color) => contrastRatio(color, sky) >= 1.18);
      bands.push(i ? distinct(bands[i - 1], free.length > 0 ? free : options, 60) : (free[0] ?? options[0]));
    }
    const colors = brights.filter((color) => contrastRatio(color, sky) >= 1.35);
    const pool = colors.length > 1 ? colors : [...colors, night ? pale : ink, lerpColor(ink, pale, 0.5)];
    const helmets = [near(look, 48, 0.78), pale, near(look, 25, 0.62)];
    const [stepX, stepY] = [2.62, 1.62];
    const [cols, rows] = [Math.ceil(halfX / stepX) + 2, Math.ceil(halfY / stepY) + 2];
    const rain = near(look, 208, night ? 0.6 : 0.52);

    const spotOf = (col: number, row: number): Dot => [(col + slideX - 0.5 + (row % 2 ? 0.5 : 0)) * stepX, (row + slideY - 0.5) * stepY + 0.4];
    // Small weather between the rainbows
    for (let row = -rows; row <= rows; row++) for (let col = -cols; col <= cols; col++) {
      const [x, y] = spotOf(col, row);
      const own = rolls(air(col, row), 12);
      for (const [k, dx, dy] of [[0, 0.5, -0.62], [1, 0.42, -1.06], [2, -0.36, -1.2]] as const) {
        if (own[k] > weather * 1.1) continue;
        const [cx, cy] = [x + dx * stepX + (own[k + 3] - 0.5) * 0.2, y + dy + (own[k + 6] - 0.5) * 0.14];
        const wide = 0.24 + own[k + 9] * 0.14;
        if (own[k + 6] < weather * 0.6) for (let i = 0; i < 7; i++) pen.limb(rain, [[cx + (i - 3) * 0.055, cy + 0.12 + (i % 3) * 0.07], [cx + (i - 3) * 0.055 - 0.014, cy + 0.17 + (i % 3) * 0.07]], [0.005, 0.012], 0);
        drawCloud(pen, lerpColor(cloud, sky, 0.25), cx, cy, wide, own[k + 9]);
      }
    }
    for (let row = -rows; row <= rows; row++) for (let col = -cols; col <= cols; col++) {
      const own = rolls(places(col, row), 12);
      const base = spotOf(col, row);
      const [x, y] = [base[0] + (own[8] - 0.5) * 0.14, base[1] + (own[9] - 0.5) * 0.26];
      if (Math.abs(x) > halfX + 1.7 || y < -halfY - 0.6 || y > halfY + 1.8) continue;
      const color = (index: number) => pool[wrap(index + col + row * 2 + Math.floor(firstColor * 7), pool.length)];
      pen.at(x, y, 1, (p) => {
        const site: Site = {
          pen: p,
          bands,
          sky,
          faint: lerpColor(sky, night ? pale : cloud, night ? 0.22 : 0.62),
          steel: lerpColor(ink, pale, night ? 0.6 : 0.68),
          wood: near(look, 32, night ? 0.6 : 0.56),
          cloud,
          own,
          color,
          crew: (index) => {
            const wear = wearOf(look, people(col * 8 + index, row), sky, pool);
            const overall = distinct(wear.top, [color(index), color(index + 1), color(index + 2), ink], 90);
            const helmet = helmets[wrap(index + col + row, 3)];
            return {
              wear: { ...wear, cut: 'trousers', cloth: wear.cloth === 3 ? 1 : wear.cloth, low: overall, shoe: distinct(overall, [ink, pale], 60), child: false },
              hat: (h) => {
                const shell = distinct(sky, [helmet, helmets[0], helmets[2]], 40);
                h.form(shell, (c) => {
                  c.moveTo(-1.1, -0.26);
                  c.bezierCurveTo(-1.14, -1.62, 1.14, -1.62, 1.1, -0.26);
                  c.quadraticCurveTo(0, -0.5, -1.1, -0.26);
                });
                h.limb(deep(look, shell, 0.12), [[-1.24, -0.24], [0, -0.44], [1.24, -0.24]], [0.09, 0.11, 0.09]);
                h.limb(light(look, shell, 0.4), [[-0.06, -1.2], [0.04, -0.62]], [0.12, 0.14], 0);
              },
              bib: (b) => {
                b.box(overall, -0.05, 0.12, 0.1, 0.2, 0.012, 0.012);
                for (const side of [-1, 1]) b.line(overall, 0.024, [side * 0.044, 0.02], [side * 0.036, 0.14]);
                b.disc(distinct(overall, [pale, ink], 60), 0, 0.2, 0.016);
              },
            };
          },
        };
        // In every row all kinds of work come up before one comes back
        const turn = col + row * 3;
        if ((own[10] * 0.35 + wrap(turn * 0.618 + firstBreak, 1) * 0.65) < repair) REPAIRS[wrap(turn + Math.floor(firstRepair * REPAIRS.length), REPAIRS.length)](site);
        else BREAKS[wrap(turn + Math.floor(firstBreak * BREAKS.length), BREAKS.length)](site);
        for (const [side, wide] of [[-1, 0.42], [1, 0.4]]) drawCloud(p, cloud, side * 0.76, 0.1, wide, own[side > 0 ? 5 : 6]);
        drawCloud(p, cloud, 0, 0.17, 0.44, own[7]);
        YARDS[wrap(col * 2 + row * 5 + Math.floor(firstYard * YARDS.length), YARDS.length)]({ ...site, pen: p });
      });
    }
    ctx.restore();
  },
};
