import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boatSize', label: 'Boat Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'towelPatterns', label: 'Towel Patterns', min: 2, max: 14, step: 1, defaultValue: 14 },
  { type: 'slider', key: 'kitchenSea', label: 'Kitchen in the Sea', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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

/** The far half of a figure that is only a few pixels tall needs no fingers. */
function drawTinyPerson(pen: Pen, wear: Wear, { hip, neck, hands, feet }: Pose) {
  const { skin, top, low, hair, hat, hatColor, shoe } = wear;
  for (const foot of feet) pen.line(wear.legs === 'bare' ? skin : low, 0.1, hip, foot);
  for (const foot of feet) pen.disc(shoe, foot[0], foot[1], 0.06, 0.04);
  for (const hand of hands) pen.line(top, 0.075, [neck[0], neck[1] + 0.06], hand);
  pen.line(top, 0.17, [neck[0], neck[1] + 0.08], hip);
  const [x, y] = [neck[0] + (neck[0] - hip[0]) * 0.3, neck[1] - 0.12];
  pen.disc(hair, x, y - 0.02, 0.125);
  pen.disc(skin, x, y + 0.02, 0.1);
  if (hat !== 'none') pen.flat(hatColor, x - 0.13, y - 0.13, 0.26, 0.09, 0.04);
}

const POSES = {
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.98], [0.2, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  walk: { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[-0.18, -0.5], [0.2, -0.52]], feet: [[-0.16, -0.02], [0.15, 0]] },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.3, -0.84]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  up: { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.06, -1.09], [0.2, -1.05]], feet: [[-0.09, 0], [0.09, 0]], nod: -0.25 },
  hold: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[0.23, -0.6], [0.24, -0.56]], feet: [[-0.09, 0], [0.09, 0]], arms: [-1, -1] },
  push: { hip: [-0.08, -0.45], neck: [0.09, -0.74], hands: [[0.33, -0.6], [0.35, -0.55]], feet: [[-0.3, 0], [0.02, 0]], arms: [-1, -1] },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.2, -0.98], [0.21, -0.8]], feet: [[0.1, -0.14], [0.02, 0]] },
  /** The seat is at y = 0 */
  sit: { hip: [0, -0.06], neck: [-0.02, -0.38], hands: [[0.2, -0.16], [0.21, -0.12]], feet: [[0.24, 0.36], [0.27, 0.38]], arms: [-1, -1] },
  /** Sits on the ground with the legs stretched out */
  ground: { hip: [0, -0.07], neck: [-0.06, -0.39], hands: [[0.16, -0.2], [0.18, -0.15]], feet: [[0.42, -0.03], [0.44, 0]], arms: [-1, -1] },
  kneel: { hip: [-0.06, -0.24], neck: [0.08, -0.54], hands: [[0.3, -0.24], [0.33, -0.2]], feet: [[-0.2, -0.02], [0.14, 0]], arms: [-1, -1], nod: 0.25 },
  crouch: { hip: [-0.1, -0.16], neck: [0.08, -0.44], hands: [[0.28, -0.12], [0.32, -0.1]], feet: [[-0.04, 0], [0.06, 0]], arms: [-1, -1], nod: 0.3 },
} satisfies Record<string, Pose>;

const person = (pen: Pen, x: number, y: number, size: number, wear: Wear, pose: Pose, mirror = false, extra?: Extras, turn = 0) =>
  pen.at(x, y, size, (p) => (p.pixel < 17 ? drawTinyPerson(p, wear, pose) : drawPerson(p, wear, pose, extra)), turn, mirror, 0.045);

/** The drawing plane of a pattern: the middle of the canvas is its origin. */
function stage(ctx: Ctx, options: PatternOptions, look: Look, share: number, smallest: number, granularity: number, rim: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

// ── Tea towels. Stripes in both directions; where they cross, the colour gets deeper. ─────────

/** Place across the towel, width, colour */
type Stripe = readonly [number, number, 0 | 1 | 2];
const evenly = (count: number, fill: number, tone: 0 | 1 | 2 = 0): Stripe[] => Array.from({ length: count }, (_, i) => [(i + 0.5) / count, fill / count, tone]);
const TOWELS: readonly { down: readonly Stripe[]; along: readonly Stripe[] }[] = [
  { down: evenly(5, 0.5), along: evenly(5, 0.5) },
  { down: [[0.12, 0.05, 0], [0.2, 0.03, 0], [0.8, 0.03, 0], [0.88, 0.05, 0]], along: [[0.12, 0.05, 0], [0.2, 0.03, 0], [0.8, 0.03, 0], [0.88, 0.05, 0]] },
  { down: evenly(6, 0.5), along: [] },
  { down: evenly(3, 0.62), along: evenly(3, 0.62, 1) },
  { down: [[0.25, 0.16, 0], [0.75, 0.16, 0], [0.5, 0.04, 1]], along: [[0.25, 0.16, 0], [0.75, 0.16, 0], [0.5, 0.04, 1]] },
  { down: [], along: evenly(5, 0.5) },
  { down: evenly(4, 0.14), along: evenly(4, 0.14) },
  { down: [[0.5, 0.36, 0], [0.2, 0.05, 1], [0.8, 0.05, 1]], along: [[0.5, 0.05, 1]] },
  { down: evenly(8, 0.45), along: evenly(8, 0.45) },
  { down: [[0.1, 0.1, 0], [0.9, 0.1, 0]], along: [[0.12, 0.12, 0], [0.88, 0.12, 0], [0.5, 0.3, 1]] },
  { down: [...evenly(3, 0.5), ...evenly(9, 0.18, 1)], along: evenly(3, 0.5) },
  { down: [[0.18, 0.2, 0], [0.5, 0.2, 1], [0.82, 0.2, 2]], along: [] },
  { down: evenly(4, 0.3), along: [...evenly(4, 0.3, 1), ...evenly(12, 0.12, 2)] },
  { down: [[0.5, 0.12, 1]], along: [[0.24, 0.1, 0], [0.4, 0.06, 0], [0.6, 0.06, 0], [0.76, 0.1, 0]] },
];

/** Maps a place on the cloth (0 to 1 both ways) into the wind. */
type Cloth = (u: number, v: number) => Dot;
const squareSail = (top: number, foot: number, high: number, low: number, belly: number): Cloth => (u, v) => {
  const wide = mix(top, foot, v);
  return [(u - 0.5) * wide + belly * Math.sin(v * Math.PI * 0.86) * (0.5 + u * 0.7), mix(high, low, v) + Math.sin(u * Math.PI) * 0.05 * (v * 1.4 - 0.4) + u * 0.03];
};
/** A triangle: the mast on the left, the point on the right */
const cornerSail = (reach: number, high: number, low: number, belly: number): Cloth => (u, v) => [u * reach * v + belly * Math.sin(v * Math.PI) * Math.sin(u * Math.PI * 0.75) + 0.02, mix(high, low, v) + u * v * 0.05 + Math.sin(u * Math.PI) * v * 0.04];

function drawTowel(pen: Pen, at: Cloth, kind: number, colors: readonly [string, string, string], ground: string, fringe: boolean) {
  const { ctx, look, pixel } = pen;
  const n = pixel > 60 ? 10 : 6;
  const steps = Array.from({ length: n + 1 }, (_, i) => i / n);
  const strip = (c: Ctx, a: number, b: number, vertical: boolean) => {
    steps.forEach((t, i) => (i ? c.lineTo(...at(vertical ? a : t, vertical ? t : a)) : c.moveTo(...at(vertical ? a : t, vertical ? t : a))));
    for (const t of [...steps].reverse()) c.lineTo(...at(vertical ? b : t, vertical ? t : b));
    c.closePath();
  };
  if (fringe && pixel > 40) for (let i = 0; i <= 16; i++) {
    const [x, y] = at(i / 16, 1);
    pen.line(colors[0], 0.014, [x, y], [x + 0.01, y + 0.045]);
  }
  pen.form(ground, (c) => {
    for (const t of steps) c.lineTo(...at(t, 0));
    for (const t of steps) c.lineTo(...at(1, t));
    for (const t of [...steps].reverse()) c.lineTo(...at(t, 1));
    for (const t of [...steps].reverse()) c.lineTo(...at(0, t));
    c.closePath();
  });
  const { down, along } = TOWELS[kind];
  for (const [list, vertical] of [[down, true], [along, false]] as const) for (const [place, wide, tone] of list) {
    ctx.fillStyle = withAlpha(colors[tone], down.length > 0 && along.length > 0 ? 0.62 : 0.92);
    ctx.beginPath();
    strip(ctx, Math.max(0, place - wide / 2), Math.min(1, place + wide / 2), vertical);
    ctx.fill();
  }
  // The side away from the light, and two folds
  ctx.fillStyle = withAlpha(look.ink, 0.13);
  ctx.beginPath();
  strip(ctx, 0.72, 1, true);
  ctx.fill();
  if (pixel > 50) for (const u of [0.3, 0.55]) pen.stroke(withAlpha(look.ink, 0.16), 0.012, (c) => steps.forEach((t) => c.lineTo(...at(u + Math.sin(t * 3) * 0.02, t))));
}

// ── The sea and what floats in it. A boat is about one unit high. ─────────

interface Sea {
  pen: Pen;
  look: Look;
  brights: string[];
  steel: string;
  china: string;
  line: string;
  wear: (k: number) => Wear;
  foam: string;
  towel: (k: number) => readonly [number, readonly [string, string, string]];
}

function bubbles({ pen, foam, look }: Sea, spots: readonly (readonly [number, number, number])[]) {
  for (const [x, y, r] of spots) {
    pen.ball(foam, x, y, r, r, 0, 0.012);
    if (r * pen.pixel > 5) pen.arc(near(look, 205, 0.7), 0.012, x, y, r * 0.62, -2.6, -1.5);
  }
}

function crew(sea: Sea, x: number, y: number, k: number, pose: Pose, mirror = false, held?: (pen: Pen) => void) {
  const wear = sea.wear(k);
  wear.hat = pick(['cap', 'none', 'straw', 'bobble'] as const, (k * 0.37) % 1);
  person(sea.pen, x, y, 0.36, wear, pose, mirror, held ? { held: [null, held] } : undefined);
}

/** Hulls: 0 a yacht, 1 a soup bowl, 2 a casserole, 3 a cutting board with a cup */
function hull({ pen, look, brights, china, steel }: Sea, kind: number, tone: string) {
  const trim = distinct(tone, [look.pale, ...brights, look.ink], 90);
  if (kind === 0) {
    const shape = (c: Ctx) => {
      c.moveTo(-0.46, -0.16);
      c.quadraticCurveTo(0.1, -0.1, 0.62, -0.22);
      c.quadraticCurveTo(0.46, 0.12, 0.26, 0.14);
      c.lineTo(-0.3, 0.14);
      c.quadraticCurveTo(-0.44, 0.06, -0.46, -0.16);
    };
    pen.form(tone, shape);
    pen.clip(shape, () => {
      pen.stroke(trim, 0.05, (c) => {
        c.moveTo(-0.5, -0.03);
        c.quadraticCurveTo(0.1, 0.02, 0.62, -0.1);
      });
    });
    return;
  }
  if (kind === 1) {
    const shape = (c: Ctx) => {
      c.moveTo(-0.46, -0.17);
      c.lineTo(0.46, -0.17);
      c.bezierCurveTo(0.42, 0.1, 0.24, 0.18, 0, 0.18);
      c.bezierCurveTo(-0.24, 0.18, -0.42, 0.1, -0.46, -0.17);
    };
    pen.form(china, shape);
    pen.clip(shape, () => {
      for (let i = 0; i < 8; i++) pen.disc(tone, -0.42 + i * 0.12, -0.03, 0.04);
      pen.line(tone, 0.025, [-0.5, -0.13], [0.5, -0.13]);
    });
    return;
  }
  if (kind === 2) {
    for (const s of [-1, 1]) pen.box(deep(look, tone, 0.35), s * 0.5 - 0.09, -0.12, 0.18, 0.07, 0.03);
    pen.box(tone, -0.44, -0.18, 0.88, 0.36, [0.02, 0.02, 0.1, 0.1]);
    pen.box(light(look, tone, 0.3), -0.47, -0.2, 0.94, 0.06, 0.03);
    return;
  }
  pen.box(near(look, 32, 0.6), -0.5, -0.08, 1.06, 0.13, 0.04);
  for (const y of [-0.04, 0]) pen.line(deep(look, near(look, 32, 0.6), 0.25), 0.01, [-0.44, y], [0.4, y]);
  pen.disc(steel, 0.48, -0.015, 0.03);
}

function boat(sea: Sea, roll: readonly number[], apron: boolean) {
  const { pen, look, brights, line } = sea;
  const kind = Math.floor(roll[0] * 4);
  const tone = brights[Math.floor(roll[1] * brights.length)];
  const wood = near(look, 30, 0.46);
  const [cloth, colors] = sea.towel(0);
  const heel = -0.05 + roll[2] * 0.12;
  pen.at(0, 0, 1, (p) => {
    const own = { ...sea, pen: p };
    const two = roll[5] < 0.42 && !apron;
    // The mast is a wooden spoon
    p.limb(wood, [[-0.02, 0], [0, -1.12]], [0.026, 0.02]);
    p.ball(wood, 0, -1.19, 0.055, 0.075);
    if (apron) {
      const [, own2] = sea.towel(1);
      const at = squareSail(0.42, 0.72, -1.02, -0.36, 0.16);
      for (const s of [-1, 1]) p.curve(own2[0], 0.03, [[s * 0.2 + 0.06, -1], [s * 0.28 + 0.04, -1.1], [0, -1.16]]);
      drawTowel(p, at, 2, own2, look.pale, false);
      p.at(0.17, -0.55, 1, (pocket) => {
        pocket.box(own2[1], -0.13, -0.1, 0.26, 0.2, [0, 0, 0.05, 0.05]);
        pocket.limb(sea.steel, [[0.02, -0.1], [0.05, -0.2]], [0.012, 0.012]);
        pocket.ball(sea.steel, 0.06, -0.23, 0.03, 0.045);
      }, 0.05);
      for (const s of [0, 1]) p.curve(own2[0], 0.026, [at(s, 0.42), [at(s, 0.42)[0] + (s ? 0.12 : -0.12), at(s, 0.42)[1] - 0.02], [at(s, 0.42)[0] + (s ? 0.22 : -0.2), at(s, 0.42)[1] + 0.08]]);
    } else if (two) {
      drawTowel(p, cornerSail(0.56, -1.08, -0.34, 0.07), cloth, colors, look.pale, false);
      p.at(-0.03, 0, 1, (left) => drawTowel(left, cornerSail(0.4, -0.98, -0.36, 0.05), wrap(cloth + 5, TOWELS.length), [colors[1], colors[0], colors[2]], look.pale, false), 0, true);
      p.limb(wood, [[-0.02, -0.32], [0.6, -0.27]], [0.018, 0.014]);
    } else {
      p.limb(wood, [[-0.44, -1.03], [0.44, -1.0]], [0.02, 0.02]);
      drawTowel(p, squareSail(0.78, 0.84, -1.01, -0.38, 0.15), cloth, colors, look.pale, true);
      for (const x of [-0.36, -0.12, 0.12, 0.36]) p.box(brights[Math.floor(roll[6] * 7) % brights.length], x - 0.018, -1.07, 0.036, 0.1, 0.01, 0.012);
      for (const s of [-1, 1]) p.line(line, 0.009, [s * 0.4 + 0.02, -0.38], [s * 0.4, -0.12]);
    }
    p.limb(distinct(tone, [brights[0], look.pale], 60), [[0.02, -1.24], [0.15, -1.22], [0.27, -1.27]], [0.045, 0.03, 0.005]);
    crew(own, -0.27, 0.05, 0, roll[3] < 0.5 ? POSES.wave : POSES.hold);
    crew(own, 0.1, 0.05, 2, roll[3] < 0.5 ? POSES.hold : POSES.up);
    crew(own, 0.36, 0.05, 1, roll[4] < 0.4 ? POSES.point : roll[4] < 0.7 ? POSES.up : POSES.wave);
    hull(own, kind, tone);
  }, heel);
}

const KITCHEN: readonly ((sea: Sea) => void)[] = [
  (sea) => { // A plate is an island
    const { pen, look, brights, china } = sea;
    const green = near(look, 130, 0.44);
    pen.ball(china, 0, 0, 0.62, 0.17);
    pen.stroke(brights[0], 0.03, (c) => c.ellipse(0, -0.005, 0.54, 0.135, 0, 0, TAU));
    pen.ball(light(look, near(look, 45, 0.8), 0.3), 0.02, -0.05, 0.34, 0.1);
    pen.limb(near(look, 60, 0.6), [[0.12, -0.06], [0.17, -0.4], [0.1, -0.74]], [0.045, 0.035, 0.03]);
    for (const [x, y] of [[-0.28, -0.72], [-0.2, -0.98], [0.1, -1.06], [0.4, -0.94], [0.44, -0.68]]) {
      pen.limb(green, [[0.1, -0.76], [(0.1 + x) / 2, (y - 0.82) / 2 - 0.05], [x, y]], [0.04, 0.09, 0.02]);
      for (const s of [-1, 1]) pen.ball(green, x + s * 0.05, y + 0.02, 0.055);
    }
    crew(sea, -0.12, -0.05, 0, POSES.wave);
  },
  (sea) => { // A storm comes from the tap
    const { pen, look, steel } = sea;
    const cloud = lerpColor(look.ink, look.pale, 0.5);
    for (const [x, tall] of [[0.14, 0.55], [0.26, 0.62], [0.38, 0.5]]) for (let i = 0; i < 4; i++) pen.limb(near(look, 205, 0.7), [[x, -0.62 + i * tall * 0.27], [x - 0.02, -0.55 + i * tall * 0.27]], [0.008, 0.026], 0.01);
    pen.limb(steel, [[-0.36, 0.1], [-0.36, -0.86], [-0.1, -1.18], [0.24, -1.1], [0.27, -0.9]], [0.075, 0.07, 0.065, 0.065, 0.075]);
    pen.box(steel, -0.52, -0.02, 0.32, 0.16, 0.03);
    pen.limb(near(look, 4, 0.48), [[-0.54, -0.98], [-0.2, -0.92]], [0.035, 0.035]);
    pen.ball(light(look, steel, 0.3), -0.37, -0.94, 0.06);
    for (const [x, y, r] of [[0.04, -0.75, 0.13], [0.48, -0.74, 0.12], [0.18, -0.82, 0.16], [0.34, -0.84, 0.15]]) pen.ball(cloud, x, y, r);
    pen.flat(cloud, 0.02, -0.79, 0.48, 0.14, 0.06);
    pen.poly(near(look, 48, 0.82), [[0.06, -0.62], [0.17, -0.62], [0.12, -0.44], [0.2, -0.44], [0.03, -0.18], [0.07, -0.37], [0, -0.37]]);
  },
  (sea) => { // A sponge has run aground
    const { pen, look } = sea;
    const sponge = near(look, 48, 0.76);
    pen.at(0.02, 0.02, 1, (p) => {
      p.box(near(look, 140, 0.44), -0.5, -0.4, 1, 0.13, [0.06, 0.06, 0, 0]);
      p.box(sponge, -0.5, -0.29, 1, 0.42, [0, 0, 0.07, 0.07]);
      for (const [x, y, r] of [[-0.36, -0.14, 0.05], [-0.2, 0.0, 0.035], [-0.06, -0.17, 0.045], [0.12, -0.03, 0.055], [0.28, -0.18, 0.035], [0.38, 0, 0.05], [-0.4, 0.05, 0.03]]) p.ball(deep(look, sponge, 0.3), x, y, r, r * 0.8, 0, 0.01);
    }, -0.13);
    crew(sea, -0.18, -0.36, 0, { ...POSES.stand, hands: [[-0.17, -0.76], [0.17, -0.76]], mood: 'open' });
    crew(sea, 0.24, -0.44, 1, POSES.point);
  },
  (sea) => { // A fork is the mast of the harbour
    const { pen, look, steel, brights } = sea;
    pen.limb(steel, [[0, 0.1], [0, -0.7]], [0.045, 0.03]);
    pen.form(steel, (c) => {
      c.moveTo(-0.13, -1.3);
      for (const x of [-0.13, -0.045, 0.04, 0.125]) {
        c.lineTo(x, -1.3);
        c.quadraticCurveTo(x + 0.018, -1.34, x + 0.036, -1.3);
        if (x < 0.12) {
          c.lineTo(x + 0.036, -1.0);
          c.lineTo(x + 0.085, -1.0);
        }
      }
      c.lineTo(0.161, -0.9);
      c.quadraticCurveTo(0.15, -0.72, 0.03, -0.68);
      c.lineTo(-0.02, -0.68);
      c.quadraticCurveTo(-0.13, -0.72, -0.13, -0.9);
      c.closePath();
    });
    // Cups are the quay
    [[-0.4, 0], [0.4, 1], [0.38, 2]].forEach(([x, k]) => pen.at(x, k === 2 ? -0.26 : 0.03, 1, (cup) => {
      cup.stroke(look.ink, 0.07, (c) => c.ellipse(0.2, -0.13, 0.08, 0.08, 0, 0, TAU));
      cup.stroke(sea.china, 0.04, (c) => c.ellipse(0.2, -0.13, 0.08, 0.08, 0, 0, TAU));
      cup.form(sea.china, (c) => {
        c.moveTo(-0.19, -0.26);
        c.lineTo(0.19, -0.26);
        c.quadraticCurveTo(0.18, 0.02, 0.08, 0.03);
        c.lineTo(-0.08, 0.03);
        c.quadraticCurveTo(-0.18, 0.02, -0.19, -0.26);
      });
      cup.line(brights[k % brights.length], 0.045, [-0.17, -0.17], [0.17, -0.17]);
    }));
    [0, 1, 2, 3, 4].forEach((i) => {
      const [x, y] = [mix(-0.02, -0.42, i / 4), mix(-0.72, -0.3, i / 4) + Math.sin((i / 4) * Math.PI) * 0.06];
      pen.poly(brights[i % brights.length], [[x - 0.045, y], [x + 0.045, y - 0.02], [x, y + 0.11]], 0.012);
    });
    crew(sea, -0.4, -0.2, 0, POSES.wave);
  },
  (sea) => { // The gravy boat is not allowed to take part
    const { pen, look, brights, china } = sea;
    const gravy = near(look, 24, 0.36);
    crew(sea, 0.02, 0.0, 0, { ...POSES.stand, mood: 'puff', nod: 0.1 });
    pen.stroke(deep(look, china, 0.72), 0.1, (c) => c.ellipse(-0.42, -0.2, 0.15, 0.13, 0, 0.6, TAU - 0.9));
    pen.stroke(china, 0.055, (c) => c.ellipse(-0.42, -0.2, 0.15, 0.13, 0, 0.6, TAU - 0.9));
    pen.form(china, (c) => {
      c.moveTo(-0.38, -0.26);
      c.quadraticCurveTo(0.1, -0.2, 0.36, -0.28);
      c.quadraticCurveTo(0.52, -0.38, 0.66, -0.4);
      c.quadraticCurveTo(0.56, -0.12, 0.3, 0.06);
      c.quadraticCurveTo(0.2, 0.16, -0.1, 0.16);
      c.quadraticCurveTo(-0.36, 0.1, -0.38, -0.26);
    });
    pen.limb(gravy, [[-0.3, -0.225], [0.05, -0.2], [0.4, -0.27]], [0.02, 0.03, 0.02], 0);
    pen.limb(gravy, [[0.6, -0.36], [0.62, -0.22]], [0.02, 0.035], 0.01);
    pen.line(brights[0], 0.03, [-0.32, -0.08], [0.42, -0.1]);
    // A crossed out sail on a buoy
    pen.limb(near(look, 4, 0.48), [[0.86, 0.1], [0.86, -0.02]], [0.12, 0.05]);
    pen.line(look.ink, 0.025, [0.86, -0.05], [0.86, -0.4]);
    pen.ball(near(look, 4, 0.48), 0.86, -0.56, 0.18);
    pen.disc(look.pale, 0.86, -0.56, 0.13);
    pen.poly(look.ink, [[0.84, -0.65], [0.94, -0.53], [0.84, -0.53]], 0);
    pen.line(near(look, 4, 0.48), 0.04, [0.76, -0.66], [0.96, -0.46]);
  },
  (sea) => { // The coast is a pan, and a spoon the landing stage
    const { pen, look, steel, brights } = sea;
    const iron = lerpColor(look.ink, look.pale, 0.22);
    pen.limb(iron, [[0.3, -0.12], [0.98, -0.26]], [0.05, 0.05]);
    pen.box(iron, -0.55, -0.24, 0.95, 0.36, [0.02, 0.02, 0.12, 0.12]);
    pen.ball(light(look, iron, 0.2), -0.075, -0.24, 0.5, 0.075);
    pen.ball(look.pale, -0.2, -0.27, 0.25, 0.06);
    pen.ball(near(look, 46, 0.76), -0.18, -0.3, 0.1, 0.06);
    crew(sea, 0.2, -0.22, 0, POSES.wave);
    pen.limb(steel, [[-0.42, -0.3], [-0.5, -0.86]], [0.02, 0.028]);
    pen.ball(steel, -0.52, -1, 0.1, 0.15, -0.12);
    pen.poly(brights[1 % brights.length], [[-0.46, -0.76], [-0.2, -0.7], [-0.45, -0.6]]);
  },
];

// scheme-mode: semantic — bg tints the sea, foregrounds for towels, hulls and clothes
export const teaTowelYachtRace: PatternGenerator = {
  name: 'tea-towel-yacht-race',
  displayName: 'Tea Towel Yacht Race',
  description:
    'Yachts with checked and striped tea towels as sails race across the dishwater: a plate is an island, a storm comes from the tap, a sponge has run aground, one crew has hoisted an apron, and the gravy boat may not take part.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boatSize = getParam(options, paramDefs, 'boatSize');
    const towels = Math.round(getParam(options, paramDefs, 'towelPatterns'));
    const kitchen = getParam(options, paramDefs, 'kitchenSea');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const [slideX, slideY, firstTowel, firstThing] = rolls(forkRand(rand), 4);
    const boatAt = forkPlaces(rand);
    const crewAt = forkPlaces(rand);
    const foamAt = forkPlaces(rand);

    ctx.save();
    const { pen, halfX, halfY } = stage(ctx, options, look, 0.295, 44, getParam(options, paramDefs, 'granularity'), 0.02);
    const colors = brights.map((color) => toned(look, color, single ? (night ? 0.45 : 0.3) : night ? 0.52 : 0.44));
    const blue = single ? lerpColor(bg, night ? pale : ink, night ? 0.2 : 0.3) : near(look, 212, night ? 0.26 : 0.62);
    const water = [blue, light(look, blue, night ? 0.1 : 0.24), deep(look, blue, night ? 0.2 : 0.14)];
    const foam = night ? lerpColor(pale, blue, 0.16) : lerpColor(pale, blue, 0.05);
    const line = lerpColor(ink, blue, 0.1);
    const [across, down] = [1.45, 1.04];
    const [ox, oy] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    pen.flat(water[1], -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);

    for (let row = Math.floor((-halfY - oy) / down) - 1; row * down + oy < halfY + 1.5; row++) {
      const y = oy + row * down;
      const shift = ox + (wrap(row, 2) ? across / 2 : 0) + (wrap(row * 5, 7) / 7 - 0.5) * 0.24;
      for (let col = Math.floor((-halfX - shift) / across) - 1; col * across + shift < halfX + 1; col++) {
        const x = shift + col * across;
        const roll = rolls(boatAt(row, col), 12);
        const serial = col + row * 2;
        const thing = wrap(serial, 3) === 0 && roll[7] < kitchen;
        const tint = Math.floor(roll[8] * colors.length);
        pen.at(x + (roll[9] - 0.5) * 0.12, y, 1, (p) => {
          const sea: Sea = {
            pen: p,
            look,
            brights: colors,
            steel: lerpColor(ink, pale, 0.68),
            china: lerpColor(pale, blue, 0.08),
            line,
            foam,
            wear: (k) => wearOf(look, crewAt(row, col, k), water[1], colors),
            towel: (k) => {
              const main = colors[wrap(tint + k, colors.length)];
              return [wrap(serial * 5 + Math.floor(firstTowel * 14), 14) % towels, [main, distinct(main, [colors[wrap(tint + 1 + k, colors.length)], ink], 60), colors[wrap(tint + 2 + k, colors.length)]]];
            },
          };
          if (thing) p.at(0, 0, 0.94, (q) => KITCHEN[wrap(Math.floor(serial / 3) + row + Math.floor(firstThing * KITCHEN.length), KITCHEN.length)]({ ...sea, pen: q }), 0, roll[10] < 0.4);
          else p.at(0, 0, boatSize * (0.96 + roll[10] * 0.12), (q) => boat({ ...sea, pen: q }, roll, wrap(serial, 7) === 2), 0, wrap(row, 4) === 3);
        });
      }
      // The wave in front of the row, with a crest of foam
      const wave = 0.355;
      const start = Math.floor((-halfX - shift) / wave) - 1;
      const crest = (i: number) => shift + i * wave;
      const tone = water[wrap(row, 3)];
      pen.form(tone, (c) => {
        c.moveTo(crest(start), y + down + 0.4);
        c.lineTo(crest(start), y + 0.05);
        for (let i = start; crest(i) < halfX + wave; i++) c.quadraticCurveTo(crest(i + 0.5), y + 0.25, crest(i + 1), y + 0.05);
        c.lineTo(halfX + 2, y + down + 0.4);
        c.closePath();
      }, 0.05, foam);
      for (let i = start; crest(i) < halfX + wave; i++) {
        const [a, b, d, e] = rolls(foamAt(row, i), 4);
        const x = crest(i);
        pen.stroke(withAlpha(foam, 0.55), 0.018, (c) => {
          c.moveTo(x + 0.03, y + 0.24 + a * 0.1);
          c.quadraticCurveTo(x + wave * 0.5, y + 0.4 + a * 0.1, x + wave * 0.94, y + 0.24 + a * 0.1);
        });
        bubbles({ pen, foam, look } as Sea, [[x - 0.07, y + 0.08, 0.04 + b * 0.02], [x + 0.06, y + 0.09, 0.035 + d * 0.025], [x, y + 0.05, 0.055 + e * 0.02]]);
        if (e < 0.3) bubbles({ pen, foam, look } as Sea, [[x + 0.15 + a * 0.05, y - 0.02 - b * 0.12, 0.028 + d * 0.02]]);
      }
    }
    ctx.restore();
  },
};
