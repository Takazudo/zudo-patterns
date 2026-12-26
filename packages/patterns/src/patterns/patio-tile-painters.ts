import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tilePictures', label: 'Tile Pictures', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'painters', label: 'Painters', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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
    } else drawHead(head, wear, face, back, extra.mood ?? 'smile', extra.hat);
  }, tilt, false, Math.max(0.1, pen.rim / size));
  crown();
  if (!back) {
    if (!face) arm(0);
    arm(face ? front : 1);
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

/** A cat that sits, about one unit tall, tail to the right */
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

/** Leaves on a stem */
function sprig(pen: Pen, x: number, y: number, long: number, turn: number, color: string, count = 7) {
  pen.at(x, y, long, (p) => {
    p.curve(deep(p.look, color, 0.3), 0.05, [[0, 0], [0.05, -0.5], [0, -1]]);
    for (let i = 0; i < count; i++) {
      const t = 0.18 + (i / count) * 0.8;
      const k = i % 2 ? 1 : -1;
      p.ball(color, 0.04 + k * 0.17 * (1.2 - t * 0.6), -t - 0.06, 0.17 * (1.2 - t * 0.6), 0.075, -k * 0.6, p.rim);
    }
  }, turn, false, 0.03);
}


/** Where drawing happens: about the middle of the canvas, in units of the thing that matters */
function openScene(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number, rim: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit, unit };
}

/** Lays things of different widths side by side, over and over, and returns those that can show */
function chain<T extends { wide: number }>(items: readonly T[], from: number, halfX: number, margin = 1): { item: T; x: number; index: number }[] {
  const period = items.reduce((sum, { wide }) => sum + wide, 0);
  const result: { item: T; x: number; index: number }[] = [];
  for (let lap = Math.floor((-halfX - margin - from) / period) - 1; from + lap * period < halfX + margin; lap++) {
    let left = from + lap * period;
    items.forEach((item, i) => {
      const x = left + item.wide / 2;
      left += item.wide;
      if (x > -halfX - margin && x < halfX + margin) result.push({ item, x, index: lap * items.length + i });
    });
  }
  return result;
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

// ── Tiles, one unit wide about their middle ─────────

interface Glaze {
  look: Look;
  white: string;
  blue: string;
  /** Strong paints that show on the white */
  paints: readonly string[];
}
type Paint = (pen: Pen, glaze: Glaze, a: string, b: string, c: string) => void;

/** A bold brush line that swells and thins out */
const brush = (pen: Pen, color: string, points: readonly Dot[], widths: readonly number[]) => pen.limb(color, points, widths, 0);
const dots = (pen: Pen, color: string, r: number, ...at: Dot[]) => at.forEach(([x, y]) => pen.disc(color, x, y, r));

const fishHead: Paint = (pen, { blue, white }, a, b) => { // Swims out on the right
  pen.form(a, (c) => {
    c.moveTo(0.52, -0.2);
    c.bezierCurveTo(0.2, -0.36, -0.2, -0.3, -0.42, 0);
    c.bezierCurveTo(-0.2, 0.3, 0.2, 0.36, 0.52, 0.2);
    c.closePath();
  }, 0.05, blue);
  pen.arc(blue, 0.045, -0.24, 0, 0.24, -0.9, 0.9);
  pen.disc(white, -0.2, -0.06, 0.075);
  pen.disc(blue, -0.21, -0.06, 0.04);
  for (const [x, y] of [[0.16, -0.1], [0.16, 0.1], [0.32, 0], [0.46, -0.1], [0.46, 0.1]]) pen.arc(b, 0.04, x, y, 0.09, -1.2, 1.2);
  pen.blob(b, [[0.0, -0.26], [0.2, -0.46], [0.36, -0.42], [0.3, -0.28]], 0.04);
};
const fishTail: Paint = (pen, { blue }, a, b) => {
  pen.form(a, (c) => {
    c.moveTo(-0.52, -0.2);
    c.quadraticCurveTo(-0.16, -0.16, 0.06, -0.03);
    c.quadraticCurveTo(0.22, -0.3, 0.42, -0.34);
    c.quadraticCurveTo(0.3, 0, 0.42, 0.34);
    c.quadraticCurveTo(0.22, 0.3, 0.06, 0.03);
    c.quadraticCurveTo(-0.16, 0.16, -0.52, 0.2);
    c.closePath();
  }, 0.05, blue);
  for (const y of [-0.12, 0, 0.12]) pen.line(b, 0.035, [0.2, y * 0.9], [0.35, y * 1.8]);
  for (const [x, y] of [[-0.4, 0], [-0.24, -0.06], [-0.24, 0.07]]) pen.arc(b, 0.04, x, y, 0.08, -1.2, 1.2);
};
const flowerEnd: Paint = (pen, { blue }, a, b, d) => { // Comes in from the left like a fish and blooms
  brush(pen, blue, [[-0.52, 0], [-0.3, 0.02], [0.04, -0.02]], [0.13, 0.05, 0.03]);
  for (const k of [-1, 1]) pen.ball(b, -0.26, k * 0.16, 0.15, 0.07, k * 0.7, 0.03);
  for (let i = 0; i < 8; i++) pen.ball(a, ...polar(0.22, i * 0.785, 0.14, 0), 0.12, 0.09, i * 0.785, 0.035);
  pen.ball(d, 0.14, 0, 0.11, 0.11, 0, 0.04);
};
const manyEyes: Paint = (pen, { blue, white }, a, b, d) => { // A face, one eye pair too many
  pen.ball(d, 0, 0.02, 0.36, 0.4, 0, 0.05);
  for (const y of [-0.13, 0.05]) for (const x of [-0.14, 0.14]) {
    pen.ball(white, x, y, 0.1, 0.06, 0, 0.03);
    pen.disc(blue, x + 0.02, y, 0.042);
    pen.arc(blue, 0.03, x, y + 0.02, 0.13, 1.25 * Math.PI, 1.75 * Math.PI);
  }
  pen.line(blue, 0.035, [0, -0.04], [0.04, 0.15], [-0.02, 0.16]);
  pen.blob(a, [[-0.12, 0.26], [0, 0.23], [0.12, 0.26], [0, 0.32]], 0.02);
  for (const k of [-1, 1]) dots(pen, b, 0.05, [k * 0.42, 0.24], [k * 0.42, 0.36]);
};
const sun: Paint = (pen, { blue }, a, b, d) => {
  for (let i = 0; i < 12; i++) pen.poly(i % 2 ? a : d, [polar(0.26, i * 0.5236 - 0.2), polar(0.46, i * 0.5236), polar(0.26, i * 0.5236 + 0.2)], 0.03);
  pen.ball(d, 0, 0, 0.26, 0.26, 0, 0.045);
  for (const k of [-1, 1]) pen.arc(blue, 0.035, k * 0.1, -0.03, 0.05, 0.2, Math.PI - 0.2);
  pen.arc(blue, 0.035, 0, 0.02, 0.12, 0.4, Math.PI - 0.4);
  void b;
};
const bird: Paint = (pen, { blue }, a, b, d) => {
  brush(pen, b, [[-0.46, 0.42], [0, 0.32], [0.46, 0.4]], [0.02, 0.03, 0.02]);
  for (const [x, y] of [[-0.3, 0.28], [0.34, 0.24], [0.2, 0.44]]) pen.ball(b, x, y, 0.09, 0.045, -0.6, 0.02);
  for (const k of [0, 0.09, 0.18]) brush(pen, k ? d : a, [[0.1, 0.12], [0.3, 0.04 + k], [0.46, 0.1 + k * 1.3]], [0.04, 0.05, 0.02]);
  pen.blob(a, [[-0.12, -0.32], [0.02, -0.2], [0.08, -0.02], [0.22, 0.12], [0.02, 0.28], [-0.2, 0.2], [-0.26, -0.02], [-0.24, -0.26]], 0.045);
  pen.blob(d, [[-0.08, 0], [0.12, 0.06], [0.16, 0.18], [-0.04, 0.18]], 0.035);
  pen.poly(d, [[-0.25, -0.24], [-0.42, -0.18], [-0.24, -0.14]], 0.03);
  pen.disc(blue, -0.14, -0.21, 0.035);
  for (const x of [-0.24, -0.14, -0.04]) pen.line(blue, 0.025, [-0.13, -0.32], [x, -0.44]);
};
const boat: Paint = (pen, { blue, white }, a, b, d) => {
  for (const y of [0.26, 0.38]) pen.stroke(blue, 0.05, (c) => {
    c.moveTo(-0.54, y);
    for (let i = 0; i < 4; i++) c.quadraticCurveTo(-0.54 + (i + 0.5) * 0.27, y + (i % 2 ? 0.1 : -0.1), -0.54 + (i + 1) * 0.27, y);
  });
  pen.poly(a, [[-0.02, -0.4], [-0.02, 0.08], [-0.34, 0.08]], 0.04);
  pen.poly(d, [[0.05, -0.3], [0.05, 0.08], [0.32, 0.08]], 0.04);
  pen.form(b, (c) => {
    c.moveTo(-0.38, 0.12);
    c.lineTo(0.38, 0.12);
    c.quadraticCurveTo(0.26, 0.28, 0.16, 0.28);
    c.lineTo(-0.16, 0.28);
    c.quadraticCurveTo(-0.3, 0.28, -0.38, 0.12);
  }, 0.045);
  dots(pen, white, 0.03, [-0.14, 0.2], [0, 0.2], [0.14, 0.2]);
};
const pomegranate: Paint = (pen, { blue, white }, a, b, d) => {
  for (const k of [-1, 1]) pen.blob(b, [[k * 0.1, 0.3], [k * 0.42, 0.26], [k * 0.44, -0.08], [k * 0.28, 0.06]], 0.035);
  pen.poly(a, [[-0.12, -0.22], [-0.16, -0.44], [-0.05, -0.36], [0, -0.46], [0.05, -0.36], [0.16, -0.44], [0.12, -0.22]], 0.035);
  pen.ball(a, 0, 0.04, 0.28, 0.29, 0, 0.045);
  pen.blob(white, [[0, -0.16], [0.14, 0.02], [0, 0.24], [-0.14, 0.02]], 0.03);
  dots(pen, d, 0.04, [0, -0.07], [-0.055, 0.02], [0.055, 0.02], [0, 0.1]);
  void blue;
};
const star8: Paint = (pen, { blue, white }, a, b, d) => { // Eight points, corners run on into the next tile
  for (const [x, y] of [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]) {
    pen.ball(b, x, y, 0.2, 0.2, 0, 0.04);
    pen.disc(white, x, y, 0.1);
  }
  for (const turn of [0, Math.PI / 4]) pen.at(0, 0, 1, (p) => p.box(turn ? a : d, -0.25, -0.25, 0.5, 0.5, 0, 0.04), turn);
  for (let i = 0; i < 8; i++) pen.ball(white, ...polar(0.14, i * 0.785), 0.09, 0.045, i * 0.785, 0.025);
  pen.disc(blue, 0, 0, 0.05);
};
const vase: Paint = (pen, { blue, white }, a, b, d) => {
  for (const [x, y, t] of [[-0.24, -0.26, d], [0, -0.36, a], [0.24, -0.26, d]] as const) {
    brush(pen, b, [[0, 0.02], [x * 0.5, -0.12], [x, y]], [0.02, 0.018, 0.015]);
    for (let i = 0; i < 5; i++) pen.disc(t, ...polar(0.07, i * 1.257, x, y), 0.055);
    pen.disc(white, x, y, 0.04);
  }
  pen.blob(blue, [[-0.1, 0], [0.1, 0], [0.1, 0.08], [0.24, 0.22], [0.14, 0.42], [-0.14, 0.42], [-0.24, 0.22], [-0.1, 0.08]], 0.02);
  for (const k of [-1, 1]) pen.arc(blue, 0.04, k * 0.18, 0.1, 0.09, k > 0 ? -1.7 : Math.PI - 1.2, k > 0 ? 1.2 : Math.PI + 1.7);
  pen.line(white, 0.04, [-0.17, 0.24], [0.17, 0.24]);
};
const horse: Paint = (pen, { blue, white }, a, b, d) => {
  for (const [x, k] of [[-0.24, -0.08], [-0.14, 0.06], [0.14, -0.04], [0.24, 0.12]]) brush(pen, a, [[x, 0.1], [x + k, 0.26], [x + k * 0.6, 0.42]], [0.06, 0.035, 0.03]);
  brush(pen, blue, [[-0.28, 0], [-0.42, 0.04], [-0.44, 0.24]], [0.04, 0.045, 0.01]);
  brush(pen, a, [[-0.26, 0.02], [0, 0.06], [0.2, 0]], [0.12, 0.11, 0.12]);
  brush(pen, a, [[0.2, 0], [0.24, -0.2], [0.26, -0.28]], [0.11, 0.075, 0.065]);
  brush(pen, a, [[0.24, -0.3], [0.42, -0.16]], [0.075, 0.045]);
  brush(pen, blue, [[0.2, -0.38], [0.1, -0.2], [0.08, -0.04]], [0.03, 0.05, 0.02]);
  pen.poly(d, [[-0.14, -0.1], [0.1, -0.1], [0.08, 0.1], [-0.12, 0.1]], 0.03);
  pen.disc(white, 0.29, -0.27, 0.025);
  void b;
};
const lobster: Paint = (pen, { blue }, a, _, d) => {
  for (const k of [-1, 1]) {
    for (const y of [0, 0.1, 0.2]) pen.curve(a, 0.035, [[0, y], [k * 0.2, y - 0.02], [k * 0.28, y + 0.08]]);
    brush(pen, a, [[k * 0.06, -0.06], [k * 0.24, -0.12], [k * 0.28, -0.26]], [0.035, 0.03, 0.03]);
    pen.blob(a, [[k * 0.22, -0.24], [k * 0.18, -0.42], [k * 0.28, -0.34], [k * 0.38, -0.46], [k * 0.38, -0.26]], 0.03);
    pen.curve(blue, 0.022, [[k * 0.03, -0.18], [k * 0.06, -0.34], [k * 0.02, -0.46]]);
    pen.poly(d, [[0, 0.34], [k * 0.14, 0.46], [k * 0.04, 0.47]], 0.025);
  }
  brush(pen, a, [[0, -0.12], [0, 0.1], [0, 0.36]], [0.09, 0.09, 0.045]);
  for (const y of [0.06, 0.15, 0.24]) pen.line(d, 0.03, [-0.06, y], [0.06, y]);
  for (const k of [-1, 1]) pen.disc(blue, k * 0.045, -0.17, 0.028);
};
const waves: Paint = (pen, { blue }, a, b) => { // Runs straight through all neighbours of its kind
  for (const [i, tone] of [blue, a, b].entries()) for (const k of [-1, 0, 1]) pen.arc(tone, 0.075, k * 0.5, 0.5, 0.42 - i * 0.13, Math.PI, TAU);
  for (const k of [-0.5, 0.5]) pen.disc(blue, k * 0.5, -0.24, 0.06);
};
const quarter: Paint = (pen, { blue }, a, b, d) => { // Bold arcs that meet the next tile, or miss it
  for (const [i, tone] of [a, d, b].entries()) pen.stroke(tone, 0.11, (c) => {
    c.arc(-0.5, -0.5, 0.7 - i * 0.18, 0, Math.PI / 2);
    c.moveTo(0.5, 0.5 - 0.7 + i * 0.18);
    c.arc(0.5, 0.5, 0.7 - i * 0.18, -Math.PI / 2, Math.PI, true);
  });
  dots(pen, blue, 0.06, [-0.5, -0.5], [0.5, 0.5], [0.36, -0.36], [-0.36, 0.36]);
};
const moon: Paint = (pen, { blue }, a, b, d) => { // The night with a nose
  pen.ball(blue, 0, 0, 0.44, 0.44, 0, 0);
  for (const [x, y] of [[0.24, -0.18], [0.3, 0.12], [0.1, 0.3], [0.08, -0.32]]) pen.disc(b, x, y, 0.035);
  pen.form(d, (c) => {
    c.moveTo(0.08, -0.36);
    c.bezierCurveTo(-0.44, -0.4, -0.5, 0.32, 0.0, 0.38);
    c.bezierCurveTo(-0.08, 0.28, -0.12, 0.2, -0.04, 0.14);
    c.lineTo(0.08, 0.06);
    c.lineTo(-0.06, -0.04);
    c.bezierCurveTo(-0.1, -0.16, -0.04, -0.28, 0.08, -0.36);
  }, 0.03);
  pen.arc(blue, 0.035, -0.17, -0.06, 0.055, 0.2, Math.PI - 0.2);
  pen.disc(a, -0.19, 0.1, 0.05);
};
const catTile: Paint = (pen, { look, blue }, a, _, d) => {
  pen.at(-0.04, 0.42, 0.86, (p) => sitCat(p, { fur: a, mark: blue, soft: light(look, a, 0.6), pink: d }, 0.2, 'smile'), 0, false, 0.045);
};
const lemonTile: Paint = (pen, { blue }, _, b, d) => {
  brush(pen, blue, [[-0.44, -0.4], [0, -0.3], [0.44, -0.42]], [0.02, 0.03, 0.02]);
  for (const [x, y, t] of [[-0.18, 0.04, 0.3], [0.2, 0.12, -0.3]]) {
    pen.at(x, y, 1, (p) => p.blob(d, [[0, -0.24], [0.14, -0.1], [0.14, 0.08], [0.03, 0.22], [-0.03, 0.22], [-0.14, 0.08], [-0.14, -0.1]], 0.04), t);
    pen.line(blue, 0.025, [x, y - 0.24], [x * 0.8, -0.3]);
  }
  for (const [x, y, t] of [[-0.34, -0.22, 0.8], [0.02, -0.12, 1.4], [0.36, -0.2, -0.9], [0, 0.36, 0.2]]) pen.ball(b, x, y, 0.13, 0.055, t, 0.025);
};

/** What follows the fish stands at five, because the next tile in a row is always five further on */
const PICTURES: readonly Paint[] = [fishHead, sun, star8, bird, manyEyes, fishTail, waves, pomegranate, boat, quarter, horse, vase, lobster, moon, catTile, lemonTile];

function drawTile(pen: Pen, glaze: Glaze, kind: number, tone: number, state: number, next: number) {
  const { look, white, paints } = glaze;
  const at = (k: number) => paints[wrap(tone + k, paints.length)];
  const ground = state > 0.88 || state < 0 ? white : wrap(tone, 5) === 0 ? lerpColor(white, at(2), 0.24) : white;
  pen.flat(ground, -0.485, -0.485, 0.97, 0.97, 0.03);
  if (state < 0) { // Still blank, somebody has only made a sketch
    const lead = lerpColor(white, look.ink, 0.35);
    for (let i = 0; i < 5; i++) pen.stroke(lead, 0.02, (c) => c.ellipse(Math.cos(i * 1.257 - 1.57) * 0.16, -0.08 + Math.sin(i * 1.257 - 1.57) * 0.16, 0.12, 0.08, i * 1.257 - 1.57, 0, TAU));
    pen.curve(lead, 0.02, [[0, 0.04], [0.04, 0.22], [-0.02, 0.4]]);
    return;
  }
  pen.clip((c) => c.roundRect(-0.485, -0.485, 0.97, 0.97, 0.03), () => {
    const paint = kind === -1 ? (next % 2 ? fishTail : flowerEnd) : PICTURES[kind];
    if (state > 0.88) { // Half done: the rest is a thin line
      pen.stroke(lerpColor(white, look.ink, 0.4), 0.02, (c) => c.ellipse(0, 0, 0.34, 0.36, 0, 0, TAU));
      pen.clip((c) => c.rect(-0.5, -0.5, 0.56, 1), () => paint(pen, glaze, at(0), at(1), at(2)));
    } else paint(pen, glaze, at(0), at(1), at(2));
  });
}

// ── In the courtyard ─────────

interface Yard {
  look: Look;
  glaze: Glaze;
  wood: string;
  clay: string;
  leaf: string;
  dressed: (k: number) => Wear;
  tone: number;
}

const paintBrush = (yard: Yard, color: string, turn = -0.6): ((pen: Pen) => void) => (pen) => pen.at(0, 0, 1, (p) => {
  p.limb(yard.wood, [[0, 0.07], [0, -0.1]], [0.009, 0.011], 0.008);
  p.blob(color, [[-0.018, -0.1], [0.018, -0.1], [0.02, -0.14], [0, -0.19], [-0.02, -0.14]], 0.008);
}, turn);

function pot(pen: Pen, color: string, paint: string, x: number, y: number, r: number) {
  pen.box(color, x - r, y - r * 1.5, r * 2, r * 1.5, [r * 0.1, r * 0.1, r * 0.5, r * 0.5]);
  pen.ball(paint, x, y - r * 1.5, r, r * 0.3, 0);
}
function stepLadder(pen: Pen, color: string, high: number) {
  pen.limb(deep(pen.look, color, 0.24), [[0.14, 0], [0.02, -high]], [0.016, 0.014]);
  for (const k of [0, 0.17]) pen.limb(color, [[-0.24 + k * 0.4 + (k ? 0.1 : 0), 0], [-0.08 + k * 0.4, -high]], [0.018, 0.016]);
  const count = Math.round(high / 0.15);
  for (let i = 1; i <= count; i++) {
    const t = i / (count + 0.3);
    pen.limb(color, [[mix(-0.24, -0.08, t), -high * t], [mix(-0.07, -0.01, t), -high * t]], [0.014, 0.014]);
  }
}
const apron = (yard: Yard, color: string) => (pen: Pen) => {
  pen.box(color, -0.055, 0.08, 0.11, 0.36, 0.02, 0.01);
  for (const [i, [x, y]] of ([[-0.02, 0.18], [0.03, 0.28], [-0.03, 0.36]] as const).entries()) pen.disc(yard.glaze.paints[i % yard.glaze.paints.length], x, y, 0.014);
};

interface Spot {
  wide: number;
  draw: (pen: Pen, yard: Yard) => void;
}
const SPOTS: readonly Spot[] = [
  { wide: 1.2, draw: (pen, yard) => { // High on the ladder
    const { glaze, wood, dressed } = yard;
    stepLadder(pen, wood, 0.72);
    pen.at(-0.06, -0.42, 0.94, (p) => drawPerson(p, { ...dressed(0), cut: 'trousers' }, posed({ hands: [[-0.1, -0.52], [0.24, -0.92]], face: 0.5, arms: [1, 1], feet: [[-0.06, 0], [0.05, -0.13]], legs: [1, 1], back: true }), { held: [(h) => pot(h, glaze.white, glaze.paints[0], 0, 0.09, 0.05), paintBrush(yard, glaze.paints[0], 0.3)] }));
  } },
  { wide: 1.1, draw: (pen, yard) => { // On a stool, tongue between the teeth
    const { glaze, wood, dressed } = yard;
    for (const k of [-1, 1]) pen.limb(wood, [[k * 0.1, -0.26], [k * 0.14, 0]], [0.018, 0.014]);
    pen.box(wood, -0.15, -0.29, 0.3, 0.05, 0.02);
    drawPerson(pen, { ...dressed(0), cut: 'trousers' }, posed({ hip: [0, -0.31], neck: [0.03, -0.63], hands: [[0.08, -0.36], [0.3, -0.62]], feet: [[0.14, 0], [0.2, 0]], legs: [-1, -1], arms: [-1, 1], face: 0.7 }), { mood: 'smile', torso: apron(yard, glaze.white), held: [null, paintBrush(yard, glaze.blue, 0.9)] });
    for (const [i, x] of [0.36, 0.47].entries()) pot(pen, yard.clay, glaze.paints[i % glaze.paints.length], x, 0.02, 0.05);
  } },
  { wide: 1.3, draw: (pen, yard) => { // She paints herself painting
    const { glaze, wood, dressed, look } = yard;
    const wear = { ...dressed(0), cut: 'dress' as const, beard: 0, style: 1, child: false };
    for (const k of [-1, 1]) pen.limb(wood, [[0.36 + k * 0.03, -0.96], [0.36 + k * 0.22, 0]], [0.014, 0.018]);
    pen.box(glaze.white, 0.13, -0.92, 0.46, 0.5, 0.012);
    pen.clip((c) => c.rect(0.13, -0.92, 0.46, 0.5), () => {
      const pose = posed({ hands: [[-0.1, -0.5], [0.2, -0.74]], face: 0.6, arms: [1, 1] });
      pen.at(0.27, -0.19, 0.62, (p) => drawPerson(p, wear, pose, { held: [null, paintBrush(yard, glaze.blue, 0.8)] }));
      pen.box(look.pale, 0.42, -0.8, 0.14, 0.18, 0.008, 0.01);
      pen.at(0.46, -0.6, 0.17, (p) => drawPerson(p, wear, pose), 0, false, 0.05);
    });
    pen.box(wood, 0.1, -0.43, 0.52, 0.035, 0.01);
    pen.at(-0.2, 0, 1, (p) => drawPerson(p, wear, posed({ hands: [[-0.13, -0.5], [0.27, -0.72]], face: 0.6, arms: [1, 1] }), { mood: 'smile', torso: apron(yard, glaze.white), held: [(h) => h.ball(wood, -0.03, 0, 0.09, 0.06, 0.4), paintBrush(yard, glaze.blue, 0.8)] }));
  } },
  { wide: 1.4, draw: (pen, yard) => { // The donkey carries the kiln
    const { look, clay, dressed } = yard;
    const coat = coatOf(look, look.single ? lerpColor(look.ink, look.pale, 0.55) : lerpColor(near(look, 30, 0.42), lerpColor(look.ink, look.pale, 0.5), 0.6), lerpColor(look.ink, look.pale, 0.14));
    pen.at(0.02, 0, 0.98, (p) => fourLegs(p, 'donkey', coat, { mood: 'calm', load: (q) => {
      q.poly(yard.glaze.paints[0], [[-0.28, -0.66], [0.2, -0.67], [0.24, -0.38], [-0.32, -0.36]]);
      for (const x of [-0.18, 0, 0.14]) q.line(yard.glaze.white, 0.03, [x, -0.65], [x, -0.38]);
      q.form(clay, (c) => {
        c.moveTo(-0.3, -0.66);
        c.bezierCurveTo(-0.32, -1.16, 0.24, -1.16, 0.22, -0.66);
        c.closePath();
      });
      q.box(clay, -0.1, -1.2, 0.12, 0.18, 0.02);
      for (const y of [-0.78, -0.9]) q.curve(deep(look, clay, 0.3), 0.014, [[-0.28, y], [-0.04, y - 0.04], [0.2, y]]);
      q.form(look.ink, (c) => {
        c.moveTo(-0.13, -0.68);
        c.bezierCurveTo(-0.13, -0.9, 0.05, -0.9, 0.05, -0.68);
        c.closePath();
      });
      q.blob(near(look, 40, 0.8), [[-0.1, -0.68], [-0.06, -0.78], [-0.03, -0.73], [0, -0.81], [0.03, -0.68]], 0);
      for (const [x, y, r] of [[-0.02, -1.28, 0.05], [0.03, -1.38, 0.065], [-0.03, -1.5, 0.05]]) q.disc(withAlpha(look.pale, 0.85), x, y, r);
    } }));
    pen.at(-0.56, 0, 0.7, (p) => drawPerson(p, { ...dressed(0), child: true, beard: 0 }, posed({ hands: [[-0.1, -0.5], [0.24, -0.66]], face: 0.7, feet: [[-0.12, 0], [0.1, 0]], arms: [1, 1] }), { mood: 'laugh' }));
  } },
  { wide: 1.0, draw: (pen, yard) => { // The cat has blue feet
    const { look, glaze } = yard;
    const coat = coatOf(look, look.single ? lerpColor(look.ink, look.pale, 0.2) : near(look, 26, 0.62));
    pen.at(0, 0, 0.62, (p) => {
      sitCat(p, coat, 0.2, 'closed');
      for (const k of [-1, 1]) p.ball(glaze.blue, k * 0.09, -0.02, 0.075, 0.045);
    }, 0, false, 0.02);
    for (const [x, y] of [[-0.42, 0.02], [-0.3, -0.03]]) {
      pen.disc(glaze.blue, x, y, 0.028, 0.02);
      for (const k of [-1, 0, 1]) pen.disc(glaze.blue, x + k * 0.022, y - 0.026, 0.009);
    }
    pot(pen, yard.clay, glaze.blue, 0.38, 0.03, 0.08);
  } },
  { wide: 1.15, draw: (pen, yard) => { // A child works on the low row
    const { glaze, dressed } = yard;
    pen.at(0, 0, 0.74, (p) => drawPerson(p, { ...dressed(0), child: true, beard: 0, cut: 'dress' }, posed({ hands: [[-0.26, -0.66], [0.26, -0.78]], face: 0, arms: [-1, 1], back: true }), { held: [paintBrush(yard, glaze.paints[0], -0.5), paintBrush(yard, glaze.paints[1 % glaze.paints.length], 0.5)] }));
    for (const [i, x] of [-0.36, -0.25, 0.3].entries()) pot(pen, i % 2 ? glaze.white : yard.clay, glaze.paints[(i + 1) % glaze.paints.length], x, 0.03, 0.052);
  } },
  { wide: 1.1, draw: (pen, yard) => { // The master steps back and has doubts
    const { look, glaze, dressed } = yard;
    drawPerson(pen, { ...dressed(0), cut: 'coat', beard: 2, child: false, style: 6, hair: lerpColor(look.ink, look.pale, 0.86) }, posed({ hands: [[0.09, -0.6], [0.06, -0.74]], face: -0.5, neck: [0.03, -0.79], arms: [1, -1], nod: -0.1 }), { mood: 'sour', hat: (h) => h.blob(glaze.blue, [[-1.0, -0.4], [-1.25, -0.9], [-0.3, -1.3], [0.9, -1.1], [1.05, -0.5], [0, -0.66]]), held: [null, null] });
    const ox = 0.4;
    pen.box(yard.wood, ox - 0.13, -0.22, 0.26, 0.05, 0.01);
    for (const k of [-1, 1]) pen.limb(yard.wood, [[ox + k * 0.1, -0.18], [ox + k * 0.12, 0]], [0.014, 0.012]);
    for (const i of [0, 1, 2]) pen.at(ox + (i - 1) * 0.02, -0.24 - i * 0.03, 1, (p) => p.box(i % 2 ? glaze.paints[0] : glaze.white, -0.1, -0.02, 0.2, 0.03, 0.006, 0.01));
  } },
  { wide: 1.25, draw: (pen, yard) => { // Two of them carry the next row
    const { glaze, dressed } = yard;
    pen.at(-0.3, 0, 1, (p) => drawPerson(p, dressed(0), posed({ hands: [[0.1, -0.5], [0.16, -0.52]], face: 0.6, feet: [[-0.12, 0], [0.1, 0]], arms: [-1, -1] }), { mood: 'open' }));
    pen.at(0.32, 0, 0.96, (p) => drawPerson(p, dressed(1), posed({ hands: [[0.1, -0.52], [0.16, -0.54]], face: 0.5, feet: [[-0.1, 0], [0.12, 0]], arms: [-1, -1] }), { mood: 'smile' }), 0, true);
    pen.box(yard.wood, -0.2, -0.52, 0.42, 0.035, 0.01);
    pen.at(0.01, -0.7, 0.36, (p) => {
      p.box(yard.clay, -0.52, -0.52, 1.04, 1.04, 0.03, 0.04);
      drawTile(p, glaze, wrap(yard.tone, PICTURES.length), yard.tone, 0.5, 0);
    }, 0, false, 0.04);
  } },
];

// scheme-mode: semantic — white glaze with every colour of the palette, a quiet courtyard around it
export const patioTilePainters: PatternGenerator = {
  name: 'patio-tile-painters',
  displayName: 'Patio Tile Painters',
  description:
    'In the courtyard every painter paints one large tile and nobody has spoken about the whole: a fish goes on as a flower, a face gets four eyes, a cat leaves blue feet, one paints herself painting, and a donkey carries the kiln.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const pictures = getParam(options, paramDefs, 'tilePictures');
    const crowd = getParam(options, paramDefs, 'painters');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, firstTile, wallRoll] = rolls(forkRand(rand), 4);
    const order = mixed(SPOTS, forkRand(rand));
    const tileAt = forkPlaces(rand);
    const peopleAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.4, 88, 0.013);

    const white = look.single ? pale : lerpColor(pale, '#ffffff', 0.3);
    const colors = look.brights;
    const paints = (look.single ? [toned(look, colors[0], 0.42), toned(look, colors[0], 0.16), toned(look, colors[0], 0.62)] : colors.map((color) => toned(look, color, 0.42))).map((color) => distinct(white, [color, ink], 90));
    const bright = look.single ? paints : [...colors.map((color, i) => distinct(white, [toned(look, color, 0.6), paints[i]], 90)), distinct(white, [near(look, 45, 0.72), paints[0]], 80)];
    const blue = look.single ? toned(look, colors[0], 0.1) : near(look, 220, 0.24);
    const glaze: Glaze = { look, white, blue, paints: bright };
    const wallHue = look.single ? colors[0] : colors[Math.floor(wallRoll * colors.length)];
    const floor = lerpColor(toned(look, look.single ? wallHue : near(look, 20, 0.5), night ? 0.34 : 0.6), bg, 0.25);
    const grout = lerpColor(toned(look, wallHue, night ? 0.24 : 0.52), bg, 0.2);
    const wood = near(look, 32, 0.46);
    const clay = look.single ? toned(look, colors[0], 0.6) : lerpColor(near(look, 16, 0.5), pale, 0.1);
    const leaf = look.single ? toned(look, colors[0], 0.3) : near(look, 135, 0.42);
    const step = 0.47 * tileSize;
    const high = 3;
    const strip = 0.26;
    const down = step * high + strip + 0.1;
    const offY = 0.62 + (slideY - 0.5) * 0.5;
    const offX = slideX * step;
    const reach = halfX + 0.1;
    for (const row of repeats(offY, down, halfY)) {
      const base = offY + row * down;
      const top = base - step * high;
      pen.flat(grout, -reach, top - 0.1, reach * 2, step * high + 0.1);
      const firstRow = row * high;
      for (const col of repeats(offX, step, halfX)) for (let j = 0; j < high; j++) {
        const y = top + (j + 0.5) * step;
        if (y < -halfY - step || y > halfY + step) continue;
        const [, stateRoll, toneRoll, special] = rolls(tileAt(col, firstRow + j), 4);
        const serial = (c: number) => wrap(c * 5 + (firstRow + j) * 7 + Math.floor(firstTile * 16), 16);
        const kind = serial(col);
        const before = serial(col - 1) === 0;
        const busy = stateRoll < 0.25 + pictures * 0.75;
        const state = !busy ? -1 : stateRoll > 0.8 && special < 0.3 ? 0.95 : 0.5;
        const tone = Math.floor(toneRoll * 9);
        const own = before ? Math.floor(rolls(tileAt(col - 1, firstRow + j), 4)[2] * 9) : tone;
        pen.at(offX + (col + 0.5) * step, y, step, (p) => {
          // Without a picture most tiles still get a plain ornament
          if (!busy && special < 0.62) drawTile(p, glaze, special < 0.4 ? 9 : 6, 1, 0.5, 0);
          else drawTile(p, glaze, before ? -1 : kind, before ? own : tone, state, col + j);
        }, busy && kind === 9 && special < 0.4 ? Math.PI / 2 : 0, false, 0.03);
      }
      // Shade of an awning, and the coping of the wall
      pen.flat(lerpColor(grout, pale, night ? 0.2 : 0.5), -reach, top - 0.1, reach * 2, 0.075);
      pen.flat(lerpColor(grout, ink, 0.3), -reach, top - 0.03, reach * 2, 0.02);
      pen.flat(floor, -reach, base, reach * 2, strip + 0.02);
      pen.flat(withAlpha(ink, 0.22), -reach, base, reach * 2, 0.045);
      for (const i of repeats(offX, 0.34, halfX)) pen.line(lerpColor(floor, ink, 0.18), 0.012, [offX + i * 0.34, base + 0.045], [offX + i * 0.34 - 0.07, base + strip]);
      pen.line(lerpColor(floor, ink, 0.18), 0.012, [-reach, base + 0.13], [reach, base + 0.13]);

      const from = rolls(tileAt(row, 0, 5), 1)[0] * 3 + row * 4.1;
      for (const { item, x, index } of chain(order, from, halfX, 0.9)) {
        const own = rolls(peopleAt(index, row), 5);
        if (own[0] < crowd) {
          const yard: Yard = { look, glaze, wood, clay, leaf, tone: index, dressed: (k) => wearOf(look, peopleAt(index, row, k + 1), white, bright) };
          pen.disc(withAlpha(ink, 0.24), x, base + 0.15, item.wide * 0.36, 0.028);
          pen.at(x, base + 0.13, 1, (p) => item.draw(p, yard), 0, own[1] < 0.5);
        }
        // A pot plant between two of them
        const px = x + item.wide / 2;
        if (own[0] >= crowd || own[2] < 0.5) {
          for (const t of [-0.7, -0.35, 0, 0.35, 0.7]) sprig(pen, px + t * 0.06, base + 0.02, 0.34 - Math.abs(t) * 0.08, t, leaf, 7);
          pen.box(clay, px - 0.1, base + 0.0, 0.2, 0.17, [0.01, 0.01, 0.05, 0.05]);
          pen.box(clay, px - 0.115, base - 0.02, 0.23, 0.05, 0.01);
        }
      }
    }
    ctx.restore();
  },
};
