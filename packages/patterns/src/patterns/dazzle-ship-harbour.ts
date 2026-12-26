import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shipSize', label: 'Ship Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dazzle', label: 'Dazzle', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'harbour', label: 'Harbour', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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

// ── Dazzle paint. It lies on the whole row, not on one ship, so stripes run on into the next hull. ─────────

interface Zone {
  /** Left and right border, each with its slant */
  left: Dot;
  right: Dot;
  kind: number;
  angle: number;
  wide: number;
  tones: readonly [string, string];
  flip: boolean;
}

const CEILING = -1.7;
const FLOOR = 0.12;
/** x of a slanted border at a height */
const borderAt = ([x, slant]: Dot, y: number) => x + slant * (y - FLOOR);

function paintZone(pen: Pen, zone: Zone, swap: boolean) {
  const { ctx } = pen;
  const { left, right, kind, angle, wide, tones, flip } = zone;
  const [a, b] = swap ? [tones[1], tones[0]] : tones;
  const corners: Dot[] = [[borderAt(left, CEILING), CEILING], [borderAt(right, CEILING) + 0.004, CEILING], [borderAt(right, FLOOR) + 0.004, FLOOR], [borderAt(left, FLOOR), FLOOR]];
  const trace = (c: Ctx) => {
    for (const corner of corners) c.lineTo(...corner);
    c.closePath();
  };
  const [x0, x1] = [Math.min(...corners.map(([x]) => x)), Math.max(...corners.map(([x]) => x))];
  const [cx, cy] = [(x0 + x1) / 2, -0.4];
  const reach = Math.hypot(x1 - x0, FLOOR - CEILING) * 0.75;
  pen.form(a, trace, 0);
  pen.clip(trace, () => {
    ctx.fillStyle = b;
    ctx.beginPath();
    const bar = (points: readonly Dot[]) => {
      points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point)));
      ctx.closePath();
    };
    if (kind === 0 || kind === 1 || kind === 5) {
      // Stripes, straight or getting wider
      const turn = kind === 1 ? (flip ? 0.16 : -0.16) : flip ? angle : Math.PI - angle;
      const [ux, uy] = [Math.cos(turn), Math.sin(turn)];
      let at = -reach;
      for (let i = 0; at < reach && i < 60; i++) {
        const w = kind === 5 ? wide * (0.35 + (i % 9) * 0.24) : wide;
        const point = (along: number, off: number): Dot => [cx + ux * along - uy * off, cy + uy * along + ux * off];
        bar([point(-reach, at), point(reach, at), point(reach, at + w), point(-reach, at + w)]);
        at += w * 2;
      }
    } else if (kind === 2) {
      // Zigzag
      const step = wide * 1.9;
      for (let y = CEILING - step * 2; y < FLOOR + step; y += wide * 2.1) {
        const top: Dot[] = [];
        for (let i = 0; i * step + x0 <= x1 + step; i++) top.push([x0 + i * step, y + (i % 2 === (flip ? 1 : 0) ? 0 : step * 0.95)]);
        bar([...top, ...top.map(([x, up]): Dot => [x, up + wide * 1.05]).reverse()]);
      }
    } else if (kind === 3) {
      // Rays from a point that is not there
      const [px, py] = [flip ? x0 - 0.1 : x1 + 0.1, FLOOR + 0.12];
      const rays = 11;
      for (let i = 0; i < rays; i++) {
        const [from, to] = [(i / rays) * 1.7 + 0.02, ((i + 0.5) / rays) * 1.7 + 0.02];
        const side = flip ? 1 : -1;
        bar([[px, py], [px + side * Math.cos(from) * 3, py - Math.sin(from) * 3], [px + side * Math.cos(to) * 3, py - Math.sin(to) * 3]]);
      }
    } else if (kind === 4) {
      // Arcs that look like a bow wave
      const [px, py] = [flip ? x0 : x1, FLOOR];
      for (let r = 2.4; r > wide; r -= wide * 2) {
        ctx.moveTo(px + r, py);
        ctx.arc(px, py, r, 0, TAU);
        ctx.moveTo(px + r - wide, py);
        ctx.arc(px, py, r - wide, 0, TAU, true);
      }
    } else if (kind === 6) {
      // Slanted chequers
      const step = wide * 1.5;
      for (let j = 0; CEILING + j * step < FLOOR; j++) for (let i = -8; x0 + i * step < x1 + step; i++) if ((i + j) % 2 === 0) {
        const [x, y] = [x0 + i * step + j * step * 0.45 * (flip ? 1 : -1), CEILING + j * step];
        const lean = step * 0.45 * (flip ? 1 : -1);
        bar([[x, y], [x + step, y], [x + step + lean, y + step], [x + lean, y + step]]);
      }
    } else {
      // A bow that is only paint
      const s = flip ? 1 : -1;
      const x = (x0 + x1) / 2 - s * 0.1;
      bar([[x - s * 0.1, FLOOR], [x + s * 0.1, -0.16], [x + s * 0.3, -0.62], [x - s * 2, -0.62], [x - s * 2, FLOOR]]);
      bar([[x + s * 0.4, CEILING], [x + s * 0.5, CEILING], [x + s * 0.2, FLOOR], [x + s * 0.06, FLOOR]]);
      bar([[x + s * 0.62, CEILING], [x + s * 0.7, CEILING], [x + s * 0.46, FLOOR], [x + s * 0.34, FLOOR]]);
    }
    ctx.fill();
  });
}

// ── Ships. The water line is y = 0 and the real bow is on the right. ─────────

interface Yard {
  look: Look;
  line: string;
  red: string;
  steel: string;
  wood: string;
  gold: string;
  glass: string;
  colors: readonly string[];
  wear: (k: number) => Wear;
}
/** Top of a funnel and the size of its smoke */
type Puff = readonly [number, number, number];
interface Ship {
  /** Half of its length */
  half: number;
  /** Everything that gets painted. All parts go round clockwise. */
  shape: (c: Ctx) => void;
  puffs?: readonly Puff[];
  behind?: (pen: Pen, yard: Yard) => void;
  detail: (pen: Pen, yard: Yard) => void;
}

const part = (c: Ctx, points: readonly Dot[]) => {
  points.forEach((point, i) => (i ? c.lineTo(...point) : c.moveTo(...point)));
  c.closePath();
};
const windows = (pen: Pen, yard: Yard, y: number, xs: readonly number[], round: boolean, r = 0.028) => {
  for (const x of xs) {
    if (round) {
      pen.ball(yard.look.pale, x, y, r * 1.5, undefined, 0, 0.01);
      pen.disc(yard.glass, x, y, r);
    } else {
      pen.box(yard.look.pale, x - r * 1.5, y - r * 1.5, r * 3, r * 3, 0.008, 0.01);
      pen.box(yard.glass, x - r, y - r, r * 2, r * 2, 0.004, 0);
    }
  }
};
const spread = (from: number, to: number, count: number) => Array.from({ length: count }, (_, i) => mix(from, to, count > 1 ? i / (count - 1) : 0));
const mast = (pen: Pen, yard: Yard, x: number, foot: number, top: number, wide = 0.026) => {
  pen.line(yard.line, wide + 0.018, [x, foot], [x, top]);
  pen.line(yard.wood, wide, [x, foot], [x, top]);
};
/** Smoke is drawn with the row above it, so that it never hides a small boat */
const smoke = (pen: Pen, cloud: string, [x, y, size]: Puff) => {
  pen.form(cloud, (c) => {
    for (const [dx, dy, r] of [[-0.52, -0.15, 0.05], [-0.41, -0.17, 0.085], [-0.26, -0.12, 0.09], [-0.12, -0.08, 0.07], [-0.02, -0.01, 0.045]]) {
      c.moveTo(x + (dx + r) * size, y + dy * size);
      c.ellipse(x + dx * size, y + dy * size, r * size, r * size * 0.8, 0, 0, TAU);
    }
  }, 0);
};
const railing = (pen: Pen, color: string, from: Dot, to: Dot, count: number) => {
  pen.line(color, 0.012, [from[0], from[1] - 0.075], [to[0], to[1] - 0.075]);
  for (let i = 0; i <= count; i++) {
    const [x, y] = between(from, to, i / count);
    pen.line(color, 0.01, [x, y], [x, y - 0.075]);
  }
};
const pennants = (pen: Pen, yard: Yard, from: Dot, to: Dot, count: number) => {
  pen.curve(yard.line, 0.01, [from, [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2 + 0.05], to]);
  for (let i = 0; i < count; i++) {
    const [x, y] = between(from, to, (i + 0.5) / count);
    const drop = Math.sin(((i + 0.5) / count) * Math.PI) * 0.05;
    pen.facet(yard.colors[i % yard.colors.length], [x - 0.03, y + drop], [x + 0.03, y + drop], [x, y + drop + 0.075]);
  }
};

const SHIPS: readonly Ship[] = [
  { // A liner with three funnels
    half: 1.34,
    puffs: [[-0.52, -1.2, 0.9], [-0.08, -1.2, 0.9], [0.36, -1.2, 0.9]],
    shape: (c) => {
      part(c, [[-1.22, -0.44], [1.34, -0.52], [1.2, 0.08], [-1.1, 0.08], [-1.24, -0.12]]);
      part(c, [[-0.92, -0.62], [0.82, -0.62], [0.9, -0.42], [-0.98, -0.42]]);
      part(c, [[-0.66, -0.76], [0.6, -0.76], [0.66, -0.6], [-0.7, -0.6]]);
      for (const x of [-0.52, -0.08, 0.36]) part(c, [[x - 0.06, -1.16], [x + 0.14, -1.16], [x + 0.2, -0.74], [x, -0.74]]);
    },
    behind: (pen, yard) => {
      mast(pen, yard, -0.98, -0.4, -1.1);
      mast(pen, yard, 0.94, -0.4, -1.16);
      pennants(pen, yard, [-0.98, -1.08], [-0.6, -1.18], 5);
      pennants(pen, yard, [0.94, -1.14], [0.52, -1.18], 5);
    },
    detail: (pen, yard) => {
      for (const x of [-0.52, -0.08, 0.36]) pen.box(yard.line, x - 0.068, -1.19, 0.214, 0.06, 0.01, 0);
      windows(pen, yard, -0.52, spread(-0.8, 0.7, 11), false, 0.022);
      windows(pen, yard, -0.68, spread(-0.54, 0.5, 8), false, 0.02);
      windows(pen, yard, -0.28, spread(-1.0, 1.0, 14), true, 0.018);
      railing(pen, yard.line, [0.92, -0.5], [1.3, -0.52], 5);
      railing(pen, yard.line, [-1.2, -0.45], [-0.98, -0.45], 3);
    },
  },
  { // A tug with tyres
    half: 0.84,
    puffs: [[-0.34, -1.04, 1.3]],
    shape: (c) => {
      part(c, [[-0.8, -0.3], [0.1, -0.32], [0.5, -0.46], [0.84, -0.56], [0.74, 0.08], [-0.7, 0.08], [-0.82, -0.12]]);
      part(c, [[-0.2, -0.62], [0.36, -0.62], [0.4, -0.34], [-0.2, -0.3]]);
      part(c, [[0.02, -0.92], [0.4, -0.92], [0.44, -0.6], [0, -0.6]]);
      part(c, [[-0.46, -1.0], [-0.2, -1.0], [-0.14, -0.3], [-0.52, -0.3]]);
    },
    behind: (pen, yard) => {
      mast(pen, yard, 0.2, -0.9, -1.24);
      pen.ball(yard.red, 0.2, -1.26, 0.035);
    },
    detail: (pen, yard) => {
      pen.box(yard.line, -0.475, -1.03, 0.29, 0.07, 0.01, 0);
      windows(pen, yard, -0.77, [0.1, 0.22, 0.34], false, 0.036);
      windows(pen, yard, -0.48, [-0.08, 0.08, 0.24], true, 0.026);
      pen.box(yard.line, -0.02, -0.95, 0.48, 0.045, 0.01, 0);
      for (const x of [-0.6, -0.36, -0.12, 0.12, 0.36, 0.6]) {
        const y = -0.12 - Math.max(0, x) * 0.24;
        pen.line(yard.line, 0.014, [x, y - 0.14], [x, y]);
        pen.arc(yard.look.pale, 0.082, x, y, 0.055, 0, TAU);
        pen.arc(yard.line, 0.055, x, y, 0.055, 0, TAU);
        pen.arc(lerpColor(yard.line, yard.look.pale, 0.35), 0.014, x, y, 0.062, 3.4, 4.6);
      }
      railing(pen, yard.line, [-0.78, -0.31], [-0.54, -0.31], 3);
    },
  },
  { // A trawler with nets
    half: 1.0,
    shape: (c) => {
      part(c, [[-0.94, -0.42], [-0.4, -0.3], [0.3, -0.34], [1.02, -0.62], [0.86, 0.08], [-0.82, 0.08], [-0.98, -0.14]]);
      part(c, [[-0.6, -0.66], [-0.08, -0.66], [-0.04, -0.28], [-0.62, -0.28]]);
      part(c, [[-0.5, -0.94], [-0.12, -0.94], [-0.06, -0.62], [-0.54, -0.62]]);
    },
    behind: (pen, yard) => {
      mast(pen, yard, 0.34, -0.3, -1.26, 0.034);
      mast(pen, yard, -0.86, -0.36, -1.02, 0.034);
      pen.line(yard.line, 0.014, [0.34, -1.22], [0.98, -0.6]);
      pen.line(yard.line, 0.014, [0.34, -1.22], [-0.3, -0.94]);
      pen.line(yard.line, 0.04, [0.34, -0.5], [0.78, -1.04]);
      pen.line(yard.wood, 0.024, [0.34, -0.5], [0.78, -1.04]);
      // The net hangs out to dry
      const net: readonly Dot[] = [[0.36, -1.14], [0.76, -1.02], [0.7, -0.62], [0.5, -0.4], [0.38, -0.42]];
      pen.form(withAlpha(yard.gold, 0.35), (c) => part(c, net), 0.012);
      pen.clip((c) => part(c, net), () => {
        for (let i = 0; i < 12; i++) {
          pen.line(yard.line, 0.008, [0.1 + i * 0.07, -1.2], [0.5 + i * 0.07, -0.4]);
          pen.line(yard.line, 0.008, [0.9 - i * 0.07, -1.2], [0.5 - i * 0.07, -0.4]);
        }
      });
      for (const [x, y] of [[0.42, -0.46], [0.54, -0.44], [0.66, -0.56]]) pen.ball(yard.red, x, y, 0.04);
    },
    detail: (pen, yard) => {
      pen.box(yard.line, -0.56, -0.97, 0.5, 0.045, 0.01, 0);
      windows(pen, yard, -0.79, [-0.4, -0.27, -0.14], false, 0.034);
      windows(pen, yard, -0.47, [-0.46, -0.3, -0.14], true, 0.026);
      pen.arc(yard.red, 0.034, 0.08, -0.46, 0.06, 0, TAU);
      for (const x of [0.16, 0.3]) pen.box(yard.wood, x, -0.44, 0.12, 0.1, 0.01, 0.012);
      railing(pen, yard.line, [0.42, -0.4], [0.98, -0.61], 6);
    },
  },
  { // A car ferry, high and square
    half: 1.26,
    puffs: [[-0.62, -1.18, 1.1]],
    shape: (c) => {
      part(c, [[-1.24, -0.56], [0.98, -0.56], [1.26, -0.44], [1.14, 0.08], [-1.18, 0.08]]);
      part(c, [[-1.06, -0.8], [0.76, -0.8], [0.88, -0.54], [-1.1, -0.54]]);
      part(c, [[0.36, -1.0], [0.72, -1.0], [0.8, -0.78], [0.34, -0.78]]);
      part(c, [[-0.8, -1.14], [-0.44, -1.14], [-0.36, -0.78], [-0.8, -0.78]]);
    },
    behind: (pen, yard) => {
      mast(pen, yard, 0.5, -0.96, -1.28);
      pennants(pen, yard, [0.5, -1.26], [-0.4, -1.12], 8);
    },
    detail: (pen, yard) => {
      pen.box(yard.line, -0.82, -1.17, 0.4, 0.06, 0.01, 0);
      windows(pen, yard, -0.68, spread(-0.96, 0.66, 12), false, 0.026);
      windows(pen, yard, -0.9, [0.46, 0.57, 0.68], false, 0.028);
      // Cars look out of the side
      for (const [x, k] of [[-0.76, 0], [-0.26, 1], [0.24, 2]] as const) {
        pen.box(yard.line, x - 0.19, -0.4, 0.38, 0.23, 0.02, 0.012);
        pen.blob(yard.colors[k % yard.colors.length], [[x - 0.15, -0.19], [x - 0.15, -0.26], [x - 0.07, -0.33], [x + 0.06, -0.33], [x + 0.14, -0.26], [x + 0.15, -0.19]], 0.008);
        pen.box(yard.glass, x - 0.05, -0.31, 0.1, 0.05, 0.01, 0);
        for (const d of [-0.08, 0.08]) pen.disc(yard.look.pale, x + d, -0.2, 0.024);
      }
      for (const x of [-0.94, 0.84]) {
        pen.ball(yard.red, x, -0.86, 0.09, 0.035);
      }
    },
  },
  { // A schooner; even the sails are painted
    half: 1.12,
    shape: (c) => {
      part(c, [[-1.02, -0.3], [-0.2, -0.22], [0.5, -0.24], [1.12, -0.42], [0.84, 0.08], [-0.76, 0.08]]);
      part(c, [[-0.5, -1.36], [-0.34, -1.4], [-0.32, -0.36], [-0.94, -0.42]]);
      part(c, [[0.1, -1.42], [0.24, -1.46], [0.26, -0.34], [-0.26, -0.4]]);
      part(c, [[0.34, -1.4], [1.16, -0.5], [0.42, -0.36]]);
    },
    behind: (pen, yard) => {
      mast(pen, yard, -0.29, -0.2, -1.5, 0.03);
      mast(pen, yard, 0.29, -0.2, -1.56, 0.03);
      pen.line(yard.line, 0.05, [0.94, -0.34], [1.36, -0.56]);
      pen.line(yard.wood, 0.03, [0.94, -0.34], [1.36, -0.56]);
      for (const x of [-0.29, 0.29]) pen.poly(yard.red, [[x, -1.5], [x - 0.2, -1.46], [x, -1.41]], 0.01);
    },
    detail: (pen, yard) => {
      pen.line(yard.line, 0.022, [-0.96, -0.4], [-0.3, -0.35]);
      pen.line(yard.line, 0.022, [-0.28, -0.38], [0.28, -0.33]);
      windows(pen, yard, -0.1, spread(-0.6, 0.6, 6), true, 0.02);
    },
  },
  { // A paddle steamer
    half: 1.18,
    puffs: [[0.05, -1.34, 1.1]],
    shape: (c) => {
      part(c, [[-1.16, -0.34], [1.18, -0.4], [1.0, 0.08], [-1.02, 0.08]]);
      part(c, [[-0.86, -0.6], [0.78, -0.6], [0.82, -0.36], [-0.88, -0.36]]);
      part(c, [[0.36, -0.82], [0.68, -0.82], [0.7, -0.58], [0.34, -0.58]]);
      part(c, [[-0.02, -1.3], [0.12, -1.3], [0.14, -0.58], [-0.04, -0.58]]);
      c.moveTo(0.02, -0.16);
      c.arc(-0.36, -0.16, 0.38, 0, TAU);
    },
    behind: (pen, yard) => {
      mast(pen, yard, 0.92, -0.36, -1.02);
      pennants(pen, yard, [0.92, -1.0], [0.12, -1.24], 7);
    },
    detail: (pen, yard) => {
      pen.box(yard.line, -0.045, -1.35, 0.19, 0.07, 0.01, 0);
      pen.arc(yard.line, 0.03, -0.36, -0.16, 0.37, Math.PI, TAU);
      pen.arc(yard.look.pale, 0.03, -0.36, -0.16, 0.1, 0, TAU);
      for (let i = 0; i < 9; i++) pen.line(yard.red, 0.034, polar(0.13, Math.PI + (i / 8) * Math.PI, -0.36, -0.16), polar(0.29, Math.PI + (i / 8) * Math.PI, -0.36, -0.16));
      windows(pen, yard, -0.48, spread(0.16, 0.7, 5), false, 0.028);
      windows(pen, yard, -0.7, [0.44, 0.58], false, 0.03);
      railing(pen, yard.line, [-0.86, -0.6], [-0.06, -0.6], 9);
    },
  },
  { // A freighter with its cranes
    half: 1.3,
    puffs: [[-0.32, -1.2, 1]],
    shape: (c) => {
      part(c, [[-1.24, -0.5], [-0.72, -0.5], [-0.66, -0.34], [0.76, -0.34], [0.86, -0.52], [1.3, -0.58], [1.14, 0.08], [-1.12, 0.08], [-1.28, -0.16]]);
      part(c, [[-0.2, -0.72], [0.26, -0.72], [0.3, -0.32], [-0.22, -0.32]]);
      part(c, [[-0.1, -0.9], [0.26, -0.9], [0.28, -0.7], [-0.12, -0.7]]);
      part(c, [[-0.4, -1.16], [-0.2, -1.16], [-0.18, -0.32], [-0.42, -0.32]]);
    },
    behind: (pen, yard) => {
      for (const x of [-0.82, 0.72]) {
        mast(pen, yard, x, -0.4, -1.18, 0.036);
        for (const s of [-1, 1]) {
          pen.line(yard.line, 0.036, [x, -0.56], [x + s * 0.34, -0.96]);
          pen.line(yard.gold, 0.02, [x, -0.56], [x + s * 0.34, -0.96]);
          pen.line(yard.line, 0.01, [x, -1.14], [x + s * 0.34, -0.96]);
        }
      }
      // A cow goes on board
      pen.line(yard.line, 0.01, [0.38, -0.96], [0.38, -0.78]);
      pen.box(yard.wood, 0.28, -0.76, 0.2, 0.18, 0.01);
      pen.line(yard.line, 0.01, [0.29, -0.67], [0.47, -0.67]);
    },
    detail: (pen, yard) => {
      pen.box(yard.line, -0.42, -1.19, 0.24, 0.07, 0.01, 0);
      windows(pen, yard, -0.8, [-0.02, 0.09, 0.2], false, 0.028);
      windows(pen, yard, -0.54, [-0.1, 0.04, 0.18], false, 0.026);
      windows(pen, yard, -0.2, spread(-1.0, 0.96, 9), true, 0.02);
      for (const [x, w, k] of [[-0.62, 0.2, 0], [0.4, 0.17, 1], [0.58, 0.14, 2]] as const) pen.box(yard.colors[k % yard.colors.length], x, -0.46, w, 0.13, 0.008);
      railing(pen, yard.line, [0.9, -0.53], [1.28, -0.58], 5);
    },
  },
  { // A house boat with its washing
    half: 0.98,
    puffs: [[-0.5, -1.14, 0.7]],
    shape: (c) => {
      part(c, [[-0.98, -0.24], [0.98, -0.28], [0.86, 0.08], [-0.88, 0.08]]);
      part(c, [[-0.7, -0.7], [0.42, -0.7], [0.42, -0.22], [-0.7, -0.22]]);
      part(c, [[-0.8, -0.72], [-0.14, -1.0], [0.52, -0.72], [0.5, -0.66], [-0.78, -0.66]]);
    },
    behind: (pen, yard) => {
      mast(pen, yard, 0.86, -0.24, -0.92);
      pen.curve(yard.line, 0.012, [[0.86, -0.88], [0.62, -0.78], [0.42, -0.8]]);
      pen.box(yard.red, -0.56, -1.12, 0.12, 0.28, 0.01);
      for (const [x, w, k] of [[0.5, 0.1, 0], [0.63, 0.1, 1], [0.76, 0.08, 2]] as const) pen.box(yard.colors[k % yard.colors.length], x, -0.8 + k * 0.004, w, 0.15 + (k % 2) * 0.05, 0.006, 0.01);
    },
    detail: (pen, yard) => {
      windows(pen, yard, -0.47, [-0.5, -0.06], false, 0.062);
      for (const x of [-0.5, -0.06]) {
        pen.box(yard.wood, x - 0.11, -0.37, 0.22, 0.06, 0.01);
        for (const d of [-0.07, 0, 0.07]) pen.ball(yard.colors[(d > 0 ? 1 : 0) % yard.colors.length], x + d, -0.4, 0.034, undefined, 0, 0.008);
      }
      pen.box(yard.red, 0.16, -0.54, 0.17, 0.32, 0.02);
      pen.disc(yard.gold, 0.3, -0.38, 0.015);
    },
  },
];

// ── Small things in the water ─────────

/** A gull that has been painted too. It stands on y = 0 or flies. */
function gull(pen: Pen, { look, line }: Yard, flies: boolean, stripe: string) {
  const beak = near(look, 40, 0.68);
  const striped = (points: readonly Dot[], slant: number) => {
    pen.blob(look.pale, points);
    pen.clip((c) => traceSmooth(c, points), () => {
      for (let i = -10; i < 11; i++) pen.line(stripe, 0.055, [i * 0.13, -1], [i * 0.13 + slant, 1]);
    });
  };
  if (!flies) for (const x of [-0.06, 0.08]) pen.line(beak, 0.035, [x, -0.2], [x + 0.02, 0]);
  if (flies) striped([[-0.04, -0.4], [-0.26, -0.86], [-0.62, -1.06], [-0.42, -0.6], [0.14, -0.34]], 0.5);
  striped([[-0.68, -0.34], [-0.3, -0.5], [0.1, -0.56], [0.34, -0.5], [0.36, -0.3], [0.1, -0.16], [-0.26, -0.18]], 0.3);
  if (flies) striped([[0.02, -0.42], [0.1, -0.9], [0.5, -1.14], [0.38, -0.66], [0.22, -0.4]], -0.5);
  const [hx, hy] = flies ? [0.44, -0.5] : [0.32, -0.7];
  pen.limb(look.pale, [[0.2, -0.42], [hx, hy]], [0.16, 0.14]);
  pen.facet(beak, [hx + 0.1, hy - 0.06], [hx + 0.34, hy + 0.03], [hx + 0.08, hy + 0.08]);
  pen.disc(line, hx + 0.03, hy - 0.03, 0.034);
}

const wave = (pen: Pen, color: string, x: number, y: number, w: number) => pen.curve(color, 0.022, [[x - w, y], [x - w * 0.5, y - 0.022], [x, y], [x + w * 0.5, y - 0.022], [x + w, y]]);

const FLOATS: readonly ((pen: Pen, yard: Yard) => void)[] = [
  // The pilot has given up
  (pen, yard) => {
    const { look, line, red, gold } = yard;
    pen.line(line, 0.04, [-0.44, -0.16], [-0.44, -0.62]);
    pen.poly(gold, [[-0.43, -0.62], [-0.14, -0.55], [-0.43, -0.46]], 0.012);
    pen.poly(line, [[-0.43, -0.62], [-0.33, -0.596], [-0.33, -0.49], [-0.43, -0.46]], 0);
    const wear = { ...yard.wear(0), hat: 'cap' as const, hatColor: gold, top: lerpColor(near(look, 220, 0.34), line, 0.2), legs: 'trousers' as const, sleeve: 0.95, cloth: 0 };
    pen.at(0, -0.1, 0.62, (p) => {
      drawPerson(p, wear, { hip: [0, -0.1], neck: [0.02, -0.4], hands: [[-0.1, -0.44], [0.13, -0.44]], feet: [[-0.1, 0.14], [0.12, 0.14]], face: 0, nod: 0.1, mood: 'sleep', arms: [-1, 1] });
      for (const s of [-1, 1]) p.ball(wear.skin, 0.03 + s * 0.09, -0.47, 0.035);
    });
    pen.form(gold, (c) => part(c, [[-0.66, -0.2], [0.7, -0.24], [0.52, 0.08], [-0.54, 0.08]]));
    pen.line(look.pale, 0.03, [-0.6, -0.1], [0.62, -0.13]);
    // His chart floats away
    pen.at(0.94, 0.04, 1, (p) => {
      p.poly(look.pale, [[-0.16, -0.06], [-0.04, -0.09], [0.06, -0.05], [0.18, -0.09], [0.18, 0.02], [0.06, 0.06], [-0.04, 0.02], [-0.16, 0.05]], 0.01);
      p.curve(red, 0.012, [[-0.12, -0.02], [0, -0.04], [0.04, 0.02], [0.13, -0.05]]);
    }, 0.1);
  },
  // A painter on a raft, in the same stripes
  (pen, yard) => {
    const { look, line, wood, colors } = yard;
    pen.box(wood, -0.56, -0.06, 1.12, 0.12, 0.02);
    for (const x of [-0.4, 0, 0.4]) pen.ball(lerpColor(wood, look.pale, 0.3), x, 0.05, 0.06);
    for (const [x, k] of [[-0.42, 0], [-0.26, 1]] as const) {
      pen.box(look.pale, x - 0.065, -0.19, 0.13, 0.13, 0.01);
      pen.ball(k ? line : colors[0], x, -0.19, 0.065, 0.022, 0, 0.01);
    }
    const wear = { ...yard.wear(1), hat: 'none' as const, top: look.pale, trim: line, low: look.pale, cloth: 1, legs: 'trousers' as const, sleeve: 0.95 };
    pen.at(0.14, -0.06, 0.66, (p) => {
      drawPerson(p, wear, { hip: [0, -0.45], neck: [0.02, -0.77], hands: [[-0.2, -0.56], [0.28, -0.96]], feet: [[-0.1, 0], [0.1, 0]], mood: 'laugh' }, {
        held: [null, (q) => {
          q.line(line, 0.034, [0, 0.06], [0.04, -0.12]);
          q.line(wood, 0.018, [0, 0.06], [0.04, -0.12]);
          q.box(line, 0, -0.24, 0.1, 0.11, 0.01, 0);
        }],
        head: (h) => h.blob(line, [[-1.1, -0.5], [-0.7, -1.2], [0.4, -1.3], [1.2, -0.8], [0.6, -0.5]]),
      });
      // The coat got zigzags from him
      for (const y of [-0.66, -0.55, -0.44]) p.line(line, 0.026, [-0.07, y], [-0.035, y + 0.04], [0, y], [0.035, y + 0.04], [0.07, y]);
      for (const s of [-1, 1]) for (const y of [-0.34, -0.2, -0.08]) p.line(line, 0.026, [s * 0.05 - 0.035 + s * 0.02, y], [s * 0.05 + 0.035 + s * 0.02, y + 0.03]);
    });
  },
  // A buoy, a bell and a gull
  (pen, yard) => {
    const { look, line, red, gold } = yard;
    for (const s of [-1, 1]) pen.line(line, 0.034, [s * 0.16, -0.14], [s * 0.05, -0.62]);
    pen.ball(gold, 0, -0.42, 0.075, 0.085);
    pen.line(line, 0.03, [-0.1, -0.36], [0.1, -0.36]);
    pen.box(red, -0.1, -0.7, 0.2, 0.1, 0.02);
    const drum = (c: Ctx) => part(c, [[-0.26, -0.18], [0.26, -0.18], [0.2, 0.08], [-0.2, 0.08]]);
    pen.form(look.pale, drum);
    pen.clip(drum, () => {
      for (let i = -3; i < 5; i++) pen.facet(red, [i * 0.18, -0.2], [i * 0.18 + 0.09, -0.2], [i * 0.18 - 0.05, 0.1], [i * 0.18 - 0.14, 0.1]);
    });
    pen.at(0, -0.7, 0.32, (p) => gull(p, yard, false, line), 0, false, 0.03);
  },
  // Two in a rowing boat, one in each direction
  (pen, yard) => {
    const { look, line, red, colors, wood } = yard;
    for (const s of [-1, 1]) {
      const wear = yard.wear(s + 3);
      pen.at(s * 0.24, -0.08, 0.6, (p) => drawPerson(p, { ...wear, hat: s < 0 ? 'straw' : 'bobble', hatColor: s < 0 ? yard.gold : red }, { hip: [0, -0.08], neck: [-0.06, -0.38], hands: [[0.18, -0.24], [0.22, -0.2]], feet: [[0.2, 0.06], [0.24, 0.06]], legs: [-1, -1], mood: s < 0 ? 'open' : 'puff' }), 0, s < 0);
    }
    const boat = (c: Ctx) => part(c, [[-0.7, -0.22], [0.7, -0.22], [0.5, 0.08], [-0.5, 0.08]]);
    pen.form(look.pale, boat);
    pen.clip(boat, () => {
      for (let i = -5; i < 7; i++) pen.facet(i % 2 ? colors[0] : line, [i * 0.17, -0.24], [i * 0.17 + 0.085, -0.24], [i * 0.17 + 0.2, 0.1], [i * 0.17 + 0.115, 0.1]);
    });
    for (const s of [-1, 1]) {
      pen.line(line, 0.036, [s * 0.36, -0.24], [s * 0.72, 0.1]);
      pen.line(wood, 0.02, [s * 0.36, -0.24], [s * 0.72, 0.1]);
    }
  },
  // A seal who has seen the paint pots
  (pen, yard) => {
    const { look, line } = yard;
    const fur = lerpColor(look.ink, look.pale, 0.5);
    const body: readonly Dot[] = [[-0.2, 0.08], [-0.18, -0.18], [-0.14, -0.38], [0, -0.5], [0.16, -0.42], [0.2, -0.24], [0.2, 0.08]];
    pen.blob(fur, body);
    pen.clip((c) => traceSmooth(c, body), () => {
      for (const y of [-0.22, -0.1, 0.02]) pen.line(look.pale, 0.05, [-0.3, y + 0.05], [0.3, y - 0.05]);
    });
    pen.ball(lerpColor(fur, look.pale, 0.5), 0.09, -0.33, 0.1, 0.07, 0, 0.01);
    pen.disc(line, 0.12, -0.36, 0.03, 0.022);
    pen.disc(line, 0.02, -0.41, 0.018);
    for (const k of [0, 1]) pen.line(line, 0.008, [0.12, -0.32 + k * 0.03], [0.26, -0.33 + k * 0.05]);
    wave(pen, look.pale, 0, 0.08, 0.34);
  },
  // A lifebelt and a duck
  (pen, yard) => {
    const { look, red, gold, line } = yard;
    pen.ball(red, 0, 0, 0.26, 0.1);
    for (let i = 0; i < 4; i++) pen.disc(look.pale, Math.cos(i * 1.57 + 0.7) * 0.19, Math.sin(i * 1.57 + 0.7) * 0.07, 0.06, 0.03);
    pen.at(0.02, -0.06, 0.5, (p) => {
      p.blob(gold, [[-0.4, -0.3], [-0.16, -0.2], [0.1, -0.24], [0.3, -0.2], [0.32, -0.02], [0.08, 0.06], [-0.24, 0.04]]);
      p.ball(gold, 0.24, -0.42, 0.15);
      p.poly(red, [[0.36, -0.46], [0.54, -0.4], [0.36, -0.36]], 0.02);
      p.disc(line, 0.28, -0.46, 0.028);
    });
  },
];

/** Paints from a plank that hangs on two ropes */
function hangingPainter(pen: Pen, yard: Yard, high: number) {
  const { look, line, wood, colors } = yard;
  for (const x of [-0.24, 0.24]) pen.line(line, 0.012, [x, -high], [x, 0]);
  pen.box(wood, -0.3, 0, 0.6, 0.04, 0.01, 0.01);
  const wear = { ...yard.wear(2), hat: 'cap' as const, hatColor: look.pale, top: look.pale, trim: line, low: colors[0], cloth: 1, legs: 'trousers' as const, sleeve: 0.95 };
  pen.at(-0.04, 0, 0.46, (p) => drawPerson(p, wear, { hip: [0, -0.09], neck: [0.02, -0.4], hands: [[0.24, -0.3], [0.32, -0.62]], feet: [[0.1, 0.26], [0.18, 0.24]], legs: [-1, -1], mood: 'smile' }, {
    held: [null, (q) => {
      q.line(look.pale, 0.09, [0, 0], [0.12, -0.06]);
      q.line(wood, 0.045, [0, 0], [0.12, -0.06]);
      q.box(look.pale, 0.08, -0.17, 0.13, 0.2, 0.02, 0);
      q.box(yard.red, 0.105, -0.145, 0.08, 0.15, 0.01, 0);
    }],
  }));
  pen.box(colors[1 % colors.length], 0.16, -0.1, 0.09, 0.1, 0.01, 0.01);
}

// scheme-mode: semantic — bg for the water, foregrounds for the dazzle paint
export const dazzleShipHarbour: PatternGenerator = {
  name: 'dazzle-ship-harbour',
  displayName: 'Dazzle Ship Harbour',
  description:
    'Ferries, tugs, trawlers and a schooner under dazzle paint: zigzags, false bows and stripes that run on into the next hull, a pilot who has given up, gulls in stripes and a painter who has done his own coat.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shipSize = getParam(options, paramDefs, 'shipSize');
    const dazzle = getParam(options, paramDefs, 'dazzle');
    const harbour = getParam(options, paramDefs, 'harbour');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.33, 66);
    const [slideX, slideY, firstShip, firstFloat, firstHue, shipStep, way] = rolls(forkRand(rand), 7);
    const cellAt = forkPlaces(rand);
    const zoneAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const seaAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.016);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.2, 1.56];
    const [offX, offY] = [(slideX - 0.5) * across, 0.58 + (slideY - 0.5) * 0.7];
    const line = lerpColor(ink, look.brights[0], 0.05);
    const colors = look.single
      ? [0.34, 0.66, 0.5].map((level) => toned(look, look.brights[0], level))
      : look.brights.map((color, i) => toned(look, color, 0.5 + [0, 0.12, -0.08][i % 3]));
    const blue = look.single ? look.brights[0] : nearestHue(look.brights, 200);
    const sea = night ? toned(look, lerpColor(bg, blue, 0.5), 0.2) : lerpColor(bg, toned(look, blue, 0.6), look.single ? 0.3 : 0.46);
    const deepSea = night ? lerpColor(sea, ink, 0.3) : lerpColor(sea, toned(look, blue, 0.44), 0.4);
    pen.flat(sea, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    // Two paints for each zone: mostly dark on light, at times a colour
    const tones = (roll: number, k: number): readonly [string, string] => {
      const hue = colors[wrap(k + Math.floor(firstHue * colors.length), colors.length)];
      if (roll < 0.46) return [pale, line];
      if (roll < 0.66) return [pale, distinct(pale, [hue, line], 110)];
      if (roll < 0.86) return [distinct(line, [hue, pale], 110), line];
      return [distinct(line, [light(look, hue, 0.4), pale], 110), line];
    };
    const zonesOf = (row: number, from: number, to: number): Zone[] => {
      const size = mix(1.3, 0.62, dazzle);
      const zones: Zone[] = [];
      const border = (i: number): Dot => {
        const [jitter, slant] = rolls(zoneAt(row, i, 1), 2);
        return [(i + (jitter - 0.5) * 0.4) * size, (slant - 0.5) * 0.7];
      };
      for (let i = Math.floor(from / size) - 2; i * size < to + size * 2; i++) {
        const [kind, angle, wide, tone, flip] = rolls(zoneAt(row, i), 5);
        // With little dazzle paint there are only broad stripes
        zones.push({ left: border(i), right: border(i + 1), kind: dazzle < 0.5 ? [0, 7, 1][Math.floor(kind * 3)] : Math.floor(kind * 8), angle: 0.6 + angle * 0.5, wide: mix(0.13, 0.062, dazzle) * (0.8 + wide * 0.5), tones: tones(tone, i), flip: flip < 0.5 });
      }
      return zones;
    };

    const stride = pick([1, 3, 5, 7], shipStep);
    const shiftOf = (row: number) => offX + wrap(row, 2) * across * 0.5;
    const mirrored = (row: number) => wrap(row + Math.round(way), 2) === 1;
    const cellsOf = (row: number) => {
      const cells: { col: number; x: number; ship: Ship }[] = [];
      for (let col = Math.floor((-halfX - shiftOf(row)) / across) - 1; col <= Math.ceil((halfX - shiftOf(row)) / across) + 1; col++) {
        const [jitter] = rolls(cellAt(row, col), 1);
        cells.push({ col, x: shiftOf(row) + col * across + (jitter - 0.5) * 0.24, ship: SHIPS[wrap((col + row * 3) * stride + Math.floor(firstShip * SHIPS.length), SHIPS.length)] });
      }
      return cells;
    };
    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const water = offY + row * down;
      const shift = shiftOf(row);
      const zones = zonesOf(row, -halfX - 2, halfX + 2);
      const mirror = mirrored(row);
      const cells = cellsOf(row);
      // Waves
      for (let i = Math.floor(-halfX / 0.36) - 1; i * 0.36 < halfX + 0.4; i++) for (let j = 0; j < 4; j++) {
        const [dx, dy, wide, there] = rolls(seaAt(row, i, j), 4);
        if (there < 0.62) wave(pen, j % 2 ? lerpColor(sea, pale, night ? 0.2 : 0.55) : deepSea, (i + dx) * 0.36, water - 0.9 + (j + dy) * 0.42, 0.06 + wide * 0.1);
      }
      const paint = (cell: Pen, ship: Ship, x: number, swap: boolean, size: number) => {
        // Back to the row, so that the stripes go on
        cell.clip(ship.shape, () => {
          ctx.scale((mirror ? -1 : 1) / size, 1 / size);
          ctx.translate(-x, 0);
          for (const zone of zones) if (borderAt(zone.right, zone.right[1] > 0 ? FLOOR : CEILING) > x - 1.7 * size && borderAt(zone.left, zone.left[1] > 0 ? CEILING : FLOOR) < x + 1.7 * size) paintZone(cell, zone, swap);
        });
      };
      // Broken reflections
      for (const { x: middle, ship, col } of cells) if (Math.abs(middle) < halfX + 1.8) pen.at(0, water + 0.05, 1, (low) => {
        low.clip((c) => {
          for (let j = 0; j < 9; j++) for (let i = Math.floor((middle - 1.5) / 0.4); i * 0.4 < middle + 1.3; i++) {
            const [dx, wide, there] = rolls(seaAt(row, i, 20 + j), 3);
            if (there > 0.9 - j * 0.07) continue;
            const [x, y, w] = [(i + dx) * 0.4, 0.012 + j * 0.052, 0.13 + wide * 0.14 - j * 0.008];
            c.moveTo(x - w, y);
            c.quadraticCurveTo(x, y - 0.02, x + w, y);
            c.quadraticCurveTo(x, y + 0.05, x - w, y);
          }
        }, () => low.at(middle, 0, shipSize, (cell) => {
          ctx.scale(1, -0.55);
          paint(cell, ship, middle, wrap(col, 2) === 1, shipSize);
          cell.flat(withAlpha(sea, 0.42), -1.6, -1.7, 3.2, 1.9);
        }, 0, mirror));
      });
      const yardAt = (col: number, k: number): Yard => ({
        look,
        line,
        red: near(look, 5, 0.46),
        steel: lerpColor(ink, pale, 0.7),
        wood: lerpColor(near(look, 28, 0.5), near(look, 36, 0.6), 0.4),
        gold: near(look, 45, 0.74),
        glass: lerpColor(ink, near(look, 205, 0.5), 0.3),
        colors,
        wear: (n) => wearOf(look, wearAt(row, col, k, n), sea, colors),
      });
      const order = [...cells].sort((a, b) => wrap(a.col, 2) - wrap(b.col, 2) || a.col - b.col);
      for (const { col, x, ship } of order) {
        if (x - 1.7 > halfX || x + 1.7 < -halfX) continue;
        const [, job, place, bird, perch] = rolls(cellAt(row, col), 5);
        const yard = yardAt(col, 0);
        pen.at(x, water, shipSize, (cell) => {
          ship.behind?.(cell, yard);
          cell.stroke(line, 0.05, ship.shape);
          paint(cell, ship, x, wrap(col, 2) === 1, shipSize);
          cell.clip(ship.shape, () => {
            cell.flat(yard.red, -1.6, 0.0, 3.2, 0.1);
            cell.line(pale, 0.02, [-1.6, -0.004], [1.6, -0.004]);
          });
          ship.detail(cell, yard);
          if (job < harbour * 0.55) cell.at((place - 0.5) * ship.half * 0.9, -0.12, 1, (p) => hangingPainter(p, yard, 0.24));
          if (bird < harbour) cell.at((perch - 0.5) * ship.half, -0.62 - perch * 0.7, 0.26, (p) => gull(p, yard, true, line), 0, place < 0.5, 0.035);
          for (let i = 0; i < 6; i++) wave(cell, pale, -ship.half + 0.14 + i * ship.half * 0.36, 0.085 + (i % 2) * 0.02, 0.1);
        }, 0, mirror);
      }
      const cloud = lerpColor(sea, pale, night ? 0.3 : 0.62);
      for (const { x, ship } of cellsOf(row + 1)) pen.at(x, water + down, shipSize, (cell) => {
        for (const puff of ship.puffs ?? []) smoke(cell, cloud, puff);
      }, 0, mirrored(row + 1));
      for (const { col } of cells) {
        const [there, kind, dx, dy, flip] = rolls(cellAt(row, col, 1), 5);
        if (there > harbour) continue;
        const k = wrap(col + row * 2 + Math.floor(firstFloat * FLOATS.length) + (kind < 0.2 ? 1 : 0), FLOATS.length);
        pen.at(shift + (col + 0.5) * across + (dx - 0.5) * 0.5, water + 0.34 + dy * 0.1, 0.9, (p) => {
          p.disc(withAlpha(deepSea, 0.6), 0, 0.08, 0.6, 0.06);
          FLOATS[k](p, yardAt(col, 1));
        }, 0, flip < 0.5, 0.017);
      }
    }
    ctx.restore();
  },
};
