import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'towerSize', label: 'Tower Size', min: 0.85, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'signals', label: 'Signals', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'listeners', label: 'Listeners', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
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
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim, inside?: () => void) {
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
    if (inside && !flatColor) {
      ctx.save();
      ctx.clip();
      inside();
      ctx.restore();
    }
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
  cut: 'trousers' | 'skirt' | 'dress' | 'coat' | 'jacket';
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
  /** Another head than a human one, radius one */
  skull?: (pen: Pen) => void;
  /** Behind everything, standing at the hip */
  tail?: (pen: Pen) => void;
  /** Cloth on the body and the skirt */
  print?: (pen: Pen) => void;
  /** Cloth on the arms and on the legs */
  sleeves?: (pen: Pen) => void;
  trousers?: (pen: Pen) => void;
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
  const rims = distinct(skin, [near(look, 44, 0.66), near(look, 5, 0.4), look.ink, look.pale], 70);
  const blush = lerpColor(skin, look.single ? look.ink : near(look, 6, 0.5), 0.24);
  const [a, b] = [s - 0.35 * (1 + (face > 0 ? 0 : -Math.abs(face) * 0.3)), s + 0.35 * (1 + (face < 0 ? 0 : -Math.abs(face) * 0.3))];
  const eyeY = 0.02;
  for (const x of [a, b]) {
    pen.disc(blush, x + (x < s ? -0.2 : 0.2) * (1 - Math.abs(face) * 0.5), 0.36, 0.17, 0.12);
    if (mood === 'closed' || mood === 'laugh') pen.arc(line, 0.09, x, eyeY + (mood === 'laugh' ? 0.08 : -0.06), 0.14, (mood === 'laugh' ? 1.1 : 0.1) * Math.PI, (mood === 'laugh' ? 1.9 : 0.9) * Math.PI);
    else pen.disc(line, x, eyeY, 0.1, 0.13);
    if (specs) {
      pen.form(withAlpha(near(look, 205, 0.4), 0.55), (c) => c.ellipse(x, eyeY + 0.02, 0.25, 0.25, 0, 0, TAU), 0.09, rims);
    }
  }
  if (specs) pen.line(rims, 0.08, [a + 0.24, eyeY], [b - 0.24, eyeY]);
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
    pen.limb(bare ? skin : low, [start, knee, foot], bare ? [0.036, 0.031, 0.024] : [0.054, 0.046, 0.036], pen.rim, extra.trousers && !bare ? () => extra.trousers?.(pen) : undefined);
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
    pen.limb(face && i === (face > 0 ? 0 : 1) ? deep(look, top, 0.16) : top, [start, joint, between(joint, hand, 0.74)], [0.042, 0.035, 0.031], pen.rim, extra.sleeves && (() => extra.sleeves?.(pen)));
    pen.ball(skin, hand[0], hand[1], 0.031);
    const held = extra.held?.[i];
    if (held) pen.at(hand[0], hand[1], 1, held);
  };
  if (extra.tail) pen.at(hip[0], hip[1], 1, extra.tail);
  const [rear, front] = (face < 0 ? [1, 0] : [0, 1]) as [0 | 1, 0 | 1];
  if (back) {
    arm(0);
    arm(1);
  } else if (face) arm(rear);
  leg(rear);
  leg(front);
  const [w0, w1] = [0.078 * slim, 0.072 * slim];
  const hem = cut === 'dress' ? 0.3 : cut === 'coat' ? 0.24 : cut === 'jacket' ? 0.075 : cut === 'skirt' ? 0.22 : 0;
  const flare = cut === 'coat' ? 0.105 : cut === 'jacket' ? 0.098 : 0.16;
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
  if (extra.print) pen.clip(trunk, () => extra.print?.(pen));
  else if (pen.pixel > 45) pen.clip(trunk, () => {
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
  const crown = (): void => pen.at(neck[0] + Math.sin(tilt) * size * 1.15 + face * 0.014, neck[1] + 0.012 - Math.cos(tilt) * size * 1.15, size, (head) => {
    if (extra.skull) {
      extra.skull(head);
      extra.hat?.(head);
    } else drawHead(head, child && wear.style === 6 ? { ...wear, style: 0 } : wear, face, back, extra.mood ?? 'smile', extra.hat);
  }, tilt, false, Math.max(0.1, pen.rim / size));
  crown();
  if (!back) {
    if (!face) arm(0);
    arm(face ? front : 1);
  }
}

// ── Cloth ─────────
type Area = readonly [number, number, number, number];

/** Fills an area with one of sixteen prints. Call it inside a clip. */
function fabric(pen: Pen, kind: number, [x0, y0, x1, y1]: Area, base: string, a: string, b: string, size: number) {
  const { ctx } = pen;
  pen.flat(base, x0, y0, x1 - x0, y1 - y0);
  const s = Math.max(size, 5 / pen.pixel);
  const [c0, c1, r0, r1] = [Math.floor(x0 / s), Math.ceil(x1 / s), Math.floor(y0 / s), Math.ceil(y1 / s)];
  const cells = (color: string, step: number, trace: (ctx: Ctx, x: number, y: number, c: number, r: number) => void) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let r = Math.floor(r0 / step) * step; r <= r1; r += step) for (let c = Math.floor(c0 / step) * step; c <= c1; c += step) trace(ctx, c * s, r * s, c, r);
    ctx.fill();
  };
  const across = (color: string, width: number, at: number, upright: boolean) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    if (upright) for (let c = c0 - 1; c <= c1; c++) ctx.rect((c + at) * s, y0, width * s, y1 - y0);
    else for (let r = r0 - 1; r <= r1; r++) ctx.rect(x0, (r + at) * s, x1 - x0, width * s);
    ctx.fill();
  };
  const dot = (color: string, radius: number, dx = 0.5, dy = 0.5) => cells(color, 1, (c, x, y, i, j) => {
    const cx = x + (dx + (wrap(j, 2) ? 0.5 : 0)) * s;
    c.moveTo(cx + radius * s, y + dy * s);
    c.arc(cx, y + dy * s, radius * s, 0, TAU);
    void i;
  });
  const path = (color: string, width: number, trace: (c: Ctx, r: number) => void) => pen.stroke(color, width * s, (c) => {
    for (let r = r0 - 1; r <= r1; r++) trace(c, r);
  });
  if (kind === 0) { // Window panes
    across(a, 0.16, 0.4, true);
    across(a, 0.16, 0.4, false);
  } else if (kind === 1) { // Broad stripes
    across(a, 0.46, 0, true);
    across(b, 0.12, 0.66, true);
  } else if (kind === 2) { // Slanted stripes
    const run = Math.ceil((y1 - y0) / s) + 1;
    ctx.fillStyle = a;
    ctx.beginPath();
    for (let c = c0 - run; c <= c1; c++) {
      ctx.moveTo(c * s, y1);
      ctx.lineTo((c + 0.5) * s, y1);
      ctx.lineTo((c + 0.5) * s + (y1 - y0), y0);
      ctx.lineTo(c * s + (y1 - y0), y0);
      ctx.closePath();
    }
    ctx.fill();
  } else if (kind === 3) dot(a, 0.27);
  else if (kind === 4) cells(a, 1, (c, x, y) => { // Dog's tooth
    c.rect(x, y, s * 0.5, s * 0.5);
    c.moveTo(x + s * 0.5, y);
    c.lineTo(x + s, y - s * 0.5);
    c.lineTo(x + s, y - s * 0.25);
    c.lineTo(x + s * 0.5, y + s * 0.25);
    c.closePath();
    c.moveTo(x, y + s * 0.5);
    c.lineTo(x - s * 0.5, y + s);
    c.lineTo(x - s * 0.25, y + s);
    c.lineTo(x + s * 0.25, y + s * 0.5);
    c.closePath();
  });
  else if (kind === 5) { // Diamonds with a thread
    cells(a, 1, (c, x, y, i, j) => {
      if (wrap(i + j, 2)) return;
      c.moveTo(x + s * 0.5, y - s * 0.5);
      c.lineTo(x + s, y + s * 0.5);
      c.lineTo(x + s * 0.5, y + s * 1.5);
      c.lineTo(x, y + s * 0.5);
      c.closePath();
    });
    dot(b, 0.1);
  } else if (kind === 6) path(a, 0.3, (c, r) => { // Waves
    c.moveTo((c0 - 1) * s, (r + 0.5) * s);
    for (let i = c0 - 1; i <= c1; i++) c.quadraticCurveTo((i + 0.5) * s, (r + (wrap(i, 2) ? 0 : 1)) * s, (i + 1) * s, (r + 0.5) * s);
  });
  else if (kind === 7) { // Rings
    dot(a, 0.44);
    dot(base, 0.3);
    dot(b, 0.17);
  } else if (kind === 8) cells(a, 1, (c, x, y, i, j) => {
    if (wrap(i + j, 2)) c.rect(x, y, s, s);
  });
  else if (kind === 9) path(a, 0.28, (c, r) => { // Zigzag
    c.moveTo((c0 - 1) * s, (r + (wrap(c0 - 1, 2) ? 0.8 : 0.2)) * s);
    for (let i = c0; i <= c1 + 1; i++) c.lineTo(i * s, (r + (wrap(i, 2) ? 0.8 : 0.2)) * s);
  });
  else if (kind === 10) { // Flowers
    for (let k = 0; k < 5; k++) dot(a, 0.17, 0.5 + Math.cos(k * 1.257) * 0.23, 0.5 + Math.sin(k * 1.257) * 0.23);
    dot(b, 0.13);
  } else if (kind === 11) across(a, 0.12, 0.44, true);
  else if (kind === 12) { // Tartan
    across(withAlpha(a, 0.7), 0.42, 0, true);
    across(withAlpha(a, 0.7), 0.42, 0, false);
    across(b, 0.07, 0.68, true);
    across(b, 0.07, 0.68, false);
  } else if (kind === 13) cells(a, 1, (c, x, y, i, j) => { // Leaves
    const way = wrap(i + j, 2) ? 1 : -1;
    const [cx, cy] = [x + s * 0.5, y + s * 0.5];
    c.moveTo(cx - way * s * 0.36, cy + s * 0.36);
    c.quadraticCurveTo(cx - way * s * 0.36, cy - s * 0.3, cx + way * s * 0.36, cy - s * 0.36);
    c.quadraticCurveTo(cx + way * s * 0.36, cy + s * 0.3, cx - way * s * 0.36, cy + s * 0.36);
  });
  else if (kind === 14) { // Scales
    path(a, 0.16, (c, r) => {
      const off = wrap(r, 2) ? 0.5 : 0;
      for (let i = c0 - 1; i <= c1; i++) {
        c.moveTo((i + off) * s, r * s);
        c.arc((i + 0.5 + off) * s, r * s, s * 0.5, Math.PI, 0, true);
      }
    });
    dot(b, 0.12, 0.5, 0.16);
  } else { // Triangles
    cells(a, 1, (c, x, y, i, j) => {
      const way = wrap(j, 2) ? 0.5 : 0;
      c.moveTo(x + s * way, y + s * 0.92);
      c.lineTo(x + s * (way + 0.5), y + s * 0.08);
      c.lineTo(x + s * (way + 1), y + s * 0.92);
      c.closePath();
      void i;
    });
    dot(b, 0.1, 0.5, 0.68);
  }
}

// ── Animals ─────────
type Beast = 'mouse' | 'cat' | 'dog' | 'pig' | 'frog' | 'bear' | 'rabbit' | 'goat' | 'donkey' | 'sheep';

interface Coat {
  fur: string;
  /** Stripes, patches and the like */
  mark: string;
  /** Muzzle and belly */
  soft: string;
  /** Nose and inside of the ears */
  pink: string;
}

/** An animal's head of radius one. `face` turns it from -1 to 1. */
function drawBeast(pen: Pen, kind: Beast, { fur, mark, soft, pink }: Coat, face = 0, mood: Mood = 'smile') {
  const { look } = pen;
  const line = distinct(fur, [look.ink, look.pale], 90);
  const s = face * 0.28;
  const sides = [-1, 1] as const;
  let [eyeY, gap, noseY] = [-0.06, 0.4, 0.28];
  if (kind === 'mouse') {
    for (const k of sides) {
      pen.ball(fur, k * 0.86 - s * 0.4, -0.78, 0.6, 0.62);
      pen.disc(pink, k * 0.86 - s * 0.4, -0.74, 0.38, 0.4);
    }
    pen.blob(fur, [[0, -0.92], [0.8, -0.5], [0.86, 0.16], [0.4 + s, 0.78], [s * 1.4, 0.98], [-0.4 + s, 0.78], [-0.86, 0.16], [-0.8, -0.5]]);
    pen.disc(soft, s * 1.3, 0.56, 0.42, 0.34);
    noseY = 0.42;
  } else if (kind === 'cat') {
    for (const k of sides) {
      pen.poly(fur, [[k * 0.98, 0], [k * 0.98, -1.34], [k * 0.2, -0.8]]);
      pen.facet(pink, [k * 0.84, -0.5], [k * 0.86, -1.06], [k * 0.5, -0.8]);
    }
    pen.ball(fur, 0, 0.02, 1.06, 0.9);
    for (const x of [-0.24, 0, 0.24]) pen.line(mark, 0.12, [x + s, -0.8], [x * 0.8 + s, -0.48]);
    for (const k of sides) pen.disc(soft, s * 1.2 + k * 0.2, 0.42, 0.26, 0.22);
  } else if (kind === 'dog') {
    pen.ball(fur, 0, 0, 0.92, 0.96);
    pen.disc(mark, 0.42 + s, -0.12, 0.38, 0.44);
    for (const k of sides) pen.blob(mark, [[k * 0.6, -0.86], [k * 1.12, -0.7], [k * 1.32, 0.1], [k * 1.06, 0.56], [k * 0.82, 0.1]]);
    pen.disc(soft, s * 1.3, 0.44, 0.52, 0.42);
    noseY = 0.24;
  } else if (kind === 'pig') {
    for (const k of sides) pen.blob(fur, [[k * 0.34, -0.8], [k * 0.7, -1.28], [k * 1.14, -1.02], [k * 0.94, -0.42]]);
    pen.ball(fur, 0, 0, 1.02, 0.94);
    pen.ball(mark, s * 1.5, 0.32, 0.44, 0.32);
    for (const k of sides) pen.disc(line, s * 1.5 + k * 0.16, 0.32, 0.07, 0.11);
    [eyeY, gap, noseY] = [-0.18, 0.46, 9];
  } else if (kind === 'frog') {
    for (const k of sides) pen.ball(fur, k * 0.56 + s * 0.6, -0.62, 0.42, 0.42);
    pen.ball(fur, 0, 0.06, 1.16, 0.8);
    pen.disc(soft, s * 0.6, 0.42, 0.84, 0.38);
    for (const k of sides) {
      const x = k * 0.56 + s * 0.6;
      if (mood === 'closed' || mood === 'laugh') pen.arc(line, 0.1, x, -0.62, 0.22, 0.1, Math.PI - 0.1);
      else {
        pen.disc(near(look, 52, 0.86), x, -0.64, 0.29, 0.29);
        pen.disc(look.ink, x + s * 0.4, -0.62, 0.17, 0.2);
        pen.disc(look.pale, x + s * 0.4 + 0.06, -0.7, 0.06, 0.06);
      }
      pen.disc(line, s * 1.4 + k * 0.12, -0.12, 0.05, 0.04);
    }
    const y = 0.16;
    if (mood === 'open') pen.ball(deep(look, pink, 0.4), s, y + 0.18, 0.4, 0.22, 0, 0.08);
    else if (mood === 'sour') pen.arc(line, 0.1, s, y + 0.72, 0.7, 1.28 * Math.PI, 1.72 * Math.PI);
    else pen.arc(line, 0.1, s, y - 0.62, 0.92, 0.2 * Math.PI, 0.8 * Math.PI);
    return;
  } else if (kind === 'bear') {
    for (const k of sides) {
      pen.ball(fur, k * 0.72, -0.76, 0.36, 0.36);
      pen.disc(pink, k * 0.72, -0.74, 0.19, 0.19);
    }
    pen.ball(fur, 0, 0, 1, 0.94);
    pen.disc(soft, s * 1.3, 0.4, 0.46, 0.38);
    noseY = 0.24;
  } else if (kind === 'rabbit') {
    for (const k of sides) {
      pen.blob(fur, [[k * 0.12, -0.7], [k * 0.2, -1.8], [k * 0.52, -2.1], [k * 0.72, -1.7], [k * 0.62, -0.6]]);
      pen.blob(pink, [[k * 0.28, -0.9], [k * 0.34, -1.6], [k * 0.5, -1.8], [k * 0.56, -1.5], [k * 0.48, -0.8]], 0);
    }
    pen.ball(fur, 0, 0, 0.94, 0.92);
    for (const k of sides) pen.disc(soft, s * 1.2 + k * 0.18, 0.44, 0.24, 0.2);
  } else {
    // Long faces
    const wool = kind === 'sheep';
    const up = kind === 'donkey';
    for (const k of sides) {
      if (kind === 'goat') pen.limb(mark, [[k * 0.26, -0.7], [k * 0.44, -1.5], [k * 0.86, -1.86]], [0.18, 0.14, 0.05]);
      if (up) {
        pen.blob(fur, [[k * 0.2, -0.7], [k * 0.3, -1.6], [k * 0.62, -2.06], [k * 0.86, -1.5], [k * 0.62, -0.5]]);
        pen.blob(pink, [[k * 0.38, -0.9], [k * 0.46, -1.5], [k * 0.61, -1.76], [k * 0.7, -1.4], [k * 0.54, -0.8]], 0);
      } else pen.blob(fur, [[k * 0.5, -0.5], [k * 1.2, -0.62], [k * 1.44, -0.26], [k * 0.66, -0.14]]);
    }
    pen.blob(fur, [[0, -0.9], [0.66, -0.64], [0.72, 0], [0.5 + s, 0.8], [s * 1.6, 1.12], [-0.5 + s, 0.8], [-0.72, 0], [-0.66, -0.64]]);
    pen.disc(soft, s * 1.5, 0.76, 0.46, 0.32);
    if (kind === 'goat') pen.blob(soft, [[s * 1.5 - 0.2, 1], [s * 1.5 + 0.2, 1], [s * 1.7, 1.62]]);
    if (wool) for (const [x, y, r] of [[-0.62, -0.62, 0.36], [0.62, -0.62, 0.36], [-0.3, -0.92, 0.4], [0.32, -0.92, 0.4], [0, -0.7, 0.4]]) pen.ball(mark, x, y, r, r, 0, pen.rim * 0.7);
    if (up) pen.blob(mark, [[-0.26, -0.7], [0, -1.24], [0.26, -0.7], [0.1 + s, -0.36]]);
    for (const k of sides) pen.disc(line, s * 1.5 + k * 0.16, 0.66, 0.055, 0.08);
    [eyeY, gap, noseY] = [-0.16, 0.42, 9];
  }
  for (const k of sides) {
    const x = s + k * gap;
    if (mood === 'closed' || mood === 'laugh') pen.arc(line, 0.1, x, eyeY + (mood === 'laugh' ? 0.08 : -0.06), 0.15, (mood === 'laugh' ? 1.1 : 0.1) * Math.PI, (mood === 'laugh' ? 1.9 : 0.9) * Math.PI);
    else {
      pen.disc(line, x, eyeY, 0.12, 0.155);
      pen.disc(distinct(line, [look.pale, look.ink], 90), x + 0.04, eyeY - 0.055, 0.04, 0.045);
    }
  }
  const m = s * 1.4;
  if (noseY < 5) {
    const dark = kind === 'dog' || kind === 'bear' ? look.ink : pink;
    pen.blob(dark, [[m - 0.15, noseY - 0.06], [m, noseY - 0.1], [m + 0.15, noseY - 0.06], [m, noseY + 0.1]], 0.05);
    const dim = distinct(soft, [look.ink, look.pale], 90);
    if (mood === 'open' || mood === 'laugh') pen.disc(dim, m, noseY + 0.3, 0.13, 0.15);
    else for (const k of sides) pen.arc(dim, 0.07, m + k * 0.13, noseY + 0.14, 0.13, mood === 'sour' ? 1.1 * Math.PI : 0.05, mood === 'sour' ? 1.9 * Math.PI : Math.PI - 0.05);
  } else {
    const y = kind === 'pig' ? 0.72 : 0.9;
    const dim = distinct(kind === 'pig' ? fur : soft, [look.ink, look.pale], 90);
    if (mood === 'open' || mood === 'laugh') pen.disc(dim, m, y, 0.15, 0.11);
    else pen.arc(dim, 0.08, m, y - 0.2, 0.24, 0.2 * Math.PI, 0.8 * Math.PI);
  }
  if (kind === 'cat' || kind === 'mouse') for (const k of sides) for (const y of [-0.06, 0.1]) pen.line(line, 0.035, [m + k * 0.42, noseY + 0.1 + y * 0.4], [m + k * 0.98, noseY + 0.06 + y * 1.6]);
}

/** Ways to lay a cat's coat on its body */
const coatOf = (look: Look, fur: string, mark?: string): Coat => ({
  fur,
  mark: mark ?? deep(look, fur, 0.34),
  soft: lerpColor(fur, look.pale, 0.62),
  pink: look.single ? lerpColor(fur, look.pale, 0.4) : near(look, 8, 0.62),
});

/** An animal on four legs, looking right, about one unit long, with its back at 0.6 */
function fourLegs(pen: Pen, kind: Beast, coat: Coat, own: { mood?: Mood; step?: number; load?: (pen: Pen) => void; hat?: (pen: Pen) => void; low?: boolean } = {}) {
  const { fur, mark, soft } = coat;
  const { mood = 'smile', step = 0.05, low = false } = own;
  const short = kind === 'pig' || kind === 'sheep' ? 0.1 : 0;
  const legs = kind === 'sheep' ? fur : fur;
  const top = -0.62 + short;
  for (const [x, k, far] of [[-0.24, 1, 1], [0.24, -1, 1], [-0.32, -1, 0], [0.3, 1, 0]] as const) {
    pen.limb(far ? deep(pen.look, legs, 0.2) : legs, [[x, top + 0.24], [x + k * step * 0.5 - 0.02, top / 2 + 0.06], [x + k * step, -0.04]], [0.07, 0.045, 0.036]);
    pen.box(deep(pen.look, mark, 0.3), x + k * step - 0.045, -0.05, 0.1, 0.05, [0.02, 0.03, 0, 0]);
  }
  if (kind === 'pig') pen.curve(fur, 0.035, [[-0.44, top + 0.12], [-0.54, top + 0.04], [-0.5, top - 0.04], [-0.46, top + 0.03], [-0.58, top + 0.02]]);
  else if (kind === 'donkey') pen.limb(mark, [[-0.42, top + 0.06], [-0.54, top + 0.2], [-0.54, top + 0.42]], [0.03, 0.022, 0.05]);
  else if (kind === 'dog') pen.limb(fur, [[-0.4, top + 0.08], [-0.54, top - 0.06], [-0.5, top - 0.22]], [0.045, 0.036, 0.02]);
  else pen.limb(kind === 'sheep' ? mark : fur, [[-0.42, top + 0.06], [-0.52, top + 0.1]], [0.05, 0.03]);
  const [hx, hy] = low ? [0.62, top + 0.2] : [0.58, top - 0.22];
  if (kind !== 'pig') pen.limb(kind === 'sheep' ? mark : fur, [[0.3, top + 0.14], [hx - 0.06, hy + 0.06]], [0.13, 0.09]);
  if (kind === 'sheep') {
    for (let i = 0; i < 10; i++) pen.ball(mark, Math.cos(i * 0.63) * 0.34, top + 0.15 + Math.sin(i * 0.63) * 0.15, 0.13, 0.12);
    pen.disc(mark, 0, top + 0.15, 0.38, 0.18);
  } else {
    const wide = kind === 'pig' ? 0.24 : 0.17;
    pen.blob(fur, [[-0.42, top + 0.06], [-0.1, top], [0.32, top - 0.02], [0.44, top + 0.16], [0.28, top + wide * 1.8], [-0.1, top + wide * 2], [-0.4, top + wide * 1.7], [-0.47, top + 0.2]]);
    pen.disc(soft, 0, top + wide * 1.7, 0.24, 0.05);
  }
  own.load?.(pen);
  pen.at(hx + (kind === 'pig' ? -0.12 : 0), hy + (kind === 'pig' ? 0.24 : 0), kind === 'pig' ? 0.2 : 0.17, (h) => {
    drawBeast(h, kind, coat, 0.8, mood);
    own.hat?.(h);
  }, 0.08, false, pen.rim / 0.17);
}

// ── Laying out ─────────

/** Where drawing happens: about the middle of the canvas, in units of the thing that matters */
function openScene(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number, rim: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit, unit };
}

/** The list in another order, the same for the same numbers */
function mixed<T>(list: readonly T[], rand: Rand): T[] {
  const result = [...list];
  const order = rolls(rand, list.length);
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(order[i] * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/** Counts through the repeats of a pattern that can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.floor((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.ceil((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

function sitCat(pen: Pen, coat: Coat, face = 0.3, mood: Mood = 'smile', hat?: (pen: Pen) => void) {
  const { fur, mark, soft } = coat;
  pen.limb(fur, [[0.2, -0.08], [0.46, -0.06], [0.56, -0.26], [0.46, -0.44]], [0.07, 0.065, 0.055, 0.04]);
  const body: Dot[] = [[0, -0.66], [0.16, -0.5], [0.3, -0.18], [0.26, -0.01], [0, 0], [-0.26, -0.01], [-0.3, -0.18], [-0.16, -0.5]];
  pen.blob(fur, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.disc(soft, 0, -0.36, 0.12, 0.2);
    for (const k of [-1, 1]) for (const y of [-0.2, -0.3, -0.4]) pen.line(mark, 0.03, [k * 0.34, y], [k * 0.18, y - 0.03]);
  });
  for (const k of [-1, 1]) pen.limb(fur, [[k * 0.08, -0.34], [k * 0.08, -0.03]], [0.055, 0.05]);
  for (const k of [-1, 1]) pen.ball(soft, k * 0.09, -0.02, 0.07, 0.04);
  pen.at(0, -0.76, 0.235, (h) => {
    drawBeast(h, 'cat', coat, face, mood);
    hat?.(h);
  }, 0, false, pen.rim / 0.235);
}

interface Print {
  /** Number of the fabric */
  kind: number;
  base: string;
  a: string;
  b: string;
  size: number;
}

/** A person's clothes with the print on them */
interface Outfit {
  wear: Wear;
  print: Print;
}

/** A print whose colours are easy to tell from each other */
function printOf({ pale, ink }: Look, colors: readonly string[], base: string, kind: number, roll: number, size = 0.07): Print {
  const from = Math.floor(roll * colors.length);
  const a = distinct(base, [pick([pale, colors[from]], (roll * 7) % 1), ...colors.slice(from), pale, ink], 95);
  return { kind, base, a, b: distinct(base, [...colors.filter((color) => color !== a), pale, ink], 70), size };
}

const PRINTS = [0, 1, 12, 5, 4, 7, 9, 2, 3, 6, 10, 15, 11, 14, 8, 13];

function outfitOf(look: Look, rand: Rand, behind: string, serial = 0, colors: readonly string[] = look.brights): Outfit {
  const wear = wearOf(look, rand, behind, colors);
  const own = rolls(rand, 3);
  return { wear, print: printOf(look, colors, wear.top, PRINTS[wrap(serial * 5 + Math.floor(own[0] * 3), PRINTS.length)], own[1], 0.062 + own[2] * 0.03) };
}

const fill = (pen: Pen, { kind, base, a, b, size }: Print, area: Area) => fabric(pen, kind, area, base, a, b, size);

/** The print on the body, for `drawPerson` */
const worn = (print: Print, sleeves = false): Pick<Extras, 'print' | 'sleeves'> => ({
  print: (pen) => fill(pen, print, [-0.45, -1.1, 0.45, 0]),
  sleeves: sleeves ? (pen) => fill(pen, print, [-0.45, -1.2, 0.45, 0]) : undefined,
});

type HatKind = 'bowler' | 'fedora' | 'top' | 'boater' | 'beret' | 'wrap' | 'scarf' | 'cap' | 'knit' | 'straw' | 'cook' | 'none';

/** Hats sit on a head of radius one */
function drawHat(pen: Pen, kind: HatKind, color: string, band: string, tilt = 0.12) {
  if (kind === 'none') return;
  if (kind === 'scarf') {
    for (const k of [-1, 1]) pen.blob(color, [[0, 1.02], [k * 0.5, 1.12], [k * 0.44, 1.52], [k * 0.12, 1.3]]);
    pen.form(color, (c) => {
      c.moveTo(-0.62, 0.98);
      c.bezierCurveTo(-1.5, 0.5, -1.4, -1.32, 0, -1.3);
      c.bezierCurveTo(1.4, -1.32, 1.5, 0.5, 0.62, 0.98);
      c.bezierCurveTo(1.12, 0.2, 0.9, -0.6, 0, -0.6);
      c.bezierCurveTo(-0.9, -0.6, -1.12, 0.2, -0.62, 0.98);
      c.closePath();
    });
    for (const [x, y] of [[-0.82, -0.62], [-0.3, -0.94], [0.3, -0.94], [0.82, -0.62], [1.1, 0], [-1.1, 0]]) pen.disc(band, x, y, 0.11);
    return;
  }
  pen.at(0, -0.5, 1, (p) => {
    if (kind === 'cap' || kind === 'knit' || kind === 'cook') {
      if (kind === 'cook') {
        for (const [x, y, r] of [[-0.6, -0.95, 0.52], [0.6, -0.95, 0.5], [0, -1.2, 0.6]]) p.ball(color, x, y, r);
        p.box(color, -0.82, -0.9, 1.64, 0.9, 0.12);
        p.flat(color, -0.7, -1.05, 1.4, 0.4);
        return;
      }
      p.form(color, (c) => {
        c.moveTo(-1.04, 0.1);
        c.bezierCurveTo(-1.1, -1.12, 1.1, -1.12, 1.04, 0.1);
        c.quadraticCurveTo(0, -0.16, -1.04, 0.1);
      });
      if (kind === 'knit') {
        p.limb(band, [[-1, 0], [0, -0.16], [1, 0]], [0.19, 0.19, 0.19]);
        p.ball(band, 0, -0.98, 0.3);
      } else p.limb(band, [[0.1, -0.06], [0.9, -0.06], [1.55, 0.12]], [0.1, 0.13, 0.05]);
      return;
    }
    if (kind === 'beret') {
      p.blob(color, [[-1.05, 0], [-1.3, -0.5], [-0.3, -0.95], [0.9, -0.75], [1.05, -0.1], [0, -0.2]]);
      p.line(deep(p.look, color, 0.5), 0.12, [-0.1, -0.88], [0, -1.08]);
      return;
    }
    if (kind === 'wrap') {
      p.blob(color, [[-1.1, 0.12], [-1.15, -0.6], [-0.5, -1.25], [0.5, -1.35], [1.2, -0.8], [1.08, 0.08], [0, -0.22]]);
      for (const k of [0, 1, 2]) p.curve(band, 0.1, [[-1 + k * 0.2, -0.05 - k * 0.36], [0, -0.45 - k * 0.32], [1 - k * 0.04, -0.1 - k * 0.42]]);
      p.blob(color, [[0.3, -1.1], [0.2, -1.8], [0.75, -1.9], [0.7, -1.4], [1.3, -1.6], [1.35, -1.1], [0.7, -0.9]]);
      return;
    }
    const high = kind === 'top' ? 1.5 : kind === 'boater' ? 0.62 : kind === 'straw' ? 0.8 : kind === 'bowler' ? 0.92 : 0.95;
    const brim = kind === 'bowler' ? 1.34 : kind === 'fedora' ? 1.62 : kind === 'straw' ? 1.95 : 1.5;
    p.form(color, (c) => {
      if (kind === 'top') {
        c.moveTo(-0.84, 0);
        c.lineTo(-0.94, -high);
        c.lineTo(0.94, -high);
        c.lineTo(0.84, 0);
      } else if (kind === 'boater') c.rect(-0.86, -high, 1.72, high);
      else if (kind === 'bowler') c.ellipse(0, 0, 0.94, high, 0, Math.PI, TAU);
      else {
        c.moveTo(-0.9, 0);
        c.bezierCurveTo(-0.9, -high * 1.1, -0.5, -high * 1.15, 0, -high * 0.8);
        c.bezierCurveTo(0.5, -high * 1.15, 0.9, -high * 1.1, 0.9, 0);
      }
      c.closePath();
    });
    p.flat(band, -0.87, -0.36, 1.74, 0.26);
    p.form(color, (c) => {
      const lift = kind === 'boater' || kind === 'top' ? 0 : 0.16;
      c.moveTo(-brim, -lift);
      c.quadraticCurveTo(0, 0.3, brim, -lift);
      c.quadraticCurveTo(brim * 0.7, 0.02 - lift, 0.8, -0.1);
      c.lineTo(-0.8, -0.1);
      c.quadraticCurveTo(-brim * 0.7, 0.02 - lift, -brim, -lift);
      c.closePath();
    });
  }, tilt);
}

/** A star with `points` rays */
const starDots = (points: number, r: number, inner = 0.45, x = 0, y = 0, turn = -Math.PI / 2): Dot[] => Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, turn + (i / points) * Math.PI, x, y));

/** A puffy cloud about two units wide, standing on y = 0 */
const cloudTrace = (c: Ctx) => {
  c.moveTo(-1, 0);
  c.arc(-0.72, -0.24, 0.28, Math.PI * 0.6, Math.PI * 1.6);
  c.arc(-0.2, -0.46, 0.4, Math.PI * 1.05, Math.PI * 1.85);
  c.arc(0.42, -0.34, 0.32, Math.PI * 1.3, Math.PI * 1.95);
  c.arc(0.8, -0.2, 0.2, Math.PI * 1.4, Math.PI * 0.5);
  c.closePath();
};

/** A note of music, about one unit high */
function note(pen: Pen, x: number, y: number, size: number, color: string, pair = false, turn = 0) {
  pen.at(x, y, size, (p) => {
    p.disc(color, 0, 0, 0.2, 0.15, -0.4);
    p.line(color, 0.09, [0.17, -0.04], [0.17, -0.85]);
    if (pair) {
      p.disc(color, 0.6, -0.08, 0.2, 0.15, -0.4);
      p.line(color, 0.09, [0.77, -0.12], [0.77, -0.93]);
      p.line(color, 0.17, [0.19, -0.82], [0.75, -0.9]);
    } else p.curve(color, 0.11, [[0.18, -0.82], [0.46, -0.6], [0.42, -0.34]]);
  }, turn);
}

const heartTrace = (x: number, y: number, r: number) => (c: Ctx) => {
  c.moveTo(x, y + r);
  c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.4, x, y - r * 0.4);
  c.bezierCurveTo(x + r * 0.9, y - r * 1.4, x + r * 1.9, y - r * 0.2, x, y + r);
};

const SIT = posed({ hip: [0, -0.24], neck: [0.01, -0.56], feet: [[0.22, 0], [0.27, 0]], legs: [-1, -1], face: 0.6, arms: [-1, -1], hands: [[0.18, -0.36], [0.22, -0.36]] });

interface Land {
  look: Look;
  colors: readonly string[];
  air: string;
  serial: number;
  someone: (k: number) => Outfit;
}

const toneOf = ({ look, colors, serial }: Land, ground: string, k: number, far = 75) => distinct(ground, [colors[wrap(serial + k, colors.length)], ...colors, look.ink, look.pale], far);

// ── Towers. They stand on zero; the signals leave from `head`. ─────────

interface Mast {
  draw: (pen: Pen, steel: string, land: Land) => void;
  head: Dot;
  /** Width of the face */
  face: number;
  /** Where a nest would fit */
  top: number;
}

/** Two legs that lean on each other, with crosses between them */
function lattice(pen: Pen, steel: string, widths: readonly Dot[], bays: number, bold = 0.034) {
  const at = (t: number): Dot => {
    const y = t * (widths.length - 1);
    const i = Math.min(widths.length - 2, Math.floor(y));
    return between(widths[i], widths[i + 1], y - i);
  };
  pen.stroke(steel, bold * 0.62, (c) => {
    for (let i = 0; i < bays; i++) {
      // Lower bays are higher ones
      const [[w0, y0], [w1, y1]] = [at(1 - (1 - i / bays) ** 1.35), at(1 - (1 - (i + 1) / bays) ** 1.35)];
      c.moveTo(-w0, y0);
      c.lineTo(w1, y1);
      c.moveTo(w0, y0);
      c.lineTo(-w1, y1);
      c.moveTo(-w1, y1);
      c.lineTo(w1, y1);
    }
  });
  for (const s of [-1, 1]) pen.line(steel, bold, ...widths.map(([w, y]): Dot => [s * w, y]));
}

const MASTS: readonly Mast[] = [
  { // The classic
    draw: (pen, steel) => {
      lattice(pen, steel, [[0.34, 0], [0.16, -0.75], [0.1, -1.2]], 6, 0.04);
      pen.line(steel, 0.034, [0, -1.5], [0, -1.8]);
    }, head: [0, -1.36], face: 0.2, top: -1.52,
  },
  { // A slim one that is held by ropes
    draw: (pen, steel, { look, air }) => {
      for (const s of [-1, 1]) for (const y of [-0.7, -1.2]) pen.line(distinct(air, [lerpColor(air, look.ink, 0.5), look.pale], 40), 0.012, [0, y], [s * (0.36 - y * 0.12), 0]);
      lattice(pen, steel, [[0.085, 0], [0.085, -1.36]], 11, 0.034);
      for (const s of [-1, 1]) pen.line(steel, 0.028, [s * 0.1, -1.64], [s * 0.22, -1.86]);
    }, head: [0, -1.5], face: 0.17, top: -1.66,
  },
  { // A mushroom
    draw: (pen, steel, land) => {
      lattice(pen, steel, [[0.2, 0], [0.09, -0.5], [0.11, -1.05]], 5, 0.04);
      const cap = toneOf(land, land.air, 3);
      pen.box(steel, -0.36, -1.12, 0.72, 0.08, 0.03);
      pen.form(cap, (c) => c.ellipse(0, -1.5, 0.4, 0.2, 0, Math.PI, TAU));
      pen.line(steel, 0.034, [0, -1.7], [0, -1.92]);
    }, head: [0, -1.31], face: 0.32, top: -1.7,
  },
  { // A basket weave with a waist
    draw: (pen, steel) => {
      pen.stroke(steel, 0.026, (c) => {
        for (let i = 0; i < 9; i++) {
          const a = (i / 9) * TAU;
          for (const twist of [1.5, -1.5]) {
            c.moveTo(Math.cos(a) * 0.32, Math.sin(a) * 0.045);
            c.lineTo(Math.cos(a + twist) * 0.19, -1.16 + Math.sin(a + twist) * 0.03);
          }
        }
      });
      for (const [y, w] of [[0, 0.32], [-0.4, 0.23], [-0.78, 0.17], [-1.16, 0.19]]) pen.line(steel, 0.036, [-w, y], [w, y]);
      pen.line(steel, 0.032, [-0.1, -1.46], [-0.1, -1.66]);
      pen.line(steel, 0.032, [0.1, -1.46], [0.1, -1.74]);
    }, head: [0, -1.32], face: 0.22, top: -1.48,
  },
  { // Two legs and a ring
    draw: (pen, steel) => {
      for (const s of [-1, 1]) pen.at(s * 0.23, 0, 1, (p) => lattice(p, steel, [[0.09, 0], [0.05, -1.02]], 7, 0.03), s * -0.1);
      pen.box(steel, -0.3, -0.62, 0.6, 0.06, 0.01);
      pen.box(steel, -0.28, -1.07, 0.56, 0.07, 0.02);
      pen.arc(steel, 0.045, 0, -1.36, 0.31, 0, TAU);
    }, head: [0, -1.36], face: 0.22, top: -1.68,
  },
  { // Full of dishes
    draw: (pen, steel, land) => {
      lattice(pen, steel, [[0.26, 0], [0.13, -1.16]], 6, 0.04);
      for (const [x, y, s, k] of [[-0.24, -0.64, 1, 1], [0.24, -0.86, -1, 2], [0.25, -0.44, -1, 4]] as const) pen.at(x, y, 0.16, (p) => {
        p.form(toneOf(land, land.air, k), (c) => {
          c.moveTo(-0.5, -0.95);
          c.quadraticCurveTo(1.1, -0.2, 0.1, 1);
          c.quadraticCurveTo(-0.62, 0.3, -0.5, -0.95);
        });
        p.line(steel, 0.12, [-0.2, 0.05], [-0.75, 0.28]);
        p.ball(land.look.pale, -0.78, 0.3, 0.14);
      }, 0, s < 0, 0.075);
      pen.line(steel, 0.034, [0, -1.46], [0, -1.76]);
    }, head: [0, -1.31], face: 0.2, top: -1.47,
  },
  { // A star on a stepped tower
    draw: (pen, steel, land) => {
      lattice(pen, steel, [[0.3, 0], [0.23, -0.44]], 2, 0.036);
      lattice(pen, steel, [[0.19, -0.44], [0.14, -0.84]], 2, 0.036);
      lattice(pen, steel, [[0.1, -0.84], [0.07, -1.18]], 2, 0.034);
      for (const [y, w] of [[-0.44, 0.27], [-0.84, 0.19]]) pen.box(steel, -w, y - 0.03, w * 2, 0.055, 0.01);
      pen.poly(toneOf(land, land.air, 2), starDots(8, 0.36, 0.72, 0, -1.38));
    }, head: [0, -1.38], face: 0.2, top: -1.72,
  },
];

const LAMPS = ['smile', 'open', 'closed', 'laugh'] as const;

/** A face out of lamps on a round box */
function lampFace(pen: Pen, land: Land, steel: string, [x, y]: Dot, w: number, mood: (typeof LAMPS)[number], turn: number) {
  const { look } = land;
  const box = distinct(steel, [lerpColor(look.ink, near(look, 225, 0.3), 0.35), look.ink, look.pale], 60);
  const lamp = distinct(box, [near(look, 50, 0.86), look.pale, look.ink], 100);
  const cheek = near(look, 5, 0.6);
  pen.at(x, y, 1, (p) => {
    p.box(steel, -w - 0.035, -0.195, w * 2 + 0.07, 0.39, 0.15);
    p.box(box, -w, -0.16, w * 2, 0.32, 0.12);
    const gap = Math.min(w * 0.5, 0.12);
    const s = turn * w * 0.24;
    for (const k of [-1, 1]) {
      if (mood === 'closed' || mood === 'laugh') p.arc(lamp, 0.026, s + k * gap, mood === 'laugh' ? -0.02 : -0.05, 0.045, mood === 'laugh' ? Math.PI : 0, mood === 'laugh' ? TAU : Math.PI);
      else p.disc(lamp, s + k * gap, -0.04, 0.045);
      p.disc(cheek, s + k * (gap + 0.045), 0.05, 0.022);
    }
    if (mood === 'open') p.disc(lamp, s, 0.075, 0.034, 0.042);
    else for (let i = -2; i <= 2; i++) p.disc(lamp, s + i * 0.034, 0.088 - i * i * 0.007, 0.015);
  });
}

function stork(pen: Pen, { look, air }: Land, y: number) {
  const straw = near(look, 38, 0.5);
  pen.at(0, y - 0.02, 0.84, (p) => {
    p.line(near(look, 8, 0.55), 0.018, [0.02, -0.08], [0.02, -0.26]);
    p.blob(look.pale, [[-0.2, -0.3], [-0.04, -0.4], [0.12, -0.36], [0.13, -0.26], [0, -0.2], [-0.14, -0.24]]);
    p.blob(look.ink, [[-0.26, -0.28], [-0.08, -0.33], [-0.02, -0.26], [-0.14, -0.23]]);
    p.limb(look.pale, [[0.09, -0.32], [0.15, -0.44], [0.13, -0.54]], [0.045, 0.03, 0.045]);
    p.facet(distinct(air, [near(look, 8, 0.55), look.ink], 50), [0.16, -0.57], [0.36, -0.52], [0.16, -0.52]);
    p.disc(look.ink, 0.14, -0.555, 0.013);
    p.blob(straw, [[-0.24, -0.1], [0, -0.13], [0.24, -0.1], [0.18, 0.02], [0, 0.04], [-0.18, 0.02]]);
    for (const [a, b] of [[-0.2, -0.05], [-0.1, 0.08], [0.04, 0.2]]) p.line(deep(look, straw, 0.35), 0.013, [a, -0.08], [b, 0]);
    for (const x of [-0.12, -0.02]) {
      p.ball(look.pale, x, -0.13, 0.04);
      p.facet(near(look, 8, 0.55), [x + 0.03, -0.14], [x + 0.08, -0.12], [x + 0.03, -0.11]);
    }
  });
}

// ── Listeners. Feet at zero. ─────────

type Ear = (pen: Pen, land: Land) => void;

function radio(pen: Pen, land: Land, x: number, y: number, k: number, s = 1) {
  const { look } = land;
  const box = toneOf(land, land.air, k);
  pen.at(x, y, s, (p) => {
    p.line(look.ink, 0.016, [0.1, -0.2], [0.2, -0.42]);
    p.disc(look.ink, 0.2, -0.42, 0.018);
    p.box(box, -0.17, -0.22, 0.34, 0.22, 0.04);
    p.disc(distinct(box, [look.pale, look.ink], 60), -0.06, -0.11, 0.07);
    p.disc(look.ink, -0.06, -0.11, 0.028);
    for (const dy of [-0.15, -0.08]) p.disc(distinct(box, [look.pale, look.ink], 60), 0.09, dy, 0.022);
  });
}

const EARS: readonly Ear[] = [
  (pen, land) => { // Dances with the radio on the shoulder
    const { wear, print } = land.someone(0);
    radio(pen, land, 0.2, -0.84, 1, 0.8);
    drawPerson(pen, wear, posed({ hip: [0.05, -0.47], neck: [-0.02, -0.8], feet: [[-0.2, 0], [0.14, -0.06]], legs: [-1, 1], arms: [-1, -1], hands: [[-0.32, -1.0], [0.2, -0.86]], face: 0.2 }), { ...worn(print), mood: 'laugh' });
  },
  (pen, land) => { // The shepherd listens with a spoon
    const { look } = land;
    const { wear, print } = land.someone(1);
    pen.at(-0.5, 0, 0.62, (p) => fourLegs(p, 'sheep', { ...coatOf(look, lerpColor(look.ink, look.pale, 0.3)), mark: look.pale }, { mood: 'closed' }), 0, true);
    pen.arc(near(look, 32, 0.45), 0.03, -0.18, -1.0, 0.07, Math.PI, TAU + 0.6);
    pen.line(near(look, 32, 0.45), 0.034, [-0.25, -1.0], [-0.25, 0]);
    drawPerson(pen, { ...wear, cut: 'jacket', child: false }, posed({ arms: [1, -1], hands: [[-0.24, -0.62], [0.2, -0.98]], face: 0.2 }), {
      ...worn(print),
      mood: 'calm',
      hat: (h) => drawHat(h, 'straw', near(look, 44, 0.7), near(look, 5, 0.5), 0.05),
      held: [null, (h) => {
        const metal = lerpColor(look.ink, look.pale, 0.7);
        h.line(metal, 0.026, [0.03, 0.06], [0.03, -0.12]);
        h.ball(metal, 0.03, -0.19, 0.055, 0.08);
      }],
    });
  },
  (pen, land) => { // A couple
    const [one, two] = [land.someone(2), land.someone(3)];
    drawPerson(pen, { ...one.wear, child: false, cut: 'dress' }, posed({ hip: [0.2, -0.46], neck: [0.15, -0.79], feet: [[0.1, 0], [0.36, -0.08]], legs: [1, 1], arms: [1, -1], hands: [[-0.06, -0.72], [0.44, -0.98]], face: -0.5 }), { ...worn(one.print), mood: 'closed' });
    drawPerson(pen, { ...two.wear, child: false, cut: 'trousers' }, posed({ hip: [-0.2, -0.46], neck: [-0.15, -0.79], feet: [[-0.34, 0], [-0.08, 0]], legs: [-1, -1], arms: [-1, 1], hands: [[-0.44, -0.96], [0.08, -0.64]], face: 0.5 }), { ...worn(two.print), mood: 'laugh' });
  },
  (pen, land) => { // Grandmother in the armchair with the large radio
    const { look } = land;
    const { wear, print } = land.someone(4);
    const chair = toneOf(land, land.air, 2);
    pen.box(chair, -0.42, -0.84, 0.46, 0.8, [0.18, 0.12, 0.04, 0.04]);
    pen.at(-0.14, -0.02, 0.96, (p) => drawPerson(p, { ...wear, child: false, hair: lerpColor(look.ink, look.pale, 0.8) }, { ...SIT, arms: [1, 1], hands: [[-0.02, -0.5], [0.14, -0.5]] }, { ...worn(print), mood: 'closed' }));
    pen.box(chair, -0.46, -0.36, 0.42, 0.3, [0.1, 0.06, 0.04, 0.04]);
    const wood = near(look, 26, 0.42);
    pen.form(wood, (c) => c.roundRect(0.3, -0.56, 0.38, 0.56, [0.19, 0.19, 0.02, 0.02]));
    pen.disc(near(look, 46, 0.76), 0.49, -0.36, 0.12);
    for (const dx of [-0.05, 0, 0.05]) pen.line(wood, 0.018, [0.49 + dx, -0.46], [0.49 + dx, -0.26]);
    for (const x of [0.4, 0.58]) pen.disc(look.pale, x, -0.12, 0.035);
  },
  (pen, land) => { // A cat and a dog with headphones
    const { look } = land;
    const phones = toneOf(land, land.air, 0);
    const over = (h: Pen) => {
      h.arc(phones, 0.2, 0, 0, 1.12, Math.PI, TAU);
      for (const s of [-1, 1]) h.box(phones, s * 1.1 - 0.17, -0.2, 0.34, 0.62, 0.15);
    };
    pen.at(-0.2, 0, 0.72, (p) => sitCat(p, coatOf(look, distinct(land.air, [near(look, 28, 0.6), look.ink], 40)), 0.2, 'closed', over));
    const coat = coatOf(look, distinct(land.air, [lerpColor(look.ink, look.pale, 0.3), look.pale], 40));
    pen.at(0.26, 0, 0.72, (p) => {
      p.blob(coat.fur, [[0, -0.66], [0.2, -0.46], [0.27, -0.1], [0.2, 0], [-0.2, 0], [-0.27, -0.1], [-0.2, -0.46]]);
      for (const s of [-1, 1]) p.ball(coat.soft, s * 0.13, -0.03, 0.09, 0.05);
      p.at(0, -0.74, 0.25, (h) => {
        drawBeast(h, 'dog', coat, -0.2, 'open');
        over(h);
      }, -0.15, false, 0.06);
    });
  },
  (pen, land) => { // A child with a tin
    const { look } = land;
    const { wear, print } = land.someone(5);
    drawPerson(pen, { ...wear, child: true, beard: 0 }, posed({ arms: [1, -1], hands: [[-0.2, -0.5], [0.2, -0.93]], face: 0.3, feet: [[-0.08, 0], [0.09, 0]] }), {
      ...worn(print),
      mood: 'open',
      held: [null, (h) => {
        h.box(lerpColor(look.ink, look.pale, 0.62), -0.03, -0.09, 0.17, 0.15, 0.02);
        h.flat(near(look, 5, 0.5), -0.025, -0.05, 0.16, 0.06);
      }],
    });
    radio(pen, land, -0.38, 0, 2, 0.9);
  },
  (pen, land) => { // Conducts from the roof of the car
    const { look } = land;
    const { wear, print } = land.someone(6);
    const car = toneOf(land, land.air, 1);
    drawPerson(pen, { ...wear, child: false }, { ...SIT, neck: [SIT.neck[0], SIT.neck[1] - 0.1], hip: [SIT.hip[0], SIT.hip[1] - 0.1], feet: [[SIT.feet[0][0], -0.5], [SIT.feet[1][0], -0.5]], arms: [-1, 1], hands: [[-0.3, -1.12], [0.32, -1.06]] }, { ...worn(print), mood: 'laugh' });
    pen.blob(car, [[-0.52, -0.1], [-0.46, -0.3], [-0.26, -0.34], [-0.16, -0.5], [0.2, -0.5], [0.32, -0.32], [0.5, -0.28], [0.54, -0.1]]);
    for (const [x, w] of [[-0.14, 0.13], [0.04, 0.15]]) pen.box(lerpColor(look.pale, near(look, 200, 0.7), 0.4), x, -0.45, w, 0.13, 0.03, 0.01);
    for (const x of [-0.3, 0.3]) {
      pen.ball(look.ink, x, -0.09, 0.1);
      pen.disc(look.pale, x, -0.09, 0.04);
    }
  },
  (pen, land) => { // Turns the aerial on the roof a little more to the left
    const { look } = land;
    const { wear, print } = land.someone(7);
    const wall = lerpColor(toneOf(land, land.air, 3, 30), look.pale, 0.2);
    const roof = toneOf(land, land.air, 4);
    pen.box(wall, -0.36, -0.44, 0.72, 0.44, 0);
    pen.poly(roof, [[-0.48, -0.4], [-0.3, -0.66], [0.3, -0.66], [0.48, -0.4]]);
    pen.box(near(look, 28, 0.36), -0.07, -0.26, 0.16, 0.26, [0.08, 0.08, 0, 0]);
    for (const x of [-0.24, 0.23]) pen.box(near(look, 48, 0.84), x - 0.065, -0.29, 0.13, 0.13, 0.01);
    pen.line(look.ink, 0.022, [0.2, -0.66], [0.2, -1.14]);
    for (const [y, w] of [[-1.12, 0.17], [-1.04, 0.13], [-0.96, 0.09]]) pen.line(look.ink, 0.022, [0.2 - w, y], [0.2 + w, y]);
    pen.at(-0.08, -0.65, 0.58, (p) => drawPerson(p, { ...wear, child: false }, posed({ arms: [1, 1], hands: [[-0.18, -0.48], [0.44, -0.56]], face: 0.6 }), { ...worn(print), mood: 'sour' }));
  },
  (pen, land) => { // Hangs out the washing and sings along
    const { look, colors } = land;
    const { wear, print } = land.someone(8);
    const wood = near(look, 28, 0.42);
    for (const x of [-0.56, 0.56]) pen.line(wood, 0.036, [x, 0], [x, -0.92]);
    pen.curve(look.ink, 0.014, [[-0.56, -0.88], [0, -0.82], [0.56, -0.88]]);
    for (const [i, x] of [-0.42, 0.24, 0.42].entries()) pen.box(distinct(land.air, [colors[wrap(land.serial + i, colors.length)], look.pale], 40), x - 0.07, -0.85, 0.15, 0.3 - (i % 2) * 0.08, 0.01);
    drawPerson(pen, { ...wear, child: false, cut: 'skirt' }, posed({ arms: [-1, 1], hands: [[-0.28, -1.0], [0.24, -1.0]], face: 0 }), { ...worn(print), mood: 'open' });
  },
];

// ── What travels on the waves ─────────

const NEWS: readonly ((pen: Pen, land: Land, color: string) => void)[] = [
  (pen, _, color) => note(pen, 0, 0.5, 1.5, color, true),
  (pen, { look }) => pen.form(near(look, 2, 0.52), heartTrace(0, 0, 0.6)),
  (pen, land, color) => { // A fish
    pen.poly(color, [[-0.3, 0], [-0.85, -0.42], [-0.75, 0], [-0.85, 0.42]]);
    pen.ball(color, 0.1, 0, 0.62, 0.36);
    pen.disc(land.look.pale, 0.42, -0.06, 0.11);
    pen.disc(land.look.ink, 0.44, -0.06, 0.055);
  },
  (pen, _, color) => note(pen, 0, 0.5, 1.5, color, false),
  (pen, { look }) => { // The weather
    pen.poly(near(look, 46, 0.72), starDots(9, 0.75, 0.66));
    pen.disc(light(look, near(look, 46, 0.72), 0.5), 0, 0, 0.32);
  },
  (pen, land) => pen.at(0, 0.05, 0.52, (p) => drawBeast(p, 'cat', coatOf(land.look, near(land.look, 28, 0.6)), 0, 'laugh'), 0, false, 0.12), // Whose cat that was
  (pen, { look }) => { // Rain, as always
    pen.at(0, 0.05, 0.62, (p) => p.form(look.pale, cloudTrace), 0, false, 0.1);
    for (const x of [-0.35, 0, 0.35]) pen.line(near(look, 210, 0.5), 0.12, [x + 0.08, 0.24], [x - 0.04, 0.62]);
  },
];

// scheme-mode: semantic — hills in greens, sky in pale tints, every tower and its waves in one bright colour
export const radioTowerGossip: PatternGenerator = {
  name: 'radio-tower-gossip',
  displayName: 'Radio Tower Gossip',
  description:
    'The towers tell each other everything: one hums to the hills, one hears it all twice, a stork nests in the best reception, two villages get the same song and dance in different time, and a shepherd listens with a spoon.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const size = getParam(options, paramDefs, 'towerSize');
    const signals = getParam(options, paramDefs, 'signals');
    const crowd = getParam(options, paramDefs, 'listeners');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const mastOrder = mixed(MASTS, forkRand(rand));
    const earOrder = mixed(EARS, forkRand(rand));
    const landAt = forkPlaces(rand);
    const earAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.38, 112, 0.012);

    const colors = look.brights;
    const start = Math.floor(first * 70);
    const [step, down] = [2.05, 2.3];
    const offY = 0.86 + (slideY - 0.5) * 0.5;
    const reach = halfX + 0.1;
    for (const row of repeats(offY, down, halfY, 0.5)) {
      const base = offY + row * down;
      const [from, shift] = rolls(landAt(row, 0), 2);
      const offX = (slideX + from - 1) * step;
      const air = single ? lerpColor(bg, night ? pale : ink, 0.05) : lerpColor(bg, near(look, [200, 42, 320][wrap(row + start, 3)], 0.7), night ? 0.12 : 0.26);
      const top = base + 0.34 - down;
      pen.flat(air, -reach, top, reach * 2, down);
      // Hills behind, with a few houses
      const far = lerpColor(air, single ? (night ? pale : ink) : near(look, 150, 0.45), 0.24);
      for (const i of repeats(shift, 1.3, halfX, 1.4)) {
        const [h, there, dx, tone] = rolls(landAt(row, i, 1), 4);
        const x = shift + i * 1.3;
        pen.disc(far, x, base + 0.1, 1.05, 0.62 + h * 0.3);
        if (there < 0.75) for (const [k, hx] of [-0.13, 0.13].entries()) {
          const [hx2, hy] = [x + (dx - 0.5) * 0.4 + hx, base - 0.46 - h * 0.26 + k * 0.03];
          const wall = lerpColor(lerpColor(pick(colors, wrap(tone + k * 0.4, 1)), air, 0.4), pale, 0.2);
          pen.poly(wall, [[hx2 - 0.09, hy + 0.12], [hx2 - 0.09, hy - 0.04], [hx2, hy - 0.13], [hx2 + 0.09, hy - 0.04], [hx2 + 0.09, hy + 0.12]], 0.01);
          pen.line(deep(look, wall, 0.45), 0.026, [hx2 - 0.115, hy - 0.02], [hx2, hy - 0.14], [hx2 + 0.115, hy - 0.02]);
          pen.flat(near(look, 48, 0.84), hx2 - 0.026, hy + 0.0, 0.052, 0.06);
        }
      }
      const grass = lerpColor(lerpColor(bg, single ? (night ? pale : ink) : near(look, 130, 0.5), night ? 0.32 : 0.46), ink, night ? 0.1 : 0);
      const hill = (x: number) => base + 0.05 + Math.sin(x * 1.55 + shift * 9) * 0.06;
      pen.form(grass, (c) => {
        c.moveTo(-reach - 0.1, base + 0.4);
        for (let k = Math.floor(-reach / 0.1) - 1; k * 0.1 < reach + 0.2; k++) c.lineTo(k * 0.1, hill(k * 0.1) - 0.06);
        c.lineTo(reach + 0.2, base + 0.4);
        c.closePath();
      });
      for (const i of repeats(shift, 0.3, halfX)) {
        const [dx, dy] = rolls(landAt(row, i, 2), 2);
        const [x, y] = [shift + (i + dx) * 0.3, base + 0.12 + dy * 0.2];
        for (const s of [-1, 0, 1]) pen.line(deep(look, grass, 0.25), 0.014, [x, y], [x + s * 0.03, y - 0.05 + Math.abs(s) * 0.012]);
      }

      const spots = repeats(offX, step, halfX, 1.3).map((i) => {
        const n = i + row * 3 + start;
        const x = offX + i * step;
        const land: Land = { look, colors, air, serial: n * 2, someone: (k) => outfitOf(look, earAt(row, i, 1, k), air, n + k) };
        const mast = mastOrder[wrap(n, MASTS.length)];
        const [turn, mood, nest] = rolls(landAt(row, i, 4), 3);
        const steel = distinct(air, [colors[wrap(n, colors.length)], ...colors, ink, pale], 90);
        return { i, n, x, land, mast, steel, turn, mood, nest, head: [x + mast.head[0] * size, hill(x) + mast.head[1] * size] as Dot };
      });
      const guests = spots.flatMap(({ i, n, x, land, steel, head }) => [-1, 1].map((s) => {
        const own = rolls(earAt(row, i, 2 + s), 4);
        const gx = x + s * (0.58 + own[1] * 0.06);
        return { s, own, gx, gy: hill(gx) + 0.06 + own[2] * 0.05, ear: earOrder[wrap(n * 2 + (s > 0 ? 1 : 0), EARS.length)], news: wrap(n * 2 + (s > 0 ? 3 : 0), NEWS.length), land: { ...land, serial: land.serial + s, someone: (k: number) => outfitOf(look, earAt(row, i, 10 + s, k), air, n * 2 + s + k) }, steel, head };
      }));
      // Waves run from the tower to the one who listens to it
      for (const { gx, gy, own, head, steel, news, land, s } of guests) {
        if (own[0] > crowd) continue;
        const aim: Dot = [gx + s * 0.02, gy - 0.6];
        const [dx, dy] = [aim[0] - head[0], aim[1] - head[1]];
        const [angle, far2] = [Math.atan2(dy, dx), Math.hypot(dx, dy)];
        const count = Math.max(1, Math.round(signals * 6));
        for (let k = 0; k < count; k++) {
          const r = 0.3 + ((far2 - 0.42) * (k + 0.5)) / count;
          pen.arc(k % 2 ? distinct(air, [lerpColor(steel, night ? pale : ink, 0.3), ink], 50) : steel, 0.036, ...head, r, angle - 0.44, angle + 0.44);
        }
        // Outward goes what is not for anybody in particular
        const up = s < 0 ? Math.PI + 0.42 : -0.42;
        for (let k = 0; k < Math.round(signals * 4); k++) pen.arc(steel, 0.034, ...head, 0.36 + k * 0.095, up - 0.34, up + 0.34);
        pen.at(...polar(0.36 + Math.round(signals * 4) * 0.095 + 0.12, up, ...head), 0.12, (p) => NEWS[news](p, land, distinct(air, [ink, pale], 80)), 0, false, 0.09);
      }
      for (const { x, mast, steel, land, turn, mood, nest, n } of spots) pen.at(x, hill(x), size, (p) => {
        p.disc(withAlpha(ink, 0.2), 0, 0.01, 0.42, 0.045);
        mast.draw(p, steel, land);
        lampFace(p, land, steel, mast.head, mast.face, LAMPS[Math.floor(mood * 4)], turn * 2 - 1);
        if (wrap(n, 3) === 1 || nest < 0.12) stork(p, land, mast.top);
      });
      for (const { own, gx, gy, ear, land, s } of guests) if (own[0] <= crowd) pen.at(gx, gy, 0.66, (p) => {
        p.disc(withAlpha(ink, 0.18), 0, 0.01, 0.36, 0.04);
        ear(p, land);
      }, 0, s < 0 && own[3] < 0.5, 0.016);
    }
    ctx.restore();
  },
};
