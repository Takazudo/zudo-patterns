import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'floorSize', label: 'Floor Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bakers', label: 'Bakers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'breadKinds', label: 'Bread Kinds', min: 2, max: 10, step: 1, defaultValue: 10 },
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

// ── Poses for people ─────────

const STANCES = {
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.2, -1.04]], feet: [[-0.07, 0], [0.07, 0]], arms: [1, 1], face: 0, mood: 'laugh' },
  shrug: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.26, -0.68], [0.26, -0.68]], feet: [[-0.07, 0], [0.07, 0]], arms: [-1, 1], face: 0, mood: 'open' },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.3, -0.88]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  carry: { hip: [0, -0.45], neck: [-0.02, -0.77], hands: [[0.24, -0.62], [0.27, -0.58]], feet: [[-0.15, -0.01], [0.13, 0]] },
  lift: { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.13, -1.08], [0.13, -1.08]], feet: [[-0.1, 0], [0.1, 0]], face: 0 },
  reach: { hip: [0, -0.46], neck: [0.04, -0.77], hands: [[0.2, -1.03], [0.28, -0.96]], feet: [[-0.1, 0], [0.08, 0]] },
  bend: { hip: [-0.1, -0.43], neck: [0.14, -0.6], hands: [[0.24, -0.34], [0.32, -0.36]], feet: [[-0.12, 0], [0.04, 0]] },
} satisfies Record<string, Pose>;

/** The same clothes on a child: no beard and no grey hair */
const young = (look: Look, wear: Wear): Wear => ({ ...wear, child: true, style: wear.style === 6 ? 7 : wear.style, hair: look.hairs.includes(wear.hair) ? wear.hair : distinct(wear.skin, look.hairs, 60), build: Math.min(wear.build, 1.1) });

/** Puts a person on the ground at a place, `size` units tall */
const actor = (pen: Pen, wear: Wear, pose: Pose, x: number, y: number, size: number, mirror = false, extra?: Extras, turn = 0) => pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), turn, mirror, 0.024);

/** Rolls through a list so that neighbours differ */
const cycle = <T,>(list: readonly T[], serial: number, first: number): T => list[wrap(serial + Math.floor(first * list.length), list.length)];

// ── Rooms ─────────

/** x runs down to the right, y runs down to the left, z runs up */
const iso = (x: number, y: number, z = 0): Dot => [(x - y) * 0.866, (x + y) * 0.5 - z];

/** Height of a floor. A room is one unit wide and deep. */
const HIGH = 1.08;

const SLAB = 0.07;

interface Tones {
  look: Look;
  line: string;
  white: string;
  wood: string;
  gold: string;
  steel: string;
  brick: string;
  fire: string;
  crust: readonly [string, string, string];
  paints: readonly string[];
}

/** A box with a lit left side and a darker right side */
function block(pen: Pen, [x0, y0, z0]: readonly [number, number, number], [w, d, h]: readonly [number, number, number], color: string, top = light(pen.look, color, 0.3)) {
  const [x1, y1, z1] = [x0 + w, y0 + d, z0 + h];
  pen.poly(deep(pen.look, color, 0.24), [iso(x1, y0, z0), iso(x1, y1, z0), iso(x1, y1, z1), iso(x1, y0, z1)]);
  pen.poly(color, [iso(x0, y1, z0), iso(x1, y1, z0), iso(x1, y1, z1), iso(x0, y1, z1)]);
  pen.poly(top, [iso(x0, y0, z1), iso(x1, y0, z1), iso(x1, y1, z1), iso(x0, y1, z1)]);
}

/** Houses of a street, from back to front */
const STOREYS = [3, 4, 3, 2];

const LOAVES = 10;

/** Ten kinds of bread, about one unit wide, standing on y = 0 */
function bread(pen: Pen, { crust: [base, dark, shine], look, white, paints }: Tones, kind: number) {
  const slash = (x: number, y: number, dx = 0.1, dy = -0.16) => pen.line(shine, 0.06, [x - dx, y - dy], [x + dx, y + dy]);
  if (kind === 0) {
    pen.blob(base, [[-0.52, -0.04], [-0.46, -0.34], [0, -0.46], [0.46, -0.34], [0.52, -0.04], [0, 0.02]]);
    for (const x of [-0.24, 0, 0.24]) slash(x, -0.26);
  } else if (kind === 1) {
    pen.limb(base, [[-0.64, -0.1], [0, -0.2], [0.64, -0.12]], [0.08, 0.13, 0.08]);
    for (const x of [-0.36, -0.12, 0.12, 0.36]) slash(x, -0.18, 0.07, -0.07);
  } else if (kind === 2) {
    // A pretzel
    const loop = (c: Ctx) => {
      c.moveTo(-0.26, -0.04);
      c.bezierCurveTo(0.2, -0.34, 0.56, -0.5, 0.36, -0.66);
      c.bezierCurveTo(0.14, -0.78, 0, -0.6, 0, -0.5);
      c.bezierCurveTo(0, -0.6, -0.14, -0.78, -0.36, -0.66);
      c.bezierCurveTo(-0.56, -0.5, -0.2, -0.34, 0.26, -0.04);
    };
    pen.stroke(deep(look, dark, 0.45), 0.2, loop);
    pen.stroke(dark, 0.14, loop);
    for (const [x, y] of [[-0.3, -0.62], [0.3, -0.62], [0, -0.24], [-0.38, -0.5], [0.38, -0.5]]) pen.disc(white, x, y, 0.03);
  } else if (kind === 3) {
    pen.ball(base, 0, -0.24, 0.32, 0.25);
    pen.curve(shine, 0.05, [[-0.2, -0.3], [0, -0.38], [0.2, -0.3]]);
  } else if (kind === 4) {
    // A croissant
    pen.blob(base, [[-0.54, -0.02], [-0.44, -0.28], [-0.16, -0.46], [0.16, -0.46], [0.44, -0.28], [0.54, -0.02], [0.3, -0.12], [0, -0.18], [-0.3, -0.12]]);
    for (const x of [-0.3, -0.1, 0.1, 0.3]) pen.line(dark, 0.04, [x * 0.8, -0.15], [x * 1.2, -0.42 + Math.abs(x) * 0.4]);
  } else if (kind === 5) {
    // A plait
    for (let i = 0; i < 5; i++) pen.ball(i % 2 ? base : light(look, base, 0.18), -0.4 + i * 0.2, -0.18, 0.17, 0.13, i % 2 ? 0.6 : -0.6);
  } else if (kind === 6) {
    pen.ball(paints[0], 0, -0.2, 0.36, 0.22);
    pen.ball(deep(look, paints[0], 0.4), 0, -0.24, 0.12, 0.07);
    for (const [x, y] of [[-0.24, -0.24], [0.22, -0.28], [-0.1, -0.12], [0.16, -0.1]]) pen.disc(white, x, y, 0.03);
  } else if (kind === 7) {
    // A bun with seeds
    pen.blob(base, [[-0.4, -0.02], [-0.42, -0.26], [0, -0.5], [0.42, -0.26], [0.4, -0.02]]);
    for (const [x, y] of [[-0.2, -0.3], [0, -0.4], [0.2, -0.3], [0.02, -0.24], [-0.1, -0.16]]) pen.disc(shine, x, y, 0.04, 0.025);
  } else if (kind === 8) {
    // A tin loaf
    pen.box(base, -0.42, -0.36, 0.84, 0.36, 0.04);
    pen.limb(dark, [[-0.36, -0.36], [0, -0.42], [0.36, -0.36]], [0.09, 0.11, 0.09]);
  } else {
    // A roll of cinnamon
    pen.ball(base, 0, -0.26, 0.34, 0.28);
    pen.curve(dark, 0.06, [[-0.2, -0.2], [0, -0.42], [0.2, -0.26], [0.04, -0.12], [-0.08, -0.24], [0.04, -0.3]]);
  }
}

function face(pen: Pen, x: number, y: number, size: number, ink: string, cool = false) {
  pen.at(x, y, size, (p) => {
    if (cool) {
      for (const s of [-1, 1]) p.disc(ink, s * 0.4, -0.1, 0.32, 0.22);
      p.line(ink, 0.12, [-0.8, -0.16], [0.8, -0.16]);
    } else for (const s of [-1, 1]) p.disc(ink, s * 0.4, -0.05, 0.11, 0.15);
    p.arc(ink, 0.12, 0, 0.2, 0.26, 0.2 * Math.PI, 0.8 * Math.PI);
  });
}

function mouseGuest(pen: Pen, fur: string, pink: string, ink: string) {
  pen.blob(fur, [[-0.3, 0], [-0.32, -0.4], [0, -0.7], [0.32, -0.4], [0.3, 0]]);
  for (const s of [-1, 1]) {
    pen.ball(fur, s * 0.28, -0.98, 0.2);
    pen.disc(pink, s * 0.28, -0.98, 0.12);
  }
  pen.ball(fur, 0, -0.72, 0.32, 0.28);
  for (const s of [-1, 1]) pen.disc(ink, s * 0.12, -0.76, 0.045, 0.06);
  pen.disc(pink, 0, -0.64, 0.05, 0.04);
}

// scheme-mode: semantic — bg tints the ground, foregrounds for walls and aprons, warm tones for bread and wood
export const isometricBakeryFloors: PatternGenerator = {
  name: 'isometric-bakery-floors',
  displayName: 'Isometric Bakery Floors',
  description:
    'On the ground floor it is kneaded, above it is baked, and on the roof the rolls sunbathe: a slide is for the bread and also for the apprentice, a cellar mouse is the taster, and a bun is stuck in the lift.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const floorSize = getParam(options, paramDefs, 'floorSize');
    const bakers = getParam(options, paramDefs, 'bakers');
    const kinds = Math.round(getParam(options, paramDefs, 'breadKinds'));

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.265 * floorSize, 66);
    const [slideX, slideY, firstWall, firstBread, firstPlan, firstCoat] = rolls(forkRand(rand), 6);
    const houseAt = forkPlaces(rand);
    const { pen, halfX, halfY, line, paints } = openStage(ctx, options, look, unit, 0.009);

    const by = (level: number) => lerpColor(ink, pale, level);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    const crust = single ? by(0.7) : near(look, 34, 0.62);
    const tones: Tones = {
      look, line, white, paints,
      wood: single ? by(0.46) : near(look, 26, 0.46),
      gold: single ? by(0.84) : near(look, 44, 0.7),
      steel: single ? by(0.6) : lerpColor(near(look, 215, 0.62), pale, 0.35),
      brick: single ? by(0.36) : near(look, 12, 0.42),
      fire: single ? white : near(look, 40, 0.8),
      crust: [crust, single ? by(0.42) : near(look, 24, 0.42), lerpColor(crust, white, 0.6)],
    };
    const { wood, gold, steel, brick, fire } = tones;
    const ground = single ? by(night ? 0.14 : 0.94) : night ? bg : lerpColor(bg, near(look, 150, 0.7), 0.16);
    // Plain walls, one tone for each room
    const walls = single
      ? (night ? [0.5, 0.34, 0.62, 0.42, 0.72] : [0.8, 0.62, 0.9, 0.7, 0.52]).map(by)
      : [200, 350, 150, 45, 290, 15].map((hue, i) => lerpColor(near(look, hue, night ? 0.56 + (i % 2) * 0.08 : 0.7 + (i % 2) * 0.06), pale, night ? 0.06 : 0.12));

    pen.flat(ground, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    // Paving
    const pave = lerpColor(ground, night ? pale : ink, 0.08);
    const step = 0.5;
    const reach = halfX + halfY * 1.74;
    for (let k = -Math.ceil(reach / step); k * step < reach; k++) for (const s of [-1, 1]) pen.line(pave, 0.012, [k * step - s * halfY * 1.732, -halfY], [k * step + s * halfY * 1.732, halfY]);

    const across = 2.12;
    const rooms = (floors: number) => floors * HIGH + 1.22;
    const street = STOREYS.reduce((sum, floors) => sum + rooms(floors), 0);
    const offX = (slideX - 0.5) * across;

    const loafAt = (p: Pen, x: number, y: number, z: number, size: number, serial: number) => {
      const [a, b] = iso(x, y, z);
      p.at(a, b, size, (q) => bread(q, tones, wrap(serial + Math.floor(firstBread * LOAVES), kinds)), 0, false, 0.05);
    };

    const house = (p: Pen, col: number, row: number) => {
      const own = rolls(houseAt(col, row), 16);
      const floors = STOREYS[wrap(row, 4)];
      const plan = wrap(col * 2 + row + Math.floor(firstPlan * 7), 4);
      const baker = (x: number, y: number, z: number, pose: Pose, serial: number, mirror = false, extra?: Extras, size = 0.56) => {
        const roll = houseAt(col, row, serial);
        const chance = roll();
        const [a, b] = iso(x, y, z);
        const wall = walls[wrap(serial + col, walls.length)];
        const wear = wearOf(look, roll, wall, paints);
        const apron = distinct(white, [cycle(paints, serial + col, firstCoat), ...paints, ink], 90);
        Object.assign(wear, { top: distinct(wear.skin, [white, by(0.3)], 60), hat: 'baker', hatColor: white, cloth: 0, legs: 'trousers', low: distinct(wall, [by(0.2), by(0.85)], 70) });
        if (chance > bakers) return;
        actor(p, wear, pose, a, b, size, mirror, {
          ...extra,
          chest: (c) => {
            c.box(apron, -0.066, 0.1, 0.132, 0.34, 0.02, 0.01);
            c.line(apron, 0.016, [-0.05, 0.02], [-0.05, 0.12]);
            c.line(apron, 0.016, [0.05, 0.02], [0.05, 0.12]);
          },
        });
      };

      // The cellar, where the taster lives
      const cellar = 0.4;
      const stone = lerpColor(single ? by(0.4) : near(look, 30, 0.4), night ? pale : ink, 0.12);
      block(p, [0, 0, -cellar], [1, 1, cellar], stone);
      for (const [spot, side] of [[0.3, 0], [0.72, 0], [0.3, 1], [0.72, 1]] as const) {
        const at = (u: number, v: number) => (side ? iso(1, 1 - u, v - cellar) : iso(u, 1, v - cellar));
        const arch = (c: Ctx) => {
          c.moveTo(...at(spot - 0.13, 0.05));
          c.lineTo(...at(spot - 0.13, 0.2));
          c.bezierCurveTo(...at(spot - 0.12, 0.34), ...at(spot + 0.12, 0.34), ...at(spot + 0.13, 0.2));
          c.lineTo(...at(spot + 0.13, 0.05));
          c.closePath();
        };
        p.form(lerpColor(ink, fire, side ? 0.16 : 0.26), arch);
        const [mx, my] = at(spot, 0.06);
        if ((spot < 0.5) === (side === 0)) {
          p.clip(arch, () => p.at(mx, my, 0.2, (m) => mouseGuest(m, by(0.66), single ? by(0.85) : near(look, 355, 0.7), ink), 0, false, 0.05));
          p.at(mx + 0.09, my + 0.02, 0.12, (m) => bread(m, tones, wrap(3, kinds)), 0, false, 0.06);
        } else p.at(mx, my, 0.15, (m) => {
          m.blob(white, [[-0.4, 0], [-0.44, -0.6], [-0.16, -0.8], [0.16, -0.8], [0.44, -0.6], [0.4, 0]]);
          m.line(wood, 0.1, [-0.18, -0.72], [0.18, -0.72]);
        }, 0, false, 0.06);
      }

      const shaft = (from: number, to: number) => {
        // The lift runs outside, in an open cage
        for (const [a, b] of [[1.05, 0.02], [1.31, 0.02], [1.31, 0.28], [1.05, 0.28]] as const) p.line(deep(look, steel, 0.35), 0.022, iso(a, b, from), iso(a, b, to));
      };

      const top = floors - 1;
      for (let k = 0; k <= top; k++) {
        const z = k * HIGH;
        const wall = walls[wrap(col * 2 + row + k * (2 + (col % 2 ? 1 : 0)) + Math.floor(firstWall * walls.length), walls.length)];
        const deck = single ? by(night ? 0.3 : 0.86) : lerpColor(near(look, 36, night ? 0.5 : 0.74), wall, 0.2);
        const roof = k === top;
        const at = (x: number, y: number, up = 0) => iso(x, y, z + up);
        block(p, [0, 0, z - SLAB], [1, 1, SLAB], deep(look, wood, 0.1), deck);
        // Boards
        if (p.pixel > 60) for (let i = 1; i < 5; i++) p.line(lerpColor(deck, ink, 0.14), 0.007, at(i / 5, 0.01), at(i / 5, 0.99));
        const kind = roof ? 'roof' : k === 0 ? 'knead' : k === 1 && floors > 2 ? 'bake' : plan % 2 ? 'shop' : 'cake';
        if (!roof) {
          p.poly(wall, [at(0, 0), at(1, 0), at(1, 0, HIGH - SLAB), at(0, 0, HIGH - SLAB)]);
          p.poly(deep(look, wall, 0.17), [at(0, 0), at(0, 1), at(0, 1, HIGH - SLAB), at(0, 0, HIGH - SLAB)]);
          p.line(light(look, wall, 0.4), 0.02, at(0, 0.99, 0.02), at(0, 0, 0.02), at(0.99, 0, 0.02));
        } else {
          // A low wall round the back of the roof
          p.poly(wall, [at(0, 0), at(1, 0), at(1, 0, 0.16), at(0, 0, 0.16)]);
          p.poly(deep(look, wall, 0.17), [at(0, 0), at(0, 1), at(0, 1, 0.16), at(0, 0, 0.16)]);
          p.line(white, 0.03, at(0, 1, 0.17), at(0, 0, 0.17), at(1, 0, 0.17));
        }
        const slide = k % 2 === 1 || floors === 2;

        if (kind === 'knead') {
          for (const [x, y] of [[0.1, 0.12], [0.3, 0.08]] as const) p.at(...at(x, y), 0.26, (m) => {
            m.blob(white, [[-0.4, 0], [-0.46, -0.7], [-0.2, -0.95], [0.2, -0.95], [0.46, -0.7], [0.4, 0]]);
            m.line(wood, 0.08, [-0.2, -0.85], [0.2, -0.85]);
            m.disc(gold, 0, -0.42, 0.16);
          }, 0, false, 0.04);
          baker(0.36, 0.2, z, { ...STANCES.bend, hands: [[0.16, -0.36], [0.26, -0.38]], mood: 'puff' }, 1, true);
          baker(0.78, 0.16, z, { ...STANCES.lift, mood: 'laugh' }, 2);
          if (bakers > 0.4) p.at(...at(0.78, 0.16, 0.6), 0.24, (m) => {
            // Dough that flies
            m.blob(white, [[-0.7, 0.02], [-0.4, -0.24], [0.1, -0.16], [0.6, -0.3], [0.74, 0], [0.3, 0.16], [-0.3, 0.14]]);
          }, 0, false, 0.05);
          block(p, [0.2, 0.36, z + 0.17], [0.7, 0.26, 0.05], wood);
          for (const [x, y] of [[0.22, 0.6], [0.88, 0.6], [0.88, 0.38]] as const) p.line(deep(look, wood, 0.4), 0.035, at(x, y), at(x, y, 0.17));
          for (const [i, x] of [0.3, 0.5, 0.72].entries()) p.at(...at(x, 0.5, 0.22), 0.17 - (i % 2) * 0.03, (m) => {
            m.blob(lerpColor(white, crust, 0.18), [[-0.5, 0], [-0.46, -0.4], [0, -0.66], [0.46, -0.4], [0.5, 0], [0, 0.08]]);
            if (i === 1) face(m, 0, -0.26, 0.24, ink);
          }, 0, false, 0.05);
          baker(0.6, 0.82, z, { ...STANCES.carry, hands: [[0.2, -0.6], [0.24, -0.56]] }, 3, own[3] < 0.5, { held: [null, (h) => h.at(0.02, 0, 0.3, (m) => bread(m, tones, wrap(1 + Math.floor(own[4] * 10), kinds)), 0, false, 0.05)] });
        } else if (kind === 'bake') {
          // The oven glows
          block(p, [0.52, 0.03, z], [0.45, 0.36, 0.56], brick);
          if (p.pixel > 60) for (let i = 1; i < 5; i++) p.line(lerpColor(brick, pale, 0.25), 0.008, at(0.52, 0.39, i * 0.112), at(0.97, 0.39, i * 0.112), at(0.97, 0.03, i * 0.112));
          const mouth = (grow: number) => (c: Ctx) => {
            c.moveTo(...at(0.62 - grow, 0.39, 0.12 - grow));
            c.lineTo(...at(0.62 - grow, 0.39, 0.24));
            c.bezierCurveTo(...at(0.63 - grow, 0.39, 0.42 + grow), ...at(0.86 + grow, 0.39, 0.42 + grow), ...at(0.87 + grow, 0.39, 0.24));
            c.lineTo(...at(0.87 + grow, 0.39, 0.12 - grow));
            c.closePath();
          };
          p.form(deep(look, brick, 0.4), mouth(0.03));
          p.form(fire, mouth(0));
          p.at(...at(0.745, 0.39, 0.14), 0.15, (m) => bread(m, tones, wrap(own[5] * 10 | 0, kinds)), 0, false, 0.06);
          // A rack with what is done
          for (const [x, y] of [[0.05, 0.42], [0.05, 0.86], [0.24, 0.86]] as const) p.line(steel, 0.022, at(x, y), at(x, y, 0.72));
          for (let i = 0; i < 3; i++) {
            block(p, [0.04, 0.42, z + 0.12 + i * 0.24], [0.2, 0.44, 0.02], steel);
            for (const [j, y] of [0.52, 0.72].entries()) loafAt(p, 0.15, y, z + 0.14 + i * 0.24, 0.16, i * 2 + j + col);
          }
          baker(0.44, 0.56, z, { hip: [-0.02, -0.45], neck: [0.03, -0.76], hands: [[0.12, -0.5], [0.26, -0.48]], feet: [[-0.13, 0], [0.12, 0]], mood: 'puff' }, 4, false, { held: [null, (h) => {
            h.line(wood, 0.03, [-0.28, 0.1], [0.3, -0.13]);
            h.poly(light(look, wood, 0.3), [[0.27, -0.16], [0.48, -0.26], [0.52, -0.18], [0.31, -0.08]], 0.01);
          }] });
        } else if (kind === 'shop') {
          block(p, [0.02, 0.2, z], [0.14, 0.74, 0.76], wood);
          for (let i = 0; i < 3; i++) {
            p.poly(deep(look, wood, 0.5), [at(0.16, 0.25, 0.07 + i * 0.23), at(0.16, 0.9, 0.07 + i * 0.23), at(0.16, 0.9, 0.25 + i * 0.23), at(0.16, 0.25, 0.25 + i * 0.23)], 0);
            for (const [j, y] of [0.38, 0.58, 0.78].entries()) loafAt(p, 0.17, y, z + 0.08 + i * 0.23, 0.17, i * 3 + j + col * 2);
          }
          baker(0.44, 0.22, z, STANCES.wave, 6);
          block(p, [0.46, 0.4, z], [0.48, 0.18, 0.24], distinct(wall, [cycle(paints, k + col, firstCoat), ...paints], 80), white);
          for (const [i, x] of [0.54, 0.7, 0.86].entries()) loafAt(p, x, 0.48, z + 0.25, 0.15, i + 4 + row);
          baker(0.76, 0.84, z, STANCES.point, 7, true, undefined, 0.5);
        } else if (kind === 'cake') {
          baker(0.3, 0.3, z, { ...STANCES.reach, hands: [[0.2, -0.76], [0.28, -0.72]], mood: 'smile' }, 8);
          block(p, [0.38, 0.32, z], [0.4, 0.34, 0.2], wood);
          const [cx, cy] = at(0.58, 0.49, 0.2);
          for (const [i, [w, h]] of [[0.2, 0.14], [0.14, 0.12], [0.08, 0.1]].entries()) {
            const base = cy - [0, 0.14, 0.26][i];
            const tone = i % 2 ? white : cycle(paints, col + i, firstCoat);
            p.form(tone, (c) => {
              c.moveTo(cx - w, base - h);
              c.lineTo(cx - w, base);
              c.quadraticCurveTo(cx, base + w * 0.55, cx + w, base);
              c.lineTo(cx + w, base - h);
              c.closePath();
            });
            p.ball(white, cx, base - h, w, w * 0.34);
            for (let j = -2; j <= 2; j++) p.disc(i % 2 ? paints[0] : white, cx + (j * w) / 2.6, base - h + w * 0.3 * (1 - (j / 2.6) ** 2) + 0.012, w * 0.16);
          }
          p.ball(single ? ink : near(look, 355, 0.5), cx, cy - 0.4, 0.03);
          baker(0.86, 0.32, z, { ...STANCES.reach, hands: [[0.16, -0.7], [0.24, -0.82]] }, 9, true);
          baker(0.62, 0.86, z, STANCES.shrug, 10);
        } else {
          // The rolls sunbathe
          const chimney = 0.42;
          block(p, [0.06, 0.06, z], [0.16, 0.16, chimney], brick);
          const [sx, sy] = at(0.14, 0.14, chimney);
          for (const [i, r] of [0.07, 0.1, 0.075].entries()) p.ball(white, sx + 0.04 + i * 0.08, sy - 0.05 - i * 0.13, r * 1.3, r);
          for (const [i, [x, y]] of ([[0.74, 0.2], [0.42, 0.42], [0.74, 0.62]] as const).entries()) {
            const towel = distinct(deck, [cycle(paints, i + col, firstCoat), ...paints, white], 80);
            p.poly(towel, [at(x - 0.14, y - 0.12), at(x + 0.2, y - 0.12), at(x + 0.2, y + 0.12), at(x - 0.14, y + 0.12)]);
            for (const s of [0, 0.22]) p.facet(light(look, towel, 0.6), at(x - 0.1 + s, y - 0.12), at(x - 0.05 + s, y - 0.12), at(x - 0.05 + s, y + 0.12), at(x - 0.1 + s, y + 0.12));
            p.at(...at(x + 0.03, y + 0.03), 0.34, (m) => {
              bread(m, tones, [7, 0, 3][i]);
              for (const s of [-1, 1]) m.line(ink, 0.05, [s * 0.4, -0.16], [s * 0.58, i === 1 ? -0.4 : -0.02]);
              face(m, 0, -0.2, 0.26, ink, i !== 1);
            }, 0, false, 0.045);
          }
          // A parasol, and the apprentice at the top of the slide
          const [px, py] = at(0.52, 0.12);
          p.at(px, py, 0.62, (m) => {
            m.line(wood, 0.04, [0, 0], [0, -0.9]);
            const dome = (c: Ctx) => {
              c.moveTo(-0.46, -0.66);
              c.quadraticCurveTo(-0.3, -1.0, 0, -1.02);
              c.quadraticCurveTo(0.3, -1.0, 0.46, -0.66);
              c.quadraticCurveTo(0, -0.52, -0.46, -0.66);
            };
            const shade = distinct(ground, [cycle(paints, col + 1, firstWall), ...paints], 80);
            m.form(shade, dome);
            m.clip(dome, () => {
              for (const s of [-0.34, 0, 0.34]) m.facet(white, [0, -1.02], [s - 0.08, -0.5], [s + 0.08, -0.5]);
            });
          }, 0.1, false, 0.018);
          baker(0.2, 0.74, z, STANCES.wave, 11);
        }

        if (!roof) {
          if (slide) {
            // From the floor above down along the open side
            const chute = distinct(wall, [cycle(paints, col + k, firstWall), ...paints, white], 90);
            const path = (t: number, y: number, up = 0): Dot => iso(0.06 + t * 0.84, y, mix(HIGH - 0.02, 0.05, t < 0.85 ? (t / 0.85) ** 0.92 : 1) + z + up);
            const run = Array.from({ length: 13 }, (_, i) => i / 12);
            const back = [...run].reverse();
            p.poly(deep(look, chute, 0.3), [...run.map((t) => path(t, 0.8, 0.07)), ...back.map((t) => path(t, 0.8))]);
            p.poly(light(look, chute, 0.25), [...run.map((t) => path(t, 0.8)), ...back.map((t) => path(t, 1))]);
            loafAt(p, 0.06 + 0.24 * 0.84, 0.9, z + HIGH * 0.72, 0.2, col + k);
            const [ax, ay] = path(0.52, 0.92);
            const rider = wearOf(look, houseAt(col, row, 20 + k), chute, paints);
            Object.assign(rider, { hat: 'baker', hatColor: white, cloth: 0 });
            if (own[6 + k] < bakers) actor(p, young(look, rider), { hip: [-0.08, -0.08], neck: [-0.16, -0.36], hands: [[-0.3, -0.66], [0.12, -0.62]], feet: [[0.24, -0.02], [0.3, -0.04]], mood: 'laugh', arms: [-1, -1] }, ax, ay, 0.42, false, undefined, 0.5);
            loafAt(p, 0.06 + 0.8 * 0.84, 0.9, z + 0.12, 0.17, col + k + 3);
            p.poly(chute, [...run.map((t) => path(t, 1, 0.08)), ...back.map((t) => path(t, 1, -0.02))]);
          } else {
            // Steps
            const steps = 8;
            for (let i = 0; i < steps; i++) block(p, [0.82, 0.12 + (i / steps) * 0.84, z + ((steps - 1 - i) / steps) * (HIGH - SLAB)], [0.17, 0.84 / steps, 0.045], light(look, wood, 0.16));
          }
        }
        // The lift stops where a bun is stuck
        shaft(z, z + (roof ? 0.36 : HIGH));
        if (k === Math.min(1, top)) {
          const cab = z + 0.12;
          block(p, [1.07, 0.04, cab], [0.22, 0.22, 0.05], steel);
          p.at(...iso(1.18, 0.15, cab + 0.03), 0.5, (m) => {
            bread(m, tones, 7);
            face(m, 0, -0.16, 0.2, ink);
          }, 0, false, 0.03);
          block(p, [1.07, 0.04, cab + 0.3], [0.22, 0.22, 0.04], steel);
          p.line(line, 0.012, iso(1.18, 0.15, cab + 0.34), iso(1.18, 0.15, top * HIGH + 0.36));
        } else if (!roof) for (const s of [0, 0.5]) p.line(deep(look, steel, 0.35), 0.014, iso(1.05, 0.28, z + s * HIGH), iso(1.31, 0.28, z + (s + 0.5) * HIGH));
        if (roof) {
          p.ball(gold, ...iso(1.18, 0.15, z + 0.4), 0.08);
          block(p, [1.04, 0.01, z + 0.34], [0.28, 0.28, 0.03], steel);
        }
      }
    };

    // Yards between the houses: sacks, trees and a cart
    const yard = (p: Pen, own: readonly number[], serial: number) => {
      const leaf = single ? by(night ? 0.5 : 0.4) : near(look, 140, 0.42);
      for (const [i, [x, y]] of ([[-0.8, -0.06], [0.86, 0.1], [-0.55, 0.34]] as const).entries()) p.at(x, y, 0.4 + own[i] * 0.14, (m) => {
        m.line(wood, 0.08, [0, 0], [0, -0.5]);
        m.blob(i % 2 ? leaf : light(look, leaf, 0.16), [[0, -1.5], [0.34, -1.0], [0.42, -0.5], [0, -0.32], [-0.42, -0.5], [-0.34, -1.0]]);
      }, 0, false, 0.03);
      p.at(0.3, 0.34, 0.5, (m) => {
        m.box(cycle(paints, serial, firstWall), -0.5, -0.5, 0.95, 0.3, 0.05);
        for (let i = 0; i < 4; i++) m.at(-0.36 + i * 0.23, -0.48, 0.34, (q) => bread(q, tones, wrap(i * 3 + serial, kinds)), 0, false, 0.05);
        for (const x of [-0.28, 0.24]) {
          m.ball(line, x, -0.14, 0.15);
          m.disc(gold, x, -0.14, 0.06);
        }
        m.line(wood, 0.05, [0.44, -0.4], [0.75, -0.6]);
      }, 0, false, 0.02);
    };

    const firstCol = Math.floor((-halfX - offX) / across) - 1;
    for (let col = firstCol; col * across + offX < halfX + 1.4; col++) {
      const x = col * across + offX;
      const offY = wrap(col * 0.38 + slideY, 1) * street;
      let y = Math.floor((-halfY - offY) / street) * street + offY - street;
      for (let row = Math.floor((-halfY - offY) / street) * 4 - 4; y < halfY + 5.4; row++) {
        // The feet of the house are at y, its roof far above
        y += rooms(STOREYS[wrap(row, 4)]);
        if (y < -halfY - 1.6) continue;
        const own = rolls(houseAt(col, row, 40), 4);
        pen.at(x, y + 1.36, 1, (p) => yard(p, own, col + row));
        pen.at(x, y, 1, (p) => house(p, col, row));
      }
    }
    ctx.restore();
  },
};
