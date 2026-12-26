import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'balloonSize', label: 'Balloon Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.7, max: 1.6, step: 0.1, defaultValue: 1 },
  { type: 'slider', key: 'travellers', label: 'Travellers', min: 0.1, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── Cloth, tiles and other ornament ─────────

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

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

/** Clothes for an animal that walks on two legs */
const dressed = (wear: Wear, beast: Coat, change: Partial<Wear> = {}): Wear => ({ ...wear, beast, skin: beast.base, hair: beast.mark, style: 0, ...change });

/** The numbers 0 to `count` in a mixed order, so that neighbours in a row never repeat */
function deckOf(rand: Rand, count: number): number[] {
  const own = rolls(rand, count);
  return Array.from({ length: count }, (_, i) => i).sort((a, b) => own[a] - own[b]);
}
const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];

// ── One ink, two flat tints, and paper ─────────

interface Press {
  pen: Pen;
  look: Look;
  ink: string;
  paper: string;
  /** The two tints */
  a: string;
  b: string;
  /** Ropes and spars, clear before the sky */
  rope: string;
  thick: number;
  own: readonly number[];
  many: (k: number) => boolean;
  folk: (k: number, x: number, y: number, pose: Pose, change?: Partial<Wear>, extra?: Extras, size?: number) => void;
  creature: (species: Species, x: number, y: number, pose: Pose, change?: Partial<Wear>, extra?: Extras, size?: number) => void;
}

interface Engraving {
  /** Where the lines begin, as a share of the width */
  from?: number;
  /** How much they bend with a round thing */
  bend?: number;
  step?: number;
  upright?: boolean;
}

/** Parallel lines inside an outline that swell towards the shade */
function engrave(pen: Pen, press: Press, trace: (c: Ctx) => void, [x0, y0, x1, y1]: Area, { from = 0.42, bend = 0.12, step = 0.078, upright = false }: Engraving = {}) {
  const { ctx, pixel } = pen;
  const g = Math.max(step, 5.5 / pixel) * press.thick;
  const [long0, long1, side0, side1] = upright ? [y0, y1, x0, x1] : [x0, x1, y0, y1];
  const start = mix(long0, long1, from);
  const put = (along: number, across: number) => (upright ? ctx.lineTo(across, along) : ctx.lineTo(along, across));
  const count = pixel < 60 ? 4 : 8;
  pen.clip(trace, () => {
    ctx.fillStyle = press.ink;
    ctx.beginPath();
    for (let line = side0 - Math.abs(bend); line < side1 + Math.abs(bend); line += g) {
      for (const edge of [-1, 1]) for (let k = 0; k <= count; k++) {
        const t = edge < 0 ? k / count : 1 - k / count;
        const u = mix(from, 1, t) * 2 - 1;
        const at = line + bend * (1 - u * u) + edge * g * 0.29 * t ** 0.6;
        if (edge < 0 && k === 0) {
          if (upright) ctx.moveTo(at, start);
          else ctx.moveTo(start, at);
        } else put(mix(start, long1, t), at);
      }
      ctx.closePath();
    }
    ctx.fill();
  });
}

/** A solid thing: flat tint, outline and engraved shade */
function solid(press: Press, pen: Pen, color: string, trace: (c: Ctx) => void, area: Area, how?: Engraving) {
  pen.form(color, trace, pen.rim, press.ink);
  engrave(pen, press, trace, area, how);
  pen.stroke(press.ink, pen.rim * 0.5, trace);
}

const pear = (rx: number, ry: number) => (c: Ctx) => {
  c.moveTo(0, -ry);
  c.bezierCurveTo(rx * 0.75, -ry, rx, -ry * 0.5, rx, -ry * 0.08);
  c.bezierCurveTo(rx, ry * 0.42, rx * 0.36, ry * 0.66, rx * 0.2, ry);
  c.lineTo(-rx * 0.2, ry);
  c.bezierCurveTo(-rx * 0.36, ry * 0.66, -rx, ry * 0.42, -rx, -ry * 0.08);
  c.bezierCurveTo(-rx, -ry * 0.5, -rx * 0.75, -ry, 0, -ry);
};
const oval = (rx: number, ry: number) => (c: Ctx) => c.ellipse(0, 0, rx, ry, 0, 0, TAU);

/** The bag of a balloon with tinted gores, a band and engraved shade */
function bag(press: Press, x: number, y: number, rx: number, ry: number, shape: 'pear' | 'oval', tint: string, style: number, turn = 0) {
  const { pen, ink, paper, a, b } = press;
  const trace = shape === 'pear' ? pear(rx, ry) : oval(rx, ry);
  pen.at(x, y, 1, (p) => {
    p.form(paper, trace, 0.026, ink);
    p.clip(trace, () => {
      if (style === 0) for (const [from, to] of [[-0.78, -0.4], [-0.06, 0.34], [0.68, 0.94]]) p.form(tint, (c) => {
        c.ellipse(0, -ry * 0.05, Math.abs(to) * rx, ry * 1.25, 0, to < 0 ? Math.PI / 2 : -Math.PI / 2, to < 0 ? Math.PI * 1.5 : Math.PI / 2);
        c.ellipse(0, -ry * 0.05, Math.abs(from) * rx, ry * 1.25, 0, from < 0 ? Math.PI * 1.5 : Math.PI / 2, from < 0 ? Math.PI / 2 : -Math.PI / 2, from >= 0);
        c.closePath();
      }, 0.01, ink);
      else if (style === 1) {
        p.flat(tint, -rx * 1.1, -ry * 1.1, rx * 2.2, ry * 0.72);
        p.flat(tint === a ? b : a, -rx * 1.1, -ry * 0.12, rx * 2.2, ry * 0.3);
        for (const k of [-0.38, -0.12, 0.18]) p.line(ink, 0.016, [-rx * 1.1, ry * k], [rx * 1.1, ry * k]);
        for (let k = -3; k <= 3; k++) p.ball(paper, k * rx * 0.3, ry * 0.03, rx * 0.075, rx * 0.075, 0, 0.01);
      } else if (style === 2) for (let j = -4; j < 5; j++) for (let i = -4; i < 5; i++) {
        if ((i + j) % 2) p.flat(tint, i * rx * 0.34, j * ry * 0.3, rx * 0.34, ry * 0.3);
      } else {
        p.flat(tint, -rx * 1.1, -ry * 1.1, rx * 2.2, ry * 2.2);
        p.form(paper, (c) => starTrace(c, -rx * 0.1, -ry * 0.12, Math.min(rx, ry) * 0.52, 8, 0.5), 0.016, ink);
        p.ball(tint === a ? b : a, -rx * 0.1, -ry * 0.12, Math.min(rx, ry) * 0.16, undefined, 0, 0.014);
      }
    });
    engrave(p, press, trace, [-rx, -ry, rx, ry], { from: 0.5, bend: ry * 0.16 });
    p.stroke(ink, 0.024, trace);
  }, turn);
}

function basket(press: Press, x: number, y: number, w: number, h: number, tint: string) {
  const { pen, ink } = press;
  const trace = (c: Ctx) => {
    c.moveTo(x - w / 2, y);
    c.lineTo(x + w / 2, y);
    c.quadraticCurveTo(x + w * 0.46, y + h, x + w * 0.34, y + h);
    c.lineTo(x - w * 0.34, y + h);
    c.quadraticCurveTo(x - w * 0.46, y + h, x - w / 2, y);
  };
  solid(press, pen, tint, trace, [x - w / 2, y, x + w / 2, y + h], { from: 0.35, bend: 0.03, step: 0.06 });
  pen.box(press.paper, x - w * 0.54, y - 0.035, w * 1.08, 0.065, 0.03, 0.018);
  pen.line(ink, 0.01, [x - w * 0.3, y + h * 0.5], [x + w * 0.1, y + h * 0.5]);
}

function propeller({ pen, ink, paper }: Press, x: number, y: number, r: number, turn: number) {
  pen.at(x, y, 1, (p) => {
    for (const s of [0, Math.PI]) p.at(0, 0, 1, (q) => q.blob(paper, [[0, 0], [r * 0.4, -r * 0.2], [r, -r * 0.08], [r * 0.9, r * 0.12]], 0.016), s);
    p.ball(ink, 0, 0, r * 0.16, undefined, 0, 0);
  }, turn);
}

function pennant({ pen, ink, rope }: Press, x: number, y: number, color: string, side = -1) {
  pen.line(rope, 0.022, [x, y], [x, y - 0.26]);
  pen.poly(color, [[x, y - 0.26], [x + side * 0.24, y - 0.2], [x, y - 0.12]], 0.016);
  pen.disc(ink, x, y - 0.27, 0.02);
}

function gangTree({ pen, ink }: Press, x: number, y: number, size: number, leaf: string, kind: number) {
  pen.line(ink, 0.03, [x, y], [x, y - size * 0.5]);
  if (kind) pen.poly(leaf, [[x, y - size * 1.25], [x + size * 0.36, y - size * 0.35], [x - size * 0.36, y - size * 0.35]], 0.018);
  else pen.ball(leaf, x, y - size * 0.72, size * 0.36, undefined, 0, 0.018);
}

/** Two small wings, a tail with two lobes, and a very calm face */
function whale(press: Press, x: number, y: number, size: number) {
  press.pen.at(x, y, size, (p) => {
    const { a, paper, ink } = press;
    const body = (c: Ctx) => {
      c.moveTo(-0.8, 0.02);
      c.bezierCurveTo(-0.78, -0.46, -0.2, -0.5, 0.14, -0.36);
      c.bezierCurveTo(0.44, -0.24, 0.6, -0.12, 0.84, -0.22);
      c.bezierCurveTo(0.84, -0.42, 0.94, -0.52, 1.14, -0.52);
      c.bezierCurveTo(1.1, -0.38, 1.06, -0.32, 0.98, -0.24);
      c.bezierCurveTo(1.1, -0.24, 1.18, -0.18, 1.24, -0.06);
      c.bezierCurveTo(1.08, -0.02, 0.98, -0.04, 0.92, -0.1);
      c.bezierCurveTo(0.7, 0.22, 0.2, 0.42, -0.3, 0.38);
      c.bezierCurveTo(-0.62, 0.36, -0.8, 0.24, -0.8, 0.02);
    };
    p.form(a, body, 0.028, ink);
    p.clip(body, () => p.blob(paper, [[-0.9, 0.12], [-0.4, 0.1], [0.1, 0.2], [0.5, 0.1], [0.3, 0.5], [-0.7, 0.5]], 0.014));
    engrave(p, press, body, [-0.8, -0.5, 1.24, 0.42], { from: 0.36, bend: -0.12, step: 0.07 });
    p.stroke(ink, 0.024, body);
    p.arc(ink, 0.03, -0.5, -0.06, 0.06, 0.1, Math.PI - 0.1);
    p.curve(ink, 0.028, [[-0.77, 0.1], [-0.6, 0.15], [-0.42, 0.07]]);
    p.blob(a, [[-0.16, 0.16], [0.06, 0.2], [0.12, 0.44], [-0.1, 0.38]], 0.02);
    for (const [tone, w] of [[ink, 0.085], [paper, 0.05]] as const) for (const s of [-1, 1]) p.curve(tone, w, [[-0.3, -0.44], [-0.3 + s * 0.06, -0.66], [-0.3 + s * 0.2, -0.68], [-0.3 + s * 0.24, -0.56]]);
    // The harness
    for (const u of [-0.12, 0.3]) p.curve(ink, 0.045, [[u, -0.44 + (u > 0 ? 0.13 : 0)], [u + 0.07, -0.02], [u, 0.37 - (u > 0 ? 0.05 : 0)]]);
  });
}

const SHOW: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.16, -0.5], [0.16, -0.5]], feet: [[-0.07, 0], [0.07, 0]], face: 0 };

type Craft = (press: Press) => void;
const CRAFTS: readonly Craft[] = [
  (s) => { // A whale is towed home, and enjoys it
    const { pen, a, b, rope } = s;
    pen.curve(rope, 0.024, [[-0.4, -0.42], [-0.16, -0.24], [0.28, 0.02]]);
    pen.curve(rope, 0.024, [[-0.4, -0.36], [-0.3, 0], [0.02, 0.22]]);
    whale(s, 0.38, 0.4, 0.74);
    bag(s, -0.62, -0.72, 0.52, 0.3, 'oval', b, 0);
    for (const x of [-0.92, -0.32]) pen.line(rope, 0.018, [x, -0.5], [x * 0.6 - 0.24, -0.26]);
    s.folk(0, -0.74, -0.06, posed('look', { mood: 'open' }), { hat: 'cap' });
    if (s.many(0)) s.folk(1, -0.52, -0.06, posed('pull', { mood: 'puff' }));
    basket(s, -0.64, -0.24, 0.5, 0.22, a);
    propeller(s, -1.2, -0.72, 0.17, 1.2);
    if (s.many(1)) s.creature('duck', 0.4, 0.13, posed('sitFront', { mood: 'laugh' }), { hat: 'none' }, {}, 0.36);
  },
  (s) => { // The captain measures the wind with a sausage
    const { pen, a, b, paper, ink, rope } = s;
    bag(s, 0, -0.62, 0.86, 0.42, 'oval', a, 1);
    pennant(s, 0, -1.03, b, 1);
    for (const x of [-0.6, -0.2, 0.2, 0.6]) pen.line(rope, 0.018, [x, -0.32], [x * 0.95, 0.36]);
    // The windsock
    pen.line(rope, 0.03, [0.7, 0.4], [0.7, -0.16]);
    for (const [i, x] of [0.8, 0.97, 1.14].entries()) pen.limb(nearestHue([a, b], 10), [[x - 0.055, -0.12 - i * 0.015], [x, -0.1 - i * 0.015], [x + 0.055, -0.125 - i * 0.015]], [0.044, 0.048, 0.044], 0.016);
    s.folk(0, 0.36, 0.62, posed('look', { mood: 'puff', hands: [[0.24, -0.96], [0.3, -0.92]] }), { hat: 'top', style: 6 }, { held: [null, (p) => {
      p.at(0, 0, 1, (q) => {
        q.box(ink, -0.1, -0.035, 0.2, 0.07, 0.01);
        q.box(paper, 0.1, -0.026, 0.14, 0.052, 0.01, 0.014);
      }, -0.35);
    }] }, 0.52);
    if (s.many(0)) s.folk(1, -0.1, 0.62, { ...SHOW, mood: 'laugh' }, {}, {}, 0.48);
    if (s.many(1)) s.creature('pig', -0.44, 0.62, { ...SHOW, mood: 'shut' }, {}, {}, 0.46);
    const hull = (c: Ctx) => {
      c.moveTo(-0.86, 0.26);
      c.quadraticCurveTo(-0.6, 0.4, 0, 0.4);
      c.lineTo(0.62, 0.38);
      c.quadraticCurveTo(0.84, 0.36, 0.98, 0.24);
      c.quadraticCurveTo(0.84, 0.84, 0.36, 0.88);
      c.lineTo(-0.34, 0.88);
      c.quadraticCurveTo(-0.76, 0.8, -0.86, 0.26);
    };
    solid(s, pen, b, hull, [-0.86, 0.24, 0.98, 0.88], { from: 0.3, bend: 0.14 });
    pen.curve(paper, 0.05, [[-0.82, 0.38], [-0.4, 0.5], [0.4, 0.5], [0.9, 0.38]]);
    for (const x of [-0.42, -0.14, 0.14, 0.42]) pen.ball(paper, x, 0.63, 0.055, undefined, 0, 0.018);
    propeller(s, -0.92, 0.6, 0.2, 0.5);
  },
  (s) => { // This is the wrong pole
    const { pen, a, b, paper, ink, rope } = s;
    const rock = (c: Ctx) => {
      for (const [x, y] of [[-0.98, 0.46], [-0.3, 0.38], [0.5, 0.42], [1.02, 0.5], [0.66, 0.78], [0.3, 1.04], [-0.06, 0.86], [-0.52, 0.94]]) c.lineTo(x, y);
      c.closePath();
    };
    solid(s, pen, a, rock, [-0.98, 0.38, 1.02, 1.04], { from: 0.2, bend: 0.05 });
    // A palm and a camel, where ice was expected
    pen.limb(paper, [[-0.66, 0.44], [-0.6, 0.1], [-0.7, -0.22]], [0.05, 0.04, 0.034], 0.018);
    for (const k of [-2.9, -2.3, -1.2, -0.4, 0.2]) pen.limb(b, [[-0.7, -0.22], polar(0.2, k, -0.7, -0.28), polar(0.4, k + (k < -1.6 ? -0.35 : 0.35), -0.7, -0.22)], [0.02, 0.055, 0.01], 0.016);
    pen.at(0.66, 0.5, 0.56, (p) => beastWalk(p, { species: 'camel', base: paper, soft: paper, mark: ink, pink: a }, BUILDS.camel, 0.5, 'open'), 0, false, 0.024);
    // The pole itself
    pen.line(rope, 0.075, [0.02, 0.42], [0.02, -0.18]);
    for (let k = 0; k < 4; k++) pen.line(k % 2 ? b : paper, 0.052, [0.02, 0.38 - k * 0.14], [0.02, 0.28 - k * 0.14]);
    pen.ball(paper, 0.02, -0.22, 0.075, undefined, 0, 0.018);
    bag(s, 0.38, -0.74, 0.38, 0.42, 'pear', b, 2, 0.08);
    for (const x of [0.2, 0.46]) pen.line(rope, 0.016, [x + 0.02, -0.4], [x * 0.5 + 0.2, 0.0]);
    s.creature('penguin', 0.34, 0.2, posed('cheer', { mood: 'open' }), { hat: 'bobble' }, {}, 0.5);
    basket(s, 0.34, 0.0, 0.32, 0.18, a);
  },
  (s) => { // The anchor holds. It holds a church.
    const { pen, a, b, paper, ink, rope } = s;
    bag(s, -0.42, -0.62, 0.5, 0.52, 'pear', a, 0);
    for (const x of [-0.56, -0.28]) pen.line(rope, 0.018, [x, -0.16], [x * 1 + (x < -0.4 ? -0.04 : 0.04), 0.16]);
    s.folk(0, -0.54, 0.38, posed('point', { hands: [[0.1, -0.5], [0.3, -0.5]], nod: 0.35 }), { hat: 'cap' });
    if (s.many(0)) s.folk(1, -0.32, 0.4, { ...SHOW, mood: 'open', face: 1 });
    basket(s, -0.42, 0.14, 0.42, 0.22, b);
    pen.curve(rope, 0.03, [[-0.3, 0.32], [-0.02, 0.4], [0.24, 0.16], [0.42, -0.36]]);
    // Tower and nave, with a bit of the hill
    pen.at(0.56, 0.52, 1, (p) => {
      const clod = (c: Ctx) => traceSmooth(c, [[-0.52, 0.18], [0, 0.12], [0.5, 0.18], [0.36, 0.4], [0.08, 0.52], [-0.2, 0.42], [-0.44, 0.36]]);
      solid(s, p, b, clod, [-0.52, 0.12, 0.5, 0.52], { from: 0.2, bend: 0.04 });
      for (const x of [-0.24, 0.02, 0.26]) p.curve(ink, 0.02, [[x, 0.42], [x + 0.04, 0.54], [x - 0.03, 0.64]]);
      const nave = (c: Ctx) => c.rect(-0.1, -0.2, 0.52, 0.38);
      solid(s, p, paper, nave, [-0.1, -0.2, 0.42, 0.18], { from: 0.3, bend: 0 });
      p.poly(a, [[-0.14, -0.2], [0.02, -0.44], [0.36, -0.44], [0.48, -0.2]], 0.02);
      for (const x of [0.1, 0.28]) p.form(ink, (c) => {
        c.moveTo(x - 0.045, 0.08);
        c.lineTo(x - 0.045, -0.04);
        c.arc(x, -0.04, 0.045, Math.PI, 0);
        c.lineTo(x + 0.045, 0.08);
      }, 0);
      const tower = (c: Ctx) => c.rect(-0.38, -0.56, 0.3, 0.74);
      solid(s, p, paper, tower, [-0.38, -0.56, -0.08, 0.18], { from: 0.4, bend: 0 });
      p.poly(b, [[-0.43, -0.56], [-0.23, -1.02], [-0.03, -0.56]], 0.022);
      p.ball(paper, -0.23, -0.4, 0.09, undefined, 0, 0.02);
      p.line(ink, 0.02, [-0.23, -0.4], [-0.23, -0.46]);
      p.line(ink, 0.02, [-0.23, -0.4], [-0.18, -0.38]);
      p.box(ink, -0.3, -0.04, 0.14, 0.22, [0.07, 0.07, 0, 0], 0);
      // A cock on the top, and the anchor in the spire
      p.line(rope, 0.02, [-0.23, -1.0], [-0.23, -1.14]);
      p.blob(a, [[-0.34, -1.26], [-0.26, -1.2], [-0.18, -1.28], [-0.12, -1.2], [-0.2, -1.12], [-0.3, -1.14]], 0.014);
      p.stroke(ink, 0.046, (c) => {
        c.moveTo(-0.1, -0.96);
        c.lineTo(-0.14, -0.7);
        c.moveTo(-0.32, -0.74);
        c.quadraticCurveTo(-0.16, -0.58, 0.04, -0.8);
      });
    }, 0.1);
  },
  (s) => { // A garden with a view, watered from above
    const { pen, a, b, paper, rope } = s;
    bag(s, 0, -0.64, 0.56, 0.48, 'pear', b, 3);
    for (const x of [-0.44, -0.12, 0.12, 0.44]) pen.line(rope, 0.018, [x * 0.5, -0.22], [x * 1.7, 0.28]);
    const terrace = (c: Ctx) => {
      c.moveTo(-0.9, 0.24);
      c.lineTo(0.9, 0.24);
      c.quadraticCurveTo(0.76, 0.56, 0.34, 0.6);
      c.quadraticCurveTo(0, 0.84, -0.34, 0.6);
      c.quadraticCurveTo(-0.76, 0.56, -0.9, 0.24);
    };
    gangTree(s, -0.7, 0.26, 0.5, a, 1);
    gangTree(s, 0.72, 0.26, 0.44, a, 0);
    gangTree(s, 0.5, 0.26, 0.3, b, 1);
    s.folk(0, -0.32, 0.27, posed('hold', { mood: 'shut' }), { legs: 'robe', hat: 'straw' }, { held: [null, (p) => {
      p.box(paper, -0.02, -0.08, 0.18, 0.16, 0.03);
      p.line(paper, 0.04, [0.14, 0.02], [0.32, -0.12]);
      for (const k of [0, 1, 2]) p.line(b, 0.022, [0.34 + k * 0.05, -0.08 + k * 0.02], [0.36 + k * 0.06, 0.1]);
    }] });
    for (const x of [0.0, 0.12, 0.24]) {
      pen.line(rope, 0.018, [x, 0.26], [x, 0.14]);
      pen.ball(x > 0.1 && x < 0.2 ? paper : a, x, 0.11, 0.05, undefined, 0, 0.014);
    }
    solid(s, pen, paper, terrace, [-0.9, 0.24, 0.9, 0.84], { from: 0.34, bend: 0.12 });
    pen.box(b, -0.94, 0.2, 1.88, 0.09, 0.03, 0.018);
    // Stairs down to nothing
    for (let k = 0; k < 5; k++) pen.box(paper, 0.36 + k * 0.1, 0.62 + k * 0.095, 0.17, 0.045, 0.01, 0.014);
    pen.line(rope, 0.018, [0.4, 0.46], [0.94, 0.94]);
    if (s.many(0)) s.folk(1, 0.84, 1.02, posed('stand', { hands: [[-0.14, -0.46], [0.1, -0.86]], mood: 'open' }), {}, {}, 0.4);
  },
  (s) => { // A fish that only looks like one
    const { pen, a, b, paper, ink, rope } = s;
    const body = (c: Ctx) => {
      c.moveTo(-0.98, -0.28);
      c.bezierCurveTo(-0.7, -0.86, 0.2, -0.84, 0.66, -0.36);
      c.lineTo(1.06, -0.72);
      c.quadraticCurveTo(0.9, -0.3, 1.06, 0.1);
      c.lineTo(0.66, -0.2);
      c.bezierCurveTo(0.2, 0.26, -0.7, 0.28, -0.98, -0.28);
    };
    pen.poly(a, [[-0.34, -0.66], [0.06, -1.0], [0.24, -0.62]], 0.022);
    pen.form(paper, body, 0.026, ink);
    pen.clip(body, () => {
      pen.form(b, (c) => {
        c.rect(0.66, -1, 0.6, 1.4);
        c.moveTo(-0.5, -1);
        c.quadraticCurveTo(-0.3, -0.28, -0.5, 0.4);
        c.lineTo(-1.2, 0.4);
        c.lineTo(-1.2, -1);
      }, 0.014, ink);
      printArea(pen, 'scales', [-0.36, -0.9, 0.62, 0.3], b, 0.2);
    });
    engrave(pen, s, body, [-0.98, -0.86, 1.06, 0.26], { from: 0.4, bend: 0.14 });
    pen.stroke(ink, 0.024, body);
    pen.ball(paper, -0.66, -0.36, 0.1, undefined, 0, 0.022);
    pen.disc(ink, -0.68, -0.36, 0.045);
    pen.curve(ink, 0.03, [[-0.94, -0.22], [-0.8, -0.14], [-0.66, -0.18]]);
    for (const x of [-0.44, 0.34]) pen.line(rope, 0.02, [x, 0.06], [x, 0.4]);
    const cabin = (c: Ctx) => c.roundRect(-0.62, 0.36, 1.12, 0.42, [0.05, 0.05, 0.2, 0.2]);
    solid(s, pen, a, cabin, [-0.62, 0.36, 0.5, 0.78], { from: 0.5, bend: 0.03 });
    for (const [i, x] of [-0.4, -0.06, 0.28].entries()) {
      pen.box(ink, x - 0.12, 0.44, 0.24, 0.22, 0.05, 0);
      pen.clip((c) => c.roundRect(x - 0.12, 0.44, 0.24, 0.22, 0.05), () => {
        if (i === 1 || s.many(i)) s.folk(i, x, 1.0, { ...SHOW, mood: (['smile', 'open', 'shut'] as const)[i] }, { hat: (['none', 'top', 'bow'] as const)[i] }, {}, 0.5);
      });
      pen.stroke(paper, 0.03, (c) => c.roundRect(x - 0.12, 0.44, 0.24, 0.22, 0.05));
    }
    propeller(s, 0.62, 0.56, 0.2, 1.1);
  },
  (s) => { // They have left home, and taken it along
    const { pen, a, b, paper, ink, rope } = s;
    for (const [x, y] of [[-0.5, -0.4], [0.5, -0.4], [0, -0.7]]) pen.line(rope, 0.018, [x, y], [x * 0.24, 0.0]);
    bag(s, -0.54, -0.62, 0.32, 0.36, 'pear', b, 2, -0.16);
    bag(s, 0.54, -0.6, 0.32, 0.36, 'pear', a, 0, 0.16);
    bag(s, 0, -0.8, 0.34, 0.4, 'pear', a, 1);
    const wall = (c: Ctx) => c.rect(-0.5, 0.3, 1, 0.52);
    solid(s, pen, paper, wall, [-0.5, 0.3, 0.5, 0.82], { from: 0.45, bend: 0 });
    pen.box(b, 0.24, -0.08, 0.14, 0.26, 0.01, 0.02);
    for (const [x, y, r] of [[0.36, -0.18, 0.07], [0.48, -0.25, 0.09]]) pen.ball(paper, x, y, r, undefined, 0, 0.016);
    const roof = (c: Ctx) => {
      for (const [x, y] of [[-0.64, 0.34], [-0.4, 0.0], [0.4, 0.0], [0.64, 0.34]]) c.lineTo(x, y);
      c.closePath();
    };
    solid(s, pen, b, roof, [-0.64, 0, 0.64, 0.34], { from: 0.35, bend: 0.02 });
    pen.at(-0.24, 0.02, 0.9, (p) => { // The cat did not agree
      p.limb(ink, [[-0.08, -0.04], [-0.2, -0.02], [-0.22, 0.1]], [0.025, 0.022, 0.015], 0);
      p.blob(ink, [[-0.09, 0], [-0.07, -0.16], [0.02, -0.22], [0.08, -0.12], [0.09, 0]], 0);
      p.at(0.03, -0.24, 0.085, (q) => beastHead(q, { species: 'cat', base: ink, soft: paper, mark: ink, pink: a }, 0, 'puff'), 0, false, 0.05);
    });
    pen.box(ink, -0.36, 0.44, 0.24, 0.24, 0.02, 0);
    pen.clip((c) => c.rect(-0.36, 0.44, 0.24, 0.24), () => s.folk(0, -0.24, 0.98, { ...SHOW, mood: 'laugh' }, { style: 2 }, {}, 0.5));
    pen.stroke(b, 0.03, (c) => c.rect(-0.36, 0.44, 0.24, 0.24));
    pen.box(a, 0.12, 0.44, 0.22, 0.38, [0.11, 0.11, 0, 0], 0.02);
    pen.box(paper, -0.7, 0.8, 1.4, 0.07, 0.02, 0.02);
    for (let k = 0; k < 6; k++) pen.line(rope, 0.016, [-0.62 + k * 0.1, 0.8], [-0.62 + k * 0.1, 0.68]);
    if (s.many(0)) s.folk(1, 0.56, 0.82, posed('wave'), { child: true }, {}, 0.38);
  },
  (s) => { // Pedals to the moon, the dog comes along
    const { pen, a, b, paper, ink, rope } = s;
    bag(s, 0, -0.56, 0.8, 0.32, 'oval', a, 3);
    pen.poly(b, [[0.66, -0.7], [1.04, -0.96], [1.0, -0.56], [1.04, -0.16], [0.66, -0.42]], 0.022);
    for (const x of [-0.5, 0.44]) pen.line(rope, 0.02, [x, -0.32], [x * 0.7, 0.42]);
    for (const x of [-0.42, 0.34]) {
      pen.stroke(ink, 0.045, (c) => c.arc(x, 0.52, 0.23, 0, TAU));
      for (let k = 0; k < 4; k++) pen.line(rope, 0.014, polar(0.21, (k / 4) * Math.PI, x, 0.52), polar(-0.21, (k / 4) * Math.PI, x, 0.52));
    }
    pen.stroke(b, 0.05, (c) => {
      c.moveTo(-0.42, 0.52);
      c.lineTo(-0.3, 0.16);
      c.lineTo(0.12, 0.2);
      c.lineTo(-0.04, 0.54);
      c.lineTo(-0.3, 0.16);
      c.moveTo(0.12, 0.2);
      c.lineTo(0.34, 0.52);
      c.lineTo(-0.04, 0.54);
    });
    pen.at(0.14, 0.14, 0.62, (p) => {
      const wear = wearOf(s.look, createSteady(s.own), paper, [a, b]);
      drawPerson(p, { ...wear, hat: 'helmet', hatColor: b, legs: 'trousers', style: 6 }, { hip: [0, -0.06], neck: [-0.16, -0.36], hands: [[-0.62, -0.2], [-0.6, -0.16]], feet: [[-0.2, 0.62], [-0.38, 0.42]], face: -1, mood: 'puff' });
    });
    pen.line(ink, 0.03, [-0.3, 0.16], [-0.26, 0.02]);
    propeller(s, 0.68, 0.52, 0.22, 0.7);
    pen.line(ink, 0.02, [0.34, 0.52], [0.66, 0.52]);
    if (s.many(1)) {
      pen.curve(rope, 0.016, [[-0.3, 0.06], [-0.6, 0.4], [-0.84, 0.36]]);
      pen.at(-0.92, 0.72, 0.62, (p) => beastWalk(p, { species: 'dog', base: paper, soft: paper, mark: b, pink: a }, BUILDS.dog, 0.95, 'laugh'), 0.1, true, 0.026);
      bag(s, -0.96, 0.02, 0.17, 0.2, 'pear', b, 0);
      pen.line(rope, 0.014, [-0.96, 0.2], [-0.94, 0.42]);
    }
  },
  (s) => { // Everybody rows, and the wings do nothing
    const { pen, a, b, paper, ink, rope } = s;
    for (const side of [-1, 1]) {
      const wing = (c: Ctx) => {
        c.moveTo(side * 0.36, 0.3);
        c.quadraticCurveTo(side * 0.6, -0.26, side * 1.16, -0.3);
        c.quadraticCurveTo(side * 1.02, -0.06, side * 1.08, 0.18);
        c.quadraticCurveTo(side * 0.88, 0.1, side * 0.8, 0.36);
        c.quadraticCurveTo(side * 0.64, 0.24, side * 0.52, 0.44);
        c.closePath();
      };
      solid(s, pen, a, wing, [side < 0 ? -1.16 : 0.36, -0.3, side < 0 ? -0.36 : 1.16, 0.44], { from: 0.35, bend: 0.06 });
      for (const [x, y] of [[1.06, 0.14], [0.8, 0.3]]) pen.line(ink, 0.018, [side * 0.42, 0.26], [side * x, y]);
    }
    pen.line(rope, 0.045, [0, 0.4], [0, -1.06]);
    for (const [y, w, tint] of [[-0.92, 0.36, b], [-0.42, 0.52, paper]] as const) {
      const sail = (c: Ctx) => {
        c.moveTo(-w, y);
        c.lineTo(w, y);
        c.quadraticCurveTo(w * 1.24, y + 0.24, w, y + 0.42);
        c.quadraticCurveTo(0, y + 0.3, -w, y + 0.42);
        c.quadraticCurveTo(-w * 0.76, y + 0.2, -w, y);
      };
      solid(s, pen, tint, sail, [-w, y, w * 1.2, y + 0.44], { from: 0.45, bend: 0.06, upright: false });
      pen.line(rope, 0.035, [-w * 1.06, y], [w * 1.06, y]);
    }
    pennant(s, 0, -1.02, a, 1);
    for (const [i, x] of [-0.38, 0, 0.38].entries()) if (i === 1 || s.many(i)) s.folk(i, x, 0.62, posed('stand', { face: -1, hands: [[-0.2, -0.56], [-0.22, -0.52]], mood: 'puff' }), { hat: i === 1 ? 'straw' : 'cap' }, {}, 0.46);
    const hull = (c: Ctx) => {
      c.moveTo(-0.84, 0.26);
      c.quadraticCurveTo(-0.6, 0.46, 0, 0.46);
      c.quadraticCurveTo(0.6, 0.46, 0.84, 0.2);
      c.quadraticCurveTo(0.7, 0.86, 0, 0.88);
      c.quadraticCurveTo(-0.66, 0.86, -0.84, 0.26);
    };
    solid(s, pen, b, hull, [-0.84, 0.2, 0.84, 0.88], { from: 0.3, bend: 0.16 });
    for (const x of [-0.36, 0, 0.36]) {
      pen.line(ink, 0.05, [x, 0.56], [x - 0.24, 0.98]);
      pen.limb(paper, [[x - 0.2, 0.92], [x - 0.27, 1.05]], [0.035, 0.045], 0.016);
    }
  },
  (s) => { // Tea is served, and it is also the engine
    const { pen, a, b, paper, ink, rope } = s;
    const pot = (c: Ctx) => {
      c.moveTo(-0.46, -0.84);
      c.quadraticCurveTo(0, -1.0, 0.46, -0.84);
      c.bezierCurveTo(0.8, -0.66, 0.72, -0.14, 0.4, -0.08);
      c.lineTo(-0.4, -0.08);
      c.bezierCurveTo(-0.72, -0.14, -0.8, -0.66, -0.46, -0.84);
    };
    pen.limb(a, [[-0.6, -0.36], [-0.82, -0.46], [-0.98, -0.78]], [0.13, 0.08, 0.06], 0.024);
    for (const [x, y, r] of [[-1.06, -0.96, 0.08], [-0.96, -1.1, 0.1], [-0.8, -1.16, 0.07]]) pen.ball(paper, x, y, r, undefined, 0, 0.016);
    pen.arc(ink, 0.12, 0.72, -0.5, 0.2, -1.7, 1.5);
    pen.arc(a, 0.078, 0.72, -0.5, 0.2, -1.7, 1.5);
    pen.form(a, pot, 0.026, ink);
    pen.clip(pot, () => {
      pen.flat(paper, -0.9, -0.62, 1.8, 0.28);
      for (let k = -4; k < 5; k++) pen.facet(b, [k * 0.17, -0.62], [k * 0.17 + 0.085, -0.48], [k * 0.17, -0.34], [k * 0.17 - 0.085, -0.48]);
    });
    engrave(pen, s, pot, [-0.72, -0.96, 0.72, -0.08], { from: 0.48, bend: 0.1 });
    pen.stroke(ink, 0.024, pot);
    pen.ball(paper, 0, -0.98, 0.1, 0.08, 0, 0.02);
    for (const x of [-0.36, 0.36]) pen.line(rope, 0.018, [x, -0.08], [x * 1.7, 0.6]);
    for (const [i, x] of [-0.34, 0.34].entries()) if (!i || s.many(0)) s.folk(i, x, 0.78, posed('hold', { face: i ? -1 : 1, hands: i ? [[-0.16, -0.66], [-0.2, -0.62]] : [[0.16, -0.66], [0.2, -0.62]], mood: 'shut' }), { hat: i ? 'top' : 'bow' }, { held: [null, (p) => p.box(paper, -0.05, -0.08, 0.11, 0.1, [0, 0, 0.04, 0.04])] }, 0.52);
    if (s.many(1)) s.creature('rabbit', 0, 0.82, { ...SHOW, mood: 'laugh' }, {}, {}, 0.48);
    pen.ball(paper, 0, 0.5, 0.2, 0.05, 0, 0.02);
    basket(s, 0, 0.56, 1.28, 0.3, b);
  },
];

/** A steady stream from numbers that are drawn already */
function createSteady(own: readonly number[]): Rand {
  let i = 0;
  return () => own[i++ % own.length];
}

const [WIDE, HIGH] = [2.44, 2.5];

// scheme-mode: semantic — bg is the paper, or the night sky, with one ink and two foreground tints
export const engravedBalloonVoyage: PatternGenerator = {
  name: 'engraved-balloon-voyage',
  displayName: 'Engraved Balloon Voyage',
  description:
    'A plate from an old travel book in which nothing is quite right: a whale is towed through the air, the captain measures the wind with a sausage, a penguin lands at the wrong pole, and an anchor has hooked a church.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const balloonSize = getParam(options, paramDefs, 'balloonSize');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const travellers = getParam(options, paramDefs, 'travellers');

    const palette = lookOf(bg, fgColors);
    const { ink, night, single } = palette;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.226, 84);
    const [slideX, slideY, tintRoll] = rolls(forkRand(rand), 3);
    const deck = deckOf(forkRand(rand), CRAFTS.length);
    const cellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const cloudAt = forkPlaces(rand);

    const paper = single ? palette.pale : lerpColor(palette.pale, near(palette, 42, 0.84), 0.25);
    const first = palette.brights[Math.floor(tintRoll * palette.brights.length)];
    const others = withoutColor(palette.brights, first);
    const a = toned(palette, single ? first : near(palette, [12, 40, 150][Math.floor(tintRoll * 3)], 0.6), 0.6);
    const b = distinct(a, [toned(palette, single ? first : near(palette, [210, 200, 24][Math.floor(tintRoll * 3)], 0.72), single ? 0.8 : 0.72), ...others.map((color) => toned(palette, color, 0.74)), lerpColor(ink, paper, 0.8), paper], 60);
    const look: Look = { ...palette, pale: paper, brights: [a, b], skins: [paper], hairs: [ink, lerpColor(ink, a, 0.3)], single: true };
    const sky = night ? lerpColor(bg, single ? paper : near(palette, 220, 0.4), 0.1) : paper;
    const rope = distinct(sky, [ink, paper], 100);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.02);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH * 0.7];

    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const base: Omit<Press, 'pen' | 'own' | 'many' | 'folk' | 'creature'> = { look, ink, paper, a, b, rope, thick: lineWidth };
    const nobody = { own: [0], many: () => false, folk: () => undefined, creature: () => undefined };
    const [c0, c1] = span(halfX, offX, WIDE);

    // Clouds: a flat top, engraved below
    for (let col = c0; col <= c1; col++) {
      const shift = offY + wrap(col, 2) * HIGH * 0.5;
      const [r0, r1] = span(halfY, shift, HIGH);
      for (let row = r0; row <= r1; row++) {
        const [u, v, w, kind] = rolls(cloudAt(row, col), 4);
        const [x, y] = [offX + (col + 0.5) * WIDE + (u - 0.5) * 0.5, shift + (row + 0.02) * HIGH + (v - 0.5) * 0.3];
        if (Math.abs(x) > halfX + 1 || Math.abs(y) > halfY + 0.8) continue;
        const size = 0.72 + w * 0.36;
        pen.at(x, y, size, (p) => {
          const heap: readonly (readonly [number, number, number])[] = kind < 0.5 ? [[-0.62, 0, 0.24], [-0.26, -0.2, 0.32], [0.2, -0.12, 0.3], [0.58, 0.02, 0.24]] : [[-0.52, 0, 0.26], [-0.1, -0.1, 0.32], [0.34, -0.26, 0.3], [0.7, 0, 0.22]];
          const cloud = (c: Ctx) => {
            c.moveTo(-0.86, 0.16);
            for (const [cx, cy, r] of heap) c.arc(cx, cy, r, Math.PI * 0.95, Math.PI * 1.98);
            c.quadraticCurveTo(1.0, 0.2, 0.8, 0.22);
            c.lineTo(-0.7, 0.22);
            c.closePath();
          };
          const tint = night ? lerpColor(sky, paper, 0.45) : kind < 0.5 ? lerpColor(b, paper, 0.4) : paper;
          p.form(tint, cloud, 0.024, night ? sky : ink);
          engrave(p, { ...base, ...nobody, pen: p }, cloud, [-0.9, -0.1, 0.95, 0.24], { from: 0, bend: 0, step: 0.084 });
          for (const [lx, ly, long] of [[-0.9, 0.36, 0.7], [-0.4, 0.46, 1.1], [0.1, 0.56, 0.5]]) p.line(rope, Math.max(0.024, 1 / unit) * lineWidth, [lx, ly], [lx + long, ly]);
        });
      }
    }

    // Distant birds and stars between
    for (let col = c0; col <= c1; col++) for (let row = Math.floor((-halfY - offY) / HIGH) - 1; row * HIGH + offY < halfY + 1; row++) for (let k = 0; k < 2; k++) {
      const [u, v, w] = rolls(cloudAt(row, col, 1 + k), 3);
      const [x, y] = [offX + (col + u) * WIDE, offY + (row + v) * HIGH];
      if (night) pen.form(paper, (c) => starTrace(c, x, y, 0.05 + w * 0.05, 4, 0.3), 0);
      else for (const s of [-1, 1]) pen.curve(ink, 0.022, [[x, y], [x + s * 0.06, y - 0.05], [x + s * 0.14, y - 0.02]]);
    }

    for (let col = c0; col <= c1; col++) {
      const shift = offY + wrap(col, 2) * HIGH * 0.5 + HIGH * 0.5;
      const [r0, r1] = span(halfY, shift, HIGH);
      for (let row = r0; row <= r1; row++) {
        const own = rolls(cellAt(row, col), 13);
        const [x, y] = [offX + col * WIDE + (own[0] - 0.5) * 0.12, shift + row * HIGH + (own[1] - 0.5) * 0.16];
        if (Math.abs(x) > halfX + 1.35 || Math.abs(y) > halfY + 1.35) continue;
        pen.at(x, y, balloonSize * 0.96, (p) => {
          const dress = (k: number, change: Partial<Wear>): Wear => {
            const wear = wearOf(look, crowdAt(row, col, k), paper, [a, b]);
            return { ...wear, hatColor: distinct(ink, [b, a, paper], 60), ...change };
          };
          const press: Press = {
            ...base,
            pen: p,
            own,
            many: (k) => own[4 + k] < travellers,
            folk: (k, fx, fy, pose, change = {}, extra = {}, size = 0.5) => p.at(fx, fy, size, (q) => drawPerson(q, dress(k, change), pose, extra), 0, false, 0.032),
            creature: (species, fx, fy, pose, change = {}, extra = {}, size = 0.5) => {
              const dark = species === 'penguin';
              const coat: Coat = { species, base: dark ? lerpColor(ink, paper, 0.12) : paper, soft: paper, mark: ink, pink: a };
              p.at(fx, fy, size, (q) => drawPerson(q, dressed(dress(9, {}), coat, change), pose, extra), 0, false, 0.032);
            },
          };
          CRAFTS[dealt(deck, row + col * 3)](press);
        }, (own[2] - 0.5) * 0.1);
      }
    }
    ctx.restore();
  },
};
