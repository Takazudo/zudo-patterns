import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shellSize', label: 'Shell Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'music', label: 'Music (quiet to all playing)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'sea', label: 'Sea Foam', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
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

/** A note: a head, a stem and a flag */
const noteAt = (pen: Pen, color: string, x: number, y: number, r: number) => {
  pen.disc(color, x, y, r, r * 0.74, -0.4);
  pen.line(color, r * 0.36, [x + r * 0.86, y - r * 0.2], [x + r * 0.86, y - r * 3], [x + r * 2, y - r * 2.3]);
};

// ── Shells. The middle of the round rim is the origin, the hinge lies below it. ─────────

const RADIUS = 0.57;
const RIBS = 11;
const RINGS = 6;
const HINGE: Dot = [0, 0.34];
const FROM = Math.PI * 0.94;
const rimAt = (i: number, r = RADIUS): Dot => polar(r, FROM + (i / RIBS) * Math.PI * 1.12);
/** A place on the fan: `i` counts ribs, `t` goes from the hinge (0) to the rim (1) */
const fanAt = (i: number, t: number): Dot => between(HINGE, rimAt(i), t);

const fanShape = (r: number) => (c: Ctx) => {
  c.moveTo(...HINGE);
  c.lineTo(...rimAt(0, r));
  for (let i = 0; i < RIBS; i++) c.quadraticCurveTo(...rimAt(i + 0.5, r * 1.085), ...rimAt(i + 1, r));
  c.closePath();
};

type Weave = (i: number, j: number) => number;
/** Colour of each piece between two ribs: 0, 1 or 2 */
const WEAVES: readonly Weave[] = [
  (_, j) => (j % 2 ? 1 : 0),
  (i) => (i % 2 ? 1 : 0),
  (i, j) => ((i + j) % 2 ? 1 : 0),
  (i, j) => (j + Math.abs(i - 5)) % 3,
  (_, j) => (j > 3 ? 1 : j > 2 ? 2 : 0),
  (i, j) => ((i + j) % 4 < 2 ? 0 : 1),
  (i, j) => (i % 2 ? (j % 2 ? 2 : 1) : 0),
  (i, j) => (j === 5 || j === 2 ? 1 : (i % 2 && j === 3) || (i % 2 && j === 4) ? 2 : 0),
  (i, j) => (i % 4 === 1 ? 1 : i % 4 === 3 ? 2 : j % 5 === 0 ? 1 : 0),
  (i, j) => ((j + (i % 2)) % 3),
  (i, j) => (i < 5 ? (j % 2 ? 1 : 0) : i > 5 ? (j % 2 ? 0 : 1) : 2),
  (i, j) => (Math.abs(i - 5) + j < 6 ? 1 : (i + j) % 2 ? 2 : 0),
];

function paintFan(pen: Pen, weave: Weave, colors: readonly string[], line: string, plain = false) {
  const { ctx, look } = pen;
  const trace = fanShape(RADIUS);
  pen.form(colors[0], trace, 0.024, line);
  pen.clip(trace, () => {
    for (const k of [1, 2]) {
      ctx.beginPath();
      for (let i = 0; i < RIBS; i++) for (let j = 1; j < RINGS; j++) {
        if (weave(i, j) !== k) continue;
        // The outer pieces follow the round edge of a rib
        const [low, high] = [0.4 + (j - 1) * 0.12, 0.4 + j * 0.12 + (j === RINGS - 1 ? 0.12 : 0.002)];
        ctx.moveTo(...fanAt(i, low));
        ctx.lineTo(...fanAt(i, high));
        ctx.quadraticCurveTo(...fanAt(i + 0.5, high + 0.05), ...fanAt(i + 1, high));
        ctx.lineTo(...fanAt(i + 1, low));
        ctx.quadraticCurveTo(...fanAt(i + 0.5, low + 0.05), ...fanAt(i, low));
      }
      ctx.fillStyle = colors[k];
      ctx.fill();
    }
    for (let i = 0; i < RIBS; i++) {
      pen.facet(withAlpha(line, plain ? 0.07 : 0.17), HINGE, fanAt(i + 0.62, 1.1), fanAt(i + 1, 1.1));
      if (pen.pixel > 84) pen.line(withAlpha(look.pale, plain ? 0.8 : 0.42), 0.014, fanAt(i + 0.32, 0.5), fanAt(i + 0.32, 0.98));
      if (i) pen.line(withAlpha(line, plain ? 0.35 : 0.75), 0.009, HINGE, rimAt(i, RADIUS));
    }
  });
}

/** The lower half of an open shell */
function cup(pen: Pen, colors: readonly string[], line: string) {
  const trace = (c: Ctx) => {
    c.moveTo(-0.55, -0.1);
    for (let i = 0; i < 8; i++) c.quadraticCurveTo(-0.55 + (i + 0.5) * 0.1375, 0.0 + Math.sin(((i + 0.5) / 8) * Math.PI) * 0.07, -0.55 + (i + 1) * 0.1375, -0.1 + Math.sin(((i + 1) / 8) * Math.PI) * 0.09);
    c.quadraticCurveTo(0.42, 0.34, 0, 0.36);
    c.quadraticCurveTo(-0.42, 0.34, -0.55, -0.1);
    c.closePath();
  };
  pen.form(colors[0], trace, 0.02, line);
  pen.clip(trace, () => {
    for (let i = 0; i < 8; i++) {
      const [a, b] = [-0.55 + i * 0.1375, -0.55 + (i + 1) * 0.1375];
      if (i % 2) pen.facet(colors[1], [a, -0.14], [b, -0.14], [b * 0.2, 0.4], [a * 0.2, 0.4]);
      pen.line(withAlpha(line, 0.7), 0.009, [a, -0.12], [a * 0.2, 0.4]);
    }
  });
}

// ── The players sit in the shells; one unit is a grown person, the hip is at y = -0.1. ─────────

interface Player {
  pose: Partial<Pose>;
  chest?: (pen: Pen) => void;
  /** Drawn over the person */
  over?: (pen: Pen, wear: Wear) => void;
  held?: Extras['held'];
}

const SEAT = { hip: [0, -0.1], neck: [0, -0.44], feet: [[-0.2, 0.05], [0.2, 0.05]], face: 0 } as const;

function playersOf(look: Look, line: string): readonly Player[] {
  const wood = near(look, 22, 0.42);
  const gold = near(look, 46, 0.76);
  const pearl = light(look, look.pale, 0.5);
  const string = (pen: Pen, a: Dot, b: Dot) => pen.line(look.pale, 0.007, a, b);
  /** Violin, cello or bass, with the neck up */
  const fiddle = (pen: Pen, s: number, color = wood) => pen.at(0, 0, s, (p) => {
    p.box(deep(look, color, 0.6), -0.024, -0.62, 0.048, 0.5, 0.01, 0.02);
    p.ball(deep(look, color, 0.5), 0, -0.64, 0.045, 0.05, 0, 0.02);
    p.blob(color, [[0, -0.3], [0.12, -0.26], [0.13, -0.14], [0.085, -0.06], [0.16, 0.04], [0.14, 0.17], [0, 0.21], [-0.14, 0.17], [-0.16, 0.04], [-0.085, -0.06], [-0.13, -0.14], [-0.12, -0.26]], 0.03);
    for (const x of [-1, 1]) p.curve(line, 0.014, [[x * 0.07, -0.1], [x * 0.055, -0.02], [x * 0.075, 0.05]]);
    p.flat(deep(look, color, 0.6), -0.035, 0.03, 0.07, 0.016);
    for (const x of [-0.012, 0.012]) string(p, [x, -0.58], [x, 0.14]);
  });
  const bow = (from: Dot, to: Dot) => (pen: Pen) => {
    pen.line(deep(look, wood, 0.3), 0.018, from, to);
    pen.line(look.pale, 0.008, [from[0] + 0.012, from[1] + 0.022], [to[0] + 0.012, to[1] + 0.022]);
  };
  const bell = (pen: Pen, x: number, y: number, r: number, turn: number) => pen.at(x, y, 1, (p) => {
    p.form(gold, (c) => {
      c.moveTo(-r * 1.3, -0.018);
      c.quadraticCurveTo(-r * 0.3, -0.03, 0, -r);
      c.lineTo(0, r);
      c.quadraticCurveTo(-r * 0.3, 0.03, -r * 1.3, 0.018);
      c.closePath();
    }, 0.016);
    p.ball(deep(look, gold, 0.45), 0, 0, r * 0.28, r, 0, 0.016);
  }, turn);
  return [
    { // The pearl is the drum
      pose: { hands: [[-0.2, -0.42], [0.22, -0.46]], arms: [1, -1], mood: 'laugh' },
      over: (pen) => {
        pen.ball(pearl, 0, -0.13, 0.19, 0.18, 0, 0.022);
        pen.disc(withAlpha(near(look, 330, 0.6), 0.3), 0.05, -0.08, 0.12, 0.11);
        pen.disc(look.pale, -0.07, -0.2, 0.05, 0.035, -0.5);
        for (const s of [-1, 1]) {
          pen.line(wood, 0.024, [s * 0.21, -0.44], [s * 0.1, -0.33]);
          pen.ball(near(look, 6, 0.5), s * 0.09, -0.32, 0.036, 0.036, 0, 0.012);
        }
        for (const k of [0, 1]) pen.arc(line, 0.012, 0, -0.13, 0.25 + k * 0.05, -0.5, 0);
      },
    },
    { // Violin
      pose: { hands: [[-0.26, -0.44], [0.2, -0.3]], arms: [-1, 1], nod: 0.16, mood: 'shut' },
      over: (pen, wear) => {
        pen.at(0.12, -0.44, 0.62, (p) => fiddle(p, 1), 1.9);
        pen.ball(wear.skin, 0.33, -0.36, 0.034, 0.034, 0, 0.012);
        bow([-0.26, -0.44], [0.26, -0.56])(pen);
        pen.ball(wear.skin, -0.26, -0.44, 0.034, 0.034, 0, 0.012);
      },
    },
    { // Cello
      pose: { hands: [[-0.2, -0.24], [0.1, -0.5]], arms: [1, 1], mood: 'shut' },
      over: (pen, wear) => {
        pen.at(0.02, -0.08, 1.02, (p) => fiddle(p, 1, near(look, 14, 0.42)), 0.1);
        bow([-0.32, -0.12], [0.26, -0.22])(pen);
        for (const [x, y] of [[-0.24, -0.14], [0.08, -0.52]]) pen.ball(wear.skin, x, y, 0.036, 0.036, 0, 0.012);
      },
    },
    { // Trumpet
      pose: { hands: [[0.16, -0.5], [0.24, -0.5]], arms: [1, 1], face: 1, mood: 'puff', nod: -0.12 },
      over: (pen, wear) => {
        pen.line(deep(look, gold, 0.5), 0.05, [0.1, -0.55], [0.38, -0.62]);
        pen.line(gold, 0.03, [0.1, -0.55], [0.38, -0.62]);
        pen.stroke(gold, 0.026, (c) => c.ellipse(0.22, -0.53, 0.075, 0.045, -0.2, 0, TAU));
        bell(pen, 0.45, -0.635, 0.1, -0.22);
        for (const x of [0.18, 0.24]) pen.ball(wear.skin, x, -0.53, 0.032, 0.032, 0, 0.012);
      },
    },
    { // Harp
      pose: { hands: [[0.14, -0.4], [0.22, -0.28]], arms: [1, 1], face: 1, mood: 'smile' },
      over: (pen, wear) => {
        for (let i = 0; i < 7; i++) string(pen, [0.16 + i * 0.034, -0.58 + Math.sin(i * 0.5) * 0.05], [0.13 + i * 0.036, -0.06 - i * 0.024]);
        pen.limb(gold, [[0.1, -0.02], [0.24, -0.08], [0.42, -0.26]], [0.032, 0.03, 0.022], 0.018);
        pen.limb(gold, [[0.42, -0.26], [0.45, -0.46], [0.42, -0.7]], [0.022, 0.024, 0.026], 0.018);
        pen.limb(gold, [[0.12, -0.58], [0.22, -0.52], [0.32, -0.6], [0.42, -0.7]], [0.03, 0.024, 0.024, 0.03], 0.018);
        for (const [x, y] of [[0.18, -0.42], [0.25, -0.28]]) pen.ball(wear.skin, x, y, 0.032, 0.032, 0, 0.012);
      },
    },
    { // Accordion
      pose: { hands: [[-0.25, -0.26], [0.25, -0.26]], arms: [1, -1], mood: 'laugh', nod: -0.1 },
      over: (pen, wear) => {
        const red = near(look, 4, 0.46);
        for (let i = 0; i < 6; i++) pen.poly(i % 2 ? look.pale : red, [[-0.14 + i * 0.047, -0.36 - Math.sin((i / 6) * Math.PI) * 0.04], [-0.093 + i * 0.047, -0.36 - Math.sin(((i + 1) / 6) * Math.PI) * 0.04], [-0.093 + i * 0.047, -0.1], [-0.14 + i * 0.047, -0.1]], 0.01);
        for (const s of [-1, 1]) {
          pen.box(red, s * 0.185 - 0.045, -0.38, 0.09, 0.3, 0.015, 0.016);
          for (const y of [-0.33, -0.27, -0.21, -0.15]) pen.disc(look.pale, s * 0.18, y, 0.014);
          pen.ball(wear.skin, s * 0.25, -0.26, 0.036, 0.036, 0, 0.012);
        }
      },
    },
    { // Horn that goes round
      pose: { hands: [[-0.06, -0.36], [0.24, -0.26]], arms: [1, 1], face: 1, mood: 'puff' },
      over: (pen, wear) => {
        for (const w of [0.052, 0.03]) pen.stroke(w > 0.04 ? deep(look, gold, 0.55) : gold, w, (c) => {
          c.moveTo(0.1, -0.54);
          c.quadraticCurveTo(0.2, -0.5, 0.2, -0.42);
          c.moveTo(0.32, -0.28);
          c.arc(0.19, -0.28, 0.13, 0, TAU);
        });
        bell(pen, 0.36, -0.14, 0.13, 0.7);
        for (const [x, y] of [[0.06, -0.3], [0.24, -0.24]]) pen.ball(wear.skin, x, y, 0.034, 0.034, 0, 0.012);
      },
    },
    { // Guitar
      pose: { hands: [[-0.04, -0.24], [0.33, -0.42]], arms: [1, -1], mood: 'smile', nod: 0.1 },
      over: (pen, wear) => {
        pen.at(-0.04, -0.2, 0.86, (p) => {
          p.box(deep(look, wood, 0.55), -0.026, -0.56, 0.052, 0.44, 0.01, 0.018);
          p.box(wood, -0.045, -0.66, 0.09, 0.12, 0.015, 0.018);
          p.blob(near(look, 32, 0.6), [[0, -0.2], [0.12, -0.17], [0.11, -0.04], [0.17, 0.08], [0.12, 0.2], [0, 0.23], [-0.12, 0.2], [-0.17, 0.08], [-0.11, -0.04], [-0.12, -0.17]], 0.024);
          p.ball(deep(look, wood, 0.7), 0, -0.02, 0.05, 0.05, 0, 0);
          for (const x of [-0.014, 0, 0.014]) string(p, [x, -0.6], [x, 0.13]);
        }, 1.15);
        for (const [x, y] of [[-0.03, -0.22], [0.3, -0.35]]) pen.ball(wear.skin, x, y, 0.036, 0.036, 0, 0.012);
      },
    },
    { // Flute
      pose: { hands: [[0.14, -0.5], [0.26, -0.5]], arms: [1, 1], mood: 'shut', nod: 0.08 },
      over: (pen, wear) => {
        for (const w of [0.044, 0.026]) pen.line(w > 0.04 ? line : light(look, near(look, 205, 0.8), 0.4), w, [-0.06, -0.55], [0.42, -0.5]);
        for (const x of [0.1, 0.17, 0.24, 0.31]) pen.disc(line, x, -0.535 + (x - 0.1) * 0.1, 0.01);
        for (const x of [0.14, 0.27]) pen.ball(wear.skin, x, -0.5, 0.033, 0.033, 0, 0.012);
      },
    },
    { // Cymbals are two small shells
      pose: { hands: [[-0.26, -0.42], [0.26, -0.42]], arms: [1, -1], mood: 'open' },
      over: (pen, wear) => {
        for (const s of [-1, 1]) {
          pen.at(s * 0.24, -0.42, 1, (p) => {
            p.ball(gold, 0, 0, 0.05, 0.17, 0, 0.018);
            p.ball(light(look, gold, 0.4), 0, 0, 0.022, 0.06, 0, 0);
          }, s * 0.2);
          pen.ball(wear.skin, s * 0.3, -0.42, 0.036, 0.036, 0, 0.012);
          for (const k of [-1, 0, 1]) pen.line(line, 0.012, [s * 0.36, -0.42 + k * 0.05], [s * 0.42, -0.42 + k * 0.09]);
        }
      },
    },
    { // Triangle
      pose: { hands: [[-0.2, -0.56], [0.12, -0.36]], arms: [1, 1], mood: 'smile' },
      over: (pen, wear) => {
        pen.line(line, 0.008, [-0.2, -0.56], [-0.2, -0.48]);
        for (const w of [0.04, 0.024]) pen.line(w > 0.03 ? line : light(look, near(look, 205, 0.8), 0.4), w, [-0.2, -0.47], [-0.32, -0.25], [-0.09, -0.25], [-0.19, -0.45]);
        pen.line(gold, 0.02, [0.12, -0.36], [-0.08, -0.32]);
        for (const [x, y] of [[-0.2, -0.57], [0.12, -0.36]]) pen.ball(wear.skin, x, y, 0.034, 0.034, 0, 0.012);
      },
    },
    { // Pipe with keys
      pose: { hands: [[-0.03, -0.28], [0.05, -0.2]], arms: [1, -1], mood: 'puff', nod: 0.05 },
      over: (pen, wear) => {
        pen.limb(lerpColor(look.ink, look.pale, 0.14), [[0, -0.52], [0.02, -0.3], [0.05, -0.08]], [0.02, 0.024, 0.032], 0.012);
        pen.form(lerpColor(look.ink, look.pale, 0.14), (c) => c.ellipse(0.055, -0.06, 0.06, 0.03, 0, 0, TAU));
        for (const y of [-0.42, -0.35, -0.16]) pen.disc(gold, 0.012 - y * 0.02, y, 0.013);
        for (const [x, y] of [[-0.02, -0.3], [0.07, -0.22]]) pen.ball(wear.skin, x, y, 0.035, 0.035, 0, 0.012);
      },
    },
  ];
}

// ── Players that are no people. They sit at y = 0 in shell units. ─────────

const eyes = (pen: Pen, x: number, y: number, r: number, gap: number, look: Look, down = 0) => {
  for (const s of [-1, 1]) {
    pen.ball(look.pale, x + s * gap, y, r, r, 0, 0.012);
    pen.disc(look.ink, x + s * gap, y + r * 0.2 + down * r * 0.2, r * 0.5);
  }
};

const GUESTS: readonly ((pen: Pen, look: Look, paints: readonly string[], line: string) => void)[] = [
  (pen, look, _, line) => { // The crab turns the pages
    const red = near(look, 10, 0.52);
    pen.line(line, 0.016, [0.18, 0.1], [0.18, -0.12]);
    for (const s of [-1, 1]) {
      const sheet: Dot[] = [[0.18, -0.36], [0.18 + s * 0.17, -0.4], [0.18 + s * 0.17, -0.14], [0.18, -0.1]];
      pen.poly(look.pale, sheet, 0.012);
      for (let k = 0; k < 4; k++) {
        const y = -0.33 + k * 0.055;
        pen.line(line, 0.005, [0.18 + s * 0.02, y], [0.18 + s * 0.15, y - 0.03]);
        pen.disc(line, 0.18 + s * (0.05 + ((k * 5) % 3) * 0.035), y - 0.012, 0.012, 0.01);
      }
    }
    pen.poly(look.pale, [[0.18, -0.36], [0.04, -0.47], [0.02, -0.26], [0.18, -0.12]], 0.012);
    for (const k of [0, 1, 2]) for (const s of [-1, 1]) pen.limb(red, [[-0.2 + s * 0.12, -0.08], [-0.2 + s * (0.2 + k * 0.025), -0.09 + k * 0.03], [-0.2 + s * (0.22 + k * 0.01), 0.02 + k * 0.03]], [0.018, 0.015, 0.008], 0.01);
    pen.limb(red, [[-0.1, -0.12], [0, -0.16], [0.02, -0.26]], [0.026, 0.024, 0.022], 0.014);
    pen.ball(red, 0.02, -0.31, 0.06, 0.05, 0.4, 0.014);
    pen.facet(look.pale, [0.02, -0.31], [0.05, -0.38], [0.0, -0.38]);
    pen.limb(red, [[-0.3, -0.12], [-0.4, -0.18], [-0.38, -0.28]], [0.026, 0.024, 0.022], 0.014);
    pen.ball(red, -0.38, -0.31, 0.055, 0.046, -0.4, 0.014);
    pen.blob(red, [[-0.2, -0.24], [-0.05, -0.18], [-0.02, -0.08], [-0.2, 0.0], [-0.38, -0.08], [-0.35, -0.18]], 0.016);
    for (const s of [-1, 1]) pen.line(red, 0.02, [-0.2 + s * 0.05, -0.2], [-0.2 + s * 0.055, -0.27]);
    eyes(pen, -0.2, -0.3, 0.036, 0.056, look);
    pen.arc(line, 0.012, -0.2, -0.14, 0.05, 0.3, 2.8);
  },
  (pen, look, paints, line) => { // Octopus with four rattles
    const skin = near(look, 300, 0.56);
    for (const [k, [x, y]] of ([[-0.4, -0.3], [-0.24, -0.43], [0.24, -0.43], [0.4, -0.3]] as const).entries()) {
      pen.at(x, y, 1, (p) => {
        p.line(near(look, 28, 0.4), 0.022, [0, 0.03], [0, -0.05]);
        p.ball(paints[k % paints.length], 0, -0.09, 0.046, 0.056, 0, 0.012);
        p.flat(look.pale, -0.036, -0.1, 0.072, 0.02);
      }, x * 0.9);
      pen.limb(skin, [[Math.sign(x) * 0.08, -0.05], [x * 0.74, 0.0], [x, y + 0.02]], [0.04, 0.034, 0.02], 0.014);
    }
    pen.blob(skin, [[0, -0.42], [0.15, -0.36], [0.17, -0.2], [0.11, -0.08], [0.16, 0.06], [-0.16, 0.06], [-0.11, -0.08], [-0.17, -0.2], [-0.15, -0.36]], 0.018);
    eyes(pen, 0, -0.2, 0.044, 0.062, look);
    pen.arc(line, 0.014, 0, -0.13, 0.05, 0.3, 2.8);
    for (const [x, y] of [[-0.08, -0.34], [0.03, -0.37], [0.1, -0.31]]) pen.disc(light(look, skin, 0.4), x, y, 0.018);
  },
  (pen, look, paints) => { // The choir
    for (const [k, [x, y]] of ([[-0.3, -0.2], [0.3, -0.2], [-0.16, -0.3], [0.16, -0.3], [0, -0.17]] as const).entries()) {
      const color = paints[k % paints.length];
      pen.at(x, y, 1, (p) => {
        p.poly(deep(look, color, 0.25), [[-0.04, -0.1], [0, -0.2], [0.06, -0.1]], 0.012);
        p.limb(color, [[0, -0.04], [0, 0.22]], [0.1, 0.08], 0.018);
        eyes(p, 0, -0.07, 0.03, 0.044, look);
        p.ball(look.ink, 0, 0.02, 0.03, 0.036, 0, 0.016);
        p.poly(look.pale, [[0, 0.1], [-0.07, 0.07], [-0.07, 0.14]], 0.01);
        p.poly(look.pale, [[0, 0.1], [0.07, 0.07], [0.07, 0.14]], 0.01);
      }, x * 0.5);
    }
  },
];

// scheme-mode: semantic — bg for the inside of the shells, foregrounds for shells, sea and clothes
export const fanShellOrchestra: PatternGenerator = {
  name: 'fan-shell-orchestra',
  displayName: 'Fan Shell Orchestra',
  description:
    'Ribbed fan shells overlap like scales, and in the open ones sits an orchestra: a pearl is the drum, a crab turns the pages, fish sing as a choir, and an offended oyster shuts in the middle of the solo.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shellSize = getParam(options, paramDefs, 'shellSize');
    const music = getParam(options, paramDefs, 'music');
    const sea = getParam(options, paramDefs, 'sea');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.43, 62) * shellSize;
    const { pen, halfX, halfY, line, paints } = openStage(ctx, options, look, unit, 0.012);
    const [slideX, slideY, first, step, weaveRoll, guestStep] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const [across, down] = [1.09, 0.47];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    const players = playersOf(look, line);
    const stride = pick([1, 5, 7], step);
    const [weaveStride, colorStride] = [pick([1, 5, 7], guestStep), 2];
    const water = look.single ? toned(look, look.brights[0], night ? 0.3 : 0.6) : near(look, 205, night ? 0.36 : 0.6);
    const deepWater = deep(look, water, 0.4);
    const pearl = light(look, night ? lerpColor(pale, bg, 0.1) : pale, 0.4);
    const inner = night ? toned(look, lerpColor(bg, water, 0.4), 0.17) : lerpColor(pale, near(look, 340, 0.75), look.single ? 0.06 : 0.16);
    const inner2 = night ? toned(look, lerpColor(bg, near(look, 300, 0.5), 0.4), 0.24) : lerpColor(pale, near(look, 205, 0.75), look.single ? 0.14 : 0.22);
    pen.flat(deepWater, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const [top, bottom] = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY + RADIUS - offY) / down) + 1];
    for (let row = top; row <= bottom; row++) {
      const y = offY + row * down;
      const shift = offX + (wrap(row, 2) ? across / 2 : 0);
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      // Water and foam lie behind the shells of a row
      for (const [r, color] of [[RADIUS + 0.045 + sea * 0.075, water], [RADIUS + 0.02 + sea * 0.045, pearl]] as const) for (let col = from; col <= to; col++) {
        if (Math.abs(shift + col * across) < halfX + 0.8) pen.at(shift + col * across, y, 1, (p) => p.form(color, fanShape(r), color === water ? 0.012 : 0.008, line));
      }
      if (sea > 0.25 && unit > 90) for (let col = from; col <= to; col++) {
        const own = placeAt(row, col, 3);
        for (let i = 0; i < 7; i++) {
          const [a, b, c] = rolls(own, 3);
          const [px, py] = polar(RADIUS + 0.07 + sea * (0.06 + b * 0.09), Math.PI * (1.12 + a * 0.76));
          if (i / 7 < sea) pen.disc(pearl, shift + col * across + px, y + py, 0.009 + c * 0.013);
        }
      }
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        if (Math.abs(x) > halfX + 0.62) continue;
        const place = placeAt(row, col, 1);
        const [open, a, b, c, notes, hat, flip] = rolls(place, 7);
        const serial = col * 3 + row * 5;
        const body = pick([...paints, pale], a);
        const colors = [paints[wrap(col * colorStride + row, paints.length)], '', ''];
        colors[1] = distinct(colors[0], [body, pale, ink], 90);
        colors[2] = distinct(colors[1], [pick(paints, b), ink, pale].filter((color) => color !== colors[0]), 80);
        const weave = WEAVES[wrap(serial * weaveStride + Math.floor(weaveRoll * 12), WEAVES.length)];
        const even = wrap(col + (row >> 1), 2) === 0;
        pen.at(x, y, 1, (shell) => {
          if (open > (even ? music * 1.25 : music * 0.72)) {
            paintFan(shell, weave, colors, line);
            if (c < 0.22 && music > 0.3) {
              // The offended oyster
              shell.form(near(look, 340, 0.62), (g) => {
                g.moveTo(-0.44, -0.06);
                g.quadraticCurveTo(0, -0.34, 0.44, -0.06);
                g.quadraticCurveTo(0, -0.06, -0.44, -0.06);
              }, 0.014);
              eyes(shell, 0, -0.14, 0.05, 0.11, look, 1);
              for (const s of [-1, 1]) shell.poly(colors[0], [[s * 0.18, -0.22], [s * 0.04, -0.15], [s * 0.04, -0.21], [s * 0.18, -0.28]], 0.01);
            }
            return;
          }
          paintFan(shell, (i) => (i % 2 ? 1 : 0), [inner, inner2, pale], line, true);
          shell.stroke(colors[0], 0.052, (g) => {
            g.moveTo(...rimAt(0, RADIUS - 0.012));
            for (let i = 0; i < RIBS; i++) g.quadraticCurveTo(...rimAt(i + 0.5, RADIUS * 1.065), ...rimAt(i + 1, RADIUS - 0.012));
          });
          const which = wrap(serial * stride + Math.floor(first * 15), players.length + GUESTS.length);
          if (which >= players.length) shell.at(0, 0, 1, (p) => GUESTS[which - players.length](p, look, paints, line));
          else {
            const player = players[which];
            const wear = wearOf(look, place, inner, paints);
            Object.assign(wear, { hat: hat < 0.16 ? 'bow' : hat < 0.3 ? 'top' : hat < 0.42 ? 'band' : hat < 0.5 ? 'turban' : 'none', sleeve: 0.95 });
            if (wear.hat === 'top') wear.hatColor = distinct(inner, [ink, pale], 90);
            shell.at(0, 0.04, 0.86, (p) => {
              drawPerson(p, wear, { ...SEAT, hands: [[-0.2, -0.3], [0.2, -0.3]], ...player.pose });
              player.over?.(p, wear);
            }, 0, flip < 0.4, 0.03);
          }
          cup(shell, colors, line);
          // Notes are pearls
          if (notes < music) for (const [dx, dy, r] of [[-0.36, -0.2, 0.034], [-0.29, -0.38, 0.03]] as const) shell.at(flip < 0.4 ? -dx - 0.05 : dx, dy, 1, (p) => {
            if (night) noteAt(p, line, 0, 0, r * 1.3);
            noteAt(p, night ? pearl : near(look, 340, 0.6), 0, 0, r * 0.86);
          });
        });
      }
    }
    ctx.restore();
  },
};
