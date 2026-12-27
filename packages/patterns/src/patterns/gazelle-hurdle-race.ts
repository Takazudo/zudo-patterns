import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'animalSize', label: 'Animal Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'jumpArcs', label: 'Jump Arcs', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'onlookers', label: 'Onlookers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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

/** The same clothes on a child: no beard and no grey hair */
const young = (look: Look, wear: Wear): Wear => ({ ...wear, child: true, style: wear.style === 6 ? 7 : wear.style, hair: look.hairs.includes(wear.hair) ? wear.hair : distinct(wear.skin, look.hairs, 60), build: Math.min(wear.build, 1.1) });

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

// ── Heads of animals in clothes, from the front, with a radius of one ─────────

interface Fur {
  kind: 'bear' | 'goat' | 'mole' | 'fox' | 'rabbit' | 'bull' | 'hyena' | 'lion' | 'monkey' | 'mouse';
  coat: string;
  /** Muzzle and belly */
  face: string;
  /** Manes, marks and the inside of ears */
  mark: string;
}

function furHead(pen: Pen, { kind, coat, face, mark }: Fur, mood: Mood = 'smile') {
  const { look } = pen;
  const dark = distinct(coat, [look.ink, look.pale], 90);
  const nose = distinct(face, [look.ink, look.pale], 90);
  if (kind === 'lion') for (let i = 0; i < 12; i++) pen.ball(mark, ...polar(1.02, (i * TAU) / 12, 0, 0.02), 0.42);
  if (kind === 'hyena') for (const [x, y] of [[-0.3, -1.02], [0, -1.16], [0.3, -1.02]]) pen.ball(mark, x, y, 0.3);
  for (const s of [-1, 1]) {
    if (kind === 'goat') {
      pen.limb(lerpColor(look.pale, look.ink, 0.25), [[s * 0.34, -0.74], [s * 0.62, -1.3], [s * 1.12, -1.44]], [0.2, 0.15, 0.05]);
      pen.blob(coat, [[s * 0.7, -0.42], [s * 1.3, -0.4], [s * 1.62, -0.04], [s * 1.14, 0.06], [s * 0.74, -0.08]]);
    } else if (kind === 'bull') {
      pen.limb(lerpColor(look.pale, look.ink, 0.06), [[s * 0.6, -0.66], [s * 1.24, -0.86], [s * 1.36, -1.52]], [0.24, 0.19, 0.04]);
      pen.blob(coat, [[s * 0.8, -0.36], [s * 1.36, -0.4], [s * 1.6, -0.1], [s * 1.1, 0.08]]);
    } else if (kind === 'fox' || kind === 'hyena') {
      pen.poly(coat, [[s * 0.24, -0.8], [s * 0.86, -1.5], [s * 1.02, -0.3]]);
      pen.facet(mark, [s * 0.5, -0.86], [s * 0.82, -1.18], [s * 0.86, -0.6]);
    } else if (kind === 'rabbit') {
      pen.ball(coat, s * 0.38, -1.4, 0.26, 0.72, s * 0.16);
      pen.disc(mark, s * 0.38, -1.36, 0.12, 0.5, s * 0.16);
    } else if (kind !== 'mole') {
      const r = kind === 'mouse' ? 0.6 : kind === 'monkey' ? 0.36 : 0.36;
      const [x, y] = kind === 'monkey' ? [1, 0] : [0.76, -0.76];
      pen.ball(coat, s * x, y, r);
      pen.disc(mark, s * x, y, r * 0.58);
    }
  }
  if (kind === 'bull') pen.blob(coat, [[0, -0.98], [0.76, -0.76], [0.84, 0], [0.62, 0.62], [0.6, 1.02], [0, 1.2], [-0.6, 1.02], [-0.62, 0.62], [-0.84, 0], [-0.76, -0.76]]);
  else if (kind === 'goat') pen.blob(coat, [[0, -0.98], [0.72, -0.72], [0.76, 0], [0.42, 0.78], [0, 1.06], [-0.42, 0.78], [-0.76, 0], [-0.72, -0.72]]);
  else pen.ball(coat, 0, 0, 1, 0.94);
  let my = 0.4;
  if (kind === 'bull') {
    pen.ball(face, 0, 0.72, 0.66, 0.46);
    for (const s of [-1, 1]) pen.disc(nose, s * 0.24, 0.6, 0.1, 0.12);
    for (const [x, y] of [[-0.3, -0.92], [0, -0.98], [0.3, -0.92]]) pen.ball(mark, x, y, 0.27);
    my = 0.86;
  } else if (kind === 'mole') {
    pen.ball(face, 0, 0.34, 0.52, 0.44);
    pen.ball(mark, 0, 0.16, 0.26, 0.2);
    my = 0.44;
  } else if (kind === 'fox') {
    pen.clip((c) => c.ellipse(0, 0, 1, 0.94, 0, 0, TAU), () => {
      for (const s of [-1, 1]) pen.disc(face, s * 0.62, 0.52, 0.56, 0.5);
    });
    pen.disc(nose, 0, 0.28, 0.16, 0.13);
    my = 0.48;
  } else if (kind === 'monkey') {
    for (const s of [-1, 1]) pen.disc(face, s * 0.32, -0.12, 0.4, 0.42);
    pen.disc(face, 0, 0.4, 0.66, 0.44);
    for (const s of [-1, 1]) pen.disc(nose, s * 0.1, 0.2, 0.05, 0.04);
    my = 0.46;
  } else {
    pen.disc(face, 0, kind === 'goat' ? 0.62 : 0.4, kind === 'goat' ? 0.34 : 0.5, 0.36);
    pen.disc(kind === 'rabbit' || kind === 'mouse' ? mark : nose, 0, kind === 'goat' ? 0.46 : 0.22, 0.17, 0.12);
    my = kind === 'goat' ? 0.68 : 0.46;
    if (kind === 'goat') pen.limb(face, [[0, 0.98], [0.04, 1.5]], [0.2, 0.03]);
    if (kind === 'hyena') for (const [x, y] of [[-0.6, -0.4], [0.6, -0.4], [-0.76, 0.1], [0.76, 0.1]]) pen.disc(mark, x, y, 0.1);
  }
  const under = kind === 'monkey' ? nose : dark;
  for (const s of [-1, 1]) {
    const [x, y] = [s * (kind === 'monkey' ? 0.32 : 0.42), kind === 'bull' || kind === 'goat' ? -0.16 : -0.12];
    if (mood === 'laugh' || mood === 'shut') pen.arc(under, 0.11, x, y + 0.06, 0.16, Math.PI * 1.1, Math.PI * 1.9);
    else if (mood === 'sleep' || kind === 'mole') pen.arc(under, 0.1, x, y - 0.06, 0.15, Math.PI * 0.1, Math.PI * 0.9);
    else pen.disc(under, x, y, 0.11, 0.15);
  }
  if (mood === 'laugh' || mood === 'open') pen.disc(nose, 0, my + 0.12, mood === 'laugh' ? 0.24 : 0.14, 0.16);
  else pen.arc(nose, 0.09, 0, my - 0.14, 0.24, 0.2 * Math.PI, 0.8 * Math.PI);
}

// ── Gazelles. The middle of the body is at (0, 0), from chest to tail it is about 0.8 long. They jump to the right. ─────────

interface Coat {
  back: string;
  band: string;
  belly: string;
  horn: string;
  line: string;
}
interface Leap {
  tilt: number;
  /** Knee and hoof of the front legs, then of the hind legs */
  fore: readonly [Dot, Dot, Dot, Dot];
  hind: readonly [Dot, Dot, Dot, Dot];
  neck: Dot;
  head: number;
}

/** Eight ways to jump */
const LEAPS: readonly Leap[] = [
  { tilt: -0.3, fore: [[0.5, 0.12], [0.42, 0.28], [0.56, 0.06], [0.5, 0.24]], hind: [[-0.5, 0.24], [-0.68, 0.44], [-0.44, 0.28], [-0.6, 0.5]], neck: [0.5, -0.4], head: 0.25 },
  { tilt: 0, fore: [[0.56, 0.06], [0.8, 0.02], [0.52, 0.12], [0.76, 0.12]], hind: [[-0.54, 0.1], [-0.8, 0.12], [-0.5, 0.16], [-0.76, 0.24]], neck: [0.54, -0.36], head: 0.1 },
  { tilt: 0.24, fore: [[0.5, 0.16], [0.7, 0.32], [0.46, 0.2], [0.6, 0.4]], hind: [[-0.5, 0.0], [-0.72, -0.1], [-0.46, 0.08], [-0.7, 0.02]], neck: [0.5, -0.38], head: -0.1 },
  { tilt: -0.1, fore: [[0.46, 0.16], [0.3, 0.26], [0.42, 0.18], [0.24, 0.24]], hind: [[-0.16, 0.24], [-0.36, 0.3], [-0.1, 0.24], [-0.28, 0.34]], neck: [0.42, -0.46], head: 0.2 },
  { tilt: -0.5, fore: [[0.54, 0.04], [0.64, 0.18], [0.5, 0.1], [0.52, 0.26]], hind: [[-0.38, 0.3], [-0.42, 0.56], [-0.32, 0.3], [-0.34, 0.58]], neck: [0.52, -0.34], head: 0.45 },
  { tilt: 0, fore: [[0.3, 0.24], [0.3, 0.46], [0.24, 0.24], [0.22, 0.46]], hind: [[-0.3, 0.24], [-0.28, 0.46], [-0.24, 0.24], [-0.2, 0.46]], neck: [0.34, -0.5], head: 0 },
  { tilt: 0.1, fore: [[0.56, 0.02], [0.78, 0.1], [0.44, 0.18], [0.32, 0.32]], hind: [[-0.52, 0.18], [-0.72, 0.3], [-0.3, 0.26], [-0.46, 0.42]], neck: [0.36, -0.46], head: -0.3 },
  { tilt: -0.2, fore: [[0.44, 0.2], [0.5, 0.42], [0.48, 0.16], [0.58, 0.36]], hind: [[-0.56, 0.12], [-0.8, 0.02], [-0.52, 0.18], [-0.78, 0.12]], neck: [0.46, -0.44], head: 0.1 },
];

function gazelle(pen: Pen, { back, band, belly, horn, line }: Coat, { tilt, fore, hind, neck, head }: Leap, proud: boolean) {
  pen.at(0, 0, 1, (p) => {
    const far = deep(p.look, back, 0.25);
    const leg = (color: string, from: Dot, knee: Dot, hoof: Dot, thick: number) => {
      p.limb(color, [from, knee, hoof], [thick, 0.026, 0.017]);
      p.limb(line, [between(knee, hoof, 0.86), hoof], [0.022, 0.02], 0);
    };
    leg(far, [0.26, 0.04], fore[0], fore[1], 0.05);
    leg(far, [-0.28, 0.02], hind[0], hind[1], 0.075);
    p.limb(line, [[-0.38, -0.08], [-0.47, -0.12], [-0.5, -0.03]], [0.026, 0.026, 0.012], 0);
    p.limb(back, [[0.28, -0.04], [mix(0.28, neck[0], 0.55) + 0.02, mix(-0.04, neck[1], 0.5)], neck], [0.115, 0.06, 0.05]);
    const body: Dot[] = [[-0.4, -0.08], [-0.26, -0.17], [0, -0.13], [0.22, -0.16], [0.38, -0.06], [0.32, 0.1], [0.1, 0.13], [-0.14, 0.08], [-0.34, 0.1]];
    p.blob(back, body);
    p.clip((c) => traceSmooth(c, body), () => {
      p.limb(belly, [[-0.4, 0.14], [0, 0.13], [0.4, 0.12]], [0.05, 0.075, 0.07], 0);
      p.limb(band, [[-0.36, 0.02], [0, 0.02], [0.36, 0.0]], [0.02, 0.045, 0.035], 0);
      p.disc(belly, -0.42, 0, 0.06, 0.1);
    });
    leg(back, [0.28, 0.05], fore[2], fore[3], 0.055);
    leg(back, [-0.28, 0.02], hind[2], hind[3], 0.085);
    // Head, ear and ringed horns
    p.at(neck[0], neck[1], 1, (h) => {
      for (const [dx, tone] of [[0.05, deep(h.look, horn, 0.3)], [0, horn]] as const) {
        const points: Dot[] = [[dx, -0.05], [dx - 0.06, -0.2], [dx - 0.03, -0.34], [dx + 0.05, -0.44]];
        h.limb(tone, points, [0.026, 0.024, 0.018, 0.006]);
        if (!dx && h.pixel > 60) for (const [x, y] of [[-0.032, -0.12], [-0.056, -0.19], [-0.052, -0.26]]) h.line(line, 0.012, [x - 0.02, y + 0.008], [x + 0.02, y - 0.008]);
      }
      h.blob(back, [[-0.03, -0.02], [-0.16, -0.08], [-0.24, -0.03], [-0.14, 0.03]]);
      h.blob(back, [[-0.05, 0.04], [-0.04, -0.07], [0.05, -0.085], [0.16, -0.01], [0.24, 0.05], [0.21, 0.095], [0.08, 0.08]]);
      h.limb(belly, [[0.06, -0.045], [0.18, 0.025]], [0.016, 0.014], 0);
      h.limb(band, [[0.07, 0.005], [0.17, 0.055]], [0.012, 0.012], 0);
      h.disc(line, 0.225, 0.055, 0.018);
      if (proud) h.arc(line, 0.016, 0.055, -0.01, 0.024, Math.PI * 1.1, Math.PI * 1.9);
      else h.disc(line, 0.055, -0.018, 0.018, 0.021);
    }, head);
  }, tilt);
}

// ── What stands still, on y = 0 and about one wide ─────────

interface Plain {
  look: Look;
  line: string;
  white: string;
  gold: string;
  leaf: string;
  wood: string;
  red: string;
  clay: string;
  paints: readonly string[];
}

const HURDLES: readonly ((pen: Pen, plain: Plain, color: string) => void)[] = [
  // The tortoise, for the third time
  (pen, { leaf, gold, line, look }, color) => {
    const skin = lerpColor(leaf, gold, 0.45);
    for (const x of [-0.26, 0.22]) pen.limb(skin, [[x, -0.14], [x + 0.02, -0.03]], [0.08, 0.075]);
    pen.limb(skin, [[0.36, -0.16], [0.52, -0.26], [0.6, -0.36]], [0.08, 0.06, 0.09]);
    pen.disc(line, 0.64, -0.38, 0.02, 0.025);
    pen.line(line, 0.02, [0.58, -0.45], [0.67, -0.43]);
    pen.line(line, 0.02, [0.62, -0.3], [0.68, -0.31]);
    const shell = (c: Ctx) => {
      c.moveTo(-0.46, -0.12);
      c.bezierCurveTo(-0.42, -0.62, 0.38, -0.62, 0.42, -0.12);
      c.closePath();
    };
    pen.form(color, shell);
    pen.clip(shell, () => {
      for (const x of [-0.3, -0.02, 0.26]) pen.poly(light(look, color, 0.45), [[x - 0.1, -0.2], [x - 0.05, -0.36], [x + 0.06, -0.36], [x + 0.1, -0.2]], 0.015);
    });
    pen.box(gold, -0.5, -0.15, 0.96, 0.07, 0.03);
  },
  // A stone that has seen it all
  (pen, { line, white, look }) => {
    const stone = lerpColor(line, white, 0.62);
    pen.blob(stone, [[-0.44, 0], [-0.4, -0.3], [-0.1, -0.48], [0.26, -0.42], [0.46, -0.16], [0.42, 0]]);
    pen.blob(light(look, stone, 0.5), [[-0.3, -0.26], [-0.08, -0.4], [0.16, -0.36], [-0.1, -0.28]], 0);
    for (const s of [-1, 1]) pen.line(line, 0.022, [0.05 + s * 0.13 - 0.04, -0.2], [0.05 + s * 0.13 + 0.04, -0.2]);
    pen.line(line, 0.022, [0, -0.09], [0.1, -0.09]);
  },
  // A log
  (pen, { wood, gold, look }) => {
    pen.box(wood, -0.46, -0.28, 0.92, 0.28, 0.13);
    for (const [y, a] of [[-0.19, -0.2], [-0.1, 0]]) pen.line(deep(look, wood, 0.4), 0.02, [a, y], [a + 0.3, y]);
    pen.ball(gold, 0.4, -0.14, 0.1, 0.14);
    pen.stroke(wood, 0.02, (c) => c.ellipse(0.4, -0.14, 0.05, 0.07, 0, 0, TAU));
    pen.limb(wood, [[-0.16, -0.26], [-0.24, -0.44]], [0.05, 0.035]);
  },
  // An anthill with stripes
  (pen, { clay, look }) => {
    pen.form(clay, (c) => {
      c.moveTo(-0.32, 0);
      c.quadraticCurveTo(-0.22, -0.3, -0.12, -0.62);
      c.quadraticCurveTo(0, -0.72, 0.08, -0.5);
      c.quadraticCurveTo(0.14, -0.62, 0.2, -0.4);
      c.quadraticCurveTo(0.24, -0.16, 0.36, 0);
      c.closePath();
    });
    for (const [x, y] of [[-0.06, -0.4], [0.08, -0.26], [-0.12, -0.16]]) pen.disc(deep(look, clay, 0.5), x, y, 0.035, 0.05);
  },
  // Out of habit, where nothing is
  () => undefined,
];

/** The hyena keeps the time. It sits on y = 0 and is about 0.9 high. */
function hyena(pen: Pen, { look, line, white, gold, wood }: Plain, scarf: string) {
  const coat = lerpColor(gold, wood, 0.35);
  const fur: Fur = { kind: 'hyena', coat, face: light(look, coat, 0.5), mark: lerpColor(wood, line, 0.5) };
  pen.limb(coat, [[-0.2, -0.05], [-0.34, -0.08], [-0.4, -0.22]], [0.03, 0.035, 0.05]);
  const body: Dot[] = [[-0.12, -0.56], [0.12, -0.56], [0.2, -0.24], [0.19, 0], [-0.19, 0], [-0.22, -0.24]];
  pen.blob(coat, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    for (const [x, y] of [[-0.13, -0.36], [0.12, -0.32], [-0.1, -0.16], [0.13, -0.14], [0, -0.26]]) pen.disc(fur.mark, x, y, 0.03, 0.025);
  });
  for (const s of [-1, 1]) pen.ball(coat, s * 0.13, -0.02, 0.09, 0.05);
  pen.limb(coat, [[-0.12, -0.42], [-0.2, -0.26], [-0.08, -0.2]], [0.05, 0.04, 0.035]);
  pen.at(0, -0.7, 0.2, (p) => furHead(p, fur, 'open'), 0.08, false, 0.1);
  pen.limb(scarf, [[-0.13, -0.53], [0, -0.48], [0.13, -0.53]], [0.035, 0.04, 0.035]);
  // The watch
  pen.limb(coat, [[0.12, -0.42], [0.24, -0.36], [0.3, -0.5]], [0.05, 0.04, 0.035]);
  pen.box(gold, 0.28, -0.75, 0.06, 0.06, 0.01);
  pen.ball(gold, 0.31, -0.6, 0.12);
  pen.disc(white, 0.31, -0.6, 0.09);
  pen.line(line, 0.02, [0.31, -0.66], [0.31, -0.6], [0.35, -0.58]);
}

/** A mound for those who only want to look */
function mound(pen: Pen, { clay, look }: Plain, high: number) {
  pen.form(clay, (c) => {
    c.moveTo(-0.34, 0.02);
    c.quadraticCurveTo(-0.2, -high * 0.4, -0.18, -high + 0.05);
    c.quadraticCurveTo(0, -high - 0.05, 0.18, -high + 0.05);
    c.quadraticCurveTo(0.2, -high * 0.4, 0.36, 0.02);
    c.closePath();
  });
  for (const [x, y] of [[-0.06, 0.6], [0.09, 0.4], [-0.12, 0.28], [0.03, 0.16]]) pen.disc(deep(look, clay, 0.45), x, -high * y, 0.03, 0.04);
}

// scheme-mode: semantic — bg tints the sky, foregrounds for sun, grass bands and clothes, coats in warm tones
export const gazelleHurdleRace: PatternGenerator = {
  name: 'gazelle-hurdle-race',
  displayName: 'Gazelle Hurdle Race',
  description:
    'The gazelles jump over everything that stands still: a tortoise is a hurdle for the third time today, a hyena keeps the time, one jumps out of habit where nothing is, and the finish has moved on.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const animalSize = getParam(options, paramDefs, 'animalSize');
    const jumpArcs = getParam(options, paramDefs, 'jumpArcs');
    const onlookers = getParam(options, paramDefs, 'onlookers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.42, 78);
    const [slideX, slideY, firstLeap, firstColor, firstHurdle] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY, line, paints } = openStage(ctx, options, look, unit, 0.011);
    const { by, white, gold, wood, leaf, red } = tonesOf(look);

    const skies = single ? [by(night ? 0.16 : 0.92), by(night ? 0.24 : 0.8)] : night
      ? [lerpColor(near(look, 265, 0.22), bg, 0.2), lerpColor(near(look, 345, 0.26), bg, 0.2)]
      : [lerpColor(near(look, 40, 0.8), pale, 0.2), lerpColor(near(look, 14, 0.68), pale, 0.2)];
    const plain: Plain = { look, line, white, gold, leaf, wood, red, clay: single ? by(0.5) : near(look, 14, 0.42), paints };
    const down = 0.92;
    const across = 0.92;
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down * 0.7];

    for (const row of places(halfY, offY, down, 0.95)) {
      const floor = row * down + offY + 0.4;
      const top = floor - down + 0.13;
      const sky = skies[wrap(row, 2)];
      const shift = wrap(row, 2) * across * 0.5 + offX;
      pen.flat(sky, -halfX - 0.1, top, halfX * 2 + 0.2, down + 0.05);
      ctx.save();
      ctx.beginPath();
      ctx.rect(-halfX - 0.1, top, halfX * 2 + 0.2, down);
      ctx.clip();
      // One large sun for some of them
      const suns = places(halfX, shift, across * 4, 3.4);
      for (const i of suns) {
        const x = i * across * 4 + shift + wrap(row, 4) * across;
        pen.disc(lerpColor(sky, single ? pale : gold, single ? 0.5 : 0.6), x, floor - 0.32, 0.46);
        pen.disc(lerpColor(sky, single ? pale : red, single ? 0.8 : 0.5), x, floor - 0.32, 0.34);
      }
      // Far hills and flat trees
      const far = lerpColor(sky, single ? ink : wood, 0.3);
      for (const i of places(halfX, shift, across * 1.5, 0.8)) {
        const x = i * across * 1.5 + shift + 0.3;
        pen.line(far, 0.035, [x, floor], [x, floor - 0.42]);
        pen.line(far, 0.022, [x, floor - 0.28], [x + 0.14, floor - 0.44]);
        pen.disc(far, x + 0.02, floor - 0.48, 0.32, 0.07);
        pen.disc(far, x + 0.12, floor - 0.55, 0.18, 0.05);
      }
      ctx.restore();
      // Bands of grass
      const grass = cycle([leaf, gold, plain.clay], row, firstColor);
      pen.flat(lerpColor(grass, ink, 0.12), -halfX - 0.1, floor - 0.05, halfX * 2 + 0.2, 0.19);
      for (const i of places(halfX, offX, 0.15, 0.1)) pen.poly(lerpColor(grass, i % 2 ? ink : pale, 0.3), [[i * 0.15 + offX - 0.05, floor + 0.14], [i * 0.15 + offX - 0.07, floor + 0.02], [i * 0.15 + offX, floor + 0.1], [i * 0.15 + offX + 0.03, floor - 0.01], [i * 0.15 + offX + 0.05, floor + 0.14]], 0);

      const cols = places(halfX, shift, across, 1.2);
      const herd: (() => void)[] = [];
      for (const col of cols) {
        const x = col * across + shift;
        const own = rolls(placeAt(row, col), 10);
        const serial = col + row * 3;
        const n = wrap(serial + Math.floor(firstHurdle * 7), 7);
        // Every seventh place is for those who watch
        if (n === 5) {
          if (own[0] < onlookers) {
            const high = 0.34 + own[1] * 0.1;
            pen.at(x, floor + 0.02, 1, (p) => mound(p, plain, high), 0, own[2] < 0.5);
            pen.at(x, floor - high + 0.04, 0.5, (p) => hyena(p, plain, distinct(plain.clay, [cycle(paints, serial, firstColor), ...paints, white], 80)), 0, own[2] < 0.5, 0.022);
          }
          for (const [k, dx] of [[0, -0.4], [1, 0.38]] as const) if (rolls(placeAt(row, col, 1 + k), 1)[0] < onlookers) {
            const high = 0.12 + own[3 + k] * 0.14;
            const wear = wearOf(look, placeAt(row, col, 3 + k), sky, [...paints, white]);
            wear.hat = own[5 + k] < 0.5 ? 'straw' : 'scarf';
            pen.at(x + dx, floor + 0.04, 0.62, (p) => mound(p, plain, high / 0.62));
            actor(pen, k ? young(look, wear) : wear, k ? { ...STANCES.wave } : { ...STANCES.point, hands: [[-0.14, -0.5], [0.32, -0.74]] }, x + dx, floor + 0.06 - high, k ? 0.36 : 0.44, false);
          }
          continue;
        }
        const what = n === 6 ? 4 : n;
        // The jump: a long flat arc, two at a time
        const wide = across * 0.46;
        const high = 0.3 + own[1] * 0.06;
        const arcAt = (t: number): Dot => [x + t * wide, floor - 0.1 - (1 - t * t) * (high + 0.1)];
        const arcTone = lerpColor(sky, distinct(sky, [white, ink], 60), 0.65);
        const dots = Math.round(jumpArcs * 14);
        for (let i = 0; i < dots; i++) {
          const t = -1 + (i / Math.max(1, dots - 1)) * jumpArcs * 1.6;
          pen.disc(arcTone, ...arcAt(t), 0.016 + 0.004 * (i % 2));
        }
        const thing = distinct(grass, [cycle(paints, serial + 1, firstColor), ...paints], 70);
        pen.at(x, floor + 0.04, 0.42, (p) => HURDLES[what](p, plain, thing), 0, false, 0.026);
        if (what === 4) for (const s of [-1, 0, 1]) pen.line(arcTone, 0.014, [x + s * 0.05, floor - 0.1], [x + s * 0.08, floor - 0.16]);

        const leapNo = wrap(serial * 3 + Math.floor(firstLeap * 8), 8);
        const base = single ? [by(0.62), by(0.36), by(0.48)][wrap(serial, 3)] : [near(look, 24, 0.56), near(look, 18, 0.4), lerpColor(gold, wood, 0.3)][wrap(serial, 3)];
        const back = distinct(sky, [base, lerpColor(base, ink, 0.4), lerpColor(base, pale, 0.5)], 62);
        const coat: Coat = { back, band: distinct(back, [lerpColor(ink, wood, 0.25), pale], 60), belly: distinct(back, [lerpColor(gold, white, 0.75), white], 40), horn: distinct(sky, [lerpColor(ink, wood, 0.2), pale], 80), line };
        const t = (own[2] - 0.5) * 0.5;
        const [gx, gy] = arcAt(t);
        herd.push(() => pen.at(gx, gy - 0.05, 0.66 * animalSize, (p) => gazelle(p, coat, LEAPS[leapNo], what === 4 || own[3] < 0.4), t * 0.5, false, 0.016));
      }
      for (const draw of herd) draw();
      // The finish has moved on
      const finish = (wrap(5 - row * 3 - Math.floor(firstHurdle * 7), 7) + 0.57) * across + shift;
      for (const i of places(halfX, finish, across * 7, 0.4)) {
        const x = i * 7 * across + finish;
        pen.line(wood, 0.03, [x + 0.05, floor + 0.05], [x + 0.05, floor - 0.62]);
        for (let k = 0; k < 8; k++) pen.flat((k + Math.floor(k / 2)) % 2 ? white : line, x + 0.065 + (k % 2) * 0.08, floor - 0.62 + Math.floor(k / 2) * 0.06, 0.08, 0.06);
        // It has little legs
        for (const s of [0, 1]) pen.line(line, 0.022, [x + 0.05, floor - 0.02], [x + 0.02 + s * 0.09, floor + 0.06], [x + 0.07 + s * 0.09, floor + 0.06]);
      }
    }
    ctx.restore();
  },
};
