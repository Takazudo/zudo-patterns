import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stripeWidth', label: 'Stripe Width', min: 0.75, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'foldSize', label: 'Fold Size', min: 0.5, max: 1.6, step: 0.1, defaultValue: 1 },
  { type: 'slider', key: 'actors', label: 'Actors', min: 0.35, max: 1, step: 0.05, defaultValue: 1 },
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

interface Cloth {
  a: string;
  b: string;
  c: string;
  design: number;
  /** Width of one repeat */
  wide: number;
}
const DESIGNS = 7;

/** Stripes over a rectangle, in the places that they have on the whole curtain */
function stripes(pen: Pen, { a, b, c, design, wide }: Cloth, x0: number, y0: number, x1: number, y1: number) {
  pen.flat(a, x0, y0, x1 - x0, y1 - y0);
  const bar = (x: number, w: number, color: string) => pen.flat(color, x, y0, w, y1 - y0);
  const tall = y1 - y0;
  const lean = design === 4 ? tall : 0;
  for (let i = Math.floor((x0 - lean) / wide) - 1; i * wide < x1 + wide; i++) {
    const x = i * wide;
    if (design === 0) bar(x, wide / 2, b);
    else if (design === 1) {
      bar(x, wide * 0.44, b);
      bar(x + wide * 0.66, wide * 0.12, c);
    } else if (design === 2) for (const [k, color] of [b, c, b].entries()) bar(x + (k * wide) / 5, wide / 7, color);
    else if (design === 3) {
      bar(x, wide * 0.5, b);
      bar(x + wide * 0.18, wide * 0.14, c);
    } else if (design === 4) pen.facet(b, [x, y0], [x + wide * 0.5, y0], [x + wide * 0.5 + tall, y1], [x + tall, y1]);
    else if (design === 5) {
      // Long zigzags
      const step = wide * 0.5;
      const first = Math.floor(y0 / step) - 1;
      const count = Math.ceil(y1 / step) - first + 1;
      const side = (d: number) => Array.from({ length: count + 1 }, (_, k): Dot => [x + d + (wrapIndex(first + k, 2) ? wide * 0.22 : 0), (first + k) * step]);
      pen.facet(b, ...side(0), ...side(wide * 0.5).reverse());
    } else {
      bar(x, wide * 0.3, b);
      bar(x + wide * 0.42, wide * 0.3, c);
    }
  }
}

/** Outline of an arm or a leg with round ends, for clipping */
function limbPath(ctx: Ctx, points: readonly Dot[], widths: readonly number[], steps: number) {
  const spots = sampleLimb(points, widths, steps);
  const last = spots.length - 1;
  const turn = spots.map((_, i) => Math.atan2(spots[Math.min(last, i + 1)][1] - spots[Math.max(0, i - 1)][1], spots[Math.min(last, i + 1)][0] - spots[Math.max(0, i - 1)][0]));
  spots.forEach(([x, y, w], i) => ctx[i ? 'lineTo' : 'moveTo'](x + Math.sin(turn[i]) * w, y - Math.cos(turn[i]) * w));
  ctx.arc(spots[last][0], spots[last][1], spots[last][2], turn[last] - Math.PI / 2, turn[last] + Math.PI / 2);
  for (let i = last; i >= 0; i--) ctx.lineTo(spots[i][0] - Math.sin(turn[i]) * spots[i][2], spots[i][1] + Math.cos(turn[i]) * spots[i][2]);
  ctx.arc(spots[0][0], spots[0][1], spots[0][2], turn[0] + Math.PI / 2, turn[0] + Math.PI * 1.5);
  ctx.closePath();
}

interface Stage {
  pen: Pen;
  look: Look;
  line: string;
  white: string;
  gold: string;
  red: string;
  cloth: Cloth;
  /** Where the actor stands on the curtain */
  at: Dot;
  wear: (n: number) => Wear;
}

interface Role {
  hip: Dot;
  neck: Dot;
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  face: number;
  nod?: number;
  mood?: Mood;
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  /** Half of the width of a skirt at the floor; none for trousers */
  gown?: number;
  hat?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  hair?: number;
}

/** A form in the cloth of the curtain. It is moved or turned only a little, so it nearly disappears. */
function striped(pen: Pen, { cloth, at, line }: Stage, trace: (c: Ctx) => void, [x, y, r]: readonly [number, number, number], move: number, turn = 0) {
  pen.form(cloth.a, trace, pen.rim * 1.5, lerpColor(cloth.b, line, 0.75));
  pen.clip(trace, () => {
    pen.at(x, y, 1, (p) => {
      p.ctx.translate(-x - at[0], -y - at[1]);
      const [cx, cy] = [x + at[0], y + at[1]];
      stripes(p, cloth, cx - r + move, cy - r, cx + r + move, cy + r);
    }, turn);
    pen.disc(withAlpha(line, 0.1), x + r * 0.8, y, r * 0.55, r * 2);
  });
}

function actor(stage: Stage, n: number, role: Role, shift = 0.35) {
  const { pen, look, cloth, line } = stage;
  const { hip, neck, hands, feet, face, nod = 0, mood = 'smile', arms = [1, -1], legs = [0, 0], gown, hat, held, hair } = role;
  const own = stage.wear(n);
  const move = cloth.wide * shift;
  const fine = pen.pixel > 70 ? 6 : 3;
  const shoe = distinct(cloth.a, [stage.red, stage.gold, line, look.pale], 90);
  for (const i of [0, 1] as const) {
    const [x, y] = feet[i];
    if (gown === undefined) {
      const start: Dot = [hip[0] + (i ? 0.045 : -0.045), hip[1]];
      const knee = legs[i] ? elbow(start, [x, y - 0.03], 0.225, 0.225, legs[i]) : between(start, [x, y - 0.03], 0.5);
      striped(pen, stage, (c) => limbPath(c, [start, knee, [x, y - 0.05]], [0.066, 0.056, 0.05], fine), [knee[0], knee[1], 0.32], move, 0.08);
    }
    const way = face ? Math.sign(face) : i ? 1 : -1;
    pen.form(shoe, (c) => {
      c.moveTo(x - way * 0.05, y - 0.05);
      c.lineTo(x + way * 0.03, y - 0.055);
      c.quadraticCurveTo(x + way * 0.13, y - 0.03, x + way * 0.12, y);
      c.lineTo(x - way * 0.05, y);
      c.closePath();
    });
  }
  const lean = Math.atan2(neck[0] - hip[0], hip[1] - neck[1]);
  const [px, py] = [Math.cos(lean), Math.sin(lean)];
  const on = (t: number, d: number): Dot => [mix(neck[0], hip[0], t) + px * d, mix(neck[1], hip[1], t) + py * d];
  const arm = (i: 0 | 1) => {
    const start = on(0.12, (i ? 1 : -1) * 0.082);
    const joint = elbow(start, hands[i], 0.165, 0.165, arms[i]);
    pen.ball(own.skin, hands[i][0], hands[i][1], 0.038);
    striped(pen, stage, (c) => limbPath(c, [start, joint, between(joint, hands[i], 0.78)], [0.055, 0.05, 0.05], fine), [joint[0], joint[1], 0.24], -move, i ? -0.12 : 0.12);
    const thing = held?.[i];
    if (thing) pen.at(hands[i][0], hands[i][1], 1, thing);
  };
  if (face) arm(face > 0 ? 0 : 1);
  striped(pen, stage, (c) => {
    c.moveTo(...on(-0.02, -0.05));
    c.quadraticCurveTo(...on(0.02, -0.1), ...on(0.14, -0.105));
    if (gown !== undefined) {
      const foot = Math.max(feet[0][1], feet[1][1]) - 0.035;
      c.quadraticCurveTo(...on(0.6, -0.07), hip[0] - 0.1, hip[1]);
      c.quadraticCurveTo(hip[0] - gown * 0.9, hip[1] + 0.12, hip[0] - gown, foot);
      for (let k = 0; k < 4; k++) c.quadraticCurveTo(hip[0] - gown + (k + 0.5) * gown * 0.5, foot + 0.05, hip[0] - gown + (k + 1) * gown * 0.5, foot);
      c.quadraticCurveTo(hip[0] + gown * 0.9, hip[1] + 0.12, hip[0] + 0.1, hip[1]);
    } else {
      c.quadraticCurveTo(...on(0.6, -0.09), ...on(1.16, -0.115));
      c.lineTo(...on(1.16, 0.115));
    }
    c.quadraticCurveTo(...on(0.6, gown !== undefined ? 0.07 : 0.09), ...on(0.14, 0.105));
    c.quadraticCurveTo(...on(0.02, 0.1), ...on(-0.02, 0.05));
    c.closePath();
  }, [(neck[0] + hip[0]) / 2, (neck[1] + hip[1]) / 2 + (gown ? 0.2 : 0), gown ? 0.62 : 0.36], move, 0.05);
  // A ruff in the plain tone holds the head
  pen.ball(stage.white, ...on(-0.06, 0), 0.085, 0.035, lean);
  const tilt = lean * 0.6 + nod;
  pen.at(neck[0] + Math.sin(tilt) * 0.135, neck[1] - Math.cos(tilt) * 0.135, 0.112, (h) => drawHead(h, { ...own, style: hair ?? own.style }, face, false, mood, hat), tilt);
  if (face) arm(face > 0 ? 1 : 0);
  else {
    arm(0);
    arm(1);
  }
}

// ── Things for the play ─────────

const crown = (gold: string, red: string) => (h: Pen) => {
  h.poly(gold, [[-0.9, -0.5], [-1.04, -1.46], [-0.5, -1.02], [0, -1.6], [0.5, -1.02], [1.04, -1.46], [0.9, -0.5]]);
  for (const x of [-0.5, 0, 0.5]) h.disc(red, x, -0.74, 0.13);
};
const rose = (red: string, leaf: string) => (h: Pen) => {
  h.line(leaf, 0.02, [0, 0.06], [0.03, -0.16]);
  h.ball(red, 0.035, -0.2, 0.052);
  h.arc(h.look.pale, 0.012, 0.035, -0.2, 0.024, 0, 4);
};
const skull = (white: string, line: string) => (h: Pen) => {
  h.blob(white, [[-0.07, -0.1], [0, -0.17], [0.08, -0.1], [0.06, -0.02], [0.03, 0.02], [-0.03, 0.02], [-0.06, -0.02]]);
  for (const s of [-1, 1]) h.disc(line, s * 0.028, -0.075, 0.018, 0.021);
  h.line(line, 0.01, [-0.02, -0.015], [0.02, -0.015]);
};

const ROLES: readonly ((stage: Stage) => void)[] = [
  // To be here or not to be seen
  (stage) => actor(stage, 0, { hip: [0, -0.47], neck: [0.01, -0.8], hands: [[-0.16, -0.42], [0.3, -0.76]], feet: [[-0.09, 0], [0.12, 0]], face: 0.7, mood: 'open', arms: [1, -1], held: [null, skull(stage.white, stage.line)] }),
  // Only one hand bows
  (stage) => {
    const { pen, line, cloth } = stage;
    const { skin } = stage.wear(1);
    const edge = lerpColor(cloth.b, line, 0.7);
    pen.form(line, (c) => {
      c.moveTo(0, -0.98);
      c.quadraticCurveTo(-0.08, -0.72, 0, -0.44);
      c.quadraticCurveTo(0.03, -0.72, 0, -0.98);
    }, 0.01, edge);
    pen.curve(edge, 0.02, [[0, -1.3], [0.01, -0.98], [-0.08, -0.72], [0, -0.44], [0.01, 0]]);
    striped(pen, stage, (c) => limbPath(c, [[-0.02, -0.72], [0.14, -0.78], [0.26, -0.72]], [0.055, 0.052, 0.06], 6), [0.1, -0.74, 0.26], cloth.wide * 0.4);
    pen.ball(stage.white, 0.28, -0.7, 0.03, 0.075, -0.5);
    pen.at(0.31, -0.68, 1, (h) => {
      h.limb(skin, [[-0.02, 0.0], [0.05, 0.03]], [0.036, 0.04]);
      for (const [x, y] of [[0.13, 0.12], [0.1, 0.15], [0.06, 0.16], [0.015, 0.14]]) h.limb(skin, [[0.05, 0.035], [(x + 0.06) / 2 + 0.01, y * 0.6], [x, y]], [0.022, 0.018, 0.015]);
      h.limb(skin, [[0.04, 0.0], [0.11, 0.0], [0.14, 0.04]], [0.02, 0.018, 0.014]);
    });
  },
  // The great lady takes up half of the stage, and nobody looks
  (stage) => actor(stage, 2, { hip: [0, -0.5], neck: [0, -0.82], hands: [[-0.32, -0.6], [0.32, -0.6]], feet: [[-0.1, 0], [0.1, 0]], face: 0, mood: 'closed', gown: 0.4, hair: 1, arms: [1, -1] }),
  // A deep bow. Has anybody noticed?
  (stage) => actor(stage, 3, { hip: [-0.08, -0.48], neck: [0.2, -0.64], hands: [[-0.26, -0.7], [0.24, -0.36]], feet: [[-0.13, 0], [0.04, 0]], face: 0.7, nod: 0.4, mood: 'closed', arms: [-1, 1] }),
  // The ghost is known by his shoes
  (stage) => {
    const { pen, cloth, line } = stage;
    const shoe = distinct(cloth.a, [stage.red, stage.gold, line, stage.look.pale], 90);
    for (const s of [-1, 1]) pen.form(shoe, (c) => {
      c.moveTo(s * 0.03, -0.09);
      c.lineTo(s * 0.13, -0.09);
      c.quadraticCurveTo(s * 0.27, -0.05, s * 0.26, 0);
      c.lineTo(s * 0.03, 0);
      c.closePath();
    });
    for (const s of [-1, 1]) pen.line(stage.white, 0.016, [s * 0.09, -0.07], [s * 0.14, -0.05]);
    const sheet = (c: Ctx) => {
      c.moveTo(-0.26, -0.1);
      c.bezierCurveTo(-0.34, -0.36, -0.42, -0.56, -0.38, -0.66);
      c.quadraticCurveTo(-0.3, -0.7, -0.21, -0.58);
      c.bezierCurveTo(-0.24, -1.2, 0.24, -1.2, 0.21, -0.58);
      c.quadraticCurveTo(0.3, -0.72, 0.38, -0.68);
      c.bezierCurveTo(0.42, -0.56, 0.32, -0.36, 0.26, -0.1);
      for (let k = 0; k < 4; k++) c.quadraticCurveTo(0.26 - (k + 0.5) * 0.13, k % 2 ? -0.17 : -0.02, 0.26 - (k + 1) * 0.13, -0.1);
    };
    striped(pen, stage, sheet, [0, -0.56, 0.62], cloth.wide * 0.45, -0.04);
    for (const s of [-1, 1]) pen.ball(line, s * 0.075, -0.82, 0.036, 0.055, 0, 0.008);
    pen.ball(line, 0, -0.69, 0.034, 0.045, 0, 0.008);
  },
  // The prompter whispers to a fold
  (stage) => {
    const { pen, line, white, gold } = stage;
    actor(stage, 5, { hip: [-0.04, -0.28], neck: [0.06, -0.58], hands: [[0.24, -0.62], [0.1, -0.3]], feet: [[-0.2, 0], [0.12, 0]], face: 0.9, mood: 'blow', legs: [-1, -1], arms: [-1, 1], held: [null, (h) => {
      h.poly(white, [[-0.1, -0.09], [0.02, -0.06], [0.13, -0.1], [0.13, 0.05], [0.02, 0.09], [-0.1, 0.06]]);
      for (const d of [-0.05, -0.01, 0.03]) h.line(line, 0.01, [-0.07, d], [0, d + 0.02]);
    }] });
    for (let i = 0; i < 3; i++) pen.arc(gold, 0.018, 0.27, -0.7, 0.05 + i * 0.045, -0.7, 0.7);
  },
  // The king asks where his people are
  (stage) => actor(stage, 6, { hip: [0, -0.47], neck: [0, -0.8], hands: [[-0.33, -0.82], [0.33, -0.82]], feet: [[-0.12, 0], [0.12, 0]], face: 0, mood: 'sour', arms: [1, -1], hat: crown(stage.gold, stage.red) }),
  // On his knees, in front of a fold with a bow
  (stage) => {
    const leaf = distinct(stage.cloth.a, [near(stage.look, 130, 0.4), stage.line], 70);
    actor(stage, 7, { hip: [-0.12, -0.3], neck: [-0.02, -0.62], hands: [[-0.06, -0.38], [0.28, -0.64]], feet: [[-0.36, 0], [0.08, 0]], face: 0.8, mood: 'smile', legs: [-1, -1], arms: [1, 1], held: [null, rose(stage.red, leaf)] });
  },
  // Both halves of the horse have come as curtain too
  (stage) => {
    const { pen, cloth, line, white } = stage;
    const hoof = distinct(cloth.a, [line, white], 90);
    for (const [x, f] of [[-0.3, -0.34], [-0.14, -0.1], [0.14, 0.12], [0.28, 0.34]]) {
      striped(pen, stage, (c) => limbPath(c, [[x, -0.4], [f, -0.05]], [0.07, 0.05], 1), [x, -0.22, 0.26], cloth.wide * 0.3, 0.1);
      pen.box(hoof, f - 0.055, -0.07, 0.11, 0.07, 0.015);
    }
    pen.limb(stage.gold, [[-0.36, -0.52], [-0.5, -0.4], [-0.48, -0.16]], [0.04, 0.05, 0.02]);
    striped(pen, stage, (c) => traceSmooth(c, [[-0.38, -0.34], [-0.38, -0.6], [-0.1, -0.62], [0.12, -0.64], [0.22, -0.9], [0.32, -1.02], [0.44, -0.98], [0.6, -0.78], [0.56, -0.68], [0.42, -0.72], [0.36, -0.5], [0.32, -0.32], [0, -0.3]]), [0.08, -0.6, 0.62], cloth.wide * 0.4, 0.04);
    for (let i = 0; i < 5; i++) pen.ball(stage.gold, 0.32 - i * 0.045, -1.02 + i * 0.085, 0.05);
    pen.poly(cloth.b, [[0.34, -1.0], [0.36, -1.14], [0.42, -1.0]]);
    pen.ball(white, 0.42, -0.88, 0.036);
    pen.disc(line, 0.43, -0.875, 0.018);
    pen.disc(line, 0.555, -0.76, 0.014);
  },
];

const HIGH = 1.62;
const PANEL = 3.6;

// scheme-mode: semantic — two or three foregrounds for every curtain, floor and lights from the warm tones
export const curtainStripeActors: PatternGenerator = {
  name: 'curtain-stripe-actors',
  displayName: 'Curtain Stripe Actors',
  description:
    'The actors have come in the same stripes as the curtain and are overlooked: only a hand bows, the ghost is known by his shoes, the prompter whispers to a fold, a king misses his people, and the applause is for an empty stage.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
    const foldSize = getParam(options, paramDefs, 'foldSize');
    const actors = getParam(options, paramDefs, 'actors');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.262, 60);
    const [slideX, slideY, first, hop, hue, order] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0068);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const by = (level: number) => lerpColor(ink, pale, level);
    const [offX, offY] = [(slideX - 0.5) * PANEL, 0.6 + (slideY - 0.5) * 0.8];

    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    const line = lerpColor(ink, near(look, 250, 0.14), single ? 0 : 0.3);
    const gold = single ? by(0.84) : near(look, 45, 0.76);
    const red = single ? by(0.2) : near(look, 5, 0.46);
    const floor = single ? by(night ? 0.3 : 0.46) : near(look, 28, night ? 0.4 : 0.48);
    const strong = tonesOf(look, single ? [0.24, 0.42, 0.14, 0.5, 0.3, 0.2] : night ? [0.46, 0.36, 0.52, 0.42, 0.5, 0.38] : [0.44, 0.34, 0.5, 0.38, 0.46, 0.4], Math.floor(hue * 6));
    const soft = single ? [by(0.9), by(0.76)] : [lerpColor(pale, near(look, 40, 0.8), 0.25), lerpColor(pale, near(look, 10, 0.7), 0.3), lerpColor(pale, near(look, 200, 0.7), 0.3)];
    const clothOf = (n: number): Cloth => {
      const b = ring(strong, n + Math.floor(order * 6));
      // Every third one is two strong tones instead of strong and pale
      const a = wrapIndex(n, 3) === 2 ? distinct(b, [lerpColor(b, pale, 0.5), pale], 60) : ring(soft, n);
      const design = wrapIndex(n * 2 + Math.floor(order * DESIGNS), DESIGNS);
      return { a, b, c: distinct(b, [ring(strong, n + 2 + Math.floor(order * 6)), ring(strong, n + 3), gold, ink], 80), design, wide: [0.3, 0.4, 0.42, 0.4, 0.36, 0.34, 0.44][design] * stripeWidth };
    };

    for (const row of repeats(offY, HIGH, halfY, HIGH)) {
      const y = offY + row * HIGH;
      if (y + 0.3 < -halfY || y - HIGH > halfY) continue;
      const top = y - HIGH + 0.24;
      const shift = offX + wrapIndex(row, 2) * PANEL * 0.42;
      const panels = repeats(shift, PANEL, halfX, PANEL);
      for (const panel of panels) {
        const x0 = shift + panel * PANEL;
        const [from, to] = [Math.max(x0, -halfX - 0.2), Math.min(x0 + PANEL, halfX + 0.2)];
        if (from >= to) continue;
        const cloth = clothOf(panel + row * 2);
        pen.clip((c) => c.rect(from, top, to - from, y - 0.12 - top), () => {
          stripes(pen, cloth, from, top, to, y);
        });
        // Folds, a shaded and a lit side each
        const fold = 0.45 * foldSize;
        const count = Math.max(2, Math.round(PANEL / fold));
        for (let i = 0; i < count; i++) {
          const x = x0 + (i / count) * PANEL;
          const w = PANEL / count;
          if (x > halfX + 0.1 || x + w < -halfX - 0.1) continue;
          pen.flat(withAlpha(line, 0.17), x, top, w * 0.2, y - 0.12 - top);
          pen.flat(withAlpha(line, 0.09), x + w * 0.2, top, w * 0.14, y - 0.12 - top);
          pen.flat(withAlpha(white, 0.15), x + w * 0.58, top, w * 0.2, y - 0.12 - top);
          pen.form(floor, (c) => {
            c.moveTo(x, y - 0.12);
            c.quadraticCurveTo(x + w / 2, y - 0.05 - 0.06, x + w, y - 0.12);
            c.lineTo(x + w, y - 0.17);
            c.quadraticCurveTo(x + w / 2, y - 0.1, x, y - 0.17);
            c.closePath();
          }, 0);
        }
        // Where two curtains meet
        pen.line(line, 0.03, [x0, top], [x0, y - 0.14]);
      }
      // The pelmet
      for (const i of repeats(offX, 0.45, halfX, 0.45)) {
        const x = offX + i * 0.45;
        pen.form(red, (c) => {
          c.moveTo(x, top - 0.02);
          c.lineTo(x, top + 0.07);
          c.bezierCurveTo(x + 0.08, top + 0.2, x + 0.37, top + 0.2, x + 0.45, top + 0.07);
          c.lineTo(x + 0.45, top - 0.02);
          c.closePath();
        });
        pen.curve(gold, 0.022, [[x + 0.01, top + 0.075], [x + 0.1, top + 0.15], [x + 0.225, top + 0.168], [x + 0.35, top + 0.15], [x + 0.44, top + 0.075]]);
        pen.ball(gold, x, top + 0.085, 0.03);
      }
      pen.flat(floor, -halfX - 0.1, y - 0.12, halfX * 2 + 0.2, 0.3);
      pen.flat(lerpColor(floor, line, 0.3), -halfX - 0.1, y + 0.1, halfX * 2 + 0.2, 0.16);
      pen.line(lerpColor(floor, line, 0.22), 0.012, [-halfX - 0.1, y - 0.02], [halfX + 0.1, y - 0.02]);
    }

    for (const row of repeats(offY, HIGH, halfY, HIGH)) {
      const y = offY + row * HIGH;
      if (y + 0.3 < -halfY || y - HIGH > halfY) continue;
      const shift = offX + wrapIndex(row, 2) * PANEL * 0.42;
      for (const panel of repeats(shift, PANEL, halfX, PANEL)) {
        const cloth = clothOf(panel + row * 2);
        for (let k = 0; k < 4; k++) {
          const x = shift + (panel + (k + 0.5) / 4) * PANEL;
          if (Math.abs(x) > halfX + 0.7) continue;
          const own = rolls(placeAt(row, panel, k), 4);
          const place = panel * 4 + k + row * (hop < 0.5 ? 5 : 7);
          if (own[0] >= actors) continue;
          const nth = wrapIndex(place + Math.floor(first * 10), 10);
          if (nth === 9) {
            // Nobody at all. It is the greatest success of the evening
            for (const [dx, dy, turn] of [[-0.24, 0, -0.3], [0.05, -0.06, 0.15], [0.27, 0.02, 0.4]]) pen.at(x + dx, y + 0.22 + dy, 1, (p) => {
              const { skin } = wearOf(look, wearAt(row, place, Math.round(dx * 50)), floor);
              const sleeve = ring(strong, place + Math.round(dx * 10));
              for (const s of [-1, 1]) {
                p.limb(sleeve, [[s * 0.07, 0.1], [s * 0.05, -0.1]], [0.036, 0.03]);
                p.limb(skin, [[s * 0.045, -0.12], [s * 0.018, -0.24]], [0.03, 0.028]);
                for (const d of [-0.02, 0.005]) p.limb(skin, [[s * 0.018 + d, -0.24], [s * 0.012 + d * 1.6, -0.32]], [0.014, 0.011]);
              }
              for (const s of [-1, 0, 1]) p.line(gold, 0.014, [s * 0.09, -0.36 + Math.abs(s) * 0.03], [s * 0.13, -0.43 + Math.abs(s) * 0.05]);
            }, turn);
            continue;
          }
          const stage: Stage = {
            pen, look, line, white, gold, red, cloth, at: [0, 0],
            wear: (n) => ({ ...wearOf(look, wearAt(row, place, n), cloth.a), hat: 'none', specs: false, child: false }),
          };
          const mirror = own[1] < 0.5;
          pen.at(x + (own[2] - 0.5) * 0.12, y + 0.03, 1.04, (p) => ROLES[nth]({ ...stage, pen: p }), 0, mirror);
        }
      }
      // Footlights
      for (const i of repeats(offX, 0.6, halfX, 0.4)) {
        const x = offX + (i + 0.5) * 0.6;
        pen.disc(withAlpha(gold, 0.26), x, y + 0.08, 0.17, 0.12);
        pen.form(gold, (c) => {
          c.arc(x, y + 0.12, 0.075, Math.PI, 0);
          c.closePath();
        });
        pen.box(line, x - 0.095, y + 0.115, 0.19, 0.05, 0.015);
      }
    }
    ctx.restore();
  },
};
