import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'balloonSize', label: 'Balloon Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'sleepTalk', label: 'Sleep Talk (quiet to chatty)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'dormitory', label: 'Dormitory (tidy to lived-in)', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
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
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.96, 0.76, 0.6, 0.86, 0.68]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e', '#cfc6bd'] : tones([0.08, 0.3, 0.02, 0.4, 0.18, 0.5]),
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
    /** Draws everything in this one colour, for shadows */
    readonly flatColor?: string,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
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
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const trace = (more: number) => {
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
    if (rim > 0 && !flatColor) {
      ctx.fillStyle = color.startsWith('#') ? deep(look, color, 0.72) : look.ink;
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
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
    ctx.strokeStyle = this.flatColor ?? color;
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

// ── People, one unit tall, feet at y = 0 ─────────

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  /** Hair: 0 short, 1 bun, 2 long, 3 tails, 4 curls, 5 bob, 6 bald with a fringe of hair, 7 side parting */
  style: number;
  /** 0 none, 1 moustache, 2 full, 3 none but the mouth sits lower */
  beard: number;
  cut: 'trousers' | 'skirt' | 'dress' | 'coat';
  /** 0 plain, 1 stripes, 2 dots, 3 waistcoat, 4 one broad stripe */
  cloth: number;
  /** Width of the body, 1 is slim */
  wide: number;
  child: boolean;
  specs: boolean;
}

/** Clothes that stand out from the skin and from what lies behind */
function wearOf(look: Look, rand: Rand, behind: string, colors: readonly string[] = look.brights): Wear {
  const own = rolls(rand, 16);
  const { pale, ink } = look;
  const clear = (color: string) => contrastRatio(color, behind) >= 1.3;
  const shown = colors.filter(clear);
  const pool = shown.length > 0 ? shown : [clear(pale) ? pale : ink];
  const skin = distinct(behind, [pick(look.skins, own[0]), ...look.skins], 40);
  const top = distinct(skin, [pick(pool, own[1]), pick(pool, own[2]), ...pool, pale, ink], 92);
  const low = distinct(top, [pick(pool, own[3]), clear(ink) ? lerpColor(ink, pale, 0.12) : pale, pick(pool, own[4]), pale, ink], 85);
  const cut = pick(['trousers', 'trousers', 'skirt', 'dress', 'coat', 'trousers'] as const, own[8]);
  const child = own[11] < 0.22;
  return {
    skin,
    hair: distinct(skin, [pick(look.hairs, own[5]), ...look.hairs, ink], 55),
    top,
    low,
    trim: distinct(top, [pick(pool, own[6]), pale, ink], 85),
    shoe: distinct(low, [clear(ink) ? ink : pale, pick(pool, own[7]), pale], 60),
    style: Math.floor(own[9] * 8),
    beard: cut === 'trousers' && !child && own[12] < 0.4 ? 1 + Math.floor(own[13] * 2) : 0,
    cut,
    cloth: Math.floor(own[10] * 5),
    wide: 0.95 + own[14] * 0.4,
    child,
    specs: own[15] < 0.16,
  };
}

interface Pose {
  hip: Dot;
  neck: Dot;
  /** The hand on the left (or behind), then the one on the right (or in front) */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** -1 looks left, 0 at us, 1 right */
  face: number;
  /** Seen from behind */
  back?: boolean;
  nod?: number;
  /** Which way elbows and knees bend, 1 or -1 */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
}

type Mood = 'smile' | 'open' | 'closed' | 'sour' | 'laugh' | 'calm' | 'talk';

interface Extras {
  mood?: Mood;
  /** Drawn on the head (radius one), on the chest, or in the hands; the pen stands at that place */
  hat?: (pen: Pen) => void;
  torso?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  /** Between the body and the arm in front */
  lap?: (pen: Pen) => void;
}

/** A head of radius one. `face` turns it from -1 to 1. */
function drawHead(pen: Pen, wear: Pick<Wear, 'skin' | 'hair' | 'style' | 'beard' | 'specs'>, face: number, back: boolean, mood: Mood, hat?: (pen: Pen) => void) {
  const { look } = pen;
  const { skin, hair, style, beard, specs } = wear;
  const way = face < 0 ? -1 : 1;
  const sheen = light(look, hair, 0.22);
  if (style === 1) pen.ball(hair, -face * 0.5, -1.16, 0.46, 0.42);
  if (style === 3) for (const side of face ? [-way] : [-1, 1]) {
    pen.blob(hair, [[side * 0.8, -0.35], [side * 1.5, -0.45], [side * 1.72, 0.3], [side * 1.42, 0.95], [side * 1.05, 0.3]]);
    pen.ball(look.pale, side * 0.98, -0.16, 0.16, 0.2, 0, 0.05);
  }
  if (!back) {
    if (style === 2) pen.blob(hair, [[0, -1.1], [1.06, -0.6], [1.18, 0.5], [1.06, 1.36], [0, 1.2], [-1.06, 1.36], [-1.18, 0.5], [-1.06, -0.6]]);
    if (style === 5) pen.blob(hair, [[0, -1.1], [1.06, -0.6], [1.22, 0.2], [1.02, 0.72], [-1.02, 0.72], [-1.22, 0.2], [-1.06, -0.6]]);
    if (style === 4) for (let i = 0; i < 11; i++) pen.ball(hair, Math.cos(i * 0.4 + 2.72) * 0.94, -0.16 + Math.sin(i * 0.4 + 2.72) * 0.94, 0.38, 0.38, 0, pen.rim * 0.8);
  }
  for (const side of [-1, 1]) if (!face || side !== way) pen.ball(skin, side * 0.96 - face * 0.16, 0.1, 0.17, 0.22);
  pen.blob(skin, [[0, -1], [0.78, -0.68], [0.96, 0.06], [0.68, 0.74], [0, 1.02], [-0.68, 0.74], [-0.96, 0.06], [-0.78, -0.68]]);
  if (back) {
    const drop = style === 2 ? 1.36 : style === 5 ? 0.8 : style === 6 ? 0.5 : 0.62;
    if (style === 4) for (const [x, y, r] of [[-0.6, -0.6, 0.5], [0, -0.82, 0.52], [0.6, -0.6, 0.5], [-0.84, 0, 0.42], [0.84, 0, 0.42], [-0.5, 0.42, 0.44], [0.5, 0.42, 0.44], [0, 0.1, 0.7]]) pen.ball(hair, x, y, r, r, 0, pen.rim * 0.8);
    else pen.blob(hair, [[0, -1.12], [0.86, -0.74], [1.05, 0], [0.9, drop * 0.8], [0, drop], [-0.9, drop * 0.8], [-1.05, 0], [-0.86, -0.74]]);
    if (style !== 4) for (const x of [-0.45, 0, 0.45]) pen.curve(sheen, 0.06, [[x * 0.5, -0.8], [x * 1.3, -0.1], [x * 1.2, drop * 0.72]]);
    hat?.(pen);
    return;
  }
  const s = face * 0.3;
  if (style === 6) for (const side of [-1, 1]) pen.blob(hair, [[side * 0.86, -0.4], [side * 1.12, 0], [side * 1.0, 0.36], [side * 0.8, 0.1]]);
  else pen.form(hair, (c) => {
    c.moveTo(-1.02, 0.08);
    c.bezierCurveTo(-1.2, -1.38, 1.2, -1.38, 1.02, 0.08);
    if (style === 7) {
      c.quadraticCurveTo(0.94, -0.36, 0.72, -0.44);
      c.quadraticCurveTo(0, -0.34, -0.4 + s, -0.74);
      c.quadraticCurveTo(-0.86, -0.4, -1.02, 0.08);
    } else {
      c.quadraticCurveTo(0.9, -0.36, 0.42 + s, -0.5);
      c.quadraticCurveTo(-0.5 + s, -0.56, -0.8 + s * 0.6, -0.24);
      c.quadraticCurveTo(-0.94, -0.12, -1.02, 0.08);
    }
  });
  const line = distinct(skin, [look.ink, look.pale], 55);
  const blush = lerpColor(skin, look.single ? look.ink : near(look, 6, 0.5), 0.24);
  const [a, b] = [s - 0.35 * (1 + (face > 0 ? 0 : -Math.abs(face) * 0.3)), s + 0.35 * (1 + (face < 0 ? 0 : -Math.abs(face) * 0.3))];
  const eyeY = 0.02;
  for (const x of [a, b]) {
    pen.disc(blush, x + (x < s ? -0.2 : 0.2) * (1 - Math.abs(face) * 0.5), 0.36, 0.17, 0.12);
    if (mood === 'closed' || mood === 'talk' || mood === 'laugh') pen.arc(line, 0.09, x, eyeY + (mood === 'laugh' ? 0.08 : -0.06), 0.14, (mood === 'laugh' ? 1.1 : 0.1) * Math.PI, (mood === 'laugh' ? 1.9 : 0.9) * Math.PI);
    else pen.disc(line, x, eyeY, 0.1, 0.13);
    if (specs) {
      pen.form(withAlpha(near(look, 200, 0.75), 0.45), (c) => c.ellipse(x, eyeY + 0.02, 0.26, 0.26, 0, 0, TAU), 0.09, line);
    }
  }
  if (specs) pen.line(line, 0.08, [a + 0.24, eyeY], [b - 0.24, eyeY]);
  pen.disc(lerpColor(skin, look.ink, 0.2), s * 1.35, 0.22, 0.1, 0.075);
  const y = beard ? 0.7 : 0.56;
  if (beard === 2) {
    pen.blob(hair, [[-0.96, 0.16], [-0.66, 0.5], [s, 0.36], [0.66, 0.5], [0.96, 0.16], [0.84, 0.94], [s, 1.4], [-0.84, 0.94]]);
    pen.disc(skin, s, 0.68, 0.3, 0.17);
  }
  if (beard === 1) for (const side of [-1, 1]) pen.limb(hair, [[s + side * 0.05, 0.4], [s + side * 0.34, 0.46], [s + side * 0.6, 0.26]], [0.12, 0.12, 0.04], 0.05);
  if (mood === 'open' || mood === 'talk') pen.disc(line, s, y + 0.02, 0.15, 0.17);
  else if (mood === 'laugh') pen.form(line, (c) => {
    c.moveTo(s - 0.3, y - 0.1);
    c.quadraticCurveTo(s, y - 0.02, s + 0.3, y - 0.1);
    c.quadraticCurveTo(s, y + 0.44, s - 0.3, y - 0.1);
  }, 0);
  else if (mood === 'sour') pen.arc(line, 0.09, s, y + 0.2, 0.22, 1.2 * Math.PI, 1.8 * Math.PI);
  else if (mood === 'calm') pen.line(line, 0.09, [s - 0.16, y], [s + 0.16, y]);
  else pen.arc(line, 0.09, s, y - 0.2, 0.26, 0.16 * Math.PI, 0.84 * Math.PI);
  hat?.(pen);
}

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  const { look } = pen;
  const { skin, top, low, trim, shoe, cut, cloth, wide, child } = wear;
  const { hip, neck, hands, feet, face, back = false, nod = 0, arms = [1, -1], legs = [-1, -1] } = pose;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  /** A place on the torso: along the spine from neck (0) to hip (1), and across it */
  const on = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across * wide, neck[1] + uy * along - (ux / spine) * across * wide];
  const slim = 1 - Math.abs(face) * 0.3;
  const lean = Math.atan2(-ux, uy);
  const bare = cut === 'skirt' || cut === 'dress';
  const leg = (i: 0 | 1) => {
    const start = on(1, (i ? 1 : -1) * 0.036);
    const foot: Dot = [feet[i][0], feet[i][1] - 0.035];
    const knee = legs[i] ? elbow(start, foot, 0.225, 0.225, legs[i]) : between(start, foot, 0.5);
    pen.limb(bare ? skin : low, [start, knee, foot], bare ? [0.036, 0.031, 0.024] : [0.054, 0.046, 0.036]);
    const [x, y] = foot;
    if (Math.abs(face) < 0.3) pen.ball(shoe, x + (i ? 0.012 : -0.012), y + 0.014, 0.048, 0.03);
    else pen.form(shoe, (c) => {
      const w = face < 0 ? -1 : 1;
      c.moveTo(x - w * 0.042, y - 0.01);
      c.lineTo(x + w * 0.02, y - 0.014);
      c.quadraticCurveTo(x + w * 0.095, y, x + w * 0.09, y + 0.035);
      c.lineTo(x - w * 0.042, y + 0.035);
      c.closePath();
    });
  };
  const arm = (i: 0 | 1) => {
    const start = on(0.14, (i ? 1 : -1) * 0.076 * slim);
    const joint = elbow(start, hands[i], 0.16, 0.16, arms[i]);
    const reach = Math.min(1, 0.318 / Math.max(0.01, Math.hypot(hands[i][0] - start[0], hands[i][1] - start[1])));
    const hand = between(start, hands[i], reach);
    pen.limb(face && i === (face > 0 ? 0 : 1) ? deep(look, top, 0.16) : top, [start, joint, between(joint, hand, 0.74)], [0.042, 0.035, 0.031]);
    pen.ball(skin, hand[0], hand[1], 0.031);
    const held = extra.held?.[i];
    if (held) pen.at(hand[0], hand[1], 1, held);
  };
  const [rear, front] = (face < 0 ? [1, 0] : [0, 1]) as [0 | 1, 0 | 1];
  if (back) {
    arm(0);
    arm(1);
  } else if (face) arm(rear);
  leg(rear);
  leg(front);
  const [w0, w1] = [0.078 * slim, 0.072 * slim];
  const hem = cut === 'dress' ? 0.3 : cut === 'coat' ? 0.24 : cut === 'skirt' ? 0.22 : 0;
  const flare = cut === 'coat' ? 0.105 : 0.16;
  const sway = (feet[0][0] + feet[1][0]) / 2 - hip[0];
  const skirt = (c: Ctx, from: number) => {
    const y = hip[1] + hem;
    c.moveTo(...on(from, -w1 * 0.95));
    c.quadraticCurveTo(hip[0] - 0.085 * wide, hip[1] + 0.02, hip[0] - flare * wide + sway * 0.6, y);
    c.quadraticCurveTo(hip[0] + sway * 0.6, y + 0.04, hip[0] + flare * wide + sway * 0.6, y);
    c.quadraticCurveTo(hip[0] + 0.085 * wide, hip[1] + 0.02, ...on(from, w1 * 0.95));
    c.closePath();
  };
  const shoulders = (c: Ctx) => {
    c.moveTo(...on(0.06, -w0));
    c.quadraticCurveTo(...on(-0.02, -w0 * 0.9), ...on(-0.03, -0.026));
    c.lineTo(...on(-0.03, 0.026));
    c.quadraticCurveTo(...on(-0.02, w0 * 0.9), ...on(0.06, w0));
  };
  const trunk = (c: Ctx) => {
    shoulders(c);
    if (hem && cut !== 'skirt') {
      const [y, mid] = [hip[1] + hem, hip[0] + sway * 0.6];
      c.quadraticCurveTo(...on(0.5, w0 * 1.02), ...on(0.74, w1 * 0.94));
      c.quadraticCurveTo(hip[0] + 0.088 * wide, hip[1] + 0.03, mid + flare * wide, y);
      c.quadraticCurveTo(mid, y + 0.04, mid - flare * wide, y);
      c.quadraticCurveTo(hip[0] - 0.088 * wide, hip[1] + 0.03, ...on(0.74, -w1 * 0.94));
    } else {
      c.quadraticCurveTo(...on(0.5, w0 * 1.04), ...on(1.04, w1 * 1.04));
      c.quadraticCurveTo(...on(1.1, 0), ...on(1.04, -w1 * 1.04));
    }
    c.quadraticCurveTo(...on(0.5, -w0 * 1.02), ...on(0.06, -w0));
    c.closePath();
  };
  pen.form(top, trunk);
  if (pen.pixel > 45) pen.clip(trunk, () => {
    if (cloth === 1) for (const t of [0.2, 0.44, 0.68, 0.92]) pen.line(trim, 0.026, on(t, -0.13), on(t, 0.13));
    if (cloth === 2) for (let i = 0; i < 15; i++) pen.disc(trim, ...on(0.12 + Math.floor(i / 3) * 0.21, ((i % 3) - 1) * 0.055 + (Math.floor(i / 3) % 2) * 0.026), 0.012);
    if (cloth === 3 && !back) pen.facet(trim, on(0, -0.045 + face * 0.02), on(0, 0.045 + face * 0.02), on(0.6, face * 0.03));
    if (cloth === 4) pen.facet(trim, on(0.32, -0.13), on(0.32, 0.13), on(0.56, 0.13), on(0.56, -0.13));
  });
  if (cut === 'skirt') pen.form(low, (c) => skirt(c, 0.78));
  if (cut === 'dress') pen.clip(trunk, () => pen.curve(trim, 0.024, [[hip[0] - flare * wide * 1.1 + sway * 0.6, hip[1] + hem - 0.035], [hip[0] + sway * 0.6, hip[1] + hem - 0.012], [hip[0] + flare * wide * 1.1 + sway * 0.6, hip[1] + hem - 0.035]]));
  if (cut === 'coat') {
    pen.line(deep(look, top, 0.45), 0.012, on(0.7, 0), [hip[0] + sway * 0.6, hip[1] + hem + 0.015]);
    pen.line(trim, 0.024, on(0.86, -w1), on(0.86, w1));
  }
  if (extra.torso) pen.at(neck[0], neck[1], 1, extra.torso, lean);
  extra.lap?.(pen);
  pen.limb(skin, [on(0.04, 0), [neck[0] + Math.sin(lean) * 0.03, neck[1] - 0.04]], [0.028, 0.027], 0);
  const size = child ? 0.128 : 0.1;
  const tilt = lean * 0.6 + nod;
  const crown = (): void => pen.at(neck[0] + Math.sin(tilt) * size * 1.15 + face * 0.014, neck[1] + 0.012 - Math.cos(tilt) * size * 1.15, size, (head) => drawHead(head, wear, face, back, extra.mood ?? 'smile', extra.hat), tilt, false, Math.max(0.1, pen.rim / size));
  crown();
  if (!back) {
    if (!face) arm(0);
    arm(face ? front : 1);
  }
}

// ── Cloth ─────────

/** Leads from the plane of a cloth to the picture, so that a print bends with the cloth */
type Lay = (s: number, t: number) => Dot;
const PRINTS = 13;

/** Adds a shape to the path. Its edges are bent by the cloth. */
function traceOn(ctx: Ctx, lay: Lay, points: readonly Dot[], steps = 2) {
  points.forEach((from, i) => {
    const to = points[(i + 1) % points.length];
    for (let k = 0; k < steps; k++) {
      const spot = lay(...between(from, to, k / steps));
      if (i + k === 0) ctx.moveTo(...spot);
      else ctx.lineTo(...spot);
    }
  });
  ctx.closePath();
}

/** A printed or woven cloth of `wide` by `long` squares, drawn over a base that is already there */
function drawPrint(pen: Pen, kind: number, colors: readonly string[], lay: Lay, wide: number, long: number) {
  const { ctx } = pen;
  const shapes = (color: string, trace: (add: (...points: Dot[]) => void) => void) => {
    ctx.beginPath();
    trace((...points) => traceOn(ctx, lay, points));
    ctx.fillStyle = color;
    ctx.fill();
  };
  const round = (s: number, t: number, r: number, corners = 8, inner = 1): Dot[] => Array.from({ length: corners }, (_, i) => polar(i % 2 ? r * inner : r, (i / corners) * TAU - Math.PI / 2, s, t));
  const [a, b, c] = [colors[0], colors[1 % colors.length], colors[2 % colors.length]];
  const cells = (use: (i: number, j: number) => void, step = 1) => {
    for (let j = 0; j < long / step; j++) for (let i = 0; i < wide / step; i++) use(i, j);
  };
  if (kind === 0) for (let j = 0; j < long; j++) shapes([a, b, c][j % 3], (add) => add([0, j + 0.12], [wide, j + 0.12], [wide, j + (j % 3 ? 0.42 : 0.68)], [0, j + (j % 3 ? 0.42 : 0.68)]));
  else if (kind === 1) for (let i = 0; i < wide * 2; i++) shapes([a, b][i % 2], (add) => {
    for (let j = 0; j < long; j++) add([i / 2 + 0.06, j], [i / 2 + (i % 2 ? 0.2 : 0.34), j], [i / 2 + (i % 2 ? 0.2 : 0.34), j + 1.02], [i / 2 + 0.06, j + 1.02]);
  });
  else if (kind === 2) shapes(a, (add) => cells((i, j) => (i + j) % 2 && add([i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1])));
  else if (kind === 3) for (const k of [0, 1]) shapes([a, b][k], (add) => cells((i, j) => (i + j) % 2 === k && add(...round(i + 0.5, j + 0.5, k ? 0.2 : 0.32))));
  else if (kind === 4) for (const k of [0, 1]) shapes([a, b][k], (add) => cells((i, j) => {
    const r = k ? 0.24 : 0.5;
    add([i + 0.5, j + 0.5 - r], [i + 0.5 + r, j + 0.5], [i + 0.5, j + 0.5 + r], [i + 0.5 - r, j + 0.5]);
  }));
  else if (kind === 5) for (let j = -1; j < long; j++) shapes([a, b, c][wrap(j, 3)], (add) => {
    for (let i = 0; i < wide; i++) add([i, j + 0.5], [i + 0.5, j], [i + 1, j + 0.5], [i + 1, j + 0.92], [i + 0.5, j + 0.42], [i, j + 0.92]);
  });
  else if (kind === 6) cells((i, j) => {
    const k = (i * 5 + j * 3 + ((i * j) % 4)) % 4;
    if (k < 3) shapes([a, b, c][k], (add) => add([i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]));
    shapes([b, c, a, a][k], (add) => (k % 2 ? add(...round(i + 0.5, j + 0.5, 0.26)) : add([i + 0.2, j + 0.2], [i + 0.8, j + 0.8], [i + 0.2, j + 0.8])));
  });
  else if (kind === 7) for (const [k, r] of [[0, 0.5], [1, 0.3], [2, 0.13]]) shapes([a, b, c][k], (add) => cells((i, j) => {
    const x = i + (j % 2 ? 0.5 : 0);
    add(...Array.from({ length: 7 }, (_, n) => polar(r, (n / 6) * Math.PI, x + 0.5, j + 0.1)));
  }));
  else if (kind === 8) for (const k of [0, 1]) shapes([a, b][k], (add) => cells((i, j) => (i + j) % 2 === k && add([i + 0.08, j + 0.9], [i + 0.5, j + 0.12], [i + 0.92, j + 0.9])));
  else if (kind === 9) for (const k of [0, 1]) shapes([a, b][k], (add) => cells((i, j) => {
    if ((i + j) % 2 !== k) return;
    for (const t of [0.12, 0.42, 0.72]) add(...((k ? [[i + 0.08, j + t], [i + 0.92, j + t], [i + 0.92, j + t + 0.17], [i + 0.08, j + t + 0.17]] : [[i + t, j + 0.08], [i + t + 0.17, j + 0.08], [i + t + 0.17, j + 0.92], [i + t, j + 0.92]]) as Dot[]));
  }));
  else if (kind === 10) for (const k of [0, 1]) shapes([a, b][k], (add) => cells((i, j) => (i + j) % 2 === k && add(...round(i + 0.5, j + 0.5, 0.44, 10, 0.45))));
  else if (kind === 11) for (const side of [-1, 1]) shapes(side < 0 ? a : b, (add) => cells((i, j) => {
    const x = i + 0.5;
    add([x, j + 0.95], [x + side * 0.12, j + 0.5], [x + side * 0.42, j + 0.12], [x + side * 0.4, j + 0.6]);
  }));
  else {
    for (let j = 0; j < long; j++) shapes(withAlpha(a, 0.62), (add) => add([0, j + 0.1], [wide, j + 0.1], [wide, j + 0.56], [0, j + 0.56]));
    for (let i = 0; i < wide; i++) shapes(withAlpha(a, 0.62), (add) => {
      for (let j = 0; j < long; j++) add([i + 0.1, j], [i + 0.56, j], [i + 0.56, j + 1.02], [i + 0.1, j + 1.02]);
    });
    for (let j = 0; j < long; j++) shapes(b, (add) => add([0, j + 0.74], [wide, j + 0.74], [wide, j + 0.84], [0, j + 0.84]));
    for (let i = 0; i < wide; i++) shapes(b, (add) => {
      for (let j = 0; j < long; j++) add([i + 0.74, j], [i + 0.84, j], [i + 0.84, j + 1.02], [i + 0.74, j + 1.02]);
    });
  }
}
/** Three colours for a print that are easy to tell from its base */
function printColors(look: Look, base: string, colors: readonly string[], roll: number): string[] {
  const from = Math.floor(roll * colors.length);
  const turned = [...colors.slice(from), ...colors.slice(0, from)].filter((color) => color !== base);
  const first = distinct(base, [look.pale, ...turned, look.ink], 95);
  const second = distinct(base, [...turned, look.ink, look.pale].filter((color) => color !== first), 70);
  const third = distinct(base, [...turned.slice(1), look.ink, look.pale].filter((color) => color !== first && color !== second), 60);
  return [first, second, third];
}

// ── What they talk about. A picture reaches from -1 to 1 across and from -0.7 to 0.7 down. ─────────

type Picture = (pen: Pen, look: Look, colors: readonly string[]) => void;

function goose(pen: Pen, x: number, y: number, size: number, loud: boolean, mirror = false) {
  const { look } = pen;
  const beak = near(look, 30, 0.6);
  pen.at(x, y, size, (p) => {
    for (const dx of [-0.08, 0.14]) {
      p.line(deep(look, beak, 0.2), 0.05, [dx, 0.3], [dx, 0.5]);
      p.poly(beak, [[dx - 0.04, 0.48], [dx + 0.17, 0.55], [dx - 0.04, 0.56]], 0.03);
    }
    const body = [[-0.62, -0.12], [-0.3, -0.12], [0.02, -0.12], [0.2, -0.3], [0.2, -0.62], [0.36, -0.78], [0.54, -0.68], [0.5, -0.5], [0.42, -0.42], [0.44, -0.02], [0.26, 0.28], [-0.1, 0.36], [-0.42, 0.2]] as const;
    p.blob(look.pale, body, 0.05);
    if (loud) {
      p.blob(lerpColor(look.pale, look.ink, 0.12), [[0.12, 0.0], [-0.2, 0.02], [-0.5, -0.3], [-0.72, -0.66], [-0.34, -0.58], [-0.12, -0.44]], 0.045);
      p.poly(beak, [[0.52, -0.7], [0.88, -0.82], [0.56, -0.6]], 0.04);
      p.poly(beak, [[0.52, -0.58], [0.82, -0.46], [0.5, -0.5]], 0.04);
      p.line(look.ink, 0.045, [0.32, -0.74], [0.45, -0.68]);
    } else {
      p.blob(lerpColor(look.pale, look.ink, 0.12), [[0.12, -0.02], [-0.16, -0.06], [-0.46, 0.0], [-0.3, 0.16], [0, 0.18]], 0.045);
      p.poly(beak, [[0.52, -0.7], [0.84, -0.58], [0.5, -0.52]], 0.04);
    }
    p.disc(look.ink, 0.42, -0.64, 0.035);
  }, 0, mirror);
}

function pancakes(pen: Pen, x: number, y: number, count: number, wide: number, thick: number, sway: (k: number) => number) {
  const { look } = pen;
  const crust = near(look, 36, look.single ? 0.45 : 0.56);
  const cake = lerpColor(near(look, 42, 0.76), look.pale, 0.4);
  for (let k = 0; k < count; k++) {
    const [px, py] = [x + sway(k), y - k * thick];
    pen.form(crust, (c) => {
      c.ellipse(px, py, wide, wide * 0.3, 0, 0, Math.PI);
      c.ellipse(px, py - thick * 0.8, wide, wide * 0.3, 0, Math.PI, TAU);
      c.closePath();
    }, 0.03);
    pen.disc(cake, px, py - thick * 0.8, wide * 0.93, wide * 0.25);
  }
  const [tx, ty] = [x + sway(count - 1), y - (count - 1) * thick - thick * 0.8];
  const syrup = near(look, 14, 0.4);
  pen.blob(syrup, [[tx - wide * 0.6, ty - 0.01], [tx, ty - wide * 0.16], [tx + wide * 0.6, ty], [tx + wide * 0.5, ty + thick * 1.4], [tx + wide * 0.34, ty + wide * 0.16], [tx, ty + wide * 0.2], [tx - wide * 0.3, ty + thick * 1.9], [tx - wide * 0.44, ty + wide * 0.12]], 0.02);
  pen.box(lerpColor(near(look, 50, 0.85), look.pale, 0.3), tx - wide * 0.16, ty - wide * 0.16, wide * 0.32, wide * 0.2, 0.02, 0.022);
}

const PICTURES: Record<string, Picture> = {
  // Eighty, please
  order: (pen, look, colors) => {
    pen.ball(colors[0], 0, 0.5, 0.62, 0.13, 0, 0.035);
    pen.disc(look.pale, 0, 0.47, 0.5, 0.08);
    pancakes(pen, 0, 0.4, 6, 0.42, 0.13, (k) => Math.sin(k * 1.8) * 0.03);
    pen.line(lerpColor(look.ink, look.pale, 0.35), 0.05, [0.8, 0.5], [0.72, -0.1]);
    for (const k of [-0.07, 0, 0.07]) pen.line(lerpColor(look.ink, look.pale, 0.35), 0.035, [0.71 + k, -0.1], [0.69 + k, -0.38]);
  },
  tower: (pen, look, colors) => {
    pen.ball(colors[1], -0.1, 0.62, 0.5, 0.1, 0, 0.035);
    pancakes(pen, -0.1, 0.55, 17, 0.27, 0.078, (k) => 0.24 * Math.sin(k * 0.2) + 0.02 * Math.sin(k * 2.2));
    // A small cook on a ladder brings the next one
    for (const s of [0, 0.14]) pen.line(near(look, 30, 0.35), 0.035, [0.52 + s, 0.62], [0.36 + s, -0.34]);
    for (let k = 0; k < 6; k++) pen.line(near(look, 30, 0.35), 0.026, [0.5 - k * 0.026, 0.5 - k * 0.16], [0.64 - k * 0.026, 0.5 - k * 0.16]);
    pen.limb(colors[0], [[0.52, 0.02], [0.5, -0.24]], [0.09, 0.075], 0.03);
    pen.limb(look.ink, [[0.5, 0.06], [0.56, 0.3]], [0.05, 0.04], 0);
    pen.limb(colors[0], [[0.48, -0.2], [0.3, -0.34]], [0.035, 0.03], 0.02);
    pen.ball(look.skins[1], 0.5, -0.38, 0.1, 0.1, 0, 0.026);
    pen.blob(look.pale, [[0.38, -0.46], [0.36, -0.62], [0.5, -0.68], [0.64, -0.62], [0.61, -0.46]], 0.026);
  },
  quarrel: (pen, _look, colors) => {
    goose(pen, 0.06, 0.12, 0.86, true);
    for (const [a, r] of [[-0.5, 0.2], [-0.12, 0.26], [0.26, 0.2]]) pen.line(colors[0], 0.06, polar(0.12, a, 0.84, -0.42), polar(0.12 + r, a, 0.84, -0.42));
    pen.poly(colors[1], [[-0.86, 0.2], [-0.62, 0.02], [-0.7, 0.22], [-0.46, 0.18], [-0.78, 0.48], [-0.7, 0.28]], 0.03);
  },
  geese: (pen, look, colors) => {
    // The goose has brought her lawyers
    for (const [x, y, s] of [[-0.56, -0.02, 0.56], [0.02, -0.08, 0.6], [0.56, 0.0, 0.54]]) {
      goose(pen, x, y, s, false, true);
      pen.poly(colors[x < 0 ? 0 : 1], [[x - 0.22 * s, y - 0.12 * s], [x - 0.42 * s, y + 0.0 * s], [x - 0.44 * s, y - 0.24 * s]], 0.026);
    }
    pen.box(near(look, 28, 0.36), -0.86, 0.3, 1.72, 0.14, 0.03, 0.035);
    pen.box(near(look, 28, 0.28), -0.76, 0.44, 1.52, 0.18, 0, 0.035);
  },
  // Three dots, and nothing at all in return
  nothing: (pen, _look, colors) => {
    for (const k of [-1, 0, 1]) pen.ball(colors[0], k * 0.42, 0.02 - (k === 0 ? 0.06 : 0), 0.13, 0.13, 0, 0.04);
  },
  empty: (pen, look, colors) => {
    for (let i = 0; i < 14; i++) pen.arc(colors[1], 0.055, 0, 0, 0.44, (i / 14) * TAU, ((i + 0.55) / 14) * TAU);
    for (const side of [-1, 1]) pen.ball(lerpColor(look.pale, look.ink, 0.35), 0.16 + side * 0.055, -0.08, 0.06, 0.04, side * 0.6, 0.024);
    pen.line(look.ink, 0.03, [0.16, -0.12], [0.16, -0.02]);
  },
  // A snore saws through its own balloon
  saw: (pen, look, colors) => {
    const bark = near(look, 26, 0.32);
    pen.box(bark, -0.72, 0.12, 1.3, 0.4, 0.06, 0.035);
    for (const y of [0.22, 0.34, 0.44]) pen.line(deep(look, bark, 0.5), 0.022, [-0.6, y], [0.3 + (y - 0.2) * 0.6, y + 0.01]);
    pen.ball(lerpColor(near(look, 38, 0.72), look.pale, 0.3), 0.58, 0.32, 0.11, 0.2, 0, 0.035);
    pen.stroke(bark, 0.022, (c) => c.ellipse(0.58, 0.32, 0.055, 0.11, 0, 0, TAU));
    for (const [x, y] of [[-0.22, 0.6], [-0.06, 0.64], [-0.34, 0.64], [0.06, 0.58]]) pen.disc(near(look, 40, 0.7), x, y, 0.03);
    pen.at(0, 0, 1, (p) => {
      const steel = lerpColor(look.pale, look.ink, 0.22);
      p.form(steel, (c) => {
        c.moveTo(-0.6, -0.14);
        c.lineTo(1.22, -0.2);
        for (let i = 0; i < 15; i++) {
          c.lineTo(1.22 - i * 0.12, 0.12);
          c.lineTo(1.16 - i * 0.12, 0.04);
        }
        c.closePath();
      }, 0.035);
      p.blob(colors[0], [[-0.54, -0.24], [-0.86, -0.28], [-1.0, -0.06], [-0.88, 0.2], [-0.56, 0.16]], 0.04);
      p.ball(lerpColor(look.pale, look.ink, 0.05), -0.76, -0.04, 0.1, 0.13, 0, 0.03);
    }, -0.36);
  },
  // Sheep over a fence, until one wants to talk about it first
  sheep: (pen, look, colors) => {
    const wood = near(look, 30, 0.42);
    pen.blob(near(look, 130, 0.5), [[-1.0, 0.44], [0, 0.36], [1.0, 0.46], [0.8, 0.7], [-0.8, 0.7]], 0);
    for (const x of [-0.14, 0.14]) pen.box(wood, x - 0.035, 0.02, 0.07, 0.52, 0.02, 0.03);
    for (const y of [0.1, 0.28]) pen.box(wood, -0.3, y, 0.6, 0.07, 0.02, 0.03);
    const one = (x: number, y: number, turn: number, mirror: boolean, back: string) => pen.at(x, y, 0.4, (p) => {
      for (const dx of [-0.42, -0.24, 0.24, 0.42]) p.line(look.ink, 0.1, [dx, 0.2], [dx * (turn ? 1.5 : 1), 0.62]);
      for (let i = 0; i < 9; i++) p.ball(look.pale, ...polar(0.36, (i / 9) * TAU, 0, 0), 0.27, 0.23, 0, 0.07);
      p.disc(look.pale, 0, 0, 0.5, 0.38);
      p.box(back, -0.22, -0.3, 0.44, 0.34, 0.06, 0.06);
      p.ball(look.ink, 0.62, -0.16, 0.2, 0.25, 0.3, 0);
      p.disc(look.pale, 0.66, -0.2, 0.04);
      p.limb(look.ink, [[0.5, -0.32], [0.34, -0.36]], [0.07, 0.05], 0);
    }, turn, mirror);
    one(-0.02, -0.36, -0.24, false, colors[0]);
    one(-0.68, 0.22, 0, false, colors[1]);
    one(0.72, 0.22, 0, true, colors[2]);
  },
  // A whale takes a bath
  whale: (pen, look, colors) => {
    const skin = near(look, 210, 0.42);
    pen.blob(skin, [[-0.66, 0.1], [-0.6, -0.26], [-0.2, -0.44], [0.24, -0.36], [0.5, -0.06], [0.72, -0.2], [0.72, -0.44], [0.86, -0.36], [1.02, -0.44], [0.98, -0.2], [0.8, 0.02], [0.6, 0.26], [-0.5, 0.26]], 0.04);
    pen.disc(look.ink, -0.4, -0.12, 0.04);
    pen.arc(look.ink, 0.03, -0.46, 0.0, 0.1, 0.2, 1.8);
    for (const side of [-1, 1]) pen.curve(near(look, 200, 0.7), 0.055, [[-0.16, -0.44], [-0.16 + side * 0.06, -0.62], [-0.16 + side * 0.22, -0.56]]);
    pen.form(look.pale, (c) => {
      c.moveTo(-0.92, 0.06);
      c.lineTo(0.92, 0.06);
      c.bezierCurveTo(0.9, 0.46, 0.7, 0.56, 0.5, 0.56);
      c.lineTo(-0.5, 0.56);
      c.bezierCurveTo(-0.7, 0.56, -0.9, 0.46, -0.92, 0.06);
    }, 0.04);
    pen.box(colors[0], -0.98, 0.0, 1.96, 0.12, 0.06, 0.035);
    for (const x of [-0.5, 0.5]) pen.ball(colors[0], x, 0.62, 0.09, 0.07, 0, 0.03);
    for (const [x, y, r] of [[-0.72, -0.06, 0.09], [-0.56, -0.14, 0.06], [0.66, -0.02, 0.07]]) pen.ball(look.pale, x, y, r, r, 0, 0.02);
  },
  // A cow on her bicycle, late for work
  bicycle: (pen, look, colors) => {
    for (const x of [-0.46, 0.5]) {
      pen.stroke(look.ink, 0.05, (c) => c.arc(x, 0.36, 0.24, 0, TAU));
      for (let i = 0; i < 4; i++) pen.line(look.ink, 0.014, polar(0.23, i * 0.785, x, 0.36), polar(-0.23, i * 0.785, x, 0.36));
    }
    for (const line of [[[-0.46, 0.36], [-0.18, 0.02], [0.34, 0.02], [0.02, 0.4], [-0.46, 0.36]], [[0.02, 0.4], [-0.2, -0.04]], [[0.5, 0.36], [0.34, -0.08], [0.24, -0.12]]] as Dot[][]) pen.line(colors[0], 0.055, ...line);
    const hide = lerpColor(look.pale, look.ink, 0.06);
    pen.limb(hide, [[-0.2, -0.1], [0.06, 0.16], [0.02, 0.4]], [0.09, 0.07, 0.05], 0.035);
    pen.blob(hide, [[-0.42, -0.1], [-0.36, -0.34], [0, -0.5], [0.2, -0.42], [0.14, -0.16], [-0.14, -0.02]], 0.04);
    for (const [x, y, r] of [[-0.24, -0.22, 0.09], [0.0, -0.36, 0.07]]) pen.disc(look.ink, x, y, r, r * 0.8);
    pen.limb(hide, [[0.06, -0.36], [0.16, -0.2], [0.26, -0.14]], [0.055, 0.045, 0.04], 0.03);
    pen.ball(hide, 0.24, -0.5, 0.19, 0.16, 0.2, 0.04);
    pen.ball(near(look, 8, 0.62), 0.38, -0.46, 0.11, 0.09, 0.2, 0.03);
    pen.disc(look.ink, 0.24, -0.55, 0.03);
    for (const x of [0.12, 0.3]) pen.limb(lerpColor(look.pale, near(look, 40, 0.6), 0.4), [[x, -0.63], [x + 0.03, -0.72]], [0.03, 0.012], 0.02);
    pen.curve(colors[1], 0.05, [[0.08, -0.4], [-0.2, -0.5], [-0.5, -0.44], [-0.72, -0.54]]);
    for (const y of [0.0, 0.16]) pen.line(look.ink, 0.03, [-0.96, y], [-0.76, y]);
  },
  // It rains into every cup but one
  teapot: (pen, look, colors) => {
    const cloud = near(look, 205, 0.7);
    pen.form(cloud, (c) => {
      c.moveTo(-0.6, -0.26);
      c.arc(-0.5, -0.38, 0.17, Math.PI * 0.8, Math.PI * 1.6);
      c.arc(-0.16, -0.46, 0.24, Math.PI * 1.1, Math.PI * 1.9);
      c.arc(0.22, -0.4, 0.17, Math.PI * 1.3, Math.PI * 0.35);
      c.closePath();
    }, 0.035);
    for (let i = 0; i < 9; i++) pen.line(near(look, 205, 0.5), 0.04, [-0.54 + (i % 5) * 0.18, -0.16 + Math.floor(i / 5) * 0.18], [-0.57 + (i % 5) * 0.18, -0.06 + Math.floor(i / 5) * 0.18]);
    const pot = colors[0];
    pen.arc(pot, 0.07, -0.62, 0.34, 0.16, Math.PI * 0.5, Math.PI * 1.5);
    pen.limb(pot, [[-0.1, 0.38], [0.14, 0.28], [0.24, 0.1]], [0.08, 0.05, 0.04], 0.035);
    pen.blob(pot, [[-0.68, 0.36], [-0.56, 0.12], [-0.3, 0.08], [-0.04, 0.12], [0.06, 0.36], [-0.04, 0.6], [-0.56, 0.6]], 0.04);
    for (const x of [-0.5, -0.3, -0.1]) pen.disc(look.pale, x, 0.38, 0.05);
    pen.at(0.62, 0.34, 1, (p) => {
      p.arc(colors[1], 0.05, 0.2, 0, 0.09, -1.4, 1.4);
      p.form(colors[1], (c) => {
        c.moveTo(-0.2, -0.14);
        c.lineTo(0.2, -0.14);
        c.quadraticCurveTo(0.18, 0.24, 0, 0.24);
        c.quadraticCurveTo(-0.18, 0.24, -0.2, -0.14);
      }, 0.035);
      p.line(look.ink, 0.03, [0, -0.14], [0, -0.44]);
      p.form(colors[2], (c) => {
        c.arc(0, -0.36, 0.28, Math.PI, TAU);
        c.closePath();
      }, 0.035);
    });
  },
  // Snails in a race that began last year
  snails: (pen, look, colors) => {
    pen.line(look.ink, 0.03, [-0.96, 0.52], [0.96, 0.52]);
    for (let i = 0; i < 8; i++) pen.flat(i % 2 ? look.ink : look.pale, 0.74 + (i % 2) * 0.09, -0.6 + i * 0.075, 0.09, 0.075);
    for (let i = 0; i < 8; i++) pen.flat(i % 2 ? look.pale : look.ink, 0.74 + ((i + 1) % 2 ? 0.0 : 0.0) + (i % 2 ? 0 : 0.0), -0.6 + i * 0.075, 0.09, 0.075);
    pen.line(look.ink, 0.04, [0.73, -0.62], [0.73, 0.52]);
    for (const [x, y, k] of [[-0.6, 0.5, 0], [0.12, 0.5, 1], [-0.3, -0.12, 2]]) {
      if (k === 2) pen.line(look.ink, 0.024, [-0.8, -0.1], [0.24, -0.1]);
      pen.at(x, y, 0.62, (p) => {
        const flesh = lerpColor(near(look, 40, 0.66), look.pale, 0.35);
        p.blob(flesh, [[-0.5, 0], [-0.3, -0.12], [0.2, -0.14], [0.32, -0.42], [0.48, -0.44], [0.54, -0.24], [0.42, 0]], 0.05);
        for (const d of [0, 0.1]) p.line(flesh, 0.04, [0.38 + d, -0.42], [0.4 + d * 1.6, -0.58]);
        p.ball(colors[k % colors.length], -0.08, -0.32, 0.31, 0.29, 0, 0.055);
        p.curve(look.ink, 0.045, Array.from({ length: 12 }, (_, i) => polar(0.02 + i * 0.021, i * 0.95, -0.08, -0.32)));
        p.disc(look.ink, 0.45, -0.3, 0.03);
      });
    }
  },
  // The octopus has found all hats
  hats: (pen, look, colors) => {
    const skin = near(look, 350, 0.48);
    [-1.5, -0.95, -0.4, 0.4, 0.95, 1.5].forEach((a, i) => {
      const tip: Dot = [Math.sin(a) * 0.8, 0.28 - Math.cos(a) * 0.36 + (Math.abs(a) < 0.5 ? 0.62 : 0)];
      pen.limb(skin, [[Math.sin(a) * 0.14, 0.12], [Math.sin(a) * 0.5, 0.42], tip], [0.1, 0.07, 0.035], 0.035);
      pen.at(tip[0], tip[1] - 0.02, 0.17, (p) => {
        const color = colors[i % colors.length];
        if (i % 3 === 0) {
          p.box(color, -0.6, -1.2, 1.2, 1.1, 0.1, 0.16);
          p.box(color, -1.1, -0.2, 2.2, 0.24, 0.1, 0.16);
        } else if (i % 3 === 1) {
          p.poly(color, [[-0.8, 0], [0, -1.6], [0.8, 0]], 0.16);
          p.disc(look.pale, 0, -1.6, 0.26);
        } else {
          p.form(color, (c) => {
            c.arc(0, 0, 0.8, Math.PI, TAU);
            c.closePath();
          }, 0.16);
          p.box(color, -1.2, -0.12, 2.4, 0.22, 0.1, 0.16);
        }
      });
    });
    pen.blob(skin, [[-0.3, 0.1], [-0.34, -0.3], [0, -0.56], [0.34, -0.3], [0.3, 0.1], [0, 0.24]], 0.04);
    for (const side of [-1, 1]) pen.disc(look.ink, side * 0.12, -0.14, 0.04, 0.055);
    pen.arc(look.ink, 0.035, 0, -0.06, 0.09, 0.2, Math.PI - 0.2);
  },
  // A moon with a bite, a mouse with a spoon
  moon: (pen, look, colors) => {
    const cheese = near(look, 48, 0.78);
    pen.form(cheese, (c) => {
      c.arc(-0.3, 0, 0.6, 0.72, TAU - 0.5);
      c.quadraticCurveTo(0.06, -0.3, 0.04, -0.1);
      c.quadraticCurveTo(-0.14, -0.02, -0.02, 0.14);
      c.quadraticCurveTo(-0.08, 0.32, 0.15, 0.4);
      c.closePath();
    }, 0.04);
    for (const [x, y, r] of [[-0.56, -0.14, 0.11], [-0.32, 0.28, 0.12], [-0.26, -0.34, 0.08], [-0.66, 0.2, 0.06]]) pen.ball(deep(look, cheese, 0.2), x, y, r, r * 0.9, 0, 0.02);
    const fur = lerpColor(look.ink, look.pale, 0.5);
    pen.at(0.5, 0.2, 1.1, (p) => {
      p.curve(fur, 0.035, [[0.14, 0.2], [0.34, 0.24], [0.36, 0.06]]);
      p.blob(fur, [[-0.12, 0.28], [-0.14, 0.04], [0, -0.1], [0.14, 0.04], [0.16, 0.28]], 0.035);
      for (const s of [-1, 1]) p.ball(fur, s * 0.12, -0.32, 0.085, 0.085, 0, 0.03);
      p.ball(fur, 0, -0.18, 0.14, 0.13, 0, 0.035);
      for (const s of [-1, 1]) p.disc(look.ink, s * 0.05, -0.2, 0.02);
      p.disc(colors[0], -0.03, -0.12, 0.024);
      p.limb(fur, [[-0.08, 0.04], [-0.22, -0.02]], [0.035, 0.03], 0.024);
      p.line(lerpColor(look.pale, look.ink, 0.3), 0.04, [-0.12, 0.08], [-0.34, -0.16]);
      p.ball(lerpColor(look.pale, look.ink, 0.3), -0.38, -0.2, 0.06, 0.08, -0.8, 0.02);
    });
    for (const [x, y] of [[0.5, -0.5], [0.84, -0.3], [-0.86, -0.46]]) pen.facet(colors[1], ...Array.from({ length: 8 }, (_, i) => polar(i % 2 ? 0.035 : 0.1, i * 0.785, x, y)));
  },
  // Socks that found each other
  socks: (pen, look, colors) => {
    pen.disc(withAlpha(look.ink, 0.18), 0, 0.58, 0.8, 0.07);
    for (const side of [-1, 1]) pen.at(side * 0.36, 0.04, 1, (p) => {
      const wool = colors[side < 0 ? 0 : 1];
      const shape: Dot[] = [[-0.14, -0.56], [0.14, -0.56], [0.15, 0.1], [0.4, 0.3], [0.38, 0.5], [0.04, 0.52], [-0.16, 0.3]];
      p.limb(wool, [[0.1, -0.1], [0.36, -0.2], [0.42, -0.4]].map(([x, y]): Dot => [-x, y]), [0.045, 0.04, 0.03], 0.03);
      p.blob(wool, shape, 0.04);
      p.clip((c) => traceSmooth(c, shape), () => {
        for (const y of [-0.42, 0.06, 0.22]) p.line(look.pale, 0.07, [-0.4, y], [0.5, y]);
      });
      for (const e of [-0.05, 0.07]) p.disc(look.ink, e, -0.22, 0.03, 0.04);
      p.arc(look.ink, 0.03, 0.01, -0.14, 0.07, 0.2, Math.PI - 0.2);
    }, side * -0.12, side > 0);
    pen.form(near(look, 355, 0.46), (c) => {
      c.moveTo(0, -0.3);
      c.bezierCurveTo(-0.26, -0.48, -0.12, -0.68, 0, -0.54);
      c.bezierCurveTo(0.12, -0.68, 0.26, -0.48, 0, -0.3);
    }, 0.03);
  },
};
const RISING = ['saw', 'sheep', 'whale', 'bicycle', 'teapot', 'snails', 'hats', 'moon', 'socks', 'geese', 'tower'];

// ── Balloons ─────────

/** Crooked and sleepy: from a soft pebble near the beds to a cloud under the ceiling */
function balloonPoints(rx: number, ry: number, rise: number, roll: number): Dot[] {
  return Array.from({ length: rise ? 11 : 14 }, (_, i) => {
    const a = (i / (rise ? 11 : 14)) * TAU;
    const [cos, sin] = [Math.cos(a), Math.sin(a)];
    const square = 1 / (Math.abs(cos) ** 2.6 + Math.abs(sin) ** 2.6) ** (1 / 2.6);
    const sag = 1 + 0.07 * Math.sin(a * 2 + roll * TAU) + 0.045 * Math.sin(a * 3 + roll * 17);
    return [cos * square * rx * sag, sin * square * ry * sag + cos * rx * (roll - 0.5) * 0.16 * (1 + rise)];
  });
}
function traceBalloon(ctx: Ctx, points: readonly Dot[], rise: number) {
  if (rise < 0.5) {
    traceSmooth(ctx, points);
    return;
  }
  points.forEach((from, i) => {
    const to = points[(i + 1) % points.length];
    const [mx, my] = between(from, to, 0.5);
    const r = Math.hypot(to[0] - from[0], to[1] - from[1]) / 2;
    ctx.arc(mx, my, r, Math.atan2(from[1] - my, from[0] - mx), Math.atan2(to[1] - my, to[0] - mx));
  });
  ctx.closePath();
}
/** A tail from the balloon to a mouth, wide at the balloon */
function traceTail(ctx: Ctx, from: Dot, by: Dot, to: Dot, wide: number) {
  ctx.moveTo(from[0] - wide, from[1]);
  ctx.quadraticCurveTo(by[0] - wide * 0.42, by[1], ...to);
  ctx.quadraticCurveTo(by[0] + wide * 0.42, by[1], from[0] + wide, from[1]);
  ctx.closePath();
}
/** Several outlines that melt into one */
function melted(pen: Pen, color: string, edge: string, traces: readonly ((ctx: Ctx) => void)[]) {
  for (const trace of traces) pen.form(color, trace, 0.045, edge);
  for (const trace of traces) pen.form(color, trace, 0);
}

// ── Sleepers. The mattress is at y = 0, the pillow on the left, the bed 1.36 long. ─────────

interface Bed {
  pen: Pen;
  look: Look;
  wear: Wear;
  second: Wear;
  blanket: string;
  printed: readonly string[];
  print: number;
  pillow: string;
  mood: Mood;
  /** Hangs over the edge, so it is drawn after the frame of the bed */
  hanging: (() => void)[];
}
const HEAD = 0.142;

/** A blanket over somebody: `heights` from the shoulders to the feet */
function cover({ pen, look, blanket, printed, print }: Bed, x0: number, x1: number, heights: readonly number[], hang = 0.11, fold: 0 | 1 = 0) {
  const last = heights.length - 1;
  const topAt = (t: number) => {
    const at = Math.max(0, Math.min(last - 0.001, t * last));
    const i = Math.floor(at);
    const s = at - i;
    return -mix(heights[i], heights[i + 1], s * s * (3 - 2 * s));
  };
  const trace = (c: Ctx) => {
    c.moveTo(x0, hang);
    for (let i = 0; i <= 18; i++) c.lineTo(mix(x0, x1, i / 18), topAt(i / 18));
    c.lineTo(x1 + 0.015, hang - 0.02);
    for (let i = 1; i <= 8; i++) c.quadraticCurveTo(mix(x1, x0, (i - 0.5) / 8), hang + 0.035, mix(x1, x0, i / 8), hang);
    c.closePath();
  };
  pen.form(blanket, trace, 0.02);
  pen.clip(trace, () => {
    const [wide, long] = [Math.round((x1 - x0) / 0.115), 4];
    drawPrint(pen, print, printed, (s, t) => [mix(x0, x1, s / wide), mix(topAt(Math.max(0, Math.min(1, s / wide))), hang + 0.03, t / long)], wide, long);
    pen.facet(withAlpha(look.ink, 0.16), [x0, 0.0], [x1, -0.02], [x1, 0.2], [x0, 0.2]);
    const edge = fold ? x1 : x0;
    pen.flat(distinct(blanket, [look.pale, printed[1]], 70), edge - 0.045, -0.7, 0.09, 0.95);
  });
  pen.form(withAlpha(look.ink, 0), trace, 0.018, deep(look, blanket, 0.72));
}
function pillowAt({ pen, pillow, look }: Bed, x = 0.18, y = -0.055, turn = 0) {
  pen.at(x, y, 1, (p) => {
    p.blob(pillow, [[-0.2, -0.09], [0, -0.1], [0.2, -0.08], [0.2, 0.05], [0, 0.065], [-0.2, 0.055]], 0.02);
    p.curve(deep(look, pillow, 0.25), 0.012, [[-0.14, 0.02], [0, 0.03], [0.12, 0.015]]);
  }, turn);
}
const face = (bed: Bed, wear: Wear, x: number, y: number, turn: number, mood: Mood, look = 0) => bed.pen.at(x, y, HEAD, (head) => drawHead(head, wear, look, false, mood), turn, false, 0.12);
const fist = (pen: Pen, skin: string, x: number, y: number) => {
  pen.ball(skin, x, y, 0.038, 0.034, 0, 0.014);
  for (const k of [-0.012, 0.008]) pen.line(deep(pen.look, skin, 0.4), 0.007, [x + k, y - 0.024], [x + k + 0.004, y - 0.004]);
};
function toes(pen: Pen, skin: string, x: number, y: number, turn = 0) {
  pen.at(x, y, 1, (p) => {
    p.blob(skin, [[-0.045, 0.08], [-0.045, -0.06], [0, -0.085], [0.045, -0.06], [0.045, 0.08]], 0.016);
    for (let k = 0; k < 5; k++) p.ball(skin, -0.036 + k * 0.018, -0.088 + Math.abs(k - 1) * 0.006, 0.0125, 0.015, 0, 0.007);
  }, turn);
}

const SLEEPERS: readonly ((bed: Bed) => void)[] = [
  (bed) => { // On the side
    pillowAt(bed);
    face(bed, bed.wear, 0.2, -0.17, -0.5, bed.mood, 0.2);
    cover(bed, 0.32, 1.3, [0.2, 0.25, 0.23, 0.3, 0.2, 0.13, 0.12]);
    fist(bed.pen, bed.wear.skin, 0.34, -0.2);
  },
  (bed) => { // One arm hangs out
    const { pen, wear, hanging } = bed;
    pillowAt(bed);
    face(bed, wear, 0.19, -0.165, -1.0, bed.mood);
    cover(bed, 0.33, 1.3, [0.17, 0.23, 0.2, 0.17, 0.15, 0.17, 0.12]);
    hanging.push(() => {
      pen.limb(wear.top, [[0.4, -0.08], [0.47, 0.04], [0.45, 0.17]], [0.05, 0.045, 0.038], 0.018);
      fist(pen, wear.skin, 0.45, 0.22);
    });
  },
  (bed) => { // The feet lie on the pillow
    const { pen, wear } = bed;
    pillowAt(bed);
    toes(pen, wear.skin, 0.15, -0.17, -0.3);
    toes(pen, wear.skin, 0.27, -0.19, 0.12);
    face(bed, wear, 1.18, -0.15, 1.0, bed.mood);
    cover(bed, 0.32, 1.06, [0.14, 0.2, 0.26, 0.2, 0.22, 0.17], 0.11, 1);
  },
  (bed) => { // Knees below the belly, like a small hill
    pillowAt(bed);
    face(bed, bed.wear, 0.2, -0.15, -1.25, bed.mood);
    cover(bed, 0.3, 1.02, [0.12, 0.2, 0.33, 0.4, 0.31, 0.08]);
    toes(bed.pen, bed.wear.skin, 1.08, -0.05, 1.5);
  },
  (bed) => { // With the cat on top
    const { pen, look, blanket } = bed;
    pillowAt(bed);
    face(bed, bed.wear, 0.2, -0.17, -0.7, bed.mood, 0.1);
    cover(bed, 0.32, 1.3, [0.18, 0.22, 0.2, 0.18, 0.19, 0.16, 0.12]);
    const fur = distinct(blanket, [lerpColor(look.ink, look.pale, 0.12), near(look, 28, 0.55), look.pale], 80);
    const line = distinct(fur, [look.ink, look.pale], 110);
    pen.at(0.82, -0.24, 0.16, (p) => {
      p.ball(fur, 0, 0, 1, 0.62, 0, 0.1);
      for (const s of [-1, 1]) p.poly(fur, [[-0.72 + s * 0.3, -0.2], [-0.72 + s * 0.38, -0.66], [-0.72 + s * 0.02, -0.4]], 0.1);
      p.ball(fur, -0.72, 0.02, 0.44, 0.38, 0, 0.1);
      for (const s of [-1, 1]) p.arc(line, 0.08, -0.72 + s * 0.18, -0.04, 0.1, 0.1 * Math.PI, 0.9 * Math.PI);
      p.limb(fur, [[0.9, 0.2], [0.5, 0.56], [-0.2, 0.52]], [0.13, 0.13, 0.1], 0.1);
    });
  },
  (bed) => { // Rolled in like a pancake
    const { pen, look, wear, blanket, printed, print } = bed;
    pillowAt(bed, 0.2, -0.05);
    const roll: Dot[] = [[0.06, -0.14], [0.16, -0.34], [0.46, -0.36], [0.94, -0.29], [1.28, -0.2], [1.32, -0.08], [1.0, 0.01], [0.42, 0.02], [0.12, 0]];
    const trace = (c: Ctx) => traceSmooth(c, roll);
    pen.form(blanket, trace, 0.02);
    pen.clip(trace, () => {
      drawPrint(pen, print, printed, (s, t) => [0.02 + s * 0.12 + t * 0.05, -0.38 + t * 0.12 + s * 0.012], 11, 4);
      for (let k = 0; k < 4; k++) pen.curve(deep(look, blanket, 0.6), 0.02, [[0.52 + k * 0.2, -0.42], [0.62 + k * 0.2, -0.2], [0.56 + k * 0.2, 0.05]]);
    });
    pen.ball(deep(look, blanket, 0.35), 0.24, -0.17, 0.165, 0.16, 0, 0.02);
    pen.at(0.24, -0.17, HEAD * 0.86, (head) => drawHead(head, { ...wear, style: wear.style === 2 ? 0 : wear.style === 3 ? 7 : wear.style }, 0, false, bed.mood), -0.9, false, 0.12);
  },
  (bed) => { // Two small ones, head to foot
    pillowAt(bed);
    pillowAt(bed, 1.16, -0.055);
    face(bed, bed.wear, 0.19, -0.17, -0.6, bed.mood, 0.2);
    face(bed, bed.second, 1.16, -0.17, 0.6, 'closed', -0.2);
    cover(bed, 0.32, 1.02, [0.17, 0.2, 0.15, 0.21, 0.17]);
  },
  (bed) => { // Holds a toy goose
    const { pen, wear } = bed;
    pillowAt(bed);
    face(bed, wear, 0.2, -0.17, -0.6, bed.mood, 0.2);
    cover(bed, 0.32, 1.3, [0.19, 0.24, 0.26, 0.2, 0.18, 0.14, 0.12]);
    goose(pen, 0.56, -0.25, 0.3, false, true);
    pen.limb(wear.top, [[0.4, -0.16], [0.52, -0.14], [0.62, -0.18]], [0.045, 0.042, 0.038], 0.018);
    fist(pen, wear.skin, 0.67, -0.19);
  },
];

/** The only one awake sits under a small lamp and draws what the others say */
function writer({ pen, look, wear, blanket }: Bed) {
  const glow = near(look, 48, 0.9);
  for (const [r, a] of [[0.72, 0.14], [0.52, 0.2], [0.34, 0.28]]) pen.disc(withAlpha(glow, a), 0.62, -0.46, r);
  pen.at(0.3, 0.0, 0.94, (p) => {
    const seat: Pose = { hip: [0, -0.1], neck: [0.05, -0.4], hands: [[0.16, -0.24], [0.3, -0.26]], feet: [[0.42, 0], [0.5, 0.01]], face: 0.55, nod: 0.16, arms: [-1, -1], legs: [-1, -1] };
    drawPerson(p, { ...wear, cut: 'trousers', cloth: 1, child: true }, seat, { mood: 'smile' });
    p.poly(look.pale, [[0.15, -0.2], [0.4, -0.3], [0.45, -0.18], [0.2, -0.08]], 0.018);
    p.curve(look.ink, 0.012, [[0.23, -0.17], [0.27, -0.2], [0.31, -0.17], [0.35, -0.22]]);
    p.line(near(look, 6, 0.45), 0.02, [0.3, -0.24], [0.4, -0.4]);
    p.ball(wear.skin, 0.32, -0.27, 0.032, 0.03, 0, 0.012);
  });
  // Lamp on a clamp
  pen.curve(look.pale, 0.02, [[1.28, 0], [1.24, -0.34], [1.02, -0.5]]);
  pen.poly(distinct(blanket, [near(look, 6, 0.45), look.pale], 60), [[1.04, -0.58], [0.88, -0.5], [0.92, -0.36], [1.1, -0.48]], 0.018);
}

// scheme-mode: semantic
export const sleepTalkDormitory: PatternGenerator = {
  name: 'sleep-talk-dormitory',
  displayName: 'Sleep Talk Dormitory',
  description:
    'At night a dormitory of bunk beds talks in its sleep, in crooked balloons with pictures: one orders eighty pancakes, one argues with a goose, two discuss nothing, a snore saws through its balloon, and one is awake and draws it all.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const balloonSize = getParam(options, paramDefs, 'balloonSize');
    const sleepTalk = getParam(options, paramDefs, 'sleepTalk');
    const lived = getParam(options, paramDefs, 'dormitory');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.24, 50);
    const [slideX, slideY, firstRising, firstLow, firstColor, lean] = rolls(forkRand(rand), 6);
    const bunkAt = forkPlaces(rand);
    const bedAt = forkPlaces(rand);
    const groupAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.8, 4.0];
    const [offX, offY] = [(slideX - 0.5) * across * 5, 1.62 + (slideY - 0.5) * 0.5];
    const slant = lean < 0.5 ? -1 : 1;

    const brights = single ? [0.62, 0.36, 0.8].map((t) => lerpColor(ink, pale, t)) : look.brights;
    const wallHue = single ? brights[1] : near(look, 228, 0.24);
    const wall = single ? lerpColor(ink, pale, 0.13) : toned(look, wallHue, 0.17);
    const shine = lerpColor(wall, single ? pale : near(look, 215, 0.62), 0.2);
    const cloths = [...brights.map((color) => (night ? color : toned(look, color, Math.max(0.36, Math.min(0.64, Math.log(lightness(color)) / Math.log(21)))))), pale];
    const papers = [pale, ...brights.slice(0, 3).map((color) => light(look, color, single ? 0.8 : 0.74))];
    const line = single && night ? ink : lerpColor(ink, wallHue, 0.1);

    const [firstRow, lastRow] = [Math.floor((-halfY - offY) / down), Math.ceil((halfY - offY) / down) + 1];
    for (let row = firstRow; row <= lastRow; row++) {
      const floor = offY + row * down;
      const shift = offX + row * across * 2.5;
      const top = floor + 0.24 - down;
      pen.flat(row % 2 ? wall : lerpColor(wall, ink, 0.12), -halfX, top, halfX * 2, down + 0.02);

      const [from, to] = [Math.floor((-halfX - 2.4 - shift) / across), Math.ceil((halfX + 1.4 - shift) / across)];
      // Windows, and the moonlight that falls from them in flat pieces
      for (let i = from; i <= to; i++) {
        if (wrap(i, 2)) continue;
        const x = shift + i * across + 0.1;
        for (const [k, w] of [[0, 0.52], [1, 0.52]]) {
          const [x0, y0] = [x + k * 0.6, floor - 2.85];
          pen.facet(withAlpha(shine, 0.7), [x0, y0], [x0 + w, y0], [x0 + w + slant * 1.5, floor + 0.12], [x0 + slant * 1.5, floor + 0.12]);
        }
      }
      for (let i = from; i <= to; i++) {
        if (wrap(i, 2)) continue;
        const x = shift + i * across + 0.1;
        const arch = (more: number) => (c: Ctx) => {
          c.moveTo(x - more, floor - 1.9 + more);
          c.lineTo(x - more, floor - 3.1);
          c.arc(x + 0.56, floor - 3.1, 0.56 + more, Math.PI, TAU);
          c.lineTo(x + 1.12 + more, floor - 1.9 + more);
          c.closePath();
        };
        pen.form(lerpColor(wall, pale, 0.34), arch(0.07), 0.024, line);
        pen.form(single ? lerpColor(ink, pale, 0.3) : lerpColor(near(look, 215, 0.42), wall, 0.3), arch(0), 0.02, line);
        pen.clip(arch(0), () => {
          pen.disc(lerpColor(near(look, 50, 0.92), pale, 0.6), x + 0.56 - slant * 0.24, floor - 3.24, 0.24);
          for (const [sx, sy] of [[0.2, 0.6], [0.8, 0.4], [0.94, 0.9], [0.34, 1.1]]) pen.disc(pale, x + sx, floor - 3.3 + sy, 0.02);
        });
        pen.line(lerpColor(wall, pale, 0.34), 0.05, [x + 0.56, floor - 3.64], [x + 0.56, floor - 1.9]);
        pen.line(lerpColor(wall, pale, 0.34), 0.05, [x, floor - 2.7], [x + 1.12, floor - 2.7]);
      }
      const boards = single ? lerpColor(ink, pale, 0.34) : toned(look, near(look, 28, 0.4), night ? 0.24 : 0.34);
      pen.box(boards, -halfX - 0.1, floor - 0.1, halfX * 2 + 0.2, 0.36, 0, 0.024);
      pen.line(deep(look, boards, 0.35), 0.02, [-halfX, floor + 0.05], [halfX, floor + 0.05]);
      for (let i = from; i <= to + 1; i++) for (const k of [0, 0.6, 1.2]) pen.line(deep(look, boards, 0.35), 0.016, [shift + i * across + k, floor - 0.1], [shift + i * across + k - 0.07, floor + 0.05]);

      interface Talk { mouth: Dot; middle: Dot; by: Dot; rise: number; topic: string; paper: string; colors: string[]; roll: number; size: number }
      const talks: Talk[] = [];
      for (let i = from; i <= to; i++) {
        const x = shift + i * across + 0.2;
        const own = bunkAt(row, i);
        const [, talk1, talk2, shape1, shape2, jx, jy, slipper, toy, washing] = rolls(own, 10);
        const group = Math.floor(i / 5);
        const place = wrap(i, 5);
        const [turn, deckRoll, stepRoll] = rolls(groupAt(row, group), 3);
        // Each stretch of five beds has pancakes, a goose, two who talk to each other, and the one who draws
        const part = wrap(place + Math.floor(firstLow * 5) + (turn < 0.5 ? 0 : 2), 5);
        const wood = distinct(wall, [single ? lerpColor(ink, pale, 0.72) : toned(look, brights[wrap(i + Math.floor(firstColor * 7), brights.length)], night ? 0.6 : 0.5), pale], 60);
        const shade = deep(look, wood, 0.3);
        const tier = 0.54;
        pen.at(x, floor, 1, (bunk) => {
          bunk.disc(withAlpha(ink, 0.4), 0.68, 0.04, 0.86, 0.05);
          for (let level = 0; level < 3; level++) {
            const y = -0.14 - level * tier;
            const seat = bedAt(row, i, level);
            const wear = wearOf(look, seat, wall);
            const second = wearOf(look, seat, wall);
            const [pose, print, hue, printRoll] = rolls(seat, 4);
            const blanket = distinct(wall, [cloths[wrap(i * 2 + level * 3 + Math.floor(hue * 2) + Math.floor(firstColor * 7), cloths.length)], pale], 60);
            const speaks = level === 2 || level === 1;
            bunk.at(0, y, 1, (p) => {
              // The dark inside of the bunk
              p.flat(withAlpha(ink, 0.42), 0, -0.4, 1.36, 0.42);
              p.box(lerpColor(pale, blanket, 0.12), 0.0, -0.01, 1.36, 0.09, 0.03, 0.018);
              const bed: Bed = {
                pen: p,
                look,
                wear: { ...wear, beard: pose < 0.8 ? wear.beard : 0 },
                second: { ...second, beard: 0 },
                blanket,
                printed: printColors(look, blanket, single ? cloths : brights, printRoll),
                print: Math.floor(print * PRINTS),
                pillow: lerpColor(pale, blanket, 0.16),
                mood: speaks ? 'talk' : 'closed',
                hanging: [],
              };
              if (level === 2 && part === 4) writer(bed);
              else {
                const kinds = level === 2 ? [0, 1, 3, 4, 7] : level === 1 ? [0, 1, 4, 5, 7] : [2, 3, 6, 5, 1, 0];
                SLEEPERS[lived < 0.25 ? 0 : kinds[wrap(i * 2 + level + Math.floor(pose * 2), kinds.length)]](bed);
              }
              p.box(wood, -0.03, 0.06, 1.42, 0.075, 0.02, 0.02);
              for (const draw of bed.hanging) draw();
            });
          }
          for (const px of [-0.06, 1.36]) {
            bunk.box(wood, px, -1.42, 0.07, 1.46, 0.02, 0.02);
            bunk.ball(wood, px + 0.035, -1.45, 0.05, 0.05, 0, 0.02);
          }
          // Ladder
          for (const px of [0.98, 1.2]) bunk.box(shade, px, -1.36, 0.035, 1.38, 0.01, 0.016);
          for (let k = 0; k < 7; k++) bunk.box(shade, 0.98, -0.18 - k * 0.18, 0.25, 0.03, 0.01, 0.014);
          // Slippers, a ball, socks that dry
          const color = cloths[Math.floor(slipper * cloths.length)];
          if (slipper < lived) for (const k of [0, 0.15]) {
            bunk.blob(color, [[0.24 + k, 0.1], [0.24 + k, 0.04], [0.3 + k, 0.02], [0.4 + k, 0.06], [0.4 + k, 0.1]], 0.018);
            bunk.disc(line, 0.27 + k, 0.05, 0.025, 0.012);
          }
          if (toy < lived * 0.8) {
            bunk.ball(cloths[Math.floor(toy * 17) % cloths.length], 0.74, 0.03, 0.08, 0.08, 0, 0.018);
            bunk.curve(pale, 0.018, [[0.68, 0.0], [0.74, 0.05], [0.81, 0.02]]);
          }
          if (washing < lived * 0.7) for (const [k, dy] of [[0, 0], [0.12, 0.02]]) {
            bunk.blob(cloths[Math.floor(washing * 23) % cloths.length], [[1.42 + k, -1.36 + dy], [1.5 + k, -1.36 + dy], [1.5 + k, -1.2 + dy], [1.58 + k, -1.14 + dy], [1.55 + k, -1.09 + dy], [1.44 + k, -1.12 + dy]], 0.016);
          }
        });
        const paper = (k: number) => papers[wrap(i + k, papers.length)];
        const colorsFrom = (k: number) => [0, 1, 2].map((n) => toned(look, brights[wrap(i * 2 + k + n, brights.length)], single ? [0.3, 0.55, 0.7][n] : 0.46));
        if (part < 4) {
          const drift = part === 2 ? 0.14 : part === 3 ? -0.14 : 0;
          talks.push({ mouth: [x + 0.24, floor - 1.42], middle: [x + 0.62 + drift + (jx - 0.5) * 0.12, floor - 2.22 + (jy - 0.5) * 0.12], by: [x + 0.3, floor - 1.68], rise: 0, topic: ['order', 'quarrel', 'nothing', 'empty'][part], paper: paper(0), colors: colorsFrom(0), roll: shape1, size: talk1 < sleepTalk + 0.3 ? 1 : 0 });
        } else {
          // Finished drawings hang on the wall
          for (const [k, dx, dy, r] of [[0, 0.12, -2.3, -0.08], [1, 0.62, -2.16, 0.06], [2, 1.1, -2.34, 0.1]]) pen.at(x + dx, floor + dy, 0.24, (p) => {
            p.box(pale, -0.84, -0.7, 1.68, 1.4, 0.03, 0.06);
            p.disc(near(look, 5, 0.45), 0, -0.6, 0.07);
            p.at(0, 0.06, 0.72, (small) => PICTURES[['order', 'quarrel', 'nothing'][k]](small, look, [ink, lerpColor(ink, pale, 0.4), ink]), 0, false, 0.05);
          }, r);
        }
        const stride = pick([1, 2, 3, 4, 5, 7, 8], stepRoll);
        const topic = RISING[wrap(place * stride + Math.floor(deckRoll * 11) + Math.floor(firstRising * 11), RISING.length)];
        talks.push({ mouth: [x + 0.12, floor - 0.86], middle: [x - 0.2 + (jy - 0.5) * 0.16, floor - 3.16 + (jx - 0.5) * 0.14], by: [x - 0.2, floor - 1.6], rise: 1, topic, paper: paper(2), colors: colorsFrom(3), roll: shape2, size: talk2 < sleepTalk ? 1 : 0 });
      }
      // High and soft ones first, then those that have just been spoken
      for (const talk of talks.sort((a, b) => b.rise - a.rise)) {
        if (!talk.size) continue;
        const { mouth, middle, by, rise, topic, paper, roll } = talk;
        const small = topic === 'nothing' || topic === 'empty';
        const [rx, ry] = rise ? [0.7 * balloonSize, 0.42 * balloonSize] : [(small ? 0.7 : 0.78) * balloonSize, (small ? 0.44 : 0.55) * balloonSize];
        const points = balloonPoints(rx, ry, rise, roll);
        const body = (c: Ctx) => traceBalloon(c, points.map(([px, py]): Dot => [px + middle[0], py + middle[1]]), rise);
        const root: Dot = [middle[0] + (mouth[0] - middle[0]) * 0.3, middle[1] + ry * 0.75];
        const parts = [body, (c: Ctx) => traceTail(c, root, by, mouth, rise ? 0.12 : 0.13)];
        ctx.save();
        ctx.translate(0.05, 0.07);
        pen.form(withAlpha(ink, 0.3), body, 0);
        ctx.restore();
        melted(pen, paper, line, parts);
        // What rises comes apart into bubbles
        if (rise) for (const [k, r] of [[0, 0.07], [1, 0.045], [2, 0.028]]) pen.ball(paper, middle[0] + rx * (0.86 + k * 0.1), middle[1] - ry * (0.86 + k * 0.17), r, r, 0, 0.022);
        pen.at(middle[0], middle[1], rise ? 0.66 * balloonSize : 0.6 * balloonSize, (p) => PICTURES[topic](p, look, talk.colors), (roll - 0.5) * 0.16, false, 0.04);
      }
    }
    ctx.restore();
  },
};
