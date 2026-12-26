import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boxSize', label: 'Box Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'fort', label: 'Fort (bare to splendid)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'players', label: 'Players', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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

/** A tint of the background: `by` of a colour, a little lighter or darker than the paper itself */
const tint = (look: Look, color: string, by: number, level?: number) => (level === undefined ? lerpColor(look.bg, color, by) : toned(look, lerpColor(look.bg, color, by), level));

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

/** Puts a person on the ground at a place, `size` units tall */
const actor = (pen: Pen, wear: Wear, pose: Pose, x: number, y: number, size: number, mirror = false, extra?: Extras, turn = 0) => pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), turn, mirror, 0.05);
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

// ── Cardboard. A box stands on its lower left corner and goes back to the upper right. ─────────

type Crayon = 'sun' | 'fish' | 'house' | 'flower' | 'spiral' | 'cat' | 'none';
interface BoxOptions {
  depth?: number;
  /** Shade of the cardboard, from 0 to 2 */
  tone?: number;
  open?: boolean;
  tape?: boolean;
  /** Teeth like on a castle wall */
  teeth?: number;
  crayon?: Crayon;
  /** Cut openings: middle, bottom, width, height, round top */
  holes?: readonly (readonly [number, number, number, number, boolean?])[];
}

interface Yard {
  pen: Pen;
  look: Look;
  line: string;
  paints: readonly string[];
  board: readonly string[];
  /** Splendour from 0 to 1 */
  fort: number;
  crowd: number;
  /** A child; `k` tells them apart and gives the order in which they join */
  child: (k: number, pose: Pose, x: number, y: number, mirror?: boolean, change?: Partial<Wear>, extra?: Extras, size?: number) => void;
  cloths: (k: number) => { kind: Cloth; colors: [string, string, string] };
}

const CHILD = 0.53;

function crayonOn(pen: Pen, kind: Crayon, colors: readonly string[], x: number, y: number, r: number) {
  const [a, b, c] = [colors[0], colors[1 % colors.length], colors[2 % colors.length]];
  const w = 0.13;
  pen.at(x, y, r, (p) => {
    if (kind === 'sun') {
      p.arc(a, w, 0, 0, 0.42, 0, TAU);
      for (let i = 0; i < 9; i++) p.line(a, w, polar(0.62, (i / 9) * TAU), polar(0.95, (i / 9) * TAU + 0.08));
      p.arc(b, w * 0.8, 0, 0, 0.2, 0.2, 2.9);
    } else if (kind === 'fish') {
      p.curve(a, w, [[-0.5, 0], [0, -0.5], [0.7, -0.08], [0, 0.45], [-0.5, 0], [-0.95, 0.4], [-0.9, -0.4], [-0.5, 0]]);
      p.disc(b, 0.36, -0.1, 0.1);
      p.curve(c, w * 0.8, [[-0.8, 0.8], [-0.3, 0.65], [0.2, 0.85], [0.8, 0.68]]);
    } else if (kind === 'house') {
      p.line(a, w, [-0.6, 0.8], [-0.62, -0.1], [0, -0.8], [0.62, -0.06], [0.6, 0.8], [-0.6, 0.8]);
      p.line(b, w, [-0.16, 0.8], [-0.14, 0.2], [0.2, 0.22], [0.2, 0.8]);
      p.curve(c, w * 0.7, [[0.42, -0.5], [0.5, -0.8], [0.7, -0.9], [0.6, -1.1]]);
    } else if (kind === 'flower') {
      for (let i = 0; i < 6; i++) p.arc(a, w, ...polar(0.42, (i / 6) * TAU, 0, -0.3), 0.2, 0, TAU);
      p.disc(b, 0, -0.3, 0.16);
      p.curve(c, w, [[0, 0.3], [0.06, 0.6], [0, 1]]);
      p.curve(c, w, [[0.04, 0.75], [0.4, 0.5], [0.5, 0.7]]);
    } else if (kind === 'spiral') p.curve(a, w, Array.from({ length: 22 }, (_, i) => polar(0.08 + i * 0.04, i * 0.72)));
    else if (kind === 'cat') {
      p.curve(a, w, [[-0.6, -0.2], [-0.62, -0.9], [-0.25, -0.6], [0.25, -0.6], [0.62, -0.9], [0.6, -0.2], [0.4, 0.4], [-0.4, 0.4]], true);
      for (const s of [-1, 1]) {
        p.disc(b, s * 0.24, -0.14, 0.09);
        p.line(c, w * 0.6, [s * 0.4, 0.1], [s * 0.95, 0.02]);
      }
      p.curve(b, w * 0.7, [[-0.2, 0.1], [0, 0.2], [0.2, 0.1]]);
    }
  });
}

function carton(yard: Yard, x: number, y: number, w: number, h: number, { depth = 0.2, tone = 0, open = false, tape = true, teeth = 0, crayon = 'none', holes = [] }: BoxOptions = {}) {
  const { pen, look, board, line, paints } = yard;
  const [dx, dy] = [depth * 0.62, -depth * 0.42];
  const face = board[tone % board.length];
  const side = deep(look, face, 0.32);
  const top = light(look, face, 0.42);
  const inside = deep(look, face, 0.62);
  pen.at(x, y, 1, (p) => {
    const front = (c: Ctx) => {
      c.moveTo(0, 0);
      c.lineTo(0, -h);
      if (teeth) for (let i = 0; i < teeth * 2 + 1; i++) {
        const [a, b] = [(i / (teeth * 2 + 1)) * w, ((i + 1) / (teeth * 2 + 1)) * w];
        const up = i % 2 ? 0 : 0.075;
        c.lineTo(a, -h - up);
        c.lineTo(b, -h - up);
      }
      c.lineTo(w, -h);
      c.lineTo(w, 0);
      c.closePath();
    };
    p.poly(side, [[w, 0], [w, -h], [w + dx, -h + dy], [w + dx, dy]]);
    if (open || teeth) {
      p.poly(inside, [[0, -h], [w, -h], [w + dx, -h + dy], [dx, -h + dy]]);
      if (open) {
        p.poly(top, [[dx, -h + dy], [w + dx, -h + dy], [w + dx * 0.9, -h + dy - 0.1], [dx * 1.3, -h + dy - 0.11]]);
        p.poly(light(look, side, 0.2), [[w, -h], [w + dx, -h + dy], [w + dx + 0.13, -h + dy + 0.05], [w + 0.12, -h + 0.05]]);
      }
    } else {
      p.poly(top, [[0, -h], [w, -h], [w + dx, -h + dy], [dx, -h + dy]]);
      if (tape) p.facet(light(look, near(look, 45, 0.8), 0.3), [w * 0.42, -h], [w * 0.54, -h], [w * 0.54 + dx, -h + dy], [w * 0.42 + dx, -h + dy]);
    }
    p.form(face, front);
    p.clip(front, () => {
      p.facet(light(look, face, 0.2), [0, 0], [0, -h * 1.2], [w * 0.16, -h * 1.2], [w * 0.05, 0]);
      if (tape && !open && !teeth) p.flat(light(look, near(look, 45, 0.8), 0.3), w * 0.42, -h, w * 0.12, h * 0.24);
      if (p.pixel > 50) for (let i = 1; i < 4; i++) p.line(withAlpha(line, 0.16), 0.006, [w * 0.2 * i, -0.012], [w * 0.2 * i + w * 0.12, -0.012]);
      if (crayon !== 'none') crayonOn(p, crayon, paints, w * 0.5, -h * 0.5, Math.min(w, h) * 0.3);
    });
    if (open) p.poly(light(look, face, 0.24), [[0, -h], [w, -h], [w - 0.05, -h + 0.1], [0.04, -h + 0.11]]);
    for (const [cx, by, hw, hh, round] of holes) {
      const cut = (c: Ctx) => c.roundRect(cx - hw / 2, -by - hh, hw, hh, round ? [hw / 2, hw / 2, 0, 0] : 0.008);
      p.form(inside, cut);
      p.clip(cut, () => p.facet(light(look, face, 0.1), [cx - hw / 2, -by - hh], [cx - hw / 2 + 0.025, -by - hh], [cx - hw / 2 + 0.025, -by], [cx - hw / 2, -by]));
    }
  });
}

function pennant({ pen, line, cloths }: Yard, x: number, y: number, h: number, k: number, w = 0.17) {
  pen.line(line, 0.016, [x, y], [x, y - h]);
  const { kind, colors } = cloths(k);
  const [top, low] = [y - h, y - h + w * 0.62];
  clothForm(pen, (c) => {
    c.moveTo(x, top);
    c.quadraticCurveTo(x + w * 0.5, top - 0.03, x + w, top + w * 0.3);
    c.quadraticCurveTo(x + w * 0.5, low - 0.02, x, low);
    c.closePath();
  }, kind, colors, [x, top - 0.04, x + w, low + 0.02], 0.05);
}

/** Light from a torch, and the torch in a hand */
const torch = (yard: Yard) => (p: Pen) => {
  p.facet(withAlpha(light(yard.look, near(yard.look, 48, 0.85), 0.3), 0.55), [0.08, -0.03], [0.5, -0.2], [0.52, 0.16], [0.08, 0.03]);
  p.box(yard.paints[0], -0.06, -0.026, 0.12, 0.052, 0.01, 0.012);
  p.box(yard.look.pale, 0.05, -0.04, 0.04, 0.08, 0.01, 0.012);
};

type SceneDraw = (yard: Yard) => void;

const SCENES: readonly SceneDraw[] = [
  (yard) => { // The queen of the washing machine box
    const { pen, child, fort, look } = yard;
    carton(yard, -0.66, 0, 0.32, fort > 0.4 ? 1.0 : 0.72, { depth: 0.18, tone: 1, teeth: 2, holes: [[0.16, 0.62, 0.1, 0.16, true], [0.16, 0.26, 0.1, 0.16, true]] });
    if (fort > 0.3) pennant(yard, -0.42, fort > 0.4 ? -1.14 : -0.86, 0.24, 0);
    carton(yard, 0.36, 0, 0.32, fort > 0.55 ? 0.94 : 0.62, { depth: 0.18, tone: 2, teeth: 2, holes: [[0.16, 0.5, 0.1, 0.16, true]] });
    if (fort > 0.5) pennant(yard, 0.6, -1.08, 0.22, 1);
    child(0, { ...STANCES.wave, mood: 'smile' }, 0.02, -0.52, false, { hat: 'crown', hatColor: near(look, 46, 0.78), style: 1, legs: 'skirt' }, { held: [(p) => {
      p.line(near(look, 46, 0.78), 0.03, [0, 0.12], [0, -0.3]);
      p.form(near(look, 46, 0.86), starAt(0, -0.36, 0.09), 0.02);
    }, null] }, 1.12);
    carton(yard, -0.42, 0.04, 0.84, 0.66, { depth: 0.1, tone: 0, teeth: 4 });
    pen.form(deep(look, yard.board[0], 0.6), (c) => c.roundRect(-0.15, -0.34, 0.3, 0.38, [0.15, 0.15, 0, 0]));
    pen.poly(light(look, yard.board[0], 0.3), [[-0.15, 0.04], [0.15, 0.04], [0.21, 0.17], [-0.21, 0.17]]);
    for (const s of [-1, 1]) {
      pen.line(yard.line, 0.01, [s * 0.14, -0.2], [s * 0.2, 0.15]);
      crayonOn(pen, s < 0 ? 'sun' : 'flower', yard.paints, s * 0.28, -0.4, 0.09);
    }
    child(3, { ...STANCES.stand, hands: [[-0.14, -0.46], [0.22, -0.56]] }, -0.34, 0.13, false, { hat: 'paper' }, { held: [null, (p) => {
      p.line(near(look, 30, 0.4), 0.04, [0, 0.56], [0, -0.5]);
      p.poly(near(look, 46, 0.7), [[-0.06, -0.48], [0.06, -0.48], [0.12, -0.74], [-0.12, -0.74]], 0.02);
    }] });
    child(5, STANCES.sitFront, 0.14, 0.08, false, { hat: 'paper', style: 5 });
  },
  (yard) => { // The boy who is a door
    const { pen, child, fort, look, paints, line } = yard;
    carton(yard, -0.52, 0, 0.94, 0.72, { depth: 0.26, tone: 1, holes: [[0.2, 0.34, 0.17, 0.17]] });
    // Roof of two flaps
    const roof = light(look, yard.board[2], 0.12);
    pen.poly(deep(look, roof, 0.35), [[0.42, -0.72], [0.12, -1.08], [0.28, -1.18], [0.6, -0.83]]);
    pen.poly(roof, [[-0.6, -0.68], [-0.05, -1.1], [0.52, -0.68], [0.44, -0.62], [-0.05, -0.98], [-0.52, -0.62]]);
    pen.poly(yard.board[1], [[-0.5, -0.66], [-0.05, -0.99], [0.4, -0.66]]);
    crayonOn(pen, 'sun', paints, -0.05, -0.77, 0.08);
    if (fort > 0.45) {
      carton(yard, 0.16, -0.96, 0.13, 0.26, { depth: 0.08, tone: 2, tape: false });
      for (const [x, y, r] of [[0.26, -1.3, 0.05], [0.33, -1.4, 0.065]]) pen.ball(look.pale, x, y, r);
    }
    pen.form(deep(look, yard.board[1], 0.66), (c) => c.rect(0.0, -0.56, 0.34, 0.56));
    child(0, { ...STANCES.stand, mood: 'smile', hands: [[-0.2, -0.44], [0.2, -0.44]] }, 0.17, 0.02, false, {}, { chest: (p) => {
      p.box(paints[0], -0.24, 0.04, 0.48, 0.66, 0.02, 0.03);
      for (const y of [0.1, 0.4]) for (const x of [-0.17, 0.03]) p.box(deep(look, paints[0], 0.2), x, y, 0.14, 0.22, 0.01, 0.014);
      p.ball(near(look, 46, 0.8), 0.18, 0.38, 0.035, 0.035, 0, 0.014);
    } });
    child(1, { ...STANCES.point, hands: [[-0.14, -0.5], [0.26, -0.72]] }, 0.62, 0.08, true, { hat: 'paper' });
    child(4, { ...STANCES.look, mood: 'laugh' }, -0.36, 0.1, false, {}, { held: [null, (p) => {
      p.ball(near(look, 14, 0.5), 0.06, -0.06, 0.1, 0.08);
      p.line(line, 0.012, [0.06, -0.14], [0.06, -0.18]);
    }] });
  },
  (yard) => { // The cat has a tower and pays no rent
    const { pen, child, fort, look } = yard;
    const cat: Beast = { kind: 'cat', coat: near(look, 26, 0.6), mark: deep(look, near(look, 26, 0.6), 0.45), belly: look.pale, dark: near(look, 350, 0.5), patches: true };
    const floors = fort > 0.6 ? 4 : fort > 0.3 ? 3 : 2;
    let y = 0;
    const sizes = [[0.6, 0.38], [0.48, 0.32], [0.38, 0.28], [0.3, 0.2]];
    for (let i = 0; i < floors; i++) {
      const [w, h] = sizes[i];
      carton(yard, -w / 2 + (i % 2 ? 0.05 : -0.03), y, w, h, { depth: 0.2 - i * 0.02, tone: i, holes: i === 1 ? [[0.24, 0.06, 0.18, 0.18, true]] : i === 0 ? [[0.42, 0.0, 0.2, 0.24, true]] : [], crayon: i === 2 ? 'fish' : 'none' });
      if (i === 0) crayonOn(pen, 'cat', yard.paints, -0.17, -0.19, 0.11);
      if (i === 1) pen.at(0.04, y - 0.1, 0.062, (p) => beastHead(p, { ...cat, coat: deep(look, look.pale, 0.55), patches: false }, 'happy'), 0, false, 0.1);
      y -= h;
    }
    pen.at(0.05, y - 0.03, 0.66, (p) => drawBeast(p, cat, 'sit', 'happy'), 0, false, 0.03);
    if (fort > 0.4) pennant(yard, 0.3, -0.42, 0.34, 3, 0.14);
    child(0, { ...STANCES.reach, mood: 'open' }, -0.56, 0.08, false, {}, { held: [null, (p) => {
      p.box(look.pale, -0.02, -0.16, 0.16, 0.2, 0.006, 0.02);
      for (const k of [0, 1, 2]) p.line(yard.line, 0.012, [0.02, -0.11 + k * 0.04], [0.1 - (k % 2) * 0.03, -0.11 + k * 0.04]);
    }] });
    child(2, STANCES.floor, 0.56, 0.1, true, { hat: 'paper' });
  },
  (yard) => { // The tunnel leads to the kitchen
    const { pen, child, look, fort, paints } = yard;
    child(3, { ...STANCES.crawl, nod: -0.9 }, -0.8, 0.02, false, {});
    const { kind, colors } = yard.cloths(5);
    for (const [i, x] of [-0.78, -0.27, 0.24].entries()) carton(yard, x, 0, 0.5, 0.46, { depth: 0.24, tone: i, tape: false, holes: i === 1 ? [[0.25, 0.14, 0.2, 0.17]] : [], crayon: (['cat', 'none', 'flower'] as const)[i] });
    pen.at(-0.02, -0.21, 0.068, (p) => drawHead(p, { ...wearOf(look, createStill(3), yard.board[1]), hat: 'none' }, 0, 'laugh'), 0, false, 0.13);
    // The open end, seen from the front
    pen.poly(deep(look, yard.board[2], 0.66), [[0.74, 0], [0.74, -0.46], [0.89, -0.56], [0.89, -0.1]]);
    child(1, { ...STANCES.crawl, mood: 'laugh' }, 0.98, 0.07, false, { hat: 'paper' }, { held: [null, torch(yard)] });
    if (fort > 0.35) {
      // A blanket over the roof, and a guard on it
      clothForm(pen, (c) => {
        c.moveTo(-0.3, -0.52);
        c.lineTo(0.28, -0.54);
        c.lineTo(0.3, -0.26);
        c.quadraticCurveTo(0.2, -0.2, 0.12, -0.28);
        c.quadraticCurveTo(0, -0.18, -0.1, -0.28);
        c.quadraticCurveTo(-0.2, -0.2, -0.3, -0.27);
        c.closePath();
      }, kind, colors, [-0.32, -0.56, 0.32, -0.16], 0.09);
      child(2, STANCES.floor, 0.02, -0.52, false, { hat: 'crown', hatColor: near(look, 46, 0.8) }, { held: [null, torch(yard)] });
      carton(yard, -0.72, -0.5, 0.26, 0.2, { depth: 0.14, tone: 1, open: true });
    }
    // A pot from the kitchen
    pen.box(paints[1 % paints.length], 1.12 - 0.34, 0.12, 0.2, 0.12, [0, 0, 0.05, 0.05]);
    pen.ball(deep(look, paints[1 % paints.length], 0.4), 0.88, 0.12, 0.1, 0.025);
  },
  (yard) => { // Father got in and cannot get out
    const { pen, child, look, line, fort, paints } = yard;
    const own = wearOf(look, createStill(8), yard.board[0]);
    const father: Wear = { ...own, hat: 'none', style: 6, top: distinct(yard.board[0], [paints[2 % paints.length], paints[0], look.ink, look.pale], 90), build: 1.2 };
    if (fort > 0.5) carton(yard, -0.74, 0, 0.3, 0.32, { depth: 0.16, tone: 2, open: true });
    carton(yard, -0.46, 0, 0.84, 0.6, { depth: 0.28, tone: 0, open: true });
    // Head and shoulders came out again, and that was all
    const chest = (c: Ctx) => traceSmooth(c, [[-0.28, -0.56], [-0.24, -0.76], [-0.06, -0.86], [0.12, -0.86], [0.3, -0.76], [0.34, -0.56]]);
    clothForm(pen, chest, 'bands', [father.top, father.trim, father.trim], [-0.3, -0.9, 0.36, -0.5], 0.13);
    pen.limb(father.skin, [[0.03, -0.84], [0.03, -0.96]], [0.05, 0.05]);
    pen.at(0.03, -1.06, 0.17, (p) => drawHead(p, father, 0, 'open'), -0.14, false, 0.09);
    pen.poly(yard.board[0], [[-0.46, -0.6], [0.38, -0.6], [0.38, -0.44], [-0.46, -0.44]], 0);
    pen.line(line, 0.013, [-0.46, -0.6], [0.38, -0.6]);
    for (const [x, y, r] of [[-0.32, -0.36, 0.06], [0.2, -0.13, 0.07], [0.0, -0.13, 0.07], [0.24, -0.4, 0.06]]) pen.ball(deep(look, yard.board[0], 0.62), x, y, r);
    crayonOn(pen, 'sun', paints, -0.04, -0.36, 0.1);
    pen.limb(father.top, [[-0.32, -0.36], [-0.44, -0.28], [-0.52, -0.36]], [0.042, 0.038, 0.034]);
    pen.ball(father.skin, -0.54, -0.39, 0.04);
    for (const k of [-1, 0, 1]) pen.limb(father.skin, [[-0.54, -0.4], [-0.55 + k * 0.035, -0.47 + Math.abs(k) * 0.01]], [0.015, 0.012], 0.01);
    for (const [x, s] of [[0.0, -1], [0.2, 1]] as const) {
      pen.limb(father.low, [[x, -0.13], [x + s * 0.03, -0.04], [x + s * 0.06, 0.09]], [0.05, 0.047, 0.042]);
      pen.ball(father.shoe, x + s * 0.1, 0.12, 0.085, 0.042);
    }
    pen.limb(father.top, [[0.24, -0.4], [0.38, -0.46], [0.46, -0.41]], [0.04, 0.038, 0.034]);
    pen.ball(father.skin, 0.48, -0.4, 0.04);
    for (const k of [-1, 0, 1]) pen.limb(father.skin, [[0.49, -0.4], [0.55 - Math.abs(k) * 0.01, -0.4 + k * 0.035]], [0.015, 0.012], 0.01);
    child(0, { ...STANCES.pull, mood: 'puff' }, 0.7, 0.14, true, {});
    child(2, { ...STANCES.lift, mood: 'laugh' }, -0.64, 0.12, false, { hat: 'paper' });
    child(4, { ...STANCES.look }, 1.02, 0.08, true, { hat: 'crown', hatColor: near(look, 46, 0.8) });
  },
  (yard) => { // The rocket is ready
    const { pen, child, look, paints, fort } = yard;
    const flame = near(look, 40, 0.74);
    pen.at(-0.02, 0, 1, () => {
      for (const s of [-1, 1]) pen.poly(paints[0], [[s * 0.22 + 0.02, -0.5], [s * 0.48 + 0.02, -0.1], [s * 0.48 + 0.02, 0.05], [s * 0.2 + 0.02, -0.12]]);
      if (fort > 0.3) for (const [x, h, c] of [[-0.12, 0.13, paints[0]], [0.12, 0.13, paints[0]], [0, 0.19, flame]] as const) pen.poly(c, [[x - 0.08, -0.12], [x + 0.08, -0.12], [x + 0.03, -0.05], [x, h - 0.06], [x - 0.04, -0.04]]);
      carton(yard, -0.22, -0.1, 0.44, 0.52, { depth: 0.16, tone: 0, tape: false });
      carton(yard, -0.18, -0.62, 0.36, 0.34, { depth: 0.13, tone: 1, tape: false });
      const cone = yard.cloths(2);
      clothForm(pen, (c) => {
        c.moveTo(-0.24, -0.95);
        c.quadraticCurveTo(0.02, -0.88, 0.3, -0.98);
        c.lineTo(0.06, -1.32);
        c.closePath();
      }, cone.kind, cone.colors, [-0.26, -1.33, 0.32, -0.88], 0.08);
    });
    pen.ball(near(look, 205, 0.7), -0.0, -0.8, 0.125, 0.125, 0, 0.03);
    pen.at(0, -0.78, 0.075, (p) => drawHead(p, { ...wearOf(look, createStill(5), yard.board[1]), hat: 'none' }, 0, 'laugh'), 0, false, 0.13);
    pen.arc(yard.board[2], 0.03, 0, -0.8, 0.125, 0, TAU);
    crayonOn(pen, 'spiral', paints, 0, -0.34, 0.13);
    child(1, { ...STANCES.cheer, mood: 'open' }, 0.6, 0.1, false, { hat: 'helmet', hatColor: look.pale });
    child(3, { ...STANCES.kneel }, -0.68, 0.1, false, {}, { held: [null, (p) => {
      p.limb(near(look, 45, 0.7), [[0, 0], [0.12, 0.08], [0.24, 0]], [0.02, 0.02, 0.02]);
    }] });
    if (fort > 0.5) carton(yard, -0.98, 0.02, 0.3, 0.26, { depth: 0.16, tone: 2, crayon: 'sun' });
  },
  (yard) => { // The ship
    const { pen, child, look, line, fort, paints } = yard;
    const mast = near(look, 28, 0.36);
    pen.box(mast, -0.03, -1.22, 0.036, 0.9, 0);
    const sail = yard.cloths(7);
    if (fort > 0.2) clothForm(pen, (c) => {
      c.moveTo(0.02, -1.18);
      c.quadraticCurveTo(0.5, -0.98, 0.5, -0.58);
      c.quadraticCurveTo(0.26, -0.5, 0.02, -0.56);
      c.closePath();
    }, sail.kind, sail.colors, [0, -1.2, 0.54, -0.46], 0.12);
    pennant(yard, -0.03, -1.18, 0.16, 4, 0.18);
    child(0, { ...STANCES.look, hands: [[0.16, -0.72], [0.22, -0.73]], mood: 'open' }, -0.4, -0.18, true, { hat: 'paper' }, { held: [null, (p) => {
      p.box(near(look, 46, 0.7), -0.08, -0.04, 0.22, 0.07, 0.01, 0.02);
      p.box(deep(look, near(look, 46, 0.7), 0.3), 0.12, -0.05, 0.12, 0.09, 0.01, 0.02);
    }] });
    child(1, STANCES.wave, 0.24, -0.16, false, { style: 5 });
    const hull = (c: Ctx) => {
      c.moveTo(-0.78, -0.52);
      c.lineTo(-0.5, -0.42);
      c.lineTo(0.5, -0.42);
      c.lineTo(0.66, -0.54);
      c.lineTo(0.54, 0);
      c.lineTo(-0.56, 0);
      c.closePath();
    };
    pen.form(yard.board[1], hull);
    pen.clip(hull, () => {
      pen.flat(deep(look, yard.board[1], 0.24), -0.9, -0.16, 1.8, 0.2);
      pen.flat(light(look, near(look, 45, 0.8), 0.3), -0.06, -0.5, 0.1, 0.5);
    });
    for (const [x, k] of [[-0.36, 0], [-0.2, 1], [0.2, 2], [0.36, 3]]) {
      pen.ball(deep(look, yard.board[1], 0.6), x, -0.27, 0.055);
      if (k === 1) crayonOn(pen, 'spiral', paints, x, -0.27, 0.04);
    }
    const sea = near(look, 205, look.night ? 0.42 : 0.6);
    for (const [row, y] of [0.0, 0.08].entries()) pen.form(row ? sea : light(look, sea, 0.25), (c) => {
      c.moveTo(-0.92, y + 0.12);
      c.lineTo(-0.92, y);
      for (let i = 0; i < 9; i++) c.quadraticCurveTo(-0.92 + (i + 0.5) * 0.205 + row * 0.02, y - 0.12, -0.92 + (i + 1) * 0.205, y);
      c.lineTo(0.925, y + 0.12);
      c.closePath();
    }, 0.012, line);
    child(4, { ...STANCES.floor, hands: [[0.12, -0.28], [0.3, -0.24]] }, 0.86, -0.02, false, {}, { held: [null, (p) => {
      p.line(mast, 0.03, [0, 0], [0.42, -0.34]);
      p.line(line, 0.01, [0.42, -0.34], [0.44, 0.18]);
      p.blob(paints[1 % paints.length], [[0.44, 0.16], [0.5, 0.24], [0.44, 0.34], [0.38, 0.24]], 0.016);
    }] });
  },
];

/** People inside the boxes look the same in every picture */
function createStill(k: number): Rand {
  let n = k * 7;
  return () => ((n = (n * 31 + 17) % 97), n / 97);
}

const FILLERS: readonly SceneDraw[] = [
  (yard) => {
    carton(yard, -0.18, 0, 0.36, 0.26, { depth: 0.2, tone: 2, open: true });
    yard.pen.at(0.02, -0.27, 0.08, (p) => {
      for (const s of [-1, 1]) p.ball(near(yard.look, 26, 0.42), s * 0.7, -0.7, 0.36);
      p.ball(near(yard.look, 26, 0.5), 0, 0, 1);
      p.ball(light(yard.look, near(yard.look, 26, 0.5), 0.5), 0, 0.3, 0.46, 0.36);
      for (const s of [-1, 1]) p.disc(yard.look.ink, s * 0.36, -0.12, 0.12);
      p.disc(yard.look.ink, 0, 0.16, 0.14, 0.1);
    }, 0, false, 0.12);
    yard.child(1, { ...STANCES.bend, mood: 'smile' }, -0.38, 0.06, false, {});
  },
  (yard) => {
    carton(yard, -0.24, 0, 0.42, 0.3, { depth: 0.2, tone: 0, crayon: 'house' });
    carton(yard, -0.14, -0.33, 0.24, 0.18, { depth: 0.14, tone: 2 });
    yard.child(1, STANCES.floor, 0.34, 0.14, true, { hat: 'paper' });
  },
  (yard) => {
    const { pen, look, paints } = yard;
    for (const [i, x] of [-0.16, 0, 0.16].entries()) pen.at(x, 0.02, 1, (p) => {
      const color = paints[i % paints.length];
      p.box(color, -0.09, -0.03, 0.15, 0.046, 0.006);
      p.poly(light(look, color, 0.4), [[0.06, -0.03], [0.11, -0.007], [0.06, 0.016]]);
    }, i * 0.7 - 0.5);
    pen.ball(near(look, 45, 0.72), 0.02, -0.16, 0.1);
    pen.ball(yard.board[0], 0.02, -0.16, 0.05);
    yard.child(1, { ...STANCES.crawl, nod: -0.8 }, -0.12, 0.13, false, {}, { held: [null, (p) => p.line(paints[0], 0.03, [0, 0.02], [0.1, -0.06])] });
  },
  (yard) => {
    const { pen } = yard;
    for (const [k, y, turn] of [[2, 0, 0.04], [6, -0.12, -0.06]]) pen.at(0, y, 1, (p) => {
      const { kind, colors } = yard.cloths(k);
      const pillow = (c: Ctx) => traceSmooth(c, [[-0.26, 0], [-0.22, -0.07], [-0.25, -0.15], [0, -0.13], [0.25, -0.15], [0.22, -0.07], [0.26, 0], [0, 0.02]]);
      clothForm(p, pillow, kind, colors, [-0.27, -0.16, 0.27, 0.03], 0.09);
    }, turn);
    yard.child(1, { ...STANCES.sit, mood: 'laugh' }, 0, -0.08, false, { hat: 'crown', hatColor: near(yard.look, 46, 0.8) });
  },
];

// scheme-mode: semantic — bg for the room, foregrounds for cardboard, crayon and clothes
export const boxFortChildren: PatternGenerator = {
  name: 'box-fort-children',
  displayName: 'Box Fort Children',
  description:
    'Cardboard boxes have become castles, ships and rockets: a girl rules from the washing machine box, a boy is a door, a cat has a tower and pays no rent, and a father has got in and cannot get out.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boxSize = getParam(options, paramDefs, 'boxSize');
    const fort = getParam(options, paramDefs, 'fort');
    const players = getParam(options, paramDefs, 'players');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37, 62);
    const { pen, halfX, halfY, line, paints } = openStage(ctx, options, look, unit, 0.013);
    const [slideX, slideY, first, step, hueRoll, clothRoll] = rolls(forkRand(rand), 6);
    const crowdAt = forkPlaces(rand);
    const spotAt = forkPlaces(rand);
    const [across, down] = [2.44, 1.62];
    const [offX, offY] = [(slideX - 0.5) * across, 0.52 + (slideY - 0.5) * 0.3];
    const stride = pick([1, 2, 3, 5], step);
    const kraft = look.single ? toned(look, look.brights[0], night ? 0.56 : 0.66) : lerpColor(near(look, 28, 0.62), lerpColor(near(look, 45, 0.7), pale, 0.3), 0.5);
    const board = [kraft, light(look, kraft, 0.2), deep(look, kraft, 0.14)];
    const reach = halfX + 0.1;

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const hue = paints[wrap(row + Math.floor(hueRoll * 7), paints.length)];
      const wall = tint(look, hue, night ? 0.24 : 0.3, night ? 0.14 : undefined);
      const paper = tint(look, hue, night ? 0.36 : 0.44, night ? 0.2 : undefined);
      const floor = night ? toned(look, lerpColor(bg, near(look, 28, 0.4), 0.5), 0.26) : lerpColor(bg, near(look, 34, 0.55), look.single ? 0.24 : 0.42);
      const top = ground + 0.34 - down;
      pen.flat(wall, -reach, top, reach * 2, down);
      for (let i = Math.floor((-halfX - shift) / 0.3) - 1; i * 0.3 + shift < reach; i++) pen.flat(paper, shift + i * 0.3, top, 0.12, down);
      pen.box(light(look, wall, 0.5), -reach, ground - 0.2, reach * 2, 0.075, 0, 0.01);
      pen.flat(floor, -reach, ground - 0.13, reach * 2, 0.47);
      for (const y of [-0.05, 0.05, 0.16]) pen.line(withAlpha(line, 0.22), 0.008, [-reach, ground + y], [reach, ground + y]);
      pen.box(deep(look, floor, 0.35), -reach, ground + 0.27, reach * 2, 0.07, 0, 0.012);

      const yardOf = (spot: Pen, col: number, extra: number): Yard => ({
        pen: spot,
        look,
        line,
        paints,
        board,
        fort,
        crowd: players,
        child: (k, pose, x, y, mirror = false, change = {}, held = {}, size = 1) => {
          if (k > 0 && (k + 1) / 6 > players + 0.1) return;
          const wear = { ...young(look, wearOf(look, crowdAt(row, col, k + extra), wall, paints)), hatColor: distinct(wall, [pale, near(look, 205, 0.7), ink], 70), ...change };
          actor(spot, wear, pose, x, y, CHILD * size, mirror, held);
        },
        cloths: (k) => {
          const [a, b, c] = rolls(spotAt(row, col, k + extra), 3);
          return { kind: cycle(CLOTHS, col * 3 + row * 5 + k, clothRoll), colors: clothColors(look, paints, a, b, c) };
        },
      });

      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      for (let col = from; col <= to; col++) {
        const x = shift + (col + 0.5) * across;
        const [kind, dx] = rolls(spotAt(row, col, 50), 2);
        if (Math.abs(x) < halfX + 0.5) pen.at(x + (dx - 0.5) * 0.12, ground + 0.02, boxSize, (spot) => pick(FILLERS, kind)(yardOf(spot, col, 20)));
      }
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        if (Math.abs(x) > halfX + 1.3) continue;
        pen.disc(withAlpha(line, 0.2), x + 0.06, ground + 0.06, 0.86 * boxSize, 0.07);
        const [turn] = rolls(spotAt(row, col, 51), 1);
        pen.at(x, ground + 0.02, boxSize, (spot) => cycle(SCENES, (col + row * 3) * stride, first)(yardOf(spot, col, 0)), 0, turn < 0.35);
      }
    }
    ctx.restore();
  },
};
