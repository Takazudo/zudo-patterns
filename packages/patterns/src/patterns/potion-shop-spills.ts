import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bottleSize', label: 'Bottle Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'liquids', label: 'Liquids', min: 2, max: 7, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'accidents', label: 'Accidents', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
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
  limb(color: string | CanvasGradient, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string | CanvasGradient, more: number) => {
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
    if (rim > 0) paint(typeof color === 'string' ? deep(look, color, 0.72) : look.ink, Math.max(rim, 1.2 / pixel) / 2);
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
  /** A robe is a skirt down to the ankles */
  legs: 'trousers' | 'shorts' | 'skirt' | 'robe' | 'bare';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
  /** An animal in clothes */
  beast?: Coat;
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
  /** Too small to show cuffs, soles and rims inside the figure */
  const tiny = pixel < 34;

  const arm = (i: 0 | 1) => {
    const side = i ? 1 : -1;
    const start = at(0.16, front ? side * 0.074 * build : side * way * 0.026);
    const joint = elbow(start, hands[i], 0.168, 0.162, arms[i]);
    const tone = i || front ? top : deep(look, top, 0.16);
    if (!tiny || sleeve <= 0.6) pen.limb(skin, [start, joint, hands[i]], [0.036 * thin, 0.03 * thin, 0.022 * thin]);
    if (sleeve > 0) pen.limb(tone, sleeve > 0.6 ? [start, joint, between(joint, hands[i], sleeve * 0.82)] : [start, between(start, joint, sleeve * 1.7)], [0.046 * thin, 0.038 * thin, 0.034 * thin]);
    pen.ball(skin, hands[i][0], hands[i][1], 0.034, 0.034, 0, tiny ? 0 : undefined);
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
    if (tiny) {
      pen.disc(shoe, ankle[0] + (front ? 0 : way * 0.02), ankle[1] - 0.012, 0.05, 0.03);
      return;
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
  if (wear.legs === 'skirt' || wear.legs === 'robe') {
    const robe = wear.legs === 'robe';
    // The hem swings with the knees
    const knees = ([0, 1] as const).map((i) => elbow(hip, feet[i], 0.228, 0.222, legs[i]));
    const [a, b] = knees[0][0] < knees[1][0] ? [knees[0], knees[1]] : [knees[1], knees[0]];
    const drop = robe ? Math.max(feet[0][1], feet[1][1]) - 0.02 : Math.max(a[1], b[1], hip[1] + 0.1) + 0.02;
    const [f0, f1] = robe ? [Math.min(feet[0][0], feet[1][0]) - 0.05, Math.max(feet[0][0], feet[1][0]) + 0.05] : [0, 0];
    const [x0, x1] = [Math.min(a[0] - 0.05, hip[0] - 0.13 * build, hip[0] + f0), Math.max(b[0] + 0.05, hip[0] + 0.13 * build, hip[0] + f1)];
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
  pen.limb(skin, [at(0.08, 0), at(-0.16, 0)], [0.038, 0.036]);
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
  const size = wear.beast ? 0.145 : wear.child ? 0.15 : 0.128;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    if (wear.beast) beastHead(head, wear.beast, face, mood);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

// ── Stances ─────────

const STANCES = {
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.48], [0.23, -1.04]], feet: [[-0.08, 0], [0.08, 0]], face: 0, mood: 'laugh' },
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.23, -1.04], [0.23, -1.04]], feet: [[-0.1, 0], [0.1, 0]], face: 0, mood: 'laugh' },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.12, -0.48], [0.3, -0.9]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  walk: { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[-0.13, -0.5], [0.2, -0.54]], feet: [[-0.17, -0.03], [0.14, 0]] },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  carry: { hip: [0, -0.45], neck: [0.02, -0.77], hands: [[0.06, -1.09], [-0.1, -1.09]], feet: [[-0.15, -0.02], [0.13, 0]], arms: [1, -1], mood: 'puff' },
  push: { hip: [-0.16, -0.42], neck: [0.06, -0.68], hands: [[0.34, -0.72], [0.34, -0.6]], feet: [[-0.42, 0], [-0.08, 0]], mood: 'puff' },
  pull: { hip: [-0.1, -0.42], neck: [-0.22, -0.72], hands: [[0.16, -0.62], [0.1, -0.58]], feet: [[0.18, 0], [0.04, 0]], mood: 'puff' },
  hold: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.22, -0.62], [0.24, -0.58]], feet: [[-0.07, 0], [0.08, 0]] },
  look: { hip: [-0.02, -0.46], neck: [0.02, -0.78], hands: [[0.2, -0.92], [0.24, -0.88]], feet: [[-0.09, 0], [0.09, 0]], arms: [1, 1] },
  sit: { hip: [0, -0.04], neck: [0, -0.36], hands: [[0.16, -0.14], [0.2, -0.1]], feet: [[0.24, 0.26], [0.2, 0.28]] },
  sitFront: { hip: [0, -0.04], neck: [0, -0.36], hands: [[-0.15, -0.12], [0.15, -0.12]], feet: [[-0.09, 0.26], [0.09, 0.26]], face: 0 },
  floor: { hip: [0, -0.06], neck: [-0.03, -0.38], hands: [[0.16, -0.18], [0.2, -0.14]], feet: [[0.34, -0.03], [0.3, 0]], legs: [-1, -1] },
  bend: { hip: [-0.06, -0.44], neck: [0.18, -0.62], hands: [[0.3, -0.34], [0.34, -0.3]], feet: [[-0.09, 0], [0.09, 0]] },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.22, -0.98], [0.24, -0.76]], feet: [[0.05, -0.12], [-0.02, 0]] },
  row: { hip: [0, -0.04], neck: [-0.08, -0.35], hands: [[0.2, -0.28], [0.22, -0.24]], feet: [[0.3, 0.06], [0.28, 0.08]], legs: [-1, -1] },
} satisfies Record<string, Pose>;
type Stance = keyof typeof STANCES;

/** A stance with a few parts changed */
const posed = (stance: Stance, change: Partial<Pose> = {}): Pose => ({ ...STANCES[stance], ...change });

// ── Animals ─────────

type Species = 'bear' | 'fox' | 'cat' | 'rabbit' | 'mouse' | 'pig' | 'lion' | 'goat' | 'sheep' | 'cow' | 'dog' | 'monkey' | 'elephant' | 'frog' | 'badger' | 'penguin' | 'owl' | 'duck' | 'croc' | 'camel' | 'horse' | 'hen' | 'mongoose' | 'mole' | 'beaver' | 'walrus';

interface Coat {
  species: Species;
  base: string;
  /** Muzzle and belly */
  soft: string;
  /** Mane, horns, stripes */
  mark: string;
  /** Beak, nose, inside of the ears */
  pink: string;
}

const EARS: Partial<Record<Species, 'round' | 'big' | 'point' | 'long' | 'flop' | 'side'>> = {
  bear: 'round', beaver: 'round', monkey: 'round', badger: 'round', lion: 'round', mongoose: 'round', mouse: 'big', fox: 'point', cat: 'point', pig: 'point', horse: 'point',
  rabbit: 'long', dog: 'flop', goat: 'side', sheep: 'side', cow: 'side', camel: 'side',
};

function beastEars(pen: Pen, { species, base, pink }: Coat, lean: number) {
  const { look } = pen;
  const kind = EARS[species];
  if (species === 'elephant') for (const s of [-1, 1]) pen.blob(deep(look, base, 0.1), [[s * 0.6 + lean, -0.75], [s * 1.35 + lean, -1.05], [s * 1.85 + lean, -0.3], [s * 1.5 + lean, 0.6], [s * 0.8 + lean, 0.5]]);
  if (!kind) return;
  for (const s of [-1, 1]) {
    if (kind === 'round') {
      pen.ball(base, s * 0.72 + lean, -0.68, 0.36);
      pen.disc(pink, s * 0.72 + lean, -0.66, 0.19);
    } else if (kind === 'big') {
      pen.ball(base, s * 0.9 + lean, -0.74, 0.6);
      pen.disc(pink, s * 0.9 + lean, -0.72, 0.38);
    } else if (kind === 'point') {
      const h = species === 'pig' ? 1.1 : 1.38;
      pen.form(base, (c) => {
        c.moveTo(s * 0.98 + lean, -0.1);
        c.quadraticCurveTo(s * 1.12 + lean, -0.8, s * 0.9 + lean, -h);
        c.quadraticCurveTo(s * 0.44 + lean, -1.08, s * 0.14 + lean, -0.74);
        c.closePath();
      });
      pen.facet(pink, [s * 0.8 + lean, -0.6], [s * 0.82 + lean, -h * 0.82], [s * 0.42 + lean, -0.84]);
    } else if (kind === 'long') {
      const tip = s > 0 ? -1.75 : -2.05;
      pen.limb(base, [[s * 0.34 + lean, -0.6], [s * 0.42 + lean, -1.3], [s * 0.56 + lean + (s > 0 ? 0.3 : 0), tip]], [0.24, 0.3, 0.14]);
      pen.limb(pink, [[s * 0.36 + lean, -0.8], [s * 0.43 + lean, -1.3], [s * 0.52 + lean + (s > 0 ? 0.2 : 0), tip + 0.2]], [0.1, 0.14, 0.05], 0);
    } else if (kind === 'side') pen.limb(base, [[s * 0.75 + lean, -0.34], [s * 1.2 + lean, -0.38], [s * 1.52 + lean, -0.16]], [0.17, 0.22, 0.05]);
  }
}

/** Head of an animal with a radius of one. Looks to the left (-1), to us (0) or to the right (1). */
function beastHead(pen: Pen, coat: Coat, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => beastHead(other, coat, 1, mood), 0, true);
    return;
  }
  const { look } = pen;
  const { species, base, soft, mark, pink } = coat;
  const front = face === 0;
  const lean = front ? 0 : -0.16;
  const cx = front ? 0 : 0.34;
  const feature = distinct(base, [look.ink, look.pale], 95);
  const nose = distinct(soft, [look.ink, look.pale], 95);
  if (species === 'lion') {
    for (let i = 0; i < 13; i++) pen.ball(mark, ...polar(1.12, (i / 13) * TAU, lean, 0), 0.42);
    pen.disc(mark, lean, 0, 1.2);
  }
  if (species === 'sheep') for (let i = 0; i < 9; i++) pen.ball(mark, ...polar(0.86, Math.PI * (0.8 + i * 0.175), lean, -0.1), 0.42);
  beastEars(pen, coat, lean);
  if (species === 'goat') for (const s of [-1, 1]) pen.limb(mark, [[s * 0.3 + lean, -0.7], [s * 0.42 + lean - 0.1, -1.35], [s * 0.78 + lean - 0.3, -1.8]], [0.19, 0.15, 0.04]);
  if (species === 'cow') for (const s of [-1, 1]) pen.limb(mark, [[s * 0.5 + lean, -0.72], [s * 0.96 + lean, -0.92], [s * 1.02 + lean, -1.34]], [0.15, 0.13, 0.04]);
  if (species === 'hen') for (const [x, r] of [[-0.3, 0.24], [0.02, 0.32], [0.34, 0.24]]) pen.ball(pink, x, -1, r);
  const long = species === 'horse' || species === 'camel' || species === 'goat' || species === 'cow';
  if (species === 'croc' && !front) pen.blob(base, [[-0.8, -0.3], [-0.3, -0.8], [0.4, -0.6], [1.2, -0.12], [2.1, -0.1], [2.25, 0.25], [1.9, 0.5], [0.6, 0.62], [-0.5, 0.6]]);
  else if (species === 'frog') {
    for (const s of [-1, 1]) pen.ball(base, s * 0.55 + (front ? 0 : 0.1), -0.68, 0.38);
    pen.ball(base, 0, 0.08, 1.12, 0.78);
  } else if (species === 'fox' || species === 'mongoose') pen.blob(base, front ? [[0, -0.86], [0.7, -0.66], [1.02, 0], [0.5, 0.62], [0, 0.98], [-0.5, 0.62], [-1.02, 0], [-0.7, -0.66]] : [[-0.1, -0.86], [0.55, -0.62], [0.8, -0.05], [1.5, 0.42], [0.9, 0.74], [0, 0.84], [-0.86, 0.5], [-1, -0.2], [-0.7, -0.68]]);
  else pen.ball(base, 0, 0, long ? 0.84 : 0.98, long ? 0.88 : 0.93);
  if (species === 'sheep' || species === 'camel') for (const [x, r] of [[-0.42, 0.34], [0, 0.42], [0.4, 0.32]]) pen.ball(mark, x + lean, -0.84, r);
  if (species === 'horse') pen.limb(mark, [[-0.1 + lean, -1.05], [0.05 + lean, -0.6], [0.2 + lean, -0.25]], [0.3, 0.26, 0.05]);
  // Marks and muzzle
  const face2 = (x: number) => (front ? x : 0.34 + x * 0.72);
  if (species === 'badger') {
    pen.clip((c) => c.ellipse(0, 0, 0.98, 0.93, 0, 0, TAU), () => {
      pen.flat(soft, cx - 1.2, -1, 2.4, 2);
      for (const s of [-1, 1]) pen.limb(mark, [[cx + s * 0.62, -1], [cx + s * 0.42, -0.1], [cx + s * 0.3, 0.6]], [0.24, 0.26, 0.1], 0);
    });
  }
  if (species === 'fox' || species === 'mongoose') {
    const trace = (c: Ctx) => traceSmooth(c, front ? [[-1.02, 0.05], [-0.42, 0.08], [0, 0.42], [0.42, 0.08], [1.02, 0.05], [0.5, 0.64], [0, 0.98], [-0.5, 0.64]] : [[-0.9, 0.36], [-0.2, 0.12], [0.6, 0.38], [1.5, 0.44], [0.9, 0.74], [0, 0.84]]);
    pen.form(soft, trace, 0);
    pen.ball(nose, front ? 0 : 1.46, front ? 0.72 : 0.38, 0.17, 0.14, 0, 0);
  } else if (species === 'monkey') {
    for (const s of [-1, 1]) pen.disc(soft, face2(s * 0.34), -0.08, 0.42, 0.44);
    pen.disc(soft, cx, 0.4, 0.62, 0.42);
    for (const s of [-1, 1]) pen.disc(nose, cx + s * 0.09, 0.2, 0.05);
  } else if (species === 'penguin' || species === 'owl' || species === 'duck' || species === 'hen') {
    if (species === 'penguin' || species === 'owl') for (const s of [-1, 1]) pen.disc(soft, face2(s * 0.38), 0, species === 'owl' ? 0.5 : 0.42, species === 'owl' ? 0.5 : 0.56);
    if (species === 'owl') for (const s of [-1, 1]) pen.poly(base, [[s * 0.4 + lean, -0.76], [s * 0.92 + lean, -1.3], [s * 0.92 + lean, -0.4]]);
    const beak = species === 'hen' ? mark : pink;
    if (front) pen.form(beak, (c) => c.ellipse(0, 0.36, species === 'duck' ? 0.52 : 0.24, 0.24, 0, 0, TAU));
    else if (species === 'duck') pen.blob(beak, [[0.7, 0.05], [1.2, 0.22], [1.7, 0.2], [1.66, 0.46], [0.8, 0.56]]);
    else pen.poly(beak, [[0.78, 0.02], [1.5, 0.32], [0.72, 0.5]]);
    if (species === 'hen') pen.ball(pink, front ? 0 : 0.8, 0.82, 0.17, 0.26);
  } else if (species === 'pig') {
    pen.ball(pink, front ? 0 : 0.78, 0.26, front ? 0.42 : 0.34, 0.33);
    for (const s of [-1, 1]) pen.disc(deep(look, pink, 0.55), (front ? 0 : 0.84) + s * 0.13, 0.26, 0.07, 0.11);
  } else if (species === 'elephant') {
    pen.limb(base, front ? [[0, 0.1], [0.04, 0.8], [0.34, 1.3], [0.72, 1.16]] : [[0.62, 0.1], [1.08, 0.7], [1.2, 1.3], [1.62, 1.42]], [0.36, 0.28, 0.2, 0.15]);
    for (let i = 0; i < 3; i++) pen.line(deep(look, base, 0.35), 0.05, front ? [-0.2, 0.5 + i * 0.2] : [0.72 + i * 0.12, 0.6 + i * 0.22], front ? [0.18, 0.5 + i * 0.2] : [1.08 + i * 0.08, 0.5 + i * 0.22]);
  } else if (species === 'croc') {
    if (front) pen.ball(light(look, base, 0.2), 0, 0.45, 0.76, 0.42);
    const [from, to, y] = front ? [-0.6, 0.6, 0.52] : [0.5, 2, 0.3];
    for (let i = 0; i < 6; i++) pen.facet(look.pale, [mix(from, to, i / 6), y], [mix(from, to, (i + 1) / 6), y], [mix(from, to, (i + 0.5) / 6), y + 0.2]);
    pen.line(feature, 0.07, [from, y], [to, y]);
  } else if (species !== 'frog' && species !== 'badger') {
    const [mx, my, rx, ry] = long ? [front ? 0 : 0.62, 0.48, 0.62, 0.46] : species === 'mouse' || species === 'mole' ? [front ? 0 : 0.72, 0.32, 0.36, 0.26] : [front ? 0 : 0.58, 0.34, 0.5, 0.38];
    pen.ball(soft, mx, my, rx, ry, 0, front ? 0 : undefined);
    if (long) for (const s of [-1, 1]) pen.disc(nose, mx + (front ? 0 : 0.2) + s * 0.2, my - 0.1, 0.07, 0.09);
    else pen.disc(species === 'mouse' || species === 'mole' || species === 'rabbit' ? pink : nose, mx + (front ? 0 : rx * 0.66), my - ry * 0.55, 0.19, 0.14);
  } else if (species === 'badger') pen.disc(nose, front ? 0 : 0.72, 0.42, 0.2, 0.15);
  if (species === 'dog') for (const s of [-1, 1]) pen.blob(mark, [[s * 0.5 + lean, -0.86], [s * 1.02 + lean, -0.72], [s * 1.3 + lean, 0], [s * 1.16 + lean, 0.56], [s * 0.86 + lean, 0.3], [s * 0.78 + lean, -0.36]]);
  // Eyes
  const eyeY = species === 'frog' ? -0.72 : -0.12;
  for (const s of [-1, 1]) {
    const x = species === 'frog' ? s * 0.55 + (front ? 0 : 0.1) : species === 'croc' && !front ? 0.02 + s * 0.24 : face2(s * 0.38);
    const y = species === 'croc' && !front ? -0.44 : eyeY;
    const dark = species === 'badger' ? distinct(mark, [look.pale, look.ink], 95) : species === 'penguin' || species === 'owl' || species === 'monkey' ? nose : feature;
    if (species === 'frog') pen.disc(look.pale, x, y, 0.26);
    const tone = species === 'frog' ? distinct(look.pale, [look.ink, base], 95) : dark;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(tone, 0.1, x, mood === 'sleep' ? y - 0.05 : y + 0.08, 0.15, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(tone, x, y, 0.11, 0.14);
  }
  // Mouth
  const lip = species === 'frog' ? feature : nose;
  if (['penguin', 'owl', 'duck', 'hen', 'croc', 'elephant', 'pig'].includes(species)) return;
  const [ux, uy] = species === 'frog' ? [front ? 0 : 0.2, 0.2] : front ? [0, long ? 0.6 : species === 'fox' || species === 'mongoose' ? 0.5 : 0.42] : [long ? 0.7 : species === 'fox' || species === 'mongoose' ? 1 : 0.66, long ? 0.66 : species === 'fox' || species === 'mongoose' ? 0.52 : 0.44];
  if (mood === 'laugh' || mood === 'open') pen.form(lip, (c) => c.ellipse(ux, uy + 0.12, 0.17, mood === 'open' ? 0.14 : 0.18, 0, 0, TAU), 0);
  else pen.arc(lip, 0.075, ux, uy - 0.02, species === 'frog' ? 0.6 : 0.2, 0.15 * Math.PI, 0.85 * Math.PI);
}

/** Fur, feathers and horns of a kind, made from the palette */
function coatOf(look: Look, species: Species, roll = 0): Coat {
  const { ink, pale, single } = look;
  const n = (hue: number, level: number) => near(look, hue, level);
  const pink = single ? lerpColor(pale, ink, 0.4) : n(8, 0.66);
  const beak = single ? lerpColor(ink, pale, 0.5) : n(36, 0.7);
  const cream = single ? pale : lerpColor(pale, n(40, 0.8), 0.25);
  const grey = lerpColor(ink, pale, 0.58);
  const brown = lerpColor(n(24, 0.4), ink, 0.12);
  const make = (base: string, soft: string, mark: string, nose = pink): Coat => ({ species, base, soft, mark, pink: nose });
  switch (species) {
    case 'bear': return roll < 0.5 ? make(brown, light(look, brown, 0.55), ink) : roll < 0.75 ? make(cream, pale, brown) : make(lerpColor(ink, pale, 0.2), light(look, n(30, 0.6), 0.4), ink);
    case 'fox': case 'mongoose': return make(species === 'fox' ? n(18, 0.56) : lerpColor(n(30, 0.52), grey, 0.45), pale, ink);
    case 'cat': return roll < 0.35 ? make(n(28, 0.62), pale, n(20, 0.4)) : roll < 0.7 ? make(lerpColor(ink, pale, 0.16), pale, ink) : make(grey, pale, ink);
    case 'rabbit': return make(roll < 0.5 ? cream : light(look, brown, 0.3), pale, brown);
    case 'mouse': return make(grey, light(look, grey, 0.6), ink);
    case 'mole': return make(lerpColor(ink, pale, 0.25), light(look, grey, 0.4), ink);
    case 'pig': return make(light(look, pink, 0.4), pale, pink);
    case 'lion': return make(n(42, 0.72), cream, n(20, 0.42));
    case 'goat': return make(roll < 0.5 ? pale : light(look, brown, 0.35), cream, lerpColor(ink, n(36, 0.6), 0.55));
    case 'sheep': return make(lerpColor(ink, pale, 0.3), lerpColor(ink, pale, 0.45), pale);
    case 'cow': return make(roll < 0.5 ? pale : brown, light(look, pink, 0.5), cream);
    case 'dog': return make(roll < 0.5 ? cream : n(32, 0.6), pale, roll < 0.5 ? brown : lerpColor(ink, brown, 0.4));
    case 'monkey': return make(brown, light(look, n(30, 0.7), 0.45), ink);
    case 'elephant': return make(single ? grey : lerpColor(grey, n(215, 0.55), 0.35), pale, pale);
    case 'frog': return make(n(110, 0.56), light(look, n(90, 0.7), 0.4), ink);
    case 'croc': return make(n(130, 0.46), pale, ink);
    case 'badger': return make(grey, pale, lerpColor(ink, pale, 0.08));
    case 'beaver': return make(lerpColor(n(22, 0.42), ink, 0.1), light(look, brown, 0.5), ink);
    case 'walrus': return make(lerpColor(brown, grey, 0.35), light(look, brown, 0.55), pale);
    case 'penguin': return make(lerpColor(ink, pale, 0.12), pale, ink, beak);
    case 'owl': return make(light(look, brown, 0.15), cream, ink, beak);
    case 'duck': return make(roll < 0.5 ? pale : n(50, 0.8), pale, ink, beak);
    case 'hen': return make(roll < 0.6 ? pale : brown, pale, beak, n(4, 0.5));
    case 'camel': return make(lerpColor(n(36, 0.66), pale, 0.15), cream, lerpColor(brown, n(36, 0.6), 0.3));
    case 'horse': return make(roll < 0.5 ? brown : grey, light(look, roll < 0.5 ? brown : grey, 0.35), lerpColor(ink, pale, 0.1));
  }
}

interface Build {
  /** Length of the body, half its height, length of the legs */
  long: number;
  girth: number;
  leg: number;
  /** From the shoulder to the head */
  neck: Dot;
  head: number;
  thick?: number;
  tail?: 'tuft' | 'up' | 'bush' | 'stub' | 'ring';
  hoof?: string;
}

/** An animal on four legs seen from the side, standing on y = 0 and looking to the right */
function beastWalk(pen: Pen, coat: Coat, { long, girth, leg, neck, head, thick = 0.055, tail = 'tuft', hoof }: Build, step = 0.5, mood: Mood = 'smile', over?: () => void, face = 1) {
  const { look } = pen;
  const { base } = coat;
  const far = deep(look, base, 0.18);
  const back = -leg - girth;
  const [hx, sx] = [-long / 2, long / 2];
  const foot = hoof ?? deep(look, base, 0.45);
  const swing = (step - 0.5) * 0.34;
  const limb = (x: number, dx: number, color: string, hind: boolean) => {
    const knee: Dot = [x + dx * 0.5 + (hind ? 0.045 : 0.02), -leg * 0.52];
    pen.limb(color, [[x, back + girth * 0.5], knee, [x + dx, -0.02]], [thick * (hind ? 1.7 : 1.4), thick, thick * 0.82]);
    pen.limb(foot, [[x + dx, -0.03], [x + dx + 0.03, -0.02]], [thick * 0.95, thick * 0.9]);
  };
  limb(hx + 0.12, swing + 0.06, far, true);
  limb(sx - 0.06, -swing + 0.06, far, false);
  if (tail === 'tuft') {
    pen.limb(base, [[hx, back - girth * 0.4], [hx - 0.14, back], [hx - 0.13, -leg * 0.8]], [0.03, 0.022, 0.018]);
    pen.ball(coat.mark, hx - 0.13, -leg * 0.74, 0.045, 0.07);
  } else if (tail === 'up') pen.limb(base, [[hx, back - girth * 0.5], [hx - 0.15, back - girth], [hx - 0.1, back - girth - 0.26]], [0.045, 0.04, 0.025]);
  else if (tail === 'bush') pen.limb(base, [[hx, back - girth * 0.3], [hx - 0.24, back - 0.06], [hx - 0.46, back + 0.08]], [0.05, 0.12, 0.03]);
  else if (tail === 'ring') pen.arc(base, 0.035, hx - 0.05, back - girth * 0.5, 0.05, 1, 6);
  else pen.limb(base, [[hx, back - girth * 0.6], [hx - 0.09, back - girth * 0.9]], [0.05, 0.03]);
  const at: Dot = [sx + neck[0], back + neck[1]];
  if (neck[1] < -0.05) pen.limb(base, [[sx - 0.05, back], [sx + neck[0] * 0.55, back + neck[1] * 0.42], at], [girth * 0.82, girth * 0.52, head * 0.62]);
  const body: Dot[] = [[hx - 0.03, back - girth * 0.1], [hx + 0.08, back - girth], [0, back - girth * 0.9], [sx - 0.04, back - girth * 1.02], [sx + 0.08, back - girth * 0.1], [sx - 0.02, back + girth * 0.9], [0, back + girth], [hx + 0.08, back + girth * 0.8]];
  pen.blob(base, body);
  if (over) pen.clip((c) => traceSmooth(c, body), over);
  limb(hx + 0.04, -swing, base, true);
  limb(sx - 0.02, swing, base, false);
  pen.at(at[0], at[1], head, (p) => beastHead(p, coat, face, mood), 0, false, 0.09);
}

const BUILDS: Record<'camel' | 'goat' | 'dog' | 'lion' | 'cow' | 'horse' | 'fox' | 'pig' | 'sheep', Build> = {
  camel: { long: 0.66, girth: 0.17, leg: 0.52, neck: [0.34, -0.42], head: 0.13, thick: 0.042 },
  goat: { long: 0.6, girth: 0.17, leg: 0.36, neck: [0.18, -0.26], head: 0.14, thick: 0.036, tail: 'stub' },
  dog: { long: 0.52, girth: 0.14, leg: 0.26, neck: [0.14, -0.2], head: 0.17, thick: 0.045, tail: 'up' },
  lion: { long: 0.72, girth: 0.18, leg: 0.34, neck: [0.14, -0.14], head: 0.18, thick: 0.06 },
  cow: { long: 0.8, girth: 0.24, leg: 0.36, neck: [0.2, -0.12], head: 0.18, thick: 0.05 },
  horse: { long: 0.74, girth: 0.19, leg: 0.5, neck: [0.24, -0.36], head: 0.15, thick: 0.048 },
  fox: { long: 0.52, girth: 0.13, leg: 0.24, neck: [0.15, -0.14], head: 0.16, thick: 0.038, tail: 'bush' },
  pig: { long: 0.5, girth: 0.21, leg: 0.18, neck: [0.16, -0.04], head: 0.19, thick: 0.05, tail: 'ring' },
  sheep: { long: 0.5, girth: 0.2, leg: 0.24, neck: [0.17, -0.1], head: 0.14, thick: 0.035, tail: 'stub' },
};

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}/** How bright a colour is between ink (0) and pale (1) */
const levelOf = ({ ink, pale }: Look, color: string) => Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / Math.max(0.05, Math.log(lightness(pale) / lightness(ink)))));

/** At least five clear colours for cloth, all easy to tell from what lies behind */
function clothsOf(look: Look, behind: string): string[] {
  const { brights, single, pale, ink } = look;
  const base = single ? [0.5, 0.78, 0.3, 0.64, 0.9].map((level) => toned(look, brights[0], level)) : brights.length < 5 ? Array.from({ length: 6 }, (_, i) => toned(look, brights[i % brights.length], [0.56, 0.74, 0.42][Math.floor(i / brights.length) % 3])) : brights;
  return base.map((color) => {
    const own = toned(look, color, Math.max(0.42, Math.min(0.84, levelOf(look, color))));
    return distinct(behind, [own, light(look, own, 0.4), deep(look, own, 0.4), pale, ink], 60);
  });
}

/** The numbers 0 to `count` in a mixed order, so that neighbours in a row never repeat */
function deckOf(rand: Rand, count: number): number[] {
  const own = rolls(rand, count);
  return Array.from({ length: count }, (_, i) => i).sort((a, b) => own[a] - own[b]);
}
const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];

/** Like `near`, but clear instead of milky: the hue keeps its strength when it gets lighter */
function vivid(look: Look, hue: number, level: number, most = 54): string {
  if (look.single) return toned(look, look.brights[0], level);
  const { h, s } = rgbToHsl(...hexToRgb(nearestHue(look.brights, hue)));
  return rgbToHex(...hslToRgb(h, Math.min(s, most), 8 + level * 86));
}

// ── Pictures for balloons, one unit to each side ─────────

interface Inks {
  look: Look;
  line: string;
  tone: (hue: number, level: number) => string;
}
type Picture = (pen: Pen, inks: Inks) => void;

const PICTURES = {
  sea: (pen, { tone, line }) => {
    const blue = tone(205, 0.5);
    for (const [i, y] of [-0.55, 0.05, 0.65].entries()) pen.stroke(i === 1 ? line : blue, 0.24, (c) => {
      c.moveTo(-1.1, y + 0.1);
      for (let k = 0; k < 3; k++) c.bezierCurveTo(-0.9 + k * 0.73, y - 0.42, -0.65 + k * 0.73, y - 0.42, -0.37 + k * 0.73, y + 0.1);
    });
  },
  fork: (pen, { tone, line, look }) => {
    pen.ball(look.pale, 0, 0, 0.6);
    pen.disc(tone(200, 0.75), 0, 0, 0.36);
    pen.line(line, 0.15, [-0.98, -0.2], [-0.98, 0.85]);
    for (const x of [-1.18, -0.98, -0.78]) pen.line(line, 0.1, [x, -0.8], [x, -0.35]);
    pen.arc(line, 0.12, -0.98, -0.36, 0.2, 0, Math.PI);
    pen.limb(line, [[0.98, -0.76], [1, 0]], [0.12, 0.14], 0);
    pen.line(line, 0.15, [0.98, 0], [0.98, 0.85]);
  },
  bed: (pen, { tone, line, look }) => {
    pen.line(line, 0.18, [-1.1, -0.7], [-1.1, 0.8]);
    pen.line(line, 0.18, [1.1, -0.1], [1.1, 0.8]);
    pen.box(tone(4, 0.5), -1.05, 0, 2.1, 0.48, 0.12);
    pen.ball(look.pale, -0.68, -0.18, 0.34, 0.22);
    pen.form(tone(46, 0.72), (c) => {
      c.arc(0.46, -0.66, 0.42, 0.9, 5.2);
      c.arc(0.66, -0.7, 0.32, 4.9, 1.3, true);
      c.closePath();
    });
  },
  hook: (pen, { tone, line }) => { // Means nothing at all
    pen.curve(line, 0.24, [...Array.from({ length: 13 }, (_, i): Dot => polar(0.12 + i * 0.052, i * 0.82, -0.2, -0.25)), [0.2, 0.62], [0.62, 0.3], [1.02, 0.66]]);
    for (const [x, y] of [[0.86, -0.72], [-0.86, 0.78]]) pen.disc(tone(4, 0.5), x, y, 0.21);
  },
  ice: (pen, { tone, look }) => {
    pen.poly(tone(34, 0.66), [[-0.42, -0.02], [0.42, -0.02], [0, 1.1]]);
    pen.ball(tone(345, 0.7), -0.26, -0.26, 0.36);
    pen.ball(look.pale, 0.28, -0.26, 0.36);
    pen.ball(tone(24, 0.42), 0, -0.7, 0.36);
  },
  ship: (pen, { tone, line, look }) => {
    pen.line(line, 0.12, [0, 0.4], [0, -1.05]);
    pen.poly(look.pale, [[0.1, -1], [0.9, 0.22], [0.1, 0.22]]);
    pen.poly(tone(46, 0.74), [[-0.1, -0.8], [-0.72, 0.22], [-0.1, 0.22]]);
    pen.poly(tone(4, 0.5), [[-1.1, 0.38], [1.1, 0.38], [0.74, 0.92], [-0.74, 0.92]]);
  },
  hill: (pen, { tone, look }) => {
    pen.poly(tone(210, 0.42), [[-1.2, 0.85], [-0.3, -0.85], [0.6, 0.85]]);
    pen.poly(tone(210, 0.56), [[-0.2, 0.85], [0.52, -0.35], [1.25, 0.85]]);
    pen.facet(look.pale, [-0.3, -0.85], [0.02, -0.25], [-0.2, -0.38], [-0.34, -0.12], [-0.62, -0.25]);
  },
  camel: (pen, { tone, look }) => pen.at(-0.25, 0.95, 1.55, (p) => beastWalk(p, coatOf(look, 'camel'), { ...BUILDS.camel, thick: 0.06, neck: [0.3, -0.34], head: 0.16 }, 0.5, 'smile', () => p.flat(tone(4, 0.5), -0.14, -1, 0.28, 0.6)), 0, false, 0.03),
  sun: (pen, { tone }) => {
    const gold = tone(46, 0.74);
    for (let i = 0; i < 10; i++) pen.line(gold, 0.17, polar(0.74, (i / 10) * TAU), polar(1.05, (i / 10) * TAU));
    pen.ball(gold, 0, 0, 0.52);
  },
  tower: (pen, { tone, line }) => {
    pen.poly(tone(32, 0.66), [[-0.5, 0.95], [0.5, 0.95], [0.34, -0.42], [-0.34, -0.42]]);
    pen.poly(tone(4, 0.5), [[-0.55, -0.4], [0.55, -0.4], [0, -1.15]]);
    pen.disc(line, 0, -0.06, 0.15);
    pen.form(line, (c) => {
      c.moveTo(-0.17, 0.95);
      c.lineTo(-0.17, 0.62);
      c.arc(0, 0.62, 0.17, Math.PI, 0);
      c.lineTo(0.17, 0.95);
    }, 0);
  },
  fish: (pen, { tone, line, look }) => {
    const color = tone(20, 0.6);
    pen.poly(color, [[0.55, 0], [1.15, -0.5], [1.15, 0.5]]);
    pen.ball(color, -0.15, 0, 0.88, 0.52);
    pen.arc(look.pale, 0.1, -0.7, 0, 0.45, -0.8, 0.8);
    pen.disc(line, -0.65, -0.12, 0.1);
  },
  ways: (pen, { tone, line }) => { // Everywhere
    for (let i = 0; i < 6; i++) pen.at(0, 0, 1, (p) => {
      const color = i % 2 ? line : tone(4, 0.5);
      p.line(color, 0.15, [0.2, 0], [0.72, 0]);
      p.facet(color, [0.62, -0.26], [1.12, 0], [0.62, 0.26]);
    }, (i / 6) * TAU + 0.3);
  },
  pot: (pen, { tone }) => {
    const color = tone(150, 0.46);
    pen.arc(color, 0.15, 0.78, 0.12, 0.32, -1.6, 1.6);
    pen.limb(color, [[-0.6, 0.35], [-0.95, 0], [-1.15, -0.32]], [0.18, 0.12, 0.09]);
    pen.ball(color, 0, 0.18, 0.76, 0.64);
    pen.ball(color, 0, -0.5, 0.36, 0.13);
    pen.ball(color, 0, -0.7, 0.12);
  },
  key: (pen, { tone }) => {
    const gold = tone(44, 0.66);
    pen.arc(gold, 0.24, -0.62, 0, 0.38, 0, TAU);
    pen.line(gold, 0.22, [-0.2, 0], [1.05, 0]);
    for (const x of [0.62, 0.98]) pen.line(gold, 0.2, [x, 0], [x, 0.42]);
  },
  heart: (pen, { tone }) => pen.form(tone(4, 0.5), (c) => {
    c.moveTo(0, 0.9);
    c.bezierCurveTo(-1.6, -0.2, -0.75, -1.3, 0, -0.42);
    c.bezierCurveTo(0.75, -1.3, 1.6, -0.2, 0, 0.9);
  }),
  duck: (pen, { tone, line }) => {
    const color = tone(48, 0.8);
    pen.blob(color, [[-1.05, -0.1], [-0.4, 0.05], [0.3, 0], [0.8, 0.25], [0.55, 0.8], [-0.5, 0.82], [-0.95, 0.4]]);
    pen.poly(tone(22, 0.58), [[0.75, -0.55], [1.2, -0.36], [0.72, -0.24]]);
    pen.ball(color, 0.42, -0.42, 0.42);
    pen.disc(line, 0.54, -0.52, 0.09);
  },
} satisfies Record<string, Picture>;

interface Shop {
  look: Look;
  tone: (hue: number, level: number) => string;
  liquids: readonly string[];
  cloths: readonly string[];
  white: string;
  glass: string;
  wood: string;
  wall: string;
}

// ── Liquids ─────────

/** A thick stream with a light line along it */
function stream(pen: Pen, { look }: Shop, color: string, width: number, points: readonly Dot[]) {
  pen.curve(deep(look, color, 0.72), width + pen.rim * 2, points);
  pen.curve(color, width, points);
  pen.curve(light(look, color, 0.55), width * 0.22, points.map(([x, y]): Dot => [x - width * 0.2, y - width * 0.12]));
}

function glow(pen: Pen, color: string, x: number, y: number, r: number) {
  for (const [k, alpha] of [[1.5, 0.12], [1.22, 0.16], [0.98, 0.2]]) pen.disc(withAlpha(color, alpha), x, y, r * k);
}

function bubbles(pen: Pen, { look, white }: Shop, color: string, spots: readonly (readonly [number, number, number])[]) {
  for (const [x, y, r] of spots) {
    pen.ball(light(look, color, 0.3), x, y, r, r, 0, 0.014);
    pen.disc(white, x - r * 0.32, y - r * 0.34, r * 0.26);
  }
}

// ── Bottles, about one unit high, standing on y = 0 ─────────

interface Bottle {
  wide: number;
  /** The right half from the mouth to the foot, or the whole outline if `whole` is set */
  line: readonly Dot[];
  whole?: boolean;
  /** Straight edges */
  hard?: boolean;
  /** Middle of the mouth and half its width */
  mouth: readonly [number, number, number];
  /** Where the liquid stands */
  level: number;
  top: 'cork' | 'ball' | 'lid' | 'open' | 'heart';
  extra?: (pen: Pen, shop: Shop, color: string) => void;
}

const eyes = (pen: Pen, { look, white }: Shop, y: number, gap: number, r: number) => {
  for (const s of [-1, 1]) {
    pen.ball(white, s * gap, y, r, r, 0, 0.012);
    pen.disc(look.ink, s * gap + r * 0.2, y, r * 0.5);
  }
};

const BOTTLES: readonly Bottle[] = [
  { wide: 0.86, line: [[0.09, -1.1], [0.09, -0.76], [0.3, -0.62], [0.38, -0.34], [0.26, -0.06], [0.1, 0]], mouth: [0, -1.1, 0.09], level: -0.5, top: 'cork' },
  { wide: 0.84, hard: true, line: [[0.09, -1.12], [0.09, -0.74], [0.39, -0.08], [0.35, 0]], mouth: [0, -1.12, 0.09], level: -0.4, top: 'cork' },
  { wide: 0.5, hard: true, line: [[0.12, -1.26], [0.12, -1.16], [0.19, -1.1], [0.19, 0]], mouth: [0, -1.26, 0.12], level: -0.86, top: 'ball', extra: (pen, { look }, color) => {
    for (const y of [-0.3, -0.6, -0.9]) pen.line(deep(look, color, 0.5), 0.022, [-0.18, y], [-0.08, y]);
  } },
  { wide: 0.96, whole: true, line: [[-0.08, -0.98], [-0.08, -0.72], [-0.3, -0.82], [-0.44, -0.58], [-0.3, -0.26], [0, 0], [0.3, -0.26], [0.44, -0.58], [0.3, -0.82], [0.08, -0.72], [0.08, -0.98]], mouth: [0, -0.98, 0.08], level: -0.6, top: 'heart' },
  { wide: 0.8, hard: true, line: [[0.12, -1], [0.12, -0.78], [0.32, -0.7], [0.32, 0]], mouth: [0, -1, 0.12], level: -0.52, top: 'ball', extra: (pen, { white }) => {
    for (const [x, y] of [[-0.15, -0.35], [0.15, -0.35], [0, -0.17], [0, -0.52]]) pen.poly(withAlpha(white, 0.45), [[x, y - 0.12], [x + 0.11, y], [x, y + 0.12], [x - 0.11, y]], 0);
  } },
  { wide: 0.76, line: [[0.07, -1.2], [0.08, -1], [0.24, -0.86], [0.24, -0.68], [0.1, -0.56], [0.3, -0.42], [0.34, -0.2], [0.2, 0]], mouth: [0, -1.2, 0.07], level: -0.78, top: 'cork' },
  { wide: 0.78, line: [[0.07, -1.24], [0.09, -0.98], [0.14, -0.78], [0.34, -0.42], [0.34, -0.16], [0.18, 0]], mouth: [0, -1.24, 0.07], level: -0.62, top: 'ball' },
  { wide: 0.86, whole: true, line: [[-0.1, -1.04], [-0.12, -0.92], [-0.27, -1], [-0.3, -0.72], [-0.24, -0.58], [-0.36, -0.3], [-0.3, 0], [0.3, 0], [0.36, -0.3], [0.24, -0.58], [0.3, -0.72], [0.27, -1], [0.12, -0.92], [0.1, -1.04]], hard: true, mouth: [0, -1.02, 0.1], level: -0.66, top: 'cork', extra: (pen, shop) => { // A cat made of glass
    eyes(pen, shop, -0.78, 0.11, 0.06);
    for (const s of [-1, 1]) for (const k of [-0.03, 0.03]) pen.line(shop.look.ink, 0.014, [s * 0.1, -0.67 + k], [s * 0.27, -0.68 + k * 2]);
  } },
  { wide: 0.96, whole: true, line: [[0.02, -1.1], [0.22, -1.1], [0.18, -0.92], [-0.02, -0.76], [-0.1, -0.5], [0.06, -0.24], [0.4, -0.22], [0.16, 0], [-0.2, -0.04], [-0.42, -0.36], [-0.38, -0.7], [-0.16, -0.94]], mouth: [0.12, -1.1, 0.08], level: -0.58, top: 'cork' }, // Moon
  { wide: 0.72, hard: true, line: [[0.3, -1.1], [0.3, -1], [0.06, -0.56], [0.3, -0.1], [0.3, 0]], mouth: [0, -1.1, 0.24], level: -0.8, top: 'lid' },
  { wide: 1.1, whole: true, line: [[0.42, -0.92], [0.52, -0.86], [0.38, -0.62], [0.5, -0.36], [0.2, -0.16], [-0.24, -0.18], [-0.5, -0.42], [-0.26, -0.66], [0.14, -0.68], [0.28, -0.72]], mouth: [0.48, -0.9, 0.07], level: -0.5, top: 'cork', extra: (pen, { look, white, wood }) => { // Fish
    pen.ball(white, -0.28, -0.46, 0.07);
    pen.disc(look.ink, -0.3, -0.46, 0.032);
    for (const x of [-0.14, 0.14]) pen.limb(light(look, wood, 0.3), [[x, -0.16], [x * 1.4, 0]], [0.04, 0.04]);
  } },
  { wide: 0.86, line: [[0.28, -0.84], [0.25, -0.78], [0.35, -0.68], [0.37, -0.12], [0.3, 0]], mouth: [0, -0.86, 0.27], level: -0.6, top: 'lid', extra: (pen, { tone, white }) => { // Mushrooms
    for (const [x, y, s] of [[-0.16, -0.1, 1], [0.15, -0.16, 1.25], [0, -0.38, 0.9]]) {
      pen.limb(white, [[x, y], [x, y - 0.1 * s]], [0.034, 0.03]);
      pen.form(tone(4, 0.5), (c) => {
        c.arc(x, y - 0.1 * s, 0.1 * s, Math.PI, TAU);
        c.closePath();
      }, 0.014);
      for (const k of [-0.05, 0.04]) pen.disc(white, x + k * s, y - 0.14 * s, 0.018);
    }
  } },
  { wide: 0.82, hard: true, line: [[0.08, -1.12], [0.08, -0.8], [0.36, -0.46], [0.14, 0]], mouth: [0, -1.12, 0.08], level: -0.56, top: 'ball', extra: (pen, { white }) => {
    pen.facet(withAlpha(white, 0.4), [-0.36, -0.46], [-0.08, -0.78], [-0.12, -0.46]);
    pen.facet(withAlpha(white, 0.22), [-0.12, -0.46], [0.12, -0.46], [0, 0]);
  } },
  { wide: 0.92, line: [[0.07, -1.16], [0.08, -0.98], [0.34, -0.84], [0.42, -0.58], [0.16, -0.5], [0.15, -0.14], [0.26, 0]], mouth: [0, -1.16, 0.07], level: -0.74, top: 'cork', extra: (pen, { white }) => { // Mushroom
    for (const [x, y, r] of [[-0.22, -0.68, 0.055], [0.04, -0.8, 0.045], [0.22, -0.66, 0.05]]) pen.disc(withAlpha(white, 0.7), x, y, r);
  } },
  { wide: 0.9, whole: true, line: [[-0.24, -1.02], [0.06, -1.02], [0.08, -0.44], [0.36, -0.28], [0.42, -0.08], [0.34, 0], [-0.26, 0], [-0.24, -0.5]], mouth: [-0.09, -1.02, 0.15], level: -0.7, top: 'open', extra: (pen, { white }) => { // Boot
    for (const y of [-0.8, -0.66, -0.52]) pen.line(white, 0.03, [-0.06, y], [0.06, y + 0.06]);
  } },
  { wide: 0.9, line: [[0.1, -0.86], [0.1, -0.7], [0.4, -0.5], [0.42, -0.22], [0.24, 0]], mouth: [0, -0.86, 0.1], level: -0.5, top: 'heart', extra: (pen, shop) => {
    eyes(pen, shop, -0.36, 0.14, 0.08);
    pen.arc(shop.look.ink, 0.03, 0, -0.26, 0.1, 0.3, 2.84);
  } },
  { wide: 1.02, whole: true, line: [[-0.52, -0.92], [-0.42, -1], [-0.3, -0.82], [-0.04, -0.72], [0.3, -0.66], [0.42, -0.36], [0.26, -0.06], [-0.08, -0.04], [-0.26, -0.3], [-0.28, -0.58], [-0.44, -0.76]], mouth: [-0.48, -0.97, 0.06], level: -0.46, top: 'open', extra: (pen, { look, wood }) => { // Retort
    pen.limb(light(look, wood, 0.3), [[-0.18, -0.02], [0.34, -0.02]], [0.035, 0.035]);
  } },
  { wide: 0.62, hard: true, line: [[0.1, -1.3], [0.07, -1.24], [0.07, -0.5], [0.25, -0.4], [0.25, 0]], mouth: [0, -1.3, 0.1], level: -0.66, top: 'ball' },
];

function traceBottle({ line, whole, hard }: Bottle) {
  const points: Dot[] = whole ? [...line] : [...line, ...[...line].reverse().map(([x, y]): Dot => [-x, y])];
  return (c: Ctx) => {
    if (!hard) {
      traceSmooth(c, points);
      return;
    }
    for (const point of points) c.lineTo(...point);
    c.closePath();
  };
}

function bottle(pen: Pen, shop: Shop, kind: number, color: string, second: string, fill = 1) {
  const { look, white, glass, tone } = shop;
  const form = BOTTLES[kind];
  const trace = traceBottle(form);
  const level = form.level * fill;
  const half = form.wide / 2 + 0.06;
  pen.form(glass, trace);
  pen.clip(trace, () => {
    pen.form(color, (c) => {
      c.moveTo(-half, level);
      c.quadraticCurveTo(-half / 2, level - 0.07, 0, level);
      c.quadraticCurveTo(half / 2, level + 0.07, half, level);
      c.lineTo(half, 0.1);
      c.lineTo(-half, 0.1);
      c.closePath();
    }, 0.012);
    // It turns inside
    const mid = level / 2;
    const r = Math.min(-mid * 0.85, form.wide * 0.4);
    pen.curve(second, 0.085, Array.from({ length: 13 }, (_, i): Dot => {
      const [x, y] = polar(r * (0.12 + i * 0.075), i * 0.72 + kind);
      return [x, mid + y];
    }));
    bubbles(pen, shop, color, [[-0.13, level * 0.72, 0.04], [0.14, level * 0.42, 0.052], [0.02, level * 0.2, 0.034]]);
    pen.limb(withAlpha(white, 0.55), [[-form.wide * 0.3, -0.62], [-form.wide * 0.33, -0.2]], [0.026, 0.03], 0);
  });
  pen.stroke(deep(look, glass, 0.6), 0.03, trace);
  form.extra?.(pen, shop, color);
  const [mx, my, mw] = form.mouth;
  if (form.top === 'lid') {
    pen.box(tone(28, 0.5), mx - mw - 0.05, my - 0.1, mw * 2 + 0.1, 0.13, 0.03);
    pen.ball(tone(46, 0.72), mx, my - 0.13, 0.05);
    return;
  }
  pen.limb(light(look, glass, 0.4), [[mx - mw, my], [mx + mw, my]], [0.03, 0.03]);
  if (form.top === 'cork') pen.poly(tone(32, 0.62), [[mx - mw * 0.8, my - 0.02], [mx + mw * 0.8, my - 0.02], [mx + mw, my - 0.15], [mx - mw, my - 0.15]]);
  else if (form.top === 'ball') pen.ball(second, mx, my - 0.1, 0.085);
  else if (form.top === 'heart') pen.at(mx, my - 0.11, 0.1, (p) => PICTURES.heart(p, { look, line: look.ink, tone }), 0, false, 0.14);
}

// ── Who got something of it ─────────

interface Mishap {
  pen: Pen;
  shop: Shop;
  roll: readonly number[];
  color: (at: number) => string;
  play: (at: number, x: number, y: number, pose: Pose, extra?: Extras, change?: Partial<Wear>, scale?: number) => void;
}

/** A pointed hat for a head with a radius of one */
const witchHat = (color: string, band: string) => (h: Pen) => {
  h.poly(color, [[-0.86, -0.62], [0.86, -0.62], [0.34, -1.5], [0.6, -2.2], [-0.1, -1.76]]);
  h.limb(band, [[-0.78, -0.74], [0.78, -0.74]], [0.16, 0.16]);
  h.ball(color, 0, -0.58, 1.5, 0.24);
};

const MISHAPS: readonly { wide: number; draw: (mishap: Mishap) => void }[] = [
  { // The broom has legs and uses them
    wide: 1.15,
    draw: ({ pen, shop, color }) => {
      const { look, tone, wood } = shop;
      const straw = tone(44, 0.68);
      pen.at(0, 0, 1, (p) => {
        for (const [a, b, c] of [[[-0.06, -0.52], [-0.28, -0.34], [-0.4, -0.1]], [[0.06, -0.52], [0.26, -0.36], [0.14, -0.06]]] as const) {
          p.limb(look.skins[0], [a, b, c], [0.05, 0.045, 0.036]);
          p.blob(color(1), [[c[0] - 0.05, c[1] - 0.05], [c[0] + 0.05, c[1] - 0.05], [c[0] + 0.17, c[1] + 0.03], [c[0] + 0.15, c[1] + 0.08], [c[0] - 0.05, c[1] + 0.08]]);
        }
        p.at(0, -0.5, 1, (q) => {
          q.limb(light(look, wood, 0.4), [[0, -0.3], [0.04, -1.16]], [0.04, 0.036]);
          q.poly(straw, [[-0.1, -0.44], [0.12, -0.44], [0.27, -0.06], [0.18, 0.04], [0.08, -0.02], [0, 0.06], [-0.1, -0.02], [-0.18, 0.04], [-0.27, -0.06]]);
          for (const x of [-0.13, 0, 0.13]) q.line(deep(look, straw, 0.35), 0.018, [x * 0.5, -0.4], [x, -0.06]);
          q.limb(color(2), [[-0.12, -0.42], [0.14, -0.42]], [0.045, 0.045]);
          eyes(q, shop, -0.24, 0.085, 0.068);
          q.arc(look.ink, 0.024, 0.01, -0.16, 0.05, 0.3, 2.84);
        }, 0.14);
      });
      for (const y of [-0.9, -0.66]) pen.line(shop.white, 0.026, [-0.5, y], [-0.28, y]);
    },
  },
  { // The cat is transparent up to the tail
    wide: 1.4,
    draw: ({ pen, shop, roll }) => {
      const { look, white } = shop;
      const coat = coatOf(look, 'cat', roll[0] * 0.35);
      const shape = (p: Pen) => {
        for (const x of [-0.3, -0.18, 0.2, 0.32]) p.limb(white, [[x, -0.32], [x + 0.03, -0.05]], [0.07, 0.055]);
        p.blob(white, [[-0.42, -0.4], [-0.3, -0.56], [0.1, -0.52], [0.36, -0.62], [0.42, -0.36], [0.2, -0.22], [-0.3, -0.22]]);
        p.at(0.44, -0.74, 0.25, (h) => {
          for (const s of [-1, 1]) h.poly(white, [[s * 0.2, -0.76], [s * 0.86, -1.36], [s * 0.94, -0.2]]);
          h.ball(white, 0, 0, 1, 0.94);
        }, 0, false, 0.08);
      };
      pen.ctx.save();
      pen.ctx.globalAlpha *= 0.3;
      shape(pen);
      pen.ctx.restore();
      pen.at(0.44, -0.74, 0.25, (h) => {
        for (const s of [-1, 1]) {
          h.ball(white, s * 0.36, -0.1, 0.24, 0.28);
          h.disc(look.ink, s * 0.36 + 0.06, -0.08, 0.12, 0.18);
          for (const k of [0, 1]) h.line(white, 0.07, [s * 0.5, 0.36 + k * 0.16], [s * 1.2, 0.3 + k * 0.26]);
        }
        h.arc(white, 0.1, 0, 0.3, 0.3, 0.3, 2.84);
      }, 0, false, 0.08);
      for (const [x, y] of [[-0.36, -0.03], [-0.2, -0.03], [0.24, -0.03], [0.38, -0.03]]) pen.arc(white, 0.026, x, y - 0.03, 0.07, 0, Math.PI);
      const tail: Dot[] = [[-0.36, -0.46], [-0.58, -0.6], [-0.54, -0.92], [-0.34, -1.08]];
      pen.limb(coat.base, tail, [0.085, 0.085, 0.08, 0.06]);
      for (const [x, y] of [[-0.52, -0.56], [-0.57, -0.76], [-0.47, -0.96]]) pen.ball(deep(look, coat.base, 0.4), x, y, 0.07, 0.022, 0.4, 0);
    },
  },
  { // The frog was a prince and is content now
    wide: 1.25,
    draw: ({ pen, shop, color, roll }) => {
      const { look, tone, white } = shop;
      const coat = coatOf(look, 'frog');
      pen.box(color(3), -0.52, -0.2, 1.04, 0.2, 0.1);
      for (const s of [-1, 1]) pen.ball(tone(46, 0.72), s * 0.52, -0.1, 0.05);
      for (const s of [-1, 1]) {
        pen.limb(coat.base, [[s * 0.16, -0.32], [s * 0.42, -0.5], [s * 0.4, -0.24]], [0.1, 0.09, 0.07]);
        pen.limb(coat.base, [[s * 0.36, -0.22], [s * 0.52, -0.2]], [0.05, 0.04]);
      }
      pen.blob(coat.base, [[0, -0.76], [0.26, -0.6], [0.3, -0.28], [0, -0.17], [-0.3, -0.28], [-0.26, -0.6]]);
      pen.disc(coat.soft, 0, -0.38, 0.2, 0.18);
      for (const s of [-1, 1]) pen.limb(coat.base, [[s * 0.24, -0.6], [s * 0.3, -0.4], [s * 0.08, -0.36]], [0.055, 0.05, 0.045]);
      pen.at(0, -0.9, 0.29, (h) => {
        beastHead(h, coat, 0, roll[1] < 0.5 ? 'shut' : 'smile');
        h.poly(tone(46, 0.76), [[-0.5, -0.76], [-0.62, -1.5], [-0.26, -1.16], [0, -1.62], [0.26, -1.16], [0.62, -1.5], [0.5, -0.76]]);
        for (const x of [-0.28, 0, 0.28]) h.disc(tone(4, 0.5), x, -0.94, 0.09);
      }, 0, false, 0.07);
      pen.line(white, 0.02, [-0.4, -0.12], [0.4, -0.12]);
    },
  },
  { // The bill is a poem
    wide: 1.4,
    draw: ({ play, shop, color }) => {
      const { look, tone, white } = shop;
      play(0, -0.14, 0, posed('hold', { hands: [[0.24, -0.8], [0.38, -0.78]], arms: [1, -1], mood: 'laugh' }), {
        head: witchHat(color(1), tone(46, 0.72)),
        held: [null, (h) => {
          h.blob(white, [[-0.2, -0.24], [0.24, -0.24], [0.26, 0.16], [0.2, 0.5], [0.32, 0.72], [-0.06, 0.74], [-0.18, 0.46], [-0.14, 0.12]]);
          for (let i = 0; i < 5; i++) h.curve(look.ink, 0.016, Array.from({ length: 6 }, (_, k): Dot => [-0.09 + k * 0.045 * (i % 2 ? 0.75 : 1), -0.12 + i * 0.12 + (k % 2 ? 0.014 : -0.014)]));
          h.at(0.1, 0.56, 0.075, (q) => PICTURES.heart(q, { look, line: look.ink, tone }), 0, false, 0.1);
          h.limb(white, [[-0.2, -0.24], [0.24, -0.24]], [0.035, 0.035]);
        }],
      }, { legs: 'robe', hat: 'none', style: 1 }, 1);
    },
  },
  { // The dog has wings and does not know what for
    wide: 1.4,
    draw: ({ pen, shop, roll, color }) => {
      const { white, look } = shop;
      pen.at(0, -0.36, 0.94, (p) => {
        beastWalk(p, coatOf(look, 'dog', roll[2]), BUILDS.dog, 0.9, 'open');
        for (const [s, c] of [[0, white], [1, light(look, color(2), 0.5)]] as const) p.blob(c, [[0.06, -0.42 + s * 0.02], [-0.1, -0.8 + s * 0.1], [-0.42, -1.02 + s * 0.14], [-0.46, -0.84 + s * 0.1], [-0.36, -0.76 + s * 0.08], [-0.36, -0.64 + s * 0.06], [-0.22, -0.58 + s * 0.05], [-0.14, -0.42]]);
      }, -0.12);
      for (const x of [-0.24, 0.1]) pen.arc(white, 0.024, x, -0.2, 0.09, 0.4, 2.74);
    },
  },
  { // The pig is lighter than air
    wide: 1.15,
    draw: ({ pen, shop, color }) => {
      const { look } = shop;
      const coat = coatOf(look, 'pig');
      pen.curve(look.pale, 0.024, [[0, -0.72], [0.08, -0.5], [-0.06, -0.3], [0.02, -0.12]]);
      pen.box(color(1), -0.13, -0.14, 0.3, 0.14, 0.03);
      pen.ball(coat.base, 0, -1.08, 0.42, 0.4);
      for (const [x, y, t] of [[-0.38, -0.86, 0.6], [0.36, -0.86, -0.6], [-0.44, -1.18, 1.5], [0.44, -1.18, -1.5]]) pen.at(x, y, 1, (p) => {
        p.limb(coat.base, [[0, -0.05], [0, 0.08]], [0.07, 0.06]);
        p.limb(deep(look, coat.base, 0.5), [[0, 0.09], [0, 0.1]], [0.055, 0.055]);
      }, t);
      pen.at(0, -1.12, 0.28, (h) => beastHead(h, coat, 0, 'open'), 0, false, 0.075);
    },
  },
  { // The apprentice mops and has long ears since this morning
    wide: 1.4,
    draw: ({ play, shop, color }) => {
      const { look, tone, white } = shop;
      const { base, pink } = coatOf(look, 'rabbit', 0.2);
      play(0, -0.08, 0, posed('hold', { hands: [[0.16, -0.66], [0.3, -0.54]], mood: 'puff' }), {
        head: (h) => {
          for (const s of [-1, 1]) {
            h.limb(base, [[s * 0.3, -0.9], [s * 0.42, -1.6], [s * (s > 0 ? 1 : 0.6), s > 0 ? -1.7 : -2.4]], [0.2, 0.27, 0.13]);
            h.limb(pink, [[s * 0.32, -1.1], [s * 0.42, -1.6], [s * (s > 0 ? 0.86 : 0.56), s > 0 ? -1.66 : -2.1]], [0.08, 0.12, 0.05], 0);
          }
        },
        held: [null, (h) => {
          h.line(tone(32, 0.6), 0.034, [-0.22, -0.4], [0.2, 0.42]);
          for (let i = 0; i < 6; i++) h.curve(i % 2 ? white : light(look, color(2), 0.4), 0.05, [[0.2, 0.4], [0.12 + i * 0.05, 0.46], [0.04 + i * 0.075, 0.54]]);
        }],
      }, { hat: 'none', style: 0, child: true }, 0.96);
    },
  },
  { // The kettle has had enough and goes home
    wide: 1.2,
    draw: ({ pen, shop, color }) => {
      const { look } = shop;
      const iron = lerpColor(look.ink, look.pale, 0.24);
      for (const [x, dx] of [[-0.18, -0.14], [0.18, 0.1]]) {
        pen.limb(iron, [[x, -0.3], [x + dx, -0.08]], [0.05, 0.045]);
        pen.limb(color(1), [[x + dx - 0.03, -0.04], [x + dx + 0.12, -0.04]], [0.05, 0.04]);
      }
      glow(pen, color(0), 0, -0.86, 0.34);
      pen.blob(iron, [[-0.38, -0.86], [0.38, -0.86], [0.46, -0.52], [0.24, -0.22], [-0.24, -0.22], [-0.46, -0.52]]);
      pen.ball(iron, 0, -0.86, 0.46, 0.11);
      pen.disc(color(0), 0, -0.87, 0.38, 0.07);
      bubbles(pen, shop, color(0), [[-0.2, -0.94, 0.1], [0.04, -1, 0.13], [0.24, -0.93, 0.09], [0.12, -1.22, 0.06], [-0.1, -1.3, 0.045]]);
      eyes(pen, shop, -0.58, 0.15, 0.09);
      pen.arc(look.pale, 0.03, 0.02, -0.32, 0.1, Math.PI + 0.4, TAU - 0.4);
    },
  },
  { // One leg of each colour, and dots
    wide: 1.4,
    draw: ({ pen, shop, roll, color }) => {
      const { look } = shop;
      const coat = coatOf(look, roll[3] < 0.5 ? 'goat' : 'sheep');
      const area: Area = [-0.5, -0.9, 0.5, 0];
      pen.at(-0.08, 0, 1.1, (p) => beastWalk(p, coat, roll[3] < 0.5 ? BUILDS.goat : BUILDS.sheep, 0.8, 'open', () => {
        for (let i = 0; i < 7; i++) p.flat(color(i), -0.42 + i * 0.12, area[1], 0.121, 0.9);
      }));
    },
  },
  { // She only wanted to look how much was left
    wide: 1.15,
    draw: ({ pen, shop, play, color }) => {
      const { look, glass, tone, white } = shop;
      const trace = (c: Ctx) => traceSmooth(c, [[-0.13, -1.34], [0.13, -1.34], [0.14, -1.1], [0.44, -0.86], [0.46, -0.24], [0.3, 0], [-0.3, 0], [-0.46, -0.24], [-0.44, -0.86], [-0.14, -1.1]]);
      glow(pen, color(0), 0, -0.6, 0.6);
      pen.form(glass, trace);
      pen.clip(trace, () => {
        pen.flat(color(0), -0.6, -0.34, 1.2, 0.5);
        play(0, 0, -0.03, posed('stand', { hands: [[-0.26, -0.72], [0.26, -0.72]], mood: 'open' }), { head: witchHat(color(1), tone(4, 0.5)) }, { legs: 'robe', hat: 'none' }, 0.86);
        pen.flat(withAlpha(color(0), 0.6), -0.6, -0.34, 1.2, 0.5);
        pen.limb(withAlpha(white, 0.55), [[-0.35, -0.8], [-0.36, -0.4]], [0.03, 0.03], 0);
      });
      pen.stroke(deep(look, glass, 0.6), 0.034, trace);
      pen.poly(tone(32, 0.62), [[-0.1, -1.36], [0.1, -1.36], [0.13, -1.52], [-0.13, -1.52]]);
    },
  },
];

const HIGH = 2.12;

// scheme-mode: semantic — bg tints the wood behind the shelves, foregrounds for liquids and clothes
export const potionShopSpills: PatternGenerator = {
  name: 'potion-shop-spills',
  displayName: 'Potion Shop Spills',
  description:
    'Somebody knocked against the shelf and now everything mixes: the broom has legs, the cat is transparent up to its tail, the frog was a prince and is content now, and the bill is a poem.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bottleSize = getParam(options, paramDefs, 'bottleSize');
    const liquids = Math.round(getParam(options, paramDefs, 'liquids'));
    const accidents = getParam(options, paramDefs, 'accidents');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.218, 64);
    const [slideX, slideY, firstRow, woodHue, firstColor] = rolls(forkRand(rand), 5);
    const mishaps = deckOf(forkRand(rand), MISHAPS.length);
    const forms = deckOf(forkRand(rand), BOTTLES.length);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.018);

    const tone = (hue: number, level: number) => near(look, hue, level);
    const hue = [28, 12, 212][Math.floor(woodHue * 3)];
    const dark = single ? lerpColor(ink, look.brights[0], 0.3) : vivid(look, hue, 0.24, 44);
    const wall = lerpColor(lerpColor(dark, ink, 0.2), bg, night ? 0.35 : 0.05);
    const wood = single ? lerpColor(ink, look.brights[0], 0.62) : vivid(look, 28, night ? 0.36 : 0.42, 50);
    const cloths = clothsOf(look, wall);
    const juices = (single ? [0.62, 0.86, 0.5, 0.74, 0.56, 0.8, 0.68].map((level) => toned(look, look.brights[0], level)) : [130, 330, 46, 200, 4, 275, 24].map((h, i) => vivid(look, h, [0.56, 0.66, 0.58, 0.6, 0.56, 0.66, 0.6][i], 90))).slice(0, liquids);
    const shop: Shop = { look, tone, liquids: juices, cloths, white: lerpColor(pale, '#ffffff', single ? 0 : 0.4), glass: lerpColor(wall, pale, 0.42), wood, wall };

    // Between two accidents stand two bottles, and now and then something runs down
    interface Item { wide: number; kind: 'bottle' | 'mishap' | 'fall'; at: number; }
    const order: Item[] = [];
    let used = 0;
    for (let i = 0; i < 12; i++) {
      if (i % 2 === 0) order.push({ wide: 1.34, kind: 'fall', at: i });
      const mishap = mishaps[i % mishaps.length];
      order.push({ wide: MISHAPS[mishap].wide, kind: 'mishap', at: mishap });
      for (let k = 0; k < 2; k++) {
        const form = forms[used++ % forms.length];
        order.push({ wide: BOTTLES[form].wide + 0.1, kind: 'bottle', at: form });
      }
    }
    const LENGTH = order.reduce((sum, { wide }) => sum + wide, 0);
    const [offX, offY] = [(slideX - 0.5) * LENGTH, (slideY - 0.5) * HIGH + 0.6];

    pen.flat(wall, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [r0, r1] = [Math.floor((-halfY - offY) / HIGH), Math.ceil((halfY - offY + 1.6) / HIGH)];
    // Boards first, because the streams run over them
    for (let row = r0 - 1; row <= r1; row++) {
      const y = offY + row * HIGH;
      const [p0, p1] = span(halfX, offX, 0.62);
      for (let i = p0; i <= p1; i++) {
        pen.line(deep(look, wall, 0.3), 0.024, [offX + i * 0.62, y - HIGH + 0.3], [offX + i * 0.62, y]);
        const [gx, gy] = [offX + (i + 0.5) * 0.62, y - 0.5 - wrap(i * 5 + row, 7) * 0.17];
        pen.curve(lerpColor(wall, wood, 0.34), 0.018, [[gx, gy - 0.3], [gx + 0.07, gy], [gx, gy + 0.3]]);
      }
      pen.box(wood, -halfX - 0.2, y, halfX * 2 + 0.4, 0.2);
      pen.flat(light(look, wood, 0.2), -halfX - 0.2, y + 0.01, halfX * 2 + 0.4, 0.045);
      pen.flat(withAlpha(ink, 0.24), -halfX - 0.2, y + 0.21, halfX * 2 + 0.4, 0.09);
    }
    for (let row = r0; row <= r1; row++) {
      const y = offY + row * HIGH;
      const start = offX + (dealt([0, 0.46, 0.79, 0.25], row + Math.floor(firstRow * 4)) + row * 0.07) * LENGTH;
      const [c0, c1] = span(halfX, start, LENGTH, 0);
      // The light of all bottles lies behind all things
      for (const shine of [true, false]) for (let col = c0; col <= c1; col++) {
        let left = start + col * LENGTH;
        for (let i = 0; i < order.length; i++) {
          const { wide, kind, at } = order[i];
          const x = left + wide / 2;
          left += wide;
          if (Math.abs(x) > halfX + wide / 2 + 0.5) continue;
          const serial = col * order.length + i + row * 3;
          const roll = rolls(placeAt(row, col * order.length + i), 5);
          const color = (k: number) => juices[wrap(serial + k + Math.floor(firstColor * 7), juices.length)];
          const missing = kind !== 'bottle' && roll[4] >= accidents;
          if (shine) {
            if (kind === 'bottle' || missing) glow(pen, color(0), x, y - 0.5 * bottleSize, 0.58 * bottleSize);
            else if (kind === 'fall') glow(pen, color(0), x, y - 1.1, 0.5);
            continue;
          }
          pen.at(x, y, 1, (p) => {
            if (kind === 'fall' && !missing) {
              const [a, b] = [color(0), color(1)];
              const s = roll[0] < 0.5 ? 1 : -1;
              const top = 0.1 - HIGH;
              const mixed = color(2);
              // Two streams make a loop each and join
              const curl = (way: number): Dot[] => [[way * 0.42, top], [way * 0.34, top + 0.22], [way * 0.44, top + 0.46], ...Array.from({ length: 11 }, (_, k): Dot => polar(0.33, way > 0 ? -0.35 + k * 0.62 : Math.PI + 0.35 - k * 0.62, way * 0.12, -1.05)), [way * -0.14, -0.62], [0, -0.42], [0, -0.2]];
              stream(p, shop, mixed, 0.27, [[0, -0.5], [0.05, -0.3], [-0.03, -0.12], [0, 0]]);
              stream(p, shop, a, 0.2, curl(s));
              stream(p, shop, b, 0.2, curl(-s));
              stream(p, shop, a, 0.2, curl(s).slice(8, 12));
              // The puddles on both boards
              for (const [px, py, c, w] of [[s * 0.42, top - 0.06, a, 0.36], [-s * 0.42, top - 0.06, b, 0.3]] as const) p.blob(c, [[px - w, py + 0.02], [px - w * 0.4, py - 0.05], [px + w * 0.5, py - 0.05], [px + w, py + 0.03], [px + w * 0.72, py + 0.09], [px + w * 0.62, py + 0.2], [px + w * 0.44, py + 0.1], [px + 0.1, py + 0.2], [px - 0.1, py + 0.2], [px - w * 0.46, py + 0.09], [px - w * 0.62, py + 0.3], [px - w * 0.78, py + 0.09]]);
              p.blob(mixed, [[-0.62, 0.02], [-0.24, -0.1], [0.24, -0.1], [0.62, 0.02], [0.46, 0.1], [0.36, 0.34], [0.25, 0.12], [0.02, 0.12], [-0.12, 0.26], [-0.23, 0.12], [-0.42, 0.11]]);
              for (const k of [-0.34, 0.3]) p.limb(light(look, mixed, 0.55), [[k - 0.08, 0], [k + 0.06, -0.012]], [0.016, 0.016], 0);
              bubbles(p, shop, a, [[0.4, -0.5, 0.08], [-0.38, -0.36, 0.06], [0.44, -0.72, 0.045], [-0.3, -0.14, 0.05]]);
              return;
            }
            if (kind === 'mishap' && !missing) {
              p.at(0, 0.02, 1, (q) => MISHAPS[at].draw({
                pen: q, shop, roll, color,
                play: (who, px, py, pose, extra = {}, change = {}, scale = 1) => {
                  const wear: Wear = { ...wearOf(look, wearAt(row, serial, who), wall, cloths), ...change };
                  q.at(px, py, scale, (z) => drawPerson(z, wear, pose, extra));
                },
              }), 0, roll[1] < 0.3);
              return;
            }
            // Bottles, some of them just fall over
            const form = kind === 'bottle' ? at : wrap(serial * 5, BOTTLES.length);
            const tips = kind === 'bottle' && roll[2] < 0.22 && roll[3] < accidents;
            const size = bottleSize * 1.14;
            if (tips) {
              const s = roll[0] < 0.5 ? 1 : -1;
              p.at(-s * 0.16, 0, size, (q) => bottle(q, shop, form, color(0), color(2)), s * 0.3);
              return;
            }
            p.at(0, 0.01, size, (q) => bottle(q, shop, form, color(0), color(2)));
          });
        }
      }
    }
    ctx.restore();
  },
};
