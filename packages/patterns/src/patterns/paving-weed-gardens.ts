import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stoneSize', label: 'Stone Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'growth', label: 'Growth', min: 0.1, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'tinyLife', label: 'Tiny Life', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

/** Straw hat with a ribbon, on a head of radius one */
const strawHat = (color: string, band: string) => (h: Pen) => {
  h.ball(color, 0, -0.55, 1.6, 0.36);
  h.form(color, (c) => c.ellipse(0, -0.62, 0.86, 0.74, 0, Math.PI, TAU));
  h.line(band, 0.2, [-0.84, -0.7], [0.84, -0.7]);
};

type Tint = (hue: number, level: number) => string;
interface Site {
  pen: Pen;
  tint: Tint;
  /** Stalks and leaves, dark and light */
  stem: string;
  leaf: string;
  /** Colour of ants, which stand out from the stones */
  dark: string;
}

/** Ten kinds of plants, `h` high, with the foot at the origin */
const PLANTS: readonly ((site: Site, h: number, color: string) => void)[] = [
  ({ pen, stem, leaf, tint }, h) => { // Dandelion
    for (const s of [-1, 1]) for (const [a, l] of [[0.35, 0.34], [0.9, 0.3]]) dandelionLeaf(pen, leaf, s, a, l);
    for (const [x, y] of [[-0.12, 0.8], [0.08, 1]]) {
      pen.curve(stem, 0.035, [[0, 0], [x * 0.3, -h * y * 0.5], [x, -h * y]]);
      dandelion(pen, tint, x, -h * y, 0.13);
    }
  },
  ({ pen, stem, leaf }, h) => { // Clock
    for (const s of [-1, 1]) dandelionLeaf(pen, leaf, s, 0.4, 0.32);
    pen.curve(stem, 0.035, [[0, 0], [0.04, -h * 0.5], [0, -h]]);
    pen.ball(withAlpha(pen.look.pale, 0.6), 0, -h - 0.05, 0.17);
    for (let k = 0; k < 11; k++) { const end = polar(0.15, (k / 11) * TAU, 0, -h - 0.05); pen.line(pen.look.ink, 0.01, [0, -h - 0.05], end); pen.disc(pen.look.pale, ...end, 0.026); }
    pen.disc(pen.look.ink, 0, -h - 0.05, 0.03);
  },
  ({ pen, stem, leaf }, h) => { for (const [x, y] of [[-0.16, 0.7], [0.14, 0.86], [0, 0.55]]) { pen.curve(stem, 0.03, [[0, 0], [x * 0.4, -h * y * 0.5], [x, -h * y]]); daisy(pen, x, -h * y, 0.12); } for (const s of [-1, 1]) pen.ball(leaf, s * 0.14, -0.05, 0.13, 0.06, s * -0.4); },
  ({ pen, stem, leaf }, h) => { // Clover
    for (const [x, y] of [[-0.2, 0.55], [0.02, 0.85], [0.22, 0.6]]) {
      pen.curve(stem, 0.028, [[0, 0], [x * 0.6, -h * y * 0.6], [x, -h * y]]);
      for (const a of [-Math.PI / 2, 0.52, 2.62]) pen.ball(leaf, ...polar(0.085, a, x, -h * y), 0.078);
      pen.arc(light(pen.look, leaf, 0.5), 0.016, x, -h * y, 0.075, 0, TAU);
    }
  },
  ({ pen, leaf, stem }, h) => { // Fern
    for (const s of [-0.9, 0, 0.9]) for (let k = 0; k < 7; k++) {
      const t = 0.15 + k * 0.13;
      const [x, y] = [s * 0.34 * t * t, -h * t * (1 - Math.abs(s) * 0.25)];
      for (const d of [-1, 1]) pen.limb(leaf, [[x, y], [x + d * 0.2 * (1.1 - t), y - 0.05]], [0.036, 0.012], 0.009);
      if (k) pen.line(stem, 0.024, [x, y], [s * 0.34 * (t - 0.13) ** 2, -h * (t - 0.13) * (1 - Math.abs(s) * 0.25)]);
    }
  },
  ({ pen, leaf, stem }, h) => { for (const [i, x] of [-0.24, -0.13, -0.03, 0.08, 0.19].entries()) pen.poly(i % 2 ? leaf : stem, [[x * 0.4 - 0.035, 0], [x * 0.7 - 0.02, -h * 0.5], [x * 1.5, -h * (0.7 + (i % 3) * 0.15)], [x * 0.7 + 0.035, -h * 0.45], [x * 0.4 + 0.035, 0]], 0.009); },
  ({ pen, stem, leaf, tint }, h) => { // Poppy
    for (const s of [-1, 1]) dandelionLeaf(pen, leaf, s, 0.6, 0.3);
    pen.curve(stem, 0.03, [[0, 0], [0.07, -h * 0.5], [0, -h]]);
    for (const [x, y] of [[-0.09, -0.04], [0.09, -0.04], [0, 0.03]]) pen.ball(tint(4, 0.54), x, -h + y, 0.13, 0.11);
    pen.disc(pen.look.ink, 0, -h - 0.02, 0.05);
  },
  ({ pen }, h, color) => { // Mushrooms
    for (const [x, k] of [[-0.12, 0.62], [0.12, 0.95]]) {
      pen.limb(pen.look.pale, [[x, 0], [x, -h * k * 0.7]], [0.055, 0.04]);
      pen.form(color, (c) => { c.moveTo(x - 0.19 * k - 0.03, -h * k * 0.62); c.bezierCurveTo(x - 0.17, -h * k * 1.2, x + 0.17, -h * k * 1.2, x + 0.19 * k + 0.03, -h * k * 0.62); c.closePath(); });
      for (const d of [-0.08, 0.05]) pen.disc(pen.look.pale, x + d * k, -h * k * (0.78 + d * 0.6), 0.028);
    }
  },
  ({ pen, stem, leaf }, h, color) => { // Bellflowers
    pen.curve(stem, 0.03, [[0, 0], [0.02, -h * 0.6], [0.16, -h]]);
    for (const s of [-1, 1]) pen.ball(leaf, s * 0.12, -0.08, 0.13, 0.05, s * -0.5);
    for (const [x, y] of [[-0.08, 0.5], [0.12, 0.66], [0.0, 0.8], [0.2, 0.92]]) pen.poly(color, [[x - 0.03, -h * y - 0.05], [x + 0.03, -h * y - 0.05], [x + 0.08, -h * y + 0.08], [x, -h * y + 0.045], [x - 0.08, -h * y + 0.08]]);
  },
  ({ pen, leaf, stem }, h) => { // Plantain
    for (const s of [-1, 1]) for (const a of [0.25, 0.75]) pen.blob(leaf, [[0, 0], [s * 0.16, -0.05 - a * 0.16], [s * 0.36 * (1.2 - a), -0.08 - a * 0.3], [s * 0.2, 0.0 - a * 0.06]]);
    for (const x of [-0.05, 0.08]) { pen.line(stem, 0.024, [0, 0], [x, -h]); pen.limb(near(pen.look, 25, 0.45), [[x * 0.8, -h * 0.75], [x, -h]], [0.045, 0.03]); }
  },
];

function dandelionLeaf(pen: Pen, color: string, s: number, a: number, long: number) {
  const dots: Dot[] = [[0, 0.01]];
  for (const [t, w] of [[0.2, 0.05], [0.32, 0.02], [0.48, 0.08], [0.6, 0.03], [0.76, 0.09], [1, 0]]) dots.push([s * (Math.cos(a) * t * long + Math.sin(a) * w), -Math.sin(a) * t * long + Math.cos(a) * -w]);
  for (const [t, w] of [[0.76, 0.07], [0.6, 0.02], [0.48, 0.06], [0.32, 0.02]]) dots.push([s * (Math.cos(a) * t * long - Math.sin(a) * w), -Math.sin(a) * t * long + Math.cos(a) * w]);
  pen.poly(color, dots);
}
function dandelion(pen: Pen, tint: Tint, x: number, y: number, r: number) {
  for (let k = 0; k < 14; k++) pen.at(x, y, r / 0.13, (p) => p.poly(tint(45, 0.74), [[-0.022, 0], [-0.026, -0.12], [0, -0.145], [0.026, -0.12], [0.022, 0]], 0.007), (k / 14) * TAU);
  pen.disc(tint(38, 0.66), x, y, r * 0.5);
}
function daisy(pen: Pen, x: number, y: number, r: number) {
  for (let k = 0; k < 9; k++) pen.at(x, y, r / 0.12, (p) => p.ball(p.look.pale, 0, -0.085, 0.03, 0.055, 0, 0.008), (k / 9) * TAU);
  pen.ball(near(pen.look, 45, 0.72), x, y, r * 0.4);
}
const moss = (pen: Pen, leaf: string, x: number, w: number, h: number) => {
  pen.form(leaf, (c) => { c.moveTo(x - w, 0.03); for (let k = 0; k < 4; k++) c.quadraticCurveTo(x - w + (k + 0.5) * w * 0.5, -h * (k % 3 ? 1.9 : 1.3), x - w + (k + 1) * w * 0.5, k === 3 ? 0.03 : -h * 0.75); c.closePath(); });
  for (const d of [-0.5, -0.1, 0.3]) pen.disc(light(pen.look, leaf, 0.4), x + d * w, -h * 0.6, 0.02);
};

/** Tiny scenes in a gap; about 1.1 wide, the ground is the origin */
const SCENES: readonly ((site: Site) => void)[] = [
  (site) => { // A palm, and a holiday under it
    const { pen, tint, stem, leaf, dark } = site;
    pen.curve(stem, 0.07, [[-0.28, 0], [-0.2, -0.45], [-0.26, -0.92]]);
    for (const s of [-1, 1]) for (const a of [-0.75, -0.2, 0.3]) pen.at(-0.26, -0.9, 1.25, (p) => dandelionLeaf(p, leaf, s, a, 0.34));
    dandelion(pen, tint, -0.26, -1.0, 0.19);
    pen.poly(tint(4, 0.54), [[-0.12, -0.05], [0.5, -0.05], [0.56, 0.05], [-0.08, 0.05]]);
    for (const x of [0, 0.18, 0.36]) pen.facet(pen.look.pale, [x, -0.05], [x + 0.07, -0.05], [x + 0.11, 0.05], [x + 0.03, 0.05]);
    pen.at(0.26, 0.0, 0.42, (p) => ant(p, dark, { hat: (q) => { for (const x of [0.08, 0.24]) q.disc(tint(200, 0.5), x, -0.7, 0.08); } }), -1.25);
    pen.at(0.58, 0.02, 0.4, (p) => ant(p, dark, { hands: [[0.3, -0.6], [0.36, -0.5]], held: (q) => { q.poly(tint(45, 0.75), [[0.26, -0.72], [0.44, -0.72], [0.4, -0.5], [0.3, -0.5]]); } }), 0, true);
  },
  ({ pen, tint, leaf, dark }) => { // The park
    moss(pen, leaf, -0.42, 0.24, 0.2);
    moss(pen, leaf, 0.44, 0.2, 0.24);
    const wood = tint(28, 0.45);
    for (const y of [-0.34, -0.25, -0.14]) pen.box(wood, -0.3, y, 0.6, 0.055, 0.01);
    for (const x of [-0.24, 0.24]) pen.line(dark, 0.03, [x, -0.32], [x, 0.02]);
    pen.at(-0.12, -0.1, 0.42, (p) => beetle(p, tint(4, 0.52), p.look.ink, { hands: [[0.3, -0.42], [0.36, -0.4]], held: (q) => q.poly(q.look.pale, [[0.22, -0.6], [0.5, -0.64], [0.52, -0.34], [0.24, -0.3]]) }));
    pen.at(0.14, -0.1, 0.4, (p) => beetle(p, tint(200, 0.5), p.look.pale, { hat: (q) => { q.ball(tint(24, 0.36), 0.09, -0.88, 0.2, 0.05); q.box(tint(24, 0.36), -0.02, -1.06, 0.22, 0.18, 0.03); } }));
    pen.line(dark, 0.035, [0.48, 0], [0.48, -0.78]);
    pen.ball(tint(45, 0.8), 0.48, -0.86, 0.1);
  },
  ({ pen, tint, stem, leaf }) => { // Mown until here
    for (let k = 0; k < 9; k++) pen.line(k % 2 ? stem : leaf, 0.04, [-0.62 + k * 0.08, 0.01], [-0.62 + k * 0.08, -0.07]);
    for (let k = 0; k < 7; k++) pen.poly(k % 2 ? stem : leaf, [[0.4 + k * 0.05, 0.02], [0.39 + k * 0.055, -0.38 - (k % 3) * 0.07], [0.46 + k * 0.05, 0.02]], 0.008);
    pen.line(pen.look.ink, 0.03, [-0.14, -0.3], [0.16, -0.08]);
    pen.box(tint(45, 0.72), 0.08, -0.2, 0.28, 0.16, 0.03);
    for (const x of [0.13, 0.31]) { pen.ball(pen.look.ink, x, -0.03, 0.06); pen.disc(pen.look.pale, x, -0.03, 0.022); }
    for (const [x, y] of [[0.3, -0.34], [0.4, -0.46], [0.22, -0.4]]) pen.line(leaf, 0.028, [x, y], [x + 0.05, y - 0.05]);
    pen.at(-0.32, 0.0, 0.6, (p) => beetle(p, tint(140, 0.42), tint(45, 0.75), { hands: [[0.3, -0.52], [0.32, -0.46]], hat: (q) => { q.ball(tint(45, 0.78), 0.09, -0.9, 0.24, 0.05); q.ball(tint(45, 0.78), 0.09, -0.95, 0.12, 0.08); } }));
  },
  (site) => { // Private daisy
    const { pen, tint, stem, leaf, dark } = site;
    pen.curve(stem, 0.045, [[0, 0], [0.03, -0.4], [0, -0.76]]);
    for (const s of [-1, 1]) pen.ball(leaf, s * 0.13, -0.22, 0.14, 0.06, s * -0.5);
    daisy(pen, 0, -0.78, 0.24);
    for (const y of [-0.22, -0.09]) pen.box(tint(4, 0.5), -0.4, y, 0.8, 0.035, 0);
    for (let k = 0; k < 7; k++) pen.poly(pen.look.pale, [[-0.4 + k * 0.12, 0.02], [-0.4 + k * 0.12, -0.26], [-0.365 + k * 0.12, -0.32], [-0.33 + k * 0.12, -0.26], [-0.33 + k * 0.12, 0.02]]);
    pen.at(0.6, 0.02, 0.5, (p) => ant(p, dark, { hands: [[0.36, -0.42], [0.42, -0.6]], held: (q) => q.line(tint(30, 0.5), 0.045, [0.42, 0], [0.42, -0.86]), hat: (q) => { q.box(tint(4, 0.5), -0.02, -1.06, 0.3, 0.26, 0.08); q.line(tint(45, 0.75), 0.05, [-0.02, -0.84], [0.28, -0.84]); } }), 0, true);
  },
  ({ pen, tint, leaf }) => { // Number nothing
    const { look } = pen;
    moss(pen, leaf, 0.5, 0.18, 0.14);
    pen.at(0, 0, 1, (p) => {
      p.blob(tint(35, 0.68), [[-0.5, 0], [-0.3, -0.12], [0.24, -0.12], [0.34, -0.42], [0.48, -0.48], [0.54, -0.34], [0.46, 0]]);
      p.ball(tint(345, 0.6), -0.08, -0.4, 0.38);
      p.arc(light(look, tint(345, 0.6), 0.45), 0.05, -0.08, -0.4, 0.27, Math.PI * 0.85, Math.PI * 2.05);
      p.form(tint(200, 0.4), (c) => { c.moveTo(-0.2, -0.06); c.lineTo(-0.2, -0.28); c.arc(-0.08, -0.28, 0.12, Math.PI, TAU); c.lineTo(0.04, -0.06); c.closePath(); });
      p.disc(tint(45, 0.75), 0.0, -0.2, 0.02);
      p.ball(look.pale, 0.16, -0.36, 0.075, 0.06);
      p.box(tint(4, 0.5), -0.28, -0.92, 0.1, 0.22, 0.01);
      for (const [x, y, r] of [[-0.24, -1.0, 0.035], [-0.3, -1.09, 0.05]]) p.ball(withAlpha(look.pale, 0.9), x, y, r, r, 0, 0.008);
      for (const x of [0.42, 0.5]) { p.line(tint(35, 0.68), 0.035, [x, -0.42], [x + 0.04, -0.62]); p.disc(look.ink, x + 0.04, -0.64, 0.034); }
      p.arc(look.ink, 0.018, 0.44, -0.34, 0.05, 0.2, 2);
      p.line(look.ink, 0.03, [0.62, 0.02], [0.62, -0.34]);
      p.box(tint(4, 0.5), 0.54, -0.48, 0.2, 0.15, 0.04);
    });
  },
  ({ pen, tint, leaf, dark }) => { // A lake after the rain
    const water = tint(200, 0.62);
    pen.ball(water, 0, 0.0, 0.62, 0.13);
    for (const [x, y] of [[-0.4, 0.02], [0.36, -0.03], [0.1, 0.07]]) pen.line(pen.look.pale, 0.018, [x - 0.08, y], [x + 0.08, y]);
    pen.at(-0.06, -0.08, 0.5, (p) => ant(p, dark, { hands: [[0.3, -0.36], [0.36, -0.32]], held: (q) => { q.line(tint(30, 0.45), 0.045, [0.18, -0.56], [0.62, 0.14]); }, hat: strawAnt(tint) }));
    pen.form(leaf, (c) => { c.moveTo(-0.42, -0.2); c.quadraticCurveTo(-0.02, -0.06, 0.36, -0.22); c.quadraticCurveTo(0.2, 0.06, -0.06, 0.05); c.quadraticCurveTo(-0.32, 0.05, -0.42, -0.2); });
    pen.curve(light(pen.look, leaf, 0.5), 0.018, [[-0.34, -0.12], [0, -0.02], [0.3, -0.14]]);
  },
  ({ pen, tint, stem, leaf, dark }) => { // Washing day
    const { look } = pen;
    for (const x of [-0.52, 0.5]) { pen.line(stem, 0.04, [x, 0.02], [x, -0.72]); pen.ball(leaf, x + 0.08, -0.2, 0.1, 0.045, -0.5); pen.ball(leaf, x, -0.74, 0.05, 0.08); }
    pen.curve(look.ink, 0.016, [[-0.52, -0.66], [0, -0.56], [0.5, -0.66]]);
    for (const [k, hue] of [4, 45, 200, 290].entries()) {
      const x = -0.34 + k * 0.16;
      pen.poly(tint(hue, 0.6), [[x, -0.6], [x + 0.07, -0.6], [x + 0.07, -0.42], [x + 0.13, -0.38], [x + 0.11, -0.33], [x, -0.36]]);
    }
    pen.at(0.3, 0.0, 0.5, (p) => ant(p, dark, { hands: [[0.24, -0.9], [0.3, -0.84]], hat: (q) => q.line(tint(345, 0.62), 0.08, [0.0, -0.8], [0.26, -0.82]) }));
    pen.box(tint(35, 0.6), -0.2, -0.13, 0.24, 0.14, 0.02);
  },
  ({ pen, tint, leaf }) => { // The worm looks if it rains
    const { look } = pen;
    const skin = tint(12, 0.66);
    pen.ball(tint(25, 0.36), 0, 0.0, 0.32, 0.09);
    pen.limb(skin, [[-0.02, 0.0], [-0.08, -0.3], [0.04, -0.52]], [0.11, 0.1, 0.12]);
    for (const y of [-0.12, -0.2, -0.28]) pen.arc(deep(look, skin, 0.3), 0.018, -0.05, y - 0.06, 0.09, 0.15 * Math.PI, 0.85 * Math.PI);
    for (const x of [0.02, 0.1]) pen.disc(look.ink, x, -0.55, 0.018);
    pen.arc(look.ink, 0.016, 0.06, -0.5, 0.04, 0.2, 2.6);
    pen.line(look.ink, 0.025, [0.24, 0.02], [0.24, -0.74]);
    pen.form(tint(4, 0.52), (c) => { c.moveTo(-0.24, -0.72); c.bezierCurveTo(-0.16, -1.08, 0.5, -1.08, 0.58, -0.72); c.quadraticCurveTo(0.44, -0.79, 0.31, -0.72); c.quadraticCurveTo(0.17, -0.79, 0.03, -0.72); c.quadraticCurveTo(-0.1, -0.79, -0.24, -0.72); });
    for (const x of [0.03, 0.31]) pen.line(look.pale, 0.02, [x, -0.73], [0.17, -0.98]);
    moss(pen, leaf, -0.46, 0.16, 0.13);
  },
  ({ pen, tint, dark }) => { // Coffee under the red roof
    const { look } = pen;
    pen.limb(look.pale, [[0, 0.02], [0, -0.7]], [0.08, 0.06]);
    pen.form(tint(4, 0.52), (c) => { c.moveTo(-0.58, -0.62); c.bezierCurveTo(-0.44, -1.18, 0.44, -1.18, 0.58, -0.62); c.quadraticCurveTo(0, -0.5, -0.58, -0.62); });
    for (const [x, y, r] of [[-0.3, -0.76, 0.06], [0.02, -0.9, 0.075], [0.32, -0.74, 0.055], [-0.1, -0.68, 0.035]]) pen.disc(look.pale, x, y, r);
    pen.at(-0.38, 0.0, 0.5, (p) => ant(p, dark, { hands: [[0.32, -0.46], [0.36, -0.42]] }));
    pen.at(0.4, 0.0, 0.5, (p) => beetle(p, tint(45, 0.72), p.look.ink, { hands: [[0.3, -0.5], [0.34, -0.46]] }), 0, true);
    pen.box(tint(30, 0.5), -0.2, -0.2, 0.4, 0.035, 0.01);
    for (const x of [-0.12, 0.1]) pen.box(look.pale, x - 0.03, -0.265, 0.065, 0.065, 0.015, 0.009);
  },
  ({ pen, tint, dark }) => { // Too much bread
    for (const [k, x] of [-0.42, -0.06, 0.3].entries()) pen.at(x, 0.01, 0.46, (p) => ant(p, dark, { hands: [[0.1, -0.98], [0.24, -0.96]], hat: k === 0 ? (q) => q.line(tint(4, 0.52), 0.08, [0.0, -0.8], [0.26, -0.82]) : undefined }));
    pen.blob(tint(36, 0.72), [[-0.54, -0.5], [-0.38, -0.74], [0.1, -0.78], [0.52, -0.68], [0.58, -0.48], [0.1, -0.42], [-0.3, -0.44]]);
    for (const [x, y] of [[-0.24, -0.6], [0.04, -0.66], [0.3, -0.58], [0.08, -0.52]]) pen.disc(tint(30, 0.52), x, y, 0.03);
  },
  ({ pen, tint, stem, leaf }) => { // Digging for one potato
    const { look } = pen;
    pen.ball(tint(25, 0.36), 0.36, 0.0, 0.24, 0.1);
    pen.at(-0.1, 0.02, 0.78, (p) => mouse(p, tint(30, 0.52), { dress: tint(210, 0.42), hands: [[0.3, -0.44], [0.36, -0.36]], held: (q) => { q.line(tint(35, 0.6), 0.045, [0.24, -0.62], [0.52, 0.0]); q.poly(lerpColor(look.pale, look.ink, 0.4), [[0.44, -0.08], [0.56, -0.12], [0.62, 0.08], [0.52, 0.1]]); }, hat: (q) => { q.ball(tint(45, 0.78), 0.1, -0.94, 0.26, 0.06); q.ball(tint(45, 0.78), 0.1, -0.99, 0.13, 0.09); } }));
    pen.curve(stem, 0.03, [[0.52, 0], [0.54, -0.2], [0.5, -0.36]]);
    for (const [x, y] of [[0.42, -0.36], [0.6, -0.34], [0.5, -0.46]]) pen.ball(leaf, x, y, 0.08, 0.055);
  },
  ({ pen, tint, stem, leaf, dark }) => { // One drop is enough
    pen.curve(stem, 0.035, [[0.38, 0.01], [0.36, -0.16], [0.4, -0.3]]);
    for (const s of [-1, 1]) pen.ball(leaf, 0.4 + s * 0.09, -0.32, 0.1, 0.05, s * -0.4);
    pen.at(-0.24, 0, 0.62, (p) => ant(p, dark, { hands: [[0.32, -0.62], [0.4, -0.52]], held: (q) => { q.poly(tint(200, 0.5), [[0.36, -0.72], [0.62, -0.72], [0.66, -0.42], [0.36, -0.42]]); q.limb(tint(200, 0.5), [[0.62, -0.5], [0.86, -0.72]], [0.035, 0.03]); }, hat: strawAnt(tint) }));
    const drop = tint(200, 0.6);
    pen.form(drop, (c) => { c.moveTo(0.36, -0.56); c.quadraticCurveTo(0.44, -0.42, 0.36, -0.4); c.quadraticCurveTo(0.28, -0.42, 0.36, -0.56); });
    pen.box(tint(35, 0.64), 0.54, -0.2, 0.14, 0.2, 0.01);
  },
];
const strawAnt = (tint: Tint) => (q: Pen) => { q.ball(tint(45, 0.78), 0.13, -0.8, 0.28, 0.055); q.ball(tint(45, 0.78), 0.13, -0.86, 0.14, 0.09); };

// scheme-mode: semantic — stones are greys and clay tints, plants are green tints, shoes and flowers take the foreground colours
export const pavingWeedGardens: PatternGenerator = {
  name: 'paving-weed-gardens',
  displayName: 'Paving Weed Gardens',
  description:
    'Slabs, bricks and hexagons lie in lanes, and gardens grow in all the gaps: a dandelion is a palm for ants, moss is a park with a bench, a beetle mows, a snail lives at number nothing, and large shoes step carefully over.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stoneSize = getParam(options, paramDefs, 'stoneSize');
    const growth = getParam(options, paramDefs, 'growth');
    const tinyLife = getParam(options, paramDefs, 'tinyLife');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.19 * stoneSize, 74);
    const tint: Tint = (hue, level) => near(look, hue, level);
    const [slideX, slideY, turnScene, turnBig, lean] = rolls(forkRand(rand), 5);
    const stoneAt = forkPlaces(rand);
    const mossAt = forkPlaces(rand);
    const lifeAt = forkPlaces(rand);
    const bigAt = forkPlaces(rand);

    const frame = enterVisibleFrame(ctx, options);
    const earth = night ? lerpColor(ink, tint(150, 0.4), 0.3) : lerpColor(ink, tint(140, 0.35), 0.45);
    ctx.fillStyle = earth;
    ctx.fillRect(-1, -1, frame.width + 2, frame.height + 2);
    ctx.translate(frame.width / 2, frame.height / 2);
    ctx.scale(unit, unit);
    ctx.rotate((lean - 0.5) * 0.09);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [frame.width / 2 / unit + frame.height / unit * 0.03, frame.height / 2 / unit + frame.width / unit * 0.03];

    const [stem, leaf] = [tint(130, night ? 0.46 : 0.34), tint(110, night ? 0.6 : 0.52)];
    const greens = [stem, leaf, tint(140, night ? 0.4 : 0.44)];
    const slabs = night
      ? [lerpColor(ink, pale, 0.34), lerpColor(ink, tint(215, 0.5), 0.52), lerpColor(ink, tint(290, 0.5), 0.45)]
      : [lerpColor(pale, tint(40, 0.8), 0.3), lerpColor(pale, tint(215, 0.55), single ? 0.2 : 0.34), lerpColor(pale, tint(25, 0.6), 0.3)];
    const bricks = [tint(14, night ? 0.42 : 0.56), tint(8, night ? 0.36 : 0.48), tint(24, night ? 0.48 : 0.64)];
    const hexes = [tint(210, night ? 0.36 : 0.5), lerpColor(tint(210, night ? 0.36 : 0.5), pale, night ? 0.2 : 0.45), tint(45, night ? 0.5 : 0.76)];

    /** A stone: rounded, with a light edge above and sometimes a crack */
    const stone = (color: string, dots: readonly Dot[], own: Rand, broad: number) => {
      const [tone, crack, a, b, c1] = rolls(own, 5);
      const fill = tone < 0.5 ? deep(look, color, (0.5 - tone) * 0.2) : light(look, color, (tone - 0.5) * 0.24);
      const [cx, cy] = [dots.reduce((sum, d) => sum + d[0], 0) / dots.length, dots.reduce((sum, d) => sum + d[1], 0) / dots.length];
      const r = Math.min(0.09, broad * 0.16);
      const trace = (c: Ctx) => {
        const last = dots[dots.length - 1];
        c.moveTo((last[0] + dots[0][0]) / 2, (last[1] + dots[0][1]) / 2);
        for (const [k, dot] of dots.entries()) { const next = dots[(k + 1) % dots.length]; c.arcTo(dot[0], dot[1], next[0], next[1], r); }
        c.closePath();
      };
      pen.form(fill, trace);
      pen.clip(trace, () => {
        pen.stroke(withAlpha(pale, night ? 0.16 : 0.5), 0.05, (c) => { trace(c); });
        if (broad > 0.5) for (let k = 0; k < 4; k++) pen.disc(withAlpha(ink, 0.16), cx + (wrapIndex(Math.floor(a * 97) + k * 37, 97) / 97 - 0.5) * broad, cy + (wrapIndex(Math.floor(b * 89) + k * 31, 89) / 89 - 0.5) * broad * 0.8, 0.016 + (k % 2) * 0.008);
        if (crack < (broad > 0.5 ? 0.34 : 0.1)) {
          const angle = c1 * TAU;
          const at = (t: number, side: number): Dot => [cx + Math.cos(angle) * broad * t - Math.sin(angle) * side, cy + Math.sin(angle) * broad * t + Math.cos(angle) * side];
          pen.line(withAlpha(ink, 0.55), 0.028, at(1.1, 0), at(0.62, 0.06), at(0.4, -0.05), at(0.12, 0.05), at(-0.1, -0.02));
          pen.line(withAlpha(ink, 0.55), 0.018, at(0.4, -0.05), at(0.3, -0.2), at(0.36, -0.32));
        }
      });
    };

    // ── Moss fills the gaps first and the stones cover the rest
    const [tallSlab, tallBrick, tallHex, gap] = [2.36, 1.44, 1.62, 0.13];
    const period = tallSlab + tallBrick + tallHex;
    const top0 = -halfY - slideY * period;
    const grid = 0.2;
    for (let i = Math.floor(-halfX / grid) - 1; i <= halfX / grid + 1; i++) for (let j = Math.floor(-halfY / grid) - 1; j <= halfY / grid + 1; j++) {
      const roll = mossAt(i, j)();
      if (roll < 0.12 + growth * 0.86) pen.disc(greens[Math.floor(roll * 91) % 3], (i + 0.5) * grid, (j + 0.5) * grid, 0.14);
    }

    const lines: { y: number; id: number }[] = [];
    for (let block = 0; top0 + block * period < halfY + 1; block++) {
      const y0 = top0 + block * period;
      // Large slabs in half bond
      for (let r = 0; r < 2; r++) {
        const [y, h] = [y0 + (r * tallSlab) / 2, tallSlab / 2];
        const w = 1.62;
        for (let i = Math.floor(-halfX / w) - 2; i <= halfX / w + 1; i++) {
          const x = (i + slideX + r * 0.5) * w;
          stone(slabs[wrapIndex(i * 2 + r + block, 3)], [[x + gap / 2, y + gap / 2], [x + w - gap / 2, y + gap / 2], [x + w - gap / 2, y + h - gap / 2], [x + gap / 2, y + h - gap / 2]], stoneAt(i, block * 100 + r), 1);
        }
        lines.push({ y: y + h, id: block * 4 + r });
      }
      // Bricks in a herringbone
      const y1 = y0 + tallSlab;
      const b = 0.36;
      pen.clip((c) => c.rect(-halfX - 1, y1 + gap / 2, halfX * 2 + 2, tallBrick - gap), () => {
        for (let i = Math.floor(-halfX / b) - 2; i <= halfX / b + 1; i++) for (let j = -1; j < tallBrick / b; j++) {
          const kind = wrapIndex(i - j, 4);
          if (kind !== 0 && kind !== 3) continue;
          const [w, h] = kind ? [b, b * 2] : [b * 2, b];
          const [x, y] = [i * b, y1 + j * b];
          const g = 0.032;
          stone(bricks[wrapIndex(i * 3 + j * 5, 3)], [[x + g, y + g], [x + w - g, y + g], [x + w - g, y + h - g], [x + g, y + h - g]], stoneAt(i, block * 100 + 10 + j), 0.34);
        }
      });
      lines.push({ y: y1 + tallBrick, id: block * 4 + 2 });
      // Hexagons
      const y2 = y1 + tallBrick;
      const s = tallHex / 3;
      pen.clip((c) => c.rect(-halfX - 1, y2 + gap / 2, halfX * 2 + 2, tallHex - gap), () => {
        const w = s * Math.sqrt(3);
        for (let j = 0; j < 3; j++) for (let i = Math.floor(-halfX / w) - 1; i <= halfX / w + 1; i++) {
          const [cx, cy] = [(i + (j % 2) * 0.5) * w, y2 + j * s * 1.5];
          stone(hexes[wrapIndex(i + (j % 2 ? 2 : j), 3)], Array.from({ length: 6 }, (_, k) => polar(s - 0.055, (k / 6) * TAU + Math.PI / 6, cx, cy)), stoneAt(i, block * 100 + 20 + j), 0.5);
        }
      });
      lines.push({ y: y2 + tallHex, id: block * 4 + 3 });
    }

    for (const { y } of lines) for (let k = Math.floor(-halfX / 0.19); k <= halfX / 0.19; k++) {
      const x = k * 0.19;
      pen.line(greens[wrapIndex(k, 3)], 0.03, [x, y + 0.05], [x + (wrapIndex(k, 5) - 2) * 0.02, y - 0.06 - wrapIndex(k * 5, 7) * 0.024 * growth]);
    }

    // ── The large ones
    const bigs: { x: number; y: number; kind: number; own: Rand; flip: boolean }[] = [];
    const [stepX, stepY] = [4.3, 3.3];
    for (let j = Math.floor(-halfY / stepY) - 1; j <= halfY / stepY + 1; j++) for (let i = Math.floor(-halfX / stepX) - 1; i <= halfX / stepX + 1; i++) {
      const own = bigAt(i, j);
      const [dx, dy, flip] = rolls(own, 3);
      const kind = wrapIndex(i + j * 2 + Math.floor(turnBig * 5), 5);
      bigs.push({ x: (i + slideX + (j % 2) * 0.5 + (dx - 0.5) * 0.24) * stepX, y: (j + slideY + (dy - 0.5) * 0.2) * stepY, kind, own: forkRand(own), flip: flip < 0.5 });
    }
    const shoeUp = (p: Pen, color: string, sole: string, trousers: string, sock: string, laces: boolean) => { // Seen from above, the toe is up
      const trace = (c: Ctx) => { c.moveTo(-0.27, 0.5); c.bezierCurveTo(-0.3, 0.1, -0.42, -0.2, -0.36, -0.6); c.bezierCurveTo(-0.28, -1.02, 0.3, -1.02, 0.36, -0.56); c.bezierCurveTo(0.38, -0.2, 0.28, 0.1, 0.27, 0.5); c.bezierCurveTo(0.22, 0.76, -0.22, 0.76, -0.27, 0.5); };
      p.stroke(ink, 0.17, trace);
      p.stroke(sole, 0.13, trace);
      p.form(color, trace);
      p.arc(deep(look, color, 0.35), 0.03, 0, -0.42, 0.3, Math.PI * 1.08, Math.PI * 1.92);
      if (laces) {
        p.poly(light(look, color, 0.3), [[-0.13, -0.36], [0.13, -0.36], [0.16, 0.2], [-0.16, 0.2]]);
        for (const y of [-0.28, -0.14, 0]) for (const d of [-1, 1]) p.line(pale, 0.045, [-0.17 * d, y], [0.17 * d, y + 0.1]);
        for (const d of [-1, 1]) p.curve(pale, 0.04, [[0, 0.02], [d * 0.22, -0.1], [d * 0.24, 0.08], [0, 0.04]]);
      } else p.line(deep(look, color, 0.4), 0.07, [-0.3, -0.06], [0, -0.02], [0.3, -0.06]);
      p.ball(sock, 0, 0.36, 0.25, 0.23);
      p.ball(trousers, 0, 0.56, 0.4, 0.38);
      p.arc(light(look, trousers, 0.4), 0.022, 0, 0.56, 0.35, 0, TAU);
      p.ball(deep(look, trousers, 0.24), 0, 0.58, 0.28, 0.26, 0, 0);
      p.curve(light(look, trousers, 0.2), 0.03, [[-0.02, 0.36], [0.03, 0.5], [0, 0.78]]);
    };

    for (const { x, y, kind, own, flip } of bigs) {
      const guest = wearOf(look, own, slabs[0]);
      const [hueRoll, turn] = rolls(own, 2);
      if (Math.abs(x) > halfX + 1.8 || Math.abs(y) > halfY + 2.2 || kind === 1 || kind === 4) continue;
      const color = tint([4, 45, 200, 290][Math.floor(hueRoll * 4)], 0.5);
      if (kind === 0) pen.at(x, y + 1.0, 2.35, (p) => {
        p.disc(withAlpha(ink, 0.25), 0.02, 0.01, 0.34, 0.05);
        drawPerson(p, { ...guest, child: false, cut: 'trousers', specs: true, low: tint(215, 0.36), top: distinct(slabs[0], [tint(4, 0.5), tint(140, 0.4)], 60), cloth: 1 }, { ...KNEELS, neck: [0.06, -0.42], hands: [[0.24, -0.12], [0.33, -0.12]], nod: 0.18 }, { mood: 'calm', hat: strawHat(tint(45, 0.78), tint(4, 0.5)), torso: (q) => q.box(tint(140, 0.4), -0.065, 0.12, 0.13, 0.2, 0.03) });
        for (const d of [-0.012, 0.012]) p.line(ink, 0.011, [0.33, -0.12], [0.41 + d, -0.02]);
        for (const [a, h] of [[-0.02, 0.05], [0, 0.07], [0.02, 0.05]]) p.line(leaf, 0.012, [0.41, 0.03], [0.41 + a, 0.03 - h]);
        p.at(-0.34, 0.03, 1, (q) => { q.poly(tint(14, 0.5), [[-0.07, -0.12], [0.07, -0.12], [0.05, 0.0], [-0.05, 0.0]]); for (const a of [-0.05, 0, 0.05]) q.line(leaf, 0.014, [a * 0.6, -0.12], [a * 1.4, -0.2]); });
      }, 0, flip);
      else for (const s of [-1, 1]) pen.at(x + s * 0.5, y - (s > 0 ? 0.62 : 0), 1, (p) => {
        p.disc(withAlpha(ink, 0.28), 0.1, 0.06, 0.44, 0.86);
        shoeUp(p, color, kind === 2 ? pale : tint(30, 0.4), distinct(slabs[0], [tint(215, 0.34), tint(28, 0.36)], 80), kind === 2 ? pale : tint(45, 0.74), kind === 2);
      }, (turn - 0.5) * 0.5 + s * 0.1);
    }
    const busy = (x: number, y: number) => bigs.some(({ x: bx, y: by, kind, flip }) => {
      if (kind === 1 || kind === 4) return false;
      if (kind === 0) return Math.abs(x - bx - (flip ? -0.1 : 0.1)) < 1.35 && y > by - 0.5 && y < by + 1.9;
      return Math.abs(x - bx) < 1.4 && y > by - 1.6 && y < by + 1.6;
    });

    // ── Gardens on every line between the stones
    const every = 1.32;
    for (const { y, id } of lines) {
      if (y < -halfY - 0.3 || y > halfY + 1.3) continue;
      for (let i = Math.floor(-halfX / every) - 1; i <= halfX / every + 1; i++) {
        const own = lifeAt(i, id);
        const [show, dx, flip, kind, kind2, hue, h1, h2] = rolls(own, 8);
        const x = (i + 0.5 + wrapIndex(id, 2) * 0.5 + (dx - 0.5) * 0.24) * every;
        const site = (p: Pen): Site => ({ pen: p, tint, stem, leaf, dark: night ? tint(20, 0.3) : ink });
        if (busy(x, y)) continue;
        const color = tint([4, 45, 290, 345, 210][Math.floor(hue * 5)], 0.58);
        if (show < tinyLife * 0.72) {
          const scene = SCENES[wrapIndex(i * 5 + id * 3 + Math.floor(turnScene * SCENES.length), SCENES.length)];
          pen.disc(withAlpha(ink, 0.2), x + 0.04, y + 0.03, 0.56, 0.05);
          pen.at(x, y, 0.94, (p) => scene(site(p)), 0, flip < 0.5);
        } else for (const [k, roll, high] of [[-1, kind, h1], [1, kind2, h2]]) if (wrapIndex(Math.floor(roll * 53), 10) < 1 + growth * 10) pen.at(x + k * 0.3, y + 0.02, 1.05, (p) => PLANTS[Math.floor(roll * 10)](site(p), mix(0.36, 0.72, high) * (0.7 + growth * 0.45), color), 0, flip < 0.5);
      }
    }
    ctx.restore();
  },
};
