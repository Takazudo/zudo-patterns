import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fruitSize', label: 'Fruit Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'harvest', label: 'Harvest', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'courtyard', label: 'Courtyard Life', min: 0.25, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

/** Dots on a slanted grid. `full` gives their size from 0 to 0.7, and they never sit closer than some pixels. */
function screenTone(pen: Pen, color: string, [x0, y0, x1, y1]: Area, full: (x: number, y: number) => number, gap = 0.02) {
  const { ctx } = pen;
  const step = Math.max(gap, 4.4 / pen.pixel);
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let j = Math.floor(y0 / step); j * step <= y1; j++) for (let i = Math.floor(x0 / step); i * step <= x1; i++) {
    const [x, y] = [(i + (j % 2 ? 0.5 : 0)) * step, j * step];
    const r = Math.min(0.66, full(x, y)) * step;
    if (r < step * 0.1) continue;
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  }
  ctx.fill();
}

/** The middle of the picture is the origin, and one unit is `share` of its short side. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, 0.012), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

/** Usual ways to stand and sit; hands are added per person */
const STAND = { hip: [0, -0.46], neck: [0, -0.78], feet: [[-0.07, 0], [0.07, 0]] } as const;
/** On the ground */
const LOW = { hip: [-0.1, -0.07], neck: [-0.08, -0.39], feet: [[0.24, 0], [0.3, 0]] } as const;
const KNEEL = { hip: [-0.08, -0.24], neck: [0.02, -0.55], feet: [[-0.26, 0], [0.12, 0]] } as const;
const CLIMB = { hip: [-0.05, -0.42], neck: [0.03, -0.73], feet: [[-0.03, 0], [0.1, -0.14]] } as const;

// ── Cats. One unit is about as high as a cat that sits. ─────────

interface Fur {
  base: string;
  mark: string;
  second: string;
  belly: string;
  /** Ears, paws and the end of the tail */
  tips: string;
  kind: 'plain' | 'tabby' | 'patches' | 'spots' | 'mask' | 'bib';
  eye: string;
  pink: string;
  line: string;
  shade: string;
}
type CatMood = 'calm' | 'happy' | 'sleep' | 'keen';

/** Fur with its marks and a tone on the side away from the light */
function pelt(pen: Pen, fur: Fur, points: readonly Dot[], [x0, y0, x1, y1]: Area, lying = true, more?: () => void) {
  const trace = (c: Ctx) => traceSmooth(c, points);
  const [w, h] = [x1 - x0, y1 - y0];
  pen.form(fur.base, trace, pen.rim, fur.line);
  pen.clip(trace, () => {
    if (fur.kind === 'tabby') {
      const count = Math.round((lying ? w : h) / 0.115);
      for (let i = 0; i < count; i++) {
        const t = (i + 0.4) / count;
        if (lying) pen.limb(fur.mark, [[x0 + w * t, y0 - 0.02], [x0 + w * t + 0.025, y0 + h * 0.24], [x0 + w * t - 0.015, y0 + h * (0.44 + (i % 2) * 0.12)]], [0.026, 0.02, 0.003], 0);
        else for (const s of [0, 1]) pen.limb(fur.mark, [[s ? x1 : x0, y0 + h * t], [mix(s ? x1 : x0, x0 + w / 2, 0.42), y0 + h * t + 0.02], [mix(s ? x1 : x0, x0 + w / 2, 0.72), y0 + h * t]], [0.026, 0.02, 0.003], 0);
      }
    }
    if (fur.kind === 'patches') for (const [x, y, rx, ry, which] of [[0.2, 0.2, 0.2, 0.34, 0], [0.62, 0.12, 0.17, 0.28, 1], [0.9, 0.55, 0.16, 0.34, 0], [0.42, 0.72, 0.1, 0.14, 1]]) {
      pen.blob(which ? fur.second : fur.mark, Array.from({ length: 7 }, (_, i): Dot => polar(1 + (i % 2 ? 0.16 : -0.12), (i / 7) * TAU + x * 5)).map(([a, b]): Dot => [x0 + w * x + a * w * rx, y0 + h * y + b * h * ry]), 0);
    }
    if (fur.kind === 'spots') for (let j = 0; j * 0.1 < h; j++) for (let i = 0; i * 0.13 < w; i++) pen.disc(fur.mark, x0 + i * 0.13 + (j % 2) * 0.065, y0 + 0.03 + j * 0.1, 0.027 + ((i * 3 + j) % 3) * 0.007, 0.021, i + j);
    more?.();
    screenTone(pen, fur.shade, [x0, y0, x1, y1], (x, y) => ((y - y0) / h - 0.42) * 0.62 + ((x - x0) / w - 0.5) * 0.34);
  });
}

function furLimb(pen: Pen, fur: Fur, points: readonly Dot[], widths: readonly number[], tail = false, far = false) {
  const base = far ? lerpColor(fur.base, fur.line, 0.2) : fur.base;
  pen.limb(base, points, widths);
  const spots = sampleLimb(points, widths, 5);
  if (fur.kind === 'tabby' || (tail && fur.kind === 'spots')) for (let i = 2; i < spots.length - 1; i += tail ? 2 : 3) {
    const [[x, y, r], [nx, ny]] = [spots[i], spots[i + 1]];
    const a = Math.atan2(ny - y, nx - x) + Math.PI / 2;
    pen.line(far ? deep(pen.look, fur.mark, 0.2) : fur.mark, 0.032, [x + Math.cos(a) * r * 0.92, y + Math.sin(a) * r * 0.92], tail ? [x - Math.cos(a) * r * 0.92, y - Math.sin(a) * r * 0.92] : [x + Math.cos(a) * r * 0.1, y + Math.sin(a) * r * 0.1]);
  }
  if (fur.tips !== fur.base) {
    const from = Math.floor(spots.length * (tail ? 0.72 : 0.7));
    pen.limb(far ? lerpColor(fur.tips, fur.line, 0.2) : fur.tips, spots.slice(from).map(([x, y]): Dot => [x, y]), spots.slice(from).map(([, , r]) => r), 0);
  }
}

function paw(pen: Pen, fur: Fur, x: number, y: number, r = 0.062, turn = 0) {
  pen.at(x, y, r, (p) => {
    p.form(fur.tips, (c) => c.ellipse(0.15, 0, 1.32, 0.86, 0, 0, TAU), 0.17, fur.line);
    for (const k of [0.45, 0.95]) p.line(fur.tips === fur.line ? pen.look.pale : fur.line, 0.13, [k, 0.02], [k + 0.08, 0.56]);
  }, turn);
}

/** Head with a radius of one */
function catHead(pen: Pen, fur: Fur, mood: CatMood, gaze: Dot = [0, 0]) {
  const { look } = pen;
  const { base, mark, second, belly, tips, kind, eye, pink, line } = fur;
  for (const s of [-1, 1]) {
    const tone = kind === 'mask' ? tips : kind === 'patches' ? (s < 0 ? mark : second) : base;
    pen.form(tone, (c) => {
      c.moveTo(s * 1.0, 0);
      c.quadraticCurveTo(s * 1.14, -0.8, s * 1.0, -1.26);
      c.quadraticCurveTo(s * 0.52, -1.08, s * 0.16, -0.74);
      c.closePath();
    }, pen.rim, line);
    pen.facet(pink, [s * 0.84, -0.5], [s * 0.9, -1.02], [s * 0.44, -0.8]);
  }
  const skull: Dot[] = [[0, -0.84], [0.56, -0.76], [0.98, -0.26], [1.12, 0.2], [0.76, 0.66], [0, 0.82], [-0.76, 0.66], [-1.12, 0.2], [-0.98, -0.26], [-0.56, -0.76]];
  const trace = (c: Ctx) => traceSmooth(c, skull);
  pen.form(base, trace, pen.rim, line);
  pen.clip(trace, () => {
    if (kind === 'tabby') {
      for (const x of [-0.28, 0, 0.28]) pen.limb(mark, [[x * 1.2, -0.95], [x * 0.8, -0.44]], [0.1, 0.03], 0);
      for (const s of [-1, 1]) for (const y of [0, 0.26]) pen.limb(mark, [[s * 1.2, y - 0.05], [s * 0.74, y + 0.04]], [0.075, 0.02], 0);
    }
    if (kind === 'patches') {
      pen.disc(mark, -0.62, -0.42, 0.56, 0.6, 0.4);
      pen.disc(second, 0.78, -0.56, 0.42, 0.44);
    }
    if (kind === 'spots') for (const [x, y] of [[-0.3, -0.62], [0, -0.68], [0.3, -0.62], [-0.84, 0.1], [0.84, 0.1], [-0.72, 0.34], [0.72, 0.34]]) pen.disc(mark, x, y, 0.09, 0.07);
    if (kind === 'mask') pen.disc(tips, 0, 0.16, 0.66, 0.6);
    if (kind === 'bib') pen.facet(belly, [0, -0.6], [0.34, 0.2], [0.8, 1], [-0.8, 1], [-0.34, 0.2]);
    screenTone(pen, fur.shade, [-1.2, -0.2, 1.2, 0.9], (x, y) => (y - 0.2) * 0.62 + x * 0.2, 0.1);
  });
  const muzzle = kind === 'mask' ? lerpColor(tips, base, 0.3) : belly;
  for (const s of [-1, 1]) pen.disc(muzzle, s * 0.2, 0.36, 0.3, 0.25);
  for (const s of [-1, 1]) {
    const [x, y] = [s * 0.46, -0.06];
    const dark = distinct(kind === 'patches' ? (s < 0 ? mark : base) : kind === 'mask' ? tips : base, [look.ink, look.pale], 95);
    if (mood === 'calm' || mood === 'keen') {
      const r = mood === 'keen' ? 0.29 : 0.25;
      pen.ball(eye, x, y, r, r * 1.04, 0, 0.07);
      pen.disc(look.ink, x + gaze[0] * 0.08, y + gaze[1] * 0.06, mood === 'keen' ? 0.2 : 0.1, mood === 'keen' ? 0.22 : 0.21);
      pen.disc(look.pale, x + gaze[0] * 0.08 - 0.07, y + gaze[1] * 0.06 - 0.1, 0.065);
    } else pen.arc(dark, 0.095, x, y + (mood === 'happy' ? 0.12 : -0.08), 0.22, mood === 'happy' ? Math.PI * 1.1 : Math.PI * 0.1, mood === 'happy' ? Math.PI * 1.9 : Math.PI * 0.9);
  }
  const lip = distinct(muzzle, [look.ink, look.pale], 95);
  pen.form(pink, (c) => {
    c.moveTo(-0.13, 0.17);
    c.quadraticCurveTo(0, 0.12, 0.13, 0.17);
    c.quadraticCurveTo(0.08, 0.3, 0, 0.31);
    c.quadraticCurveTo(-0.08, 0.3, -0.13, 0.17);
  }, 0.03, look.ink);
  pen.curve(lip, 0.055, [[-0.26, 0.4], [-0.12, 0.49], [0, 0.32], [0.12, 0.49], [0.26, 0.4]]);
  for (const s of [-1, 1]) for (const k of [-1, 0, 1]) pen.line(withAlpha(look.ink, 0.85), 0.03, [s * 0.62, 0.34 + k * 0.09], [s * 1.5, 0.3 + k * 0.24]);
}
const headAt = (pen: Pen, fur: Fur, x: number, y: number, r: number, mood: CatMood, turn = 0, gaze: Dot = [0, 0]) => pen.at(x, y, r, (head) => catHead(head, fur, mood, gaze), turn, false, 0.07);

const POSES = {
  sit(pen: Pen, fur: Fur, mood: CatMood, push = false) {
    furLimb(pen, fur, [[0.22, -0.08], [0.5, -0.03], [0.68, -0.14], [0.6, -0.3]], [0.06, 0.06, 0.055, 0.03], true);
    pelt(pen, fur, [[0, -0.74], [0.18, -0.64], [0.28, -0.4], [0.35, -0.12], [0.26, 0], [-0.26, 0], [-0.35, -0.12], [-0.28, -0.4], [-0.18, -0.64]], [-0.36, -0.76, 0.36, 0.02], false, () => {
      if (fur.belly !== fur.base) pen.disc(fur.belly, 0, -0.42, 0.13, 0.24);
    });
    for (const s of [-1, 1]) {
      pen.curve(fur.line, 0.012, [[s * 0.2, -0.27], [s * 0.31, -0.18], [s * 0.3, -0.05]]);
      paw(pen, fur, s * 0.25, -0.035, 0.05);
    }
    if (push) {
      furLimb(pen, fur, [[0.06, -0.44], [0.07, -0.24], [0.06, -0.06]], [0.07, 0.056, 0.052]);
      paw(pen, fur, 0.05, -0.035);
      furLimb(pen, fur, [[-0.12, -0.56], [-0.34, -0.5], [-0.52, -0.6]], [0.075, 0.06, 0.055]);
      paw(pen, fur, -0.54, -0.61, 0.058, 3.4);
    } else for (const s of [-1, 1]) {
      furLimb(pen, fur, [[s * 0.09, -0.46], [s * 0.085, -0.24], [s * 0.075, -0.06]], [0.066, 0.056, 0.052]);
      paw(pen, fur, s * 0.07 - 0.01, -0.035);
    }
    headAt(pen, fur, push ? -0.03 : 0, -0.84, 0.215, mood, push ? -0.12 : 0, push ? [-0.9, 0.4] : [0, 0]);
  },
  sleep(pen: Pen, fur: Fur) {
    pelt(pen, fur, [[-0.7, -0.08], [-0.68, -0.3], [-0.42, -0.5], [-0.02, -0.54], [0.34, -0.44], [0.54, -0.2], [0.5, 0], [-0.54, 0]], [-0.7, -0.55, 0.56, 0.02], true);
    pen.curve(fur.line, 0.013, [[-0.2, -0.3], [-0.42, -0.34], [-0.55, -0.16], [-0.4, -0.02]]);
    furLimb(pen, fur, [[-0.62, -0.12], [-0.54, -0.02], [-0.2, 0], [0.14, -0.03]], [0.06, 0.066, 0.06, 0.036], true);
    furLimb(pen, fur, [[0.2, -0.14], [0.4, -0.03], [0.7, -0.03]], [0.07, 0.058, 0.052]);
    paw(pen, fur, 0.74, -0.03);
    headAt(pen, fur, 0.47, -0.24, 0.215, 'sleep', 0.16);
  },
  belly(pen: Pen, fur: Fur) {
    furLimb(pen, fur, [[-0.5, -0.1], [-0.76, -0.04], [-0.96, -0.12], [-1.02, -0.28]], [0.055, 0.055, 0.05, 0.028], true);
    furLimb(pen, fur, [[-0.24, -0.34], [-0.2, -0.56], [-0.08, -0.62]], [0.1, 0.066, 0.05], false, true);
    furLimb(pen, fur, [[0.34, -0.3], [0.42, -0.5], [0.52, -0.5]], [0.07, 0.054, 0.05], false, true);
    pelt(pen, fur, [[-0.56, -0.04], [-0.6, -0.22], [-0.42, -0.4], [-0.02, -0.46], [0.34, -0.38], [0.54, -0.18], [0.5, 0], [-0.4, 0.01]], [-0.62, -0.47, 0.56, 0.02], true, () => pen.disc(lerpColor(fur.belly, fur.base, 0.12), 0, -0.42, 0.46, 0.17));
    furLimb(pen, fur, [[-0.4, -0.26], [-0.44, -0.54], [-0.3, -0.64]], [0.13, 0.075, 0.054]);
    paw(pen, fur, -0.27, -0.66, 0.058, -0.6);
    furLimb(pen, fur, [[0.2, -0.32], [0.18, -0.54], [0.3, -0.58]], [0.08, 0.06, 0.05]);
    paw(pen, fur, 0.33, -0.585, 0.056, 0.4);
    headAt(pen, fur, 0.68, -0.27, 0.215, 'happy', 1.75);
  },
};

/** Eight coats for cats */
function furList(look: Look, line: string): Fur[] {
  const { ink, pale, single } = look;
  const [orange, dark, grey] = [lerpColor(near(look, 14, 0.62), near(look, 42, 0.76), 0.5), lerpColor(ink, pale, 0.1), lerpColor(ink, pale, 0.6)];
  const cream = lerpColor(pale, near(look, 40, 0.8), single ? 0 : 0.3);
  const brown = lerpColor(near(look, 24, 0.34), ink, 0.2);
  const sand = lerpColor(near(look, 40, 0.68), pale, 0.2);
  const pink = single ? lerpColor(pale, ink, 0.3) : near(look, 352, 0.66);
  const coats: Pick<Fur, 'base' | 'mark' | 'second' | 'belly' | 'tips' | 'kind'>[] = [
    { base: orange, mark: lerpColor(near(look, 14, 0.42), near(look, 30, 0.4), 0.4), second: dark, belly: pale, tips: pale, kind: 'tabby' },
    { base: pale, mark: orange, second: dark, belly: pale, tips: pale, kind: 'patches' },
    { base: dark, mark: dark, second: dark, belly: pale, tips: pale, kind: 'bib' },
    { base: grey, mark: lerpColor(ink, pale, 0.28), second: dark, belly: lerpColor(grey, pale, 0.7), tips: grey, kind: 'tabby' },
    { base: cream, mark: brown, second: brown, belly: cream, tips: brown, kind: 'mask' },
    { base: sand, mark: brown, second: brown, belly: pale, tips: sand, kind: 'spots' },
    { base: brown, mark: lerpColor(brown, ink, 0.4), second: sand, belly: sand, tips: sand, kind: 'tabby' },
    { base: grey, mark: grey, second: grey, belly: grey, tips: grey, kind: 'plain' },
  ];
  return coats.map((coat) => ({ ...coat, eye: near(look, 62, 0.84), pink, line: coat.base === dark ? lerpColor(ink, pale, 0.45) : line, shade: withAlpha(ink, 0.2) }));
}

// ── Geometric tiles ─────────

/** A star of two squares when `n` is 8; its notches lie where the sides of the squares cross */
const starDots = (n: number, r: number, x = 0, y = 0, turn = 0): Dot[] => {
  const notch = n === 6 ? 0.577 : Math.cos(TAU / n) / Math.cos(Math.PI / n);
  return Array.from({ length: n * 2 }, (_, i) => polar(i % 2 ? r * notch : r, turn + (i / n) * Math.PI, x, y));
};
const ringDots = (n: number, r: number, x = 0, y = 0, turn = 0): Dot[] => Array.from({ length: n }, (_, i) => polar(r, turn + (i / n) * TAU, x, y));

const TILINGS = 7;
/** Seven true tilings: star and cross, hexagrams, octagon and square, squares in squares, cubes, rosettes, turned squares. Clip first. */
function tiling(pen: Pen, kind: number, [x0, y0, x1, y1]: Area, tones: readonly [string, string, string, string], size: number) {
  const { ctx } = pen;
  const s = Math.max(size, 13 / pen.pixel);
  const [ground, a, b, joint] = tones;
  const k = wrap(kind, TILINGS);
  pen.flat(ground, x0, y0, x1 - x0, y1 - y0);
  const fill = (color: string, shapes: readonly (readonly Dot[])[]) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const shape of shapes) {
      ctx.moveTo(...shape[0]);
      for (let i = 1; i < shape.length; i++) ctx.lineTo(...shape[i]);
      ctx.closePath();
    }
    ctx.fill();
  };
  const high = k === 1 ? s * 0.866 : k === 4 ? s * 0.866 : s;
  const spots: [number, number, number][] = [];
  for (let j = Math.floor(y0 / high) - 1; j * high <= y1 + s; j++) for (let i = Math.floor(x0 / s) - 1; i * s <= x1 + s; i++) spots.push([(i + ((k === 1 || k === 4) && wrap(j, 2) ? 0.5 : 0)) * s, j * high, wrap(i + j, 2)]);
  if (k === 0) {
    fill(a, spots.map(([x, y]) => starDots(8, s * 0.48, x, y)));
    fill(joint, spots.map(([x, y]) => starDots(8, s * 0.27, x, y)));
    fill(b, spots.map(([x, y]) => starDots(8, s * 0.2, x, y)));
    fill(b, spots.map(([x, y]) => ringDots(4, s * 0.13, x + s / 2, y + s / 2)));
  } else if (k === 1) {
    fill(a, spots.map(([x, y]) => starDots(6, s * 0.48, x, y)));
    fill(b, spots.map(([x, y]) => ringDots(6, s * 0.17, x, y, Math.PI / 6)));
    fill(b, spots.map(([x, y]) => ringDots(3, s * 0.12, x + s * 0.5, y + s * 0.289, Math.PI / 6)));
  } else if (k === 2) {
    fill(a, spots.map(([x, y]) => ringDots(8, s * 0.5, x, y, Math.PI / 8)));
    fill(joint, spots.map(([x, y]) => starDots(8, s * 0.36, x, y)));
    fill(b, spots.map(([x, y]) => ringDots(8, s * 0.2, x, y, Math.PI / 8)));
    fill(b, spots.map(([x, y]) => ringDots(4, s * 0.17, x + s / 2, y + s / 2)));
  } else if (k === 3) {
    fill(a, spots.filter(([, , odd]) => odd).map(([x, y]) => ringDots(4, s * 0.707, x, y, Math.PI / 4)));
    fill(joint, spots.map(([x, y]) => ringDots(4, s * 0.46, x, y)));
    fill(b, spots.map(([x, y]) => ringDots(4, s * 0.3, x, y, Math.PI / 4)));
    fill(ground, spots.map(([x, y]) => ringDots(4, s * 0.17, x, y)));
  } else if (k === 4) {
    const r = s * 0.577;
    const side = (x: number, y: number, n: number): Dot[] => [[x, y], polar(r, Math.PI * (n * 2 - 0.5) / 3, x, y), polar(r, Math.PI * (n * 2 + 0.5) / 3, x, y), polar(r, Math.PI * (n * 2 + 1.5) / 3, x, y)];
    [a, b, joint].forEach((color, n) => fill(color, spots.map(([x, y]) => side(x, y, n))));
  } else if (k === 5) {
    fill(a, spots.flatMap(([x, y]) => Array.from({ length: 8 }, (_, n): Dot[] => {
      const turn = (n / 8) * TAU;
      return [polar(s * 0.2, turn, x, y), polar(s * 0.34, turn - 0.3, x, y), polar(s * 0.5, turn, x, y), polar(s * 0.34, turn + 0.3, x, y)];
    })));
    fill(b, spots.map(([x, y]) => starDots(8, s * 0.18, x, y, Math.PI / 8)));
    fill(b, spots.map(([x, y]) => starDots(4 * 2, s * 0.17, x + s / 2, y + s / 2)));
  } else {
    fill(a, spots.map(([x, y, odd]) => ringDots(4, s * 0.52, x, y, odd ? 0.32 : -0.32)));
    fill(b, spots.map(([x, y, odd]) => ringDots(4, s * 0.3, x, y, odd ? 0.32 : -0.32)));
    fill(joint, spots.map(([x, y]) => ringDots(4, s * 0.12, x, y, 0)));
  }
}

// ── Pomegranates with a radius of one ─────────

interface Fruit {
  skin: string;
  blush: string;
  rind: string;
  seed: string;
  shine: string;
  line: string;
  leaf: string;
  leaf2: string;
  wood: string;
}

function drawCrown(pen: Pen, { skin }: Fruit) {
  pen.poly(skin, [[-0.24, -0.86], [-0.4, -1.36], [-0.16, -1.16], [0, -1.42], [0.16, -1.16], [0.4, -1.36], [0.24, -0.86]]);
}

/** Packed seeds in a chamber */
function drawSeeds(pen: Pen, { seed, shine }: Fruit, spots: readonly (readonly [number, number, number])[], r: number) {
  if (pen.pixel * r < 3) {
    for (const [x, y] of spots) pen.disc(seed, x, y, r);
    return;
  }
  for (const [x, y, turn] of spots) {
    pen.at(x, y, r, (p) => {
      p.blob(seed, [[0, -1.15], [0.8, -0.3], [0.78, 0.6], [0, 1], [-0.78, 0.6], [-0.8, -0.3]], 0.14);
      p.disc(shine, -0.26, -0.2, 0.22, 0.32, 0.4);
    }, turn);
  }
}

function drawFruit(pen: Pen, fruit: Fruit, state: 'shut' | 'half' | 'burst') {
  const { skin, blush, rind, line } = fruit;
  drawCrown(pen, fruit);
  const round = (c: Ctx) => traceSmooth(c, [[0, -0.96], [0.66, -0.78], [1, -0.1], [0.78, 0.66], [0, 0.98], [-0.78, 0.66], [-1, -0.1], [-0.66, -0.78]]);
  pen.form(skin, round);
  if (state === 'half') {
    // Cut across: six chambers
    pen.ball(rind, 0, 0.02, 0.82, 0.8, 0, 0.03);
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * TAU + 0.3;
      drawSeeds(pen, fruit, [0.34, 0.6].flatMap((r, ring) => (ring ? [-0.3, 0.02, 0.32] : [0]).map((d) => [...polar(r, a + d, 0, 0.02), a + d + Math.PI / 2] as const)), pen.pixel > 34 ? 0.145 : 0.17);
    }
    pen.disc(rind, 0, 0.02, 0.1);
    return;
  }
  pen.clip(round, () => {
    pen.disc(blush, 0.5, 0.4, 0.86, 0.8);
    pen.disc(skin, 0.18, 0.1, 0.84, 0.86);
    for (const x of [-0.5, 0.46]) pen.curve(blush, 0.05, [[x * 0.3, -0.9], [x * 1.3, -0.1], [x * 0.7, 0.8]]);
    pen.limb(lerpColor(skin, pen.look.pale, 0.5), [[-0.58, -0.4], [-0.7, -0.05], [-0.62, 0.22]], [0.05, 0.075, 0.03], 0);
  });
  if (state === 'burst') {
    // The skin has split and shows what it has
    pen.blob(rind, [[-0.1, -0.7], [0.5, -0.4], [0.66, 0.14], [0.3, 0.7], [0.02, 0.24], [-0.36, 0.5], [-0.42, -0.1]], 0.05);
    pen.clip((c) => traceSmooth(c, [[-0.08, -0.62], [0.44, -0.36], [0.58, 0.12], [0.28, 0.58], [0.02, 0.16], [-0.3, 0.4], [-0.35, -0.08]]), () => {
      pen.flat(line, -1, -1, 2, 2);
      drawSeeds(pen, fruit, Array.from({ length: 24 }, (_, i) => [-0.42 + (i % 5) * 0.25 + (Math.floor(i / 5) % 2) * 0.12, -0.52 + Math.floor(i / 5) * 0.24, (i * 1.3) % 0.8 - 0.4] as const), 0.14);
    });
  }
}

function drawLeaf(pen: Pen, { leaf, leaf2 }: Fruit, x: number, y: number, turn: number, long: number, back = false) {
  pen.at(x, y, long, (p) => {
    p.form(back ? leaf2 : leaf, (c) => {
      c.moveTo(0, 0);
      c.quadraticCurveTo(0.45, -0.36, 1, 0);
      c.quadraticCurveTo(0.45, 0.3, 0, 0);
    });
    p.line(back ? leaf : leaf2, 0.05, [0.1, 0], [0.8, 0]);
  }, turn);
}

// ── Birds and basins ─────────

function drawParrot(pen: Pen, coat: string, wing: string, face: string, beak: string, line: string, seed?: string) {
  pen.limb(wing, [[-0.1, -0.24], [-0.3, 0.06], [-0.42, 0.34]], [0.1, 0.075, 0.03]);
  pen.blob(coat, [[0.02, -0.66], [0.2, -0.56], [0.24, -0.3], [0.1, -0.06], [-0.12, -0.08], [-0.22, -0.3], [-0.14, -0.54]]);
  pen.blob(wing, [[-0.08, -0.5], [0.06, -0.36], [0, -0.14], [-0.24, 0.06], [-0.24, -0.26]]);
  pen.ball(coat, 0.08, -0.72, 0.18, 0.17);
  pen.blob(face, [[0.1, -0.82], [0.22, -0.76], [0.2, -0.62], [0.08, -0.64]], 0);
  pen.form(beak, (c) => {
    c.moveTo(0.18, -0.82);
    c.quadraticCurveTo(0.4, -0.8, 0.34, -0.58);
    c.quadraticCurveTo(0.26, -0.66, 0.17, -0.66);
    c.closePath();
  });
  pen.disc(line, 0.13, -0.75, 0.032, 0.036);
  for (const x of [0, 0.1]) pen.line(beak, 0.04, [x, -0.08], [x + 0.01, 0]);
  if (seed) {
    pen.limb(beak, [[0.14, -0.16], [0.28, -0.24], [0.34, -0.38]], [0.035, 0.03, 0.03]);
    pen.ball(seed, 0.36, -0.44, 0.06, 0.07);
  }
}

function drawFountain(pen: Pen, stone: string, shade: string, water: string, foam: string, tile: string, tile2: string) {
  const jet = (s: number) => pen.curve(water, 0.05, [[0, -1.04], [s * 0.16, -1.2], [s * 0.34, -1.0], [s * 0.38, -0.72]]);
  pen.box(stone, -0.08, -0.66, 0.16, 0.5, 0.02);
  for (const s of [-1, 1]) jet(s);
  for (const s of [-0.5, 0.5]) jet(s);
  pen.line(water, 0.06, [0, -0.8], [0, -1.2]);
  pen.form(stone, (c) => {
    c.moveTo(-0.46, -0.76);
    c.quadraticCurveTo(-0.32, -0.56, 0, -0.56);
    c.quadraticCurveTo(0.32, -0.56, 0.46, -0.76);
    c.closePath();
  });
  pen.ball(water, 0, -0.76, 0.46, 0.07);
  for (const x of [-0.3, 0.02, 0.32]) pen.curve(water, 0.045, [[x, -0.72], [x * 1.3, -0.56], [x * 1.5, -0.3]]);
  pen.ball(shade, 0, -0.3, 0.92, 0.12);
  pen.ball(water, 0, -0.29, 0.85, 0.09);
  for (const x of [-0.45, 0.05, 0.5]) pen.ball(foam, x, -0.29, 0.13, 0.026, 0, 0);
  const wall = (c: Ctx) => {
    c.moveTo(-0.92, -0.29);
    c.quadraticCurveTo(0, -0.1, 0.92, -0.29);
    c.lineTo(0.84, 0);
    c.quadraticCurveTo(0, 0.12, -0.84, 0);
    c.closePath();
  };
  pen.form(stone, wall);
  pen.clip(wall, () => {
    for (let k = -4; k <= 4; k++) {
      const y = -0.07 - Math.abs(k) * 0.011;
      pen.poly(k % 2 ? tile : tile2, Array.from({ length: 16 }, (_, i) => polar(i % 2 ? 0.055 : 0.078, (i / 16) * TAU, k * 0.2, y)), 0.012);
    }
  });
}

type Scene = 'carpet' | 'fountain' | 'parrot' | 'juggle' | 'aunt' | 'ladder';
const SCENES: readonly Scene[] = ['carpet', 'juggle', 'fountain', 'aunt', 'ladder', 'parrot'];

// scheme-mode: semantic — bg for plaster and paving, foregrounds for tiles, fruit, leaves and clothes
export const pomegranateCourtyard: PatternGenerator = {
  name: 'pomegranate-courtyard',
  displayName: 'Pomegranate Courtyard',
  description:
    'In the tiled courtyard the pomegranates are ripe. A carpet is spread below the branches, a girl counts seeds aloud, a parrot opens the fruit with skill, an aunt has juice up to the elbows, two boys juggle, and the fountain has turned pink.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fruitSize = getParam(options, paramDefs, 'fruitSize');
    const harvest = getParam(options, paramDefs, 'harvest');
    const courtyard = getParam(options, paramDefs, 'courtyard');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, firstScene, firstHue, firstTile] = rolls(forkRand(rand), 5);
    const archAt = forkPlaces(rand);
    const branchAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.295, 62);

    const colors = single ? [toned(look, look.brights[0], 0.44), toned(look, look.brights[0], 0.66)] : look.brights.map((color) => toned(look, color, night ? 0.52 : 0.48));
    const line = lerpColor(ink, colors[0], 0.06);
    const plaster = night ? toned(look, lerpColor(bg, near(look, 228, 0.4), 0.4), 0.3) : lerpColor(pale, near(look, 38, 0.76), single ? 0 : 0.2);
    const shade = single ? toned(look, colors[0], night ? 0.2 : 0.6) : toned(look, near(look, 214, 0.5), night ? 0.18 : 0.46);
    const paving = single ? toned(look, colors[0], night ? 0.36 : 0.78) : lerpColor(plaster, near(look, 34, 0.6), night ? 0.28 : 0.42);
    const red = single ? toned(look, colors[0], night ? 0.72 : 0.36) : near(look, 4, night ? 0.64 : 0.54);
    const fruit: Fruit = {
      skin: red,
      blush: single ? toned(look, colors[0], night ? 0.52 : 0.2) : lerpColor(red, ink, 0.26),
      rind: lerpColor(pale, near(look, 44, 0.8), single ? 0 : 0.35),
      seed: single ? toned(look, colors[0], 0.4) : lerpColor(near(look, 350, 0.5), red, 0.35),
      shine: pale,
      line,
      leaf: single ? toned(look, colors[0], night ? 0.5 : 0.24) : near(look, 140, night ? 0.62 : 0.44),
      leaf2: single ? toned(look, colors[0], night ? 0.36 : 0.44) : near(look, 134, night ? 0.36 : 0.3),
      wood: single ? line : near(look, 24, 0.3),
    };
    const golden: Fruit = single ? { ...fruit, skin: toned(look, colors[0], 0.6), blush: toned(look, colors[0], 0.44) } : { ...fruit, skin: lerpColor(near(look, 44, 0.7), red, 0.12), blush: near(look, 28, 0.54) };
    const pink = single ? toned(look, colors[0], night ? 0.8 : 0.72) : lerpColor(near(look, 350, 0.66), pale, 0.24);
    const marble = night ? lerpColor(pale, plaster, 0.3) : lerpColor(pale, '#ffffff', 0.5);
    const furs = furList(look, line);
    const S = fruitSize;

    const down = 2.72;
    const bay = 2.18;
    const offY = (slideY - 0.5) * down + 1.2;
    pen.flat(plaster, -halfX, -halfY, halfX * 2, halfY * 2);
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + down; row++) {
      const base = offY + row * down;
      const top = base - down;
      if (top > halfY || base + 0.1 < -halfY) continue;
      const slide = (slideX * 6 + row * 2.42) * bay;
      const bays: { x: number; id: number; n: number; own: Rand }[] = [];
      for (let i = Math.floor((-halfX - slide) / bay) - 1; i * bay + slide < halfX + bay; i++) {
        const x = slide + (i + 0.5) * bay;
        if (Math.abs(x) <= halfX + bay) bays.push({ x, id: i, n: i + row * 2 + Math.floor(firstScene * 6), own: archAt(row, i) });
      }
      const ground = base - 0.62;
      for (const { x, n } of bays) {
        const hue = n + Math.floor(firstHue * 7);
        const [one, two] = [colors[wrap(hue, colors.length)], colors[wrap(hue + 2, colors.length)]];
        const second = distinct(one, [two, ...colors, pale, ink], 80);
        const tones = [one, marble, second, line] as const;
        // Tiles beside and above the arch
        const wall: Area = [x - bay / 2, top, x + bay / 2, ground];
        ctx.save();
        ctx.translate(x, top + 0.42);
        pen.clip((c) => c.rect(-bay / 2, -0.42, bay, ground - top), () => tiling(pen, n + Math.floor(firstTile * TILINGS), [-bay / 2, -0.42, bay / 2, ground - top - 0.42], tones, 0.36));
        ctx.restore();
        const arch = (grow: number) => (c: Ctx) => {
          const [w, spring, peak] = [0.76 + grow, ground - 1.0, ground - 1.86 - grow * 1.2];
          c.moveTo(x - w * 0.95, wall[3]);
          c.lineTo(x - w * 0.95, spring + 0.08);
          c.bezierCurveTo(x - w * 1.13, spring - 0.4, x - w * 0.5, peak + 0.18, x, peak);
          c.bezierCurveTo(x + w * 0.5, peak + 0.18, x + w * 1.13, spring - 0.4, x + w * 0.95, spring + 0.08);
          c.lineTo(x + w * 0.95, wall[3]);
          c.closePath();
        };
        pen.form(marble, arch(0.12), 0.022);
        pen.form(shade, arch(0), 0.022);
        pen.clip(arch(0), () => {
          // A second arch far behind
          pen.form(lerpColor(shade, pale, 0.2), (c) => {
            c.moveTo(x - 0.34, ground);
            c.lineTo(x - 0.34, ground - 0.7);
            c.quadraticCurveTo(x - 0.34, ground - 1.0, x, ground - 1.24);
            c.quadraticCurveTo(x + 0.34, ground - 1.0, x + 0.34, ground - 0.7);
            c.lineTo(x + 0.34, ground);
          }, 0);
          pen.facet(withAlpha(ink, 0.2), [x - 1, ground - 2.2], [x - 0.5, ground - 2.2], [x - 0.5, ground], [x - 1, ground]);
        });
        const px = x + bay / 2;
        pen.box(marble, px - 0.1, ground - 1.1, 0.2, 1.1, 0.01, 0.02);
        pen.box(marble, px - 0.17, ground - 1.2, 0.34, 0.12, 0.02, 0.02);
        pen.box(marble, px - 0.17, ground - 0.08, 0.34, 0.1, 0.02, 0.02);
        pen.flat(lerpColor(marble, ink, 0.16), px + 0.035, ground - 1.07, 0.05, 0.98);
      }
      pen.box(marble, -halfX - 0.1, top - 0.02, halfX * 2 + 0.2, 0.1, 0, 0.02);
      // Paving
      pen.flat(paving, -halfX, ground, halfX * 2, base - ground);
      pen.line(line, 0.024, [-halfX, ground], [halfX, ground]);
      for (const { x } of bays) for (let k = 0; k < 4; k++) pen.poly(lerpColor(paving, k % 2 ? marble : colors[0], 0.3), [[x + (k - 1.5) * 0.545, ground + 0.08], [x + (k - 1.5) * 0.545 + 0.2, ground + 0.31], [x + (k - 1.5) * 0.545, ground + 0.54], [x + (k - 1.5) * 0.545 - 0.2, ground + 0.31]], 0);

      // A tree at every second pillar; its branches cross the arches
      for (const { x, id } of bays) {
        if (wrap(id + row, 2)) continue;
        const own = branchAt(row, id);
        const tx = x + bay / 2;
        const bends = rolls(own, 4);
        pen.limb(fruit.wood, [[tx + 0.02, ground + 0.12], [tx - 0.05, ground - 0.6], [tx + 0.05, ground - 1.2], [tx, ground - 1.62]], [0.12, 0.085, 0.075, 0.05]);
        for (const s of [-1, 1]) {
          const lift = bends[s < 0 ? 0 : 1] * 0.2;
          const bough: Dot[] = [[tx, ground - 1.3], [tx + s * 0.5, ground - 1.72 - lift], [tx + s * 1.15, ground - 1.74 - lift * 0.5], [tx + s * 1.72, ground - 1.48]];
          pen.limb(fruit.wood, bough, [0.06, 0.05, 0.036, 0.016]);
          const twigs = sampleLimb(bough, [1, 1, 1, 1], 5);
          for (const back of pen.pixel < 80 ? [false] : [true, false]) twigs.forEach(([lx, ly], k) => {
            if (k < 2) return;
            const way = s > 0 ? 0 : Math.PI;
            for (const [d, more] of back ? [[-1.5, 0], [0.5, 0.2]] : [[-0.7, 0.1], [1.15, 0]]) drawLeaf(pen, fruit, lx, ly, way + s * (d + (k % 2) * 0.3) + 0, 0.24 + more * 0.3 + (k % 3) * 0.03, back);
          });
          // Fruit hangs from it
          for (let k = 0; k < 5; k++) {
            const [there, drop, open, tone] = rolls(own, 4);
            if (there * 1.1 > harvest + 0.24) continue;
            const [fx, fy] = twigs[Math.min(twigs.length - 1, 2 + k * 3)];
            const r = (0.185 + drop * 0.075) * S;
            const long = 0.12 + ((k % 2) * 0.22 + drop * 0.12);
            pen.line(fruit.wood, 0.026, [fx, fy], [fx, fy + long]);
            pen.at(fx, fy + long + r * 0.95, r, (p) => drawFruit(p, tone < 0.24 ? golden : fruit, open < 0.34 ? 'burst' : 'shut'), Math.PI + (drop - 0.5) * 0.3, false, 0.09);
          }
        }
      }

      // Life on the paving
      const front = base - 0.2;
      for (const { x, id, n, own } of bays) {
        const crew = [0, 1, 2].map(() => wearOf(look, own, shade, colors));
        const [a, b, c3, hats, turn] = rolls(own, 5);
        const scene = SCENES[wrap(n, 6)];
        const wear = (who: number, more: Partial<Wear> = {}): Wear => ({ ...crew[who], hat: pick(['scarf', 'none', 'cap', 'turban', 'none', 'band'] as const, (hats + who * 0.31) % 1), hatColor: distinct(crew[who].hair, [colors[wrap(n + who, colors.length)], pale, ...colors], 80), ...more });
        const grey = distinct(crew[0].skin, [lerpColor(ink, pale, 0.84), ink], 40);
        const m = turn < 0.5;
        const X = (dx: number) => x + (m ? -dx : dx);
        const person = (who: number, dx: number, dy: number, size: number, pose: Pose, extra?: Extras, flip = false, more?: Partial<Wear>) => {
          pen.disc(withAlpha(ink, 0.2), X(dx), front + dy, 0.2, 0.035);
          pen.at(X(dx), front + dy, size, (p) => drawPerson(p, wear(who, more), pose, extra), 0, flip !== m, 0.026);
        };
        const ball = (dx: number, dy: number, r: number, state: 'shut' | 'half' | 'burst', tilt = 0, tone = fruit) => pen.at(X(dx), front + dy - r * S, r * S, (p) => drawFruit(p, tone, state), tilt, false, 0.09);
        const [here, also, third] = [a, b, c3].map((roll) => roll * 0.95 < courtyard);
        if (scene === 'carpet') {
          // The carpet below the branches
          const rug: Dot[] = [[-0.92, -0.2], [0.84, -0.2], [0.98, 0.14], [-1.06, 0.14]].map(([rx, ry]): Dot => [x + rx, front + ry]);
          const tone = colors[wrap(n + 1, colors.length)];
          pen.poly(tone, rug, 0.024);
          pen.clip((c) => rug.forEach((dot) => c.lineTo(...dot)), () => {
            pen.poly(marble, [[x - 0.8, front - 0.14], [x + 0.72, front - 0.14], [x + 0.84, front + 0.09], [x - 0.92, front + 0.09]], 0);
            for (let k = -3; k <= 3; k++) pen.poly(k % 2 ? distinct(marble, [colors[wrap(n + 3, colors.length)], ink], 90) : tone, [[x + k * 0.23 - 0.12, front - 0.025], [x + k * 0.235 - 0.02, front - 0.13], [x + k * 0.23 + 0.1, front - 0.025], [x + k * 0.23 - 0.02, front + 0.08]], 0);
          });
          for (let k = 0; k < 12; k++) for (const s of [-1, 1]) if (k < 6) pen.line(pale, 0.02, [x + (s < 0 ? -0.93 : 0.85) + s * k * 0.024, front - 0.18 + k * 0.06], [x + (s < 0 ? -1.0 : 0.93) + s * k * 0.024, front - 0.17 + k * 0.06]);
          // She counts them aloud, seed by seed
          if (here) person(0, -0.34, 0.02, 0.8, { ...LOW, hands: [[0.22, -0.26], [0.3, -0.42]], mood: 'open' }, { held: [null, (p) => drawSeeds(p, fruit, [[0.02, -0.06, 0.2]], 0.035)] }, false, { child: true, legs: 'skirt' });
          drawSeeds(pen, fruit, Array.from({ length: 9 }, (_, k) => [X(0.06 + k * 0.085), front - 0.02 + Math.sin(k) * 0.02, 0] as const), 0.036);
          ball(0.42, -0.06, 0.24, 'half');
          ball(0.8, -0.03, 0.2, 'burst', 0.4);
          if (also) pen.at(X(0.08), front + 0.24, 0.42, (p) => POSES.sleep(p, furs[wrap(n, furs.length)]), 0, !m, 0.034);
        } else if (scene === 'juggle') {
          for (const s of [-1, 1]) if (s < 0 ? here : also) person(s < 0 ? 0 : 1, s * 0.62, 0.04, 0.84, { ...STAND, hands: [[0.12, -0.62], [0.26, -0.7]], nod: -0.2, mood: 'laugh' }, undefined, s > 0, { child: hats < 0.5, hat: s < 0 ? 'cap' : 'none' });
          for (let k = 0; k < 6; k++) {
            const t = (k + 0.4) / 6;
            ball(mix(-0.4, 0.4, t), -0.56 - Math.sin(t * Math.PI) * 0.62, 0.115, k === 2 ? 'burst' : 'shut', k * 1.1, k % 3 === 1 ? golden : fruit);
          }
          ball(0.05, 0.1, 0.17, 'half');
        } else if (scene === 'fountain') {
          pen.at(x, front + 0.12, 1, (p) => drawFountain(p, marble, lerpColor(marble, ink, 0.3), pink, pale, colors[wrap(n, colors.length)], distinct(colors[wrap(n, colors.length)], [colors[wrap(n + 2, colors.length)], ink, pale], 70)), 0, false, 0.024);
          for (const [dx, r] of [[-0.4, 0.13], [0.3, 0.15]]) ball(dx, -0.1, r, 'half');
          if (here) person(0, -0.98, 0.1, 0.84, { ...STAND, hands: [[0.12, -0.54], [0.28, -0.52]], mood: 'open' }, undefined, false, { old: true, hair: grey });
          pen.at(X(0.82), front - 0.1, 0.4, (p) => POSES.sit(p, furs[wrap(n + 3, furs.length)], 'keen'), 0, !m, 0.034);
        } else if (scene === 'aunt') {
          // Juice up to the elbows
          pen.box(fruit.wood, x - 0.56, front - 0.26, 1.12, 0.07, 0.02, 0.02);
          for (const s of [-0.48, 0.48]) pen.line(fruit.wood, 0.06, [x + s, front - 0.2], [x + s, front + 0.06]);
          if (here) {
            pen.at(X(-0.04), front + 0.02, 0.92, (p) => {
              const pose: Pose = { hip: [0, -0.46], neck: [0, -0.8], hands: [[-0.22, -0.46], [0.22, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'laugh' };
              drawPerson(p, wear(0, { legs: 'skirt', build: 1.3, hat: 'scarf', sleeve: 0.45, old: true, hair: grey }), pose);
              for (const s of [-1, 1]) {
                const start: Dot = [s * 0.096, -0.75];
                const joint = elbow(start, [s * 0.22, -0.46], 0.168, 0.162, -s);
                p.limb(fruit.seed, [between(joint, [s * 0.22, -0.46], 0.15), [s * 0.22, -0.46]], [0.036, 0.034]);
                p.ball(fruit.seed, s * 0.22, -0.46, 0.036);
              }
            }, 0, false, 0.026);
          }
          pen.box(fruit.wood, x - 0.58, front - 0.27, 1.16, 0.08, 0.02, 0.02);
          pen.at(X(0.02), front - 0.28, 1, (p) => {
            p.form(marble, (c) => {
              c.moveTo(-0.24, -0.14);
              c.quadraticCurveTo(-0.18, 0.02, 0, 0.02);
              c.quadraticCurveTo(0.18, 0.02, 0.24, -0.14);
              c.closePath();
            });
            p.ball(fruit.seed, 0, -0.14, 0.24, 0.05);
          });
          ball(-0.42, -0.27, 0.13, 'half');
          ball(0.42, -0.27, 0.14, 'shut');
          if (also) person(1, 0.86, 0.06, 0.62, { ...STAND, hands: [[0.12, -0.5], [0.24, -0.72]], mood: 'laugh' }, undefined, true, { child: true });
          ball(-0.86, 0.1, 0.2, 'burst', -0.3);
        } else if (scene === 'ladder') {
          for (const d of [-0.12, 0.12]) pen.line(line, 0.058, [X(-0.34) + d, front + 0.06], [X(0.04) + d, ground - 1.36]);
          for (const d of [-0.12, 0.12]) pen.line(lerpColor(fruit.wood, pale, 0.3), 0.036, [X(-0.34) + d, front + 0.06], [X(0.04) + d, ground - 1.36]);
          for (let k = 0; k < 8; k++) {
            const t = (k + 0.6) / 8.6;
            const [lx, ly] = [mix(X(-0.34), X(0.04), t), mix(front + 0.06, ground - 1.36, t)];
            pen.line(lerpColor(fruit.wood, pale, 0.4), 0.034, [lx - 0.13, ly], [lx + 0.13, ly]);
          }
          if (here) pen.at(X(-0.16), front - 0.46, 0.84, (p) => drawPerson(p, wear(0), { ...CLIMB, hands: [[0.14, -0.7], [0.28, -1.0]], mood: 'smile' }, { held: [null, (h) => h.at(0.02, -0.12, 0.11, (q) => drawFruit(q, fruit, 'shut'), 0, false, 0.12)] }), 0, m, 0.026);
          if (also) person(1, 0.56, 0.06, 0.84, { ...STAND, hands: [[0.12, -0.56], [0.24, -0.58]], mood: 'laugh', nod: -0.2 }, { held: [null, (p) => {
            for (const [bx, by] of [[-0.1, -0.06], [0.06, -0.08], [-0.02, -0.14]]) p.at(bx, by, 0.09, (q) => drawFruit(q, fruit, 'shut'), 0, false, 0.12);
            p.box(lerpColor(fruit.wood, pale, 0.45), -0.18, -0.03, 0.34, 0.16, [0.02, 0.02, 0.07, 0.07]);
            for (const y of [0.02, 0.07]) p.line(fruit.wood, 0.016, [-0.16, y], [0.14, y]);
          }] }, true, { legs: 'skirt' });
          ball(-0.8, 0.08, 0.16, 'shut', 0.5, golden);
        } else {
          // The parrot knows how it is done
          pen.box(marble, X(0.06) - 0.36, front - 0.24, 0.72, 0.3, 0.02, 0.022);
          pen.clip((c) => c.rect(X(0.06) - 0.34, front - 0.2, 0.68, 0.24), () => tiling(pen, n + 3, [X(0.06) - 0.36, front - 0.24, X(0.06) + 0.36, front + 0.08], [marble, colors[wrap(n + 1, colors.length)], line, marble], 0.16));
          const coat = single ? toned(look, colors[0], 0.56) : near(look, [150, 205, 46][wrap(n, 3)], 0.54);
          pen.at(X(-0.1), front - 0.24, 1.0, (p) => drawParrot(p, coat, single ? toned(look, colors[0], 0.34) : near(look, [205, 4, 150][wrap(n, 3)], 0.46), pale, distinct(coat, [near(look, 40, 0.66), ink, pale], 80), line, fruit.seed), 0, m, 0.026);
          ball(0.3, -0.24, 0.21, 'half');
          if (here) person(0, -0.78, 0.06, 0.84, { ...STAND, hands: [[0.1, -0.5], [0.22, -0.72]], mood: 'open' });
          if (third) person(2, 0.84, 0.08, 0.64, { ...KNEEL, hands: [[0.2, -0.4], [0.3, -0.46]], mood: 'laugh' }, undefined, true, { child: true });
        }
        // Seeds that got away
        for (let k = 0; k < 4; k++) drawSeeds(pen, fruit, [[x + ((id * 0.37 + k * 0.29) % 1) * 1.7 - 0.85, base - 0.05 - (k % 2) * 0.05, k]], 0.026);
      }
      pen.line(line, 0.03, [-halfX, base], [halfX, base]);
    }
    ctx.restore();
  },
};
