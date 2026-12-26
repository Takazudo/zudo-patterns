import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'radishSize', label: 'Radish Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'carriers', label: 'Carriers', min: 0.35, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'village', label: 'Village', min: 0.25, max: 1, step: 0.05, defaultValue: 0.8 },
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

/** Clothes on an animal: the paws take the colour of the fur */
function dressBeast(look: Look, wear: Wear, coat: Coat): Wear {
  const top = distinct(coat.base, [wear.top, wear.trim, ...look.brights, look.pale, look.ink], 70);
  return { ...wear, beast: coat, skin: coat.base, top, trim: distinct(top, [wear.trim, look.pale, look.ink], 80), shoe: deep(look, coat.base, 0.35), hat: 'none' };
}

/** Speed or wonder strokes around a place */
function sparks(pen: Pen, color: string, x: number, y: number, r: number, count: number, from = 0, to = TAU, width = 0.02) {
  for (let i = 0; i < count; i++) {
    const a = mix(from, to, count > 1 ? i / (count - (to - from >= TAU ? 0 : 1)) : 0.5);
    pen.line(color, width, polar(r, a, x, y), polar(r * 1.35, a, x, y));
  }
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

// ── Bears without clothes, about one unit tall, on y = 0 ─────────

interface BearPose {
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  head?: Dot;
  face?: -1 | 0 | 1;
  mood?: Mood;
  nod?: number;
  /** Leaves out legs and lower body, for bears that stand in something */
  sunk?: boolean;
}

function bear(pen: Pen, coat: Coat, pose: BearPose, seated = false) {
  const { look } = pen;
  const { base, soft } = coat;
  const { hands, feet, face = 0, mood, nod = 0, sunk = false } = pose;
  const drop = seated ? 0 : -0.14;
  const head = pose.head ?? [face * 0.05, -0.74 + drop];
  if (!seated && !sunk) for (const [i, [x, y]] of feet.entries()) {
    pen.limb(base, [[(i ? 0.1 : -0.1), drop - 0.1], [x, y - 0.05]], [0.11, 0.088]);
    pen.ball(base, x + (face || (i ? 1 : -1)) * 0.03, y - 0.035, 0.1, 0.06);
  }
  if (!sunk) pen.ball(base, -0.25 * (face || 0), drop - 0.12, 0.06);
  pen.blob(base, [[-0.13, drop - 0.58], [0.13, drop - 0.58], [0.25, drop - 0.3], [0.26, drop - 0.06], [0, drop + 0.02], [-0.26, drop - 0.06], [-0.25, drop - 0.3]]);
  pen.disc(soft, face * 0.06, drop - 0.24, 0.155, 0.2);
  if (seated) for (const [i, [x, y]] of feet.entries()) {
    pen.limb(base, [[(i ? 0.14 : -0.14), -0.08], [x, y - 0.02]], [0.1, 0.085]);
    pen.ball(base, x, y - 0.03, 0.085, 0.1);
    pen.disc(soft, x, y - 0.03, 0.045, 0.055);
  }
  for (const [i, [x, y]] of hands.entries()) {
    const from: Dot = [(i ? 0.17 : -0.17) * (face ? 0.6 : 1), drop - 0.46];
    const mid: Dot = [mix(from[0], x, 0.5) + (i ? 0.045 : -0.045) * (face ? 0 : 1), mix(from[1], y, 0.5) + 0.03];
    pen.limb(i || !face ? base : deep(look, base, 0.14), [from, mid, [x, y]], [0.08, 0.072, 0.062]);
  }
  pen.at(head[0], head[1], 0.24, (p) => beastHead(p, coat, face, mood), nod, false, 0.09);
}

// ── The village ─────────

interface Land {
  look: Look;
  line: string;
  roofs: readonly string[];
  walls: string;
  lit: string;
  green: string;
  water: string;
  mist: string;
  coats: readonly string[];
}

/** A house with a wide roof of round tiles. The wall ends at y = 0. */
function tiledHouse(pen: Pen, land: Land, x: number, w: number, h: number, k: number, faint: string | null) {
  const { look, line, roofs, lit } = land;
  const dim = (color: string) => (faint ? lerpColor(color, faint, 0.42) : color);
  const roof = dim(roofs[k % roofs.length]);
  const rise = w * 0.36;
  pen.at(x, 0, 1, (p) => {
    p.box(dim(land.walls), -w * 0.4, -h, w * 0.8, h);
    p.box(dim(deep(look, roofs[(k + 1) % roofs.length], 0.4)), -w * 0.4, -h * 0.34, w * 0.8, h * 0.34);
    for (const s of [-0.22, 0.12]) {
      p.box(dim(lit), w * s, -h * 0.86, w * 0.22, h * 0.42);
      if (p.pixel * w > 30) for (const t of [0.33, 0.66]) p.line(dim(line), 0.006, [w * (s + 0.22 * t), -h * 0.86], [w * (s + 0.22 * t), -h * 0.44]);
    }
    const trace = (c: Ctx) => {
      c.moveTo(-w * 0.6, -h + 0.03);
      c.quadraticCurveTo(-w * 0.4, -h - rise * 0.3, -w * 0.32, -h - rise);
      c.lineTo(w * 0.32, -h - rise);
      c.quadraticCurveTo(w * 0.4, -h - rise * 0.3, w * 0.6, -h + 0.03);
      c.closePath();
    };
    p.form(roof, trace);
    p.clip(trace, () => {
      const count = Math.max(4, Math.round(w / Math.max(0.055, 6 / p.pixel)));
      for (let i = 0; i <= count; i++) p.line(dim(deep(look, roofs[k % roofs.length], 0.42)), 0.012, [mix(-w * 0.32, w * 0.32, i / count), -h - rise], [mix(-w * 0.6, w * 0.6, i / count), -h + 0.03]);
      for (const t of [0.36, 0.7]) p.line(dim(light(look, roofs[k % roofs.length], 0.25)), 0.008, [-w, -h - rise * t], [w, -h - rise * t]);
    });
    p.box(dim(light(look, roofs[k % roofs.length], 0.35)), -w * 0.36, -h - rise - 0.022, w * 0.72, 0.04, 0.015);
    for (const s of [-1, 1]) p.ball(dim(light(look, roofs[k % roofs.length], 0.35)), s * w * 0.36, -h - rise - 0.012, 0.03);
  });
}

function pine(pen: Pen, land: Land, x: number, y: number, h: number) {
  const { look, green, line } = land;
  pen.at(x, y, h, (p) => {
    p.limb(lerpColor(near(look, 24, 0.36), line, 0.25), [[0, 0], [0.05, -0.3], [-0.05, -0.58], [0.03, -0.86]], [0.055, 0.045, 0.035, 0.02]);
    for (const [cx, cy, r] of [[-0.22, -0.42, 0.2], [0.24, -0.58, 0.22], [-0.16, -0.72, 0.2], [0.04, -0.94, 0.2]]) {
      p.form(green, (c) => {
        c.moveTo(cx - r, cy);
        for (let i = 0; i < 3; i++) c.arc(cx + (i - 1) * r * 0.62, cy - r * (i === 1 ? 0.24 : 0.08), r * 0.42, Math.PI, TAU);
        c.quadraticCurveTo(cx, cy + r * 0.22, cx - r, cy);
      });
      if (p.pixel > 50) for (let i = -1; i < 2; i++) p.arc(light(look, green, 0.3), 0.016, cx + i * r * 0.58, cy - r * 0.02, r * 0.24, Math.PI * 1.15, Math.PI * 1.85);
    }
  }, 0, false, 0.035);
}

/** Long bands of mist with round ends, as on old folding screens */
function mist(pen: Pen, color: string, edge: string, x: number, y: number, w: number, h: number) {
  for (const [dx, dy, k] of [[-0.18, -0.55, 0.62], [0.16, 0.55, 0.7], [0, 0, 1]]) pen.form(color, (c) => c.roundRect(x - (w * k) / 2 + w * dx, y + h * dy - h / 2, w * k, h, h / 2), 0.012, edge);
  pen.flat(color, x - w * 0.3, y - h * 0.6, w * 0.6, h * 1.2);
}

// ── The radish and its people ─────────

/** The ground under one delivery, from -1 to 1 along its way */
type Ground = (x: number) => number;

interface Delivery {
  pen: Pen;
  land: Land;
  ground: Ground;
  /** Half the length and the greatest half width of the radish */
  reach: number;
  fat: number;
  /** Top of the radish */
  back: (x: number) => number;
  folk: (k: number, x: number, y: number, pose: Pose, change?: Partial<Wear>, extra?: Extras, size?: number) => void;
}

const LIFT = 0.42;
const spineOf = (reach: number, fat: number, ground: Ground) => {
  const shape = [[-1, 0.03], [-0.86, 0.16], [-0.62, 0.5], [-0.3, 0.8], [0.05, 0.96], [0.4, 1], [0.7, 0.98], [0.9, 0.82], [0.98, 0.5]] as const;
  return {
    points: shape.map(([t, w]): Dot => [t * reach, ground(t * reach) - LIFT - fat * w - (t < -0.6 ? (-0.6 - t) * 0.22 : 0)]),
    widths: shape.map(([, w]) => w * fat),
  };
};

function radish(pen: Pen, land: Land, reach: number, fat: number, ground: Ground) {
  const { look, line, green } = land;
  const { points, widths } = spineOf(reach, fat, ground);
  const white = lerpColor(look.pale, green, 0.05);
  const [ex, ey] = points[points.length - 1];
  // Leaves first, they come out of the thick end
  for (const [turn, long, wide] of [[-1.25, 0.5, 0.1], [0.5, 0.52, 0.1], [-0.75, 0.68, 0.12], [0.12, 0.66, 0.12], [-0.3, 0.76, 0.13]]) pen.at(ex, ey, 1, (p) => {
    const leaf: Dot[] = [[0, -0.03]];
    for (let i = 1; i < 6; i++) leaf.push([(i / 6) * long, -wide * (i % 2 ? 1 : 0.62) * Math.sin((i / 6) * 2.4 + 0.35)]);
    leaf.push([long, 0.04]);
    for (let i = 5; i > 0; i--) leaf.push([(i / 6) * long, 0.03 + wide * (i % 2 ? 1 : 0.62) * Math.sin((i / 6) * 2.4 + 0.35)]);
    p.blob(turn < -1 || turn > 0.4 ? deep(look, green, 0.24) : green, leaf);
    p.curve(light(look, green, 0.55), 0.018, [[0, 0], [long * 0.5, -0.015], [long * 0.88, 0.02]]);
  }, turn);
  pen.limb(white, points, widths, 0.022);
  // Shade below, green shoulders, rings
  pen.limb(withAlpha(lerpColor(look.ink, green, 0.4), 0.17), points.slice(1).map(([x, y], i): Dot => [x, y + widths[i + 1] * 0.62]), widths.slice(1).map((w) => w * 0.36), 0);
  const shoulder = pen.ctx.createLinearGradient(reach * 0.25, 0, reach, 0);
  shoulder.addColorStop(0, withAlpha(green, 0));
  shoulder.addColorStop(1, withAlpha(green, 0.72));
  pen.limb(shoulder, points, widths, 0);
  const ring = withAlpha(line, 0.42);
  for (const [t, from, to] of [[-0.7, -0.8, 0.1], [-0.52, 0.1, 0.8], [-0.36, -0.8, -0.1], [-0.12, 0.2, 0.78], [0.06, -0.8, -0.3], [0.3, 0.1, 0.6], [0.5, -0.82, -0.36], [0.66, 0.2, 0.7]]) {
    const i = points.findIndex(([x]) => x > t * reach);
    const [a, b] = [points[i - 1], points[i]];
    const k = (t * reach - a[0]) / (b[0] - a[0]);
    const [y, w] = [mix(a[1], b[1], k), mix(widths[i - 1], widths[i], k)];
    pen.curve(ring, 0.012, [[t * reach, y + from * w], [t * reach + 0.018, y + ((from + to) / 2) * w], [t * reach, y + to * w]]);
  }
  for (const [dx, dy] of [[-0.12, -0.07], [-0.14, 0.03]]) pen.curve(white, 0.012, [points[0], [points[0][0] + dx * 0.5, points[0][1] + dy * 0.2], [points[0][0] + dx, points[0][1] + dy]]);
}

function sleepingCat(pen: Pen, coat: Coat) {
  pen.limb(coat.base, [[-0.17, -0.04], [-0.28, -0.05], [-0.31, 0.06]], [0.032, 0.03, 0.02]);
  pen.blob(coat.base, [[-0.2, 0.01], [-0.19, -0.12], [-0.02, -0.18], [0.14, -0.12], [0.19, 0.01]]);
  for (const x of [-0.12, -0.04, 0.04]) pen.line(coat.mark, 0.018, [x, -0.16], [x + 0.01, -0.09]);
  pen.at(0.18, -0.07, 0.095, (p) => beastHead(p, coat, 0, 'sleep'), 0.2, false, 0.1);
}

/** What makes each delivery its own story */
const STORIES: readonly ((delivery: Delivery) => void)[] = [
  ({ pen, land, back, reach }) => { // A cat uses it as a bed
    pen.at(-reach * 0.1, back(-reach * 0.1) + 0.02, 1.15, (p) => sleepingCat(p, coatOf(land.look, 'cat', 0.1)));
    for (const [i, r] of [0.02, 0.032, 0.048].entries()) pen.ball(land.look.pale, 0.2 + i * 0.09, back(0) - 0.2 - i * 0.09, r);
  },
  ({ pen, land, back, reach, folk }) => { // The drum gives the step
    const x = -reach * 0.12;
    const y = back(x);
    pen.ball(land.coats[0], x + 0.2, y - 0.13, 0.15, 0.17);
    pen.ball(land.look.pale, x + 0.2, y - 0.13, 0.105, 0.125);
    for (let i = 0; i < 10; i++) pen.disc(land.line, ...polar(0.13, (i / 10) * TAU, x + 0.2, y - 0.13), 0.01);
    folk(40, x - 0.12, y + 0.02, posed('floor', { hands: [[0.3, -0.72], [0.42, -0.42]], mood: 'laugh' }), { hat: 'band' }, {
      held: [(p) => p.limb(land.lit, [[0, 0], [0.16, 0.06]], [0.014, 0.014]), (p) => p.limb(land.lit, [[0, 0], [0.16, 0.04]], [0.014, 0.014])],
    });
  },
  ({ back, reach, folk, pen, land }) => { // Three children got the best seats
    for (const [i, t] of [-0.36, -0.1, 0.16].entries()) {
      folk(41 + i, t * reach, back(t * reach) + 0.03, posed(i === 1 ? 'sitFront' : 'floor', i === 1 ? { hands: [[-0.23, -0.6], [0.23, -0.6]], mood: 'laugh' } : { mood: 'laugh', hands: [[0.2, -0.3], [0.24, -0.26]] }), { child: true, hat: 'none' }, {}, 0.32);
    }
    pen.line(land.line, 0.012, [0.32 * reach, back(0.32 * reach)], [0.34 * reach, back(0.3 * reach) - 0.34]);
    pen.blob(land.coats[1 % land.coats.length], [[0.34 * reach, back(0.3 * reach) - 0.36], [0.34 * reach - 0.16, back(0.3 * reach) - 0.4], [0.34 * reach - 0.2, back(0.3 * reach) - 0.25], [0.34 * reach, back(0.3 * reach) - 0.2]]);
  },
  ({ back, reach, folk, land }) => { // The sumo wrestler came to help and may walk behind
    folk(44, -reach * 1.16, 0, posed('walk', { hands: [[-0.2, -0.52], [0.24, -0.5]], feet: [[-0.2, -0.03], [0.17, 0]], mood: 'smile' }), { build: 1.75, hat: 'none', style: 2, cloth: 0, legs: 'shorts', low: land.coats[2 % land.coats.length], sleeve: 0.45 }, {}, 0.56);
    folk(45, -reach * 0.5, back(-reach * 0.5) + 0.03, posed('floor', { face: -1, hands: [[-0.2, -0.86], [0.12, -0.2]], feet: [[0.32, -0.03], [0.28, 0]], mood: 'open' }), { hat: 'straw', hatColor: land.lit });
  },
  ({ pen, land, back, reach }) => { // Two cranes have booked a passage
    for (const [t, s, turn] of [[-0.28, 0.42, false], [0.1, 0.36, true]] as const) pen.at(t * reach, back(t * reach) + 0.02, s, (p) => {
      for (const x of [-0.06, 0.06]) p.line(land.line, 0.035, [x, -0.42], [x + 0.01, 0]);
      p.blob(land.look.pale, [[-0.42, -0.5], [-0.2, -0.72], [0.12, -0.72], [0.26, -0.56], [0.08, -0.4], [-0.2, -0.38]]);
      p.blob(land.line, [[-0.24, -0.48], [-0.5, -0.36], [-0.56, -0.5], [-0.4, -0.6]]);
      p.limb(land.look.pale, [[0.16, -0.6], [0.3, -0.84], [0.24, -1.06], [0.36, -1.2]], [0.07, 0.045, 0.04, 0.06]);
      p.disc(near(land.look, 4, 0.5), 0.36, -1.25, 0.05, 0.03);
      p.poly(land.lit, [[0.4, -1.22], [0.64, -1.14], [0.4, -1.15]]);
      p.disc(land.line, 0.38, -1.2, 0.014);
    }, 0, turn, 0.03);
  },
  ({ back, reach, folk, pen, land }) => { // Tea on the way, the pot is on its own journey
    const y = back(0);
    pen.box(land.roofs[0], -0.16, y - 0.09, 0.32, 0.03, 0.01);
    pen.ball(land.coats[1 % land.coats.length], 0, y - 0.14, 0.06, 0.045);
    pen.curve(land.look.pale, 0.014, [[0.02, y - 0.22], [0.05, y - 0.28], [0.01, y - 0.34], [0.04, y - 0.4]]);
    folk(46, -0.32, back(-0.32) + 0.03, posed('floor', { mood: 'shut', hands: [[0.24, -0.4], [0.26, -0.36]] }), { style: 2, hat: 'none', legs: 'robe' });
    folk(47, 0.32, back(0.32) + 0.03, posed('floor', { face: -1, hip: [0, -0.06], neck: [0.03, -0.38], hands: [[-0.2, -0.36], [-0.24, -0.3]], feet: [[-0.34, -0.03], [-0.3, 0]], legs: [1, 1], mood: 'laugh' }), { style: 6, hat: 'none' });
    void reach;
  },
];

// scheme-mode: semantic — bg for sky and mist, foregrounds for roofs, coats and leaves
export const giantDaikonDelivery: PatternGenerator = {
  name: 'giant-daikon-delivery',
  displayName: 'Giant Daikon Delivery',
  description:
    'White radishes as long as the street travel to the feast on forty legs: a fox directs from the leaves, the bridge bends, a cat uses one as a bed, and a sumo wrestler is asked to walk behind.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const radishSize = getParam(options, paramDefs, 'radishSize');
    const carriers = getParam(options, paramDefs, 'carriers');
    const village = getParam(options, paramDefs, 'village');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.345, 58);
    const [slideX, slideY, firstStory, storyStep, firstLand, firstCoat] = rolls(forkRand(rand), 6);
    const stride = pick([1, 5], storyStep);
    const cellAt = forkPlaces(rand);
    const townAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.013);

    const colors = look.brights;
    const tone = (hue: number, day: number, dark: number) => near(look, hue, night ? dark : day);
    const land: Land = {
      look,
      line: lerpColor(ink, colors[0], 0.06),
      roofs: colors.map((color) => toned(look, lerpColor(color, ink, single ? 0 : 0.2), single ? 0.4 : night ? 0.4 : 0.36)),
      walls: lerpColor(pale, single ? ink : near(look, 34, 0.7), night ? 0.36 : 0.2),
      lit: lerpColor(single ? pale : near(look, 46, 0.86), pale, 0.2),
      green: single ? toned(look, colors[0], 0.5) : tone(130, 0.46, 0.5),
      water: single ? toned(look, colors[0], night ? 0.34 : 0.62) : tone(205, 0.5, 0.36),
      mist: single ? toned(look, colors[0], night ? 0.3 : 0.74) : lerpColor(near(look, 44, night ? 0.42 : 0.74), night ? ink : pale, 0.2),
      coats: colors.map((color) => toned(look, color, single ? 0.44 : 0.5)),
    };
    const { line } = land;
    const reach = 1.06 * (0.55 + radishSize * 0.45);
    const fat = 0.2 * radishSize;
    const across = 2.78;
    const down = 1.3;
    const [offX, offY] = [(slideX - 0.5) * across, 0.56 + (slideY - 0.5) * 0.2];
    const edge = halfX + 0.1;

    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const base = offY + row * down;
      const top = base + 0.3 - down;
      if (top - 0.2 > halfY || base + 0.6 < -halfY) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const kind = wrap(row + Math.floor(firstLand * 3), 3);
      const hue = colors[wrap(row + Math.floor(firstCoat * 7), colors.length)];
      const sky = night ? toned(look, lerpColor(bg, hue, 0.4), 0.14) : lerpColor(bg, hue, single ? 0.16 : 0.3);
      const haze = night ? toned(look, lerpColor(bg, hue, 0.5), 0.26) : lerpColor(bg, hue, single ? 0.32 : 0.52);
      pen.flat(sky, -edge, top, edge * 2, down + 0.4);

      // Hills, roofs and pines behind the road
      const [h0, h1] = span(halfX, shift, 0.9);
      for (let i = h0; i <= h1; i++) {
        const [size, lift] = rolls(townAt(row, i, 1), 2);
        const x = shift + i * 0.9;
        pen.form(haze, (c) => c.ellipse(x, base, 0.55 + size * 0.2, 0.62 + lift * 0.24, 0, Math.PI, TAU), 0.01, lerpColor(haze, line, 0.3));
      }
      const [r0, r1] = span(halfX, shift, 0.52);
      for (let i = r0; i <= r1; i++) {
        const [size, tint, there, green] = rolls(townAt(row, i, 2), 4);
        const x = shift + i * 0.52;
        if (there < village) pen.at(0, base - 0.05, 1, (p) => tiledHouse(p, land, x, 0.46 + size * 0.14, 0.2 + size * 0.1, Math.floor(tint * 9), haze));
        if (green < village * 0.6) pine(pen, land, x + 0.26, base - 0.03, 0.62 + size * 0.34);
      }

      // Roofs and mist at the lower end of the row above
      const above = base - down;
      const front = above + 0.52;
      const over = offX + wrap(row - 1, 2) * across * 0.5;
      const [f0, f1] = span(halfX, over, 0.62);
      if (wrap(kind - 1, 3) === 0) for (let i = f0; i <= f1; i++) {
        const [size, tint, there] = rolls(townAt(row - 1, i, 4), 3);
        if (there < village) pen.at(0, front + 0.06, 1, (p) => tiledHouse(p, land, over + (i + 0.5) * 0.62, 0.62 + size * 0.1, 0.16, Math.floor(tint * 9), null));
        else pine(pen, land, over + (i + 0.5) * 0.62, front, 0.4);
      }
      const [m0, m1] = span(halfX, over, 1.5);
      for (let i = m0; i <= m1; i++) {
        const [size, dx] = rolls(townAt(row - 1, i, 5), 2);
        mist(pen, land.mist, lerpColor(land.mist, line, 0.35), over + (i + dx * 0.3) * 1.5, above + 0.36 + (wrap(kind - 1, 3) === 0 ? 0.08 : 0), 1.25 + size * 0.3, 0.13);
      }

      // The road, the bridge over the stream or the field path
      const path = lerpColor(night ? toned(look, bg, 0.3) : lerpColor(bg, ink, 0.1), single ? hue : near(look, 38, 0.7), 0.3);
      const [c0, c1] = span(halfX, shift, across);
      const ground: Ground = kind === 1 ? (x) => (Math.abs(x) < across / 2 ? 0.075 * (1 + Math.cos((x / across) * TAU)) : 0) : () => 0;
      if (kind === 1) {
        pen.box(land.water, -edge, base + 0.02, edge * 2, 0.62);
        const [w0, w1] = span(halfX, shift, 0.24);
        const crest = light(look, land.water, 0.5);
        for (let j = 0; j < 4; j++) for (let i = w0; i <= w1; i++) {
          const [cx, cy] = [shift + (i + (j % 2) * 0.5) * 0.24, base + 0.26 + j * 0.1];
          pen.form(j % 2 ? land.water : lerpColor(land.water, line, 0.14), (c) => c.arc(cx, cy, 0.125, Math.PI, TAU), 0.014, crest);
          pen.arc(crest, 0.012, cx, cy, 0.07, Math.PI, TAU);
        }
        for (let col = c0; col <= c1; col++) pen.at(shift + col * across, base, 1, (p) => {
          const wood = single ? toned(look, colors[0], 0.6) : near(look, 26, night ? 0.5 : 0.56);
          for (const x of [-1.16, -0.7, 0.7, 1.16]) p.box(deep(look, wood, 0.3), x - 0.035, 0, 0.07, 0.4);
          const line1 = Array.from({ length: 25 }, (_, i): Dot => [mix(-across / 2, across / 2, i / 24), ground(mix(-across / 2, across / 2, i / 24)) + 0.03]);
          p.limb(wood, line1, [0.045], 0.024);
          for (let i = 0; i < 36; i++) {
            const x = mix(-across / 2, across / 2, (i + 0.5) / 36);
            p.line(deep(look, wood, 0.45), 0.01, [x, ground(x) - 0.01], [x, ground(x) + 0.07]);
          }
          for (const s of [-1, 1]) sparks(p, line, s * 0.12, 0.2, 0.05, 3, Math.PI * 0.3, Math.PI * 0.7, 0.012);
        });
      } else {
        pen.box(path, -edge, base - 0.03, edge * 2, 0.7);
        const [s0, s1] = span(halfX, shift, 0.3);
        for (let i = s0; i <= s1; i++) {
          const [dx, dy] = rolls(townAt(row, i, 3), 2);
          pen.disc(lerpColor(path, line, 0.25), shift + (i + dx) * 0.3, base + 0.035 + dy * 0.05, 0.022, 0.01);
        }
        if (kind === 2) { // Young rice in rows
          pen.box(lerpColor(land.water, pale, night ? 0.1 : 0.45), -edge, base + 0.13, edge * 2, 0.5);
          const [g0, g1] = span(halfX, shift, 0.105);
          for (let j = 0; j < 4; j++) for (let i = g0; i <= g1; i++) {
            const [x, y] = [shift + (i + (j % 2) * 0.5) * 0.105, base + 0.22 + j * 0.1];
            pen.stroke(land.green, 0.017, (c) => {
              for (const s of [-1, 0, 1]) {
                c.moveTo(x, y);
                c.quadraticCurveTo(x + s * 0.014, y - 0.05, x + s * 0.034, y - 0.075);
              }
            });
          }
          for (let i = h0; i <= h1; i++) {
            const x = shift + (i + 0.4) * 0.9;
            pen.poly(lerpColor(path, land.green, 0.3), [[x - 0.05, base + 0.12], [x + 0.05, base + 0.12], [x + 0.14, base + 0.6], [x - 0.02, base + 0.6]]);
          }
        }
      }

      for (let col = c0; col <= c1; col++) {
        const x = shift + col * across;
        const [turn, lean, hurry] = rolls(cellAt(row, col), 3);
        if (Math.abs(x) - 1.75 > halfX) continue;
        const mirror = turn < 0.5;
        const serial = col + row * 2;
        const story = wrap(serial * stride + Math.floor(firstStory * STORIES.length), STORIES.length);
        const coat = land.coats[wrap(serial + Math.floor(firstCoat * 9), land.coats.length)];
        const trim = distinct(coat, [pale, land.lit, ink], 110);
        pen.at(x, base + 0.03, 1, (p) => {
          const folk: Delivery['folk'] = (k, px, py, pose, change = {}, extra = {}, size = 0.4) => {
            if (Math.abs(x + (mirror ? -px : px)) > halfX + size) return;
            const own = crowdAt(row, col, k);
            const wear = wearOf(look, own, haze, land.coats);
            const [bandRoll] = rolls(own, 1);
            p.at(px, py, size, (q) => drawPerson(q, { ...wear, top: coat, trim, cloth: 3, sleeve: 0.5, legs: 'trousers', low: distinct(coat, [lerpColor(pale, coat, 0.14), ink, ...land.coats], 70), hat: bandRoll < 0.6 ? 'band' : 'none', hatColor: trim, ...change }, pose, extra), 0, false, 0.024);
          };
          const { points, widths } = spineOf(reach, fat, ground);
          const back = (at: number) => {
            const i = Math.max(1, points.findIndex(([px]) => px >= at));
            const t = (at - points[i - 1][0]) / (points[i][0] - points[i - 1][0]);
            return mix(points[i - 1][1] - widths[i - 1], points[i][1] - widths[i], t);
          };
          // Speed lines
          if (hurry < 0.75) for (let i = 0; i < 6; i++) p.line(withAlpha(night ? pale : line, 0.5), 0.012, [-reach * (1.12 + (i % 3) * 0.05), -0.5 - i * 0.075], [-reach * (1.3 + ((i * 7) % 4) * 0.08), -0.5 - i * 0.075]);
          p.disc(withAlpha(line, 0.22), 0, ground(0) + 0.015, reach * 0.95, 0.045);
          const count = 4 + Math.round(carriers * 5);
          const step = (k: number, px: number): Pose => {
            const phase = (k * 0.37 + lean) % 1;
            const wide = 0.1 + phase * 0.12;
            // On tiptoe where the radish gets thin
            return { hip: [0, -0.45], neck: [0.02, -0.77], hands: [[0.09, -1.1], [-0.08, -1.1]], feet: phase < 0.5 ? [[-wide, -0.03], [wide, 0]] : [[wide, -0.02], [-wide, 0]], arms: [1, -1], face: phase > 0.86 ? 0 : 1, mood: pick(['puff', 'smile', 'laugh', 'puff', 'open'], ((k * 7 + px) * 0.31 + lean + 9) % 1) };
          };
          // On the far side, and hardly seen when the picture is small
          if (unit > 56) for (let k = 0; k < count; k++) {
            const px = mix(-0.66, 0.8, (k + 0.05) / count) * reach;
            folk(20 + k, px, ground(px) - 0.035, step(k + 3, 1), { top: deep(look, coat, 0.28), low: lerpColor(ink, coat, 0.25) });
          }
          radish(p, land, reach, fat, ground);
          for (let k = 0; k < count; k++) {
            const px = mix(-0.7, 0.86, (k + 0.5) / count) * reach;
            folk(k, px, ground(px) + 0.012, step(k, 0));
          }
          // Hands of the near side lie on the radish
          STORIES[story]({ pen: p, land, ground, reach, fat, back, folk });
          // The fox sits where the leaves begin and directs
          const seat = reach * 0.86;
          p.at(seat, back(seat) + 0.02, 0.42, (q) => {
            const fox = coatOf(look, 'fox');
            const wear = dressBeast(look, { ...wearOf(look, crowdAt(row, col, 60), haze, land.coats), top: trim, trim: coat, cloth: 1 }, fox);
            q.limb(fox.base, [[-0.06, -0.06], [-0.3, -0.12], [-0.42, -0.36]], [0.05, 0.11, 0.03]);
            q.limb(pale, [[-0.39, -0.28], [-0.42, -0.38]], [0.05, 0.02], 0);
            drawPerson(q, { ...wear, low: coat, legs: 'trousers' }, posed('floor', { hands: [[0.12, -0.3], [0.36, -0.66]], mood: 'open' }), {
              held: [null, (hand) => {
                hand.at(0, 0, 1, (f) => {
                  f.form(near(look, 4, 0.5), (c) => {
                    c.moveTo(0, 0);
                    c.arc(0, 0, 0.24, -Math.PI * 0.72, -Math.PI * 0.12);
                    c.closePath();
                  });
                  f.disc(land.lit, ...polar(0.15, -Math.PI * 0.42), 0.05);
                });
              }],
            });
          }, 0, false, 0.024);
          // One small carrier does not reach the ground
          const hang = -reach * 0.62;
          folk(50, hang - 0.02, ground(hang) - 0.2, { hip: [0, -0.4], neck: [0.02, -0.7], hands: [[0.08, -1.02], [-0.06, -1.02]], feet: [[-0.1, -0.02], [0.12, -0.06]], arms: [1, -1], mood: 'laugh' }, { child: true }, {}, 0.3);
        }, 0, mirror);
      }

    }
    ctx.restore();
  },
};
