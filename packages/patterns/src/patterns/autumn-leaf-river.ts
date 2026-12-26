import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, hasWarmth, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'leafSize', label: 'Leaf Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'current', label: 'Current (calm to eddies)', min: 0.15, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'travellers', label: 'Travellers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.75 }),
];

type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const TAU = Math.PI * 2;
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
  cut: 'trousers' | 'skirt' | 'dress' | 'coat' | 'shorts';
  /** 0 plain, 1 stripes, 2 dots, 3 waistcoat, 4 one broad stripe, 5 checks, 6 zigzag */
  cloth: number;
  /** Width of the body, 1 is slim */
  wide: number;
  child: boolean;
  specs: boolean;
  /** Mittens or gloves */
  glove?: string;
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
    cloth: Math.floor(own[10] * 7),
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
  /** Where the knees are, for those who sit with crossed legs */
  knees?: readonly [Dot, Dot];
  /** Skirts and coats spread on the ground instead of hanging down */
  seated?: boolean;
}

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
  const { hip, neck, hands, feet, face, back = false, nod = 0, arms = [1, -1], legs = [-1, -1], knees, seated = false } = pose;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  /** A place on the torso: along the spine from neck (0) to hip (1), and across it */
  const on = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across * wide, neck[1] + uy * along - (ux / spine) * across * wide];
  const slim = 1 - Math.abs(face) * 0.3;
  const lean = Math.atan2(-ux, uy);
  const bare = cut === 'skirt' || cut === 'dress' || cut === 'shorts';
  const leg = (i: 0 | 1) => {
    const start = on(1, (i ? 1 : -1) * 0.036);
    const foot: Dot = [feet[i][0], feet[i][1] - 0.035];
    const knee = knees ? knees[i] : legs[i] ? elbow(start, foot, 0.225, 0.225, legs[i]) : between(start, foot, 0.5);
    pen.limb(bare ? skin : low, [start, knee, foot], bare ? [0.036, 0.031, 0.024] : [0.054, 0.046, 0.036]);
    if (cut === 'shorts') pen.limb(low, [start, between(start, knee, 0.8)], [0.056, 0.056]);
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
    pen.ball(wear.glove ?? skin, hand[0], hand[1], wear.glove ? 0.037 : 0.031);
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
  const hem = (cut === 'dress' ? 0.3 : cut === 'coat' ? 0.24 : cut === 'skirt' ? 0.22 : 0) * (seated ? 0.3 : 1);
  const flare = seated ? 0.2 : cut === 'coat' ? 0.105 : 0.16;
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
    if (cloth === 5) {
      for (const t of [0.25, 0.75]) pen.line(trim, 0.036, on(t, -0.13), on(t, 0.13));
      for (const x of [-0.045, 0.045]) pen.line(trim, 0.024, on(0, x), on(1.1, x));
    }
    if (cloth === 6) for (const t of [0.24, 0.6]) pen.line(trim, 0.024, ...[-3, -2, -1, 0, 1, 2, 3].map((k) => on(t + (k % 2 ? 0.14 : 0), k * 0.036)));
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

/** On the knees, turned to the right */
const KNEELS: Pose = { hip: [-0.08, -0.14], neck: [-0.02, -0.46], hands: [[0.12, -0.2], [0.15, -0.18]], feet: [[-0.16, 0.0], [-0.14, 0.01]], knees: [[0.14, -0.045], [0.15, -0.035]], face: 0.75, arms: [-1, -1], seated: true };

// ── Small animals. Side view, look right, feet at y = 0, about one unit tall ─────────

interface Critter {
  /** Colour of a garment */
  dress?: string;
  /** Where the paws are */
  hands?: readonly [Dot, Dot];
  held?: (pen: Pen) => void;
  hat?: (pen: Pen) => void;
  asleep?: boolean;
}

/** Stands on its hind legs */
function mouse(pen: Pen, fur: string, { dress, hands = [[0.22, -0.4], [0.3, -0.36]], held, hat, asleep }: Critter = {}) {
  const { look } = pen;
  const inner = lerpColor(fur, near(look, 350, 0.72), 0.6);
  pen.curve(inner, 0.035, [[-0.18, -0.06], [-0.42, -0.02], [-0.52, -0.2], [-0.68, -0.24]]);
  for (const x of [-0.08, 0.12]) pen.ball(inner, x + 0.04, -0.025, 0.1, 0.035);
  pen.limb(deep(look, fur, 0.2), [[0.02, -0.5], [0.13, -0.42], hands[0]], [0.05, 0.042, 0.034]);
  pen.blob(dress ?? fur, [[-0.24, -0.06], [-0.24, -0.3], [-0.12, -0.56], [0.1, -0.56], [0.2, -0.3], [0.2, -0.06], [0, -0.02]]);
  if (dress) pen.curve(light(look, dress, 0.6), 0.03, [[-0.23, -0.1], [0, -0.06], [0.19, -0.1]]);
  pen.ball(fur, -0.12, -0.86, 0.15, 0.16, -0.2);
  pen.ball(inner, -0.12, -0.86, 0.09, 0.1, -0.2, 0);
  pen.blob(fur, [[-0.16, -0.68], [-0.06, -0.82], [0.12, -0.8], [0.32, -0.66], [0.36, -0.59], [0.2, -0.54], [-0.06, -0.53]]);
  pen.ball(fur, 0.09, -0.87, 0.12, 0.14, 0.2);
  pen.ball(inner, 0.095, -0.865, 0.07, 0.085, 0.2, 0);
  pen.disc(near(look, 350, 0.5), 0.37, -0.61, 0.035);
  if (asleep) pen.arc(look.ink, 0.024, 0.17, -0.69, 0.035, 0.1 * Math.PI, 0.9 * Math.PI);
  else pen.disc(look.ink, 0.17, -0.68, 0.028, 0.034);
  for (const y of [-0.6, -0.56]) pen.line(look.ink, 0.01, [0.24, y - 0.01], [0.44, y + (y + 0.58) * 2]);
  held?.(pen);
  pen.limb(dress ? deep(look, dress, 0.12) : fur, [[-0.02, -0.48], [0.1, -0.36], hands[1]], [0.055, 0.045, 0.034]);
  pen.ball(inner, hands[1][0], hands[1][1], 0.04);
  hat?.(pen);
}

/** Creeps to the right with its house */
function snail(pen: Pen, body: string, shell: string, swirl: string) {
  const { look } = pen;
  pen.blob(body, [[-0.62, 0], [-0.36, -0.14], [0.2, -0.16], [0.32, -0.5], [0.5, -0.6], [0.6, -0.44], [0.5, 0]]);
  pen.ball(shell, -0.1, -0.46, 0.38, 0.38);
  pen.curve(swirl, 0.055, Array.from({ length: 17 }, (_, i) => polar(0.31 - i * 0.0175, i * 0.72 + 1, -0.1, -0.46)));
  for (const [x, dx] of [[0.44, 0], [0.54, 0.05]]) {
    pen.line(body, 0.05, [x, -0.56], [x + dx, -0.8]);
    pen.disc(look.ink, x + dx, -0.82, 0.042);
  }
  pen.arc(look.ink, 0.024, 0.5, -0.42, 0.06, 0.2, 2);
}

/** Walks upright on two of its six legs */
function beetle(pen: Pen, shell: string, dots: string, { hands = [[0.3, -0.5], [0.34, -0.44]], held, hat }: Critter = {}) {
  const { look } = pen;
  const leg = distinct(shell, [look.ink, look.pale], 70);
  for (const x of [-0.08, 0.1]) pen.line(leg, 0.045, [x, -0.2], [x + 0.03, -0.02], [x + 0.11, -0.01]);
  for (const [a, b] of [[[0.08, -0.52], hands[0]], [[0.1, -0.38], [0.28, -0.26]]] as const) pen.line(leg, 0.04, a, [mix(a[0], b[0], 0.6), Math.max(a[1], b[1]) + 0.05], b);
  pen.blob(light(look, shell, 0.5), [[0.0, -0.66], [0.17, -0.56], [0.2, -0.3], [0.06, -0.12], [-0.05, -0.2]]);
  pen.blob(shell, [[0.06, -0.7], [-0.16, -0.66], [-0.27, -0.38], [-0.18, -0.14], [0.04, -0.12], [0.08, -0.4]]);
  for (const [x, y, r] of [[-0.12, -0.54, 0.045], [-0.02, -0.4, 0.05], [-0.15, -0.3, 0.05], [-0.02, -0.22, 0.035]]) pen.disc(dots, x, y, r);
  pen.ball(leg, 0.09, -0.79, 0.14, 0.13);
  pen.disc(look.pale, 0.15, -0.81, 0.042);
  pen.disc(look.ink, 0.165, -0.81, 0.02);
  for (const dx of [0.03, 0.14]) pen.curve(leg, 0.026, [[0.08 + dx * 0.3, -0.9], [0.12 + dx, -1.03], [0.2 + dx, -1.02]]);
  held?.(pen);
  pen.line(leg, 0.045, [0.05, -0.5], [mix(0.05, hands[1][0], 0.5), hands[1][1] + 0.1], hands[1]);
  hat?.(pen);
}

function ant(pen: Pen, color: string, { hands = [[0.36, -0.36], [0.4, -0.3]], held, hat }: Critter = {}) {
  const { look } = pen;
  for (const [x, dx] of [[-0.02, -0.1], [0.06, 0.04]]) pen.line(color, 0.042, [x, -0.34], [x + dx, -0.2], [x + dx + 0.02, 0]);
  pen.ball(color, -0.26, -0.27, 0.23, 0.16, 0.35);
  pen.line(light(look, color, 0.4), 0.024, [-0.34, -0.4], [-0.24, -0.4]);
  pen.ball(color, 0.03, -0.42, 0.13, 0.12);
  for (const hand of hands) pen.line(color, 0.038, [0.06, -0.44], [mix(0.06, hand[0], 0.55), Math.max(-0.44, hand[1]) + 0.08], hand);
  pen.ball(color, 0.14, -0.68, 0.17, 0.155);
  pen.disc(look.pale, 0.21, -0.7, 0.05);
  pen.disc(look.ink, 0.225, -0.7, 0.024);
  pen.arc(look.pale, 0.02, 0.22, -0.64, 0.05, 0.3, 1.8);
  for (const dx of [0, 0.12]) pen.line(color, 0.028, [0.12 + dx * 0.4, -0.8], [0.18 + dx, -0.95], [0.3 + dx, -0.93]);
  held?.(pen);
  hat?.(pen);
}

/** Sits and looks at us a little from the side */
function frog(pen: Pen, skin: string, belly: string, { held, hat, asleep }: Critter = {}) {
  const { look } = pen;
  for (const s of [-1, 1]) {
    pen.blob(skin, [[s * 0.16, -0.34], [s * 0.42, -0.34], [s * 0.46, -0.12], [s * 0.3, -0.02], [s * 0.12, -0.06]]);
    pen.limb(skin, [[s * 0.24, -0.05], [s * 0.5, -0.02]], [0.05, 0.035]);
  }
  pen.blob(skin, [[-0.22, -0.06], [-0.26, -0.4], [-0.16, -0.6], [0.16, -0.6], [0.26, -0.4], [0.22, -0.06], [0, -0.01]]);
  pen.blob(belly, [[-0.14, -0.08], [-0.17, -0.34], [0, -0.48], [0.17, -0.34], [0.14, -0.08]], 0);
  for (const s of [-1, 1]) pen.limb(skin, [[s * 0.2, -0.42], [s * 0.26, -0.2], [s * 0.18, -0.03]], [0.055, 0.045, 0.045]);
  for (const s of [-1, 1]) {
    pen.ball(skin, s * 0.17, -0.88, 0.11, 0.11);
  }
  pen.blob(skin, [[-0.3, -0.66], [-0.2, -0.82], [0, -0.86], [0.2, -0.82], [0.3, -0.66], [0.2, -0.54], [0, -0.51], [-0.2, -0.54]]);
  for (const s of [-1, 1]) {
    if (asleep) pen.arc(look.ink, 0.026, s * 0.17, -0.9, 0.06, 0.1 * Math.PI, 0.9 * Math.PI);
    else {
      pen.disc(look.pale, s * 0.17, -0.89, 0.075);
      pen.disc(look.ink, s * 0.17 + 0.015, -0.885, 0.04);
    }
  }
  pen.curve(look.ink, 0.026, [[-0.2, -0.67], [-0.1, -0.62], [0.1, -0.62], [0.2, -0.67]]);
  held?.(pen);
  hat?.(pen);
}

/** Swims to the right, the water line is y = 0 */
function swimmingDuck(pen: Pen, body: string, head: string, hat?: (pen: Pen) => void) {
  const { look } = pen;
  const beak = near(look, 35, 0.62);
  pen.blob(body, [[-0.62, -0.34], [-0.44, -0.24], [-0.1, -0.34], [0.2, -0.32], [0.34, -0.14], [0.2, 0.04], [-0.2, 0.06], [-0.5, -0.02]]);
  pen.blob(deep(look, body, 0.25), [[-0.44, -0.18], [-0.16, -0.28], [0.08, -0.2], [0, -0.04], [-0.26, -0.03]]);
  pen.curve(light(look, body, 0.5), 0.024, [[-0.3, -0.12], [-0.14, -0.1], [0.0, -0.16]]);
  pen.limb(head, [[0.18, -0.2], [0.24, -0.46], [0.27, -0.56]], [0.13, 0.085, 0.09]);
  pen.line(look.pale, 0.045, [0.15, -0.38], [0.33, -0.36]);
  pen.ball(head, 0.29, -0.62, 0.155, 0.145);
  pen.blob(beak, [[0.42, -0.68], [0.6, -0.61], [0.62, -0.55], [0.42, -0.54]]);
  pen.disc(look.ink, 0.35, -0.66, 0.026);
  hat?.(pen);
}

/** Makes somebody a child: a large head and no grey hair */
const young = (look: Look, wear: Wear, change: Partial<Wear> = {}): Wear => {
  const hairs = look.hairs.slice(0, -1);
  return { ...wear, hair: distinct(wear.skin, [hairs[(wear.style * 3) % hairs.length], ...hairs], 55), child: true, beard: 0, specs: false, ...change };
};

type Tint = (hue: number, level: number) => string;

// ── Leaves. One unit long, the tip at y = -0.5, the stalk leaves at y = 0.4 ─────────

interface Leaf {
  /** Outline, clockwise from the tip */
  trace: (c: Ctx) => void;
  /** Veins: each a line of points, the first one is the thickest */
  veins: readonly (readonly Dot[])[];
}

/** Mirrors the right half of an outline to the left */
const both = (half: readonly Dot[]): Dot[] => [...half, ...half.slice().reverse().filter(([x]) => x !== 0).map(([x, y]): Dot => [-x, y])];
const sharp = (points: readonly Dot[]) => (c: Ctx) => {
  c.moveTo(...points[0]);
  for (const point of points.slice(1)) c.lineTo(...point);
  c.closePath();
};
const soft = (points: readonly Dot[]) => (c: Ctx) => traceSmooth(c, points);
const twins = (veins: readonly (readonly Dot[])[]) => veins.flatMap((vein) => [vein, vein.map(([x, y]): Dot => [-x, y])]);
const SPINE: readonly Dot[] = [[0, 0.4], [0, -0.42]];
/** Fine teeth along a smooth half outline */
const toothed = (half: readonly Dot[], teeth: number): Dot[] => {
  const spots = sampleLimb(half, [0], 8);
  const result: Dot[] = [];
  for (let i = 0; i <= teeth; i++) {
    const at = spots[Math.round((i / teeth) * (spots.length - 1))];
    result.push([at[0], at[1]]);
    if (i < teeth) {
      const next = spots[Math.min(spots.length - 1, Math.round(((i + 0.75) / teeth) * (spots.length - 1)))];
      result.push([next[0] * 1.1 + 0.012, next[1] - 0.012]);
    }
  }
  return result;
};

const LEAVES: Readonly<Record<string, Leaf>> = {
  maple: {
    trace: sharp(both([[0, -0.52], [0.055, -0.36], [0.13, -0.4], [0.115, -0.18], [0.3, -0.36], [0.31, -0.26], [0.47, -0.27], [0.42, -0.15], [0.52, -0.08], [0.3, 0.06], [0.33, 0.13], [0.13, 0.13], [0.03, 0.2], [0, 0.19]])),
    veins: [[[0, 0.45], [0, -0.4]], ...twins([[[0, 0.16], [0.38, -0.2]], [[0, 0.16], [0.24, 0.09]], [[0, -0.1], [0.08, -0.3]], [[0.19, -0.02], [0.36, -0.06]]])],
  },
  oak: {
    trace: soft(both([[0, -0.5], [0.12, -0.45], [0.1, -0.33], [0.24, -0.3], [0.23, -0.18], [0.13, -0.14], [0.3, -0.06], [0.28, 0.06], [0.13, 0.06], [0.22, 0.17], [0.17, 0.25], [0.06, 0.22], [0.03, 0.36]])),
    veins: [SPINE, ...twins([[[0, -0.2], [0.17, -0.26]], [[0, 0.04], [0.22, -0.02]], [[0, 0.22], [0.14, 0.18]], [[0, -0.36], [0.07, -0.43]]])],
  },
  ginkgo: {
    trace: (c) => {
      c.moveTo(0, 0.24);
      c.bezierCurveTo(0.1, 0.12, 0.4, 0.04, 0.5, -0.1);
      c.bezierCurveTo(0.44, -0.24, 0.34, -0.36, 0.22, -0.42);
      c.quadraticCurveTo(0.12, -0.46, 0.05, -0.42);
      c.lineTo(0, -0.12);
      c.lineTo(-0.05, -0.42);
      c.quadraticCurveTo(-0.12, -0.46, -0.22, -0.42);
      c.bezierCurveTo(-0.34, -0.36, -0.44, -0.24, -0.5, -0.1);
      c.bezierCurveTo(-0.4, 0.04, -0.1, 0.12, 0, 0.24);
      c.closePath();
    },
    veins: [[[0, 0.48], [0, 0.18]], ...twins([[[0.01, 0.18], [0.1, -0.37]], [[0.02, 0.18], [0.24, -0.33]], [[0.03, 0.17], [0.36, -0.22]], [[0.04, 0.16], [0.43, -0.09]]])],
  },
  birch: {
    trace: sharp(both(toothed([[0, -0.5], [0.09, -0.3], [0.22, -0.08], [0.31, 0.1], [0.22, 0.22], [0.02, 0.27]], 8))),
    veins: [SPINE, ...twins([[[0, 0.16], [0.24, 0.09]], [[0, 0.04], [0.21, -0.05]], [[0, -0.09], [0.14, -0.18]], [[0, -0.22], [0.08, -0.31]]])],
  },
  beech: {
    trace: soft(both([[0, -0.5], [0.14, -0.34], [0.24, -0.1], [0.22, 0.12], [0.1, 0.28], [0, 0.32]])),
    veins: [SPINE, ...twins([-0.3, -0.19, -0.08, 0.03, 0.14, 0.24].map((y): Dot[] => [[0, y], [0.2 - Math.abs(y + 0.02) * 0.32, y - 0.1]]))],
  },
  willow: {
    trace: soft(both([[0, -0.52], [0.055, -0.34], [0.085, -0.05], [0.07, 0.2], [0, 0.36]])),
    veins: [SPINE, ...twins([-0.3, -0.18, -0.06, 0.06, 0.18].map((y): Dot[] => [[0, y], [0.052, y - 0.07]]))],
  },
  chestnut: {
    trace: (c) => {
      for (const [a, long] of [[0, 0.62], [0.66, 0.56], [-0.66, 0.56], [1.3, 0.44], [-1.3, 0.44], [1.95, 0.28], [-1.95, 0.28]]) {
        const at = (x: number, y: number): Dot => [x * Math.cos(a) - y * Math.sin(a), 0.12 + x * Math.sin(a) + y * Math.cos(a)];
        traceSmooth(c, [at(0, 0), at(long * 0.1, -long * 0.35), at(long * 0.2, -long * 0.72), at(0, -long), at(-long * 0.2, -long * 0.72), at(-long * 0.1, -long * 0.35)]);
      }
    },
    veins: [[[0, 0.48], [0, -0.44]], ...twins([[[0, 0.12], [0.31, -0.27]], [[0, 0.12], [0.39, 0.02]], [[0, 0.12], [0.23, 0.2]]])],
  },
  rowan: {
    trace: (c) => {
      round(c, 0, -0.38, 0.055, 0.13, 0);
      for (const [i, y] of [-0.24, -0.1, 0.04, 0.18].entries()) for (const s of [-1, 1]) round(c, s * (0.13 - Math.abs(i - 1.4) * 0.008), y - 0.02, 0.135, 0.052, -s * 0.42);
    },
    veins: [SPINE, ...twins([-0.24, -0.1, 0.04, 0.18].map((y): Dot[] => [[0, y + 0.035], [0.21, y - 0.055]]))],
  },
  linden: {
    trace: sharp(both(toothed([[0, -0.5], [0.1, -0.33], [0.3, -0.14], [0.36, 0.06], [0.24, 0.24], [0.08, 0.24], [0, 0.16]], 9))),
    veins: [[[0, 0.46], [0, -0.42]], ...twins([[[0, 0.14], [0.27, 0.1]], [[0, 0.1], [0.27, -0.08]], [[0, -0.05], [0.18, -0.2]], [[0, -0.2], [0.09, -0.32]]])],
  },
  tulip: {
    trace: soft(both([[0, -0.36], [0.16, -0.43], [0.24, -0.4], [0.24, -0.26], [0.19, -0.14], [0.36, -0.12], [0.44, 0.02], [0.34, 0.16], [0.12, 0.22], [0, 0.2]])),
    veins: [[[0, 0.46], [0, -0.3]], ...twins([[[0, 0.12], [0.33, 0.02]], [[0, -0.06], [0.19, -0.32]], [[0.14, 0.08], [0.24, 0.14]]])],
  },
  aspen: {
    trace: sharp(both(toothed([[0, -0.44], [0.17, -0.34], [0.33, -0.12], [0.33, 0.08], [0.18, 0.22], [0, 0.23]], 7))),
    veins: [[[0, 0.48], [0, -0.36]], ...twins([[[0, 0.14], [0.26, 0.04]], [[0, 0.02], [0.24, -0.14]], [[0, -0.14], [0.13, -0.28]]])],
  },
};
const KINDS = Object.keys(LEAVES);

function round(c: Ctx, x: number, y: number, rx: number, ry: number, turn: number) {
  c.moveTo(...polar(rx, turn, x, y));
  c.ellipse(x, y, rx, ry, turn, 0, TAU);
}

interface Flood {
  look: Look;
  tint: Tint;
  /** Water from deep to bright */
  water: readonly string[];
  foam: string;
  /** Colours of the leaves */
  warm: readonly string[];
}

/** A leaf that floats: flattened by the view, with its shadow under water */
function floating(pen: Pen, flood: Flood, kind: string, x: number, y: number, size: number, turn: number, color: string, flat = 0.8) {
  const { ctx, look, pixel } = pen;
  const leaf = LEAVES[kind];
  const vein = distinct(color, [light(look, color, 0.6), deep(look, color, 0.6)], 60);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size, size * flat);
  ctx.save();
  ctx.translate(0.045, 0.09);
  ctx.rotate(turn);
  ctx.beginPath();
  leaf.trace(ctx);
  ctx.fillStyle = withAlpha(look.ink, 0.28);
  ctx.fill();
  ctx.restore();
  ctx.rotate(turn);
  const own = new Pen(ctx, look, pixel * size, 0.018);
  own.curve(deep(look, color, 0.5), 0.035, [[0, 0.15], [0.01, 0.36], [0.05, 0.54]]);
  own.form(color, leaf.trace);
  if (own.pixel > 26) {
    own.clip(leaf.trace, () => own.flat(deep(look, color, 0.16), 0, -0.6, 0.7, 1.2));
    for (const [i, line] of leaf.veins.entries()) if (i === 0 || own.pixel > 40) own.line(vein, i ? 0.013 : 0.022, ...line);
  }
  ctx.restore();
}

function rings(pen: Pen, color: string, x: number, y: number, r: number) {
  for (const [k, w] of [[1, 0.018], [1.28, 0.012]]) pen.stroke(color, w, (c) => c.ellipse(x, y, r * k, r * k * 0.4, 0, 0.25, Math.PI * 0.95));
  pen.stroke(color, 0.014, (c) => c.ellipse(x, y, r * 1.12, r * 0.45, 0, Math.PI * 1.15, Math.PI * 1.7));
}

interface Crew {
  pen: Pen;
  flood: Flood;
  /** Own colours: two garments and the leaf */
  a: string;
  b: string;
  leaf: string;
  turn: number;
}
const oar = (pen: Pen, color: string, from: Dot, to: Dot) => {
  pen.line(color, 0.022, from, to);
  const a = Math.atan2(to[1] - from[1], to[0] - from[0]);
  pen.ball(color, to[0] + Math.cos(a) * 0.05, to[1] + Math.sin(a) * 0.05, 0.075, 0.028, a);
};

/** Around the origin, about 0.45 units in every direction; the leaf is the boat */
const CREWS: readonly ((s: Crew) => void)[] = [
  ({ pen, flood, a, b, leaf, turn }) => { // Mouse at the helm
    const { look } = pen;
    floating(pen, flood, 'maple', 0, 0.08, 1.12, turn, leaf);
    pen.line(deep(look, leaf, 0.6), 0.025, [-0.16, 0.08], [-0.16, -0.62]);
    pen.poly(b, [[-0.15, -0.62], [0.1, -0.55], [-0.15, -0.44]]);
    pen.disc(look.pale, -0.09, -0.54, 0.03);
    pen.at(0.02, 0.1, 0.44, (p) => mouse(p, flood.tint(30, 0.45), {
      dress: a,
      hands: [[0.28, -0.44], [0.34, -0.36]],
      held: (q) => { // The wheel
        q.stroke(look.ink, 0.075, (c) => c.arc(0.46, -0.34, 0.17, 0, TAU));
        q.stroke(flood.tint(38, 0.66), 0.045, (c) => c.arc(0.46, -0.34, 0.17, 0, TAU));
        for (let i = 0; i < 4; i++) q.line(flood.tint(38, 0.66), 0.032, polar(0.25, i * 0.785, 0.46, -0.34), polar(-0.25, i * 0.785, 0.46, -0.34));
        q.line(look.ink, 0.045, [0.46, -0.08], [0.46, 0.04]);
      },
      hat: (q) => { q.box(look.pale, -0.12, -1.06, 0.28, 0.1, 0.03); q.box(look.ink, -0.1, -0.98, 0.32, 0.05, 0.02); },
    }));
  },
  ({ pen, flood, a, b, leaf }) => { // Beetles under a roof of oak
    const { look, } = pen;
    const log = flood.tint(26, 0.42);
    pen.disc(withAlpha(look.ink, 0.28), 0.05, 0.27, 0.56, 0.13);
    for (let i = 0; i < 4; i++) {
      const y = 0.06 + i * 0.062;
      pen.limb(i % 2 ? log : light(look, log, 0.18), [[-0.46 + i * 0.015, y], [0.46 + i * 0.015, y]], [0.04, 0.04]);
      pen.ball(light(look, log, 0.6), 0.47 + i * 0.015, y, 0.026, 0.038);
    }
    for (const x of [-0.28, 0.3]) pen.line(look.pale, 0.03, [x, 0.03], [x + 0.03, 0.28]);
    for (const x of [-0.32, 0.34]) pen.line(deep(look, log, 0.4), 0.03, [x, 0.06], [x * 0.94, -0.42]);
    pen.at(-0.18, 0.12, 0.34, (p) => beetle(p, a, look.pale));
    pen.at(0.18, 0.14, 0.3, (p) => beetle(p, b, look.ink), 0, true);
    for (const x of [-0.32, 0.34]) pen.line(deep(look, log, 0.4), 0.03, [x * 1.1, 0.2], [x * 1.04, -0.34]);
    pen.at(0, -0.42, 1, (p) => floating(p, flood, 'oak', 0, 0, 1.12, Math.PI / 2 + 0.06, leaf, 0.86));
  },
  ({ pen, flood, leaf }) => { // The duck and its new hat
    rings(pen, flood.foam, -0.04, 0.2, 0.44);
    pen.at(-0.02, 0.2, 0.78, (p) => swimmingDuck(p, flood.tint(35, 0.76), flood.tint(140, 0.42), (q) => floating(q, flood, 'linden', 0.25, -0.82, 0.62, 2.0, leaf, 0.9)));
  },
  ({ pen, flood, leaf, a }) => { // Two leaves that have grown fond of each other
    const { look } = pen;
    const other = distinct(leaf, flood.warm, 60);
    const face = (p: Pen, on: string, s: number) => {
      const line = distinct(on, [look.ink, look.pale], 70);
      for (const x of [-0.075, 0.075]) p.arc(line, 0.018, x, -0.02, 0.032, 0.1 * Math.PI, 0.9 * Math.PI);
      for (const x of [-0.13, 0.13]) p.disc(withAlpha(flood.tint(355, 0.5), 0.7), x, 0.04, 0.032, 0.022);
      p.arc(line, 0.016, s * 0.01, 0.03, 0.04, 0.2 * Math.PI, 0.8 * Math.PI);
    };
    pen.at(-0.2, -0.02, 1, (p) => { floating(p, flood, 'beech', 0, 0, 0.92, 0.3, leaf, 0.95); p.at(0, -0.02, 1, (q) => face(q, leaf, 1), 0.3); });
    pen.at(0.17, 0.02, 1, (p) => { floating(p, flood, 'aspen', 0, 0, 0.84, -0.3, other, 0.95); p.at(0, -0.04, 1, (q) => face(q, other, -1), -0.3); });
    pen.form(a, (c) => {
      c.moveTo(0.0, -0.36);
      c.bezierCurveTo(-0.13, -0.46, -0.07, -0.56, 0, -0.49);
      c.bezierCurveTo(0.07, -0.56, 0.13, -0.46, 0.0, -0.36);
      c.closePath();
    });
  },
  ({ pen, flood, leaf, turn }) => { // A frog with a parasol
    const { look } = pen;
    const skin = flood.tint(125, 0.55);
    floating(pen, flood, 'linden', 0, 0.1, 1.05, turn, leaf);
    pen.line(deep(look, leaf, 0.6), 0.026, [0.2, 0.12], [0.16, -0.42]);
    pen.at(-0.03, 0.17, 0.46, (p) => frog(p, skin, light(look, skin, 0.6), { asleep: true }));
    pen.at(0.13, -0.42, 1, (p) => floating(p, flood, 'ginkgo', 0, 0, 0.86, 0.12, flood.tint(48, 0.8), 0.7));
  },
  ({ pen, flood, a, b, leaf, turn }) => { // The snail travels with luggage
    const { look } = pen;
    floating(pen, flood, 'ginkgo', 0, 0.06, 1.12, turn, leaf);
    pen.at(-0.05, 0.12, 0.48, (p) => {
      snail(p, flood.tint(35, 0.78), a, look.pale);
      p.box(b, -0.36, -1.03, 0.46, 0.24, 0.04);
      p.arc(look.ink, 0.035, -0.13, -1.03, 0.08, Math.PI, TAU);
      for (const x of [-0.27, 0.01]) p.line(look.pale, 0.035, [x, -1.02], [x, -0.8]);
    });
  },
  ({ pen, flood, b, a }) => { // A racing eight, or as many as there are
    const { look } = pen;
    const hull = flood.tint(95, 0.6);
    pen.disc(withAlpha(look.ink, 0.28), 0.04, 0.22, 0.64, 0.1);
    pen.form(hull, (c) => {
      c.moveTo(-0.72, -0.1);
      c.quadraticCurveTo(-0.42, 0.24, 0, 0.23);
      c.quadraticCurveTo(0.42, 0.24, 0.76, -0.14);
      c.quadraticCurveTo(0.36, 0.05, 0, 0.05);
      c.quadraticCurveTo(-0.36, 0.05, -0.72, -0.1);
    });
    for (const x of [-0.36, -0.06, 0.24]) {
      oar(pen, look.pale, [x + 0.08, -0.05], [x - 0.12, 0.3]);
      pen.at(x, 0.06, 0.3, (p) => beetle(p, x === -0.06 ? b : flood.tint(4, 0.5), look.ink, { hands: [[0.3, -0.42], [0.3, -0.38]] }));
    }
    pen.at(0.52, 0.0, 0.24, (p) => ant(p, distinct(a, [look.ink], 0), { held: (q) => q.poly(look.pale, [[0.32, -0.62], [0.72, -0.8], [0.72, -0.44]]) }), 0, true);
    pen.curve(light(look, hull, 0.5), 0.02, [[-0.52, 0.06], [-0.2, 0.15], [0.2, 0.15], [0.54, 0.05]]);
  },
  ({ pen, flood, leaf, turn }) => { // A caterpillar has not thought this through
    const { look } = pen;
    floating(pen, flood, 'tulip', 0, 0.06, 1.12, turn, leaf);
    for (const [x, y, r] of [[0.24, 0.02, 0.09], [0.3, 0.13, 0.07], [-0.3, 0.12, 0.055]]) pen.disc(flood.water[1], x, y, r, r * 0.75);
    const green = flood.tint(110, 0.62);
    for (let i = 0; i < 6; i++) {
      const x = -0.24 + i * 0.08;
      pen.ball(i % 2 ? green : light(look, green, 0.35), x, 0.05 - Math.sin((i / 5) * Math.PI) * 0.11, 0.07, 0.075);
      for (const s of [0, 0.04]) pen.line(look.ink, 0.014, [x + s - 0.02, 0.115 - Math.sin((i / 5) * Math.PI) * 0.09], [x + s - 0.02, 0.14 - Math.sin((i / 5) * Math.PI) * 0.06]);
    }
    pen.ball(flood.tint(4, 0.52), 0.24, -0.03, 0.095, 0.09);
    for (const x of [0.22, 0.29]) { pen.disc(look.pale, x, -0.05, 0.024); pen.disc(look.ink, x + 0.006, -0.05, 0.012); }
    pen.disc(look.ink, 0.27, 0.012, 0.022, 0.016);
    for (const x of [0.2, 0.27]) { pen.line(look.ink, 0.013, [x, -0.11], [x + 0.02, -0.18]); pen.disc(look.ink, x + 0.02, -0.19, 0.015); }
  },
  ({ pen, flood, a, leaf, turn }) => { // Three ants and one spyglass
    const { look } = pen;
    const black = distinct(leaf, [look.ink, look.pale], 90);
    floating(pen, flood, 'chestnut', 0, 0.06, 1.2, turn, leaf);
    pen.at(-0.24, 0.13, 0.34, (p) => ant(p, black));
    pen.at(-0.02, 0.1, 0.36, (p) => ant(p, black, { hands: [[0.3, -0.5], [0.34, -0.44]] }));
    pen.at(0.2, 0.12, 0.42, (p) => ant(p, black, {
      hands: [[0.34, -0.68], [0.5, -0.72]],
      held: (q) => q.limb(flood.tint(45, 0.72), [[0.28, -0.7], [0.72, -0.78]], [0.04, 0.07]),
      hat: (q) => q.poly(a, [[-0.06, -0.8], [0.14, -1.08], [0.34, -0.8]]),
    }));
  },
  ({ pen, flood, leaf }) => { // The otter has found a blanket
    const { look } = pen;
    const fur = flood.tint(24, 0.38);
    rings(pen, flood.foam, 0, 0.12, 0.5);
    pen.limb(fur, [[-0.36, 0.06], [-0.52, 0.0], [-0.62, 0.05]], [0.05, 0.04, 0.015]);
    pen.blob(fur, [[-0.4, 0.06], [-0.3, -0.1], [0.05, -0.14], [0.3, -0.12], [0.36, 0.06], [0.1, 0.16], [-0.24, 0.15]]);
    for (const y of [-0.06, 0.05]) pen.ball(deep(look, fur, 0.3), -0.42, y - 0.03, 0.055, 0.035, 0.6);
    floating(pen, flood, 'birch', -0.1, -0.02, 0.8, 1.45, leaf, 0.86);
    pen.ball(fur, 0.35, -0.06, 0.145, 0.13);
    for (const [x, y] of [[0.3, -0.18], [0.45, -0.15]]) pen.ball(fur, x, y, 0.036, 0.036);
    pen.ball(light(look, fur, 0.65), 0.38, 0.0, 0.085, 0.06, 0, 0);
    pen.disc(look.ink, 0.39, -0.035, 0.026, 0.02);
    for (const x of [0.3, 0.42]) pen.arc(look.ink, 0.013, x, -0.085, 0.024, 0.1 * Math.PI, 0.9 * Math.PI);
    pen.limb(fur, [[0.18, -0.08], [0.1, -0.16], [0.02, -0.13]], [0.035, 0.03, 0.028]);
  },
  ({ pen, flood, a, leaf, turn }) => { // A squirrel saves the acorn first
    const { look } = pen;
    const fur = flood.tint(12, 0.42);
    floating(pen, flood, 'oak', 0, 0.1, 1.25, turn + 1.2, leaf);
    pen.at(-0.03, 0.14, 0.5, (p) => {
      p.limb(fur, [[-0.16, -0.08], [-0.44, -0.26], [-0.44, -0.66], [-0.62, -0.88]], [0.08, 0.15, 0.17, 0.09]);
      p.limb(light(look, fur, 0.35), [[-0.3, -0.24], [-0.42, -0.5], [-0.5, -0.76]], [0.03, 0.05, 0.03], 0);
      p.blob(fur, [[-0.22, -0.02], [-0.24, -0.3], [-0.06, -0.54], [0.12, -0.5], [0.2, -0.24], [0.16, -0.02]]);
      p.blob(light(look, fur, 0.7), [[0.0, -0.06], [0.04, -0.4], [0.14, -0.42], [0.16, -0.14]], 0);
      for (const x of [0.02, 0.12]) p.poly(fur, [[x - 0.05, -0.8], [x, -0.98], [x + 0.06, -0.8]]);
      p.blob(fur, [[-0.08, -0.6], [-0.02, -0.82], [0.18, -0.8], [0.34, -0.66], [0.26, -0.56], [0.04, -0.52]]);
      p.disc(look.ink, 0.17, -0.7, 0.03);
      p.disc(look.ink, 0.33, -0.66, 0.026);
      p.ball(flood.tint(38, 0.6), 0.36, -0.34, 0.13, 0.17);
      p.box(flood.tint(24, 0.34), 0.21, -0.55, 0.3, 0.12, 0.05);
      p.line(look.ink, 0.03, [0.36, -0.55], [0.38, -0.63]);
      p.limb(fur, [[0.04, -0.42], [0.16, -0.32], [0.27, -0.34]], [0.05, 0.04, 0.035]);
      p.limb(a, [[-0.06, -0.52], [0.06, -0.48], [0.18, -0.52]], [0.04, 0.045, 0.04]);
    });
  },
  ({ pen, flood, a, b }) => { // A pond skater on the short way
    const { look } = pen;
    for (const [x, y] of [[-0.42, 0.14], [0.4, 0.16], [-0.3, -0.14], [0.34, -0.1]]) {
      pen.stroke(flood.foam, 0.014, (c) => c.ellipse(x, y, 0.1, 0.04, 0, 0, TAU));
      pen.line(look.ink, 0.022, [x * 0.2, -0.12], [x * 0.7, y - 0.17], [x, y]);
    }
    pen.ball(b, -0.05, -0.13, 0.2, 0.075, -0.1);
    pen.ball(look.ink, 0.17, -0.17, 0.07, 0.065);
    pen.disc(look.pale, 0.2, -0.18, 0.02);
    pen.limb(a, [[0.09, -0.15], [-0.1, -0.26], [-0.3, -0.23], [-0.42, -0.3]], [0.032, 0.034, 0.032, 0.028]);
  },
];

// scheme-mode: semantic — cool foregrounds for the water, warm ones for the leaves
export const autumnLeafRiver: PatternGenerator = {
  name: 'autumn-leaf-river',
  displayName: 'Autumn Leaf River',
  description:
    'A river carries autumn leaves of many trees past roots and stones and turns them in its eddies. A mouse steers a maple leaf, beetles have a raft with an oak leaf roof, a duck wears a leaf as a hat and a boy lets a letter go.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const leafSize = getParam(options, paramDefs, 'leafSize');
    const current = getParam(options, paramDefs, 'current');
    const travellers = getParam(options, paramDefs, 'travellers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.262 * leafSize, 88);
    const tint: Tint = (hue, level) => near(look, hue, level);
    const [phase, crewCut, bankRoll, boyRoll, slope] = rolls(forkRand(rand), 5);
    const layoutRand = forkRand(rand);
    const bandAt = forkPlaces(rand);
    const bankAt = forkPlaces(rand);

    const blue = (level: number) => tint(202, level);
    const water = night ? [blue(0.22), blue(0.29), blue(0.36), blue(0.45)] : single ? [blue(0.24), blue(0.32), blue(0.4), blue(0.5)] : [blue(0.4), blue(0.47), blue(0.55), blue(0.66)];
    const flood: Flood = {
      look,
      tint,
      water,
      foam: lerpColor(water[3], pale, 0.62),
      warm: single ? [0.96, 0.84, 0.72, 0.9].map((level) => tint(30, level)) : [tint(4, 0.55), tint(45, 0.76), tint(26, 0.64), tint(14, 0.68), tint(48, 0.86), tint(100, 0.62), tint(340, 0.5)],
    };

    const frame = enterVisibleFrame(ctx, options);
    ctx.fillStyle = water[1];
    ctx.fillRect(-1, -1, frame.width + 2, frame.height + 2);
    ctx.translate(frame.width / 2, frame.height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [frame.width / 2 / unit, frame.height / 2 / unit];
    const bank = Math.min(0.42, halfY * 0.26);

    const every = 6.6;
    const boys = halfY < 1.1 ? [] : Array.from({ length: Math.ceil((halfX * 2) / every) + 3 }, (_, i) => (i - Math.ceil(halfX / every) - 1 + 0.2 + boyRoll * 0.6) * every);

    const items = tossLayout(layoutRand, {
      width: frame.width,
      height: frame.height,
      granularity: Math.min(frame.width, frame.height) / unit,
      tiers: [{ radius: 0.84, jitter: 0.04, fill: 0.72 }, { radius: 0.5, jitter: 0.03 }, { radius: 0.27, jitter: 0.12, fill: 0.95 }, { radius: 0.13, jitter: 0.25, fill: 0.8 }],
      gap: 0.0,
      accept: (x, y, r) => !(r > unit * 0.2 && boys.some((boy) => Math.hypot((x - frame.width / 2) / unit - boy - 0.3, (y - frame.height) / unit + 0.55) < 0.75 + r / unit)) && Math.abs(y - frame.height / 2) / unit + r / unit < halfY - bank + 0.14 + (r / unit > 0.5 ? 0 : 0.1),
    }).map((item) => ({ ...item, x: (item.x - frame.width / 2) / unit, y: (item.y - frame.height / 2) / unit, r: item.r / unit }));
    const eddies = items.filter((item) => item.tier === 0);

    // ── Bands of water that part around the eddies
    const swell = 0.35 + current * 0.65;
    const flowAt = (x: number, y0: number): number => {
      let y = y0 + (0.13 * Math.sin(x * 1.05 + phase * TAU + y0 * 0.5) + 0.055 * Math.sin(x * 2.6 + y0 * 1.3 + phase * 11)) * swell + (slope - 0.5) * 0.12 * x;
      for (const eddy of eddies) {
        const dx = (x - eddy.x) / (eddy.r * 1.05);
        if (Math.abs(dx) > 2.6) continue;
        const dy = y0 - (eddy.y - (slope - 0.5) * 0.12 * eddy.x);
        const push = Math.exp(-dx * dx) * eddy.r * 0.74 * Math.exp(-Math.abs(dy) / 0.62);
        y += dy < 0 ? -push : push;
      }
      return y;
    };
    const spacing = 0.13;
    const stepX = Math.max(0.09, 7 / unit);
    const lines = Math.ceil((halfY + 1.2) / spacing);
    const columns = Math.ceil((halfX + 0.2) / stepX);
    let above: Dot[] = [];
    for (let k = -lines; k <= lines; k++) {
      const row: Dot[] = [];
      for (let i = -columns; i <= columns; i++) row.push([i * stepX, flowAt(i * stepX, k * spacing)]);
      if (above.length) {
        const [toneRoll, lineRoll] = rolls(bandAt(k), 2);
        const color = water[(wrapIndex(k, 2) * 2 + (toneRoll < 0.35 ? 1 : 0)) % 4];
        const last = above;
        pen.form(color, (c) => {
          for (const point of last) c.lineTo(...point);
          for (let i = row.length - 1; i >= 0; i--) c.lineTo(row[i][0], row[i][1] + 0.01);
          c.closePath();
        }, 0);
        if (lineRoll < 0.3) pen.stroke(flood.foam, 0.012 + lineRoll * 0.05, (c) => {
          for (const [i, point] of last.entries()) if (Math.sin(i * stepX * 1.6 + lineRoll * 40) > -0.2) c.lineTo(...point);
          else if (last[i + 1]) c.moveTo(...last[i + 1]);
        });
      }
      above = row;
    }
    // Spirals inside the eddies
    for (const eddy of eddies) {
      if (Math.abs(eddy.x) > halfX + 2.4) continue;
      const level = eddy.y - (slope - 0.5) * 0.12 * eddy.x;
      const eye = (inset: number) => (c: Ctx) => {
        for (const side of [-1, 1]) for (let i = 0; i <= 28; i++) {
          const t = i / 14 - 1;
          const x = eddy.x + side * t * (2.1 - inset) * eddy.r;
          const [up, down] = [flowAt(x, level - 0.001), flowAt(x, level + 0.001)];
          c.lineTo(x, (up + down) / 2 + ((side * (down - up)) / 2) * (1 - inset) * (1 - Math.abs(t) ** 3));
        }
        c.closePath();
      };
      pen.form(water[1], eye(0), 0.02, flood.foam);
      pen.form(water[2], eye(0.13), 0);
      pen.form(water[0], eye(0.24), 0);
      const [rx, ry] = [eddy.r * 0.98, eddy.r * 0.72];
      const spin = eddy.rotation;
      const arms = 3;
      pen.clip((c) => c.ellipse(eddy.x, eddy.y, rx, ry, 0, 0, TAU), () => {
        pen.disc(water[0], eddy.x, eddy.y, rx, ry);
        for (let arm = 0; arm < arms * 2; arm++) {
          const turnAt = (t: number, offset: number): Dot => {
            const a = spin + ((arm + offset) / (arms * 2)) * TAU + t * (1.6 + current * 3.4);
            const r = (1.02 - t) ** 0.9;
            return [eddy.x + Math.cos(a) * rx * r, eddy.y + Math.sin(a) * ry * r];
          };
          if (arm % 2) continue;
          pen.form(water[arm === 0 ? 3 : 2], (c) => {
            for (let i = 0; i <= 26; i++) c.lineTo(...turnAt(i / 26, 0));
            for (let i = 26; i >= 0; i--) c.lineTo(...turnAt(i / 26, 0.92));
            c.closePath();
          }, 0);
          pen.stroke(flood.foam, 0.016, (c) => {
            for (let i = 0; i <= 22; i++) c.lineTo(...turnAt(i / 26, 0));
          });
        }
        pen.disc(water[0], eddy.x, eddy.y, rx * 0.12, ry * 0.12);
      });
    }

    // ── Everything that floats
    const boats = items.filter((item) => item.tier === 1).sort((a, b) => Math.hypot(a.x, a.y * 1.4) - Math.hypot(b.x, b.y * 1.4));
    const eddyRank = [...eddies].sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y));
    const crewOf = (rank: number) => CREWS[(rank * 5 + Math.floor(crewCut * CREWS.length)) % CREWS.length];
    const afloat: { y: number; draw: () => void }[] = [];
    for (const item of items) {
      const { x, y, r, tier, rotation } = item;
      if (Math.abs(x) > halfX + r * 1.4 || Math.abs(y) > halfY + r) continue;
      const own = forkRand(item.rand);
      const [kindRoll, colorRoll, crewRoll, wobble, dressA, dressB] = rolls(own, 6);
      const dye = (at: number) => flood.warm[Math.floor(at * 997) % flood.warm.length];
      const crew = (rank: number, cx: number, cy: number, size: number) => {
        const leaf = dye(colorRoll);
        const dress = (roll: number) => distinct(leaf, [tint(roll * 360, 0.46), tint(roll * 360 + 150, 0.4), tint(4, 0.5), tint(215, 0.4), pale], 70);
        afloat.push({ y: cy + 0.2, draw: () => pen.at(cx, cy, size, (p) => crewOf(rank)({ pen: p, flood, a: dress(dressA), b: dress(dressB), leaf, turn: (wobble - 0.5) * 2.4 }), Math.sin(rotation) * 0.07, crewRoll * 7 % 1 < 0.5) });
      };
      if (tier === 0) {
        // A ring of leaves goes round, and somebody sits in the middle
        const ring = 7;
        for (let i = 0; i < ring; i++) {
          const [kind, color, size, off] = rolls(own, 4);
          const a = rotation + (i / ring) * TAU + off * 0.35;
          const [lx, ly] = [x + Math.cos(a) * r * 0.84, y + Math.sin(a) * r * 0.62];
          afloat.push({ y: ly, draw: () => floating(pen, flood, pick(KINDS, kind), lx, ly, 0.42 + size * 0.2, a + Math.PI / 2 + (off - 0.5), dye(color)) });
        }
        if (crewRoll < travellers * 1.1) crew(eddyRank.indexOf(item) + 5, x, y - 0.02, 0.86);
        else afloat.push({ y, draw: () => floating(pen, flood, pick(KINDS, kindRoll), x, y, 0.8, rotation, dye(colorRoll)) });
      } else if (tier === 1) {
        if (crewRoll < travellers) crew(boats.indexOf(item), x, y, 1);
        else afloat.push({ y, draw: () => floating(pen, flood, pick(KINDS, kindRoll), x, y, 0.98, rotation, dye(colorRoll)) });
      } else {
        const size = tier === 2 ? r * 2.05 : r * 2.1;
        if (size * unit < 9) continue;
        afloat.push({ y, draw: () => floating(pen, flood, pick(KINDS, kindRoll), x, y, size, rotation, dye(colorRoll)) });
      }
    }
    afloat.sort((a, b) => a.y - b.y).forEach(({ draw }) => draw());

    // ── The banks
    const soil = single ? tint(30, 0.66) : night ? tint(24, 0.24) : tint(30, 0.36);
    const grass = single ? tint(120, 0.82) : night ? tint(120, 0.36) : tint(120, 0.44);
    const stone = night ? lerpColor(tint(215, 0.4), ink, 0.25) : lerpColor(tint(215, 0.62), pale, 0.25);
    for (const side of [-1, 1]) {
      const edge = (x: number) => side * (halfY - bank * (0.72 + 0.2 * Math.sin(x * 1.7 + bankRoll * 9 + side) + 0.1 * Math.sin(x * 4.1 + side * 2)));
      const strip = (color: string, inset: number, rim: number) => pen.form(color, (c) => {
        c.moveTo(-halfX - 0.3, side * (halfY + 0.4));
        for (let x = -halfX - 0.3; x <= halfX + 0.36; x += 0.12) c.lineTo(x, edge(x) + side * inset);
        c.lineTo(halfX + 0.3, side * (halfY + 0.4));
        c.closePath();
      }, rim);
      strip(withAlpha(ink, 0.25), side < 0 ? -0.12 : -0.05, 0);
      strip(soil, 0, 0.014);
      strip(grass, 0.1, 0.012);
      const stepB = 0.34;
      for (let i = Math.floor(-halfX / stepB) - 1; i <= halfX / stepB + 1; i++) {
        const [kind, dx, size, hue] = rolls(bankAt(i, side), 4);
        const x = (i + dx * 0.7) * stepB;
        const y = edge(x);
        if (kind < 0.36) { // Stones
          const r = 0.08 + size * 0.1;
          pen.blob(hue < 0.5 ? stone : light(look, stone, 0.3), [[x - r, y + r * 0.35], [x - r * 0.7, y - r * 0.5], [x + r * 0.2, y - r * 0.7], [x + r, y - r * 0.1], [x + r * 0.8, y + r * 0.5], [x - r * 0.2, y + r * 0.6]]);
          pen.curve(light(look, stone, 0.6), 0.016, [[x - r * 0.55, y - r * 0.2], [x - r * 0.1, y - r * 0.42], [x + r * 0.3, y - r * 0.35]]);
        } else if (kind < 0.56 && side < 0) { // The foot of a tree, with its toes in the water
          const bark = light(look, soil, 0.12);
          for (const [ex, ey, w] of [[0.5, 0.05, 0.035], [-0.46, 0.08, 0.035], [0.27, 0.2, 0.045], [-0.2, 0.24, 0.045]]) {
            pen.limb(bark, [[x + ex * 0.24, y - 0.1], [x + ex * 0.5, y + 0.03], [x + ex * (0.66 + size * 0.1), y + ey * 0.7], [x + ex * (0.98 + size * 0.2), y + ey]], [w * 1.7, w * 1.2, w * 0.8, 0.008]);
          }
          pen.form(bark, (c) => {
            c.moveTo(x - 0.17, y - 0.7);
            c.bezierCurveTo(x - 0.13, y - 0.25, x - 0.16, y - 0.1, x - 0.26, y + 0.02);
            c.quadraticCurveTo(x, y + 0.13, x + 0.28, y + 0.02);
            c.bezierCurveTo(x + 0.17, y - 0.1, x + 0.14, y - 0.25, x + 0.17, y - 0.7);
            c.closePath();
          });
          for (const s of [-0.07, 0.04]) pen.curve(deep(look, bark, 0.4), 0.016, [[x + s, y - 0.6], [x + s * 1.3, y - 0.2], [x + s * 2, y - 0.02]]);
        } else if (kind < 0.8) { // Grass
          for (let k = -2; k <= 2; k++) pen.limb(k % 2 ? grass : light(look, grass, 0.3), [[x + k * 0.03, y + 0.06], [x + k * 0.045, y - 0.08], [x + k * 0.08 + 0.02, y - 0.15 - size * 0.08]], [0.016, 0.014, 0.003], 0.006);
        } else { // Toadstools
          pen.box(pale, x - 0.018, y - 0.07, 0.036, 0.1, 0.01);
          pen.form(tint(hue < 0.5 ? 4 : 30, 0.52), (c) => { c.moveTo(x - 0.085, y - 0.06); c.quadraticCurveTo(x, y - 0.21, x + 0.085, y - 0.06); c.closePath(); });
          for (const s of [-0.035, 0.03]) pen.disc(pale, x + s, y - 0.095 - (s > 0 ? 0.02 : 0), 0.013);
        }
      }
    }

    // Leaves that have not left yet
    for (const side of [-1, 1]) for (let i = Math.floor(-halfX / 0.3); i <= halfX / 0.3; i++) {
      const [show, dx, dy, kind, color] = rolls(bankAt(i, side * 7), 5);
      if (show > 0.75 || unit < 60) continue;
      floating(pen, flood, pick(KINDS, kind), (i + dx) * 0.3, side * (halfY - bank * 0.42 * dy), 0.17 + show * 0.08, dx * 40, flood.warm[Math.floor(color * 997) % flood.warm.length]);
    }

    // ── The boy and his letter, on the near bank
    const people = forkRand(layoutRand);
    for (const x of boys) {
      const own = forkRand(people);
      if (Math.abs(x) > halfX + 0.8) continue;
      const wear = wearOf(look, own, grass);
      const y = halfY - bank * 0.42;
      pen.at(x, y, 1.12, (p) => {
        drawPerson(p, young(look, wear, { cut: 'trousers', style: 0, cloth: 1 }), { ...KNEELS, neck: [0.06, -0.43], hands: [[0.2, -0.28], [0.33, -0.2]], nod: 0.12 }, { mood: 'smile' });
      });
      pen.at(x + 0.66, y - 0.32, 1, (p) => { // A folded letter with a seal
        rings(p, flood.foam, 0, 0.06, 0.24);
        p.poly(pale, [[-0.24, -0.02], [-0.12, 0.1], [0.12, 0.1], [0.24, -0.02], [0.08, -0.01], [0, -0.17], [-0.08, -0.01]]);
        p.line(deep(look, pale, 0.4), 0.012, [0, -0.17], [0, 0.03]);
        p.line(deep(look, pale, 0.4), 0.012, [-0.24, -0.02], [0, 0.03], [0.24, -0.02]);
        p.ball(tint(4, 0.5), 0.0, 0.055, 0.026);
      }, -0.06);
    }
    ctx.restore();
  },
};
