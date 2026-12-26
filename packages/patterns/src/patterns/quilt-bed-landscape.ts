import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'patchSize', label: 'Patch Size', min: 0.7, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'landscape', label: 'Landscape (bare quilt to farmland)', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'sleepers', label: 'Sleepers', min: 0, max: 1, step: 0.05, defaultValue: 0.95 },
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

/** A tint of the background: `by` of a colour, a little lighter or darker than the paper itself */
const tint = (look: Look, color: string, by: number, level?: number) => (level === undefined ? lerpColor(look.bg, color, by) : toned(look, lerpColor(look.bg, color, by), level));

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

// ── Animals on four legs. They look to the right and stand on y = 0; the back is about 0.5 high. ─────────

interface Beast {
  kind: 'dog' | 'cat' | 'cow' | 'sheep' | 'goat' | 'horse' | 'pig';
  coat: string;
  mark: string;
  belly: string;
  /** Ears, muzzle, hooves */
  dark: string;
  patches?: boolean;
}
type BeastPose = 'stand' | 'walk' | 'run' | 'sit' | 'lie';

function beastHead(pen: Pen, { kind, coat, mark, belly, dark, patches }: Beast, mood: 'calm' | 'happy' | 'sleep') {
  const { look } = pen;
  const eyeOn = (base: string) => distinct(base, [look.ink, look.pale], 90);
  if (kind === 'cat') {
    for (const [x, c] of [[-0.6, patches ? mark : coat], [0.55, coat]] as const) pen.poly(c, [[x - 0.4, -0.42], [x + (x < 0 ? -0.12 : 0.14), -1.32], [x + 0.42, -0.62]]);
    pen.ball(coat, 0, 0, 1.04, 0.86);
    if (patches) pen.clip((c) => c.ellipse(0, 0, 1.02, 0.84, 0, 0, TAU), () => pen.disc(mark, -0.62, -0.5, 0.6, 0.6));
    pen.disc(belly, 0.16, 0.34, 0.46, 0.34);
    for (const x of [-0.26, 0.6]) {
      if (mood === 'calm') pen.disc(eyeOn(coat), x, -0.08, 0.13, 0.19);
      else pen.arc(eyeOn(coat), 0.1, x, mood === 'happy' ? 0.04 : -0.12, 0.18, mood === 'happy' ? Math.PI * 1.1 : 0.1 * Math.PI, mood === 'happy' ? Math.PI * 1.9 : 0.9 * Math.PI);
    }
    pen.disc(dark, 0.18, 0.16, 0.12, 0.09);
    pen.curve(eyeOn(belly), 0.07, [[-0.06, 0.32], [0.06, 0.42], [0.18, 0.26], [0.3, 0.42], [0.42, 0.32]]);
    for (const s of [-1, 1]) for (const k of [0, 1]) pen.line(eyeOn(coat), 0.04, [0.16 + s * 0.55, 0.3 + k * 0.14], [0.16 + s * 1.15, 0.2 + k * 0.28]);
    return;
  }
  const shape: Record<Exclude<Beast['kind'], 'cat'>, { skull: Dot[]; ear: Dot[]; nose: Dot; eye: Dot }> = {
    dog: { skull: [[-0.7, -0.3], [-0.2, -0.86], [0.45, -0.66], [0.75, -0.2], [1.5, -0.08], [1.62, 0.3], [1.1, 0.56], [0.2, 0.62], [-0.55, 0.42]], ear: [[-0.42, -0.62], [-0.1, -0.5], [-0.12, 0.3], [-0.5, 0.62], [-0.86, 0.2], [-0.76, -0.34]], nose: [1.54, -0.02], eye: [0.46, -0.2] },
    cow: { skull: [[-0.62, -0.42], [0, -0.78], [0.62, -0.56], [1.2, 0.1], [1.56, 0.44], [1.4, 0.92], [0.92, 0.92], [0.2, 0.5], [-0.5, 0.3]], ear: [[-0.3, -0.5], [-0.8, -0.86], [-1.24, -0.62], [-0.86, -0.22]], nose: [1.36, 0.5], eye: [0.5, -0.12] },
    sheep: { skull: [[-0.4, -0.4], [0.2, -0.62], [0.72, -0.34], [1.16, 0.22], [1.2, 0.62], [0.74, 0.76], [0, 0.44]], ear: [[0, -0.36], [-0.5, -0.3], [-0.86, 0.04], [-0.4, 0.08]], nose: [1.1, 0.34], eye: [0.5, -0.08] },
    goat: { skull: [[-0.44, -0.4], [0.1, -0.7], [0.62, -0.42], [1.24, 0.26], [1.22, 0.66], [0.7, 0.7], [0, 0.42]], ear: [[-0.1, -0.4], [-0.66, -0.36], [-0.98, 0.02], [-0.4, 0.04]], nose: [1.2, 0.36], eye: [0.44, -0.12] },
    horse: { skull: [[-0.6, -0.3], [-0.1, -0.7], [0.5, -0.5], [1.3, 0.3], [1.6, 0.74], [1.3, 1.06], [0.86, 0.94], [0.2, 0.52], [-0.5, 0.4]], ear: [[-0.3, -0.5], [-0.34, -1.2], [0.1, -0.64]], nose: [1.42, 0.66], eye: [0.38, -0.14] },
    pig: { skull: [[-0.7, -0.4], [0, -0.8], [0.6, -0.5], [1.1, -0.2], [1.36, 0], [1.34, 0.42], [1, 0.52], [0.2, 0.66], [-0.6, 0.4]], ear: [[-0.3, -0.7], [0.1, -1.1], [0.36, -0.36], [-0.1, -0.3]], nose: [1.3, 0.12], eye: [0.42, -0.2] },
  };
  const { skull, ear, nose, eye } = shape[kind];
  if (kind === 'cow' || kind === 'goat') for (const s of kind === 'cow' ? [0, 1] : [0]) pen.limb(lerpColor(look.pale, dark, 0.25), kind === 'cow' ? [[-0.2 + s * 0.36, -0.62], [-0.34 + s * 0.6, -1], [-0.1 + s * 0.34, -1.26]] : [[0, -0.6], [-0.3, -1.1], [-0.8, -1.3]], [0.15, 0.12, 0.04]);
  if (kind === 'pig') pen.blob(coat, ear);
  pen.blob(coat, skull);
  if (patches) pen.clip((c) => traceSmooth(c, skull), () => pen.disc(mark, -0.1, -0.3, 0.62, 0.7, 0.4));
  if (kind === 'cow' || kind === 'dog' || kind === 'horse' || kind === 'pig') pen.clip((c) => traceSmooth(c, skull), () => pen.disc(kind === 'pig' ? mark : belly, nose[0], nose[1] + 0.24, kind === 'pig' ? 0.26 : 0.56, 0.5));
  if (kind === 'sheep') for (const [x, y, r] of [[-0.3, -0.5, 0.36], [0.12, -0.7, 0.32], [-0.5, -0.1, 0.34]]) pen.ball(belly, x, y, r);
  if (kind !== 'pig') pen.blob(kind === 'dog' || kind === 'sheep' ? dark : coat, ear);
  if (kind === 'dog') pen.disc(look.ink, nose[0], nose[1], 0.2, 0.16);
  else pen.disc(lerpColor(dark, look.ink, 0.5), nose[0] - 0.1, nose[1], 0.09, 0.07);
  const face = eyeOn(patches && kind === 'cow' ? mark : coat);
  if (mood === 'calm') pen.disc(face, eye[0], eye[1], 0.12, 0.16);
  else pen.arc(face, 0.1, eye[0], eye[1] + (mood === 'happy' ? 0.08 : -0.06), 0.17, mood === 'happy' ? Math.PI * 1.1 : 0.1 * Math.PI, mood === 'happy' ? Math.PI * 1.9 : 0.9 * Math.PI);
  if (kind === 'dog') pen.curve(look.ink, 0.07, [[1.42, 0.26], [1.1, 0.36], [0.82, 0.26]]);
  if (kind === 'goat') pen.limb(belly, [[0.86, 0.7], [0.8, 1.2]], [0.16, 0.03]);
}

function drawBeast(pen: Pen, beast: Beast, pose: BeastPose, mood: 'calm' | 'happy' | 'sleep' = 'calm') {
  const { kind, coat, mark, belly, dark, patches } = beast;
  const heavy = kind === 'cow' || kind === 'horse' || kind === 'pig';
  const hoof = kind === 'cat' || kind === 'dog' ? belly : dark;
  const far = deep(pen.look, coat, 0.18);
  const thick = heavy ? 0.055 : 0.042;
  const leg = (color: string, points: readonly Dot[]) => {
    pen.limb(color, points, points.map((_, i) => thick * (i ? 0.82 : 1.5)));
    const [x, y] = points[points.length - 1];
    pen.ball(hoof, x + 0.018, y - 0.004, thick * 1.05, thick * 0.72);
  };
  const tail = (points: readonly Dot[]) => {
    if (kind === 'horse') pen.limb(mark, points, [0.04, 0.07, 0.05, 0.02]);
    else pen.limb(coat, points, kind === 'cat' ? [0.034, 0.034, 0.034, 0.026] : [0.03, 0.024, 0.018, kind === 'cow' ? 0.034 : 0.02]);
  };
  const head = (x: number, y: number, size: number, turn = 0) => pen.at(x, y, size, (h) => beastHead(h, beast, mood), turn, false, 0.1);
  const size = kind === 'cat' ? 0.15 : kind === 'cow' ? 0.15 : kind === 'horse' ? 0.15 : 0.145;
  const marks = (trace: (c: Ctx) => void) => {
    pen.clip(trace, () => {
      if (kind !== 'sheep') pen.disc(belly, 0, -0.16, 0.3, 0.08);
      if (patches) for (const [x, y, rx, ry] of [[-0.2, -0.46, 0.13, 0.1], [0.14, -0.36, 0.1, 0.12], [-0.04, -0.2, 0.08, 0.06]]) pen.disc(mark, x, y, rx, ry, 0.3);
    });
  };
  const wool = (points: readonly Dot[]) => {
    for (const [x, y] of points) pen.ball(belly, x, y, 0.1);
    for (const [x, y] of points) pen.disc(belly, x, y, 0.088);
  };
  if (pose === 'sit') {
    tail(kind === 'cat' ? [[-0.2, -0.06], [-0.36, -0.03], [-0.42, -0.16], [-0.34, -0.3]] : [[-0.2, -0.06], [-0.32, -0.1], [-0.38, -0.2], [-0.4, -0.28]]);
    leg(far, [[0.12, -0.4], [0.17, -0.2], [0.17, -0.03]]);
    const body: Dot[] = [[0.06, -0.62], [0.2, -0.5], [0.18, -0.24], [0.12, -0.02], [-0.18, 0], [-0.29, -0.12], [-0.2, -0.36], [-0.08, -0.56]];
    pen.blob(coat, body);
    marks((c) => traceSmooth(c, body));
    pen.curve(deep(pen.look, coat, 0.5), 0.014, [[-0.16, -0.24], [0, -0.2], [0.04, -0.04]]);
    leg(coat, [[0.1, -0.42], [0.1, -0.2], [0.09, -0.03]]);
    head(0.1, -0.7, size * 1.1);
    return;
  }
  if (pose === 'lie') {
    tail([[-0.34, -0.1], [-0.48, -0.05], [-0.58, -0.08], [-0.62, -0.16]]);
    const body: Dot[] = [[-0.38, -0.05], [-0.36, -0.2], [-0.12, -0.3], [0.2, -0.27], [0.36, -0.14], [0.34, 0], [-0.3, 0]];
    pen.blob(coat, body);
    if (kind === 'sheep') wool([[-0.28, -0.14], [-0.12, -0.24], [0.06, -0.26], [0.2, -0.18], [0, -0.12], [-0.14, -0.1]]);
    pen.clip((c) => traceSmooth(c, body), () => {
      if (patches) pen.disc(mark, -0.1, -0.24, 0.12, 0.08);
    });
    leg(coat, [[0.2, -0.06], [0.42, -0.03]]);
    head(0.36, mood === 'sleep' ? -0.14 : -0.32, size, mood === 'sleep' ? 0.2 : 0);
    return;
  }
  const strides: Record<'stand' | 'walk' | 'run', readonly (readonly Dot[])[]> = {
    stand: [[[-0.2, -0.26], [-0.18, -0.02]], [[0.24, -0.26], [0.26, -0.02]], [[-0.28, -0.3], [-0.29, 0]], [[0.18, -0.28], [0.17, 0]]],
    walk: [[[-0.2, -0.26], [-0.14, -0.12], [-0.08, -0.02]], [[0.22, -0.26], [0.32, -0.14], [0.36, -0.03]], [[-0.27, -0.3], [-0.31, -0.14], [-0.38, 0]], [[0.18, -0.28], [0.14, -0.14], [0.08, 0]]],
    run: [[[-0.24, -0.3], [-0.38, -0.2], [-0.52, -0.16]], [[0.24, -0.28], [0.4, -0.24], [0.54, -0.2]], [[-0.28, -0.3], [-0.36, -0.14], [-0.5, -0.06]], [[0.22, -0.28], [0.36, -0.16], [0.5, -0.08]]],
  };
  const [a, b, c1, d] = strides[pose];
  leg(far, a);
  leg(far, b);
  tail(kind === 'cat' ? [[-0.32, -0.42], [-0.46, -0.48], [-0.5, -0.64], [-0.44, -0.76]] : kind === 'dog' ? [[-0.32, -0.44], [-0.42, -0.5], [-0.48, -0.6], [-0.47, -0.7]] : [[-0.34, -0.46], [-0.42, -0.4], [-0.43, -0.28], [-0.42, -0.16]]);
  const body: Dot[] = kind === 'pig' || kind === 'cow' ? [[-0.36, -0.42], [-0.2, -0.54], [0.12, -0.52], [0.34, -0.5], [0.36, -0.3], [0.2, -0.17], [-0.16, -0.16], [-0.34, -0.24]] : [[-0.34, -0.4], [-0.2, -0.51], [0.1, -0.48], [0.32, -0.52], [0.34, -0.32], [0.2, -0.21], [-0.14, -0.23], [-0.32, -0.26]];
  if (kind === 'horse' || kind === 'goat') pen.limb(coat, [[0.24, -0.42], [0.36, -0.6], [0.42, -0.76]], [0.12, 0.09, 0.07]);
  pen.blob(coat, body);
  marks((c) => traceSmooth(c, body));
  if (kind === 'sheep') wool([[-0.28, -0.32], [-0.26, -0.44], [-0.12, -0.52], [0.04, -0.52], [0.2, -0.5], [0.28, -0.38], [0.18, -0.26], [0.02, -0.23], [-0.14, -0.24], [-0.02, -0.38], [0.12, -0.38], [-0.14, -0.38]]);
  leg(coat, c1);
  leg(coat, d);
  if (kind === 'horse') {
    pen.limb(mark, [[0.36, -0.88], [0.26, -0.7], [0.2, -0.52]], [0.04, 0.05, 0.02]);
    head(0.45, -0.82, size, 0.1);
  } else if (kind === 'goat') head(0.43, -0.82, size * 0.9);
  else head(0.4, kind === 'cat' ? -0.6 : -0.58, size);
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

/** The same clothes on a child: no beard and no grey hair */
const young = (look: Look, wear: Wear): Wear => ({ ...wear, child: true, style: wear.style === 6 ? 7 : wear.style, hair: look.hairs.includes(wear.hair) ? wear.hair : distinct(wear.skin, look.hairs, 60), build: Math.min(wear.build, 1.1) });

/** Puts a person on the ground at a place, `size` units tall */
const actor = (pen: Pen, wear: Wear, pose: Pose, x: number, y: number, size: number, mirror = false, extra?: Extras, turn = 0) => pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), turn, mirror, 0.05);

const heartAt = (x: number, y: number, r: number) => (c: Ctx) => {
  c.moveTo(x, y + r);
  c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.5, x, y - r * 0.45);
  c.bezierCurveTo(x + r * 0.9, y - r * 1.5, x + r * 1.9, y - r * 0.2, x, y + r);
};
const starAt = (x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => (c: Ctx) => {
  for (let i = 0; i < points * 2; i++) {
    const [a, b] = polar(i % 2 ? r * inner : r, (i / points) * Math.PI + turn, x, y);
    if (i) c.lineTo(a, b);
    else c.moveTo(a, b);
  }
  c.closePath();
};
/** Rolls through a list so that neighbours differ */
const cycle = <T,>(list: readonly T[], serial: number, first: number): T => list[wrap(serial + Math.floor(first * list.length), list.length)];

// ── Quilts. A quilt hangs from the line that a sleeper makes, from the pillow on the left to the feet on the right. ─────────

const [LEFT, RIGHT] = [-0.84, 1.0];

/** A hill under the quilt: where, how high, how wide */
type Hill = readonly [number, number, number];
/** A point on the quilt: `v` runs from the ridge (0) to the hem (1) */
type Surface = (x: number, v: number) => Dot;

function surfaceOf(hills: readonly Hill[], lift: number): Surface {
  return (x, v) => {
    const side = Math.min(1, (x - LEFT) / 0.16, (RIGHT - x) / 0.14);
    const edge = Math.max(0, side) ** 0.5;
    const top = 0.06 - edge * (0.2 + lift * hills.reduce((sum, [c, h, w]) => sum + h * Math.exp(-(((x - c) / w) ** 2)), 0));
    const hem = 0.44 + 0.022 * Math.sin(x * 9);
    return [x, mix(top, hem, v)];
  };
}
const slopeAt = (at: Surface, x: number, v: number) => {
  const [a, b] = [at(x - 0.05, v), at(x + 0.05, v)];
  return Math.atan2(b[1] - a[1], 0.1);
};

interface Night {
  pen: Pen;
  look: Look;
  line: string;
  paints: readonly string[];
  /** Surface of this quilt */
  on: Surface;
  /** Puts something on the quilt when there is enough landscape for the k-th thing */
  put(k: number, x: number, v: number, draw: (pen: Pen) => void, size?: number, lean?: number): void;
  /** Somebody small, standing on the quilt */
  folk(k: number, x: number, v: number, pose: Pose, mirror?: boolean, extra?: Extras, change?: Partial<Wear>): void;
  beast(k: number, x: number, v: number, kind: Beast['kind'], pose?: BeastPose, mirror?: boolean, size?: number): void;
}

// ── What grows and drives on a quilt. All stand on y = 0. ─────────

function house(pen: Pen, wall: string, roof: string, tower = false) {
  const { look } = pen;
  const lamp = near(look, 46, 0.84);
  pen.box(wall, -0.13, -0.16, 0.26, 0.16);
  pen.poly(roof, [[-0.17, -0.15], [-0.09, -0.28], [0.09, -0.28], [0.17, -0.15]]);
  pen.box(lamp, -0.09, -0.12, 0.06, 0.06, 0, 0.01);
  pen.box(deep(look, wall, 0.6), 0.03, -0.11, 0.06, 0.11, [0.03, 0.03, 0, 0], 0.01);
  if (tower) {
    pen.box(wall, 0.12, -0.32, 0.1, 0.32);
    pen.poly(roof, [[0.09, -0.31], [0.17, -0.5], [0.25, -0.31]]);
    pen.disc(lamp, 0.17, -0.23, 0.026);
  }
}
function barn(pen: Pen, wall: string) {
  const { look } = pen;
  pen.poly(wall, [[-0.18, 0], [-0.18, -0.18], [-0.12, -0.28], [0, -0.33], [0.12, -0.28], [0.18, -0.18], [0.18, 0]]);
  pen.curve(look.pale, 0.03, [[-0.21, -0.16], [-0.13, -0.29], [0, -0.35], [0.13, -0.29], [0.21, -0.16]]);
  pen.box(deep(look, wall, 0.45), -0.08, -0.15, 0.16, 0.15, 0, 0.012);
  for (const s of [-1, 1]) pen.line(look.pale, 0.018, [s * 0.075, -0.145], [-s * 0.075, -0.005]);
  pen.ball(near(look, 46, 0.84), 0, -0.225, 0.03);
}
function tree(pen: Pen, color: string, tall = false) {
  const { look } = pen;
  pen.line(near(look, 28, 0.3), 0.035, [0, 0], [0, -0.14]);
  if (tall) for (const [y, w] of [[-0.08, 0.13], [-0.18, 0.105], [-0.28, 0.075]] as const) pen.poly(color, [[-w, y], [0, y - 0.17], [w, y]]);
  else {
    pen.ball(color, 0, -0.23, 0.12, 0.13);
    pen.disc(light(look, color, 0.4), -0.04, -0.27, 0.035);
  }
}
function tractor(pen: Pen, color: string, thread: string) {
  const { look } = pen;
  const tyre = distinct(color, [lerpColor(look.ink, look.pale, 0.12), look.pale], 60);
  // The needle that it sews with
  pen.limb(light(look, look.ink, 0.72), [[-0.24, -0.3], [-0.27, -0.02], [-0.28, 0.08]], [0.024, 0.02, 0.004], 0.014);
  pen.curve(thread, 0.02, [[-0.24, -0.29], [-0.15, -0.38], [-0.08, -0.26]]);
  pen.line(look.ink, 0.03, [-0.25, -0.18], [-0.1, -0.14]);
  pen.box(color, -0.13, -0.2, 0.36, 0.12, 0.025);
  pen.box(light(look, near(look, 205, 0.8), 0.3), -0.11, -0.36, 0.16, 0.17, 0.015);
  pen.line(color, 0.035, [-0.14, -0.37], [0.08, -0.37]);
  pen.line(look.ink, 0.024, [0.16, -0.2], [0.16, -0.31]);
  for (const [x, r] of [[-0.06, 0.12], [0.18, 0.075]] as const) {
    pen.ball(tyre, x, -r, r);
    pen.disc(near(look, 46, 0.8), x, -r, r * 0.45);
  }
}
function lighthouse(pen: Pen, color: string) {
  const { look } = pen;
  pen.facet(withAlpha(near(look, 48, 0.9), 0.5), [0, -0.47], [-0.62, -0.68], [-0.62, -0.42]);
  const tower: Dot[] = [[-0.09, 0], [-0.06, -0.4], [0.06, -0.4], [0.09, 0]];
  pen.poly(look.pale, tower);
  for (const y of [-0.08, -0.24]) pen.facet(color, [-0.087, y], [-0.076, y - 0.08], [0.076, y - 0.08], [0.087, y]);
  pen.box(near(look, 48, 0.88), -0.045, -0.51, 0.09, 0.1, 0, 0.014);
  pen.poly(color, [[-0.075, -0.5], [0, -0.6], [0.075, -0.5]]);
  pen.line(look.ink, 0.022, [-0.085, -0.4], [0.085, -0.4]);
}
function windmill(pen: Pen, wall: string, sail: string) {
  const { look } = pen;
  pen.poly(wall, [[-0.12, 0], [-0.07, -0.3], [0.07, -0.3], [0.12, 0]]);
  pen.ball(deep(look, wall, 0.4), 0, -0.31, 0.085, 0.07);
  pen.box(near(look, 46, 0.84), -0.03, -0.16, 0.06, 0.07, 0, 0.01);
  for (let k = 0; k < 4; k++) pen.at(0, -0.32, 1, (p) => {
    p.box(sail, 0.05, -0.006, 0.2, 0.065, 0, 0.012);
    p.line(look.ink, 0.018, [0, 0], [0.26, 0]);
  }, (k / 4) * TAU + 0.5);
}
function train(pen: Pen, colors: readonly string[]) {
  const { look } = pen;
  for (let k = 0; k < 3; k++) {
    const x = -0.42 + k * 0.29;
    const color = colors[k % colors.length];
    pen.box(color, x - 0.12, k === 2 ? -0.16 : -0.18, 0.25, k === 2 ? 0.12 : 0.14, 0.02);
    if (k < 2) for (const dx of [-0.06, 0.05]) pen.box(near(look, 46, 0.84), x + dx - 0.03, -0.15, 0.06, 0.055, 0, 0.01);
    else {
      pen.box(color, x - 0.12, -0.27, 0.12, 0.13, 0.015);
      pen.box(near(look, 46, 0.84), x - 0.09, -0.245, 0.06, 0.06, 0, 0.01);
      pen.poly(look.ink, [[x + 0.05, -0.16], [x + 0.04, -0.26], [x + 0.12, -0.26], [x + 0.1, -0.16]]);
      for (const [dx, dy, r] of [[0.06, -0.33, 0.04], [0, -0.41, 0.055], [-0.1, -0.49, 0.07]]) pen.ball(look.pale, x + dx, dy, r);
    }
    for (const dx of [-0.06, 0.07]) pen.ball(look.ink, x + dx, -0.035, 0.036);
  }
}
function boat(pen: Pen, hull: string, sail: string) {
  pen.line(pen.look.ink, 0.024, [0, -0.06], [0, -0.38]);
  pen.poly(sail, [[0.02, -0.36], [0.17, -0.1], [0.02, -0.1]]);
  pen.poly(pen.look.pale, [[-0.02, -0.32], [-0.12, -0.1], [-0.02, -0.1]]);
  pen.poly(hull, [[-0.19, -0.07], [0.2, -0.07], [0.13, 0.03], [-0.12, 0.03]]);
}
function tent(pen: Pen, a: string, b: string) {
  pen.poly(a, [[-0.19, 0], [0, -0.27], [0.19, 0]]);
  for (const s of [-1, 1]) pen.facet(b, [0, -0.27], [s * 0.14, 0], [s * 0.08, 0]);
  pen.poly(near(pen.look, 46, 0.84), [[-0.05, 0], [0, -0.13], [0.05, 0]], 0.012);
}

// ── Nights ─────────

interface Scene {
  hills: readonly Hill[];
  /** Who lies there, and what looks out at the other end */
  who: 'one' | 'moon' | 'pair' | 'child';
  feet: 'two' | 'cape' | 'none' | 'socks';
  draw(night: Night): void;
}

/** A line of thread on the quilt */
function threadOn({ pen, on }: Night, color: string, width: number, points: readonly Dot[], dashed = false) {
  const path = points.map(([x, v]) => on(x, v));
  if (dashed) for (let i = 0; i < path.length - 1; i++) for (const t of [0.05, 0.55]) pen.line(color, width, between(path[i], path[i + 1], t), between(path[i], path[i + 1], t + 0.3));
  else {
    pen.curve(deep(pen.look, color, 0.6), width + 0.03, path);
    pen.curve(color, width, path);
  }
}

const SCENES: readonly Scene[] = [
  {
    // The hills are knees, and a tractor sews the fields
    hills: [[-0.5, 0.22, 0.22], [0.12, 0.62, 0.24], [0.75, 0.1, 0.2]], who: 'one', feet: 'two',
    draw: (n) => {
      threadOn(n, n.look.pale, 0.024, [[-0.62, 0.56], [-0.48, 0.55], [-0.34, 0.54], [-0.2, 0.52], [-0.06, 0.5]], true);
      n.put(1, 0.1, 0, (p) => barn(p, near(n.look, 6, 0.46)), 0.84);
      n.put(4, 0.52, 0.08, (p) => tree(p, near(n.look, 130, 0.42)), 0.9);
      n.put(5, 0.68, 0.06, (p) => tree(p, near(n.look, 110, 0.54)), 0.76);
      n.folk(3, -0.45, 0.04, STANCES.wave);
      n.beast(2, 0.55, 0.62, 'cow', 'stand', false, 0.36);
      n.put(0, 0.1, 0.52, (p) => tractor(p, n.paints[1 % n.paints.length], n.look.pale), 1.05);
    },
  },
  {
    // Sheep walk over a shoulder
    hills: [[-0.42, 0.5, 0.26], [0.32, 0.34, 0.24], [0.8, 0.06, 0.2]], who: 'one', feet: 'socks',
    draw: (n) => {
      n.put(4, 0.34, 0, (p) => windmill(p, n.look.pale, n.paints[0]), 1.05);
      n.beast(0, -0.62, 0.02, 'sheep', 'walk', false, 0.31);
      n.beast(1, -0.38, 0, 'sheep', 'walk', false, 0.33);
      n.beast(2, -0.12, 0.03, 'sheep', 'run', false, 0.31);
      n.folk(3, 0.1, 0.14, STANCES.point, true, {});
      n.beast(5, 0.42, 0.56, 'dog', 'run', true, 0.3);
      n.beast(6, 0.0, 0.62, 'sheep', 'lie', false, 0.36);
      n.put(5, 0.66, 0.12, (p) => tree(p, near(n.look, 130, 0.42), true), 0.9);
    },
  },
  {
    // The river is a blue thread, straight from the reel
    hills: [[-0.3, 0.34, 0.3], [0.5, 0.5, 0.24]], who: 'child', feet: 'none',
    draw: (n) => {
      const blue = near(n.look, 208, 0.56);
      n.put(3, -0.34, 0, (p) => house(p, n.look.pale, n.paints[0]), 0.95);
      threadOn(n, blue, 0.085, [[0.48, 0.02], [0.3, 0.16], [0.46, 0.34], [0.2, 0.48], [-0.12, 0.44], [-0.2, 0.68], [0.12, 0.8], [0.02, 1.02]]);
      n.put(0, 0.5, 0.02, (p) => {
        for (const y of [-0.28, 0.0]) p.box(near(n.look, 32, 0.62), -0.13, y - 0.05, 0.26, 0.05, 0.015);
        p.box(blue, -0.09, -0.29, 0.18, 0.24, 0.02);
        for (let y = -0.26; y < -0.06; y += 0.045) p.line(light(n.look, blue, 0.5), 0.012, [-0.085, y], [0.085, y + 0.015]);
      }, 1.05);
      n.put(1, 0.02, 0.5, (p) => boat(p, near(n.look, 10, 0.48), n.paints[2 % n.paints.length]), 0.9);
      n.folk(2, 0.64, 0.42, STANCES.sit, true, { held: [null, (p) => {
        p.line(near(n.look, 30, 0.36), 0.03, [0, 0], [0.5, -0.36]);
        p.line(n.look.pale, 0.014, [0.5, -0.36], [0.56, 0.2]);
      }] });
      n.beast(4, -0.55, 0.5, 'goat', 'stand', false, 0.34);
      n.put(5, 0.26, 0, (p) => tree(p, near(n.look, 130, 0.42)), 0.85);
    },
  },
  {
    // A foot sticks out: a cape with a lighthouse
    hills: [[-0.48, 0.3, 0.26], [0.16, 0.26, 0.3], [0.7, 0.3, 0.2]], who: 'one', feet: 'cape',
    draw: (n) => {
      n.put(1, 0.0, 0.02, (p) => house(p, n.paints[2 % n.paints.length], near(n.look, 6, 0.44)), 0.9);
      n.put(3, 0.26, 0.02, (p) => house(p, n.look.pale, n.paints[1 % n.paints.length]), 0.82);
      n.folk(2, 0.56, 0.02, STANCES.wave);
      n.beast(5, -0.4, 0.04, 'cat', 'sit', false, 0.4);
      threadOn(n, near(n.look, 208, 0.56), 0.03, [[-0.7, 0.72], [-0.5, 0.66], [-0.3, 0.72], [-0.1, 0.66], [0.1, 0.72], [0.3, 0.66], [0.5, 0.72], [0.7, 0.66]]);
      n.put(4, -0.16, 0.7, (p) => boat(p, near(n.look, 28, 0.44), n.paints[0]), 1);
      n.put(6, 0.42, 0.7, (p) => boat(p, near(n.look, 6, 0.46), n.paints[1 % n.paints.length]), 0.8);
    },
  },
  {
    // The night itself is tucked in
    hills: [[-0.2, 0.52, 0.36], [0.5, 0.28, 0.26]], who: 'moon', feet: 'none',
    draw: (n) => {
      const gold = near(n.look, 48, 0.86);
      n.folk(0, -0.52, 0.26, STANCES.pull, false);
      n.folk(1, -0.3, 0.44, STANCES.pull, false);
      n.put(2, 0.02, 0, (p) => tent(p, n.paints[0], n.look.pale), 1);
      n.beast(3, 0.34, 0.04, 'dog', 'sit', true, 0.36);
      n.folk(4, 0.56, 0.05, STANCES.lift, false, { held: [(p) => p.form(gold, starAt(0.13, -0.12, 0.16), 0.016), null] });
      n.put(5, 0.78, 0.1, (p) => tree(p, near(n.look, 150, 0.4), true), 0.85);
      for (const [x, v] of [[0.1, 0.62], [0.42, 0.5], [0.7, 0.66]]) n.put(6, x, v, (p) => p.form(gold, starAt(0, 0, 0.07), 0.014));
    },
  },
  {
    // The night train goes round the hip
    hills: [[-0.55, 0.2, 0.2], [0.02, 0.44, 0.3], [0.62, 0.3, 0.2]], who: 'one', feet: 'two',
    draw: (n) => {
      const track: Dot[] = [[-0.76, 0.5], [-0.4, 0.42], [0, 0.44], [0.4, 0.42], [0.86, 0.5]];
      threadOn(n, near(n.look, 30, 0.4), 0.045, track);
      n.put(2, 0.0, 0.02, (p) => house(p, n.look.pale, n.paints[0], true), 1);
      n.put(3, 0.6, 0.02, (p) => house(p, n.paints[2 % n.paints.length], near(n.look, 6, 0.44)), 0.85);
      n.put(5, -0.24, 0.05, (p) => tree(p, near(n.look, 130, 0.42)), 0.84);
      n.put(0, 0.12, 0.43, (p) => train(p, n.paints), 0.96);
      n.folk(1, -0.52, 0.1, STANCES.cheer);
      n.beast(4, 0.5, 0.74, 'horse', 'run', false, 0.34);
    },
  },
  {
    // A child that curls up makes an island with one mill
    hills: [[-0.24, 0.56, 0.3], [0.22, 0.3, 0.2], [0.72, 0.04, 0.2]], who: 'child', feet: 'none',
    draw: (n) => {
      n.put(0, -0.24, 0, (p) => windmill(p, n.paints[1 % n.paints.length], n.look.pale), 1.1);
      n.folk(1, 0.26, 0.02, STANCES.run, false, { held: [null, (p) => {
        p.line(n.look.pale, 0.016, [0, 0], [0.5, -0.5]);
        p.poly(n.paints[0], [[0.5, -0.5], [0.52, -0.74], [0.78, -0.82], [0.72, -0.58]], 0.02);
      }] });
      n.beast(2, 0.72, 0.04, 'cat', 'lie', true, 0.62);
      n.beast(3, -0.55, 0.46, 'pig', 'walk', false, 0.34);
      n.beast(4, -0.28, 0.52, 'pig', 'walk', false, 0.3);
      n.put(5, 0.36, 0.6, (p) => {
        for (const [x, y] of [[-0.09, 0], [0.09, 0], [0, -0.11]]) {
          p.ball(near(n.look, 44, 0.74), x, y - 0.07, 0.085, 0.075);
          p.arc(near(n.look, 34, 0.5), 0.014, x, y - 0.07, 0.04, 0, TAU * 0.8);
        }
      });
    },
  },
  {
    // Two of them, so there is a valley with a village
    hills: [[-0.52, 0.42, 0.2], [0.05, 0.12, 0.2], [0.6, 0.46, 0.22]], who: 'pair', feet: 'none',
    draw: (n) => {
      n.put(1, -0.02, 0.03, (p) => house(p, n.paints[1 % n.paints.length], near(n.look, 6, 0.44), true), 1.06);
      n.put(0, -0.5, 0, (p) => tree(p, near(n.look, 130, 0.42), true), 1);
      n.put(4, -0.64, 0.08, (p) => tree(p, near(n.look, 150, 0.5), true), 0.8);
      n.folk(2, 0.6, 0.0, STANCES.point, true);
      n.beast(3, 0.42, 0.52, 'horse', 'walk', true, 0.36);
      n.beast(5, -0.36, 0.56, 'cow', 'lie', false, 0.4);
      n.put(6, 0.02, 0.6, (p) => tree(p, near(n.look, 100, 0.54)), 0.9);
    },
  },
];

/** A big sole with its toes, seen from the end of the bed */
function sole(pen: Pen, skin: string, x: number, y: number, size: number, turn: number, mirror: boolean) {
  pen.at(x, y, size, (p) => {
    for (const [tx, ty, r] of [[-0.24, -0.5, 0.15], [0, -0.56, 0.11], [0.15, -0.52, 0.095], [0.27, -0.45, 0.085], [0.36, -0.36, 0.075]]) p.ball(skin, tx, ty, r);
    p.blob(skin, [[-0.3, -0.4], [0.05, -0.46], [0.36, -0.26], [0.26, 0.1], [0.2, 0.46], [-0.08, 0.54], [-0.24, 0.3], [-0.24, 0]]);
    p.disc(lerpColor(skin, near(pen.look, 8, 0.5), 0.3), 0.02, -0.22, 0.22, 0.13);
    p.disc(lerpColor(skin, near(pen.look, 8, 0.5), 0.3), 0, 0.33, 0.13, 0.12);
  }, turn, mirror, 0.05);
}

// scheme-mode: semantic — bg tints the dark room, foregrounds are the patches
export const quiltBedLandscape: PatternGenerator = {
  name: 'quilt-bed-landscape',
  displayName: 'Quilt Bed Landscape',
  description:
    'Patchwork fields swell over people asleep: the hills are knees, a tractor sews the fields, sheep walk over a shoulder, the river is a blue thread, a foot sticks out as a cape with a lighthouse, and the night itself is tucked in.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const patchSize = getParam(options, paramDefs, 'patchSize');
    const landscape = getParam(options, paramDefs, 'landscape');
    const sleepers = getParam(options, paramDefs, 'sleepers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.39, 70);
    const { pen, halfX, halfY, line, paints } = openStage(ctx, options, look, unit, 0.016);
    const [slideX, slideY, first, step, hueRoll, clothRoll] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const [across, down] = [2.86, 1.22];
    const [offX, offY] = [(slideX - 0.5) * across, 0.3 + (slideY - 0.5) * 0.4];
    const stride = pick([1, 3, 5], step);
    const wood = near(look, 28, 0.46);
    const sheet = night ? lerpColor(ink, pale, 0.86) : pale;
    const room = toned(look, lerpColor(bg, near(look, 215, 0.56), 0.62), night ? 0.2 : 0.62);
    const gold = near(look, 48, 0.86);
    pen.flat(room, -halfX, -halfY, halfX * 2, halfY * 2);

    for (let row = Math.floor((-halfY - offY - 0.6) / down); offY + row * down < halfY + 1.1; row++) {
      const y = offY + row * down;
      if (y < -halfY - 0.7) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const cols: number[] = [];
      for (let col = Math.floor((-halfX - shift) / across) - 1; shift + col * across < halfX + across * 0.6; col++) if (shift + col * across > -halfX - across * 0.6) cols.push(col);
      // The stretch between two beds: a rug, a table, and a lamp that is the moon
      for (const col of cols) pen.at(shift + (col + 0.5) * across, y, 1, (at) => {
        const cloth = paints[wrap(col + row, paints.length)];
        at.disc(withAlpha(gold, 0.16), 0, -0.44, 0.36);
        at.disc(withAlpha(gold, 0.2), 0, -0.44, 0.25);
        at.box(wood, -0.12, 0.0, 0.24, 0.42, 0.02);
        at.box(light(look, wood, 0.25), -0.15, -0.04, 0.3, 0.06, 0.02);
        for (const dy of [0.09, 0.24]) {
          at.box(cloth, -0.085, dy, 0.17, 0.11, 0.015, 0.012);
          at.disc(gold, 0, dy + 0.055, 0.018);
        }
        at.line(line, 0.03, [0, -0.04], [0, -0.26]);
        at.ball(line, 0, -0.05, 0.07, 0.025, 0, 0);
        const moonly = wrap(col + row, 3) > 0;
        at.form(gold, (c) => {
          if (!moonly) return c.arc(0, -0.42, 0.16, 0, TAU);
          c.arc(0, -0.42, 0.17, -0.9, Math.PI + 0.9 - 0.5, false);
          c.quadraticCurveTo(0.02, -0.3, Math.cos(-0.9) * 0.17, -0.42 + Math.sin(-0.9) * 0.17);
        }, 0.016);
        if (!moonly) {
          for (const s of [-1, 1]) at.arc(line, 0.014, s * 0.055, -0.43, 0.025, 0.1, Math.PI - 0.1);
          at.arc(line, 0.014, 0, -0.38, 0.03, 0.4, Math.PI - 0.4);
        }
      });
      for (const col of cols) {
        const serial = col + row * 3;
        const [has, frame, coverA] = rolls(placeAt(row, col, 1), 3);
        const awake = has > 0.5 + sleepers * 0.5;
        const scene = cycle(SCENES, serial * stride, first);
        const on = surfaceOf(scene.hills, (awake ? 0.5 : 1) * (0.82 + landscape * 0.25));
        const hues = paints.map((_, i) => paints[wrap(i + serial + Math.floor(hueRoll * 7), paints.length)]);
        pen.at(shift + col * across, y, 1, (at) => {
          const bedWood = pick([wood, hues[0], deep(look, wood, 0.2), hues[1 % hues.length]], frame);
          const own = crowdAt(row, col, 0);
          const wear = wearOf(look, own, sheet, paints);
          const other = wearOf(look, crowdAt(row, col, 1), sheet, paints);
          // Bed
          for (const x of [-1.17, 1.13]) at.box(deep(look, bedWood, 0.3), x - 0.035, 0.3, 0.07, 0.2);
          at.form(bedWood, (c) => {
            c.moveTo(-1.26, 0.3);
            c.lineTo(-1.26, -0.36);
            c.bezierCurveTo(-1.2, -0.62, -0.84, -0.62, -0.78, -0.36);
            c.lineTo(-0.78, 0.3);
            c.closePath();
          });
          at.form(light(look, bedWood, 0.28), heartAt(-1.02, -0.45, 0.055), 0.01);
          at.box(sheet, -1.2, 0.02, 2.34, 0.3, 0.05);
          at.line(tint(look, hues[0], 0.5, 0.7), 0.03, [-1.16, 0.2], [1.1, 0.2]);
          at.blob(sheet, [[-1.22, -0.02], [-1.25, -0.28], [-1.0, -0.33], [-0.72, -0.27], [-0.7, 0.0], [-0.95, 0.06]]);
          at.curve(deep(look, sheet, 0.2), 0.014, [[-1.17, -0.06], [-1.0, -0.02], [-0.78, -0.05]]);
          // Heads
          const cap: Partial<Wear> = frame < 0.6 ? { hat: 'bobble', hatColor: distinct(wear.hair, [hues[2 % hues.length], hues[0], pale], 80) } : { hat: 'none' };
          if (!awake) {
            if (scene.who === 'moon') {
              at.disc(withAlpha(gold, 0.2), -0.94, -0.26, 0.36);
              at.at(-0.94, -0.24, 0.23, (h) => {
                h.ball(gold, 0, 0, 1);
                for (const [x, dy, r] of [[-0.55, 0.45, 0.16], [0.6, 0.5, 0.12], [0.62, -0.2, 0.09]]) h.disc(deep(look, gold, 0.12), x, dy, r);
                for (const s of [-1, 1]) {
                  h.arc(ink, 0.09, s * 0.34, 0, 0.17, 0.1, Math.PI - 0.1);
                  h.disc(withAlpha(near(look, 8, 0.56), 0.6), s * 0.6, 0.26, 0.16, 0.11);
                }
                h.arc(ink, 0.09, 0, 0.26, 0.2, 0.4, Math.PI - 0.4);
                drawHat(h, 'bobble', near(look, 230, 0.42), true);
              }, -0.2, false, 0.07);
            } else {
              if (scene.who === 'pair') at.at(-0.78, -0.33, 0.145, (h) => drawHead(h, { ...other, hat: 'none' }, 0, 'sleep'), 0.12, false, 0.09);
              at.at(-0.98, -0.21, scene.who === 'child' ? 0.15 : 0.175, (h) => drawHead(h, { ...(scene.who === 'child' ? young(look, wear) : wear), hat: 'none', ...cap }, 0, 'sleep'), -0.22, false, 0.08);
            }
          }
          // The far end: feet before the quilt falls over the ankles
          if (!awake && (scene.feet === 'two' || scene.feet === 'socks')) for (const [k, x] of [1.0, 1.13].entries()) {
            if (scene.feet === 'two') sole(at, wear.skin, x, -0.05, 0.3, 0.02 + k * 0.16, k === 0);
            else clothForm(at, (c) => traceSmooth(c, [[x - 0.08, -0.2], [x + 0.03, -0.26], [x + 0.09, -0.16], [x + 0.06, 0.06], [x - 0.06, 0.08]]), 'bands', [hues[0], sheet, hues[1 % hues.length]], [x - 0.12, -0.3, x + 0.12, 0.1], 0.09);
          }
          if (!awake && scene.feet === 'cape') at.at(1.0, 0, 1, (p) => {
            // One long foot on its side, the toes point out to sea
            p.blob(wear.skin, [[-0.2, -0.1], [0.0, -0.24], [0.12, -0.44], [0.2, -0.5], [0.27, -0.42], [0.25, -0.2], [0.2, 0.0], [0.02, 0.09], [-0.2, 0.08]]);
            p.arc(deep(look, wear.skin, 0.4), 0.014, 0.21, -0.45, 0.035, Math.PI, TAU);
            if (landscape > 0.05) p.at(0.06, -0.26, 0.8, (q) => lighthouse(q, near(look, 6, 0.48)));
          });
          // Quilt
          const steps = 26;
          const ridge: Dot[] = Array.from({ length: steps + 1 }, (_, i) => on(mix(LEFT, RIGHT, i / steps), 0));
          const hem: Dot[] = Array.from({ length: steps + 1 }, (_, i) => on(mix(RIGHT, LEFT, i / steps), 1));
          const trace = (c: Ctx) => {
            for (const [i, dot] of [...ridge, ...hem].entries()) if (i) c.lineTo(...dot);
            else c.moveTo(...dot);
            c.closePath();
          };
          at.form(hues[0], trace, 0.034, line);
          const wide = 0.27 * patchSize;
          const rows = Math.max(2, Math.round(0.86 / wide));
          const n0 = Math.ceil((RIGHT - LEFT) / wide) + 1;
          const base = Math.floor(clothRoll * CLOTHS.length) + serial * 5;
          at.clip(trace, () => {
            const seams: [Dot[], number][] = [];
            for (let r = 0; r < rows; r++) for (let k = 0; k < n0; k++) {
              // Fields are a little askew, and every second row begins half a patch later
              const lean = (v: number) => 0.05 * Math.sin(v * 5 + serial);
              const xa = LEFT + (k - (r % 2) * 0.5) * wide;
              const [va, vb] = [r / rows, (r + 1) / rows];
              const corner = (x: number, v: number) => on(Math.max(LEFT, Math.min(RIGHT, x + lean(v))), v);
              const shape: Dot[] = [corner(xa, va), corner(xa + wide / 3, va), corner(xa + (wide * 2) / 3, va), corner(xa + wide, va), corner(xa + wide, vb), corner(xa + (wide * 2) / 3, vb), corner(xa + wide / 3, vb), corner(xa, vb)];
              const mid = corner(xa + wide / 2, (va + vb) / 2);
              const slope = slopeAt(on, mid[0], (va + vb) / 2);
              const [a, b, c] = rolls(placeAt(row, col, 10 + r * 24 + k), 3);
              const shade = Math.max(0, Math.min(0.32, slope * 0.3)) + (vb > 0.8 ? 0.1 : 0);
              const [plain, mark, extra] = clothColors(look, hues, wrap(a * 0.5 + (k * 2 + r * 3) / 7, 1), b, c);
              // Printed marks stay calmer than what walks over them
              const set = [plain, lerpColor(mark, plain, 0.3), lerpColor(extra, plain, 0.3)];
              const dark = set.map((color) => deep(look, slope < -0.15 ? light(look, color, 0.12) : color, shade)) as [string, string, string];
              at.poly(dark[0], shape, 0);
              const high = Math.max(...shape.map(([, py]) => py)) - Math.min(...shape.map(([, py]) => py));
              if (at.pixel * wide > 11) at.clip((q) => {
                for (const [i, dot] of shape.entries()) if (i) q.lineTo(...dot);
                else q.moveTo(...dot);
                q.closePath();
              }, () => at.at(mid[0], mid[1], 1, (p) => drawCloth(p, CLOTHS[wrap(base + k * 7 + r * 4, CLOTHS.length)], dark, [-wide * 0.64, -high * 0.66, wide * 0.64, high * 0.66], Math.max(0.1 * Math.sqrt(patchSize), 11 / at.pixel)), slope * 0.7));
              seams.push([shape, slope]);
            }
            // Seams, with stitches where there is room
            ctx.beginPath();
            for (const [shape] of seams) for (const [i, dot] of shape.entries()) if (i) ctx.lineTo(...dot);
            else ctx.moveTo(...dot);
            ctx.lineJoin = 'round';
            ctx.lineWidth = Math.max(0.018, 0.9 / at.pixel);
            ctx.strokeStyle = line;
            ctx.stroke();
            if (at.pixel > 90) {
              ctx.beginPath();
              for (const [shape] of seams) for (const s of [0.25, 0.75]) {
                const foot = between(shape[0], shape[7], s);
                ctx.moveTo(foot[0] + 0.016, foot[1]);
                ctx.lineTo(foot[0] + 0.05, foot[1] + 0.006);
                const head = between(shape[0], shape[3], s);
                ctx.moveTo(head[0], head[1] + 0.016);
                ctx.lineTo(head[0], head[1] + 0.045);
              }
              ctx.lineWidth = 0.011;
              ctx.lineCap = 'round';
              ctx.strokeStyle = sheet;
              ctx.stroke();
            }
          });
          // The sheet is folded over the edge at the pillow
          const fold: Dot[] = [on(LEFT, 0), on(LEFT + 0.05, 0), on(LEFT + 0.13, 0), on(LEFT + 0.12, 0.5), on(LEFT + 0.1, 1), on(LEFT, 1)];
          at.poly(sheet, fold);
          at.line(hues[0], 0.02, on(LEFT + 0.075, 0.12), on(LEFT + 0.07, 0.92));
          // Two hands hold on to it
          if (!awake && (scene.who === 'one' || scene.who === 'child')) for (const v of [0.12, 0.3]) at.ball(wear.skin, ...on(LEFT + 0.1, v), 0.05, 0.04, 0.3);
          const colors = [hues[1 % hues.length], hues[2 % hues.length], hues[0]];
          const night: Night = {
            pen: at, look, line, paints: colors, on,
            put: (k, x, v, draw, size = 1, lean = 0.5) => {
              if (k / 7 >= landscape) return;
              const [px, py] = on(x, v);
              at.at(px, py + 0.02, size, draw, slopeAt(on, x, v) * lean * (v > 0.3 ? 0.4 : 0.6));
            },
            folk: (k, x, v, pose, mirror = false, extra = {}, change = {}) => {
              const someone = wearOf(look, crowdAt(row, col, 4 + k), colors[0], paints);
              if (k / 7 >= landscape) return;
              const [px, py] = on(x, v);
              actor(at, { ...someone, ...change }, pose, px, py + 0.015, 0.31, mirror, extra);
            },
            beast: (k, x, v, kind, pose = 'stand', mirror = false, size = 0.34) => {
              if (k / 7 >= landscape) return;
              const [px, py] = on(x, v);
              const brown = near(look, 26, 0.36);
              const coats: Record<Beast['kind'], Beast> = {
                dog: { kind, coat: near(look, 30, 0.62), mark: brown, belly: pale, dark: brown },
                cat: { kind, coat: near(look, 30, 0.66), mark: brown, belly: pale, dark: brown, patches: true },
                cow: { kind, coat: pale, mark: brown, belly: near(look, 8, 0.74), dark: brown, patches: true },
                sheep: { kind, coat: lerpColor(ink, brown, 0.5), mark: pale, belly: pale, dark: lerpColor(ink, brown, 0.3) },
                goat: { kind, coat: light(look, brown, 0.6), mark: pale, belly: pale, dark: brown },
                horse: { kind, coat: near(look, 24, 0.5), mark: ink, belly: pale, dark: brown },
                pig: { kind, coat: near(look, 4, 0.72), mark: near(look, 4, 0.58), belly: near(look, 4, 0.8), dark: near(look, 4, 0.5) },
              };
              at.at(px, py + 0.015, size, (p) => drawBeast(p, coats[kind], pose, pose === 'lie' ? 'sleep' : 'happy'), slopeAt(on, x, v) * 0.5, mirror, 0.045);
            },
          };
          scene.draw(night);
          // Somebody small at the edge of the bed
          if (!awake && coverA < sleepers * 0.8) {
            const [ex, ey] = on(-0.66, 0.42);
            if (coverA < 0.3) at.at(ex, ey, 0.115, (h) => {
              const bear = near(look, 30, 0.56);
              for (const s of [-1, 1]) h.ball(bear, s * 0.7, -0.72, 0.36);
              h.ball(bear, 0, 0, 1, 0.92);
              h.ball(light(look, bear, 0.5), 0, 0.32, 0.44, 0.34);
              h.disc(ink, 0, 0.18, 0.15, 0.11);
              for (const s of [-1, 1]) h.arc(ink, 0.1, s * 0.4, -0.1, 0.15, 0.1, Math.PI - 0.1);
            }, -0.15, false, 0.1);
          }
        });
      }
    }
    ctx.restore();
  },
};
