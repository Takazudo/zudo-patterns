import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pipeSize', label: 'Pipe Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tapKinds', label: 'Tap Kinds', min: 1, max: 6, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'players', label: 'Players', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── Birds from the side. They look to the right; the feet or the water line are at y = 0. ─────────

interface Bird {
  kind: 'duck' | 'gull' | 'heron';
  body: string;
  wing: string;
  head: string;
  bill: string;
}

type Perch = 'stand' | 'swim' | 'fly';

/** A duck is about 0.6 high, a heron 1.2 */
function drawBird(pen: Pen, { kind, body, wing, head, bill }: Bird, perch: Perch = 'stand', open = false) {
  const { look } = pen;
  const eye = distinct(head, [look.ink, look.pale], 90);
  const leg = kind === 'heron' ? 0.5 : perch === 'stand' ? 0.12 : 0;
  if (perch === 'stand') for (const x of kind === 'heron' ? [-0.04, 0.06] : [-0.06, 0.08]) {
    pen.line(bill, 0.03, [x, -leg - 0.06], [x, -0.01], [x + 0.08, 0]);
  }
  pen.at(0, -leg, 1, (p) => {
    if (perch === 'fly') p.poly(deep(look, wing, 0.2), [[-0.1, -0.2], [-0.34, -0.72], [0.12, -0.26]]);
    if (kind === 'heron') {
      p.blob(body, [[-0.4, -0.06], [-0.2, -0.28], [0.12, -0.3], [0.22, -0.16], [0.06, 0], [-0.2, 0.02]]);
      p.limb(body, [[0.12, -0.2], [0.28, -0.36], [0.08, -0.54], [0.16, -0.72]], [0.08, 0.055, 0.045, 0.05]);
      p.limb(wing, [[0.12, -0.76], [-0.14, -0.7]], [0.03, 0.008]);
      p.poly(bill, [[0.2, -0.8], [0.6, -0.7], [0.2, -0.68]]);
      p.ball(head, 0.16, -0.74, 0.085, 0.07);
      p.disc(eye, 0.19, -0.76, 0.016);
      p.blob(wing, [[-0.44, -0.04], [-0.2, -0.24], [0.06, -0.24], [0.02, -0.08], [-0.2, -0.02]]);
      return;
    }
    const duck = kind === 'duck';
    p.blob(body, [[-0.42, -0.26], [-0.28, -0.16], [0, -0.26], [0.2, -0.28], [0.26, -0.12], [0.12, 0.02], [-0.2, 0.02], [-0.36, -0.08]]);
    const [hx, hy] = [0.2, duck ? -0.42 : -0.36];
    p.limb(body, [[0.12, -0.18], [hx - 0.01, hy + 0.06]], [0.11, 0.08]);
    if (duck) {
      p.blob(bill, open ? [[hx + 0.08, hy - 0.05], [hx + 0.3, hy - 0.1], [hx + 0.28, hy - 0.03], [hx + 0.12, hy + 0.01], [hx + 0.26, hy + 0.1], [hx + 0.06, hy + 0.07]] : [[hx + 0.08, hy - 0.04], [hx + 0.28, hy + 0.01], [hx + 0.27, hy + 0.06], [hx + 0.06, hy + 0.07]]);
    } else p.poly(bill, open ? [[hx + 0.06, hy - 0.05], [hx + 0.28, hy - 0.05], [hx + 0.1, hy + 0.02], [hx + 0.24, hy + 0.1], [hx + 0.05, hy + 0.06]] : [[hx + 0.06, hy - 0.04], [hx + 0.29, hy + 0.04], [hx + 0.05, hy + 0.06]]);
    p.ball(head, hx, hy, 0.13, 0.12);
    p.disc(eye, hx + 0.04, hy - 0.03, 0.024);
    if (perch === 'fly') p.poly(wing, [[-0.22, -0.14], [-0.06, -0.8], [0.16, -0.16]]);
    else p.blob(wing, [[-0.38, -0.2], [-0.1, -0.22], [0.1, -0.16], [0.02, -0.04], [-0.18, -0.04]]);
  });
}

// ── Pipes and taps ─────────

interface House {
  look: Look;
  line: string;
  white: string;
  gold: string;
  water: string;
  metals: readonly string[];
  paints: readonly string[];
  wood: string;
  /** Half of the width of a pipe */
  bore: number;
  tapKinds: number;
}

/** A pipe that turns at right angles, with a collar before and after each turn */
function pipe(pen: Pen, house: House, color: string, points: readonly Dot[], size = 1) {
  const w = house.bore * 2 * size;
  const { ctx } = pen;
  const trace = (c: Ctx, dx = 0, dy = 0) => {
    c.moveTo(points[0][0] + dx, points[0][1] + dy);
    for (let i = 1; i < points.length - 1; i++) c.arcTo(points[i][0] + dx, points[i][1] + dy, points[i + 1][0] + dx, points[i + 1][1] + dy, w * 0.9);
    c.lineTo(points[points.length - 1][0] + dx, points[points.length - 1][1] + dy);
  };
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  for (const [tone, width, d] of [[deep(house.look, color, 0.72), w + Math.max(0.02, 2.2 / pen.pixel), 0], [color, w, 0], [light(house.look, color, 0.5), w * 0.2, -w * 0.2]] as const) {
    ctx.strokeStyle = tone;
    ctx.lineWidth = width;
    ctx.beginPath();
    trace(ctx, d, d);
    ctx.stroke();
  }
  const collar = (from: Dot, to: Dot) => {
    const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
    pen.at(to[0] - Math.cos(angle) * w * 1.15, to[1] - Math.sin(angle) * w * 1.15, 1, (p) => p.box(light(house.look, color, 0.2), -w * 0.2, -w * 0.66, w * 0.4, w * 1.32, w * 0.08), angle);
  };
  for (let i = 1; i < points.length - 1; i++) {
    collar(points[i - 1], points[i]);
    collar(points[i + 1], points[i]);
  }
}

/** The handle of a tap about (0, 0), with a radius of one */
function handle(pen: Pen, kind: number, color: string, white: string) {
  if (kind === 0) for (const a of [0, Math.PI / 2]) pen.at(0, 0, 1, (p) => p.box(color, -1, -0.24, 2, 0.48, 0.24), a);
  else if (kind === 1) pen.limb(color, [[0, 0.1], [0.5, -0.3], [1.2, -0.4]], [0.3, 0.2, 0.26]);
  else if (kind === 2) {
    pen.form(color, (c) => {
      c.arc(0, 0, 1, 0, TAU);
      c.moveTo(0.62, 0);
      c.arc(0, 0, 0.62, 0, TAU, true);
    });
    for (let i = 0; i < 3; i++) pen.line(color, 0.26, polar(0.8, (i * Math.PI) / 3 + 0.3), polar(-0.8, (i * Math.PI) / 3 + 0.3));
  } else if (kind === 3) pen.form(color, starAt(0, 0, 1.15, 6, 0.6));
  else if (kind === 4) pen.ball(color, 0, 0, 0.9, 0.7);
  else pen.form(color, (c) => {
    c.moveTo(0, 0.95);
    c.bezierCurveTo(-1.6, -0.1, -0.9, -1.2, 0, -0.5);
    c.bezierCurveTo(0.9, -1.2, 1.6, -0.1, 0, 0.95);
  });
  pen.disc(white, 0, kind === 5 ? -0.05 : 0, 0.22);
}

/** A spout that looks to the right, its water falls from (0.2, 0.1) */
function tap(pen: Pen, house: House, x: number, y: number, kind: number, color: string, metal: string, mirror = false) {
  pen.at(x, y, 1, (p) => {
    p.limb(metal, [[-0.06, 0], [0.1, -0.01], [0.17, 0.08]], [0.04, 0.036, 0.034]);
    p.line(deep(house.look, metal, 0.4), 0.03, [0.03, -0.03], [0.03, -0.09]);
    p.at(0.03, -0.12, 0.075, (q) => handle(q, kind % house.tapKinds, color, house.white), 0, false, 0.16);
  }, 0, mirror);
}

function drip(pen: Pen, color: string, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    p.form(color, (c) => {
      c.moveTo(0, -1.3);
      c.bezierCurveTo(0.3, -0.6, 0.72, -0.2, 0.72, 0.3);
      c.arc(0, 0.3, 0.72, 0, Math.PI);
      c.bezierCurveTo(-0.72, -0.2, -0.3, -0.6, 0, -1.3);
    }, 0.14);
    p.arc(p.look.pale, 0.14, 0, 0.3, 0.42, Math.PI * 0.6, Math.PI * 0.95);
  });
}

function drawNote(pen: Pen, color: string, x: number, y: number, size: number, pair: boolean) {
  pen.at(x, y, size, (p) => {
    p.ball(color, -0.2, 0.3, 0.22, 0.17, -0.3, 0.08);
    p.line(color, 0.1, [-0.02, 0.26], [-0.02, -0.5]);
    if (pair) {
      p.ball(color, 0.36, 0.2, 0.22, 0.17, -0.3, 0.08);
      p.line(color, 0.1, [0.54, 0.16], [0.54, -0.6]);
      p.line(color, 0.2, [-0.02, -0.46], [0.54, -0.56]);
    } else p.curve(color, 0.11, [[-0.02, -0.5], [0.2, -0.3], [0.2, -0.04]]);
  });
}

/** The end of a pipe as the bell of a horn. It opens to the right. */
function bell(pen: Pen, house: House, x: number, y: number, size: number, color: string, turn = 0) {
  pen.at(x, y, size, (p) => {
    p.form(color, (c) => {
      c.moveTo(-0.2, -0.16);
      c.quadraticCurveTo(0.5, -0.16, 0.86, -0.74);
      c.lineTo(0.86, 0.74);
      c.quadraticCurveTo(0.5, 0.16, -0.2, 0.16);
      c.closePath();
    });
    p.ball(light(house.look, color, 0.35), 0.86, 0, 0.22, 0.76);
    p.disc(deep(house.look, color, 0.55), 0.88, 0, 0.13, 0.56);
  }, turn, false, 0.06);
}

function dial(pen: Pen, house: House, x: number, y: number, r: number, turn: number, rim: string) {
  pen.ball(rim, x, y, r);
  pen.disc(house.white, x, y, r * 0.76);
  for (let i = 0; i < 5; i++) pen.line(house.line, r * 0.08, polar(r * 0.5, Math.PI * (0.9 + i * 0.3), x, y), polar(r * 0.68, Math.PI * (0.9 + i * 0.3), x, y));
  pen.line(house.paints[0], r * 0.14, [x, y], polar(r * 0.55, Math.PI * (0.9 + turn * 1.2), x, y));
}

// ── Rooms. The floor is at y = 0, the main pipe runs at y = -0.72, a room is 1.1 wide. ─────────

const MAIN = -0.73;
interface Band {
  house: House;
  metal: string;
  trim: string;
  wall: string;
  own: readonly number[];
  /** Tap kind and handle colour of the room */
  kind: number;
  knob: string;
  wears: readonly [Wear, Wear];
  paintsOf: (i: number) => string;
  /** Who has come */
  here: readonly [boolean, boolean];
}
const S = 0.58;

const ROOMS: readonly ((pen: Pen, band: Band) => void)[] = [
  // The bath is the bass
  (pen, { house, metal, trim, kind, knob, wears, here }) => {
    pipe(pen, house, metal, [[-0.42, MAIN], [-0.42, -0.42], [-0.3, -0.42]]);
    tap(pen, house, -0.32, -0.42, kind, knob, metal);
    if (here[0]) {
      pen.at(0.16, -0.02, S, (p) => drawPerson(p, { ...wears[0], sleeve: 0.45, hat: 'none' }, { hip: [0.02, -0.34], neck: [0.06, -0.68], hands: [[-0.26, -0.62], [-0.14, -0.86]], feet: [[-0.2, 0], [0, 0]], face: -1, mood: 'laugh', arms: [-1, -1] }, { legless: true, held: [null, (q) => q.line(house.wood, 0.035, [0.14, -0.14], [-0.3, 0.24])] }), 0, false, 0.024);
    }
    pen.form(trim, (c) => {
      c.moveTo(-0.42, -0.3);
      c.lineTo(0.42, -0.3);
      c.bezierCurveTo(0.4, -0.04, 0.32, -0.04, 0.2, -0.04);
      c.lineTo(-0.2, -0.04);
      c.bezierCurveTo(-0.32, -0.04, -0.4, -0.04, -0.42, -0.3);
    });
    for (const s of [-1, 1]) {
      pen.ball(house.gold, s * 0.24, -0.02, 0.045, 0.035);
      // Two sound holes, as in a bass
      pen.disc(house.line, s * 0.15, -0.18, 0.022, 0.07, s * 0.3);
    }
    for (const x of [-0.045, -0.015, 0.015, 0.045]) pen.line(house.white, 0.009, [x, -0.3], [x, -0.07]);
    pen.box(house.white, -0.46, -0.33, 0.92, 0.055, 0.027);
    for (const [x, y, r] of [[-0.3, -0.35, 0.05], [-0.2, -0.37, 0.065], [-0.1, -0.35, 0.045], [0.3, -0.35, 0.05]]) pen.ball(house.white, x, y, r);
    drip(pen, house.water, -0.12, -0.46, 0.05);
  },
  // Grandmother plays the cold side
  (pen, { house, metal, trim, kind, wears, here, knob }) => {
    for (const s of [-1, 1]) pipe(pen, house, metal, [[-0.2 + s * 0.13, MAIN], [-0.2 + s * 0.13, -0.5]], 0.8);
    pen.poly(trim, [[-0.46, -0.32], [0.06, -0.32], [-0.02, -0.18], [-0.38, -0.18]]);
    pen.box(trim, -0.27, -0.19, 0.14, 0.19, 0.01);
    pen.box(house.white, -0.49, -0.36, 0.58, 0.055, 0.02);
    for (const s of [-1, 1]) {
      pen.at(-0.2 + s * 0.13, -0.47, 0.085, (p) => handle(p, kind % house.tapKinds, s > 0 ? house.water : knob, house.white), 0, false, 0.15);
      drip(pen, house.water, -0.2 + s * 0.13, -0.4, 0.028);
    }
    if (here[0]) actor(pen, { ...wears[0], hair: distinct(wears[0].skin, [lerpColor(house.look.ink, house.look.pale, 0.75), house.look.ink], 50), style: 2, hat: 'none', legs: 'skirt', child: false, build: 1.2 }, { hip: [0, -0.42], neck: [-0.05, -0.72], hands: [[-0.4, -0.64], [-0.34, -0.86]], feet: [[-0.06, 0], [0.08, 0]], face: -1, mood: 'shut', arms: [-1, -1] }, 0.24, 0, S, false, { head: (h) => {
      for (const x of [-0.72, -0.24]) h.stroke(house.gold, 0.09, (c) => c.arc(x, 0, 0.22, 0, TAU));
    } });
  },
  // A duck is stuck in the flute
  (pen, { house, metal, trim, kind, knob, wears, here }) => {
    pipe(pen, house, metal, [[-0.44, MAIN], [-0.44, -0.44], [-0.36, -0.44]]);
    pen.at(0.3, -0.4, 0.5, (p) => drawBird(p, { kind: 'duck', body: house.gold, head: house.gold, wing: light(house.look, house.gold, 0.4), bill: house.paints[0] }, 'swim', true), 0.05, false, 0.024);
    pen.box(trim, -0.4, -0.5, 0.74, 0.13, 0.03);
    for (const x of [-0.38, 0.29]) pen.box(house.gold, x, -0.52, 0.05, 0.17, 0.02);
    for (let i = 0; i < 4; i++) pen.ball(house.line, -0.2 + i * 0.13, -0.435, 0.028, undefined, 0, 0);
    tap(pen, house, -0.3, -0.5, kind, knob, metal, true);
    if (here[0]) actor(pen, wears[0], { hip: [-0.02, -0.38], neck: [0.02, -0.68], hands: [[0.04, -0.7], [0.26, -0.7]], feet: [[-0.12, 0], [0.1, 0]], mood: 'puff', arms: [1, 1] }, -0.2, 0, S);
    if (here[1]) actor(pen, young(house.look, wears[1]), { hip: [0.02, -0.42], neck: [0.06, -0.7], hands: [[-0.14, -0.5], [-0.2, -0.86]], feet: [[-0.08, 0], [0.12, 0]], mood: 'open', face: -1, arms: [-1, -1] }, 0.36, 0, S * 0.72);
  },
  // The neighbours clap from below
  (pen, { house, metal, wears, here, own }) => {
    pipe(pen, house, metal, [[-0.36, MAIN], [-0.36, -0.58], [0.34, -0.58], [0.34, MAIN]], 0.8);
    dial(pen, house, 0, -0.6, 0.085, own[5], house.gold);
    const clap: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.03, -0.7], [0.03, -0.7]], feet: [[-0.07, 0], [0.07, 0]], arms: [1, -1], face: 0, mood: 'laugh' };
    if (here[0]) actor(pen, wears[0], clap, -0.26, 0, S * 0.86);
    if (here[1]) actor(pen, young(house.look, wears[1]), clap, 0.06, 0, S * 0.66);
    actor(pen, { ...wears[0], top: wears[1].trim, low: wears[1].top, style: 6, hat: 'cap' }, clap, 0.34, 0, S * 0.84);
    for (const [x, y] of [[-0.12, -0.58], [0.2, -0.56]]) for (const s of [-1, 0, 1]) pen.line(house.white, 0.018, polar(0.03, s * 0.6 - Math.PI / 2, x, y + 0.06), polar(0.075, s * 0.6 - Math.PI / 2, x, y + 0.06));
  },
  // A horn on the main pipe, played with a wheel
  (pen, { house, metal, trim, wears, here, knob }) => {
    pipe(pen, house, metal, [[0.4, MAIN], [0.4, -0.16], [-0.12, -0.16], [-0.12, -0.42], [-0.02, -0.42]]);
    bell(pen, house, 0.0, -0.44, 0.27, trim, -0.12);
    pen.at(-0.12, -0.24, 0.1, (p) => handle(p, 2, knob, house.white), 0, false, 0.14);
    if (here[0]) actor(pen, wears[0], { hip: [-0.02, -0.44], neck: [0.05, -0.74], hands: [[0.16, -0.3], [0.2, -0.5]], feet: [[-0.12, 0], [0.08, 0]], mood: 'open', arms: [1, 1] }, -0.27, 0, S);
  },
  // The shower sings along
  (pen, { house, metal, trim, wears, here, kind, knob }) => {
    pipe(pen, house, metal, [[0.38, MAIN], [0.38, -0.3]]);
    pipe(pen, house, metal, [[-0.02, MAIN], [-0.02, -0.66]]);
    pen.at(0.38, -0.36, 0.085, (p) => handle(p, kind % house.tapKinds, knob, house.white), 0, false, 0.15);
    pen.poly(house.gold, [[-0.07, -0.67], [0.03, -0.67], [0.14, -0.58], [-0.18, -0.58]]);
    for (let i = 0; i < 5; i++) for (let k = 0; k < 3; k++) pen.line(house.water, 0.022, [-0.15 + i * 0.065 + (i - 2) * k * 0.012, -0.53 + k * 0.17], [-0.15 + i * 0.065 + (i - 2) * (k + 0.6) * 0.012, -0.45 + k * 0.17]);
    if (here[0]) actor(pen, { ...wears[0], hat: 'scarf', sleeve: 0.45, style: 0 }, { ...STANCES.wave, hands: [[-0.24, -0.86], [0.24, -0.86]], arms: [-1, 1] }, -0.02, -0.04, S * 0.86);
    pen.form(trim, (c) => {
      c.moveTo(-0.34, -0.12);
      c.lineTo(0.3, -0.12);
      c.lineTo(0.24, 0);
      c.lineTo(-0.28, 0);
      c.closePath();
    });
    pen.box(house.white, -0.37, -0.15, 0.7, 0.05, 0.02);
  },
  // The boiler is the drum
  (pen, { house, metal, trim, wears, here, own }) => {
    pipe(pen, house, metal, [[-0.24, MAIN], [-0.24, -0.5]]);
    for (const x of [-0.4, -0.1]) pen.box(house.line, x - 0.02, -0.08, 0.05, 0.08);
    pen.box(trim, -0.46, -0.52, 0.44, 0.46, [0.2, 0.2, 0.05, 0.05]);
    for (const y of [-0.38, -0.16]) pen.flat(house.gold, -0.45, y, 0.42, 0.035);
    dial(pen, house, -0.24, -0.26, 0.085, own[5], house.white);
    if (here[0]) actor(pen, wears[0], { hip: [0.02, -0.42], neck: [-0.03, -0.72], hands: [[-0.22, -0.5], [-0.24, -0.88]], feet: [[-0.1, 0], [0.12, 0]], face: -1, mood: 'laugh', arms: [-1, -1] }, 0.22, 0, S, false, { held: [(q) => {
      q.line(house.wood, 0.035, [0.05, 0], [-0.16, 0.02]);
      q.ball(house.white, -0.17, 0.02, 0.045);
    }, (q) => {
      q.line(house.wood, 0.035, [0.04, 0.03], [-0.12, -0.1]);
      q.ball(house.white, -0.13, -0.11, 0.045);
    }] });
  },
  // Five pipes, five drops, one child
  (pen, { house, wears, here, paintsOf }) => {
    for (let i = 0; i < 5; i++) {
      const x = -0.42 + i * 0.13;
      const end = -0.28 - i * 0.065;
      pipe(pen, house, paintsOf(i), [[x, MAIN], [x, end]], 0.72);
      pen.box(house.gold, x - 0.05, end - 0.03, 0.1, 0.05, 0.015);
      drip(pen, house.water, x, end + 0.1 + (i % 2) * 0.05, 0.034);
      pen.box(house.white, x - 0.05, -0.1, 0.1, 0.1, [0, 0, 0.03, 0.03]);
      pen.flat(house.water, x - 0.043, -0.09, 0.086, 0.03);
    }
    if (here[0]) actor(pen, young(house.look, wears[0]), { hip: [0.02, -0.4], neck: [-0.03, -0.68], hands: [[-0.26, -0.5], [-0.3, -0.76]], feet: [[-0.08, 0], [0.1, 0]], face: -1, arms: [-1, -1], mood: 'open' }, 0.32, 0, S * 0.8, false, { held: [null, (q) => q.line(house.wood, 0.035, [0.04, 0.05], [-0.14, -0.12])] });
  },
];

// scheme-mode: semantic — bg tints the rooms, foregrounds for pipes, tubs and clothes
export const waterPipeOrchestra: PatternGenerator = {
  name: 'water-pipe-orchestra',
  displayName: 'Water Pipe Orchestra',
  description:
    'Every tap in the house has a note and the family is musical: the bath is the bass, grandmother plays the cold side, a duck is stuck in the flute, the boiler is the drum, and the neighbours clap from below.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pipeSize = getParam(options, paramDefs, 'pipeSize');
    const tapKinds = getParam(options, paramDefs, 'tapKinds');
    const players = getParam(options, paramDefs, 'players');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.42, 80);
    const [slideX, slideY, firstRoom, firstColor] = rolls(forkRand(rand), 4);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY, line, paints } = openStage(ctx, options, look, unit, 0.011);
    const { by, white, gold, wood } = tonesOf(look);

    const wallOf = (i: number) => {
      const base = single ? by([0.94, 0.84, 0.9, 0.78][wrap(i, 4)]) : lerpColor(bg, cycle(look.brights, i, firstColor), 0.34);
      return single ? (night ? by([0.12, 0.24, 0.17, 0.3][wrap(i, 4)]) : base) : toned(look, base, (night ? 0.24 : 0.84) + (wrap(i, 2) ? 0.06 : 0));
    };
    const metals = (single ? [by(0.55), by(0.7), by(0.4)] : [near(look, 24, 0.56), near(look, 205, 0.6), near(look, 150, 0.52)]).map((color) => lerpColor(color, pale, 0.08));
    const house: House = { look, line, white, gold, wood, water: single ? by(0.62) : near(look, 200, 0.66), metals, paints, bore: 0.048 * pipeSize, tapKinds };

    const across = 1.14;
    const down = 0.98;
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down * 0.7];
    const slab = lerpColor(line, single ? pale : wood, 0.3);
    for (const row of places(halfY, offY, down, 0.9)) {
      const floor = row * down + offY + 0.45;
      const metal = metals[wrap(row, metals.length)];
      const cols = places(halfX, offX, across, 0.7);
      for (const col of cols) {
        const x = col * across + offX;
        const wall = wallOf(col + row * 3);
        pen.flat(wall, x - across / 2, floor - down + 0.07, across + 0.01, down - 0.06);
        // Paper with stripes, tiles or dots
        const print = wrap(col * 2 + row * 3, 3);
        const mark = lerpColor(wall, night ? pale : ink, 0.07);
        if (print === 0) for (let i = 0; i < 6; i++) pen.flat(mark, x - across / 2 + i * 0.19 + 0.04, floor - down + 0.07, 0.095, down - 0.07);
        else if (print === 1) for (let i = 0; i < 25; i++) pen.disc(mark, x - 0.46 + (i % 5) * 0.23 + (Math.floor(i / 5) % 2) * 0.11, floor - 0.08 - Math.floor(i / 5) * 0.18, 0.028);
        else for (let i = 0; i < 9; i++) for (const k of [0, 1]) pen.flat(mark, x - across / 2 + i * 0.127 + 0.006, floor - 0.13 - k * 0.127, 0.113, 0.113);
      }
      pen.flat(slab, -halfX - 0.1, floor, halfX * 2 + 0.2, 0.075);
      for (const col of cols) pen.flat(slab, col * across + offX + across / 2 - 0.03, floor - down, 0.06, down);
      // The main pipe goes through all the walls, the risers join the floors
      for (const col of cols) if (wrap(col + row, 2) === 0) {
        const x = col * across + offX + across / 2;
        pipe(pen, house, metals[wrap(row + 1, 3)], [[x, floor + MAIN - down], [x, floor + MAIN]]);
      }
      pipe(pen, house, metal, [[-halfX - 0.2, floor + MAIN], [halfX + 0.2, floor + MAIN]]);
      for (const col of cols) {
        const x = col * across + offX + across / 2;
        pen.box(light(look, metal, 0.2), x - 0.05, floor + MAIN - house.bore * 1.4, 0.1, house.bore * 2.8, 0.015);
        if (wrap(col + row, 2) === 1) dial(pen, house, x, floor + MAIN, 0.1, rolls(placeAt(row, col, 7), 1)[0], gold);
        else pen.at(x, floor + MAIN, 0.12, (p) => handle(p, wrap(col, tapKinds), cycle(paints, col + row, firstColor), white), 0, false, 0.12);
      }
      for (const col of cols) {
        const x = col * across + offX;
        const own = rolls(placeAt(row, col), 8);
        const wall = wallOf(col + row * 3);
        const serial = col + row * 3;
        const wears = [1, 2].map((k) => {
          const wear = wearOf(look, placeAt(row, col, k), wall, [...paints, white]);
          wear.hat = pick(['none', 'bow', 'none', 'band', 'none'] as const, own[k]);
          return wear;
        }) as unknown as readonly [Wear, Wear];
        const trim = distinct(wall, [cycle(paints, serial + 1, firstColor), ...paints], 80);
        const mirror = own[3] < 0.5;
        pen.at(x, floor, 1, (p) => cycle(ROOMS, serial, firstRoom)(p, {
          house, metal, trim, wall, own, kind: Math.floor(own[4] * 6), wears,
          knob: distinct(metal, [cycle(paints, serial + 2, firstColor), ...paints, white], 80),
          here: [own[6] < players, own[7] < players],
          paintsOf: (i) => cycle(paints, i + col, firstColor),
        }), 0, mirror);
        // What it sounds like
        const sound = distinct(wall, [cycle(paints, serial, firstColor), ...paints, ink, pale], 110);
        drawNote(pen, sound, x + (mirror ? -0.4 : 0.4), floor - 0.56, 0.17, own[5] < 0.5);
        if (own[5] > 0.35) drawNote(pen, sound, x + (mirror ? 0.02 : -0.02) + (own[1] - 0.5) * 0.2, floor - 0.6, 0.13, own[5] > 0.7);
      }
    }
    ctx.restore();
  },
};
