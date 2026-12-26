import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'netSize', label: 'Net Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crews', label: 'Crews', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'lagoon', label: 'Lagoon (boats, palms, glitter)', min: 0.15, max: 1, step: 0.05, defaultValue: 0.75 },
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

interface Kit {
  look: Look;
  line: string;
  wood: string;
  cane: string;
  gold: string;
  red: string;
  leafy: string;
  /** The threads of the nets */
  thread: string;
  water: string;
  /** What glows: sun, moon, fire */
  glow: string;
  cloths: readonly string[];
  fish: readonly string[];
}

// ── Nature ─────────

/** A palm with long leaves that hang over. (0, 0) is its foot. */
function palm(pen: Pen, x: number, y: number, size: number, lean: number, trunk: string, leaf: string, fruit: string) {
  pen.at(x, y, size, (p) => {
    const top: Dot = [lean * 0.42, -1];
    p.limb(trunk, [[0, 0.03], [lean * 0.06, -0.36], [lean * 0.22, -0.72], top], [0.045, 0.032, 0.026, 0.022]);
    if (p.pixel > 90) for (let k = 1; k < 9; k++) {
      const t = k / 9;
      const cx = lean * (0.42 * t ** 1.9);
      p.line(deep(p.look, trunk, 0.35), 0.01, [cx - 0.025, -t + 0.004], [cx + 0.025, -t - 0.008]);
    }
    for (const [a, long, drop] of [[-0.12, 0.5, 0.34], [Math.PI + 0.12, 0.5, 0.34], [-0.62, 0.5, 0.2], [Math.PI + 0.62, 0.5, 0.2], [0.3, 0.38, 0.34], [Math.PI - 0.3, 0.38, 0.34], [-1.2, 0.44, 0.08], [Math.PI + 1.2, 0.42, 0.08]]) {
      const tip: Dot = [top[0] + Math.cos(a) * long, top[1] + Math.sin(a) * long * 0.7 + drop];
      const bow: Dot = [top[0] + Math.cos(a) * long * 0.55, top[1] + Math.sin(a) * long * 0.9 - 0.1];
      // The lower side has notches, like cut paper
      p.form(leaf, (c) => {
        c.moveTo(...top);
        c.quadraticCurveTo(bow[0], bow[1] - 0.03, ...tip);
        for (let k = 5; k >= 1; k--) {
          const t = k / 6;
          const mid: Dot = [(1 - t) ** 2 * top[0] + 2 * t * (1 - t) * bow[0] + t * t * tip[0], (1 - t) ** 2 * top[1] + 2 * t * (1 - t) * bow[1] + t * t * tip[1]];
          const hang = 0.13 * Math.sin(t * Math.PI) + 0.03;
          c.lineTo(mid[0] + Math.sign(Math.cos(a)) * 0.035, mid[1] + hang);
          c.lineTo(mid[0] - Math.sign(Math.cos(a)) * 0.012, mid[1] + hang * 0.42);
        }
        c.closePath();
      });
    }
    for (const [dx, dy] of [[-0.05, 0.05], [0.05, 0.06], [0, 0.09]]) p.ball(fruit, top[0] + dx, top[1] + dy, 0.04);
  }, 0, false, 0.018);
}

function fish(pen: Pen, x: number, y: number, size: number, turn: number, color: string) {
  pen.at(x, y, size, (p) => {
    p.poly(color, [[-0.36, 0], [-0.68, -0.28], [-0.6, 0], [-0.68, 0.28]]);
    p.form(color, (c) => {
      c.moveTo(0.55, 0);
      c.quadraticCurveTo(0.1, -0.5, -0.42, 0);
      c.quadraticCurveTo(0.1, 0.5, 0.55, 0);
    });
    p.arc(p.look.pale, 0.05, 0.42, 0, 0.26, 2.4, 3.9);
    p.disc(p.look.ink, 0.33, -0.06, 0.05);
  }, turn, false, 0.07);
}

/** Sits on y = 0, looks to the right and up */
function cat(pen: Pen, kit: Kit, x: number, y: number, size: number, tone: string, mirror = false) {
  const { look } = kit;
  const mark = distinct(tone, [look.ink, look.pale], 60);
  pen.at(x, y, size, (p) => {
    p.limb(tone, [[-0.3, -0.06], [-0.6, -0.04], [-0.72, -0.28], [-0.6, -0.42]], [0.07, 0.065, 0.055, 0.045]);
    p.blob(tone, [[-0.38, -0.02], [-0.4, -0.3], [-0.16, -0.66], [0.1, -0.74], [0.22, -0.4], [0.24, -0.02]]);
    p.limb(tone, [[0.12, -0.5], [0.2, -0.04]], [0.07, 0.055]);
    if (p.pixel > 26) for (const k of [0, 1, 2]) p.limb(lerpColor(tone, mark, 0.34), [[-0.38 + k * 0.075, -0.32 - k * 0.13], [-0.2 + k * 0.05, -0.28 - k * 0.1]], [0.03, 0.008], 0);
    p.at(0.1, -0.88, 0.27, (h) => {
      h.poly(tone, [[-0.86, -0.3], [-0.74, -1.36], [-0.1, -0.86]]);
      h.poly(tone, [[0.14, -0.86], [0.7, -1.34], [0.9, -0.3]]);
      h.ball(tone, 0, 0, 1, 0.88);
      for (const s of [-0.1, 0.62]) h.disc(mark, s, -0.14, 0.12, 0.16);
      h.disc(kit.red, 0.32, 0.18, 0.12, 0.08);
      for (const s of [-1, 1]) h.arc(mark, 0.08, 0.32 + s * 0.13, 0.3, 0.13, 0.1, Math.PI - 0.1);
      for (const s of [0, 0.2]) h.line(mark, 0.05, [-0.4, 0.2 + s], [-0.9, 0.1 + s * 1.6]);
    }, -0.42, false, 0.14);
  }, 0, mirror, 0.038);
}

// ── The nets ─────────

const LONG = 1.78;
/** The far end of the beam. `lift` is 0 when the net lies in the water and 1 when it hangs high. */
const beamTip = (lift: number): Dot => {
  const lean = mix(0.98, 0.42, lift);
  return [Math.sin(lean) * LONG, -Math.cos(lean) * LONG];
};
/** The short arm at the back, where the stones and the ropes hang */
const beamTail = (lift: number): Dot => {
  const lean = mix(0.98, 0.42, lift) - 1.5;
  return [Math.sin(lean) * 1.02, -Math.cos(lean) * 1.02 - 0.12];
};

/** A place in the net: across (0 to 1) and from the front edge (0) to the back edge (1) */
function meshAt([tx, ty]: Dot, u: number, v: number, sag: number): Dot {
  const half = mix(1.0, 0.62, v);
  const y = ty + mix(0.72, 0.42, v);
  const [bu, bv] = [4 * u * (1 - u), 4 * v * (1 - v)];
  return [tx + mix(-half, half, u) + v * 0.06, y + bu * 0.07 + bv * 0.04 + bu ** 0.8 * bv ** 0.7 * sag];
}

function netPoles(pen: Pen, tip: Dot, kit: Kit, front: boolean) {
  for (const s of [-1, 1]) {
    const [cx, cy] = meshAt(tip, s < 0 ? 0 : 1, front ? 0 : 1, 0);
    // Like the fingers of an open hand
    const points: Dot[] = [[tip[0], tip[1] + 0.02], [mix(tip[0], cx, 0.42), tip[1] - 0.09], [mix(tip[0], cx, 0.82), mix(tip[1], cy, 0.32)], [cx, cy]];
    pen.limb(front ? kit.wood : deep(kit.look, kit.wood, 0.25), points, front ? [0.032, 0.026, 0.02, 0.014] : [0.026, 0.02, 0.016, 0.011]);
  }
}

function drawNet(pen: Pen, kit: Kit, tip: Dot, sag: number, inside: (pen: Pen, low: Dot) => void) {
  const { ctx, pixel } = pen;
  const { thread } = kit;
  netPoles(pen, tip, kit, false);
  const steps = 14;
  const edge = (from: Dot, to: Dot) => Array.from({ length: steps + 1 }, (_, i) => meshAt(tip, mix(from[0], to[0], i / steps), mix(from[1], to[1], i / steps), sag));
  const low = Array.from({ length: steps + 1 }, (_, i) => {
    const u = 1 - i / steps;
    return [0, 0.2, 0.35, 0.5, 0.65].map((v) => meshAt(tip, u, v, sag)).reduce((a, b) => (b[1] > a[1] ? b : a));
  });
  const bag = (c: Ctx) => {
    [...edge([0, 1], [1, 1]), ...edge([1, 1], [1, 0]), ...low, ...edge([0, 0], [0, 1])].forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
    c.closePath();
  };
  pen.form(withAlpha(thread, 0.17), bag, 0);
  inside(pen, meshAt(tip, 0.5, 0.5, sag));
  // Fewer threads where they would melt into grey
  const count = pixel > 130 ? 15 : pixel > 80 ? 11 : pixel > 48 ? 8 : 6;
  ctx.strokeStyle = thread;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [wide, first] of [[0.0085, 1], [0.013, 0]] as const) {
    ctx.lineWidth = Math.max(wide, 0.65 / pixel);
    ctx.beginPath();
    for (let i = 1; i < count; i++) if (i % 2 === first) for (const along of [0, 1]) {
      for (let k = 0; k <= steps; k++) {
        const [x, y] = along ? meshAt(tip, i / count, k / steps, sag) : meshAt(tip, k / steps, i / count, sag);
        if (k) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      }
    }
    ctx.stroke();
  }
  // The rope around the edge
  pen.stroke(thread, 0.024, (c) => {
    [...edge([0, 1], [1, 1]), ...edge([1, 1], [1, 0]), ...edge([1, 0], [0, 0]), ...edge([0, 0], [0, 1])].forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
    c.closePath();
  });
  netPoles(pen, tip, kit, true);
  pen.ball(kit.cane, tip[0], tip[1] + 0.01, 0.055, 0.045);
}

function stone(pen: Pen, x: number, y: number, r: number, color: string) {
  pen.blob(color, [[x - r, y + r * 0.1], [x - r * 0.6, y - r * 0.8], [x + r * 0.3, y - r * 0.95], [x + r, y - r * 0.2], [x + r * 0.7, y + r * 0.8], [x - r * 0.4, y + r * 0.9]]);
  pen.disc(light(pen.look, color, 0.35), x - r * 0.25, y - r * 0.4, r * 0.36, r * 0.2, -0.4);
}

/** A deck on posts with a lattice of canes */
function deck(pen: Pen, kit: Kit, from: number, to: number) {
  const { look, wood, cane } = kit;
  for (let x = from + 0.1; x < to; x += 0.29) {
    pen.box(deep(look, wood, 0.3), x + 0.1, 0.02, 0.035, 0.52, 0);
    pen.box(wood, x, 0.02, 0.05, 0.62, 0);
  }
  pen.line(deep(look, wood, 0.2), 0.026, [from + 0.05, 0.27], [to - 0.05, 0.16]);
  pen.line(deep(look, wood, 0.2), 0.026, [from + 0.05, 0.14], [to - 0.05, 0.3]);
  pen.box(cane, from, -0.03, to - from, 0.085, 0.025);
  for (let x = from + 0.09; x < to - 0.03; x += 0.12) pen.line(deep(look, cane, 0.4), 0.012, [x, -0.02], [x, 0.045]);
}

type Person = (pen: Pen, n: number, x: number, y: number, pose: Pose, change?: Partial<Wear>, extra?: Extras, size?: number, mirror?: boolean) => void;

const HAUL: Pose = { hip: [-0.04, -0.44], neck: [0.0, -0.76], hands: [[0.12, -0.92], [0.1, -1.08]], feet: [[-0.12, 0], [0.1, 0]], arms: [1, 1], mood: 'laugh', nod: -0.2 };
const LEAN: Pose = { hip: [-0.1, -0.4], neck: [-0.16, -0.71], hands: [[0.1, -0.84], [0.09, -0.98]], feet: [[-0.04, 0], [0.16, 0]], arms: [1, 1], mood: 'shut' };
const SEAT: Pose = { hip: [0, -0.06], neck: [-0.02, -0.38], hands: [[0.2, -0.24], [0.24, -0.3]], feet: [[0.24, -0.02], [0.16, 0]], legs: [-1, -1], mood: 'smile' };
const STAND: Pose = { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[-0.1, -0.48], [0.14, -0.5]], feet: [[-0.07, 0], [0.07, 0]], arms: [1, 1], mood: 'smile' };

interface NetOptions {
  lift: number;
  catch: 'fish' | 'moon' | 'few';
  /** What happens on the deck beside the hauling */
  act: number;
  there: (n: number) => boolean;
  person: Person;
  tones: readonly string[];
}

/** One lever net with its deck and its crew, about 3 wide and 2.2 high. The deck lies on y = 0. */
function leverNet(pen: Pen, kit: Kit, { lift, catch: haul, act, there, person, tones }: NetOptions) {
  const { look, line, wood, cane, gold, red, thread, glow, cloths } = kit;
  const tip = beamTip(lift);
  const tail = beamTail(lift);
  const sag = mix(0.3, 0.46, lift);
  deck(pen, kit, -1.46, 0.42);
  // Ropes from the far end over the tail, and the tail itself
  pen.line(line, 0.018, [tip[0], tip[1]], [tail[0], tail[1]]);
  pen.line(line, 0.018, [tail[0], tail[1]], [-1.3, 0]);
  for (const s of [-1, 1]) pen.limb(deep(look, wood, 0.12), [[s * 0.07, 0], tail], [0.032, 0.022]);
  const rock = lerpColor(lerpColor(look.ink, look.pale, 0.55), wood, 0.25);
  for (const [i, t] of [0.06, 0.24, 0.42, 0.6].entries()) {
    const [x, y] = between(tail, [0, -0.1], t);
    const long = Math.min(-y - 0.09, 0.34 + ((i * 7) % 4) * 0.09);
    pen.line(line, 0.012, [x, y], [x, y + long]);
    stone(pen, x, y + long, 0.085 - i * 0.007, i % 2 ? rock : light(look, rock, 0.2));
  }
  // The crew at the ropes
  const pulled: Dot = [tail[0] + 0.02, tail[1]];
  const places: [number, Pose][] = [[-0.72, HAUL], [-0.98, LEAN], [-1.24, HAUL]];
  for (const [n, [x, pose]] of places.entries()) {
    const size = 0.56;
    const [hx, hy] = [x + pose.hands[1][0] * size, pose.hands[1][1] * size];
    pen.line(line, 0.016, pulled, [hx, hy], [hx - 0.03, hy + 0.22], [hx - 0.09, -0.02]);
    if (there(n)) person(pen, n, x, -0.02, pose, {}, {}, size);
  }
  // The great beam: two poles with rungs
  for (const s of [-1, 1]) pen.limb(wood, [[s * 0.1, 0], [tip[0] * 0.5 + s * 0.055, tip[1] * 0.5], tip], [0.045, 0.036, 0.026]);
  for (let k = 1; k < 9; k++) {
    const [x, y] = [tip[0] * k * 0.1, tip[1] * k * 0.1];
    pen.line(line, 0.032, [x - 0.1 + k * 0.007, y - 0.01], [x + 0.1 - k * 0.007, y + 0.01]);
    pen.line(cane, 0.018, [x - 0.095 + k * 0.007, y - 0.01], [x + 0.095 - k * 0.007, y + 0.01]);
  }
  drawNet(pen, kit, tip, sag, (p, [lx, ly]) => {
    if (haul === 'moon') {
      for (const [r, a] of [[0.42, 0.16], [0.34, 0.26]] as const) p.disc(withAlpha(glow, a), lx, ly - 0.2, r);
      p.ball(glow, lx, ly - 0.2, 0.25, undefined, 0, 0.014);
      for (const [dx, dy, r] of [[-0.09, -0.08, 0.05], [0.1, 0.03, 0.065], [-0.05, 0.11, 0.035], [0.05, -0.14, 0.026]]) p.disc(lerpColor(glow, wood, 0.24), lx + dx, ly - 0.2 + dy, r, r * 0.9);
      fish(p, lx + 0.42, ly - 0.16, 0.2, -0.5, kit.fish[0]);
      return;
    }
    const all: [number, number, number, number][] = [[-0.26, -0.1, 0.3, 0.25], [0.24, -0.09, 0.28, 2.85], [-0.02, -0.2, 0.27, -0.3], [0.44, -0.24, 0.2, 0.5], [-0.48, -0.26, 0.2, 3.5], [-0.1, -0.56, 0.22, -1.1], [0.24, -0.7, 0.18, -1.9]];
    all.slice(0, haul === 'few' ? 2 : 7).forEach(([dx, dy, size, turn], i) => fish(p, lx + dx, ly + dy, size, turn, kit.fish[i % kit.fish.length]));
  });
  if (lift > 0.35) for (const [k, u] of [0.22, 0.36, 0.5, 0.64, 0.8].entries()) {
    const [x, y] = meshAt(tip, u, 0.4, sag);
    for (const d of [0, 1]) pen.line(thread, 0.013, [x, y + 0.07 + d * 0.13 + (k % 2) * 0.05], [x, y + 0.12 + d * 0.13 + (k % 2) * 0.05]);
  }
  // Somebody walks up the beam, so that it tips
  if (there(3)) {
    const t = 0.36;
    person(pen, 3, tip[0] * t - 0.02, tip[1] * t - 0.02, { hip: [0.02, -0.45], neck: [0.05, -0.77], hands: [[-0.26, -0.72], [0.32, -0.8]], feet: [[-0.1, 0.07], [0.09, -0.1]], arms: [-1, 1], mood: 'open' }, { hat: 'none', legs: 'shorts' }, {}, 0.52);
  }
  // At the front end of the deck
  if (act === 0 && there(4)) {
    // Supper
    person(pen, 4, -0.14, -0.03, { ...SEAT, hands: [[0.16, -0.22], [0.29, -0.4]] }, { hat: 'scarf', legs: 'skirt' }, { held: [null, (hand) => hand.line(cane, 0.026, [-0.03, -0.1], [0.05, 0.2])] }, 0.6);
    pen.poly(red, [[0.07, -0.03], [0.09, -0.12], [0.13, -0.07], [0.17, -0.15], [0.21, -0.07], [0.25, -0.12], [0.27, -0.03]]);
    pen.poly(gold, [[0.12, -0.03], [0.17, -0.1], [0.22, -0.03]], 0);
    pen.form(deep(look, rock, 0.6), (c) => {
      c.moveTo(0.03, -0.28);
      c.bezierCurveTo(0.02, -0.08, 0.32, -0.08, 0.31, -0.28);
      c.closePath();
    });
    pen.curve(look.pale, 0.02, [[0.14, -0.34], [0.1, -0.42], [0.17, -0.5], [0.13, -0.6]]);
    pen.curve(look.pale, 0.02, [[0.22, -0.34], [0.26, -0.44], [0.2, -0.53]]);
  } else if (act === 1) {
    // Exactly where the fish will land
    cat(pen, kit, 0.3, -0.03, 0.3, tones[0]);
    cat(pen, kit, 0.04, -0.03, 0.26, tones[1]);
    cat(pen, kit, -0.18, -0.03, 0.2, tones[2]);
  } else if (act === 2) {
    // The basket of the day, and one guest
    pen.form(cane, (c) => {
      c.moveTo(-0.2, -0.22);
      c.quadraticCurveTo(-0.16, -0.03, -0.08, -0.03);
      c.lineTo(0.12, -0.03);
      c.quadraticCurveTo(0.2, -0.03, 0.24, -0.22);
      c.closePath();
    });
    for (const [k, [dx, a]] of ([[-0.12, -1.9], [-0.01, -1.4], [0.09, -1.7], [0.18, -1.1]] as const).entries()) fish(pen, dx, -0.26, 0.16, a, kit.fish[k % kit.fish.length]);
    pen.limb(light(look, cane, 0.3), [[-0.22, -0.21], [0.02, -0.18], [0.25, -0.21]], [0.018, 0.018, 0.018]);
    cat(pen, kit, 0.36, -0.03, 0.26, tones[1], true);
  } else if (there(4)) {
    // Looks for the net
    person(pen, 4, 0.18, -0.03, { ...STAND, hands: [[-0.08, -0.46], [0.13, -0.9]], mood: 'laugh' }, { hat: 'straw', legs: 'skirt' }, {}, 0.56);
    cat(pen, kit, 0.37, -0.03, 0.2, tones[2]);
  }
  // Lamp and washing
  pen.line(line, 0.02, [-1.38, 0], [-1.38, -0.8]);
  pen.disc(withAlpha(glow, 0.28), -1.38, -0.86, 0.15);
  pen.box(glow, -1.43, -0.92, 0.1, 0.13, 0.03);
  pen.poly(cloths[0], [[-1.47, -0.92], [-1.38, -1.0], [-1.29, -0.92]]);
}

/** A slim boat with high ends. It lies on y = 0. */
function boat(pen: Pen, kit: Kit, x: number, y: number, size: number, tone: string, sail: string | null, mirror: boolean, crew: (pen: Pen) => void) {
  const { look, line, wood } = kit;
  pen.at(x, y, size, (p) => {
    if (sail) {
      p.limb(wood, [[0.1, -0.1], [0.12, -1.24]], [0.024, 0.016]);
      p.form(sail, (c) => {
        c.moveTo(0.14, -1.22);
        c.quadraticCurveTo(0.86, -0.8, 0.8, -0.26);
        c.quadraticCurveTo(0.4, -0.2, 0.14, -0.28);
        c.closePath();
      });
      for (const k of [0.36, 0.62]) p.curve(deep(look, sail, 0.28), 0.018, [[0.14, -1.22 + k * 1.1], [0.42, -1.2 + k * 1.16], [0.5 + k * 0.42, -1.1 + k * 1.14]]);
    }
    crew(p);
    p.form(tone, (c) => {
      c.moveTo(-1.02, -0.42);
      c.bezierCurveTo(-0.7, -0.12, 0.7, -0.12, 1.04, -0.46);
      c.bezierCurveTo(0.92, 0.0, 0.6, 0.1, 0, 0.1);
      c.bezierCurveTo(-0.6, 0.1, -0.9, 0.0, -1.02, -0.42);
    });
    p.curve(distinct(tone, [look.pale, kit.gold], 80), 0.035, [[-0.94, -0.26], [-0.5, -0.07], [0.5, -0.07], [0.95, -0.3]]);
    for (const [k, w] of [[0, 1.0], [1, 0.72], [2, 0.4]] as const) p.line(lerpColor(kit.water, look.pale, 0.4), 0.03, [-w, 0.15 + k * 0.09], [w * 0.9, 0.15 + k * 0.09]);

  }, 0, mirror, 0.026);
}

// scheme-mode: semantic — evening colours of the palette in flat steps for the sky, its blue for the lagoon
export const leverNetLagoon: PatternGenerator = {
  name: 'lever-net-lagoon',
  displayName: 'Lever Net Lagoon',
  description:
    'Huge fishing nets on wooden arms hang over an evening lagoon like open hands. Crews pull ropes with stones, walk along the beam and cook on the deck, cats wait for the fish, and one net has caught the moon in the water.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const netSize = getParam(options, paramDefs, 'netSize');
    const crews = getParam(options, paramDefs, 'crews');
    const lagoon = getParam(options, paramDefs, 'lagoon');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.32, 64);
    const [slideX, slideY, firstAct, firstSky, moonAt, firstLift] = rolls(forkRand(rand), 6);
    const netAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const lifeAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const reach = halfX + 0.2;

    const colors = look.brights;
    const blue = single ? colors[0] : near(look, 205, 0.4);
    const gold = single ? toned(look, colors[0], 0.8) : near(look, 44, 0.74);
    const red = single ? toned(look, colors[0], 0.42) : near(look, 8, 0.5);
    const water = toned(look, single ? colors[0] : lerpColor(blue, near(look, 180, 0.4), 0.25), night ? 0.2 : 0.24);
    const kit: Kit = {
      look,
      line: lerpColor(ink, colors[0], 0.05),
      wood: single ? toned(look, colors[0], 0.16) : toned(look, lerpColor(near(look, 24, 0.3), ink, 0.2), night ? 0.46 : 0.2),
      cane: near(look, 38, night ? 0.56 : 0.58),
      gold,
      red,
      leafy: single ? toned(look, colors[0], 0.2) : near(look, 140, night ? 0.32 : 0.26),
      thread: lerpColor(pale, gold, 0.1),
      water,
      glow: lerpColor(gold, pale, 0.55),
      cloths: colors.map((color, i) => toned(look, color, single ? [0.86, 0.36, 0.66][i % 3] : [0.6, 0.5, 0.68][i % 3])),
      fish: single ? [pale, toned(look, colors[0], 0.6)] : [near(look, 350, 0.62), gold, near(look, 195, 0.66), lerpColor(pale, blue, 0.2)],
    };
    const S = netSize;
    const down = 1.24 + 1.28 * S;
    const [offX, offY] = [slideX * 40, 1.02 + (slideY - 0.5) * 0.5];
    const cellsOf = (across: number, shift: number) => {
      const from = Math.floor((-halfX - shift) / across) - 1;
      return Array.from({ length: Math.ceil((2 * halfX) / across) + 3 }, (_, i) => ({ i: from + i - Math.floor(offX / across), x: shift + (from + i) * across }));
    };
    // Evening skies, from the horizon up
    const hues = ([[44, 12, 330], [24, 345, 280], [48, 28, 200], [350, 300, 250]] as const).map((list) => list.map((hue) => (single ? colors[0] : nearestHue(colors, hue))));

    for (let band = Math.floor((-halfY - offY) / down); band <= Math.ceil((halfY - offY) / down) + 1; band++) {
      const ground = offY + band * down;
      const top = ground + 0.62 - down;
      const horizon = ground - 0.78;
      if (top - 0.2 > halfY || ground + 0.8 < -halfY) continue;
      const own = rolls(netAt(9, band), 8);
      const [low, mid, high] = hues[wrap(band + Math.floor(firstSky * 4), 4)];
      const shades = [0, 0.2, 0.4, 0.62, 0.82, 1].map((t) => {
        const color = t < 0.5 ? lerpColor(low, mid, t * 2) : lerpColor(mid, high, t * 2 - 1);
        return night ? toned(look, lerpColor(bg, color, 0.7), mix(0.42, 0.13, t)) : toned(look, color, single ? mix(0.86, 0.5, t) : mix(0.8, 0.5, t));
      });
      // Sky in flat steps, each with a slow wave
      const tall = horizon - top;
      for (let k = shades.length - 1; k >= 0; k--) {
        const y0 = k === shades.length - 1 ? top - 0.1 : horizon - tall * [0.17, 0.34, 0.52, 0.7, 0.87][k];
        pen.form(shades[k], (c) => {
          c.moveTo(-reach, horizon + 0.05);
          c.lineTo(-reach, y0);
          if (k < shades.length - 1) for (let x = -reach; x <= reach; x += 0.25) c.lineTo(x, y0 + Math.sin((x + offX) * (1.1 + k * 0.23) + k * 2) * 0.035);
          else c.lineTo(reach, y0);
          c.lineTo(reach, horizon + 0.05);
          c.closePath();
        }, 0);
      }
      const sunStep = 6.4;
      const suns = cellsOf(sunStep, own[0] * sunStep - (offX % sunStep)).map(({ x }) => x);
      const sunColor = night ? lerpColor(gold, pale, 0.2) : lerpColor(gold, pale, 0.5);
      for (const x of suns) {
        for (const [r, a] of [[0.78, 0.16], [0.62, 0.22], [0.48, 0.3]] as const) pen.disc(withAlpha(sunColor, a), x, horizon - 0.12, r);
        pen.disc(sunColor, x, horizon - 0.12, 0.34);
      }
      // Birds go home
      for (const { i, x } of cellsOf(2.7, own[1] * 2.7 - (offX % 2.7))) {
        const life = rolls(lifeAt(1, band, i), 3);
        if (life[0] < lagoon * 0.8) for (let k = 0; k < 5; k++) {
          const [bx, by] = [x + (k - 2) * 0.17, top + 0.24 + life[1] * 0.3 + Math.abs(k - 2) * 0.075];
          pen.curve(kit.line, 0.016, [[bx - 0.06, by + 0.02], [bx - 0.03, by - 0.015], [bx, by + 0.015], [bx + 0.03, by - 0.015], [bx + 0.06, by + 0.02]]);
        }
      }
      // The far shore with palms
      const shore = night ? toned(look, lerpColor(kit.leafy, high, 0.4), 0.2) : toned(look, lerpColor(kit.leafy, mid, 0.35), 0.34);
      for (const { i, x } of cellsOf(0.42, -(offX % 0.42))) {
        const life = rolls(lifeAt(2, band, i), 4);
        if (life[0] < 0.25 + lagoon * 0.6) palm(pen, x + life[1] * 0.3, horizon + 0.02, 0.3 + life[2] * 0.26, life[3] < 0.5 ? -0.7 : 0.7, shore, shore, shore);
      }
      pen.form(shore, (c) => {
        c.moveTo(-reach, horizon + 0.05);
        for (let x = -reach; x <= reach + 0.2; x += 0.2) c.lineTo(x, horizon - 0.05 - 0.045 * Math.sin((x + offX) * 1.3) - 0.025 * Math.sin((x + offX) * 3.1));
        c.lineTo(reach + 0.2, horizon + 0.05);
        c.closePath();
      }, 0);
      // The lagoon: long flat glints, thickest below the sun
      pen.flat(water, -reach, horizon, reach * 2, ground + 0.9 - horizon);
      const rows = 15;
      for (let j = 0; j < rows; j++) {
        const t = j / (rows - 1);
        const y = horizon + 0.03 + t ** 1.35 * 1.5;
        const wide = mix(0.16, 0.62, t);
        const step = mix(0.5, 1.25, t);
        ctx.fillStyle = j % 3 === 0 ? lerpColor(water, shades[2], night ? 0.5 : 0.55) : j % 3 === 1 ? lerpColor(water, shades[0], night ? 0.34 : 0.4) : lerpColor(water, pale, 0.2);
        ctx.beginPath();
        for (const { i, x } of cellsOf(step, -(offX % step) + own[2 + (j % 3)] * step)) {
          const [roll, dx, long] = rolls(lifeAt(3, band, j, i), 3);
          if (roll > 0.25 + lagoon * 0.7) continue;
          const [w, h, cx] = [wide * (0.5 + long * 0.7), 0.012 + t * 0.02, x + dx * step];
          ctx.moveTo(cx - w, y);
          ctx.quadraticCurveTo(cx, y - h * 2, cx + w, y);
          ctx.quadraticCurveTo(cx, y + h * 2, cx - w, y);
        }
        ctx.fill();
        ctx.fillStyle = sunColor;
        ctx.beginPath();
        for (const x of suns) {
          const [a, b] = rolls(lifeAt(4, band, j, Math.round(x * 100)), 2);
          const w = 0.34 * (0.55 + a * 0.7) * mix(1, 0.7, t);
          ctx.roundRect(x - w + (b - 0.5) * 0.2, y - 0.012 - t * 0.012, w * 2, 0.026 + t * 0.026, 0.02);
        }
        ctx.fill();
      }

      const dressed = (depth: number, i: number, n: number, behind: string): Wear => {
        const wear = wearOf(look, wearAt(depth, band, i, n), behind, kit.cloths);
        return { ...wear, hat: (['turban', 'none', 'band', 'cap', 'none'] as const)[wrap(i * 2 + n, 5)], legs: (['shorts', 'trousers', 'shorts'] as const)[wrap(i + n, 3)], cloth: wrap(i + n * 2, 5) };
      };
      const rank = (depth: number, across: number, size: number, y: number, chance: number) => {
        for (const { i, x } of cellsOf(across, -(offX % across) + own[5 + depth] * across)) {
          const roll = rolls(netAt(depth, band, i), 12);
          const cx = x + (roll[0] - 0.5) * across * 0.16;
          if (Math.abs(cx) > halfX + 2.6 * size) continue;
          const serial = wrap(i + band * 2 + depth, 12);
          const mirror = wrap(i + depth + (roll[1] < 0.25 ? 1 : 0), 2) === 1;
          const moon = wrap(i + band + Math.floor(moonAt * 12), depth ? 3 : 4) === 0;
          const person: Person = (p, n, px, py, pose, change = {}, extra = {}, scale = 0.56, flip = false) =>
            p.at(px, py, scale, (q) => drawPerson(q, { ...dressed(depth, i, n, shades[2]), ...change }, pose, extra), 0, flip, 0.026);
          pen.at(cx, y, size, (p) => leverNet(p, kit, {
            lift: moon ? 0.62 : [0.1, 0.92, 0.5, 0.72, 0.3][wrap(i * 2 + depth + Math.floor(firstLift * 5), 5)] + (roll[2] - 0.5) * 0.14,
            catch: moon ? 'moon' : roll[3] < 0.3 ? 'few' : 'fish',
            act: wrap(serial + Math.floor(firstAct * 4), 4),
            there: (n) => roll[4 + n] < crews * chance,
            person,
            tones: [distinct(water, [kit.cane, pale], 60), pale, single ? toned(look, colors[0], 0.6) : near(look, 24, 0.5)],
          }), 0, mirror);
        }
      };
      rank(0, 2.6 * S, 0.7 * S, ground - 0.4, 1);
      // Boats between the nets
      for (const { i, x } of cellsOf(2.3, -(offX % 2.3) + own[7] * 2.3)) {
        const life = rolls(lifeAt(5, band, i), 6);
        if (life[0] > lagoon) continue;
        const tone = kit.cloths[wrap(i, kit.cloths.length)];
        const sail = life[1] < 0.4 ? distinct(tone, [kit.cloths[wrap(i + 1, kit.cloths.length)], pale], 80) : null;
        boat(pen, kit, x + life[2] * 1.2, ground - 0.02 + life[3] * 0.16, 0.42, tone, sail, life[4] < 0.5, (p) => {
          if (life[5] < 0.35 + crews * 0.65) p.at(-0.34, -0.06, 0.94, (q) => drawPerson(q, dressed(5, i, 0, water), { ...SEAT, hip: [0, -0.12], neck: [0.06, -0.44], hands: [[0.2, -0.32], [0.3, -0.4]], mood: 'smile' }, { held: [null, (hand) => hand.limb(kit.cane, [[0.1, -0.24], [-0.16, 0.44]], [0.014, 0.022])] }), 0, false, 0.026);
          if (sail === null) p.at(0.5, -0.12, 0.42, (q) => cat(q, kit, 0, 0, 1, pale));
        });
      }
      rank(1, 3.2 * S, 1.12 * S, ground + 0.14, 1);

      // Water plants close to the viewer divide one evening from the next
      const edge = ground + 0.62;
      const plant = night ? toned(look, kit.leafy, 0.16) : toned(look, kit.leafy, 0.14);
      const bloom = single ? toned(look, colors[0], 0.7) : near(look, 285, 0.62);
      for (const { i, x } of cellsOf(0.36, -(offX % 0.36))) {
        const life = rolls(lifeAt(6, band, i), 5);
        for (const a of [-2.5, -2.0, -1.57, -1.1, -0.6]) {
          const long = 0.2 + life[Math.floor((a + 2.6) * 2)] * 0.14;
          const [tx, ty] = polar(long, a, x, edge + 0.02);
          pen.form(a === -2.0 || a === -1.1 ? light(look, plant, 0.18) : plant, (c) => {
            c.moveTo(x, edge + 0.05);
            c.quadraticCurveTo(mix(x, tx, 0.5) - Math.sin(a) * -0.07, mix(edge, ty, 0.5) - 0.02, tx, ty);
            c.quadraticCurveTo(mix(x, tx, 0.5) + Math.sin(a) * -0.07, mix(edge, ty, 0.5) + 0.02, x, edge + 0.05);
          }, 0.01);
        }
        if (life[4] < 0.55) for (let k = 0; k < 5; k++) pen.ball(k % 2 ? bloom : light(look, bloom, 0.3), x + 0.1 + (k % 2 ? 0.03 : -0.03), edge - 0.12 - k * 0.045, 0.042, 0.034, 0, 0.008);
      }
      pen.flat(plant, -reach, edge, reach * 2, 0.06);
    }
    ctx.restore();
  },
};
