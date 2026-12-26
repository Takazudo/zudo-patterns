import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'machineSize', label: 'Machine Size', min: 0.8, max: 1.08, step: 0.04, defaultValue: 1 },
  { type: 'slider', key: 'detail', label: 'Detail (hatching, parts)', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'optimism', label: 'Optimism of the Test Person', min: 0, max: 1, step: 0.05, defaultValue: 0.45 },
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

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

// ── Drawing with ink ─────────

interface Sheet {
  look: Look;
  paper: string;
  /** Ink on this paper */
  ink: string;
  /** Strong colours, never empty */
  paints: string[];
  brass: string;
  red: string;
  wood: string;
  steel: string;
  blue: string;
  green: string;
  white: string;
  detail: number;
}

const [THICK, MID, THIN] = [0.022, 0.014, 0.007];

/** Keeps a colour of the palette as it is, unless it is very dark or very pale */
function vivid(look: Look, color: string): string {
  const level = Math.log(lightness(color) / lightness(look.ink)) / Math.max(0.05, Math.log(lightness(look.pale) / lightness(look.ink)));
  return level < 0.34 ? toned(look, color, 0.36) : level > 0.76 ? toned(look, color, 0.7) : color;
}

type Trace = (c: Ctx) => void;

/** A part of a machine: a wash of colour, hatching on its shaded side and an outline of ink */
function part(pen: Pen, sheet: Sheet, color: string, trace: Trace, width = MID, shade?: Area) {
  pen.form(color, trace, 0);
  if (shade && sheet.detail > 0.15) pen.clip(trace, () => hatch(pen, sheet.ink, shade));
  pen.stroke(sheet.ink, width, (c) => {
    trace(c);
  });
}

/** Slanted lines. They never sit closer than some pixels. */
function hatch(pen: Pen, color: string, [x0, y0, x1, y1]: Area, gap = 0.018, lean = 1) {
  const step = Math.max(gap, 4 / pen.pixel);
  const h = y1 - y0;
  pen.stroke(withAlpha(color, 0.62), THIN * 0.8, (c) => {
    for (let x = x0 - h; x < x1; x += step) {
      const [a, b] = [Math.max(x, x0), Math.min(x + h, x1)];
      if (b <= a) continue;
      c.moveTo(a, lean > 0 ? y1 - (a - x) : y0 + (a - x));
      c.lineTo(b, lean > 0 ? y1 - (b - x) : y0 + (b - x));
    }
  });
}

const boxed = (x: number, y: number, w: number, h: number, r = 0): Trace => (c) => c.roundRect(x, y, w, h, r);
const round = (x: number, y: number, r: number, ry = r): Trace => (c) => {
  c.moveTo(x + r, y);
  c.ellipse(x, y, r, ry, 0, 0, TAU);
};
const sided = (...points: Dot[]): Trace => (c) => {
  points.forEach((point, i) => (i ? c.lineTo(...point) : c.moveTo(...point)));
  c.closePath();
};

/** A bar or a pipe between two outlines of ink */
function rod(pen: Pen, sheet: Sheet, color: string, wide: number, ...points: Dot[]) {
  pen.line(sheet.ink, wide + MID * 1.5, ...points);
  pen.line(color, wide, ...points);
}

function pipe(pen: Pen, sheet: Sheet, color: string, wide: number, points: readonly Dot[]) {
  pen.curve(sheet.ink, wide + MID * 1.8, points);
  pen.curve(color, wide, points);
  pen.curve(withAlpha(sheet.look.pale, 0.55), wide * 0.2, points.map(([x, y]) => [x - wide * 0.2, y - wide * 0.2] as const));
}

function gear(pen: Pen, sheet: Sheet, x: number, y: number, r: number, teeth: number, color: string, turn = 0) {
  const { ink, detail } = sheet;
  const step = TAU / teeth;
  const cog: Trace = (c) => {
    for (let i = 0; i < teeth; i++) {
      const a = turn + i * step;
      c.lineTo(...polar(r * 0.86, a - step * 0.3, x, y));
      c.lineTo(...polar(r * 1.08, a - step * 0.16, x, y));
      c.lineTo(...polar(r * 1.08, a + step * 0.16, x, y));
      c.lineTo(...polar(r * 0.86, a + step * 0.3, x, y));
    }
    c.closePath();
  };
  part(pen, sheet, color, cog, MID, [x, y - r * 0.2, x + r * 1.1, y + r * 1.1]);
  if (r > 0.05) {
    const arms = r > 0.1 ? 5 : 4;
    for (let i = 0; i < arms; i++) {
      const a = turn + (i / arms) * TAU;
      part(pen, sheet, sheet.paper, (c) => {
        c.arc(x, y, r * 0.66, a + 0.2, a + TAU / arms - 0.2);
        c.arc(x, y, r * 0.3, a + TAU / arms - 0.36, a + 0.36, true);
        c.closePath();
      }, detail > 0.4 ? THIN * 1.3 : THIN);
    }
  }
  part(pen, sheet, sheet.steel, round(x, y, r * 0.18), THIN * 1.4);
  pen.disc(ink, x, y, Math.max(0.005, r * 0.06));
}

function pulley(pen: Pen, sheet: Sheet, x: number, y: number, r: number) {
  part(pen, sheet, sheet.brass, round(x, y, r), MID, [x, y, x + r, y + r]);
  part(pen, sheet, sheet.paper, round(x, y, r * 0.6), THIN);
  pen.disc(sheet.ink, x, y, r * 0.22);
}

const cord = (pen: Pen, sheet: Sheet, ...points: Dot[]) => {
  pen.line(sheet.ink, 0.016, ...points);
  pen.line(lerpColor(sheet.red, sheet.look.pale, 0.12), 0.008, ...points);
};

/** Where something moves: a dotted way with an arrow head at its end */
function way(pen: Pen, sheet: Sheet, points: readonly Dot[], color = sheet.red) {
  const { ctx } = pen;
  ctx.save();
  ctx.setLineDash([0.001, Math.max(0.026, 5.5 / pen.pixel)]);
  pen.curve(color, 0.013, points);
  ctx.restore();
  const [a, b] = [points[points.length - 2], points[points.length - 1]];
  const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
  pen.poly(color, [polar(0.042, turn, ...b), polar(0.026, turn + 2.2, ...b), polar(0.008, turn + Math.PI, ...b), polar(0.026, turn - 2.2, ...b)], 0);
}

function spring(pen: Pen, sheet: Sheet, [x0, y0]: Dot, [x1, y1]: Dot, turns: number, wide: number) {
  const [dx, dy] = [x1 - x0, y1 - y0];
  const long = Math.hypot(dx, dy) || 1;
  const [nx, ny] = [-dy / long, dx / long];
  const points = Array.from({ length: turns * 6 + 1 }, (_, i): Dot => {
    const t = i / (turns * 6);
    const s = Math.sin((i / 6) * TAU) * wide;
    const u = t + (Math.cos((i / 6) * TAU) * 0.35) / turns / 2;
    return [x0 + dx * u + nx * s, y0 + dy * u + ny * s];
  });
  pen.curve(sheet.ink, 0.021, points);
  pen.curve(sheet.steel, 0.01, points);
}

function screw(pen: Pen, sheet: Sheet, x: number, y0: number, y1: number, wide: number) {
  part(pen, sheet, sheet.steel, boxed(x - wide / 2, y0, wide, y1 - y0), MID);
  const step = Math.max(0.018, 4 / pen.pixel);
  for (let y = y0 + step * 0.6; y < y1 - step * 0.3; y += step) pen.line(sheet.ink, THIN * 1.4, [x - wide / 2 - 0.006, y + step * 0.35], [x + wide / 2 + 0.006, y]);
}

/** Ground: a line with a little hatching below */
function ground(pen: Pen, sheet: Sheet, from: Dot, to: Dot) {
  pen.line(sheet.ink, THICK, from, to);
  if (sheet.detail < 0.1) return;
  const long = to[0] - from[0];
  const count = Math.floor(long / 0.03);
  pen.stroke(withAlpha(sheet.ink, 0.7), THIN, (c) => {
    for (let i = 0; i < count; i++) {
      const t = (i + 0.5) / count;
      const y = mix(from[1], to[1], t);
      if (i % 7 > 4) continue;
      c.moveTo(from[0] + t * long, y + 0.008);
      c.lineTo(from[0] + t * long - 0.03, y + 0.045);
    }
  });
}

const glove = (pen: Pen, sheet: Sheet, color: string) => {
  // Points up, thumb on the right, about one unit high
  part(pen, sheet, color, (c) => {
    c.moveTo(-0.26, 0);
    c.lineTo(-0.34, -0.5);
    for (const [x, y] of [[-0.29, -0.84], [-0.09, -0.95], [0.11, -0.86]]) {
      c.quadraticCurveTo(x - 0.1, y - 0.1, x + 0.03, y - 0.06);
      c.quadraticCurveTo(x + 0.1, y, x + 0.07, y + 0.24);
    }
    c.lineTo(0.24, -0.42);
    c.quadraticCurveTo(0.46, -0.66, 0.5, -0.5);
    c.quadraticCurveTo(0.46, -0.26, 0.24, -0.1);
    c.lineTo(0.24, 0);
    c.closePath();
  }, 0.07);
  part(pen, sheet, sheet.white, boxed(-0.3, -0.04, 0.58, 0.2, 0.06), 0.07);
};

const topHat = (pen: Pen, sheet: Sheet, color: string) => {
  // One unit wide, stands on y = 0
  part(pen, sheet, color, (c) => {
    c.moveTo(-0.29, -0.06);
    c.lineTo(-0.33, -0.66);
    c.quadraticCurveTo(0, -0.74, 0.33, -0.66);
    c.lineTo(0.29, -0.06);
    c.closePath();
  }, 0.07, [0, -0.7, 0.4, 0]);
  pen.flat(sheet.red, -0.29, -0.22, 0.58, 0.13);
  part(pen, sheet, color, (c) => c.ellipse(0, -0.04, 0.5, 0.085, 0, 0, TAU), 0.07);
};

// ── Test persons ─────────

const POSES = {
  handle: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.12, -0.62], [0.24, -0.5]], feet: [[-0.07, 0], [0.07, 0]] },
  greet: { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[-0.08, -0.46], [0.22, -0.96]], feet: [[-0.08, 0], [0.08, 0]] },
  crank: { hip: [-0.03, -0.45], neck: [0.05, -0.76], hands: [[0.28, -0.6], [0.32, -0.52]], feet: [[-0.16, 0], [0.1, 0]] },
  sit: { hip: [0, -0.3], neck: [-0.01, -0.62], hands: [[0.2, -0.5], [0.26, -0.46]], feet: [[0.22, 0], [0.27, 0]] },
  sneeze: { hip: [-0.05, -0.45], neck: [0.12, -0.74], hands: [[-0.16, -0.5], [-0.12, -0.56]], feet: [[-0.12, 0], [0.06, 0]], nod: 0.1 },
  peek: { hip: [-0.04, -0.45], neck: [0.06, -0.76], hands: [[0.16, -0.8], [0.02, -0.46]], feet: [[-0.1, 0], [0.06, 0]], nod: 0.1 },
  lie: { hip: [0.36, -0.06], neck: [0.04, -0.07], hands: [[0.24, -0.12], [0.26, -0.13]], feet: [[0.76, -0.04], [0.78, -0.03]], mood: 'sleep' },
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.47], [0.1, -0.47]], feet: [[-0.07, 0], [0.07, 0]] },
  ride: { hip: [-0.06, -0.52], neck: [0.02, -0.84], hands: [[0.34, -0.66], [0.36, -0.64]], feet: [[0.02, -0.13], [0.14, -0.24]] },
  ears: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.13, -0.9], [0.13, -0.9]], feet: [[-0.08, 0], [0.08, 0]], face: 0, arms: [-1, 1] },
  start: { hip: [-0.04, -0.46], neck: [-0.08, -0.77], hands: [[0.06, -0.72], [0.12, -0.66]], feet: [[-0.1, 0], [0.08, 0]] },
  walk: { hip: [0, -0.46], neck: [0.04, -0.78], hands: [[-0.16, -0.52], [0.18, -0.54]], feet: [[-0.19, 0.03], [0.16, -0.06]] },
} satisfies Record<string, Pose>;

interface Plate {
  /** The ground is y = 0, the middle is x = 0 */
  pen: Pen;
  sheet: Sheet;
  /** Test person `k`. Shows doubt or joy, as the optimism goes. */
  person(x: number, y: number, size: number, k: number, pose: keyof typeof POSES, more?: { mirror?: boolean; mood?: Mood; hat?: Hat; chest?: (pen: Pen) => void; child?: boolean }): void;
}

interface Machine {
  wide: number;
  /** What the round window enlarges: its place, the spot it belongs to, and the kind of part */
  zoom: { at: Dot; spot: Dot; kind: number };
  /** Place of the mark, where the upper corner is not free */
  mark?: Dot;
  draw(plate: Plate): void;
}

const MACHINES: readonly Machine[] = [
  { // The automatic hat lifter: the hand pulls, the hat rises
    wide: 1.4,
    zoom: { at: [-0.48, -0.78], spot: [-0.13, -1.0], kind: 1 },
    draw({ pen, sheet, person }) {
      const { wood, steel, red } = sheet;
      ground(pen, sheet, [-0.62, 0], [0.62, 0]);
      rod(pen, sheet, wood, 0.026, [-0.13, -0.3], [-0.13, -1.0], [0.05, -1.02]);
      part(pen, sheet, steel, boxed(-0.19, -0.56, 0.1, 0.24, 0.02), MID, [-0.14, -0.56, -0.09, -0.32]);
      cord(pen, sheet, [0.05, -0.92], [0.05, -1.0], [-0.13, -0.97], [-0.16, -0.3], [0.0, -0.3], [0.18, -0.38]);
      pulley(pen, sheet, 0.05, -1.0, 0.036);
      pulley(pen, sheet, -0.13, -0.98, 0.036);
      person(0.0, 0, 0.78, 0, 'handle');
      pulley(pen, sheet, -0.155, -0.31, 0.03);
      part(pen, sheet, red, round(0.19, -0.385, 0.022), MID);
      pen.at(0.055, -0.84, 0.25, (p) => topHat(p, sheet, sheet.blue));
      way(pen, sheet, [[0.24, -0.72], [0.27, -0.8], [0.24, -0.92]]);
      way(pen, sheet, [[0.24, -0.4], [0.27, -0.32], [0.26, -0.22]]);
      person(0.52, 0, 0.7, 1, 'greet', { mirror: true });
    },
  },
  { // Nine fans for one plate of soup
    wide: 1.9,
    zoom: { at: [0.72, -0.86], spot: [0.28, -0.72], kind: 0 },
    draw({ pen, sheet, person }) {
      const { wood, steel, brass, blue, white, ink, red } = sheet;
      ground(pen, sheet, [-0.88, 0], [0.86, 0]);
      person(-0.8, 0, 0.7, 0, 'crank');
      // The stand with its large gear
      part(pen, sheet, wood, sided([-0.5, 0], [-0.44, -0.4], [-0.36, -0.4], [-0.3, 0]), MID, [-0.42, -0.4, -0.3, 0]);
      const [cx, cy, r] = [0.08, -0.36, 0.4];
      const spots = Array.from({ length: 9 }, (_, i) => polar(r, Math.PI * (1.04 + i * 0.115), cx, cy));
      pen.line(ink, THIN * 1.4, [-0.4, -0.5], [cx - 0.03, cy - r + 0.0]);
      part(pen, sheet, wood, boxed(-0.3, -0.27, 0.86, 0.045, 0.01), MID, [0.1, -0.27, 0.56, -0.22]);
      for (const x of [-0.24, 0.5]) rod(pen, sheet, wood, 0.026, [x, -0.22], [x, 0]);
      pen.stroke(ink, 0.034, (c) => c.arc(cx, cy, r, Math.PI * 1.0, Math.PI * 2.0));
      pen.stroke(steel, 0.018, (c) => c.arc(cx, cy, r, Math.PI * 1.0, Math.PI * 2.0));
      for (const x of [cx - r, cx + r]) rod(pen, sheet, steel, 0.018, [x, cy], [x, -0.27]);
      for (const [i, [x, y]] of spots.entries()) {
        const inward = Math.atan2(cy + 0.04 - y, cx - x);
        const [fx, fy] = polar(0.07, inward, x, y);
        pen.line(ink, 0.018, [x, y], [fx, fy]);
        pen.at(fx, fy, 1, (p) => {
          for (const s of [-1, 1]) part(p, sheet, i % 2 ? blue : red, (c) => c.ellipse(0.004, s * 0.036, 0.021, 0.036, s * 0.3, 0, TAU), THIN * 1.3);
          part(p, sheet, brass, round(0, 0, 0.015), THIN);
          if (sheet.detail > 0.3) for (const s of [-1, 1]) p.line(withAlpha(blue, 0.9), THIN * 1.2, [0.045, s * 0.024], [0.09, s * 0.016]);
        }, inward);
      }
      gear(pen, sheet, -0.4, -0.42, 0.15, 16, brass, 0.1);
      gear(pen, sheet, cx - r + 0.0, -0.49, 0.055, 8, steel, 0.2);
      rod(pen, sheet, steel, 0.018, [-0.4, -0.42], [-0.52, -0.37]);
      part(pen, sheet, red, round(-0.54, -0.365, 0.024), MID);
      way(pen, sheet, [[-0.58, -0.52], [-0.5, -0.63], [-0.36, -0.64]]);
      // Soup
      part(pen, sheet, white, (c) => {
        c.moveTo(cx - 0.15, -0.36);
        c.quadraticCurveTo(cx - 0.11, -0.27, cx - 0.04, -0.27);
        c.lineTo(cx + 0.04, -0.27);
        c.quadraticCurveTo(cx + 0.11, -0.27, cx + 0.15, -0.36);
        c.closePath();
      }, MID, [cx, -0.36, cx + 0.15, -0.27]);
      part(pen, sheet, lerpColor(red, brass, 0.4), (c) => c.ellipse(cx, -0.362, 0.15, 0.03, 0, 0, TAU), MID);
      for (const x of [-0.05, 0.05]) pen.curve(withAlpha(ink, 0.6), THIN * 1.3, [[cx + x, -0.41], [cx + x + 0.02, -0.45], [cx + x - 0.015, -0.49], [cx + x + 0.01, -0.53]]);
      part(pen, sheet, wood, boxed(0.64, -0.24, 0.2, 0.03, 0.01), MID);
      for (const x of [0.67, 0.81]) rod(pen, sheet, wood, 0.018, [x, -0.21], [x, 0]);
      person(0.75, 0, 0.74, 1, 'sit', { mirror: true });
      pen.line(ink, 0.02, [0.57, -0.36], [0.47, -0.45]);
      part(pen, sheet, steel, (c) => c.ellipse(0.455, -0.462, 0.03, 0.018, 0.7, 0, TAU), THIN * 1.4);
    },
  },
  { // The shoe for uphill: a jack in the heel keeps the foot level
    wide: 1.5,
    zoom: { at: [-0.5, -0.86], spot: [-0.2, -0.38], kind: 3 },
    draw({ pen, sheet, person }) {
      const { wood, steel, brass, red, ink, blue, white } = sheet;
      const slope = (x: number) => -0.14 - (x + 0.66) * 0.34;
      const hill: Trace = sided([-0.66, slope(-0.66)], [0.66, slope(0.66)], [0.66, 0.04], [-0.66, 0.04]);
      pen.form(withAlpha(sheet.green, 0.3), hill, 0);
      pen.clip(hill, () => {
        if (sheet.detail > 0.1) for (const [i, x] of [-0.6, -0.36, -0.12, 0.14, 0.38].entries()) hatch(pen, ink, [x, slope(x) + 0.02, x + 0.16, slope(x) + 0.12 + (i % 2) * 0.05], 0.022, -1);
      });
      pen.line(ink, THICK, [-0.66, slope(-0.66)], [0.66, slope(0.66)]);
      person(0.47, slope(0.47) + 0.0, 0.46, 0, 'walk');
      for (const [x, y] of [[0.385, slope(0.385) + 0.025], [0.55, slope(0.55) - 0.01]]) part(pen, sheet, brass, sided([x - 0.03, y - 0.025], [x + 0.055, y - 0.025], [x + 0.05, y + -0.012], [x - 0.03, y + 0.014]), THIN * 1.4);
      // The sole lies level, its tip touches the hill
      const y = slope(0.16);
      screw(pen, sheet, -0.26, y, slope(-0.26) - 0.05, 0.055);
      part(pen, sheet, sheet.steel, round(-0.26, slope(-0.26) - 0.035, 0.035), MID);
      part(pen, sheet, wood, boxed(-0.36, y - 0.05, 0.54, 0.05, 0.012), MID, [-0.1, y - 0.05, 0.18, y]);
      // Cut open: a sock in the shoe, and the drive in the heel
      part(pen, sheet, red, (c) => {
        c.moveTo(-0.35, y - 0.05);
        c.lineTo(-0.35, y - 0.36);
        c.lineTo(-0.12, y - 0.36);
        c.quadraticCurveTo(-0.1, y - 0.24, 0.02, y - 0.2);
        c.quadraticCurveTo(0.19, y - 0.18, 0.18, y - 0.05);
        c.closePath();
      }, THICK, [-0.05, y - 0.3, 0.18, y - 0.05]);
      part(pen, sheet, white, (c) => {
        c.moveTo(-0.3, y - 0.17);
        c.lineTo(-0.3, y - 0.42);
        c.lineTo(-0.16, y - 0.42);
        c.quadraticCurveTo(-0.15, y - 0.2, 0, y - 0.155);
        c.quadraticCurveTo(0.12, y - 0.14, 0.12, y - 0.085);
        c.lineTo(-0.1, y - 0.085);
        c.quadraticCurveTo(-0.12, y - 0.17, -0.3, y - 0.17);
      }, MID);
      for (const k of [0.32, 0.37]) pen.line(blue, 0.018, [-0.295, y - k], [-0.165, y - k]);
      gear(pen, sheet, -0.26, y - 0.1, 0.045, 8, brass);
      gear(pen, sheet, -0.36, y - 0.1, 0.045, 8, steel, 0.39);
      rod(pen, sheet, steel, 0.015, [-0.36, y - 0.1], [-0.45, y - 0.16]);
      part(pen, sheet, brass, round(-0.46, y - 0.165, 0.02), MID);
      for (let i = 0; i < 4; i++) pen.line(white, 0.012, [-0.1 + i * 0.045, y - 0.27 + i * 0.022], [-0.06 + i * 0.045, y - 0.3 + i * 0.022]);
      way(pen, sheet, [[-0.52, y - 0.12], [-0.54, y - 0.22], [-0.46, y - 0.26]]);
      way(pen, sheet, [[-0.18, slope(-0.18) - 0.02], [-0.18, slope(-0.18) - 0.06], [-0.18, y + 0.05]]);
      pen.line(withAlpha(ink, 0.8), THIN, [0.22, y - 0.025], [0.34, y - 0.025]);
    },
  },
  { // The sneeze goes through a horn into a bag and turns a wheel, the wheel rings and lowers a handkerchief
    wide: 1.8,
    zoom: { at: [0.1, -0.88], spot: [0.4, -0.66], kind: 0 },
    draw({ pen, sheet, person }) {
      const { brass, red, wood, steel, blue, white, ink } = sheet;
      ground(pen, sheet, [-0.8, 0], [0.8, 0]);
      person(-0.62, 0, 0.74, 0, 'sneeze', { mood: 'open' });
      rod(pen, sheet, wood, 0.026, [-0.14, 0], [-0.14, -0.5]);
      for (const s of [-1, 1]) rod(pen, sheet, wood, 0.02, [-0.14, -0.1], [-0.14 + s * 0.12, 0]);
      pipe(pen, sheet, brass, 0.045, [[-0.14, -0.56], [-0.04, -0.54], [0.0, -0.44], [0.08, -0.4]]);
      part(pen, sheet, brass, (c) => {
        c.moveTo(-0.38, -0.78);
        c.quadraticCurveTo(-0.32, -0.58, -0.12, -0.59);
        c.lineTo(-0.12, -0.535);
        c.quadraticCurveTo(-0.32, -0.53, -0.38, -0.38);
        c.closePath();
      }, MID, [-0.34, -0.56, -0.12, -0.38]);
      part(pen, sheet, sheet.paper, (c) => c.ellipse(-0.38, -0.58, 0.035, 0.2, 0, 0, TAU), MID, [-0.38, -0.58, -0.34, -0.38]);
      for (const [x, y] of [[-0.46, -0.6], [-0.44, -0.54], [-0.41, -0.63], [-0.4, -0.56]]) pen.disc(blue, x, y, 0.009);
      // The bag
      part(pen, sheet, red, (c) => c.ellipse(0.17, -0.33, 0.13, 0.145, 0, 0, TAU), MID, [0.17, -0.33, 0.3, -0.18]);
      for (const dx of [-0.05, 0.02, 0.08]) pen.curve(ink, THIN, [[0.17 + dx * 0.3, -0.47], [0.17 + dx, -0.33], [0.17 + dx * 0.3, -0.19]]);
      pipe(pen, sheet, steel, 0.03, [[0.27, -0.42], [0.31, -0.5], [0.33, -0.56]]);
      // Wheel, cam and bell
      rod(pen, sheet, wood, 0.026, [0.44, 0], [0.44, -0.7]);
      pen.at(0.42, -0.7, 1, (p) => {
        for (let i = 0; i < 6; i++) p.at(0, 0, 1, (q) => part(q, sheet, i % 2 ? blue : white, (c) => {
          c.moveTo(0, 0);
          c.quadraticCurveTo(0.03, -0.12, 0.09, -0.13);
          c.quadraticCurveTo(0.11, -0.05, 0, 0);
        }, THIN * 1.5), (i / 6) * TAU + 0.3);
      });
      gear(pen, sheet, 0.42, -0.7, 0.04, 8, brass);
      gear(pen, sheet, 0.52, -0.7, 0.055, 10, steel, 0.2);
      rod(pen, sheet, steel, 0.014, [0.52, -0.7], [0.6, -0.8]);
      part(pen, sheet, red, round(0.61, -0.81, 0.02), MID);
      rod(pen, sheet, wood, 0.018, [0.44, -0.92], [0.7, -0.92]);
      rod(pen, sheet, wood, 0.018, [0.44, -0.7], [0.44, -0.93]);
      part(pen, sheet, brass, (c) => {
        c.moveTo(0.64, -0.78);
        c.quadraticCurveTo(0.665, -0.8, 0.665, -0.85);
        c.quadraticCurveTo(0.7, -0.92, 0.735, -0.85);
        c.quadraticCurveTo(0.735, -0.8, 0.76, -0.78);
        c.closePath();
      }, MID, [0.7, -0.9, 0.76, -0.78]);
      pen.disc(ink, 0.7, -0.768, 0.014);
      for (const [x, y, t] of [[0.79, -0.86, -0.4], [0.8, -0.8, 0], [0.79, -0.74, 0.4]]) pen.line(red, 0.011, [x, y], [x + 0.035 * Math.cos(t), y + 0.035 * Math.sin(t)]);
      cord(pen, sheet, [0.57, -0.69], [0.6, -0.46]);
      part(pen, sheet, white, (c) => {
        c.moveTo(0.6, -0.47);
        c.lineTo(0.7, -0.3);
        c.quadraticCurveTo(0.64, -0.33, 0.6, -0.26);
        c.quadraticCurveTo(0.55, -0.33, 0.5, -0.3);
        c.closePath();
      }, MID, [0.6, -0.47, 0.7, -0.26]);
      for (const [x, y] of [[0.585, -0.38], [0.62, -0.34]]) pen.disc(red, x, y, 0.009);
      way(pen, sheet, [[0.74, -0.44], [0.76, -0.34], [0.74, -0.2]]);
      way(pen, sheet, [[0.28, -0.76], [0.34, -0.85], [0.42, -0.86]]);
    },
  },
  { // The machine that switches itself off
    wide: 1.5,
    zoom: { at: [0.5, -0.86], spot: [0.0, -0.22], kind: 0 },
    draw({ pen, sheet, person }) {
      const { wood, brass, steel, red, white, blue, ink } = sheet;
      ground(pen, sheet, [-0.66, 0], [0.66, 0]);
      // An arm in a sleeve comes out below the lid
      part(pen, sheet, lerpColor(wood, sheet.look.pale, 0.2), sided([0.1, -0.5], [0.5, -0.5], [0.56, -0.72], [0.52, -0.73]), MID, [0.3, -0.73, 0.56, -0.5]);
      pen.limb(blue, [[0.26, -0.44], [0.26, -0.7], [0.08, -0.76]], [0.045, 0.05, 0.042], 0.02);
      pen.at(0.07, -0.76, 0.17, (p) => glove(p, sheet, white), -2.1);
      part(pen, sheet, wood, boxed(-0.24, -0.5, 0.74, 0.5, 0.015), THICK, [0.34, -0.5, 0.5, 0]);
      // The front is broken open
      const inside: Trace = (c) => {
        c.moveTo(-0.18, -0.44);
        for (let i = 0; i <= 6; i++) c.lineTo(-0.18 + i * 0.08, -0.44 + (i % 2) * 0.018);
        for (let i = 0; i <= 5; i++) c.lineTo(0.3 + (i % 2) * 0.018, -0.42 + i * 0.074);
        for (let i = 0; i <= 6; i++) c.lineTo(0.3 - i * 0.08, -0.05 - (i % 2) * 0.018);
        for (let i = 0; i <= 5; i++) c.lineTo(-0.18 - (i % 2) * 0.018, -0.05 - i * 0.078);
        c.closePath();
      };
      part(pen, sheet, sheet.paper, inside, MID);
      gear(pen, sheet, -0.08, -0.17, 0.08, 11, brass, 0.1);
      gear(pen, sheet, 0.09, -0.21, 0.11, 14, steel, 0.12);
      part(pen, sheet, red, round(0.05, -0.28, 0.016), THIN * 1.4);
      rod(pen, sheet, brass, 0.02, [0.05, -0.28], [0.24, -0.37]);
      spring(pen, sheet, [0.24, -0.12], [0.24, -0.34], 5, 0.024);
      // The switch
      part(pen, sheet, steel, boxed(-0.16, -0.525, 0.13, 0.03, 0.008), MID);
      rod(pen, sheet, red, 0.022, [-0.095, -0.525], [-0.05, -0.6]);
      part(pen, sheet, red, round(-0.045, -0.61, 0.026), MID);
      part(pen, sheet, lerpColor(brass, sheet.look.pale, 0.4), round(-0.2, -0.56, 0.032), MID);
      part(pen, sheet, steel, boxed(-0.22, -0.53, 0.04, 0.03), THIN);
      for (const a of [3.4, 4.0, 4.7]) pen.line(brass, 0.012, polar(0.048, a, -0.2, -0.56), polar(0.078, a, -0.2, -0.56));
      way(pen, sheet, [[0.16, -0.94], [0.02, -0.92], [-0.07, -0.8]]);
      way(pen, sheet, [[-0.13, -0.66], [-0.17, -0.65], [-0.2, -0.62]]);
      person(-0.52, 0, 0.72, 0, 'peek');
      pen.line(ink, THIN, [0.5, -0.02], [0.56, -0.02]);
    },
  },
  { // Applause for everybody, from a crank
    wide: 1.9,
    zoom: { at: [-0.66, -0.94], spot: [-0.22, -0.3], kind: 2 },
    draw({ pen, sheet, person }) {
      const { wood, brass, steel, red, white, blue, green } = sheet;
      ground(pen, sheet, [-0.86, 0], [0.86, 0]);
      person(-0.74, 0, 0.7, 0, 'crank');
      for (const x of [-0.32, 0.5]) part(pen, sheet, wood, sided([x - 0.07, 0], [x - 0.025, -0.36], [x + 0.025, -0.36], [x + 0.07, 0]), MID, [x, -0.36, x + 0.07, 0]);
      part(pen, sheet, wood, boxed(-0.34, -0.56, 0.88, 0.045, 0.01), MID, [0.1, -0.56, 0.54, -0.515]);
      for (const x of [-0.32, 0.52]) rod(pen, sheet, wood, 0.022, [x, -0.34], [x, -0.52]);
      for (let i = 0; i < 5; i++) {
        const x = -0.2 + i * 0.15;
        const up = i % 2 === 0;
        const lift = up ? -0.045 : 0;
        // The rod stands on the cam
        rod(pen, sheet, steel, 0.016, [x, -0.36 + lift], [x, -0.66 + lift]);
        part(pen, sheet, brass, boxed(x - 0.03, -0.37 + lift, 0.06, 0.02, 0.006), THIN * 1.4);
        for (const s of [-1, 1]) pen.at(x + s * 0.01, -0.66 + lift, 0.17, (p) => glove(p, sheet, [red, white, blue, green, white][(i + (s > 0 ? 1 : 0)) % 5]), s * (up ? 0.16 : 0.62), s > 0);
        if (up) for (const a of [-1.85, -1.29]) pen.line(red, 0.011, polar(0.22, a, x, -0.68 + lift), polar(0.265, a, x, -0.68 + lift));
        else for (const s of [-1, 1]) if (sheet.detail > 0.3) pen.stroke(red, THIN * 1.3, (c) => c.arc(x, -0.66, 0.2, -1.57 + s * 0.5, -1.57 + s * 0.16, s > 0));
      }
      rod(pen, sheet, steel, 0.02, [-0.46, -0.29], [0.56, -0.29]);
      for (let i = 0; i < 5; i++) {
        const x = -0.2 + i * 0.15;
        pen.at(x, -0.29, 1, (p) => part(p, sheet, brass, (c) => c.ellipse(0, -0.012, 0.042, 0.058, 0, 0, TAU), MID, [0, -0.05, 0.05, 0.06]), i % 2 ? Math.PI : 0);
        pen.disc(sheet.ink, x, -0.29, 0.011);
      }
      rod(pen, sheet, steel, 0.018, [-0.46, -0.29], [-0.46, -0.38], [-0.52, -0.38]);
      part(pen, sheet, red, round(-0.52, -0.38, 0.022), MID);
      way(pen, sheet, [[-0.55, -0.3], [-0.52, -0.2], [-0.42, -0.19]]);
      person(0.74, 0, 0.7, 1, 'ears');
    },
  },
  { // Snoring rocks the cradle of the cat
    wide: 1.9,
    zoom: { at: [0.62, -0.84], spot: [0.24, -0.6], kind: 1 },
    draw({ pen, sheet, person }) {
      const { wood, brass, steel, red, white, blue, ink } = sheet;
      ground(pen, sheet, [-0.86, 0], [0.86, 0]);
      // Bed
      part(pen, sheet, wood, boxed(-0.86, -0.46, 0.05, 0.46, 0.015), MID);
      part(pen, sheet, wood, boxed(-0.12, -0.3, 0.05, 0.3, 0.015), MID);
      part(pen, sheet, white, boxed(-0.82, -0.24, 0.72, 0.1, 0.02), MID);
      part(pen, sheet, wood, boxed(-0.84, -0.15, 0.76, 0.05, 0.01), MID, [-0.4, -0.15, -0.08, -0.1]);
      part(pen, sheet, white, (c) => c.ellipse(-0.7, -0.27, 0.12, 0.05, -0.1, 0, TAU), MID);
      person(-0.64, -0.24, 0.7, 0, 'lie', { mood: 'sleep' });
      part(pen, sheet, red, (c) => {
        c.moveTo(-0.52, -0.22);
        c.quadraticCurveTo(-0.5, -0.4, -0.36, -0.38);
        c.quadraticCurveTo(-0.2, -0.36, -0.12, -0.26);
        c.lineTo(-0.12, -0.14);
        c.lineTo(-0.52, -0.14);
        c.closePath();
      }, MID, [-0.34, -0.38, -0.12, -0.14]);
      for (const x of [-0.42, -0.3, -0.2]) pen.line(white, 0.018, [x, -0.36], [x + 0.01, -0.15]);
      // Funnel above the mouth, paddle wheel above the funnel
      rod(pen, sheet, wood, 0.024, [-0.02, 0], [-0.02, -0.72], [-0.55, -0.72]);
      part(pen, sheet, brass, sided([-0.74, -0.5], [-0.54, -0.5], [-0.6, -0.6], [-0.68, -0.6]), MID, [-0.64, -0.6, -0.54, -0.5]);
      for (let i = 0; i < 8; i++) pen.at(-0.54, -0.72, 1, (p) => part(p, sheet, i % 2 ? blue : steel, boxed(0.03, -0.014, 0.09, 0.028, 0.008), THIN * 1.4), (i / 8) * TAU + 0.2);
      for (const [i, x] of [-0.67, -0.62].entries()) way(pen, sheet, [[x, -0.44 - i * 0.02], [x + 0.012, -0.54], [x + 0.02, -0.62]], blue);
      pulley(pen, sheet, -0.54, -0.72, 0.04);
      // Belt to the crank
      for (const s of [-1, 1]) pen.line(ink, 0.012, [-0.54, -0.72 + s * 0.04], [0.24, -0.6 + s * 0.08]);
      rod(pen, sheet, wood, 0.026, [0.24, 0], [0.24, -0.6]);
      pulley(pen, sheet, 0.24, -0.6, 0.085);
      part(pen, sheet, red, round(0.29, -0.56, 0.018), MID);
      rod(pen, sheet, steel, 0.018, [0.29, -0.56], [0.42, -0.24]);
      way(pen, sheet, [[0.16, -0.72], [0.24, -0.75], [0.33, -0.7]]);
      // Cradle
      pen.at(0.58, -0.03, 1, (p) => {
        const coat = lerpColor(brass, red, 0.3);
        part(p, sheet, coat, (c) => c.ellipse(0.02, -0.2, 0.13, 0.075, 0, 0, TAU), MID, [0.02, -0.2, 0.15, -0.12]);
        for (const s of [-1, 1]) part(p, sheet, coat, sided([-0.1 + s * 0.05 - 0.02, -0.29], [-0.1 + s * 0.06, -0.35], [-0.1 + s * 0.03 + 0.03, -0.28]), THIN * 1.5);
        part(p, sheet, coat, round(-0.1, -0.24, 0.07, 0.06), MID);
        for (const s of [-1, 1]) p.arc(ink, 0.01, -0.1 + s * 0.028, -0.245, 0.014, 0.1, Math.PI - 0.1);
        part(p, sheet, wood, (c) => {
          c.moveTo(-0.22, -0.2);
          c.lineTo(0.22, -0.2);
          c.lineTo(0.17, -0.04);
          c.lineTo(-0.17, -0.04);
          c.closePath();
        }, MID, [0, -0.2, 0.22, -0.04]);
        p.form(sheet.paper, MOTIF_HEART(0, -0.12, 0.05), THIN * 1.5, ink);
        p.stroke(ink, 0.034, (c) => c.arc(0, -0.32, 0.34, 0.9, Math.PI - 0.9));
        p.stroke(brass, 0.018, (c) => c.arc(0, -0.32, 0.34, 0.9, Math.PI - 0.9));
      }, 0.09);
      way(pen, sheet, [[0.7, -0.4], [0.62, -0.44], [0.52, -0.41]]);
      way(pen, sheet, [[0.52, -0.41], [0.6, -0.445], [0.72, -0.4]]);
    },
  },
  { // The hat that waters its flower
    wide: 1.3,
    zoom: { at: [-0.44, -0.54], spot: [-0.06, -0.72], kind: 4 },
    mark: [-0.44, -0.24],
    draw({ pen, sheet, person }) {
      const { brass, blue, red, green, steel, white, ink, wood } = sheet;
      ground(pen, sheet, [-0.5, 0], [0.5, 0]);
      // Rain
      for (let i = 0; i < 14; i++) {
        const [x, y] = [-0.48 + ((i * 0.31) % 0.96), -1.1 + ((i * 0.197) % 0.24)];
        pen.line(blue, 0.012, [x, y], [x - 0.012, y + 0.04]);
      }
      // Shelf on the shoulder with a flower pot
      rod(pen, sheet, wood, 0.022, [0.0, -0.3], [0.24, -0.46]);
      person(-0.02, 0, 0.72, 0, 'stand');
      rod(pen, sheet, wood, 0.026, [0.02, -0.46], [0.36, -0.46]);
      part(pen, sheet, red, sided([0.19, -0.58], [0.35, -0.58], [0.32, -0.475], [0.22, -0.475]), MID, [0.27, -0.58, 0.35, -0.47]);
      pen.curve(green, 0.02, [[0.27, -0.58], [0.29, -0.68], [0.26, -0.76]]);
      for (const s of [-1, 1]) part(pen, sheet, green, (c) => c.ellipse(0.28 + s * 0.05, -0.64, 0.045, 0.02, s * -0.5, 0, TAU), THIN * 1.4);
      for (let i = 0; i < 7; i++) part(pen, sheet, white, (c) => c.ellipse(...polar(0.052, i * 0.9, 0.26, -0.79), 0.034, 0.02, i * 0.9, 0, TAU), THIN * 1.3);
      part(pen, sheet, brass, round(0.26, -0.79, 0.026), THIN * 1.4);
      // Funnel on the head, a pipe with a tap leads to the pot
      pipe(pen, sheet, brass, 0.026, [[-0.02, -0.84], [0.06, -0.86], [0.14, -0.84], [0.17, -0.74], [0.2, -0.66]]);
      part(pen, sheet, steel, (c) => {
        c.moveTo(-0.38, -1.02);
        c.quadraticCurveTo(-0.14, -0.98, -0.07, -0.82);
        c.lineTo(0.05, -0.82);
        c.quadraticCurveTo(0.1, -0.98, 0.34, -1.02);
        c.closePath();
      }, MID, [0, -1.02, 0.34, -0.82]);
      part(pen, sheet, blue, (c) => c.ellipse(-0.02, -1.02, 0.36, 0.045, 0, 0, TAU), MID);
      for (const [x, y] of [[-0.18, -1.02], [0.1, -1.03]]) pen.stroke(withAlpha(white, 0.9), THIN * 1.3, (c) => c.ellipse(x, y, 0.05, 0.012, 0, 0, TAU));
      rod(pen, sheet, ink, 0.006, [-0.08, -0.82], [-0.1, -0.66]);
      for (const [x, y] of [[0.21, -0.635], [0.225, -0.605]]) pen.disc(blue, x, y, 0.011);
      way(pen, sheet, [[0.2, -0.92], [0.3, -0.9], [0.36, -0.82]], blue);
      // A duck below, who would like some too
      part(pen, sheet, brass, (c) => c.ellipse(0.33, -0.07, 0.08, 0.055, 0, 0, TAU), MID, [0.33, -0.07, 0.41, 0]);
      part(pen, sheet, brass, round(0.27, -0.16, 0.04), MID);
      part(pen, sheet, red, sided([0.235, -0.165], [0.18, -0.15], [0.236, -0.14]), THIN * 1.4);
      pen.disc(ink, 0.262, -0.17, 0.007);
    },
  },
  { // Four mirrors to see the back of your own head
    wide: 1.5,
    zoom: { at: [0.52, -0.24], spot: [0.32, -0.62], kind: 6 },
    mark: [0.55, -1.0],
    draw({ pen, sheet, person }) {
      const { wood, steel, brass, blue } = sheet;
      ground(pen, sheet, [-0.6, 0], [0.6, 0]);
      const eye = -0.71;
      const top = -1.0;
      const [l, r] = [-0.36, 0.34];
      rod(pen, sheet, wood, 0.022, [-0.06, -0.5], [-0.24, -0.56], [l - 0.05, eye + 0.05], [l - 0.05, top - 0.03], [r + 0.05, top - 0.03], [r + 0.05, eye + 0.05]);
      person(0, 0, 0.8, 0, 'handle');
      rod(pen, sheet, wood, 0.022, [0.19, -0.4], [r + 0.05, -0.52], [r + 0.05, eye + 0.05]);
      part(pen, sheet, brass, round(0.19, -0.4, 0.022), MID);
      // Light goes straight and turns by a quarter at every mirror
      const ray = (...points: Dot[]) => way(pen, sheet, points, sheet.red);
      ray([-0.13, eye], [l + 0.1, eye], [l + 0.04, eye]);
      ray([l, eye - 0.03], [l, -0.86], [l, top + 0.06]);
      ray([l + 0.05, top], [0, top], [r - 0.07, top]);
      ray([r, top + 0.04], [r, -0.86], [r, eye - 0.07]);
      ray([r - 0.04, eye], [0.2, eye], [0.16, eye]);
      for (const [x, y, t] of [[l, eye, 0.785], [l, top, -0.785], [r, top, 0.785], [r, eye, -0.785]]) pen.at(x, y, 1, (p) => {
        const out = y === top ? -1 : 1;
        part(p, sheet, lerpColor(blue, sheet.look.pale, 0.6), boxed(-0.075, -0.012, 0.15, 0.024, 0.006), MID);
        p.flat(steel, -0.07, out * 0.016 - 0.006, 0.14, 0.012);
      }, t);
      person(-0.52, 0, 0.44, 1, 'start', { child: true });
    },
  },
  { // Pedals turn a wheel of hands that scratches the back
    wide: 1.6,
    zoom: { at: [0.52, -0.2], spot: [0.05, -0.15], kind: 0 },
    draw({ pen, sheet, person }) {
      const { wood, steel, brass, red, white, ink, blue } = sheet;
      ground(pen, sheet, [-0.68, 0], [0.68, 0]);
      part(pen, sheet, wood, boxed(-0.5, -0.04, 0.84, 0.04, 0.012), MID, [-0.1, -0.04, 0.34, 0]);
      const [cx, cy] = [0.06, -0.17];
      const [bx, by] = [-0.36, -0.17];
      rod(pen, sheet, steel, 0.026, [cx, cy], [-0.05, -0.42]);
      rod(pen, sheet, steel, 0.026, [cx, cy], [0.26, -0.5], [0.3, -0.52]);
      rod(pen, sheet, steel, 0.026, [cx, cy], [cx, -0.04]);
      rod(pen, sheet, steel, 0.024, [bx, by], [bx, -0.04]);
      // Scratching wheel, driven by a belt
      const [sx, sy] = [-0.33, -0.63];
      rod(pen, sheet, steel, 0.024, [bx, by], [sx, sy]);
      for (const s of [-1, 1]) {
        pen.line(ink, 0.011, [bx + s * 0.035, by], [sx + s * 0.035, sy]);
        pen.line(ink, 0.011, [bx, by + s * 0.05], [cx, cy + s * 0.07]);
      }
      for (let i = 0; i < 6; i++) pen.at(sx, sy, 1, (p) => {
        p.line(ink, 0.02, [0, 0], [0, -0.1]);
        p.at(0, -0.09, 0.1, (q) => glove(q, sheet, i % 2 ? red : white));
      }, (i / 6) * TAU + 0.35);
      pulley(pen, sheet, sx, sy, 0.04);
      gear(pen, sheet, bx, by, 0.055, 9, steel);
      gear(pen, sheet, cx, cy, 0.08, 12, brass, 0.2);
      rod(pen, sheet, steel, 0.014, [cx - 0.055, cy + 0.075], [cx + 0.055, cy - 0.075]);
      part(pen, sheet, wood, (c) => c.ellipse(-0.06, -0.43, 0.1, 0.028, 0.1, 0, TAU), MID);
      person(0.0, 0.0, 0.82, 0, 'ride');
      part(pen, sheet, blue, round(0.3, -0.53, 0.02), MID);
      way(pen, sheet, [[-0.52, -0.68], [-0.49, -0.8], [-0.37, -0.85]]);
      way(pen, sheet, [[0.2, -0.13], [0.2, -0.05], [0.14, -0.07]]);
    },
  },
  { // The sun melts the ice, the bucket gets heavy, the spoon strikes the pan
    wide: 1.8,
    zoom: { at: [-0.14, -0.96], spot: [0.02, -0.56], kind: 7 },
    mark: [0.2, -1.0],
    draw({ pen, sheet, person }) {
      const { wood, steel, brass, red, blue, ink } = sheet;
      ground(pen, sheet, [-0.8, 0], [0.8, 0]);
      // A shelf with a slot
      rod(pen, sheet, wood, 0.026, [-0.72, 0], [-0.72, -0.76]);
      rod(pen, sheet, wood, 0.026, [-0.74, -0.76], [-0.34, -0.76]);
      const ice = lerpColor(blue, sheet.look.pale, 0.62);
      part(pen, sheet, ice, sided([-0.62, -0.78], [-0.42, -0.78], [-0.42, -0.95], [-0.62, -0.95]), MID, [-0.52, -0.95, -0.42, -0.78]);
      part(pen, sheet, lerpColor(ice, sheet.look.pale, 0.5), sided([-0.62, -0.95], [-0.42, -0.95], [-0.36, -1.0], [-0.55, -1.0]), MID);
      part(pen, sheet, lerpColor(ice, blue, 0.2), sided([-0.42, -0.95], [-0.36, -1.0], [-0.36, -0.83], [-0.42, -0.78]), MID);
      // The sun
      part(pen, sheet, brass, round(-0.74, -1.02, 0.06), MID);
      for (let i = 0; i < 9; i++) pen.line(brass, 0.014, polar(0.08, i * 0.7, -0.74, -1.02), polar(0.115, i * 0.7, -0.74, -1.02));
      for (const y of [-0.7, -0.63, -0.55]) pen.form(blue, (c) => {
        c.moveTo(-0.46, y - 0.026);
        c.quadraticCurveTo(-0.44, y + 0.012, -0.46, y + 0.012);
        c.quadraticCurveTo(-0.48, y + 0.012, -0.46, y - 0.026);
      }, 0);
      // The balance
      rod(pen, sheet, wood, 0.034, [0.02, 0], [0.02, -0.55]);
      for (const s of [-1, 1]) rod(pen, sheet, wood, 0.02, [0.02, -0.12], [0.02 + s * 0.13, 0]);
      const end = (x: number): Dot => [0.02 + x * 0.98, -0.56 - x * 0.2];
      rod(pen, sheet, brass, 0.024, end(-0.49), end(0.5));
      part(pen, sheet, steel, round(0.02, -0.56, 0.026), MID);
      const [hx, hy] = end(-0.49);
      cord(pen, sheet, [hx, hy], [hx, -0.33]);
      pen.arc(ink, 0.012, hx, -0.27, 0.06, Math.PI, TAU);
      part(pen, sheet, steel, sided([hx - 0.075, -0.27], [hx + 0.075, -0.27], [hx + 0.055, -0.13], [hx - 0.055, -0.13]), MID, [hx, -0.27, hx + 0.07, -0.13]);
      pen.disc(blue, hx, -0.268, 0.066, 0.014);
      way(pen, sheet, [[hx - 0.12, -0.3], [hx - 0.13, -0.2], [hx - 0.12, -0.08]]);
      // The spoon and the pan
      const [kx, ky] = end(0.5);
      part(pen, sheet, wood, (c) => c.ellipse(kx + 0.02, ky - 0.02, 0.045, 0.032, -0.6, 0, TAU), MID);
      rod(pen, sheet, wood, 0.024, [0.72, 0], [0.72, -1.04], [0.54, -1.04]);
      cord(pen, sheet, [0.56, -1.03], [0.56, -0.92]);
      part(pen, sheet, red, (c) => {
        c.moveTo(0.44, -0.76);
        c.lineTo(0.46, -0.9);
        c.quadraticCurveTo(0.56, -0.95, 0.66, -0.9);
        c.lineTo(0.68, -0.76);
        c.closePath();
      }, MID, [0.56, -0.92, 0.68, -0.76]);
      for (const s of [-1, 1]) for (const k of [0, 1]) pen.arc(red, 0.011, 0.56, -0.84, 0.15 + k * 0.04, s > 0 ? -0.45 : Math.PI - 0.1, s > 0 ? 0.1 : Math.PI + 0.45);
      way(pen, sheet, [[0.34, -0.52], [0.37, -0.6], [0.36, -0.68]]);
      person(0.4, 0, 0.6, 0, 'ears');
    },
  },
  { // The chair that goes for a walk
    wide: 1.5,
    zoom: { at: [-0.5, -0.84], spot: [-0.1, -0.33], kind: 0 },
    draw({ pen, sheet, person }) {
      const { wood, steel, brass, red, ink, blue } = sheet;
      ground(pen, sheet, [-0.64, 0], [0.64, 0]);
      const leg = (from: Dot, knee: Dot, to: Dot, tone: string) => {
        rod(pen, sheet, steel, 0.022, from, knee, to);
        part(pen, sheet, brass, round(...knee, 0.018), THIN * 1.5);
        part(pen, sheet, tone, (c) => {
          c.moveTo(to[0] - 0.035, to[1] - 0.04);
          c.lineTo(to[0] + 0.03, to[1] - 0.04);
          c.quadraticCurveTo(to[0] + 0.1, to[1] - 0.03, to[0] + 0.095, to[1]);
          c.lineTo(to[0] - 0.035, to[1]);
          c.closePath();
        }, MID);
      };
      leg([-0.12, -0.32], [-0.26, -0.24], [-0.3, -0.06], blue);
      leg([0.14, -0.32], [0.26, -0.22], [0.16, -0.0], blue);
      part(pen, sheet, wood, boxed(-0.24, -0.42, 0.48, 0.18, 0.02), MID, [0.1, -0.42, 0.24, -0.24]);
      gear(pen, sheet, 0.0, -0.33, 0.075, 12, brass);
      gear(pen, sheet, -0.135, -0.33, 0.05, 9, steel, 0.2);
      gear(pen, sheet, 0.135, -0.33, 0.05, 9, steel, 0.2);
      leg([-0.135, -0.3], [-0.12, -0.17], [-0.16, 0], red);
      leg([0.135, -0.3], [0.32, -0.2], [0.33, -0.05], red);
      rod(pen, sheet, wood, 0.028, [-0.22, -0.42], [-0.3, -0.86]);
      part(pen, sheet, red, (c) => {
        c.moveTo(-0.33, -0.88);
        c.lineTo(-0.24, -0.9);
        c.lineTo(-0.17, -0.5);
        c.lineTo(-0.24, -0.48);
        c.closePath();
      }, MID, [-0.24, -0.9, -0.17, -0.48]);
      part(pen, sheet, red, boxed(-0.24, -0.47, 0.48, 0.055, 0.025), MID);
      person(-0.08, -0.22, 0.76, 0, 'sit');
      rod(pen, sheet, steel, 0.016, [0.0, -0.33], [0.13, -0.45], [0.13, -0.54]);
      part(pen, sheet, brass, round(0.13, -0.56, 0.022), MID);
      way(pen, sheet, [[0.2, -0.64], [0.28, -0.6], [0.29, -0.5]]);
      way(pen, sheet, [[0.4, -0.13], [0.48, -0.17], [0.55, -0.11]]);
      // A small dog has to come along
      const coat = lerpColor(wood, sheet.look.pale, 0.4);
      pen.curve(ink, 0.012, [[0.12, -0.5], [0.34, -0.42], [0.5, -0.24]]);
      for (const x of [0.44, 0.49, 0.58, 0.62]) pen.line(ink, 0.024, [x, -0.08], [x + (x < 0.5 ? -0.02 : 0.02), -0.005]);
      part(pen, sheet, coat, (c) => c.ellipse(0.53, -0.11, 0.1, 0.05, 0, 0, TAU), MID, [0.53, -0.11, 0.63, -0.06]);
      part(pen, sheet, coat, (c) => c.ellipse(0.62, -0.19, 0.055, 0.045, 0.2, 0, TAU), MID);
      part(pen, sheet, ink, (c) => c.ellipse(0.585, -0.18, 0.016, 0.035, 0.2, 0, TAU), THIN);
      pen.disc(ink, 0.63, -0.2, 0.007);
    },
  },
  { // Lazy tongs give flowers over any distance
    wide: 1.9,
    zoom: { at: [-0.02, -0.9], spot: [0.02, -0.52], kind: 5 },
    draw({ pen, sheet, person }) {
      const { wood, steel, brass, red, white, green, blue, ink } = sheet;
      ground(pen, sheet, [-0.86, 0], [0.86, 0]);
      person(-0.76, 0, 0.74, 0, 'crank');
      rod(pen, sheet, wood, 0.03, [-0.3, 0], [-0.3, -0.46]);
      for (const s of [-1, 1]) rod(pen, sheet, wood, 0.02, [-0.3, -0.1], [-0.3 + s * 0.12, 0]);
      const [y, h, step] = [-0.5, 0.085, 0.125];
      const x0 = -0.42;
      const n = 6;
      // Two sets of bars, crossed. When the handles close, the far end runs away.
      for (const s of [-1, 1]) for (let i = 0; i < n; i++) {
        const up = (i % 2 ? 1 : -1) * s;
        const [xa, xb] = [x0 + i * step, x0 + (i + 1) * step];
        rod(pen, sheet, s > 0 ? brass : steel, 0.018, [xa, y - up * h], [xb, y + up * h]);
      }
      for (let i = 0; i < n; i++) part(pen, sheet, white, round(x0 + (i + 0.5) * step, y, 0.012), THIN * 1.3);
      for (const s of [-1, 1]) {
        rod(pen, sheet, wood, 0.024, [x0, y + s * h], [x0 - 0.1, y + s * (h - 0.05)]);
      }
      const end = x0 + n * step;
      for (const s of [-1, 1]) rod(pen, sheet, brass, 0.016, [end, y + s * h], [end + 0.05, y]);
      // Flowers
      for (const [i, [dx, dy]] of [[0.06, -0.16], [0.12, -0.12], [0.02, -0.12], [0.09, -0.07]].entries()) {
        pen.curve(green, 0.014, [[end + 0.05, y + 0.02], [end + 0.05 + dx * 0.4, y + dy * 0.6], [end + 0.03 + dx, y + dy - 0.02]]);
        for (let k = 0; k < 5; k++) part(pen, sheet, [red, white, blue, red][i], (c) => c.ellipse(...polar(0.026, k * 1.256 + i, end + 0.03 + dx, y + dy - 0.02), 0.02, 0.016, k * 1.256 + i, 0, TAU), THIN * 1.2);
        part(pen, sheet, brass, round(end + 0.03 + dx, y + dy - 0.02, 0.014), THIN);
      }
      part(pen, sheet, white, sided([end + 0.0, y - 0.05], [end + 0.13, y - 0.02], [end + 0.05, y + 0.1]), MID, [end + 0.05, y - 0.05, end + 0.13, y + 0.1]);
      way(pen, sheet, [[-0.2, -0.32], [0.1, -0.29], [0.36, -0.32]]);
      way(pen, sheet, [[x0 - 0.14, y - 0.14], [x0 - 0.15, y - 0.09], [x0 - 0.13, y - 0.05]]);
      person(0.7, 0, 0.74, 1, 'start', { mirror: true });
      pen.line(ink, THIN, [end, y], [end + 0.02, y]);
    },
  },
];

const MOTIF_HEART = (x: number, y: number, s: number): Trace => (c) => {
  c.moveTo(x, y + s * 0.8);
  c.bezierCurveTo(x - s * 1.3, y, x - s * 0.7, y - s, x, y - s * 0.35);
  c.bezierCurveTo(x + s * 0.7, y - s, x + s * 1.3, y, x, y + s * 0.8);
};

/** The round window that enlarges one part. It has a radius of one. */
function enlarged(pen: Pen, sheet: Sheet, kind: number) {
  const { brass, steel, red, wood, ink, white } = sheet;
  if (kind === 0) {
    gear(pen, sheet, -0.62, 0.3, 0.72, 12, brass, 0.1);
    gear(pen, sheet, 0.6, -0.26, 0.66, 11, steel, 0.33);
  } else if (kind === 1) {
    pen.line(ink, 0.2, [-0.44, 0.9], [-0.44, 0.0]);
    pen.line(ink, 0.2, [0.44, 0.9], [0.44, 0.0]);
    part(pen, sheet, brass, round(0, -0.05, 0.5), 0.08, [0, -0.05, 0.5, 0.5]);
    part(pen, sheet, sheet.paper, round(0, -0.05, 0.22), 0.06);
    pen.disc(ink, 0, -0.05, 0.08);
    for (const s of [-1, 1]) pen.line(red, 0.11, [s * 0.44, 0.9], [s * 0.44, 0.0]);
    pen.stroke(red, 0.11, (c) => c.arc(0, -0.05, 0.46, Math.PI, TAU));
    part(pen, sheet, wood, boxed(-0.1, -1.1, 0.2, 0.62), 0.07);
  } else if (kind === 2) {
    part(pen, sheet, steel, boxed(-0.13, -1.1, 0.26, 0.72), 0.08);
    part(pen, sheet, brass, boxed(-0.42, -0.42, 0.84, 0.16, 0.05), 0.08);
    part(pen, sheet, brass, (c) => c.ellipse(0, 0.26, 0.4, 0.52, 0, 0, TAU), 0.08, [0, 0, 0.4, 0.78]);
    part(pen, sheet, white, round(0, 0.38, 0.16), 0.07);
    way(pen, sheet, [[0.58, 0.72], [0.68, 0.36], [0.56, 0.02]]);
  } else if (kind === 7) {
    part(pen, sheet, wood, boxed(-0.2, -0.1, 0.4, 1.2), 0.08, [0, 0, 0.2, 1]);
    pen.line(ink, 0.42, [-1.1, 0.24], [1.1, -0.24]);
    pen.line(brass, 0.29, [-1.1, 0.24], [1.1, -0.24]);
    part(pen, sheet, steel, round(0, 0, 0.27), 0.08);
    pen.line(ink, 0.07, [-0.12, 0.1], [0.12, -0.1]);
    way(pen, sheet, [[-0.62, -0.5], [0, -0.68], [0.6, -0.6]]);
  } else if (kind === 3) {
    part(pen, sheet, steel, boxed(-0.2, -1.1, 0.4, 2.2), 0.08);
    for (let i = -5; i <= 5; i++) pen.line(ink, 0.05, [-0.25, i * 0.2 + 0.1], [0.25, i * 0.2]);
    part(pen, sheet, brass, (c) => {
      c.moveTo(-0.55, -0.2);
      c.lineTo(0.55, -0.2);
      c.lineTo(0.55, 0.22);
      c.lineTo(-0.55, 0.22);
      c.closePath();
    }, 0.08, [0, -0.2, 0.55, 0.22]);
    for (const x of [-0.2, 0.2]) pen.line(ink, 0.04, [x, -0.2], [x, 0.22]);
  } else if (kind === 4) {
    part(pen, sheet, steel, sided([-0.9, -0.8], [0.9, -0.8], [0.26, 0.1], [0.26, 0.9], [-0.26, 0.9], [-0.26, 0.1]), 0.08, [0, -0.8, 0.8, 0.9]);
    part(pen, sheet, sheet.blue, (c) => c.ellipse(0, -0.52, 0.66, 0.12, 0, 0, TAU), 0.06);
    way(pen, sheet, [[0, -0.36], [0, 0.1], [0, 0.6]], white);
  } else if (kind === 5) {
    pen.line(ink, 0.34, [-0.8, -0.5], [0.8, 0.5]);
    pen.line(brass, 0.24, [-0.8, -0.5], [0.8, 0.5]);
    pen.line(ink, 0.34, [-0.8, 0.5], [0.8, -0.5]);
    pen.line(steel, 0.24, [-0.8, 0.5], [0.8, -0.5]);
    part(pen, sheet, white, round(0, 0, 0.17), 0.07);
    pen.line(ink, 0.05, [-0.09, -0.06], [0.09, 0.06]);
  } else {
    // The back of a head, as the mirror shows it
    part(pen, sheet, wood, round(0, 0.0, 0.52, 0.56), 0.08, [0, -0.3, 0.52, 0.56]);
    for (const s of [-1, 1]) part(pen, sheet, lerpColor(wood, sheet.look.pale, 0.6), round(s * 0.56, 0.08, 0.1, 0.15), 0.06);
    pen.curve(lerpColor(wood, sheet.look.pale, 0.35), 0.05, [[-0.04, -0.26], [0.1, -0.2], [0.08, -0.04], [-0.08, -0.06], [-0.1, -0.2]]);
    part(pen, sheet, red, (c) => {
      c.moveTo(-0.7, 1.1);
      c.quadraticCurveTo(-0.6, 0.6, 0, 0.6);
      c.quadraticCurveTo(0.6, 0.6, 0.7, 1.1);
      c.closePath();
    }, 0.08);
  }
}

/** Parts pulled apart along their axis */
function exploded(pen: Pen, sheet: Sheet, wide: number, order: number) {
  const { ink, steel, brass, red, white } = sheet;
  const { ctx } = pen;
  ctx.save();
  ctx.setLineDash([0.05, 0.02, 0.01, 0.02]);
  pen.line(withAlpha(ink, 0.75), THIN, [-wide / 2, 0], [wide / 2, 0]);
  ctx.restore();
  const items: ((x: number) => void)[] = [
    (x) => {
      part(pen, sheet, steel, boxed(x - 0.07, -0.012, 0.11, 0.024), THIN * 1.5);
      part(pen, sheet, steel, boxed(x + 0.03, -0.032, 0.03, 0.064, 0.008), THIN * 1.5, [x + 0.045, -0.03, x + 0.06, 0.03]);
      for (let i = 0; i < 4; i++) pen.line(ink, THIN, [x - 0.06 + i * 0.018, 0.012], [x - 0.052 + i * 0.018, -0.012]);
    },
    (x) => {
      part(pen, sheet, white, (c) => c.ellipse(x, 0, 0.016, 0.042, 0, 0, TAU), THIN * 1.5);
      pen.disc(ink, x, 0, 0.006, 0.016);
    },
    (x) => gear(pen, sheet, x, 0, 0.05, 9, brass),
    (x) => spring(pen, sheet, [x - 0.06, 0], [x + 0.06, 0], 5, 0.026),
    (x) => part(pen, sheet, red, sided([x - 0.032, -0.02], [x, -0.04], [x + 0.032, -0.02], [x + 0.032, 0.02], [x, 0.04], [x - 0.032, 0.02]), THIN * 1.5, [x, -0.04, x + 0.032, 0.04]),
    (x) => pulley(pen, sheet, x, 0, 0.042),
  ];
  const count = Math.max(4, Math.floor(wide / 0.19));
  for (let i = 0; i < count; i++) items[(i + order) % items.length](-wide / 2 + ((i + 0.5) / count) * wide);
}

// scheme-mode: semantic — bg is the paper, foregrounds for washes, clothes and arrows
export const uselessInventionSheets: PatternGenerator = {
  name: 'useless-invention-sheets',
  displayName: 'Useless Invention Sheets',
  description:
    'Careful sheets of drawings for machines that nobody needs: an automatic hat lifter, a soup cooler with nine fans, shoes for uphill, a sneeze catcher and a box that switches itself off, tried out by test persons with doubts.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const machineSize = getParam(options, paramDefs, 'machineSize');
    const detail = getParam(options, paramDefs, 'detail');
    const optimism = getParam(options, paramDefs, 'optimism');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.375, 104);
    const [slideX, slideY, firstMachine, machineStep, firstPaper] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const down = 1.5;
    const gap = 0.07;
    const paints = single ? [look.brights[1], look.brights[0], look.brights[2]] : look.brights.map((color) => vivid(look, color));
    const tone = (level: number) => toned(look, look.brights[0], level);
    const drawn = night ? lerpColor(ink, pale, 0.86) : lerpColor(ink, pale, 0.04);
    const wash = (hue: number, level: number, plain: number) => (single ? tone(plain) : near(look, hue, night ? level * 0.8 : level));
    const total = MACHINES.reduce((sum, { wide }) => sum + wide + gap, 0);
    const stride = 1 + Math.floor(machineStep * (MACHINES.length - 1));
    const order = MACHINES.map((_, i) => (i * stride) % MACHINES.length);

    // The board behind the sheets
    pen.flat(single ? tone(night ? 0.3 : 0.5) : near(look, 28, night ? 0.3 : 0.44), -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const offY = (slideY - 0.5) * down * 0.5 + 0.38;
    for (let row = Math.floor((-halfY - offY - 0.3) / down); row <= Math.ceil((halfY - offY + 1.2) / down); row++) {
      const y = offY + row * down;
      // Every row starts at another sheet of the same long series
      const start = (slideX + firstMachine * 3 + row * 0.382) * total;
      let k = Math.floor((-halfX + start) / total) * MACHINES.length;
      let x = Math.floor((-halfX + start) / total) * total - start;
      for (; x < halfX; k++) {
        const index = order[wrap(k, MACHINES.length)];
        const machine = MACHINES[index];
        const { wide } = machine;
        const middle = x + wide / 2;
        x += wide + gap;
        if (x < -halfX) continue;
        const luck = rolls(placeAt(row, k), 8);
        const tint = paints[wrap(k + row + Math.floor(firstPaper * paints.length), paints.length)];
        const paper = night
          ? lerpColor(bg, single ? tone(0.24) : toned(look, tint, 0.24), 0.75)
          : lerpColor(lerpColor(bg, pale, 0.5), single ? tone(0.8) : toned(look, tint, 0.76), luck[0] < 0.45 ? 0.16 : 0.42);
        const sheet: Sheet = {
          look,
          paper,
          ink: drawn,
          paints,
          brass: wash(46, 0.72, 0.74),
          red: wash(6, 0.52, night ? 0.6 : 0.38),
          wood: wash(28, 0.5, 0.5),
          steel: lerpColor(ink, pale, night ? 0.5 : 0.76),
          blue: wash(212, 0.5, night ? 0.44 : 0.56),
          green: wash(130, 0.52, 0.46),
          white: night ? lerpColor(ink, pale, 0.8) : pale,
          detail,
        };
        pen.at(middle, y, 1, (p) => {
          const [l, t, w, h] = [-wide / 2, -1.2, wide, down - gap];
          p.flat(withAlpha(ink, 0.3), l + 0.015, t + 0.022, w, h, 0.01);
          p.box(paper, l, t, w, h, 0.01, 0.012);
          p.stroke(drawn, 0.012, (c) => c.rect(l + 0.04, t + 0.04, w - 0.08, h - 0.08));
          p.stroke(drawn, THIN * 0.8, (c) => c.rect(l + 0.055, t + 0.055, w - 0.11, h - 0.11));
          for (const sx of [-1, 1]) for (const sy of [0, 1]) {
            const [cx, cy] = [sx * (w / 2 - 0.0475), t + 0.0475 + sy * (h - 0.095)];
            p.form(paper, round(cx, cy, 0.03), 0.012, drawn);
            p.disc(tint, cx, cy, 0.014);
          }
          // A mark of approval, or a stain of coffee
          const [mx, my] = machine.mark ?? [machine.zoom.at[0] < 0 ? w / 2 - 0.19 : -w / 2 + 0.19, t + 0.19];
          const joy = optimism * 1.15 > luck[1];
          if (joy) p.at(mx, my, 1, (q) => {
            q.poly(sheet.red, Array.from({ length: 28 }, (_, i) => polar(i % 2 ? 0.095 : 0.08, (i / 28) * TAU)), 0);
            q.stroke(paper, 0.009, (c) => c.arc(0, 0, 0.066, 0, TAU));
            if (luck[2] < 0.34) q.form(paper, MOTIF_HEART(0, 0.0, 0.036), 0);
            else if (luck[2] < 0.67) q.poly(paper, Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.02 : 0.046, (i / 10) * TAU - Math.PI / 2)), 0);
            else {
              for (const s of [-1, 1]) q.disc(paper, s * 0.019, -0.014, 0.007, 0.01);
              q.arc(paper, 0.01, 0, 0.002, 0.03, 0.2, Math.PI - 0.2);
            }
          }, (luck[3] - 0.5) * 0.7);
          else p.at(mx + 0.02, my + 0.04, 1, (q) => {
            const coffee = withAlpha(sheet.wood, 0.45);
            q.stroke(coffee, 0.016, (c) => c.arc(0, 0, 0.1, 0.4, 5.6));
            q.stroke(coffee, 0.007, (c) => c.arc(0.004, 0, 0.084, 1.2, 6.4));
            q.disc(coffee, -0.13, 0.07, 0.012);
          });

          p.at(0, 0, machineSize, (q) => {
            machine.draw({
              pen: q,
              sheet,
              person(px, py, size, who, pose, { mirror = false, mood, hat = 'none', chest, child = false } = {}) {
                const own = guestAt(row, k, who);
                const wear = wearOf(look, own, paper, paints);
                const [doubt, hatRoll] = rolls(own, 2);
                wear.hat = hat === 'none' && hatRoll < 0.2 && index !== 0 && index !== 7 ? 'cap' : hat;
                wear.child = child;
                if (child && wear.style === 6) wear.style = 5;
                const happy = doubt < optimism;
                const plan: Pose = POSES[pose];
                q.at(px, py, size, (r) => drawPerson(r, wear, { ...plan, mood: mood ?? plan.mood ?? (happy ? 'laugh' : doubt < 0.7 ? 'puff' : 'open') }, { chest }), 0, mirror, 0.022);
                if (happy || mood === 'sleep') return;
                // Drops of doubt
                const [hx, hy] = [px + (mirror ? -1 : 1) * plan.neck[0] * size, py + (plan.neck[1] - 0.27) * size];
                for (const s of [-1, 1]) q.form(sheet.blue, (c) => {
                  const [dx, dy] = [hx - (mirror ? -1 : 1) * (0.1 + (s > 0 ? 0.045 : 0)), hy + (s > 0 ? 0.05 : 0)];
                  c.moveTo(dx, dy - 0.022);
                  c.quadraticCurveTo(dx + 0.02, dy + 0.013, dx, dy + 0.013);
                  c.quadraticCurveTo(dx - 0.02, dy + 0.013, dx, dy - 0.022);
                }, THIN * 1.2, drawn);
              },
            });
            if (detail < 0.42) return;
            const { at: [zx, zy], spot, kind } = machine.zoom;
            const r = 0.125;
            const a = Math.atan2(spot[1] - zy, spot[0] - zx);
            q.stroke(drawn, THIN, (c) => c.arc(spot[0], spot[1], 0.05, 0, TAU));
            q.line(drawn, THIN, polar(r, a, zx, zy), polar(-0.05, a, ...spot));
            q.form(paper, round(zx, zy, r), 0);
            q.clip(round(zx, zy, r), () => q.at(zx, zy, r, (z) => enlarged(z, sheet, kind)));
            q.stroke(drawn, 0.016, (c) => c.arc(zx, zy, r, 0, TAU));
          });
          if (detail > 0.25) p.at(0, 0.14, 1, (q) => exploded(q, sheet, (wide - 0.3) * (0.55 + detail * 0.45), Math.floor(luck[4] * 6)));
        });
      }
    }
    ctx.restore();
  },
};
