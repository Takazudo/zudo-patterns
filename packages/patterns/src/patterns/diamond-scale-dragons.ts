import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dragonSize', label: 'Dragon Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'scalePlans', label: 'Scale Plans', min: 2, max: 8, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'polishers', label: 'Polishers', min: 0.35, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── Poses for people ─────────

const STANCES = {
  reach: { hip: [0, -0.46], neck: [0.04, -0.77], hands: [[0.2, -1.03], [0.28, -0.96]], feet: [[-0.1, 0], [0.08, 0]] },
  sitFront: { hip: [0, -0.28], neck: [0, -0.6], hands: [[-0.12, -0.32], [0.12, -0.32]], feet: [[-0.1, 0], [0.1, 0]], face: 0 },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.16, -1.0], [0.18, -0.8]], feet: [[0.12, -0.14], [0.06, 0]] },
} satisfies Record<string, Pose>;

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

// ── Dragons ─────────

/** A place on the back line, with the direction and the half width of the body there */
interface Joint {
  x: number;
  y: number;
  heading: number;
  wide: number;
  /** Way along the body, in rows of scales */
  row: number;
}

/** Follows a body from the tail to the neck. Scales get smaller where it is thin. */
function jointsOf(points: readonly Dot[], widths: readonly number[], steps: number, lanes: number): Joint[] {
  const spots = sampleLimb(points, widths, steps);
  let row = 0;
  return spots.map(([x, y, wide], i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(spots.length - 1, i + 1)]];
    if (i) row += Math.hypot(x - spots[i - 1][0], y - spots[i - 1][1]) / ((wide * 2.3) / lanes);
    return { x, y, wide, row, heading: Math.atan2(b[1] - a[1], b[0] - a[0]) };
  });
}

/** Turns "row along, share across" into a place. -1 is the back, 1 the belly. */
function placeOn(joints: readonly Joint[]) {
  return (row: number, across: number): Dot => {
    let hi = joints.findIndex((joint) => joint.row >= row);
    if (hi < 0) hi = joints.length - 1;
    const [a, b] = [joints[Math.max(0, hi - 1)], joints[hi]];
    const t = b.row > a.row ? Math.max(0, Math.min(1, (row - a.row) / (b.row - a.row))) : 0;
    const turn = mix(a.heading, b.heading, t);
    const out = across * mix(a.wide, b.wide, t);
    return [mix(a.x, b.x, t) - Math.sin(turn) * out, mix(a.y, b.y, t) + Math.cos(turn) * out];
  };
}

/** Which of four tones a scale has. `i` counts along the body, `j` across it from the middle. */
const PLANS: readonly ((i: number, j: number) => number)[] = [
  // Rings
  (i) => [0, 0, 1, 1, 2, 2, 3, 3][wrap(i, 8)],
  // Zigzag
  (i, j) => wrap(Math.floor((i + Math.abs(j)) / 2), 4),
  // Eyes in eyes
  (i, j) => Math.min(3, Math.floor((Math.abs(wrap(i, 12) - 6) + Math.abs(j)) / 2)),
  // Stripes along the body
  (_, j) => Math.min(3, Math.abs(j)),
  // Slanted stripes
  (i, j) => wrap(Math.floor((i + j) / 2), 4),
  // Every second one
  (i) => (wrap(i, 2) ? 0 : wrap(i, 4) ? 2 : 3),
  // Stars
  (i, j) => (Math.abs(wrap(i, 8) - 4) + Math.abs(j) === 1 ? 3 : Math.abs(wrap(i, 8) - 4) + Math.abs(j) === 0 ? 2 : wrap(i, 8) === 0 ? 1 : 0),
  // Darker towards the back
  (i, j) => Math.max(0, Math.min(3, 1 + Math.floor((j + wrap(i, 4) / 2) / 1.5))),
];

interface Hide {
  /** Dark to light, the last one is the accent */
  tones: readonly [string, string, string, string];
  belly: string;
  horn: string;
  plan: number;
  lanes: number;
  /** Still round */
  round?: boolean;
}

function scales(pen: Pen, joints: readonly Joint[], { tones, belly, horn, plan, lanes, round }: Hide, first: number) {
  const { look, pixel } = pen;
  const place = placeOn(joints);
  const last = joints[joints.length - 1].row;
  const outline = (c: Ctx) => {
    for (const { x, y, wide, heading } of joints) c.lineTo(x + Math.sin(heading) * wide, y - Math.cos(heading) * wide);
    for (const { x, y, wide, heading } of [...joints].reverse()) c.lineTo(x - Math.sin(heading) * wide, y + Math.cos(heading) * wide);
    c.closePath();
  };
  // A comb of triangles on the back
  pen.form(horn, (c) => {
    for (let i = 3; i + 1.6 < last; i += 2) {
      const [a, b] = [place(i, -0.95), place(i + 1.8, -0.95)];
      const tip = place(i + 0.3, -1.36);
      c.moveTo(...a);
      c.lineTo(...tip);
      c.lineTo(...b);
      c.closePath();
    }
  });
  pen.form(tones[0], outline);
  pen.clip(outline, () => {
    const cells: [number, number][] = [];
    for (let i = -1; i <= last + 1; i++) for (let j = -lanes; j <= lanes; j++) if (wrap(i + j, 2) === 0) cells.push([i, j]);
    const cell = (c: Ctx, i: number, j: number, part: 0 | 1 | 2) => {
      const [back, top, front, low, middle] = [place(i - 1, j / lanes), place(i, (j - 1) / lanes), place(i + 1, j / lanes), place(i, (j + 1) / lanes), place(i, j / lanes)];
      if (round) {
        const r = Math.hypot(front[0] - back[0], front[1] - back[1]) * 0.42;
        const [x, y] = part ? [middle[0] - r * 0.25, middle[1] - r * 0.25] : middle;
        c.moveTo(x + r, y);
        c.arc(x, y, part ? r * 0.4 : r, 0, TAU);
        return;
      }
      c.moveTo(...back);
      if (part < 2) c.lineTo(...top);
      if (part === 1) c.lineTo(...middle);
      else c.lineTo(...front);
      if (part !== 1) c.lineTo(...low);
      c.closePath();
    };
    const fill = (color: string, part: 0 | 1 | 2, wanted: (i: number, j: number) => boolean) => pen.form(color, (c) => {
      for (const [i, j] of cells) if (wanted(i, j)) cell(c, i, j, part);
    }, 0);
    for (const tone of [0, 1, 2, 3]) if (tone || round) fill(tones[tone], 0, (i, j) => PLANS[plan](i + first, j) === tone);
    // Cut like stones: one side in the light, one in the shade
    if (!round) fill(withAlpha(look.ink, 0.17), 2, () => true);
    fill(withAlpha(look.pale, round ? 0.4 : 0.42), 1, () => true);
    if (pixel > 60 && !round) pen.stroke(deep(look, tones[0], 0.45), 0.009, (c) => {
      for (const [i, j] of cells) {
        c.moveTo(...place(i - 1, j / lanes));
        c.lineTo(...place(i, (j - 1) / lanes));
        c.lineTo(...place(i + 1, j / lanes));
      }
    });
    // Belly plates
    pen.form(belly, (c) => {
      for (const { x, y, wide, heading } of joints) c.lineTo(x - Math.sin(heading) * wide * 0.7, y + Math.cos(heading) * wide * 0.7);
      for (const { x, y, wide, heading } of [...joints].reverse()) c.lineTo(x - Math.sin(heading) * wide * 1.1, y + Math.cos(heading) * wide * 1.1);
      c.closePath();
    }, 0.012);
    pen.stroke(deep(look, belly, 0.35), 0.01, (c) => {
      for (let i = 1; i < last; i += 1) {
        c.moveTo(...place(i, 0.7));
        c.lineTo(...place(i + 0.2, 1.05));
      }
    });
  });
}

/** Looks to the right. The neck comes in at (0, 0), the head is about one unit long. */
function dragonHead(pen: Pen, { tones, belly, horn }: Hide, mood: 'happy' | 'awake' | 'proud', mane: string) {
  const { look } = pen;
  const skin = tones[1];
  const bone = lerpColor(horn, '#ffffff', 0.2);
  // Horns and an ear behind
  for (const [dx, shade] of [[0.12, 0.25], [0, 0]] as const) pen.limb(deep(look, bone, shade), [[0.02 + dx, -0.26], [-0.16 + dx, -0.46], [-0.4 + dx, -0.52]], [0.075, 0.055, 0.015]);
  pen.poly(mane, [[-0.02, -0.24], [-0.36, -0.28], [-0.2, -0.12], [-0.42, -0.02], [-0.18, 0.02], [-0.32, 0.2], [0.02, 0.14]]);
  // Lower jaw, mouth, upper jaw
  pen.blob(belly, [[0, 0.06], [0.3, 0.12], [0.62, 0.12], [0.68, 0.2], [0.5, 0.27], [0.2, 0.26], [-0.02, 0.18]]);
  for (const x of [0.36, 0.5]) pen.poly(look.pale, [[x, 0.13], [x + 0.045, 0.03], [x + 0.09, 0.13]], 0.012);
  pen.blob(skin, [[-0.14, 0], [-0.1, -0.24], [0.12, -0.34], [0.34, -0.24], [0.5, -0.14], [0.7, -0.17], [0.84, -0.06], [0.8, 0.08], [0.56, 0.12], [0.3, 0.12], [0.12, 0.2], [-0.06, 0.18]]);
  pen.arc(deep(look, skin, 0.6), 0.024, 0.26, 0, 0.13, 0.5, 2);
  // Three bold stones on the cheek
  for (const [x, y, k] of [[0.0, 0.02, 3], [0.09, -0.08, 2], [-0.02, -0.12, 0]] as const) pen.poly(tones[k], [[x - 0.05, y], [x, y - 0.065], [x + 0.05, y], [x, y + 0.065]], 0.01);
  pen.disc(deep(look, skin, 0.7), 0.71, -0.08, 0.035, 0.026, -0.4);
  pen.limb(tones[2], [[0.12, -0.31], [0.24, -0.33], [0.36, -0.25]], [0.03, 0.045, 0.02]);
  if (mood === 'happy') pen.arc(look.ink, 0.034, 0.25, -0.14, 0.075, Math.PI + 0.2, TAU - 0.2);
  else {
    pen.ball(lerpColor(look.pale, '#ffffff', 0.5), 0.25, -0.17, 0.088, 0.092);
    pen.disc(look.ink, mood === 'proud' ? 0.21 : 0.28, -0.165, 0.045, 0.062);
    pen.disc('#ffffff', mood === 'proud' ? 0.195 : 0.265, -0.19, 0.016);
  }
}

function dragonLeg(pen: Pen, color: string, horn: string, from: Dot, foot: Dot, size: number) {
  const knee = elbow(from, foot, size * 1.05, size * 1.05, 1);
  pen.limb(color, [from, knee, [foot[0], foot[1] - 0.04]], [size * 0.62, size * 0.42, size * 0.3]);
  pen.blob(color, [[foot[0] - 0.09, foot[1] - 0.08], [foot[0] + 0.08, foot[1] - 0.1], [foot[0] + 0.2, foot[1] - 0.03], [foot[0] + 0.18, foot[1]], [foot[0] - 0.09, foot[1]]]);
  for (const dx of [0.03, 0.105, 0.18]) pen.poly(horn, [[foot[0] + dx - 0.026, foot[1] - 0.055], [foot[0] + dx + 0.05, foot[1] + 0.012], [foot[0] + dx - 0.02, foot[1] + 0.012]], 0.01);
}

/** Tail, back, neck. The feet of the big one stand on y = 0.52. */
const SPINES: readonly { points: readonly Dot[]; widths: readonly number[] }[] = [
  { points: [[-1.3, -0.3], [-1.5, -0.32], [-1.56, 0], [-1.18, 0.14], [-0.72, -0.06], [-0.2, -0.16], [0.32, 0.02], [0.78, 0.08], [1.08, -0.18], [1.08, -0.52]], widths: [0.02, 0.06, 0.12, 0.19, 0.27, 0.32, 0.31, 0.26, 0.19, 0.15] },
  { points: [[-1.72, 0.3], [-1.5, 0.38], [-1.2, 0.2], [-0.96, -0.12], [-0.5, -0.2], [-0.02, 0.04], [0.46, 0.1], [0.86, -0.02], [1.1, -0.26], [1.06, -0.56]], widths: [0.02, 0.06, 0.12, 0.2, 0.28, 0.32, 0.3, 0.25, 0.19, 0.15] },
];

// ── Polishing ─────────

function ladder(pen: Pen, color: string, from: Dot, to: Dot, wide: number) {
  const turn = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const far = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const [nx, ny] = [-Math.sin(turn) * wide, Math.cos(turn) * wide];
  for (let i = 0.07; i < far; i += 0.1) {
    const [x, y] = between(from, to, i / far);
    pen.limb(color, [[x - nx, y - ny], [x + nx, y + ny]], [0.011, 0.011], 0.012);
  }
  for (const s of [-1, 1]) pen.limb(color, [[from[0] + nx * s, from[1] + ny * s], [to[0] + nx * s, to[1] + ny * s]], [0.015, 0.015], 0.012);
}

const rag = (color: string) => (pen: Pen) => pen.blob(color, [[-0.06, -0.08], [0.08, -0.1], [0.12, 0.02], [0.05, 0.1], [0.02, 0.05], [-0.06, 0.12], [-0.09, 0]]);

function comb(pen: Pen, color: string) {
  pen.box(color, -0.12, -0.05, 0.2, 0.04, 0.01);
  for (let i = 0; i < 6; i++) pen.flat(color, -0.115 + i * 0.034, -0.02, 0.018, 0.06);
}

function glint(pen: Pen, color: string, x: number, y: number, r: number) {
  pen.form(color, starAt(x, y, r, 4, 0.22), 0);
}

// scheme-mode: semantic — foregrounds in four steps for each dragon, bg tints the hall, gold on the floor
export const diamondScaleDragons: PatternGenerator = {
  name: 'diamond-scale-dragons',
  displayName: 'Diamond Scale Dragons',
  description:
    'Before the evening the dragons have their diamonds polished until one can see oneself in them: one is missing at the elbow and is plastered over, a knight only wants to comb his hair in one, and a small dragon still has round ones.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dragonSize = getParam(options, paramDefs, 'dragonSize');
    const plans = Math.round(getParam(options, paramDefs, 'scalePlans'));
    const crowd = getParam(options, paramDefs, 'polishers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.385 * dragonSize, 72);
    const [slideX, slideY, firstColor, firstPlan, firstStory] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY, line, paints } = openStage(ctx, options, look, unit, 0.014);

    const by = (level: number) => lerpColor(ink, pale, level);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    const gold = single ? by(0.7) : near(look, 46, 0.7);
    const wood = single ? by(0.5) : near(look, 28, 0.52);
    const steel = single ? by(0.76) : near(look, 215, 0.76);
    const wall = single ? by(night ? 0.12 : 0.94) : night ? lerpColor(bg, near(look, 250, 0.24), 0.35) : lerpColor(bg, near(look, 40, 0.84), 0.25);
    const floor = lerpColor(wall, gold, night ? 0.3 : 0.42);

    const hideOf = (serial: number): Hide => {
      const plan = wrap(serial + Math.floor(firstPlan * PLANS.length), plans);
      const base = single ? by([0.3, 0.5, 0.62][wrap(serial, 3)]) : cycle(look.brights, serial, firstColor);
      const other = single ? by(0.9) : cycle(look.brights, serial + 1 + (wrap(serial, 2)), firstColor);
      const tones: Hide['tones'] = [toned(look, base, 0.26), toned(look, base, 0.5), toned(look, base, 0.78), distinct(toned(look, base, 0.5), [toned(look, other, 0.68), gold, white], 100)];
      return { tones, belly: lerpColor(toned(look, base, 0.86), white, 0.45), horn: distinct(wall, [gold, white, ink], 60), plan, lanes: 4 };
    };

    pen.flat(wall, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const [across, down] = [2.92, 1.36];
    const offX = (slideX - 0.5) * across;
    const offY = (slideY - 0.5) * down;
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 1.2 < halfY; row++) {
      const y = row * down + offY;
      if (y + 0.8 < -halfY) continue;
      const way = wrap(row, 2) ? -1 : 1;
      const shift = offX + wrap(row, 3) * across * 0.36;
      const from = Math.floor((-halfX - shift) / across) - 1;
      const to = Math.ceil((halfX - shift) / across) + 1;
      // The floor, with coins that nobody has to polish
      pen.flat(floor, -halfX - 0.1, y + 0.42, halfX * 2 + 0.2, down);
      pen.flat(wall, -halfX - 0.1, y + 0.62, halfX * 2 + 0.2, down);
      pen.flat(lerpColor(floor, line, 0.3), -halfX - 0.1, y + 0.62, halfX * 2 + 0.2, 0.018);

      for (let col = from; col <= to; col++) {
        const x = col * across + shift;
        if (Math.abs(x) > halfX + 1.95) continue;
        const own = rolls(placeAt(row, col), 26);
        const serial = col * 2 + row * 3;
        const story = wrap(col + row + Math.floor(firstStory * 3), 3);
        const hide = hideOf(serial);
        const { points, widths } = SPINES[wrap(col + row, 2)];
        const mane = distinct(hide.tones[1], [hide.tones[3], gold, white], 80);
        const people = [0, 1, 2, 3].map((k) => {
          const wear = wearOf(look, placeAt(row, col, k + 1), wall, paints);
          return { ...wear, hat: pick(['scarf', 'none', 'cap', 'scarf', 'none'] as const, own[k]), top: distinct(hide.tones[1], [wear.top, ...paints, white], 90) };
        });
        const cloth = distinct(hide.tones[1], [white, gold, ink], 110);

        pen.at(x, y, 1, (p) => {
          p.disc(lerpColor(floor, ink, 0.3), -0.1, 0.54, 1.45, 0.05);
          // The two legs on the far side
          for (const [a, b] of [[-0.5, -0.36], [0.62, 0.72]]) dragonLeg(p, deep(look, hide.tones[1], 0.4), deep(look, hide.horn, 0.2), [a, 0.08], [b, 0.5], 0.2);
          // Up on the back
          const joints = jointsOf(points, widths, p.pixel > 90 ? 8 : 5, hide.lanes);
          const spot = (share: number, side: number) => placeOn(joints)(joints[joints.length - 1].row * share, side);
          if (own[4] < crowd) {
            const [bx, by2] = spot(0.66, -1);
            actor(p, people[0], { hip: [-0.1, -0.2], neck: [0.06, -0.46], hands: [[0.3, -0.12], [0.36, -0.06]], feet: [[-0.3, 0.02], [0.02, 0.02]], mood: 'smile' }, bx, by2 + 0.05, 0.46, own[5] < 0.5, { held: [null, rag(cloth)] });
          }
          if (own[6] < crowd * 0.8) {
            const [bx, by2] = spot(0.44, -1);
            actor(p, people[3], { ...STANCES.sitFront, mood: 'laugh', hands: [[-0.2, -0.78], [0.12, -0.3]] }, bx, by2 + 0.14, 0.42, own[7] < 0.5, { held: [rag(cloth), null] });
          }
          // Tuft at the end of the tail
          const [tx, ty] = points[0];
          const tail = Math.atan2(points[0][1] - points[1][1], points[0][0] - points[1][0]);
          p.at(tx, ty, 1, (q) => q.poly(mane, [[-0.03, -0.05], [0.1, -0.13], [0.26, 0], [0.1, 0.13], [-0.03, 0.05]]), tail);
          scales(p, joints, hide, 0);
          const [hx, hy] = points[points.length - 1];
          p.at(hx + 0.02, hy - 0.06, 0.8, (q) => dragonHead(q, hide, own[8] < 0.45 ? 'happy' : own[8] < 0.75 ? 'awake' : 'proud', mane));
          for (const [i, [a, b, s]] of ([[-0.66, -0.56, 0.27], [0.5, 0.52, 0.24]] as const).entries()) {
            dragonLeg(p, hide.tones[1], hide.horn, [a, 0.12], [b, 0.54], s);
            const [ex, ey, r] = [a + (i ? 0.02 : 0.03), 0.14, i ? 0.1 : 0.12];
            const stone = (k: number): Dot[] => [[ex - r * k, ey], [ex, ey - r * 1.15 * k], [ex + r * k, ey], [ex, ey + r * 1.15 * k]];
            if (i && story === 0) {
              // Only a hole and a plaster
              p.poly(deep(look, hide.tones[0], 0.5), stone(1.15));
              const skin = single ? by(0.86) : near(look, 25, 0.76);
              for (const turn of [0.6]) p.at(ex, ey, 1, (q) => {
                q.box(skin, -0.17, -0.052, 0.34, 0.104, 0.05);
                q.flat(lerpColor(skin, white, 0.5), -0.055, -0.052, 0.11, 0.104);
                for (const dx of [-0.12, -0.09, 0.09, 0.12]) q.disc(deep(look, skin, 0.4), dx, 0, 0.011);
              }, turn);
            } else {
              p.poly(hide.tones[3], stone(1));
              p.facet(withAlpha(white, 0.45), [ex - r, ey], [ex, ey - r * 1.15], [ex, ey]);
            }
          }

          if (story === 1) {
            // One stone is large enough for a face
            const [mx, my] = [0.0, -0.06];
            p.poly(gold, [[mx - 0.25, my], [mx, my - 0.3], [mx + 0.25, my], [mx, my + 0.3]]);
            const glass: Dot[] = [[mx - 0.2, my], [mx, my - 0.24], [mx + 0.2, my], [mx, my + 0.24]];
            const knight: Wear = { ...people[2], top: steel, low: deep(look, steel, 0.25), trim: deep(look, steel, 0.45), shoe: deep(look, steel, 0.5), cloth: 3, legs: 'trousers', sleeve: 0.95, hat: 'none', style: pick([1, 4, 7] as const, own[9]), build: 1.1 };
            p.poly(lerpColor(steel, white, 0.6), glass);
            p.clip((c) => glass.forEach((g) => c.lineTo(...g)), () => {
              p.at(mx + 0.02, my + 0.03, 0.085, (q) => drawHead(q, knight, -1, 'smile'), 0, false, 0.1);
              p.facet(withAlpha(white, 0.5), [mx - 0.16, my - 0.2], [mx - 0.1, my - 0.2], [mx - 0.1, my + 0.2], [mx - 0.16, my + 0.2]);
            });
            actor(p, knight, { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.03, -1.12], [0.22, -0.5]], feet: [[-0.07, 0], [0.07, 0]], arms: [-1, -1], mood: 'smile' }, -0.27, 0.6, 0.6, false, { held: [(q) => comb(q, distinct(knight.hair, [gold, white], 90)), null] });
          } else if (own[10] < crowd) {
            // One on a ladder
            const lean = own[11] < 0.5;
            const lx = lean ? -0.3 : -0.06;
            ladder(p, wood, [lx - 0.2, 0.6], [lx + 0.02, -0.16], 0.055);
            actor(p, people[1], { ...STANCES.climb, hands: [[0.16, -0.86], [0.32, -1.02]], feet: [[0.1, -0.12], [0.04, 0]] }, lx - 0.17, 0.34, 0.5, false, { held: [null, rag(cloth)] });
          }
          if (own[12] < crowd) {
            // One on the floor, with a bucket
            const fx = story === 1 ? -1.12 : 0.98;
            const mirror = story !== 1;
            actor(p, people[2], { ...STANCES.reach, hands: [[0.16, -0.62], [0.3, -0.96]], mood: own[13] < 0.4 ? 'puff' : 'smile' }, fx, 0.6, 0.52, mirror, { held: [null, rag(cloth)] });
            p.poly(steel, [[fx + 0.16, 0.48], [fx + 0.32, 0.48], [fx + 0.3, 0.62], [fx + 0.18, 0.62]]);
            for (const [dx, dy] of [[0.19, 0.47], [0.25, 0.455], [0.3, 0.475]]) p.ball(white, fx + dx, dy, 0.03, 0.026, 0, 0.008);
          }
          for (const [i, share] of [0.42, 0.62, 0.8].entries()) if (own[14 + i] < 0.75) {
            const [gx, gy] = spot(share, -0.35 + own[17 + i] * 0.5);
            glint(p, white, gx, gy, 0.09);
          }
          if (story === 2) {
            // Still small, and still round
            const small: Hide = { ...hideOf(serial + 3), round: true, lanes: 3, plan: 5 };
            p.at(-1.18, 0.4, 0.4, (q) => {
              const body = jointsOf([[-0.95, 0.24], [-0.7, 0.4], [-0.36, 0.2], [0.02, 0.1], [0.3, -0.06], [0.32, -0.36]], [0.03, 0.1, 0.22, 0.27, 0.22, 0.18], 6, 3);
              dragonLeg(q, deep(look, small.tones[1], 0.35), small.horn, [0.16, 0.24], [0.26, 0.54], 0.17);
              scales(q, body, small, 0);
              dragonLeg(q, small.tones[1], small.horn, [-0.22, 0.24], [-0.16, 0.56], 0.2);
              dragonLeg(q, small.tones[1], small.horn, [0.06, 0.24], [0.12, 0.56], 0.17);
              q.at(0.3, -0.46, 1.1, (h) => dragonHead(h, small, 'awake', distinct(small.tones[1], [small.tones[3], gold, white], 80)));
            }, 0, false, 0.024);
          }
        }, 0, way < 0);
      }
    }
    ctx.restore();
  },
};
