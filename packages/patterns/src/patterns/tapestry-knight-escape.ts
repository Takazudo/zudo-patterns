import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'figureSize', label: 'Figure Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'wovenPlans', label: 'Woven Plans (bare to full of flowers)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'looseThreads', label: 'Loose Threads', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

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

// ── Animals on four legs. They look to the right and stand on y = 0; the back is about 0.5 high. ─────────

interface Beast {
  kind: 'dog' | 'cat' | 'cow' | 'sheep' | 'goat' | 'horse' | 'pig';
  coat: string;
  mark: string;
  belly: string;
  /** Ears, muzzle, hooves */
  dark: string;
  patches?: boolean;
}

type BeastPose = 'stand' | 'walk' | 'run' | 'sit' | 'lie';

function beastHead(pen: Pen, { kind, coat, mark, belly, dark, patches }: Beast, mood: 'calm' | 'happy' | 'sleep') {
  const { look } = pen;
  const eyeOn = (base: string) => distinct(base, [look.ink, look.pale], 90);
  if (kind === 'cat') {
    for (const [x, c] of [[-0.6, patches ? mark : coat], [0.55, coat]] as const) pen.poly(c, [[x - 0.4, -0.42], [x + (x < 0 ? -0.12 : 0.14), -1.32], [x + 0.42, -0.62]]);
    pen.ball(coat, 0, 0, 1.04, 0.86);
    if (patches) pen.clip((c) => c.ellipse(0, 0, 1.02, 0.84, 0, 0, TAU), () => pen.disc(mark, -0.62, -0.5, 0.6, 0.6));
    pen.disc(belly, 0.16, 0.34, 0.46, 0.34);
    for (const x of [-0.26, 0.6]) {
      if (mood === 'calm') pen.disc(eyeOn(coat), x, -0.08, 0.13, 0.19);
      else pen.arc(eyeOn(coat), 0.1, x, mood === 'happy' ? 0.04 : -0.12, 0.18, mood === 'happy' ? Math.PI * 1.1 : 0.1 * Math.PI, mood === 'happy' ? Math.PI * 1.9 : 0.9 * Math.PI);
    }
    pen.disc(dark, 0.18, 0.16, 0.12, 0.09);
    pen.curve(eyeOn(belly), 0.07, [[-0.06, 0.32], [0.06, 0.42], [0.18, 0.26], [0.3, 0.42], [0.42, 0.32]]);
    for (const s of [-1, 1]) for (const k of [0, 1]) pen.line(eyeOn(coat), 0.04, [0.16 + s * 0.55, 0.3 + k * 0.14], [0.16 + s * 1.15, 0.2 + k * 0.28]);
    return;
  }
  const shape: Record<Exclude<Beast['kind'], 'cat'>, { skull: Dot[]; ear: Dot[]; nose: Dot; eye: Dot }> = {
    dog: { skull: [[-0.7, -0.3], [-0.2, -0.86], [0.45, -0.66], [0.75, -0.2], [1.5, -0.08], [1.62, 0.3], [1.1, 0.56], [0.2, 0.62], [-0.55, 0.42]], ear: [[-0.42, -0.62], [-0.1, -0.5], [-0.12, 0.3], [-0.5, 0.62], [-0.86, 0.2], [-0.76, -0.34]], nose: [1.54, -0.02], eye: [0.46, -0.2] },
    cow: { skull: [[-0.62, -0.42], [0, -0.78], [0.62, -0.56], [1.2, 0.1], [1.56, 0.44], [1.4, 0.92], [0.92, 0.92], [0.2, 0.5], [-0.5, 0.3]], ear: [[-0.3, -0.5], [-0.8, -0.86], [-1.24, -0.62], [-0.86, -0.22]], nose: [1.36, 0.5], eye: [0.5, -0.12] },
    sheep: { skull: [[-0.4, -0.4], [0.2, -0.62], [0.72, -0.34], [1.16, 0.22], [1.2, 0.62], [0.74, 0.76], [0, 0.44]], ear: [[0, -0.36], [-0.5, -0.3], [-0.86, 0.04], [-0.4, 0.08]], nose: [1.1, 0.34], eye: [0.5, -0.08] },
    goat: { skull: [[-0.44, -0.4], [0.1, -0.7], [0.62, -0.42], [1.24, 0.26], [1.22, 0.66], [0.7, 0.7], [0, 0.42]], ear: [[-0.1, -0.4], [-0.66, -0.36], [-0.98, 0.02], [-0.4, 0.04]], nose: [1.2, 0.36], eye: [0.44, -0.12] },
    horse: { skull: [[-0.6, -0.3], [-0.1, -0.7], [0.5, -0.5], [1.3, 0.3], [1.6, 0.74], [1.3, 1.06], [0.86, 0.94], [0.2, 0.52], [-0.5, 0.4]], ear: [[-0.3, -0.5], [-0.34, -1.2], [0.1, -0.64]], nose: [1.42, 0.66], eye: [0.38, -0.14] },
    pig: { skull: [[-0.7, -0.4], [0, -0.8], [0.6, -0.5], [1.1, -0.2], [1.36, 0], [1.34, 0.42], [1, 0.52], [0.2, 0.66], [-0.6, 0.4]], ear: [[-0.3, -0.7], [0.1, -1.1], [0.36, -0.36], [-0.1, -0.3]], nose: [1.3, 0.12], eye: [0.42, -0.2] },
  };
  const { skull, ear, nose, eye } = shape[kind];
  if (kind === 'cow' || kind === 'goat') for (const s of kind === 'cow' ? [0, 1] : [0]) pen.limb(lerpColor(look.pale, dark, 0.25), kind === 'cow' ? [[-0.2 + s * 0.36, -0.62], [-0.34 + s * 0.6, -1], [-0.1 + s * 0.34, -1.26]] : [[0, -0.6], [-0.3, -1.1], [-0.8, -1.3]], [0.15, 0.12, 0.04]);
  if (kind === 'pig') pen.blob(coat, ear);
  pen.blob(coat, skull);
  if (patches) pen.clip((c) => traceSmooth(c, skull), () => pen.disc(mark, -0.1, -0.3, 0.62, 0.7, 0.4));
  if (kind === 'cow' || kind === 'dog' || kind === 'horse' || kind === 'pig') pen.clip((c) => traceSmooth(c, skull), () => pen.disc(kind === 'pig' ? mark : belly, nose[0], nose[1] + 0.24, kind === 'pig' ? 0.26 : 0.56, 0.5));
  if (kind === 'sheep') for (const [x, y, r] of [[-0.3, -0.5, 0.36], [0.12, -0.7, 0.32], [-0.5, -0.1, 0.34]]) pen.ball(belly, x, y, r);
  if (kind !== 'pig') pen.blob(kind === 'dog' || kind === 'sheep' ? dark : coat, ear);
  if (kind === 'dog') pen.disc(look.ink, nose[0], nose[1], 0.2, 0.16);
  else pen.disc(lerpColor(dark, look.ink, 0.5), nose[0] - 0.1, nose[1], 0.09, 0.07);
  const face = eyeOn(patches && kind === 'cow' ? mark : coat);
  if (mood === 'calm') pen.disc(face, eye[0], eye[1], 0.12, 0.16);
  else pen.arc(face, 0.1, eye[0], eye[1] + (mood === 'happy' ? 0.08 : -0.06), 0.17, mood === 'happy' ? Math.PI * 1.1 : 0.1 * Math.PI, mood === 'happy' ? Math.PI * 1.9 : 0.9 * Math.PI);
  if (kind === 'dog') pen.curve(look.ink, 0.07, [[1.42, 0.26], [1.1, 0.36], [0.82, 0.26]]);
  if (kind === 'goat') pen.limb(belly, [[0.86, 0.7], [0.8, 1.2]], [0.16, 0.03]);
}

function drawBeast(pen: Pen, beast: Beast, pose: BeastPose, mood: 'calm' | 'happy' | 'sleep' = 'calm') {
  const { kind, coat, mark, belly, dark, patches } = beast;
  const heavy = kind === 'cow' || kind === 'horse' || kind === 'pig';
  const hoof = kind === 'cat' || kind === 'dog' ? belly : dark;
  const far = deep(pen.look, coat, 0.18);
  const thick = heavy ? 0.055 : 0.042;
  const leg = (color: string, points: readonly Dot[]) => {
    pen.limb(color, points, points.map((_, i) => thick * (i ? 0.82 : 1.5)));
    const [x, y] = points[points.length - 1];
    pen.ball(hoof, x + 0.018, y - 0.004, thick * 1.05, thick * 0.72);
  };
  const tail = (points: readonly Dot[]) => {
    if (kind === 'horse') pen.limb(mark, points, [0.04, 0.07, 0.05, 0.02]);
    else pen.limb(coat, points, kind === 'cat' ? [0.034, 0.034, 0.034, 0.026] : [0.03, 0.024, 0.018, kind === 'cow' ? 0.034 : 0.02]);
  };
  const head = (x: number, y: number, size: number, turn = 0) => pen.at(x, y, size, (h) => beastHead(h, beast, mood), turn, false, 0.1);
  const size = kind === 'cat' ? 0.15 : kind === 'cow' ? 0.15 : kind === 'horse' ? 0.15 : 0.145;
  const marks = (trace: (c: Ctx) => void) => {
    pen.clip(trace, () => {
      if (kind !== 'sheep') pen.disc(belly, 0, -0.16, 0.3, 0.08);
      if (patches) for (const [x, y, rx, ry] of [[-0.2, -0.46, 0.13, 0.1], [0.14, -0.36, 0.1, 0.12], [-0.04, -0.2, 0.08, 0.06]]) pen.disc(mark, x, y, rx, ry, 0.3);
    });
  };
  const wool = (points: readonly Dot[]) => {
    for (const [x, y] of points) pen.ball(belly, x, y, 0.1);
    for (const [x, y] of points) pen.disc(belly, x, y, 0.088);
  };
  if (pose === 'sit') {
    tail(kind === 'cat' ? [[-0.2, -0.06], [-0.36, -0.03], [-0.42, -0.16], [-0.34, -0.3]] : [[-0.2, -0.06], [-0.32, -0.1], [-0.38, -0.2], [-0.4, -0.28]]);
    leg(far, [[0.12, -0.4], [0.17, -0.2], [0.17, -0.03]]);
    const body: Dot[] = [[0.06, -0.62], [0.2, -0.5], [0.18, -0.24], [0.12, -0.02], [-0.18, 0], [-0.29, -0.12], [-0.2, -0.36], [-0.08, -0.56]];
    pen.blob(coat, body);
    marks((c) => traceSmooth(c, body));
    pen.curve(deep(pen.look, coat, 0.5), 0.014, [[-0.16, -0.24], [0, -0.2], [0.04, -0.04]]);
    leg(coat, [[0.1, -0.42], [0.1, -0.2], [0.09, -0.03]]);
    head(0.1, -0.7, size * 1.1);
    return;
  }
  if (pose === 'lie') {
    tail([[-0.34, -0.1], [-0.48, -0.05], [-0.58, -0.08], [-0.62, -0.16]]);
    const body: Dot[] = [[-0.38, -0.05], [-0.36, -0.2], [-0.12, -0.3], [0.2, -0.27], [0.36, -0.14], [0.34, 0], [-0.3, 0]];
    pen.blob(coat, body);
    if (kind === 'sheep') wool([[-0.28, -0.14], [-0.12, -0.24], [0.06, -0.26], [0.2, -0.18], [0, -0.12], [-0.14, -0.1]]);
    pen.clip((c) => traceSmooth(c, body), () => {
      if (patches) pen.disc(mark, -0.1, -0.24, 0.12, 0.08);
    });
    leg(coat, [[0.2, -0.06], [0.42, -0.03]]);
    head(0.36, mood === 'sleep' ? -0.14 : -0.32, size, mood === 'sleep' ? 0.2 : 0);
    return;
  }
  const strides: Record<'stand' | 'walk' | 'run', readonly (readonly Dot[])[]> = {
    stand: [[[-0.2, -0.26], [-0.18, -0.02]], [[0.24, -0.26], [0.26, -0.02]], [[-0.28, -0.3], [-0.29, 0]], [[0.18, -0.28], [0.17, 0]]],
    walk: [[[-0.2, -0.26], [-0.14, -0.12], [-0.08, -0.02]], [[0.22, -0.26], [0.32, -0.14], [0.36, -0.03]], [[-0.27, -0.3], [-0.31, -0.14], [-0.38, 0]], [[0.18, -0.28], [0.14, -0.14], [0.08, 0]]],
    run: [[[-0.24, -0.3], [-0.38, -0.2], [-0.52, -0.16]], [[0.24, -0.28], [0.4, -0.24], [0.54, -0.2]], [[-0.28, -0.3], [-0.36, -0.14], [-0.5, -0.06]], [[0.22, -0.28], [0.36, -0.16], [0.5, -0.08]]],
  };
  const [a, b, c1, d] = strides[pose];
  leg(far, a);
  leg(far, b);
  tail(kind === 'cat' ? [[-0.32, -0.42], [-0.46, -0.48], [-0.5, -0.64], [-0.44, -0.76]] : kind === 'dog' ? [[-0.32, -0.44], [-0.42, -0.5], [-0.48, -0.6], [-0.47, -0.7]] : [[-0.34, -0.46], [-0.42, -0.4], [-0.43, -0.28], [-0.42, -0.16]]);
  const body: Dot[] = kind === 'pig' || kind === 'cow' ? [[-0.36, -0.42], [-0.2, -0.54], [0.12, -0.52], [0.34, -0.5], [0.36, -0.3], [0.2, -0.17], [-0.16, -0.16], [-0.34, -0.24]] : [[-0.34, -0.4], [-0.2, -0.51], [0.1, -0.48], [0.32, -0.52], [0.34, -0.32], [0.2, -0.21], [-0.14, -0.23], [-0.32, -0.26]];
  if (kind === 'horse' || kind === 'goat') pen.limb(coat, [[0.24, -0.42], [0.36, -0.6], [0.42, -0.76]], [0.12, 0.09, 0.07]);
  pen.blob(coat, body);
  marks((c) => traceSmooth(c, body));
  if (kind === 'sheep') wool([[-0.28, -0.32], [-0.26, -0.44], [-0.12, -0.52], [0.04, -0.52], [0.2, -0.5], [0.28, -0.38], [0.18, -0.26], [0.02, -0.23], [-0.14, -0.24], [-0.02, -0.38], [0.12, -0.38], [-0.14, -0.38]]);
  leg(coat, c1);
  leg(coat, d);
  if (kind === 'horse') {
    pen.limb(mark, [[0.36, -0.88], [0.26, -0.7], [0.2, -0.52]], [0.04, 0.05, 0.02]);
    head(0.45, -0.82, size, 0.1);
  } else if (kind === 'goat') head(0.43, -0.82, size * 0.9);
  else head(0.4, kind === 'cat' ? -0.6 : -0.58, size);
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

// ── Small animals. They look to the right and stand on y = 0, about one unit tall. ─────────

interface Plumage {
  body: string;
  wing: string;
  belly: string;
  beak: string;
}

/** A round bird. `up` lifts the wing, `open` opens the beak */
function drawBird(pen: Pen, { body, wing, belly, beak }: Plumage, up = 0, open = false, legs = true) {
  const { look } = pen;
  if (legs) for (const x of [-0.04, 0.12]) pen.line(deep(look, beak, 0.3), 0.045, [x, -0.2], [x, -0.02], [x + 0.1, -0.01]);
  pen.poly(wing, [[-0.3, -0.42], [-0.82, -0.36], [-0.78, -0.56], [-0.3, -0.62]]);
  const form = (c: Ctx) => traceSmooth(c, [[0.3, -0.98], [0.52, -0.78], [0.44, -0.44], [0.2, -0.17], [-0.16, -0.17], [-0.42, -0.4], [-0.3, -0.62], [0, -0.78], [0.1, -0.94]]);
  pen.form(beak, (c) => {
    c.moveTo(0.44, open ? -0.96 : -0.86);
    c.lineTo(0.78, open ? -0.92 : -0.74);
    c.lineTo(0.46, -0.76);
    c.lineTo(open ? 0.72 : 0.5, open ? -0.6 : -0.66);
    c.lineTo(0.42, -0.64);
    c.closePath();
  });
  pen.form(body, form);
  pen.clip(form, () => pen.disc(belly, 0.34, -0.34, 0.28, 0.32));
  pen.disc(distinct(body, [look.ink, look.pale], 90), 0.3, -0.79, 0.05, 0.06);
  pen.at(-0.02, -0.58, 1, (p) => p.blob(wing, [[0.16, -0.02], [0.08, 0.2], [-0.2, 0.26], [-0.52, 0.16], [-0.2, -0.04]]), up);
}

// ── The weave. A tapestry hangs from its rod at y = 0 and is one unit and a half high. ─────────

const HIGH = 1.16;

interface Wool {
  ground: string;
  meadow: string;
  leaf: string;
  petals: readonly string[];
  /** Ribs of the cloth */
  rib: string;
}

function drawFlower(pen: Pen, kind: number, petal: string, heart: string, leaf: string) {
  pen.line(leaf, 0.16, [0, 0.2], [0, 1.1]);
  for (const s of [-1, 1]) pen.facet(leaf, [0, 0.95], [s * 0.55, 0.45], [s * 0.18, 0.4]);
  if (kind === 0) {
    for (let i = 0; i < 5; i++) pen.disc(petal, ...polar(0.32, (i / 5) * TAU - 1.57, 0, -0.1), 0.26);
    pen.disc(heart, 0, -0.1, 0.18);
  } else if (kind === 1) {
    pen.facet(petal, [-0.4, -0.45], [-0.16, -0.12], [0, -0.55], [0.16, -0.12], [0.4, -0.45], [0.26, 0.3], [-0.26, 0.3]);
  } else if (kind === 2) {
    pen.disc(petal, 0, -0.1, 0.42);
    pen.disc(heart, 0, -0.1, 0.2);
  } else for (const [x, y] of [[0, -0.4], [-0.24, -0.1], [0.24, -0.1], [0, 0.14]]) pen.disc(petal, x, y, 0.2);
}

/** Ribs that make a flat form look woven */
function weave(pen: Pen, rib: string, [x0, y0, x1, y1]: Area) {
  const step = Math.max(0.022, 3 / pen.pixel);
  const { ctx } = pen;
  ctx.beginPath();
  for (let y = y0; y < y1; y += step) {
    ctx.moveTo(x0, y);
    ctx.lineTo(x1, y);
  }
  ctx.strokeStyle = rib;
  ctx.lineWidth = Math.max(0.006, 0.8 / pen.pixel);
  ctx.stroke();
}

function drawTree(pen: Pen, wood: string, leaf: string, fruit: string) {
  pen.limb(wood, [[0, 0], [-0.02, -0.2], [0, -0.42]], [0.03, 0.02, 0.02], 0);
  for (const [x, y, r] of [[-0.13, -0.42, 0.11], [0.13, -0.42, 0.11], [0, -0.58, 0.14], [0, -0.42, 0.12]]) pen.disc(leaf, x, y, r);
  for (const [x, y] of [[-0.14, -0.44], [0.12, -0.38], [0, -0.6], [0.02, -0.44], [0.16, -0.5], [-0.07, -0.54]]) pen.disc(fruit, x, y, 0.027);
}

function drawUnicorn(pen: Pen, white: string, mane: string, gold: string, pose: BeastPose, mood: 'calm' | 'happy' | 'sleep' = 'calm') {
  const beast: Beast = { kind: 'horse', coat: white, mark: mane, belly: white, dark: mane };
  const [x, y] = pose === 'sit' ? [0.16, -0.8] : pose === 'lie' ? [0.42, -0.42] : [0.52, -0.95];
  pen.limb(gold, [[x, y], [x + 0.14, y - 0.32]], [0.026, 0.006]);
  drawBeast(pen, beast, pose, mood);
}

/** A helmet with a visor and a feather, for a head with a radius of one */
function drawHelmet(pen: Pen, steel: string, feather: string, open: boolean) {
  const { look } = pen;
  pen.limb(feather, [[-0.2, -1.05], [-0.7, -1.9], [-1.5, -1.9], [-1.9, -1.2]], [0.14, 0.34, 0.32, 0.08]);
  pen.form(steel, (c) => {
    c.moveTo(-1.1, 0.5);
    c.bezierCurveTo(-1.3, -1.5, 1.2, -1.6, 1.12, -0.36);
    c.lineTo(0.3, -0.3);
    c.quadraticCurveTo(-0.1, 0.1, -0.1, 0.9);
    c.lineTo(-0.9, 0.9);
    c.closePath();
  });
  pen.at(0.06, -0.36, 1, (p) => {
    p.poly(light(look, steel, 0.4), [[-0.1, -0.3], [1.2, -0.24], [1.5, 0.12], [1.1, 0.3], [-0.1, 0.2]]);
    for (const y of [-0.06, 0.1]) p.line(look.ink, 0.08, [0.6, y], [1.15, y + 0.02]);
  }, open ? -0.75 : 0.35);
  pen.ball(light(look, steel, 0.5), 0, -0.4, 0.13);
}

/** A thick thread that ends in a small curl */
function drawThread(pen: Pen, color: string, width: number, points: readonly Dot[]) {
  pen.curve(deep(pen.look, color, 0.6), width + 0.014, points);
  pen.curve(color, width, points);
}

const HANGING = 1.62;
const STOREY = 1.72;
type Tale = 'climb' | 'dog' | 'sandwich' | 'guard' | 'unicorn' | 'musician' | 'crowd';
const TALES: readonly Tale[] = ['climb', 'dog', 'crowd', 'climb', 'guard', 'unicorn', 'sandwich', 'musician'];

// scheme-mode: semantic — bg tints the wall, foregrounds for the wool, dark flower grounds
export const tapestryKnightEscape: PatternGenerator = {
  name: 'tapestry-knight-escape',
  displayName: 'Tapestry Knight Escape',
  description:
    'The knight has had enough of the unicorn hunt and climbs out of the tapestry: he still hangs by a thread, a dog has only got out in front, the lady throws him a sandwich, and the guard sees only a hole.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const figureSize = getParam(options, paramDefs, 'figureSize');
    const wovenPlans = getParam(options, paramDefs, 'wovenPlans');
    const looseThreads = getParam(options, paramDefs, 'looseThreads');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.42, 88);
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const hangAt = forkPlaces(rand);
    const flowerAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.013);

    const by = (level: number) => lerpColor(ink, pale, level);
    const wall = single ? by(night ? 0.2 : 0.86) : night ? lerpColor(near(look, 30, 0.3), bg, 0.4) : lerpColor(near(look, 38, 0.86), bg, 0.45);
    const panel = lerpColor(wall, night ? pale : single ? ink : near(look, 30, 0.6), night ? 0.08 : 0.12);
    const floor = single ? by(night ? 0.42 : 0.6) : near(look, 26, night ? 0.4 : 0.6);
    const wood = single ? by(night ? 0.6 : 0.34) : near(look, 28, 0.38);
    const gold = single ? by(night ? 0.9 : 0.72) : near(look, 44, 0.72);
    const steel = lerpColor(pale, single ? ink : near(look, 215, 0.5), 0.34);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.4);
    const wools = single ? [by(0.94), by(0.66), by(0.8)] : look.brights.map((color, i) => toned(look, color, 0.62 + (i % 2) * 0.12));
    const grounds = single ? [by(0.14), by(0.3)] : [near(look, 215, 0.26), near(look, 355, 0.34), near(look, 150, 0.28), near(look, 285, 0.3)].map((color) => lerpColor(color, ink, 0.12));

    const [offX, offY] = [(slideX - 0.5) * HANGING, (slideY - 0.5) * STOREY];
    const c0 = Math.floor((-halfX - offX) / HANGING) - 1;
    const c1 = Math.ceil((halfX - offX) / HANGING);
    for (let row = Math.floor((-halfY - offY) / STOREY); offY + (row - 1) * STOREY < halfY + 0.2; row++) {
      // The floor of this storey is at y
      const y = offY + row * STOREY;
      if (y < -halfY - 0.3) continue;
      const top = y - STOREY + 0.2;
      pen.flat(wall, -halfX - 0.1, top - 0.02, halfX * 2 + 0.2, STOREY);
      for (let i = c0 * 4; i <= c1 * 4 + 4; i += 2) pen.flat(panel, offX + i * HANGING * 0.25 + 0.12, top, HANGING * 0.25, STOREY - 0.2);
      pen.flat(floor, -halfX - 0.1, y - 0.1, halfX * 2 + 0.2, 0.32);
      for (let i = c0 * 5; i <= c1 * 5 + 5; i++) {
        const x = offX + i * HANGING * 0.2;
        pen.line(deep(look, floor, 0.3), 0.012, [x + 0.03, y - 0.1], [x - 0.06, y + 0.2]);
      }
      pen.box(wood, -halfX - 0.1, y - 0.15, halfX * 2 + 0.2, 0.06);
      pen.box(wood, -halfX - 0.1, top - 0.06, halfX * 2 + 0.2, 0.08);

      const scenes: (() => void)[] = [];
      for (let col = c0; col <= c1; col++) {
        const x = offX + col * HANGING + wrap(row, 2) * HANGING * 0.5;
        if (x > halfX + 0.3 || x + HANGING < -halfX - 0.3) continue;
        const own = rolls(hangAt(row, col), 14);
        const tale = TALES[wrap(col + row * 3 + Math.floor(first * TALES.length), TALES.length)];
        const wide = HANGING - 0.3;
        const ground = cycle(grounds, col + row * 2, hue);
        const wool: Wool = {
          ground,
          meadow: single ? lerpColor(ground, pale, 0.14) : lerpColor(ground, near(look, 130, 0.5), 0.45),
          leaf: single ? by(0.6) : distinct(ground, [near(look, 120, 0.56), near(look, 60, 0.7)], 60),
          petals: wools,
          rib: withAlpha(ink, 0.22),
        };
        const border = distinct(ground, [cycle(wools, col + row, hue + 0.3), pale], 100);
        const stitch = distinct(border, [cycle(wools, col + row + 1, hue + 0.3), ground, ink], 80);
        const [x0, y0] = [x + 0.15, top + 0.13];
        pen.at(x0, y0, 1, (p) => {
          p.flat(withAlpha(ink, 0.22), 0.04, 0.05, wide, HIGH);
          p.box(border, 0, 0, wide, HIGH, 0.01);
          for (const [bx, by2, bw, bh] of [[0, 0, wide, 0.075], [0, HIGH - 0.075, wide, 0.075]] as const) p.clip((c) => c.rect(bx, by2, bw, bh), () => {
            for (let i = 0; i * 0.1 < wide + 0.1; i++) p.facet(stitch, [i * 0.1, by2 + 0.01], [i * 0.1 + 0.034, by2 + 0.0375], [i * 0.1, by2 + 0.065], [i * 0.1 - 0.034, by2 + 0.0375]);
          });
          for (const bx of [0.0375, wide - 0.0375]) for (let i = 1; i * 0.1 < HIGH - 0.06; i++) p.disc(stitch, bx, i * 0.1 + 0.02, 0.02);
          const inner: Area = [0.075, 0.075, wide - 0.075, HIGH - 0.075];
          p.clip((c) => c.rect(inner[0], inner[1], inner[2] - inner[0], inner[3] - inner[1]), () => {
            p.flat(ground, 0, 0, wide, HIGH);
            p.blob(wool.meadow, [[-0.2, HIGH * 0.72], [wide * 0.3, HIGH * (0.6 + own[0] * 0.06)], [wide * 0.7, HIGH * (0.7 - own[0] * 0.06)], [wide + 0.2, HIGH * 0.62], [wide + 0.2, HIGH + 0.2], [-0.2, HIGH + 0.2]], 0);
            // Flowers everywhere, as in all the old ones
            const net = 0.15;
            for (let j = 0; j * net < HIGH; j++) for (let i = 0; i * net < wide; i++) {
              const [a, b, kind, tone, chance] = rolls(flowerAt(row * 16 + j, col * 16 + i), 5);
              if (chance > wovenPlans) continue;
              const petal = distinct(ground, [pick(wools, tone), ...wools, pale], 90);
              p.at((i + 0.2 + a * 0.6 + (j % 2) * 0.3) * net, (j + 0.3 + b * 0.4) * net + 0.02, 0.055, (q) => drawFlower(q, Math.floor(kind * 4), petal, distinct(petal, [gold, ground], 80), wool.leaf));
            }
            const bark = distinct(ground, [near(look, 26, 0.5), wool.leaf], 60);
            const crown = lerpColor(wool.leaf, ground, 0.18);
            const at = own[1] < 0.5 ? 0.24 : wide - 0.24;
            p.at(at, HIGH * 0.86, 1.18, (q) => drawTree(q, bark, crown, gold));
            if (tale === 'musician' || tale === 'guard') p.at(wide - at, HIGH * 0.8, 0.9, (q) => drawTree(q, bark, crown, wools[0]));
          });

          // Tales that stay flat inside the cloth
          const hole = (hx: number, hy: number, r: number) => {
            // The bare warp shows where somebody was woven in
            const spots: Dot[] = Array.from({ length: 18 }, (_, i) => polar(r * (i % 2 ? 1 : 0.9), (i / 18) * TAU, hx, hy));
            p.blob(lerpColor(pale, wall, 0.3), spots.map(([a, b]): Dot => [a, hy + (b - hy) * 1.35]), 0.016);
            p.clip((c) => traceSmooth(c, spots.map(([a, b]): Dot => [a, hy + (b - hy) * 1.35])), () => {
              for (let i = -9; i < 10; i++) p.line(deep(look, wall, 0.45), 0.008, [hx + i * r * 0.13, hy - r * 1.5], [hx + i * r * 0.13, hy + r * 1.5]);
            });
          };
          const flat = (draw: () => void, area: Area) => {
            draw();
            weave(p, wool.rib, area);
          };
          const face = own[2] < 0.5;
          if (tale === 'climb') hole(wide * 0.52, 0.52, 0.27);
          else if (tale === 'guard') hole(wide * 0.5, 0.56, 0.3);
          else if (tale === 'crowd') {
            hole(wide * 0.3, 0.6, 0.2);
            hole(wide * 0.72, 0.56, 0.2);
          } else if (tale === 'sandwich') hole(wide * 0.76, 0.6, 0.18);
          p.clip((c) => c.rect(inner[0], inner[1], inner[2] - inner[0], inner[3] - inner[1]), () => {
            if (tale === 'unicorn') flat(() => p.at(wide * 0.16, HIGH * 0.92, 0.55, (q) => drawBeast(q, { kind: 'dog', coat: wools[0], mark: ground, belly: pale, dark: ink }, 'run', 'happy'), 0, false, 0.02), [0, 0.6, wide * 0.4, HIGH]);
            if (tale === 'musician') flat(() => p.at(wide * 0.3, HIGH * 0.9, 0.66, (q) => drawBeast(q, { kind: 'cat', coat: near(look, 38, 0.66), mark: near(look, 20, 0.4), belly: pale, dark: ink }, 'sit', 'happy'), 0, false, 0.02), [wide * 0.1, 0.4, wide * 0.5, HIGH]);
          });
          // The rod with its rings and tassels
          for (let i = 0; i < 6; i++) p.box(border, (i + 0.5) * (wide / 6) - 0.035, -0.07, 0.07, 0.09, 0.02);
          p.box(gold, -0.09, -0.065, wide + 0.18, 0.045, 0.02);
          for (const s of [-0.1, wide + 0.1]) p.ball(gold, s, -0.043, 0.042);
          for (let i = 0; i <= 12; i++) {
            const fx = 0.03 + (i / 12) * (wide - 0.06);
            const color = i % 2 ? border : stitch;
            p.poly(color, [[fx - 0.022, HIGH + 0.02], [fx + 0.022, HIGH + 0.02], [fx + 0.036, HIGH + 0.11], [fx - 0.036, HIGH + 0.11]], 0.01);
            p.ball(gold, fx, HIGH + 0.015, 0.024, 0.024, 0, 0.01);
          }

          // And now the ones who have had enough
          const down = y - y0;
          const size = 0.8 * figureSize;
          const woven = (draw: () => void, area: Area) => {
            draw();
            weave(p, withAlpha(ink, 0.26), area);
          };
          const thread = (k: number, points: readonly Dot[], color: string) => {
            if (k / 6 < looseThreads) drawThread(p, color, 0.022, points);
          };
          const people = (k: number, extra: Partial<Wear> = {}): Wear => {
            const wear = wearOf(look, hangAt(row, col, 3 + k), ground, wools);
            return { ...wear, sleeve: 0.95, cloth: 4 - (k % 3), ...extra };
          };
          const knight = (k: number, open: boolean, mood: Mood): [Wear, Extras] => {
            const feather = pick(wools, own[3 + k]);
            const coat = distinct(steel, [pick(wools, own[4 + k]), ...wools, ink], 90);
            const wear = people(k, { top: steel, low: deep(look, steel, 0.25), shoe: deep(look, steel, 0.5), hat: 'none', style: 0, legs: 'trousers', cloth: 0, trim: gold, build: 1.12 });
            return [wear, {
              head: (h) => drawHelmet(h, steel, feather, open),
              chest: (h) => {
                // A tabard with a flower, the sign of no real house
                h.poly(coat, [[-0.09, 0.02], [0.1, 0.02], [0.115, 0.4], [-0.105, 0.4]], 0.014);
                h.at(0.004, 0.19, 0.055, (q) => {
                  for (let i = 0; i < 5; i++) q.disc(gold, ...polar(0.62, (i / 5) * TAU), 0.42);
                });
              },
            }, ] as [Wear, Extras];
          };
          const wide2 = wide * 0.5;
          if (tale !== 'sandwich' && tale !== 'musician' && own[8] < wovenPlans) {
            // Even the birds
            const left = own[1] >= 0.5;
            const feathers = distinct(ground, [pick(wools, own[10]), ...wools, pale], 90);
            const [bx, by2] = [left ? 0.03 : wide - 0.03, 0.26 + own[11] * 0.12];
            p.at(bx, by2, 0.28, (q) => drawBird(q, { body: feathers, wing: distinct(feathers, [pick(wools, own[12]), pale, ink], 70), belly: white, beak: gold }, -0.9, true, false), 0, left, 0.045);
            weave(p, withAlpha(ink, 0.26), left ? [bx, by2 - 0.24, bx + 0.22, by2] : [bx - 0.22, by2 - 0.24, bx, by2]);
          }
          if (tale === 'climb') {
            // One leg in the wool, one in the room
            const [wear, extra] = knight(0, true, 'smile');
            thread(0, [[wide2 + 0.1, 0.36], [wide2 + 0.22, 0.2], [wide2 + 0.34, 0.34], [wide2 + 0.2, 0.52]], stitch);
            thread(2, [[wide2 - 0.2, 0.7], [wide2 - 0.34, 0.9], [wide2 - 0.22, 1.12], [wide2 - 0.4, down - 0.02], [wide2 - 0.6, down]], border);
            p.at(wide2 + 0.02, down - 0.26, size * 1.12, (q) => drawPerson(q, wear, { hip: [0, -0.46], neck: [0.1, -0.77], hands: [[-0.17, -0.93], [0.36, -0.62]], feet: [[-0.2, -0.3], [0.12, 0]], face: 1, mood: 'laugh', legs: [1, -1], arms: [1, 1] }, extra), 0, false, 0.017);
            weave(p, withAlpha(ink, 0.3), [wide2 - 0.24, 0.42, wide2 + 0.02, 0.98]);
            thread(1, [[wide2 + 0.08, down - 0.06], [wide2 + 0.3, down - 0.03], [wide2 + 0.36, down - 0.2], [wide2 + 0.5, down - 0.04], [wide2 + 0.64, down - 0.02]], stitch);
          } else if (tale === 'guard') {
            scenes.push(() => pen.at(x0, y0, 1, (g) => {
              // Nobody has seen anything
              const wear = { ...people(1), top: single ? by(0.24) : near(look, 215, 0.24), low: single ? by(0.12) : near(look, 215, 0.16), hat: 'cap' as const, hatColor: single ? by(0.3) : near(look, 215, 0.3), cloth: 0, legs: 'trousers' as const, trim: gold };
              const s = face ? 1 : -1;
              g.at(wide2 + s * 0.34, down, 0.9 * figureSize, (q) => drawPerson(q, wear, { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.12, -0.98]], feet: [[-0.08, 0], [0.08, 0]], face: 1, mood: 'open', arms: [1, -1] }, { chest: (h) => [0.1, 0.18, 0.26].forEach((b) => h.disc(gold, 0.03, b, 0.013)) }), 0, face, 0.016);
              const mark = distinct(wall, [near(look, 5, 0.5), ink], 80);
              g.at(wide2 + s * 0.12, 0.3, 1, (q) => {
                q.ball(white, 0, 0, 0.13, 0.1);
                for (const k of [-1, 0, 1]) q.disc(mark, k * 0.055, 0, 0.018);
              });
            }));
          } else if (tale === 'sandwich') {
            // The lady stays and throws provisions
            const lady = people(2, { legs: 'skirt', hat: 'veil', hatColor: distinct(ground, [wools[wools.length - 1], pale], 80), style: 1, low: distinct(ground, [cycle(wools, col, hue), pale], 90) });
            woven(() => p.at(wide * 0.36, HIGH * 0.95, size * 1.06, (q) => drawPerson(q, lady, { ...STANCES.point, hands: [[-0.14, -0.5], [0.3, -0.94]], mood: 'laugh' }), 0, false, 0.017), [0.08, 0.1, wide * 0.5, HIGH - 0.08]);
            for (const [k, dy] of [[0, 0], [0.09, 0.03]]) p.curve(pale, 0.012, [[wide * 0.56, 0.26 + dy], [wide * 0.62 + k * 0.1, 0.2 + dy], [wide * 0.68, 0.19 + dy]]);
            p.at(wide * 0.8, 0.27, 1.25, (q) => {
              const bread = near(look, 32, 0.62);
              q.box(bread, -0.12, 0.035, 0.24, 0.05, [0.01, 0.01, 0.03, 0.03], 0.012);
              q.poly(near(look, 46, 0.78), [[-0.13, 0.03], [0.13, 0.03], [0.09, 0.062], [0.02, 0.035], [-0.05, 0.066]], 0.008);
              q.blob(near(look, 120, 0.54), Array.from({ length: 10 }, (_, i): Dot => (i < 5 ? [-0.14 + i * 0.07, 0 + (i % 2) * 0.012] : [0.14 - (i - 5) * 0.07, 0.03 + (i % 2) * 0.016])), 0.008);
              q.flat(near(look, 5, 0.5), -0.115, -0.014, 0.23, 0.02);
              q.form(light(look, bread, 0.2), (c) => {
                c.moveTo(-0.125, -0.012);
                c.bezierCurveTo(-0.14, -0.12, 0.14, -0.12, 0.125, -0.012);
                c.closePath();
              }, 0.012);
            }, 0.3);
            const [wear, extra] = knight(1, true, 'laugh');
            thread(1, [[wide * 0.8, 0.72], [wide * 0.92, 0.94], [wide * 0.8, 1.2], [wide * 0.86, down - 0.36]], border);
            scenes.push(() => pen.at(x0, y0, 1, (g) => g.at(wide * 0.84, down, size * 0.98, (q) => drawPerson(q, wear, { ...STANCES.cheer, face: 1, nod: -0.25, hands: [[-0.08, -1.02], [0.26, -0.98]] }, extra), 0, true, 0.017)));
          } else if (tale === 'dog') {
            // In front it runs already, behind it is still wool
            const hound: Beast = { kind: 'dog', coat: distinct(ground, [white, near(look, 34, 0.76)], 90), mark: near(look, 22, 0.46), belly: white, dark: near(look, 22, 0.42), patches: true };
            const [dx, dy, s] = [wide * 0.6, down - 0.28, 1.15 * figureSize];
            const spread = (points: readonly Dot[]) => points.map(([a, b]): Dot => [dx + a * s, dy + b * s]);
            hole(dx - 0.3 * s, dy - 0.36 * s, 0.2);
            p.at(dx, dy, s, (q) => drawBeast(q, hound, 'run', 'happy'), 0, false, 0.015);
            // The hind part unravels row by row
            weave(p, withAlpha(ink, 0.34), [dx - 0.52 * s, dy - 0.7 * s, dx - 0.02, dy - 0.04 * s]);
            thread(0, spread([[-0.34, -0.4], [-0.5, -0.36], [-0.6, -0.16], [-0.48, 0.02], [-0.6, 0.2], [-0.34, 0.23]]), hound.mark);
            thread(2, spread([[-0.3, -0.24], [-0.38, -0.06], [-0.22, 0.04], [-0.3, 0.2], [-0.06, 0.22], [0.02, 0.16]]), hound.coat);
            thread(4, spread([[-0.2, -0.2], [-0.1, -0.02], [-0.02, 0.08], [0.12, 0.18], [0.3, 0.22]]), border);
            p.at(dx + 0.7 * s, dy - 0.6 * s, 1, (q) => {
              for (const t of [-0.5, 0, 0.5]) q.line(ink, 0.016, polar(0.03, t), polar(0.09, t));
            });
          } else if (tale === 'unicorn') {
            // It holds the door for the others
            const mane = distinct(white, [near(look, 330, 0.62), wools[0]], 70);
            const s = 0.98 * figureSize;
            const [ux, uy] = [wide * 0.56, down - 0.18];
            hole(ux - 0.16, uy - 0.42 * s, 0.24);
            p.at(ux, uy, s, (q) => drawUnicorn(q, white, mane, gold, 'walk', 'happy'), 0, false, 0.016);
            weave(p, withAlpha(ink, 0.3), [ux - 0.42 * s, uy - 0.56 * s, ux - 0.06, uy - 0.05]);
            thread(0, [[ux - 0.38 * s, uy - 0.4 * s], [ux - 0.62 * s, uy - 0.3 * s], [ux - 0.56 * s, uy], [ux - 0.7 * s, uy + 0.14], [ux - 0.44 * s, uy + 0.16]], mane);
            thread(2, [[ux - 0.3 * s, uy - 0.1], [ux - 0.2 * s, uy + 0.12], [ux, uy + 0.1], [ux + 0.12, uy + 0.18]], white);
          } else if (tale === 'crowd') {
            // The hunters take the same way
            for (const [k, hx] of [[0, wide * 0.29], [1, wide * 0.72]] as const) {
              const s = k ? 1 : -1;
              thread(k, [[hx - s * 0.06, 0.5], [hx + s * 0.26, 0.4], [hx + s * 0.22, 0.8], [hx + s * 0.34, 1.16], [hx + s * 0.2, down]], k ? border : stitch);
              const hunter = people(3 + k, { hat: k ? 'bobble' : 'cap', hatColor: distinct(ground, [cycle(wools, col + k, hue), pale], 90) });
              p.at(hx, down - 0.2, size * 0.98, (q) => drawPerson(q, k ? hunter : young(look, hunter), { hip: [-0.02, -0.46], neck: [0.06, -0.77], hands: [[-0.2, -0.86], [0.26, -0.66]], feet: [[-0.16, -0.26], [0.1, 0]], legs: [1, -1], arms: [1, 1], mood: k ? 'laugh' : 'shut' }, {
                back: k ? (h) => h.stroke(gold, 0.024, (c) => c.arc(-0.02, 0.2, 0.15, 2, 4.6)) : undefined,
              }), 0, !k, 0.017);
              weave(p, withAlpha(ink, 0.3), [hx - 0.14, 0.5, hx + 0.1, 0.92]);
            }
          } else {
            // Music for the way
            const player = people(6, { hat: 'cap', hatColor: wools[0], legs: 'trousers' });
            thread(1, [[wide * 0.62, 0.6], [wide * 0.5, 0.9], [wide * 0.66, 1.1], [wide * 0.52, down - 0.3]], stitch);
            scenes.push(() => pen.at(x0, y0, 1, (g) => {
              g.at(wide * 0.62, down, size * 1.1, (q) => drawPerson(q, player, { ...STANCES.dance, hands: [[-0.2, -0.62], [0.1, -0.5]], mood: 'laugh' }, {
                held: [null, (h) => h.at(-0.06, -0.02, 1, (l) => {
                  l.limb(near(look, 30, 0.44), [[0, 0], [-0.2, -0.12]], [0.018, 0.014], 0.012);
                  l.ball(near(look, 34, 0.66), 0.06, 0.03, 0.11, 0.085, 0.5, 0.014);
                  l.disc(ink, 0.05, 0.02, 0.026);
                })],
              }), 0, false, 0.017);
              weave(g, withAlpha(ink, 0.3), [wide * 0.62 - 0.1, down - size * 0.98, wide * 0.62 + 0.04, down - size * 0.4]);
              for (const [nx, ny] of [[wide * 0.84, down - 0.66], [wide * 0.92, down - 0.9]]) {
                const note = distinct(ground, [gold, pale], 90);
                g.disc(note, nx, ny, 0.036, 0.028, -0.3);
                g.line(note, 0.014, [nx + 0.03, ny], [nx + 0.03, ny - 0.14], [nx + 0.08, ny - 0.11]);
              }
            }));
          }
        });
        // Between the tapestries: a rope on posts, a bench, a plant
        const gap = x + HANGING;
        const thing = Math.floor(own[9] * 3);
        scenes.push(() => {
          if (thing === 0) for (const s of [-0.12, 0.12]) {
            pen.box(gold, gap + s - 0.014, y - 0.3, 0.028, 0.3);
            pen.ball(gold, gap + s, y - 0.32, 0.03);
            pen.ball(gold, gap + s, y, 0.055, 0.02);
            if (s < 0) pen.curve(near(look, 355, 0.42), 0.034, [[gap - 0.12, y - 0.28], [gap, y - 0.18], [gap + 0.12, y - 0.28]]);
          } else if (thing === 1) {
            pen.box(near(look, 355, 0.42), gap - 0.17, y - 0.2, 0.34, 0.08, 0.03);
            for (const s of [-0.12, 0.12]) pen.box(wood, gap + s - 0.02, y - 0.12, 0.04, 0.13);
          } else {
            for (const a of [-0.9, -0.45, 0, 0.45, 0.9]) pen.at(gap, y - 0.16, 1, (q) => q.blob(near(look, 140, 0.42), [[-0.03, 0], [-0.045, -0.2], [0, -0.38], [0.045, -0.2], [0.03, 0]], 0.012), a);
            pen.poly(near(look, 16, 0.5), [[gap - 0.1, y - 0.18], [gap + 0.1, y - 0.18], [gap + 0.07, y + 0.01], [gap - 0.07, y + 0.01]]);
          }
        });
      }
      for (const scene of scenes) scene();
    }
    ctx.restore();
  },
};
