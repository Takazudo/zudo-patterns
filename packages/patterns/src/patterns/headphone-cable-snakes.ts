import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cableSize', label: 'Cable Size', min: 0.7, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tangles', label: 'Tangles', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'listeners', label: 'Listeners', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

const heartTrace = (c: Ctx, x: number, y: number, r: number) => {
  c.moveTo(x, y + r);
  c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.5, x, y - r * 0.45);
  c.bezierCurveTo(x + r * 0.9, y - r * 1.5, x + r * 1.9, y - r * 0.2, x, y + r);
  c.closePath();
};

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

interface Stone {
  sand: string;
  sandDark: string;
  back: string;
  tile: string;
  brass: string;
  sun: string;
}

interface Scene {
  pen: Pen;
  look: Look;
  stone: Stone;
  wear: (k: number, change?: Partial<Wear>) => Wear;
  tint: (k: number, level: number) => string;
  /** Leaves out what comes last when the bazaar is quiet */
  busy: (k: number) => boolean;
  fur: string;
  dusk: string;
}

const basket = ({ tint }: Scene, k: number) => (h: Pen) => {
  h.arc(tint(k, 0.4), 0.02, 0, 0.1, 0.1, Math.PI, TAU);
  h.box(tint(k, 0.55), -0.12, 0.09, 0.24, 0.13, [0.01, 0.01, 0.05, 0.05]);
  for (const [x, c] of [[-0.06, 1], [0.01, 2], [0.07, 3]]) h.ball(tint(k + c, 0.62), x, 0.08, 0.045);
};

interface Shop {
  look: Look;
  skins: readonly (readonly [string, string])[];
  cups: readonly string[];
  cloths: readonly string[];
  wall: string;
  floor: string;
  metal: string;
  wood: string;
  tongue: string;
  /** Half the width of a cable */
  thick: number;
}

// ── Knots. Each is a closed curve that is cut open at its lowest place. ─────────

const torus = (p: number, q: number, wave: number) => (t: number): Dot => polar(1 + wave * Math.cos(q * t), p * t);
const KNOTS: readonly ((t: number) => Dot)[] = [
  torus(2, 3, 0.52), // Overhand
  (t) => [Math.sin(2 * t), Math.sin(3 * t + 0.5)],
  torus(2, 5, 0.42),
  (t) => [Math.cos(t) + Math.cos(3 * t + 0.4) * 1.2, Math.sin(t) - Math.sin(3 * t + 0.4) * 1.2], // Four loops
  torus(3, 4, 0.5),
  (t) => [Math.sin(3 * t), Math.sin(2 * t + 0.4)],
  (t) => [Math.sin(t), Math.sin(2 * t) * 0.8], // Lying eight
  torus(2, 1, 0.5), // One loop within the other
];
const STEPS = 96;

/** Runs through all points without a corner */
function smoothly(points: readonly Dot[], per: number): Dot[] {
  const out: Dot[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(points.length - 1, i + 2)]];
    for (let j = 0; j < per; j++) {
      const t = j / per;
      const curve = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
      out.push([curve(0), curve(1)]);
    }
  }
  out.push(points[points.length - 1]);
  return out;
}

/** From one place through a knot to another one */
function knotted(kind: number, from: readonly Dot[], to: readonly Dot[], [cx, cy, rx, ry]: readonly [number, number, number, number]): Dot[] {
  const curve = KNOTS[wrap(kind, KNOTS.length)];
  const ring = Array.from({ length: STEPS }, (_, i) => curve((i / STEPS) * TAU));
  const [xs, ys] = [ring.map(([x]) => x), ring.map(([, y]) => y)];
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const fit = ([x, y]: Dot): Dot => [cx + ((x - x0) / (x1 - x0) - 0.5) * 2 * rx, cy + ((y - y0) / (y1 - y0) - 0.5) * 2 * ry];
  let low = 0;
  for (let i = 0; i < STEPS; i++) if (ys[i] > ys[low] + 1e-6) low = i;
  const gap = 5;
  let body = Array.from({ length: STEPS - gap * 2 + 1 }, (_, i) => fit(ring[(low + gap + i) % STEPS]));
  // Comes from the left and leaves to the right
  if (body[0][0] > body[body.length - 1][0]) body = body.reverse();
  const thin = body.filter((_, i) => i % 3 === 0);
  return smoothly([...from, ...thin, ...to], 4);
}

interface Crossing { path: number; at: number; other: number; there: number }

/** All places where cables cross, in the order in which one meets them. Each goes over and under in turns. */
function overs(paths: readonly (readonly Dot[])[]): Crossing[] {
  const found: Crossing[] = [];
  for (let p = 0; p < paths.length; p++) for (let q = p; q < paths.length; q++) {
    const [a, b] = [paths[p], paths[q]];
    for (let i = 0; i < a.length - 1; i++) for (let j = p === q ? i + 4 : 0; j < b.length - 1; j++) {
      const [ax, ay] = a[i];
      const [cx, cy] = b[j];
      if (Math.abs(ax - cx) > 0.2 || Math.abs(ay - cy) > 0.2) continue;
      const [bx, by] = a[i + 1];
      const [dx, dy] = b[j + 1];
      const area = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
      if (!area) continue;
      const s = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / area;
      const t = ((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) / area;
      if (s >= 0 && s < 1 && t >= 0 && t < 1) found.push({ path: p, at: i + s, other: q, there: j + t });
    }
  }
  const over = new Map<Crossing, boolean>();
  for (let p = 0; p < paths.length; p++) {
    const met = found.flatMap((c) => [...(c.path === p ? [{ c, at: c.at, first: true }] : []), ...(c.other === p ? [{ c, at: c.there, first: false }] : [])]).sort((x, y) => x.at - y.at);
    let up = p % 2 === 0;
    for (const { c, first } of met) {
      const known = over.get(c);
      if (known === undefined) over.set(c, up === first);
      else up = known === first;
      up = !up;
    }
  }
  return found.map((c) => (over.get(c) ? c : { path: c.other, at: c.there, other: c.path, there: c.at }));
}

/** A cable with the skin of a snake, or the other way round */
function cable(pen: Pen, shop: Shop, points: readonly Dot[], k: number, i0 = 0, i1 = points.length - 1) {
  const { look, skins, thick } = shop;
  const { ctx } = pen;
  const [base, mark] = skins[wrap(k, skins.length)];
  const whole = i0 === 0 && i1 === points.length - 1;
  const trace = (from: number, to: number) => {
    ctx.beginPath();
    ctx.moveTo(...points[from]);
    for (let i = from + 1; i <= to; i++) ctx.lineTo(...points[i]);
  };
  ctx.lineJoin = 'round';
  ctx.lineCap = whole ? 'round' : 'butt';
  ctx.strokeStyle = look.ink;
  ctx.lineWidth = thick * 2 + pen.rim * 2;
  trace(i0, i1);
  ctx.stroke();
  const [j0, j1] = whole ? [i0, i1] : [Math.max(0, i0 - 1), Math.min(points.length - 1, i1 + 1)];
  ctx.strokeStyle = base;
  ctx.lineWidth = thick * 2;
  trace(j0, j1);
  ctx.stroke();
  const plan = wrap(k, 8);
  if (plan === 0) { // Two tones side by side
    ctx.strokeStyle = mark;
    ctx.lineWidth = thick * 0.8;
    ctx.beginPath();
    for (let i = j0; i <= j1; i++) {
      const [a, b] = [points[Math.max(0, i - 1)], points[Math.min(points.length - 1, i + 1)]];
      const turn = Math.atan2(b[1] - a[1], b[0] - a[0]) + Math.PI / 2;
      ctx[i === j0 ? 'moveTo' : 'lineTo'](...polar(thick * 0.5, turn, ...points[i]));
    }
    ctx.stroke();
    return;
  }
  if (pen.pixel * thick < 1.6) return;
  // Marks stand at the same places whatever part is drawn
  ctx.fillStyle = mark;
  ctx.strokeStyle = mark;
  ctx.lineCap = 'butt';
  const step = thick * [0, 2.1, 2.2, 1.7, 2.4, 1.5, 2, 2.6][plan];
  let [walked, next] = [0, step / 2];
  for (let i = 0; i < j1; i++) {
    const [a, b] = [points[i], points[i + 1]];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    while (next <= walked + long) {
      if (i >= j0) {
        const t = (next - walked) / long;
        const [x, y] = between(a, b, t);
        const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
        const put = (dots: readonly Dot[]) => {
          ctx.beginPath();
          for (const [n, [dx, dy]] of dots.entries()) ctx[n ? 'lineTo' : 'moveTo'](x + (Math.cos(turn) * dx - Math.sin(turn) * dy) * thick, y + (Math.sin(turn) * dx + Math.cos(turn) * dy) * thick);
          ctx.closePath();
          ctx.fill();
        };
        if (plan === 1) put([[-0.5, -1], [0.5, -1], [0.5, 1], [-0.5, 1]]);
        else if (plan === 2) put([[-0.95, 0], [0, -0.72], [0.95, 0], [0, 0.72]]);
        else if (plan === 3) { ctx.beginPath(); ctx.arc(x, y, thick * 0.46, 0, TAU); ctx.fill(); }
        else if (plan === 4) { put([[-0.9, -1], [0.9, -1], [0, 0.1]]); put([[-2.1, 1], [-0.3, 1], [-1.2, -0.1]]); }
        else if (plan === 5) put([[-0.5, -1], [0, -1], [0.5, 0], [0, 1], [-0.5, 1], [0, 0]]);
        else if (plan === 6) { ctx.lineWidth = thick * 0.3; ctx.beginPath(); ctx.arc(x, y, thick * 0.6, 0, TAU); ctx.stroke(); }
        else { put([[-0.9, -1], [-0.4, -1], [-0.4, 1], [-0.9, 1]]); put([[-0.15, -1], [0.05, -1], [0.05, 1], [-0.15, 1]]); }
      }
      next += step;
    }
    walked += long;
  }
}

function weave(pen: Pen, shop: Shop, paths: readonly (readonly Dot[])[], kinds: readonly number[]) {
  for (const [i, path] of paths.entries()) cable(pen, shop, path, kinds[i]);
  for (const { path, at } of overs(paths)) {
    const points = paths[path];
    const reach = shop.thick * 2.1;
    let [i0, i1] = [Math.floor(at), Math.ceil(at)];
    const far = (i: number) => Math.hypot(points[i][0] - points[Math.floor(at)][0], points[i][1] - points[Math.floor(at)][1]);
    while (i0 > 1 && far(i0) < reach) i0--;
    while (i1 < points.length - 2 && far(i1) < reach) i1++;
    cable(pen, shop, points, kinds[path], i0, i1);
  }
}

type End = 'snake' | 'hum' | 'plug' | 'kiss';

/** What a cable ends with, at (0, 0), and it comes from the left */
function cableEnd(pen: Pen, shop: Shop, k: number, end: End) {
  const { look, skins, metal, tongue } = shop;
  const [base, mark] = skins[wrap(k, skins.length)];
  if (end === 'plug') {
    pen.box(mark, -0.6, -1.35, 2, 2.7, 0.5);
    for (const x of [-0.1, 0.4, 0.9]) pen.line(base, 0.18, [x, -0.9], [x, 0.9]);
    pen.box(metal, 1.4, -0.62, 1.5, 1.24, 0.1);
    pen.box(metal, 2.9, -0.5, 1.1, 1, 0.1);
    pen.blob(metal, [[4, -0.4], [4.5, -0.56], [5.1, 0], [4.5, 0.56], [4, 0.4]]);
    return;
  }
  if (end !== 'kiss') {
    pen.limb(tongue, [[2.6, 0.2], [3.5, 0.3]], [0.13], 0);
    for (const s of [-1, 1]) pen.limb(tongue, [[3.4, 0.3], [4, 0.3 + s * 0.36]], [0.12, 0.05], 0);
  }
  pen.blob(base, [[-0.9, -1], [0.4, -1.7], [1.8, -1.35], [2.9, -0.3], [2.8, 0.55], [1.6, 1.1], [0.2, 1.4], [-0.9, 1]]);
  pen.blob(mark, [[-0.7, -0.55], [0.2, -1.1], [0.7, -0.5], [0.2, 0.1], [-0.6, 0.3]], 0);
  if (end === 'hum' || end === 'kiss') pen.arc(look.ink, 0.24, 1.35, -0.42, 0.42, 0.1, Math.PI - 0.1);
  else {
    pen.ball(look.pale, 1.35, -0.5, 0.5, undefined, 0, 0.12);
    pen.disc(look.ink, 1.5, -0.48, 0.26);
  }
  pen.curve(look.ink, 0.18, [[2.7, 0.25], [2, 0.66], [1.1, 0.6]]);
  pen.disc(withAlpha(tongue, 0.55), 0.95, 0.45, 0.34, 0.22);
}

/** Headphones around a head with a radius of 1 */
const headphones = (shop: Shop, k: number, front: boolean, tall = 1.16) => (pen: Pen) => {
  const { cups, look } = shop;
  const color = cups[wrap(k, cups.length)];
  const pad = distinct(color, [look.ink, look.pale], 60);
  const inner = distinct(color, [cups[wrap(k + 1, cups.length)], look.pale], 60);
  if (front) {
    pen.stroke(look.ink, 0.44, (c) => c.arc(0, 0, tall, Math.PI, TAU));
    pen.stroke(color, 0.28, (c) => c.arc(0, 0, tall, Math.PI, TAU));
    for (const s of [-1, 1]) {
      pen.box(pad, s * 1.06 - 0.2, -0.46, 0.4, 1, 0.18);
      pen.box(color, s > 0 ? 1.2 : -1.62, -0.4, 0.42, 0.88, 0.2);
    }
    return;
  }
  pen.stroke(look.ink, 0.44, (c) => { c.moveTo(-0.24, 0); c.lineTo(-0.3, -tall); });
  pen.stroke(color, 0.28, (c) => { c.moveTo(-0.24, 0); c.lineTo(-0.3, -tall - 0.02); });
  pen.ball(pad, -0.24, 0.08, 0.68, 0.72);
  pen.ball(color, -0.24, 0.08, 0.52, 0.56);
  pen.disc(inner, -0.24, 0.08, 0.24);
};

function note(pen: Pen, color: string, x: number, y: number, r: number, k: number) {
  pen.at(x, y, r, (p) => {
    p.disc(color, -0.3, 0.6, 0.34, 0.26);
    p.line(color, 0.16, [0, 0.56], [0, -0.7]);
    if (k % 2) { p.disc(color, 0.7, 0.42, 0.34, 0.26); p.line(color, 0.16, [1, 0.38], [1, -0.88]); p.line(color, 0.3, [-0.06, -0.66], [1.06, -0.86]); } else p.curve(color, 0.2, [[0, -0.7], [0.5, -0.4], [0.42, 0.06]]);
  }, 0.1 - (k % 3) * 0.12);
}

const record = (pen: Pen, shop: Shop, x: number, y: number, r: number, k: number) => {
  const { look, cups } = shop;
  const disc = look.night ? lerpColor(look.ink, cups[wrap(k + 2, cups.length)], 0.3) : look.ink;
  pen.ball(disc, x, y, r);
  if (pen.pixel * r > 9) for (const t of [0.84, 0.68, 0.54]) pen.stroke(light(look, disc, 0.3), 0.014, (c) => c.arc(x, y, r * t, 0, TAU));
  pen.disc(cups[wrap(k, cups.length)], x, y, r * 0.36);
  pen.disc(look.pale, x, y, r * 0.07);
};

// ── Scenes. Floor on y = 0, one cell is 3.7 wide and starts at x = -1.85. ─────────

interface Booth {
  shop: Shop;
  k: number;
  knot: number;
  own: readonly number[];
  who: (i: number, species?: Species) => Wear;
  here: boolean;
}
const TALL = 1.36;
const listener = (pen: Pen, { shop, k, here }: Booth, wear: Wear, x: number, pose: Pose, extra: Extras = {}, mirror = false, tall = 1.16) => {
  if (!here) { // The headphones wait on a stand
    pen.limb(shop.wood, [[x, 0], [x, -1.1]], [0.05]);
    pen.box(shop.wood, x - 0.24, -0.06, 0.48, 0.08, 0.02);
    pen.at(x, -1.16, 0.22, (p) => headphones(shop, k, true)(p), 0, false, 0.08);
    return;
  }
  pen.at(x, 0, TALL, (p) => drawPerson(p, wear, pose, { ...extra, head: headphones(shop, k, pose.face === 0, tall) }), 0, mirror, 0.015);
};
/** Where the cable leaves the ear of somebody who stands or sits */
const ear = (x: number, y: number): Dot[] => [[x, y], [x + 0.14, y + 0.36], [x + 0.3, -0.3]];
const finish = (pen: Pen, shop: Shop, path: readonly Dot[], k: number, end: End) => {
  const [a, b] = [path[path.length - 4], path[path.length - 1]];
  const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
  pen.at(b[0], b[1], shop.thick * 1.12, (p) => cableEnd(p, shop, k, end), turn, false, 0.17);
};

const SCENES: readonly ((pen: Pen, booth: Booth) => void)[] = [
  // Hears everything and wants to go home
  (pen, b) => {
    const { shop, k, knot, who } = b;
    const path = knotted(knot, ear(-1.18, -1.02), [[1.2, -0.12], [1.5, -0.3], [1.46, -0.72]], [0.42, -0.98, 0.74, 0.72]);
    weave(pen, shop, [path], [k]);
    finish(pen, shop, path, k, 'snake');
    listener(pen, b, who(0, 'rabbit'), -1.22, posed('stand', { face: 0, mood: 'open', hands: [[-0.2, -0.42], [0.25, -0.84]] }), { held: [(h) => { h.limb(shop.wood, [[-0.06, 0.02], [0, -0.02], [0.06, 0.02]], [0.012]); h.box(shop.cloths[wrap(k, shop.cloths.length)], -0.13, 0.03, 0.26, 0.19, 0.03); h.flat(shop.metal, -0.02, 0.09, 0.04, 0.05); }, null] });
  },
  // The charmer looks for the plug
  (pen, b) => {
    const { shop, k, knot, who, here } = b;
    const { look } = shop;
    const path = knotted(knot, [[1.02, -0.3], [0.98, -0.52]], [[0.3, -0.34], [-0.05, -0.14], [-0.38, -0.32], [-0.34, -0.62]], [0.74, -1.24, 0.66, 0.6]);
    weave(pen, shop, [path], [k]);
    finish(pen, shop, path, k, 'plug');
    const basket = look.single ? toned(look, look.brights[0], 0.66) : near(look, 36, 0.66);
    pen.blob(basket, [[0.66, -0.4], [1.38, -0.4], [1.46, -0.16], [1.3, 0.02], [0.74, 0.02], [0.58, -0.16]]);
    for (const y of [-0.28, -0.14]) pen.line(deep(look, basket, 0.35), 0.024, [0.62, y], [1.42, y]);
    pen.box(light(look, basket, 0.2), 0.62, -0.46, 0.8, 0.1, 0.04);
    if (here) listener(pen, b, { ...who(0), hat: 'none' }, -1.1, posed('floor', { face: 1, mood: 'open', hands: [[0.24, -0.5], [0.3, -0.46]] }), { held: [null, (h) => { h.limb(shop.wood, [[-0.12, -0.07], [0.24, 0.1]], [0.022, 0.026]); h.ball(basket, 0.02, 0.0, 0.045); h.poly(shop.metal, [[0.22, 0.05], [0.34, 0.09], [0.3, 0.19], [0.2, 0.13]]); }] });
    else listener(pen, b, who(0), -1.1, posed('stand'));
  },
  // Two are knotted and share one song
  (pen, b) => {
    const { shop, k, who, own } = b;
    const lift = own[3] < 0.5 ? 0.44 : 0.36;
    const twist = (side: number): Dot[] => smoothly([[side * -1.28, -1.0], [side * -1.12, -0.56], [side * -0.86, -0.28], ...Array.from({ length: 13 }, (_, i): Dot => [side * (-0.62 + (i / 12) * 1.24), -0.92 + Math.cos((i / 12) * Math.PI * 3) * lift]), [side * 0.8, -1.5], [side * 0.44, -1.86], [side * 0.3, -1.8]], 6);
    const paths = [twist(1), twist(-1)];
    weave(pen, shop, paths, [k, k + 3]);
    finish(pen, shop, paths[0], k, 'kiss');
    finish(pen, shop, paths[1], k + 3, 'kiss');
    pen.form(shop.tongue, (c) => heartTrace(c, 0, -2.06, 0.12));
    listener(pen, b, who(0), -1.32, posed('sit', { mood: 'shut', face: 1, hip: [0, -0.34], neck: [0, -0.64], hands: [[0.12, -0.36], [0.2, -0.38]], feet: [[0.16, 0], [0.24, 0]] }));
    listener(pen, { ...b, k: k + 3 }, who(1), 1.32, posed('sit', { mood: 'shut', face: 1, hip: [0, -0.34], neck: [0, -0.64], hands: [[0.12, -0.36], [0.2, -0.38]], feet: [[0.16, 0], [0.24, 0]] }), {}, true);
    if (b.here) for (const s of [-1, 1]) pen.box(shop.wood, s * 1.34 - 0.2, -0.42, 0.4, 0.42, 0.04);
  },
  // One for a scarf
  (pen, b) => {
    const { shop, k, who, knot } = b;
    const { look, cups } = shop;
    const path = knotted(knot + 4, [[-0.86, -1.02], [-0.5, -1.0], [-0.34, -0.8]], [[1.3, -0.74], [1.62, -0.96], [1.56, -1.34]], [0.62, -1.36, 0.6, 0.54]);
    if (b.here) listener(pen, b, who(0), -0.98, posed('stand', { mood: 'shut', hands: [[0.16, -0.56], [0.4, -0.52]] }));
    weave(pen, shop, [path], [k]);
    finish(pen, shop, path, k, 'hum');
    if (b.here) for (const y of [-1.0, -0.88]) cable(pen, shop, smoothly([[-1.2, y - 0.02], [-1.0, y + 0.07], [-0.78, y]], 4), k);
    const desk = cups[wrap(k + 1, cups.length)];
    pen.box(desk, -0.72, -0.66, 2.2, 0.66, 0.05);
    pen.flat(deep(look, desk, 0.2), -0.7, -0.12, 2.16, 0.1);
    for (const x of [-0.2, 0.96]) { pen.at(x, -0.7, 1, (p) => { p.ctx.scale(1, 0.34); record(p, shop, 0, 0, 0.4, k); }); }
    for (let i = 0; i < 5; i++) pen.ball(i % 2 ? shop.metal : look.pale, 0.06 + i * 0.16, -0.38, 0.05);
    for (const x of [-0.42, 1.18]) { pen.ball(look.ink, x, -0.36, 0.17); pen.disc(shop.metal, x, -0.36, 0.08); }
  },
  // It hums by itself
  (pen, b) => {
    const { shop, k, knot, who } = b;
    const path = knotted(knot + 2, [[-1.7, -0.12], [-1.2, -0.1], [-0.8, -0.16]], [[0.76, -0.2], [1.12, -0.56], [1.06, -1.3], [1.24, -1.62]], [0, -0.96, 0.78, 0.72]);
    weave(pen, shop, [path], [k]);
    finish(pen, shop, path, k, 'hum');
    const [x, y] = path[path.length - 1];
    pen.at(x + shop.thick * 0.4, y - shop.thick * 0.5, shop.thick * 1.7, (p) => headphones(shop, k + 1, false, 1.3)(p), 0.3, false, 0.09);
    for (const [i, [nx, ny]] of [[1.62, -1.92], [1.72, -1.4], [0.72, -1.98]].entries()) note(pen, shop.cups[wrap(k + i, shop.cups.length)], nx, ny, 0.13, i + k);
    if (b.own[5] < 0.7) pen.at(1.5, 0, 1.0, (p) => drawPerson(p, { ...who(1), child: true }, posed('look', { mood: 'laugh' })), 0, true, 0.018);
  },
  // Lost in it
  (pen, b) => {
    const { shop, k, knot, who } = b;
    const path = knotted(knot + 1, [[-1.02, -1.06], [-0.9, -0.62], [-0.66, -0.3]], [[1.16, -0.18], [1.5, -0.12]], [0.32, -1.0, 0.76, 0.72]);
    listener(pen, b, who(0), -1.08, posed('cheer', { face: 1, mood: 'puff', hands: [[0.42, -1.06], [0.44, -0.6]] }));
    weave(pen, shop, [path], [k]);
    finish(pen, shop, path, k, 'plug');
  },
  // Dances
  (pen, b) => {
    const { shop, k, knot, who } = b;
    const path = knotted(knot + 5, ear(-1.14, -1.04), [[1.14, -0.12], [1.46, -0.34], [1.5, -0.84]], [0.4, -0.96, 0.74, 0.7]);
    weave(pen, shop, [path], [k]);
    finish(pen, shop, path, k, 'snake');
    listener(pen, b, who(0), -1.2, posed('wave', { mood: 'shut', face: 0, hands: [[-0.28, -0.96], [0.26, -0.5]], feet: [[-0.14, 0], [0.2, -0.1]] }));
    for (const [i, [nx, ny]] of [[-1.62, -1.7], [-0.7, -1.76]].entries()) note(pen, shop.cups[wrap(k + i, shop.cups.length)], nx, ny, 0.12, i + k);
  },
  // Sleeps on the speaker
  (pen, b) => {
    const { shop, k, knot, who } = b;
    const { look, cups } = shop;
    const box = cups[wrap(k + 2, cups.length)];
    pen.box(box, -1.64, -0.72, 1.0, 0.72, 0.06);
    pen.ball(look.ink, -1.14, -0.36, 0.28);
    pen.stroke(shop.metal, 0.03, (c) => c.arc(-1.14, -0.36, 0.2, 0, TAU));
    pen.disc(shop.metal, -1.14, -0.36, 0.09);
    const path = knotted(knot + 3, [[-1.02, -1.4], [-0.72, -1.1], [-0.5, -0.5]], [[1.2, -0.12], [1.5, -0.36], [1.42, -0.86]], [0.5, -0.98, 0.72, 0.7]);
    if (b.here) pen.at(-1.2, -0.7, TALL * 0.92, (p) => drawPerson(p, who(0), posed('floor', { mood: 'sleep', face: 1, hands: [[0.14, -0.1], [0.2, -0.12]] }), { head: headphones(shop, k, false) }), 0, false, 0.016);
    weave(pen, shop, [path], [k]);
    finish(pen, shop, path, k, 'hum');
  },
];

// scheme-mode: semantic — snakes wear the strong colours of the palette in pairs, the shop its soft ones
export const headphoneCableSnakes: PatternGenerator = {
  name: 'headphone-cable-snakes',
  displayName: 'Headphone Cable Snakes',
  description:
    'Snakes in the music shop are cables, or the other way round: one hums, a charmer looks for the plug, two are knotted and share one song, a DJ wears one as a scarf, and a rabbit hears everything and wants to go home.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cableSize = getParam(options, paramDefs, 'cableSize');
    const tangles = getParam(options, paramDefs, 'tangles');
    const listeners = getParam(options, paramDefs, 'listeners');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.2, 36);
    const [slideX, slideY, firstScene, firstSkin, firstKnot] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.02);
    const tone = toner(look);

    const pair = (a: string, b: string): readonly [string, string] => [a, distinct(a, [b, pale, ink], 80)];
    const solo = (level: number) => toned(look, brights[0], level);
    const shop: Shop = {
      look,
      skins: single
        ? [pair(solo(0.4), solo(0.84)), pair(solo(0.8), solo(0.34)), pair(solo(0.52), pale), pair(solo(0.3), solo(0.74)), pair(solo(0.7), ink)]
        : [pair(near(look, 150, 0.46), near(look, 60, 0.82)), pair(near(look, 5, 0.54), pale), pair(near(look, 46, 0.78), near(look, 280, 0.42)), pair(near(look, 280, 0.46), near(look, 330, 0.78)), pair(near(look, 200, 0.5), near(look, 46, 0.84)), pair(near(look, 330, 0.62), near(look, 5, 0.42)), pair(near(look, 100, 0.62), near(look, 200, 0.36))],
      cups: single ? [0.36, 0.78, 0.56].map(solo) : [near(look, 5, 0.54), near(look, 210, 0.48), near(look, 44, 0.76), near(look, 150, 0.44), near(look, 320, 0.54)],
      cloths: single ? [0.7, 0.44, 0.86].map(solo) : [near(look, 25, 0.62), near(look, 210, 0.56), near(look, 330, 0.66), near(look, 150, 0.52), near(look, 48, 0.78), near(look, 270, 0.56)],
      wall: single ? solo(night ? 0.18 : 0.92) : night ? tone(250, 0.8, 0.22) : lerpColor(tone(195, 0.84, 0.3), pale, 0.45),
      floor: single ? solo(night ? 0.3 : 0.76) : night ? tone(330, 0.7, 0.34) : lerpColor(tone(20, 0.8, 0.4), pale, 0.2),
      metal: single ? solo(0.86) : lerpColor(near(look, 46, 0.8), pale, 0.35),
      wood: single ? solo(0.26) : near(look, 22, 0.4),
      tongue: single ? solo(night ? 0.9 : 0.24) : near(look, 355, 0.52),
      thick: 0.088 * cableSize,
    };
    const { wall, floor: ground, cups } = shop;

    const [wide, high] = [3.72, 2.58];
    const [offX, offY] = [(slideX - 0.5) * wide, (slideY - 0.5) * high + 0.9];
    pen.flat(wall, -halfX, -halfY, halfX * 2, halfY * 2);
    for (let row = Math.floor((-halfY - offY) / high); row <= Math.ceil((halfY - offY + 2.4) / high); row++) {
      const base = offY + row * high;
      if (base + 0.5 < -halfY || base - high > halfY) continue;
      const shift = offX + wrap(row, 2) * wide * 0.5;
      const [c0, c1] = span(halfX, shift, wide);
      // Wall with sound waves, floor with a runner
      const band = night ? light(look, wall, 0.1) : deep(look, wall, 0.07);
      const [b0, b1] = span(halfX, shift, 0.26);
      if (unit > 20) for (let i = b0; i <= b1; i++) {
        const h = 0.18 + 0.72 * Math.abs(Math.sin(i * 0.55 + row) * Math.cos(i * 0.21 + row * 2));
        pen.box(band, shift + i * 0.26, base - 1.16 - h, 0.15, h * 2, 0.07, 0);
      }
      pen.flat(ground, -halfX, base - 0.16, halfX * 2, 0.56);
      pen.flat(deep(look, ground, 0.24), -halfX, base + 0.3, halfX * 2, 0.12);
      pen.line(ink, 0.02, [-halfX, base - 0.16], [halfX, base - 0.16]);
      for (let col = c0; col <= c1; col++) {
        const x = shift + col * wide;
        if (x < -halfX - 2.4 || x > halfX + 2.4) continue;
        const own = rolls(cellAt(col, row), 8);
        const serial = col + row * 3;
        const kind = wrap(serial * 3 + Math.floor(firstScene * SCENES.length), SCENES.length);
        const k = wrap(serial * 5 + Math.floor(firstSkin * 40), 280);
        const who = (i: number, species?: Species): Wear => {
          const roll = wearAt(col * 7 + i, row);
          const w = { ...wearOf(look, roll, wall, shop.cloths), hat: 'none' as const };
          const [a, b] = rolls(roll, 2);
          const all: readonly Species[] = ['cat', 'bear', 'fox', 'dog', 'pig', 'sheep', 'mouse', 'badger', 'frog'];
          if (species) return dressBeast(look, w, coatOf(look, species, b));
          return a < 0.5 ? dressBeast(look, w, coatOf(look, all[Math.floor(b * all.length)], a * 2)) : w;
        };
        const knot = own[1] < tangles ? serial + Math.floor(firstKnot * 8) : own[2] < 0.5 ? 7 : 6;
        pen.at(x, base + 0.1, 1, (p) => SCENES[kind](p, { shop, k, knot, own, who, here: own[4] < listeners }), 0, own[6] < 0.35);
        // Records between two of them
        const rx = x + wide / 2;
        if (own[7] < 0.62) record(pen, shop, rx, base - 1.86, 0.24, k + 1);
        else for (const [i, d] of [-0.16, 0.14].entries()) note(pen, cups[wrap(k + i, cups.length)], rx + d, base - 1.86 + i * 0.16, 0.13, i + k);
      }
    }
    ctx.restore();
  },
};
