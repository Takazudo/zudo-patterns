import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bookSize', label: 'Book Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'scenes', label: 'Scenes (flat page to deep forest)', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'readers', label: 'Readers', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.75 }),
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

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top' | 'crown' | 'paper';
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
  /** Nothing below the hip, for people with a tail or behind a table */
  legless?: boolean;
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
  } else if (hat === 'crown') {
    pen.poly(color, [[-0.86, -0.5], [-1, -1.5], [-0.5, -1.04], [0, -1.66], [0.5, -1.04], [1, -1.5], [0.86, -0.5]]);
    for (const x of [-1, 0, 1]) pen.disc(light(look, color, 0.6), x, x ? -1.5 : -1.66, 0.14);
  } else if (hat === 'paper') {
    pen.poly(color, [[-1.4, -0.5], [0, -1.8], [1.4, -0.5]]);
    pen.facet(deep(look, color, 0.14), [0, -1.8], [1.4, -0.5], [0.2, -0.5]);
    pen.poly(light(look, color, 0.5), [[-1.4, -0.42], [-1.15, -0.8], [1.15, -0.8], [1.4, -0.42]]);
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
  if (!extra.legless) {
    leg(0);
    leg(1);
  }
  if (wear.legs === 'skirt' && !extra.legless) {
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
  const size = wear.child ? 0.15 : 0.112;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

// ── Stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Half of the picture, in drawing units */
  halfX: number;
  halfY: number;
  /** Line colour with a little of the palette */
  line: string;
  /** Strong colours at one brightness, for clothes and things */
  paints: string[];
}

/** Moves the origin to the middle of the picture and scales to drawing units. The pattern calls `ctx.restore()`. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): Stage {
  const { width, height } = options;
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
  return {
    pen: new Pen(ctx, look, unit, rim),
    look,
    halfX: width / 2 / unit,
    halfY: height / 2 / unit,
    line: lerpColor(look.ink, colors[0], 0.06),
    paints: colors.map((color) => toned(look, color, look.night ? 0.6 : 0.52)),
  };
}

// ── Cloth ─────────

const CLOTHS = ['stripes', 'bands', 'dots', 'checks', 'zigzag', 'diamonds', 'scales', 'gingham', 'waves', 'flowers', 'stars', 'triangles', 'slant', 'rings', 'plaid', 'leaves', 'bricks', 'hearts'] as const;
type Cloth = (typeof CLOTHS)[number];

/** Fills an area with a woven or printed pattern. Clip first. `s` is the size of one repeat. */
function drawCloth(pen: Pen, kind: Cloth, [base, mark, extra]: readonly [string, string, string], [x0, y0, x1, y1]: Area, size: number) {
  const { ctx, pixel } = pen;
  const s = Math.max(size, 5 / pixel);
  pen.flat(base, x0, y0, x1 - x0, y1 - y0);
  const [i0, i1, j0, j1] = [Math.floor(x0 / s) - 1, Math.ceil(x1 / s) + 1, Math.floor(y0 / s) - 1, Math.ceil(y1 / s) + 1];
  const each = (color: string, draw: (x: number, y: number, i: number, j: number) => void) => {
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) draw(i * s, j * s, i, j);
    ctx.fillStyle = color;
    ctx.fill();
  };
  const dot = (x: number, y: number, r: number) => {
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  };
  const odd = (n: number) => wrap(n, 2) === 1;
  const rows = (color: string, width: number, trace: (y: number) => void) => {
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) trace(j * s);
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.8 / pixel);
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    ctx.stroke();
  };
  if (kind === 'stripes') for (let i = i0; i <= i1; i++) {
    pen.flat(mark, i * s, y0, s * 0.5, y1 - y0);
    pen.flat(extra, i * s + s * 0.68, y0, s * 0.12, y1 - y0);
  }
  else if (kind === 'bands') for (let j = j0; j <= j1; j++) pen.flat(odd(j) ? mark : extra, x0, j * s, x1 - x0, s * 0.5);
  else if (kind === 'dots') {
    each(mark, (x, y, _, j) => dot(x + (odd(j) ? s / 2 : 0), y, s * 0.27));
  } else if (kind === 'checks') each(mark, (x, y, i, j) => {
    if (odd(i + j)) ctx.rect(x, y, s, s);
  });
  else if (kind === 'zigzag') for (const [color, shift] of [[mark, 0], [extra, 0.5]] as const) rows(color, s * 0.26, (y) => {
    for (let i = 0; i <= (i1 - i0) * 2; i++) ctx[i ? 'lineTo' : 'moveTo']((i0 + i / 2) * s, y + shift * s + (odd(i) ? -s * 0.22 : s * 0.22));
  });
  else if (kind === 'diamonds') {
    for (const [color, r] of [[mark, 0.5], [extra, 0.2]] as const) each(color, (x, y) => {
      ctx.moveTo(x, y - s * r);
      ctx.lineTo(x + s * r, y);
      ctx.lineTo(x, y + s * r);
      ctx.lineTo(x - s * r, y);
      ctx.closePath();
    });
  } else if (kind === 'scales') for (let j = j0; j <= j1 * 2; j++) {
    if (j * s * 0.5 > y1 + s) break;
    ctx.beginPath();
    for (let i = i0; i <= i1; i++) dot(i * s + (odd(j) ? s / 2 : 0), y1 - (j - j0) * s * 0.5 + s * 0.2, s * 0.5);
    ctx.fillStyle = odd(j) ? mark : base;
    ctx.fill();
    ctx.strokeStyle = extra;
    ctx.lineWidth = s * 0.09;
    ctx.stroke();
  }
  else if (kind === 'gingham') {
    for (let i = i0; i <= i1; i++) pen.flat(withAlpha(mark, 0.5), i * s, y0, s * 0.5, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(withAlpha(mark, 0.6), x0, j * s, x1 - x0, s * 0.5);
  } else if (kind === 'waves') for (const [color, shift, w] of [[mark, 0, 0.32], [extra, 0.5, 0.12]] as const) rows(color, s * w, (y) => {
    ctx.moveTo(i0 * s, y + shift * s);
    for (let i = i0; i <= i1; i++) ctx.quadraticCurveTo((i + 0.5) * s, y + shift * s + (odd(i) ? -s * 0.42 : s * 0.42), (i + 1) * s, y + shift * s);
  });
  else if (kind === 'flowers') {
    each(mark, (x, y, _, j) => {
      const cx = x + (odd(j) ? s / 2 : 0);
      for (let k = 0; k < 5; k++) dot(...polar(s * 0.2, (k / 5) * TAU, cx, y), s * 0.15);
    });
    each(extra, (x, y, _, j) => dot(x + (odd(j) ? s / 2 : 0), y, s * 0.12));
  } else if (kind === 'stars') each(mark, (x, y, _, j) => {
    const cx = x + (odd(j) ? s / 2 : 0);
    for (let k = 0; k < 10; k++) {
      const [a, b] = polar(s * (k % 2 ? 0.15 : 0.36), (k / 10) * TAU - Math.PI / 2, cx, y);
      if (k) ctx.lineTo(a, b);
      else ctx.moveTo(a, b);
    }
    ctx.closePath();
  });
  else if (kind === 'triangles') for (const [color, turn] of [[mark, 0], [extra, 1]] as const) each(color, (x, y, i, j) => {
    if (turn && odd(i + j)) return;
    const flip = turn ? 1 : 0;
    ctx.moveTo(x + flip * s * 0.5, y + (flip ? 0 : s));
    ctx.lineTo(x + s * 0.5 + flip * s * 0.5, y + (flip ? s : 0));
    ctx.lineTo(x + s + flip * s * 0.5, y + (flip ? 0 : s));
    ctx.closePath();
  });
  else if (kind === 'slant') {
    ctx.beginPath();
    const drop = y1 - y0;
    for (let x = x0 - drop - s; x < x1 + s; x += s) {
      ctx.moveTo(x, y1);
      ctx.lineTo(x + drop, y0);
      ctx.lineTo(x + drop + s * 0.48, y0);
      ctx.lineTo(x + s * 0.48, y1);
      ctx.closePath();
    }
    ctx.fillStyle = mark;
    ctx.fill();
  } else if (kind === 'rings') for (const [color, r] of [[mark, 0.44], [base, 0.3], [extra, 0.17]] as const) each(color, (x, y, _, j) => dot(x + (odd(j) ? s / 2 : 0), y, s * r));
  else if (kind === 'plaid') {
    for (let i = i0; i <= i1; i++) pen.flat(withAlpha(mark, 0.62), i * s, y0, s * 0.42, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(withAlpha(mark, 0.62), x0, j * s, x1 - x0, s * 0.42);
    for (let i = i0; i <= i1; i++) pen.flat(extra, i * s + s * 0.66, y0, s * 0.08, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(extra, x0, j * s + s * 0.66, x1 - x0, s * 0.08);
  } else if (kind === 'leaves') each(mark, (x, y, i, j) => {
    const cx = x + (odd(j) ? s / 2 : 0);
    const lean = odd(i + j) ? 1 : -1;
    ctx.moveTo(cx - lean * s * 0.32, y + s * 0.32);
    ctx.quadraticCurveTo(cx - lean * s * 0.34, y - s * 0.3, cx + lean * s * 0.32, y - s * 0.32);
    ctx.quadraticCurveTo(cx + lean * s * 0.34, y + s * 0.3, cx - lean * s * 0.32, y + s * 0.32);
  });
  else if (kind === 'bricks') each(mark, (x, y, _, j) => ctx.rect(x + (odd(j) ? s * 0.5 : 0) + s * 0.06, y + s * 0.1, s * 0.88, s * 0.8));
  else each(mark, (x, y, _, j) => {
    const cx = x + (odd(j) ? s / 2 : 0);
    const r = s * 0.3;
    ctx.moveTo(cx, y + r);
    ctx.bezierCurveTo(cx - r * 1.9, y - r * 0.2, cx - r * 0.9, y - r * 1.5, cx, y - r * 0.45);
    ctx.bezierCurveTo(cx + r * 0.9, y - r * 1.5, cx + r * 1.9, y - r * 0.2, cx, y + r);
  });
}

/** Three colours of one cloth that can be told apart */
function clothColors(look: Look, paints: readonly string[], a: number, b: number, c: number): [string, string, string] {
  const base = pick([...paints, look.pale], a);
  const rest = [...paints.slice(Math.floor(b * paints.length)), ...paints, look.pale, look.ink];
  const mark = distinct(base, rest, 95);
  const third = distinct(mark, [pick([...paints, look.pale], c), look.pale, look.ink, base].filter((color) => color !== base), 80);
  return [base, mark, third];
}

/** A form filled with cloth */
function clothForm(pen: Pen, trace: (ctx: Ctx) => void, kind: Cloth, colors: readonly [string, string, string], area: Area, size: number, rim = pen.rim, edge?: string) {
  pen.form(colors[0], trace, rim, edge);
  if (pen.pixel * size > 1.6) pen.clip(trace, () => drawCloth(pen, kind, colors, area, size));
}

// ── Poses for people ─────────

const STANCES = {
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.2, -1.04]], feet: [[-0.07, 0], [0.07, 0]], arms: [1, 1], face: 0, mood: 'laugh' },
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -1.02], [0.2, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  shrug: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.26, -0.68], [0.26, -0.68]], feet: [[-0.07, 0], [0.07, 0]], arms: [-1, 1], face: 0, mood: 'open' },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.3, -0.88]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  look: { hip: [-0.02, -0.46], neck: [0.03, -0.77], hands: [[0.12, -0.56], [0.17, -0.55]], feet: [[-0.08, 0], [0.06, 0]] },
  walk: { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[0.14, -0.5], [-0.12, -0.5]], feet: [[-0.17, -0.02], [0.14, 0]] },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  carry: { hip: [0, -0.45], neck: [-0.02, -0.77], hands: [[0.24, -0.62], [0.27, -0.58]], feet: [[-0.15, -0.01], [0.13, 0]] },
  lift: { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.13, -1.08], [0.13, -1.08]], feet: [[-0.1, 0], [0.1, 0]], face: 0 },
  push: { hip: [-0.08, -0.42], neck: [0.12, -0.68], hands: [[0.38, -0.62], [0.4, -0.54]], feet: [[-0.36, 0], [-0.02, 0]], mood: 'puff' },
  pull: { hip: [-0.14, -0.4], neck: [-0.22, -0.7], hands: [[0.08, -0.58], [0.1, -0.54]], feet: [[0.02, 0], [0.14, 0]], mood: 'puff' },
  reach: { hip: [0, -0.46], neck: [0.04, -0.77], hands: [[0.2, -1.03], [0.28, -0.96]], feet: [[-0.1, 0], [0.08, 0]] },
  bend: { hip: [-0.1, -0.43], neck: [0.14, -0.6], hands: [[0.24, -0.34], [0.32, -0.36]], feet: [[-0.12, 0], [0.04, 0]] },
  kneel: { hip: [-0.06, -0.24], neck: [0.02, -0.55], hands: [[0.24, -0.36], [0.27, -0.32]], feet: [[-0.26, 0], [0.08, 0]] },
  crawl: { hip: [-0.2, -0.26], neck: [0.12, -0.33], hands: [[0.16, -0.02], [0.28, -0.02]], feet: [[-0.42, -0.01], [-0.36, -0.01]], arms: [1, 1], nod: -1.1 },
  /** On a seat at the height of 0.26 */
  sit: { hip: [-0.06, -0.28], neck: [-0.04, -0.6], hands: [[0.14, -0.34], [0.17, -0.32]], feet: [[0.17, 0], [0.22, 0]] },
  sitFront: { hip: [0, -0.28], neck: [0, -0.6], hands: [[-0.12, -0.32], [0.12, -0.32]], feet: [[-0.1, 0], [0.1, 0]], face: 0 },
  floor: { hip: [-0.1, -0.07], neck: [-0.12, -0.39], hands: [[0.1, -0.2], [0.14, -0.18]], feet: [[0.26, 0], [0.32, 0]] },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.16, -1.0], [0.18, -0.8]], feet: [[0.12, -0.14], [0.06, 0]] },
  dance: { hip: [0.02, -0.46], neck: [-0.03, -0.77], hands: [[-0.28, -0.9], [0.26, -0.96]], feet: [[-0.02, 0], [0.28, -0.14]], arms: [1, -1], legs: [1, -1], face: 0, mood: 'laugh' },
} satisfies Record<string, Pose>;
type Stance = keyof typeof STANCES;

/** The same clothes on a child: no beard and no grey hair */
const young = (look: Look, wear: Wear): Wear => ({ ...wear, child: true, style: wear.style === 6 ? 7 : wear.style, hair: look.hairs.includes(wear.hair) ? wear.hair : distinct(wear.skin, look.hairs, 60), build: Math.min(wear.build, 1.1) });

/** Puts a person on the ground at a place, `size` units tall */
const actor = (pen: Pen, wear: Wear, pose: Pose, x: number, y: number, size: number, mirror = false, extra?: Extras, turn = 0) => pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), turn, mirror, 0.05);
const starAt = (x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => (c: Ctx) => {
  for (let i = 0; i < points * 2; i++) {
    const [a, b] = polar(i % 2 ? r * inner : r, (i / points) * Math.PI + turn, x, y);
    if (i) c.lineTo(a, b);
    else c.moveTo(a, b);
  }
  c.closePath();
};
const cloudAt = (x: number, y: number, r: number) => (c: Ctx) => {
  c.moveTo(x - r * 2.4, y);
  c.arc(x - r * 1.5, y - r * 0.4, r * 0.9, Math.PI * 0.85, Math.PI * 1.6);
  c.arc(x, y - r * 0.9, r * 1.2, Math.PI * 1.1, Math.PI * 1.9);
  c.arc(x + r * 1.6, y - r * 0.4, r * 0.9, Math.PI * 1.4, Math.PI * 0.15);
  c.closePath();
};
/** Rolls through a list so that neighbours differ */
const cycle = <T,>(list: readonly T[], serial: number, first: number): T => list[wrap(serial + Math.floor(first * list.length), list.length)];

// ── Cut paper. All things stand on y = 0 and are folded along x = 0. ─────────

interface PaperLook extends Look {
  paper: string;
  inkLine: string;
}
type PaperPen = Pen & { readonly look: PaperLook };

/** A cut-out with a white paper edge; the right half lies in the shade of the fold */
function paper(pen: Pen, color: string, trace: (c: Ctx) => void, fold = true) {
  const look = pen.look as PaperLook;
  const edge = Math.max(0.03, 1.6 / pen.pixel);
  pen.form(look.paper, trace, edge + 0.026, look.inkLine);
  pen.form(color, trace, edge, look.paper);
  if (fold) pen.clip(trace, () => pen.flat(withAlpha(look.ink, 0.15), 0, -3, 3, 6));
}
const polyAt = (...points: Dot[]) => (c: Ctx) => {
  for (const [i, dot] of points.entries()) if (i) c.lineTo(...dot);
  else c.moveTo(...dot);
  c.closePath();
};
const blobAt = (...points: Dot[]) => (c: Ctx) => traceSmooth(c, points);
/** The same outline on both sides of the fold; give the right half from the top down */
const twin = (...half: Dot[]) => polyAt(...half, ...[...half].reverse().map(([x, y]): Dot => [-x, y]));
const twinBlob = (...half: Dot[]) => blobAt(...half, ...[...half].reverse().map(([x, y]): Dot => [-x, y]));

function paperTree(pen: PaperPen, kind: number, color: string, mark: string) {
  const { look } = pen;
  const trunk = near(look, 26, 0.34);
  if (kind === 4) {
    // Bare, with a hole that somebody lives in
    paper(pen, trunk, polyAt([-0.07, 0], [-0.05, -0.36], [-0.24, -0.58], [-0.2, -0.61], [-0.05, -0.48], [-0.1, -0.76], [-0.05, -0.77], [0.01, -0.54], [0.12, -0.7], [0.16, -0.67], [0.06, -0.42], [0.2, -0.5], [0.22, -0.46], [0.06, -0.3], [0.08, 0]));
    pen.disc(look.ink, 0, -0.24, 0.036, 0.05);
    for (const s of [-1, 1]) pen.disc(near(look, 48, 0.86), s * 0.014, -0.245, 0.01, 0.014);
    return;
  }
  paper(pen, trunk, polyAt([-0.045, 0], [-0.035, -0.3], [0.035, -0.3], [0.045, 0]));
  const crown = kind === 0 ? twinBlob([0.05, -0.84], [0.2, -0.72], [0.25, -0.5], [0.2, -0.28], [0.06, -0.2]) : kind === 1 ? twin([0, -0.94], [0.12, -0.72], [0.07, -0.72], [0.18, -0.5], [0.11, -0.5], [0.25, -0.2]) : kind === 2 ? twinBlob([0.03, -0.96], [0.13, -0.7], [0.16, -0.4], [0.05, -0.18]) : twinBlob([0.1, -0.8], [0.2, -0.76], [0.24, -0.62], [0.32, -0.5], [0.26, -0.34], [0.12, -0.3], [0.04, -0.22]);
  paper(pen, color, crown);
  if (pen.pixel > 40) pen.clip(crown, () => {
    if (kind === 0) for (let j = 0; j < 5; j++) for (let i = -2; i < 3; i++) pen.disc(mark, i * 0.13 + (j % 2) * 0.065, -0.78 + j * 0.125, 0.026);
    else if (kind === 1) for (let j = 0; j < 6; j++) pen.line(mark, 0.022, [-0.3, -0.12 - j * 0.14], [0, -0.24 - j * 0.14], [0.3, -0.12 - j * 0.14]);
    else if (kind === 2) for (let j = 0; j < 7; j++) pen.line(mark, 0.02, [-0.12, -0.32 - j * 0.09], [0, -0.24 - j * 0.09], [0.12, -0.32 - j * 0.09]);
    else for (const [x, y] of [[-0.18, -0.5], [0.16, -0.46], [0, -0.66], [-0.05, -0.36], [0.17, -0.66]]) pen.arc(mark, 0.022, x, y, 0.05, Math.PI, TAU);
  });
}

const eyes = (pen: Pen, color: string, x: number, y: number, gap: number, r: number) => {
  for (const s of [-1, 1]) pen.disc(color, x + s * gap, y, r, r * 1.35);
};
function wolf(pen: PaperPen, coat: string) {
  const { look } = pen;
  // The body is a folded strip, so it can still get longer
  for (let k = 0; k < 5; k++) paper(pen, k % 2 ? deep(look, coat, 0.22) : coat, polyAt([-0.62 + k * 0.13, -0.42 - (k % 2) * 0.05], [-0.49 + k * 0.13, -0.47 + (k % 2) * 0.05], [-0.49 + k * 0.13, -0.17 + (k % 2) * 0.04], [-0.62 + k * 0.13, -0.13 - (k % 2) * 0.04]), false);
  paper(pen, coat, polyAt([-0.6, -0.4], [-0.94, -0.62], [-0.86, -0.38], [-0.6, -0.26]), false);
  for (const x of [-0.56, -0.08]) paper(pen, coat, polyAt([x - 0.05, -0.2], [x + 0.06, -0.2], [x + 0.04, 0], [x + 0.1, 0.02], [x - 0.04, 0.02]), false);
  pen.at(0.2, -0.5, 1, (h) => {
    paper(h as PaperPen, coat, twin([0.05, -0.17], [0.17, -0.34], [0.2, -0.06], [0.15, 0.08], [0.05, 0.24]));
    h.facet(look.paper, [-0.14, 0.05], [0, 0.0], [0.14, 0.05], [0.04, 0.22], [-0.04, 0.22]);
    h.disc(look.ink, 0, 0.19, 0.036, 0.026);
    for (const s of [-1, 1]) h.facet(near(look, 48, 0.86), [s * 0.04, -0.01], [s * 0.13, -0.06], [s * 0.1, 0.01]);
    h.line(look.ink, 0.014, [-0.1, 0.09], [-0.05, 0.13], [0, 0.1], [0.05, 0.13], [0.1, 0.09]);
  });
}
function fox(pen: PaperPen, coat: string) {
  const { look } = pen;
  paper(pen, coat, blobAt([-0.14, -0.04], [-0.36, -0.1], [-0.42, -0.34], [-0.3, -0.26], [-0.18, -0.16]), false);
  pen.disc(look.paper, -0.39, -0.28, 0.035, 0.05);
  paper(pen, coat, twin([0.06, -0.3], [0.13, 0]));
  pen.facet(look.paper, [-0.04, -0.26], [0.04, -0.26], [0, -0.08]);
  pen.at(0, -0.36, 1, (h) => {
    paper(h as PaperPen, coat, twin([0.03, -0.1], [0.14, -0.2], [0.16, -0.02], [0, 0.13]));
    for (const s of [-1, 1]) h.facet(look.paper, [s * 0.15, 0], [s * 0.05, 0.02], [0, 0.12]);
    h.disc(look.ink, 0, 0.115, 0.022);
    eyes(h, look.ink, 0, -0.01, 0.06, 0.014);
  });
}
function deer(pen: PaperPen, coat: string) {
  const { look } = pen;
  for (const x of [-0.2, -0.12, 0.08, 0.15]) paper(pen, coat, polyAt([x - 0.02, -0.26], [x + 0.025, -0.26], [x + 0.015, 0], [x - 0.01, 0]), false);
  for (const s of [-1, 1]) pen.curve(near(look, 28, 0.3), 0.024, [[0.24, -0.62], [0.24 + s * 0.1, -0.74], [0.24 + s * 0.09, -0.88]]);
  for (const s of [-1, 1]) pen.line(near(look, 28, 0.3), 0.02, [0.24 + s * 0.1, -0.74], [0.24 + s * 0.17, -0.82]);
  paper(pen, coat, polyAt([-0.25, -0.4], [0.05, -0.38], [0.17, -0.6], [0.28, -0.66], [0.4, -0.55], [0.38, -0.5], [0.28, -0.5], [0.18, -0.22], [-0.22, -0.22]), false);
  for (const [x, y] of [[-0.16, -0.33], [-0.06, -0.29], [0.02, -0.34]]) pen.disc(look.paper, x, y, 0.018);
  pen.disc(look.ink, 0.29, -0.585, 0.014, 0.018);
}
function hare(pen: PaperPen, coat: string) {
  const { look } = pen;
  for (const s of [-1, 1]) paper(pen, coat, blobAt([s * 0.03, -0.3], [s * 0.02, -0.46], [s * 0.07, -0.54], [s * 0.1, -0.42]), false);
  paper(pen, coat, twinBlob([0.03, -0.36], [0.09, -0.29], [0.07, -0.2], [0.13, -0.08], [0.08, 0.0]));
  eyes(pen, look.ink, 0, -0.28, 0.035, 0.012);
  pen.disc(near(look, 6, 0.56), 0, -0.245, 0.014, 0.01);
  pen.disc(look.paper, 0, -0.09, 0.045, 0.06);
}
function owl(pen: PaperPen, coat: string, mark: string) {
  const { look } = pen;
  paper(pen, coat, twin([0.06, -0.31], [0.12, -0.38], [0.14, -0.2], [0.1, -0.02], [0.04, 0]));
  for (const s of [-1, 1]) {
    pen.disc(look.paper, s * 0.055, -0.25, 0.05);
    pen.disc(look.ink, s * 0.05, -0.25, 0.02);
  }
  pen.facet(near(look, 40, 0.74), [-0.02, -0.22], [0.02, -0.22], [0, -0.17]);
  for (const [x, y] of [[-0.04, -0.12], [0.04, -0.12], [0, -0.07]]) pen.arc(mark, 0.014, x, y, 0.026, 0, Math.PI);
}
function bear(pen: PaperPen, coat: string) {
  const { look } = pen;
  for (const s of [-1, 1]) paper(pen, coat, (c) => c.arc(s * 0.16, -0.38, 0.07, 0, TAU), false);
  paper(pen, coat, twinBlob([0.08, -0.45], [0.21, -0.34], [0.22, -0.18], [0.3, 0.02], [0.1, 0.06]));
  pen.disc(light(look, coat, 0.55), 0, -0.2, 0.09, 0.07);
  pen.disc(look.ink, 0, -0.23, 0.034, 0.024);
  pen.arc(look.ink, 0.014, 0, -0.2, 0.035, 0.3, Math.PI - 0.3);
  eyes(pen, look.ink, 0, -0.31, 0.08, 0.016);
}
function hedgehog(pen: PaperPen, coat: string) {
  const { look } = pen;
  paper(pen, coat, (c) => {
    for (let k = 0; k <= 12; k++) {
      const [x, y] = polar(k % 2 ? 0.13 : 0.18, Math.PI + (k / 12) * Math.PI, 0, 0);
      if (k) c.lineTo(x, y);
      else c.moveTo(x, y);
    }
    c.closePath();
  }, false);
  paper(pen, light(look, coat, 0.6), polyAt([0.09, -0.11], [0.25, -0.02], [0.1, 0]), false);
  pen.disc(look.ink, 0.14, -0.055, 0.013);
  pen.disc(look.ink, 0.24, -0.025, 0.017);
}
function gnome(pen: PaperPen, cap: string, coat: string) {
  const { look } = pen;
  paper(pen, coat, twin([0.05, -0.2], [0.1, 0]));
  paper(pen, look.paper, twinBlob([0.07, -0.24], [0.06, -0.12], [0.01, -0.06]), false);
  pen.disc(look.skins[0], 0, -0.235, 0.055, 0.045);
  paper(pen, cap, twin([0, -0.48], [0.085, -0.25]));
  eyes(pen, look.ink, 0, -0.235, 0.022, 0.009);
}
function toadstool(pen: PaperPen, color: string, home = false) {
  const { look } = pen;
  paper(pen, light(look, near(look, 40, 0.84), 0.5), polyAt([-0.07, 0], [-0.05, -0.2], [0.05, -0.2], [0.07, 0]));
  paper(pen, color, (c) => {
    c.moveTo(-0.2, -0.17);
    c.bezierCurveTo(-0.2, -0.46, 0.2, -0.46, 0.2, -0.17);
    c.closePath();
  });
  for (const [x, y, r] of [[-0.1, -0.24, 0.026], [0.02, -0.32, 0.03], [0.11, -0.23, 0.024]]) pen.disc(look.paper, x, y, r);
  if (home) pen.box(near(look, 28, 0.3), -0.028, -0.09, 0.056, 0.09, [0.028, 0.028, 0, 0], 0.012);
}
function cottage(pen: PaperPen, wall: string, roof: string) {
  const { look } = pen;
  paper(pen, wall, polyAt([-0.2, 0], [-0.2, -0.24], [0.2, -0.24], [0.2, 0]));
  paper(pen, roof, polyAt([-0.27, -0.21], [-0.12, -0.46], [0.12, -0.46], [0.27, -0.21]));
  pen.box(near(look, 46, 0.86), -0.14, -0.18, 0.09, 0.09, 0, 0.014);
  pen.box(near(look, 28, 0.3), 0.04, -0.17, 0.09, 0.17, [0.045, 0.045, 0, 0], 0.014);
}
function paperCloud(pen: PaperPen, color: string, r: number, string: number) {
  if (string) pen.line(pen.look.inkLine, 0.012, [0, 0], [0, string]);
  paper(pen, color, cloudAt(0, 0, r), false);
}

// ── Pages ─────────

interface Book {
  pen: PaperPen;
  look: PaperLook;
  paints: readonly string[];
  greens: readonly string[];
  /** Stands something on the page: `u` from side to side (-1 to 1), `d` from the front (0) to the back (1) */
  stand(k: number, u: number, d: number, draw: (pen: PaperPen) => void, size?: number): void;
  /** A point on the page */
  on(u: number, d: number): Dot;
}

/** One long strip of paper with a fold at every point, `flat` when it runs from side to side */
const strip = ({ pen, look, on }: Book, color: string, points: readonly Dot[], width: number, flat = false) => {
  const edges = points.map(([u, d]): [Dot, Dot] => {
    const [x, y] = on(u, d);
    const w = width * (1 - d * 0.5);
    return flat ? [[x, y - w], [x, y + w]] : [[x - w, y], [x + w, y]];
  });
  paper(pen, color, polyAt(...edges.map(([a]) => a), ...edges.map(([, b]) => b).reverse()), false);
  for (let i = 1; i < edges.length; i += 2) if (i + 1 < edges.length) pen.facet(deep(look, color, 0.2), edges[i][0], edges[i][1], edges[i + 1][1], edges[i + 1][0]);
};

interface Spread {
  /** Colour of the page: a hue and a brightness */
  page: readonly [number, number];
  /** What the readers do on the left and on the right */
  left: Stance;
  right: Stance;
  draw(book: Book): void;
}
const SPREADS: readonly Spread[] = [
  {
    // The wolf unfolds behind a tree
    page: [110, 0.66], left: 'point', right: 'shrug',
    draw: (b) => {
      const g = b.greens;
      for (const [i, u] of [-0.8, -0.44, 0.44, 0.82].entries()) b.stand(i + 4, u, 0.94, (p) => paperTree(p, [1, 0, 1, 2][i], g[i % 3], g[(i + 1) % 3]), 1.02);
      b.stand(0, 0.34, 0.6, (p) => wolf(p, lerpColor(b.look.ink, near(b.look, 220, 0.6), 0.5)), 1.0);
      b.stand(1, -0.06, 0.45, (p) => paperTree(p, 3, g[1], g[2]), 1.12);
      strip(b, near(b.look, 40, 0.8), [[0.42, 0.02], [0.3, 0.14], [0.5, 0.28], [0.4, 0.42]], 0.13);
      b.stand(2, 0.66, 0.16, (p) => gnome(p, near(b.look, 4, 0.46), near(b.look, 4, 0.52)), 0.98);
      b.stand(3, -0.62, 0.2, (p) => hare(p, near(b.look, 30, 0.66)), 0.9);
    },
  },
  {
    // The path is a strip of paper, all the way home
    page: [48, 0.84], left: 'look', right: 'wave',
    draw: (b) => {
      const g = b.greens;
      for (const [i, u] of [-0.82, -0.5, 0.52, 0.84].entries()) b.stand(i + 4, u, 0.92, (p) => paperTree(p, [2, 3, 0, 2][i], g[i % 3], g[(i + 2) % 3]), 1);
      b.stand(1, 0.02, 0.9, (p) => cottage(p, b.look.paper, b.paints[0]), 1.3);
      strip(b, near(b.look, 32, 0.66), [[-0.5, 0.0], [-0.16, 0.12], [-0.44, 0.26], [0.1, 0.4], [-0.16, 0.54], [0.14, 0.68], [0.08, 0.8]], 0.15);
      b.stand(0, 0.5, 0.36, (p) => deer(p, near(b.look, 26, 0.5)), 0.95);
      b.stand(2, -0.74, 0.3, (p) => fox(p, near(b.look, 20, 0.54)), 0.9);
      b.stand(3, 0.16, 0.08, (p) => hedgehog(p, near(b.look, 28, 0.36)), 0.96);
    },
  },
  {
    // Pull here, and the moon comes up
    page: [230, 0.24], left: 'pull', right: 'cheer',
    draw: (b) => {
      const gold = near(b.look, 48, 0.88);
      const g = b.greens.map((color) => deep(b.look, color, 0.4));
      const from = b.on(-0.5, 0.9);
      b.pen.stroke(b.look.paper, 0.03, (c) => c.ellipse(0, from[1] - 0.12, 0.56, 0.62, 0, Math.PI, TAU));
      b.pen.at(-0.16, from[1] - 0.74, 1, (p) => {
        paper(p as PaperPen, gold, (c) => c.arc(0, 0, 0.2, 0, TAU), false);
        for (const s of [-1, 1]) p.arc(b.look.ink, 0.018, s * 0.07, 0, 0.032, 0.1, Math.PI - 0.1);
        p.arc(b.look.ink, 0.018, 0, 0.05, 0.05, 0.4, Math.PI - 0.4);
      });
      for (const [x, y, r] of [[0.36, -0.86, 0.06], [0.66, -1.06, 0.05], [-0.62, -1.1, 0.055], [0.12, -1.2, 0.045]]) paper(b.pen, gold, starAt(x, y, r), false);
      for (const [i, u] of [-0.84, -0.52, 0.5, 0.82].entries()) b.stand(i + 4, u, 0.8, (p) => paperTree(p, [1, 2, 1, 1][i], g[i % 3], b.greens[(i + 1) % 3]), 0.94);
      b.stand(1, 0.16, 0.5, (p) => {
        paperTree(p, 4, g[0], g[1]);
        p.at(0.17, -0.5, 0.8, (o) => owl(o as PaperPen, near(b.look, 28, 0.56), b.look.paper));
      }, 1.05);
      b.stand(0, 0.6, 0.22, (p) => fox(p, near(b.look, 20, 0.54)), 1);
      b.stand(2, -0.24, 0.24, (p) => hare(p, b.look.paper), 0.9);
      // The tab and its arrow
      const [x, y] = b.on(-0.98, 0.36);
      paper(b.pen, near(b.look, 6, 0.5), polyAt([x - 0.3, y - 0.05], [x + 0.2, y - 0.05], [x + 0.2, y + 0.05], [x - 0.3, y + 0.05]), false);
      b.pen.facet(b.look.paper, [x - 0.24, y], [x - 0.14, y - 0.034], [x - 0.14, y + 0.034]);
      b.pen.line(b.look.paper, 0.024, [x - 0.15, y], [x + 0.02, y]);
    },
  },
  {
    // One page is stuck, and a bear waits under it
    page: [24, 0.52], left: 'bend', right: 'shrug',
    draw: (b) => {
      const g = [near(b.look, 34, 0.66), near(b.look, 14, 0.54), near(b.look, 48, 0.76)];
      for (const [i, u] of [-0.84, -0.42, 0.02, 0.44, 0.84].entries()) b.stand(i + 3, u, 0.95, (p) => paperTree(p, [0, 3, 1, 0, 3][i], g[i % 3], g[(i + 1) % 3]), 0.96);
      const [a, c, d, e] = [b.on(0.06, 0.62), b.on(0.92, 0.62), b.on(0.92, 0.04), b.on(0.06, 0.04)];
      b.pen.facet(b.look.ink, a, c, d, e);
      b.pen.at(mix(a[0], d[0], 0.52), mix(a[1], d[1], 0.92), 1.04, (p) => bear(p as PaperPen, near(b.look, 26, 0.36)));
      for (const s of [-1, 1]) b.pen.ball(near(b.look, 26, 0.36), mix(e[0], d[0], 0.5 + s * 0.3), d[1] + 0.005, 0.07, 0.045);
      // The page itself, half up
      paper(b.pen, near(b.look, 40, 0.84), polyAt(a, c, [c[0] + 0.05, c[1] - 0.3], [a[0] + 0.02, a[1] - 0.22]), false);
      for (const [t, h] of [[0.2, 0.1], [0.45, 0.14], [0.72, 0.15]] as const) paper(b.pen, near(b.look, 130, 0.5), polyAt([mix(a[0], c[0], t) - 0.07, a[1] - 0.03], [mix(a[0], c[0], t), a[1] - 0.05 - h], [mix(a[0], c[0], t) + 0.07, a[1] - 0.03]), false);
      b.stand(0, -0.5, 0.4, (p) => paperTree(p, 4, g[0], g[1]), 1.05);
      b.stand(1, -0.2, 0.14, (p) => hedgehog(p, near(b.look, 28, 0.36)), 1.05);
      b.stand(2, -0.72, 0.14, (p) => toadstool(p, near(b.look, 4, 0.48)), 0.8);
    },
  },
  {
    // Weather, and a finger in it
    page: [200, 0.72], left: 'reach', right: 'look',
    draw: (b) => {
      const g = b.greens;
      for (const [i, hue] of [2, 36, 52, 130, 208].entries()) b.pen.stroke(i ? near(b.look, hue, 0.58) : near(b.look, hue, 0.5), 0.06, (c) => c.ellipse(0.2, -0.42, 0.62 - i * 0.06, 0.66 - i * 0.06, 0, Math.PI, TAU));
      b.pen.stroke(b.look.paper, 0.024, (c) => c.ellipse(0.2, -0.42, 0.66, 0.7, 0, Math.PI, TAU));
      for (const [i, u] of [-0.84, 0.36, 0.84].entries()) b.stand(i + 4, u, 0.9, (p) => paperTree(p, [0, 1, 0][i], g[i % 3], g[(i + 1) % 3]), 0.9);
      for (const [x, y, r] of [[-0.68, -0.84, 0.125], [0.22, -1.1, 0.1], [0.68, -0.92, 0.09]]) {
        for (let k = -2; k < 3; k++) b.pen.line(near(b.look, 208, 0.46), 0.02, [x + k * r * 0.7, y + 0.04], [x + k * r * 0.7 - 0.02, y + 0.16 + (k % 2 ? 0.07 : 0)]);
        b.pen.at(x, y, 1, (p) => paperCloud(p as PaperPen, cloudTone(b.look, x), r, 0));
      }
      b.stand(0, -0.12, 0.4, (p) => {
        fox(p, near(b.look, 20, 0.54));
        p.line(b.look.inkLine, 0.02, [0.14, -0.06], [0.14, -0.66]);
        paper(p, b.paints[0], (c) => {
          c.arc(0.14, -0.6, 0.27, Math.PI, TAU);
          for (let k = 2; k >= 0; k--) c.quadraticCurveTo(0.14 - 0.27 + (k + 0.5) * 0.18, -0.68, 0.14 - 0.27 + k * 0.18, -0.6);
        }, false);
      }, 1.1);
      b.stand(1, 0.56, 0.24, (p) => deer(p, near(b.look, 26, 0.5)), 0.9);
      b.stand(2, -0.6, 0.18, (p) => gnome(p, b.paints[1 % b.paints.length], near(b.look, 210, 0.46)), 0.94);
    },
  },
  {
    // A village under toadstools
    page: [340, 0.74], left: 'cheer', right: 'point',
    draw: (b) => {
      const g = b.greens;
      for (const [i, u] of [-0.82, -0.3, 0.3, 0.82].entries()) b.stand(i + 5, u, 0.95, (p) => paperTree(p, [3, 2, 2, 3][i], g[i % 3], g[(i + 1) % 3]), 0.92);
      b.stand(0, -0.42, 0.6, (p) => toadstool(p, near(b.look, 4, 0.48), true), 1.9);
      b.stand(1, 0.4, 0.62, (p) => toadstool(p, b.paints[1 % b.paints.length], true), 2.1);
      b.stand(8, 0.0, 0.46, (p) => toadstool(p, near(b.look, 36, 0.62), true), 1.3);
      b.stand(2, 0.12, 0.14, (p) => gnome(p, near(b.look, 210, 0.46), near(b.look, 130, 0.44)), 0.98);
      b.stand(3, 0.7, 0.18, (p) => gnome(p, near(b.look, 4, 0.46), near(b.look, 40, 0.66)), 0.9);
      b.stand(4, -0.62, 0.14, (p) => hedgehog(p, near(b.look, 28, 0.36)), 1);
    },
  },
  {
    // Winter: the lake is silver paper
    page: [205, 0.9], left: 'wave', right: 'look',
    draw: (b) => {
      const g = [near(b.look, 170, 0.44), near(b.look, 200, 0.5), near(b.look, 150, 0.56)];
      for (const [i, u] of [-0.84, -0.5, -0.12, 0.34, 0.8].entries()) b.stand(i + 4, u, 0.94, (p) => paperTree(p, 1, g[i % 3], b.look.paper), 0.9 + (i % 2) * 0.14);
      const [x, y] = b.on(0.2, 0.34);
      paper(b.pen, near(b.look, 208, 0.7), (c) => c.ellipse(x, y, 0.5, 0.115, 0, 0, TAU), false);
      b.pen.arc(b.look.paper, 0.014, x - 0.16, y - 0.36, 0.38, 1.1, 2);
      b.stand(0, 0.3, 0.36, (p) => fox(p, near(b.look, 20, 0.54)), 0.96);
      b.stand(1, -0.02, 0.28, (p) => hare(p, near(b.look, 28, 0.7)), 0.9);
      b.stand(2, -0.6, 0.3, (p) => {
        paper(p, b.look.paper, (c) => c.arc(0, -0.15, 0.16, 0, TAU));
        paper(p, b.look.paper, (c) => c.arc(0, -0.4, 0.115, 0, TAU));
        eyes(p, b.look.ink, 0, -0.42, 0.04, 0.014);
        p.facet(near(b.look, 28, 0.6), [0, -0.4], [0.13, -0.37], [0, -0.36]);
        paper(p, b.paints[0], twin([0.06, -0.62], [0.08, -0.5], [0.14, -0.49]), false);
        p.line(near(b.look, 28, 0.3), 0.02, [0.14, -0.2], [0.3, -0.34]);
      }, 1.05);
      b.stand(3, 0.8, 0.18, (p) => owl(p, near(b.look, 220, 0.52), b.look.paper), 0.96);
    },
  },
  {
    // The oldest part, where the leaves are bigger than the readers
    page: [150, 0.3], left: 'shrug', right: 'point',
    draw: (b) => {
      const g = b.greens;
      for (const [i, u] of [-0.86, -0.5, 0.5, 0.86].entries()) b.stand(i + 4, u, 0.92, (p) => {
        for (const s of [-1, 0, 1]) p.at(0, 0, 1, (q) => {
          const leaf = twinBlob([0.01, -0.92], [0.13, -0.66], [0.15, -0.36], [0.03, -0.02]);
          paper(q as PaperPen, g[(i + s + 3) % 3], leaf);
          for (let k = 0; k < 4; k++) q.line(deep(b.look, g[(i + s + 3) % 3], 0.35), 0.016, [-0.1, -0.7 + k * 0.15], [0, -0.6 + k * 0.15], [0.1, -0.7 + k * 0.15]);
        }, s * 0.42);
      }, 1.02);
      b.stand(0, 0.02, 0.66, (p) => {
        const coat = near(b.look, 32, 0.64);
        for (const s of [-1, 1]) paper(p, coat, (c) => c.arc(s * 0.2, -0.56, 0.09, 0, TAU), false);
        const head = twinBlob([0.1, -0.64], [0.28, -0.46], [0.27, -0.2], [0.12, -0.04]);
        paper(p, coat, head);
        for (const s of [-1, 1]) for (const y of [-0.44, -0.33, -0.22]) p.facet(b.look.ink, [s * 0.27, y - 0.03], [s * 0.27, y + 0.03], [s * 0.15, y]);
        for (const x of [-0.07, 0, 0.07]) p.line(b.look.ink, 0.026, [x, -0.62], [x * 0.8, -0.5]);
        p.disc(b.look.paper, 0, -0.16, 0.12, 0.085);
        p.facet(near(b.look, 6, 0.5), [-0.045, -0.23], [0.045, -0.23], [0, -0.18]);
        p.arc(b.look.ink, 0.016, 0, -0.17, 0.05, 0.3, Math.PI - 0.3);
        eyes(p, b.look.ink, 0, -0.34, 0.1, 0.024);
      }, 1.3);
      // A snake made of one long strip
      const green = near(b.look, 100, 0.66);
      strip(b, green, [[-0.78, 0.1], [-0.6, 0.24], [-0.42, 0.1], [-0.22, 0.24], [-0.06, 0.1]], 0.05, true);
      b.stand(1, -0.02, 0.1, (p) => {
        paper(p, green, polyAt([-0.09, -0.08], [0.06, -0.14], [0.14, -0.06], [0.06, 0.02], [-0.09, 0]), false);
        p.disc(b.look.ink, 0.05, -0.08, 0.016);
      }, 1.1);
      b.stand(2, 0.56, 0.24, (p) => toadstool(p, b.paints[0]), 1.2);
      b.stand(3, 0.8, 0.12, (p) => hare(p, near(b.look, 28, 0.7)), 0.8);
    },
  },
];
/** Clouds get darker towards the left */
const cloudTone = (look: PaperLook, x: number) => lerpColor(look.paper, near(look, 215, 0.5), x < 0 ? 0.4 : 0.12);

// scheme-mode: semantic — bg tints the floor, foregrounds are the paper
export const popUpBookForest: PatternGenerator = {
  name: 'pop-up-book-forest',
  displayName: 'Pop-Up Book Forest',
  description:
    'Open a page and the forest stands up: a wolf unfolds behind a tree, the path is a strip of paper, a girl pulls the tab and the moon rises, a bear waits under the page that is stuck, and somebody pokes a finger into the weather.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bookSize = getParam(options, paramDefs, 'bookSize');
    const depth = getParam(options, paramDefs, 'scenes');
    const readers = getParam(options, paramDefs, 'readers');

    const plain = lookOf(bg, fgColors);
    const look: PaperLook = { ...plain, paper: plain.night ? lerpColor(plain.ink, plain.pale, 0.9) : plain.pale, inkLine: lerpColor(plain.ink, plain.brights[0], 0.08) };
    const { ink, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37, 66);
    const { pen: stagePen, halfX, halfY, line, paints } = openStage(ctx, options, look, unit, 0.018);
    const pen = stagePen as PaperPen;
    const [slideX, slideY, first, step, hueRoll, clothRoll] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const [across, down] = [2.72, 1.66];
    const [offX, offY] = [(slideX - 0.5) * across, 0.55 + (slideY - 0.5) * 0.4];
    const stride = pick([1, 3, 5], step);
    const wood = near(look, 30, 0.6);
    const floor = night ? toned(look, lerpColor(bg, wood, 0.3), 0.14) : lerpColor(bg, wood, 0.2);
    pen.flat(floor, -halfX, -halfY, halfX * 2, halfY * 2);
    const board = down / 6;
    for (let k = Math.floor((-halfY - offY) / board); offY + k * board < halfY; k++) {
      const y = offY + k * board;
      pen.line(night ? light(look, floor, 0.1) : deep(look, floor, 0.12), 0.014, [-halfX, y], [halfX, y]);
      const from = wrap(k * 0.37, 1) * 1.9;
      for (let x = Math.floor(-halfX / 1.9) * 1.9 + from - 1.9; x < halfX; x += 1.9) pen.line(night ? light(look, floor, 0.1) : deep(look, floor, 0.12), 0.014, [x, y], [x, y + board]);
    }
    const greens = [near(look, 130, 0.46), near(look, 160, 0.38), near(look, 90, 0.6)];

    for (let row = Math.floor((-halfY - offY) / down) - 1; offY + row * down < halfY + 1.5; row++) {
      const y = offY + row * down;
      if (y < -halfY - 0.4) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      for (let col = Math.floor((-halfX - shift) / across) - 1; shift + (col - 0.6) * across < halfX; col++) {
        const x = shift + col * across;
        if (x < -halfX - across * 0.6) continue;
        const serial = col + row * 3;
        const [slant, back, leaf] = rolls(placeAt(row, col), 3);
        const hues = paints.map((_, i) => paints[wrap(i + serial + Math.floor(hueRoll * 7), paints.length)]);
        const spread = cycle(SPREADS, serial * stride, first);
        const [hue, level] = spread.page;
        const page = toned(look, lerpColor(look.single ? bg : near(look, hue, level), look.paper, 0.2), night ? level * 0.86 : level);
        pen.at(x, y, 1, (at) => {
          const reader = (k: number, stance: Stance, px: number, py: number, mirror: boolean, extra?: Extras, size = 0.66) => {
            const own = crowdAt(row, col, k);
            const wear = wearOf(look, own, floor, paints);
            const [age] = rolls(own, 1);
            if (k > 0 && k / 4 >= readers) return;
            actor(at, age < 0.6 ? young(look, wear) : wear, STANCES[stance], px, py, size * (age < 0.6 ? 0.9 : 1.1), mirror, extra);
          };
          // Those who look over the top
          if (back < 0.75) reader(3, 'stand', back < 0.4 ? -0.62 : 0.66, -0.52, false);
          at.at(0, 0, bookSize, (b) => {
            const on = (u: number, d: number): Dot => [u * (0.98 - 0.15 * d), -0.56 * d - 0.03 * Math.sin(Math.abs(u) * Math.PI)];
            const sheet = (grow: number, low: number) => (c: Ctx) => {
              for (let i = 0; i <= 12; i++) {
                const [px, py] = on(-1 + i / 6, 1);
                c[i ? 'lineTo' : 'moveTo'](px * (1 + grow), py - grow * 0.6 + low);
              }
              for (let i = 12; i >= 0; i--) {
                const [px, py] = on(-1 + i / 6, 0);
                c.lineTo(px * (1 + grow), py + grow * 0.6 + low);
              }
              c.closePath();
            };
            b.disc(withAlpha(ink, night ? 0.4 : 0.2), 0.05, -0.18, 1.12, 0.4);
            // Cover, pages, and the page on top
            const cover = clothColors(look, hues, 0, 0.3, leaf);
            clothForm(b, sheet(0.075, 0.09), CLOTHS[wrap(serial * 5 + Math.floor(clothRoll * CLOTHS.length), CLOTHS.length)], cover, [-1.1, -0.66, 1.1, 0.2], 0.13, 0.03);
            for (const low of [0.06, 0.036]) b.form(low === 0.06 ? deep(look, look.paper, 0.14) : look.paper, sheet(0.01, low), 0.014, line);
            const top = sheet(0, 0);
            b.form(page, top, 0.02, line);
            b.clip(top, () => {
              b.facet(withAlpha(ink, 0.14), on(0, 0), on(0.16, 0), on(0.14, 1), on(0, 1));
              // Printed grass, so the ground is not empty
              if (b.pixel > 40) for (let i = 0; i < 26; i++) {
                const [gx, gy] = on(wrap(i * 0.618, 1) * 1.9 - 0.95, wrap(i * 0.38, 1));
                b.line(distinct(page, [night ? light(look, page, 0.3) : deep(look, page, 0.25)], 10), 0.014, [gx - 0.03, gy - 0.02], [gx, gy], [gx + 0.02, gy - 0.035]);
              }
            });
            b.line(deep(look, page, 0.5), 0.016, on(0, 0), on(0, 1));
            const rise = 0.62 + depth * 0.42;
            const book: Book = {
              pen: b as PaperPen, look, paints: hues, greens, on,
              stand: (k, u, d, draw, size = 1) => {
                if (k / 9 >= depth && k > 0) return;
                const [px, py] = on(u, d);
                const s = size * (1 - d * 0.12);
                // Shadow on the page and the glued tab
                b.facet(withAlpha(ink, 0.2), [px - 0.1 * s, py], [px + 0.1 * s, py], [px + 0.34 * s, py - 0.1], [px + 0.16 * s, py - 0.12]);
                b.poly(light(look, page, 0.5), [[px - 0.08 * s, py - 0.01], [px + 0.08 * s, py - 0.01], [px + 0.06 * s, py + 0.035], [px - 0.06 * s, py + 0.035]], 0.01);
                b.ctx.save();
                b.ctx.translate(px, py);
                b.ctx.scale(1, k > 3 ? rise : 1);
                b.at(0, 0, s, (p) => draw(p as PaperPen));
                b.ctx.restore();
              },
            };
            spread.draw(book);
          }, (slant - 0.5) * 0.13);
          reader(0, spread.left, -1.18 * mix(1, bookSize, 0.8), 0.08, false);
          reader(1, spread.right, 1.2 * mix(1, bookSize, 0.8), 0.1, true);
          reader(2, 'floor', back < 0.5 ? 0.46 : -0.5, 0.36, back < 0.5, undefined, 0.62);
        });
      }
    }
    ctx.restore();
  },
};
