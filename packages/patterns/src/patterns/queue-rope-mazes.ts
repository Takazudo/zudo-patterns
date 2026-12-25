import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'laneWidth', label: 'Lane Width', min: 0.85, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'patience', label: 'Patience (new to age-old)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'crowd', label: 'Crowd', min: 0.45, max: 1, step: 0.05, defaultValue: 0.92 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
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

// ── Those who wait. One person is one unit tall and stands at the origin. ─────────

interface Waiting {
  pen: Pen;
  wear: Wear;
  /** Where the queue goes: -1 left, 1 right, 0 towards us or away */
  face: number;
  back: boolean;
  own: readonly number[];
  /** How long somebody has been here, 0 to 1 */
  time: number;
  tint: (hue: number, level: number) => string;
}

const LEGS: Pose['feet'] = [[-0.075, 0], [0.075, 0]];
/** The usual way to wait: turned along the queue */
const waits = ({ face, back }: Waiting, change: Partial<Pose> = {}): Pose =>
  posed({ face, back, feet: LEGS, hands: [[-0.13, -0.47], [0.13, -0.47]], arms: face < 0 ? [-1, -1] : face > 0 ? [1, 1] : [1, -1], legs: face < 0 ? [1, 1] : face > 0 ? [-1, -1] : [0, 0], ...change });

const bag = (pen: Pen, color: string, x: number, w: number, h: number) => {
  pen.arc(pen.look.ink, 0.024, x, -h, w * 0.2, Math.PI, TAU);
  pen.box(color, x - w / 2, -h, w, h, 0.03);
  for (const s of [-0.3, 0.3]) pen.flat(deep(pen.look, color, 0.4), x + w * s - 0.014, -h, 0.028, h);
  pen.disc(light(pen.look, color, 0.6), x, -h * 0.55, 0.026);
};

/** A chair with somebody in it, turned to the right */
const SIT: Pose = posed({ face: 0.7, hip: [-0.06, -0.27], neck: [-0.13, -0.58], hands: [[0.02, -0.36], [0.1, -0.34]], feet: [[0.24, -0.01], [0.28, 0]], arms: [-1, -1], legs: [-1, -1] });

const table = (pen: Pen, color: string, x: number, w: number, h: number) => {
  for (const s of [-1, 1]) pen.line(pen.look.ink, 0.024, [x + s * w * 0.4, 0], [x + s * w * 0.4, -h]);
  pen.box(color, x - w / 2, -h - 0.03, w, 0.045, 0.012);
};

/** Those who came lately */
const FRESH: readonly ((w: Waiting) => void)[] = [
  (w) => { // With two suitcases
    drawPerson(w.pen, w.wear, waits(w));
    bag(w.pen, w.tint(20 + w.own[1] * 300, 0.5), -0.27, 0.22, 0.22);
    bag(w.pen, w.tint(200 - w.own[2] * 170, 0.6), 0.26, 0.19, 0.3);
  },
  (w) => { // Reads a newspaper
    const { pen, wear } = w;
    drawPerson(pen, wear, waits(w, { back: false, hands: [[-0.14, -0.66], [0.14, -0.66]], arms: [1, -1] }));
    pen.poly(pen.look.pale, [[-0.19, -0.79], [0, -0.75], [0.19, -0.79], [0.19, -0.52], [0, -0.48], [-0.19, -0.52]]);
    pen.line(deep(pen.look, pen.look.pale, 0.4), 0.01, [0, -0.75], [0, -0.48]);
    for (const s of [-1, 1]) {
      pen.flat(w.tint(205, 0.5), s * 0.1 - 0.06, -0.735, 0.12, 0.07);
      for (const y of [-0.635, -0.6, -0.565]) pen.line(deep(pen.look, pen.look.pale, 0.5), 0.01, [s * 0.1 - 0.06, y], [s * 0.1 + 0.06, y]);
      pen.ball(wear.skin, s * 0.185, -0.66, 0.03);
    }
  },
  (w) => { // Under an umbrella
    const { pen, wear } = w;
    const cloth = distinct(wear.hair, [w.tint(w.own[1] * 360, 0.56), pen.look.pale], 80);
    drawPerson(pen, wear, waits(w, { hands: [[-0.14, -0.5], [0.11, -0.72]] }), { held: [null, (h) => h.line(pen.look.ink, 0.022, [0, 0.08], [0, -0.42])] });
    pen.form(cloth, (c) => {
      c.moveTo(-0.23, -1.06);
      c.quadraticCurveTo(-0.17, -1.36, 0.11, -1.38);
      c.quadraticCurveTo(0.39, -1.36, 0.45, -1.06);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.365 - i * 0.17, -1.13, 0.28 - i * 0.17, -1.06);
      c.closePath();
    });
    for (const x of [-0.06, 0.11, 0.28]) pen.curve(deep(pen.look, cloth, 0.35), 0.012, [[0.11, -1.38], [mix(0.11, x, 0.8), -1.22], [x, -1.07]]);
  },
  (w) => { // A child with a balloon
    const { pen } = w;
    pen.at(0, 0, 0.74, (p) => drawPerson(p, { ...w.wear, child: true, beard: 0, cloth: 1 }, waits(w, { hands: [[-0.13, -0.47], [0.2, -0.84]], arms: [1, 1] }), {
      held: [null, (h) => {
        const paint = w.tint(w.own[1] < 0.5 ? 5 : 200, 0.55);
        h.curve(h.look.ink, 0.014, [[0, 0], [0.05, -0.2], [0, -0.4]]);
        h.ball(paint, 0, -0.56, 0.15, 0.18);
        h.disc(light(h.look, paint, 0.7), -0.05, -0.62, 0.03, 0.05, 0.4);
      }],
    }));
  },
  (w) => { // A tuba, one of the band
    const { pen, wear, tint } = w;
    const brass = tint(45, 0.72);
    drawPerson(pen, { ...wear, cut: 'trousers', cloth: 3 }, waits(w, { back: false, face: 0, hands: [[-0.1, -0.6], [0.12, -0.56]], arms: [1, -1] }), { mood: 'closed' });
    for (const [tone, more] of [[deep(pen.look, brass, 0.72), 0.022], [brass, 0]] as const) {
      pen.stroke(tone, 0.075 + more, (c) => c.ellipse(0.02, -0.5, 0.14, 0.17, 0, 0, TAU));
      pen.curve(tone, 0.06 + more, [[0.15, -0.5], [0.2, -0.76], [0.21, -0.94]]);
    }
    pen.ball(brass, 0.22, -1.08, 0.19, 0.13, 0.1);
    pen.disc(deep(pen.look, brass, 0.55), 0.22, -1.09, 0.14, 0.085, 0.1);
    for (const x of [-0.02, 0.03, 0.08]) pen.line(light(pen.look, brass, 0.6), 0.018, [x, -0.58], [x, -0.46]);
    for (const x of [-0.13, 0.15]) pen.ball(wear.skin, x, -0.54, 0.03);
  },
  (w) => { // The drum of the band
    const { pen, tint } = w;
    drawPerson(pen, { ...w.wear, cut: 'trousers', cloth: 3 }, waits(w, { back: false, face: 0, hands: [[-0.24, -0.66], [0.24, -0.6]], arms: [-1, 1] }), {
      mood: 'laugh',
      held: [(h) => { h.line(pen.look.ink, 0.024, [0, 0], [-0.09, -0.14]); h.ball(pen.look.pale, -0.1, -0.16, 0.04); }, (h) => { h.line(pen.look.ink, 0.024, [0, 0], [0.1, -0.12]); h.ball(pen.look.pale, 0.11, -0.14, 0.04); }],
    });
    pen.ball(tint(5, 0.5), 0, -0.45, 0.2, 0.2);
    pen.ball(pen.look.pale, 0, -0.45, 0.155, 0.155, 0, 0.012);
    pen.disc(tint(205, 0.5), 0, -0.45, 0.06);
  },
  (w) => { // A trombone
    const { pen, tint, face } = w;
    const s = face < 0 ? -1 : 1;
    const brass = tint(45, 0.72);
    drawPerson(pen, { ...w.wear, cut: 'trousers', cloth: 3 }, waits(w, { back: false, face: s * 0.8, hands: s > 0 ? [[0.12, -0.8], [0.3, -0.84]] : [[-0.3, -0.84], [-0.12, -0.8]], arms: s > 0 ? [-1, -1] : [1, 1], legs: s > 0 ? [-1, -1] : [1, 1] }), { mood: 'open' });
    for (const [tone, wd] of [[deep(pen.look, brass, 0.72), 0.034], [brass, 0.018]] as const) {
      pen.line(tone, wd, [s * 0.08, -0.88], [s * 0.6, -1.0], [s * 0.62, -0.93], [s * 0.06, -0.8]);
    }
    pen.poly(brass, [[s * 0.4, -1.0], [s * 0.6, -1.17], [s * 0.66, -0.97], [s * 0.42, -0.96]]);
  },
  (w) => { // Boxes up to the hat
    const { pen, tint, own } = w;
    drawPerson(pen, w.wear, waits(w, { back: false, face: 0, hands: [[-0.13, -0.42], [0.13, -0.42]], arms: [1, -1] }));
    for (const [i, [bw, h]] of ([[0.34, 0.2], [0.26, 0.16], [0.2, 0.14]] as const).entries()) {
      const y = [-0.4, -0.6, -0.76][i] + 0.02;
      const x = [0, 0.02, -0.02][i];
      pen.box(tint([32, 200, 340][i] + own[1] * 30, 0.62), x - bw / 2, y - h, bw, h, 0.012);
      pen.flat(pen.look.pale, x - 0.018, y - h, 0.036, h);
    }
  },
  (w) => { // A dog that has its own bone
    const { pen, tint, face } = w;
    drawPerson(pen, w.wear, waits(w));
    const s = face < 0 ? 1 : -1;
    const fur = tint(30, 0.62);
    pen.curve(tint(5, 0.5), 0.016, [[s * 0.13, -0.47], [s * 0.26, -0.3], [s * 0.34, -0.3]]);
    pen.at(s * 0.36, 0, 1, (p) => {
      p.limb(fur, [[0.14, -0.16], [0.2, -0.26], [0.19, -0.32]], [0.022, 0.018, 0.01]);
      for (const x of [-0.08, 0.1]) p.limb(fur, [[x, -0.12], [x, -0.02]], [0.028, 0.024]);
      p.blob(fur, [[-0.12, -0.21], [0.04, -0.21], [0.16, -0.18], [0.15, -0.08], [-0.1, -0.08]]);
      p.blob(fur, [[-0.18, -0.36], [-0.06, -0.36], [-0.04, -0.24], [-0.14, -0.19], [-0.25, -0.22], [-0.25, -0.27]]);
      p.blob(deep(p.look, fur, 0.5), [[-0.1, -0.37], [-0.03, -0.35], [-0.03, -0.22], [-0.09, -0.24]]);
      p.disc(p.look.ink, -0.16, -0.3, 0.013);
      p.disc(p.look.ink, -0.25, -0.265, 0.018);
    }, 0, s < 0);
  },
  (w) => { // Juggles
    const { pen, tint } = w;
    drawPerson(pen, { ...w.wear, cloth: 2 }, waits(w, { back: false, face: 0, hands: [[-0.22, -0.68], [0.22, -0.68]], arms: [1, -1] }), { mood: 'laugh' });
    for (const [x, y, hue] of [[-0.23, -0.78, 5], [-0.24, -1.04, 45], [0, -1.24, 205], [0.24, -1.04, 130], [0.23, -0.78, 340]] as const) pen.ball(tint(hue, 0.6), x, y, 0.05);
  },
  ({ pen, tint, face }) => { // A penguin; it is hot here
    const { look } = pen;
    const s = face < 0 ? -1 : 1;
    pen.at(0, 0, 0.78, (p) => {
      for (const x of [-0.09, 0.1]) p.ball(tint(35, 0.62), x + 0.02, -0.02, 0.085, 0.035);
      p.blob(look.ink, [[0, -0.86], [0.17, -0.76], [0.24, -0.36], [0.17, -0.04], [-0.17, -0.04], [-0.24, -0.36], [-0.17, -0.76]], 0.03);
      p.blob(look.pale, [[0.04, -0.56], [0.16, -0.4], [0.13, -0.09], [-0.07, -0.09], [-0.1, -0.4]], 0);
      for (const x of [-0.03, 0.11]) {
        p.disc(look.pale, x, -0.68, 0.045);
        p.disc(look.ink, x + 0.012, -0.68, 0.02);
      }
      p.poly(tint(35, 0.62), [[0.04, -0.63], [0.2, -0.59], [0.05, -0.55]]);
      p.limb(tint(5, 0.5), [[-0.15, -0.5], [0.05, -0.46], [0.17, -0.5]], [0.035, 0.04, 0.035]);
      p.limb(tint(5, 0.5), [[-0.09, -0.48], [-0.12, -0.28]], [0.035, 0.04]);
    }, 0, s < 0);
  },
  (w) => { // A king waits like everybody else
    const { pen, tint } = w;
    const cape = tint(285, 0.4);
    pen.blob(cape, [[-0.09, -0.77], [0.09, -0.77], [0.24, -0.02], [0, 0.01], [-0.24, -0.02]]);
    drawPerson(pen, { ...w.wear, beard: 2, style: 0, child: false }, waits(w, { back: false, hands: [[-0.13, -0.5], [0.17, -0.62]] }), {
      mood: 'calm',
      hat: () => undefined,
      held: [null, (h) => {
        h.line(tint(45, 0.72), 0.024, [0, 0.12], [0, -0.16]);
        h.ball(tint(5, 0.5), 0, -0.19, 0.04);
      }],
    });
    pen.at(w.face * 0.014, -0.905, 0.1, (h) => h.poly(tint(45, 0.74), [[-0.8, -0.5], [-0.96, -1.44], [-0.46, -1.04], [0, -1.64], [0.46, -1.04], [0.96, -1.44], [0.8, -0.5]], 0.14));
    for (let i = 0; i < 6; i++) pen.ball(pen.look.pale, -0.1 + i * 0.04, -0.755 + Math.abs(i - 2.5) * -0.008, 0.026);
  },
];

/** Those who have settled in */
const SETTLED: readonly ((w: Waiting) => void)[] = [
  (w) => { // A beard as long as the queue
    const { pen, wear, own, time } = w;
    const { look } = pen;
    const grey = distinct(wear.top, [lerpColor(look.pale, look.ink, 0.12), wear.hair], 60);
    drawPerson(pen, { ...wear, hair: grey, beard: 2, style: 6, child: false }, waits(w, { back: false, face: 0 }), { mood: 'closed' });
    const long = 0.35 + time * 0.4;
    pen.blob(grey, [[-0.095, -0.88], [0, -0.84], [0.095, -0.88], [0.13, -0.6], [0.1 + own[1] * 0.04, -0.84 + long * 0.9], [0.18, -0.86 + long * 1.12], [0, -0.83 + long * 1.08], [-0.07, -0.8 + long * 0.8], [-0.13, -0.6]]);
    for (const x of [-0.05, 0, 0.05]) pen.curve(deep(look, grey, 0.3), 0.01, [[x, -0.78], [x * 1.5, -0.6], [x + 0.03, -0.84 + long * 0.85]]);
    pen.arc(look.ink, 0.012, 0, -0.865, 0.03, 0.2 * Math.PI, 0.8 * Math.PI);
  },
  (w) => { // Lives in a tent now
    const { pen, tint, own, wear } = w;
    const { look } = pen;
    const cloth = tint(20 + own[1] * 120, 0.56);
    pen.poly(deep(look, cloth, 0.3), [[0.02, -0.6], [0.3, -0.5], [0.46, 0], [0.24, 0]]);
    pen.poly(cloth, [[0.02, -0.6], [0.3, 0], [-0.34, 0]]);
    pen.poly(deep(look, cloth, 0.75), [[0.02, -0.46], [0.13, 0], [-0.15, 0]], 0);
    pen.poly(light(look, cloth, 0.4), [[0.02, -0.46], [-0.15, 0], [-0.22, -0.02]]);
    for (const x of [-0.06, 0.04]) {
      pen.limb(wear.low, [[x, -0.06], [x, 0.03]], [0.04, 0.036]);
      pen.ball(wear.trim, x, 0.06, 0.042, 0.05);
    }
    pen.line(look.ink, 0.018, [0.02, -0.6], [0.02, -0.78]);
    pen.poly(tint(5, 0.5), [[0.03, -0.78], [0.18, -0.73], [0.03, -0.67]]);
  },
  (w) => { // Knits a scarf that will never end
    const { pen, tint, wear, own } = w;
    const wools = [tint(5, 0.55), pen.look.pale, tint(200, 0.5)];
    pen.box(tint(28, 0.4), -0.24, -0.34, 0.34, 0.06, 0.02);
    for (const x of [-0.2, 0.06]) pen.line(pen.look.ink, 0.03, [x, -0.28], [x, 0]);
    drawPerson(pen, { ...wear, style: 1 }, SIT, { mood: 'closed' });
    for (let i = 0; i < 11; i++) {
      const [x, y] = i < 5 ? [0.12, -0.36 + i * 0.07] : [0.12 + (i - 4) * 0.075, -0.045 + Math.sin(i * 1.4 + own[1]) * 0.02];
      pen.box(wools[Math.floor(i / 2) % 3], x - 0.055, y, 0.11, 0.08, 0.015, 0.012);
    }
    for (const s of [-1, 1]) pen.line(pen.look.ink, 0.02, [0.12 - s * 0.05, -0.33], [0.12 + s * 0.11, -0.45]);
  },
  (w) => { // Stands on the head
    const { pen, wear } = w;
    pen.box(w.tint(300, 0.6), -0.3, -0.03, 0.6, 0.05, 0.025);
    pen.at(0, -1.02, 1, (p) => drawPerson(p, { ...wear, cut: 'trousers', style: 5, child: false }, posed({ hands: [[-0.17, -0.98], [0.17, -0.98]], arms: [-1, 1], feet: [[-0.05, 0], [0.05, 0]] }), { mood: 'closed' }), Math.PI);
  },
  (w) => { // Paints the back of the neighbour
    const { pen, tint, face } = w;
    const s = face < 0 ? -1 : 1;
    drawPerson(pen, w.wear, waits(w, { back: false, face: s * 0.8, hip: [-s * 0.12, -0.46], neck: [-s * 0.12, -0.78], feet: [[-s * 0.2, 0], [-s * 0.04, 0]], hands: s > 0 ? [[-0.2, -0.52], [0.13, -0.64]] : [[-0.13, -0.64], [0.2, -0.52]], arms: s > 0 ? [1, -1] : [1, -1] }), { mood: 'calm' });
    for (const x of [0.14, 0.3, 0.42]) pen.line(tint(28, 0.44), 0.024, [s * 0.3, -0.72], [s * x, 0]);
    pen.box(pen.look.pale, s * 0.28 - 0.15, -0.84, 0.3, 0.36, 0.01);
    pen.poly(tint(200, 0.72), [[s * 0.28 - 0.12, -0.81], [s * 0.28 + 0.12, -0.81], [s * 0.28 + 0.12, -0.6], [s * 0.28 - 0.12, -0.6]], 0);
    pen.poly(tint(130, 0.44), [[s * 0.28 - 0.12, -0.61], [s * 0.28, -0.7], [s * 0.28 + 0.12, -0.6], [s * 0.28 + 0.12, -0.51], [s * 0.28 - 0.12, -0.51]], 0);
    pen.disc(tint(48, 0.84), s * 0.28 + 0.06, -0.75, 0.03);
  },
  (w) => { // Birthday number who knows
    const { pen, tint } = w;
    drawPerson(pen, w.wear, waits(w, { back: false, face: 0, hands: [[-0.12, -0.52], [0.12, -0.52]], arms: [1, -1] }), {
      mood: 'open',
      hat: (h) => {
        h.poly(tint(340, 0.6), [[-0.7, -0.7], [0, -2.2], [0.7, -0.7]], 0.12);
        h.ball(tint(48, 0.84), 0, -2.24, 0.24, 0.24, 0, 0.1);
      },
    });
    pen.box(pen.look.pale, -0.2, -0.52, 0.4, 0.03, 0.015);
    pen.box(tint(345, 0.72), -0.16, -0.66, 0.32, 0.14, 0.02);
    pen.blob(pen.look.pale, [[-0.17, -0.67], [0, -0.7], [0.17, -0.67], [0.15, -0.6], [0.08, -0.63], [0.02, -0.58], [-0.05, -0.63], [-0.12, -0.59]]);
    for (const x of [-0.1, -0.03, 0.04, 0.11]) {
      pen.line(tint(200, 0.5), 0.022, [x, -0.7], [x, -0.77]);
      pen.disc(tint(45, 0.82), x, -0.8, 0.018, 0.026);
    }
  },
  (w) => { // Looks out for the end from a ladder
    const { pen, tint, face } = w;
    const s = face < 0 ? -1 : 1;
    for (const x of [-0.12, 0.12]) pen.limb(tint(35, 0.56), [[x * 1.5, 0], [x, -0.44]], [0.022, 0.02]);
    for (const y of [-0.12, -0.27, -0.42]) pen.limb(tint(35, 0.56), [[-0.16, y], [0.16, y]], [0.018, 0.018]);
    pen.at(0, -0.42, 0.92, (p) => drawPerson(p, { ...w.wear, specs: false }, posed({ face: s * 0.8, hands: s > 0 ? [[0.1, -0.82], [0.24, -0.9]] : [[-0.24, -0.9], [-0.1, -0.82]], arms: s > 0 ? [-1, -1] : [1, 1], feet: [[-0.06, 0], [0.06, 0]], legs: [0, 0] }), { mood: 'open' }));
    pen.limb(tint(45, 0.7), [[s * 0.07, -1.24], [s * 0.42, -1.33]], [0.024, 0.044]);
    pen.disc(tint(200, 0.84), s * 0.45, -1.337, 0.014, 0.036, -s * 0.26);
  },
  (w) => { // Has been joined by a plant
    const { pen, tint, wear } = w;
    drawPerson(pen, wear, waits(w, { back: false, face: 0, hands: [[-0.15, -0.44], [0.15, -0.44]] }), { mood: 'closed' });
    const leaf = tint(135, 0.42);
    const vine: Dot[] = Array.from({ length: 15 }, (_, i) => [Math.cos(i * 0.95) * 0.12, -i * 0.062] as Dot);
    pen.curve(deep(pen.look, leaf, 0.3), 0.024, vine);
    for (const [i, [x, y]] of vine.entries()) pen.ball(i % 3 ? leaf : light(pen.look, leaf, 0.3), x * 1.35, y - 0.02, 0.055, 0.032, i * 1.3);
    for (const [x, y] of [[0.13, -0.3], [-0.14, -0.56], [0.1, -0.76]]) {
      for (let k = 0; k < 5; k++) pen.disc(tint(345, 0.64), ...polar(0.028, k * 1.257, x, y), 0.022);
      pen.disc(pen.look.pale, x, y, 0.015);
    }
  },
  ({ pen, tint, face }) => { // A snail who came at the same time
    const { look } = pen;
    const s = face < 0 ? -1 : 1;
    pen.at(0, 0, 0.9, (p) => {
      const skin = tint(40, 0.74);
      p.blob(skin, [[-0.36, 0], [-0.2, -0.1], [0.14, -0.1], [0.2, -0.34], [0.34, -0.36], [0.38, -0.2], [0.3, 0]]);
      p.ball(tint(8, 0.5), -0.06, -0.27, 0.22, 0.22);
      p.curve(look.pale, 0.032, Array.from({ length: 16 }, (_, i) => polar(0.175 - i * 0.0105, i * 0.7, -0.06, -0.27)));
      for (const x of [0.24, 0.33]) {
        p.line(look.ink, 0.022, [x, -0.34], [x + 0.03, -0.48]);
        p.disc(look.ink, x + 0.03, -0.49, 0.026);
      }
      p.box(tint(200, 0.5), -0.15, -0.6, 0.18, 0.13, 0.02);
      p.line(look.pale, 0.02, [-0.06, -0.6], [-0.06, -0.47]);
    }, 0, s < 0);
  },
];

/** Groups that need two places of a straight lane; they look to the right */
const WIDE_ONES: readonly ((w: Waiting) => void)[] = [
  ({ pen, tint }) => { // The camel
    const { look } = pen;
    const hide = tint(38, 0.66);
    const dark = deep(look, hide, 0.25);
    pen.at(0, 0, 1.22, (p) => {
      p.limb(hide, [[-0.36, -0.52], [-0.45, -0.42], [-0.44, -0.3]], [0.02, 0.018, 0.012]);
      for (const x of [-0.24, 0.12]) p.limb(dark, [[x + 0.05, -0.42], [x + 0.07, -0.2], [x + 0.05, -0.03]], [0.05, 0.034, 0.028]);
      p.blob(hide, [[-0.38, -0.5], [-0.28, -0.6], [-0.2, -0.8], [-0.1, -0.62], [0.0, -0.62], [0.08, -0.8], [0.17, -0.6], [0.24, -0.5], [0.18, -0.34], [-0.3, -0.33]]);
      for (const x of [-0.29, 0.17]) {
        p.limb(hide, [[x, -0.44], [x - 0.012, -0.22], [x, -0.03]], [0.062, 0.036, 0.028]);
        p.ball(dark, x + 0.01, -0.018, 0.045, 0.022);
      }
      p.limb(hide, [[0.18, -0.48], [0.34, -0.48], [0.36, -0.72], [0.4, -0.84]], [0.08, 0.06, 0.045, 0.046]);
      p.blob(hide, [[0.34, -0.93], [0.44, -0.95], [0.58, -0.86], [0.57, -0.77], [0.44, -0.77], [0.35, -0.82]]);
      p.blob(dark, [[0.35, -0.92], [0.31, -1.0], [0.39, -0.95]]);
      p.arc(look.ink, 0.012, 0.445, -0.875, 0.024, 0.1 * Math.PI, 0.95 * Math.PI);
      p.curve(look.ink, 0.011, [[0.49, -0.8], [0.54, -0.805], [0.57, -0.83]]);
      const rug = (c: Ctx) => {
        c.moveTo(-0.13, -0.66);
        c.lineTo(0.03, -0.66);
        c.lineTo(0.06, -0.4);
        c.lineTo(-0.16, -0.4);
        c.closePath();
      };
      p.form(tint(5, 0.5), rug);
      p.clip(rug, () => {
        for (const y of [-0.6, -0.47]) p.flat(tint(48, 0.8), -0.2, y, 0.3, 0.026);
        for (let i = 0; i < 6; i++) p.facet(tint(205, 0.5), [-0.17 + i * 0.045, -0.5], [-0.125 + i * 0.045, -0.5], [-0.148 + i * 0.045, -0.555]);
      });
      for (let i = 0; i < 6; i++) p.line(tint(48, 0.8), 0.014, [-0.15 + i * 0.04, -0.395], [-0.15 + i * 0.04, -0.35]);
    });
  },
  (w) => { // A family has a picnic
    const { pen, tint, wear } = w;
    const { look } = pen;
    const cloth: Dot[] = [[-0.62, -0.13], [0.5, -0.13], [0.64, 0.1], [-0.5, 0.1]];
    pen.poly(tint(5, 0.55), cloth, 0.012);
    pen.clip((c) => { for (const p of cloth) c.lineTo(...p); c.closePath(); }, () => {
      for (let i = 0; i < 9; i++) pen.facet(withAlpha(look.pale, 0.7), [-0.66 + i * 0.16, -0.14], [-0.58 + i * 0.16, -0.14], [-0.44 + i * 0.16, 0.12], [-0.52 + i * 0.16, 0.12]);
      for (const y of [-0.09, 0.025]) pen.flat(withAlpha(look.pale, 0.55), -0.7, y, 1.5, 0.05);
    });
    const down = (x: number, who: Wear, mirror: boolean, size: number) => pen.at(x, 0.02, size, (p) => drawPerson(p, who, posed({ face: 0.7, hip: [0, -0.07], neck: [-0.03, -0.39], hands: [[0.08, -0.2], [0.18, -0.24]], feet: [[0.32, 0.02], [0.36, 0.04]], arms: [-1, -1], legs: [-1, -1] }), { mood: 'laugh' }), 0, mirror);
    down(-0.42, wear, false, 0.98);
    down(0.5, { ...wear, skin: wear.skin, top: wear.trim, trim: wear.top, style: 2, beard: 0, cut: 'trousers', low: wear.low }, true, 0.98);
    pen.box(tint(32, 0.56), -0.02, -0.18, 0.2, 0.14, 0.02);
    pen.arc(tint(32, 0.4), 0.02, 0.08, -0.17, 0.09, Math.PI, TAU);
    pen.form(tint(8, 0.55), (c) => {
      c.moveTo(-0.16, -0.06);
      c.arc(-0.09, -0.06, 0.09, Math.PI, TAU);
      c.closePath();
    });
    pen.flat(tint(130, 0.45), -0.18, -0.065, 0.18, 0.02);
  },
  (w) => { // Two play chess on a trunk
    const { pen, tint, wear } = w;
    const chair = tint(200, 0.42);
    const player = (x: number, who: Wear, mirror: boolean) => pen.at(x, 0, 1, (p) => {
      p.box(chair, -0.2, -0.27, 0.26, 0.05, 0.015);
      p.limb(chair, [[-0.2, -0.24], [-0.24, -0.56]], [0.022, 0.02]);
      for (const k of [-0.17, 0.03]) p.line(p.look.ink, 0.024, [k, -0.22], [k, 0]);
      drawPerson(p, who, { ...SIT, hands: [[0.06, -0.62], [0.2, -0.4]] }, { mood: mirror ? 'calm' : 'sour' });
    }, 0, mirror);
    player(-0.42, wear, false);
    player(0.46, { ...wear, top: wear.trim, trim: wear.top, style: (wear.style + 3) % 8 }, true);
    table(pen, tint(28, 0.44), 0.02, 0.32, 0.32);
    for (let i = 0; i < 6; i++) pen.flat(i % 2 ? pen.look.pale : pen.look.ink, -0.1 + i * 0.04, -0.365, 0.04, 0.018);
    for (const [i, x] of [-0.07, 0, 0.07, 0.11].entries()) {
      pen.poly(i % 2 ? pen.look.pale : pen.look.ink, [[x - 0.018, -0.365], [x + 0.018, -0.365], [x, -0.44]], 0.008);
      pen.ball(i % 2 ? pen.look.pale : pen.look.ink, x, -0.44, 0.014, 0.014, 0, 0.008);
    }
  },
  (w) => { // Someone brought the bath
    const { pen, tint, wear } = w;
    const { look } = pen;
    pen.at(-0.24, -0.02, 1, (p) => drawPerson(p, { ...wear, cut: 'trousers', cloth: 1, style: 1 }, posed({ face: 0.6, hip: [0.02, -0.16], neck: [0, -0.48], hands: [[0.2, -0.58], [0.26, -0.4]], feet: [[0.36, -0.1], [0.4, -0.1]], arms: [-1, -1] }), { mood: 'closed' }));
    for (const x of [-0.34, 0.34]) pen.limb(tint(45, 0.7), [[x, -0.06], [x * 1.12, 0]], [0.036, 0.03]);
    pen.form(look.pale, (c) => {
      c.moveTo(-0.56, -0.34);
      c.lineTo(0.56, -0.34);
      c.quadraticCurveTo(0.54, -0.04, 0.3, -0.04);
      c.lineTo(-0.3, -0.04);
      c.quadraticCurveTo(-0.54, -0.04, -0.56, -0.34);
    });
    pen.box(look.pale, -0.6, -0.375, 1.2, 0.05, 0.025);
    for (const [x, y, r] of [[-0.06, -0.4, 0.06], [0.04, -0.43, 0.075], [0.15, -0.4, 0.06], [0.26, -0.41, 0.07], [0.36, -0.39, 0.05]]) pen.ball(light(look, tint(200, 0.82), 0.5), x, y, r, r, 0, 0.01);
    pen.ball(tint(48, 0.8), 0.44, -0.42, 0.06, 0.045);
    pen.ball(tint(48, 0.8), 0.49, -0.48, 0.035);
    pen.poly(tint(18, 0.56), [[0.52, -0.49], [0.57, -0.475], [0.52, -0.46]], 0.008);
  },
];

/** The very small goal */
function iceCreamStand(pen: Pen, wear: Wear, tint: Waiting['tint']) {
  const { look } = pen;
  const pink = tint(345, 0.62);
  pen.at(0.02, -0.08, 0.66, (p) => drawPerson(p, { ...wear, top: look.pale, trim: pink, cloth: 1, beard: 0, cut: 'trousers' }, posed({ hands: [[-0.2, -0.6], [0.24, -0.88]], arms: [1, 1] }), {
    mood: 'laugh',
    hat: (h) => {
      h.box(look.pale, -0.7, -1.4, 1.4, 0.8, 0.3, 0.12);
      h.flat(pink, -0.7, -0.86, 1.4, 0.24);
    },
    held: [null, (h) => {
      h.poly(tint(35, 0.64), [[-0.05, -0.03], [0.05, -0.03], [0, 0.1]]);
      h.ball(tint(48, 0.86), 0, -0.07, 0.065);
    }],
  }));
  for (const x of [-0.2, 0.2]) pen.line(look.ink, 0.022, [x, -0.28], [x, -0.78]);
  pen.box(look.pale, -0.24, -0.32, 0.48, 0.26, 0.02);
  for (let i = 0; i < 4; i++) pen.flat(pink, -0.24 + i * 0.13, -0.3, 0.06, 0.24);
  for (const x of [-0.14, 0.14]) {
    pen.ball(look.ink, x, -0.03, 0.055, 0.055, 0, 0);
    pen.disc(tint(48, 0.84), x, -0.03, 0.026);
  }
  for (let i = 0; i < 6; i++) pen.form(i % 2 ? look.pale : pink, (c) => {
    const x = -0.3 + i * 0.1;
    c.moveTo(x * 0.72, -0.96);
    c.lineTo((x + 0.1) * 0.72, -0.96);
    c.lineTo(x + 0.1, -0.78);
    c.arc(x + 0.05, -0.78, 0.05, 0, Math.PI);
    c.closePath();
  }, 0.014);
  // A cone on the roof
  pen.poly(tint(35, 0.64), [[-0.07, -1.1], [0.07, -1.1], [0, -0.94]]);
  pen.ball(pink, 0, -1.14, 0.09);
  pen.ball(tint(48, 0.86), -0.02, -1.25, 0.07);
  pen.disc(tint(5, 0.5), 0, -1.33, 0.028);
}

// ── The maze: a random tree on large cells; the lane runs once around the tree ─────────

interface Lane {
  /** The next place of the queue */
  next: number;
  before: number;
  /** Steps from the ice cream */
  index: number;
}

/** Joins places with a tree of the cheapest edges, then walks around it. Fine places are two by two in a large cell. */
function buildMaze(cols: number, rows: number, costAt: (col: number, row: number, down: number) => number) {
  const parent = Array.from({ length: cols * rows }, (_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const edges: { a: number; b: number; cost: number; down: boolean }[] = [];
  for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) {
    const a = row * cols + col;
    if (col + 1 < cols) edges.push({ a, b: a + 1, cost: costAt(col, row, 0), down: false });
    if (row + 1 < rows) edges.push({ a, b: a + cols, cost: costAt(col, row, 1), down: true });
  }
  edges.sort((p, q) => p.cost - q.cost);
  const [right, below] = [new Uint8Array(cols * rows), new Uint8Array(cols * rows)];
  for (const { a, b, down } of edges) if (root(a) !== root(b)) {
    parent[root(a)] = root(b);
    (down ? below : right)[a] = 1;
  }
  const wide = cols * 2;
  /** Whether a fine place is open towards the place on its right, or below it */
  const openRight = (i: number, j: number) => {
    const cell = (j >> 1) * cols + (i >> 1);
    if (i >= wide - 1) return false;
    if (i % 2) return right[cell] === 1;
    return j % 2 ? below[cell] === 0 : j < 2 || below[cell - cols] === 0;
  };
  const openBelow = (i: number, j: number) => {
    const cell = (j >> 1) * cols + (i >> 1);
    if (j >= rows * 2 - 1) return false;
    if (j % 2) return below[cell] === 1;
    return i % 2 ? right[cell] === 0 : i < 2 || right[cell - 1] === 0;
  };
  return { wide, tall: rows * 2, openRight, openBelow };
}

// scheme-mode: semantic — bg for the floor, foregrounds for carpet, ropes and people
export const queueRopeMazes: PatternGenerator = {
  name: 'queue-rope-mazes',
  displayName: 'Queue Rope Mazes',
  description:
    'One endless queue winds between brass posts and velvet ropes: people with suitcases, a band, a camel, a picnic, a bath, a tent and a man with a very long beard. At the end of the maze stands a very small ice cream stand.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const laneWidth = getParam(options, paramDefs, 'laneWidth');
    const patience = getParam(options, paramDefs, 'patience');
    const crowd = getParam(options, paramDefs, 'crowd');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.205, 66);
    const [slideX, slideY, hueRoll, ropeRoll, endX, endY, first] = rolls(forkRand(rand), 7);
    const costOf = forkPlaces(rand);
    const placeAt = forkPlaces(rand);
    const tint = (hue: number, level: number) => near(look, hue, level);

    const frame = enterVisibleFrame(ctx, options);
    ctx.translate(frame.width / 2, frame.height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [frame.width / 2 / unit, frame.height / 2 / unit];

    // The floor is seen from a slant: depth leans to the right and is shortened.
    const [wideStep, deepStep, shear] = [laneWidth, 0.86 * laneWidth, 0.26 * laneWidth];
    const [ox, oy] = [(slideX - 0.5) * wideStep, (slideY - 0.5) * deepStep];
    const rowsUp = Math.ceil((halfY + 0.6) / deepStep / 2) + 1;
    const colsOut = Math.ceil((halfX + shear * rowsUp * 2 + 0.5) / wideStep / 2) + 1;
    /** Fine places count from the middle, so that a larger floor shows the same maze */
    const at = (i: number, j: number): Dot => [ox + (i - colsOut * 2) * wideStep - (j - rowsUp * 2) * shear, oy + (j - rowsUp * 2) * deepStep];
    const maze = buildMaze(colsOut * 2, rowsUp * 2, (col, row, down) => costOf(col - colsOut, row - rowsUp, down)() + down * 0.34);
    const { wide, tall, openRight, openBelow } = maze;

    // The end of the queue lies well inside the picture
    const goalRow = Math.max(0, Math.min(tall - 1, Math.round(rowsUp * 2 + ((endY - 0.5) * halfY * 0.8 - oy) / deepStep)));
    const goalCol = Math.max(0, Math.min(wide - 1, Math.round(colsOut * 2 + ((endX - 0.5) * halfX * 1.1 - ox + (goalRow - rowsUp * 2) * shear) / wideStep)));
    const goal = goalRow * wide + goalCol;
    const neighbours = (place: number): number[] => {
      const [i, j] = [place % wide, Math.floor(place / wide)];
      const list: number[] = [];
      if (openRight(i, j)) list.push(place + 1);
      if (i > 0 && openRight(i - 1, j)) list.push(place - 1);
      if (openBelow(i, j)) list.push(place + wide);
      if (j > 0 && openBelow(i, j - 1)) list.push(place - wide);
      return list;
    };
    const lanes: (Lane | undefined)[] = new Array(wide * tall);
    let [from, here] = [goal, neighbours(goal)[0]];
    const last = neighbours(goal)[1];
    lanes[goal] = { next: goal, before: here, index: 0 };
    for (let index = 1; here !== goal && index <= wide * tall; index++) {
      const [a, b] = neighbours(here);
      const on = a === from ? b : a;
      lanes[here] = { next: from, before: on, index };
      [from, here] = [here, on];
    }
    /** A rope also closes the lane between the ice cream and the last in the queue. */
    const cut = (a: number, b: number) => (a === goal && b === last) || (a === last && b === goal);

    // Yellow turns to mud when it gets dark, so the carpet takes another hue
    const dye = look.single ? ink : nearestHue(look.brights, pick([4, 212, 290, 155, 345], hueRoll));
    const carpet = toned(look, dye, night ? 0.36 : look.single ? 0.2 : 0.4);
    const border = distinct(carpet, [near(look, 45, 0.78), pale], 90);
    const rope = distinct(carpet, [toned(look, pick(look.brights, ropeRoll), 0.56), near(look, 5, 0.5), near(look, 280, 0.56), pale], 110);
    const brass = near(look, 45, 0.74);
    const floor = night ? toned(look, lerpColor(bg, carpet, 0.4), 0.13) : lerpColor(bg, look.single ? ink : pick(look.brights, ropeRoll), look.single ? 0.14 : 0.16);
    const shade = withAlpha(ink, night ? 0.5 : 0.3);

    const visible = (i: number, j: number) => {
      const [x, y] = at(i, j);
      return x > -halfX - wideStep * 1.6 && x < halfX + wideStep * 1.6 && y > -halfY - deepStep * 1.4 && y < halfY + 1.6;
    };

    // ── Floor and carpet, drawn flat on the slanted plane
    pen.flat(floor, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    ctx.save();
    ctx.transform(wideStep, 0, -shear, deepStep, ...at(0, 0));
    ctx.fillStyle = night ? lerpColor(floor, pale, 0.07) : lerpColor(floor, pale, 0.5);
    ctx.beginPath();
    for (let j = 0; j < tall * 2; j++) for (let i = j % 2; i < wide * 2; i += 2) if (visible(i / 2, j / 2)) ctx.rect(i / 2 - 0.5, j / 2 - 0.5, 0.5, 0.5);
    ctx.fill();
    const track = () => {
      ctx.beginPath();
      for (let j = 0; j < tall; j++) for (let i = 0; i < wide; i++) {
        if (!visible(i, j)) continue;
        const place = j * wide + i;
        // Round bends: from the middle of one side to the middle of another
        const sides = neighbours(place).filter((other) => !cut(place, other)).map((other): Dot => [other === place + 1 ? 0.5 : other === place - 1 ? -0.5 : 0, other === place + wide ? 0.5 : other === place - wide ? -0.5 : 0]);
        if (sides.length === 0) continue;
        ctx.moveTo(i + sides[0][0], j + sides[0][1]);
        if (sides.length === 1) ctx.lineTo(i, j);
        else ctx.quadraticCurveTo(i, j, i + sides[1][0], j + sides[1][1]);
      }
    };
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const [tone, width] of [[deep(look, carpet, 0.6), 0.74], [carpet, 0.7], [border, 0.6], [carpet, 0.55]] as const) {
      ctx.strokeStyle = tone;
      ctx.lineWidth = width;
      track();
      ctx.stroke();
    }
    // Small arrows woven into the carpet show the way
    ctx.strokeStyle = lerpColor(carpet, border, 0.34);
    ctx.lineWidth = 0.045;
    ctx.beginPath();
    for (let j = 0; j < tall; j++) for (let i = 0; i < wide; i++) {
      const lane = lanes[j * wide + i];
      if (!lane || !lane.index || !visible(i, j)) continue;
      const [dx, dy] = [(lane.next % wide) - i, Math.floor(lane.next / wide) - j];
      const [cx, cy] = [i + dx * 0.5, j + dy * 0.5];
      ctx.moveTo(cx - dx * 0.09 - dy * 0.12, cy - dy * 0.09 - dx * 0.12);
      ctx.lineTo(cx + dx * 0.05, cy + dy * 0.05);
      ctx.lineTo(cx - dx * 0.09 + dy * 0.12, cy - dy * 0.09 + dx * 0.12);
    }
    ctx.stroke();
    ctx.restore();
    // A round rug and light for the ice cream
    {
      const [x, y] = at(goalCol, goalRow);
      const glow = near(look, 48, 0.88);
      for (const [r, a] of [[0.62, 0.35], [0.48, 0.5]] as const) pen.disc(withAlpha(glow, a), x, y, r * laneWidth, r * 0.8 * laneWidth);
    }

    const height = 0.4;
    /** Post `i, j` stands on the upper left corner of the place `i, j`. */
    const post = (i: number, j: number) => at(i - 0.5, j - 0.5);
    /** Whether a rope hangs from post to post: to the right, or towards us */
    const ropeRight = (i: number, j: number) => {
      if (j <= 0 || j >= tall || i < 0 || i >= wide) return j === 0 || j === tall;
      const [a, b] = [(j - 1) * wide + i, j * wide + i];
      return !openBelow(i, j - 1) || cut(a, b);
    };
    const ropeDown = (i: number, j: number) => {
      if (i <= 0 || i >= wide || j < 0 || j >= tall) return i === 0 || i === wide;
      const [a, b] = [j * wide + i - 1, j * wide + i];
      return !openRight(i - 1, j) || cut(a, b);
    };
    const hang = (a: Dot, b: Dot): Dot[] => [0, 0.17, 0.34, 0.5, 0.66, 0.83, 1].map((t): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t) - height + 0.16 * (1 - (2 * t - 1) ** 2)]);
    const [ropeWide, postWide] = [Math.max(0.05, 2.4 / unit), Math.max(0.045, 2 / unit)];

    // Shadows of ropes and posts lie on the floor
    pen.stroke(shade, ropeWide * 0.8, (c) => {
      for (let j = 0; j <= tall; j++) for (let i = 0; i <= wide; i++) {
        if (!visible(i, j)) continue;
        const [x, y] = post(i, j);
        const ropes: [number, number][] = [];
        if (i < wide && ropeRight(i, j)) ropes.push([i + 1, j]);
        if (j < tall && ropeDown(i, j)) ropes.push([i, j + 1]);
        for (const other of ropes) {
          const [x2, y2] = post(...other);
          c.moveTo(x + 0.2, y + 0.1);
          c.quadraticCurveTo((x + x2) / 2 + 0.12, (y + y2) / 2 + 0.06, x2 + 0.2, y2 + 0.1);
        }
        c.moveTo(x, y);
        c.lineTo(x + 0.2, y + 0.1);
      }
    });

    const taken = new Set<number>();
    for (let j = 0; j <= tall; j++) {
      // ── Ropes that run across, and ropes that come towards us
      const hangRope = (a: Dot, b: Dot) => {
        const path = hang(a, b);
        pen.curve(deep(look, rope, 0.75), ropeWide + Math.max(0.026, 1.6 / unit), path);
        pen.curve(rope, ropeWide, path);
        if (unit > 70) pen.curve(light(look, rope, 0.5), ropeWide * 0.24, path.map(([x, y]): Dot => [x, y - ropeWide * 0.2]));
      };
      for (let i = 0; i <= wide; i++) {
        if (!visible(i, j)) continue;
        if (i < wide && ropeRight(i, j)) hangRope(post(i, j), post(i + 1, j));
      }
      for (let i = 0; i <= wide; i++) {
        if (!visible(i, j)) continue;
        if (![ropeRight(i, j), ropeRight(i - 1, j), ropeDown(i, j), ropeDown(i, j - 1)].some(Boolean)) continue;
        const [x, y] = post(i, j);
        pen.ball(brass, x, y, 0.1, 0.05);
        pen.box(brass, x - postWide / 2, y - height - 0.02, postWide, height + 0.03, postWide / 2);
        pen.line(light(look, brass, 0.7), postWide * 0.26, [x - postWide * 0.16, y - height + 0.04], [x - postWide * 0.16, y - 0.05]);
        pen.ball(brass, x, y - height - 0.05, 0.058);
        pen.disc(light(look, brass, 0.75), x - 0.018, y - height - 0.07, 0.016);
      }
      if (j === tall) break;
      for (let i = 0; i <= wide; i++) if (visible(i, j) && ropeDown(i, j)) hangRope(post(i, j), post(i, j + 1));

      // ── Everybody in this row, from left to right
      for (let i = 0; i < wide; i++) {
        const place = j * wide + i;
        const lane = lanes[place];
        if (!lane || !visible(i, j) || taken.has(place)) continue;
        const [x, y] = at(i, j);
        // A place belongs to the middle of the picture, so its people stay when the floor grows
        const roll = placeAt(i - colsOut * 2, j - rowsUp * 2);
        const own = rolls(roll, 8);
        const wear = wearOf(look, roll, carpet);
        if (place === goal) {
          pen.disc(shade, x + 0.12, y + 0.05, 0.34, 0.1);
          pen.at(x, y + 0.12, 0.92, (p) => iceCreamStand(p, wear, tint), 0, false, 0.016);
          continue;
        }
        if (own[0] > crowd) continue;
        const dx = (lane.next % wide) - i;
        const dy = Math.floor(lane.next / wide) - j;
        const time = 1 - lane.index / (wide * tall);
        const straight = lane.next === place + 1 && lanes[place + 1]?.next === place + 2 ? 1 : lane.before === place + 1 && lanes[place + 1]?.before === place + 2 ? -1 : 0;
        const waiting: Waiting = { pen, wear, face: dx * 0.7, back: dy < 0, own, time, tint };
        const size = 0.86 * (wear.child ? 0.86 : 1);
        if (straight && place + 1 !== goal && own[3] < 0.2) {
          taken.add(place + 1);
          const [x2, y2] = at(i + 1, j);
          pen.disc(shade, (x + x2) / 2 + 0.14, y + 0.08, 0.62, 0.11);
          pen.at((x + x2) / 2, (y + y2) / 2 + 0.07, 0.86, (p) => WIDE_ONES[(lane.index + Math.floor(first * 4)) % WIDE_ONES.length]({ ...waiting, pen: p }), 0, straight < 0, 0.016);
          continue;
        }
        const settled = own[2] < patience * (0.35 + 0.5 * time);
        pen.disc(shade, x + 0.1, y + 0.08, 0.24, 0.075);
        const list = settled ? SETTLED : FRESH;
        pen.at(x + (own[5] - 0.5) * 0.08, y + 0.06, size, (p) => list[(lane.index + Math.floor(lane.index / list.length) * 5 + Math.floor(first * 60)) % list.length]({ ...waiting, pen: p }), 0, false, 0.016);
      }
    }
    ctx.restore();
  },
};
