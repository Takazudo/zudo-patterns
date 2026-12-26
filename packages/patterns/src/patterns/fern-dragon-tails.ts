import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dragonSize', label: 'Dragon Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'leafDepth', label: 'Leaf Depth', min: 1, max: 3, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'forest', label: 'Forest', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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
  look: { hip: [-0.02, -0.46], neck: [0.03, -0.77], hands: [[0.12, -0.56], [0.17, -0.55]], feet: [[-0.08, 0], [0.06, 0]] },
} satisfies Record<string, Pose>;

/** Puts a person on the ground at a place, `size` units tall */
const actor = (pen: Pen, wear: Wear, pose: Pose, x: number, y: number, size: number, mirror = false, extra?: Extras, turn = 0) => pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), turn, mirror, 0.024);

/** Rolls through a list so that neighbours differ */
const cycle = <T,>(list: readonly T[], serial: number, first: number): T => list[wrap(serial + Math.floor(first * list.length), list.length)];

// ── Ferns ─────────

/** A leaf with a point */
function traceLeaf(c: Ctx, x: number, y: number, angle: number, long: number, wide: number) {
  const [tx, ty] = polar(long, angle, x, y);
  const [ax, ay] = polar(long * 0.42, angle, x, y);
  const [sx, sy] = [-Math.sin(angle) * wide, Math.cos(angle) * wide];
  c.moveTo(x, y);
  c.quadraticCurveTo(ax + sx, ay + sy, tx, ty);
  c.quadraticCurveTo(ax - sx, ay - sy, x, y);
  c.closePath();
}

interface Fern {
  /** Neighbouring leaves have different tones */
  tones: readonly [string, string];
  stem: string;
  /** 1: plain leaves, 2: leaves made of leaves, 3: and once more */
  depth: number;
  /** Every large leaf looks out with one eye */
  eyes?: string;
}

/** A frond along a line from the root to the tip. `reach` is the length of the longest leaves. */
function frond(pen: Pen, points: readonly Dot[], reach: number, pairs: number, { tones, stem, depth, eyes }: Fern, thick = 0.018, rim = 0.012) {
  const spots = sampleLimb(points, points.map((_, i) => thick * (1 - (i / points.length) * 0.75)), 6);
  const steps = Math.min(depth, pen.pixel * reach > 26 ? 3 : pen.pixel * reach > 9 ? 2 : 1);
  const heads: [number, number, number, number][] = [];
  for (const tone of [0, 1]) pen.form(tones[tone], (c) => {
    for (let i = 1; i <= pairs; i++) {
      if (wrap(i, 2) !== tone) continue;
      const t = i / (pairs + 1.4);
      const k = Math.min(spots.length - 2, Math.floor(t * (spots.length - 1)));
      const [x, y] = spots[k];
      const heading = Math.atan2(spots[k + 1][1] - y, spots[k + 1][0] - x);
      const long = reach * Math.min(1, 0.45 + t * 3) * (1 - t) ** 0.62;
      for (const s of [-1, 1]) {
        const angle = heading + s * (1.2 - t * 0.4);
        if (steps === 1) {
          traceLeaf(c, x, y, angle, long, long * 0.3);
          continue;
        }
        const leaves = steps === 3 ? 5 : pen.pixel * reach > 16 ? 4 : 2;
        for (let j = 1; j <= leaves; j++) {
          const u = j / (leaves + 0.6);
          const bend = angle - s * u * 0.35;
          const [px, py] = polar(long * u * 0.9, angle - s * u * 0.17, x, y);
          const small = long * 0.42 * (1 - u * 0.62);
          for (const m of [-1, 1]) {
            traceLeaf(c, px, py, bend + m * 0.95, small, small * 0.42);
            if (steps === 3) {
              const [qx, qy] = polar(small * 0.34, bend + m * 0.95, px, py);
              for (const n of [-1, 1]) traceLeaf(c, qx, qy, bend + m * 0.95 + n * 0.75, small * 0.52, small * 0.2);
            }
          }
        }
        const [ex, ey] = polar(long * 0.72, angle - s * 0.14, x, y);
        traceLeaf(c, ex, ey, angle - s * 0.35, long * 0.34, long * 0.13);
        traceLeaf(c, x, y, angle - s * 0.1, long * 0.95, long * 0.07);
        if (eyes && t < 0.62 && t > 0.1) heads.push([...polar(long * 0.88, angle - s * 0.2, x, y), angle - s * 0.35, long]);
      }
    }
  }, rim);
  pen.limb(stem, points, points.map((_, i) => thick * (1 - (i / points.length) * 0.75)), rim);
  // Each leaf is a small dragon
  if (eyes && pen.pixel * reach > 34) for (const [x, y, angle, long] of heads) pen.at(x, y, long, (p) => {
    p.blob(tones[0], [[-0.12, 0], [-0.04, -0.12], [0.12, -0.1], [0.3, -0.03], [0.3, 0.06], [0.1, 0.1], [-0.06, 0.1]]);
    p.disc(eyes, 0.04, -0.02, 0.045);
    p.disc(pen.look.ink, 0.055, -0.02, 0.022);
  }, angle, false, 0.05);
}

/** A tip that is still rolled up. It goes on from the last point in the direction of `from`. */
const rolled = (x: number, y: number, r: number, from: number, rounds: number, way: number, steps = 9): Dot[] => Array.from({ length: steps }, (_, i) => polar(r * (1 - (i / steps) * 0.85), from + way * rounds * TAU * (i / (steps - 1)), x, y));

// ── Dragons. They look to the right and stand on y = 0. ─────────

interface Hide {
  skin: string;
  belly: string;
  spots: string;
  horn: string;
  fern: Fern;
}

function fernDragon(pen: Pen, hide: Hide, act: 'stand' | 'sit' | 'sneeze' | 'baby', tail: number, mood: 'happy' | 'awake' | 'sleep') {
  const { look } = pen;
  const { skin, belly, spots, horn, fern } = hide;
  const baby = act === 'baby';
  const sitting = act === 'sit' || baby;
  // The tail starts behind the hips and arches over the back
  const tails: readonly Dot[][] = [
    [[-0.14, -0.13], [-0.32, -0.09], [-0.46, -0.22], [-0.46, -0.44], [-0.34, -0.62], [-0.14, -0.7], ...rolled(-0.09, -0.59, 0.11, -Math.PI / 2, 1.2, 1)],
    [[-0.14, -0.13], [-0.3, -0.08], [-0.44, -0.16], [-0.42, -0.34], [-0.28, -0.46], [-0.26, -0.62], ...rolled(-0.36, -0.7, 0.1, 0.4, 1.2, -1)],
    [[-0.14, -0.13], [-0.3, -0.1], [-0.38, -0.24], [-0.36, -0.42], [-0.28, -0.6], [-0.14, -0.74], [0.02, -0.8], ...rolled(0.06, -0.7, 0.09, -Math.PI / 2, 1.1, 1)],
  ];
  if (baby) {
    // Three leaves, and all of them wag
    for (const [a, l] of [[-2.7, 0.3], [-2.2, 0.38], [-1.7, 0.3]]) pen.at(-0.16, -0.12, 1, (p) => {
      p.form(fern.tones[a === -2.2 ? 0 : 1], (c) => traceLeaf(c, 0, 0, a, l, 0.14), 0.02);
      p.line(fern.stem, 0.014, [0, 0], polar(l * 0.8, a));
    });
    for (const s of [0, 1]) pen.arc(look.pale, 0.014, -0.16, -0.12, 0.44 + s * 0.05, Math.PI + 0.1 + s * 0.05, Math.PI + 0.42);
  } else if (act === 'sneeze') {
    // Everything rolls up at once
    pen.limb(fern.stem, [[-0.14, -0.13], [-0.3, -0.08], [-0.42, -0.16]], [0.05, 0.04, 0.034]);
    const roll = rolled(-0.32, -0.34, 0.21, 2.2, 2.4, 1, 26);
    pen.limb(fern.tones[0], roll, roll.map((_, i) => 0.036 - i * 0.0008), 0.014);
    pen.form(fern.tones[1], (c) => {
      for (const [i, [x, y]] of roll.entries()) if (i < 22) traceLeaf(c, x, y, Math.atan2(y + 0.34, x + 0.32) + 0.5, 0.085 - i * 0.002, 0.036);
    }, 0.01);
  } else frond(pen, tails[tail], 0.215, 15, { ...fern, eyes: look.pale }, 0.03);

  const hip: Dot = sitting ? [-0.08, -0.13] : [-0.1, -0.21];
  const neck: Dot = act === 'sneeze' ? [0.2, -0.36] : [0.12, -0.44];
  // Far legs
  const far = deep(look, skin, 0.3);
  const leg = (color: string, from: Dot, foot: Dot, w: number) => {
    pen.limb(color, [from, between(from, foot, 0.55), [foot[0], foot[1] - 0.03]], [w, w * 0.8, w * 0.66]);
    pen.blob(color, [[foot[0] - 0.045, foot[1] - 0.05], [foot[0] + 0.05, foot[1] - 0.05], [foot[0] + 0.095, foot[1] - 0.012], [foot[0] + 0.08, foot[1]], [foot[0] - 0.045, foot[1]]]);
    for (const dx of [0.03, 0.062]) pen.line(horn, 0.013, [foot[0] + dx, foot[1] - 0.012], [foot[0] + dx + 0.026, foot[1] - 0.004]);
  };
  leg(far, [0.1, -0.2], [0.17, 0], 0.045);
  if (!sitting) leg(far, [-0.04, -0.18], [-0.01, 0], 0.052);
  // Body
  const spine: Dot[] = [hip, [mix(hip[0], neck[0], 0.45) + 0.05, mix(hip[1], neck[1], 0.35)], [mix(hip[0], neck[0], 0.8) + 0.05, mix(hip[1], neck[1], 0.72)], neck];
  const fat = sitting ? [0.135, 0.14, 0.095, 0.075] : [0.125, 0.13, 0.092, 0.075];
  pen.limb(skin, spine, fat);
  pen.limb(belly, [[spine[0][0] + 0.08, spine[0][1] + 0.05], [spine[1][0] + 0.07, spine[1][1] + 0.02], [spine[2][0] + 0.045, spine[2][1] + 0.01], [neck[0] + 0.04, neck[1] + 0.02]], [0.05, 0.062, 0.04, 0.026], 0);
  for (const [x, y, r] of [[-0.12, -0.24, 0.022], [-0.05, -0.29, 0.017], [-0.15, -0.16, 0.016]]) pen.disc(spots, x + (sitting ? 0.02 : 0), y + (sitting ? 0.05 : 0), r);
  // A wing is only another fern
  if (!baby) frond(pen, [[0.02, -0.3], [-0.06, -0.42], [-0.17, -0.5], [-0.28, -0.5], [-0.33, -0.44]], 0.095, 8, fern, 0.014, 0.01);
  leg(skin, [-0.08, sitting ? -0.09 : -0.18], [sitting ? 0.0 : -0.13, 0], sitting ? 0.075 : 0.064);
  leg(skin, [0.06, -0.2], [0.1, 0], 0.047);

  // Head
  pen.at(neck[0] + 0.02, neck[1] - 0.05, baby ? 0.38 : 0.31, (h) => {
    // Its crest grows, too
    for (const [a, l] of baby ? [[-2.2, 0.4]] : [[-2.75, 0.56], [-2.3, 0.62], [-1.85, 0.5]]) {
      const tip = polar(l, a, -0.06, -0.24);
      if (h.pixel < 60) h.form(fern.tones[0], (c) => traceLeaf(c, -0.06, -0.2, a, l, 0.16));
      else frond(h, [[-0.06, -0.2], [(-0.06 + tip[0]) / 2 + 0.05, (-0.2 + tip[1]) / 2], tip, [tip[0] - 0.08, tip[1] + 0.09]], 0.2, 5, { ...fern, depth: Math.min(2, fern.depth) }, 0.035, 0.03);
    }
    const open = act === 'sneeze';
    h.at(0, 0, 1, (j) => {
      j.blob(belly, [[0, 0.06], [0.3, 0.1], [0.56, 0.1], [0.62, 0.18], [0.46, 0.26], [0.16, 0.26], [-0.04, 0.18]]);
      if (open) j.disc(deep(look, near(look, 5, 0.42), 0.2), 0.34, 0.12, 0.2, 0.06);
    }, open ? 0.42 : 0);
    h.blob(skin, [[-0.2, 0.02], [-0.18, -0.24], [0.04, -0.38], [0.28, -0.32], [0.44, -0.18], [0.64, -0.18], [0.75, -0.06], [0.7, 0.08], [0.46, 0.13], [0.2, 0.14], [0.04, 0.2], [-0.14, 0.18]]);
    h.disc(deep(look, skin, 0.65), 0.62, -0.09, 0.032, 0.024);
    h.disc(lerpColor(near(look, 5, 0.6), skin, 0.4), 0.1, 0.03, 0.08, 0.055);
    if (!open) h.arc(deep(look, skin, 0.65), 0.026, 0.34, -0.02, 0.13, 0.4, 1.7);
    if (mood === 'happy' || open) h.arc(look.ink, 0.04, 0.2, -0.14, 0.08, Math.PI + 0.2, TAU - 0.2);
    else if (mood === 'sleep') h.arc(look.ink, 0.04, 0.2, -0.2, 0.08, 0.2, Math.PI - 0.2);
    else {
      h.ball(look.pale, 0.2, -0.17, 0.11, 0.115);
      h.disc(look.ink, 0.235, -0.165, 0.058, 0.075);
      h.disc('#ffffff', 0.215, -0.195, 0.02);
    }
    if (open) for (const [x, y, r] of [[0.86, 0.08, 0.04], [0.98, -0.04, 0.05], [1.0, 0.18, 0.045], [1.14, 0.08, 0.035], [1.12, 0.26, 0.05], [1.26, -0.06, 0.04]]) h.disc(look.pale, x, y, r);
  }, act === 'sneeze' ? 0.12 : 0, false, 0.036);
}

// ── Neighbours ─────────

function snail(pen: Pen, shell: string, swirl: string, body: string) {
  pen.blob(body, [[-0.5, 0], [-0.3, -0.12], [0.2, -0.14], [0.36, -0.42], [0.52, -0.46], [0.6, -0.32], [0.48, -0.06], [0.4, 0]]);
  for (const dx of [0, 0.1]) {
    pen.line(body, 0.045, [0.46 + dx, -0.42], [0.48 + dx * 1.6, -0.62]);
    pen.disc(pen.look.ink, 0.48 + dx * 1.6, -0.64, 0.035);
  }
  pen.ball(shell, -0.04, -0.34, 0.31, 0.29);
  pen.curve(swirl, 0.06, rolled(-0.04, -0.34, 0.2, 0.6, 1.4, -1, 12));
}

function beetle(pen: Pen, back: string, dots: string) {
  const { ink } = pen.look;
  for (const x of [-0.22, 0, 0.22]) pen.line(ink, 0.05, [x, -0.14], [x - 0.06, 0]);
  pen.ball(ink, 0.36, -0.2, 0.15, 0.14);
  for (const s of [0, 1]) pen.line(ink, 0.03, [0.42, -0.3], [0.52 + s * 0.08, -0.44 + s * 0.08]);
  pen.form(back, (c) => {
    c.moveTo(-0.42, -0.1);
    c.bezierCurveTo(-0.4, -0.54, 0.3, -0.58, 0.32, -0.1);
    c.closePath();
  });
  for (const [x, y] of [[-0.2, -0.24], [0.02, -0.34], [0.16, -0.2], [-0.04, -0.17]]) pen.disc(dots, x, y, 0.05);
}

// scheme-mode: semantic — a dark forest in the background's hue, foregrounds in two tones for the ferns and in one for the skin
export const fernDragonTails: PatternGenerator = {
  name: 'fern-dragon-tails',
  displayName: 'Fern Dragon Tails',
  description:
    'The dragons have ferns for tails, and every leaf is a small dragon: one sneezes and everything rolls up, a botanist writes down the wrong animal, and a baby has only three leaves so far and wags them all.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dragonSize = getParam(options, paramDefs, 'dragonSize');
    const depth = Math.round(getParam(options, paramDefs, 'leafDepth'));
    const forest = getParam(options, paramDefs, 'forest');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.47 * dragonSize, 84);
    const [slideX, slideY, firstColor, firstStory] = rolls(forkRand(rand), 4);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY, paints } = openStage(ctx, options, look, unit, 0.011);

    const by = (level: number) => lerpColor(ink, pale, level);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    const gold = single ? by(0.8) : near(look, 46, 0.76);
    const night = single ? by(0.1) : lerpColor(near(look, 170, 0.16), ink, 0.35);
    const shades = single ? [by(0.17), by(0.23)] : [lerpColor(near(look, 165, 0.25), ink, 0.3), lerpColor(near(look, 165, 0.32), ink, 0.22)];
    const moss = single ? by(0.28) : lerpColor(near(look, 150, 0.36), ink, 0.2);

    const greens: (readonly [string, string])[] = single
      ? [[by(0.86), by(0.6)], [by(0.66), by(0.44)], [by(0.94), by(0.74)]]
      : [[near(look, 140, 0.72), near(look, 140, 0.52)], [near(look, 75, 0.76), near(look, 110, 0.56)], [near(look, 180, 0.72), near(look, 185, 0.52)], [near(look, 50, 0.8), near(look, 90, 0.6)]];
    const hideOf = (serial: number): Hide => {
      const tones = cycle(greens, serial, firstColor);
      const skin = distinct(tones[1], [cycle(paints, serial, firstColor), ...paints, white], 85);
      return {
        skin: toned(look, skin, 0.56),
        belly: lerpColor(toned(look, skin, 0.86), white, 0.35),
        spots: toned(look, skin, 0.8),
        horn: distinct(skin, [gold, white], 60),
        fern: { tones, stem: deep(look, tones[1], 0.25), depth },
      };
    };

    pen.flat(night, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [across, down] = [0.96, 0.94];
    const offY = (slideY - 0.5) * down + 0.4;
    for (let row = Math.floor((-halfY - offY) / down); row * down + offY - 1 < halfY; row++) {
      const y = row * down + offY;
      const shift = (slideX - 0.5) * across + wrap(row, 2) * across * 0.5;
      const from = Math.floor((-halfX - shift) / across) - 1;
      const to = Math.ceil((halfX - shift) / across) + 1;
      // Ferns in the dark, rolled up where somebody sneezes
      for (let col = from; col <= to; col++) for (const i of [0, 1, 2]) {
        const own = rolls(placeAt(row, col, i + 20), 6);
        if (own[0] > forest) continue;
        const x = shift + (col + 0.5 + (i - 1) * 0.34 + (own[1] - 0.5) * 0.12) * across;
        if (Math.abs(x) > halfX + 0.4) continue;
        const lean = (own[2] - 0.5) * 0.5;
        const tall = 0.5 + own[3] * 0.24;
        const tip: Dot = [x + lean * 0.6, y - tall];
        frond(pen, [[x, y + 0.02], [x + lean * 0.1, y - tall * 0.4], [x + lean * 0.35, y - tall * 0.8], tip, ...rolled(tip[0] + Math.sign(lean) * 0.055, tip[1] + 0.01, 0.055, lean > 0 ? Math.PI : 0, 1.1, lean > 0 ? 1 : -1, 7)], 0.2, 11, { tones: [shades[0], shades[1]], stem: shades[1], depth: Math.min(2, depth) }, 0.014, 0);
      }
      // Moss
      pen.form(moss, (c) => {
        c.moveTo(-halfX - 0.2, y + 0.4);
        for (let x = Math.floor((-halfX - shift) / 0.12) * 0.12 + shift - 0.12, n = 0; x < halfX + 0.2; x += 0.12, n++) c.quadraticCurveTo(x + 0.03, y - 0.07, x + 0.12, y - 0.012);
        c.lineTo(halfX + 0.2, y + 0.4);
        c.closePath();
      }, 0.012);
      pen.form(night, (c) => {
        c.moveTo(-halfX - 0.2, y + 0.07);
        for (let x = Math.floor((-halfX - shift) / 0.16) * 0.16 + shift - 0.16; x < halfX + 0.2; x += 0.16) c.quadraticCurveTo(x + 0.08, y + 0.135, x + 0.16, y + 0.07);
        c.lineTo(halfX + 0.2, y + 0.5);
        c.lineTo(-halfX - 0.2, y + 0.5);
        c.closePath();
      }, 0);

      for (let col = from; col <= to; col++) {
        const own = rolls(placeAt(row, col), 14);
        const x = shift + col * across;
        if (Math.abs(x) > halfX + 0.7) continue;
        const serial = col * 2 + row * 3;
        const story = wrap(col + row * 2 + Math.floor(firstStory * 5), 5);
        const hide = hideOf(serial);
        const flip = own[0] < 0.5;
        const act = story === 1 ? 'sneeze' : own[1] < 0.5 ? 'sit' : 'stand';
        const mood = own[2] < 0.4 ? 'happy' : own[2] < 0.85 ? 'awake' : 'sleep';
        pen.at(x, y + 0.02, 1, (p) => fernDragon(p, hide, act, Math.floor(own[3] * 3), mood), 0, flip);
        const front = flip ? -1 : 1;
        if (story === 3) {
          // He has written down "cow"
          const wear = wearOf(look, placeAt(row, col, 1), night, paints);
          actor(pen, { ...wear, hat: 'straw', hatColor: gold, cloth: 3, legs: 'shorts' }, { ...STANCES.look, hands: [[0.12, -0.52], [0.2, -0.58]], mood: 'open' }, x + front * 0.43, y + 0.045, 0.44, front > 0, { held: [(q) => {
            q.box(white, -0.02, -0.2, 0.24, 0.26, 0.015);
            q.ball(hide.belly, 0.1, -0.06, 0.06, 0.04, 0, 0.012);
            for (const dx of [0.06, 0.09, 0.12, 0.145]) q.line(ink, 0.012, [dx, -0.03], [dx, 0.02]);
            for (const s of [-1, 1]) q.line(ink, 0.014, [0.165 + s * 0.012, -0.1], [0.165 + s * 0.035, -0.14]);
            q.ball(hide.belly, 0.165, -0.085, 0.032, 0.028, 0, 0.012);
          }, (q) => q.line(distinct(white, [paints[0], ink], 80), 0.022, [-0.02, 0.03], [0.04, -0.09])] });
        } else if (story === 0 || (story === 4 && own[4] < 0.5)) {
          pen.at(x + front * 0.42, y + 0.045, 0.56, (p) => fernDragon(p, hideOf(serial + 1), 'baby', 0, 'happy'), 0, !flip, 0.016);
        } else if (own[5] < 0.55) {
          const shell = distinct(moss, [cycle(paints, serial + 1, firstColor), ...paints, white], 85);
          pen.at(x + front * 0.42, y + 0.03, 0.23, (p) => snail(p, shell, distinct(shell, [white, gold, ink], 80), distinct(night, [gold, white], 80)), 0, own[6] < 0.5, 0.04);
        }
        if (own[7] < 0.6) {
          const back = distinct(moss, [single ? by(0.85) : near(look, 5, 0.52), gold, white], 80);
          pen.at(x + (own[8] - 0.5) * 0.4, y + 0.075, 0.15, (p) => beetle(p, back, distinct(back, [ink, white], 80)), 0, own[9] < 0.5, 0.045);
        }
      }
    }
    ctx.restore();
  },
};
