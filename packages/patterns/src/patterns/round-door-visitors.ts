import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'doorSize', label: 'Door Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'visitors', label: 'Visitors', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'openDoors', label: 'Open Doors', min: 0.4, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.8 }),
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
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.2, -1.04]], feet: [[-0.07, 0], [0.07, 0]], arms: [1, 1], face: 0, mood: 'laugh' },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.3, -0.88]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  look: { hip: [-0.02, -0.46], neck: [0.03, -0.77], hands: [[0.12, -0.56], [0.17, -0.55]], feet: [[-0.08, 0], [0.06, 0]] },
  carry: { hip: [0, -0.45], neck: [-0.02, -0.77], hands: [[0.24, -0.62], [0.27, -0.58]], feet: [[-0.15, -0.01], [0.13, 0]] },
} satisfies Record<string, Pose>;

/** The same clothes on a child: no beard and no grey hair */
const young = (look: Look, wear: Wear): Wear => ({ ...wear, child: true, style: wear.style === 6 ? 7 : wear.style, hair: look.hairs.includes(wear.hair) ? wear.hair : distinct(wear.skin, look.hairs, 60), build: Math.min(wear.build, 1.1) });

/** Puts a person on the ground at a place, `size` units tall */
const actor = (pen: Pen, wear: Wear, pose: Pose, x: number, y: number, size: number, mirror = false, extra?: Extras, turn = 0) => pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), turn, mirror, 0.024);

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

// ── Cats ─────────

interface Coat {
  base: string;
  mark: string;
  second: string;
  belly: string;
  eye: string;
  kind: 'tabby' | 'plain' | 'bib' | 'patches' | 'mask' | 'spots' | 'cap';
}

type Doze = 'sleep' | 'happy' | 'awake';

/** Radius one, from the front */
function catHead(pen: Pen, look: Look, { base, mark, second, belly, eye, kind }: Coat, mood: Doze, pink: string) {
  for (const s of [-1, 1]) {
    const ear = kind === 'mask' || (kind === 'patches' && s < 0) || kind === 'cap' ? mark : kind === 'patches' ? second : base;
    pen.poly(ear, [[s * 0.18, -0.72], [s * 0.82, -1.42], [s * 1, -0.2]]);
    pen.facet(pink, [s * 0.44, -0.78], [s * 0.76, -1.12], [s * 0.82, -0.52]);
  }
  const skull: Dot[] = [[0, -0.88], [0.62, -0.76], [1.02, -0.2], [1.04, 0.24], [0.7, 0.72], [0, 0.88], [-0.7, 0.72], [-1.04, 0.24], [-1.02, -0.2], [-0.62, -0.76]];
  const trace = (c: Ctx) => traceSmooth(c, skull);
  pen.form(base, trace);
  pen.clip(trace, () => {
    if (kind === 'tabby') {
      for (const x of [-0.3, 0, 0.3]) pen.limb(mark, [[x * 1.2, -0.95], [x * 0.8, -0.44]], [0.1, 0.03], 0);
      for (const s of [-1, 1]) for (const y of [0.1, 0.36]) pen.limb(mark, [[s * 1.1, y - 0.04], [s * 0.72, y + 0.04]], [0.07, 0.02], 0);
    }
    if (kind === 'patches') {
      pen.disc(mark, -0.62, -0.46, 0.6, 0.64, 0.4);
      pen.disc(second, 0.8, -0.58, 0.48, 0.5);
    }
    if (kind === 'spots') for (const [x, y] of [[-0.3, -0.6], [0, -0.68], [0.3, -0.6], [-0.84, 0.2], [0.84, 0.2]]) pen.disc(mark, x, y, 0.11, 0.09);
    if (kind === 'mask') pen.disc(mark, 0, 0.16, 0.7, 0.62);
    if (kind === 'cap') pen.blob(mark, [[-1.2, -0.1], [-0.4, -0.3], [0, -0.6], [0.4, -0.3], [1.2, -0.1], [0.8, -1.2], [-0.8, -1.2]], 0);
    if (kind === 'bib') pen.facet(belly, [0, -0.56], [0.34, 0.2], [0.8, 1.1], [-0.8, 1.1], [-0.34, 0.2]);
  });
  const muzzle = kind === 'mask' ? lerpColor(mark, base, 0.28) : belly;
  for (const s of [-1, 1]) pen.disc(muzzle, s * 0.2, 0.36, 0.3, 0.25);
  for (const s of [-1, 1]) {
    const [x, y] = [s * 0.45, -0.04];
    const under = kind === 'mask' || (kind === 'patches' && s < 0) ? mark : base;
    if (mood === 'awake') {
      pen.ball(eye, x, y, 0.24, 0.25, 0, 0.08);
      pen.disc(look.ink, x, y + 0.01, 0.11, 0.21);
      pen.disc(look.pale, x - 0.06, y - 0.09, 0.055);
    } else pen.arc(distinct(under, [look.ink, look.pale], 95), 0.11, x, y + (mood === 'happy' ? 0.1 : -0.08), 0.21, mood === 'happy' ? Math.PI * 1.1 : Math.PI * 0.1, mood === 'happy' ? Math.PI * 1.9 : Math.PI * 0.9);
  }
  const lip = distinct(muzzle, [look.ink, look.pale], 95);
  pen.curve(lip, 0.07, [[-0.26, 0.42], [-0.12, 0.5], [0, 0.34], [0.12, 0.5], [0.26, 0.42]]);
  pen.disc(pink, 0, 0.22, 0.14, 0.1);
  for (const s of [-1, 1]) for (const k of [-1, 1]) pen.line(lip, 0.03, [s * 0.5, 0.38 + k * 0.07], [s * 1.08, 0.36 + k * 0.17]);
}

/** Marks inside a body outline */
function furOf(pen: Pen, { mark, second, belly, kind }: Coat, trace: (c: Ctx) => void, [x0, y0, x1, y1]: readonly [number, number, number, number]) {
  const at = (u: number, v: number): Dot => [mix(x0, x1, u), mix(y0, y1, v)];
  const w = x1 - x0;
  pen.clip(trace, () => {
    if (kind === 'tabby') for (let i = 0; i < 5; i++) pen.limb(mark, [at(0.14 + i * 0.18, -0.1), at(0.16 + i * 0.18, 0.45)], [w * 0.035, w * 0.006], 0);
    if (kind === 'patches') {
      pen.disc(mark, ...at(0.25, 0.2), w * 0.2, w * 0.18);
      pen.disc(second, ...at(0.8, 0.5), w * 0.2, w * 0.24);
    }
    if (kind === 'spots') for (let i = 0; i < 12; i++) pen.disc(mark, ...at(0.1 + (i % 4) * 0.26 + (Math.floor(i / 4) % 2) * 0.12, 0.1 + Math.floor(i / 4) * 0.3), w * 0.05, w * 0.04);
    if (kind === 'bib') pen.disc(belly, ...at(0.5, 0.6), w * 0.22, w * 0.3);
    if (kind === 'cap') pen.disc(mark, ...at(0.7, 0.1), w * 0.34, w * 0.2);
  });
}

type Rest = 'sit' | 'loaf' | 'curl' | 'peek' | 'walk';

/** Rests on y = 0; a sitting cat is one unit high */
function cat(pen: Pen, look: Look, coat: Coat, rest: Rest, mood: Doze, pink: string) {
  const { base, mark, kind } = coat;
  const end = kind === 'mask' || kind === 'patches' || kind === 'cap' ? mark : base;
  const paw = kind === 'mask' ? mark : kind === 'bib' || kind === 'cap' ? coat.belly : base;
  const crease = lerpColor(base, look.ink, 0.45);
  if (rest === 'sit') {
    pen.limb(end, [[0.2, -0.07], [0.44, -0.06], [0.54, -0.24], [0.46, -0.42]], [0.06, 0.06, 0.055, 0.045]);
    const body: Dot[] = [[-0.15, -0.6], [0.15, -0.6], [0.28, -0.26], [0.28, -0.02], [0, 0.02], [-0.28, -0.02], [-0.28, -0.26]];
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.28, -0.6, 0.28, 0]);
    for (const s of [-1, 1]) pen.ball(paw, s * 0.09, -0.02, 0.08, 0.05);
    pen.line(crease, 0.02, [0, -0.26], [0, -0.06]);
    pen.at(0, -0.72, 0.25, (p) => catHead(p, look, coat, mood, pink), 0, false, 0.1);
  } else if (rest === 'loaf') {
    const body: Dot[] = [[-0.34, -0.36], [0.1, -0.42], [0.46, -0.3], [0.5, -0.06], [0.1, 0.02], [-0.36, 0.01], [-0.48, -0.14]];
    pen.limb(end, [[0.44, -0.08], [0.3, 0.02], [0, 0.03]], [0.06, 0.06, 0.05]);
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.3, -0.42, 0.5, 0]);
    pen.at(-0.26, -0.36, 0.25, (p) => catHead(p, look, coat, mood, pink), 0, false, 0.1);
  } else if (rest === 'curl') {
    const body: Dot[] = [[-0.4, -0.2], [-0.1, -0.38], [0.28, -0.36], [0.46, -0.14], [0.3, 0.01], [-0.2, 0.02], [-0.44, -0.04]];
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.3, -0.38, 0.46, 0]);
    pen.at(-0.22, -0.15, 0.22, (p) => catHead(p, look, coat, 'sleep', pink), -0.35, false, 0.11);
    pen.limb(end, [[0.42, -0.1], [0.24, 0.02], [-0.06, 0.02], [-0.2, 0.02]], [0.06, 0.065, 0.06, 0.04]);
  } else if (rest === 'peek') {
    pen.at(0, -0.12, 0.27, (p) => catHead(p, look, coat, mood, pink), 0.12, false, 0.09);
    for (const s of [-1, 1]) pen.ball(paw, s * 0.32, 0.08, 0.075, 0.095);
  } else {
    pen.limb(end, [[0.42, -0.46], [0.6, -0.6], [0.56, -0.86], [0.68, -0.96]], [0.055, 0.05, 0.045, 0.035]);
    for (const [x, dx] of [[-0.26, -0.08], [0.3, 0.1]] as const) pen.limb(lerpColor(base, look.ink, 0.16), [[x, -0.28], [x + dx, -0.02]], [0.07, 0.05]);
    const body: Dot[] = [[-0.36, -0.5], [0.1, -0.48], [0.42, -0.52], [0.48, -0.3], [0.3, -0.2], [-0.2, -0.2], [-0.42, -0.3]];
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.36, -0.52, 0.48, -0.2]);
    for (const [x, dx] of [[-0.32, 0.06], [0.36, -0.06]] as const) {
      pen.limb(base, [[x, -0.3], [x + dx, -0.03]], [0.08, 0.05]);
      pen.ball(paw, x + dx - 0.02, -0.03, 0.065, 0.04);
    }
    pen.at(-0.44, -0.62, 0.24, (p) => catHead(p, look, coat, mood, pink), 0, false, 0.1);
  }
}

// ── Mice ─────────

interface MouseWear {
  fur: string;
  belly: string;
  pink: string;
  top: string;
  extra: string;
  style: number;
}

interface MousePose {
  hip: Dot;
  neck: Dot;
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  nod?: number;
  tail?: readonly Dot[];
  asleep?: boolean;
}

function mouseWear(look: Look, dress: number, colors: readonly string[]): MouseWear {
  const [furRoll, topRoll, extraRoll, style] = rolls(forkRand(() => dress), 4);
  const furs = look.single ? [0.92, 0.62, 0.36].map((level) => toned(look, look.brights[0], level)) : hasWarmth(look.brights) ? ['#cfc6ba', '#a58d78', '#8b8a90', '#e9dcc6', '#7a5a48'] : [0.86, 0.6, 0.4].map((level) => lerpColor(look.ink, look.pale, level));
  const fur = pick(furs, furRoll);
  const top = distinct(fur, [toned(look, pick(colors, topRoll), 0.44), toned(look, pick(colors, topRoll + 0.37), 0.4), look.pale, look.ink], 95);
  return {
    fur,
    belly: light(look, fur, 0.55),
    pink: look.single ? light(look, fur, 0.45) : lerpColor(near(look, 355, 0.68), look.pale, 0.2),
    top,
    extra: distinct(top, [toned(look, pick(colors, extraRoll), 0.6), look.pale, toned(look, pick(colors, extraRoll + 0.5), 0.4)], 95),
    style: Math.floor(style * 6),
  };
}

function mouseHead(pen: Pen, wear: MouseWear, asleep = false) {
  const { fur, pink, extra, style } = wear;
  const ink = pen.look.ink;
  pen.ball(deep(pen.look, fur, 0.18), 0.02, -0.2, 0.115, 0.12);
  pen.disc(deep(pen.look, pink, 0.2), 0.03, -0.19, 0.07, 0.075);
  pen.blob(fur, [[-0.17, 0], [-0.09, -0.15], [0.08, -0.13], [0.2, -0.03], [0.28, 0.05], [0.2, 0.11], [0.04, 0.15], [-0.11, 0.12]]);
  pen.disc(wear.belly, 0.13, 0.075, 0.09, 0.05, 0.1);
  pen.ball(fur, -0.12, -0.15, 0.135, 0.14);
  pen.disc(pink, -0.11, -0.14, 0.085, 0.09);
  pen.ball(pink, 0.275, 0.035, 0.036, 0.032);
  if (asleep) pen.arc(ink, 0.022, 0.09, -0.02, 0.035, 0.2, 2.9);
  else {
    pen.disc(ink, 0.095, -0.025, 0.031, 0.036);
    pen.disc(pen.look.pale, 0.105, -0.038, 0.01);
  }
  pen.arc(ink, 0.016, 0.17, 0.06, 0.05, 0.5, 2.2);
  pen.line(ink, 0.008, [0.2, 0.05], [0.33, 0.12]);
  pen.line(ink, 0.008, [0.2, 0.065], [0.3, 0.17]);
  if (style === 1) { // A thimble makes a good helmet
    pen.poly(lerpColor(ink, pen.look.pale, 0.7), [[-0.06, -0.13], [-0.03, -0.32], [0.09, -0.31], [0.13, -0.09]]);
    pen.line(lerpColor(ink, pen.look.pale, 0.4), 0.018, [-0.06, -0.14], [0.13, -0.1]);
    for (const [x, y] of [[0, -0.26], [0.05, -0.25], [0.01, -0.2], [0.07, -0.19]]) pen.disc(lerpColor(ink, pen.look.pale, 0.4), x, y, 0.01);
  } else if (style === 2) { // Knitted cap
    pen.form(extra, (c) => {
      c.moveTo(-0.07, -0.12);
      c.quadraticCurveTo(-0.02, -0.32, 0.07, -0.26);
      c.quadraticCurveTo(0.16, -0.2, 0.15, -0.07);
      c.closePath();
    });
    pen.ball(pen.look.pale, 0.05, -0.29, 0.042);
  } else if (style === 3) { // Spectacles
    pen.disc(withAlpha(near(pen.look, 205, 0.75), 0.45), 0.1, -0.025, 0.062);
    pen.stroke(ink, 0.017, (c) => c.arc(0.1, -0.025, 0.062, 0, TAU));
    pen.line(ink, 0.015, [0.04, -0.03], [-0.05, -0.05]);
  } else if (style === 4) { // Bow
    pen.poly(extra, [[-0.02, -0.17], [-0.1, -0.28], [-0.14, -0.17]]);
    pen.poly(extra, [[-0.02, -0.17], [0.08, -0.27], [0.1, -0.15]]);
    pen.ball(extra, -0.02, -0.18, 0.03);
  }
}

function drawMouse(pen: Pen, wear: MouseWear, pose: MousePose) {
  const { fur, top, pink, belly } = wear;
  const { hip, neck, hands, feet, nod = 0, asleep } = pose;
  const back = deep(pen.look, fur, 0.2);
  pen.limb(pink, pose.tail ?? [[hip[0] - 0.12, hip[1] + 0.06], [hip[0] - 0.34, hip[1] + 0.12], [hip[0] - 0.42, hip[1] - 0.12], [hip[0] - 0.56, hip[1] - 0.16]], [0.026, 0.022, 0.018, 0.01]);
  const leg = (foot: Dot, color: string) => {
    pen.limb(color, [[hip[0], hip[1] + 0.06], elbow(hip, foot, 0.19, 0.19, -1), [foot[0], foot[1] - 0.04]], [0.085, 0.07, 0.04]);
    pen.ball(pink, foot[0] + 0.045, foot[1] - 0.03, 0.09, 0.035);
  };
  const shoulder: Dot = [neck[0], neck[1] + 0.09];
  const arm = (hand: Dot, sleeve: string, paw: string) => {
    const bend = elbow(shoulder, hand, 0.21, 0.21, 1);
    pen.limb(sleeve, [shoulder, bend, [mix(bend[0], hand[0], 0.7), mix(bend[1], hand[1], 0.7)]], [0.055, 0.05, 0.045]);
    pen.ball(paw, hand[0], hand[1], 0.045);
  };
  leg(feet[1], back);
  arm(hands[1], deep(pen.look, top, 0.25), back);
  const middle: Dot = [mix(hip[0], neck[0], 0.5) - 0.02, mix(hip[1], neck[1], 0.5)];
  pen.limb(fur, [hip, middle, neck], [0.17, 0.16, 0.08]);
  pen.limb(top, [[mix(hip[0], middle[0], 0.35), mix(hip[1], middle[1], 0.35)], middle, [neck[0], neck[1] + 0.03]], [0.168, 0.155, 0.095]);
  if (wear.style % 2) pen.limb(wear.extra, [[mix(hip[0], middle[0], 0.35) - 0.1, mix(hip[1], middle[1], 0.35)], [mix(hip[0], middle[0], 0.35) + 0.12, mix(hip[1], middle[1], 0.35) + 0.01]], [0.03, 0.03], 0);
  else pen.limb(wear.extra, [[neck[0] - 0.09, neck[1] + 0.03], [neck[0] + 0.02, neck[1] + 0.05], [neck[0] + 0.1, neck[1] + 0.02]], [0.034, 0.04, 0.034]);
  leg(feet[0], fur);
  pen.at(neck[0] + 0.02, neck[1] - 0.1, 1, (head) => mouseHead(head, wear, asleep), nod);
  arm(hands[0], top, belly);
}

// ── Penguins ─────────

interface Penguin {
  coat: string;
  belly: string;
  bill: string;
  scarf: string;
  hat: 'none' | 'bobble' | 'cap' | 'night' | 'cook' | 'bow';
  hatColor: string;
}

interface Stand {
  /** Where the flippers point: 0 hangs down, 1 is straight out, 2 is up. The left one first. */
  arms?: readonly [number, number];
  mood?: Mood;
  /** Looks to one side */
  face?: -1 | 0 | 1;
  /** Without feet, for one who sits in something */
  sunk?: boolean;
}

/** A round penguin, one unit tall, that stands on y = 0 */
function penguin(pen: Pen, { coat, belly, bill, scarf, hat, hatColor }: Penguin, { arms = [0.3, 0.3], mood = 'smile', face = 0, sunk = false }: Stand = {}) {
  const { look } = pen;
  if (!sunk) for (const side of [-1, 1]) pen.blob(bill, [[side * 0.05, -0.06], [side * 0.13, -0.08], [side * 0.25, -0.01], [side * 0.2, 0.035], [side * 0.05, 0.03]]);
  pen.blob(coat, [[0, -0.99], [0.2, -0.92], [0.27, -0.72], [0.29, -0.5], [0.34, -0.26], [0.26, -0.05], [0, 0], [-0.26, -0.05], [-0.34, -0.26], [-0.29, -0.5], [-0.27, -0.72], [-0.2, -0.92]]);
  const x = face * 0.06;
  pen.disc(belly, x * 0.8, -0.26, 0.23, 0.25);
  for (const side of [-1, 1]) pen.disc(belly, x + side * 0.085, -0.73, 0.105, 0.14);
  const dark = distinct(belly, [look.ink, look.pale]);
  for (const side of [-1, 1]) {
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(dark, 0.022, x * 1.4 + side * 0.09, -0.75, 0.034, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(dark, x * 1.4 + side * 0.09, -0.76, mood === 'open' ? 0.032 : 0.024, mood === 'open' ? 0.042 : 0.032);
  }
  if (mood === 'open') pen.ball(bill, x * 1.8, -0.655, 0.05, 0.055, 0, 0.014);
  else pen.poly(bill, [[x * 1.6 - 0.06, -0.69], [x * 1.6 + 0.06, -0.69], [x * 2.6, -0.61]], 0.014);
  // Scarf
  pen.limb(scarf, [[-0.24, -0.54], [0, -0.49], [0.24, -0.54]], [0.05, 0.055, 0.05]);
  pen.limb(scarf, [[0.13, -0.5], [0.17, -0.38], [0.15, -0.27]], [0.045, 0.045, 0.05]);
  if (pen.pixel > 60) for (const k of [-0.33, -0.29]) pen.line(light(look, scarf, 0.6), 0.016, [0.115, k], [0.2, k]);
  arms.forEach((lift, i) => {
    const side = i ? 1 : -1;
    const angle = Math.PI / 2 - lift * (Math.PI / 2);
    const [sx, sy] = [side * 0.27, -0.49];
    const tip: Dot = [sx + side * Math.cos(angle) * 0.28, sy + Math.sin(angle) * 0.28];
    pen.limb(coat, [[sx, sy], [mix(sx, tip[0], 0.55) + side * 0.03, mix(sy, tip[1], 0.55)], tip], [0.05, 0.062, 0.025]);
  });
  if (hat === 'bobble') {
    pen.form(hatColor, (c) => {
      c.moveTo(-0.21, -0.87);
      c.bezierCurveTo(-0.2, -1.14, 0.2, -1.14, 0.21, -0.87);
      c.closePath();
    });
    pen.limb(light(look, hatColor, 0.5), [[-0.21, -0.88], [0.21, -0.88]], [0.032, 0.032]);
    pen.ball(light(look, hatColor, 0.5), 0, -1.1, 0.055);
  } else if (hat === 'cap') {
    pen.form(hatColor, (c) => {
      c.moveTo(-0.21, -0.87);
      c.bezierCurveTo(-0.18, -1.1, 0.18, -1.1, 0.21, -0.87);
      c.closePath();
    });
    pen.limb(hatColor, [[0, -0.88], [(face || 1) * 0.32, -0.86]], [0.03, 0.02]);
  } else if (hat === 'night') {
    pen.blob(hatColor, [[-0.21, -0.86], [-0.14, -1.05], [0.1, -1.16], [0.38, -1], [0.42, -0.8], [0.3, -0.92], [0.21, -0.86], [0, -0.9]]);
    pen.ball(light(look, hatColor, 0.6), 0.42, -0.77, 0.05);
  } else if (hat === 'cook') {
    for (const [a, b] of [[-0.12, -1.07], [0.12, -1.07], [0, -1.12]]) pen.ball(look.pale, a, b, 0.11);
    pen.box(look.pale, -0.15, -1.03, 0.3, 0.14, 0.02);
  } else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(hatColor, [[0, -0.98], [side * 0.15, -1.07], [side * 0.15, -0.9]]);
}

// ── Coats of cats ─────────

/** Ten different cats */
function catCoats(look: Look): Coat[] {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
  const cream = single ? by(0.86) : lerpColor(near(look, 40, 0.84), white, 0.4);
  const [ginger, grey, brown] = single ? [by(0.66), by(0.46), by(0.3)] : [near(look, 26, 0.6), by(0.52), near(look, 22, 0.36)];
  const [lime, sky] = single ? [white, by(0.75)] : [near(look, 70, 0.72), near(look, 195, 0.74)];
  return [
    { base: ginger, mark: lerpColor(ginger, ink, 0.34), second: white, belly: cream, eye: lime, kind: 'tabby' },
    { base: lerpColor(ink, brown, 0.3), mark: ink, second: grey, belly: white, eye: lime, kind: 'bib' },
    { base: white, mark: lerpColor(ink, brown, 0.35), second: ginger, belly: white, eye: sky, kind: 'patches' },
    { base: grey, mark: lerpColor(grey, ink, 0.4), second: white, belly: lerpColor(grey, white, 0.55), eye: lime, kind: 'plain' },
    { base: cream, mark: brown, second: brown, belly: cream, eye: sky, kind: 'mask' },
    { base: lerpColor(ginger, cream, 0.5), mark: brown, second: brown, belly: cream, eye: sky, kind: 'spots' },
    { base: white, mark: ginger, second: ginger, belly: white, eye: sky, kind: 'cap' },
    { base: brown, mark: lerpColor(brown, ink, 0.45), second: cream, belly: lerpColor(brown, cream, 0.55), eye: lime, kind: 'tabby' },
  ];
}

/** A coat that can be seen in front of a wall */
const distinctCoat = (coats: readonly Coat[], roll: number, behind: string): Coat => {
  const shown = coats.filter(({ base }) => contrastRatio(base, behind) >= 1.5);
  return pick(shown.length > 0 ? shown : coats, roll);
};

// ── Doors. A door has a radius of one. ─────────

interface House {
  look: Look;
  line: string;
  white: string;
  gold: string;
  wood: string;
  night: string;
  sea: string;
  leaf: string;
  warm: string;
  pink: string;
  paints: readonly string[];
  coats: readonly Coat[];
}

/** The leaf of a door, in one of six plain plans */
function doorLeaf(pen: Pen, plan: number, [a, b, c]: readonly [string, string, string], gold: string) {
  pen.ball(a, 0, 0, 1);
  pen.clip((d) => d.arc(0, 0, 0.985, 0, TAU), () => {
    if (plan === 0) for (const [r, color] of [[0.78, b], [0.56, a], [0.32, c]] as const) pen.disc(color, 0, 0, r);
    else if (plan === 1) for (let i = -2; i <= 2; i++) pen.flat(i % 2 ? c : b, i * 0.4 - 0.1, -1, 0.2, 2);
    else if (plan === 2) for (let i = 0; i < 6; i++) pen.form(b, (d) => {
      d.moveTo(0, 0);
      d.arc(0, 0, 1.1, (i * TAU) / 6, (i * TAU) / 6 + TAU / 12);
      d.closePath();
    }, 0);
    else if (plan === 3) {
      pen.flat(b, -1, 0, 2, 1);
      pen.form(c, (d) => d.arc(0, 0, 0.5, Math.PI, 0), 0);
      pen.form(a, (d) => d.arc(0, 0, 0.5, 0, Math.PI), 0);
    } else if (plan === 4) pen.form(b, starAt(0, 0, 0.86, 8, 0.6), 0);
    else for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) if (wrap(i + j, 2) === 0) pen.facet(i % 2 ? c : b, [i * 0.4 - 0.32, j * 0.4], [i * 0.4, j * 0.4 - 0.32], [i * 0.4 + 0.32, j * 0.4], [i * 0.4, j * 0.4 + 0.32]);
  });
  if (plan === 4) pen.disc(c, 0, 0, 0.3);
  pen.stroke(deep(pen.look, a, 0.5), 0.02, (d) => d.arc(0, 0, 0.86, 0, TAU));
  pen.ball(gold, 0.68, 0.02, 0.09, undefined, 0, 0.03);
}

/** What lives behind them. The floor inside is at y = 0.62. */
const ROOMS: readonly ((pen: Pen, house: House, own: readonly number[]) => void)[] = [
  // A whale has no room for more than one eye
  (pen, { look, sea, white }) => {
    const skin = lerpColor(sea, look.ink, 0.25);
    pen.flat(skin, -1, -1, 2, 2);
    pen.form(lerpColor(skin, white, 0.72), (c) => {
      c.moveTo(-1, 0.52);
      c.quadraticCurveTo(0, 0.86, 1, 0.42);
      c.lineTo(1, 1);
      c.lineTo(-1, 1);
      c.closePath();
    }, 0.025);
    for (const x of [-0.5, -0.1, 0.3, 0.7]) pen.line(deep(look, skin, 0.3), 0.03, [x, 0.76 - Math.abs(x) * 0.12], [x + 0.06, 1]);
    pen.ball(white, 0.08, -0.08, 0.4, 0.34, 0, 0.04);
    pen.disc(look.single ? lerpColor(look.ink, look.pale, 0.45) : near(look, 30, 0.5), 0.14, -0.05, 0.24);
    pen.disc(look.ink, 0.16, -0.04, 0.15);
    pen.disc(white, 0.1, -0.12, 0.055);
    pen.form(deep(look, skin, 0.2), (c) => {
      c.moveTo(-0.38, -0.12);
      c.bezierCurveTo(-0.26, -0.56, 0.42, -0.56, 0.54, -0.12);
      c.quadraticCurveTo(0.08, -0.36, -0.38, -0.12);
    }, 0.03);
    for (const [x, y, r] of [[-0.64, -0.36, 0.07], [-0.74, -0.1, 0.045], [-0.52, -0.6, 0.05]]) pen.disc(lerpColor(skin, white, 0.35), x, y, r);
  },
  // Only painted: hills, a road, and the paint runs over the frame
  (pen, { look, white, leaf, gold, warm, sea }) => {
    pen.flat(lerpColor(sea, white, 0.62), -1, -1, 2, 2);
    pen.disc(gold, -0.36, -0.34, 0.26);
    for (let i = 0; i < 8; i++) pen.line(gold, 0.05, polar(0.34, (i * TAU) / 8, -0.36, -0.34), polar(0.44, (i * TAU) / 8, -0.36, -0.34));
    pen.disc(lerpColor(leaf, white, 0.2), 0.6, 0.82, 0.9, 0.7);
    pen.disc(leaf, -0.6, 0.95, 0.95, 0.68);
    pen.facet(lerpColor(warm, white, 0.55), [0.06, 0.32], [0.14, 0.32], [0.5, 1.1], [-0.4, 1.1]);
    pen.line(look.ink, 0.03, [0.38, -0.4], [0.47, -0.32], [0.56, -0.42]);
    pen.line(look.ink, 0.03, [0.1, -0.56], [0.17, -0.5], [0.24, -0.57]);
  },
  // Another door, and another
  (pen, { look, wood, gold, paints, white, night }) => {
    pen.flat(night, -1, -1, 2, 2);
    [0.8, 0.56, 0.36, 0.2].forEach((r, i) => {
      const color = cycle(paints, i, 0.1);
      pen.ball(i % 2 ? gold : wood, 0, 0.05 * i, r, undefined, 0, 0.03);
      pen.ball(i === 3 ? white : distinct(i % 2 ? gold : wood, [color, look.ink], 60), 0, 0.05 * i, r * 0.84, undefined, 0, 0.02);
      if (i < 3) pen.ball(gold, r * 0.7, 0.05 * i, r * 0.07, undefined, 0, 0.015);
    });
  },
  // A cat that has moved in
  (pen, { look, warm, coats, pink, wood }, own) => {
    pen.flat(warm, -1, -1, 2, 2);
    pen.flat(lerpColor(wood, look.ink, 0.2), -1, 0.62, 2, 1);
    pen.disc(lerpColor(warm, look.pale, 0.35), 0, -0.1, 0.72);
    pen.at(-0.04, 0.72, 1.16, (p) => cat(p, look, distinctCoat(coats, own[0], warm), 'sit', 'awake', pink), 0, false, 0.02);
  },
  // Night, with a sheep on the moon
  (pen, { look, night, gold, white }) => {
    pen.flat(night, -1, -1, 2, 2);
    pen.form(gold, (c) => {
      c.arc(0, 0.12, 0.66, -0.5, Math.PI + 0.5);
      c.quadraticCurveTo(-0.1, 0.62, 0.58, -0.2);
      c.closePath();
    }, 0.03);
    pen.at(-0.02, 0.3, 0.86, (p) => drawBeast(p, { kind: 'sheep', coat: white, mark: white, belly: white, dark: lerpColor(look.ink, look.pale, 0.2) }, 'lie', 'sleep'), 0, false, 0.02);
    for (const [x, y, r] of [[-0.5, -0.5, 0.1], [0.46, -0.6, 0.12], [0.02, -0.72, 0.07], [0.74, -0.2, 0.07]]) pen.form(gold, starAt(x, y, r), 0);
  },
  // Under water
  (pen, { look, sea, white, warm, gold, leaf }) => {
    pen.flat(lerpColor(sea, white, 0.25), -1, -1, 2, 2);
    pen.disc(gold, 0, 1.1, 1.1, 0.46);
    for (const [x, h] of [[-0.6, 0.9], [-0.42, 0.6], [0.66, 0.8]]) pen.limb(leaf, [[x, 0.82], [x + 0.1, 0.82 - h * 0.35], [x - 0.06, 0.82 - h * 0.7], [x + 0.03, 0.82 - h]], [0.07, 0.07, 0.06, 0.02], 0.02);
    for (const [x, y, s, color] of [[0.08, -0.2, 0.42, warm], [-0.24, 0.36, 0.26, white]] as const) pen.at(x, y, s, (p) => {
      p.poly(color, [[-0.7, 0], [-1.3, -0.5], [-1.15, 0], [-1.3, 0.5]]);
      p.ball(color, 0, 0, 1, 0.66);
      for (const dx of [-0.35, 0.1]) p.flat(look.ink, dx, -0.6 + Math.abs(dx + 0.1) * 0.2, 0.16, 1.2 - Math.abs(dx + 0.1) * 0.4);
      p.ball(look.pale, 0.56, -0.14, 0.17);
      p.disc(look.ink, 0.6, -0.13, 0.09);
    }, 0, false, 0.05);
    for (const [x, y, r] of [[0.6, -0.42, 0.07], [0.66, -0.62, 0.05], [0.56, -0.74, 0.035]]) pen.stroke(white, 0.03, (c) => c.arc(x, y, r, 0, TAU));
  },
  // A lady with a cake
  (pen, { look, paints, gold, white, wood, warm, leaf }, own) => {
    const wall = lerpColor(leaf, white, 0.3);
    pen.flat(wall, -1, -1, 2, 2);
    for (let i = -3; i <= 3; i++) pen.flat(lerpColor(leaf, white, 0.45), i * 0.3 - 0.06, -1, 0.12, 2);
    pen.flat(wood, -1, 0.7, 2, 1);
    const wear = { ...wearOf(look, () => own[1], wall, paints), style: 2, legs: 'skirt' as const, build: 1.3 };
    actor(pen, wear, { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.13, -0.56], [0.13, -0.56]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'laugh' }, 0, 0.98, 1.72);
    pen.box(white, -0.34, 0.0, 0.68, 0.06, 0.03);
    pen.box(warm, -0.25, -0.22, 0.5, 0.22, 0.04);
    for (const x of [-0.16, 0, 0.16]) {
      pen.line(white, 0.03, [x, -0.22], [x, -0.33]);
      pen.disc(gold, x, -0.37, 0.035, 0.05);
    }
  },
  // A cow in the parlour
  (pen, { look, white, pink, leaf, wood }, own) => {
    pen.flat(lerpColor(pink, white, 0.35), -1, -1, 2, 2);
    pen.disc(leaf, 0, 1.15, 1.2, 0.5);
    pen.at(-0.16, 0.08, 0.5, (p) => beastHead(p, { kind: own[2] < 0.5 ? 'cow' : 'pig', coat: own[2] < 0.5 ? white : pink, mark: lerpColor(wood, look.ink, 0.5), belly: lerpColor(pink, white, 0.4), dark: lerpColor(wood, look.ink, 0.3), patches: true }, 'happy'), 0, false, 0.05);
  },
  // Ice, with somebody who feels the heat coming in
  (pen, { look, white, sea, gold, warm }) => {
    pen.flat(lerpColor(sea, white, 0.4), -1, -1, 2, 2);
    pen.poly(white, [[-1, 0.3], [-0.62, -0.3], [-0.3, 0.16], [0.16, -0.5], [0.6, 0.1], [1, -0.2], [1, 1], [-1, 1]], 0.02);
    pen.flat(white, -1, 0.5, 2, 1);
    pen.at(0, 0.84, 1.36, (p) => penguin(p, { coat: lerpColor(look.ink, sea, 0.2), belly: white, bill: gold, scarf: warm, hat: 'bobble', hatColor: warm }, { arms: [0.3, 1.3], mood: 'laugh' }), 0, false, 0.02);
  },
  // Stairs down to a light
  (pen, { look, night, gold, white }) => {
    pen.flat(night, -1, -1, 2, 2);
    for (let i = 0; i < 6; i++) pen.flat(lerpColor(lerpColor(gold, white, 0.3), night, i * 0.13), -0.9 + i * 0.1, 0.72 - i * 0.2, 1.8 - i * 0.2, 0.2);
    for (let i = 0; i < 6; i++) pen.flat(lerpColor(look.ink, night, 0.4), -0.9 + i * 0.1, 0.88 - i * 0.2, 1.8 - i * 0.2, 0.05);
    pen.form(gold, (c) => {
      c.moveTo(-0.2, -0.38);
      c.lineTo(-0.2, -0.6);
      c.arc(0, -0.6, 0.2, Math.PI, 0);
      c.lineTo(0.2, -0.38);
      c.closePath();
    }, 0.02);
    pen.limb(look.ink, [[0, -0.38], [0, -0.52]], [0.05, 0.035], 0);
    pen.disc(look.ink, 0, -0.6, 0.045);
  },
  // Somebody with eight arms was in the bath
  (pen, { look, white, warm, sea, paints }) => {
    pen.flat(lerpColor(white, sea, 0.2), -1, -1, 2, 2);
    for (let j = -3; j < 3; j++) for (let i = -3; i < 3; i++) if (wrap(i + j, 2)) pen.flat(lerpColor(white, sea, 0.36), i * 0.34, j * 0.34, 0.34, 0.34);
    const skin = distinct(white, [warm, ...paints], 80);
    for (const s of [-1, 1]) {
      pen.limb(skin, [[s * 0.2, 0.3], [s * 0.62, 0.24], [s * 0.7, -0.24], [s * 0.5, -0.42]], [0.13, 0.12, 0.09, 0.04]);
      pen.limb(skin, [[s * 0.1, 0.4], [s * 0.46, 0.56], [s * 0.66, 0.44]], [0.13, 0.1, 0.05]);
    }
    pen.blob(skin, [[0, -0.66], [0.36, -0.5], [0.4, -0.12], [0.26, 0.4], [-0.26, 0.4], [-0.4, -0.12], [-0.36, -0.5]]);
    for (const s of [-1, 1]) {
      pen.ball(look.pale, s * 0.16, -0.08, 0.11, 0.12, 0, 0.02);
      pen.disc(look.ink, s * 0.14, -0.06, 0.055, 0.075);
    }
    pen.arc(look.ink, 0.035, 0, 0.1, 0.12, 0.3, Math.PI - 0.3);
    pen.box(distinct(skin, [sea, ...paints], 80), -1, 0.46, 2, 0.6, 0, 0.03);
    for (const [x, y, r] of [[-0.6, 0.44, 0.14], [-0.34, 0.48, 0.12], [-0.06, 0.44, 0.13], [0.24, 0.48, 0.13], [0.52, 0.43, 0.15]]) pen.ball(white, x, y, r, undefined, 0, 0.018);
  },
  // A wood, and it looks back
  (pen, { look, leaf, night, gold, white }) => {
    pen.flat(night, -1, -1, 2, 2);
    for (const [x, y, turn, tone] of [[-0.7, 0.7, 0.5, 0], [0.7, 0.66, -0.5, 0], [-0.86, 0.02, 1.2, 0.2], [0.86, 0.06, -1.2, 0.2], [-0.6, -0.72, 2.3, 0], [0.6, -0.72, -2.3, 0], [0, 1.02, 0, 0.25]] as const) pen.at(x, y, 0.72, (p) => {
      p.blob(lerpColor(leaf, white, tone), [[0, 0.1], [-0.26, -0.3], [-0.16, -0.7], [0, -0.95], [0.16, -0.7], [0.26, -0.3]]);
      p.line(deep(look, leaf, 0.4), 0.035, [0, 0], [0, -0.8]);
    }, turn, false, 0.03);
    for (const [x, y, r] of [[-0.22, -0.2, 0.11], [0.1, 0.16, 0.08], [0.34, -0.34, 0.07]]) for (const s of [0, 1]) {
      pen.disc(gold, x + s * r * 2.3, y, r);
      pen.disc(look.ink, x + s * r * 2.3 + r * 0.15, y, r * 0.42, r * 0.7);
    }
  },
];

/** He has measured the door twice */
function squareGuest(pen: Pen, coat: string, trim: string, skin: string, hat: string) {
  const { look } = pen;
  for (const s of [-1, 1]) {
    pen.box(look.ink, s * 0.13 - 0.07, -0.16, 0.14, 0.16, 0);
    pen.box(coat, s * 0.29 - 0.05, -0.5, 0.1, 0.3, 0);
    pen.box(skin, s * 0.29 - 0.045, -0.22, 0.09, 0.08, 0);
  }
  pen.box(coat, -0.24, -0.56, 0.48, 0.42, 0);
  pen.flat(trim, -0.03, -0.55, 0.06, 0.4);
  for (const y of [-0.46, -0.34, -0.22]) pen.flat(trim, 0.08, y, 0.05, 0.05);
  pen.box(skin, -0.19, -0.92, 0.38, 0.36, 0);
  pen.box(hat, -0.25, -0.98, 0.5, 0.07, 0);
  pen.box(hat, -0.16, -1.16, 0.32, 0.19, 0);
  for (const s of [-1, 1]) pen.flat(look.ink, s * 0.08 - 0.022, -0.8, 0.044, 0.07);
  pen.flat(look.ink, -0.06, -0.65, 0.12, 0.024);
}

// scheme-mode: semantic — foregrounds for the doors and the walls, bg tints the walls
export const roundDoorVisitors: PatternGenerator = {
  name: 'round-door-visitors',
  displayName: 'Round Door Visitors',
  description:
    'Behind every round door lives somebody else: the whale can only show one eye, one door is painted on the wall, one opens to another door, and a very square guest has been waiting outside for a while.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const doorSize = getParam(options, paramDefs, 'doorSize');
    const crowd = getParam(options, paramDefs, 'visitors');
    const openShare = getParam(options, paramDefs, 'openDoors');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.355, 66);
    const [slideX, slideY, firstRoom, firstColor, firstGuest] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY, line, paints } = openStage(ctx, options, look, unit, 0.01);

    const by = (level: number) => lerpColor(ink, pale, level);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    const house: House = {
      look,
      line,
      white,
      gold: single ? by(0.76) : near(look, 46, 0.72),
      wood: single ? by(0.42) : near(look, 26, 0.44),
      night: single ? by(0.14) : lerpColor(near(look, 235, 0.22), ink, 0.2),
      sea: single ? by(0.4) : near(look, 205, 0.46),
      leaf: single ? by(0.5) : near(look, 140, 0.44),
      warm: single ? by(0.6) : near(look, 12, 0.54),
      pink: single ? by(0.75) : near(look, 350, 0.72),
      paints,
      coats: catCoats(look),
    };
    // Two walls in turn, both quiet
    const wallColor = single ? by(night ? 0.14 : 0.94) : cycle(look.brights, 0, firstColor);
    const wallOther = single ? by(night ? 0.22 : 0.84) : cycle(look.brights, 1, firstColor);
    const walls = single ? [wallColor, wallOther] : [toned(look, lerpColor(bg, wallColor, 0.3), night ? 0.24 : 0.88), toned(look, lerpColor(bg, wallOther, 0.34), night ? 0.32 : 0.8)];

    const across = 1.06;
    const down = 1.1;
    const offX = (slideX - 0.5) * across * 0.6;
    const offY = (slideY - 0.5) * down * 0.5;
    const radius = 0.405 * (0.35 + doorSize * 0.65);
    const [from, to] = [Math.floor((-halfX - offX) / across) - 1, Math.ceil((halfX - offX) / across) + 1];
    for (let row = Math.floor((-halfY - offY) / down); row * down + offY - down / 2 < halfY; row++) {
      const y = row * down + offY;
      for (let col = from; col <= to; col++) {
        const x = col * across + offX;
        pen.flat(walls[wrap(col + row, 2)], x - across / 2, y - down / 2, across + 0.01, down + 0.01);
      }
      pen.flat(lerpColor(walls[0], line, 0.5), -halfX - 0.1, y + 0.5, halfX * 2 + 0.2, 0.05);
      for (let col = from; col <= to; col++) {
        const x = col * across + offX;
        if (Math.abs(x) > halfX + 0.62) continue;
        const own = rolls(placeAt(row, col), 14);
        const serial = col + row * 5 + Math.floor(firstRoom * ROOMS.length);
        const kind = wrap(serial, ROOMS.length);
        const wall = walls[wrap(col + row, 2)];
        const color = cycle(paints, col + row * 2, firstColor + 0.2);
        const second = distinct(color, [cycle(paints, col + row * 2 + 1, firstColor + 0.2), ...paints, white], 85);
        const third = distinct(second, [white, house.gold, ink], 85);
        const frame = distinct(wall, [cycle(paints, col + row * 2 + 2, firstColor), ...paints, ink], 85);
        const flip = wrap(col, 2) === 1;
        pen.at(x, y, 1, (p) => {
          p.ball(frame, 0, 0, radius + 0.045);
          for (let i = 0; i < 12; i++) p.disc(lerpColor(frame, white, 0.55), ...polar(radius + 0.024, (i * TAU) / 12), 0.011);
          const open = own[0] < openShare;
          if (!open) {
            p.at(0, 0, radius, (q) => doorLeaf(q, Math.floor(own[1] * 6), [color, second, third], house.gold), 0, false, 0.025);
            return;
          }
          p.clip((c) => c.arc(0, 0, radius, 0, TAU), () => p.at(0, 0, radius, (q) => ROOMS[kind](q, house, own.slice(2, 6)), 0, false, 0.025));
          p.stroke(line, 0.012, (c) => c.arc(0, 0, radius, 0, TAU));
          if (kind === 1) {
            // Wet paint
            for (const [dx, len] of [[-0.2, 0.07], [-0.05, 0.12], [0.12, 0.08]]) p.limb(house.leaf, [[dx, radius * 0.86], [dx, radius + len]], [0.02, 0.024], 0.008);
            p.at(-0.42, 0.52, 0.16, (q) => {
              q.box(lerpColor(ink, pale, 0.7), -0.4, -0.7, 0.8, 0.7, 0.05);
              q.box(house.leaf, -0.4, -0.7, 0.8, 0.22, 0.05);
              q.limb(house.wood, [[0.1, -0.6], [0.5, -1.3]], [0.06, 0.06]);
            }, 0, false, 0.06);
            return;
          }
          // The leaf is swung to the side, or only half way
          const half = own[6] < 0.22 && kind !== 0;
          const rx = half ? radius * 0.3 : 0.075;
          p.ctx.save();
          p.ctx.translate(half ? -radius + rx : -radius - 0.035 - rx * 0.6, 0);
          p.ctx.scale(rx / radius, 1);
          p.at(0, 0, radius, (q) => doorLeaf(q, Math.floor(own[1] * 6), [color, second, third], house.gold), 0, true, 0.03);
          p.ctx.restore();
        }, 0, flip);
      }
      // Who comes to see them
      for (let col = from; col <= to; col++) {
        const x = (col + 0.5) * across + offX;
        if (Math.abs(x) > halfX + 0.3) continue;
        const own = rolls(placeAt(row, col, 1), 8);
        const what = wrap(col + row * 3 + Math.floor(firstGuest * 7), 7);
        const floor = y + 0.52;
        const behind = walls[0];
        const mirror = own[1] < 0.5;
        if (what === 3) {
          pen.at(x, floor, 0.46, (p) => squareGuest(p, distinct(behind, [cycle(paints, col, firstColor), ...paints, ink], 100), white, pick(look.skins, own[2]), distinct(behind, [ink, pale], 100)), 0, false, 0.022);
          continue;
        }
        if (own[0] > crowd) continue;
        if (what === 5) {
          pen.at(x, floor, 0.34, (p) => drawMouse(p, mouseWear(look, own[2], paints), { hip: [0, -0.27], neck: [0.02, -0.57], hands: [[0.3, -0.5], [0.26, -0.4]], feet: [[0.08, 0], [-0.1, 0]] }), 0, mirror, 0.03);
          continue;
        }
        const wear = wearOf(look, placeAt(row, col, 2), behind, paints);
        wear.hat = pick(['none', 'top', 'none', 'straw', 'scarf', 'cap'] as const, own[3]);
        const gift = distinct(wear.top, [cycle(paints, col + 1, firstColor), ...paints, white], 80);
        const present = (p: Pen) => {
          p.box(gift, -0.08, -0.16, 0.22, 0.2, 0.01);
          p.flat(third2, 0.015, -0.16, 0.035, 0.2);
          for (const s of [-1, 1]) p.poly(third2, [[0.03, -0.16], [0.03 + s * 0.08, -0.24], [0.03 + s * 0.09, -0.16]]);
        };
        const third2 = distinct(gift, [white, house.gold, ink], 80);
        const flowers = (p: Pen) => {
          for (const [dx, dy] of [[-0.05, -0.2], [0.04, -0.25], [0.11, -0.18]]) {
            p.line(house.leaf, 0.02, [0, 0.05], [dx, dy]);
            p.ball(gift, dx, dy, 0.045);
            p.disc(house.gold, dx, dy, 0.018);
          }
        };
        const child = own[4] < 0.25;
        const act = Math.floor(own[5] * 4);
        const pose: Pose = [{ ...STANCES.carry, feet: [[-0.08, 0], [0.07, 0]] as [Dot, Dot], mood: 'smile' as const }, { ...STANCES.look, hands: [[0.1, -0.5], [0.22, -0.66]] as [Dot, Dot] }, STANCES.wave, { ...STANCES.point, mood: 'open' as const }][act];
        actor(pen, child ? young(look, wear) : wear, pose, x, floor, child ? 0.36 : 0.45, mirror, { held: [null, act === 0 ? present : act === 1 ? flowers : null] });
      }
    }
    ctx.restore();
  },
};
