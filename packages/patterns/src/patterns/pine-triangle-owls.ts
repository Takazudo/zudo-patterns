import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'treeSize', label: 'Tree Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'owls', label: 'Owls', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'night', label: 'Night', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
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

const starAt = (x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => (c: Ctx) => {
  for (let i = 0; i < points * 2; i++) {
    const [a, b] = polar(i % 2 ? r * inner : r, (i / points) * Math.PI + turn, x, y);
    if (i) c.lineTo(a, b);
    else c.moveTo(a, b);
  }
  c.closePath();
};

// ── Trees and owls share one outline. They stand on y = 0 and are about 1.16 high. ─────────

/** Tip, foot and half of the width of each layer, from the bottom up */
const LAYERS = [
  [-0.56, -0.05, 0.45],
  [-0.8, -0.27, 0.38],
  [-1.0, -0.52, 0.3],
  [-1.18, -0.78, 0.205],
] as const;

const layer = (k: number) => (c: Ctx) => {
  const [tip, foot, half] = LAYERS[k];
  c.moveTo(0, tip);
  c.lineTo(half, foot);
  c.lineTo(half * 0.34, foot - 0.03);
  c.lineTo(0, foot + 0.025);
  c.lineTo(-half * 0.34, foot - 0.03);
  c.lineTo(-half, foot);
  c.closePath();
};

function drawTree(pen: Pen, tones: readonly [string, string], trunk: string, snow: string | null, line: string) {
  pen.box(trunk, -0.05, -0.12, 0.1, 0.16);
  for (const [k, [tip, foot, half]] of LAYERS.entries()) {
    const color = tones[k % 2];
    pen.form(color, layer(k), pen.rim, line);
    pen.facet(deep(pen.look, color, 0.24), [0, tip], [half, foot], [half * 0.34, foot - 0.03], [0, foot + 0.025]);
    if (snow) {
      const at = (x: number, t: number): Dot => [x * half * t, mix(tip, foot, t)];
      pen.facet(snow, [0, tip], at(1, 0.44), at(0.5, 0.36), at(0.24, 0.56), at(-0.18, 0.38), at(-0.55, 0.58), at(-1, 0.5));
    }
  }
}

type Eyes = 'open' | 'half' | 'shut' | 'wink' | 'wide';

interface OwlLook {
  cloth: Cloth;
  colors: readonly [string, string, string];
  head: string;
  wing: string;
  ring: string;
  iris: string;
  beak: string;
  eyes: Eyes;
  /** Where it looks, -1 to 1 */
  gaze: number;
  extra: 'none' | 'star' | 'scarf' | 'whisper';
}

function drawOwl(pen: Pen, owl: OwlLook, line: string) {
  const { look } = pen;
  const { cloth, colors, head, wing, ring, iris, beak, eyes, gaze, extra } = owl;
  for (const s of [-1, 1]) for (const k of [-1, 0, 1]) pen.limb(beak, [[s * 0.13, -0.06], [s * 0.13 + k * 0.04, 0.035]], [0.022, 0.013], 0.014);
  for (const k of [0, 1]) {
    const [tip, foot, half] = LAYERS[k];
    clothForm(pen, layer(k), cloth, colors, [-half, tip, half, foot + 0.03], 0.125, pen.rim, line);
    // Folded wings are triangles too
    for (const s of [-1, 1]) {
      pen.poly(wing, [[s * half * 0.5, mix(tip, foot, 0.5)], [s * half, foot], [s * half * 0.36, foot - 0.03]], 0.012);
      pen.line(withAlpha(line, 0.5), 0.01, [s * half * 0.5, mix(tip, foot, 0.62)], [s * half * 0.68, foot - 0.03]);
    }
  }
  const skull: Dot[] = [[-0.215, -1.19], [-0.085, -1.035], [0, -1.06], [0.085, -1.035], [0.215, -1.19], [0.315, -0.6], [0.1, -0.53], [0, -0.46], [-0.1, -0.53], [-0.315, -0.6]];
  const trace = (c: Ctx) => {
    for (const point of skull) c.lineTo(...point);
    c.closePath();
  };
  pen.form(head, trace, pen.rim, line);
  pen.clip(trace, () => {
    pen.facet(wing, [-0.05, -1.08], [0, -0.82], [0.05, -1.08]);
    for (const s of [-1, 1]) pen.facet(wing, [s * 0.32, -0.62], [s * 0.25, -0.86], [s * 0.1, -0.52]);
  });
  for (const s of [-1, 1]) {
    const [x, y, r] = [s * 0.135, -0.775, 0.142];
    pen.ball(ring, x, y, r, r, 0, 0.018);
    if (pen.pixel > 70) for (let i = 0; i < 12; i++) pen.line(withAlpha(line, 0.45), 0.008, polar(r * 0.8, (i / 12) * TAU, x, y), polar(r * 0.96, (i / 12) * TAU, x, y));
    const closed = eyes === 'shut' || (eyes === 'wink' && s > 0);
    if (closed) {
      pen.arc(look.ink === ring ? look.pale : distinct(ring, [look.ink, look.pale], 90), 0.026, x, y - 0.03, 0.075, 0.12 * Math.PI, 0.88 * Math.PI);
      continue;
    }
    const wide = eyes === 'wide' ? 0.112 : 0.098;
    pen.ball(iris, x, y, wide, wide, 0, 0.014);
    pen.disc(look.ink, x + gaze * 0.026, y + 0.004, wide * 0.58);
    pen.disc(look.pale, x + gaze * 0.026 - 0.022, y - 0.026, wide * 0.2);
    if (eyes === 'half') pen.form(head, (c) => {
      c.moveTo(x - wide * 1.05, y - 0.012);
      c.arc(x, y - 0.012, wide * 1.05, Math.PI, TAU);
      c.closePath();
    }, 0.014);
  }
  pen.poly(beak, [[-0.045, -0.72], [0.045, -0.72], [0, -0.61]], 0.014);
  if (extra === 'star') pen.form(near(look, 48, 0.84), starAt(0, -1.2, 0.13), 0.018);
  if (extra === 'scarf') {
    const wool = distinct(head, [near(look, 4, 0.5), look.pale, look.ink], 95);
    pen.poly(wool, [[-0.33, -0.6], [0, -0.43], [0.33, -0.6], [0.34, -0.51], [0, -0.33], [-0.34, -0.51]], 0.016);
    pen.poly(wool, [[0.1, -0.42], [0.2, -0.46], [0.24, -0.18], [0.12, -0.16]], 0.016);
    for (const k of [0, 1]) pen.line(light(look, wool, 0.6), 0.018, [0.125, -0.32 + k * 0.08], [0.225, -0.34 + k * 0.08]);
  }
  if (extra === 'whisper') pen.poly(wing, [[0.4, -0.27], [0.36, -0.74], [0.17, -0.63], [0.26, -0.42]], 0.016);
}

/** He did not know that it was an owl. */
function woodcutter(pen: Pen, wear: Wear, owl: OwlLook, line: string) {
  const { look } = pen;
  const wood = near(look, 28, 0.5);
  pen.form(deep(look, wood, 0.2), (c) => {
    c.moveTo(-0.36, 0.03);
    c.lineTo(-0.32, -0.2);
    c.lineTo(-0.02, -0.2);
    c.lineTo(0.02, 0.03);
    c.closePath();
  });
  pen.ball(light(look, wood, 0.45), -0.17, -0.2, 0.155, 0.05);
  pen.arc(deep(look, wood, 0.2), 0.012, -0.17, -0.2, 0.035, 0, TAU);
  pen.at(-0.17, -0.18, 0.44, (p) => drawOwl(p, { ...owl, eyes: 'half', gaze: 1, extra: 'none' }, line));
  pen.at(0.28, 0.02, 0.82, (p) => {
    drawPerson(p, wear, { hip: [0, -0.46], neck: [-0.05, -0.77], hands: [[-0.12, -0.56], [0.17, -0.44]], feet: [[-0.08, 0], [0.08, 0]], arms: [1, -1], face: -1, nod: -0.24, mood: 'shut' }, {
      held: [(hat) => {
        hat.form(wear.hatColor, (c) => {
          c.moveTo(-0.12, 0);
          c.bezierCurveTo(-0.1, 0.14, 0.1, 0.14, 0.12, 0);
          c.closePath();
        }, 0.02);
        hat.ball(light(look, wear.hatColor, 0.5), 0, 0.12, 0.035, 0.035, 0, 0.014);
      }, (axe) => {
        axe.line(line, 0.05, [0, -0.1], [0.03, 0.42]);
        axe.line(wood, 0.032, [0, -0.1], [0.03, 0.42]);
        axe.poly(lerpColor(look.ink, look.pale, 0.68), [[0.0, 0.33], [0.17, 0.28], [0.19, 0.46], [0.02, 0.42]], 0.018);
      }],
    });
  }, 0, false, 0.034);
  for (const [x, y] of [[0.4, -0.86], [0.46, -0.76]]) pen.blob(light(look, near(look, 205, 0.7), 0.35), [[x, y - 0.045], [x + 0.022, y], [x, y + 0.022], [x - 0.022, y]], 0.01);
}

// scheme-mode: semantic — bg for the sky and the snow, foregrounds for needles and feathers
export const pineTriangleOwls: PatternGenerator = {
  name: 'pine-triangle-owls',
  displayName: 'Pine Triangle Owls',
  description:
    'A forest of layered triangle pines, and many of the pines are owls: one opens its eyes and then you see them all. A chick is a very small tree, one owl wears a star, two whisper, and a woodcutter apologises.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const owls = getParam(options, paramDefs, 'owls');
    const dark = getParam(options, paramDefs, 'night');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.43, 62) * getParam(options, paramDefs, 'treeSize');
    const { pen, halfX, halfY, line, paints } = openStage(ctx, options, look, unit, 0.015);
    const [slideX, slideY, first, step, clothStep, moonRoll] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const [across, down] = [0.9, 0.74];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];

    // The night falls on the trees as well
    const fall = (color: string, by = 0.45) => lerpColor(color, ink, dark * by);
    const green = look.single ? look.brights[0] : near(look, 145, 0.44);
    const blue = look.single ? look.brights[1] : near(look, 200, 0.44);
    const sky = look.night ? toned(look, lerpColor(bg, blue, 0.4), mix(0.24, 0.1, dark)) : lerpColor(lerpColor(pale, blue, mix(0.22, 0.86, dark)), ink, dark * 0.18);
    const levels = [0.36, 0.5, 0.42, 0.6];
    const needles = levels.map((level, i): [string, string] => {
      const base = lerpColor(green, i % 2 ? blue : green, 0.55);
      return [fall(toned(look, base, level)), fall(toned(look, base, level + 0.13))];
    });
    if (!look.single) needles.push([fall(toned(look, paints[1 % paints.length], 0.42)), fall(toned(look, paints[1 % paints.length], 0.55))]);
    const snow = lerpColor(pale, blue, 0.08 + dark * 0.14);
    const trunk = near(look, 24, 0.3);
    const moon = lerpColor(near(look, 48, 0.88), pale, 0.45);
    const rimColor = look.night ? lerpColor(line, bg, 0.5) : line;
    const kinds: readonly Cloth[] = ['scales', 'triangles', 'zigzag', 'dots', 'stripes', 'diamonds', 'leaves', 'bands', 'hearts', 'checks', 'waves', 'slant'];
    const stride = pick([1, 5, 7], clothStep);
    const moods: readonly Eyes[] = ['open', 'wide', 'half', 'open', 'shut', 'open', 'wink', 'wide', 'open', 'shut'];
    const moodStride = pick([1, 3, 7], step);
    const scenes = Math.floor(moonRoll * 11);

    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [top, bottom] = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY + 1.3 - offY) / down)];
    for (let row = top; row <= bottom; row++) {
      const y = offY + row * down;
      const shift = offX + (wrap(row, 2) ? across / 2 : 0);
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      const shown = (x: number) => Math.abs(x) < halfX + 0.56;
      const serialOf = (col: number) => col * 2 + row * 5;
      const sceneOf = (col: number) => wrap(serialOf(col) + scenes, 11);
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        // A moon behind one of the trees, or a hill of snow between two
        if (sceneOf(col) === 4 && shown(x)) {
          pen.ball(moon, x, y - 0.82, 0.52, 0.52, 0, 0.015);
          for (const [dx, dy, r] of [[-0.34, -1.05, 0.05], [0.36, -0.9, 0.07], [-0.3, -0.7, 0.035]]) pen.disc(deep(look, moon, 0.14), x + dx, y + dy, r);
        }
      }
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        if (shown(x + across / 2)) pen.poly(snow, [[x, y + 0.05], [x + across * 0.3, y - 0.07], [x + across * 0.62, y - 0.04], [x + across, y + 0.05], [x + across / 2, y + 0.09]], 0);
      }
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        if (!shown(x)) continue;
        const own = placeAt(row, col, 1);
        const [there, a, b, c, headRoll, gaze, lean, flake] = rolls(own, 8);
        const serial = serialOf(col);
        const scene = sceneOf(col);
        const colors = clothColors(look, paints, a, b, c).map((color) => fall(color, 0.3)) as [string, string, string];
        const head = distinct(colors[0], [fall(pick(paints, headRoll), 0.3), colors[1], colors[2], pale], 60);
        const owl: OwlLook = {
          cloth: kinds[wrap(serial * stride + Math.floor(first * 12), kinds.length)],
          colors,
          head,
          wing: distinct(head, [colors[1], colors[2], deep(look, head, 0.45)], 60),
          ring: distinct(head, [snow, light(look, head, 0.6), ink], 80),
          iris: near(look, 46, 0.8),
          beak: near(look, 32, 0.68),
          eyes: moods[wrap(serial * moodStride + Math.floor(headRoll * 3), moods.length)],
          gaze: gaze * 2 - 1,
          extra: scene === 7 ? 'star' : scene === 1 ? 'scarf' : 'none',
        };
        const whispers = scene === 9 ? 1 : wrap(serial - 2 + scenes, 11) === 9 ? -1 : 0;
        const isOwl = there < owls || scene === 7 || whispers !== 0;
        pen.at(x, y, 1, (spot) => {
          if (scene === 2) {
            const wear = wearOf(look, crowdAt(row, col), sky, paints);
            Object.assign(wear, { style: 6, legs: 'trousers', cloth: 1, build: 1.25, hat: 'none' });
            woodcutter(spot, wear, { ...owl, beak: near(look, 32, 0.68) }, rimColor);
          } else if (isOwl) {
            const tall = whispers ? 1 : 0.97 + lean * 0.09;
            spot.at(whispers * 0.05, 0, tall, (p) => drawOwl(p, whispers ? { ...owl, eyes: whispers > 0 ? 'half' : 'wide', gaze: whispers, extra: whispers > 0 ? 'whisper' : 'none' } : owl, rimColor), whispers * 0.1);
          } else drawTree(spot, needles[Math.floor(a * needles.length)], trunk, flake < 0.6 ? snow : null, rimColor);
        });
      }
      // Small trees in front, and some of them are chicks
      for (let col = from; col <= to; col++) {
        const x = shift + (col + 0.5) * across;
        const [what, size, tone, a, b] = rolls(placeAt(row, col, 2), 5);
        if (!shown(x) || what > 0.62) continue;
        pen.at(x + (size - 0.5) * 0.12, y + 0.07, 0.32 + size * 0.12, (p) => {
          if (what < 0.36 * (0.4 + owls)) drawOwl(p, {
            cloth: 'zigzag', colors: [snow, fall(pick(paints, tone), 0.3), pale], head: light(look, fall(pick(paints, tone), 0.3), 0.35), wing: fall(pick(paints, tone), 0.3), ring: snow, iris: near(look, 46, 0.8), beak: near(look, 32, 0.68), eyes: 'wide', gaze: a * 2 - 1, extra: b < 0.2 ? 'scarf' : 'none',
          }, rimColor);
          else drawTree(p, needles[Math.floor(tone * needles.length)], trunk, b < 0.6 ? snow : null, rimColor);
        }, 0, false, 0.03);
      }
    }
    // Snow is made of triangles as well
    const cell = 0.36;
    for (let j = Math.floor(-halfY / cell) - 1; j * cell < halfY + cell; j++) for (let i = Math.floor(-halfX / cell) - 1; i * cell < halfX + cell; i++) {
      const [a, b, c, d] = rolls(placeAt(j, i, 3), 4);
      if (c > 0.42) continue;
      const [x, y, r] = [(i + a) * cell, (j + b) * cell, 0.012 + d * 0.012];
      pen.facet(snow, [x, y - r], [x + r, y], [x, y + r], [x - r, y]);
    }
    ctx.restore();
  },
};
