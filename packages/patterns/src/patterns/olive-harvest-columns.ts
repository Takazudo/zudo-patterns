import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'treeSize', label: 'Tree Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ruins', label: 'Ruins', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'harvest', label: 'Harvest', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top';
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
function drawHead(pen: Pen, { skin, hair, style, hat, hatColor }: Pick<Wear, 'skin' | 'hair' | 'style' | 'hat' | 'hatColor'>, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => drawHead(other, { skin, hair, style, hat, hatColor }, 1, mood), 0, true);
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
  else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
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

/** The far half of a figure that is only a few pixels tall needs no fingers. */
function drawTinyPerson(pen: Pen, wear: Wear, { hip, neck, hands, feet }: Pose) {
  const { skin, top, low, hair, hat, hatColor, shoe } = wear;
  for (const foot of feet) pen.line(wear.legs === 'bare' ? skin : low, 0.1, hip, foot);
  for (const foot of feet) pen.disc(shoe, foot[0], foot[1], 0.06, 0.04);
  for (const hand of hands) pen.line(top, 0.075, [neck[0], neck[1] + 0.06], hand);
  pen.line(top, 0.17, [neck[0], neck[1] + 0.08], hip);
  const [x, y] = [neck[0] + (neck[0] - hip[0]) * 0.3, neck[1] - 0.12];
  pen.disc(hair, x, y - 0.02, 0.125);
  pen.disc(skin, x, y + 0.02, 0.1);
  if (hat !== 'none') pen.flat(hatColor, x - 0.13, y - 0.13, 0.26, 0.09, 0.04);
}

const POSES = {
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.98], [0.2, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  walk: { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[-0.18, -0.5], [0.2, -0.52]], feet: [[-0.16, -0.02], [0.15, 0]] },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.3, -0.84]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  up: { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.06, -1.09], [0.2, -1.05]], feet: [[-0.09, 0], [0.09, 0]], nod: -0.25 },
  hold: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[0.23, -0.6], [0.24, -0.56]], feet: [[-0.09, 0], [0.09, 0]], arms: [-1, -1] },
  push: { hip: [-0.08, -0.45], neck: [0.09, -0.74], hands: [[0.33, -0.6], [0.35, -0.55]], feet: [[-0.3, 0], [0.02, 0]], arms: [-1, -1] },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.2, -0.98], [0.21, -0.8]], feet: [[0.1, -0.14], [0.02, 0]] },
  /** The seat is at y = 0 */
  sit: { hip: [0, -0.06], neck: [-0.02, -0.38], hands: [[0.2, -0.16], [0.21, -0.12]], feet: [[0.24, 0.36], [0.27, 0.38]], arms: [-1, -1] },
  /** Sits on the ground with the legs stretched out */
  ground: { hip: [0, -0.07], neck: [-0.06, -0.39], hands: [[0.16, -0.2], [0.18, -0.15]], feet: [[0.42, -0.03], [0.44, 0]], arms: [-1, -1] },
  kneel: { hip: [-0.06, -0.24], neck: [0.08, -0.54], hands: [[0.3, -0.24], [0.33, -0.2]], feet: [[-0.2, -0.02], [0.14, 0]], arms: [-1, -1], nod: 0.25 },
  crouch: { hip: [-0.1, -0.16], neck: [0.08, -0.44], hands: [[0.28, -0.12], [0.32, -0.1]], feet: [[-0.04, 0], [0.06, 0]], arms: [-1, -1], nod: 0.3 },
} satisfies Record<string, Pose>;

const person = (pen: Pen, x: number, y: number, size: number, wear: Wear, pose: Pose, mirror = false, extra?: Extras, turn = 0) =>
  pen.at(x, y, size, (p) => (p.pixel < 17 ? drawTinyPerson(p, wear, pose) : drawPerson(p, wear, pose, extra)), turn, mirror, 0.045);

// ── Animals on four legs, about one unit long, standing on y = 0 and looking to the right ─────────

interface Beast {
  kind: 'dog' | 'donkey' | 'goat' | 'deer' | 'cat';
  coat: string;
  mark: string;
  belly: string;
  /** Head up (0), forward (0.5) or down to the ground (1) */
  low?: number;
  asleep?: boolean;
  walk?: boolean;
  scarf?: string;
}

function drawBeast(pen: Pen, { kind, coat, mark, belly, low = 0, asleep = false, walk = false, scarf }: Beast) {
  const { look } = pen;
  const build = {
    dog: { leg: 0.27, girth: 0.13, neck: 0.2, head: 0.125, limb: 0.045 },
    donkey: { leg: 0.4, girth: 0.17, neck: 0.32, head: 0.13, limb: 0.045 },
    goat: { leg: 0.34, girth: 0.17, neck: 0.24, head: 0.11, limb: 0.036 },
    deer: { leg: 0.46, girth: 0.145, neck: 0.32, head: 0.115, limb: 0.034 },
    cat: { leg: 0.2, girth: 0.11, neck: 0.13, head: 0.13, limb: 0.038 },
  }[kind];
  const { leg, girth, neck, head, limb } = build;
  const back = -leg - girth;
  const far = deep(look, coat, 0.22);
  const swing = walk ? 0.1 : 0.02;
  const hoof = kind === 'dog' || kind === 'cat' ? belly : deep(look, mark, 0.4);
  const foot = (x: number, dx: number, tone: string) => {
    const lift = walk && dx > 0 ? -0.03 : 0;
    pen.limb(tone, [[x, back + 0.02], [x + dx * 0.4 - 0.01, -leg * 0.45], [x + dx, lift - 0.03]], [limb * 2, limb, limb * 0.8]);
    pen.ball(hoof, x + dx + 0.015, lift - 0.022, limb * 1.15, 0.026);
  };
  // Tail
  if (kind === 'cat') pen.limb(coat, [[-0.36, back], [-0.55, back - 0.05], [-0.58, back - 0.26], [-0.48, back - 0.34]], [0.045, 0.042, 0.038, 0.03]);
  else if (kind === 'dog') pen.limb(coat, [[-0.36, back], [-0.52, back - 0.12], [-0.5, back - 0.26]], [0.045, 0.036, 0.015]);
  else if (kind === 'donkey') {
    pen.limb(coat, [[-0.38, back], [-0.48, back + 0.12], [-0.47, back + 0.3]], [0.03, 0.02, 0.018]);
    pen.ball(mark, -0.47, back + 0.36, 0.035, 0.07);
  } else pen.limb(kind === 'deer' ? belly : coat, [[-0.38, back - 0.02], [-0.48, back - 0.09]], [0.05, 0.02]);
  foot(-0.24, -swing, far);
  foot(0.28, swing, far);
  pen.blob(coat, [[-0.4, back - girth * 0.7], [-0.1, back - girth * 0.85], [0.2, back - girth], [0.4, back - girth * 0.6], [0.4, back + girth * 0.5], [0.16, back + girth], [-0.16, back + girth * 0.85], [-0.4, back + girth * 0.6], [-0.46, back]]);
  if (kind === 'dog' || kind === 'cat') pen.disc(mark, -0.12, back - girth * 0.3, 0.13, girth * 0.42, 0.1);
  if (kind === 'deer') for (let i = 0; i < 6; i++) pen.disc(belly, -0.3 + i * 0.11, back - girth * (i % 2 ? 0.55 : 0.2), 0.022);
  if (kind === 'goat') pen.blob(belly, [[-0.36, back + girth * 0.4], [0, back + girth * 0.55], [0.36, back + girth * 0.4], [0.3, back + girth * 1.3], [0.15, back + girth * 1.05], [0, back + girth * 1.35], [-0.15, back + girth * 1.05], [-0.3, back + girth * 1.3]], 0);
  foot(-0.33, swing, coat);
  foot(0.34, -swing, coat);
  // Neck and head
  const lean = mix(-1.05, 0.95, low);
  const hinge: Dot = [0.35, back - girth * 0.35];
  const [hx, hy] = polar(neck + (low > 0.6 ? leg * 0.55 : 0), lean, ...hinge);
  pen.limb(coat, [hinge, [hx, hy]], [girth * 0.72, head * 0.62]);
  if (kind === 'donkey') pen.limb(mark, [[hinge[0] - 0.09, hinge[1] - 0.08], [hx - 0.07, hy - 0.1]], [0.035, 0.03]);
  if (scarf) pen.limb(scarf, [[mix(hinge[0], hx, 0.35) - 0.1, mix(hinge[1], hy, 0.35) - 0.02], [mix(hinge[0], hx, 0.35) + 0.1, mix(hinge[1], hy, 0.35) + 0.05]], [0.045, 0.045]);
  pen.at(hx, hy, head, (h) => {
    if (kind === 'deer') for (const s of [0.3, -0.3]) {
      const horn = s > 0 ? deep(look, mark, 0.25) : mark;
      h.limb(horn, [[s, -0.7], [s - 0.5, -1.9], [s + 0.1, -3]], [0.16, 0.13, 0.08]);
      for (const [y, dx] of [[-1.5, 0.75], [-2.2, 0.7]]) h.limb(horn, [[s - 0.4, y], [s + dx * 0.6, y - 0.55]], [0.12, 0.07]);
    }
    if (kind === 'goat') for (const s of [0.25, -0.2]) h.limb(mark, [[s, -0.7], [s - 0.5, -1.7], [s - 1.4, -1.9]], [0.2, 0.15, 0.05]);
    if (kind === 'cat') {
      for (const s of [-1, 1]) h.poly(coat, [[s * 0.9, -0.3], [s * 0.85, -1.4], [s * 0.15, -0.85]]);
      h.ball(coat, 0, 0, 1.12, 0.95);
      h.disc(belly, 0, 0.4, 0.55, 0.4);
    } else {
      const long = kind === 'donkey' ? 1.9 : kind === 'dog' ? 1.35 : 1.55;
      h.blob(coat, [[-0.8, -0.5], [0, -0.95], [0.8, -0.6], [long, 0], [long + 0.1, 0.55], [long - 0.4, 0.85], [0.3, 0.8], [-0.7, 0.6]]);
      h.blob(kind === 'dog' ? coat : belly, [[long - 0.45, -0.1], [long + 0.02, 0.1], [long + 0.08, 0.52], [long - 0.4, 0.76], [long - 0.7, 0.4]], 0);
      if (kind === 'dog') h.ball(look.ink, long, 0.08, 0.24, 0.2, 0, 0);
      if (kind === 'deer') h.ball(near(look, 4, 0.5), long + 0.04, 0.16, 0.2, 0.18, 0, 0);
      const ear = kind === 'donkey' ? 1.9 : 0.95;
      if (kind === 'dog') h.limb(mark, [[-0.35, -0.55], [-0.75, 0.1], [-0.6, 0.7]], [0.26, 0.34, 0.2]);
      else h.limb(coat, [[-0.35, -0.6], [-0.7, kind === 'donkey' ? -1.4 : -0.7], [kind === 'donkey' ? -0.55 : -1.3, -0.6 - ear * (kind === 'donkey' ? 1 : 0.1)]], [0.24, 0.28, 0.08]);
      if (kind === 'goat') h.limb(belly, [[0.9, 0.8], [0.7, 1.5]], [0.24, 0.05]);
    }
    const eye = distinct(coat, [look.ink, look.pale], 90);
    for (const x of kind === 'cat' ? [-0.4, 0.4] : [0.35]) {
      if (asleep) h.arc(eye, 0.14, x, -0.15, 0.22, 0.1, Math.PI - 0.1);
      else h.disc(eye, x, -0.12, 0.15, 0.19);
    }
    if (kind === 'cat') h.disc(near(look, 4, 0.5), 0, 0.2, 0.13, 0.09);
  }, low > 0.6 ? 0.55 : low * 0.25);
}

/** The drawing plane of a pattern: the middle of the canvas is its origin. */
function stage(ctx: Ctx, options: PatternOptions, look: Look, share: number, smallest: number, granularity: number, rim: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

// ── The grove. A tree is about one unit high and stands on y = 0. ─────────

interface Grove {
  pen: Pen;
  look: Look;
  marble: string;
  marbleDark: string;
  leaf: string;
  silver: string;
  bark: string;
  olive: string;
  oil: string;
  net: string;
  cloth: string[];
  wear: (k: number) => Wear;
  roll: readonly number[];
}
const TALL = 0.42;

function worker(grove: Grove, x: number, y: number, k: number, pose: Pose, mirror = false, held?: (pen: Pen) => void, change: Partial<Wear> = {}, size = 1) {
  const wear = { ...grove.wear(k) };
  const hat = (['straw', 'scarf', 'none', 'straw', 'band', 'scarf'] as const)[wrap(Math.floor(grove.roll[0] * 6) + k * 2, 6)];
  person(grove.pen, x, y, TALL * size, { ...wear, hat, ...change }, pose, mirror, held ? { held: [null, held] } : undefined);
}

function leafAt(c: Ctx, x: number, y: number, angle: number, long: number) {
  const [tx, ty] = polar(long, angle, x, y);
  const [nx, ny] = polar(long * 0.2, angle + Math.PI / 2);
  c.moveTo(x, y);
  c.quadraticCurveTo((x + tx) / 2 + nx, (y + ty) / 2 + ny, tx, ty);
  c.quadraticCurveTo((x + tx) / 2 - nx, (y + ty) / 2 - ny, x, y);
}

function oliveTree({ pen, look, leaf, silver, bark, olive }: Grove, rand: Rand, ripe: number) {
  const lean = (rand() - 0.5) * 0.12;
  const dark = deep(look, bark, 0.35);
  // Two or three old stems wind round each other
  for (const [from, sway, tone] of [[-0.09, 0.09, dark], [0.09, -0.1, bark], [0, 0.06, light(look, bark, 0.14)]] as const) {
    pen.limb(tone, [[from * 1.5, 0.02], [from * 0.4 + sway * 0.5, -0.14], [from * -0.7 + lean * 0.5, -0.29], [from * 1.6 + lean, -0.44], [from * 3 + lean, -0.58]], [0.075, 0.05, 0.05, 0.042, 0.03]);
  }
  for (const [x, y, r] of [[-0.04, -0.13, 0.024], [0.05, -0.29, 0.02]]) pen.ball(deep(look, bark, 0.6), x, y, r, r * 1.5, 0, 0.008);
  for (const [x, dx] of [[-0.12, -0.07], [0.12, 0.08]]) pen.limb(bark, [[x, -0.01], [x + dx, 0.035]], [0.034, 0.012]);
  const puffs = [[-0.3, -0.62, 0.17], [0.3, -0.63, 0.17], [-0.16, -0.8, 0.18], [0.17, -0.81, 0.18], [0, -0.64, 0.19], [0.01, -0.95, 0.14]].map(([x, y, r]) => [x + lean + (rand() - 0.5) * 0.06, y + (rand() - 0.5) * 0.05, r * (0.94 + rand() * 0.14)] as const);
  const shape = (c: Ctx) => {
    for (const [x, y, r] of puffs) {
      c.moveTo(x + r * 1.12, y);
      c.ellipse(x, y, r * 1.12, r, 0, 0, TAU);
    }
  };
  pen.form(deep(look, leaf, 0.18), shape, 0.024);
  const detail = pen.pixel > 90 ? 22 : pen.pixel > 50 ? 13 : 7;
  const long = pen.pixel > 90 ? 0.105 : pen.pixel > 50 ? 0.13 : 0.16;
  const paint = (color: string, more: number, count: number) => {
    pen.form(color, (c) => {
      for (const [x, y, r] of puffs) for (let i = 0; i < count; i++) {
        const a = i * 2.4 + more;
        const d = r * Math.sqrt((i + 0.5) / count) * 0.92;
        leafAt(c, x + Math.cos(a) * d * 1.1, y + Math.sin(a) * d, a + 0.4 + more, long);
      }
    }, 0);
  };
  paint(leaf, 0, detail);
  paint(silver, 1.1, Math.ceil(detail * 0.7));
  for (const [x, y, r] of puffs) for (let i = 0; i < Math.round(3 + ripe * 4); i++) {
    const [px, py] = polar(r * (0.25 + ((i * 0.37) % 0.6)), i * 2.1 + r * 40, x, y);
    pen.ball(olive, px, py, 0.02, 0.026, 0.3, 0.007);
    if (pen.pixel > 90) pen.disc(look.pale, px - 0.006, py - 0.009, 0.005);
  }
}

/** A net on the ground, full of olives */
function groundNet({ pen, look, net, olive }: Grove, x: number, y: number, w: number) {
  const trace = (c: Ctx) => traceSmooth(c, [[x - w, y], [x - w * 0.6, y - 0.045], [x, y - 0.03], [x + w * 0.6, y - 0.05], [x + w, y], [x + w * 0.5, y + 0.05], [x, y + 0.04], [x - w * 0.55, y + 0.055]]);
  pen.form(withAlpha(net, 0.85), trace, 0.012, deep(look, net, 0.5));
  if (pen.pixel > 60) pen.clip(trace, () => {
    for (let i = -8; i <= 8; i++) for (const s of [-1, 1]) pen.line(withAlpha(look.pale, 0.6), 0.007, [x + i * w * 0.14, y - 0.08], [x + i * w * 0.14 + s * 0.14, y + 0.08]);
  });
  for (let i = 0; i < 12; i++) pen.disc(olive, x + Math.cos(i * 2.4) * w * 0.7 * Math.sqrt((i + 1) / 12), y + Math.sin(i * 2.4) * 0.035, 0.017, 0.014);
}

// ── Marble ─────────

function drum({ pen, look, marble, marbleDark }: Grove, x: number, y0: number, y1: number, r: number, flutes = 5) {
  pen.poly(marble, [[x - r, y0], [x - r * 0.9, y1], [x + r * 0.9, y1], [x + r, y0]]);
  pen.facet(withAlpha(marbleDark, 0.6), [x + r * 0.35, y0], [x + r * 0.31, y1], [x + r * 0.9, y1], [x + r, y0]);
  for (let i = 1; i < flutes; i++) {
    const t = (i / flutes) * 2 - 1;
    pen.line(deep(look, marbleDark, 0.18), 0.012, [x + t * r, y0 - 0.02], [x + t * r * 0.9, y1 + 0.02]);
  }
}
/** `broken` columns end in a slant instead of a capital. */
function column(grove: Grove, x: number, high: number, r: number, broken = false) {
  const { pen, marble, marbleDark } = grove;
  pen.box(marble, x - r * 1.45, -0.04, r * 2.9, 0.055, 0.008);
  pen.box(marble, x - r * 1.22, -0.08, r * 2.44, 0.045, 0.02);
  if (broken) {
    drum(grove, x, -0.08, -high * 0.86, r);
    pen.poly(marble, [[x - r * 0.91, -high * 0.86 + 0.01], [x - r * 0.88, -high], [x - r * 0.3, -high * 0.94], [x + r * 0.1, -high * 0.98], [x + r * 0.9, -high * 0.86 + 0.01]]);
    pen.poly(light(pen.look, marbleDark, 0.1), [[x - r * 0.88, -high], [x - r * 0.3, -high * 0.94], [x + r * 0.1, -high * 0.98], [x + r * 0.9, -high * 0.86], [x + r * 0.1, -high * 0.9]], 0.01);
    return;
  }
  drum(grove, x, -0.08, -high + 0.08, r);
  pen.box(marble, x - r * 1.15, -high + 0.05, r * 2.3, 0.04, 0.02);
  for (const s of [-1, 1]) {
    pen.ball(marble, x + s * r * 1.12, -high + 0.045, r * 0.42);
    pen.disc(marbleDark, x + s * r * 1.12, -high + 0.045, r * 0.18);
  }
  pen.box(marble, x - r * 1.45, -high, r * 2.9, 0.035, 0.006);
}

function loaf({ pen, look }: Grove, x: number, y: number, s = 1) {
  const crust = near(look, 30, 0.6);
  pen.ball(crust, x, y - 0.03 * s, 0.075 * s, 0.042 * s);
  for (const k of [-0.03, 0, 0.03]) pen.line(light(look, crust, 0.55), 0.011 * s, [x + k * s - 0.008, y - 0.045 * s], [x + k * s + 0.01, y - 0.025 * s]);
}
function basket({ pen, look, olive, leaf }: Grove, x: number, y: number, s = 1) {
  const straw = near(look, 40, 0.62);
  for (let i = 0; i < 7; i++) pen.ball(i % 3 ? olive : leaf, x + (i - 3) * 0.024 * s, y - (0.105 + (i % 2) * 0.014) * s, 0.021 * s, 0.021 * s, 0, 0.007);
  pen.poly(straw, [[x - 0.095 * s, y - 0.1 * s], [x + 0.095 * s, y - 0.1 * s], [x + 0.07 * s, y], [x - 0.07 * s, y]]);
  for (const k of [0.035, 0.068]) pen.line(deep(look, straw, 0.35), 0.009 * s, [x - 0.08 * s, y - k * s], [x + 0.08 * s, y - k * s]);
  pen.arc(deep(look, straw, 0.35), 0.014 * s, x, y - 0.1 * s, 0.08 * s, Math.PI, TAU);
}
function ladder({ pen, look }: Grove, foot: Dot, top: Dot, wide = 0.05) {
  const wood = near(look, 34, 0.6);
  const a = Math.atan2(top[1] - foot[1], top[0] - foot[0]);
  const [nx, ny] = polar(wide, a + Math.PI / 2);
  for (const s of [-1, 1]) pen.limb(wood, [[foot[0] + nx * s, foot[1] + ny * s], [top[0] + nx * s * 0.85, top[1] + ny * s * 0.85]], [0.012, 0.012], 0.01);
  const n = Math.round(Math.hypot(top[0] - foot[0], top[1] - foot[1]) / 0.085);
  for (let i = 1; i < n; i++) {
    const [x, y] = between(foot, top, i / n);
    pen.limb(wood, [[x - nx, y - ny], [x + nx, y + ny]], [0.009, 0.009], 0.008);
  }
}
const animal = (grove: Grove, kind: 'donkey' | 'goat', x: number, y: number, size: number, more: Partial<Beast> = {}, mirror = false) => {
  const { look } = grove;
  const coat = kind === 'goat' ? lerpColor(look.pale, near(look, 34, 0.6), 0.2) : lerpColor(lerpColor(look.ink, look.pale, 0.55), near(look, 30, 0.5), 0.2);
  grove.pen.at(x, y, size, (p) => drawBeast(p, { kind, coat, mark: kind === 'goat' ? near(look, 28, 0.36) : deep(look, coat, 0.5), belly: look.pale, ...more }), 0, mirror, 0.034);
};

const RUINS: readonly ((grove: Grove) => void)[] = [
  (grove) => { // Nets hang from a temple, and a goat is on the roof
    const { pen, look, marble, marbleDark, net, olive } = grove;
    const high = 0.7;
    pen.box(marbleDark, -0.5, -0.02, 1, 0.05, 0.004);
    pen.box(marble, -0.46, -0.06, 0.92, 0.05, 0.004);
    pen.at(0, -0.06, 1, (p) => {
      const inner = { ...grove, pen: p };
      p.flat(withAlpha(look.ink, 0.22), -0.36, -high + 0.02, 0.72, high - 0.04);
      for (const x of [-0.36, -0.12, 0.12, 0.36]) column(inner, x, high - 0.05, 0.05);
      p.box(marble, -0.46, -high - 0.02, 0.92, 0.075, 0.004);
      for (let i = 0; i < 9; i++) p.box(marbleDark, -0.41 + i * 0.1, -high - 0.005, 0.03, 0.045, 0, 0.007);
      p.poly(marble, [[-0.5, -high - 0.02], [0, -high - 0.25], [0.5, -high - 0.02]]);
      p.poly(marbleDark, [[-0.34, -high - 0.045], [0, -high - 0.2], [0.34, -high - 0.045]], 0.01);
      for (const [x, r] of [[0, 0.04], [-0.13, 0.025], [0.13, 0.025]]) p.ball(marble, x, -high - 0.085, r, r, 0, 0.01);
      animal(inner, 'goat', 0.2, -high - 0.15, 0.27, { walk: true });
      // Swags of net between the columns
      for (const x of [-0.24, 0, 0.24]) {
        const trace = (c: Ctx) => {
          c.moveTo(x - 0.11, -high + 0.07);
          c.quadraticCurveTo(x, -high + 0.02, x + 0.11, -high + 0.07);
          c.quadraticCurveTo(x + 0.07, -high + 0.36, x, -high + 0.38);
          c.quadraticCurveTo(x - 0.07, -high + 0.36, x - 0.11, -high + 0.07);
        };
        p.form(withAlpha(net, 0.8), trace, 0.012, deep(look, net, 0.5));
        p.clip(trace, () => {
          for (let i = -4; i <= 4; i++) for (const s of [-1, 1]) p.line(withAlpha(look.pale, 0.6), 0.008, [x + i * 0.05, -high], [x + i * 0.05 + s * 0.2, -high + 0.4]);
          for (let i = 0; i < 8; i++) p.disc(olive, x + ((i % 4) - 1.5) * 0.035, -high + 0.34 - Math.floor(i / 4) * 0.035, 0.018, 0.022);
        });
      }
    });
    worker(grove, -0.24, 0.0, 0, POSES.up);
    worker(grove, 0.62, 0.07, 1, { ...POSES.point, hands: [[-0.14, -0.5], [0.24, -1.06]] }, true);
    basket(grove, 0.02, 0.02);
  },
  (grove) => { // A ladder leans on a god
    const { pen, look, marble, marbleDark, leaf } = grove;
    pen.box(marble, -0.22, -0.2, 0.44, 0.22, 0.008);
    pen.box(marbleDark, -0.26, -0.225, 0.52, 0.045, 0.006);
    pen.box(marbleDark, -0.26, -0.02, 0.52, 0.045, 0.006);
    pen.at(0, -0.22, 0.86, (p) => {
      // Stone from head to foot, in a long robe
      const stone: Wear = { skin: marble, hair: marbleDark, top: light(look, marbleDark, 0.25), low: light(look, marbleDark, 0.25), trim: marble, shoe: marbleDark, hat: 'none', hatColor: marble, style: 6, cloth: 0, legs: 'skirt', sleeve: 0.45, build: 1.25, child: false };
      drawPerson(p, stone, { hip: [0, -0.44], neck: [0, -0.76], hands: [[-0.17, -0.44], [0.24, -0.98]], feet: [[-0.07, 0], [0.09, 0]], face: 0, mood: 'puff' }, {
        held: [null, (h) => {
          h.limb(marble, [[-0.01, 0.55], [0.01, -0.2]], [0.02, 0.02]);
          h.ball(marbleDark, 0.01, -0.24, 0.05, 0.06);
        }],
        head: (h) => {
          for (const s of [-1, 1]) for (let i = 0; i < 4; i++) h.at(s * (0.95 - i * 0.2), -0.35 - i * 0.24, 1, (q) => q.form(leaf, (c) => leafAt(c, 0, 0, s < 0 ? -0.6 - i * 0.1 : -2.5 + i * 0.1, 0.55), 0.05));
        },
      });
      for (const x of [-0.06, 0.02, 0.09]) p.curve(deep(look, marbleDark, 0.2), 0.012, [[x * 0.6, -0.66], [x, -0.4], [x * 1.5, -0.14]]);
    }, 0, false, 0.02);
    ladder(grove, [-0.44, 0.06], [-0.12, -0.84]);
    worker(grove, -0.29, -0.4, 0, { ...POSES.climb, hands: [[0.24, -0.86], [0.33, -1.08]] }, false, undefined, { hat: 'straw' }, 0.9);
    basket(grove, 0.36, 0.05);
    worker(grove, 0.56, 0.08, 1, { ...POSES.up }, true, undefined, {}, 0.72);
  },
  (grove) => { // One column has been a table for a thousand years
    const { pen, look, marble, marbleDark, oil } = grove;
    worker(grove, -0.33, -0.13, 0, { ...POSES.sit, hands: [[0.24, -0.3], [0.3, -0.36]] });
    worker(grove, 0.35, -0.13, 1, { ...POSES.sit, hands: [[0.24, -0.3], [0.28, -0.42]], mood: 'laugh' }, true);
    for (const x of [-0.36, 0.36]) {
      pen.box(marbleDark, x - 0.09, -0.13, 0.18, 0.17, 0.02);
      for (const k of [-0.04, 0, 0.04]) pen.line(deep(look, marbleDark, 0.25), 0.01, [x + k, -0.11], [x + k, 0.02]);
    }
    drum(grove, 0, 0.05, -0.21, 0.13, 6);
    pen.ball(marble, 0, -0.22, 0.22, 0.045);
    pen.ball(light(look, marbleDark, 0.3), 0, -0.22, 0.15, 0.026, 0, 0.008);
    // The jug tips, and the oil finds the bread
    const clay = near(look, 18, 0.5);
    pen.at(-0.1, -0.33, 1, (p) => {
      p.stroke(clay, 0.016, (c) => c.ellipse(-0.06, -0.01, 0.035, 0.04, 0, 0, TAU));
      p.blob(clay, [[-0.05, 0.05], [-0.055, -0.02], [-0.025, -0.06], [-0.03, -0.1], [0.035, -0.1], [0.025, -0.06], [0.055, -0.02], [0.045, 0.05]]);
      p.line(look.pale, 0.012, [-0.05, -0.0], [0.05, 0.0]);
    }, 0.75);
    pen.curve(oil, 0.014, [[-0.03, -0.38], [0.02, -0.36], [0.045, -0.3], [0.05, -0.27]]);
    loaf(grove, 0.07, -0.22);
    // A column behind, for the shade
    column(grove, 0.68, 0.78, 0.07, true);
  },
  (grove) => { // The donkey eats the wreath
    const { pen, look, leaf, olive } = grove;
    column(grove, 0.4, 0.86, 0.085);
    column(grove, -0.52, 0.52, 0.08, true);
    const wreath = (p: Pen, x: number, y: number, r: number) => {
      for (let i = 0; i < 12; i++) p.form(i % 2 ? leaf : grove.silver, (c) => leafAt(c, ...polar(r, (i / 12) * TAU, x, y), (i / 12) * TAU + 2, r * 0.75), 0.01);
      for (let i = 0; i < 5; i++) p.disc(olive, ...polar(r, (i / 5) * TAU + 0.3, x, y), 0.014);
    };
    wreath(pen, 0.28, -0.46, 0.1);
    animal(grove, 'donkey', -0.08, 0.05, 0.6);
    // A saddle with two baskets
    pen.box(grove.cloth[0], -0.2, -0.4, 0.22, 0.13, 0.02);
    pen.line(grove.cloth[1 % grove.cloth.length], 0.02, [-0.2, -0.3], [0.02, -0.3]);
    basket(grove, -0.09, -0.16, 1.25);
    worker(grove, -0.5, 0.08, 0, { ...POSES.push, mood: 'open' });
    worker(grove, 0.62, 0.08, 1, POSES.wave, false, undefined, {}, 0.74);
  },
  (grove) => { // An arch, and three generations beside it
    const { pen, look, marble, marbleDark, cloth } = grove;
    const stones = 9;
    for (const s of [-1, 1]) {
      for (let i = 0; i < 4; i++) pen.box(i % 2 ? marble : light(look, marbleDark, 0.4), s * 0.29 - 0.085, -0.12 - i * 0.12, 0.17, 0.125, 0.006);
      pen.box(marble, s * 0.29 - 0.11, -0.51, 0.22, 0.04, 0.006);
    }
    for (let i = 0; i < stones; i++) {
      const [a, b] = [Math.PI + (i / stones) * Math.PI, Math.PI + ((i + 1) / stones) * Math.PI];
      if (i === 6) continue;
      pen.poly(i % 2 ? marble : light(look, marbleDark, 0.4), [polar(0.205, a, 0, -0.51), polar(0.375, a, 0, -0.51), polar(0.375, b, 0, -0.51), polar(0.205, b, 0, -0.51)]);
    }
    // The missing stone lies in the grass
    pen.at(0.52, 0.03, 1, (p) => p.poly(marble, [[-0.07, 0.03], [-0.05, -0.12], [0.06, -0.12], [0.09, 0.03]]), 0.3);
    pen.line(look.ink, 0.01, [-0.2, -0.46], [0.2, -0.46]);
    [-0.13, 0.0, 0.13].forEach((x, i) => pen.form(cloth[i % cloth.length], (c) => c.rect(x - 0.05, -0.46, 0.1, 0.15 - i * 0.02), 0.01));
    worker(grove, 0.0, 0.05, 0, POSES.wave, false, undefined, {}, 0.72);
    worker(grove, -0.5, 0.08, 1, { ...POSES.hold }, false, (p) => {
      p.limb(near(look, 34, 0.55), [[0.02, 0.55], [0.0, -0.1], [0.04, -0.16]], [0.018, 0.018, 0.018]);
    }, { style: 2, legs: 'skirt' });
    basket(grove, 0.18, 0.08, 1.2);
  },
  (grove) => { // The press, and the first oil of the year
    const { pen, look, marble, marbleDark, oil, olive } = grove;
    const wood = near(look, 30, 0.46);
    column(grove, -0.42, 0.84, 0.075);
    pen.limb(wood, [[0.12, -0.02], [0.12, -0.6]], [0.026, 0.022]);
    pen.box(marbleDark, -0.16, -0.17, 0.56, 0.21, 0.02);
    pen.ball(light(look, marbleDark, 0.3), 0.12, -0.17, 0.28, 0.05);
    for (let i = 0; i < 9; i++) pen.disc(olive, -0.08 + i * 0.05, -0.17 + (i % 2) * 0.014, 0.018, 0.014);
    pen.ball(marble, 0.02, -0.29, 0.13, 0.13);
    pen.ball(marbleDark, 0.02, -0.29, 0.035, 0.035);
    pen.limb(wood, [[-0.02, -0.29], [0.62, -0.33]], [0.02, 0.016]);
    pen.curve(oil, 0.016, [[-0.15, -0.1], [-0.2, -0.09], [-0.215, -0.02], [-0.215, 0.05]]);
    pen.box(marble, -0.18, -0.13, 0.06, 0.05, 0.01);
    loaf(grove, -0.215, 0.1, 1.1);
    worker(grove, 0.66, 0.06, 0, { ...POSES.push, hands: [[0.3, -0.86], [0.32, -0.9]] }, true);
    for (const [x, s] of [[-0.62, 1], [-0.74, 0.8]]) pen.at(x, 0.07, s, (p) => {
      const clay = near(look, 18, 0.5);
      for (const k of [-1, 1]) p.stroke(clay, 0.018, (c) => c.ellipse(k * 0.06, -0.23, 0.035, 0.055, 0, 0, TAU));
      p.blob(clay, [[-0.03, 0], [-0.1, -0.13], [-0.04, -0.22], [-0.045, -0.29], [0.045, -0.29], [0.04, -0.22], [0.1, -0.13], [0.03, 0]]);
      p.line(look.pale, 0.016, [-0.085, -0.14], [0.085, -0.14]);
    });
  },
];

/** Work under a tree */
const JOBS: readonly ((grove: Grove) => void)[] = [
  (grove) => {
    groundNet(grove, 0.02, 0.09, 0.42);
    const stick = (p: Pen) => p.limb(near(grove.look, 34, 0.6), [[-0.05, 0.12], [0.24, -0.62]], [0.012, 0.01], 0.012);
    worker(grove, -0.42, 0.06, 0, { ...POSES.up, hands: [[0.1, -0.9], [0.16, -0.98]] }, false, stick);
    worker(grove, 0.4, 0.12, 1, POSES.kneel, true);
  },
  (grove) => {
    groundNet(grove, -0.05, 0.09, 0.38);
    ladder(grove, [0.44, 0.09], [0.2, -0.7]);
    worker(grove, 0.33, -0.27, 0, { ...POSES.climb, hands: [[0.24, -0.86], [0.3, -1.04]] }, true);
    basket(grove, 0.6, 0.1);
    worker(grove, -0.45, 0.1, 1, { ...POSES.crouch }, false, undefined, {}, 0.8);
  },
  (grove) => {
    groundNet(grove, 0.1, 0.1, 0.4);
    worker(grove, -0.2, 0.08, 0, { ...POSES.ground, mood: 'sleep', nod: 0.3 }, false, undefined, { hat: 'straw' });
    worker(grove, 0.44, 0.08, 1, { ...POSES.up, hands: [[0.12, -1.0], [0.24, -1.04]] }, true);
    basket(grove, -0.48, 0.1);
  },
  (grove) => {
    worker(grove, -0.4, 0.1, 0, { ...POSES.hold, hands: [[0.17, -0.42], [0.2, -0.4]] }, false, (p) => p.at(0.05, 0.12, 2.1, (q) => basket({ ...grove, pen: q }, 0, 0.02)));
    worker(grove, 0.38, 0.1, 1, { ...POSES.run }, false, undefined, {}, 0.72);
    basket(grove, 0.08, 0.12, 1.15);
  },
];

// scheme-mode: semantic — bg for the sky, foregrounds for leaves, nets and clothes
export const oliveHarvestColumns: PatternGenerator = {
  name: 'olive-harvest-columns',
  displayName: 'Olive Harvest Columns',
  description:
    'Silver green olive trees stand between fluted columns at harvest time: nets hang from a temple with a goat on its roof, a ladder leans on a marble god, a donkey eats the wreath, and oil runs in a thin line to the bread.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const treeSize = getParam(options, paramDefs, 'treeSize');
    const ruins = getParam(options, paramDefs, 'ruins');
    const harvest = getParam(options, paramDefs, 'harvest');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const [slideX, slideY, firstRuin, firstJob] = rolls(forkRand(rand), 4);
    const placeAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const wallAt = forkPlaces(rand);

    ctx.save();
    const { pen, halfX, halfY } = stage(ctx, options, look, 0.38, 66, getParam(options, paramDefs, 'granularity'), 0.015);
    const cloth = brights.map((color) => toned(look, color, single ? 0.34 : night ? 0.56 : 0.44));
    const tint = (color: string, by: number) => lerpColor(bg, color, single ? by * 0.6 : by);
    const blue = near(look, 212, night ? 0.3 : 0.6);
    const earth = single ? lerpColor(bg, night ? pale : ink, 0.16) : night ? toned(look, lerpColor(bg, near(look, 34, 0.4), 0.5), 0.2) : lerpColor(bg, near(look, 38, 0.68), 0.4);
    const leaf = single ? lerpColor(ink, pale, night ? 0.4 : 0.36) : near(look, 130, night ? 0.4 : 0.42);
    const marble = lerpColor(pale, single ? ink : near(look, 40, 0.7), 0.06);
    const base = {
      look,
      marble,
      marbleDark: lerpColor(marble, lerpColor(ink, blue, 0.3), 0.26),
      leaf,
      silver: lerpColor(leaf, lerpColor(pale, blue, 0.12), 0.56),
      bark: single ? lerpColor(ink, pale, 0.3) : lerpColor(near(look, 28, night ? 0.44 : 0.36), pale, 0.12),
      olive: single ? (night ? ink : lerpColor(ink, pale, 0.05)) : lerpColor(near(look, 300, 0.24), ink, 0.3),
      oil: near(look, 50, 0.72),
      cloth,
    };
    const [across, down] = [1.5, 1.3];
    const [ox, oy] = [(slideX - 0.5) * across, 0.36 + (slideY - 0.5) * 0.7];
    for (let row = Math.floor((-halfY - oy) / down); row * down + oy < halfY + down; row++) {
      const ground = oy + row * down;
      const top = ground - down + 0.31;
      const shift = ox + (wrap(row, 2) ? across / 2 : 0);
      const reach = halfX + 0.1;
      // Sky, sea and hills in the blue distance
      pen.flat(tint(blue, night ? 0.3 : 0.26), -reach, top, reach * 2, down);
      const ridge = (level: number, high: number, wave: number, color: string) => pen.form(color, (c) => {
        c.moveTo(-reach, ground);
        for (let x = -reach; x <= reach + 0.1; x += 0.1) c.lineTo(x, ground - level - high * (Math.sin((x - shift) * wave + row * 2) + Math.sin((x - shift) * wave * 1.7 + row)));
        c.lineTo(reach + 0.1, ground);
        c.closePath();
      }, 0);
      const sunAt = shift + (Math.floor(slideX * 3) - 0.8) * across;
      if (wrap(row, 2) === 0) pen.disc(lerpColor(near(look, 46, 0.8), bg, 0.25), sunAt, ground - 0.94, 0.14);
      ridge(0.42, 0.06, 1.5, tint(blue, night ? 0.5 : 0.42));
      ridge(0.26, 0.05, 2.3, tint(blue, night ? 0.72 : 0.62));
      ridge(0.12, 0.025, 1.9, lerpColor(tint(blue, 0.5), leaf, night ? 0.36 : 0.42));
      pen.form(earth, (c) => c.rect(-reach, ground - 0.07, reach * 2, 0.5), 0.012);
      // The terrace ends in a wall of dry stones
      for (let i = Math.floor((-halfX - shift) / 0.13) - 1; i * 0.13 + shift < reach; i++) for (const k of [0, 1]) {
        const [a, b] = rolls(wallAt(row, i, k), 2);
        pen.box(lerpColor(base.marbleDark, earth, 0.25 + a * 0.5), shift + (i + k * 0.5) * 0.13, ground + 0.17 + k * 0.066, 0.115 + b * 0.012, 0.06, 0.022, 0.009);
      }
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      // Trees and ruins take turns
      for (let half = 0; half < 2; half++) for (let col = from; col <= to; col++) {
        const own = placeAt(row, col, half);
        const roll = rolls(own, 8);
        const x = shift + col * across + (half ? across / 2 : 0) + (roll[1] - 0.5) * 0.08;
        if (Math.abs(x) > halfX + 0.9) continue;
        pen.at(x, ground + (roll[2] - 0.5) * 0.04, 1, (p) => {
          const grove: Grove = {
            ...base,
            pen: p,
            net: cloth[Math.floor(roll[3] * cloth.length)],
            cloth: [cloth[Math.floor(roll[4] * cloth.length)], cloth[wrap(Math.floor(roll[4] * cloth.length) + 1, cloth.length)], cloth[wrap(Math.floor(roll[4] * cloth.length) + 2, cloth.length)]],
            wear: (k) => wearOf(look, crowdAt(row, col, half * 9 + k), earth, cloth),
            roll,
          };
          const serial = col + row * 2;
          if (!half) {
            const s = treeSize * (0.98 + roll[5] * 0.12);
            p.disc(withAlpha(ink, 0.2), 0.03, 0.05, 0.42 * s, 0.05);
            p.at(0, 0, s, (tree) => oliveTree({ ...grove, pen: tree }, own, harvest));
            if (roll[6] < harvest) JOBS[wrap(serial + Math.floor(firstJob * JOBS.length), JOBS.length)](grove);
            else {
              basket(grove, 0.3, 0.08);
              groundNet(grove, -0.12, 0.09, 0.3);
            }
          } else if (roll[6] < ruins || wrap(serial, 3) === 0) p.at(0, 0, 0.92, (q) => RUINS[wrap(serial + Math.floor(firstRuin * RUINS.length), RUINS.length)]({ ...grove, pen: q }), 0, roll[7] < 0.4);
          else {
            column(grove, -0.12, 0.4, 0.075, true);
            for (const [dx, h] of [[0.12, 0.22], [0.2, 0.3], [0.27, 0.18]]) p.limb(grove.silver, [[dx, 0.05], [dx + 0.03, 0.05 - h]], [0.012, 0.004], 0.008);
          }
        });
      }
    }
    ctx.restore();
  },
};
