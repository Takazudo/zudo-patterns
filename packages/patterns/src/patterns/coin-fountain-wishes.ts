import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'coinSize', label: 'Coin Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'coinPlans', label: 'Coin Plans (plain rings to pictures)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'wishers', label: 'Wishers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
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

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top' | 'crown' | 'paper';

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
  /** An animal in clothes: its head takes the place of the face */
  animal?: Animal;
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
  /** Nothing below the hip, for people with a tail or behind a table */
  legless?: boolean;
}

/** Hair and hats behind, face, hair and hats in front. The head has a radius of one. */
function drawHead(pen: Pen, { skin, hair, style, hat, hatColor, animal }: Pick<Wear, 'skin' | 'hair' | 'style' | 'hat' | 'hatColor' | 'animal'>, face: number, mood: Mood = 'smile') {
  if (animal) {
    animalHead(pen, animal, face, mood);
    if (hat !== 'none') pen.at(0, -0.12, 0.9, (p) => drawHat(p, hat, hatColor, true));
    return;
  }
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
  } else if (hat === 'crown') {
    pen.poly(color, [[-0.86, -0.5], [-1, -1.5], [-0.5, -1.04], [0, -1.66], [0.5, -1.04], [1, -1.5], [0.86, -0.5]]);
    for (const x of [-1, 0, 1]) pen.disc(light(look, color, 0.6), x, x ? -1.5 : -1.66, 0.14);
  } else if (hat === 'paper') {
    pen.poly(color, [[-1.4, -0.5], [0, -1.8], [1.4, -0.5]]);
    pen.facet(deep(look, color, 0.14), [0, -1.8], [1.4, -0.5], [0.2, -0.5]);
    pen.poly(light(look, color, 0.5), [[-1.4, -0.42], [-1.15, -0.8], [1.15, -0.8], [1.4, -0.42]]);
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
  if (!extra.legless) {
    leg(0);
    leg(1);
  }
  if (wear.legs === 'skirt' && !extra.legless) {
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
  const size = wear.child ? 0.15 : 0.112;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Half of the picture, in drawing units */
  halfX: number;
  halfY: number;
  /** Line colour with a little of the palette */
  line: string;
  /** Strong colours at one brightness, for clothes and things */
  paints: string[];
}

/** Moves the origin to the middle of the picture and scales to drawing units. The pattern calls `ctx.restore()`. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): Stage {
  const { width, height } = options;
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
  return {
    pen: new Pen(ctx, look, unit, rim),
    look,
    halfX: width / 2 / unit,
    halfY: height / 2 / unit,
    line: lerpColor(look.ink, colors[0], 0.06),
    paints: colors.map((color) => toned(look, color, look.night ? 0.6 : 0.52)),
  };
}

// ── Poses for people ─────────

const STANCES = {
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.2, -1.04]], feet: [[-0.07, 0], [0.07, 0]], arms: [1, 1], face: 0, mood: 'laugh' },
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -1.02], [0.2, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  shrug: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.26, -0.68], [0.26, -0.68]], feet: [[-0.07, 0], [0.07, 0]], arms: [-1, 1], face: 0, mood: 'open' },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.3, -0.88]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  look: { hip: [-0.02, -0.46], neck: [0.03, -0.77], hands: [[0.12, -0.56], [0.17, -0.55]], feet: [[-0.08, 0], [0.06, 0]] },
  walk: { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[0.14, -0.5], [-0.12, -0.5]], feet: [[-0.17, -0.02], [0.14, 0]] },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  carry: { hip: [0, -0.45], neck: [-0.02, -0.77], hands: [[0.24, -0.62], [0.27, -0.58]], feet: [[-0.15, -0.01], [0.13, 0]] },
  lift: { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.13, -1.08], [0.13, -1.08]], feet: [[-0.1, 0], [0.1, 0]], face: 0 },
  push: { hip: [-0.08, -0.42], neck: [0.12, -0.68], hands: [[0.38, -0.62], [0.4, -0.54]], feet: [[-0.36, 0], [-0.02, 0]], mood: 'puff' },
  pull: { hip: [-0.14, -0.4], neck: [-0.22, -0.7], hands: [[0.08, -0.58], [0.1, -0.54]], feet: [[0.02, 0], [0.14, 0]], mood: 'puff' },
  reach: { hip: [0, -0.46], neck: [0.04, -0.77], hands: [[0.2, -1.03], [0.28, -0.96]], feet: [[-0.1, 0], [0.08, 0]] },
  bend: { hip: [-0.1, -0.43], neck: [0.14, -0.6], hands: [[0.24, -0.34], [0.32, -0.36]], feet: [[-0.12, 0], [0.04, 0]] },
  kneel: { hip: [-0.06, -0.24], neck: [0.02, -0.55], hands: [[0.24, -0.36], [0.27, -0.32]], feet: [[-0.26, 0], [0.08, 0]] },
  crawl: { hip: [-0.2, -0.26], neck: [0.12, -0.33], hands: [[0.16, -0.02], [0.28, -0.02]], feet: [[-0.42, -0.01], [-0.36, -0.01]], arms: [1, 1], nod: -1.1 },
  /** On a seat at the height of 0.26 */
  sit: { hip: [-0.06, -0.28], neck: [-0.04, -0.6], hands: [[0.14, -0.34], [0.17, -0.32]], feet: [[0.17, 0], [0.22, 0]] },
  sitFront: { hip: [0, -0.28], neck: [0, -0.6], hands: [[-0.12, -0.32], [0.12, -0.32]], feet: [[-0.1, 0], [0.1, 0]], face: 0 },
  floor: { hip: [-0.1, -0.07], neck: [-0.12, -0.39], hands: [[0.1, -0.2], [0.14, -0.18]], feet: [[0.26, 0], [0.32, 0]] },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.16, -1.0], [0.18, -0.8]], feet: [[0.12, -0.14], [0.06, 0]] },
  dance: { hip: [0.02, -0.46], neck: [-0.03, -0.77], hands: [[-0.28, -0.9], [0.26, -0.96]], feet: [[-0.02, 0], [0.28, -0.14]], arms: [1, -1], legs: [1, -1], face: 0, mood: 'laugh' },
} satisfies Record<string, Pose>;

/** The same clothes on a child: no beard and no grey hair */
const young = (look: Look, wear: Wear): Wear => ({ ...wear, child: true, style: wear.style === 6 ? 7 : wear.style, hair: look.hairs.includes(wear.hair) ? wear.hair : distinct(wear.skin, look.hairs, 60), build: Math.min(wear.build, 1.1) });

/** Puts a person on the ground at a place, `size` units tall */
const actor = (pen: Pen, wear: Wear, pose: Pose, x: number, y: number, size: number, mirror = false, extra?: Extras, turn = 0) => pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), turn, mirror, 0.05);

const heartAt = (x: number, y: number, r: number) => (c: Ctx) => {
  c.moveTo(x, y + r);
  c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.5, x, y - r * 0.45);
  c.bezierCurveTo(x + r * 0.9, y - r * 1.5, x + r * 1.9, y - r * 0.2, x, y + r);
};

const starAt = (x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => (c: Ctx) => {
  for (let i = 0; i < points * 2; i++) {
    const [a, b] = polar(i % 2 ? r * inner : r, (i / points) * Math.PI + turn, x, y);
    if (i) c.lineTo(a, b);
    else c.moveTo(a, b);
  }
  c.closePath();
};

/** Rolls through a list so that neighbours differ */
const cycle = <T,>(list: readonly T[], serial: number, first: number): T => list[wrap(serial + Math.floor(first * list.length), list.length)];

// ── Animal heads, seen from the front. The head has a radius of one. ─────────

type AnimalKind = 'cat' | 'dog' | 'bear' | 'rabbit' | 'fox' | 'pig' | 'mouse' | 'lion' | 'tiger' | 'frog' | 'owl' | 'sheep' | 'duck' | 'goat' | 'raccoon' | 'elephant' | 'poodle' | 'hedgehog' | 'cow' | 'penguin';

interface Animal {
  kind: AnimalKind;
  coat: string;
  /** Ears, stripes, manes, masks, beaks */
  mark: string;
  /** Muzzle and cheeks */
  belly: string;
}

function animalEyes(pen: Pen, color: string, x: number, y: number, gap: number, mood: Mood, size = 1) {
  for (const s of [-1, 1]) {
    if (mood === 'shut' || mood === 'laugh') pen.arc(color, 0.11, x + s * gap, y + 0.07, 0.16 * size, Math.PI + 0.1, TAU - 0.1);
    else if (mood === 'sleep') pen.arc(color, 0.11, x + s * gap, y - 0.06, 0.16 * size, 0.1, Math.PI - 0.1);
    else pen.disc(color, x + s * gap, y, 0.115 * size, 0.155 * size);
  }
}

function animalHead(pen: Pen, { kind, coat, mark, belly }: Animal, face: number, mood: Mood = 'smile') {
  const { look } = pen;
  const x = face * 0.2;
  const dark = (on: string) => distinct(on, [look.ink, look.pale], 90);
  const pink = lerpColor(near(look, 350, 0.66), belly, 0.25);
  const pair = (draw: (side: number) => void) => [-1, 1].forEach(draw);
  const mouth = (y: number, wide: number, on: string) => {
    const color = dark(on);
    if (mood === 'laugh' || mood === 'open') {
      pen.form(color, (c) => {
        c.moveTo(x - wide, y);
        c.quadraticCurveTo(x, y + 0.1, x + wide, y);
        c.quadraticCurveTo(x, y + wide * 2.4, x - wide, y);
      }, 0);
      pen.disc(pink, x, y + wide * 0.86, wide * 0.4, wide * 0.24);
    } else pair((s) => pen.arc(color, 0.075, x + s * wide * 0.5, y, wide * 0.5, 0.15, Math.PI - 0.15));
  };
  const snout = (y: number, rx: number, ry: number, nose = dark(belly), gap = 0.36) => {
    pen.disc(belly, x, y, rx, ry);
    pen.disc(nose, x, y - ry * 0.42, 0.17, 0.12);
    mouth(y + ry * 0.12, 0.24, belly);
    animalEyes(pen, dark(coat), x, -0.1, gap, mood);
  };
  const pointed = (wide: number, high: number, inner: string) => pair((s) => {
    pen.poly(coat, [[s * 0.95, -0.2], [s * wide, -high], [s * 0.16, -0.78]]);
    pen.facet(inner, [s * 0.8, -0.5], [s * (wide - 0.06), -high + 0.3], [s * 0.4, -0.78]);
  });
  const round = (r: number, far: number, inner: string) => pair((s) => {
    pen.ball(coat, s * far, -0.7, r);
    pen.disc(inner, s * far, -0.68, r * 0.56);
  });
  if (kind === 'cat' || kind === 'tiger') {
    if (kind === 'cat') pointed(0.86, 1.4, pink);
    else round(0.36, 0.72, belly);
    pen.ball(coat, 0, 0, 1.06, 0.92);
    for (const k of [-1, 0, 1]) pen.poly(mark, [[k * 0.26 - 0.09, -0.86], [k * 0.26 + 0.09, -0.86], [k * 0.2, -0.46]], 0);
    pair((s) => [0.02, 0.32].forEach((y) => pen.facet(mark, [s * 1.03, y - 0.1], [s * 1, y + 0.1], [s * 0.66, y + 0.02])));
    snout(0.36, 0.48, 0.34, pink);
  } else if (kind === 'dog') {
    pen.ball(coat, 0, 0, 0.98, 0.96);
    pen.disc(mark, 0.4, -0.18, 0.36, 0.42);
    snout(0.38, 0.52, 0.42);
    pair((s) => pen.blob(mark, [[s * 0.56, -0.84], [s * 1.06, -0.66], [s * 1.3, 0.1], [s * 1.06, 0.58], [s * 0.84, 0.1]]));
  } else if (kind === 'bear' || kind === 'mouse') {
    if (kind === 'bear') round(0.36, 0.72, belly);
    else round(0.62, 0.92, pink);
    pen.ball(coat, 0, 0, 1, 0.94);
    snout(0.34, 0.46, 0.38, kind === 'mouse' ? pink : undefined);
    if (kind === 'mouse') pair((s) => [0, 1].forEach((k) => pen.line(dark(coat), 0.04, [x + s * 0.5, 0.28 + k * 0.12], [x + s * 1.06, 0.16 + k * 0.26])));
  } else if (kind === 'rabbit') {
    pair((s) => pen.at(s * 0.4, -0.8, 1, (p) => {
      p.ball(coat, 0, -0.56, 0.27, 0.82);
      p.disc(pink, 0, -0.5, 0.13, 0.58);
    }, s * 0.16));
    pen.ball(coat, 0, 0, 0.94, 0.92);
    snout(0.34, 0.42, 0.32, pink);
    pen.flat(look.pale, x - 0.1, 0.5, 0.2, 0.18, 0.04);
  } else if (kind === 'fox') {
    pointed(0.92, 1.42, look.ink);
    pen.blob(coat, [[0, -0.86], [0.76, -0.62], [1.12, 0.06], [0.62, 0.56], [0, 0.96], [-0.62, 0.56], [-1.12, 0.06], [-0.76, -0.62]]);
    pair((s) => pen.blob(belly, [[s * 1.02, 0.1], [s * 0.6, 0.12], [x + s * 0.12, 0.5], [x, 0.9], [s * 0.58, 0.54]], 0));
    pen.disc(look.ink, x, 0.72, 0.17, 0.14);
    animalEyes(pen, dark(coat), x, -0.02, 0.38, mood);
  } else if (kind === 'pig') {
    pair((s) => pen.poly(mark, [[s * 0.9, -0.4], [s * 0.98, -1.12], [s * 0.3, -0.82]]));
    pen.ball(coat, 0, 0, 1.02, 0.94);
    pen.ball(mark, x, 0.24, 0.4, 0.29, 0, 0.06);
    pair((s) => pen.disc(dark(mark), x + s * 0.14, 0.24, 0.07, 0.11));
    mouth(0.6, 0.2, coat);
    animalEyes(pen, dark(coat), x, -0.18, 0.42, mood);
  } else if (kind === 'lion' || kind === 'hedgehog') {
    const n = kind === 'lion' ? 12 : 17;
    if (kind === 'lion') {
      for (let i = 0; i < n; i++) pen.ball(mark, ...polar(1.14, (i / n) * TAU), 0.42);
      pen.disc(mark, 0, 0, 1.2);
      round(0.3, 0.7, belly);
    } else pen.poly(mark, Array.from({ length: n * 2 }, (_, i) => polar(i % 2 ? 1.02 : 1.46, (i / n) * Math.PI, 0, -0.08)));
    pen.ball(coat, 0, 0.08, 0.9, 0.86);
    snout(0.4, 0.42, 0.34);
  } else if (kind === 'frog') {
    pair((s) => {
      pen.ball(coat, s * 0.52, -0.66, 0.4);
      if (mood === 'laugh' || mood === 'shut' || mood === 'sleep') pen.arc(dark(coat), 0.1, s * 0.52, -0.62, 0.2, mood === 'sleep' ? 0 : Math.PI, mood === 'sleep' ? Math.PI : TAU);
      else {
        pen.disc(belly, s * 0.52, -0.7, 0.27);
        pen.disc(dark(belly), s * 0.52 + x * 0.4, -0.7, 0.13, 0.17);
      }
    });
    pen.ball(coat, 0, 0.1, 1.14, 0.8);
    pen.disc(belly, 0, 0.62, 0.7, 0.24);
    pen.stroke(dark(coat), 0.09, (c) => {
      c.moveTo(-0.7, 0.14);
      c.quadraticCurveTo(0, 0.62, 0.7, 0.14);
    });
    if (mood === 'open' || mood === 'laugh') pen.disc(dark(coat), 0, 0.4, 0.3, 0.2);
  } else if (kind === 'owl' || kind === 'penguin') {
    if (kind === 'owl') pair((s) => pen.poly(mark, [[s * 0.92, -0.3], [s * 0.86, -1.2], [s * 0.2, -0.82]]));
    pen.ball(coat, 0, 0, 1, 0.96);
    pair((s) => pen.disc(belly, x + s * 0.4, 0.02, 0.45, 0.5));
    animalEyes(pen, dark(belly), x, 0, 0.36, mood, 1.25);
    pen.poly(near(look, 38, 0.66), [[x - 0.18, 0.18], [x + 0.18, 0.18], [x, 0.56]], 0.05);
  } else if (kind === 'sheep' || kind === 'goat' || kind === 'cow') {
    if (kind !== 'sheep') pair((s) => pen.limb(lerpColor(look.pale, look.ink, 0.2), kind === 'cow' ? [[s * 0.5, -0.66], [s * 0.86, -0.94], [s * 0.8, -1.3]] : [[s * 0.26, -0.7], [s * 0.4, -1.3], [s * 0.86, -1.6]], [0.17, 0.13, 0.04]));
    pair((s) => pen.ball(kind === 'sheep' ? coat : mark, s * 1.02, -0.12, 0.36, 0.2, s * 0.4));
    pen.blob(coat, [[0, -0.86], [0.72, -0.62], [0.74, 0.1], [0.5, 0.86], [0, 1.02], [-0.5, 0.86], [-0.74, 0.1], [-0.72, -0.62]]);
    if (kind === 'cow') pen.disc(mark, -0.4, -0.3, 0.32, 0.4);
    pen.ball(kind === 'cow' ? pink : belly, x, 0.66, kind === 'cow' ? 0.56 : 0.36, 0.34, 0, 0.05);
    pair((s) => pen.disc(dark(belly), x + s * 0.17, 0.6, 0.065, 0.08));
    pen.arc(dark(belly), 0.07, x, 0.66, 0.2, 0.3, Math.PI - 0.3);
    if (kind === 'sheep') for (const [wx, wy, r] of [[-0.6, -0.68, 0.38], [0.6, -0.68, 0.38], [0, -0.92, 0.46]]) pen.ball(mark, wx, wy, r);
    if (kind === 'goat') pen.limb(mark, [[x, 0.96], [x, 1.5]], [0.2, 0.04]);
    animalEyes(pen, dark(coat), x, -0.06, 0.38, mood);
  } else if (kind === 'duck') {
    pen.limb(coat, [[0, -0.8], [0.06, -1.1], [0.26, -1.22]], [0.1, 0.08, 0.03]);
    pen.ball(coat, 0, 0, 0.92, 0.96);
    pen.ball(mark, x * 1.3, 0.3, 0.5, 0.24, 0, 0.07);
    pen.line(dark(mark), 0.06, [x * 1.3 - 0.4, 0.32], [x * 1.3 + 0.4, 0.32]);
    animalEyes(pen, dark(coat), x, -0.16, 0.36, mood);
  } else if (kind === 'raccoon') {
    pointed(0.84, 1.16, belly);
    pen.ball(coat, 0, 0, 1.06, 0.9);
    pair((s) => {
      pen.disc(belly, x + s * 0.44, -0.26, 0.42, 0.3);
      pen.disc(mark, x + s * 0.44, -0.02, 0.4, 0.27, s * 0.5);
    });
    snout(0.4, 0.36, 0.32);
    animalEyes(pen, dark(mark), x, -0.06, 0.4, mood);
  } else if (kind === 'elephant') {
    pair((s) => {
      pen.blob(coat, [[s * 0.6, -0.72], [s * 1.36, -0.9], [s * 1.74, -0.1], [s * 1.3, 0.62], [s * 0.7, 0.3]]);
      pen.blob(pink, [[s * 0.8, -0.5], [s * 1.3, -0.62], [s * 1.5, -0.08], [s * 1.2, 0.36], [s * 0.84, 0.16]], 0);
    });
    pen.ball(coat, 0, -0.1, 0.92, 0.9);
    pen.limb(coat, [[x, 0.1], [x, 0.9], [x + 0.2, 1.4], [x + 0.56, 1.36]], [0.36, 0.27, 0.2, 0.17]);
    for (const y of [0.5, 0.76, 1.02]) pen.line(deep(look, coat, 0.35), 0.06, [x - 0.16, y], [x + 0.16, y]);
    animalEyes(pen, dark(coat), x, -0.18, 0.46, mood);
  } else {
    pair((s) => [[0.98, -0.2], [1.12, 0.2], [1.02, 0.58]].forEach(([ex, ey]) => pen.ball(mark, s * ex, ey, 0.36)));
    pen.ball(coat, 0, 0.1, 0.84, 0.88);
    for (const [tx, ty, r] of [[-0.44, -0.74, 0.4], [0.44, -0.74, 0.4], [0, -1.1, 0.5]]) pen.ball(mark, tx, ty, r);
    snout(0.44, 0.38, 0.34);
  }
}

/** Colours for an animal. `roll` chooses between two coats where a kind has them. */
function animalOf(look: Look, kind: AnimalKind, roll = 0): Animal {
  const tone = (hue: number, level: number, gray = 0) => lerpColor(near(look, hue, level), lerpColor(look.ink, look.pale, level), gray);
  const white = lerpColor(look.pale, '#ffffff', look.single ? 0 : 0.4);
  const table: Record<AnimalKind, readonly (readonly [string, string, string])[]> = {
    cat: [[tone(30, 0.66), tone(22, 0.44), white], [tone(230, 0.3, 0.5), tone(230, 0.16, 0.5), tone(230, 0.8, 0.6)]],
    dog: [[tone(34, 0.78), tone(24, 0.34), white], [white, tone(24, 0.36), white]],
    bear: [[tone(24, 0.4), tone(24, 0.3), tone(32, 0.8)], [tone(30, 0.62), tone(24, 0.4), tone(36, 0.88)]],
    rabbit: [[tone(30, 0.8, 0.5), tone(24, 0.5), white], [tone(24, 0.52, 0.2), tone(24, 0.4), white]],
    fox: [[tone(18, 0.52), look.ink, white], [tone(26, 0.6), look.ink, white]],
    pig: [[tone(350, 0.78), tone(350, 0.62), white], [tone(12, 0.76), tone(4, 0.6), white]],
    mouse: [[tone(220, 0.62, 0.7), tone(220, 0.4, 0.6), white], [tone(28, 0.56, 0.2), tone(24, 0.4), white]],
    lion: [[tone(42, 0.74), tone(22, 0.44), white], [tone(38, 0.8), tone(12, 0.4), white]],
    tiger: [[tone(28, 0.64), look.ink, white], [tone(38, 0.72), look.ink, white]],
    frog: [[tone(120, 0.56), tone(120, 0.36), tone(70, 0.86)], [tone(150, 0.46), tone(150, 0.3), tone(60, 0.84)]],
    owl: [[tone(26, 0.42), tone(24, 0.28), tone(40, 0.88)], [tone(220, 0.5, 0.5), tone(220, 0.3, 0.5), white]],
    sheep: [[tone(24, 0.32, 0.3), white, tone(30, 0.6, 0.3)], [tone(34, 0.76, 0.3), tone(34, 0.92, 0.3), white]],
    duck: [[tone(50, 0.84), tone(24, 0.6), white], [white, tone(34, 0.66), white]],
    goat: [[tone(34, 0.84, 0.4), tone(24, 0.46), white], [tone(24, 0.44, 0.2), tone(24, 0.26), tone(34, 0.8)]],
    raccoon: [[tone(220, 0.52, 0.8), look.ink, white], [tone(26, 0.5, 0.5), look.ink, white]],
    elephant: [[tone(215, 0.6, 0.5), tone(215, 0.4, 0.5), white], [tone(280, 0.6, 0.5), tone(280, 0.4, 0.5), white]],
    poodle: [[tone(345, 0.82), tone(345, 0.68), white], [white, tone(210, 0.8, 0.4), white]],
    hedgehog: [[tone(34, 0.8), tone(24, 0.32), white], [tone(30, 0.74), tone(20, 0.4), white]],
    cow: [[white, look.ink, white], [tone(24, 0.46), white, white]],
    penguin: [[lerpColor(look.ink, near(look, 225, 0.3), 0.5), look.ink, white], [tone(215, 0.36), look.ink, white]],
  };
  const [coat, mark, belly] = table[kind][roll < 0.5 ? 0 : 1];
  return { kind, coat, mark, belly };
}

/** The same clothes on an animal */
const furry = (wear: Wear, animal: Animal): Wear => ({ ...wear, animal, skin: animal.coat, top: distinct(animal.coat, [wear.top, wear.trim, wear.low], 80) });

// ── Pictures on the coins, inside a circle with a radius of 0.62 ─────────

/** Draws with the relief colour, the enamel colour and the ground */
type Picture = (pen: Pen, relief: string, enamel: string, ground: string) => void;

const pony = (pen: Pen, relief: string, enamel: string) => {
  pen.limb(enamel, [[-0.34, -0.02], [-0.54, 0.02], [-0.56, 0.3]], [0.06, 0.09, 0.03], 0);
  for (const x of [-0.27, -0.13, 0.14, 0.27]) pen.line(relief, 0.1, [x, 0.12], [x, 0.48]);
  pen.blob(relief, [[-0.4, 0], [-0.1, -0.08], [0.16, -0.14], [0.24, -0.46], [0.42, -0.54], [0.64, -0.24], [0.54, -0.14], [0.4, -0.22], [0.36, 0.1], [0.2, 0.24], [-0.3, 0.24]], 0);
  pen.limb(enamel, [[0.34, -0.56], [0.2, -0.4], [0.12, -0.12]], [0.05, 0.09, 0.05], 0);
};

const PICTURES: readonly Picture[] = [
  pony,
  (pen, relief, enamel) => {
    pen.form(enamel, heartAt(0, 0.02, 0.42), 0);
    pen.stroke(relief, 0.09, heartAt(0, 0.02, 0.42));
  },
  (pen, relief, enamel, ground) => {
    // A house
    pen.facet(relief, [-0.36, -0.06], [0.36, -0.06], [0.36, 0.46], [-0.36, 0.46]);
    pen.facet(enamel, [-0.54, -0.04], [0, -0.54], [0.54, -0.04]);
    pen.flat(ground, -0.1, 0.12, 0.2, 0.34, [0.1, 0.1, 0, 0]);
  },
  (pen, relief, enamel) => {
    // A boat
    pen.facet(enamel, [0.02, -0.56], [0.44, 0.08], [0.02, 0.08]);
    pen.facet(relief, [-0.06, -0.4], [-0.06, 0.08], [-0.36, 0.08]);
    pen.facet(relief, [-0.54, 0.18], [0.54, 0.18], [0.34, 0.46], [-0.34, 0.46]);
  },
  (pen, relief, enamel) => {
    // A birthday cake
    pen.flat(relief, -0.46, 0.08, 0.92, 0.36, 0.05);
    pen.flat(enamel, -0.32, -0.2, 0.64, 0.24, 0.05);
    for (const x of [-0.18, 0, 0.18]) {
      pen.line(relief, 0.07, [x, -0.26], [x, -0.4]);
      pen.disc(enamel, x, -0.5, 0.05, 0.08);
    }
  },
  (pen, relief, enamel) => {
    // A cat
    pen.facet(relief, [-0.46, 0], [-0.44, -0.54], [-0.1, -0.3]);
    pen.facet(relief, [0.46, 0], [0.44, -0.54], [0.1, -0.3]);
    pen.disc(relief, 0, 0.06, 0.48, 0.4);
    for (const s of [-1, 1]) pen.disc(enamel, s * 0.19, 0, 0.07, 0.1);
    pen.disc(enamel, 0, 0.2, 0.07, 0.05);
  },
  (pen, relief, enamel) => {
    // The sun
    pen.form(enamel, starAt(0, 0, 0.6, 10, 0.68), 0);
    pen.disc(relief, 0, 0, 0.32);
  },
  (pen, relief, enamel) => {
    // A tree with fruit
    pen.flat(relief, -0.08, 0.1, 0.16, 0.42);
    for (const [x, y, r] of [[-0.22, -0.04, 0.24], [0.22, -0.04, 0.24], [0, -0.28, 0.28]]) pen.disc(relief, x, y, r);
    for (const [x, y] of [[-0.2, 0], [0.22, -0.06], [0, -0.3], [0.02, -0.02]]) pen.disc(enamel, x, y, 0.08);
  },
  (pen, relief, enamel) => {
    // A crown
    pen.facet(relief, [-0.44, 0.24], [-0.52, -0.32], [-0.22, -0.02], [0, -0.48], [0.22, -0.02], [0.52, -0.32], [0.44, 0.24]);
    pen.flat(enamel, -0.44, 0.28, 0.88, 0.14);
  },
  (pen, relief, enamel) => {
    // An umbrella
    pen.stroke(relief, 0.08, (c) => {
      c.moveTo(0, -0.44);
      c.lineTo(0, 0.36);
      c.arc(0.12, 0.36, 0.12, Math.PI, 0, true);
    });
    pen.form(enamel, (c) => {
      c.arc(0, 0, 0.52, Math.PI, TAU);
      for (const x of [0.35, 0, -0.35]) c.quadraticCurveTo(x, -0.18, x - 0.17, 0);
      c.closePath();
    }, 0);
  },
  (pen, relief, enamel) => {
    // Ice cream
    pen.facet(relief, [-0.26, 0.02], [0.26, 0.02], [0, 0.6]);
    pen.disc(enamel, -0.15, -0.1, 0.2);
    pen.disc(enamel, 0.15, -0.1, 0.2);
    pen.disc(relief, 0, -0.36, 0.2);
  },
  (pen, relief, enamel) => {
    // A bird
    pen.blob(relief, [[-0.52, -0.06], [-0.1, -0.18], [0.14, -0.42], [0.38, -0.34], [0.58, -0.2], [0.36, -0.1], [0.18, 0.26], [-0.16, 0.26]], 0);
    pen.blob(enamel, [[-0.3, -0.32], [0.1, -0.04], [0.02, 0.14], [-0.22, 0.02]], 0);
    pen.line(relief, 0.06, [0.02, 0.24], [0.02, 0.5]);
  },
  (pen, relief, enamel) => {
    // A key
    pen.arc(enamel, 0.14, -0.26, 0, 0.19, 0, TAU);
    pen.line(relief, 0.12, [-0.04, 0], [0.52, 0]);
    for (const x of [0.32, 0.5]) pen.line(relief, 0.1, [x, 0], [x, 0.2]);
  },
  (pen, relief, enamel) => {
    // A fish
    pen.facet(enamel, [0.22, 0], [0.56, -0.28], [0.56, 0.28]);
    pen.disc(relief, -0.08, 0, 0.44, 0.27);
    pen.disc(enamel, -0.28, -0.05, 0.06);
    pen.arc(enamel, 0.05, -0.42, 0, 0.3, -0.6, 0.6);
  },
  (pen, relief, enamel) => {
    // A flower
    for (let i = 0; i < 6; i++) pen.disc(relief, ...polar(0.32, (i / 6) * TAU), 0.18);
    pen.disc(enamel, 0, 0, 0.2);
  },
  (pen, relief, enamel) => {
    // A sleeping moon
    pen.form(relief, (c) => {
      c.arc(0, 0, 0.5, 0.7, TAU - 0.7);
      c.quadraticCurveTo(-0.16, 0, 0.38, 0.32);
      c.closePath();
    }, 0);
    pen.arc(enamel, 0.06, -0.2, -0.04, 0.09, 0.1, Math.PI - 0.1);
  },
  (pen, relief, enamel) => {
    // A guitar
    pen.at(0, 0, 1, (p) => {
      p.line(relief, 0.1, [0, -0.1], [0, -0.58]);
      p.disc(relief, 0, -0.02, 0.19);
      p.disc(relief, 0, 0.28, 0.27, 0.24);
      p.disc(enamel, 0, 0.14, 0.09);
    }, 0.6);
  },
  (pen, relief, enamel, ground) => {
    // A rocket
    pen.at(0, 0, 1, (p) => {
      p.facet(enamel, [-0.34, 0.36], [-0.14, 0.02], [0.14, 0.02], [0.34, 0.36]);
      p.blob(relief, [[0, -0.6], [0.2, -0.2], [0.17, 0.34], [-0.17, 0.34], [-0.2, -0.2]], 0);
      p.disc(ground, 0, -0.12, 0.09);
      p.facet(enamel, [-0.1, 0.4], [0.1, 0.4], [0, 0.6]);
    }, 0.4);
  },
];

interface Metal {
  body: string;
  relief: string;
  enamel: string;
}

function drawCoin(pen: Pen, { body, relief, enamel }: Metal, plan: number, detail: boolean) {
  const { look } = pen;
  pen.disc(deep(look, body, 0.5), 0.05, 0.12, 1, 1);
  pen.ball(body, 0, 0, 1, 1, 0, 0.08);
  pen.arc(relief, 0.07, 0, 0, 0.83, 0, TAU);
  if (!detail) {
    pen.disc(plan < 0 ? relief : enamel, 0, 0, 0.42);
    return;
  }
  if (plan < 0) {
    pen.arc(relief, 0.08, 0, 0, 0.52, 0, TAU);
    pen.disc(relief, 0, 0, 0.2);
  } else PICTURES[plan % PICTURES.length](pen, relief, enamel, body);
  pen.arc(light(look, body, 0.75), 0.07, 0, 0, 0.95, 3.5, 4.4);
}

/** A speech or a thought: the tip points down to (0, 0) */
function drawBalloon(pen: Pen, dream: boolean, inside: (pen: Pen) => void, mirror = false) {
  const white = lerpColor(pen.look.pale, '#ffffff', pen.look.single ? 0 : 0.4);
  const s = mirror ? -1 : 1;
  if (dream) {
    pen.ball(white, s * 0.04, -0.1, 0.07);
    pen.ball(white, s * 0.14, -0.3, 0.11);
    pen.blob(white, [[s * -0.4, -0.86], [s * -0.1, -1.4], [s * 0.4, -1.48], [s * 0.94, -1.26], [s * 1, -0.8], [s * 0.6, -0.46], [s * 0, -0.46]]);
  } else {
    pen.form(white, (c) => {
      c.moveTo(0, 0);
      c.quadraticCurveTo(s * 0.02, -0.3, s * -0.06, -0.54);
      c.bezierCurveTo(s * -0.56, -0.9, s * -0.2, -1.52, s * 0.34, -1.5);
      c.bezierCurveTo(s * 1.16, -1.48, s * 1.16, -0.5, s * 0.36, -0.46);
      c.quadraticCurveTo(s * 0.16, -0.12, 0, 0);
    });
  }
  pen.at(s * 0.32, -0.98, 0.72, inside);
}

/** The frog keeps the accounts */
function drawBank(pen: Pen, skin: Animal, metals: readonly Metal[], leaf: string) {
  const { look } = pen;
  pen.disc(withAlpha(look.ink, 0.35), 0.06, 0.4, 1.36, 0.6);
  pen.form(leaf, (c) => {
    c.ellipse(0, 0.26, 1.34, 0.56, 0, 0.2, TAU - 0.12);
    c.lineTo(0.2, 0.2);
    c.closePath();
  });
  for (const a of [2.2, 3.1, 4, 4.9]) pen.line(light(look, leaf, 0.3), 0.03, [0.1, 0.2], [Math.cos(a) * 1.15, 0.26 + Math.sin(a) * 0.45]);
  // The capital
  const stack = (x: number, y: number, count: number, metal: Metal) => {
    for (let i = 0; i < count; i++) {
      const top = y - i * 0.11;
      pen.box(metal.body, x - 0.24, top - 0.06, 0.48, 0.13, 0.05, 0.03);
      if (i === count - 1) pen.ball(metal.relief, x, top - 0.06, 0.24, 0.085, 0, 0.03);
    }
  };
  stack(-0.86, 0.32, 6, metals[0]);
  // Legs, belly, waistcoat
  for (const s of [-1, 1]) pen.limb(skin.coat, [[s * 0.3, 0.1], [s * 0.66, -0.06], [s * 0.5, 0.36], [s * 0.76, 0.42]], [0.17, 0.14, 0.09, 0.07]);
  pen.blob(skin.coat, [[-0.34, -0.5], [0.34, -0.5], [0.5, 0.06], [0.34, 0.38], [-0.34, 0.38], [-0.5, 0.06]]);
  pen.disc(skin.belly, 0, 0.02, 0.3, 0.32);
  const vest = distinct(skin.coat, [near(look, 4, 0.44), near(look, 280, 0.4), look.ink], 90);
  for (const s of [-1, 1]) pen.blob(vest, [[s * 0.1, -0.44], [s * 0.36, -0.44], [s * 0.5, 0.06], [s * 0.38, 0.3], [s * 0.14, 0.26], [s * 0.24, -0.1]]);
  pen.at(0, -0.78, 0.46, (p) => {
    animalHead(p, skin, 0, 'smile');
    // A green visor would be a lie, a small round hat is not
    p.form(vest, (c) => {
      c.arc(0, -0.72, 0.42, Math.PI, 0);
      c.closePath();
    });
    p.box(vest, -0.62, -0.78, 1.24, 0.16, 0.08);
  }, 0, false, 0.07);
  stack(0.88, 0.4, 4, metals[1]);
  stack(0.56, 0.56, 2, metals[2]);
  pen.limb(skin.coat, [[-0.34, -0.3], [-0.6, -0.12], [-0.8, -0.32]], [0.1, 0.09, 0.07]);
  pen.limb(skin.coat, [[0.34, -0.3], [0.62, -0.26], [0.78, -0.52]], [0.1, 0.09, 0.07]);
  pen.at(0.82, -0.66, 0.2, (p) => drawCoin(p, metals[0], 1, true), 0.2);
}

const LEVEL = 1.16;
const STEP = 0.44;

// scheme-mode: semantic — bg tints stone and water, warm tones for metal, foregrounds for enamel and clothes
export const coinFountainWishes: PatternGenerator = {
  name: 'coin-fountain-wishes',
  displayName: 'Coin Fountain Wishes',
  description:
    'Every coin in the fountain is a wish, and they talk at night: one has already come true and stays all the same, one is for a pony, one is for the pony to go away again, and a frog runs the bank.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const coinSize = getParam(options, paramDefs, 'coinSize');
    const coinPlans = getParam(options, paramDefs, 'coinPlans');
    const wishers = getParam(options, paramDefs, 'wishers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.6, 110);
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const tossRand = forkRand(rand);
    const seatAt = forkPlaces(rand);
    const waveAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.012);

    const by = (level: number) => lerpColor(ink, pale, level);
    const water = single ? by(night ? 0.14 : 0.24) : lerpColor(near(look, 200, night ? 0.24 : 0.34), night ? bg : ink, 0.12);
    const shine = single ? by(night ? 0.34 : 0.44) : lerpColor(water, near(look, 185, 0.8), 0.42);
    const stone = single ? by(0.86) : lerpColor(near(look, 36, 0.84), pale, 0.5);
    const enamels = single ? [by(0.1), by(0.95), by(0.2)] : look.brights.map((color, i) => toned(look, color, 0.46 + (i % 2) * 0.1));
    const metalOf = (hue2: number, level: number, gray: number): string => (single ? by(level) : lerpColor(near(look, hue2, level), by(level), gray));
    const bodies = [metalOf(44, 0.74, 0), metalOf(22, 0.56, 0.05), metalOf(210, 0.78, 0.75), metalOf(48, 0.86, 0.2), metalOf(28, 0.66, 0.1)];
    const metals: Metal[] = bodies.map((body, i) => ({
      body,
      relief: i % 2 ? light(look, body, 0.62) : deep(look, body, 0.46),
      enamel: distinct(body, [...enamels.slice(i % enamels.length), ...enamels, ink, pale], 95),
    }));
    // Some are all enamel with a metal rim
    const glazed: Metal[] = enamels.map((body, i) => ({ body: distinct(water, [body, light(look, body, 0.4)], 60), relief: distinct(body, [bodies[(i * 2) % 3], pale, ink], 85), enamel: pale }));

    const offX = (slideX - 0.5) * STEP;
    const offY = (slideY - 0.5) * LEVEL;
    const rimAt = (row: number, x: number) => offY + row * LEVEL + Math.sin(x * 1.7 + row * 2.1 + slideX * 6) * 0.05;
    pen.flat(water, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    // Light on the ground of the fountain
    const net = 0.34;
    for (let j = Math.floor(-halfY / net) - 1; j * net < halfY + net; j++) for (let i = Math.floor(-halfX / net) - 1; i * net < halfX + net; i++) {
      const [a, b, c] = rolls(waveAt(j, i), 3);
      const [x, y] = [(i + a) * net, (j + b) * net];
      pen.curve(shine, 0.014, [[x - 0.12, y], [x - 0.04, y - 0.05], [x + 0.05, y + 0.03 * c], [x + 0.13, y - 0.03]]);
    }

    const rowOf = (y: number) => Math.floor((y - offY) / LEVEL);
    /** A frog sits in every second gap between two people, far from the next one */
    const bankAt = (row: number, n: number): Dot => [offX + (n * 5 + wrap(row, 2) * 2.5 + 2) * STEP, offY + row * LEVEL + 0.66];
    const firstRow = rowOf(-halfY) - 1;
    const lastRow = rowOf(halfY) + 1;
    const shares = [0.142, 0.098, 0.066, 0.044];
    const coins = tossLayout(tossRand, {
      width,
      height,
      granularity: Math.min(width, height) / unit,
      gap: 0.006,
      tiers: shares.map((radius, i) => ({ radius: radius * coinSize, jitter: 0.08, fill: 1 })),
      accept: (px, py, pr) => {
        const [x, y, r] = [(px - width / 2) / unit, (py - height / 2) / unit, pr / unit];
        const row = rowOf(y + 0.2);
        for (const near2 of [row, row + 1]) {
          const rim = rimAt(near2, x);
          // Coins may lie half below the stone, but not behind the people on it
          if (y > rim - 0.17 - r * 0.6 && y < rim + 0.17) return false;
        }
        const n = Math.round(((x - offX) / STEP - 2 - wrap(row, 2) * 2.5) / 5);
        const [bx, by2] = bankAt(row, n);
        return Math.hypot((x - bx) / 0.42, (y - by2 + 0.02) / 0.32) > 1 + r;
      },
    });
    const detail = unit * 0.1 > 9;
    const speakers: (() => void)[] = [];
    for (const { x: px, y: py, r: pr, rotation, tier, rand: own } of coins) {
      const [plain, plan, metal, turn, talk] = rolls(own, 5);
      const [x, y, r] = [(px - width / 2) / unit, (py - height / 2) / unit, pr / unit];
      const coin = metal < 0.66 ? pick(metals, metal / 0.66) : pick(glazed, (metal - 0.66) / 0.34);
      const face = plain < coinPlans * (tier > 1 ? 0.6 : 1) ? Math.floor(plan * PICTURES.length) : -1;
      const lucky = tier === 0 && turn < 0.12;
      if (lucky) pen.form(withAlpha(bodies[3], 0.55), starAt(x, y, r * 1.6, 12, 0.8), 0);
      pen.at(x, y, r, (p) => drawCoin(p, lucky ? { ...metals[3], enamel: metals[3].enamel } : coin, face, tier < 2 || detail), (rotation / TAU - 0.5) * 0.7);
      if (tier === 0 && talk < 0.34 && detail && y - rimAt(rowOf(y), x) > 0.36) speakers.push(() => {
        const what = Math.floor(talk * 50);
        const wish = metals[0].enamel;
        pen.at(x + r * 0.3, y - r * 0.62, r * 0.92, (p) => drawBalloon(p, false, (q) => {
          if (what % 4 < 2) {
            pony(q, near(look, 24, 0.42), ink);
            // Please take it away again
            if (what % 4 === 1) for (const [color, w] of [[ink, 0.2], [near(look, 4, 0.5), 0.13]] as const) q.line(color, w, [-0.56, -0.52], [0.56, 0.52]);
          } else if (what % 4 === 2) PICTURES[(face + 7) % PICTURES.length](q, wish, near(look, 40, 0.64), pale);
          else {
            // This one has come true
            for (const s of [-1, 1]) q.arc(ink, 0.12, s * 0.26, -0.12, 0.15, Math.PI, TAU);
            q.arc(ink, 0.12, 0, 0.04, 0.34, 0.3, Math.PI - 0.3);
          }
        }, talk > 0.17), 0, false, 0.07);
      });
    }

    // Rings where something has just gone in
    for (let row = firstRow; row <= lastRow; row++) for (let n = Math.floor((-halfX - offX) / 1.9) - 1; n * 1.9 + offX < halfX + 1; n++) {
      const [a, b] = rolls(waveAt(row, n, 7), 2);
      const [x, y] = [offX + (n + a * 0.6) * 1.9, offY + row * LEVEL + 0.36 + b * 0.36];
      for (const [k, r] of [0.08, 0.15, 0.23].entries()) pen.stroke(withAlpha(lerpColor(shine, pale, 0.6), 0.95 - k * 0.22), 0.016 - k * 0.003, (c) => c.ellipse(x, y, r, r * 0.8, 0, 0, TAU));
    }

    const frog = animalOf(look, 'frog', hue);
    for (let row = firstRow; row <= lastRow; row++) for (let n = Math.floor((-halfX - offX) / (5 * STEP)) - 1; n * 5 * STEP + offX < halfX + 1; n++) {
      const [x, y] = bankAt(row, n);
      if (Math.abs(x) < halfX + 0.5) pen.at(x, y, 0.27, (p) => drawBank(p, frog, metals, single ? by(0.5) : near(look, 150, 0.42)), 0, wrap(row + n, 2) === 1, 0.04);
    }
    for (const speak of speakers) speak();

    // The stone rim and the people on it
    const trim = distinct(stone, [cycle(enamels, 0, hue), ink], 90);
    const mosaic = distinct(trim, [cycle(enamels, 1, hue), bodies[0], pale, ink], 80);
    for (let row = firstRow; row <= lastRow + 1; row++) {
      if (rimAt(row, 0) < -halfY - 0.5 || rimAt(row, 0) > halfY + 0.75) continue;
      const line = (lift: number, step = 0.12) => {
        const points: Dot[] = [];
        for (let i = Math.floor(-halfX / step) - 2; i * step < halfX + step * 3; i++) points.push([i * step, rimAt(row, i * step) + lift]);
        return points;
      };
      const band = (color: string, from: number, to: number, rim?: number) => pen.form(color, (c) => {
        const [a, b] = [line(from), line(to).reverse()];
        for (const point of [...a, ...b]) c.lineTo(...point);
        c.closePath();
      }, rim);
      band(withAlpha(ink, 0.3), 0, 0.24, 0);
      band(trim, 0, 0.17);
      const tile = 0.11;
      for (let i = Math.floor((-halfX - offX) / tile) - 1; i * tile + offX < halfX + tile; i++) {
        const x = i * tile + offX;
        const y = rimAt(row, x);
        if (wrap(i, 2)) pen.facet(mosaic, [x, y + 0.055], [x + 0.05, y + 0.11], [x, y + 0.165], [x - 0.05, y + 0.11]);
        else pen.disc(stone, x, y + 0.11, 0.026);
      }
      band(stone, -0.05, 0.055);
      for (let i = Math.floor((-halfX - offX) / 0.36) - 1; i * 0.36 + offX < halfX + 0.4; i++) {
        const x = i * 0.36 + offX;
        pen.line(deep(look, stone, 0.3), 0.01, [x, rimAt(row, x) - 0.044], [x + 0.02, rimAt(row, x) + 0.05]);
      }

      for (let col = Math.floor((-halfX - offX) / STEP) - 1; col * STEP + offX < halfX + 0.5; col++) {
        const own = seatAt(row, col);
        const [here, kind, coat, beastly, side, thing] = rolls(own, 6);
        const wear = wearOf(look, own, water, single ? undefined : enamels);
        if (here > wishers) continue;
        const what = wrap(col + row * 3 + Math.floor(first * 6), 6);
        const x = offX + (col + 0.5) * STEP;
        const y = rimAt(row, x) + 0.005;
        const who = beastly < 0.3 ? furry(wear, animalOf(look, pick(['cat', 'bear', 'rabbit', 'dog', 'mouse', 'fox', 'pig'] as const, kind), coat)) : { ...wear, hat: pick(['none', 'cap', 'none', 'straw', 'bobble', 'bow'] as const, kind) };
        const person = what % 3 === 2 ? young(look, who) : who;
        const mirror = side < 0.5;
        const tall = 0.47;
        const coin = (p: Pen) => p.at(0, -0.06, 0.075, (q) => drawCoin(q, metals[0], 1, false));
        if (what === 0) actor(pen, person, { ...STANCES.cheer, hands: [[-0.16, -0.44], [0.22, -1.03]] }, x, y, tall, mirror, { held: [null, coin] });
        else if (what === 1 || what === 4) {
          // Dreams of it, legs over the edge
          actor(pen, person, { hip: [0, -0.05], neck: [0, -0.37], hands: [[-0.17, -0.03], [0.17, -0.03]], feet: [[-0.08, 0.38], [0.09, 0.37]], face: 0, mood: what === 1 ? 'shut' : 'laugh', nod: 0.12 }, x, y, tall, mirror);
          if (what === 1) pen.at(x + (mirror ? -0.05 : 0.05), y - 0.31, 0.17, (p) => drawBalloon(p, true, (q) => PICTURES[Math.floor(thing * PICTURES.length)](q, metals[0].enamel, near(look, 40, 0.6), pale), mirror), 0, false, 0.05);
        } else if (what === 2) {
          // Fishes for the wishes of others
          const s = mirror ? -1 : 1;
          actor(pen, person, { hip: [-0.02, -0.05], neck: [-0.03, -0.37], hands: [[0.16, -0.24], [0.2, -0.26]], feet: [[-0.06, 0.38], [0.1, 0.37]], face: 0, mood: 'smile', arms: [1, 1] }, x, y, tall, mirror);
          pen.line(near(look, 28, 0.4), 0.02, [x + s * 0.05, y - 0.1], [x + s * 0.2, y - 0.3]);
          pen.line(pale, 0.008, [x + s * 0.2, y - 0.3], [x + s * 0.2, y + 0.26]);
          pen.at(x + s * 0.2, y + 0.33, 0.07, (p) => drawCoin(p, metals[1], 5, detail));
        } else if (what === 3) {
          // Has just thrown, the coin is on its way
          actor(pen, person, { ...STANCES.reach, hands: [[-0.2, -0.6], [0.34, -0.86]], mood: 'laugh' }, x, y, tall, mirror);
          const s = mirror ? -1 : 1;
          for (const [k, [dx, dy]] of ([[0.2, -0.44], [0.25, -0.43]] as Dot[]).entries()) if (k) pen.at(x + s * dx, y + dy, 0.045, (p) => drawCoin(p, metals[0], -1, false));
          pen.curve(pale, 0.008, [[x + s * 0.16, y - 0.41], [x + s * 0.18, y - 0.44], [x + s * 0.2, y - 0.45]]);
        } else {
          // Leans over: was that mine?
          actor(pen, person, { hip: [-0.04, -0.44], neck: [0.13, -0.66], hands: [[0.2, -0.36], [0.26, -0.38]], feet: [[-0.1, 0], [0.04, 0]], mood: 'open', nod: 0.2 }, x, y, tall, mirror);
        }
      }
    }
    ctx.restore();
  },
};
