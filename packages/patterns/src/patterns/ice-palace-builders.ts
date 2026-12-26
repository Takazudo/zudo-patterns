import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'blockSize', label: 'Block Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'clarity', label: 'Clarity', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'builders', label: 'Builders', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.7 }),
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

type Area = readonly [number, number, number, number];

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

type Species = 'bear' | 'fox' | 'cat' | 'rabbit' | 'mouse' | 'pig' | 'lion' | 'goat' | 'sheep' | 'cow' | 'dog' | 'monkey' | 'elephant' | 'frog' | 'badger' | 'penguin' | 'owl' | 'duck' | 'croc' | 'camel' | 'horse' | 'hen' | 'mongoose' | 'mole';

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
  bear: 'round', monkey: 'round', badger: 'round', lion: 'round', mongoose: 'round', mouse: 'big', fox: 'point', cat: 'point', pig: 'point', horse: 'point',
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

// ── Ornament ─────────

type Print = 'plain' | 'stripes' | 'bars' | 'checks' | 'dots' | 'zigzag' | 'diamonds' | 'waves' | 'scales' | 'stars' | 'flowers' | 'tartan' | 'crosses' | 'rings';

const starTrace = (c: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  for (let i = 0; i < points * 2; i++) {
    const [px, py] = polar(i % 2 ? r * inner : r, turn + (i / points) * Math.PI, x, y);
    if (i) c.lineTo(px, py);
    else c.moveTo(px, py);
  }
  c.closePath();
};

/** Fills an area with ornament in one colour. Clip it first. The parts never get finer than some pixels. */
function printArea(pen: Pen, print: Print, [x0, y0, x1, y1]: Area, color: string, size: number, second = color) {
  if (print === 'plain') return;
  const { ctx, pixel } = pen;
  const g = Math.max(size, 6 / pixel);
  const [cols, rows] = [Math.ceil((x1 - x0) / g) + 1, Math.ceil((y1 - y0) / g) + 1];
  if (cols * rows > 6000) return;
  const each = (draw: (x: number, y: number, i: number, j: number) => void, fill = color) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) draw(x0 + (i + 0.5) * g, y0 + (j + 0.5) * g, i, j);
    ctx.fill();
  };
  const lines = (width: number, trace: (x: number, y: number, i: number) => void, upright: boolean, tone = color) => pen.stroke(tone, width, () => {
    for (let i = 0; i < (upright ? cols : rows); i++) trace(x0 + (i + 0.5) * g, y0 + (i + 0.5) * g, i);
  });
  if (print === 'stripes') for (let i = 0; i < cols; i++) pen.flat(i % 2 ? second : color, x0 + (i + 0.25) * g, y0, g * 0.5, y1 - y0);
  else if (print === 'bars') for (let j = 0; j < rows; j++) pen.flat(j % 2 ? second : color, x0, y0 + (j + 0.25) * g, x1 - x0, g * 0.5);
  else if (print === 'checks') each((x, y, i, j) => { if ((i + j) % 2) ctx.rect(x - g / 2, y - g / 2, g, g); });
  else if (print === 'dots') each((x, y, i, j) => {
    const cx = x + (j % 2 ? g / 2 : 0);
    ctx.moveTo(cx + g * 0.26, y);
    ctx.arc(cx, y, g * 0.26, 0, TAU);
  });
  else if (print === 'zigzag' || print === 'waves') lines(g * 0.3, (_, y) => {
    ctx.moveTo(x0, y);
    for (let k = 1; k <= cols * 2; k++) {
      const [x, up] = [x0 + (k * g) / 2, k % 2 ? -g * 0.42 : 0];
      if (print === 'zigzag') ctx.lineTo(x, y + up);
      else ctx.quadraticCurveTo(x - g / 4, y + (k % 2 ? -g * 0.34 : g * 0.34), x, y);
    }
  }, false);
  else if (print === 'diamonds') each((x, y, _, j) => {
    const cx = x + (j % 2 ? g / 2 : 0);
    ctx.moveTo(cx, y - g * 0.5);
    ctx.lineTo(cx + g * 0.34, y);
    ctx.lineTo(cx, y + g * 0.5);
    ctx.lineTo(cx - g * 0.34, y);
    ctx.closePath();
  });
  else if (print === 'scales') pen.stroke(color, g * 0.14, () => {
    for (let j = 0; j < rows * 2; j++) for (let i = 0; i <= cols; i++) {
      const [cx, cy] = [x0 + (i + (j % 2) * 0.5) * g, y0 + (j * g) / 2];
      ctx.moveTo(cx + g / 2, cy);
      ctx.arc(cx, cy, g / 2, 0, Math.PI);
    }
  });
  else if (print === 'stars') each((x, y, _, j) => starTrace(ctx, x + (j % 2 ? g / 2 : 0), y, g * 0.42));
  else if (print === 'rings') pen.stroke(color, g * 0.15, () => {
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const [cx, cy] = [x0 + (i + 0.5 + (j % 2) * 0.5) * g, y0 + (j + 0.5) * g];
      ctx.moveTo(cx + g * 0.3, cy);
      ctx.arc(cx, cy, g * 0.3, 0, TAU);
    }
  });
  else if (print === 'flowers') {
    each((x, y, _, j) => {
      const cx = x + (j % 2 ? g / 2 : 0);
      for (let k = 0; k < 5; k++) {
        const [px, py] = polar(g * 0.22, (k / 5) * TAU, cx, y);
        ctx.moveTo(px + g * 0.15, py);
        ctx.arc(px, py, g * 0.15, 0, TAU);
      }
    });
    each((x, y, _, j) => {
      const cx = x + (j % 2 ? g / 2 : 0);
      ctx.moveTo(cx + g * 0.11, y);
      ctx.arc(cx, y, g * 0.11, 0, TAU);
    }, second === color ? pen.look.pale : second);
  } else if (print === 'tartan') {
    for (let i = 0; i < cols; i++) pen.flat(withAlpha(color, 0.55), x0 + (i + 0.2) * g, y0, g * 0.42, y1 - y0);
    for (let j = 0; j < rows; j++) pen.flat(withAlpha(color, 0.55), x0, y0 + (j + 0.2) * g, x1 - x0, g * 0.42);
  } else if (print === 'crosses') pen.stroke(color, g * 0.16, () => {
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const [cx, cy, r] = [x0 + (i + 0.5 + (j % 2) * 0.5) * g, y0 + (j + 0.5) * g, g * 0.22];
      ctx.moveTo(cx - r, cy - r);
      ctx.lineTo(cx + r, cy + r);
      ctx.moveTo(cx + r, cy - r);
      ctx.lineTo(cx - r, cy + r);
    }
  });
}

/** An outline with ornament inside */
function printed(pen: Pen, base: string, trace: (c: Ctx) => void, area: Area, print: Print, color: string, size: number, second = color) {
  pen.form(base, trace);
  pen.clip(trace, () => printArea(pen, print, area, color, size, second));
}

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

/** The palette's colour closest to a hue, with one brightness for light palettes and one for dark ones */
const toner = (look: Look) => (hue: number, day: number, dark = day) => near(look, hue, look.night ? dark : day);

/** A five-petalled flower */
function bloom(pen: Pen, petal: string, heart: string, x: number, y: number, r: number, petals = 6, turn = 0) {
  pen.form(petal, (c) => {
    for (let i = 0; i < petals; i++) {
      const [px, py] = polar(r * 0.62, (i / petals) * TAU + turn, x, y);
      c.moveTo(px + r * 0.42, py);
      c.arc(px, py, r * 0.42, 0, TAU);
    }
  });
  pen.disc(petal, x, y, r * 0.6);
  pen.ball(heart, x, y, r * 0.3, undefined, 0, pen.rim * 0.5);
}

/** Clothes on an animal: the paws take the colour of the fur */
function dressBeast(look: Look, wear: Wear, coat: Coat): Wear {
  const top = distinct(coat.base, [wear.top, wear.trim, ...look.brights, look.pale, look.ink], 70);
  return { ...wear, beast: coat, skin: coat.base, top, trim: distinct(top, [wear.trim, look.pale, look.ink], 80), shoe: deep(look, coat.base, 0.35), hat: 'none' };
}

/** Middle of the hole in the vault */
const HOLE = -1.09;

/** The sun is the same for everybody: so far a beam moves aside for each unit it falls */
const SLOPE = 0.46;

/** Where the beam through the hole of a bay has got to at this height */
const along = (y: number) => (y - HOLE) * SLOPE;

// ── Ice. A block is one unit wide and high, seen from the front and a little from above and the right. ─────────

interface Ice {
  look: Look;
  hues: readonly string[];
  /** The low light that shines through */
  glow: string;
  snow: string;
  dark: string;
  paints: readonly string[];
  clarity: number;
}

const DEPTH = 0.26;
const FINDS = ['fish', 'flower', 'none', 'leaf', 'bubbles', 'fish', 'sock', 'none', 'shell', 'boat', 'flower', 'key'] as const;
type Find = (typeof FINDS)[number];

/** Things that were in the lake when it froze */
function frozen(pen: Pen, find: Find, color: string, second: string) {
  if (find === 'fish') {
    pen.blob(color, [[-0.26, 0], [-0.08, -0.14], [0.14, -0.1], [0.24, 0], [0.14, 0.1], [-0.08, 0.14]]);
    pen.poly(color, [[-0.2, 0], [-0.36, -0.13], [-0.32, 0], [-0.36, 0.13]]);
    pen.disc(second, 0.13, -0.03, 0.028);
    for (const x of [-0.1, 0]) pen.arc(second, 0.025, x, 0, 0.09, -0.9, 0.9);
  } else if (find === 'flower') {
    pen.curve(color, 0.035, [[0, 0.02], [0.04, 0.16], [-0.02, 0.3]]);
    pen.blob(color, [[0.03, 0.2], [0.16, 0.08], [0.18, 0.2]]);
    bloom(pen, color, second, 0, -0.07, 0.19, 6, 0.3);
  } else if (find === 'leaf') {
    pen.blob(color, [[-0.22, 0.2], [-0.2, -0.08], [0.02, -0.22], [0.24, -0.22], [0.2, 0.04], [0.02, 0.2]]);
    pen.curve(second, 0.025, [[-0.3, 0.28], [-0.05, 0.02], [0.2, -0.18]]);
    for (const [x, y] of [[-0.08, 0.05], [0.04, -0.05]]) pen.line(second, 0.02, [x, y], [x + 0.13, y + 0.03]);
  } else if (find === 'bubbles') {
    for (const [x, y, r] of [[-0.12, 0.18, 0.05], [0.06, 0.08, 0.075], [-0.08, -0.04, 0.045], [0.1, -0.16, 0.055], [-0.02, -0.25, 0.03]]) pen.stroke(second, 0.026, (c) => c.arc(x, y, r, 0, TAU));
  } else if (find === 'sock') {
    pen.blob(color, [[-0.12, -0.26], [0.1, -0.26], [0.1, 0.02], [0.24, 0.12], [0.2, 0.24], [0.02, 0.22], [-0.12, 0.08]]);
    for (const y of [-0.18, -0.08]) pen.line(second, 0.04, [-0.1, y], [0.09, y]);
  } else if (find === 'shell') {
    pen.blob(color, [[0, 0.2], [-0.24, 0], [-0.16, -0.18], [0, -0.23], [0.16, -0.18], [0.24, 0]]);
    for (const x of [-0.13, 0, 0.13]) pen.line(second, 0.026, [x * 0.3, 0.14], [x, -0.14]);
  } else if (find === 'boat') {
    pen.poly(color, [[-0.26, 0.06], [0.26, 0.06], [0.16, 0.2], [-0.16, 0.2]]);
    pen.poly(second, [[0.02, -0.26], [0.02, 0.0], [0.22, 0.0]]);
    pen.poly(color, [[-0.03, -0.18], [-0.03, 0.0], [-0.18, 0.0]]);
  } else if (find === 'key') {
    pen.stroke(color, 0.06, (c) => { c.arc(0, -0.14, 0.1, 0, TAU); c.moveTo(0, -0.04); c.lineTo(0, 0.24); c.lineTo(0.12, 0.24); c.moveTo(0, 0.13); c.lineTo(0.1, 0.13); });
  }
}

/** A block with its lower left corner at the origin */
function block(pen: Pen, ice: Ice, roll: number, pick2: number, w = 1, h = 1) {
  const { look, hues, glow, clarity, paints } = ice;
  const base = hues[wrap(Math.floor(roll * 97), hues.length)];
  const [top, side] = [light(look, base, 0.6), deep(look, base, 0.26)];
  pen.poly(top, [[0, -h], [DEPTH, -h - DEPTH], [w + DEPTH, -h - DEPTH], [w, -h]]);
  pen.poly(side, [[w, 0], [w, -h], [w + DEPTH, -h - DEPTH], [w + DEPTH, -DEPTH]]);
  pen.box(base, 0, -h, w, h);
  if (pen.pixel < 9) return;
  // The light comes low from the left, the inside is bright, one corner glows
  pen.facet(lerpColor(base, glow, 0.36), [w, 0], [w, -h * 0.62], [w * 0.3, 0]);
  pen.facet(light(look, base, 0.32), [0, 0], [0, -h], [w, -h], [w - 0.11, -h + 0.11], [0.11, -h + 0.11], [0.11, -0.11]);
  pen.facet(lerpColor(side, glow, 0.3), [w, 0], [w, -h * 0.3], [w + DEPTH, -DEPTH]);
  const find = FINDS[Math.floor(pick2 * FINDS.length)];
  const strong = paints[wrap(Math.floor(roll * 53), paints.length)];
  const seen = 0.12 + clarity * 0.76;
  if (find !== 'none') pen.at(w * 0.52, -h * 0.47, Math.min(w, h), (p) => frozen(p, find, lerpColor(base, strong, seen), lerpColor(base, look.pale, 0.35 + clarity * 0.6)), (roll - 0.5) * 0.9, wrap(Math.floor(roll * 31), 2) === 0, 0.02);
  const shine = withAlpha(look.pale, 0.34 + clarity * 0.32);
  pen.facet(shine, [w * 0.16, -h * 0.52], [w * 0.44, -h * 0.84], [w * 0.58, -h * 0.84], [w * 0.16, -h * 0.36]);
  pen.facet(shine, [w * 0.66, -h * 0.84], [w * 0.72, -h * 0.84], [w * 0.16, -h * 0.2], [w * 0.16, -h * 0.27]);
  // Milky ice has cracks and snow in it
  if (clarity < 0.7) {
    const milk = withAlpha(look.pale, (0.7 - clarity) * 0.9);
    pen.flat(milk, 0.1, -h + 0.1, w - 0.2, h - 0.2, 0.05);
    for (let i = 0; i < 5; i++) {
      const [x, y] = [wrap(roll * 7 + i * 0.37, 0.7) * w + 0.1, -h * (0.15 + wrap(pick2 * 5 + i * 0.29, 0.7))];
      pen.line(look.pale, 0.02, [x, y], [x + 0.09, y - 0.1], [x + 0.2, y - 0.07]);
    }
  }
}

// ── Builders ─────────

interface Yard {
  ice: Ice;
  /** Somebody in winter clothes */
  who: (k: number) => { wear: Wear; scarf: (pen: Pen) => void; head?: (pen: Pen) => void };
  here: (k: number) => boolean;
  own: readonly number[];
  polar: Coat;
}

const SIZE = 1.26;
function builder(pen: Pen, yard: Yard, k: number, x: number, y: number, pose: Pose, held?: Extras['held'], mirror = false, head?: (pen: Pen) => void) {
  if (!yard.here(k)) return;
  const { wear, scarf, head: hat } = yard.who(k);
  pen.at(x, y, SIZE, (p) => drawPerson(p, wear, pose, { chest: scarf, held, head: head ?? hat }), 0, mirror, 0.018);
}

const saw = (steel: string, wood: string, line: string) => (pen: Pen) => {
  pen.poly(steel, [[0.05, -0.05], [0.62, -0.035], [0.62, 0.02], [0.05, 0.07]]);
  if (pen.pixel > 50) for (let i = 0; i < 8; i++) pen.facet(line, [0.08 + i * 0.066, 0.06 - i * 0.005], [0.14 + i * 0.066, 0.055 - i * 0.005], [0.11 + i * 0.066, 0.1 - i * 0.005]);
  pen.box(wood, -0.07, -0.06, 0.15, 0.13, 0.04);
};
const mallet = (wood: string, head: string) => (pen: Pen) => {
  pen.limb(wood, [[0, 0.08], [0.06, -0.24]], [0.018, 0.018]);
  pen.at(0.07, -0.27, 1, (p) => p.box(head, -0.1, -0.06, 0.2, 0.12, 0.03), 0.2);
};

function sledge(pen: Pen, wood: string, x: number, w: number) {
  pen.at(x, 0, 1, (p) => {
    p.limb(wood, [[-w * 0.55, -0.03], [w * 0.46, -0.03], [w * 0.64, -0.16], [w * 0.56, -0.26]], [0.03]);
    for (const s of [-0.36, 0.3]) p.limb(wood, [[w * s, -0.04], [w * s, -0.19]], [0.026]);
    p.box(wood, -w * 0.52, -0.25, w * 1.0, 0.07, 0.02);
  });
}

interface Site {
  /** Blocks on top of each other, for each column */
  heights: readonly number[];
  /** Openings: column, level, columns wide, levels high */
  gate?: readonly [number, number, number, number];
  draw: (pen: Pen, yard: Yard) => void;
}

const SITES: readonly Site[] = [
  { // The ramp has a rider
    heights: [3, 3, 0, 0, 0, 0],
    draw: (pen, yard) => {
      const { ice, own } = yard;
      const { look } = ice;
      const base = ice.hues[1 % ice.hues.length];
      const run: Dot[] = [[1.9, -3], [2.5, -2.72], [3.4, -1.3], [4.3, -0.28], [5.9, -0.12]];
      const slope = (c: Ctx) => { traceSmooth(c, run, false); c.lineTo(5.9, 0); c.lineTo(2, 0); c.closePath(); };
      pen.form(light(look, base, 0.5), (c) => { c.save(); c.translate(DEPTH, -DEPTH); slope(c); c.restore(); });
      pen.form(base, slope);
      pen.clip(slope, () => {
        for (let i = 0; i < 6; i++) pen.line(light(look, base, 0.45), 0.06, [2 + i * 0.62, 0], [2.7 + i * 0.62, -3]);
        pen.curve(light(look, base, 0.7), 0.16, run);
      });
      pen.at(3.44, -1.4, 1, (p) => {
        p.at(-0.4, 0, 0.8, (q) => block(q, ice, own[2], 0.02));
        const { wear, scarf, head } = yard.who(0);
        p.at(-0.05, -0.98, SIZE, (q) => drawPerson(q, wear, posed('sit', { hands: [[0.1, -0.76], [-0.24, -0.66]], feet: [[0.32, 0.12], [0.26, 0.2]], mood: 'laugh', arms: [1, -1] }), { chest: scarf, head }), 0, false, 0.018);
        for (const y of [-1.7, -1.25, -0.7]) p.line(look.pale, 0.05, [-1.05, y], [-0.62, y]);
      }, 0.72);
      builder(pen, yard, 1, 0.55, -3.14, posed('push', { hands: [[0.32, -0.66], [0.32, -0.54]] }));
      if (yard.here(1)) pen.at(1.02, -3.1, 0.72, (p) => block(p, ice, own[3], 0.4));
      builder(pen, yard, 2, 5.5, 0.18, posed('cheer', { face: -1, mood: 'open', hands: [[-0.3, -0.92], [0.1, -1.08]] }));
    },
  },
  { // The chandelier has to grow
    heights: [3, 3, 3, 3],
    gate: [1, 0, 2, 2],
    draw: (pen, yard) => {
      const { ice } = yard;
      const { look, paints } = ice;
      const gold = paints[1 % paints.length];
      const cold = light(look, ice.hues[0], 0.62);
      pen.at(2.1, -2, 1, (p) => {
        p.limb(gold, [[0, 0], [0, 0.34]], [0.025]);
        for (const [w, y, n] of [[0.36, 0.36, 5], [0.62, 0.62, 7]] as const) {
          for (let i = 0; i < n; i++) {
            const x = mix(-w, w, i / (n - 1));
            p.poly(cold, [[x - 0.06, y], [x + 0.06, y], [x, y + 0.36 + (1 - Math.abs(x) / w) * 0.24]]);
          }
          p.limb(gold, [[-w, y - 0.03], [0, y + 0.03], [w, y - 0.03]], [0.035]);
          for (const s of [-1, 1]) {
            p.box(look.pale, s * w - 0.035, y - 0.2, 0.07, 0.17, 0.02);
            p.blob(gold, [[s * w, y - 0.36], [s * w + 0.05, y - 0.24], [s * w, y - 0.2], [s * w - 0.05, y - 0.24]]);
          }
        }
      });
      // Ladder and can
      const wood = paints[2 % paints.length];
      for (const x of [1.16, 1.42]) pen.limb(wood, [[x, 0.12], [x + 0.1, -1.24]], [0.03]);
      for (let i = 0; i < 6; i++) pen.limb(wood, [[1.17 + i * 0.016, -0.05 - i * 0.2], [1.45 + i * 0.016, -0.05 - i * 0.2]], [0.022]);
      builder(pen, yard, 0, 1.24, -0.62, posed('climb', { hands: [[0.12, -0.6], [0.29, -0.82]] }), [null, (p) => {
        p.box(paints[0], -0.02, -0.12, 0.2, 0.18, 0.03);
        p.limb(paints[0], [[0.17, 0.02], [0.34, -0.12]], [0.022, 0.018]);
        p.arc(paints[0], 0.025, 0.04, -0.12, 0.08, Math.PI, TAU);
        for (let i = 0; i < 4; i++) p.line(look.pale, 0.02, [0.38 + i * 0.035, -0.11 + i * 0.02], [0.42 + i * 0.05, 0.02 + i * 0.03]);
      }]);
      builder(pen, yard, 1, 2.72, 0.2, posed('look', { mood: 'open', nod: -0.3 }), undefined, true);
      for (const x of [0.5, 3.5]) pennant(pen, yard, x + 0.1, -3.16, paints[x < 1 ? 0 : 3 % paints.length]);
    },
  },
  { // All beds are tested
    heights: [1, 0, 0, 0, 0],
    draw: (pen, yard) => {
      const { ice, polar: white } = yard;
      const { look, paints } = ice;
      for (const [i, x] of [1.45, 3.35].entries()) pen.at(x, 0.05 + i * 0.06, 1, (p) => {
        const color = paints[wrap(i + 1, paints.length)];
        const second = distinct(color, [look.pale, look.ink], 80);
        p.at(-0.2, 0, 1, (q) => { block(q, ice, 0.13 + i * 0.3, 0.2, 1.6, 0.46); }, 0);
        p.at(-0.34, 0, 1, (q) => block(q, ice, 0.41 + i * 0.2, 0.2, 0.2, 1.08));
        if (i === 0) {
          // The bear is certain that he needs a little longer
          p.ball(look.pale, 0.12, -0.66, 0.27, 0.15, -0.1);
          p.at(0.2, -0.82, 0.3, (q) => beastHead(q, white, 0, 'sleep'), -0.4, false, 0.07);
          const quilt = (c: Ctx) => traceSmooth(c, [[0.32, -0.5], [0.36, -0.92], [0.76, -1.12], [1.2, -0.94], [1.6, -0.76], [1.72, -0.5], [1.7, -0.26], [0.4, -0.26]]);
          printed(p, color, quilt, [0.2, -1.2, 1.8, -0.2], 'diamonds', second, 0.2);
          for (const s of [0, 0.2]) p.ball(white.base, 1.56 + s, -0.86 + s * 0.4, 0.1, 0.12);
          for (const s of [0, 0.2]) p.disc(white.pink, 1.58 + s, -0.86 + s * 0.4, 0.05, 0.06);
          for (const [k, r] of [0.05, 0.075, 0.1].entries()) p.ball(look.pale, 0.42 + k * 0.16, -1.24 - k * 0.2, r);
        } else {
          // Not soft enough: pressed flat
          p.ball(look.pale, 0.14, -0.62, 0.25, 0.13);
          printed(p, color, (c) => traceSmooth(c, [[0.34, -0.5], [0.5, -0.68], [0.9, -0.54], [1.3, -0.68], [1.7, -0.52], [1.7, -0.2], [1, -0.28], [0.4, -0.2]]), [0.2, -0.9, 1.8, -0.1], 'stripes', second, 0.2);
        }
      });
      builder(pen, yard, 1, 0.5, -1.13, posed('look', { mood: 'open' }));
      builder(pen, yard, 0, 5.1, 0.2, posed('hold', { hands: [[0.24, -0.58], [0.28, -0.5]], face: -1 }), [null, (p) => p.box(look.pale, -0.19, -0.13, 0.36, 0.2, 0.09)], false);
    },
  },
  { // A warm hat below the crown
    heights: [0, 1, 2, 1, 1],
    draw: (pen, yard) => {
      const { ice, own } = yard;
      const { look, paints } = ice;
      const gold = near(look, 44, 0.72);
      pen.at(2.6, -2.14, 1, (p) => {
        const back = ice.hues[2 % ice.hues.length];
        p.poly(back, [[-0.4, 0], [-0.46, -1.24], [-0.2, -1.5], [0, -1.24], [0.2, -1.5], [0.46, -1.24], [0.4, 0]]);
        p.facet(light(look, back, 0.4), [-0.36, -0.1], [-0.4, -1.2], [-0.2, -1.38], [-0.12, -0.1]);
        const { wear, scarf } = yard.who(0);
        const hood = distinct(gold, [paints[0], paints[2 % paints.length], look.pale], 90);
        p.at(0, -0.42, SIZE, (q) => drawPerson(q, { ...wear, beast: undefined, legs: 'robe', style: 1 }, posed('sitFront', { hands: [[-0.2, -0.16], [0.2, -0.16]], mood: 'smile' }), {
          chest: scarf,
          head: (h) => {
            h.form(hood, (c) => { c.moveTo(-1.06, -0.4); c.bezierCurveTo(-1.1, -1.7, 1.08, -1.7, 1.04, -0.4); c.quadraticCurveTo(0, -0.62, -1.06, -0.4); });
            for (const s of [-1, 1]) h.blob(hood, [[s * 0.8, -0.5], [s * 1.16, -0.4], [s * 1.14, 0.36], [s * 0.86, 0.3]]);
            h.limb(look.pale, [[-1.02, -0.42], [0, -0.58], [1.02, -0.42]], [0.17]);
            h.poly(gold, [[-0.72, -1.14], [-0.86, -1.86], [-0.4, -1.54], [0, -2.0], [0.4, -1.54], [0.86, -1.86], [0.72, -1.14]]);
            for (const x of [-0.36, 0, 0.36]) h.disc(hood, x, -1.32, 0.1);
          },
          held: [null, (h) => { h.limb(gold, [[0, 0.14], [0, -0.42]], [0.018]); starShape(h, gold, 0, -0.47, 0.09); }],
        }), 0, false, 0.018);
      });
      builder(pen, yard, 1, 1.5, -1.14, posed('hold', { mood: 'smile' }), [null, (p) => {
        p.box(paints[0], -0.03, -0.12, 0.13, 0.12, 0.03);
        p.arc(paints[0], 0.02, 0.11, -0.06, 0.035, -1.4, 1.4);
        for (const x of [0, 0.06]) p.curve(look.pale, 0.018, [[x, -0.17], [x + 0.03, -0.22], [x, -0.27], [x + 0.03, -0.32]]);
      }]);
      builder(pen, yard, 2, 3.68, -1.14, posed('bend', { hands: [[0.3, -0.62], [0.32, -0.56]], mood: 'shut' }), undefined, true);
      builder(pen, yard, 3, 0.5, 0.2, posed('hold', { hands: [[0.2, -0.86], [0.12, -0.56]] }), [mallet(paints[2 % paints.length], paints[3 % paints.length]), null], own[4] < 0.5);
    },
  },
  { // The sun is kept busy
    heights: [2, 0, 0, 1, 1],
    draw: (pen, yard) => {
      const { ice } = yard;
      const { look, paints } = ice;
      const card = (p: Pen, back: string, turn: number) => p.at(0, 0, 1, (q) => { q.box(look.pale, -0.09, -0.36, 0.2, 0.3, 0.03); q.at(0.01, -0.21, 1, (r) => r.poly(back, [[0, -0.09], [0.055, 0], [0, 0.09], [-0.055, 0]], 0.008)); }, turn);
      const sun = near(look, 40, 0.78);
      pen.at(1.98, -1.16, 1, (p) => {
        for (let i = 0; i < 13; i++) { const a = (i / 13) * TAU; p.poly(near(look, 26, 0.68), [polar(0.9, a - 0.13), polar(1.24, a), polar(0.9, a + 0.13)]); }
        p.ball(sun, 0, 0, 0.88);
        const face = distinct(sun, [look.ink, look.pale], 80);
        for (const x of [0.02, 0.44]) p.disc(face, x, -0.14, 0.06, 0.09);
        p.arc(face, 0.05, 0.24, 0.12, 0.2, 0.3, Math.PI - 0.6);
        for (const x of [-0.2, 0.62]) p.disc(near(look, 10, 0.62), x, 0.12, 0.12, 0.08);
        p.at(0.58, 0.5, 1.5, (q) => { for (const [i, t] of [-0.5, -0.1, 0.3].entries()) card(q, paints[i % paints.length], t - 0.6); });
        p.limb(sun, [[0.36, 0.6], [0.6, 0.52]], [0.1, 0.1]);
      });
      // The snow hides the rest of it
      pen.blob(ice.snow, [[0.7, 0.1], [1.1, -0.3], [2, -0.38], [2.9, -0.26], [3.1, 0.12], [2, 0.3]]);
      builder(pen, yard, 0, 4.06, -1.08, posed('sit', { hip: [0, -0.1], neck: [0, -0.42], hands: [[0.17, -0.4], [0.2, -0.42]], feet: [[0.26, 0.02], [0.28, 0.06]], mood: 'smile' }), [null, (p) => { for (const [i, t] of [-0.4, 0, 0.4].entries()) card(p, paints[(i + 1) % paints.length], t + 0.2); }], true);
      builder(pen, yard, 1, 0.5, -2.14, posed('point', { hands: [[-0.2, -0.5], [0.26, -0.56]], mood: 'open' }));
      builder(pen, yard, 2, 4.72, 0.2, posed('hold'), [null, saw(light(look, look.ink, 0.6), paints[0], look.ink)], true);
    },
  },
  { // A tower, and a block on a rope
    heights: [1, 3, 3, 0, 0],
    draw: (pen, yard) => {
      const { ice, own } = yard;
      const { look, paints } = ice;
      const wood = paints[2 % paints.length];
      for (const x of [1, 1.62, 2.24, 2.72]) pen.at(x, -3, 0.3, (p) => block(p, ice, x * 0.3, 0.2));
      pennant(pen, yard, 1.6, -3.3, paints[0]);
      // Window with a candle
      pen.form(ice.dark, (c) => { c.moveTo(1.7, -1.5); c.lineTo(1.7, -2.1); c.arc(2, -2.1, 0.3, Math.PI, TAU); c.lineTo(2.3, -1.5); c.closePath(); });
      pen.box(look.pale, 1.93, -1.82, 0.13, 0.32, 0.02);
      pen.blob(paints[1 % paints.length], [[2, -2.12], [2.08, -1.92], [2, -1.84], [1.92, -1.92]]);
      // Arm of the crane
      pen.limb(wood, [[2.7, -3.1], [4.3, -3.9]], [0.07, 0.05]);
      pen.limb(wood, [[2.72, -2.4], [3.4, -3.42]], [0.045]);
      pen.line(look.ink, 0.03, [4.26, -3.86], [4.26, -2.3]);
      pen.at(3.85, -1.3, 0.82, (p) => { block(p, ice, own[5], 0.05); });
      pen.line(look.ink, 0.03, [3.85, -2.1], [4.26, -2.4], [4.7, -2.1]);
      builder(pen, yard, 0, 4.2, -2.18, posed('sit', { hands: [[0.03, -0.6], [-0.2, -0.5]], face: 1, mood: 'laugh', feet: [[0.26, 0.1], [0.2, 0.16]], arms: [1, -1] }));
      builder(pen, yard, 1, 0.52, -1.14, posed('cheer', { mood: 'open' }));
      // Two at one saw
      pen.at(3.7, 0.06, 0.9, (p) => block(p, ice, own[6], 0.72));
      const steel = light(look, look.ink, 0.62);
      builder(pen, yard, 2, 3.08, 0.24, posed('hold', { hands: [[0.34, -0.86], [0.38, -0.82]], neck: [0.08, -0.74], mood: 'puff' }));
      builder(pen, yard, 3, 5.18, 0.24, posed('hold', { hands: [[0.34, -0.86], [0.38, -0.82]], neck: [0.08, -0.74], mood: 'puff' }), undefined, true);
      pen.poly(steel, [[3.5, -0.84], [4.76, -0.84], [4.76, -0.7], [3.5, -0.7]]);
      for (let i = 0; i < 12; i++) pen.facet(steel, [3.52 + i * 0.1, -0.71], [3.62 + i * 0.1, -0.71], [3.57 + i * 0.1, -0.61]);
    },
  },
  { // Blocks arrive by dog
    heights: [0, 0, 0, 0, 2],
    draw: (pen, yard) => {
      const { ice, own } = yard;
      const { look, paints } = ice;
      const wood = paints[2 % paints.length];
      pen.at(0, 0.12, 1, (p) => {
        sledge(p, wood, 0.95, 1.5);
        p.at(0.3, -0.26, 0.72, (q) => block(q, ice, own[2], 0.02));
        p.at(1.04, -0.26, 0.6, (q) => block(q, ice, own[3], 0.15));
        p.at(0.5, -1.0, 0.56, (q) => block(q, ice, own[4], 0.8));
        p.curve(look.ink, 0.03, [[1.72, -0.26], [2.2, -0.36], [2.6, -0.62]]);
        const coat = coatOf(look, 'dog', own[5]);
        p.at(2.62, 0, 1.35, (q) => {
          beastWalk(q, coat, BUILDS.dog, 0.72, 'laugh', () => q.flat(paints[0], -0.06, -0.6, 0.12, 0.5));
        }, 0, false, 0.016);
      });
      builder(pen, yard, 0, 0.98, -1.44, posed('sit', { hands: [[0.24, -0.34], [0.3, -0.3]], mood: 'laugh' }));
      // A goose comes out of the ice
      const goose = light(look, ice.hues[0], 0.42);
      pen.at(4.52, -2.14, 0.96, (p) => {
        p.blob(goose, [[-0.42, -0.1], [-0.5, -0.5], [-0.2, -0.46], [0.1, -0.56], [0.36, -0.3], [0.3, 0]]);
        p.limb(goose, [[0.2, -0.36], [0.34, -0.72], [0.22, -1.0], [0.4, -1.12]], [0.15, 0.09, 0.08, 0.1]);
        p.poly(goose, [[0.46, -1.18], [0.7, -1.1], [0.46, -1.04]]);
        p.facet(withAlpha(look.pale, 0.6), [-0.3, -0.2], [-0.1, -0.42], [0.02, -0.42], [-0.22, -0.12]);
        p.curve(deep(look, goose, 0.3), 0.03, [[-0.36, -0.24], [-0.06, -0.14], [0.18, -0.3]]);
      });
      builder(pen, yard, 1, 3.86, 0.2, posed('hold', { hands: [[0.24, -0.98], [0.28, -0.74]], mood: 'smile' }), [mallet(wood, paints[3 % paints.length]), null]);
    },
  },
];

const starShape = (pen: Pen, color: string, x: number, y: number, r: number) => pen.form(color, (c) => starTrace(c, x, y, r));

function pennant(pen: Pen, { ice }: Yard, x: number, y: number, color: string) {
  pen.limb(ice.look.ink, [[x, y], [x, y - 0.8]], [0.02]);
  pen.blob(color, [[x, y - 0.8], [x + 0.32, y - 0.86], [x + 0.72, y - 0.66], [x + 0.36, y - 0.56], [x, y - 0.48]]);
  pen.ball(ice.paints[1 % ice.paints.length], x, y - 0.82, 0.05);
}

const KINDS: readonly Species[] = ['fox', 'rabbit', 'penguin', 'badger', 'cat', 'owl', 'mouse', 'bear'];

// scheme-mode: semantic — ice takes the cool colours, sky and light the warm ones
export const icePalaceBuilders: PatternGenerator = {
  name: 'ice-palace-builders',
  displayName: 'Ice Palace Builders',
  description:
    'A palace of ice has to be ready before noon: blocks slide down a ramp with a rider, the chandelier is watered to grow, a polar bear tests all the beds, the queen has a warm hat below her crown, and the sun is kept busy with cards.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const blockSize = getParam(options, paramDefs, 'blockSize');
    const clarity = getParam(options, paramDefs, 'clarity');
    const builders = getParam(options, paramDefs, 'builders');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.128, 21) * blockSize;
    const [slideX, slideY, firstSite, firstSky] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.034);
    const tone = toner(look);

    const paints = single ? [0.3, 0.6, 0.46, 0.22].map((level) => toned(look, brights[0], level)) : [near(look, 5, 0.52), near(look, 44, 0.74), near(look, 28, 0.44), near(look, 320, 0.5), near(look, 140, 0.46)];
    const skies = single ? [0.8, 0.72, 0.86].map((level) => toned(look, brights[0], night ? level - 0.56 : level)) : [tone(20, 0.76, 0.3), tone(340, 0.74, 0.28), tone(42, 0.84, 0.32)].map((color) => (night ? color : lerpColor(color, pale, 0.3)));
    const snow = single ? lerpColor(pale, brights[0], night ? 0.45 : 0.08) : lerpColor(pale, tone(230, 0.8, 0.5), night ? 0.55 : 0.2);
    const ice: Ice = {
      look,
      hues: single ? [0.62, 0.54, 0.7, 0.58].map((level) => toned(look, brights[0], level)) : [tone(195, 0.7, 0.62), tone(215, 0.64, 0.56), tone(170, 0.72, 0.62), lerpColor(tone(215, 0.7, 0.58), near(look, 300, 0.7), 0.4)],
      glow: single ? pale : lerpColor(near(look, 20, 0.78), pale, 0.4),
      snow,
      dark: lerpColor(ink, near(look, 215, 0.3), 0.4),
      paints,
      clarity,
    };
    const polar = { ...coatOf(look, 'bear', 0.6), base: lerpColor(pale, snow, 0.3), soft: pale };

    const high = 4.25;
    const wide = 5.9;
    const [offX, offY] = [(slideX - 0.5) * wide, (slideY - 0.5) * high + 1.4];
    const r0 = Math.floor((-halfY - offY) / high);
    const r1 = Math.ceil((halfY - offY + 5) / high);
    for (let row = r0; row <= r1; row++) {
      const base = offY + row * high;
      if (base + 1 < -halfY || base - high - 1 > halfY) continue;
      const sky = skies[wrap(row + Math.floor(firstSky * 9), skies.length)];
      const top = base - high + 0.62;
      pen.flat(sky, -halfX, top, halfX * 2, high - 0.6);
      pen.flat(ice.dark, -halfX, top - 0.02, halfX * 2, 0.05);
      const haze = lerpColor(sky, ice.glow, night ? 0.22 : 0.5);
      pen.flat(haze, -halfX, base - 2.4, halfX * 2, 2.4);
      pen.flat(lerpColor(sky, ice.glow, night ? 0.4 : 0.85), -halfX, base - 1.1, halfX * 2, 1.1);
      const shift = offX + wrap(row, 2) * wide * 0.5;
      // What is ready already, far away
      const far = lerpColor(haze, ice.hues[1 % ice.hues.length], 0.42);
      const [f0, f1] = span(halfX, shift, 1.1);
      ctx.fillStyle = far;
      ctx.beginPath();
      for (let i = f0; i <= f1; i++) {
        const own = rolls(cellAt(i, row * 2 + 1001), 3);
        const [x, w, h] = [shift + i * 1.1, 0.5 + own[0] * 0.5, 0.9 + own[1] * 1.5];
        ctx.rect(x, base - h, w, h);
        if (own[2] < 0.6) { ctx.moveTo(x - 0.08, base - h); ctx.lineTo(x + w / 2, base - h - w * 1.3); ctx.lineTo(x + w + 0.08, base - h); }
        else for (const k of [0, 0.4, 0.8]) ctx.rect(x + k * w, base - h - 0.16, w * 0.2, 0.18);
      }
      ctx.fill();
      // Snow
      pen.form(snow, (c) => {
        c.moveTo(-halfX - 1, base + 2);
        const [s0, s1] = span(halfX, shift, 1.5);
        for (let i = s0; i <= s1; i++) c.lineTo(shift + i * 1.5, base - 0.3 - Math.sin(i * 2.1 + row) * 0.1);
        c.lineTo(halfX + 1, base + 2);
        c.closePath();
      }, 0);
      const blue = lerpColor(snow, ice.hues[1 % ice.hues.length], 0.35);
      const [d0, d1] = span(halfX, shift, 1.7);
      for (let i = d0; i <= d1; i++) pen.curve(blue, 0.06, [[shift + i * 1.7, base + 0.42 + wrap(i, 3) * 0.1], [shift + i * 1.7 + 0.4, base + 0.36 + wrap(i, 3) * 0.1], [shift + i * 1.7 + 0.9, base + 0.44 + wrap(i, 3) * 0.1]]);

      const [c0, c1] = span(halfX, shift, wide);
      for (let col = c0; col <= c1; col++) {
        const own = rolls(cellAt(col, row), 14);
        const x = shift + col * wide;
        if (x > halfX + 1 || x + wide + 1 < -halfX) continue;
        const site = SITES[wrap(col + row * 3 + Math.floor(firstSite * SITES.length), SITES.length)];
        const { heights, gate } = site;
        const yard: Yard = {
          ice,
          own,
          polar,
          here: (k) => k === 0 || wrap(own[12] + k * 0.29, 1) < builders,
          who: (k) => {
            const roll = wearAt(col * 7 + k, row);
            const wear = { ...wearOf(look, roll, haze, paints), sleeve: 0.95 };
            const [a, b, c] = rolls(roll, 3);
            const cloth = distinct(wear.top, [paints[Math.floor(b * paints.length)], paints[wrap(Math.floor(b * paints.length) + 1, paints.length)], pale], 80);
            const second = distinct(cloth, [pale, ink], 80);
            const scarf = (p: Pen) => {
              p.limb(cloth, [[-0.08, -0.02], [0, 0.02], [0.08, -0.02]], [0.04]);
              p.limb(cloth, [[-0.05, 0.0], [-0.1, 0.12], [-0.08, 0.26]], [0.036, 0.034, 0.04]);
              if (p.pixel > 40) for (const y of [0.08, 0.15, 0.22]) p.line(second, 0.02, [-0.125, y], [-0.06, y + 0.01]);
            };
            const dressed: Wear = a < 0.42 ? dressBeast(look, wear, coatOf(look, KINDS[Math.floor(c * KINDS.length)], b)) : { ...wear, legs: wear.legs === 'shorts' ? 'trousers' : wear.legs, hat: (['bobble', 'bobble', 'cap', 'scarf', 'bobble'] as const)[Math.floor(c * 5)], hatColor: distinct(wear.hair, [cloth, ...paints, pale], 80) };
            const ears = (p: Pen) => { // Beasts wear ear muffs
              p.arc(cloth, 0.13, 0, -0.1, 1.04, Math.PI * 1.08, Math.PI * 1.92);
              for (const s of [-1, 1]) p.ball(cloth, s * 0.96, 0.08, 0.24, 0.3);
            };
            return { wear: dressed, scarf, head: dressed.beast && b < 0.45 && dressed.beast.species !== 'rabbit' ? ears : undefined };
          },
        };
        pen.at(x, base, 1, (p) => {
          const shade = withAlpha(ice.hues[1 % ice.hues.length], 0.45);
          p.facet(shade, [-0.1, 0], [heights.length, 0], [heights.length + 0.9, 0.3], [0.5, 0.3]);
          if (gate) {
            const [gx, gy, gw, gh] = gate;
            p.flat(ice.dark, gx, -gy - gh - 0.02, gw + 0.2, gh + 0.02);
            p.facet(lerpColor(ice.dark, ice.hues[0], 0.35), [gx, 0], [gx + 0.4, -0.4], [gx + gw, -0.4], [gx + gw, 0]);
            p.flat(lerpColor(ice.dark, ice.hues[0], 0.16), gx + 0.4, -gy - gh, gw - 0.4, gh - 0.4);
          }
          const roll = cellAt(col, row + 5003);
          for (let level = 0; level < 5; level++) for (let i = 0; i < heights.length; i++) {
            const [a, b] = rolls(roll, 2);
            if (level >= heights[i]) continue;
            if (gate && i >= gate[0] && i < gate[0] + gate[2] && level >= gate[1] && level < gate[1] + gate[3]) continue;
            p.at(i, -level, 1, (q) => block(q, ice, a, b));
          }
          if (gate) {
            // The arch below the lintel
            const [gx, gy, gw, gh] = gate;
            const arch = ice.hues[2 % ice.hues.length];
            for (const s of [-1, 1]) p.form(arch, (c) => {
              const cx = gx + gw / 2;
              c.moveTo(cx + s * gw * 0.5, -gy - gh);
              c.lineTo(cx, -gy - gh);
              c.quadraticCurveTo(cx + s * gw * 0.46, -gy - gh + 0.1, cx + s * gw * 0.5, -gy - gh + 0.9);
              c.closePath();
            });
          }
          site.draw(p, yard);
        });
      }
    }
    ctx.restore();
  },
};
