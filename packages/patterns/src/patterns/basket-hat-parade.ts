import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'basketSize', label: 'Basket Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'weaveDesigns', label: 'Weave Designs', min: 3, max: 12, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'wearers', label: 'Wearers', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Paint = string | CanvasGradient;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

/** The item at any place of an endless row, also before its start */
const ring = <T,>(list: readonly T[], index: number): T => list[wrapIndex(index, list.length)];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, from = 0, to = 1) => Math.max(from, Math.min(to, value));
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];

/** Counts through the repeats of a row that can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.floor((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.ceil((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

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
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#8f5c40', '#d9a07a', '#6f4532', '#c98c61', '#f0b994', '#a86f4c'] : tones([0.98, 0.7, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#a85f30', '#d9a24e', '#26211f'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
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

/** Strong colours of the palette, one after the other, at the given brightnesses */
const tonesOf = (look: Look, levels: readonly number[], start = 0): string[] =>
  levels.map((level, i) => (look.single ? lerpColor(look.ink, look.pale, level) : toned(look, ring(look.brights, i + start), level)));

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
    readonly rim = 0.012,
  ) {}
  /** The same drawing plane moved, turned and scaled. Small things get a slightly thinner rim. */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim / size ** 0.75) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim * 2, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.74) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: Paint, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string, more: number) => {
      ctx.fillStyle = fill;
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
    if (rim > 0) paint(deep(look, color, 0.74), Math.max(rim, 0.6 / pixel));
    paint(color, 0);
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
    ctx.strokeStyle = color;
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

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'chef' | 'sailor' | 'turban' | 'beret' | 'topper' | 'brim' | 'party';

type Mood = 'smile' | 'open' | 'closed' | 'sour' | 'laugh' | 'calm' | 'blow';

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  hat: Hat;
  cap: string;
  /** Hair: 0 short, 1 bun, 2 long, 3 tails, 4 curls, 5 bob, 6 bald with a fringe of hair, 7 side parting */
  style: number;
  /** 0 none, 1 moustache, 2 full */
  beard: number;
  cut: 'trousers' | 'shorts' | 'skirt' | 'dress' | 'coat' | 'robe';
  /** Length of the sleeves, from 0 to 1 */
  sleeve: number;
  /** 0 plain, 1 stripes, 2 dots, 3 waistcoat, 4 one broad stripe, 5 checks, 6 leaves */
  cloth: number;
  /** Width of the body, 1 is slim */
  wide: number;
  child: boolean;
  specs: boolean;
}

/** Clothes that stand out from the skin and from what lies behind */
function wearOf(look: Look, rand: Rand, behind: string, change: Partial<Wear> = {}, colors: readonly string[] = look.brights): Wear {
  const own = rolls(rand, 18);
  const { pale, ink } = look;
  const clear = (color: string) => contrastRatio(color, behind) >= 1.3;
  const shown = [...colors, pale].filter(clear);
  const pool = shown.length > 0 ? shown : [clear(pale) ? pale : ink];
  const skin = pick(look.skins, own[0]);
  const top = change.top ?? distinct(skin, [pick(pool, own[1]), pick(pool, own[2]), ...pool, pale, ink], 92);
  const low = distinct(top, [pick(pool, own[3]), clear(ink) ? lerpColor(ink, pale, 0.12) : pale, pick(pool, own[4]), pale, ink], 85);
  const cut = pick(['trousers', 'trousers', 'skirt', 'dress', 'coat', 'shorts'] as const, own[8]);
  const child = change.child ?? own[11] < 0.22;
  const old = own[13] < 0.16;
  const hair = distinct(skin, [old ? lerpColor(ink, pale, 0.74) : pick(look.hairs, own[5]), ...look.hairs, ink], 55);
  return {
    skin,
    hair,
    top,
    low,
    trim: distinct(top, [pick(pool, own[6]), pale, ink], 85),
    shoe: distinct(low, [clear(ink) ? ink : pale, pick(pool, own[7]), pale], 60),
    hat: 'none',
    cap: distinct(hair, [pick(colors, own[17]), ...colors, pale], 80),
    style: Math.floor(own[9] * 8),
    beard: (cut === 'trousers' || cut === 'shorts') && !child && own[12] < 0.45 ? 1 + Math.floor((own[12] / 0.45) * 2) : 0,
    cut,
    sleeve: own[16] < 0.4 ? 0.42 : 1,
    cloth: Math.floor(own[10] * 7),
    wide: 0.95 + own[14] ** 1.6 * 0.5,
    child,
    specs: own[15] < 0.15,
    ...change,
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
  /** Stretched toes */
  point?: boolean;
}

interface Extras {
  mood?: Mood;
  /** Drawn on the head (radius one), on the chest, behind the back, or in the hands; the pen stands at that place */
  hat?: (pen: Pen) => void;
  torso?: (pen: Pen) => void;
  behind?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  /** Between the body and the arm in front */
  lap?: (pen: Pen) => void;
  /** A bold print on the clothes, kept inside their outline */
  print?: (pen: Pen) => void;
  /** An animal's head instead of a person's; radius one */
  head?: (pen: Pen, face: number, mood: Mood) => void;
}

function drawHat(pen: Pen, hat: Hat, color: string, face: number, back: boolean) {
  const { look } = pen;
  const s = back ? 0 : face * 0.3;
  const dome = (low = -0.36, high = -1.55) => (c: Ctx) => {
    c.moveTo(-1.06, low);
    c.bezierCurveTo(-1.12, high, 1.12, high, 1.06, low);
    c.quadraticCurveTo(0, low - 0.2, -1.06, low);
    c.closePath();
  };
  const band = distinct(color, [near(look, 4, 0.42), look.ink, look.pale], 80);
  if (hat === 'cap') {
    pen.form(color, dome());
    if (!back) pen.form(deep(look, color, 0.24), (c) => {
      c.moveTo(-0.74 + face * 0.5, -0.5);
      c.quadraticCurveTo(face * 1.3, -0.12, 0.74 + face * 0.5, -0.5);
      c.quadraticCurveTo(face * 0.8, -0.74, -0.74 + face * 0.5, -0.5);
    });
    pen.ball(deep(look, color, 0.24), 0, -1.25, 0.11, 0.08, 0, 0);
  } else if (hat === 'bobble') {
    pen.form(color, dome(-0.36, -1.8));
    pen.clip(dome(-0.36, -1.8), () => pen.curve(light(look, color, 0.5), 0.2, [[-1.1, -0.86], [0, -1.02], [1.1, -0.86]]));
    pen.limb(light(look, color, 0.4), [[-1.04, -0.42], [0, -0.58], [1.04, -0.42]], [0.17, 0.17, 0.17]);
    pen.ball(light(look, color, 0.5), 0, -1.55, 0.32);
  } else if (hat === 'straw' || hat === 'brim') {
    const flat = hat === 'straw' ? 1.7 : 1.4;
    pen.ball(color, 0, -0.52, flat, 0.34);
    const crown = (c: Ctx) => {
      c.moveTo(-0.84, -0.56);
      c.bezierCurveTo(-0.84, hat === 'straw' ? -1.6 : -1.9, 0.84, hat === 'straw' ? -1.6 : -1.9, 0.84, -0.56);
      c.quadraticCurveTo(0, -0.38, -0.84, -0.56);
      c.closePath();
    };
    pen.form(color, crown);
    pen.clip(crown, () => pen.curve(band, 0.24, [[-0.9, -0.72], [0, -0.54], [0.9, -0.72]]));
  } else if (hat === 'topper') {
    pen.ball(color, 0, -0.6, 1.36, 0.28);
    pen.form(color, (c) => {
      c.moveTo(-0.78, -0.62);
      c.lineTo(-0.86, -1.95);
      c.quadraticCurveTo(0, -2.12, 0.86, -1.95);
      c.lineTo(0.78, -0.62);
      c.quadraticCurveTo(0, -0.42, -0.78, -0.62);
      c.closePath();
    });
    pen.curve(band, 0.2, [[-0.72, -0.78], [0, -0.6], [0.72, -0.78]]);
  } else if (hat === 'chef') {
    for (const [x, y, r] of [[-0.62, -1.42, 0.5], [0.62, -1.42, 0.5], [0, -1.66, 0.6]]) pen.ball(color, x, y, r);
    pen.box(color, -0.8, -1.36, 1.6, 0.9, 0.1);
    pen.flat(color, -0.7, -1.5, 1.4, 0.4);
    for (const x of [-0.36, 0.02, 0.4]) pen.line(deep(look, color, 0.22), 0.05, [x, -1.2], [x, -0.72]);
  } else if (hat === 'sailor') {
    pen.blob(color, [[-0.94, -0.72], [-1.24, -1.1], [-0.6, -1.42], [0.6, -1.42], [1.24, -1.1], [0.94, -0.72]]);
    pen.limb(band, [[-0.98, -0.46], [0, -0.62], [0.98, -0.46]], [0.15, 0.15, 0.15]);
    pen.ball(near(look, 4, 0.42), 0, -1.42, 0.18);
  } else if (hat === 'beret') {
    pen.blob(color, [[-1.0, -0.5], [-1.3 + s, -0.96], [-0.3, -1.42], [0.9 + s, -1.24], [1.3 + s, -0.76], [1.0, -0.5], [0, -0.66]]);
    pen.line(deep(look, color, 0.4), 0.12, [0, -1.4], [0.06, -1.6]);
  } else if (hat === 'turban') {
    pen.blob(color, [[-1.1, -0.34], [-1.2, -1], [-0.5, -1.55], [0.5, -1.55], [1.2, -1], [1.1, -0.34], [0, -0.6]]);
    for (const k of [0, 1, 2]) pen.curve(deep(look, color, 0.35), 0.06, [[-1.05 + k * 0.2, -0.5 - k * 0.32], [k * 0.14, -0.72 - k * 0.3], [1 - k * 0.08, -0.62 - k * 0.3]]);
  } else if (hat === 'scarf') {
    if (back) pen.poly(color, [[-1.06, -0.4], [-0.6, -1.2], [0.6, -1.2], [1.06, -0.4], [0, 0.7]]);
    else {
      pen.form(color, (c) => {
        c.moveTo(-1.04, 0.1);
        c.bezierCurveTo(-1.3, -1.5, 1.3, -1.5, 1.04, 0.1);
        c.quadraticCurveTo(0.7, -0.62 , s, -0.66);
        c.quadraticCurveTo(-0.7, -0.62, -1.04, 0.1);
        c.closePath();
      });
      if (pen.pixel > 12) for (const x of [-0.6, 0, 0.6]) pen.disc(band, x, -0.92 + Math.abs(x) * 0.2, 0.09);
    }
  } else if (hat === 'band') pen.curve(color, 0.24, [[-0.96, -0.32], [s * 0.5, -0.58], [0.96, -0.32]]);
  else if (hat === 'party') {
    const cone: readonly Dot[] = [[-0.56, -0.74], [0.1, -2.1], [0.62, -0.72]];
    pen.poly(color, cone);
    pen.clip((c) => cone.forEach((dot) => c.lineTo(...dot)), () => {
      for (const y of [-0.92, -1.36, -1.8]) pen.line(band, 0.14, [-0.8, y + 0.16], [0.8, y - 0.16]);
    });
    pen.ball(light(look, color, 0.6), 0.1, -2.12, 0.2);
  }
}

/** A head of radius one. `face` turns it from -1 to 1. */
function drawHead(pen: Pen, wear: Pick<Wear, 'skin' | 'hair' | 'style' | 'beard' | 'specs' | 'hat' | 'cap'>, face: number, back = false, mood: Mood = 'smile', more?: (pen: Pen) => void) {
  const { look } = pen;
  const { skin, hair, beard, specs, hat, cap } = wear;
  const covered = hat === 'chef' || hat === 'turban' || hat === 'scarf';
  const style = covered && (wear.style === 1 || wear.style === 4) ? 0 : wear.style;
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
    drawHat(pen, hat, cap, face, true);
    more?.(pen);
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
  // Coloured frames with tinted glass
  const frame = distinct(skin, [near(look, 8, 0.36), near(look, 215, 0.3), line], 80);
  for (const x of [a, b]) {
    pen.disc(blush, x + (x < s ? -0.2 : 0.2) * (1 - Math.abs(face) * 0.5), 0.36, mood === 'blow' ? 0.24 : 0.17, mood === 'blow' ? 0.2 : 0.12);
    if (mood === 'closed' || mood === 'laugh' || mood === 'blow') pen.arc(line, 0.09, x, eyeY + (mood === 'laugh' ? 0.08 : -0.06), 0.14, (mood === 'laugh' ? 1.1 : 0.1) * Math.PI, (mood === 'laugh' ? 1.9 : 0.9) * Math.PI);
    else pen.disc(line, x, eyeY, 0.1, 0.13);
    if (specs) pen.form(withAlpha(near(look, 200, 0.55), 0.4), (c) => c.ellipse(x, eyeY + 0.02, 0.27, 0.25, 0, 0, TAU), 0.05, frame);
  }
  if (specs) pen.line(frame, 0.09, [a + 0.24, eyeY], [b - 0.24, eyeY]);
  pen.disc(lerpColor(skin, look.ink, 0.2), s * 1.35, 0.22, 0.1, 0.075);
  const y = beard ? 0.7 : 0.56;
  if (beard === 2) {
    pen.blob(hair, [[-0.96, 0.16], [-0.66, 0.5], [s, 0.36], [0.66, 0.5], [0.96, 0.16], [0.84, 0.94], [s, 1.4], [-0.84, 0.94]]);
    pen.disc(skin, s, 0.68, 0.3, 0.17);
  }
  if (beard === 1) for (const side of [-1, 1]) pen.limb(hair, [[s + side * 0.05, 0.4], [s + side * 0.34, 0.46], [s + side * 0.6, 0.26]], [0.12, 0.12, 0.04], 0.025);
  if (mood === 'open' || mood === 'blow') pen.disc(line, s, y + 0.02, mood === 'blow' ? 0.09 : 0.15, mood === 'blow' ? 0.09 : 0.17);
  else if (mood === 'laugh') pen.form(line, (c) => {
    c.moveTo(s - 0.3, y - 0.1);
    c.quadraticCurveTo(s, y - 0.02, s + 0.3, y - 0.1);
    c.quadraticCurveTo(s, y + 0.44, s - 0.3, y - 0.1);
  }, 0);
  else if (mood === 'sour') pen.arc(line, 0.09, s, y + 0.2, 0.22, 1.2 * Math.PI, 1.8 * Math.PI);
  else if (mood === 'calm') pen.line(line, 0.09, [s - 0.16, y], [s + 0.16, y]);
  else pen.arc(line, 0.09, s, y - 0.2, 0.26, 0.16 * Math.PI, 0.84 * Math.PI);
  drawHat(pen, hat, cap, face, false);
  more?.(pen);
}

/** Fewer and simpler forms, for people of a few pixels */
function drawTinyPerson(pen: Pen, wear: Wear, { hip, neck, hands, feet }: Pose, extra: Extras) {
  const { skin, hair, top, low, cut, hat, cap, child } = wear;
  if (extra.behind) pen.at(neck[0], neck[1], 1, extra.behind);
  for (const i of [0, 1]) pen.line(cut === 'trousers' || cut === 'coat' ? low : skin, 0.09, hip, feet[i]);
  if (cut !== 'trousers' && cut !== 'shorts') pen.facet(cut === 'skirt' ? low : top, [hip[0] - 0.07, hip[1] - 0.08], [hip[0] + 0.07, hip[1] - 0.08], [hip[0] + 0.15, hip[1] + (cut === 'robe' ? 0.38 : 0.24)], [hip[0] - 0.15, hip[1] + (cut === 'robe' ? 0.38 : 0.24)]);
  pen.line(top, 0.17, between(neck, hip, 0.2), between(neck, hip, 0.9));
  const size = child ? 0.13 : 0.105;
  const far = Math.hypot(neck[0] - hip[0], neck[1] - hip[1]) || 1;
  const [x, y] = [neck[0] + ((neck[0] - hip[0]) / far) * size, neck[1] + ((neck[1] - hip[1]) / far) * size];
  pen.disc(hat === 'none' ? hair : cap, x, y - size * 0.3, size * 1.1);
  pen.disc(skin, x, y + size * 0.15, size * 0.88, size * 0.84);
  if (extra.hat) pen.at(x, y, size, extra.hat);
  for (const i of [0, 1]) {
    pen.line(top, 0.07, between(neck, hip, 0.15), hands[i]);
    const held = extra.held?.[i];
    if (held) pen.at(hands[i][0], hands[i][1], 1, held);
  }
}

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  if (pen.pixel < 24 && !extra.head) return drawTinyPerson(pen, wear, pose, extra);
  const { look } = pen;
  const { skin, top, low, trim, shoe, cut, cloth, wide, child, sleeve } = wear;
  const { hip, neck, hands, feet, face, back = false, nod = 0, arms = [1, -1], legs = [-1, -1], point = false } = pose;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  /** A place on the torso: along the spine from neck (0) to hip (1), and across it */
  const on = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across * wide, neck[1] + uy * along - (ux / spine) * across * wide];
  const slim = 1 - Math.abs(face) * 0.3;
  const lean = Math.atan2(-ux, uy);
  const bare = cut !== 'trousers' && cut !== 'coat';
  const thick = 0.75 + wide * 0.25;
  const leg = (i: 0 | 1) => {
    const start = on(1, (i ? 1 : -1) * 0.036);
    const foot: Dot = [feet[i][0], feet[i][1] - 0.035];
    const knee = legs[i] ? elbow(start, foot, 0.225, 0.225, legs[i]) : between(start, foot, 0.5);
    pen.limb(bare ? skin : low, [start, knee, foot], (bare ? [0.04, 0.034, 0.025] : [0.054, 0.046, 0.036]).map((w) => w * thick));
    if (cut === 'shorts') pen.limb(low, [start, between(start, knee, 0.8)], [0.056 * thick, 0.056 * thick]);
    const [x, y] = foot;
    if (point) {
      const [dx, dy] = [foot[0] - knee[0], foot[1] - knee[1]];
      const far = Math.hypot(dx, dy) || 1;
      pen.limb(shoe, [foot, [x + (dx / far) * 0.08, y + (dy / far) * 0.08]], [0.032, 0.016]);
    } else if (Math.abs(face) < 0.3) pen.ball(shoe, x + (i ? 0.012 : -0.012), y + 0.014, 0.048, 0.03);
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
    const tone = face && i === (face > 0 ? 0 : 1) ? deep(look, top, 0.16) : top;
    if (sleeve < 0.9) pen.limb(skin, [start, joint, hand], [0.034 * thick, 0.029 * thick, 0.023]);
    if (sleeve > 0.6) pen.limb(tone, [start, joint, between(joint, hand, 0.74)], [0.042 * thick, 0.035 * thick, 0.031]);
    else if (sleeve > 0) pen.limb(tone, [start, between(start, joint, sleeve * 1.7)], [0.043 * thick, 0.041 * thick]);
    pen.ball(skin, hand[0], hand[1], 0.031);
    const held = extra.held?.[i];
    if (held) pen.at(hand[0], hand[1], 1, held);
  };
  const [rear, front] = (face < 0 ? [1, 0] : [0, 1]) as [0 | 1, 0 | 1];
  if (extra.behind) pen.at(neck[0], neck[1], 1, extra.behind, lean);
  if (back) {
    arm(0);
    arm(1);
  } else if (face) arm(rear);
  leg(rear);
  leg(front);
  const [w0, w1] = [0.078 * slim, 0.072 * slim];
  const hem = cut === 'robe' ? 0.41 : cut === 'dress' ? 0.3 : cut === 'coat' ? 0.24 : cut === 'skirt' ? 0.22 : 0;
  const flare = cut === 'coat' ? 0.105 : cut === 'robe' ? 0.135 : 0.16;
  const sway = (feet[0][0] + feet[1][0]) / 2 - hip[0];
  // A skirt ends above the knees of somebody who sits
  const drop = Math.min(hem, Math.max(0.09, (Math.max(feet[0][1], feet[1][1]) - hip[1]) * (cut === 'robe' ? 0.9 : 0.62)));
  const wave = clamp(sway * 0.6, -0.2, 0.2);
  const skirt = (c: Ctx, from: number) => {
    const y = hip[1] + drop;
    c.moveTo(...on(from, -w1 * 0.95));
    c.quadraticCurveTo(hip[0] - 0.085 * wide, hip[1] + 0.02, hip[0] - flare * wide + wave, y);
    c.quadraticCurveTo(hip[0] + wave, y + 0.04, hip[0] + flare * wide + wave, y);
    c.quadraticCurveTo(hip[0] + 0.085 * wide, hip[1] + 0.02, ...on(from, w1 * 0.95));
    c.closePath();
  };
  const trunk = (c: Ctx) => {
    c.moveTo(...on(0.06, -w0));
    c.quadraticCurveTo(...on(-0.02, -w0 * 0.9), ...on(-0.03, -0.026));
    c.lineTo(...on(-0.03, 0.026));
    c.quadraticCurveTo(...on(-0.02, w0 * 0.9), ...on(0.06, w0));
    if (hem && cut !== 'skirt') {
      const [y, mid] = [hip[1] + drop, hip[0] + wave];
      c.quadraticCurveTo(...on(0.5, w0 * 1.02), ...on(0.74, w1 * 0.94));
      c.quadraticCurveTo(hip[0] + 0.088 * wide, hip[1] + 0.03, mid + flare * wide, y);
      c.quadraticCurveTo(mid, y + 0.04, mid - flare * wide, y);
      c.quadraticCurveTo(hip[0] - 0.088 * wide, hip[1] + 0.03, ...on(0.74, -w1 * 0.94));
    } else {
      c.quadraticCurveTo(...on(0.5, w0 * 1.08), ...on(1.04, w1 * 1.04));
      c.quadraticCurveTo(...on(1.1, 0), ...on(1.04, -w1 * 1.04));
    }
    c.quadraticCurveTo(...on(0.5, -w0 * 1.06), ...on(0.06, -w0));
    c.closePath();
  };
  pen.form(top, trunk);
  if (extra.print) pen.clip(trunk, () => pen.at(neck[0], neck[1], 1, extra.print!, lean));
  else if (pen.pixel > 45) pen.clip(trunk, () => {
    if (cloth === 1) for (const t of [0.2, 0.44, 0.68, 0.92, 1.16, 1.4, 1.64]) pen.line(trim, 0.026, on(t, -0.2), on(t, 0.2));
    if (cloth === 2) for (let i = 0; i < 40; i++) pen.disc(trim, ...on(0.12 + Math.floor(i / 5) * 0.21, ((i % 5) - 2) * 0.055 + (Math.floor(i / 5) % 2) * 0.026), 0.012);
    if (cloth === 3 && !back) pen.facet(trim, on(0, -0.045 + face * 0.02), on(0, 0.045 + face * 0.02), on(0.6, face * 0.03));
    if (cloth === 4) pen.facet(trim, on(0.32, -0.2), on(0.32, 0.2), on(0.56, 0.2), on(0.56, -0.2));
    if (cloth === 5) {
      for (const t of [0.14, 0.44, 0.74, 1.04, 1.34, 1.64]) pen.line(withAlpha(trim, 0.75), 0.03, on(t, -0.2), on(t, 0.2));
      for (const a of [-0.09, -0.03, 0.03, 0.09]) pen.line(withAlpha(trim, 0.75), 0.022, on(-0.1, a), on(2, a * 1.3));
    }
    if (cloth === 6) for (let i = 0; i < 24; i++) pen.disc(trim, ...on(0.1 + Math.floor(i / 4) * 0.26, ((i % 4) - 1.5) * 0.06 + (Math.floor(i / 4) % 2) * 0.03), 0.021, 0.009, i % 2 ? 0.7 : -0.7);
  });
  if (cut === 'skirt') pen.form(low, (c) => skirt(c, 0.78));
  if (cut === 'dress') pen.clip(trunk, () => pen.curve(trim, 0.024, [[hip[0] - flare * wide * 1.1 + wave, hip[1] + drop - 0.035], [hip[0] + wave, hip[1] + drop - 0.012], [hip[0] + flare * wide * 1.1 + wave, hip[1] + drop - 0.035]]));
  if (cut === 'coat') pen.line(trim, 0.024, on(0.86, -w1), on(0.86, w1));
  if ((cut === 'trousers' || cut === 'shorts') && top !== low) pen.clip(trunk, () => pen.facet(low, on(0.88, -0.2), on(0.88, 0.2), on(1.3, 0.2), on(1.3, -0.2)));
  if (extra.torso) pen.at(neck[0], neck[1], 1, extra.torso, lean);
  extra.lap?.(pen);
  pen.limb(skin, [on(0.04, 0), [neck[0] + Math.sin(lean) * 0.03, neck[1] - 0.04]], [0.028, 0.027], 0);
  const size = child ? 0.128 : 0.1;
  const tilt = lean * 0.6 + nod;
  pen.at(neck[0] + Math.sin(tilt) * size * 1.15 + face * 0.014, neck[1] + 0.012 - Math.cos(tilt) * size * 1.15, size, (head) => {
    if (!extra.head) return drawHead(head, wear, face, back, extra.mood ?? 'smile', extra.hat);
    extra.head(head, face, extra.mood ?? 'smile');
    extra.hat?.(head);
  }, tilt);
  if (!back) {
    if (!face) arm(0);
    arm(face ? front : 1);
  }
}

/** One step of a walk to the right; `phase` runs from 0 to 1 */
const stride = (phase: number, change: Partial<Pose> = {}, wide = 0.13): Pose => {
  const swing = Math.cos(phase * TAU);
  const lift = Math.abs(Math.sin(phase * TAU)) * 0.05;
  return { hip: [0, -0.47], neck: [0.02, -0.79], hands: [[-swing * 0.14, -0.5], [swing * 0.14, -0.5]], feet: [[swing * wide, swing > 0 ? 0 : -lift], [-swing * wide, swing > 0 ? -lift : 0]], face: 0.75, arms: [-1, -1], legs: [-1, -1], ...change };
};

// ── Bold prints for clothes, from the neck at (0, 0) down to 0.9 ─────────

const PRINTS: readonly ((pen: Pen, a: string, b: string) => void)[] = [
  // Big rounds
  (pen, a, b) => {
    for (let i = 0; i < 12; i++) {
      const [x, y] = [((i % 2) - 0.5) * 0.17 + (Math.floor(i / 2) % 2) * 0.085, 0.09 + Math.floor(i / 2) * 0.13];
      pen.disc(a, x, y, 0.058);
      pen.disc(b, x, y, 0.028);
    }
  },
  // Chevrons
  (pen, a, b) => {
    for (let i = 0; i < 7; i++) pen.line(i % 2 ? b : a, 0.045, [-0.24, 0.02 + i * 0.13], [-0.12, 0.11 + i * 0.13], [0, 0.02 + i * 0.13], [0.12, 0.11 + i * 0.13], [0.24, 0.02 + i * 0.13]);
  },
  // Leaves
  (pen, a, b) => {
    for (let i = 0; i < 18; i++) pen.disc(i % 3 ? a : b, ((i % 3) - 1) * 0.12 + (Math.floor(i / 3) % 2) * 0.05, 0.06 + Math.floor(i / 3) * 0.13, 0.055, 0.022, i % 2 ? 0.8 : -0.8);
  },
  // Broad stripes round the body
  (pen, a, b) => {
    for (let i = 0; i < 6; i++) pen.flat(i % 2 ? b : a, -0.3, 0.06 + i * 0.15, 0.6, i % 2 ? 0.035 : 0.075);
  },
  // Diamonds
  (pen, a, b) => {
    for (let i = 0; i < 15; i++) {
      const [x, y] = [((i % 3) - 1) * 0.15 + (Math.floor(i / 3) % 2) * 0.075, 0.08 + Math.floor(i / 3) * 0.15];
      pen.facet(a, [x - 0.066, y], [x, y - 0.075], [x + 0.066, y], [x, y + 0.075]);
      pen.facet(b, [x - 0.026, y], [x, y - 0.03], [x + 0.026, y], [x, y + 0.03]);
    }
  },
  // Long stripes with a border
  (pen, a, b) => {
    for (let i = -2; i <= 2; i++) pen.facet(i % 2 ? b : a, [i * 0.045 - 0.012, -0.05], [i * 0.045 + 0.012, -0.05], [i * 0.085 + 0.02, 0.9], [i * 0.085 - 0.02, 0.9]);
  },
];

// ── Animals ─────────

function drawCat(pen: Pen, fur: string, dark: string, pose: 'sit' | 'sleep' | 'walk' | 'reach') {
  const { look } = pen;
  const head = (x: number, y: number, shut = false) => pen.at(x, y, 0.24, (h) => {
    h.poly(fur, [[-0.95, -0.2], [-0.85, -1.35], [-0.2, -0.85], [0.2, -0.85], [0.85, -1.35], [0.95, -0.2]]);
    h.ball(fur, 0, 0, 1.02, 0.86);
    h.facet(fur, [-0.8, -0.2], [-0.7, -0.95], [0.7, -0.95], [0.8, -0.2]);
    if (shut) for (const side of [-1, 1]) h.arc(dark, 0.12, side * 0.42, -0.08, 0.2, 0.2, Math.PI - 0.2);
    else for (const side of [-1, 1]) h.disc(dark, side * 0.42, -0.02, 0.13, 0.2);
    h.facet(near(look, 350, 0.6), [-0.13, 0.22], [0.13, 0.22], [0, 0.38]);
    if (h.pixel > 16) for (const side of [-1, 1]) for (const dy of [0.22, 0.42]) h.line(dark, 0.05, [side * 0.55, dy], [side * 1.25, dy + (dy - 0.32) * 0.8]);
  }, 0, false, 0.1);
  if (pose === 'sleep') {
    pen.ball(fur, 0, -0.24, 0.52, 0.25);
    for (const x of [-0.14, 0.04, 0.22]) pen.curve(dark, 0.04, [[x, -0.47 + Math.abs(x) * 0.05], [x + 0.05, -0.38], [x + 0.03, -0.3]]);
    pen.limb(fur, [[-0.42, -0.14], [-0.4, -0.03], [0.05, -0.02], [0.26, -0.05]], [0.06, 0.07, 0.065, 0.05]);
    head(0.4, -0.24, true);
  } else if (pose === 'sit') {
    pen.limb(fur, [[-0.24, -0.08], [-0.5, -0.06], [-0.56, -0.3], [-0.46, -0.42]], [0.06, 0.06, 0.055, 0.04]);
    pen.form(fur, (c) => {
      c.moveTo(-0.3, 0);
      c.bezierCurveTo(-0.46, -0.4, -0.12, -0.5, -0.04, -0.78);
      c.lineTo(0.22, -0.78);
      c.quadraticCurveTo(0.3, -0.4, 0.26, 0);
      c.closePath();
    });
    pen.line(dark, 0.02, [0.12, 0], [0.12, -0.26]);
    head(0.1, -0.88);
  } else if (pose === 'walk') {
    pen.limb(fur, [[-0.4, -0.42], [-0.62, -0.56], [-0.6, -0.86], [-0.48, -0.94]], [0.05, 0.05, 0.05, 0.035]);
    for (const [x, to] of [[-0.3, -0.38], [0.22, 0.32]]) pen.limb(deep(look, fur, 0.2), [[x, -0.34], [to, 0]], [0.07, 0.05]);
    pen.blob(fur, [[-0.42, -0.5], [0, -0.52], [0.36, -0.56], [0.36, -0.3], [0, -0.24], [-0.4, -0.26]]);
    for (const [x, to] of [[-0.28, -0.2], [0.26, 0.18]]) pen.limb(fur, [[x, -0.34], [to, 0]], [0.075, 0.05]);
    for (const x of [-0.2, -0.02, 0.16]) pen.line(dark, 0.04, [x, -0.52], [x + 0.02, -0.4]);
    head(0.46, -0.68);
  } else {
    // Stands on its hind legs with a paw up
    pen.limb(fur, [[-0.1, -0.12], [-0.4, -0.04], [-0.6, -0.16], [-0.58, -0.36]], [0.05, 0.05, 0.05, 0.035]);
    pen.limb(fur, [[-0.04, -0.2], [0, 0]], [0.11, 0.06]);
    pen.limb(fur, [[0.08, -0.7], [0.32, -0.98], [0.36, -1.18]], [0.06, 0.05, 0.055]);
    pen.limb(fur, [[-0.06, -0.24], [0.02, -0.52], [0.06, -0.78]], [0.17, 0.14, 0.11]);
    pen.limb(fur, [[0.06, -0.7], [0.24, -0.6], [0.32, -0.7]], [0.06, 0.05, 0.05]);
    head(0.02, -0.98);
  }
}

function drawDog(pen: Pen, fur: string, dark: string, collar: string, sits = false) {
  const { look } = pen;
  if (sits) {
    pen.limb(fur, [[-0.26, -0.1], [-0.46, -0.16], [-0.54, -0.36]], [0.05, 0.05, 0.03]);
    pen.form(fur, (c) => {
      c.moveTo(-0.34, 0);
      c.bezierCurveTo(-0.42, -0.4, -0.06, -0.46, 0, -0.74);
      c.lineTo(0.24, -0.74);
      c.quadraticCurveTo(0.3, -0.36, 0.24, 0);
      c.closePath();
    });
  } else {
    pen.limb(fur, [[-0.42, -0.5], [-0.6, -0.66], [-0.62, -0.84]], [0.05, 0.045, 0.025]);
    for (const [x, to] of [[-0.34, -0.46], [0.24, 0.36]]) pen.limb(deep(look, fur, 0.22), [[x, -0.36], [to, 0]], [0.08, 0.05]);
    pen.blob(fur, [[-0.46, -0.56], [0, -0.56], [0.36, -0.66], [0.4, -0.36], [0.02, -0.28], [-0.42, -0.28]]);
    for (const [x, to] of [[-0.32, -0.24], [0.28, 0.18]]) pen.limb(fur, [[x, -0.38], [to, 0]], [0.085, 0.05]);
  }
  const [hx, hy] = sits ? [0.14, -0.86] : [0.46, -0.82];
  pen.line(collar, 0.07, [hx - 0.16, hy + 0.18], [hx + 0.06, hy + 0.2]);
  pen.blob(fur, [[hx - 0.2, hy - 0.12], [hx, hy - 0.22], [hx + 0.16, hy - 0.1], [hx + 0.42, hy - 0.02], [hx + 0.42, hy + 0.1], [hx + 0.1, hy + 0.18], [hx - 0.18, hy + 0.12]]);
  pen.ball(dark, hx + 0.42, hy, 0.05, 0.04, 0, 0);
  pen.disc(dark, hx + 0.1, hy - 0.06, 0.028, 0.036);
  pen.limb(deep(look, fur, 0.4), [[hx - 0.1, hy - 0.14], [hx - 0.2, hy + 0.04], [hx - 0.16, hy + 0.2]], [0.05, 0.075, 0.05]);
}

function drawHen(pen: Pen, body: string, red: string, gold: string) {
  const { look } = pen;
  pen.blob(body, [[-0.5, -0.62], [-0.3, -0.42], [0.06, -0.44], [0.16, -0.8], [0.34, -0.82], [0.42, -0.5], [0.3, -0.14], [-0.02, -0.02], [-0.32, -0.12]]);
  pen.blob(deep(look, body, 0.2), [[-0.28, -0.34], [0.04, -0.36], [0.06, -0.16], [-0.14, -0.14]]);
  for (const [x, y] of [[0.16, -0.86], [0.25, -0.9], [0.33, -0.84]] as const) pen.disc(red, x, y, 0.06);
  pen.poly(gold, [[0.38, -0.72], [0.54, -0.66], [0.38, -0.6]], 0.02);
  pen.disc(look.ink, 0.28, -0.7, 0.035);
}

// ── Baskets: the rim is at y = 0 and one unit wide, they grow upwards ─────────

interface Form {
  high: number;
  /** Half of the width from the rim (0) to the top (1) */
  half: (t: number) => number;
}

const FORMS = {
  cone: { high: 0.82, half: (t) => 0.5 - 0.42 * t ** 1.1 },
  hive: { high: 0.76, half: (t) => 0.5 * Math.sqrt(1 - t * t * 0.93) },
  drum: { high: 0.72, half: (t) => 0.4 + 0.08 * Math.sin(t * Math.PI) - 0.03 * t },
  brim: { high: 0.56, half: (t) => (t < 0.3 ? 0.72 - t * 1.1 : 0.39 - 0.3 * ((t - 0.3) / 0.7) ** 2.2) },
  pot: { high: 0.84, half: (t) => 0.33 + 0.23 * Math.sin((t * 0.94 + 0.06) * Math.PI) ** 1.2 - 0.1 * t },
  gourd: { high: 0.94, half: (t) => (t < 0.6 ? 0.36 + 0.14 * Math.sin((t / 0.6) * Math.PI) - 0.14 * (t / 0.6) : 0.22 + 0.08 * Math.sin(((t - 0.6) / 0.4) * Math.PI) - 0.06 * ((t - 0.6) / 0.4)) },
} satisfies Record<string, Form>;
type FormName = keyof typeof FORMS;
const FORM_NAMES = Object.keys(FORMS) as FormName[];

/** Motifs of one woven band, as polygons in a cell of one by one. The last number is the thread. */
type Motif = readonly { dots: readonly Dot[]; thread: 1 | 2 }[];
const MOTIFS = {
  plain: [],
  ring: [{ dots: [[0, 0], [1, 0], [1, 1], [0, 1]], thread: 1 }],
  line: [{ dots: [[0, 0], [1, 0], [1, 1], [0, 1]], thread: 2 }],
  peaks: [{ dots: [[0, 0], [1, 0], [0.5, 1]], thread: 1 }],
  fangs: [{ dots: [[0, 1], [1, 1], [0.5, 0]], thread: 2 }],
  zigzag: [{ dots: [[0, 0], [0.5, 0.55], [1, 0], [1, 0.45], [0.5, 1], [0, 0.45]], thread: 1 }],
  diamond: [{ dots: [[0, 0.5], [0.5, 0], [1, 0.5], [0.5, 1]], thread: 1 }, { dots: [[0.28, 0.5], [0.5, 0.28], [0.72, 0.5], [0.5, 0.72]], thread: 2 }],
  check: [{ dots: [[0, 0], [0.5, 0], [0.5, 0.5], [0, 0.5]], thread: 1 }, { dots: [[0.5, 0.5], [1, 0.5], [1, 1], [0.5, 1]], thread: 1 }],
  steps: [{ dots: [[0, 0], [1, 0], [1, 0.33], [0.8, 0.33], [0.8, 0.66], [0.62, 0.66], [0.62, 1], [0.38, 1], [0.38, 0.66], [0.2, 0.66], [0.2, 0.33], [0, 0.33]], thread: 1 }],
  slant: [{ dots: [[0, 0], [0.5, 0], [1, 1], [0.5, 1]], thread: 1 }],
  slope: [{ dots: [[0.5, 0], [1, 0], [0.5, 1], [0, 1]], thread: 1 }],
  glass: [{ dots: [[0, 0], [1, 0], [0.5, 0.5]], thread: 1 }, { dots: [[0, 1], [1, 1], [0.5, 0.5]], thread: 2 }],
  bars: [{ dots: [[0.25, 0], [0.75, 0], [0.75, 1], [0.25, 1]], thread: 2 }],
} satisfies Record<string, Motif>;

/** Bands from the rim to the top: motif, share of the height, cells round the front */
type Weave = readonly (readonly [keyof typeof MOTIFS, number, number])[];
const WEAVES: readonly Weave[] = [
  [['line', 0.1, 1], ['peaks', 0.3, 5], ['ring', 0.08, 1], ['fangs', 0.28, 5], ['plain', 0.06, 1], ['ring', 0.18, 1]],
  [['ring', 0.1, 1], ['diamond', 0.42, 4], ['line', 0.08, 1], ['diamond', 0.3, 4], ['ring', 0.1, 1]],
  [['line', 0.08, 1], ['zigzag', 0.3, 4], ['zigzag', 0.3, 4], ['zigzag', 0.3, 4]],
  [['ring', 0.09, 1], ['check', 0.3, 5], ['check', 0.3, 5], ['line', 0.1, 1], ['check', 0.2, 5]],
  [['line', 0.09, 1], ['steps', 0.42, 4], ['plain', 0.05, 1], ['line', 0.1, 1], ['steps', 0.3, 4]],
  [['ring', 0.12, 1], ['slant', 0.22, 5], ['slope', 0.22, 5], ['slant', 0.22, 5], ['slope', 0.2, 5]],
  [['line', 0.1, 1], ['glass', 0.36, 5], ['line', 0.1, 1], ['glass', 0.34, 5]],
  [['ring', 0.16, 1], ['plain', 0.09, 1], ['line', 0.16, 1], ['plain', 0.09, 1], ['ring', 0.16, 1], ['plain', 0.09, 1], ['line', 0.12, 1], ['plain', 0.13, 1]],
  [['line', 0.12, 1], ['bars', 0.2, 6], ['ring', 0.1, 1], ['peaks', 0.34, 4], ['line', 0.12, 1]],
  [['ring', 0.1, 1], ['diamond', 0.72, 3], ['line', 0.18, 1]],
  [['peaks', 0.46, 4], ['line', 0.08, 1], ['steps', 0.36, 3]],
];
const DESIGNS = WEAVES.length + 1;

interface Fibre {
  straw: string;
  first: string;
  second: string;
}

function drawBasket(pen: Pen, name: FormName, design: number, { straw, first, second }: Fibre, deepRim = true) {
  const { high, half }: Form = FORMS[name];
  const bend = 0.17;
  const at = (u: number, t: number): Dot => {
    const w = half(Math.min(1, t));
    return [w * Math.sin((u * Math.PI) / 2), -t * high + bend * w * Math.cos((u * Math.PI) / 2)];
  };
  const steps = pen.pixel > 60 ? 12 : 6;
  const outline = (c: Ctx) => {
    for (let i = 0; i <= steps; i++) c.lineTo(-half(i / steps), (-i / steps) * high);
    c.ellipse(0, -high, half(1), half(1) * bend * 1.6, 0, Math.PI, TAU);
    for (let i = steps; i >= 0; i--) c.lineTo(half(i / steps), (-i / steps) * high);
    c.ellipse(0, 0, half(0), half(0) * bend, 0, 0, Math.PI);
    c.closePath();
  };
  pen.form(straw, outline);
  pen.clip(outline, () => {
    if (design === WEAVES.length) {
      // One thread winds up from the rim to the top
      for (let k = -4; k < 5; k++) {
        const line = (shift: number) => Array.from({ length: 7 }, (_, i): Dot => at(clamp(k * 0.5 + shift + (i / 6) * 1.1, -1, 1), i / 6));
        pen.facet(wrapIndex(k, 2) ? first : second, ...line(0), ...line(0.27).reverse());
      }
      return;
    }
    let from = 0;
    for (const [kind, share, cells] of WEAVES[design]) {
      const to = from + share;
      const motif: Motif = MOTIFS[kind];
      for (let i = 0; i < cells; i++) for (const { dots, thread } of motif) {
        const place = ([p, q]: Dot) => at(-1 + ((i + p) / cells) * 2, mix(from, to, q));
        const shown = cells === 1 ? [0, 0.25, 0.5, 0.75, 1].map((p) => place([p, 0])).concat([1, 0.75, 0.5, 0.25, 0].map((p) => place([p, 1]))) : dots.map(place);
        pen.facet(thread === 1 ? first : second, ...shown);
      }
      from = to;
    }
    // Rounds of the weave, and a side in the shade
    if (pen.pixel > 90) for (let i = 1; i < 11; i++) pen.curve(withAlpha(pen.look.ink, 0.13), 0.007, [-1, -0.5, 0, 0.5, 1].map((u) => at(u, i / 11)));
    pen.facet(withAlpha(pen.look.ink, 0.13), ...[0, 0.2, 0.4, 0.6, 0.8, 1].map((t) => at(0.42, t)), ...[1, 0.8, 0.6, 0.4, 0.2, 0].map((t): Dot => [half(t) + 0.02, -t * high]));
  });
  if (deepRim) pen.stroke(lerpColor(straw, pen.look.ink, 0.42), 0.035, (c) => c.ellipse(0, 0, half(0), half(0) * bend, 0, 0, Math.PI));
}

// ── The parade ─────────

interface Place {
  pen: Pen;
  form: FormName;
  design: number;
  size: number;
  fibre: Fibre;
  other: { form: FormName; design: number; fibre: Fibre };
  phase: number;
  tone: (n: number) => string;
  wear: (n: number, change?: Partial<Wear>) => Wear;
  print: (n: number, on: string) => (pen: Pen) => void;
  behind: string;
  dark: string;
}

/** Baskets on heads are measured in units of the walker, and the head has a radius of 0.1 */
const onHead = (draw: (pen: Pen) => void, size: number, low = 0.92, turn = 0) => (head: Pen) => head.at(0, -low, size * 7.4, draw, turn, false, 0.013);

function walker(place: Place, n: number, pose: Pose, hat: Extras['hat'], extra: Extras = {}, change: Partial<Wear> = {}, x = 0, size = 1) {
  const own = place.wear(n, change);
  place.pen.at(x, 0, size, (p) => drawPerson(p, own, pose, { print: place.print(n, own.top), ...extra, hat }));
}

const eyes = (pen: Pen, x: number, y: number, size: number, color: string) => {
  for (const s of [-1, 1]) pen.disc(color, x + s * size, y, size * 0.42, size * 0.6);
};

const SCENES: readonly ((place: Place) => void)[] = [
  // One hand at the rim, because of the wind
  (place) => walker(place, 0, stride(place.phase, { hands: [[-0.12, -0.5], [0.16, -1.02]], arms: [-1, 1] }), onHead((b) => drawBasket(b, place.form, place.design, place.fibre), place.size)),
  // It has a lid, and there is somebody in it
  (place) => walker(place, 1, stride(place.phase), onHead((b) => {
    drawBasket(b, 'pot', place.design, place.fibre);
    b.at(0, -0.84, 1, (lid) => {
      lid.ball(place.dark, 0, -0.02, 0.27, 0.12);
      eyes(lid, 0, -0.03, 0.075, near(lid.look, 48, 0.86));
      lid.at(0.04, -0.14, 0.62, (top) => drawBasket(top, 'hive', place.other.design, place.fibre), -0.2);
    });
  }, place.size * 0.94)),
  // The finest one has a hen, and she knows it
  (place) => walker(place, 2, stride(place.phase), onHead((b) => {
    const { look } = b;
    b.at(0.03, -0.68, 0.62, (h) => drawHen(h, lerpColor(look.pale, '#ffffff', 0.4), look.single ? look.ink : near(look, 4, 0.42), near(look, 42, 0.62)));
    drawBasket(b, 'drum', 9, place.fibre);
  }, place.size), { mood: 'closed' }),
  // The same basket twice. Neither of them has seen it
  (place) => walker(place, 3, stride(place.phase, { face: -0.85, nod: -0.08 }), onHead((b) => drawBasket(b, 'cone', place.design, place.fibre), place.size), { mood: 'sour' }, { child: false, cut: 'robe', beard: 0 }, 0.04),
  (place) => walker(place, 4, stride(place.phase, { face: 0.85, nod: 0.08 }), onHead((b) => drawBasket(b, 'cone', place.design, place.fibre), place.size), { mood: 'sour' }, { child: false, cut: 'robe', beard: 0 }, -0.04),
  // He looks out through the weave
  (place) => walker(place, 5, stride(place.phase, { hands: [[-0.2, -0.62], [0.22, -0.66]] }), (head) => head.at(0, 1.05, 5.4, (b) => {
    drawBasket(b, 'hive', place.design, place.fibre);
    const { skin } = place.wear(5);
    b.box(skin, -0.27, -0.34, 0.54, 0.22, 0.1, 0.02);
    const line = distinct(skin, [b.look.ink, b.look.pale], 45);
    for (const s of [-1, 1]) b.disc(line, 0.03 + s * 0.09, -0.25, 0.024, 0.034);
    b.arc(line, 0.02, 0.03, -0.22, 0.06, 0.15 * Math.PI, 0.85 * Math.PI);
  }, 0, false, 0.016), {}, { child: true, cut: 'shorts' }, 0, 0.88),
  // The dog walks in the middle of it all
  (place) => {
    const { pen } = place;
    const fur = distinct(place.behind, [near(pen.look, 28, 0.62), pen.look.pale, pen.look.ink], 80);
    pen.at(-0.06, 0, 0.56, (d) => {
      drawDog(d, fur, distinct(fur, [pen.look.ink, pen.look.pale], 80), place.tone(6));
      d.at(0.46, -0.96, 0.86 * place.size, (b) => drawBasket(b, 'cone', place.design, place.fibre), 0.06);
    });
  },
  // Three at once, and no hands
  (place) => walker(place, 7, stride(place.phase, { hands: [[-0.26, -0.62], [0.27, -0.66]], arms: [1, -1] }), onHead((b) => {
    b.at(0.03, -0.98, 0.42, (c) => drawBasket(c, 'hive', place.other.design, place.fibre), 0.1);
    b.at(-0.03, -0.55, 0.64, (c) => drawBasket(c, 'drum', place.design, place.other.fibre), -0.07);
    drawBasket(b, 'hive', place.other.design, place.fibre);
  }, place.size * 0.86), { mood: 'laugh' }),
  // Enough shade for two
  (place) => {
    walker(place, 8, stride(place.phase + 0.3), undefined, { mood: 'laugh' }, { child: true, hat: 'none' }, 0.25, 0.68);
    walker(place, 9, stride(place.phase), onHead((b) => drawBasket(b, 'brim', place.design, place.fibre), place.size * 1.1), {}, { child: false }, -0.1);
  },
  // Good morning
  (place) => walker(place, 10, stride(place.phase, { hands: [[-0.14, -0.5], [0.24, -0.98]], arms: [-1, 1] }), undefined, {
    mood: 'laugh',
    held: [null, (h) => h.at(-0.02, -0.03, 0.66 * place.size, (b) => drawBasket(b, 'gourd', place.design, place.fibre), 0.3)],
  }),
  // This one is still a basket, says the cat
  (place) => {
    const { pen } = place;
    const fur = distinct(place.behind, [near(pen.look, 26, 0.5), pen.look.ink, pen.look.pale], 70);
    walker(place, 11, stride(place.phase, { hands: [[-0.2, -1.0], [0.2, -1.0]], arms: [1, -1] }), onHead((b) => {
      b.at(0, -0.36, 0.72, (c) => drawCat(c, fur, distinct(fur, [pen.look.ink, pen.look.pale], 90), 'sleep'));
      b.ctx.save();
      b.ctx.scale(1, -1);
      b.ctx.translate(0, 0.42);
      drawBasket(b, 'brim', place.design, place.fibre, false);
      b.ctx.restore();
    }, place.size * 0.86));
  },
];

const WIDE = 0.86;
const HIGH = 1.86;

// scheme-mode: semantic — bg tints the ground, foregrounds for the weave and the cloth, straw from the warmest tone
export const basketHatParade: PatternGenerator = {
  name: 'basket-hat-parade',
  displayName: 'Basket Hat Parade',
  description:
    'The baskets have decided to be hats: one has a lid and a secret, a hen rides on the finest, two ladies pretend not to see that they wear the same, a boy looks out through the weave, and a dog walks along in his own.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const basketSize = getParam(options, paramDefs, 'basketSize');
    const weaveDesigns = getParam(options, paramDefs, 'weaveDesigns');
    const wearers = getParam(options, paramDefs, 'wearers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.226, 52);
    const [slideX, slideY, first, hop, hue, order, way] = rolls(forkRand(rand), 7);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0085);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const by = (level: number) => lerpColor(ink, pale, level);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH * 0.5 + 0.5];
    const start = Math.floor(hue * 7);

    const skies = single
      ? [by(night ? 0.2 : 0.9), by(night ? 0.3 : 0.8)]
      : night
        ? [lerpColor(bg, near(look, 225, 0.26), 0.7), lerpColor(bg, near(look, 330, 0.26), 0.7)]
        : [lerpColor(near(look, 40, 0.86), bg, 0.5), lerpColor(near(look, 190, 0.8), bg, 0.45)];
    const grounds = single ? [by(night ? 0.36 : 0.6)] : [night ? near(look, 24, 0.36) : near(look, 26, 0.64), night ? near(look, 350, 0.34) : near(look, 12, 0.58)];
    const straw = single ? by(0.94) : near(look, 42, 0.76);
    const fibres = tonesOf(look, single ? [0.05, 0.3, 0.12, 0.4, 0.2, 0.08, 0.34] : [0.4, 0.3, 0.5, 0.36, 0.46, 0.28, 0.42], start);
    const cloth = tonesOf(look, single ? [0.12, 0.98, 0.3, 0.88, 0.2, 0.94, 0.05] : night ? [0.6, 0.76, 0.54, 0.7, 0.5, 0.82, 0.6] : [0.42, 0.34, 0.5, 0.3, 0.46, 0.38, 0.28], start + 2);
    const dark = lerpColor(ink, near(look, 20, 0.2), single ? 0 : 0.3);

    for (const row of repeats(offY, HIGH, halfY, HIGH)) {
      const floor = offY + row * HIGH;
      const sky = ring(skies, row);
      const ground = ring(grounds, row);
      const top = floor - 1.62;
      pen.flat(sky, -halfX - 0.1, top - 0.02, halfX * 2 + 0.2, HIGH);
      // Far hills in one calm tone
      const hill = lerpColor(sky, ground, 0.3);
      pen.form(hill, (c) => {
        c.moveTo(-halfX - 0.1, floor);
        const [phase] = rolls(placeAt(row, 9000), 1);
        for (let x = -halfX - 0.1; x <= halfX + 0.3; x += 0.2) c.lineTo(x, floor - 0.62 - Math.sin((x - offX) * 0.9 + phase * TAU) * 0.13 - Math.sin((x - offX) * 0.37 + phase * 9) * 0.16);
        c.lineTo(halfX + 0.3, floor);
      }, 0);
      pen.flat(ground, -halfX - 0.1, floor - 0.13, halfX * 2 + 0.2, 0.4);
      // A woven border runs below every row
      const [border, stripe] = [floor + 0.12, 0.13];
      pen.flat(dark, -halfX - 0.1, border - 0.02, halfX * 2 + 0.2, stripe + 0.04);
      for (const i of repeats(offX, 0.2, halfX, 0.2)) {
        const x = offX + i * 0.2;
        pen.facet(ring(fibres, row + 1) === dark ? straw : lerpColor(ring(fibres, row + 1), pale, 0.3), [x, border + stripe], [x + 0.1, border], [x + 0.2, border + stripe]);
        pen.facet(straw, [x + 0.06, border + stripe], [x + 0.1, border + stripe * 0.6], [x + 0.14, border + stripe]);
      }
    }

    for (const row of repeats(offY, HIGH, halfY, HIGH)) {
      const floor = offY + row * HIGH;
      if (floor < -halfY - 0.1 || floor - 1.75 > halfY) continue;
      const left = wrapIndex(row + Math.floor(way * 2), 2) === 1;
      const shift = offX + wrapIndex(row, 2) * WIDE * 0.5;
      for (const col of repeats(shift, WIDE, halfX, 0.5)) {
        const x = shift + col * WIDE;
        const [here, phase, bob, form, design] = rolls(placeAt(row, col), 5);
        const nth = wrapIndex((left ? -col : col) + row * (hop < 0.5 ? 4 : 7) + Math.floor(first * SCENES.length), SCENES.length);
        // The second lady wears what the first one wears
        const twin = nth === 4 ? (left ? 1 : -1) : 0;
        const k = (col + twin) * 5 + row * 3 + Math.floor(order * 40);
        const designs = Math.min(DESIGNS, weaveDesigns);
        const fibreOf = (n: number): Fibre => {
          const color = ring(fibres, n);
          return { straw, first: color, second: distinct(color, [ring(fibres, n + 2), ring(fibres, n + 3), ink], 70) };
        };
        const sky = ring(skies, row);
        const place: Place = {
          pen,
          form: pick(FORM_NAMES, form),
          design: wrapIndex(k + Math.floor(order * 12), designs),
          size: basketSize,
          fibre: fibreOf(k),
          other: { form: pick(FORM_NAMES, design), design: wrapIndex(k + 5, designs), fibre: fibreOf(k + 3) },
          phase,
          behind: lerpColor(sky, ring(grounds, row), 0.3),
          dark,
          tone: (n) => ring(cloth, k + n),
          wear: (n, change = {}) => {
            const top = ring(cloth, k + n);
            const suit = wearOf(look, wearAt(row, col, n), sky, { cut: pick(['robe', 'robe', 'trousers', 'coat', 'dress'] as const, bob), ...change, top }, cloth);
            return { ...suit, skin: pick(look.skins.length > 4 ? ['#8f5c40', '#6f4532', '#a86f4c', '#7b4d38', '#c98c61'] : look.skins, wearAt(row, col, n + 50)()), style: suit.style === 2 || suit.style === 4 ? 0 : suit.style, specs: false };
          },
          print: (n, on) => {
            const a = distinct(on, [ring(cloth, k + n + 3), ring(cloth, k + n + 1), pale, ink], 95);
            return (p) => ring(PRINTS, k + n)(p, a, distinct(a, [pale, straw, ink], 90));
          },
        };
        if (here >= wearers) {
          // Two that nobody has chosen yet
          pen.at(x - 0.12, floor + 0.03, 0.46 * basketSize, (b) => drawBasket(b, place.form, place.design, place.fibre));
          pen.at(x + 0.17, floor + 0.05, 0.34 * basketSize, (b) => drawBasket(b, place.other.form, place.other.design, place.other.fibre));
          continue;
        }
        pen.at(x, floor + (bob - 0.5) * 0.05, 1, (p) => SCENES[nth]({ ...place, pen: p }), 0, left);
      }
    }
    ctx.restore();
  },
};
