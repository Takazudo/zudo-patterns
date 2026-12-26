import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'islandSize', label: 'Island Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'boats', label: 'Boats', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'lagoon', label: 'Lagoon (narrow to wide)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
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

// ── Woven, printed and painted patterns. The caller clips them to a shape. ─────────

type Motif = (c: Ctx, x: number, y: number, r: number, i: number, j: number) => void;
const rhomb: Motif = (c, x, y, r) => {
  c.moveTo(x, y - r);
  c.lineTo(x + r * 0.8, y);
  c.lineTo(x, y + r);
  c.lineTo(x - r * 0.8, y);
  c.closePath();
};
const spot: Motif = (c, x, y, r) => {
  c.moveTo(x + r, y);
  c.arc(x, y, r, 0, TAU);
};
const MOTIFS: Record<string, Motif> = {
  dots: (c, x, y, r) => spot(c, x, y, r * 0.62, 0, 0),
  diamonds: rhomb,
  checks: (c, x, y, r, i, j) => {
    if (wrap(i + j, 2) === 0) c.rect(x - r, y - r, r * 2, r * 2);
  },
  triangles: (c, x, y, r) => {
    c.moveTo(x, y - r * 0.8);
    c.lineTo(x + r * 0.86, y + r * 0.72);
    c.lineTo(x - r * 0.86, y + r * 0.72);
    c.closePath();
  },
  stars: (c, x, y, r) => {
    for (let k = 0; k < 16; k++) {
      const [a, q] = [(k / 16) * TAU - Math.PI / 2, k % 2 ? r * 0.44 : r * 0.96];
      if (k) c.lineTo(x + Math.cos(a) * q, y + Math.sin(a) * q);
      else c.moveTo(x + Math.cos(a) * q, y + Math.sin(a) * q);
    }
    c.closePath();
  },
  flowers: (c, x, y, r) => {
    for (let k = 0; k < 5; k++) spot(c, x + Math.cos((k / 5) * TAU - 1.57) * r * 0.56, y + Math.sin((k / 5) * TAU - 1.57) * r * 0.56, r * 0.36, 0, 0);
  },
  hearts: (c, x, y, r) => {
    c.moveTo(x, y + r * 0.8);
    c.bezierCurveTo(x - r * 1.5, y - r * 0.3, x - r * 0.6, y - r * 1.1, x, y - r * 0.35);
    c.bezierCurveTo(x + r * 0.6, y - r * 1.1, x + r * 1.5, y - r * 0.3, x, y + r * 0.8);
  },
  leaves: (c, x, y, r, i) => {
    const s = wrap(i, 2) ? 1 : -1;
    c.moveTo(x - r * 0.7 * s, y + r * 0.8);
    c.quadraticCurveTo(x - r * 0.9 * s, y - r * 0.6, x + r * 0.7 * s, y - r * 0.8);
    c.quadraticCurveTo(x + r * 0.9 * s, y + r * 0.6, x - r * 0.7 * s, y + r * 0.8);
  },
};
const WEAVES = ['bands', 'dots', 'zigzag', 'diamonds', 'stripes', 'checks', 'waves', 'stars', 'scales', 'triangles', 'slant', 'flowers', 'tartan', 'rings', 'nordic', 'hearts', 'argyle', 'leaves'] as const;
type Weave = (typeof WEAVES)[number];

/** Fills an area with one of the patterns. `step` is the size of one repeat. */
function weave(pen: Pen, kind: Weave, mark: string, second: string, [x0, y0, x1, y1]: readonly [number, number, number, number], wanted: number) {
  const { ctx, pixel } = pen;
  const step = Math.max(wanted, 5 / pixel);
  const [i0, i1, j0, j1] = [Math.floor(x0 / step) - 1, Math.ceil(x1 / step) + 1, Math.floor(y0 / step) - 1, Math.ceil(y1 / step) + 1];
  const grid = (motif: Motif, color: string, size = 0.5, brick = true) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) motif(ctx, (i + (brick && wrap(j, 2) ? 0.5 : 0)) * step, j * step, step * size, i, j);
    ctx.fill();
  };
  const rows = (color: string, width: number, trace: (c: Ctx, y: number, j: number) => void) => pen.stroke(color, width, (c) => {
    for (let j = j0; j <= j1; j++) trace(c, j * step, j);
  });
  const zig = (lift: number, half = 0.5) => (c: Ctx, y: number) => {
    for (let i = i0; i <= i1; i++) {
      const [px, py] = [i * step, y + (wrap(i, 2) ? lift : -lift) * step];
      if (i === i0) c.moveTo(px * half * 2, py);
      else c.lineTo(px * half * 2, py);
    }
  };
  if (kind === 'bands') for (let j = j0; j <= j1; j++) pen.flat(wrap(j, 3) === 2 ? second : mark, x0, j * step, x1 - x0, step * (wrap(j, 3) === 2 ? 0.24 : 0.5));
  else if (kind === 'stripes') for (let i = i0; i <= i1; i++) pen.flat(wrap(i, 3) === 2 ? second : mark, i * step, y0, step * (wrap(i, 3) === 2 ? 0.24 : 0.5), y1 - y0);
  else if (kind === 'zigzag') rows(mark, step * 0.36, zig(0.3));
  else if (kind === 'waves') rows(mark, step * 0.34, (c, y) => {
    c.moveTo(i0 * step, y);
    for (let i = i0; i <= i1; i++) c.quadraticCurveTo((i + 0.5) * step, y + (wrap(i, 2) ? 0.6 : -0.6) * step, (i + 1) * step, y);
  });
  else if (kind === 'scales') rows(mark, step * 0.17, (c, y, j) => {
    for (let i = i0; i <= i1; i++) {
      const x = (i + (wrap(j, 2) ? 0.5 : 0)) * step;
      c.moveTo(x + step * 0.5, y);
      c.arc(x, y, step * 0.5, 0, Math.PI);
    }
  });
  else if (kind === 'slant') pen.stroke(mark, step * 0.4, (c) => {
    const h = y1 - y0;
    for (let i = i0 - Math.ceil(h / step); i <= i1; i++) {
      c.moveTo(i * step, y0);
      c.lineTo(i * step + h, y1);
    }
  });
  else if (kind === 'tartan') {
    for (let i = i0; i <= i1; i++) pen.flat(withAlpha(mark, 0.55), i * step * 1.4, y0, step * 0.6, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(withAlpha(mark, 0.55), x0, j * step * 1.4, x1 - x0, step * 0.6);
    for (let i = i0; i <= i1; i++) pen.flat(second, i * step * 1.4 + step * 0.95, y0, step * 0.12, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(second, x0, j * step * 1.4 + step * 0.95, x1 - x0, step * 0.12);
  } else if (kind === 'rings') {
    grid(MOTIFS.dots, mark, 0.7);
    grid(MOTIFS.dots, second, 0.34);
  } else if (kind === 'nordic') for (let j = j0; j <= j1; j++) {
    const y = j * step;
    const row = wrap(j, 4);
    if (row === 0) pen.flat(mark, x0, y - step * 0.16, x1 - x0, step * 0.32);
    else {
      ctx.fillStyle = row === 2 ? second : mark;
      ctx.beginPath();
      for (let i = i0; i <= i1; i++) (row === 2 ? rhomb : MOTIFS.triangles)(ctx, i * step, y, step * (row === 2 ? 0.46 : 0.4), i, j);
      ctx.fill();
    }
  } else if (kind === 'argyle') {
    ctx.fillStyle = mark;
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (wrap(i + j, 2) === 0) rhomb(ctx, i * step, j * step * 1.25, step * 1.25, i, j);
    ctx.fill();
    pen.stroke(second, step * 0.09, (c) => {
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (wrap(i + j, 2) === 0) rhomb(c, i * step, j * step * 1.25 + step * 1.25, step * 1.25, i, j);
    });
  } else {
    grid(MOTIFS[kind], mark, 0.5, kind !== 'checks');
    if (kind === 'flowers') grid(MOTIFS.dots, second, 0.22);
  }
}

const POSES = {
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.56], [0.22, -1.02]], feet: [[-0.08, 0], [0.08, 0]], arms: [1, -1], mood: 'laugh' },
  give: { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.28, -0.66], [0.3, -0.62]], feet: [[-0.09, 0], [0.09, 0]], mood: 'smile' },
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.24, -1.0], [0.24, -1.0]], feet: [[-0.09, 0], [0.09, 0]], face: 0, arms: [-1, 1], mood: 'laugh' },
  read: { hip: [0, -0.07], neck: [-0.05, -0.38], hands: [[0.17, -0.32], [0.18, -0.28]], feet: [[0.3, -0.02], [0.36, 0]], mood: 'smile' },
  row: { hip: [0, -0.12], neck: [-0.06, -0.43], hands: [[0.2, -0.34], [0.22, -0.3]], feet: [[0.26, -0.08], [0.3, -0.06]], mood: 'smile' },
  pull: { hip: [-0.08, -0.42], neck: [-0.18, -0.72], hands: [[0.12, -0.6], [0.14, -0.56]], feet: [[0.06, 0], [-0.16, 0]], mood: 'puff' },
  lie: { hip: [0.28, -0.05], neck: [-0.04, -0.12], hands: [[-0.2, -0.2], [0.1, 0.02]], feet: [[0.72, -0.04], [0.7, 0]], mood: 'sleep' },
} satisfies Record<string, Pose>;

/** A letter with a flap and a stamp */
function letter(pen: Pen, x: number, y: number, size: number, turn: number, paper: string, stamp: string) {
  pen.at(x, y, size, (p) => {
    p.box(paper, -0.5, -0.34, 1, 0.68, 0.03);
    p.line(deep(p.look, paper, 0.55), 0.05, [-0.46, -0.3], [0, 0.06], [0.46, -0.3]);
    p.disc(stamp, 0, 0.02, 0.12);
  }, turn, false, 0.07);
}

function sack(pen: Pen, x: number, y: number, size: number, cloth: string, paper: string, stamp: string) {
  letter(pen, x - size * 0.16, y - size * 0.95, size * 0.5, -0.5, paper, stamp);
  letter(pen, x + size * 0.18, y - size * 0.98, size * 0.5, 0.4, paper, stamp);
  pen.at(x, y, size, (p) => {
    p.blob(cloth, [[-0.42, 0], [-0.46, -0.34], [-0.26, -0.74], [-0.34, -0.88], [0.34, -0.88], [0.26, -0.74], [0.46, -0.34], [0.42, 0]]);
    p.line(stamp, 0.08, [-0.27, -0.72], [0.27, -0.72]);
    p.box(paper, -0.2, -0.46, 0.4, 0.27, 0.03, 0.04);
    p.line(stamp, 0.05, [-0.19, -0.44], [0, -0.3], [0.19, -0.44]);
  }, 0, false, 0.06);
}

function palm(pen: Pen, x: number, y: number, size: number, lean: number, trunk: string, leaf: string, nut: string) {
  pen.at(x, y, size, (p) => {
    const top: Dot = [lean, -0.9];
    p.limb(trunk, [[0, 0], [lean * 0.15, -0.4], top], [0.06, 0.04, 0.032]);
    for (const k of [0.2, 0.4, 0.6, 0.8]) p.line(deep(p.look, trunk, 0.4), 0.014, [lean * k * k - 0.04, -0.9 * k], [lean * k * k + 0.04, -0.9 * k - 0.02]);
    for (const [k, a] of [-2.9, -0.2, -2.35, -0.8, -1.55, 2.75, 0.4].entries()) {
      const far = 0.42;
      const [ex, ey] = [top[0] + Math.cos(a) * far, top[1] + Math.sin(a) * far * 0.6 + 0.12];
      const mid: Dot = [top[0] + Math.cos(a) * far * 0.55, top[1] + Math.sin(a) * far * 0.8 - 0.1];
      p.form(k % 2 ? leaf : deep(p.look, leaf, 0.14), (c) => {
        c.moveTo(...top);
        c.quadraticCurveTo(mid[0], mid[1] - 0.07, ex, ey);
        c.quadraticCurveTo(mid[0], mid[1] + 0.09, ...top);
      });
    }
    for (const s of [-1, 0, 1]) p.ball(nut, top[0] + s * 0.05, top[1] + 0.05 - Math.abs(s) * 0.02, 0.042);
  }, 0, false, 0.024);
}

function house(pen: Pen, x: number, y: number, size: number, wall: string, roof: string, door: string) {
  pen.at(x, y, size, (p) => {
    for (const s of [-0.26, 0.26]) p.limb(deep(p.look, wall, 0.5), [[s, 0], [s, -0.14]], [0.03, 0.03]);
    p.box(wall, -0.34, -0.56, 0.68, 0.46);
    for (const k of [0, 1, 2]) p.line(deep(p.look, wall, 0.16), 0.014, [-0.33, -0.22 - k * 0.11], [0.33, -0.22 - k * 0.11]);
    p.box(door, -0.08, -0.42, 0.18, 0.32, [0.05, 0.05, 0, 0]);
    p.box(p.look.night ? near(p.look, 46, 0.86) : light(p.look, wall, 0.7), 0.17, -0.4, 0.12, 0.13);
    p.poly(roof, [[-0.48, -0.5], [-0.2, -0.88], [0.2, -0.88], [0.48, -0.5]]);
    for (const k of [0, 1, 2]) p.stroke(deep(p.look, roof, 0.3), 0.018, (c) => {
      for (let i = 0; i < 6 - k; i++) {
        const cx = (i - (5 - k) / 2) * 0.15;
        c.moveTo(cx - 0.06, -0.55 - k * 0.11);
        c.quadraticCurveTo(cx, -0.5 - k * 0.11, cx + 0.06, -0.55 - k * 0.11);
      }
    });
    p.line(deep(p.look, wall, 0.5), 0.035, [0.0, -0.1], [0.0, 0.02]);
  }, 0, false, 0.026);
}

type Isle = 'much' | 'tie' | 'village' | 'swim' | 'nap' | 'market' | 'palms';
const ISLES: readonly Isle[] = ['much', 'tie', 'village', 'swim', 'market', 'nap', 'village', 'palms', 'tie'];
type Swimmer = 'boat' | 'turtle' | 'dolphin' | 'canoe';
const TRAFFIC: readonly Swimmer[] = ['boat', 'turtle', 'boat', 'canoe', 'dolphin', 'boat', 'canoe'];
const ACROSS = 1.72;
const DOWN = 0.98;

// scheme-mode: semantic — sea toned from the bg, foregrounds for sails, houses and clothes
export const coralIslandPostBoats: PatternGenerator = {
  name: 'coral-island-post-boats',
  displayName: 'Coral Island Post Boats',
  description:
    'Between the coral islands the post goes by boat: a turtle carries the express letters, one parcel is a coconut, an island with a single house gets the most mail, a dolphin reads the postcards, and the postwoman ties up her boat at a palm.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const islandSize = getParam(options, paramDefs, 'islandSize');
    const boats = getParam(options, paramDefs, 'boats');
    const lagoon = getParam(options, paramDefs, 'lagoon');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.4, 138);
    const seed = rolls(forkRand(rand), 9);
    const placeAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const seaAt = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.01);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(seed[0] - 0.5) * ACROSS, (seed[1] - 0.5) * DOWN];
    const white = lerpColor(pale, '#ffffff', 0.4);
    const paints = single ? [0.4, 0.7, 0.24].map((level) => toned(look, brights[0], level)) : brights.map((color) => toned(look, color, night ? 0.64 : 0.52));
    const softs = single ? [0.94, 0.8].map((level) => toned(look, brights[0], level)) : brights.map((color) => toned(look, color, 0.82));
    const water = near(look, 195, 0.5);
    const teal = single ? water : lerpColor(water, near(look, 165, 0.6), 0.35);
    const deepSea = night ? toned(look, water, 0.24) : toned(look, water, 0.52);
    const sea = (t: number) => (night ? lerpColor(deepSea, toned(look, teal, 0.62), t) : lerpColor(deepSea, toned(look, teal, 0.9), t));
    const sand = single ? lerpColor(pale, toned(look, brights[0], 0.8), 0.25) : lerpColor(near(look, 42, 0.88), white, 0.35);
    const coral = single ? toned(look, brights[0], 0.62) : near(look, 8, 0.66);
    const green = single ? toned(look, brights[0], 0.5) : near(look, 130, night ? 0.5 : 0.46);
    const wood = single ? toned(look, brights[0], 0.34) : near(look, 26, 0.4);
    const paper = white;
    const stamp = single ? toned(look, brights[0], 0.4) : near(look, 4, 0.5);
    const isleShift = Math.floor(seed[2] * ISLES.length);
    const trafficShift = Math.floor(seed[3] * TRAFFIC.length);
    const [order, stride] = [pick([1, 2, 4, 5, 7], seed[4]), pick([2, 4, 5], seed[5])];

    // ── Deep water with long soft waves
    pen.flat(sea(0), -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    interface Atoll {
      x: number;
      y: number;
      r: number;
      row: number;
      col: number;
      own: number[];
      ring: (scale: number) => Dot[];
    }
    const atolls: Atoll[] = [];
    for (let row = Math.floor((-halfY - offY) / DOWN) - 1; row <= Math.ceil((halfY - offY) / DOWN) + 2; row++) {
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      for (let col = Math.floor((-halfX - shift) / ACROSS) - 1; col <= Math.ceil((halfX - shift) / ACROSS) + 1; col++) {
        const own = rolls(placeAt(row, col), 20);
        const [x, y] = [shift + col * ACROSS + (own[0] - 0.5) * 0.14, offY + row * DOWN + (own[1] - 0.5) * 0.12];
        const r = (0.47 + own[2] * 0.09) * islandSize;
        atolls.push({ x, y, r, row, col, own, ring: (scale) => Array.from({ length: 11 }, (_, k) => polar(r * scale * (1 + (own[4 + k] - 0.5) * 0.16), (k / 11) * TAU, 0, 0)).map(([a, b]): Dot => [x + a, y + b * 0.66]) });
      }
    }
    // Rings of ever lighter water around all islands together
    for (const [scale, t] of [[1.95, 0.16], [1.68, 0.36], [1.42, 0.6]] as const) {
      ctx.fillStyle = sea(t);
      for (const { ring, x, y } of atolls) if (Math.abs(x) - 1.3 < halfX && Math.abs(y) - 1 < halfY) {
        ctx.beginPath();
        traceSmooth(ctx, ring(scale));
        ctx.fill();
      }
    }

    // ── Fish, rays and waves
    const cell = 0.42;
    for (let j = Math.floor((-halfY - offY) / cell) - 1; j <= Math.ceil((halfY - offY) / cell) + 1; j++) for (let i = Math.floor((-halfX - offX) / cell) - 1; i <= Math.ceil((halfX - offX) / cell) + 1; i++) {
      const own = rolls(seaAt(j, i), 5);
      const [x, y] = [offX + (i + own[0]) * cell, offY + (j + own[1]) * cell];
      const flip = own[2] < 0.5;
      const shade = lerpColor(sea(0), night ? pale : ink, night ? 0.2 : 0.22);
      if (own[3] < 0.3) pen.at(x, y, 0.1 + own[4] * 0.04, (p) => {
        for (const [dx, dy] of [[0, 0], [1.3, 0.5], [0.5, 1.1]]) {
          p.disc(shade, dx, dy, 0.42, 0.2);
          p.facet(shade, [dx - 0.35, dy], [dx - 0.75, dy - 0.24], [dx - 0.75, dy + 0.24]);
        }
      }, 0.2, flip);
      else if (own[3] < 0.36) pen.at(x, y, 0.17, (p) => {
        p.form(shade, (c) => {
          c.moveTo(0.7, 0);
          c.quadraticCurveTo(0.4, -0.3, -0.1, -0.9);
          c.quadraticCurveTo(-0.2, -0.2, -0.5, 0);
          c.quadraticCurveTo(-0.2, 0.2, -0.1, 0.9);
          c.quadraticCurveTo(0.4, 0.3, 0.7, 0);
        }, 0);
        p.line(shade, 0.09, [-0.4, 0], [-1.2, 0.1]);
      }, own[4] * 1.2 - 0.6, flip);
      else if (own[3] < 0.62) pen.stroke(lerpColor(sea(0), white, night ? 0.24 : 0.4), 0.016, (c) => {
        c.moveTo(x, y);
        c.quadraticCurveTo(x + 0.05, y - 0.05, x + 0.1, y);
        c.quadraticCurveTo(x + 0.15, y - 0.05, x + 0.2, y);
      });
    }

    // ── The atolls: foam, coral reef, lagoon, sand, green
    const wide = 1.2;
    const beach = 1.02 - lagoon * 0.24;
    const spread = 0.86 - lagoon * 0.24;
    for (const { x, y, ring, own } of atolls) {
      if (Math.abs(x) - 1 > halfX || Math.abs(y) - 0.7 > halfY) continue;
      pen.blob(white, ring(wide + 0.07), 0);
      pen.blob(coral, ring(wide), 0.008);
      const reef = ring((wide + 1.1) / 2);
      for (const [k, [a, b]] of reef.entries()) for (const t of [0, 0.33, 0.66]) {
        const [px, py] = between([a, b], reef[(k + 1) % reef.length], t);
        const j = k * 3 + Math.round(t * 3);
        pen.disc(j % 3 ? light(look, coral, 0.4) : distinct(coral, [paints[j % paints.length], white], 60), px, py, 0.028 - (j % 2) * 0.007, 0.022 - (j % 2) * 0.006);
      }
      pen.blob(sea(1), ring(1.03), 0.006);
      if (lagoon > 0.3) pen.curve(lerpColor(sea(1), white, 0.6), 0.014, ring((1.03 + beach) / 2), true);
      pen.blob(sand, ring(beach), 0);
      pen.blob(lerpColor(sand, wood, 0.12), ring(spread), 0);
      pen.blob(green, ring(spread * 0.9), 0);
      for (let k = 0; k < 7; k++) pen.disc(light(look, green, 0.18), x + (own[4 + k] - 0.5) * 0.6, y + (own[10 + k] - 0.5) * 0.28, 0.05, 0.025);
    }

    // ── Everything that stands or swims, from the back to the front
    interface Actor {
      y: number;
      draw: () => void;
    }
    const actors: Actor[] = [];
    for (const { x, y, row, col, own, r } of atolls) {
      if (Math.abs(x) - 1.9 > halfX || y - 1.4 > halfY || y + 0.9 < -halfY) continue;
      const wearFor = (k: number, hat?: Hat): Wear => {
        const roll = crowdAt(row, col, k);
        const wear = wearOf(look, roll, k < 5 ? green : sea(0.5), [...paints, ...softs]);
        const h = roll();
        wear.hat = hat ?? (h < 0.2 ? 'straw' : h < 0.32 ? 'scarf' : h < 0.4 ? 'band' : 'none');
        if (h > 0.75 && wear.style !== 6) wear.child = true;
        return wear;
      };
      const post = (k: number): Wear => {
        const wear = wearFor(k, 'cap');
        return { ...wear, child: false, hatColor: stamp, top: distinct(wear.skin, [stamp, ink], 60), trim: white, cloth: 3 };
      };
      const S = 0.35;
      const man = (k: number, dx: number, dy: number, pose: Pose, extra: Extras = {}, mirror = false, wear = wearFor(k), size = S) => actors.push({
        y: y + dy,
        draw: () => pen.at(x + dx, y + dy, size, (p) => {
          p.disc(withAlpha(ink, 0.22), 0.02, 0, 0.2, 0.05);
          drawPerson(p, wear, pose, extra);
        }, 0, mirror, 0.028),
      });
      const put = (dy: number, draw: (px: number, py: number) => void, dx = 0) => actors.push({ y: y + dy, draw: () => draw(x + dx, y + dy) });
      const isle = ISLES[wrap(col * order + row * stride + isleShift, ISLES.length)];
      const [roofA, roofB] = [paints[wrap(col + row * 2, paints.length)], paints[wrap(col * 2 + row + 3, paints.length)]];
      const wallA = distinct(roofA, [softs[wrap(col + 1, softs.length)], white], 60);
      const wallB = distinct(roofB, [softs[wrap(col + 3, softs.length)], white], 60);
      const tree = (dx: number, dy: number, size: number, lean: number) => put(dy, (px, py) => palm(pen, px, py, size, lean, light(look, wood, 0.24), night ? light(look, green, 0.25) : deep(look, green, 0.24), wood), dx);
      const home = (dx: number, dy: number, size: number, second = false) => put(dy, (px, py) => house(pen, px, py, size, second ? wallB : wallA, second ? roofB : roofA, second ? roofA : roofB), dx);
      const mail = (h: Pen) => letter(h, 0.02, -0.05, 0.26, 0.2, paper, stamp);
      if (isle === 'much') {
        // One house, and the most mail of all
        tree(-0.24, -0.06, 0.52, -0.16);
        home(-0.02, -0.03, 0.46);
        put(0.06, (px, py) => {
          for (const [k, [dx, dy]] of ([[-0.17, 0.02], [0.0, 0.04], [0.16, 0.02], [-0.09, -0.05], [0.08, -0.05], [0.0, -0.12], [0.26, 0.05]] as const).entries()) letter(pen, px + dx, py + dy, 0.17, (k % 3) * 0.35 - 0.35, paper, k % 2 ? stamp : paints[wrap(k, paints.length)]);
        }, 0.12);
        man(0, 0.12, -0.02, POSES.cheer);
        put(0.12, (px, py) => sack(pen, px, py, 0.17, light(look, wood, 0.35), paper, stamp), -0.27);
      } else if (isle === 'tie') {
        tree(0.22, 0.0, 0.62, 0.12);
        tree(-0.12, -0.12, 0.48, -0.14);
        man(0, 0.02, 0.06, POSES.pull, { held: [null, (h) => h.curve(paper, 0.03, [[0, 0], [0.18, -0.06], [0.42, -0.08]])] }, false, post(0), 0.4);
        put(0.12, (px, py) => sack(pen, px, py, 0.18, light(look, wood, 0.35), paper, stamp), -0.24);
        man(1, 0.34, 0.1, POSES.wave, {}, true);
      } else if (isle === 'village') {
        home(-0.2, -0.06, 0.38);
        home(0.18, -0.08, 0.36, true);
        tree(-0.02, -0.14, 0.6, own[3] < 0.5 ? 0.14 : -0.14);
        man(0, -0.04, 0.05, POSES.give, { held: [null, mail] }, false, post(0));
        man(1, 0.17, 0.07, POSES.give, {}, true);
        man(2, -0.3, 0.1, POSES.wave);
      } else if (isle === 'swim') {
        tree(-0.22, -0.04, 0.6, -0.14);
        tree(-0.1, 0.0, 0.46, 0.12);
        man(0, 0.12, 0.02, POSES.read, { held: [null, mail] });
        // Head and arms in the lagoon
        put(r * 0.62, (px, py) => pen.at(px, py, S, (p) => {
          const wear = wearFor(3, 'none');
          p.disc(lerpColor(sea(1), white, 0.7), 0, 0, 0.26, 0.09);
          p.limb(wear.skin, [[0.06, -0.02], [0.2, -0.1], [0.27, -0.24]], [0.035, 0.03, 0.024]);
          p.at(0, -0.12, 0.11, (h) => drawHead(h, wear, 1, 'laugh'), 0, false, 0.13);
          p.disc(sea(1), 0, 0.03, 0.18, 0.045);
          letter(p, 0.29, -0.33, 0.24, 0.3, paper, stamp);
        }, 0, false, 0.028), 0.16);
      } else if (isle === 'nap') {
        tree(-0.28, 0.02, 0.58, 0.02);
        tree(0.3, 0.02, 0.58, -0.02);
        put(0.03, (px, py) => {
          pen.at(px - 0.06, py - 0.14, S, (p) => drawPerson(p, wearFor(0, 'straw'), POSES.lie), 0, false, 0.028);
          pen.form(roofA, (c) => {
            c.moveTo(px - 0.28, py - 0.24);
            c.quadraticCurveTo(px, py - 0.12, px + 0.28, py - 0.24);
            c.quadraticCurveTo(px, py + 0.04, px - 0.28, py - 0.24);
          });
        });
        put(0.12, (px, py) => sack(pen, px, py, 0.19, light(look, wood, 0.35), paper, stamp), 0.08);
      } else if (isle === 'market') {
        // The post office has a striped awning
        tree(0.26, -0.08, 0.54, 0.16);
        put(-0.02, (px, py) => {
          for (const s of [-0.19, 0.19]) pen.limb(wood, [[px + s, py], [px + s, py - 0.26]], [0.012, 0.012]);
          pen.box(light(look, wood, 0.3), px - 0.2, py - 0.12, 0.4, 0.13);
          for (let k = 0; k < 6; k++) pen.form(k % 2 ? white : roofA, (c) => {
            const ax = px - 0.24 + k * 0.08;
            c.moveTo(ax + 0.01, py - 0.34);
            c.lineTo(ax + 0.07, py - 0.34);
            c.lineTo(ax + 0.08, py - 0.25);
            c.arc(ax + 0.04, py - 0.25, 0.04, 0, Math.PI);
            c.closePath();
          }, 0.007);
          for (const k of [0, 1, 2]) letter(pen, px - 0.12 + k * 0.12, py - 0.14, 0.11, 0.1, paper, stamp);
        }, -0.08);
        man(0, 0.2, 0.05, POSES.give, { held: [null, mail] }, true);
        man(1, 0.33, 0.1, POSES.give, { held: [null, mail] }, true);
        // A coconut as a parcel
        put(0.12, (px, py) => {
          pen.ball(wood, px, py - 0.06, 0.075, 0.07);
          for (const k of [-0.035, 0.035]) pen.line(light(look, wood, 0.3), 0.008, [px + k, py - 0.1], [px + k * 1.2, py - 0.04]);
          pen.line(paper, 0.015, [px, py - 0.13], [px, py + 0.01]);
          for (const s of [-1, 1]) pen.ball(stamp, px + s * 0.03, py - 0.145, 0.028, 0.018, s * 0.4);
        }, -0.2);
      } else {
        for (const [dx, dy, size, lean] of [[-0.26, 0.0, 0.5, -0.14], [-0.08, -0.12, 0.66, -0.05], [0.12, -0.08, 0.58, 0.12], [0.27, 0.02, 0.46, 0.16]] as const) tree(dx, dy, size, lean);
        man(0, -0.04, 0.07, POSES.cheer);
        man(1, 0.14, 0.09, POSES.read, { held: [null, mail] });
      }

      // ── Boats and carriers in the channel to the right
      const kind = TRAFFIC[wrap(col * 3 + row * 2 + trafficShift, TRAFFIC.length)];
      const busy = own[18] < boats;
      const mirror = own[19] < 0.5;
      const [bx, by] = [ACROSS / 2 + (own[17] - 0.5) * 0.08, 0.13];
      if (!busy) continue;
      actors.push({
        y: y + by - 0.05,
        draw: () => pen.at(x + bx, y + by, 0.62, (p) => {
          const hull = paints[wrap(col + row + 1, paints.length)];
          const cloth = distinct(hull, [softs[wrap(col * 2 + row, softs.length)], white, ink], 90);
          const wake = lerpColor(sea(0.3), white, 0.65);
          for (const k of [0, 1]) p.curve(wake, 0.02, [[-0.62 - k * 0.12, 0.05 + k * 0.05], [-0.4, 0.1 + k * 0.05], [0, 0.12 + k * 0.05], [0.4, 0.09 + k * 0.05]]);
          if (kind === 'turtle') {
            const skin = night ? light(look, green, 0.3) : green;
            for (const [a, b] of [[[-0.2, 0.04], [-0.42, 0.14]], [[0.18, 0.06], [0.3, 0.2]]] as const) p.limb(deep(look, skin, 0.15), [a, b], [0.07, 0.04]);
            p.limb(skin, [[0.3, -0.02], [0.46, -0.1]], [0.07, 0.06]);
            p.ball(skin, 0.54, -0.14, 0.11, 0.09);
            p.disc(ink, 0.58, -0.17, 0.018);
            p.arc(ink, 0.014, 0.57, -0.14, 0.05, 0.3, 1.8);
            p.box(stamp, 0.44, -0.27, 0.17, 0.07, 0.03);
            p.line(stamp, 0.03, [0.58, -0.21], [0.68, -0.2]);
            const shell = (c: Ctx) => {
              c.moveTo(-0.42, 0.06);
              c.bezierCurveTo(-0.36, -0.36, 0.3, -0.36, 0.38, 0.06);
              c.closePath();
            };
            p.form(hull, shell);
            p.clip(shell, () => weave(p, 'scales', cloth, cloth, [-0.45, -0.32, 0.42, 0.08], 0.17));
            sack(p, -0.04, -0.2, 0.34, light(look, wood, 0.35), paper, stamp);
          } else if (kind === 'dolphin') {
            const skin = single ? toned(look, brights[0], 0.62) : toned(look, near(look, 215, 0.5), night ? 0.66 : 0.4);
            p.form(skin, (c) => {
              c.moveTo(-0.5, 0.1);
              c.bezierCurveTo(-0.3, -0.4, 0.2, -0.56, 0.4, -0.3);
              c.quadraticCurveTo(0.56, -0.28, 0.6, -0.2);
              c.quadraticCurveTo(0.48, -0.17, 0.38, -0.18);
              c.bezierCurveTo(0.24, -0.1, 0.16, 0, 0.12, 0.12);
              c.closePath();
            });
            p.form(light(look, skin, 0.55), (c) => {
              c.moveTo(0.42, -0.19);
              c.bezierCurveTo(0.2, -0.16, 0.02, -0.06, -0.08, 0.11);
              c.lineTo(0.12, 0.12);
              c.quadraticCurveTo(0.2, -0.06, 0.42, -0.19);
            }, 0);
            p.poly(skin, [[-0.08, -0.38], [-0.14, -0.56], [0.08, -0.45]]);
            p.limb(skin, [[0.16, -0.08], [0.3, 0.02]], [0.045, 0.03]);
            const line = distinct(skin, [ink, white], 80);
            p.ball(white, 0.33, -0.31, 0.05, 0.05, 0, 0.012);
            p.disc(ink, 0.35, -0.3, 0.022);
            p.arc(line, 0.014, 0.42, -0.26, 0.07, 0.6, 2);
            // It holds up a card with a picture of an island
            p.at(0.62, -0.02, 1, (q) => {
              q.box(paper, -0.18, -0.13, 0.36, 0.26, 0.01);
              q.flat(near(look, 200, 0.75), -0.15, -0.1, 0.3, 0.2);
              q.disc(near(look, 45, 0.75), 0.07, -0.04, 0.035);
              q.disc(green, -0.04, 0.09, 0.1, 0.05);
            }, 0.12);
            p.disc(sea(0.36), -0.18, 0.13, 0.42, 0.05);
          } else {
            const sail = kind === 'boat';
            p.at(sail ? 0.18 : -0.2, 0.0, 0.62, (q) => drawPerson(q, sail ? post(6) : wearFor(6), POSES.row), 0, sail, 0.028);
            if (sail) {
              p.limb(wood, [[-0.08, 0.02], [-0.08, -0.92]], [0.018, 0.014]);
              const cut = (c: Ctx) => {
                c.moveTo(-0.05, -0.92);
                c.quadraticCurveTo(0.42, -0.7, 0.46, -0.26);
                c.quadraticCurveTo(0.2, -0.36, -0.05, -0.3);
                c.closePath();
              };
              const back = (c: Ctx) => {
                c.moveTo(-0.11, -0.84);
                c.quadraticCurveTo(-0.42, -0.56, -0.5, -0.24);
                c.quadraticCurveTo(-0.28, -0.32, -0.11, -0.28);
                c.closePath();
              };
              for (const [k, trace] of [back, cut].entries()) {
                const base = k ? cloth : white;
                const mark = k ? distinct(cloth, [hull, stamp, white], 80) : hull;
                p.form(base, trace);
                p.clip(trace, () => weave(p, pick(['stripes', 'zigzag', 'bands', 'diamonds', 'dots', 'triangles', 'checks', 'waves'] as const, own[k ? 16 : 15]), mark, mark, [-0.5, -0.95, 0.5, -0.2], 0.15));
              }
              letter(p, -0.23, -0.44, 0.17, 0, paper, stamp);
              p.poly(stamp, [[-0.08, -0.93], [-0.26, -1.0], [-0.08, -1.06]]);
            } else {
              p.line(wood, 0.03, [0.06, -0.28], [-0.04, 0.16]);
              p.ball(wood, -0.05, 0.17, 0.035, 0.07, 0.4);
            }
            sack(p, sail ? -0.34 : 0.2, 0.02, 0.3, light(look, wood, 0.35), paper, stamp);
            if (!sail) sack(p, 0.42, 0.0, 0.26, light(look, wood, 0.35), paper, stamp);
            const body = (c: Ctx) => {
              c.moveTo(-0.62, -0.13);
              c.quadraticCurveTo(-0.4, -0.02, 0, -0.03);
              c.quadraticCurveTo(0.46, -0.03, 0.66, -0.17);
              c.quadraticCurveTo(0.56, 0.12, 0.34, 0.14);
              c.lineTo(-0.36, 0.14);
              c.quadraticCurveTo(-0.56, 0.1, -0.62, -0.13);
            };
            p.form(hull, body);
            p.clip(body, () => {
              p.curve(cloth, 0.05, [[-0.62, -0.08], [-0.3, 0.03], [0.1, 0.035], [0.45, 0.01], [0.66, -0.1]]);
              p.flat(withAlpha(ink, 0.25), -0.7, 0.1, 1.4, 0.1);
            });
          }
        }, 0, mirror, 0.02),
      });
    }
    actors.sort((a, b) => a.y - b.y);
    for (const { draw } of actors) draw();
    ctx.restore();
  },
};
