import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'waveSize', label: 'Wave Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'swell', label: 'Swell', min: 0.7, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'surfers', label: 'Surfers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.75 }),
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
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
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
    if (rim > 0) paint(deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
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

// ── People, one unit tall, standing on y = 0 ─────────

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top' | 'swim' | 'sou';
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
  /** 0 plain, 1 stripes, 2 dots, 3 a band, 4 diamonds, 5 checks, 6 stripes along the body, 7 flowers */
  cloth: number;
  legs: 'trousers' | 'shorts' | 'skirt' | 'bare';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
  /** Grey hair and a few lines */
  old?: boolean;
  /** Rims of tinted glasses */
  glasses?: string;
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
    cloth: Math.floor(own[9] * 8),
    legs: own[10] < 0.3 ? 'skirt' : own[10] < 0.5 ? 'shorts' : 'trousers',
    sleeve: own[11] < 0.4 ? 0.45 : 0.95,
    build: 0.9 + own[12] ** 2 * 0.42,
    child: false,
  };
}

interface Pose {
  hip: Dot;
  neck: Dot;
  /** The far one first; from the front, the one on the left first */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** Which way elbows and knees bend, 1 or -1 */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  /** Looks to the left (-1), to us (0) or to the right (1) */
  face?: -1 | 0 | 1;
  /** Turn of the head */
  nod?: number;
  mood?: Mood;
  /** Stretched toes */
  point?: boolean;
}

interface Extras {
  /** Drawn behind the person; the pen stands at the neck and turns with the back */
  back?: (pen: Pen) => void;
  /** On the chest, before the near arm */
  chest?: (pen: Pen) => void;
  /** On the head, with a radius of one */
  head?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
}

/** Hair and hats behind, face, hair and hats in front. The head has a radius of one. */
function drawHead(pen: Pen, { skin, hair, style, hat, hatColor, old, glasses }: Pick<Wear, 'skin' | 'hair' | 'style' | 'hat' | 'hatColor' | 'old' | 'glasses'>, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => drawHead(other, { skin, hair, style, hat, hatColor, old, glasses }, 1, mood), 0, true);
    return;
  }
  const { look } = pen;
  const front = face === 0;
  const under = hat === 'baker' || hat === 'helmet' || hat === 'turban';
  // What hangs down behind
  if (hat === 'veil') pen.blob(hatColor, [[0.3, -1.2], [-0.9, -1.05], [-1.35, 0], [-1.45, 1.5], [-0.5, 1.9], [front ? 0.5 : 0, 1.5], [front ? 1.35 : 0.6, 0.6], [front ? 1.3 : 0.8, -0.6]]);
  else if (style === 1) pen.blob(hair, front ? [[0, -1.15], [1.05, -0.7], [1.2, 0.5], [1.05, 1.5], [0, 1.2], [-1.05, 1.5], [-1.2, 0.5], [-1.05, -0.7]] : [[-0.1, -1.12], [-1.05, -0.7], [-1.35, 0.3], [-1.3, 1.4], [-0.55, 1.45], [0, 0.8]]);
  else if (style === 7) pen.blob(hair, front ? [[0, -1.15], [1.1, -0.6], [1.15, 0.6], [0.6, 0.9], [-0.6, 0.9], [-1.15, 0.6], [-1.1, -0.6]] : [[-0.1, -1.12], [-1.1, -0.6], [-1.22, 0.5], [-0.7, 0.95], [0, 0.7]]);
  else if (style === 2 && !under) pen.ball(hair, front ? 0 : -0.62, -1.12, 0.46);
  else if (style === 3) pen.limb(hair, front ? [[0.5, -0.7], [1.25, -0.4], [1.3, 0.6]] : [[-0.7, -0.5], [-1.5, -0.3], [-1.6, 0.7]], [0.3, 0.36, 0.1]);
  else if (style === 5) for (const side of front ? [-1, 1] : [-1]) pen.limb(hair, [[side * 0.75, 0.1], [side * 1.12, 0.7], [side * 1.05, 1.45]], [0.3, 0.27, 0.12]);
  if (style === 4 && !under) for (let i = 0; i < 9; i++) pen.ball(hair, ...polar(0.92, Math.PI * (0.86 + i * 0.16), front ? 0 : -0.14, -0.1), 0.36);
  if (front) for (const side of [-1, 1]) pen.ball(skin, side * 0.98, 0.12, 0.18, 0.24);
  pen.ball(skin, 0, 0, 0.96, 1);
  // Hair over the forehead
  if (style === 6) {
    if (front) pen.form(hair, (c) => {
      c.moveTo(-0.96, 0.05);
      c.bezierCurveTo(-1.05, 1.6, 1.05, 1.6, 0.96, 0.05);
      c.quadraticCurveTo(0.7, 0.5, 0, 0.42);
      c.quadraticCurveTo(-0.7, 0.5, -0.96, 0.05);
    });
    else pen.form(hair, (c) => {
      c.moveTo(-0.5, -0.1);
      c.bezierCurveTo(-0.6, 1.4, 0.7, 1.7, 0.95, 0.5);
      c.quadraticCurveTo(0.5, 0.42, 0.2, 0.44);
      c.quadraticCurveTo(-0.2, 0.4, -0.5, -0.1);
    });
  } else if (front) pen.form(hair, (c) => {
    c.moveTo(-1, 0.16);
    c.bezierCurveTo(-1.32, -1.46, 1.32, -1.46, 1, 0.16);
    c.quadraticCurveTo(0.86, -0.3, 0.5, -0.5);
    c.quadraticCurveTo(-0.1, -0.36, -0.42, -0.56);
    c.quadraticCurveTo(-0.84, -0.3, -1, 0.16);
  });
  else pen.form(hair, (c) => {
    c.moveTo(0.86, -0.5);
    c.quadraticCurveTo(0.2, -0.42, -0.12, -0.3);
    c.quadraticCurveTo(-0.2, 0.05, -0.42, 0.25);
    c.quadraticCurveTo(-0.6, 0.6, -0.78, 0.62);
    c.quadraticCurveTo(-1.2, 0.1, -0.98, -0.5);
    c.quadraticCurveTo(-0.6, -1.2, 0.08, -1.13);
    c.quadraticCurveTo(0.7, -1.05, 0.86, -0.5);
  });
  if (!front) pen.disc(deep(look, skin, 0.12), -0.3, 0.2, 0.17, 0.22);
  // Face
  const feature = distinct(skin, [look.ink, look.pale], 55);
  const [cx, gap] = front ? [0, 0.36] : [0.5, 0.24];
  const cheek = lerpColor(skin, look.single ? look.ink : near(look, 8, 0.5), 0.24);
  for (const side of [-1, 1]) {
    const x = cx + side * gap;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(feature, 0.1, x, mood === 'sleep' ? -0.06 : 0.08, 0.14, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(feature, x, 0, 0.09, 0.125);
    if (front || side < 0) pen.disc(cheek, front ? side * 0.6 : 0.12, 0.36, mood === 'puff' ? 0.28 : 0.19, mood === 'puff' ? 0.24 : 0.13);
  }
  if (style !== 6 || mood !== 'smile') {
    const [mx, my] = [front ? 0 : 0.54, 0.4];
    if (mood === 'laugh') pen.form(feature, (c) => {
      c.moveTo(mx - 0.26, my);
      c.quadraticCurveTo(mx, my + 0.06, mx + 0.26, my);
      c.quadraticCurveTo(mx, my + 0.56, mx - 0.26, my);
    }, 0);
    else if (mood === 'open') pen.disc(feature, mx, my + 0.12, 0.13, 0.17);
    else if (mood === 'puff' || mood === 'sleep') pen.line(feature, 0.09, [mx - 0.08, my + 0.08], [mx + 0.08, my + 0.08]);
    else pen.arc(feature, 0.095, mx, my - 0.1, 0.25, 0.2 * Math.PI, 0.8 * Math.PI);
  }
  if (old && pen.pixel > 9) for (const side of front ? [-1, 1] : [-1]) pen.arc(withAlpha(feature, 0.55), 0.06, front ? side * 0.62 : 0.1, 0.12, 0.2, side < 0 ? Math.PI * 0.8 : -Math.PI * 0.2, side < 0 ? Math.PI * 1.2 : Math.PI * 0.2);
  if (glasses) {
    for (const side of [-1, 1]) {
      pen.disc(withAlpha(glasses, 0.35), cx + side * (gap + 0.03), 0.02, 0.25, 0.24);
      pen.arc(glasses, 0.085, cx + side * (gap + 0.03), 0.02, 0.25, 0, TAU);
    }
    if (!front) pen.line(glasses, 0.08, [cx - gap - 0.26, 0], [-0.3, 0.02]);
  }
  drawHat(pen, hat, hatColor, front);
}

function drawHat(pen: Pen, hat: Hat, color: string, front: boolean) {
  const { look } = pen;
  const dome = (low = -0.42, high = -1.5) => (c: Ctx) => {
    c.moveTo(-1.06, low);
    c.bezierCurveTo(-1.1, high, 1.08, high, 1.04, low - 0.06);
    c.quadraticCurveTo(0, low - 0.22, -1.06, low);
  };
  if (hat === 'cap') {
    pen.form(color, dome());
    pen.form(deep(look, color, 0.2), (c) => {
      if (front) {
        c.moveTo(-0.7, -0.56);
        c.quadraticCurveTo(0, -0.2, 0.7, -0.56);
        c.quadraticCurveTo(0, -0.82, -0.7, -0.56);
      } else {
        c.moveTo(0.3, -0.58);
        c.quadraticCurveTo(1.1, -0.72, 1.62, -0.36);
        c.quadraticCurveTo(1, -0.4, 0.3, -0.4);
      }
      c.closePath();
    });
  } else if (hat === 'bobble') {
    pen.form(color, dome(-0.4, -1.7));
    pen.limb(light(look, color, 0.4), [[-1.02, -0.46], [0, -0.62], [1, -0.5]], [0.17, 0.17, 0.17]);
    pen.ball(light(look, color, 0.5), 0, -1.5, 0.3);
  } else if (hat === 'straw') {
    pen.ball(color, 0, -0.55, 1.75, 0.36, front ? 0 : -0.06);
    pen.form(color, (c) => {
      c.moveTo(-0.86, -0.6);
      c.bezierCurveTo(-0.84, -1.6, 0.8, -1.6, 0.84, -0.64);
      c.quadraticCurveTo(0, -0.42, -0.86, -0.6);
    });
    pen.stroke(distinct(color, [near(look, 4, 0.42), look.ink, look.pale], 80), 0.16, (c) => {
      c.moveTo(-0.84, -0.72);
      c.quadraticCurveTo(0, -0.52, 0.82, -0.74);
    });
  } else if (hat === 'top') {
    pen.box(color, -0.72, -1.75, 1.44, 1.15, [0.12, 0.12, 0, 0]);
    pen.box(color, -1.3, -0.74, 2.6, 0.2, 0.1);
    pen.flat(distinct(color, [near(look, 4, 0.42), look.pale], 80), -0.7, -0.98, 1.4, 0.22);
  } else if (hat === 'baker') {
    for (const [x, y, r] of [[-0.62, -1.42, 0.52], [0.6, -1.42, 0.5], [0, -1.66, 0.6]]) pen.ball(color, x, y, r);
    pen.box(color, -0.82, -1.36, 1.64, 0.88, 0.1);
    pen.flat(color, -0.7, -1.5, 1.4, 0.4);
    for (const x of [-0.36, 0.02, 0.4]) pen.line(deep(look, color, 0.22), 0.05, [x, -1.24], [x + 0.02, -0.82]);
  } else if (hat === 'scarf' || hat === 'veil') {
    pen.form(color, (c) => {
      c.moveTo(front ? 1.02 : 0.8, -0.36);
      c.bezierCurveTo(1, -1.5, -0.7, -1.6, -1.12, -0.5);
      c.quadraticCurveTo(-1.34, 0.4, -0.9, front ? 0.3 : 0.95);
      c.quadraticCurveTo(-0.8, 0, front ? -0.72 : -0.5, -0.3);
      c.quadraticCurveTo(0.1, -0.74, front ? 1.02 : 0.8, -0.36);
    });
    if (hat === 'scarf') pen.blob(color, [[-0.95, 0.5], [-1.5, 0.7], [-1.2, 0.9], [-1.3, 1.3], [-0.85, 1]]);
  } else if (hat === 'turban') {
    pen.blob(color, [[-1.12, -0.36], [-1.2, -1], [-0.5, -1.55], [0.4, -1.56], [1.12, -1.04], [1.06, -0.42], [0.1, -0.62]]);
    for (const k of [0, 1, 2]) pen.curve(deep(look, color, 0.35), 0.06, [[-1.05 + k * 0.26, -0.52 - k * 0.32], [-0.1 + k * 0.16, -0.74 - k * 0.3], [1 - k * 0.06, -0.66 - k * 0.3]]);
  } else if (hat === 'helmet') {
    pen.form(color, dome(-0.3, -1.62));
    pen.line(light(look, color, 0.5), 0.12, [-0.4, -1.1], [0.36, -1.12]);
  } else if (hat === 'band') pen.stroke(color, 0.24, (c) => {
    c.moveTo(-0.98, -0.36);
    c.quadraticCurveTo(0, -0.74, 0.94, -0.42);
  });
  else if (hat === 'swim') {
    pen.form(color, dome(-0.22, -1.62));
    for (const [x, y] of [[-0.6, -0.72], [0, -0.98], [0.6, -0.72]]) {
      for (let i = 0; i < 5; i++) pen.disc(light(look, color, 0.65), ...polar(0.16, (i / 5) * TAU, x, y), 0.13);
      pen.disc(deep(look, color, 0.4), x, y, 0.09);
    }
  } else if (hat === 'sou') {
    pen.ball(color, front ? 0 : -0.24, -0.42, 1.42, 0.34, front ? 0 : -0.24);
    pen.form(color, dome(-0.42, -1.6));
  } else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
}

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  const { look, pixel } = pen;
  const { hip, neck, hands, feet, face = 1, nod = 0, mood, point = false } = pose;
  const { skin, top, low, trim, shoe, build, cloth, sleeve } = wear;
  const front = face === 0;
  const way = face < 0 ? -1 : 1;
  const arms = pose.arms ?? (front ? [1, -1] : [way, way]);
  const legs = pose.legs ?? (front ? [1, -1] : [-way, -way]);
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  /** A place on the body: along the back from the neck (0) to the hip (1), and across it */
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const thin = 0.86 + (build - 1) * 0.6;

  const arm = (i: 0 | 1) => {
    const side = i ? 1 : -1;
    const start = at(0.16, front ? side * 0.074 * build : side * way * 0.026);
    const joint = elbow(start, hands[i], 0.168, 0.162, arms[i]);
    const tone = i || front ? top : deep(look, top, 0.16);
    pen.limb(skin, [start, joint, hands[i]], [0.036 * thin, 0.03 * thin, 0.022 * thin]);
    if (sleeve > 0) pen.limb(tone, sleeve > 0.6 ? [start, joint, between(joint, hands[i], sleeve * 0.82)] : [start, between(start, joint, sleeve * 1.7)], [0.046 * thin, 0.038 * thin, 0.034 * thin]);
    pen.ball(skin, hands[i][0], hands[i][1], 0.031);
    const held = extra.held?.[i];
    if (held) pen.at(hands[i][0], hands[i][1], 1, held);
  };
  const leg = (i: 0 | 1) => {
    const start = at(1, (i ? 1 : -1) * (front ? 0.044 * build : 0.022 * way));
    const ankle = feet[i];
    const knee = elbow(start, ankle, 0.228, 0.222, legs[i]);
    const wide = [0.058 * thin, 0.047 * thin, 0.034 * thin];
    if (wear.legs === 'trousers') pen.limb(i || front ? low : deep(look, low, 0.16), [start, knee, between(knee, ankle, 0.96)], wide);
    else {
      pen.limb(skin, [start, knee, ankle], [0.052 * thin, 0.04 * thin, 0.028 * thin]);
      if (wear.legs === 'shorts') pen.limb(low, [start, between(start, knee, 0.8)], [0.062 * thin, 0.056 * thin]);
    }
    const shin = Math.atan2(ankle[1] - knee[1], ankle[0] - knee[0]);
    const toe = front ? (i ? 1 : -1) : way;
    pen.at(ankle[0], ankle[1], 1, (foot) => {
      if (point) foot.limb(shoe, [[-0.012, 0], [0.085, 0]], [0.03, 0.014]);
      else foot.form(shoe, (c) => {
        c.moveTo(-0.02, -0.036);
        c.lineTo(0.03, -0.036);
        c.lineTo(0.034, 0.08);
        c.quadraticCurveTo(0.012, 0.1, 0, 0.07);
        c.quadraticCurveTo(-0.012, 0.03, -0.024, 0.026);
        c.closePath();
      });
    }, point ? shin : shin + (front ? toe * 0.5 : 0), !point && toe > 0 ? false : !point);
  };

  if (extra.back) pen.at(neck[0], neck[1], 1, extra.back, axis);
  arm(0);
  leg(0);
  leg(1);
  if (wear.legs === 'skirt') {
    // The hem swings with the knees
    const knees = ([0, 1] as const).map((i) => elbow(hip, feet[i], 0.228, 0.222, legs[i]));
    const [a, b] = knees[0][0] < knees[1][0] ? [knees[0], knees[1]] : [knees[1], knees[0]];
    const drop = Math.max(a[1], b[1], hip[1] + 0.1) + 0.02;
    const [x0, x1] = [Math.min(a[0] - 0.05, hip[0] - 0.13 * build), Math.max(b[0] + 0.05, hip[0] + 0.13 * build)];
    const skirt = (c: Ctx) => {
      c.moveTo(...at(0.72, -0.062 * build));
      c.quadraticCurveTo(hip[0] - 0.11 * build, hip[1] + 0.02, x0, drop);
      c.quadraticCurveTo((x0 + x1) / 2, drop + 0.05, x1, drop);
      c.quadraticCurveTo(hip[0] + 0.11 * build, hip[1] + 0.02, ...at(0.72, 0.062 * build));
      c.closePath();
    };
    pen.form(low, skirt);
    if (pixel > 60) pen.clip(skirt, () => pen.stroke(trim, 0.022, (c) => {
      c.moveTo(x0, drop - 0.034);
      c.quadraticCurveTo((x0 + x1) / 2, drop + 0.016, x1, drop - 0.034);
    }));
  }
  pen.limb(skin, [at(0.08, 0), at(-0.16, 0)], [0.034, 0.032]);
  const w = front ? 1 : 0.88;
  const body = [at(0.02, -0.045 * w), at(0.12, -0.094 * build * w), at(0.45, -0.076 * build * w), at(0.78, -0.074 * build ** 1.5 * w), at(1.06, -0.08 * build * w), at(1.14, 0), at(1.06, 0.08 * build * w), at(0.78, 0.074 * build ** 1.5 * w), at(0.45, 0.076 * build * w), at(0.12, 0.094 * build * w), at(0.02, 0.045 * w), at(0.07, 0)];
  const shape = (c: Ctx) => traceSmooth(c, body);
  if (wear.legs === 'trousers' || wear.legs === 'shorts') {
    pen.form(low, shape);
    pen.clip(shape, () => pen.facet(top, at(-0.2, -0.3), at(-0.2, 0.3), at(0.9, 0.3), at(0.9, -0.3)));
  } else pen.form(top, shape);
  if (pixel > 46 && cloth > 0) pen.clip(shape, () => {
    if (cloth === 1) for (const a of [0.2, 0.42, 0.64, 0.86]) pen.line(trim, 0.03, at(a, -0.2), at(a, 0.2));
    if (cloth === 2) for (let i = 0; i < 15; i++) pen.disc(trim, ...at(0.14 + Math.floor(i / 3) * 0.18, ((i % 3) - 1) * 0.062 + (Math.floor(i / 3) % 2) * 0.03), 0.014);
    if (cloth === 3) pen.facet(trim, at(0.3, -0.2), at(0.3, 0.2), at(0.56, 0.2), at(0.56, -0.2));
    if (cloth === 4) for (let i = 0; i < 9; i++) {
      const [a, b] = [0.2 + Math.floor(i / 3) * 0.28, ((i % 3) - 1) * 0.07 + (Math.floor(i / 3) % 2) * 0.035];
      pen.facet(trim, at(a - 0.11, b), at(a, b + 0.03), at(a + 0.11, b), at(a, b - 0.03));
    }
    if (cloth === 5) {
      for (const a of [0.2, 0.5, 0.8]) pen.line(trim, 0.024, at(a, -0.2), at(a, 0.2));
      for (const b of [-0.06, 0, 0.06]) pen.line(trim, 0.012, at(0, b), at(1.1, b));
    }
    if (cloth === 6) for (const b of [-0.09, -0.045, 0, 0.045, 0.09]) pen.line(trim, 0.017, at(0, b), at(1.2, b));
    if (cloth === 7) for (let i = 0; i < 8; i++) {
      const [x, y] = at(0.18 + Math.floor(i / 2) * 0.24, (i % 2 ? 0.045 : -0.045) + (Math.floor(i / 2) % 2) * 0.03);
      for (let k = 0; k < 4; k++) pen.disc(trim, ...polar(0.012, k * 1.57 + i, x, y), 0.0115);
    }
  });
  if (extra.chest) pen.at(neck[0], neck[1], 1, extra.chest, axis);
  const size = wear.child ? 0.128 : 0.106;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

/** The middle of the picture is the origin, and one unit is `share` of its short side. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, 0.012), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

// ── Waves. One unit is about the height of a crest. ─────────

/** The back of a wave from its foot over the crest to the tip of the curl, and its hollow face */
const BACK: readonly Dot[] = [[-1.45, 0.42], [-0.95, 0.02], [-0.5, -0.5], [-0.05, -0.92], [0.4, -1.05], [0.78, -0.86], [0.9, -0.52], [0.74, -0.32]];
const FACE: readonly Dot[] = [[1.5, 0.42], [0.86, 0.2], [0.3, 0.06], [0, -0.26], [0.1, -0.62], [0.4, -0.74], [0.66, -0.56], [0.74, -0.32]];
const ribAt = (t: number): Dot[] => BACK.map((dot, i) => between(dot, FACE[i], t));

function drawWave(pen: Pen, bands: readonly string[], line: string, foam: string) {
  const { pixel } = pen;
  const whole = (c: Ctx) => {
    traceSmooth(c, BACK, false);
    const back = [...FACE].reverse();
    for (let i = 0; i < back.length - 1; i++) {
      const at = (k: number) => back[Math.max(0, Math.min(back.length - 1, k))];
      const [a, b, d, e] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
      c.bezierCurveTo(b[0] + (d[0] - a[0]) / 6, b[1] + (d[1] - a[1]) / 6, d[0] - (e[0] - b[0]) / 6, d[1] - (e[1] - b[1]) / 6, d[0], d[1]);
    }
    c.lineTo(1.5, 1.4);
    c.lineTo(-1.45, 1.4);
    c.closePath();
  };
  // The shade inside the curl
  pen.disc(bands[0], 0.44, -0.3, 0.42, 0.46);
  pen.form(bands[0], whole, pen.rim, line);
  pen.clip(whole, () => {
    const count = 7;
    for (let k = 0; k < count; k++) {
      const [a, b] = [ribAt(k / count), ribAt((k + 1) / count)];
      pen.form(bands[k % bands.length], (c) => {
        traceSmooth(c, a, false);
        for (const dot of sampleLimb([...b].reverse(), [0], 5)) c.lineTo(dot[0], dot[1]);
        // The foot runs on below the next row
        for (const [from, to] of [[b[1], b[0]], [a[1], a[0]]]) c.lineTo(from[0] + (to[0] - from[0]) * 3, from[1] + (to[1] - from[1]) * 3);
        c.closePath();
      }, 0);
    }
    if (pixel > 60) for (let k = 1; k < count; k++) pen.curve(k % 2 ? foam : line, k % 2 ? 0.022 : 0.01, ribAt(k / count));
  });
  // Scalloped foam from the crest to the tip
  const crest = sampleLimb(BACK, [0], 5).slice(11);
  const lace = crest.filter((_, i) => i % 2 === 0);
  const r = (i: number) => 0.075 + 0.055 * Math.sin((i / lace.length) * Math.PI) + (i > lace.length - 4 ? 0.035 : 0);
  const cloud = (more: number) => (c: Ctx) => lace.forEach(([x, y], i) => {
    c.moveTo(x + r(i) + more, y);
    c.arc(x, y, r(i) + more, 0, TAU);
  });
  pen.form(line, cloud(Math.max(0.012, 1 / pixel)), 0);
  pen.form(foam, cloud(0), 0);
  if (pixel > 50) lace.forEach(([x, y], i) => pen.arc(withAlpha(line, 0.7), 0.012, x, y, r(i) * 0.6, 0.4 + i * 0.3, 2.6 + i * 0.3));
  for (const [x, y, s] of [[0.98, -0.16, 0.035], [0.86, -0.06, 0.025], [1.08, -0.34, 0.022], [0.62, -1.18, 0.03], [0.86, -1.08, 0.02]]) pen.ball(foam, x, y, s, s, 0, 0.012);
}

/** A board seen a little from above, with its own design; the feet stand on y = 0 */
function drawBoard(pen: Pen, color: string, trim: string, design: number, long = 0.56) {
  const trace = (c: Ctx) => {
    c.moveTo(-long, 0);
    c.quadraticCurveTo(-long * 0.7, -0.075, 0, -0.075);
    c.quadraticCurveTo(long * 0.75, -0.07, long * 1.06, -0.05);
    c.quadraticCurveTo(long * 0.8, 0.075, 0, 0.08);
    c.quadraticCurveTo(-long * 0.8, 0.08, -long, 0);
  };
  pen.form(color, trace);
  pen.clip(trace, () => {
    if (design === 0) for (let i = -5; i < 6; i++) pen.facet(trim, [i * 0.13, -0.1], [i * 0.13 + 0.06, -0.1], [i * 0.13 + 0.02, 0.1], [i * 0.13 - 0.04, 0.1]);
    if (design === 1) pen.flat(trim, -1, -0.02, 2, 0.045);
    if (design === 2) for (let i = -4; i < 5; i++) for (let k = 0; k < 6; k++) pen.disc(trim, i * 0.17 + Math.cos(k * 1.05) * 0.038, Math.sin(k * 1.05) * 0.03, 0.02, 0.016);
    if (design === 3) for (let i = -9; i < 10; i++) pen.flat(trim, i * 0.075, wrap(i, 2) ? -0.08 : 0, 0.075, 0.08);
    if (design === 4) for (const s of [-1, 1]) pen.facet(trim, [s * 0.18, 0], [s * 0.36, -0.1], [s * 0.7, -0.1], [s * 0.7, 0.1], [s * 0.36, 0.1]);
  });
}

function drawGull(pen: Pen, line: string) {
  const { look } = pen;
  const body = look.pale;
  const wing = lerpColor(look.ink, look.pale, 0.6);
  pen.poly(wing, [[0.05, -0.04], [-0.12, -0.3], [-0.4, -0.38], [-0.16, -0.16], [-0.1, 0]]);
  pen.form(body, (c) => traceSmooth(c, [[0.24, -0.07], [0.1, -0.09], [-0.12, -0.03], [-0.34, 0.01], [-0.12, 0.09], [0.1, 0.08], [0.25, 0.01]]), pen.rim, line);
  pen.poly(wing, [[0.08, -0.02], [0.12, -0.3], [0.38, -0.46], [0.22, -0.16], [0.04, 0.04], [-0.1, 0.02]]);
  pen.poly(near(look, 38, 0.66), [[0.24, -0.07], [0.38, -0.03], [0.24, 0]]);
  pen.disc(look.ink, 0.2, -0.055, 0.014);
  // The teeth that somebody lost
  pen.form(near(look, 352, 0.6), (c) => {
    c.moveTo(0.32, -0.01);
    c.bezierCurveTo(0.32, 0.16, 0.56, 0.16, 0.56, -0.01);
    c.quadraticCurveTo(0.44, 0.06, 0.32, -0.01);
  });
  for (let i = 0; i < 4; i++) pen.box(look.pale, 0.355 + i * 0.043, 0.0 + (i % 3 ? 0.022 : 0.008), 0.036, 0.045, 0.01, 0.008);
}

interface Ride {
  pose: Pose;
  extra?: (look: Look, wear: Wear, trim: string) => Extras;
  /** Things on the board */
  aboard?: (pen: Pen, trim: string) => void;
}

const RIDES: readonly Ride[] = [
  { // With the handbag
    pose: { hip: [-0.03, -0.42], neck: [0.03, -0.73], hands: [[-0.28, -0.72], [0.31, -0.68]], feet: [[-0.22, 0], [0.2, 0]], legs: [1, -1], arms: [1, -1], face: 1, mood: 'laugh' },
    extra: (look, _, trim) => ({ held: [null, (p) => {
      p.arc(deep(look, trim, 0.4), 0.016, 0, 0.07, 0.06, Math.PI, TAU);
      p.box(trim, -0.09, 0.07, 0.18, 0.13, 0.03);
      p.disc(near(look, 48, 0.8), 0, 0.09, 0.018);
    }] }),
  },
  { // Knits
    pose: { hip: [-0.08, -0.12], neck: [-0.09, -0.44], hands: [[0.08, -0.34], [0.13, -0.3]], feet: [[0.3, -0.02], [0.36, 0]], legs: [-1, -1], arms: [-1, -1], face: 1, nod: 0.14, mood: 'smile' },
    extra: (look, _, trim) => ({ held: [null, (p) => {
      p.poly(trim, [[-0.02, -0.02], [0.12, -0.04], [0.16, 0.26], [0.02, 0.28]]);
      for (const y of [0.04, 0.12, 0.2]) p.line(light(look, trim, 0.6), 0.016, [0.01, y], [0.14, y - 0.02]);
      for (const s of [-1, 1]) p.line(look.pale, 0.016, [0.05 - s * 0.14, 0.03], [0.05 + s * 0.14, -0.1]);
    }] }),
    aboard: (pen, trim) => {
      pen.curve(trim, 0.012, [[0.26, -0.1], [0.2, -0.02], [-0.3, -0.05]]);
      pen.ball(trim, -0.36, -0.08, 0.09);
      for (const a of [0.2, 0.9]) pen.arc(deep(pen.look, trim, 0.3), 0.012, -0.36, -0.08, 0.055, a, a + 2.4);
    },
  },
  { // Stands on her head
    pose: { hip: [0, -0.6], neck: [0, -0.28], hands: [[-0.2, -0.02], [0.2, -0.02]], feet: [[-0.3, -0.92], [0.12, -1.04]], legs: [-1, 1], arms: [-1, 1], face: 0, nod: -Math.PI * 0.25, mood: 'laugh', point: true },
  },
  { // The classic one
    pose: { hip: [-0.1, -0.34], neck: [0.06, -0.62], hands: [[-0.28, -0.72], [0.36, -0.56]], feet: [[-0.26, 0], [0.24, 0]], legs: [1, -1], arms: [1, 1], face: 1, mood: 'laugh' },
  },
  { // Tea in the armchair
    pose: { hip: [-0.06, -0.26], neck: [-0.1, -0.57], hands: [[-0.2, -0.34], [0.16, -0.5]], feet: [[0.24, 0], [0.3, 0]], legs: [-1, -1], arms: [1, -1], face: 1, mood: 'smile' },
    extra: (look, _, trim) => ({
      back: (p) => {
        p.box(trim, -0.2, -0.1, 0.3, 0.5, [0.12, 0.12, 0.02, 0.02]);
        p.box(deep(look, trim, 0.2), -0.18, 0.24, 0.42, 0.26, 0.05);
      },
      held: [null, (p) => {
        p.box(look.pale, -0.02, -0.09, 0.1, 0.07, [0, 0, 0.035, 0.035]);
        p.ball(look.pale, 0.03, -0.01, 0.085, 0.018);
        for (const x of [0, 0.05]) p.curve(withAlpha(look.pale, 0.9), 0.014, [[x, -0.12], [x + 0.025, -0.17], [x, -0.22]]);
      }],
    }),
  },
  { // Sails with the umbrella
    pose: { hip: [-0.1, -0.4], neck: [-0.02, -0.71], hands: [[0.14, -0.86], [0.18, -0.92]], feet: [[-0.2, 0], [0.18, 0]], legs: [1, -1], arms: [-1, -1], face: 1, mood: 'open' },
    extra: (look, _, trim) => ({ held: [null, (p) => {
      p.line(look.ink, 0.02, [-0.06, 0.1], [0.12, -0.28]);
      p.at(0.13, -0.3, 1, (u) => {
        u.form(trim, (c) => {
          c.moveTo(-0.36, 0);
          c.bezierCurveTo(-0.32, -0.38, 0.32, -0.38, 0.36, 0);
          for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.27 - i * 0.18, -0.07, 0.18 - i * 0.18, 0);
        });
        for (const x of [-0.18, 0, 0.18]) u.curve(light(look, trim, 0.7), 0.016, [[0, -0.28], [x * 0.8, -0.2], [x, -0.02]]);
      }, 0.44);
    }] }),
  },
  { // On one leg
    pose: { hip: [0, -0.45], neck: [0.05, -0.76], hands: [[-0.2, -0.98], [0.28, -1]], feet: [[-0.36, -0.42], [0.02, 0]], legs: [1, 1], arms: [1, -1], face: 0, mood: 'smile', point: true },
  },
  { // With the cat in front
    pose: { hip: [-0.12, -0.36], neck: [-0.06, -0.67], hands: [[-0.34, -0.8], [0.2, -0.82]], feet: [[-0.28, 0], [0.12, 0]], legs: [1, -1], arms: [1, -1], face: 1, mood: 'laugh' },
    aboard: (pen) => {
      const { look } = pen;
      const fur = near(look, 28, 0.6);
      pen.limb(fur, [[0.3, -0.05], [0.18, -0.1], [0.2, -0.24]], [0.022, 0.022, 0.015]);
      pen.blob(fur, [[0.28, -0.02], [0.3, -0.2], [0.38, -0.27], [0.45, -0.2], [0.46, -0.02]]);
      for (const s of [-1, 1]) pen.poly(fur, [[0.41 + s * 0.02, -0.33], [0.41 + s * 0.085, -0.42], [0.41 + s * 0.085, -0.28]]);
      pen.ball(fur, 0.41, -0.28, 0.09, 0.08);
      for (const s of [-1, 1]) pen.disc(look.ink, 0.42 + s * 0.032, -0.29, 0.012, 0.016);
      pen.line(look.ink, 0.01, [0.4, -0.25], [0.44, -0.25]);
    },
  },
  { // Lies and reads
    pose: { hip: [-0.18, -0.09], neck: [0.12, -0.2], hands: [[0.3, -0.06], [0.36, -0.16]], feet: [[-0.5, -0.3], [-0.58, -0.08]], legs: [1, 1], arms: [1, 1], face: 1, nod: -0.9, mood: 'smile', point: true },
    extra: (look, _, trim) => ({ held: [null, (p) => {
      p.poly(trim, [[0, 0.1], [0.05, -0.14], [0.2, -0.12], [0.16, 0.12]]);
      p.facet(look.pale, [-0.01, 0.08], [0.03, -0.13], [0.06, -0.13], [0.02, 0.09]);
    }] }),
  },
];

// scheme-mode: semantic — bg for the foam and the beach, foregrounds for water, suits and boards
export const surfingGrandmothers: PatternGenerator = {
  name: 'surfing-grandmothers',
  displayName: 'Surfing Grandmothers',
  description:
    'The grandmothers’ club rides great curling waves in bold bands: one with her handbag, one knits in the tunnel, one stands on her head, a gull carries somebody’s teeth, and a grandfather holds the towels on the beach.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const waveSize = getParam(options, paramDefs, 'waveSize');
    const swell = getParam(options, paramDefs, 'swell');
    const surfers = getParam(options, paramDefs, 'surfers');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, firstRide, step, firstHue] = rolls(forkRand(rand), 5);
    const waveAt = forkPlaces(rand);
    const ladyAt = forkPlaces(rand);
    const beachAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.37 * waveSize, 76);

    const colors = look.single ? look.brights : look.brights.map((color) => toned(look, color, 0.54));
    const line = lerpColor(ink, near(look, 215, 0.2), 0.3);
    const foam = lerpColor(pale, near(look, 200, 0.8), look.single ? 0 : 0.06);
    const sea = (hue: number, level: number) => (look.single ? toned(look, colors[0], level) : near(look, hue, level));
    const seas = [[0.24, 0.42, 0.62], [0.3, 0.5, 0.72], [0.2, 0.36, 0.56]].map((levels, i) => {
      const hue = [212, 176, 222][i];
      return [sea(hue, levels[0]), sea(hue, levels[2]), sea(hue, levels[1]), lerpColor(sea(hue, levels[2]), pale, 0.55)];
    });
    pen.flat(lerpColor(bg, sea(205, 0.7), night ? 0.12 : 0.3), -halfX, -halfY, halfX * 2, halfY * 2);

    const [across, down] = [2.36, 0.82];
    const visible = halfY / getOversampleScale(options);
    // The beach lies on the lower edge
    const shore = visible - 0.34;
    const offY = shore - 0.12 - (slideY < 0.5 ? 0.06 : 0.14);
    const offX = (slideX - 0.5) * across;
    const suits = [...colors, light(look, colors[0], 0.5)];
    const stride = pick([1, 2, 4, 5], step);
    const dress = (own: Rand, behind: string): Wear => {
      const wear = wearOf(look, own, behind, suits);
      const [hat, glasses, build, grey, cloth] = rolls(own, 5);
      wear.old = true;
      wear.hair = distinct(wear.skin, [lerpColor(ink, pale, grey < 0.5 ? 0.92 : 0.7), lerpColor(ink, pale, 0.45), ink], 60);
      wear.style = pick([2, 4, 7, 2, 0], grey);
      wear.hat = hat < 0.55 ? 'swim' : hat < 0.7 ? 'scarf' : hat < 0.82 ? 'straw' : 'none';
      if (glasses < 0.5) wear.glasses = distinct(wear.skin, [pick(suits, glasses * 2), ink], 90);
      wear.build = 0.95 + build * 0.6;
      wear.cloth = 1 + Math.floor(cloth * 7);
      wear.legs = 'shorts';
      wear.low = wear.top;
      wear.sleeve = 0.5;
      wear.shoe = wear.skin;
      return wear;
    };

    for (let row = Math.floor((-halfY - offY - 0.6) / down); row <= 0; row++) {
      const ground = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const bands = seas[wrap(row, seas.length)];
      for (let col = Math.floor((-halfX - shift - 1.6) / across); col * across + shift < halfX + 1.6; col++) {
        const x = shift + col * across;
        const [grow, gullRoll, thereA, thereB, designA, designB] = rolls(waveAt(row, col), 6);
        const high = swell * (0.93 + grow * 0.14);
        const serial = col * 2 + row * 5;
        const rideOf = (k: number) => RIDES[wrap((serial + k) * stride + Math.floor(firstRide * RIDES.length), RIDES.length)];
        /** One lady with her board, at a place of the wave */
        const lady = (k: number, px: number, py: number, tilt: number, size: number, design: number, mirror = false) => {
          const own = ladyAt(row, col, k);
          const ride = rideOf(k);
          const wear = dress(own, bands[1]);
          const [hue, hue2, turn] = rolls(own, 3);
          const board = distinct(bands[1], [pick(suits, hue), ...suits, pale], 110);
          const trim = distinct(board, [pick(suits, hue2), pale, ink], 110);
          const thing = distinct(wear.top, [pick(suits, turn), ...suits, pale], 110);
          pen.at(x + px, ground + py * high, size, (p) => {
            // Spray behind the board
            for (let i = 0; i < 6; i++) p.ball(foam, -0.5 - i * 0.07, 0.03 - (i % 3) * 0.05, 0.09 - i * 0.008, undefined, 0, 0.016);
            drawBoard(p, board, trim, Math.floor(design * 5));
            drawPerson(p, wear, ride.pose, ride.extra?.(look, wear, thing) ?? {});
            ride.aboard?.(p, thing);
            for (let i = 0; i < 5; i++) p.ball(foam, 0.3 + i * 0.08, 0.1 - (i % 2) * 0.02, 0.055, 0.045, 0, 0.014);
          }, tilt, mirror, 0.017);
        };
        // Down the back of the wave
        pen.at(x, ground, 1, (p) => {
          p.ctx.scale(1, high);
          drawWave(p, bands, line, foam);
        }, 0, false, 0.02);
        if (wrap(serial, 7) === 3) {
          // The very old lady walks along the crest
          const wear = dress(ladyAt(row, col, 7), bands[1]);
          Object.assign(wear, { legs: 'skirt', hat: 'straw', sleeve: 0.95, low: distinct(wear.top, [...suits, pale], 100) });
          pen.at(x + 0.12, ground - 1.0 * high, 0.6, (p) => {
            p.limb(near(look, 28, 0.36), [[0.27, -0.44], [0.3, 0.05]], [0.014, 0.014]);
            drawPerson(p, wear, { hip: [-0.05, -0.44], neck: [0.06, -0.72], hands: [[-0.2, -0.5], [0.26, -0.46]], feet: [[-0.2, 0], [0.12, 0.02]], face: 1, mood: 'smile' });
          }, 0.06, false, 0.018);
        } else if (thereA < surfers) lady(0, -0.62, -0.46, -0.72, 0.62, designA, true);
        if (thereB < surfers) lady(1, 0.66, 0.06, 0.16, 0.66, designB);
        if (gullRoll < 0.4) pen.at(x + 1.12, ground - 0.86 * high, 0.62, (p) => drawGull(p, line), -0.1, gullRoll < 0.2, 0.018);
      }
    }

    // Beach
    const sand = night ? toned(look, near(look, 42, 0.4), 0.34) : lerpColor(near(look, 42, 0.86), pale, 0.45);
    const edge = (lift: number) => (c: Ctx) => {
      c.moveTo(-halfX, halfY + 0.1);
      const first = Math.floor((-halfX - offX) / 0.34) - 1;
      c.lineTo(offX + first * 0.34, shore + lift);
      for (let i = first; i * 0.34 + offX < halfX + 0.4; i++) c.quadraticCurveTo(offX + (i + 0.5) * 0.34, shore + lift - 0.13, offX + (i + 1) * 0.34, shore + lift);
      c.lineTo(halfX, halfY + 0.1);
      c.closePath();
    };
    pen.form(foam, edge(-0.02), 0.02, line);
    pen.form(sand, edge(0.06), 0);
    for (let i = Math.floor((-halfX - offX) / 1.7) - 1; i * 1.7 + offX < halfX + 1; i++) {
      const own = beachAt(i);
      const [what, hue, hue2, dx] = rolls(own, 4);
      const x = offX + (i + dx * 0.3 + 0.3 * firstHue) * 1.7;
      const y = shore + 0.24;
      const [a, b] = [pick(suits, hue), pick(suits, hue2)];
      if (wrap(i, 2) === 0) {
        // The grandfather with all the towels
        const wear = wearOf(look, own, sand, suits);
        Object.assign(wear, { old: true, hair: distinct(wear.skin, [pale, lerpColor(ink, pale, 0.5)], 60), style: 6, hat: 'cap', cloth: 1, legs: 'shorts', build: 1.25 });
        pen.at(x, y, 0.62, (p) => drawPerson(p, wear, { hip: [0, -0.44], neck: [0, -0.75], hands: [[-0.1, -0.5], [0.13, -0.5]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'smile' }, {
          held: [null, (h) => [a, pale, b, colors[0], light(look, b, 0.5)].forEach((color, k) => {
            h.box(color, -0.34, -0.02 - k * 0.055, 0.42, 0.055, 0.02);
            h.flat(distinct(color, [pale, ink], 90), -0.27, -0.02 - k * 0.055, 0.03, 0.05);
          })],
        }), 0, false, 0.018);
        pen.poly(near(look, 40, 0.8), [[x + 0.3, y - 0.12], [x + 0.62, y - 0.12], [x + 0.58, y + 0.06], [x + 0.34, y + 0.06]]);
        pen.box(a, x + 0.38, y - 0.24, 0.08, 0.14, 0.02);
        pen.ball(b, x + 0.52, y - 0.14, 0.06);
      } else {
        const tone = distinct(a, [b, pale], 90);
        pen.line(ink, 0.024, [x + 0.05, y + 0.08], [x, y - 0.5]);
        pen.at(x, y - 0.5, 1, (u) => {
          for (let k = 0; k < 6; k++) u.form(k % 2 ? pale : tone, (c) => {
            c.moveTo(0, -0.22);
            c.quadraticCurveTo((k - 3) * 0.13, -0.18, (k - 3) * 0.15, 0.02);
            c.quadraticCurveTo((k - 2.5) * 0.15, 0.06, (k - 2) * 0.15, 0.02);
            c.quadraticCurveTo((k - 2) * 0.13, -0.18, 0, -0.22);
          });
        }, -0.12);
        for (let k = 0; k < 3; k++) pen.box(what < 0.5 ? b : tone, x + 0.3 + k * 0.14, y - 0.02, 0.09, 0.05, 0.02);
      }
    }
    ctx.restore();
  },
};
