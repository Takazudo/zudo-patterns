import { type ParamDef, type PatternGenerator, type PatternOptions, contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'courtSize', label: 'Court Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'water', label: 'Water (trickle to splash)', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'cats', label: 'Cats', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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
const STAND: Pose = { hip: [0, -0.47], neck: [0, -0.79], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.06, 0], [0.06, 0]], face: 0, arms: [1, -1], legs: [0, 0] };
const posed = (change: Partial<Pose>, base: Pose = STAND): Pose => ({ ...base, ...change });
type Mood = 'smile' | 'open' | 'closed' | 'sour' | 'laugh' | 'calm';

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
    if (mood === 'closed' || mood === 'laugh') pen.arc(line, 0.09, x, eyeY + (mood === 'laugh' ? 0.08 : -0.06), 0.14, (mood === 'laugh' ? 1.1 : 0.1) * Math.PI, (mood === 'laugh' ? 1.9 : 0.9) * Math.PI);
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
  if (mood === 'open') pen.disc(line, s, y + 0.02, 0.15, 0.17);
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

// ── Courts are seen from above at a slant: what lies on the ground is flattened, what stands is not. ─────────

const SLANT = 0.62;
const WIDE = 2.6;
const DEEP = 1.62;
const WALL = 0.6;

interface Tiles {
  base: string;
  a: string;
  b: string;
  line: string;
}
interface Colors {
  water: string;
  ripple: string;
  waterDark: string;
  stone: string;
  stoneSide: string;
  dark: string;
  white: string;
  leaf: string;
  leafLight: string;
  orange: string;
  gold: string;
  red: string;
  clay: string;
  wood: string;
  blue: string;
  shade: string;
}
interface Coat {
  base: string;
  mark: string;
  belly: string;
  /** 0 plain, 1 stripes, 2 patches, 3 white paws */
  kind: number;
  eye: string;
}

const starDots = (n: number, r0: number, r1: number, turn = 0, x = 0, y = 0): Dot[] => Array.from({ length: n * 2 }, (_, i) => polar(i % 2 ? r1 : r0, turn + (i / (n * 2)) * TAU, x, y));

/** Floors of invented geometry. x runs from -1.3 to 1.3, y from 0 to 2.62 before flattening. */
const FLOORS: readonly ((p: Pen, t: Tiles) => void)[] = [
  (p, t) => { // Stars and crosses
    const s = 0.435;
    for (let j = 0; j < 7; j++) for (let i = -3; i <= 3; i++) {
      const [x, y] = [i * s, j * s];
      p.poly(t.a, starDots(8, s * 0.5, s * 0.36, Math.PI / 8, x, y), 0.012);
      p.poly(t.b, starDots(4, s * 0.2, s * 0.1, 0, x, y), 0);
      p.disc(t.base, x + s / 2, y + s / 2, s * 0.09);
    }
  },
  (p, t) => { // Hexagons with a flower
    const r = 0.26;
    for (let j = 0; j < 8; j++) for (let i = -4; i <= 4; i++) {
      const [x, y] = [(i + (j % 2) / 2) * r * 1.732, j * r * 1.5];
      p.poly((i + j * 2 + 40) % 3 ? t.a : t.b, Array.from({ length: 6 }, (_, k) => polar(r * 0.82, k * (TAU / 6) + Math.PI / 6, x, y)), 0.012);
      for (let k = 0; k < 6; k++) { const [px, py] = polar(r * 0.42, k * (TAU / 6), x, y); p.disc(t.base, px, py, r * 0.2, r * 0.1, k * (TAU / 6)); }
    }
  },
  (p, t) => { // Everything points at the fountain
    for (let ring = 9; ring >= 1; ring--) {
      const n = 24;
      const [r0, r1] = [ring * 0.21, ring * 0.21 + 0.21];
      for (let k = 0; k < n; k++) { const a = ((k + (ring % 2) / 2) / n) * TAU; const half = TAU / n / 2; p.facet((ring % 3 === 0) ? t.b : t.a, polar(r0, a, 0, 1.36), polar((r0 + r1) / 2, a - half * 0.92, 0, 1.36), polar(r1, a, 0, 1.36), polar((r0 + r1) / 2, a + half * 0.92, 0, 1.36)); }
    }
  },
  (p, t) => { // Braided squares
    const s = 0.37;
    for (let j = 0; j < 8; j++) for (let i = -4; i <= 4; i++) {
      const [x, y] = [i * s, j * s];
      const across = (i + j + 40) % 2 === 0;
      if (across) p.flat(t.a, x - s * 0.56, y - s * 0.26, s * 1.12, s * 0.52, 0.03); else p.flat(t.b, x - s * 0.26, y - s * 0.56, s * 0.52, s * 1.12, 0.03);
      if (across) p.line(t.base, 0.026, [x - s * 0.5, y], [x + s * 0.5, y]); else p.line(t.base, 0.026, [x, y - s * 0.5], [x, y + s * 0.5]);
    }
  },
  (p, t) => { // Zigzag carpets
    for (let j = -1; j < 15; j++) p.line(j % 3 === 0 ? t.b : t.a, j % 3 === 0 ? 0.1 : 0.05, ...Array.from({ length: 15 }, (_, i): Dot => [-1.4 + i * 0.2, j * 0.2 + (i % 2 ? 0.13 : 0)]));
  },
  (p, t) => { // Eight corners and a small square
    const s = 0.52;
    for (let j = 0; j < 6; j++) for (let i = -3; i <= 3; i++) {
      const [x, y] = [i * s, j * s];
      p.poly(t.a, Array.from({ length: 8 }, (_, k) => polar(s * 0.5, k * (TAU / 8) + Math.PI / 8, x, y)), 0.012);
      p.poly(t.base, starDots(6, s * 0.36, s * 0.2, 0, x, y), 0);
      p.disc(t.b, x, y, s * 0.12);
      p.facet(t.b, [x + s / 2, y + s * 0.34], [x + s * 0.66, y + s / 2], [x + s / 2, y + s * 0.66], [x + s * 0.34, y + s / 2]);
    }
  },
];

/** The outline of a basin at an angle, about 1 */
const BASINS: readonly ((a: number) => number)[] = [
  (a) => { const t = ((a / TAU) * 8 + 80) % 1; const w = Math.abs(t - 0.5) * 2; return mix(0.76, 1.02, w); },
  (a) => 0.84 + 0.17 * Math.abs(Math.cos(a * 3)) ** 0.7,
  (a) => { const t = ((a / TAU) * 8 + 80) % 1; return 0.98 / Math.cos((t - 0.5) * (TAU / 8)) * 0.94; },
  (a) => { const t = ((a / TAU) * 12 + 120.5) % 1; const w = Math.abs(t - 0.5) * 2; return mix(0.86, 1.02, w); },
  (a) => 0.8 + 0.22 * Math.abs(Math.cos(a * 2)) ** 0.8,
];

// ── Cats. The place where they sit is the origin, a sitting cat is about 0.75 high. ─────────

function catHead(p: Pen, coat: Coat, x: number, y: number, r: number, mood: 'open' | 'closed' | 'down', turn = 0) {
  p.at(x, y, r, (h) => {
    for (const side of [-1, 1]) { h.poly(coat.base, [[side * 0.92, -0.2], [side * 0.86, -1.24], [side * 0.18, -0.8]]); h.facet(coat.belly, [side * 0.78, -0.52], [side * 0.77, -0.98], [side * 0.44, -0.76]); }
    h.ball(coat.base, 0, 0, 1.04, 0.86);
    if (coat.kind === 1) for (const dx of [-0.26, 0, 0.26]) h.line(coat.mark, 0.13, [dx, -0.76], [dx * 0.8, -0.44]);
    if (coat.kind === 2) h.clip((g) => g.ellipse(0, 0, 1.0, 0.82, 0, 0, TAU), () => h.disc(coat.mark, 0.6, -0.5, 0.62, 0.56));
    if (coat.kind === 3) h.disc(coat.belly, 0, 0.36, 0.5, 0.36);
    for (const side of [-1, 1]) {
      if (mood === 'closed') h.arc(coat.eye, 0.11, side * 0.42, -0.1, 0.2, 0.15, Math.PI - 0.15);
      else { h.disc(coat.eye, side * 0.42, mood === 'down' ? 0.08 : -0.04, 0.17, 0.2); }
      for (const dy of [0.16, 0.34]) h.line(coat.eye, 0.045, [side * 0.62, dy + 0.06], [side * 1.24, dy - 0.02]);
    }
    h.facet(coat.eye, [-0.12, 0.2], [0.12, 0.2], [0, 0.34]);
    for (const side of [-1, 1]) h.arc(coat.eye, 0.07, side * 0.12, 0.36, 0.12, 0.2, Math.PI - 0.2);
  }, turn, false, 0.13);
}
const stripes = (p: Pen, coat: Coat, ends: readonly Dot[]) => { if (coat.kind === 1) for (let i = 0; i + 1 < ends.length; i += 2) p.line(coat.mark, 0.045, ends[i], ends[i + 1]); };
const tail = (p: Pen, coat: Coat, points: readonly Dot[]) => p.limb(coat.base, points, points.map((_, i) => 0.055 - i * 0.004));

type CatPose = (p: Pen, coat: Coat, c: Colors) => void;
const POSES = {
  sleep: (p, coat) => {
    p.ball(coat.base, 0, -0.17, 0.36, 0.2);
    if (coat.kind === 2) p.disc(coat.mark, 0.1, -0.24, 0.16, 0.1);
    stripes(p, coat, [[0.02, -0.36], [0.05, -0.24], [0.14, -0.34], [0.17, -0.22], [0.25, -0.28], [0.27, -0.18]]);
    p.limb(coat.base, [[0.32, -0.12], [0.2, 0.02], [-0.06, 0.03], [-0.18, -0.02]], [0.06, 0.058, 0.05, 0.04]);
    catHead(p, coat, -0.2, -0.15, 0.17, 'closed', 0.25);
  },
  sit: (p, coat) => {
    tail(p, coat, [[0.16, -0.05], [0.36, -0.02], [0.44, -0.16], [0.38, -0.26]]);
    p.blob(coat.base, [[-0.17, -0.02], [-0.18, -0.2], [-0.1, -0.44], [0.08, -0.44], [0.2, -0.2], [0.2, -0.02], [0, 0.02]]);
    p.disc(coat.belly, -0.02, -0.24, 0.075, 0.13);
    stripes(p, coat, [[0.12, -0.34], [0.18, -0.3], [0.14, -0.22], [0.2, -0.18]]);
    for (const x of [-0.07, 0.05]) p.limb(coat.kind === 3 ? coat.belly : coat.base, [[x, -0.22], [x, -0.02]], [0.045, 0.045]);
    catHead(p, coat, -0.01, -0.54, 0.185, 'open');
  },
  drink: (p, coat) => { // On the rim, nose down in the water behind
    tail(p, coat, [[0.02, -0.08], [0.22, -0.02], [0.3, 0.12], [0.22, 0.22]]);
    p.blob(coat.base, [[-0.2, 0], [-0.22, -0.18], [-0.12, -0.38], [0.12, -0.38], [0.22, -0.18], [0.2, 0], [0, 0.04]]);
    stripes(p, coat, [[-0.1, -0.3], [0.1, -0.3], [-0.12, -0.2], [0.12, -0.2], [-0.1, -0.1], [0.1, -0.1]]);
    if (coat.kind === 2) p.disc(coat.mark, 0.07, -0.22, 0.11, 0.13);
    p.at(0, -0.43, 0.15, (h) => { for (const side of [-1, 1]) h.poly(coat.base, [[side * 0.92, 0.1], [side * 0.9, -0.94], [side * 0.18, -0.56]]); h.ball(coat.base, 0, 0, 1.0, 0.76); if (coat.kind === 1) for (const dx of [-0.3, 0, 0.3]) h.line(coat.mark, 0.13, [dx, -0.4], [dx, 0.2]); }, 0, false, 0.13);
  },
  walk: (p, coat) => {
    tail(p, coat, [[0.3, -0.3], [0.44, -0.48], [0.4, -0.66], [0.5, -0.74]]);
    for (const [a, b] of [[-0.2, -0.28], [-0.1, -0.06], [0.16, 0.1], [0.26, 0.3]]) p.limb(coat.kind === 3 ? coat.belly : coat.base, [[a, -0.2], [b, -0.02]], [0.052, 0.036]);
    p.blob(coat.base, [[-0.28, -0.3], [-0.1, -0.39], [0.16, -0.38], [0.32, -0.31], [0.3, -0.18], [0, -0.14], [-0.26, -0.16]]);
    stripes(p, coat, [[-0.06, -0.37], [-0.05, -0.26], [0.06, -0.37], [0.07, -0.26], [0.18, -0.35], [0.18, -0.25]]);
    if (coat.kind === 2) p.disc(coat.mark, 0.12, -0.3, 0.13, 0.08);
    catHead(p, coat, -0.34, -0.4, 0.16, 'open');
  },
  stare: (p, coat, c) => { // There is something orange in there
    tail(p, coat, [[0.24, -0.1], [0.42, -0.14], [0.5, -0.32], [0.62, -0.32]]);
    p.blob(coat.base, [[-0.2, -0.04], [-0.16, -0.24], [0.04, -0.4], [0.24, -0.3], [0.3, -0.06], [0.06, 0.02]]);
    stripes(p, coat, [[0.08, -0.38], [0.08, -0.26], [0.18, -0.32], [0.17, -0.21]]);
    for (const x of [-0.18, -0.06]) p.limb(coat.kind === 3 ? coat.belly : coat.base, [[x + 0.05, -0.16], [x, 0.02]], [0.045, 0.04]);
    catHead(p, coat, -0.2, -0.26, 0.175, 'down', -0.2);
    p.disc(c.dark, 0, 0, 0.001);
  },
  leap: (p, coat, c) => { // Drops are not to be trusted
    p.at(-0.42, -0.86, 1, (q) => { q.form(c.water, (g) => { g.moveTo(0, -0.1); g.quadraticCurveTo(0.08, 0.01, 0, 0.05); g.quadraticCurveTo(-0.08, 0.01, 0, -0.1); }); });
    tail(p, coat, [[0.22, -0.18], [0.42, -0.12], [0.46, 0.04]]);
    p.limb(coat.base, [[0.16, -0.2], [0.26, -0.08], [0.16, 0.0]], [0.075, 0.05, 0.035]);
    p.limb(coat.base, [[0.08, -0.16], [0.1, -0.04], [0.0, 0.01]], [0.075, 0.05, 0.035]);
    p.blob(coat.base, [[-0.2, -0.52], [-0.02, -0.56], [0.2, -0.34], [0.26, -0.14], [0.06, -0.1], [-0.14, -0.3]]);
    stripes(p, coat, [[0.04, -0.5], [-0.02, -0.4], [0.13, -0.4], [0.06, -0.3], [0.2, -0.3], [0.13, -0.2]]);
    for (const [dx, dy] of [[-0.12, 0.03], [0.02, -0.06]]) p.limb(coat.kind === 3 ? coat.belly : coat.base, [[-0.14 + dx * 0.4, -0.48], [-0.32 + dx, -0.7 + dy]], [0.05, 0.036]);
    catHead(p, coat, -0.12, -0.6, 0.17, 'open', -0.25);
  },
  belly: (p, coat) => { // Warm tiles
    tail(p, coat, [[0.36, -0.08], [0.54, -0.04], [0.66, -0.12]]);
    p.ball(coat.base, 0.08, -0.13, 0.33, 0.14);
    p.disc(coat.belly, 0.08, -0.17, 0.23, 0.075);
    for (const [x, t] of [[-0.12, -0.5], [0.02, -0.15], [0.22, 0.2], [0.34, 0.6]]) p.limb(coat.base, [[x, -0.2], [x + t * 0.14, -0.38]], [0.042, 0.036]);
    catHead(p, coat, -0.32, -0.13, 0.165, 'closed', -1.1);
  },
  loaf: (p, coat) => {
    p.blob(coat.base, [[-0.26, 0], [-0.28, -0.2], [-0.12, -0.34], [0.14, -0.35], [0.3, -0.2], [0.29, 0], [0, 0.03]]);
    stripes(p, coat, [[0.08, -0.34], [0.09, -0.22], [0.19, -0.3], [0.19, -0.18]]);
    if (coat.kind === 2) p.disc(coat.mark, 0.14, -0.2, 0.12, 0.1);
    p.limb(coat.base, [[0.28, -0.05], [0.12, 0.02], [-0.06, 0.01]], [0.045, 0.043, 0.036]);
    catHead(p, coat, -0.12, -0.3, 0.18, 'closed');
  },
} satisfies Record<string, CatPose>;

/** An orange tree in a pot */
function tree(p: Pen, c: Colors, x: number, y: number, size: number, band: string) {
  p.at(x, y, size, (q) => {
    q.disc(c.shade, 0.18, 0.02, 0.42, 0.13);
    q.limb(c.wood, [[0, -0.2], [0.01, -0.62]], [0.04, 0.03]);
    q.ball(c.leaf, 0, -0.8, 0.36, 0.33);
    for (let k = 0; k < 9; k++) { const [lx, ly] = polar(0.12 + (k % 3) * 0.08, k * 2.4, 0, -0.82); q.disc(c.leafLight, lx, ly, 0.05, 0.026, k); }
    for (const [ox, oy] of [[-0.18, -0.74], [0.08, -0.92], [0.2, -0.72], [-0.04, -0.62], [-0.14, -0.96]]) q.ball(c.orange, ox, oy, 0.055);
    q.poly(c.clay, [[-0.21, -0.3], [0.21, -0.3], [0.15, 0.02], [-0.15, 0.02]]);
    q.box(c.clay, -0.24, -0.34, 0.48, 0.08, 0.02);
    for (let k = 0; k < 4; k++) q.facet(band, [-0.16 + k * 0.08, -0.08], [-0.08 + k * 0.08, -0.08], [-0.12 + k * 0.08, -0.2]);
  });
}

/** Arches at the back of a court, the foot of the wall is y = 0 */
function arcade(p: Pen, c: Colors, t: Tiles) {
  p.box(t.base, -WIDE / 2, -WALL, WIDE, WALL, 0);
  p.flat(t.b, -WIDE / 2, -WALL, WIDE, 0.14);
  for (let k = 0; k < 20; k++) p.facet(k % 2 ? t.base : t.a, [-1.3 + k * 0.13, -WALL + 0.13], [-1.17 + k * 0.13, -WALL + 0.13], [-1.235 + k * 0.13, -WALL + 0.01]);
  p.line(c.dark, 0.018, [-WIDE / 2, -WALL + 0.14], [WIDE / 2, -WALL + 0.14]);
  for (let k = -3; k <= 3; k++) {
    const [x, w, top] = k ? [k * 0.36, 0.13, -0.4] : [0, 0.16, -0.43];
    const arch = (g: Ctx) => { g.moveTo(x - w, 0); g.lineTo(x - w, -0.22); g.bezierCurveTo(x - w, -0.34, x - w * 0.4, -0.38, x, top); g.bezierCurveTo(x + w * 0.4, -0.38, x + w, -0.34, x + w, -0.22); g.lineTo(x + w, 0); g.closePath(); };
    p.form(k ? lerpColor(t.a, c.dark, 0.55) : c.dark, arch, 0.05, t.a);
    if (k) p.clip(arch, () => { p.flat(lerpColor(t.b, c.dark, 0.3), x - w, -0.12, w * 2, 0.12); });
  }
}

export const courtyardFountainCats: PatternGenerator = {
  name: 'courtyard-fountain-cats',
  displayName: 'Courtyard Fountain Cats',
  description:
    'Tiled courtyards with star-shaped fountains, and each one belongs to the cats: they drink, balance on the rim, sleep on warm tiles, stare at a goldfish and chase a drop, while a gardener waters the orange trees and pretends to be in charge.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const flow = getParam(options, paramDefs, 'water');
    const cats = getParam(options, paramDefs, 'cats');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.248, 76) * getParam(options, paramDefs, 'courtSize');
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const courtAt = forkPlaces(rand);
    const catAt = forkPlaces(rand);
    const wardrobe = forkRand(rand);

    const c: Colors = {
      water: near(look, 200, night ? 0.5 : 0.64),
      ripple: near(look, 200, 0.92),
      waterDark: near(look, 214, night ? 0.34 : 0.44),
      stone: single ? lerpColor(ink, pale, night ? 0.72 : 0.98) : lerpColor(pale, near(look, 40, 0.86), night ? 0.5 : 0.22),
      stoneSide: single ? lerpColor(ink, pale, night ? 0.44 : 0.6) : lerpColor(near(look, 30, 0.62), pale, 0.2),
      dark: lerpColor(ink, pale, 0.04),
      white: pale,
      leaf: near(look, 145, night ? 0.36 : 0.38),
      leafLight: near(look, 110, 0.56),
      orange: near(look, 26, 0.66),
      gold: near(look, 42, 0.78),
      red: near(look, 6, 0.48),
      clay: single ? toned(look, look.brights[0], 0.46) : lerpColor(near(look, 14, 0.5), near(look, 40, 0.5), 0.25),
      wood: single ? toned(look, look.brights[0], 0.3) : lerpColor(near(look, 24, 0.4), ink, 0.15),
      blue: near(look, 214, 0.32),
      shade: withAlpha(ink, night ? 0.32 : 0.2),
    };
    const tint = (hue: number, level: number, by: number) => lerpColor(near(look, hue, level), night ? ink : pale, by);
    const sets: readonly Tiles[] = single
      ? (night ? [[0.16, 0.3, 0.42], [0.26, 0.12, 0.38]] : [[0.94, 0.72, 0.5], [0.8, 0.96, 0.6]]).map(([base, a, b]) => ({ base: lerpColor(ink, pale, base), a: lerpColor(ink, pale, a), b: lerpColor(ink, pale, b), line: ink }))
      : (night
        ? [[214, 0.3, 200, 0.4, 40, 0.5], [285, 0.28, 330, 0.36, 200, 0.44], [165, 0.28, 140, 0.38, 40, 0.5], [6, 0.26, 24, 0.4, 200, 0.4]]
        : [[46, 0.94, 205, 0.68, 214, 0.44], [40, 0.92, 14, 0.64, 46, 0.78], [60, 0.94, 150, 0.56, 14, 0.6], [30, 0.94, 285, 0.52, 42, 0.76]]
      ).map(([h0, l0, h1, l1, h2, l2]) => ({ base: night ? tint(h0, l0, 0.3) : lerpColor(near(look, h0, l0), pale, 0.55), a: tint(h1, l1, night ? 0.3 : 0.34), b: tint(h2, l2, night ? 0.3 : 0.22), line: ink }));
    const coats: readonly Coat[] = [
      { base: single ? lerpColor(ink, pale, 0.3) : near(look, 26, 0.6), mark: single ? ink : near(look, 14, 0.42), belly: pale, kind: 1, eye: ink },
      { base: lerpColor(ink, pale, 0.1), mark: ink, belly: single ? lerpColor(ink, pale, 0.4) : near(look, 350, 0.6), kind: 0, eye: single ? pale : near(look, 50, 0.86) },
      { base: pale, mark: single ? lerpColor(ink, pale, 0.4) : near(look, 26, 0.6), belly: single ? lerpColor(ink, pale, 0.7) : near(look, 350, 0.78), kind: 2, eye: ink },
      { base: single ? lerpColor(ink, pale, 0.5) : lerpColor(near(look, 214, 0.5), ink, 0.24), mark: ink, belly: pale, kind: 3, eye: single ? ink : near(look, 50, 0.88) },
      { base: single ? lerpColor(ink, pale, 0.76) : lerpColor(near(look, 40, 0.72), pale, 0.25), mark: single ? lerpColor(ink, pale, 0.24) : c.wood, belly: pale, kind: 1, eye: ink },
    ];
    const gardeners = Array.from({ length: 3 }, (): Wear => {
      const wear = wearOf(look, wardrobe, sets[0].base, single ? [ink, lerpColor(ink, pale, 0.5)] : [c.blue, c.red, c.leaf]);
      return { ...wear, child: false, cut: 'coat', beard: 1, wide: 1.15 };
    });

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const pen = new Pen(ctx, look, unit, 0.018);
    const ROW = DEEP + WALL;

    const basin = (p: Pen, shape: (a: number) => number, r: number, y: number, color: string, rim = 0) => p.form(color, (g) => { for (let i = 0; i < 96; i++) { const a = (i / 96) * TAU; const d = shape(a) * r; g.lineTo(Math.cos(a) * d, y + Math.sin(a) * d * SLANT); } g.closePath(); }, rim);

    const court = (p: Pen, row: number, k: number) => {
      const own = rolls(courtAt(row, k), 10);
      const id = wrap(k * 2 + row * 3 + Math.floor(first * 12), 60);
      const t = sets[id % sets.length];
      p.flat(t.base, -WIDE / 2, 0, WIDE, DEEP);
      p.clip((g) => g.rect(-WIDE / 2, 0, WIDE, DEEP), () => {
        ctx.save();
        ctx.scale(1, SLANT);
        FLOORS[id % FLOORS.length](new Pen(ctx, look, unit, 0.012), t);
        ctx.restore();
        p.poly(c.shade, [[-WIDE / 2, 0], [WIDE / 2, 0], [WIDE / 2, 0.16], [-0.86, 0.16], [-0.98, DEEP], [-WIDE / 2, DEEP]], 0);
      });
      arcade(p, c, t);
      // Channels from court to court
      const FY = 0.9;
      for (const [color, more] of [[c.stone, 0.045], [c.water, 0]] as const) { p.flat(color, -WIDE / 2 - 0.02, FY - 0.065 - more * 0.7, WIDE + 0.04, 0.13 + more * 1.4); p.flat(color, -0.1 - more, 0, 0.2 + more * 2, FY); }
      for (let i = 0; i < 9; i++) if (Math.abs(i - 4) > 1) p.curve(c.ripple, 0.014, [[-1.28 + i * 0.3, FY], [-1.22 + i * 0.3, FY - 0.02], [-1.15 + i * 0.3, FY + 0.015]]);
      for (let i = 0; i < 3; i++) p.curve(c.ripple, 0.014, [[-0.04, 0.06 + i * 0.12], [0.0, 0.1 + i * 0.12], [0.03, 0.05 + i * 0.12]]);
      // The basin
      const shape = BASINS[(id + Math.floor(id / 5)) % BASINS.length];
      const R = 0.68;
      p.disc(c.shade, 0.1, FY + 0.14, R * 1.06, R * SLANT * 1.04);
      basin(p, shape, R, FY + 0.12, c.stoneSide, 0.02);
      basin(p, shape, R, FY + 0.06, c.stoneSide, 0);
      basin(p, shape, R, FY, c.stone, 0.02);
      basin(p, shape, R * 0.9, FY, t.b, 0);
      basin(p, shape, R * 0.84, FY + 0.012, c.waterDark, 0.016);
      basin(p, shape, R * 0.8, FY + 0.036, c.water, 0);
      const rings = 1 + Math.round(flow * 3);
      for (let i = 0; i < rings; i++) p.stroke(c.ripple, 0.016, (g) => g.ellipse(0, FY + 0.02, R * (0.24 + i * 0.15), R * (0.24 + i * 0.15) * SLANT, 0, 0.2 + i, 5.6 + i));
      // Somebody lives here
      for (const [a, turn] of [[2.5 + own[0], 0.3], [0.4 + own[1], 2.8]]) { const [fx, fy] = polar(R * 0.56, a, 0, 0); p.at(fx, FY + 0.03 + fy * SLANT, 0.13, (f) => { f.facet(c.orange, [0.4, 0], [0.95, -0.36], [0.95, 0.36]); f.ball(c.orange, 0, 0, 0.6, 0.32, 0, 0.09); f.disc(c.dark, -0.32, -0.06, 0.08); }, turn); }
      p.ball(c.stone, 0, FY - 0.02, 0.09, 0.05);
      p.box(c.stone, -0.045, FY - 0.3, 0.09, 0.3, 0.02);
      const jet = 0.14 + flow * 0.42;
      for (const side of [-1, 1]) for (const wide of [0.12, 0.24]) if (wide < 0.2 || flow > 0.35) p.curve(c.ripple, 0.024, [[0, FY - 0.34], [side * wide * 0.5, FY - 0.34 - jet * (1.1 - wide)], [side * wide, FY - 0.36], [side * wide * 1.24, FY - 0.04]]);
      p.form(c.stone, (g) => { g.moveTo(-0.17, FY - 0.36); g.lineTo(0.17, FY - 0.36); g.quadraticCurveTo(0.1, FY - 0.26, 0, FY - 0.26); g.quadraticCurveTo(-0.1, FY - 0.26, -0.17, FY - 0.36); });
      for (let i = 0; i < Math.round(flow * 7); i++) p.disc(c.ripple, -0.24 + i * 0.08, FY - 0.44 - ((i * 0.37) % 1) * jet, 0.016, 0.022);

      // Trees and a person who works here
      const trees: Dot[] = own[2] < 0.5 ? [[-1.04, 0.34], [1.04, 1.5]] : [[1.04, 0.34], [-1.04, 1.5]];
      const works = wrap(id, 3) === 0;
      const actors: { y: number; draw: () => void }[] = trees.map(([x, y]) => ({ y, draw: () => tree(p, c, x, y, 0.82, t.b) }));
      if (works) { const side = trees[0][0] < 0 ? -1 : 1; actors.push({ y: 0.46, draw: () => p.at(side * 0.56, 0.46, 0.8, (q) => {
        q.disc(c.shade, 0.1, 0.0, 0.24, 0.07);
        const arms: readonly [Dot, Dot] = side < 0 ? [[-0.24, -0.56], [-0.12, -0.5]] : [[0.12, -0.5], [0.24, -0.56]];
        drawPerson(q, gardeners[id % 3], posed({ face: side * 0.75, hands: arms, feet: [[-0.06, 0], [0.07, 0]] }), { mood: 'calm', hat: (h) => { h.ball(c.gold, 0, -0.6, 1.7, 0.3); h.form(c.gold, (g) => { g.moveTo(-0.85, -0.62); g.quadraticCurveTo(0, -2.0, 0.85, -0.62); g.closePath(); }); h.line(c.red, 0.16, [-0.8, -0.72], [0.8, -0.72]); } });
        q.at(side * 0.27, -0.46, 1, (w) => { w.poly(c.blue, [[-0.07, -0.07], [0.07, -0.07], [0.08, 0.09], [-0.08, 0.09]]); w.line(c.blue, 0.03, [side * 0.06, 0.04], [side * 0.2, -0.08]); w.arc(c.blue, 0.02, 0, -0.07, 0.06, Math.PI, TAU); for (let i = 0; i < 4; i++) w.disc(c.water, side * (0.22 + i * 0.025), -0.05 + i * 0.05, 0.014, 0.02); });
      }) }); }

      // The owners
      const front = trees[1][0] > 0 ? -1 : 1;
      const places: readonly (readonly [number, number, keyof typeof POSES, number])[] = [
        [0.16, FY + R * SLANT * 0.84, own[3] < 0.5 ? 'drink' : 'loaf', 1],
        [front * 0.92, 1.46, pick(['belly', 'sleep', 'leap'] as const, own[4]), 1],
        [-0.56, FY + 0.1, own[5] < 0.55 ? 'stare' : 'sit', -1],
        [front * -0.62, 1.5, pick(['sleep', 'sit', 'walk'] as const, own[6]), 0],
        [0.56, FY - 0.06, own[7] < 0.6 ? 'walk' : 'drink', 0],
        [works ? 0 : (trees[0][0] < 0 ? 0.7 : -0.7), works ? 3 : 0.42, own[8] < 0.5 ? 'loaf' : 'sit', 0],
      ];
      places.forEach(([x, y, pose, way], i) => {
        const roll = rolls(catAt(row * 8 + i, k), 3);
        if (y > 2 || roll[0] > cats * 0.98 - (i > 4 ? 0.3 : 0)) return;
        const coat = coats[wrap(id * 2 + i * 3, coats.length)];
        const onRim = i === 0 || i === 2 || i === 4;
        actors.push({ y: onRim ? y + 0.12 : y, draw: () => p.at(x, y, 0.62, (q) => { if (!onRim) q.disc(c.shade, 0.08, 0.01, 0.42, 0.09); POSES[pose](q, coat, c); }, 0, way ? (way < 0 ? true : roll[1] < 0.5) : roll[1] < 0.5) });
      });
      actors.sort((a, b) => a.y - b.y);
      for (const { draw } of actors) draw();
      // A low wall on the side, with room for the water
      for (const [y0, y1] of [[0.02, FY - 0.14], [FY + 0.16, DEEP]]) { p.box(c.stoneSide, WIDE / 2 - 0.07, y0, 0.14, y1 - y0, 0.02); p.box(c.stone, WIDE / 2 - 0.07, y0 - 0.12, 0.14, y1 - y0, 0.02); for (let y = y0 - 0.04; y < y1 - 0.18; y += 0.12) p.disc(t.b, WIDE / 2, y, 0.03, 0.022); }
    };
    for (let row = Math.floor(-halfY / ROW) - 2; ; row++) {
      const top = (row + slideY * 0.5) * ROW;
      if (top - WALL - 0.3 > halfY) break;
      if (top + DEEP + 0.1 < -halfY) continue;
      const shift = slideX + (wrap(row, 2) ? 0.5 : 0);
      const reach = Math.ceil(halfX / WIDE) + 2;
      for (let k = -reach; k <= reach; k++) { const x = (k + shift) * WIDE; if (Math.abs(x) < halfX + WIDE * 0.5 + 0.3) pen.at(x, top, 1, (p) => court(p, row, k)); }
      // One cat walks along the roof
      for (let k = -reach; k <= reach; k++) {
        const own = rolls(catAt(row * 8 + 7, k), 4);
        const x = (k + shift + (own[1] - 0.5) * 0.6) * WIDE;
        if (own[0] < cats * 0.6 && Math.abs(x) < halfX + 0.5) pen.at(x, top - WALL + 0.02, 0.58, (p) => (own[2] < 0.6 ? POSES.walk : POSES.sleep)(p, coats[wrap(k + row * 2, coats.length)]), 0, own[3] < 0.5);
      }
    }
    ctx.restore();
  },
};
