import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'handSize', label: 'Hand Size', min: 0.8, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'hennaPlans', label: 'Henna Plans', min: 0.2, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'gardeners', label: 'Gardeners', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Cloth ─────────

const CLOTHS = ['stripes', 'bands', 'dots', 'checks', 'zigzag', 'diamonds', 'scales', 'gingham', 'waves', 'flowers', 'stars', 'triangles', 'slant', 'rings', 'plaid', 'leaves', 'bricks', 'hearts'] as const;

type Cloth = (typeof CLOTHS)[number];

/** Fills an area with a woven or printed pattern. Clip first. `s` is the size of one repeat. */
function drawCloth(pen: Pen, kind: Cloth, [base, mark, extra]: readonly [string, string, string], [x0, y0, x1, y1]: Area, size: number) {
  const { ctx, pixel } = pen;
  const s = Math.max(size, 5 / pixel);
  pen.flat(base, x0, y0, x1 - x0, y1 - y0);
  const [i0, i1, j0, j1] = [Math.floor(x0 / s) - 1, Math.ceil(x1 / s) + 1, Math.floor(y0 / s) - 1, Math.ceil(y1 / s) + 1];
  const each = (color: string, draw: (x: number, y: number, i: number, j: number) => void) => {
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) draw(i * s, j * s, i, j);
    ctx.fillStyle = color;
    ctx.fill();
  };
  const dot = (x: number, y: number, r: number) => {
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  };
  const odd = (n: number) => wrap(n, 2) === 1;
  const rows = (color: string, width: number, trace: (y: number) => void) => {
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) trace(j * s);
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.8 / pixel);
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    ctx.stroke();
  };
  if (kind === 'stripes') for (let i = i0; i <= i1; i++) {
    pen.flat(mark, i * s, y0, s * 0.5, y1 - y0);
    pen.flat(extra, i * s + s * 0.68, y0, s * 0.12, y1 - y0);
  }
  else if (kind === 'bands') for (let j = j0; j <= j1; j++) pen.flat(odd(j) ? mark : extra, x0, j * s, x1 - x0, s * 0.5);
  else if (kind === 'dots') {
    each(mark, (x, y, _, j) => dot(x + (odd(j) ? s / 2 : 0), y, s * 0.27));
  } else if (kind === 'checks') each(mark, (x, y, i, j) => {
    if (odd(i + j)) ctx.rect(x, y, s, s);
  });
  else if (kind === 'zigzag') for (const [color, shift] of [[mark, 0], [extra, 0.5]] as const) rows(color, s * 0.26, (y) => {
    for (let i = 0; i <= (i1 - i0) * 2; i++) ctx[i ? 'lineTo' : 'moveTo']((i0 + i / 2) * s, y + shift * s + (odd(i) ? -s * 0.22 : s * 0.22));
  });
  else if (kind === 'diamonds') {
    for (const [color, r] of [[mark, 0.5], [extra, 0.2]] as const) each(color, (x, y) => {
      ctx.moveTo(x, y - s * r);
      ctx.lineTo(x + s * r, y);
      ctx.lineTo(x, y + s * r);
      ctx.lineTo(x - s * r, y);
      ctx.closePath();
    });
  } else if (kind === 'scales') for (let j = j0; j <= j1 * 2; j++) {
    if (j * s * 0.5 > y1 + s) break;
    ctx.beginPath();
    for (let i = i0; i <= i1; i++) dot(i * s + (odd(j) ? s / 2 : 0), y1 - (j - j0) * s * 0.5 + s * 0.2, s * 0.5);
    ctx.fillStyle = odd(j) ? mark : base;
    ctx.fill();
    ctx.strokeStyle = extra;
    ctx.lineWidth = s * 0.09;
    ctx.stroke();
  }
  else if (kind === 'gingham') {
    for (let i = i0; i <= i1; i++) pen.flat(withAlpha(mark, 0.5), i * s, y0, s * 0.5, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(withAlpha(mark, 0.6), x0, j * s, x1 - x0, s * 0.5);
  } else if (kind === 'waves') for (const [color, shift, w] of [[mark, 0, 0.32], [extra, 0.5, 0.12]] as const) rows(color, s * w, (y) => {
    ctx.moveTo(i0 * s, y + shift * s);
    for (let i = i0; i <= i1; i++) ctx.quadraticCurveTo((i + 0.5) * s, y + shift * s + (odd(i) ? -s * 0.42 : s * 0.42), (i + 1) * s, y + shift * s);
  });
  else if (kind === 'flowers') {
    each(mark, (x, y, _, j) => {
      const cx = x + (odd(j) ? s / 2 : 0);
      for (let k = 0; k < 5; k++) dot(...polar(s * 0.2, (k / 5) * TAU, cx, y), s * 0.15);
    });
    each(extra, (x, y, _, j) => dot(x + (odd(j) ? s / 2 : 0), y, s * 0.12));
  } else if (kind === 'stars') each(mark, (x, y, _, j) => {
    const cx = x + (odd(j) ? s / 2 : 0);
    for (let k = 0; k < 10; k++) {
      const [a, b] = polar(s * (k % 2 ? 0.15 : 0.36), (k / 10) * TAU - Math.PI / 2, cx, y);
      if (k) ctx.lineTo(a, b);
      else ctx.moveTo(a, b);
    }
    ctx.closePath();
  });
  else if (kind === 'triangles') for (const [color, turn] of [[mark, 0], [extra, 1]] as const) each(color, (x, y, i, j) => {
    if (turn && odd(i + j)) return;
    const flip = turn ? 1 : 0;
    ctx.moveTo(x + flip * s * 0.5, y + (flip ? 0 : s));
    ctx.lineTo(x + s * 0.5 + flip * s * 0.5, y + (flip ? s : 0));
    ctx.lineTo(x + s + flip * s * 0.5, y + (flip ? 0 : s));
    ctx.closePath();
  });
  else if (kind === 'slant') {
    ctx.beginPath();
    const drop = y1 - y0;
    for (let x = x0 - drop - s; x < x1 + s; x += s) {
      ctx.moveTo(x, y1);
      ctx.lineTo(x + drop, y0);
      ctx.lineTo(x + drop + s * 0.48, y0);
      ctx.lineTo(x + s * 0.48, y1);
      ctx.closePath();
    }
    ctx.fillStyle = mark;
    ctx.fill();
  } else if (kind === 'rings') for (const [color, r] of [[mark, 0.44], [base, 0.3], [extra, 0.17]] as const) each(color, (x, y, _, j) => dot(x + (odd(j) ? s / 2 : 0), y, s * r));
  else if (kind === 'plaid') {
    for (let i = i0; i <= i1; i++) pen.flat(withAlpha(mark, 0.62), i * s, y0, s * 0.42, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(withAlpha(mark, 0.62), x0, j * s, x1 - x0, s * 0.42);
    for (let i = i0; i <= i1; i++) pen.flat(extra, i * s + s * 0.66, y0, s * 0.08, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(extra, x0, j * s + s * 0.66, x1 - x0, s * 0.08);
  } else if (kind === 'leaves') each(mark, (x, y, i, j) => {
    const cx = x + (odd(j) ? s / 2 : 0);
    const lean = odd(i + j) ? 1 : -1;
    ctx.moveTo(cx - lean * s * 0.32, y + s * 0.32);
    ctx.quadraticCurveTo(cx - lean * s * 0.34, y - s * 0.3, cx + lean * s * 0.32, y - s * 0.32);
    ctx.quadraticCurveTo(cx + lean * s * 0.34, y + s * 0.3, cx - lean * s * 0.32, y + s * 0.32);
  });
  else if (kind === 'bricks') each(mark, (x, y, _, j) => ctx.rect(x + (odd(j) ? s * 0.5 : 0) + s * 0.06, y + s * 0.1, s * 0.88, s * 0.8));
  else each(mark, (x, y, _, j) => {
    const cx = x + (odd(j) ? s / 2 : 0);
    const r = s * 0.3;
    ctx.moveTo(cx, y + r);
    ctx.bezierCurveTo(cx - r * 1.9, y - r * 0.2, cx - r * 0.9, y - r * 1.5, cx, y - r * 0.45);
    ctx.bezierCurveTo(cx + r * 0.9, y - r * 1.5, cx + r * 1.9, y - r * 0.2, cx, y + r);
  });
}

/** Three colours of one cloth that can be told apart */
function clothColors(look: Look, paints: readonly string[], a: number, b: number, c: number): [string, string, string] {
  const base = pick([...paints, look.pale], a);
  const rest = [...paints.slice(Math.floor(b * paints.length)), ...paints, look.pale, look.ink];
  const mark = distinct(base, rest, 95);
  const third = distinct(mark, [pick([...paints, look.pale], c), look.pale, look.ink, base].filter((color) => color !== base), 80);
  return [base, mark, third];
}

/** A form filled with cloth */
function clothForm(pen: Pen, trace: (ctx: Ctx) => void, kind: Cloth, colors: readonly [string, string, string], area: Area, size: number, rim = pen.rim, edge?: string) {
  pen.form(colors[0], trace, rim, edge);
  if (pen.pixel * size > 1.6) pen.clip(trace, () => drawCloth(pen, kind, colors, area, size));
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

// ── A hand stands on its wrist at y = 0, the fingers reach to y = -1. ─────────

interface Finger {
  root: Dot;
  tip: Dot;
  width: number;
}

const FINGERS: readonly Finger[] = [
  { root: [-0.17, -0.42], tip: [-0.275, -0.76], width: 0.049 },
  { root: [-0.065, -0.46], tip: [-0.1, -0.91], width: 0.055 },
  { root: [0.055, -0.46], tip: [0.07, -0.95], width: 0.057 },
  { root: [0.165, -0.42], tip: [0.235, -0.84], width: 0.053 },
];

const THUMB: readonly Dot[] = [[0.1, -0.14], [0.26, -0.29], [0.375, -0.47]];
const PALM: readonly Dot[] = [[-0.11, 0.06], [-0.15, -0.1], [-0.225, -0.24], [-0.225, -0.42], [-0.12, -0.5], [0, -0.52], [0.12, -0.5], [0.215, -0.42], [0.21, -0.26], [0.15, -0.1], [0.11, 0.06]];

interface Henna {
  skin: string;
  line: string;
  /** What fills the closed forms */
  leaf: string;
}

function leafAt(pen: Pen, color: string, x: number, y: number, r: number, turn: number) {
  pen.form(color, (c) => {
    const [ax, ay] = polar(r, turn, x, y);
    const [bx, by0] = polar(r * 0.62, turn + 1.25, x, y);
    const [cx, cy] = polar(r * 0.62, turn - 1.25, x, y);
    c.moveTo(x, y);
    c.quadraticCurveTo(bx, by0, ax, ay);
    c.quadraticCurveTo(cx, cy, x, y);
  }, 0);
}

const flowerAt = (pen: Pen, color: string, heart: string, x: number, y: number, r: number, petals: number) => {
  for (let i = 0; i < petals; i++) pen.disc(color, ...polar(r * 0.62, (i / petals) * TAU, x, y), r * 0.36);
  pen.disc(heart, x, y, r * 0.3);
  pen.disc(color, x, y, r * 0.14);
};

/** One finger's dress, along its length from 0 to 1 */
function hennaFinger(pen: Pen, { line, leaf }: Henna, { root, tip, width }: Finger, plan: number) {
  const turn = Math.atan2(tip[1] - root[1], tip[0] - root[0]);
  const long = Math.hypot(tip[0] - root[0], tip[1] - root[1]);
  pen.at(root[0], root[1], 1, (p) => {
    const cap = (c: Ctx) => c.roundRect(0, -width, long + width, width * 2, width);
    p.clip(cap, () => {
      p.flat(line, long * 0.8, -width, long, width * 2);
      p.line(line, 0.012, [long * 0.74, -width], [long * 0.74, width]);
      if (plan === 0) {
        p.line(line, 0.014, [long * 0.16, 0], [long * 0.7, 0]);
        for (let i = 0; i < 4; i++) for (const s of [-1, 1]) leafAt(p, leaf, long * (0.18 + i * 0.13), 0, width * 1.1, s * 0.9);
      } else if (plan === 1) for (let i = 0; i < 4; i++) p.disc(leaf, long * (0.22 + i * 0.14), 0, width * 0.5);
      else if (plan === 2) for (let i = 0; i < 5; i++) p.line(line, 0.02, [long * (0.16 + i * 0.11), -width], [long * (0.24 + i * 0.11), 0], [long * (0.16 + i * 0.11), width]);
      else if (plan === 3) for (let i = 0; i < 3; i++) p.facet(leaf, [long * (0.16 + i * 0.18), 0], [long * (0.25 + i * 0.18), -width * 0.8], [long * (0.34 + i * 0.18), 0], [long * (0.25 + i * 0.18), width * 0.8]);
      else if (plan === 4) for (let i = 0; i < 3; i++) flowerAt(p, leaf, line, long * (0.24 + i * 0.19), 0, width * 0.86, 5);
      else for (let i = 0; i < 4; i++) p.flat(line, long * (0.18 + i * 0.14), -width, long * (i % 2 ? 0.035 : 0.075), width * 2);
    });
  }, turn);
}

type Plan = (pen: Pen, henna: Henna) => void;

/** What grows in the palm, around (0, -0.28) */
const GARDENS: readonly Plan[] = [
  // A large blossom
  (pen, { line, leaf, skin }) => {
    for (let i = 0; i < 10; i++) leafAt(pen, leaf, ...polar(0.075, (i / 10) * TAU, 0, -0.3), 0.105, (i / 10) * TAU);
    pen.stroke(line, 0.016, (c) => c.arc(0, -0.3, 0.075, 0, TAU));
    flowerAt(pen, line, skin, 0, -0.3, 0.06, 6);
    for (const x of [-0.07, 0, 0.07]) pen.disc(line, x, -0.07 - Math.abs(x) * 0.4, 0.016);
  },
  // A mango leaf that curls
  (pen, { line, leaf, skin }) => {
    pen.blob(leaf, [[-0.13, -0.24], [-0.1, -0.4], [0.03, -0.45], [0.13, -0.42], [0.1, -0.37], [0.15, -0.24], [0.06, -0.12], [-0.07, -0.12]], 0);
    pen.blob(skin, [[-0.08, -0.25], [-0.06, -0.36], [0.03, -0.39], [0.05, -0.34], [0.09, -0.24], [0.03, -0.165], [-0.04, -0.165]], 0);
    flowerAt(pen, line, skin, 0, -0.26, 0.055, 6);
    for (let i = 0; i < 9; i++) pen.disc(line, ...polar(0.185, 0.3 + i * 0.36, 0, -0.27), 0.013);
  },
  // A tendril with leaves
  (pen, { line, leaf }) => {
    const stem: readonly Dot[] = [[0, 0.02], [0.06, -0.1], [-0.06, -0.22], [0.05, -0.34], [-0.02, -0.47]];
    pen.curve(line, 0.02, stem);
    for (const [x, y, t] of [[0.05, -0.08, -0.3], [0.02, -0.14, 3], [-0.05, -0.2, 3.5], [-0.04, -0.25, -0.2], [0.03, -0.31, 3.3], [0.05, -0.36, -0.5], [0, -0.42, 3.4]]) leafAt(pen, leaf, x, y, 0.125, t);
  },
  // A sun with rays
  (pen, { line, leaf, skin }) => {
    pen.disc(leaf, 0, -0.3, 0.165);
    pen.disc(skin, 0, -0.3, 0.135);
    for (let i = 0; i < 12; i++) pen.facet(line, polar(0.13, (i / 12) * TAU - 0.18, 0, -0.3), polar(0.13, (i / 12) * TAU + 0.18, 0, -0.3), polar(0.07, (i / 12) * TAU, 0, -0.3));
    pen.disc(leaf, 0, -0.3, 0.045);
    for (const x of [-0.09, -0.03, 0.03, 0.09]) pen.line(line, 0.018, [x, -0.09], [x, 0]);
  },
  // A lattice with buds
  (pen, { line, leaf }) => pen.clip((c) => traceSmooth(c, PALM), () => {
    for (let i = -5; i < 6; i++) for (const s of [-1, 1]) pen.line(line, 0.015, [i * 0.105 - s * 0.35, -0.56], [i * 0.105 + s * 0.35, 0.14]);
    for (let r = 0; r < 6; r++) for (let i = -3; i < 4; i++) pen.disc(leaf, (i + (r % 2) * 0.5) * 0.105, -0.5 + r * 0.105, 0.024);
  }),
  // A gate with a tree
  (pen, { line, leaf }) => {
    pen.stroke(line, 0.024, (c) => {
      c.moveTo(-0.14, -0.08);
      c.lineTo(-0.14, -0.3);
      c.quadraticCurveTo(-0.13, -0.4, 0, -0.47);
      c.quadraticCurveTo(0.13, -0.4, 0.14, -0.3);
      c.lineTo(0.14, -0.08);
      c.closePath();
    });
    pen.line(line, 0.024, [0, -0.09], [0, -0.3]);
    for (const [x, y, t] of [[0, -0.18, -0.6], [0, -0.18, 3.74], [0, -0.26, -0.7], [0, -0.26, 3.84], [0, -0.3, -1.57]]) leafAt(pen, leaf, x, y, 0.115, t);
    for (const x of [-0.09, -0.03, 0.03, 0.09]) pen.disc(line, x, -0.03, 0.014);
  },
  // A lotus on the water
  (pen, { line, leaf }) => {
    for (const t of [-2.75, -0.39, -2.2, -0.94, -1.57]) leafAt(pen, leaf, 0, -0.2, t === -1.57 ? 0.23 : 0.2, t);
    for (const [i, y] of [-0.15, -0.09, -0.03].entries()) pen.curve(line, 0.018, [-2, -1, 0, 1, 2].map((k): Dot => [k * (0.075 - i * 0.012), y + (k % 2 ? 0.014 : -0.014)]));
    for (const x of [-0.12, 0.12]) pen.disc(line, x, -0.42, 0.022);
  },
  // Hearts in rows
  (pen, { line, leaf }) => {
    for (const [y, n] of [[-0.42, 3], [-0.29, 3], [-0.16, 2]]) for (let i = 0; i < n; i++) pen.form(leaf, heartAt((i - (n - 1) / 2) * 0.13, y, 0.047), 0);
    for (const y of [-0.355, -0.225, -0.09]) pen.line(line, 0.015, [-0.17 - y * 0.05, y], [0.17 + y * 0.05, y]);
  },
  // Stars between waves
  (pen, { line, leaf, skin }) => {
    pen.form(leaf, starAt(0, -0.3, 0.17, 8, 0.62), 0);
    pen.form(skin, starAt(0, -0.3, 0.12, 8, 0.62), 0);
    pen.form(line, starAt(0, -0.3, 0.08, 8, 0.6), 0);
    for (const y of [-0.07, -0.02]) pen.line(line, 0.017, [-0.12, y], [-0.06, y - 0.03], [0, y], [0.06, y - 0.03], [0.12, y]);
  },
];

/** `bare` is the finger nobody has painted yet */
function drawHand(pen: Pen, henna: Henna, palm: number, dress: number, bare: number) {
  const { skin, line } = henna;
  const fingers = FINGERS.map((finger, i) => (i === bare ? { ...finger, tip: [finger.tip[0] + 0.015, finger.tip[1] + 0.02] as Dot } : finger));
  const all = (rim: number) => {
    pen.limb(skin, THUMB, [0.085, 0.066, 0.05], rim);
    for (const { root, tip, width } of fingers) pen.limb(skin, [root, between(root, tip, 0.5), tip], [width * 1.02, width, width * 0.94], rim);
  };
  all(pen.rim);
  pen.blob(skin, PALM);
  all(0);
  pen.blob(skin, PALM.map(([x, y]): Dot => [x * 0.99, y]), 0);
  for (let i = 0; i < 3; i++) {
    const [a, b] = [fingers[i].root, fingers[i + 1].root];
    pen.line(deep(pen.look, skin, 0.5), 0.012, [(a[0] + b[0]) / 2, -0.52], [(a[0] + b[0]) / 2, -0.47]);
  }
  GARDENS[palm](pen, henna);
  fingers.forEach((finger, i) => {
    if (i !== bare) hennaFinger(pen, henna, finger, wrap(dress + (i % 2) * 2, 6));
  });
  hennaFinger(pen, henna, { root: THUMB[1], tip: THUMB[2], width: 0.053 }, 5);
  if (bare < 0) return;
  // It taps and pulls a face
  const [x, y] = fingers[bare].tip;
  const mark = distinct(skin, [pen.look.ink, pen.look.pale], 90);
  for (const s of [-1, 1]) {
    pen.disc(mark, x + s * 0.02, y + 0.012, 0.009, 0.012);
    pen.line(mark, 0.009, [x + s * 0.034, y - 0.018], [x + s * 0.01, y - 0.006]);
    pen.arc(line, 0.014, x, y, 0.085, s > 0 ? -0.6 : Math.PI - 0.1, s > 0 ? 0.1 : Math.PI + 0.6);
    pen.arc(line, 0.014, x, y, 0.115, s > 0 ? -0.6 : Math.PI - 0.1, s > 0 ? 0.1 : Math.PI + 0.6);
  }
  pen.arc(mark, 0.01, x, y + 0.055, 0.018, Math.PI + 0.3, TAU - 0.3);
}

function drawPeacock(pen: Pen, body: string, fan: string, eye: string, heart: string) {
  const { look } = pen;
  for (let i = 0; i < 9; i++) {
    const turn = -Math.PI / 2 + (i - 4) * 0.36;
    // The outer ones do not fit and hang down
    const [x, y] = polar(i === 0 || i === 8 ? 0.62 : 0.78, turn, 0, -0.3);
    pen.limb(fan, [[0, -0.3], between([0, -0.3], [x, y], 0.6), [x, y]], [0.03, 0.09, 0.15]);
    pen.disc(eye, x, y, 0.1);
    pen.disc(heart, x, y, 0.05);
  }
  for (const s of [-1, 1]) pen.line(eye, 0.045, [s * 0.07, -0.1], [s * 0.08, 0.02], [s * 0.16, 0.02]);
  pen.blob(body, [[0, -0.66], [0.1, -0.5], [0.2, -0.26], [0, -0.06], [-0.2, -0.26], [-0.1, -0.5]]);
  pen.ball(body, 0, -0.7, 0.12);
  for (const k of [-1, 0, 1]) {
    pen.line(body, 0.02, [0, -0.8], [k * 0.08, -0.94]);
    pen.disc(eye, k * 0.08, -0.95, 0.03);
  }
  for (const s of [-1, 1]) {
    pen.disc(look.pale, s * 0.045, -0.72, 0.034);
    pen.disc(look.ink, s * 0.045, -0.715, 0.02);
  }
  pen.poly(eye, [[-0.035, -0.68], [0.035, -0.68], [0, -0.6]], 0.014);
}

const WIDE = 0.71;
const HIGH = 1.3;

// scheme-mode: semantic — a toned bg as the ground, skins and henna fixed by tone, foregrounds for sleeves, birds and clothes
export const hennaHandGardens: PatternGenerator = {
  name: 'henna-hand-gardens',
  displayName: 'Henna Hand Gardens',
  description:
    'On the hands grows a garden, and in it somebody waters: a bee finds the thumb, a peacock has no room for his tail, two hands clap and all birds fly up, and one finger is still bare and impatient.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const handSize = getParam(options, paramDefs, 'handSize');
    const hennaPlans = getParam(options, paramDefs, 'hennaPlans');
    const gardeners = getParam(options, paramDefs, 'gardeners');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.5, 120);
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.01);

    const by = (level: number) => lerpColor(ink, pale, level);
    const ground = single ? by(night ? 0.3 : 0.5) : near(look, 172, night ? 0.3 : 0.58);
    const print = lerpColor(ground, pale, night ? 0.18 : 0.32);
    const paints = single ? [by(0.16), by(0.94)] : look.brights.map((color, i) => toned(look, color, 0.42 + (i % 3) * 0.12));
    const henna = single ? by(0.06) : lerpColor(near(look, 8, 0.24), ink, 0.25);
    const gold = single ? by(1) : near(look, 44, 0.8);
    const green = single ? by(0.24) : near(look, 140, 0.44);
    pen.flat(ground, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (let row = Math.floor(-halfY / 0.17) - 1; row * 0.17 < halfY + 0.2; row++) for (let col = Math.floor(-halfX / 0.2) - 1; col * 0.2 < halfX + 0.2; col++) {
      const [x, y] = [(col + (wrap(row, 2) * 0.5)) * 0.2, row * 0.17];
      if (wrap(col + row, 3)) pen.disc(print, x, y, 0.014);
      else flowerAt(pen, print, ground, x, y, 0.036, 5);
    }

    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];
    const c0 = Math.floor((-halfX - offX) / WIDE) - 1;
    const c1 = Math.ceil((halfX - offX) / WIDE) + 1;
    const r0 = Math.floor((-halfY - offY) / HIGH) - 1;
    const r1 = Math.ceil((halfY - offY) / HIGH);
    const JOBS = 9;
    const work: (() => void)[] = [];
    for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) {
      const own = rolls(cellAt(row, col), 12);
      const pair = Math.floor((col + wrap(row, 2)) / 2);
      const half = wrap(col + wrap(row, 2), 2);
      const clap = wrap(pair + row * 2 + Math.floor(first * 4), 4) === 0;
      const up = clap || half === 0;
      const job = wrap(col * 2 + row * 5 + Math.floor(first * JOBS), JOBS);
      const skin = single ? pick([by(0.8), by(0.66)], own[0]) : cycle(look.skins, col * 2 + row, hue);
      const line = distinct(skin, [henna, by(0.02), gold], 95);
      const dye: Henna = { skin, line, leaf: line === gold || single ? line : distinct(skin, [lerpColor(line, near(look, 12, 0.36), 0.55), line], 85) };
      const turn = clap ? (half ? -0.2 : 0.2) : (up ? 0 : Math.PI) + (own[1] - 0.5) * 0.14;
      const x = offX + (col + 0.5) * WIDE + (clap ? (half ? -0.02 : 0.02) : 0);
      const base = offY + row * HIGH + (up ? 1.04 : 0.26);
      const size = handSize * 1.04;
      const mirror = clap ? half === 0 : own[2] < 0.5;
      const at = (dx: number, dy: number): Dot => {
        const px = (mirror ? -dx : dx) * size;
        return [x + px * Math.cos(turn) - dy * size * Math.sin(turn), base + px * Math.sin(turn) + dy * size * Math.cos(turn)];
      };
      const palm = own[3] < hennaPlans ? wrap(col + row * 4 + Math.floor(own[4] * 2), GARDENS.length) : 0;
      const bare = job === 3 && !clap ? 2 : -1;
      const cloth = pick(CLOTHS, own[5]);
      const colors = clothColors(look, paints, own[6], own[7], own[8]);
      pen.at(x, base, size, (p) => {
        // The sleeve with a hem, then bangles
        clothForm(p, (c) => {
          c.moveTo(-0.17, 0.05);
          c.lineTo(0.17, 0.05);
          c.lineTo(0.23, 0.42);
          c.lineTo(-0.23, 0.42);
          c.closePath();
        }, cloth, colors, [-0.24, 0.04, 0.24, 0.42], 0.13);
        drawHand(p, dye, palm, Math.floor(own[9] * 6), bare);
        const hem = distinct(colors[0], [gold, pale, ink], 70);
        p.box(hem, -0.19, 0.04, 0.38, 0.065, 0.02);
        for (let i = 0; i < 6; i++) p.disc(colors[0], -0.15 + i * 0.06, 0.072, 0.014);
        for (const [i, y] of [-0.005, -0.05].entries()) p.limb(i ? cycle(paints, col, hue) : gold, [[-0.137 - i * 0.008, y], [0, y + 0.018], [0.137 + i * 0.008, y]], [0.014, 0.017, 0.014], 0.008);
      }, turn, mirror);

      // Who works here
      const paint = (n: number) => cycle(paints, col + row + n, hue);
      if (clap) {
        if (half) work.push(() => {
          const cx = x - WIDE / 2;
          const cy = base - size * 1.06;
          for (let i = 0; i < 5; i++) pen.line(gold, 0.02, polar(0.1, -Math.PI / 2 + (i - 2) * 0.5, cx, cy + 0.12), polar(0.19, -Math.PI / 2 + (i - 2) * 0.5, cx, cy + 0.12));
          for (const [i, [bx, by0, s]] of ([[-0.42, 0.06, 0.19], [-0.24, -0.12, 0.17], [0.03, -0.2, 0.2], [0.28, -0.08, 0.17], [0.45, 0.1, 0.19], [0, 0.32, 0.15]] as const).entries()) {
            const body = distinct(ground, [paint(i), paint(i + 1), pale], 70);
            pen.at(cx + bx, cy + by0, s, (p) => drawBird(p, { body, wing: distinct(body, [paint(i + 2), pale, ink], 70), belly: pale, beak: gold }, 0.8, true, false), bx < 0 ? 0.5 : -0.5, bx < 0, 0.05);
          }
        });
        continue;
      }
      if (own[10] >= gardeners && job !== 3) continue;
      const wear: Wear = { ...wearOf(look, cellAt(row, col, 2), skin, single ? undefined : paints), hat: pick(['turban', 'scarf', 'none', 'straw', 'veil'] as const, own[11]), shoe: ink };
      wear.hatColor = distinct(skin, [distinct(wear.top, [paint(1), paint(2), pale], 70), pale, ink], 70);
      const [px, py] = at(0, -0.14);
      const foot = up ? py + 0.02 : py + 0.22;
      const can = (p: Pen) => {
        p.line(gold, 0.03, [0.03, -0.02], [0.03, 0.05]);
        p.limb(gold, [[0.1, 0.14], [0.24, 0.02]], [0.026, 0.02]);
        p.poly(gold, [[0.21, -0.03], [0.29, 0.03], [0.25, 0.07], [0.19, 0.02]]);
        p.box(gold, -0.07, 0.03, 0.19, 0.17, 0.03);
      };
      if (job === 0 || job === 5) work.push(() => {
        // Somebody waters
        const water = single ? pale : near(look, 205, 0.74);
        actor(pen, wear, { ...STANCES.carry, hands: [[0.24, -0.68], [0.28, -0.66]], mood: 'smile' }, px - 0.1, foot, 0.36, false, { held: [null, can] });
        for (const [dx, l] of [[0.095, 0.05], [0.12, 0.08], [0.145, 0.06]]) pen.line(water, 0.016, [px + dx, foot - 0.19], [px + dx + 0.012, foot - 0.19 + l * 1.6]);
        pen.line(green, 0.022, [px + 0.13, foot], [px + 0.13, foot - 0.07]);
        for (const s of [-1, 1]) leafAt(pen, green, px + 0.13, foot - 0.01, 0.075, s > 0 ? -0.7 : -2.44);
        flowerAt(pen, paint(2), gold, px + 0.13, foot - 0.09, 0.05, 6);
      });
      else if (job === 1) work.push(() => {
        // The bee has found the thumb
        const [tx, ty] = at(THUMB[2][0], THUMB[2][1]);
        const s = tx > x ? 1 : -1;
        const curl: Dot[] = Array.from({ length: 9 }, (_, i) => [tx - s * 0.02 + s * Math.cos(i * 0.75) * 0.06 * (1 - i * 0.06) - s * i * 0.018, ty - 0.13 - i * 0.02 + Math.sin(i * 0.75) * 0.045]);
        for (const [i, [bx, by0]] of curl.entries()) if (i) pen.disc(pale, bx, by0, 0.0095);
        pen.at(tx, ty - 0.085, 0.2, (p) => {
          for (const k of [-0.5, 0.15]) p.ball(pale, 0.02 + k * 0.2, -0.3, 0.17, 0.26, k);
          const body = (c: Ctx) => c.ellipse(0, 0, 0.36, 0.25, 0, 0, TAU);
          p.form(gold, body);
          p.clip(body, () => {
            for (const k of [-0.2, 0.02]) p.flat(ink, k, -0.3, 0.1, 0.6);
          });
          for (const k of [0.16, 0.28]) p.disc(ink, k, -0.06, 0.032, 0.045);
          p.arc(ink, 0.03, 0.22, 0.02, 0.06, 0.2, Math.PI - 0.2);
          for (const k of [0.2, 0.3]) p.line(ink, 0.03, [k, -0.2], [k + 0.06, -0.38]);
        }, 0.3 * s, s > 0, 0.05);
      });
      else if (job === 2 || job === 7) work.push(() => pen.at(px, foot - 0.02, 0.39, (p) => drawPeacock(p, single ? by(0.4) : near(look, 215, 0.44), green, gold, single ? by(0.1) : near(look, 270, 0.36)), 0, false, 0.024));
      else if (job === 3) work.push(() => {
        // The painter hurries up the ladder
        const [fx, fy] = at(FINGERS[2].tip[0], FINGERS[2].tip[1]);
        const [bx, by0] = up ? [fx + 0.05, fy + 0.62] : [fx + 0.05, fy + 0.3];
        const high = up ? 0.42 : 0.2;
        for (const s of [-0.055, 0.055]) pen.line(gold, 0.022, [bx + s, by0], [bx + s, by0 - high]);
        for (let i = 0; i * 0.075 < high - 0.04; i++) pen.line(gold, 0.018, [bx - 0.055, by0 - 0.04 - i * 0.075], [bx + 0.055, by0 - 0.04 - i * 0.075]);
        actor(pen, wear, { ...STANCES.reach, hands: [[0.12, -0.6], [0.24, -0.98]], mood: 'puff' }, bx + 0.05, by0 - high + 0.18, 0.36, true, { held: [null, (p) => p.poly(line, [[-0.05, 0.1], [0.05, 0.08], [0.02, -0.14]])] });
      });
      else if (job === 4) work.push(() => {
        // A hammock between two leaves
        const [hx, hy] = [px, foot - 0.12];
        const net = paint(0);
        for (const s of [-1, 1]) {
          pen.line(green, 0.026, [hx + s * 0.2, hy + 0.14], [hx + s * 0.2, hy - 0.14]);
          for (const t of [-0.5, -1.57, -2.64]) leafAt(pen, green, hx + s * 0.2, hy - 0.1, 0.1, t);
        }
        actor(pen, { ...wear, hat: 'straw' }, { ...STANCES.floor, hip: [0, -0.1], neck: [-0.22, -0.3], hands: [[-0.16, -0.2], [0.04, -0.24]], feet: [[0.4, -0.38], [0.44, -0.32]], mood: 'sleep' }, hx, hy + 0.06, 0.36);
        pen.blob(net, [[hx - 0.2, hy - 0.06], [hx - 0.08, hy + 0.045], [hx + 0.08, hy + 0.045], [hx + 0.2, hy - 0.06], [hx + 0.1, hy + 0.12], [hx - 0.1, hy + 0.12]]);
      });
      else if (job === 6) work.push(() => {
        // Two carry a blossom home
        for (const [s, k] of [[-1, 0], [1, 1]] as const) actor(pen, k ? { ...wear, top: distinct(skin, [paint(3), wear.low], 60), hat: 'scarf' } : wear, { ...STANCES.lift, mood: k ? 'laugh' : 'puff' }, px + s * 0.09, foot, 0.31);
        flowerAt(pen, paint(1), gold, px, foot - 0.4, 0.13, 8);
      });
      else work.push(() => {
        // A rake for the dots
        actor(pen, wear, { ...STANCES.bend, mood: 'smile' }, px - 0.06, foot, 0.37, false, { held: [null, (p) => {
          p.line(gold, 0.04, [-0.22, -0.3], [0.14, 0.3]);
          p.line(gold, 0.04, [0.04, 0.34], [0.24, 0.24]);
          for (const k of [0, 1, 2]) p.line(gold, 0.03, [0.06 + k * 0.08, 0.33 - k * 0.04], [0.09 + k * 0.08, 0.4 - k * 0.04]);
        }] });
        for (const [dx, dy] of [[0.12, 0], [0.16, -0.03], [0.17, 0.01], [0.21, -0.005], [0.14, -0.045]]) pen.ball(paint(1), px + dx, foot + dy, 0.02, 0.02, 0, 0.006);
      });
    }
    for (const play of work) play();
    ctx.restore();
  },
};
