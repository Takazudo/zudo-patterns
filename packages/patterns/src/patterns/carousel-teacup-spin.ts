import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cupSize', label: 'Cup Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'riders', label: 'Riders', min: 0.35, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'spinTracks', label: 'Spin Tracks', min: 2, max: 7, step: 1, defaultValue: 5 },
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

/** A form filled with cloth */
function clothForm(pen: Pen, trace: (ctx: Ctx) => void, kind: Cloth, colors: readonly [string, string, string], area: Area, size: number, rim = pen.rim, edge?: string) {
  pen.form(colors[0], trace, rim, edge);
  if (pen.pixel * size > 1.6) pen.clip(trace, () => drawCloth(pen, kind, colors, area, size));
}

// ── Poses for people ─────────

/** The same clothes on a child: no beard and no grey hair */
const young = (look: Look, wear: Wear): Wear => ({ ...wear, child: true, style: wear.style === 6 ? 7 : wear.style, hair: look.hairs.includes(wear.hair) ? wear.hair : distinct(wear.skin, look.hairs, 60), build: Math.min(wear.build, 1.1) });

/** Puts a person on the ground at a place, `size` units tall */
const actor = (pen: Pen, wear: Wear, pose: Pose, x: number, y: number, size: number, mirror = false, extra?: Extras, turn = 0) => pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), turn, mirror, 0.024);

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

// ── Cats ─────────

interface Coat {
  base: string;
  mark: string;
  second: string;
  belly: string;
  eye: string;
  kind: 'tabby' | 'plain' | 'bib' | 'patches' | 'mask' | 'spots' | 'cap';
}

type Doze = 'sleep' | 'happy' | 'awake';

/** Radius one, from the front */
function catHead(pen: Pen, look: Look, { base, mark, second, belly, eye, kind }: Coat, mood: Doze, pink: string) {
  for (const s of [-1, 1]) {
    const ear = kind === 'mask' || (kind === 'patches' && s < 0) || kind === 'cap' ? mark : kind === 'patches' ? second : base;
    pen.poly(ear, [[s * 0.18, -0.72], [s * 0.82, -1.42], [s * 1, -0.2]]);
    pen.facet(pink, [s * 0.44, -0.78], [s * 0.76, -1.12], [s * 0.82, -0.52]);
  }
  const skull: Dot[] = [[0, -0.88], [0.62, -0.76], [1.02, -0.2], [1.04, 0.24], [0.7, 0.72], [0, 0.88], [-0.7, 0.72], [-1.04, 0.24], [-1.02, -0.2], [-0.62, -0.76]];
  const trace = (c: Ctx) => traceSmooth(c, skull);
  pen.form(base, trace);
  pen.clip(trace, () => {
    if (kind === 'tabby') {
      for (const x of [-0.3, 0, 0.3]) pen.limb(mark, [[x * 1.2, -0.95], [x * 0.8, -0.44]], [0.1, 0.03], 0);
      for (const s of [-1, 1]) for (const y of [0.1, 0.36]) pen.limb(mark, [[s * 1.1, y - 0.04], [s * 0.72, y + 0.04]], [0.07, 0.02], 0);
    }
    if (kind === 'patches') {
      pen.disc(mark, -0.62, -0.46, 0.6, 0.64, 0.4);
      pen.disc(second, 0.8, -0.58, 0.48, 0.5);
    }
    if (kind === 'spots') for (const [x, y] of [[-0.3, -0.6], [0, -0.68], [0.3, -0.6], [-0.84, 0.2], [0.84, 0.2]]) pen.disc(mark, x, y, 0.11, 0.09);
    if (kind === 'mask') pen.disc(mark, 0, 0.16, 0.7, 0.62);
    if (kind === 'cap') pen.blob(mark, [[-1.2, -0.1], [-0.4, -0.3], [0, -0.6], [0.4, -0.3], [1.2, -0.1], [0.8, -1.2], [-0.8, -1.2]], 0);
    if (kind === 'bib') pen.facet(belly, [0, -0.56], [0.34, 0.2], [0.8, 1.1], [-0.8, 1.1], [-0.34, 0.2]);
  });
  const muzzle = kind === 'mask' ? lerpColor(mark, base, 0.28) : belly;
  for (const s of [-1, 1]) pen.disc(muzzle, s * 0.2, 0.36, 0.3, 0.25);
  for (const s of [-1, 1]) {
    const [x, y] = [s * 0.45, -0.04];
    const under = kind === 'mask' || (kind === 'patches' && s < 0) ? mark : base;
    if (mood === 'awake') {
      pen.ball(eye, x, y, 0.24, 0.25, 0, 0.08);
      pen.disc(look.ink, x, y + 0.01, 0.11, 0.21);
      pen.disc(look.pale, x - 0.06, y - 0.09, 0.055);
    } else pen.arc(distinct(under, [look.ink, look.pale], 95), 0.11, x, y + (mood === 'happy' ? 0.1 : -0.08), 0.21, mood === 'happy' ? Math.PI * 1.1 : Math.PI * 0.1, mood === 'happy' ? Math.PI * 1.9 : Math.PI * 0.9);
  }
  const lip = distinct(muzzle, [look.ink, look.pale], 95);
  pen.curve(lip, 0.07, [[-0.26, 0.42], [-0.12, 0.5], [0, 0.34], [0.12, 0.5], [0.26, 0.42]]);
  pen.disc(pink, 0, 0.22, 0.14, 0.1);
  for (const s of [-1, 1]) for (const k of [-1, 1]) pen.line(lip, 0.03, [s * 0.5, 0.38 + k * 0.07], [s * 1.08, 0.36 + k * 0.17]);
}

/** Marks inside a body outline */
function furOf(pen: Pen, { mark, second, belly, kind }: Coat, trace: (c: Ctx) => void, [x0, y0, x1, y1]: readonly [number, number, number, number]) {
  const at = (u: number, v: number): Dot => [mix(x0, x1, u), mix(y0, y1, v)];
  const w = x1 - x0;
  pen.clip(trace, () => {
    if (kind === 'tabby') for (let i = 0; i < 5; i++) pen.limb(mark, [at(0.14 + i * 0.18, -0.1), at(0.16 + i * 0.18, 0.45)], [w * 0.035, w * 0.006], 0);
    if (kind === 'patches') {
      pen.disc(mark, ...at(0.25, 0.2), w * 0.2, w * 0.18);
      pen.disc(second, ...at(0.8, 0.5), w * 0.2, w * 0.24);
    }
    if (kind === 'spots') for (let i = 0; i < 12; i++) pen.disc(mark, ...at(0.1 + (i % 4) * 0.26 + (Math.floor(i / 4) % 2) * 0.12, 0.1 + Math.floor(i / 4) * 0.3), w * 0.05, w * 0.04);
    if (kind === 'bib') pen.disc(belly, ...at(0.5, 0.6), w * 0.22, w * 0.3);
    if (kind === 'cap') pen.disc(mark, ...at(0.7, 0.1), w * 0.34, w * 0.2);
  });
}

type Rest = 'sit' | 'loaf' | 'curl' | 'peek' | 'walk';

/** Rests on y = 0; a sitting cat is one unit high */
function cat(pen: Pen, look: Look, coat: Coat, rest: Rest, mood: Doze, pink: string) {
  const { base, mark, kind } = coat;
  const end = kind === 'mask' || kind === 'patches' || kind === 'cap' ? mark : base;
  const paw = kind === 'mask' ? mark : kind === 'bib' || kind === 'cap' ? coat.belly : base;
  const crease = lerpColor(base, look.ink, 0.45);
  if (rest === 'sit') {
    pen.limb(end, [[0.2, -0.07], [0.44, -0.06], [0.54, -0.24], [0.46, -0.42]], [0.06, 0.06, 0.055, 0.045]);
    const body: Dot[] = [[-0.15, -0.6], [0.15, -0.6], [0.28, -0.26], [0.28, -0.02], [0, 0.02], [-0.28, -0.02], [-0.28, -0.26]];
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.28, -0.6, 0.28, 0]);
    for (const s of [-1, 1]) pen.ball(paw, s * 0.09, -0.02, 0.08, 0.05);
    pen.line(crease, 0.02, [0, -0.26], [0, -0.06]);
    pen.at(0, -0.72, 0.25, (p) => catHead(p, look, coat, mood, pink), 0, false, 0.1);
  } else if (rest === 'loaf') {
    const body: Dot[] = [[-0.34, -0.36], [0.1, -0.42], [0.46, -0.3], [0.5, -0.06], [0.1, 0.02], [-0.36, 0.01], [-0.48, -0.14]];
    pen.limb(end, [[0.44, -0.08], [0.3, 0.02], [0, 0.03]], [0.06, 0.06, 0.05]);
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.3, -0.42, 0.5, 0]);
    pen.at(-0.26, -0.36, 0.25, (p) => catHead(p, look, coat, mood, pink), 0, false, 0.1);
  } else if (rest === 'curl') {
    const body: Dot[] = [[-0.4, -0.2], [-0.1, -0.38], [0.28, -0.36], [0.46, -0.14], [0.3, 0.01], [-0.2, 0.02], [-0.44, -0.04]];
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.3, -0.38, 0.46, 0]);
    pen.at(-0.22, -0.15, 0.22, (p) => catHead(p, look, coat, 'sleep', pink), -0.35, false, 0.11);
    pen.limb(end, [[0.42, -0.1], [0.24, 0.02], [-0.06, 0.02], [-0.2, 0.02]], [0.06, 0.065, 0.06, 0.04]);
  } else if (rest === 'peek') {
    pen.at(0, -0.12, 0.27, (p) => catHead(p, look, coat, mood, pink), 0.12, false, 0.09);
    for (const s of [-1, 1]) pen.ball(paw, s * 0.32, 0.08, 0.075, 0.095);
  } else {
    pen.limb(end, [[0.42, -0.46], [0.6, -0.6], [0.56, -0.86], [0.68, -0.96]], [0.055, 0.05, 0.045, 0.035]);
    for (const [x, dx] of [[-0.26, -0.08], [0.3, 0.1]] as const) pen.limb(lerpColor(base, look.ink, 0.16), [[x, -0.28], [x + dx, -0.02]], [0.07, 0.05]);
    const body: Dot[] = [[-0.36, -0.5], [0.1, -0.48], [0.42, -0.52], [0.48, -0.3], [0.3, -0.2], [-0.2, -0.2], [-0.42, -0.3]];
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.36, -0.52, 0.48, -0.2]);
    for (const [x, dx] of [[-0.32, 0.06], [0.36, -0.06]] as const) {
      pen.limb(base, [[x, -0.3], [x + dx, -0.03]], [0.08, 0.05]);
      pen.ball(paw, x + dx - 0.02, -0.03, 0.065, 0.04);
    }
    pen.at(-0.44, -0.62, 0.24, (p) => catHead(p, look, coat, mood, pink), 0, false, 0.1);
  }
}

// ── Mice ─────────

interface MouseWear {
  fur: string;
  belly: string;
  pink: string;
  top: string;
  extra: string;
  style: number;
}

interface MousePose {
  hip: Dot;
  neck: Dot;
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  nod?: number;
  tail?: readonly Dot[];
  asleep?: boolean;
}

function mouseWear(look: Look, dress: number, colors: readonly string[]): MouseWear {
  const [furRoll, topRoll, extraRoll, style] = rolls(forkRand(() => dress), 4);
  const furs = look.single ? [0.92, 0.62, 0.36].map((level) => toned(look, look.brights[0], level)) : hasWarmth(look.brights) ? ['#cfc6ba', '#a58d78', '#8b8a90', '#e9dcc6', '#7a5a48'] : [0.86, 0.6, 0.4].map((level) => lerpColor(look.ink, look.pale, level));
  const fur = pick(furs, furRoll);
  const top = distinct(fur, [toned(look, pick(colors, topRoll), 0.44), toned(look, pick(colors, topRoll + 0.37), 0.4), look.pale, look.ink], 95);
  return {
    fur,
    belly: light(look, fur, 0.55),
    pink: look.single ? light(look, fur, 0.45) : lerpColor(near(look, 355, 0.68), look.pale, 0.2),
    top,
    extra: distinct(top, [toned(look, pick(colors, extraRoll), 0.6), look.pale, toned(look, pick(colors, extraRoll + 0.5), 0.4)], 95),
    style: Math.floor(style * 6),
  };
}

function mouseHead(pen: Pen, wear: MouseWear, asleep = false) {
  const { fur, pink, extra, style } = wear;
  const ink = pen.look.ink;
  pen.ball(deep(pen.look, fur, 0.18), 0.02, -0.2, 0.115, 0.12);
  pen.disc(deep(pen.look, pink, 0.2), 0.03, -0.19, 0.07, 0.075);
  pen.blob(fur, [[-0.17, 0], [-0.09, -0.15], [0.08, -0.13], [0.2, -0.03], [0.28, 0.05], [0.2, 0.11], [0.04, 0.15], [-0.11, 0.12]]);
  pen.disc(wear.belly, 0.13, 0.075, 0.09, 0.05, 0.1);
  pen.ball(fur, -0.12, -0.15, 0.135, 0.14);
  pen.disc(pink, -0.11, -0.14, 0.085, 0.09);
  pen.ball(pink, 0.275, 0.035, 0.036, 0.032);
  if (asleep) pen.arc(ink, 0.022, 0.09, -0.02, 0.035, 0.2, 2.9);
  else {
    pen.disc(ink, 0.095, -0.025, 0.031, 0.036);
    pen.disc(pen.look.pale, 0.105, -0.038, 0.01);
  }
  pen.arc(ink, 0.016, 0.17, 0.06, 0.05, 0.5, 2.2);
  pen.line(ink, 0.008, [0.2, 0.05], [0.33, 0.12]);
  pen.line(ink, 0.008, [0.2, 0.065], [0.3, 0.17]);
  if (style === 1) { // A thimble makes a good helmet
    pen.poly(lerpColor(ink, pen.look.pale, 0.7), [[-0.06, -0.13], [-0.03, -0.32], [0.09, -0.31], [0.13, -0.09]]);
    pen.line(lerpColor(ink, pen.look.pale, 0.4), 0.018, [-0.06, -0.14], [0.13, -0.1]);
    for (const [x, y] of [[0, -0.26], [0.05, -0.25], [0.01, -0.2], [0.07, -0.19]]) pen.disc(lerpColor(ink, pen.look.pale, 0.4), x, y, 0.01);
  } else if (style === 2) { // Knitted cap
    pen.form(extra, (c) => {
      c.moveTo(-0.07, -0.12);
      c.quadraticCurveTo(-0.02, -0.32, 0.07, -0.26);
      c.quadraticCurveTo(0.16, -0.2, 0.15, -0.07);
      c.closePath();
    });
    pen.ball(pen.look.pale, 0.05, -0.29, 0.042);
  } else if (style === 3) { // Spectacles
    pen.disc(withAlpha(near(pen.look, 205, 0.75), 0.45), 0.1, -0.025, 0.062);
    pen.stroke(ink, 0.017, (c) => c.arc(0.1, -0.025, 0.062, 0, TAU));
    pen.line(ink, 0.015, [0.04, -0.03], [-0.05, -0.05]);
  } else if (style === 4) { // Bow
    pen.poly(extra, [[-0.02, -0.17], [-0.1, -0.28], [-0.14, -0.17]]);
    pen.poly(extra, [[-0.02, -0.17], [0.08, -0.27], [0.1, -0.15]]);
    pen.ball(extra, -0.02, -0.18, 0.03);
  }
}

function drawMouse(pen: Pen, wear: MouseWear, pose: MousePose) {
  const { fur, top, pink, belly } = wear;
  const { hip, neck, hands, feet, nod = 0, asleep } = pose;
  const back = deep(pen.look, fur, 0.2);
  pen.limb(pink, pose.tail ?? [[hip[0] - 0.12, hip[1] + 0.06], [hip[0] - 0.34, hip[1] + 0.12], [hip[0] - 0.42, hip[1] - 0.12], [hip[0] - 0.56, hip[1] - 0.16]], [0.026, 0.022, 0.018, 0.01]);
  const leg = (foot: Dot, color: string) => {
    pen.limb(color, [[hip[0], hip[1] + 0.06], elbow(hip, foot, 0.19, 0.19, -1), [foot[0], foot[1] - 0.04]], [0.085, 0.07, 0.04]);
    pen.ball(pink, foot[0] + 0.045, foot[1] - 0.03, 0.09, 0.035);
  };
  const shoulder: Dot = [neck[0], neck[1] + 0.09];
  const arm = (hand: Dot, sleeve: string, paw: string) => {
    const bend = elbow(shoulder, hand, 0.21, 0.21, 1);
    pen.limb(sleeve, [shoulder, bend, [mix(bend[0], hand[0], 0.7), mix(bend[1], hand[1], 0.7)]], [0.055, 0.05, 0.045]);
    pen.ball(paw, hand[0], hand[1], 0.045);
  };
  leg(feet[1], back);
  arm(hands[1], deep(pen.look, top, 0.25), back);
  const middle: Dot = [mix(hip[0], neck[0], 0.5) - 0.02, mix(hip[1], neck[1], 0.5)];
  pen.limb(fur, [hip, middle, neck], [0.17, 0.16, 0.08]);
  pen.limb(top, [[mix(hip[0], middle[0], 0.35), mix(hip[1], middle[1], 0.35)], middle, [neck[0], neck[1] + 0.03]], [0.168, 0.155, 0.095]);
  if (wear.style % 2) pen.limb(wear.extra, [[mix(hip[0], middle[0], 0.35) - 0.1, mix(hip[1], middle[1], 0.35)], [mix(hip[0], middle[0], 0.35) + 0.12, mix(hip[1], middle[1], 0.35) + 0.01]], [0.03, 0.03], 0);
  else pen.limb(wear.extra, [[neck[0] - 0.09, neck[1] + 0.03], [neck[0] + 0.02, neck[1] + 0.05], [neck[0] + 0.1, neck[1] + 0.02]], [0.034, 0.04, 0.034]);
  leg(feet[0], fur);
  pen.at(neck[0] + 0.02, neck[1] - 0.1, 1, (head) => mouseHead(head, wear, asleep), nod);
  arm(hands[0], top, belly);
}

// ── Coats of cats ─────────

/** Ten different cats */
function catCoats(look: Look): Coat[] {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
  const cream = single ? by(0.86) : lerpColor(near(look, 40, 0.84), white, 0.4);
  const [ginger, grey, brown] = single ? [by(0.66), by(0.46), by(0.3)] : [near(look, 26, 0.6), by(0.52), near(look, 22, 0.36)];
  const [lime, sky] = single ? [white, by(0.75)] : [near(look, 70, 0.72), near(look, 195, 0.74)];
  return [
    { base: ginger, mark: lerpColor(ginger, ink, 0.34), second: white, belly: cream, eye: lime, kind: 'tabby' },
    { base: lerpColor(ink, brown, 0.3), mark: ink, second: grey, belly: white, eye: lime, kind: 'bib' },
    { base: white, mark: lerpColor(ink, brown, 0.35), second: ginger, belly: white, eye: sky, kind: 'patches' },
    { base: grey, mark: lerpColor(grey, ink, 0.4), second: white, belly: lerpColor(grey, white, 0.55), eye: lime, kind: 'plain' },
    { base: cream, mark: brown, second: brown, belly: cream, eye: sky, kind: 'mask' },
    { base: lerpColor(ginger, cream, 0.5), mark: brown, second: brown, belly: cream, eye: sky, kind: 'spots' },
    { base: white, mark: ginger, second: ginger, belly: white, eye: sky, kind: 'cap' },
    { base: brown, mark: lerpColor(brown, ink, 0.45), second: cream, belly: lerpColor(brown, cream, 0.55), eye: lime, kind: 'tabby' },
  ];
}

/** A coat that can be seen in front of a wall */
const distinctCoat = (coats: readonly Coat[], roll: number, behind: string): Coat => {
  const shown = coats.filter(({ base }) => contrastRatio(base, behind) >= 1.5);
  return pick(shown.length > 0 ? shown : coats, roll);
};

// ── Cups. The saucer lies on y = 0, the bowl is about one unit wide. ─────────

interface Cup {
  china: string;
  plan: Cloth;
  cloth: readonly [string, string, string];
  tea: string;
  cream: string;
  rim: string;
}

/** The surface of the tea */
const BRIM = -0.56;

const WIDE = 0.48;
const FLAT = 0.17;

function teacup(pen: Pen, { china, plan, cloth, tea, cream, rim }: Cup, turn: number, handle: -1 | 1, rider: ((pen: Pen) => void) | null) {
  const { look } = pen;
  pen.ball(china, 0, -0.05, 0.62, 0.2);
  pen.stroke(rim, 0.035, (c) => c.ellipse(0, -0.06, 0.53, 0.155, 0, 0, TAU));
  pen.disc(deep(look, china, 0.22), 0, -0.05, 0.36, 0.1);
  pen.stroke(deep(look, rim, 0.72), 0.15, (c) => c.ellipse(handle * 0.47, -0.36, 0.17, 0.15, 0, 0, TAU));
  pen.stroke(rim, 0.095, (c) => c.ellipse(handle * 0.47, -0.36, 0.17, 0.15, 0, 0, TAU));
  const bowl = (c: Ctx) => {
    c.moveTo(-WIDE, BRIM);
    c.bezierCurveTo(-WIDE, -0.2, -0.26, -0.04, 0, -0.04);
    c.bezierCurveTo(0.26, -0.04, WIDE, -0.2, WIDE, BRIM);
    c.closePath();
  };
  // Small cups get a print that needs one stroke
  clothForm(pen, bowl, pen.pixel > 40 ? plan : 'dots', cloth, [-0.5, -0.6, 0.5, 0], 0.17, 0.035);
  if (pen.pixel > 40) pen.clip(bowl, () => pen.disc(withAlpha(look.ink, 0.14), 0.5, -0.24, 0.3, 0.5));
  pen.ball(rim, 0, BRIM, WIDE + 0.02, FLAT + 0.012);
  const surface = (c: Ctx) => c.ellipse(0, BRIM + 0.005, WIDE - 0.045, FLAT - 0.03, 0, 0, TAU);
  pen.form(tea, surface, 0.02);
  // Milk in thick swirls
  pen.clip(surface, () => {
    for (const s of [0, 1]) pen.curve(cream, 0.042, Array.from({ length: 12 }, (_, i): Dot => {
      const [x, y] = polar(0.06 + i * 0.036, turn + s * Math.PI + i * 0.52);
      return [x, BRIM + 0.005 + y * 0.3];
    }));
  });
  if (!rider) return;
  // Everything of the rider that is below the front edge stays in the cup
  pen.clip((c) => {
    c.moveTo(-2, -3);
    c.lineTo(2, -3);
    c.lineTo(2, BRIM);
    c.lineTo(WIDE - 0.045, BRIM);
    c.ellipse(0, BRIM + 0.005, WIDE - 0.045, FLAT - 0.03, 0, 0, Math.PI);
    c.lineTo(-2, BRIM);
    c.closePath();
  }, () => rider(pen));
  pen.stroke(cream, 0.022, (c) => c.ellipse(0, BRIM + 0.04, 0.2, 0.06, 0, 0.1, Math.PI - 0.1));
}

/** Nobody has ever enjoyed getting wet this much */
function sugarLump(pen: Pen, white: string, shade: string, mouth: string) {
  const { ink } = pen.look;
  for (const s of [-1, 1]) pen.limb(white, [[s * 0.2, -0.24], [s * 0.36, -0.36], [s * 0.4, -0.56]], [0.034, 0.032, 0.04]);
  pen.poly(shade, [[0.22, -0.4], [0.32, -0.48], [0.32, 0.02], [0.22, 0.1]]);
  pen.poly(white, [[-0.22, -0.4], [-0.12, -0.48], [0.32, -0.48], [0.22, -0.4]]);
  pen.box(white, -0.22, -0.4, 0.44, 0.5, 0.02);
  for (const [x, y] of [[-0.15, -0.34], [0.15, -0.06], [-0.16, -0.04], [0.16, -0.33], [0.02, -0.36]]) pen.disc(shade, x, y, 0.016);
  for (const s of [-1, 1]) pen.arc(ink, 0.03, s * 0.09, -0.22, 0.045, Math.PI + 0.2, TAU - 0.2);
  pen.ball(mouth, 0, -0.1, 0.065, 0.08, 0, 0.018);
}

// scheme-mode: semantic — foregrounds for the tracks and cups, bg tints the ground
export const carouselTeacupSpin: PatternGenerator = {
  name: 'carousel-teacup-spin',
  displayName: 'Carousel Teacup Spin',
  description:
    'Somebody forgot to take the tea out of the teacup ride: a sugar lump screams with joy, a gentleman stirs himself, two mice share a biscuit as a boat, and the operator has long been dizzy.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cupSize = getParam(options, paramDefs, 'cupSize');
    const crowd = getParam(options, paramDefs, 'riders');
    const tracks = Math.round(getParam(options, paramDefs, 'spinTracks'));

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.45, 80);
    const [slideX, slideY, firstColor, firstRider, firstPlan] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY, line, paints } = openStage(ctx, options, look, unit, 0.012);

    const by = (level: number) => lerpColor(ink, pale, level);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    const cream = single ? by(0.95) : lerpColor(near(look, 45, 0.9), white, 0.5);
    const gold = single ? by(0.76) : near(look, 46, 0.74);
    const steel = single ? by(0.76) : near(look, 215, 0.78);
    const crust = single ? by(0.66) : near(look, 34, 0.62);
    const pink = single ? by(0.7) : near(look, 355, 0.68);
    const teas = single ? [by(0.34), by(0.24)] : [near(look, 22, 0.42), near(look, 28, 0.5), near(look, 130, 0.52), near(look, 5, 0.44)];
    const ground = single ? by(night ? 0.13 : 0.93) : night ? toned(look, lerpColor(bg, cycle(look.brights, 1, firstColor), 0.35), 0.2) : lerpColor(white, cycle(look.brights, 1, firstColor), 0.3);
    const groundMark = lerpColor(ground, single ? (night ? pale : ink) : cycle(look.brights, 1, firstColor), 0.22);
    const plans = ['stripes', 'dots', 'zigzag', 'scales', 'flowers', 'diamonds', 'bands', 'checks', 'waves', 'hearts', 'triangles', 'stars'] as const;

    // Paving stones in the shape of stars
    pen.flat(ground, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    pen.form(groundMark, (c) => {
      for (let j = Math.floor(-halfY / 0.2); j * 0.2 < halfY + 0.1; j++) for (let i = Math.floor(-halfX / 0.2); i * 0.2 < halfX + 0.1; i++) if (wrap(i + j, 2)) {
        const [x, y] = [i * 0.2, j * 0.2];
        c.moveTo(x, y - 0.065);
        c.lineTo(x + 0.065, y);
        c.lineTo(x, y + 0.065);
        c.lineTo(x - 0.065, y);
        c.closePath();
      }
    }, 0);

    const squash = 0.76;
    const [across, down] = [2.06, 1.42];
    const offY = (slideY - 0.5) * 0.9 + 0.12;
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 1.35 < halfY; row++) {
      const y = row * down + offY;
      if (y + 0.95 < -halfY) continue;
      const shift = (slideX - 0.5) * across + (wrap(row, 2) ? across / 2 : 0);
      for (let col = Math.floor((-halfX - shift) / across) - 1; col * across + shift - 1.15 < halfX; col++) {
        const x = col * across + shift;
        if (x + 1.15 < -halfX) continue;
        const own = rolls(placeAt(row, col), 8);
        const way = wrap(row + col, 2) ? 1 : -1;
        pen.at(x, y, 1, (p) => {
          // The turning floor: an edge with lamps, and bold tracks
          const colors = [0, 1, 2].map((k) => cycle(paints, col * 2 + row + k, firstColor));
          const edge = distinct(ground, [colors[0], ...paints, ink], 80);
          p.disc(withAlpha(ink, 0.25), 0, 0.14, 1.02, 1.0 * squash);
          p.ball(deep(look, edge, 0.45), 0, 0.075, 0.99, 0.99 * squash);
          p.ball(edge, 0, 0, 0.99, 0.99 * squash);
          const lamps = p.pixel > 90 ? 32 : 16;
          for (let i = 0; i < lamps; i++) {
            const [a, b] = polar(0.94, (i * TAU) / lamps + own[0]);
            p.ball(i % 2 ? gold : white, a, b * squash, 0.024, 0.022, 0, 0.008);
          }
          const tones = [cream, distinct(cream, [colors[1], ...paints, ink], 90), distinct(cream, [colors[2], ...paints, by(0.5)], 60)];
          for (let k = 0; k < tracks; k++) {
            const r = 0.885 * (1 - k / (tracks + 0.35));
            p.ball(k % 2 ? tones[1 + (((k - 1) / 2) % 2)] : tones[0], 0, 0, r, r * squash, 0, 0.01);
          }
          // Where the cups have gone round
          if (p.pixel > 90) for (let i = 0; i < 9; i++) for (const [r, w] of [[0.8, 0.02], [0.42, 0.016]]) p.stroke(withAlpha(ink, 0.32), w, (c) => c.ellipse(0, 0, r, r * squash, 0, own[1] * 6 + i * 0.7, own[1] * 6 + i * 0.7 + 0.32));

          const round: { x: number; y: number; draw: () => void }[] = [];
          const count = 6;
          const start = own[2] * TAU;
          for (let i = 0; i < count; i++) {
            const mine = rolls(placeAt(row, col, i), 12);
            const angle = start + (i * TAU) / count;
            const [cx, cy0] = polar(0.64, angle);
            const cy = cy0 * squash + 0.09;
            const serial = col * 5 + row * 7 + i;
            const base = distinct(cream, [cycle(paints, serial, firstColor), ...paints], 60);
            const mark = distinct(base, [i % 2 ? cream : cycle(paints, serial + 1, firstColor), cream, ink], 90);
            const cup: Cup = {
              china: i % 2 ? white : lerpColor(base, white, 0.55),
              plan: plans[wrap(serial + Math.floor(firstPlan * plans.length), plans.length)],
              cloth: [base, mark, distinct(mark, [cycle(paints, serial + 2, firstColor), gold, ink], 60)],
              tea: cycle(teas, serial, firstColor),
              cream,
              rim: distinct(base, [gold, white], 60),
            };
            const outward = cx < 0 ? -1 : 1;
            const lean = cx * 0.32;
            const story = wrap(i + col * 2 + row + Math.floor(firstRider * 6), 6);
            const behind = cream;
            const wear = wearOf(look, placeAt(row, col, i + 10), behind, paints);
            const scarf = distinct(wear.top, [cycle(paints, serial + 3, firstColor), gold, ...paints, white], 80);
            const top = BRIM + 0.06;
            /** What the turning does to a scarf and to hair, seen from the neck */
            const flying = (color: string, length: number, at: Dot, width: number) => (q: Pen) => q.limb(color, [at, [at[0] + outward * length * 0.4, at[1] - 0.09], [at[0] + outward * length * 0.72, at[1] + 0.01], [at[0] + outward * length, at[1] - 0.09]], [width * 0.8, width, width, width * 0.5]);
            const rider = (q: Pen) => {
              if (story === 0) q.at(0, top + 0.03, 1, (r) => sugarLump(r, white, single ? by(0.7) : near(look, 215, 0.82), single ? by(0.2) : near(look, 5, 0.44)), lean, false, 0.03);
              else if (story === 1) {
                const sir: Wear = { ...wear, hat: 'top', hatColor: distinct(cream, [ink], 0), style: 6, top: distinct(wear.skin, [single ? by(0.2) : near(look, 235, 0.3), ink], 60), trim: white, cloth: 0, sleeve: 0.95 };
                q.limb(steel, [[0.31, top + 0.02], [0.31, top - 0.62]], [0.02, 0.024], 0.02);
                q.ball(steel, 0.31, top - 0.66, 0.05, 0.07);
                actor(q, sir, { hip: [0, -0.1], neck: [0, -0.43], hands: [[0.24, -0.5], [0.3, -0.4]], feet: [[0, 0], [0, 0]], face: 0, arms: [1, -1], mood: 'puff' }, 0, top + 0.08, 1.06, false, { legless: true }, lean * 0.6);
              } else if (story === 2) {
                // A biscuit for two
                q.at(0, top - 0.02, 1, (r) => {
                  r.ball(deep(look, crust, 0.25), 0, 0.05, 0.36, 0.1);
                  r.form(crust, (c) => {
                    for (let k = 0; k <= 36; k++) c.lineTo(...([Math.cos((k / 36) * TAU) * (k % 2 ? 0.36 : 0.39), Math.sin((k / 36) * TAU) * (k % 2 ? 0.1 : 0.115)] as Dot));
                    c.closePath();
                  });
                  for (const [dx, dy] of [[-0.24, 0.02], [0.02, 0.06], [0.25, 0.01], [0.13, -0.05]]) r.disc(deep(look, crust, 0.35), dx, dy, 0.022, 0.012);
                  r.at(-0.12, 0.02, 0.66, (m) => drawMouse(m, mouseWear(look, mine[1], paints), { hip: [-0.08, -0.15], neck: [-0.02, -0.46], hands: [[0.16, -0.72], [0.12, -0.2]], feet: [[0.2, 0], [0.14, 0]] }), 0, false, 0.04);
                  r.at(0.16, 0.03, 0.6, (m) => drawMouse(m, mouseWear(look, mine[2], paints), { hip: [-0.08, -0.15], neck: [-0.02, -0.46], hands: [[0.34, -0.3], [0.3, -0.24]], feet: [[0.2, 0], [0.14, 0]] }), 0, false, 0.04);
                }, lean * 0.4);
              } else if (story === 4 && mine[3] < 0.6) {
                q.at(0, top + 0.12, 0.86, (r) => {
                  cat(r, look, distinctCoat(catCoats(look), mine[4], cream), 'sit', 'happy', pink);
                  flying(scarf, 0.62, [outward * 0.1, -0.5], 0.07)(r);
                  r.limb(scarf, [[-0.2, -0.47], [0, -0.42], [0.2, -0.47]], [0.05, 0.06, 0.05]);
                }, lean, false, 0.03);
              } else {
                const child = mine[5] < 0.5;
                const person = child ? young(look, { ...wear, hat: 'none' }) : { ...wear, hat: 'none' as const };
                if (person.style === 0 || person.style === 6) person.style = pick([1, 2, 7] as const, mine[6]);
                const pose: Pose = pick<Pose>([
                  { hip: [0, -0.1], neck: [0, -0.43], hands: [[-0.26, -0.74], [0.26, -0.76]], feet: [[0, 0], [0, 0]], face: 0, mood: 'laugh' },
                  { hip: [0, -0.1], neck: [0, -0.43], hands: [[-0.3, -0.12], [0.3, -0.12]], feet: [[0, 0], [0, 0]], face: 0, mood: 'open' },
                  { hip: [0, -0.1], neck: [0, -0.43], hands: [[-0.28, -0.12], [0.22, -0.76]], feet: [[0, 0], [0, 0]], face: 0, arms: [1, 1], mood: 'laugh' },
                ], mine[7]);
                const size = child ? 0.98 : 1.06;
                actor(q, person, pose, 0, top + 0.08, size, false, {
                  legless: true,
                  back: (r) => flying(person.hair, 0.46, [outward * 0.05, -0.15], 0.06)(r),
                  chest: (r) => {
                    flying(scarf, 0.52, [outward * 0.04, 0.04], 0.042)(r);
                    r.limb(scarf, [[-0.07, 0.01], [0, 0.04], [0.07, 0.01]], [0.03, 0.034, 0.03]);
                  },
                }, lean);
              }
            };
            const rides = mine[0] < crowd || story < 3;
            // Not in the picture
            if (Math.abs(x + cx) > halfX + 0.36 * cupSize || y + cy < -halfY - 0.12 || y + cy - 0.66 * cupSize > halfY) continue;
            round.push({ x: cx, y: cy, draw: () => p.at(cx, cy, 0.43 * cupSize, (q) => {
              q.disc(withAlpha(ink, 0.25), 0.03, 0.03, 0.64, 0.2);
              teacup(q, cup, way * mine[8] * TAU, outward, rides ? rider : null);
            }, 0, false, 0.028) });
          }
          // In the middle stands the operator, more or less
          round.push({ x: 0, y: 0.05, draw: () => {
            const wear = wearOf(look, placeAt(row, col, 20), cream, paints);
            p.ball(deep(look, edge, 0.2), 0, 0.03, 0.2, 0.12);
            p.ball(edge, 0, 0, 0.2, 0.12);
            const knob = distinct(cream, [gold, ink], 60);
            p.limb(steel, [[0.13, 0], [0.18, -0.2]], [0.012, 0.012]);
            p.ball(knob, 0.18, -0.22, 0.026);
            const tilt = way * 0.16;
            actor(p, { ...wear, hat: 'cap', hatColor: distinct(wear.hair, [cycle(paints, col, firstColor), white], 80), cloth: 1, trim: distinct(wear.top, [white, ink], 80) }, { hip: [0.02, -0.46], neck: [-0.02, -0.77], hands: [[-0.24, -0.52], [0.3, -0.46]], feet: [[-0.12, 0], [0.1, 0]], face: 0, mood: 'open', arms: [1, -1] }, 0, 0.02, 0.54, false, {
              head: (h) => {
                // The eyes still go round
                for (const s of [-1, 1]) {
                  h.ball(white, s * 0.38, -0.04, 0.27, undefined, 0, 0.07);
                  h.curve(ink, 0.08, Array.from({ length: 9 }, (_, k): Dot => polar(0.02 + k * 0.026, k * 0.95, s * 0.38, -0.04)));
                }
              },
            }, tilt);
            for (let i = 0; i < 4; i++) p.form(i % 2 ? white : gold, starAt(0.08 * way + Math.cos(i * 1.57 + own[3] * 6) * 0.15, -0.6 + Math.sin(i * 1.57 + own[3] * 6) * 0.04, 0.036), 0.01);
          } });
          for (const thing of round.sort((a, b) => a.y - b.y)) thing.draw();
        });
      }
    }
    ctx.restore();
  },
};
