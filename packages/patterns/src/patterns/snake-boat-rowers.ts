import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boatLength', label: 'Boat Length', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crews', label: 'Crews (few boats to many)', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'waterBands', label: 'Water Bands', min: 2, max: 7, step: 1, defaultValue: 4 },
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
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -1.02], [0.2, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.3, -0.88]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  pull: { hip: [-0.14, -0.4], neck: [-0.22, -0.7], hands: [[0.08, -0.58], [0.1, -0.54]], feet: [[0.02, 0], [0.14, 0]], mood: 'puff' },
  dance: { hip: [0.02, -0.46], neck: [-0.03, -0.77], hands: [[-0.28, -0.9], [0.26, -0.96]], feet: [[-0.02, 0], [0.28, -0.14]], arms: [1, -1], legs: [1, -1], face: 0, mood: 'laugh' },
} satisfies Record<string, Pose>;

/** The same clothes on a child: no beard and no grey hair */
const young = (look: Look, wear: Wear): Wear => ({ ...wear, child: true, style: wear.style === 6 ? 7 : wear.style, hair: look.hairs.includes(wear.hair) ? wear.hair : distinct(wear.skin, look.hairs, 60), build: Math.min(wear.build, 1.1) });

/** Puts a person on the ground at a place, `size` units tall */
const actor = (pen: Pen, wear: Wear, pose: Pose, x: number, y: number, size: number, mirror = false, extra?: Extras, turn = 0) => pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), turn, mirror, 0.024);

/** Rolls through a list so that neighbours differ */
const cycle = <T,>(list: readonly T[], serial: number, first: number): T => list[wrap(serial + Math.floor(first * list.length), list.length)];

// ── Boats ─────────

interface Crew {
  hull: string;
  trim: string;
  shirt: string;
  turban: string;
  paddle: string;
  parasol: string;
}

interface Rower {
  skin: string;
  hair: string;
  moustache: boolean;
}

/** The hull lies on y = 0 and runs from 0 to `long`. The stern curls up at the left. */
function boat(pen: Pen, { hull, trim }: Crew, long: number, gold: string) {
  const dark = deep(pen.look, hull, 0.4);
  // The high stern
  pen.limb(hull, [[0.34, 0.06], [0.06, -0.12], [-0.12, -0.42], [-0.14, -0.74], [0.0, -0.96], [0.16, -0.9], [0.17, -0.76], [0.08, -0.74]], [0.12, 0.11, 0.085, 0.07, 0.056, 0.05, 0.04, 0.028]);
  pen.form(hull, (c) => {
    c.moveTo(0.12, -0.05);
    c.lineTo(long - 0.5, -0.04);
    c.quadraticCurveTo(long - 0.1, -0.06, long + 0.18, -0.2);
    c.quadraticCurveTo(long, 0.12, long - 0.5, 0.17);
    c.lineTo(0.5, 0.17);
    c.quadraticCurveTo(0.2, 0.15, 0.04, -0.02);
    c.closePath();
  });
  pen.form(trim, (c) => {
    c.moveTo(0.16, -0.02);
    c.lineTo(long - 0.48, -0.012);
    c.quadraticCurveTo(long - 0.12, -0.03, long + 0.12, -0.15);
    c.quadraticCurveTo(long - 0.1, 0.03, long - 0.48, 0.035);
    c.lineTo(0.3, 0.035);
    c.closePath();
  }, 0);
  pen.line(dark, 0.014, [0.4, 0.1], [long - 0.5, 0.1]);
  // Brass studs climb the stern, and a tassel hangs from the curl
  for (const [x, y, r] of [[0.02, -0.16, 0.042], [-0.085, -0.34, 0.038], [-0.13, -0.53, 0.034], [-0.115, -0.71, 0.03], [-0.03, -0.87, 0.026]]) pen.ball(gold, x, y, r, r, 0, 0.008);
  pen.limb(trim, [[0.09, -0.74], [0.11, -0.62], [0.09, -0.52]], [0.018, 0.034, 0.05]);
  pen.ball(gold, 0.09, -0.72, 0.034);
}

function parasol(pen: Pen, color: string, trim: string, pole: string) {
  pen.line(pole, 0.024, [0, 0], [0, -0.92]);
  const dome = (c: Ctx) => {
    c.moveTo(-0.3, -0.7);
    c.bezierCurveTo(-0.24, -1.02, 0.24, -1.02, 0.3, -0.7);
    c.closePath();
  };
  pen.form(color, dome);
  pen.clip(dome, () => {
    for (const x of [-0.18, 0.06]) pen.facet(trim, [0, -0.98], [x, -0.68], [x + 0.12, -0.68]);
  });
  for (let i = 0; i < 6; i++) pen.disc(i % 2 ? trim : color, -0.25 + i * 0.1, -0.685, 0.05, 0.045);
  pen.ball(trim, 0, -0.95, 0.035);
}

/** One who sits in the boat and looks to the right. `swing` runs from -1 (reaching out) to 1 (pulled through). */
function rower(pen: Pen, { shirt, turban, paddle }: Crew, { skin, hair, moustache }: Rower, swing: number, empty: boolean) {
  const { look } = pen;
  const lean = -0.03 + swing * -0.06;
  const neck: Dot = [0.03 + lean * -0.9, -0.33];
  const shoulder: Dot = [neck[0] - 0.005, -0.28];
  const [top, low]: [Dot, Dot] = empty ? [[neck[0] - 0.08, -0.62], [neck[0] + 0.16, -0.6]] : [[neck[0] + 0.12 - swing * 0.03, -0.36], [neck[0] + 0.13 - swing * 0.1, -0.13]];
  if (empty) {
    pen.limb(deep(look, skin, 0.14), [shoulder, elbow(shoulder, top, 0.15, 0.15, 1), top], [0.032, 0.028, 0.024]);
  }
  pen.limb(shirt, [[-0.02, -0.02], between([-0.02, -0.02], neck, 0.6), [neck[0], neck[1] + 0.045]], [0.092, 0.094, 0.07]);
  if (!empty) {
    // The paddle dips in on the near side
    const [dx, dy] = [low[0] - top[0], low[1] - top[1]];
    const far = Math.hypot(dx, dy);
    const [ux, uy] = [dx / far, dy / far];
    pen.line(deep(look, paddle, 0.35), 0.03, top, [top[0] + ux * 0.34, top[1] + uy * 0.34]);
  }
  const upper = elbow(shoulder, low, 0.14, 0.14, empty ? -1 : 1);
  pen.limb(skin, [shoulder, upper, low], [0.034, 0.03, 0.024]);
  pen.limb(shirt, [shoulder, between(shoulder, upper, 0.75)], [0.044, 0.042]);
  if (!empty) pen.limb(skin, [[shoulder[0] + 0.03, shoulder[1]], top], [0.028, 0.024]);
  // Head
  const [x, y] = [neck[0] + 0.02, neck[1] - 0.075];
  pen.ball(hair, x - 0.02, y, 0.088, 0.09);
  pen.ball(skin, x + 0.012, y + 0.008, 0.078, 0.084);
  pen.limb(turban, [[x - 0.075, y - 0.03], [x, y - 0.062], [x + 0.072, y - 0.046]], [0.036, 0.044, 0.032]);
  if (pen.pixel > 90) pen.limb(turban, [[x - 0.09, y - 0.02], [x - 0.13, y + 0.06]], [0.022, 0.03]);
  const dark = distinct(skin, [look.ink, look.pale], 70);
  pen.disc(dark, x + 0.05, y + 0.01, 0.011, 0.014);
  if (empty) pen.disc(dark, x + 0.045, y + 0.055, 0.018, 0.022);
  else if (moustache) pen.limb(hair, [[x + 0.02, y + 0.052], [x + 0.055, y + 0.036], [x + 0.085, y + 0.05]], [0.008, 0.014, 0.006], 0);
  else pen.arc(dark, 0.012, x + 0.05, y + 0.034, 0.024, 0.3, 2.6);
}

/** Stands on (0, 0) and looks to the right */
function heron(pen: Pen, body: string, wing: string, beak: string) {
  const { look } = pen;
  for (const x of [-0.03, 0.03]) pen.line(deep(look, beak, 0.3), 0.018, [x, 0], [x - 0.01, -0.24]);
  pen.blob(wing, [[0.08, -0.38], [-0.04, -0.4], [-0.28, -0.2], [-0.1, -0.2], [0.07, -0.24]]);
  pen.limb(body, [[0.02, -0.3], [0.14, -0.42], [0.04, -0.54], [0.06, -0.68]], [0.062, 0.04, 0.028, 0.026]);
  pen.blob(wing, [[0.07, -0.36], [-0.06, -0.38], [-0.24, -0.22], [-0.04, -0.23]]);
  pen.poly(beak, [[0.08, -0.72], [0.34, -0.67], [0.08, -0.65]]);
  pen.ball(body, 0.06, -0.69, 0.045);
  pen.limb(look.ink, [[0.06, -0.72], [-0.05, -0.71], [-0.12, -0.66]], [0.012, 0.012, 0.004], 0);
  pen.disc(look.ink, 0.075, -0.695, 0.01);
}

function frog(pen: Pen, green: string) {
  const { look } = pen;
  for (const s of [-1, 1]) pen.limb(green, [[s * 0.5, -0.3], [s * 0.95, -0.42], [s * 0.72, 0]], [0.2, 0.17, 0.1]);
  pen.ball(green, 0, -0.42, 0.62, 0.44);
  for (const s of [-1, 1]) {
    pen.ball(green, s * 0.36, -0.82, 0.2);
    pen.disc(look.ink, s * 0.36, -0.84, 0.09);
  }
  pen.arc(look.ink, 0.07, 0, -0.62, 0.34, 0.25 * Math.PI, 0.75 * Math.PI);
}

function note(pen: Pen, color: string) {
  pen.ball(color, 0, 0, 0.3, 0.22, -0.3, 0);
  pen.line(color, 0.09, [0.26, -0.04], [0.26, -0.95]);
  pen.curve(color, 0.12, [[0.26, -0.92], [0.42, -0.7], [0.6, -0.62]]);
}

/** Leans to the right. One and a half units high. */
function palm(pen: Pen, trunk: string, leaf: string, nut: string) {
  const { look } = pen;
  const stemLine: Dot[] = [[0, 0], [0.04, -0.4], [0.12, -0.8], [0.3, -1.12]];
  pen.limb(trunk, stemLine, [0.075, 0.055, 0.046, 0.04]);
  for (let i = 1; i < 7; i++) {
    const [x, y] = [mix(0, 0.24, (i / 7) ** 1.7), -i * 0.155];
    pen.line(deep(look, trunk, 0.4), 0.014, [x - 0.045, y], [x + 0.05, y - 0.02]);
  }
  const top: Dot = [0.3, -1.12];
  for (const [i, a] of [-2.9, -0.2, -2.35, -0.75, -1.85, -1.25, 2.95, 0.35].entries()) {
    const tone = i % 2 ? leaf : deep(look, leaf, 0.22);
    const long = i > 5 ? 0.42 : 0.6;
    const tip: Dot = [top[0] + Math.cos(a) * long, top[1] + Math.sin(a) * long * 0.72 + 0.17];
    const crest: Dot = [top[0] + Math.cos(a) * long * 0.55, top[1] + Math.sin(a) * long * 0.8 - 0.06];
    pen.form(tone, (c) => {
      c.moveTo(...top);
      c.quadraticCurveTo(crest[0], crest[1] - 0.05, ...tip);
      c.quadraticCurveTo(crest[0] - 0.02, crest[1] + 0.2, ...top);
    });
    pen.stroke(light(look, tone, 0.3), 0.012, (c) => {
      c.moveTo(...top);
      c.quadraticCurveTo(crest[0], crest[1] + 0.05, ...between(crest, tip, 0.85));
    });
  }
  for (const [x, y] of [[-0.05, 0.04], [0.06, 0.05], [0, 0.09]]) pen.ball(nut, top[0] + x, top[1] + y, 0.055);
}

// scheme-mode: semantic — bg tints the water, foregrounds for cloths and parasols, warm tones for wood
export const snakeBoatRowers: PatternGenerator = {
  name: 'snake-boat-rowers',
  displayName: 'Snake Boat Rowers',
  description:
    'A hundred rowers and one song, and in the middle somebody has lost the oar: a heron stands at the front as a figure, one boat is so long that its end is still at the pier, and the singer has a frog in his throat.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const lengthBy = getParam(options, paramDefs, 'boatLength');
    const crews = getParam(options, paramDefs, 'crews');
    const bands = Math.round(getParam(options, paramDefs, 'waterBands'));

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.35, 62);
    const [slideX, slideY, lean, firstColor, firstLane, firstJoke] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const angle = -(0.14 + lean * 0.1);
    const stage = openStage(ctx, options, look, unit, 0.011);
    const { halfX, halfY, paints } = stage;
    const sees = pictureTest(options, { unit, angle });
    ctx.rotate(angle);
    const { pen } = stage;
    const reach = Math.hypot(halfX, halfY);

    const by = (level: number) => lerpColor(ink, pale, level);
    const seas = single
      ? (night ? [0.2, 0.3, 0.14] : [0.8, 0.9, 0.7]).map(by)
      : (night ? [0.3, 0.38, 0.25] : [0.66, 0.74, 0.6]).map((level, i) => lerpColor(toned(look, nearestHue(look.brights, 195 + i * 6), level), bg, night ? 0.3 : 0.12));
    const foam = lerpColor(pale, seas[1], 0.15);
    const gold = single ? by(0.84) : near(look, 44, 0.7);
    const sand = single ? by(night ? 0.42 : 0.6) : lerpColor(near(look, 42, 0.76), pale, 0.2);
    const leaf = single ? by(night ? 0.6 : 0.3) : near(look, 140, 0.4);
    const trunk = single ? by(night ? 0.7 : 0.42) : near(look, 26, 0.42);
    const hulls = (single ? [0.06, 0.2, 0.12] : [0.15, 0.24, 0.2]).map((level, i) => (single ? by(night ? level + 0.4 : level) : toned(look, nearestHue(look.brights, [20, 8, 34][i]), night ? level + 0.12 : level)));

    const down = 1.02 / crews;
    const offX = (slideX - 0.5) * 2;
    const offY = (slideY - 0.5) * 0.4 + 0.3;
    // Five lanes of water, then a bank
    const LANES = 5;
    const shiftLane = 1 + Math.floor(firstLane * 3);
    const longLane = firstJoke < 0.5 ? 0 : 1;
    const isBank = (row: number) => wrap(row + shiftLane, LANES) === LANES - 1;
    const rows = Math.ceil(reach / down) + 2;

    // The water in thick stripes with soft edges
    const strip = down / bands;
    for (let i = -Math.ceil(reach / strip) - 1; i * strip < reach + 1; i++) {
      const y = i * strip + offY;
      if (y > reach + 0.4) break;
      ctx.beginPath();
      const wave = 0.9;
      const from = Math.floor(-reach / wave) - 1;
      ctx.moveTo(from * wave, y);
      for (let k = from; k * wave < reach; k++) ctx.quadraticCurveTo((k + 0.5) * wave, y + (wrap(k + i, 2) ? 0.09 : -0.09) * (4 / Math.max(4, bands)), (k + 1) * wave, y);
      ctx.lineTo(reach + wave, y + strip + 0.3);
      ctx.lineTo(from * wave, y + strip + 0.3);
      ctx.closePath();
      ctx.fillStyle = seas[wrap(i, 2) ? 0 : wrap(Math.floor(i / 2), 3) === 0 ? 2 : 1];
      ctx.fill();
    }

    const crewOf = (serial: number): Crew => {
      const shirt = cycle([...paints, pale], serial * 2, firstColor);
      const turban = distinct(shirt, [cycle(paints, serial * 3 + 1, firstColor), pale, ...paints, ink], 100);
      const hull = hulls[wrap(serial, 3)];
      return { hull, trim: distinct(hull, [cycle(paints, serial + 2, firstColor), gold, pale], 110), shirt, turban, paddle: distinct(seas[0], [gold, pale, by(0.3)], 80), parasol: distinct(seas[0], [cycle(paints, serial + 1, firstColor), ...paints, pale, ink], 100) };
    };
    const person = (own: readonly number[], shirt: string): Rower => {
      const skin = distinct(shirt, [pick(look.skins, own[0]), ...look.skins], 55);
      return { skin, hair: distinct(skin, [pick(look.hairs, own[1]), ...look.hairs, ink], 60), moustache: own[2] < 0.4 };
    };

    for (let row = -rows; row <= rows; row++) {
      const y = offY + row * down;
      if (Math.abs(y) > reach + 1.8) continue;
      if (isBank(row)) {
        // A bank with palms and people who shout
        const top = y - down * 0.38;
        const edge = (c: Ctx, dy: number) => {
          const from = Math.floor(-reach / 1.3) - 1;
          c.moveTo(from * 1.3, top + dy);
          for (let k = from; k * 1.3 < reach; k++) c.quadraticCurveTo((k + 0.5) * 1.3, top + dy + (wrap(k, 2) ? 0.12 : -0.12), (k + 1) * 1.3, top + dy);
          c.lineTo(reach + 1.4, y + 0.24);
          for (let k = Math.ceil(reach / 1.1) + 1; k * 1.1 > -reach - 1.2; k--) c.quadraticCurveTo((k - 0.5) * 1.1, y + 0.24 + (wrap(k, 2) ? 0.09 : -0.06), (k - 1) * 1.1, y + 0.24);
          c.closePath();
        };
        pen.stroke(foam, 0.09, (c) => edge(c, 0));
        pen.form(sand, (c) => edge(c, 0));
        for (let k = Math.floor((-reach - offX) / 0.44) - 1; k * 0.44 + offX < reach + 1; k++) {
          const own = rolls(placeAt(row, k, 1), 8);
          const x = k * 0.44 + offX;
          if (!sees(x, y - 0.5, 1.2)) continue;
          if (wrap(k, 4) === 1) pen.at(x, y - 0.12 - own[0] * 0.1, 0.92 + own[1] * 0.25, (p) => palm(p, trunk, leaf, deep(look, trunk, 0.35)), -angle * 0.8, own[2] < 0.5);
          else if (wrap(k, 4) !== 1) {
            const wear = wearOf(look, placeAt(row, k, 2), sand, paints);
            wear.hat = pick(['none', 'turban', 'veil', 'none', 'straw', 'turban'] as const, own[3]);
            const child = own[4] < 0.25;
            const pose = pick([STANCES.wave, STANCES.cheer, STANCES.point, STANCES.dance, STANCES.cheer], own[5]);
            actor(pen, child ? young(look, wear) : wear, pose, x, y + 0.02 + own[6] * 0.12, child ? 0.42 : 0.6, own[7] < 0.5, undefined, -angle * 0.6);
          }
        }
        continue;
      }

      const lane = row + 40;
      const endless = row === longLane || (row === longLane + 1 && isBank(longLane));
      const long = (endless ? 9.5 : 3.9 + wrap(lane * 0.37, 1) * 0.8) * lengthBy;
      const period = long + 1.2;
      const start = endless ? -1.5 + firstJoke : offX + wrap(lane * 0.41 + firstColor, 1) * period;
      const place = 0.31;
      for (let n = Math.floor((-reach - start) / period) - 1; n * period + start < reach + 0.5; n++) {
        const x0 = n * period + start;
        if (x0 + long < -reach - 0.5) continue;
        const crew = crewOf(lane + n * 2);
        const seats = Math.floor((long - 1.05) / place);
        const singer = Math.floor(seats * (0.4 + firstJoke * 0.25));
        const lost = wrap(n + row, 2) === 0 || endless ? Math.min(seats - 2, singer + (endless ? 7 : 4)) : -1;
        // One crew, one rhythm
        const swing = [-0.9, 0.5, -0.2, 0.95][wrap(lane + n, 4)];
        const shine = (x: number, w: number) => pen.line(foam, 0.022, [x, y + 0.235], [x + w, y + 0.235]);
        shine(x0 + 0.2, long * 0.3);
        shine(x0 + long * 0.42, long * 0.2);
        shine(x0 + long * 0.7, long * 0.26);
        if (endless) {
          // The other end has not even left
          const wood = lerpColor(trunk, pale, 0.25);
          for (const x of [-1.15, -0.7, -0.25]) pen.box(deep(look, wood, 0.35), x0 + x - 0.04, y - 0.12, 0.09, 0.44);
          pen.box(wood, x0 - 1.4, y - 0.2, 1.24, 0.12, 0.02);
          for (let k = 0; k < 6; k++) pen.line(deep(look, wood, 0.4), 0.012, [x0 - 1.2 + k * 0.19, y - 0.19], [x0 - 1.2 + k * 0.19, y - 0.09]);
          pen.curve(foam, 0.03, [[x0 - 0.41, y - 0.54], [x0 - 0.26, y - 0.44], [x0 - 0.1, y - 0.46]]);
          const keeper = wearOf(look, placeAt(row, n, 5), seas[0], paints);
          keeper.hat = 'turban';
          actor(pen, keeper, { ...STANCES.pull, mood: 'open' }, x0 - 0.46, y - 0.2, 0.62);
          const child = wearOf(look, placeAt(row, n, 6), seas[0], paints);
          actor(pen, young(look, child), STANCES.wave, x0 - 1.0, y - 0.2, 0.42);
        }
        // Parasols stand behind the rowers
        for (let i = 2; i < seats; i += 5) {
          const x = x0 + 0.6 + i * place + place / 2;
          if (i !== singer && sees(x, y - 0.5, 0.6)) pen.at(x, y, 1, (p) => parasol(p, crew.parasol, distinct(crew.parasol, [gold, pale, ink], 90), trunk));
        }
        for (let i = 0; i < seats; i++) {
          const x = x0 + 0.6 + i * place;
          if (!sees(x, y - 0.3, 0.55)) continue;
          const own = rolls(placeAt(row, n, 10 + i), 3);
          if (i !== singer) continue;
          // The singer stands and has a frog in the throat
          const wear = wearOf(look, placeAt(row, n, 7), seas[0], paints);
          Object.assign(wear, { hat: 'turban', cloth: 1, style: 0, legs: 'trousers' });
          const green = distinct(wear.skin, [single ? by(0.5) : near(look, 120, 0.52), ...paints], 70);
          actor(pen, wear, { ...STANCES.cheer, face: 0, mood: 'open', arms: [-1, 1], hands: [[-0.27, -0.84], [0.28, -0.88]] }, x, y + 0.02, 0.84, false, { head: (h) => h.at(0, 0.92, 0.54, (f) => frog(f, green), 0, false, 0.12) });
          for (let k = 0; k < 3; k++) pen.at(x + 0.34 + k * 0.17, y - 0.86 - (k % 2) * 0.12 + own[0] * 0.04, 0.13, (p) => note(p, distinct(seas[0], [ink, pale], 100)));
        }
        if (sees(x0 + 0.2, y, 1.2) || sees(x0 + long / 2, y, long / 2)) pen.at(x0, y, 1, (p) => boat(p, crew, long, gold));
        for (let i = 0; i < seats; i++) {
          const x = x0 + 0.6 + i * place;
          if (i === singer || !sees(x, y - 0.2, 0.6)) continue;
          const own = rolls(placeAt(row, n, 10 + i), 3);
          pen.at(x, y - 0.02, 1, (p) => rower(p, crew, person(own, crew.shirt), swing, i === lost));
          if (i !== lost) pen.arc(foam, 0.02, x + 0.17 - swing * 0.2, y + 0.33, 0.07, Math.PI * 1.1, Math.PI * 1.9);
        }
        // The gunwale hides the knees
        pen.flat(crew.hull, x0 + 0.42, y - 0.035, long - 1.05, 0.1);
        pen.line(deep(look, crew.hull, 0.6), 0.011, [x0 + 0.42, y - 0.036], [x0 + long - 0.64, y - 0.036]);
        pen.flat(crew.trim, x0 + 0.44, y - 0.012, long - 1.09, 0.045);
        for (let i = 0; i < seats * 2; i++) if (sees(x0 + 0.5 + i * place * 0.5, y, 0.1)) pen.disc(gold, x0 + 0.5 + i * place * 0.5, y + 0.105, 0.016);
        for (let i = 0; i < seats; i++) {
          // Blades go in front of the hull
          const x = x0 + 0.6 + i * place;
          if (i === singer || i === lost || !sees(x, y, 0.4)) continue;
          const top: Dot = [x + 0.177 + swing * 0.024, y - 0.38];
          const low: Dot = [top[0] + 0.01 - swing * 0.07, y - 0.15];
          const [dx, dy] = [low[0] - top[0], low[1] - top[1]];
          const far = Math.hypot(dx, dy);
          const spot = (t: number, side = 0): Dot => [top[0] + (dx * t - dy * side) / far, top[1] + (dy * t + dx * side) / far];
          pen.line(deep(look, crew.paddle, 0.35), 0.03, spot(0.3), spot(0.52));
          pen.blob(crew.paddle, [spot(0.48), spot(0.54, 0.045), spot(0.68, 0.055), spot(0.75), spot(0.68, -0.055), spot(0.54, -0.045)]);
        }
        if (lost >= 0) {
          const x = x0 + 0.6 + lost * place + 0.1;
          pen.at(x, y + 0.32, 1, (p) => {
            p.line(deep(look, crew.paddle, 0.35), 0.03, [-0.28, 0], [0.1, 0.02]);
            p.blob(crew.paddle, [[0.08, 0.02], [0.14, -0.035], [0.28, -0.035], [0.34, 0.03], [0.27, 0.08], [0.13, 0.07]]);
            p.curve(foam, 0.02, [[-0.36, 0.07], [-0.2, 0.05], [0, 0.09], [0.2, 0.12]]);
          });
        }
        // The heron thinks that it is a figure-head
        if (wrap(n + lane, 2) === 0 || endless) pen.at(x0 + long - 0.12, y - 0.07, 0.86, (p) => heron(p, distinct(seas[0], [pale, by(0.3)], 60), single ? by(0.5) : lerpColor(near(look, 215, 0.5), pale, 0.2), gold));
        else pen.at(x0 + long - 0.24, y - 0.06, 1, (p) => {
          p.line(trunk, 0.024, [0, 0], [0, -0.62]);
          p.poly(crew.parasol, [[0, -0.62], [0.34, -0.52], [0, -0.38]]);
        });
      }
    }
    ctx.restore();
  },
};
