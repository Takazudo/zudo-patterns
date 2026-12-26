import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'mammothSize', label: 'Mammoth Size', min: 0.85, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'hairdos', label: 'Hairdos', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'salon', label: 'Salon', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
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

interface Kit {
  look: Look;
  ink: string;
  bone: string;
  coats: readonly (readonly [string, string, string])[];
  brights: readonly string[];
  wood: string;
  stone: string;
  clay: string;
  green: string;
  red: string;
  gold: string;
  ice: string;
}

// ── Hair. A strand falls from a point and gets thinner ─────────

type Style = 'straight' | 'plaits' | 'curls' | 'fringe' | 'rollers' | 'tower' | 'waves' | 'plain';
function strand(p: Pen, kit: Kit, style: Style, color: string, [x0, y0]: Dot, [x1, y1]: Dot, w: number, n: number) {
  const { look } = kit;
  const dark = deep(look, color, 0.34);
  if (style === 'plaits') {
    const knots = 5;
    const dx = (x1 - x0) / knots;
    const dy = (y1 - y0) / knots;
    p.limb(color, [[x0, y0], [x0 + dx * 2, y0 + dy * 1.8]], [w * 1.1, w * 0.9]);
    for (let k = 1; k < knots; k++) for (const s of [-1, 1]) p.ball(s > 0 ? color : light(look, color, 0.16), x0 + dx * (k + 0.5) + s * w * 0.42, y0 + dy * (k + 0.55 + s * 0.12), w * 0.62, Math.abs(dy) * 0.62, s * -0.6, 0.012);
    const tone = kit.brights[wrap(n, kit.brights.length)];
    for (const s of [-1, 1]) p.poly(tone, [[x1, y1 - 0.03], [x1 + s * 0.045, y1 - 0.06], [x1 + s * 0.045, y1 - 0.002]], 0.01);
    p.limb(color, [[x1, y1 - 0.02], [x1, y1 + 0.03]], [w * 0.4, w * 0.6], 0.01);
    return;
  }
  if (style === 'curls') {
    p.limb(color, [[x0, y0], [mix(x0, x1, 0.4) - 0.02, mix(y0, y1, 0.45)], [x1, y1 - 0.06]], [w, w * 1.05, w * 0.8]);
    p.curve(dark, 0.011, [[x0, y0 + 0.04], [mix(x0, x1, 0.4) - 0.02, mix(y0, y1, 0.45)], [x1, y1 - 0.12]]);
    p.ball(color, x1 + 0.015, y1 - 0.03, 0.062, 0.062, 0, 0.014);
    p.stroke(dark, 0.014, (c) => {
      for (let i = 0; i <= 16; i++) c.lineTo(...polar(0.046 - i * 0.0026, i * 0.55 + 2.6, x1 + 0.015, y1 - 0.03));
    });
    return;
  }
  if (style === 'rollers') {
    p.limb(color, [[x0, y0], [mix(x0, x1, 0.5), mix(y0, y1, 0.4)]], [w, w]);
    for (const [k, t] of [0.34, 0.56, 0.78].entries()) {
      const [x, y] = [mix(x0, x1, t), mix(y0, y1, t)];
      p.line(kit.ink, 0.034, [x - 0.07, y], [x + 0.07, y]);
      p.line(kit.bone, 0.022, [x - 0.07, y], [x + 0.07, y]);
      for (const s of [-1, 1]) for (const d of [-0.012, 0.012]) p.disc(kit.bone, x + s * 0.074, y + d, 0.014);
      p.ball(k % 2 ? color : light(look, color, 0.14), x, y, 0.045, 0.05, 0, 0.013);
      p.arc(dark, 0.01, x, y, 0.028, 0.6, 4.2);
    }
    return;
  }
  const wave = style === 'waves' ? 0.045 : 0.012;
  const s = n % 2 ? 1 : -1;
  const at = (t: number, off: number): Dot => [mix(x0, x1, t) + off * s, mix(y0, y1, t)];
  const end = style === 'fringe' ? w * 0.85 : 0.006;
  p.limb(color, [[x0, y0], at(0.26, wave), at(0.52, -wave), at(0.78, wave), [x1, y1]], [w * 0.8, w * 1.05, w * 1.05, w * 0.85, end]);
  p.curve(dark, 0.011, [at(0.08, 0), at(0.27, wave), at(0.52, -wave), at(0.74, wave)]);
}

// ── A mammoth looks to the right and is one unit long. Feet on y = 0 ─────────

const back = (u: number): Dot => [-0.44 + 0.66 * u, -0.4 - 0.38 * Math.sin(Math.PI * (0.13 + 0.62 * u)) ** 0.8];
function mammoth(p: Pen, kit: Kit, style: Style, coat: readonly [string, string, string], n: number, unsure: boolean, trunkUp: boolean) {
  const { look, ink, bone } = kit;
  const under = deep(look, coat[2], 0.35);
  for (const x of [-0.32, -0.12, 0.12, 0.27]) {
    p.box(under, x - 0.075, -0.24, 0.15, 0.24, [0.02, 0.02, 0.045, 0.045]);
    for (const d of [-0.04, 0, 0.04]) p.disc(bone, x + d, -0.018, 0.018, 0.016);
  }
  p.curve(under, 0.04, [[-0.44, -0.44], [-0.52, -0.34], [-0.51, -0.2]]);
  p.ball(under, -0.51, -0.17, 0.035, 0.05, 0, 0.012);
  p.blob(under, [[-0.45, -0.42], [-0.3, -0.7], [0, -0.78], [0.24, -0.62], [0.32, -0.3], [0.1, -0.16], [-0.3, -0.16]]);
  const count = 13;
  for (let row = 0; row < 2; row++) for (let k = 0; k < count; k++) {
    // Plaits and rollers need more room
    const broad = style === 'plaits' || style === 'rollers';
    if ((row === 0 || broad) && k % 2) continue;
    if (broad && row === 0) continue;
    const u = k / (count - 1);
    const [x, y] = back(u);
    const start: Dot = row ? [x + 0.005, y + 0.02] : [x, y + 0.2];
    const drop = style === 'fringe' ? -0.15 : -0.1 + ((k * 5) % 3) * 0.022;
    strand(p, kit, style, coat[(broad ? k / 2 : k + row) % 3], start, [x * 1.04 + 0.02, drop - (row ? 0 : 0) - (style === 'curls' && k % 2 ? 0.06 : 0)], broad ? 0.062 : 0.04, k + n);
  }
  // Parting along the back
  p.curve(light(look, coat[0], 0.25), 0.022, [back(0.05), back(0.3), back(0.6), back(0.95)]);
  // Head
  const face = light(look, coat[1], 0.12);
  p.limb(bone, [[0.4, -0.42], [0.56, -0.26], [0.72, -0.3], [0.74, -0.44]], [0.03, 0.03, 0.022, 0.006]);
  p.limb(face, trunkUp ? [[0.48, -0.58], [0.6, -0.44], [0.68, -0.5], [0.7, -0.68], [0.64, -0.76]] : [[0.48, -0.58], [0.58, -0.42], [0.55, -0.24], [0.6, -0.1], [0.68, -0.1]], [0.085, 0.062, 0.046, 0.036, 0.03]);
  for (const t of [0.0, 0.05, 0.1]) p.line(deep(look, face, 0.25), 0.011, [0.545 + t * 0.3, -0.47 + t], [0.6, -0.49 + t]);
  p.ball(face, 0.36, -0.66, 0.19, 0.215);
  p.limb(bone, [[0.36, -0.44], [0.5, -0.24], [0.68, -0.24], [0.76, -0.38]], [0.034, 0.034, 0.025, 0.006]);
  p.blob(face, [[0.3, -0.5], [0.36, -0.4], [0.46, -0.4], [0.5, -0.52], [0.4, -0.58]], 0);
  // Eye and mouth
  p.disc(look.pale, 0.43, -0.67, 0.036, 0.04);
  p.disc(ink, 0.438, -0.665, 0.021, 0.026);
  p.disc(look.pale, 0.446, -0.676, 0.007);
  p.line(ink, 0.016, [0.395, unsure ? -0.725 : -0.735], [0.46, unsure ? -0.755 : -0.73]);
  p.disc(kit.red, 0.37, -0.57, 0.04, 0.026);
  if (unsure) p.curve(ink, 0.016, [[0.35, -0.49], [0.38, -0.505], [0.41, -0.49], [0.44, -0.505]]);
  else p.arc(ink, 0.016, 0.4, -0.54, 0.05, 0.5, 2.4);
  p.blob(face, [[0.24, -0.72], [0.12, -0.72], [0.1, -0.58], [0.2, -0.5], [0.26, -0.58]]);
  p.blob(light(look, kit.red, 0.4), [[0.22, -0.68], [0.15, -0.68], [0.14, -0.6], [0.2, -0.56]], 0);
  // Hair on the head
  if (style !== 'tower') p.ball(coat[2], 0.33, -0.82, 0.16, 0.1);
  if (style === 'tower') {
    // Brushed up high, with a band and curls on top
    for (let k = 0; k < 6; k++) p.limb(coat[k % 3], [[0.2 + k * 0.05, -0.8], [0.16 + k * 0.066, -0.96], [0.13 + k * 0.078, -1.12]], [0.036, 0.042, 0.046]);
    for (let k = 0; k < 6; k++) {
      p.ball(coat[(k + 1) % 3], 0.13 + k * 0.078, -1.14 - (k % 2) * 0.03, 0.05);
      p.arc(deep(look, coat[2], 0.35), 0.011, 0.13 + k * 0.078, -1.14 - (k % 2) * 0.03, 0.026, 0.4, 4.4);
    }
    p.limb(kit.brights[wrap(n + 1, kit.brights.length)], [[0.19, -0.88], [0.32, -0.915], [0.46, -0.88]], [0.026, 0.026, 0.026]);
    for (const [x, y] of [[0.24, -0.97], [0.42, -1.0], [0.33, -1.07]] as const) {
      for (let k = 0; k < 5; k++) p.disc(kit.brights[wrap(n, kit.brights.length)], ...polar(0.024, k * 1.257, x, y), 0.018);
      p.disc(kit.gold, x, y, 0.014);
    }
  } else if (style === 'fringe') {
    // Cut straight, a little too short
    for (let k = 0; k < 7; k++) p.limb(coat[k % 3], [[0.3 + k * 0.012, -0.88], [0.24 + k * 0.045, -0.82], [0.255 + k * 0.044, -0.72 - (k % 2) * 0.008]], [0.03, 0.036, 0.027]);
    p.ball(coat[0], 0.32, -0.885, 0.07, 0.035);
  } else for (let k = 0; k < 6; k++) {
    const s = k < 3 ? -1 : 1;
    const far = (k % 3) * 0.06 + 0.06;
    p.limb(coat[k % 3], [[0.32, -0.9], [0.32 + s * far, -0.93 + far * 0.1], [0.32 + s * (far + 0.05), -0.8 + (k % 3) * 0.03]], [0.035, 0.035, style === 'curls' ? 0.028 : 0.008]);
  }
  if (style === 'plaits' || style === 'waves') for (const s of [-1, 1]) p.poly(kit.brights[wrap(n + 1, kit.brights.length)], [[0.32, -0.93], [0.32 + s * 0.09, -0.99], [0.32 + s * 0.09, -0.87]]);
}

// ── Staff ─────────

const TALL = 0.44;
interface Scene {
  p: Pen;
  kit: Kit;
  wears: readonly Wear[];
  shown: readonly boolean[];
}
function person({ p, wears, shown }: Scene, who: number, x: number, y: number, pose: Pose, extra: Extras = {}, mirror = false, always = false) {
  if (!shown[who] && !always) return;
  const { kit } = { kit: p.look };
  p.at(x, y, wears[who].child ? TALL * 0.74 : TALL, (q) => drawPerson(q, wears[who], { mood: 'smile', ...pose }, {
    ...extra,
    // A bone holds the hair
    head: (h) => {
      h.line(kit.ink, 0.36, [-0.62, -1.12], [0.62, -1.3]);
      h.line(lerpColor(kit.pale, '#ffffff', 0.2), 0.2, [-0.62, -1.12], [0.62, -1.3]);
      for (const [bx, by] of [[-0.66, -1.12], [0.66, -1.3]]) for (const d of [-0.13, 0.13]) h.ball(kit.pale, bx, by + d, 0.16, 0.14, 0, 0.09);
    },
  }), 0, mirror, 0.04);
}
const REACH: Pose = { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[0.2, -0.86], [0.26, -0.98]], feet: [[-0.09, 0], [0.09, 0]], face: 1 };
const comb = (kit: Kit) => (q: Pen) => q.at(0.06, -0.04, 1, (c) => {
  c.poly(kit.bone, [[-0.05, -0.2], [0.03, -0.2], [0.03, 0.18], [-0.05, 0.18]], 0.03);
  for (let k = 0; k < 7; k++) c.line(kit.ink, 0.022, [0.03, -0.18 + k * 0.057], [0.14, -0.18 + k * 0.057]);
  for (let k = 0; k < 7; k++) c.line(kit.bone, 0.028, [0.02, -0.18 + k * 0.057], [0.13, -0.18 + k * 0.057]);
});
const broom = (kit: Kit) => (q: Pen) => q.at(0, 0, 1, (c) => {
  c.line(kit.ink, 0.05, [-0.1, -0.36], [0.16, 0.42]);
  c.line(kit.wood, 0.032, [-0.1, -0.36], [0.16, 0.42]);
  c.poly(kit.gold, [[0.12, 0.38], [0.2, 0.36], [0.32, 0.52], [0.14, 0.58]], 0.02);
});
const mirror = (kit: Kit) => (q: Pen) => {
  q.poly(kit.ice, [[-0.02, -0.34], [0.12, -0.4], [0.2, -0.2], [0.14, 0.06], [-0.04, 0.04]], 0.03);
  q.line(kit.look.pale, 0.03, [0.05, -0.26], [0.1, -0.12]);
};
const bowl = (kit: Kit, color: string) => (q: Pen) => {
  q.form(kit.clay, (c) => {
    c.arc(0.06, -0.03, 0.13, 0, Math.PI);
    c.closePath();
  }, 0.03);
  q.ball(color, 0.06, -0.03, 0.13, 0.04, 0, 0.025);
};
function ladder({ ctx, ...rest }: { ctx: Ctx; p: Pen; kit: Kit }, x: number, high: number) {
  const { p, kit } = rest;
  ctx.lineCap = 'round';
  for (let y = -0.07; y > -high; y -= 0.1) {
    p.line(kit.ink, 0.034, [x - 0.07, y], [x + 0.07, y]);
    p.line(kit.bone, 0.018, [x - 0.07, y], [x + 0.07, y]);
  }
  for (const s of [-1, 1]) p.limb(kit.wood, [[x + s * 0.085, 0], [x + s * 0.07, -high - 0.05]], [0.017, 0.014], 0.013);
}
function heap({ p }: Scene, coat: readonly string[], x: number, wide: number) {
  for (let k = 0; k < 9; k++) {
    const [px, py] = [x + ((k * 0.37) % 1 - 0.5) * wide, -0.02 - ((k * 0.61) % 1) * 0.07];
    p.arc(deep(p.look, coat[2], 0.5), 0.034, px, py, 0.036, k, k + 4);
    p.arc(coat[k % 3], 0.02, px, py, 0.036, k, k + 4);
  }
}
function sabre({ p, kit }: Scene, x: number) {
  const { look, clay, green, bone, stone, ink, gold, red } = kit;
  const fur = light(look, gold, 0.1);
  p.at(x, 0, 1, (q) => {
    q.box(stone, -0.34, -0.17, 0.68, 0.17, [0.04, 0.04, 0.02, 0.02]);
    q.box(light(look, stone, 0.3), 0.18, -0.3, 0.17, 0.16, 0.05);
    q.limb(fur, [[-0.3, -0.22], [-0.4, -0.16], [-0.38, -0.05]], [0.028, 0.024, 0.02]);
    q.limb(fur, [[-0.28, -0.24], [-0.05, -0.25], [0.12, -0.27]], [0.08, 0.085, 0.07]);
    for (const k of [0, 1, 2, 3]) q.disc(deep(look, fur, 0.4), -0.26 + k * 0.1, -0.28 + (k % 2) * 0.04, 0.02, 0.014);
    for (const dx of [-0.06, 0.05]) q.limb(fur, [[dx, -0.3], [dx + 0.02, -0.4]], [0.035, 0.03]);
    for (const s of [-1, 1]) q.poly(fur, [[0.22 + s * 0.05, -0.44], [0.22 + s * 0.13, -0.52], [0.22 + s * 0.14, -0.4]]);
    q.ball(fur, 0.22, -0.36, 0.14, 0.12);
    // Clay on the face, two slices on the eyes
    q.blob(clay, [[0.11, -0.4], [0.22, -0.46], [0.33, -0.4], [0.32, -0.31], [0.22, -0.27], [0.12, -0.31]], 0.012);
    for (const s of [-1, 1]) {
      q.ball(light(look, green, 0.5), 0.22 + s * 0.052, -0.385, 0.038, 0.034, 0, 0.014);
      q.disc(green, 0.22 + s * 0.052, -0.385, 0.012);
      q.poly(bone, [[0.22 + s * 0.055, -0.31], [0.22 + s * 0.025, -0.31], [0.22 + s * 0.045, -0.2]], 0.012);
    }
    q.facet(red, [0.2, -0.345], [0.24, -0.345], [0.22, -0.32]);
    q.arc(ink, 0.012, 0.22, -0.33, 0.035, 0.4, 2.74);
  });
}

interface Act {
  style: Style;
  unsure?: boolean;
  trunkUp?: boolean;
  behind?: (scene: Scene) => void;
  tell: (scene: Scene, coat: readonly [string, string, string]) => void;
}
const ACTS: readonly Act[] = [
  {
    style: 'straight',
    tell: (scene) => {
      const { p, kit } = scene;
      ladder({ ctx: p.ctx, p, kit }, -0.3, 0.42);
      person(scene, 0, -0.3, -0.42, REACH, { held: [null, comb(kit)] }, false, true);
      person(scene, 1, 0.12, 0.03, { ...REACH, hands: [[-0.16, -0.62], [-0.22, -0.7]], face: -1 }, { held: [null, comb(kit)] });
    },
  },
  {
    style: 'plaits',
    trunkUp: true,
    tell: (scene) => {
      const { p, kit } = scene;
      person(scene, 0, -0.22, 0.03, { ...REACH, hands: [[0.12, -0.72], [0.22, -0.8]] }, {}, false, true);
      person(scene, 1, 0.16, 0.03, { ...REACH, hands: [[0.12, -0.7], [0.22, -0.78]], mood: 'shut' }, {}, true, true);
      p.at(0.66, -0.78, 0.5, mirror(kit), 0.2);
    },
  },
  {
    style: 'curls',
    tell: (scene) => {
      const { p, kit } = scene;
      ladder({ ctx: p.ctx, p, kit }, 0.02, 0.3);
      person(scene, 0, 0.02, -0.3, REACH, { held: [null, (q) => {
        q.limb(kit.bone, [[-0.12, 0.08], [0.2, -0.12]], [0.03, 0.03], 0.03);
        for (const d of [-0.03, 0.03]) q.ball(kit.bone, 0.22, -0.13 + d, 0.035, 0.035, 0, 0.02);
      }] }, false, true);
      person(scene, 1, -0.4, 0.03, { ...REACH, hands: [[0.1, -0.56], [0.18, -0.58]] }, { held: [null, bowl(kit, kit.ice)] });
    },
  },
  {
    style: 'fringe',
    unsure: true,
    tell: (scene, coat) => {
      const { p, kit } = scene;
      person(scene, 0, 0.88, 0.03, { ...REACH, hands: [[0.12, -0.72], [0.24, -0.76]], mood: 'laugh' }, { held: [null, mirror(kit)] }, true, true);
      ladder({ ctx: p.ctx, p, kit }, 0.1, 0.36);
      person(scene, 1, 0.1, -0.36, { ...REACH, mood: 'open' }, { held: [null, (q) => {
        q.poly(kit.stone, [[-0.02, -0.03], [0.24, -0.14], [0.22, -0.02], [0.0, 0.05]], 0.03);
      }] });
      heap(scene, coat, 0.46, 0.3);
    },
  },
  {
    style: 'rollers',
    trunkUp: true,
    tell: (scene) => {
      const { p, kit } = scene;
      p.at(0.66, -0.78, 0.55, bowl(kit, kit.red), 0.1);
      person(scene, 0, -0.38, 0.03, { ...REACH, hands: [[0.16, -0.82], [0.24, -0.9]], mood: 'puff' }, {}, false, true);
      person(scene, 1, 0.14, 0.03, { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.16, -0.5], [0.18, -0.6]], feet: [[-0.07, 0], [0.08, 0]], face: 0 }, { held: [null, bowl(kit, kit.green)] });
    },
  },
  {
    style: 'tower',
    tell: (scene) => {
      const { p, kit } = scene;
      person(scene, 0, 0.02, -0.72, { ...REACH, hands: [[0.24, -0.72], [0.34, -0.8]] }, { held: [null, (q) => {
        for (let k = 0; k < 5; k++) q.ball(kit.red, ...polar(0.055, k * 1.257, 0.04, -0.04), 0.04, 0.04, 0, 0.015);
        q.disc(kit.gold, 0.04, -0.04, 0.035);
      }] }, false, true);
      ladder({ ctx: p.ctx, p, kit }, -0.4, 0.5);
      person(scene, 1, -0.4, -0.3, { ...REACH, hands: [[0.12, -0.8], [0.2, -0.7]] }, { held: [null, comb(kit)] });
    },
  },
  {
    style: 'waves',
    tell: (scene, coat) => {
      heap(scene, coat, 0.36, 0.36);
      person(scene, 0, 0.08, 0.04, { hip: [-0.04, -0.44], neck: [0.04, -0.74], hands: [[0.12, -0.58], [0.2, -0.46]], feet: [[-0.12, 0], [0.1, 0]], face: 1, mood: 'puff' }, { held: [null, broom(scene.kit)] }, false, true);
      person(scene, 1, -0.34, 0.03, REACH, { held: [null, comb(scene.kit)] });
    },
  },
];
const DYES = 4;

// scheme-mode: semantic — bg tints the cave, foregrounds dye coats, furs and tools
export const mammothHairSalon: PatternGenerator = {
  name: 'mammoth-hair-salon',
  displayName: 'Mammoth Hair Salon',
  description:
    'A hair salon in the ice age: mammoths have their long coats combed, plaited and curled with a bone, a hairdresser stands on a ladder, one gets a fringe and is not sure, a sabre-tooth cat has a mask of clay and a child sweeps up.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const mammothSize = getParam(options, paramDefs, 'mammothSize');
    const hairdos = getParam(options, paramDefs, 'hairdos');
    const salon = getParam(options, paramDefs, 'salon');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.43, 112) * mammothSize;
    const [slideX, slideY, firstAct, firstCoat, firstCave] = rolls(forkRand(rand), 5);
    const wearAt = forkPlaces(rand);
    const thingAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.015);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const base = brights[0];
    const hued = (hue: number, level: number) => (single ? toned(look, base, level) : near(look, hue, level));
    const coat = (hue: number, level: number): [string, string, string] => [hued(hue, level), hued(hue, level + 0.12), hued(hue, level - 0.12)];
    const kit: Kit = {
      look,
      ink: lerpColor(ink, base, 0.06),
      bone: lerpColor(pale, hued(45, 0.8), 0.16),
      coats: single ? [coat(0, 0.34), coat(0, 0.62), coat(0, 0.48), coat(0, 0.76)] : [coat(24, 0.46), coat(4, 0.5), coat(42, 0.62), coat(280, 0.48)],
      brights: brights.map((color, i) => toned(look, color, [0.62, 0.5, 0.7][i % 3])),
      wood: hued(30, 0.42),
      stone: lerpColor(ink, pale, 0.56),
      clay: hued(150, 0.68),
      green: hued(130, 0.5),
      red: hued(4, 0.56),
      gold: hued(44, 0.74),
      ice: lerpColor(pale, hued(205, 0.66), 0.45),
    };
    const caveHue = [215, 280, 165][Math.floor(firstCave * 3)];
    const rock = hued(caveHue, night ? 0.24 : 0.5);
    const snow = lerpColor(pale, hued(205, 0.7), night ? 0.5 : 0.2);
    const furs = single ? [0.9, 0.2, 0.6].map((level) => toned(look, base, level)) : [hued(44, 0.76), hued(16, 0.62), pale, hued(205, 0.56), hued(345, 0.7)];

    const [STEP, DOWN] = [1.24, 1.26];
    const offY = 0.5 + (slideY - 0.5) * 0.5;
    pen.flat(rock, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (let row = Math.floor((-halfY - offY) / DOWN); offY + row * DOWN - 1.4 < halfY; row++) {
      const floor = offY + row * DOWN;
      if (floor + 0.2 < -halfY) continue;
      const offX = (slideX * 9 + row * 0.43) * STEP;
      const [first, last] = [Math.floor((-halfX - offX) / STEP) - 1, Math.ceil((halfX - offX) / STEP) + 1];
      pen.flat(rock, -halfX - 0.1, floor - DOWN + 0.1, halfX * 2 + 0.2, DOWN);
      // Light falls in from the snow
      for (let i = first; i <= last; i++) {
        const own = rolls(thingAt(row, i, 0), 5);
        const x = offX + (i + 0.52) * STEP;
        const arch: (c: Ctx) => void = (c) => traceSmooth(c, [[x - 0.5, floor + 0.1], [x - 0.52, floor - 0.5], [x - 0.36, floor - 0.92 - own[0] * 0.08], [x, floor - 1.04], [x + 0.36, floor - 0.9 - own[1] * 0.08], [x + 0.52, floor - 0.5], [x + 0.5, floor + 0.1]]);
        pen.form(snow, arch, 0.03);
        pen.clip(arch, () => {
          pen.disc(lerpColor(snow, kit.gold, 0.3), x + 0.2, floor - 0.72, 0.13);
          for (const [dx, high, tone] of [[-0.32, 0.6, 0.3], [0.3, 0.46, 0.22], [-0.02, 0.36, 0.42]] as const) {
            const far = lerpColor(snow, hued(215, 0.5), tone + (night ? 0.2 : 0));
            pen.poly(far, [[x + dx - 0.42, floor], [x + dx - 0.08, floor - high - 0.1], [x + dx + 0.04, floor - high], [x + dx + 0.42, floor]], 0);
            pen.facet(pale, [x + dx - 0.08, floor - high - 0.1], [x + dx + 0.04, floor - high], [x + dx - 0.02, floor - high + 0.1], [x + dx - 0.12, floor - high + 0.02], [x + dx - 0.18, floor - high + 0.1]);
          }
          for (let k = 0; k < 14; k++) pen.disc(night ? pale : lerpColor(pale, '#ffffff', 0.7), x - 0.48 + ((k * 0.618 + own[2]) % 1) * 0.96, floor - 1 + ((k * 0.367 + own[3]) % 1) * 0.8, 0.009 + (k % 3) * 0.004);
        });
        // Paintings on the rock, icicles above
        pen.at(offX + i * STEP, floor - 0.86, 1, (p) => {
          const paint = light(look, rock, 0.35);
          if (own[4] < 0.5) {
            p.blob(paint, [[-0.09, 0.0], [-0.04, -0.07], [0.04, -0.06], [0.09, -0.08], [0.1, 0.0], [0.05, 0.03], [-0.06, 0.03]], 0);
            for (const lx of [-0.06, 0.04]) p.line(paint, 0.018, [lx, 0.02], [lx, 0.08]);
            p.arc(paint, 0.014, 0.11, 0.0, 0.05, 0, 1.6);
          } else {
            for (const s of [-1, 1]) p.line(paint, 0.016, [0, 0.02], [s * 0.04, 0.09]);
            p.line(paint, 0.018, [0, -0.05], [0, 0.02]);
            p.line(paint, 0.014, [-0.06, -0.05], [0, -0.02], [0.07, -0.08]);
            p.disc(paint, 0, -0.08, 0.022);
          }
        });
        for (let k = 0; k < 6; k++) {
          const [ix, long] = [offX + (i + (k + 0.3) / 6) * STEP, 0.07 + ((k * 0.37 + own[2]) % 1) * 0.15];
          pen.poly(kit.ice, [[ix - 0.035, floor - DOWN + 0.12], [ix + 0.035, floor - DOWN + 0.12], [ix + 0.004, floor - DOWN + 0.14 + long]], 0.012);
        }
      }
      // Floor
      const ground = hued(caveHue, night ? 0.34 : 0.66);
      pen.form(ground, (c) => {
        c.moveTo(-halfX - 0.3, floor + 0.4);
        for (let i = Math.floor((-halfX - offX) / 0.4) - 1; offX + i * 0.4 < halfX + 0.5; i++) c.lineTo(offX + i * 0.4, floor - 0.09 + wrap(i * 3, 4) * 0.014);
        c.lineTo(halfX + 0.3, floor + 0.4);
        c.closePath();
      });
      pen.flat(deep(look, rock, 0.3), -halfX - 0.1, floor + 0.1, halfX * 2 + 0.2, 0.06);

      const seen: { act: Act; scene: Scene; x: number; n: number; plain: boolean; small: boolean; tone: readonly [string, string, string]; own: number[] }[] = [];
      for (let i = first; i <= last; i++) {
        const own = rolls(thingAt(row, i, 1), 6);
        const x = offX + i * STEP;
        if (Math.abs(x) > halfX + 1) continue;
        const n = i + row * 4 + Math.floor(firstAct * 28);
        const wears = [0, 1].map((k) => {
          const wear = wearOf(look, wearAt(row, i, k), snow, furs);
          return { ...wear, legs: 'skirt' as const, low: wear.top, cloth: 2 + wrap(n + k, 3), sleeve: 0, hat: 'none' as const, shoe: kit.wood, child: k === 0 && wrap(n, ACTS.length) === 6 };
        });
        const tone = kit.coats[wrap(n * 3 + row + Math.floor(firstCoat * DYES), DYES)];
        seen.push({ act: ACTS[wrap(n, ACTS.length)], scene: { p: pen, kit, wears, shown: [own[0] < salon, own[1] < salon] }, x, n, plain: own[2] > hairdos, small: own[3] < 0.5, tone, own });
      }
      for (const { act, scene, x, n, plain, small, tone, own } of seen) pen.at(x, floor, 1, (p) => {
        mammoth(p, kit, plain ? 'plain' : act.style, tone, n, !plain && act.unsure === true, act.trunkUp === true);
        act.tell({ ...scene, p }, tone);
        // Between two mammoths
        if (own[4] < salon && wrap(n, 3) === 1) p.at(-0.62, 0.075, 0.92, (q) => sabre({ ...scene, p: q }, 0));
        else if (own[4] < salon) p.at(-0.62, 0.06, 1, (q) => {
          q.ball(kit.clay, 0, -0.06, 0.1, 0.075);
          q.ball(small ? kit.ice : kit.gold, 0, -0.1, 0.09, 0.03);
          q.limb(kit.bone, [[0.03, -0.1], [0.08, -0.24]], [0.012, 0.016], 0.012);
          q.at(0.16, -0.02, 0.4, comb(kit), 1.4);
        });
      });
    }
    ctx.restore();
  },
};
