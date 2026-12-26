import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'trainSize', label: 'Train Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'glow', label: 'Glow', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'passengers', label: 'Passengers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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
  sitUp: { hip: [0, -0.02], neck: [0, -0.35], hands: [[-0.09, -0.05], [0.09, -0.05]], feet: [[-0.1, 0.26], [0.1, 0.26]], face: 0 },
  walk: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[-0.12, -0.5], [0.18, -0.54]], feet: [[-0.15, -0.03], [0.14, 0]] },
  hold: { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[0.2, -0.66], [0.24, -0.62]], feet: [[-0.07, 0], [0.09, 0]] },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.98], [0.2, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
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

/** An animal in clothes: the hands and legs get the colour of its coat. */
function drawBeast(pen: Pen, kind: BeastKind, wear: Wear, pose: Pose, extra: Extras = {}, head?: (pen: Pen) => void) {
  const coat = coatOf(pen.look, kind);
  const skin = kind === 'badger' || kind === 'sheep' ? (kind === 'sheep' ? coat.base : coat.mark) : coat.base;
  drawPerson(pen, { ...wear, skin, child: true }, pose, {
    ...extra,
    skull: (skull) => {
      beastHead(skull, kind, coat, pose.face ?? 1, pose.mood);
      head?.(skull);
    },
  });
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

/** Light around a lamp, in clear steps */
function halo(pen: Pen, color: string, x: number, y: number, r: number, strength = 0.2, steps = 3) {
  for (let k = 0; k < steps; k++) pen.disc(withAlpha(color, strength), x, y, r * (1 - k / (steps + 0.6)));
}

/** A frond that bends to one side, with leaves on both sides */
function fern(pen: Pen, color: string, x: number, y: number, tall: number, bend: number, leaves = 7) {
  const at = (t: number): Dot => [x + bend * t * t, y - tall * (t - 0.22 * t * t * Math.min(1, Math.abs(bend) / tall))];
  pen.form(color, (c) => {
    for (let i = 1; i <= leaves; i++) {
      const t = i / (leaves + 0.3);
      const [a, b] = [at(t - 0.075), at(t)];
      const lean = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const long = tall * 0.33 * Math.sin(Math.PI * (0.2 + 0.74 * t));
      for (const side of [-1, 1]) {
        const tip = polar(long, lean + side * 0.86, ...b);
        const wide = tall * 0.035;
        c.moveTo(...a);
        c.quadraticCurveTo(...polar(wide, lean + side * 2, ...between(b, tip, 0.5)), ...tip);
        c.quadraticCurveTo(...polar(wide, lean, ...between(b, tip, 0.5)), ...b);
      }
    }
  }, 0);
  pen.stroke(color, tall * 0.035, (c) => {
    c.moveTo(...at(0));
    c.quadraticCurveTo(...at(0.5), ...at(1));
  });
}

// ── The night wood ─────────

interface Wood {
  pen: Pen;
  look: Look;
  colors: readonly string[];
  sky: string;
  dark: string;
  leaf: string;
  /** Warm light of a firefly */
  glowing: string;
  lit: string;
  wood: string;
  line: string;
  glow: number;
}

/** A firefly that looks to the right; its light hangs below */
function firefly({ pen, look, glowing, glow, line }: Wood, x: number, y: number, size: number, extra?: (pen: Pen) => void, mirror = false, bright = 1) {
  if (bright > 0) halo(pen, glowing, x, y, size * (2 + glow * 2.2) * bright, 0.1 + glow * 0.12);
  pen.at(x, y, size, (p) => {
    if (p.pixel < 7) {
      p.disc(bright ? glowing : line, 0, 0, 0.8);
      return;
    }
    for (const side of [0.35, -0.25]) p.ball(lerpColor(look.pale, glowing, 0.25), -0.5 + side * 0.3, -0.72, 0.36, 0.72, -0.5 + side, 0.1);
    p.ball(bright ? glowing : lerpColor(line, look.pale, 0.35), -0.42, 0.28, 0.62, 0.46, -0.5, 0.12);
    if (bright) p.disc(lerpColor(glowing, look.pale, 0.6), -0.52, 0.34, 0.3, 0.22, -0.5);
    p.ball(lerpColor(line, look.pale, 0.12), 0.2, -0.12, 0.42, 0.36, -0.4, 0.12);
    p.ball(lerpColor(line, near(look, 10, 0.4), 0.4), 0.62, -0.36, 0.33, 0.32, 0, 0.12);
    p.disc(look.pale, 0.74, -0.4, 0.13, 0.15);
    p.disc(look.ink, 0.78, -0.4, 0.07, 0.09);
    for (const k of [0.1, 0.36]) p.curve(line, 0.09, [[0.66, -0.62], [0.72 + k * 0.4, -0.92], [0.86 + k, -1.02]]);
    extra?.(p);
  }, 0, mirror);
}

function toadstool({ pen, look, glowing, glow }: Wood, x: number, y: number, size: number, color: string, shining: boolean) {
  if (shining) halo(pen, glowing, x, y - size * 0.7, size * (0.9 + glow * 0.6), 0.07 + glow * 0.07);
  pen.at(x, y, size, (p) => {
    p.blob(lerpColor(look.pale, color, 0.16), [[-0.13, 0.04], [-0.1, -0.4], [-0.12, -0.72], [0.12, -0.72], [0.1, -0.4], [0.15, 0.04]]);
    p.form(color, (c) => {
      c.moveTo(-0.56, -0.56);
      c.bezierCurveTo(-0.5, -1.24, 0.5, -1.24, 0.56, -0.56);
      c.quadraticCurveTo(0, -0.74, -0.56, -0.56);
    });
    for (const [dx, dy, r] of [[-0.28, -0.78, 0.08], [0.02, -0.92, 0.1], [0.3, -0.76, 0.07]]) p.disc(shining ? glowing : look.pale, dx, dy, r, r * 0.8);
  }, 0, false, 0.05);
}

/** A wide trunk with roots. Its lit side looks to `side`. */
function trunk(wood: Wood, x: number, y0: number, y1: number, w: number, side: number, hole: number) {
  const { pen, look, line, glowing } = wood;
  const bark = wood.wood;
  const outline = (c: Ctx) => {
    c.moveTo(x - w * 0.5, y0);
    c.bezierCurveTo(x - w * 0.36, y0 + (y1 - y0) * 0.4, x - w * 0.42, y1 - w * 0.8, x - w * 1.05, y1 + 0.03);
    c.quadraticCurveTo(x - w * 0.4, y1 - w * 0.1, x - w * 0.2, y1 + 0.05);
    c.quadraticCurveTo(x + w * 0.1, y1 - w * 0.1, x + w * 0.36, y1 + 0.06);
    c.quadraticCurveTo(x + w * 0.5, y1 - w * 0.1, x + w * 1.1, y1 + 0.02);
    c.bezierCurveTo(x + w * 0.42, y1 - w * 0.8, x + w * 0.38, y0 + (y1 - y0) * 0.4, x + w * 0.54, y0);
    c.closePath();
  };
  pen.form(bark, outline, 0.012, line);
  pen.clip(outline, () => {
    pen.curve(lerpColor(bark, glowing, 0.5), w * 0.14, [[x + side * w * 0.54, y0], [x + side * w * 0.39, mix(y0, y1, 0.42)], [x + side * w * 0.46, y1 - w * 0.6], [x + side * w * 1.1, y1 + 0.03]]);
    for (const k of [-0.22, 0.02, 0.24]) pen.curve(lerpColor(bark, look.ink, 0.4), w * 0.05, [[x + k * w, y0 - 0.1], [x + k * w * 0.7 + 0.02, mix(y0, y1, 0.36)], [x + k * w * 0.9 - 0.02, mix(y0, y1, 0.7)], [x + k * w * 2, y1 + 0.1]]);
  });
  if (hole > 0) {
    const y = mix(y0, y1, 0.3);
    pen.ball(lerpColor(bark, look.ink, 0.7), x, y, w * 0.27, w * 0.34, 0, 0.012);
    pen.at(x, y + w * 0.08, w * 0.2, (p) => beastHead(p, 'owl', coatOf(look, 'owl'), side * 0.7, hole > 0.5 ? 'smile' : 'sleep'), 0, false, 0.12);
  }
}

// ── The train. A wagon stands on y = 0 and reaches from -0.45 to 0.45. ─────────

type Wagon = 'coach' | 'late' | 'beds' | 'tickets' | 'dining' | 'moon' | 'engine';
const TRAIN: readonly Wagon[] = ['engine', 'coach', 'tickets', 'beds', 'late', 'dining', 'coach', 'moon'];
const GUESTS: readonly (BeastKind | 'child')[] = ['child', 'fox', 'child', 'rabbit', 'badger', 'child', 'mouse', 'owl', 'child', 'bear', 'frog', 'child', 'cat'];

function wheels({ pen, look, line }: Wood, color: string, spots: readonly number[], r: number) {
  for (const x of spots) {
    pen.ball(lerpColor(line, look.pale, 0.16), x, -r, r, r, 0, 0.012);
    pen.disc(color, x, -r, r * 0.66);
    for (let k = 0; k < 3; k++) pen.line(line, r * 0.14, polar(r * 0.62, k * 1.05 + 0.3, x, -r), polar(-r * 0.62, k * 1.05 + 0.3, x, -r));
    pen.disc(line, x, -r, r * 0.2);
  }
}

function wagon(wood: Wood, kind: Wagon, body: string, second: string, seat: (k: number) => Rand, there: number) {
  const { pen, look, colors, glowing, lit, line, glow } = wood;
  const { ink, pale } = look;
  const gold = look.single ? toned(look, colors[0], 0.7) : near(look, 44, 0.7);
  const roof = lerpColor(second, ink, 0.12);
  const guest = (p: Pen, k: number, x: number, y: number, size: number, behind: string, pose: Pose = STANCES.sitUp, extra: Extras = {}) => {
    const own = seat(k);
    const [is, who, look2] = rolls(own, 3);
    if (is > there) return false;
    const wear = wearOf(look, own, behind, colors.map((color) => toned(look, color, 0.46)));
    const kindOf = pick(GUESTS, who);
    p.at(x, y, size, (q) => {
      const facing: Pose = { ...pose, face: pose.face === 0 ? pick([-1, 0, 1] as const, look2) : pose.face, mood: pick(['smile', 'laugh', 'sleep', 'smile'] as const, who * 7 % 1) };
      if (kindOf === 'child') drawPerson(q, { ...wear, child: true, style: wear.style % 6, hat: look2 < 0.3 ? 'bobble' : 'none' }, facing, extra);
      else drawBeast(q, kindOf, wear, facing, extra);
    }, 0, false, 0.04);
    return true;
  };
  const window = (x: number, y: number, w: number, h: number, draw: () => void, half = 1) => {
    const shape = (c: Ctx) => c.roundRect(x - w / 2, y, w, h, [w * 0.42, w * 0.42, 0.02, 0.02]);
    halo(pen, glowing, x, y + h / 2, 0.16 + glow * 0.12, 0.05 + glow * 0.07, 2);
    pen.form(half < 1 ? lerpColor(ink, lit, 0.24) : lit, shape, 0.034, gold);
    pen.clip(shape, () => {
      if (half < 1) pen.facet(lit, [x - w, y - 0.1], [x + w * 0.1, y - 0.1], [x - w * 0.1, y + h + 0.1], [x - w, y + h + 0.1]);
      else pen.disc(lerpColor(lit, pale, 0.55), x, y + 0.05, w * 0.44);
      draw();
    });
    pen.stroke(line, 0.009, shape);
  };
  /** Buffers between the wagons */
  pen.box(line, -0.52, -0.13, 1.04, 0.03, 0.01, 0);

  if (kind === 'engine') {
    wheels(wood, second, [-0.3, 0.24, 0.4], 0.085);
    wheels(wood, second, [-0.06], 0.11);
    pen.box(body, -0.42, -0.56, 0.32, 0.45, [0.03, 0.03, 0, 0]);
    pen.box(body, -0.12, -0.42, 0.54, 0.29, [0.02, 0.14, 0.14, 0.02]);
    for (const x of [0.02, 0.2]) pen.flat(gold, x, -0.42, 0.028, 0.29);
    pen.box(lerpColor(ink, pale, 0.2), 0.22, -0.63, 0.09, 0.22);
    // A mushroom sits on the chimney
    toadstool(wood, 0.265, -0.5, 0.34, look.single ? second : near(look, 6, 0.46), true);
    pen.form(gold, (c) => c.arc(0.09, -0.42, 0.06, Math.PI, TAU));
    pen.box(roof, -0.47, -0.61, 0.42, 0.065, 0.03);
    window(-0.26, -0.51, 0.2, 0.21, () => {
      const wear = wearOf(look, seat(90), lit, colors.map((color) => toned(look, color, 0.42)));
      pen.at(-0.27, -0.17, 0.44, (p) => drawBeast(p, 'badger', wear, { ...STANCES.sitUp, face: 1 }, {}, (head) => drawHat(head, 'cap', second, false)), 0, false, 0.04);
    });
    // The first firefly is the head lamp
    pen.ball(gold, 0.45, -0.34, 0.075, 0.085);
    halo(pen, glowing, 0.5, -0.34, 0.18 + glow * 0.16, 0.1 + glow * 0.08);
    pen.ball(lerpColor(glowing, pale, 0.5), 0.47, -0.34, 0.05, 0.062, 0, 0.008);
    pen.poly(gold, [[0.4, -0.15], [0.57, -0.01], [0.38, -0.01]]);
    return;
  }
  wheels(wood, second, [-0.31, -0.13, 0.13, 0.31], 0.07);
  if (kind === 'moon') {
    // The last wagon is full of moon
    halo(pen, pale, 0, -0.42, 0.46 + glow * 0.3, 0.06 + glow * 0.07);
    const moon = lerpColor(pale, glowing, 0.22);
    pen.ball(moon, 0, -0.42, 0.33);
    pen.clip((c) => c.arc(0, -0.42, 0.33, 0, TAU), () => {
      pen.disc(lerpColor(moon, glowing, 0.4), 0.2, -0.32, 0.4);
      pen.disc(moon, -0.06, -0.46, 0.36);
      for (const [x, y, r] of [[-0.15, -0.6, 0.05], [0.14, -0.66, 0.035], [-0.23, -0.46, 0.03], [0.2, -0.5, 0.04]]) pen.disc(lerpColor(moon, ink, 0.14), x, y, r);
    });
    const feature = lerpColor(ink, moon, 0.1);
    for (const x of [-0.1, 0.1]) pen.arc(feature, 0.014, x, -0.45, 0.038, 0.2, Math.PI - 0.2);
    pen.arc(feature, 0.014, 0, -0.42, 0.06, 0.3, Math.PI - 0.3);
    for (const x of [-0.17, 0.17]) pen.disc(lerpColor(moon, near(look, 8, 0.56), 0.45), x, -0.4, 0.036, 0.026);
    pen.box(body, -0.44, -0.3, 0.88, 0.2, 0.02);
    for (let i = 0; i < 6; i++) pen.line(lerpColor(body, ink, 0.4), 0.01, [-0.3 + i * 0.12, -0.29], [-0.3 + i * 0.12, -0.11]);
    pen.line(gold, 0.03, [-0.44, -0.29], [0.44, -0.29]);
    firefly(wood, 0.4, -0.64, 0.05, undefined, true);
    firefly(wood, -0.4, -0.5, 0.04);
    return;
  }
  const shell = (c: Ctx) => c.roundRect(-0.45, -0.58, 0.9, 0.48, [0.07, 0.07, 0.02, 0.02]);
  pen.form(body, shell);
  pen.clip(shell, () => {
    pen.flat(lerpColor(body, pale, 0.18), -0.5, -0.58, 1, 0.05);
    pen.flat(second, -0.5, -0.215, 1, 0.045);
    if (pen.pixel > 90) for (let i = 0; i < 11; i++) pen.line(lerpColor(body, ink, 0.35), 0.008, [-0.4 + i * 0.08, -0.16], [-0.4 + i * 0.08, -0.1]);
    for (const x of [-0.36, -0.12, 0.12, 0.36]) pen.disc(gold, x, -0.193, 0.014);
  });
  pen.form(roof, (c) => {
    c.moveTo(-0.49, -0.55);
    c.quadraticCurveTo(-0.46, -0.66, -0.3, -0.665);
    c.lineTo(0.3, -0.665);
    c.quadraticCurveTo(0.46, -0.66, 0.49, -0.55);
    c.closePath();
  });
  const lamp = (x: number, bright = 1) => {
    pen.line(line, 0.008, [x, -0.55], [x, -0.51]);
    firefly(wood, x, -0.485, 0.026, undefined, false, bright);
  };
  if (kind === 'beds') {
    for (const [i, x] of [-0.22, 0.22].entries()) window(x, -0.53, 0.38, 0.29, () => {
      for (const [j, y] of [-0.4, -0.255].entries()) {
        const quilt = toned(look, colors[wrap(i * 2 + j, colors.length)], 0.54);
        pen.at(x - 0.1, y - 0.045, 0.045, (p) => beastHead(p, 'hedgehog', coatOf(look, 'hedgehog'), 0.4, 'sleep'), -0.3, false, 0.14);
        pen.form(quilt, (c) => {
          c.moveTo(x - 0.07, y);
          c.bezierCurveTo(x - 0.06, y - 0.1, x + 0.05, y - 0.085, x + 0.2, y - 0.06);
          c.lineTo(x + 0.2, y);
          c.closePath();
        }, 0.01);
        for (const k of [0.01, 0.07, 0.13]) pen.line(lerpColor(quilt, pale, 0.5), 0.012, [x + k, y - 0.07], [x + k + 0.012, y - 0.008]);
        pen.flat(lerpColor(gold, ink, 0.3), x - 0.2, y - 0.002, 0.42, 0.016);
      }
    });
    lamp(0, 1);
    return;
  }
  if (kind === 'tickets') {
    window(-0.27, -0.53, 0.24, 0.29, () => {
      if (!guest(pen, 1, -0.27, -0.14, 0.47, lit)) firefly(wood, -0.27, -0.36, 0.04);
    });
    // The mole feels the ticket in the open door
    window(0.13, -0.53, 0.52, 0.42, () => {
      pen.flat(lerpColor(lit, second, 0.35), -0.2, -0.17, 0.7, 0.2);
      const wear: Wear = { ...wearOf(look, seat(91), lit), top: toned(look, colors[0], 0.36), low: lerpColor(ink, pale, 0.2), trim: gold, cloth: 0, legs: 'trousers', sleeve: 0.95 };
      pen.at(0, -0.11, 0.4, (p) => drawBeast(p, 'mole', wear, { ...STANCES.hold, hands: [[0.24, -0.66], [0.3, -0.6]] }, { held: [null, (q) => q.box(pale, -0.02, -0.07, 0.15, 0.09, 0.01, 0.02)] }, (head) => drawHat(head, 'cap', toned(look, colors[0], 0.36), false)), 0, false, 0.05);
      if (!guest(pen, 2, 0.26, -0.11, 0.38, lit, { ...STANCES.hold, face: -1, hands: [[-0.2, -0.64], [-0.24, -0.58]] })) pen.box(second, 0.2, -0.2, 0.12, 0.09, 0.01);
    });
    lamp(-0.13);
    return;
  }
  const spots = [-0.29, 0, 0.29];
  for (const [i, x] of spots.entries()) window(x, -0.53, 0.22, 0.3, () => {
    if (kind === 'late' && i === 1) {
      firefly(wood, x - 0.055, -0.42, 0.03, undefined, true);
      guest(pen, 5, x, -0.14, 0.44, lerpColor(ink, lit, 0.24));
      return;
    }
    if (!guest(pen, i + (kind === 'dining' ? 12 : 6), x + (kind === 'dining' ? (i - 1) * 0.02 : 0), -0.14, 0.47, lit)) firefly(wood, x, -0.38, 0.045);
    if (kind === 'dining') {
      pen.flat(pale, x - 0.12, -0.265, 0.24, 0.05);
      if (i === 1) {
        pen.ball(gold, x + 0.06, -0.272, 0.03, 0.02, 0, 0.008);
        pen.box(second, x - 0.09, -0.285, 0.034, 0.032, [0, 0, 0.015, 0.015], 0.008);
      } else for (const k of [-0.04, 0.05]) pen.ball(k < 0 ? second : gold, x + k * 1.7, -0.27, 0.02, 0.018, 0, 0.008);
    }
  }, kind === 'late' && i === 1 ? 0.5 : 1);
  if (kind === 'coach') for (const x of [-0.145, 0.145]) lamp(x);
  else lamp(kind === 'late' ? 0.145 : -0.145);
}

/** Fireflies change their shift: the tired ones leave, the fresh ones wait in line */
function station(wood: Wood, own: Rand) {
  const { pen, look, colors, line, lit, glowing } = wood;
  const { ink, pale } = look;
  const plank = lerpColor(wood.wood, pale, 0.24);
  const red = look.single ? toned(look, colors[0], 0.5) : near(look, 8, 0.46);
  for (const x of [-0.62, -0.2, 0.24, 0.64]) pen.box(lerpColor(plank, ink, 0.4), x, -0.12, 0.05, 0.3, 0);
  pen.box(plank, -0.74, -0.14, 1.5, 0.06, 0.02);
  // The house is a large mushroom
  pen.blob(lerpColor(pale, plank, 0.3), [[-0.44, -0.13], [-0.4, -0.4], [-0.42, -0.62], [0, -0.66], [0.02, -0.4], [0.06, -0.13], [-0.2, -0.13]]);
  pen.form(red, (c) => {
    c.moveTo(-0.72, -0.52);
    c.bezierCurveTo(-0.66, -1.06, 0.28, -1.06, 0.34, -0.52);
    c.quadraticCurveTo(-0.2, -0.68, -0.72, -0.52);
  });
  for (const [x, y, r] of [[-0.46, -0.72, 0.05], [-0.22, -0.84, 0.065], [0.06, -0.72, 0.05], [-0.28, -0.67, 0.03]]) pen.disc(pale, x, y, r, r * 0.8);
  halo(pen, glowing, -0.3, -0.3, 0.24, 0.12);
  pen.box(lit, -0.38, -0.36, 0.14, 0.23, [0.07, 0.07, 0, 0], 0.02);
  pen.ball(pale, -0.09, -0.44, 0.075, 0.075, 0, 0.018);
  pen.line(line, 0.012, [-0.09, -0.44], [-0.09, -0.49]);
  pen.line(line, 0.012, [-0.09, -0.44], [-0.055, -0.43]);
  const wear: Wear = { ...wearOf(look, own, wood.sky), top: red, cloth: 3, trim: pale, legs: 'trousers' };
  pen.at(0.17, -0.14, 0.36, (p) => drawBeast(p, 'mole', wear, { ...STANCES.walk, hands: [[-0.12, -0.5], [0.24, -0.9]] }, { held: [null, (q) => q.ball(glowing, 0.02, -0.1, 0.07, 0.07, 0, 0.02)] }, (head) => drawHat(head, 'cap', red, false)), 0, false, 0.05);
  // The night shift with its small bags
  for (let i = 0; i < 4; i++) {
    const x = 0.36 + i * 0.12;
    firefly(wood, x, -0.2 - (i % 2) * 0.012, 0.045, (p) => p.box(colors[wrap(i, colors.length)], 0.3, 0.1, 0.5, 0.36, 0.08, 0.1), true, i === 3 ? 0 : 0.7);
  }
  for (let i = 0; i < 3; i++) firefly(wood, -0.54 - i * 0.12, -0.26 - i * 0.16, 0.042, undefined, i === 1, 0);
}

// scheme-mode: semantic
export const fireflyLanternTrain: PatternGenerator = {
  name: 'firefly-lantern-train',
  displayName: 'Firefly Lantern Train',
  description:
    'A small night train winds through a dark wood and its lamps are fireflies. They change shifts at the mushroom station, one is late and lights half a window, a mole feels the tickets, hedgehogs sleep in bunks and the last wagon carries the moon.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const trainSize = getParam(options, paramDefs, 'trainSize');
    const glow = getParam(options, paramDefs, 'glow');
    const passengers = getParam(options, paramDefs, 'passengers');
    const { pen, look, colors, halfX, halfY } = openStage(ctx, options, getParam(options, paramDefs, 'granularity'), 0.56 * trainSize, 128, 0.013);
    const { bg, ink, pale, night, single } = look;
    const [slideX, slideY, firstHue, firstCar, wave] = rolls(forkRand(rand), 5);
    const seatAt = forkPlaces(rand);
    const woodAt = forkPlaces(rand);

    const blue = single ? ink : near(look, 220, 0.2);
    const sky = night ? toned(look, lerpColor(bg, blue, 0.6), 0.13) : lerpColor(toned(look, blue, 0.2), ink, 0.1);
    const step = (level: number) => lerpColor(sky, single ? pale : near(look, 165, 0.6), level);
    const glowing = single ? pale : lerpColor(near(look, 50, 0.84), pale, 0.1);
    const wood: Wood = {
      pen,
      look,
      colors,
      sky,
      dark: lerpColor(sky, ink, 0.45),
      leaf: single ? lerpColor(sky, pale, 0.3) : toned(look, near(look, 145, 0.4), 0.32),
      glowing,
      lit: lerpColor(glowing, pale, 0.34),
      wood: lerpColor(single ? lerpColor(ink, pale, 0.2) : near(look, 22, 0.26), sky, 0.25),
      line: lerpColor(ink, sky, 0.1),
      glow,
    };
    const { line, leaf } = wood;
    const down = 1.34;
    const [slot, gap] = [1.02, 2];
    const period = (TRAIN.length + gap) * slot;
    const offY = (slideY - 0.5) * 0.3 + 0.36;
    const reach = halfX + 0.2;

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const base = offY + row * down;
      const top = base - down + 0.36;
      if (top - 0.2 > halfY || base + 0.5 < -halfY) continue;
      const offX = slideX * period + row * period * 0.42 + Math.floor(firstCar * 8) * slot;
      const phase = wave * TAU + row * 2.2;
      const rail = (x: number) => base - 0.13 + Math.sin(x * 1.25 + phase) * 0.075;
      const lean = (x: number) => Math.atan(Math.cos(x * 1.25 + phase) * 0.094);
      pen.flat(sky, -reach, top + 0.08, reach * 2, down + 1);

      // Pale mist and trunks far away
      for (let i = Math.floor((-halfX - offX) / 0.34) - 1; i * 0.34 + offX < halfX + 0.4; i++) {
        const [w, dx, tone] = rolls(woodAt(row, i, 1), 3);
        const x = offX + i * 0.34 + dx * 0.2;
        pen.poly(step(tone < 0.5 ? 0.09 : 0.16), [[x - 0.03 - w * 0.05, top + 0.08], [x + 0.03 + w * 0.05, top + 0.08], [x + 0.05 + w * 0.06, base + 0.4], [x - 0.05 - w * 0.06, base + 0.4]], 0);
      }
      const hill = (y: number, high: number, k: number, color: string) => pen.form(color, (c) => {
        c.moveTo(-reach, base + 0.9);
        for (let x = -reach; x <= reach + 0.12; x += 0.12) c.lineTo(x, y - Math.sin(x * 1.7 + phase * k) * high - Math.sin(x * 3.9 + k) * high * 0.4);
        c.lineTo(reach, base + 0.9);
      }, 0);
      hill(base - 0.02, 0.07, 1.7, step(0.24));

      // Large trunks behind the train
      const pitch = 1.37;
      for (let i = Math.floor((-halfX - offX) / pitch) - 1; i * pitch + offX < halfX + 0.6; i++) {
        const [w, dx, side, hole] = rolls(woodAt(row, i, 2), 4);
        trunk(wood, offX + (i + dx * 0.4) * pitch, top + 0.08, base + 0.14, 0.17 + w * 0.15, side < 0.5 ? -1 : 1, hole < 0.6 ? hole + 0.2 : 0);
      }

      // The crowns, in front of the plants of the row above
      const crown = top + 0.08;
      const leaves = (dy: number, color: string, every: number, r: number) => pen.form(color, (c) => {
        c.rect(-reach, crown - 0.02, reach * 2, 0.04 + dy);
        for (let i = Math.floor((-halfX - offX) / every) - 1; i * every + offX < halfX + every; i++) {
          const [a, b] = rolls(woodAt(row, i, 5), 2);
          const [x, y] = [offX + (i + a * 0.4) * every, crown + dy + b * 0.05];
          c.moveTo(x + r, y);
          c.ellipse(x, y, r, r * 0.62, 0, 0, TAU);
        }
      }, 0);
      leaves(0.1, lerpColor(leaf, glowing, 0.2), 0.25, 0.17);
      leaves(0.075, lerpColor(leaf, sky, 0.35), 0.25, 0.165);
      leaves(0.02, lerpColor(leaf, sky, 0.6), 0.25, 0.14);

      // The bridge
      const stone = lerpColor(single ? lerpColor(ink, pale, 0.42) : near(look, 28, 0.42), sky, 0.34);
      const arch = 0.52;
      pen.form(stone, (c) => {
        c.moveTo(-reach, rail(-reach) + 0.01);
        for (let x = -reach; x <= reach + 0.1; x += 0.1) c.lineTo(x, rail(x) + 0.01);
        c.lineTo(reach + 0.1, base + 0.5);
        for (let i = Math.ceil((halfX - offX) / arch) + 1; i * arch + offX > -reach - arch; i--) {
          const x = offX + i * arch;
          c.lineTo(x + 0.2, base + 0.5);
          c.lineTo(x + 0.2, rail(x) + 0.3);
          c.arc(x, rail(x) + 0.3, 0.2, 0, Math.PI, true);
          c.lineTo(x - 0.2, base + 0.5);
        }
        c.lineTo(-reach, base + 0.5);
      }, 0.013, line);
      for (let i = Math.floor((-halfX - offX) / arch) - 1; i * arch + offX < reach + arch; i++) {
        const x = offX + i * arch;
        const y = rail(x) + 0.3;
        for (let k = 0; k < 7; k++) {
          const a = Math.PI + ((k + 0.5) / 7) * Math.PI;
          pen.line(lerpColor(stone, k % 2 ? pale : ink, 0.24), 0.026, polar(0.212, a - 0.17, x, y), polar(0.212, a + 0.17, x, y));
        }
        for (const [dx, dy] of [[0.23, 0.14], [0.29, 0.2], [0.235, 0.27]]) pen.line(lerpColor(stone, ink, 0.3), 0.012, [x + dx, y + dy - 0.2], [x + dx + 0.03, y + dy - 0.2]);
      }
      const track = (dy: number, color: string, w: number) => pen.stroke(color, w, (c) => {
        for (let x = -reach; x <= reach + 0.1; x += 0.1) c.lineTo(x, rail(x) + dy);
      });
      track(0.028, lerpColor(stone, pale, 0.34), 0.05);
      track(0, lerpColor(ink, pale, 0.5), 0.017);

      // Fireflies on their way
      for (let i = Math.floor((-halfX - offX) / 0.62) - 1; i * 0.62 + offX < halfX + 0.4; i++) {
        const [a, b, c, d] = rolls(woodAt(row, i, 3), 4);
        const x = offX + (i + a) * 0.62;
        firefly(wood, x, top + 0.28 + b * 0.2, 0.026 + c * 0.024, undefined, d < 0.5);
      }

      // The train and the station
      for (let i = Math.floor((-halfX - offX) / slot) - 1; i * slot + offX < halfX + slot; i++) {
        const x = offX + i * slot;
        const place = wrap(i, TRAIN.length + gap);
        // The engine leads to the right, so the row of wagons is counted from the right end
        const car = TRAIN.length - 1 - place;
        const hue = Math.floor(firstHue * 7) + row * 3 + car;
        const shade = (k: number, level: number) => toned(look, colors[wrap(hue + k, colors.length)], single ? level - 0.02 : level);
        if (car >= 0) pen.at(x, rail(x) - 0.004, 1, (p) => wagon({ ...wood, pen: p }, TRAIN[car], shade(0, 0.4), shade(1, 0.58), (k) => seatAt(row, i, k), passengers), lean(x));
        else if (car === -2) pen.at(x - 0.5, rail(x - 0.5) + 0.06, 1, (p) => station({ ...wood, pen: p }, seatAt(row, i, 60)));
      }

      // Plants in front
      const bush = base + 0.32;
      pen.form(lerpColor(leaf, sky, 0.62), (c) => {
        c.moveTo(-reach, base + 1);
        for (let i = Math.floor((-reach - offX) / 0.3) - 1; i * 0.3 + offX < reach + 0.3; i++) c.quadraticCurveTo(offX + (i + 0.5) * 0.3, bush - 0.13, offX + (i + 1) * 0.3, bush - 0.02);
        c.lineTo(reach, base + 1);
      }, 0);
      for (let i = Math.floor((-halfX - offX) / 0.31) - 1; i * 0.31 + offX < halfX + 0.4; i++) {
        const [a, b, c, d, e] = rolls(woodAt(row, i, 4), 5);
        const x = offX + (i + a * 0.6) * 0.31;
        if (b < 0.36) toadstool(wood, x, bush + 0.06, 0.2 + c * 0.16, toned(look, colors[wrap(i + row, colors.length)], 0.5), d < 0.5);
        else for (const k of [-1.1, 0.05, 1.15]) fern(pen, lerpColor(leaf, k > 0 === e < 0.5 ? glowing : sky, 0.24), x, bush + 0.08, 0.34 + c * 0.14, k * (0.2 + d * 0.08));
      }
    }
    ctx.restore();
  },
};
