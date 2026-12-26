import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pegSize', label: 'Peg Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tricks', label: 'Tricks', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'laundry', label: 'Laundry', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

/** Deals a list out over rows and columns in a random order, so that nothing stands near its double */
function dealer<T>(list: readonly T[], rand: Rand, perRow: number): (row: number, col: number) => T {
  const order = list.map((item) => ({ item, key: rand() })).sort((a, b) => a.key - b.key);
  return (row, col) => order[wrap(col + row * perRow, order.length)].item;
}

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
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37', '#b5754d'] : tones([0.98, 0.72, 0.6, 0.86, 0.66, 0.8]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02, 0.38, 0.2]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Brightness of a colour between ink (0) and pale (1) */
const levelOf = ({ ink, pale }: Look, color: string) => Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / Math.max(0.05, Math.log(lightness(pale) / lightness(ink)))));

/** Any colour with a brightness between ink (0) and pale (1) */
function toned(look: Look, color: string, level: number): string {
  const { ink, pale } = look;
  if (lightness(pale) / lightness(ink) < 1.05) return color;
  const now = levelOf(look, color);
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
  /** A line with a dark rim on both sides, such as a stick or a rope */
  rod(color: string, width: number, points: readonly Dot[], rim = this.rim) {
    this.curve(deep(this.look, color, 0.72), Math.max(width, 0.7 / this.pixel) + Math.max(rim, 1.2 / this.pixel), points);
    this.curve(color, width, points);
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

// ── People, one unit tall, standing on y = 0 ─────────

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

// ── The troupe: a peg is one unit tall and stands on y = 0 ─────────

type PegMood = 'smile' | 'laugh' | 'open' | 'effort' | 'sleep';

interface PegWear {
  wood: string;
  paint: string;
  trim: string;
  steel: string;
  hat: 'none' | 'plume' | 'cone' | 'topper' | 'bow' | 'cap';
  /** Plain, striped or dotted tights */
  tights: number;
  moustache: boolean;
  /** Plastic pegs shine; a broken one has a string in place of the spring */
  make: 'wood' | 'plastic' | 'broken';
  knot: number;
}

interface PegPose {
  /** How far each leg is spread, 0 is closed */
  legs?: readonly [number, number];
  /** Pegs without a place for a hand keep their arms to themselves */
  hands?: readonly [Dot | null, Dot | null];
  bend?: readonly [number, number];
  look?: number;
  mood?: PegMood;
}

function pegFace(pen: Pen, wood: string, mood: PegMood, look: number) {
  const feature = distinct(wood, [pen.look.ink, pen.look.pale], 110);
  const cheek = lerpColor(wood, pen.look.single ? pen.look.ink : near(pen.look, 6, 0.5), 0.42);
  pen.at(look * 0.03, -0.77, 0.1, (p) => {
    for (const s of [-1, 1]) {
      p.disc(cheek, s * 1.12, 0.62, 0.32, 0.22);
      if (mood === 'laugh' || mood === 'sleep') p.arc(feature, 0.2, s * 0.72, mood === 'sleep' ? -0.06 : 0.12, 0.27, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
      else if (mood === 'effort') p.line(feature, 0.2, [s * 1.0, -0.2], [s * 0.52, 0.04], [s * 1.0, 0.2]);
      else p.disc(feature, s * 0.72, 0, 0.2, 0.29);
    }
    if (mood === 'open') p.disc(feature, 0, 0.86, 0.24, 0.3);
    else if (mood === 'laugh') p.form(feature, (c) => {
      c.moveTo(-0.52, 0.55);
      c.quadraticCurveTo(0, 0.68, 0.52, 0.55);
      c.quadraticCurveTo(0, 1.6, -0.52, 0.55);
    }, 0);
    else if (mood === 'smile') p.arc(feature, 0.19, 0, 0.42, 0.46, 0.18 * Math.PI, 0.82 * Math.PI);
    else p.line(feature, 0.18, [-0.2, 0.84], [0.2, 0.84]);
  });
}

function pegHat(pen: Pen, { hat, paint, trim }: PegWear) {
  const { look } = pen;
  if (hat === 'plume') {
    pen.limb(trim, [[0, -1.0], [0.03, -1.16], [0.14, -1.24]], [0.02, 0.05, 0.012]);
    pen.box(paint, -0.17, -1.0, 0.34, 0.055, 0.015);
  } else if (hat === 'cone') {
    const cone = (c: Ctx) => [[-0.13, -0.98], [0.02, -1.32], [0.14, -0.98]].forEach(([x, y]) => c.lineTo(x, y));
    pen.form(paint, (c) => {
      cone(c);
      c.closePath();
    });
    pen.clip(cone, () => { for (const y of [-1.24, -1.14, -1.04]) pen.line(trim, 0.035, [-0.2, y + 0.03], [0.2, y - 0.03]); });
    pen.ball(trim, 0.02, -1.33, 0.04);
  } else if (hat === 'topper') {
    pen.box(deep(look, paint, 0.55), -0.11, -1.22, 0.22, 0.24, 0.015);
    pen.flat(trim, -0.105, -1.05, 0.21, 0.04);
    pen.box(deep(look, paint, 0.55), -0.2, -1.02, 0.4, 0.04, 0.02);
  } else if (hat === 'bow') {
    for (const s of [-1, 1]) pen.poly(paint, [[0, -1.03], [s * 0.15, -1.12], [s * 0.15, -0.95]]);
    pen.ball(trim, 0, -1.03, 0.032);
  } else if (hat === 'cap') {
    pen.form(paint, (c) => {
      c.moveTo(-0.18, -0.94);
      c.bezierCurveTo(-0.2, -1.18, 0.2, -1.18, 0.18, -0.96);
      c.closePath();
    });
    pen.limb(deep(look, paint, 0.25), [[0.04, -0.94], [0.32, -0.93]], [0.022, 0.016]);
  }
}

function drawPeg(pen: Pen, wear: PegWear, pose: PegPose = {}) {
  const { look } = pen;
  const { wood, paint, trim, steel, make } = wear;
  const { legs = [0.05, 0.05], hands, look: gaze = 0, mood = 'smile' } = pose;
  const plastic = make === 'plastic';
  const body = plastic ? paint : wood;
  const grain = deep(look, wood, 0.26);
  const fine = pen.pixel > 44;
  // The handles touch when the legs are open, as on any peg
  const gap = 0.075 * Math.max(0, 1 - (legs[0] + legs[1]) / 0.7);
  for (const i of [0, 1] as const) {
    const s = i ? 1 : -1;
    const lean = make === 'broken' ? 0.07 + legs[i] : legs[i];
    pen.at(s * 0.078, -0.46, 1, (leg) => {
      const shape = (c: Ctx) => {
        c.moveTo(-0.076, -0.04);
        c.lineTo(0.086, -0.04);
        c.lineTo(0.084, 0.14);
        c.quadraticCurveTo(0.076, 0.34, 0.04, 0.455);
        c.lineTo(-0.034, 0.46);
        c.lineTo(-0.072, 0.41);
        c.arc(-0.076, 0.3, 0.042, Math.PI / 2, -Math.PI / 2, true);
        c.closePath();
      };
      leg.form(body, shape);
      leg.clip(shape, () => {
        if (plastic) {
          leg.line(light(look, body, 0.7), 0.022, [0.05, 0], [0.042, 0.26]);
          return;
        }
        if (wear.tights === 1) for (const y of [0.05, 0.14, 0.23]) leg.flat(paint, -0.1, y, 0.22, 0.045);
        else if (fine) for (const x of [-0.02, 0.035]) leg.curve(grain, 0.009, [[x, 0], [x + 0.012, 0.14], [x - 0.004, 0.33]]);
        leg.flat(paint, -0.1, 0.37, 0.22, 0.12);
        leg.flat(trim, -0.1, 0.345, 0.22, 0.03);
      });
    }, -s * lean, s < 0);
  }
  if (make === 'broken') pen.flat(deep(look, body, 0.24), -0.07, -0.93, 0.14, 0.5);
  for (const s of [-1, 1]) pen.at(0, make === 'broken' ? s * 0.02 : 0, 1, (half) => {
    const shape = (c: Ctx) => {
      c.moveTo(0, -0.42);
      c.lineTo(0, -0.86);
      c.lineTo(gap, -0.98);
      c.quadraticCurveTo(gap + 0.01, -1, gap + 0.03, -1);
      c.lineTo(0.14, -1);
      c.quadraticCurveTo(0.17, -1, 0.17, -0.965);
      c.lineTo(0.172, -0.56);
      c.lineTo(0.155, -0.42);
      c.closePath();
    };
    half.form(body, shape);
    half.clip(shape, () => {
      if (plastic) {
        half.line(light(look, body, 0.75), 0.026, [0.135, -0.94], [0.137, -0.6]);
        return;
      }
      if (fine) {
        half.curve(grain, 0.009, [[0.145, -1], [0.135, -0.84], [0.15, -0.62]]);
        if (wear.knot === s) half.arc(grain, 0.009, 0.1, -0.93, 0.02, 0, TAU);
      }
      // The costume
      half.flat(paint, -0.02, -0.6, 0.24, 0.2);
      half.flat(trim, -0.02, -0.612, 0.24, 0.026);
      if (wear.tights === 2) for (const x of [0.04, 0.12]) half.disc(trim, x, -0.53, 0.016);
    });
  }, make === 'broken' ? s * 0.07 : 0, s < 0);
  if (make !== 'broken') pen.line(deep(look, body, 0.45), 0.01, [0, -0.86], [0, -0.42]);
  pegFace(pen, body, mood, gaze);
  if (wear.moustache) for (const s of [-1, 1]) pen.limb(distinct(body, [look.pale, look.ink], 90), [[gaze * 0.03 + s * 0.01, -0.706], [gaze * 0.03 + s * 0.06, -0.7], [gaze * 0.03 + s * 0.115, -0.735]], [0.02, 0.018, 0.004], 0.008);
  if (make === 'broken') for (const [y, d] of [[-0.5, 0.02], [-0.46, -0.02], [-0.43, 0.015]]) pen.rod(trim, 0.022, [[-0.19, y - d], [0, y + 0.012], [0.19, y + d]]);
  else {
    // The spring: a coil with a wire around each half
    for (const s of [-1, 1]) pen.rod(steel, 0.02, [[s * 0.178, -0.44], [s * 0.172, -0.5], [0, -0.455]]);
    pen.ball(steel, 0, -0.455, 0.05);
    pen.arc(deep(look, steel, 0.6), 0.014, 0, -0.455, 0.024, 0, TAU);
  }
  pegHat(pen, wear);
  hands?.forEach((hand, i) => {
    if (!hand) return;
    const s = i ? 1 : -1;
    const start: Dot = [s * 0.165, -0.62];
    const joint = elbow(start, hand, 0.2, 0.2, pose.bend?.[i] ?? s);
    pen.limb(plastic ? body : light(look, wood, 0.12), [start, joint, hand], [0.022, 0.02, 0.018]);
    pen.ball(look.pale, hand[0], hand[1], 0.042);
  });
}

// ── Props ─────────

function buttonOf(pen: Pen, color: string, x: number, y: number, r: number, turn = 0.4) {
  const { look } = pen;
  pen.ball(color, x, y, r);
  pen.arc(deep(look, color, 0.3), r * 0.16, x, y, r * 0.72, 0, TAU);
  for (let i = 0; i < 4; i++) pen.disc(deep(look, color, 0.75), ...polar(r * 0.3, turn + (i / 4) * TAU, x, y), r * 0.12);
}

/** A reel of thread that stands */
function reel(pen: Pen, wood: string, thread: string, x: number, y: number, w: number, h: number) {
  pen.box(thread, x - w * 0.38, y - h, w * 0.76, h, 0.01);
  for (let i = 1; i < 5; i++) pen.line(deep(pen.look, thread, 0.3), 0.01, [x - w * 0.36, y - (h * i) / 5], [x + w * 0.36, y - (h * i) / 5 - 0.012]);
  for (const up of [0.18, 1]) pen.box(wood, x - w / 2, y - h * up, w, h * 0.18, 0.012);
}

/** A sock that hangs by its cuff at (0, 0), one unit long; the toes point to the right */
function sock(pen: Pen, base: string, stripe: string, tip: string) {
  const shape: Dot[] = [[-0.17, 0], [0.17, 0], [0.18, 0.3], [0.2, 0.52], [0.42, 0.68], [0.6, 0.82], [0.56, 0.98], [0.36, 1], [0.06, 0.92], [-0.16, 0.76], [-0.18, 0.4]];
  const trace = (c: Ctx) => traceSmooth(c, shape);
  pen.form(base, trace);
  pen.clip(trace, () => {
    for (let i = 0; i < 6; i++) pen.line(stripe, 0.062, [-0.3, 0.17 + i * 0.13], [0.34, 0.13 + i * 0.13 + Math.max(0, i - 3) * 0.03]);
    pen.ball(tip, 0.6, 0.94, 0.19, 0.2);
    pen.ball(tip, -0.14, 0.84, 0.16, 0.15);
    pen.flat(tip, -0.3, -0.05, 0.6, 0.14);
    pen.curve(withAlpha(pen.look.ink, 0.2), 0.05, [[-0.13, 0], [-0.12, 0.4], [-0.06, 0.7]]);
  });
}

function parasol(pen: Pen, a: string, b: string, stick: string) {
  pen.rod(stick, 0.024, [[0, 0.06], [0, -0.42]]);
  const R = 0.46;
  const scallop = (c: Ctx) => {
    c.moveTo(-R, -0.36);
    c.bezierCurveTo(-R, -0.86, R, -0.86, R, -0.36);
    for (let i = 4; i > 0; i--) c.quadraticCurveTo(-R + (i - 0.5) * R * 0.5, -0.46, -R + (i - 1) * R * 0.5, -0.36);
  };
  pen.form(a, (c) => {
    scallop(c);
    c.closePath();
  });
  pen.clip(scallop, () => {
    for (const i of [0, 2]) pen.form(b, (c) => {
      c.moveTo(0, -0.78);
      c.quadraticCurveTo(-R + i * R * 0.5, -0.66, -R + i * R * 0.5, -0.3);
      c.lineTo(-R + (i + 1) * R * 0.5, -0.3);
      c.quadraticCurveTo(-R + (i + 1) * R * 0.5, -0.66, 0, -0.78);
    }, 0);
  });
  pen.ball(stick, 0, -0.75, 0.025);
}

function swallow(pen: Pen, color: string, belly: string) {
  pen.poly(color, [[-0.3, 0], [-0.72, -0.14], [-0.5, 0.02], [-0.72, 0.14], [-0.28, 0.08]]);
  pen.blob(belly, [[-0.34, 0.02], [0, -0.12], [0.34, -0.1], [0.46, 0], [0.3, 0.12], [0, 0.14]]);
  pen.blob(color, [[-0.34, 0], [0, -0.16], [0.3, -0.16], [0.46, -0.04], [0.2, 0.0], [-0.1, 0.06]]);
  pen.form(color, (c) => {
    c.moveTo(0.16, -0.1);
    c.quadraticCurveTo(0.06, -0.52, -0.42, -0.66);
    c.quadraticCurveTo(-0.24, -0.34, -0.1, -0.02);
    c.closePath();
  });
  pen.poly(near(pen.look, 44, 0.7), [[0.45, -0.05], [0.58, 0], [0.44, 0.03]]);
  pen.disc(pen.look.pale, 0.32, -0.06, 0.03);
}

const sparkle = (pen: Pen, color: string, x: number, y: number, r: number) => pen.facet(color, ...Array.from({ length: 8 }, (_, i) => polar(i % 2 ? r * 0.3 : r, (i / 8) * TAU, x, y)));

// ── The programme. The line is y = 0 and a peg is one unit tall ─────────

interface Ring {
  pen: Pen;
  look: Look;
  paints: readonly string[];
  wood: string;
  steel: string;
  gold: string;
  rope: string;
  who: (n: number, more?: Partial<PegWear>) => PegWear;
}
type Trick = (ring: Ring, k: number) => void;

const put = (pen: Pen, x: number, y: number, wear: PegWear, pose: PegPose = {}, turn = 0, size = 1, mirror = false) => pen.at(x, y, size, (p) => drawPeg(p, wear, pose), turn, mirror, pen.rim / size);
const paintOf = ({ paints }: Ring, k: number) => paints[wrap(k, paints.length)];
const [ON, HEAD] = [0.1, -0.88];

const TALL_ACTS: readonly Trick[] = [
  ({ pen, who }) => { // Pyramid
    put(pen, -0.25, ON, who(0), { hands: [[-0.42, -0.4], null], look: 1 });
    put(pen, 0.25, ON, who(1), { hands: [null, [0.42, -0.4]], look: -1, mood: 'effort' });
    put(pen, 0, HEAD + 0.02, who(2), { legs: [0.4, 0.4], hands: [[-0.42, -0.98], [0.42, -0.98]], mood: 'laugh' });
  },
  ({ pen, who }) => { // On its head, on a head
    put(pen, 0, ON, who(0), { legs: [0.24, 0.24], hands: [[-0.24, -0.98], [0.24, -0.98]], mood: 'effort' });
    put(pen, 0, -1.88, who(1, { hat: 'none' }), { legs: [0.95, 0.4], hands: [[-0.3, -0.92], [0.3, -0.92]], mood: 'laugh' }, Math.PI);
  },
  (ring, k) => { // With a parasol over the abyss
    const { pen, look, who } = ring;
    pen.at(0.37, -0.88, 0.92, (p) => parasol(p, look.pale, paintOf(ring, k), ring.wood), 0.14, false, pen.rim / 0.92);
    put(pen, 0, ON - 0.02, who(0, { hat: 'bow' }), { legs: [0.42, 0.3], hands: [[-0.45, -0.72], [0.36, -0.86]], mood: 'smile', look: 1 }, 0.07);
  },
  (ring, k) => { // Splits
    const { pen, who } = ring;
    put(pen, -0.47, ON, who(0), { look: 1, hands: [[-0.62, -0.4], null] });
    put(pen, 0.47, ON, who(1), { look: -1, hands: [null, [0.62, -0.4]] });
    for (const s of [-1, 1]) pen.curve(paintOf(ring, k + s), 0.035, [[s * 0.3, -1.52], [s * 0.5, -1.62], [s * 0.6, -1.44], [s * 0.78, -1.5]]);
    put(pen, 0, -0.52, who(2, { hat: 'plume' }), { legs: [1.36, 1.36], hands: [[-0.3, -1], [0.3, -1]], mood: 'laugh' });
  },
  (ring, k) => { // The sock as a cannon
    const { pen, look, who } = ring;
    for (const [x, y, r] of [[0.36, -0.88, 0.13], [0.5, -0.98, 0.11], [0.3, -1.04, 0.1]]) pen.ball(look.pale, x, y, r);
    put(pen, 0.52, -1.16, who(0, { hat: 'cap' }), { legs: [0.1, 0.1], hands: [[-0.2, -1.02], [0.2, -1.02]], mood: 'laugh' }, 0.62, 0.92);
    pen.at(0.3, -0.76, 0.98, (p) => sock(p, look.pale, paintOf(ring, k), paintOf(ring, k + 1)), 0.75, true);
    reel(pen, ring.wood, paintOf(ring, k + 2), -0.06, ON - 0.04, 0.34, 0.26);
    put(pen, -0.62, ON, who(1), { hands: [[-0.72, -0.86], [-0.42 + 0.76, -0.62]], look: 1, mood: 'open' }, 0, 0.86);
  },
  (ring, k) => { // The strongest peg on the line
    const { pen, who } = ring;
    put(pen, 0, ON, who(0, { moustache: true, hat: 'none', tights: 1 }), { legs: [0.34, 0.34], hands: [[-0.3, -1.12], [0.3, -1.12]], bend: [1, -1], mood: 'effort' });
    pen.rod(ring.steel, 0.034, [[-0.56, -1.04], [0.56, -1.04]]);
    for (const s of [-1, 1]) pen.at(s * 0.56, -1.04, 1, (p) => reel(p, ring.wood, paintOf(ring, k + s), 0, 0.17, 0.46, 0.34), Math.PI / 2);
    for (const s of [-1, 1]) pen.ball(ring.look.pale, s * 0.3, -1.04, 0.045);
  },
  ({ pen, who }) => { // One, two, three
    put(pen, 0, ON, who(0), { legs: [0.2, 0.2], hands: [[-0.4, -0.5], [0.4, -0.5]], mood: 'effort' });
    put(pen, 0, HEAD + 0.02, who(1), { hands: [[-0.42, -0.62], [0.42, -0.62]] }, 0.05, 0.72);
    put(pen, 0.035, HEAD - 0.62, who(2, { hat: 'cone' }), { hands: [[-0.36, -1], [0.36, -1]], mood: 'laugh' }, -0.04, 0.52);
  },
];

const LOW_ACTS: readonly Trick[] = [
  (ring, k) => { // Juggles with buttons
    const { pen, who } = ring;
    put(pen, 0, ON, who(0, { hat: 'none' }), { legs: [0.05, 0.75], hands: [[-0.42, -0.78], [0.42, -0.82]], mood: 'laugh' });
    for (let i = 0; i < 5; i++) buttonOf(pen, paintOf(ring, k + i), ...polar(0.52, Math.PI * (1.06 + i * 0.22), 0, -0.88), 0.085, i);
  },
  (ring, k) => { // Hoops
    const { pen, who } = ring;
    const hoops = [[-0.62, 0.34, 0.1], [-0.46, 0.42, -0.12], [-0.26, 0.36, 0.08]] as const;
    const hoop = (from: number, to: number) => hoops.forEach(([y, r, turn], i) => {
      for (const [color, wide] of [[deep(ring.look, paintOf(ring, k + i), 0.7), 0.055], [paintOf(ring, k + i), 0.034]] as const) pen.stroke(color, wide, (c) => c.ellipse(0, y, r, r * 0.26, turn, from, to));
    });
    hoop(Math.PI, TAU);
    put(pen, 0, ON, who(0, { hat: 'plume' }), { hands: [[-0.3, -1.06], [0.3, -1.06]], mood: 'laugh' }, 0.05);
    hoop(0, Math.PI);
  },
  (ring, k) => { // Rides on a button
    const { pen, who } = ring;
    for (const [x, y] of [[-0.52, -0.2], [-0.56, -0.34]]) pen.line(ring.look.pale, 0.03, [x, y], [x + 0.16, y]);
    buttonOf(pen, paintOf(ring, k), 0, -0.24, 0.25);
    put(pen, 0, -0.34, who(0), { legs: [0.24, 0.24], hands: [[-0.46, -0.72], [0.46, -0.56]], look: 1, mood: 'laugh' }, 0.08, 0.92);
  },
  (ring, k) => { // The trainer has lost the spring, never the voice
    const { pen, look, who } = ring;
    reel(pen, ring.wood, paintOf(ring, k), 0, ON - 0.02, 0.46, 0.24);
    put(pen, 0, -0.14, who(0, { make: 'broken', hat: 'cap', moustache: true, tights: 0 }), { hands: [[-0.38, -0.98], [0.36, -0.7]], look: 1, mood: 'open' });
    pen.poly(ring.gold, [[0.24, -0.88], [0.3, -0.78], [0.62, -0.72], [0.58, -1.06]]);
    pen.ball(deep(look, ring.gold, 0.4), 0.6, -0.89, 0.045, 0.17, -0.1);
    for (const [a, r] of [[-0.4, 0.2], [0, 0.22], [0.4, 0.2]]) pen.line(look.pale, 0.024, polar(0.12, a, 0.62, -0.89), polar(r + 0.04, a, 0.62, -0.89));
  },
  (ring) => { // New, and made of plastic
    const { pen, look, who } = ring;
    put(pen, 0.22, ON, who(1, { make: 'plastic', paint: near(look, 325, 0.6), hat: 'none', moustache: false }), { hands: [[0.12, -0.4], [0.32, -0.4]], bend: [1, -1], mood: 'open', look: -1 });
    put(pen, -0.3, ON, who(0, { moustache: true }), { hands: [[-0.46, -0.42], [0.36, -0.72]], look: 1, mood: 'laugh' }, 0.06);
    for (const [x, y, r] of [[0.5, -0.98, 0.11], [0.56, -0.5, 0.07], [0.02, -1.08, 0.07]]) sparkle(pen, look.pale, x, y, r);
  },
  (ring, k) => { // The band: a thimble and two matches
    const { pen, look, who } = ring;
    put(pen, 0, ON, who(0, { hat: 'topper' }), { legs: [0.3, 0.3], hands: [[-0.34, -0.72], [0.36, -0.82]], mood: 'laugh' });
    pen.poly(ring.steel, [[-0.2, -0.46], [0.2, -0.46], [0.24, -0.12], [-0.24, -0.12]]);
    pen.ball(paintOf(ring, k), 0, -0.46, 0.21, 0.05);
    for (const y of [-0.32, -0.22]) for (const x of [-0.14, -0.05, 0.05, 0.14]) pen.disc(deep(look, ring.steel, 0.4), x, y, 0.017);
    for (const s of [-1, 1]) {
      const [x, y] = s < 0 ? [-0.34, -0.72] : [0.36, -0.82];
      pen.rod(ring.wood, 0.022, [[x + s * 0.06, y - 0.06], [s * 0.1, -0.52 - (s > 0 ? 0.1 : 0)]]);
      pen.ball(near(look, 5, 0.5), s * 0.1, -0.52 - (s > 0 ? 0.1 : 0), 0.03);
    }
  },
  ({ pen, who }) => { // Cartwheels
    put(pen, 0.05, -0.4, who(0, { hat: 'none' }), { legs: [0.75, 0.6], hands: [[-0.36, -0.94], [0.34, -1]], mood: 'laugh' }, 2.35, 0.96);
  },
  ({ pen, who, look }) => { // Bows and gets a flower
    put(pen, -0.24, ON, who(0, { hat: 'topper' }), { hands: [[-0.4, -0.36], [0.12, -0.44]], mood: 'laugh' }, 0.3);
    put(pen, 0.42, ON, who(1, { hat: 'bow' }), { hands: [[0.3 - 0.42, -0.86], [0.6 - 0.36, -0.36]], look: -1 }, 0, 0.72);
    pen.rod(near(look, 130, 0.46), 0.02, [[0.32, -0.52], [0.26, -0.78]]);
    for (let i = 0; i < 5; i++) pen.ball(near(look, 340, 0.6), ...polar(0.06, i * 1.26, 0.25, -0.82), 0.045);
    pen.disc(near(look, 46, 0.76), 0.25, -0.82, 0.035);
  },
];

const LONG_ACTS: readonly Trick[] = [
  ({ pen, who }) => { // The chain
    let [x, y, turn] = [0, -0.1, Math.PI + 0.16];
    for (const i of [0, 1, 2]) {
      const last = i === 2;
      put(pen, x, y, who(i, { hat: last ? 'bow' : 'none' }), { legs: [0.12, 0.12], hands: last ? [[-0.4, -0.92], [0.42, -0.86]] : undefined, mood: (['effort', 'laugh', 'laugh'] as const)[i] }, turn, 0.8);
      [x, y] = [x - Math.sin(turn) * -0.7, y - Math.cos(turn) * 0.7];
      turn -= 0.17;
    }
  },
  (ring) => { // Trapeze
    const { pen, who } = ring;
    for (const s of [-1, 1]) pen.rod(ring.rope, 0.022, [[s * 0.3, 0], [s * 0.34 + 0.1, 1.5]]);
    pen.rod(ring.wood, 0.05, [[-0.34, 1.5], [0.54, 1.5]]);
    put(pen, 0.1, 1.54, who(0, { hat: 'plume' }), { legs: [0.3, 0.3], hands: [[-0.33, -0.82], [0.33, -0.82]], mood: 'laugh' }, -0.02);
  },
  ({ pen, who }) => { // Caught
    put(pen, 0, -0.1, who(0, { hat: 'none' }), { legs: [0.14, 0.14], hands: [[-0.17, -1.16], [0.15, -1.16]], mood: 'effort' }, Math.PI + 0.2, 0.88);
    put(pen, 0.62, 2.1, who(1, { hat: 'none' }), { legs: [0.5, 0.2], hands: [[-0.17, -1.17], [0.13, -1.17]], mood: 'laugh' }, -0.42, 0.88);
  },
  (ring, k) => { // Wrapped in a ribbon
    const { pen, look, who } = ring;
    const strand = (x: number, bend: number) => {
      const spots: Dot[] = [[x, 0], [x * 0.6 + bend, 0.6], [x * 0.2, 1.05], [x + bend * 2, 1.6], [x * 1.6, 2.05]];
      pen.limb(paintOf(ring, k), spots, [0.06, 0.07, 0.06, 0.08, 0.05]);
      pen.curve(look.pale, 0.034, spots);
    };
    strand(-0.12, 0.05);
    put(pen, -0.5, 1.22, who(0, { hat: 'bow' }), { legs: [0.1, 0.8], hands: [[-0.42, -0.9], [0.36, -1.02]], mood: 'smile' }, 1.32, 0.96);
    pen.limb(paintOf(ring, k), [[-0.06, 0.9], [0.0, 1.08], [-0.05, 1.28]], [0.06, 0.07, 0.06]);
    strand(0.14, -0.04);
  },
  (ring, k) => { // Behind the curtain
    const { pen, look, who } = ring;
    put(pen, 0.3, 1.3, who(0, { hat: 'topper' }), { legs: [0.1, 0.1], hands: [null, [0.42, -0.98]], look: 1, mood: 'laugh' }, 0.16);
    pen.at(-0.12, 0.02, 1.62, (p) => sock(p, look.pale, paintOf(ring, k), paintOf(ring, k + 1)), 0.05, false, pen.rim / 1.62);
    pen.ball(look.pale, 0.2, 0.62, 0.042);
    put(pen, -0.32, 0.1, who(1), { look: 1, mood: 'smile' }, -0.05, 0.62);
    put(pen, 0.1, 0.1, who(2), { look: -1, mood: 'smile' }, 0.05, 0.62);
  },
  (ring, k) => { // Up the thread
    const { pen, who } = ring;
    pen.rod(ring.rope, 0.03, [[0.02, 0], [0.06, 0.6], [-0.03, 1.3], [0.06, 1.85]]);
    buttonOf(pen, paintOf(ring, k), 0.06, 1.98, 0.15);
    put(pen, 0.0, 1.62, who(0), { legs: [0.3, 0.1], hands: [[0.0, -1.2], [0.1, -0.98]], bend: [1, -1], mood: 'effort' }, 0.08, 0.98);
  },
  (ring, k) => { // By handkerchief
    const { pen, look, who } = ring;
    for (const x of [-0.5, -0.18, 0.18, 0.5]) pen.line(deep(look, ring.rope, 0.3), 0.014, [x, 0.62], [x > 0 ? 0.24 : -0.24, 1.14]);
    const cloth = (c: Ctx) => {
      c.moveTo(-0.62, 0.68);
      c.bezierCurveTo(-0.6, 0.1, 0.6, 0.1, 0.62, 0.68);
      for (const x of [0.41, 0.0, -0.41]) c.quadraticCurveTo(x, 0.52, x - 0.205, 0.66);
      c.closePath();
    };
    pen.form(paintOf(ring, k), cloth);
    pen.clip(cloth, () => { for (const x of [-0.44, -0.15, 0.15, 0.44]) pen.curve(look.pale, 0.06, [[x * 0.3, 0.2], [x * 0.9, 0.36], [x * 1.12, 0.74]]); });
    put(pen, 0, 2.06, who(0, { hat: 'none' }), { legs: [0.34, 0.34], hands: [[-0.24, -0.94], [0.24, -0.94]], mood: 'laugh' });
  },
];

const SHORT_ACTS: readonly Trick[] = [
  (ring, k) => { // Between the towels
    const { pen, look, who } = ring;
    for (const y of [0.5, 0.66]) pen.line(look.pale, 0.026, [-0.86, y + 0.02], [-0.6, y]);
    pen.blob(paintOf(ring, k), [[0.12, 0.54], [-0.2, 0.36], [-0.62, 0.28], [-0.5, 0.48], [-0.66, 0.62], [0.04, 0.68]]);
    put(pen, -0.46, 0.66, who(0, { hat: 'none' }), { legs: [0.12, 0.3], hands: [[-0.14, -1.2], [0.24, -1.14]], mood: 'laugh' }, 1.36);
  },
  (ring, k) => { // Day off
    const { pen, look, who } = ring;
    for (const s of [-1, 1]) pen.rod(ring.rope, 0.022, [[s * 0.62, 0], [s * 0.54, 0.42]]);
    put(pen, 0.44, 0.7, who(0, { hat: 'none' }), { legs: [0.02, 0.1], mood: 'sleep' }, -1.42, 0.94);
    const cloth = (c: Ctx) => {
      c.moveTo(-0.58, 0.36);
      c.bezierCurveTo(-0.4, 0.72, 0.4, 0.8, 0.58, 0.36);
      c.bezierCurveTo(0.5, 1.12, -0.5, 1.12, -0.58, 0.36);
    };
    pen.form(paintOf(ring, k), cloth);
    pen.clip(cloth, () => { for (let i = -3; i <= 3; i++) pen.line(look.pale, 0.05, [i * 0.17, 0.3], [i * 0.15, 1.1]); });
  },
  ({ pen, who }) => { // Hand in hand
    put(pen, -0.3, -0.1, who(0, { hat: 'none' }), { legs: [0.1, 0.1], hands: [[-0.33, -0.98], [0.4, -0.94]], mood: 'laugh' }, Math.PI + 0.2, 0.9);
    put(pen, 0.3, -0.1, who(1, { hat: 'none' }), { legs: [0.1, 0.1], hands: [[-0.36, -0.86], [0.4, -0.8]], mood: 'laugh' }, Math.PI - 0.14, 0.9);
  },
  ({ pen, look, who }) => { // Takes the swallow
    put(pen, 0.0, 0.66, who(0, { hat: 'cap' }), { legs: [0.6, 0.6], hands: [[-0.4, -0.96], [0.2, -0.4]], mood: 'laugh', look: 1 }, 0.04, 0.72);
    pen.at(0.02, 0.62, 1.12, (p) => swallow(p, deep(look, near(look, 225, 0.36), 0.2), look.pale), -0.08, false, pen.rim / 1.12);
  },
  (ring, k) => { // Upside down with a cup of tea
    const { pen, look, who } = ring;
    put(pen, 0, -0.1, who(0, { hat: 'none', tights: 1 }), { legs: [0.12, 0.12], hands: [[-0.36, -0.96], [0.32, -0.5]], mood: 'laugh' }, Math.PI, 0.98);
    pen.box(look.pale, 0.31, 0.72, 0.17, 0.14, [0, 0, 0.05, 0.05]);
    pen.arc(look.pale, 0.03, 0.5, 0.79, 0.045, -1.4, 1.4);
    pen.box(paintOf(ring, k), 0.25, 0.86, 0.29, 0.03, 0.015);
    for (const x of [0.36, 0.43]) pen.curve(look.pale, 0.018, [[x, 0.68], [x + 0.03, 0.61], [x - 0.01, 0.54]]);
  },
  ({ pen, who }) => { // One leg is enough
    put(pen, 0.2, -0.08, who(0, { hat: 'none' }), { legs: [0.1, 1.2], hands: [[-0.46, -0.86], [0.44, -0.88]], mood: 'laugh' }, Math.PI + 0.24, 0.96);
  },
];

// ── Laundry ─────────

/** On the cloth: across it from 0 to 1, and down from the line (0) to the hem (1) */
type Swatch = (band: (color: string, points: readonly Dot[]) => void, colors: readonly string[]) => void;
const upright = (a: number, b: number): Dot[] => [[a, -0.1], [b, -0.1], [b, 1.3], [a, 1.3]];
const level = (a: number, b: number): Dot[] => [[-0.2, a], [1.2, a], [1.2, b], [-0.2, b]];
const slant = (a: number, b: number, by: number): Dot[] => [[a, -0.1], [b, -0.1], [b + by, 1.3], [a + by, 1.3]];

const SWATCHES: readonly Swatch[] = [
  (band, [, b]) => { for (let i = 0; i < 4; i++) band(b, upright(0.07 + i * 0.25, 0.195 + i * 0.25)); },
  (band, [, b]) => { for (let i = 0; i < 9; i++) band(b, level(0.05 + i * 0.135, 0.11 + i * 0.135)); },
  (band, [, b]) => { for (let i = 0; i < 8; i++) band(b, slant(-1 + i * 0.28, -0.86 + i * 0.28, 1.1)); },
  (band, [, b, c]) => {
    for (const [y, h] of [[0.08, 0.03], [0.14, 0.07], [0.24, 0.03], [0.72, 0.03], [0.78, 0.1], [0.91, 0.03]]) band(h > 0.05 ? b : c, level(y, y + h));
  },
  (band, [, b, c, d]) => { for (let i = 0; i < 8; i++) if (i % 4) band([b, c, d][(i % 4) - 1], level(i * 0.15, i * 0.15 + 0.15)); },
  (band, [, b, c]) => {
    for (let i = -1; i < 6; i++) {
      const zig = (y: number) => Array.from({ length: 9 }, (_, n): Dot => [-0.1 + n * 0.15, y + (n % 2) * 0.13]);
      band(wrap(i, 2) ? b : c, [...zig(i * 0.2), ...zig(i * 0.2 + 0.1).reverse()]);
    }
  },
  (band, [, b, c]) => { for (const [x, w] of [[0.04, 0.03], [0.11, 0.14], [0.3, 0.02], [0.35, 0.02], [0.44, 0.2], [0.7, 0.03], [0.77, 0.06], [0.88, 0.09]]) band(w > 0.05 && w < 0.1 ? c : b, upright(x, x + w)); },
  (band, [, b]) => {
    for (let i = 0; i < 5; i++) {
      const wave = (x: number) => Array.from({ length: 15 }, (_, n): Dot => [x + Math.sin(n * 0.95) * 0.055, -0.1 + n * 0.1]);
      band(b, [...wave(0.04 + i * 0.21), ...wave(0.14 + i * 0.21).reverse()]);
    }
  },
  (band, [, b, c]) => {
    for (let i = 0; i < 3; i++) {
      const x = 0.05 + i * 0.34;
      band(b, upright(x, x + 0.13));
      for (const d of [0.16, 0.2]) band(c, upright(x + d, x + d + 0.018));
    }
  },
  (band, [, b, c]) => {
    for (let i = 0; i < 4; i++) band(withAlpha(b, 0.75), upright(0.1 + i * 0.25, 0.19 + i * 0.25));
    for (let i = 0; i < 6; i++) band(withAlpha(c, 0.7), level(0.06 + i * 0.2, 0.14 + i * 0.2));
  },
  (band, [, b, c]) => { for (let i = 0; i < 8; i++) band(i % 2 ? c : b, [[-0.1, i * 0.19 - 0.42], [0.5, i * 0.19 - 0.04], [1.1, i * 0.19 - 0.42], [1.1, i * 0.19 - 0.32], [0.5, i * 0.19 + 0.06], [-0.1, i * 0.19 - 0.32]]); },
  (band, [, b, c]) => {
    for (let i = 0; i < 9; i++) {
      const [a0, a1] = [Math.PI + (i / 9) * Math.PI, Math.PI + ((i + 0.5) / 9) * Math.PI];
      band(i % 2 ? c : b, [[0.5, 1.02], polar(1.6, a0, 0.5, 1.02), polar(1.6, a1, 0.5, 1.02)]);
    }
  },
  (band, [a, b, c]) => { for (let i = 0; i < 5; i++) band([b, a, c, a, b][i], [[0.08 + i * 0.085, 0.07 + i * 0.09], [0.92 - i * 0.085, 0.07 + i * 0.09], [0.92 - i * 0.085, 0.93 - i * 0.09], [0.08 + i * 0.085, 0.93 - i * 0.09]]); },
];

const TOWEL: readonly Dot[] = [[0, 0], [1, 0], [1, 1], [0, 1]];
/** Hung up by the hem, so the sleeves hang over */
const SHIRT: readonly Dot[] = [[0.1, 0], [0.9, 0], [0.88, 0.5], [0.95, 0.62], [1.14, 0.98], [0.96, 1.07], [0.8, 0.8], [0.63, 0.82], [0.5, 0.74], [0.37, 0.82], [0.2, 0.8], [0.04, 1.07], [-0.14, 0.98], [0.05, 0.62], [0.12, 0.5]];
const TROUSERS: readonly Dot[] = [[0.12, 0], [0.88, 0], [0.98, 1.06], [0.62, 1.08], [0.5, 0.4], [0.38, 1.06], [0.02, 1.04]];
const CLOTHES = [TOWEL, TOWEL, SHIRT, TOWEL, TROUSERS];

interface Washing {
  outline: readonly Dot[];
  swatch: Swatch;
  colors: readonly string[];
  x0: number;
  x1: number;
  drop: number;
  gust: number;
  phase: number;
}

function hang(pen: Pen, line: (x: number) => number, { outline, swatch, colors, x0, x1, drop, gust, phase }: Washing) {
  const { look } = pen;
  const place = (s: number, t: number): Dot => {
    const x = mix(x0, x1, s);
    const free = Math.max(0, t);
    return [
      x + gust * free ** 1.5 + Math.sin(free * 4.6 + phase + s * 1.6) * 0.05 * free,
      line(x) + free * drop + Math.sin(s * 8.2 + phase) * 0.06 * free + Math.sin(Math.max(0, Math.min(1, s)) * Math.PI) * 0.05 * (1 - Math.min(1, free)),
    ];
  };
  const trace = (points: readonly Dot[]) => (c: Ctx) => {
    points.forEach((from, i) => {
      const to = points[(i + 1) % points.length];
      const steps = Math.max(1, Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) * 9));
      for (let n = 0; n < steps; n++) c.lineTo(...place(...between(from, to, n / steps)));
    });
    c.closePath();
  };
  const shape = trace(outline);
  pen.form(colors[0], shape);
  pen.clip(shape, () => {
    swatch((color, points) => pen.form(color, trace(points), 0), colors);
    // Folds that open towards the hem
    for (const [i, s] of [0.2, 0.52, 0.8].entries()) {
      const c = s + Math.sin(phase + i * 2.1) * 0.05;
      pen.form(withAlpha(look.ink, 0.17), trace([[c, -0.02], [c + 0.02, -0.02], [c + 0.13, 1.2], [c - 0.01, 1.2]]), 0);
      pen.form(withAlpha(look.pale, 0.24), trace([[c - 0.02, 0.1], [c, 0.1], [c - 0.01, 1.2], [c - 0.07, 1.2]]), 0);
    }
  });
  if (outline === TOWEL) {
    const hem = Array.from({ length: 13 }, (_, i) => place(i / 12, 0.965));
    pen.curve(deep(look, colors[0], 0.35), 0.01, hem);
  } else if (outline === SHIRT) {
    pen.curve(deep(look, colors[0], 0.5), 0.022, [place(0.37, 0.8), place(0.5, 0.71), place(0.63, 0.8)]);
    for (const t of [0.12, 0.3, 0.48]) pen.ball(look.pale, ...place(0.5, t), 0.016);
  } else pen.curve(deep(look, colors[0], 0.5), 0.012, [place(0.5, 0.4), place(0.5, 0.2), place(0.5, 0.04)]);
}

function cloud(pen: Pen, color: string, shade: string) {
  const puffs = [[-0.62, -0.13, 0.17], [-0.3, -0.28, 0.27], [0.12, -0.36, 0.34], [0.5, -0.2, 0.22], [0.78, -0.1, 0.12]] as const;
  const all = (c: Ctx) => {
    for (const [x, y, r] of puffs) {
      c.moveTo(x + r, y);
      c.arc(x, y, r, 0, TAU);
    }
    c.roundRect(-0.84, -0.18, 1.76, 0.2, 0.1);
  };
  pen.form(color, all, 0);
  pen.clip(all, () => pen.flat(shade, -1, -0.09, 2, 0.2));
}

// scheme-mode: semantic — bg tints the sky, foregrounds dye the stripes and the costumes
export const clothesPegAcrobats: PatternGenerator = {
  name: 'clothes-peg-acrobats',
  displayName: 'Clothes Peg Acrobats',
  description:
    'A troupe of clothes pegs on lines that swing in the wind: they hang in chains, stand on heads, fly between striped towels and hold a sock like a curtain. One is new and made of plastic, and the trainer has lost its spring.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pegSize = getParam(options, paramDefs, 'pegSize');
    const tricks = getParam(options, paramDefs, 'tricks');
    const laundry = getParam(options, paramDefs, 'laundry');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.28, 62);
    const [slideX, slideY, swing] = rolls(forkRand(rand), 3);
    const deal = forkRand(rand);
    const [tallAt, lowAt, longAt, shortAt] = [dealer(TALL_ACTS, deal, 3), dealer(LOW_ACTS, deal, 3), dealer(LONG_ACTS, deal, 3), dealer(SHORT_ACTS, deal, 5)];
    const swatchAt = dealer(SWATCHES, deal, 5);
    const clothesAt = dealer(CLOTHES, deal, 2);
    const cellAt = forkPlaces(rand);
    const pegAt = forkPlaces(rand);
    const skyAt = forkPlaces(rand);
    const rowAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [pitch, down] = [1.72, 1.6];
    const [offX, offY] = [(slideX - 0.5) * pitch, (slideY - 0.5) * down];
    const size = 0.52 * pegSize;

    const colors = single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    const paints = colors.map((color) => toned(look, color, 0.52));
    const sky = night ? lerpColor(bg, near(look, 215, 0.36), 0.42) : lerpColor(bg, near(look, 205, 0.72), single ? 0.3 : 0.78);
    const woods = [near(look, 34, 0.74), near(look, 30, 0.62), near(look, 24, 0.5), lerpColor(near(look, 40, 0.7), lerpColor(ink, pale, 0.68), 0.6)];
    const [steel, gold, rope] = [lerpColor(ink, pale, 0.66), near(look, 46, 0.76), lerpColor(near(look, 40, 0.8), pale, 0.4)];

    // Wind in the sky
    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const y = offY + (row + 0.55) * down;
      const flow = (x: number, d: number): Dot => [x, y + d + Math.sin(x * 0.9 + row * 1.3 + swing * TAU) * 0.3];
      const xs = Array.from({ length: Math.ceil(halfX * 2.5) + 5 }, (_, i) => -halfX - 0.8 + i * 0.8);
      pen.form(lerpColor(sky, night ? near(look, 215, 0.5) : pale, night ? 0.22 : 0.3), (c) => {
        traceSmooth(c, xs.map((x) => flow(x, -0.24)), false);
        for (const x of [...xs].reverse()) c.lineTo(...flow(x, 0.16));
        c.closePath();
      }, 0);
      pen.curve(lerpColor(sky, night ? near(look, 215, 0.5) : pale, night ? 0.3 : 0.5), 0.03, xs.map((x) => flow(x, 0.3)));
      for (let col = Math.floor((-halfX - offX) / 2.4) - 1; col <= Math.ceil((halfX - offX) / 2.4) + 1; col++) {
        const [a, b, c, d] = rolls(skyAt(row, col), 4);
        const [x, cy] = [offX + (col + a) * 2.4, offY + (row + b) * down];
        const white = night ? lerpColor(sky, pale, 0.34) : lerpColor(sky, pale, single ? 0.75 : 0.86);
        pen.at(x, cy, 0.7 + c * 0.5, (p) => cloud(p, white, lerpColor(white, sky, 0.4)), 0, d < 0.5);
        if (d > 0.4) pen.at(x + 1.2, cy - 0.4 + c * 0.6, 0.24, (p) => swallow(p, lerpColor(ink, near(look, 225, 0.4), 0.4), pale), -0.2 + c * 0.4, c < 0.5, 0.04);
      }
    }

    const bend = TAU / (pitch * 2.3);
    const lineOf = (row: number) => {
      const [a, b] = rolls(rowAt(row, 0), 2);
      const base = offY + row * down;
      const phase = swing * TAU + row * 1.1 + a * 0.9;
      const high = 0.17 + b * 0.07;
      return (x: number) => base + Math.sin(x * bend + phase) * high + Math.sin(x * bend * 2.1 + phase * 1.7) * 0.035;
    };

    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const line = lineOf(row);
      const slope = (x: number) => Math.atan(line(x + 0.05) * 10 - line(x - 0.05) * 10);
      const shift = offX + wrap(row, 2) * pitch * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / pitch) - 1, Math.ceil((halfX - shift) / pitch) + 1];
      const spots = Array.from({ length: Math.ceil(halfX * 2 / 0.16) + 5 }, (_, i): Dot => [-halfX - 0.3 + i * 0.16, line(-halfX - 0.3 + i * 0.16)]);
      const cells = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        const own = cellAt(row, col);
        const [wide, long, gust, phase, there, serial, act, flip, hangs, flip2, holdA, holdB, tint] = rolls(own, 13);
        return { col, x: shift + col * pitch, wide, long, gust, phase, there, k: Math.floor(serial * 24), act, flip, hangs, flip2, holdA, holdB, tint };
      });
      const ring = (p: Pen, col: number, salt: number): Ring => ({
        pen: p,
        look,
        paints,
        wood: woods[1],
        steel,
        gold,
        rope,
        who: (n, more = {}) => {
          const [a, b, c, d, e, f] = rolls(pegAt(row, col, salt + n), 6);
          const wood = woods[wrap(Math.floor(a * 4) + n, 4)];
          const paint = distinct(wood, [paints[wrap(Math.floor(b * paints.length) + n, paints.length)], ...paints, ink], 90);
          return { wood, paint, trim: distinct(paint, [pale, gold, ink], 110), steel, hat: pick(['none', 'plume', 'cone', 'none', 'topper', 'bow', 'none'] as const, c), tights: Math.floor(d * 3), moustache: e < 0.2, make: 'wood', knot: f < 0.5 ? 1 : -1, ...more };
        },
      });
      /** The long and the high tricks never meet between two lines */
      const highHere = (r: number, c: number) => wrap(r + c, 2) === 0;

      for (const cell of cells) {
        const { col, x, there, k } = cell;
        const half = 0.47 + cell.wide * 0.09;
        const outline = clothesAt(row, col);
        const [a, b, c] = [paints[wrap(k, paints.length)], paints[wrap(k + 1 + Math.floor(cell.tint * 2), paints.length)], toned(look, paints[wrap(k + 2, paints.length)], 0.7)];
        const ground = cell.tint < 0.62 ? pale : light(look, a, 0.72);
        const first = distinct(ground, [a, b, ink], 120);
        const dyes = cell.tint > 0.86 ? [toned(look, a, 0.4), light(look, b, 0.6), pale, c] : [ground, first, distinct(first, [b, c, lerpColor(ink, first, 0.4)], 70), c];
        if (there < 0.3 + laundry * 0.8) hang(pen, line, { outline, swatch: swatchAt(row, col), colors: dyes, x0: x - half, x1: x + half, drop: (1.12 + cell.long * 0.22) * (0.7 + laundry * 0.35) * (outline === TOWEL ? 1 : 0.92), gust: 0.1 + cell.gust * 0.2, phase: cell.phase * TAU });
      }
      pen.curve(deep(look, rope, 0.7), 0.05, spots);
      pen.curve(rope, 0.03, spots);
      for (const cell of cells) {
        const { col, x, k } = cell;
        const half = 0.47 + cell.wide * 0.09;
        // Two pegs do the work at every piece
        for (const [n, s] of [-1, 1].entries()) {
          const roll = n ? cell.holdB : cell.holdA;
          const px = x + s * (half - 0.07);
          const pose: PegPose = roll < 0.3 ? { look: -s, mood: 'open' } : roll < 0.5 ? { look: -s, mood: 'laugh', hands: s < 0 ? [[-0.4, -0.94], null] : [null, [0.4, -0.94]] } : roll < 0.7 ? { mood: 'sleep' } : roll < 0.85 ? { look: -s, mood: 'effort' } : { look: s, mood: 'smile' };
          pen.at(px, line(px) + 0.06, size * 0.86, (p) => drawPeg(p, ring(p, col, 20).who(n, { make: 'wood' }), pose), slope(px) * 0.9, false, 0.022);
        }
        if (cell.act < tricks + 0.04) {
          const trick = highHere(row, col) ? tallAt(Math.floor(row / 2), col) : lowAt(Math.floor(row / 2), col);
          pen.at(x, line(x), size, (p) => trick(ring(p, col, 0), k), slope(x) * 0.6, cell.flip < 0.5, 0.02);
        }
        const gx = x + pitch / 2;
        if (cell.hangs < tricks + 0.04) {
          const below = wrap(row, 2) ? col + 1 : col;
          const trick = highHere(row + 1, below) ? shortAt(Math.floor(row / 2), col) : longAt(Math.floor(row / 2), col);
          pen.at(gx, line(gx), size, (p) => trick(ring(p, col, 10), k), 0, cell.flip2 < 0.5, 0.02);
        }
      }
    }
    ctx.restore();
  },
};
