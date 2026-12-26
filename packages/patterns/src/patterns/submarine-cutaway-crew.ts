import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'submarineSize', label: 'Submarine Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'rooms', label: 'Rooms', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'deepSea', label: 'Deep Sea', min: 0.15, max: 1, step: 0.05, defaultValue: 0.75 },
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

function drawCat(pen: Pen, fur: string, dark: string, pose: 'sit' | 'sleep' | 'walk' | 'reach') {
  const { look } = pen;
  const head = (x: number, y: number, shut = false) => pen.at(x, y, 0.24, (h) => {
    h.poly(fur, [[-0.95, -0.2], [-0.85, -1.35], [-0.2, -0.85], [0.2, -0.85], [0.85, -1.35], [0.95, -0.2]]);
    h.ball(fur, 0, 0, 1.02, 0.86);
    h.facet(fur, [-0.8, -0.2], [-0.7, -0.95], [0.7, -0.95], [0.8, -0.2]);
    if (shut) for (const side of [-1, 1]) h.arc(dark, 0.12, side * 0.42, -0.08, 0.2, 0.2, Math.PI - 0.2);
    else for (const side of [-1, 1]) h.disc(dark, side * 0.42, -0.02, 0.13, 0.2);
    h.facet(near(look, 350, 0.6), [-0.13, 0.22], [0.13, 0.22], [0, 0.38]);
    if (h.pixel > 16) for (const side of [-1, 1]) for (const dy of [0.22, 0.42]) h.line(dark, 0.05, [side * 0.55, dy], [side * 1.25, dy + (dy - 0.32) * 0.8]);
  }, 0, false, 0.1);
  if (pose === 'sleep') {
    pen.ball(fur, 0, -0.24, 0.52, 0.25);
    for (const x of [-0.14, 0.04, 0.22]) pen.curve(dark, 0.04, [[x, -0.47 + Math.abs(x) * 0.05], [x + 0.05, -0.38], [x + 0.03, -0.3]]);
    pen.limb(fur, [[-0.42, -0.14], [-0.4, -0.03], [0.05, -0.02], [0.26, -0.05]], [0.06, 0.07, 0.065, 0.05]);
    head(0.4, -0.24, true);
  } else if (pose === 'sit') {
    pen.limb(fur, [[-0.24, -0.08], [-0.5, -0.06], [-0.56, -0.3], [-0.46, -0.42]], [0.06, 0.06, 0.055, 0.04]);
    pen.form(fur, (c) => {
      c.moveTo(-0.3, 0);
      c.bezierCurveTo(-0.46, -0.4, -0.12, -0.5, -0.04, -0.78);
      c.lineTo(0.22, -0.78);
      c.quadraticCurveTo(0.3, -0.4, 0.26, 0);
      c.closePath();
    });
    pen.line(dark, 0.02, [0.12, 0], [0.12, -0.26]);
    head(0.1, -0.88);
  } else if (pose === 'walk') {
    pen.limb(fur, [[-0.4, -0.42], [-0.62, -0.56], [-0.6, -0.86], [-0.48, -0.94]], [0.05, 0.05, 0.05, 0.035]);
    for (const [x, to] of [[-0.3, -0.38], [0.22, 0.32]]) pen.limb(deep(look, fur, 0.2), [[x, -0.34], [to, 0]], [0.07, 0.05]);
    pen.blob(fur, [[-0.42, -0.5], [0, -0.52], [0.36, -0.56], [0.36, -0.3], [0, -0.24], [-0.4, -0.26]]);
    for (const [x, to] of [[-0.28, -0.2], [0.26, 0.18]]) pen.limb(fur, [[x, -0.34], [to, 0]], [0.075, 0.05]);
    for (const x of [-0.2, -0.02, 0.16]) pen.line(dark, 0.04, [x, -0.52], [x + 0.02, -0.4]);
    head(0.46, -0.68);
  } else {
    // Stands on its hind legs with a paw up
    pen.limb(fur, [[-0.1, -0.12], [-0.4, -0.04], [-0.6, -0.16], [-0.58, -0.36]], [0.05, 0.05, 0.05, 0.035]);
    pen.limb(fur, [[-0.04, -0.2], [0, 0]], [0.11, 0.06]);
    pen.limb(fur, [[0.08, -0.7], [0.32, -0.98], [0.36, -1.18]], [0.06, 0.05, 0.055]);
    pen.limb(fur, [[-0.06, -0.24], [0.02, -0.52], [0.06, -0.78]], [0.17, 0.14, 0.11]);
    pen.limb(fur, [[0.06, -0.7], [0.24, -0.6], [0.32, -0.7]], [0.06, 0.05, 0.05]);
    head(0.02, -0.98);
  }
}

function drawDuck(pen: Pen, body: string, head: string, beak: string) {
  const { look } = pen;
  pen.blob(body, [[-0.6, -0.42], [-0.3, -0.3], [0.1, -0.36], [0.4, -0.3], [0.42, -0.06], [0.1, 0.06], [-0.36, 0.04]]);
  pen.limb(head, [[0.28, -0.24], [0.32, -0.46], [0.34, -0.56]], [0.13, 0.1, 0.15]);
  pen.blob(beak, [[0.46, -0.62], [0.66, -0.56], [0.7, -0.5], [0.46, -0.48]]);
  pen.disc(look.ink, 0.38, -0.62, 0.03);
  pen.blob(deep(look, body, 0.24), [[-0.42, -0.3], [0, -0.28], [0.16, -0.16], [-0.1, -0.04], [-0.32, -0.12]], 0);
}

// ── Rooms. The pen stands in the middle of the floor; a room is 0.66 wide and 0.5 high. ─────────

interface Yard {
  look: Look;
  line: string;
  steel: string;
  copper: string;
  wood: string;
  gold: string;
  red: string;
  leaf: string;
  water: string;
  colors: readonly string[];
  wear: (k: number) => Wear;
}
type Room = (pen: Pen, yard: Yard) => void;

const STAND: Pose = { hip: [0, -0.45], neck: [0.02, -0.77], hands: [[0.2, -0.5], [0.24, -0.56]], feet: [[-0.07, 0], [0.09, 0]] };
const SEAT: Pose = { hip: [0, -0.25], neck: [0.02, -0.56], hands: [[0.2, -0.4], [0.23, -0.38]], feet: [[0.21, 0], [0.26, 0]], legs: [-1, -1] };

function folk(pen: Pen, wear: Wear, x: number, y: number, size: number, pose: Pose, extra: Extras = {}, mirror = false) {
  pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), 0, mirror, 0.022);
}
const gauge = (pen: Pen, { look, line, red }: Yard, x: number, y: number, r: number, turn: number) => {
  pen.ball(look.pale, x, y, r, r, 0, 0.012);
  pen.line(red, r * 0.24, [x, y], polar(r * 0.7, turn, x, y));
  pen.disc(line, x, y, r * 0.16);
};
const steam = (pen: Pen, color: string, x: number, y: number) => {
  for (const s of [-1, 1]) pen.curve(color, 0.014, [[x + s * 0.02, y], [x + s * 0.02 + 0.014, y - 0.03], [x + s * 0.02 - 0.01, y - 0.06], [x + s * 0.02 + 0.008, y - 0.09]]);
};
const plant = (pen: Pen, yard: Yard, x: number, y: number, kind: number) => {
  pen.poly(yard.red, [[x - 0.045, y - 0.07], [x + 0.045, y - 0.07], [x + 0.032, y], [x - 0.032, y]], 0.01);
  if (kind === 0) for (const [dx, dy] of [[-0.05, -0.15], [0, -0.19], [0.05, -0.15]]) pen.limb(yard.leaf, [[x, y - 0.075], [x + dx, y + dy]], [0.012, 0.026], 0.01);
  else if (kind === 1) {
    pen.line(yard.leaf, 0.014, [x, y - 0.07], [x, y - 0.2]);
    for (const [dx, dy] of [[-0.035, -0.12], [0.035, -0.15], [-0.03, -0.19]]) pen.disc(yard.red, x + dx, y + dy, 0.024);
    for (const [dx, dy] of [[0.03, -0.1], [-0.035, -0.155]]) pen.disc(yard.leaf, x + dx, y + dy, 0.026, 0.014, 0.4);
  } else {
    pen.line(yard.leaf, 0.014, [x, y - 0.07], [x, y - 0.17]);
    for (let i = 0; i < 6; i++) pen.disc(yard.look.pale, ...polar(0.034, i * 1.05, x, y - 0.19), 0.02);
    pen.disc(yard.gold, x, y - 0.19, 0.02);
  }
};
const table = (pen: Pen, color: string, x: number, w: number, high = 0.17) => {
  for (const s of [-1, 1]) pen.line(color, 0.022, [x + s * w * 0.38, -high], [x + s * w * 0.4, 0]);
  pen.box(color, x - w / 2, -high - 0.025, w, 0.032, 0.01, 0.01);
};

const ROOMS: readonly Room[] = [
  // Kitchen: the lobster tastes the soup
  (pen, yard) => {
    const { look, line, steel, copper, gold, red } = yard;
    pen.line(line, 0.012, [-0.28, -0.4], [0.02, -0.4]);
    for (const [x, r] of [[-0.23, 0.032], [-0.13, 0.04], [-0.03, 0.028]]) {
      pen.line(line, 0.01, [x, -0.4], [x, -0.36]);
      pen.ball(copper, x, -0.36 + r, r, r, 0, 0.01);
    }
    pen.box(steel, -0.31, -0.18, 0.36, 0.18, 0.015, 0.012);
    pen.box(line, -0.25, -0.12, 0.16, 0.09, 0.01, 0);
    pen.flat(gold, -0.23, -0.07, 0.12, 0.03, 0.01);
    for (const x of [-0.02, 0.02]) pen.disc(line, x, -0.14, 0.012);
    for (const s of [-1, 1]) pen.limb(red, [[-0.17 + s * 0.05, -0.27], [-0.17 + s * 0.09, -0.34]], [0.012, 0.024], 0.01);
    pen.ball(red, -0.17, -0.28, 0.045, 0.05, 0, 0.01);
    for (const s of [-1, 1]) pen.disc(line, -0.17 + s * 0.018, -0.3, 0.008);
    pen.box(copper, -0.25, -0.27, 0.16, 0.09, 0.02, 0.012);
    steam(pen, look.pale, -0.02, -0.2);
    folk(pen, { ...yard.wear(1), hat: 'baker', hatColor: look.pale, top: look.pale, cloth: 0, sleeve: 0.95 }, 0.2, 0, 0.4, { ...STAND, neck: [0.03, -0.77], hands: [[0.24, -0.52], [0.36, -0.66]], mood: 'laugh' }, {
      held: [null, (q) => {
        q.line(line, 0.03, [-0.03, 0.05], [0.12, -0.12]);
        q.ball(line, 0.14, -0.13, 0.05, 0.035, -0.6, 0);
      }],
    }, true);
  },
  // Bunks
  (pen, yard) => {
    const { look, wood, colors, line } = yard;
    for (const [y, k] of [[-0.05, 0], [-0.28, 1]] as const) {
      const wear = yard.wear(2 + k);
      const side = k ? -1 : 1;
      pen.box(look.pale, side * -0.2 - 0.07, y - 0.07, 0.14, 0.05, 0.02, 0.01);
      pen.at(side * -0.18, y - 0.095, 0.052, (head) => drawHead(head, { ...wear, hat: k ? 'bobble' : 'none' }, 1, 'sleep'), side * -1.25, side < 0, 0.16);
      const cover = colors[(k + 1) % colors.length];
      pen.blob(cover, [[side * -0.12, y - 0.1], [side * 0.02, y - 0.13], [side * 0.16, y - 0.1], [side * 0.24, y - 0.09], [side * 0.25, y - 0.02], [side * -0.12, y - 0.02]], 0.012);
      for (const x of [-0.04, 0.06, 0.16]) pen.line(light(look, cover, 0.5), 0.016, [side * x, y - 0.1], [side * x, y - 0.03]);
      for (const d of [0, 0.035]) pen.limb(wear.skin, [[side * 0.24, y - 0.04 - d], [side * 0.285, y - 0.045 - d]], [0.014, 0.014], 0.01);
      pen.box(wood, -0.3, y - 0.025, 0.6, 0.04, 0.008, 0.012);
    }
    for (const x of [-0.3, 0.3]) pen.line(line, 0.022, [x, -0.38], [x, 0]);
    pen.at(0.02, -0.41, 0.17, (p) => drawCat(p, yard.gold, line, 'sleep'), 0, false, 0.05);
  },
  // Greenhouse
  (pen, yard) => {
    const { line, wood, steel, gold, leaf } = yard;
    pen.disc(withAlpha(gold, 0.5), -0.12, -0.36, 0.2, 0.12);
    pen.poly(steel, [[-0.2, -0.38], [-0.04, -0.38], [-0.08, -0.44], [-0.16, -0.44]], 0.01);
    pen.box(wood, -0.32, -0.15, 0.4, 0.03, 0.006, 0.01);
    for (const x of [-0.28, 0.04]) pen.line(line, 0.016, [x, -0.12], [x, 0]);
    for (const [x, k] of [[-0.26, 1], [-0.12, 2], [0.02, 0]] as const) plant(pen, yard, x, -0.15, k);
    for (const x of [-0.2, -0.06]) plant(pen, yard, x, 0, 0);
    pen.curve(leaf, 0.018, [[0.3, -0.48], [0.24, -0.42], [0.3, -0.36], [0.25, -0.3]]);
    for (const [x, y] of [[0.24, -0.42], [0.3, -0.37], [0.25, -0.31]]) pen.disc(leaf, x, y, 0.03, 0.018, 0.5);
    folk(pen, { ...yard.wear(4), hat: 'straw', hatColor: gold }, 0.22, 0, 0.38, { ...STAND, hands: [[0.2, -0.5], [0.3, -0.52]] }, {
      held: [null, (q) => {
        q.box(steel, 0, -0.06, 0.13, 0.14, 0.02, 0.022);
        q.line(steel, 0.03, [0.12, 0.04], [0.24, -0.07]);
        for (const k of [0, 1, 2]) q.line(yard.water, 0.018, [0.25 + k * 0.03, -0.06 + k * 0.02], [0.27 + k * 0.035, 0.04 + k * 0.03]);
      }],
    }, true);
  },
  // Cinema: tonight the film is about a fish
  (pen, yard) => {
    const { look, line, colors, red, gold } = yard;
    pen.flat(lerpColor(line, colors[0], 0.22), -0.4, -0.6, 0.8, 0.6);
    pen.facet(withAlpha(gold, 0.34), [-0.3, -0.4], [0.2, -0.45], [0.2, -0.14]);
    pen.box(look.pale, 0.1, -0.44, 0.21, 0.29, 0.01, 0.012);
    pen.disc(yard.water, 0.205, -0.295, 0.085, 0.1);
    pen.blob(red, [[0.15, -0.3], [0.2, -0.35], [0.25, -0.3], [0.28, -0.34], [0.28, -0.25], [0.25, -0.29], [0.2, -0.25]], 0.008);
    pen.disc(line, 0.175, -0.31, 0.009);
    pen.box(line, -0.36, -0.44, 0.09, 0.07, 0.01, 0.01);
    for (const [x, k] of [[-0.2, 0], [-0.02, 1]] as const) {
      folk(pen, yard.wear(5 + k), x, -0.02, 0.36, { ...SEAT, hands: [[0.16, -0.36], [0.18, -0.42]], mood: k ? 'open' : 'laugh' }, k ? {} : {
        held: [null, (q) => {
          q.poly(look.pale, [[-0.05, -0.08], [0.09, -0.08], [0.07, 0.07], [-0.03, 0.07]], 0.02);
          for (const d of [-0.03, 0.02, 0.07]) q.disc(gold, d, -0.09, 0.035);
        }],
      });
      pen.box(red, x - 0.09, -0.19, 0.05, 0.19, 0.015, 0.01);
      pen.box(red, x - 0.08, -0.09, 0.12, 0.045, 0.015, 0.01);
    }
  },
  // Bath with a snorkel, just to be safe
  (pen, yard) => {
    const { look, line, steel, copper, gold, water, red } = yard;
    const wear = yard.wear(7);
    pen.line(copper, 0.022, [0.28, -0.5], [0.28, -0.24], [0.21, -0.24]);
    pen.at(-0.1, -0.24, 0.056, (h) => {
      drawHead(h, { ...wear, hat: 'none' }, 1, 'shut');
      h.limb(red, [[0.6, 0.6], [1.2, 0.7], [1.3, -1.6]], [0.16, 0.16, 0.16]);
    }, 0, false, 0.14);
    pen.limb(wear.skin, [[0.12, -0.18], [0.16, -0.3]], [0.022, 0.018], 0.01);
    for (let i = 0; i < 8; i++) pen.ball(look.pale, -0.22 + i * 0.058, -0.17 - (i % 3) * 0.014, 0.036, undefined, 0, 0.008);
    pen.form(steel, (c) => {
      c.moveTo(-0.28, -0.17);
      c.lineTo(0.26, -0.17);
      c.quadraticCurveTo(0.25, -0.03, 0.12, -0.03);
      c.lineTo(-0.14, -0.03);
      c.quadraticCurveTo(-0.27, -0.03, -0.28, -0.17);
    }, 0.014);
    for (const x of [-0.13, 0.11]) pen.disc(line, x, -0.015, 0.024);
    pen.line(look.pale, 0.02, [-0.27, -0.165], [0.25, -0.165]);
    pen.at(0.0, -0.18, 0.12, (p) => drawDuck(p, gold, gold, red), 0, false, 0.06);
    pen.box(water, -0.32, -0.42, 0.1, 0.13, 0.02, 0.012);
  },
  // Library
  (pen, yard) => {
    const { look, line, wood, colors, gold, red } = yard;
    pen.box(wood, -0.33, -0.43, 0.27, 0.43, 0.01, 0.012);
    for (const [row, y] of [[0, -0.31], [1, -0.17], [2, -0.03]]) {
      pen.flat(line, -0.31, y - 0.105, 0.23, 0.105);
      for (let i = 0; i < 6; i++) pen.flat(i === 4 ? look.pale : colors[(i + row * 2) % colors.length], -0.305 + i * 0.037, y - 0.07 - ((i * 7 + row * 3) % 4) * 0.01, 0.031, 0.07 + ((i * 7 + row * 3) % 4) * 0.01);
    }
    pen.line(line, 0.014, [0.3, 0], [0.3, -0.37]);
    pen.disc(withAlpha(gold, 0.45), 0.26, -0.3, 0.12, 0.1);
    pen.poly(gold, [[0.21, -0.34], [0.33, -0.34], [0.3, -0.42], [0.24, -0.42]], 0.01);
    pen.box(red, 0.12, -0.28, 0.16, 0.25, 0.04, 0.012);
    folk(pen, { ...yard.wear(8), style: 6, hat: 'none' }, 0.17, -0.01, 0.38, { ...SEAT, hands: [[0.2, -0.36], [0.22, -0.34]], mood: 'smile', nod: 0.2 }, {
      held: [null, (q) => q.poly(look.pale, [[-0.06, -0.1], [0.06, -0.08], [0.16, -0.13], [0.16, 0.03], [0.06, 0.07], [-0.06, 0.04]], 0.024)],
    }, true);
    pen.box(red, 0.05, -0.13, 0.22, 0.09, 0.03, 0.012);
  },
  // Supper: one very long noodle
  (pen, yard) => {
    const { look, line, wood, gold, red } = yard;
    pen.line(line, 0.012, [0, -0.5], [0, -0.42]);
    pen.disc(withAlpha(gold, 0.4), 0, -0.35, 0.16, 0.1);
    pen.poly(red, [[-0.07, -0.37], [0.07, -0.37], [0.03, -0.43], [-0.03, -0.43]], 0.01);
    for (const s of [-1, 1]) {
      pen.box(wood, s * 0.23 - 0.05, -0.1, 0.1, 0.1, 0.01, 0.01);
      folk(pen, yard.wear(s + 11), s * 0.23, -0.0, 0.38, { ...SEAT, hands: [[0.24, -0.46], [0.18, -0.46]], feet: [[0.14, 0], [0.18, 0]], mood: 'puff' }, {}, s > 0);
    }
    table(pen, wood, 0, 0.26);
    pen.ball(look.pale, 0, -0.205, 0.07, 0.025, 0, 0.01);
    pen.disc(gold, 0, -0.215, 0.05, 0.022);
    pen.curve(gold, 0.012, [[-0.14, -0.255], [-0.06, -0.22], [0, -0.23], [0.06, -0.22], [0.14, -0.255]]);
  },
  // Laundry
  (pen, yard) => {
    const { look, line, steel, water, colors, gold } = yard;
    pen.curve(line, 0.01, [[-0.33, -0.42], [0, -0.39], [0.33, -0.42]]);
    for (const [x, k] of [[-0.24, 0], [-0.13, 1], [0.24, 2]] as const) {
      const color = colors[k % colors.length];
      if (k === 1) pen.poly(color, [[x - 0.05, -0.4], [x + 0.05, -0.4], [x + 0.045, -0.27], [x + 0.01, -0.33], [x - 0.045, -0.27]], 0.01);
      else pen.poly(color, [[x - 0.025, -0.4], [x + 0.025, -0.4], [x + 0.025, -0.32], [x + 0.065, -0.3], [x + 0.06, -0.27], [x - 0.025, -0.28]], 0.01);
    }
    pen.box(steel, -0.31, -0.23, 0.22, 0.23, 0.02, 0.012);
    pen.ball(water, -0.2, -0.1, 0.075, undefined, 0, 0.014);
    for (const [x, y] of [[-0.23, -0.09], [-0.18, -0.07], [-0.19, -0.12]]) pen.disc(look.pale, x, y, 0.024);
    pen.poly(gold, [[-0.03, -0.1], [0.12, -0.1], [0.1, 0], [-0.01, 0]], 0.012);
    for (const [x, k] of [[0, 0], [0.05, 3], [0.09, 1]] as const) pen.disc(colors[k % colors.length], x, -0.11, 0.03);
    folk(pen, yard.wear(12), 0.2, 0, 0.38, { ...STAND, hands: [[0.16, -0.95], [0.26, -0.98]], mood: 'smile' }, {
      held: [null, (q) => q.poly(look.pale, [[-0.14, -0.06], [0.14, -0.06], [0.2, 0.08], [0.1, 0.11], [0.09, 0.28], [-0.09, 0.28], [-0.1, 0.11], [-0.2, 0.08]], 0.024)],
    }, true);
  },
  // The navigator has drawn circles
  (pen, yard) => {
    const { look, line, wood, red, water, gold, leaf } = yard;
    pen.box(look.pale, -0.3, -0.44, 0.38, 0.23, 0.01, 0.012);
    pen.blob(leaf, [[-0.27, -0.4], [-0.17, -0.42], [-0.16, -0.34], [-0.24, -0.33]], 0);
    pen.blob(leaf, [[0, -0.32], [0.05, -0.3], [0.04, -0.24], [-0.02, -0.25]], 0);
    pen.stroke(red, 0.014, (c) => {
      for (let i = 0; i < 40; i++) c.lineTo(...polar(0.02 + i * 0.0021, i * 0.5, -0.1, -0.32));
    });
    table(pen, wood, -0.1, 0.42);
    pen.ball(water, -0.22, -0.27, 0.062, undefined, 0, 0.012);
    pen.disc(leaf, -0.24, -0.28, 0.026, 0.034);
    pen.arc(gold, 0.014, -0.22, -0.27, 0.075, -0.6, 2);
    folk(pen, { ...yard.wear(13), hat: 'band' }, 0.2, 0, 0.39, { ...STAND, neck: [0.06, -0.76], hands: [[0.26, -0.5], [0.12, -0.96]], arms: [1, -1], mood: 'puff' }, {
      held: [(q) => q.line(line, 0.03, [0, 0.02], [0.08, 0.08]), null],
    }, true);
  },
  // The bicycle drives the screw
  (pen, yard) => {
    const { look, line, steel, gold, red, copper } = yard;
    pen.arc(line, 0.02, -0.2, -0.14, 0.12, 0, TAU);
    for (let i = 0; i < 6; i++) pen.line(line, 0.008, [-0.2, -0.14], polar(0.12, i * 1.05 + 0.3, -0.2, -0.14));
    pen.ball(gold, -0.2, -0.14, 0.03, undefined, 0, 0.01);
    pen.curve(copper, 0.014, [[-0.2, -0.17], [0.08, -0.16], [0.08, -0.06], [-0.2, -0.11]], true);
    pen.line(red, 0.026, [0.02, -0.24], [0.08, -0.1], [0.2, -0.27]);
    pen.line(red, 0.026, [0.02, -0.24], [0.18, -0.25]);
    pen.line(line, 0.02, [0.2, -0.33], [0.2, 0], [0.12, 0], [0.28, 0]);
    pen.line(line, 0.022, [0.18, -0.34], [0.25, -0.35]);
    folk(pen, { ...yard.wear(14), hat: 'band', legs: 'shorts' }, 0.03, -0.04, 0.38, { hip: [0, -0.55], neck: [0.16, -0.82], hands: [[0.44, -0.76], [0.46, -0.76]], feet: [[0.08, 0.02], [0.2, -0.2]], legs: [-1, -1], mood: 'laugh' });
    for (const [x, y] of [[0.0, -0.4], [-0.03, -0.35]]) pen.disc(look.pale, x, y, 0.012, 0.018);
    pen.box(steel, 0.27, -0.12, 0.05, 0.12, 0.01, 0.01);
  },
  // Divers' lock with a visitor
  (pen, yard) => {
    const { look, line, steel, gold, water, copper } = yard;
    pen.box(water, -0.3, -0.07, 0.36, 0.09, 0.03, 0.014);
    pen.line(look.pale, 0.012, [-0.27, -0.05], [0.03, -0.05]);
    pen.blob(lerpColor(line, look.pale, 0.42), [[-0.21, -0.05], [-0.2, -0.16], [-0.13, -0.21], [-0.06, -0.16], [-0.05, -0.05]], 0.012);
    for (const s of [-1, 1]) pen.disc(line, -0.13 + s * 0.03, -0.155, 0.01);
    pen.disc(look.pale, -0.13, -0.125, 0.034, 0.02);
    pen.disc(line, -0.13, -0.135, 0.012, 0.009);
    for (const x of [-0.24, -0.1]) {
      pen.line(line, 0.012, [x, -0.44], [x, -0.4]);
      pen.ball(copper, x, -0.35, 0.05, undefined, 0, 0.012);
      pen.ball(water, x, -0.345, 0.026, undefined, 0, 0.01);
    }
    folk(pen, { ...yard.wear(15), top: gold, low: gold, trim: line, cloth: 3, legs: 'trousers', sleeve: 0.95, shoe: line }, 0.2, -0.0, 0.42, { ...SEAT, hands: [[0.22, -0.42], [0.36, -0.44]], feet: [[0.16, 0], [0.22, 0]], mood: 'open' }, {
      head: (h) => {
        h.arc(copper, 0.34, 0, 0, 1.22, 0, TAU);
        h.arc(line, 0.07, 0, 0, 1.4, 0, TAU);
        h.arc(line, 0.07, 0, 0, 1.03, 0, TAU);
      },
      held: [null, (q) => {
        q.blob(steel, [[0, 0], [0.08, -0.05], [0.16, 0], [0.22, -0.05], [0.22, 0.06], [0.16, 0.02], [0.08, 0.05]], 0.02);
      }],
    }, true);
    pen.box(steel, 0.13, -0.1, 0.15, 0.1, 0.01, 0.01);
  },
  // Rehearsal
  (pen, yard) => {
    const { look, line, wood, gold, copper } = yard;
    folk(pen, yard.wear(16), 0.2, 0, 0.38, { ...STAND, hands: [[0.24, -0.72], [0.28, -0.7]], mood: 'puff' }, {
      held: [null, (q) => {
        q.line(line, 0.06, [-0.1, -0.02], [0.24, -0.06]);
        q.line(gold, 0.035, [-0.1, -0.02], [0.24, -0.06]);
        q.poly(gold, [[0.2, -0.08], [0.36, -0.18], [0.38, 0.04], [0.2, -0.03]], 0.02);
      }],
    }, true);
    pen.line(line, 0.018, [-0.16, -0.02], [-0.16, 0]);
    pen.line(line, 0.026, [-0.16, -0.2], [-0.16, -0.43]);
    pen.line(copper, 0.016, [-0.16, -0.2], [-0.16, -0.43]);
    pen.blob(wood, [[-0.16, -0.29], [-0.09, -0.26], [-0.1, -0.18], [-0.06, -0.08], [-0.16, -0.02], [-0.26, -0.08], [-0.22, -0.18], [-0.23, -0.26]], 0.012);
    for (const d of [-0.012, 0.012]) pen.line(look.pale, 0.006, [-0.16 + d, -0.42], [-0.16 + d, -0.07]);
    folk(pen, yard.wear(17), -0.24, 0, 0.38, { ...STAND, hands: [[0.24, -0.88], [0.3, -0.42]], mood: 'shut' }, {
      held: [null, (q) => q.line(line, 0.022, [-0.1, 0.03], [0.24, -0.06])],
    });
    pen.at(0.02, 0, 0.16, (p) => drawCat(p, line, look.pale, 'sit'), 0, false, 0.05);
  },
];

/** Every crew needs a store, and it stands where nobody works */
const store: Room = (pen, { look, line, wood, red, gold, steel }) => {
  pen.box(wood, -0.28, -0.18, 0.2, 0.18, 0.01, 0.012);
  pen.line(line, 0.01, [-0.27, -0.17], [-0.09, -0.01]);
  pen.box(light(look, wood, 0.25), -0.24, -0.32, 0.15, 0.14, 0.01, 0.012);
  for (const x of [0.03, 0.2]) {
    pen.blob(x > 0.1 ? red : steel, [[x - 0.06, -0.2], [x + 0.06, -0.2], [x + 0.085, -0.1], [x + 0.06, 0], [x - 0.06, 0], [x - 0.085, -0.1]], 0.012);
    for (const y of [-0.15, -0.05]) pen.line(line, 0.01, [x - 0.075, y], [x + 0.075, y]);
  }
  pen.line(line, 0.01, [0.1, -0.5], [0.1, -0.41]);
  pen.blob(gold, [[0.1, -0.42], [0.14, -0.36], [0.12, -0.28], [0.07, -0.28], [0.06, -0.36]], 0.01);
};

const engine: Room = (pen, yard) => {
  const { look, line, steel, copper, red, gold } = yard;
  pen.line(line, 0.05, [-0.7, -0.24], [-0.14, -0.24]);
  pen.line(steel, 0.03, [-0.7, -0.24], [-0.14, -0.24]);
  for (const [k, x] of [-0.0, 0.1, 0.2].entries()) {
    pen.box(steel, x - 0.035, -0.4 + (k % 2) * 0.04, 0.07, 0.1, 0.012, 0.01);
    pen.box(copper, x - 0.044, -0.3, 0.088, 0.14, 0.01, 0.012);
  }
  pen.box(red, -0.08, -0.17, 0.38, 0.17, 0.02, 0.014);
  gauge(pen, yard, 0.03, -0.09, 0.04, -1);
  gauge(pen, yard, 0.13, -0.09, 0.04, -2.2);
  gauge(pen, yard, 0.23, -0.09, 0.04, -0.4);
  pen.arc(line, 0.065, -0.17, -0.23, 0.15, 0, TAU);
  pen.arc(gold, 0.04, -0.17, -0.23, 0.15, 0, TAU);
  for (let i = 0; i < 6; i++) pen.line(gold, 0.018, [-0.17, -0.23], polar(0.14, i * 1.05, -0.17, -0.23));
  pen.ball(steel, -0.17, -0.23, 0.035, undefined, 0, 0.01);
  folk(pen, { ...yard.wear(20), hat: 'cap', cloth: 0 }, -0.02, 0, 0.36, { ...STAND, face: 0, hands: [[-0.2, -0.52], [0.24, -0.62]], mood: 'laugh', arms: [1, -1] }, {
    held: [(q) => {
      q.line(line, 0.06, [0, 0.05], [-0.05, -0.13]);
      q.arc(line, 0.05, -0.06, -0.18, 0.05, 1.9, 6.6);
    }, null],
    chest: (q) => {
      for (const s of [-1, 1]) q.line(look.pale, 0.018, [s * 0.05, 0], [s * 0.05, 0.3]);
    },
  });
};

/** The captain at the periscope */
const helm: Room = (pen, yard) => {
  const { look, line, wood, steel, copper, red } = yard;
  for (const [x, y, t] of [[0.22, -0.4, -1], [0.29, -0.31, 0.4], [0.2, -0.29, -2]]) gauge(pen, yard, x, y, 0.036, t);
  pen.box(steel, 0.13, -0.2, 0.2, 0.2, 0.02, 0.012);
  for (let i = 0; i < 6; i++) pen.disc([red, look.pale, copper][i % 3], 0.17 + (i % 3) * 0.055, -0.15 + Math.floor(i / 3) * 0.05, 0.016);
  // The mate steers
  pen.arc(wood, 0.026, -0.24, -0.2, 0.085, 0, TAU);
  for (let i = 0; i < 8; i++) pen.line(wood, 0.014, [-0.24, -0.2], polar(0.12, i * 0.785, -0.24, -0.2));
  pen.line(line, 0.022, [-0.24, -0.07], [-0.24, 0]);
  pen.line(line, 0.062, [0.02, -0.7], [0.02, -0.26]);
  pen.line(copper, 0.04, [0.02, -0.7], [0.02, -0.26]);
  pen.box(copper, -0.03, -0.35, 0.1, 0.07, 0.015, 0.012);
  folk(pen, { ...yard.wear(21), hat: 'cap', hatColor: look.pale, top: near(look, 220, 0.34), trim: yard.gold, cloth: 3, legs: 'trousers', low: look.pale, style: 6, hair: look.single ? yard.wear(21).hair : lerpColor(line, look.pale, 0.72), sleeve: 0.95 }, -0.14, 0, 0.41, { ...STAND, neck: [0.06, -0.75], hands: [[0.42, -0.66], [0.38, -0.68]], mood: 'open' });
  for (const s of [-1, 1]) pen.line(line, 0.022, [0.02, -0.29], [0.02 + s * 0.075, -0.275]);
};

// ── Hulls. The bow is on the right, the room grid is 0.68 wide. ─────────

interface Place {
  x: number;
  floor: number;
  room?: Room;
}
interface Hull {
  half: number;
  outline: (c: Ctx) => void;
  /** Where the side is cut away */
  open: (c: Ctx) => void;
  places: readonly Place[];
  /** Floors: from x, to x, y */
  decks: readonly (readonly [number, number, number])[];
  /** Walls: x, top, bottom */
  walls: readonly (readonly [number, number, number])[];
  ladders: readonly (readonly [number, number, number])[];
  pipes: readonly (readonly Dot[])[];
  /** Foot and top of the periscope */
  scope: readonly [number, number, number];
  /** The periscope looks astern */
  astern?: boolean;
  screw: Dot;
  bell: Dot;
  /** Where the visitor floats, seen from the bell */
  guest: Dot;
  behind: (pen: Pen, yard: Yard, paint: string, trim: string) => void;
  detail: (pen: Pen, yard: Yard, paint: string, trim: string) => void;
}

const smooth = (points: readonly Dot[]) => (c: Ctx) => traceSmooth(c, points);
const rivets = (pen: Pen, color: string, points: readonly Dot[]) => {
  for (const [x, y] of points) pen.disc(color, x, y, 0.016);
};
const row = (from: Dot, to: Dot, count: number) => Array.from({ length: count }, (_, i) => between(from, to, i / (count - 1)));
const eye = (pen: Pen, { look, line }: Yard, x: number, y: number, r: number) => {
  pen.ball(look.pale, x, y, r, r, 0, 0.02);
  pen.disc(line, x + r * 0.2, y + r * 0.05, r * 0.5);
  pen.disc(look.pale, x + r * 0.05, y - r * 0.14, r * 0.17);
};
const tower = (pen: Pen, paint: string, trim: string, x: number, foot: number, top: number) => {
  pen.poly(paint, [[x - 0.26, foot], [x - 0.2, top], [x + 0.18, top], [x + 0.24, foot]], 0.026);
  pen.box(trim, x - 0.24, top - 0.045, 0.46, 0.06, 0.02, 0.02);
  pen.line(trim, 0.03, [x - 0.225, foot - 0.12], [x + 0.21, foot - 0.12]);
};

const HULLS: readonly Hull[] = [
  { // A whale
    half: 2.1,
    outline: smooth([[1.98, 0.05], [1.88, -0.4], [1.45, -0.68], [0.6, -0.74], [-0.5, -0.72], [-1.15, -0.52], [-1.6, -0.27], [-1.92, -0.14], [-1.92, 0.1], [-1.55, 0.26], [-1.1, 0.5], [-0.5, 0.7], [0.6, 0.73], [1.5, 0.68], [1.9, 0.42]]),
    open: (c) => {
      c.moveTo(-1.36, -0.27);
      c.bezierCurveTo(-0.95, -0.5, -0.8, -0.58, -0.5, -0.58);
      c.lineTo(1.24, -0.58);
      c.quadraticCurveTo(1.4, -0.58, 1.4, -0.42);
      c.lineTo(1.4, 0.4);
      c.quadraticCurveTo(1.4, 0.57, 1.24, 0.57);
      c.lineTo(-0.5, 0.57);
      c.bezierCurveTo(-0.8, 0.57, -0.95, 0.46, -1.36, 0.27);
      c.closePath();
    },
    places: [{ x: -0.98, floor: 0.3, room: engine }, { x: -0.3, floor: -0.03 }, { x: 0.38, floor: -0.03, room: helm }, { x: 1.06, floor: -0.03 }, { x: -0.3, floor: 0.52 }, { x: 0.38, floor: 0.52 }, { x: 1.06, floor: 0.52 }],
    decks: [[-1.4, -0.64, 0.3], [-0.64, 1.42, -0.03], [-0.8, 1.42, 0.52]],
    walls: [[-0.64, -0.6, 0.6], [0.04, -0.6, 0.6], [0.72, -0.6, 0.6]],
    ladders: [[0.72, -0.12, 0.52]],
    pipes: [[[-1.0, -0.42], [-0.74, -0.52], [1.4, -0.52]], [[-0.64, -0.2], [-0.56, 0.03], [1.4, 0.03]]],
    scope: [0.4, -0.5, -1.1],
    screw: [-2.02, -0.02],
    bell: [1.9, 0.24],
    guest: [0.42, -0.02],
    behind: (pen, _yard, paint, trim) => {
      for (const s of [-1, 1]) pen.blob(deep(pen.look, paint, 0.16), [[-1.7, 0], [-1.86, s * 0.22], [-2.1, s * 0.46], [-1.8, s * 0.42], [-1.58, s * 0.2]], 0.026);
      tower(pen, paint, trim, 0.4, -0.62, -0.92);
    },
    detail: (pen, yard, paint, trim) => {
      pen.form(light(yard.look, paint, 0.62), (c) => {
        c.moveTo(1.96, 0.2);
        c.quadraticCurveTo(1.6, 0.34, 1.42, 0.2);
        c.quadraticCurveTo(1.44, 0.5, 1.3, 0.62);
        c.lineTo(-0.9, 0.62);
        c.lineTo(-0.5, 0.8);
        c.lineTo(1.6, 0.8);
        c.lineTo(2.1, 0.5);
      }, 0);
      pen.curve(yard.line, 0.026, [[1.94, 0.18], [1.78, 0.28], [1.6, 0.28], [1.5, 0.18]]);
      for (const k of [0, 1, 2]) pen.curve(deep(yard.look, paint, 0.1), 0.02, [[1.9 - k * 0.04, 0.34 + k * 0.09], [1.72, 0.4 + k * 0.09], [1.54, 0.38 + k * 0.09]]);
      eye(pen, yard, 1.68, -0.06, 0.09);
      pen.disc(trim, 1.6, 0.12, 0.05, 0.032);
      rivets(pen, light(yard.look, paint, 0.5), row([-0.5, -0.65], [1.3, -0.66], 14));
    },
  },
  { // A long pointed one with a row of fins
    half: 2.2,
    outline: (c) => {
      c.moveTo(2.2, 0);
      c.bezierCurveTo(1.6, -0.34, 0.95, -0.76, 0, -0.76);
      c.bezierCurveTo(-0.95, -0.76, -1.5, -0.42, -2.0, -0.07);
      c.lineTo(-2.0, 0.07);
      c.bezierCurveTo(-1.5, 0.42, -0.95, 0.74, 0, 0.74);
      c.bezierCurveTo(0.95, 0.74, 1.6, 0.34, 2.2, 0);
    },
    open: (c) => {
      c.roundRect(-0.7, -0.6, 1.4, 1.19, 0.1);
      c.roundRect(-1.4, -0.27, 0.66, 0.58, 0.16);
      c.roundRect(0.74, -0.27, 0.68, 0.58, 0.16);
    },
    places: [{ x: -1.06, floor: 0.26, room: engine }, { x: -0.35, floor: -0.03 }, { x: 0.34, floor: -0.03, room: helm }, { x: -0.35, floor: 0.53 }, { x: 0.34, floor: 0.53 }, { x: 1.08, floor: 0.25 }],
    decks: [[-1.42, -0.72, 0.26], [-0.72, 0.72, -0.03], [-0.72, 0.72, 0.53], [0.72, 1.44, 0.25]],
    walls: [[-0.73, -0.6, 0.6], [0, -0.6, 0.6], [0.73, -0.6, 0.6]],
    ladders: [[0, -0.12, 0.53]],
    pipes: [[[-1.4, -0.2], [-0.8, -0.2]], [[-0.7, -0.54], [0.7, -0.54]], [[-0.7, 0.03], [0.7, 0.03]], [[0.76, -0.2], [1.42, -0.2]]],
    scope: [0.36, -0.5, -1.08],
    screw: [-2.06, 0],
    bell: [1.54, 0.35],
    guest: [0.44, 0.24],
    behind: (pen, yard, paint, trim) => {
      for (const s of [-1, 1]) pen.poly(trim, [[-1.5, s * 0.2], [-1.98, s * 0.56], [-2.0, s * 0.2], [-1.9, s * 0.04]], 0.026);
      tower(pen, paint, trim, 0.36, -0.66, -0.9);
      for (let i = 0; i < 6; i++) {
        const x = -0.1 - i * 0.24;
        const y = -0.72 + i * i * 0.017;
        pen.poly(trim, [[x + 0.1, y + 0.05], [x - 0.06, y - 0.17], [x - 0.12, y + 0.1]], 0.024);
      }
      pen.poly(yard.gold, [[-0.4, 0.7], [0.4, 0.7], [0.3, 0.84], [-0.3, 0.84]], 0.024);
    },
    detail: (pen, yard, paint, trim) => {
      for (let i = 0; i < 4; i++) {
        const [x, h] = [1.56 + i * 0.15, 0.36 - i * 0.095];
        pen.blob(i % 2 ? light(yard.look, paint, 0.6) : trim, [[x, -h], [x + 0.08, -h * 0.8], [x + 0.03, 0], [x + 0.08, h * 0.8], [x, h], [x - 0.03, 0]], 0);
      }
      rivets(pen, light(yard.look, paint, 0.5), [...row([-0.6, -0.67], [0.6, -0.67], 11), ...row([-1.4, -0.35], [-0.86, -0.52], 5), ...row([0.86, -0.52], [1.4, -0.36], 5), ...row([-1.4, 0.38], [-0.86, 0.54], 5), ...row([0.86, 0.54], [1.4, 0.38], 5)]);
    },
  },
  { // Three balls in a row, like a caterpillar
    half: 2.15,
    outline: (c) => {
      c.roundRect(-1.4, -0.24, 2.8, 0.5, 0.1);
      for (const x of [-1.38, 0, 1.38]) {
        c.moveTo(x + 0.7, 0);
        c.arc(x, 0, 0.7, 0, TAU);
      }
    },
    open: (c) => {
      for (const x of [-1.38, 0, 1.38]) {
        c.moveTo(x + 0.58, 0);
        c.arc(x, 0, 0.58, 0, TAU);
      }
    },
    places: [{ x: -1.38, floor: -0.02 }, { x: -1.36, floor: 0.45, room: engine }, { x: 0, floor: -0.02 }, { x: 0, floor: 0.47 }, { x: 1.38, floor: -0.02, room: helm }, { x: 1.38, floor: 0.47 }],
    decks: [[-1.96, -0.8, -0.02], [-0.58, 0.58, -0.02], [0.8, 1.96, -0.02], [-1.96, -0.8, 0.46], [-0.58, 0.58, 0.47], [0.8, 1.96, 0.47]],
    walls: [[-0.69, -0.6, 0.6], [0.69, -0.6, 0.6]],
    ladders: [[-1.86, -0.12, 0.3], [0.46, -0.12, 0.34], [0.9, -0.12, 0.3]],
    pipes: [[[-1.9, 0.04], [-0.8, 0.04]], [[-0.6, 0.04], [0.6, 0.04]], [[0.8, 0.04], [1.9, 0.04]]],
    scope: [1.4, -0.46, -1.06],
    screw: [-2.14, 0],
    bell: [2.08, 0.1],
    guest: [0.42, -0.02],
    behind: (pen, yard, paint, trim) => {
      for (const x of [-1.38, 0]) {
        pen.arc(yard.line, 0.09, x, -0.72, 0.12, Math.PI, TAU);
        pen.arc(trim, 0.05, x, -0.72, 0.12, Math.PI, TAU);
      }
      pen.box(trim, 1.24, -0.86, 0.32, 0.24, 0.03, 0.024);
      for (const x of [-1.38, 0, 1.38]) for (const s of [-1, 1]) pen.limb(paint, [[x + s * 0.3, 0.56], [x + s * 0.36, 0.8]], [0.06, 0.08], 0.024);
    },
    detail: (pen, yard, paint, trim) => {
      for (const x of [-0.69, 0.69]) {
        for (const d of [-0.05, 0, 0.05]) pen.line(deep(yard.look, paint, 0.3), 0.016, [x + d, -0.2], [x + d, 0.22]);
      }
      for (const x of [-1.38, 0, 1.38]) rivets(pen, trim, Array.from({ length: 14 }, (_, i) => polar(0.645, (i / 14) * TAU + 0.2, x, 0)));
    },
  },
  { // A snail: the eyes on stalks are the periscopes
    half: 2.15,
    outline: (c) => {
      traceSmooth(c, [[-1.86, 0.74], [-1.5, 0.5], [-1.2, 0.2], [0, 0.0], [1.2, 0.02], [1.5, -0.16], [1.72, -0.34], [2.0, -0.26], [2.1, 0.06], [2.0, 0.46], [1.76, 0.72], [0.8, 0.76], [-0.8, 0.76]]);
      c.moveTo(0.54, -0.22);
      c.arc(-0.42, -0.22, 0.96, 0, TAU);
    },
    open: (c) => {
      c.arc(-0.42, -0.22, 0.82, 0.375, Math.PI / 2, true);
      c.lineTo(1.5, 0.6);
      c.quadraticCurveTo(1.58, 0.6, 1.58, 0.52);
      c.lineTo(1.58, 0.16);
      c.quadraticCurveTo(1.58, 0.08, 1.5, 0.08);
      c.closePath();
    },
    places: [{ x: -0.42, floor: -0.48 }, { x: -0.76, floor: 0.04 }, { x: -0.08, floor: 0.04 }, { x: -0.72, floor: 0.55, room: engine }, { x: 0, floor: 0.57 }, { x: 0.62, floor: 0.57 }, { x: 1.24, floor: 0.57, room: helm }],
    decks: [[-1.2, 0.36, -0.48], [-1.26, 0.42, 0.04], [-1.2, 1.6, 0.57]],
    walls: [[-0.42, -0.48, 0.04], [-0.36, 0.04, 0.6], [0.3, 0.1, 0.6], [0.94, 0.1, 0.6]],
    ladders: [[-0.42, -0.57, 0.04], [0.3, -0.04, 0.57]],
    pipes: [[[-1.1, -0.42], [0.3, -0.42]], [[-1.2, 0.1], [1.58, 0.13]]],
    scope: [1.26, 0.1, -0.56],
    astern: true,
    screw: [-1.92, 0.62],
    bell: [2.08, 0.3],
    guest: [0.42, -0.02],
    behind: (pen, yard, paint) => {
      for (const [x, y] of [[1.74, -0.62], [2.0, -0.56]]) {
        pen.limb(paint, [[x - 0.02, -0.2], [x, y]], [0.05, 0.036], 0.024);
        eye(pen, yard, x + 0.02, y - 0.06, 0.09);
      }
    },
    detail: (pen, yard, paint, trim) => {
      pen.arc(trim, 0.05, -0.42, -0.22, 0.9, Math.PI * 0.86, Math.PI * 2.1);
      rivets(pen, light(yard.look, paint, 0.55), [...row([-1.3, 0.69], [1.6, 0.69], 16)]);
      pen.curve(yard.line, 0.026, [[2.06, 0.08], [1.97, 0.2], [1.84, 0.23], [1.74, 0.17]]);
      pen.disc(trim, 1.7, 0.03, 0.05, 0.034);
    },
  },
  { // A fish with a lamp
    half: 2.1,
    outline: smooth([[1.86, 0.02], [1.6, -0.42], [1.0, -0.74], [0.2, -0.82], [-0.7, -0.68], [-1.2, -0.36], [-1.5, -0.1], [-1.5, 0.12], [-1.2, 0.34], [-0.7, 0.66], [0.2, 0.78], [1.0, 0.72], [1.6, 0.46]]),
    open: (c) => {
      c.moveTo(-1.0, -0.22);
      c.quadraticCurveTo(-0.9, -0.52, -0.64, -0.6);
      c.lineTo(0.9, -0.6);
      c.quadraticCurveTo(1.06, -0.6, 1.06, -0.44);
      c.lineTo(1.06, 0.42);
      c.quadraticCurveTo(1.06, 0.59, 0.9, 0.59);
      c.lineTo(-0.64, 0.59);
      c.quadraticCurveTo(-0.9, 0.52, -1.0, 0.26);
      c.closePath();
    },
    places: [{ x: -0.62, floor: -0.03 }, { x: 0.04, floor: -0.03 }, { x: 0.72, floor: -0.03, room: helm }, { x: -0.58, floor: 0.53, room: engine }, { x: 0.04, floor: 0.53 }, { x: 0.72, floor: 0.53 }],
    decks: [[-1.1, 1.08, -0.03], [-1.0, 1.08, 0.53]],
    walls: [[-0.3, -0.6, 0.6], [0.38, -0.6, 0.6]],
    ladders: [[0.38, -0.12, 0.53]],
    pipes: [[[-0.8, -0.53], [1.06, -0.53]], [[-0.96, 0.03], [1.06, 0.03]]],
    scope: [0.74, -0.5, -1.08],
    screw: [-1.98, 0],
    bell: [1.72, 0.32],
    guest: [0.42, -0.02],
    behind: (pen, yard, paint, trim) => {
      pen.blob(trim, [[-1.3, 0], [-1.6, -0.3], [-1.96, -0.5], [-1.84, -0.1], [-1.84, 0.1], [-1.96, 0.5], [-1.6, 0.3]], 0.026);
      pen.blob(trim, [[-0.6, -0.6], [-0.5, -1.0], [0.0, -1.06], [0.4, -0.72]], 0.026);
      pen.blob(trim, [[-0.3, 0.66], [-0.5, 0.96], [0.0, 0.88], [0.2, 0.7]], 0.026);
      tower(pen, paint, trim, 0.74, -0.66, -0.9);
      pen.curve(yard.line, 0.06, [[1.2, -0.6], [1.5, -0.94], [1.86, -0.86], [1.98, -0.6]]);
      pen.curve(paint, 0.034, [[1.2, -0.6], [1.5, -0.94], [1.86, -0.86], [1.98, -0.6]]);
      pen.disc(withAlpha(yard.gold, 0.28), 1.98, -0.5, 0.3);
      pen.ball(yard.gold, 1.98, -0.5, 0.11, undefined, 0, 0.024);
    },
    detail: (pen, yard, paint, trim) => {
      eye(pen, yard, 1.32, -0.2, 0.14);
      pen.blob(trim, [[1.9, 0.06], [1.7, 0.02], [1.4, 0.22], [1.44, 0.3], [1.7, 0.2], [1.84, 0.2]], 0.02);
      for (let i = 0; i < 4; i++) pen.facet(yard.look.pale, [1.5 + i * 0.075, 0.23 - i * 0.035], [1.56 + i * 0.075, 0.2 - i * 0.035], [1.54 + i * 0.075, 0.3 - i * 0.035]);
      for (let j = 0; j < 3; j++) for (let i = 0; i < 2; i++) pen.arc(light(yard.look, paint, 0.4), 0.018, -1.22 + i * 0.12 + (j % 2) * 0.06, -0.1 + j * 0.1, 0.06, Math.PI * 0.5, Math.PI * 1.5);
      rivets(pen, light(yard.look, paint, 0.5), row([-0.6, -0.69], [1.0, -0.68], 11));
    },
  },
];

// ── Outside ─────────

function octopus(pen: Pen, yard: Yard, bell: Dot, gift: number) {
  const { look, line, colors, gold, leaf } = yard;
  const skin = distinct(yard.water, [near(look, 340, 0.6), colors[0], look.pale], 80);
  const arm = (points: readonly Dot[]) => pen.limb(skin, points, [0.055, 0.042, 0.03, 0.018], 0.018);
  arm([[0.1, 0.1], [0.24, 0.24], [0.2, 0.4], [0.32, 0.42]]);
  arm([[0.04, 0.12], [0.08, 0.3], [0, 0.42], [0.08, 0.5]]);
  arm([[-0.06, 0.1], [-0.08, 0.28], [-0.2, 0.36], [-0.14, 0.48]]);
  // One arm for the bell, one for the present
  arm([[-0.12, 0.04], [-0.24, 0.12], [mix(-0.2, bell[0], 0.6), bell[1] + 0.06], bell]);
  arm([[0.14, 0.02], [0.3, 0.06], [0.36, -0.06], [0.34, -0.14]]);
  if (gift < 0.5) {
    for (const [x, k] of [[0.28, 0], [0.35, 1], [0.42, 2]] as const) {
      pen.line(leaf, 0.016, [0.35, -0.1], [x, -0.3 - (k % 2) * 0.05]);
      for (let i = 0; i < 5; i++) pen.disc(k === 1 ? look.pale : gold, ...polar(0.032, i * 1.26, x, -0.32 - (k % 2) * 0.05), 0.024);
      pen.disc(line, x, -0.32 - (k % 2) * 0.05, 0.016);
    }
  } else {
    pen.box(look.pale, 0.24, -0.27, 0.2, 0.11, 0.02, 0.016);
    pen.flat(near(look, 350, 0.6), 0.24, -0.27, 0.2, 0.035, 0.015);
    pen.line(gold, 0.018, [0.34, -0.27], [0.34, -0.34]);
    pen.disc(gold, 0.34, -0.36, 0.016, 0.024);
  }
  pen.blob(skin, [[0, -0.36], [0.2, -0.26], [0.2, -0.02], [0.13, 0.12], [-0.13, 0.12], [-0.2, -0.02], [-0.2, -0.26]], 0.02);
  for (const s of [-1, 1]) {
    pen.ball(look.pale, -0.03 + s * 0.065, -0.05, 0.045, 0.05, 0, 0.012);
    pen.disc(line, -0.045 + s * 0.065, -0.045, 0.022, 0.028);
  }
  pen.arc(line, 0.016, -0.03, 0.02, 0.04, 0.3, Math.PI - 0.3);
  pen.poly(line, [[-0.03, 0.12], [-0.09, 0.09], [-0.09, 0.16]], 0);
  pen.poly(line, [[-0.03, 0.12], [0.03, 0.09], [0.03, 0.16]], 0);
}

/** A window cleaner in a diving suit, a turtle with a lamp, a fish with the post */
const VISITORS: readonly ((pen: Pen, yard: Yard) => void)[] = [
  (pen, yard) => {
    const { look, line, gold, copper, wood } = yard;
    pen.curve(line, 0.02, [[-0.1, -0.5], [-0.3, -0.66], [-0.56, -0.6]]);
    pen.at(0, 0, 0.62, (p) => drawPerson(p, { ...yard.wear(30), top: gold, low: gold, cloth: 3, trim: line, sleeve: 0.95, legs: 'trousers', shoe: line, build: 1.3 }, { hip: [0, -0.44], neck: [0.04, -0.76], hands: [[-0.2, -0.56], [0.36, -0.86]], feet: [[-0.12, 0], [0.12, 0]], mood: 'smile' }, {
      head: (h) => {
        h.arc(copper, 0.36, 0, 0, 1.24, 0, TAU);
        h.arc(line, 0.08, 0, 0, 1.44, 0, TAU);
      },
      held: [(q) => q.box(look.pale, -0.09, 0.02, 0.18, 0.16, 0.02, 0.022), (q) => {
        q.line(wood, 0.035, [-0.05, 0.12], [0.14, -0.26]);
        q.box(look.pale, 0.02, -0.36, 0.26, 0.1, 0.03, 0.022);
      }],
    }));
  },
  (pen, yard) => {
    const { look, line, leaf, gold } = yard;
    const skin = light(look, leaf, 0.34);
    for (const [x, y, t] of [[-0.24, 0.06, 0.5], [0.16, 0.08, 0.3]] as const) pen.ball(skin, x, y - 0.2, 0.17, 0.06, t, 0.018);
    pen.limb(skin, [[0.24, -0.3], [0.44, -0.4]], [0.07, 0.085], 0.018);
    pen.disc(line, 0.47, -0.42, 0.018);
    pen.curve(line, 0.014, [[0.45, -0.36], [0.49, -0.36], [0.52, -0.38]]);
    pen.form(leaf, (c) => {
      c.ellipse(0, -0.26, 0.34, 0.24, 0, Math.PI, TAU);
      c.closePath();
    }, 0.02);
    for (const x of [-0.16, 0, 0.16]) pen.ball(light(look, leaf, 0.25), x, -0.36 + Math.abs(x) * 0.3, 0.06, 0.05, 0, 0.012);
    pen.disc(withAlpha(gold, 0.3), 0.62, -0.26, 0.16);
    pen.line(line, 0.016, [0.52, -0.36], [0.62, -0.34]);
    pen.box(gold, 0.58, -0.34, 0.08, 0.13, 0.02, 0.014);
  },
  (pen, yard) => {
    const { look, line, colors, red } = yard;
    const skin = distinct(yard.water, [colors[1 % colors.length], colors[0], look.pale], 80);
    pen.poly(deep(look, skin, 0.2), [[-0.28, -0.28], [-0.5, -0.46], [-0.48, -0.08]], 0.02);
    pen.blob(skin, [[-0.32, -0.28], [-0.06, -0.46], [0.24, -0.4], [0.36, -0.26], [0.22, -0.1], [-0.06, -0.08]], 0.02);
    pen.disc(line, 0.2, -0.3, 0.026);
    pen.arc(line, 0.014, 0.3, -0.24, 0.05, 1, 2.4);
    pen.form(near(look, 220, 0.4), (c) => {
      c.ellipse(0.14, -0.42, 0.13, 0.1, 0.24, Math.PI, TAU);
      c.closePath();
    }, 0.014);
    pen.line(line, 0.02, [0.02, -0.44], [-0.04, -0.12]);
    pen.box(red, -0.16, -0.16, 0.24, 0.15, 0.02, 0.016);
    pen.poly(look.pale, [[-0.1, -0.14], [0.02, -0.14], [0.02, -0.22], [-0.1, -0.22]], 0.012);
    pen.line(line, 0.01, [-0.1, -0.22], [-0.04, -0.175], [0.02, -0.22]);
  },
];

function duckAt(pen: Pen, yard: Yard) {
  pen.at(0.31, 0.1, 0.4, (p) => drawDuck(p, yard.gold, yard.leaf, yard.red), 0.1, true, 0.05);
  for (const [x, y, r] of [[0.12, -0.22, 0.022], [0.17, -0.3, 0.016]]) pen.arc(yard.look.pale, 0.01, x, y, r, 0, TAU);
}

function submarine(pen: Pen, hull: Hull, yard: Yard, paint: string, trim: string, plan: readonly (Room | null)[], walls: readonly string[]) {
  const { ctx } = pen;
  const { look, line, copper, gold, steel } = yard;
  // Screw
  const [sx, sy] = hull.screw;
  for (const [s, wide] of [[-1, 0.075], [1, 0.075]]) pen.ball(gold, sx - 0.04, sy + s * 0.17, wide, 0.16, s * 0.24, 0.024);
  pen.box(steel, sx - 0.09, sy - 0.05, 0.2, 0.1, 0.04, 0.024);
  hull.behind(pen, yard, paint, trim);
  // Periscope up to the duck
  const [px, foot, top] = hull.scope;
  const ahead = hull.astern ? -1 : 1;
  pen.line(line, 0.09, [px, foot], [px, top], [px + ahead * 0.09, top]);
  pen.line(copper, 0.052, [px, foot], [px, top], [px + ahead * 0.09, top]);
  pen.ball(steel, px + ahead * 0.12, top, 0.03, 0.05, 0, 0.018);
  pen.stroke(line, 0.06, hull.outline);
  pen.form(paint, hull.outline, 0);
  pen.clip(hull.outline, () => hull.detail(pen, yard, paint, trim));
  // The cut edge with its ribs
  pen.stroke(line, 0.115, hull.open);
  pen.stroke(light(look, paint, 0.62), 0.085, hull.open);
  ctx.save();
  ctx.setLineDash([0.03, 0.1]);
  ctx.lineCap = 'butt';
  ctx.lineWidth = 0.085;
  ctx.strokeStyle = deep(look, paint, 0.35);
  ctx.beginPath();
  hull.open(ctx);
  ctx.stroke();
  ctx.restore();
  pen.clip(hull.open, () => {
    // Rooms side by side meet at the walls
    const order = hull.places.map((place, i) => ({ ...place, i })).sort((one, two) => two.floor - one.floor);
    for (const { x, floor, i } of order) {
      const wall = walls[i % walls.length];
      const left = hull.walls.filter(([at, a, b]) => at < x && a < floor - 0.2 && b > floor - 0.2).reduce((best, [at]) => Math.max(best, at), x - 1.4);
      const right = hull.walls.filter(([at, a, b]) => at > x && a < floor - 0.2 && b > floor - 0.2).reduce((best, [at]) => Math.min(best, at), x + 1.4);
      pen.flat(wall, left, floor - 0.64, right - left, 0.64);
      pen.flat(deep(look, wall, 0.12), left, floor - 0.13, right - left, 0.13);
      // A round door
      const door = i % 2 ? Math.min(right, x + 0.36) - 0.14 : Math.max(left, x - 0.36) + 0.14;
      pen.ball(deep(look, wall, 0.3), door, floor - 0.19, 0.12, 0.16, 0, 0.012);
      pen.ball(deep(look, wall, 0.14), door, floor - 0.19, 0.09, 0.13, 0, 0.008);
      pen.line(deep(look, wall, 0.5), 0.012, [door - 0.035, floor - 0.19], [door + 0.035, floor - 0.19]);
    }
    for (const run of hull.pipes) {
      pen.line(line, 0.044, ...run);
      pen.line(copper, 0.026, ...run);
      for (const t of [0.22, 0.5, 0.8]) {
        const [a, b] = [run[run.length - 2], run[run.length - 1]];
        const [x, y] = between(a, b, t);
        pen.box(gold, x - 0.018, y - 0.028, 0.036, 0.056, 0.006, 0.01);
      }
    }
    for (const [x, top2, bottom] of hull.walls) {
      pen.line(line, 0.05, [x, top2], [x, bottom]);
      pen.line(light(look, paint, 0.4), 0.028, [x, top2], [x, bottom]);
    }
    for (const [from, to, y] of hull.decks) {
      pen.flat(light(look, paint, 0.4), from, y, to - from, 0.05);
      pen.line(line, 0.012, [from, y], [to, y]);
      pen.line(line, 0.012, [from, y + 0.05], [to, y + 0.05]);
    }
    for (const [x, from, to] of hull.ladders) {
      for (const s of [-1, 1]) pen.line(line, 0.016, [x + s * 0.045, from], [x + s * 0.045, to]);
      for (let y = from + 0.05; y < to; y += 0.07) pen.line(line, 0.014, [x - 0.045, y], [x + 0.045, y]);
    }
    hull.places.forEach(({ x, floor }, i) => pen.at(x, floor, 1, (room) => (plan[i] ?? store)(room, { ...yard, wear: (k) => yard.wear(i * 40 + k) })));
  });
  pen.stroke(line, 0.014, hull.open);
}

// scheme-mode: semantic — bg tints the water, foregrounds paint the hulls and the rooms
export const submarineCutawayCrew: PatternGenerator = {
  name: 'submarine-cutaway-crew',
  displayName: 'Submarine Cutaway Crew',
  description:
    'Submarines shaped like a whale, a snail and a lamp fish, cut open from end to end: engine room, kitchen, bunks, greenhouse and tiny cinema, a captain whose periscope shows only a duck, and an octopus at the doorbell.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const submarineSize = getParam(options, paramDefs, 'submarineSize');
    const rooms = getParam(options, paramDefs, 'rooms');
    const deepSea = getParam(options, paramDefs, 'deepSea');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.3, 70);
    const [slideX, slideY, firstHull, firstRoom, firstHue, roomStep, firstVisitor] = rolls(forkRand(rand), 7);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const seaAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [4.75, 2.02];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.8];
    const line = lerpColor(ink, look.brights[0], 0.05);
    const colors = look.single
      ? [0.4, 0.66, 0.52].map((level) => toned(look, look.brights[0], level))
      : look.brights.map((color, i) => toned(look, color, 0.52 + [0, 0.12, -0.08][i % 3]));
    // Hulls take the strong colours, not the greys
    const vivid = colors.filter((color) => {
      const parts = hexToRgb(color);
      return Math.max(...parts) - Math.min(...parts) > 45;
    });
    const hues = vivid.length > 0 ? vivid : colors;
    const blue = look.single ? look.brights[0] : nearestHue(look.brights, 205);
    const sea = night ? toned(look, lerpColor(bg, blue, 0.5), 0.22) : lerpColor(bg, toned(look, blue, 0.5), look.single ? 0.42 : 0.6);
    const quiet = night ? [lerpColor(sea, pale, 0.1), lerpColor(sea, ink, 0.32)] : [lerpColor(sea, pale, 0.26), lerpColor(sea, ink, 0.13)];
    pen.flat(sea, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    // Quiet water: currents, weeds, fish and bubbles in two tones
    const step = 1.05;
    for (let j = Math.floor(-halfY / step) - 1; j <= halfY / step + 1; j++) for (let i = Math.floor(-halfX / step) - 1; i <= halfX / step + 1; i++) {
      const [dx, dy, kind, there, size, flip] = rolls(seaAt(j, i), 6);
      if (there > deepSea) continue;
      pen.at((i + dx) * step, (j + dy) * step, 0.7 + size * 0.5, (p) => {
        const tone = quiet[flip < 0.5 ? 0 : 1];
        if (kind < 0.3) for (const k of [0, 1, 2, 3]) p.curve(tone, 0.1 - k * 0.012, [[k * 0.17 - 0.3, 0.7], [k * 0.17 - 0.38, 0.4], [k * 0.17 - 0.24, 0.1], [k * 0.17 - 0.34, -0.25 - (k % 2) * 0.25]]);
        else if (kind < 0.62) for (const [x, y] of [[0, 0], [0.34, 0.14], [0.1, 0.3], [-0.26, 0.2], [0.42, -0.14]]) {
          p.disc(tone, x, y, 0.11, 0.055);
          p.facet(tone, [x - 0.08, y], [x - 0.19, y - 0.06], [x - 0.19, y + 0.06]);
        } else if (kind < 0.8) {
          p.form(tone, (c) => {
            c.ellipse(0, 0, 0.24, 0.22, 0, Math.PI, TAU);
            c.closePath();
          }, 0);
          for (const x of [-0.15, -0.05, 0.05, 0.15]) p.curve(tone, 0.03, [[x, 0], [x + 0.04, 0.16], [x - 0.03, 0.32], [x + 0.03, 0.48]]);
        } else for (const [x, y, r] of [[0, 0, 0.09], [0.14, -0.2, 0.06], [-0.05, -0.36, 0.045], [0.08, -0.52, 0.03]]) p.arc(tone, 0.026, x, y, r, 0, TAU);
      }, 0, flip * 97 % 1 < 0.5);
    }

    const stride = pick([1, 5, 7, 11], roomStep);
    const mirrored = (r: number) => wrap(r, 2) === 1;
    for (let r = Math.floor((-halfY - offY) / down) - 1; r <= Math.ceil((halfY - offY) / down) + 1; r++) {
      const shift = offX + wrap(r, 2) * across * 0.5;
      for (let col = Math.floor((-halfX - shift) / across) - 1; col <= Math.ceil((halfX - shift) / across) + 1; col++) {
        const [jitterX, jitterY, hue, trimHue, gift, there, tilt, ...stay] = rolls(cellAt(r, col), 14);
        const [x, y] = [shift + col * across + (jitterX - 0.5) * 0.16, offY + r * down + 0.16 + (jitterY - 0.5) * 0.14];
        const serial = col + r * 2;
        const hull = HULLS[wrap(serial + Math.floor(firstHull * HULLS.length), HULLS.length)];
        const hueAt = wrap(serial * 2 + r + Math.floor(firstHue * hues.length), hues.length);
        const paint = toned(look, distinct(sea, [hues[hueAt], hues[(hueAt + 1) % hues.length], pale], look.single ? 60 : 85), night ? 0.56 : 0.5 + hue * 0.1);
        const trim = distinct(paint, [hues[(hueAt + 1 + Math.floor(trimHue * 3)) % hues.length], light(look, paint, 0.7), pale], 85);
        const yard: Yard = {
          look,
          line,
          steel: lerpColor(ink, pale, 0.66),
          copper: near(look, 22, 0.58),
          wood: lerpColor(near(look, 28, 0.5), near(look, 36, 0.62), 0.4),
          gold: near(look, 45, 0.74),
          red: near(look, 5, 0.5),
          leaf: near(look, 140, 0.5),
          water: toned(look, blue, 0.62),
          colors,
          wear: (k) => wearOf(look, wearAt(r, col, k), pale, colors),
        };
        const walls = [0, 1, 2, 3, 4].map((k) => light(look, colors[(k + hueAt) % colors.length], look.single ? 0.66 + (k % 2) * 0.16 : 0.68));
        let free = 0;
        const plan = hull.places.map(({ room }, i) => {
          if (room) return room;
          const next = ROOMS[wrap((serial * 5 + free++) * stride + Math.floor(firstRoom * ROOMS.length), ROOMS.length)];
          return stay[i] < rooms ? next : null;
        });
        if (x + 2.5 > -halfX && x - 2.5 < halfX) pen.at(x, y, submarineSize, (cell) => {
          submarine(cell, hull, yard, paint, trim, plan, walls);
          const [px, , top] = hull.scope;
          cell.at(px + (hull.astern ? -0.12 : 0.12), top, 1, (p) => duckAt(p, yard), 0, hull.astern);
          const [bx, by] = hull.bell;
          cell.box(yard.gold, bx - 0.035, by - 0.05, 0.08, 0.1, 0.02, 0.018);
          cell.disc(yard.red, bx + 0.012, by, 0.024);
          const [gx, gy] = hull.guest;
          if (there < 0.75) cell.at(bx + gx, by + gy, 0.86, (p) => octopus(p, yard, [-gx / 0.86 + 0.04, -gy / 0.86], gift), 0, false, 0.018);
        }, (tilt - 0.5) * 0.05, mirrored(r));
        // Between two submarines
        const [who, there2, flip, dx] = rolls(cellAt(r, col, 1), 4);
        if (there2 < 0.4 + rooms * 0.6) pen.at(shift + (col + 0.5) * across + (dx - 0.5) * 0.3, offY + r * down - 0.68, 0.95, (p) => VISITORS[wrap(serial + Math.floor(firstVisitor * 3) + (who < 0.2 ? 1 : 0), 3)](p, { ...yard, wear: (k) => yard.wear(900 + k) }), 0, flip < 0.5, 0.018);
      }
    }
    ctx.restore();
  },
};
