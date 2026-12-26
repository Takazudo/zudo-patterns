import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'lineSize', label: 'Line Size', min: 0.75, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'buildings', label: 'Buildings (begun to finished)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'crew', label: 'Crew', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Small birds, about one unit long. They look to the right and stand on y = 0. ─────────

function drawBird(pen: Pen, coat: string, wing: string, belly: string, beak: string, pose: 'stand' | 'fly' | 'sit' = 'stand') {
  const { look } = pen;
  const flying = pose === 'fly';
  if (pose === 'stand') for (const x of [-0.04, 0.1]) pen.line(beak, 0.035, [x, -0.24], [x + 0.02, 0], [x + 0.12, 0]);
  if (flying) pen.blob(deep(look, wing, 0.2), [[0.02, -0.52], [0.1, -0.86], [0.32, -1.08], [0.3, -0.72], [0.2, -0.48]]);
  pen.poly(wing, [[-0.3, -0.42], [-0.76, -0.4], [-0.72, -0.24], [-0.28, -0.26]]);
  const body: Dot[] = [[-0.4, -0.34], [-0.1, -0.54], [0.12, -0.72], [0.34, -0.74], [0.46, -0.58], [0.38, -0.36], [0.16, -0.17], [-0.16, -0.18]];
  pen.blob(coat, body);
  pen.clip((c) => traceSmooth(c, body), () => pen.disc(belly, 0.2, -0.22, 0.3, 0.17, -0.5));
  if (flying) pen.blob(wing, [[-0.12, -0.42], [-0.32, -0.8], [-0.56, -1.0], [-0.16, -0.94], [0.14, -0.62], [0.12, -0.42]]);
  else pen.blob(wing, [[0.1, -0.46], [-0.1, -0.5], [-0.46, -0.36], [-0.1, -0.24], [0.1, -0.32]]);
  pen.poly(beak, [[0.43, -0.65], [0.68, -0.57], [0.43, -0.52]]);
  pen.disc(distinct(coat, [look.ink, look.pale], 90), 0.32, -0.61, 0.036, 0.045);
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
/** Rolls through a list so that neighbours differ */
const cycle = <T,>(list: readonly T[], serial: number, first: number): T => list[wrap(serial + Math.floor(first * list.length), list.length)];

// ── The line. It is drawn twice, as by a quick hand. ─────────

/** One stroke of a drawing; `tight` strokes keep their corners */
interface Stroke {
  points: readonly Dot[];
  closed?: boolean;
  tight?: boolean;
  /** Thinner for details */
  thin?: boolean;
}

interface Site {
  pen: Pen;
  look: Look;
  /** Graphite, or chalk on a dark paper */
  lead: string;
  ghost: string;
  width: number;
  paints: readonly string[];
  /** 0 to 1 */
  progress: number;
  worker: (k: number, pose: Pose, x: number, y: number, mirror?: boolean, extra?: Extras, change?: Partial<Wear>, size?: number) => void;
}

const WORKER = 0.4;
/** Small steps of a hand that is not quite steady */
const shaky = (i: number, k: number) => Math.sin(i * 12.9 + k * 7.3) * 0.009;

function tracePoints(c: Ctx, { points, closed = false, tight = false }: Stroke, k: number) {
  const moved = k < 0 ? points : points.map(([x, y], i): Dot => [x + shaky(i, k), y + shaky(i + 5, k)]);
  if (tight) {
    moved.forEach(([x, y], i) => c[i ? 'lineTo' : 'moveTo'](x, y));
    if (closed) c.closePath();
  } else traceSmooth(c, moved, closed);
}

function draw(site: Site, stroke: Stroke) {
  const { pen, lead, width } = site;
  const w = width * (stroke.thin ? 0.55 : 1);
  pen.stroke(lead, w, (c) => tracePoints(c, stroke, 0));
  if (pen.pixel > 90) pen.stroke(withAlpha(lead, 0.55), w * 0.4, (c) => tracePoints(c, stroke, 2));
}

/** Draws as much as the crew has done; the rest is only marked with points. */
function build(site: Site, strokes: readonly Stroke[], share = site.progress) {
  const done = Math.max(1, Math.round(strokes.length * share));
  strokes.forEach((stroke, i) => {
    if (i < done) {
      draw(site, stroke);
      return;
    }
    const { ctx } = site.pen;
    ctx.save();
    ctx.setLineDash([0.012, 0.05]);
    site.pen.stroke(site.ghost, site.width * 0.6, (c) => tracePoints(c, stroke, -1));
    ctx.restore();
  });
}

/** A flat spot of colour that does not quite meet the drawing */
const spot = ({ pen }: Site, color: string, points: readonly Dot[], tight = false) => pen.form(color, (c) => tracePoints(c, { points, closed: true, tight }, -1), 0);

const ring = (x: number, y: number, r: number, ry = r): Dot[] => Array.from({ length: 12 }, (_, i): Dot => [x + Math.cos((i / 12) * TAU - 1.2) * r, y + Math.sin((i / 12) * TAU - 1.2) * ry]);

function pencil({ pen, look, lead }: Site, color: string, long: number) {
  const wood = lerpColor(near(look, 36, 0.8), look.pale, 0.4);
  for (const [i, y] of [-0.085, -0.028, 0.029].entries()) pen.flat([light(look, color, 0.35), color, deep(look, color, 0.25)][i], -long, y, long - 0.2, 0.057);
  pen.poly(wood, [[-0.2, -0.085], [0, 0], [-0.2, 0.086], [-0.17, 0.04], [-0.2, 0], [-0.17, -0.04]], 0.012);
  pen.facet(lead, [-0.06, -0.026], [0.012, 0], [-0.06, 0.026]);
  pen.form(lead, (c) => c.rect(-long, -0.085, long - 0.2, 0.171), 0);
  for (const [i, y] of [-0.085, -0.028, 0.029].entries()) pen.flat([light(look, color, 0.35), color, deep(look, color, 0.25)][i], -long + 0.008, y + (i ? 0 : 0.01), long - 0.21, i === 2 ? 0.049 : 0.057);
  pen.box(lerpColor(look.ink, look.pale, 0.7), -long - 0.06, -0.09, 0.09, 0.18, 0.01, 0.012);
  pen.box(near(look, 350, 0.64), -long - 0.19, -0.082, 0.14, 0.164, [0.06, 0, 0, 0.06], 0.012);
}

/** A coil of line for the shoulder or the hand */
const coil = (site: Site, r: number) => (p: Pen) => {
  for (const k of [0, 1, 2]) p.stroke(site.lead, 0.035, (c) => c.ellipse(0, r * 0.9, r - k * 0.02, r + 0.03 - k * 0.03, 0.2 * k, 0, TAU));
};

const SCENES: readonly ((site: Site) => void)[] = [
  (site) => { // The house, and a girl who draws a door and goes home
    const { pen, paints, look, worker, lead } = site;
    spot(site, paints[0], [[-0.74, -0.72], [-0.2, -1.2], [0.42, -0.7]], true);
    spot(site, light(look, near(look, 46, 0.8), 0.25), [[-0.5, -0.56], [-0.24, -0.56], [-0.24, -0.32], [-0.5, -0.32]], true);
    build(site, [
      { points: [[-0.95, 0], [-0.62, 0], [-0.6, -0.68], [0.28, -0.7], [0.3, 0], [0.98, 0]], tight: true },
      { points: [[-0.76, -0.64], [-0.17, -1.22], [0.44, -0.66]], tight: true },
      { points: [[-0.48, -0.56], [-0.22, -0.57], [-0.21, -0.3], [-0.49, -0.31]], closed: true, tight: true },
      { points: [[-0.35, -0.57], [-0.35, -0.3]], thin: true },
      { points: [[0.06, -0.98], [0.06, -1.2], [0.2, -1.2], [0.2, -0.86]], tight: true },
      { points: [[0.13, -1.26], [0.2, -1.34], [0.1, -1.42], [0.22, -1.5], [0.14, -1.56]], thin: true },
      { points: [[-0.5, -0.82], [-0.38, -0.76], [-0.28, -0.84], [-0.16, -0.77], [-0.04, -0.85], [0.1, -0.78]], thin: true },
    ]);
    // The door is hers
    pen.form(look.night ? light(look, look.bg, 0.12) : deep(look, look.bg, 0.55), (c) => c.rect(-0.06, -0.5, 0.26, 0.5), 0);
    draw(site, { points: [[-0.06, 0], [-0.05, -0.5], [0.2, -0.51], [0.21, 0]], tight: true });
    worker(0, { ...STANCES.walk, mood: 'smile' }, 0.12, 0.02, true, {}, { child: true, style: 5, legs: 'skirt', hat: 'none' }, 1.05);
    spot(site, paints[1 % paints.length], [[0.22, 0], [0.22, -0.52], [0.44, -0.46], [0.44, 0.08]], true);
    draw(site, { points: [[0.21, 0], [0.21, -0.52], [0.43, -0.46], [0.43, 0.08]], tight: true, closed: true });
    pen.disc(lead, 0.39, -0.2, 0.02);
    worker(1, STANCES.climb, -0.86, -0.12, false, { held: [null, (p) => p.at(0, 0, 0.8, coil(site, 0.12))] });
    build(site, [{ points: [[-0.86, 0.02], [-0.72, -0.86]] }, { points: [[-0.76, 0.02], [-0.62, -0.8]] }, ...[0.12, 0.3, 0.48, 0.66].map((t): Stroke => ({ points: [between([-0.86, 0.02], [-0.72, -0.86], t), between([-0.76, 0.02], [-0.62, -0.8], t)], thin: true }))], 1);
  },
  (site) => { // The line runs out in the middle of a horse
    const { paints, worker, pen, lead } = site;
    spot(site, paints[2 % paints.length], [[-0.62, -0.62], [-0.3, -0.82], [0.02, -0.72], [0.06, -0.44], [-0.3, -0.36], [-0.58, -0.44]]);
    draw(site, { points: [[-0.95, 0], [-0.66, 0.0], [-0.6, -0.02], [-0.62, -0.2], [-0.56, -0.36], [-0.66, -0.56], [-0.5, -0.78], [-0.24, -0.78], [0.0, -0.74], [0.1, -0.76]] });
    draw(site, { points: [[-0.64, -0.62], [-0.84, -0.7], [-0.92, -0.48], [-0.86, -0.24]] });
    draw(site, { points: [[-0.66, -0.58], [-0.78, -0.56], [-0.82, -0.36]], thin: true });
    draw(site, { points: [[-0.6, 0], [-0.46, 0], [-0.46, -0.22], [-0.34, -0.38], [-0.1, -0.35], [0.04, -0.36]] });
    draw(site, { points: [[-0.34, -0.38], [-0.28, -0.2], [-0.32, 0], [-0.18, 0], [-0.16, -0.22], [-0.2, -0.36]] });
    const { ctx } = pen;
    ctx.save();
    ctx.setLineDash([0.012, 0.05]);
    for (const stroke of [
      { points: [[0.1, -0.76], [0.28, -0.9], [0.4, -1.16], [0.5, -1.3], [0.54, -1.2], [0.78, -1.0], [0.8, -0.9], [0.68, -0.86], [0.54, -0.92], [0.46, -0.66], [0.4, -0.44], [0.4, 0]] },
      { points: [[0.04, -0.36], [0.24, -0.34], [0.26, 0], [0.4, 0]] },
      { points: [[0.42, -1.16], [0.3, -1.12], [0.24, -0.92], [0.14, -0.84]] },
    ] satisfies Stroke[]) pen.stroke(site.ghost, site.width * 0.6, (c) => tracePoints(c, stroke, -1));
    ctx.restore();
    // The very end, in his hand
    draw(site, { points: [[0.1, -0.76], [0.17, -0.64], [0.13, -0.46], [0.22, -0.33]] });
    worker(0, { ...STANCES.shrug, hands: [[-0.26, -0.72], [0.26, -0.72]] }, 0.34, 0.03, false, { held: [null, (p) => {
      p.box(paints[0], -0.05, -0.16, 0.1, 0.14, 0.01, 0.018);
      for (const y of [-0.17, -0.03]) p.box(paints[0], -0.09, y, 0.18, 0.03, 0.01, 0.014);
    }] });
    worker(1, { ...STANCES.sit, hands: [[0.17, -0.5], [0.22, -0.48]], mood: 'laugh' }, -0.3, -0.7, false, {});
    worker(2, { ...STANCES.point, mood: 'open' }, 0.82, 0.03, true, {});
    pen.line(lead, site.width, [0.62, 0], [0.96, 0]);
  },
  (site) => { // The rubber eats the bridge
    const { pen, look, paints, worker, lead } = site;
    spot(site, light(look, near(look, 205, 0.7), 0.2), [[-0.95, 0.06], [-0.5, 0], [0, 0.05], [0.5, 0], [0.95, 0.06], [0.9, 0.16], [0, 0.14], [-0.9, 0.17]]);
    draw(site, { points: [[-0.98, 0], [-0.82, -0.04], [-0.76, -0.5], [-0.5, -0.56], [-0.2, -0.58], [-0.02, -0.58]] });
    draw(site, { points: [[-0.96, -0.7], [-0.6, -0.76], [-0.06, -0.78]] });
    for (const x of [-0.84, -0.66, -0.48, -0.3, -0.12]) draw(site, { points: [[x, -0.73], [x, -0.53]], thin: true });
    draw(site, { points: [[-0.7, 0.05], [-0.66, -0.3], [-0.5, -0.42], [-0.32, -0.34], [-0.28, 0.05]] });
    draw(site, { points: [[-0.16, 0.05], [-0.14, -0.28], [0, -0.4]] });
    const pink = near(look, 350, 0.62);
    pen.at(0.3, -0.5, 1, (p) => {
      p.limb(pink, [[-0.12, 0.2], [-0.16, 0.36], [-0.1, 0.5]], [0.035, 0.03, 0.03]);
      p.limb(pink, [[0.14, 0.2], [0.18, 0.36], [0.14, 0.5]], [0.035, 0.03, 0.03]);
      p.poly(light(look, pink, 0.4), [[-0.24, -0.22], [-0.12, -0.32], [0.36, -0.32], [0.26, -0.22]], 0.02);
      p.poly(deep(look, pink, 0.25), [[0.26, -0.22], [0.36, -0.32], [0.36, 0.14], [0.26, 0.26]], 0.02);
      p.poly(pink, [[-0.24, -0.22], [0.26, -0.22], [0.26, 0.26], [-0.24, 0.26], [-0.24, 0.12], [-0.02, 0.06], [-0.24, -0.04]], 0.02);
      p.flat(paints[1 % paints.length], 0.1, -0.22, 0.16, 0.48);
      p.disc(look.ink, -0.1, -0.12, 0.026, 0.034);
      p.disc(look.ink, 0.03, -0.12, 0.026, 0.034);
      p.limb(pink, [[0.02, 0.12], [-0.1, 0.2], [-0.24, 0.13]], [0.03, 0.028, 0.026]);
    }, -0.06);
    for (const [x, y, s] of [[-0.02, -0.64, 0.05], [0.06, -0.72, 0.035], [0.0, -0.36, 0.04], [0.1, -0.14, 0.03], [-0.02, -0.1, 0.024]]) pen.limb(pink, [[x - s, y], [x + s, y + s * 0.6]], [0.012, 0.012], 0.008);
    worker(0, STANCES.run, -0.5, -0.58, true, {}, {});
    worker(1, { ...STANCES.push, mood: 'puff' }, 0.8, 0.04, true, {});
    pen.line(lead, site.width, [0.56, 0.02], [0.96, 0]);
  },
  (site) => { // The pencil gives the line, and they pull it out
    const { pen, paints, worker } = site;
    draw(site, { points: [[-0.98, 0], [-0.6, 0.02], [-0.3, -0.02], [-0.2, -0.12], [-0.02, -0.2], [0.2, -0.27], [0.52, -0.25], [0.8, -0.2], [0.98, 0]] });
    pen.at(-0.3, -0.05, 1, (p) => pencil({ ...site, pen: p }, paints[0], 1.05), 1.0);
    worker(0, { ...STANCES.pull, hands: [[-0.1, -0.52], [0.0, -0.5]], hip: [-0.3, -0.38], neck: [-0.36, -0.68], feet: [[-0.1, 0], [0.02, 0]] }, 0.1, 0.05, true, {});
    worker(1, { ...STANCES.pull, hands: [[-0.1, -0.52], [0.0, -0.5]], hip: [-0.3, -0.38], neck: [-0.36, -0.68], feet: [[-0.1, 0], [0.02, 0]] }, 0.5, 0.05, true, {});
    worker(2, { ...STANCES.sit, mood: 'laugh', hands: [[-0.2, -0.8], [0.24, -0.84]] }, -0.72, -0.76, false, {});
    worker(3, STANCES.lift, -0.86, 0.04, false, {});
  },
  (site) => { // One bends it into a chair
    const { paints, worker } = site;
    spot(site, paints[1 % paints.length], [[-0.34, -0.5], [0.3, -0.52], [0.42, -0.38], [-0.26, -0.36]], true);
    build(site, [
      { points: [[-0.98, 0], [-0.4, 0], [-0.36, -0.44], [-0.4, -1.1], [-0.3, -1.24], [-0.16, -1.2], [-0.14, -1.1], [-0.1, -0.52]] },
      { points: [[-0.36, -0.5], [0.3, -0.53], [0.42, -0.38], [-0.24, -0.36], [-0.36, -0.5]], tight: true },
      { points: [[0.4, -0.38], [0.42, 0.0], [0.7, 0], [0.98, 0]] },
      { points: [[-0.22, -0.36], [-0.24, 0.06]] },
      { points: [[0.28, -0.36], [0.27, -0.08]] },
      { points: [[-0.38, -1.0], [-0.15, -1.0]], thin: true },
      { points: [[-0.37, -0.84], [-0.13, -0.84]], thin: true },
      { points: [[-0.37, -0.68], [-0.12, -0.68]], thin: true },
      { points: [[-0.22, -0.16], [0.41, -0.18]], thin: true },
    ]);
    worker(0, { ...STANCES.pull, hands: [[0.12, -0.72], [0.14, -0.66]] }, 0.62, 0.04, true, {});
    worker(1, { ...STANCES.sitFront, mood: 'shut' }, 0.1, -0.4, false, {});
    worker(2, { ...STANCES.kneel, mood: 'smile' }, -0.6, 0.05, false, { held: [null, (p) => {
      p.line(site.lead, 0.03, [-0.02, 0.05], [0.12, -0.12]);
      p.line(site.lead, 0.03, [0.06, 0.06], [0.04, -0.14]);
    }] });
    worker(3, { ...STANCES.reach }, -0.72, -0.0, false, {});
  },
  (site) => { // The ship
    const { pen, look, paints, worker } = site;
    spot(site, light(look, paints[2 % paints.length], 0.2), [[0.02, -1.24], [0.4, -0.96], [0.46, -0.56], [0.04, -0.52]]);
    spot(site, paints[0], [[-0.66, -0.36], [0.68, -0.36], [0.46, -0.04], [-0.46, -0.04]], true);
    build(site, [
      { points: [[-0.98, 0], [-0.8, -0.06], [-0.62, 0], [-0.44, -0.02], [-0.72, -0.38], [0.74, -0.4], [0.5, -0.02], [0.62, -0.06], [0.8, 0], [0.98, 0]] },
      { points: [[-0.02, -0.4], [-0.02, -1.36]], tight: true },
      { points: [[0, -1.3], [0.42, -0.98], [0.5, -0.52], [0.0, -0.5]] },
      { points: [[-0.04, -1.2], [-0.34, -0.84], [-0.46, -0.5], [-0.04, -0.52]] },
      { points: [[0.02, -1.0], [0.4, -0.96]], thin: true },
      { points: [[0.02, -0.76], [0.47, -0.74]], thin: true },
      { points: ring(-0.34, -0.22, 0.06), closed: true, thin: true },
      { points: ring(-0.08, -0.22, 0.06), closed: true, thin: true },
      { points: ring(0.18, -0.22, 0.06), closed: true, thin: true },
      { points: [[-0.02, -1.36], [0.1, -1.4], [0.22, -1.32], [0.1, -1.28], [-0.02, -1.24]], thin: true },
    ]);
    worker(0, { ...STANCES.climb, mood: 'smile' }, -0.1, -0.76, false, {});
    worker(1, { ...STANCES.look, hands: [[0.2, -0.86], [0.24, -0.82]] }, 0.6, -0.38, false, {});
    worker(2, { ...STANCES.pull, mood: 'puff' }, -0.56, -0.38, false, {});
    pen.line(site.lead, site.width * 0.6, [-0.52, -0.6], [-0.04, -1.2]);
  },
  (site) => { // The bicycle, and one runs inside its wheel
    const { paints, worker } = site;
    spot(site, light(site.look, near(site.look, 46, 0.8), 0.15), ring(-0.48, -0.38, 0.3));
    spot(site, paints[1 % paints.length], ring(0.52, -0.38, 0.12));
    build(site, [
      { points: [[-0.98, 0], [-0.6, 0], ...ring(-0.48, -0.38, 0.37).slice(4), ...ring(-0.48, -0.38, 0.37).slice(0, 5), [-0.2, 0], [0.4, 0], [0.98, 0]] },
      { points: ring(0.52, -0.38, 0.37), closed: true },
      { points: [[-0.48, -0.38], [-0.24, -0.86], [0.36, -0.88], [0.04, -0.36], [-0.48, -0.38]], tight: true },
      { points: [[0.04, -0.36], [-0.27, -0.96]], tight: true },
      { points: [[0.52, -0.38], [0.34, -1.04], [0.46, -1.12], [0.58, -1.04]], tight: true },
      { points: [[-0.38, -0.98], [-0.16, -0.98]] },
      { points: ring(0.04, -0.36, 0.09), closed: true, thin: true },
      ...[0.2, 1.2, 2.2].map((a): Stroke => ({ points: [polar(0.36, a, 0.52, -0.38), polar(-0.36, a, 0.52, -0.38)], thin: true })),
    ]);
    worker(0, STANCES.run, -0.48, -0.03, false, {});
    worker(1, { ...STANCES.sit, mood: 'laugh', hands: [[0.24, -0.52], [0.28, -0.5]] }, -0.24, -0.88, false, {});
    worker(2, { ...STANCES.kneel }, 0.12, 0.05, false, {});
    worker(3, STANCES.cheer, 0.92, 0.04, false, {});
  },
  (site) => { // A tree with a swing; the bird is not finished yet
    const { pen, paints, worker, look } = site;
    const leaf = near(look, 130, 0.5);
    spot(site, leaf, [[-0.7, -0.76], [-0.62, -1.12], [-0.2, -1.34], [0.3, -1.24], [0.52, -0.92], [0.3, -0.72], [-0.2, -0.66]]);
    build(site, [
      { points: [[-0.98, 0], [-0.5, 0], [-0.4, -0.06], [-0.32, -0.4], [-0.36, -0.68]] },
      { points: [[-0.18, -0.66], [-0.16, -0.36], [-0.06, -0.04], [0.1, 0], [0.98, 0]] },
      { points: [[-0.36, -0.68], [-0.62, -0.62], [-0.78, -0.8], [-0.64, -0.96], [-0.68, -1.18], [-0.42, -1.2], [-0.3, -1.38], [-0.04, -1.28], [0.18, -1.38], [0.34, -1.2], [0.56, -1.14], [0.5, -0.94], [0.64, -0.76], [0.4, -0.66], [0.2, -0.72], [0.0, -0.62], [-0.18, -0.66]] },
      { points: [[-0.26, -0.7], [-0.14, -0.9], [-0.24, -1.04]], thin: true },
      { points: [[-0.24, -0.6], [-0.4, -0.86]], thin: true },
      { points: [[0.0, -1.1], [0.1, -1.18], [0.2, -1.1], [0.3, -1.16]], thin: true },
    ]);
    for (const x of [0.24, 0.42]) pen.line(site.lead, site.width * 0.7, [x, -0.72], [x + 0.1, -0.24]);
    pen.box(paints[0], 0.28, -0.25, 0.3, 0.035, 0.005, 0.012);
    worker(0, { hip: [-0.05, -0.04], neck: [-0.1, -0.36], hands: [[-0.16, -0.5], [0.17, -0.5]], feet: [[0.34, 0.08], [0.38, 0.12]], face: 1, mood: 'laugh' }, 0.44, -0.22, false, {});
    worker(1, { ...STANCES.kneel, mood: 'sleep' }, -0.72, 0.04, true, {});
    worker(2, { ...STANCES.reach, mood: 'open' }, 0.84, 0.04, true, { held: [null, (p) => p.at(0, 0, 0.8, coil(site, 0.12))] });
  },
];

// scheme-mode: semantic — bg for the paper, one dark tone for the line, foregrounds for spots and clothes
export const pencilLineBuilders: PatternGenerator = {
  name: 'pencil-line-builders',
  displayName: 'Pencil Line Builders',
  description:
    'A crew in hard hats builds with one long pencil line: it is pulled from the pencil, bent into a chair and runs out in the middle of a horse, a rubber eats the bridge, and a girl draws a door and goes home.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const lineSize = getParam(options, paramDefs, 'lineSize');
    const buildings = getParam(options, paramDefs, 'buildings');
    const crew = getParam(options, paramDefs, 'crew');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.38, 66);
    const { pen, halfX, halfY, paints } = openStage(ctx, options, look, unit, 0.012);
    const [slideX, slideY, first, step, hueRoll] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const [across, down] = [2.42, 1.54];
    const [offX, offY] = [(slideX - 0.5) * across, 0.6 + (slideY - 0.5) * 0.3];
    const stride = pick([1, 3, 5], step);
    const lead = contrastRatio(bg, ink) > contrastRatio(bg, pale) ? ink : pale;
    const width = Math.max(0.03 * lineSize, (1.9 * lineSize) / unit);
    const soft = paints.map((color) => (night ? toned(look, color, 0.48) : lerpColor(color, bg, 0.22)));
    const helmets = [near(look, 46, 0.78), near(look, 14, 0.56), pale];
    const reach = halfX + 0.1;

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const wash = tint(look, soft[wrap(row + Math.floor(hueRoll * 7), soft.length)], night ? 0.2 : 0.16);
      // A broad wash of thin paint lies under every row
      pen.form(wash, (c) => {
        const start = Math.floor((-reach - shift) / 0.7) - 1;
        c.moveTo(shift + start * 0.7, ground + 0.12);
        for (let i = start; i * 0.7 + shift < reach + 0.7; i++) c.lineTo(shift + i * 0.7, ground - 0.62 + rolls(placeAt(row, i, 70), 1)[0] * 0.34);
        c.lineTo(reach + 0.7, ground + 0.12);
        c.closePath();
      }, 0);
      const siteOf = (at: Pen, col: number, extra: number, progress: number): Site => ({
        pen: at,
        look,
        lead,
        ghost: withAlpha(lead, 0.6),
        width,
        paints: soft.map((_, i) => soft[wrap(i + col * 2 + row, soft.length)]),
        progress,
        worker: (k, pose, x, y, mirror = false, more = {}, change = {}, size = 1) => {
          const own = crowdAt(row, col, k + extra);
          const wear = wearOf(look, own, bg, paints);
          const [hat, helmet] = rolls(own, 2);
          if (k > 0 && k / 3 > crew) return;
          const dressed: Wear = { ...wear, hat: hat < 0.72 ? 'helmet' : hat < 0.86 ? 'cap' : 'none', hatColor: distinct(wear.hair, [pick(helmets, helmet), pale, ink], 80), ...change };
          actor(at, change.child ? young(look, dressed) : dressed, pose, x, y, WORKER * size, mirror, more);
        },
      });
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      for (let col = from; col <= to; col++) {
        // Between two drawings the line goes on over shoulders
        const x = shift + (col + 0.5) * across;
        if (Math.abs(x) > halfX + 0.5) continue;
        const [what, dy, turn] = rolls(placeAt(row, col, 40), 3);
        pen.at(x, ground, 1, (gap) => {
          const site = siteOf(gap, col, 20, 1);
          // Quick clouds and suns in the air
          const [sx, sy] = [(turn - 0.5) * 0.3, -1.02 - dy * 0.14];
          if (dy < 0.62) {
            const cloud: Dot[] = [[-0.26, 0], [-0.3, -0.1], [-0.16, -0.14], [-0.06, -0.24], [0.08, -0.2], [0.14, -0.12], [0.28, -0.1], [0.24, 0.01], [0, 0.02]];
            spot(site, wash, cloud.map(([a, b]): Dot => [a + sx + 0.03, b + sy + 0.03]));
            draw(site, { points: cloud.map(([a, b]): Dot => [a + sx, b + sy]), closed: true, thin: true });
          } else {
            spot(site, light(look, near(look, 46, 0.8), 0.15), ring(sx + 0.015, sy - 0.02, 0.12));
            draw(site, { points: ring(sx, sy, 0.12), closed: true, thin: true });
            for (let i = 0; i < 9; i++) draw(site, { points: [polar(0.17, (i / 9) * TAU, sx, sy), polar(0.24, (i / 9) * TAU + 0.06, sx, sy)], thin: true });
          }
          if (what < 0.45) {
            draw(site, { points: [[-0.29, 0], [-0.2, -0.04], [-0.15, -0.26], [-0.02, -0.29], [0.13, -0.27], [0.2, -0.04], [0.29, 0]] });
            for (const [k, dx] of [[0, -0.13], [2, 0.12]]) site.worker(k, { ...STANCES.walk, hands: [[0.0, -0.76], [0.1, -0.7]] }, dx, 0.05, false);
          } else if (what < 0.75) {
            // A knot
            draw(site, { points: [[-0.29, 0], [-0.1, -0.02], [0.1, -0.12], [0.08, -0.26], [-0.08, -0.26], [-0.1, -0.12], [0.1, -0.02], [0.29, 0]] });
            site.worker(0, { ...STANCES.look, mood: 'open' }, 0.16, 0.06, true);
          } else {
            draw(site, { points: [[-0.29, 0], [-0.14, 0], [-0.08, -0.05 - dy * 0.05], [0, 0], [0.08, -0.06], [0.16, 0], [0.29, 0]] });
            gap.at(0.02, -0.02, 0.24, (bird) => drawBird(bird, pick(soft, turn), pick(soft, dy), pale, helmets[0]), 0, turn < 0.5, 0.05);
          }
        });
      }
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        if (Math.abs(x) > halfX + 1.3) continue;
        const [luck] = rolls(placeAt(row, col, 41), 1);
        pen.at(x, ground, 1, (at) => cycle(SCENES, (col + row * 3) * stride, first)(siteOf(at, col, 0, Math.min(1, buildings + (luck - 0.5) * 0.3))));
      }
    }
    ctx.restore();
  },
};
