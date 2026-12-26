import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fenceSize', label: 'Fence Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dogs', label: 'Dogs', min: 0.5, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'garden', label: 'Garden', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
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

/** Runs to the right */
const RUN: Pose = { hip: [-0.02, -0.46], neck: [0.09, -0.76], hands: [[-0.17, -0.52], [0.31, -0.6]], feet: [[-0.3, -0.16], [0.2, -0.02]], face: 0.8, arms: [-1, 1], legs: [-1, -1] };

type Tint = (hue: number, level: number) => string;

const BOARD = 0.31;
const STEP = 0.44;
const HIGH = 1.2;
const FOOT = -0.09;

type Ears = 'flop' | 'prick' | 'bat' | 'long' | 'button';
interface Breed {
  fur: string;
  /** Muzzle, chest and marks */
  second: string;
  ear: string;
  ears: Ears;
  /** Widths of the skull and the muzzle */
  skull: number;
  jaw: number;
  marks?: 'blaze' | 'mask' | 'spots' | 'patch' | 'stripes';
  hair?: 'curls' | 'fringe' | 'beard';
  /** Knitted or woven coat */
  coat: string;
  trim: string;
  weave: number;
}

/** Ten kinds that live in the street */
function breeds(look: Look, tint: Tint): Breed[] {
  const { ink, pale, night } = look;
  const [dark, brown, gold, grey, red] = [night ? lerpColor(ink, pale, 0.2) : ink, tint(22, 0.36), tint(36, 0.62), lerpColor(pale, ink, 0.4), tint(20, 0.52)];
  const wear = (a: number, b: string, weave: number) => ({ coat: tint(a, 0.5), trim: b, weave });
  return [
    { fur: gold, second: pale, ear: brown, ears: 'flop', skull: 0.96, jaw: 0.5, marks: 'blaze', ...wear(4, pale, 0) },
    { fur: grey, second: light(look, grey, 0.5), ear: deep(look, grey, 0.3), ears: 'button', skull: 0.9, jaw: 0.56, hair: 'beard', ...wear(210, tint(45, 0.75), 2) },
    { fur: tint(345, 0.7), second: light(look, tint(345, 0.75), 0.5), ear: tint(345, 0.62), ears: 'long', skull: 0.8, jaw: 0.36, hair: 'curls', ...wear(290, pale, 1) },
    { fur: tint(32, 0.7), second: pale, ear: brown, ears: 'button', skull: 1.18, jaw: 0.78, marks: 'patch', ...wear(140, pale, 0) },
    { fur: red, second: tint(34, 0.7), ear: deep(look, red, 0.3), ears: 'long', skull: 0.84, jaw: 0.42, ...wear(45, tint(4, 0.5), 0) },
    { fur: pale, second: pale, ear: dark, ears: 'flop', skull: 0.92, jaw: 0.46, marks: 'spots', ...wear(4, pale, 1) },
    { fur: light(look, grey, 0.35), second: pale, ear: grey, ears: 'flop', skull: 1.1, jaw: 0.5, hair: 'fringe', ...wear(200, pale, 0) },
    { fur: tint(36, 0.7), second: dark, ear: dark, ears: 'button', skull: 1.08, jaw: 0.6, marks: 'mask', ...wear(330, pale, 2) },
    { fur: dark, second: pale, ear: dark, ears: 'prick', skull: 0.96, jaw: 0.44, marks: 'blaze', ...wear(45, tint(210, 0.4), 1) },
    { fur: tint(26, 0.56), second: pale, ear: tint(26, 0.5), ears: 'bat', skull: 0.92, jaw: 0.44, marks: 'blaze', ...wear(210, pale, 0) },
    { fur: tint(30, 0.46), second: tint(30, 0.6), ear: brown, ears: 'button', skull: 0.76, jaw: 0.34, marks: 'stripes', ...wear(140, tint(45, 0.75), 2) },
  ];
}

const earShapes: Record<Ears, readonly Dot[]> = {
  flop: [[0.5, -0.86], [0.98, -0.7], [1.36, 0.1], [1.2, 0.56], [0.92, 0.36], [0.76, -0.3]],
  long: [[0.52, -0.74], [0.94, -0.6], [1.36, 0.4], [1.26, 1.1], [0.88, 1.06], [0.72, 0.2]],
  button: [[0.4, -0.92], [0.86, -0.98], [1.12, -0.44], [1.0, -0.12], [0.78, -0.42]],
  prick: [[0.2, -0.8], [0.72, -1.66], [0.98, -0.4]],
  bat: [[0.16, -0.78], [0.62, -1.9], [1.1, -1.6], [1.0, -0.32]],
};

/** Outline of a head from the front, a little larger than the head, for a hole in a fence */
const headHole = (c: Ctx, breed: Breed, more: number) => {
  const w = breed.skull + more;
  c.ellipse(0, 0.06, w, 1.02 + more, 0, 0, TAU);
  for (const s of [-1, 1]) {
    const dots = earShapes[breed.ears].map(([x, y]): Dot => [s * (x * breed.skull + (x > 0.7 ? more : 0)), y + (y > 0 ? more : -more)]);
    c.moveTo(...dots[0]);
    for (const dot of dots.slice(1)) c.lineTo(...dot);
    c.closePath();
  }
};

type DogMood = 'glad' | 'calm' | 'closed' | 'sour' | 'sniffs';

/** From the front; the skull has a radius of one */
function dogHead(p: Pen, breed: Breed, mood: DogMood = 'glad', peek = 0) {
  const { look } = p;
  const { fur, second, ear, ears, skull, jaw, marks, hair } = breed;
  const line = look.ink;
  const pair = (draw: (s: number) => void) => { draw(-1); draw(1); };
  const oneEar = (s: number) => {
    const dots = earShapes[ears].map(([x, y]): Dot => [s * x * skull, y]);
    if (ears === 'prick' || ears === 'bat') {
      p.poly(ear, dots);
      p.poly(light(look, near(look, 345, 0.7), 0.2), dots.map(([x, y]): Dot => [mix(x, s * 0.62 * skull, 0.42), mix(y, -0.92, 0.42)]), 0);
    } else if (hair === 'curls') for (const [x, y, r] of [[0.92, -0.3, 0.34], [1.08, 0.12, 0.38], [1.1, 0.6, 0.42]]) p.ball(ear, s * x, y, r);
    else p.blob(ear, dots);
  };
  if (ears !== 'button') pair(oneEar);
  const skullPath = (c: Ctx) => {
    c.moveTo(0, -0.98);
    c.bezierCurveTo(skull * 1.1, -1.0, skull * 1.24, 0.1, Math.max(jaw * 1.2, skull * 0.8), 0.66);
    c.bezierCurveTo(jaw, 1.12, -jaw, 1.12, -Math.max(jaw * 1.2, skull * 0.8), 0.66);
    c.bezierCurveTo(-skull * 1.24, 0.1, -skull * 1.1, -1.0, 0, -0.98);
  };
  p.form(fur, skullPath);
  p.clip(skullPath, () => {
    if (marks === 'blaze') p.poly(second, [[-0.1, -1.1], [0.1, -1.1], [0.2, -0.2], [0.66, 0.4], [-0.66, 0.4], [-0.2, -0.2]], 0);
    if (marks === 'patch') p.disc(breed.ear, -0.46, -0.24, 0.42, 0.5);
    if (marks === 'mask') p.disc(second, 0, 0.34, 0.86, 0.62);
    if (marks === 'spots') for (const [x, y, r] of [[-0.6, -0.5, 0.17], [0.2, -0.72, 0.15], [0.64, -0.2, 0.13], [-0.7, 0.24, 0.12], [0.6, 0.5, 0.12], [-0.12, -0.36, 0.09]]) p.disc(look.ink, x, y, r);
    if (marks === 'stripes') for (const y of [-0.8, -0.56, -0.32]) p.curve(breed.ear, 0.09, [[-0.4, y - 0.1], [0, y + 0.08], [0.4, y - 0.1]]);
  });
  if (ears === 'button') pair(oneEar);
  if (hair === 'curls') for (const [x, y, r] of [[-0.44, -0.86, 0.36], [0.44, -0.86, 0.36], [0, -1.12, 0.44], [0, -0.74, 0.34]]) p.ball(fur, x, y, r);
  if (hair === 'beard') p.poly(second, [[-0.6, 0.24], [0.6, 0.24], [0.66, 0.9], [0.4, 0.86], [0.26, 1.2], [0, 0.96], [-0.26, 1.2], [-0.4, 0.86], [-0.66, 0.9]]);
  p.ball(marks === 'mask' ? light(look, second, 0.18) : second, 0, 0.5, jaw, 0.38, 0, p.rim * 0.7);
  const eyes = Math.max(0.3, skull * 0.42);
  const dim = lightness(marks === 'mask' ? second : fur) < 0.34;
  const eye = dim ? look.pale : line;
  if (hair !== 'fringe') pair((s) => {
    if (mood === 'closed') p.arc(eye, 0.09, s * eyes, -0.12, 0.17, 0.1 * Math.PI, 0.9 * Math.PI);
    else {
      if (dim) p.disc(look.pale, s * eyes, -0.08, 0.17, 0.19);
      p.disc(line, s * eyes + peek * 0.07, -0.08, 0.12, 0.145);
      if (!dim) p.disc(look.pale, s * eyes + 0.04 + peek * 0.05, -0.13, 0.04);
    }
    if (mood === 'sour') p.line(eye, 0.09, [s * (eyes - 0.2), -0.24], [s * (eyes + 0.18), -0.38]);
  });
  else p.poly(fur, [[-0.86, -0.72], [-0.3, -1.02], [0.3, -1.02], [0.86, -0.72], [0.82, 0.14], [0.62, 0.04], [0.46, 0.26], [0.24, 0.08], [0.02, 0.3], [-0.2, 0.08], [-0.42, 0.26], [-0.6, 0.04], [-0.82, 0.14]]);
  p.ball(lightness(second) < 0.34 && !look.night ? look.ink : line, 0, 0.3, 0.2, 0.15);
  p.disc(look.pale, -0.06, 0.25, 0.05, 0.035);
  const mouth = lightness(second) < 0.34 ? look.pale : line;
  if (mood === 'glad') p.form(near(look, 4, 0.58), (c) => { c.moveTo(-0.13, 0.68); c.lineTo(-0.13, 0.92); c.bezierCurveTo(-0.13, 1.12, 0.17, 1.12, 0.17, 0.92); c.lineTo(0.17, 0.66); c.closePath(); });
  if (mood === 'sour') p.arc(mouth, 0.07, 0, 0.88, 0.22, 1.2 * Math.PI, 1.8 * Math.PI);
  else pair((s) => p.arc(mouth, 0.07, s * 0.16, 0.56, 0.17, 0.02 * Math.PI, 0.94 * Math.PI));
}

const paw = (p: Pen, color: string, x: number, y: number, size = 1) => {
  p.ball(color, x, y, 0.085 * size, 0.07 * size);
  for (const k of [-0.03, 0.025]) p.line(p.look.ink, 0.012, [x + k * size, y + 0.01], [x + k * size, y + 0.055 * size]);
};

/** Fills a shape with the coat of a breed: stripes, dots or checks. `s` is the size of the figure. */
const weave = (p: Pen, breed: Breed, trace: (c: Ctx) => void, box: readonly [number, number, number, number], s = 0.13) => {
  p.form(breed.coat, trace);
  p.clip(trace, () => {
    const [x0, y0, x1, y1] = box;
    if (breed.weave === 0) for (let y = y0; y < y1; y += s * 1.7) p.flat(breed.trim, x0, y, x1 - x0, s * 0.75);
    if (breed.weave === 1) for (let y = y0, i = 0; y < y1; y += s, i++) for (let x = x0 + (i % 2) * s * 0.7; x < x1; x += s * 1.4) p.disc(breed.trim, x, y, s * 0.27);
    if (breed.weave === 2) {
      for (let y = y0; y < y1; y += s * 1.9) p.flat(withAlpha(breed.trim, 0.65), x0, y, x1 - x0, s * 0.6);
      for (let x = x0; x < x1; x += s * 1.9) p.flat(withAlpha(breed.trim, 0.65), x, y0, s * 0.6, y1 - y0);
    }
  });
};

/** Sits or stands behind the boards, seen from the front; the ground is 0 and the neck is at `top` */
const behind = (p: Pen, breed: Breed, top: number, w = 0.34) => {
  const shape = (c: Ctx) => { c.moveTo(-w * 0.6, top); c.bezierCurveTo(-w * 1.2, top * 0.6, -w * 1.1, top * 0.3, -w, -0.14); c.lineTo(w, -0.14); c.bezierCurveTo(w * 1.1, top * 0.3, w * 1.2, top * 0.6, w * 0.6, top); c.closePath(); };
  weave(p, breed, shape, [-w * 1.3, top, w * 1.3, 0]);
  for (const s of [-1, 1]) {
    p.limb(breed.fur, [[s * w * 0.55, -0.26], [s * w * 0.6, -0.05]], [0.085, 0.07]);
    paw(p, breed.fur, s * w * 0.62, -0.04, 1.1);
  }
};

/** From the side, looks to the right; the skull is about 0.2 wide and stands at the origin */
function sideHead(p: Pen, breed: Breed, mood: 'open' | 'shut' | 'closed' = 'shut') {
  const { look } = p;
  const { fur, second, ear, ears } = breed;
  const up = ears === 'prick' || ears === 'bat';
  if (up) p.poly(ear, [[-0.1, -0.12], [-0.12, -0.38], [0.06, -0.15]]);
  if (mood === 'open') p.poly(near(look, 4, 0.55), [[0.08, 0.04], [0.32, 0.12], [0.1, 0.14]]);
  p.blob(fur, [[-0.18, 0.02], [-0.12, -0.16], [0.04, -0.18], [0.16, -0.07], [0.36, -0.04], [0.4, 0.05], [0.3, 0.09], [0.08, 0.1], [-0.08, 0.13]]);
  p.blob(second, [[0.18, -0.02], [0.36, -0.03], [0.39, 0.05], [0.3, 0.08], [0.16, 0.08]], 0);
  p.ball(look.ink, 0.385, -0.025, 0.045, 0.036);
  const eye = lightness(fur) < 0.34 ? look.pale : look.ink;
  if (mood === 'closed') p.arc(eye, 0.018, 0.09, -0.07, 0.035, 0.1 * Math.PI, 0.9 * Math.PI);
  else p.disc(eye, 0.09, -0.06, 0.024, 0.028);
  if (!up) p.blob(ear, [[-0.12, -0.13], [0.0, -0.12], [-0.02, 0.1], [-0.12, 0.2], [-0.2, 0.08]]);
  if (breed.hair === 'curls') for (const [x, y] of [[-0.1, -0.18], [0.02, -0.2], [-0.02, -0.27]]) p.ball(fur, x, y, 0.09);
}

/** The whole dog from the side. The ground is 0 when it stands. */
function sideDog(p: Pen, breed: Breed, legs: readonly (readonly [number, Dot])[], head: Dot, turn: number, mood: 'open' | 'shut' | 'closed' = 'open') {
  const { look } = p;
  const { fur } = breed;
  p.curve(look.ink, 0.075, [[-0.36, -0.44], [-0.5, -0.56], [-0.5, -0.74]]);
  p.curve(fur, 0.05, [[-0.36, -0.44], [-0.5, -0.56], [-0.5, -0.74]]);
  for (const [i, [x, foot]] of legs.entries()) p.limb(i % 2 ? fur : deep(look, fur, 0.24), [[x, -0.32], foot], [0.075, 0.045]);
  p.limb(fur, [[0.22, -0.42], head], [0.13, 0.11]);
  p.blob(fur, [[-0.38, -0.44], [-0.2, -0.54], [0.14, -0.54], [0.36, -0.46], [0.34, -0.26], [0.1, -0.22], [-0.2, -0.26], [-0.36, -0.3]]);
  weave(p, breed, (c) => { c.moveTo(-0.22, -0.55); c.quadraticCurveTo(0.04, -0.58, 0.26, -0.55); c.quadraticCurveTo(0.34, -0.38, 0.28, -0.22); c.quadraticCurveTo(0, -0.17, -0.24, -0.24); c.quadraticCurveTo(-0.3, -0.4, -0.22, -0.55); }, [-0.4, -0.6, 0.4, -0.1], 0.09);
  p.at(head[0] + 0.02, head[1] - 0.04, 1, (q) => sideHead(q, breed, mood), turn);
}
const STANDS: readonly (readonly [number, Dot])[] = [[-0.24, [-0.3, -0.03]], [-0.2, [-0.18, -0.03]], [0.22, [0.2, -0.03]], [0.26, [0.32, -0.03]]];

interface Place {
  pen: Pen;
  tint: Tint;
  dog: (k: number) => Breed;
  roll: number;
  /** Height of the top of a board, counted from the middle of the scene */
  top: (k: number) => number;
  wood: string;
  shade: string;
}
interface Scene {
  /** Boards that are missing, counted from the middle */
  gone?: readonly number[];
  /** Boards that stay at the usual height, so that a head can lie on them */
  back?: (place: Place) => void;
  front?: (place: Place) => void;
}

const SCENES: readonly Scene[] = [
  { // One looks over, another one would like to
    back: ({ pen, dog }) => { pen.at(-0.24, 0, 1, (p) => behind(p, dog(0), -1.24, 0.4)); pen.at(0.72, 0, 1, (p) => behind(p, dog(1), -0.62, 0.3)); pen.at(0.72, -0.72, 0.26, (p) => dogHead(p, dog(1), 'calm'), 0, false, 0.06); },
    front: ({ pen, dog, top }) => {
      pen.at(-0.24, -1.5, 0.35, (p) => dogHead(p, dog(0), 'glad'), 0, false, 0.05);
      for (const s of [-1, 1]) paw(pen, dog(0).fur, -0.24 + s * 0.4, top(s < 0 ? -1 : 0) + 0.12, 1.3);
    },
  },
  { // Noses
    back: ({ pen, dog }) => { for (const k of [0, 1, 2]) pen.at((k - 1) * STEP + STEP / 2, 0, 1, (p) => behind(p, dog(k), [-0.6, -0.9, -0.42][k], 0.24)); },
    front: ({ pen, dog, tint }) => {
      for (const k of [0, 1, 2]) {
        const breed = dog(k);
        const [x, y] = [(k - 1) * STEP + STEP / 2, [-0.66, -0.96, -0.46][k]];
        pen.ball(breed.fur, x, y - 0.03, 0.17, 0.15);
        pen.ball(breed.second, x, y + 0.02, 0.135, 0.115, 0, 0.01);
        pen.ball(pen.look.ink, x, y - 0.03, 0.065, 0.05);
        const line = lightness(breed.second) < 0.34 ? pen.look.pale : pen.look.ink;
        for (const s of [-1, 1]) {
          pen.arc(line, 0.014, x + s * 0.035, y + 0.045, 0.035, 0, Math.PI);
          pen.line(breed.second === pen.look.pale ? tint(30, 0.4) : pen.look.ink, 0.012, [x + s * 0.24, y - 0.16], [x + s * 0.3, y - 0.22]);
        }
      }
    },
  },
  { // Under it, nearly
    front: ({ pen, dog, tint }) => {
      const breed = dog(0);
      const earth = tint(25, 0.4);
      pen.ball(deep(pen.look, earth, 0.4), 0, -0.02, 0.62, 0.17);
      for (const s of [-1, 1]) for (const [x, y, r] of [[0.66, 0.04, 0.13], [0.84, 0.09, 0.09], [0.54, 0.12, 0.07]]) pen.ball(earth, s * x, y, r, r * 0.7);
      for (const s of [-1, 1]) { pen.limb(breed.fur, [[s * 0.2, -0.04], [s * 0.42, 0.12]], [0.09, 0.08]); paw(pen, breed.fur, s * 0.44, 0.13, 1.15); }
      pen.at(0, -0.02, 0.29, (p) => dogHead(p, breed, 'glad'), 0.08, false, 0.05);
    },
  },
  { // This hole was made to measure
    front: ({ pen, dog, shade, wood }) => {
      const breed = dog(0);
      pen.at(0, -0.68, 0.3, (p) => {
        p.stroke(shade, 0.36, (c) => headHole(c, breed, 0.2));
        p.stroke(light(p.look, wood, 0.3), 0.18, (c) => headHole(c, breed, 0.2));
        p.form(deep(p.look, p.look.night ? p.look.ink : shade, 0.5), (c) => headHole(c, breed, 0.16), 0);
        dogHead(p, breed, 'closed');
      }, 0, false, 0.05);
      for (const s of [-1, 1]) {
        pen.ball(shade, s * 0.27, -0.23, 0.13, 0.11);
        paw(pen, breed.fur, s * 0.27, -0.21, 1.15);
      }
    },
  },
  { // The cat takes the upper way
    back: ({ pen, dog }) => { for (const [k, x] of [[0, -0.86], [1, 0.8]] as const) { pen.at(x, 0, 1, (p) => behind(p, dog(k), -1.06, 0.28)); pen.at(x, -1.26, 0.27, (p) => dogHead(p, dog(k), 'sour', 1), 0, false, 0.06); } },
    front: ({ pen, tint, top }) => {
      const { look } = pen;
      const [fur, band] = [tint(30, 0.62), deep(look, tint(30, 0.62), 0.4)];
      const y = Math.min(top(-1), top(0), top(1));
      pen.curve(look.ink, 0.105, [[-0.42, y - 0.42], [-0.68, y - 0.5], [-0.7, y - 0.8], [-0.56, y - 0.88]]);
      pen.curve(fur, 0.075, [[-0.42, y - 0.42], [-0.68, y - 0.5], [-0.7, y - 0.8], [-0.56, y - 0.88]]);
      for (const [x, k, back] of [[-0.3, -1, 1], [0.12, 0, 1], [-0.34, -1, 0], [0.22, 1, 0]] as const) pen.limb(back ? deep(look, fur, 0.24) : fur, [[x, y - 0.32], [k * STEP * 0.98 + (back ? 0.05 : 0), top(k) + 0.0]], [0.075, 0.042]);
      pen.blob(fur, [[-0.46, y - 0.42], [-0.2, y - 0.52], [0.14, y - 0.5], [0.34, y - 0.42], [0.3, y - 0.24], [0, y - 0.2], [-0.4, y - 0.24]]);
      for (const x of [-0.28, -0.14, 0.0]) pen.line(band, 0.04, [x, y - 0.5], [x + 0.02, y - 0.36]);
      pen.at(0.42, y - 0.54, 0.2, (p) => {
        for (const s of [-1, 1]) p.poly(fur, [[s * 0.3, -0.7], [s * 0.82, -1.34], [s * 0.96, -0.3]]);
        p.ball(fur, 0, 0, 1.04, 0.9);
        for (const x of [-0.24, 0, 0.24]) p.line(band, 0.11, [x, -0.82], [x * 0.8, -0.5]);
        for (const s of [-1, 1]) { p.arc(look.ink, 0.09, s * 0.4, -0.12, 0.17, 0.1 * Math.PI, 0.9 * Math.PI); for (const k of [0.1, 0.3]) p.line(look.ink, 0.05, [s * 0.6, 0.2 + k * 0.4], [s * 1.36, 0.1 + k]); }
        p.poly(near(look, 345, 0.6), [[-0.13, 0.14], [0.13, 0.14], [0, 0.28]], 0);
        p.arc(look.ink, 0.07, 0, 0.26, 0.2, 0.15 * Math.PI, 0.85 * Math.PI);
      }, 0, false, 0.07);
    },
  },
  { // One of the boards is a dog. Say nothing.
    gone: [0],
    front: ({ pen, wood, shade, top }) => {
      const { look } = pen;
      const y = top(0) - 0.05;
      const fur = lerpColor(wood, look.pale, 0.4);
      pen.curve(fur, 0.06, [[0.12, -0.3], [0.26, -0.34], [0.24, -0.5]]);
      pen.poly(fur, [[-BOARD / 2, -0.02], [-BOARD / 2, y + 0.1], [-0.15, y - 0.1], [-0.04, y + 0.03], [0.04, y + 0.03], [0.15, y - 0.1], [BOARD / 2, y + 0.1], [BOARD / 2, -0.02]]);
      pen.line(shade, 0.018, [0, -0.02], [0, -0.3]);
      for (const s of [-1, 1]) {
        paw(pen, fur, s * 0.08, -0.03, 0.9);
        pen.arc(look.ink, 0.02, s * 0.068, y + 0.19, 0.035, 0.1 * Math.PI, 0.9 * Math.PI);
        pen.poly(near(look, 345, 0.72), [[s * 0.13, y - 0.04], [s * 0.08, y + 0.05], [s * 0.14, y + 0.08]], 0);
      }
      pen.ball(look.ink, 0, y + 0.29, 0.042, 0.032);
      for (const s of [-1, 1]) pen.arc(look.ink, 0.014, s * 0.028, y + 0.33, 0.028, 0, Math.PI);
      pen.box(near(look, 4, 0.5), -BOARD / 2, y + 0.42, BOARD, 0.06, 0.02);
      pen.ball(near(look, 45, 0.75), 0, y + 0.52, 0.04);
    },
  },
  { // That one is the best stick in the street
    gone: [1],
    front: ({ pen, dog, wood }) => {
      pen.at(-0.1, 0.24, 1.08, (p) => {
        sideDog(p, dog(0), STANDS, [0.36, -0.72], -0.18, 'shut');
        const plank: Dot[] = [[0.12, -0.7], [1.0, -0.82], [1.13, -0.68], [1.02, -0.56], [0.14, -0.46]];
        p.poly(wood, plank);
        p.line(deep(p.look, wood, 0.3), 0.014, [0.24, -0.6], [0.9, -0.68]);
        for (const x of [0.32, 0.8]) p.disc(p.look.ink, x, -0.63, 0.018);
      });
    },
  },
  { // Up and down. There must be a mattress.
    back: ({ pen, dog }) => pen.at(0.05, -1.36, 1.02, (p) => {
      sideDog(p, dog(0), [[-0.26, [-0.52, -0.16]], [-0.2, [-0.44, -0.06]], [0.22, [0.42, -0.14]], [0.26, [0.52, -0.24]]], [0.42, -0.68], -0.1);
      for (const [x, y] of [[-0.5, 0.02], [-0.3, 0.1], [0.3, 0.06]]) p.line(withAlpha(p.look.pale, 0.9), 0.03, [x, y], [x - 0.05, y + 0.14]);
    }, -0.12),
  },
  { // Tails
    back: ({ pen, dog, top }) => {
      for (const k of [0, 1, 2]) {
        const breed = dog(k);
        const x = (k - 1) * 0.62;
        const y = Math.min(top(-1), top(0), top(1));
        pen.at(x, 0, 1, (p) => behind(p, breed, -0.76, 0.27));
        const bend = [0.2, -0.18, 0.16][k];
        const dots: Dot[] = [[x, -0.7], [x + bend * 0.2, y - 0.06], [x + bend, y - 0.34], [x + bend * 0.4, y - 0.56]];
        pen.curve(pen.look.ink, 0.15, dots);
        pen.curve(breed.fur, 0.118, dots);
        pen.ball(breed.second, dots[3][0], dots[3][1], 0.075);
        for (const s of [-1, 1]) pen.arc(withAlpha(pen.look.pale, 0.9), 0.022, x + bend * 0.4, y - 0.46, 0.24, s < 0 ? Math.PI * 0.9 : -Math.PI * 0.16, s < 0 ? Math.PI * 1.16 : Math.PI * 0.1);
      }
    },
  },
  { // The post is late, but the letter box is full
    front: ({ pen, dog, tint }) => {
      const { look } = pen;
      const box = tint(4, 0.5);
      pen.line(tint(28, 0.4), 0.11, [0, 0.1], [0, -0.5]);
      pen.form(box, (c) => { c.moveTo(-0.42, -0.42); c.lineTo(-0.42, -0.82); c.bezierCurveTo(-0.42, -1.24, 0.42, -1.24, 0.42, -0.82); c.lineTo(0.42, -0.42); c.closePath(); });
      pen.form(deep(look, box, 0.6), (c) => { c.moveTo(-0.33, -0.5); c.lineTo(-0.33, -0.8); c.bezierCurveTo(-0.33, -1.1, 0.33, -1.1, 0.33, -0.8); c.lineTo(0.33, -0.5); c.closePath(); });
      pen.at(0, -0.74, 0.23, (p) => dogHead(p, dog(0), 'calm'), 0, false, 0.07);
      for (const s of [-1, 1]) paw(pen, dog(0).fur, s * 0.17, -0.47, 0.95);
      pen.poly(look.pale, [[0.18, -0.46], [0.46, -0.52], [0.5, -0.32], [0.22, -0.26]]);
      pen.line(tint(200, 0.5), 0.02, [0.18, -0.46], [0.36, -0.38], [0.46, -0.52]);
      pen.line(look.ink, 0.03, [0.42, -0.7], [0.54, -0.7], [0.54, -0.98]);
      pen.poly(tint(45, 0.75), [[0.54, -1.0], [0.72, -0.94], [0.54, -0.86]]);
    },
  },
  { // A tall gentleman who is certainly not two dogs
    back: ({ pen, dog }) => pen.at(0, 0, 1, (p) => behind(p, dog(0), -1.1, 0.34)),
    front: ({ pen, dog, tint, top }) => {
      const { look } = pen;
      const y = Math.min(top(-1), top(0), top(1));
      pen.form(tint(45, 0.72), (c) => { c.moveTo(-0.38, y + 0.16); c.quadraticCurveTo(-0.4, y - 0.36, -0.14, y - 0.42); c.lineTo(0.14, y - 0.42); c.quadraticCurveTo(0.4, y - 0.36, 0.38, y + 0.16); c.closePath(); });
      pen.line(deep(look, tint(45, 0.72), 0.4), 0.018, [0, y - 0.4], [0, y + 0.14]);
      for (const k of [-0.24, -0.08]) pen.ball(look.ink, 0.07, y + k, 0.03);
      pen.at(0, y - 0.62, 0.27, (p) => {
        dogHead(p, dog(1), 'calm');
        p.ball(tint(24, 0.34), 0, -0.86, 1.36, 0.24);
        p.form(tint(24, 0.34), (c) => { c.moveTo(-0.78, -0.92); c.bezierCurveTo(-0.86, -1.8, -0.2, -1.8, 0, -1.6); c.bezierCurveTo(0.2, -1.8, 0.86, -1.8, 0.78, -0.92); c.closePath(); });
        p.line(tint(4, 0.52), 0.2, [-0.76, -1.02], [0.76, -1.02]);
      }, 0, false, 0.06);
      pen.at(STEP / 2, -0.66, 0.18, (p) => { p.ball(dog(0).fur, 0, 0, 0.9, 0.8); p.ball(look.ink, 0, -0.2, 0.36, 0.28); p.arc(look.ink, 0.08, 0, 0.1, 0.3, 0.1 * Math.PI, 0.9 * Math.PI); });
    },
  },
];

/** From nose to tail over five boards, in front of one and behind the next */
const longDog = (p: Pen, breed: Breed) => {
  const { look } = p;
  const wave = (x: number) => -0.6 + Math.sin(x * 2.6) * 0.05;
  const line = Array.from({ length: 13 }, (_, i): Dot => [-0.94 + i * 0.142, wave(-0.94 + i * 0.142)]);
  p.curve(look.ink, 0.09, [[-0.92, -0.6], [-1.12, -0.7], [-1.18, -0.94]]);
  p.curve(breed.fur, 0.06, [[-0.92, -0.6], [-1.12, -0.7], [-1.18, -0.94]]);
  for (const x of [-0.86, -0.68, 0.5, 0.68]) { p.limb(breed.fur, [[x, -0.46], [x + 0.03, -0.24]], [0.075, 0.06]); p.ball(breed.fur, x + 0.06, -0.22, 0.09, 0.05); }
  p.limb(breed.fur, line, line.map(() => 0.17));
  const [from, to] = [-0.74, 0.5];
  p.limb(breed.coat, line.filter(([x]) => x > from && x < to), line.filter(([x]) => x > from && x < to).map(() => 0.185));
  for (let x = from; x < to - 0.05; x += 0.17) p.line(breed.trim, 0.075, [x, wave(x) - 0.14], [x, wave(x) + 0.14]);
  p.at(0.86, -0.72, 1.12, (q) => sideHead(q, breed, 'open'), -0.06);
};

// scheme-mode: semantic — boards stay pale, lawns are green tints, furs are browns and greys, coats take the foreground colours
export const picketFenceDogs: PatternGenerator = {
  name: 'picket-fence-dogs',
  displayName: 'Picket Fence Dogs',
  description:
    'Rows of pointed fence boards make a bold zigzag, and all the dogs of the street are behind them: noses in the gaps, one looks over, one digs under, a sausage dog needs four gaps, and one of the boards is a very quiet dog.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fenceSize = getParam(options, paramDefs, 'fenceSize');
    const dogs = getParam(options, paramDefs, 'dogs');
    const garden = getParam(options, paramDefs, 'garden');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.166 * fenceSize, 62);
    const tint: Tint = (hue, level) => near(look, hue, level);
    const [slideX, slideY, turnScene, turnBreed, turnTop] = rolls(forkRand(rand), 5);
    const sceneAt = forkPlaces(rand);
    const gardenAt = forkPlaces(rand);
    const streetAt = forkPlaces(rand);

    const frame = enterVisibleFrame(ctx, options);
    ctx.translate(frame.width / 2, frame.height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.017);
    const [halfX, halfY] = [frame.width / 2 / unit, frame.height / 2 / unit];

    const kinds = breeds(look, tint);
    const lawns = [tint(135, night ? 0.32 : 0.46), tint(170, night ? 0.3 : 0.44), tint(120, night ? 0.4 : 0.56)];
    const street = night ? lerpColor(ink, tint(230, 0.4), 0.3) : lerpColor(pale, tint(38, 0.76), single ? 0.3 : 0.55);
    const woods = [pale, light(look, tint(200, 0.78), 0.62), light(look, tint(45, 0.82), 0.5)];
    const period = 2.52;
    const slot = 5;

    const flower = (p: Pen, x: number, foot: number, high: number, kind: number, turn: number) => {
      const stem = tint(120, night ? 0.5 : 0.36);
      const color = tint([4, 45, 345, 290, 28][Math.floor(turn * 5)], 0.62);
      p.curve(stem, 0.035, [[x, foot], [x + 0.03, foot - high * 0.5], [x, foot - high]]);
      for (const s of [-1, 1]) p.blob(stem, [[x, foot - high * 0.4], [x + s * 0.14, foot - high * 0.5], [x + s * 0.17, foot - high * 0.62], [x + s * 0.05, foot - high * 0.52]], 0);
      const y = foot - high;
      if (kind < 0.36) { // Sunflower and its cousins
        for (let i = 0; i < 9; i++) p.at(x, y, 1, (q) => q.ball(color, 0, -0.13, 0.05, 0.09, 0, 0.009), (i / 9) * TAU);
        p.ball(tint(25, 0.36), x, y, 0.09);
      } else if (kind < 0.7) { // Tulip
        p.form(color, (c) => { c.moveTo(x - 0.11, y - 0.2); c.lineTo(x - 0.05, y - 0.1); c.lineTo(x, y - 0.22); c.lineTo(x + 0.05, y - 0.1); c.lineTo(x + 0.11, y - 0.2); c.quadraticCurveTo(x + 0.14, y + 0.03, x, y + 0.03); c.quadraticCurveTo(x - 0.14, y + 0.03, x - 0.11, y - 0.2); });
      } else for (const [k, r] of [[0, 0.075], [1, 0.065], [2, 0.05], [3, 0.036]]) { p.ball(color, x + (k % 2 ? 0.03 : -0.03), y + 0.12 - k * 0.1, r); p.disc(pale, x + (k % 2 ? 0.03 : -0.03), y + 0.12 - k * 0.1, r * 0.3); }
    };

    const first = Math.floor(-halfY / period) - 1;
    const last = Math.ceil(halfY / period) + 1;
    for (let row = first; row <= last; row++) {
      const y0 = (row + 0.1 + slideY * 0.5) * period;
      if (y0 - period - 0.9 > halfY || y0 + 0.6 < -halfY) continue;
      const lawn = lawns[wrapIndex(row, 3)];
      const wood = woods[wrapIndex(row, 3)];
      const shade = deep(look, wood, night ? 0.5 : 0.3);
      const topKind = wrapIndex(row + Math.floor(turnTop * 5), 5);
      const shift = (slideX + wrapIndex(row, 2) * 0.5) * slot * STEP;
      const slots = Math.ceil(halfX / (slot * STEP)) + 2;
      /** Boards go up and down in long waves */
      const topOf = (board: number) => -HIGH - [0, 0.12 * Math.abs(wrapIndex(board, 6) - 3) - 0.18, wrapIndex(board, 2) * 0.16 - 0.08, 0.1 * Math.cos((board / 7) * TAU), 0.05 * wrapIndex(board, 3) - 0.05][topKind];
      const xOf = (board: number) => board * STEP + shift;

      pen.at(0, y0, 1, (p) => {
        // ── Lawn, bushes, tall flowers, the postman far off
        p.flat(lawn, -halfX - 1, -period + 0.56, halfX * 2 + 2, period - 0.5);
        const back = -period + 0.62;
        const tall: (() => void)[] = [];
        for (let i = Math.floor(-halfX / 0.9) - 1; i <= halfX / 0.9 + 1; i++) {
          const [show, dx, size, kind, turn] = rolls(gardenAt(i, row), 5);
          const x = (i + dx) * 0.9;
          if (kind < 0.75) p.form(deep(look, lawn, 0.2 + (i % 2 ? 0.08 : 0)), (c) => { const w = 0.42 + size * 0.24; c.ellipse(x, back + 0.36, w, 0.3 + size * 0.2, 0, Math.PI, TAU); c.lineTo(x + w, -0.4); c.lineTo(x - w, -0.4); c.closePath(); }, 0);
          if (show < garden) tall.push(() => { for (const s of [0, 1]) flower(p, x + s * 0.34 + 0.1, -0.2, 1.24 + wrapIndex(i * 7 + s * 3, 4) * 0.12, (kind + s * 0.4) % 1, (turn + s * 0.37) % 1); });
        }
        const postX = (streetAt(0, row)() - 0.5) * halfX * 1.5;
        const runner = forkRand(streetAt(0, row));
        if (wrapIndex(row, 2) === 0) p.at(postX, back + 0.5, 0.62, (q) => {
          const wear = wearOf(look, runner, lawn);
          drawPerson(q, { ...wear, cut: 'trousers', top: tint(4, 0.5), low: tint(215, 0.3), trim: tint(45, 0.75), cloth: 0, child: false }, RUN, { mood: 'open', hat: (h) => { h.form(tint(215, 0.3), (c) => { c.moveTo(-0.98, -0.3); c.bezierCurveTo(-0.9, -1.4, 0.9, -1.4, 0.98, -0.3); c.closePath(); }); h.line(tint(45, 0.75), 0.2, [-0.6, -0.34], [1.5, -0.28]); } });
          q.box(tint(28, 0.45), -0.26, -0.62, 0.24, 0.22, 0.03);
          for (const [x, y, a] of [[-0.42, -0.86, 0.4], [-0.62, -0.66, -0.3], [-0.78, -0.96, 0.2]]) q.at(x, y, 1, (r) => r.box(pale, -0.08, -0.05, 0.16, 0.1, 0.006, 0.01), a);
        });
        for (const draw of tall) draw();

        // ── What is behind the boards
        const scenes = Array.from({ length: slots * 2 + 1 }, (_, k) => {
          const at = k - slots;
          const own = sceneAt(at, row);
          const [show, roll, breed, flip] = rolls(own, 4);
          const middle = at * slot;
          const kind = wrapIndex(at * 5 + row * 3 + Math.floor(turnScene * 12), 12);
          const on = show < dogs * 1.08;
          const mirror = flip < 0.5;
          const dog = (n: number) => kinds[wrapIndex(at * 3 + row * 5 + n * 4 + Math.floor(turnBreed * 11 + breed * 1.5), 11)];
          const place = (q: Pen): Place => ({ pen: q, tint, dog, roll, top: (n) => topOf(middle + (mirror ? -n : n)), wood, shade });
          return { x: xOf(middle), middle, kind, on, mirror, dog, place, scene: SCENES[kind] as Scene | undefined };
        }).filter(({ x }) => Math.abs(x) < halfX + 2);
        const gone = new Set(scenes.flatMap(({ scene, middle, on, mirror }) => (on && scene?.gone ? scene.gone.map((n) => middle + (mirror ? -n : n)) : [])));
        for (const { x, on, scene, mirror, place, kind, dog } of scenes) {
          if (!on) continue;
          p.at(x, 0, 1, (q) => (kind === 11 ? longDog(q, dog(0)) : scene?.back?.(place(q))), 0, mirror);
        }

        // ── The street in front, then the fence
        const pave = (from: number) => p.flat(street, -halfX - 1, from, halfX * 2 + 2, 0.62);
        pave(0.0);
        p.flat(deep(look, lawn, 0.12), -halfX - 1, -0.05, halfX * 2 + 2, 0.12);
        p.flat(deep(look, street, 0.16), -halfX - 1, 0.44, halfX * 2 + 2, 0.05);
        for (const y of [-0.92, -0.36]) {
          p.box(shade, -halfX - 1, y, halfX * 2 + 2, 0.11, 0, 0.012);
        }
        const from = Math.floor((-halfX - 0.4 - shift) / STEP);
        const to = Math.ceil((halfX + 0.4 - shift) / STEP);
        for (let board = from; board <= to; board++) {
          if (gone.has(board)) continue;
          const [x, y] = [xOf(board), topOf(board)];
          const w = BOARD / 2;
          p.form(wood, (c) => {
            c.moveTo(x - w, FOOT);
            c.lineTo(x - w, y + 0.18);
            if (topKind === 0 || topKind === 1) c.lineTo(x, y);
            else if (topKind === 2) { c.lineTo(x - w * 0.55, y + 0.04); c.lineTo(x + w * 0.55, y + 0.04); }
            else if (topKind === 3) c.arc(x, y + 0.16, w, Math.PI, TAU);
            else { c.quadraticCurveTo(x - 0.02, y + 0.16, x, y - 0.06); c.quadraticCurveTo(x + 0.02, y + 0.16, x + w, y + 0.18); }
            c.lineTo(x + w, y + 0.18);
            c.lineTo(x + w, FOOT);
            c.closePath();
          });
          p.flat(withAlpha(shade, 0.7), x + w * 0.45, y + 0.2, w * 0.5, -y - 0.2 + FOOT);
          for (const k of [-0.86, -0.31]) p.disc(deep(look, wood, 0.55), x - 0.03, k, 0.018);
          const [grain, long] = rolls(streetAt(board, row * 10 + 3), 2);
          if (grain < 0.5) p.line(shade, 0.014, [x - 0.08, -0.7 + grain * 0.3], [x - 0.08, -0.6 + grain * 0.3 + long * 0.2]);
        }

        // ── Grass, small flowers, and what was thrown over
        const thrown: (() => void)[] = [];
        for (let i = Math.floor(-halfX / 0.46) - 1; i <= halfX / 0.46 + 1; i++) {
          const [show, dx, kind, turn, dy] = rolls(streetAt(i, row * 10 + 5), 5);
          const x = (i + dx) * 0.46;
          for (const s of [-0.07, 0, 0.07]) p.line(tint(125, night ? 0.5 : 0.4), 0.028, [x + s, 0.06], [x + s * 1.9, -0.1 - Math.abs(s) * 0.5 + dx * 0.05]);
          if (show > garden * 0.8) continue;
          if (kind < 0.7) for (const s of [0, 0.13]) {
            const color = tint([345, 45, 290, 4][Math.floor(turn * 4)], 0.66);
            const [fx, fy] = [x + s, -0.12 - (s ? 0.08 : 0) + dy * 0.1];
            p.line(tint(125, night ? 0.5 : 0.4), 0.022, [fx, 0.05], [fx, fy]);
            for (let k = 0; k < 5; k++) p.disc(color, ...polar(0.045, (k / 5) * TAU, fx, fy), 0.034);
            p.disc(pale, fx, fy, 0.024);
          } else if (kind < 0.8) thrown.push(() => { // Ball
            const color = tint([4, 45, 200, 290][Math.floor(turn * 4)], 0.56);
            p.disc(withAlpha(ink, 0.2), x + 0.03, 0.34 + dy * 0.1, 0.15, 0.03);
            p.ball(color, x, 0.22 + dy * 0.1, 0.13);
            p.curve(pale, 0.04, [[x - 0.11, 0.2 + dy * 0.1], [x, 0.26 + dy * 0.1], [x + 0.11, 0.2 + dy * 0.1]]);
          });
          else if (kind < 0.9) thrown.push(() => p.at(x, 0.27 + dy * 0.08, 1, (q) => { // Bone
            for (const s of [-1, 1]) for (const k of [-1, 1]) q.ball(pale, s * 0.12, k * 0.035, 0.045);
            q.limb(pale, [[-0.12, 0], [0.12, 0]], [0.03, 0.03], 0);
          }, turn - 0.5));
          else thrown.push(() => { // Bowl
            const color = tint(200, 0.5);
            p.ball(tint(25, 0.4), x, 0.2 + dy * 0.1, 0.14, 0.06);
            p.poly(color, [[x - 0.17, 0.2 + dy * 0.1], [x + 0.17, 0.2 + dy * 0.1], [x + 0.21, 0.33 + dy * 0.1], [x - 0.21, 0.33 + dy * 0.1]]);
          });
        }
        // ── Everything that got through, over or under
        for (const { x, on, scene, mirror, place, kind, dog } of scenes) {
          if (!on) continue;
          p.at(x, 0, 1, (q) => {
            if (kind === 11) q.clip((c) => { for (const n of [-2, 0, 2]) c.rect((n - 0.5) * STEP - (n === -2 ? 1 : 0), -2, STEP + (n ? 1 : 0), 2.1); }, () => longDog(q, dog(0)));
            else scene?.front?.(place(q));
          }, 0, mirror);
        }
        for (const draw of thrown) draw();
      });
    }
    ctx.restore();
  },
};
