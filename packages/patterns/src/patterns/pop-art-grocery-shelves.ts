import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'packSize', label: 'Pack Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'repetition', label: 'Repetition', min: 3, max: 12, step: 1, defaultValue: 9 },
  { type: 'slider', key: 'colourPunch', label: 'Colour Punch', min: 0.45, max: 1, step: 0.05, defaultValue: 0.9 },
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
  /** An animal in clothes */
  beast?: Beast;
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

/** A mitten from far away, separate fingers close by */
function drawHand(pen: Pen, skin: string, from: Dot, [x, y]: Dot, side: number) {
  if (pen.pixel < 190) {
    pen.ball(skin, x, y, 0.031);
    return;
  }
  pen.at(x, y, 1, (hand) => {
    hand.limb(skin, [[0.004, side * 0.014], [0.022, side * 0.036]], [0.011, 0.009], 0.012);
    for (const k of [-1.5, -0.5, 0.5, 1.5]) hand.limb(skin, [[0.012, k * 0.0125], [0.05 - Math.abs(k) * 0.005, k * 0.0145]], [0.0085, 0.0075], 0.01);
    hand.ball(skin, 0.004, 0, 0.026, 0.027, 0, 0.01);
    hand.disc(skin, 0.012, 0, 0.022, 0.022);
  }, Math.atan2(y - from[1], x - from[0]));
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
    drawHand(pen, skin, joint, hands[i], (i ? 1 : -1) * (front ? 1 : way));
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
  if (wear.beast) beastTail(pen, wear.beast, at(1, -0.03 * way), way);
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
  const size = wear.beast ? 0.135 : wear.child ? 0.128 : 0.106;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    if (wear.beast) {
      drawBeast(head, wear.beast, mood, face);
      drawHat(head, wear.hat, wear.hatColor, true);
    } else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}


type Stance = 'stand' | 'wave' | 'point' | 'walk' | 'run' | 'sit' | 'show' | 'climb' | 'kneel' | 'cheer' | 'bow' | 'think' | 'carry' | 'hold';
const STANCES: Record<Stance, Pose> = {
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.46], [0.22, -1.02]], feet: [[-0.08, 0], [0.08, 0]], face: 0, mood: 'laugh' },
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -1.03], [0.2, -1.05]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.3, -0.92]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  walk: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.17, -0.52], [-0.15, -0.5]], feet: [[-0.17, -0.03], [0.15, 0]] },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  sit: { hip: [0, -0.24], neck: [-0.01, -0.56], hands: [[0.19, -0.33], [0.21, -0.36]], feet: [[0.22, -0.01], [0.25, 0]] },
  show: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.24, -0.66], [0.27, -0.7]], feet: [[-0.07, 0], [0.09, 0]], arms: [-1, -1] },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.16, -1.02], [0.17, -0.8]], feet: [[0.12, -0.2], [0.1, 0]], arms: [-1, -1] },
  kneel: { hip: [-0.02, -0.24], neck: [0.08, -0.55], hands: [[0.28, -0.32], [0.31, -0.28]], feet: [[-0.2, -0.02], [0.1, 0]] },
  bow: { hip: [-0.06, -0.45], neck: [0.2, -0.64], hands: [[0.32, -0.36], [0.36, -0.4]], feet: [[-0.09, 0], [0.05, 0]] },
  think: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.1, -0.56], [0.1, -0.79]], feet: [[-0.07, 0], [0.07, 0]], arms: [-1, 1], mood: 'puff' },
  carry: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.17, -1.04], [0.17, -1.04]], feet: [[-0.08, 0], [0.08, 0]], face: 0 },
  hold: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.58], [0.1, -0.58]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
};

// ── Animals. A head has a radius of one. ─────────

type Kind = 'cat' | 'dog' | 'bear' | 'mouse' | 'rabbit' | 'fox' | 'frog' | 'duck' | 'beaver' | 'otter' | 'lion' | 'pig' | 'sheep' | 'owl' | 'crocodile' | 'hedgehog' | 'mole' | 'goat';
interface Beast {
  kind: Kind;
  fur: string;
  /** Mane, spikes, stripes, wool */
  mark: string;
  /** Muzzle and belly */
  belly: string;
  /** Bill, inner ears, nose of a mole */
  warm: string;
}

function beastOf(look: Look, kind: Kind): Beast {
  const { ink, pale } = look;
  const brown = lerpColor(near(look, 24, 0.42), ink, 0.12);
  const sand = lerpColor(near(look, 38, 0.72), pale, 0.15);
  const green = near(look, 130, 0.52);
  const fur: Record<Kind, string> = {
    cat: near(look, 26, 0.62),
    dog: sand,
    bear: brown,
    mouse: lerpColor(ink, pale, 0.62),
    rabbit: lerpColor(pale, near(look, 30, 0.7), 0.16),
    fox: near(look, 14, 0.56),
    frog: green,
    duck: lerpColor(pale, near(look, 48, 0.8), 0.2),
    beaver: lerpColor(brown, near(look, 20, 0.5), 0.4),
    otter: lerpColor(brown, pale, 0.18),
    lion: near(look, 42, 0.7),
    pig: near(look, 350, 0.74),
    sheep: lerpColor(ink, pale, 0.34),
    owl: lerpColor(brown, sand, 0.4),
    crocodile: lerpColor(green, near(look, 90, 0.5), 0.5),
    hedgehog: lerpColor(sand, pale, 0.4),
    mole: lerpColor(ink, pale, 0.27),
    goat: lerpColor(ink, pale, 0.86),
  };
  const mark: Partial<Record<Kind, string>> = { lion: near(look, 18, 0.42), sheep: lerpColor(pale, ink, 0.06), hedgehog: lerpColor(brown, ink, 0.25), dog: brown };
  return {
    kind,
    fur: fur[kind],
    mark: mark[kind] ?? deep(look, fur[kind], 0.34),
    belly: lerpColor(fur[kind], pale, 0.66),
    warm: kind === 'duck' ? near(look, 32, 0.66) : near(look, 356, 0.66),
  };
}

function beastTail(pen: Pen, { kind, fur, mark, belly }: Beast, [x, y]: Dot, way: number) {
  const limb = (color: string, points: readonly Dot[], widths: readonly number[]) => pen.limb(color, points.map(([px, py]) => [x - px * way, y + py]), widths);
  if (kind === 'cat' || kind === 'otter') limb(fur, [[0, 0], [0.17, 0.05], [0.25, -0.1], [0.2, -0.25]], [0.03, 0.03, 0.028, 0.022]);
  else if (kind === 'fox') {
    limb(fur, [[0, 0], [0.16, 0.08], [0.28, -0.04], [0.3, -0.2]], [0.03, 0.06, 0.075, 0.02]);
    limb(belly, [[0.29, -0.13], [0.3, -0.2]], [0.045, 0.015]);
  } else if (kind === 'mouse' || kind === 'pig') limb(kind === 'pig' ? fur : belly, [[0, 0], [0.16, 0.1], [0.27, 0.0], [0.36, 0.06]], [0.012, 0.011, 0.009, 0.006]);
  else if (kind === 'lion' || kind === 'dog') {
    limb(fur, [[0, 0], [0.15, 0.02], [0.24, -0.12]], [0.022, 0.018, 0.016]);
    if (kind === 'lion') limb(mark, [[0.24, -0.1], [0.27, -0.2]], [0.04, 0.012]);
  } else if (kind === 'beaver') {
    limb(mark, [[0, 0.02], [0.14, 0.16], [0.24, 0.3]], [0.03, 0.075, 0.05]);
  } else if (kind === 'crocodile') limb(fur, [[0, 0], [0.12, 0.2], [0.26, 0.36], [0.42, 0.38]], [0.07, 0.055, 0.035, 0.008]);
}

/** From the front; `gaze` moves the features to the left (-1) or right (1) */
function drawBeast(pen: Pen, { kind, fur, mark, belly, warm }: Beast, mood: Mood = 'smile', gaze = 0) {
  const { look } = pen;
  const g = gaze * 0.2;
  const dark = distinct(fur, [look.ink, look.pale], 125);
  const inner = lerpColor(warm, fur, 0.25);
  const both = (draw: (side: number) => void) => [-1, 1].forEach(draw);
  const nose = distinct(belly, [look.ink, look.pale], 90);
  // Behind the head
  if (kind === 'cat' || kind === 'fox') both((s) => {
    pen.poly(fur, [[s * 0.2, -0.8], [s * 0.86, -1.5], [s * 0.98, -0.3]]);
    pen.poly(kind === 'fox' ? mark : inner, [[s * 0.45, -0.85], [s * 0.78, -1.2], [s * 0.86, -0.55]], 0);
  });
  else if (kind === 'bear' || kind === 'beaver' || kind === 'otter' || kind === 'lion') both((s) => {
    const [r, y] = kind === 'bear' ? [0.38, -0.76] : kind === 'lion' ? [0.32, -0.98] : [0.24, -0.78];
    if (kind !== 'lion') {
      pen.ball(fur, s * 0.74, y, r);
      pen.disc(inner, s * 0.74, y, r * 0.55);
    }
  });
  else if (kind === 'mouse') both((s) => {
    pen.ball(fur, s * 0.92, -0.78, 0.6);
    pen.disc(inner, s * 0.92, -0.76, 0.4);
  });
  else if (kind === 'rabbit') both((s) => {
    pen.limb(fur, [[s * 0.36, -0.7], [s * 0.42, -1.3], [s * (0.5 + (s > 0 ? 0.24 : 0)), -1.95]], [0.2, 0.27, 0.12]);
    pen.limb(inner, [[s * 0.38, -0.9], [s * 0.43, -1.3], [s * (0.48 + (s > 0 ? 0.2 : 0)), -1.8]], [0.07, 0.13, 0.05], 0);
  });
  else if (kind === 'pig') both((s) => pen.poly(fur, [[s * 0.3, -0.85], [s * 0.95, -1.25], [s * 0.96, -0.4]]));
  else if (kind === 'goat') both((s) => {
    pen.limb(mark, [[s * 0.3, -0.8], [s * 0.46, -1.35], [s * 0.86, -1.6]], [0.17, 0.12, 0.04]);
    pen.limb(fur, [[s * 0.75, -0.35], [s * 1.35, -0.2]], [0.2, 0.1]);
  });
  if (kind === 'lion') {
    pen.form(mark, (c) => {
      for (let i = 0; i <= 13; i++) {
        const a = (i / 13) * TAU;
        if (i) c.quadraticCurveTo(...polar(1.75, a - Math.PI / 13), ...polar(1.36, a));
        else c.moveTo(...polar(1.36, a));
      }
    });
    both((s) => pen.ball(fur, s * 0.8, -0.78, 0.28));
  }
  if (kind === 'hedgehog') pen.form(mark, (c) => {
    for (let i = 0; i <= 38; i++) c.lineTo(...polar(i % 2 ? 1.2 : 1.5, Math.PI * 0.8 + (i / 38) * Math.PI * 1.4, 0, 0));
    c.closePath();
  });
  if (kind === 'sheep') both((s) => pen.limb(fur, [[s * 0.75, -0.25], [s * 1.35, -0.05]], [0.18, 0.12]));
  if (kind === 'owl') both((s) => pen.poly(fur, [[s * 0.1, -0.85], [s * 0.85, -1.4], [s * 0.95, -0.4]]));

  // The head itself
  if (kind === 'crocodile') pen.ball(fur, 0, -0.1, 0.92, 0.85);
  else if (kind === 'frog') {
    pen.ball(fur, 0, 0.12, 1.12, 0.8);
    both((s) => pen.ball(fur, s * 0.56, -0.58, 0.38));
  } else if (kind === 'otter' || kind === 'beaver') pen.ball(fur, 0, 0, 1.02, 0.92);
  else if (kind === 'hedgehog') pen.ball(fur, g * 0.6, 0.12, 0.86, 0.84);
  else if (kind === 'goat' || kind === 'sheep') pen.ball(fur, 0, 0.05, 0.74, 0.98);
  else pen.ball(fur, 0, 0, 0.98, 0.95);

  if (kind === 'dog') {
    pen.disc(mark, g + 0.36, -0.14, 0.32, 0.38);
    both((s) => pen.limb(mark, [[s * 0.66, -0.72], [s * 1.08, -0.35], [s * 1.02, 0.4]], [0.2, 0.3, 0.2]));
  }
  if (kind === 'cat') for (const x of [-0.24, 0, 0.24]) pen.line(mark, 0.12, [x + g * 0.5, -0.86], [x * 0.8 + g * 0.5, -0.58]);
  if (kind === 'fox') both((s) => pen.blob(belly, [[s * 0.92, 0.12], [s * 0.4 + g, 0.3], [g * 0.5, 0.86], [s * 0.62, 0.72]], 0));
  if (kind === 'sheep') for (const [x, y, r] of [[-0.5, -0.78, 0.36], [0.5, -0.78, 0.36], [0, -1, 0.42], [0, -0.7, 0.4]]) pen.ball(mark, x, y, r, r, 0, r > 0.41 ? undefined : 0);
  if (kind === 'owl') both((s) => pen.ball(belly, s * 0.42 + g, -0.05, 0.44, 0.46, 0, 0.05));

  // Muzzle, nose, mouth
  const my = 0.42;
  if (kind === 'dog' || kind === 'bear' || kind === 'lion' || kind === 'otter' || kind === 'beaver') {
    pen.disc(belly, g, my, kind === 'otter' ? 0.62 : 0.5, kind === 'otter' ? 0.36 : 0.4);
    pen.disc(nose, g, my - 0.17, kind === 'dog' ? 0.21 : 0.17, 0.12);
  } else if (kind === 'cat' || kind === 'fox' || kind === 'rabbit' || kind === 'mouse') pen.disc(kind === 'cat' || kind === 'rabbit' ? warm : nose, g, my - 0.2, kind === 'mouse' ? 0.15 : 0.12, 0.09);
  else if (kind === 'pig') {
    pen.ball(deep(look, fur, 0.12), g, 0.26, 0.38, 0.28, 0, 0.06);
    both((s) => pen.disc(dark, g + s * 0.14, 0.26, 0.055, 0.09));
  } else if (kind === 'duck') {
    pen.ball(warm, g * 1.6, 0.36, 0.62, 0.26, 0, 0.07);
    pen.line(deep(look, warm, 0.6), 0.05, [g * 1.6 - 0.5, 0.38], [g * 1.6, 0.46], [g * 1.6 + 0.5, 0.38]);
    pen.limb(fur, [[0, -0.85], [0.12, -1.16], [0.34, -1.2]], [0.13, 0.1, 0.04]);
  } else if (kind === 'crocodile') {
    pen.ball(fur, g * 0.7, 0.55, 0.66, 0.56);
    both((s) => {
      pen.ball(fur, s * 0.5, -0.78, 0.33);
      pen.disc(dark, g * 0.7 + s * 0.22, 0.24, 0.07, 0.05);
      for (const k of [0.2, 0.42]) pen.poly(look.pale, [[g * 0.7 + s * (k - 0.09), 0.72], [g * 0.7 + s * (k + 0.09), 0.7], [g * 0.7 + s * k, 0.9]], 0.03);
    });
    pen.arc(dark, 0.07, g * 0.7, 0.5, 0.52, 0.15 * Math.PI, 0.85 * Math.PI);
  } else if (kind === 'owl') pen.poly(warm, [[g - 0.15, 0.08], [g + 0.15, 0.08], [g, 0.46]]);
  else if (kind === 'mole') {
    pen.limb(warm, [[g, 0.1], [g * 2.2, 0.42]], [0.26, 0.2]);
    pen.disc(deep(look, warm, 0.4), g * 2.2, 0.42, 0.1, 0.08);
  } else if (kind === 'hedgehog') {
    pen.ball(fur, g * 1.6, 0.4, 0.34, 0.26);
    pen.disc(nose, g * 2, 0.3, 0.16, 0.13);
  } else if (kind === 'goat' || kind === 'sheep') {
    if (kind === 'goat') pen.poly(mark, [[g - 0.2, 0.86], [g + 0.2, 0.86], [g, 1.5]]);
    both((s) => pen.disc(dark, g + s * 0.13, 0.42, 0.05, 0.07));
  }
  if (kind === 'beaver' || kind === 'rabbit' || kind === 'mouse') pen.box(look.pale, g - 0.13, my + 0.12, 0.26, kind === 'beaver' ? 0.32 : 0.22, 0.04, 0.04);
  if (kind !== 'duck' && kind !== 'owl' && kind !== 'crocodile') {
    const tone = kind === 'dog' || kind === 'bear' || kind === 'lion' || kind === 'otter' || kind === 'beaver' ? nose : dark;
    const y = kind === 'pig' ? 0.52 : kind === 'frog' ? 0.02 : kind === 'goat' || kind === 'sheep' ? 0.5 : kind === 'mole' ? 0.5 : kind === 'hedgehog' ? 0.44 : my - 0.06;
    if (mood === 'open') pen.disc(tone, g, y + 0.2, 0.13, 0.15);
    else if (kind === 'frog') pen.arc(tone, 0.08, g, y - 0.1, 0.66, 0.15 * Math.PI, 0.85 * Math.PI);
    else if (kind === 'pig' || kind === 'goat' || kind === 'sheep' || kind === 'mole' || kind === 'hedgehog') pen.arc(tone, 0.07, g, y, 0.24, 0.15 * Math.PI, 0.85 * Math.PI);
    else both((s) => pen.arc(tone, 0.065, g + s * 0.14, y, 0.15, 0.05 * Math.PI, (s < 0 ? 0.95 : 0.9) * Math.PI));
  }
  if ((kind === 'cat' || kind === 'mouse' || kind === 'otter') && pen.pixel > 9) both((s) => {
    for (const k of [-0.08, 0.1]) pen.line(dark, 0.035, [g + s * 0.55, my - 0.05 + k * 0.6], [g + s * 1.15, my - 0.1 + k * 2]);
  });
  // Eyes
  const [ex, ey] = kind === 'frog' ? [0.56, -0.6] : kind === 'crocodile' ? [0.5, -0.8] : kind === 'owl' ? [0.42, -0.05] : kind === 'goat' || kind === 'sheep' ? [0.34, -0.14] : kind === 'mole' ? [0.44, -0.12] : [0.42, -0.12];
  both((s) => {
    const x = s * ex + g * (kind === 'frog' || kind === 'crocodile' ? 0.5 : 1);
    const tone = kind === 'owl' ? nose : kind === 'dog' && s > 0 ? distinct(mark, [look.ink, look.pale], 90) : dark;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(tone, 0.09, x, ey + (mood === 'sleep' ? -0.06 : 0.07), 0.16, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(tone, x, ey, kind === 'owl' ? 0.17 : 0.115, kind === 'owl' ? 0.19 : 0.15);
  });
}

/** An animal as a person: same body, own head and tail */
function dressed(look: Look, rand: Rand, behind: string, kind: Kind, colors?: readonly string[]): Wear {
  const beast = beastOf(look, kind);
  const wear = wearOf(look, rand, behind, colors);
  const top = distinct(beast.fur, [wear.top, wear.trim, ...look.brights, look.pale, look.ink], 85);
  return { ...wear, beast, skin: beast.fur, top, low: distinct(top, [wear.low, look.ink, look.pale], 85), hat: 'none', hatColor: wear.top };
}

// ── Small things, about one unit large ─────────

const starPath = (points: number, outer: number, inner: number, turn = -Math.PI / 2) => (c: Ctx) => {
  for (let i = 0; i < points * 2; i++) c.lineTo(...polar(i % 2 ? inner : outer, turn + (i / points) * Math.PI));
  c.closePath();
};
/** Swims to the right */
const fishPath = (r: number) => (c: Ctx) => {
  c.moveTo(r, 0);
  c.quadraticCurveTo(r * 0.3, -r * 0.8, -r * 0.45, -r * 0.08);
  c.lineTo(-r, -r * 0.5);
  c.quadraticCurveTo(-r * 0.75, 0, -r, r * 0.5);
  c.lineTo(-r * 0.45, r * 0.08);
  c.quadraticCurveTo(r * 0.3, r * 0.8, r, 0);
};
/** Points to the right, starts at the origin */
const leafPath = (long: number, wide: number) => (c: Ctx) => {
  c.moveTo(0, 0);
  c.quadraticCurveTo(long * 0.4, -wide, long, 0);
  c.quadraticCurveTo(long * 0.4, wide, 0, 0);
};

// ── Goods: one unit wide, about 1.3 high, standing on y = 0 ─────────

interface Print {
  /** Pack, print on it, small things, the wall behind */
  base: string;
  print: string;
  spot: string;
  wall: string;
  white: string;
  line: string;
}
type Pack = (pen: Pen, print: Print, wrong: boolean, i: number) => void;

function dots(pen: Pen, color: string, x: number, y: number, w: number, h: number, step: number, grow: number) {
  if (pen.pixel * step < 5) return;
  const { ctx } = pen;
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let j = 0; j * step * 0.8 < h; j++) for (let i = 0; i * step < w; i++) {
    const r = step * (0.16 + grow * 0.26 * ((j * step * 0.8) / h));
    const [px, py] = [x + (i + (j % 2) / 2 + 0.25) * step, y + (j + 0.5) * step * 0.8];
    ctx.moveTo(px + r, py);
    ctx.arc(px, py, r, 0, TAU);
  }
  ctx.fill();
}

function face(pen: Pen, line: string, x: number, y: number, r: number, wink: boolean) {
  pen.disc(line, x - r * 0.45, y - r * 0.1, r * 0.14, r * 0.2);
  if (wink) pen.line(line, r * 0.16, [x + r * 0.28, y - r * 0.14], [x + r * 0.46, y - r * 0.02], [x + r * 0.66, y - r * 0.16]);
  else pen.disc(line, x + r * 0.45, y - r * 0.1, r * 0.14, r * 0.2);
  pen.arc(line, r * 0.15, x, y + r * 0.12, r * 0.42, 0.1 * Math.PI, 0.9 * Math.PI);
}

function tomato(pen: Pen, color: string, leaf: string, spot: string, x: number, y: number, r: number) {
  const body = (c: Ctx) => {
    c.moveTo(x, y - r * 0.72);
    c.bezierCurveTo(x + r * 1.35, y - r * 1.1, x + r * 1.3, y + r * 0.9, x, y + r * 0.86);
    c.bezierCurveTo(x - r * 1.3, y + r * 0.9, x - r * 1.35, y - r * 1.1, x, y - r * 0.72);
  };
  pen.form(color, body);
  pen.clip(body, () => dots(pen, spot, x - r * 1.2, y - r * 0.8, r * 2.4, r * 2, r * 0.44, 0.3));
  pen.at(x, y - r * 0.66, 1, (p) => p.form(leaf, starPath(5, r * 0.52, r * 0.18), 0.035));
}

const PACKS: readonly Pack[] = [
  (pen, { base, print, spot, white, line }, wrong) => { // Tin; one winks
    const can = (c: Ctx) => {
      c.moveTo(-0.4, -1.2);
      c.lineTo(-0.4, -0.08);
      c.ellipse(0, -0.08, 0.4, 0.1, 0, Math.PI, 0, true);
      c.lineTo(0.4, -1.2);
      c.closePath();
    };
    pen.form(white, can);
    pen.clip(can, () => {
      pen.flat(base, -0.5, -1.05, 1, 0.9);
      pen.flat(print, -0.5, -0.36, 1, 0.09);
      pen.flat(print, -0.5, -1.05, 1, 0.09);
    });
    pen.stroke(line, 0.05, can);
    pen.ball(white, 0, -1.2, 0.4, 0.1);
    pen.arc(line, 0.03, 0, -1.2, 0.09, 0, TAU);
    pen.disc(white, 0, -0.66, 0.27);
    if (wrong) face(pen, line, 0, -0.68, 0.25, true);
    else {
      for (let k = 0; k < 6; k++) pen.at(0, -0.66, 1, (p) => p.form(k % 2 ? print : spot, leafPath(0.24, 0.13), 0), (k / 6) * TAU);
      pen.disc(line, 0, -0.66, 0.06);
    }
  },
  (pen, { base, print, spot, white, line }, wrong) => { // Banana; one is a star
    if (wrong) {
      pen.at(0, -0.66, 1, (p) => p.form(white, starPath(12, 0.66, 0.42), 0.05));
      pen.box(print, -0.34, -0.14, 0.68, 0.14, 0.02);
    }
    pen.at(0, wrong ? -0.7 : -0.6, wrong ? 0.86 : 1, (p) => {
      p.form(base, (c) => {
        c.moveTo(0.3, -0.56);
        c.quadraticCurveTo(0.24, 0.1, -0.44, 0.28);
        c.lineTo(-0.46, 0.4);
        c.quadraticCurveTo(0.42, 0.62, 0.44, -0.56);
        c.closePath();
      }, 0.09, line);
      p.form(line, (c) => c.rect(0.29, -0.66, 0.15, 0.14), 0);
      p.curve(line, 0.035, [[0.35, -0.36], [0.22, 0.12], [-0.2, 0.38]]);
      if (wrong) {
        for (const x of [0.12, 0.36]) p.form(line, (c) => c.ellipse(x, -0.16, 0.12, 0.09, 0, 0, TAU), 0.02);
        p.line(line, 0.05, [0.02, -0.18], [0.46, -0.18]);
        p.arc(line, 0.04, 0.2, 0.06, 0.09, 0.1, 2.6);
      } else p.at(0.17, 0.18, 1, (q) => q.ball(spot, 0, 0, 0.09, 0.09, 0, 0.03));
    });
  },
  (pen, { base, print, spot, white, line }, wrong, i) => { // Soap flakes; one bursts
    if (wrong) pen.at(0, -0.92, 1, (p) => p.form(spot, starPath(11, 0.66, 0.4), 0.05));
    pen.poly(deep(pen.look, base, 0.35), [[0.3, -1.12], [0.44, -1.2], [0.44, -0.06], [0.3, 0]], 0.05);
    pen.box(base, -0.42, -1.12, 0.72, 1.12, 0, 0.05);
    pen.poly(white, [[-0.42, -1.12], [-0.28, -1.2], [0.44, -1.2], [0.3, -1.12]], 0.05);
    pen.clip((c) => c.rect(-0.42, -1.12, 0.72, 1.12), () => pen.poly(print, [[-0.5, -0.1], [0.4, -0.66], [0.4, 0.1], [-0.5, 0.1]], 0.05));
    for (const [x, y, r] of [[-0.12, -0.66, 0.2], [0.12, -0.86, 0.11], [-0.26, -0.94, 0.08], [0.12, -0.42, 0.1]]) {
      pen.ball(white, x, y, r, r, 0, 0.04);
      pen.arc(line, 0.025, x, y, r * 0.6, Math.PI, Math.PI * 1.5);
    }
    if (wrong) for (const [x, y, r] of [[-0.4, -1.1, 0.17], [0.42, -1.12, 0.18], [-0.2, -1.3, 0.2], [0.2, -1.32, 0.21], [0, -1.12, 0.2], [-0.5, -0.86, 0.12]]) pen.ball(white, x, y, r, r, 0, 0.045);
    else pen.disc(i % 2 ? white : spot, 0.16, -0.13, 0.05);
  },
  (pen, { base, print, spot, white, line }, wrong) => { // Milk; one is a cow
    pen.poly(deep(pen.look, white, 0.2), [[0.3, -0.92], [0.42, -0.98], [0.42, -0.05], [0.3, 0]], 0.05);
    pen.box(white, -0.4, -0.92, 0.7, 0.92, 0, 0.05);
    pen.poly(base, [[-0.4, -0.92], [-0.3, -1.2], [0.24, -1.2], [0.3, -0.92]], 0.05);
    pen.poly(deep(pen.look, base, 0.3), [[0.3, -0.92], [0.24, -1.2], [0.42, -0.98]], 0.05);
    pen.box(base, -0.32, -1.32, 0.58, 0.13, 0, 0.05);
    pen.clip((c) => c.rect(-0.4, -0.92, 0.7, 0.92), () => {
      if (wrong) for (const [x, y, rx, ry] of [[-0.34, -0.8, 0.22, 0.16], [0.24, -0.5, 0.16, 0.2], [-0.24, -0.06, 0.2, 0.13]]) pen.disc(line, x, y, rx, ry, 0.4);
      else {
        pen.flat(base, -0.5, -0.24, 1, 0.3);
        pen.disc(print, -0.05, -0.54, 0.23);
        pen.poly(white, [[-0.17, -0.66], [0.07, -0.66], [0.03, -0.38], [-0.13, -0.38]], 0.035);
        pen.line(spot, 0.05, [-0.02, -0.5], [0.12, -0.82]);
      }
    });
    if (wrong) {
      for (const s of [-1, 1]) {
        pen.limb(spot, [[-0.05 + s * 0.3, -1.22], [-0.05 + s * 0.42, -1.36]], [0.05, 0.02], 0.04);
        pen.limb(white, [[-0.05 + s * 0.33, -0.98], [-0.05 + s * 0.55, -0.9]], [0.07, 0.05], 0.04);
      }
      for (const s of [-1, 1]) pen.disc(line, -0.05 + s * 0.12, -0.58, 0.04, 0.06);
      pen.ball(spot, -0.05, -0.34, 0.2, 0.12, 0, 0.045);
      for (const s of [-1, 1]) pen.disc(line, -0.05 + s * 0.07, -0.35, 0.025, 0.035);
    }
  },
  (pen, { base, print, spot, white, line }, wrong, i) => { // Jam; one holds a mouse
    pen.box(wrong ? white : base, -0.38, -0.92, 0.76, 0.92, 0.14, 0.05);
    if (wrong) {
      const grey = lerpColor(line, white, 0.55);
      for (const s of [-1, 1]) pen.ball(grey, s * 0.17, -0.62, 0.14, 0.14, 0, 0.04);
      pen.ball(grey, 0, -0.34, 0.25, 0.3, 0, 0.045);
      for (const s of [-1, 1]) pen.disc(line, s * 0.09, -0.42, 0.03, 0.045);
      pen.disc(spot, 0, -0.32, 0.045);
      pen.flat(base, -0.32, -0.14, 0.64, 0.08);
    } else {
      pen.box(white, -0.28, -0.66, 0.56, 0.5, 0.03, 0.04);
      const cx = i % 2 ? 0.02 : -0.02;
      for (const s of [-1, 1]) {
        pen.line(line, 0.035, [cx, -0.6], [cx + s * 0.12, -0.36]);
        pen.ball(print, cx + s * 0.12, -0.3, 0.095, 0.095, 0, 0.035);
      }
    }
    pen.line(white, 0.05, [-0.31, -0.78], [-0.31, -0.3]);
    pen.form(spot, (c) => {
      c.moveTo(-0.46, -0.84);
      for (let k = 0; k < 6; k++) c.quadraticCurveTo(-0.46 + (k + 0.5) * 0.153, -0.72, -0.46 + (k + 1) * 0.153, -0.84);
      c.quadraticCurveTo(0.36, -1.1, 0.28, -1.12);
      c.lineTo(-0.28, -1.12);
      c.quadraticCurveTo(-0.36, -1.1, -0.46, -0.84);
    }, 0.05);
    pen.line(white, 0.05, [-0.33, -0.97], [0.33, -0.97]);
  },
  (pen, { base, print, spot, white, line }, wrong) => { // Fish in a round tin; one jumps out
    for (const y of [0, -0.42]) {
      const lid = (c: Ctx) => {
        c.moveTo(-0.46, y - 0.34);
        c.lineTo(-0.46, y - 0.1);
        c.ellipse(0, y - 0.1, 0.46, 0.12, 0, Math.PI, 0, true);
        c.lineTo(0.46, y - 0.34);
        c.closePath();
      };
      pen.form(y ? print : base, lid, 0.05);
      pen.clip(lid, () => {
        for (let k = -3; k < 4; k++) pen.poly(white, [[k * 0.16, y - 0.18], [k * 0.16 + 0.08, y - 0.06 + 0.1], [k * 0.16 - 0.08, y - 0.06 + 0.1]], 0);
      });
      pen.stroke(line, 0.05, lid);
      pen.ball(white, 0, y - 0.34, 0.46, 0.14, 0, 0.05);
    }
    if (wrong) {
      pen.disc(line, 0, -0.77, 0.38, 0.1);
      pen.at(0.04, -1.08, 1, (p) => {
        p.form(spot, fishPath(0.42), 0.055);
        p.disc(line, 0.2, -0.08, 0.045);
        p.arc(line, 0.03, 0.26, 0.04, 0.08, 0.4, 2);
      }, -1);
      for (const [x, y] of [[-0.4, -0.98], [0.42, -0.94], [-0.32, -1.18]]) pen.at(x, y, 1, (p) => p.form(white, leafPath(0.16, 0.09), 0.03), Math.PI / 2);
    } else pen.at(0, -1.04, 1, (p) => {
      p.form(spot, fishPath(0.42), 0.055);
      p.disc(line, 0.2, -0.05, 0.04);
      for (const x of [-0.02, 0.1]) p.arc(line, 0.03, x - 0.1, 0, 0.12, -0.8, 0.8);
    });
  },
  (pen, { base, print, spot, white, line }, wrong) => { // Breakfast flakes; one stands on its head
    pen.at(0, wrong ? -1.24 : 0, 1, (p) => {
      p.poly(deep(p.look, base, 0.35), [[0.3, -1.24], [0.42, -1.16], [0.42, -0.06], [0.3, 0]], 0.05);
      p.box(base, -0.42, -1.24, 0.72, 1.24, 0, 0.05);
      p.clip((c) => c.rect(-0.42, -1.24, 0.72, 1.24), () => {
        for (let k = 0; k < 9; k++) if (k % 2) p.form(print, (c) => {
          c.moveTo(-0.06, -0.52);
          c.lineTo(...polar(1.2, Math.PI + (k / 9) * Math.PI, -0.06, -0.52));
          c.lineTo(...polar(1.2, Math.PI + ((k + 1) / 9) * Math.PI, -0.06, -0.52));
          c.closePath();
        }, 0);
        p.ball(spot, -0.06, -0.54, 0.26, 0.26, 0, 0.045);
        p.form(white, (c) => {
          c.moveTo(-0.4, -0.5);
          c.quadraticCurveTo(-0.34, -0.1, -0.06, -0.1);
          c.quadraticCurveTo(0.22, -0.1, 0.28, -0.5);
          c.closePath();
        }, 0.05);
        for (const [x, y] of [[-0.24, -0.52], [-0.06, -0.55], [0.12, -0.52]]) p.ball(print, x, y, 0.08, 0.06, 0.3, 0.03);
      });
      p.stroke(line, 0.05, (c) => c.rect(-0.42, -1.24, 0.72, 1.24));
      if (wrong) face(p, line, -0.06, -0.3, 0.14, false);
    }, wrong ? Math.PI : 0);
  },
  (pen, { base, print, spot, white, line }, wrong) => { // Eggs; one has hatched
    pen.box(base, -0.48, -0.42, 0.96, 0.42, 0.08, 0.05);
    for (const row of [1, 0]) for (const k of [-1, 0, 1]) {
      const [x, y] = [k * 0.29 + (row ? 0 : 0), -0.46 - row * 0.34];
      if (wrong && row === 0 && k === 0) continue;
      pen.form(row ? white : k === 0 ? spot : white, (c) => {
        c.moveTo(x, y - 0.28);
        c.bezierCurveTo(x + 0.19, y - 0.2, x + 0.18, y + 0.14, x, y + 0.14);
        c.bezierCurveTo(x - 0.18, y + 0.14, x - 0.19, y - 0.2, x, y - 0.28);
      }, 0.045);
    }
    if (wrong) {
      pen.ball(print, 0, -0.62, 0.2, 0.22, 0, 0.05);
      for (const s of [-1, 1]) pen.disc(line, s * 0.08, -0.68, 0.028, 0.04);
      pen.poly(spot, [[-0.06, -0.61], [0.06, -0.61], [0, -0.52]], 0.03);
      pen.poly(white, [[-0.2, -0.86], [-0.1, -1.0], [0.1, -1.0], [0.2, -0.86], [0.1, -0.8], [0, -0.87], [-0.1, -0.8]], 0.045);
    }
    pen.box(base, -0.48, -0.42, 0.96, 0.42, 0.08, 0.05);
    for (const k of [-1, 0, 1]) pen.arc(line, 0.04, k * 0.29, -0.36, 0.12, 0, Math.PI);
    pen.flat(print, -0.44, -0.16, 0.88, 0.08);
  },
  (pen, { base, print, spot, white, line }, wrong) => { // Tomatoes with dots; one is square
    pen.box(base, -0.48, -0.36, 0.96, 0.36, 0.02, 0.05);
    pen.line(line, 0.04, [-0.46, -0.18], [0.46, -0.18]);
    const at: readonly Dot[] = [[-0.26, -0.56], [0.26, -0.56], [0, -0.96]];
    at.forEach(([x, y], k) => {
      if (wrong && k === 2) {
        pen.box(print, x - 0.23, y - 0.2, 0.46, 0.42, 0.04, 0.05);
        dots(pen, white, x - 0.2, y - 0.16, 0.38, 0.36, 0.11, 0.3);
        pen.at(x, y - 0.22, 1, (p) => p.form(spot, starPath(5, 0.15, 0.05), 0.035));
      } else tomato(pen, print, spot, white, x, y, 0.26);
    });
  },
  (pen, { base, print, spot, white, line }, wrong) => { // Squeezy sauce; one has gone off
    if (wrong) {
      pen.blob(base, [[-0.1, -1.4], [0.08, -1.2], [0.36, -1.36], [0.34, -1.12], [0.56, -1.02], [0.3, -0.94], [0, -1], [-0.34, -0.9], [-0.3, -1.1], [-0.54, -1.2], [-0.24, -1.22]], 0.05);
      pen.ball(base, 0.44, -0.74, 0.07, 0.09, 0, 0.04);
    }
    pen.form(base, (c) => {
      c.moveTo(-0.14, -0.94);
      c.bezierCurveTo(-0.44, -0.78, -0.24, -0.5, -0.34, -0.02);
      c.lineTo(0.34, -0.02);
      c.bezierCurveTo(0.24, -0.5, 0.44, -0.78, 0.14, -0.94);
      c.closePath();
    }, 0.05);
    pen.poly(white, [[-0.17, -0.94], [0.17, -0.94], [0.05, -1.22], [-0.05, -1.22]], 0.05);
    pen.ball(white, 0, -0.44, 0.22, 0.24, 0, 0.045);
    if (wrong) face(pen, line, 0, -0.46, 0.2, true);
    else {
      pen.at(0, -0.44, 1, (p) => p.form(print, leafPath(0.32, 0.17), 0.035), -0.7);
      pen.at(0.02, -0.4, 1, (p) => p.form(spot, leafPath(0.24, 0.12), 0.035), 2.5);
    }
  },
];

/** A lobster that queues, waist up; two units high */
function lobster(pen: Pen, red: string, dark: string, line: string, white: string) {
  for (const s of [-1, 1]) {
    pen.curve(line, 0.05, [[s * 0.08, -1.5], [s * 0.3, -1.85], [s * 0.72, -1.95]]);
    pen.limb(red, [[s * 0.22, -0.95], [s * 0.6, -0.8], [s * 0.66, -1.12]], [0.09, 0.09, 0.08], 0.09);
    pen.at(s * 0.68, -1.2, 1, (p) => {
      p.form(red, (c) => {
        c.moveTo(-0.08, 0.12);
        c.bezierCurveTo(-0.34, -0.06, -0.3, -0.4, -0.08, -0.5);
        c.quadraticCurveTo(-0.12, -0.3, 0, -0.2);
        c.quadraticCurveTo(0.12, -0.34, 0.16, -0.48);
        c.bezierCurveTo(0.36, -0.3, 0.3, 0, 0.1, 0.12);
        c.closePath();
      }, 0.05);
    }, s * 0.2, s < 0);
    for (const y of [-0.62, -0.42]) pen.limb(red, [[s * 0.26, y], [s * 0.5, y + 0.1], [s * 0.54, y + 0.24]], [0.045, 0.04, 0.02], 0.08);
  }
  pen.form(red, (c) => {
    c.moveTo(0, -1.66);
    c.bezierCurveTo(0.4, -1.5, 0.4, -0.9, 0.3, -0.76);
    c.lineTo(0.34, 0.3);
    c.lineTo(-0.34, 0.3);
    c.lineTo(-0.3, -0.76);
    c.bezierCurveTo(-0.4, -0.9, -0.4, -1.5, 0, -1.66);
  }, 0.05);
  for (const y of [-0.76, -0.5, -0.24, 0.02]) pen.stroke(line, 0.045, (c) => {
    c.moveTo(-0.31, y);
    c.quadraticCurveTo(0, y + 0.14, 0.31, y);
  });
  dots(pen, dark, -0.16, -1.0, 0.34, 0.24, 0.12, 0.2);
  for (const s of [-1, 1]) {
    pen.ball(white, s * 0.14, -1.42, 0.1, 0.12, 0, 0.045);
    pen.disc(line, s * 0.14 + 0.03, -1.4, 0.04, 0.05);
  }
  pen.arc(line, 0.05, 0, -1.24, 0.12, 0.1 * Math.PI, 0.9 * Math.PI);
}

// scheme-mode: semantic — bg and foregrounds as loud flat inks, dark and pale for line and paper
export const popArtGroceryShelves: PatternGenerator = {
  name: 'pop-art-grocery-shelves',
  displayName: 'Pop Art Grocery Shelves',
  description:
    'A shop in loud flat inks: the same tin again and again, but one winks, a banana is a star, a soap box bursts with foam, every shelf hides one mistake, and between the shelves customers queue, a lobster with a basket too.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const packSize = getParam(options, paramDefs, 'packSize');
    const run = Math.round(getParam(options, paramDefs, 'repetition'));
    const punch = getParam(options, paramDefs, 'colourPunch');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.166, 24);
    const [slideX, slideY, firstPack, firstHue, strideRoll, packStride] = rolls(forkRand(rand), 6);
    const packAt = forkPlaces(rand);
    const queueAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.045);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    // Flat inks: weak ones are thinned with paper
    const inks = (single ? [0.3, 0.5, 0.7, 0.86].map((level) => toned(look, look.brights[0], level)) : look.brights).map((color) => lerpColor(lerpColor(ink, pale, 0.8), color, 0.25 + punch * 0.75));
    const hueStep = pick([1, 2, 3], strideRoll);
    const [wide, shelf, aisle] = [1.12 * packSize, 1.62 * packSize, 1.96];
    const period = shelf * 2 + aisle;
    const [offX, offY] = [(slideX - 0.5) * wide * 4, (slideY - 0.5) * period * 0.5 - aisle * 0.5];
    const printOf = (i: number): Print => {
      const at = (k: number) => inks[wrap(i * hueStep + k + Math.floor(firstHue * 7), inks.length)];
      const wall = at(0);
      const base = distinct(wall, [at(1), at(2), at(3), pale], 100);
      const print = distinct(base, [at(3), at(4), at(2), at(0), pale, ink], 100);
      const spot = distinct(print, [at(5), at(4), at(1), at(6), pale, ink], 100);
      return { base, print, spot: contrastRatio(spot, pale) > 1.25 ? spot : distinct(pale, [at(1), at(2), ink], 90), wall, white: pale, line: ink };
    };

    for (let band = Math.floor((-halfY - offY) / period) - 1; band * period + offY < halfY; band++) {
      const top = offY + band * period;
      for (const level of [0, 1]) {
        const floor = top + (level + 1) * shelf;
        if (floor < -halfY - 0.2 || floor - shelf > halfY) continue;
        const row = band * 2 + level;
        const shift = offX + wrap(row, 2) * wide * 0.5;
        for (let col = Math.floor((-halfX - shift) / wide) - 1; col * wide + shift < halfX + wide; col++) {
          const x = shift + (col + 0.5) * wide;
          const group = Math.floor((col + wrap(row * 3, run)) / run);
          const inGroup = wrap(col + wrap(row * 3, run), run);
          const print = printOf(col + row * 2);
          const goods = wrap((group + row * pick([3, 7], packStride)) + Math.floor(firstPack * PACKS.length), PACKS.length);
          if (goods === 1) print.base = distinct(print.wall, [near(look, 48, 0.78), pale, ink], 90);
          // One in every group is wrong
          const wrong = inGroup === Math.floor(packAt(row, group)() * run);
          pen.flat(print.wall, x - wide / 2, floor - shelf + (level ? 0.08 : 0), wide + 0.01, shelf);
          const dotted = wrap(col + row, 3) === 0;
          if (dotted || wrong) dots(pen, lerpColor(print.wall, wrong ? pale : ink, wrong ? 0.8 : 0.3), x - wide / 2, floor - shelf + 0.1, wide, shelf - 0.1, 0.16, 0.7);
          pen.line(ink, 0.05, [x - wide / 2, floor - shelf + 0.1], [x - wide / 2, floor]);
          pen.at(x, floor - 0.06, packSize, (p) => PACKS[goods](p, print, wrong, inGroup), 0, false, 0.05);
        }
        pen.box(pale, -halfX - 1, floor - 0.07, halfX * 2 + 2, 0.15, 0, 0.05);
        // Price tags carry shapes
        for (let col = Math.floor((-halfX - shift) / wide) - 1; col * wide + shift < halfX + wide; col++) {
          const print = printOf(col + row * 2 + 1);
          const x = shift + (col + 0.5) * wide;
          pen.box(print.base, x - 0.14, floor - 0.05, 0.28, 0.11, 0.02, 0.03);
          for (let k = 0; k <= wrap(col, 3); k++) pen.disc(ink, x - 0.07 + k * 0.07, floor + 0.005, 0.022);
        }
      }

      // The queue between the shelves, each guest on a sheet of its own
      const floor = top + period;
      if (floor < -halfY || floor - aisle > halfY) continue;
      const room = 1.86;
      const shift = offX * 0.7 + band * 0.6;
      for (let col = Math.floor((-halfX - shift) / room) - 1; col * room + shift < halfX + room; col++) {
        const x = shift + (col + 0.5) * room;
        const print = printOf(col * 2 + band + 3);
        const [kind, beast, tilt, hold, goodsRoll] = rolls(queueAt(band, col), 5);
        pen.box(print.wall, x - room / 2, floor - aisle + 0.08, room, aisle - 0.08, 0, 0.05);
        const area = (c: Ctx) => c.rect(x - room / 2 + 0.02, floor - aisle + 0.1, room - 0.04, aisle - 0.12);
        pen.clip(area, () => {
          if (wrap(col, 2)) dots(pen, lerpColor(print.wall, pale, 0.65), x - room / 2, floor - aisle, room, aisle, 0.17, 0.8);
          else for (let k = 0; k < 16; k += 2) pen.poly(lerpColor(print.wall, pale, 0.4), [[x, floor - 0.8], polar(2, (k / 16) * TAU, x, floor - 0.8), polar(2, ((k + 1) / 16) * TAU, x, floor - 0.8)], 0);
          const own = queueAt(band, col, 1);
          const wear = beast < 0.24 ? dressed(look, own, print.wall, pick(['cat', 'dog', 'pig', 'rabbit', 'crocodile', 'bear'] as const, beast * 4.1), inks) : wearOf(look, own, print.wall, inks);
          const slot = wrap(col + band * 2, 6);
          const basket = (p: Pen, size: number) => p.at(0, 0, size, (q) => {
            q.arc(ink, 0.07, 0, 0.16, 0.3, Math.PI, TAU);
            q.at(-0.14, 0.34, 0.42, (g) => PACKS[wrap(Math.floor(goodsRoll * 10), PACKS.length)](g, printOf(col + 5), false, 0), -0.12, false, 0.07);
            q.at(0.17, 0.32, 0.36, (g) => PACKS[wrap(Math.floor(goodsRoll * 10) + 3, PACKS.length)](g, printOf(col + 7), false, 0), 0.14, false, 0.08);
            q.poly(print.base, [[-0.42, 0.16], [0.42, 0.16], [0.32, 0.6], [-0.32, 0.6]], 0.07);
            for (const k of [-0.2, 0, 0.2]) q.line(ink, 0.04, [k * 1.1, 0.2], [k * 0.9, 0.56]);
          });
          if (slot === 4) {
            const red = distinct(print.wall, [near(look, 8, 0.5), ...inks, pale], 100);
            pen.at(x - 0.1, floor - 0.02, 0.92, (p) => lobster(p, red, deep(look, red, 0.4), ink, pale), (tilt - 0.5) * 0.1);
            pen.at(x + 0.5, floor - 0.86, 1, (p) => basket(p, 0.86));
            return;
          }
          if (slot === 1) {
            // The same dots as the tomatoes
            const tone = distinct(print.wall, [near(look, 8, 0.5), ...inks, pale], 100);
            Object.assign(wear, { top: tone, low: tone, trim: pale, cloth: 2, hat: 'straw', hatColor: distinct(print.wall, [tone, ink], 60), legs: 'skirt' });
          } else Object.assign(wear, { hat: pick(['none', 'none', 'cap', 'bobble', 'scarf', 'band', 'none', 'top'] as const, tilt), cloth: 1 + Math.floor(kind * 4) });
          const poses: readonly Pose[] = [
            { ...STANCES.show, face: 1, hands: [[-0.1, -0.5], [0.24, -0.62]] },
            { ...STANCES.wave, face: 0, hands: [[-0.2, -0.86], [0.24, -0.62]], mood: 'open' },
            { ...STANCES.think, hands: [[0.24, -0.62], [0.1, -0.79]] },
            { ...STANCES.show, face: -1, hands: [[-0.13, -0.5], [0.24, -0.62]], arms: [1, -1], mood: 'laugh' },
          ];
          const pose = pick(poses, hold);
          const cart = pose === poses[2] ? 0 : 1;
          const held = [null, null] as [((p: Pen) => void) | null, ((p: Pen) => void) | null];
          held[cart] = (p) => basket(p, 0.34);
          pen.at(x - 0.16, floor + 1.28, 2.95, (p) => drawPerson(p, wear, pose, { held }), 0, false, 0.019);
        });
        pen.stroke(ink, 0.05, area);
      }
    }
    ctx.restore();
  },
};
