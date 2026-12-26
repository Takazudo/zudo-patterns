import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'paverSize', label: 'Paver Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bedShare', label: 'Share of the Beds', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'gardeners', label: 'Gardeners', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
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
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37'] : tones([0.98, 0.72, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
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
  ) {}
  protected fork(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
  }
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.fork(pixel * size, rim));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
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
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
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

// ── People, one unit tall, standing on y = 0 ─────────

type Kind = 'human' | 'cat' | 'dog' | 'mouse' | 'hare' | 'wolf' | 'fox' | 'bear' | 'pig' | 'goat' | 'hen' | 'frog' | 'sheep' | 'donkey' | 'otter' | 'owl';
type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top' | 'fedora' | 'deer' | 'beret' | 'fez' | 'witch';
type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  hat: Hat;
  hatColor: string;
  /** 0 short, 1 long, 2 bun, 3 pony tail, 4 curls, 5 plaits, 6 bald with a beard, 7 bob */
  style: number;
  /** 0 plain, 1 stripes, 2 dots, 3 a band, 4 diamonds */
  cloth: number;
  legs: 'trousers' | 'shorts' | 'skirt' | 'bare';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
  kind: Kind;
  /** Muzzle, belly and inner ears of an animal */
  mark: string;
  /** Hem of a coat or a robe: 0 none, 0.5 the knees, 1 the feet */
  hem: number;
  /** Paints the cloth of the upper part, inside its outline */
  weave?: (pen: Pen, x: number, y: number, w: number, h: number) => void;
}

/** Clothes for one person. They stand out from the skin and from what lies behind. */
function wearOf(look: Look, rand: Rand, behind: string, colors: readonly string[] = look.brights): Wear {
  const { ink, pale } = look;
  const own = rolls(rand, 13);
  const skin = pick(look.skins, own[0]);
  const clear = (color: string) => contrastRatio(color, behind) >= 1.3;
  const shown = [...colors.slice(Math.floor(own[1] * colors.length)), ...colors, pale, ink].filter(clear);
  const pool = shown.length > 0 ? shown : [clear(pale) ? pale : ink];
  const top = distinct(skin, [...pool, pale, ink], 85);
  const low = distinct(top, [...pool.slice(Math.floor(own[2] * 3)), clear(ink) ? lerpColor(ink, pale, 0.12) : pale, pale, ink], 85);
  const hair = distinct(skin, [own[3] < 0.12 ? lerpColor(ink, pale, 0.72) : pick(look.hairs, own[4]), ...look.hairs, ink], 60);
  return {
    skin,
    hair,
    top,
    low,
    trim: distinct(top, [pick(colors, own[5]), pale, ink], 85),
    shoe: distinct(behind, [distinct(low, [ink, pick(colors, own[6]), pale], 60), ink, pale], 60),
    hat: 'none',
    hatColor: distinct(hair, [pick(colors, own[7]), ...colors, pale], 85),
    style: Math.floor(own[8] * 8),
    cloth: Math.floor(own[9] * 5),
    legs: own[10] < 0.3 ? 'skirt' : own[10] < 0.5 ? 'shorts' : 'trousers',
    sleeve: own[11] < 0.4 ? 0.45 : 0.95,
    build: 0.9 + own[12] ** 2 * 0.42,
    child: false,
    kind: 'human',
    mark: pale,
    hem: 0,
  };
}

interface Build {
  ears: 'point' | 'round' | 'long' | 'flop' | 'small' | 'side' | 'none';
  /** How far the muzzle sticks out, and how thick it is */
  snout: number;
  thick: number;
  nose: number;
  tail: 'thin' | 'bush' | 'puff' | 'curl' | 'none' | 'stub' | 'tuft';
}
const BUILDS: Record<Exclude<Kind, 'human'>, Build> = {
  cat: { ears: 'point', snout: 0.16, thick: 0.4, nose: 0.1, tail: 'thin' },
  dog: { ears: 'flop', snout: 0.62, thick: 0.42, nose: 0.2, tail: 'stub' },
  mouse: { ears: 'round', snout: 0.55, thick: 0.24, nose: 0.13, tail: 'thin' },
  hare: { ears: 'long', snout: 0.32, thick: 0.4, nose: 0.12, tail: 'puff' },
  wolf: { ears: 'point', snout: 0.86, thick: 0.34, nose: 0.17, tail: 'bush' },
  fox: { ears: 'point', snout: 0.8, thick: 0.24, nose: 0.14, tail: 'bush' },
  bear: { ears: 'small', snout: 0.5, thick: 0.42, nose: 0.2, tail: 'puff' },
  pig: { ears: 'flop', snout: 0.42, thick: 0.36, nose: 0, tail: 'curl' },
  goat: { ears: 'side', snout: 0.7, thick: 0.38, nose: 0.12, tail: 'puff' },
  hen: { ears: 'none', snout: 0, thick: 0, nose: 0, tail: 'none' },
  frog: { ears: 'none', snout: 0.2, thick: 0.5, nose: 0, tail: 'none' },
  sheep: { ears: 'side', snout: 0.56, thick: 0.4, nose: 0.12, tail: 'puff' },
  donkey: { ears: 'long', snout: 0.95, thick: 0.44, nose: 0, tail: 'tuft' },
  otter: { ears: 'small', snout: 0.3, thick: 0.46, nose: 0.17, tail: 'thin' },
  owl: { ears: 'none', snout: 0, thick: 0, nose: 0, tail: 'none' },
};

/** A head with a radius of one, from the front (0) or looking to the right (1) */
function beastHead(pen: Pen, kind: Exclude<Kind, 'human'>, coat: string, mark: string, face: number, mood: Mood = 'smile') {
  const { look } = pen;
  const { ears, snout, thick, nose } = BUILDS[kind];
  const front = face === 0;
  const dark = distinct(coat, [look.ink, look.pale], 90);
  const inner = lerpColor(mark, look.single ? coat : near(look, 5, 0.6), 0.35);
  const shade = deep(look, coat, 0.2);
  const gold = near(look, 42, 0.68);
  const sides = front ? [-1, 1] : [-1, 0.35];
  // Ears that stand behind the head
  for (const s of sides) {
    const x = front ? s * 0.6 : s * 0.5 - 0.1;
    if (ears === 'point') {
      const lean = front ? s * 0.22 : -0.12;
      pen.at(x, -0.62, 1, (p) => {
        p.poly(coat, [[-0.42, 0.2], [0, -0.86], [0.42, 0.2]]);
        p.facet(inner, [-0.2, 0.1], [0, -0.54], [0.2, 0.1]);
      }, lean);
    } else if (ears === 'round') {
      pen.ball(coat, front ? s * 0.92 : s * 0.4 - 0.36, -0.82, 0.62);
      pen.disc(inner, front ? s * 0.92 : s * 0.4 - 0.36, -0.8, 0.38);
    } else if (ears === 'small') {
      pen.ball(coat, front ? s * 0.76 : s * 0.4 - 0.2, -0.72, 0.32);
      pen.disc(inner, front ? s * 0.76 : s * 0.4 - 0.2, -0.7, 0.17);
    } else if (ears === 'long') pen.at(front ? s * 0.4 : s * 0.36 - 0.24, -0.72, 1, (p) => {
      p.blob(coat, [[-0.24, 0.1], [-0.3, -0.8], [0, -1.6], [0.3, -0.8], [0.24, 0.1]]);
      p.disc(inner, 0, -0.76, 0.12, 0.56);
    }, front ? s * 0.2 : -0.3 + s * 0.16);
    else if (ears === 'side' && (front || s < 0)) pen.at(front ? s * 0.86 : -0.5, -0.3, 1, (p) => p.ball(coat, 0, 0, 0.5, 0.2), front ? s * 0.3 : 0.9);
  }
  if (kind === 'goat') for (const s of sides) pen.limb(gold, front ? [[s * 0.34, -0.8], [s * 0.5, -1.4], [s * 0.9, -1.7]] : [[s * 0.3, -0.8], [s * 0.3 - 0.3, -1.5], [s * 0.3 - 0.86, -1.6]], [0.2, 0.15, 0.05]);
  if (kind === 'hen') for (const [x, r] of [[-0.3, 0.3], [0.06, 0.36], [0.42, 0.28]]) pen.ball(near(look, 5, 0.42), x, -0.98, r);
  if (kind === 'owl') for (const s of front ? [-1, 1] : [-0.6, 0.5]) pen.poly(coat, [[s * 0.9, -0.5], [s * 0.98, -1.3], [s * 0.3, -0.86]]);
  if (kind === 'wolf') pen.poly(mark, front
    ? [[-0.8, -0.3], [-1.32, 0.2], [-1.04, 0.3], [-1.16, 0.74], [-0.76, 0.7], [-0.6, 1.14], [0, 0.96], [0.6, 1.14], [0.76, 0.7], [1.16, 0.74], [1.04, 0.3], [1.32, 0.2], [0.8, -0.3]]
    : [[-0.6, -0.5], [-1.3, -0.1], [-1.06, 0.14], [-1.3, 0.6], [-0.9, 0.62], [-0.76, 1.1], [-0.2, 0.9], [0.3, 0.8]]);
  // Head and muzzle
  const muzzle = kind === 'wolf' || kind === 'fox' || kind === 'bear' || kind === 'cat' || kind === 'otter' || kind === 'donkey' || kind === 'pig' || kind === 'hare' ? mark : coat;
  if (!front && snout > 0) {
    const path: Dot[] = [[0.3, 0.26], [0.72 + snout, 0.34]];
    const wide = [0.6, thick * 0.78];
    pen.limb(coat, path, wide);
    pen.ball(coat, 0, 0, 1, 0.96);
    pen.limb(coat, path, wide, 0);
    if (muzzle !== coat) pen.limb(muzzle, [[0.62, 0.4], [0.7 + snout, 0.36]], [thick * 0.72, thick * 0.7], 0);
  } else pen.ball(coat, 0, 0, front && kind === 'mouse' ? 0.88 : 1, 0.96);
  if (kind === 'sheep') for (const [x, y] of [[-0.66, -0.6], [-0.24, -0.92], [0.26, -0.92], [front ? 0.66 : 0.6, -0.62], [0, -0.62]]) pen.ball(mark, x, y, 0.36);
  if (kind === 'donkey' || kind === 'wolf') pen.facet(shade, [front ? -0.26 : -0.4, -0.94], [front ? 0 : -0.1, front ? -0.2 : -0.6], [front ? 0.26 : 0.4, -0.94]);
  if (kind === 'owl') for (const s of front ? [-1, 1] : [0.1, 1]) pen.disc(mark, front ? s * 0.42 : s * 0.5, -0.06, 0.44);
  if (front && snout > 0) {
    if (kind === 'frog') pen.disc(mark, 0, 0.56, 0.72, 0.36);
    else {
      const [w, y] = [0.34 + thick * 0.5, 0.34 + snout * 0.12];
      pen.disc(muzzle === coat ? light(look, coat, 0.24) : muzzle, 0, y, w, kind === 'donkey' || kind === 'goat' ? 0.56 : 0.4);
    }
  }
  // Ears that hang in front
  if (ears === 'flop') for (const s of front ? [-1, 1] : [-1]) {
    const x = front ? s * 0.84 : -0.4;
    if (kind === 'pig') pen.poly(shade, [[x - 0.3, -0.76], [x + 0.36, -0.86], [x + (front ? s * 0.2 : 0.3), -0.2]]);
    else pen.blob(shade, [[x - 0.2, -0.74], [x + 0.24, -0.66], [x + 0.34 + (front ? s * 0.1 : 0), 0.3], [x, 0.72], [x - 0.34 + (front ? s * 0.1 : 0), 0.3]]);
  }
  // Eyes
  const [cx, gap, ey] = front ? [0, kind === 'owl' ? 0.42 : 0.4, kind === 'frog' ? -0.72 : -0.1] : [0.34, 0.2, kind === 'frog' ? -0.72 : -0.16];
  for (const s of front ? [-1, 1] : kind === 'frog' || kind === 'owl' ? [-1, 1] : [1]) {
    const x = cx + s * gap;
    if (kind === 'frog') pen.ball(coat, x * 1.2, ey, 0.34);
    const shown = kind === 'frog' ? x * 1.2 : x;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(dark, 0.12, shown, ey + (mood === 'sleep' ? -0.06 : 0.08), 0.17, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(kind === 'owl' ? look.ink : dark, shown, ey, 0.12, 0.16);
  }
  // Nose, beak and mouth
  const tip = distinct(muzzle, [look.ink, look.pale], 90);
  if (kind === 'hen' || kind === 'owl') {
    const big = kind === 'hen' ? 1 : 0.7;
    if (front) pen.poly(gold, [[-0.22 * big, 0.1], [0.22 * big, 0.1], [0, 0.1 + 0.5 * big]]);
    else if (mood === 'open' || mood === 'laugh') {
      pen.poly(gold, [[0.86, 0.02], [1.5, -0.14], [0.92, 0.26]]);
      pen.poly(gold, [[0.86, 0.3], [1.36, 0.54], [0.8, 0.52]]);
    } else pen.poly(gold, [[0.86, -0.02], [0.96 + 0.5 * big, 0.2], [0.84, 0.42]]);
    if (kind === 'hen') pen.ball(near(look, 5, 0.42), front ? 0 : 0.84, front ? 0.84 : 0.76, 0.15, 0.24);
    return;
  }
  if (front) {
    const y = 0.2 + snout * 0.1;
    if (kind === 'pig') {
      pen.ball(inner, 0, 0.32, 0.36, 0.28);
      for (const s of [-1, 1]) pen.disc(tip, s * 0.13, 0.32, 0.06, 0.1);
    } else if (nose > 0) pen.disc(tip, 0, y, nose * 1.1, nose * 0.8);
    else for (const s of [-1, 1]) pen.disc(tip, s * 0.16, y + 0.2, 0.06, 0.09);
    if (mood === 'open') pen.disc(tip, 0, y + 0.42, 0.18, 0.2);
    else if (mood === 'laugh') pen.form(tip, (c) => {
      c.moveTo(-0.28, y + 0.24);
      c.quadraticCurveTo(0, y + 0.3, 0.28, y + 0.24);
      c.quadraticCurveTo(0, y + 0.8, -0.28, y + 0.24);
    }, 0);
    else if (kind === 'frog') pen.arc(tip, 0.1, 0, 0.1, 0.62, 0.22 * Math.PI, 0.78 * Math.PI);
    else for (const s of [-1, 1]) pen.arc(tip, 0.09, s * 0.14, y + 0.2, 0.14, s > 0 ? 0.1 : 0.2, s > 0 ? Math.PI - 0.2 : Math.PI - 0.1);
  } else {
    const end = 0.72 + snout + thick * 0.6;
    if (kind === 'pig') {
      pen.ball(inner, end, 0.32, 0.14, 0.32);
      pen.disc(tip, end + 0.02, 0.3, 0.05, 0.09);
    } else if (nose > 0) pen.disc(tip, end, 0.18, nose * 1.15, nose * 0.95);
    else pen.disc(tip, end - 0.12, 0.22, 0.07, 0.1);
    if (mood === 'open' || mood === 'laugh') pen.form(tip, (c) => {
      c.moveTo(end - 0.1, 0.46);
      c.lineTo(end - 0.62, 0.52);
      c.quadraticCurveTo(end - 0.44, 0.94, end - 0.18, 0.78);
      c.closePath();
    }, 0);
    else pen.curve(tip, 0.09, [[end - 0.1, 0.5], [end - 0.34, 0.58], [end - 0.62, 0.48]]);
  }
  if (kind === 'goat') pen.poly(mark, front ? [[-0.2, 0.86], [0.2, 0.86], [0, 1.5]] : [[0.9, 0.62], [1.26, 0.6], [1, 1.3]]);
}

/** Coats of animals as light and dark pairs, in the tints of the palette */
function coatsOf(look: Look): readonly (readonly [string, string])[] {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  if (single) return [[by(0.62), by(0.9)], [by(0.34), by(0.72)], [by(0.86), by(0.98)], [by(0.2), by(0.6)], [by(0.5), by(0.84)]];
  const cream = lerpColor(near(look, 40, 0.86), pale, 0.45);
  return [[near(look, 26, 0.52), cream], [lerpColor(by(0.56), near(look, 30, 0.5), 0.2), lerpColor(by(0.86), cream, 0.4)], [cream, pale], [lerpColor(near(look, 22, 0.28), ink, 0.2), near(look, 32, 0.7)], [lerpColor(near(look, 34, 0.72), pale, 0.1), cream]];
}

/** At least eight strong tones, neighbours differ in hue or in brightness */
function poolOf(look: Look, levels: readonly number[] = [0.5, 0.66, 0.38]): string[] {
  const base = look.single ? [look.brights[0]] : look.brights;
  const pool: string[] = [];
  for (let i = 0; pool.length < Math.max(8, base.length); i++) {
    const round = Math.floor(i / base.length);
    pool.push(toned(look, base[i % base.length], levels[(i + round) % levels.length]));
  }
  return pool;
}

interface Scene {
  pen: Pen;
  /** Half the picture, in units */
  hx: number;
  hy: number;
  /** Whether a circle can show in the picture */
  see: (x: number, y: number, radius: number) => boolean;
}

/** An endless plane around the middle of the canvas. The caller restores the context. */
function openScene(options: PatternOptions, ctx: Ctx, look: Look, unit: number, rim: number): Scene {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  const [hx, hy] = [options.width / 2 / unit, options.height / 2 / unit];
  return { pen: new Pen(ctx, look, unit, rim), hx, hy, see: (x, y, radius) => Math.abs(x) < hx + radius && Math.abs(y) < hy + radius };
}

/** The numbers below `count` in a random order. Draws one number. */
function deckOf(rand: Rand, count: number): number[] {
  const random = forkRand(rand);
  const deck = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}
const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

type Tone = (hue: number, level: number, plain?: number) => string;
/** Tints by hue and brightness. A palette with few hues takes `plain` as the brightness, so that parts still differ. */
function toneOf(look: Look): Tone {
  const few = fewHues(look);
  return (hue, level, plain = level) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
}

interface Garden {
  joint: string;
  /** Families of three stone tones */
  stones: readonly (readonly string[])[];
  soil: string;
  edge: string;
  greens: readonly string[];
  blooms: readonly string[];
  gold: string;
  wood: string;
  water: string;
  shadow: string;
  red: string;
  pool: readonly string[];
}

// ── Seven ways to lay stones into the square from -half to half ─────────

type Lay = (pen: Pen, half: number, s: number, tones: readonly string[]) => void;
const slab = (pen: Pen, color: string, x: number, y: number, w: number, h: number) => pen.flat(color, x + 0.022, y + 0.022, w - 0.044, h - 0.044, 0.03);
const LAYS: readonly Lay[] = [
  // Two tones like a board for draughts
  (pen, half, s, tones) => {
    const n = Math.ceil(half / s);
    for (let j = -n; j < n; j++) for (let i = -n; i < n; i++) slab(pen, wrap(i + j, 2) ? tones[0] : tones[1], i * s, j * s, s, s);
  },
  // Hexagons, with a flower in another tone
  (pen, half, s, tones) => {
    const r = s * 0.64;
    const [w, h] = [r * Math.sqrt(3), r * 1.5];
    const n = Math.ceil(half / w) + 1;
    for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) {
      const [x, y] = [(i + wrap(j, 2) / 2) * w, j * h];
      const tone = wrap(i - Math.floor(j / 2) + j * 2, 3);
      pen.facet(tones[tone], ...Array.from({ length: 6 }, (_, k) => polar(r - 0.028, (k / 6) * TAU + Math.PI / 6, x, y)));
    }
  },
  // Fish bone
  (pen, half, s, tones) => pen.at(0, 0, 1, (p) => {
    const w = s * 0.62;
    const n = Math.ceil((half * 1.5) / w) + 1;
    for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) {
      const k = wrap(i - j, 4);
      if (k === 0) slab(p, tones[0], i * w, j * w, w * 2, w);
      else if (k === 3) slab(p, tones[1], i * w, j * w, w, w * 2);
    }
  }, Math.PI / 4),
  // Baskets
  (pen, half, s, tones) => {
    const n = Math.ceil(half / s);
    for (let j = -n; j < n; j++) for (let i = -n; i < n; i++) for (const k of [0, 1]) {
      if (wrap(i + j, 2)) slab(pen, tones[0], i * s, (j + k / 2) * s, s, s / 2);
      else slab(pen, tones[1], (i + k / 2) * s, j * s, s / 2, s);
    }
  },
  // Long stones in a running bond
  (pen, half, s, tones) => {
    const [w, h] = [s * 1.7, s * 0.58];
    const [m, n] = [Math.ceil(half / w) + 1, Math.ceil(half / h)];
    for (let j = -n; j < n; j++) for (let i = -m; i < m; i++) slab(pen, tones[wrap(i * 2 + j, 3)], (i + wrap(j, 3) / 3) * w, j * h, w, h);
  },
  // Wind mills: large squares around small ones
  (pen, half, s, tones) => {
    const [a, b] = [s * 0.98, s * 0.44];
    const n = Math.ceil((half * 1.5) / a) + 1;
    for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) {
      const [x, y] = [i * a - j * b, j * a + i * b];
      if (Math.max(Math.abs(x), Math.abs(y)) > half + a) continue;
      slab(pen, tones[0], x, y, a, a);
      slab(pen, tones[2], x + a, y, b, b);
    }
  },
  // Squares on their corners
  (pen, half, s, tones) => pen.at(0, 0, 1, (p) => {
    const n = Math.ceil((half * 1.5) / s);
    for (let j = -n; j < n; j++) for (let i = -n; i < n; i++) slab(p, wrap(i, 2) && wrap(j, 2) ? tones[2] : wrap(i + j, 2) ? tones[0] : tones[1], i * s, j * s, s, s);
  }, Math.PI / 4),
];

// ── Plants from above, one in radius ─────────

function plant(pen: Pen, garden: Garden, kind: number, green: string, bloom: string) {
  const { look } = pen;
  const dark = deep(look, green, 0.35);
  const vein = light(look, green, 0.45);
  const leaf = (long: number, wide: number, color: string) => {
    pen.blob(color, [[0.06, 0], [long * 0.45, -wide], [long, 0], [long * 0.45, wide]], 0.05);
    pen.line(vein, 0.045, [0.12, 0], [long * 0.8, 0]);
  };
  const ring = (count: number, turn: number, draw: (p: Pen) => void) => {
    for (let i = 0; i < count; i++) pen.at(0, 0, 1, draw, (i / count) * TAU + turn);
  };
  if (kind === 0) {
    ring(7, 0, () => leaf(1, 0.32, dark));
    ring(6, 0.4, () => leaf(0.68, 0.26, green));
  } else if (kind === 1) {
    // A cabbage
    for (const [r, k, color] of [[1, 9, dark], [0.76, 8, green], [0.52, 7, light(look, green, 0.25)], [0.3, 6, light(look, green, 0.5)]] as const) {
      pen.blob(color, Array.from({ length: k * 2 }, (_, i) => polar(r * (i % 2 ? 0.88 : 1), (i / (k * 2)) * TAU + r * 3)), 0.05);
    }
    for (let i = 0; i < 6; i++) pen.line(vein, 0.04, polar(0.34, (i / 6) * TAU), polar(0.8, (i / 6) * TAU + 0.12));
  } else if (kind === 2) {
    // A sunflower that looks up
    ring(5, 0.3, () => leaf(1.05, 0.26, green));
    ring(13, 0, (p) => p.ball(garden.gold, 0.56, 0, 0.25, 0.12, 0, 0.04));
    pen.ball(garden.soil, 0, 0, 0.36, 0.36, 0, 0.05);
    for (let i = 0; i < 9; i++) pen.disc(garden.gold, ...polar(0.07 + i * 0.026, i * 2.4), 0.03);
  } else if (kind === 3) {
    // Leaves with holes in them
    ring(5, 0.2, (p) => {
      p.blob(green, [[0.1, 0], [0.42, -0.4], [0.86, -0.3], [1.05, 0], [0.86, 0.3], [0.42, 0.4]], 0.05);
      for (const s of [-1, 1]) for (const x of [0.5, 0.74]) p.facet(garden.soil, [x, s * 0.12], [x + 0.06, s * 0.42], [x + 0.15, s * 0.4]);
      p.line(vein, 0.045, [0.14, 0], [0.9, 0]);
    });
  } else if (kind === 4) {
    // Flowers in a bunch
    pen.blob(dark, Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.76 : 0.96, (i / 10) * TAU)), 0.05);
    for (let i = 0; i < 7; i++) {
      const [x, y] = i === 0 ? [0, 0] : polar(0.56, (i / 6) * TAU);
      for (let k = 0; k < 5; k++) pen.disc(i % 2 ? bloom : light(look, bloom, 0.4), ...polar(0.13, (k / 5) * TAU + i, x, y), 0.11);
      pen.disc(garden.gold, x, y, 0.08);
    }
  } else {
    // A palm, long narrow leaves
    ring(11, 0, () => leaf(1.05, 0.12, dark));
    ring(9, 0.2, () => leaf(0.8, 0.11, green));
    pen.disc(vein, 0, 0, 0.12);
  }
}

// ── Gardeners from above. They look to the right, the hat has a radius of 0.25. ─────────

type Chore = 'lay' | 'hose' | 'barrow' | 'can' | 'rake' | 'carry' | 'plan';
const CHORES: readonly Chore[] = ['lay', 'hose', 'barrow', 'can', 'rake', 'carry', 'plan', 'lay'];

function gardener(pen: Pen, garden: Garden, wear: Wear, chore: Chore, stone: string, hat: number, spare: string) {
  const { look } = pen;
  const { skin, top, low, trim, hair } = wear;
  // Flat short shadow, always to the same side: the pen is turned, so keep it round
  pen.disc(garden.shadow, 0, 0, 0.42, 0.44);
  const kneel = chore === 'lay' || chore === 'plan';
  for (const s of [-1, 1]) {
    if (kneel) {
      pen.limb(low, [[-0.02, s * 0.12], [0.12, s * 0.17], [-0.34, s * 0.15]], [0.09, 0.085, 0.06]);
      pen.ball(garden.wood, -0.42, s * 0.15, 0.08, 0.06);
    } else pen.ball(garden.wood, s * 0.13 + 0.02, s * 0.12, 0.14, 0.07);
  }
  const arm = (s: number, to: Dot, color = top) => {
    const start: Dot = [0, s * 0.27];
    const joint = elbow(start, to, 0.26, 0.24, s);
    pen.limb(skin, [start, joint, to], [0.075, 0.06, 0.045]);
    pen.limb(color, [start, joint, between(joint, to, wear.sleeve > 0.6 ? 0.6 : 0.1)], [0.09, 0.075, 0.066]);
    pen.ball(skin, to[0], to[1], 0.062);
  };
  if (chore === 'lay') {
    pen.box(stone, 0.32, -0.24, 0.46, 0.46, 0.04);
    arm(-1, [0.42, -0.22]);
    arm(1, [0.4, 0.22]);
  } else if (chore === 'hose') {
    for (const a of [-0.34, -0.17, 0, 0.17, 0.34]) {
      pen.line(garden.water, 0.045, polar(0.12, a, 0.62, 0.08), polar(0.62, a, 0.62, 0.08));
      pen.disc(garden.water, ...polar(0.72, a + 0.06, 0.62, 0.08), 0.035);
    }
    const way: Dot[] = [[0.62, 0.08], [0.36, 0.1], [0.3, 0.6], [-0.3, 0.78], [-0.72, 0.46], [-0.96, 0.7]];
    pen.curve(deep(look, garden.red, 0.6), 0.12, way);
    pen.curve(garden.red, 0.075, way);
    pen.limb(garden.gold, [[0.5, 0.08], [0.72, 0.08]], [0.045, 0.06]);
    arm(-1, [0.48, 0.0]);
    arm(1, [0.34, 0.18]);
  } else if (chore === 'barrow') {
    for (const s of [-1, 1]) pen.limb(garden.wood, [[0.3, s * 0.22], [0.86, s * 0.16]], [0.035, 0.035]);
    pen.ball(look.ink, 1.24, 0, 0.13, 0.05);
    pen.poly(garden.red, [[0.52, -0.3], [1.0, -0.24], [1.16, 0], [1.0, 0.24], [0.52, 0.3]]);
    pen.facet(garden.soil, [0.58, -0.22], [0.96, -0.18], [1.06, 0], [0.96, 0.18], [0.58, 0.22]);
    pen.at(0.78, 0, 0.3, (p) => plant(p, garden, 1, garden.greens[0], spare), 0, false, 0.07);
    arm(-1, [0.36, -0.22]);
    arm(1, [0.36, 0.22]);
  } else if (chore === 'can') {
    pen.ball(spare, 0.56, 0.1, 0.19);
    pen.limb(spare, [[0.72, 0.1], [0.94, 0.04]], [0.045, 0.03]);
    pen.ball(spare, 0.98, 0.03, 0.05, 0.09);
    pen.disc(garden.water, 0.56, 0.1, 0.12);
    for (const [x, y] of [[1.1, -0.08], [1.14, 0.04], [1.1, 0.14], [1.24, -0.02], [1.22, 0.12]]) pen.disc(garden.water, x, y, 0.035);
    arm(1, [0.42, 0.14]);
    arm(-1, [0.26, -0.44]);
  } else if (chore === 'rake') {
    pen.line(deep(look, garden.wood, 0.4), 0.075, [-0.1, 0.36], [1.02, -0.1]);
    pen.line(garden.wood, 0.045, [-0.1, 0.36], [1.02, -0.1]);
    pen.line(look.ink, 0.055, [0.94, -0.32], [1.1, 0.1]);
    for (let i = 0; i < 5; i++) pen.line(look.ink, 0.035, [0.95 + i * 0.037, -0.3 + i * 0.1], [1.07 + i * 0.037, -0.35 + i * 0.1]);
    arm(-1, [0.62, 0.06]);
    arm(1, [0.2, 0.24]);
  } else if (chore === 'carry') {
    pen.ball(spare, 0.5, 0, 0.24);
    pen.at(0.5, 0, 0.36, (p) => plant(p, garden, 0, garden.greens[1], spare), 0, false, 0.07);
    arm(-1, [0.4, -0.22]);
    arm(1, [0.4, 0.22]);
  } else {
    pen.poly(look.pale, [[0.24, -0.36], [0.76, -0.4], [0.8, 0.36], [0.26, 0.38]]);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 4; j++) if ((i + j) % 2) pen.flat(garden.water, 0.31 + i * 0.15, -0.3 + j * 0.16, 0.13, 0.14);
    arm(-1, [0.34, -0.3]);
    arm(1, [0.34, 0.32]);
  }
  // Shoulders, then the hat
  pen.ball(top, 0, 0, 0.18 * wear.build, 0.35);
  if (wear.cloth) for (const y of [-0.24, -0.08, 0.08, 0.24]) pen.line(trim, 0.035, [-0.13, y], [0.13, y]);
  const crown = wear.hatColor;
  if (hat === 0) {
    pen.ball(crown, 0.04, 0, 0.3);
    pen.arc(deep(look, crown, 0.25), 0.02, 0.04, 0, 0.24, 0, TAU);
    pen.ball(crown, 0.02, 0, 0.17);
    pen.arc(distinct(crown, [garden.red, look.pale, look.ink], 80), 0.05, 0.02, 0, 0.18, 0, TAU);
  } else if (hat === 1) {
    pen.ball(crown, 0.02, 0, 0.21);
    pen.form(deep(look, crown, 0.15), (c) => c.ellipse(0.2, 0, 0.17, 0.17, 0, -1.5, 1.5));
    for (const a of [0, 1.05, 2.1]) pen.line(deep(look, crown, 0.3), 0.022, polar(0.18, a, 0.02), polar(-0.18, a, 0.02));
    pen.disc(trim, 0.02, 0, 0.04);
  } else {
    pen.ball(skin, 0.09, 0, 0.18, 0.17);
    pen.ball(hair, -0.01, 0, 0.2);
    if (wear.style === 2) pen.ball(hair, -0.18, 0, 0.12);
    else if (wear.style === 5) for (const s of [-1, 1]) pen.limb(hair, [[-0.06, s * 0.16], [-0.2, s * 0.24], [-0.24, s * 0.36]], [0.06, 0.055, 0.025]);
    else pen.arc(light(look, hair, 0.25), 0.025, -0.02, 0, 0.12, 2, 4.2);
  }
}

/** A paver has been put on a sleeping cat. The cat accepts it. */
function pavedCat(pen: Pen, garden: Garden, coat: string, mark: string, stone: string) {
  const { look } = pen;
  pen.disc(garden.shadow, 0.05, 0.05, 0.6, 0.5);
  pen.limb(coat, [[-0.42, 0.18], [-0.68, 0.3], [-0.5, 0.52], [-0.12, 0.5]], [0.08, 0.08, 0.075, 0.05]);
  pen.ball(coat, -0.04, 0, 0.52, 0.42);
  for (const s of [-1, 1]) pen.limb(coat, [[0.3, s * 0.24], [0.62, s * 0.3]], [0.085, 0.07]);
  pen.at(0, 0, 1, (p) => {
    p.box(deep(look, stone, 0.4), -0.35, -0.33, 0.66, 0.68, 0.04);
    p.box(stone, -0.35, -0.37, 0.66, 0.68, 0.04);
  }, 0.14);
  pen.at(0.56, 0, 0.25, (p) => beastHead(p, 'cat', coat, mark, 0, 'sleep'), Math.PI / 2 - 1.2, false, 0.1);
}

function measuringSnail(pen: Pen, garden: Garden, shell: string) {
  const { look } = pen;
  const body = lerpColor(garden.gold, look.pale, 0.55);
  pen.poly(garden.gold, [[-0.5, 0.2], [0.78, 0.2], [0.78, 0.32], [-0.5, 0.32]], 0.022);
  for (let i = 0; i < 9; i++) pen.line(look.ink, 0.022, [-0.42 + i * 0.14, 0.2], [-0.42 + i * 0.14, i % 2 ? 0.25 : 0.28]);
  pen.limb(body, [[-0.48, 0.04], [0, 0.06], [0.42, 0.0]], [0.05, 0.13, 0.12]);
  for (const s of [-1, 1]) {
    pen.line(body, 0.045, [0.48, s * 0.05], [0.66, s * 0.14]);
    pen.disc(look.ink, 0.67, s * 0.145, 0.04);
  }
  pen.ball(shell, -0.08, 0, 0.27);
  pen.stroke(distinct(shell, [look.pale, look.ink], 80), 0.055, (c) => {
    for (let i = 0; i < 26; i++) c.lineTo(...polar(0.02 + i * 0.0085, i * 0.48, -0.08));
  });
}

const BLOCK = 2.86;

// scheme-mode: semantic — stones in pale tints, leaves in the greens of the palette, hats and shirts in all colours
export const roofGardenPavers: PatternGenerator = {
  name: 'roof-garden-pavers',
  displayName: 'Roof Garden Pavers',
  description:
    'Seen from above: gardeners lay the roof terrace in seven patterns, and the plants will not wait. A sunflower grows through the plan, a snail measures the gap, and one paver has been put on a sleeping cat, who accepts it.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const paverSize = getParam(options, paramDefs, 'paverSize');
    const bedShare = getParam(options, paramDefs, 'bedShare');
    const gardeners = getParam(options, paramDefs, 'gardeners');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const tone = toneOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.176, 44);
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const place = forkPlaces(rand);
    const layDeck = deckOf(rand, LAYS.length);
    const choreDeck = deckOf(rand, CHORES.length);

    const pool = poolOf(look, [0.52, 0.68, 0.42]);
    const stone = (hue: number, level: number, plain: number) => {
      const base = lerpColor(tone(hue, level, plain), bg, 0.42);
      return [base, light(look, base, night ? 0.14 : 0.42), deep(look, base, 0.16)];
    };
    const garden: Garden = {
      joint: night ? lerpColor(ink, tone(230, 0.2, 0.16), 0.5) : lerpColor(tone(30, 0.4, 0.36), pale, 0.16),
      stones: night
        ? [stone(28, 0.5, 0.46), stone(210, 0.46, 0.36), stone(40, 0.62, 0.56), stone(340, 0.44, 0.42)]
        : [stone(20, 0.72, 0.66), stone(210, 0.7, 0.56), stone(42, 0.82, 0.8), stone(340, 0.74, 0.7)],
      soil: lerpColor(tone(24, 0.22, 0.14), ink, 0.25),
      edge: tone(28, 0.44, 0.34),
      greens: [tone(150, 0.46, 0.44), tone(140, 0.58, 0.6), tone(165, 0.38, 0.34)],
      blooms: [tone(350, 0.62, 0.72), tone(290, 0.6, 0.56), tone(10, 0.56, 0.8)],
      gold: tone(46, 0.8, 0.88),
      wood: tone(26, 0.4, 0.3),
      water: lerpColor(tone(205, 0.66, 0.7), pale, 0.2),
      shadow: '',
      red: tone(6, 0.52, 0.5),
      pool,
    };
    garden.shadow = lerpColor(garden.joint, garden.stones[0][2], night ? 0.1 : 0.4);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.026);
    const [offX, offY] = [(slideX - 0.5) * BLOCK, (slideY - 0.5) * BLOCK];
    pen.flat(garden.joint, -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    const start = Math.floor(first * 70);
    const half = BLOCK / 2;
    const s = Math.min(0.94, 0.62 * paverSize);
    const blocks = repeats(offY, BLOCK, hy, half).flatMap((row) => repeats(offX, BLOCK, hx, half).map((col) => ({ row, col, x: offX + col * BLOCK, y: offY + row * BLOCK, own: rolls(place(row, col), 12), n: col * 3 + row * 5 + start })));
    for (const { x, y, n, col, row } of blocks) {
      const tones = garden.stones[wrap(col + row * 2 + start, garden.stones.length)];
      pen.at(x, y, 1, (p) => {
        const inner = half - 0.17;
        p.clip((c) => c.rect(-inner, -inner, inner * 2, inner * 2), () => LAYS[dealt(layDeck, n)](p, inner, s, tones));
        // A border of long stones around each field
        const edge = garden.stones[wrap(col + row * 2 + start + 1, garden.stones.length)][2];
        for (let i = 0; i < 4; i++) p.at(0, 0, 1, (q) => {
          for (let k = 0; k < 4; k++) slab(q, k % 2 ? edge : light(look, edge, 0.14), -half + (k * (BLOCK - 0.17)) / 4, -half, (BLOCK - 0.17) / 4, 0.17);
        }, (i * Math.PI) / 2);
      });
    }
    for (const { x, y, own, n } of blocks) {
      // Beds, round or square, with leaves that reach over their edge
      const wide = 0.44 + bedShare * 0.42 + own[0] * 0.06;
      const round = own[1] < 0.4;
      if (!see(x, y, wide * 1.7)) continue;
      pen.at(x, y, 1, (p) => {
        const shape = (k: number) => (c: Ctx) => (round ? c.arc(0, 0, wide * 1.06 + k, 0, TAU) : c.roundRect(-wide - k, -wide - k, (wide + k) * 2, (wide + k) * 2, 0.16));
        p.at(0.07, 0.09, 1, (q) => q.form(garden.shadow, shape(0.1), 0));
        p.form(garden.edge, shape(0.09));
        p.form(garden.soil, shape(0), 0);
        const kinds = [wrap(n, 6), wrap(n + 2, 6), wrap(n + 3, 6)];
        const main = kinds[0] === 2 && own[2] < 0.5 ? 0 : kinds[0];
        const paint = (i: number) => garden.greens[wrap(n + i, 3)];
        const bloom = garden.blooms[wrap(n, 3)];
        const spots: readonly (readonly [number, number, number, number])[] = round
          ? [[0, 0, 0.86, main], ...(bedShare > 0.5 ? ([[0.62, 0.62, 0.36, kinds[1]], [-0.64, 0.56, 0.34, 4], [0.52, -0.66, 0.34, kinds[2]]] as const) : [])]
          : [[-0.42, -0.4, 0.6, main], [0.5, 0.46, 0.52, kinds[1]], [0.52, -0.5, 0.42, 4], [-0.5, 0.56, 0.4, kinds[2]]];
        spots.forEach(([px, py, r, kind], i) => p.at(px * wide * 1.04, py * wide * 1.04, r * wide * 1.12, (q) => plant(q, garden, kind, paint(i), bloom), own[3] * 6 + i, false, 0.05));
      }, own[4] < 0.25 && !round ? Math.PI / 4 : 0);
    }
    // People, and what else happens on the borders
    const hatDraw = (roll: number) => (roll < 0.62 ? 0 : roll < 0.8 ? 1 : 2);
    for (const { row, col, x, y, own, n } of blocks) {
      const corner = wrap(col + row * 2 + start, 4);
      const [cx, cy] = [x + half, y + half];
      if (see(cx, cy, 1)) {
        const stoneTone = garden.stones[wrap(n + 1, 4)];
        if (corner === 0) pen.at(cx, cy, 0.84, (p) => pavedCat(p, garden, ...([coatsOf(look)[0], coatsOf(look)[2], coatsOf(look)[4]][Math.floor(own[5] * 3)] as [string, string]), stoneTone[1]), own[6] * TAU);
        else if (corner === 2) pen.at(cx, cy, 0.72, (p) => measuringSnail(p, garden, pool[wrap(n, pool.length)]), (own[6] - 0.5) * 0.8);
        else if (corner === 1) {
          // The sunflower has other plans
          for (let i = 0; i < 5; i++) pen.at(...polar(0.56, (i / 5) * TAU + own[6], cx, cy), 1, (p) => {
            p.flat(garden.shadow, -0.15, -0.13, 0.36, 0.32, 0.03);
            p.box(stoneTone[i % 3], -0.17, -0.16, 0.34, 0.32, 0.03);
          }, i * 1.9 + own[6]);
          pen.disc(garden.soil, cx, cy, 0.4);
          pen.at(cx, cy, 0.62, (p) => plant(p, garden, 2, garden.greens[1], garden.gold), own[7] * 6, false, 0.04);
        }
      }
      // One works on the border to the right, one on the border below
      for (const side of [0, 1]) {
        const mine = rolls(place(row, col, side + 1), 5);
        const [gx, gy] = side ? [x + (mine[0] - 0.5) * 0.7, cy - 0.02] : [cx, y + (mine[0] - 0.5) * 0.7];
        if (mine[1] > gardeners || !see(gx, gy, 1.3)) continue;
        const wear = wearOf(look, place(row, col, side + 3), garden.stones[0][0], pool);
        const straw = distinct(wear.top, [mine[2] < 0.6 ? garden.gold : pick(pool, mine[3]), pale, garden.gold, ink], 80);
        const chore = CHORES[dealt(choreDeck, n * 2 + side)];
        // They turn to a bed or along the border
        const turn = [0, Math.PI / 2, Math.PI, -Math.PI / 2][wrap(Math.floor(mine[4] * 2) * 2 + (chore === 'hose' || chore === 'can' || chore === 'rake' ? side : 1 - side), 4)];
        pen.at(gx, gy, 0.96, (p) => gardener(p, garden, { ...wear, hatColor: straw }, chore, garden.stones[wrap(n, 4)][1], hatDraw(mine[2]), pool[wrap(n + side * 3, pool.length)]), turn + (mine[3] - 0.5) * 0.4);
      }
    }
    ctx.restore();
  },
};
