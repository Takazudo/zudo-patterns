import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cubicleSize', label: 'Cubicle Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'expedition', label: 'Expedition', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'jungle', label: 'Jungle', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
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
  /** Another head instead of the human one, with a radius of one */
  skull?: (pen: Pen) => void;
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
    if (extra.skull) extra.skull(head);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}
/** Ways to stand and sit. Seats are as high as the hip. */
const STANCES = {
  sit: { hip: [-0.02, -0.02], neck: [0, -0.35], hands: [[0.16, -0.12], [0.2, -0.1]], feet: [[0.27, 0.22], [0.3, 0.24]] },
  walk: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[-0.12, -0.5], [0.18, -0.54]], feet: [[-0.15, -0.03], [0.14, 0]] },
  hold: { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[0.2, -0.66], [0.24, -0.62]], feet: [[-0.07, 0], [0.09, 0]] },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.98], [0.2, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.28, -0.96]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.26, -0.88], [0.28, -0.72]], feet: [[0.05, -0.1], [-0.02, 0]] },
} satisfies Record<string, Pose>;

// ── Animals dressed like people. The head has a radius of one. ─────────

type BeastKind = 'cat' | 'mouse' | 'hedgehog' | 'badger' | 'mole' | 'fox' | 'owl' | 'rabbit' | 'bear' | 'frog' | 'bat' | 'sheep';

interface Coat {
  base: string;
  /** Stripes, prickles, the back of the head */
  mark: string;
  belly: string;
  pink: string;
}

function coatOf(look: Look, kind: BeastKind): Coat {
  const { ink, pale, single } = look;
  const grey = (level: number) => lerpColor(ink, pale, level);
  const hue = (at: number, level: number, blend = 0) => (single ? grey(level) : lerpColor(near(look, at, level), grey(level), blend));
  const pink = single ? grey(0.5) : near(look, 6, 0.66);
  const coats: Record<BeastKind, readonly [string, string, string]> = {
    cat: [hue(30, 0.66), hue(18, 0.4), pale],
    mouse: [hue(30, 0.68, 0.62), hue(30, 0.5, 0.5), grey(0.94)],
    hedgehog: [lerpColor(hue(36, 0.8), pale, 0.4), hue(26, 0.36, 0.4), pale],
    badger: [grey(0.94), grey(0.16), grey(0.62)],
    mole: [hue(250, 0.4, 0.6), grey(0.2), hue(20, 0.7, 0.4)],
    fox: [hue(18, 0.56), hue(14, 0.32), pale],
    owl: [hue(28, 0.5, 0.25), hue(24, 0.32, 0.2), lerpColor(hue(40, 0.82), pale, 0.4)],
    rabbit: [hue(34, 0.78, 0.55), hue(30, 0.6, 0.4), pale],
    bear: [hue(24, 0.42, 0.25), hue(20, 0.26, 0.2), hue(34, 0.72, 0.2)],
    frog: [hue(125, 0.56), hue(140, 0.36), hue(80, 0.84)],
    bat: [hue(280, 0.36, 0.4), hue(280, 0.22, 0.3), hue(330, 0.6, 0.4)],
    sheep: [grey(0.4), pale, grey(0.5)],
  };
  const [base, mark, belly] = coats[kind];
  return { base, mark, belly, pink };
}

/** `turn` moves the face to one side, from -1 to 1. */
function beastHead(pen: Pen, kind: BeastKind, { base, mark, belly, pink }: Coat, turn = 0, mood: Mood = 'smile') {
  const { look } = pen;
  const s = turn * 0.3;
  const both = (draw: (side: number) => void) => [-1, 1].forEach(draw);
  const eyeAt = (side: number): Dot => [s + side * 0.42, -0.06];
  const eyes = (behind: string, size = 0.13, lift = 0) => both((side) => {
    const [x, y] = eyeAt(side);
    const tone = distinct(behind, [look.ink, look.pale], 90);
    if (mood === 'shut' || mood === 'sleep' || mood === 'laugh') {
      const up = mood === 'laugh';
      pen.arc(tone, 0.11, x, y + lift + (up ? 0.08 : -0.06), 0.17, up ? Math.PI + 0.2 : 0.2, up ? TAU - 0.2 : Math.PI - 0.2);
    } else {
      pen.disc(tone, x, y + lift, size, size * 1.25);
      pen.disc(distinct(tone, [look.pale, look.ink], 90), x + size * 0.3, y + lift - size * 0.45, size * 0.36);
    }
  });
  const mouth = (behind: string, y: number, w = 0.17) => {
    const tone = distinct(behind, [look.ink, look.pale], 90);
    if (mood === 'open' || mood === 'laugh') pen.form(tone, (c) => {
      c.moveTo(s * 1.3 - w * 1.2, y);
      c.quadraticCurveTo(s * 1.3, y + 0.06, s * 1.3 + w * 1.2, y);
      c.quadraticCurveTo(s * 1.3, y + w * 2.8, s * 1.3 - w * 1.2, y);
    }, 0);
    else both((side) => pen.arc(tone, 0.085, s * 1.3 + side * w * 0.8, y - 0.02, w * 0.8, 0.1, Math.PI - 0.1));
  };
  const nose = (color: string, y: number, r = 0.14) => pen.ball(color, s * 1.4, y, r, r * 0.76, 0, 0);
  const whiskers = (behind: string) => both((side) => {
    for (const k of [-0.1, 0.12]) pen.line(distinct(behind, [look.ink, look.pale], 90), 0.05, [s + side * 0.62, 0.42 + k * 0.6], [s + side * 1.22, 0.38 + k * 1.8]);
  });
  const skull = (color: string, rx = 1, ry = 0.94) => pen.blob(color, [[0, -ry], [rx * 0.76, -ry * 0.68], [rx, 0.1], [rx * 0.66, 0.78], [0, 0.98], [-rx * 0.66, 0.78], [-rx, 0.1], [-rx * 0.76, -ry * 0.68]]);
  if (kind === 'cat' || kind === 'fox') {
    const tall = kind === 'fox' ? 1.66 : 1.42;
    both((side) => {
      pen.blob(base, [[side * 0.94, -0.1], [side * 0.92, -tall * 0.8], [side * 0.8, -tall], [side * 0.5, -tall * 0.76], [side * 0.14, -0.7]]);
      pen.facet(kind === 'fox' ? mark : pink, [side * 0.82, -0.5], [side * 0.78, -tall + 0.24], [side * 0.36, -0.76]);
    });
    skull(base);
    if (kind === 'fox') both((side) => pen.blob(belly, [[s * 1.3, 0.34], [s + side * 0.5, 0.2], [side * 0.96, 0.24], [side * 0.62, 0.78], [s * 0.6, 0.95]], 0));
    else {
      for (const k of [-1, 0, 1]) pen.line(mark, 0.12, [s * 0.6 + k * 0.24, -0.84], [s * 0.8 + k * 0.17, -0.5]);
      both((side) => pen.line(mark, 0.12, [side * 0.92, 0.16], [side * 0.66, 0.2]));
      pen.disc(belly, s * 1.2, 0.5, 0.42, 0.32);
    }
    eyes(base);
    nose(kind === 'fox' ? look.ink : pink, 0.32, kind === 'fox' ? 0.17 : 0.12);
    mouth(belly, 0.5);
    if (kind === 'cat') whiskers(base);
  } else if (kind === 'mouse') {
    both((side) => {
      pen.ball(base, side * 0.86, -0.82, 0.62);
      pen.disc(pink, side * 0.86, -0.78, 0.38);
    });
    pen.blob(base, [[0, -0.86], [0.76, -0.56], [0.92, 0.1], [0.5 + s, 0.72], [s * 1.4, 0.98], [-0.5 + s, 0.72], [-0.92, 0.1], [-0.76, -0.56]]);
    pen.disc(belly, s * 1.3, 0.6, 0.36, 0.3);
    eyes(base);
    nose(pink, 0.44, 0.17);
    mouth(belly, 0.62, 0.13);
    whiskers(base);
  } else if (kind === 'hedgehog') {
    pen.form(mark, (c) => {
      for (let i = 0; i <= 30; i++) c.lineTo(...polar(i % 2 ? 1.5 : 1.16, Math.PI * (0.78 + (i / 30) * 1.44), 0, 0));
      c.closePath();
    });
    both((side) => pen.ball(base, side * 0.74, -0.5, 0.24));
    pen.blob(base, [[0, -0.42], [0.5, -0.66], [0.88, -0.1], [0.72, 0.56], [s * 0.8, 0.96], [-0.72, 0.56], [-0.88, -0.1], [-0.5, -0.66]]);
    eyes(base);
    both((side) => pen.disc(pink, s + side * 0.56, 0.34, 0.15, 0.1));
    nose(look.ink, 0.38, 0.19);
    mouth(base, 0.6, 0.14);
  } else if (kind === 'badger') {
    both((side) => {
      pen.ball(mark, side * 0.78, -0.72, 0.32);
      pen.disc(belly, side * 0.78, -0.7, 0.15);
    });
    skull(base);
    both((side) => pen.blob(mark, [[side * 0.3 + s * 0.4, -0.92], [side * 0.72, -0.6], [side * 0.72 + s * 0.8, 0], [side * 0.3 + s * 1.2, 0.46], [side * 0.2 + s, -0.1]], 0));
    eyes(mark, 0.11);
    nose(look.ink, 0.5, 0.2);
    mouth(base, 0.68);
  } else if (kind === 'mole') {
    skull(base, 0.96);
    pen.blob(belly, [[s * 0.8 - 0.3, 0.06], [s * 0.8 + 0.3, 0.06], [s * 1.3 + 0.36, 0.5], [s * 1.2, 0.8], [s * 1.3 - 0.36, 0.5]]);
    pen.ball(pink, s * 1.8, 0.24, 0.3, 0.24);
    eyes(base, 0.09, -0.14);
    mouth(belly, 0.56, 0.12);
  } else if (kind === 'owl') {
    both((side) => pen.blob(base, [[side * 0.3, -0.8], [side * 0.86, -1.4], [side * 1, -0.3]]));
    skull(base, 1.04, 0.96);
    both((side) => pen.ball(belly, s + side * 0.42, -0.02, 0.47, 0.5, 0, 0.07));
    eyes(belly, 0.2);
    pen.poly(look.single ? look.pale : near(look, 42, 0.72), [[s * 1.3 - 0.17, 0.16], [s * 1.3 + 0.17, 0.16], [s * 1.4, 0.56]], 0.07);
    for (const k of [-0.36, 0, 0.36]) pen.arc(mark, 0.08, k + s * 0.5, 0.66, 0.14, 0.2, Math.PI - 0.2);
  } else if (kind === 'rabbit') {
    both((side) => {
      pen.limb(base, [[side * 0.36, -0.6], [side * 0.5, -1.4], [side * 0.66, -2.05]], [0.24, 0.32, 0.2]);
      pen.limb(pink, [[side * 0.4, -0.9], [side * 0.5, -1.4], [side * 0.63, -1.9]], [0.1, 0.15, 0.08], 0);
    });
    skull(base, 0.92);
    pen.disc(belly, s * 1.2, 0.5, 0.4, 0.3);
    eyes(base);
    nose(pink, 0.32, 0.13);
    mouth(belly, 0.48);
  } else if (kind === 'bear') {
    both((side) => {
      pen.ball(base, side * 0.76, -0.76, 0.38);
      pen.disc(belly, side * 0.76, -0.74, 0.2);
    });
    skull(base, 1.02);
    pen.ball(belly, s * 1.2, 0.42, 0.46, 0.36, 0, 0);
    eyes(base);
    nose(look.ink, 0.28, 0.18);
    mouth(belly, 0.5, 0.14);
  } else if (kind === 'frog') {
    both((side) => pen.ball(base, side * 0.56, -0.7, 0.4));
    pen.blob(base, [[0, -0.6], [0.7, -0.5], [1.18, 0.2], [0.7, 0.8], [0, 0.92], [-0.7, 0.8], [-1.18, 0.2], [-0.7, -0.5]]);
    both((side) => {
      const lid = mood === 'shut' || mood === 'sleep';
      pen.disc(lid ? mark : look.pale, side * 0.56 + s * 0.2, -0.72, 0.25);
      if (!lid) pen.disc(look.ink, side * 0.56 + s * 0.5, -0.72, 0.13);
    });
    if (mood === 'open' || mood === 'laugh') pen.form(distinct(base, [look.ink, look.pale], 90), (c) => {
      c.moveTo(-0.74, 0.16);
      c.quadraticCurveTo(0, 0.4, 0.74, 0.16);
      c.quadraticCurveTo(0, 1.16, -0.74, 0.16);
    }, 0);
    else pen.arc(distinct(base, [look.ink, look.pale], 90), 0.1, 0, -0.22, 0.8, 0.2 * Math.PI, 0.8 * Math.PI);
  } else if (kind === 'bat') {
    both((side) => {
      pen.blob(base, [[side * 0.2, -0.7], [side * 0.74, -1.56], [side * 1.16, -1.5], [side * 1.1, -0.5], [side * 0.8, 0]]);
      pen.blob(belly, [[side * 0.5, -0.7], [side * 0.82, -1.26], [side * 0.98, -1.2], [side * 0.88, -0.5]], 0);
    });
    skull(base, 0.92, 0.84);
    eyes(base);
    pen.ball(belly, s * 1.3, 0.34, 0.26, 0.2, 0, 0.06);
    mouth(base, 0.56, 0.16);
    if (mood !== 'shut' && mood !== 'sleep') both((side) => pen.facet(look.pale, [s * 1.3 + side * 0.08, 0.58], [s * 1.3 + side * 0.22, 0.58], [s * 1.3 + side * 0.15, 0.78]));
  } else {
    for (const side of [-1, 1]) pen.limb(base, [[side * 0.7, -0.1], [side * 1.4, 0.16]], [0.2, 0.17]);
    pen.blob(base, [[0, -0.7], [0.7, -0.4], [0.66, 0.4], [0.4 + s, 0.94], [-0.4 + s, 0.94], [-0.66, 0.4], [-0.7, -0.4]]);
    for (let i = 0; i < 7; i++) pen.ball(mark, ...polar(0.76, Math.PI * (1.02 + i * 0.16), 0, -0.3), 0.32);
    pen.disc(mark, 0, -0.7, 0.62, 0.4);
    eyes(base);
    nose(belly, 0.5, 0.16);
    mouth(base, 0.68, 0.14);
  }
}

// ── The stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Strong colours, or tones when the palette has one colour only */
  colors: string[];
  halfX: number;
  halfY: number;
}

/** Fills the ground and puts the origin into the middle. The pattern calls `ctx.restore()` at its end. */
function openStage(ctx: Ctx, options: PatternOptions, granularity: number, share: number, smallest: number, rim: number): Stage {
  const { bg, fgColors } = setupPatternRender(ctx, options);
  const look = lookOf(bg, fgColors);
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), look, colors: look.brights, halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

/** A small animal that sits upright, one unit tall with its feet on y = 0 */
function sittingBeast(pen: Pen, kind: BeastKind, mood: Mood = 'smile', turn = 0.5, extra?: (pen: Pen) => void) {
  const coat = coatOf(pen.look, kind);
  if (kind === 'cat' || kind === 'fox') pen.limb(kind === 'fox' ? coat.base : coat.mark, [[-0.2, -0.08], [-0.5, -0.06], [-0.62, -0.3], [-0.5, -0.5]], kind === 'fox' ? [0.08, 0.13, 0.14, 0.05] : [0.06, 0.07, 0.07, 0.05]);
  if (kind === 'mouse') pen.limb(coat.pink, [[-0.2, -0.04], [-0.5, -0.02], [-0.66, -0.2]], [0.035, 0.03, 0.015]);
  pen.blob(kind === 'hedgehog' ? coat.mark : coat.base, [[0, -0.66], [0.2, -0.5], [0.3, -0.16], [0.22, 0], [-0.22, 0], [-0.32, -0.18], [-0.2, -0.5]]);
  pen.disc(coat.belly, 0.05, -0.22, 0.15, 0.2);
  for (const side of [-1, 1]) pen.ball(coat.base, 0.06 + side * 0.13, -0.035, 0.1, 0.055);
  extra?.(pen);
  pen.at(0.02, -0.7, 0.26, (head) => beastHead(head, kind, coat, turn, mood), 0, false, 0.12);
}

// ── The office. Everything stands on the floor at (0, 0) of its own pen. ─────────

interface Office {
  look: Look;
  red: string;
  gold: string;
  blue: string;
  green: string;
  moss: string;
  sand: string;
  wood: string;
  metal: string;
  own: readonly number[];
  folk: (k: number, x: number, y: number, pose: Pose, more?: Partial<Wear>, mirror?: boolean, extra?: Extras, tall?: number) => void;
}

function bigLeaf(c: Ctx, x: number, y: number, long: number, angle: number, fat = 0.55) {
  const tip = polar(long, angle, x, y);
  c.moveTo(x, y);
  c.bezierCurveTo(...polar(long * 0.5, angle - fat * 1.3, x, y), ...polar(long * 0.9, angle - fat * 0.6, x, y), ...tip);
  c.bezierCurveTo(...polar(long * 0.9, angle + fat * 0.6, x, y), ...polar(long * 0.5, angle + fat * 1.3, x, y), x, y);
}

/** A rubber plant in a pot */
function rubberPlant(p: Pen, { look, red, green, moss }: Office, x: number, y: number, tall: number, lean = 0) {
  const at = (t: number): Dot => [x + lean * t * t * tall, y - 0.08 - (tall - 0.08) * t];
  p.curve(look.ink, 0.026, [at(0), at(0.5), at(1)]);
  for (let k = 0; k < 6; k++) {
    const [lx, ly] = at(0.24 + k * 0.14);
    const way = k % 2 ? 0 : Math.PI;
    const angle = way + (k % 2 ? -1 : 1) * (0.15 + k * 0.13);
    p.form(k % 3 ? green : moss, (c) => bigLeaf(c, lx, ly, tall * 0.36, angle));
    p.line(light(look, green, 0.4), 0.007, [lx, ly], polar(tall * 0.27, angle, lx, ly));
  }
  p.form(green, (c) => bigLeaf(c, ...at(0.95), tall * 0.3, -Math.PI / 2 + lean));
  p.poly(red, [[x - 0.062, y - 0.1], [x + 0.062, y - 0.1], [x + 0.045, y], [x - 0.045, y]]);
  p.box(light(look, red, 0.2), x - 0.07, y - 0.115, 0.14, 0.03, 0.008);
}

/** A plant with cut leaves */
function splitPlant(p: Pen, { look, gold, green, moss }: Office, x: number, y: number, tall: number) {
  for (const [k, angle] of [-2.75, -0.4, -2.25, -0.9, -1.57].entries()) {
    const long = tall * (0.62 + (k > 1 ? 0.14 : 0));
    const [tx, ty] = polar(long * 0.62, angle, x, y - 0.08);
    p.curve(look.ink, 0.018, [[x, y - 0.08], polar(long * 0.4, angle - 0.1, x, y - 0.08), [tx, ty]]);
    p.form(k % 2 ? moss : green, (c) => bigLeaf(c, tx, ty, tall * 0.42, angle, 0.8));
    p.line(light(look, green, 0.4), 0.007, [tx, ty], polar(tall * 0.34, angle, tx, ty));
    for (const t of [0.3, 0.52]) for (const side of [-1, 1]) p.line(light(look, green, 0.4), 0.007, polar(tall * 0.42 * t, angle, tx, ty), polar(tall * 0.42 * (t + 0.18), angle + side * 0.34, tx, ty));
  }
  p.ball(gold, x, y - 0.045, 0.07, 0.055);
}

function desk(p: Pen, { look, wood }: Office, x: number, y: number, w: number) {
  for (const by of [0.02, w - 0.05]) p.box(deep(look, wood, 0.3), x + by, y - 0.14, 0.03, 0.14);
  p.box(wood, x, y - 0.2, w, 0.075, 0.01);
  p.flat(deep(look, wood, 0.34), x + 0.006, y - 0.142, w - 0.012, 0.014);
}

function chair(p: Pen, { look, blue }: Office, x: number, y: number) {
  p.line(look.ink, 0.024, [x, y - 0.1], [x, y - 0.025]);
  for (const side of [-1, 0, 1]) {
    p.line(look.ink, 0.018, [x, y - 0.03], [x + side * 0.06, y - 0.01]);
    p.disc(look.ink, x + side * 0.06, y - 0.004, 0.012);
  }
  p.box(blue, x - 0.075, y - 0.13, 0.15, 0.04, 0.016);
  p.box(blue, x - 0.1, y - 0.31, 0.036, 0.19, 0.016);
}

const SEATED: Pose = { ...STANCES.sit, hands: [[0.24, -0.2], [0.28, -0.18]], feet: [[0.24, 0.26], [0.28, 0.28]] };
const TALL = 0.4;

function computer(p: Pen, { look, blue, gold, metal }: Office, x: number, y: number, on: string) {
  p.box(metal, x - 0.02, y - 0.05, 0.04, 0.05);
  p.box(metal, x - 0.09, y - 0.19, 0.18, 0.15, 0.014);
  p.box(on, x - 0.072, y - 0.174, 0.144, 0.112, 0.006, 0.006);
  p.poly(on === blue ? gold : blue, [[x - 0.06, y - 0.07], [x - 0.02, y - 0.12], [x + 0.01, y - 0.09], [x + 0.04, y - 0.14], [x + 0.06, y - 0.07]], 0);
  p.disc(look.pale, x + 0.045, y - 0.15, 0.012);
}

function lamp(p: Pen, color: string, x: number, y: number, lean: number) {
  const tip: Dot = [x + lean, y - 0.17];
  p.curve(p.look.ink, 0.02, [[x, y], [x - lean * 0.3, y - 0.1], tip]);
  p.box(color, x - 0.035, y - 0.012, 0.07, 0.02, 0.008);
  p.at(...tip, 1, (q) => q.poly(color, [[-0.02, -0.03], [0.02, -0.03], [0.05, 0.03], [-0.05, 0.03]]), -lean * 4);
}

/** The photocopier in the deepest part of the office */
function copier(p: Pen, office: Office) {
  const { look, gold, blue, metal, moss, green, folk, own } = office;
  for (const r of [0.3, 0.22]) p.disc(withAlpha(gold, 0.3), 0.08, -0.4, r * 1.1, r * 0.8);
  p.box(metal, -0.14, -0.32, 0.44, 0.33, 0.018);
  for (const y of [-0.2, -0.11]) {
    p.box(light(look, metal, 0.4), -0.115, y, 0.28, 0.075, 0.01);
    p.box(look.ink, -0.02, y + 0.022, 0.09, 0.02, 0.008, 0);
  }
  for (const [k, tint] of [gold, blue, gold].entries()) p.ball(tint, 0.225, -0.2 + k * 0.055, 0.018);
  p.box(gold, -0.12, -0.35, 0.4, 0.035, 0.008);
  p.at(-0.1, -0.35, 1, (q) => q.box(metal, 0, -0.06, 0.4, 0.055, 0.014), -0.38);
  // A sheet comes out
  p.poly(look.pale, [[0.29, -0.26], [0.4, -0.23], [0.4, -0.14], [0.29, -0.17]]);
  // The jungle has taken it
  p.form(green, (c) => {
    for (const [x, y, a] of [[-0.13, 0, -2.4], [-0.13, 0, -1.9], [0.3, 0.01, -0.5], [0.3, 0.01, -1.1], [-0.12, 0, -0.9]]) bigLeaf(c, x, y, 0.15, a);
  });
  p.curve(moss, 0.02, [[-0.15, -0.3], [-0.1, -0.24], [-0.13, -0.12], [-0.08, -0.03]]);
  p.form(green, (c) => {
    for (const [x, y, a] of [[-0.12, -0.26, 0.3], [-0.12, -0.18, 2.8], [-0.12, -0.12, 0.2]]) bigLeaf(c, x, y, 0.07, a);
  });
  folk(0, -0.27, 0.06, own[2] < 0.5 ? { ...STANCES.wave, hands: [[0.12, -1.02], [0.26, -0.98]], arms: [-1, -1], face: 1 } : { ...STANCES.point }, { hat: 'straw', hatColor: office.sand });
}

/** A printer that growls */
function growler(p: Pen, office: Office) {
  const { look, red, metal, sand, green, folk } = office;
  desk(p, office, -0.06, 0.0, 0.38);
  p.box(metal, -0.03, -0.42, 0.32, 0.23, 0.03);
  p.poly(look.pale, [[0.03, -0.5], [0.23, -0.5], [0.25, -0.41], [0.01, -0.41]]);
  for (const side of [-1, 1]) {
    p.ball(look.pale, 0.13 + side * 0.075, -0.36, 0.035);
    p.disc(look.ink, 0.13 + side * 0.065, -0.352, 0.016);
    p.line(look.ink, 0.02, [0.13 + side * 0.125, -0.415], [0.13 + side * 0.035, -0.385]);
  }
  const jaw = (c: Ctx) => c.roundRect(0.0, -0.31, 0.26, 0.09, 0.02);
  p.form(deep(look, red, 0.6), jaw);
  p.form(look.pale, (c) => {
    for (let k = 0; k < 6; k++) {
      const x = 0.01 + k * 0.04;
      c.moveTo(x, -0.305);
      c.lineTo(x + 0.04, -0.305);
      c.lineTo(x + 0.02, -0.265);
      c.closePath();
    }
  }, 0.006);
  // Paper for a tongue
  p.form(look.pale, (c) => {
    c.moveTo(0.06, -0.24);
    c.lineTo(0.2, -0.24);
    c.quadraticCurveTo(0.24, -0.14, 0.19, -0.06);
    c.quadraticCurveTo(0.12, -0.04, 0.05, -0.07);
    c.quadraticCurveTo(0.09, -0.15, 0.06, -0.24);
  });
  p.line(red, 0.012, [0.1, -0.18], [0.18, -0.18]);
  p.line(red, 0.012, [0.1, -0.13], [0.18, -0.13]);
  // The one with the net
  folk(0, -0.24, 0.06, { ...STANCES.hold, hands: [[0.12, -0.72], [0.18, -0.86]], mood: 'open' }, { hat: 'straw', hatColor: sand }, false, { held: [null, (q) => {
    q.line(look.ink, 0.07, [-0.12, 0.2], [0.12, -0.36]);
    q.line(green, 0.04, [-0.12, 0.2], [0.12, -0.36]);
    q.form(withAlpha(look.pale, 0.75), (c) => {
      c.moveTo(0.0, -0.4);
      c.quadraticCurveTo(-0.24, -0.62, -0.1, -0.86);
      c.quadraticCurveTo(0.2, -0.74, 0.32, -0.5);
      c.closePath();
    });
    for (const t of [0.25, 0.5, 0.75]) {
      q.line(look.ink, 0.014, [t * 0.32, -0.4 - t * 0.1], [mix(-0.16, 0.1, t), -0.76]);
      q.line(look.ink, 0.014, [mix(0, -0.16, t), -0.44 - t * 0.32], [mix(0.3, 0.06, t), -0.5 - t * 0.28]);
    }
    q.limb(red, [[0, -0.4], [0.16, -0.43], [0.32, -0.5]], [0.025, 0.025, 0.025]);
  }] });
}

/** A fire of desk lamps, and the trainees around it */
function campfire(p: Pen, office: Office) {
  const { look, red, gold, folk } = office;
  for (const r of [0.34, 0.25, 0.16]) p.disc(withAlpha(gold, 0.3), 0, -0.04, r, r * 0.6);
  folk(0, -0.28, -0.04, { ...STANCES.sit, hands: [[0.24, -0.26], [0.28, -0.22]], feet: [[0.2, 0.12], [0.24, 0.14]], mood: 'laugh' }, { hat: 'band', hatColor: red });
  folk(1, 0.27, -0.06, { ...STANCES.sit, hands: [[0.24, -0.26], [0.28, -0.22]], feet: [[0.2, 0.12], [0.24, 0.14]], mood: 'smile' }, { hat: 'band', hatColor: gold }, true);
  folk(2, -0.13, -0.17, { ...STANCES.wave }, { hat: 'band', hatColor: red }, false, {}, 0.33);
  for (const [k, [x, y, lean]] of ([[-0.08, 0.0, 0.05], [0.08, 0.0, -0.05], [-0.03, 0.04, 0.02], [0.04, 0.045, -0.02]] as const).entries()) lamp(p, k % 2 ? gold : red, x, y, lean);
  p.form(gold, (c) => {
    c.moveTo(-0.05, -0.14);
    c.quadraticCurveTo(-0.07, -0.21, 0.0, -0.26);
    c.quadraticCurveTo(0.0, -0.22, 0.035, -0.23);
    c.quadraticCurveTo(0.075, -0.2, 0.05, -0.14);
    c.closePath();
  });
  p.form(red, (c) => {
    c.moveTo(-0.022, -0.14);
    c.quadraticCurveTo(-0.03, -0.2, 0.008, -0.22);
    c.quadraticCurveTo(0.045, -0.18, 0.028, -0.14);
    c.closePath();
  }, 0);
  for (const [x, y] of [[-0.02, 0.05], [0.03, 0.04]]) p.disc(look.ink, x, y, 0.006);
}

/** Nobody has seen this one since the merger */
function forgotten(p: Pen, office: Office) {
  const { look, gold, green, moss, blue, folk } = office;
  chair(p, office, -0.18, 0.06);
  folk(0, -0.18, -0.07, { ...SEATED, mood: 'sleep', nod: 0.2 }, { style: 6, hat: 'none', hair: lerpColor(look.ink, look.pale, 0.8), child: false }, false, { chest: (q) => {
    q.form(lerpColor(look.ink, look.pale, 0.8), (c) => {
      c.moveTo(-0.04, -0.02);
      c.bezierCurveTo(-0.06, 0.2, 0.04, 0.44, 0.0, 0.62);
      c.bezierCurveTo(0.1, 0.56, 0.2, 0.3, 0.14, -0.02);
      c.closePath();
    });
    for (const x of [0.03, 0.08]) q.curve(lerpColor(look.ink, look.pale, 0.5), 0.02, [[x, 0.06], [x + 0.02, 0.24], [x - 0.01, 0.42]]);
  } });
  desk(p, office, -0.06, 0.06, 0.4);
  computer(p, office, 0.09, -0.12, lerpColor(blue, look.ink, 0.5));
  // Files up to the ceiling
  for (let k = 0; k < 6; k++) p.box([gold, look.pale, blue][k % 3], 0.2 + (k % 2) * 0.014, -0.17 - k * 0.042, 0.12, 0.04, 0.004);
  p.curve(moss, 0.022, [[0.34, 0.06], [0.24, -0.02], [0.3, -0.16], [0.16, -0.24], [0.06, -0.34], [-0.04, -0.3]]);
  p.form(green, (c) => {
    for (const [x, y, a] of [[0.27, -0.03, -0.4], [0.28, -0.14, 2.6], [0.2, -0.22, -0.8], [0.1, -0.31, -1.2], [0.02, -0.34, -2.4], [0.25, 0.0, 2.4]]) bigLeaf(c, x, y, 0.09, a);
  });
}

function typist(p: Pen, office: Office) {
  const { look, gold, blue, red, own, folk } = office;
  chair(p, office, -0.19, 0.06);
  folk(0, -0.19, -0.07, SEATED);
  desk(p, office, -0.07, 0.06, 0.4);
  computer(p, office, 0.12, -0.12, own[2] < 0.5 ? gold : blue);
  p.box(red, 0.24, -0.19, 0.045, 0.055, 0.006);
  p.arc(look.ink, 0.011, 0.29, -0.165, 0.018, -1.4, 1.4);
  if (own[3] < 0.5) p.at(0.3, -0.18, 0.2, (q) => sittingBeast(q, 'frog', 'smile', -0.4), 0, false, 0.06);
}

/** Those who go to find the photocopier */
function explorers(_: Pen, { look, sand, red, wood, gold, folk, own }: Office) {
  const pack = (tint: string): Extras['back'] => (q) => {
    q.box(tint, -0.24, 0.02, 0.2, 0.3, 0.05);
    q.limb(gold, [[-0.25, 0.0], [-0.14, -0.02], [-0.04, 0.0]], [0.045, 0.045, 0.045]);
  };
  const mirror = own[2] < 0.5;
  const s = mirror ? -1 : 1;
  folk(0, -0.24 * s, 0.02, { ...STANCES.walk }, { hat: 'straw', hatColor: sand, legs: 'shorts' }, mirror, { back: pack(red) });
  folk(1, 0.02 * s, 0.05, { ...STANCES.walk, hands: [[0.2, -0.56], [0.3, -0.6]] }, { hat: 'straw', hatColor: sand }, mirror, { back: pack(wood), held: [null, (q) => {
    q.poly(look.pale, [[-0.12, -0.12], [0.02, -0.18], [0.14, -0.12], [0.26, -0.18], [0.24, 0.06], [0.13, 0.1], [0.01, 0.05], [-0.12, 0.1]]);
    q.curve(red, 0.026, [[-0.06, 0.0], [0.04, -0.08], [0.12, 0.0], [0.19, -0.08]]);
  }] });
  folk(2, 0.26 * s, 0.04, { ...STANCES.point, mood: 'open' }, { hat: 'straw', hatColor: sand, legs: 'shorts' }, mirror);
}

/** The water cooler is a watering hole */
function waterHole(p: Pen, office: Office) {
  const { look, blue, metal, folk, own } = office;
  p.box(metal, -0.09, -0.26, 0.18, 0.28, 0.012);
  p.form(lerpColor(blue, look.pale, 0.5), (c) => {
    c.moveTo(-0.045, -0.26);
    c.lineTo(-0.085, -0.32);
    c.lineTo(-0.085, -0.45);
    c.quadraticCurveTo(-0.08, -0.49, 0, -0.49);
    c.quadraticCurveTo(0.08, -0.49, 0.085, -0.45);
    c.lineTo(0.085, -0.32);
    c.lineTo(0.045, -0.26);
    c.closePath();
  });
  p.flat(blue, -0.074, -0.4, 0.148, 0.08, 0.01);
  p.ball(look.pale, -0.02, -0.36, 0.014, 0.014, 0, 0);
  p.box(blue, -0.03, -0.18, 0.025, 0.04, 0.004);
  p.disc(lerpColor(blue, look.pale, 0.4), 0, 0.045, 0.3, 0.045);
  p.at(-0.25, 0.05, 0.27, (q) => sittingBeast(q, pick(['fox', 'cat', 'bear'] as const, own[2]), 'smile', 0.7), 0, false, 0.045);
  p.at(0.17, 0.06, 0.2, (q) => sittingBeast(q, pick(['rabbit', 'frog', 'mouse'] as const, own[3]), 'smile', 0.7), 0, true, 0.055);
  folk(0, 0.31, 0.03, { ...STANCES.hold }, {}, true, { held: [null, (q) => q.poly(look.pale, [[-0.07, -0.1], [0.07, -0.1], [0.05, 0.06], [-0.05, 0.06]])] });
}

function cabinets(p: Pen, office: Office) {
  const { look, metal, red, gold, own, folk, green } = office;
  for (const [k, x] of [-0.06, 0.14].entries()) {
    p.box(k ? metal : light(look, metal, 0.3), x, -0.4, 0.19, 0.42, 0.01);
    for (let j = 0; j < 3; j++) {
      const out = k === 1 && j === 1;
      p.box(k ? light(look, metal, 0.3) : metal, x + 0.018, -0.38 + j * 0.13, 0.154, 0.11, 0.008);
      p.box(gold, x + 0.065, -0.335 + j * 0.13, 0.06, 0.02, 0.006, 0.006);
      if (out) p.form(green, (c) => {
        for (const a of [-2.6, -2.1, -1.57, -1, -0.5]) bigLeaf(c, x + 0.095, -0.24, 0.13, a);
      });
    }
  }
  p.at(0.05, -0.4, 0.22, (q) => sittingBeast(q, pick(['owl', 'cat'] as const, own[2]), 'smile', -0.3), 0, false, 0.055);
  folk(0, -0.26, 0.06, { ...STANCES.climb, feet: [[-0.08, 0], [0.08, 0]], mood: 'open' }, { hat: own[3] < 0.5 ? 'straw' : 'none', hatColor: office.sand });
  p.box(red, 0.2, -0.43, 0.1, 0.03, 0.006);
}

function thicket(p: Pen, office: Office) {
  const { look, own, folk, sand } = office;
  splitPlant(p, office, -0.22, -0.02, 0.36);
  rubberPlant(p, office, 0.24, -0.03, 0.44, own[4] - 0.5);
  if (own[2] < 0.5) p.at(0.04, 0.05, 0.34, (q) => sittingBeast(q, 'cat', 'laugh', 0.4), 0, false, 0.036);
  else folk(0, 0.02, 0.05, { ...STANCES.hold, hands: [[-0.1, -0.9], [0.1, -0.9]], arms: [1, 1], face: 0, mood: 'open' }, { hat: 'straw', hatColor: sand }, false, { held: [null, (q) => {
    for (const x of [-0.17, 0.0]) {
      q.box(look.ink, x - 0.07, -0.05, 0.13, 0.12, 0.03, 0);
      q.disc(lerpColor(office.blue, look.pale, 0.5), x, 0.01, 0.04);
    }
  }] });
}

// scheme-mode: semantic
export const officeCubicleSafari: PatternGenerator = {
  name: 'office-cubicle-safari',
  displayName: 'Office Cubicle Safari',
  description:
    'The photocopier stands in the deepest part of the office, and an expedition is on its way. Grey walls make a true maze, the rubber plants are a jungle, a printer growls, a tribe of trainees sits around a fire of lamps, and one of them has not been seen since the merger.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const cubicleSize = getParam(options, paramDefs, 'cubicleSize');
    const expedition = getParam(options, paramDefs, 'expedition');
    const jungle = getParam(options, paramDefs, 'jungle');
    const { pen, look, colors, halfX, halfY } = openStage(ctx, options, getParam(options, paramDefs, 'granularity') / cubicleSize, 0.56, 150, 0.0095);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, first, second] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    const [wide, deepness, tall, thick] = [0.84, 0.66, 0.2, 0.05];
    const [offX, offY] = [(slideX - 0.5) * wide, 0.2 + (slideY - 0.5) * 0.3];
    const grey = (level: number) => lerpColor(ink, pale, level);
    const tone = (at: number, level: number, flat: number) => (single ? grey(flat) : near(look, at, level));
    const base = {
      look,
      red: tone(8, 0.5, 0.4),
      gold: tone(44, 0.74, 0.86),
      blue: tone(212, 0.44, 0.32),
      green: tone(130, night ? 0.5 : 0.44, 0.46),
      moss: single ? grey(0.34) : lerpColor(near(look, 110, 0.44), ink, 0.24),
      sand: single ? grey(0.94) : lerpColor(near(look, 40, 0.74), pale, 0.4),
      wood: single ? grey(0.66) : lerpColor(near(look, 26, 0.5), grey(0.5), 0.2),
      metal: grey(night ? 0.66 : 0.72),
    };
    const wallFace = grey(night ? 0.42 : 0.54);
    const wallPad = grey(night ? 0.34 : 0.62);
    const wallTop = grey(night ? 0.6 : 0.86);
    const carpets = [30, 200, 60, 340].map((at, k) => {
      const tint = single ? grey(night ? 0.2 : 0.84) : toned(look, near(look, at, 0.6), night ? 0.24 : 0.74);
      const soft = lerpColor(tint, night ? ink : pale, night ? 0.1 : 0.24);
      return [soft, lerpColor(soft, single ? ink : near(look, at, 0.44), single ? 0.14 + k * 0.03 : night ? 0.34 : 0.32)] as const;
    });

    const [r0, r1] = [Math.floor((-halfY - offY) / deepness) - 1, Math.ceil((halfY + 0.4 - offY) / deepness) + 1];
    const [c0, c1] = [Math.floor((-halfX - offX) / wide) - 1, Math.ceil((halfX - offX) / wide) + 1];
    // Every cell has a door in its far wall or in its right wall. This always gives a maze
    // in which one way leads to every place.
    const farDoor = (row: number, col: number) => rolls(cellAt(row, col), 1)[0] < 0.5;

    // Carpets
    for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) {
      const [x, y] = [offX + (col - 0.5) * wide, offY + (row - 0.5) * deepness];
      const kind = wrap(Math.floor(col / 2) + Math.floor((row + Math.floor(first * 4)) / 2) * 3, 4);
      const [soft, strong] = carpets[kind];
      pen.flat(soft, x - 0.004, y - 0.004, wide + 0.008, deepness + 0.008);
      const step = wide / 6;
      const depth = deepness / 6;
      if (kind === 0) for (let i = 0; i < 6; i++) for (let j = i % 2; j < 6; j += 2) pen.flat(strong, x + i * step, y + j * depth, step, depth);
      else if (kind === 1) for (let j = 0; j < 6; j++) {
        pen.stroke(strong, 0.03, (c) => {
          for (let i = 0; i <= 12; i++) c.lineTo(x + (i / 12) * wide, y + (j + 0.5 + (i % 2 ? 0.28 : -0.28)) * depth);
        });
      } else if (kind === 2) for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) pen.disc(strong, x + (i + 0.5) * step, y + (j + 0.5) * depth, (i + j) % 2 ? 0.02 : 0.046, (i + j) % 2 ? 0.015 : 0.034);
      else for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) if ((i + j) % 2) pen.facet(strong, [x + (i + 0.5) * step, y + j * depth], [x + (i + 1) * step, y + (j + 0.5) * depth], [x + (i + 0.5) * step, y + (j + 1) * depth], [x + i * step, y + (j + 0.5) * depth]);
    }

    const vine = (points: readonly Dot[], leaves: number) => {
      pen.curve(base.moss, 0.016, points);
      for (let k = 0; k < leaves; k++) {
        const t = ((k + 0.5) / leaves) * (points.length - 1);
        const i = Math.floor(t);
        const [x, y] = between(points[i], points[i + 1], t - i);
        pen.form(k % 3 ? base.green : base.moss, (c) => bigLeaf(c, x, y, 0.085, k % 2 ? 0.7 : 2.4, 0.6), 0.007);
      }
    };

    const behindWall = [typist, copier, growler, waterHole, forgotten, cabinets, typist];
    const inDoor = [explorers, campfire, thicket, explorers, campfire];
    for (let row = r0; row <= r1; row++) {
      const y = offY + row * deepness;
      const far = y - deepness / 2;
      // Far walls
      for (let col = c0; col <= c1; col++) {
        if (farDoor(row, col)) continue;
        const [x, own] = [offX + (col - 0.5) * wide, rolls(cellAt(row, col, 1), 8)];
        pen.box(wallFace, x - thick / 2, far - tall, wide + thick, tall, 0.006);
        for (const k of [0, 1]) pen.box(wallPad, x + 0.04 + k * (wide / 2 - 0.012), far - tall + 0.03, wide / 2 - 0.068, tall - 0.06, 0.014, 0.006);
        pen.box(wallTop, x - thick / 2, far - tall - 0.045, wide + thick, 0.05, 0.012);
        if (own[0] < jungle) {
          const from = x + 0.08 + own[1] * 0.3;
          const drop = (by: number): number => far - tall - 0.02 + by;
          vine([[from, drop(0)], [from + 0.08, drop(0.09)], [from + 0.18, drop(0.02)], [from + 0.28, drop(0.12)], [from + 0.38, drop(0.0)]], 7);
        }
        // Notes on the wall
        else for (const k of [0, 1, 2]) pen.box([base.gold, base.red, pale][k], x + 0.1 + k * 0.075 + (own[2] > 0.5 ? 0.4 : 0), far - tall + 0.05 + (k % 2) * 0.03, 0.05, 0.05, 0.004, 0.006);
      }
      // What lives in the cells
      for (let col = c0; col <= c1; col++) {
        const x = offX + col * wide;
        const own = rolls(cellAt(row, col, 2), 8);
        const list = farDoor(row, col) ? inDoor : behindWall;
        const start = Math.floor((farDoor(row, col) ? first : second) * list.length);
        const scene = list[wrap(col + row * 3 + start, list.length)];
        pen.at(x, y - 0.05, 1, (p) => {
          const folk: Office['folk'] = (k, px, py, pose, more = {}, mirror = false, extra = {}, size = TALL) => {
            const wear = wearOf(look, crowdAt(row, col, k + 1), wallPad, colors.map((color) => toned(look, color, night ? 0.54 : 0.46)));
            p.at(px, py, size, (q) => drawPerson(q, { ...wear, ...more }, pose, extra), 0, mirror, 0.0095 / size);
          };
          const office: Office = { ...base, own, folk };
          if ((scene === explorers || scene === campfire) && own[5] > expedition) thicket(p, office);
          else scene(p, office);
        }, 0, scene !== growler && scene !== explorers && own[6] < 0.5);
      }
      // Walls between the cells of this row
      for (let col = c0; col <= c1; col++) {
        const [x, own] = [offX + (col + 0.5) * wide, rolls(cellAt(row, col, 3), 6)];
        const near2 = y + deepness / 2;
        if (farDoor(row, col)) {
          pen.box(wallTop, x - thick / 2, far - tall - 0.045, thick, deepness + 0.05, 0.012);
          pen.box(wallFace, x - thick / 2, near2 - tall, thick, tall, 0.006);
          if (own[0] < jungle * 0.8) vine([[x, far - tall + 0.08], [x + 0.05, far - tall + 0.2], [x - 0.04, far - tall + 0.32], [x + 0.03, far - tall + 0.46], [x, near2 - 0.06]], 7);
        } else if (own[1] < jungle * 0.6) {
          // A plant in the doorway
          const office: Office = { ...base, own, folk: () => undefined };
          if (own[2] < 0.5) rubberPlant(pen, office, x, y - 0.12, 0.36, own[3] - 0.5);
          else splitPlant(pen, office, x, y - 0.12, 0.3);
        }
      }
    }
    ctx.restore();
  },
};
