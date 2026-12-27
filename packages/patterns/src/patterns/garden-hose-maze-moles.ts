import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cellSize', label: 'Cell Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'hedgeTones', label: 'Hedge Tones', min: 1, max: 4, step: 1, defaultValue: 2 },
  { type: 'slider', key: 'visitors', label: 'Visitors', min: 0.35, max: 1, step: 0.05, defaultValue: 0.95 },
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

/** Clothes for an animal: its hands and legs have the colour of its fur */
const furred = (look: Look, wear: Wear, fur: Fur): Wear => ({ ...wear, skin: fur.coat, top: distinct(fur.coat, [wear.top, wear.trim, wear.low, look.pale, look.ink], 85) });

interface Garden {
  look: Look;
  line: string;
  white: string;
  gold: string;
  wood: string;
  red: string;
  pink: string;
  stone: string;
  sea: string;
  leaf: string;
  /** Pale gravel */
  path: string;
}

// ── What stands in the garden, on y = 0 and less than 0.5 high ─────────

function fountain(pen: Pen, { stone, sea, white, look }: Garden) {
  const shade = deep(look, stone, 0.2);
  pen.ball(stone, 0, -0.06, 0.22, 0.09);
  pen.disc(sea, 0, -0.08, 0.175, 0.055);
  pen.box(stone, -0.035, -0.27, 0.07, 0.2);
  pen.ball(stone, 0, -0.27, 0.12, 0.04);
  pen.disc(sea, 0, -0.28, 0.09, 0.022);
  pen.flat(shade, 0.01, -0.23, 0.02, 0.14);
  for (const s of [-1, 1]) for (const [far, high] of [[0.16, 0.44], [0.08, 0.5]]) pen.curve(white, 0.02, [[0, -0.3], [s * far * 0.5, -high], [s * far, -high * 0.7], [s * far * 1.08, -0.12]]);
}

function statue(pen: Pen, garden: Garden, body: string, coat: string) {
  const { stone, line, look } = garden;
  // The founder, in stone: a mole with a spade
  pen.box(deep(look, stone, 0.12), -0.14, -0.12, 0.28, 0.12, 0.01);
  pen.limb(body, [[0, -0.14], [0, -0.3]], [0.085, 0.06]);
  pen.limb(body, [[-0.05, -0.28], [-0.14, -0.2]], [0.026, 0.024]);
  pen.limb(body, [[0.05, -0.28], [0.14, -0.36]], [0.026, 0.024]);
  pen.line(line, 0.03, [0.14, -0.12], [0.14, -0.46]);
  pen.line(coat, 0.018, [0.14, -0.12], [0.14, -0.46]);
  pen.poly(coat, [[0.1, -0.46], [0.18, -0.46], [0.18, -0.55], [0.14, -0.6], [0.1, -0.55]]);
  pen.at(0, -0.41, 0.1, (p) => {
    moleHead(p, garden, { kind: 'mole', coat: body, face: deep(look, body, 0.16), mark: deep(look, body, 0.3) }, true, false);
    p.ball(coat, 0, -0.62, 1.4, 0.26);
    p.form(coat, (c) => {
      c.moveTo(-0.72, -0.68);
      c.bezierCurveTo(-0.7, -1.5, 0.7, -1.5, 0.72, -0.68);
      c.closePath();
    });
  }, 0, false, 0.12);
}

function bench(pen: Pen, { wood, line }: Garden) {
  for (const x of [-0.17, 0.17]) pen.line(line, 0.03, [x, -0.1], [x, 0]);
  pen.box(wood, -0.23, -0.27, 0.46, 0.06, 0.01);
  pen.box(wood, -0.23, -0.19, 0.46, 0.05, 0.01);
  pen.box(wood, -0.25, -0.12, 0.5, 0.05, 0.01);
}

function teaTable(pen: Pen, { white, red, gold, pink, line }: Garden) {
  pen.poly(white, [[-0.19, -0.2], [0.19, -0.2], [0.22, -0.02], [-0.22, -0.02]]);
  for (let i = 0; i < 4; i++) pen.facet(red, [-0.18 + i * 0.1, -0.13], [-0.13 + i * 0.1, -0.13], [-0.13 + i * 0.105, -0.03], [-0.19 + i * 0.105, -0.03]);
  pen.ball(white, 0, -0.2, 0.21, 0.055);
  // A pot, two cups and a cake
  pen.ball(red, -0.03, -0.27, 0.06, 0.05);
  pen.limb(red, [[0.02, -0.26], [0.07, -0.3]], [0.014, 0.01]);
  pen.disc(line, -0.03, -0.325, 0.013);
  for (const x of [-0.14, 0.09]) pen.box(pink, x - 0.025, -0.245, 0.05, 0.045, [0, 0, 0.02, 0.02]);
  pen.poly(gold, [[0.12, -0.2], [0.19, -0.2], [0.17, -0.26]]);
}

/** It knows the way, but wants to be asked nicely */
function worm(pen: Pen, { pink, line, look, gold }: Garden) {
  pen.ball(look.single ? line : deep(look, gold, 0.45), 0, -0.005, 0.15, 0.04);
  pen.limb(pink, [[0, 0], [-0.03, -0.14], [0.03, -0.27], [0, -0.38]], [0.058, 0.055, 0.056, 0.066]);
  for (const y of [-0.08, -0.15, -0.22]) pen.arc(deep(look, pink, 0.3), 0.014, 0, y - 0.03, 0.045, 0.4, Math.PI - 0.4);
  const eye = distinct(pink, [line, look.pale], 90);
  for (const s of [-1, 1]) pen.arc(eye, 0.014, s * 0.028, -0.4, 0.018, 0.1, Math.PI - 0.1);
  pen.arc(eye, 0.012, 0.004, -0.375, 0.022, 0.2, Math.PI - 0.5);
  pen.poly(gold, [[-0.05, -0.44], [0.05, -0.44], [0.03, -0.52], [-0.03, -0.52]]);
  pen.line(gold, 0.022, [-0.08, -0.44], [0.08, -0.44]);
}

/** Round, without ears, with a long pink snout and glasses. It looks to the right. */
function moleHead(pen: Pen, { white, line }: Garden, { coat, face, mark }: Fur, asleep: boolean, open: boolean) {
  pen.ball(coat, 0, 0, 1.05, 0.98);
  pen.disc(face, -0.1, 0.62, 0.5, 0.28);
  if (open) pen.ball(line, 0.62, 0.86, 0.17, 0.2);
  pen.limb(face, [[0.2, 0.36], [0.86, 0.5], [1.46, 0.34]], [0.42, 0.32, 0.16]);
  pen.ball(mark, 1.54, 0.31, 0.22);
  for (const k of [-1, 0, 1]) pen.line(line, 0.05, [0.84, 0.6 + k * 0.05], [0.72 + k * 0.1, 1.06]);
  for (const [x, r] of [[-0.02, 0.3], [0.62, 0.26]]) {
    pen.ball(white, x, -0.02, r);
    if (asleep) pen.arc(line, 0.09, x, -0.08, 0.13, 0.15 * Math.PI, 0.85 * Math.PI);
    else pen.disc(line, x + 0.06, 0.02, 0.1, 0.12);
  }
}

function mole(pen: Pen, garden: Garden, wear: Wear, fur: Fur, pose: Pose, extra: Extras = {}) {
  const { gold, red, white } = garden;
  drawPerson(pen, wear, pose, {
    ...extra,
    mask: (h) => {
      moleHead(h, garden, fur, pose.mood === 'sleep' || pose.mood === 'shut', pose.mood === 'open');
      h.ball(gold, 0, -0.62, 1.5, 0.28);
      h.form(gold, (c) => {
        c.moveTo(-0.78, -0.68);
        c.bezierCurveTo(-0.76, -1.6, 0.76, -1.6, 0.78, -0.68);
        c.quadraticCurveTo(0, -0.5, -0.78, -0.68);
      });
      h.stroke(distinct(gold, [wear.trim, red, white], 60), 0.2, (c) => {
        c.moveTo(-0.76, -0.8);
        c.quadraticCurveTo(0, -0.62, 0.76, -0.8);
      });
    },
  });
}

// scheme-mode: semantic — bg tints the gravel, greens for the hedges, foregrounds for visitors
export const gardenHoseMazeMoles: PatternGenerator = {
  name: 'garden-hose-maze-moles',
  displayName: 'Garden Hose Maze Moles',
  description:
    'Moles have planted a maze and lost the exit: hats walk along above the hedges, a garden hose has given up at a corner, there is tea at the dead ends, and a worm knows the way but wants to be asked nicely.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const hedgeTones = getParam(options, paramDefs, 'hedgeTones');
    const visitors = getParam(options, paramDefs, 'visitors');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.44, 84);
    const [slideX, slideY, firstThing, firstColor] = rolls(forkRand(rand), 4);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY, line, paints } = openStage(ctx, options, look, unit, 0.011);
    const { by, white, gold, wood, red, pink, sea } = tonesOf(look);

    const path = single ? by(night ? 0.26 : 0.94) : night ? lerpColor(near(look, 35, 0.34), bg, 0.25) : lerpColor(near(look, 42, 0.86), pale, 0.25);
    const garden: Garden = { look, line, white, gold: single ? by(0.8) : gold, wood, red, pink, stone: single ? by(0.76) : lerpColor(white, bg, night ? 0.35 : 0.12), sea, leaf: single ? by(0.5) : near(look, 140, 0.44), path };
    const greens = single ? [by(0.5), by(0.4), by(0.58), by(0.34)] : [near(look, 140, 0.46), near(look, 120, 0.36), near(look, 90, 0.5), near(look, 165, 0.4)];

    // A path and a hedge make one step. All paths have the same width.
    const step = 0.68 * cellSize;
    const thick = 0.24 * cellSize;
    const deepY = 0.62;
    const down = step * 0.86;
    const high = 0.19 * cellSize;
    const [offX, offY] = [(slideX - 0.5) * step, (slideY - 0.5) * down];
    const cols = places(halfX, offX, step, step * 1.2);
    const rows = places(halfY, offY, down, 0.9);
    // In a binary tree maze each place opens its hedge to the west or to the north, so there is always a way
    const opensWest = (row: number, col: number) => rolls(placeAt(row, col, 1), 1)[0] < 0.5;
    const wallNorth = (row: number, col: number) => opensWest(row, col);
    const wallWest = (row: number, col: number) => !opensWest(row, col);

    pen.flat(path, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (const row of rows) for (const col of cols) {
      const own = rolls(placeAt(row, col, 2), 6);
      for (const i of [0, 1, 2]) pen.disc(lerpColor(path, ink, 0.13), col * step + offX + (own[i] - 0.5) * 0.4, row * down + offY + (own[i + 3] - 0.5) * 0.3, 0.014, 0.01);
    }

    const toneAt = (row: number, col: number) => greens[Math.floor(rolls(placeAt(Math.floor(row / 2), Math.floor(col / 2), 3), 1)[0] * hedgeTones) % greens.length];
    const faceOf = (tone: string) => lerpColor(tone, ink, 0.36);
    /** The rim first, then the clipped top and the front, so that hedges grow together */
    const rimOf = (x0: number, y0: number, w: number, d: number, tone: string) => pen.box(tone, x0, y0 - high, w, d + high, 0.02, 0.024);
    const hedge = (x0: number, y0: number, w: number, d: number, tone: string, roll: (i: number) => number) => {
      const face = faceOf(tone);
      pen.flat(tone, x0, y0 - high, w, d);
      pen.flat(face, x0, y0 + d - high, w, high);
      const sprig = (x: number, y: number, color: string, turn: number) => {
        for (const s of [-1, 1]) pen.disc(color, x + s * 0.017, y, 0.023, 0.011, turn + s * 0.5);
      };
      const [across, along] = [Math.max(1, Math.round(w / 0.1)), Math.max(1, Math.round(d / 0.1))];
      for (let i = 0; i < across; i++) {
        for (let j = 0; j < along; j++) sprig(x0 + ((i + 0.3 + roll(i * 3 + j) * 0.4) / across) * w, y0 - high + ((j + 0.35 + roll(i + j * 5) * 0.3) / along) * d, (i + j) % 2 ? lerpColor(tone, pale, 0.3) : lerpColor(tone, ink, 0.2), 0);
        sprig(x0 + ((i + 0.3 + roll(i * 7) * 0.4) / across) * w, y0 + d - high * (0.36 + roll(i + 2) * 0.3), lerpColor(face, tone, 0.6), 0);
      }
      pen.flat(lerpColor(tone, pale, 0.34), x0, y0 + d - high - 0.012, w, 0.016);
    };
    const rollAt = (row: number, col: number, n: number) => {
      const list = rolls(placeAt(row, col, n), 11);
      return (i: number) => list[i % 11];
    };
    const thickY = thick * deepY;

    for (const row of rows) {
      const cy = row * down + offY;
      const north = cy - down / 2;
      // Hedges along the north side and the posts, one row of them from behind to the front
      const corners: (() => void)[] = [];
      const linksOf = (col: number) => [wallNorth(row, col), wallNorth(row, col - 1), wallWest(row, col), wallWest(row - 1, col)];
      const pieces = (draw: (x0: number, w: number, tone: string, col: number, n: number) => void) => {
        for (const col of cols) {
          const x = col * step + offX;
          if (wallNorth(row, col)) draw(x - step / 2 + thick / 2, step - thick, toneAt(row, col), col, 6);
          if (linksOf(col).some(Boolean)) draw(x - step / 2 - thick / 2, thick, toneAt(row, col), col, 7);
        }
      };
      pieces((x0, w, tone) => rimOf(x0, north - thickY / 2, w, thickY, tone));
      pieces((x0, w, tone, col, n) => hedge(x0, north - thickY / 2, w, thickY, tone, rollAt(row, col, n)));
      // Where a hedge comes from behind, the edge between them is grown over
      for (const col of cols) if (wallWest(row - 1, col)) pen.flat(toneAt(row, col), col * step + offX - step / 2 - thick / 2, north - thickY / 2 - high - 0.02, thick, 0.034);
      for (const col of cols) {
        const x = col * step + offX - step / 2;
        const linked = linksOf(col);
        if (!linked.some(Boolean)) continue;
        // Clipped figures at some corners
        const [roll, kind] = rolls(placeAt(row, col, 4), 2);
        if (linked[0] !== linked[1] && roll < 0.55) corners.push(() => pen.at(x, north - high + 0.01, 0.82, (p) => {
          const tone = lerpColor(toneAt(row, col), pale, 0.1);
          const dark = deep(look, tone, 0.3);
          if (kind < 0.35) {
            p.ball(tone, 0, -0.11, 0.115);
            p.ball(tone, 0, -0.27, 0.075);
            p.arc(dark, 0.016, 0, -0.1, 0.075, 0.4, Math.PI - 0.7);
          } else if (kind < 0.65) {
            p.poly(tone, [[-0.12, 0], [0, -0.37], [0.12, 0]]);
            for (const [a, b] of [[-0.09, -0.08], [-0.055, -0.18]]) p.line(dark, 0.016, [a, b], [-a, b + 0.04]);
          } else {
            // A bird of leaves
            p.blob(tone, [[-0.18, -0.17], [-0.05, -0.12], [0.06, -0.24], [0.15, -0.23], [0.13, -0.05], [0, 0.0], [-0.11, -0.03]]);
            p.poly(tone, [[0.14, -0.22], [0.22, -0.18], [0.14, -0.15]]);
            p.disc(line, 0.1, -0.19, 0.014);
          }
        }));
      }

      // The path of this row, with everybody on it, then the hedges between the places
      const floor = cy + down * 0.17;
      for (const col of cols) {
        const x = col * step + offX;
        const own = rolls(placeAt(row, col, 5), 12);
        const serial = col + row * 3;
        const closed = [wallNorth(row, col), wallWest(row, col), wallNorth(row + 1, col), wallWest(row, col + 1)].filter(Boolean).length;
        const mirror = own[0] < 0.5;
        const put = (dx: number, size: number, draw: (p: Pen) => void, back = false) => pen.at(x + dx, floor, size * cellSize, draw, 0, back, 0.018);
        const wearFor = (n: number): [Wear, Fur] => {
          const wear = wearOf(look, placeAt(row, col, 10 + n), path, [...paints, white]);
          const plum = single ? by(night ? 0.66 : 0.4) : near(look, 245, night ? 0.6 : 0.4);
          const grey = lerpColor(plum, single ? pale : lerpColor(ink, pale, night ? 0.6 : 0.45), 0.55);
          const coat = distinct(path, [[plum, grey, lerpColor(plum, grey, 0.5)][Math.floor(own[1 + n] * 3)], pale, ink], 60);
          const fur: Fur = { kind: 'mole', coat, face: lerpColor(coat, pale, 0.5), mark: distinct(coat, [pink, red, white], 40) };
          return [{ ...furred(look, wear, { ...fur, coat: fur.mark }), child: true, build: 1.25, legs: wear.legs === 'bare' ? 'shorts' : wear.legs }, fur];
        };
        const someone = (n: number, dx: number, pose: Pose, extra?: Extras, back = mirror) => {
          if (own[4 + n] > visitors) return;
          const [wear, fur] = wearFor(n);
          pen.at(x + dx, floor + 0.02, 0.5 * cellSize, (p) => mole(p, garden, wear, fur, pose, extra), 0, back, 0.026);
        };
        const job = wrap(serial * 2 + Math.floor(firstThing * 9), 9);
        if (closed >= 3) {
          // Tea at the dead end
          put(0.05, 0.86, (p) => teaTable(p, garden), mirror);
          someone(0, mirror ? 0.2 : -0.16, { hip: [0, -0.4], neck: [0.02, -0.7], hands: [[0.16, -0.56], [0.2, -0.72]], feet: [[-0.05, 0], [0.07, 0]], mood: 'shut', face: 0 }, { held: [null, (p) => p.box(pink, -0.04, -0.07, 0.09, 0.07, 0.01)] }, mirror);
        } else if (job === 0) {
          put(0, 0.9, (p) => fountain(p, garden));
        } else if (job === 1) {
          put(0.03, 0.86, (p) => statue(p, garden, lerpColor(garden.stone, ink, 0.2), lerpColor(garden.stone, ink, 0.4)), mirror);
        } else if (job === 2) {
          put(0.1, 0.9, (p) => worm(p, garden), mirror);
          someone(0, mirror ? 0.2 : -0.17, { hip: [-0.02, -0.42], neck: [0.06, -0.72], hands: [[0.16, -0.62], [0.2, -0.64]], feet: [[-0.09, 0], [0.07, 0]], mood: 'open' });
        } else if (job === 3) {
          put(0, 0.92, (p) => bench(p, garden));
          someone(0, -0.02, { hip: [0, -0.3], neck: [0, -0.6], hands: [[-0.2, -0.42], [0.2, -0.42]], feet: [[-0.09, 0.02], [0.09, 0.02]], legs: [1, -1], mood: 'sleep', face: 0 });
        } else if (job === 4) {
          // The hose has been round the maze twice
          const hose = distinct(path, [cycle([red, sea, ...paints], serial, firstColor), ...paints, ink], 80);
          for (const [r, dy] of [[0.17, 0.02], [0.17, -0.02], [0.165, -0.06]]) {
            pen.stroke(lerpColor(hose, ink, 0.6), 0.05, (c) => c.ellipse(x + 0.06, floor + dy, r, 0.07, 0, 0, TAU));
            pen.stroke(hose, 0.034, (c) => c.ellipse(x + 0.06, floor + dy, r, 0.07, 0, 0, TAU));
          }
          someone(0, mirror ? 0.12 : -0.08, { ...STANCES.wave, hands: [[-0.2, -0.95], [0.2, -0.95]], arms: [-1, 1], hip: [0, -0.42], neck: [0, -0.72], mood: 'open' });
        } else {
          // Lost, each in another direction
          const lost: Pose[] = [
            { ...STANCES.point, hands: [[-0.14, -0.46], [0.32, -0.84]], hip: [0, -0.42], neck: [0.02, -0.72], arms: [1, 1], face: 0 },
            { hip: [0, -0.42], neck: [0.04, -0.72], hands: [[0.12, -0.52], [0.2, -0.54]], feet: [[-0.13, 0], [0.12, 0]], face: 0, mood: 'puff' },
            { hip: [0, -0.42], neck: [0, -0.72], hands: [[-0.24, -0.62], [0.24, -0.62]], feet: [[-0.08, 0], [0.08, 0]], arms: [-1, 1], face: 0, mood: 'open' },
          ];
          const chart = (p: Pen) => {
            p.box(white, -0.16, -0.12, 0.24, 0.2, 0.01);
            p.line(garden.leaf, 0.02, [-0.12, -0.07], [-0.04, -0.07], [-0.04, 0.02], [0.03, 0.02], [0.03, -0.06]);
          };
          someone(0, -0.02 + (own[7] - 0.5) * 0.12, lost[Math.floor(own[8] * 3)], Math.floor(own[8] * 3) === 1 ? { held: [null, chart] } : undefined);
          // A smaller one follows
          if (own[9] < 0.36 && !wallWest(row, col + (mirror ? 1 : 0)) && own[5] < visitors) {
            const [wear, fur] = wearFor(1);
            pen.at(x + (mirror ? 0.3 : -0.3), floor + 0.03, 0.36 * cellSize, (p) => mole(p, garden, wear, fur, { ...STANCES.wave, hip: [0, -0.42], neck: [0, -0.72], arms: [1, 1] }), 0, mirror, 0.03);
          }
        }
      }
      for (const col of cols) if (wallWest(row, col)) {
        const [x0, y0, d] = [col * step + offX - step / 2 - thick / 2, north + thickY / 2 - high * 0.5, down - thickY + high * 0.5];
        rimOf(x0, y0, thick, d, toneAt(row, col));
        // It starts on the top of the hedge behind it
        pen.flat(toneAt(row, col), x0, y0 - high - 0.02, thick, 0.03);
        hedge(x0, y0, thick, d, toneAt(row, col), rollAt(row, col, 8));
      }
      for (const draw of corners) draw();
    }
    ctx.restore();
  },
};
