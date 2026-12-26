import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'treeSize', label: 'Tree Size', min: 0.85, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'breath', label: 'Breath', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'visitors', label: 'Visitors', min: 0.25, max: 1, step: 0.05, defaultValue: 0.95 },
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
const WALK = { hip: [0, -0.46], neck: [0.04, -0.77], feet: [[-0.2, -0.03], [0.17, 0]] } as const;
/** On a seat 0.24 high */
const SEATED = { hip: [-0.08, -0.27], neck: [-0.05, -0.59], feet: [[0.13, 0], [0.19, 0]] } as const;

// ── Cloth ─────────

const PRINTS = 16;
/** Fills an area with one of sixteen patterns. Clip to the shape first. The repeat never gets smaller than some pixels. */
function print(pen: Pen, kind: number, [x0, y0, x1, y1]: Area, one: string, two: string, size: number) {
  const { ctx } = pen;
  const s = Math.max(size, 5 / pen.pixel);
  pen.flat(one, x0, y0, x1 - x0, y1 - y0);
  const [i0, i1, j0, j1] = [Math.floor(x0 / s) - 1, Math.ceil(x1 / s) + 1, Math.floor(y0 / s) - 1, Math.ceil(y1 / s) + 1];
  const each = (step: number, draw: (x: number, y: number, i: number, j: number) => void) => {
    for (let j = Math.floor(j0 / step); j * step <= j1; j++) for (let i = Math.floor(i0 / step); i * step <= i1; i++) draw((i + (wrap(j, 2) ? 0.5 : 0)) * s * step, j * s * step, i, j);
  };
  const shape = (points: readonly Dot[]) => {
    ctx.moveTo(...points[0]);
    for (const point of points.slice(1)) ctx.lineTo(...point);
    ctx.closePath();
  };
  const k = wrap(kind, PRINTS);
  if (k === 8 || k === 9 || k === 5) {
    // Rings, scales and zigzags are lines
    if (k === 5) for (let j = j0; j <= j1; j++) pen.stroke(two, s * 0.36, (c) => {
      for (let i = i0; i <= i1; i++) c.lineTo(i * s * 0.5 + (x0 + x1) / 4, j * s + (wrap(i, 2) ? s * 0.42 : 0));
    });
    else if (k === 8) each(1.25, (x, y) => pen.arc(two, s * 0.17, x, y, s * 0.36, 0, TAU));
    else for (let j = j0; j * 0.5 <= j1; j++) for (let i = i0; i <= i1; i++) {
      const [x, y] = [(i + (wrap(j, 2) ? 0.5 : 0)) * s, j * s * 0.5];
      pen.disc(wrap(j, 2) ? two : lerpColor(one, two, 0.3), x, y, s * 0.5);
      pen.arc(one, s * 0.09, x, y, s * 0.48, 0, Math.PI);
    }
    return;
  }
  if (k === 6 || k === 13) {
    const soft = withAlpha(two, 0.5);
    for (let i = i0; i <= i1; i++) pen.flat(soft, i * s, y0, s * 0.5, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(soft, x0, j * s, x1 - x0, s * 0.5);
    if (k === 13) {
      for (let i = i0; i <= i1; i++) pen.flat(two, (i + 0.7) * s, y0, s * 0.1, y1 - y0);
      for (let j = j0; j <= j1; j++) pen.flat(two, x0, (j + 0.7) * s, x1 - x0, s * 0.1);
    }
    return;
  }
  ctx.fillStyle = two;
  ctx.beginPath();
  if (k === 0) for (let i = i0; i <= i1; i++) ctx.rect(i * s, y0, s * 0.5, y1 - y0);
  if (k === 1) for (let j = j0; j <= j1; j++) ctx.rect(x0, j * s, x1 - x0, s * 0.5);
  if (k === 2) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (wrap(i + j, 2)) ctx.rect(i * s, j * s, s, s);
  if (k === 3) each(0.9, (x, y) => {
    ctx.moveTo(x + s * 0.27, y);
    ctx.arc(x, y, s * 0.27, 0, TAU);
  });
  if (k === 4) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) shape([[(i + 0.5) * s, j * s * 1.6], [(i + 1) * s, (j + 0.5) * s * 1.6], [(i + 0.5) * s, (j + 1) * s * 1.6], [i * s, (j + 0.5) * s * 1.6]]);
  if (k === 7) each(1.4, (x, y) => shape(Array.from({ length: 8 }, (_, n): Dot => polar(s * (n % 2 ? 0.2 : 0.56), (n / 8) * TAU, x, y))));
  if (k === 10) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) shape([[(i + 0.5) * s, j * s], [(i + 1) * s, (j + 1) * s], [i * s, (j + 1) * s]]);
  if (k === 11) each(1.35, (x, y) => {
    for (let n = 0; n < 5; n++) {
      const [a, b] = polar(s * 0.28, n * 1.257 - 1.57, x, y);
      ctx.moveTo(a + s * 0.2, b);
      ctx.arc(a, b, s * 0.2, 0, TAU);
    }
  });
  if (k === 12) for (let i = i0 - (j1 - j0); i <= i1; i++) shape([[i * s, y1], [(i + 0.5) * s, y1], [(i + 0.5) * s + y1 - y0, y0], [i * s + y1 - y0, y0]]);
  if (k === 14) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    if (wrap(i + j, 2)) for (const t of [0.08, 0.42, 0.76]) ctx.rect((i + t) * s, (j + 0.06) * s, s * 0.18, s * 0.88);
    else for (const t of [0.08, 0.42, 0.76]) ctx.rect((i + 0.06) * s, (j + t) * s, s * 0.88, s * 0.18);
  }
  if (k === 15) each(1.1, (x, y, i) => {
    const turn = wrap(i, 2) ? 0.7 : -0.7;
    ctx.moveTo(...polar(s * 0.5, turn - 1.57, x, y));
    ctx.quadraticCurveTo(...polar(s * 0.36, turn, x, y), ...polar(s * 0.5, turn + 1.57, x, y));
    ctx.quadraticCurveTo(...polar(s * 0.36, turn + Math.PI, x, y), ...polar(s * 0.5, turn - 1.57, x, y));
  });
  ctx.fill();
  if (k === 11) each(1.35, (x, y) => pen.disc(one, x, y, s * 0.13));
}

// ── A tree that forks by one rule ─────────

interface Bough {
  points: readonly [Dot, Dot, Dot];
  widths: readonly [number, number];
  level: number;
}
interface Leaf {
  x: number;
  y: number;
  /** Away from the twig */
  turn: number;
  r: number;
  full: boolean;
}

const FORKS = 5;
/**
 * Each bough splits in two. One child goes on straighter and longer, the other
 * turns away, and at the next fork they change sides.
 */
function growTree(own: Rand, breath: number): { boughs: Bough[]; leaves: Leaf[] } {
  const boughs: Bough[] = [];
  const tips: { x: number; y: number; turn: number; order: number }[] = [];
  const [lean, wide, ratio] = rolls(own, 3);
  const grow = (x: number, y: number, turn: number, length: number, width: number, level: number, side: number) => {
    const bend = (own() - 0.5) * 0.24;
    const middle = polar(length * 0.52, turn + bend, x, y);
    const [x1, y1] = polar(length, turn, x, y);
    const thin = width * 0.68;
    boughs.push({ points: [[x, y], middle, [x1, y1]], widths: [width, thin], level });
    if (level === FORKS) {
      tips.push({ x: x1, y: y1, turn, order: own() });
      return;
    }
    const open = (0.74 + wide * 0.12) * 0.74 ** level;
    grow(x1, y1, turn + open * side * 0.72, length * (0.8 + ratio * 0.03), thin, level + 1, -side);
    grow(x1, y1, turn - open * side * 1.12, length * (0.7 + ratio * 0.03), thin * 0.92, level + 1, side);
  };
  grow(0, 0, -Math.PI / 2 + (lean - 0.5) * 0.12, 0.5, 0.125, 0, lean < 0.5 ? 1 : -1);
  // Balloons take the room that is left, the first ones the most
  const leaves: Leaf[] = [];
  const most = 0.115 + 0.115 * breath;
  for (const { x, y, turn, order } of [...tips].sort((a, b) => a.order - b.order)) {
    const want = most * (0.8 + order * 0.3);
    let r = want;
    for (let k = 0; k < 2; k++) {
      const [cx, cy] = polar(r * 0.95, turn, x, y);
      for (const leaf of leaves) r = Math.min(r, Math.max(0, Math.hypot(cx - leaf.x, cy - leaf.y) - leaf.r * 0.86));
    }
    const full = r > 0.072 && order > 0.42 * (1 - breath);
    const size = full ? r : 0.066;
    const [cx, cy] = full ? polar(size * 0.95, turn, x, y) : [x, y + size * 1.1];
    leaves.push({ x: cx, y: cy, turn: full ? turn : Math.PI / 2, r: size, full });
  }
  return { boughs, leaves: leaves.sort((a, b) => a.r - b.r) };
}

function drawLeaf(pen: Pen, { x, y, turn, r, full }: Leaf, kind: number, one: string, two: string) {
  const { look } = pen;
  pen.at(x, y, r, (p) => {
    const trace = full
      ? (c: Ctx) => c.ellipse(0, 0, 1, 0.93, 0, 0, TAU)
      : (c: Ctx) => traceSmooth(c, [[0, -1.05], [0.42, -0.4], [0.62, 0.5], [0.2, 1.0], [-0.34, 0.92], [-0.6, 0.3], [-0.3, -0.5]]);
    p.form(one, trace, 0.14);
    if (p.pixel > 5) p.clip(trace, () => print(p, kind, [-1.05, -1.05, 1.05, 1.05], one, two, full ? 0.52 : 0.4));
    // The knot by the twig and a light
    if (full) p.poly(one, [[-0.92, 0], [-1.2, -0.16], [-1.2, 0.16]], 0.1);
    else p.curve(deep(look, one, 0.45), 0.09, [[-0.2, -0.3], [0.02, 0.1], [-0.14, 0.6]]);
    if (full && p.pixel > 7) p.arc(withAlpha(look.pale, 0.7), 0.13, 0, 0, 0.7, -1.2 - turn, -0.4 - turn);
  }, full ? turn : 0);
}

function drawBird(pen: Pen, coat: string, wing: string, belly: string, line: string, beak: string, sings: boolean) {
  // One unit long, stands on y = 0
  for (const x of [-0.04, 0.08]) pen.line(line, 0.05, [x, -0.16], [x + 0.02, 0]);
  pen.poly(wing, [[-0.3, -0.36], [-0.74, -0.3], [-0.72, -0.48], [-0.3, -0.52]]);
  pen.blob(coat, [[-0.42, -0.42], [-0.12, -0.66], [0.1, -0.86], [0.36, -0.84], [0.42, -0.6], [0.26, -0.22], [0, -0.12], [-0.28, -0.2]]);
  pen.blob(belly, [[0.32, -0.56], [0.24, -0.24], [0, -0.15], [0.02, -0.4]], 0);
  pen.blob(wing, [[-0.44, -0.46], [-0.1, -0.56], [0.08, -0.4], [-0.1, -0.24], [-0.32, -0.28]]);
  pen.disc(line, 0.26, -0.7, 0.045);
  if (sings) {
    pen.poly(beak, [[0.38, -0.76], [0.62, -0.84], [0.44, -0.66]]);
    pen.poly(beak, [[0.4, -0.66], [0.6, -0.56], [0.38, -0.58]]);
  } else pen.poly(beak, [[0.38, -0.74], [0.62, -0.64], [0.38, -0.58]]);
}

type Guest = 'breathe' | 'sneeze' | 'listen' | 'swing' | 'pump' | 'nap' | 'child' | 'chair';
const GUESTS: readonly Guest[] = ['breathe', 'sneeze', 'swing', 'listen', 'child', 'pump', 'nap', 'chair'];

// scheme-mode: semantic — bg sets the light of the sky, foregrounds for balloons, birds and visitors
export const lungTreeBreezes: PatternGenerator = {
  name: 'lung-tree-breezes',
  displayName: 'Lung Tree Breezes',
  description:
    'The trees breathe. Large boughs split into small ones, and at every tip hangs a balloon that fills and sinks. Birds rock on it, a girl breathes along, a man with a cold makes all the leaves fall, and the hill sighs.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const treeSize = getParam(options, paramDefs, 'treeSize');
    const breath = getParam(options, paramDefs, 'breath');
    const visitors = getParam(options, paramDefs, 'visitors');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, firstHue, firstPrint] = rolls(forkRand(rand), 4);
    const treeAt = forkPlaces(rand);
    const sceneAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.35, 74);

    const colors = single ? [toned(look, look.brights[0], 0.42), toned(look, look.brights[0], 0.7)] : look.brights.map((color) => toned(look, color, 0.56));
    const tone = (hue: number, level: number) => (single ? toned(look, colors[0], level) : near(look, hue, level));
    const line = lerpColor(ink, colors[0], 0.06);
    const sky = night ? tone(225, 0.22) : lerpColor(tone(200, 0.86), pale, 0.4);
    const airy = lerpColor(sky, night ? tone(200, 0.6) : tone(200, 0.66), night ? 0.24 : 0.28);
    const bark = distinct(sky, [night ? tone(24, 0.52) : tone(20, 0.32), pale, ink], 80);
    const hill = night ? tone(140, 0.34) : tone(110, 0.6);
    const back = lerpColor(hill, sky, 0.55);
    const hue = (n: number) => colors[wrap(n + Math.floor(firstHue * 7), colors.length)];

    const down = 2.62;
    const step = 2.12;
    const offY = (slideY - 0.5) * down + 1.24;
    pen.flat(sky, -halfX, -halfY, halfX * 2, halfY * 2);
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + down; row++) {
      const base = offY + row * down;
      const top = base - down;
      if (top - 0.3 > halfY || base + 0.1 < -halfY) continue;
      const slide = (slideX * 8 + row * 3.43) * step;
      pen.flat(sky, -halfX, top, halfX * 2, down);
      const first = Math.floor((-halfX - slide) / step) - 1;
      const last = Math.ceil((halfX - slide) / step) + 1;

      // Air in flat waves, one breath from tree to tree
      for (const [k, y] of [0.52, 0.96, 1.46].entries()) {
        const wave = (c: Ctx) => {
          c.moveTo(slide + first * step, top + y);
          for (let i = first; i < last; i++) {
            const x = slide + i * step + k * 0.5;
            c.bezierCurveTo(x + step * 0.25, top + y - 0.34, x + step * 0.35, top + y + 0.34, x + step, top + y);
          }
        };
        pen.stroke(airy, 0.16 - k * 0.02, wave);
        for (let i = first; i <= last; i++) {
          // The end of a breeze rolls in
          const [x, y0] = [slide + (i + 0.5) * step + k * 0.62, top + y - 0.12];
          pen.curve(airy, 0.07, [[x - 0.5, y0 + 0.06], [x - 0.1, y0 - 0.1], [x + 0.16, y0 - 0.2], [x + 0.12, y0 - 0.36], [x - 0.02, y0 - 0.32], [x + 0.02, y0 - 0.24]]);
        }
      }
      // Hills. Some of them sleep and sigh
      for (let i = first; i <= last; i++) pen.disc(back, slide + (i + 0.98) * step, base + 0.16, step * 0.56, 0.78);
      for (let i = first; i <= last; i++) {
        const x = slide + (i + 0.5) * step;
        pen.ball(wrap(i + row, 2) ? hill : light(look, hill, 0.1), x, base + 0.3, step * 0.62, 0.64, 0, 0.02);
      }
      pen.flat(hill, -halfX, base - 0.12, halfX * 2, 0.14);

      for (let i = first; i <= last; i++) {
        const x = slide + (i + 0.5) * step;
        if (Math.abs(x) > halfX + step) continue;
        const own = treeAt(row, i);
        const { boughs, leaves } = growTree(own, breath);
        const s = 1.02 * treeSize;
        const foot = base - 0.27;
        const n = i * 3 + row * 5;
        const line2 = deep(look, bark, 0.72);
        pen.at(x, foot, s, (p) => {
          p.poly(bark, [[-0.12, -0.12], [0.12, -0.12], [0.26, 0.06], [0.08, 0.03], [0, 0.07], [-0.1, 0.03], [-0.26, 0.06]]);
          // No twig thinner than a pixel and a half
          const least = 0.8 / p.pixel;
          for (const [more, color] of [[Math.max(0.011, 0.6 / p.pixel), line2], [0, bark]] as const) {
            for (const { points, widths, level } of boughs) if (more === 0 || level < 4 || p.pixel > 60) p.limb(color, points, [Math.max(widths[0], least) + more, Math.max(widths[1], least) + more], 0);
          }
          // Air passes inside the large boughs
          if (p.pixel > 46) for (const { points, widths, level } of boughs) if (level < 3) p.curve(light(look, bark, 0.34), widths[1] * 0.42, [between(points[0], points[1], 0.24), points[1], between(points[1], points[2], 0.7)]);
          leaves.forEach((leaf, k) => {
            const one = distinct(sky, [k % 5 === 0 ? pale : hue(n + k), hue(n + k + 1), ...colors], 70);
            const two = distinct(one, [k % 3 ? pale : hue(n + k + 2), pale, ink], 80);
            drawLeaf(p, leaf, wrap(k * 3 + n + Math.floor(firstPrint * PRINTS), PRINTS), one, two);
          });
        });

        // Birds rock on the highest balloons
        const scene = sceneAt(row, i);
        const odds = rolls(scene, 14);
        const wear = wearOf(look, scene, hill, colors);
        const wear2 = wearOf(look, scene, hill, colors);
        const lives = (roll: number) => roll * 0.95 <= visitors;
        const high = [...leaves].filter((leaf) => leaf.full).sort((a, b) => a.y - b.y);
        const perches = [high[0], high.find((leaf) => leaf.x < -0.5), high.find((leaf) => leaf.x > 0.5)];
        perches.forEach((leaf, k) => {
          if (!leaf || !lives(odds[k])) return;
          const coat = distinct(sky, [hue(n + k * 2 + 1), hue(n + k), ink], 90);
          pen.at(x + leaf.x * s, foot + (leaf.y - leaf.r * 0.86) * s, 0.27, (p) => drawBird(p, coat, distinct(coat, [hue(n + k + 3), pale, ink], 80), light(look, coat, 0.55), line, tone(40, 0.66), odds[k + 3] < 0.5), (odds[k + 3] - 0.5) * 0.4, k === 2, 0.055);
        });

        // Visitors under the boughs
        const m = odds[6] < 0.5 ? -1 : 1;
        const guest = GUESTS[wrap(i + row * 3, GUESTS.length)];
        const gx = x + 0.6 * m;
        const gy = base - 0.1;
        const one = (px: number, py: number, size: number, who: Wear, pose: Pose, flip: boolean, more: Partial<Wear> = {}, extra?: Extras) => {
          pen.disc(withAlpha(ink, 0.18), px, py + 0.01, 0.2 * size, 0.035 * size);
          pen.at(px, py, size, (p) => drawPerson(p, { ...who, hatColor: distinct(who.hair, [hue(n + 1), pale], 80), ...more }, pose, extra), 0, flip, 0.026);
        };
        const puffs = (px: number, py: number, dir: number, color = lerpColor(airy, pale, 0.6)) => {
          for (const [k, dy] of [-0.09, 0, 0.09].entries()) pen.curve(color, 0.034, [[px, py + dy * 0.4], [px + dir * 0.14, py + dy], [px + dir * (0.32 - (k % 2) * -0.08), py + dy * 1.3]]);
        };
        if (!lives(odds[7])) continue;
        if (guest === 'breathe') one(gx, gy, 0.8, wear, { ...STAND, hands: [[-0.34, -0.62], [0.36, -0.64]], face: 0, mood: 'puff' }, false, { style: 5, legs: 'skirt', child: true, hat: 'none' });
        else if (guest === 'sneeze') {
          // A cold: all the leaves come down
          one(gx, gy, 0.86, wear, { ...STAND, hip: [-0.05, -0.45], neck: [0.12, -0.72], hands: [[0.14, -0.6], [0.24, -0.74]], nod: 0.3, mood: 'shut' }, m > 0, { hat: 'scarf', sleeve: 0.95 }, {
            held: [null, (p) => p.blob(pale, [[-0.07, -0.08], [0.06, -0.09], [0.08, 0.05], [0.0, 0.1], [-0.07, 0.05]])],
          });
          puffs(gx - 0.32 * m, gy - 0.66, -m);
          for (let k = 0; k < 7; k++) {
            const lx = x - m * (0.05 + k * 0.13);
            const ly = base - 0.12 - wrap(k * 3, 5) * 0.12;
            const color = distinct(hill, [hue(n + k), hue(n + k + 1), pale], 80);
            drawLeaf(pen, { x: lx, y: ly, turn: 0, r: 0.066, full: false }, k * 2 + n, color, distinct(color, [pale, ink], 80));
          }
        } else if (guest === 'listen') {
          // Listens to the trunk
          const tx = x + 0.44 * m;
          one(tx, gy, 0.84, wear, { ...STAND, hands: [[0.1, -0.5], [0.28, -0.6]], mood: 'shut' }, m > 0, { top: pale, trim: tone(4, 0.5), cloth: 0, glasses: line, sleeve: 0.95 });
          pen.curve(line, 0.028, [[tx - 0.06 * m, gy - 0.6], [tx - 0.1 * m, gy - 0.4], [tx - 0.26 * m, gy - 0.46], [x + 0.13 * m, gy - 0.5]]);
          pen.ball(tone(44, 0.72), x + 0.12 * m, gy - 0.5, 0.05, undefined, 0, 0.018);
        } else if (guest === 'swing') {
          const bough = boughs.filter(({ level, points }) => level === 2 && points[1][0] * m > 0.2).sort((a, b) => b.points[1][0] * m - a.points[1][0] * m)[0] ?? boughs[2];
          const [bx, by] = [x + bough.points[1][0] * s, foot + bough.points[1][1] * s];
          const seat = gy - 0.24;
          for (const d of [-0.1, 0.1]) pen.line(line, 0.028, [bx + d * 0.6, by], [bx + d + 0.14 * m, seat]);
          pen.box(tone(34, 0.6), bx + 0.14 * m - 0.15, seat, 0.3, 0.05, 0.02, 0.02);
          pen.at(bx + 0.14 * m, seat + 0.02, 0.62, (p) => drawPerson(p, { ...wear, child: true, legs: 'skirt' }, { ...SEATED, hip: [0, -0.05], neck: [-0.06, -0.36], hands: [[0.12, -0.52], [-0.14, -0.5]], feet: [[0.36, 0.06], [0.4, -0.02]], mood: 'laugh' }), 0, m < 0, 0.034);
        } else if (guest === 'pump') {
          // Gives a slack one some help
          const px = gx - 0.26 * m;
          pen.curve(line, 0.036, [[px, gy - 0.05], [px - 0.16 * m, gy + 0.0], [px - 0.24 * m, gy - 0.16], [px - 0.2 * m, gy - 0.34]]);
          const color = distinct(hill, [hue(n + 2), pale], 80);
          drawLeaf(pen, { x: px - 0.18 * m, y: gy - 0.46, turn: -Math.PI / 2, r: 0.15, full: true }, n + 4, color, distinct(color, [pale, ink], 80));
          pen.box(tone(4, 0.5), px - 0.045, gy - 0.3, 0.09, 0.3, 0.02, 0.022);
          pen.line(line, 0.04, [px, gy - 0.3], [px, gy - 0.44]);
          pen.line(line, 0.05, [px - 0.09, gy - 0.44], [px + 0.09, gy - 0.44]);
          one(gx + 0.06 * m, gy, 0.82, wear, { ...STAND, hip: [-0.06, -0.44], neck: [0.12, -0.7], hands: [[0.3, -0.54], [0.38, -0.54]], mood: 'puff' }, m > 0, { hat: 'cap' });
        } else if (guest === 'nap') {
          one(gx - 0.18 * m, gy + 0.02, 0.8, wear, { ...SEATED, hip: [0, -0.09], neck: [-0.12, -0.4], hands: [[0.04, -0.2], [0.06, -0.18]], feet: [[0.4, 0], [0.46, 0]], nod: -0.2, mood: 'sleep' }, m < 0, { old: true, hat: 'straw' });
          pen.at(gx + 0.36 * m, gy + 0.02, 0.4, (p) => drawBird(p, pale, light(look, tone(24, 0.5), 0.2), pale, line, tone(40, 0.66), false), 0, m > 0, 0.05);
        } else if (guest === 'child') {
          one(gx - 0.1 * m, gy, 0.86, wear, { ...WALK, hands: [[0.2, -0.62], [0.12, -0.44]], mood: 'smile' }, m < 0);
          one(gx + 0.26 * m, gy + 0.02, 0.6, wear2, { ...STAND, hands: [[-0.1, -0.5], [0.12, -1.08]], face: 0, mood: 'laugh' }, m < 0, { child: true });
          const [lx, ly] = [gx + 0.33 * m, gy - 0.98];
          pen.line(line, 0.022, [lx, gy - 0.64], [lx, ly + 0.12]);
          const color = distinct(hill, [hue(n + 4), pale], 80);
          drawLeaf(pen, { x: lx, y: ly, turn: -Math.PI / 2, r: 0.14, full: true }, n, color, distinct(color, [pale, ink], 80));
        } else {
          // Two of them breathe out together
          one(gx - 0.16 * m, gy, 0.84, wear, { ...STAND, hands: [[-0.16, -0.5], [0.2, -0.56]], mood: 'puff' }, m < 0, { hat: 'turban' });
          one(gx + 0.3 * m, gy, 0.8, wear2, { ...STAND, hands: [[-0.16, -0.5], [0.2, -0.56]], mood: 'laugh' }, m > 0, { style: 1 });
        }
        // The hill itself
        if (wrap(i + row, 2) === 0) {
          const hx = x - 0.62 * m;
          const face = distinct(hill, [ink, pale], 70);
          for (const d of [-0.13, 0.13]) pen.arc(face, 0.03, hx + d, base - 0.15, 0.055, 0.15, Math.PI - 0.15);
          pen.ball(face, hx, base - 0.045, 0.035, 0.028, 0, 0);
          for (const d of [-0.23, 0.23]) pen.disc(withAlpha(tone(6, 0.6), 0.55), hx + d, base - 0.08, 0.055, 0.035);
          if (guest !== 'sneeze') puffs(hx + 0.02, base - 0.3, -m);
        }
      }
    }
    ctx.restore();
  },
};
