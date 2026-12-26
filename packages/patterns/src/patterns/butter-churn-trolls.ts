import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'trollSize', label: 'Troll Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'churnKinds', label: 'Churn Kinds', min: 0.2, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'butterForms', label: 'Butter Forms', min: 0.15, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Butter. Each piece stands on y = 0 and is about one unit wide. ─────────

interface Fat {
  butter: string;
  side: string;
  shine: string;
}

type Form = (pen: Pen, fat: Fat) => void;

const thickForm = (trace: (dy: number) => (c: Ctx) => void): Form => (pen, { butter, side }) => {
  pen.form(side, trace(0.1));
  pen.form(butter, trace(0));
};

const BUTTERS: readonly Form[] = [
  // A pound with a pressed flower
  (pen, { butter, side, shine }) => {
    pen.poly(butter, [[-0.5, -0.5], [-0.36, -0.66], [0.62, -0.66], [0.48, -0.5]]);
    pen.poly(side, [[0.48, -0.5], [0.62, -0.66], [0.62, -0.16], [0.48, 0]]);
    pen.box(butter, -0.5, -0.5, 0.98, 0.5, 0.03);
    for (let i = 0; i < 6; i++) pen.disc(side, ...polar(0.13, (i / 6) * TAU, 0, -0.25), 0.075);
    pen.disc(shine, 0, -0.25, 0.06);
  },
  // A flower
  thickForm((dy) => (c) => {
    for (let i = 0; i <= 48; i++) c.lineTo(...polar(0.42 + 0.1 * Math.cos((i / 48) * TAU * 6), (i / 48) * TAU, 0, -0.52 + dy));
    c.closePath();
  }),
  thickForm((dy) => heartAt(0, -0.42 + dy, 0.42)),
  thickForm((dy) => starAt(0, -0.46 + dy, 0.56, 6, 0.62)),
  // A cow
  (pen, fat) => {
    const { butter, side } = fat;
    for (const x of [-0.34, -0.14, 0.16, 0.34]) pen.box(side, x - 0.055, -0.26, 0.11, 0.26, 0.03);
    pen.blob(butter, [[-0.46, -0.6], [0, -0.66], [0.3, -0.62], [0.44, -0.82], [0.64, -0.76], [0.74, -0.5], [0.56, -0.44], [0.42, -0.24], [-0.4, -0.2]]);
    for (const x of [0.4, 0.58]) pen.limb(butter, [[x, -0.78], [x + 0.02, -0.96]], [0.05, 0.02]);
    pen.disc(side, -0.16, -0.46, 0.13, 0.09);
    pen.disc(pen.look.ink, 0.54, -0.64, 0.032);
  },
  // A hen
  (pen, { butter, side }) => {
    pen.blob(butter, [[-0.56, -0.62], [-0.3, -0.5], [0.1, -0.5], [0.2, -0.86], [0.42, -0.86], [0.5, -0.5], [0.3, -0.06], [-0.26, -0.04], [-0.5, -0.3]]);
    pen.blob(side, [[-0.26, -0.38], [0.1, -0.36], [-0.02, -0.16], [-0.24, -0.2]], 0.02);
    pen.poly(side, [[0.46, -0.8], [0.64, -0.7], [0.46, -0.66]]);
    for (const x of [0.22, 0.32, 0.42]) pen.ball(side, x, -0.92, 0.06, 0.06, 0, 0.02);
    pen.disc(pen.look.ink, 0.36, -0.76, 0.03);
  },
  // A tower from a deep mould
  (pen, { butter, side }) => {
    for (const [i, w] of [0.44, 0.33, 0.2].entries()) {
      pen.box(i % 2 ? side : butter, -w, -0.3 - i * 0.28, w * 2, 0.3, 0.08);
      for (let k = -1; k < 2; k++) pen.line(i % 2 ? butter : side, 0.045, [k * w * 0.55, -0.24 - i * 0.28], [k * w * 0.55, -0.08 - i * 0.28]);
    }
  },
  // A fish
  (pen, { butter, side }) => {
    pen.poly(side, [[-0.24, -0.34], [-0.6, -0.62], [-0.6, -0.06]]);
    pen.ball(butter, 0.08, -0.34, 0.46, 0.27);
    for (const x of [-0.14, 0.04]) pen.arc(side, 0.04, x, -0.34, 0.14, -1.1, 1.1);
    pen.disc(pen.look.ink, 0.36, -0.4, 0.035);
  },
];

// ── Trolls stand on y = 0 and are about one unit tall. ─────────

interface Troll {
  skin: string;
  hair: string;
  cloth: string;
  trim: string;
  butter: string;
  nose: number;
}

type Cheer = 'happy' | 'puff' | 'sleep' | 'sing' | 'deaf';

function drawTroll(pen: Pen, { skin, hair, cloth, trim, butter, nose }: Troll, hands: readonly [Dot, Dot], cheer: Cheer, side: 1 | -1 = 1, feet: readonly [Dot, Dot] = [[-0.13, 0], [0.13, 0]]) {
  const { look } = pen;
  const ink = distinct(skin, [look.ink, look.pale], 90);
  const rosy = lerpColor(skin, near(look, 5, 0.5), look.single ? 0.2 : 0.42);
  // A tail with a tuft
  pen.limb(skin, [[-side * 0.14, -0.14], [-side * 0.38, -0.06], [-side * 0.46, -0.24], [-side * 0.4, -0.36]], [0.036, 0.026, 0.02, 0.016]);
  pen.blob(hair, [[-side * 0.4, -0.32], [-side * 0.5, -0.4], [-side * 0.4, -0.54], [-side * 0.33, -0.42]]);
  for (const [i, [fx, fy]] of feet.entries()) {
    const s = i ? 1 : -1;
    pen.limb(cloth, [[s * 0.11, -0.2], [fx, fy - 0.08]], [0.08, 0.066]);
    pen.blob(skin, [[fx - s * 0.06, fy - 0.08], [fx + s * 0.05, fy - 0.1], [fx + s * 0.15, fy - 0.045], [fx + s * 0.13, fy], [fx - s * 0.06, fy]]);
    for (const k of [0, 1]) pen.line(deep(look, skin, 0.4), 0.012, [fx + s * (0.07 + k * 0.035), fy - 0.03], [fx + s * (0.075 + k * 0.035), fy - 0.005]);
  }
  const arm = (i: 0 | 1) => {
    const s = i ? 1 : -1;
    const from: Dot = [s * 0.19, -0.44];
    const to = hands[i];
    const joint = elbow(from, to, 0.19, 0.18, s);
    pen.limb(skin, [from, joint, to], [0.062, 0.052, 0.044]);
    pen.ball(skin, to[0], to[1], 0.056);
    for (const k of [-1, 0, 1]) pen.disc(deep(look, skin, 0.35), to[0] + k * 0.022, to[1] + 0.02, 0.007, 0.017);
  };
  const body: Dot[] = [[-0.17, -0.52], [0.17, -0.52], [0.28, -0.3], [0.24, -0.12], [0, -0.08], [-0.24, -0.12], [-0.28, -0.3]];
  pen.blob(skin, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.flat(cloth, -0.4, -0.32, 0.8, 0.4);
    pen.flat(cloth, -0.13, -0.44, 0.26, 0.2, 0.04);
    for (const s of [-1, 1]) pen.line(cloth, 0.05, [s * 0.11, -0.4], [s * 0.15, -0.6]);
    pen.box(trim, -0.07, -0.36, 0.14, 0.1, 0.02, 0.01);
    for (const s of [-1, 1]) pen.disc(trim, s * 0.11, -0.42, 0.022);
  });
  // Hair behind, ears, face
  pen.poly(hair, [[-0.27, -0.56], [-0.36, -0.7], [-0.29, -0.76], [-0.35, -0.9], [-0.21, -0.9], [-0.2, -1.05], [-0.07, -0.96], [0.03, -1.1], [0.1, -0.96], [0.24, -1.03], [0.23, -0.89], [0.36, -0.87], [0.29, -0.74], [0.35, -0.66], [0.27, -0.56]]);
  for (const s of [-1, 1]) {
    pen.blob(skin, [[s * 0.2, -0.74], [s * 0.4, -0.84], [s * 0.45, -0.76], [s * 0.34, -0.62], [s * 0.22, -0.62]]);
    if (cheer === 'deaf') pen.blob(butter, [[s * 0.27, -0.76], [s * 0.36, -0.82], [s * 0.44, -0.74], [s * 0.42, -0.62], [s * 0.38, -0.5], [s * 0.34, -0.62], [s * 0.27, -0.66]], 0.014);
  }
  pen.blob(skin, [[0, -0.88], [0.19, -0.83], [0.27, -0.66], [0.2, -0.5], [0, -0.45], [-0.2, -0.5], [-0.27, -0.66], [-0.19, -0.83]]);
  const x = side * 0.035;
  // Mouth with one tooth
  if (cheer === 'sing') pen.disc(ink, x, -0.52, 0.055, 0.05);
  else if (cheer === 'puff') pen.line(ink, 0.016, [x - 0.05, -0.52], [x + 0.06, -0.525]);
  else {
    pen.stroke(ink, 0.017, (c) => {
      c.moveTo(x - 0.13, -0.555);
      c.quadraticCurveTo(x, -0.46, x + 0.14, -0.565);
    });
    pen.box(look.pale, x + 0.03, -0.53, 0.032, 0.04, 0.008, 0.008);
  }
  for (const s of [-1, 1]) pen.disc(rosy, x + s * 0.17, -0.6, 0.046, 0.034);
  if (nose < 0.5) pen.blob(rosy, [[x - 0.05, -0.72], [x + 0.05, -0.72], [x + 0.095, -0.61], [x, -0.555], [x - 0.095, -0.61]]);
  else pen.blob(rosy, [[x - side * 0.03, -0.73], [x + side * 0.07, -0.7], [x + side * 0.2, -0.6], [x + side * 0.12, -0.55], [x - side * 0.05, -0.59]]);
  for (const s of [-1, 1]) {
    const ex = x + s * 0.09;
    if (cheer === 'sleep' || cheer === 'sing') pen.arc(ink, 0.016, ex, -0.735, 0.032, 0.1, Math.PI - 0.1);
    else if (cheer === 'happy') pen.arc(ink, 0.016, ex, -0.715, 0.032, Math.PI, TAU);
    else pen.disc(ink, ex, -0.725, 0.019, 0.025);
    pen.line(hair, 0.024, [ex - 0.04, -0.785 + (s < 0 ? 0 : -0.01)], [ex + 0.04, -0.785 - (s < 0 ? 0.01 : 0)]);
  }
  pen.poly(hair, [[-0.2, -0.84], [-0.12, -0.92], [0.13, -0.93], [0.2, -0.84], [0.12, -0.8], [0.06, -0.85], [0, -0.79], [-0.07, -0.85], [-0.13, -0.8]], 0);
  arm(0);
  arm(1);
}

// ── Churns stand on y = 0. ─────────

interface Dairy {
  wood: string;
  pale: string;
  dark: string;
  iron: string;
  paint: string;
  cream: string;
}

/** A carved band with rosettes and zigzags */
function carved(pen: Pen, x0: number, x1: number, y: number, h: number, paint: string, line: string) {
  pen.flat(paint, x0, y, x1 - x0, h);
  if (pen.pixel * h < 3) return;
  const n = Math.max(2, Math.round((x1 - x0) / h));
  for (let i = 0; i < n; i++) {
    const cx = x0 + ((i + 0.5) / n) * (x1 - x0);
    if (i % 2) pen.facet(line, [cx, y + h * 0.14], [cx + h * 0.32, y + h * 0.5], [cx, y + h * 0.86], [cx - h * 0.32, y + h * 0.5]);
    else pen.disc(line, cx, y + h * 0.5, h * 0.24);
  }
}

const tub = (pen: Pen, d: Dairy, low: number, high: number, tall: number) => {
  const form: Dot[] = [[-high, -tall], [high, -tall], [low, 0], [-low, 0]];
  pen.poly(d.wood, form);
  pen.clip((c) => {
    for (const p of form) c.lineTo(...p);
    c.closePath();
  }, () => {
    for (let i = -3; i <= 3; i++) pen.line(d.dark, 0.009, [i * high * 0.29, -tall], [i * low * 0.29, 0]);
    carved(pen, -low * 1.1, low * 1.1, -tall * 0.62, tall * 0.2, d.paint, d.pale);
    for (const y of [-tall * 0.9, -tall * 0.16]) pen.flat(d.iron, -low * 1.1, y, low * 2.2, 0.026);
  });
};

/** A slow plunger, `lift` moves the stick */
function plungeChurn(pen: Pen, d: Dairy, lift: number) {
  pen.line(d.dark, 0.046, [0, -0.4], [0, -0.74 - lift]);
  pen.line(d.pale, 0.026, [0, -0.4], [0, -0.74 - lift]);
  tub(pen, d, 0.15, 0.1, 0.44);
  pen.box(d.pale, -0.12, -0.48, 0.24, 0.05, 0.02);
}

function barrelChurn(pen: Pen, d: Dairy) {
  for (const s of [-1, 1]) {
    pen.line(d.dark, 0.05, [s * 0.2, 0], [s * 0.05, -0.34]);
    pen.line(d.wood, 0.03, [s * 0.2, 0], [s * 0.05, -0.34]);
  }
  const barrel = (c: Ctx) => c.ellipse(0, -0.36, 0.25, 0.2, 0, 0, TAU);
  pen.form(d.wood, barrel);
  pen.clip(barrel, () => {
    carved(pen, -0.3, 0.3, -0.41, 0.1, d.paint, d.pale);
    for (const x of [-0.18, 0.15]) pen.flat(d.iron, x, -0.6, 0.028, 0.5);
  });
  pen.line(d.iron, 0.03, [0.25, -0.36], [0.33, -0.36], [0.33, -0.48], [0.38, -0.48]);
}

function rockChurn(pen: Pen, d: Dairy) {
  pen.form(d.dark, (c) => {
    c.arc(0, -0.44, 0.44, 0.7, Math.PI - 0.7);
    c.arc(0, -0.44, 0.38, Math.PI - 0.7, 0.7, true);
    c.closePath();
  });
  pen.poly(d.wood, [[-0.33, -0.36], [0.33, -0.36], [0.24, -0.08], [-0.24, -0.08]]);
  carved(pen, -0.26, 0.26, -0.28, 0.12, d.paint, d.pale);
  pen.box(d.pale, -0.35, -0.41, 0.7, 0.06, 0.02);
  pen.line(d.dark, 0.034, [0.34, -0.38], [0.46, -0.5]);
}

function wheelChurn(pen: Pen, d: Dairy) {
  pen.box(d.wood, -0.22, -0.36, 0.44, 0.36, 0.02);
  carved(pen, -0.21, 0.21, -0.12, 0.08, d.paint, d.pale);
  pen.box(d.pale, -0.25, -0.41, 0.5, 0.055, 0.02);
  pen.stroke(d.dark, 0.05, (c) => c.arc(0.05, -0.25, 0.15, 0, TAU));
  pen.stroke(d.paint, 0.03, (c) => c.arc(0.05, -0.25, 0.15, 0, TAU));
  for (let i = 0; i < 6; i++) pen.line(d.paint, 0.018, [0.05, -0.25], polar(0.14, (i / 6) * TAU, 0.05, -0.25));
  pen.ball(d.iron, 0.05, -0.25, 0.03);
}

function glassChurn(pen: Pen, d: Dairy) {
  pen.box(lerpColor(d.cream, d.iron, 0.35), -0.17, -0.38, 0.34, 0.38, 0.07);
  pen.flat(d.cream, -0.15, -0.26, 0.3, 0.24, 0.05);
  for (const s of [-1, 1]) pen.box(d.wood, s * 0.06 - 0.045, -0.22, 0.09, 0.16, 0.01);
  pen.box(d.paint, -0.15, -0.45, 0.3, 0.09, 0.03);
  pen.ball(d.iron, 0, -0.5, 0.07);
  pen.line(d.iron, 0.028, [0, -0.5], [0.16, -0.54], [0.18, -0.46]);
}

const SLOT = 1.08;
const FLOOR = 1.26;

// scheme-mode: semantic — bg tints the night outside, warm wood and lamp light, foregrounds for paint and clothes
export const butterChurnTrolls: PatternGenerator = {
  name: 'butter-churn-trolls',
  displayName: 'Butter Churn Trolls',
  description:
    'The trolls have found the dairy and want to help: one churns so fast that he lifts off, one has butter in his ears, a cow gives orders, and in the morning there are three hundred pounds and no trolls.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const trollSize = getParam(options, paramDefs, 'trollSize');
    const churnKinds = getParam(options, paramDefs, 'churnKinds');
    const butterForms = getParam(options, paramDefs, 'butterForms');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.375, 84);
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.013);

    const by = (level: number) => lerpColor(ink, pale, level);
    const wall = single ? by(night ? 0.2 : 0.8) : lerpColor(near(look, 34, night ? 0.36 : 0.74), night ? bg : pale, night ? 0.3 : 0.12);
    const groove = lerpColor(wall, ink, night ? 0.4 : 0.2);
    const beam = single ? by(night ? 0.42 : 0.4) : near(look, 24, night ? 0.44 : 0.38);
    const boards = single ? by(night ? 0.5 : 0.6) : near(look, 28, 0.54);
    const outside = single ? by(night ? 0.08 : 0.24) : lerpColor(near(look, 220, 0.24), ink, 0.1);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.4);
    const paints = single ? [by(0.3), by(0.14)] : look.brights.map((color, i) => toned(look, color, 0.46 + (i % 2) * 0.1));
    const fat: Fat = single
      ? { butter: by(0.97), side: by(0.74), shine: by(1) }
      : { butter: near(look, 48, 0.86), side: near(look, 42, 0.7), shine: white };
    const dairyOf = (paint: string): Dairy => ({ wood: single ? by(0.56) : near(look, 28, 0.5), pale: single ? by(0.9) : near(look, 36, 0.8), dark: single ? by(0.12) : near(look, 22, 0.24), iron: single ? by(0.3) : lerpColor(near(look, 215, 0.36), by(0.36), 0.5), paint, cream: white });
    const skins = single ? [by(0.66), by(0.86), by(0.5)] : [near(look, 130, 0.62), near(look, 215, 0.62), near(look, 38, 0.68), near(look, 285, 0.6), near(look, 170, 0.56)].map((color) => lerpColor(color, by(0.6), 0.25));
    const manes = single ? [by(0.1), by(0.94), by(0.3)] : [near(look, 12, 0.42), near(look, 28, 0.26), lerpColor(pale, by(0.7), 0.5), near(look, 330, 0.44), near(look, 45, 0.66)];

    const [offX, offY] = [(slideX - 0.5) * SLOT, (slideY - 0.5) * FLOOR];
    const c0 = Math.floor((-halfX - offX) / SLOT) - 1;
    const c1 = Math.ceil((halfX - offX) / SLOT);
    for (let row = Math.floor((-halfY - offY) / FLOOR); offY + (row - 1) * FLOOR < halfY + 0.2; row++) {
      const y = offY + row * FLOOR;
      if (y < -halfY - 0.3) continue;
      const top = y - FLOOR + 0.16;
      pen.flat(wall, -halfX - 0.1, top, halfX * 2 + 0.2, FLOOR - 0.2);
      for (let k = 1; k < 7; k++) pen.line(groove, 0.012, [-halfX - 0.1, top + k * 0.155], [halfX + 0.1, top + k * 0.155]);
      pen.box(boards, -halfX - 0.1, y - 0.12, halfX * 2 + 0.2, 0.2);
      for (let i = c0 * 4; i <= c1 * 4 + 4; i++) {
        const x = offX + (i * SLOT) / 4;
        pen.line(deep(look, boards, 0.35), 0.011, [x + 0.04, y - 0.11], [x, y + 0.07]);
      }
      // The beam between the floors, carved and painted
      pen.box(beam, -halfX - 0.1, y + 0.05, halfX * 2 + 0.2, 0.13);
      const paint0 = distinct(beam, [cycle(paints, row, hue), pale], 70);
      for (let i = c0 * 6; i <= c1 * 6 + 6; i++) {
        const x = offX + (i * SLOT) / 6;
        if (wrap(i, 2)) pen.form(paint0, heartAt(x, y + 0.112, 0.036), 0);
        else pen.facet(fat.side, [x - 0.05, y + 0.115], [x, y + 0.085], [x + 0.05, y + 0.115], [x, y + 0.145]);
      }

      const acts: (() => void)[] = [];
      for (let col = c0; col <= c1; col++) {
        const x = offX + (col + 0.5) * SLOT;
        const own = rolls(cellAt(row, col), 14);
        const story = wrap(col + row * 3 + Math.floor(first * 8), 8);
        const dairy = dairyOf(cycle(paints, col + row, hue));
        const s = 0.88 * trollSize;
        const skin = cycle(skins, col + row * 2, own[0] * 0 + hue);
        const cloth = distinct(skin, [distinct(wall, [pick(paints, own[1]), ...paints, ink], 70), ...paints, ink], 80);
        const troll: Troll = { skin, hair: distinct(skin, [pick(manes, own[2]), ...manes], 80), cloth, trim: distinct(cloth, [fat.butter, pale], 70), butter: fat.butter, nose: own[3] };
        const floor = y - 0.03;
        const form = (k: number, fx: number, fy: number, size: number) => {
          const nth = own[4 + k] < butterForms ? Math.floor(((own[4 + k] * 7.3) % 1) * BUTTERS.length) : 0;
          pen.at(fx, fy, size, (p) => BUTTERS[nth](p, fat), 0, false, 0.06);
        };
        const churns: readonly ((p: Pen) => void)[] = [(p) => plungeChurn(p, dairy, 0.04), (p) => barrelChurn(p, dairy), (p) => rockChurn(p, dairy), (p) => wheelChurn(p, dairy), (p) => glassChurn(p, dairy)];
        const churn = (n: number) => churns[wrap(n, Math.max(1, Math.round(churnKinds * 5)))];
        const lines = (points: readonly (readonly [Dot, Dot])[]) => {
          for (const [a, b] of points) pen.line(white, 0.02, a, b);
        };

        // A window: night, or a cow, or the next morning
        const [wx, wy, ww, wh] = story === 2 ? [x + 0.08, top + 0.1, 0.6, 0.52] : [x + (story === 4 ? 0.2 : 0.02), top + 0.14, 0.36, 0.34];
        const morning = story === 7;
        const cow = animalOf(look, 'cow', own[12]);
        if (story !== 0 && story !== 4) {
          pen.box(dairy.paint, wx - ww / 2 - 0.05, wy - 0.04, ww + 0.1, wh + 0.09, 0.03);
          const pane = (c: Ctx) => c.rect(wx - ww / 2, wy, ww, wh);
          pen.form(morning ? (single ? by(0.95) : near(look, 45, 0.84)) : outside, pane);
          pen.clip(pane, () => {
            if (morning) {
              pen.disc(single ? by(0.6) : near(look, 24, 0.66), wx, wy + wh * 0.86, 0.12);
              for (let i = 0; i < 7; i++) pen.line(single ? by(0.6) : near(look, 24, 0.66), 0.016, polar(0.15, Math.PI + (i / 6) * Math.PI, wx, wy + wh * 0.86), polar(0.21, Math.PI + (i / 6) * Math.PI, wx, wy + wh * 0.86));
            } else {
              pen.disc(lerpColor(outside, white, 0.85), wx + ww * 0.32, wy + 0.09, 0.05);
              for (const [a, b] of [[0.14, 0.2], [0.4, 0.12], [0.78, 0.5]]) pen.disc(white, wx - ww / 2 + a * ww, wy + b * wh, 0.009);
              if (story === 2) pen.blob(cow.coat, [[wx - 0.26, wy + wh + 0.1], [wx - 0.2, wy + wh * 0.62], [wx + 0.2, wy + wh * 0.62], [wx + 0.26, wy + wh + 0.1]]);
              else if (own[13] < 0.75) pen.at(wx, wy + wh * 0.66, 0.115, (p) => animalHead(p, cow, 0, 'open'), 0, false, 0.09);
            }
          });
          if (story !== 2) {
            pen.line(dairy.paint, 0.026, [wx, wy], [wx, wy + (own[13] < 0.75 && !morning ? 0.05 : wh)]);
            for (const k of [-1, 1]) pen.poly(distinct(dairy.paint, [pale, ink], 80), [[wx + k * (ww / 2 + 0.02), wy - 0.02], [wx + k * 0.05, wy - 0.02], [wx + k * (ww / 2 - 0.03), wy + 0.13]]);
          }
          pen.box(beam, wx - ww / 2 - 0.08, wy + wh + 0.02, ww + 0.16, 0.05, 0.015);
        }
        // A lamp on a chain in every second place
        if (wrap(col, 2) === 0) {
          const lx = x + SLOT / 2;
          pen.disc(withAlpha(fat.butter, night ? 0.16 : 0.4), lx, top + 0.24, 0.27);
          pen.line(dairy.iron, 0.014, [lx, top - 0.02], [lx, top + 0.12]);
          pen.poly(dairy.iron, [[lx - 0.08, top + 0.18], [lx, top + 0.09], [lx + 0.08, top + 0.18]]);
          pen.box(fat.butter, lx - 0.055, top + 0.18, 0.11, 0.13, 0.02);
          pen.blob(single ? by(0.4) : near(look, 26, 0.62), [[lx, top + 0.2], [lx + 0.025, top + 0.255], [lx, top + 0.29], [lx - 0.025, top + 0.255]], 0);
          pen.box(dairy.iron, lx - 0.07, top + 0.3, 0.14, 0.03, 0.01);
        } else {
          // A shelf with butter
          const sx = x + SLOT / 2;
          pen.box(beam, sx - 0.2, top + 0.42, 0.4, 0.04, 0.01);
          form(6, sx - 0.1, top + 0.42, 0.17);
          form(7, sx + 0.1, top + 0.42, 0.17);
        }

        const act = (dx: number, dy: number, hands: readonly [Dot, Dot], cheer: Cheer, side: 1 | -1 = 1, feet?: readonly [Dot, Dot], turn = 0, who = troll) => pen.at(x + dx, floor + dy, s, (p) => drawTroll(p, who, hands, cheer, side, feet), turn, false, 0.015);
        if (story === 0) acts.push(() => {
          // Too fast: he and the churn have left the ground
          const up = -0.2;
          pen.disc(withAlpha(ink, 0.25), x, floor + 0.01, 0.26, 0.03);
          for (const k of [-0.22, -0.08, 0.08, 0.22]) lines([[[x + k, floor - 0.02], [x + k * 0.9, floor - 0.13]]]);
          act(-0.16, up, [[0.08, -0.36], [0.4, -0.5]], 'happy', 1, [[-0.26, -0.02], [0.06, 0.05]], 0.1);
          pen.at(x + 0.3, floor + up + 0.06, 0.98, (p) => {
            plungeChurn(p, dairy, 0.1);
            for (const [a, b, r] of [[-0.18, -0.6, 0.035], [0.16, -0.62, 0.045], [0.26, -0.5, 0.028], [-0.24, -0.46, 0.024], [0.08, -0.74, 0.024]]) p.ball(fat.butter, a, b, r, r, 0, 0.01);
            for (const k of [-1, 1]) for (const r of [0.2, 0.27]) p.arc(white, 0.016, 0, -0.24, r, k > 0 ? -0.5 : Math.PI - 0.5, k > 0 ? 0.5 : Math.PI + 0.5);
          }, 0.1);
        });
        else if (story === 1) acts.push(() => {
          // Pardon?
          pen.at(x + 0.3, floor, 1.02, churn(col + 1));
          act(-0.24, 0, [[-0.37, -0.5], [0.36, -0.42]], 'deaf', 1);
        });
        else if (story === 2) acts.push(() => {
          // The cow gives orders
          pen.at(wx, wy + wh * 0.44, 0.19, (p) => animalHead(p, cow, 0, 'open'), 0.06, false, 0.08);
          pen.limb(cow.coat, [[wx + 0.12, wy + wh * 0.92], [wx + 0.3, wy + wh * 0.8], [wx + 0.36, wy + wh * 0.55]], [0.052, 0.042, 0.036]);
          pen.box(cow.mark, wx + 0.33, wy + wh * 0.42, 0.07, 0.08, 0.02);
          act(-0.32, 0, [[-0.36, -0.26], [0.33, -0.86]], 'puff', 1);
          form(0, x + 0.12, floor, 0.24);
          form(1, x + 0.36, floor, 0.24);
          form(2, x + 0.24, floor - 0.16, 0.24);
        });
        else if (story === 3) acts.push(() => {
          pen.at(x + 0.28, floor, 1.08, churn(col + 2), 0, true);
          act(-0.24, 0, [[-0.34, -0.24], [0.33, -0.44]], own[8] < 0.5 ? 'puff' : 'happy', 1);
          lines([[[x + 0.44, floor - 0.62], [x + 0.5, floor - 0.7]], [[x + 0.5, floor - 0.54], [x + 0.58, floor - 0.58]]]);
        });
        else if (story === 4) acts.push(() => {
          // Three hundred pounds make a good bed
          for (const [j, n] of [5, 4].entries()) for (let i = 0; i < n; i++) form((i + j) % 8, x + (i - (n - 1) / 2) * 0.19, floor - j * 0.135, 0.19);
          pen.at(x + 0.02, floor - 0.44, s, (p) => drawTroll(p, troll, [[-0.02, -0.3], [0.32, -0.52]], 'sleep', 1, [[-0.12, 0.02], [0.13, 0.04]]), -1.38, false, 0.015);
          for (const [i, k] of [0, 1, 2].entries()) pen.line(white, 0.018 + i * 0.003, [x - 0.36 + k * 0.08, floor - 0.72 - k * 0.09], [x - 0.3 + k * 0.09, floor - 0.72 - k * 0.09], [x - 0.36 + k * 0.08, floor - 0.66 - k * 0.09], [x - 0.3 + k * 0.09, floor - 0.66 - k * 0.09]);
        });
        else if (story === 5) acts.push(() => {
          // Sung to, it turns into butter sooner
          pen.at(x + 0.3, floor, 1.04, churn(col + 3), -0.06);
          act(-0.22, 0, [[-0.38, -0.54], [0.35, -0.44]], 'sing', 1, undefined, -0.05);
          for (const [a, b] of [[0.02, -0.92], [0.18, -0.8], [0.34, -0.9]]) {
            pen.disc(distinct(wall, [ink, pale]), x + a, floor + b, 0.03, 0.023, -0.3);
            pen.line(distinct(wall, [ink, pale]), 0.013, [x + a + 0.026, floor + b], [x + a + 0.026, floor + b - 0.12], [x + a + 0.07, floor + b - 0.09]);
          }
        });
        else if (story === 6) acts.push(() => {
          // A tower of the finest forms
          for (let k = 0; k < 4; k++) form(k + 1, x + 0.18 + [0, 0.02, -0.015, 0.025][k], floor - s * 0.52 - k * 0.165, 0.23);
          pen.box(dairy.pale, x - 0.02, floor - s * 0.52, 0.42, 0.035, 0.015);
          act(-0.26, 0, [[0.12, -0.42], [0.46, -0.48]], own[8] < 0.5 ? 'happy' : 'puff', 1, [[-0.18, 0], [0.12, 0]]);
        });
        else acts.push(() => {
          // In the morning there is nobody, only butter
          const wear = wearOf(look, cellAt(row, col, 2), wall, single ? undefined : paints);
          Object.assign(wear, { hat: 'scarf', legs: 'skirt', hatColor: distinct(wall, [white, cycle(paints, col, hue)], 60) });
          for (const [j, n] of [3, 2, 1].entries()) for (let i = 0; i < n; i++) form(i + j * 2, x + 0.2 + (i - (n - 1) / 2) * 0.23, floor - j * 0.165, 0.23);
          actor(pen, wear, { ...STANCES.cheer, face: 1, mood: 'open', hands: [[-0.06, -0.98], [0.2, -0.94]] }, x - 0.28, floor, 0.8);
        });
      }
      for (const play of acts) play();
    }
    ctx.restore();
  },
};
