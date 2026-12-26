import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, tossLayout, withoutColor, type Rand, type TossItem, type TossOptions } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'marbleSize', label: 'Marble Size', min: 0.75, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'worlds', label: 'Worlds', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'game', label: 'Game', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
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

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top';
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
  /** An animal in clothes: it gets this head */
  beast?: Beast;
  coat?: Coat;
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
  leg(0);
  leg(1);
  if (wear.legs === 'skirt') {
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
  const size = wear.beast ? 0.135 : wear.child ? 0.128 : 0.106;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    if (wear.beast && wear.coat) drawBeast(head, wear.beast, wear.coat, face, mood);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

/** A shuffled copy. Give it a stream of its own. */
function shuffled<T>(list: readonly T[], rand: Rand): T[] {
  const result = [...list];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/**
 * The motifs of an endless plane in drawing units about the picture's centre. The last tier is filler.
 * The others come with the ones nearest to the centre first, so that their order does not depend on the picture's shape.
 */
function scatter(rand: Rand, width: number, height: number, unit: number, tiers: TossOptions['tiers'], gap: number): TossItem[] {
  const seed = rand();
  const toss = (w: number, h: number, list: TossOptions['tiers']) =>
    tossLayout(() => seed, { width: w, height: h, granularity: Math.min(w, h) / unit, tiers: list, gap })
      .map((item) => ({ ...item, x: (item.x - w / 2) / unit, y: (item.y - h / 2) / unit, r: item.r / unit }));
  const round = Math.hypot(width, height) + tiers[0].radius * unit * 3;
  return [
    ...toss(round, round, tiers.slice(0, -1)).sort((a, b) => a.tier - b.tier || Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y)),
    ...toss(width, height, tiers).filter((item) => item.tier === tiers.length - 1),
  ];
}

// ── Animals ─────────

type Beast = 'mouse' | 'cat' | 'dog' | 'bear' | 'rabbit' | 'frog' | 'pig' | 'fox' | 'duck' | 'penguin';

interface Coat {
  fur: string;
  belly: string;
  mark: string;
}

/** The head of an animal with a radius of one. It looks to us, or a little to one side. */
function drawBeast(pen: Pen, beast: Beast, { fur, belly, mark }: Coat, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => drawBeast(other, beast, { fur, belly, mark }, 1, mood), 0, true);
    return;
  }
  const { look } = pen;
  const dx = face * 0.22;
  const pink = lerpColor(near(look, 355, 0.6), look.pale, 0.2);
  const bill = near(look, 32, 0.66);
  const eyes = (x: number, y: number, r = 0.12, base = fur) => {
    const feature = distinct(base, [look.ink, look.pale], 90);
    for (const side of [-1, 1]) {
      if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(feature, 0.1, dx + side * x, y, r * 1.25, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
      else pen.disc(feature, dx + side * x, y, r, r * 1.25);
    }
  };
  const snout = (y: number, rx: number, ry: number, nose: string, base = belly) => {
    pen.disc(base, dx * 1.7, y, rx, ry);
    pen.disc(nose, dx * 2, y - ry * 0.5, rx * 0.36, ry * 0.34);
    const feature = distinct(base, [look.ink, look.pale], 90);
    if (mood === 'open') pen.disc(feature, dx * 1.9, y + ry * 0.42, 0.13, 0.17);
    else for (const side of [-1, 1]) pen.arc(feature, 0.08, dx * 1.9 + side * 0.15, y + ry * 0.1, 0.15, 0.1, Math.PI - 0.1);
  };
  if (beast === 'mouse') {
    for (const side of [-1, 1]) {
      pen.ball(fur, side * 0.86 - dx, -0.72, 0.6);
      pen.disc(pink, side * 0.86 - dx, -0.7, 0.38);
    }
    pen.blob(fur, [[0, -0.94], [0.86, -0.5], [0.92, 0.2], [0.5, 0.78], [dx * 2, 0.98], [-0.5, 0.78], [-0.92, 0.2], [-0.86, -0.5]]);
    eyes(0.38, -0.1);
    snout(0.46, 0.4, 0.32, pink);
  } else if (beast === 'cat' || beast === 'fox') {
    for (const side of [-1, 1]) {
      pen.poly(fur, [[side * 0.95, 0], [side * 0.92, -1.42], [side * 0.18, -0.8]]);
      pen.facet(beast === 'fox' ? mark : pink, [side * 0.82, -0.6], [side * 0.8, -1.12], [side * 0.42, -0.8]);
    }
    if (beast === 'fox') {
      pen.blob(fur, [[0, -0.92], [0.8, -0.6], [1.12, 0.12], [0.5, 0.62], [dx * 2, 1.02], [-0.5, 0.62], [-1.12, 0.12], [-0.8, -0.6]]);
      for (const side of [-1, 1]) pen.facet(belly, [side * 1.02, 0.14], [dx * 2, 0.96], [dx, 0.24]);
    } else {
      pen.ball(fur, 0, 0, 1.05, 0.93);
      for (const x of [-0.24, 0, 0.24]) pen.line(mark, 0.11, [x + dx * 0.5, -0.84], [x * 0.8 + dx * 0.6, -0.5]);
    }
    eyes(0.42, -0.08);
    if (beast === 'cat') {
      snout(0.38, 0.4, 0.27, pink);
      for (const side of [-1, 1]) for (const k of [0, 1]) pen.line(mark, 0.045, [side * 0.55 + dx, 0.34 + k * 0.14], [side * 1.25 + dx, 0.24 + k * 0.28]);
    } else pen.disc(look.ink, dx * 2, 0.86, 0.17, 0.13);
  } else if (beast === 'dog') {
    pen.ball(fur, 0, 0, 0.94, 0.98);
    pen.disc(belly, dx * 1.2, -0.42, 0.2, 0.5);
    eyes(0.4, -0.12);
    snout(0.42, 0.5, 0.4, look.ink);
    for (const side of [-1, 1]) pen.blob(mark, [[side * 0.55, -0.92], [side * 1.12, -0.7], [side * 1.3, 0.2], [side * 1.05, 0.62], [side * 0.8, 0.1]]);
  } else if (beast === 'bear') {
    for (const side of [-1, 1]) {
      pen.ball(fur, side * 0.74, -0.74, 0.36);
      pen.disc(belly, side * 0.74, -0.72, 0.19);
    }
    pen.ball(fur, 0, 0, 1.02, 0.96);
    eyes(0.4, -0.14);
    snout(0.34, 0.44, 0.35, look.ink);
  } else if (beast === 'rabbit') {
    for (const side of [-1, 1]) {
      pen.ball(fur, side * 0.42 - dx, -1.5, 0.29, 0.86, side * 0.16);
      pen.disc(pink, side * 0.42 - dx, -1.46, 0.13, 0.6, side * 0.16);
    }
    pen.ball(fur, 0, 0, 0.94, 0.92);
    eyes(0.4, -0.1);
    snout(0.38, 0.38, 0.28, pink);
  } else if (beast === 'frog') {
    for (const side of [-1, 1]) pen.ball(fur, side * 0.56 + dx * 0.6, -0.68, 0.4);
    pen.ball(fur, 0, 0.06, 1.12, 0.84);
    pen.disc(belly, dx, 0.52, 0.76, 0.32);
    const feature = distinct(fur, [look.ink, look.pale], 90);
    for (const side of [-1, 1]) {
      const x = side * 0.56 + dx;
      if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(feature, 0.1, x, -0.68, 0.18, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
      else pen.disc(feature, x, -0.7, 0.15, 0.18);
    }
    if (mood === 'open') pen.disc(feature, dx, 0.3, 0.2, 0.17);
    else pen.arc(feature, 0.1, dx, -0.12, 0.6, 0.18 * Math.PI, 0.82 * Math.PI);
  } else if (beast === 'pig') {
    for (const side of [-1, 1]) pen.poly(fur, [[side * 0.94, -0.3], [side * 1, -1.14], [side * 0.26, -0.84]]);
    pen.ball(fur, 0, 0, 1.03, 0.94);
    eyes(0.46, -0.16);
    pen.ball(lerpColor(fur, mark, 0.3), dx * 1.8, 0.28, 0.4, 0.29);
    for (const side of [-1, 1]) pen.disc(mark, dx * 1.8 + side * 0.15, 0.28, 0.07, 0.1);
    pen.arc(mark, 0.08, dx * 1.8, 0.5, 0.24, 0.2 * Math.PI, 0.8 * Math.PI);
  } else if (beast === 'duck') {
    pen.ball(fur, 0, 0, 0.92, 0.95);
    pen.curve(fur, 0.14, [[0, -0.9], [-0.1, -1.24], [-0.36, -1.3]]);
    eyes(0.4, -0.18);
    pen.ball(bill, dx * 2, 0.3, 0.5, 0.24);
    pen.arc(lerpColor(bill, look.ink, 0.5), 0.07, dx * 2, 0.08, 0.42, 0.22 * Math.PI, 0.78 * Math.PI);
  } else {
    pen.ball(fur, 0, 0, 0.96, 0.98);
    for (const side of [-1, 1]) pen.disc(belly, dx + side * 0.34, 0.1, 0.42, 0.56);
    eyes(0.36, -0.02, 0.12, belly);
    pen.poly(bill, [[dx * 1.6 - 0.24, 0.24], [dx * 1.6 + 0.24, 0.24], [dx * 2.4, 0.66]], 0.05);
  }
}

// ── Worlds ─────────

interface World {
  look: Look;
  wear: (hue?: number) => Wear;
  roll: number;
}

/** The ground bulges, and everything on it leans away from the middle. A place is told by its angle. */
function globe(pen: Pen, color: string, radius: number, things: readonly [number, number, (pen: Pen) => void][], cy = 1.05) {
  pen.ball(color, 0, cy, radius);
  for (const [turn, size, draw] of things) pen.at(...polar(radius - 0.02, turn - Math.PI / 2, 0, cy), size, draw, turn);
}

function house(pen: Pen, wall: string, roof: string, tall = 0.5) {
  const { look } = pen;
  pen.box(wall, -0.2, -tall, 0.4, tall);
  pen.poly(roof, [[-0.27, -tall], [0, -tall - 0.3], [0.27, -tall]]);
  pen.flat(lerpColor(wall, look.ink, 0.65), -0.055, -0.2, 0.11, 0.2);
  for (const x of [-0.1, 0.1]) pen.flat(near(look, 46, 0.84), x - 0.045, -tall + 0.07, 0.09, 0.1);
}

function tree(pen: Pen, color: string) {
  pen.flat(near(pen.look, 28, 0.36), -0.03, -0.2, 0.06, 0.2);
  for (const [y, w] of [[-0.12, 0.2], [-0.3, 0.16], [-0.46, 0.11]]) pen.poly(color, [[-w, y], [w, y], [0, y - 0.28]]);
}

const upright = (hands: readonly [Dot, Dot], face: -1 | 0 | 1 = 0, mood: Mood = 'smile'): Pose => ({ hip: [0, -0.46], neck: [0, -0.77], hands, feet: [[-0.1, -0.03], [0.1, -0.03]], face, mood, arms: [-1, 1] });

/** Pictures in a ball with a radius of one. The second entry is the hue of the air, the third its lightness by day. */
const WORLDS: readonly (readonly [(pen: Pen, world: World) => void, number, number])[] = [
  // It snows upwards, so the umbrella is held the other way round
  [(pen, { look, wear }) => {
    globe(pen, lerpColor(look.pale, near(look, 210, 0.8), 0.15), 0.85, [
      [-0.55, 0.9, (p) => house(p, near(look, 6, 0.5), look.pale)],
      [0.6, 0.95, (p) => tree(p, near(look, 150, 0.42))],
      [0.06, 0.8, (p) => drawPerson(p, { ...wear(), hat: 'bobble', sleeve: 1 }, upright([[-0.18, -0.52], [0.2, -0.42]]), { held: [null, (q) => {
        q.line(look.ink, 0.025, [0, -0.06], [0.06, 0.24]);
        q.form(near(look, 46, 0.72), (c) => {
          c.arc(0.06, 0.12, 0.2, 0, Math.PI);
          c.closePath();
        });
      }] })],
    ]);
    for (let i = 0; i < 17; i++) {
      const [x, y] = [-0.8 + ((i * 0.37) % 1.6), 0.6 - ((i * 0.53) % 1.45)];
      pen.line(withAlpha(look.pale, 0.45), 0.02, [x, y + 0.05], [x + 0.02, y + 0.16]);
      pen.disc(look.pale, x, y, 0.036);
    }
  }, 214, 0.5],
  // Round and round goes the ship
  [(pen, { look }) => {
    const sea = near(look, 205, 0.42);
    pen.form(sea, (c) => {
      for (let i = 0; i <= 80; i++) c.lineTo(...polar(0.52 + Math.abs(Math.sin(i * 0.3927)) * 0.07, (i / 80) * TAU));
      c.closePath();
    });
    pen.stroke(lerpColor(sea, look.pale, 0.45), 0.03, (c) => c.arc(0, 0, 0.42, 0, TAU));
    pen.ball(near(look, 46, 0.76), 0, 0, 0.27);
    tree(new Pen(pen.ctx, look, pen.pixel, pen.rim), near(look, 130, 0.44));
    for (const [turn, hue, size] of [[0.35, 6, 1], [2.5, 46, 0.8], [4.4, 330, 0.8]]) pen.at(...polar(0.56, turn - Math.PI / 2), size, (p) => {
      p.line(near(look, 28, 0.36), 0.03, [0, 0], [0, -0.42]);
      p.poly(look.pale, [[0.03, -0.42], [0.25, -0.1], [0.03, -0.1]]);
      p.poly(near(look, hue, 0.66), [[-0.03, -0.38], [-0.18, -0.1], [-0.03, -0.1]]);
      p.poly(near(look, hue, 0.46), [[-0.25, -0.06], [0.28, -0.06], [0.17, 0.09], [-0.17, 0.09]]);
    }, turn);
  }, 196, 0.8],
  // Dinner on the high seas of a carpet: every plate is tied down
  [(pen, { look, wear }) => {
    pen.flat(near(look, 30, 0.44), -1, 0.55, 2, 0.5);
    const cloth = look.pale;
    for (const [x, hue] of [[-0.48, 6], [0.5, 210]]) pen.at(x, 0.62, 1.05, (p) => drawPerson(p, wear(hue), upright([[x > 0 ? -0.24 : -0.06, -0.66], [x > 0 ? 0.06 : 0.24, -0.66]], 0, x > 0 ? 'open' : 'smile')));
    pen.at(0.02, 0.48, 0.85, (p) => drawPerson(p, { ...wear(130), child: true }, upright([[-0.3, -0.98], [0.3, -0.98]], 0, 'laugh')));
    pen.poly(cloth, [[-0.62, 0.12], [0.62, 0.12], [0.72, 0.56], [-0.72, 0.56]]);
    for (let i = 0; i < 7; i++) pen.flat(near(look, 6, 0.54), -0.66 + i * 0.2, 0.3, 0.1, 0.12);
    for (const x of [-0.42, 0, 0.42]) {
      for (const side of [-1, 1]) pen.line(near(look, 40, 0.5), 0.025, [x + side * 0.12, 0.08], [x + side * 0.2, 0.56]);
      pen.ball(near(look, 200, 0.7), x, 0.08, 0.17, 0.055);
      pen.ball(near(look, 24, 0.55), x, 0.05, 0.08, 0.05);
    }
  }, 46, 0.76],
  // The crack has a view, and somebody has put a chair in it
  [(pen, { look, wear }) => {
    pen.poly(near(look, 196, 0.86), [[-0.34, -1.05], [-0.1, -0.62], [-0.3, -0.36], [0.02, 0.12], [-0.12, 0.34], [0.2, 0.62], [0.44, 0.3], [0.24, 0.06], [0.44, -0.24], [0.14, -0.56], [0.3, -1.05]]);
    pen.facet(near(look, 120, 0.58), [0.06, 0.16], [0.3, 0.12], [0.44, 0.3], [0.2, 0.62], [-0.12, 0.34]);
    pen.ball(near(look, 48, 0.82), 0.06, -0.55, 0.11, 0.11, 0, 0);
    for (const points of [[[-0.3, -0.36], [-0.62, -0.5], [-0.74, -0.42]], [[-0.12, 0.34], [-0.46, 0.44], [-0.56, 0.68]], [[0.44, -0.24], [0.7, -0.3], [0.86, -0.16]], [[0.44, 0.3], [0.66, 0.42]]] as Dot[][]) pen.line(look.pale, 0.03, ...points);
    pen.at(-0.02, 0.44, 0.92, (p) => {
      p.box(near(look, 6, 0.48), -0.16, -0.36, 0.3, 0.07, 0.02);
      for (const x of [-0.13, 0.1]) p.line(near(look, 6, 0.36), 0.035, [x, -0.3], [x, 0]);
      p.line(near(look, 6, 0.36), 0.04, [-0.15, -0.34], [-0.2, -0.7]);
      drawPerson(p, wear(46), { hip: [0, -0.4], neck: [0.02, -0.71], hands: [[0.24, -0.66], [0.27, -0.72]], feet: [[0.24, -0.03], [0.3, -0.05]], face: 1, mood: 'smile' });
    });
  }, 262, 0.4],
  // A boy has won the moon
  [(pen, { look, wear, roll }) => {
    const moon = near(look, 48, 0.86);
    for (let i = 0; i < 13; i++) pen.disc(look.pale, -0.85 + ((i * 1.05) % 1.7), -0.85 + ((i * 0.29) % 1.1), 0.02 + (i % 3) * 0.01);
    globe(pen, near(look, 230, 0.36), 0.7, []);
    pen.at(0, 0.52, 1.02, (p) => drawPerson(p, { ...wear(6), child: true, style: roll < 0.5 ? 0 : 4 }, upright([[-0.3, -0.98], [0.3, -0.98]], 0, 'laugh')));
    pen.ball(moon, 0, -0.63, 0.3);
    for (const [x, y, r] of [[-0.12, -0.74, 0.07], [0.12, -0.6, 0.055], [0.1, -0.8, 0.04], [-0.1, -0.52, 0.045]]) pen.disc(lerpColor(moon, look.ink, 0.16), x, y, r);
  }, 236, 0.2],
  // The fish has a room to let
  [(pen, { look }) => {
    globe(pen, near(look, 40, 0.66), 0.6, [[-0.5, 0.8, (p) => house(p, near(look, 340, 0.66), near(look, 212, 0.4), 0.3)]]);
    for (const x of [-0.72, 0.5, 0.66]) pen.limb(near(look, 140, 0.44), [[x, 0.8], [x + 0.08, 0.4], [x - 0.05, 0.1], [x + 0.03, -0.2]], [0.05, 0.05, 0.04, 0.015]);
    const fish = near(look, 18, 0.56);
    pen.poly(fish, [[-0.3, -0.15], [-0.74, -0.44], [-0.62, -0.13], [-0.74, 0.18]]);
    pen.blob(fish, [[-0.4, -0.15], [-0.1, -0.47], [0.38, -0.36], [0.56, -0.1], [0.32, 0.17], [-0.1, 0.18]]);
    for (const x of [-0.12, 0.08]) pen.curve(look.pale, 0.07, [[x, -0.42], [x + 0.08, -0.15], [x, 0.15]]);
    pen.ball(look.pale, 0.36, -0.18, 0.09, 0.09, 0, 0);
    pen.disc(look.ink, 0.38, -0.18, 0.045);
    pen.arc(look.ink, 0.03, 0.48, -0.08, 0.09, 0.5, 2.2);
    for (const [x, y, r] of [[0.66, -0.36, 0.05], [0.6, -0.56, 0.07], [0.42, -0.72, 0.045]]) pen.arc(look.pale, 0.025, x, y, r, 0, TAU);
  }, 188, 0.62],
  // A planet with one street
  [(pen, { look }) => {
    globe(pen, near(look, 120, 0.5), 0.36, [0, 1, 2, 3, 4, 5, 6].map((i) => [(i / 7) * TAU, i % 2 ? 0.75 : 0.68, (p: Pen) => (i % 3 === 2 ? tree(p, near(look, 150, 0.38)) : house(p, [look.pale, near(look, 6, 0.56), near(look, 46, 0.76), near(look, 330, 0.66)][i % 4], near(look, [6, 212, 24, 262][i % 4], 0.4), 0.3 + (i % 3) * 0.12))]), 0);
  }, 330, 0.74],
  // The last water hole is a cup
  [(pen, { look }) => {
    pen.disc(near(look, 48, 0.86), 0.45, -0.52, 0.16);
    pen.ball(near(look, 36, 0.62), 0.6, 1.05, 0.95);
    pen.ball(near(look, 40, 0.74), -0.3, 1.18, 0.95);
    const fur = near(look, 28, 0.46);
    pen.at(-0.12, 0.42, 1, (p) => {
      for (const x of [-0.27, -0.16, 0.12, 0.22]) p.limb(fur, [[x, -0.42], [x + 0.02, -0.2], [x, 0]], [0.05, 0.035, 0.035]);
      p.blob(fur, [[-0.36, -0.42], [-0.3, -0.62], [-0.2, -0.86], [-0.08, -0.62], [0.02, -0.62], [0.12, -0.86], [0.24, -0.6], [0.3, -0.42], [0, -0.34]]);
      p.limb(fur, [[0.26, -0.5], [0.46, -0.5], [0.48, -0.86]], [0.08, 0.06, 0.05]);
      p.blob(fur, [[0.4, -0.94], [0.54, -0.98], [0.7, -0.86], [0.66, -0.78], [0.46, -0.78]]);
      p.disc(look.ink, 0.54, -0.9, 0.02);
      p.box(near(look, 6, 0.48), -0.12, -0.72, 0.16, 0.24, 0.03);
      p.box(look.pale, 0.56, -0.12, 0.18, 0.14, [0, 0, 0.06, 0.06]);
      p.limb(fur, [[-0.36, -0.46], [-0.46, -0.3]], [0.02, 0.03]);
    });
  }, 24, 0.7],
  // Big weather for a small balloon
  [(pen, { look, wear }) => {
    for (const [x, y, s] of [[-0.55, 0.42, 1], [0.5, 0.6, 1.2], [0.62, -0.5, 0.6]]) for (const [dx, dy, r] of [[-0.2, 0.03, 0.15], [0, -0.06, 0.2], [0.21, 0.03, 0.15]]) pen.disc(look.pale, x + dx * s, y + dy * s, r * s);
    pen.at(-0.02, 0.62, 0.62, (p) => {
      drawPerson(p, wear(46), upright([[-0.24, -0.98], [0.26, -0.9]], 0, 'open'));
      p.box(near(look, 32, 0.5), -0.22, -0.42, 0.44, 0.34, 0.05);
      for (const side of [-1, 1]) p.line(look.ink, 0.02, [side * 0.2, -0.42], [side * 0.36, -1.24]);
    });
    pen.ball(near(look, 6, 0.52), -0.02, -0.4, 0.46, 0.46);
    pen.clip((c) => c.arc(-0.02, -0.4, 0.46, 0, TAU), () => {
      for (const rx of [0.46, 0.27, 0.09]) pen.stroke(rx === 0.27 ? look.pale : near(look, 46, 0.76), 0.1, (c) => c.ellipse(-0.02, -0.4, rx, 0.52, 0, 0, TAU));
    });
  }, 204, 0.66],
  // The concert goes downhill
  [(pen, { look, wear }) => {
    globe(pen, near(look, 6, 0.4), 0.8, []);
    pen.at(0.06, 0.36, 1, (p) => {
      p.poly(look.ink, [[-0.06, -0.5], [0.62, -0.5], [0.72, -1.02], [0.3, -0.8], [0.12, -0.56]], 0.02);
      p.box(lerpColor(look.ink, look.pale, 0.12), -0.12, -0.5, 0.76, 0.17, 0.03);
      p.flat(look.pale, -0.14, -0.44, 0.2, 0.05);
      for (const x of [0, 0.54]) p.line(lerpColor(look.ink, look.pale, 0.12), 0.05, [x, -0.34], [x, 0.02]);
      p.box(near(look, 46, 0.6), -0.5, -0.28, 0.26, 0.07, 0.02);
      p.line(near(look, 46, 0.5), 0.04, [-0.37, -0.22], [-0.37, 0.02]);
      drawPerson(p, { ...wear(6), style: 4 }, { hip: [-0.38, -0.36], neck: [-0.36, -0.68], hands: [[-0.08, -0.52], [-0.05, -0.5]], feet: [[-0.13, -0.02], [-0.1, -0.03]], face: 1, mood: 'shut' });
    }, 0.16);
    for (const [x, y] of [[0.02, -0.62], [0.34, -0.72], [-0.3, -0.76]]) {
      pen.disc(near(look, 46, 0.78), x, y, 0.06, 0.045, -0.4);
      pen.curve(near(look, 46, 0.78), 0.025, [[x + 0.05, y], [x + 0.07, y - 0.18], [x + 0.16, y - 0.14]]);
    }
  }, 160, 0.48],
  // A whale that has not been told about the size
  [(pen, { look }) => {
    pen.flat(near(look, 208, 0.4), -1, 0.32, 2, 0.8);
    const whale = near(look, 222, 0.34);
    pen.blob(whale, [[-0.74, 0.02], [-0.5, -0.38], [0.02, -0.46], [0.46, -0.16], [0.66, -0.22], [0.86, -0.5], [0.8, 0.02], [0.52, 0.34], [-0.1, 0.46], [-0.62, 0.36]]);
    pen.poly(whale, [[0.72, -0.28], [0.54, -0.62], [0.86, -0.46], [1, -0.68], [0.92, -0.26]]);
    pen.blob(look.pale, [[-0.73, 0.1], [-0.3, 0.14], [0.16, 0.26], [-0.1, 0.43], [-0.6, 0.35]], 0);
    pen.disc(look.pale, -0.46, -0.06, 0.06);
    pen.disc(look.ink, -0.47, -0.05, 0.035);
    for (const side of [-1, 1]) pen.curve(look.pale, 0.05, [[-0.2, -0.46], [-0.2 + side * 0.06, -0.72], [-0.2 + side * 0.22, -0.78], [-0.2 + side * 0.28, -0.64]]);
    pen.at(0.12, -0.38, 0.6, (p) => house(p, near(look, 46, 0.76), near(look, 6, 0.48), 0.34), 0.1);
    pen.stroke(look.pale, 0.03, (c) => {
      for (let i = 0; i < 9; i++) c.arc(-0.9 + i * 0.23, 0.55, 0.115, Math.PI, 0, true);
    });
  }, 190, 0.8],
  // Wash day in a strong wind
  [(pen, { look, wear }) => {
    globe(pen, near(look, 100, 0.52), 0.9, [], 1.15);
    for (const x of [-0.72, 0.72]) pen.line(near(look, 28, 0.38), 0.05, [x, 0.6], [x, -0.42]);
    pen.curve(look.ink, 0.022, [[-0.72, -0.4], [0, -0.26], [0.72, -0.4]]);
    pen.poly(near(look, 6, 0.54), [[-0.6, -0.36], [-0.36, -0.31], [-0.2, 0.02], [-0.36, 0.1], [-0.42, -0.02], [-0.5, 0.06]]);
    pen.poly(look.pale, [[-0.26, -0.3], [0.1, -0.27], [0.3, 0.02], [-0.06, 0.06]]);
    pen.poly(near(look, 212, 0.44), [[0.2, -0.28], [0.44, -0.32], [0.72, -0.02], [0.6, 0.06], [0.46, -0.1], [0.5, 0.12], [0.36, 0.14]]);
    pen.at(-0.16, 0.5, 0.85, (p) => drawPerson(p, { ...wear(46), style: 2, legs: 'skirt' }, upright([[-0.16, -0.5], [0.3, -0.76]], 1, 'smile')));
  }, 200, 0.8],
  // Something is roasted over the fire mountain
  [(pen, { look, wear }) => {
    pen.poly(near(look, 14, 0.36), [[-1.3, 1.1], [-0.2, -0.16], [0.16, -0.16], [1.3, 1.1]]);
    pen.poly(near(look, 30, 0.62), [[-0.2, -0.16], [0.16, -0.16], [0.24, -0.06], [0.14, 0.14], [0.04, -0.02], [-0.1, 0.22], [-0.16, 0], [-0.3, -0.04]]);
    for (const [x, y, r] of [[0.02, -0.42, 0.13], [-0.1, -0.62, 0.17], [0.1, -0.8, 0.14]]) pen.disc(lerpColor(look.pale, look.ink, 0.12), x, y, r);
    pen.at(0.56, 0.3, 0.66, (p) => drawPerson(p, wear(200), upright([[-0.3, -0.72], [-0.26, -0.66]], -1, 'smile'), { held: [(q) => {
      q.line(near(look, 40, 0.6), 0.025, [0.05, 0.02], [-0.42, -0.2]);
      for (const k of [0, 1]) q.box(look.pale, -0.46 + k * 0.1, -0.27 + k * 0.05, 0.1, 0.09, 0.03);
    }, null] }));
  }, 12, 0.6],
  // Tea for a bee
  [(pen, { look }) => {
    globe(pen, near(look, 110, 0.48), 0.6, []);
    pen.limb(near(look, 130, 0.4), [[0.1, 0.6], [0.02, 0.2], [0.1, -0.1]], [0.04, 0.035, 0.03]);
    pen.ball(near(look, 130, 0.4), -0.14, 0.32, 0.17, 0.07, 0.5);
    for (let i = 0; i < 8; i++) pen.ball(near(look, 340, 0.62), ...polar(0.27, (i / 8) * TAU, 0.12, -0.24), 0.17, 0.1, (i / 8) * TAU);
    pen.ball(near(look, 46, 0.76), 0.12, -0.24, 0.16);
    pen.at(-0.46, -0.42, 1, (p) => {
      for (const side of [-1, 1]) p.ball(look.pale, side * 0.09, -0.17, 0.12, 0.08, side * -0.6);
      p.ball(near(look, 46, 0.76), 0, 0, 0.22, 0.14);
      for (const x of [-0.08, 0.05]) p.line(look.ink, 0.05, [x, -0.11], [x, 0.11]);
      p.disc(look.ink, 0.15, -0.03, 0.022);
      p.arc(look.ink, 0.018, 0.13, 0.01, 0.05, 0.3, 2);
      p.box(look.pale, 0.21, 0.04, 0.11, 0.08, [0, 0, 0.04, 0.04]);
    });
  }, 40, 0.84],
];

// ── Glass ─────────

function marble(pen: Pen, turn: number, hueA: number, hueB: number, air: string, content: ((pen: Pen) => void) | null) {
  const { ctx, look } = pen;
  const { ink, pale, night } = look;
  const [bandA, bandB] = [near(look, hueA, 0.5), near(look, hueB, 0.74)];
  const g = ctx.createRadialGradient(-0.25, -0.3, 0.1, 0, 0, 1);
  g.addColorStop(0, lerpColor(air, pale, night ? 0.1 : 0.22));
  g.addColorStop(0.72, air);
  g.addColorStop(1, lerpColor(air, ink, 0.32));
  pen.form(g, (c) => c.arc(0, 0, 1, 0, TAU), pen.rim, lerpColor(air, ink, 0.7));
  pen.clip((c) => c.arc(0, 0, 0.985, 0, TAU), () => {
    if (content) content(pen);
    // Ribbons of colour are twisted into the glass
    ctx.save();
    ctx.rotate(turn);
    const ribbon = (color: string, from: number, to: number, side: number) => pen.form(color, (c) => {
      c.moveTo(-1.05, side * from);
      c.bezierCurveTo(-0.5, side * (from + 0.52), 0.4, side * (from + 0.5), 1.05, side * (to - 0.1));
      c.lineTo(1.05, side * (to + 0.24));
      c.bezierCurveTo(0.4, side * (from + 0.72), -0.5, side * (to + 0.72), -1.05, side * (from + 0.3));
      c.closePath();
    }, 0);
    if (content) {
      ribbon(bandA, 0.36, 0.18, 1);
      ribbon(bandB, 0.62, 0.4, 1);
      ribbon(bandB, 0.6, 0.52, -1);
    } else {
      for (const [color, a, b] of [[bandA, 0.62, 0.1], [bandB, 0.3, 0.52], [pale, 0.06, 0.24], [bandA, -0.3, -0.1]] as const) pen.form(color, (c) => {
        c.moveTo(-1.02, a * 0.3);
        c.bezierCurveTo(-0.4, a * 1.7, 0.2, b * -1.6, 1.02, b * 0.3);
        c.bezierCurveTo(0.3, b * 0.5, -0.3, a * 2.4, -1.02, a * 0.3);
      }, 0);
    }
    ctx.restore();
    // The glass gets thick at the edge
    const thick = ctx.createRadialGradient(0, 0, 0.78, 0, 0, 1);
    thick.addColorStop(0, withAlpha(ink, 0));
    thick.addColorStop(1, withAlpha(ink, 0.42));
    pen.disc(thick, 0, 0, 1);
    pen.arc(withAlpha(pale, 0.8), 0.055, 0, 0, 0.9, 0.25, 1.25);
    pen.arc(withAlpha(pale, 0.45), 0.03, 0, 0, 0.9, 1.4, 1.75);
  });
  pen.blob(withAlpha(pale, 0.92), [[-0.76, -0.3], [-0.6, -0.62], [-0.32, -0.8], [-0.42, -0.62], [-0.6, -0.4], [-0.7, -0.24]], 0);
  pen.disc(withAlpha(pale, 0.92), -0.74, -0.12, 0.045);
}

/** A child on its belly, and the hand is as large as the matter is serious */
function player(pen: Pen, wear: Wear, shot: (pen: Pen) => void, serious: boolean) {
  const { look } = pen;
  drawPerson(pen, wear, { hip: [-0.3, -0.09], neck: [0, -0.2], hands: [[0.2, -0.04], [0.32, -0.12]], feet: [[-0.6, -0.34], [-0.7, -0.12]], legs: [-1, 1], arms: [1, 1], face: 1, nod: -0.95, mood: serious ? 'smile' : 'laugh' });
  const { skin } = wear;
  // Thumb and finger, ready to flick
  pen.limb(skin, [[0.3, -0.13], [0.42, -0.14]], [0.035, 0.05]);
  pen.ball(skin, 0.5, -0.13, 0.12, 0.1);
  for (const k of [2, 1, 0]) pen.limb(skin, [[0.54, -0.08 - k * 0.012], [0.64, -0.02 - k * 0.045], [0.56, 0 - k * 0.035]], [0.034, 0.032, 0.028]);
  pen.limb(skin, [[0.5, -0.17], [0.62, -0.25], [0.7, -0.17]], [0.036, 0.034, 0.028]);
  pen.limb(skin, [[0.46, -0.14], [0.56, -0.14], [0.65, -0.13]], [0.042, 0.038, 0.032]);
  pen.disc(lerpColor(skin, look.pale, 0.5), 0.655, -0.135, 0.02, 0.026, 0.3);
  pen.at(0.83, -0.12, 0.125, shot);
}

// scheme-mode: semantic
export const glassMarbleWorlds: PatternGenerator = {
  name: 'glass-marble-worlds',
  displayName: 'Glass Marble Worlds',
  description: 'In every glass marble is a small world, and today they are played with: in one it snows upwards, a ship sails round and round, a family has tied down the plates, one has a crack with a view, and a boy has won the moon.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const marbleSize = getParam(options, paramDefs, 'marbleSize');
    const worlds = getParam(options, paramDefs, 'worlds');
    const game = getParam(options, paramDefs, 'game');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.245, 40);
    const place = forkPlaces(rand);
    const [groundRoll, shiftX, shiftY] = rolls(place(0), 3);
    const order = shuffled(WORLDS.map((_, i) => i), place(1));
    const items = scatter(rand, width, height, unit, [{ radius: 1.02, jitter: 0.04 }, { radius: 0.5, jitter: 0.12 }, { radius: 0.17, jitter: 0.3 }], 0.05);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.016);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // A rug of diamonds
    const hue = pick([20, 340, 160, 262], groundRoll);
    const rug = single ? lerpColor(ink, bg, night ? 0.75 : 0.2) : near(look, hue, night ? 0.2 : 0.36);
    const rugDark = lerpColor(rug, ink, 0.3);
    const rugLight = lerpColor(rug, single ? pale : near(look, 40, 0.7), 0.2);
    pen.flat(rug, -halfX, -halfY, halfX * 2, halfY * 2);
    const [gx, gy] = [0.5, 0.36];
    for (let j = Math.floor(-halfY / gy) - 2; j * gy < halfY + gy * 2; j++) for (let i = Math.floor(-halfX / gx) - 2; i * gx < halfX + gx * 2; i++) {
      if (wrap(i + j, 2)) continue;
      const [x, y] = [(i + shiftX) * gx, (j + shiftY) * gy];
      const stripe = wrap(j, 6) === 0;
      pen.facet(stripe ? rugDark : wrap(i + j * 3, 4) ? lerpColor(rug, rugDark, 0.5) : rugLight, [x - gx * 0.8, y], [x, y - gy * 0.8], [x + gx * 0.8, y], [x, y + gy * 0.8]);
      if (unit > 60) pen.facet(stripe ? rugLight : rug, [x - gx * 0.36, y], [x, y - gy * 0.36], [x + gx * 0.36, y], [x, y + gy * 0.36]);
    }

    const wearFor = (own: Rand, ground: string) => wearOf(look, own, ground, look.brights.map((color) => toned(look, color, night ? 0.68 : 0.56)));
    const hues = [6, 46, 210, 130, 330, 24, 262, 186];
    const airOf = (at: number, level: number) => (single ? lerpColor(ink, pale, night ? 0.18 + level * 0.35 : 0.3 + level * 0.62) : near(look, at, night ? 0.16 + level * 0.5 : level));

    const light = (x: number, y: number, r: number, color: string) => {
      pen.disc(withAlpha(ink, night ? 0.5 : 0.36), x + r * 0.22, y + r * 0.4, r * 1.02, r * 0.86);
      // What the sun makes of the glass
      pen.disc(withAlpha(color, night ? 0.4 : 0.6), x + r * 0.6, y + r * 0.74, r * 0.52, r * 0.26, -0.5);
      pen.disc(withAlpha(lerpColor(color, pale, 0.75), 0.75), x + r * 0.66, y + r * 0.8, r * 0.26, r * 0.1, -0.5);
    };

    const counts = [0, 0, 0];
    const drawn: { x: number; y: number; r: number; lit: string; draw: (pen: Pen) => void }[] = [];
    const children: (() => void)[] = [];
    for (const item of items) {
      const { x, y, tier } = item;
      const rank = counts[tier]++;
      const [lean, a, scene, busy, big, mirror, wearRoll] = rolls(item.rand, 7);
      if (Math.abs(x) > halfX + 2.4 || Math.abs(y) > halfY + 1.6) continue;
      const hueA = hues[Math.floor(a * 8)];
      const hueB = hues[(Math.floor(a * 8) + 3) % 8];
      if (tier === 0 && wrap(rank * 0.618 + 0.45, 1) < game * 0.42) {
        // This place is taken by somebody who aims
        children.push(() => {
          pen.at(x + (mirror < 0.5 ? 0.12 : -0.12), y + 0.22, 1.36, (p) => {
            p.disc(withAlpha(ink, 0.34), 0.02, 0.03, 0.72, 0.1);
            const wear = wearFor(item.rand, rug);
            Object.assign(wear, { child: true, sleeve: 0.45, legs: wearRoll < 0.5 ? 'shorts' : 'trousers', cloth: 1 + Math.floor(wearRoll * 4) });
            player(p, wear, (q) => marble(new Pen(ctx, look, q.pixel, 0.06), lean * 3, hueA, hueB, airOf(hueA, 0.8), null), busy < 0.6);
          }, (lean - 0.5) * 0.5, mirror < 0.5);
        });
        continue;
      }
      const r = tier === 0 ? 0.96 * marbleSize : tier === 1 ? 0.47 * marbleSize : 0.14 * marbleSize * (0.8 + big * 0.4);
      const inhabited = tier === 0 ? wrap(rank * 0.618 + 0.3, 1) < worlds * 1.05 : tier === 1 && scene < worlds * 0.75;
      const [draw, airHue, level] = WORLDS[order[wrap(tier === 0 ? rank : rank * 3 + 7, order.length)]];
      const air = inhabited ? airOf(airHue, level) : airOf(hueB, 0.7);
      if (game > 0 && busy < game && tier !== 1) {
        // It has rolled here
        const from = polar(r + (tier ? 0.5 : 0.8), Math.PI + (lean - 0.5) * 1.6, x, y);
        for (const k of [-0.3, 0, 0.3]) pen.line(withAlpha(pale, 0.26), 0.022, [x, y + k * r], [from[0] + Math.abs(k) * r, from[1] + k * r]);
      }
      drawn.push({ x, y, r, lit: near(look, hueA, 0.62), draw: (p) => marble(p, inhabited ? (lean - 0.5) * 0.9 + 2.6 : lean * TAU, hueA, hueB, air, inhabited ? (q) => {
        const world: World = { look, roll: scene, wear: (at) => {
          const wear = wearFor(item.rand, air);
          if (at !== undefined && !single) Object.assign(wear, { top: distinct(wear.skin, [near(look, at, 0.5), pale, ink], 60) });
          return { ...wear, legs: wear.legs === 'bare' ? 'trousers' : wear.legs };
        } };
        q.at(0, 0, 0.97, (s) => draw(s, world));
      } : null) });
    }
    for (const { x, y, r, lit } of drawn) light(x, y, r, lit);
    for (const { x, y, r, draw } of drawn) pen.at(x, y, r, draw, 0, false, r < 0.3 ? 0.06 : 0.022);
    for (const draw of children) draw();
    ctx.restore();
  },
};
