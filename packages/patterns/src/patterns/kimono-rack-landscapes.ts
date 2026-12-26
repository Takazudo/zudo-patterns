import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'robeSize', label: 'Robe Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'scenery', label: 'Scenery', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'folds', label: 'Folds', min: 0, max: 1, step: 0.05, defaultValue: 0.45 },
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

// ── The landscapes. A robe is 2 wide and 1.62 long, its shoulders are at y = 0. ─────────

interface House {
  look: Look;
  hues: Record<'red' | 'blue' | 'gold' | 'green' | 'pink' | 'plum' | 'teal' | 'sky' | 'orange' | 'leaf', string>;
  deepBlue: string;
  white: string;
  wood: string;
  lacquer: string;
  /** How much of the small things is there, 0 to 1 */
  more: number;
}

type View = (pen: Pen, house: House) => void;

const land = (pen: Pen, color: string, ...points: Dot[]) => pen.form(color, (c) => {
  c.moveTo(-1.2, 1.9);
  c.lineTo(-1.2, points[0][1]);
  for (let i = 0; i < points.length - 1; i++) c.quadraticCurveTo(points[i][0], points[i][1], ...between(points[i], points[i + 1], 0.5));
  c.lineTo(1.2, points[points.length - 1][1]);
  c.lineTo(1.2, 1.9);
  c.closePath();
}, 0);

/** Clouds of mist: round bars that lie on each other */
function mist(pen: Pen, color: string, x: number, y: number, w: number) {
  pen.box(color, x - w / 2, y, w, 0.075, 0.0375, 0);
  pen.box(color, x - w * 0.28, y - 0.07, w * 0.66, 0.075, 0.0375, 0);
  pen.box(color, x - w * 0.36, y + 0.07, w * 0.5, 0.06, 0.03, 0);
}

/** The scales of the sea */
function scales(pen: Pen, color: string, line: string, y0: number, r: number) {
  const n = Math.ceil(1.15 / r);
  for (let j = 0; y0 + j * r * 0.55 < 1.8; j++) for (let i = -n; i <= n; i++) {
    const [x, y] = [(i * 2 + (j % 2)) * r, y0 + j * r * 0.55 + r];
    if (Math.abs(x) > 1.05 + r) continue;
    pen.disc(line, x, y, r);
    pen.disc(color, x, y, r * 0.84);
    pen.disc(line, x, y, r * 0.58);
    pen.disc(color, x, y, r * 0.42);
  }
}

function hut(pen: Pen, wall: string, roof: string, lamp: string, x: number, y: number, s: number) {
  pen.at(x, y, s, (p) => {
    p.flat(wall, -0.34, -0.36, 0.68, 0.37);
    p.flat(lamp, -0.18, -0.26, 0.16, 0.16);
    p.flat(lamp, 0.06, -0.26, 0.16, 0.27);
    p.blob(roof, [[-0.54, -0.28], [-0.26, -0.44], [-0.12, -0.74], [0.12, -0.74], [0.26, -0.44], [0.54, -0.28], [0, -0.35]], 0);
  });
}

function goose(pen: Pen, body: string, dark: string, x: number, y: number, s: number, up: number) {
  pen.at(x, y, s, (p) => {
    p.blob(dark, [[-0.08, -0.02], [-0.24, -0.34 * up], [-0.52, -0.5 * up], [-0.2, -0.02 + (up < 0 ? 0.1 : 0)], [0.1, 0.03]], 0);
    p.limb(body, [[-0.42, 0.02], [0, 0.0], [0.3, -0.06], [0.56, -0.05]], [0.05, 0.12, 0.05, 0.05], 0);
    p.blob(dark, [[0.02, -0.03], [-0.06, -0.42 * up], [-0.3, -0.7 * up], [0.08, -0.36 * up], [0.2, 0.02]], 0);
    p.facet(dark, [0.58, -0.09], [0.72, -0.03], [0.58, 0.0]);
    p.facet(dark, [-0.38, -0.03], [-0.62, -0.04], [-0.56, 0.06], [-0.38, 0.07]);
  });
}

function pine(pen: Pen, trunk: string, leaf: string, x: number, y: number, s: number) {
  pen.at(x, y, s, (p) => {
    p.limb(trunk, [[0, 0], [0.12, -0.3], [-0.06, -0.56], [0.04, -0.9]], [0.08, 0.06, 0.05, 0.03], 0);
    p.limb(trunk, [[0.08, -0.36], [0.42, -0.5]], [0.04, 0.02], 0);
    p.limb(trunk, [[-0.04, -0.52], [-0.38, -0.66]], [0.04, 0.02], 0);
    for (const [bx, by, r] of [[0.46, -0.52, 0.26], [-0.42, -0.7, 0.26], [0.06, -0.96, 0.32]]) for (const [dx, dy, k] of [[-0.6, 0.12, 0.62], [0.6, 0.12, 0.62], [0, 0, 0.8]]) p.disc(leaf, bx + dx * r, by + dy * r, r * k, r * k * 0.62);
  });
}

const blossom = (pen: Pen, color: string, heart: string, x: number, y: number, r: number) => {
  for (let i = 0; i < 5; i++) pen.disc(color, ...polar(r * 0.62, i * 1.257 + x * 7, x, y), r * 0.46);
  pen.disc(heart, x, y, r * 0.24);
};

const VIEWS: readonly View[] = [
  (pen, { hues, white, look, wood, more }) => { // A river from sleeve to sleeve
    const water = hues.blue;
    pen.flat(light(look, hues.leaf, 0.3), -1.2, -0.1, 2.4, 2);
    land(pen, hues.leaf, [-1.2, 0.5], [-0.6, 0.24], [0, 0.5], [0.6, 0.3], [1.2, 0.46]);
    const river = (color: string, wide: number, off: number) => pen.limb(color, [[-1.2, 0.24 + off], [-0.62, 0.36 + off], [-0.2, 0.66 + off], [0.24, 0.76 + off], [0.58, 0.44 + off], [1.2, 0.36 + off]], [wide * 0.8, wide, wide * 1.1, wide * 1.1, wide, wide * 0.8], 0);
    river(white, 0.19, 0);
    river(water, 0.165, 0);
    for (const o of [-0.06, 0.04]) pen.curve(light(look, water, 0.5), 0.018, [[-1.1, 0.25 + o], [-0.62, 0.37 + o], [-0.2, 0.66 + o], [0.24, 0.76 + o], [0.58, 0.44 + o], [1.1, 0.37 + o]]);
    land(pen, hues.green, [-1.2, 1.2], [-0.4, 1.02], [0.2, 1.26], [1.2, 1.1]);
    pen.curve(hues.red, 0.05, [[-0.5, 0.74], [-0.24, 0.44], [0.06, 0.56]]);
    for (let i = 0; i < 6; i++) pen.line(hues.red, 0.016, [-0.42 + i * 0.09, 0.6 - Math.sin((i + 0.5) * 0.52) * 0.12], [-0.42 + i * 0.09, 0.5 - Math.sin((i + 0.5) * 0.52) * 0.12]);
    pen.blob(wood, [[0.62, 0.42], [0.98, 0.38], [0.9, 0.48], [0.7, 0.5]], 0);
    pen.facet(white, [0.78, 0.42], [0.8, 0.12], [0.96, 0.36]);
    for (const [x, y, s] of [[-0.34, 1.34, 0.34], [0.26, 1.46, 0.42], [-0.02, 1.2, 0.24]].slice(0, 1 + Math.round(more * 2))) pine(pen, wood, light(look, hues.leaf, 0.12), x, y, s);
    if (more > 0.5) hut(pen, white, wood, hues.gold, -0.8, 0.72, 0.26);
  },
  (pen, { hues, white, look, deepBlue, more }) => { // A snowy village on the hem
    pen.flat(deepBlue, -1.2, -0.1, 2.4, 2);
    pen.disc(light(look, hues.gold, 0.45), 0.66, 0.26, 0.15);
    land(pen, lerpColor(deepBlue, white, 0.32), [-1.2, 1.02], [-0.5, 0.7], [0, 0.96], [0.5, 0.66], [1.2, 1.0]);
    land(pen, lerpColor(deepBlue, white, 0.6), [-1.2, 1.1], [-0.2, 1.16], [0.4, 0.98], [1.2, 1.2]);
    const roof = white;
    for (const [i, [x, y, s]] of ([[-0.34, 1.28, 0.4], [0.32, 1.24, 0.36], [0.0, 1.4, 0.44], [-0.42, 1.56, 0.42], [0.42, 1.52, 0.46]] as const).entries()) if (i < 2 + more * 3.2) hut(pen, lerpColor(hues.plum, look.ink, 0.35), roof, hues.gold, x, y, s);
    land(pen, white, [-1.2, 1.52], [-0.3, 1.6], [0.2, 1.52], [1.2, 1.6]);
    for (let i = 0; i < 10 + more * 40; i++) pen.disc(white, -1 + ((i * 0.7549) % 1) * 2, 0.04 + ((i * 0.5698) % 1) * 1.1, 0.014 + (i % 3) * 0.006);
  },
  (pen, { hues, white, look, more }) => { // Geese cross the back
    pen.flat(hues.orange, -1.2, -0.1, 2.4, 2);
    pen.disc(light(look, hues.gold, 0.5), 0.0, 0.5, 0.32);
    mist(pen, light(look, hues.orange, 0.4), -0.6, 0.6, 0.8);
    mist(pen, light(look, hues.orange, 0.4), 0.5, 0.86, 0.7);
    land(pen, lerpColor(hues.plum, hues.orange, 0.25), [-1.2, 1.3], [-0.2, 1.12], [0.3, 1.3], [1.2, 1.2]);
    for (let i = 0; i < 9; i++) {
      const x = -0.52 + i * 0.13;
      pen.curve(hues.plum, 0.02, [[x, 1.7], [x + 0.02, 1.36], [x + 0.08, 1.1 + (i % 3) * 0.08]]);
      pen.limb(light(look, hues.orange, 0.5), [[x + 0.06, 1.18 + (i % 3) * 0.08], [x + 0.13, 1.06 + (i % 3) * 0.08]], [0.012, 0.03], 0);
    }
    const flock = [[0.02, 0.5, 0.46], [-0.42, 0.34, 0.36], [0.46, 0.3, 0.36], [-0.82, 0.22, 0.3], [0.82, 0.62, 0.28], [-0.78, 0.68, 0.26], [0.2, 0.92, 0.26]];
    flock.slice(0, 3 + Math.round(more * 4)).forEach(([x, y, s], i) => goose(pen, white, look.night ? lerpColor(look.ink, hues.plum, 0.3) : lerpColor(look.ink, hues.blue, 0.2), x, y, s, i % 2 ? 1 : -0.7));
  },
  (pen, { hues, white, look, deepBlue, wood, more }) => { // One big wave
    pen.flat(light(look, hues.sky, 0.35), -1.2, -0.1, 2.4, 2);
    mist(pen, white, 0.66, 0.2, 0.6);
    scales(pen, hues.sky, white, 0.86, 0.17);
    const foam = [[-1.2, 0.5], [-0.8, 0.3], [-0.36, 0.2], [0.06, 0.26], [0.32, 0.52], [0.3, 0.66], [0.14, 0.56], [-0.06, 0.62], [-0.14, 0.88], [0.1, 1.2], [0.6, 1.36], [1.2, 1.34], [1.2, 2], [-1.2, 2]] as const;
    pen.blob(white, foam, 0);
    pen.blob(deepBlue, foam.map(([x, y]): Dot => [x - 0.05, y + 0.08]), 0);
    for (let i = 0; i < 4; i++) pen.curve(lerpColor(deepBlue, hues.sky, 0.6), 0.03, [[-1.1, 0.72 + i * 0.13], [-0.6, 0.56 + i * 0.12], [-0.32, 0.72 + i * 0.14], [-0.16, 1.1 + i * 0.13], [0.3, 1.44 + i * 0.1]]);
    for (const [x, y, r] of [[0.32, 0.5, 0.07], [0.3, 0.64, 0.055], [0.17, 0.6, 0.06], [0.42, 0.62, 0.04], [0.02, 0.62, 0.05], [0.4, 0.42, 0.034], [-0.04, 0.72, 0.045]]) pen.disc(white, x, y, r);
    if (more > 0.3) {
      pen.blob(wood, [[0.46, 1.08], [0.9, 1.0], [0.82, 1.14], [0.56, 1.18]], 0);
      for (const x of [0.6, 0.72]) pen.disc(hues.red, x, 1.02, 0.045);
    }
    if (more > 0.6) for (const [x, y] of [[0.7, 0.46], [0.86, 0.56]]) pen.curve(deepBlue, 0.018, [[x - 0.07, y - 0.03], [x, y + 0.01], [x + 0.07, y - 0.04]]);
  },
  (pen, { hues, white, look, more }) => { // The mountain, tea fields at its foot
    pen.flat(light(look, hues.pink, 0.2), -1.2, -0.1, 2.4, 2);
    pen.disc(hues.gold, -0.7, 0.32, 0.15);
    pen.form(hues.blue, (c) => {
      c.moveTo(-1.1, 1.24);
      c.quadraticCurveTo(-0.3, 0.94, -0.13, 0.24);
      c.lineTo(0.13, 0.24);
      c.quadraticCurveTo(0.3, 0.94, 1.1, 1.24);
      c.closePath();
    }, 0);
    pen.poly(white, [[-0.13, 0.23], [0.13, 0.23], [0.26, 0.6], [0.16, 0.53], [0.08, 0.68], [0, 0.54], [-0.09, 0.66], [-0.17, 0.53], [-0.26, 0.6]], 0);
    mist(pen, white, 0.62, 0.72, 0.7);
    mist(pen, white, -0.52, 0.92, 0.6);
    land(pen, hues.leaf, [-1.2, 1.16], [-0.2, 1.08], [0.3, 1.2], [1.2, 1.08]);
    for (let j = 0; j < 4; j++) for (let i = -6; i < 7; i++) pen.disc(i % 2 === j % 2 ? hues.green : deep(look, hues.green, 0.2), i * 0.13 + (j % 2) * 0.06, 1.27 + j * 0.11, 0.075, 0.055);
    if (more > 0.4) for (const [x, y] of [[-0.2, 1.24], [0.26, 1.36], [0.02, 1.5]].slice(0, 1 + Math.round(more * 2))) {
      pen.disc(hues.red, x, y, 0.04, 0.05);
      pen.facet(light(look, hues.gold, 0.4), [x - 0.075, y - 0.03], [x, y - 0.1], [x + 0.075, y - 0.03]);
    }
  },
  (pen, { hues, white, look, wood, more }) => { // A cherry tree holds the whole robe
    pen.flat(light(look, hues.teal, 0.3), -1.2, -0.1, 2.4, 2);
    land(pen, hues.teal, [-1.2, 1.4], [0, 1.3], [1.2, 1.42]);
    const bark = lerpColor(wood, look.ink, 0.45);
    pen.limb(bark, [[-0.3, 1.75], [-0.16, 1.2], [0.1, 0.86], [0.0, 0.5], [0.24, 0.12]], [0.13, 0.09, 0.075, 0.055, 0.03], 0);
    pen.limb(bark, [[0.06, 0.8], [0.46, 0.5], [0.98, 0.42]], [0.05, 0.036, 0.016], 0);
    pen.limb(bark, [[0.02, 0.6], [-0.44, 0.36], [-0.98, 0.42]], [0.05, 0.034, 0.016], 0);
    const spots = [[-0.9, 0.4], [-0.7, 0.28], [-0.72, 0.52], [-0.46, 0.3], [-0.3, 0.46], [-0.16, 0.2], [0.04, 0.34], [0.24, 0.1], [0.34, 0.34], [0.52, 0.42], [0.62, 0.62], [0.78, 0.36], [0.9, 0.52], [0.12, 0.62], [-0.02, 0.1], [-0.54, 0.6], [0.44, 0.18]];
    spots.slice(0, 9 + Math.round(more * 8)).forEach(([x, y], i) => blossom(pen, i % 3 ? light(look, hues.pink, 0.35) : white, hues.red, x, y, 0.1 + (i % 3) * 0.022));
    for (let i = 0; i < more * 16; i++) pen.disc(white, -0.5 + ((i * 0.7549) % 1) * 1.1, 0.8 + ((i * 0.5698) % 1) * 0.76, 0.024, 0.014, i);
    if (more > 0.5) for (const x of [0.24, 0.38]) {
      pen.disc(x < 0.3 ? hues.red : hues.plum, x, 1.42, 0.06, 0.08);
      pen.disc(look.ink, x, 1.32, 0.038);
    }
  },
  (pen, { hues, white, look, deepBlue, more }) => { // Carp under the lilies
    pen.flat(hues.teal, -1.2, -0.1, 2.4, 2);
    for (let i = 0; i < 8; i++) pen.curve(light(look, hues.teal, 0.3), 0.018, [[-1 + (i % 3) * 0.66, 0.16 + i * 0.19], [-0.84 + (i % 3) * 0.66, 0.12 + i * 0.19], [-0.66 + (i % 3) * 0.66, 0.17 + i * 0.19]]);
    const carp = (x: number, y: number, s: number, turn: number, color: string, spot: string) => pen.at(x, y, s, (p) => {
      p.blob(color, [[0.36, 0.0], [0.62, -0.18], [0.56, 0.02], [0.64, 0.2]], 0);
      p.blob(color, [[-0.5, 0], [-0.3, -0.15], [0.06, -0.14], [0.42, 0], [0.06, 0.12], [-0.3, 0.13]], 0);
      p.blob(color, [[-0.18, 0.1], [-0.1, 0.3], [0.04, 0.24], [0.0, 0.1]], 0);
      p.disc(spot, -0.2, -0.03, 0.12, 0.09);
      p.disc(spot, 0.14, 0.01, 0.12, 0.07);
      p.disc(deepBlue, -0.4, -0.04, 0.024);
    }, turn);
    carp(-0.08, 0.5, 0.86, 0.5, white, hues.red);
    carp(0.1, 1.12, 0.86, -2.5, hues.orange, white);
    if (more > 0.35) carp(-0.76, 0.4, 0.5, -1.2, hues.gold, hues.orange);
    if (more > 0.55) carp(0.76, 0.42, 0.52, 1.9, white, deepBlue);
    for (const [i, [x, y, r]] of ([[0.38, 0.2, 0.17], [-0.36, 1.34, 0.2], [0.42, 1.46, 0.17], [-0.42, 0.9, 0.1], [0.92, 0.72, 0.15], [-0.96, 0.74, 0.14]] as const).entries()) {
      pen.form(i % 2 ? hues.leaf : hues.green, (c) => {
        c.moveTo(x, y);
        c.arc(x, y, r, 0.4 + i, 0.4 + i + 5.6);
        c.closePath();
      }, 0);
      if (i % 2 === 0) blossom(pen, light(look, hues.pink, 0.4), hues.gold, x, y, r * 0.6);
    }
  },
  (pen, { hues, look, white, more }) => { // Maple hills, and two deer
    pen.flat(light(look, hues.gold, 0.2), -1.2, -0.1, 2.4, 2);
    land(pen, hues.orange, [-1.2, 0.62], [-0.5, 0.3], [0.1, 0.7], [0.6, 0.34], [1.2, 0.6]);
    land(pen, hues.red, [-1.2, 0.86], [-0.2, 0.92], [0.4, 0.68], [1.2, 0.94]);
    land(pen, deep(look, hues.red, 0.36), [-1.2, 1.4], [0, 1.26], [1.2, 1.44]);
    const leaf = (x: number, y: number, r: number, color: string, turn: number) => pen.facet(color, ...Array.from({ length: 10 }, (_, i): Dot => polar(i % 2 ? r * 0.36 : r * (i === 0 ? 0.7 : 1), turn + i * 0.628, x, y)));
    for (let i = 0; i < 8 + more * 16; i++) leaf(-0.96 + ((i * 0.7549) % 1) * 1.92, 0.12 + ((i * 0.5698) % 1) * 0.9, 0.07 + (i % 3) * 0.014, [hues.gold, white, light(look, hues.red, 0.3)][i % 3], i);
    for (const [x, y, s, flip] of [[-0.16, 1.44, 0.62, false], [0.3, 1.56, 0.5, true]] as const) if (!flip || more > 0.45) pen.at(x, y, s, (p) => {
      const coat = light(look, hues.gold, 0.3);
      for (const lx of [-0.24, -0.16, 0.12, 0.2]) p.limb(coat, [[lx, -0.3], [lx, 0]], [0.036, 0.018], 0);
      p.blob(coat, [[-0.3, -0.44], [0.0, -0.48], [0.22, -0.46], [0.24, -0.26], [-0.26, -0.24]], 0);
      p.limb(coat, [[0.18, -0.4], [0.32, -0.72]], [0.09, 0.05], 0);
      p.blob(coat, [[0.24, -0.8], [0.38, -0.82], [0.54, -0.7], [0.36, -0.66]], 0);
      for (const a of [0, 0.1]) p.curve(coat, 0.03, [[0.3 + a * 0.6, -0.8], [0.22 + a, -0.96], [0.3 + a * 1.4, -1.1]]);
      for (const [dx, dy] of [[-0.18, -0.38], [-0.05, -0.41], [0.08, -0.38]]) p.disc(white, dx, dy, 0.026);
    }, 0, flip);
  },
  (pen, { hues, look, white, more }) => { // Bamboo, and who looks through it
    pen.flat(light(look, hues.leaf, 0.5), -1.2, -0.1, 2.4, 2);
    pen.disc(white, 0.42, 0.3, 0.2);
    const cane = (x: number, w: number, color: string) => {
      for (let i = 0; i < 6; i++) pen.box(color, x - w / 2 + i * 0.012, 1.46 - i * 0.32, w, 0.305, 0.02, 0);
    };
    for (const x of [-0.86, -0.3, 0.2, 0.7]) cane(x, 0.055, light(look, hues.leaf, 0.12));
    pen.at(0.04, 1.36, 0.8, (p) => { // A tiger who hopes that nobody sees it
      p.ball(hues.orange, 0, 0, 0.32, 0.28, 0, 0);
      for (const s of [-1, 1]) {
        p.disc(hues.orange, s * 0.22, -0.24, 0.1);
        p.disc(white, s * 0.22, -0.24, 0.05);
        p.disc(white, s * 0.1, 0.12, 0.12, 0.09);
        p.disc(look.ink, s * 0.13, -0.03, 0.036, 0.045);
        for (const y of [-0.02, 0.08]) p.facet(look.ink, [s * 0.33, y - 0.03], [s * 0.2, y + 0.02], [s * 0.33, y + 0.04]);
      }
      p.facet(look.ink, [-0.05, -0.26], [0.05, -0.26], [0, -0.1]);
      p.disc(hues.red, 0, 0.07, 0.045, 0.032);
    });
    for (const [x, w] of [[-0.6, 0.11], [-0.1, 0.12], [0.42, 0.11], [0.92, 0.1]]) cane(x, w, hues.green);
    for (let i = 0; i < 6 + more * 14; i++) {
      const [x, y] = [-0.94 + ((i * 0.7549) % 1) * 1.88, 0.08 + ((i * 0.5698) % 1) * 0.86];
      for (const a of [0.5, 1.2, 1.9]) pen.limb(i % 2 ? hues.green : hues.teal, [[x, y], polar(0.09, a, x, y), polar(0.19, a, x, y)], [0.006, 0.026, 0.004], 0);
    }
  },
  (pen, { hues, look, deepBlue, white, more }) => { // Rain, and umbrellas on the bridge
    pen.flat(hues.sky, -1.2, -0.1, 2.4, 2);
    mist(pen, light(look, hues.sky, 0.55), -0.5, 0.24, 0.9);
    mist(pen, light(look, hues.sky, 0.55), 0.6, 0.4, 0.8);
    scales(pen, hues.blue, light(look, hues.sky, 0.3), 1.22, 0.13);
    const arch = (x: number) => 1.12 - 0.26 * Math.cos(x * 1.4);
    pen.form(hues.plum, (c) => {
      for (let i = -12; i <= 12; i++) c.lineTo(i * 0.1, arch(i * 0.1));
      for (let i = 12; i >= -12; i--) c.lineTo(i * 0.1, arch(i * 0.1) + 0.12);
      c.closePath();
    }, 0);
    for (const x of [-0.4, 0.0, 0.4]) pen.flat(hues.plum, x - 0.03, arch(x), 0.06, 0.7);
    const crowd = [[-0.3, hues.red], [0.04, hues.gold], [0.36, hues.orange], [-0.8, hues.gold], [0.8, hues.red], [-0.56, white], [0.58, white]] as const;
    crowd.slice(0, 3 + Math.round(more * 4)).forEach(([x, color], i) => pen.at(x, arch(x) + 0.01, 1, (p) => {
      p.limb(i % 2 ? deepBlue : light(look, hues.pink, 0.2), [[0, -0.02], [0, -0.18]], [0.055, 0.035], 0);
      p.form(color, (c) => {
        c.moveTo(-0.17, -0.2);
        c.quadraticCurveTo(-0.08, -0.33, 0, -0.35);
        c.quadraticCurveTo(0.08, -0.33, 0.17, -0.2);
        c.quadraticCurveTo(0, -0.23, -0.17, -0.2);
      }, 0);
    }));
    for (let i = 0; i < 26; i++) pen.line(light(look, hues.sky, 0.6), 0.011, [-1 + ((i * 0.7549) % 1) * 2, 0.02 + ((i * 0.5698) % 1) * 1.4], [-1.05 + ((i * 0.7549) % 1) * 2, 0.18 + ((i * 0.5698) % 1) * 1.4]);
  },
  (pen, { hues, look, white, wood, more }) => { // Waterfall and tower
    pen.flat(light(look, hues.plum, 0.5), -1.2, -0.1, 2.4, 2);
    pen.blob(hues.plum, [[-1.3, 0.3], [-0.9, 0.18], [-0.5, 0.3], [-0.24, 0.16], [-0.12, 0.8], [-0.2, 2], [-1.3, 2]], 0);
    pen.blob(deep(look, hues.plum, 0.2), [[0.24, 0.26], [0.5, 0.12], [0.8, 0.3], [1.3, 0.2], [1.3, 2], [0.24, 2], [0.14, 0.9]], 0);
    pen.facet(white, [-0.2, 0.22], [0.24, 0.24], [0.24, 1.5], [-0.24, 1.5]);
    for (let i = 0; i < 5; i++) pen.line(light(look, hues.blue, 0.4), 0.024, [-0.14 + i * 0.08, 0.3 + (i % 2) * 0.2], [-0.16 + i * 0.085, 1.4]);
    land(pen, hues.blue, [-1.2, 1.5], [0, 1.42], [1.2, 1.52]);
    for (let i = 0; i < 7; i++) pen.disc(white, -0.33 + i * 0.11, 1.44 + (i % 2) * 0.03, 0.085);
    pen.at(0.62, 0.5, 0.5, (p) => {
      for (let i = 0; i < 3; i++) {
        p.flat(hues.red, -0.2 + i * 0.03, -0.2 - i * 0.3, 0.4 - i * 0.06, 0.22);
        p.blob(wood, [[-0.42 + i * 0.05, -0.16 - i * 0.3], [-0.2, -0.3 - i * 0.3], [0.2, -0.3 - i * 0.3], [0.42 - i * 0.05, -0.16 - i * 0.3], [0, -0.22 - i * 0.3]], 0);
      }
      p.line(hues.gold, 0.04, [0, -0.9], [0, -1.16]);
    });
    for (const [x, y, s] of [[-0.62, 0.42, 0.42], [0.42, 1.06, 0.34], [-0.38, 1.02, 0.36], [0.86, 0.94, 0.3]].slice(0, 1 + Math.round(more * 3))) pine(pen, wood, hues.green, x, y, s);
  },
  (pen, { hues, look, deepBlue, more }) => { // Fireflies over a warm night
    pen.flat(deep(look, hues.green, 0.45), -1.2, -0.1, 2.4, 2);
    land(pen, deep(look, hues.teal, 0.4), [-1.2, 1.0], [-0.3, 0.8], [0.4, 1.04], [1.2, 0.86]);
    pen.limb(deepBlue, [[-0.5, 1.7], [-0.1, 1.44], [0.12, 1.2], [-0.1, 0.98]], [0.26, 0.18, 0.1, 0.03], 0);
    for (let i = 0; i < 8; i++) {
      const s = i % 2 ? 1 : -1;
      pen.curve(hues.leaf, 0.026, [[s * (0.16 + i * 0.05), 1.7], [s * (0.2 + i * 0.05), 1.3], [s * (0.34 + i * 0.06), 1.0 + i * 0.03]]);
    }
    for (let i = 0; i < 6 + more * 16; i++) {
      const [x, y, r] = [-0.94 + ((i * 0.7549) % 1) * 1.88, 0.14 + ((i * 0.5698) % 1) * 1.2, 0.026 + (i % 3) * 0.009];
      pen.disc(withAlpha(hues.gold, 0.32), x, y, r * 2.4);
      pen.disc(light(look, hues.gold, 0.4), x, y, r);
    }
    pen.at(-0.02, 1.36, 0.5, (p) => { // Two lovers of light
      for (const s of [-1, 1]) {
        p.blob(s < 0 ? hues.pink : hues.sky, [[s * 0.2, 0.2], [s * 0.34, 0.1], [s * 0.22, -0.26], [s * 0.08, -0.26], [s * 0.02, 0.1]], 0);
        p.disc(look.ink, s * 0.15, -0.36, 0.115);
      }
    });
  },
];

// ── One robe on its rack ─────────

const outline = (sway: number) => (c: Ctx) => {
  c.moveTo(-0.13, 0);
  c.lineTo(-1.0, 0.05);
  c.lineTo(-1.01 + sway * 0.4, 0.8);
  c.quadraticCurveTo(-1.0 + sway * 0.4, 0.88, -0.92 + sway * 0.4, 0.88);
  c.lineTo(-0.5 + sway * 0.3, 0.87);
  c.lineTo(-0.455, 0.5);
  c.quadraticCurveTo(-0.45, 1.1, -0.56 + sway, 1.62);
  c.quadraticCurveTo(sway, 1.68, 0.56 + sway, 1.62);
  c.quadraticCurveTo(0.45, 1.1, 0.455, 0.5);
  c.lineTo(0.5 + sway * 0.3, 0.87);
  c.lineTo(0.92 + sway * 0.4, 0.88);
  c.quadraticCurveTo(1.0 + sway * 0.4, 0.88, 1.01 + sway * 0.4, 0.8);
  c.lineTo(1.0, 0.05);
  c.lineTo(0.13, 0);
  c.closePath();
};

function robe(pen: Pen, house: House, view: View, lining: string, folds: number, own: readonly number[]) {
  const { look, lacquer, hues } = house;
  const sway = (own[0] - 0.5) * 0.06 * folds;
  const shade = (alpha: number) => withAlpha(look.night ? lerpColor(look.bg, look.ink, 0.6) : look.ink, alpha);
  // Rack
  for (const s of [-1, 1]) {
    pen.box(lacquer, s * 1.09 - 0.025, -0.1, 0.05, 1.86, 0.01);
    pen.box(lacquer, s * 1.09 - 0.15, 1.72, 0.3, 0.07, 0.03);
  }
  pen.box(lacquer, -1.24, -0.06, 2.48, 0.055, 0.02);
  for (const x of [-1.24, -1.09, 1.09, 1.24]) pen.disc(hues.gold, x, -0.032, 0.032);
  const trace = outline(sway);
  // The lining shows at the hem and at the sleeves
  pen.at(0, 0.035, 1, (p) => p.form(lining, trace));
  pen.form(house.white, trace);
  pen.clip(trace, () => {
    view(pen, house);
    // Where the sleeves begin, and the seam down the back
    for (const s of [-1, 1]) pen.line(shade(0.3), 0.012, [s * 0.45, 0.02], [s * 0.455, 0.52]);
    pen.line(shade(0.2), 0.01, [0, 0.05], [sway, 1.7]);
    const n = 1 + Math.round(folds * 3);
    if (folds > 0.02) for (let i = 0; i < n; i++) for (const s of [-1, 1]) {
      const x = s * (0.1 + ((i + 0.4) / n) * 0.36);
      const wide = 0.05 + folds * 0.05;
      pen.facet(shade(0.07 + folds * 0.13), [x * 0.86, 0.5 + own[i % 4] * 0.4], [x * 1.16 + wide + sway, 1.75], [x * 1.16 - wide * 0.4 + sway, 1.75]);
      if (i < 2) pen.facet(shade(0.06 + folds * 0.12), [s * (0.6 + i * 0.2), 0.12 + own[i] * 0.2], [s * (0.6 + i * 0.2) + wide * 0.8, 0.95], [s * (0.6 + i * 0.2) - wide * 0.4, 0.95]);
    }
    for (const s of [-1, 1]) pen.line(lining, 0.045, [s * 1.0, 0.05], [s * 1.01 + sway * 0.4, 0.84]);
  });
  pen.stroke(withAlpha(look.night ? look.pale : look.ink, look.night ? 0.3 : 0.55), 0.012, trace);
  // Collar, laid open
  pen.poly(lining, [[-0.15, -0.02], [0, 0.07], [0.15, -0.02], [0.11, -0.05], [0, 0.0], [-0.11, -0.05]], 0.01);
}

// ── Who lives among the robes ─────────

interface Place { house: House; own: readonly number[]; k: number; who: (i: number, change?: Partial<Wear>) => Wear }
type Guest = (pen: Pen, place: Place) => void;
const TALL = 0.8;

function mouse(pen: Pen, color: string, scarf: string, look: Look, load: string | null) {
  pen.curve(color, 0.02, [[-0.12, -0.05], [-0.24, -0.02], [-0.32, -0.1]]);
  pen.blob(color, [[-0.13, -0.02], [-0.12, -0.13], [-0.02, -0.18], [0.09, -0.16], [0.2, -0.08], [0.1, -0.02]]);
  for (const x of [0.01, 0.07]) pen.ball(light(look, color, 0.2), x, -0.19, 0.045, 0.045);
  pen.disc(look.night ? look.bg : look.ink, 0.12, -0.11, 0.012);
  pen.disc(scarf, 0.2, -0.08, 0.016);
  pen.line(scarf, 0.03, [0.02, -0.15], [0.06, -0.03]);
  if (load) {
    pen.line(look.ink, 0.012, [-0.16, -0.26], [0.02, -0.16]);
    pen.ball(load, -0.17, -0.25, 0.062, 0.056);
  }
}

const GUESTS: readonly Guest[] = [
  (pen, { house, who }) => { // She looks inside, and there is the sea
    const { hues, white, deepBlue } = house;
    const hole = (c: Ctx) => {
      c.moveTo(-0.34, -1.0);
      c.quadraticCurveTo(0.08, -0.72, 0.02, 0.02);
      c.lineTo(-0.36, 0.02);
      c.closePath();
    };
    pen.form(light(house.look, hues.sky, 0.4), hole);
    pen.clip(hole, () => {
      pen.flat(deepBlue, -0.5, -0.46, 0.7, 0.6);
      for (let j = 0; j < 4; j++) pen.curve(white, 0.02, [0, 1, 2, 3, 4, 5].map((i): Dot => [-0.4 + i * 0.09, -0.38 + j * 0.11 + (i % 2) * 0.03]));
      pen.facet(white, [-0.2, -0.48], [-0.2, -0.68], [-0.08, -0.48]);
      pen.blob(hues.red, [[-0.28, -0.48], [-0.06, -0.48], [-0.1, -0.42], [-0.24, -0.42]], 0);
    });
    pen.curve(white, 0.03, [[-0.34, -1.0], [-0.06, -0.72], [0.02, 0.02]]);
    pen.at(0.2, 0, TALL * 0.88, (p) => drawPerson(p, who(0, { child: true, legs: 'skirt', style: 7, hat: 'bow' }), { hip: [0.03, -0.44], neck: [-0.06, -0.74], hands: [[-0.26, -0.72], [-0.24, -0.6]], feet: [[-0.06, 0], [0.12, -0.02]], face: -1, mood: 'open' }));
  },
  (pen, { house, k, who }) => { // The seamstress sews the last star on
    const { hues, wood } = house;
    pen.at(0, 0, TALL, (p) => drawPerson(p, who(1, { legs: 'skirt', style: 2, hat: 'none' }), { hip: [0, -0.14], neck: [0.03, -0.46], hands: [[0.22, -0.26], [0.2, -0.36]], feet: [[-0.12, -0.03], [-0.04, 0]], face: 1, mood: 'shut', nod: 0.15 }));
    pen.blob(nth([hues.red, hues.teal, hues.plum], k), [[0.02, -0.12], [0.16, -0.24], [0.32, -0.1], [0.42, 0.0], [0.0, 0.0]]);
    pen.box(wood, -0.42, -0.1, 0.2, 0.1, 0.02);
    for (const [i, color] of [hues.gold, hues.red, hues.blue].entries()) pen.ball(color, -0.38 + i * 0.06, -0.12, 0.034, 0.034);
  },
  (pen, { house, k }) => { // Belts on a stand
    const { lacquer, hues, white } = house;
    pen.box(lacquer, -0.3, -0.82, 0.6, 0.045, 0.02);
    for (const s of [-1, 1]) pen.box(lacquer, s * 0.27 - 0.02, -0.82, 0.04, 0.84, 0.01);
    for (let i = 0; i < 3; i++) {
      const color = nth([hues.gold, hues.red, hues.blue, hues.green, hues.plum], k + i);
      const [x, h] = [-0.23 + i * 0.16, 0.52 + ((i + k) % 3) * 0.08];
      pen.box(color, x, -0.84, 0.14, h, 0.01);
      for (let j = 0; j < Math.floor(h * 10 - 0.8); j++) pen.facet(nth([white, hues.gold, hues.pink], k + i + 1), [x + 0.02, -0.74 + j * 0.1], [x + 0.07, -0.78 + j * 0.1], [x + 0.12, -0.74 + j * 0.1], [x + 0.07, -0.7 + j * 0.1]);
    }
  },
  (pen, { house, k }) => { // Folded robes, and a cat who found them warm
    const { hues, look, white } = house;
    for (let i = 0; i < 3; i++) pen.box(nth([hues.teal, hues.gold, hues.plum, hues.red, hues.blue], k + i), -0.3 + (i % 2) * 0.02, -0.1 * (i + 1), 0.6, 0.095, 0.035);
    const coat = nth([white, hues.orange, lerpColor(look.ink, look.pale, 0.35)], k);
    const dark = distinct(coat, [look.ink, look.pale], 60);
    pen.blob(coat, [[-0.26, -0.3], [-0.2, -0.46], [0.02, -0.5], [0.22, -0.42], [0.26, -0.3]]);
    pen.blob(coat, [[0.02, -0.34], [0.03, -0.52], [0.1, -0.47], [0.18, -0.47], [0.25, -0.52], [0.26, -0.34], [0.14, -0.28]]);
    for (const x of [0.09, 0.2]) pen.arc(dark, 0.013, x, -0.39, 0.022, 0.2, Math.PI - 0.2);
    pen.limb(coat, [[-0.22, -0.32], [-0.1, -0.29], [0.02, -0.3]], [0.03, 0.026, 0.02]);
  },
  (pen, { who }) => { // Reaches for a sleeve
    pen.at(0, 0, TALL, (p) => drawPerson(p, who(2, { legs: 'skirt' }), { hip: [0, -0.45], neck: [0, -0.78], hands: [[-0.12, -1.06], [0.16, -1.08]], feet: [[-0.06, 0], [0.08, 0]], face: 0, mood: 'laugh' }));
  },
  (pen, { house, k }) => { // Paper lamp and a jar of branches
    const { lacquer, hues, look, white, wood } = house;
    pen.disc(withAlpha(hues.gold, look.night ? 0.22 : 0.3), -0.14, -0.4, 0.34);
    pen.box(light(look, hues.gold, 0.55), -0.28, -0.62, 0.28, 0.5, 0.03);
    for (const y of [-0.62, -0.46, -0.3, -0.14]) pen.line(lacquer, 0.014, [-0.28, y], [0.0, y]);
    for (const x of [-0.28, 0]) pen.line(lacquer, 0.026, [x, -0.66], [x, 0]);
    pen.ball(nth([hues.blue, hues.teal, hues.red], k), 0.26, -0.13, 0.14, 0.14);
    for (const [x, y] of [[0.12, -0.6], [0.28, -0.74], [0.42, -0.52]]) {
      pen.curve(wood, 0.02, [[0.26, -0.24], [(x + 0.26) / 2 + 0.02, -0.44], [x, y]]);
      for (const t of [0.5, 0.75, 1]) blossom(pen, t === 0.75 ? white : hues.pink, hues.red, mix(0.26, x, t), mix(-0.24, y, t), 0.05);
    }
  },
  (pen, { house, k, who }) => { // Carries the next one
    const { hues, look } = house;
    pen.at(0, 0, TALL, (p) => {
      drawPerson(p, who(3), { hip: [0, -0.45], neck: [-0.03, -0.78], hands: [[0.2, -0.56], [0.22, -0.5]], feet: [[-0.12, 0], [0.1, 0]], face: 1 });
      for (let i = 0; i < 4; i++) p.box(nth([hues.red, hues.gold, hues.teal, hues.plum, hues.sky], k + i), 0.06, -0.58 - i * 0.075, 0.36, 0.07, 0.028);
      p.ball(light(look, hues.gold, 0.4), 0.24, -0.86, 0.04, 0.03);
      p.ball(who(3).skin, 0.16, -0.5, 0.034);
    });
  },
  (pen, { house, k, who }) => { // An uncle in a sleeve too long
    const { hues } = house;
    const color = nth([hues.teal, hues.red, hues.plum], k);
    const uncle = who(4, { legs: 'trousers', style: 6, hat: 'none', build: 1.3, child: false });
    pen.at(0, 0, TALL, (p) => {
      p.form(color, (c) => {
        c.moveTo(-0.08, -0.82);
        c.lineTo(-0.42, -0.74);
        c.lineTo(-0.42, -0.2);
        c.lineTo(-0.2, -0.2);
        c.lineTo(-0.17, -0.5);
        c.lineTo(-0.24, -0.02);
        c.lineTo(0.24, -0.02);
        c.lineTo(0.17, -0.5);
        c.lineTo(0.2, -0.2);
        c.lineTo(0.42, -0.2);
        c.lineTo(0.42, -0.74);
        c.lineTo(0.08, -0.82);
        c.closePath();
      });
      p.poly(hues.gold, [[-0.17, -0.54], [0.17, -0.54], [0.17, -0.42], [-0.17, -0.42]]);
      p.facet(house.white, [-0.08, -0.83], [0.08, -0.83], [0.02, -0.6], [-0.03, -0.6]);
      for (const [x, y] of [[-0.31, -0.36], [0.31, -0.36], [-0.1, -0.2], [0.1, -0.16], [0, -0.3]]) blossom(p, house.white, hues.gold, x, y, 0.06);
      p.limb(uncle.skin, [[0, -0.76], [0, -0.86]], [0.034, 0.034]);
      p.at(0, -0.93, 0.112, (h) => drawHead(h, uncle, 0, 'laugh'));
    });
  },
];

// scheme-mode: semantic
export const kimonoRackLandscapes: PatternGenerator = {
  name: 'kimono-rack-landscapes',
  displayName: 'Kimono Rack Landscapes',
  description:
    'Robes hang on wide racks, and each one is a landscape: a river from sleeve to sleeve, a snowy village on the hem, geese across the back. A mouse family travels from robe to robe, and a small girl looks inside one and sees the sea.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const robeSize = getParam(options, paramDefs, 'robeSize');
    const scenery = getParam(options, paramDefs, 'scenery');
    const folds = getParam(options, paramDefs, 'folds');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.262, 62);
    const scene = rolls(forkRand(rand), 10);
    const deck = forkRand(rand);
    const robeAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const shuffle = <T,>(list: readonly T[]): T[] => list.map((item) => ({ item, roll: deck() })).sort((a, b) => a.roll - b.roll).map(({ item }) => item);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const at = (hue: number, level: number) => near(look, hue, level);

    const dim = night ? 0.88 : 1;
    const hues = {
      red: at(6, 0.47 * dim), blue: at(214, 0.42 * dim), gold: at(44, 0.74 * dim), green: at(150, 0.4 * dim), pink: at(345, 0.72 * dim), plum: at(290, 0.36 * dim),
      teal: at(182, 0.52 * dim), sky: at(204, 0.62 * dim), orange: at(24, 0.62 * dim), leaf: at(120, 0.56 * dim),
    };
    const white = night ? lerpColor(pale, ink, 0.08) : pale;
    const wood = lerpColor(lerpColor(hues.gold, hues.red, 0.45), lerpColor(ink, pale, 0.35), single ? 0.2 : 0.4);
    const house: House = { look, hues, white, wood, deepBlue: at(220, 0.24 * dim), lacquer: night ? lerpColor(wood, pale, 0.12) : lerpColor(ink, hues.red, 0.16), more: scenery };
    const walls = night
      ? [toned(look, at(40, 0.3), 0.19), toned(look, at(210, 0.3), 0.2), toned(look, at(150, 0.3), 0.18)]
      : [lerpColor(light(look, hues.gold, 0.72), wood, 0.05), light(look, hues.sky, 0.72), light(look, hues.leaf, 0.74)];

    pen.flat(walls[0], -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const DOWN = 2.36;
    const room = 2.62;
    const slide = (scene[0] - 0.5) * DOWN;
    const views = shuffle(VIEWS);
    const guests = shuffle(GUESTS);
    const linings = [hues.red, hues.gold, hues.pink, hues.teal, white, hues.plum];

    for (let row = Math.floor((-halfY - slide) / DOWN) - 1; row * DOWN + slide - 0.4 < halfY; row++) pen.at(0, row * DOWN + slide, 1, (p) => {
      const wall = nth(walls, row + Math.floor(scene[1] * 3));
      p.flat(wall, -halfX - 0.1, -0.44, halfX * 2 + 0.2, 1.92);
      // Paper doors behind
      const frame = lerpColor(wall, night ? pale : wood, night ? 0.12 : 0.24);
      const door = 0.66;
      for (let i = Math.floor(-halfX / door) - 1; i * door < halfX + door; i++) p.flat(frame, i * door + scene[2] * door, -0.44, i % 2 ? 0.02 : 0.045, 1.9);
      for (const y of [-0.12, 0.36, 0.84, 1.32]) p.flat(frame, -halfX - 0.1, y, halfX * 2 + 0.2, 0.018);
      // Straw mats
      const mat = night ? toned(look, hues.leaf, 0.13) : lerpColor(light(look, hues.leaf, 0.3), hues.gold, 0.42);
      p.flat(mat, -halfX - 0.1, 1.46, halfX * 2 + 0.2, 0.5);
      p.flat(house.lacquer, -halfX - 0.1, 1.9, halfX * 2 + 0.2, 0.07);
      p.flat(deep(look, mat, 0.2), -halfX - 0.1, 1.46, halfX * 2 + 0.2, 0.025);

      const start = scene[3] * room + row * 1.13 * room * 0.44;
      const [i0, i1] = [Math.floor((-halfX - start) / room) - 1, Math.ceil((halfX - start) / room) + 1];
      for (let i = i0; i <= i1; i++) {
        const x = i * room + start;
        const own = rolls(robeAt(row, i), 8);
        const k = i + row * 5;
        p.at(x, 1.68 - 1.68 * robeSize, robeSize, (q) => robe(q, house, nth(views, k), nth(linings, i + row * 2 + Math.floor(scene[4] * 6)), folds, own));
      }
      for (let i = i0; i <= i1; i++) {
        const x = i * room + start;
        for (const side of [0, 1]) {
          const here = rolls(guestAt(row, i, side), 5);
          if (here[0] > 0.2 + scenery * 0.72) continue;
          const wearOne = (n: number, change: Partial<Wear> = {}): Wear => {
            const wear = wearOf(look, wearAt(row, i, side * 20 + n), wall, [hues.red, hues.blue, hues.gold, hues.green, hues.pink, hues.plum, hues.teal, white]);
            return { ...wear, style: nth([0, 2, 7, 2, 0], n + i), sleeve: 0.95, ...change };
          };
          const draw = nth(guests, i * 2 + side + row * 3);
          p.at(x + (side ? 0.8 : -0.78) * robeSize, 1.78 + here[1] * 0.06, 1, (q) => draw(q, { house, own: here, k: i * 3 + row * 2 + side, who: wearOne }));
        }
        // The mice go from rack to rack
        const walk = rolls(guestAt(row, i, 7), 3);
        if (walk[0] < 0.3 + scenery * 0.5) {
          const top = 1.68 - 1.74 * robeSize;
          const rope = [[x + 1.2 * robeSize, top], [x + room / 2, top + 0.07], [x + room - 1.2 * robeSize, top]] as Dot[];
          p.curve(house.lacquer, 0.014, rope);
          const coat = nth([lerpColor(ink, pale, 0.55), white, lerpColor(wood, pale, 0.3)], i + row);
          for (let m = 0; m < 4; m++) p.at(x + room / 2 + 0.34 - m * 0.25, top + (m === 1 || m === 2 ? 0.05 : 0.01), m === 0 ? 0.82 : m === 1 ? 0.74 : 0.5, (q) => mouse(q, coat, nth([hues.red, hues.blue, hues.gold, hues.teal], m), look, m < 2 ? nth([hues.gold, hues.red], m) : null));
        }
      }
    });
    ctx.restore();
  },
};
