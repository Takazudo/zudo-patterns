import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hillSize', label: 'Hill Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'pickers', label: 'Pickers', min: 0.35, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'mist', label: 'Mist', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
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
  leafy: string;
  wood: string;
  cane: string;
  gold: string;
  red: string;
  mist: string;
  /** Colours for clothes, away from the greens of the hills */
  cloths: readonly string[];
}

// ── Hills ─────────

interface Hill {
  x: number;
  /** Where the foot of the hill lies */
  base: number;
  high: number;
  /** Half of the width */
  wide: number;
  /** Distance of the rows */
  step: number;
  /** The rows run a little up or down across the hill */
  slant: number;
  tone: string;
  /** A path takes the place of this row, or none at -1 */
  path: number;
  pathWide: number;
}

/** Height of the hill's outline at a distance from its middle, 0 to 1 */
const swell = (u: number) => {
  const cos = Math.cos(Math.min(1, Math.abs(u)) * Math.PI * 0.5);
  return cos * 0.45 + cos * cos * 0.55;
};
const ridge = (hill: Hill, x: number) => hill.base - hill.high * swell((x - hill.x) / hill.wide);
/** Line of a row on the hill. Row 0 is the outline; a path pushes the rows below it down. */
const rowLine = (hill: Hill, row: number, x: number) =>
  ridge(hill, x) + row * hill.step + (hill.path >= 0 && row > hill.path ? hill.pathWide : 0) + (row ? hill.slant * (x - hill.x) : 0);

function traceHill(c: Ctx, hill: Hill) {
  c.moveTo(hill.x - hill.wide, hill.base + 0.9);
  for (let i = 0; i <= 28; i++) {
    const x = hill.x + (i / 14 - 1) * hill.wide;
    c.lineTo(x, ridge(hill, x));
  }
  c.lineTo(hill.x + hill.wide, hill.base + 0.9);
  c.closePath();
}

/** One row of round, clipped bushes, seen a little from above */
function teaRow(pen: Pen, kit: Kit, hill: Hill, row: number, [left, right, high, low]: readonly [number, number, number, number]) {
  const { ctx, look, pixel } = pen;
  const { step, x: cx, wide } = hill;
  const gap = step * 0.7;
  const sunny: Dot[] = [];
  const shady: Dot[] = [];
  // One side of the hill lies in the shade
  const edge = cx + wide * (0.34 + 0.07 * Math.sin(row * 1.7 + cx));
  const phase = (row % 2) * 0.5;
  for (let i = Math.floor((Math.max(left, cx - wide) - cx) / gap) - 1; (i + phase) * gap + cx < Math.min(right, cx + wide) + gap; i++) {
    const x = cx + (i + phase) * gap;
    const y = rowLine(hill, row, x);
    // A slanted row can leave the hill, and much of a hill lies outside the picture
    if (Math.abs(x - cx) < wide && y > high && y < low && y > ridge(hill, x) - step * 0.1) (x > edge ? shady : sunny).push([x, y]);
  }
  const rim = Math.max(step * 0.05, 1 / pixel);
  for (const [spots, tone] of [[sunny, hill.tone], [shady, deep(look, hill.tone, look.night ? 0.24 : 0.17)]] as const) {
    if (spots.length === 0) continue;
    const fill = (color: string, dx: number, dy: number, rx: number, ry: number) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      for (const [x, y] of spots) {
        ctx.moveTo(x + dx + rx, y + dy);
        ctx.ellipse(x + dx, y + dy, rx, ry, 0, 0, TAU);
      }
      ctx.fill();
    };
    const body = row % 2 ? deep(look, tone, 0.1) : light(look, tone, 0.08);
    // The dark gap between two rows, then the hedge, then the light on its top
    fill(deep(look, tone, 0.62), 0, step * 0.55, step * 0.62 + rim, step * 0.68 + rim);
    if (step * pixel > 9) fill(deep(look, body, 0.26), 0, step * 0.42, step * 0.5, step * 0.4);
    fill(body, 0, step * 0.32, step * 0.48, step * 0.3);
    if (step * pixel > 9) fill(light(look, body, 0.26), -step * 0.04, step * 0.17, step * 0.3, step * 0.13);
    if (step * pixel > 22) {
      // Two leaves and a bud
      ctx.strokeStyle = lerpColor(tone, kit.gold, 0.55);
      ctx.lineWidth = step * 0.055;
      ctx.lineCap = 'round';
      ctx.beginPath();
      spots.forEach(([x, y], i) => {
        for (const [dx, dy] of [[-0.24, 0.24], [0.16, 0.12], [0.02, 0.42], [-0.34, 0.56], [0.32, 0.46]].slice(i % 2, 4 + (i % 2))) {
          const [px, py] = [x + dx * step, y + dy * step];
          ctx.moveTo(px - step * 0.07, py - step * 0.07);
          ctx.lineTo(px, py);
          ctx.lineTo(px + step * 0.07, py - step * 0.07);
        }
      });
      ctx.stroke();
  }
  }
}

/** Trees for shade: a thin trunk and flat plates of leaves */
function shadeTree(pen: Pen, kit: Kit, x: number, y: number, size: number, tone: string, kind: number) {
  const { look } = kit;
  pen.at(x, y, size, (p) => {
    const bark = deep(look, kit.wood, 0.1);
    if (kind === 0) {
      p.limb(bark, [[0, 0.05], [0.03, -0.5], [0, -0.98]], [0.036, 0.026, 0.016]);
      for (const [s, k] of [[-1, -0.5], [1, -0.62], [-1, -0.74]] as const) p.limb(bark, [[0.02, k], [s * 0.17, k - 0.14]], [0.014, 0.01]);
      for (const [dx, dy, rx, ry] of [[-0.19, -0.66, 0.2, 0.09], [0.21, -0.78, 0.23, 0.1], [-0.16, -0.92, 0.22, 0.1], [0.05, -1.06, 0.24, 0.12]]) {
        p.blob(tone, [[dx - rx, dy + ry * 0.4], [dx - rx * 0.7, dy - ry * 0.5], [dx - rx * 0.1, dy - ry], [dx + rx * 0.6, dy - ry * 0.7], [dx + rx, dy + ry * 0.3], [dx + rx * 0.4, dy + ry * 0.62], [dx - rx * 0.4, dy + ry * 0.62]]);
        p.disc(light(look, tone, 0.25), dx - rx * 0.1, dy - ry * 0.35, rx * 0.6, ry * 0.32);
      }
    } else {
      // A slim one like a feather
      p.limb(bark, [[0, 0.05], [0, -0.4]], [0.03, 0.02]);
      p.blob(tone, [[0, -1.28], [0.12, -0.92], [0.17, -0.56], [0.09, -0.26], [-0.09, -0.26], [-0.17, -0.56], [-0.12, -0.92]]);
      for (const k of [0, 1, 2, 3]) for (const s of [-1, 1]) p.line(light(look, tone, 0.3), 0.018, [0, -0.36 - k * 0.2], [s * (0.1 - k * 0.018), -0.47 - k * 0.2]);
      p.line(light(look, tone, 0.3), 0.016, [0, -0.3], [0, -1.12]);
    }
  }, 0, false, 0.022);
}

// ── Things and animals ─────────

/** The basket of a picker: slim below, wide above, full of leaves. (0, 0) is the middle of its rim. */
function pannier(pen: Pen, kit: Kit, x: number, y: number, size: number, turn = 0) {
  const { look, cane, leafy } = kit;
  const leaf = toned(look, lerpColor(leafy, kit.gold, 0.35), 0.62);
  pen.at(x, y, size, (p) => {
    for (const [dx, dy, a] of [[-0.62, -0.1, -2.4], [-0.3, -0.22, -1.9], [0.05, -0.26, -1.5], [0.4, -0.2, -1.1], [0.66, -0.08, -0.7], [-0.12, -0.12, -2.0], [0.24, -0.1, -1.2]]) p.ball(leaf, dx + Math.cos(a) * 0.12, dy + Math.sin(a) * 0.12, 0.3, 0.16, a, 0.05);
    const body = (c: Ctx) => {
      c.moveTo(-0.92, 0);
      c.quadraticCurveTo(-0.66, 0.9, -0.44, 1.5);
      c.lineTo(0.44, 1.5);
      c.quadraticCurveTo(0.66, 0.9, 0.92, 0);
      c.closePath();
    };
    p.form(cane, body);
    p.clip(body, () => {
      for (let j = 0; j < 6; j++) for (let i = 0; i < 8; i++) if ((i + j) % 2) p.flat(deep(look, cane, 0.3), -0.96 + i * 0.25, 0.14 + j * 0.24, 0.25, 0.12);
    });
    p.limb(light(look, cane, 0.3), [[-0.96, 0], [0, 0.06], [0.96, 0]], [0.1, 0.1, 0.1]);
  }, turn, false, 0.09);
}

function elephant(pen: Pen, kit: Kit, x: number, y: number, size: number) {
  const { look, line, cloths, gold, red } = kit;
  const skin = lerpColor(lerpColor(look.ink, look.pale, 0.62), near(look, 215, 0.5), look.single ? 0 : 0.28);
  pen.at(x, y, size, (p) => {
    p.curve(line, 0.045, [[-0.6, -0.76], [-0.72, -0.54], [-0.68, -0.34]]);
    p.disc(line, -0.68, -0.31, 0.04, 0.06);
    for (const lx of [-0.34, 0.2]) p.limb(deep(look, skin, 0.2), [[lx, -0.42], [lx, -0.05]], [0.13, 0.115]);
    p.blob(skin, [[-0.62, -0.68], [-0.4, -1.0], [0.04, -1.06], [0.34, -0.9], [0.34, -0.42], [-0.1, -0.32], [-0.54, -0.38]]);
    for (const lx of [-0.47, 0.08]) {
      p.limb(skin, [[lx, -0.44], [lx, -0.05]], [0.14, 0.12]);
      for (const k of [-0.07, 0, 0.07]) p.disc(look.pale, lx + k, -0.025, 0.028, 0.024);
    }
    // A small blanket, ready for the journey
    p.poly(cloths[0], [[-0.38, -1.03], [0.1, -1.07], [0.14, -0.58], [-0.42, -0.56]]);
    p.poly(gold, [[-0.42, -0.64], [0.14, -0.66], [0.14, -0.58], [-0.42, -0.56]], 0.016);
    for (let i = 0; i < 8; i++) p.disc(look.pale, -0.3 + (i % 4) * 0.12 + (i > 3 ? 0.05 : 0), i > 3 ? -0.76 : -0.92, 0.028);
    // The trunk holds a suitcase
    p.limb(skin, [[0.62, -0.76], [0.78, -0.52], [0.82, -0.3], [0.92, -0.28]], [0.13, 0.095, 0.07, 0.055]);
    p.arc(line, 0.03, 0.93, -0.24, 0.07, Math.PI, TAU);
    p.box(red, 0.74, -0.24, 0.4, 0.25, 0.04);
    for (const k of [0.82, 1.03]) p.flat(gold, k, -0.24, 0.035, 0.25);
    p.limb(look.pale, [[0.64, -0.62], [0.76, -0.5], [0.92, -0.52]], [0.045, 0.036, 0.012]);
    p.ball(skin, 0.5, -0.9, 0.28, 0.3);
    p.blob(deep(look, skin, 0.13), [[0.42, -1.12], [0.45, -0.8], [0.3, -0.48], [0.04, -0.58], [0.02, -0.96], [0.18, -1.14]]);
    p.disc(look.ink, 0.62, -0.92, 0.034, 0.042);
    p.arc(look.ink, 0.024, 0.62, -1.02, 0.06, 1.2 * Math.PI, 1.8 * Math.PI);
    p.disc(lerpColor(skin, red, 0.4), 0.6, -0.78, 0.06, 0.04);
    // Hat with a band
    p.ball(gold, 0.5, -1.16, 0.32, 0.07, -0.1);
    p.form(gold, (c) => {
      c.moveTo(0.3, -1.16);
      c.bezierCurveTo(0.32, -1.46, 0.66, -1.48, 0.7, -1.2);
      c.closePath();
    });
    p.line(red, 0.05, [0.32, -1.2], [0.69, -1.24]);
  }, 0, false, 0.028);
}

/** A stop with a roof, a bench and a sign that needs no words */
function busStop(pen: Pen, kit: Kit, x: number, y: number, size: number) {
  const { look, line, wood, red, cloths } = kit;
  pen.at(x, y, size, (p) => {
    for (const dx of [-0.42, 0.42]) p.box(wood, dx - 0.03, -0.98, 0.06, 0.98);
    p.box(light(look, wood, 0.3), -0.34, -0.3, 0.68, 0.06, 0.02);
    p.box(light(look, wood, 0.3), -0.34, -0.5, 0.68, 0.06, 0.02);
    for (const dx of [-0.26, 0.26]) p.box(wood, dx - 0.02, -0.24, 0.04, 0.24);
    const roof: Dot[] = [[-0.62, -0.92], [-0.46, -1.14], [0.46, -1.14], [0.62, -0.92]];
    p.poly(cloths[1 % cloths.length], roof);
    for (let i = 1; i < 6; i++) p.line(look.pale, 0.03, [-0.46 + i * 0.153, -1.12], [-0.62 + i * 0.207, -0.94]);
    p.line(line, 0.05, [0.82, 0], [0.82, -1.2]);
    p.ball(look.pale, 0.82, -1.36, 0.24);
    p.ball(red, 0.82, -1.36, 0.19, undefined, 0, 0);
    p.box(look.pale, 0.7, -1.46, 0.24, 0.17, 0.03, 0);
    for (const dx of [0.725, 0.8, 0.875]) p.flat(red, dx, -1.43, 0.045, 0.06);
    for (const dx of [0.76, 0.88]) p.disc(look.pale, dx, -1.28, 0.036);
  }, 0, false, 0.024);
}

function goat(pen: Pen, kit: Kit, x: number, y: number, size: number, mirror = false) {
  const { look, line } = kit;
  const fur = lerpColor(look.pale, kit.wood, 0.12);
  pen.at(x, y, size, (p) => {
    for (const lx of [-0.3, 0.12]) p.limb(deep(look, fur, 0.25), [[lx, -0.4], [lx + 0.02, -0.02]], [0.06, 0.035]);
    p.limb(fur, [[-0.42, -0.62], [-0.56, -0.74]], [0.06, 0.03]);
    p.blob(fur, [[-0.46, -0.6], [-0.2, -0.76], [0.2, -0.72], [0.36, -0.5], [0.16, -0.32], [-0.36, -0.34]]);
    for (const lx of [-0.38, 0.2]) p.limb(fur, [[lx, -0.42], [lx, -0.02]], [0.07, 0.04]);
    p.limb(fur, [[0.22, -0.6], [0.42, -0.84]], [0.14, 0.1]);
    for (const k of [0, 0.07]) p.curve(line, 0.045, [[0.38 + k, -0.98], [0.32 + k, -1.12], [0.2 + k, -1.16]]);
    p.blob(fur, [[0.32, -0.98], [0.5, -0.98], [0.72, -0.8], [0.68, -0.7], [0.48, -0.74], [0.34, -0.84]]);
    p.blob(deep(look, fur, 0.2), [[0.36, -0.94], [0.2, -0.86], [0.24, -0.76], [0.38, -0.84]]);
    p.disc(look.ink, 0.52, -0.87, 0.028);
    p.line(line, 0.04, [0.55, -0.7], [0.54, -0.58]);
  }, 0, mirror, 0.035);
}

/** A sleeping dog or a waiting one */
function dog(pen: Pen, kit: Kit, x: number, y: number, size: number, mirror = false) {
  const { look } = kit;
  const fur = lerpColor(kit.wood, look.pale, 0.4);
  pen.at(x, y, size, (p) => {
    p.limb(fur, [[-0.3, -0.12], [-0.52, -0.24], [-0.5, -0.46]], [0.07, 0.05, 0.03]);
    p.blob(fur, [[-0.36, -0.02], [-0.34, -0.3], [-0.06, -0.58], [0.16, -0.62], [0.2, -0.3], [0.12, -0.02]]);
    p.limb(fur, [[0.1, -0.44], [0.16, -0.04]], [0.07, 0.05]);
    p.blob(fur, [[-0.04, -0.86], [0.2, -0.94], [0.46, -0.74], [0.42, -0.64], [0.18, -0.6], [-0.02, -0.66]]);
    p.blob(deep(look, fur, 0.4), [[0, -0.88], [-0.14, -0.72], [-0.08, -0.54], [0.06, -0.7]]);
    p.disc(look.ink, 0.22, -0.8, 0.03);
    p.disc(look.ink, 0.45, -0.71, 0.04);
    p.line(kit.red, 0.05, [-0.02, -0.58], [0.2, -0.56]);
  }, 0, mirror, 0.04);
}

/** Engine and three coaches on one line, to the right. The rails lie at y = 0. */
function train(pen: Pen, kit: Kit, x: number, y: number, size: number, waves: readonly number[]) {
  const { look, line, red, gold, cloths } = kit;
  const steel = lerpColor(look.ink, look.pale, 0.12);
  const wheel = (p: Pen, wx: number, r: number) => {
    p.ball(steel, wx, -r, r);
    p.disc(gold, wx, -r, r * 0.42);
  };
  // Smoke rolls back over the coaches
  pen.at(x, y, size, (p) => {
    const smoke = lerpColor(look.pale, kit.mist, 0.4);
    const puffs = [[0.98, -0.98, 0.13], [0.76, -1.14, 0.19], [0.46, -1.22, 0.24], [0.1, -1.36, 0.28], [-0.34, -1.4, 0.32], [-0.84, -1.52, 0.33], [-1.36, -1.52, 0.29], [-1.82, -1.62, 0.22], [-2.18, -1.62, 0.14]];
    for (const [px, py, r] of puffs) p.ball(smoke, px, py, r);
    for (const [px, py, r] of puffs) p.disc(smoke, px, py, r * 0.96);
    for (const [px, py, r] of puffs.slice(1, 8)) p.arc(deep(look, smoke, 0.24), 0.03, px, py, r * 0.55, 0.9 * Math.PI, 1.9 * Math.PI);
    for (const k of [0, 1, 2]) {
      const left = -0.72 - k * 0.94;
      const tone = cloths[k % cloths.length];
      p.line(line, 0.05, [left + 0.8, -0.18], [left + 1.0, -0.18]);
      p.box(tone, left, -0.66, 0.84, 0.5, 0.05);
      p.box(light(look, tone, 0.6), left - 0.04, -0.74, 0.92, 0.1, 0.05);
      for (const w of [0, 1, 2]) {
        const wx = left + 0.09 + w * 0.25;
        p.box(lerpColor(look.pale, gold, 0.3), wx, -0.58, 0.17, 0.2, 0.03, 0.018);
        const roll = waves[(k * 3 + w) % waves.length];
        if (roll < 0.7) {
          p.disc(pick(look.skins, roll / 0.7), wx + 0.085, -0.46, 0.06, 0.07);
          p.disc(look.ink, wx + 0.085, -0.52, 0.062, 0.035);
        }
      }
      p.flat(gold, left, -0.29, 0.84, 0.035);
      for (const dx of [0.18, 0.66]) wheel(p, left + dx, 0.1);
    }
    // Engine
    p.poly(red, [[1.6, -0.02], [1.38, -0.22], [1.38, -0.02]]);
    p.box(kit.look.single ? steel : near(look, 210, 0.36), 0.62, -0.56, 0.78, 0.36, [0.04, 0.16, 0.06, 0.04]);
    for (const dx of [0.82, 1.06]) p.flat(gold, dx, -0.56, 0.04, 0.36);
    p.box(steel, 0.22, -0.24, 1.2, 0.09, 0.03);
    p.box(red, 0.22, -0.8, 0.42, 0.62, 0.03);
    p.box(steel, 0.16, -0.88, 0.54, 0.1, 0.05);
    p.box(lerpColor(look.pale, gold, 0.3), 0.31, -0.7, 0.24, 0.22, 0.03, 0.02);
    p.poly(steel, [[1.12, -0.56], [1.08, -0.86], [1.32, -0.86], [1.27, -0.56]]);
    p.ball(gold, 0.88, -0.6, 0.09, 0.08);
    p.ball(gold, 1.42, -0.4, 0.05);
    for (const [wx, r] of [[0.4, 0.17], [0.8, 0.17], [1.18, 0.12]]) wheel(p, wx, r);
    p.line(look.pale, 0.035, [0.4, -0.17], [0.8, -0.17]);
  }, 0, false, 0.03);
}

/** A shed with a tin roof, where the leaves are weighed */
function shed(pen: Pen, kit: Kit, x: number, y: number, size: number, tone: string) {
  const { look, wood, cane, line, leafy } = kit;
  pen.at(x, y, size, (p) => {
    p.box(light(look, wood, 0.55), -0.56, -0.62, 1.12, 0.64);
    for (let i = 1; i < 8; i++) p.line(light(look, wood, 0.25), 0.014, [-0.56 + i * 0.14, -0.6], [-0.56 + i * 0.14, 0]);
    p.box(deep(look, wood, 0.55), -0.14, -0.48, 0.34, 0.5, 0.02);
    p.box(deep(look, wood, 0.55), -0.46, -0.46, 0.2, 0.2, 0.02);
    p.box(tone, 0.3, -0.46, 0.18, 0.2, 0.02);
    p.poly(tone, [[-0.74, -0.56], [-0.52, -0.94], [0.52, -0.94], [0.74, -0.56]]);
    for (let i = 1; i < 9; i++) p.line(deep(look, tone, 0.35), 0.018, [-0.52 + i * 0.1155, -0.92], [-0.74 + i * 0.1645, -0.58]);
    for (const [sx, sy, s] of [[0.56, 0.02, 1], [0.76, 0.05, 0.8]]) {
      p.blob(cane, [[sx - 0.13 * s, sy], [sx - 0.14 * s, sy - 0.2 * s], [sx - 0.05 * s, sy - 0.32 * s], [sx + 0.05 * s, sy - 0.32 * s], [sx + 0.14 * s, sy - 0.2 * s], [sx + 0.13 * s, sy]]);
      p.line(line, 0.02, [sx - 0.05 * s, sy - 0.27 * s], [sx + 0.05 * s, sy - 0.27 * s]);
      p.disc(toned(look, leafy, 0.6), sx, sy - 0.34 * s, 0.07 * s, 0.04 * s);
    }
  }, 0, false, 0.022);
}

/** Long, flat clouds that lie in the valleys */
function mistBank(pen: Pen, color: string, x: number, y: number, wide: number, tall: number, rand: Rand) {
  const bumps = 5;
  const own = rolls(rand, bumps * 2);
  pen.form(color, (c) => {
    c.moveTo(x - wide, y);
    for (let i = 0; i < bumps; i++) {
      const [x0, x1] = [x - wide + (i / bumps) * wide * 2, x - wide + ((i + 1) / bumps) * wide * 2];
      const lift = tall * (0.6 + own[i] * 0.7) * (0.55 + Math.sin(((i + 0.5) / bumps) * Math.PI) * 0.7);
      c.bezierCurveTo(x0 + (x1 - x0) * 0.08, y - lift * 1.3, x1 - (x1 - x0) * 0.08, y - lift * 1.3, x1, i === bumps - 1 ? y : y - lift * 0.3);
    }
    for (let i = bumps - 1; i >= 0; i--) {
      const [x0, x1] = [x - wide + (i / bumps) * wide * 2, x - wide + ((i + 1) / bumps) * wide * 2];
      c.quadraticCurveTo((x0 + x1) / 2, y + tall * 0.32 * (0.5 + own[bumps + i]), x0, y);
    }
    c.closePath();
  }, 0);
}

// ── People at work ─────────

const PICKING: readonly Pose[] = [
  { hip: [-0.03, -0.45], neck: [0.09, -0.74], hands: [[0.27, -0.5], [0.24, -0.43]], feet: [[-0.1, 0], [0.06, 0]], mood: 'smile', nod: 0.12 },
  { hip: [0, -0.46], neck: [0.04, -0.78], hands: [[0.25, -0.46], [-0.02, -0.96]], feet: [[-0.09, 0], [0.08, 0]], arms: [1, -1], mood: 'smile' },
  { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.09, -0.54], [0.1, -0.5]], feet: [[-0.06, 0], [0.06, 0]], face: 0, mood: 'smile' },
  { hip: [-0.04, -0.44], neck: [0.13, -0.7], hands: [[0.3, -0.42], [0.2, -0.38]], feet: [[-0.12, 0], [0.05, 0]], mood: 'shut', nod: 0.2 },
  { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.24, -0.48], [0.1, -0.55]], feet: [[-0.06, 0], [0.06, 0]], face: 0, mood: 'smile', nod: 0.08 },
];
const WALK: Pose = { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[-0.1, -0.5], [0.16, -0.56]], feet: [[-0.13, 0], [0.13, 0]], arms: [1, 1], mood: 'smile' };
const CARRY: Pose = { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[0.12, -1.08], [-0.1, -1.08]], feet: [[-0.13, 0], [0.13, 0]], arms: [1, -1], mood: 'smile' };

/** A few fresh leaves between the fingers */
const sprig = (kit: Kit) => (pen: Pen) => {
  const leaf = toned(kit.look, lerpColor(kit.leafy, kit.gold, 0.3), 0.66);
  for (const a of [-2.3, -1.5, -0.7]) pen.ball(leaf, ...polar(0.055, a), 0.042, 0.02, a, 0.012);
};

/** The basket hangs on the back from a band over the head */
const loaded = (kit: Kit, front: boolean): Extras => ({
  held: [null, sprig(kit)],
  back: (pen) => pannier(pen, kit, front ? 0.02 : -0.15, front ? 0.0 : 0.05, front ? 0.155 : 0.135, front ? 0 : -0.12),
  head: (pen) => pen.curve(kit.cane, 0.16, front ? [[-0.96, -0.3], [0, -0.74], [0.96, -0.3]] : [[0.82, -0.56], [0.1, -0.86], [-0.95, -0.4]]),
});

type Person = (pen: Pen, n: number, x: number, y: number, pose: Pose, change?: Partial<Wear>, extra?: Extras, size?: number, mirror?: boolean) => void;

/** What happens on a path. It stands on y = 0 and is about 1.6 wide. */
type Story = (pen: Pen, kit: Kit, person: Person) => void;
const STORIES: readonly Story[] = [
  (pen, kit, person) => { // The elephant waits for the bus
    busStop(pen, kit, -0.36, 0, 0.62);
    elephant(pen, kit, 0.62, 0.05, 0.56);
    person(pen, 0, -0.42, -0.02, { hip: [0, -0.2], neck: [-0.01, -0.52], hands: [[-0.1, -0.24], [0.1, -0.24]], feet: [[-0.06, 0.02], [0.06, 0.02]], face: 0, mood: 'smile' }, { hat: 'straw', legs: 'trousers', style: 6 }, {}, 0.54);
    dog(pen, kit, -0.92, 0.04, 0.24);
  },
  (pen, kit, person) => { // The taster closes the eyes
    const { look, wood, cloths, red, gold } = kit;
    person(pen, 0, 0, -0.02, { hip: [0, -0.3], neck: [0, -0.62], hands: [[-0.15, -0.4], [0.07, -0.68]], feet: [[-0.05, 0], [0.05, 0]], face: 0, mood: 'sleep', nod: -0.1 }, { hat: 'none', style: 6, top: look.pale, trim: red, cloth: 3, build: 1.2 }, { held: [null, (hand) => {
      hand.box(look.pale, -0.05, -0.05, 0.09, 0.075, [0.01, 0.01, 0.03, 0.03], 0.016);
      hand.arc(look.pale, 0.016, 0.055, -0.015, 0.022, -1.4, 1.4);
    }] }, 0.72);
    const cloth = cloths[0];
    pen.disc(withAlpha(look.ink, 0.2), 0, 0.05, 0.74, 0.05);
    for (const dx of [-0.56, 0.56]) pen.box(wood, dx - 0.025, -0.1, 0.05, 0.16);
    pen.box(cloth, -0.62, -0.26, 1.24, 0.24, [0.02, 0.02, 0.05, 0.05]);
    for (let i = 0; i < 9; i++) pen.disc(look.pale, -0.54 + i * 0.135, -0.1 + (i % 2) * 0.03, 0.022);
    pen.box(light(look, wood, 0.4), -0.66, -0.3, 1.32, 0.05, 0.015);
    for (const dx of [-0.5, -0.32, -0.14, 0.2]) {
      pen.box(look.pale, dx - 0.055, -0.38, 0.11, 0.08, [0.01, 0.01, 0.04, 0.04]);
      pen.disc(pick([gold, red, kit.wood, gold], (dx + 0.5) * 1.4), dx, -0.376, 0.042, 0.014);
      pen.curve(look.pale, 0.014, [[dx, -0.43], [dx - 0.025, -0.49], [dx + 0.02, -0.54], [dx - 0.01, -0.6]]);
    }
    pen.box(kit.look.single ? wood : near(look, 205, 0.4), 0.36, -0.5, 0.2, 0.2, 0.07);
    pen.arc(kit.line, 0.02, 0.46, -0.5, 0.09, Math.PI, TAU);
    pen.limb(near(look, 205, 0.4), [[0.36, -0.38], [0.3, -0.47]], [0.022, 0.014]);
    goat(pen, kit, 0.96, 0.02, 0.36, true);
  },
  (pen, kit, person) => { // Home with full baskets, the smallest one with a single leaf
    person(pen, 0, -0.62, 0, CARRY, { legs: 'skirt', hat: 'veil' }, { head: (h) => pannier(h, kit, 0, -2.75, 0.98) }, 0.66);
    person(pen, 1, -0.06, 0.02, { ...CARRY, feet: [[0.13, 0], [-0.13, 0]] }, { legs: 'trousers', hat: 'turban' }, { head: (h) => pannier(h, kit, 0, -2.75, 0.98) }, 0.68);
    person(pen, 2, 0.42, 0.02, { ...WALK, hands: [[-0.1, -0.5], [0.27, -0.94]], mood: 'laugh' }, { legs: 'shorts', hat: 'none', child: true }, { held: [null, (hand) => {
      const leaf = toned(kit.look, kit.leafy, 0.62);
      hand.line(leaf, 0.02, [0, 0], [0.02, -0.12]);
      for (const s of [-1, 1]) hand.ball(leaf, 0.02 + s * 0.05, -0.17, 0.06, 0.03, s * -0.7, 0.016);
    }] }, 0.46);
    dog(pen, kit, 0.84, 0.03, 0.26);
  },
  (pen, kit, person) => { // The load is weighed
    const { look, line, wood, cane, gold } = kit;
    for (const s of [-1, 1]) pen.limb(wood, [[s * 0.26, 0.02], [0, -0.88]], [0.026, 0.02]);
    pen.line(line, 0.018, [0, -0.84], [0, -0.7]);
    pen.ball(gold, 0, -0.62, 0.1);
    pen.ball(look.pale, 0, -0.62, 0.075, undefined, 0, 0.012);
    pen.line(line, 0.016, [0, -0.62], [0.045, -0.66]);
    for (const s of [-1, 1]) pen.line(line, 0.014, [0, -0.52], [s * 0.13, -0.37]);
    pannier(pen, kit, 0, -0.36, 0.15);
    person(pen, 0, -0.44, 0, { ...WALK, hands: [[0.2, -0.62], [0.26, -0.74]], feet: [[-0.07, 0], [0.08, 0]], mood: 'smile' }, { legs: 'trousers', hat: 'cap', build: 1.25 }, {}, 0.68);
    person(pen, 1, 0.5, 0.01, { ...WALK, hands: [[0.12, -0.42], [0.1, -0.68]], feet: [[-0.07, 0], [0.07, 0]], mood: 'laugh' }, { legs: 'skirt', hat: 'scarf' }, loaded(kit, false), 0.66, true);
    for (const [dx, s] of [[0.86, 0.15], [-0.86, 0.13]]) pannier(pen, { ...kit, cane }, dx, -0.2, s);
  },
];

// scheme-mode: semantic — bg tints sky and mist, the greens of the palette make the hills
export const teaHillPickers: PatternGenerator = {
  name: 'tea-hill-pickers',
  displayName: 'Tea Hill Pickers',
  description:
    'Tea hills in soft stripes of round bushes. Pickers with baskets and bright cloth stand between the rows, a small train smokes over a viaduct, a taster closes the eyes, an elephant waits for the bus and mist lies in the valleys.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hillSize = getParam(options, paramDefs, 'hillSize');
    const pickers = getParam(options, paramDefs, 'pickers');
    const mist = getParam(options, paramDefs, 'mist');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.3, 58);
    const [slideX, slideY, firstStory, firstHue, storyStep, firstTone] = rolls(forkRand(rand), 6);
    const hillAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const mistAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const leafy = single ? look.brights[0] : near(look, 130, 0.5);
    const gold = single ? toned(look, look.brights[0], 0.78) : near(look, 44, 0.72);
    const blue = single ? look.brights[0] : near(look, 205, 0.5);
    const others = look.brights.filter((color) => color !== nearestHue(look.brights, 130));
    const cloths = (others.length > 0 && !single ? others : look.brights).map((color, i) => toned(look, color, single ? [0.86, 0.3, 0.7][i % 3] : [0.5, 0.62][i % 2]));
    const sky = night ? toned(look, lerpColor(bg, blue, 0.5), 0.2) : lerpColor(bg, blue, 0.1);
    const kit: Kit = {
      look,
      line: lerpColor(ink, leafy, 0.06),
      leafy,
      wood: near(look, 26, night ? 0.44 : 0.36),
      cane: near(look, 40, 0.7),
      gold,
      red: single ? toned(look, look.brights[0], 0.4) : near(look, 6, 0.48),
      mist: night ? toned(look, lerpColor(blue, pale, 0.4), 0.62) : lerpColor(pale, bg, 0.3),
      cloths,
    };
    // Greens from yellow to blue
    const tones = [
      toned(look, leafy, night ? 0.4 : 0.4),
      toned(look, lerpColor(leafy, gold, 0.42), night ? 0.52 : 0.56),
      toned(look, lerpColor(leafy, blue, 0.34), night ? 0.34 : 0.32),
      toned(look, lerpColor(leafy, gold, 0.68), night ? 0.58 : 0.64),
      toned(look, leafy, night ? 0.48 : 0.5),
    ];
    const paths = night ? toned(look, lerpColor(kit.wood, gold, 0.4), 0.52) : lerpColor(bg, lerpColor(kit.wood, gold, 0.6), 0.5);
    const S = hillSize;
    const down = 2.62 * S;
    const [offX, offY] = [slideX * 40, 1.24 + (slideY - 0.5) * 0.5];
    const reach = halfX + 0.2;
    const stride = pick([1, 2, 3], storyStep);

    for (let band = Math.floor((-halfY - offY) / down); band <= Math.ceil((halfY - offY) / down) + 1; band++) {
      const ground = offY + band * down;
      const top = ground - down + 0.24;
      if (ground - down - 0.4 > halfY) continue;
      const own = rolls(hillAt(9, band), 6);
      const hue = look.brights[wrap(band + Math.floor(firstHue * 7), look.brights.length)];
      const air = night ? toned(look, lerpColor(bg, lerpColor(hue, blue, 0.45), 0.5), 0.17) : lerpColor(sky, hue, single ? 0.1 : 0.26);
      // The sky of this valley begins in the mist of the one above
      for (const [lift, color] of [[0, lerpColor(kit.mist, air, 0.25)], [0.075, lerpColor(kit.mist, air, 0.62)], [0.15, air]] as const) pen.form(color, (c) => {
        const wave = 0.86;
        const first = Math.floor((-reach + offX) / wave) - 1;
        const y = top + 0.02 + lift;
        c.moveTo(-reach - wave, ground + 1);
        c.lineTo(first * wave - offX, y);
        for (let i = first; i * wave - offX < reach + wave; i++) {
          const x = i * wave - offX;
          const high = 0.14 + 0.06 * wrap(i * 3 + band, 5);
          c.bezierCurveTo(x + wave * 0.1, y - high, x + wave * 0.9, y - high, x + wave, y);
        }
        c.lineTo(reach + wave, ground + 1);
        c.closePath();
      }, 0);
      /** Whether something that stands at a place, `tall` high, can show */
      const inside = (x: number, y: number, tall: number) => Math.abs(x) < halfX + tall * 0.5 && y > -halfY - 0.1 && y - tall < halfY;
      const cellsOf = (across: number, shift: number) => {
        const from = Math.floor((-halfX - shift) / across) - 1;
        return Array.from({ length: Math.ceil((2 * halfX) / across) + 3 }, (_, i) => from + i);
      };
      // Sun and birds
      const sunStep = 5.2;
      for (const i of cellsOf(sunStep, own[0] * sunStep - offX % sunStep)) {
        const x = own[0] * sunStep - (offX % sunStep) + i * sunStep;
        pen.disc(night ? lerpColor(air, gold, 0.85) : lerpColor(air, gold, 0.8), x, top + 0.42 * S, 0.24);
        for (const [dx, dy, s] of [[0.62, 0.12, 1], [0.86, 0.02, 0.8], [1.02, 0.17, 0.7]]) pen.curve(kit.line, 0.016, [[x + dx - 0.07 * s, top + 0.3 + dy], [x + dx - 0.03 * s, top + 0.26 + dy], [x + dx, top + 0.3 + dy], [x + dx + 0.03 * s, top + 0.26 + dy], [x + dx + 0.07 * s, top + 0.3 + dy]]);
      }

      /** A hill of one depth. Every value comes from its own place. */
      const hills = (depth: number, across: number, make: (own: number[], i: number, x: number) => Hill) => {
        const shift = -(offX % across) + own[depth + 1] * across;
        return cellsOf(across, shift).map((i) => {
          const roll = rolls(hillAt(depth, band, i - Math.floor(offX / across)), 14);
          return { i: i - Math.floor(offX / across), roll, hill: make(roll, i - Math.floor(offX / across), shift + (i + roll[0] * 0.24) * across) };
        }).filter(({ hill }) => Math.abs(hill.x) < halfX + hill.wide);
      };
      const paintHill = (hill: Hill, rows: number, after: (row: number, y: (x: number) => number) => void) => {
        const outline = (c: Ctx) => traceHill(c, hill);
        pen.form(deep(look, hill.tone, 0.4), outline, 0.012, kit.line);
        for (let row = 0; row <= rows; row++) {
          teaRow(pen, kit, hill, row, [-reach, reach, -halfY - hill.step * 1.3, Math.min(halfY + 0.1, ground + 0.5)]);
          if (row === hill.path) {
            pen.clip(outline, () => {
              pen.form(paths, (c) => {
                c.moveTo(hill.x - hill.wide, hill.base + 1);
                for (let k = 0; k <= 28; k++) {
                  const x = hill.x + (k / 14 - 1) * hill.wide;
                  c.lineTo(x, rowLine(hill, row, x) + hill.step * 0.98);
                }
                c.lineTo(hill.x + hill.wide, hill.base + 1);
                c.closePath();
              }, 0.012, deep(look, paths, 0.4));
            });
          }
          if (rowLine(hill, row, hill.x) - 1 < halfY && rowLine(hill, row, hill.x + hill.wide) > -halfY) after(row, (x) => rowLine(hill, row, x));
        }
      };

      // Far hills: only outlines and a few lines
      for (const { hill } of hills(0, 1.5 * S, (r, i, x) => ({ x, base: ground - 1.36 * S, high: (0.42 + r[1] * 0.4) * S, wide: (1.0 + r[2] * 0.4) * S, step: 0.11 * S, slant: 0, tone: lerpColor(air, wrap(i, 2) ? blue : leafy, night ? 0.36 : 0.3), path: -1, pathWide: 0 }))) {
        const outline = (c: Ctx) => traceHill(c, hill);
        pen.form(hill.tone, outline, 0.009, lerpColor(hill.tone, ink, 0.3));
        pen.clip(outline, () => {
          for (let row = 1; row < 8; row++) pen.stroke(lerpColor(hill.tone, night ? pale : ink, 0.13), 0.018, (c) => {
            for (let k = 0; k <= 16; k++) c.lineTo(hill.x + (k / 8 - 1) * hill.wide, rowLine(hill, row, hill.x + (k / 8 - 1) * hill.wide));
          });
        });
      }
      const wisps = (depth: number, y: number, across: number, size: number) => {
        const shift = -(offX % across) + own[2] * across;
        for (const i of cellsOf(across, shift)) {
          const random = mistAt(depth, band, i - Math.floor(offX / across));
          const [there, dx, dy, long] = rolls(random, 4);
          const x = shift + (i + dx) * across;
          if (there < 0.25 + mist * 0.8 && mist > 0) mistBank(pen, withAlpha(kit.mist, 0.5 + mist * 0.42), x, y + (dy - 0.5) * 0.22 * S, size * (0.6 + long * 0.5) * (0.7 + mist * 0.5), 0.13 * (0.6 + mist * 0.8), random);
        }
      };
      wisps(0, ground - 1.6 * S, 1.9, 0.9);

      // The viaduct
      const rail = ground - 1.52 * S;
      const stone = lerpColor(air, kit.wood, night ? 0.62 : 0.5);
      const pier = 0.42;
      pen.form(stone, (c) => {
        c.rect(-reach, rail, reach * 2, 0.6 * S);
        for (let i = Math.floor((-reach + offX) / pier) - 1; i * pier - offX < reach; i++) {
          const x = i * pier - offX;
          c.moveTo(x + 0.05, rail + 0.7 * S);
          c.lineTo(x + 0.05, rail + 0.28);
          c.arc(x + pier / 2 + 0.005, rail + 0.28, pier / 2 - 0.045, Math.PI, TAU);
          c.lineTo(x + pier - 0.04, rail + 0.7 * S);
          c.closePath();
        }
      }, 0);
      ctx.beginPath();
      for (let i = Math.floor((-reach + offX) / pier) - 1; i * pier - offX < reach; i++) {
        const x = i * pier - offX;
        ctx.moveTo(x + 0.05, rail + 0.7 * S);
        ctx.lineTo(x + 0.05, rail + 0.28);
        ctx.arc(x + pier / 2 + 0.005, rail + 0.28, pier / 2 - 0.045, Math.PI, TAU);
        ctx.lineTo(x + pier - 0.04, rail + 0.7 * S);
        ctx.closePath();
      }
      ctx.fillStyle = lerpColor(air, blue, night ? 0.3 : 0.24);
      ctx.fill();
      ctx.strokeStyle = lerpColor(stone, ink, 0.45);
      ctx.lineWidth = Math.max(0.012, 0.9 / unit);
      ctx.stroke();
      pen.box(light(look, stone, 0.25), -reach, rail - 0.035, reach * 2, 0.05, 0, 0.012);
      const ride = 5.6;
      for (const i of cellsOf(ride, own[3] * ride - (offX % ride))) {
        const id = i - Math.floor(offX / ride);
        const own2 = rolls(hillAt(7, band, id), 10);
        if (inside(0, rail, 1)) train(pen, kit, own[3] * ride - (offX % ride) + (i + own2[0] * 0.2) * ride, rail - 0.035, 0.42, own2.slice(1));
      }

      // Middle hills with small pickers
      const dressed = (depth: number, i: number, n: number, tone: string): Wear => {
        const wear = wearOf(look, wearAt(depth, band, i, n), tone, cloths);
        const kind = wrap(i + n, 4);
        return { ...wear, hat: (['veil', 'turban', 'scarf', 'straw'] as const)[kind], legs: kind === 1 || kind === 3 ? 'trousers' : 'skirt', cloth: 1 + wrap(i * 2 + n, 4), sleeve: wrap(i + n, 3) ? 0.95 : 0.45 };
      };
      for (const { i, roll, hill } of hills(1, 1.45 * S, (r, i, x) => ({ x, base: ground - 0.62 * S, high: (0.66 + r[1] * 0.34) * S, wide: (1.06 + r[2] * 0.3) * S, step: 0.098 * S, slant: (r[3] - 0.5) * 0.3, tone: lerpColor(tones[wrap(i * 2 + band + Math.floor(firstTone * 5), 5)], air, 0.24), path: -1, pathWide: 0 }))) {
        const spots = [0, 1, 2].map((k) => ({ row: 1 + ((k * 2 + Math.floor(roll[4] * 3)) % 5), dx: (roll[5 + k] - 0.5) * 0.5 + (k - 1) * 0.42, there: roll[8 + k] < pickers }));
        const tree = roll[11];
        if (tree < 0.7) shadeTree(pen, kit, hill.x + (tree - 0.35) * 0.8 * S, ridge(hill, hill.x + (tree - 0.35) * 0.8 * S) + 0.03, 0.52, lerpColor(tones[2], air, 0.2), tree < 0.35 ? 0 : 1);
        else shed(pen, kit, hill.x + 0.1, ridge(hill, hill.x + 0.1) + 0.06, 0.3, cloths[wrap(i, cloths.length)]);
        paintHill(hill, 9, (row, y) => {
          for (const [n, spot] of spots.entries()) if (spot.row === row && spot.there) {
            const x = hill.x + spot.dx * hill.wide;
            if (!inside(x, y(x), 0.4)) continue;
            const pose = PICKING[wrap(i * 3 + n * 2, PICKING.length)];
            pen.at(x, y(x) + hill.step * 1.5, 0.34, (p) => drawPerson(p, dressed(1, i, n, hill.tone), pose, loaded(kit, pose.face === 0)), 0, roll[12] < 0.5, 0.026);
          }
        });
      }
      wisps(1, ground - 0.72 * S, 2.3, 1.1);

      // The hills in front, first the ones further back
      const front = hills(2, 1.62 * S, (r, i, x) => {
        const near = wrap(i, 2) === 1;
        return {
          x, base: ground + (near ? 0.3 : 0.14) * S, high: (near ? 0.72 + r[1] * 0.14 : 1.12 + r[1] * 0.2) * S, wide: (near ? 1.95 : 1.42 + r[2] * 0.26) * S, step: 0.185 * S, slant: near ? 0 : (r[3] - 0.5) * 0.24,
          tone: tones[wrap(i * 2 + band * 3 + Math.floor(firstTone * 5), 5)], path: near ? 0 : r[4] < 0.55 ? 3 : -1, pathWide: near ? 0.26 : 0.1,
        };
      });
      // Nobody stands right behind a story
      const stages = front.filter(({ i }) => wrap(i, 2) === 1).map(({ hill }) => hill.x);
      for (const near of [0, 1]) {
        if (near) wisps(2, ground - 0.2 * S, 2.6, 1.0);
        for (const { i, roll, hill } of front) {
          if (wrap(i, 2) !== near) continue;
          const person = (n: number, p: Pen, x: number, y: number, pose: Pose, change: Partial<Wear>, extra: Extras, size: number, mirror: boolean) =>
            p.at(x, y, size, (q) => drawPerson(q, { ...dressed(2, i, n, near ? paths : hill.tone), ...change }, pose, extra), 0, mirror, 0.024);
          const spots = [0, 1, 2, 3].map((k) => ({ row: near ? 2 + (k % 2) : 1 + ((k + Math.floor(roll[5] * 2)) % 3), dx: (k - 1.5) * 0.36 + (roll[6 + k] - 0.5) * 0.2, there: roll[10 + (k % 3)] < pickers || k === 1 }));
          if (!near) shadeTree(pen, kit, hill.x + (roll[13] - 0.5) * 1.1 * S, ridge(hill, hill.x + (roll[13] - 0.5) * 1.1 * S) + 0.05, 0.94, tones[2], roll[9] < 0.6 ? 0 : 1);
          paintHill(hill, 8, (row, y) => {
            if (row === hill.path && near) {
              if (!inside(hill.x, y(hill.x) + 0.3, 2)) return;
              const story = STORIES[wrap(((i - 1) / 2) * stride + band * 2 + Math.floor(firstStory * STORIES.length), STORIES.length)];
              pen.at(hill.x, y(hill.x) + hill.step * 0.98 + 0.17, 1, (p) => story(p, kit, (q, n, x, py, pose, change = {}, extra = {}, size = 0.6, mirror = false) => person(20 + n, q, x, py, pose, change, extra, size, mirror)), 0, roll[12] < 0.5);
              return;
            }
            for (const [n, spot] of spots.entries()) if (spot.row === row && spot.there) {
              const x = hill.x + spot.dx * hill.wide;
              if (!inside(x, y(x), 0.6)) continue;
              if (!near && row > 1 && stages.some((stage) => Math.abs(stage - x) < 0.8)) continue;
              const pose = PICKING[wrap(i * 3 + n * 2 + 1, PICKING.length)];
              const walks = row === hill.path;
              person(n, pen, x, y(x) + hill.step * (walks ? 1.35 : 1.5), walks ? WALK : pose, {}, loaded(kit, !walks && pose.face === 0), 0.6, wrap(n + i, 2) === 1);
            }
        });
        }
      }
    }
    ctx.restore();
  },
};
