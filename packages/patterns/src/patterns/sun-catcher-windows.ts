import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'glassSize', label: 'Glass Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lightPatches', label: 'Light Patches (high to low sun)', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'rooms', label: 'Rooms (plain to furnished)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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

/** One of eight coats */
function furOf(look: Look, k: number): Fur {
  const { ink, pale } = look;
  const line = lerpColor(ink, look.brights[0], 0.06);
  const orange = lerpColor(near(look, 14, 0.62), near(look, 42, 0.76), 0.5);
  const [dark, grey] = [lerpColor(ink, pale, 0.1), lerpColor(ink, pale, 0.6)];
  const cream = lerpColor(pale, near(look, 40, 0.8), look.single ? 0 : 0.3);
  const brown = lerpColor(near(look, 24, 0.34), ink, 0.2);
  const sand = lerpColor(near(look, 40, 0.68), pale, 0.2);
  const coats: readonly Pick<Fur, 'base' | 'mark' | 'second' | 'belly' | 'tips' | 'kind'>[] = [
    { base: orange, mark: lerpColor(near(look, 14, 0.42), near(look, 30, 0.4), 0.4), second: dark, belly: pale, tips: pale, kind: 'tabby' },
    { base: pale, mark: orange, second: dark, belly: pale, tips: pale, kind: 'patches' },
    { base: dark, mark: dark, second: dark, belly: pale, tips: pale, kind: 'bib' },
    { base: grey, mark: lerpColor(ink, pale, 0.28), second: dark, belly: lerpColor(grey, pale, 0.7), tips: grey, kind: 'tabby' },
    { base: dark, mark: dark, second: dark, belly: dark, tips: dark, kind: 'plain' },
    { base: cream, mark: brown, second: brown, belly: cream, tips: brown, kind: 'mask' },
    { base: sand, mark: brown, second: brown, belly: pale, tips: sand, kind: 'spots' },
    { base: pale, mark: pale, second: pale, belly: pale, tips: pale, kind: 'plain' },
  ];
  const coat = coats[wrap(k, coats.length)];
  const clear = contrastRatio(coat.base, line) >= 1.6;
  return {
    ...coat,
    eye: near(look, 62, 0.84),
    pink: look.single ? lerpColor(pale, ink, 0.3) : near(look, 352, 0.66),
    line: clear ? line : lerpColor(ink, pale, 0.52),
    shade: clear ? withAlpha(line, 0.36) : withAlpha(pale, 0.22),
  };
}

function catSit(pen: Pen, fur: Fur, mood: CatMood, push = false) {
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
}

function catSleep(pen: Pen, fur: Fur) {
  pelt(pen, fur, [[-0.7, -0.08], [-0.68, -0.3], [-0.42, -0.5], [-0.02, -0.54], [0.34, -0.44], [0.54, -0.2], [0.5, 0], [-0.54, 0]], [-0.7, -0.55, 0.56, 0.02], true);
  pen.curve(fur.line, 0.013, [[-0.2, -0.3], [-0.42, -0.34], [-0.55, -0.16], [-0.4, -0.02]]);
  furLimb(pen, fur, [[-0.62, -0.12], [-0.54, -0.02], [-0.2, 0], [0.14, -0.03]], [0.06, 0.066, 0.06, 0.036], true);
  furLimb(pen, fur, [[0.2, -0.14], [0.4, -0.03], [0.7, -0.03]], [0.07, 0.058, 0.052]);
  paw(pen, fur, 0.74, -0.03);
  headAt(pen, fur, 0.47, -0.24, 0.215, 'sleep', 0.16);
}

// ── Glass figures. They reach from -1 to 1. ─────────

/** One pane: a hue, a brightness from 0 to 1, and its outline, smooth or with straight cuts */
type Pane = readonly [hue: number, level: number, cut: 'round' | 'cut', points: readonly Dot[]];
const oval = (x: number, y: number, rx: number, ry = rx, count = 8, turn = 0): Dot[] => Array.from({ length: count }, (_, i): Dot => {
  const a = (i / count) * TAU;
  return [x + Math.cos(a) * rx * Math.cos(turn) - Math.sin(a) * ry * Math.sin(turn), y + Math.cos(a) * rx * Math.sin(turn) + Math.sin(a) * ry * Math.cos(turn)];
});
const flip = (points: readonly Dot[]): Dot[] => points.map(([x, y]): Dot => [-x, y]);

const FIGURES = {
  fish: [
    [32, 0.62, 'cut', [[-0.5, 0], [-1, -0.56], [-0.84, 0], [-1, 0.56]]],
    [32, 0.62, 'round', [[-0.2, -0.36], [0.02, -0.82], [0.42, -0.66], [0.4, -0.34]]],
    [32, 0.62, 'round', [[-0.14, 0.3], [0, 0.7], [0.28, 0.6], [0.24, 0.32]]],
    [6, 0.44, 'round', [[-0.62, 0], [-0.24, -0.4], [0.3, -0.5], [0.8, -0.2], [0.98, 0.06], [0.74, 0.28], [0.26, 0.44], [-0.26, 0.34]]],
    [44, 0.76, 'round', [[-0.2, -0.38], [0.02, -0.42], [0.1, 0], [0, 0.4], [-0.2, 0.36], [-0.12, 0]]],
    [18, 0.6, 'round', [[0.42, -0.46], [0.8, -0.2], [0.98, 0.06], [0.74, 0.28], [0.42, 0.4], [0.54, 0]]],
    [48, 0.94, 'round', oval(0.68, -0.08, 0.1)],
  ],
  boat: [
    [200, 0.72, 'cut', [[0.02, -1], [0.02, 0.28], [0.84, 0.28]]],
    [46, 0.8, 'cut', [[-0.1, -0.76], [-0.1, 0.28], [-0.72, 0.28]]],
    [6, 0.46, 'cut', [[0.02, -1], [0.02, -0.72], [-0.4, -0.86]]],
    [214, 0.4, 'cut', [[-0.94, 0.38], [0.96, 0.38], [0.62, 0.86], [-0.6, 0.86]]],
    [200, 0.62, 'cut', [[-0.78, 0.6], [0.8, 0.6], [0.62, 0.86], [-0.6, 0.86]]],
  ],
  bird: [
    [20, 0.6, 'cut', [[-0.5, 0.06], [-1, -0.18], [-0.94, 0.06], [-1, 0.32], [-0.46, 0.34]]],
    [48, 0.8, 'round', [[-0.6, 0.18], [-0.1, -0.16], [0.24, -0.54], [0.6, -0.66], [0.86, -0.42], [0.76, 0.1], [0.4, 0.5], [-0.14, 0.52]]],
    [24, 0.64, 'cut', [[0.84, -0.52], [1, -0.36], [0.82, -0.3]]],
    [32, 0.66, 'round', [[-0.42, 0.14], [0, -0.1], [0.42, 0.02], [0.2, 0.32], [-0.2, 0.34]]],
    [32, 0.5, 'round', oval(0.62, -0.4, 0.08)],
    [48, 0.62, 'cut', [[0.14, 0.5], [0.3, 0.5], [0.26, 0.86], [0.12, 0.86]]],
  ],
  moon: [
    [130, 0.46, 'round', [[0.52, -0.9], [0.06, -0.97], [-0.5, -0.78], [-0.86, -0.32], [-0.9, 0.2], [-0.62, 0.68], [-0.1, 0.94], [0.52, 0.88], [0.12, 0.62], [-0.08, 0.22], [-0.08, -0.24], [0.12, -0.62]]],
    [100, 0.74, 'round', [[-0.16, -0.84], [-0.6, -0.58], [-0.78, -0.06], [-0.6, 0.46], [-0.18, 0.78], [-0.4, 0.3], [-0.42, -0.34]]],
  ],
  butterfly: [
    [280, 0.4, 'round', [[-0.06, -0.1], [-0.5, -0.8], [-0.94, -0.74], [-0.92, -0.22], [-0.5, 0.06]]],
    [280, 0.4, 'round', [[0.06, -0.1], [0.5, -0.8], [0.94, -0.74], [0.92, -0.22], [0.5, 0.06]]],
    [340, 0.62, 'round', [[-0.08, 0.06], [-0.6, 0.12], [-0.76, 0.52], [-0.44, 0.82], [-0.12, 0.44]]],
    [340, 0.62, 'round', [[0.08, 0.06], [0.6, 0.12], [0.76, 0.52], [0.44, 0.82], [0.12, 0.44]]],
    [46, 0.8, 'round', oval(-0.62, -0.46, 0.17)],
    [46, 0.8, 'round', oval(0.62, -0.46, 0.17)],
    [24, 0.5, 'round', oval(0, 0, 0.1, 0.52)],
  ],
  sun: [
    ...Array.from({ length: 10 }, (_, i): Pane => [i % 2 ? 8 : 34, i % 2 ? 0.46 : 0.66, 'cut', [polar(0.58, (i / 10) * TAU - 0.26), polar(1, (i / 10) * TAU), polar(0.58, (i / 10) * TAU + 0.26)]]),
    [48, 0.82, 'round', oval(0, 0, 0.58)],
    [38, 0.7, 'round', oval(0, 0, 0.3)],
  ],
  flower: [
    [130, 0.42, 'cut', [[-0.05, 0.1], [0.05, 0.1], [0.05, 1], [-0.05, 1]]],
    [110, 0.6, 'round', [[0.04, 0.86], [0.36, 0.48], [0.7, 0.5], [0.5, 0.8]]],
    [130, 0.42, 'round', [[-0.04, 0.9], [-0.36, 0.56], [-0.7, 0.62], [-0.46, 0.88]]],
    ...Array.from({ length: 6 }, (_, i): Pane => [i % 2 ? 350 : 12, i % 2 ? 0.64 : 0.46, 'round', oval(...polar(0.4, (i / 6) * TAU + 0.5, 0, -0.32), 0.3, 0.22, 8, (i / 6) * TAU + 0.5)]),
    [48, 0.84, 'round', oval(0, -0.32, 0.2)],
  ],
  heart: [
    [350, 0.46, 'round', [[0, -0.42], [-0.34, -0.8], [-0.84, -0.64], [-0.92, -0.1], [-0.5, 0.44], [0, 0.88], [0.02, 0.2]]],
    [12, 0.58, 'round', [[0, -0.42], [0.34, -0.8], [0.84, -0.64], [0.92, -0.1], [0.5, 0.44], [0, 0.88], [-0.02, 0.2]]],
    [40, 0.8, 'cut', [[0, -0.3], [0.24, 0.06], [0, 0.44], [-0.24, 0.06]]],
  ],
  whale: [
    [200, 0.42, 'round', [[-0.62, 0.02], [-1, -0.16], [-0.98, -0.52], [-0.76, -0.36], [-0.54, -0.56], [-0.46, -0.14]]],
    [214, 0.42, 'round', [[-0.66, 0], [-0.3, -0.04], [0.1, -0.36], [0.6, -0.36], [0.96, 0], [0.92, 0.42], [0.5, 0.66], [-0.1, 0.56], [-0.5, 0.32]]],
    [196, 0.76, 'round', [[0.94, 0.3], [0.5, 0.28], [0.06, 0.36], [-0.26, 0.42], [0.06, 0.6], [0.5, 0.66], [0.84, 0.52]]],
    [190, 0.8, 'round', [[0.46, -0.4], [0.3, -0.72], [0.12, -0.6], [0.24, -0.92], [0.5, -0.8], [0.74, -0.94], [0.86, -0.62], [0.68, -0.72], [0.54, -0.4]]],
    [48, 0.9, 'round', oval(0.68, 0.08, 0.08)],
  ],
  balloon: [
    [6, 0.46, 'round', [[0, -0.96], [-0.52, -0.8], [-0.72, -0.34], [-0.5, 0.12], [-0.18, 0.44], [0.18, 0.44], [0.5, 0.12], [0.72, -0.34], [0.52, -0.8]]],
    [46, 0.8, 'round', [[0, -0.96], [-0.34, -0.74], [-0.42, -0.3], [-0.28, 0.16], [-0.08, 0.44], [0.08, 0.44], [0.28, 0.16], [0.42, -0.3], [0.34, -0.74]]],
    [210, 0.46, 'round', [[0, -0.96], [-0.14, -0.6], [-0.14, 0], [-0.04, 0.44], [0.04, 0.44], [0.14, 0], [0.14, -0.6]]],
    [28, 0.4, 'cut', [[-0.18, 0.62], [0.18, 0.62], [0.13, 0.92], [-0.13, 0.92]]],
  ],
  snail: [
    [90, 0.62, 'round', [[-0.94, 0.7], [-0.4, 0.42], [0.3, 0.44], [0.58, 0.1], [0.62, -0.3], [0.88, -0.36], [0.98, -0.02], [0.8, 0.5], [0.44, 0.76], [-0.3, 0.8]]],
    [20, 0.52, 'round', oval(-0.16, -0.02, 0.62, 0.6)],
    [44, 0.78, 'round', oval(-0.1, 0.02, 0.42, 0.4)],
    [350, 0.52, 'round', oval(-0.16, 0, 0.2)],
    [90, 0.5, 'cut', [[0.66, -0.34], [0.6, -0.72], [0.7, -0.72], [0.76, -0.36]]],
    [90, 0.5, 'cut', [[0.8, -0.36], [0.92, -0.72], [1, -0.66], [0.88, -0.3]]],
  ],
  leaf: [
    [110, 0.6, 'round', [[0, -0.98], [-0.36, -0.6], [-0.66, -0.06], [-0.44, 0.44], [0, 0.72], [-0.03, 0]]],
    [140, 0.42, 'round', [[0, -0.98], [0.36, -0.6], [0.66, -0.06], [0.44, 0.44], [0, 0.72], [0.03, 0]]],
    [46, 0.78, 'cut', [[-0.05, 0.6], [0, -0.7], [0.05, 0.6], [0.05, 1], [-0.05, 1]]],
  ],
} satisfies Record<string, readonly Pane[]>;
type FigureName = keyof typeof FIGURES;
const NAMES = Object.keys(FIGURES) as FigureName[];

const tracePane = (ctx: Ctx, [, , cut, points]: Pane) => {
  if (cut === 'round') traceSmooth(ctx, points);
  else {
    points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
  }
};

// ── Windows. The origin is on the floor below the middle, heights go up. ─────────

/** A glass figure on its thread: place across, height, radius */
interface Hung {
  name: FigureName;
  x: number;
  h: number;
  r: number;
}
interface Opening {
  trace: (ctx: Ctx) => void;
  /** Glazing bars, as lines */
  bars: readonly (readonly [Dot, Dot])[];
  half: number;
  top: number;
}
const SILL = 0.3;
const OPENINGS: readonly Opening[] = [
  { half: 0.29, top: 0.9, bars: [[[0, SILL], [0, 0.9]], [[-0.29, 0.6], [0.29, 0.6]]], trace: (c) => c.rect(-0.29, SILL, 0.58, 0.6) },
  {
    half: 0.29,
    top: 0.93,
    bars: [[[-0.29, 0.64], [0.29, 0.64]], [[0, 0.64], [0, 0.93]], [[0, 0.64], [-0.21, 0.85]], [[0, 0.64], [0.21, 0.85]]],
    trace: (c) => {
      c.moveTo(-0.29, SILL);
      c.lineTo(0.29, SILL);
      c.lineTo(0.29, 0.64);
      c.arc(0, 0.64, 0.29, 0, Math.PI);
      c.closePath();
    },
  },
  { half: 0.3, top: 0.92, bars: [[[-0.3, 0.62], [0.3, 0.62]], [[0, 0.32], [0, 0.92]]], trace: (c) => c.arc(0, 0.62, 0.3, 0, TAU) },
  { half: 0.31, top: 0.86, bars: [[[-0.105, SILL], [-0.105, 0.86]], [[0.105, SILL], [0.105, 0.86]]], trace: (c) => c.roundRect(-0.31, SILL, 0.62, 0.56, 0.05) },
];
/** The large one where all the figures meet */
const WIDE: Opening = {
  half: 0.44,
  top: 0.93,
  bars: [[[-0.15, SILL], [-0.15, 0.93]], [[0.15, SILL], [0.15, 0.93]]],
  trace: (c) => c.roundRect(-0.44, SILL, 0.88, 0.63, [0, 0, 0.14, 0.14]),
};

/** Where the sun sends a point of the window: sideways and forwards for each unit of height */
interface Sun {
  side: number;
  ahead: number;
  grow: number;
}

interface Room {
  pen: Pen;
  look: Look;
  line: string;
  sun: Sun;
  light: string;
  floor: string;
  /** Strong colours for blankets and chairs */
  cloths: readonly string[];
  wood: string;
  opening: Opening;
  glass: readonly Hung[];
  wear: (k: number) => Wear;
  fur: Fur;
}

/**
 * The window and its glass as light on a level plane `z` above the floor. The
 * sun sends every point along the same line, so floor, beds and hands agree.
 */
function castLight({ pen, sun, opening, glass, light, look, floor }: Room, z = 0, on?: (ctx: Ctx) => void, blocked: readonly FigureName[] = []) {
  const { ctx } = pen;
  ctx.save();
  if (on) {
    ctx.beginPath();
    on(ctx);
    ctx.clip();
  }
  ctx.transform(sun.grow, 0, sun.side, sun.ahead, -sun.side * z, -(sun.ahead + 1) * z);
  ctx.beginPath();
  opening.trace(ctx);
  ctx.fillStyle = withAlpha(light, on ? 0.6 : 0.8);
  ctx.fill();
  ctx.clip();
  ctx.lineWidth = 0.024;
  ctx.strokeStyle = withAlpha(on ? look.ink : floor, on ? 0.12 : 0.62);
  for (const [a, b] of opening.bars) {
    ctx.beginPath();
    ctx.moveTo(...a);
    ctx.lineTo(...b);
    ctx.stroke();
  }
  for (const { name, x, h, r } of glass) {
    if (blocked.includes(name)) continue;
    ctx.save();
    ctx.translate(x, h);
    ctx.scale(r, -r);
    for (const pane of FIGURES[name] as readonly Pane[]) {
      ctx.beginPath();
      tracePane(ctx, pane);
      ctx.fillStyle = withAlpha(near(look, pane[0], Math.max(0.46, pane[1])), 0.96);
      ctx.fill();
      ctx.lineWidth = Math.max(0.05, 0.8 / (pen.pixel * r));
      ctx.strokeStyle = withAlpha(lerpColor(floor, look.ink, 0.45), 0.7);
      ctx.stroke();
    }
    ctx.restore();
  }
  ctx.restore();
}

function hangGlass(pen: Pen, look: Look, top: number, { name, x, h, r }: Hung, line: string) {
  pen.line(line, 0.006, [x, -top], [x, -h - r * 0.7]);
  pen.at(x, -h, r, (g) => {
    for (const pane of FIGURES[name] as readonly Pane[]) {
      const color = near(look, pane[0], pane[1]);
      g.form(color, (c) => tracePane(c, pane), 0.11, line);
      if (g.pixel > 26) g.clip((c) => tracePane(c, pane), () => {
        // Light in the glass
        const [px, py] = pane[3][0];
        g.facet(withAlpha(look.pale, 0.34), [px - 0.5, py - 0.6], [px - 0.3, py - 0.6], [px + 0.5, py + 0.9], [px + 0.2, py + 0.9]);
      });
    }
  });
  pen.disc(line, x, -top + 0.004, 0.013);
}

// ── People at home ─────────

const POSE = {
  stand: { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[-0.08, -0.46], [0.13, -0.5]], feet: [[-0.05, 0], [0.05, 0]] },
  pour: { hip: [-0.02, -0.46], neck: [0.05, -0.77], hands: [[0.24, -0.56], [0.27, -0.58]], feet: [[-0.1, 0], [0.07, 0]], nod: 0.14 },
  kneel: { hip: [-0.12, -0.24], neck: [0.12, -0.46], hands: [[0.3, -0.05], [0.36, -0.03]], feet: [[-0.3, -0.03], [-0.27, -0.02]], nod: 0.3 },
  sit: { hip: [0, -0.22], neck: [-0.02, -0.54], hands: [[0.2, -0.38], [0.18, -0.32]], feet: [[0.32, 0], [0.26, 0.01]], nod: 0.1 },
  floor: { hip: [0, -0.07], neck: [-0.04, -0.39], hands: [[0.26, -0.3], [0.22, -0.16]], feet: [[0.36, -0.02], [0.3, 0]], mood: 'laugh' },
  jump: { hip: [0, -0.62], neck: [0.04, -0.93], hands: [[-0.26, -1.06], [0.3, -1.1]], feet: [[-0.2, -0.36], [0.14, -0.24]], mood: 'laugh' },
  reach: { hip: [0, -0.46], neck: [0.04, -0.77], hands: [[0.26, -1], [0.18, -1.05]], feet: [[-0.04, 0], [0.06, -0.02]], nod: -0.24 },
} satisfies Record<string, Pose>;

function baby(pen: Pen, look: Look, wear: Wear) {
  const suit = wear.top;
  pen.limb(suit, [[-0.1, -0.12], [-0.34, -0.06], [-0.42, -0.1]], [0.1, 0.08, 0.07]);
  pen.blob(suit, [[0, -0.56], [0.2, -0.44], [0.28, -0.14], [0.18, 0], [-0.18, 0], [-0.28, -0.14], [-0.2, -0.44]]);
  for (const [x, y] of [[-0.1, -0.3], [0.08, -0.36], [0.1, -0.16], [-0.12, -0.12]]) pen.disc(wear.trim, x, y, 0.03);
  pen.limb(suit, [[0.1, -0.1], [0.32, 0], [0.46, -0.04]], [0.11, 0.085, 0.075]);
  pen.ball(wear.trim, 0.5, -0.07, 0.07, 0.09);
  pen.ball(wear.trim, -0.45, -0.13, 0.06, 0.08);
  pen.limb(wear.skin, [[-0.16, -0.42], [-0.3, -0.3], [-0.24, -0.16]], [0.055, 0.05, 0.045]);
  pen.limb(suit, [[-0.16, -0.42], [-0.29, -0.3]], [0.075, 0.066]);
  pen.at(0.01, -0.8, 0.29, (head) => drawHead(head, { ...wear, style: 0, hat: 'none' }, 0, 'laugh'), 0.06, false, 0.08);
}

/** An open hand with four fingers, seen from the palm. The wrist is at the origin, fingers point up. */
function openHand(pen: Pen, skin: string) {
  for (const [x, y, turn, long] of [[-0.3, -0.62, -0.3, 0.36], [-0.1, -0.74, -0.08, 0.42], [0.12, -0.72, 0.12, 0.4], [0.32, -0.6, 0.34, 0.32]]) pen.limb(skin, [[x, y], [x + Math.sin(turn) * long, y - Math.cos(turn) * long]], [0.12, 0.1]);
  pen.limb(skin, [[-0.26, -0.3], [-0.6, -0.5], [-0.7, -0.72]], [0.14, 0.13, 0.1]);
  pen.blob(skin, [[-0.2, 0.06], [0.2, 0.06], [0.42, -0.34], [0.38, -0.72], [0, -0.82], [-0.38, -0.7], [-0.4, -0.32]]);
}

function dog(pen: Pen, look: Look, coat: string, ear: string, asleep: boolean) {
  pen.limb(coat, [[-0.5, -0.2], [-0.74, -0.24], [-0.84, -0.42]], [0.05, 0.045, 0.025]);
  for (const x of [-0.42, 0.3]) pen.limb(deep(look, coat, 0.16), [[x, -0.14], [x + 0.18, -0.03], [x + 0.34, -0.03]], [0.08, 0.05, 0.045]);
  pen.blob(coat, [[-0.6, -0.1], [-0.56, -0.34], [-0.2, -0.42], [0.3, -0.42], [0.54, -0.28], [0.5, -0.02], [0, 0.01], [-0.5, 0.01]]);
  pen.disc(ear, -0.16, -0.32, 0.18, 0.09);
  for (const x of [-0.5, 0.2]) pen.limb(coat, [[x, -0.1], [x + 0.2, 0], [x + 0.38, 0]], [0.1, 0.055, 0.045]);
  pen.at(0.66, asleep ? -0.16 : -0.42, 1, (head) => {
    head.blob(coat, [[-0.22, -0.02], [-0.18, -0.2], [0, -0.24], [0.16, -0.14], [0.36, -0.06], [0.38, 0.06], [0.2, 0.12], [-0.1, 0.12]]);
    head.ball(look.ink, 0.37, -0.03, 0.05, 0.04);
    if (asleep) head.arc(look.ink, 0.022, 0.08, -0.07, 0.05, 0.1, Math.PI - 0.1);
    else head.disc(look.ink, 0.08, -0.07, 0.03, 0.036);
    head.blob(ear, [[-0.14, -0.2], [-0.02, -0.16], [0, 0.08], [-0.1, 0.2], [-0.2, 0.06]]);
  }, asleep ? 0.1 : -0.1);
}

/** Ready to jump: the chest low, the back high, one paw on the prey at the right */
function catPounce(pen: Pen, fur: Fur) {
  furLimb(pen, fur, [[-0.5, -0.5], [-0.62, -0.74], [-0.5, -0.98], [-0.66, -1.12]], [0.05, 0.052, 0.046, 0.026], true);
  furLimb(pen, fur, [[-0.24, -0.34], [-0.2, -0.18], [-0.3, -0.05]], [0.1, 0.07, 0.05], false, true);
  furLimb(pen, fur, [[0.3, -0.2], [0.46, -0.06], [0.7, -0.04]], [0.07, 0.055, 0.05], false, true);
  pelt(pen, fur, [[-0.58, -0.36], [-0.54, -0.58], [-0.34, -0.66], [-0.04, -0.54], [0.26, -0.4], [0.44, -0.24], [0.36, -0.07], [0.08, -0.1], [-0.26, -0.18], [-0.48, -0.2]], [-0.6, -0.68, 0.46, -0.06], true);
  furLimb(pen, fur, [[-0.4, -0.38], [-0.3, -0.18], [-0.44, -0.05]], [0.14, 0.085, 0.054]);
  paw(pen, fur, -0.4, -0.04);
  furLimb(pen, fur, [[0.24, -0.26], [0.5, -0.34], [0.76, -0.22]], [0.08, 0.06, 0.05]);
  paw(pen, fur, 0.8, -0.2, 0.062, 0.6);
  headAt(pen, fur, 0.42, -0.42, 0.21, 'keen', 0.14, [0.8, 0.7]);
}

// ── What happens below each window. y grows towards the viewer, 0 is the foot of the wall. ─────────

interface Scene {
  /** Figures that this story needs */
  glass?: readonly FigureName[];
  opening?: Opening;
  /** Size and height of the glass */
  scale?: number;
  lift?: number;
  /** Figures whose light never gets to the floor */
  blocked?: readonly FigureName[] | 'all';
  /** Before the light falls: carpets */
  rug?: (room: Room) => void;
  draw: (room: Room) => void;
}

const rugOval = ({ pen, cloths, look }: Room, x: number, y: number, rx: number, ry: number, k: number) => {
  pen.ball(cloths[k % cloths.length], x, y, rx, ry, 0, 0.012);
  pen.disc(lerpColor(cloths[k % cloths.length], look.pale, 0.55), x, y, rx * 0.88, ry * 0.84);
  pen.disc(cloths[k % cloths.length], x, y, rx * 0.8, ry * 0.75);
  if (pen.pixel > 100) for (let i = 0; i < 22; i++) pen.disc(lerpColor(cloths[(k + 1) % cloths.length], look.pale, 0.3), ...((a: number): Dot => [x + Math.cos(a) * rx * 0.94, y + Math.sin(a) * ry * 0.92])((i / 22) * TAU), 0.012, 0.009);
};
const rugFringed = ({ pen, cloths, look }: Room, x: number, y: number, w: number, h: number, k: number) => {
  const tone = cloths[k % cloths.length];
  for (let i = 0; i <= 16; i++) for (const s of [-1, 1]) pen.line(lerpColor(tone, look.pale, 0.6), 0.008, [x + s * w, y - h + (i / 8) * h], [x + s * (w + 0.035), y - h + (i / 8) * h]);
  pen.box(tone, x - w, y - h, w * 2, h * 2, 0, 0.012);
  pen.flat(lerpColor(tone, look.pale, 0.5), x - w + 0.03, y - h + 0.03, w * 2 - 0.06, h * 2 - 0.06);
  pen.flat(lerpColor(tone, look.ink, 0.16), x - w + 0.055, y - h + 0.05, w * 2 - 0.11, h * 2 - 0.1);
};
const shadow = (pen: Pen, line: string, x: number, y: number, rx: number, ry = rx * 0.24) => pen.disc(withAlpha(line, 0.26), x, y, rx, ry);

const SCENES: readonly Scene[] = [
  { // A red fish lies on the bed
    glass: ['fish'],
    scale: 1.12,
    blocked: 'all',
    draw: (room) => {
      const { pen, look, line, cloths, wood, fur } = room;
      const wear = { ...room.wear(0), style: 1, hat: 'none' as const, child: true };
      const [lift, x0, x1, back, front] = [0.17, -0.3, 0.74, 0.12, 0.52];
      const [quilt, sheet] = [lerpColor(look.pale, cloths[1 % cloths.length], 0.22), lerpColor(look.pale, look.ink, 0.04)];
      shadow(pen, line, 0.24, front + 0.02, 0.62, 0.07);
      pen.box(wood, x0 - 0.05, back - lift - 0.24, 0.06, front - back + 0.24 + lift, [0.03, 0.03, 0, 0], 0.013);
      pen.box(sheet, x0, back - lift, x1 - x0, front - back, 0.03, 0.013);
      // Pillow and the child who has just woken up
      pen.blob(look.pale, [[x0 + 0.02, back - lift + 0.05], [x0 + 0.2, back - lift + 0.03], [x0 + 0.24, back - lift + 0.18], [x0 + 0.2, back - lift + 0.34], [x0 + 0.02, back - lift + 0.33], [x0 + 0.05, back - lift + 0.18]], 0.011);
      pen.at(x0 + 0.15, back - lift + 0.19, 0.078, (head) => drawHead(head, wear, 0, 'laugh'), 1.1, false, 0.13);
      const cover = (c: Ctx) => c.roundRect(x0 + 0.27, back - lift - 0.012, x1 - x0 - 0.27, front - back + 0.02, [0.02, 0.05, 0.02, 0.02]);
      pen.form(quilt, cover, 0.013);
      pen.clip(cover, () => {
        for (let i = 1; i < 7; i++) pen.line(lerpColor(quilt, look.ink, 0.12), 0.006, [x0 + 0.27 + i * 0.125, back - lift - 0.02], [x0 + 0.27 + i * 0.125, front]);
        for (let i = 1; i < 4; i++) pen.line(lerpColor(quilt, look.ink, 0.12), 0.006, [x0 + 0.27, back - lift + i * 0.105], [x1, back - lift + i * 0.105]);
      });
      castLight(room, lift, cover);
      pen.box(lerpColor(look.pale, cloths[1 % cloths.length], 0.5), x0 + 0.25, back - lift - 0.014, 0.075, front - back + 0.024, 0.02, 0.011);
      for (const y of [0.13, 0.25]) pen.ball(wear.skin, x0 + 0.265, back - lift + y, 0.03, 0.022, 0, 0.01);
      // Side of the bed
      pen.box(lerpColor(quilt, cloths[1 % cloths.length], 0.45), x0 + 0.27, front - lift + 0.006, x1 - x0 - 0.27, lift * 0.66, [0, 0, 0.03, 0.03], 0.013);
      pen.box(wood, x0, front - lift * 0.5, x1 - x0, 0.05, 0, 0.012);
      pen.box(wood, x1 - 0.01, back - lift - 0.1, 0.055, front - back + 0.13 + lift, [0.03, 0.03, 0, 0], 0.013);
      for (const x of [x0 - 0.05, x1 - 0.01]) pen.box(deep(look, wood, 0.2), x + 0.005, front, 0.045, 0.05, 0.01, 0.011);
      pen.at(x1 - 0.16, back - lift + 0.12, 0.27, (cat) => catSleep(cat, fur), 0, true);
    },
  },
  { // A blue boat sails on a bald head
    glass: ['boat', 'sun', 'leaf'],
    scale: 0.58,
    lift: 0.09,
    blocked: ['boat'],
    draw: (room) => {
      const { pen, look, line, cloths } = room;
      const size = 0.84;
      const wear: Wear = { ...room.wear(0), style: 6, hat: 'none', build: 1.3, legs: 'trousers', child: true };
      const high = 0.46;
      const [{ h }] = room.glass;
      const [x, y] = [room.sun.side * (h - high), room.sun.ahead * (h - high) + 0.03];
      shadow(pen, line, x, y + 0.12, 0.3, 0.06);
      const pouf = cloths[2 % cloths.length];
      pen.blob(pouf, [[x - 0.17, y - 0.02], [x - 0.15, y - 0.11], [x + 0.12, y - 0.11], [x + 0.15, y - 0.02], [x + 0.12, y + 0.07], [x - 0.13, y + 0.07]], 0.013);
      pen.curve(deep(look, pouf, 0.4), 0.007, [[x - 0.17, y - 0.03], [x, y], [x + 0.15, y - 0.03]]);
      pen.at(x, y + 0.03, size, (p) => drawPerson(p, wear, { hip: [0, -0.16], neck: [0, -0.4], hands: [[-0.17, -0.2], [0.17, -0.2]], feet: [[-0.17, 0.1], [0.17, 0.1]], face: 0, legs: [1, -1], nod: 0 }, {
        head: (h) => {
          // Reading glasses with tinted lenses
          for (const s of [-1, 1]) h.ball(lerpColor(near(look, 200, 0.7), wear.skin, 0.4), s * 0.36, 0.02, 0.24, 0.22, 0, 0.09);
          for (const s of [-1, 1]) h.disc(look.ink, s * 0.36, 0.03, 0.08, 0.1);
        },
      }), 0, false, 0.017);
      castLight({ ...room, light: light(look, wear.skin, 0.35), glass: [{ ...room.glass[0], r: 0.072 }] }, high, (c) => {
        // The crown of the head, down to the glasses
        const [cx, cy, r] = [x, y + 0.03 - 0.54 * size, 0.128 * size];
        c.moveTo(cx - r * 0.93, cy - r * 0.2);
        c.bezierCurveTo(cx - r * 0.9, cy - r * 1.32, cx + r * 0.9, cy - r * 1.32, cx + r * 0.93, cy - r * 0.2);
        c.quadraticCurveTo(cx, cy - r * 0.34, cx - r * 0.93, cy - r * 0.2);
      });
      // The newspaper: columns that say nothing
      const paper = lerpColor(look.pale, look.ink, 0.08);
      for (const s of [-1, 1]) pen.poly(s < 0 ? paper : lerpColor(paper, look.ink, 0.1), [[x, y - 0.17], [x + s * 0.18, y - 0.2], [x + s * 0.185, y + 0.02], [x, y + 0.04]], 0.01);
      if (pen.pixel > 90) for (const s of [-1, 1]) for (let i = 0; i < 6; i++) pen.line(withAlpha(look.ink, 0.5), 0.006, [x + s * 0.02, y - 0.13 + i * 0.026], [x + s * (i % 3 ? 0.16 : 0.09), y - 0.147 + i * 0.026]);
      for (const s of [-1, 1]) pen.ball(wear.skin, x + s * 0.178, y - 0.1, 0.026, 0.03, 0, 0.01);
    },
  },
  { // A yellow bird on the carpet, and a cat with plans
    glass: ['bird'],
    scale: 1.1,
    rug: (room) => rugOval(room, 0.3, 0.42, 0.52, 0.2, 0),
    draw: (room) => {
      const { pen, line, fur } = room;
      shadow(pen, line, -0.2, 0.52, 0.24, 0.035);
      pen.at(-0.21, 0.53, 0.46, (cat) => catPounce(cat, fur));
    },
  },
  { // A baby has a green moon in the hand
    glass: ['moon'],
    scale: 0.7,
    blocked: ['moon'],
    rug: (room) => rugFringed(room, 0.2, 0.42, 0.42, 0.17, 2),
    draw: (room) => {
      const { pen, look, line, cloths } = room;
      const wear = room.wear(0);
      const [x, y, s] = [0.02, 0.5, 0.42];
      shadow(pen, line, x + 0.04, y, 0.24, 0.04);
      pen.at(x, y, s, (p) => baby(p, look, wear), 0, false, 0.03);
      const lift = 0.16;
      const [{ h, r }] = room.glass;
      // The middle of the moon, where the hand waits for it
      const [hx, hy] = [room.sun.side * (h - lift), room.sun.ahead * (h - lift) - lift + 0.06];
      pen.at(x, y, s, (p) => {
        const to: Dot = [(hx - x) / s - 0.02, (hy - y) / s + 0.03];
        p.limb(wear.skin, [[0.16, -0.42], [0.36, -0.28], to], [0.06, 0.055, 0.05]);
        p.limb(wear.top, [[0.16, -0.42], [0.36, -0.28], [mix(0.36, to[0], 0.4), mix(-0.28, to[1], 0.4)]], [0.08, 0.075, 0.07]);
      }, 0, false, 0.03);
      pen.at(hx, hy + 0.02, 0.125, (palm) => openHand(palm, wear.skin), 0.1, false, 0.09);
      castLight({ ...room, light: wear.skin, glass: [{ name: 'moon', x: 0, h, r: r * 0.8 }] }, lift, (c) => c.ellipse(hx, hy - 0.06, 0.12, 0.1, 0, 0, TAU));
      // Toy bricks and a ball
      for (const [bx, by, k] of [[0.56, 0.5, 0], [0.65, 0.5, 1], [0.6, 0.425, 2]]) pen.box(cloths[k % cloths.length], bx, by, 0.075, 0.075, 0.008, 0.011);
      pen.ball(cloths[1 % cloths.length], -0.3, 0.5, 0.06, 0.06, 0, 0.011);
      pen.curve(look.pale, 0.012, [[-0.355, 0.49], [-0.3, 0.52], [-0.245, 0.49]]);
    },
  },
  { // At noon all of them meet
    glass: ['fish', 'boat', 'bird', 'moon'],
    opening: WIDE,
    scale: 0.94,
    rug: (room) => rugOval(room, 0.32, 0.42, 0.7, 0.24, 1),
    draw: (room) => {
      const { pen, line } = room;
      const crowd: [number, number, number, Pose, boolean, boolean][] = [
        [-0.33, 0.36, 0.62, POSE.floor, false, false],
        [0.88, 0.16, 0.54, { ...POSE.kneel, mood: 'laugh' }, true, true],
      ];
      crowd.sort((a, b) => a[1] - b[1]).forEach(([x, y, size, pose, mirror, child], k) => {
        shadow(pen, line, x, y, 0.14, 0.03);
        pen.at(x, y, size, (p) => drawPerson(p, { ...room.wear(k), child }, pose), 0, mirror, 0.02);
      });
      const { look } = room;
      pen.at(-0.22, 0.67, 0.34, (d) => dog(d, look, near(look, 28, 0.52), near(look, 20, 0.28), false), 0, false, 0.035);
    },
  },
  { // A girl draws round the light before it moves on
    draw: (room) => {
      const { pen, look, line, cloths } = room;
      const wear: Wear = { ...room.wear(0), style: 5, hat: 'none', child: true, legs: 'trousers' };
      shadow(pen, line, -0.16, 0.56, 0.2, 0.035);
      const [{ x, h, r }] = room.glass;
      const { sun } = room;
      // Chalk line along a part of the figure's round
      const round = (a: number): Dot => {
        const [u, v] = [x + Math.cos(a) * r * 1.16, h + Math.sin(a) * r * 1.16];
        return [u * sun.grow + sun.side * v, sun.ahead * v];
      };
      pen.curve(cloths[2 % cloths.length], 0.016, Array.from({ length: 9 }, (_, i) => round(1.1 + i * 0.36)));
      const hand = round(1.1 + 8 * 0.36);
      const s = 0.62;
      const at: Dot = [hand[0] - 0.24, hand[1] + 0.09];
      pen.at(at[0], at[1], s, (p) => drawPerson(p, wear, { ...POSE.kneel, hands: [[0.2, -0.03], [(hand[0] - at[0]) / s, (hand[1] - at[1]) / s - 0.02]] }), 0, false, 0.02);
      for (const [cx, k] of [[at[0] - 0.12, 0], [at[0] - 0.06, 1], [at[0], 2]]) pen.line(lerpColor(cloths[k % cloths.length], look.pale, 0.3), 0.02, [cx, at[1] + 0.08], [cx + 0.03, at[1] + 0.075]);
    },
  },
  { // The dog has the warmest place
    draw: (room) => {
      const { pen, look, line } = room;
      const [{ h }] = room.glass;
      const [x, y] = [room.sun.side * h - 0.1, room.sun.ahead * h + 0.12];
      shadow(pen, line, x + 0.02, y, 0.3, 0.04);
      const coat = near(look, 30, 0.6);
      pen.at(x, y, 0.46, (d) => dog(d, look, coat, near(look, 20, 0.32), true), 0, false, 0.028);
      castLight(room, 0.15, (c) => traceSmooth(c, ([[-0.58, -0.12], [-0.54, -0.33], [-0.2, -0.41], [0.3, -0.41], [0.52, -0.28], [0.5, -0.1], [0, -0.08], [-0.5, -0.08]] as Dot[]).map(([a, b]): Dot => [x + a * 0.46, y + b * 0.46])));
      for (const [dx, dy, r] of [[0.42, -0.24, 0.02], [0.48, -0.34, 0.028]]) pen.arc(line, 0.008, x + dx, y + dy, r, 0.4, 5.4);
    },
  },
  { // A gentleman waters a flower of light
    glass: ['flower'],
    scale: 1.14,
    draw: (room) => {
      const { pen, look, line } = room;
      const wear: Wear = { ...room.wear(0), hat: 'straw', hatColor: near(look, 44, 0.76), legs: 'trousers' };
      const s = 0.74;
      const [x, y] = [-0.24, 0.5];
      shadow(pen, line, x, y, 0.16, 0.03);
      const can = near(look, 150, 0.42);
      pen.at(x, y, s, (p) => drawPerson(p, wear, POSE.pour, {
        held: [null, (h) => {
          h.limb(can, [[0.12, 0.08], [0.24, 0], [0.3, -0.03]], [0.018, 0.014, 0.014]);
          h.poly(can, [[0.28, -0.07], [0.335, -0.02], [0.3, 0.02]]);
          h.box(can, -0.04, 0, 0.17, 0.13, 0.015);
          h.arc(can, 0.018, 0.02, 0.0, 0.05, Math.PI, TAU);
          h.ball(wear.skin, 0, -0.02, 0.031);
        }],
      }), 0, false, 0.02);
      const drops = near(look, 205, 0.66);
      for (let i = 0; i < 9; i++) pen.disc(drops, x + (0.6 + (i % 3) * 0.035 + Math.floor(i / 3) * 0.02) * s, y - (0.56 - Math.floor(i / 3) * 0.12 - (i % 3) * 0.03) * s, 0.008, 0.014, -0.2);
    },
  },
  { // Jumps from butterfly to butterfly
    glass: ['butterfly'],
    scale: 1.1,
    draw: (room) => {
      const { pen, line } = room;
      const wear: Wear = { ...room.wear(0), child: true, legs: 'skirt', style: 3 };
      const [{ h }] = room.glass;
      const [x, y] = [room.sun.side * h + 0.02, room.sun.ahead * h + 0.02];
      shadow(pen, line, x, y, 0.1, 0.026);
      pen.at(x, y + 0.02, 0.6, (p) => drawPerson(p, wear, POSE.jump), 0, false, 0.02);
      for (const s of [-1, 1]) pen.arc(line, 0.008, x + s * 0.12, y - 0.04, 0.06, s < 0 ? Math.PI * 0.75 : -Math.PI * 0.05, s < 0 ? Math.PI * 1.05 : Math.PI * 0.25);
    },
  },
  { // Grandmother knits what the sun has laid in her lap
    glass: ['heart'],
    draw: (room) => {
      const { pen, look, line, cloths, fur } = room;
      const wear: Wear = { ...room.wear(0), style: 2, hat: 'none', hair: lerpColor(look.pale, look.ink, 0.22), legs: 'skirt', sleeve: 0.95 };
      const chair = cloths[0];
      const [x, y] = [0.12, 0.46];
      shadow(pen, line, x, y + 0.02, 0.32, 0.05);
      for (const s of [-1, 1]) pen.box(deep(look, room.wood, 0.2), x + s * 0.17 - 0.02, y - 0.05, 0.04, 0.07, 0.01, 0.011);
      pen.blob(chair, [[x - 0.2, y - 0.3], [x - 0.17, y - 0.52], [x, y - 0.58], [x + 0.17, y - 0.52], [x + 0.2, y - 0.3], [x + 0.18, y - 0.06], [x - 0.18, y - 0.06]], 0.013);
      pen.at(x, y - 0.02, 0.74, (p) => drawPerson(p, wear, { hip: [0, -0.24], neck: [0, -0.5], hands: [[-0.07, -0.31], [0.07, -0.31]], feet: [[-0.09, 0], [0.09, 0]], face: 0, arms: [1, -1] }), 0, false, 0.018);
      for (const s of [-1, 1]) pen.box(light(look, chair, 0.12), x + s * 0.2 - 0.05, y - 0.27, 0.1, 0.25, [0.05, 0.05, 0.02, 0.02], 0.013);
      // What she knits hangs down; the heart lands on it
      const wool = lerpColor(look.pale, cloths[1 % cloths.length], 0.2);
      const knit = (c: Ctx) => c.roundRect(x - 0.085, y - 0.245, 0.17, 0.2, 0.02);
      pen.form(wool, knit, 0.012);
      pen.clip(knit, () => {
        for (let i = 0; i < 8; i++) pen.line(lerpColor(wool, look.ink, 0.12), 0.006, [x - 0.1, y - 0.23 + i * 0.026], [x + 0.1, y - 0.23 + i * 0.026]);
      });
      pen.at(x, y - 0.14, 0.066, (g) => {
        for (const pane of FIGURES.heart as readonly Pane[]) g.form(near(look, pane[0], pane[1]), (c) => tracePane(c, pane), 0);
      });
      for (const s of [-1, 1]) pen.line(deep(look, near(look, 44, 0.7), 0.2), 0.012, [x + s * 0.02, y - 0.235], [x + s * 0.13, y - 0.3]);
      pen.curve(wool, 0.01, [[x + 0.08, y - 0.06], [x + 0.2, y + 0.06], [x + 0.32, y + 0.08], [x + 0.42, y + 0.1]]);
      pen.ball(wool, x + 0.46, y + 0.09, 0.055, 0.055, 0, 0.011);
      for (const t of [-0.5, 0, 0.5]) pen.curve(lerpColor(wool, look.ink, 0.25), 0.006, [[x + 0.42, y + 0.09 + t * 0.05], [x + 0.46, y + 0.07 + t * 0.06], [x + 0.505, y + 0.09 + t * 0.05]]);
      pen.at(x - 0.33, y + 0.1, 0.3, (cat) => catSit(cat, fur, 'happy'));
    },
  },
  { // A new one goes up
    draw: (room) => {
      const { pen, look, line, wood } = room;
      const wear: Wear = { ...room.wear(0), legs: 'trousers', cloth: 1 };
      const [x, y] = [-0.27, 0.16];
      shadow(pen, line, x, y + 0.02, 0.2, 0.03);
      for (const s of [-1, 1]) pen.line(line, 0.032, [x + s * 0.05, y - 0.32], [x + s * 0.13, y]);
      for (const s of [-1, 1]) pen.line(wood, 0.02, [x + s * 0.05, y - 0.32], [x + s * 0.13, y]);
      for (const t of [0, 0.36, 0.7]) pen.box(wood, x - 0.05 - t * 0.08, y - 0.33 + t * 0.32, 0.1 + t * 0.16, 0.024, 0.004, 0.01);
      pen.at(x, y - 0.325, 0.62, (p) => drawPerson(p, wear, POSE.reach), 0, false, 0.02);
    },
  },
];

// ── The house ─────────

/** What can be seen through a window: a pale morning */
function outside(pen: Pen, look: Look, { half, top }: Opening, k: number) {
  const sky = lerpColor(look.pale, look.single ? look.brights[0] : near(look, 205, 0.76), 0.3);
  pen.flat(sky, -half, -top, half * 2, top - SILL);
  pen.disc(lerpColor(look.pale, near(look, 48, 0.9), 0.4), half * 0.5, -top + 0.14, 0.09);
  const far = lerpColor(sky, look.single ? look.ink : near(look, 130, 0.5), 0.3);
  if (k % 2) for (let i = 0; i < 5; i++) {
    const [x, w, h] = [-half + i * 0.16 - 0.03, 0.14, 0.1 + ((i * 7 + k) % 3) * 0.035];
    pen.facet(lerpColor(sky, look.single ? look.ink : look.brights[wrap(i + k, look.brights.length)], 0.32), [x, -SILL], [x, -SILL - h], [x + w / 2, -SILL - h - 0.05], [x + w, -SILL - h], [x + w, -SILL]);
  }
  else for (const [x, r] of [[-0.24, 0.17], [0.06, 0.13], [0.3, 0.19]]) pen.disc(far, x, -SILL + 0.02, r, r * 0.85);
}

function drawWindow(room: Room, k: number, frame: string) {
  const { pen, look, line, opening, glass, cloths } = room;
  const { half, top, bars, trace } = opening;
  const up = (c: Ctx) => {
    c.save();
    c.scale(1, -1);
    trace(c);
    c.restore();
  };
  pen.stroke(line, 0.075, up);
  pen.stroke(frame, 0.054, up);
  pen.clip(up, () => outside(pen, look, opening, k));
  for (const [a, b] of bars) pen.line(frame, 0.022, [a[0], -a[1]], [b[0], -b[1]]);
  pen.box(frame, -half - 0.06, -SILL, half * 2 + 0.12, 0.036, 0.008, 0.012);
  // Curtains, tied back
  const cloth = cloths[wrap(k + 1, cloths.length)];
  if (top < 0.925 && half < 0.3) for (const s of [-1, 1]) {
    const x = s * (half + 0.035);
    const drape = (c: Ctx) => {
      c.moveTo(x + s * 0.07, -top - 0.06);
      c.lineTo(x - s * 0.13, -top - 0.06);
      c.bezierCurveTo(x - s * 0.1, -0.68, x + s * 0.02, -0.58, x + s * 0.03, -0.52);
      c.bezierCurveTo(x, -0.44, x - s * 0.03, -0.34, x - s * 0.02, -0.25);
      c.lineTo(x + s * 0.09, -0.25);
      c.closePath();
    };
    pen.form(cloth, drape, 0.012);
    pen.clip(drape, () => {
      for (const t of [-0.03, 0.02, 0.06]) pen.curve(deep(look, cloth, 0.22), 0.008, [[x - s * 0.02 + s * t, -top - 0.05], [x + s * 0.02 + s * t * 0.6, -0.54], [x + s * t, -0.24]]);
    });
    pen.box(light(look, cloth, 0.4), x - 0.03 + s * 0.035, -0.54, 0.06, 0.03, 0.01, 0.009);
  }
  if (top < 0.925 && half < 0.3) pen.line(line, 0.02, [-half - 0.14, -top - 0.06], [half + 0.14, -top - 0.06]);
  for (const one of glass) hangGlass(pen, look, top - (opening === OPENINGS[2] ? 0.3 - Math.sqrt(Math.max(0, 0.09 - one.x ** 2)) : 0), one, line);
}

/** Small things on the wall between two windows */
function onWall({ pen, look, line, cloths, wood }: Pick<Room, 'pen' | 'look' | 'line' | 'cloths' | 'wood'>, x: number, k: number, roll: number) {
  const tone = cloths[wrap(k, cloths.length)];
  if (roll < 0.26) {
    pen.box(wood, x - 0.075, -0.84, 0.15, 0.2, 0.005, 0.012);
    pen.flat(look.pale, x - 0.057, -0.822, 0.114, 0.164);
    pen.disc(tone, x, -0.74, 0.036, 0.046);
    pen.facet(deep(look, tone, 0.2), [x - 0.045, -0.665], [x, -0.72], [x + 0.045, -0.665]);
  } else if (roll < 0.5) {
    pen.box(wood, x - 0.1, -0.58, 0.2, 0.022, 0.004, 0.011);
    for (const [i, w, h] of [[0, 0.03, 0.12], [1, 0.024, 0.1], [2, 0.034, 0.13], [3, 0.026, 0.09]]) pen.box(cloths[wrap(k + i, cloths.length)], x - 0.085 + i * 0.034, -0.58 - h, w, h, 0.003, 0.009);
    pen.ball(light(look, tone, 0.3), x + 0.07, -0.61, 0.024, 0.028, 0, 0.009);
  } else if (roll < 0.74) {
    pen.ball(look.pale, x, -0.76, 0.08, 0.08, 0, 0.024);
    pen.line(line, 0.012, [x, -0.76], [x, -0.815]);
    pen.line(line, 0.012, [x, -0.76], [x + 0.034, -0.745]);
  } else {
    pen.line(line, 0.007, [x, -0.98], [x, -0.8]);
    pen.poly(tone, [[x - 0.05, -0.82], [x + 0.05, -0.82], [x + 0.036, -0.74], [x - 0.036, -0.74]], 0.011);
    const green = near(look, 135, 0.48);
    for (const [dx, dy] of [[-0.09, -0.7], [0.08, -0.66], [-0.03, -0.6], [0.05, -0.78]]) {
      pen.curve(green, 0.01, [[x, -0.82], [x + dx, -0.85], [x + dx * 1.2, dy]]);
      for (const t of [0.35, 0.7, 1]) pen.disc(green, x + dx * (0.9 + t * 0.3), mix(-0.84, dy, t), 0.018, 0.012, dx * 9);
    }
  }
}

/** A plant or a lamp on the floor beside a window */
function onFloor({ pen, look, line, cloths, wood }: Pick<Room, 'pen' | 'look' | 'line' | 'cloths' | 'wood'>, x: number, y: number, k: number, roll: number) {
  const tone = cloths[wrap(k + 2, cloths.length)];
  shadow(pen, line, x, y, 0.09, 0.02);
  if (roll < 0.55) {
    const green = near(look, 135, roll < 0.3 ? 0.42 : 0.55);
    for (const [a, long] of [[-0.8, 0.26], [0.75, 0.25], [-0.36, 0.36], [0.32, 0.34], [0, 0.42]]) pen.at(x, y - 0.13, 1, (leaf) => {
      leaf.blob(green, [[0, 0], [-0.045, -long * 0.5], [0, -long], [0.045, -long * 0.5]], 0.01);
      leaf.line(deep(look, green, 0.35), 0.006, [0, 0], [0, -long * 0.85]);
    }, a);
    pen.poly(tone, [[x - 0.075, y - 0.14], [x + 0.075, y - 0.14], [x + 0.052, y], [x - 0.052, y]], 0.012);
    pen.box(light(look, tone, 0.25), x - 0.085, y - 0.155, 0.17, 0.032, 0.006, 0.011);
  } else {
    pen.ball(wood, x, y - 0.01, 0.07, 0.022, 0, 0.011);
    pen.line(line, 0.02, [x, y - 0.02], [x, y - 0.56]);
    pen.poly(tone, [[x - 0.1, y - 0.5], [x + 0.1, y - 0.5], [x + 0.06, y - 0.66], [x - 0.06, y - 0.66]], 0.012);
    pen.line(light(look, tone, 0.5), 0.012, [x - 0.088, y - 0.52], [x + 0.088, y - 0.52]);
  }
}

// scheme-mode: semantic — bg tints the walls, foregrounds for glass, light and clothes
export const sunCatcherWindows: PatternGenerator = {
  name: 'sun-catcher-windows',
  displayName: 'Sun Catcher Windows',
  description:
    'Coloured glass figures hang in the windows, and the sun lays them larger on beds, carpets and people: a fish on the quilt, a boat on a bald head, a bird that a cat wants, a moon in a small hand.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const glassSize = getParam(options, paramDefs, 'glassSize');
    const lightPatches = getParam(options, paramDefs, 'lightPatches');
    const rooms = getParam(options, paramDefs, 'rooms');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.4, 78);
    const [slideX, slideY, firstScene, firstFigure, firstHue, sceneStep] = rolls(forkRand(rand), 6);
    const stride = pick([1, 3, 4, 7], sceneStep);
    const cellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.015);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, wall, deepFloor] = [1.12, 1.06, 0.76];
    const down = wall + deepFloor;
    const [offX, offY] = [(slideX - 0.5) * across, 0.16 + (slideY - 0.5) * 0.5];
    const colors = look.brights;
    const line = lerpColor(ink, colors[0], 0.06);
    const cloths = colors.map((_, i) => toned(look, colors[wrap(i + Math.floor(firstHue * colors.length), colors.length)], night ? 0.5 : 0.46));
    const wood = lerpColor(look.single ? toned(look, colors[0], 0.4) : near(look, 28, 0.42), ink, 0.1);
    const lightTone = look.single ? pale : lerpColor(pale, near(look, 48, 0.9), 0.35);
    const sun: Sun = { side: 0.5 * lightPatches, ahead: 0.74 * lightPatches, grow: 1.2 };
    const reach = halfX + 0.1;

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down); row++) {
      const base = offY + row * down;
      if (base - wall > halfY || base + deepFloor < -halfY) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const floor = night ? toned(look, lerpColor(bg, look.single ? colors[0] : near(look, 26, 0.4), 0.55), 0.24) : toned(look, look.single ? colors[0] : lerpColor(lerpColor(near(look, 10, 0.5), near(look, 42, 0.5), 0.6), lerpColor(ink, pale, 0.5), 0.42), 0.46);
      pen.at(0, base, 1, (house) => {
        const from = Math.floor((-halfX - shift) / across) - 1;
        const to = Math.ceil((halfX - shift) / across) + 1;
        // Walls: every room has two windows
        for (let col = from; col <= to; col++) if (wrap(col, 2) === 0) {
          const x = shift + (col - 0.5) * across;
          const place = Math.floor(col / 2);
          const hue = colors[wrap(place + row * 2 + Math.floor(firstHue * 9), colors.length)];
          const paper = night ? toned(look, lerpColor(bg, hue, 0.55), 0.32) : toned(look, lerpColor(bg, hue, 0.5), look.single ? 0.72 : 0.66);
          house.flat(paper, x, -wall, across * 2, wall);
          const mark = lerpColor(paper, night ? pale : ink, 0.1);
          const kind = wrap(place + row, 3);
          if (house.pixel > 60) for (let i = 0; i < 17; i++) {
            const px = x + (i + 0.5) * (across / 8.5);
            if (kind === 0) house.flat(mark, px - 0.02, -wall, 0.04, wall);
            else for (let j = 0; j < 7; j++) {
              const [qx, qy] = [px + (j % 2 ? across / 17 : 0), -wall + 0.08 + j * 0.15];
              if (kind === 1) house.facet(mark, [qx, qy - 0.026], [qx + 0.017, qy], [qx, qy + 0.026], [qx - 0.017, qy]);
              else for (const s of [-1, 1]) house.disc(mark, qx + s * 0.012, qy, 0.017, 0.01, s * 0.7);
            }
          }
          house.flat(lerpColor(paper, pale, 0.6), x, -0.075, across * 2, 0.075);
        }
        house.line(line, 0.01, [-reach, -0.075], [reach, -0.075]);
        house.flat(floor, -reach, 0, reach * 2, deepFloor);
        // Planks run towards the viewer
        const plank = lerpColor(floor, ink, 0.16);
        for (let i = 1; i < 6; i++) {
          const y = deepFloor * (i / 6) ** 1.25;
          house.line(plank, 0.007, [-reach, y], [reach, y]);
          for (let j = Math.floor((-halfX - shift) / 0.7) - 1; j * 0.7 + shift < halfX + 1; j++) house.line(plank, 0.007, [shift + (j + ((i * 5) % 7) / 7) * 0.7, y], [shift + (j + ((i * 5) % 7) / 7) * 0.7, deepFloor * ((i + 1) / 6) ** 1.25]);
        }
        house.line(line, 0.014, [-reach, 0], [reach, 0]);

        const places = [];
        for (let col = from; col <= to; col++) {
          const own = rolls(cellAt(row, col), 8);
          const serial = col + row * 5;
          const scene = SCENES[wrap(serial * stride + Math.floor(firstScene * SCENES.length), SCENES.length)];
          const opening = scene.opening ?? OPENINGS[Math.min(OPENINGS.length - 1, Math.floor(own[0] * OPENINGS.length))];
          const names = scene.glass ?? [NAMES[wrap(serial * 5 + Math.floor(firstFigure * NAMES.length), NAMES.length)]];
          const r = 0.185 * glassSize * (scene.scale ?? 1);
          const middle = (opening.top + SILL) / 2 + 0.02 + (scene.lift ?? 0);
          const count = names.length;
          const glass = names.map((name, i): Hung => count === 1 ? { name, x: 0, h: middle, r } : count === 3 ? { name, x: [0, -0.18, 0.18][i], h: middle + [0, 0.02, 0.06][i], r } : { name, x: (i - (count - 1) / 2) * 0.215, h: middle + (i % 2 ? -0.1 : 0.12), r });
          const spot = shift + col * across;
          const room: Omit<Room, 'pen'> = {
            look,
            line,
            sun,
            light: lightTone,
            floor,
            cloths,
            wood,
            opening,
            glass,
            fur: furOf(look, Math.floor(own[1] * 8)),
            wear: (k) => {
              const wear = wearOf(look, crowdAt(row, col, k), floor, colors.map((color) => toned(look, color, night ? 0.6 : 0.46)));
              return { ...wear, hat: wear.style === 6 ? 'none' : wear.hat };
            },
          };
          places.push({ spot, scene, room, own, col });
        }
        for (const { spot, room, own, col } of places) {
          house.at(spot + across / 2, 0, 1, (p) => {
            if (wrap(col, 2) === 1) {
              // The wall between two rooms, cut open
              p.box(lerpColor(pale, ink, 0.12), -0.035, -wall, 0.07, wall + 0.03, 0, 0.014);
            } else if (own[2] < rooms) onWall({ ...room, pen: p }, 0, col, own[3]);
          });
          house.at(spot, 0, 1, (p) => drawWindow({ ...room, pen: p }, col, lerpColor(pale, wood, look.single ? 0.1 : 0.12)));
        }
        for (const { spot, room, scene, own, col } of places) house.at(spot, 0, 1, (p) => {
          const here = { ...room, pen: p };
          scene.rug?.(here);
          if (scene.blocked !== 'all') castLight(here, 0, undefined, scene.blocked);
          // The rays between the glass and the floor
          const { half, top } = room.opening;
          p.facet(withAlpha(lightTone, 0.13), [-half, -SILL], [half, -SILL], [half * sun.grow + sun.side * top, sun.ahead * top], [-half * sun.grow + sun.side * top, sun.ahead * top]);
          if (own[4] < rooms * 0.8) onFloor(here, 0.53 + (own[5] - 0.5) * 0.04, 0.07, col, own[6]);
        });
        for (const { spot, room, scene } of places) house.at(spot, 0, 1, (p) => scene.draw({ ...room, pen: p }));
        // Ceiling of the floor below
        const beam = lerpColor(pale, ink, 0.14);
        house.box(beam, -reach, -wall - 0.05, reach * 2, 0.07, 0, 0.014);
        house.box(beam, -reach, deepFloor - 0.05, reach * 2, 0.07, 0, 0.014);
      });
    }
    ctx.restore();
  },
};
