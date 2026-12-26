import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sandwichSize', label: 'Sandwich Size', min: 0.75, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'fillings', label: 'Fillings', min: 0.5, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'visitors', label: 'Visitors', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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
  /** An animal in clothes: it gets this head */
  beast?: Beast;
  coat?: Coat;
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
  const size = wear.beast ? 0.135 : wear.child ? 0.128 : 0.106;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    if (wear.beast && wear.coat) drawBeast(head, wear.beast, wear.coat, face, mood);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

/** A shuffled copy. Give it a stream of its own. */
function shuffled<T>(list: readonly T[], rand: Rand): T[] {
  const result = [...list];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

// ── Animals ─────────

type Beast = 'mouse' | 'cat' | 'dog' | 'bear' | 'rabbit' | 'frog' | 'pig' | 'fox' | 'duck' | 'penguin';

interface Coat {
  fur: string;
  belly: string;
  mark: string;
}

/** Natural colours for an animal, as near as the palette allows */
function coatOf(look: Look, beast: Beast, roll: number): Coat {
  const { ink, pale } = look;
  const hues: Record<Beast, readonly (readonly [number, number])[]> = {
    mouse: [[230, 0.62], [30, 0.6]],
    cat: [[32, 0.66], [230, 0.4], [40, 0.9]],
    dog: [[30, 0.55], [40, 0.86], [20, 0.36]],
    bear: [[24, 0.42], [30, 0.55]],
    rabbit: [[40, 0.92], [28, 0.7]],
    frog: [[120, 0.56], [90, 0.66]],
    pig: [[350, 0.76], [10, 0.8]],
    fox: [[18, 0.56], [24, 0.6]],
    duck: [[46, 0.84], [42, 0.92]],
    penguin: [[225, 0.16], [215, 0.24]],
  };
  const fur = near(look, ...pick(hues[beast], roll));
  return { fur, belly: lerpColor(fur, pale, beast === 'penguin' ? 0.94 : 0.72), mark: lerpColor(fur, ink, 0.42) };
}

/** The head of an animal with a radius of one. It looks to us, or a little to one side. */
function drawBeast(pen: Pen, beast: Beast, { fur, belly, mark }: Coat, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => drawBeast(other, beast, { fur, belly, mark }, 1, mood), 0, true);
    return;
  }
  const { look } = pen;
  const dx = face * 0.22;
  const pink = lerpColor(near(look, 355, 0.6), look.pale, 0.2);
  const bill = near(look, 32, 0.66);
  const eyes = (x: number, y: number, r = 0.12, base = fur) => {
    const feature = distinct(base, [look.ink, look.pale], 90);
    for (const side of [-1, 1]) {
      if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(feature, 0.1, dx + side * x, y, r * 1.25, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
      else pen.disc(feature, dx + side * x, y, r, r * 1.25);
    }
  };
  const snout = (y: number, rx: number, ry: number, nose: string, base = belly) => {
    pen.disc(base, dx * 1.7, y, rx, ry);
    pen.disc(nose, dx * 2, y - ry * 0.5, rx * 0.36, ry * 0.34);
    const feature = distinct(base, [look.ink, look.pale], 90);
    if (mood === 'open') pen.disc(feature, dx * 1.9, y + ry * 0.42, 0.13, 0.17);
    else for (const side of [-1, 1]) pen.arc(feature, 0.08, dx * 1.9 + side * 0.15, y + ry * 0.1, 0.15, 0.1, Math.PI - 0.1);
  };
  if (beast === 'mouse') {
    for (const side of [-1, 1]) {
      pen.ball(fur, side * 0.86 - dx, -0.72, 0.6);
      pen.disc(pink, side * 0.86 - dx, -0.7, 0.38);
    }
    pen.blob(fur, [[0, -0.94], [0.86, -0.5], [0.92, 0.2], [0.5, 0.78], [dx * 2, 0.98], [-0.5, 0.78], [-0.92, 0.2], [-0.86, -0.5]]);
    eyes(0.38, -0.1);
    snout(0.46, 0.4, 0.32, pink);
  } else if (beast === 'cat' || beast === 'fox') {
    for (const side of [-1, 1]) {
      pen.poly(fur, [[side * 0.95, 0], [side * 0.92, -1.42], [side * 0.18, -0.8]]);
      pen.facet(beast === 'fox' ? mark : pink, [side * 0.82, -0.6], [side * 0.8, -1.12], [side * 0.42, -0.8]);
    }
    if (beast === 'fox') {
      pen.blob(fur, [[0, -0.92], [0.8, -0.6], [1.12, 0.12], [0.5, 0.62], [dx * 2, 1.02], [-0.5, 0.62], [-1.12, 0.12], [-0.8, -0.6]]);
      for (const side of [-1, 1]) pen.facet(belly, [side * 1.02, 0.14], [dx * 2, 0.96], [dx, 0.24]);
    } else {
      pen.ball(fur, 0, 0, 1.05, 0.93);
      for (const x of [-0.24, 0, 0.24]) pen.line(mark, 0.11, [x + dx * 0.5, -0.84], [x * 0.8 + dx * 0.6, -0.5]);
    }
    eyes(0.42, -0.08);
    if (beast === 'cat') {
      snout(0.38, 0.4, 0.27, pink);
      for (const side of [-1, 1]) for (const k of [0, 1]) pen.line(mark, 0.045, [side * 0.55 + dx, 0.34 + k * 0.14], [side * 1.25 + dx, 0.24 + k * 0.28]);
    } else pen.disc(look.ink, dx * 2, 0.86, 0.17, 0.13);
  } else if (beast === 'dog') {
    pen.ball(fur, 0, 0, 0.94, 0.98);
    pen.disc(belly, dx * 1.2, -0.42, 0.2, 0.5);
    eyes(0.4, -0.12);
    snout(0.42, 0.5, 0.4, look.ink);
    for (const side of [-1, 1]) pen.blob(mark, [[side * 0.55, -0.92], [side * 1.12, -0.7], [side * 1.3, 0.2], [side * 1.05, 0.62], [side * 0.8, 0.1]]);
  } else if (beast === 'bear') {
    for (const side of [-1, 1]) {
      pen.ball(fur, side * 0.74, -0.74, 0.36);
      pen.disc(belly, side * 0.74, -0.72, 0.19);
    }
    pen.ball(fur, 0, 0, 1.02, 0.96);
    eyes(0.4, -0.14);
    snout(0.34, 0.44, 0.35, look.ink);
  } else if (beast === 'rabbit') {
    for (const side of [-1, 1]) {
      pen.ball(fur, side * 0.42 - dx, -1.5, 0.29, 0.86, side * 0.16);
      pen.disc(pink, side * 0.42 - dx, -1.46, 0.13, 0.6, side * 0.16);
    }
    pen.ball(fur, 0, 0, 0.94, 0.92);
    eyes(0.4, -0.1);
    snout(0.38, 0.38, 0.28, pink);
  } else if (beast === 'frog') {
    for (const side of [-1, 1]) pen.ball(fur, side * 0.56 + dx * 0.6, -0.68, 0.4);
    pen.ball(fur, 0, 0.06, 1.12, 0.84);
    pen.disc(belly, dx, 0.52, 0.76, 0.32);
    const feature = distinct(fur, [look.ink, look.pale], 90);
    for (const side of [-1, 1]) {
      const x = side * 0.56 + dx;
      if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(feature, 0.1, x, -0.68, 0.18, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
      else pen.disc(feature, x, -0.7, 0.15, 0.18);
    }
    if (mood === 'open') pen.disc(feature, dx, 0.3, 0.2, 0.17);
    else pen.arc(feature, 0.1, dx, -0.12, 0.6, 0.18 * Math.PI, 0.82 * Math.PI);
  } else if (beast === 'pig') {
    for (const side of [-1, 1]) pen.poly(fur, [[side * 0.94, -0.3], [side * 1, -1.14], [side * 0.26, -0.84]]);
    pen.ball(fur, 0, 0, 1.03, 0.94);
    eyes(0.46, -0.16);
    pen.ball(lerpColor(fur, mark, 0.3), dx * 1.8, 0.28, 0.4, 0.29);
    for (const side of [-1, 1]) pen.disc(mark, dx * 1.8 + side * 0.15, 0.28, 0.07, 0.1);
    pen.arc(mark, 0.08, dx * 1.8, 0.5, 0.24, 0.2 * Math.PI, 0.8 * Math.PI);
  } else if (beast === 'duck') {
    pen.ball(fur, 0, 0, 0.92, 0.95);
    pen.curve(fur, 0.14, [[0, -0.9], [-0.1, -1.24], [-0.36, -1.3]]);
    eyes(0.4, -0.18);
    pen.ball(bill, dx * 2, 0.3, 0.5, 0.24);
    pen.arc(lerpColor(bill, look.ink, 0.5), 0.07, dx * 2, 0.08, 0.42, 0.22 * Math.PI, 0.78 * Math.PI);
  } else {
    pen.ball(fur, 0, 0, 0.96, 0.98);
    for (const side of [-1, 1]) pen.disc(belly, dx + side * 0.34, 0.1, 0.42, 0.56);
    eyes(0.36, -0.02, 0.12, belly);
    pen.poly(bill, [[dx * 1.6 - 0.24, 0.24], [dx * 1.6 + 0.24, 0.24], [dx * 2.4, 0.66]], 0.05);
  }
}

// ── Sandwiches ─────────

type Filling = 'ham' | 'cheese' | 'salad' | 'tomato' | 'cucumber' | 'egg' | 'mayo' | 'salami' | 'onion' | 'fruit' | 'avocado' | 'jam';

interface Recipe {
  bread: 'white' | 'brown' | 'black' | 'toast' | 'beet' | 'herb';
  layers: readonly Filling[];
}

const RECIPES: readonly Recipe[] = [
  { bread: 'white', layers: ['salad', 'ham', 'cheese'] },
  { bread: 'brown', layers: ['cheese', 'tomato', 'salad'] },
  { bread: 'toast', layers: ['egg', 'salad', 'mayo'] },
  { bread: 'black', layers: ['cucumber', 'mayo', 'salami'] },
  { bread: 'white', layers: ['fruit'] },
  { bread: 'herb', layers: ['tomato', 'mayo', 'avocado'] },
  { bread: 'toast', layers: ['cheese', 'ham', 'cheese'] },
  { bread: 'brown', layers: ['salami', 'onion', 'salad'] },
  { bread: 'beet', layers: ['avocado', 'egg', 'salad'] },
  { bread: 'white', layers: ['jam', 'mayo', 'jam'] },
  { bread: 'black', layers: ['egg', 'tomato', 'cheese'] },
  { bread: 'herb', layers: ['ham', 'cucumber', 'cheese'] },
];

interface Kitchen {
  look: Look;
  food: Record<Filling, string>;
  bread: Record<Recipe['bread'], string>;
  crust: string;
  line: string;
}

/** The slope goes away from us in this direction. The fillings lie one behind the other along it. */
const DEPTH: Dot = [0.4, -0.13];

/** One filling on a cut side, from `t0` to `t1` along the depth; `at(s, t)` is a place on that side */
function filling(pen: Pen, { look, food, line }: Kitchen, kind: Filling, at: (s: number, t: number, out?: number) => Dot, t0: number, t1: number, length: number, seed: number) {
  const color = food[kind];
  const mid = (t0 + t1) / 2;
  const half = (t1 - t0) / 2;
  const n = Math.max(2, Math.round(length / (kind === 'salad' ? 0.15 : kind === 'ham' ? 0.32 : 0.4))) * 2;
  const edge = (out: (i: number) => number, wave: number): Dot[] => {
    const front = Array.from({ length: n + 1 }, (_, i) => at(i / n, t0 - (i % 2 ? wave : 0), out(i)));
    const back = Array.from({ length: n + 1 }, (_, i) => at(1 - i / n, t1 + (i % 2 ? wave : 0), out(n - i)));
    return [...front, ...back];
  };
  if (kind === 'salad') {
    pen.blob(color, edge((i) => (i % 2 ? 0.06 : 0.015), 0.035));
    if (pen.pixel > 70) for (let i = 1; i < n; i += 2) pen.line(light(look, color, 0.45), 0.008, at(i / n, t0, 0.03), at((i + 0.5) / n, t1, 0.02));
  } else if (kind === 'ham') {
    pen.blob(color, edge((i) => (i % 2 ? 0.035 : 0), 0.02));
    pen.curve(light(look, color, 0.5), 0.014, Array.from({ length: n + 1 }, (_, i) => at(i / n, mid + (i % 2 ? half * 0.4 : -half * 0.4), 0.012)));
  } else if (kind === 'cheese') {
    pen.poly(color, [at(0, t0), at(0.45, t0, 0.02), at(1, t0), at(1, t1), at(0, t1)]);
    for (let i = 0; i < n; i++) pen.disc(deep(look, color, 0.26), ...at((i + 0.3 + ((i * seed) % 3) * 0.16) / n, mid + ((i + seed) % 2 ? 0.25 : -0.25) * half, 0.006), 0.026 + ((i + seed) % 3) * 0.008, 0.022);
  } else if (kind === 'mayo' || kind === 'jam') {
    pen.blob(color, edge((i) => (i % 2 ? 0.045 + ((i * 7) % 3) * 0.012 : 0.01), 0.01));
  } else if (kind === 'fruit') {
    pen.poly(color, [at(0, t0), at(1, t0), at(1, t1), at(0, t1)]);
    const tones = [food.tomato, food.avocado, food.egg, food.jam];
    for (let i = 0; i < n; i++) {
      const [x, y] = at((i + 0.5) / n, mid, 0.01);
      pen.ball(tones[(i + seed) % 4], x, y, 0.078, 0.07, 0.4, 0.01);
      pen.disc(light(look, tones[(i + seed) % 4], 0.55), x, y, 0.03, 0.026);
    }
  } else {
    // Slices that stick out a little, one beside the other
    pen.poly(deep(look, color, 0.24), [at(0, t0), at(1, t0), at(1, t1), at(0, t1)]);
    for (let i = 0; i < n; i++) {
      const [x, y] = at((i + 0.5) / n, mid, 0.022);
      const [rx, ry] = [(length / n) * 0.5, half * 0.3 + 0.03];
      const lean = Math.atan2(at(1, 0)[1] - at(0, 0)[1], at(1, 0)[0] - at(0, 0)[0]);
      pen.ball(color, x, y, rx, ry, lean, 0.01);
      if (kind === 'egg') pen.disc(food.cheese, x, y, rx * 0.5, ry * 0.6, lean);
      else if (kind === 'onion') pen.stroke(light(look, color, 0.6), 0.01, (c) => c.ellipse(x, y, rx * 0.6, ry * 0.55, lean, 0, TAU));
      else for (const k of [-0.5, 0, 0.5]) pen.disc(kind === 'salami' ? look.pale : kind === 'avocado' ? deep(look, color, 0.4) : light(look, color, 0.6), x + Math.cos(lean) * rx * k, y + Math.sin(lean) * rx * k, rx * 0.12, ry * 0.26, lean);
    }
  }
  void line;
}

/** Half a sandwich that stands on edge. `corners` run clockwise, and `cut` is the edge without a crust. */
function wedge(pen: Pen, kitchen: Kitchen, corners: readonly [Dot, Dot, Dot], cut: number, recipe: Recipe, thick: number, seed: number, front?: (inner: readonly Dot[]) => void) {
  const { look, crust } = kitchen;
  const bread = kitchen.bread[recipe.bread];
  const [dx, dy] = [DEPTH[0] * thick, DEPTH[1] * thick];
  for (let i = 0; i < 3; i++) {
    const [a, b] = [corners[i], corners[(i + 1) % 3]];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const [nx, ny] = [(b[1] - a[1]) / length, -(b[0] - a[0]) / length];
    if (nx * dx + ny * dy <= 0.01) continue;
    const at = (s: number, t: number, out = 0): Dot => [mix(a[0], b[0], s) + dx * t + nx * out, mix(a[1], b[1], s) + dy * t + ny * out];
    const tone = i === cut ? deep(look, bread, 0.1) : crust;
    pen.poly(tone, [at(0, 0), at(1, 0), at(1, 1), at(0, 1)]);
    const { layers } = recipe;
    const [from, to] = [0.2, 0.82];
    const weights = layers.map((kind) => (kind === 'mayo' ? 0.6 : kind === 'fruit' ? 1.6 : 1));
    const sum = weights.reduce((x, y) => x + y, 0);
    let t = to;
    for (let k = layers.length - 1; k >= 0; k--) {
      const part = ((to - from) * weights[k]) / sum;
      filling(pen, kitchen, layers[k], at, t - part, t, length, seed + k);
      t -= part;
    }
    // The slice in front hides the edges of the fillings
    pen.poly(tone, [at(0, 0), at(1, 0), at(1, from), at(0, from)]);
  }
  pen.poly(crust, corners);
  // Crumb, away from the crust on two sides
  const centre: Dot = [(corners[0][0] + corners[1][0] + corners[2][0]) / 3, (corners[0][1] + corners[1][1] + corners[2][1]) / 3];
  const inner = corners.map((corner, i): Dot => {
    const lone = i === (cut + 2) % 3;
    const other = corners[i === cut ? (cut + 1) % 3 : cut];
    return lone ? between(corner, centre, 0.17) : between(corner, between(other, corners[(cut + 2) % 3], 0.4), 0.075);
  });
  pen.poly(bread, inner, 0);
  pen.clip((c) => {
    for (const point of inner) c.lineTo(...point);
  }, () => {
    const dark = deep(look, bread, recipe.bread === 'black' ? 0.35 : 0.16);
    if (recipe.bread === 'toast') for (let k = -4; k < 5; k++) pen.line(deep(look, bread, 0.3), 0.045, [centre[0] + k * 0.17 - 0.6, centre[1] + 0.6], [centre[0] + k * 0.17 + 0.6, centre[1] - 0.6]);
    else for (let k = 0; k < 20; k++) {
      const [x, y] = [centre[0] + (((k * 37 + seed * 11) % 100) / 100 - 0.5) * 1.05, centre[1] + (((k * 53 + seed * 7) % 100) / 100 - 0.5) * 0.9];
      if (recipe.bread === 'brown' || recipe.bread === 'black') pen.disc(k % 3 ? light(look, bread, 0.45) : dark, x, y, 0.022, 0.012, k);
      else if (recipe.bread === 'herb') pen.disc(kitchen.food.salad, x, y, 0.016, 0.011, k);
      else pen.disc(dark, x, y, 0.012 + (k % 3) * 0.004, 0.01);
    }
  });
  front?.(inner);
}

// ── Visitors ─────────

const POSES = {
  climb: { hip: [0, -0.46], neck: [0.06, -0.76], hands: [[0.22, -0.98], [0.2, -0.82]], feet: [[-0.05, -0.06], [0.12, -0.24]], face: 1, legs: [-1, -1], mood: 'smile' },
  cheer: { hip: [0, -0.47], neck: [0, -0.79], hands: [[-0.26, -1.04], [0.26, -1.04]], feet: [[-0.09, -0.03], [0.09, -0.03]], face: 0, arms: [-1, 1], mood: 'laugh' },
  sit: { hip: [0, -0.06], neck: [-0.03, -0.38], hands: [[0.12, -0.16], [0.17, -0.3]], feet: [[0.2, 0.28], [0.27, 0.24]], face: 1, legs: [-1, -1], mood: 'smile' },
  slide: { hip: [0, -0.1], neck: [-0.13, -0.4], hands: [[-0.3, -0.62], [0.06, -0.68]], feet: [[0.4, -0.1], [0.43, -0.05]], face: 1, arms: [-1, 1], mood: 'laugh' },
  walk: { hip: [0, -0.47], neck: [0.03, -0.79], hands: [[-0.16, -0.5], [0.2, -0.54]], feet: [[-0.13, -0.05], [0.14, -0.03]], face: 1, mood: 'smile' },
  wave: { hip: [0, -0.47], neck: [0, -0.79], hands: [[-0.1, -0.46], [0.24, -1.02]], feet: [[-0.07, -0.03], [0.08, -0.03]], face: 0, arms: [1, 1], mood: 'laugh' },
  sleep: { hip: [0, -0.47], neck: [0, -0.79], hands: [[-0.1, -0.52], [0.1, -0.52]], feet: [[-0.05, -0.03], [0.05, -0.03]], face: 0, mood: 'sleep' },
} satisfies Record<string, Pose>;

/** An ant with a helmet, walking to the right on y = 0 */
function ant(pen: Pen, look: Look, body: string, hat: string, load?: string) {
  for (const x of [-0.22, 0, 0.2]) {
    pen.line(body, 0.07, [x, -0.34], [x - 0.14, -0.2], [x - 0.2, 0]);
    pen.line(body, 0.07, [x, -0.34], [x + 0.14, -0.2], [x + 0.18, 0]);
  }
  pen.ball(body, -0.46, -0.42, 0.33, 0.24, -0.2, 0.04);
  pen.ball(body, 0, -0.38, 0.2, 0.16, 0, 0.04);
  pen.ball(body, 0.38, -0.52, 0.24, 0.23, 0, 0.04);
  for (const x of [0.42, 0.52]) pen.curve(body, 0.05, [[x, -0.7], [x + 0.1, -0.92], [x + 0.26, -0.94]]);
  pen.disc(look.pale, 0.48, -0.54, 0.075, 0.09);
  pen.form(hat, (c) => {
    c.arc(0.36, -0.62, 0.23, Math.PI, TAU);
    c.closePath();
  }, 0.04);
  if (load) pen.poly(load, [[-0.5, -0.7], [0.12, -0.66], [-0.16, -1.16]], 0.05);
}

/** A pickle with a grin */
function pickle(pen: Pen, look: Look, green: string) {
  pen.limb(green, [[-0.1, 0.42], [0, 0], [-0.06, -0.44]], [0.2, 0.25, 0.19], 0.05);
  for (const [x, y] of [[-0.16, 0.3], [0.1, 0.36], [-0.12, -0.42], [0.14, 0.12], [-0.17, 0.02]]) pen.disc(light(look, green, 0.45), x, y, 0.035);
  const dark = distinct(green, [look.ink, look.pale]);
  for (const x of [-0.06, 0.12]) pen.disc(dark, x, -0.24, 0.036, 0.05);
  pen.form(dark, (c) => {
    c.moveTo(-0.08, -0.12);
    c.quadraticCurveTo(0.04, -0.08, 0.15, -0.13);
    c.quadraticCurveTo(0.04, 0.1, -0.08, -0.12);
  }, 0);
  for (const side of [-1, 1]) pen.limb(green, [[side * 0.2, -0.06], [side * 0.42, -0.26], [side * 0.46, -0.48]], [0.045, 0.04, 0.04], 0.04);
}

/** Half a radish, shining */
function radish(pen: Pen, { look, food }: Kitchen) {
  const red = food.tomato;
  for (let i = 0; i < 14; i++) pen.line(red, 0.055, polar(1.18, (i * TAU) / 14), polar(i % 2 ? 1.36 : 1.52, (i * TAU) / 14));
  for (const [x, turn] of [[-0.24, -0.5], [0.22, 0.45], [0, 0]]) pen.at(x * 0.6, -0.9, 1, (leaf) => leaf.blob(food.salad, [[0, 0.1], [-0.18, -0.3], [-0.1, -0.7], [0.1, -0.7], [0.18, -0.3]], 0.05), turn);
  pen.ball(red, 0, 0, 1, 1, 0, 0.06);
  pen.disc(look.pale, 0, 0, 0.83);
  for (let i = 0; i < 12; i++) pen.line(withAlpha(red, 0.35), 0.03, polar(0.56, (i * TAU) / 12), polar(0.76, (i * TAU) / 12));
  const dark = distinct(look.pale, [look.ink, red]);
  for (const x of [-0.24, 0.24]) pen.disc(dark, x, -0.1, 0.07, 0.1);
  pen.arc(dark, 0.07, 0, 0.02, 0.32, 0.15 * Math.PI, 0.85 * Math.PI);
}

interface Spot {
  pen: Pen;
  kitchen: Kitchen;
  recipe: Recipe;
  thick: number;
  seed: number;
  /** A person of the size of these climbers. Fewer come when there are fewer visitors. */
  person: (x: number, y: number, pose: keyof typeof POSES, options?: { turn?: number; mirror?: boolean; hat?: Hat; extra?: Extras; size?: number; under?: string; behind?: boolean }) => void;
  ants: (points: readonly (readonly [number, number, number])[], load?: boolean) => void;
}

const MOUNTAIN: readonly [Dot, Dot, Dot] = [[-0.56, 0], [0, -0.98], [0.56, 0]];
const SAIL: readonly [Dot, Dot, Dot] = [[-0.46, -0.16], [-0.46, -1.12], [0.42, -0.16]];
const UPSIDE: readonly [Dot, Dot, Dot] = [[-0.58, -0.9], [0.5, -0.9], [-0.02, -0.02]];
const slope = (points: readonly [Dot, Dot, Dot], s: number, t = 0.5): Dot => {
  const [x, y] = between(points[1], points[2], s);
  return [x + DEPTH[0] * t, y + DEPTH[1] * t];
};
const skewer = (pen: Pen, kitchen: Kitchen, x: number, y: number) => {
  pen.line(deep(kitchen.look, kitchen.crust, 0.2), 0.022, [x, y + 0.06], [x, y - 0.24]);
  pen.ball(kitchen.food.avocado, x, y - 0.2, 0.062, 0.076, 0, 0.012);
  pen.disc(kitchen.food.tomato, x, y - 0.262, 0.03, 0.02);
};
const pennant = (pen: Pen, color: string, x: number, y: number) => {
  pen.line(pen.look.ink, 0.016, [x, y], [x, y - 0.3]);
  pen.poly(color, [[x, y - 0.3], [x + 0.2, y - 0.24], [x, y - 0.17]], 0.012);
};

/** What goes on at a sandwich that stands on y = 0 */
const SCENES: readonly ((spot: Spot) => void)[] = [
  // The ants take the cheese wall
  ({ pen, kitchen, recipe, thick, seed, ants, person }) => {
    wedge(pen, kitchen, MOUNTAIN, 1, { ...recipe, layers: ['cheese', 'salad', 'cheese'] }, thick, seed);
    pen.curve(pen.look.pale, 0.014, [slope(MOUNTAIN, 0.02, 0.4 * thick), slope(MOUNTAIN, 0.5, 0.5 * thick), slope(MOUNTAIN, 1, 0.4 * thick)]);
    ants([0.14, 0.36, 0.58, 0.8].map((s) => [...slope(MOUNTAIN, s, 0.45 * thick), 0] as [number, number, number]));
    pennant(pen, kitchen.food.tomato, 0.02, -0.96);
    person(-0.72, 0.04, 'wave');
  },
  // The pickle rides down the mayonnaise
  ({ pen, kitchen, recipe, thick, seed, person }) => {
    wedge(pen, kitchen, MOUNTAIN, 1, { ...recipe, layers: ['mayo', 'mayo', 'ham'] }, thick, seed);
    pen.blob(kitchen.food.mayo, [slope(MOUNTAIN, 0.3, 0.3), slope(MOUNTAIN, 0.6, 0.12), slope(MOUNTAIN, 0.98, 0.1), [0.72, 0.03], [0.98, 0.05], [0.92, -0.05], slope(MOUNTAIN, 0.8, 0.6), slope(MOUNTAIN, 0.4, 0.5)], 0.012);
    const [x, y] = slope(MOUNTAIN, 0.5, 0.42);
    pen.at(x + 0.09, y - 0.05, 0.42, (p) => pickle(p, pen.look, kitchen.food.salad), 0.5);
    person(-0.33, -0.42, 'climb', { turn: 0.2, hat: 'helmet' });
    skewer(pen, kitchen, 0.02, -0.94);
  },
  // Somebody camps between ham and salad
  ({ pen, kitchen, recipe, thick, seed, person }) => {
    const { look, food, bread } = kitchen;
    wedge(pen, kitchen, MOUNTAIN, 1, { ...recipe, layers: ['ham', 'salad'] }, thick, seed, () => {
      const door = (c: Ctx) => {
        c.moveTo(-0.27, -0.05);
        c.lineTo(0, -0.7);
        c.lineTo(0.27, -0.05);
        c.closePath();
      };
      pen.form(lerpColor(food.ham, look.ink, 0.55), door);
      pen.clip(door, () => {
        pen.disc(lerpColor(food.cheese, look.pale, 0.35), 0, -0.42, 0.14);
        pen.disc(withAlpha(food.cheese, 0.35), 0, -0.36, 0.3);
        pen.blob(food.salad, [[-0.3, -0.02], [-0.2, -0.13], [-0.08, -0.09], [0.06, -0.14], [0.18, -0.09], [0.3, -0.03]]);
      });
      for (const side of [-1, 1]) pen.poly(light(look, bread[recipe.bread], 0.3), [[side * 0.27, -0.05], [0, -0.7], [side * 0.4, -0.12]]);
      pen.ball(food.cheese, 0, -0.46, 0.035, 0.045);
    });
    person(0.17, -0.1, 'sleep', { turn: -1.5, size: 0.85, under: food.tomato });
    person(-0.75, 0.04, 'walk', { extra: { back: (p) => p.box(food.tomato, -0.17, 0.02, 0.14, 0.26, 0.04) } });
  },
  // This one is a very flat cat
  ({ pen, kitchen, thick, seed, person }) => {
    const { look } = kitchen;
    const coat = coatOf(look, 'cat', 0);
    const rim = deep(look, coat.fur, 0.7);
    pen.limb(coat.fur, [[0.5, -0.06], [0.9, -0.1], [1.04, -0.36], [0.92, -0.5]], [0.06, 0.06, 0.055, 0.04]);
    wedge(pen, { ...kitchen, crust: coat.fur, bread: { ...kitchen.bread, white: coat.fur } }, MOUNTAIN, 1, { bread: 'white', layers: ['salad', 'ham'] }, thick * 0.8, seed, () => {
      const trace = (c: Ctx) => {
        for (const point of MOUNTAIN) c.lineTo(...point);
        c.closePath();
      };
      pen.clip(trace, () => {
        for (const side of [-1, 1]) for (const k of [0, 1, 2]) pen.limb(coat.mark, [[side * (0.62 - k * 0.12), -0.12 - k * 0.2], [side * (0.34 - k * 0.09), -0.16 - k * 0.2]], [0.035, 0.012], 0);
        pen.disc(coat.belly, 0, -0.02, 0.24, 0.24);
      });
      for (const side of [-1, 1]) pen.poly(coat.fur, [[side * 0.03, -0.84], [side * 0.27, -1.06], [side * 0.25, -0.58]]);
      pen.facet(coat.fur, [-0.2, -0.56], [-0.05, -0.86], [0.05, -0.86], [0.2, -0.56]);
      for (const side of [-1, 1]) {
        pen.arc(rim, 0.018, side * 0.12, -0.5, 0.055, 0.1, Math.PI - 0.1);
        for (const k of [0, 1]) pen.line(rim, 0.009, [side * 0.12, -0.4 + k * 0.035], [side * 0.36, -0.43 + k * 0.08]);
        pen.ball(coat.fur, side * 0.2, -0.02, 0.1, 0.06);
      }
      pen.disc(kitchen.food.ham, 0, -0.43, 0.036, 0.026);
      for (const side of [-1, 1]) pen.arc(rim, 0.014, side * 0.035, -0.4, 0.035, 0.1, Math.PI - 0.1);
    });
    person(-0.74, 0.04, 'wave', { mirror: false });
    person(...slope(MOUNTAIN, 0.42, 0.42), 'slide', { turn: 1.05 });
  },
  // Under a triangular sail
  ({ pen, kitchen, recipe, thick, seed, person }) => {
    const { look, food, crust } = kitchen;
    pen.line(deep(look, crust, 0.35), 0.05, [-0.5, 0], [-0.5, -1.24]);
    wedge(pen, kitchen, SAIL, 1, recipe, thick * 0.7, seed);
    pennant(pen, food.jam, -0.5, -1.18);
    person(-0.68, -0.08, 'wave', { mirror: true });
    person(0.68, -0.08, 'cheer');
    const hull = (c: Ctx) => {
      c.moveTo(-0.92, -0.16);
      c.lineTo(0.95, -0.16);
      c.quadraticCurveTo(0.84, 0.1, 0.52, 0.1);
      c.lineTo(-0.56, 0.1);
      c.quadraticCurveTo(-0.84, 0.08, -0.92, -0.16);
    };
    pen.form(food.cucumber, hull);
    pen.clip(hull, () => {
      pen.flat(deep(look, food.salad, 0.1), -1, 0, 2, 0.12);
      for (let i = 0; i < 8; i++) pen.disc(light(look, food.salad, 0.7), -0.7 + i * 0.2, -0.05, 0.03, 0.018);
    });
  },
  // Balanced on its tip
  ({ pen, kitchen, recipe, thick, seed, person }) => {
    wedge(pen, kitchen, UPSIDE, 0, recipe, thick, seed);
    person(-0.24, -0.94, 'cheer');
    person(0.42, -0.95, 'sit', { size: 0.95 });
    person(-0.52, 0.04, 'climb', { mirror: false, turn: 0 });
    person(0.44, 0.04, 'climb', { mirror: true, hat: 'cap' });
  },
  // A rope party on the way to the top
  ({ pen, kitchen, recipe, thick, seed, person }) => {
    const top: readonly [Dot, Dot, Dot] = [[-0.66, 0], [0.12, -1.02], [0.5, 0]];
    wedge(pen, kitchen, top, 1, recipe, thick, seed);
    pen.blob(kitchen.food.mayo, [[0.1, -1.08], [0.24, -0.86], [0.24, -0.68], [0.16, -0.78], [0.08, -0.62], [0.02, -0.76], [-0.08, -0.66], [-0.08, -0.82]], 0.012);
    const spots: Dot[] = [[-0.6, -0.12], [-0.36, -0.43], [-0.12, -0.74]];
    pen.curve(kitchen.food.tomato, 0.014, spots.map(([x, y]): Dot => [x - 0.02, y - 0.13]));
    for (const [x, y] of spots) person(x, y, 'climb', { turn: 0.24, hat: 'helmet' });
    pennant(pen, kitchen.food.cheese, 0.12, -1.06);
  },
  // Mice in the holes
  ({ pen, kitchen, recipe, thick, seed, person }) => {
    const { look, food } = kitchen;
    wedge(pen, { ...kitchen, crust: deep(look, food.cheese, 0.2), bread: { ...kitchen.bread, white: food.cheese } }, MOUNTAIN, 1, { bread: 'white', layers: recipe.layers.map((kind) => (kind === 'cheese' ? 'tomato' : kind)) }, thick, seed, () => {
      for (const [x, y, r, who] of [[-0.02, -0.58, 0.1, 0], [-0.22, -0.2, 0.13, 1], [0.16, -0.24, 0.11, 2]]) {
        pen.disc(deep(look, food.cheese, 0.55), x, y, r, r * 0.94);
        if (who !== 2) pen.at(x, y + 0.02, r * 0.62, (p) => drawBeast(p, 'mouse', coatOf(look, 'mouse', who), who ? 1 : -1), 0, false, 0.06);
      }
    });
    person(0.17, -0.2, 'sit', { size: 0.8 });
    skewer(pen, kitchen, 0.02, -0.94);
  },
];

// scheme-mode: semantic
export const sandwichTriangleStacks: PatternGenerator = {
  name: 'sandwich-triangle-stacks',
  displayName: 'Sandwich Triangle Stacks',
  description: 'Cut sandwiches stand like mountains, tents and sails: ants take the cheese wall, a pickle rides down the mayonnaise, somebody camps between ham and salad, a radish shines, and one of the triangles is a very flat cat.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const sandwichSize = getParam(options, paramDefs, 'sandwichSize');
    const fillings = getParam(options, paramDefs, 'fillings');
    const visitors = getParam(options, paramDefs, 'visitors');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.375, 62);
    const place = forkPlaces(rand);
    const [slideX, slideY, firstRecipe] = rolls(place(0), 3);
    const deck = shuffled(SCENES, place(1));

    const food: Record<Filling, string> = {
      ham: near(look, 350, 0.66), cheese: near(look, 46, 0.78), salad: near(look, 125, single ? 0.4 : 0.46), tomato: near(look, 6, single ? 0.3 : 0.42),
      cucumber: near(look, 110, 0.76), egg: lerpColor(pale, near(look, 46, 0.9), 0.1), mayo: lerpColor(pale, near(look, 46, 0.9), 0.2), salami: near(look, 355, 0.34),
      onion: near(look, 305, 0.54), fruit: lerpColor(pale, near(look, 46, 0.9), 0.08), avocado: near(look, 95, 0.6), jam: near(look, 300, 0.32),
    };
    const tone = (hue: number, level: number, mute: number) => lerpColor(near(look, hue, level), lerpColor(ink, pale, level), mute);
    const kitchen: Kitchen = {
      look,
      food,
      bread: { white: tone(38, 0.95, 0.35), brown: tone(28, 0.6, 0.3), black: tone(24, 0.32, 0.4), toast: tone(38, 0.8, 0.15), beet: tone(345, 0.76, 0.2), herb: tone(80, 0.88, 0.35) },
      crust: tone(26, 0.48, 0.12),
      line: ink,
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.62, 1.44];
    const wrappers = [212, 8, 135, 300].map((hue) => near(look, hue, night ? 0.3 : single ? 0.8 : 0.72));
    const wrapperStart = Math.floor(firstRecipe * 4);

    const firstRow = Math.floor((-halfY - 0.2) / down) - 1;
    for (let row = firstRow; row * down - 1.4 < halfY + 0.2; row++) {
      const ground = (row + 0.5 + (slideY - 0.5) * 0.3) * down + 0.42;
      if (ground + 0.5 < -halfY) continue;
      const shift = (slideX + wrap(row, 2) * 0.5) * across + (place(2, row)() - 0.5) * 0.3;
      const wrapper = wrappers[wrap(row + wrapperStart, 4)];
      // Waxed paper behind: checks or broad stripes, kept quiet
      const top = ground - down + 0.17;
      pen.flat(wrapper, -halfX, top, halfX * 2, down);
      const pale2 = lerpColor(wrapper, pale, night ? 0.1 : 0.3);
      const step = 0.18;
      for (let i = Math.floor(-halfX / step) - 1; i * step < halfX; i++) if (wrap(i, 2)) pen.flat(withAlpha(pale2, 0.6), i * step, top, step, down);
      if (wrap(row, 2)) for (let j = 0; j * step < down; j += 2) pen.flat(withAlpha(pale2, 0.6), -halfX, top + j * step, halfX * 2, step);
      // The board they stand on, with the rim of a plate
      const board = tone(30, night ? 0.42 : 0.8, 0.3);
      pen.form(board, (c) => c.rect(-halfX - 0.1, ground - 0.07, halfX * 2 + 0.2, 0.24));
      pen.flat(deep(look, board, 0.3), -halfX, ground + 0.1, halfX * 2, 0.07);

      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across)];
      const draw = (col: number, small: boolean) => {
        const own = place(small ? 4 : 3, row, col);
        const [turnRoll, recipeRoll, sizeRoll, sky] = rolls(own, 4);
        const serial = col + row * 3;
        const x = shift + (col + (small ? 0.53 : 0)) * across + (turnRoll - 0.5) * 0.12;
        if (Math.abs(x) > halfX + 1.35) return;
        if (small) {
          // Between them: the radish sun, a small half lying about, or an ant with its loot
          if (sky < 0.24) pen.at(x + 0.02, ground - 1.1, 0.14, (p) => radish(p, kitchen));
          const recipe = RECIPES[Math.floor(recipeRoll * RECIPES.length)];
          if (sizeRoll < 0.7) pen.at(x, ground - 0.02, 0.36, (p) => wedge(p, kitchen, sizeRoll < 0.35 ? MOUNTAIN : [[-0.5, 0], [-0.5, -0.86], [0.5, 0]], 1, recipe, 1.1, wrap(col, 97)), 0, false, 0.03);
          else for (const k of [0, 1, 2]) if (k / 3 < visitors) pen.at(x - 0.2 + k * 0.22, ground + 0.02, 0.13, (p) => ant(p, look, ink, food.tomato, k === 1 ? food.cheese : undefined), 0, false, 0.05);
          return;
        }
        const recipe = RECIPES[wrap(serial * 5 + Math.floor(firstRecipe * 12), RECIPES.length)];
        const size = sandwichSize * (0.94 + sizeRoll * 0.14);
        pen.at(x, ground, size, (spot) => {
          spot.disc(withAlpha(ink, 0.25), 0.18, 0.02, 0.84, 0.06);
          let number = 0;
          deck[wrap(serial, deck.length)]({
            pen: spot, kitchen, recipe, thick: fillings, seed: wrap(serial, 97),
            person: (px, py, pose, { turn = 0, mirror = false, hat = 'none', extra = {}, size: grow = 1, under } = {}) => {
              const who = place(5, row, col, number++);
              if (who() > visitors) return;
              const colours = look.brights.map((color) => toned(look, color, night ? 0.6 : 0.42));
              const wear = wearOf(look, who, under ?? wrapper, colours);
              Object.assign(wear, { hat: hat === 'none' && who() < 0.3 ? pick(['cap', 'bobble', 'straw', 'band'] as const, who()) : hat });
              if (pose === 'climb' || pose === 'slide') wear.legs = 'trousers';
              spot.at(px, py, 0.29 * grow, (body) => drawPerson(body, wear, POSES[pose], extra), turn, mirror, 0.03);
            },
            ants: (points) => points.forEach(([ax, ay], k) => {
              if ((k + 0.5) / points.length <= visitors + 0.1) spot.at(ax, ay, 0.12, (p) => ant(p, look, ink, food.tomato), -2.1, false, 0.05);
            }),
          });
        });
      };
      for (let col = from - 1; col <= to; col++) {
        draw(col, true);
        draw(col + 1, false);
      }
    }
    ctx.restore();
  },
};
