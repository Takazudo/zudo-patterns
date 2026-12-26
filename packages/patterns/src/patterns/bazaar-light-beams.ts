import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'beamSize', label: 'Beam Size', min: 0.7, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'vaults', label: 'Vaults', min: 0.25, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'bazaar', label: 'Bazaar', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Paint = string | CanvasGradient;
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
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37', '#b5764e'] : tones([0.98, 0.72, 0.86, 0.6, 0.92]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e', '#cfc6ba'] : tones([0.1, 0.32, 0.03, 0.42, 0.8]),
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
    /** Everything in this one colour, for shadows and lit edges */
    readonly ghost?: string,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, ghost } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, ghost));
    ctx.restore();
  }
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, ghost } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = ghost ?? edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = ghost ?? color;
    ctx.fill();
  }
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: Paint, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel, ghost } = this;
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
    if (rim > 0) paint(ghost ?? deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
    if (!ghost || rim <= 0) paint(ghost ?? color, 0);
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
    ctx.strokeStyle = this.ghost ?? color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  /** Ornament inside an outline */
  clip(trace: (ctx: Ctx) => void, draw: () => void) {
    if (this.ghost) return;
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

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'calm' | 'sour' | 'sleep';

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  /** 0 short, 1 long, 2 bun, 3 pony tail, 4 curls, 5 plaits, 6 bald, 7 bob */
  style: number;
  /** 0 none, 1 a moustache, 2 a full beard */
  beard: number;
  /** Colour of the glasses */
  specs?: string;
  /** Sits on the head, which has a radius of one */
  hat?: (head: Pen) => void;
  /** 0 plain, 1 stripes, 2 dots, 3 a band, 4 diamonds */
  cloth: number;
  legs: 'trousers' | 'shorts' | 'skirt' | 'gown';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
}

/** Clothes for one person. They stand out from the skin and from what lies behind. */
function wearOf(look: Look, rand: Rand, behind: string, colors: readonly string[] = look.brights): Wear {
  const { ink, pale } = look;
  const own = rolls(rand, 14);
  const skin = pick(look.skins, own[0]);
  const clear = (color: string) => contrastRatio(color, behind) >= 1.3;
  const shown = [...colors.slice(Math.floor(own[1] * colors.length)), ...colors, pale, ink].filter(clear);
  const pool = shown.length > 0 ? shown : [clear(pale) ? pale : ink];
  const top = distinct(skin, [...pool, pale, ink], 85);
  const low = distinct(top, [...pool.slice(Math.floor(own[2] * 3)), clear(ink) ? lerpColor(ink, pale, 0.12) : pale, pale, ink], 85);
  const style = Math.floor(own[7] * 8);
  const legs = own[11] < 0.3 ? 'skirt' : own[11] < 0.5 ? 'shorts' : 'trousers';
  const beard = style === 0 && own[8] < 0.5 ? (own[8] < 0.25 ? 1 : 2) : style === 6 ? (own[8] < 0.6 ? 2 : 1) : 0;
  return {
    skin,
    hair: distinct(skin, [own[3] < 0.14 ? lerpColor(ink, pale, 0.76) : pick(look.hairs, own[4]), ...look.hairs, ink], 60),
    top,
    low,
    trim: distinct(top, [pick(colors, own[5]), pale, ink], 85),
    shoe: distinct(behind, [distinct(low, [pick(colors, own[6]), ink, pale], 60), ink, pale], 60),
    style,
    beard: legs === 'skirt' ? 0 : beard,
    specs: own[9] < 0.18 ? distinct(skin, [pick(colors, own[5]), ink, pale], 85) : undefined,
    cloth: Math.floor(own[10] * 5),
    legs,
    sleeve: own[12] < 0.4 ? 0.45 : 0.95,
    build: 0.9 + own[13] ** 2 * 0.42,
    child: false,
  };
}

/** The same clothes on a child */
const young = (wear: Wear): Wear => ({ ...wear, child: true, beard: 0, style: wear.style === 6 ? 0 : wear.style });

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
  face?: number;
  /** Seen from behind */
  back?: boolean;
  /** Turn of the head */
  nod?: number;
  mood?: Mood;
}

const STAND: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.13, -0.47], [0.13, -0.47]], feet: [[-0.05, 0], [0.05, 0]], face: 0 };
const posed = (change: Partial<Pose>, base: Pose = STAND): Pose => ({ ...base, ...change });

interface Extras {
  /** Drawn behind the person; the pen stands at the neck and turns with the back */
  back?: (pen: Pen) => void;
  /** On the chest, before the near arm */
  chest?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
}

/** The head has a radius of one. `face` goes from -1, to the left, to 1, to the right. */
function drawHead(pen: Pen, { skin, hair, style, beard, specs, hat }: Pick<Wear, 'skin' | 'hair' | 'style' | 'beard' | 'specs' | 'hat'>, face = 0, mood: Mood = 'smile', back = false) {
  const { look } = pen;
  const way = face < 0 ? -1 : 1;
  const s = face * 0.34;
  // What hangs down behind
  if (style === 2) pen.ball(hair, -face * 0.5, -1.14, 0.46, 0.42);
  if (style === 3) pen.limb(hair, face ? [[-way * 0.7, -0.6], [-way * 1.5, -0.4], [-way * 1.62, 0.7]] : [[0.5, -0.8], [1.3, -0.5], [1.36, 0.6]], [0.3, 0.36, 0.1]);
  if (style === 5) for (const side of face ? [-way] : [-1, 1]) pen.limb(hair, [[side * 0.78, 0.1], [side * 1.18, 0.75], [side * 1.1, 1.5]], [0.3, 0.28, 0.14]);
  if (!back) {
    if (style === 1) pen.blob(hair, [[-s, -1.12], [1.04 - s, -0.6], [1.18 - s, 0.5], [1.02 - s, 1.42], [-s, 1.2], [-1.02 - s, 1.42], [-1.18 - s, 0.5], [-1.04 - s, -0.6]]);
    if (style === 7) pen.blob(hair, [[0, -1.12], [1.06, -0.6], [1.2, 0.2], [1, 0.8], [-1, 0.8], [-1.2, 0.2], [-1.06, -0.6]]);
    if (style === 4) for (let i = 0; i < 10; i++) pen.ball(hair, ...polar(0.92, 2.7 + i * 0.44, 0, -0.14), 0.38, 0.38, 0, pen.rim * 0.8);
  }
  for (const side of [-1, 1]) if (Math.abs(face) < 0.3 || side !== way) pen.ball(skin, side * 0.96 - face * 0.2, 0.12, 0.17, 0.22);
  pen.blob(skin, [[0, -1], [0.78, -0.68], [0.96, 0.06], [0.66, 0.76], [s * 0.3, 1.02], [-0.66, 0.76], [-0.96, 0.06], [-0.78, -0.68]]);
  if (back) {
    const drop = style === 1 ? 1.4 : style === 7 ? 0.86 : style === 6 ? 0.5 : 0.62;
    if (style === 6) pen.blob(hair, [[-1, -0.1], [-0.6, 0.12], [0.6, 0.12], [1, -0.1], [0.86, 0.5], [0, 0.66], [-0.86, 0.5]]);
    else if (style === 4) for (const [x, y, r] of [[-0.6, -0.6, 0.5], [0, -0.82, 0.52], [0.6, -0.6, 0.5], [-0.84, 0, 0.42], [0.84, 0, 0.42], [-0.5, 0.42, 0.44], [0.5, 0.42, 0.44], [0, 0.1, 0.7]]) pen.ball(hair, x, y, r, r, 0, pen.rim * 0.8);
    else pen.blob(hair, [[0, -1.12], [0.86, -0.74], [1.05, 0], [0.9, drop * 0.8], [0, drop], [-0.9, drop * 0.8], [-1.05, 0], [-0.86, -0.74]]);
    hat?.(pen);
    return;
  }
  if (style === 6) for (const side of [-1, 1]) {
    if (Math.abs(face) < 0.3 || side !== way) pen.blob(hair, [[side * 0.84 - s * 0.2, -0.42], [side * 1.12 - s * 0.3, 0], [side - s * 0.3, 0.36], [side * 0.8 - s * 0.3, 0.06]]);
  }
  else pen.form(hair, (c) => {
    c.moveTo(-1.02, face > 0.3 ? 0.42 : 0.1);
    c.bezierCurveTo(-1.24, -1.4, 1.24, -1.4, 1.02, face < -0.3 ? 0.42 : 0.1);
    if (face < -0.3) c.quadraticCurveTo(0.66, 0.42, 0.62, 0);
    if (style === 7 || style === 5) {
      c.quadraticCurveTo(0.86, -0.32, 0.6 + s * 0.6, -0.36);
      c.quadraticCurveTo(s, -0.2, -0.6 + s * 0.6, -0.36);
    } else {
      c.quadraticCurveTo(0.84, -0.34, 0.42 + s, -0.5);
      c.quadraticCurveTo(-0.4 + s, -0.5, -0.72 + s * 0.6, -0.26);
    }
    if (face > 0.3) c.quadraticCurveTo(-0.6, 0.42, -1.02, 0.42);
    else c.quadraticCurveTo(-0.94, -0.12, -1.02, 0.1);
  });
  const line = distinct(skin, [look.ink, look.pale], 55);
  const blush = lerpColor(skin, look.single ? look.ink : near(look, 6, 0.5), 0.26);
  const closer = 1 - Math.abs(face) * 0.22;
  for (const side of [-1, 1]) {
    const x = s * 1.2 + side * 0.35 * closer;
    pen.disc(blush, x + side * 0.18 * closer, 0.36, 0.18, 0.13);
    if (mood === 'laugh' || mood === 'shut' || mood === 'sleep') pen.arc(line, 0.1, x, mood === 'sleep' ? -0.05 : 0.09, 0.15, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(line, x, 0.02, 0.1, 0.135);
    if (specs) pen.form(withAlpha(near(look, 200, 0.75), 0.4), (c) => c.arc(x, 0.03, 0.27, 0, TAU), 0.1, specs);
  }
  if (specs) pen.line(specs, 0.09, [s * 1.2 - 0.1, 0.02], [s * 1.2 + 0.1, 0.02]);
  pen.disc(lerpColor(skin, look.ink, 0.2), s * 1.75, 0.24, 0.11, 0.08);
  const [mx, my] = [s * 1.3, beard ? 0.72 : 0.56];
  if (beard === 2) {
    pen.blob(hair, [[-0.96, 0.1], [-0.6 + s, 0.48], [s * 1.3, 0.4], [0.6 + s, 0.48], [0.96, 0.1], [0.82, 0.96], [s, 1.42], [-0.82, 0.96]]);
    pen.disc(skin, mx, 0.7, 0.28, 0.16);
  }
  if (beard === 1) for (const side of [-1, 1]) pen.limb(hair, [[mx + side * 0.06, 0.42], [mx + side * 0.32, 0.48], [mx + side * 0.56, 0.3]], [0.12, 0.12, 0.04], 0.05);
  if (mood === 'open') pen.disc(line, mx, my + 0.04, 0.14, 0.17);
  else if (mood === 'laugh') pen.form(line, (c) => {
    c.moveTo(mx - 0.28, my - 0.1);
    c.quadraticCurveTo(mx, my - 0.02, mx + 0.28, my - 0.1);
    c.quadraticCurveTo(mx, my + 0.42, mx - 0.28, my - 0.1);
  }, 0);
  else if (mood === 'sour') pen.arc(line, 0.1, mx, my + 0.2, 0.22, 1.2 * Math.PI, 1.8 * Math.PI);
  else if (mood === 'calm' || mood === 'sleep') pen.line(line, 0.1, [mx - 0.13, my], [mx + 0.13, my]);
  else pen.arc(line, 0.1, mx, my - 0.18, 0.25, 0.18 * Math.PI, 0.82 * Math.PI);
  hat?.(pen);
}

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  const { look, pixel } = pen;
  const { hip, neck, hands, feet, face = 1, nod = 0, mood, back = false } = pose;
  const { skin, top, low, trim, shoe, build, cloth, sleeve } = wear;
  const front = Math.abs(face) < 0.6;
  const way = face < 0 ? -1 : 1;
  const arms = pose.arms ?? (front ? [1, -1] : [way, way]);
  const legs = pose.legs ?? (front ? [1, -1] : [-way, -way]);
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  /** A place on the body: along the back from the neck (0) to the hip (1), and across it */
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const thin = (wear.child ? 1.12 : 0.86) + (build - 1) * 0.6;

  const arm = (i: 0 | 1) => {
    const side = i ? 1 : -1;
    const start = at(0.16, front ? side * 0.078 * build : side * way * 0.026);
    const joint = elbow(start, hands[i], 0.168, 0.162, arms[i]);
    const tone = i || front ? top : deep(look, top, 0.16);
    pen.limb(skin, [start, joint, hands[i]], [0.036 * thin, 0.03 * thin, 0.022 * thin]);
    if (sleeve > 0) pen.limb(tone, sleeve > 0.6 ? [start, joint, between(joint, hands[i], sleeve * 0.82)] : [start, between(start, joint, sleeve * 1.7)], [0.046 * thin, 0.038 * thin, 0.034 * thin]);
    pen.ball(skin, hands[i][0], hands[i][1], 0.031);
    const held = extra.held?.[i];
    if (held) pen.at(hands[i][0], hands[i][1], 1, held);
  };
  const leg = (i: 0 | 1) => {
    const start = at(1, (i ? 1 : -1) * (front ? 0.046 * build : 0.022 * way));
    const ankle = feet[i];
    const knee = elbow(start, ankle, 0.228, 0.222, legs[i]);
    const wide = [0.058 * thin, 0.047 * thin, 0.036 * thin];
    if (wear.legs === 'trousers') pen.limb(i || front ? low : deep(look, low, 0.16), [start, knee, between(knee, ankle, 0.96)], wide);
    else {
      pen.limb(skin, [start, knee, ankle], [0.052 * thin, 0.04 * thin, 0.028 * thin]);
      if (wear.legs === 'shorts') pen.limb(low, [start, between(start, knee, 0.8)], [0.062 * thin, 0.056 * thin]);
    }
    const shin = Math.atan2(ankle[1] - knee[1], ankle[0] - knee[0]);
    const toe = front ? (i ? 1 : -1) : way;
    pen.at(ankle[0], ankle[1], 1, (foot) => foot.form(shoe, (c) => {
      c.moveTo(-0.02, -0.036);
      c.lineTo(0.03, -0.036);
      c.lineTo(0.034, 0.08);
      c.quadraticCurveTo(0.012, 0.1, 0, 0.07);
      c.quadraticCurveTo(-0.012, 0.03, -0.024, 0.026);
      c.closePath();
    }), shin + (front ? toe * 0.5 : 0), toe > 0);
  };

  if (extra.back) pen.at(neck[0], neck[1], 1, extra.back, axis);
  arm(0);
  leg(0);
  leg(1);
  const long = wear.legs === 'gown';
  if (long || wear.legs === 'skirt') {
    // The hem swings with the knees, that of a gown with the feet
    const knees = ([0, 1] as const).map((i) => {
      const knee = elbow(hip, feet[i], 0.228, 0.222, legs[i]);
      return long ? between(knee, feet[i], 0.78) : knee;
    });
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
  const size = wear.child ? 0.132 : 0.108;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => drawHead(head, wear, face, mood, back), lean, false, 0.13);
  arm(1);
}

// ── Hats, for a head with a radius of one ─────────

const domeOf = (low = -0.42, high = -1.5) => (c: Ctx) => {
  c.moveTo(-1.06, low);
  c.bezierCurveTo(-1.1, high, 1.08, high, 1.06, low);
  c.quadraticCurveTo(0, low - 0.24, -1.06, low);
};
const hatCap = (color: string, face = 0) => (head: Pen) => {
  head.form(color, domeOf());
  head.at(face * 0.75, -0.52, 1, (peak) => peak.form(deep(head.look, color, 0.2), (c) => {
    c.moveTo(-0.72, -0.04);
    c.quadraticCurveTo(0, 0.34, 0.72, -0.04);
    c.quadraticCurveTo(0, -0.26, -0.72, -0.04);
  }));
};
const hatScarf = (color: string) => (head: Pen) => {
  head.form(color, (c) => {
    c.moveTo(1.02, 0.3);
    c.bezierCurveTo(1.5, -1.6, -1.5, -1.6, -1.02, 0.3);
    c.quadraticCurveTo(-0.86, -0.4, 0, -0.6);
    c.quadraticCurveTo(0.86, -0.4, 1.02, 0.3);
  });
};
const hatTurban = (color: string) => (head: Pen) => {
  head.blob(color, [[-1.12, -0.34], [-1.24, -1], [-0.5, -1.55], [0.5, -1.55], [1.24, -1], [1.12, -0.34], [0, -0.6]]);
  for (const k of [0, 1, 2]) head.curve(deep(head.look, color, 0.35), 0.07, [[-1.05 + k * 0.26, -0.52 - k * 0.32], [-0.1 + k * 0.16, -0.74 - k * 0.3], [1 - k * 0.06, -0.62 - k * 0.3]]);
};
// ── Animals, about one unit long, feet at y = 0, turned to the right ─────────

/** A cat's head with a radius of one */
function drawCatHead(pen: Pen, fur: string, dark: string, mood: 'open' | 'shut' | 'back' = 'open') {
  pen.poly(fur, [[-0.95, -0.2], [-0.85, -1.35], [-0.2, -0.85], [0.2, -0.85], [0.85, -1.35], [0.95, -0.2]]);
  pen.ball(fur, 0, 0, 1.02, 0.86);
  pen.facet(fur, [-0.8, -0.2], [-0.7, -0.95], [0.7, -0.95], [0.8, -0.2]);
  if (mood === 'back') return;
  for (const side of [-1, 1]) {
    if (mood === 'shut') pen.arc(dark, 0.12, side * 0.42, -0.08, 0.2, 0.2, Math.PI - 0.2);
    else pen.disc(dark, side * 0.42, -0.02, 0.13, 0.2);
    if (pen.pixel > 16) for (const dy of [0.22, 0.42]) pen.line(dark, 0.05, [side * 0.55, dy], [side * 1.25, dy + (dy - 0.32) * 0.8]);
  }
  pen.facet(near(pen.look, 350, 0.6), [-0.13, 0.22], [0.13, 0.22], [0, 0.38]);
}

function drawCat(pen: Pen, fur: string, dark: string, pose: 'sit' | 'sleep' | 'walk' | 'reach', nod = 0) {
  const { look } = pen;
  const head = (x: number, y: number, shut = false) => pen.at(x, y, 0.24, (h) => drawCatHead(h, fur, dark, shut ? 'shut' : 'open'), nod, false, 0.1);
  if (pose === 'sleep') {
    pen.ball(fur, 0, -0.24, 0.52, 0.25);
    for (const x of [-0.14, 0.04, 0.22]) pen.curve(dark, 0.04, [[x, -0.47 + Math.abs(x) * 0.05], [x + 0.05, -0.38], [x + 0.03, -0.3]]);
    pen.limb(fur, [[-0.42, -0.14], [-0.4, -0.03], [0.05, -0.02], [0.26, -0.05]], [0.06, 0.07, 0.065, 0.05]);
    head(0.4, -0.24, true);
  } else if (pose === 'sit') {
    pen.limb(fur, [[-0.24, -0.08], [-0.5, -0.06], [-0.56, -0.3], [-0.46, -0.42]], [0.06, 0.06, 0.055, 0.04]);
    pen.form(fur, (c) => {
      c.moveTo(-0.3, 0);
      c.bezierCurveTo(-0.46, -0.4, -0.12, -0.5, -0.04, -0.78);
      c.lineTo(0.22, -0.78);
      c.quadraticCurveTo(0.3, -0.4, 0.26, 0);
      c.closePath();
    });
    pen.line(dark, 0.02, [0.12, 0], [0.12, -0.26]);
    head(0.1, -0.88);
  } else if (pose === 'walk') {
    pen.limb(fur, [[-0.4, -0.42], [-0.62, -0.56], [-0.6, -0.86], [-0.48, -0.94]], [0.05, 0.05, 0.05, 0.035]);
    for (const [x, to] of [[-0.3, -0.38], [0.22, 0.32]]) pen.limb(deep(look, fur, 0.2), [[x, -0.34], [to, 0]], [0.07, 0.05]);
    pen.blob(fur, [[-0.42, -0.5], [0, -0.52], [0.36, -0.56], [0.36, -0.3], [0, -0.24], [-0.4, -0.26]]);
    for (const [x, to] of [[-0.28, -0.2], [0.26, 0.18]]) pen.limb(fur, [[x, -0.34], [to, 0]], [0.075, 0.05]);
    for (const x of [-0.2, -0.02, 0.16]) pen.line(dark, 0.04, [x, -0.52], [x + 0.02, -0.4]);
    head(0.46, -0.68);
  } else {
    // Stands on its hind legs with a paw up
    pen.limb(fur, [[-0.1, -0.12], [-0.4, -0.04], [-0.6, -0.16], [-0.58, -0.36]], [0.05, 0.05, 0.05, 0.035]);
    pen.limb(fur, [[-0.04, -0.2], [0, 0]], [0.11, 0.06]);
    pen.limb(fur, [[0.08, -0.7], [0.32, -0.98], [0.36, -1.18]], [0.06, 0.05, 0.055]);
    pen.limb(fur, [[-0.06, -0.24], [0.02, -0.52], [0.06, -0.78]], [0.17, 0.14, 0.11]);
    pen.limb(fur, [[0.06, -0.7], [0.24, -0.6], [0.32, -0.7]], [0.06, 0.05, 0.05]);
    head(0.02, -0.98);
  }
}

// ── The hall: one bay is `BAY` wide, the foot of its back wall lies at y = 0 ─────────

const BAY = 1.14;
const FLOOR = 0.32;
const ROOF = -1.32;
const DOWN = FLOOR - ROOF;
/** Middle of the hole in the vault */
const HOLE = -1.09;
/** The sun is the same for everybody: so far a beam moves aside for each unit it falls */
const SLOPE = 0.46;
const PILLAR = 0.075;

/** Where the beam through the hole of a bay has got to at this height */
const along = (y: number) => (y - HOLE) * SLOPE;

const star = (r: number, x = 0, y = 0, points = 8, inner = 0.62, turn = 0): Dot[] => Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, (i / points) * Math.PI + turn, x, y));

const archOf = (c: Ctx, half: number, spring: number, apex: number) => {
  c.moveTo(-half, 0.01);
  c.lineTo(-half, spring);
  c.bezierCurveTo(-half, mix(spring, apex, 0.62), -half * 0.42, mix(spring, apex, 0.86), 0, apex);
  c.bezierCurveTo(half * 0.42, mix(spring, apex, 0.86), half, mix(spring, apex, 0.62), half, spring);
  c.lineTo(half, 0.01);
};

interface Stone {
  sand: string;
  sandDark: string;
  back: string;
  tile: string;
  brass: string;
  sun: string;
}

/** Rings of kites and darts round the hole, clipped by the arch and the neighbours */
function drawVault(pen: Pen, stone: Stone, colors: readonly string[], rich: number, kind: number) {
  const { look } = pen;
  const count = kind === 1 ? 12 : 16;
  const step = TAU / count;
  const [a, b, c] = [colors[0], colors[1], colors[2]];
  const kite = (color: string, r0: number, r1: number, i: number, wide: number, belly: number) => pen.facet(color, polar(r0, i * step, 0, HOLE), polar(mix(r0, r1, belly), (i + wide) * step, 0, HOLE), polar(r1, i * step, 0, HOLE), polar(mix(r0, r1, belly), (i - wide) * step, 0, HOLE));
  if (rich > 0.75) for (let i = 0; i < count; i++) kite(a, 0.5, 0.88, i + 0.5, 0.42, 0.5);
  if (rich > 0.75) for (let i = 0; i < count; i++) pen.disc(b, ...polar(0.66, i * step, 0, HOLE), 0.034);
  if (rich > 0.5) for (let i = 0; i < count; i++) kite(kind === 2 ? c : b, 0.27, 0.58, i, 0.46, 0.4);
  if (rich > 0.5) for (let i = 0; i < count; i++) kite(stone.tile, 0.33, 0.48, i, 0.2, 0.4);
  for (let i = 0; i < count; i++) kite(kind === 1 ? c : a, 0.13, 0.34, i + 0.5, 0.44, 0.45);
  pen.poly(b, star(0.2, 0, HOLE, 8, 0.8), 0);
  pen.poly(light(look, stone.sand, 0.4), star(0.165, 0, HOLE, 8, 0.72, Math.PI / 8), 0);
}

/** A carpet of the size one by one and a half, its middle at the origin */
function drawCarpet(pen: Pen, [a, b, c]: readonly string[], kind: number) {
  pen.flat(a, -0.5, -0.75, 1, 1.5);
  pen.flat(b, -0.42, -0.67, 0.84, 1.34);
  pen.flat(a, -0.34, -0.59, 0.68, 1.18);
  if (pen.pixel > 40) for (let i = 0; i < 8; i++) for (const side of [-1, 1]) pen.facet(c, [side * 0.38, -0.62 + i * 0.165], [side * 0.415, -0.56 + i * 0.165], [side * 0.38, -0.5 + i * 0.165], [side * 0.345, -0.56 + i * 0.165]);
  if (kind === 0) {
    pen.facet(b, [0, -0.52], [0.27, 0], [0, 0.52], [-0.27, 0]);
    pen.facet(c, [0, -0.36], [0.18, 0], [0, 0.36], [-0.18, 0]);
    pen.facet(a, [0, -0.18], [0.09, 0], [0, 0.18], [-0.09, 0]);
  } else if (kind === 1) {
    for (const y of [-0.38, 0, 0.38]) {
      pen.poly(b, star(0.18, 0, y, 8, 0.76), 0);
      pen.poly(c, star(0.09, 0, y, 4, 0.5), 0);
    }
  } else for (let i = 0; i < 5; i++) pen.poly(i % 2 ? c : b, [[-0.34, -0.5 + i * 0.22], [0, -0.38 + i * 0.22], [0.34, -0.5 + i * 0.22], [0.34, -0.42 + i * 0.22], [0, -0.3 + i * 0.22], [-0.34, -0.42 + i * 0.22]], 0);
}

function drawLantern(pen: Pen, brass: string, glass: string, glow: string) {
  pen.line(brass, 0.05, [0, -1.4], [0, -0.95]);
  pen.disc(withAlpha(glow, 0.2), 0, 0, 1.25);
  pen.facet(brass, [-0.34, -0.55], [0, -1.05], [0.34, -0.55]);
  pen.poly(glass, [[-0.38, -0.55], [0.38, -0.55], [0.55, 0], [0.3, 0.55], [-0.3, 0.55], [-0.55, 0]], 0.06);
  pen.poly(glow, star(0.24, 0, 0, 8, 0.6), 0);
  for (const s of [-1, 1]) pen.line(brass, 0.07, [s * 0.38, -0.55], [s * 0.55, 0], [s * 0.3, 0.55]);
  pen.facet(brass, [-0.32, 0.55], [0.32, 0.55], [0, 0.85]);
}

function drawPot(pen: Pen, color: string, kind: number) {
  const { look } = pen;
  if (kind === 0) {
    pen.line(color, 0.05, [0.12, -0.5], [0.3, -0.42], [0.26, -0.24]);
    pen.blob(color, [[-0.08, -0.62], [0.08, -0.62], [0.1, -0.46], [0.26, -0.22], [0.14, 0], [-0.14, 0], [-0.26, -0.22], [-0.1, -0.46]]);
  } else if (kind === 1) {
    pen.limb(color, [[0.16, -0.18], [0.32, -0.28], [0.36, -0.42]], [0.05, 0.036, 0.03]);
    pen.ball(color, 0, -0.2, 0.24, 0.2);
    pen.ball(color, 0, -0.42, 0.06);
    pen.arc(color, 0.04, -0.24, -0.22, 0.12, 1.4, 4.8);
  } else {
    pen.ball(color, 0, -0.3, 0.3);
    pen.disc(deep(look, color, 0.25), 0, -0.3, 0.2);
    pen.poly(light(look, color, 0.4), star(0.15, 0, -0.3, 8, 0.5), 0);
  }
  pen.line(light(look, color, 0.6), 0.03, [-0.12, -0.3], [-0.1, -0.14]);
}

interface Trade {
  pen: Pen;
  look: Look;
  stone: Stone;
  tint: (k: number, level: number) => string;
  own: number[];
}

/** Inside the arch, from -0.48 to 0.48 */
const SHOPS: readonly ((trade: Trade) => void)[] = [
  // Carpets
  ({ pen, tint, own }) => {
    for (const [x, k] of [[-0.3, 0], [0.02, 1], [0.34, 2]]) pen.at(x, -0.44, 0.29, (p) => drawCarpet(p, [tint(k, 0.42), tint(k + 1, 0.68), tint(k + 2, 0.86)], wrap(k + Math.floor(own[0] * 3), 3)));
    for (const [x, k] of [[-0.42, 2], [-0.35, 3]]) {
      pen.box(tint(k, 0.55), x - 0.035, -0.34, 0.07, 0.35, 0.02, 0.008);
      pen.disc(tint(k + 1, 0.75), x, -0.33, 0.03, 0.014);
    }
  },
  // Spices
  ({ pen, look, stone, tint }) => {
    pen.flat(stone.sandDark, -0.46, -0.52, 0.92, 0.028);
    for (let i = 0; i < 6; i++) pen.box(tint(i, 0.62), -0.41 + i * 0.145, -0.64, 0.1, 0.12, [0.03, 0.03, 0.01, 0.01], 0.007);
    pen.box(stone.sandDark, -0.47, -0.2, 0.94, 0.21, 0.01, 0.008);
    for (let i = 0; i < 4; i++) {
      const x = -0.34 + i * 0.225;
      pen.facet(tint(i + 1, 0.64), [x - 0.085, -0.2], [x, -0.35], [x + 0.085, -0.2]);
      pen.facet(light(look, tint(i + 1, 0.64), 0.3), [x - 0.085, -0.2], [x, -0.35], [x - 0.03, -0.2]);
      pen.box(stone.brass, x - 0.095, -0.215, 0.19, 0.05, [0, 0, 0.04, 0.04], 0.007);
    }
  },
  // Brass
  ({ pen, look, stone, tint, own }) => {
    for (const y of [-0.52, -0.24]) {
      pen.flat(stone.sandDark, -0.46, y, 0.92, 0.026);
      for (let i = 0; i < 4; i++) pen.at(-0.35 + i * 0.235, y, 0.33, (p) => drawPot(p, i % 2 ? stone.brass : near(look, 18, 0.5), wrap(i + (y < -0.4 ? 0 : 1) + Math.floor(own[0] * 3), 3)), 0, false, 0.026);
    }
    pen.box(stone.sandDark, -0.47, -0.05, 0.94, 0.06, 0.01, 0.008);
    pen.at(-0.2, -0.05, 0.3, (p) => drawPot(p, stone.brass, 1), 0, false, 0.026);
    pen.at(0.14, -0.05, 0.3, (p) => drawPot(p, tint(1, 0.6), 0), 0, false, 0.026);
  },
  // Plates
  ({ pen, look, tint }) => {
    for (let i = 0; i < 7; i++) {
      const [x, y] = [i < 3 ? -0.29 + i * 0.29 : -0.36 + (i - 3) * 0.24, i < 3 ? -0.6 : -0.32];
      const glaze = tint(i, 0.45);
      pen.ball(light(look, glaze, 0.75), x, y, 0.108, 0.108, 0, 0.008);
      pen.poly(glaze, star(0.088, x, y, i % 2 ? 6 : 8, i % 2 ? 0.4 : 0.7), 0);
      pen.disc(tint(i + 2, 0.66), x, y, 0.034);
    }
    pen.box(tint(3, 0.36), -0.47, -0.12, 0.94, 0.13, 0.01, 0.008);
    for (let i = 0; i < 5; i++) pen.form(tint(i + 1, 0.62), (c) => {
      c.moveTo(-0.43 + i * 0.18, -0.19);
      c.quadraticCurveTo(-0.36 + i * 0.18, -0.06, -0.29 + i * 0.18, -0.19);
      c.closePath();
    }, 0.008);
  },
  // Cloth
  ({ pen, look, tint }) => {
    for (let i = 0; i < 5; i++) {
      const [x, tone] = [-0.4 + i * 0.2, tint(i, 0.58)];
      pen.form(tone, (c) => {
        c.moveTo(x - 0.075, -0.62);
        c.lineTo(x + 0.075, -0.62);
        c.lineTo(x + 0.09, -0.28);
        c.quadraticCurveTo(x, -0.22, x - 0.09, -0.28);
        c.closePath();
      }, 0.008);
      for (const y of [-0.5, -0.4]) pen.line(light(look, tone, 0.5), 0.016, [x - 0.07, y], [x + 0.07, y]);
    }
    pen.line(tint(2, 0.3), 0.02, [-0.48, -0.62], [0.48, -0.62]);
    for (let i = 0; i < 9; i++) pen.box(tint(i, 0.55), -0.44 + (i % 3) * 0.3, -0.06 - Math.floor(i / 3) * 0.055, 0.27, 0.055, 0.02, 0.007);
  },
];

// ── The people. The beam comes down on the left, at x = 0 it meets the floor ─────────

interface Scene {
  pen: Pen;
  look: Look;
  stone: Stone;
  wear: (k: number, change?: Partial<Wear>) => Wear;
  tint: (k: number, level: number) => string;
  /** Leaves out what comes last when the bazaar is quiet */
  busy: (k: number) => boolean;
  fur: string;
  dusk: string;
}

const HIGH = 0.5;
/** Where the beam is at a height, seen from the place where it meets the floor */
const FOOT = 0.14;
const beamAt = (y: number) => along(y) - along(FOOT);

function person({ pen, wear, dusk }: Scene, x: number, y: number, k: number, pose: Partial<Pose>, { size = 1, change, extra, mirror = false }: { size?: number; change?: Partial<Wear>; extra?: Extras; mirror?: boolean } = {}) {
  const grown = wear(k, change);
  pen.disc(dusk, x + 0.02, y, 0.1 * size, 0.022);
  pen.at(x, y, HIGH * size, (p) => drawPerson(p, size < 0.8 ? young(grown) : grown, posed(pose), extra), 0, mirror);
}

const WALK: Partial<Pose> = { neck: [0.02, -0.78], hands: [[-0.14, -0.48], [0.18, -0.5]], feet: [[-0.13, -0.02], [0.13, 0]], face: 0.8, legs: [-1, -1] };
const SEATED: Partial<Pose> = { hip: [-0.04, -0.27], neck: [0, -0.6], hands: [[0.16, -0.36], [0.2, -0.33]], feet: [[0.16, -0.01], [0.24, 0]], face: 0.8, legs: [-1, -1] };
const ONFLOOR: Partial<Pose> = { hip: [0, -0.09], neck: [0.02, -0.42], hands: [[0.2, -0.24], [0.26, -0.18]], feet: [[0.2, -0.03], [0.26, -0.01]], face: 0.8, legs: [-1, -1] };

/** A patch of sun, as it lies on the ground (0.4) or on something upright (1) */
const patch = ({ pen, stone }: Scene, x: number, y: number, r: number, flat = 0.42, turn = 0.2) => {
  const { ctx } = pen;
  ctx.save();
  ctx.translate(x, y);
  ctx.transform(1, 0, flat < 0.7 ? 0.35 : 0.1, flat, 0, 0);
  pen.poly(withAlpha(stone.sun, 0.35), star(r * 1.3, 0, 0, 8, 0.66, turn), 0);
  pen.poly(stone.sun, star(r, 0, 0, 8, 0.62, turn), 0);
  ctx.restore();
};

const onFloor = (pen: Pen, x: number, y: number, size: number, draw: (pen: Pen) => void) => {
  pen.ctx.save();
  pen.ctx.translate(x, y);
  pen.ctx.transform(0, size * 0.42, -size, size * 0.12, 0, 0);
  draw(new Pen(pen.ctx, pen.look, pen.pixel * size, 0));
  pen.ctx.restore();
};

const basket = ({ tint }: Scene, k: number) => (h: Pen) => {
  h.arc(tint(k, 0.4), 0.02, 0, 0.1, 0.1, Math.PI, TAU);
  h.box(tint(k, 0.55), -0.12, 0.09, 0.24, 0.13, [0.01, 0.01, 0.05, 0.05]);
  for (const [x, c] of [[-0.06, 1], [0.01, 2], [0.07, 3]]) h.ball(tint(k + c, 0.62), x, 0.08, 0.045);
};

/** Every scene says where its star lies: how high, and how the ground tilts there */
interface Act {
  high: number;
  /** The largest star that has room there */
  room?: number;
  draw: (scene: Scene, r: number) => void;
}

const ACTS: readonly Act[] = [
  { // The seller has a very good one today
    high: FOOT,
    draw: (scene, r) => {
      const { pen, tint } = scene;
      onFloor(pen, 0.02, FOOT, 0.42, (p) => drawCarpet(p, [tint(0, 0.4), tint(1, 0.64), tint(2, 0.8)], 1));
      patch(scene, 0, FOOT, r);
      person(scene, -0.3, 0.13, 0, { ...ONFLOOR, hands: [[0.3, -0.3], [0.34, -0.2]], arms: [-1, -1], mood: 'laugh' }, { change: { hat: hatTurban(tint(3, 0.7)), legs: 'trousers' } });
      person(scene, 0.38, 0.12, 1, { neck: [-0.05, -0.77], hands: [[-0.2, -0.5], [0.05, -0.66]], face: -0.8, nod: -0.2, mood: 'open', arms: [1, 1] }, { change: { hat: hatScarf(tint(1, 0.6)), legs: 'gown', beard: 0, style: 0 } });
    },
  },
  { // On a bald head
    high: -0.29,
    room: 0.075,
    draw: (scene, r) => {
      const { pen, stone, tint } = scene;
      const x = beamAt(-0.29);
      pen.box(stone.brass, x - 0.09, -0.01, 0.16, 0.14, 0.02);
      person(scene, x, 0.13, 0, { ...SEATED, mood: 'calm' }, { change: { style: 6, hat: undefined, specs: undefined, beard: 2, legs: 'trousers' }, extra: { held: [null, (h) => {
        h.box(withAlpha(stone.sun, 0.9), -0.02, -0.09, 0.07, 0.09, 0.01, 0.012);
        h.flat(tint(0, 0.5), -0.012, -0.05, 0.054, 0.045);
      }] } });
      pen.clip((c) => c.ellipse(x + 0.008, -0.238, 0.075, 0.075, 0, 0, TAU), () => patch(scene, x + 0.004, -0.29, Math.min(0.075, r * 0.75), 0.8));
      if (scene.busy(0)) person(scene, 0.32, 0.16, 1, { hands: [[-0.3, -0.72], [0.02, -0.7]], face: -0.8, mood: 'laugh', arms: [1, 1] }, { size: 0.68 });
    },
  },
  { // The cat moves with hers
    high: -0.12,
    room: 0.1,
    draw: (scene, r) => {
      const { pen, tint, look } = scene;
      const x = beamAt(-0.12);
      for (let i = 0; i < 3; i++) {
        pen.box(tint(i, 0.52), x - 0.22 + i * 0.008, 0.1 - i * 0.065, 0.46 - i * 0.016, 0.066, 0.028);
        for (let k = 0; k < 5; k++) pen.facet(tint(i + 1, 0.76), [x - 0.15 + k * 0.08, 0.115 - i * 0.065], [x - 0.125 + k * 0.08, 0.133 - i * 0.065], [x - 0.15 + k * 0.08, 0.151 - i * 0.065], [x - 0.175 + k * 0.08, 0.133 - i * 0.065]);
      }
      pen.at(x + 0.01, -0.025, 0.36, (p) => drawCat(p, scene.fur, look.ink, 'sleep'), 0, false, 0.034);
      pen.clip((c) => c.ellipse(x + 0.01, -0.111, 0.187, 0.09, 0, 0, TAU), () => patch(scene, x - 0.02, -0.115, Math.min(0.1, r * 0.95), 0.75));
      if (scene.busy(0)) person(scene, 0.36, 0.17, 0, { ...SEATED, hip: [-0.02, -0.3], hands: [[0.14, -0.4], [0.17, -0.44]], nod: 0.15 }, { mirror: true, change: { legs: 'gown', beard: 0, style: 2, hair: look.hairs[look.hairs.length - 1] } });
    },
  },
  { // A boy carries one home in a bowl
    high: -0.1,
    room: 0.1,
    draw: (scene, r) => {
      const { pen, stone } = scene;
      const x = beamAt(-0.1);
      person(scene, x - 0.13, 0.17, 0, { ...WALK, hands: [[0.3, -0.52], [0.34, -0.5]], nod: 0.2, mood: 'smile' }, { size: 0.74, change: { style: 4 } });
      pen.disc(withAlpha(stone.sun, 0.3), x + 0.02, -0.06, 0.13);
      pen.form(stone.brass, (c) => {
        c.moveTo(x - 0.085, -0.05);
        c.quadraticCurveTo(x + 0.015, 0.09, x + 0.115, -0.05);
        c.closePath();
      });
      pen.disc(deep(scene.look, stone.brass, 0.4), x + 0.015, -0.05, 0.1, 0.03);
      patch(scene, x + 0.015, -0.055, Math.min(0.1, r * 0.95), 0.5);
      if (scene.busy(0)) person(scene, 0.3, 0.12, 1, { hands: [[-0.16, -0.56], [0.14, -0.47]], face: -0.6, mood: 'open' }, { change: { hat: hatScarf(scene.tint(2, 0.62)), legs: 'gown', beard: 0, style: 0 } });
    },
  },
  { // Somebody plays with it
    high: FOOT + 0.03,
    draw: (scene, r) => {
      patch(scene, 0, FOOT + 0.03, r * 1.15);
      person(scene, 0, 0.02, 0, { hip: [0, -0.5], neck: [0, -0.81], hands: [[-0.28, -0.92], [0.28, -0.92]], feet: [[-0.12, -0.16], [0.14, -0.2]], legs: [1, -1], face: 0, mood: 'laugh', arms: [-1, 1] }, { size: 0.72, change: { legs: 'skirt', beard: 0, style: 5 } });
      if (scene.busy(0)) person(scene, -0.36, 0.13, 1, { ...WALK, hands: [[-0.1, -0.5], [0.16, -0.5]] }, { extra: { held: [null, basket(scene, 0)] }, change: { legs: 'gown', beard: 0 } });
      if (scene.busy(1)) person(scene, 0.36, 0.15, 2, { ...STAND, face: -0.5, hands: [[-0.1, -0.56], [0.1, -0.56]] }, { size: 0.7 });
    },
  },
  { // A carpet on the shoulder
    high: FOOT,
    draw: (scene, r) => {
      const { pen, tint } = scene;
      patch(scene, 0, FOOT, r);
      const roll = tint(1, 0.5);
      pen.at(-0.2, -0.27, 1, (p) => {
        p.box(roll, -0.34, -0.055, 0.68, 0.11, 0.05);
        for (const k of [-0.24, -0.14, 0.16, 0.26]) p.flat(tint(2, 0.76), k, -0.05, 0.03, 0.1);
        p.ball(light(scene.look, roll, 0.35), 0.33, 0, 0.03, 0.052);
        p.arc(roll, 0.012, 0.33, 0, 0.018, 0, 5);
      }, 0.1);
      person(scene, -0.24, 0.12, 0, { ...WALK, hands: [[-0.14, -0.5], [0.2, -0.76]], arms: [-1, -1] }, { change: { legs: 'trousers' } });
      if (scene.busy(0)) person(scene, 0.33, 0.17, 1, { ...WALK, hands: [[-0.1, -0.5], [0.2, -0.72]], arms: [-1, 1] }, { mirror: true, extra: { held: [null, (h) => {
        h.ball(scene.stone.brass, 0.02, -0.03, 0.17, 0.035);
        for (const x of [-0.08, 0.02, 0.11]) h.box(tint(0, 0.55), x - 0.025, -0.11, 0.05, 0.08, 0.01, 0.014);
      }] } });
    },
  },
  { // On the board between two old friends
    high: -0.03,
    room: 0.12,
    draw: (scene, r) => {
      const { pen, tint, look, stone } = scene;
      const x = beamAt(-0.03);
      const grey = look.hairs[look.hairs.length - 1];
      person(scene, x - 0.31, 0.16, 0, { ...SEATED, hip: [-0.02, -0.24], hands: [[0.24, -0.46], [0.3, -0.42]] }, { change: { hair: grey, hat: hatCap(tint(0, 0.5)), beard: 2, legs: 'trousers', style: 0 } });
      person(scene, x + 0.33, 0.16, 1, { ...SEATED, hip: [-0.02, -0.24], hands: [[0.12, -0.36], [0.1, -0.5]], mood: 'open' }, { mirror: true, change: { hat: hatTurban(tint(2, 0.72)), beard: 1, legs: 'trousers' } });
      for (const s of [-1, 1]) pen.line(deep(look, stone.brass, 0.4), 0.022, [x + s * 0.12, 0], [x + s * 0.14, 0.17]);
      pen.poly(deep(look, stone.brass, 0.35), [[x - 0.2, 0.01], [x - 0.16, -0.075], [x + 0.18, -0.075], [x + 0.21, 0.01], [x + 0.21, 0.03], [x - 0.2, 0.03]]);
      pen.poly(tint(1, 0.68), [[x - 0.17, 0], [x - 0.14, -0.063], [x + 0.155, -0.063], [x + 0.18, 0]], 0.006);
      patch(scene, x, -0.032, Math.min(r, 0.12), 0.36);
      for (const [px, py, k] of [[-0.12, -0.02, 0], [-0.1, -0.05, 2], [0.12, -0.015, 0], [0.11, -0.045, 2]]) pen.ball(tint(k, 0.4), x + px, py, 0.018, 0.012, 0, 0.005);
    },
  },
  { // What does sunlight weigh?
    high: -0.13,
    room: 0.085,
    draw: (scene, r) => {
      const { pen, stone, tint } = scene;
      const x = beamAt(-0.13);
      person(scene, x + 0.34, 0.12, 0, { hands: [[-0.37, -0.86], [0.12, -0.5]], face: -0.7, mood: 'smile', arms: [1, -1] }, { change: { cloth: 1, beard: 1, legs: 'trousers' } });
      const mid = x + 0.15;
      pen.line(stone.brass, 0.014, [mid, -0.36], [mid, -0.31]);
      pen.line(stone.brass, 0.018, [mid - 0.15, -0.295], [mid + 0.15, -0.325]);
      for (const s of [-1, 1]) {
        const [px, py] = [mid + s * 0.15, s < 0 ? -0.295 : -0.325];
        const low = s < 0 ? -0.12 : -0.19;
        for (const k of [-1, 1]) pen.line(stone.brass, 0.007, [px, py], [px + k * 0.075, low]);
        pen.form(stone.brass, (c) => {
          c.moveTo(px - 0.09, low);
          c.quadraticCurveTo(px, low + 0.06, px + 0.09, low);
          c.closePath();
        }, 0.007);
      }
      pen.box(tint(1, 0.5), mid + 0.125, -0.24, 0.05, 0.05, 0.01, 0.007);
      patch(scene, mid - 0.15, -0.13, Math.min(0.085, r * 0.8), 0.55);
      for (const [sx, k] of [[-0.28, 0], [-0.1, 2]]) {
        pen.blob(light(scene.look, stone.sand, 0.2), [[x + sx - 0.08, 0.0], [x + sx + 0.08, 0.0], [x + sx + 0.095, 0.15], [x + sx, 0.17], [x + sx - 0.095, 0.15]]);
        pen.facet(tint(k + 1, 0.62), [x + sx - 0.07, 0], [x + sx, -0.08], [x + sx + 0.07, 0]);
      }
      if (scene.busy(0)) person(scene, x + 0.52, 0.19, 1, { ...STAND, face: -0.6, hands: [[-0.12, -0.6], [0.12, -0.47]], mood: 'open' }, { size: 0.72 });
    },
  },
];

// scheme-mode: semantic — sandstone and tiles from the palette, the light from its palest colour
export const bazaarLightBeams: PatternGenerator = {
  name: 'bazaar-light-beams',
  displayName: 'Bazaar Light Beams',
  description:
    'Beams of sun fall through star-shaped holes in the tiled vaults of a bazaar and lie as stars on carpets, on a bald head and on a sleeping cat. A boy carries one in a bowl, and a seller offers his best.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const beamSize = getParam(options, paramDefs, 'beamSize');
    const vaults = getParam(options, paramDefs, 'vaults');
    const bazaar = getParam(options, paramDefs, 'bazaar');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.45, 90);
    const [slideX, slideY, side, hue, first, step, shop] = rolls(forkRand(rand), 7);
    const stride = pick([1, 3, 5, 7], step);
    const bayAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const dustAt = forkPlaces(rand);

    const sandy = single ? brights[0] : near(look, 34, 0.6);
    const sand = night ? lerpColor(toned(look, sandy, 0.44), bg, 0.12) : lerpColor(toned(look, sandy, 0.66), pale, 0.28);
    const blue = single ? brights[0] : nearestHue(brights, 200 + hue * 50);
    const stone: Stone = {
      sand,
      sandDark: deep(look, sand, 0.3),
      back: night ? toned(look, blue, 0.14) : toned(look, blue, 0.26),
      tile: night ? toned(look, blue, 0.26) : toned(look, blue, 0.38),
      brass: single ? toned(look, brights[0], 0.66) : near(look, 44, 0.62),
      sun: lerpColor(pale, near(look, 48, 0.88), single ? 0 : 0.35),
    };
    const ground = night ? lerpColor(sand, ink, 0.34) : lerpColor(sand, ink, 0.12);
    const groundTile = lerpColor(ground, night ? pale : ink, 0.1);
    const dusk = withAlpha(ink, 0.28);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(side < 0.5 ? -unit : unit, unit);
    const pen = new Pen(ctx, look, unit, 0.01);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(slideX - 0.5) * BAY, 0.52 + (slideY - 0.5) * 0.4];
    const [top, bottom] = [Math.floor((-halfY - offY - FLOOR) / DOWN), Math.ceil((halfY - offY - ROOF) / DOWN)];

    for (let row = top; row <= bottom; row++) {
      const y = offY + row * DOWN;
      const shift = offX + wrap(row, 2) * BAY * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / BAY) - 2, Math.ceil((halfX - shift) / BAY) + 1];
      const tintOf = (serial: number) => (k: number, level: number) => toned(look, brights[wrap(serial + k, brights.length)], level);
      pen.flat(stone.tile, -halfX - 0.1, y + ROOF, halfX * 2 + 0.2, -ROOF + 0.01);
      pen.flat(ground, -halfX - 0.1, y, halfX * 2 + 0.2, FLOOR + 0.01);
      for (let col = from; col <= to; col++) pen.at(shift + col * BAY, y, 1, (bay) => {
        const own = rolls(bayAt(row, col), 4);
        const serial = col + row * 3;
        const tint = tintOf(serial);
        const half = BAY / 2;
        bay.clip((c) => c.rect(-half, ROOF, BAY, -ROOF), () => drawVault(bay, stone, [tint(0, night ? 0.44 : 0.56), tint(1, night ? 0.58 : 0.72), tint(2, night ? 0.36 : 0.46)], vaults, wrap(serial, 3)));
        // The arch in blocks of two stones, and the shop in its shade
        bay.form(stone.back, (c) => archOf(c, half - PILLAR, -0.5, -0.86), 0);
        bay.clip((c) => archOf(c, half - PILLAR, -0.5, -0.86), () => {
          if (own[1] < bazaar * 0.62 + 0.5) SHOPS[wrap(serial * 2 + Math.floor(shop * SHOPS.length), SHOPS.length)]({ pen: bay, look, stone, tint, own: own.slice(2) });
        });
        ctx.setLineDash([]);
        bay.stroke(sand, 0.1, (c) => archOf(c, half - PILLAR + 0.02, -0.5, -0.9));
        ctx.setLineDash([0.07, 0.07]);
        ctx.lineCap = 'butt';
        ctx.strokeStyle = tint(0, night ? 0.4 : 0.52);
        ctx.lineWidth = 0.1;
        ctx.beginPath();
        archOf(ctx, half - PILLAR + 0.02, -0.5, -0.9);
        ctx.stroke();
        ctx.setLineDash([]);
        for (const s of [-1, 1]) {
          bay.flat(sand, s * half - 0.036, ROOF, 0.072, 0.8);
          bay.flat(stone.sandDark, s * half - (s < 0 ? -0.012 : 0.036), ROOF, 0.024, 0.8);
          bay.disc(sand, s * half, HOLE - 0.02, 0.115);
          bay.disc(tint(s < 0 ? 0 : 1, night ? 0.4 : 0.52), s * half, HOLE - 0.02, 0.095);
          bay.flat(sand, s * half - PILLAR, -0.48, PILLAR * 2, 0.49);
          bay.flat(stone.sandDark, s * half + (s < 0 ? PILLAR * 0.2 : -PILLAR), -0.48, PILLAR * 0.8, 0.49);
          bay.flat(light(look, sand, 0.4), s * half - PILLAR * 1.25, -0.54, PILLAR * 2.5, 0.07);
          bay.flat(stone.sandDark, s * half - PILLAR * 1.2, -0.04, PILLAR * 2.4, 0.05);
        }
        // The floor in tiles
        for (let i = 0; i < 4; i++) for (const line of [0, 1]) {
          const [tx, ty] = [-half + (i + (line ? 0.5 : 0)) * (BAY / 4), 0.08 + line * 0.16];
          bay.facet(groundTile, [tx - 0.12, ty], [tx, ty - 0.055], [tx + 0.12, ty], [tx, ty + 0.055]);
        }
        if (own[3] < bazaar + 0.1) for (const [x, drop, r] of [[-0.24, -0.62, 0.075], [0.2, -0.68, 0.06]]) bay.at(x, drop, r, (p) => drawLantern(p, stone.brass, tint(x < 0 ? 1 : 3, 0.56), stone.sun), 0, false, 0.09);
      });
      pen.flat(stone.sandDark, -halfX - 0.1, y + FLOOR - 0.035, halfX * 2 + 0.2, 0.045);

      for (let col = from; col <= to; col++) {
        const x = shift + col * BAY;
        const serial = (col + row * 3) * stride + Math.floor(first * ACTS.length);
        const act = ACTS[wrap(serial, ACTS.length)];
        const own = rolls(crowdAt(row, col, 9), 4);
        const r = 0.115 * beamSize;
        // A second, thinner beam that only meets the floor
        const [x2, foot2] = [x + BAY * 0.5, 0.25];
        pen.at(x2 + along(foot2), y, 1, (p) => patch({ pen: p, stone } as Scene, 0, foot2, r * 0.6));
        pen.at(x + along(FOOT), y, 1, (p) => act.draw({
          pen: p,
          look,
          stone,
          wear: (k, change) => ({ ...wearOf(look, crowdAt(row, col, k), ground), ...change }),
          tint: tintOf(serial + 1),
          busy: (k) => own[k] < bazaar + 0.08,
          fur: lerpColor(near(look, 28, 0.6), pale, own[3] * 0.4),
          dusk,
        }, r));
        const falls = (hx: number, hy: number, foot: number, wide: number) => {
          const [ax, ay] = [hx, y + hy];
          const [bx, by] = [hx + (foot - hy) * SLOPE, y + foot];
          for (const [w, alpha] of [[1, night ? 0.2 : 0.24], [0.55, night ? 0.16 : 0.22]]) pen.facet(withAlpha(stone.sun, alpha), [ax - wide * w, ay], [ax + wide * w, ay], [bx + wide * w * 1.08, by], [bx - wide * w * 1.08, by]);
        };
        falls(x, HOLE, act.high, Math.min(r * 0.92, act.room ?? r));
        falls(x2, HOLE - 0.02, foot2, r * 0.5);
        // The holes themselves, and dust that dances
        pen.poly(stone.sun, star(0.105 * beamSize ** 0.5, x, y + HOLE, 8, 0.62, 0.2), 0);
        pen.poly(stone.sun, star(0.058 * beamSize ** 0.5, x2, y + HOLE - 0.02, 8, 0.62, 0.2), 0);
        const dust = rolls(dustAt(row, col), 24);
        for (let i = 0; i < 12; i++) {
          const fall = mix(HOLE + 0.2, act.high - 0.08, dust[i * 2]);
          pen.disc(stone.sun, x + along(fall) + (dust[i * 2 + 1] - 0.5) * r * 1.5, y + fall, 0.005 + dust[i * 2 + 1] * 0.006);
        }
      }
    }
    ctx.restore();
  },
};
