import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'balloonSize', label: 'Balloon Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'envelopePlans', label: 'Envelope Plans (plain to bold and odd)', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'baskets', label: 'Life in the Baskets', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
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

/** A form filled with cloth */
function clothForm(pen: Pen, trace: (ctx: Ctx) => void, kind: Cloth, colors: readonly [string, string, string], area: Area, size: number, rim = pen.rim, edge?: string) {
  pen.form(colors[0], trace, rim, edge);
  if (pen.pixel * size > 1.6) pen.clip(trace, () => drawCloth(pen, kind, colors, area, size));
}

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

// ── Envelopes. The middle is 0, a free balloon has a radius of 0.62, the mouth is at y = 0.62. ─────────

const COL = 1.02;

const ROW = 1.24;

/** The outline of a balloon that its neighbours press flat, clockwise from the top */
function squeezed(neighbours: readonly Dot[], gap: number): Dot[] {
  const points: Dot[] = [];
  for (let i = 0; i < 44; i++) {
    const angle = (i / 44) * TAU - Math.PI / 2;
    // From the round top down to a narrow mouth
    const low = Math.max(0, Math.sin(angle));
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const free = 0.62 - 0.05 * low + 0.05 * low ** 9;
    let far = free ** -14;
    for (const [nx, ny] of neighbours) {
      const long = Math.hypot(nx, ny);
      const along = (cos * nx + sin * ny) / long;
      if (along > 0.2) far += ((long / 2 - gap) / along) ** -14;
    }
    points.push([cos * far ** (-1 / 14), sin * far ** (-1 / 14)]);
  }
  return points;
}

/** Places on the skin of a balloon: `u` runs around it from -1 to 1, `v` from the top (0) to the mouth (1) */
function skinOf(points: readonly Dot[]): (u: number, v: number) => Dot {
  const top = points[0][1];
  const low = points[22][1];
  const side = (y: number, right: boolean) => {
    const list = right ? points.slice(0, 23) : [points[0], ...points.slice(22).reverse()];
    for (let i = 1; i < list.length; i++) if (list[i][1] >= y) return mix(list[i - 1][0], list[i][0], (y - list[i - 1][1]) / (list[i][1] - list[i - 1][1] || 1));
    return 0;
  };
  const rows = Array.from({ length: 13 }, (_, i) => {
    const y = mix(top, low, i / 12);
    return [side(y, false), side(y, true), y] as const;
  });
  return (u, v) => {
    const at = Math.max(0, Math.min(11.999, v * 12));
    const [a, b] = [rows[Math.floor(at)], rows[Math.floor(at) + 1]];
    const t = at - Math.floor(at);
    const [left, right] = [mix(a[0], b[0], t), mix(a[1], b[1], t)];
    // The seams run together at the crown
    return [mix(left, right, 0.5 + 0.5 * Math.sin((u * Math.PI) / 2)), mix(a[2], b[2], t)];
  };
}

/** Which of the colours a field of the skin gets: gore 0 to 9, band 0 to 7 */
const PLANS: readonly ((g: number, b: number) => number)[] = [
  (g) => g % 2,
  (g) => g % 3,
  (g, b) => (b === 3 || b === 4 ? 2 : g % 2),
  (g, b) => (g + b) % 2,
  (g, b) => (b + Math.abs(g - 4.5) + 0.5) % 3 | 0,
  (_, b) => b % 2,
  (g, b) => (b < 2 ? 1 : b === 3 ? 2 : b > 5 ? 1 : (g + b) % 2 && b === 4 ? 2 : 0),
  (g, b) => (g + b) % 4 >> 1,
  (g, b) => (b % 3 === 0 ? 1 + (g % 2) : 0),
  (g, b) => ((g >> 1) + (b >> 1)) % 2,
  (g, b) => (b === 2 || b === 5 ? 1 : b === 3 || b === 4 ? (g % 2) + 1 : 0),
  (g, b) => (b > 4 - ((g % 4) + 1) / 2 ? 1 : 0),
];

type Badge = 'none' | 'sun' | 'heart' | 'star' | 'eyes' | 'dots' | 'moon' | 'waves' | 'bird' | 'flower';
const BADGES: readonly Badge[] = ['sun', 'none', 'heart', 'none', 'star', 'dots', 'none', 'eyes', 'flower', 'none', 'moon', 'waves', 'none', 'bird'];

function drawBadge(pen: Pen, badge: Badge, base: string, mark: string) {
  const { look } = pen;
  if (badge === 'sun') {
    pen.form(mark, starAt(0, -0.06, 0.4, 14, 0.7), 0.014);
    pen.ball(base, 0, -0.06, 0.22, 0.22, 0, 0.014);
    for (const s of [-1, 1]) pen.arc(distinct(base, [look.ink, look.pale]), 0.018, s * 0.08, -0.08, 0.04, Math.PI, TAU);
    pen.arc(distinct(base, [look.ink, look.pale]), 0.018, 0, -0.06, 0.09, 0.4, Math.PI - 0.4);
  } else if (badge === 'heart') pen.form(mark, heartAt(0, -0.02, 0.26), 0.014);
  else if (badge === 'star') pen.form(mark, starAt(0, -0.04, 0.36), 0.014);
  else if (badge === 'eyes') {
    for (const s of [-1, 1]) {
      pen.ball(look.pale, s * 0.16, -0.12, 0.12, 0.15, 0, 0.014);
      pen.disc(look.ink, s * 0.16 + 0.03, -0.09, 0.055, 0.07);
    }
    pen.form(look.ink, (c) => {
      c.moveTo(-0.22, 0.14);
      c.quadraticCurveTo(0, 0.2, 0.22, 0.14);
      c.quadraticCurveTo(0, 0.42, -0.22, 0.14);
    }, 0);
  } else if (badge === 'dots') for (const [x, y, r] of [[0, -0.32, 0.11], [-0.26, -0.12, 0.12], [0.26, -0.12, 0.12], [0, 0.04, 0.13], [-0.24, 0.24, 0.09], [0.24, 0.24, 0.09]]) pen.ball(mark, x, y, r, r, 0, 0.012);
  else if (badge === 'moon') pen.form(mark, (c) => {
    c.arc(0, -0.06, 0.32, 0.5, 4.9);
    c.quadraticCurveTo(-0.14, -0.02, 0.28, 0.09);
    c.closePath();
  }, 0.014);
  else if (badge === 'waves') for (const y of [-0.26, -0.04, 0.18]) pen.curve(mark, 0.075, Array.from({ length: 11 }, (_, i): Dot => [-0.7 + i * 0.14, y + (i % 2 ? 0.045 : -0.045)]));
  else if (badge === 'bird') pen.blob(mark, [[-0.4, -0.2], [-0.16, -0.24], [0, -0.04], [0.16, -0.24], [0.4, -0.2], [0.2, 0.02], [0.02, 0.2], [-0.2, 0.02]], 0.014);
  else if (badge === 'flower') {
    for (let i = 0; i < 7; i++) pen.ball(mark, ...polar(0.22, (i / 7) * TAU, 0, -0.06), 0.13, 0.13, 0, 0.014);
    pen.ball(base, 0, -0.06, 0.13, 0.13, 0, 0.014);
  }
}

type Skin = readonly [string, string, string];

function drawEnvelope(pen: Pen, points: readonly Dot[], colors: Skin, plan: number, badge: Badge) {
  const { look, ctx, pixel } = pen;
  const outline = (c: Ctx) => traceSmooth(c, points);
  pen.poly(deep(look, colors[1], 0.3), [[-0.11, 0.55], [0.11, 0.55], [0.08, 0.66], [-0.08, 0.66]]);
  pen.form(colors[0], outline, 0.024);
  const at = skinOf(points);
  const gores = 10;
  pen.clip(outline, () => {
    for (const k of [1, 2] as const) {
      ctx.beginPath();
      for (let g = 0; g < gores; g++) for (let b = 0; b < 8; b++) {
        if (PLANS[plan](g, b) !== k) continue;
        // Runs of one colour are one field
        const from = b;
        while (b < 7 && PLANS[plan](g, b + 1) === k) b++;
        const [u0, u1] = [(g / gores) * 2 - 1.002, ((g + 1) / gores) * 2 - 0.998];
        ctx.moveTo(...at(u0, from / 8));
        for (let v = from; v <= b; v++) ctx.lineTo(...at(u1, v / 8));
        ctx.lineTo(...at(u1, (b + 1) / 8));
        for (let v = b + 1; v >= from; v--) ctx.lineTo(...at(u0, v / 8));
        ctx.closePath();
      }
      ctx.fillStyle = colors[k];
      ctx.fill();
    }
    if (pixel > 60) for (let g = 1; g < gores; g++) pen.curve(withAlpha(look.ink, 0.28), 0.006, [0, 2, 4, 6, 8].map((b) => at((g / gores) * 2 - 1, b / 8)));
    if (badge !== 'none') drawBadge(pen, badge, colors[0], distinct(colors[0], [colors[2], look.pale, look.ink], 90));
    // The round side away from the sun
    pen.form(withAlpha(look.ink, 0.2), (c) => {
      c.rect(-1, -1, 2, 2);
      c.ellipse(-0.12, -0.1, 0.56, 0.66, 0.2, TAU, 0, true);
    }, 0);
    pen.disc(withAlpha(look.pale, 0.5), -0.28, -0.34, 0.05, 0.13, 0.7);
  });
}

// ── Balloons of another kind ─────────

const ODD = ['shoe', 'fish', 'teapot', 'cat', 'cake', 'cactus'] as const;

type Odd = (typeof ODD)[number];

function drawOdd(pen: Pen, odd: Odd, [a, b, c0]: Skin) {
  const { look } = pen;
  const rim = 0.024;
  const line = distinct(a, [look.ink, look.pale], 90);
  pen.poly(deep(look, b, 0.3), [[-0.11, 0.5], [0.11, 0.5], [0.08, 0.66], [-0.08, 0.66]]);
  if (odd === 'shoe') {
    const shoe = (c: Ctx) => {
      c.moveTo(-0.42, -0.5);
      c.bezierCurveTo(-0.3, -0.62, 0, -0.6, 0.08, -0.5);
      c.bezierCurveTo(0.06, -0.2, 0.14, -0.12, 0.3, -0.05);
      c.bezierCurveTo(0.54, 0.04, 0.54, 0.24, 0.5, 0.38);
      c.lineTo(-0.44, 0.38);
      c.bezierCurveTo(-0.5, 0.1, -0.36, -0.1, -0.42, -0.5);
    };
    pen.box(b, -0.48, 0.32, 1.02, 0.2, 0.09, rim);
    pen.form(a, shoe, rim);
    pen.clip(shoe, () => {
      pen.disc(b, 0.5, 0.36, 0.24, 0.3);
      pen.disc(b, -0.5, 0.3, 0.2, 0.3);
      pen.flat(c0, -0.6, -0.7, 0.9, 0.2);
    });
    for (let i = 0; i < 4; i++) pen.line(look.pale, 0.034, [-0.1 + i * 0.06, -0.36 + i * 0.1], [0.1 + i * 0.055, -0.4 + i * 0.1]);
    for (const s of [-1, 1]) pen.blob(look.pale, [[0.05, -0.42], [0.05 + s * 0.2, -0.54], [0.05 + s * 0.22, -0.34]], 0.016);
  } else if (odd === 'fish') {
    pen.blob(b, [[-0.3, -0.02], [-0.62, -0.36], [-0.54, 0], [-0.62, 0.34]], rim);
    pen.poly(b, [[-0.14, -0.34], [0.06, -0.62], [0.24, -0.34]], rim);
    const body: Dot[] = [[-0.38, 0], [-0.1, -0.4], [0.28, -0.4], [0.56, -0.06], [0.34, 0.36], [-0.06, 0.46]];
    pen.blob(a, body, rim);
    pen.clip((c) => traceSmooth(c, body), () => {
      drawCloth(pen, 'scales', [a, b, c0], [-0.4, -0.5, 0.16, 0.5], 0.17);
      pen.disc(a, 0.42, 0, 0.32, 0.5);
      pen.arc(line, 0.02, 0.56, 0, 0.42, Math.PI * 0.72, Math.PI * 1.28);
    });
    pen.ball(look.pale, 0.34, -0.12, 0.09, 0.1, 0, 0.016);
    pen.disc(look.ink, 0.36, -0.11, 0.045, 0.055);
    pen.ball(c0, 0.54, 0.05, 0.07, 0.1, 0, 0.016);
    pen.disc(look.ink, 0.56, 0.05, 0.03, 0.05);
  } else if (odd === 'teapot') {
    pen.stroke(deep(look, a, 0.72), 0.12, (c) => c.arc(-0.36, 0, 0.2, 1.2, 5));
    pen.stroke(b, 0.08, (c) => c.arc(-0.36, 0, 0.2, 1.2, 5));
    pen.limb(a, [[0.26, 0.2], [0.44, 0.06], [0.48, -0.16], [0.6, -0.24]], [0.12, 0.08, 0.06, 0.05], rim);
    pen.ball(a, -0.02, 0.1, 0.43, 0.42, 0, rim);
    pen.clip((c) => c.ellipse(-0.02, 0.1, 0.42, 0.41, 0, 0, TAU), () => drawCloth(pen, 'flowers', [a, b, c0], [-0.5, -0.4, 0.5, 0.6], 0.24));
    pen.form(b, (c) => {
      c.arc(-0.02, -0.26, 0.24, Math.PI, 0);
      c.closePath();
    }, rim);
    pen.ball(c0, -0.02, -0.54, 0.07, 0.07, 0, rim);
  } else if (odd === 'cat') pen.at(0, 0.02, 0.5, (p) => animalHead(p, { kind: 'cat', coat: a, mark: b, belly: look.pale }, 0, 'shut'), 0, false, 0.05);
  else if (odd === 'cake') {
    pen.poly(b, [[-0.36, 0.04], [0.36, 0.04], [0.24, 0.52], [-0.24, 0.52]], rim);
    for (const x of [-0.22, -0.08, 0.06, 0.2]) pen.line(deep(look, b, 0.35), 0.024, [x, 0.12], [x * 0.7, 0.48]);
    pen.blob(a, [[-0.46, 0.06], [-0.4, -0.18], [-0.2, -0.3], [0, -0.48], [0.2, -0.3], [0.4, -0.18], [0.46, 0.06], [0.22, 0.12], [0, 0.06], [-0.22, 0.12]], rim);
    pen.curve(deep(look, a, 0.2), 0.03, [[-0.3, -0.1], [0, -0.04], [0.3, -0.16]]);
    for (const [x, y, t] of [[-0.24, -0.04, 0.4], [0.1, -0.14, 1.4], [0.3, -0.02, 0.8], [-0.08, -0.28, 2]]) pen.line(c0, 0.034, [x, y], polar(0.08, t, x, y));
    pen.ball(near(look, 355, 0.46), 0, -0.5, 0.1, 0.1, 0, rim);
  } else {
    const green = near(look, 130, 0.48);
    pen.limb(green, [[-0.1, 0.18], [-0.36, 0.14], [-0.38, -0.14]], [0.1, 0.11, 0.1], rim);
    pen.limb(green, [[0.1, 0.04], [0.38, 0.02], [0.4, -0.26]], [0.1, 0.11, 0.1], rim);
    pen.limb(green, [[0, 0.46], [0, 0], [0, -0.38]], [0.19, 0.22, 0.19], rim);
    for (const x of [-0.1, 0, 0.1]) pen.line(deep(look, green, 0.4), 0.018, [x, -0.44], [x, 0.5]);
    for (let i = 0; i < 6; i++) pen.ball(a, ...polar(0.09, (i / 6) * TAU, 0.02, -0.56), 0.055, 0.055, 0, 0.014);
    pen.disc(c0, 0.02, -0.56, 0.05);
  }
}

// ── Baskets. The rim of the basket is y = 0, people stand in it up to the waist. ─────────

const HALF = 0.19;

function drawBasket(pen: Pen, wicker: string, sash: string, plain: boolean) {
  const { look } = pen;
  const form = (c: Ctx) => {
    c.moveTo(-HALF, 0);
    c.lineTo(HALF, 0);
    c.lineTo(HALF * 0.84, 0.2);
    c.quadraticCurveTo(0, 0.24, -HALF * 0.84, 0.2);
    c.closePath();
  };
  pen.form(wicker, form, 0.018);
  if (!plain) pen.clip(form, () => {
    for (let j = 0; j < 4; j++) for (let i = -4; i < 5; i++) if ((i + j) % 2) pen.flat(deep(look, wicker, 0.28), i * 0.05 - 0.025, 0.03 + j * 0.05, 0.05, 0.05, 0.012);
  });
  pen.box(sash, -HALF - 0.02, -0.02, HALF * 2 + 0.04, 0.055, 0.025, 0.018);
}

/** From the waist up. The hands are places over the rim */
const rider = (hands: readonly [Dot, Dot], face: -1 | 0 | 1, mood: Mood, arms?: readonly [number, number]): Pose => ({ hip: [0, 0.06], neck: [0, -0.26], hands, feet: [[-0.07, 0.5], [0.07, 0.5]], face, mood, arms });

const FOLK: readonly AnimalKind[] = ['cat', 'dog', 'bear', 'rabbit', 'pig', 'lion', 'frog', 'fox', 'penguin', 'mouse'];

/** A round cake with cream and a cherry on a plate */
function drawCake(pen: Pen, color: string) {
  const { look } = pen;
  pen.ball(look.pale, 0, 0.02, 0.13, 0.026, 0, 0.012);
  pen.box(color, -0.095, -0.1, 0.19, 0.115, 0.02, 0.012);
  pen.blob(look.pale, [[-0.1, -0.1], [0, -0.125], [0.1, -0.1], [0.095, -0.05], [0.05, -0.07], [0.015, -0.035], [-0.03, -0.07], [-0.075, -0.04]], 0.01);
  pen.ball(near(look, 355, 0.45), 0, -0.14, 0.028, 0.028, 0, 0.01);
}

// scheme-mode: semantic — bg tints the sky, foregrounds for the envelopes and clothes
export const hotAirBalloonCrush: PatternGenerator = {
  name: 'hot-air-balloon-crush',
  displayName: 'Hot-Air Balloon Crush',
  description:
    'Today everybody has gone up, and there is a traffic jam in the sky: baskets exchange cake, a bird asks to be let through, two balloons are in love, one is a shoe, and the last one is still being ironed.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const balloonSize = getParam(options, paramDefs, 'balloonSize');
    const envelopePlans = getParam(options, paramDefs, 'envelopePlans');
    const baskets = getParam(options, paramDefs, 'baskets');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.36, 62) * balloonSize;
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.014);
    const colors = single ? [0.3, 0.52, 0.74].map((level) => toned(look, look.brights[0], level)) : look.brights.map((color, i) => toned(look, color, 0.58 + [0, 0.1, -0.1][i % 3]));
    const sky = single ? lerpColor(ink, pale, night ? 0.12 : 0.84) : night ? lerpColor(near(look, 225, 0.2), bg, 0.4) : lerpColor(near(look, 205, 0.78), bg, 0.25);
    const cloud = lerpColor(sky, pale, night ? 0.24 : 0.75);
    const wicker = near(look, 34, 0.56);
    const rope = lerpColor(ink, near(look, 28, 0.4), night ? 0.8 : 0.35);

    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [offX, offY] = [(slideX - 0.5) * COL, (slideY - 0.5) * ROW];
    const place = (row: number, col: number): Dot => {
      const [jx, jy] = rolls(cellAt(row, col, 1), 2);
      return [offX + (col + wrap(row, 2) / 2) * COL + (jx - 0.5) * 0.14, offY + row * ROW + (jy - 0.5) * 0.14];
    };
    interface Balloon {
      x: number;
      y: number;
      row: number;
      col: number;
      own: number[];
      story: number;
      skin: Skin;
    }
    const crowd: Balloon[] = [];
    for (let row = Math.floor((-halfY - offY - 1.1) / ROW); row * ROW + offY - 0.8 < halfY; row++) for (let col = Math.floor((-halfX - offX - 1.2) / COL); col * COL + offX - 0.7 < halfX; col++) {
      const own = rolls(cellAt(row, col), 12);
      const [x, y] = place(row, col);
      const serial = col + row * 3 + Math.floor(first * 9);
      const base = cycle(colors, col + row * 2, hue);
      const second = distinct(base, [...colors.slice(Math.floor(own[0] * colors.length)), ...colors, pale, ink], 100);
      const third = distinct(second, [own[1] < 0.5 ? pale : pick(colors, own[2]), pale, ink].filter((color) => color !== base), 80);
      crowd.push({ x, y, row, col, own, story: wrap(serial, 9), skin: own[3] < 0.55 ? [base, second, third] : [base, pale === second ? ink : pale, second] });
    }

    for (const { x, y, own } of crowd) for (const [dx, dy, s] of [[-0.5, 0.42, 0.2], [0.02, 0.86, 0.26], [0.4, 0.7, 0.16]]) pen.blob(cloud, [[x + dx - s * 1.3, y + dy + s * 0.4], [x + dx - s, y + dy - s * 0.3], [x + dx + own[4] * 0.1, y + dy - s * 0.8], [x + dx + s, y + dy - s * 0.2], [x + dx + s * 1.4, y + dy + s * 0.4]], 0);

    for (const { x, y, row, col, own, story, skin } of crowd) pen.at(x, y, 1, (p) => {
      // The last one lies on the board, see below
      if (story === 6) return;
      if (p.pixel * 1 > 0 && (story === 0 || story === 7) && own[5] < envelopePlans + 0.05) {
        drawOdd(p, story === 0 ? 'shoe' : pick(ODD.slice(1), own[6]), skin);
        return;
      }
      const odd = wrap(row, 2);
      const around = [[row, col - 1], [row, col + 1], [row - 1, col - 1 + odd], [row - 1, col + odd], [row + 1, col - 1 + odd], [row + 1, col + odd]].map(([r, c]): Dot => {
        const [nx, ny] = place(r, c);
        return [nx - x, ny - y];
      });
      const lover = story === 4 || story === 5;
      const bold = !lover && own[7] < envelopePlans;
      drawEnvelope(p, squeezed(around, 0.012), lover ? [skin[0], light(look, skin[0], 0.22), skin[2]] : skin, bold ? Math.floor(own[8] * PLANS.length) : 0, lover || !bold ? 'none' : pick(BADGES, own[9]));
      if (lover) {
        const s = story === 4 ? 1 : -1;
        // Eyes shut, cheek to cheek
        const line = distinct(skin[0], [ink, pale], 90);
        for (const k of [-0.02, 0.29]) {
          p.arc(line, 0.034, s * k, -0.14, 0.085, 0.1, Math.PI - 0.1);
          for (const t of [0.5, 1.57, 2.64]) p.line(line, 0.02, polar(0.09, t, s * k, -0.14), polar(0.135, t, s * k, -0.14));
          p.disc(distinct(skin[0], [near(look, 352, 0.68), near(look, 352, 0.5)], 40), s * (k - 0.03), 0.09, 0.075, 0.05);
        }
        p.limb(distinct(skin[0], [near(look, 355, 0.44), near(look, 355, 0.7)], 60), [[s * 0.33, 0.09], [s * 0.45, 0.08]], [0.03, 0.055], 0.016);
      }
    });

    for (const { x, y, row, col, own, story, skin } of crowd) {
      const cloths = [...colors.slice(Math.floor(own[10] * colors.length)), ...colors];
      const sash = distinct(wicker, [cloths[1 % cloths.length], cloths[0], pale, ink], 80);
      const someone = (k: number): Wear => {
        const roll = cellAt(row, col, 20 + k);
        const wear = { ...wearOf(look, roll, skin[0], colors), sleeve: 0.9 };
        const [kind, beastly, coat] = rolls(roll, 3);
        wear.hat = pick(['none', 'cap', 'scarf', 'bobble', 'none', 'top', 'bow'] as const, own[11] * 0.5 + coat * 0.5);
        return beastly < 0.45 ? furry(wear, animalOf(look, pick(FOLK, kind), coat)) : wear;
      };
      if (story === 6) {
        // Still being ironed, on a cloud
        pen.at(x, y + 0.16, 1, (p) => {
          p.blob(cloud, [[-0.62, 0.34], [-0.5, 0.18], [-0.2, 0.2], [0.1, 0.14], [0.44, 0.18], [0.6, 0.34], [0.3, 0.5], [-0.3, 0.5]], 0.016);
          p.at(-0.4, 0.3, 0.82, (q) => {
            q.at(0, -0.2, 1, (r) => drawBasket(r, wicker, sash, unit < 70));
          });
          p.at(0.04, 0.4, 0.92, (q) => drawPerson(q, someone(0), { hip: [-0.02, -0.46], neck: [0, -0.8], hands: [[-0.16, -0.6], [0.24, -0.62]], feet: [[-0.07, 0], [0.07, 0]], face: 1, mood: 'puff' }), 0, false, 0.02);
          for (const [a, b] of [[-0.2, 0.3], [0.3, -0.16]]) p.line(rope, 0.035, [a, 0.4], [b, -0.06]);
          p.box(lerpColor(pale, near(look, 210, 0.7), 0.3), -0.3, -0.11, 0.78, 0.06, 0.03);
          const hanging: Dot[] = [[-0.3, -0.14], [0.1, -0.18], [0.46, -0.15], [0.5, 0], [0.42, 0.2], [0.28, 0.1], [0.14, 0.24], [0, 0.12], [-0.14, 0.22], [-0.3, 0.06]];
          clothForm(p, (c) => traceSmooth(c, hanging), pick(CLOTHS, own[8]), skin, [-0.5, -0.4, 0.7, 0.4], 0.14, 0.018);
          p.at(0.27, -0.19, 1, (h) => {
            h.form(near(look, 215, 0.4), (c) => {
              c.moveTo(-0.1, 0.09);
              c.lineTo(-0.08, 0.02);
              c.quadraticCurveTo(0.08, 0, 0.16, 0.09);
              c.closePath();
            }, 0.014);
            h.stroke(ink, 0.024, (c) => c.arc(0, 0.02, 0.05, Math.PI, TAU));
            for (const k of [0, 1]) h.curve(pale, 0.022, [[0.17 + k * 0.05, 0.02], [0.2 + k * 0.05, -0.04], [0.17 + k * 0.05, -0.09], [0.21 + k * 0.05, -0.15]]);
          });
        });
        continue;
      }
      pen.at(x, y + 0.86, 1, (p) => {
        for (const s of [-1, 1]) {
          p.line(rope, 0.018, [s * HALF * 0.96, 0], [s * 0.1, -0.24]);
          p.line(rope, 0.014, [s * HALF * 0.4, 0], [s * 0.04, -0.22]);
        }
        const size = 0.62;
        const go = (k: number, at: number, pose: Pose, extra?: Extras) => {
          if (k > 0 && own[k + 4] > baskets) return;
          p.at(at, 0.03, size, (q) => drawPerson(q, someone(k), pose, { legless: true, ...extra }), 0, false, 0.024);
        };
        const cake = distinct(sky, [near(look, 24, 0.42), near(look, 350, 0.6)], 60);
        const active = own[4] < baskets;
        if (story === 1 && active) {
          // Cake for the neighbours, on a long shovel
          go(0, -0.02, rider([[0.16, -0.12], [0.28, -0.16]], 1, 'laugh'), {
            held: [null, (h) => {
              h.line(near(look, 30, 0.42), 0.036, [-0.16, 0.05], [0.5, -0.14]);
              h.at(0.62, -0.2, 1.35, (q) => drawCake(q, cake));
            }],
          });
        } else if (story === 2 && active) go(0, -0.02, rider([[-0.36, -0.24], [-0.1, -0.44]], -1, 'open', [1, 1]));
        else if (story === 8) go(0, 0, rider([[0.16, -0.32], [0.26, -0.34]], 1, 'smile'), {
          held: [null, (h) => {
            h.limb(near(look, 42, 0.6), [[-0.12, 0.02], [0.24, -0.06]], [0.028, 0.052], 0.016);
            h.disc(lerpColor(near(look, 200, 0.7), pale, 0.4), 0.26, -0.065, 0.02, 0.048, -0.2);
          }],
        });
        else if (story === 4 || story === 5) {
          go(0, story === 4 ? -0.07 : 0.07, rider([[-0.18, 0], [0.18, 0]], story === 4 ? 1 : -1, 'shut'));
          go(1, story === 4 ? 0.09 : -0.09, rider([[-0.16, 0], [0.2, -0.34]], 0, 'laugh', [1, 1]));
        } else {
          go(1, own[6] < 0.5 ? -0.085 : 0.085, rider([[-0.2, own[7] < 0.5 ? -0.5 : 0], [0.16, 0]], own[6] < 0.5 ? -1 : 1, 'open', [-1, -1]));
          go(0, own[6] < 0.5 ? 0.08 : -0.08, rider([[-0.17, 0], [0.24, own[8] < 0.6 ? -0.5 : 0]], 0, 'laugh', [1, 1]));
        }
        drawBasket(p, wicker, sash, unit < 70);
        for (const s of [-1, 1]) p.ball(pale, s * (HALF + 0.03), 0.1, 0.04, 0.062, 0, 0.012);
      });
      const bird: Plumage = { body: distinct(sky, [near(look, 48, 0.8), near(look, 10, 0.5)], 60), wing: near(look, 20, 0.5), belly: pale, beak: near(look, 32, 0.6) };
      if (story === 3 && own[9] < baskets) {
        // It has been waiting for a while
        pen.at(x + 0.46, y + 0.86, 1, (p) => {
          p.at(0, 0, 0.32, (q) => drawBird(q, bird, -0.9, true, false), -0.12, false, 0.05);
          p.form(pale, (c) => {
            c.ellipse(0.3, -0.42, 0.19, 0.14, 0, 0, TAU);
          }, 0.016);
          p.poly(pale, [[0.2, -0.33], [0.29, -0.29], [0.2, -0.22]], 0.016);
          p.disc(pale, 0.29, -0.4, 0.16, 0.11);
          p.poly(near(look, 4, 0.46), [[0.17, -0.45], [0.3, -0.45], [0.3, -0.51], [0.42, -0.42], [0.3, -0.33], [0.3, -0.39], [0.17, -0.39]], 0.01);
        });
      } else if (story !== 2 && own[3] < 0.3 && own[9] < baskets) pen.at(x - 0.5, y + 0.82, 0.2, (q) => drawBird(q, { ...bird, body: cloths[0] }, -0.5, false, false), 0, own[2] < 0.5, 0.06);
      if (story === 4) for (const [hx, hy, r, t] of [[0.5, -0.26, 0.1, -0.1], [0.34, -0.38, 0.065, 0.2], [0.68, -0.4, 0.055, -0.2]]) pen.at(x + hx, y + hy, 1, (p) => p.form(near(look, 350, 0.5), heartAt(0, 0, r), 0.014, pale), t);
    }
    ctx.restore();
  },
};
