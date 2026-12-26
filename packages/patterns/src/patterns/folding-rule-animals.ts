import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, tossLayout, withoutColor, type Rand, type TossItem, type TossOptions } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ruleSize', label: 'Rule Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'foldAngles', label: 'Fold Angles', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'workshop', label: 'Workshop', min: 0.1, max: 1, step: 0.05, defaultValue: 0.8 },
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

/** Natural colours for an animal, as near as the palette allows */
function coatOf(look: Look, beast: Beast, roll: number): Coat {
  const { ink, pale } = look;
  const hues: Record<Beast, readonly (readonly [number, number])[]> = {
    mouse: [[230, 0.62], [30, 0.6]],
    cat: [[32, 0.66], [230, 0.4], [40, 0.9]],
    dog: [[30, 0.55], [40, 0.86], [20, 0.36]],
    bear: [[24, 0.42], [30, 0.55]],
    rabbit: [[40, 0.92], [28, 0.7]],
    frog: [[120, 0.56], [90, 0.66]],
    pig: [[350, 0.76], [10, 0.8]],
    fox: [[18, 0.56], [24, 0.6]],
    duck: [[46, 0.84], [42, 0.92]],
    penguin: [[225, 0.16], [215, 0.24]],
  };
  const fur = near(look, ...pick(hues[beast], roll));
  return { fur, belly: lerpColor(fur, pale, beast === 'penguin' ? 0.94 : 0.72), mark: lerpColor(fur, ink, 0.42) };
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

// ── Folding rules ─────────

interface Rule {
  face: string;
  edge: string;
  tick: string;
  brass: string;
}

/**
 * A rule laid along its joints. Bars take turns above and below at the joints, as in a real one.
 * `wide` is the width of a bar.
 */
function layRule(pen: Pen, look: Look, rule: Rule, joints: readonly Dot[], wide: number) {
  const { ctx, pixel } = pen;
  const bars = joints.slice(1).map((to, i) => {
    const from = joints[i];
    return { from, length: Math.hypot(to[0] - from[0], to[1] - from[1]), turn: Math.atan2(to[1] - from[1], to[0] - from[0]) };
  });
  const rim = Math.max(wide * 0.09, 1.1 / pixel);
  const bar = ({ from, length, turn }: (typeof bars)[number], above: boolean, i: number) => {
    ctx.save();
    ctx.translate(from[0], from[1]);
    ctx.rotate(turn);
    const [x, y, w, h] = [-wide * 0.5, -wide * 0.5, length + wide, wide];
    // Its shadow falls the same way for every bar
    ctx.fillStyle = withAlpha(look.ink, 0.28);
    ctx.beginPath();
    const [sx, sy] = [wide * 0.2, wide * 0.32];
    ctx.roundRect(x + Math.cos(turn) * sx + Math.sin(turn) * sy, y - Math.sin(turn) * sx + Math.cos(turn) * sy, w, h, wide * 0.42);
    ctx.fill();
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, wide * 0.42);
    ctx.lineWidth = rim * 2;
    ctx.strokeStyle = rule.edge;
    ctx.stroke();
    ctx.fillStyle = above ? rule.face : lerpColor(rule.face, look.ink, 0.12);
    ctx.fill();
    // Marks without numbers, the fifth and the tenth longer
    const step = Math.max(wide * 0.17, 3 / pixel);
    const count = Math.floor((length - wide * 0.9) / step);
    const start = (length - count * step) / 2;
    ctx.strokeStyle = rule.tick;
    ctx.lineCap = 'butt';
    ctx.lineWidth = Math.max(wide * 0.045, 0.8 / pixel);
    ctx.beginPath();
    for (let k = 0; k <= count; k++) {
      const long = k % 10 === 0 ? 0.62 : k % 5 === 0 ? 0.46 : 0.28;
      ctx.moveTo(start + k * step, -wide * 0.46);
      ctx.lineTo(start + k * step, -wide * 0.46 + wide * long);
    }
    ctx.stroke();
    ctx.fillStyle = withAlpha(look.pale, 0.35);
    ctx.fillRect(wide * 0.2, wide * 0.24, length - wide * 0.4, wide * 0.1);
    // Metal at both ends of the rule
    ctx.fillStyle = rule.brass;
    if (i === 0) {
      ctx.beginPath();
      ctx.roundRect(x, y, wide * 0.7, h, [wide * 0.42, 0, 0, wide * 0.42]);
      ctx.fill();
    }
    if (i === bars.length - 1) {
      ctx.beginPath();
      ctx.roundRect(x + w - wide * 0.7, y, wide * 0.7, h, [0, wide * 0.42, wide * 0.42, 0]);
      ctx.fill();
    }
    ctx.restore();
  };
  bars.forEach((one, i) => i % 2 && bar(one, false, i));
  bars.forEach((one, i) => i % 2 || bar(one, true, i));
  for (const [x, y] of joints.slice(1, -1)) {
    pen.ball(rule.brass, x, y, wide * 0.27, wide * 0.27, 0, wide * 0.08);
    pen.disc(lerpColor(rule.brass, look.pale, 0.6), x - wide * 0.07, y - wide * 0.08, wide * 0.08);
  }
}

interface Shop {
  pen: Pen;
  look: Look;
  wide: number;
  /** Lays the rule of this figure. The joints open or close with the fold angles. */
  rule: (joints: readonly Dot[], which?: number, wide?: number) => void;
  at: (x: number, y: number) => Dot;
  person: (x: number, y: number, size: number, pose: keyof typeof POSES, options?: { turn?: number; mirror?: boolean; child?: boolean; extra?: Extras; hat?: Hat }) => void;
  paint: (hue: number, level: number) => string;
}

const POSES = {
  climb: { hip: [0, -0.46], neck: [0.06, -0.76], hands: [[0.2, -0.98], [0.26, -0.72]], feet: [[-0.09, -0.03], [0.14, -0.22]], face: 1, legs: [-1, -1], mood: 'smile' },
  lead: { hip: [0, -0.47], neck: [-0.03, -0.79], hands: [[-0.1, -0.46], [0.3, -0.62]], feet: [[-0.14, -0.03], [0.12, -0.03]], face: 1, mood: 'laugh' },
  push: { hip: [-0.05, -0.46], neck: [0.08, -0.75], hands: [[0.32, -0.62], [0.34, -0.72]], feet: [[-0.22, -0.03], [0.08, -0.03]], face: 1, mood: 'puff' },
  look: { hip: [0, -0.47], neck: [-0.02, -0.79], hands: [[-0.14, -0.5], [0.12, -0.92]], feet: [[-0.08, -0.03], [0.08, -0.03]], face: 1, nod: -0.25, mood: 'open' },
  ride: { hip: [0, -0.06], neck: [-0.03, -0.38], hands: [[0.16, -0.2], [0.13, -0.66]], feet: [[-0.02, 0.32], [0.09, 0.32]], face: 1, arms: [1, 1], legs: [-1, -1], mood: 'laugh' },
  stuff: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.32, -0.7], [0.1, -0.44]], feet: [[-0.13, -0.03], [0.12, -0.03]], face: 1, arms: [1, 1], mood: 'puff' },
} satisfies Record<string, Pose>;

const eye = ({ pen, look, at }: Shop, x: number, y: number, r: number) => {
  pen.ball(look.pale, ...at(x, y), r * 1.5, r * 1.5, 0, r * 0.35);
  const [ex, ey] = at(x, y);
  pen.disc(look.ink, ex + r * 0.3, ey, r * 0.8);
};

/** The figures, in a circle with a radius of one. y = 0.85 is their ground. */
const FIGURES: readonly ((shop: Shop) => void)[] = [
  // A giraffe
  (shop) => {
    shop.rule([[-0.72, 0.85], [-0.6, 0.18], [-0.02, 0.06], [0.06, 0.85], [0.2, 0.06], [0.26, -0.4], [0.32, -0.88], [0.74, -0.68]]);
    const { pen, look, at } = shop;
    for (const x of [0.24, 0.36]) {
      const [hx, hy] = at(x, -0.94);
      pen.line(look.ink, 0.03, [hx, hy], [hx - 0.02, hy - 0.13]);
      pen.disc(look.ink, hx - 0.02, hy - 0.15, 0.035);
    }
    eye(shop, 0.45, -0.83, 0.035);
    shop.person(-0.36, 0.13, 0.5, 'ride', { child: true });
  },
  // A heron on one leg
  (shop) => {
    shop.rule([[0.28, 0.85], [-0.06, 0.85], [-0.02, 0.22], [-0.7, 0.02], [0.02, -0.12], [0.42, -0.2], [0.02, -0.62], [0.36, -0.88], [0.92, -0.66]]);
    eye(shop, 0.4, -0.86, 0.035);
    const { pen, at, paint } = shop;
    pen.at(...at(0.78, 0.76), 0.2, (p) => frogUp(p, paint(110, 0.5), shop.look));
  },
  // A very exact snake
  (shop) => {
    shop.rule([[-0.98, 0.5], [-0.72, 0.02], [-0.46, 0.5], [-0.2, 0.02], [0.06, 0.5], [0.32, 0.02], [0.52, -0.4], [0.92, -0.28]], 1);
    const { pen, at, paint } = shop;
    const [x, y] = at(0.98, -0.25);
    pen.curve(paint(4, 0.42), 0.026, [[x, y], [x + 0.13, y + 0.04], [x + 0.22, y - 0.02]]);
    pen.line(paint(4, 0.42), 0.022, [x + 0.12, y + 0.04], [x + 0.2, y + 0.11]);
    eye(shop, 0.68, -0.35, 0.035);
    shop.person(-0.86, 0.94, 0.62, 'look');
  },
  // A staircase
  (shop) => {
    shop.rule([[-0.94, 0.82], [-0.5, 0.82], [-0.5, 0.38], [-0.06, 0.38], [-0.06, -0.06], [0.38, -0.06], [0.38, -0.5], [0.86, -0.5]], 2);
    shop.person(-0.3, 0.32, 0.56, 'climb');
    shop.person(0.62, -0.57, 0.5, 'lead', { mirror: true, child: true });
    const { pen, at, look } = shop;
    pen.at(...at(-0.74, 0.76), 0.1, (p) => {
      const coat = coatOf(look, 'cat', 0);
      p.limb(coat.fur, [[0.6, -0.3], [1.3, -0.5], [1.4, -1.4]], [0.2, 0.16, 0.12], 0.1);
      p.blob(coat.fur, [[-0.7, 0], [-0.7, -0.9], [0, -1.5], [0.7, -0.9], [0.7, 0]], 0.1);
      p.at(-0.1, -1.7, 0.8, (h) => drawBeast(h, 'cat', coat, 1), 0, false, 0.1);
    });
  },
  // A lightning flash
  (shop) => {
    const { pen, at, look, paint } = shop;
    const cloud = lerpColor(look.ink, look.pale, look.night ? 0.5 : 0.84);
    const puffs = [[-0.5, -0.66, 0.24], [-0.16, -0.82, 0.29], [0.26, -0.8, 0.26], [0.56, -0.64, 0.2]] as const;
    for (const [x, y, r] of puffs) pen.ball(cloud, ...at(x, y), r, r, 0, 0.036);
    pen.box(cloud, at(-0.7, 0)[0], at(0, -0.62)[1], at(1.42, 0)[0], 0.2, 0.1, 0.036);
    for (const [x, y, r] of puffs) pen.disc(cloud, ...at(x, y), r);
    shop.rule([[0.14, -0.62], [-0.22, -0.06], [0.24, -0.08], [-0.1, 0.42], [0.22, 0.42], [-0.02, 0.9]], 0);
    for (const [x, y] of [[-0.56, -0.18], [0.54, -0.14], [-0.44, 0.24], [0.58, 0.34]]) pen.blob(paint(212, 0.55), [[x, y - 0.1], [x + 0.045, y + 0.03], [x, y + 0.06], [x - 0.045, y + 0.03]].map(([px, py]) => at(px, py)), 0.012);
    shop.person(0.7, 0.98, 0.56, 'look', { mirror: true });
  },
  // A dog that wants out
  (shop) => {
    shop.rule([[-0.88, -0.26], [-0.62, 0.18], [-0.7, 0.85], [-0.48, 0.2], [0.12, 0.16], [0.08, 0.85], [0.3, 0.12], [0.36, -0.38], [0.86, -0.2]]);
    const { pen, at, look, paint } = shop;
    const [ex, ey] = at(0.36, -0.42);
    pen.blob(shopTone(look, paint(26, 0.36)), [[ex + 0.02, ey - 0.06], [ex - 0.14, ey - 0.02], [ex - 0.2, ey + 0.26], [ex - 0.06, ey + 0.28], [ex + 0.06, ey + 0.06]], 0.018);
    eye(shop, 0.54, -0.35, 0.035);
    pen.ball(look.ink, ...at(0.92, -0.2), 0.055, 0.045);
    shop.person(-0.18, 0.98, 0.56, 'push', { child: true });
  },
  // A house drawn in one go
  (shop) => {
    shop.rule([[-0.56, 0.85], [-0.56, 0], [0, -0.66], [0.56, 0], [0.56, 0.85], [-0.56, 0.85], [0.56, 0], [-0.56, 0], [0.56, 0.85]], 3);
    shop.person(0.02, 0.36, 0.3, 'look', { child: true });
    shop.person(-0.86, 0.94, 0.56, 'lead');
  },
  // A snail with a square shell
  (shop) => {
    shop.rule([[-0.02, -0.08], [0.2, -0.08], [0.2, 0.2], [-0.32, 0.2], [-0.32, -0.42], [0.44, -0.42], [0.44, 0.5], [-0.62, 0.5], [-0.94, 0.66], [0.62, 0.7], [0.88, 0.1]], 1);
    const { pen, at, look } = shop;
    const [x, y] = at(0.88, 0.04);
    for (const dx of [-0.08, 0.1]) {
      pen.line(look.ink, 0.026, [x, y], [x + dx, y - 0.2]);
      pen.disc(look.ink, x + dx, y - 0.22, 0.036);
    }
    eye(shop, 0.84, 0.2, 0.032);
  },
  // A camel
  (shop) => {
    shop.rule([[-0.82, 0.85], [-0.76, 0.2], [-0.5, -0.3], [-0.24, 0.12], [0.04, -0.3], [0.26, 0.18], [0.24, 0.85], [0.4, 0.18], [0.62, -0.52], [0.98, -0.42]]);
    eye(shop, 0.74, -0.5, 0.034);
    shop.person(-0.24, 0.1, 0.52, 'ride');
  },
  // Out at sea
  (shop) => {
    const { pen, at, paint } = shop;
    for (const y of [0.72, 0.88]) pen.curve(paint(212, 0.5), 0.04, Array.from({ length: 15 }, (_, i) => at(-0.98 + i * 0.14, y + (i % 2 ? -0.05 : 0.03))));
    shop.rule([[0.04, 0.24], [0.04, -0.92], [0.64, 0.1], [-0.56, 0.1], [0.04, -0.66]], 0);
    shop.rule([[-0.84, 0.28], [-0.5, 0.64], [0.5, 0.64], [0.86, 0.28], [-0.84, 0.28]], 2);
    shop.person(-0.36, 0.32, 0.5, 'look', { hat: 'cap' });
  },
  // The small one follows its mother
  (shop) => {
    shop.rule([[-0.24, 0.8], [-0.02, 0.1], [0.2, 0.8], [0.42, 0.1], [0.62, 0.8], [0.72, 0.04], [0.98, 0.16]], 1);
    shop.rule([[-0.98, 0.8], [-0.88, 0.52], [-0.78, 0.8], [-0.68, 0.52], [-0.58, 0.8], [-0.52, 0.48], [-0.4, 0.54]], 0, shop.wide * 0.5);
    eye(shop, 0.82, 0.09, 0.034);
    eye(shop, -0.47, 0.5, 0.02);
    const { pen, at, paint } = shop;
    const [x, y] = at(0.72, -0.06);
    for (const side of [-1, 1]) pen.poly(paint(4, 0.44), [[x, y], [x + side * 0.14, y - 0.09], [x + side * 0.14, y + 0.07]], 0.016);
    shop.person(0.06, 0.1, 0.56, 'ride');
  },
  // A crocodile
  (shop) => {
    const { pen, at, look } = shop;
    const teeth = (from: Dot, to: Dot, side: number) => {
      for (let i = 0; i < 5; i++) {
        const [a, b, tip] = [between(from, to, i / 5), between(from, to, (i + 0.8) / 5), between(from, to, (i + 0.4) / 5)];
        pen.poly(look.pale, [at(...a), at(...b), at(tip[0], tip[1] + side * 0.12)], 0.014);
      }
    };
    teeth([0.36, -0.08], [0.9, -0.34], 1);
    teeth([0.36, 0.28], [0.92, 0.38], -1);
    shop.rule([[-1, 0.54], [-0.72, 0.3], [-0.52, 0.02], [-0.32, 0.3], [-0.12, 0.02], [0.08, 0.3], [0.24, 0.02], [0.96, -0.42]], 3);
    shop.rule([[-0.9, 0.62], [-0.3, 0.44], [0.32, 0.34], [0.98, 0.44]], 3);
    eye(shop, 0.34, -0.12, 0.05);
    shop.person(0.6, 0.96, 0.4, 'look', { child: true });
  },
  // A fir tree
  (shop) => {
    shop.rule([[0, -0.94], [0.26, -0.5], [-0.34, -0.42], [0.46, -0.06], [-0.54, 0.06], [0.66, 0.4], [-0.72, 0.52], [0, 0.54], [0, 0.9]], 0);
    const { pen, at, paint } = shop;
    for (const [x, y, hue] of [[0.27, -0.42, 4], [-0.35, -0.32, 212], [0.47, 0.04, 46], [-0.55, 0.17, 4], [0.67, 0.5, 300], [-0.72, 0.62, 46]]) pen.ball(paint(hue, 0.52), ...at(x, y), 0.065, 0.065, 0, 0.016);
    shop.person(0.5, 0.98, 0.5, 'climb', { mirror: true });
  },
  // Back into the pocket with it
  (shop) => {
    shop.rule([[-0.1, 0.3], [0.32, -0.14], [0.16, -0.62], [0.62, -0.66], [0.5, -0.12], [0.98, 0.02], [0.62, 0.44], [0.94, 0.78]], 0);
    const { paint, look } = shop;
    const cloth = shopTone(look, paint(212, 0.36));
    shop.person(-0.24, 0.96, 1.6, 'stuff', { hat: 'cap', extra: { chest: (p) => {
      p.box(cloth, -0.085, 0.14, 0.17, 0.26, 0.02, 0.012);
      p.box(lerpColor(cloth, look.pale, 0.25), 0.0, 0.26, 0.09, 0.09, 0.012, 0.01);
      for (const x of [-0.06, 0.06]) p.line(cloth, 0.022, [x, 0.02], [x, 0.16]);
      p.line(paint(46, 0.7), 0.016, [-0.05, 0.2], [-0.05, 0.3]);
    } } });
  },
];

const shopTone = (look: Look, color: string) => distinct(look.pale, [color, look.ink], 40);

/** A frog that looks up at the heron */
function frogUp(pen: Pen, green: string, look: Look) {
  pen.blob(green, [[-0.7, 0.4], [-0.6, -0.2], [0, -0.5], [0.6, -0.2], [0.7, 0.4]], 0.08);
  for (const side of [-1, 1]) {
    pen.limb(green, [[side * 0.5, 0.1], [side * 0.86, 0.1], [side * 0.7, 0.44], [side * 1, 0.46]], [0.16, 0.15, 0.1, 0.07], 0.08);
    pen.ball(green, side * 0.34, -0.5, 0.24, 0.24, 0, 0.08);
    pen.disc(look.ink, side * 0.3, -0.58, 0.09);
  }
  pen.arc(look.ink, 0.07, 0, -0.24, 0.34, 0.2 * Math.PI, 0.8 * Math.PI);
}

/** Things on the bench, about one unit in radius */
const TOOLS: readonly ((pen: Pen, look: Look, paint: Shop['paint']) => void)[] = [
  // Pencil
  (pen, look, paint) => {
    pen.poly(paint(38, 0.82), [[-0.7, -0.13], [-1.06, 0], [-0.7, 0.13]], 0.035);
    pen.facet(look.ink, [-0.93, -0.045], [-1.06, 0], [-0.93, 0.045]);
    pen.box(paint(4, 0.46), -0.7, -0.13, 1.4, 0.26, 0, 0.035);
    pen.flat(light(look, paint(4, 0.46), 0.35), -0.7, -0.05, 1.4, 0.07);
    pen.box(paint(46, 0.7), 0.7, -0.13, 0.14, 0.26, 0, 0.035);
    pen.box(paint(345, 0.7), 0.84, -0.13, 0.17, 0.26, 0.06, 0.035);
  },
  // Set square
  (pen, look, paint) => {
    pen.form(paint(135, 0.52), (c) => {
      c.moveTo(-0.8, 0.7);
      c.lineTo(-0.8, -0.9);
      c.lineTo(0.8, 0.7);
      c.closePath();
      c.moveTo(-0.5, 0.42);
      c.lineTo(0.12, 0.42);
      c.lineTo(-0.5, -0.2);
      c.closePath();
    }, 0.035);
    for (let i = 0; i < 9; i++) pen.line(look.ink, 0.02, [-0.8 + i * 0.17, 0.7], [-0.8 + i * 0.17, 0.7 - (i % 2 ? 0.08 : 0.14)]);
  },
  // Hammer
  (pen, look, paint) => {
    pen.limb(paint(28, 0.5), [[0, -0.5], [0.02, 0.2], [0, 0.95]], [0.07, 0.08, 0.1], 0.035);
    pen.blob(lerpColor(look.ink, look.pale, 0.5), [[-0.5, -0.8], [0.1, -0.82], [0.7, -0.6], [0.1, -0.56], [-0.5, -0.5]], 0.035);
  },
  // A long shaving
  (pen, look, paint) => shaving(pen, look, paint(36, 0.8), 0.9),
  // Glue pot
  (pen, look, paint) => {
    pen.box(paint(212, 0.42), -0.5, -0.4, 1, 1.05, 0.12, 0.035);
    pen.box(paint(46, 0.8), -0.36, -0.1, 0.72, 0.42, 0.04, 0.03);
    pen.curve(look.ink, 0.04, [[-0.22, 0.1], [-0.1, 0], [0.02, 0.18], [0.12, 0.06], [0.24, 0.14]]);
    pen.poly(paint(4, 0.46), [[-0.26, -0.4], [-0.1, -0.86], [0.1, -0.86], [0.26, -0.4]], 0.035);
  },
];

/** A curl of wood */
function shaving(pen: Pen, look: Look, color: string, r: number) {
  const points = Array.from({ length: 16 }, (_, i) => polar(r * (0.95 - i * 0.052), i * 0.62));
  pen.limb(color, points, points.map((_, i) => r * (0.13 - i * 0.004)), 0.04);
  if (pen.pixel * r > 10) pen.curve(light(look, color, 0.5), r * 0.03, points);
}

// scheme-mode: semantic
export const foldingRuleAnimals: PatternGenerator = {
  name: 'folding-rule-animals',
  displayName: 'Folding Rule Animals',
  description: 'A wooden folding rule can be anything on the workbench: a giraffe, a heron, a very exact snake, a staircase or a lightning flash. A carpenter tries to get his back into the pocket, and a small rule follows its mother.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ruleSize = getParam(options, paramDefs, 'ruleSize');
    const foldAngles = getParam(options, paramDefs, 'foldAngles');
    const workshop = getParam(options, paramDefs, 'workshop');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 1, 170);
    const place = forkPlaces(rand);
    const [boardShift] = rolls(place(0), 1);
    const deck = shuffled(FIGURES, place(1));
    const tools = shuffled(TOOLS, place(2));
    const items = scatter(rand, width, height, unit, [{ radius: 0.232, jitter: 0.08 }, { radius: 0.078, jitter: 0.2 }, { radius: 0.03, jitter: 0.3 }], 0.01);

    const paint = (hue: number, level: number) => near(look, hue, level);
    const wood = lerpColor(lerpColor(near(look, 10, night ? 0.22 : 0.4), near(look, 44, night ? 0.22 : 0.4), 0.5), lerpColor(ink, pale, night ? 0.2 : single ? 0.36 : 0.42), single ? 0.4 : 0.6);
    const brass = near(look, 44, 0.66);
    const rule = (hue: number, level: number): Rule => {
      const face = near(look, hue, level);
      return { face, edge: lerpColor(face, ink, 0.78), tick: distinct(face, [ink, pale]), brass };
    };
    const rules: Rule[] = [
      { ...rule(48, 0.84) },
      { ...rule(48, 0.84), face: lerpColor(pale, brass, 0.08), tick: ink, edge: lerpColor(pale, ink, 0.78) },
      rule(6, single ? 0.8 : 0.5),
      rule(135, single ? 0.72 : 0.56),
      rule(212, single ? 0.66 : 0.52),
    ];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.005);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    // The boards of the bench
    pen.flat(wood, -halfX, -halfY, halfX * 2, halfY * 2);
    const plank = 0.29;
    for (let j = Math.floor(-halfY / plank) - 1; j * plank < halfY + plank; j++) {
      const y = (j + boardShift) * plank;
      const [tone] = rolls(place(3, j), 1);
      pen.flat(lerpColor(wood, tone < 0.5 ? ink : pale, Math.abs(tone - 0.5) * 0.18), -halfX, y, halfX * 2, plank);
      const grain = lerpColor(wood, ink, 0.17);
      for (let k = 0; k < 4; k++) {
        const [a, b] = rolls(place(4, j, k), 2);
        pen.stroke(grain, 0.0024, (c) => {
          const gy = y + plank * (0.14 + k * 0.22 + a * 0.08);
          const first = Math.floor(-halfX / 0.4) - 1;
          c.moveTo(first * 0.4, gy);
          for (let i = first; i * 0.4 < halfX + 0.4; i++) c.quadraticCurveTo((i + 0.5) * 0.4, gy + (wrap(i, 2) ? 0.025 : -0.025) * b, (i + 1) * 0.4, gy);
        });
      }
      pen.flat(lerpColor(wood, ink, 0.45), -halfX, y - 0.003, halfX * 2, 0.006);
      for (let i = Math.floor(-halfX / 1.7) - 1; i * 1.7 < halfX + 1.7; i++) {
        const [at] = rolls(place(5, i, j), 1);
        const x = (i + at) * 1.7;
        pen.flat(lerpColor(wood, ink, 0.45), x, y, 0.005, plank);
        for (const [dx, dy] of [[-0.03, 0.05], [0.035, 0.05], [-0.03, plank - 0.05], [0.035, plank - 0.05]]) pen.disc(lerpColor(wood, ink, 0.5), x + dx, y + dy, 0.007);
      }
    }

    let heroes = 0;
    let helpers = 0;
    const scenes: (() => void)[] = [];
    for (const item of items) {
      const [mirrorRoll, lean, kind, colour] = rolls(item.rand, 4);
      const which = item.tier === 0 ? heroes++ : item.tier === 1 ? helpers++ : 0;
      const size = item.r * (item.tier === 0 ? ruleSize * 1.06 : 1);
      if (Math.abs(item.x) > halfX + size * 1.35 || Math.abs(item.y) > halfY + size * 1.35) continue;
      if (item.tier > 0) {
        if (kind > workshop + 0.1) continue;
        pen.at(item.x, item.y, size, (p) => {
          if (item.tier === 1) tools[which % tools.length](p, look, paint);
          else if (colour < 0.6) shaving(p, look, lerpColor(near(look, 36, night ? 0.6 : 0.84), pale, 0.2), 0.9);
          else {
            // A screw
            const steel = lerpColor(ink, pale, 0.62);
            p.poly(steel, [[-0.5, -0.12], [0.9, 0], [-0.5, 0.12]], 0.05);
            for (let k = 0; k < 5; k++) p.line(ink, 0.05, [-0.4 + k * 0.2, -0.13 + k * 0.016], [-0.34 + k * 0.2, 0.13 - k * 0.016]);
            p.box(steel, -0.72, -0.28, 0.2, 0.56, 0.08, 0.05);
          }
        }, item.rotation);
        continue;
      }
      scenes.push(() => pen.at(item.x, item.y, size, (p) => {
        const people: (() => void)[] = [];
        // Closed angles make a figure narrow and tall, open ones wide and flat
        const squeeze = 1.17 - foldAngles * 0.34;
        const at = (x: number, y: number): Dot => [x * squeeze, (y - 0.1) / squeeze + 0.1];
        const main = colour < 0.4 ? 0 : colour < 0.68 ? 1 : pick([2, 3, 4], (colour - 0.68) / 0.32);
        let number = 0;
        deck[which % deck.length]({
          pen: p,
          look,
          wide: 0.135,
          at,
          paint,
          rule: (joints, other = 0, wide = 0.135) => layRule(p, look, rules[(main + (other === 2 && main !== 0 ? 0 : other)) % rules.length], joints.map(([x, y]) => at(x, y)), wide),
          person: (x, y, tall, pose, { turn = 0, mirror = false, child = false, extra = {}, hat = 'none' } = {}) => {
            const own = place(6, which, number++);
            const there = own();
            const wear = wearOf(look, own, wood, look.brights.map((color) => toned(look, color, 0.62)));
            wear.child = child;
            if (hat !== 'none') wear.hat = hat;
            if (pose === 'ride') wear.legs = 'trousers';
            if (there > workshop + 0.25 && pose !== 'stuff') return;
            const [px, py] = at(x, y);
            people.push(() => {
              if (pose !== 'ride') p.disc(withAlpha(ink, 0.25), px + 0.03, py, tall * 0.2, tall * 0.045);
              p.at(px, py, tall, (body) => drawPerson(body, wear, POSES[pose], extra), turn, mirror, 0.024);
            });
          },
        });
        for (const draw of people) draw();
      }, (lean - 0.5) * 0.24, mirrorRoll < 0.5));
    }
    for (const draw of scenes) draw();
    ctx.restore();
  },
};
