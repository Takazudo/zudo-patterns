import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pleatSize', label: 'Pleat Size', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'scenes', label: 'Scenes (bare to rich)', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'stageHands', label: 'Stage Hands', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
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
  const size = wear.child ? 0.128 : 0.106;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

const RIM = 0.008;
/** Half the width of a folding screen, and its height */
const HALF = 0.66;
const HIGH = 0.8;

/** Colours of one play */
interface Play {
  sky: string;
  /** The same sky on the sides that look to the left */
  dusk: string;
  a: string;
  b: string;
  c: string;
  fur: string;
  skin: string;
  hair: string;
  gold: string;
}

/**
 * A picture for a pleated paper, from (-HALF, -HIGH) to (HALF, 0). It is painted twice:
 * `left` is what stands on the pleats that look to the left. Outlines stay the same,
 * so the picture still reads across the folds.
 */
type Scene = (pen: Pen, play: Play, left: boolean) => void;

const sky = (pen: Pen, play: Play, left: boolean) => pen.flat(left ? play.dusk : play.sky, -1, -1.2, 2, 1.4);
const hill = (pen: Pen, color: string, x: number, y: number, rx: number, ry: number) => pen.disc(color, x, y, rx, ry);
const pine = (pen: Pen, color: string, x: number, y: number, r: number) => {
  pen.flat(deep(pen.look, color, 0.5), x - r * 0.08, y - r * 0.3, r * 0.16, r * 0.3);
  for (const [dy, w] of [[0.2, 0.42], [0.55, 0.34], [0.9, 0.24]] as const) pen.facet(color, [x - r * w, y - r * dy], [x + r * w, y - r * dy], [x, y - r * (dy + 0.62)]);
};

const SCREENS: readonly Scene[] = [
  // The wolf. From the other side he is a sheep, more or less
  (pen, play, left) => {
    const { look } = pen;
    sky(pen, play, left);
    pen.disc(left ? look.pale : play.gold, 0.38, -0.6, 0.12);
    for (const [x, r] of [[-0.56, 0.6], [-0.36, 0.44], [0.6, 0.56], [0.42, 0.36]] as const) pine(pen, near(look, 140, left ? 0.28 : 0.42), x, -0.04, r);
    hill(pen, near(look, 100, left ? 0.4 : 0.56), 0, 0.06, 1, 0.16);
    const coat = left ? play.fur : look.pale;
    const dark = deep(look, coat, 0.35);
    pen.limb(coat, [[-0.24, -0.26], [-0.4, -0.3], [-0.5, -0.16]], [0.04, 0.07, 0.015], RIM);
    for (const x of [-0.2, -0.1, 0.08, 0.17]) pen.limb(x === -0.1 || x === 0.08 ? dark : coat, [[x, -0.22], [x - 0.01, -0.1], [x + 0.01, -0.03]], [0.045, 0.026, 0.024], RIM);
    pen.blob(coat, [[-0.28, -0.22], [-0.24, -0.38], [0, -0.38], [0.16, -0.46], [0.28, -0.34], [0.2, -0.18], [-0.1, -0.16]], RIM);
    pen.poly(coat, [[0.14, -0.55], [0.15, -0.72], [0.24, -0.6]], RIM);
    pen.poly(coat, [[0.25, -0.58], [0.31, -0.71], [0.34, -0.56]], RIM);
    pen.blob(coat, [[0.1, -0.44], [0.14, -0.58], [0.28, -0.61], [0.38, -0.53], [0.52, -0.47], [0.5, -0.41], [0.34, -0.38], [0.2, -0.33]], RIM);
    if (!left) for (const [x, y] of [[-0.2, -0.3], [-0.1, -0.35], [0, -0.3], [0.08, -0.38], [-0.12, -0.23], [0.02, -0.21], [0.16, -0.3], [0.16, -0.52], [0.23, -0.58]] as const) pen.arc(dark, 0.009, x, y, 0.035, 2.6, 6.4);
    else for (let i = 0; i < 5; i++) pen.facet(look.pale, [0.36 + i * 0.026, -0.405], [0.386 + i * 0.026, -0.41], [0.373 + i * 0.026, -0.375]);
    pen.disc(look.ink, 0.5, -0.46, 0.026, 0.02);
    pen.disc(left ? play.gold : look.ink, 0.29, -0.52, 0.018, 0.02);
    pen.disc(look.ink, 0.294, -0.52, 0.008);
  },
  // The princess, who has a moustache from the left
  (pen, play, left) => {
    const { look } = pen;
    sky(pen, play, left);
    const stone = lerpColor(play.c, look.pale, left ? 0.3 : 0.55);
    for (const x of [-0.52, 0.52]) {
      pen.box(stone, x - 0.11, -0.52, 0.22, 0.6, 0, RIM);
      pen.poly(play.a, [[x - 0.14, -0.52], [x + 0.14, -0.52], [x, -0.76]], RIM);
      pen.box(look.ink, x - 0.03, -0.4, 0.06, 0.11, [0.03, 0.03, 0, 0], 0);
    }
    pen.blob(play.hair, [[0, -0.7], [0.2, -0.6], [0.25, -0.36], [0.3, -0.08], [0.16, 0], [-0.16, 0], [-0.3, -0.08], [-0.25, -0.36], [-0.2, -0.6]], RIM);
    pen.blob(play.b, [[-0.08, -0.2], [0.08, -0.2], [0.27, -0.1], [0.32, 0.1], [-0.32, 0.1], [-0.27, -0.1]], RIM);
    pen.limb(play.skin, [[0, -0.12], [0, -0.3]], [0.055, 0.05], RIM);
    for (let i = 0; i < 7; i++) pen.disc(play.gold, (i - 3) * 0.04, -0.12 + Math.cos((i - 3) * 0.45) * 0.03, 0.016);
    pen.ball(play.skin, 0, -0.42, 0.155, 0.17, 0, RIM);
    pen.blob(play.hair, [[-0.17, -0.4], [-0.15, -0.57], [0, -0.62], [0.15, -0.57], [0.17, -0.4], [0.09, -0.52], [0, -0.55], [-0.09, -0.52]], 0);
    const mark = distinct(play.skin, [look.ink, look.pale], 55);
    for (const side of [-1, 1]) {
      pen.disc(mark, side * 0.062, -0.43, 0.015, 0.02);
      pen.arc(mark, 0.008, side * 0.064, -0.44, 0.034, Math.PI * 1.2, Math.PI * 1.8);
      pen.disc(lerpColor(play.skin, look.single ? look.ink : near(look, 6, 0.5), 0.3), side * 0.094, -0.37, 0.028, 0.02);
    }
    pen.arc(mark, 0.01, 0, -0.35, 0.045, 0.4, Math.PI - 0.4);
    if (left) for (const side of [-1, 1]) pen.blob(play.hair, [[0, -0.385], [side * 0.06, -0.4], [side * 0.15, -0.43], [side * 0.11, -0.345], [side * 0.03, -0.35]], 0.004);
    pen.poly(play.gold, [[-0.12, -0.58], [-0.14, -0.74], [-0.065, -0.66], [0, -0.78], [0.065, -0.66], [0.14, -0.74], [0.12, -0.58]], RIM);
    for (const x of [-0.07, 0, 0.07]) pen.disc(play.a, x, -0.615, 0.014);
  },
  // A ship on folded waves
  (pen, play, left) => {
    const { look } = pen;
    sky(pen, play, left);
    pen.disc(left ? look.pale : play.gold, -0.42, -0.58, 0.11);
    if (left) pen.disc(play.dusk, -0.38, -0.61, 0.095);
    const wood = lerpColor(look.hairs[1], look.skins[2], 0.35);
    for (const [x, h] of [[-0.14, 0.62], [0.12, 0.7]] as const) pen.box(wood, x - 0.012, -h - 0.05, 0.024, h - 0.1, 0, RIM);
    const cloth = left ? play.a : look.pale;
    pen.blob(cloth, [[-0.28, -0.6], [-0.02, -0.6], [0.03, -0.44], [-0.03, -0.3], [-0.28, -0.32], [-0.2, -0.45]], RIM);
    pen.blob(cloth, [[0, -0.7], [0.26, -0.7], [0.32, -0.5], [0.25, -0.31], [-0.01, -0.33], [0.08, -0.5]], RIM);
    for (const [x, y] of [[-0.12, -0.45], [0.18, -0.5]] as const) pen.disc(left ? play.gold : play.a, x, y, 0.055);
    pen.poly(play.b, [[0.12, -0.75], [0.26, -0.72], [0.12, -0.69]], RIM);
    pen.blob(wood, [[-0.36, -0.28], [0.34, -0.26], [0.46, -0.34], [0.36, -0.08], [-0.26, -0.06]], RIM);
    for (const x of [-0.18, -0.04, 0.1, 0.24]) pen.ball(play.gold, x, -0.18, 0.026, 0.026, 0, RIM);
    for (const [i, y] of [-0.13, -0.06, 0.01].entries()) {
      const water = near(look, 205, [0.62, 0.5, 0.38][i] - (left ? 0.1 : 0));
      pen.form(water, (c) => {
        c.moveTo(-1, 0.3);
        for (let k = -9; k <= 9; k++) c.quadraticCurveTo((k - 0.5) * 0.14 + i * 0.05, y - 0.1, k * 0.14 + i * 0.05, y);
        c.lineTo(1, 0.3);
      }, RIM * 0.6);
    }
  },
  // The dragon, and a knight who only wants his ball back
  (pen, play, left) => {
    const { look } = pen;
    sky(pen, play, left);
    hill(pen, lerpColor(play.c, left ? look.ink : look.pale, 0.35), 0.4, 0.02, 0.5, 0.36);
    hill(pen, near(look, 100, left ? 0.4 : 0.56), 0, 0.08, 1, 0.16);
    const skin = near(look, 140, left ? 0.36 : 0.5);
    const belly = light(look, skin, 0.5);
    for (const [x, y] of [[0.46, -0.13], [0.38, -0.27], [0.24, -0.36], [0.09, -0.34], [-0.03, -0.42], [-0.08, -0.55]] as const) pen.poly(play.a, [[x - 0.05, y], [x + 0.01, y - 0.12], [x + 0.06, y + 0.01]], RIM);
    pen.blob(left ? play.b : play.a, [[0.12, -0.34], [0.14, -0.66], [0.24, -0.6], [0.32, -0.7], [0.36, -0.58], [0.48, -0.6], [0.34, -0.32]], RIM);
    pen.limb(skin, [[0.6, -0.04], [0.48, -0.08], [0.32, -0.2], [0.1, -0.22], [-0.04, -0.36], [-0.1, -0.54]], [0.012, 0.05, 0.12, 0.12, 0.075, 0.06], RIM);
    pen.limb(belly, [[0.26, -0.13], [0.08, -0.15], [-0.07, -0.34], [-0.125, -0.5]], [0.03, 0.045, 0.03, 0.02], 0);
    for (const x of [0.06, 0.28]) pen.limb(skin, [[x, -0.16], [x - 0.02, -0.04]], [0.045, 0.034], RIM);
    pen.blob(skin, [[-0.02, -0.56], [-0.06, -0.67], [-0.18, -0.66], [-0.34, -0.6], [-0.35, -0.53], [-0.2, -0.5], [-0.08, -0.48]], RIM);
    for (const x of [-0.05, -0.12]) pen.poly(play.gold, [[x - 0.02, -0.65], [x + 0.05, -0.75], [x + 0.03, -0.63]], RIM);
    pen.disc(look.ink, -0.15, -0.61, 0.016, 0.02);
    pen.disc(look.ink, -0.32, -0.58, 0.009);
    pen.curve(look.ink, 0.008, [[-0.34, -0.54], [-0.24, -0.545], [-0.16, -0.525]]);
    if (left) pen.blob(play.a, [[-0.35, -0.54], [-0.44, -0.62], [-0.62, -0.58], [-0.52, -0.52], [-0.6, -0.46], [-0.42, -0.48]], RIM);
    const metal = lerpColor(look.pale, look.ink, 0.28);
    for (const x of [-0.48, -0.41]) pen.limb(metal, [[x, -0.14], [x, -0.02]], [0.022, 0.02], RIM);
    pen.box(metal, -0.52, -0.27, 0.14, 0.15, 0.03, RIM);
    pen.ball(metal, -0.45, -0.32, 0.06, 0.065, 0, RIM);
    pen.flat(look.ink, -0.47, -0.34, 0.07, 0.018);
    pen.blob(play.b, [[-0.46, -0.38], [-0.56, -0.46], [-0.6, -0.36], [-0.52, -0.38]], RIM);
    pen.ball(play.b, -0.56, -0.18, 0.055, 0.075, 0, RIM);
    pen.ball(play.gold, 0.14, 0, 0.055, 0.055, 0, RIM);
  },
  // The swan on the lake
  (pen, play, left) => {
    const { look } = pen;
    sky(pen, play, left);
    pen.disc(look.pale, 0.36, -0.56, 0.14);
    for (const [x, r] of [[-0.6, 0.4], [-0.46, 0.3], [0.62, 0.36]] as const) pine(pen, near(look, 140, left ? 0.26 : 0.4), x, -0.2, r);
    const lake = near(look, 205, left ? 0.4 : 0.56);
    pen.flat(lake, -1, -0.22, 2, 0.5);
    for (const [x, y, w] of [[-0.4, -0.14, 0.12], [0.44, -0.12, 0.14], [0.1, -0.02, 0.2], [-0.5, -0.04, 0.1]] as const) pen.line(light(look, lake, 0.5), 0.011, [x - w, y], [x + w, y]);
    const swan = left ? lerpColor(look.ink, look.pale, 0.12) : look.pale;
    pen.limb(swan, [[-0.2, -0.2], [-0.33, -0.36], [-0.18, -0.5], [-0.24, -0.63], [-0.36, -0.58]], [0.075, 0.05, 0.04, 0.042, 0.05], RIM);
    pen.poly(play.a, [[-0.39, -0.61], [-0.52, -0.54], [-0.38, -0.54]], RIM);
    pen.disc(distinct(swan, [look.ink, look.pale], 90), -0.335, -0.6, 0.012);
    pen.blob(swan, [[-0.32, -0.2], [-0.2, -0.32], [0.1, -0.3], [0.44, -0.42], [0.34, -0.14], [0.05, -0.05], [-0.24, -0.08]], RIM);
    for (const [i, y] of [-0.3, -0.24, -0.18].entries()) pen.limb(lerpColor(swan, look.ink, left ? 0 : 0.12 + i * 0.04), [[-0.08, y + 0.05], [0.14, y - 0.03], [0.36 - i * 0.05, y - 0.09]], [0.045, 0.045, 0.012], RIM);
    pen.poly(play.gold, [[-0.3, -0.665], [-0.31, -0.74], [-0.26, -0.7], [-0.22, -0.75], [-0.2, -0.69], [-0.15, -0.72], [-0.18, -0.65]], RIM);
  },
  // A cat above the roofs. On the left sides she is awake
  (pen, play, left) => {
    const { look } = pen;
    sky(pen, play, left);
    for (const [x, y] of [[-0.55, -0.7], [-0.36, -0.5], [0.5, -0.68], [0.36, -0.44], [0.58, -0.4]] as const) for (const turn of [0, Math.PI / 4]) pen.at(x, y, 1, (p) => p.poly(play.gold, [[0, -0.05], [0.014, 0], [0, 0.05], [-0.014, 0]], 0), turn * 2);
    for (const [i, x] of [-0.56, -0.24, 0.1, 0.42].entries()) {
      const wall = [play.a, play.c, play.b, play.a][i];
      const y = -0.12 - (i % 2) * 0.05;
      pen.box(wall, x - 0.15, y, 0.32, 0.3, 0, RIM);
      pen.poly(deep(look, [play.b, play.a, play.c, play.b][i], left ? 0.3 : 0.1), [[x - 0.19, y], [x + 0.21, y], [x + 0.13, y - 0.11], [x - 0.11, y - 0.11]], RIM);
      pen.box(play.gold, x - 0.03, y + 0.04, 0.08, 0.09, 0, RIM);
    }
    const fur = distinct(left ? play.dusk : play.sky, [look.ink, look.pale], 90);
    const face = distinct(fur, [play.gold, look.pale], 90);
    pen.limb(fur, [[0.16, -0.24], [0.42, -0.24], [0.48, -0.4], [0.4, -0.5]], [0.04, 0.036, 0.032, 0.026], RIM);
    pen.blob(fur, [[-0.24, -0.2], [-0.2, -0.42], [0, -0.5], [0.18, -0.42], [0.24, -0.2]], RIM);
    pen.poly(fur, [[-0.18, -0.6], [-0.17, -0.77], [-0.04, -0.68]], RIM);
    pen.poly(fur, [[0.18, -0.6], [0.17, -0.77], [0.04, -0.68]], RIM);
    pen.ball(fur, 0, -0.56, 0.2, 0.15, 0, RIM);
    for (const side of [-1, 1]) {
      if (left) {
        pen.disc(face, side * 0.085, -0.575, 0.04, 0.034);
        pen.disc(look.ink, side * 0.085, -0.575, 0.012, 0.03);
      } else pen.arc(face, 0.011, side * 0.085, -0.585, 0.034, 0.2, Math.PI - 0.2);
      for (const dy of [-0.02, 0.02]) pen.line(face, 0.005, [side * 0.1, -0.51 + dy * 0.4], [side * 0.27, -0.52 + dy * 1.6]);
      pen.arc(face, 0.008, side * 0.02, -0.512, 0.02, 0, Math.PI);
    }
    pen.facet(play.a, [-0.02, -0.535], [0.02, -0.535], [0, -0.515]);
  },
];

/** Pictures for an open fan with its pivot in the origin and a radius of `HIGH` */
const FANS: readonly Scene[] = [
  // The sun plays itself
  (pen, play, left) => {
    const { look } = pen;
    sky(pen, play, left);
    pen.at(0, -0.17, 0.92, (sun) => {
    for (let i = 0; i < 19; i++) sun.facet(i % 2 ? play.a : play.gold, polar(0.25, Math.PI * (1 + (i - 0.5) / 18), 0, -0.02), polar(i % 2 ? 0.5 : 0.62, Math.PI * (1 + i / 18), 0, -0.02), polar(0.25, Math.PI * (1 + (i + 0.5) / 18), 0, -0.02));
    sun.ball(play.gold, 0, -0.02, 0.33, 0.33, 0, RIM);
    for (const side of [-1, 1]) {
      if (left) sun.arc(look.ink, 0.012, side * 0.12, -0.16, 0.04, Math.PI, TAU);
      else sun.disc(look.ink, side * 0.12, -0.17, 0.022, 0.03);
      sun.disc(play.a, side * 0.2, -0.08, 0.04, 0.03);
      for (const [x, y, r] of [[0.5, -0.3, 0.09], [0.6, -0.28, 0.07], [0.42, -0.27, 0.065]] as const) sun.disc(look.pale, side * x, y, r, r * 0.7);
    }
    sun.arc(look.ink, 0.014, 0, -0.12, 0.09, 0.3, Math.PI - 0.3);
    });
  },
  // A peacock, who thinks the fan is his
  (pen, play, left) => {
    const { look } = pen;
    pen.flat(deep(look, play.b, left ? 0.3 : 0), -1, -1, 2, 1.2);
    for (const [r, n, size] of [[0.7, 15, 0.062], [0.53, 12, 0.058], [0.36, 8, 0.05]] as const) for (let i = 0; i <= n; i++) {
      const [x, y] = polar(r, Math.PI * (1 + i / n));
      pen.disc(play.gold, x, y, size * 1.15);
      pen.disc(left ? play.a : play.c, x, y, size * 0.82);
      pen.disc(look.ink, x, y, size * 0.42);
    }
    const blue = distinct(play.b, [near(look, 215, 0.4), play.a, look.ink], 80);
    pen.blob(blue, [[-0.13, 0.06], [-0.12, -0.12], [-0.04, -0.26], [0.04, -0.26], [0.12, -0.12], [0.13, 0.06]], RIM);
    pen.ball(blue, 0, -0.32, 0.07, 0.075, 0, RIM);
    for (const x of [-0.05, 0, 0.05]) {
      pen.line(play.gold, 0.007, [x * 0.4, -0.38], [x, -0.45]);
      pen.disc(play.gold, x, -0.46, 0.014);
    }
    for (const side of [-1, 1]) {
      pen.disc(look.pale, side * 0.03, -0.34, 0.018);
      pen.disc(look.ink, side * 0.03, -0.34, 0.009);
    }
    pen.poly(play.gold, [[-0.022, -0.31], [0.022, -0.31], [0, -0.265]], 0.004);
  },
  // A fish that is larger than its sea
  (pen, play, left) => {
    const { look } = pen;
    sky(pen, play, left);
    for (const [i, r] of [0.34, 0.24, 0.14].entries()) for (let k = -4; k <= 4; k++) {
      pen.ball(near(look, 205, 0.36 + i * 0.1), k * 0.17 + (i % 2) * 0.085, -r + 0.12, 0.11, 0.11, 0, RIM * 0.6);
      pen.arc(look.pale, 0.012, k * 0.17 + (i % 2) * 0.085, -r + 0.12, 0.07, Math.PI, TAU);
    }
    const scale = left ? play.b : play.a;
    pen.blob(scale, [[0.34, -0.3], [0.58, -0.22], [0.52, -0.36], [0.6, -0.5], [0.34, -0.4]], RIM);
    pen.blob(scale, [[-0.08, -0.6], [0.06, -0.72], [0.2, -0.56]], RIM);
    pen.blob(scale, [[-0.42, -0.36], [-0.2, -0.58], [0.1, -0.6], [0.38, -0.36], [0.1, -0.22], [-0.24, -0.22]], RIM);
    for (let i = 0; i < 9; i++) pen.arc(deep(look, scale, 0.35), 0.01, -0.04 + Math.floor(i / 3) * 0.1, -0.48 + (i % 3) * 0.09, 0.045, -1.3, 1.3);
    pen.ball(look.pale, -0.26, -0.43, 0.042, 0.042, 0, RIM);
    pen.disc(look.ink, -0.265, -0.43, 0.02);
    pen.curve(look.ink, 0.01, [[-0.4, -0.34], [-0.33, -0.31], [-0.27, -0.32]]);
    pen.curve(deep(look, scale, 0.35), 0.012, [[-0.14, -0.54], [-0.1, -0.42], [-0.14, -0.28]]);
  },
];

// ── Behind, above and in front of the paper ─────────

type Hand = (pen: Pen, wear: readonly Wear[], play: Play) => void;
const SIZE = 0.3;
const stand = (p: Pen, wear: Wear, hands: readonly [Dot, Dot], face: -1 | 0 | 1, mood: Mood = 'smile', extra: Extras = {}, step = 0.08) => drawPerson(p, wear, { hip: [0, -0.49], neck: [0.01 * face, -0.81], hands, feet: [[-step, -0.02], [step, -0.02]], face, mood }, extra);

/** They stand at the left edge of a stage and look at it. The ground is y = 0. */
const HANDS: readonly Hand[] = [
  // Pulls a string
  (pen, wear) => {
    pen.line(pen.look.ink, 0.006, [0.055, -0.3], [0.07, -0.98]);
    pen.at(0, 0, SIZE, (p) => stand(p, wear[0], [[0.14, -1.02], [0.18, -0.78]], 1, 'puff'));
    pen.curve(pen.look.ink, 0.006, [[0.055, -0.24], [0.0, -0.1], [0.1, -0.02], [0.03, 0.01]]);
  },
  // Pushes the pleats together
  (pen, wear) => pen.at(-0.02, 0, SIZE, (p) => drawPerson(p, { ...wear[0], legs: 'trousers' }, { hip: [-0.1, -0.45], neck: [0.12, -0.71], hands: [[0.38, -0.8], [0.4, -0.6]], feet: [[-0.4, -0.03], [-0.12, -0.03]], face: 1, mood: 'puff', legs: [-1, -1] })),
  // Two fold the sea
  (pen, wear) => {
    const water = near(pen.look, 205, 0.5);
    for (let i = 0; i < 5; i++) pen.poly(i % 2 ? deep(pen.look, water, 0.25) : light(pen.look, water, 0.25), [[-0.12 + i * 0.05, -0.17 - (i % 2) * 0.025], [-0.07 + i * 0.05, -0.17 - ((i + 1) % 2) * 0.025], [-0.07 + i * 0.05, -0.04 - ((i + 1) % 2) * 0.025], [-0.12 + i * 0.05, -0.04 - (i % 2) * 0.025]], 0.005);
    pen.at(-0.17, 0, SIZE, (p) => stand(p, wear[0], [[0.14, -0.58], [0.18, -0.5]], 1));
    pen.at(0.19, 0, SIZE, (p) => stand(p, wear[1], [[-0.14, -0.58], [-0.18, -0.5]], -1, 'open'));
  },
  // Paints a cloud from a ladder
  (pen, wear, play) => {
    const wood = lerpColor(pen.look.hairs[1], pen.look.skins[2], 0.5);
    for (const x of [-0.08, 0.08]) pen.line(wood, 0.014, [x * 1.4, 0], [x * 0.7, -0.4]);
    for (let i = 1; i < 6; i++) pen.line(wood, 0.011, [-0.105 + i * 0.008, -i * 0.068], [0.105 - i * 0.008, -i * 0.068]);
    pen.at(0, -0.2, SIZE, (p) => stand(p, { ...wear[0], legs: 'trousers' }, [[-0.14, -0.54], [0.26, -0.88]], 1, 'smile', { held: [(h) => h.box(play.a, -0.05, 0, 0.1, 0.1, 0.01), (h) => {
      h.line(wood, 0.02, [0, 0], [0.12, -0.08]);
      h.disc(h.look.pale, 0.15, -0.1, 0.035);
    }] }, 0.06));
  },
  // Carries the moon
  (pen, wear) => {
    pen.at(0, 0, SIZE, (p) => {
      stand(p, wear[0], [[0.17, -0.94], [0.21, -0.6]], 1, 'smile', {}, 0.12);
      const moon = near(p.look, 48, 0.86);
      p.form(moon, (c) => {
        c.arc(0.3, -0.78, 0.26, 0.6, 5.2);
        c.quadraticCurveTo(0.14, -0.76, 0.3 + Math.cos(0.6) * 0.26, -0.78 + Math.sin(0.6) * 0.26);
      }, 0.02);
      p.arc(p.look.ink, 0.016, 0.13, -0.8, 0.035, 0.2, Math.PI - 0.2);
    });
  },
  // Sweeps up the snow of the last play
  (pen, wear) => {
    const wood = lerpColor(pen.look.hairs[1], pen.look.skins[2], 0.5);
    pen.at(-0.04, 0, SIZE, (p) => stand(p, wear[0], [[0.12, -0.6], [0.18, -0.46]], 1, 'shut', { held: [null, (h) => {
      h.line(wood, 0.024, [-0.1, -0.24], [0.16, 0.38]);
      h.poly(near(h.look, 44, 0.6), [[0.12, 0.34], [0.2, 0.31], [0.3, 0.45], [0.12, 0.47]], 0.014);
    }] }));
    for (const [x, y] of [[0.12, -0.012], [0.15, -0.02], [0.17, -0.008], [0.14, -0.035], [0.2, -0.012]] as const) pen.disc(pen.look.pale, x, y, 0.012);
  },
  // Holds a lamp
  (pen, wear, play) => {
    pen.facet(lerpColor(play.gold, pen.look.pale, 0.4), [0.1, -0.28], [0.4, -0.5], [0.44, -0.24]);
    pen.at(0, 0, SIZE, (p) => stand(p, wear[0], [[0.17, -0.86], [0.22, -0.9]], 1, 'smile', { held: [null, (h) => h.poly(h.look.ink, [[-0.05, -0.05], [0.04, -0.05], [0.14, -0.12], [0.14, 0.12], [0.04, 0.05], [-0.05, 0.05]], 0.014)] }));
  },
  // The actor waits for his turn as a tree
  (pen, wear) => {
    const { look } = pen;
    pen.at(0, 0, SIZE, (p) => {
      stand(p, { ...wear[0], top: lerpColor(look.hairs[1], look.skins[2], 0.35), cloth: 0, low: lerpColor(look.hairs[1], look.skins[2], 0.35), legs: 'trousers', sleeve: 0.95 }, [[-0.3, -0.98], [0.3, -0.98]], 0, 'open');
      for (const [x, y, r] of [[-0.3, -1.04, 0.13], [0.3, -1.04, 0.13], [-0.14, -1.14, 0.14], [0.14, -1.14, 0.14], [0, -1.2, 0.15]] as const) p.ball(near(look, 135, 0.42), x, y, r, r, 0, 0.014);
      for (const [x, y] of [[-0.3, -1.06], [0.12, -1.18], [0.32, -1.0]] as const) p.disc(near(look, 6, 0.5), x, y, 0.035);
    });
  },
];

/** The prompter in the box below the stage, with soup */
function prompter(pen: Pen, wear: Wear, play: Play) {
  const { look } = pen;
  pen.form(deep(look, play.a, 0.3), (c) => {
    c.moveTo(-0.17, 0.06);
    c.bezierCurveTo(-0.17, -0.2, 0.17, -0.2, 0.17, 0.06);
    c.closePath();
  });
  pen.form(look.ink, (c) => {
    c.moveTo(-0.13, 0.06);
    c.bezierCurveTo(-0.13, -0.15, 0.13, -0.15, 0.13, 0.06);
    c.closePath();
  }, 0);
  pen.blob(wear.top, [[-0.08, 0.06], [-0.07, 0.015], [0, 0], [0.07, 0.015], [0.08, 0.06]], 0.005);
  pen.at(0, -0.035, 0.046, (h) => drawHead(h, wear, 0, 'laugh'), 0.1, false, 0.12);
  pen.box(play.gold, -0.18, 0.05, 0.36, 0.035, 0.01);
  pen.form(look.pale, (c) => c.arc(0.075, 0.015, 0.045, 0, Math.PI), 0.005);
  pen.disc(near(look, 24, 0.55), 0.075, 0.015, 0.04, 0.009);
  pen.limb(wear.skin, [[-0.07, 0.045], [-0.075, 0.0], [-0.045, -0.012]], [0.012, 0.011, 0.012], 0.004);
  pen.line(lerpColor(look.pale, look.ink, 0.3), 0.008, [-0.05, -0.012], [-0.02, -0.012]);
  for (const x of [0.06, 0.09]) pen.curve(look.pale, 0.005, [[x, -0.01], [x + 0.01, -0.03], [x - 0.004, -0.05], [x + 0.006, -0.07]]);
}

// scheme-mode: semantic
export const pleatedPaperTheatre: PatternGenerator = {
  name: 'pleated-paper-theatre',
  displayName: 'Pleated Paper Theatre',
  description:
    'Folding screens and fans open to a tiny theatre. Each pleat carries a piece of the scene, so that a wolf is only whole from one side and a princess has a moustache from the other, while stage hands fold the sea and the prompter eats soup.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pleatSize = getParam(options, paramDefs, 'pleatSize');
    const scenes = getParam(options, paramDefs, 'scenes');
    const stageHands = getParam(options, paramDefs, 'stageHands');
    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.56, 96);

    const [slideX, slideY, hueFirst, playFirst, handFirst] = rolls(forkRand(rand), 5);
    const stageAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.2, 1.42];
    const offX = slideX * across;
    const offY = 0.45 + (slideY - 0.5) * 0.4;
    const hue = (i: number) => (single ? lerpColor(ink, pale, [0.42, 0.66, 0.26][wrap(i, 3)]) : brights[wrap(i + Math.floor(hueFirst * brights.length), brights.length)]);
    const base = new Pen(ctx, look, unit, RIM);
    const wood = lerpColor(look.hairs[1], look.skins[2], 0.4);

    for (let row = Math.floor((-halfY - offY) / down); row * down + offY - down < halfY; row++) {
      const ground = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const wall = single ? lerpColor(bg, night ? pale : ink, 0.1 + wrap(row, 2) * 0.05) : lerpColor(bg, hue(row * 2 + 1), night ? 0.16 : 0.26);
      const top = ground - down + 0.2;
      base.flat(wall, -halfX - 0.1, top, halfX * 2 + 0.2, down);
      // Quiet boards and the strip of floor in front of them
      const seam = lerpColor(wall, night ? pale : ink, 0.08);
      for (let x = Math.floor((-halfX - offX) / 0.24) * 0.24 + offX; x < halfX; x += 0.24) base.flat(seam, x, top, 0.008, down);
      const floor = lerpColor(wood, bg, night ? 0.35 : 0.45);
      base.flat(floor, -halfX - 0.1, ground - 0.1, halfX * 2 + 0.2, 0.3);
      base.flat(deep(look, floor, 0.25), -halfX - 0.1, ground + 0.13, halfX * 2 + 0.2, 0.07);
      for (const y of [-0.05, 0.02]) base.flat(lerpColor(floor, ink, 0.12), -halfX - 0.1, ground + y, halfX * 2 + 0.2, 0.006);

      for (let col = Math.floor((-halfX - shift) / across) - 1; col * across + shift < halfX + 1.05; col++) {
        const x = shift + col * across;
        if (x < -halfX - 1.05) continue;
        const roll = rolls(stageAt(row, col, 0), 16);
        const wears = Array.from({ length: 5 }, (_, k) => wearOf(look, wearAt(row, col, k), wall));
        const serial = col * 2 + row * 3;
        const all = SCREENS.length + FANS.length;
        const number = wrap((col * 2 + row * 3) * 2 + Math.floor(playFirst * all), all);
        // Every third stage is a fan
        const fan = number % 3 === 2;
        const scene = fan ? FANS[Math.floor(number / 3)] : SCREENS[Math.floor(number / 3) * 2 + (number % 3)];
        const day = single ? lerpColor(ink, pale, 0.84) : toned(look, hue(serial + 1), 0.76);
        const dusk = single ? lerpColor(ink, pale, 0.52) : toned(look, hue(serial + 1), 0.46);
        const clear = [...Array.from({ length: Math.max(3, brights.length) }, (_, i) => hue(serial + 2 + i)), pale, ink];
        const a = distinct(day, clear, 110);
        const b = distinct(a, [...clear.slice(1).filter((color) => color !== a), ink], 100);
        const skin = distinct(day, [pick(look.skins, roll[0]), ...look.skins], 40);
        const play: Play = {
          sky: day,
          dusk,
          a,
          b,
          c: distinct(b, [...clear.slice(2).filter((color) => color !== a && color !== b), ink], 90),
          fur: lerpColor(ink, pale, 0.34),
          skin,
          hair: distinct(skin, [pick(look.hairs, roll[1]), ...look.hairs], 60),
          gold: near(look, 46, 0.84),
        };
        const curtain = distinct(wall, [hue(serial), hue(serial + 2), ink, pale], 90);
        base.at(x, ground, 1, (pen) => {
          // Posts, a beam, and what hangs from it
          for (const side of [-1, 1]) pen.box(wood, side * 0.8 - 0.018, -1.04, 0.036, 1.04, 0.006);
          pen.box(wood, -0.86, -1.07, 1.72, 0.045, 0.01);

          const pleats = fan ? Math.max(8, Math.round(13 / pleatSize)) : Math.max(4, Math.round(8 / pleatSize));
          const zig = 0.034 * Math.sqrt(pleatSize) + 0.008;
          if (!fan) {
            const wide = (HALF * 2) / pleats;
            const rise = (i: number) => (i % 2 ? zig : -zig);
            const edge = Array.from({ length: pleats + 1 }, (_, i): Dot => [-HALF + i * wide, rise(i)]);
            ctx.globalAlpha = 0.24;
            pen.facet(ink, ...edge.map(([ex, ey]): Dot => [ex + 0.03, ey - 0.03]), ...edge.map(([ex, ey]): Dot => [ex + 0.09, ey + 0.035]).reverse());
            ctx.globalAlpha = 1;
            for (let i = 0; i < pleats; i++) {
              const left = i % 2 === 1;
              const x0 = -HALF + i * wide;
              const slope = (rise(i + 1) - rise(i)) / wide;
              ctx.save();
              // A pleat turns away from us, so the picture on it leans
              ctx.transform(1, slope, 0, 1, 0, rise(i) - slope * x0 - 0.01);
              ctx.beginPath();
              ctx.rect(x0, -HIGH, wide, HIGH);
              ctx.clip();
              scene(pen, play, left);
              if (left) {
                ctx.globalAlpha = 0.2;
                pen.flat(ink, x0, -HIGH, wide, HIGH);
              } else {
                ctx.globalAlpha = 0.16;
                pen.flat(pale, x0, -HIGH, wide * 0.4, HIGH);
              }
              ctx.globalAlpha = 1;
              pen.flat(play.gold, x0, -HIGH, wide, 0.018);
              pen.flat(play.gold, x0, -0.018, wide, 0.018);
              ctx.restore();
              pen.line(i ? deep(look, left ? dusk : day, 0.55) : ink, 0.007, [x0, rise(i) - HIGH - 0.01], [x0, rise(i) - 0.01]);
            }
          } else {
            ctx.save();
            ctx.translate(0, -0.03);
            const r = HIGH * 1.02;
            const rim = (i: number) => r - (i % 2 ? zig * 0.9 : 0);
            const angle = (i: number) => Math.PI * (1.02 + (i / pleats) * 0.96);
            ctx.globalAlpha = 0.24;
            pen.at(0.05, 0.04, 1, (p) => p.facet(ink, [0, 0], ...Array.from({ length: pleats + 1 }, (_, i) => polar(rim(i), angle(i)))));
            ctx.globalAlpha = 1;
            for (let i = 0; i < pleats; i++) {
              const left = i % 2 === 1;
              const [from, to] = [polar(rim(i), angle(i)), polar(rim(i + 1), angle(i + 1))];
              ctx.save();
              ctx.beginPath();
              ctx.moveTo(0, 0);
              ctx.lineTo(...from);
              ctx.lineTo(...to);
              ctx.clip();
              scene(pen, play, left);
              if (left) {
                ctx.globalAlpha = 0.2;
                pen.facet(ink, [0, 0], from, to);
                ctx.globalAlpha = 1;
              }
              pen.line(play.gold, 0.036, from, to);
              ctx.restore();
              pen.line(deep(look, left ? dusk : day, 0.55), 0.006, polar(0.07, angle(i)), from);
            }
            for (const side of [0, pleats]) pen.limb(wood, [polar(-0.05, angle(side)), polar(r, angle(side))], [0.012, 0.022]);
            pen.ball(play.gold, 0, 0, 0.055);
            ctx.restore();
          }

          // Props on strings, in front of the paper
          const hung = scenes * 6;
          for (let i = 0; i < 6; i++) {
            if (i >= hung) continue;
            const px = [-0.6, 0.56, -0.24, 0.3, 0.04, 0.7][i] + (roll[2 + i] - 0.5) * 0.08;
            const py = -0.94 + [0.09, 0.12, 0.04, 0.03, 0.05, 0.3][i];
            pen.line(ink, 0.004, [px, -1.05], [px, py]);
            const kind = wrap(i + Math.floor(roll[8] * 4), 4);
            if (kind === 0) for (const [dx, r] of [[-0.05, 0.035], [0, 0.05], [0.055, 0.036]] as const) pen.disc(pale, px + dx, py + 0.02, r, r * 0.8);
            else if (kind === 1) pen.poly(play.gold, Array.from({ length: 10 }, (_, k) => polar(k % 2 ? 0.024 : 0.055, (k / 10) * TAU - Math.PI / 2, px, py + 0.04)), 0.005);
            else if (kind === 2) {
              pen.limb(play.b, [[px - 0.05, py + 0.02], [px, py + 0.035], [px + 0.06, py + 0.02]], [0.006, 0.018, 0.01], 0.005);
              pen.poly(play.b, [[px - 0.015, py + 0.03], [px + 0.02, py + 0.03], [px - 0.03, py - 0.03]], 0.005);
            } else pen.poly(play.a, [[px, py], [px + 0.03, py + 0.045], [px, py + 0.09], [px - 0.03, py + 0.045]], 0.005);
          }
          // The curtain, drawn to the sides
          const fold = deep(look, curtain, 0.28);
          for (const side of [-1, 1]) {
            pen.form(curtain, (c) => {
              c.moveTo(side * 0.84, -1.04);
              c.lineTo(side * 0.58, -1.04);
              c.quadraticCurveTo(side * 0.6, -0.6, side * 0.75, -0.42);
              c.quadraticCurveTo(side * 0.7, -0.2, side * 0.68, 0);
              c.lineTo(side * 0.86, 0);
              c.closePath();
            });
            for (const k of [0, 1]) pen.curve(fold, 0.01, [[side * (0.66 + k * 0.08), -1], [side * (0.7 + k * 0.05), -0.66], [side * (0.785 + k * 0.015), -0.43]]);
            for (const k of [0, 1]) pen.curve(fold, 0.01, [[side * (0.785 + k * 0.015), -0.4], [side * (0.75 + k * 0.045), -0.2], [side * (0.735 + k * 0.06), -0.01]]);
            pen.limb(play.gold, [[side * 0.735, -0.41], [side * 0.84, -0.44]], [0.016, 0.016], 0.005);
          }
          for (let i = 0; i < 9; i++) {
            pen.form(i % 2 ? fold : curtain, (c) => {
              const x0 = -0.86 + (i * 1.72) / 9;
              c.moveTo(x0, -1.06);
              c.lineTo(x0 + 1.72 / 9, -1.06);
              c.quadraticCurveTo(x0 + 0.86 / 9, -0.86, x0, -1.06);
            });
          }
          pen.flat(play.gold, -0.86, -1.075, 1.72, 0.022);
          // Foot lights
          for (let i = 0; i < 6; i++) {
            const lx = [-0.6, -0.43, -0.26, 0.26, 0.43, 0.6][i];
            pen.form(play.gold, (c) => c.arc(lx, 0.1, 0.035, Math.PI, 0), 0.006);
            pen.line(deep(look, play.gold, 0.4), 0.005, [lx, 0.1], [lx, 0.07]);
          }
          if (roll[9] < stageHands) prompter(pen, wears[0], play);
          // Somebody sits on the beam
          if (roll[10] < stageHands * 0.8) pen.at((roll[11] - 0.5) * 0.9, -1.075, SIZE * 0.86, (p) => {
            drawPerson(p, { ...wears[1], legs: 'trousers' }, { hip: [0, -0.06], neck: [0.02, -0.38], hands: [[-0.16, -0.05], [0.2, -0.16]], feet: [[0.16, 0.2], [0.24, 0.16]], face: 1, mood: 'smile' }, {
              held: [null, (h) => h.line(wood, 0.02, [-0.04, 0.03], [0.34, -0.22])],
            });
            p.line(ink, 0.012, [0.54, -0.38], [0.54, 0.36]);
            p.poly(play.gold, Array.from({ length: 10 }, (_, k) => polar(k % 2 ? 0.06 : 0.13, (k / 10) * TAU - Math.PI / 2, 0.54, 0.46)), 0.016);
          }, 0, false, 0.02);
        });
        // One between two stages, one in front
        for (const [k, side] of [-1, 1].entries()) if (roll[12 + k] < stageHands) base.at(x + side * 0.93, ground + 0.07 + k * 0.03, 1, (pen) => {
          HANDS[wrap(serial * 2 + k * 3 + Math.floor(handFirst * HANDS.length), HANDS.length)](pen, [wears[2 + k], wears[4 - k]], play);
        }, 0, side > 0, 0.007);
      }
    }
    ctx.restore();
  },
};
