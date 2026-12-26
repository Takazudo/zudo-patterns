import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'iceSize', label: 'Ice Size', min: 0.7, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dragonDesigns', label: 'Dragon Designs', min: 2, max: 7, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'helpers', label: 'Helpers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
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
  /** Another head, for animals in clothes. It has a radius of about one */
  mask?: (pen: Pen) => void;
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
    if (extra.mask) extra.mask(head);
    else drawHead(head, wear, face, mood);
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
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.3, -0.88]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  look: { hip: [-0.02, -0.46], neck: [0.03, -0.77], hands: [[0.12, -0.56], [0.17, -0.55]], feet: [[-0.08, 0], [0.06, 0]] },
  carry: { hip: [0, -0.45], neck: [-0.02, -0.77], hands: [[0.24, -0.62], [0.27, -0.58]], feet: [[-0.15, -0.01], [0.13, 0]] },
} satisfies Record<string, Pose>;

/** Puts a person on the ground at a place, `size` units tall */
const actor = (pen: Pen, wear: Wear, pose: Pose, x: number, y: number, size: number, mirror = false, extra?: Extras, turn = 0) => pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), turn, mirror, 0.024);

/** Rolls through a list so that neighbours differ */
const cycle = <T,>(list: readonly T[], serial: number, first: number): T => list[wrap(serial + Math.floor(first * list.length), list.length)];

// ── Tones of things ─────────

interface Tones {
  by: (level: number) => string;
  white: string;
  gold: string;
  wood: string;
  leaf: string;
  sea: string;
  red: string;
  pink: string;
  sand: string;
  earth: string;
  /** The darkest blue, for nights and holes */
  deep: string;
}

/** What wood, leaves and water look like in this palette */
function tonesOf(look: Look): Tones {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const tone = (hue: number, level: number, plain = level) => (single ? by(plain) : near(look, hue, level));
  return {
    by,
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.5),
    gold: tone(46, 0.72, 0.8),
    wood: tone(26, 0.44, 0.42),
    leaf: tone(140, 0.44, 0.5),
    sea: tone(205, 0.46, 0.4),
    red: tone(8, 0.5, 0.56),
    pink: tone(350, 0.72, 0.76),
    sand: tone(42, 0.84, 0.88),
    earth: tone(22, 0.3, 0.3),
    deep: single ? by(0.12) : lerpColor(near(look, 235, 0.22), ink, 0.3),
  };
}

/** The whole numbers whose places, `step` apart and moved by `off`, can show in the picture */
function places(half: number, off: number, step: number, margin = 0): number[] {
  const from = Math.ceil((-half - margin - off) / step);
  const to = Math.floor((half + margin - off) / step);
  return Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
}

interface Cave {
  look: Look;
  line: string;
  white: string;
  gold: string;
  wood: string;
  ice: readonly [string, string, string];
  red: string;
  pink: string;
}

/** Hangs from (0, 0), one long. Three flat sides, no more. */
function icicle(pen: Pen, { ice: [lit, mid, dark] }: Cave, x: number, y: number, long: number, wide: number, up = false) {
  pen.at(x, y, 1, (p) => {
    p.poly(mid, [[-wide / 2, 0], [wide / 2, 0], [0, long]]);
    p.facet(lit, [-wide / 2, 0], [-wide * 0.14, 0], [0, long * 0.97]);
    p.facet(dark, [wide * 0.2, 0], [wide / 2, 0], [0, long * 0.97]);
  }, up ? Math.PI : 0);
}

// ── Dragons. The jaw joint is at (0, 0), the mouth opens to the right, the head is about 1.3 long. ─────────

interface Hide {
  base: string;
  second: string;
  belly: string;
  horn: string;
  eye: string;
  design: number;
}

function scales(pen: Pen, { second, belly, design }: Hide) {
  for (let j = 0; j < 9; j++) for (let i = 0; i < 13; i++) {
    const [x, y] = [-0.95 + i * 0.17 + (j % 2) * 0.085, -0.85 + j * 0.17];
    if (design === 0) pen.arc(second, 0.03, x, y, 0.08, 0.1, Math.PI - 0.1);
    else if (design === 1) pen.facet(second, [x - 0.05, y], [x, y - 0.06], [x + 0.05, y], [x, y + 0.06]);
    else if (design === 2) pen.disc(second, x, y, 0.045);
    else if (design === 3) pen.flat(second, x - 0.06, y - 0.085, 0.07, 0.171);
    else if (design === 4) pen.line(second, 0.035, [x - 0.085, y + 0.04], [x, y - 0.04], [x + 0.085, y + 0.04]);
    else if (design === 5) pen.facet(j % 2 ? second : belly, [x - 0.06, y + 0.05], [x, y - 0.06], [x + 0.06, y + 0.05]);
    else pen.stroke(second, 0.022, (c) => c.rect(x - 0.05, y - 0.05, 0.1, 0.1));
  }
}

type DragonMood = 'brave' | 'giggle' | 'worry';

function drawDragon(pen: Pen, cave: Cave, hide: Hide, mood: DragonMood, size: number, gone: number) {
  const { look, line, white } = cave;
  const { base, belly, horn, eye } = hide;
  const upper: Dot[] = [[-1.5, -0.5], [-0.8, -0.52], [-0.34, -0.86], [0.12, -0.84], [0.36, -0.58], [0.8, -0.56], [1.12, -0.7], [1.36, -0.5], [1.34, -0.24], [1.1, -0.18], [0.6, -0.2], [0.2, -0.14], [-0.06, 0.02], [-0.4, 0.3], [-1.5, 0.5]];
  const lower: Dot[] = [[-0.7, -0.1], [-0.1, 0.16], [0.24, 0.36], [0.7, 0.42], [1.02, 0.36], [1.22, 0.44], [1.16, 0.62], [0.8, 0.74], [0.2, 0.7], [-0.3, 0.6], [-0.9, 0.62]];
  // The crest
  for (const [x, y, s, t] of [[-1.2, -0.5, 0.17, -0.1], [-0.86, -0.54, 0.2, -0.2], [-0.5, -0.76, 0.2, -0.4]]) pen.at(x, y, s, (p) => p.poly(horn, [[-0.7, 0.3], [-0.5, -1.2], [0.7, 0.2]]), t, false, 0.08);
  // Inside of the mouth
  pen.blob(lerpColor(cave.red, line, 0.45), [[-0.24, 0.1], [0.2, -0.24], [0.96, -0.26], [0.94, 0.46], [0.2, 0.5]]);
  pen.limb(cave.red, [[-0.06, 0.2], [0.3, 0.34], [0.72, 0.28], [1.02, 0.36], [1.2, 0.24]], [0.1, 0.14, 0.13, 0.1, 0.06]);
  pen.line(lerpColor(cave.red, line, 0.3), 0.025, [0.1, 0.27], [0.5, 0.3], [0.86, 0.29]);
  // Teeth below, then the jaw in front of them
  for (const [i, x] of [0.36, 0.62, 0.88, 1.1].entries()) if (i !== gone - 4) icicle(pen, cave, x, 0.44, (0.2 + (i % 2) * 0.05) * size, 0.14 * size, true);
  pen.blob(base, lower);
  pen.clip((c) => traceSmooth(c, lower), () => {
    pen.blob(belly, [[-1, 0.5], [0.2, 0.56], [1.3, 0.54], [1.2, 0.9], [-1, 0.9]], 0);
    for (let i = 0; i < 9; i++) pen.line(lerpColor(belly, line, 0.25), 0.02, [-0.7 + i * 0.22, 0.54], [-0.74 + i * 0.22, 0.8]);
  });
  for (const [i, x] of [0.26, 0.5, 0.74, 1, 1.22].entries()) if (i !== gone) icicle(pen, cave, x, -0.22, (0.3 - (i % 2) * 0.08) * size, 0.17 * size);
  pen.blob(base, upper);
  pen.clip((c) => traceSmooth(c, upper), () => {
    scales(pen, hide);
    pen.blob(belly, [[-1.6, 0.26], [-0.7, 0.22], [-0.3, 0.12], [-0.3, 0.6], [-1.6, 0.6]], 0);
  });
  pen.curve(deep(look, base, 0.6), 0.02, [[-0.06, 0.02], [0.2, -0.14], [0.6, -0.2], [1.1, -0.18]]);
  // A plain field for the face
  pen.blob(base, [[0.0, -0.78], [0.3, -0.64], [0.36, -0.4], [0.14, -0.28], [-0.14, -0.38], [-0.2, -0.66]], 0);
  // Horn and ear
  pen.limb(horn, [[-0.18, -0.76], [-0.4, -1.02], [-0.76, -1.06]], [0.11, 0.075, 0.015]);
  pen.blob(belly, [[-0.3, -0.5], [-0.62, -0.62], [-0.86, -0.46], [-0.62, -0.32], [-0.34, -0.36]]);
  // He may not laugh
  if (mood === 'giggle') {
    pen.arc(distinct(base, [line, white], 90), 0.05, 0.1, -0.48, 0.13, Math.PI * 1.1, Math.PI * 1.9);
    pen.disc(cave.pink, 0.02, -0.3, 0.11, 0.07);
    pen.limb(cave.ice[0], [[0.27, -0.42], [0.3, -0.3]], [0.02, 0.045]);
  } else {
    pen.ball(eye, 0.1, -0.52, 0.16, 0.165);
    pen.disc(line, mood === 'worry' ? 0.16 : 0.18, mood === 'worry' ? -0.45 : -0.52, 0.055, 0.1);
    pen.disc(white, mood === 'worry' ? 0.13 : 0.15, -0.55, 0.025);
    pen.limb(deep(look, base, 0.25), mood === 'worry' ? [[-0.1, -0.68], [0.26, -0.78]] : [[-0.1, -0.76], [0.28, -0.66]], [0.045, 0.04]);
  }
  pen.disc(line, 1.18, -0.52, 0.055, 0.035, 0.4);
  pen.disc(cave.pink, -0.12, -0.12, 0.1, 0.06, -0.5);
}

function ladder(pen: Pen, wood: string, from: Dot, to: Dot, wide = 0.07) {
  const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const long = Math.hypot(to[1] - from[1], to[0] - from[0]);
  const edge = deep(pen.look, wood, 0.72);
  pen.at(from[0], from[1], 1, (p) => {
    for (const [c, w] of [[edge, 0.036], [wood, 0.02]] as const) {
      for (let i = 1; i < long / 0.075; i++) p.line(c, w * 0.8, [i * 0.075, -wide], [i * 0.075, wide]);
      for (const s of [-1, 1]) p.line(c, w, [0, s * wide], [long, s * wide]);
    }
  }, angle);
}

/** A long scarf that hangs from the neck */
const scarf = (first: string, second: string) => (p: Pen) => {
  p.limb(first, [[0.03, 0.02], [-0.12, 0.08], [-0.2, 0.22]], [0.035, 0.035, 0.04]);
  for (const [x, y] of [[-0.1, 0.07], [-0.18, 0.17]]) p.line(second, 0.03, [x - 0.02, y - 0.03], [x + 0.03, y + 0.03]);
  p.limb(first, [[-0.075, 0.0], [0, 0.025], [0.075, 0.0]], [0.036, 0.04, 0.036]);
};

// scheme-mode: semantic — cold tones of the palette for the cave, foregrounds for the dragons, warm ones for tongues and lamps
export const icicleDentistDragon: PatternGenerator = {
  name: 'icicle-dentist-dragon',
  displayName: 'Icicle Dentist Dragon',
  description:
    'The dragon has icicles for teeth and the dentist wears a scarf: nobody may make him laugh or the roof will thaw, a knight holds the lamp, and one icicle is kept for the lemonade.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const iceSize = getParam(options, paramDefs, 'iceSize');
    const dragonDesigns = getParam(options, paramDefs, 'dragonDesigns');
    const helpers = getParam(options, paramDefs, 'helpers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.44, 84);
    const [slideX, slideY, firstDesign, firstColor, firstScene] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY, line, paints } = openStage(ctx, options, look, unit, 0.012);
    const { by, white, gold, wood, red, pink } = tonesOf(look);

    const blue = (level: number) => (single ? by(level) : near(look, 212, level));
    const wall = blue(night ? 0.26 : 0.5);
    const back = lerpColor(blue(night ? 0.34 : 0.62), pale, night ? 0 : 0.12);
    const snow = single ? by(night ? 0.62 : 0.94) : lerpColor(blue(0.86), white, night ? 0.2 : 0.7);
    const cave: Cave = {
      look, line, white, gold, wood, red, pink,
      ice: [lerpColor(white, blue(0.9), 0.1), lerpColor(blue(0.82), white, 0.35), lerpColor(blue(0.66), white, 0.12)],
    };
    const coats = [...paints, white];
    const across = 2.16;
    const down = 1.24;
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down * 0.7];
    const S = 0.44;

    for (const row of places(halfY, offY, down, 1)) {
      const floor = row * down + offY + 0.56;
      const shift = wrap(row, 2) * across * 0.5 + offX;
      const top = floor - down + 0.14;
      pen.flat(wall, -halfX - 0.1, top, halfX * 2 + 0.2, down);
      const cols = places(halfX, shift, across, 1.4);
      for (const col of cols) {
        // Each lies in its own hollow
        const x = col * across + shift;
        pen.form(back, (c) => {
          c.moveTo(x - 0.94, floor);
          c.bezierCurveTo(x - 1.08, floor - 0.9, x - 0.7, floor - 1.08, x + 0.06, floor - 1.06);
          c.bezierCurveTo(x + 0.84, floor - 1.08, x + 1.06, floor - 0.8, x + 0.96, floor);
          c.closePath();
        }, 0);
        for (const [dx, dy, r] of [[-1.08, -0.5, 0.09], [-1.02, -0.72, 0.05], [-1.1, -0.26, 0.06]]) pen.facet(lerpColor(wall, white, 0.2), [x + dx, floor + dy - r], [x + dx + r, floor + dy], [x + dx, floor + dy + r], [x + dx - r * 0.7, floor + dy]);
      }
      // Bold ice from the roof
      for (const i of places(halfX, offX, 0.27, 0.2)) {
        const [long, wide] = rolls(placeAt(row, i, 5), 2);
        icicle(pen, cave, i * 0.27 + offX, top - 0.02, (0.13 + long * 0.17) * iceSize, (0.13 + wide * 0.08) * iceSize);
      }
      pen.flat(snow, -halfX - 0.1, floor - 0.04, halfX * 2 + 0.2, 0.2);

      for (const col of cols) {
        const x = col * across + shift;
        const own = rolls(placeAt(row, col), 14);
        const mirror = wrap(col + row, 2) === 1;
        const serial = col + row * 2;
        const base = distinct(back, [cycle(paints, serial, firstColor), ...paints, ink], 90);
        const hide: Hide = {
          base,
          second: distinct(base, [cycle(paints, serial + 2, firstColor), gold, white, ink], 85),
          belly: distinct(base, [single ? by(0.86) : lerpColor(gold, white, 0.5), ink], 70),
          horn: distinct(back, [single ? by(0.7) : gold, white, ink], 70),
          eye: single ? white : lerpColor(gold, white, 0.25),
          design: wrap(serial + Math.floor(firstDesign * 7), 7) % dragonDesigns,
        };
        const scene = wrap(serial + Math.floor(firstScene * 4), 4);
        const mood: DragonMood = scene === 1 ? 'giggle' : scene === 2 ? 'worry' : own[0] < 0.5 ? 'brave' : 'giggle';
        const wearFor = (k: number, hat: Hat) => {
          const wear = wearOf(look, placeAt(row, col, k), back, coats);
          return { ...wear, hat, legs: wear.legs === 'skirt' ? ('skirt' as const) : ('trousers' as const), sleeve: 0.95 };
        };
        pen.at(x, 0, 1, (p) => {
          p.at(-0.3, floor - 0.5, 0.68, (q) => drawDragon(q, cave, hide, mood, 0.7 + iceSize * 0.42, scene === 3 ? 4 : 9), 0, false, 0.018);
          const come = (k: number) => own[4 + k] < helpers;
          const stand = (k: number, hat: Hat, pose: Pose, px: number, py: number, extra?: Extras, flip = false, wear: Wear = wearFor(k, hat)) => {
            if (come(k)) actor(p, wear, pose, px, floor + py, S, flip, extra);
          };
          // The dentist, in a white coat and with a scarf, stands in the mouth or on a ladder
          const doctor = wearFor(1, 'none');
          const dress: Wear = { ...doctor, top: distinct(back, [white, ink], 60), low: distinct(back, [white, ink], 60), cloth: 0, legs: 'trousers' };
          const wool = scarf(distinct(dress.top, [red, ink], 60), white);
          const mirrorTool = (q: Pen) => {
            q.line(line, 0.03, [0, 0], [-0.08, -0.16]);
            q.ball(cave.ice[1], -0.1, -0.21, 0.055, undefined, 0, 0.02);
          };
          const brush = (q: Pen) => {
            q.line(red, 0.045, [0.04, 0.05], [-0.22, -0.14]);
            q.box(white, -0.3, -0.25, 0.1, 0.09, 0.02);
          };
          const lampOf = (q: Pen) => {
            q.disc(withAlpha(single ? white : gold, 0.4), 0, -0.2, 0.26);
            q.box(gold, -0.06, -0.3, 0.12, 0.18, 0.03);
            q.disc(white, 0, -0.2, 0.035, 0.05);
            q.line(line, 0.025, [0, -0.1], [0, 0.02]);
          };
          if (scene === 0 || scene === 3) {
            ladder(p, wood, [0.92, floor], [0.66, floor - 0.5]);
            stand(1, 'none', { hip: [0.04, -0.44], neck: [-0.03, -0.75], hands: [[-0.3, -0.72], [-0.28, -0.98]], feet: [[-0.05, 0], [0.09, 0.1]], face: -1, arms: [-1, -1], mood: 'open' }, 0.72, -0.34, { chest: wool, held: [mirrorTool, scene === 0 ? brush : null] }, false, dress);
          } else {
            stand(1, 'none', { hip: [0.02, -0.4], neck: [0.04, -0.7], hands: [[-0.24, -0.6], [0.24, -0.9]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'smile', arms: [1, -1] }, 0.12, -0.3, { chest: wool, held: [null, brush] }, false, dress);
            ladder(p, wood, [0.76, floor], [0.5, floor - 0.27]);
          }
          // The knight holds the lamp
          const steel = distinct(back, [single ? by(0.86) : lerpColor(ink, white, 0.84), lerpColor(ink, white, 0.5), ink], 45);
          const knight: Wear = { ...wearFor(2, 'helmet'), top: steel, low: lerpColor(steel, ink, 0.18), hatColor: steel, cloth: 3, trim: distinct(steel, [cycle(paints, serial + 1, firstColor), ink], 80), legs: 'trousers' };
          stand(2, 'helmet', { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.24, -0.92]], feet: [[-0.07, 0], [0.07, 0]], arms: [1, 1], face: 1 }, scene === 2 ? 0.88 : 0.5, 0.05, { held: [null, lampOf], head: (h) => {
            h.limb(red, [[0, -1.4], [-0.5, -1.9], [-1.1, -1.5]], [0.12, 0.24, 0.1]);
          } }, scene !== 2, knight);
          if (scene === 3) {
            // One is kept for the lemonade
            stand(3, 'straw', { hip: [0, -0.45], neck: [0, -0.77], hands: [[0.2, -0.56], [0.3, -0.52]], feet: [[-0.08, 0], [0.09, 0]], mood: 'smile' }, 0.22, 0.05, { held: [null, (q) => {
              q.poly(single ? by(0.75) : lerpColor(gold, white, 0.3), [[-0.09, -0.12], [0.11, -0.12], [0.08, 0.08], [-0.06, 0.08]]);
              q.line(red, 0.02, [0.05, 0.02], [0.12, -0.24]);
              q.poly(cave.ice[1], [[-0.05, -0.08], [-0.07, -0.26], [0.02, -0.24]]);
            }] });
          } else if (scene === 1) {
            // Shh, no jokes
            stand(3, 'bobble', { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.16, -0.5], [0.05, -0.84]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'open', arms: [1, -1] }, 0.92, 0.05);
          } else if (scene === 2) {
            stand(3, 'cap', { hip: [0.02, -0.42], neck: [0.08, -0.72], hands: [[0.2, -0.4], [0.24, -0.44]], feet: [[-0.1, 0], [0.12, 0]], mood: 'puff' }, 0.42, 0.05, { held: [null, (q) => {
              q.poly(wood, [[-0.08, -0.1], [0.14, -0.1], [0.11, 0.1], [-0.05, 0.1]]);
              q.disc(cave.ice[1], 0.03, -0.1, 0.1, 0.03);
            }] });
          } else stand(3, 'scarf', { ...STANCES.look, hands: [[0.12, -0.6], [0.2, -0.62]] }, 0.22, 0.05, { held: [null, (q) => {
            q.box(white, -0.1, -0.12, 0.2, 0.17, 0.02);
            q.line(red, 0.02, [-0.06, -0.06], [0.05, -0.06]);
            q.line(red, 0.02, [-0.06, 0], [0.02, 0]);
          }] });
        }, 0, mirror);
      }
      // A frozen pillar between two backs
      for (const col of cols) if (wrap(col + row, 2) === 0) {
        const x = col * across + shift - across / 2;
        const side = (s: number): Dot[] => [[x + s * 0.3, top - 0.02], [x + s * 0.17, top + 0.24], [x + s * 0.13, floor - 0.42], [x + s * 0.2, floor - 0.16], [x + s * 0.36, floor + 0.02]];
        pen.poly(cave.ice[1], [...side(-1), ...side(1).reverse()]);
        pen.facet(cave.ice[0], ...side(-1), [x - 0.06, floor + 0.02], [x - 0.02, floor - 0.42], [x - 0.08, top]);
        pen.facet(cave.ice[2], ...side(1), [x + 0.14, floor + 0.02], [x + 0.06, floor - 0.42], [x + 0.12, top]);
      }
      // Ice stands up from the snow too
      for (const col of cols) if (wrap(col + row, 2) === 0) {
        const x = col * across + shift + across / 2;
        for (const [dx, long] of [[-0.12, 0.16], [0, 0.25], [0.11, 0.13]]) icicle(pen, cave, x + dx, floor + 0.06, long * iceSize, 0.13 * iceSize, true);
      }
      pen.flat(lerpColor(snow, wall, 0.4), -halfX - 0.1, floor + 0.1, halfX * 2 + 0.2, 0.05);
    }
    ctx.restore();
  },
};
