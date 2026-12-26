import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'riverSize', label: 'River Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'swirls', label: 'Swirls', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'crew', label: 'Crew', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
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

interface Tones {
  /** From the darkest chocolate to the white one */
  chocolate: readonly string[];
  biscuit: string;
  wafer: string;
  cream: string;
  berry: string;
  mint: string;
  sugar: string;
  line: string;
  cloths: readonly string[];
}

interface Sailor {
  wear: Wear;
  beast: Beast | null;
}

interface Scene {
  tones: Tones;
  crew: readonly Sailor[];
  /** Everybody has come */
  full: boolean;
  /** The colour of the river here */
  river: string;
}

/** Somebody who sits or stands in a boat; what is below the hip hides behind the hull */
function rider(pen: Pen, { wear, beast }: Sailor, x: number, y: number, size: number, hands: readonly [Dot, Dot], { mood = 'smile', face = 0, arms, nod = 0, held, head, lean = 0 }: { mood?: Mood; face?: -1 | 0 | 1; arms?: readonly [number, number]; nod?: number; held?: Extras['held']; head?: Extras['head']; lean?: number } = {}) {
  pen.at(x, y, size, (p) => drawPerson(p, wear, { hip: [0, -0.02], neck: [lean, -0.35], hands, feet: [[-0.08, 0.3], [0.08, 0.3]], face, mood, arms: arms ?? (face ? undefined : [hands[0][1] < -0.3 ? -1 : 1, hands[1][1] < -0.3 ? 1 : -1]), nod }, {
    held,
    head,
    mask: beast ? (h) => h.at(0, -0.1, 1.2, (b) => beastHead(b, beast, wear.skin, mood), 0, false, 0.11) : undefined,
  }), 0, false, 0.018);
}

/** An oar, straight through both hands */
const oar = (pen: Pen, tones: Tones, from: Dot, to: Dot, river?: string) => {
  const angle = Math.atan2(to[1] - from[1], to[0] - from[0]) - Math.PI / 2;
  pen.limb(tones.wafer, [from, to], [0.02, 0.022]);
  pen.at(to[0], to[1], 1, (p) => {
    p.box(tones.wafer, -0.07, -0.04, 0.14, 0.25, [0.03, 0.03, 0.07, 0.07]);
    if (river) {
      p.form(river, (c) => {
        c.moveTo(-0.07, 0.08);
        c.quadraticCurveTo(-0.03, 0.03, 0, 0.08);
        c.quadraticCurveTo(0.04, 0.12, 0.07, 0.07);
        c.lineTo(0.07, 0.15);
        c.quadraticCurveTo(0.05, 0.22, 0, 0.22);
        c.quadraticCurveTo(-0.05, 0.22, -0.07, 0.15);
        c.closePath();
      });
    }
  }, angle);
};

const face = (pen: Pen, on: string, x: number, y: number, r: number, mood: 'smile' | 'grim' | 'glad' | 'sleep' = 'smile') => {
  const dark = distinct(on, [pen.look.ink, pen.look.pale], 90);
  for (const s of [-1, 1]) {
    if (mood === 'glad') pen.arc(dark, r * 0.2, x + s * r * 0.5, y, r * 0.24, Math.PI, TAU);
    else if (mood === 'sleep') pen.arc(dark, r * 0.18, x + s * r * 0.5, y - r * 0.1, r * 0.24, 0, Math.PI);
    else pen.disc(dark, x + s * r * 0.5, y, r * 0.16, r * 0.22);
    if (mood === 'grim') pen.line(dark, r * 0.16, [x + s * r * 0.8, y - r * 0.62], [x + s * r * 0.24, y - r * 0.36]);
  }
  if (mood === 'grim') pen.arc(dark, r * 0.16, x, y + r * 0.8, r * 0.3, Math.PI * 1.15, Math.PI * 1.85);
  else pen.arc(dark, r * 0.17, x, y + r * 0.26, r * 0.34, 0.15 * Math.PI, 0.85 * Math.PI);
};

function biscuitHull(pen: Pen, tones: Tones, w: number) {
  // Half a round butter biscuit with a wavy edge
  const n = 9;
  const shape = (c: Ctx) => {
    c.moveTo(-w, -0.2);
    for (let i = 0; i < n; i++) {
      const [a, b] = [Math.PI - (i / n) * Math.PI, Math.PI - ((i + 1) / n) * Math.PI];
      const m = (a + b) / 2;
      c.quadraticCurveTo(Math.cos(m) * w * 1.13, -0.2 + Math.sin(m) * 0.62, Math.cos(b) * w, -0.2 + Math.sin(b) * 0.52);
    }
    c.closePath();
  };
  pen.form(tones.biscuit, shape);
  pen.limb(light(pen.look, tones.biscuit, 0.4), [[-w + 0.02, -0.2], [w - 0.02, -0.2]], [0.045, 0.045]);
  const dent = deep(pen.look, tones.biscuit, 0.42);
  for (const x of [-0.6, -0.3, 0, 0.3, 0.6]) pen.disc(dent, x * w, -0.04, 0.032);
}

function waferSlab(pen: Pen, tones: Tones, x: number, y: number, w: number, h: number) {
  const dark = deep(pen.look, tones.wafer, 0.34);
  pen.box(tones.wafer, x, y, w, h, 0.025);
  pen.flat(tones.cream, x + 0.012, y + h * 0.36, w - 0.024, h * 0.26);
  const n = Math.round(w / 0.13);
  for (let i = 1; i < n; i++) for (const dy of [0.05, 0.7]) pen.line(dark, 0.018, [x + (i * w) / n, y + h * dy], [x + (i * w) / n, y + h * (dy + 0.24)]);
}

function strawberry(pen: Pen, tones: Tones, mood: 'smile' | 'glad' | 'grim', limbs: 'dive' | 'stand' | 'none') {
  const dark = distinct(tones.berry, [pen.look.ink], 60);
  if (limbs === 'dive') {
    for (const s of [-1, 1]) {
      pen.limb(tones.mint, [[s * 0.16, -0.05], [s * 0.3, -0.2]], [0.02, 0.018]);
      pen.limb(tones.mint, [[s * 0.07, 0.2], [s * 0.13, 0.34], [s * 0.22, 0.36]], [0.02, 0.018, 0.02]);
    }
  } else if (limbs === 'stand') for (const s of [-1, 1]) {
    pen.limb(tones.mint, [[s * 0.18, -0.02], [s * 0.26, 0.08]], [0.02, 0.018]);
    pen.limb(tones.mint, [[s * 0.07, 0.2], [s * 0.07, 0.34], [s * 0.12, 0.35]], [0.02, 0.018, 0.02]);
  }
  pen.blob(tones.berry, [[0, -0.2], [0.2, -0.18], [0.23, 0], [0.1, 0.2], [0, 0.27], [-0.1, 0.2], [-0.23, 0], [-0.2, -0.18]]);
  for (const [x, y] of [[-0.13, 0.05], [0.13, 0.05], [0, 0.17], [-0.15, -0.11], [0.15, -0.11]]) pen.disc(lerpColor(tones.sugar, tones.berry, 0.2), x, y, 0.014, 0.022);
  face(pen, tones.berry, 0, -0.03, 0.12, mood);
  pen.poly(tones.mint, [[0, -0.15], [-0.08, -0.13], [-0.2, -0.16], [-0.12, -0.22], [-0.03, -0.24], [0, -0.33], [0.04, -0.24], [0.12, -0.22], [0.2, -0.16], [0.08, -0.13]]);
  return dark;
}

function nut(pen: Pen, r: number) {
  const brown = near(pen.look, 28, 0.5);
  pen.form(brown, (c) => {
    c.moveTo(0, -r * 1.35);
    c.bezierCurveTo(r * 1.5, -r * 0.8, r * 1.1, r, 0, r);
    c.bezierCurveTo(-r * 1.1, r, -r * 1.5, -r * 0.8, 0, -r * 1.35);
  });
  face(pen, brown, 0, -r * 0.2, r * 0.72, 'grim');
}

const swirlTree = (pen: Pen, color: string, mark: string, stick: string, high: number, r: number) => {
  pen.limb(stick, [[0, 0.05], [0, -high]], [0.024, 0.02]);
  pen.ball(color, 0, -high - r * 0.7, r);
  pen.curve(mark, r * 0.24, Array.from({ length: 16 }, (_, i): Dot => polar(r * 0.78 * (1 - i / 17), i * 0.75, 0, -high - r * 0.7)));
};
const flossTree = (pen: Pen, color: string, stick: string, high: number, r: number) => {
  pen.limb(stick, [[0, 0.05], [0, -high]], [0.024, 0.02]);
  pen.form(color, (c) => {
    c.moveTo(0, -high + r * 0.2);
    c.arc(-r * 0.6, -high - r * 0.15, r * 0.5, Math.PI * 0.4, Math.PI * 1.5);
    c.arc(-r * 0.2, -high - r * 0.95, r * 0.6, Math.PI * 1.05, Math.PI * 1.8);
    c.arc(r * 0.5, -high - r * 0.75, r * 0.5, Math.PI * 1.35, Math.PI * 0.15);
    c.arc(r * 0.45, -high - r * 0.1, r * 0.4, Math.PI * 1.8, Math.PI * 0.7);
    c.closePath();
  });
  pen.curve(deep(pen.look, color, 0.2), r * 0.12, [[-r * 0.6, -high - r * 0.2], [-r * 0.1, -high - r * 0.5], [r * 0.4, -high - r * 0.3]]);
};

const creamHill = (pen: Pen, tones: Tones, w: number, high: number) => {
  const shade = deep(pen.look, tones.cream, 0.16);
  const shape = (c: Ctx) => traceSmooth(c, [[-w, 0.12], [-w * 0.86, -high * 0.5], [-w * 0.5, -high * 0.62], [-w * 0.36, -high], [w * 0.1, -high * 0.94], [w * 0.36, -high * 0.66], [w * 0.8, -high * 0.56], [w, 0.12], [0, 0.3]]);
  pen.form(tones.cream, shape);
  pen.clip(shape, () => {
    pen.limb(shade, [[-w * 0.9, 0.02], [-w * 0.2, -high * 0.3], [w * 0.2, 0.02]], [0.02, 0.05, 0.02], 0);
    pen.limb(shade, [[-w * 0.1, -high * 0.5], [w * 0.4, -high * 0.34], [w * 0.9, 0]], [0.02, 0.045, 0.02], 0);
  });
};

// ── What floats, sits or falls. The surface of the river is y = 0; about 1.8 wide. ─────────

const SCENES: readonly ((pen: Pen, scene: Scene) => void)[] = [
  // The captain licks the oar
  (pen, { tones, crew, full, river }) => {
    const hat = (h: Pen) => {
      h.box(tones.line, -0.95, -1.15, 1.9, 0.5, 0.12);
      h.ball(tones.sugar, 0, -1.3, 1.15, 0.42);
      h.disc(tones.biscuit, 0, -0.9, 0.16);
    };
    if (full) rider(pen, crew[1], 0.44, -0.2, 0.86, [[-0.12, -0.12], [0.22, -0.52]], { mood: 'laugh' });
    rider(pen, crew[0], -0.24, -0.2, 0.98, [[-0.28, -0.155], [0.02, -0.37]], { mood: 'shut', face: 1, head: hat });
    pen.at(-0.24, -0.2, 0.98, (p) => {
      oar(p, tones, [-0.36, -0.1], [0.27, -0.55], river);
      // A tongue at work
      p.limb(lerpColor(tones.berry, pen.look.pale, 0.25), [[0.09, -0.435], [0.21, -0.47]], [0.02, 0.026], 0.012);
      for (const [x, y] of [[-0.28, -0.155], [0.02, -0.37]]) p.ball(crew[0].wear.skin, x, y, 0.034);
    });
    biscuitHull(pen, tones, 0.78);
  },
  // Two on a wafer, each paddles the other way
  (pen, { tones, crew, full, river }) => {
    rider(pen, crew[0], -0.46, -0.16, 0.96, [[-0.14, -0.11], [0.04, -0.4]], { mood: 'open', face: -1 });
    pen.at(-0.46, -0.16, 0.96, (p) => {
      oar(p, tones, [0.1, -0.5], [-0.27, 0.1], river);
      for (const at of [[0.04, -0.4], [-0.14, -0.11]] as const) p.ball(crew[0].wear.skin, at[0], at[1], 0.034);
    });
    if (full) {
      rider(pen, crew[1], 0.42, -0.16, 0.96, [[0.14, -0.11], [-0.04, -0.4]], { mood: 'smile', face: 1 });
      pen.at(0.42, -0.16, 0.96, (p) => {
        oar(p, tones, [-0.1, -0.5], [0.27, 0.1], river);
        for (const at of [[-0.04, -0.4], [0.14, -0.11]] as const) p.ball(crew[1].wear.skin, at[0], at[1], 0.034);
      });
    }
    waferSlab(pen, tones, -0.88, -0.17, 1.76, 0.27);
  },
  // A spoon is fast, but who steers
  (pen, { crew, full }) => {
    const steel = lerpColor(pen.look.pale, pen.look.ink, 0.2);
    rider(pen, crew[0], -0.26, -0.1, 0.84, [[-0.3, -0.5], [0.3, -0.52]], { mood: 'laugh' });
    if (full) rider(pen, crew[1], -0.68, -0.12, 0.72, [[-0.24, -0.12], [0.18, -0.14]], { face: -1, mood: 'open' });
    pen.limb(steel, [[-0.1, -0.08], [0.4, -0.2], [0.92, -0.42]], [0.05, 0.042, 0.06]);
    pen.form(steel, (c) => {
      c.moveTo(-0.92, -0.2);
      c.quadraticCurveTo(-0.44, -0.12, -0.02, -0.14);
      c.bezierCurveTo(-0.04, 0.3, -0.86, 0.32, -0.92, -0.2);
    });
    pen.limb(lerpColor(steel, pen.look.pale, 0.6), [[-0.76, -0.08], [-0.6, 0.03]], [0.024, 0.02], 0);
  },
  // The pilot in the cup warns of the nuts
  (pen, { tones, crew }) => {
    const cup = tones.cloths[0];
    rider(pen, crew[0], -0.38, -0.34, 0.96, [[-0.24, -0.62], [0.36, -0.42]], { mood: 'open', face: 1, held: [null, (h) => h.limb(crew[0].wear.skin, [[0, 0], [0.08, 0.02]], [0.02, 0.013])] });
    pen.arc(deep(pen.look, cup, 0.6), 0.11, -0.8, -0.14, 0.13, 0, TAU);
    pen.arc(cup, 0.075, -0.8, -0.14, 0.13, 0, TAU);
    pen.form(cup, (c) => {
      c.moveTo(-0.78, -0.36);
      c.lineTo(0.02, -0.36);
      c.bezierCurveTo(0.02, 0.1, -0.12, 0.3, -0.38, 0.3);
      c.bezierCurveTo(-0.64, 0.3, -0.78, 0.1, -0.78, -0.36);
    });
    for (const x of [-0.62, -0.38, -0.14]) pen.at(x, -0.16, 1, (p) => p.disc(distinct(cup, [tones.sugar, tones.line], 90), 0, 0, 0.055));
    pen.at(0.34, -0.03, 1, (p) => nut(p, 0.15), -0.12);
    pen.at(0.66, -0.08, 1, (p) => nut(p, 0.2), 0.14);
    pen.at(0.94, 0, 1, (p) => nut(p, 0.12), 0.05);
  },
  // Strawberries jump in by themselves
  (pen, { tones, full, river }) => {
    waferSlab(pen, tones, -0.98, -0.42, 0.72, 0.13);
    pen.limb(tones.wafer, [[-0.8, -0.3], [-0.8, 0.2]], [0.04, 0.04]);
    pen.at(-0.5, -0.77, 1, (p) => strawberry(p, tones, 'glad', 'stand'));
    if (full) pen.at(-0.88, -0.77, 0.9, (p) => strawberry(p, tones, 'smile', 'stand'));
    pen.at(0.06, -0.92, 1.05, (p) => strawberry(p, tones, 'glad', 'dive'), 2.2);
    for (const k of [0, 1, 2]) pen.disc(lerpColor(river, pen.look.pale, 0.5), -0.28 + k * 0.1, -1.04 - Math.sin(k + 0.6) * 0.05, 0.02);
    // The third one is nearly gone
    pen.form(river, (c) => {
      c.moveTo(0.2, 0.12);
      c.quadraticCurveTo(0.32, 0, 0.26, -0.26);
      c.quadraticCurveTo(0.38, -0.2, 0.42, -0.06);
      c.quadraticCurveTo(0.44, -0.24, 0.4, -0.38);
      c.quadraticCurveTo(0.54, -0.26, 0.55, -0.06);
      c.lineTo(0.65, -0.06);
      c.quadraticCurveTo(0.66, -0.26, 0.8, -0.38);
      c.quadraticCurveTo(0.76, -0.24, 0.78, -0.06);
      c.quadraticCurveTo(0.82, -0.2, 0.94, -0.26);
      c.quadraticCurveTo(0.88, 0, 1, 0.12);
      c.closePath();
    });
    for (const s of [-1, 1]) {
      pen.limb(tones.mint, [[0.6 + s * 0.06, 0], [0.6 + s * 0.09, -0.2], [0.6 + s * 0.17, -0.24]], [0.024, 0.022, 0.022]);
      for (const [x, y, r] of [[0.34, -0.36, 0.035], [0.22, -0.46, 0.026], [0.44, -0.24, 0.022]]) pen.ball(river, 0.6 + s * x, y, r, r * 1.2);
    }
  },
  // A waterfall runs over a cake
  (pen, { tones, crew, full, river }) => {
    const layers = [[0.82, 0.02, 0.4], [0.62, -0.36, 0.38], [0.4, -0.72, 0.36]] as const;
    layers.forEach(([w, y, h], i) => {
      const dough = i % 2 ? lerpColor(tones.berry, pen.look.pale, 0.4) : tones.biscuit;
      pen.box(dough, -w, y - h, w * 2, h + 0.18, [0.05, 0.05, 0, 0]);
      pen.flat(tones.cream, -w + 0.015, y - h * 0.62, w * 2 - 0.03, h * 0.2);
      for (let k = 0; k < Math.round(w * 9); k++) pen.disc(tones.cream, -w + 0.06 + (k * (w * 2 - 0.12)) / (Math.round(w * 9) - 1), y - h, 0.055);
    });
    pen.form(river, (c) => {
      c.moveTo(-0.3, -1.1);
      c.quadraticCurveTo(0, -1.22, 0.3, -1.1);
      c.quadraticCurveTo(0.34, -0.9, 0.26, -0.76);
      c.quadraticCurveTo(0.42, -0.68, 0.4, -0.4);
      c.quadraticCurveTo(0.52, -0.3, 0.5, 0.2);
      c.lineTo(-0.44, 0.2);
      c.quadraticCurveTo(-0.46, -0.28, -0.34, -0.38);
      c.quadraticCurveTo(-0.38, -0.68, -0.24, -0.76);
      c.quadraticCurveTo(-0.34, -0.9, -0.3, -1.1);
      c.closePath();
    });
    const shine = lerpColor(river, pen.look.pale, 0.42);
    pen.limb(shine, [[-0.16, -1.04], [-0.13, -0.76], [-0.24, -0.4], [-0.26, 0]], [0.02, 0.024, 0.03, 0.02], 0);
    pen.limb(shine, [[0.14, -1.0], [0.12, -0.74], [0.24, -0.36], [0.28, -0.1]], [0.014, 0.018, 0.02, 0.014], 0);
    pen.at(0, -1.24, 0.62, (p) => strawberry(p, tones, 'smile', 'none'));
    // A small barrel, a brave mouse
    if (full) {
      rider(pen, crew[0], 0.02, -0.34, 0.6, [[-0.3, -0.56], [0.3, -0.56]], { mood: 'open' });
      pen.box(tones.mint, -0.17, -0.38, 0.38, 0.32, 0.07);
      for (const y of [-0.32, -0.14]) pen.line(deep(pen.look, tones.mint, 0.5), 0.03, [-0.16, y], [0.2, y]);
    }
  },
  // The bank is being eaten
  (pen, { tones, crew, full }) => {
    const [a, b] = [crew[0], crew[1]];
    const bitten = (c: Ctx) => {
      c.moveTo(-0.36, 0.3);
      c.lineTo(-0.36, -0.12);
      for (const [x, y] of [[-0.24, -0.24], [-0.2, -0.42]] as const) c.arc(x - 0.12, y, 0.12, Math.PI * 0.4, Math.PI * 1.6, true);
      c.lineTo(-0.28, -0.6);
      c.lineTo(0.3, -0.6);
      for (const y of [-0.46, -0.28]) c.arc(0.36, y, 0.11, Math.PI * 1.4, Math.PI * 0.6, true);
      c.lineTo(0.38, 0.3);
      c.closePath();
    };
    pen.form(tones.biscuit, bitten);
    pen.clip(bitten, () => {
      pen.flat(tones.cream, -0.6, -0.36, 1.2, 0.1);
      pen.flat(tones.berry, -0.6, -0.26, 1.2, 0.045);
      for (const [x, y] of [[-0.14, -0.48], [0.1, -0.44], [0.0, -0.1], [0.2, 0], [-0.2, 0.04]]) pen.disc(tones.chocolate[1], x, y, 0.036);
      pen.form(tones.mint, (c) => {
        c.rect(-0.6, -0.72, 1.2, 0.16);
        for (let i = 0; i < 6; i++) c.arc(-0.36 + i * 0.15, -0.57, 0.075, 0, Math.PI);
      });
    });
    rider(pen, a, -0.62, -0.14, 0.98, [[0.12, -0.34], [0.26, -0.24]], { face: 1, mood: 'puff', arms: [1, 1] });
    pen.at(-0.62, -0.14, 0.98, (p) => p.poly(tones.biscuit, [[0.18, -0.42], [0.32, -0.38], [0.3, -0.24], [0.2, -0.22]]));
    pen.ball(tones.mint, -0.62, 0.02, 0.3, 0.16);
    if (full) {
      rider(pen, b, 0.66, -0.16, 1.02, [[-0.26, -0.24], [0.2, -0.16]], { mood: 'laugh' });
      pen.at(0.4, -0.42, 1, (p) => p.poly(tones.biscuit, [[-0.06, -0.09], [0.08, -0.08], [0.09, 0.06], [-0.05, 0.08]]));
      pen.ball(tones.berry, 0.68, 0.02, 0.3, 0.16);
    }
  },
  // A croissant with a mint leaf for a sail
  (pen, { tones, crew, full }) => {
    const crust = near(pen.look, 32, 0.62);
    pen.limb(tones.wafer, [[0.06, -0.1], [0.06, -1.3]], [0.028, 0.02]);
    const leaf: readonly Dot[] = [[0.1, -1.24], [0.4, -1.16], [0.66, -0.86], [0.7, -0.52], [0.4, -0.42], [0.12, -0.5]];
    pen.blob(tones.mint, leaf);
    pen.curve(light(pen.look, tones.mint, 0.5), 0.028, [[0.12, -1.16], [0.36, -0.86], [0.64, -0.56]]);
    for (const [x, y] of [[0.24, -1.0], [0.4, -0.82], [0.52, -0.68]]) for (const s of [-1, 1]) pen.line(light(pen.look, tones.mint, 0.5), 0.02, [x, y], [x + (s > 0 ? 0.13 : -0.04), y + (s > 0 ? -0.06 : 0.15)]);
    rider(pen, crew[0], -0.3, -0.2, 0.92, [[-0.26, -0.18], [0.28, -0.42]], { face: 1 });
    if (full) rider(pen, crew[1], 0.42, -0.2, 0.62, [[-0.2, -0.12], [0.2, -0.12]], { mood: 'shut' });
    const shape = (c: Ctx) => {
      c.moveTo(-0.98, -0.42);
      c.quadraticCurveTo(-0.66, -0.1, 0, -0.16);
      c.quadraticCurveTo(0.66, -0.1, 0.98, -0.42);
      c.quadraticCurveTo(0.94, 0.32, 0, 0.34);
      c.quadraticCurveTo(-0.94, 0.32, -0.98, -0.42);
    };
    pen.form(crust, shape);
    pen.clip(shape, () => {
      for (const x of [-0.72, -0.46, -0.17, 0.17, 0.46, 0.72]) pen.curve(deep(pen.look, crust, 0.45), 0.036, [[x * 0.92, -0.36], [x * 1.06, 0], [x * 0.8, 0.32]]);
      for (const x of [-0.58, -0.32, 0, 0.32, 0.58]) pen.limb(light(pen.look, crust, 0.35), [[x * 0.96, -0.1], [x, 0.0]], [0.03, 0.02], 0);
    });
  },
  // Bathing in a doughnut
  (pen, { tones, crew, full, river }) => {
    const icing = lerpColor(tones.berry, pen.look.pale, 0.35);
    pen.ball(tones.biscuit, 0, 0.02, 0.8, 0.28);
    pen.ball(icing, 0, -0.05, 0.74, 0.2);
    pen.ball(river, 0, -0.07, 0.36, 0.09);
    rider(pen, crew[0], 0, -0.02, 1.02, [[-0.44, -0.1], [0.44, -0.1]], { mood: 'shut', head: (h) => {
      // Dark glasses against the shine
      h.line(tones.line, 0.1, [-0.9, -0.12], [0.9, -0.12]);
      for (const s of [-1, 1]) h.box(tones.line, s * 0.42 - 0.3, -0.2, 0.6, 0.4, 0.14);
    } });
    pen.clip((c) => c.rect(-1, -0.07, 2, 0.6), () => {
      pen.form(tones.biscuit, (c) => {
        c.ellipse(0, 0.02, 0.8, 0.28, 0, 0, TAU);
        c.ellipse(0, -0.07, 0.36, 0.09, 0, TAU, 0, true);
      });
      pen.form(icing, (c) => {
        c.ellipse(0, -0.05, 0.74, 0.2, 0, 0, TAU);
        c.ellipse(0, -0.07, 0.36, 0.09, 0, TAU, 0, true);
      });
    });
    tones.cloths.slice(0, 5).forEach((color, i) => pen.at(-0.56 + i * 0.28, -0.01 + Math.sin(((i + 0.6) / 5.4) * Math.PI) * 0.07, 1, (p) => p.limb(distinct(icing, [color, tones.sugar], 70), [[-0.035, 0], [0.035, 0]], [0.017, 0.017], 0), i * 1.1));
    if (full) pen.at(0.74, -0.2, 0.62, (p) => strawberry(p, tones, 'smile', 'none'), 0.2);
  },
  // An island of cream with trees of sugar
  (pen, { tones, crew, full }) => {
    pen.at(-0.42, -0.36, 1, (p) => swirlTree(p, tones.berry, tones.sugar, tones.wafer, 0.42, 0.27));
    pen.at(0.52, -0.22, 1, (p) => flossTree(p, lerpColor(tones.berry, pen.look.pale, 0.55), tones.wafer, 0.48, 0.36));
    pen.at(0.1, -0.4, 1, (p) => swirlTree(p, tones.mint, tones.sugar, tones.wafer, 0.62, 0.2));
    creamHill(pen, tones, 0.95, 0.46);
    if (full) {
      rider(pen, crew[0], -0.04, -0.12, 0.84, [[-0.2, -0.16], [0.25, -0.36]], { mood: 'laugh', held: [null, (h) => h.limb(tones.cream, [[0, -0.02], [0.02, -0.14]], [0.022, 0.05])] });
      pen.ball(tones.cloths[1 % tones.cloths.length], -0.04, 0.0, 0.26, 0.15);
    }
  },
  // Rowing in a waffle cone
  (pen, { tones, crew, river }) => {
    pen.ball(tones.cream, 0.62, -0.26, 0.26);
    pen.ball(lerpColor(tones.berry, pen.look.pale, 0.35), 0.74, -0.06, 0.24);
    rider(pen, crew[0], 0.02, -0.2, 0.98, [[-0.26, -0.05], [0.04, -0.235]], { face: 1, mood: 'laugh', lean: -0.05 });
    pen.at(0.02, -0.2, 0.98, (p) => {
      oar(p, tones, [0.14, -0.3], [-0.5, 0.1], river);
      for (const at of [[-0.26, -0.05], [0.04, -0.235]] as const) p.ball(crew[0].wear.skin, at[0], at[1], 0.034);
    });
    const shape = (c: Ctx) => {
      c.moveTo(-1, -0.12);
      c.lineTo(0.6, -0.36);
      c.quadraticCurveTo(0.76, -0.04, 0.6, 0.3);
      c.closePath();
    };
    pen.form(tones.wafer, shape);
    pen.clip(shape, () => {
      const dark = deep(pen.look, tones.wafer, 0.4);
      for (let i = 0; i < 9; i++) for (const s of [-1, 1]) pen.line(dark, 0.022, [-1 + i * 0.2, -0.5 * s], [-0.7 + i * 0.2, 0.5 * s]);
    });
  },
  // A raft of chocolate that must hurry, with marshmallows on board
  (pen, { tones, crew, full, river }) => {
    const bar = contrastRatio(river, tones.chocolate[1]) > 1.6 ? tones.chocolate[1] : tones.chocolate[3];
    rider(pen, crew[0], -0.44, -0.2, 0.96, [[-0.24, -0.6], [0.2, -0.1]], { mood: 'open' });
    if (full) rider(pen, crew[1], 0.1, -0.2, 0.82, [[-0.2, -0.1], [0.22, -0.3]], { mood: 'smile', face: 1 });
    for (const [x, y, color] of [[0.5, -0.36, tones.sugar], [0.76, -0.36, lerpColor(tones.berry, pen.look.pale, 0.5)], [0.63, -0.58, tones.sugar]] as const) {
      pen.box(color, x - 0.13, y - 0.1, 0.26, 0.23, 0.07);
      face(pen, color, x, y, 0.085, y < -0.5 ? 'glad' : 'smile');
    }
    pen.box(bar, -0.92, -0.24, 1.84, 0.36, 0.04);
    for (let i = 0; i < 6; i++) {
      pen.flat(light(pen.look, bar, 0.2), -0.87 + i * 0.3, -0.2, 0.24, 0.16, 0.02);
      pen.flat(deep(pen.look, bar, 0.3), -0.84 + i * 0.3, -0.16, 0.18, 0.09, 0.01);
    }
  },
];

const FURS: readonly (readonly [Beast, number, number])[] = [['bear', 26, 0.42], ['pig', 350, 0.74], ['cat', 34, 0.7], ['mouse', 230, 0.66], ['rabbit', 40, 0.88], ['fox', 20, 0.58], ['frog', 120, 0.58], ['dog', 30, 0.76]];
const ACROSS = 2.35;
const DOWN = 1.62;

// scheme-mode: semantic — foregrounds become five kinds of chocolate, boats and clothes
export const chocolateRiverBoats: PatternGenerator = {
  name: 'chocolate-river-boats',
  displayName: 'Chocolate River Boats',
  description:
    'Biscuits, wafers and spoons sail on a glossy marbled river of dark, brown and white chocolate, a captain licks the oar, a waterfall runs over a cake, a pilot warns of nuts, and strawberries jump in.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const riverSize = getParam(options, paramDefs, 'riverSize');
    const swirls = getParam(options, paramDefs, 'swirls');
    const crew = getParam(options, paramDefs, 'crew');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.31, 80) * riverSize;
    const [slideX, slideY, first, stride, phase, order] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const swirlAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = single ? [0.36, 0.56, 0.78].map((level) => toned(look, look.brights[0], level)) : look.brights;
    const cocoa = (level: number, sweet: number) => lerpColor(near(look, 19, level), near(look, 40, level), sweet);
    const tones: Tones = {
      chocolate: [cocoa(night ? 0.2 : 0.16, 0), cocoa(0.3, 0), cocoa(0.44, 0.1), cocoa(0.6, 0.3), cocoa(0.78, 0.6), lerpColor(cocoa(0.92, 1), pale, 0.4)],
      biscuit: near(look, 38, 0.76),
      wafer: near(look, 34, 0.68),
      cream: lerpColor(near(look, 46, 0.95), pale, 0.6),
      berry: near(look, 352, 0.48),
      mint: near(look, 140, 0.56),
      sugar: pale,
      line: lerpColor(ink, colors[0], 0.06),
      cloths: colors.map((color, i) => toned(look, color, 0.54 + [0, 0.14, -0.08][i % 3])),
    };

    const offY = (slideY - 0.5) * DOWN;
    const offX = (slideX - 0.5) * ACROSS;
    const step = pick([5, 7, 1, 11], stride);
    /** Neighbouring rows are never the same chocolate */
    const flow = order < 0.5 ? [1, 3, 0, 5, 2, 4] : [2, 5, 1, 4, 0, 3];
    const edge = (row: number, x: number) => offY + row * DOWN + Math.sin(x * 1.1 + row * 2.1 + phase * TAU) * 0.13 + Math.sin(x * 2.3 + row * 1.3 + phase * 9) * 0.05;
    const [r0, r1] = [Math.floor((-halfY - offY) / DOWN) - 1, Math.ceil((halfY - offY + 1.6) / DOWN)];
    const steps = Math.ceil((halfX * 2 + 0.4) / 0.2);
    /** A band that swells and thins as it flows, `down` below the surface */
    const ribbon = (color: string, row: number, down: number, wide: number, wave: number) => {
      const line = (side: number) => Array.from({ length: steps + 1 }, (_, i): Dot => {
        const x = -halfX - 0.2 + i * 0.2;
        const swell = 0.62 + 0.38 * Math.sin(x * 0.8 + wave * 2.4 + phase * 5);
        return [x, mix(edge(row, x), edge(row + 1, x) , down / DOWN * 0.6) + down * 0.7 + Math.sin(x * 1.5 + wave * 1.7) * 0.05 + side * wide * swell * 0.5];
      });
      pen.facet(color, ...line(-1), ...line(1).reverse());
    };
    for (let row = r0; row <= r1; row++) {
      const at = (k: number) => tones.chocolate[flow[wrap(row + k, 6)]];
      const river = at(0);
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / ACROSS) - 1, Math.ceil((halfX - shift) / ACROSS) + 1];
      for (let col = from; col <= to; col++) {
        const x = shift + col * ACROSS;
        const [flip, more, a, b] = rolls(placeAt(row, col), 4);
        if (x < -halfX - 1.2 || x > halfX + 1.2) continue;
        const serial = wrap(col * step + row * 5 + Math.floor(first * SCENES.length), SCENES.length);
        const sailors = [0, 1].map((i): Sailor => {
          const wear = wearOf(look, wearAt(row, col, i), at(-1), tones.cloths);
          const roll = i ? b : a;
          // The one in the barrel is a mouse; one of two is an animal
          const [beast, hue, level] = serial === 5 ? FURS[3] : FURS[Math.floor(roll * 16) % 8];
          if (serial !== 5 && (i ? roll > 0.68 : roll > 0.36)) return { wear: { ...wear, hat: roll > 0.9 ? 'straw' : roll > 0.8 ? 'scarf' : 'none', child: roll > 0.7 && roll < 0.8 }, beast: null };
          return { wear: furred(wear, near(look, hue, level)), beast };
        });
        const lean = Math.atan((edge(row, x + 0.4) - edge(row, x - 0.4)) / 0.8) * 0.7;
        pen.at(x, edge(row, x) - 0.06, 1.14, (p) => SCENES[serial](p, { tones, crew: sailors, full: more < crew, river }), lean, flip < 0.5);
      }
      // The river in front of them
      pen.form(river, (c) => {
        c.moveTo(-halfX - 0.3, edge(row, -halfX - 0.3));
        for (let i = 0; i <= steps; i++) c.lineTo(-halfX - 0.2 + i * 0.2, edge(row, -halfX - 0.2 + i * 0.2));
        c.lineTo(halfX + 0.4, edge(row, halfX) + DOWN + 0.8);
        c.lineTo(-halfX - 0.4, edge(row, -halfX) + DOWN + 0.8);
        c.closePath();
      });
      ribbon(lerpColor(river, pale, night ? 0.3 : 0.36), row, 0.1, 0.05, 1);
      ribbon(at(2), row, 0.46, 0.2, 2);
      ribbon(at(5), row, 0.76, 0.15, 3);
      ribbon(at(3), row, 1.0, 0.24, 4);
      // Swirls: two kinds of chocolate that turn into each other
      for (let i = Math.floor((-halfX - offX) / 0.94) - 1; i <= (halfX - offX) / 0.94 + 1; i++) {
        const [a, b, c, d] = rolls(swirlAt(row, i), 4);
        if (d > swirls) continue;
        const x = offX + (i + a * 0.4) * 0.94;
        const r = 0.2 + c * 0.13;
        const turn = b < 0.5 ? 1 : -1;
        pen.at(x, edge(row, x) + 0.34 + b * 0.34, r, (coarse) => {
          // As many points as a large thing has, so that the thin ends stay smooth
          const p = coarse.pixel > 14 ? new Pen(ctx, look, 120) : coarse;
          const arm = (start: number, reach: number) => Array.from({ length: 13 }, (_, k): Dot => polar(reach * (1 - k / 13.5), start + k * 0.62));
          p.disc(at(5), 0, 0, 1.12, 1);
          p.limb(at(2), [[2.3, 0.72], [1.5, 0.92], ...arm(0.9, 1.04)], [0.03, 0.12, ...Array.from({ length: 13 }, (_, k) => 0.22 - k * 0.014)], 0);
          p.limb(at(4), [[-2.3, -0.72], [-1.5, -0.92], ...arm(0.9 + Math.PI, 1.04).slice(0, 9)], [0.03, 0.1, ...Array.from({ length: 9 }, (_, k) => 0.13 - k * 0.013)], 0);
        }, edge(row, x + 0.3) - edge(row, x - 0.3), turn < 0);
      }
    }
    ctx.restore();
  },
};
