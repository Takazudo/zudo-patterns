import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'lizardSize', label: 'Lizard Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'beadPatterns', label: 'Bead Size (fine to bold)', min: 0.8, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'wall', label: 'Painted Wall', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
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
  /** Another head instead of a human one, with a radius of one */
  skull?: (pen: Pen) => void;
  /** Size of that head */
  skullSize?: number;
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
  const size = extra.skullSize ?? (wear.child ? 0.128 : 0.106);
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    if (extra.skull) extra.skull(head);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Lizards out of beads, seen from above ─────────

interface Beads {
  /** Three tones that stand apart */
  tones: readonly [string, string, string];
  kind: number;
  /** Tones and kind of the tail, when it comes from another lizard */
  tail?: { tones: readonly [string, string, string]; kind: number };
  /** Part of the body that is threaded already, 0 to 1 from the tail */
  ready: number;
  losing: boolean;
}
const BEAD_KINDS = 12;

/** Which tone the bead at row `r` and place `c` has. `m` counts from the middle line outwards, starting at 0. */
function toneOf(kind: number, r: number, m: number): number {
  const s = Math.floor(m);
  if (kind === 0) return [0, 0, 1, 1, 2][wrap(r, 5)];
  if (kind === 1) return wrap(r + s, 4) < 2 ? 0 : 1;
  if (kind === 2) return Math.abs(wrap(r, 8) - 4) + s < 3 ? 1 : s === 3 ? 2 : 0;
  if (kind === 3) return wrap(r - s, 6) < 2 ? 1 : wrap(r - s, 6) === 2 ? 2 : 0;
  if (kind === 4) return wrap(Math.floor(r / 2) + Math.floor((m + 1) / 2), 2) ? 1 : 0;
  if (kind === 5) return s < 1 ? 2 : s === 2 ? 1 : 0;
  if (kind === 6) return s > 2 ? 1 : wrap(r, 6) < 3 ? (s <= wrap(r, 6) ? 1 : 0) : 0;
  if (kind === 7) return wrap(r, 7) === 3 && s < 2 ? 2 : wrap(r, 7) > 1 && wrap(r, 7) < 5 && s < 3 ? 1 : 0;
  if (kind === 8) return wrap(r, 9) < 1 ? 2 : wrap(r + s, 3) === 0 ? 1 : 0;
  if (kind === 9) return s === 1 && wrap(r, 2) === 0 ? 2 : s >= 2 ? 1 : 0;
  if (kind === 10) return Math.abs(wrap(r, 10) - 5) === s + 1 || Math.abs(wrap(r, 10) - 5) === s + 2 ? 1 : wrap(r, 10) === 0 && s < 1 ? 2 : 0;
  return wrap(Math.floor(r / 3), 3);
}

/** Body half width along the spine, from the tip of the tail (0) to the nose (1) */
const LIZARD_WIDTH: readonly (readonly [number, number])[] = [[0, 0.008], [0.2, 0.03], [0.42, 0.058], [0.5, 0.085], [0.6, 0.125], [0.72, 0.13], [0.8, 0.088], [0.84, 0.082], [0.9, 0.118], [0.95, 0.105], [1, 0.045]];
function lizardWidth(t: number): number {
  for (let i = 1; i < LIZARD_WIDTH.length; i++) if (t <= LIZARD_WIDTH[i][0]) {
    const [[t0, w0], [t1, w1]] = [LIZARD_WIDTH[i - 1], LIZARD_WIDTH[i]];
    const u = (t - t0) / (t1 - t0);
    return mix(w0, w1, u * u * (3 - 2 * u));
  }
  return LIZARD_WIDTH[LIZARD_WIDTH.length - 1][1];
}

/** Draws a lizard along a curve. `spine` runs from the tail to the nose in drawing units. */
function beadLizard(pen: Pen, spine: readonly [number, number, number][], size: number, beads: Beads, bead: number, stride: number, ground: string, reach = 1) {
  const { look, ctx } = pen;
  const n = spine.length - 1;
  const at = (t: number, side = 0): Dot => {
    const f = Math.max(0, Math.min(n - 0.001, t * n));
    const i = Math.floor(f);
    const [p, q] = [spine[i], spine[i + 1]];
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    return [mix(p[0], q[0], f - i) - ((q[1] - p[1]) / len) * side, mix(p[1], q[1], f - i) + ((q[0] - p[0]) / len) * side];
  };
  const [base, , accent] = beads.tones;
  const under = deep(look, base, 0.62);
  const width = (t: number) => lizardWidth(t) * size;
  const steps = 44;
  const body = (more: number) => (c: Ctx) => {
    for (let i = 0; i <= steps; i++) c.lineTo(...at(i / steps, width(i / steps) + more));
    c.lineTo(...at(1.0, 0));
    for (let i = steps; i >= 0; i--) c.lineTo(...at(i / steps, -width(i / steps) - more));
    c.closePath();
  };
  // Legs: thigh, shin and five toes with round tips
  const legs = [[0.5, 1, 0.62], [0.5, -1, 0.62], [0.755, 1, 0.9], [0.755, -1, 0.9]] as const;
  const limbs = legs.map(([t, side, aim], k) => {
    const root = at(t, side * width(t) * 0.7);
    const forward = Math.sin(stride + (k % 3 === 0 ? 0 : Math.PI)) * 0.05;
    const knee = at(t + (aim - t) * 0.5 + forward, side * 0.24 * size);
    const foot = at(Math.min(0.99, aim * 0.98 + forward * 1.6), side * 0.31 * size);
    return { root, knee, foot };
  });
  const shadow = [0.05 * size, 0.07 * size];
  ctx.save();
  ctx.translate(shadow[0], shadow[1]);
  const dim = withAlpha(look.ink, 0.24);
  pen.form(dim, body(0.01), 0);
  for (const { root, knee, foot } of limbs) pen.limb(lerpColor(ground, look.ink, 0.24), [root, knee, foot], [0.04 * size, 0.032 * size, 0.026 * size], 0);
  ctx.restore();
  for (const { root, knee, foot } of limbs) {
    const a = Math.atan2(foot[1] - knee[1], foot[0] - knee[0]);
    for (const spread of [-1.1, -0.55, 0, 0.55, 1.1]) {
      const tip = polar(0.085 * size, a + spread, ...foot);
      pen.limb(under, [foot, tip], [0.014 * size, 0.012 * size], 0);
      pen.ball(accent, tip[0], tip[1], 0.019 * size, 0.019 * size, 0, 0.008 * size);
    }
    pen.limb(under, [root, knee, foot], [0.05 * size, 0.042 * size, 0.034 * size]);
    // Beads run down the legs in pairs
    const line = sampleLimb([root, knee, foot], [0.05, 0.042, 0.034], 5);
    line.forEach(([x, y], i) => {
      const [p, q] = [line[Math.max(0, i - 1)], line[Math.min(line.length - 1, i + 1)]];
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      const [nx, ny] = [-(q[1] - p[1]) / len, (q[0] - p[0]) / len];
      ctx.fillStyle = beads.tones[i % 3 === 2 ? 1 : 0];
      ctx.beginPath();
      for (const s of [-1, 1]) {
        const [bx, by] = [x + nx * s * 0.019 * size, y + ny * s * 0.019 * size];
        ctx.moveTo(bx + 0.018 * size, by);
        ctx.arc(bx, by, 0.018 * size, 0, TAU);
      }
      ctx.fill();
    });
  }
  pen.form(under, body(0.006 * size), 0.016 * size);

  // The beads: rows across the body, a few paths only
  const long = reach * size;
  const rows = Math.max(12, Math.floor(long / (bead * 1.93)));
  const spots: Dot[][] = [[], [], [], [], [], []];
  const loose: { p: Dot; tone: string }[] = [];
  for (let r = 0; r <= rows; r++) {
    const t = r / rows;
    if (t > beads.ready) break;
    const tail = beads.tail && t < 0.44;
    const kind = tail ? beads.tail!.kind : beads.kind;
    const w = width(t) - bead * 0.55;
    const across = Math.max(0, Math.floor(w / (bead * 1.93)) * 2 + (wrap(r, 2) ? 1 : 0));
    for (let k = 0; k <= across; k++) {
      const m = k - across / 2;
      if (Math.abs(m) * bead * 1.93 > w + 0.001) continue;
      const tone = toneOf(kind, r, Math.abs(m)) + (tail ? 3 : 0);
      const p = at(t, m * bead * 1.93);
      if (beads.losing && tone === 2 && t < 0.8) loose.push({ p, tone: beads.tones[2] });
      else spots[tone].push(p);
    }
  }
  const tones = [...beads.tones, ...(beads.tail?.tones ?? beads.tones)];
  spots.forEach((list, k) => {
    if (list.length === 0) return;
    ctx.fillStyle = tones[k];
    ctx.beginPath();
    for (const [x, y] of list) {
      ctx.moveTo(x + bead, y);
      ctx.arc(x, y, bead, 0, TAU);
    }
    ctx.fill();
  });
  if (bead * pen.pixel > 2.2) {
    ctx.fillStyle = withAlpha(lerpColor(look.pale, '#ffffff', 0.5), 0.72);
    ctx.beginPath();
    for (const list of spots) for (const [x, y] of list) {
      ctx.moveTo(x - bead * 0.05, y - bead * 0.36);
      ctx.arc(x - bead * 0.32, y - bead * 0.36, bead * 0.26, 0, TAU);
    }
    ctx.fill();
  }
  pen.ball(accent, ...at(0), 0.024 * size, 0.024 * size, 0, 0.008);
  if (beads.ready >= 1) for (const side of [-1, 1]) {
    const [x, y] = at(0.925, side * 0.078 * size);
    pen.ball(near(look, 48, 0.8), x, y, 0.036 * size, 0.036 * size, 0, 0.014 * size);
    pen.disc(look.ink, x, y, 0.017 * size, 0.022 * size);
  }
  // Spots that have fallen off roll away in a row
  const [fx, fy] = at(0.3, 0.2 * size);
  if (beads.losing) for (let i = 0; i < 9; i++) pen.ball(accent, fx + (i % 2) * 0.012 - i * 0.055, fy + i * 0.045 + Math.sin(i) * 0.02, bead * 1.25, bead * 1.25, 0, 0.008);
  return { at, loose };
}

const STANCES = {
  thread: { hip: [0, -0.08], neck: [0.05, -0.4], hands: [[0.3, -0.36], [0.2, -0.24]], feet: [[0.3, -0.02], [0.34, 0]], nod: 0.16, mood: 'smile' },
  give: { hip: [0, -0.45], neck: [0.05, -0.76], hands: [[-0.12, -0.5], [0.32, -0.62]], feet: [[-0.13, 0], [0.09, 0]], mood: 'laugh' },
  paint: { hip: [0, -0.45], neck: [0.02, -0.77], hands: [[-0.1, -0.52], [0.3, -0.94]], feet: [[-0.09, 0], [0.09, 0]], arms: [1, -1] },
  child: { hip: [0, -0.25], neck: [0.04, -0.54], hands: [[0.24, -0.26], [0.3, -0.2]], feet: [[-0.2, -0.03], [0.12, 0]], mood: 'open' },
} satisfies Record<string, Pose>;

/** A cat that walks home with one bead in its mouth */
function beadCat(pen: Pen, coat: string, stripe: string, bead: string) {
  const { look } = pen;
  pen.limb(coat, [[-0.5, -0.46], [-0.74, -0.6], [-0.72, -0.86], [-0.6, -0.94]], [0.05, 0.045, 0.04, 0.03]);
  for (const [x, dx] of [[-0.42, -0.08], [-0.26, 0.1], [0.18, -0.08], [0.34, 0.1]] as const) pen.limb(coat, [[x, -0.36], [x + dx * 0.5, -0.18], [x + dx, -0.02]], [0.075, 0.05, 0.045]);
  pen.blob(coat, [[-0.56, -0.44], [-0.4, -0.6], [0.1, -0.56], [0.44, -0.62], [0.5, -0.4], [0.3, -0.27], [-0.2, -0.27], [-0.5, -0.28]]);
  for (const x of [-0.3, -0.12, 0.06, 0.24]) pen.line(stripe, 0.045, [x, -0.57], [x + 0.03, -0.42]);
  pen.blob(coat, [[0.38, -0.84], [0.38, -1.04], [0.52, -0.92], [0.66, -0.94], [0.76, -1.04], [0.8, -0.82], [0.78, -0.66], [0.58, -0.58], [0.4, -0.66]]);
  const line = distinct(coat, [look.ink, look.pale], 90);
  for (const x of [0.52, 0.68]) pen.arc(line, 0.026, x, -0.78, 0.036, Math.PI + 0.2, TAU - 0.2);
  pen.disc(line, 0.62, -0.71, 0.03, 0.022);
  pen.ball(bead, 0.66, -0.62, 0.085);
  pen.disc(look.pale, 0.63, -0.65, 0.026);
}

type Tale = 'plain' | 'swapped' | 'threading' | 'losing' | 'cat' | 'paint' | 'child';
const TALES: readonly Tale[] = ['swapped', 'threading', 'plain', 'cat', 'losing', 'plain', 'paint', 'child'];
const [ACROSS, DOWN] = [1.22, 0.84];

// scheme-mode: semantic — earth walls toned from the bg, foregrounds for glass beads
export const beadworkLizardWalls: PatternGenerator = {
  name: 'beadwork-lizard-walls',
  displayName: 'Beadwork Lizard Walls',
  description:
    'Lizards made of glass beads sit on a warm painted wall and swap at noon: one has a tail in the wrong colours, one is still being threaded by a grandmother, one loses its spots in a row, and a cat comes back with one single bead.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const lizardSize = getParam(options, paramDefs, 'lizardSize');
    const beadPatterns = getParam(options, paramDefs, 'beadPatterns');
    const wall = getParam(options, paramDefs, 'wall');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37, 134);
    const seed = rolls(forkRand(rand), 10);
    const placeAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(seed[0] - 0.5) * ACROSS, (seed[1] - 0.5) * DOWN * 2];
    const reach = halfX + 0.3;
    const white = lerpColor(pale, '#ffffff', 0.5);

    // ── Earth walls with painted bands
    const clay = single ? brights[0] : near(look, 22, 0.6);
    const earth = night ? toned(look, lerpColor(bg, clay, 0.45), 0.22) : lerpColor(bg, toned(look, clay, 0.78), single ? 0.3 : 0.62);
    const shade = night ? lerpColor(earth, ink, 0.3) : lerpColor(earth, toned(look, clay, 0.5), 0.36);
    const lime = night ? lerpColor(earth, pale, 0.24) : lerpColor(earth, white, 0.6);
    pen.flat(earth, -reach, -halfY - 1, reach * 2, halfY * 2 + 2);
    const tier = DOWN * 2;
    for (let band = Math.floor((-halfY - offY) / tier) - 1; band <= Math.ceil((halfY - offY) / tier); band++) {
      const y = offY + band * tier;
      const kind = wrap(band + Math.floor(seed[2] * 3), 3);
      const paint = lerpColor(earth, kind === 1 ? lime : shade, 0.45 + wall * 0.55);
      const other = lerpColor(earth, kind === 1 ? shade : lime, 0.45 + wall * 0.55);
      // A lower wall with a painted border
      pen.flat(lerpColor(earth, paint, 0.55), -reach, y, reach * 2, DOWN);
      const size = 0.32;
      const row = (level: number, draw: (x: number, i: number) => void) => {
        for (let i = Math.floor((-reach - offX) / size) - 1; i * size + offX < reach; i++) draw(offX + i * size, i);
        return level;
      };
      const tall = 0.13 + wall * 0.13;
      for (const [level, up] of [[y, 1], [y + DOWN, -1]] as const) {
        pen.flat(paint, -reach, level - tall / 2, reach * 2, tall);
        row(level, (x, i) => {
          if (kind === 0) pen.facet(wrap(i, 2) ? other : lime, [x, level + (tall / 2) * up], [x + size / 2, level - (tall / 2) * up], [x + size, level + (tall / 2) * up]);
          else if (kind === 1) {
            pen.facet(other, [x, level], [x + size / 2, level - tall / 2], [x + size, level], [x + size / 2, level + tall / 2]);
            pen.facet(paint, [x + size * 0.28, level], [x + size / 2, level - tall * 0.22], [x + size * 0.72, level], [x + size / 2, level + tall * 0.22]);
          } else {
            pen.flat(wrap(i, 2) ? other : lime, x + size * 0.12, level - tall * 0.34, size * 0.3, tall * 0.68);
            pen.disc(lime, x + size * 0.72, level, size * 0.13);
          }
        });
        for (const d of [-1, 1]) pen.flat(lerpColor(shade, ink, night ? 0.2 : 0.12), -reach, level + d * tall * 0.5 - 0.007, reach * 2, 0.014);
      }
      // Hand-drawn curves in the clay
      if (wall > 0.3) for (let i = Math.floor((-reach - offX) / 0.9); i * 0.9 + offX < reach; i++) for (const j of [0, 1]) for (const r of [0.1, 0.17, 0.24]) pen.arc(lerpColor(earth, lime, 0.14 + wall * 0.14), 0.02, offX + (i + j * 0.5) * 0.9, y + DOWN * 1.5 + 0.12, r, Math.PI, TAU);
    }
    // Leaf shade falls over the wall
    for (let i = Math.floor((-reach - offX) / 1.7) - 1; i * 1.7 + offX < reach + 1; i++) for (let j = Math.floor((-halfY - offY) / 1.5) - 1; j * 1.5 + offY < halfY + 1; j++) {
      const [a, b, c2] = rolls(placeAt(i, j, 77), 3);
      const [sx, sy] = [offX + i * 1.7 + a, offY + j * 1.5 + b];
      if (c2 < 0.6) for (let k = 0; k < 9; k++) {
        const [px, py] = [sx + k * 0.1, sy + k * 0.05 + k * k * 0.006];
        for (const side of [-1, 1]) pen.ball(withAlpha(ink, night ? 0.2 : 0.1), px + side * 0.03, py + side * 0.11, 0.028, 0.1, side * -0.5, 0);
      }
    }

    // ── The lizards
    const glass = single ? [0.9, 0.4, 0.66, 0.2].map((level) => toned(look, brights[0], level)) : [...brights.map((color) => toned(look, color, night ? 0.6 : 0.48)), ...brights.slice(0, 3).map((color) => toned(look, color, 0.78))];
    const beadsOf = (k: number, own: readonly number[]): { tones: [string, string, string]; kind: number } => {
      const clear = glass.filter((color) => contrastRatio(color, earth) > 1.5);
      const pool = clear.length > 0 ? clear : [contrastingColor(earth, [ink, pale])];
      const base = pool[wrap(k, pool.length)];
      const second = distinct(base, [white, pick(glass, own[0]), ink, pale].filter((color) => contrastRatio(color, base) > 1.8), 110);
      const third = distinct(second, [distinct(base, [pick(glass, own[1]), pick(glass, own[2]), white, ink], 95), ink, white], 80);
      return { tones: [base, second, third], kind: Math.floor(own[3] * BEAD_KINDS) };
    };
    const bead = 0.0205 * beadPatterns;
    const taleShift = Math.floor(seed[4] * TALES.length);
    const [order, stride] = [pick([1, 3, 5, 7], seed[5]), pick([2, 3, 5, 6], seed[6])];
    for (const people of [false, true]) for (let row = Math.floor((-halfY - offY) / DOWN) - 1; row <= Math.ceil((halfY - offY) / DOWN) + 1; row++) {
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      for (let col = Math.floor((-halfX - shift) / ACROSS) - 1; col <= Math.ceil((halfX - shift) / ACROSS) + 1; col++) {
        const own = rolls(placeAt(row, col), 14);
        const [x, y] = [shift + col * ACROSS + (own[4] - 0.5) * 0.12, offY + (row + 0.5) * DOWN + (own[5] - 0.5) * 0.08];
        if (x < -halfX - 0.8 || x > halfX + 0.8 || y < -halfY - 0.75 || y > halfY + 0.75) continue;
        const tale = TALES[wrap(col * order + row * stride + taleShift, TALES.length)];
        if (people !== (tale === 'cat' || tale === 'child' || tale === 'paint' || tale === 'threading') && !(tale === 'threading' && people)) continue;
        const dress = (hat: Hat, k = 0) => {
          const wear = wearOf(look, crowdAt(row, col, k), earth, glass);
          wear.hat = hat;
          return wear;
        };
        if (tale === 'cat') {
          const coat = night ? lerpColor(ink, pale, 0.62) : lerpColor(ink, pale, 0.16);
          pen.disc(withAlpha(ink, 0.2), x + 0.03, y + 0.3, 0.32, 0.04);
          const { tones } = beadsOf(col + row, own);
          pen.at(x, y + 0.3, 0.56, (p) => beadCat(p, coat, lerpColor(coat, night ? ink : pale, 0.3), distinct(coat, [tones[0], tones[1], near(look, 45, 0.76), pale], 110)), 0, own[6] < 0.5, 0.03);
          continue;
        }
        if (tale === 'child' || tale === 'paint') {
          pen.disc(withAlpha(ink, 0.2), x + 0.03, y + 0.31, 0.24, 0.035);
          if (tale === 'paint') pen.at(x - 0.08, y + 0.31, 0.64, (p) => drawPerson(p, dress('scarf'), STANCES.paint, { held: [(h) => {
            h.poly(clay, [[-0.09, 0], [0.09, 0], [0.07, 0.15], [-0.07, 0.15]], 0.02);
            h.disc(white, 0, 0.005, 0.08, 0.022);
          }, (h) => {
            h.line(near(look, 28, 0.35), 0.03, [-0.06, 0.05], [0.1, -0.09]);
            h.limb(white, [[0.1, -0.09], [0.16, -0.14]], [0.03, 0.01], 0.012);
          }] }), 0, own[6] < 0.5, 0.022);
          else {
            const wear = dress(own[7] < 0.5 ? 'bow' : 'band');
            wear.child = true;
            pen.at(x - 0.12, y + 0.31, 0.56, (p) => drawPerson(p, wear, STANCES.child), 0, false, 0.024);
            // A bowl of beads
            for (let k = 0; k < 9; k++) pen.ball(pick(glass, wrap(k * 0.37, 1)), x + 0.12 + (k % 4) * 0.04 + (k > 3 ? 0.02 : 0), y + 0.17 - Math.floor(k / 4) * 0.03, 0.027, 0.027, 0, 0.007);
            pen.form(near(look, 18, 0.36), (c) => {
              c.moveTo(x + 0.07, y + 0.18);
              c.lineTo(x + 0.31, y + 0.18);
              c.quadraticCurveTo(x + 0.29, y + 0.31, x + 0.19, y + 0.31);
              c.quadraticCurveTo(x + 0.09, y + 0.31, x + 0.07, y + 0.18);
            });
          }
          continue;
        }
        const size = lizardSize * (0.96 + own[8] * 0.12) * (tale === 'threading' ? 0.94 : 1);
        const main = beadsOf(col * 2 + row * 3 + Math.floor(seed[7] * 9), own);
        const tail = tale === 'swapped' ? beadsOf(col * 2 + row * 3 + 4 + Math.floor(seed[7] * 9), [own[9], own[10], own[0], wrap(own[3] + 0.4, 1)]) : undefined;
        // An S along a slanting line, the tail curls
        const turn = tale === 'threading' ? 0.1 : (own[9] - 0.5) * 0.9 + (own[6] < 0.5 ? Math.PI : 0);
        const flip = own[10] < 0.5 ? 1 : -1;
        const bend = 0.12 + own[11] * 0.1;
        const guide: Dot[] = ([[-0.5, 0.36], [-0.66, 0.18], [-0.52, -0.02], [-0.26, -0.02 + bend * 0.4], [0, bend * 0.6], [0.24, -bend * 0.3], [0.44, -bend * 0.55], [0.58, -bend * 0.2]] as const).map(([px, py]) => {
          const [qx, qy] = [px * size, py * flip * size];
          return [x + qx * Math.cos(turn) - qy * Math.sin(turn), y + qx * Math.sin(turn) + qy * Math.cos(turn)];
        });
        const spine = sampleLimb(guide, [0], 7);
        const { at } = beadLizard(pen, spine, size, { ...main, tail, ready: tale === 'threading' ? 0.74 : 1.01, losing: tale === 'losing' }, bead * size, own[12] * TAU, earth, 1.5);
        if (tale === 'threading') {
          // Its head is still a plain thread, and a grandmother has the needle
          const nose = at(0.99);
          const gx = x + 0.66 * size;
          const gy = y + 0.3;
          pen.disc(withAlpha(ink, 0.2), gx + 0.03, gy + 0.01, 0.26, 0.035);
          const wear = dress('scarf', 1);
          wear.hair = lerpColor(ink, pale, 0.8);
          wear.style = 2;
          wear.legs = 'skirt';
          pen.at(gx, gy, 0.66, (p) => drawPerson(p, wear, STANCES.thread, { head: (h) => {
            for (const ex of [0.26, 0.74]) h.arc(ink, 0.08, ex, 0, 0.19, 0, TAU);
          } }), 0, true, 0.022);
          const hand: Dot = [gx - 0.2 * 0.66, gy - 0.24 * 0.66];
          pen.curve(distinct(earth, [white, ink], 80), 0.014, [nose, between(nose, [hand[0], hand[1] + 0.1], 0.5), hand]);
          for (const u of [0.25, 0.5, 0.75]) pen.ball(main.tones[Math.floor(u * 4) % 3], ...between(nose, [hand[0], hand[1] + 0.03], u), 0.024, 0.024, 0, 0.007);
        }
      }
    }
    ctx.restore();
  },
};
