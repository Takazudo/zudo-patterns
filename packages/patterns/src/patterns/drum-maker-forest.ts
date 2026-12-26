import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'drumSize', label: 'Drum Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bandDesigns', label: 'Band Designs', min: 3, max: 10, step: 1, defaultValue: 10 },
  { type: 'slider', key: 'makers', label: 'Makers', min: 0.35, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── Animals on four legs. They look to the right and stand on y = 0; the back is about 0.5 high. ─────────

interface Beast {
  kind: 'dog' | 'cat' | 'cow' | 'sheep' | 'goat' | 'horse' | 'pig';
  coat: string;
  mark: string;
  belly: string;
  /** Ears, muzzle, hooves */
  dark: string;
  patches?: boolean;
}

type BeastPose = 'stand' | 'walk' | 'run' | 'sit' | 'lie';

function beastHead(pen: Pen, { kind, coat, mark, belly, dark, patches }: Beast, mood: 'calm' | 'happy' | 'sleep') {
  const { look } = pen;
  const eyeOn = (base: string) => distinct(base, [look.ink, look.pale], 90);
  if (kind === 'cat') {
    for (const [x, c] of [[-0.6, patches ? mark : coat], [0.55, coat]] as const) pen.poly(c, [[x - 0.4, -0.42], [x + (x < 0 ? -0.12 : 0.14), -1.32], [x + 0.42, -0.62]]);
    pen.ball(coat, 0, 0, 1.04, 0.86);
    if (patches) pen.clip((c) => c.ellipse(0, 0, 1.02, 0.84, 0, 0, TAU), () => pen.disc(mark, -0.62, -0.5, 0.6, 0.6));
    pen.disc(belly, 0.16, 0.34, 0.46, 0.34);
    for (const x of [-0.26, 0.6]) {
      if (mood === 'calm') pen.disc(eyeOn(coat), x, -0.08, 0.13, 0.19);
      else pen.arc(eyeOn(coat), 0.1, x, mood === 'happy' ? 0.04 : -0.12, 0.18, mood === 'happy' ? Math.PI * 1.1 : 0.1 * Math.PI, mood === 'happy' ? Math.PI * 1.9 : 0.9 * Math.PI);
    }
    pen.disc(dark, 0.18, 0.16, 0.12, 0.09);
    pen.curve(eyeOn(belly), 0.07, [[-0.06, 0.32], [0.06, 0.42], [0.18, 0.26], [0.3, 0.42], [0.42, 0.32]]);
    for (const s of [-1, 1]) for (const k of [0, 1]) pen.line(eyeOn(coat), 0.04, [0.16 + s * 0.55, 0.3 + k * 0.14], [0.16 + s * 1.15, 0.2 + k * 0.28]);
    return;
  }
  const shape: Record<Exclude<Beast['kind'], 'cat'>, { skull: Dot[]; ear: Dot[]; nose: Dot; eye: Dot }> = {
    dog: { skull: [[-0.7, -0.3], [-0.2, -0.86], [0.45, -0.66], [0.75, -0.2], [1.5, -0.08], [1.62, 0.3], [1.1, 0.56], [0.2, 0.62], [-0.55, 0.42]], ear: [[-0.42, -0.62], [-0.1, -0.5], [-0.12, 0.3], [-0.5, 0.62], [-0.86, 0.2], [-0.76, -0.34]], nose: [1.54, -0.02], eye: [0.46, -0.2] },
    cow: { skull: [[-0.62, -0.42], [0, -0.78], [0.62, -0.56], [1.2, 0.1], [1.56, 0.44], [1.4, 0.92], [0.92, 0.92], [0.2, 0.5], [-0.5, 0.3]], ear: [[-0.3, -0.5], [-0.8, -0.86], [-1.24, -0.62], [-0.86, -0.22]], nose: [1.36, 0.5], eye: [0.5, -0.12] },
    sheep: { skull: [[-0.4, -0.4], [0.2, -0.62], [0.72, -0.34], [1.16, 0.22], [1.2, 0.62], [0.74, 0.76], [0, 0.44]], ear: [[0, -0.36], [-0.5, -0.3], [-0.86, 0.04], [-0.4, 0.08]], nose: [1.1, 0.34], eye: [0.5, -0.08] },
    goat: { skull: [[-0.44, -0.4], [0.1, -0.7], [0.62, -0.42], [1.24, 0.26], [1.22, 0.66], [0.7, 0.7], [0, 0.42]], ear: [[-0.1, -0.4], [-0.66, -0.36], [-0.98, 0.02], [-0.4, 0.04]], nose: [1.2, 0.36], eye: [0.44, -0.12] },
    horse: { skull: [[-0.6, -0.3], [-0.1, -0.7], [0.5, -0.5], [1.3, 0.3], [1.6, 0.74], [1.3, 1.06], [0.86, 0.94], [0.2, 0.52], [-0.5, 0.4]], ear: [[-0.3, -0.5], [-0.34, -1.2], [0.1, -0.64]], nose: [1.42, 0.66], eye: [0.38, -0.14] },
    pig: { skull: [[-0.7, -0.4], [0, -0.8], [0.6, -0.5], [1.1, -0.2], [1.36, 0], [1.34, 0.42], [1, 0.52], [0.2, 0.66], [-0.6, 0.4]], ear: [[-0.3, -0.7], [0.1, -1.1], [0.36, -0.36], [-0.1, -0.3]], nose: [1.3, 0.12], eye: [0.42, -0.2] },
  };
  const { skull, ear, nose, eye } = shape[kind];
  if (kind === 'cow' || kind === 'goat') for (const s of kind === 'cow' ? [0, 1] : [0]) pen.limb(lerpColor(look.pale, dark, 0.25), kind === 'cow' ? [[-0.2 + s * 0.36, -0.62], [-0.34 + s * 0.6, -1], [-0.1 + s * 0.34, -1.26]] : [[0, -0.6], [-0.3, -1.1], [-0.8, -1.3]], [0.15, 0.12, 0.04]);
  if (kind === 'pig') pen.blob(coat, ear);
  pen.blob(coat, skull);
  if (patches) pen.clip((c) => traceSmooth(c, skull), () => pen.disc(mark, -0.1, -0.3, 0.62, 0.7, 0.4));
  if (kind === 'cow' || kind === 'dog' || kind === 'horse' || kind === 'pig') pen.clip((c) => traceSmooth(c, skull), () => pen.disc(kind === 'pig' ? mark : belly, nose[0], nose[1] + 0.24, kind === 'pig' ? 0.26 : 0.56, 0.5));
  if (kind === 'sheep') for (const [x, y, r] of [[-0.3, -0.5, 0.36], [0.12, -0.7, 0.32], [-0.5, -0.1, 0.34]]) pen.ball(belly, x, y, r);
  if (kind !== 'pig') pen.blob(kind === 'dog' || kind === 'sheep' ? dark : coat, ear);
  if (kind === 'dog') pen.disc(look.ink, nose[0], nose[1], 0.2, 0.16);
  else pen.disc(lerpColor(dark, look.ink, 0.5), nose[0] - 0.1, nose[1], 0.09, 0.07);
  const face = eyeOn(patches && kind === 'cow' ? mark : coat);
  if (mood === 'calm') pen.disc(face, eye[0], eye[1], 0.12, 0.16);
  else pen.arc(face, 0.1, eye[0], eye[1] + (mood === 'happy' ? 0.08 : -0.06), 0.17, mood === 'happy' ? Math.PI * 1.1 : 0.1 * Math.PI, mood === 'happy' ? Math.PI * 1.9 : 0.9 * Math.PI);
  if (kind === 'dog') pen.curve(look.ink, 0.07, [[1.42, 0.26], [1.1, 0.36], [0.82, 0.26]]);
  if (kind === 'goat') pen.limb(belly, [[0.86, 0.7], [0.8, 1.2]], [0.16, 0.03]);
}

function drawBeast(pen: Pen, beast: Beast, pose: BeastPose, mood: 'calm' | 'happy' | 'sleep' = 'calm') {
  const { kind, coat, mark, belly, dark, patches } = beast;
  const heavy = kind === 'cow' || kind === 'horse' || kind === 'pig';
  const hoof = kind === 'cat' || kind === 'dog' ? belly : dark;
  const far = deep(pen.look, coat, 0.18);
  const thick = heavy ? 0.055 : 0.042;
  const leg = (color: string, points: readonly Dot[]) => {
    pen.limb(color, points, points.map((_, i) => thick * (i ? 0.82 : 1.5)));
    const [x, y] = points[points.length - 1];
    pen.ball(hoof, x + 0.018, y - 0.004, thick * 1.05, thick * 0.72);
  };
  const tail = (points: readonly Dot[]) => {
    if (kind === 'horse') pen.limb(mark, points, [0.04, 0.07, 0.05, 0.02]);
    else pen.limb(coat, points, kind === 'cat' ? [0.034, 0.034, 0.034, 0.026] : [0.03, 0.024, 0.018, kind === 'cow' ? 0.034 : 0.02]);
  };
  const head = (x: number, y: number, size: number, turn = 0) => pen.at(x, y, size, (h) => beastHead(h, beast, mood), turn, false, 0.1);
  const size = kind === 'cat' ? 0.15 : kind === 'cow' ? 0.15 : kind === 'horse' ? 0.15 : 0.145;
  const marks = (trace: (c: Ctx) => void) => {
    pen.clip(trace, () => {
      if (kind !== 'sheep') pen.disc(belly, 0, -0.16, 0.3, 0.08);
      if (patches) for (const [x, y, rx, ry] of [[-0.2, -0.46, 0.13, 0.1], [0.14, -0.36, 0.1, 0.12], [-0.04, -0.2, 0.08, 0.06]]) pen.disc(mark, x, y, rx, ry, 0.3);
    });
  };
  const wool = (points: readonly Dot[]) => {
    for (const [x, y] of points) pen.ball(belly, x, y, 0.1);
    for (const [x, y] of points) pen.disc(belly, x, y, 0.088);
  };
  if (pose === 'sit') {
    tail(kind === 'cat' ? [[-0.2, -0.06], [-0.36, -0.03], [-0.42, -0.16], [-0.34, -0.3]] : [[-0.2, -0.06], [-0.32, -0.1], [-0.38, -0.2], [-0.4, -0.28]]);
    leg(far, [[0.12, -0.4], [0.17, -0.2], [0.17, -0.03]]);
    const body: Dot[] = [[0.06, -0.62], [0.2, -0.5], [0.18, -0.24], [0.12, -0.02], [-0.18, 0], [-0.29, -0.12], [-0.2, -0.36], [-0.08, -0.56]];
    pen.blob(coat, body);
    marks((c) => traceSmooth(c, body));
    pen.curve(deep(pen.look, coat, 0.5), 0.014, [[-0.16, -0.24], [0, -0.2], [0.04, -0.04]]);
    leg(coat, [[0.1, -0.42], [0.1, -0.2], [0.09, -0.03]]);
    head(0.1, -0.7, size * 1.1);
    return;
  }
  if (pose === 'lie') {
    tail([[-0.34, -0.1], [-0.48, -0.05], [-0.58, -0.08], [-0.62, -0.16]]);
    const body: Dot[] = [[-0.38, -0.05], [-0.36, -0.2], [-0.12, -0.3], [0.2, -0.27], [0.36, -0.14], [0.34, 0], [-0.3, 0]];
    pen.blob(coat, body);
    if (kind === 'sheep') wool([[-0.28, -0.14], [-0.12, -0.24], [0.06, -0.26], [0.2, -0.18], [0, -0.12], [-0.14, -0.1]]);
    pen.clip((c) => traceSmooth(c, body), () => {
      if (patches) pen.disc(mark, -0.1, -0.24, 0.12, 0.08);
    });
    leg(coat, [[0.2, -0.06], [0.42, -0.03]]);
    head(0.36, mood === 'sleep' ? -0.14 : -0.32, size, mood === 'sleep' ? 0.2 : 0);
    return;
  }
  const strides: Record<'stand' | 'walk' | 'run', readonly (readonly Dot[])[]> = {
    stand: [[[-0.2, -0.26], [-0.18, -0.02]], [[0.24, -0.26], [0.26, -0.02]], [[-0.28, -0.3], [-0.29, 0]], [[0.18, -0.28], [0.17, 0]]],
    walk: [[[-0.2, -0.26], [-0.14, -0.12], [-0.08, -0.02]], [[0.22, -0.26], [0.32, -0.14], [0.36, -0.03]], [[-0.27, -0.3], [-0.31, -0.14], [-0.38, 0]], [[0.18, -0.28], [0.14, -0.14], [0.08, 0]]],
    run: [[[-0.24, -0.3], [-0.38, -0.2], [-0.52, -0.16]], [[0.24, -0.28], [0.4, -0.24], [0.54, -0.2]], [[-0.28, -0.3], [-0.36, -0.14], [-0.5, -0.06]], [[0.22, -0.28], [0.36, -0.16], [0.5, -0.08]]],
  };
  const [a, b, c1, d] = strides[pose];
  leg(far, a);
  leg(far, b);
  tail(kind === 'cat' ? [[-0.32, -0.42], [-0.46, -0.48], [-0.5, -0.64], [-0.44, -0.76]] : kind === 'dog' ? [[-0.32, -0.44], [-0.42, -0.5], [-0.48, -0.6], [-0.47, -0.7]] : [[-0.34, -0.46], [-0.42, -0.4], [-0.43, -0.28], [-0.42, -0.16]]);
  const body: Dot[] = kind === 'pig' || kind === 'cow' ? [[-0.36, -0.42], [-0.2, -0.54], [0.12, -0.52], [0.34, -0.5], [0.36, -0.3], [0.2, -0.17], [-0.16, -0.16], [-0.34, -0.24]] : [[-0.34, -0.4], [-0.2, -0.51], [0.1, -0.48], [0.32, -0.52], [0.34, -0.32], [0.2, -0.21], [-0.14, -0.23], [-0.32, -0.26]];
  if (kind === 'horse' || kind === 'goat') pen.limb(coat, [[0.24, -0.42], [0.36, -0.6], [0.42, -0.76]], [0.12, 0.09, 0.07]);
  pen.blob(coat, body);
  marks((c) => traceSmooth(c, body));
  if (kind === 'sheep') wool([[-0.28, -0.32], [-0.26, -0.44], [-0.12, -0.52], [0.04, -0.52], [0.2, -0.5], [0.28, -0.38], [0.18, -0.26], [0.02, -0.23], [-0.14, -0.24], [-0.02, -0.38], [0.12, -0.38], [-0.14, -0.38]]);
  leg(coat, c1);
  leg(coat, d);
  if (kind === 'horse') {
    pen.limb(mark, [[0.36, -0.88], [0.26, -0.7], [0.2, -0.52]], [0.04, 0.05, 0.02]);
    head(0.45, -0.82, size, 0.1);
  } else if (kind === 'goat') head(0.43, -0.82, size * 0.9);
  else head(0.4, kind === 'cat' ? -0.6 : -0.58, size);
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

/** Clothes for an animal: its hands and legs have the colour of its fur */
const furred = (look: Look, wear: Wear, fur: Fur): Wear => ({ ...wear, skin: fur.coat, top: distinct(fur.coat, [wear.top, wear.trim, wear.low, look.pale, look.ink], 85) });

// ── Drums. They stand on y = 0. ─────────

type Dyes = readonly [string, string, string];

/** One carved band between two heights, wider than any drum */
function carve(pen: Pen, design: number, y: number, h: number, [ground, first, second]: Dyes) {
  const n = 4;
  const step = 0.6 / n / 1.2;
  pen.flat(ground, -0.4, y, 0.8, h + 0.002);
  for (let i = -n; i <= n; i++) {
    const x = i * step;
    if (design === 0) pen.facet(i % 2 ? first : second, [x - step / 2, y + h], [x, y], [x + step / 2, y + h]);
    else if (design === 1) pen.facet(first, [x, y + h * 0.08], [x + step * 0.46, y + h / 2], [x, y + h * 0.92], [x - step * 0.46, y + h / 2]);
    else if (design === 2) pen.disc(i % 2 ? first : second, x, y + h / 2, Math.min(step, h) * 0.36);
    else if (design === 3) pen.flat(i % 2 ? first : second, x - step / 2, y, step * 0.62, h);
    else if (design === 4) pen.line(first, h * 0.2, [x - step / 2, y + h * 0.78], [x, y + h * 0.24], [x + step / 2, y + h * 0.78]);
    else if (design === 5) for (const k of [0, 1]) pen.flat(k ? second : first, x + (k - 1) * step * 0.5, y + (k * h) / 2, step * 0.5, h / 2);
    else if (design === 6) {
      pen.disc(first, x, y + h / 2, step * 0.44, h * 0.4);
      pen.disc(ground, x, y + h / 2, step * 0.24, h * 0.22);
      pen.disc(second, x, y + h / 2, step * 0.1, h * 0.12);
    } else if (design === 7) pen.facet(first, [x - step * 0.5, y], [x, y], [x + step * 0.5, y + h], [x, y + h]);
    else if (design === 8) pen.form(i % 2 ? first : second, (c) => {
      c.moveTo(x - step * 0.48, y + h);
      c.quadraticCurveTo(x, y - h * 0.8, x + step * 0.48, y + h);
      c.closePath();
    }, 0);
    else {
      pen.facet(first, [x - step / 2, y], [x + step / 2, y], [x, y + h * 0.48]);
      pen.facet(second, [x - step / 2, y + h], [x + step / 2, y + h], [x, y + h * 0.52]);
    }
  }
}

interface Drum {
  /** 0 goblet, 1 barrel, 2 tall cone, 3 hourglass, 4 on feet */
  shape: number;
  high: number;
  wide: number;
  dyes: readonly Dyes[];
  designs: readonly number[];
  skin: string;
  cord: string;
}

function drawDrum(pen: Pen, { shape, high: h, wide: w, dyes, designs, skin, cord }: Drum) {
  const r = w / 2;
  const plans: readonly (readonly Dot[])[] = [
    [[1, 1], [0.98, 0.74], [0.44, 0.42], [0.42, 0.2], [0.7, 0]],
    [[0.8, 1], [1, 0.7], [1.04, 0.45], [0.96, 0.2], [0.74, 0]],
    [[1, 1], [0.9, 0.7], [0.76, 0.4], [0.62, 0.16], [0.56, 0]],
    [[0.98, 1], [0.8, 0.78], [0.4, 0.5], [0.8, 0.22], [0.98, 0]],
    [[0.96, 1], [0.96, 0.7], [0.96, 0.5], [0.96, 0.3], [0.94, 0.16]],
  ];
  const sides = plans[shape];
  const at = ([x, y]: Dot, s: number): Dot => [x * r * s, -y * h];
  const body = (c: Ctx) => {
    c.moveTo(...at(sides[0], 1));
    for (const s of [1, -1]) {
      const side = s > 0 ? sides : [...sides].reverse();
      if (s < 0) c.lineTo(...at(side[0], -1));
      for (let i = 0; i < 4; i++) {
        const [a, b, d, e] = [side[Math.max(0, i - 1)], side[i], side[i + 1], side[Math.min(4, i + 2)]].map((p) => at(p, s));
        c.bezierCurveTo(b[0] + (d[0] - a[0]) / 6, b[1] + (d[1] - a[1]) / 6, d[0] - (e[0] - b[0]) / 6, d[1] - (e[1] - b[1]) / 6, d[0], d[1]);
      }
    }
    c.closePath();
  };
  if (shape === 4) for (const x of [-0.7, 0, 0.7]) pen.box(deep(pen.look, dyes[0][0], 0.3), x * r - 0.03, -h * 0.2, 0.06, h * 0.2, 0.01);
  pen.form(dyes[0][0], body, 0.02);
  pen.clip(body, () => {
    const rows = designs.length;
    const top = h * 0.8;
    const each = top / rows;
    designs.forEach((design, i) => {
      const y = -top + i * each;
      carve(pen, design, y, each, dyes[i % dyes.length]);
      pen.flat(deep(pen.look, dyes[0][0], 0.45), -r * 1.2, y - 0.006, w * 1.2, 0.012);
    });
    // The laced part
    pen.flat(lerpColor(dyes[0][0], skin, 0.3), -r * 1.1, -h, w * 1.1, h * 0.2);
    const n = 7;
    pen.line(cord, 0.013, ...Array.from({ length: n * 2 + 1 }, (_, i): Dot => [((i - n) / n) * r * 1.06, i % 2 ? -h * 0.81 : -h * 0.98]));
    pen.flat(withAlpha(pen.look.ink, 0.13), r * 0.45, -h, r, h);
  });
  pen.ball(skin, 0, -h, sides[0][0] * r * 1.05, r * 0.25, 0, 0.018);
  pen.disc(lerpColor(skin, pen.look.ink, 0.1), 0, -h + r * 0.03, sides[0][0] * r * 0.7, r * 0.14);
}

/** What the chisel leaves behind */
function shaving(pen: Pen, color: string, x: number, y: number, size: number, turn: number) {
  pen.at(x, y, size, (p) => {
    const spiral = Array.from({ length: 12 }, (_, i): Dot => polar(0.14 + i * 0.045, i * 0.75));
    p.curve(deep(p.look, color, 0.6), 0.27, spiral);
    p.curve(color, 0.17, spiral);
  }, turn);
}

function drawNote(pen: Pen, color: string, x: number, y: number, size: number, pair: boolean) {
  pen.at(x, y, size, (p) => {
    p.ball(color, -0.2, 0.3, 0.2, 0.15, -0.3, 0.08);
    p.line(color, 0.09, [-0.03, 0.26], [-0.03, -0.5]);
    if (pair) {
      p.ball(color, 0.34, 0.2, 0.2, 0.15, -0.3, 0.08);
      p.line(color, 0.09, [0.51, 0.16], [0.51, -0.6]);
      p.line(color, 0.18, [-0.03, -0.46], [0.51, -0.56]);
    } else p.curve(color, 0.1, [[-0.03, -0.5], [0.2, -0.3], [0.2, -0.04]]);
  });
}

type TreeMood = 'hum' | 'advise' | 'plain';

/** A broad trunk with a face that has seen many drums. It stands on y = 0 and is as wide as 0.42. */
function drawTrunk(pen: Pen, bark: string, light1: string, high: number, mood: TreeMood, blush: string) {
  const { look } = pen;
  const line = lerpColor(bark, look.ink, 0.6);
  pen.form(bark, (c) => {
    c.moveTo(-0.34, 0.02);
    c.quadraticCurveTo(-0.18, -0.06, -0.17, -0.3);
    c.lineTo(-0.15, -high);
    c.lineTo(0.15, -high);
    c.lineTo(0.17, -0.3);
    c.quadraticCurveTo(0.18, -0.06, 0.34, 0.02);
    c.quadraticCurveTo(0.14, 0.02, 0.08, -0.04);
    c.quadraticCurveTo(0, 0.05, -0.08, -0.04);
    c.quadraticCurveTo(-0.14, 0.02, -0.34, 0.02);
  });
  for (const [x, y, l] of [[-0.12, -0.16, 0.1], [0.11, -0.2, 0.12], [-0.11, -0.74, 0.1], [0.1, -0.78, 0.08], [0.02, -0.12, 0.07]]) pen.line(light1, 0.016, [x, y], [x * 0.95, y - l]);
  if (mood === 'plain') {
    pen.ball(line, 0.01, -0.5, 0.06, 0.085, 0, 0);
    pen.stroke(light1, 0.014, (c) => c.ellipse(0.01, -0.5, 0.09, 0.12, 0, 0, TAU));
    return;
  }
  for (const s of [-1, 1]) {
    pen.disc(blush, s * 0.1, -0.44, 0.032, 0.024);
    if (mood === 'hum') pen.arc(line, 0.018, s * 0.065, -0.55, 0.036, 0.1, Math.PI - 0.1);
    else {
      pen.disc(line, s * 0.065, -0.53, 0.022, 0.03);
      pen.line(line, 0.018, [s * 0.035, -0.6], [s * 0.1, -0.61 - (s > 0 ? 0.02 : 0)]);
    }
  }
  pen.limb(light1, [[0, -0.52], [0.012, -0.46]], [0.018, 0.03]);
  if (mood === 'hum') pen.curve(line, 0.018, [[-0.06, -0.38], [-0.02, -0.395], [0.02, -0.375], [0.06, -0.39]]);
  else pen.ball(line, 0, -0.375, 0.035, 0.042, 0, 0);
}

type Job = 'chisel' | 'goat' | 'listen' | 'loud' | 'peg' | 'cord' | 'play' | 'monkey';
const JOBS: readonly Job[] = ['chisel', 'goat', 'loud', 'cord', 'peg', 'listen', 'monkey', 'play'];

// scheme-mode: semantic — bg tints the clearings, foregrounds for the carved bands and clothes, wood in the tones of wood
export const drumMakerForest: PatternGenerator = {
  name: 'drum-maker-forest',
  displayName: 'Drum Maker Forest',
  description:
    'The drums are made where they grow: one trunk already hums, a goat wants its skin back, a maker listens with an ear on the bark, another pulls the cords tight, and the smallest drum is louder than the whole forest.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const drumSize = getParam(options, paramDefs, 'drumSize');
    const bandDesigns = getParam(options, paramDefs, 'bandDesigns');
    const makers = getParam(options, paramDefs, 'makers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.42, 80);
    const [slideX, slideY, firstJob, firstColor, firstDesign] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY, line, paints } = openStage(ctx, options, look, unit, 0.012);
    const { by, white, gold, wood, leaf, red } = tonesOf(look);

    const air = single ? [by(night ? 0.2 : 0.93), by(night ? 0.28 : 0.84)] : night
      ? [lerpColor(near(look, 20, 0.2), bg, 0.2), lerpColor(near(look, 285, 0.24), bg, 0.2)]
      : [lerpColor(near(look, 44, 0.8), pale, 0.25), lerpColor(near(look, 16, 0.76), pale, 0.3)];
    const soil = single ? by(night ? 0.42 : 0.66) : near(look, 18, night ? 0.4 : 0.52);
    const bark = single ? by(night ? 0.34 : 0.36) : lerpColor(near(look, 22, 0.36), ink, 0.1);
    const greens = single ? [by(night ? 0.1 : 0.24), by(night ? 0.5 : 0.52)] : [lerpColor(leaf, ink, 0.4), leaf];
    const skin = single ? pale : lerpColor(gold, white, 0.66);
    const shave = single ? by(0.86) : lerpColor(gold, white, 0.35);

    const across = 1.32;
    const down = 1;
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down * 0.6];
    const clothes = [...paints, white];

    for (const row of places(halfY, offY, down, 0.75)) {
      const floor = row * down + offY + 0.42;
      const wall = air[wrap(row, 2)];
      const shift = wrap(row, 2) * across * 0.5 + offX;
      pen.flat(wall, -halfX - 0.1, floor - down + 0.12, halfX * 2 + 0.2, down);
      // Far trunks and a low sun
      for (const i of places(halfX, shift, across, 1)) {
        const x = i * across + shift;
        pen.disc(lerpColor(wall, single ? pale : gold, 0.45), x + 0.42, floor - 0.42, 0.34);
        for (const [dx, w] of [[-0.42, 0.07], [0.24, 0.05], [0.5, 0.08]]) pen.flat(lerpColor(wall, bark, 0.22), x + dx, floor - down + 0.12, w, down - 0.12);
      }
      pen.flat(soil, -halfX - 0.1, floor - 0.05, halfX * 2 + 0.2, 0.2);
      for (const i of places(halfX, offX, 0.16, 0.1)) pen.facet(lerpColor(soil, ink, 0.3), [i * 0.16 + offX - 0.05, floor + 0.12], [i * 0.16 + offX, floor + 0.05], [i * 0.16 + offX + 0.05, floor + 0.12]);

      const scenes: (() => void)[] = [];
      for (const col of places(halfX, shift, across, 1)) {
        const x = col * across + shift;
        const own = rolls(placeAt(row, col), 12);
        const serial = col + row * 3;
        const job = cycle(JOBS, serial, firstJob);
        const mood: TreeMood = job === 'listen' ? 'hum' : own[0] < 0.4 ? 'advise' : own[0] < 0.6 ? 'hum' : 'plain';
        const flip = own[1] < 0.5;
        const treeX = x - 0.46;
        pen.at(treeX, floor, 1, (p) => drawTrunk(p, bark, lerpColor(bark, single ? pale : gold, 0.34), down - 0.12, mood, lerpColor(bark, red, 0.6)), 0, flip);
        if (job === 'listen' || mood === 'hum') for (const k of [0, 1]) drawNote(pen, distinct(wall, [cycle(paints, serial + k, firstColor), ink, pale], 100), treeX + 0.23 + k * 0.1, floor - 0.6 - k * 0.12, 0.13, k > 0);

        scenes.push(() => {
        const shape = wrap(serial * 2 + Math.floor(firstDesign * 5), 5);
        const small = job === 'loud';
        const seat = job === 'monkey';
        const [h, w] = [[0.52, 0.42], [0.46, 0.4], [0.62, 0.34], [0.44, 0.4], [0.5, 0.42]][shape];
        const grow = drumSize * (small ? 0.42 : seat ? 0.36 / h : 1);
        const dye = (k: number): Dyes => {
          const ground = k % 2 ? (single ? by(0.2) : lerpColor(wood, ink, 0.45)) : single ? by(0.55) : cycle(paints, serial + k, firstColor);
          const first = distinct(ground, [k % 2 ? gold : white, pale, ink], 110);
          return [ground, first, distinct(ground, [cycle(paints, serial + k + 2, firstColor), gold, white, ink], 90)];
        };
        const drum: Drum = {
          shape,
          high: h,
          wide: w,
          skin,
          cord: distinct(wood, [white, ink], 90),
          dyes: [dye(0), dye(1), dye(2), dye(3)],
          designs: Array.from({ length: shape === 2 ? 5 : 4 }, (_, k) => wrap(serial * 3 + k * 3 + Math.floor(firstDesign * 10), 10) % bandDesigns),
        };
        const drumX = x + 0.06;
        const top = -h * grow;
        if (small) {
          // Louder than the forest
          for (const [r, k] of [[0.42, 0.2], [0.32, 0.42], [0.22, 0.7]] as const) pen.poly(lerpColor(wall, single ? ink : red, k), Array.from({ length: 28 }, (_, i) => polar(i % 2 ? r : r * 0.8, (i / 28) * TAU, drumX, floor - 0.3)), 0);
        }
        pen.disc(lerpColor(soil, ink, 0.35), drumX, floor + 0.01, w * grow * 0.6, 0.03);
        pen.at(drumX, floor, grow, (p) => drawDrum(p, drum));
        for (let k = 0; k < 4; k++) {
          const [a, b, c] = rolls(placeAt(row, col, 3 + k), 3);
          if (job === 'chisel' || job === 'peg' || k < 2) shaving(pen, shave, x - 0.12 + a * 0.75, floor + 0.02 + b * 0.05, 0.075 + c * 0.05, c * 6);
        }

        if (own[2] > makers) return;
        const wear = wearOf(look, placeAt(row, col, 1), wall, clothes);
        wear.hat = pick(['none', 'band', 'scarf', 'none', 'cap', 'none'] as const, own[3]);
        if (wear.style === 1) wear.style = 5;
        const S = 0.62;
        const px = drumX + w * grow * 0.5 + 0.19;
        const tool = (metal: boolean) => (p: Pen) => {
          p.line(wood, 0.035, [0, 0.05], [0, -0.13]);
          if (metal) p.poly(white, [[-0.02, -0.13], [0.02, -0.13], [0.026, -0.24], [-0.026, -0.24]]);
          else p.box(wood, -0.08, -0.22, 0.16, 0.1, 0.02);
        };
        const reach = (dx: number, y: number): Dot => [dx / S, y / S];
        if (job === 'goat') {
          const coat = distinct(wall, own[4] < 0.5 ? [white, lerpColor(wood, pale, 0.3), ink] : [lerpColor(wood, pale, 0.42), white, ink], 70);
          pen.at(px + 0.12, floor, 0.66, (p) => drawBeast(p, { kind: 'goat', coat, mark: wood, belly: lerpColor(coat, gold, 0.25), dark: distinct(coat, [lerpColor(ink, wood, 0.4), pale], 90) }, 'stand'), 0, true, 0.02);
          // It has a corner of it already
          pen.poly(skin, [[drumX + w * grow * 0.3, floor + top - 0.02], [px - 0.24, floor - 0.545], [px - 0.2, floor - 0.48], [drumX + w * grow * 0.44, floor + top + 0.05]]);
        } else if (job === 'chisel') actor(pen, wear, { hip: [0.05, -0.44], neck: [0.13, -0.74], hands: [reach(0.17, -0.38), [0.34, -0.8]], feet: [[-0.1, 0], [0.12, 0]], arms: [1, 1] }, px + 0.02, floor, S, true, { held: [(p) => p.at(0, 0, 1, tool(true), 1.4), (p) => p.at(0, 0, 1, tool(false), 0.7)] });
        else if (job === 'listen') actor(pen, { ...wear, hat: 'none' }, { hip: [-0.02, -0.45], neck: [-0.1, -0.74], hands: [reach(-0.17, -0.6), reach(-0.14, -0.3)], feet: [[0.04, 0], [0.22, 0]], face: 1, nod: -0.36, mood: 'shut', arms: [-1, -1] }, treeX + 0.27, floor, S, false);
        else if (job === 'loud') actor(pen, young(look, wear), { hip: [-0.02, -0.4], neck: [0.02, -0.7], hands: [[0.24, -0.42], [0.32, -0.72]], feet: [[-0.1, 0], [0.12, 0]], mood: 'laugh', arms: [1, 1] }, px + 0.07, floor, S * 0.76, true, { held: [(p) => p.line(wood, 0.035, [-0.04, -0.02], [0.14, 0.06]), (p) => p.line(wood, 0.035, [-0.02, -0.04], [0.12, 0.12])] });
        else if (job === 'peg') {
          pen.box(wood, px - 0.06, floor - 0.13, 0.26, 0.05, 0.01);
          for (const dx of [-0.02, 0.14]) pen.box(wood, px + dx, floor - 0.08, 0.04, 0.08);
          actor(pen, wear, { hip: [0.02, -0.45], neck: [0.09, -0.76], hands: [reach(0.2, -0.36), [0.34, -0.84]], feet: [[-0.07, 0], [0.08, 0]], arms: [1, 1], mood: 'open' }, px + 0.08, floor - 0.13, S, true, { held: [(p) => p.at(0, 0, 1, tool(true), 2.2), (p) => p.at(0, 0, 1, tool(false), 0.3)] });
        } else if (job === 'cord') {
          pen.curve(deep(look, shave, 0.6), 0.03, [[drumX + w * grow * 0.4, floor + top + 0.07], [px + 0.02, floor - 0.36]]);
          pen.curve(shave, 0.016, [[drumX + w * grow * 0.4, floor + top + 0.07], [px + 0.02, floor - 0.36]]);
          actor(pen, wear, { hip: [-0.14, -0.4], neck: [-0.24, -0.68], hands: [[0.12, -0.6], [0.06, -0.54]], feet: [[0.1, 0], [0.2, 0]], mood: 'puff' }, px + 0.1, floor, S, true);
        } else if (job === 'monkey') {
          const fur: Fur = { kind: 'monkey', coat: single ? by(0.45) : lerpColor(wood, ink, 0.2), face: single ? pale : lerpColor(gold, white, 0.5), mark: red };
          const dress = furred(look, { ...wear, child: true, legs: 'bare', sleeve: 0, build: 0.9 }, fur);
          pen.at(drumX, floor + top + 0.03, S * 0.7, (p) => {
            p.limb(fur.coat, [[0, -0.32], [-0.22, -0.2], [-0.26, 0.06], [-0.4, 0.04]], [0.03, 0.03, 0.026, 0.02]);
            drawPerson(p, dress, { hip: [0, -0.28], neck: [0.02, -0.58], hands: [[-0.24, -0.8], [0.26, -0.78]], feet: [[-0.13, 0], [0.13, 0]], legs: [1, -1], face: 0, mood: 'laugh' }, { mask: (q) => furHead(q, fur, 'laugh') });
          }, 0, false, 0.03);
          actor(pen, wear, { ...STANCES.wave, hands: [[-0.17, -0.5], [0.15, -0.5]], arms: [1, -1], mood: 'open' }, px + 0.06, floor, S);
        } else actor(pen, wear, { hip: [-0.02, -0.45], neck: [0.05, -0.76], hands: [reach(0.24, top - 0.02), [0.34, -0.84]], feet: [[-0.1, 0], [0.1, 0]], arms: [1, 1], mood: 'laugh' }, px + 0.03, floor, S, true);
        });
      }
      for (const draw of scenes) draw();
    }
    // The leaves hang from above, over the trunks
    for (const row of places(halfY, offY, down, 0.75)) {
      const y = row * down + offY + 0.42 - down + 0.13;
      const shift = wrap(row, 2) * 0.12 + offX;
      for (const [k, color] of greens.entries()) for (const i of places(halfX, shift, 0.24, 0.2)) {
        const x = i * 0.24 + shift + k * 0.12;
        const l = (k ? 0.13 : 0.21) + wrap(i * 7 + row, 3) * 0.02;
        pen.blob(color, [[x, y - 0.03], [x + 0.09, y + l * 0.35], [x, y + l], [x - 0.09, y + l * 0.35]]);
        pen.line(lerpColor(color, single ? pale : gold, 0.4), 0.01, [x, y], [x, y + l * 0.7]);
      }
      pen.flat(line, -halfX - 0.1, y - 0.03, halfX * 2 + 0.2, 0.035);
    }
    ctx.restore();
  },
};
