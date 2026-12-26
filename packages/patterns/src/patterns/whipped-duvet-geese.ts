import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'quiltSize', label: 'Quilt Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stuffing', label: 'Stuffing', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'customers', label: 'Customers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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
  limb(color: string | CanvasGradient, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string | CanvasGradient, more: number) => {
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
    if (rim > 0) paint(typeof color === 'string' ? deep(look, color, 0.72) : look.ink, Math.max(rim, 1.2 / pixel) / 2);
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
  /** A robe is a skirt down to the ankles */
  legs: 'trousers' | 'shorts' | 'skirt' | 'robe' | 'bare';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
  /** An animal in clothes */
  beast?: Coat;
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
  /** Too small to show cuffs, soles and rims inside the figure */
  const tiny = pixel < 34;

  const arm = (i: 0 | 1) => {
    const side = i ? 1 : -1;
    const start = at(0.16, front ? side * 0.074 * build : side * way * 0.026);
    const joint = elbow(start, hands[i], 0.168, 0.162, arms[i]);
    const tone = i || front ? top : deep(look, top, 0.16);
    if (!tiny || sleeve <= 0.6) pen.limb(skin, [start, joint, hands[i]], [0.036 * thin, 0.03 * thin, 0.022 * thin]);
    if (sleeve > 0) pen.limb(tone, sleeve > 0.6 ? [start, joint, between(joint, hands[i], sleeve * 0.82)] : [start, between(start, joint, sleeve * 1.7)], [0.046 * thin, 0.038 * thin, 0.034 * thin]);
    pen.ball(skin, hands[i][0], hands[i][1], 0.034, 0.034, 0, tiny ? 0 : undefined);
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
    if (tiny) {
      pen.disc(shoe, ankle[0] + (front ? 0 : way * 0.02), ankle[1] - 0.012, 0.05, 0.03);
      return;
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
  if (wear.legs === 'skirt' || wear.legs === 'robe') {
    const robe = wear.legs === 'robe';
    // The hem swings with the knees
    const knees = ([0, 1] as const).map((i) => elbow(hip, feet[i], 0.228, 0.222, legs[i]));
    const [a, b] = knees[0][0] < knees[1][0] ? [knees[0], knees[1]] : [knees[1], knees[0]];
    const drop = robe ? Math.max(feet[0][1], feet[1][1]) - 0.02 : Math.max(a[1], b[1], hip[1] + 0.1) + 0.02;
    const [f0, f1] = robe ? [Math.min(feet[0][0], feet[1][0]) - 0.05, Math.max(feet[0][0], feet[1][0]) + 0.05] : [0, 0];
    const [x0, x1] = [Math.min(a[0] - 0.05, hip[0] - 0.13 * build, hip[0] + f0), Math.max(b[0] + 0.05, hip[0] + 0.13 * build, hip[0] + f1)];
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
  pen.limb(skin, [at(0.08, 0), at(-0.16, 0)], [0.038, 0.036]);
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
  const size = wear.beast ? 0.145 : wear.child ? 0.15 : 0.128;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    if (wear.beast) beastHead(head, wear.beast, face, mood);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

type Area = readonly [number, number, number, number];

const STANCES = {
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.48], [0.23, -1.04]], feet: [[-0.08, 0], [0.08, 0]], face: 0, mood: 'laugh' },
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.23, -1.04], [0.23, -1.04]], feet: [[-0.1, 0], [0.1, 0]], face: 0, mood: 'laugh' },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.12, -0.48], [0.3, -0.9]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  walk: { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[-0.13, -0.5], [0.2, -0.54]], feet: [[-0.17, -0.03], [0.14, 0]] },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  carry: { hip: [0, -0.45], neck: [0.02, -0.77], hands: [[0.06, -1.09], [-0.1, -1.09]], feet: [[-0.15, -0.02], [0.13, 0]], arms: [1, -1], mood: 'puff' },
  push: { hip: [-0.16, -0.42], neck: [0.06, -0.68], hands: [[0.34, -0.72], [0.34, -0.6]], feet: [[-0.42, 0], [-0.08, 0]], mood: 'puff' },
  pull: { hip: [-0.1, -0.42], neck: [-0.22, -0.72], hands: [[0.16, -0.62], [0.1, -0.58]], feet: [[0.18, 0], [0.04, 0]], mood: 'puff' },
  hold: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.22, -0.62], [0.24, -0.58]], feet: [[-0.07, 0], [0.08, 0]] },
  look: { hip: [-0.02, -0.46], neck: [0.02, -0.78], hands: [[0.2, -0.92], [0.24, -0.88]], feet: [[-0.09, 0], [0.09, 0]], arms: [1, 1] },
  sit: { hip: [0, -0.04], neck: [0, -0.36], hands: [[0.16, -0.14], [0.2, -0.1]], feet: [[0.24, 0.26], [0.2, 0.28]] },
  sitFront: { hip: [0, -0.04], neck: [0, -0.36], hands: [[-0.15, -0.12], [0.15, -0.12]], feet: [[-0.09, 0.26], [0.09, 0.26]], face: 0 },
  floor: { hip: [0, -0.06], neck: [-0.03, -0.38], hands: [[0.16, -0.18], [0.2, -0.14]], feet: [[0.34, -0.03], [0.3, 0]], legs: [-1, -1] },
  bend: { hip: [-0.06, -0.44], neck: [0.18, -0.62], hands: [[0.3, -0.34], [0.34, -0.3]], feet: [[-0.09, 0], [0.09, 0]] },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.22, -0.98], [0.24, -0.76]], feet: [[0.05, -0.12], [-0.02, 0]] },
  row: { hip: [0, -0.04], neck: [-0.08, -0.35], hands: [[0.2, -0.28], [0.22, -0.24]], feet: [[0.3, 0.06], [0.28, 0.08]], legs: [-1, -1] },
} satisfies Record<string, Pose>;

type Stance = keyof typeof STANCES;

/** A stance with a few parts changed */
const posed = (stance: Stance, change: Partial<Pose> = {}): Pose => ({ ...STANCES[stance], ...change });

// ── Animals ─────────

type Species = 'bear' | 'fox' | 'cat' | 'rabbit' | 'mouse' | 'pig' | 'lion' | 'goat' | 'sheep' | 'cow' | 'dog' | 'monkey' | 'elephant' | 'frog' | 'badger' | 'penguin' | 'owl' | 'duck' | 'croc' | 'camel' | 'horse' | 'hen' | 'mongoose' | 'mole';

interface Coat {
  species: Species;
  base: string;
  /** Muzzle and belly */
  soft: string;
  /** Mane, horns, stripes */
  mark: string;
  /** Beak, nose, inside of the ears */
  pink: string;
}

const EARS: Partial<Record<Species, 'round' | 'big' | 'point' | 'long' | 'flop' | 'side'>> = {
  bear: 'round', monkey: 'round', badger: 'round', lion: 'round', mongoose: 'round', mouse: 'big', fox: 'point', cat: 'point', pig: 'point', horse: 'point',
  rabbit: 'long', dog: 'flop', goat: 'side', sheep: 'side', cow: 'side', camel: 'side',
};

function beastEars(pen: Pen, { species, base, pink }: Coat, lean: number) {
  const { look } = pen;
  const kind = EARS[species];
  if (species === 'elephant') for (const s of [-1, 1]) pen.blob(deep(look, base, 0.1), [[s * 0.6 + lean, -0.75], [s * 1.35 + lean, -1.05], [s * 1.85 + lean, -0.3], [s * 1.5 + lean, 0.6], [s * 0.8 + lean, 0.5]]);
  if (!kind) return;
  for (const s of [-1, 1]) {
    if (kind === 'round') {
      pen.ball(base, s * 0.72 + lean, -0.68, 0.36);
      pen.disc(pink, s * 0.72 + lean, -0.66, 0.19);
    } else if (kind === 'big') {
      pen.ball(base, s * 0.9 + lean, -0.74, 0.6);
      pen.disc(pink, s * 0.9 + lean, -0.72, 0.38);
    } else if (kind === 'point') {
      const h = species === 'pig' ? 1.1 : 1.38;
      pen.form(base, (c) => {
        c.moveTo(s * 0.98 + lean, -0.1);
        c.quadraticCurveTo(s * 1.12 + lean, -0.8, s * 0.9 + lean, -h);
        c.quadraticCurveTo(s * 0.44 + lean, -1.08, s * 0.14 + lean, -0.74);
        c.closePath();
      });
      pen.facet(pink, [s * 0.8 + lean, -0.6], [s * 0.82 + lean, -h * 0.82], [s * 0.42 + lean, -0.84]);
    } else if (kind === 'long') {
      const tip = s > 0 ? -1.75 : -2.05;
      pen.limb(base, [[s * 0.34 + lean, -0.6], [s * 0.42 + lean, -1.3], [s * 0.56 + lean + (s > 0 ? 0.3 : 0), tip]], [0.24, 0.3, 0.14]);
      pen.limb(pink, [[s * 0.36 + lean, -0.8], [s * 0.43 + lean, -1.3], [s * 0.52 + lean + (s > 0 ? 0.2 : 0), tip + 0.2]], [0.1, 0.14, 0.05], 0);
    } else if (kind === 'side') pen.limb(base, [[s * 0.75 + lean, -0.34], [s * 1.2 + lean, -0.38], [s * 1.52 + lean, -0.16]], [0.17, 0.22, 0.05]);
  }
}

/** Head of an animal with a radius of one. Looks to the left (-1), to us (0) or to the right (1). */
function beastHead(pen: Pen, coat: Coat, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => beastHead(other, coat, 1, mood), 0, true);
    return;
  }
  const { look } = pen;
  const { species, base, soft, mark, pink } = coat;
  const front = face === 0;
  const lean = front ? 0 : -0.16;
  const cx = front ? 0 : 0.34;
  const feature = distinct(base, [look.ink, look.pale], 95);
  const nose = distinct(soft, [look.ink, look.pale], 95);
  if (species === 'lion') {
    for (let i = 0; i < 13; i++) pen.ball(mark, ...polar(1.12, (i / 13) * TAU, lean, 0), 0.42);
    pen.disc(mark, lean, 0, 1.2);
  }
  if (species === 'sheep') for (let i = 0; i < 9; i++) pen.ball(mark, ...polar(0.86, Math.PI * (0.8 + i * 0.175), lean, -0.1), 0.42);
  beastEars(pen, coat, lean);
  if (species === 'goat') for (const s of [-1, 1]) pen.limb(mark, [[s * 0.3 + lean, -0.7], [s * 0.42 + lean - 0.1, -1.35], [s * 0.78 + lean - 0.3, -1.8]], [0.19, 0.15, 0.04]);
  if (species === 'cow') for (const s of [-1, 1]) pen.limb(mark, [[s * 0.5 + lean, -0.72], [s * 0.96 + lean, -0.92], [s * 1.02 + lean, -1.34]], [0.15, 0.13, 0.04]);
  if (species === 'hen') for (const [x, r] of [[-0.3, 0.24], [0.02, 0.32], [0.34, 0.24]]) pen.ball(pink, x, -1, r);
  const long = species === 'horse' || species === 'camel' || species === 'goat' || species === 'cow';
  if (species === 'croc' && !front) pen.blob(base, [[-0.8, -0.3], [-0.3, -0.8], [0.4, -0.6], [1.2, -0.12], [2.1, -0.1], [2.25, 0.25], [1.9, 0.5], [0.6, 0.62], [-0.5, 0.6]]);
  else if (species === 'frog') {
    for (const s of [-1, 1]) pen.ball(base, s * 0.55 + (front ? 0 : 0.1), -0.68, 0.38);
    pen.ball(base, 0, 0.08, 1.12, 0.78);
  } else if (species === 'fox' || species === 'mongoose') pen.blob(base, front ? [[0, -0.86], [0.7, -0.66], [1.02, 0], [0.5, 0.62], [0, 0.98], [-0.5, 0.62], [-1.02, 0], [-0.7, -0.66]] : [[-0.1, -0.86], [0.55, -0.62], [0.8, -0.05], [1.5, 0.42], [0.9, 0.74], [0, 0.84], [-0.86, 0.5], [-1, -0.2], [-0.7, -0.68]]);
  else pen.ball(base, 0, 0, long ? 0.84 : 0.98, long ? 0.88 : 0.93);
  if (species === 'sheep' || species === 'camel') for (const [x, r] of [[-0.42, 0.34], [0, 0.42], [0.4, 0.32]]) pen.ball(mark, x + lean, -0.84, r);
  if (species === 'horse') pen.limb(mark, [[-0.1 + lean, -1.05], [0.05 + lean, -0.6], [0.2 + lean, -0.25]], [0.3, 0.26, 0.05]);
  // Marks and muzzle
  const face2 = (x: number) => (front ? x : 0.34 + x * 0.72);
  if (species === 'badger') {
    pen.clip((c) => c.ellipse(0, 0, 0.98, 0.93, 0, 0, TAU), () => {
      pen.flat(soft, cx - 1.2, -1, 2.4, 2);
      for (const s of [-1, 1]) pen.limb(mark, [[cx + s * 0.62, -1], [cx + s * 0.42, -0.1], [cx + s * 0.3, 0.6]], [0.24, 0.26, 0.1], 0);
    });
  }
  if (species === 'fox' || species === 'mongoose') {
    const trace = (c: Ctx) => traceSmooth(c, front ? [[-1.02, 0.05], [-0.42, 0.08], [0, 0.42], [0.42, 0.08], [1.02, 0.05], [0.5, 0.64], [0, 0.98], [-0.5, 0.64]] : [[-0.9, 0.36], [-0.2, 0.12], [0.6, 0.38], [1.5, 0.44], [0.9, 0.74], [0, 0.84]]);
    pen.form(soft, trace, 0);
    pen.ball(nose, front ? 0 : 1.46, front ? 0.72 : 0.38, 0.17, 0.14, 0, 0);
  } else if (species === 'monkey') {
    for (const s of [-1, 1]) pen.disc(soft, face2(s * 0.34), -0.08, 0.42, 0.44);
    pen.disc(soft, cx, 0.4, 0.62, 0.42);
    for (const s of [-1, 1]) pen.disc(nose, cx + s * 0.09, 0.2, 0.05);
  } else if (species === 'penguin' || species === 'owl' || species === 'duck' || species === 'hen') {
    if (species === 'penguin' || species === 'owl') for (const s of [-1, 1]) pen.disc(soft, face2(s * 0.38), 0, species === 'owl' ? 0.5 : 0.42, species === 'owl' ? 0.5 : 0.56);
    if (species === 'owl') for (const s of [-1, 1]) pen.poly(base, [[s * 0.4 + lean, -0.76], [s * 0.92 + lean, -1.3], [s * 0.92 + lean, -0.4]]);
    const beak = species === 'hen' ? mark : pink;
    if (front) pen.form(beak, (c) => c.ellipse(0, 0.36, species === 'duck' ? 0.52 : 0.24, 0.24, 0, 0, TAU));
    else if (species === 'duck') pen.blob(beak, [[0.7, 0.05], [1.2, 0.22], [1.7, 0.2], [1.66, 0.46], [0.8, 0.56]]);
    else pen.poly(beak, [[0.78, 0.02], [1.5, 0.32], [0.72, 0.5]]);
    if (species === 'hen') pen.ball(pink, front ? 0 : 0.8, 0.82, 0.17, 0.26);
  } else if (species === 'pig') {
    pen.ball(pink, front ? 0 : 0.78, 0.26, front ? 0.42 : 0.34, 0.33);
    for (const s of [-1, 1]) pen.disc(deep(look, pink, 0.55), (front ? 0 : 0.84) + s * 0.13, 0.26, 0.07, 0.11);
  } else if (species === 'elephant') {
    pen.limb(base, front ? [[0, 0.1], [0.04, 0.8], [0.34, 1.3], [0.72, 1.16]] : [[0.62, 0.1], [1.08, 0.7], [1.2, 1.3], [1.62, 1.42]], [0.36, 0.28, 0.2, 0.15]);
    for (let i = 0; i < 3; i++) pen.line(deep(look, base, 0.35), 0.05, front ? [-0.2, 0.5 + i * 0.2] : [0.72 + i * 0.12, 0.6 + i * 0.22], front ? [0.18, 0.5 + i * 0.2] : [1.08 + i * 0.08, 0.5 + i * 0.22]);
  } else if (species === 'croc') {
    if (front) pen.ball(light(look, base, 0.2), 0, 0.45, 0.76, 0.42);
    const [from, to, y] = front ? [-0.6, 0.6, 0.52] : [0.5, 2, 0.3];
    for (let i = 0; i < 6; i++) pen.facet(look.pale, [mix(from, to, i / 6), y], [mix(from, to, (i + 1) / 6), y], [mix(from, to, (i + 0.5) / 6), y + 0.2]);
    pen.line(feature, 0.07, [from, y], [to, y]);
  } else if (species !== 'frog' && species !== 'badger') {
    const [mx, my, rx, ry] = long ? [front ? 0 : 0.62, 0.48, 0.62, 0.46] : species === 'mouse' || species === 'mole' ? [front ? 0 : 0.72, 0.32, 0.36, 0.26] : [front ? 0 : 0.58, 0.34, 0.5, 0.38];
    pen.ball(soft, mx, my, rx, ry, 0, front ? 0 : undefined);
    if (long) for (const s of [-1, 1]) pen.disc(nose, mx + (front ? 0 : 0.2) + s * 0.2, my - 0.1, 0.07, 0.09);
    else pen.disc(species === 'mouse' || species === 'mole' || species === 'rabbit' ? pink : nose, mx + (front ? 0 : rx * 0.66), my - ry * 0.55, 0.19, 0.14);
  } else if (species === 'badger') pen.disc(nose, front ? 0 : 0.72, 0.42, 0.2, 0.15);
  if (species === 'dog') for (const s of [-1, 1]) pen.blob(mark, [[s * 0.5 + lean, -0.86], [s * 1.02 + lean, -0.72], [s * 1.3 + lean, 0], [s * 1.16 + lean, 0.56], [s * 0.86 + lean, 0.3], [s * 0.78 + lean, -0.36]]);
  // Eyes
  const eyeY = species === 'frog' ? -0.72 : -0.12;
  for (const s of [-1, 1]) {
    const x = species === 'frog' ? s * 0.55 + (front ? 0 : 0.1) : species === 'croc' && !front ? 0.02 + s * 0.24 : face2(s * 0.38);
    const y = species === 'croc' && !front ? -0.44 : eyeY;
    const dark = species === 'badger' ? distinct(mark, [look.pale, look.ink], 95) : species === 'penguin' || species === 'owl' || species === 'monkey' ? nose : feature;
    if (species === 'frog') pen.disc(look.pale, x, y, 0.26);
    const tone = species === 'frog' ? distinct(look.pale, [look.ink, base], 95) : dark;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(tone, 0.1, x, mood === 'sleep' ? y - 0.05 : y + 0.08, 0.15, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(tone, x, y, 0.11, 0.14);
  }
  // Mouth
  const lip = species === 'frog' ? feature : nose;
  if (['penguin', 'owl', 'duck', 'hen', 'croc', 'elephant', 'pig'].includes(species)) return;
  const [ux, uy] = species === 'frog' ? [front ? 0 : 0.2, 0.2] : front ? [0, long ? 0.6 : species === 'fox' || species === 'mongoose' ? 0.5 : 0.42] : [long ? 0.7 : species === 'fox' || species === 'mongoose' ? 1 : 0.66, long ? 0.66 : species === 'fox' || species === 'mongoose' ? 0.52 : 0.44];
  if (mood === 'laugh' || mood === 'open') pen.form(lip, (c) => c.ellipse(ux, uy + 0.12, 0.17, mood === 'open' ? 0.14 : 0.18, 0, 0, TAU), 0);
  else pen.arc(lip, 0.075, ux, uy - 0.02, species === 'frog' ? 0.6 : 0.2, 0.15 * Math.PI, 0.85 * Math.PI);
}

/** Fur, feathers and horns of a kind, made from the palette */
function coatOf(look: Look, species: Species, roll = 0): Coat {
  const { ink, pale, single } = look;
  const n = (hue: number, level: number) => near(look, hue, level);
  const pink = single ? lerpColor(pale, ink, 0.4) : n(8, 0.66);
  const beak = single ? lerpColor(ink, pale, 0.5) : n(36, 0.7);
  const cream = single ? pale : lerpColor(pale, n(40, 0.8), 0.25);
  const grey = lerpColor(ink, pale, 0.58);
  const brown = lerpColor(n(24, 0.4), ink, 0.12);
  const make = (base: string, soft: string, mark: string, nose = pink): Coat => ({ species, base, soft, mark, pink: nose });
  switch (species) {
    case 'bear': return roll < 0.5 ? make(brown, light(look, brown, 0.55), ink) : roll < 0.75 ? make(cream, pale, brown) : make(lerpColor(ink, pale, 0.2), light(look, n(30, 0.6), 0.4), ink);
    case 'fox': case 'mongoose': return make(species === 'fox' ? n(18, 0.56) : lerpColor(n(30, 0.52), grey, 0.45), pale, ink);
    case 'cat': return roll < 0.35 ? make(n(28, 0.62), pale, n(20, 0.4)) : roll < 0.7 ? make(lerpColor(ink, pale, 0.16), pale, ink) : make(grey, pale, ink);
    case 'rabbit': return make(roll < 0.5 ? cream : light(look, brown, 0.3), pale, brown);
    case 'mouse': return make(grey, light(look, grey, 0.6), ink);
    case 'mole': return make(lerpColor(ink, pale, 0.25), light(look, grey, 0.4), ink);
    case 'pig': return make(light(look, pink, 0.4), pale, pink);
    case 'lion': return make(n(42, 0.72), cream, n(20, 0.42));
    case 'goat': return make(roll < 0.5 ? pale : light(look, brown, 0.35), cream, lerpColor(ink, n(36, 0.6), 0.55));
    case 'sheep': return make(lerpColor(ink, pale, 0.3), lerpColor(ink, pale, 0.45), pale);
    case 'cow': return make(roll < 0.5 ? pale : brown, light(look, pink, 0.5), cream);
    case 'dog': return make(roll < 0.5 ? cream : n(32, 0.6), pale, roll < 0.5 ? brown : lerpColor(ink, brown, 0.4));
    case 'monkey': return make(brown, light(look, n(30, 0.7), 0.45), ink);
    case 'elephant': return make(single ? grey : lerpColor(grey, n(215, 0.55), 0.35), pale, pale);
    case 'frog': return make(n(110, 0.56), light(look, n(90, 0.7), 0.4), ink);
    case 'croc': return make(n(130, 0.46), pale, ink);
    case 'badger': return make(grey, pale, lerpColor(ink, pale, 0.08));
    case 'penguin': return make(lerpColor(ink, pale, 0.12), pale, ink, beak);
    case 'owl': return make(light(look, brown, 0.15), cream, ink, beak);
    case 'duck': return make(roll < 0.5 ? pale : n(50, 0.8), pale, ink, beak);
    case 'hen': return make(roll < 0.6 ? pale : brown, pale, beak, n(4, 0.5));
    case 'camel': return make(lerpColor(n(36, 0.66), pale, 0.15), cream, lerpColor(brown, n(36, 0.6), 0.3));
    case 'horse': return make(roll < 0.5 ? brown : grey, light(look, roll < 0.5 ? brown : grey, 0.35), lerpColor(ink, pale, 0.1));
  }
}

// ── Ornament ─────────

type Print = 'plain' | 'stripes' | 'bars' | 'checks' | 'dots' | 'zigzag' | 'diamonds' | 'waves' | 'scales' | 'stars' | 'flowers' | 'tartan' | 'crosses' | 'rings';
const PRINTS: readonly Print[] = ['stripes', 'dots', 'zigzag', 'checks', 'diamonds', 'scales', 'bars', 'stars', 'waves', 'flowers', 'rings', 'tartan', 'crosses'];

const starTrace = (c: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  for (let i = 0; i < points * 2; i++) {
    const [px, py] = polar(i % 2 ? r * inner : r, turn + (i / points) * Math.PI, x, y);
    if (i) c.lineTo(px, py);
    else c.moveTo(px, py);
  }
  c.closePath();
};

/** Fills an area with ornament in one colour. Clip it first. The parts never get finer than some pixels. */
function printArea(pen: Pen, print: Print, [x0, y0, x1, y1]: Area, color: string, size: number, second = color) {
  if (print === 'plain') return;
  const { ctx, pixel } = pen;
  const g = Math.max(size, 6 / pixel);
  const [cols, rows] = [Math.ceil((x1 - x0) / g) + 1, Math.ceil((y1 - y0) / g) + 1];
  if (cols * rows > 6000) return;
  const each = (draw: (x: number, y: number, i: number, j: number) => void, fill = color) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) draw(x0 + (i + 0.5) * g, y0 + (j + 0.5) * g, i, j);
    ctx.fill();
  };
  const lines = (width: number, trace: (x: number, y: number, i: number) => void, upright: boolean, tone = color) => pen.stroke(tone, width, () => {
    for (let i = 0; i < (upright ? cols : rows); i++) trace(x0 + (i + 0.5) * g, y0 + (i + 0.5) * g, i);
  });
  if (print === 'stripes') for (let i = 0; i < cols; i++) pen.flat(i % 2 ? second : color, x0 + (i + 0.25) * g, y0, g * 0.5, y1 - y0);
  else if (print === 'bars') for (let j = 0; j < rows; j++) pen.flat(j % 2 ? second : color, x0, y0 + (j + 0.25) * g, x1 - x0, g * 0.5);
  else if (print === 'checks') each((x, y, i, j) => { if ((i + j) % 2) ctx.rect(x - g / 2, y - g / 2, g, g); });
  else if (print === 'dots') each((x, y, i, j) => {
    const cx = x + (j % 2 ? g / 2 : 0);
    ctx.moveTo(cx + g * 0.26, y);
    ctx.arc(cx, y, g * 0.26, 0, TAU);
  });
  else if (print === 'zigzag' || print === 'waves') lines(g * 0.3, (_, y) => {
    ctx.moveTo(x0, y);
    for (let k = 1; k <= cols * 2; k++) {
      const [x, up] = [x0 + (k * g) / 2, k % 2 ? -g * 0.42 : 0];
      if (print === 'zigzag') ctx.lineTo(x, y + up);
      else ctx.quadraticCurveTo(x - g / 4, y + (k % 2 ? -g * 0.34 : g * 0.34), x, y);
    }
  }, false);
  else if (print === 'diamonds') each((x, y, _, j) => {
    const cx = x + (j % 2 ? g / 2 : 0);
    ctx.moveTo(cx, y - g * 0.5);
    ctx.lineTo(cx + g * 0.34, y);
    ctx.lineTo(cx, y + g * 0.5);
    ctx.lineTo(cx - g * 0.34, y);
    ctx.closePath();
  });
  else if (print === 'scales') pen.stroke(color, g * 0.14, () => {
    for (let j = 0; j < rows * 2; j++) for (let i = 0; i <= cols; i++) {
      const [cx, cy] = [x0 + (i + (j % 2) * 0.5) * g, y0 + (j * g) / 2];
      ctx.moveTo(cx + g / 2, cy);
      ctx.arc(cx, cy, g / 2, 0, Math.PI);
    }
  });
  else if (print === 'stars') each((x, y, _, j) => starTrace(ctx, x + (j % 2 ? g / 2 : 0), y, g * 0.42));
  else if (print === 'rings') pen.stroke(color, g * 0.15, () => {
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const [cx, cy] = [x0 + (i + 0.5 + (j % 2) * 0.5) * g, y0 + (j + 0.5) * g];
      ctx.moveTo(cx + g * 0.3, cy);
      ctx.arc(cx, cy, g * 0.3, 0, TAU);
    }
  });
  else if (print === 'flowers') {
    each((x, y, _, j) => {
      const cx = x + (j % 2 ? g / 2 : 0);
      for (let k = 0; k < 5; k++) {
        const [px, py] = polar(g * 0.22, (k / 5) * TAU, cx, y);
        ctx.moveTo(px + g * 0.15, py);
        ctx.arc(px, py, g * 0.15, 0, TAU);
      }
    });
    each((x, y, _, j) => {
      const cx = x + (j % 2 ? g / 2 : 0);
      ctx.moveTo(cx + g * 0.11, y);
      ctx.arc(cx, y, g * 0.11, 0, TAU);
    }, second === color ? pen.look.pale : second);
  } else if (print === 'tartan') {
    for (let i = 0; i < cols; i++) pen.flat(withAlpha(color, 0.55), x0 + (i + 0.2) * g, y0, g * 0.42, y1 - y0);
    for (let j = 0; j < rows; j++) pen.flat(withAlpha(color, 0.55), x0, y0 + (j + 0.2) * g, x1 - x0, g * 0.42);
  } else if (print === 'crosses') pen.stroke(color, g * 0.16, () => {
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const [cx, cy, r] = [x0 + (i + 0.5 + (j % 2) * 0.5) * g, y0 + (j + 0.5) * g, g * 0.22];
      ctx.moveTo(cx - r, cy - r);
      ctx.lineTo(cx + r, cy + r);
      ctx.moveTo(cx + r, cy - r);
      ctx.lineTo(cx - r, cy + r);
    }
  });
}

/** An outline with ornament inside */
function printed(pen: Pen, base: string, trace: (c: Ctx) => void, area: Area, print: Print, color: string, size: number, second = color) {
  pen.form(base, trace);
  pen.clip(trace, () => printArea(pen, print, area, color, size, second));
}

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

interface BearPose {
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  head?: Dot;
  face?: -1 | 0 | 1;
  mood?: Mood;
  nod?: number;
  /** Leaves out legs and lower body, for bears that stand in something */
  sunk?: boolean;
}

function bear(pen: Pen, coat: Coat, pose: BearPose, seated = false) {
  const { look } = pen;
  const { base, soft } = coat;
  const { hands, feet, face = 0, mood, nod = 0, sunk = false } = pose;
  const drop = seated ? 0 : -0.14;
  const head = pose.head ?? [face * 0.05, -0.74 + drop];
  if (!seated && !sunk) for (const [i, [x, y]] of feet.entries()) {
    pen.limb(base, [[(i ? 0.1 : -0.1), drop - 0.1], [x, y - 0.05]], [0.11, 0.088]);
    pen.ball(base, x + (face || (i ? 1 : -1)) * 0.03, y - 0.035, 0.1, 0.06);
  }
  if (!sunk) pen.ball(base, -0.25 * (face || 0), drop - 0.12, 0.06);
  pen.blob(base, [[-0.13, drop - 0.58], [0.13, drop - 0.58], [0.25, drop - 0.3], [0.26, drop - 0.06], [0, drop + 0.02], [-0.26, drop - 0.06], [-0.25, drop - 0.3]]);
  pen.disc(soft, face * 0.06, drop - 0.24, 0.155, 0.2);
  if (seated) for (const [i, [x, y]] of feet.entries()) {
    pen.limb(base, [[(i ? 0.14 : -0.14), -0.08], [x, y - 0.02]], [0.1, 0.085]);
    pen.ball(base, x, y - 0.03, 0.085, 0.1);
    pen.disc(soft, x, y - 0.03, 0.045, 0.055);
  }
  for (const [i, [x, y]] of hands.entries()) {
    const from: Dot = [(i ? 0.17 : -0.17) * (face ? 0.6 : 1), drop - 0.46];
    const mid: Dot = [mix(from[0], x, 0.5) + (i ? 0.045 : -0.045) * (face ? 0 : 1), mix(from[1], y, 0.5) + 0.03];
    pen.limb(i || !face ? base : deep(look, base, 0.14), [from, mid, [x, y]], [0.08, 0.072, 0.062]);
  }
  pen.at(head[0], head[1], 0.24, (p) => beastHead(p, coat, face, mood), nod, false, 0.09);
}

/** The palette's colour closest to a hue, with one brightness for light palettes and one for dark ones */
const toner = (look: Look) => (hue: number, day: number, dark = day) => near(look, hue, look.night ? dark : day);

/** Clothes on an animal: the paws take the colour of the fur */
function dressBeast(look: Look, wear: Wear, coat: Coat): Wear {
  const top = distinct(coat.base, [wear.top, wear.trim, ...look.brights, look.pale, look.ink], 70);
  return { ...wear, beast: coat, skin: coat.base, top, trim: distinct(top, [wear.trim, look.pale, look.ink], 80), shoe: deep(look, coat.base, 0.35), hat: 'none' };
}

/** A cat's head with a radius of one */
function drawCatHead(pen: Pen, fur: string, dark: string, mood: 'open' | 'shut' | 'back' = 'open') {
  pen.poly(fur, [[-0.95, -0.2], [-0.85, -1.35], [-0.2, -0.85], [0.2, -0.85], [0.85, -1.35], [0.95, -0.2]]);
  pen.ball(fur, 0, 0, 1.02, 0.86);
  pen.facet(fur, [-0.8, -0.2], [-0.7, -0.95], [0.7, -0.95], [0.8, -0.2]);
  if (mood === 'back') return;
  for (const side of [-1, 1]) {
    if (mood === 'shut') pen.arc(dark, 0.12, side * 0.42, -0.08, 0.2, 0.2, Math.PI - 0.2);
    else pen.disc(dark, side * 0.42, -0.02, 0.13, 0.2);
    if (pen.pixel > 16) for (const dy of [0.22, 0.42]) pen.line(dark, 0.05, [side * 0.55, dy], [side * 1.25, dy + (dy - 0.32) * 0.8]);
  }
  pen.facet(near(pen.look, 350, 0.6), [-0.13, 0.22], [0.13, 0.22], [0, 0.38]);
}

function drawCat(pen: Pen, fur: string, dark: string, pose: 'sit' | 'sleep' | 'walk' | 'reach', nod = 0) {
  const { look } = pen;
  const head = (x: number, y: number, shut = false) => pen.at(x, y, 0.24, (h) => drawCatHead(h, fur, dark, shut ? 'shut' : 'open'), nod, false, 0.1);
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

/** Middle of the hole in the vault */
const HOLE = -1.09;

/** The sun is the same for everybody: so far a beam moves aside for each unit it falls */
const SLOPE = 0.46;

/** Where the beam through the hole of a bay has got to at this height */
const along = (y: number) => (y - HOLE) * SLOPE;

// ── Quilts and pillows ─────────

interface Shop {
  look: Look;
  cloths: readonly string[];
  feather: string;
  shade: string;
  bill: string;
  wood: string;
  gold: string;
  /** How far everything is blown up, 0 to 1 */
  puff: number;
  customers: number;
}

interface Cloth {
  base: string;
  print: Print;
  mark: string;
  second: string;
}

function clothOf({ look, cloths }: Shop, k: number): Cloth {
  const base = cloths[wrap(k, cloths.length)];
  const mark = distinct(base, k % 2 ? [look.pale, look.ink] : [cloths[wrap(k + 2, cloths.length)], look.pale, look.ink], 80);
  return { base, print: PRINTS[wrap(k * 5, PRINTS.length)], mark, second: distinct(base, [cloths[wrap(k + 3, cloths.length)], look.pale], 70) };
}

/** A swollen quilt that lies on y = 0. Every seam pulls the cloth in, everything between the seams bulges. */
function quilt(pen: Pen, shop: Shop, k: number, w: number, h: number, sag = 0) {
  const { look, puff } = shop;
  const { base, print, mark, second } = clothOf(shop, k);
  const cells = Math.max(3, Math.round(w / 0.3));
  const step = w / cells;
  const bulge = 0.03 + puff * 0.075;
  const tall = h * (0.72 + puff * 0.36);
  const lift = (x: number) => -Math.sin(((x + w / 2) / w) * Math.PI) * sag;
  const trace = (c: Ctx) => {
    c.moveTo(-w / 2, -tall * 0.12);
    c.bezierCurveTo(-w / 2 - bulge * 1.4, -tall * 0.2, -w / 2 - bulge * 1.4, -tall * 0.75, -w / 2, -tall * 0.86);
    for (let i = 0; i < cells; i++) {
      const x = -w / 2 + i * step;
      c.quadraticCurveTo(x + step / 2, -tall - bulge * 1.5 + lift(x + step / 2), x + step, -tall * 0.88 + lift(x + step));
    }
    c.bezierCurveTo(w / 2 + bulge * 1.4, -tall * 0.75, w / 2 + bulge * 1.4, -tall * 0.2, w / 2, -tall * 0.12);
    for (let i = cells; i > 0; i--) {
      const x = -w / 2 + i * step;
      c.quadraticCurveTo(x - step / 2, bulge * 0.9 + lift(x - step / 2) * 0.6, x - step, -tall * 0.05 + lift(x - step) * 0.6);
    }
    c.closePath();
  };
  pen.form(base, trace);
  if (pen.pixel < 26) return;
  pen.clip(trace, () => {
    printArea(pen, print, [-w / 2 - 0.12, -tall - sag - 0.14, w / 2 + 0.12, 0.12], mark, 0.17, second);
    const [seam, shine] = [deep(look, base, 0.55), withAlpha(look.pale, 0.42)];
    const boxes = wrap(k, 3) !== 1;
    for (let i = 0; i <= cells; i++) {
      const x = -w / 2 + i * step;
      if (i < cells) {
        pen.limb(shine, [[x + step * 0.3, -tall * 0.92 + lift(x + step / 2)], [x + step * 0.62, -tall * 0.96 + lift(x + step / 2)]], [0.016, 0.022], 0);
        if (boxes) pen.limb(shine, [[x + step * 0.28, -tall * 0.38 + lift(x + step / 2) * 0.8], [x + step * 0.56, -tall * 0.41 + lift(x + step / 2) * 0.8]], [0.012, 0.017], 0);
        pen.disc(withAlpha(look.ink, 0.16), x + step / 2, lift(x + step / 2) * 0.6, step * 0.42, tall * 0.13);
      }
      if (i > 0 && i < cells) pen.curve(seam, 0.018, [[x, -tall * 0.9 + lift(x)], [x + 0.022, -tall * 0.68 + lift(x) * 0.9], [x, -tall * 0.47 + lift(x) * 0.8], [x + 0.022, -tall * 0.26 + lift(x) * 0.7], [x, lift(x) * 0.6]]);
    }
    if (boxes) {
      pen.curve(seam, 0.018, Array.from({ length: cells * 2 + 1 }, (_, i): Dot => {
        const x = -w / 2 + (i * step) / 2;
        return [x, -tall * 0.47 + lift(x) * 0.8 + (i % 2 ? 0.02 : 0)];
      }));
      for (let i = 1; i < cells; i++) pen.ball(mark, -w / 2 + i * step, -tall * 0.47 + lift(-w / 2 + i * step) * 0.8, 0.021, undefined, 0, 0.012);
    }
  });
}

/** A fat pillow with four ears around the origin */
function pillow(pen: Pen, shop: Shop, k: number, w: number, h: number) {
  const { base, print, mark, second } = clothOf(shop, k);
  const { look, puff } = shop;
  const b = 0.55 + puff * 0.3;
  const trace = (c: Ctx) => {
    const [x, y] = [w / 2 + 0.05, h / 2 + 0.05];
    c.moveTo(-x, -y);
    c.bezierCurveTo(-w * 0.3, -h * 0.4 - h * 0.12 * b, w * 0.3, -h * 0.4 - h * 0.12 * b, x, -y);
    c.bezierCurveTo(w * 0.42 + w * 0.05 * b, -h * 0.25, w * 0.42 + w * 0.05 * b, h * 0.25, x, y);
    c.bezierCurveTo(w * 0.3, h * 0.4 + h * 0.12 * b, -w * 0.3, h * 0.4 + h * 0.12 * b, -x, y);
    c.bezierCurveTo(-w * 0.42 - w * 0.05 * b, h * 0.25, -w * 0.42 - w * 0.05 * b, -h * 0.25, -x, -y);
    c.closePath();
  };
  printed(pen, base, trace, [-w / 2 - 0.1, -h * 0.75, w / 2 + 0.1, h * 0.7], print, mark, 0.15, second);
  const seam = deep(look, base, 0.5);
  for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) pen.curve(seam, 0.016, [[sx * w * 0.47, sy * h * 0.45], [sx * w * 0.36, sy * h * 0.34], [sx * w * 0.31, sy * h * 0.2]]);
  pen.limb(withAlpha(look.pale, 0.45), [[-w * 0.26, -h * 0.4], [0, -h * 0.46], [w * 0.12, -h * 0.44]], [0.012, 0.028, 0.01], 0);
}

function feather(pen: Pen, { feather: white, shade }: Shop, x: number, y: number, r: number, turn: number) {
  pen.at(x, y, r, (p) => {
    p.blob(white, [[-1, 0.1], [-0.5, -0.32], [0.3, -0.36], [1, -0.05], [0.35, 0.26], [-0.45, 0.3]]);
    if (p.pixel > 7) p.curve(shade, 0.09, [[-1.35, 0.2], [-0.4, 0.02], [0.7, -0.06]]);
  }, turn, false, 0.12);
}

// ── Geese in aprons, a little more than one unit tall, on y = 0, looking to the right ─────────

interface Goose {
  hands: readonly [Dot, Dot];
  mood?: 'calm' | 'proud' | 'shout' | 'busy';
  /** Bows or stretches the neck */
  bow?: number;
  apron: Cloth;
  cap?: string;
  seated?: boolean;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
}

function goose(pen: Pen, shop: Shop, { hands, mood = 'calm', bow = 0, apron, cap, seated = false, held }: Goose) {
  const { look, feather: white, shade, bill } = shop;
  const wing = (i: 0 | 1) => {
    const [x, y] = hands[i];
    const from: Dot = [i ? 0.02 : 0.06, -0.62];
    const reach = Math.atan2(y - from[1], x - from[0]);
    const color = i ? white : shade;
    const mid: Dot = [mix(from[0], x, 0.5) - Math.sin(reach) * -0.05, mix(from[1], y, 0.5) + 0.06];
    for (const s of [-0.5, 0.5, 0]) pen.limb(color, [mid, [x + Math.cos(reach + s) * 0.06, y + Math.sin(reach + s) * 0.06]], [0.07, 0.03]);
    pen.limb(color, [from, mid, [x, y]], [0.1, 0.09, 0.05]);
    if (pen.pixel > 60) for (const t of [0.45, 0.7]) pen.arc(deep(look, white, 0.3), 0.014, mix(from[0], x, t), mix(from[1], y, t) + 0.03, 0.05, reach - 1, reach + 1);
    const thing = held?.[i];
    if (thing) pen.at(x, y, 1, thing);
  };
  if (!seated) for (const x of [-0.09, 0.09]) {
    pen.limb(bill, [[x, -0.18], [x + 0.01, -0.02]], [0.026]);
    pen.poly(bill, [[x - 0.03, -0.035], [x + 0.15, -0.01], [x + 0.13, 0.015], [x - 0.04, 0.015]]);
  }
  wing(0);
  pen.blob(white, [[-0.52, -0.56], [-0.36, -0.42], [-0.3, -0.6], [-0.1, -0.78], [0.14, -0.74], [0.27, -0.48], [0.22, -0.22], [0, -0.1], [-0.24, -0.16], [-0.38, -0.34]]);
  const head: Dot = [0.13 + bow * 0.24, -1.12 + Math.abs(bow) * 0.12 - (mood === 'proud' ? 0.06 : 0)];
  pen.limb(white, [[0.04, -0.62], [0.16 + bow * 0.08, -0.82], [0.06 + bow * 0.18, -0.98], head], [0.16, 0.09, 0.07, 0.09]);
  // Apron
  const bib = (c: Ctx) => traceSmooth(c, [[0.06, -0.72], [0.2, -0.7], [0.27, -0.5], [0.25, -0.26], [0.1, -0.13], [-0.12, -0.16], [-0.1, -0.42]]);
  printed(pen, apron.base, bib, [-0.2, -0.8, 0.34, -0.08], apron.print, apron.mark, 0.1, apron.second);
  pen.curve(apron.base, 0.03, [[-0.1, -0.42], [-0.24, -0.4], [-0.33, -0.36]]);
  pen.curve(apron.base, 0.026, [[0.06, -0.72], [0.02, -0.8], [0.13, -0.86]]);
  pen.at(head[0], head[1], 1, (p) => {
    p.ball(white, 0, 0, 0.115, 0.105);
    p.disc(white, -0.02, 0.05, 0.08, 0.07);
    if (mood === 'shout') {
      p.poly(bill, [[0.07, -0.07], [0.31, -0.1], [0.09, 0.01]]);
      p.poly(bill, [[0.07, 0.02], [0.27, 0.09], [0.05, 0.075]]);
    } else {
      p.blob(bill, [[0.07, -0.06], [0.2, -0.035], [0.3, 0.015], [0.2, 0.045], [0.06, 0.06]]);
      p.line(deep(look, bill, 0.5), 0.012, [0.1, 0.012], [0.24, 0.018]);
    }
    if (mood === 'proud') p.arc(look.ink, 0.02, 0.02, -0.03, 0.032, 0.1, Math.PI - 0.1);
    else p.disc(look.ink, 0.025, -0.03, 0.019, 0.026);
    if (cap) {
      p.form(cap, (c) => { c.moveTo(-0.12, -0.05); c.bezierCurveTo(-0.16, -0.25, 0.12, -0.25, 0.1, -0.075); c.closePath(); });
      p.limb(light(look, cap, 0.5), [[-0.125, -0.055], [0.11, -0.08]], [0.022]);
      p.ball(light(look, cap, 0.5), -0.03, -0.22, 0.034);
    }
  }, mood === 'proud' ? -0.18 : bow * 0.3);
  wing(1);
}

// ── What goes on in the shop, about two units wide ─────────

interface Scene {
  shop: Shop;
  k: number;
  wear: (i: number) => Wear;
  /** A customer that may be an animal */
  guest: (i: number) => Wear;
  here: (i: number) => boolean;
  apron: (i: number) => Pick<Goose, 'apron' | 'cap'>;
  own: readonly number[];
}

const heap = (pen: Pen, shop: Shop, k: number, x: number, sizes: readonly (readonly [number, number])[]): number => {
  let y = 0;
  for (const [i, [w, h]] of sizes.entries()) {
    pen.at(x + (i % 2 ? 0.05 : -0.04), y, 1, (p) => quilt(p, shop, k + i, w, h));
    y -= h * (0.72 + shop.puff * 0.36) * 0.93;
  }
  return y;
};

const SCENES: readonly ((pen: Pen, scene: Scene) => void)[] = [
  // Sits on the finest and does not sell it
  (pen, { shop, k, wear, here, apron }) => {
    const { gold, look } = shop;
    const top = heap(pen, shop, k, -0.3, [[1.5, 0.34], [1.36, 0.32], [1.22, 0.32], [1.08, 0.34]]);
    pen.at(-0.32, top + 0.12, 1, (p) => {
      goose(p, shop, { ...apron(0), hands: [[0.42, -0.72], [-0.34, -0.34]], mood: 'proud', seated: true });
      p.poly(gold, [[0.02, -1.26], [-0.02, -1.44], [0.07, -1.35], [0.13, -1.47], [0.19, -1.35], [0.28, -1.42], [0.22, -1.25]]);
    });
    if (here(0)) pen.at(0.86, 0, 1, (p) => drawPerson(p, wear(0), posed('hold', { hands: [[0.2, -0.9], [0.27, -0.84]], face: 1, mood: 'open', nod: -0.25 }), { held: [null, (h) => {
      h.blob(shop.wood, [[-0.06, -0.02], [0.03, -0.12], [0.12, -0.02], [0.1, 0.1], [-0.04, 0.1]]);
      for (const [x, y] of [[0, -0.16], [0.08, -0.2], [0.04, -0.27]]) h.ball(gold, x, y, 0.035, undefined, 0, 0.012);
    }] }), 0, true);
  },
  // Filled on the spot
  (pen, { shop, k, guest, here, apron, own }) => {
    const { wood, look, feather: white } = shop;
    const wide = 1.1 + shop.puff * 0.34;
    pen.at(0.42, 0, 1, (p) => quilt(p, shop, k, wide, 0.62, 0.22 * shop.puff));
    // Barrel with down, bellows and a hose
    pen.box(wood, -1.02, -0.5, 0.42, 0.5, 0.05);
    for (const y of [-0.4, -0.14]) pen.line(deep(look, wood, 0.4), 0.03, [-1.02, y], [-0.6, y]);
    for (const [x, y, r] of [[-0.94, -0.54, 0.09], [-0.81, -0.6, 0.12], [-0.68, -0.54, 0.09]]) pen.ball(white, x, y, r);
    pen.limb(shop.cloths[wrap(k + 3, shop.cloths.length)], [[-0.62, -0.24], [-0.42, -0.1], [-0.2, -0.34], [-0.08, -0.36]], [0.05, 0.05, 0.05, 0.034]);
    pen.at(-0.42, 0, 1, (p) => goose(p, shop, { ...apron(0), hands: [[0.24, -0.42], [0.2, -0.36]], mood: 'busy', bow: 0.6 }));
    if (here(0)) pen.at(0.5, -0.76 - shop.puff * 0.18, 0.86, (p) => drawPerson(p, guest(0), posed('sitFront', { hands: [[-0.24, -0.52], [0.24, -0.52]], feet: [[-0.2, 0.08], [0.2, 0.08]], mood: 'laugh' })));
    for (let i = 0; i < 5; i++) feather(pen, shop, -0.84 + (i - 2) * 0.13, -0.84 - wrap(own[3] * 5 + i * 0.37, 0.6), 0.075, i * 1.7);
  },
  // Is this customer soft enough?
  (pen, { shop, k, guest, here, apron }) => {
    const { wood, look, gold } = shop;
    pen.at(0.32, 0, 1, (p) => {
      p.box(wood, -0.26, -0.13, 0.52, 0.13, 0.03);
      const coat = coatOf(look, (['bear', 'pig', 'sheep'] as const)[wrap(k, 3)], 0.3);
      p.at(0, -0.12, 1.16, (q) => bear(q, coat, { hands: [[-0.36, -0.5], [0.36, -0.5]], feet: [[-0.13, 0], [0.13, 0]], face: 0, mood: 'laugh' }));
    });
    pen.at(-0.44, 0, 1, (p) => goose(p, shop, { ...apron(0), hands: [[0.34, -0.66], [0.58, -0.56]], mood: 'busy', bow: 0.5 }));
    pen.at(1.0, 0, 0.94, (p) => goose(p, shop, { ...apron(1), hands: [[0.3, -0.62], [0.22, -0.56]], held: [(h) => {
      h.at(0.02, -0.06, 1, (q) => { q.box(wood, -0.12, -0.17, 0.24, 0.32, 0.02); q.flat(look.pale, -0.09, -0.12, 0.18, 0.24); for (const y of [-0.07, 0, 0.07]) q.line(gold, 0.018, [-0.06, y], [0.06, y]); }, 0.2);
    }, null] }), 0, true);
    if (here(1)) pen.at(-1.02, 0, 0.92, (p) => drawPerson(p, guest(1), posed('hold', { hands: [[0.1, -0.56], [0.14, -0.52]], mood: 'open' }), { held: [null, (h) => pillow(h, shop, k + 4, 0.44, 0.3)] }));
  },
  // Only the shoes are left
  (pen, { shop, k, wear, here, apron }) => {
    const { look } = shop;
    const boy = wear(0);
    pen.at(0.02, -0.46, 1, (p) => pillow(p, shop, k, 1.36, 0.82));
    pen.at(0.02, -0.6, 1, (p) => {
      p.disc(deep(look, clothOf(shop, k).base, 0.6), 0, 0, 0.23, 0.1);
      for (const s of [-1, 1]) {
        const [x, y] = [s * 0.16, -0.44 - (s > 0 ? 0.06 : 0)];
        p.limb(boy.low, [[s * 0.08, 0.05], [s * 0.1, -0.2], [x, y]], [0.066, 0.058, 0.048]);
        p.limb(distinct(boy.low, [look.pale, look.ink], 60), [[x - s * 0.02, y + 0.05], [x, y]], [0.045]);
        p.blob(boy.shoe, [[x - 0.05, y + 0.03], [x - 0.06, y - 0.08], [x + s * 0.05, y - 0.11], [x + s * 0.2, y - 0.08], [x + s * 0.2, y - 0.01], [x + 0.05, y + 0.03]]);
      }
      p.limb(clothOf(shop, k).base, [[-0.24, 0.05], [0, 0.11], [0.24, 0.05]], [0.05]);
    });
    if (here(0)) pen.at(-0.96, 0, 1, (p) => drawPerson(p, { ...wear(1), legs: 'skirt' }, posed('point', { hands: [[0.08, -0.86], [0.32, -0.8]], mood: 'open' })));
    pen.at(0.98, 0, 1, (p) => goose(p, shop, { ...apron(0), hands: [[0.3, -0.7], [0.42, -0.58]], mood: 'shout' }), 0, true);
  },
  // Up at the shelves
  (pen, { shop, k, guest, here, apron }) => {
    const { wood } = shop;
    for (const [i, y] of [-1.16, -0.52].entries()) {
      for (const [j, x] of [0.02, 0.42, 0.82].entries()) pen.at(x, y - 0.15, 1, (p) => {
        const { base, mark } = clothOf(shop, k + i * 3 + j);
        p.ball(base, 0, 0, 0.17, 0.155);
        for (const r of [0.115, 0.065]) p.stroke(mark, 0.026, (c) => c.ellipse(0, 0, r, r * 0.92, 0, 0, TAU));
        p.disc(mark, 0, 0, 0.022);
      });
      pen.box(wood, -0.24, y, 1.34, 0.07, 0.02);
    }
    const [x0, x1] = [-0.64, -0.3];
    for (const x of [x0, x1]) pen.limb(wood, [[x, 0.02], [x + 0.16, -1.36]], [0.03]);
    for (let i = 0; i < 6; i++) pen.limb(wood, [[x0 + 0.02 + i * 0.024, -0.16 - i * 0.21], [x1 + 0.02 + i * 0.024, -0.16 - i * 0.21]], [0.022]);
    pen.at(-0.46, -0.62, 0.92, (p) => goose(p, shop, { ...apron(0), hands: [[-0.46, -0.58], [0.36, -0.66]], held: [(h) => pillow(h, shop, k + 7, 0.46, 0.32), null] }));
    if (here(0)) pen.at(-1.0, 0, 1, (p) => drawPerson(p, guest(0), posed('cheer', { mood: 'open', hands: [[-0.1, -1.1], [0.16, -1.1]] })));
    if (here(1)) pen.at(0.6, 0, 0.72, (p) => drawPerson(p, { ...guest(1), child: true }, posed('stand', { hands: [[-0.2, -0.6], [0.2, -0.6]], mood: 'smile' })));
  },
  // Trying them out
  (pen, { shop, k, wear, guest, here, apron, own }) => {
    const { look } = shop;
    const top = heap(pen, shop, k, 0.1, [[1.62, 0.36], [1.5, 0.34]]);
    // One has decided
    pen.at(-0.42, top + 0.02, 1, (p) => {
      p.ball(shop.feather, 0, -0.1, 0.26, 0.13);
      const sleeper = guest(0);
      p.at(0.05, -0.24, 0.17, (h) => (sleeper.beast ? beastHead(h, sleeper.beast, 0, 'sleep') : drawHead(h, sleeper, 0, 'sleep')), -0.5, false, 0.11);
      p.at(0.6, -0.0, 1, (q) => quilt(q, shop, k + 5, 0.92, 0.26, 0.12));
      for (const [i, r] of [0.03, 0.045, 0.065].entries()) p.ball(look.pale, 0.2 + i * 0.12, -0.52 - i * 0.12, r);
    });
    if (here(1)) pen.at(0.62, top - 0.5 - own[4] * 0.12, 0.8, (p) => drawPerson(p, { ...wear(1), child: true }, { hip: [0, -0.5], neck: [0, -0.8], hands: [[-0.3, -1.0], [0.3, -1.0]], feet: [[-0.2, -0.22], [0.22, -0.28]], face: 0, mood: 'laugh' }));
    pen.at(-1.02, 0, 0.98, (p) => goose(p, shop, { ...apron(0), hands: [[0.3, -0.78], [0.1, -0.44]], mood: 'calm' }));
  },
  // It suits you
  (pen, { shop, k, wear, here, apron }) => {
    const { wood, look } = shop;
    pen.form(wood, (c) => c.ellipse(0.66, -0.72, 0.4, 0.68, 0, 0, TAU));
    const glass = lerpColor(look.pale, shop.shade, 0.5);
    pen.disc(glass, 0.66, -0.72, 0.33, 0.6);
    pen.facet(withAlpha(look.pale, 0.7), [0.44, -0.5], [0.72, -1.2], [0.82, -1.18], [0.52, -0.38]);
    for (const x of [0.4, 0.92]) pen.limb(wood, [[x, -0.24], [x, 0]], [0.034]);
    const lady = wear(0);
    pen.at(0.02, 0, 1.06, (p) => {
      drawPerson(p, lady, posed('stand', { face: 1, hands: [[-0.1, -0.5], [0.14, -0.56]], mood: 'smile' }));
      const { base, print, mark, second } = clothOf(shop, k);
      const cape = (c: Ctx) => {
        c.moveTo(0.07, -0.8);
        c.bezierCurveTo(-0.2, -0.88, -0.36, -0.5, -0.4, -0.14);
        for (let i = 0; i < 4; i++) c.quadraticCurveTo(-0.4 + i * 0.14 + 0.06, 0.03, -0.4 + (i + 1) * 0.14, -0.08);
        c.bezierCurveTo(0.2, -0.4, 0.06, -0.6, 0.07, -0.8);
      };
      printed(p, base, cape, [-0.46, -0.9, 0.26, 0.04], print, mark, 0.13, second);
      p.clip(cape, () => { for (const y of [-0.62, -0.42, -0.22]) p.curve(deep(look, base, 0.5), 0.018, [[-0.44, y], [-0.16, y + 0.06], [0.2, y]]); });
      p.at(0.02, -0.97, 0.128, (h) => drawHead(h, lady, 1, 'smile'), 0, false, 0.13);
    });
    pen.at(-0.74, 0, 1, (p) => goose(p, shop, { ...apron(0), hands: [[0.42, -0.86], [0.44, -0.3]], bow: 0.3, held: [(h) => {
      h.limb(shop.gold, [[0, 0], [0.03, 0.3], [0.02, 0.56]], [0.03]);
      for (let i = 0; i < 6; i++) h.line(look.ink, 0.014, [0, 0.05 + i * 0.09], [0.04, 0.05 + i * 0.09]);
    }, null] }));
    if (here(1)) pen.at(1.22, 0, 0.9, (p) => drawPerson(p, wear(1), posed('cheer', { hands: [[-0.1, -0.7], [0.06, -0.7]], mood: 'laugh' })));
  },
  // Delivery
  (pen, { shop, k, guest, here, apron }) => {
    const { look } = shop;
    pen.at(-0.42, 0, 1.04, (p) => {
      goose(p, shop, { ...apron(0), hands: [[0.44, -0.62], [0.5, -0.56]], mood: 'busy', bow: -0.3 });
      for (const [i, [x, y, t]] of ([[0.54, -0.74, 0.04], [0.58, -1.04, -0.08], [0.52, -1.32, 0.1], [0.62, -1.58, -0.12]] as const).entries()) p.at(x, y, 1, (q) => pillow(q, shop, k + i * 2, 0.62 - i * 0.06, 0.32), t);
      p.at(0.66, -1.72, 0.7, (q) => drawCat(q, near(look, 28, 0.6), look.ink, 'sleep'), 0, false, 0.022);
    });
    if (here(0)) pen.at(0.94, 0, 1, (p) => drawPerson(p, guest(0), posed('look', { hands: [[0.24, -0.98], [0.3, -0.74]], mood: 'open' })), 0, true);
  },
];

const GUESTS: readonly Species[] = ['sheep', 'fox', 'rabbit', 'cat', 'mouse', 'bear', 'badger', 'pig', 'dog', 'frog'];

// scheme-mode: semantic — the walls are calm tones of the palette, geese and feathers its palest one
export const whippedDuvetGeese: PatternGenerator = {
  name: 'whipped-duvet-geese',
  displayName: 'Whipped Duvet Geese',
  description:
    'Geese have opened a bed shop: quilts are filled on the spot, a customer is tested for softness, feathers fall like snow, one goose sits on the finest and will not sell it, and a boy has vanished in a pillow, only his shoes are left.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const quiltSize = getParam(options, paramDefs, 'quiltSize');
    const stuffing = getParam(options, paramDefs, 'stuffing');
    const customers = getParam(options, paramDefs, 'customers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.245, 44) * quiltSize;
    const [slideX, slideY, firstScene, firstCloth, firstWall] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const airAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.018);
    const tone = toner(look);

    const cloths = single ? [0.34, 0.6, 0.26, 0.48, 0.72].map((level) => toned(look, brights[0], level)) : [near(look, 5, 0.54), near(look, 44, 0.74), near(look, 205, 0.44), near(look, 335, 0.6), near(look, 150, 0.46), near(look, 280, 0.44), near(look, 24, 0.62)];
    const white = single ? pale : lerpColor(pale, near(look, 44, 0.86), 0.08);
    const shop: Shop = {
      look,
      cloths,
      feather: white,
      shade: lerpColor(white, ink, 0.18),
      bill: single ? toned(look, brights[0], 0.5) : near(look, 30, 0.64),
      wood: single ? toned(look, brights[0], 0.4) : near(look, 28, 0.46),
      gold: single ? toned(look, brights[0], 0.76) : near(look, 44, 0.76),
      puff: stuffing,
      customers,
    };
    const walls = single ? [0.56, 0.48].map((level) => toned(look, brights[0], night ? level - 0.3 : level + 0.1)) : [tone(180, 0.6, 0.28), tone(345, 0.68, 0.3), tone(215, 0.6, 0.27), tone(40, 0.7, 0.3)];

    const [wide, high] = [2.36, 2.24];
    const [offX, offY] = [(slideX - 0.5) * wide, (slideY - 0.5) * high + 0.8];
    const r0 = Math.floor((-halfY - offY) / high);
    const r1 = Math.ceil((halfY - offY + 2.4) / high);
    for (let row = r0; row <= r1; row++) {
      const base = offY + row * high;
      if (base + 0.5 < -halfY || base - high - 0.3 > halfY) continue;
      const wall = walls[wrap(row + Math.floor(firstWall * 12), walls.length)];
      const top = base - high + 0.36;
      pen.flat(wall, -halfX, top, halfX * 2, high);
      const shift = offX + wrap(row, 2) * wide * 0.5;
      // Wallpaper: stripes with small diamonds
      const paper = night ? light(look, wall, 0.08) : light(look, wall, 0.16);
      const [p0, p1] = span(halfX, shift, 0.44);
      for (let i = p0; i <= p1; i++) {
        pen.flat(paper, shift + i * 0.44, top, 0.2, high);
        if (pen.pixel > 40) for (let j = 0; j < 5; j++) pen.facet(paper, [shift + i * 0.44 + 0.32, top + 0.2 + j * 0.42], [shift + i * 0.44 + 0.36, top + 0.27 + j * 0.42], [shift + i * 0.44 + 0.32, top + 0.34 + j * 0.42], [shift + i * 0.44 + 0.28, top + 0.27 + j * 0.42]);
      }
      // Feathers fall like snow
      const [a0, a1] = span(halfX, shift, 0.52);
      for (let i = a0; i <= a1; i++) for (let j = 0; j < 4; j++) {
        const [u, v, s, t, on] = rolls(airAt(i, row * 5 + j), 5);
        if (on > 0.16 + stuffing * 0.5) continue;
        feather(pen, shop, shift + (i + u) * 0.52, top + 0.12 + (j + v) * 0.42, 0.05 + s * 0.035, t * TAU);
      }
      const [c0, c1] = span(halfX, shift, wide);
      const cells = Array.from({ length: c1 - c0 + 1 }, (_, i) => {
        const col = c0 + i;
        return { col, own: rolls(cellAt(col, row), 14), serial: col + row * 3, x: shift + col * wide };
      });
      // The floor is stock as well
      for (const half of [0, 1]) {
        const [g0, g1] = span(halfX, shift, 1.7);
        for (let i = g0; i <= g1; i++) if (wrap(i, 2) === half) pen.at(shift + i * 1.7, base + 0.46, 1, (p) => quilt(p, shop, i * 3 + row * 7 + Math.floor(firstCloth * 40), 1.86, 0.5));
      }
      const clothBase = Math.floor(firstCloth * 40);
      for (const { col, own, serial, x } of cells) {
        if (x < -halfX - 1.6 || x > halfX + 1.6) continue;
        const wear = (i: number): Wear => {
          const roll = wearAt(col * 9 + i, row);
          const w = wearOf(look, roll, wall, cloths);
          const [a, b] = rolls(roll, 2);
          return { ...w, hat: a < 0.5 ? 'none' : (['cap', 'straw', 'band', 'bobble'] as const)[Math.floor(b * 4)] };
        };
        const guest = (i: number): Wear => {
          const roll = wearAt(col * 9 + i, row + 5003);
          const [a, b, c] = rolls(roll, 3);
          const w = wear(i);
          return a < 0.62 ? dressBeast(look, w, coatOf(look, GUESTS[Math.floor(b * GUESTS.length)], c)) : w;
        };
        const scene: Scene = {
          shop,
          k: serial * 4 + clothBase,
          own,
          wear,
          guest,
          here: (i) => wrap(own[6] + i * 0.41, 1) < customers,
          apron: (i) => ({ apron: clothOf(shop, serial * 4 + clothBase + 2 + i * 3), cap: own[7 + i] < 0.55 ? cloths[wrap(serial + i + 1, cloths.length)] : undefined }),
        };
        pen.at(x, base, 1, (p) => SCENES[wrap(serial + Math.floor(firstScene * SCENES.length), SCENES.length)](p, scene), 0, own[8] < 0.4);
      }
    }
    ctx.restore();
  },
};
