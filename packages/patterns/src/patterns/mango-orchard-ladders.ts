import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'treeSize', label: 'Tree Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'harvest', label: 'Harvest', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'pickers', label: 'Pickers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.7 }),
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

interface Kit {
  look: Look;
  line: string;
  greens: readonly [string, string, string];
  ripe: string;
  blush: string;
  wood: string;
  cane: string;
  cloths: readonly string[];
}

// ── Trees ─────────

function leaf(pen: Pen, x: number, y: number, long: number, angle: number, color: string, vein: string, wide = 0.19) {
  const [tx, ty] = polar(long, angle, x, y);
  const [ax, ay] = polar(long * 0.42, angle, x, y);
  const [sx, sy] = [-Math.sin(angle) * long * wide * 1.7, Math.cos(angle) * long * wide * 1.7];
  pen.form(color, (c) => {
    c.moveTo(x, y);
    c.quadraticCurveTo(ax + sx, ay + sy, tx, ty);
    c.quadraticCurveTo(ax - sx, ay - sy, x, y);
  }, 0.009);
  if (pen.pixel * long > 11) pen.line(vein, 0.009, polar(long * 0.1, angle, x, y), polar(long * 0.82, angle, x, y));
}

/** Two tones, and the tip a little to the side */
function mango(pen: Pen, kit: Kit, x: number, y: number, size: number, turn = 0, mirror = false) {
  const { look, ripe, blush } = kit;
  pen.at(x, y, size, (p) => {
    const skin = (c: Ctx) => traceSmooth(c, [[0, -0.02], [0.42, 0.16], [0.56, 0.7], [0.26, 1.16], [-0.12, 1.3], [-0.48, 0.92], [-0.46, 0.3]]);
    p.form(ripe, skin);
    p.clip(skin, () => {
      p.disc(lerpColor(ripe, blush, 0.5), 0.5, 0.24, 0.72, 0.62, 0.5);
      p.disc(blush, 0.58, 0.14, 0.58, 0.48, 0.5);
      p.disc(light(look, ripe, 0.7), -0.24, 0.62, 0.08, 0.22, 0.16);
    });
  }, turn, mirror, 0.09);
}
function bunch(pen: Pen, kit: Kit, x: number, y: number, size: number, count: number) {
  const places = ([[-0.5, 0.34, 0.28], [0.52, 0.42, -0.24], [0.02, 0.62, 0]] as const).slice(3 - count);
  for (const [dx, dy] of places) pen.curve(kit.line, 0.012, [[x, y - size * 0.3], [x + dx * size * 0.7, y + dy * size * 0.4], [x + dx * size, y + dy * size]]);
  places.forEach(([dx, dy, turn], i) => mango(pen, kit, x + dx * size, y + dy * size, size, turn, i % 2 === 0));
}
function basket(pen: Pen, kit: Kit, x: number, y: number, size: number, full = true) {
  const { look, cane } = kit;
  pen.at(x, y, size, (p) => {
    if (full) for (const [dx, dy, turn] of [[-0.42, -0.98, 1.9], [0.1, -1.12, 1.2], [0.52, -0.94, 1.5], [-0.12, -0.92, 1.7]]) mango(p, kit, dx + 0.3, dy, 0.5, turn);
    const body = (c: Ctx) => {
      c.moveTo(-0.8, -0.66);
      c.quadraticCurveTo(-0.72, 0, -0.4, 0);
      c.lineTo(0.4, 0);
      c.quadraticCurveTo(0.72, 0, 0.8, -0.66);
      c.closePath();
    };
    p.form(cane, body);
    p.clip(body, () => {
      for (let j = 0; j < 4; j++) for (let i = 0; i < 9; i++) if ((i + j) % 2) p.flat(deep(look, cane, 0.3), -0.8 + i * 0.18, -0.62 + j * 0.16, 0.18, 0.09);
    });
    p.limb(light(look, cane, 0.25), [[-0.84, -0.68], [0, -0.64], [0.84, -0.68]], [0.09, 0.09, 0.09]);
  }, 0, false, 0.07);
}

/** A round crown of long leaves, in one of three orders */
function crown(pen: Pen, kit: Kit, x: number, y: number, r: number, kind: number) {
  const { look, greens } = kit;
  const [dark, mid, bright] = greens;
  const vein = lerpColor(bright, look.pale, 0.5);
  pen.ball(dark, x, y, r * 0.9);
  if (kind === 0) {
    // Ring on ring, like a flower
    for (let k = 0; k < 6; k++) {
      const from = r * (0.76 - k * 0.145);
      const count = Math.max(6, Math.round((from / r) * 34 + 3));
      for (let i = 0; i < count; i++) leaf(pen, ...polar(Math.max(0, from), ((i + (k % 2) * 0.5) / count) * TAU, x, y), r * 0.31, ((i + (k % 2) * 0.5) / count) * TAU, [dark, mid, bright][(k + i) % 2 ? 1 : k % 3 === 0 ? 2 : 0], vein);
    }
  } else if (kind === 1) {
    // Many small rosettes
    const spots: Dot[] = [];
    for (let ring = 0; ring < 4; ring++) for (let i = 0; i < (ring ? ring * 6 : 1); i++) spots.push(polar(ring * r * 0.275, (i / Math.max(1, ring * 6)) * TAU + ring * 0.3));
    spots.reverse().forEach(([dx, dy], s) => {
      for (let i = 0; i < 8; i++) leaf(pen, x + dx, y + dy, r * 0.235, (i / 8) * TAU + 0.2 + (s % 3) * 0.13, s % 2 ? mid : i % 2 ? bright : lerpColor(mid, bright, 0.5), vein, 0.17);
      pen.ball(look.single ? look.pale : near(look, 48, 0.8), x + dx, y + dy, r * 0.028, undefined, 0, 0.008);
    });
  } else {
    // Rows that hang down over each other
    const rows = 8;
    for (let j = rows - 1; j >= 0; j--) {
      const dy = mix(-0.98, 0.66, j / (rows - 1)) * r;
      const half = Math.sqrt(Math.max(0, r * r - (dy + r * 0.1) ** 2)) * 0.9;
      const count = Math.max(3, Math.round(half / (r * 0.095)));
      for (let i = 0; i <= count; i++) {
        const dx = mix(-half, half, (i + (j % 2) * 0.5) / (count + 0.5));
        leaf(pen, x + dx, y + dy, r * 0.36, Math.PI / 2 - (dx / r) * 1.05, [mid, bright, dark][(i + j) % 3], vein, 0.16);
      }
    }
  }
}

// ── Animals. They look to the right. ─────────

function parrot(pen: Pen, kit: Kit, x: number, y: number, size: number, mirror: boolean, flies = false) {
  const { look } = kit;
  const green = lerpColor(kit.greens[2], look.pale, 0.35);
  const red = near(look, 6, 0.5);
  pen.at(x, y, size, (p) => {
    p.limb(deep(look, green, 0.25), [[-0.2, 0.1], [-0.52, 0.42], [-0.86, 0.96]], [0.14, 0.1, 0.02]);
    if (flies) p.blob(near(look, 205, 0.5), [[0, -0.2], [-0.5, -0.9], [-0.86, -1.04], [-0.74, -0.5], [-0.36, 0.06]]);
    p.blob(green, [[0.3, -0.42], [0.36, -0.1], [0.1, 0.24], [-0.3, 0.26], [-0.22, -0.16], [0, -0.44]]);
    if (!flies) p.blob(deep(look, green, 0.18), [[0.04, -0.22], [0.06, 0.06], [-0.4, 0.44], [-0.26, -0.02]]);
    p.ball(green, 0.22, -0.48, 0.27);
    p.arc(red, 0.08, 0.2, -0.46, 0.26, 0.7, 2.5);
    p.form(red, (c) => {
      c.moveTo(0.42, -0.64);
      c.quadraticCurveTo(0.76, -0.58, 0.58, -0.26);
      c.quadraticCurveTo(0.52, -0.42, 0.42, -0.42);
      c.closePath();
    });
    p.disc(look.ink, 0.28, -0.56, 0.05);
  }, 0, mirror, 0.055);
}

function monkey(pen: Pen, kit: Kit, x: number, y: number, size: number, hands: readonly [Dot, Dot], legs = true) {
  const { look, line } = kit;
  const fur = lerpColor(near(look, 28, 0.46), look.pale, 0.12);
  const face = lerpColor(near(look, 30, 0.72), look.pale, 0.45);
  pen.at(x, y, size, (p) => {
    p.curve(line, 0.13, [[0.16, -0.34], [0.52, -0.24], [0.6, -0.62], [0.42, -0.72]]);
    p.curve(fur, 0.075, [[0.16, -0.34], [0.52, -0.24], [0.6, -0.62], [0.42, -0.72]]);
    if (legs) for (const s of [-1, 1]) {
      p.limb(fur, [[s * 0.1, -0.34], [s * 0.24, -0.2], [s * 0.14, -0.03]], [0.085, 0.07, 0.055]);
      p.ball(face, s * 0.16, -0.02, 0.075, 0.045);
    }
    for (const [hand, s] of [[hands[0], -1], [hands[1], 1]] as const) {
      const joint = elbow([s * 0.15, -0.66], hand, 0.26, 0.26, -s);
      p.limb(fur, [[s * 0.15, -0.66], joint, hand], [0.065, 0.055, 0.045]);
      p.ball(face, ...hand, 0.06);
    }
    p.blob(fur, [[0, -0.78], [0.19, -0.64], [0.2, -0.36], [0, -0.24], [-0.2, -0.36], [-0.19, -0.64]]);
    p.disc(face, 0, -0.48, 0.11, 0.16);
    for (const s of [-1, 1]) p.ball(face, s * 0.23, -0.96, 0.08);
    p.ball(fur, 0, -0.97, 0.22, 0.21);
    p.blob(face, [[0, -1.05], [0.13, -1.08], [0.16, -0.94], [0.09, -0.8], [-0.09, -0.8], [-0.16, -0.94], [-0.13, -1.08]], 0.02);
    for (const s of [-1, 1]) p.disc(look.ink, s * 0.07, -0.98, 0.026, 0.034);
    p.arc(look.ink, 0.024, 0, -0.9, 0.06, 0.15 * Math.PI, 0.85 * Math.PI);
  }, 0, false, 0.036);
}

function elephant(pen: Pen, kit: Kit, x: number, y: number, size: number) {
  const { look, line, cloths } = kit;
  const skin = lerpColor(lerpColor(look.ink, look.pale, 0.58), near(look, 220, 0.5), look.single ? 0 : 0.2);
  const cloth = cloths[0];
  pen.at(x, y, size, (p) => {
    p.curve(line, 0.04, [[-0.62, -0.72], [-0.74, -0.5], [-0.7, -0.3]]);
    for (const lx of [-0.36, 0.2]) p.limb(deep(look, skin, 0.18), [[lx, -0.4], [lx, -0.04]], [0.13, 0.115]);
    const back = (c: Ctx) => traceSmooth(c, [[-0.62, -0.66], [-0.38, -1.0], [0.06, -1.04], [0.34, -0.86], [0.32, -0.42], [-0.1, -0.32], [-0.52, -0.36]]);
    p.form(skin, back);
    for (const lx of [-0.48, 0.08]) {
      p.limb(skin, [[lx, -0.44], [lx, -0.05]], [0.14, 0.12]);
      for (const k of [-0.06, 0, 0.06]) p.disc(look.pale, lx + k, -0.025, 0.024);
      p.line(near(look, 46, 0.76), 0.034, [lx - 0.12, -0.14], [lx + 0.12, -0.14]);
    }
    // A saddle cloth with a border
    p.poly(cloth, [[-0.36, -1.03], [0.1, -1.05], [0.14, -0.5], [-0.4, -0.5]]);
    p.poly(near(look, 46, 0.76), [[-0.4, -0.58], [0.14, -0.58], [0.14, -0.5], [-0.4, -0.5]], 0.016);
    for (let j = 0; j < 3; j++) for (let i = 0; i < 4; i++) p.disc(look.pale, -0.29 + i * 0.12 + (j % 2) * 0.03, -0.95 + j * 0.13, 0.026);
    for (let i = 0; i < 6; i++) p.ball(cloths[1 % cloths.length], -0.36 + i * 0.095, -0.47, 0.024, undefined, 0, 0.012);
    // Trunk up, with a basket
    p.limb(skin, [[0.62, -0.72], [0.82, -0.56], [0.98, -0.72], [0.98, -1.0], [1.08, -1.14]], [0.13, 0.1, 0.085, 0.07, 0.06]);
    p.limb(look.pale, [[0.66, -0.58], [0.82, -0.44], [0.98, -0.46]], [0.05, 0.04, 0.012]);
    p.ball(skin, 0.5, -0.86, 0.28, 0.3);
    p.blob(deep(look, skin, 0.12), [[0.4, -1.08], [0.44, -0.76], [0.3, -0.46], [0.06, -0.56], [0.04, -0.92], [0.18, -1.1]]);
    p.poly(cloths[1 % cloths.length], [[0.4, -1.14], [0.72, -1.02], [0.6, -0.78]], 0.018);
    p.disc(near(look, 46, 0.8), 0.58, -0.98, 0.035);
    p.arc(look.ink, 0.03, 0.62, -0.84, 0.045, 0.1, Math.PI - 0.1);
    basket(p, kit, 1.1, -1.17, 0.24);
  }, 0, false, 0.026);
}

function cow(pen: Pen, kit: Kit, x: number, y: number, size: number) {
  const { look, cloths } = kit;
  const hide = lerpColor(look.pale, near(look, 30, 0.6), look.single ? 0.12 : 0.18);
  pen.at(x, y, size, (p) => {
    p.curve(look.ink, 0.03, [[-0.56, -0.68], [-0.68, -0.4], [-0.62, -0.18]]);
    p.disc(look.ink, -0.62, -0.13, 0.04, 0.07);
    for (const lx of [-0.34, 0.24]) p.limb(deep(look, hide, 0.2), [[lx, -0.4], [lx + 0.02, -0.03]], [0.075, 0.05]);
    p.blob(hide, [[-0.56, -0.7], [-0.2, -0.78], [0.1, -0.8], [0.24, -0.98], [0.4, -0.76], [0.42, -0.42], [0.1, -0.32], [-0.46, -0.36]]);
    for (const lx of [-0.46, 0.34]) {
      p.limb(hide, [[lx, -0.42], [lx, -0.03]], [0.085, 0.052]);
      p.box(look.ink, lx - 0.06, -0.05, 0.12, 0.05, 0.01, 0.01);
    }
    p.limb(hide, [[0.36, -0.66], [0.58, -0.82]], [0.17, 0.13]);
    p.limb(near(look, 30, 0.5), [[0.6, -1.02], [0.52, -1.24], [0.66, -1.36]], [0.05, 0.04, 0.012]);
    p.limb(near(look, 30, 0.5), [[0.7, -1.02], [0.8, -1.22], [0.72, -1.36]], [0.05, 0.04, 0.012]);
    p.blob(hide, [[0.5, -0.94], [0.66, -1.06], [0.82, -0.94], [1.0, -0.72], [0.9, -0.6], [0.68, -0.7]]);
    p.blob(deep(look, hide, 0.16), [[0.54, -0.98], [0.34, -0.96], [0.3, -0.84], [0.5, -0.84]]);
    p.ball(lerpColor(near(look, 8, 0.6), look.pale, 0.3), 0.94, -0.68, 0.07, 0.06);
    p.disc(look.ink, 0.72, -0.88, 0.026, 0.036);
    // A garland of flowers
    for (let i = 0; i < 9; i++) p.ball(i % 2 ? near(look, 34, 0.64) : cloths[i % cloths.length], ...polar(0.27, 0.5 + i * 0.3, 0.42, -0.78), 0.055, undefined, 0, 0.014);
  }, 0, false, 0.028);
}

function goat(pen: Pen, kit: Kit, x: number, y: number, size: number) {
  const { look } = kit;
  const wool = lerpColor(look.ink, look.pale, look.night ? 0.8 : 0.72);
  pen.at(x, y, size, (p) => {
    for (const s of [0, 0.12]) p.limb(s ? wool : deep(look, wool, 0.2), [[-0.22 + s, -0.36], [-0.28 + s, -0.18], [-0.2 + s, -0.02]], [0.09, 0.055, 0.04]);
    for (const s of [0.1, 0]) p.limb(s ? deep(look, wool, 0.2) : wool, [[0.12, -0.82], [0.34, -0.8 - s], [0.44, -0.94 - s]], [0.075, 0.05, 0.036]);
    p.limb(wool, [[-0.34, -0.46], [-0.46, -0.56]], [0.045, 0.02]);
    p.blob(wool, [[0.12, -1.02], [0.24, -0.84], [0.08, -0.5], [-0.1, -0.28], [-0.34, -0.34], [-0.26, -0.62], [-0.06, -0.9]]);
    for (const [px, py, r] of [[-0.14, -0.5, 0.09], [0.04, -0.72, 0.07]]) p.disc(near(look, 26, 0.36), px, py, r, r * 0.8);
    p.limb(wool, [[0.08, -0.9], [0.18, -1.14]], [0.12, 0.09]);
    for (const s of [0, 0.1]) p.limb(near(look, 34, 0.56), [[0.14 + s, -1.24], [0.0 + s, -1.42], [-0.14 + s, -1.36]], [0.045, 0.035, 0.012]);
    p.blob(wool, [[0.06, -1.24], [0.24, -1.3], [0.46, -1.2], [0.44, -1.08], [0.2, -1.04]]);
    p.poly(wool, [[0.38, -1.08], [0.32, -0.92], [0.28, -1.06]]);
    p.disc(look.ink, 0.26, -1.2, 0.024, 0.03);
    leaf(p, 0.44, -1.14, 0.28, 0.2, kit.greens[2], kit.greens[0]);
  }, 0, false, 0.028);
}

function peacock(pen: Pen, kit: Kit, x: number, y: number, size: number) {
  const { look, line } = kit;
  const blue = near(look, 215, 0.42);
  const teal = near(look, 165, 0.5);
  pen.at(x, y, size, (p) => {
    for (const [r, n, tone] of [[0.86, 13, teal], [0.62, 10, lerpColor(teal, look.pale, 0.3)], [0.4, 7, teal]] as const) for (let i = 0; i < n; i++) {
      const a = Math.PI * (1.0 + i / (n - 1));
      p.limb(tone, [[0, -0.3], polar(r * 0.6, a, 0, -0.3), polar(r, a, 0, -0.3)], [0.03, 0.07, 0.1]);
      const [ex, ey] = polar(r, a, 0, -0.3);
      p.disc(near(look, 46, 0.76), ex, ey, 0.066);
      p.disc(blue, ex, ey, 0.04);
    }
    for (const s of [-1, 1]) p.line(near(look, 34, 0.56), 0.035, [s * 0.07, -0.14], [s * 0.1, 0]);
    p.blob(blue, [[0, -0.86], [0.1, -0.74], [0.11, -0.52], [0.2, -0.28], [0, -0.08], [-0.2, -0.28], [-0.11, -0.52], [-0.1, -0.74]]);
    p.ball(blue, 0, -0.9, 0.12);
    p.facet(near(look, 38, 0.66), [-0.04, -0.89], [0.04, -0.89], [0, -0.78]);
    for (const s of [-1, 1]) p.arc(look.pale, 0.026, s * 0.055, -0.92, 0.03, Math.PI, TAU);
    for (const s of [-1, 0, 1]) {
      p.line(line, 0.018, [0, -1.0], [s * 0.08, -1.14]);
      p.disc(teal, s * 0.08, -1.15, 0.026);
    }
  }, 0, false, 0.024);
}

function squirrel(pen: Pen, kit: Kit, x: number, y: number, size: number, mirror: boolean) {
  const { look } = kit;
  const fur = near(look, 24, 0.48);
  pen.at(x, y, size, (p) => {
    p.limb(light(look, fur, 0.25), [[-0.2, -0.1], [-0.5, -0.24], [-0.46, -0.66], [-0.66, -0.9]], [0.08, 0.15, 0.17, 0.08]);
    p.blob(fur, [[0.06, -0.62], [0.18, -0.4], [0.16, -0.06], [-0.2, 0], [-0.28, -0.2], [-0.12, -0.46]]);
    for (const k of [0, 1]) p.curve(look.pale, 0.028, [[-0.02 - k * 0.09, -0.52 + k * 0.05], [-0.06 - k * 0.09, -0.3], [-0.12 - k * 0.07, -0.08]]);
    p.blob(fur, [[-0.02, -0.78], [0.14, -0.86], [0.32, -0.7], [0.12, -0.56], [-0.04, -0.62]]);
    p.ball(fur, 0.0, -0.86, 0.06);
    p.disc(look.ink, 0.17, -0.74, 0.025);
    mango(p, kit, 0.3, -0.5, 0.26, 0.2);
    p.limb(fur, [[0.08, -0.46], [0.24, -0.36]], [0.05, 0.035]);
    p.ball(fur, 0.08, -0.02, 0.13, 0.05);
  }, 0, mirror, 0.034);
}

// ── What people do under the trees. Every scene stands on y = 0 and is about 0.9 wide. ─────────

interface Stage {
  kit: Kit;
  /** Bottom of the crown over this place */
  bough: number;
  person: (pen: Pen, k: number, x: number, y: number, pose: Pose, change?: Partial<Wear>, extra?: Extras, size?: number, mirror?: boolean) => void;
}
interface Scene {
  people: boolean;
  draw: (pen: Pen, stage: Stage) => void;
}

const WALK: Pose = { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[-0.04, -1.1], [0.2, -0.6]], feet: [[-0.13, 0], [0.13, 0]], arms: [1, 1], mood: 'smile' };
const HOLD: Pose = { hip: [0, -0.45], neck: [-0.02, -0.77], hands: [[0.28, -0.66], [0.31, -0.6]], feet: [[-0.1, 0], [0.08, 0]], mood: 'laugh' };
const PULL: Pose = { hip: [-0.06, -0.43], neck: [-0.12, -0.74], hands: [[0.16, -0.72], [0.15, -0.88]], feet: [[-0.1, 0], [0.14, 0]], mood: 'smile' };
const SEAT: Pose = { hip: [0, -0.06], neck: [-0.02, -0.38], hands: [[0.22, -0.3], [0.2, -0.24]], feet: [[0.2, -0.02], [0.1, 0]], legs: [-1, -1], mood: 'smile' };

const SCENES: readonly Scene[] = [
  { people: true, draw: (pen, { kit, person }) => { // One basket on the head, one at the hip
    person(pen, 0, -0.2, 0, WALK, { legs: 'skirt', hat: 'veil' }, { head: (head) => basket(head, kit, 0, -1.05, 1.75) });
    person(pen, 1, 0.3, 0.02, WALK, { legs: 'trousers', hat: 'turban' }, { head: (head) => basket(head, kit, 0, -1.42, 1.65) });
  } },
  { people: false, draw: (pen, { kit }) => { // The monkey ladder
    const [n, size] = [3, 0.34];
    for (let i = 0; i < n; i++) monkey(pen, kit, (i % 2) * 0.03, -i * size * 0.83, size, i === n - 1 ? [[-0.22, -0.98], [0.2, -1.3]] : [[-0.2, -0.88], [0.2, -0.88]]);
    mango(pen, kit, 0.08, -2.0 * size * 0.83 - size * 1.36, 0.09, 0.3);
    monkey(pen, kit, 0.4, 0, size * 0.9, [[-0.3, -0.7], [0.05, -0.62]]);
    mango(pen, kit, 0.4, -0.2, 0.07);
  } },
  { people: true, draw: (pen, { kit, person }) => { // A cloth catches what falls
    const { look, line, cloths } = kit;
    person(pen, 0, -0.44, 0, HOLD, { legs: 'skirt', hat: 'veil' });
    person(pen, 1, 0.44, 0, HOLD, { hat: 'turban' }, {}, 0.6, true);
    const cloth = cloths[2 % cloths.length];
    const sheet = (c: Ctx) => {
      c.moveTo(-0.26, -0.4);
      c.quadraticCurveTo(0, -0.24, 0.26, -0.4);
      c.lineTo(0.22, -0.3);
      c.quadraticCurveTo(0, -0.08, -0.22, -0.3);
      c.closePath();
    };
    for (const [x, y, turn] of [[-0.06, -0.38, 1.4], [0.08, -0.36, 1.7]]) mango(pen, kit, x, y, 0.08, turn);
    pen.form(cloth, sheet);
    pen.clip(sheet, () => {
      for (let i = 0; i < 9; i++) pen.disc(look.pale, -0.24 + i * 0.06, -0.24 + Math.abs(i - 4) * -0.018, 0.013);
    });
    for (const [x, y, turn] of [[-0.02, -0.84, 0.4], [0.1, -0.64, -0.5]]) {
      mango(pen, kit, x, y, 0.085, turn);
      for (const k of [-0.03, 0.03]) pen.line(line, 0.01, [x + k, y - 0.14], [x + k, y - 0.06]);
    }
  } },
  { people: false, draw: (pen, { kit }) => elephant(pen, kit, -0.12, 0, 0.66) },
  { people: true, draw: (pen, { kit, person, bough }) => { // The swing
    const { look, line, wood, cloths } = kit;
    pen.at(0, 0, 1, (p) => {
      const seat = -0.26;
      for (const x of [-0.1, 0.12]) p.line(line, 0.026, [x * 0.8 - 0.1, bough - 0.12], [x + 0.06, seat]);
      p.box(wood, -0.1, seat - 0.02, 0.34, 0.04, 0.01);
      person(p, 0, 0.03, seat - 0.0, { hip: [0, -0.05], neck: [-0.08, -0.36], hands: [[-0.2, -0.56], [0.12, -0.6]], feet: [[0.4, -0.04], [0.42, 0.02]], mood: 'laugh' }, { legs: 'skirt', hat: 'veil' });
      for (const x of [-0.1, 0.12]) for (let i = 0; i < 7; i++) {
        const t = 0.08 + i * 0.12;
        p.ball(i % 2 ? look.pale : cloths[i % cloths.length], mix(x * 0.8 - 0.1, x + 0.06, t), mix(bough - 0.12, seat, t), 0.026, undefined, 0, 0.01);
      }
    });
  } },
  { people: false, draw: (pen, { kit }) => { // The peacock dances for a tortoise that carries a mango
    peacock(pen, kit, -0.12, 0, 0.56);
    pen.at(0.44, 0, 0.2, (p) => {
      const { look } = kit;
      const shell = near(look, 100, 0.42);
      for (const x of [-0.34, 0.4]) p.ball(lerpColor(shell, look.pale, 0.4), x, -0.08, 0.16, 0.12);
      p.limb(lerpColor(shell, look.pale, 0.4), [[-0.5, -0.24], [-0.86, -0.44]], [0.14, 0.17]);
      p.disc(look.ink, -0.92, -0.5, 0.035);
      p.form(shell, (c) => {
        c.moveTo(-0.7, -0.12);
        c.bezierCurveTo(-0.6, -0.98, 0.62, -0.98, 0.72, -0.12);
        c.closePath();
      });
      for (const x of [-0.3, 0.06, 0.4]) p.poly(lerpColor(shell, look.pale, 0.25), Array.from({ length: 6 }, (_, i): Dot => polar(0.16, (i / 6) * TAU, x, -0.4)), 0.03);
      mango(p, kit, 0.36, -1.06, 0.46, 1.4);
    }, 0, false, 0.05);
  } },
  { people: true, draw: (pen, { kit, person }) => { // The watchman sleeps, and a monkey helps itself
    const { look, line, wood, cloths, cane } = kit;
    pen.poly(cane, [[-0.42, -0.24], [0.42, -0.24], [0.46, -0.17], [-0.46, -0.17]], 0.014);
    for (const x of [-0.42, 0.42]) {
      pen.line(line, 0.05, [x, 0], [x, -0.24]);
      pen.line(wood, 0.03, [x, 0], [x, -0.24]);
    }
    for (let i = 0; i < 11; i++) pen.line(deep(look, cane, 0.4), 0.011, [-0.4 + i * 0.08, -0.235], [-0.38 + i * 0.08, -0.175]);
    person(pen, 0, 0.0, -0.2, { hip: [0.06, -0.09], neck: [-0.26, -0.1], hands: [[-0.06, -0.16], [0, -0.2]], feet: [[0.5, -0.07], [0.5, -0.12]], nod: 0.12, mood: 'sleep' }, { hat: 'turban', legs: 'trousers', style: 6 });
    pen.limb(cloths[1 % cloths.length], [[-0.36, -0.27], [-0.2, -0.28]], [0.045, 0.04]);
    basket(pen, kit, 0.12, 0.05, 0.17);
    monkey(pen, kit, 0.46, 0.06, 0.32, [[-0.42, -0.56], [0.1, -0.6]]);
    // A dog under the bed dreams too
    pen.blob(near(look, 30, 0.6), [[-0.34, 0.02], [-0.3, -0.09], [-0.14, -0.1], [-0.03, -0.03], [-0.06, 0.03]], 0.012);
    pen.ball(near(look, 30, 0.6), -0.32, -0.03, 0.05, 0.04, 0, 0.012);
    pen.arc(look.ink, 0.009, -0.34, -0.04, 0.014, 0.1, Math.PI - 0.1);
  } },
  { people: false, draw: (pen, { kit }) => { // A cow wears a garland
    cow(pen, kit, -0.08, 0, 0.62);
    mango(pen, kit, 0.6, -0.13, 0.1, 0.3);
  } },
  { people: true, draw: (pen, { kit, person }) => { // A painter paints the tree
    const { look, line, wood } = kit;
    person(pen, 0, -0.16, 0, { ...SEAT, hands: [[0.2, -0.24], [0.33, -0.44]] }, { hat: 'turban', style: 6, legs: 'trousers' }, { held: [null, (hand) => hand.line(line, 0.03, [-0.03, 0.03], [0.09, -0.08])] });
    for (const x of [0.16, 0.44]) pen.line(line, 0.03, [0.3 + (x - 0.3) * 0.5, -0.4], [x, 0]);
    pen.at(0.3, -0.33, 1, (p) => {
      p.box(wood, -0.18, -0.2, 0.36, 0.38, 0.01);
      p.box(look.pale, -0.15, -0.17, 0.3, 0.32, 0, 0.01);
      p.line(near(look, 26, 0.4), 0.03, [0, 0.12], [0, -0.02]);
      for (let i = 0; i < 9; i++) leaf(p, 0, -0.05, 0.1, (i / 9) * TAU, kit.greens[i % 2 ? 1 : 2], kit.greens[0]);
      p.disc(kit.blush, 0.03, -0.02, 0.018);
    }, 0.08);
    for (const [x, i] of [[-0.44, 0], [-0.36, 1]]) pen.ball(kit.cloths[i], x, -0.03, 0.036, 0.03, 0, 0.012);
  } },
  { people: false, draw: (pen, { kit }) => { // Squirrels, and ants who carry one mango together
    squirrel(pen, kit, -0.24, 0, 0.36, false);
    squirrel(pen, kit, 0.4, 0, 0.3, true);
    const { look } = kit;
    const black = lerpColor(look.ink, look.pale, look.night ? 0.7 : 0.08);
    for (let i = 0; i < 4; i++) {
      const x = -0.05 + i * 0.075;
      for (const s of [-0.02, 0, 0.02]) pen.line(black, 0.009, [x, 0.02], [x + s * 1.4, 0.055]);
      for (const [dx, r] of [[-0.024, 0.017], [0, 0.011], [0.022, 0.014]]) pen.disc(black, x + dx, 0.018, r, r * 0.8);
    }
    mango(pen, kit, 0.15, -0.05, 0.13, Math.PI / 2);
  } },
  { people: true, draw: (pen, { kit, person }) => { // Tasting
    person(pen, 0, -0.24, 0, { ...SEAT, hands: [[0.1, -0.44], [0.12, -0.42]], mood: 'laugh' }, { child: true, legs: 'shorts', hat: 'none', style: 4 }, { held: [null, (hand) => mango(hand, kit, 0.02, -0.08, 0.13, 0.4)] }, 0.56);
    person(pen, 1, 0.38, 0, { ...SEAT, mood: 'smile' }, { legs: 'skirt', hat: 'veil', hair: lerpColor(kit.look.ink, kit.look.pale, 0.75), build: 1.25 }, { held: [null, (hand) => {
      hand.line(kit.wood, 0.03, [0, 0.04], [0, -0.1]);
      hand.ball(kit.cloths[0], 0, -0.2, 0.12, 0.13, 0, 0.018);
      for (const a of [-2.2, -1.57, -0.95]) hand.line(kit.look.pale, 0.014, [0, -0.1], polar(0.2, a, 0, -0.12));
    }] }, 0.6, true);
    basket(pen, kit, 0.06, 0.03, 0.15);
  } },
  { people: false, draw: (pen, { kit }) => { // A goat has found the lower leaves
    goat(pen, kit, 0.0, 0, 0.62);
    for (const [x, y, t] of [[-0.42, -0.06, 1.3], [0.36, -0.08, 1.7]]) mango(pen, kit, x, y, 0.08, t);
  } },
  { people: true, draw: (pen, { kit, person, bough }) => { // A basket comes down on a rope
    const { line } = kit;
    pen.line(line, 0.024, [0.16, bough - 0.1], [0.16, -0.72]);
    pen.line(kit.cane, 0.012, [0.16, bough - 0.1], [0.16, -0.72]);
    pen.curve(line, 0.018, [[0.16, bough - 0.08], [-0.02, -0.8], [-0.16, -0.5]]);
    for (const s of [-1, 1]) pen.line(line, 0.014, [0.16, -0.74], [0.16 + s * 0.14, -0.57]);
    basket(pen, kit, 0.16, -0.44, 0.19);
    person(pen, 0, -0.28, 0, PULL, { hat: 'turban' });
    basket(pen, kit, 0.42, 0.02, 0.16);
  } },
];

/** Block prints for the long cloths */
function print(pen: Pen, kind: number, w: number, h: number, mark: string, second: string) {
  for (let j = 0; j * 0.085 < h; j++) for (let i = 0; i * 0.085 < w; i++) {
    const [x, y] = [(i + 0.5 + (j % 2) * 0.5) * 0.085, (j + 0.5) * 0.085];
    if (kind === 0) for (let k = 0; k < 4; k++) pen.disc(mark, ...polar(0.017, (k / 4) * TAU, x, y), 0.012);
    else if (kind === 1) pen.facet(mark, [x - 0.026, y], [x, y - 0.034], [x + 0.026, y], [x, y + 0.034]);
    else if (kind === 2) pen.arc(mark, 0.012, x, y + 0.012, 0.026, Math.PI, TAU);
    else pen.disc(mark, x, y, 0.017);
  }
  pen.flat(second, 0, h - 0.075, w, 0.034);
  pen.flat(mark, 0, h - 0.03, w, 0.014);
}

// scheme-mode: semantic — bg tints the ground, foregrounds for leaves, fruit, cloth and borders
export const mangoOrchardLadders: PatternGenerator = {
  name: 'mango-orchard-ladders',
  displayName: 'Mango Orchard Ladders',
  description:
    'An orchard like a painted miniature: round mango trees with leaves in ordered layers, pickers in printed cloth on ladders, parrots, a swing, an elephant that helps and monkeys who build a ladder of their own.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const treeSize = getParam(options, paramDefs, 'treeSize');
    const harvest = getParam(options, paramDefs, 'harvest');
    const pickers = getParam(options, paramDefs, 'pickers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.29, 58);
    const [slideX, slideY, firstScene, firstTree, firstHue, sceneStep] = rolls(forkRand(rand), 6);
    const cellAt = forkPlaces(rand);
    const fruitAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.015);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.36, 2.36];
    const [offX, offY] = [(slideX - 0.5) * across, 0.74 + (slideY - 0.5) * 0.5];
    const colors = look.brights;
    const line = lerpColor(ink, colors[0], 0.05);
    const cloths = colors.map((color, i) => toned(look, color, single ? [0.4, 0.66, 0.26][i % 3] : night ? 0.58 : 0.46));
    const leafy = single ? colors[0] : near(look, 130, 0.5);
    const kit: Kit = {
      look,
      line,
      greens: [toned(look, leafy, night ? 0.3 : 0.24), toned(look, leafy, night ? 0.42 : 0.36), toned(look, leafy, night ? 0.56 : 0.5)],
      ripe: single ? pale : near(look, 44, 0.78),
      blush: single ? toned(look, colors[0], 0.5) : near(look, 4, 0.5),
      wood: near(look, 26, night ? 0.46 : 0.38),
      cane: near(look, 40, 0.68),
      cloths,
    };
    const stride = pick([1, 2, 3, 4, 5, 6], sceneStep);
    const reach = halfX + 0.1;

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const top = ground + 0.42 - down;
      const hue = colors[wrap(row + Math.floor(firstHue * 7), colors.length)];
      const field = night ? toned(look, lerpColor(bg, hue, 0.45), 0.16) : lerpColor(bg, hue, single ? 0.1 : 0.32);
      const sprig = night ? toned(look, lerpColor(bg, hue, 0.6), 0.3) : lerpColor(bg, hue, single ? 0.34 : 0.62);
      const lawn = night ? toned(look, leafy, 0.24) : lerpColor(bg, leafy, single ? 0.34 : 0.55);
      pen.flat(field, -reach, top, reach * 2, down);
      // Small sprigs in order, as on printed cloth
      for (let j = 0; j < 7; j++) for (let i = Math.floor((-halfX - shift) / 0.3) - 1; i * 0.3 + shift < halfX + 0.2; i++) {
        const [x, y] = [shift + (i + (j % 2) * 0.5) * 0.3, top + 0.2 + j * 0.245];
        for (const a of [-2.3, -1.57, -0.84]) pen.disc(sprig, ...polar(0.036, a, x, y), 0.022);
        pen.line(sprig, 0.012, [x, y - 0.01], [x, y + 0.055]);
      }
      // The lawn, with flowers
      pen.form(lawn, (c) => {
        c.moveTo(-reach, ground + 0.2);
        const first = Math.floor((-halfX - shift) / 0.59) - 1;
        c.lineTo(shift + first * 0.59, ground - 0.07);
        for (let i = first; i * 0.59 + shift < reach; i++) c.quadraticCurveTo(shift + (i + 0.5) * 0.59, ground - 0.17, shift + (i + 1) * 0.59, ground - 0.07);
        c.lineTo(reach, ground + 0.2);
        c.closePath();
      }, 0.011, line);

      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      const cells = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        const [size, tilt, kindRoll, bird, cloth, there, there2, there3] = rolls(cellAt(row, col), 8);
        const serial = col + row * 3;
        const r = 0.7 * treeSize * (0.94 + size * 0.12);
        return { col, serial, x: shift + col * across, r, y: ground - 0.66 - r * 0.92, tilt, kind: wrap(serial + Math.floor(firstTree * 3) + (kindRoll < 0.2 ? 1 : 0), 3), bird, cloth, there: [there, there2, there3].map((roll) => roll < pickers), side: wrap(col + row, 2) ? 1 : -1 };
      }).filter(({ x }) => Math.abs(x) < halfX + across * 0.75);

      const dressed = (at: number, col: number, k: number, serial: number): Wear => ({
        ...wearOf(look, wearAt(at, col, k), field, cloths),
        cloth: 1 + wrap(serial + k, 4),
        hat: (['turban', 'veil', 'scarf', 'none'] as const)[wrap(serial + k, 4)],
      });

      // Long printed cloths in the wind, from tree to tree
      cells.forEach(({ x, y, r, cloth, serial }) => {
        const [x0, x1, y0] = [x + r * 0.7, x + across - 0.7 * 0.7, y + r * 0.42];
        pen.curve(line, 0.013, [[x0, y0], [(x0 + x1) / 2, y0 + 0.08], [x1, y0]]);
        const wide = Math.max(0.3, Math.min(0.62, x1 - x0 - 0.16));
        const left = (x0 + x1) / 2 - wide / 2;
        const high = 0.46 + cloth * 0.12;
        const tone = cloths[wrap(serial, cloths.length)];
        const wave = (px: number, py: number): Dot => [left + px * wide + py * 0.1, y0 + 0.07 + py * high + Math.sin(px * 7 + py * 2) * 0.026 * py];
        const sheet = (c: Ctx) => {
          c.moveTo(...wave(0, 0));
          for (let i = 1; i <= 8; i++) c.lineTo(...wave(i / 8, 0));
          for (let i = 1; i <= 5; i++) c.lineTo(...wave(1, i / 5));
          for (let i = 7; i >= 0; i--) c.lineTo(...wave(i / 8, 1));
          for (let i = 4; i > 0; i--) c.lineTo(...wave(0, i / 5));
          c.closePath();
        };
        pen.form(tone, sheet, 0.013);
        pen.clip(sheet, () => {
          pen.ctx.translate(left, y0 + 0.05);
          print(pen, wrap(serial, 4), wide + 0.12, high + 0.06, distinct(tone, [pale, ink], 90), distinct(tone, [kit.ripe, pale, ink], 80));
          for (const k of [0.28, 0.62]) pen.curve(withAlpha(ink, 0.22), 0.026, [[wide * k, 0], [wide * k + 0.05, high * 0.5], [wide * k + 0.1, high + 0.1]]);
        });
      });

      for (const { col, serial, x, r, y, tilt, kind, bird, there, side } of cells) {
        // Trunk and boughs
        const lean = (tilt - 0.5) * 0.14;
        const bark = kit.wood;
        for (const s of [-1, 1]) pen.limb(bark, [[x + lean * 0.4, ground - 0.42], [x + s * 0.16, ground - 0.62], [x + s * r * 0.5, y + r * 0.4]], [0.075, 0.055, 0.035]);
        pen.limb(bark, [[x - lean, ground + 0.02], [x + lean * 0.6, ground - 0.4], [x, y + r * 0.3]], [0.13, 0.085, 0.07]);
        for (const s of [-1, 1]) pen.limb(bark, [[x - lean, ground - 0.1], [x - lean + s * 0.17, ground + 0.02]], [0.07, 0.025]);
        for (const k of [0, 1, 2, 3]) pen.curve(deep(look, bark, 0.4), 0.012, [[x - 0.05 + (k % 2) * 0.06, ground - 0.1 - k * 0.11], [x - 0.03 + (k % 2) * 0.06, ground - 0.15 - k * 0.11], [x - 0.05 + (k % 2) * 0.06, ground - 0.2 - k * 0.11]]);
        crown(pen, kit, x, y, r, kind);
        // Fruit
        const fruits = fruitAt(row, col);
        for (let i = 0; i < 13; i++) {
          const [roll, wobble, count] = rolls(fruits, 3);
          const [fx, fy] = i < 8 ? polar(r * 0.72, (i / 8) * TAU + 0.3 + wobble * 0.3, x, y) : polar(r * 0.36, ((i - 8) / 5) * TAU + wobble * 0.4, x, y);
          if (roll < harvest) bunch(pen, kit, fx, fy - 0.03, 0.105, 1 + Math.floor(count * 3));
        }
        parrot(pen, kit, x + (bird - 0.5) * r * 0.9, y - r * 1.02, 0.19, bird < 0.5);
        if (bird > 0.35) parrot(pen, kit, x - side * r * 0.52, y + r * 0.2, 0.17, side > 0);
        if (bird < 0.6) parrot(pen, kit, x + side * (r + 0.24), y - r * 0.84, 0.19, side > 0, true);

        // The ladder
        const foot: Dot = [x + side * 0.62, ground + 0.05];
        const head: Dot = [x + side * 0.26, y + r * 0.1];
        for (const s of [-1, 1]) {
          pen.line(line, 0.05, [foot[0] + s * 0.085, foot[1]], [head[0] + s * 0.06, head[1]]);
          pen.line(kit.cane, 0.03, [foot[0] + s * 0.085, foot[1]], [head[0] + s * 0.06, head[1]]);
        }
        for (let i = 1; i < 10; i++) {
          const [rx, ry] = between(foot, head, i / 10);
          pen.line(line, 0.032, [rx - 0.085, ry], [rx + 0.085, ry]);
          pen.line(kit.cane, 0.016, [rx - 0.08, ry], [rx + 0.08, ry]);
        }
        if (there[0]) {
          const [px, py] = between(foot, head, 0.36);
          pen.at(px + side * 0.05, py, 0.6, (climber) => drawPerson(climber, { ...dressed(row, col, 0, serial), legs: wrap(serial, 2) ? 'trousers' : 'skirt' }, { hip: [0, -0.42], neck: [0.06, -0.73], hands: [[0.22, -0.6], [0.22, -1.03]], feet: [[0.05, -0.12], [-0.01, 0]], mood: 'smile' }, { held: [null, (hand) => mango(hand, kit, 0.02, -0.02, 0.15, Math.PI - 0.3)] }), 0, side > 0, 0.028);
          const [hx, hy] = between(foot, head, 0.66);
          pen.line(line, 0.016, [hx + side * 0.06, hy], [hx + side * 0.15, hy + 0.02], [hx + side * 0.15, hy + 0.1]);
          basket(pen, kit, hx + side * 0.15, hy + 0.2, 0.12);
        } else basket(pen, kit, foot[0] - side * 0.2, ground + 0.08, 0.18);

      }
      // One scene beside each trunk, and one more where two ladders face each other
      for (const { col, serial, x, r, y, there, side } of cells) {
        const at = (serial * 2 + (side > 0 ? 0 : 1)) * stride + Math.floor(firstScene * SCENES.length);
        const places: [number, number, number][] = [[x - side * 0.66, 0.04, 1]];
        if (side > 0) places.push([x + across / 2, 0.09, 2]);
        places.forEach(([sx, sy, k], i) => {
          const scene = SCENES[wrap(at + i * 2 * stride, SCENES.length)];
          const stage: Stage = {
            kit,
            bough: i ? -1.12 : y + r * 0.8 - ground,
            person: (p, n, px, py, pose, change = {}, extra = {}, size = 0.6, mirror = false) => p.at(px, py, size, (q) => drawPerson(q, { ...dressed(row, col, k * 3 + n, serial), ...change }, pose, extra), 0, mirror, 0.028),
          };
          pen.at(sx, ground + sy, 1, (spot) => {
            if (!scene.people || there[k]) scene.draw(spot, stage);
            else for (const dx of [-0.26, 0.0, 0.26]) basket(spot, kit, dx, dx ? 0 : 0.05, 0.17);
          }, 0, i === 0 ? side < 0 : wrap(serial, 2) === 1);
        });
      }
      for (let i = Math.floor((-halfX - shift) / 0.34) - 1; i * 0.34 + shift < halfX + 0.2; i++) {
        const [x, y] = [shift + i * 0.34, ground + 0.15];
        for (const a of [-2.4, -1.57, -0.74]) leaf(pen, x, y + 0.03, 0.12, a, kit.greens[2], kit.greens[1]);
        if (i % 2) for (let k = 0; k < 5; k++) pen.disc(cloths[wrap(i, cloths.length)], ...polar(0.03, (k / 5) * TAU, x, y - 0.1), 0.023);
      }
      // A border of flowers, as round a page
      const band = cloths[wrap(row + 1 + Math.floor(firstHue * 7), cloths.length)];
      const dark = night ? toned(look, lerpColor(bg, band, 0.5), 0.1) : toned(look, band, 0.24);
      const high = 0.24;
      pen.form(dark, (c) => c.rect(-reach - 0.1, ground + 0.18, reach * 2 + 0.2, high), 0.012, line);
      for (const dy of [0.205, 0.395]) pen.flat(kit.ripe, -reach, ground + dy - 0.007, reach * 2, 0.014);
      const mid = ground + 0.3;
      for (let i = Math.floor((-halfX - shift) / 0.38) - 1; i * 0.38 + shift < halfX + 0.3; i++) {
        const x = shift + i * 0.38;
        const flip = wrap(i, 2) ? 1 : -1;
        pen.curve(kit.greens[2], 0.014, [[x, mid], [x + 0.095, mid - 0.045 * flip], [x + 0.19, mid], [x + 0.285, mid + 0.045 * flip], [x + 0.38, mid]]);
        for (const s of [-1, 1]) leaf(pen, x + 0.19, mid, 0.1, s > 0 ? 0.6 * flip : Math.PI + 0.6 * flip, kit.greens[2], kit.greens[1], 0.24);
        const tone = wrap(i, 3) === 0 ? pale : wrap(i, 3) === 1 ? kit.ripe : light(look, cloths[wrap(row, cloths.length)], 0.3);
        for (let k = 0; k < 6; k++) pen.ball(tone, ...polar(0.043, (k / 6) * TAU, x, mid), 0.03, undefined, 0, 0.008);
        pen.disc(kit.blush, x, mid, 0.023);
      }
    }
    ctx.restore();
  },
};
