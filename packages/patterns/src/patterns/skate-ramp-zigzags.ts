import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'rampSize', label: 'Ramp Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tricks', label: 'Tricks', min: 0, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'skaters', label: 'Skaters', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

/** Fur instead of skin, and the head of an animal on the shoulders */
function asBeast(look: Look, wear: Wear, beast: Beast, roll: number): Wear {
  const coat = coatOf(look, beast, roll);
  return { ...wear, skin: coat.fur, beast, coat, top: distinct(coat.fur, [wear.top, wear.trim, wear.low, look.pale, look.ink], 85) };
}

// ── Boards and riders ─────────

interface Park {
  look: Look;
  rider: (change?: Partial<Wear>, beast?: Beast) => Wear;
  deck: string;
  wheel: string;
}

/** The wheels stand on y = 0, the deck is at -0.1 */
function board(pen: Pen, { deck, wheel }: Park, half = 0.27, x = 0) {
  pen.at(x, 0, 1, (p) => {
    for (const side of [-1, 1]) {
      p.ball(wheel, side * half * 0.6, -0.042, 0.042, 0.042, 0, 0.014);
      p.disc(p.look.ink, side * half * 0.6, -0.042, 0.012);
    }
    p.limb(deck, [[-half - 0.05, -0.15], [-half * 0.72, -0.1], [half * 0.72, -0.1], [half + 0.05, -0.15]], [0.02, 0.024, 0.024, 0.02]);
  });
}

/** On the deck: a rider is drawn from here upwards */
const DECK = -0.1;
const ride = (hands: readonly [Dot, Dot], feet: readonly [Dot, Dot] = [[-0.15, -0.03], [0.16, -0.03]], hip: Dot = [-0.02, -0.38], neck: Dot = [0.06, -0.67], mood: Mood = 'smile'): Pose => ({ hip, neck, hands, feet, face: 1, mood, legs: [-1, -1] });

/** Down the slopes. The ground is y = 0 and they go to the right. Room from -0.75 to 0.75 */
const RIDES: readonly ((pen: Pen, park: Park) => void)[] = [
  // Granny drops in with her shopping
  (pen, park) => {
    const { look, rider } = park;
    board(pen, park);
    pen.at(0, DECK, 0.9, (p) => drawPerson(p, rider({ style: 2, hair: lerpColor(look.ink, look.pale, 0.76), hat: 'none', legs: 'skirt' }), ride([[-0.34, -0.72], [0.36, -0.7]], undefined, undefined, undefined, 'laugh'), { held: [(q) => {
      q.at(-0.02, 0, 1, (s) => {
        s.limb(near(look, 34, 0.62), [[-0.1, 0.12], [-0.2, -0.08]], [0.03, 0.026]);
        for (const [x, hue] of [[0.02, 6], [-0.06, 46], [0.08, 130]]) s.ball(near(look, hue, 0.54), x, 0.06, 0.045, 0.045, 0, 0.012);
        s.poly(near(look, 210, 0.5), [[-0.13, 0.08], [0.13, 0.08], [0.1, 0.3], [-0.1, 0.3]]);
        s.arc(near(look, 210, 0.36), 0.02, 0, 0.09, 0.09, Math.PI, TAU);
      }, 0.7);
    }, null] }));
    for (const [x, y, hue] of [[-0.62, -0.92, 24], [-0.74, -0.78, 6]]) pen.ball(near(look, hue, 0.56), x, y, 0.045, 0.045, 0, 0.012);
  },
  // The priest takes the rail
  (pen, park) => {
    const { look, rider } = park;
    const black = lerpColor(look.ink, look.pale, 0.08);
    pen.line(lerpColor(look.pale, look.ink, 0.35), 0.05, [-0.74, -0.2], [0.74, -0.2]);
    for (const x of [-0.6, 0.6]) pen.line(lerpColor(look.pale, look.ink, 0.35), 0.045, [x, -0.2], [x, 0.03]);
    pen.at(0, -0.2, 1, (p) => {
      board(p, park, 0.27);
      p.at(0, DECK, 0.94, (q) => drawPerson(q, rider({ top: black, low: black, trim: black, cloth: 0, legs: 'skirt', sleeve: 1, hat: 'none', style: 0, shoe: look.pale, build: 1.15 }), ride([[-0.38, -0.78], [0.4, -0.76]], undefined, undefined, undefined, 'shut'), { chest: (s) => {
        s.box(look.pale, -0.05, -0.005, 0.1, 0.035, 0.01, 0.01);
        for (const y of [0.1, 0.18, 0.26]) s.disc(look.pale, 0.03, y, 0.012);
      } }));
      for (const [x, y] of [[-0.3, 0.02], [-0.42, -0.04], [-0.38, 0.1]]) p.line(near(look, 46, 0.82), 0.022, [x + 0.08, 0], [x, y]);
    });
  },
  // The longest board belongs to a dog
  (pen, park) => {
    const { look } = park;
    board(pen, park, 0.58);
    const coat = coatOf(look, 'dog', 0.1);
    pen.at(-0.08, DECK - 0.01, 1, (p) => {
      p.limb(coat.fur, [[-0.4, -0.36], [-0.56, -0.44], [-0.62, -0.58]], [0.04, 0.035, 0.02]);
      for (const x of [-0.34, -0.24, 0.16, 0.27]) p.limb(coat.fur, [[x, -0.24], [x, -0.02]], [0.045, 0.038]);
      p.blob(coat.fur, [[-0.42, -0.36], [0.2, -0.42], [0.34, -0.34], [0.32, -0.18], [-0.38, -0.17]]);
      p.blob(coat.mark, [[-0.3, -0.38], [0.02, -0.4], [0.04, -0.26], [-0.24, -0.24]], 0);
      p.at(0.42, -0.5, 0.19, (q) => {
        drawBeast(q, 'dog', coat, 0.6, 'laugh');
        q.form(near(look, 6, 0.52), (c) => {
          c.moveTo(-0.9, -0.42);
          c.bezierCurveTo(-0.9, -1.5, 0.9, -1.5, 0.9, -0.42);
          c.closePath();
        });
      }, 0, false, 0.1);
    });
  },
  // A school of ducks
  (pen, park) => {
    const { look } = park;
    for (const [x, size] of [[0.46, 1.1], [0.02, 0.78], [-0.3, 0.72], [-0.6, 0.66]]) pen.at(x, 0, size, (p) => {
      board(p, park, 0.16);
      const coat = coatOf(look, 'duck', 0.2);
      p.poly(near(look, 28, 0.6), [[-0.06, DECK - 0.02], [0.08, DECK - 0.02], [0.02, DECK - 0.1]], 0.012);
      p.blob(coat.fur, [[-0.24, -0.34], [-0.1, -0.29], [0.1, -0.35], [0.14, -0.22], [0, -0.14], [-0.14, -0.17]]);
      p.ball(lerpColor(coat.fur, look.ink, 0.14), -0.04, -0.24, 0.08, 0.05, 0.2, 0.012);
      p.at(0.1, -0.42, 0.1, (q) => drawBeast(q, 'duck', coat, 0.7), 0, false, 0.12);
    });
  },
  // The policeman only wants a turn
  (pen, park) => {
    const { look, rider } = park;
    board(pen, park, 0.27, 0.36);
    pen.at(0.36, DECK, 0.76, (p) => drawPerson(p, rider({ child: true, hat: 'helmet' }), ride([[-0.24, -0.6], [0.32, -0.5]], undefined, undefined, undefined, 'laugh')));
    const blue = near(look, 216, 0.32);
    pen.at(-0.34, 0, 0.92, (p) => drawPerson(p, rider({ top: blue, low: blue, cloth: 0, trim: look.pale, legs: 'trousers', hat: 'cap', hatColor: blue, sleeve: 1, build: 1.3 }), { hip: [0, -0.46], neck: [0.1, -0.75], hands: [[0.38, -0.74], [0.42, -0.62]], feet: [[-0.3, -0.16], [0.2, -0.05]], face: 1, mood: 'open' }, { chest: (q) => {
      for (const y of [0.09, 0.17, 0.25]) q.disc(near(look, 46, 0.78), 0.04, y, 0.014);
    } }));
  },
  // Three plates and a glass
  (pen, park) => {
    const { look, rider } = park;
    board(pen, park);
    pen.at(0, DECK, 0.92, (p) => drawPerson(p, rider({ top: look.pale, low: look.ink, cloth: 0, legs: 'trousers', hat: 'none' }), ride([[-0.36, -0.64], [0.26, -0.98]]), { held: [null, (q) => {
      q.ball(lerpColor(look.pale, look.ink, 0.2), 0.02, -0.04, 0.24, 0.03);
      q.ball(near(look, 24, 0.55), -0.08, -0.09, 0.08, 0.055);
      q.poly(near(look, 6, 0.56), [[0.08, -0.24], [0.2, -0.24], [0.17, -0.06], [0.11, -0.06]], 0.014);
    }] }));
  },
  // Crouched, and very fast
  (pen, park) => {
    const { rider, look } = park;
    board(pen, park);
    pen.at(-0.02, DECK, 0.96, (p) => drawPerson(p, rider({ hat: 'helmet', style: 3 }), ride([[-0.36, -0.42], [0.34, -0.2]], [[-0.17, -0.03], [0.18, -0.03]], [-0.12, -0.26], [0.1, -0.46])));
    for (const [y, l] of [[-0.62, 0.3], [-0.46, 0.4], [-0.3, 0.26]]) pen.line(withAlpha(look.pale, 0.8), 0.026, [-0.46, y], [-0.46 - l, y]);
  },
  // The pram has its own wheels
  (pen, park) => {
    const { rider, look } = park;
    board(pen, park, 0.25, -0.26);
    pen.at(-0.26, DECK, 0.9, (p) => drawPerson(p, rider({ hat: 'helmet', style: 1 }), ride([[0.28, -0.42], [0.34, -0.42]])));
    const color = near(look, 330, 0.6);
    pen.at(0.38, 0, 1, (p) => {
      p.line(look.ink, 0.024, [-0.36, -0.44], [-0.18, -0.24]);
      p.at(0.02, -0.36, 0.1, (q) => drawHead(q, rider({ child: true, hat: 'none' }), 1, 'laugh'), 0, false, 0.12);
      p.form(color, (c) => {
        c.moveTo(-0.22, -0.3);
        c.lineTo(0.22, -0.3);
        c.quadraticCurveTo(0.18, -0.08, 0, -0.08);
        c.quadraticCurveTo(-0.18, -0.08, -0.22, -0.3);
      });
      p.form(lerpColor(color, look.ink, 0.2), (c) => {
        c.moveTo(-0.02, -0.3);
        c.lineTo(-0.22, -0.3);
        c.quadraticCurveTo(-0.22, -0.5, -0.04, -0.52);
        c.closePath();
      });
      for (const x of [-0.12, 0.12]) p.ball(look.pale, x, -0.05, 0.05);
    });
  },
  // Standing on the hands, because the view is better
  (pen, park) => {
    const { rider } = park;
    board(pen, park);
    pen.at(0, DECK, 0.86, (p) => drawPerson(p, rider({ legs: 'trousers', hat: 'helmet' }), { hip: [0.02, -0.62], neck: [0, -0.32], hands: [[-0.15, -0.02], [0.15, -0.02]], feet: [[-0.2, -0.96], [0.24, -1]], face: 0, mood: 'smile', arms: [1, -1], legs: [1, -1] }));
  },
  // The stick is for braking
  (pen, park) => {
    const { rider, look } = park;
    board(pen, park);
    pen.at(0, DECK, 0.94, (p) => drawPerson(p, rider({ style: 6, hair: lerpColor(look.ink, look.pale, 0.78), hat: 'cap', cloth: 4 }), ride([[-0.36, -0.36], [0.34, -0.84]]), { held: [(q) => {
      q.curve(near(look, 28, 0.4), 0.035, [[0.02, -0.08], [-0.02, -0.02], [-0.16, 0.42]]);
      for (const a of [2.6, 3, 3.4]) q.line(near(look, 46, 0.8), 0.02, polar(0.05, a, -0.16, 0.4), polar(0.13, a, -0.16, 0.4));
    }, null] }));
  },
  // A frog finds the slope just right
  (pen, park) => {
    board(pen, park);
    pen.at(0, DECK, 0.84, (p) => drawPerson(p, park.rider({ legs: 'shorts' }, 'frog'), ride([[-0.34, -0.8], [0.36, -0.82]], undefined, undefined, undefined, 'laugh')));
  },
];

/** On the points. y = 0 is the tip; they may go up to -1.3 */
const TRICKS: readonly ((pen: Pen, park: Park) => void)[] = [
  // Up in the air one has time to think it over
  (pen, park) => {
    const { look, rider } = park;
    pen.curve(withAlpha(look.pale, 0.85), 0.024, [[-0.62, 0.36], [-0.44, -0.2], [-0.2, -0.36]]);
    pen.at(0, -0.36, 1, (p) => {
      board(p, park);
      p.at(0, DECK, 0.86, (q) => drawPerson(q, rider({ hat: 'helmet' }), { hip: [0, -0.24], neck: [0.02, -0.55], hands: [[-0.16, -0.24], [0.1, -0.62]], feet: [[-0.18, -0.03], [0.18, -0.03]], legs: [1, -1], arms: [-1, 1], face: 0, mood: 'open' }));
    }, -0.1);
    // He thinks of a bed
    for (const [x, y, r] of [[0.2, -1.04, 0.025], [0.27, -1.11, 0.04]]) pen.disc(look.pale, x, y, r);
    pen.blob(look.pale, [[0.28, -1.26], [0.38, -1.42], [0.62, -1.46], [0.84, -1.38], [0.86, -1.2], [0.66, -1.12], [0.42, -1.12]]);
    pen.box(near(look, 212, 0.52), 0.42, -1.27, 0.34, 0.07, 0.02, 0.01);
    pen.ball(near(look, 46, 0.8), 0.49, -1.3, 0.06, 0.035, 0, 0.012);
    pen.line(look.ink, 0.02, [0.41, -1.36], [0.41, -1.17]);
    pen.line(look.ink, 0.02, [0.77, -1.28], [0.77, -1.17]);
  },
  // The board turns, the rider hopes
  (pen, park) => {
    const { look, rider } = park;
    pen.at(0, -0.44, 0.86, (p) => drawPerson(p, rider({ hat: 'helmet', style: 3 }), { hip: [0, -0.4], neck: [0.02, -0.7], hands: [[-0.36, -0.86], [0.38, -0.88]], feet: [[-0.24, -0.16], [0.26, -0.18]], legs: [1, -1], arms: [-1, 1], face: 0, mood: 'laugh' }));
    pen.at(0.02, -0.26, 1, (p) => board(p, park), 2.5);
    for (const a of [0.2, 3.4]) pen.arc(withAlpha(look.pale, 0.85), 0.024, 0.02, -0.28, 0.4, a, a + 1.1);
  },
  // One hand on the edge
  (pen, park) => {
    const { rider } = park;
    pen.at(0.02, 0.02, 0.88, (p) => {
      drawPerson(p, rider({ hat: 'helmet', legs: 'trousers' }), { hip: [0.14, -0.62], neck: [-0.02, -0.36], hands: [[-0.05, -0.02], [0.32, -0.6]], feet: [[0.28, -0.98], [0.46, -0.86]], face: -1, mood: 'smile', legs: [-1, -1], arms: [1, 1] });
      p.at(0.4, -0.99, 1.1, (q) => board(q, park), 0.5 + Math.PI);
    });
  },
  // Toes on the tail, and do not look down
  (pen, park) => {
    const { rider, look } = park;
    pen.box(lerpColor(look.pale, look.ink, 0.3), -0.26, -0.04, 0.52, 0.08, 0.02);
    pen.at(0.12, -0.05, 1, (p) => board(p, park), -0.2);
    pen.at(-0.04, -0.14, 0.94, (p) => drawPerson(p, rider({ hat: 'helmet', child: true }), { hip: [0, -0.44], neck: [0.02, -0.72], hands: [[-0.2, -0.46], [0.22, -0.5]], feet: [[-0.1, -0.03], [0.16, -0.08]], face: 1, nod: 0.3, mood: 'open' }));
  },
  // Break
  (pen, park) => {
    const { rider, look } = park;
    pen.box(lerpColor(look.pale, look.ink, 0.3), -0.44, -0.04, 0.88, 0.08, 0.02);
    pen.at(-0.2, -0.06, 0.84, (p) => drawPerson(p, rider(), { hip: [0, -0.06], neck: [0, -0.38], hands: [[-0.14, -0.2], [0.2, -0.46]], feet: [[-0.06, 0.34], [0.12, 0.34]], legs: [1, -1], arms: [-1, 1], face: 0, mood: 'smile' }, { held: [null, (q) => {
      q.poly(near(look, 34, 0.7), [[-0.05, -0.02], [0.07, -0.02], [0.01, 0.12]], 0.012);
      q.ball(near(look, 340, 0.7), 0.01, -0.06, 0.07, 0.07, 0, 0.012);
    }] }));
    pen.at(0.26, -0.06, 0.72, (p) => drawPerson(p, rider({}, 'cat'), { hip: [0, -0.06], neck: [0, -0.38], hands: [[-0.14, -0.1], [0.16, -0.1]], feet: [[-0.08, 0.34], [0.1, 0.34]], legs: [1, -1], arms: [-1, 1], face: 0, mood: 'shut' }));
  },
];

/** Large paint on the side of a ramp, in a field from 0 to 1.6 across and 0 to 0.6 down */
const PAINT: readonly ((pen: Pen, mark: string, base: string) => void)[] = [
  (pen, mark) => {
    for (let i = -1; i < 8; i++) pen.facet(mark, [i * 0.26, -0.1], [i * 0.26 + 0.13, -0.1], [i * 0.26 + 0.4, 0.8], [i * 0.26 + 0.27, 0.8]);
  },
  (pen, mark, base) => {
    for (let i = 0; i < 6; i++) for (let j = 0; j < 2; j++) {
      pen.disc(mark, i * 0.32 + (j % 2) * 0.16 + 0.06, 0.14 + j * 0.3, 0.115);
      pen.disc(base, i * 0.32 + (j % 2) * 0.16 + 0.06, 0.14 + j * 0.3, 0.055);
    }
  },
  (pen, mark) => {
    for (const y of [0.06, 0.26, 0.46]) {
      const points: Dot[] = [];
      for (let i = 0; i <= 16; i++) points.push([-0.1 + i * 0.12, y + (i % 2) * 0.1]);
      pen.line(mark, 0.065, ...points);
    }
  },
  (pen, mark) => {
    for (let i = 0; i < 10; i++) for (let j = 0; j < 4; j++) if ((i + j) % 2) pen.flat(mark, i * 0.17, j * 0.17, 0.17, 0.17);
  },
  (pen, mark) => {
    for (const y of [0.1, 0.3, 0.5]) pen.curve(mark, 0.075, [[-0.1, y], [0.2, y - 0.07], [0.5, y + 0.05], [0.8, y - 0.07], [1.1, y + 0.05], [1.4, y - 0.07], [1.8, y]]);
  },
  (pen, mark, base) => {
    for (const [x, y, s] of [[0.24, 0.24, 1], [0.76, 0.36, 1.1], [1.26, 0.2, 1]]) {
      for (let k = 0; k < 6; k++) pen.disc(mark, ...polar(0.12 * s, (k * TAU) / 6, x, y), 0.075 * s);
      pen.disc(base, x, y, 0.06 * s);
    }
  },
  (pen, mark, base) => {
    // Half suns
    for (const x of [0.26, 0.82, 1.38]) for (const [r, color] of [[0.26, mark], [0.18, base], [0.1, mark]] as const) pen.disc(color, x, 0.44, r);
  },
  (pen, mark) => {
    for (let i = 0; i < 7; i++) pen.facet(mark, [i * 0.27, 0.02], [i * 0.27 + 0.24, 0.02], [i * 0.27 + 0.12, 0.4]);
  },
];

// scheme-mode: semantic
export const skateRampZigzags: PatternGenerator = {
  name: 'skate-ramp-zigzags',
  displayName: 'Skate Ramp Zigzags',
  description: 'Painted ramps go up and down through the whole town: a granny drops in with her shopping, a priest grinds the rail, a dog has the longest board, one hangs in the air and thinks it over, ducks follow, and a policeman asks for a turn.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const rampSize = getParam(options, paramDefs, 'rampSize');
    const tricks = getParam(options, paramDefs, 'tricks');
    const skaters = getParam(options, paramDefs, 'skaters');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.255, 50);
    const place = forkPlaces(rand);
    const [slideX, slideY, firstSky] = rolls(place(0), 3);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const rides = shuffled(RIDES.map((_, i) => i), place(1));
    const jumps = shuffled(TRICKS.map((_, i) => i), place(2));
    const paints = shuffled(PAINT.map((_, i) => i), place(3));
    const hues = shuffled([6, 212, 46, 150, 330, 262], place(4));

    const half = 1.7 * rampSize;
    const rise = 0.9 * rampSize;
    const thick = 0.46 * rampSize;
    const down = 1.7 * (0.4 + rampSize * 0.6);
    const lean = Math.atan2(rise, half);
    const skyAt = (row: number) => {
      const k = wrap(row, 2);
      return single ? lerpColor(ink, bg, night ? 0.66 + k * 0.2 : 0.9 - k * 0.1) : near(look, pick([200, 40, 340], firstSky), night ? 0.17 + k * 0.05 : 0.84 - k * 0.07);
    };

    const firstRow = Math.floor((-halfY - rise) / down) - 1;
    pen.flat(skyAt(0), -halfX, -halfY, halfX * 2, halfY * 2);
    for (let row = firstRow; (row - 1) * down < halfY + 1.6; row++) {
      // The height of the points; the valleys lie lower by the rise
      const top = (row + (slideY - 0.5) * 0.3) * down;
      if (top + down + rise + thick < -halfY || top - 1.5 > halfY) continue;
      const shift = (slideX + wrap(row * 0.382, 1)) * half * 2;
      const xAt = (i: number) => i * half + shift;
      const yAt = (i: number) => top + (wrap(i, 2) ? rise : 0);
      const sky = skyAt(row);
      const first = Math.floor((-halfX - shift) / half) - 1;
      const last = Math.ceil((halfX - shift) / half) + 1;
      // Roofs of the town, far away
      const far = lerpColor(sky, single ? (night ? pale : ink) : near(look, 262, night ? 0.5 : 0.4), 0.15);
      for (let i = Math.floor(-halfX / 0.46) - 1; i * 0.46 < halfX + 0.5; i++) {
        const [tall, kind, w] = rolls(place(7, row, i), 3);
        const [x, y] = [i * 0.46, top + rise * 0.5 - 0.3 - tall * 0.5];
        pen.flat(far, x, y, 0.36 + w * 0.1, down);
        if (kind < 0.4) pen.facet(far, [x - 0.03, y], [x + 0.2 + w * 0.05, y - 0.18], [x + 0.42 + w * 0.1, y]);
        else if (kind < 0.55) pen.flat(far, x + 0.08, y - 0.14, 0.08, 0.16);
        for (let q = 0; q < 4; q++) pen.flat(lerpColor(far, night ? near(look, 46, 0.7) : pale, 0.42), x + 0.08 + (q % 2) * 0.14, y + 0.08 + Math.floor(q / 2) * 0.16, 0.06, 0.08);
      }

      // The band: every fold has a light and a dark side
      for (let i = first; i <= last; i++) {
        const [x0, x1, y0, y1] = [xAt(i), xAt(i + 1), yAt(i), yAt(i + 1)];
        const falling = wrap(i, 2) === 0;
        const own = place(5, row, Math.floor(i / 2));
        const [markRoll] = rolls(own, 1);
        const hue = hues[wrap(row * 2 + Math.floor(i / 2), 6)];
        const plain = single ? lerpColor(ink, pale, night ? 0.56 : [0.12, 0.34][wrap(Math.floor(i / 2), 2)]) : near(look, hue, night ? 0.5 : 0.48);
        const base = falling ? lerpColor(plain, pale, 0.12) : lerpColor(plain, ink, 0.34);
        const mark = distinct(plain, [markRoll < 0.6 ? pale : near(look, 46, 0.8), pale, ink], 90);
        const shaded = falling ? mark : lerpColor(mark, ink, 0.34);
        const outline = (c: Ctx) => {
          c.moveTo(x0, y0);
          c.lineTo(x1, y1);
          c.lineTo(x1, y1 + thick);
          c.lineTo(x0, y0 + thick);
          c.closePath();
        };
        pen.disc(withAlpha(ink, 0.1), (x0 + x1) / 2, top + rise + thick + 0.12, half * 0.5, 0.05);
        pen.form(base, outline);
        pen.clip(outline, () => {
          ctx.save();
          ctx.transform((x1 - x0) / 1.62, (y1 - y0) / 1.62, 0, thick / 0.6, x0, y0);
          PAINT[paints[wrap(i + row * 3, paints.length)]](pen, shaded, base);
          ctx.restore();
          pen.line(withAlpha(ink, 0.24), 0.05, [x0, y0 + thick], [x1, y1 + thick]);
        });
        // The way itself, seen from a little above
        const board_ = falling ? lerpColor(near(look, 36, 0.8), pale, 0.2) : near(look, 32, night ? 0.5 : 0.62);
        pen.poly(board_, [[x0, y0 - 0.05], [x1, y1 - 0.05], [x1, y1 + 0.05], [x0, y0 + 0.05]]);
        for (let q = 1; q < 8; q++) pen.line(lerpColor(board_, ink, 0.3), 0.01, [mix(x0, x1, q / 8), mix(y0, y1, q / 8) - 0.045], [mix(x0, x1, q / 8), mix(y0, y1, q / 8) + 0.045]);
      }
      // Pipes on the points
      for (let i = first; i <= last; i++) if (wrap(i, 2) === 0) pen.ball(lerpColor(pale, ink, 0.25), xAt(i), yAt(i) - 0.04, 0.06);

      for (let i = first; i <= last; i++) {
        const own = place(6, row, i);
        const [share, spot, deckRoll, wheelRoll, trail] = rolls(own, 5);
        const people = forkRand(own);
        const park: Park = {
          look,
          deck: distinct(sky, [near(look, hues[Math.floor(deckRoll * 6)], 0.46), ink], 70),
          wheel: distinct(sky, [near(look, hues[Math.floor(wheelRoll * 6)], 0.6), pale, ink], 60),
          rider: (change = {}, beast) => {
            const wear = wearOf(look, people, sky, look.brights.map((color) => toned(look, color, night ? 0.68 : 0.44)));
            if (wear.legs === 'bare') wear.legs = 'shorts';
            const dressed = { ...wear, hat: 'helmet' as const, ...change };
            return beast ? asBeast(look, dressed, beast, 0.2) : dressed;
          },
        };
        const pair = Math.floor(i / 2);
        const falling = wrap(i, 2) === 0;
        if (falling && wrap(share * 3.7, 1) < tricks * 0.8) {
          pen.at(xAt(i), yAt(i) - 0.05, 0.96, (p) => TRICKS[jumps[wrap(pair + row * 2, TRICKS.length)]](p, park), 0, spot < 0.4);
        }
        if (share < skaters && !(falling && share * 1.7 > 1)) {
          const t = falling ? mix(0.55, 0.61, spot) : mix(0.45, 0.39, spot);
          const [x, y] = [mix(xAt(i), xAt(i + 1), t), mix(yAt(i), yAt(i + 1), t) - 0.05];
          const turn = falling ? lean : -lean;
          // Everybody leaves a line behind
          const back = falling ? -1 : 1;
          for (const k of [0.1, 0.18]) pen.line(withAlpha(pale, 0.75), 0.02, [x + back * 0.42, y + back * 0.42 * Math.tan(turn) - k], [x + back * (0.56 + trail * 0.14), y + back * (0.56 + trail * 0.14) * Math.tan(turn) - k]);
          pen.at(x, y, 0.98, (p) => RIDES[rides[wrap(i * 2 + row * 5, RIDES.length)]](p, park), turn, !falling);
        }
      }
    }
    ctx.restore();
  },
};
