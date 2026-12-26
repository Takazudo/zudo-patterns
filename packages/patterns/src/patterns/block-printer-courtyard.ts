import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'clothSize', label: 'Cloth Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'prints', label: 'Prints', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'workers', label: 'Workers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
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

// ── Small helpers ─────────

const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];

// ── Carved blocks. Each one is about one unit wide: a main shape, its lines and one more colour. ─────────

type Block = (pen: Pen, main: string, line: string, more: string) => void;

const BLOCKS: readonly Block[] = [
  (pen, main, line, more) => { // Mango with a curl
    pen.blob(main, [[-0.3, -0.36], [-0.12, -0.42], [0.12, -0.26], [0.29, 0.02], [0.24, 0.3], [0, 0.42], [-0.24, 0.3], [-0.28, 0.06], [-0.14, -0.16], [-0.16, -0.27]], 0);
    for (let i = 0; i < 5; i++) pen.blob(i === 2 ? more : line, [[0, 0.24], polar(0.13, -2.75 + i * 0.6, 0.02, 0.2), polar(0.27, -2.55 + i * 0.5, 0.02, 0.2), polar(0.13, -2.35 + i * 0.6, 0.02, 0.2)], 0);
    pen.disc(line, 0.0, 0.3, 0.045);
  },
  (pen, main, line, more) => { // Lotus
    for (const s of [-1, 1]) pen.blob(main, [[s * 0.06, 0.22], [s * 0.42, 0.06], [s * 0.4, -0.12], [s * 0.16, 0.0]], 0);
    for (const s of [-1, 1]) pen.blob(more, [[s * 0.02, 0.2], [s * 0.26, -0.06], [s * 0.24, -0.26], [s * 0.06, -0.08]], 0);
    pen.blob(main, [[0, 0.24], [0.13, 0.0], [0, -0.34], [-0.13, 0.0]], 0);
    pen.line(line, 0.04, [0, -0.12], [0, 0.12]);
    pen.curve(main, 0.045, [[-0.3, 0.32], [-0.1, 0.28], [0.1, 0.34], [0.3, 0.3]]);
  },
  (pen, main, line, more) => { // A small elephant
    pen.blob(main, [[-0.34, 0.02], [-0.26, -0.2], [0.02, -0.24], [0.2, -0.3], [0.36, -0.16], [0.34, 0.06], [0.1, 0.12], [-0.3, 0.12]], 0);
    for (const x of [-0.26, 0.06]) pen.flat(main, x, 0.04, 0.12, 0.28);
    pen.curve(main, 0.075, [[0.33, -0.1], [0.42, 0.1], [0.36, 0.26], [0.44, 0.28]]);
    pen.flat(more, -0.2, -0.22, 0.24, 0.22);
    pen.disc(line, 0.27, -0.14, 0.03);
    pen.curve(line, 0.028, [[0.14, -0.2], [0.08, -0.06], [0.16, 0.04]]);
  },
  (pen, main, line, more) => { // Parrot on a twig
    pen.blob(main, [[-0.02, -0.36], [0.16, -0.3], [0.14, -0.04], [0.02, 0.18], [-0.1, 0.42], [-0.16, 0.12], [-0.14, -0.2]], 0);
    pen.facet(more, [0.13, -0.3], [0.26, -0.22], [0.13, -0.16]);
    pen.blob(line, [[-0.08, -0.12], [0.03, -0.06], [-0.02, 0.14], [-0.1, 0.18]], 0);
    pen.disc(line, 0.06, -0.26, 0.032);
    pen.curve(main, 0.045, [[-0.4, 0.2], [0.0, 0.16], [0.4, 0.22]]);
    for (const x of [-0.32, 0.26]) pen.blob(more, [[x, 0.18], [x + 0.08, 0.04], [x + 0.12, 0.16]], 0);
  },
  (pen, main, line, more) => { // Round flower
    for (let i = 0; i < 8; i++) pen.disc(i % 2 ? more : main, ...polar(0.27, i * 0.785), 0.13);
    pen.disc(main, 0, 0, 0.17);
    pen.disc(line, 0, 0, 0.075);
  },
  (pen, main, line, more) => { // Star in a star
    pen.facet(main, ...Array.from({ length: 16 }, (_, i): Dot => polar(i % 2 ? 0.26 : 0.44, i * 0.3927)));
    pen.facet(line, ...Array.from({ length: 8 }, (_, i): Dot => polar(i % 2 ? 0.1 : 0.24, i * 0.785)));
    pen.disc(more, 0, 0, 0.06);
  },
  (pen, main, _line, more) => { // Sprig
    pen.curve(main, 0.045, [[0.02, 0.42], [-0.04, 0.1], [0.03, -0.24]]);
    for (let i = 0; i < 3; i++) for (const s of [-1, 1]) pen.blob(i === 1 ? more : main, [[0, 0.24 - i * 0.2], [s * 0.14, 0.06 - i * 0.18], [s * (0.32 - i * 0.05), 0.02 - i * 0.18], [s * 0.18, 0.18 - i * 0.19]], 0);
    pen.disc(more, 0.03, -0.34, 0.09);
  },
  (pen, main, line, more) => { // Two fish
    for (const s of [-1, 1]) pen.at(0, s * 0.19, 1, (p) => {
      p.blob(main, [[-0.32, 0], [-0.12, -0.13], [0.12, -0.08], [0.2, 0], [0.12, 0.08], [-0.12, 0.13]], 0);
      p.facet(more, [0.16, 0], [0.36, -0.13], [0.36, 0.13]);
      p.disc(line, -0.2, -0.02, 0.03);
      p.arc(line, 0.03, -0.12, 0, 0.09, -0.9, 0.9);
    }, 0, s > 0);
  },
  (pen, main, line, more) => { // Eye of a feather
    for (let i = 0; i < 9; i++) pen.line(main, 0.04, polar(0.2, -2.9 + i * 0.335, 0, -0.04), polar(0.42, -2.9 + i * 0.335, 0, -0.04));
    pen.blob(main, [[0, 0.44], [0.2, 0.02], [0.12, -0.2], [-0.12, -0.2], [-0.2, 0.02]], 0);
    pen.disc(line, 0, -0.03, 0.12);
    pen.disc(more, 0, -0.02, 0.07);
  },
  (pen, main, line, more) => { // Pomegranate
    pen.facet(main, [-0.12, -0.2], [-0.16, -0.42], [-0.04, -0.32], [0, -0.44], [0.04, -0.32], [0.16, -0.42], [0.12, -0.2]);
    pen.disc(main, 0, 0.08, 0.31);
    pen.blob(line, [[0, -0.16], [0.14, 0.08], [0, 0.32], [-0.14, 0.08]], 0);
    for (const [x, y] of [[0, -0.04], [-0.05, 0.08], [0.05, 0.1], [0, 0.2]]) pen.disc(more, x, y, 0.04);
  },
  (pen, main, line, more) => { // A tree with fruit
    pen.flat(main, -0.04, 0.0, 0.08, 0.42);
    for (const [x, y, r] of [[-0.2, -0.04, 0.17], [0.2, -0.04, 0.17], [0, -0.22, 0.2], [0, 0.0, 0.16]]) pen.disc(main, x, y, r);
    for (const [x, y] of [[-0.2, -0.06], [0.18, -0.02], [0.02, -0.24], [0, 0.02]]) pen.disc(more, x, y, 0.05);
    pen.line(line, 0.03, [0, 0.12], [0, 0.34]);
    pen.line(main, 0.045, [-0.24, 0.42], [0.24, 0.42]);
  },
  (pen, main, line, more) => { // Lattice
    pen.facet(main, [0, -0.46], [0.46, 0], [0, 0.46], [-0.46, 0]);
    pen.facet(line, [0, -0.32], [0.32, 0], [0, 0.32], [-0.32, 0]);
    pen.facet(more, [0, -0.2], [0.2, 0], [0, 0.2], [-0.2, 0]);
    pen.disc(line, 0, 0, 0.06);
  },
  (pen, main, line, more) => { // Butterfly
    for (const s of [-1, 1]) {
      pen.blob(main, [[s * 0.02, -0.02], [s * 0.18, -0.34], [s * 0.42, -0.26], [s * 0.3, 0.0]], 0);
      pen.blob(more, [[s * 0.02, 0.0], [s * 0.3, 0.06], [s * 0.26, 0.3], [s * 0.1, 0.26]], 0);
      pen.disc(line, s * 0.27, -0.19, 0.05);
      pen.curve(main, 0.028, [[0, -0.14], [s * 0.06, -0.32], [s * 0.12, -0.4]]);
    }
    pen.limb(main, [[0, -0.16], [0, 0.24]], [0.04, 0.02], 0);
  },
  (pen, main, line, more) => { // Water jar
    pen.blob(main, [[-0.1, -0.2], [-0.32, 0.02], [-0.26, 0.28], [0, 0.4], [0.26, 0.28], [0.32, 0.02], [0.1, -0.2]], 0);
    pen.facet(main, [-0.18, -0.36], [0.18, -0.36], [0.1, -0.18], [-0.1, -0.18]);
    pen.curve(line, 0.045, [[-0.26, 0.02], [-0.13, 0.1], [0, 0.02], [0.13, 0.1], [0.26, 0.02]]);
    for (const x of [-0.14, 0, 0.14]) pen.disc(more, x, 0.21, 0.045);
    for (const s of [-1, 1]) pen.disc(more, s * 0.34, -0.3, 0.05);
  },
];

// ── Cloth ─────────

interface Cloth {
  ground: string;
  main: string;
  line: string;
  more: string;
  block: number;
}

interface Yard {
  look: Look;
  cloths: readonly Cloth[];
  hues: Record<'red' | 'blue' | 'gold' | 'green' | 'pink' | 'plum' | 'teal', string>;
  white: string;
  wood: string;
  dark: string;
  copper: string;
  sand: string;
  leaf: string;
  shade: string;
  /** Size of one print */
  cell: number;
  prints: number;
}

/**
 * Rows of prints with a border above and below. `stage` says for each place how far the work is:
 * 0 is only dyed, 1 has the first block, 2 is finished.
 */
function printed(pen: Pen, yard: Yard, cloth: Cloth, [x0, y0, x1, y1]: readonly [number, number, number, number], stage: (x: number, y: number) => number, upright = false) {
  const { ground, main, line, more, block } = cloth;
  const { cell } = yard;
  const edge = cell * 0.42;
  const stamp = nth(BLOCKS, block);
  // The first colour alone looks paler
  const first = lerpColor(main, ground, 0.12);
  const [w, h] = [x1 - x0, y1 - y0];
  const rows = Math.max(1, Math.round((h - (upright ? 0 : edge * 2)) / (cell * 0.94)));
  const across = Math.max(1, Math.round((w - (upright ? edge * 2 : 0)) / cell));
  const [stepX, stepY] = [(w - (upright ? edge * 2 : 0)) / across, (h - (upright ? 0 : edge * 2)) / rows];
  const [left, upper] = [x0 + (upright ? edge : 0), y0 + (upright ? 0 : edge)];
  for (let j = 0; j < rows; j++) for (let i = j % 2 ? 0 : -1; i <= across; i++) {
    const [x, y] = [left + (i + (j % 2 ? 0.5 : 1)) * stepX, upper + (j + 0.5) * stepY];
    if (x < left + stepX * 0.4 || x > left + (across - 0.4) * stepX) continue;
    const now = stage(x, y);
    if (now < 1) continue;
    pen.at(x, y, Math.min(stepX, stepY) * 0.92, (p) => {
      if (p.pixel < 7) p.disc(main, 0, 0, 0.3);
      else if (now < 2) stamp(p, first, ground, ground);
      else stamp(p, main, line, more);
    });
  }
  // The border: a line, and a row of small points
  for (const side of [0, 1]) {
    const n = Math.max(2, Math.round((upright ? h : w) / (edge * 0.8)));
    for (let i = 0; i < n; i++) {
      const a = (i + 0.5) / n;
      const [x, y] = upright ? [side ? x1 - edge * 0.5 : x0 + edge * 0.5, y0 + a * h] : [x0 + a * w, side ? y1 - edge * 0.5 : y0 + edge * 0.5];
      const now = stage(x, y);
      if (now < 1) continue;
      const [long, half] = [edge * 0.34, edge * 0.3];
      if (now > 1) pen.facet(more, ...(upright ? [[x - half, y - long], [x + half, y], [x - half, y + long]] : [[x - long, y + half], [x, y - half], [x + long, y + half]]) as Dot[]);
      const inner = side ? -edge * 0.5 : edge * 0.5;
      if (upright) pen.line(main, edge * 0.14, [x + inner, y - h / n / 2], [x + inner, y + h / n / 2]);
      else pen.line(main, edge * 0.14, [x - w / n / 2, y + inner], [x + w / n / 2, y + inner]);
    }
  }
}

/** A length over a rope, from y = 0 down */
function hung(pen: Pen, yard: Yard, cloth: Cloth, w: number, h: number, own: readonly number[], stage: number) {
  const { look } = yard;
  const wave = (own[0] - 0.5) * 0.06;
  const trace = (c: Ctx) => {
    c.moveTo(-w / 2, 0.01);
    c.lineTo(w / 2, 0.01);
    c.quadraticCurveTo(w / 2 + 0.03 + wave, h * 0.5, w / 2 + wave, h);
    c.quadraticCurveTo(w * 0.25, h + 0.045, 0, h + 0.008);
    c.quadraticCurveTo(-w * 0.25, h - 0.03, -w / 2 + wave, h + 0.012);
    c.quadraticCurveTo(-w / 2 - 0.02 + wave, h * 0.5, -w / 2, 0.01);
  };
  pen.form(cloth.ground, trace);
  pen.clip(trace, () => {
    if (stage > 0) printed(pen, yard, cloth, [-w / 2 - 0.01, 0.0, w / 2 + 0.02, h], () => stage, true);
    pen.flat(cloth.more, -w / 2 - 0.1, h - 0.05, w + 0.2, 0.024);
    // Folds
    for (const [x, wide] of [[-0.24 + own[1] * 0.1, 0.07], [0.12 + own[1] * 0.1, 0.1]] as const) pen.facet(yard.shade, [x * w * 1.6, -0.1], [x * w * 1.6 + wide * 0.5, -0.1], [x * w * 1.6 + wide + wave, h + 0.1], [x * w * 1.6 - wide * 0.2 + wave, h + 0.1]);
  });
  // What hangs over the other side
  pen.form(deep(look, cloth.ground, 0.2), (c) => {
    c.moveTo(-w / 2 - 0.008, -0.022);
    c.lineTo(w / 2 + 0.008, -0.022);
    c.lineTo(w / 2 - 0.004, 0.075 + own[2] * 0.05);
    c.quadraticCurveTo(0, 0.11, -w / 2 + 0.006, 0.06 + own[2] * 0.06);
    c.closePath();
  });
}

/** One wooden block with a grip, its face to the ground */
function woodBlock(pen: Pen, yard: Yard, color: string) {
  pen.box(yard.wood, -0.03, -0.12, 0.06, 0.08, 0.02);
  pen.box(yard.wood, -0.075, -0.06, 0.15, 0.06, 0.012);
  pen.flat(color, -0.07, -0.012, 0.14, 0.02);
}

/** A block stands on its edge and shows what is cut into it */
function blockFace(pen: Pen, yard: Yard, k: number, x: number, y: number, size: number) {
  const { wood, dark, cloths } = yard;
  pen.box(wood, x - size / 2, y - size, size, size, size * 0.14);
  const color = nth(cloths, k * 3).ground;
  pen.at(x, y - size / 2, size * 0.84, (p) => {
    if (p.pixel > 9) nth(BLOCKS, k)(p, distinct(wood, [color, dark], 60), wood, dark);
  });
}

function dyePot(pen: Pen, yard: Yard, color: string, size: number, fire = false) {
  const { look, copper, hues } = yard;
  pen.at(0, 0, size, (p) => {
    if (fire) {
      for (const [x, r] of [[-0.12, 0.09], [0.04, 0.12], [0.15, 0.08]]) p.blob(x > 0.1 ? hues.gold : hues.red, [[x - r * 0.6, 0.02], [x - r * 0.4, -r], [x, -r * 2], [x + r * 0.5, -r * 0.9], [x + r * 0.6, 0.02]], 0);
      for (const s of [-1, 1]) p.box(yard.dark, s * 0.2 - 0.05, -0.1, 0.1, 0.12, 0.02);
    }
    const y = fire ? -0.1 : 0;
    p.form(copper, (c) => {
      c.moveTo(-0.26, y - 0.34);
      c.bezierCurveTo(-0.36, y - 0.14, -0.24, y, -0.1, y);
      c.lineTo(0.1, y);
      c.bezierCurveTo(0.24, y, 0.36, y - 0.14, 0.26, y - 0.34);
      c.closePath();
    });
    p.curve(light(look, copper, 0.4), 0.026, [[-0.24, y - 0.24], [-0.24, y - 0.12], [-0.16, y - 0.05]]);
    p.ball(light(look, copper, 0.24), 0, y - 0.35, 0.29, 0.085);
    p.disc(color, 0, y - 0.35, 0.235, 0.058);
    p.curve(light(look, color, 0.4), 0.016, [[-0.12, y - 0.36], [0.0, y - 0.38], [0.12, y - 0.35]]);
  });
}

function pile(pen: Pen, yard: Yard, k: number, n: number, w = 0.34) {
  for (let i = 0; i < n; i++) {
    const { ground, more } = nth(yard.cloths, k + i * 2);
    const x = ((i * 7) % 3 - 1) * 0.012;
    pen.box(ground, x - w / 2, -0.062 * (i + 1), w, 0.06, 0.024);
    pen.flat(more, x - w * 0.3, -0.062 * (i + 1) + 0.008, w * 0.1, 0.044);
    pen.flat(more, x + w * 0.2, -0.062 * (i + 1) + 0.008, w * 0.05, 0.044);
  }
}

function neem(pen: Pen, yard: Yard, own: readonly number[]) {
  const { look, dark, leaf, hues } = yard;
  pen.limb(dark, [[0, 0.02], [0.02, -0.4], [-0.02, -0.8]], [0.09, 0.055, 0.045]);
  pen.limb(dark, [[0.01, -0.5], [0.2, -0.78]], [0.035, 0.02]);
  pen.limb(dark, [[0.01, -0.6], [-0.2, -0.86]], [0.035, 0.02]);
  for (const [i, [x, y, r]] of ([[-0.36, -0.9, 0.24], [0.36, -0.92, 0.25], [-0.14, -1.12, 0.28], [0.18, -1.16, 0.26], [0.0, -0.9, 0.24]] as const).entries()) pen.ball(i % 2 ? leaf : deep(look, leaf, 0.12), x, y, r, r * 0.84);
  // Leaves hang in small feathers
  for (let i = 0; i < 18; i++) {
    const [x, y] = [-0.5 + (i % 5) * 0.23 + (Math.floor(i / 5) % 2) * 0.1 + Math.sin(i * 5.3 + own[0] * 6) * 0.03, -1.32 + Math.floor(i / 5) * 0.16 + Math.sin(i * 3.1) * 0.03];
    if (Math.hypot(x / 0.56, (y + 1.06) / 0.34) > 0.95) continue;
    pen.curve(light(look, leaf, 0.3), 0.013, [[x, y], [x + 0.04, y + 0.06], [x + 0.03, y + 0.14]]);
    for (const s of [-1, 1]) for (const t of [0.04, 0.09]) pen.line(light(look, leaf, 0.3), 0.016, [x + 0.03, y + t], [x + 0.03 + s * 0.045, y + t + 0.03]);
  }
  for (const [x, y, face] of [[-0.2, -1.36, 1], [0.34, -1.14, -1]] as const) if (own[1] > 0.3) pen.at(x, y, 0.24, (p) => {
    p.blob(hues.green, [[-0.05, -0.36], [0.14, -0.28], [0.14, -0.02], [0.0, 0.16], [-0.12, 0.44], [-0.16, 0.08], [-0.14, -0.2]], 0.05);
    p.facet(hues.red, [0.12, -0.28], [0.26, -0.2], [0.12, -0.12]);
    p.disc(look.ink, 0.04, -0.23, 0.035);
  }, 0, face < 0);
}

// ── People and animals ─────────

interface Place { yard: Yard; own: readonly number[]; k: number; who: (i: number, change?: Partial<Wear>) => Wear }

function cat(pen: Pen, color: string, look: Look) {
  const dark = distinct(color, [look.ink, look.pale], 60);
  pen.limb(color, [[0.12, -0.06], [0.24, -0.12], [0.22, -0.26]], [0.03, 0.026, 0.02]);
  pen.blob(color, [[-0.1, 0], [-0.1, -0.2], [0.0, -0.28], [0.12, -0.16], [0.15, 0]]);
  pen.blob(color, [[-0.18, -0.26], [-0.17, -0.4], [-0.1, -0.35], [-0.02, -0.35], [0.05, -0.4], [0.06, -0.26], [-0.06, -0.18]]);
  for (const x of [-0.12, 0.0]) pen.arc(dark, 0.014, x, -0.28, 0.022, 0.2, Math.PI - 0.2);
  pen.facet(dark, [-0.075, -0.25], [-0.045, -0.25], [-0.06, -0.235]);
}

type Act = readonly [room: number, draw: (pen: Pen, place: Place) => void];
const TALL = 0.76;

const ACTS: readonly Act[] = [
  [1.3, (pen, { yard, k, who }) => { // The cow has a flower print now, and somebody holds the block behind the back
    const { hues, look, white, dark } = yard;
    const coat = look.night ? lerpColor(white, look.ink, 0.12) : lerpColor(white, hues.gold, 0.12);
    const hoof = lerpColor(dark, look.ink, 0.4);
    for (const [x, far] of [[-0.3, 1], [0.2, 1], [-0.38, 0], [0.12, 0]] as const) {
      pen.limb(far ? deep(look, coat, 0.16) : coat, [[x, -0.34], [x + 0.01, -0.03]], [0.055, 0.042]);
      pen.box(hoof, x - 0.04, -0.05, 0.095, 0.05, 0.014);
    }
    pen.limb(coat, [[-0.46, -0.52], [-0.56, -0.36], [-0.54, -0.2]], [0.022, 0.016, 0.014]);
    pen.disc(hoof, -0.54, -0.17, 0.034, 0.05);
    pen.blob(coat, [[-0.48, -0.5], [-0.3, -0.63], [-0.02, -0.58], [0.12, -0.7], [0.27, -0.6], [0.32, -0.4], [0.16, -0.27], [-0.2, -0.25], [-0.44, -0.3]]);
    for (const [i, [x, y]] of ([[-0.34, -0.46], [-0.15, -0.44], [0.04, -0.42]] as const).entries()) pen.at(x, y, 0.2, (p) => BLOCKS[4](p, i === 1 ? hues.red : hues.blue, white, i === 1 ? hues.gold : hues.pink));
    pen.blob(coat, [[0.24, -0.62], [0.36, -0.76], [0.5, -0.74], [0.6, -0.56], [0.56, -0.46], [0.42, -0.48], [0.3, -0.42]]);
    pen.blob(lerpColor(coat, hues.pink, 0.4), [[0.5, -0.6], [0.62, -0.56], [0.6, -0.46], [0.5, -0.46]]);
    for (const s of [0, 1]) pen.curve(hues.gold, 0.034, [[0.36 + s * 0.09, -0.74], [0.32 + s * 0.12, -0.84], [0.38 + s * 0.12, -0.91]]);
    pen.blob(coat, [[0.34, -0.7], [0.22, -0.72], [0.2, -0.64], [0.32, -0.63]]);
    pen.disc(look.ink, 0.47, -0.65, 0.018, 0.022);
    for (let i = 0; i < 6; i++) pen.disc(nth([hues.gold, hues.red], i), 0.2 + i * 0.036, -0.46 + Math.sin(i * 0.62) * 0.07, 0.034);
    pen.at(-0.74, 0, TALL * 0.8, (p) => drawPerson(p, who(0, { child: true, hat: 'none' }), { hip: [0, -0.44], neck: [0.02, -0.74], hands: [[-0.14, -0.46], [-0.16, -0.5]], feet: [[-0.06, 0], [0.07, 0]], face: 1, mood: 'laugh' }, { held: [null, (h) => h.at(0, 0.05, 1.2, (b) => woodBlock(b, yard, hues.blue))] }));
    pen.at(0.68, 0, 0.6, (p) => pile(p, yard, k, 3));
  }],
  [0.86, (pen, { yard, who }) => { // One blue foot
    const { hues, look } = yard;
    const child = who(1, { child: true, legs: 'shorts', hat: 'none' });
    const blue = look.single ? distinct(child.skin, [look.ink, look.pale], 60) : hues.blue;
    for (let i = 0; i < 4; i++) pen.at(-0.42 + i * 0.13, 0.03 + (i % 2) * 0.02, 1, (p) => {
      p.disc(blue, 0, 0, 0.034, 0.02);
      for (let t = 0; t < 3; t++) p.disc(blue, 0.045, -0.014 + t * 0.013, 0.009);
    });
    pen.at(-0.5, -0.02, 0.44, (p) => dyePot(p, yard, blue, 1));
    pen.at(0.16, 0, TALL * 0.86, (p) => {
      p.limb(child.skin, [[-0.0, -0.42], [0.12, -0.24], [0.2, -0.16]], [0.045, 0.036, 0.028]);
      drawPerson(p, { ...child, shoe: child.skin }, { hip: [0, -0.44], neck: [0.0, -0.74], hands: [[-0.26, -0.8], [0.26, -0.78]], feet: [[0.0, -0.02], [0.24, -0.18]], face: 1, mood: 'laugh' });
      p.blob(blue, [[0.2, -0.24], [0.27, -0.2], [0.37, -0.22], [0.38, -0.15], [0.22, -0.13]]);
    });
  }],
  [1.3, (pen, { yard, k, who, own }) => { // Two fold a long length
    const cloth = nth(yard.cloths, k);
    for (const s of [-1, 1]) pen.at(s * 0.56, 0, TALL, (p) => drawPerson(p, who(s + 3), { hip: [0, -0.45], neck: [-0.03, -0.78], hands: [[0.24, -0.72], [0.26, -0.66]], feet: [[-0.09, 0], [0.09, 0]], face: 1 }), 0, s > 0);
    const trace = (c: Ctx) => {
      c.moveTo(-0.38, -0.56);
      c.quadraticCurveTo(0, -0.42, 0.38, -0.56);
      c.lineTo(0.37, -0.16);
      c.quadraticCurveTo(0, 0.0, -0.37, -0.16);
      c.closePath();
    };
    pen.form(cloth.ground, trace);
    pen.clip(trace, () => {
      printed(pen, yard, cloth, [-0.38, -0.54, 0.38, -0.02], () => (own[2] < yard.prints ? 2 : 1), true);
      pen.facet(yard.shade, [-0.05, -0.6], [0.02, -0.6], [0.05, 0.1], [-0.08, 0.1]);
    });
  }],
  [0.8, (pen, { yard, k, who }) => { // Stirs the dye
    const { hues, wood } = yard;
    const color = nth([hues.red, hues.blue, hues.gold, hues.green], k);
    pen.at(-0.22, -0.02, TALL, (p) => drawPerson(p, who(2), { hip: [0, -0.45], neck: [0.06, -0.77], hands: [[0.24, -0.72], [0.28, -0.86]], feet: [[-0.1, 0], [0.08, 0]], face: 1, mood: 'shut' }));
    pen.line(wood, 0.034, [-0.02, -0.76], [0.24, -0.3]);
    pen.at(0.22, 0.02, 0.86, (p) => dyePot(p, yard, color, 1, true));
    for (const s of [0, 1]) pen.curve(withAlpha(yard.white, 0.6), 0.024, [[0.16 + s * 0.14, -0.46], [0.12 + s * 0.14, -0.56], [0.2 + s * 0.14, -0.66], [0.15 + s * 0.14, -0.78]]);
  }],
  [0.62, (pen, { yard, k, who }) => { // The whole order goes on one head
    pen.at(0, 0, TALL, (p) => {
      drawPerson(p, who(4, { hat: 'none', style: 2 }), { hip: [0, -0.45], neck: [0, -0.78], hands: [[-0.02, -1.02], [0.15, -1.02]], feet: [[-0.13, -0.01], [0.13, 0]], face: 1 });
      p.at(0.03, -0.98, 0.98, (q) => pile(q, yard, k, 5));
    });
  }],
  [1.0, (pen, { yard, k, who }) => { // The block carver
    const { wood, look, hues } = yard;
    pen.at(-0.14, 0, TALL, (p) => drawPerson(p, who(5, { style: 6, legs: 'trousers', hat: 'turban' }), { hip: [-0.08, -0.1], neck: [0.0, -0.42], hands: [[0.24, -0.2], [0.17, -0.3]], feet: [[0.28, 0], [0.18, 0]], face: 1, mood: 'shut', nod: 0.16 }, { held: [null, (h) => h.line(look.ink, 0.026, [0, -0.06], [0.05, 0.1])] }));
    blockFace(pen, yard, k, 0.14, -0.04, 0.2);
    for (let i = 0; i < 6; i++) pen.arc(wood, 0.014, 0.04 + i * 0.05, 0.02 + (i % 2) * 0.03, 0.02, i, i + 3.4);
    for (let i = 0; i < 3; i++) blockFace(pen, yard, k + i + 1, 0.38 + (i % 2) * 0.17 - (i > 1 ? 0.0 : 0.0), i > 1 ? -0.17 : 0.01, 0.165);
    pen.disc(hues.gold, -0.44, -0.02, 0.05, 0.02);
  }],
  [0.94, (pen, { yard, k }) => { // Shelf with blocks
    const { wood, dark, look } = yard;
    pen.flat(deep(look, dark, 0.2), -0.36, -0.86, 0.72, 0.84);
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) if ((i * 3 + j * 5 + k) % 7) blockFace(pen, yard, i + j * 4 + k, -0.27 + i * 0.18, -0.65 + j * 0.21, 0.15);
    for (let j = 0; j < 5; j++) pen.box(wood, -0.4, -0.86 + j * 0.21, 0.8, 0.035, 0.008);
    for (const s of [-1, 1]) pen.box(wood, s * 0.38 - 0.022, -0.9, 0.044, 0.92, 0.01);
    pen.at(0.05, -0.86, 0.8, (p) => cat(p, lerpColor(dark, look.ink, 0.5), look));
  }],
  [0.94, (pen, { yard, k, who }) => { // A goat likes madder red best
    const { white, look, dark, hues } = yard;
    const cloth = nth(yard.cloths, k + 1);
    const coat = lerpColor(dark, white, 0.72);
    pen.at(0.34, 0, TALL, (p) => drawPerson(p, who(6), { hip: [0.08, -0.45], neck: [0.13, -0.77], hands: [[-0.14, -0.6], [-0.12, -0.56]], feet: [[-0.06, 0], [0.18, 0]], face: -1, mood: 'open' }));
    pen.form(cloth.ground, (c) => {
      c.moveTo(-0.1, -0.44);
      c.lineTo(0.28, -0.5);
      c.lineTo(0.25, -0.2);
      c.quadraticCurveTo(0.06, -0.14, -0.05, -0.3);
      c.closePath();
    });
    for (const [x, y] of [[0.02, -0.37], [0.13, -0.32], [0.2, -0.42]]) pen.at(x, y, 0.1, (p) => nth(BLOCKS, cloth.block)(p, cloth.main, cloth.line, cloth.more));
    for (const x of [-0.5, -0.24]) pen.limb(coat, [[x, -0.24], [x, -0.02]], [0.034, 0.024]);
    pen.blob(coat, [[-0.6, -0.34], [-0.36, -0.42], [-0.18, -0.36], [-0.18, -0.2], [-0.56, -0.18]]);
    pen.blob(coat, [[-0.26, -0.36], [-0.22, -0.54], [-0.12, -0.56], [-0.03, -0.44], [-0.08, -0.38], [-0.18, -0.3]]);
    pen.curve(dark, 0.026, [[-0.18, -0.55], [-0.24, -0.64], [-0.32, -0.62]]);
    pen.blob(coat, [[-0.2, -0.52], [-0.32, -0.48], [-0.22, -0.44]]);
    pen.disc(look.ink, -0.13, -0.48, 0.015);
    pen.facet(coat, [-0.1, -0.38], [-0.05, -0.39], [-0.08, -0.28]);
    pen.disc(hues.gold, -0.17, -0.3, 0.026);
  }],
  [0.66, (pen, { yard, who }) => { // Tea for everybody
    const { copper, white, hues, look } = yard;
    pen.at(0, 0, TALL, (p) => drawPerson(p, who(7, { hat: 'cap' }), { hip: [0, -0.45], neck: [0, -0.78], hands: [[-0.24, -0.5], [0.24, -0.62]], feet: [[-0.14, 0], [0.13, 0]], face: 1, mood: 'open' }, { held: [(h) => {
      h.arc(look.ink, 0.018, 0, 0.09, 0.08, Math.PI, TAU);
      h.ball(copper, 0, 0.16, 0.1, 0.085);
      h.limb(copper, [[-0.08, 0.17], [-0.17, 0.1]], [0.024, 0.014]);
    }, (h) => {
      h.box(copper, -0.05, -0.03, 0.26, 0.03, 0.01);
      for (let i = 0; i < 3; i++) {
        h.box(white, -0.03 + i * 0.075, -0.1, 0.052, 0.075, 0.01);
        h.flat(hues.gold, -0.024 + i * 0.075, -0.08, 0.04, 0.045);
      }
    }] }));
  }],
  [1.0, (pen, { yard, own }) => neem(pen, yard, own)],
  [0.8, (pen, { yard, k, who }) => { // Does it suit me?
    const cloth = nth(yard.cloths, k + 3);
    pen.at(0, 0, TALL, (p) => {
      drawPerson(p, who(8, { style: 5, hat: 'none' }), { hip: [0, -0.45], neck: [0, -0.78], hands: [[-0.21, -0.68], [0.21, -0.68]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'laugh' });
      p.at(0, -0.72, 1, (q) => {
        const trace = (c: Ctx) => {
          c.moveTo(-0.23, 0);
          c.quadraticCurveTo(0, 0.1, 0.23, 0);
          c.lineTo(0.2, 0.62);
          c.lineTo(-0.2, 0.62);
          c.closePath();
        };
        q.form(cloth.ground, trace);
        q.clip(trace, () => printed(q, yard, cloth, [-0.22, 0.02, 0.22, 0.6], () => 2, true));
      });
      for (const s of [-1, 1]) p.ball(who(8).skin, s * 0.21, -0.69, 0.032);
    });
  }],
];

// ── Ropes and tables ─────────

// scheme-mode: semantic
export const blockPrinterCourtyard: PatternGenerator = {
  name: 'block-printer-courtyard',
  displayName: 'Block Printer Courtyard',
  description:
    'A courtyard where cloth is printed by hand: long tables, carved blocks, steady hands, and dyed lengths that dry over ropes and roofs. A child has one blue foot, the cow has a flower print, and the cat has walked over the order.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const clothSize = getParam(options, paramDefs, 'clothSize');
    const prints = getParam(options, paramDefs, 'prints');
    const workers = getParam(options, paramDefs, 'workers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.335, 82);
    const scene = rolls(forkRand(rand), 10);
    const deck = forkRand(rand);
    const ropeAt = forkPlaces(rand);
    const tableAt = forkPlaces(rand);
    const actAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const shuffle = <T,>(list: readonly T[]): T[] => list.map((item) => ({ item, roll: deck() })).sort((a, b) => a.roll - b.roll).map(({ item }) => item);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const at = (hue: number, level: number) => near(look, hue, level);

    const dim = night ? 0.88 : 1;
    const hues = { red: at(8, 0.48 * dim), blue: at(214, 0.38 * dim), gold: at(44, 0.74 * dim), green: at(150, 0.46 * dim), pink: at(345, 0.68 * dim), plum: at(290, 0.4 * dim), teal: at(178, 0.52 * dim) };
    const white = night ? lerpColor(pale, ink, 0.08) : pale;
    const wood = lerpColor(lerpColor(hues.gold, hues.red, 0.4), lerpColor(ink, pale, 0.45), single ? 0.2 : 0.3);
    const dark = lerpColor(wood, ink, 0.5);
    // Two grounds in turn, so that neighbours differ
    const blocks = shuffle(BLOCKS.map((_, i) => i));
    const { red, blue, gold, green, pink, plum, teal } = hues;
    const cloths: Cloth[] = ([
      [blue, white, gold], [white, red, green], [red, white, gold], [gold, red, white], [teal, white, gold], [white, blue, red], [plum, pink, gold],
      [pink, red, white], [green, white, gold], [white, green, pink], [blue, pink, white], [gold, blue, white], [red, gold, white], [white, plum, gold],
    ] as const).map(([ground, main, more], i) => ({ ground, main: distinct(ground, [main, white, ink], 70), line: ground, more: distinct(ground, [more, white, ink], 60), block: blocks[i % blocks.length] }));
    const order = shuffle(cloths);
    const sand = night ? toned(look, at(28, 0.3), 0.2) : lerpColor(light(look, gold, 0.55), hues.red, 0.06);
    const yard: Yard = {
      look, cloths: order, hues, white, wood, dark, sand,
      copper: lerpColor(lerpColor(hues.red, gold, 0.5), ink, night ? 0.05 : 0.18),
      leaf: lerpColor(green, gold, 0.22),
      shade: withAlpha(ink, night ? 0.2 : 0.1),
      cell: 0.215 * clothSize ** 1.4, prints,
    };
    const walls = night
      ? [toned(look, at(345, 0.3), 0.3), toned(look, at(214, 0.3), 0.27), toned(look, at(44, 0.4), 0.32)]
      : [light(look, pink, 0.35), light(look, teal, 0.55), light(look, red, 0.45), light(look, gold, 0.3)];
    const floor = night ? toned(look, at(28, 0.3), 0.15) : lerpColor(sand, wood, 0.13);

    pen.flat(sand, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [TABLE, OPEN] = [1.86, 1.12];
    const pitch = TABLE + OPEN;
    const slide = (scene[0] - 0.5) * pitch;
    const acts = shuffle(ACTS);

    const place = (row: number, col: number, behind: string): Place => {
      const own = rolls(actAt(row, col), 8);
      return {
        yard, own, k: col * 3 + row * 5 + Math.floor(scene[1] * 14),
        who: (i, change = {}) => {
          const mine = rolls(wearAt(row, col, i), 6);
          const wear = wearOf(look, wearAt(row, col, i + 40), behind, [red, blue, gold, green, pink, plum, teal, white]);
          const trim = distinct(wear.top, [gold, white, ink], 70);
          if (mine[0] < 0.45) return { ...wear, legs: 'skirt', low: distinct(wear.skin, [wear.low, wear.top], 70), trim, hat: mine[1] < 0.5 ? 'veil' : 'none', hatColor: distinct(wear.hair, [wear.low, wear.top, gold], 70), style: mine[2] < 0.5 ? 2 : 5, sleeve: 0.45, shoe: wear.skin, ...change };
          return { ...wear, legs: 'trousers', low: distinct(wear.top, [white, lerpColor(white, wood, 0.5), ink], 60), trim, hat: mine[1] < 0.55 ? 'turban' : 'none', style: mine[2] < 0.35 ? 6 : 0, ...change };
        },
      };
    };

        const tableRow = (p: Pen, row: number) => {
      // The house behind, with cloths over the edge of its roof
      const wall = nth(walls, row);
      p.flat(wall, -halfX - 0.1, -1.66, halfX * 2 + 0.2, 0.98);
      p.flat(floor, -halfX - 0.1, -0.7, halfX * 2 + 0.2, 1.0);
      const step = 1.3;
      const doors = scene[2] * step + row * 0.4;
      for (let i = Math.floor((-halfX - doors) / step) - 1; i * step + doors < halfX + 1; i++) {
        const x = i * step + doors;
        p.form(night ? lerpColor(wall, ink, 0.45) : lerpColor(wall, dark, 0.6), (c) => {
          c.moveTo(x - 0.17, -0.68);
          c.lineTo(x - 0.17, -1.1);
          c.quadraticCurveTo(x - 0.17, -1.3, x, -1.38);
          c.quadraticCurveTo(x + 0.17, -1.3, x + 0.17, -1.1);
          c.lineTo(x + 0.17, -0.68);
          c.closePath();
        }, 0);
        p.stroke(lerpColor(wall, white, 0.6), 0.03, (c) => {
          c.moveTo(x - 0.2, -0.68);
          c.lineTo(x - 0.2, -1.1);
          c.quadraticCurveTo(x - 0.2, -1.33, x, -1.43);
          c.quadraticCurveTo(x + 0.2, -1.33, x + 0.2, -1.1);
          c.lineTo(x + 0.2, -0.68);
        });
      }
      p.flat(deep(look, wall, 0.14), -halfX - 0.1, -1.66, halfX * 2 + 0.2, 0.05);
      // More of them dry on the roof
      const wide = 0.98;
      for (let i = Math.floor((-halfX - doors) / wide) - 1; i * wide + doors < halfX + 1; i++) {
        const own = rolls(ropeAt(row, i, 3), 5);
        const cloth = nth(order, i * 5 + row * 3 + 4 + Math.floor(scene[1] * 14));
        p.at(i * wide + doors + own[0] * 0.2, -1.69, 1, (q) => hung(q, yard, cloth, (0.5 + own[1] * 0.26) * clothSize, 0.17 + own[2] * 0.05, own, 0));
      }

      // Lengths on the rope
      const swing = 1.8;
      const ropeY = (x: number) => -1.42 + 0.05 * Math.sin((x / swing) * Math.PI) ** 2;
      const room = 0.72 * clothSize;
      const lead = scene[3] * room + row * 0.31;
      const [i0, i1] = [Math.floor((-halfX - lead) / room) - 1, Math.ceil((halfX - lead) / room) + 1];
      p.stroke(dark, 0.02, (c) => {
        const from = Math.floor(-halfX / 0.1) - 1;
        for (let i = from; i * 0.1 < halfX + 0.1; i++) c.lineTo(i * 0.1, ropeY(i * 0.1));
      });
      for (let i = i0; i <= i1; i++) {
        const own = rolls(ropeAt(row, i), 7);
        const x = i * room + lead + (own[0] - 0.5) * 0.08;
        const cloth = nth(order, i * 3 + row * 5 + Math.floor(scene[1] * 14));
        const free = wrapIndex(i + row * 3, 6);
        p.at(x, ropeY(x), 1, (q) => {
          if (free === 0) { // A baby sleeps in the last one
            q.form(cloth.ground, (c) => {
              c.moveTo(-0.27, 0);
              c.bezierCurveTo(-0.3, 0.3, -0.18, 0.5, 0, 0.5);
              c.bezierCurveTo(0.18, 0.5, 0.3, 0.3, 0.27, 0);
              c.quadraticCurveTo(0, 0.42, -0.27, 0);
              c.closePath();
            });
            const skin = pick(look.skins, own[4]);
            q.at(-0.05, 0.24, 0.105, (h) => drawHead(h, { skin, hair: distinct(skin, [pick(look.hairs, own[5]), ink], 60), style: 0, hat: 'none', hatColor: gold }, 0, 'sleep'), -0.3);
            q.form(deep(look, cloth.ground, 0.1), (c) => {
              c.moveTo(-0.25, 0.14);
              c.bezierCurveTo(-0.18, 0.36, 0.14, 0.4, 0.26, 0.12);
              c.bezierCurveTo(0.27, 0.36, 0.16, 0.5, 0, 0.5);
              c.bezierCurveTo(-0.16, 0.5, -0.26, 0.36, -0.25, 0.14);
              c.closePath();
            });
            for (const [bx, by] of [[-0.12, 0.38], [0.02, 0.41], [0.15, 0.34]]) q.at(bx, by, 0.11, (b) => nth(BLOCKS, cloth.block)(b, cloth.main, cloth.line, cloth.more));
          } else {
            hung(q, yard, cloth, room * (0.82 + own[1] * 0.1), (0.68 + own[2] * 0.16) * clothSize, own.slice(3), own[6] < prints ? 2 : own[6] < prints + 0.08 ? 1 : 0);
            for (const s of [-1, 1]) q.box(wood, s * room * 0.33 - 0.014, -0.05, 0.028, 0.07, 0.006);
          }
        });
      }

      // The tables
      const long = 3.7;
      const gap = 0.86;
      const total = long + gap;
      const start = -((((row * 0.382 + scene[4]) % 1) + 1) % 1) * total;
      const deepTop = 0.44 * (0.7 + clothSize * 0.3);
      for (let lap = Math.floor((-halfX - 1 - start) / total); start + lap * total < halfX + 1; lap++) {
        const own = rolls(tableAt(row, lap), 8);
        const x0 = start + lap * total;
        const cloth = nth(order, lap * 5 + row * 3 + 1 + Math.floor(scene[1] * 14));
        const here = place(row, lap * 20 + 500, wall);
        // How far the first and the second colour have come
        const second = x0 + long * (0.14 + prints * 0.38 + own[0] * 0.08);
        const first = x0 + long * (0.34 + prints * 0.48 + own[1] * 0.06);
        const top = -0.2 - deepTop;
        const spots: readonly (readonly [number, number, string])[] = [[second, 0, cloth.more], [first, 1, cloth.main], [x0 + long * 0.1, 2, cloth.main]];
        for (const [x, i] of spots) {
          if (i > 1 && own[2] > workers) continue;
          p.at(x, -0.32, 0.78, (q) => drawPerson(q, here.who(i), i > 1
            ? { hip: [0, -0.45], neck: [0, -0.78], hands: [[-0.17, -0.52], [0.17, -0.52]], feet: [[-0.05, 0], [0.05, 0]], face: 0, mood: 'smile' }
            : { hip: [-0.05, -0.45], neck: [0.0, -0.77], hands: [[0.08, -0.4], [0.16, -0.4]], feet: [[-0.05, 0], [0.05, 0]], face: 1, mood: 'shut', nod: 0.2 }));
        }
        for (const x of [x0 + 0.16, x0 + long / 2, x0 + long - 0.16]) p.box(dark, x - 0.04, -0.2, 0.08, 0.3, 0.012);
        p.box(wood, x0 - 0.05, top - 0.012, long + 0.1, deepTop + 0.05, 0.02);
        const stage = (x: number) => (x < second ? 2 : x < first ? 1 : 0);
        const area = (c: Ctx) => c.rect(x0, top, long, deepTop);
        p.form(cloth.ground, area);
        p.clip(area, () => printed(p, yard, cloth, [x0, top, x0 + long, top + deepTop], stage));
        // The part that hangs over the edge
        const drop = (c: Ctx) => {
          c.moveTo(x0, -0.2);
          c.lineTo(x0 + long, -0.2);
          for (let i = 12; i >= 0; i--) c.lineTo(x0 + (long * i) / 12, -0.045 + (i % 2) * 0.018);
          c.closePath();
        };
        const face = { ...cloth, ground: deep(look, cloth.ground, 0.13) };
        p.form(face.ground, drop);
        p.clip(drop, () => {
          for (let x = x0 + 0.05; x < x0 + long; x += 0.1) if (stage(x) > 0) p.facet(stage(x) > 1 ? cloth.more : cloth.main, [x - 0.042, -0.07], [x, -0.14], [x + 0.042, -0.07]);
          p.line(cloth.main, 0.016, [x0, -0.16], [first, -0.16]);
        });
        // Hands and blocks lie on the cloth
        for (const [x, i, color] of spots) {
          if (i > 1) continue;
          const wear = here.who(i);
          const arm = (from: Dot, to: Dot) => {
            p.limb(wear.skin, [from, to], [0.026, 0.02]);
            p.ball(wear.skin, ...to, 0.027);
          };
          p.at(x + 0.12, top + 0.17, 1.2, (q) => woodBlock(q, yard, color));
          arm([x + 0.05, top - 0.01], [x + 0.1, top + 0.045]);
          arm([x + 0.15, top - 0.01], [x + 0.15, top + 0.05]);
          // The tray with colour
          p.box(wood, x + 0.34, top + 0.06, 0.24, 0.15, 0.02);
          p.box(color, x + 0.36, top + 0.078, 0.2, 0.114, 0.012);
        }
        if (own[3] < 0.55) { // The cat has walked over the order
          const cx = x0 + long * 0.93;
          for (let i = 0; i < 9; i++) {
            const [px, py] = [cx - 0.2 - i * 0.115, top + 0.24 + (i % 2) * 0.07 + Math.sin(i * 0.7) * 0.05];
            const color = distinct(cloth.ground, [cloth.main, ink], 60);
            p.disc(color, px, py, 0.022, 0.018);
            for (let t = 0; t < 3; t++) p.disc(color, px + 0.026, py - 0.02 + t * 0.02, 0.009);
          }
          p.at(cx, top + 0.3, 0.8, (q) => cat(q, own[4] < 0.5 ? lerpColor(gold, red, 0.35) : lerpColor(ink, pale, night ? 0.7 : 0.25), look));
        } else p.at(x0 + long * 0.92, top + 0.24, 0.9, (q) => pile(q, yard, lap + row, 4));

        // In front, and between two tables
        const front = [0.18, 0.44, 0.7, 0.9];
        for (const [i, share] of front.entries()) p.at(x0 + long * share, 0.12, 1, (q) => {
          const what = wrapIndex(i + lap + row + Math.floor(own[5] * 5), 5);
          if (what === 0) dyePot(q, yard, nth([blue, red, gold, green], i + lap), 0.62);
          else if (what === 1) for (let j = 0; j < 4; j++) blockFace(q, yard, j + i * 4 + lap, -0.17 + j * 0.115, 0, 0.11 + (j % 2) * 0.03);
          else if (what === 2) for (const s of [-1, 1]) q.at(s * 0.15, 0, 1, (r) => dyePot(r, yard, nth([green, plum, blue, red], i + s), 0.42));
          else if (what === 3) q.at(0, 0, 0.85, (r) => pile(r, yard, i + lap * 3, 3));
        });
      }
      for (let lap = Math.floor((-halfX - 1 - start) / total); start + (lap + 1) * total - gap / 2 < halfX + 1; lap++) {
        const [, draw] = nth(acts, lap + row * 5 + 1);
        p.at(start + (lap + 1) * total - gap / 2, 0.1, 0.92, (q) => draw(q, place(row, lap, floor)));
      }
    };

    // ── The open part of the yard ─────────
    const openRow = (p: Pen, row: number) => {
      // Long lengths lie in the sun
      const room = 2.3 * clothSize;
      const lead = scene[5] * room + row * 0.7;
      for (let i = Math.floor((-halfX - 2 - lead) / room); i * room + lead < halfX + 2; i++) {
        const own = rolls(ropeAt(row, i, 7), 6);
        const cloth = nth(order, i * 4 + row * 3 + 2 + Math.floor(scene[1] * 14));
        const [x, w, high, lean] = [i * room + lead, room * 0.9, 0.46 * clothSize, -0.34];
        const area = (c: Ctx) => {
          c.moveTo(x - w / 2 - lean * high, -0.82);
          c.lineTo(x + w / 2 - lean * high, -0.82);
          c.lineTo(x + w / 2, -0.82 + high);
          c.lineTo(x - w / 2, -0.82 + high);
          c.closePath();
        };
        p.form(cloth.ground, area);
        p.clip(area, () => {
          const c = p.ctx;
          c.save();
          c.transform(1, 0, lean, 1, -lean * (-0.82 + high), 0);
          printed(p, yard, cloth, [x - w / 2, -0.82, x + w / 2, -0.82 + high], () => (own[1] < prints ? 2 : own[1] < prints + 0.12 ? 1 : 0));
          c.restore();
        });
        for (const s of [-1, 1]) p.ball(lerpColor(ink, pale, 0.5), x + s * (w / 2 - 0.05), -0.84 + high, 0.05, 0.035);
      }
      const busy = acts.reduce((sum, [wide]) => sum + wide * 0.96, 0);
      const begin = -((((row * 0.618 + scene[6]) % 1) + 1) % 1) * busy;
      for (let lap = Math.floor((-halfX - 1 - begin) / busy); begin + lap * busy < halfX + 1; lap++) {
        let x = begin + lap * busy;
        acts.forEach(([wide, draw], i) => {
          const here = place(row, lap * 20 + i, sand);
          const middle = x + (wide * 0.96) / 2;
          x += wide * 0.96;
          if (Math.abs(middle) > halfX + 0.9 || here.own[7] > workers * 1.08) return;
          p.at(middle, 0.02 + here.own[6] * 0.05, 1, (q) => draw(q, here));
        });
      }
    };

    for (let row = Math.floor((-halfY - slide) / pitch) - 1; row * pitch + slide - 1.7 < halfY; row++) {
      pen.at(0, row * pitch + slide, 1, (p) => tableRow(p, row));
      pen.at(0, row * pitch + slide + OPEN + 0.1, 1, (p) => openRow(p, row));
    }
    ctx.restore();
  },
};
