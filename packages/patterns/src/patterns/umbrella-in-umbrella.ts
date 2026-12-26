import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'umbrellaSize', label: 'Umbrella Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'levels', label: 'Levels', min: 2, max: 4, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'rain', label: 'Rain', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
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
  /** Another head instead of a human one, with a radius of one */
  mask?: (pen: Pen) => void;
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
    if (extra.mask) extra.mask(head);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Animals ─────────

type Beast = 'cat' | 'mouse' | 'bear' | 'rabbit' | 'dog' | 'frog' | 'pig' | 'fox' | 'goat';

/** The head of an animal from the front, with a radius of one */
function beastHead(pen: Pen, kind: Beast, fur: string, mood: Mood = 'smile') {
  const { look } = pen;
  const dark = distinct(fur, [look.ink, look.pale], 90);
  const soft = lerpColor(fur, look.pale, 0.55);
  const pink = lerpColor(near(look, 355, 0.62), look.pale, 0.2);
  const eyes = (gap: number, y: number, r = 0.13) => {
    for (const side of [-1, 1]) {
      if (mood === 'shut' || mood === 'laugh') pen.arc(dark, 0.11, side * gap, y + 0.08, 0.17, Math.PI + 0.2, TAU - 0.2);
      else if (mood === 'sleep') pen.arc(dark, 0.11, side * gap, y - 0.06, 0.17, 0.2, Math.PI - 0.2);
      else pen.disc(dark, side * gap, y, r, r * 1.3);
    }
  };
  const mouth = (y: number, w = 0.24) => {
    if (mood === 'open') pen.disc(dark, 0, y + 0.14, 0.14, 0.18);
    else if (mood === 'laugh') pen.form(dark, (c) => {
      c.moveTo(-w, y);
      c.quadraticCurveTo(0, y + 0.08, w, y);
      c.quadraticCurveTo(0, y + 0.56, -w, y);
    }, 0);
    else if (mood === 'puff') pen.line(dark, 0.09, [-0.1, y + 0.1], [0.1, y + 0.1]);
    else for (const side of [-1, 1]) pen.arc(dark, 0.08, side * w * 0.5, y, w * 0.5, 0.1, Math.PI - 0.1);
  };
  if (kind === 'frog') {
    for (const side of [-1, 1]) pen.ball(fur, side * 0.52, -0.62, 0.42);
    pen.ball(fur, 0, 0.06, 1.16, 0.86);
    pen.disc(fur, 0, -0.3, 0.8, 0.4);
    pen.disc(soft, 0, 0.5, 0.78, 0.36);
    for (const side of [-1, 1]) {
      if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(dark, 0.11, side * 0.52, -0.62, 0.2, mood === 'sleep' ? 0.2 : Math.PI + 0.2, mood === 'sleep' ? Math.PI - 0.2 : TAU - 0.2);
      else {
        pen.disc(lerpColor(near(look, 48, 0.76), look.pale, 0.3), side * 0.52, -0.64, 0.27);
        pen.disc(look.ink, side * 0.5, -0.62, 0.12, 0.2);
      }
      pen.disc(lerpColor(fur, pink, 0.6), side * 0.82, 0.16, 0.16, 0.12);
    }
    if (mood === 'open' || mood === 'laugh') mouth(0.2, 0.46);
    else pen.arc(dark, 0.09, 0, -0.32, 0.72, 0.3, Math.PI - 0.3);
    return;
  }
  if (kind === 'rabbit') for (const side of [-1, 1]) {
    pen.at(side * 0.4, -0.7, 1, (ear) => {
      ear.ball(fur, 0, -0.72, 0.27, 0.84);
      ear.disc(pink, 0, -0.66, 0.12, 0.6);
    }, side * 0.16);
  } else if (kind === 'mouse') for (const side of [-1, 1]) {
    pen.ball(fur, side * 0.86, -0.72, 0.62);
    pen.disc(pink, side * 0.86, -0.7, 0.4);
  } else if (kind === 'bear') for (const side of [-1, 1]) {
    pen.ball(fur, side * 0.72, -0.72, 0.38);
    pen.disc(soft, side * 0.72, -0.7, 0.2);
  } else if (kind === 'cat' || kind === 'fox' || kind === 'pig') for (const side of [-1, 1]) {
    const high = kind === 'pig' ? -1.12 : -1.42;
    pen.poly(fur, [[side * 0.98, -0.2], [side * 0.92, high], [side * 0.2, -0.8]]);
    pen.facet(kind === 'fox' ? dark : pink, [side * 0.86, -0.56], [side * 0.84, high * 0.84], [side * 0.46, -0.76]);
  } else if (kind === 'goat') for (const side of [-1, 1]) {
    pen.limb(near(look, 38, 0.5), [[side * 0.32, -0.8], [side * 0.5, -1.3], [side * 0.86, -1.5]], [0.17, 0.13, 0.04]);
    pen.limb(fur, [[side * 0.8, -0.4], [side * 1.4, -0.2]], [0.2, 0.08]);
  }
  if (kind === 'fox') {
    pen.blob(fur, [[0, -0.92], [0.82, -0.66], [1.08, 0], [0.56, 0.56], [0, 1.04], [-0.56, 0.56], [-1.08, 0], [-0.82, -0.66]]);
    for (const side of [-1, 1]) pen.blob(look.pale, [[side * 0.1, 0.3], [side * 0.6, 0.02], [side * 0.98, 0.1], [side * 0.54, 0.56], [side * 0.04, 0.98]], 0);
  } else if (kind === 'goat') pen.blob(fur, [[0, -0.95], [0.66, -0.7], [0.72, 0], [0.5, 0.66], [0, 0.96], [-0.5, 0.66], [-0.72, 0], [-0.66, -0.7]]);
  else pen.ball(fur, 0, 0, 1, 0.92);
  if (kind === 'dog') for (const side of [-1, 1]) pen.blob(deep(look, fur, 0.4), [[side * 0.6, -0.86], [side * 1.05, -0.6], [side * 1.3, 0.2], [side * 1.04, 0.6], [side * 0.82, 0.1]]);
  if (kind === 'bear' || kind === 'dog') pen.disc(soft, 0, 0.36, 0.46, 0.38);
  if (kind === 'goat') pen.disc(soft, 0, 0.56, 0.38, 0.32);
  if (kind === 'cat') for (const x of [-0.26, 0, 0.26]) pen.line(deep(look, fur, 0.45), 0.09, [x, -0.84], [x * 0.8, -0.54]);
  eyes(kind === 'pig' || kind === 'goat' ? 0.44 : 0.4, kind === 'goat' ? -0.24 : -0.1);
  if (kind === 'pig') {
    pen.ball(lerpColor(fur, pink, 0.5), 0, 0.26, 0.36, 0.26, 0, 0.06);
    for (const side of [-1, 1]) pen.disc(dark, side * 0.13, 0.26, 0.06, 0.1);
    mouth(0.6, 0.2);
    return;
  }
  const nose = kind === 'fox' ? 0.8 : kind === 'goat' ? 0.44 : 0.2;
  pen.form(kind === 'cat' || kind === 'mouse' || kind === 'rabbit' ? deep(look, pink, 0.2) : dark, (c) => c.ellipse(0, nose, 0.16, 0.11, 0, 0, TAU), 0);
  if (kind !== 'fox') mouth(nose + 0.16);
  if (kind === 'rabbit') pen.flat(look.pale, -0.11, nose + 0.26, 0.22, 0.2, 0.04);
  if ((kind === 'cat' || kind === 'mouse') && pen.pixel > 10) for (const side of [-1, 1]) for (const dy of [0.24, 0.44]) pen.line(dark, 0.045, [side * 0.6, dy], [side * 1.3, dy + (dy - 0.34) * 0.8]);
  if (kind === 'goat') pen.blob(soft, [[-0.2, 0.86], [0.2, 0.86], [0.06, 1.4]], 0.04);
}

/** Clothes for an animal that stands and works like a person */
const furred = (wear: Wear, fur: string): Wear => ({ ...wear, skin: fur, hat: 'none', shoe: fur });

/** A goose from the side, about one unit high, standing on y = 0 */
function drawGoose(pen: Pen, body: string, beak: string, wing: 'folded' | 'spread' = 'folded', reach = 0) {
  const { look } = pen;
  for (const x of [-0.06, 0.08]) {
    pen.line(beak, 0.04, [x, -0.2], [x + 0.01, 0]);
    pen.facet(beak, [x - 0.03, 0.01], [x + 0.12, 0.01], [x + 0.01, -0.06]);
  }
  pen.blob(body, [[-0.5, -0.5], [-0.3, -0.46], [0, -0.56], [0.24, -0.46], [0.28, -0.26], [0.06, -0.12], [-0.22, -0.18]]);
  const head: Dot = [0.3 + reach * 0.3, -0.94 + reach * 0.3];
  pen.limb(body, [[0.16, -0.36], [0.24 + reach * 0.1, -0.62 + reach * 0.1], head], [0.12, 0.065, 0.07]);
  pen.disc(body, 0.12, -0.38, 0.13);
  pen.ball(body, head[0], head[1], 0.09, 0.08);
  pen.poly(beak, [[head[0] + 0.07, head[1] - 0.045], [head[0] + 0.24, head[1] + 0.02], [head[0] + 0.07, head[1] + 0.055]]);
  pen.disc(distinct(body, [look.ink, look.pale], 90), head[0] + 0.02, head[1] - 0.02, 0.02);
  const feather = lerpColor(body, look.ink, 0.16);
  if (wing === 'folded') pen.blob(feather, [[-0.36, -0.44], [-0.02, -0.48], [0.12, -0.34], [-0.08, -0.24]]);
  else pen.blob(feather, [[0.06, -0.44], [-0.06, -0.74], [-0.34, -1.02], [-0.36, -0.82], [-0.44, -0.74], [-0.34, -0.62], [-0.3, -0.46], [-0.12, -0.36]]);
}

// ── Umbrellas. The rim is one unit wide to each side, its middle lies at the origin. ─────────

interface Cloth {
  color: string;
  mark: string;
  third: string;
  kind: number;
}

const RIBS = 6;
const HIGH = 0.72;
/** A place on the canopy: across from -1 to 1, up from the rim (0) to the tip (1) */
const onCanopy = (across: number, up: number): Dot => [Math.sin(across * Math.PI * 0.5) * Math.cos(up * Math.PI * 0.5), -HIGH * Math.sin(up * Math.PI * 0.5) - (1 - Math.abs(across)) * 0.03 * (1 - up)];
const ribAt = (i: number) => (i / RIBS) * 2 - 1;

const canopy = (c: Ctx) => {
  c.moveTo(-1, 0);
  c.bezierCurveTo(-0.98, -0.46, -0.5, -HIGH, 0, -HIGH);
  c.bezierCurveTo(0.5, -HIGH, 0.98, -0.46, 1, 0);
  for (let i = RIBS; i > 0; i--) {
    const [a, b] = [onCanopy(ribAt(i), 0)[0], onCanopy(ribAt(i - 1), 0)[0]];
    c.quadraticCurveTo((a + b) / 2, -0.17, b, 0);
  }
  c.closePath();
};

/** The field between two ribs */
const panel = (pen: Pen, color: string, i: number, from = -0.1, to = 1) => {
  const [a, b] = [ribAt(i), ribAt(i + 1)];
  const steps = [0, 0.33, 0.66, 1].map((t) => mix(from, to, t));
  pen.facet(color, ...steps.map((up) => onCanopy(a, up)), ...steps.slice().reverse().map((up) => onCanopy(b, up)));
};

const ring = (pen: Pen, color: string, from: number, to: number) => {
  const line = (up: number, back: boolean) => Array.from({ length: 13 }, (_, i): Dot => onCanopy(((back ? 12 - i : i) / 12) * 2 - 1, up));
  pen.facet(color, ...line(from, false), ...line(to, true));
};

const star = (r: number, points = 5, inner = 0.45): Dot[] => Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, (i / points - 0.5) * Math.PI));

const heart = (c: Ctx, r: number) => {
  c.moveTo(0, r);
  c.bezierCurveTo(-r * 1.7, -r * 0.1, -r * 0.9, -r * 1.3, 0, -r * 0.5);
  c.bezierCurveTo(r * 0.9, -r * 1.3, r * 1.7, -r * 0.1, 0, r);
};

/** Something small in every field, in two rows */
const scatter = (pen: Pen, draw: (p: Pen, i: number) => void) => {
  for (let i = 0; i < RIBS; i++) {
    const across = (ribAt(i) + ribAt(i + 1)) / 2;
    const slim = Math.max(0.4, Math.cos(across * 1.3));
    pen.at(...onCanopy(across, 0.3), slim, (p) => draw(p, i), across * 0.5);
    if (i % 2) pen.at(...onCanopy(across * 0.9, 0.68), slim * 0.66, (p) => draw(p, i + 1), across * 0.4);
  }
};

const CLOTHS: readonly ((pen: Pen, cloth: Cloth) => void)[] = [
  // Every second field
  (pen, { mark }) => [0, 2, 4].forEach((i) => panel(pen, mark, i)),
  // Rings
  (pen, { mark, third }) => {
    ring(pen, mark, -0.1, 0.16);
    ring(pen, third, 0.36, 0.52);
    ring(pen, mark, 0.72, 1);
  },
  (pen, { mark }) => scatter(pen, (p) => p.disc(mark, 0, 0, 0.12)),
  (pen, { mark }) => scatter(pen, (p) => p.poly(mark, star(0.17), 0)),
  (pen, { mark }) => scatter(pen, (p) => p.form(mark, (c) => heart(c, 0.13), 0)),
  // Checks
  (pen, { mark }) => {
    for (let i = 0; i < RIBS; i++) for (let k = 0; k < 4; k++) if ((i + k) % 2) panel(pen, mark, i, k / 4 - (k ? 0 : 0.1), (k + 1) / 4);
  },
  // Zigzag
  (pen, { mark, third }) => {
    [mark, third, mark].forEach((color, k) => pen.line(color, 0.09, ...Array.from({ length: RIBS * 2 + 1 }, (_, i): Dot => onCanopy(i / RIBS - 1, 0.12 + k * 0.25 + (i % 2) * 0.14))));
  },
  // A melon
  (pen, { mark, third }) => {
    ring(pen, mark, -0.12, 0.12);
    ring(pen, third, 0.12, 0.2);
    for (let i = 0; i < 9; i++) pen.at(...onCanopy((i % 5) * 0.4 - 0.8 + (i > 4 ? 0.2 : 0), i > 4 ? 0.66 : 0.38), 1, (p) => p.disc(pen.look.ink, 0, 0, 0.03, 0.055));
  },
  // Large flowers
  (pen, { mark, third }) => scatter(pen, (p) => {
    for (let i = 0; i < 5; i++) p.disc(mark, ...polar(0.095, i * TAU * 0.2), 0.075);
    p.disc(third, 0, 0, 0.065);
  }),
  // Scales
  (pen, { mark, color }) => {
    for (let k = 3; k >= 0; k--) for (let i = 0; i < 7; i++) {
      const [x, y] = onCanopy((i - 3 + (k % 2) * 0.5) * 0.31, 0.12 + k * 0.22);
      pen.disc(mark, x, y + 0.03, 0.15 - k * 0.012, 0.13);
      pen.disc(color, x, y + 0.045, 0.1 - k * 0.01, 0.085);
    }
  },
  // One wide field with a moon in it
  (pen, { mark, third, color }) => {
    ring(pen, third, -0.1, 0.12);
    pen.disc(mark, -0.12, -0.42, 0.2);
    pen.disc(color, -0.04, -0.47, 0.17);
    for (const [x, y] of [[0.36, -0.44], [0.6, -0.24], [-0.6, -0.26], [0.2, -0.24]]) pen.at(x, y, 1, (p) => p.poly(mark, star(0.075), 0));
  },
  // Waves
  (pen, { mark, third }) => {
    [0.1, 0.36, 0.62].forEach((up, k) => pen.curve(k === 1 ? third : mark, 0.085, Array.from({ length: 13 }, (_, i): Dot => onCanopy(i / 6 - 1, up + (i % 2) * 0.12))));
  },
  // A cat's face looks down from it
  (pen, { mark }) => {
    for (const s of [-1, 1]) {
      pen.facet(mark, [s * 0.2, -0.62], [s * 0.52, -0.62], [s * 0.5, -0.42]);
      pen.disc(mark, s * 0.28, -0.34, 0.06, 0.1);
      for (const y of [-0.22, -0.13]) pen.line(mark, 0.03, [s * 0.36, y], [s * 0.72, y - 0.05 + (y + 0.2) * 0.8]);
    }
    pen.facet(mark, [-0.07, -0.25], [0.07, -0.25], [0, -0.18]);
  },
  // Lengthways stripes, three colours
  (pen, { mark, third }) => {
    for (let i = 0; i < RIBS; i++) if (i % 3) panel(pen, i % 3 === 1 ? mark : third, i);
  },
];

interface Tones {
  steel: string;
  drop: string;
  wet: string;
  leaf: string;
  cloths: readonly string[];
}

const drip = (pen: Pen, tones: Tones, x: number, y: number, r: number) => pen.form(tones.drop, (c) => {
  c.moveTo(x, y - r * 2.1);
  c.quadraticCurveTo(x + r * 1.5, y - r * 0.1, x, y + r);
  c.quadraticCurveTo(x - r * 1.5, y - r * 0.1, x, y - r * 2.1);
}, 0);

/** The inside, seen below the rim. It lies behind those who stand there. */
function drawInside(pen: Pen, cloth: Cloth) {
  const { look } = pen;
  const dark = deep(look, cloth.color, look.night ? 0.62 : 0.5);
  pen.form(dark, (c) => {
    c.moveTo(-1, 0);
    c.quadraticCurveTo(-0.8, -0.34, 0, -0.36);
    c.quadraticCurveTo(0.8, -0.34, 1, 0);
    for (let i = RIBS; i > 0; i--) {
      const [a, b] = [onCanopy(ribAt(i), 0)[0], onCanopy(ribAt(i - 1), 0)[0]];
      const low = (x: number) => 0.09 * Math.sqrt(Math.max(0, 1 - x * x));
      c.quadraticCurveTo((a + b) / 2, low((a + b) / 2) - 0.05, b, low(b));
    }
    c.closePath();
  });
}

function drawCanopy(pen: Pen, cloth: Cloth, tones: Tones, drips: number, hole = false) {
  const { look, pixel } = pen;
  const dark = deep(look, cloth.color, 0.5);
  pen.limb(tones.steel, [[0, -HIGH - 0.13], [0, -HIGH + 0.02]], [0.018, 0.03]);
  pen.form(cloth.color, canopy);
  pen.clip(canopy, () => {
    if (pixel < 11) panel(pen, cloth.mark, 2);
    else CLOTHS[cloth.kind](pen, cloth);
    if (pixel > 24) {
      pen.form(withAlpha(look.ink, 0.17), (c) => {
        c.moveTo(0.1, -HIGH - 0.1);
        c.bezierCurveTo(0.74, -HIGH, 0.86, -0.4, 0.8, 0.1);
        c.lineTo(1.2, 0.1);
        c.lineTo(1.2, -1);
        c.closePath();
      }, 0);
      for (let i = 1; i < RIBS; i++) pen.curve(dark, 0.02, [0, 0.3, 0.6, 1].map((up) => onCanopy(ribAt(i), up)));
    }
  });
  if (hole) {
    pen.poly(tones.wet, [[-0.3, -0.24], [-0.24, -0.5], [-0.08, -0.42], [0.04, -0.58], [0.12, -0.38], [0.28, -0.36], [0.14, -0.22], [-0.02, -0.28], [-0.12, -0.16]], 0.03);
  }
  for (let i = 0; i <= RIBS; i++) {
    const [x] = onCanopy(ribAt(i), 0);
    if (pixel > 20) pen.disc(tones.steel, x, 0.005, 0.03);
    if (pixel > 9 && i !== RIBS / 2 && (i * 3 + drips) % 4 < 2) drip(pen, tones, x, 0.17 + ((i * 5 + drips) % 3) * 0.1, 0.042);
  }
}

/** A leaf does it as well */
function drawLeaf(pen: Pen, tones: Tones) {
  const { look } = pen;
  const shape = (c: Ctx) => {
    c.moveTo(-1.1, 0.06);
    c.bezierCurveTo(-0.8, -0.7, 0.4, -0.85, 1.05, -0.16);
    c.quadraticCurveTo(0.7, -0.1, 0.62, 0.02);
    c.quadraticCurveTo(0.2, -0.26, -0.1, -0.02);
    c.quadraticCurveTo(-0.6, -0.22, -1.1, 0.06);
  };
  pen.form(tones.leaf, shape);
  const vein = light(look, tones.leaf, 0.45);
  pen.curve(vein, 0.05, [[-0.98, 0], [-0.1, -0.42], [0.92, -0.18]]);
  for (const x of [-0.5, 0, 0.46]) for (const s of [-1, 1]) pen.line(vein, 0.032, [x, -0.32 + Math.abs(x) * 0.1], [x + 0.22 * s, s < 0 ? -0.1 : -0.56]);
}

// ── Those who stand below. One unit is the height of the holder. ─────────

type Kind = 'person' | 'child' | Beast;
/** Who comes in which size */
const LEVELS: readonly (readonly Kind[])[] = [
  ['person', 'person', 'bear', 'person', 'person'],
  ['child', 'person', 'cat', 'child', 'person', 'dog', 'child', 'pig'],
  ['rabbit', 'child', 'fox', 'person', 'cat', 'goat', 'child', 'bear'],
  ['mouse', 'frog', 'mouse', 'rabbit', 'frog', 'mouse'],
];

const FUR: Partial<Record<Kind, readonly [number, number]>> = { bear: [26, 0.4], cat: [34, 0.66], dog: [30, 0.72], pig: [350, 0.74], rabbit: [40, 0.86], fox: [20, 0.56], goat: [44, 0.84], mouse: [230, 0.64], frog: [120, 0.56] };

/** The wet coat reaches to the knees, the boots shine */
function coat(wear: Wear, look: Look, roll: number, tones: Tones): Wear {
  const boot = distinct(tones.wet, [pick(tones.cloths, roll), ...tones.cloths, look.pale, look.ink], 70);
  return roll < 0.62 ? { ...wear, legs: 'skirt', low: wear.top, sleeve: 0.95, shoe: boot } : { ...wear, shoe: boot, sleeve: 0.95 };
}

const SHAFT = 0.13;
/** Height of the rim above the ground */
const RIM = 1.2;
const WIDE = 1.22;

/** The holder with the shaft in front of it; the rim lies at RIM */
function drawHolder(pen: Pen, kind: Kind, wear: Wear, tones: Tones, spare: number, leaf: boolean, mood: Mood = 'smile') {
  const { look, pixel } = pen;
  const beast = kind !== 'person' && kind !== 'child' ? kind : null;
  const [hue, level] = FUR[kind] ?? [0, 0];
  const fur = beast ? near(look, hue, look.night ? Math.max(level, 0.5) : level) : '';
  const own = beast ? { ...furred(wear, fur), shoe: wear.shoe } : kind === 'child' ? { ...wear, child: true } : wear;
  const shaft = () => {
    pen.line(leaf ? tones.leaf : deep(look, tones.steel, 0.5), 0.05, [SHAFT, -RIM - 0.2], [SHAFT, -0.52]);
    if (!leaf) {
      pen.line(tones.steel, 0.03, [SHAFT, -RIM - 0.2], [SHAFT, -0.52]);
      pen.curve(distinct(own.top, [tones.cloths[0], look.pale, look.ink], 70), 0.045, [[SHAFT, -0.56], [SHAFT, -0.44], [SHAFT + 0.05, -0.4], [SHAFT + 0.09, -0.45]]);
    }
  };
  if (pixel < 15) {
    // Only a few pixels: a coat, a head and the stick
    shaft();
    pen.poly(own.top, [[-0.1, -0.7], [0.08, -0.7], [0.17, -0.1], [-0.19, -0.1]]);
    pen.ball(own.skin, -0.01, -0.8, 0.17);
    return;
  }
  const free = pick<Dot>([[-0.2, -0.38], [-0.3, -0.52], [-0.27, -0.86], [-0.17, -0.44]], spare);
  drawPerson(pen, own, { hip: [-0.01, -0.47], neck: [-0.01, -0.79], hands: [free, [SHAFT, -0.6]], feet: [[-0.075, -0.035], [0.055, -0.035]], face: 0, mood }, {
    mask: beast ? (head) => head.at(0, -0.1, 1.2, (h) => beastHead(h, beast, fur, mood), 0, false, 0.11) : undefined,
    held: [null, null],
  });
  shaft();
  pen.ball(own.skin, SHAFT, -0.6, 0.036);
}

interface Rolled {
  kind: Kind;
  cloth: Cloth;
  wear: Wear;
  spare: number;
  drips: number;
  mood: Mood;
}

const SMALLER = 0.42;

/** The scene that holds itself: somebody under an umbrella, and on both sides the same again */
function drawScene(pen: Pen, tones: Tones, whoIs: (node: number, level: number) => Rolled, levels: number, level = 0, node = 1) {
  const { look } = pen;
  const { kind, cloth, wear, spare, drips, mood } = whoIs(node, level);
  const leaf = kind === 'frog';
  if (!leaf) pen.at(SHAFT, -RIM, WIDE, (p) => drawInside(p, cloth), 0, false, 0.02);
  pen.form(withAlpha(look.ink, look.night ? 0.32 : 0.2), (c) => c.ellipse(SHAFT, 0.01, WIDE * 0.96, 0.075, 0, 0, TAU), 0);
  drawHolder(pen, kind, wear, tones, spare, leaf, mood);
  if (level + 1 < levels && pen.pixel > 13) for (const s of [0, 1]) {
    pen.at(SHAFT + (s ? 0.62 : -0.72), 0.045, SMALLER, (p) => drawScene(p, tones, whoIs, levels, level + 1, node * 2 + s));
  }
  pen.at(SHAFT, -RIM, WIDE, (p) => (leaf ? drawLeaf(p, tones) : drawCanopy(p, cloth, tones, drips)), leaf ? 0.05 : 0, false, 0.02);
}

const splash = (pen: Pen, tones: Tones, x: number, y: number, r: number) => {
  for (const s of [-1, 0, 1]) pen.limb(tones.drop, [[x + s * r * 0.4, y], [x + s * r * 1.1, y - r * (s ? 0.8 : 1.2)]], [r * 0.16, r * 0.07], 0);
};

/** Those who have no place under any umbrella */
const OUTSIDE: readonly ((pen: Pen, tones: Tones, who: Rolled) => void)[] = [
  // This one has the hole
  (pen, tones, who) => {
    pen.at(SHAFT, -RIM, 0.8, (p) => drawInside(p, who.cloth), 0, false, 0.03);
    drawHolder(pen, 'person', { ...who.wear, hat: 'none' }, tones, 0.1, false, 'puff');
    pen.at(SHAFT, -RIM, 0.8, (p) => drawCanopy(p, { ...who.cloth, kind: 0 }, tones, 1, true), 0, false, 0.03);
    for (const [x, y] of [[0.02, -1.24], [-0.06, -1.1], [0.05, -1.02]]) drip(pen, tones, x, y, 0.036);
    splash(pen, tones, -0.01, -1.0, 0.09);
  },
  // The wind has turned it over
  (pen, tones, who) => {
    const dark = deep(pen.look, who.cloth.color, 0.4);
    drawPerson(pen, { ...who.wear, hat: 'none' }, { hip: [0, -0.44], neck: [-0.05, -0.75], hands: [[0.1, -0.92], [0.16, -0.78]], feet: [[-0.16, -0.05], [0.12, -0.05]], face: 1, mood: 'open' });
    pen.at(0.13, -0.86, 1, (p) => {
      p.line(tones.steel, 0.04, [0, 0.1], [0, -0.5]);
      p.poly(who.cloth.color, [[-0.02, -0.34], [-0.62, -0.62], [-0.36, -0.68], [-0.22, -0.84], [0.02, -0.72], [0.26, -0.84], [0.38, -0.66], [0.62, -0.62]], 0.03);
      for (const [x, y] of [[-0.62, -0.62], [-0.22, -0.84], [0.26, -0.84], [0.62, -0.62]]) p.line(dark, 0.024, [0, -0.34], [x, y]);
    }, 0.42);
  },
  // A goose for whom this is the best weather
  (pen, tones) => {
    pen.at(0, -0.04, 0.95, (p) => drawGoose(p, light(pen.look, near(pen.look, 48, 0.86), 0.3), near(pen.look, 30, 0.6), 'spread'));
    for (const [x, y] of [[-0.4, -0.02], [0.42, 0]]) splash(pen, tones, x, y, 0.13);
  },
  // A child jumps into the puddle
  (pen, tones, who) => {
    for (const s of [-1, 1]) for (const k of [0, 1, 2]) pen.limb(tones.drop, [[s * 0.16, 0], [s * (0.3 + k * 0.1), -0.16 + k * 0.05], [s * (0.42 + k * 0.1), -0.26 + k * 0.12]], [0.03, 0.035, 0.012], 0);
    drawPerson(pen, { ...who.wear, child: true, legs: 'shorts' }, { hip: [0, -0.5], neck: [0, -0.8], hands: [[-0.28, -0.98], [0.28, -0.98]], feet: [[-0.15, -0.14], [0.15, -0.14]], face: 0, mood: 'laugh' });
  },
];

/** A cloud that has more */
const cloud = (pen: Pen, color: string) => {
  const shade = deep(pen.look, color, 0.24);
  const shape = (c: Ctx) => {
    c.moveTo(-0.52, 0);
    c.arc(-0.5, -0.17, 0.17, Math.PI * 0.6, Math.PI * 1.5);
    c.arc(-0.2, -0.32, 0.22, Math.PI * 1.05, Math.PI * 1.75);
    c.arc(0.17, -0.3, 0.26, Math.PI * 1.2, Math.PI * 1.95);
    c.arc(0.52, -0.16, 0.16, Math.PI * 1.4, Math.PI * 2.5);
    c.closePath();
  };
  pen.form(color, shape);
  pen.clip(shape, () => pen.form(shade, (c) => {
    c.moveTo(-0.8, -0.08);
    c.quadraticCurveTo(-0.45, 0, -0.2, -0.1);
    c.quadraticCurveTo(0.1, 0, 0.34, -0.09);
    c.quadraticCurveTo(0.5, -0.02, 0.8, -0.14);
    c.lineTo(0.8, 0.2);
    c.lineTo(-0.8, 0.2);
  }, 0));
};

const ACROSS = 3.3;
const DOWN = 2.18;

// scheme-mode: semantic — bg tints the rainy air, foregrounds for umbrellas and coats
export const umbrellaInUmbrella: PatternGenerator = {
  name: 'umbrella-in-umbrella',
  displayName: 'Umbrella in Umbrella',
  description:
    'Under a large umbrella stand people with umbrellas, and under theirs smaller ones, down to a mouse with the smallest and a frog with a leaf, while one stands outside in the rain and has the hole.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const umbrellaSize = getParam(options, paramDefs, 'umbrellaSize');
    const levels = getParam(options, paramDefs, 'levels');
    const rain = getParam(options, paramDefs, 'rain');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.39, 96) * umbrellaSize;
    const [slideX, slideY, first, stride, hue] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const rainAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = single ? [0.3, 0.52, 0.74].map((level) => toned(look, look.brights[0], level)) : look.brights;
    const air = toned(look, lerpColor(bg, near(look, 215, 0.6), single ? 0.2 : 0.42), night ? 0.2 : 0.76);
    const wet = toned(look, lerpColor(air, near(look, 230, 0.5), 0.3), night ? 0.3 : 0.62);
    const tones: Tones = {
      steel: lerpColor(pale, ink, 0.18),
      drop: night ? lerpColor(air, pale, 0.68) : lerpColor(air, pale, 0.86),
      wet,
      leaf: near(look, 130, night ? 0.6 : 0.5),
      cloths: colors.map((color, i) => toned(look, color, (night ? 0.66 : 0.52) + [0, 0.12, -0.1][i % 3])),
    };
    pen.flat(air, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const offY = (slideY - 0.5) * 0.7 + 0.72;
    const offX = (slideX - 0.5) * ACROSS;
    const step = pick([1, 3], stride);
    const [r0, r1] = [Math.floor((-halfY - offY) / DOWN), Math.ceil((halfY - offY + 1.95) / DOWN)];
    /** In every third gap the one from the tip below has the place, otherwise somebody stands outside */
    const onTip = (row: number, x: number) => wrap(Math.floor(Math.round(((x - offX) * 2) / ACROSS) / 2) + row, 3) === 0;
    const rolled = (row: number, col: number, node: number, level: number): Rolled => {
      const [a, b, c, d, e, f] = rolls(placeAt(row, col, node), 6);
      const start = Math.floor(first * colors.length) + node * 2 + level + row * 3 + col * 2;
      const color = distinct(wet, [tones.cloths[wrap(start, tones.cloths.length)], ...tones.cloths, pale, ink], 62);
      const mark = distinct(color, [a < 0.45 ? pale : tones.cloths[wrap(start + 1, tones.cloths.length)], pale, ink], 95);
      const who = LEVELS[level];
      const wear = coat(wearOf(look, wearAt(row, col, node), air, tones.cloths), look, d, tones);
      return {
        kind: pick(who, wrap(Math.floor(hue * 40) + node * 5 + row * 2 + col * 3, who.length) / who.length + 0.001),
        cloth: { color, mark, third: distinct(mark, [tones.cloths[wrap(start + 2, tones.cloths.length)], ink, pale].filter((tone) => tone !== color), 80), kind: wrap(node * 3 + row * 5 + col * 4 + Math.floor(first * CLOTHS.length), CLOTHS.length) },
        wear: { ...wear, hat: pick(['none', 'none', 'bobble', 'none', 'scarf', 'cap', 'bow', 'none'] as const, c) },
        spare: e,
        drips: Math.floor(b * 7),
        mood: pick(['smile', 'smile', 'laugh', 'smile', 'shut'] as const, f),
      };
    };
    for (let row = r0; row <= r1; row++) {
      const y = offY + row * DOWN;
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / ACROSS) - 1, Math.ceil((halfX - shift) / ACROSS) + 1];
      // Rain falls behind the row
      const cells = 12;
      for (let i = Math.floor(-halfX * cells / ACROSS) - 2; i <= halfX * cells / ACROSS + 2; i++) for (let k = 0; k < 4; k++) {
        const [a, b, c, d] = rolls(rainAt(row, i, k), 4);
        if (d > rain) continue;
        const [x, top] = [((i + a) * ACROSS) / cells, y - DOWN + (k + b) * DOWN * 0.25];
        const long = (0.16 + c * 0.2) * (0.6 + rain * 0.6);
        pen.line(tones.drop, 0.018 + c * 0.01, [x, top], [x - long * 0.22, top + long]);
      }
      // Wet ground, and what stands on it
      pen.form(wet, (c) => {
        c.moveTo(-halfX - 0.2, y + 0.24);
        const waves = 1.1;
        for (let i = Math.floor((-halfX - 0.2) / waves) - 1; i <= halfX / waves + 1; i++) c.quadraticCurveTo((i + 0.5) * waves + offX, y - 0.1 - wrap(i, 2) * 0.05, (i + 1) * waves + offX, y - 0.04);
        c.lineTo(halfX + 0.2, y + 0.24);
        c.closePath();
      }, 0);
      for (let col = from; col <= to; col++) {
        const x = shift + col * ACROSS;
        const [a, b, flip, sink] = rolls(placeAt(row, col, 0), 4);
        if (x + ACROSS * 0.5 + 0.9 > -halfX && x + ACROSS * 0.5 - 0.9 < halfX) {
          const kind = wrap(col * step + row + Math.floor(first * 4), 4);
          const spot = x + ACROSS * 0.5;
          pen.at(spot + (b - 0.5) * 0.2, y - 1.42 - a * 0.1, 0.72, (p) => cloud(p, lerpColor(wet, pale, night ? 0.35 : 0.62)), 0, flip > 0.5);
          for (let i = 0; i < 7; i++) if (i / 7 < 0.3 + rain * 0.7) pen.line(tones.drop, 0.03, [spot - 0.36 + i * 0.12, y - 1.3 + (i % 2) * 0.08], [spot - 0.4 + i * 0.12, y - 1.14 + (i % 3) * 0.07]);
          pen.form(lerpColor(wet, pale, night ? 0.2 : 0.4), (c) => c.ellipse(spot, y + 0.05, 0.5, 0.08, 0, 0, TAU), 0);
          if (!onTip(row, spot)) pen.at(spot, y + 0.05, 0.66, (p) => OUTSIDE[kind](p, tones, rolled(row, col, 40, 1)), 0, flip < 0.5, 0.02);
        }
        if (x + 1.4 < -halfX || x - 1.4 > halfX) continue;
        pen.at(x - SHAFT, y, 1, (p) => drawScene(p, tones, (node, level) => rolled(row, col, node, level), levels));
        // On the tip somebody holds the smallest over the largest
        if (onTip(row - 1, x)) pen.at(x - 0.045, y - RIM - WIDE * HIGH - 0.12, 0.36, (p) => {
          const who = rolled(row, col, 41, 1);
          const kind = sink < 0.6 ? 'mouse' : 'frog';
          if (kind === 'mouse') p.at(SHAFT, -RIM, 0.8, (q) => drawInside(q, who.cloth), 0, false, 0.05);
          drawHolder(p, kind, who.wear, tones, 0.3, kind === 'frog');
          p.at(SHAFT, -RIM, 0.8, (q) => (kind === 'frog' ? drawLeaf(q, tones) : drawCanopy(q, who.cloth, tones, 2)), 0, false, 0.05);
        }, 0, false, 0.04);
      }
      for (let i = Math.floor(-halfX * 2) - 1; i <= halfX * 2 + 1; i++) {
        const [a, b, c] = rolls(rainAt(row, i, 9), 3);
        if (c < rain) splash(pen, tones, (i + a) / 2, y + 0.1 + b * 0.1, 0.06);
      }
    }
    ctx.restore();
  },
};
