import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boxSize', label: 'Box Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stageKinds', label: 'Stage Kinds', min: 2, max: 10, step: 1, defaultValue: 10 },
  { type: 'slider', key: 'players', label: 'Players', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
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

interface Paper {
  look: Look;
  line: string;
  white: string;
  gold: string;
  red: string;
  pink: string;
  leaf: string;
  sea: string;
  wood: string;
  sand: string;
  deep: string;
  paints: readonly string[];
  single: boolean;
}

// ── Scenery of paper, in layers. A stage goes from -w to w and from 0 up to one unit. ─────────

function scenery(pen: Pen, paper: Paper, kind: number, w: number, sky: string) {
  const { look, line, white, gold, red, leaf, sea, wood, sand, deep: dark, pink } = paper;
  const layer = (color: string, points: readonly Dot[]) => {
    pen.facet(lerpColor(sky, look.ink, 0.3), ...points.map(([x, y]): Dot => [x + 0.025, y + 0.02]));
    pen.facet(color, ...points);
  };
  const waves = (color: string, y: number, step: number, high: number, off: number) => {
    const trace = (c: Ctx) => {
      c.moveTo(-w - 0.2, 0.05);
      c.lineTo(-w - 0.2, y);
      for (let x = -w - 0.2 + off; x < w + 0.2; x += step) {
        c.quadraticCurveTo(x + step * 0.1, y - high, x + step * 0.6, y - high * 0.9);
        c.quadraticCurveTo(x + step * 0.4, y, x + step, y);
      }
      c.lineTo(w + 0.4, 0.05);
      c.closePath();
    };
    pen.form(color, trace, 0.014);
  };
  if (kind === 0) {
    // The sea of paper is stuck
    pen.disc(gold, w * 0.55, -0.72, 0.13);
    waves(lerpColor(sea, white, 0.35), -0.3, 0.24, 0.12, 0);
    waves(sea, -0.16, 0.24, 0.12, -0.1);
  } else if (kind === 1) {
    // A castle
    for (const [x, width, high] of [[-w * 0.6, 0.24, 0.66], [w * 0.55, 0.26, 0.56]] as const) {
      const t: Dot[] = [[x - width / 2, 0], [x - width / 2, -high]];
      for (let i = 0; i < 5; i++) t.push([x - width / 2 + (i / 5) * width, -high - (i % 2 ? 0 : 0.07)], [x - width / 2 + ((i + 1) / 5) * width, -high - (i % 2 ? 0 : 0.07)]);
      t.push([x + width / 2, 0]);
      layer(distinct(sky, [pink, white, line], 40), t);
      pen.flat(dark, x - 0.035, -high + 0.12, 0.07, 0.12, [0.03, 0.03, 0, 0]);
    }
    layer(distinct(sky, [lerpColor(pink, line, 0.25), white], 40), [[-w, 0], [-w, -0.22], [w, -0.22], [w, 0]]);
  } else if (kind === 2) {
    // The deep forest
    for (const [x, high, tone] of [[-w * 0.85, 0.82, lerpColor(leaf, sky, 0.45)], [w * 0.3, 0.74, lerpColor(leaf, sky, 0.45)], [-w * 0.4, 0.62, leaf], [w * 0.8, 0.86, leaf]] as const) {
      pen.flat(wood, x - 0.025, -0.16, 0.05, 0.18);
      for (const k of [0, 1, 2]) layer(tone, [[x - 0.19 + k * 0.035, -0.12 - k * high * 0.25], [x, -0.12 - k * high * 0.25 - high * 0.42], [x + 0.19 - k * 0.035, -0.12 - k * high * 0.25]]);
    }
  } else if (kind === 3) {
    // The moon, with its own string
    pen.line(white, 0.012, [w * 0.35, -1], [w * 0.35, -0.8]);
    pen.disc(gold, w * 0.35, -0.64, 0.19);
    pen.disc(sky, w * 0.35 + 0.1, -0.7, 0.16);
    for (const [x, y] of [[-w * 0.7, -0.8], [-w * 0.2, -0.62], [w * 0.8, -0.44], [-w * 0.85, -0.42]]) {
      pen.line(lerpColor(sky, white, 0.4), 0.008, [x, -1], [x, y]);
      pen.form(gold, starAt(x, y, 0.06), 0);
    }
    layer(lerpColor(sky, white, 0.3), [[-w, 0], [-w, -0.14], [-w * 0.4, -0.24], [0, -0.13], [w * 0.5, -0.22], [w, -0.12], [w, 0]]);
  } else if (kind === 4) {
    // A desert
    pen.disc(red, -w * 0.4, -0.68, 0.14);
    layer(lerpColor(sand, wood, 0.25), [[-w, 0], [-w, -0.24], [-w * 0.3, -0.42], [w * 0.3, -0.2], [w, -0.36], [w, 0]]);
    for (const [x, s] of [[w * 0.68, 1], [-w * 0.8, 0.7]] as const) {
      pen.limb(leaf, [[x, -0.05], [x, -0.42 * s]], [0.05 * s, 0.045 * s], 0.012);
      for (const d of [-1, 1]) pen.limb(leaf, [[x, -0.18 * s], [x + d * 0.12 * s, -0.2 * s], [x + d * 0.12 * s, -0.33 * s]], [0.03 * s, 0.03 * s, 0.028 * s], 0.012);
    }
    layer(sand, [[-w, 0], [-w, -0.08], [w * 0.2, -0.15], [w, -0.06], [w, 0]]);
  } else if (kind === 5) {
    // A town at night
    let x = -w;
    for (const [i, high] of [0.5, 0.72, 0.4, 0.62, 0.78, 0.46, 0.66, 0.54].entries()) {
      const wide = 0.2 + (i % 3) * 0.03;
      if (x > w) break;
      layer(i % 2 ? line : lerpColor(line, sky, 0.3), [[x, 0], [x, -high], [x + wide, -high], [x + wide, 0]]);
      for (let k = 0; k < 4; k++) if ((i + k) % 3) pen.flat(gold, x + 0.045 + (k % 2) * 0.08, -high + 0.07 + Math.floor(k / 2) * 0.12, 0.045, 0.06);
      x += wide;
    }
  } else if (kind === 6) {
    // The circus
    for (let i = 0; i < 9; i++) pen.facet(i % 2 ? white : red, [0, -1.02], [-w - 0.1 + (i / 9) * (w * 2 + 0.2), -0.42], [-w - 0.1 + ((i + 1) / 9) * (w * 2 + 0.2), -0.42]);
    for (let i = 0; i < 9; i++) pen.disc(i % 2 ? white : red, -w - 0.1 + ((i + 0.5) / 9) * (w * 2 + 0.2), -0.42, (w * 2 + 0.2) / 18);
    pen.disc(gold, 0, -0.02, w * 0.75, 0.11);
  } else if (kind === 7) {
    // A mountain that smokes
    layer(lerpColor(line, sky, 0.25), [[-w * 0.8, 0], [-w * 0.18, -0.68], [w * 0.18, -0.68], [w * 0.8, 0]]);
    layer(red, [[-w * 0.18, -0.68], [w * 0.18, -0.68], [w * 0.24, -0.5], [w * 0.1, -0.56], [0.02, -0.38], [-w * 0.08, -0.55], [-w * 0.24, -0.5]]);
    for (const [x, y, r] of [[0.02, -0.78, 0.07], [0.1, -0.88, 0.09], [-0.03, -0.94, 0.07]]) pen.disc(white, x, y, r);
    layer(leaf, [[-w, 0], [-w, -0.14], [-w * 0.5, -0.2], [0, -0.1], [w * 0.5, -0.19], [w, -0.12], [w, 0]]);
  } else if (kind === 8) {
    // Snow from a paper punch
    layer(white, [[-w, 0], [-w, -0.36], [-w * 0.5, -0.5], [0, -0.3], [w * 0.5, -0.46], [w, -0.28], [w, 0]]);
    pen.box(red, -w * 0.62, -0.46, 0.24, 0.2, 0, 0.012);
    pen.poly(white, [[-w * 0.62 - 0.05, -0.45], [-w * 0.62 + 0.12, -0.62], [-w * 0.62 + 0.29, -0.45]], 0.012);
    for (let i = 0; i < 16; i++) pen.disc(white, -w + ((i * 0.37) % 1) * w * 2, -0.96 + ((i * 0.61) % 1) * 0.6, 0.02);
  } else {
    // Under water
    for (const [x, high] of [[-w * 0.8, 0.5], [-w * 0.6, 0.34], [w * 0.62, 0.56], [w * 0.82, 0.36]]) pen.limb(leaf, [[x, 0], [x + 0.05, -high * 0.35], [x - 0.04, -high * 0.7], [x + 0.03, -high]], [0.035, 0.035, 0.03, 0.01], 0.012);
    for (const [x, y, r] of [[w * 0.2, -0.8, 0.04], [w * 0.3, -0.64, 0.028], [-w * 0.3, -0.7, 0.034]]) pen.stroke(white, 0.014, (c) => c.arc(x, y, r, 0, TAU));
    layer(sand, [[-w, 0], [-w, -0.1], [0, -0.05], [w, -0.12], [w, 0]]);
  }
}

// ── Actors of paper on a stick, about 0.4 high ─────────

function player(pen: Pen, paper: Paper, kind: number, color: string, behind: string) {
  const { line, white, gold, red, pink, wood, look } = paper;
  const dark = distinct(color, [line, white], 90);
  pen.line(distinct(behind, [wood, white], 50), 0.03, [0, 0.12], [0, -0.1]);
  const smile = (x: number, y: number, gap: number, on = dark) => {
    for (const s of [-1, 1]) pen.disc(on, x + s * gap, y, 0.017, 0.022);
    pen.arc(on, 0.014, x, y + 0.02, 0.032, 0.3, Math.PI - 0.3);
  };
  const face = look.skins[kind % look.skins.length];
  if (kind === 0 || kind === 1) {
    // King and queen, in one piece
    pen.poly(color, [[-0.13, 0], [-0.07, -0.22], [0.07, -0.22], [0.13, 0]]);
    pen.flat(distinct(color, [white, gold], 60), -0.105, -0.05, 0.21, 0.03);
    if (kind) pen.blob(distinct(face, look.hairs, 60), [[-0.1, -0.2], [-0.1, -0.36], [0, -0.42], [0.1, -0.36], [0.1, -0.2]]);
    pen.ball(face, 0, -0.29, 0.085);
    smile(0, -0.3, 0.032, distinct(face, [line, white], 80));
    pen.poly(gold, [[-0.075, -0.35], [-0.085, -0.45], [-0.035, -0.4], [0, -0.47], [0.035, -0.4], [0.085, -0.45], [0.075, -0.35]]);
  } else if (kind === 2) {
    // The sock plays the villain
    pen.limb(color, [[0, 0.02], [0, -0.2], [0.02, -0.32], [0.14, -0.33]], [0.075, 0.075, 0.085, 0.07]);
    pen.flat(distinct(color, [white, gold], 60), -0.075, -0.09, 0.15, 0.045);
    pen.line(dark, 0.016, [0.1, -0.31], [0.2, -0.31]);
    pen.disc(white, 0.06, -0.385, 0.035);
    pen.disc(line, 0.07, -0.38, 0.018);
    pen.line(line, 0.022, [0.02, -0.44], [0.1, -0.41]);
    pen.limb(line, [[0.12, -0.35], [0.06, -0.345], [0.03, -0.37]], [0.014, 0.012, 0.005], 0);
    pen.poly(line, [[-0.06, -0.4], [0.02, -0.4], [0.02, -0.52], [-0.05, -0.52]], 0);
  } else if (kind === 3) {
    // A fish
    pen.poly(color, [[-0.12, -0.2], [-0.25, -0.3], [-0.22, -0.2], [-0.25, -0.1]]);
    pen.ball(color, 0.01, -0.2, 0.17, 0.11);
    for (const x of [-0.06, 0]) pen.arc(distinct(color, [white, gold], 60), 0.018, x, -0.2, 0.06, -1, 1);
    pen.disc(white, 0.1, -0.23, 0.028);
    pen.disc(line, 0.108, -0.23, 0.014);
  } else if (kind === 4) {
    // The wolf who likes the red one
    pen.poly(color, [[-0.13, 0], [-0.09, -0.24], [0.08, -0.24], [0.12, 0]]);
    pen.poly(color, [[-0.09, -0.36], [-0.09, -0.49], [-0.02, -0.42], [0.04, -0.49], [0.07, -0.37], [0.21, -0.29], [0.2, -0.25], [0.02, -0.21], [-0.08, -0.25]]);
    pen.disc(dark, 0.205, -0.28, 0.022);
    pen.disc(dark, 0.05, -0.34, 0.018);
    pen.line(dark, 0.014, [0.18, -0.245], [0.07, -0.25]);
  } else if (kind === 5) {
    // The one with the red hood
    pen.poly(red, [[-0.14, 0], [-0.1, -0.24], [-0.1, -0.36], [0, -0.45], [0.1, -0.36], [0.1, -0.24], [0.14, 0]]);
    pen.ball(face, 0, -0.29, 0.07);
    smile(0, -0.3, 0.028, distinct(face, [line, white], 80));
    pen.box(wood, 0.06, -0.12, 0.12, 0.08, 0.01);
  } else if (kind === 6) {
    // A cloud with legs, or a sheep
    for (const x of [-0.07, 0.07]) pen.line(line, 0.028, [x, -0.08], [x, 0.01]);
    for (const [x, y] of [[-0.1, -0.14], [0, -0.1], [0.1, -0.14], [-0.05, -0.22], [0.06, -0.22]]) pen.ball(white, x, y, 0.075);
    for (const [x, y] of [[-0.05, -0.15], [0.04, -0.15]]) pen.disc(white, x, y, 0.08);
    pen.ball(line, 0.16, -0.2, 0.055, 0.045, 0.4);
    pen.disc(white, 0.17, -0.21, 0.014);
  } else if (kind === 7) {
    // A boat that is a hat
    pen.poly(color, [[-0.22, -0.16], [0.22, -0.16], [0.13, 0], [-0.13, 0]]);
    pen.poly(white, [[0, -0.18], [0, -0.44], [0.16, -0.18]]);
    pen.poly(distinct(behind, [pink, gold], 40), [[-0.03, -0.18], [-0.03, -0.38], [-0.14, -0.18]]);
  } else {
    // A dragon of folded paper
    const folds: Dot[] = [];
    for (let i = 0; i < 6; i++) folds.push([-0.26 + i * 0.07, i % 2 ? -0.2 : -0.12]);
    for (let i = 5; i >= 0; i--) folds.push([-0.26 + i * 0.07, i % 2 ? -0.09 : -0.01]);
    pen.poly(color, folds);
    pen.poly(color, [[0.05, -0.12], [0.07, -0.32], [0.24, -0.3], [0.26, -0.2], [0.12, -0.18]]);
    pen.facet(gold, [0.24, -0.25], [0.38, -0.3], [0.33, -0.24], [0.39, -0.19]);
    pen.disc(white, 0.13, -0.27, 0.024);
    pen.disc(line, 0.137, -0.27, 0.012);
    for (const x of [0.07, 0.12]) pen.facet(gold, [x, -0.32], [x + 0.02, -0.39], [x + 0.045, -0.32]);
  }
}

// How the boxes of a row share the room
const SHARES = [[1, 2, 1], [2, 1, 1], [1, 1, 2], [2, 2], [1, 2, 1]] as const;

// scheme-mode: semantic — bg tints the wall, foregrounds for boxes, linings and paper
export const shoeboxTheatreWall: PatternGenerator = {
  name: 'shoebox-theatre-wall',
  displayName: 'Shoebox Theatre Wall',
  description:
    'A wall of shoeboxes and in each of them a play: the paper sea is stuck, a sock plays the villain in three pieces at once, the lamp man lights the wrong box, and the buttons in the stalls are in tears.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boxSize = getParam(options, paramDefs, 'boxSize');
    const stageKinds = getParam(options, paramDefs, 'stageKinds');
    const crowd = getParam(options, paramDefs, 'players');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.44, 84);
    const [slideX, slideY, firstStage, firstColor, firstShare, firstLining] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY, line, paints } = openStage(ctx, options, look, unit, 0.011);
    const { by, white, gold, wood, leaf, sea, red, pink, sand, deep: dark } = tonesOf(look);
    const paper: Paper = { look, line, white, gold, red, pink, leaf, sea, wood, sand, deep: dark, paints, single };

    const wall = single ? by(night ? 0.14 : 0.9) : toned(look, lerpColor(bg, near(look, 40, 0.6), 0.25), night ? 0.2 : 0.84);
    const cell = 0.56 * boxSize;
    const block = cell * 4;
    const down = 0.82 * boxSize;
    const [offX, offY] = [(slideX - 0.5) * block, (slideY - 0.5) * down * 0.7];
    pen.flat(wall, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (const row of places(halfY, offY, down, 0.95 * boxSize)) {
      const floor = row * down + offY + down * 0.32;
      const shift = wrap(row * 3, 4) * cell + offX;
      const tall = 0.59 * boxSize;
      // The shelf, where the audience sits
      const shelf = single ? by(night ? 0.42 : 0.6) : lerpColor(wood, wall, 0.15);
      pen.box(shelf, -halfX - 0.2, floor + 0.02, halfX * 2 + 0.4, 0.045, 0);
      pen.flat(lerpColor(wall, ink, 0.18), -halfX - 0.1, floor + 0.066, halfX * 2 + 0.2, 0.035);
      const lamps: (() => void)[] = [];
      for (const b of places(halfX, shift, block, block)) {
        const share = SHARES[wrap(b * 2 + row + Math.floor(firstShare * 5), 5)];
        let from = b * block + shift;
        for (const [n, size] of share.entries()) {
          const own = rolls(placeAt(row, b, n), 16);
          const wide = size * cell;
          const x = from + wide / 2;
          from += wide;
          const serial = b * 4 + n + row * 7;
          const w = wide / 2 - 0.045;
          const card = distinct(wall, [cycle([...paints, wood], serial, firstColor), ...paints, ink], 70);
          const kind = wrap(serial * 3 + Math.floor(firstStage * 10), 10) % stageKinds;
          const k = tall - 0.045;
          const inner = w - 0.035;
          const deepBlue = kind === 3 || kind === 5 || kind === 9;
          const skies = single ? [by(night ? 0.3 : 0.94)] : [lerpColor(sea, pale, night ? 0.1 : 0.55), lerpColor(gold, pale, night ? 0 : 0.4), lerpColor(pink, pale, night ? 0 : 0.3)].map((tone) => (night ? lerpColor(tone, ink, 0.45) : tone));
          const sky = deepBlue ? (kind === 9 ? (single ? by(0.4) : lerpColor(sea, dark, 0.25)) : dark) : distinct(card, [cycle(skies, serial, 0), ...skies], 40);
          pen.flat(lerpColor(wall, ink, 0.28), x - w + 0.03, floor - tall + 0.05, w * 2, tall - 0.03);
          pen.box(card, x - w, floor - tall, w * 2, tall + 0.02, 0.012);
          // The lining is seen on the sides, the lid and the floor of the box
          const lining = distinct(card, [cycle([white, gold, pink, line], serial, firstLining), white, line], 80);
          const second = distinct(lining, [cycle([red, line, white], serial, firstLining), line, white], 80);
          const rim = 0.055;
          const [left, high] = [x - inner, floor - tall + 0.035];
          const [iw, ih] = [inner * 2, k - 0.02];
          pen.box(lining, left, high, iw, ih, 0, 0.01);
          pen.clip((c) => {
            c.rect(left, high, iw, ih);
            c.rect(left + rim, high + rim, iw - rim * 2, ih - rim * 1.5);
            // Only the edge: the second rectangle runs the other way round
          }, () => {
            const design = wrap(serial + Math.floor(firstLining * 4), 4);
            const step = 0.085;
            for (let i = 0; i * step < iw + ih; i++) {
              if (design === 0) pen.facet(second, [left + i * step, high], [left + i * step + step / 2, high], [left + i * step + step / 2 - ih, high + ih], [left + i * step - ih, high + ih]);
              else if (i * step < iw) for (let j = 0; j * step < ih; j++) {
                const [px, py] = [left + (i + 0.5) * step, high + (j + 0.5) * step];
                if (px > left + rim + step && px < left + iw - rim - step && py > high + rim + step && py < high + ih - rim) continue;
                if (design === 1) pen.disc(second, px, py, 0.02);
                else if (design === 2 && (i + j) % 2) pen.flat(second, px - step / 2, py - step / 2, step, step);
                else if (design === 3) pen.facet(second, [px, py - 0.034], [px + 0.034, py], [px, py + 0.034], [px - 0.034, py]);
              }
            }
          });
          const [sx, sy, sw, sh] = [left + rim, high + rim, iw - rim * 2, ih - rim * 1.5];
          pen.box(sky, sx, sy, sw, sh, 0, 0.01);
          const base = sy + sh;
          pen.clip((c) => c.rect(sx, sy, sw, sh), () => {
            pen.at(x, base, sh, (p) => scenery(p, paper, kind, sw / 2 / sh, sky));
            // Those who play
            const room = size === 2 ? 4 : 1;
            for (let i = 0; i < room; i++) {
              const roll = rolls(placeAt(row, b, 10 + n * 5 + i), 5);
              if (roll[0] > crowd) continue;
              const cast = [[7, 3, 2, 7], [0, 2, 1, 8], [4, 5, 2, 6], [6, 0, 1, 2], [2, 8, 0, 6], [4, 1, 2, 5], [6, 8, 0, 2], [8, 5, 2, 1], [6, 5, 4, 0], [3, 2, 3, 7]][kind];
              const actorKind = cast[(i + Math.floor(own[2] * 2)) % 4];
              const color = distinct(sky, [cycle([...paints, white], serial + i * 2, firstColor), ...paints, white, ink], 85);
              const px = x + ((i + 0.5) / room - 0.5) * sw * 0.96;
              pen.at(px, base - 0.045 - (i % 2) * 0.03, (size === 2 ? 0.62 : 0.72) * boxSize, (p) => player(p, paper, actorKind, color, sky), (roll[2] - 0.5) * 0.3, roll[3] < 0.5, 0.016);
            }
            // The front row of the scenery hides the hands
            if (kind === 0 || kind === 9) {
              const front = kind === 0 ? lerpColor(sea, dark, 0.35) : sand;
              pen.form(front, (c) => {
                c.moveTo(sx, base + 0.02);
                c.lineTo(sx, base - 0.045);
                for (let i = 0; i < 12; i++) c.quadraticCurveTo(sx + ((i + 0.5) / 12) * sw, base - (kind === 0 ? 0.105 : 0.06), sx + ((i + 1) / 12) * sw, base - 0.045);
                c.lineTo(sx + sw, base + 0.02);
                c.closePath();
              }, 0.01);
            } else pen.flat(lerpColor(sky, card, 0.6), sx, base - 0.045, sw, 0.06);
            // Curtains
            const curtain = distinct(sky, [red, line, white], 70);
            for (const s of [-1, 1]) {
              const cx = s < 0 ? sx : sx + sw;
              pen.form(curtain, (c) => {
                c.moveTo(cx, sy);
                c.lineTo(cx - s * 0.1, sy);
                c.quadraticCurveTo(cx - s * 0.085, sy + sh * 0.35, cx - s * 0.02, sy + sh * 0.5);
                c.lineTo(cx, sy + sh * 0.5);
                c.closePath();
              }, 0.01);
            }
          });
          // The lid is the roof
          const lid = distinct(wall, [lerpColor(card, ink, 0.22), lerpColor(card, pale, 0.35)], 40);
          const tilt = (own[4] - 0.5) * 0.05;
          pen.at(x, floor - tall, 1, (p) => {
            p.box(lid, -w - 0.03, -0.055, w * 2 + 0.06, 0.085, 0.012);
            const mark = distinct(lid, [white, line], 80);
            const badge = wrap(serial, 3);
            if (badge === 0) for (const dx of [-0.05, 0, 0.05]) p.disc(mark, dx, -0.012, 0.014);
            else if (badge === 1) p.form(mark, starAt(0, -0.012, 0.03), 0);
            else p.flat(mark, -0.07, -0.026, 0.14, 0.028, 0.01);
          }, tilt);

          // The audience of buttons cries
          const seats = Math.max(2, Math.round(wide / 0.17));
          for (let i = 0; i < seats; i++) {
            const roll = rolls(placeAt(row, b, 40 + n * 8 + i), 4);
            if (roll[0] > 0.72) continue;
            const [bx, r] = [x - wide / 2 + ((i + 0.5) / seats) * wide, 0.052 + roll[1] * 0.012];
            const color = distinct(shelf, [cycle([white, ...paints, gold], serial + i, firstColor), white, ink], 70);
            const shade = distinct(color, [line, white], 90);
            const by2 = floor + 0.02 - r * 0.6 + 0.02;
            pen.ball(color, bx, by2, r, r, 0, 0.012);
            for (const s of [-1, 1]) pen.disc(shade, bx + s * r * 0.36, by2 - r * 0.12, r * 0.14);
            pen.arc(shade, r * 0.14, bx, by2 + r * 0.62, r * 0.26, Math.PI * 1.15, Math.PI * 1.85);
            const tear = distinct(color, [sea, white, ink], 70);
            for (const s of roll[2] < 0.6 ? [-1, 1] : [1]) pen.disc(tear, bx + s * r * 0.52, by2 + r * 0.24, r * 0.15, r * 0.24);
          }

          // The lamp man stands on the lid and lights the wrong box
          if (wrap(serial * 2 + Math.floor(firstStage * 7), 7) === 0 && own[6] < crowd) lamps.push(() => {
            const dir = own[7] < 0.5 ? -1 : 1;
            const wear = wearOf(look, placeAt(row, b, 90 + n), wall, paints);
            wear.hat = 'cap';
            const [mx, my, S] = [x - dir * w * 0.3, floor - tall - 0.05, 0.21 * boxSize];
            const beam = distinct(wall, [lerpColor(gold, white, 0.3), pale, ink], 30);
            pen.facet(withAlpha(beam, 0.5), [mx + dir * 0.09, my - 0.13], [mx + dir * 0.86, my + 0.04], [mx + dir * 0.7, my + 0.52], [mx + dir * 0.07, my - 0.09]);
            actor(pen, wear, { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.24, -0.58], [0.32, -0.6]], feet: [[-0.09, 0], [0.08, 0]], mood: 'smile' }, mx, my, S, dir < 0, {
              held: [null, (p) => p.at(0, 0, 1, (q) => {
                q.box(line, -0.14, -0.05, 0.2, 0.1, 0.02);
                q.poly(gold, [[0.06, -0.05], [0.16, -0.1], [0.16, 0.1], [0.06, 0.05]]);
              }, 0.5)],
            });
          });
        }
      }
      for (const draw of lamps) draw();
    }
    ctx.restore();
  },
};
