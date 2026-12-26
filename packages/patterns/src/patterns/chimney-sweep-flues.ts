import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'flueWidth', label: 'Flue Width', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'brickwork', label: 'Brickwork (fine to coarse)', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'sweeps', label: 'Sweeps', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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
  /** Another head instead of the human one, with a radius of one */
  skull?: (pen: Pen) => void;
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
    if (extra.skull) extra.skull(head);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}
/** Ways to stand and sit. Seats are as high as the hip. */
const STANCES = {
  sit: { hip: [-0.02, -0.02], neck: [0, -0.35], hands: [[0.16, -0.12], [0.2, -0.1]], feet: [[0.27, 0.22], [0.3, 0.24]] },
  sitUp: { hip: [0, -0.02], neck: [0, -0.35], hands: [[-0.09, -0.05], [0.09, -0.05]], feet: [[-0.1, 0.26], [0.1, 0.26]], face: 0 },
  walk: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[-0.12, -0.5], [0.18, -0.54]], feet: [[-0.15, -0.03], [0.14, 0]] },
  hold: { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[0.2, -0.66], [0.24, -0.62]], feet: [[-0.07, 0], [0.09, 0]] },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.26, -0.88], [0.28, -0.72]], feet: [[0.05, -0.1], [-0.02, 0]] },
} satisfies Record<string, Pose>;

// ── Animals dressed like people. The head has a radius of one. ─────────

type BeastKind = 'cat' | 'mouse' | 'hedgehog' | 'badger' | 'mole' | 'fox' | 'owl' | 'rabbit' | 'bear' | 'frog' | 'bat' | 'sheep';

interface Coat {
  base: string;
  /** Stripes, prickles, the back of the head */
  mark: string;
  belly: string;
  pink: string;
}

function coatOf(look: Look, kind: BeastKind): Coat {
  const { ink, pale, single } = look;
  const grey = (level: number) => lerpColor(ink, pale, level);
  const hue = (at: number, level: number, blend = 0) => (single ? grey(level) : lerpColor(near(look, at, level), grey(level), blend));
  const pink = single ? grey(0.5) : near(look, 6, 0.66);
  const coats: Record<BeastKind, readonly [string, string, string]> = {
    cat: [hue(30, 0.66), hue(18, 0.4), pale],
    mouse: [hue(30, 0.68, 0.62), hue(30, 0.5, 0.5), grey(0.94)],
    hedgehog: [lerpColor(hue(36, 0.8), pale, 0.4), hue(26, 0.36, 0.4), pale],
    badger: [grey(0.94), grey(0.16), grey(0.62)],
    mole: [hue(250, 0.4, 0.6), grey(0.2), hue(20, 0.7, 0.4)],
    fox: [hue(18, 0.56), hue(14, 0.32), pale],
    owl: [hue(28, 0.5, 0.25), hue(24, 0.32, 0.2), lerpColor(hue(40, 0.82), pale, 0.4)],
    rabbit: [hue(34, 0.78, 0.55), hue(30, 0.6, 0.4), pale],
    bear: [hue(24, 0.42, 0.25), hue(20, 0.26, 0.2), hue(34, 0.72, 0.2)],
    frog: [hue(125, 0.56), hue(140, 0.36), hue(80, 0.84)],
    bat: [hue(280, 0.36, 0.4), hue(280, 0.22, 0.3), hue(330, 0.6, 0.4)],
    sheep: [grey(0.4), pale, grey(0.5)],
  };
  const [base, mark, belly] = coats[kind];
  return { base, mark, belly, pink };
}

/** `turn` moves the face to one side, from -1 to 1. */
function beastHead(pen: Pen, kind: BeastKind, { base, mark, belly, pink }: Coat, turn = 0, mood: Mood = 'smile') {
  const { look } = pen;
  const s = turn * 0.3;
  const both = (draw: (side: number) => void) => [-1, 1].forEach(draw);
  const eyeAt = (side: number): Dot => [s + side * 0.42, -0.06];
  const eyes = (behind: string, size = 0.13, lift = 0) => both((side) => {
    const [x, y] = eyeAt(side);
    const tone = distinct(behind, [look.ink, look.pale], 90);
    if (mood === 'shut' || mood === 'sleep' || mood === 'laugh') {
      const up = mood === 'laugh';
      pen.arc(tone, 0.11, x, y + lift + (up ? 0.08 : -0.06), 0.17, up ? Math.PI + 0.2 : 0.2, up ? TAU - 0.2 : Math.PI - 0.2);
    } else {
      pen.disc(tone, x, y + lift, size, size * 1.25);
      pen.disc(distinct(tone, [look.pale, look.ink], 90), x + size * 0.3, y + lift - size * 0.45, size * 0.36);
    }
  });
  const mouth = (behind: string, y: number, w = 0.17) => {
    const tone = distinct(behind, [look.ink, look.pale], 90);
    if (mood === 'open' || mood === 'laugh') pen.form(tone, (c) => {
      c.moveTo(s * 1.3 - w * 1.2, y);
      c.quadraticCurveTo(s * 1.3, y + 0.06, s * 1.3 + w * 1.2, y);
      c.quadraticCurveTo(s * 1.3, y + w * 2.8, s * 1.3 - w * 1.2, y);
    }, 0);
    else both((side) => pen.arc(tone, 0.085, s * 1.3 + side * w * 0.8, y - 0.02, w * 0.8, 0.1, Math.PI - 0.1));
  };
  const nose = (color: string, y: number, r = 0.14) => pen.ball(color, s * 1.4, y, r, r * 0.76, 0, 0);
  const whiskers = (behind: string) => both((side) => {
    for (const k of [-0.1, 0.12]) pen.line(distinct(behind, [look.ink, look.pale], 90), 0.05, [s + side * 0.62, 0.42 + k * 0.6], [s + side * 1.22, 0.38 + k * 1.8]);
  });
  const skull = (color: string, rx = 1, ry = 0.94) => pen.blob(color, [[0, -ry], [rx * 0.76, -ry * 0.68], [rx, 0.1], [rx * 0.66, 0.78], [0, 0.98], [-rx * 0.66, 0.78], [-rx, 0.1], [-rx * 0.76, -ry * 0.68]]);
  if (kind === 'cat' || kind === 'fox') {
    const tall = kind === 'fox' ? 1.66 : 1.42;
    both((side) => {
      pen.blob(base, [[side * 0.94, -0.1], [side * 0.92, -tall * 0.8], [side * 0.8, -tall], [side * 0.5, -tall * 0.76], [side * 0.14, -0.7]]);
      pen.facet(kind === 'fox' ? mark : pink, [side * 0.82, -0.5], [side * 0.78, -tall + 0.24], [side * 0.36, -0.76]);
    });
    skull(base);
    if (kind === 'fox') both((side) => pen.blob(belly, [[s * 1.3, 0.34], [s + side * 0.5, 0.2], [side * 0.96, 0.24], [side * 0.62, 0.78], [s * 0.6, 0.95]], 0));
    else {
      for (const k of [-1, 0, 1]) pen.line(mark, 0.12, [s * 0.6 + k * 0.24, -0.84], [s * 0.8 + k * 0.17, -0.5]);
      both((side) => pen.line(mark, 0.12, [side * 0.92, 0.16], [side * 0.66, 0.2]));
      pen.disc(belly, s * 1.2, 0.5, 0.42, 0.32);
    }
    eyes(base);
    nose(kind === 'fox' ? look.ink : pink, 0.32, kind === 'fox' ? 0.17 : 0.12);
    mouth(belly, 0.5);
    if (kind === 'cat') whiskers(base);
  } else if (kind === 'mouse') {
    both((side) => {
      pen.ball(base, side * 0.86, -0.82, 0.62);
      pen.disc(pink, side * 0.86, -0.78, 0.38);
    });
    pen.blob(base, [[0, -0.86], [0.76, -0.56], [0.92, 0.1], [0.5 + s, 0.72], [s * 1.4, 0.98], [-0.5 + s, 0.72], [-0.92, 0.1], [-0.76, -0.56]]);
    pen.disc(belly, s * 1.3, 0.6, 0.36, 0.3);
    eyes(base);
    nose(pink, 0.44, 0.17);
    mouth(belly, 0.62, 0.13);
    whiskers(base);
  } else if (kind === 'hedgehog') {
    pen.form(mark, (c) => {
      for (let i = 0; i <= 30; i++) c.lineTo(...polar(i % 2 ? 1.5 : 1.16, Math.PI * (0.78 + (i / 30) * 1.44), 0, 0));
      c.closePath();
    });
    both((side) => pen.ball(base, side * 0.74, -0.5, 0.24));
    pen.blob(base, [[0, -0.42], [0.5, -0.66], [0.88, -0.1], [0.72, 0.56], [s * 0.8, 0.96], [-0.72, 0.56], [-0.88, -0.1], [-0.5, -0.66]]);
    eyes(base);
    both((side) => pen.disc(pink, s + side * 0.56, 0.34, 0.15, 0.1));
    nose(look.ink, 0.38, 0.19);
    mouth(base, 0.6, 0.14);
  } else if (kind === 'badger') {
    both((side) => {
      pen.ball(mark, side * 0.78, -0.72, 0.32);
      pen.disc(belly, side * 0.78, -0.7, 0.15);
    });
    skull(base);
    both((side) => pen.blob(mark, [[side * 0.3 + s * 0.4, -0.92], [side * 0.72, -0.6], [side * 0.72 + s * 0.8, 0], [side * 0.3 + s * 1.2, 0.46], [side * 0.2 + s, -0.1]], 0));
    eyes(mark, 0.11);
    nose(look.ink, 0.5, 0.2);
    mouth(base, 0.68);
  } else if (kind === 'mole') {
    skull(base, 0.96);
    pen.blob(belly, [[s * 0.8 - 0.3, 0.06], [s * 0.8 + 0.3, 0.06], [s * 1.3 + 0.36, 0.5], [s * 1.2, 0.8], [s * 1.3 - 0.36, 0.5]]);
    pen.ball(pink, s * 1.8, 0.24, 0.3, 0.24);
    eyes(base, 0.09, -0.14);
    mouth(belly, 0.56, 0.12);
  } else if (kind === 'owl') {
    both((side) => pen.blob(base, [[side * 0.3, -0.8], [side * 0.86, -1.4], [side * 1, -0.3]]));
    skull(base, 1.04, 0.96);
    both((side) => pen.ball(belly, s + side * 0.42, -0.02, 0.47, 0.5, 0, 0.07));
    eyes(belly, 0.2);
    pen.poly(look.single ? look.pale : near(look, 42, 0.72), [[s * 1.3 - 0.17, 0.16], [s * 1.3 + 0.17, 0.16], [s * 1.4, 0.56]], 0.07);
    for (const k of [-0.36, 0, 0.36]) pen.arc(mark, 0.08, k + s * 0.5, 0.66, 0.14, 0.2, Math.PI - 0.2);
  } else if (kind === 'rabbit') {
    both((side) => {
      pen.limb(base, [[side * 0.36, -0.6], [side * 0.5, -1.4], [side * 0.66, -2.05]], [0.24, 0.32, 0.2]);
      pen.limb(pink, [[side * 0.4, -0.9], [side * 0.5, -1.4], [side * 0.63, -1.9]], [0.1, 0.15, 0.08], 0);
    });
    skull(base, 0.92);
    pen.disc(belly, s * 1.2, 0.5, 0.4, 0.3);
    eyes(base);
    nose(pink, 0.32, 0.13);
    mouth(belly, 0.48);
  } else if (kind === 'bear') {
    both((side) => {
      pen.ball(base, side * 0.76, -0.76, 0.38);
      pen.disc(belly, side * 0.76, -0.74, 0.2);
    });
    skull(base, 1.02);
    pen.ball(belly, s * 1.2, 0.42, 0.46, 0.36, 0, 0);
    eyes(base);
    nose(look.ink, 0.28, 0.18);
    mouth(belly, 0.5, 0.14);
  } else if (kind === 'frog') {
    both((side) => pen.ball(base, side * 0.56, -0.7, 0.4));
    pen.blob(base, [[0, -0.6], [0.7, -0.5], [1.18, 0.2], [0.7, 0.8], [0, 0.92], [-0.7, 0.8], [-1.18, 0.2], [-0.7, -0.5]]);
    both((side) => {
      const lid = mood === 'shut' || mood === 'sleep';
      pen.disc(lid ? mark : look.pale, side * 0.56 + s * 0.2, -0.72, 0.25);
      if (!lid) pen.disc(look.ink, side * 0.56 + s * 0.5, -0.72, 0.13);
    });
    if (mood === 'open' || mood === 'laugh') pen.form(distinct(base, [look.ink, look.pale], 90), (c) => {
      c.moveTo(-0.74, 0.16);
      c.quadraticCurveTo(0, 0.4, 0.74, 0.16);
      c.quadraticCurveTo(0, 1.16, -0.74, 0.16);
    }, 0);
    else pen.arc(distinct(base, [look.ink, look.pale], 90), 0.1, 0, -0.22, 0.8, 0.2 * Math.PI, 0.8 * Math.PI);
  } else if (kind === 'bat') {
    both((side) => {
      pen.blob(base, [[side * 0.2, -0.7], [side * 0.74, -1.56], [side * 1.16, -1.5], [side * 1.1, -0.5], [side * 0.8, 0]]);
      pen.blob(belly, [[side * 0.5, -0.7], [side * 0.82, -1.26], [side * 0.98, -1.2], [side * 0.88, -0.5]], 0);
    });
    skull(base, 0.92, 0.84);
    eyes(base);
    pen.ball(belly, s * 1.3, 0.34, 0.26, 0.2, 0, 0.06);
    mouth(base, 0.56, 0.16);
    if (mood !== 'shut' && mood !== 'sleep') both((side) => pen.facet(look.pale, [s * 1.3 + side * 0.08, 0.58], [s * 1.3 + side * 0.22, 0.58], [s * 1.3 + side * 0.15, 0.78]));
  } else {
    for (const side of [-1, 1]) pen.limb(base, [[side * 0.7, -0.1], [side * 1.4, 0.16]], [0.2, 0.17]);
    pen.blob(base, [[0, -0.7], [0.7, -0.4], [0.66, 0.4], [0.4 + s, 0.94], [-0.4 + s, 0.94], [-0.66, 0.4], [-0.7, -0.4]]);
    for (let i = 0; i < 7; i++) pen.ball(mark, ...polar(0.76, Math.PI * (1.02 + i * 0.16), 0, -0.3), 0.32);
    pen.disc(mark, 0, -0.7, 0.62, 0.4);
    eyes(base);
    nose(belly, 0.5, 0.16);
    mouth(base, 0.68, 0.14);
  }
}

// ── The stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Strong colours, or tones when the palette has one colour only */
  colors: string[];
  halfX: number;
  halfY: number;
}

/** Fills the ground and puts the origin into the middle. The pattern calls `ctx.restore()` at its end. */
function openStage(ctx: Ctx, options: PatternOptions, granularity: number, share: number, smallest: number, rim: number): Stage {
  const { bg, fgColors } = setupPatternRender(ctx, options);
  const look = lookOf(bg, fgColors);
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), look, colors: look.brights, halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

/** Light around a lamp, in clear steps */
function halo(pen: Pen, color: string, x: number, y: number, r: number, strength = 0.2, steps = 3) {
  for (let k = 0; k < steps; k++) pen.disc(withAlpha(color, strength), x, y, r * (1 - k / (steps + 0.6)));
}

/** A small animal that sits upright, one unit tall with its feet on y = 0 */
function sittingBeast(pen: Pen, kind: BeastKind, mood: Mood = 'smile', turn = 0.5, extra?: (pen: Pen) => void) {
  const coat = coatOf(pen.look, kind);
  if (kind === 'cat' || kind === 'fox') pen.limb(kind === 'fox' ? coat.base : coat.mark, [[-0.2, -0.08], [-0.5, -0.06], [-0.62, -0.3], [-0.5, -0.5]], kind === 'fox' ? [0.08, 0.13, 0.14, 0.05] : [0.06, 0.07, 0.07, 0.05]);
  if (kind === 'mouse') pen.limb(coat.pink, [[-0.2, -0.04], [-0.5, -0.02], [-0.66, -0.2]], [0.035, 0.03, 0.015]);
  pen.blob(kind === 'hedgehog' ? coat.mark : coat.base, [[0, -0.66], [0.2, -0.5], [0.3, -0.16], [0.22, 0], [-0.22, 0], [-0.32, -0.18], [-0.2, -0.5]]);
  pen.disc(coat.belly, 0.05, -0.22, 0.15, 0.2);
  for (const side of [-1, 1]) pen.ball(coat.base, 0.06 + side * 0.13, -0.035, 0.1, 0.055);
  extra?.(pen);
  pen.at(0.02, -0.7, 0.26, (head) => beastHead(head, kind, coat, turn, mood), 0, false, 0.12);
}

// ── Brickwork ─────────

type Bond = 'running' | 'flemish' | 'english' | 'stack';
const BONDS: readonly Bond[] = ['running', 'flemish', 'english', 'stack'];

/** Bricks of three tones between y0 and y1. `size` is the length of a brick. */
function bricks(pen: Pen, bond: Bond, tones: readonly string[], mortar: string, [x0, y0, x1, y1]: readonly [number, number, number, number], size: number, seed: number) {
  pen.flat(mortar, x0, y0, x1 - x0, y1 - y0);
  const rows = Math.max(2, Math.round((y1 - y0) / (size * 0.44)));
  const h = (y1 - y0) / rows;
  const joint = Math.max(size * 0.07, 0.8 / pen.pixel);
  const sets: [number, number, number][][] = tones.map(() => []);
  for (let j = 0; j < rows; j++) {
    const y = y0 + j * h;
    const add = (from: number, to: number, i: number) => {
      const [a, b] = [Math.max(x0, from), Math.min(x1, to)];
      // A plain rule instead of random numbers: tones change from place to place
      const roll = Math.abs(Math.sin(i * 12.9898 + j * 78.233 + seed * 3.7) * 43758.5453) % 1;
      if (b - a > joint * 1.6) sets[Math.floor(roll * sets.length)].push([a, y, b - a]);
    };
    if (bond === 'flemish') {
      const pitch = size * 1.5;
      for (let i = Math.floor(x0 / pitch) - 1; i * pitch < x1; i++) {
        const x = i * pitch + (j % 2) * pitch * 0.5;
        add(x, x + size, i * 2);
        add(x + size, x + pitch, i * 2 + 1);
      }
    } else {
      const long = bond === 'english' && j % 2 ? size * 0.5 : size;
      const shift = bond === 'stack' ? 0 : bond === 'english' ? (j % 2) * size * 0.25 : (j % 2) * size * 0.5;
      for (let i = Math.floor(x0 / long) - 1; i * long < x1; i++) add(i * long + shift, (i + 1) * long + shift, i);
    }
  }
  tones.forEach((tone, k) => pen.form(tone, (c) => {
    for (const [x, y, w] of sets[k]) c.rect(x + joint / 2, y + joint / 2, w - joint, h - joint);
  }, 0));
}

// ── The people of the flues. Their pen stands on the floor of the flue. ─────────

interface Shaft {
  pen: Pen;
  look: Look;
  line: string;
  gold: string;
  metal: string;
  /** Height of a sweep */
  tall: number;
  soot: string;
  /** Draws a sweep in a pose, or nobody when the slider says so */
  sweep: (pen: Pen, k: number, pose: Pose, extra?: Extras, x?: number, y?: number, turn?: number, mirror?: boolean) => boolean;
}

/** The round brush of a sweep, seen from its side */
function brush(pen: Pen, color: string, metal: string, x: number, y: number, r: number) {
  const bristle = (long: number, turn: number, tone: string) => pen.form(tone, (c) => {
    const count = r * pen.pixel > 12 ? 44 : 20;
    for (let k = 0; k < count; k++) {
      const angle = ((k + turn) / count) * TAU;
      c.moveTo(...polar(long, angle - 0.055, x, y));
      c.lineTo(...polar(long, angle + 0.055, x, y));
      c.lineTo(x, y);
      c.closePath();
    }
  }, 0);
  pen.disc(withAlpha(color, 0.3), x, y, r * 0.96);
  bristle(r, 0, color);
  bristle(r * 0.72, 0.5, lerpColor(color, pen.look.pale, 0.3));
  pen.disc(color, x, y, r * 0.42);
  pen.ball(metal, x, y, r * 0.2, r * 0.2);
}
const broom = (metal: string, color: string, long = 0.62): ((pen: Pen) => void) => (pen) => {
  pen.line(metal, 0.028, [0, 0.3], [0, -long]);
  brush(pen, color, metal, 0, -long, 0.12);
};

function ladder(pen: Pen, color: string, line: string, x: number, y0: number, y1: number, w: number) {
  for (const [tone, more] of [[line, 0.012], [color, 0]] as const) {
    for (const side of [-1, 1]) pen.line(tone, 0.018 + more, [x + (side * w) / 2, y0], [x + (side * w) / 2, y1]);
    for (let y = y0 + 0.04; y < y1; y += 0.065) pen.line(tone, 0.014 + more, [x - w / 2, y], [x + w / 2, y]);
  }
}

/** A cat of soot, asleep on a ledge */
function sootCat(pen: Pen, look: Look, soot: string, eye: string) {
  pen.limb(soot, [[0.3, -0.12], [0.52, -0.1], [0.5, -0.02], [0.2, -0.02]], [0.05, 0.05, 0.045, 0.035]);
  pen.blob(soot, [[-0.42, -0.02], [-0.4, -0.22], [-0.1, -0.36], [0.24, -0.3], [0.38, -0.08], [0.3, 0], [-0.3, 0]]);
  pen.at(-0.32, -0.2, 0.2, (head) => {
    for (const side of [-1, 1]) head.poly(soot, [[side * 0.2, -0.7], [side * 0.8, -1.5], [side * 0.95, -0.3]]);
    head.ball(soot, 0, 0, 1, 0.88);
    for (const side of [-1, 1]) head.arc(eye, 0.14, side * 0.42, -0.12, 0.22, 0.2, Math.PI - 0.2);
    head.facet(eye, [-0.12, 0.2], [0.12, 0.2], [0, 0.36]);
  }, -0.1, false, 0.1);
  for (const [x, y, r] of [[-0.08, -0.56, 0.05], [0.04, -0.7, 0.07]]) pen.ball(lerpColor(soot, look.pale, 0.35), x, y, r, r, 0, 0);
}

const SLIDE: Pose = { hip: [-0.08, -0.08], neck: [-0.16, -0.39], hands: [[-0.42, -0.6], [0.18, -0.5]], feet: [[0.32, -0.06], [0.34, -0.02]], arms: [-1, 1], mood: 'laugh' };
const GREET: Pose = { ...STANCES.walk, hands: [[-0.13, -0.48], [0.29, -0.86]], feet: [[-0.09, 0], [0.09, 0]], arms: [1, 1] };
const CRAWL: Pose = { hip: [-0.26, -0.3], neck: [0.06, -0.38], hands: [[0.1, -0.03], [0.24, -0.02]], feet: [[-0.6, -0.04], [-0.5, -0.02]], arms: [-1, -1], legs: [-1, -1], nod: -0.7, mood: 'open' };

interface Plan {
  /** The flues, as lines through the middle */
  flues: readonly (readonly Dot[])[];
  /** Where they leave through the roof */
  stacks: readonly number[];
  draw: (shaft: Shaft, wide: number, own: readonly number[]) => void;
}

const HALL = -1.13;
/** A place on the lower side of a sloping flue, and the turn of someone who slides there */
function slope(from: Dot, to: Dot, t: number, wide: number): { x: number; y: number; turn: number; mirror: boolean } {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.hypot(dx, dy);
  const [x, y] = between(from, to, t);
  const out = (wide / 2 - 0.012) / far;
  return { x: x - Math.sign(dx) * dy * out, y: y + Math.abs(dx) * out, turn: Math.atan2(dy, Math.abs(dx)) * Math.sign(dx), mirror: dx < 0 };
}
const PLANS: readonly Plan[] = [
  {
    flues: [
      [[-0.55, -0.3], [-0.55, -0.72], [-0.22, -1], [-0.22, -1.72]],
      [[0.5, -0.3], [0.5, -0.7], [0.8, -0.96], [0.8, -1.72]],
      [[-1.1, HALL], [-0.22, HALL]],
      [[-0.22, HALL], [0.12, HALL], [0.5, -0.7]],
      [[0.8, HALL], [1.1, HALL]],
    ],
    stacks: [-0.22, 0.8],
    draw: ({ pen, look, line, gold, metal, tall, soot, sweep }, wide, own) => {
      const floor = HALL + wide / 2 - 0.01;
      // Two meet at the crossing and lift their hands
      sweep(pen, 1, GREET, { held: [broom(metal, soot), null] }, -0.86, floor);
      sweep(pen, 2, { ...GREET, mood: 'laugh' }, {}, -0.52, floor, 0, true);
      ladder(pen, gold, line, -0.22, -1.7, -1.02, wide * 0.4);
      sweep(pen, 3, STANCES.climb, { back: (q) => q.at(0.05, 0.3, 1, broom(metal, soot, 0.7), 0.5) }, -0.27, -1.28);
      const right = slope([0.12, HALL], [0.5, -0.7], 0.52, wide);
      sweep(pen, 4, SLIDE, {}, right.x, right.y, right.turn, right.mirror);
      const left = slope([-0.22, -1], [-0.55, -0.72], 0.6, wide);
      if (own[1] < 0.6) sweep(pen, 5, SLIDE, {}, left.x, left.y, left.turn, left.mirror);
      // The brush is the lift
      const y = -1.26 - own[2] * 0.16;
      pen.line(line, 0.012, [0.8, -1.72], [0.8, y]);
      brush(pen, soot, gold, 0.8, y, wide * 0.44);
      sweep(pen, 6, { ...STANCES.sitUp, hands: [[-0.02, -0.62], [0.12, -0.05]], mood: 'laugh' }, {}, 0.8, y - wide * 0.4);
      pen.at(0.98, floor, tall * 0.95, (cat) => sootCat(cat, look, soot, gold), 0, false, 0.05);
    },
  },
  {
    flues: [
      [[-0.55, -0.3], [-0.55, -1.72]],
      [[0.5, -0.3], [0.5, -0.72], [0.1, -1], [0.1, -1.72]],
      [[-1.1, HALL], [-0.55, HALL]],
      [[0.1, HALL], [1.1, HALL]],
      [[-0.55, -0.78], [-0.88, -0.78]],
    ],
    stacks: [-0.55, 0.1],
    draw: ({ pen, look, line, gold, metal, tall, soot, sweep }, wide, own) => {
      const floor = HALL + wide / 2 - 0.01;
      ladder(pen, gold, line, -0.55, -1.7, -0.5, wide * 0.4);
      sweep(pen, 1, STANCES.climb, {}, -0.6, -1.3);
      sweep(pen, 2, STANCES.climb, { back: (q) => q.at(0.05, 0.3, 1, broom(metal, soot, 0.7), 0.5) }, -0.6, -0.68);
      pen.at(-0.85, -0.78 + wide / 2, tall * 1.05, (cat) => sootCat(cat, look, soot, gold), 0, own[1] < 0.5, 0.05);
      sweep(pen, 3, { ...STANCES.walk, mood: 'laugh' }, { held: [null, broom(metal, soot)] }, 0.42, floor);
      sweep(pen, 4, { ...STANCES.walk, mood: 'smile' }, { held: [null, (q) => q.box(gold, -0.06, -0.02, 0.14, 0.14, 0.02, 0.025)] }, 0.68, floor, 0, own[2] < 0.5);
      const down = slope([0.1, -1], [0.5, -0.72], 0.5, wide);
      sweep(pen, 5, SLIDE, {}, down.x, down.y, down.turn, down.mirror);
      if (own[3] < 0.5) sweep(pen, 6, GREET, {}, -0.9, floor);
      else pen.at(-0.88, floor, tall * 0.95, (cat) => sootCat(cat, look, soot, gold), 0, false, 0.05);
      const y = -1.36;
      pen.line(line, 0.012, [0.1, -1.72], [0.1, y]);
      brush(pen, soot, gold, 0.1, y, wide * 0.42);
    },
  },
];

function flames(pen: Pen, colors: readonly [string, string, string], x: number, y: number, s: number) {
  for (const [k, color] of colors.entries()) {
    const r = s * (1 - k * 0.3);
    pen.form(color, (c) => {
      c.moveTo(x - r * 0.6, y);
      c.bezierCurveTo(x - r * 0.9, y - r * 0.6, x - r * 0.3, y - r * 0.5, x - r * 0.36, y - r * 1.1);
      c.bezierCurveTo(x - r * 0.06, y - r * 0.9, x - r * 0.1, y - r * 1.3, x + r * 0.08, y - r * 1.62);
      c.bezierCurveTo(x + r * 0.1, y - r * 1.1, x + r * 0.42, y - r * 1.1, x + r * 0.4, y - r * 0.7);
      c.bezierCurveTo(x + r * 0.8, y - r * 0.7, x + r * 0.7, y - r * 0.2, x + r * 0.6, y);
      c.closePath();
    }, k ? 0 : 0.01);
  }
}

/** A stork on its nest */
function stork(pen: Pen, look: Look, white: string, dark: string, red: string, twig: string) {
  for (let k = 0; k < 9; k++) pen.line(k % 2 ? twig : lerpColor(twig, look.ink, 0.35), 0.05, [-0.62 + k * 0.05, -0.02 - (k % 3) * 0.07], [0.2 + k * 0.05, -0.16 + ((k * 2) % 3) * 0.07]);
  for (const x of [-0.05, 0.08]) pen.line(red, 0.045, [x, -0.2], [x, -0.62]);
  pen.blob(dark, [[-0.2, -0.72], [-0.6, -0.56], [-0.5, -0.76], [-0.2, -0.92]]);
  pen.blob(white, [[0.26, -0.86], [0.1, -1], [-0.26, -0.86], [-0.36, -0.66], [0, -0.56], [0.24, -0.66]]);
  pen.blob(dark, [[0, -0.84], [-0.3, -0.76], [-0.42, -0.6], [-0.1, -0.62]]);
  pen.limb(white, [[0.16, -0.84], [0.28, -1.08], [0.2, -1.32]], [0.1, 0.06, 0.055]);
  pen.ball(white, 0.24, -1.38, 0.12, 0.1);
  pen.poly(red, [[0.32, -1.44], [0.82, -1.3], [0.32, -1.32]]);
  pen.disc(look.ink, 0.27, -1.4, 0.025);
}

// scheme-mode: semantic
export const chimneySweepFlues: PatternGenerator = {
  name: 'chimney-sweep-flues',
  displayName: 'Chimney Sweep Flues',
  description:
    'Cut-open brick chimneys hold a second city. Sweeps slide down the flues, climb ladders and greet at crossings, a brush is the lift, soot cats sleep on ledges, a stork has rented the top and one sweep comes out in the wrong kitchen and gets cake.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const flueWidth = getParam(options, paramDefs, 'flueWidth');
    const brickwork = getParam(options, paramDefs, 'brickwork');
    const sweeps = getParam(options, paramDefs, 'sweeps');
    const { pen, look, colors, halfX, halfY } = openStage(ctx, options, getParam(options, paramDefs, 'granularity'), 0.57, 146, 0.011);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, firstHue, firstPlan, clayRoll] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    const line = ink;
    const [wide, high] = [2.1, 2.02];
    const [offX, offY] = [(slideX - 0.5) * wide, 0.72 + (slideY - 0.5) * 0.5];
    const flue = 0.275 * flueWidth;
    const tall = 0.236 * (0.4 + flueWidth * 0.6);
    const gold = single ? lerpColor(ink, pale, 0.74) : near(look, 44, 0.7);
    const metal = lerpColor(ink, pale, 0.5);
    const soot = lerpColor(ink, single ? pale : near(look, 260, 0.3), 0.1);
    const air = lerpColor(lerpColor(pale, gold, single ? 0.1 : 0.32), ink, night ? 0.12 : 0.02);
    const red = single ? lerpColor(ink, pale, 0.5) : near(look, 8, 0.5);
    const reach = halfX + 0.1;

    for (let row = Math.floor((-halfY - offY) / high); row <= Math.ceil((halfY - offY) / high) + 1; row++) {
      const base = offY + row * high;
      if (base - high > halfY || base + 0.2 < -halfY) continue;
      const shift = offX + wrap(row, 2) * wide * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / wide - 0.5), Math.ceil((halfX - shift) / wide + 0.5)];
      const sky = single ? lerpColor(ink, pale, night ? 0.12 : 0.24) : lerpColor(near(look, 220, 0.24), ink, night ? 0.4 : 0.05);
      const top = base - high + 0.08;

      // Evening sky with far roofs
      pen.flat(sky, -reach, top, reach * 2, 0.7);
      pen.form(lerpColor(sky, pale, 0.14), (c) => {
        c.moveTo(-reach, base - 1.3);
        for (let i = Math.floor((-reach - shift) / 0.27) - 1; i * 0.27 + shift < reach + 0.3; i++) {
          const [a, b] = rolls(cellAt(row, i, 5), 2);
          const x = shift + i * 0.27;
          const y = base - 1.46 - a * 0.16;
          c.lineTo(x, y + 0.08);
          c.lineTo(x + 0.13, y - 0.05);
          if (b < 0.5) {
            c.lineTo(x + 0.17, y - 0.02);
            c.lineTo(x + 0.17, y - 0.1);
            c.lineTo(x + 0.21, y - 0.1);
            c.lineTo(x + 0.21, y + 0.03);
          }
          c.lineTo(x + 0.27, y + 0.08);
        }
        c.lineTo(reach, base - 1.3);
      }, 0);

      // Bricks of one kind of clay in every row, laid in other bonds from band to band
      const hueRow = row * 2 + Math.floor(firstHue * 9);
      const clayHue = single ? ink : near(look, [12, 24, 4][Math.floor(clayRoll * 3)], 0.42);
      const clay = single ? lerpColor(ink, pale, 0.3) : toned(look, lerpColor(clayHue, colors[wrap(hueRow, colors.length)], wrap(row, 3) * 0.24), night ? 0.36 : 0.42);
      const clays = [clay, lerpColor(clay, ink, 0.2), lerpColor(clay, pale, 0.14)];
      const mortar = lerpColor(clay, ink, 0.5);
      const size = 0.17 * brickwork;
      const tile = single ? lerpColor(ink, pale, 0.5) : toned(look, colors[wrap(hueRow + 2, colors.length)], 0.46);
      const houses = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        return { x: shift + col * wide, plan: PLANS[wrap(col + row + Math.floor(firstPlan * 2), PLANS.length)], moon: rolls(cellAt(row, col, 8), 3) };
      });
      for (const { x, moon } of houses) if (moon[0] < 0.5) {
        const [mx, my] = [x + 0.25 + moon[1] * 0.3, base - high + 0.36];
        halo(pen, pale, mx, my, 0.17, 0.08, 2);
        pen.disc(lerpColor(pale, gold, 0.25), mx, my, 0.09);
      }
      // A roof of tiles, and the stacks that come through it
      const roof = [lerpColor(tile, ink, 0.26), tile, lerpColor(tile, pale, 0.16)];
      for (let j = 2; j >= 0; j--) pen.form(roof[j], (c) => {
        for (let i = Math.floor((-reach - shift) / 0.12) - 1; i * 0.12 + shift < reach + 0.12; i++) c.roundRect(shift + (i + (j % 2) * 0.5) * 0.12, base - 1.54 + j * 0.055, 0.12, 0.09, [0, 0, 0.055, 0.055]);
      }, 0.008, line);
      const lower = HALL + base;
      const area = (y0: number, y1: number) => [Math.floor(-reach / size) * size, base + y0, reach, base + y1] as const;
      ctx.save();
      ctx.translate(offX, 0);
      const local = ([x0, y0, x1, y1]: readonly [number, number, number, number]) => [Math.floor((x0 - offX) / size) * size, y0, x1 - offX, y1] as const;
      bricks(pen, BONDS[wrap(row, 3)], clays, mortar, local(area(-1.38, -1.13)), size, row);
      bricks(pen, BONDS[wrap(row + 1, 3)], clays, mortar, local(area(-1.13, -0.5)), size, row + 5);
      ctx.restore();
      pen.box(lerpColor(clay, pale, 0.34), -reach, lower - 0.02, reach * 2, 0.045, 0, 0.01);
      for (const { x, plan } of houses) for (const at of plan.stacks) {
        const w = flue / 2 + 0.11;
        pen.at(x + at, base, 1, (stack) => {
          bricks(stack, BONDS[wrap(row + 2, 4)], clays, mortar, [-w, -1.68, w, -1.36], size * 0.85, row + at * 9);
          stack.stroke(line, 0.013, (c) => c.rect(-w, -1.68, w * 2, 0.33));
        });
      }
      // The flues of all houses as one net: an edge of cut stone, then the light air inside
      const net = (c: Ctx) => {
        for (const { x, plan } of houses) for (const points of plan.flues) points.forEach(([px, py], i) => (i ? c.lineTo(x + px, base + py) : c.moveTo(x + px, base + py)));
      };
      for (const [color, w] of [[line, flue + 0.115], [lerpColor(clay, pale, 0.52), flue + 0.09], [line, flue + 0.022], [air, flue]] as const) pen.stroke(color, w, net);
      for (const { x, plan } of houses) for (const at of plan.stacks) pen.box(lerpColor(clay, pale, 0.34), x + at - flue / 2 - 0.15, base - 1.735, flue + 0.3, 0.055, 0.01);

      for (let col = from; col <= to; col++) {
        const own = rolls(cellAt(row, col), 12);
        const serial = col + row * 3 + Math.floor(firstHue * 9);
        const { plan } = houses[col - from];
        pen.at(shift + col * wide, base, 1, (house) => {
          const { stacks } = plan;
          // Rooms below
          const walls = [0, 1].map((k) => (single ? lerpColor(ink, pale, 0.62 + k * 0.1) : toned(look, colors[wrap(serial + 1 + k * 2, colors.length)], night ? 0.52 : 0.62)));
          const boards = single ? lerpColor(ink, pale, 0.34) : lerpColor(near(look, 26, 0.34), ink, 0.1);
          for (const [k, x0] of [-wide / 2, 0].entries()) {
            const wall = walls[k];
            house.flat(wall, x0, -0.5, wide / 2, 0.5);
            house.form(lerpColor(wall, pale, 0.3), (c) => {
              for (let i = 0; i < 10; i++) for (let j = 0; j < 4; j++) {
                const [x, y] = [x0 + 0.05 + i * 0.105, -0.44 + j * 0.105 + (i % 2) * 0.05];
                if (k) c.rect(x - 0.012, y - 0.03, 0.024, 0.06);
                else {
                  c.moveTo(x + 0.02, y);
                  c.arc(x, y, 0.02, 0, TAU);
                }
              }
            }, 0);
          }
          house.flat(boards, -wide / 2, -0.03, wide, 0.12);
          house.line(line, 0.012, [-wide / 2, -0.03], [wide / 2, -0.03]);
          house.box(lerpColor(clay, pale, 0.42), -wide / 2 - 0.01, -0.525, wide + 0.02, 0.04, 0, 0.01);
          for (const x of [-wide / 2, 0]) house.box(lerpColor(clay, ink, 0.1), x - 0.03, -0.5, 0.06, 0.48, 0, 0.012);
          const hearth = (x: number, lit: boolean) => {
            const w = 0.24;
            house.box(lerpColor(clay, pale, 0.3), x - w, -0.37, w * 2, 0.35, 0.01);
            for (let k = 0; k < 7; k++) house.box(k % 2 ? clay : lerpColor(clay, pale, 0.14), x - w + 0.012 + k * 0.066, -0.36, 0.06, 0.08, 0.004, 0.007);
            house.box(lerpColor(tile, pale, 0.2), x - w - 0.04, -0.41, w * 2 + 0.08, 0.045, 0.01);
            house.form(soot, (c) => c.roundRect(x - 0.17, -0.27, 0.34, 0.25, [0.12, 0.12, 0, 0]), 0.012, line);
            if (lit) {
              halo(house, gold, x, -0.12, 0.3, 0.12);
              flames(house, [red, single ? lerpColor(ink, pale, 0.76) : near(look, 30, 0.66), lerpColor(gold, pale, 0.4)], x, -0.04, 0.11);
              house.line(boards, 0.04, [x - 0.11, -0.045], [x + 0.11, -0.04]);
            }
          };
          hearth(-0.55, true);
          hearth(0.5, false);

          const wear = (k: number, behind: string) => wearOf(look, crowdAt(row, col, k), behind, colors.map((color) => toned(look, color, single ? 0.42 : 0.46)));
          const suit = (k: number): Wear => {
            const own2 = wear(k, air);
            const child = wrap(k * 3 + serial, 4) === 0;
            return { ...own2, top: soot, low: lerpColor(soot, pale, 0.16), trim: gold, cloth: 2, legs: 'trousers', shoe: ink, sleeve: 0.95, hat: wrap(k + serial, 5) === 4 ? 'cap' : 'top', hatColor: soot, child, style: child && own2.style === 6 ? 0 : own2.style };
          };
          const scarf = (k: number): ((pen: Pen) => void) => {
            const tone = distinct(soot, [colors[wrap(serial + k, colors.length)], gold], 80);
            return (q) => q.blob(tone, [[-0.075, -0.03], [0, 0.0], [0.075, -0.03], [0.07, 0.03], [0.02, 0.05], [0.05, 0.16], [0, 0.15], [-0.03, 0.05], [-0.07, 0.03]]);
          };
          const shaft: Shaft = {
            pen: house,
            look,
            line,
            gold,
            metal,
            tall,
            soot,
            sweep: (p, k, pose, extra = {}, x = 0, y = 0, turn = 0, mirror = false) => {
              const [there] = rolls(crowdAt(row, col, k, 1), 1);
              if (there > sweeps) return false;
              p.at(x, y, tall, (q) => drawPerson(q, suit(k), pose, { chest: scarf(k), ...extra }), turn, mirror, 0.042);
              return true;
            },
          };
          plan.draw(shaft, flue, own);

          // Pots, smoke and who sits up there
          for (const [k, x] of stacks.entries()) {
            const pot = lerpColor(red, clay, 0.3);
            const guest = own[4 + k];
            if (guest < 0.34) shaft.sweep(house, 20 + k, { ...STANCES.sitUp, hands: [[-0.22, -0.68], [0.24, -0.66]], mood: 'laugh' }, { held: [null, broom(metal, soot, 0.3)] }, x, -1.74);
            for (const dx of flue > 0.3 ? [-0.09, 0.09] : [0]) {
              if (guest < 0.34 || (guest < 0.62 && dx > 0)) continue;
              house.poly(pot, [[x + dx - 0.06, -1.7], [x + dx - 0.045, -1.84], [x + dx + 0.045, -1.84], [x + dx + 0.06, -1.7]]);
              house.box(lerpColor(pot, pale, 0.24), x + dx - 0.06, -1.865, 0.12, 0.035, 0.01);
            }
            if (guest < 0.34) house.box(pot, x - 0.09, -1.75, 0.18, 0.07, 0.01);
            else if (guest < 0.62) house.at(x - 0.04, -1.7, 0.21, (p) => stork(p, look, pale, soot, red, boards), 0, guest < 0.48, 0.045);
            else house.form(lerpColor(sky, pale, 0.42), (c) => {
              for (const [dx, dy, r] of [[-0.09, -1.92, 0.03], [-0.05, -1.955, 0.042], [0.02, -1.985, 0.055], [0.11, -1.97, 0.05], [0.19, -1.985, 0.036]]) {
                c.moveTo(x + dx + r, dy);
                c.arc(x + dx, dy, r, 0, TAU);
              }
            }, 0);
          }

          // At home by the fire
          const home = (k: number, behind: string): Wear => ({ ...wear(k, behind), legs: k % 2 ? 'skirt' : 'trousers' });
          house.box(boards, -0.98, -0.16, 0.16, 0.14, 0.01);
          house.box(red, -1.0, -0.33, 0.045, 0.32, 0.015);
          house.at(-0.89, -0.155, 0.4, (p) => drawPerson(p, home(31, walls[0]), { ...STANCES.sit, hands: [[0.2, -0.24], [0.24, -0.2]], mood: own[6] < 0.5 ? 'smile' : 'shut' }, { held: [null, (q) => q.box(gold, -0.04, -0.1, 0.09, 0.09, [0, 0, 0.03, 0.03], 0.025)] }), 0, false, 0.035);
          if (own[7] < 0.6) house.at(-0.2, -0.02, 0.2, (p) => sittingBeast(p, own[7] < 0.3 ? 'cat' : 'mouse', 'sleep', -0.4), 0, true, 0.05);
          // The wrong kitchen
          house.at(0.6, -0.02, tall * 1.12, (p) => drawPerson(p, { ...suit(40), hat: 'top' }, CRAWL, { chest: scarf(1) }), 0, true, 0.042);
          house.at(0.13, -0.02, 0.4, (p) => drawPerson(p, { ...home(33, walls[1]), hat: own[10] < 0.5 ? 'baker' : 'scarf', hatColor: pale }, { ...STANCES.hold, mood: 'laugh' }, {
            held: [null, (q) => {
              q.ball(pale, 0.06, 0, 0.13, 0.025, 0, 0.02);
              q.box(red, -0.02, -0.1, 0.16, 0.09, 0.015, 0.02);
              q.flat(pale, -0.02, -0.065, 0.16, 0.025);
              q.ball(gold, 0.06, -0.125, 0.026, 0.026, 0, 0.015);
            }],
          }), 0, false, 0.035);
          house.box(lerpColor(boards, pale, 0.22), 0.82, -0.2, 0.22, 0.17, 0.01);
          for (const [k, x] of [0.86, 0.93, 1].entries()) house.box([gold, red, tile][k], x - 0.028, -0.26 - (k % 2) * 0.03, 0.05, 0.06 + (k % 2) * 0.03, 0.012, 0.009);
        });
      }
      // The pavement below, which is the top of the next picture
      pen.flat(lerpColor(ink, single ? pale : near(look, 220, 0.4), 0.3), -reach, base + 0.06, reach * 2, 0.045);
    }
    ctx.restore();
  },
};
