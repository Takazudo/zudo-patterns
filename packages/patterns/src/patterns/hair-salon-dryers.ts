import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'salonSize', label: 'Salon Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'hairstyles', label: 'Hairstyles (modest to monumental)', min: 0.55, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'customers', label: 'Customers', min: 0.5, max: 1, step: 0.05, defaultValue: 1 },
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

// ── Hair. The head has a radius of one, all this is built up behind it. ─────────

/** Draws with the hair colour, a ribbon colour and the size of the thing */
type Style = (pen: Pen, hair: string, ribbon: string, big: number) => void;

const strand = (pen: Pen, hair: string) => deep(pen.look, hair, pen.look.night ? 0.34 : 0.4);

const curl = (pen: Pen, hair: string, x: number, y: number, r: number) => {
  pen.ball(hair, x, y, r);
  if (pen.pixel * r > 5) pen.stroke(strand(pen, hair), r * 0.16, (c) => {
    for (let i = 0; i <= 12; i++) c.lineTo(...polar(r * 0.72 * (1 - i / 15), i * 0.62 + x, x, y));
  });
};

const STYLES: readonly Style[] = [
  // A beehive with a band
  (pen, hair, ribbon, big) => {
    const h = 2.9 * big;
    const form = (c: Ctx) => traceSmooth(c, [[-1.1, 0.2], [-1.2, -0.9], [-0.95, -h * 0.72], [0, -h - 0.3], [0.95, -h * 0.72], [1.2, -0.9], [1.1, 0.2]]);
    pen.form(hair, form);
    pen.clip(form, () => {
      for (let y = -0.7; y > -h - 0.2; y -= 0.45) pen.curve(strand(pen, hair), 0.09, [[-1.3, y + 0.1], [0, y - 0.24], [1.3, y + 0.1]]);
      pen.limb(ribbon, [[-1.4, -0.86], [0, -1.2], [1.4, -0.86]], [0.2, 0.2, 0.2]);
    });
    pen.ball(ribbon, 0.6, -1.3, 0.26);
  },
  // Three scoops
  (pen, hair, ribbon, big) => {
    for (const [y, r] of [[-1.2, 0.95], [-2.3 * big - 0.1, 0.72], [-3.1 * big - 0.1, 0.48]]) curl(pen, hair, 0, y, r);
    pen.ball(ribbon, 0, -3.55 * big - 0.2, 0.22);
  },
  // A cloud of curls
  (pen, hair, ribbon, big) => {
    const far = 0.7 + 0.75 * big;
    for (let i = 0; i < 11; i++) curl(pen, hair, ...polar(far, Math.PI * (0.88 + i * 0.124), 0, -0.3), 0.36 + 0.24 * big);
    pen.disc(hair, 0, -0.4, far);
    for (const [x, y] of [[-0.5, -1.3], [0.45, -1.35], [0, -1.75], [-0.95, -0.8], [0.95, -0.8]]) curl(pen, hair, x * (0.5 + 0.5 * big), y * (0.5 + 0.5 * big), 0.4);
    pen.at(1.2, -1.1, 0.42, (p) => p.form(ribbon, starAt(0, 0, 1, 6, 0.5)));
  },
  // A swan
  (pen, hair, ribbon, big) => {
    const s = 0.5 + 0.5 * big;
    pen.at(0, -0.9, s, (p) => {
      p.blob(hair, [[-1.7, -0.9], [-1.1, -0.72], [-0.2, -0.96], [0.9, -0.72], [1.2, -0.1], [0.7, 0.4], [-0.7, 0.4], [-1.3, -0.1]]);
      p.limb(hair, [[0.7, -0.3], [1.3, -0.9], [0.7, -1.7], [0.9, -2.35], [1.3, -2.2]], [0.42, 0.28, 0.24, 0.26, 0.2]);
      p.poly(ribbon, [[1.4, -2.34], [1.95, -2.02], [1.36, -1.98]]);
      p.disc(p.look.ink, 1.12, -2.3, 0.08);
      for (const k of [0, 1]) p.curve(strand(p, hair), 0.09, [[-1.1 + k * 0.3, -0.5 + k * 0.3], [-0.3, -0.5 + k * 0.3], [0.4, -0.34 + k * 0.24]]);
    });
  },
  // Points like a sun
  (pen, hair, ribbon, big) => {
    for (const [far, color] of [[1.5 + big * 1.5, hair], [1.1 + big, ribbon], [0.8 + big * 0.62, hair]] as const) pen.poly(color, Array.from({ length: 23 }, (_, i): Dot => polar(i % 2 ? far : far * 0.62, Math.PI * (0.94 + (i / 22) * 1.12), 0, -0.1)));
  },
  // A heart
  (pen, hair, ribbon, big) => {
    const r = 0.95 + 0.6 * big;
    pen.form(hair, heartAt(0, -r * 0.72, r));
    pen.stroke(strand(pen, hair), 0.1, heartAt(0, -r * 0.76, r * 0.74));
    pen.ball(ribbon, 0, -r * 1.0, 0.24);
  },
  // Plaits that stand up
  (pen, hair, ribbon, big) => {
    for (const s of [-1, 1]) {
      const spots: Dot[] = [0, 1, 2, 3, 4].map((i) => polar(0.9 + i * 0.5 * big, -Math.PI / 2 + s * (0.72 - i * 0.03), 0, 0));
      for (const [x, y] of spots) pen.ball(hair, x, y, 0.38);
      const [x, y] = polar(0.9 + 2.6 * big, -Math.PI / 2 + s * 0.6);
      for (const k of [-1, 1]) pen.poly(ribbon, [[x, y], [x + k * 0.55, y - 0.36], [x + k * 0.55, y + 0.36]]);
    }
  },
  // A tall wave
  (pen, hair, ribbon, big) => {
    const h = 1.2 + 1.7 * big;
    pen.blob(hair, [[1.1, 0], [1.3, -h * 0.5], [0.7, -h], [-0.5, -h - 0.4], [-1.5, -h * 0.84], [-1.3, -h * 0.5], [-0.7, -h * 0.62], [-1, -h * 0.3], [-1.1, 0]]);
    for (const k of [0, 1, 2]) pen.curve(strand(pen, hair), 0.1, [[0.8 - k * 0.45, -0.7], [0.9 - k * 0.42, -h * 0.55], [0.35 - k * 0.36, -h * 0.86], [-0.5 - k * 0.12, -h * 0.98 + k * 0.24]]);
    pen.ball(ribbon, 0.95, -0.7, 0.24);
  },
  // Two great snails
  (pen, hair, ribbon, big) => {
    const r = 0.55 + 0.42 * big;
    for (const s of [-1, 1]) curl(pen, hair, s * (0.8 + r * 0.6), -0.55 - r * 0.35, r);
    pen.poly(ribbon, [[-0.5, -1.2], [0, -1.02], [0.5, -1.2], [0.5, -0.7], [0, -0.9], [-0.5, -0.7]]);
  },
  // A pineapple
  (pen, hair, ribbon, big) => {
    const h = 1.5 * big;
    for (const a of [-0.8, -0.4, 0, 0.4, 0.8]) pen.at(0, -0.9 - h, 1, (p) => p.blob(ribbon, [[-0.2, 0], [-0.16, -0.7], [0, -1.35 * big], [0.16, -0.7], [0.2, 0]]), a);
    const form = (c: Ctx) => c.ellipse(0, -0.6 - h * 0.5, 0.95, 0.7 + h * 0.5, 0, 0, TAU);
    pen.form(hair, form);
    pen.clip(form, () => {
      for (let i = -6; i < 7; i++) for (const s of [-1, 1]) pen.line(strand(pen, hair), 0.08, [i * 0.42 - s * 2, 0.8], [i * 0.42 + s * 1.2, -3.2]);
    });
  },
  // A cake with floors
  (pen, hair, ribbon, big) => {
    for (const [i, w] of [1.15, 0.86, 0.56].entries()) {
      const y = -0.5 - i * 0.95 * big;
      pen.box(hair, -w, y - 0.95 * big, w * 2, 0.95 * big + 0.2, 0.3);
      for (let k = -2; k <= 2; k++) pen.ball(ribbon, k * w * 0.42, y - 0.12, 0.15);
    }
    pen.ball(ribbon, 0, -0.7 - 2.95 * big, 0.26);
  },
  // Wings
  (pen, hair, ribbon, big) => {
    for (const s of [-1, 1]) for (const k of [0, 1, 2]) pen.limb(hair, [[s * 0.4, -0.5 + k * 0.3], [s * (1 + 0.5 * big), -0.6 + k * 0.34], [s * (1.3 + 0.8 * big), -1.25 + k * 0.46]], [0.4, 0.33, 0.08]);
    pen.ball(hair, 0, -0.6, 0.95, 0.75);
    pen.form(ribbon, starAt(0, -1.3, 0.42));
  },
  // Coils like springs
  (pen, hair, ribbon, big) => {
    for (const a of [-1.15, -0.58, 0, 0.58, 1.15]) pen.at(0, 0, 1, (p) => {
      const long = 1 + 1.7 * big;
      p.stroke(deep(p.look, hair, 0.72), 0.34, (c) => {
        for (let i = 0; i <= 16; i++) c.lineTo((i % 2 ? 0.26 : -0.26), -0.8 - (i / 16) * (long - 0.6));
      });
      p.stroke(hair, 0.22, (c) => {
        for (let i = 0; i <= 16; i++) c.lineTo((i % 2 ? 0.26 : -0.26), -0.8 - (i / 16) * (long - 0.6));
      });
      p.ball(ribbon, 0, -0.3 - long, 0.2);
    }, a);
  },
];

/** Curlers all over the head, or strips of foil */
function drawCurlers(pen: Pen, hair: string, color: string, foil: boolean) {
  pen.ball(hair, 0, -0.35, 1.12, 1);
  for (const [i, a] of [-1.35, -0.8, -0.27, 0.27, 0.8, 1.35].entries()) pen.at(0, -0.1, 1, (p) => {
    if (foil) p.box(i % 2 ? color : light(p.look, color, 0.5), -0.2, -1.95, 0.42, 1.15, 0.08);
    else {
      p.box(color, -0.3, -1.5, 0.6, 0.42, 0.18);
      for (const x of [-0.12, 0.12]) p.line(light(p.look, color, 0.6), 0.07, [x, -1.42], [x, -1.16]);
    }
  }, a);
}

/** The hood of a dryer, over the hair and the forehead */
function drawHood(pen: Pen, color: string, steel: string) {
  const { look } = pen;
  const dome = (c: Ctx) => {
    c.moveTo(-1.62, -0.3);
    c.bezierCurveTo(-1.9, -2.9, 1.9, -2.9, 1.62, -0.3);
    c.quadraticCurveTo(0, -0.62, -1.62, -0.3);
  };
  pen.form(color, dome);
  pen.clip(dome, () => {
    pen.form(deep(look, color, 0.18), (c) => {
      c.rect(-2, -3, 4, 3);
      c.ellipse(-0.34, -1.1, 1.6, 1.5, 0, TAU, 0, true);
    }, 0);
    pen.disc(light(look, color, 0.6), -0.85, -1.6, 0.18, 0.5, 0.6);
  });
  for (const x of [-0.5, 0, 0.5]) pen.line(deep(look, color, 0.5), 0.13, [x, -1.62 + Math.abs(x) * 0.12], [x, -1.2 + Math.abs(x) * 0.12]);
  pen.limb(steel, [[-1.68, -0.28], [0, -0.58], [1.68, -0.28]], [0.17, 0.17, 0.17]);
  pen.ball(steel, 0, -2.3, 0.24);
}

// ── Furniture. The floor is y = 0. ─────────

const HEAD_Y = -0.635;

const HEAD = 0.112;

function drawChair(pen: Pen, seat: string, steel: string) {
  const { look } = pen;
  pen.ball(steel, 0, -0.012, 0.15, 0.034);
  pen.box(steel, -0.025, -0.16, 0.05, 0.14);
  pen.box(seat, -0.19, -0.54, 0.38, 0.38, [0.1, 0.1, 0.04, 0.04]);
  for (const x of [-0.07, 0.07]) pen.line(deep(look, seat, 0.35), 0.012, [x, -0.5], [x, -0.2]);
  for (const s of [-1, 1]) pen.box(steel, s * 0.215 - 0.03, -0.35, 0.06, 0.05, 0.02);
  pen.box(deep(look, seat, 0.15), -0.22, -0.2, 0.44, 0.075, 0.03);
}

/** Sits from the front, in a cape */
function drawSitter(pen: Pen, wear: Wear, cloth: Cloth, colors: readonly [string, string, string], mood: Mood, page?: string) {
  const { look } = pen;
  for (const s of [-1, 1]) {
    pen.limb(wear.animal ? wear.skin : wear.low, [[s * 0.075, -0.2], [s * 0.08, -0.05]], [0.045, 0.034]);
    pen.box(wear.shoe, s * 0.085 - 0.045, -0.052, 0.09, 0.05, [0.03, 0.03, 0.012, 0.012]);
  }
  const cape = (c: Ctx) => {
    c.moveTo(-0.045, -0.52);
    c.bezierCurveTo(-0.17, -0.5, -0.2, -0.32, -0.245, -0.13);
    c.quadraticCurveTo(0, -0.07, 0.245, -0.13);
    c.bezierCurveTo(0.2, -0.32, 0.17, -0.5, 0.045, -0.52);
    c.closePath();
  };
  clothForm(pen, cape, cloth, colors, [-0.26, -0.54, 0.26, -0.06], 0.085);
  pen.box(colors[2], -0.06, -0.54, 0.12, 0.035, 0.016);
  if (page) {
    for (const s of [-1, 1]) {
      pen.poly(s < 0 ? page : light(look, page, 0.3), [[0, -0.36], [s * 0.15, -0.39], [s * 0.15, -0.22], [0, -0.19]]);
      pen.ball(wear.skin, s * 0.15, -0.27, 0.026);
    }
  }
  pen.at(0, HEAD_Y, HEAD, (p) => drawHead(p, wear, 0, mood), 0, false, 0.1);
}

/** A stylist who stands and works to the left */
const WORK: Pose = { hip: [0.02, -0.46], neck: [0, -0.78], hands: [[-0.26, -0.8], [-0.24, -0.62]], feet: [[-0.06, 0], [0.08, 0]], face: -1, mood: 'smile' };

function scissors(pen: Pen, steel: string, handle: string) {
  for (const s of [-1, 1]) {
    pen.line(deep(pen.look, steel, 0.6), 0.034, [0, 0], [-0.13, s * 0.035]);
    pen.line(steel, 0.02, [0, 0], [-0.13, s * 0.035]);
    pen.arc(handle, 0.018, 0.045, s * 0.028, 0.026, 0, TAU);
  }
}

function drawComb(pen: Pen, color: string) {
  pen.box(color, -0.12, -0.04, 0.24, 0.035, 0.01);
  for (let i = 0; i < 7; i++) pen.line(color, 0.015, [-0.105 + i * 0.035, -0.02], [-0.105 + i * 0.035, 0.04]);
}

/** The order of the places: 0, 2, 4 and 8 have a hood, 10 and 11 are stylists for the one before them */
const PLACES = [0, 1, 2, 3, 10, 4, 5, 6, 7, 8, 9, 11];

const SLOT = 0.56;
const FLOOR = 1.2;

// scheme-mode: semantic — bg tints the walls, foregrounds for hoods, capes and hair
export const hairSalonDryers: PatternGenerator = {
  name: 'hair-salon-dryers',
  displayName: 'Hair Salon Dryers',
  description:
    'Under the hoods everybody hears only themselves and tells everything: a poodle wants it straight, a lion only wants the tips cut, and one hairstyle has come out larger than the door, with the missing comb in it.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const salonSize = getParam(options, paramDefs, 'salonSize');
    const hairstyles = getParam(options, paramDefs, 'hairstyles');
    const customers = getParam(options, paramDefs, 'customers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.5, 92) * salonSize;
    const [slideX, slideY, first, hue, tone] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.012);

    const by = (level: number) => lerpColor(ink, pale, level);
    const paints = single ? [by(0.4), by(0.7), by(0.25)] : look.brights.map((color, i) => toned(look, color, 0.56 + [0, 0.12, -0.12][i % 3]));
    const wallHue = [350, 170, 40][Math.floor(tone * 3)];
    const wall = single ? by(night ? 0.16 : 0.84) : night ? lerpColor(near(look, wallHue, 0.26), bg, 0.35) : lerpColor(near(look, wallHue, 0.84), bg, 0.4);
    const wall2 = lerpColor(wall, night ? pale : single ? ink : near(look, wallHue, 0.6), night ? 0.07 : 0.14);
    const tiles = [night ? by(0.5) : lerpColor(pale, '#ffffff', single ? 0 : 0.3), single ? by(0.2) : near(look, 220, 0.24)];
    const steel = lerpColor(pale, single ? ink : near(look, 215, 0.5), 0.3);
    const glass = lerpColor(wall, single ? pale : near(look, 200, 0.82), night ? 0.3 : 0.6);
    const wood = single ? by(0.44) : near(look, 28, 0.46);
    const hairPool = single ? [by(0.1), by(0.55), by(0.92), by(0.35)] : [...look.hairs, near(look, 350, 0.62), near(look, 280, 0.5), near(look, 175, 0.56), lerpColor(pale, ink, 0.12), near(look, 12, 0.48)];
    /** The great works of the house are dyed, never the hair that somebody has by nature */
    const dyes = single ? [by(0.55), by(0.9), by(0.35)] : hairPool.slice(look.hairs.length);
    const pageColors = [...paints, pale];

    const offX = (slideX - 0.5) * SLOT;
    const offY = (slideY - 0.5) * FLOOR;
    const c0 = Math.floor((-halfX - offX) / SLOT) - 2;
    const c1 = Math.ceil((halfX - offX) / SLOT) + 2;
    for (let row = Math.floor((-halfY - offY) / FLOOR) - 1; offY + (row - 1) * FLOOR < halfY + 0.3; row++) {
      const y = offY + row * FLOOR;
      if (y < -halfY - 0.3) continue;
      // Wall, skirting, floor
      pen.flat(wall, -halfX - 0.1, y - FLOOR + 0.12, halfX * 2 + 0.2, FLOOR);
      for (let i = c0 * 4; i <= c1 * 4; i += 2) pen.flat(wall2, offX + i * SLOT * 0.25, y - FLOOR + 0.12, SLOT * 0.25, FLOOR);
      pen.flat(tiles[0], -halfX - 0.1, y - 0.1, halfX * 2 + 0.2, 0.24);
      for (let i = c0 * 4; i <= c1 * 4; i++) for (const k of [0, 1]) if (wrap(i + k, 2)) {
        const x = offX + (i * SLOT) / 4;
        const [a, b] = [y - 0.1 + k * 0.1, y - 0.1 + (k + 1) * 0.12];
        const slant = 0.05;
        pen.facet(tiles[1], [x + slant * (1 - k), a], [x + SLOT / 4 + slant * (1 - k), a], [x + SLOT / 4 - slant * k, b], [x - slant * k, b]);
      }
      pen.flat(wood, -halfX - 0.1, y - 0.15, halfX * 2 + 0.2, 0.055);
      // The ceiling of the floor below is a pelmet with scallops
      const pelmet = cycle(paints, row, hue);
      for (let i = c0 * 4; i <= c1 * 4; i++) {
        const x = offX + (i * SLOT) / 4;
        pen.box(wrap(i, 2) ? pelmet : pale, x, y - FLOOR + 0.1, SLOT / 4, 0.1, [0, 0, 0.06, 0.06]);
      }
      pen.box(wood, -halfX - 0.1, y - FLOOR + 0.075, halfX * 2 + 0.2, 0.04);

      interface Slot {
        x: number;
        col: number;
        kind: number;
        own: number[];
      }
      const slots: Slot[] = [];
      for (let col = c0; col <= c1; col++) slots.push({ x: offX + (col + 0.5) * SLOT, col, kind: PLACES[wrap(col + row * 5 + Math.floor(first * 12), 12)], own: rolls(cellAt(row, col), 14) });

      // Mirrors behind everybody who does not sit under a hood
      for (const { x, kind, col } of slots) if (kind === 1 || kind === 3 || kind === 7 || kind === 9) {
        const frame = distinct(wall, [cycle(paints, col + 1, hue), wood], 60);
        const arch = (w: number, h: number) => (c: Ctx) => c.roundRect(x - w, y - h, w * 2, h - 0.36, [w, w, 0.03, 0.03]);
        pen.form(frame, arch(0.27, 1.02));
        pen.form(glass, arch(0.235, 0.985), 0);
        pen.facet(lerpColor(glass, pale, 0.5), [x - 0.14, y - 0.42], [x - 0.02, y - 0.42], [x + 0.16, y - 0.86], [x + 0.04, y - 0.86]);
      }
      const styler = (x: number, col: number, held: (pen: Pen) => void, pose: Pose = WORK) => {
        const wear = wearOf(look, cellAt(row, col, 3), wall, paints);
        Object.assign(wear, { hat: 'none', legs: 'trousers', cloth: 0, trim: pale });
        actor(pen, wear, pose, x, y - 0.045, 0.9, false, {
          chest: (p) => {
            // An apron with a pocket
            p.box(distinct(wear.top, [cycle(paints, col, hue), pale, ink], 80), -0.055, 0.12, 0.12, 0.34, 0.03);
          },
          held: [held, null],
        });
      };
      const seated = (x: number, col: number, own: number[], animal?: Animal): Wear => {
        const person = wearOf(look, cellAt(row, col, 1), wall, paints);
        const wear: Wear = { ...person, hat: 'none', style: own[1] < 0.5 ? 0 : 7, hair: distinct(person.skin, [pick(hairPool, own[2]), ...hairPool], 80) };
        return animal ? furry(wear, animal) : wear;
      };
      const capeOf = (own: number[]): [Cloth, [string, string, string]] => [pick(CLOTHS, own[3]), clothColors(look, paints, own[4], own[5], own[6])];
      const talks: (() => void)[] = [];

      for (const { x, col, kind, own } of slots) {
        if (x < -halfX - 1 || x > halfX + 1) continue;
        // A chair is empty now and then
        const empty = own[0] > customers && kind !== 5;
        const seat = distinct(wall, [cycle(paints, col * 2 + row, hue), ...paints, wood], 60);
        const ribbon = (hair: string) => distinct(hair, [pick(paints, own[7]), ...paints, pale, ink], 90);
        const [cloth, colors] = capeOf(own);
        if (kind === 0 || kind === 2 || kind === 4 || kind === 8) {
          // Under the hood
          const shell = cycle(paints, col + row, hue);
          pen.line(deep(look, steel, 0.5), 0.05, [x + 0.24, y - 0.05], [x + 0.24, y - 0.92]);
          pen.line(steel, 0.03, [x + 0.24, y - 0.05], [x + 0.24, y - 0.92]);
          pen.stroke(steel, 0.03, (c) => {
            c.moveTo(x + 0.24, y - 0.92);
            c.quadraticCurveTo(x + 0.2, y - 0.98, x, y - 0.9);
          });
          for (const s of [-1, 0, 1]) pen.ball(ink, x + 0.24 + s * 0.09, y - 0.035, 0.022);
          pen.at(x, y - 0.04, 1, (p) => {
            drawChair(p, seat, steel);
            if (!empty) {
              const beast = kind === 2 || kind === 8 ? animalOf(look, pick(['cat', 'dog', 'sheep', 'bear', 'pig', 'mouse', 'goat'] as const, own[8]), own[9]) : undefined;
              const wear = seated(x, col, own, beast);
              if (!beast) p.at(0, HEAD_Y, HEAD, (q) => {
                for (const s of [-1, 1]) for (const k of [0, 1]) q.box(ribbon(wear.hair), s * 1.08 - 0.26, -0.12 + k * 0.52, 0.52, 0.42, 0.16);
              }, 0, false, 0.1);
              drawSitter(p, wear, cloth, colors, own[10] < 0.6 ? 'open' : 'laugh', own[11] < 0.7 ? distinct(colors[0], [pick(pageColors, own[12]), pale, ink], 80) : undefined);
            }
            p.at(0, empty ? HEAD_Y - 0.12 : HEAD_Y, HEAD * 1.12, (q) => drawHood(q, shell, steel), 0, false, 0.1);
          });
          if (!empty) talks.push(() => pen.at(x - 0.2, y - 0.86, 0.17, (p) => {
            // Everything is told, and it goes on and on
            const white = lerpColor(pale, '#ffffff', single ? 0 : 0.4);
            p.form(white, (c) => {
              c.moveTo(0.52, 0.75);
              c.quadraticCurveTo(0.16, 0.6, 0.12, 0.42);
              c.bezierCurveTo(-1.2, 0.6, -1.24, -0.72, -0.1, -0.68);
              c.bezierCurveTo(1.1, -0.7, 1.1, 0.42, 0.42, 0.44);
              c.quadraticCurveTo(0.38, 0.6, 0.52, 0.75);
            }, 0.07);
            const mark = distinct(white, [pick(paints, own[13]), ink], 110);
            const what = Math.floor(own[12] * 5);
            if (what === 0) p.form(mark, heartAt(0, -0.08, 0.38), 0);
            else if (what === 1) for (const k of [0, 1, 2]) p.curve(mark, 0.11, Array.from({ length: 8 }, (_, i): Dot => [-0.62 + i * 0.16, -0.38 + k * 0.26 + (i % 2) * 0.08]));
            else if (what === 2) for (const k of [-1, 0, 1]) p.disc(mark, k * 0.4 - 0.05, -0.1, 0.14);
            else if (what === 3) p.at(-0.02, -0.12, 0.42, (q) => animalHead(q, animalOf(look, 'cat', own[9]), 0, 'shut'), 0, false, 0.08);
            else p.stroke(mark, 0.1, (c) => {
              for (let i = 0; i <= 24; i++) c.lineTo(...polar(0.42 * (1 - i / 28), i * 0.55, -0.05, -0.1));
            });
          }, 0, false, 0.07));
        } else if (kind === 1 || kind === 7) {
          // Finished, and proud of it
          pen.at(x, y - 0.04, 1, (p) => {
            drawChair(p, seat, steel);
            if (empty) return;
            const wear = seated(x, col, own);
            wear.hair = distinct(wear.skin, [pick(dyes, own[2]), ...dyes], 80);
            const nth = Math.floor(own[8] * 13) + (kind === 7 ? 6 : 0);
            p.at(0, HEAD_Y, HEAD, (q) => (nth % 15 > 12 ? drawCurlers(q, wear.hair, ribbon(wear.hair), nth % 2 === 0) : STYLES[nth % 15](q, wear.hair, ribbon(wear.hair), hairstyles)), 0, false, 0.1);
            drawSitter(p, wear, cloth, colors, pick(['smile', 'shut', 'laugh'] as const, own[9]));
          });
        } else if (kind === 3) {
          // Only the tips, please

          pen.at(x, y - 0.04, 1, (p) => {
            drawChair(p, seat, steel);
            if (empty) return;
            const lion = animalOf(look, 'lion', own[9]);
            const wear = seated(x, col, own, lion);
            p.at(0, HEAD_Y, HEAD, (q) => {
              for (const [far, n, color] of [[1 + hairstyles * 1.12, 15, lion.mark], [0.95 + hairstyles * 0.7, 13, lerpColor(lion.mark, lion.coat, 0.4)]] as const) for (let i = 0; i < n; i++) q.poly(color, [polar(0.8, (i / n) * TAU - 0.3), polar(far, (i / n) * TAU), polar(0.8, (i / n) * TAU + 0.3)]);
            }, 0, false, 0.08);
            drawSitter(p, wear, cloth, colors, 'open');
            for (const [dx, dy] of [[0.2, -0.02], [0.27, 0.0], [0.23, -0.05]]) p.line(lion.mark, 0.014, [dx, dy], [dx + 0.03, dy - 0.02]);
          });
        } else if (kind === 9) {
          // Straight at last

          pen.at(x, y - 0.04, 1, (p) => {
            drawChair(p, seat, steel);
            if (empty) return;
            const poodle = animalOf(look, 'poodle', own[9]);
            const wear = seated(x, col, own, { ...poodle, kind: 'dog' });
            p.at(0, HEAD_Y, HEAD, (q) => {
              const long = 1.6 + hairstyles * 1.7;
              const sheet = (c: Ctx) => {
                c.moveTo(0, -1.25);
                c.bezierCurveTo(-1.5, -1.3, -1.55, 0, -1.7, long);
                c.lineTo(1.7, long);
                c.bezierCurveTo(1.55, 0, 1.5, -1.3, 0, -1.25);
              };
              q.form(poodle.mark, sheet);
              q.clip(sheet, () => {
                for (let i = -5; i <= 5; i++) q.curve(strand(q, poodle.mark), 0.06, [[i * 0.1, -1.2], [i * 0.27, 0], [i * 0.32, long]]);
              });
            }, 0, false, 0.1);
            drawSitter(p, wear, cloth, colors, 'shut');
            // One curl would not listen
            p.at(0, HEAD_Y, HEAD, (q) => {
              for (const s of [-1, 1]) q.limb(poodle.mark, [[s * 0.1, -1.02], [s * 0.86, -0.7], [s * 1.12, 0.3]], [0.18, 0.3, 0.24]);
              curl(q, poodle.mark, 0.06, -1.34, 0.36);
            }, 0, false, 0.1);
          });
        } else if (kind === 10) styler(x - 0.08, col, (p) => scissors(p, steel, cycle(paints, col, hue)));
        else if (kind === 11) styler(x - 0.06, col, (p) => {
          p.line(ink, 0.03, [0.03, 0.02], [-0.06, -0.02]);
          p.box(cycle(paints, col, hue), -0.2, -0.06, 0.15, 0.06, 0.02);
          for (let i = 0; i < 5; i++) p.line(ink, 0.012, [-0.19 + i * 0.03, 0], [-0.19 + i * 0.03, 0.03]);
        });
        else if (kind === 5) {
          // Larger than the door
          const dx = x + SLOT / 2;
          pen.box(wood, dx - 0.27, y - 0.96, 0.54, 0.87, 0.03);
          pen.flat(single ? by(night ? 0.3 : 0.6) : near(look, 205, night ? 0.4 : 0.7), dx - 0.22, y - 0.91, 0.44, 0.82);
          pen.flat(single ? by(0.4) : near(look, 130, 0.5), dx - 0.22, y - 0.34, 0.44, 0.25);
          const leaf = distinct(wall, [cycle(paints, col + 2, hue), wood], 60);
          pen.poly(leaf, [[dx + 0.24, y - 0.92], [dx + 0.4, y - 0.98], [dx + 0.4, y - 0.02], [dx + 0.24, y - 0.09]]);
          pen.ball(steel, dx + 0.36, y - 0.46, 0.018);
          const wear = seated(x, col, own);
          wear.style = 0;
          wear.hair = distinct(wear.skin, [pick(dyes, own[2]), ...dyes], 80);
          const [px, py, s] = [dx - 0.01, y + 0.01, 0.86];
          pen.at(px, py - s * 0.905, s * HEAD, (p) => {
            const r = 1.5 + hairstyles * 1.75;
            for (let i = 0; i < 15; i++) curl(p, wear.hair, ...polar(r * 0.86, (i / 15) * TAU, 0, -0.9), r * 0.27);
            p.disc(wear.hair, 0, -0.9, r * 0.9);
            for (const [cx, cy] of [[-0.55, -0.5], [0.5, -0.56], [0, -1.05], [-0.62, 0.12], [0.62, 0.1]]) curl(p, wear.hair, cx * r, cy * r - 0.4, r * 0.26);
            // There it is
            p.at(-r * 0.42, -0.9 - r * 0.28, 8, (q) => drawComb(q, ribbon(wear.hair)), -0.5);
          }, 0, false, 0.1);
          pen.at(px, py, s, (p) => drawPerson(p, wear, { ...STANCES.shrug, mood: 'open' }), 0, false, 0.016);
        } else {
          // A trolley with bottles stands beside the door
          const tx = x + 0.1;
          const body = cycle(paints, col, hue);
          for (const k of [0, 1]) {
            pen.box(body, tx - 0.13, y - 0.42 + k * 0.22, 0.3, 0.05, 0.02);
            const things = [0, 1, 2];
            for (const i of things) pen.box(distinct(wall, [cycle(paints, i + k * 2 + 1, hue), pale, ink], 60), tx - 0.1 + i * 0.085, y - 0.42 + k * 0.22 - [0.12, 0.09, 0.14][(i + k) % 3], 0.062, [0.12, 0.09, 0.14][(i + k) % 3], [0.025, 0.025, 0, 0]);
          }
          for (const s of [-0.11, 0.15]) {
            pen.line(steel, 0.02, [tx + s, y - 0.44], [tx + s, y - 0.06]);
            pen.ball(ink, tx + s, y - 0.045, 0.024);
          }
        }
      }
      for (const talk of talks) talk();
    }
    ctx.restore();
  },
};
