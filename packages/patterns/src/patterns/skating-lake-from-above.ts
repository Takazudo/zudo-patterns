import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'lakeSize', label: 'Lake Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tracks', label: 'Tracks on the Ice', min: 0.25, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'skaters', label: 'Skaters', min: 0.35, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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
  limb(color: string | CanvasGradient, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string | CanvasGradient, more: number) => {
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
    if (rim > 0) paint(typeof color === 'string' ? deep(look, color, 0.72) : look.ink, Math.max(rim, 1.2 / pixel) / 2);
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
type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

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

const starTrace = (c: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  for (let i = 0; i < points * 2; i++) {
    const [px, py] = polar(i % 2 ? r * inner : r, turn + (i / points) * Math.PI, x, y);
    if (i) c.lineTo(px, py);
    else c.moveTo(px, py);
  }
  c.closePath();
};

const heartTrace = (c: Ctx, x: number, y: number, r: number) => {
  c.moveTo(x, y + r);
  c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.5, x, y - r * 0.45);
  c.bezierCurveTo(x + r * 0.9, y - r * 1.5, x + r * 1.9, y - r * 0.2, x, y + r);
  c.closePath();
};

/** Speed or wonder strokes around a place */
function sparks(pen: Pen, color: string, x: number, y: number, r: number, count: number, from = 0, to = TAU, width = 0.02) {
  for (let i = 0; i < count; i++) {
    const a = mix(from, to, count > 1 ? i / (count - (to - from >= TAU ? 0 : 1)) : 0.5);
    pen.line(color, width, polar(r, a, x, y), polar(r * 1.35, a, x, y));
  }
}

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

// ── People seen from a balloon ─────────

/** Direction of all shadows: the sun is low */
const SUN = 0.42;

/** The long shadow is the side view of a person, so it tells the pose */
function shadowOf(pen: Pen, color: string, pose: Pose, child = false) {
  const { hip, neck, hands, feet } = pose;
  const side = pose.face === 0 ? 0.05 : 0.02;
  for (const [i, hand] of hands.entries()) {
    const from: Dot = [neck[0] + (i ? side : -side), neck[1] + 0.05];
    pen.limb(color, [from, elbow(from, hand, 0.168, 0.162, i || pose.face !== 0 ? 1 : -1), hand], [0.034, 0.03, 0.026], 0);
  }
  for (const [i, foot] of feet.entries()) {
    const from: Dot = [hip[0] + (i ? side : -side), hip[1]];
    pen.limb(color, [from, elbow(from, foot, 0.23, 0.225, -1), foot], [0.05, 0.04, 0.03], 0);
    pen.limb(color, [[foot[0] - 0.05, foot[1] + 0.01], [foot[0] + 0.1, foot[1] + 0.01]], [0.014, 0.014], 0);
  }
  pen.limb(color, [neck, hip], [0.075, 0.07], 0);
  const a = Math.atan2(neck[1] - hip[1], neck[0] - hip[0]);
  pen.disc(color, neck[0] + Math.cos(a) * 0.14, neck[1] + Math.sin(a) * 0.14, child ? 0.135 : 0.11);
}

const MOVES = {
  glide: { hip: [-0.05, -0.42], neck: [0.14, -0.7], hands: [[-0.24, -0.62], [0.42, -0.72]], feet: [[-0.46, -0.24], [0.02, 0]] },
  spin: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.1, -1.16], [0.1, -1.16]], feet: [[-0.02, 0], [0.16, -0.22]], face: 0 },
  swan: { hip: [0, -0.46], neck: [0.3, -0.56], hands: [[0.05, -0.8], [0.62, -0.62]], feet: [[-0.5, -0.62], [0.02, 0]] },
  fall: { hip: [0, -0.06], neck: [-0.18, -0.36], hands: [[-0.42, -0.1], [0.08, -0.66]], feet: [[0.42, -0.24], [0.44, -0.04]] },
  stick: { hip: [-0.08, -0.42], neck: [0.1, -0.68], hands: [[0.24, -0.4], [0.34, -0.3]], feet: [[-0.28, 0], [0.12, 0]] },
  still: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.18, -0.54]], feet: [[-0.07, 0], [0.07, 0]] },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.26, -0.7], [0.24, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0 },
  seat: { hip: [0, -0.2], neck: [0, -0.52], hands: [[0.2, -0.4], [0.26, -0.36]], feet: [[0.3, -0.02], [0.24, 0]] },
} satisfies Record<string, Pose>;
type Move = keyof typeof MOVES;

interface Someone {
  x: number;
  y: number;
  /** Where the face points */
  way: number;
  move: Move;
  coat: string;
  hat: string;
  skin: string;
  child?: boolean;
  stick?: boolean;
  animal?: 'dog' | 'penguin' | 'cat';
}

function castShadow(pen: Pen, color: string, one: Someone) {
  if (one.animal === 'dog' || one.animal === 'cat') {
    pen.at(one.x, one.y, 1, (p) => {
      p.limb(color, [[-0.02, -0.09], [0.1, -0.09]], [0.03, 0.03], 0);
      for (const x of [-0.03, 0.02, 0.07, 0.12]) p.limb(color, [[x, -0.08], [x + 0.01, 0]], [0.012, 0.01], 0);
      p.limb(color, [[0.12, -0.12], [0.18, -0.13]], [0.032, 0.018], 0);
      p.limb(color, [[-0.04, -0.1], [-0.1, -0.16]], [0.012, 0.008], 0);
    }, SUN + Math.PI / 2);
    return;
  }
  pen.at(one.x, one.y, one.child || one.animal ? 0.27 : 0.36, (p) => {
    // The sun is almost down
    p.ctx.scale(0.92, 1.55);
    shadowOf(p, color, MOVES[one.move], one.child);
  }, SUN + Math.PI / 2, Math.cos(one.way) < 0);
}

/** Hat, shoulders, arms and skates from straight above; the front is on the right */
function fromAbove(pen: Pen, line: string, one: Someone) {
  const { look } = pen;
  const { coat, hat, skin, move, animal } = one;
  if (animal === 'dog' || animal === 'cat') {
    pen.at(one.x, one.y, animal === 'cat' ? 0.75 : 0.95, (p) => {
      p.limb(coat, [[-0.06, 0], [-0.12, 0.03]], [0.012, 0.008]);
      for (const [x, y] of [[-0.05, -0.045], [-0.05, 0.045], [0.05, -0.045], [0.05, 0.045]]) p.limb(coat, [[x, y * 0.4], [x + 0.02, y]], [0.012, 0.012]);
      p.limb(coat, [[-0.05, 0], [0.05, 0]], [0.032, 0.03]);
      p.ball(coat, 0.095, 0, 0.034, 0.03);
      for (const s of [-1, 1]) p.ball(deep(look, coat, 0.4), 0.08, s * 0.03, 0.02, 0.012);
      p.flat(hat, 0.045, -0.03, 0.018, 0.06);
      p.disc(line, 0.13, 0, 0.009);
    }, one.way, false, 0.012);
    return;
  }
  const spread = move === 'glide' || move === 'swan' || move === 'wave' || move === 'fall' ? 1 : move === 'spin' ? 0.2 : 0.5;
  pen.at(one.x, one.y, one.child ? 0.68 : 0.84, (p) => {
    // Skates
    const feet: Dot[] = move === 'glide' || move === 'swan' ? [[0.02, 0.025], [-0.15, -0.035]] : [[0.01, -0.035], [0.01, 0.035]];
    for (const [x, y] of feet) {
      p.line(line, 0.012, [x - 0.045, y], [x + 0.07, y]);
      p.limb(deep(look, coat, 0.5), [[x * 0.5, y], [x + 0.03, y]], [0.017, 0.02], 0.008);
    }
    if (animal === 'penguin') {
      p.ball(coat, 0, 0, 0.055, 0.06);
      p.poly(near(look, 38, 0.7), [[0.04, -0.018], [0.09, 0], [0.04, 0.018]]);
      p.ball(coat, 0.012, 0, 0.036);
      p.ball(hat, 0, 0, 0.026);
      return;
    }
    // Arms and shoulders
    for (const s of [-1, 1]) {
      const reach: Dot = move === 'stick' ? [0.12, s * 0.03 + 0.03] : [0.075 - spread * 0.06, s * (0.05 + spread * 0.095)];
      p.limb(coat, [[0, s * 0.045], reach], [0.026, 0.019]);
      p.ball(skin, reach[0], reach[1], 0.018);
    }
    if (one.stick) {
      p.line(deep(look, near(look, 30, 0.5), 0.2), 0.016, [0.07, 0.03], [0.24, 0.09]);
      p.line(line, 0.024, [0.23, 0.08], [0.25, 0.14]);
    }
    p.ball(coat, 0, 0, 0.044, 0.075);
    p.limb(distinct(coat, [hat, look.pale], 80), [[-0.01, -0.02], [-0.07, 0.02], [-0.11, 0.055]], [0.015, 0.016, 0.013], 0.008);
    p.ball(skin, 0.02, 0, 0.036, 0.037);
    p.ball(hat, 0.005, 0, 0.041);
    p.ball(distinct(hat, [look.pale, coat, look.ink], 80), 0.002, 0, 0.016);
  }, one.way, false, 0.011);
}

// ── Lakes ─────────

interface Ice {
  pen: Pen;
  look: Look;
  line: string;
  track: string;
  shade: string;
  wood: string;
  /** Two thin lines that belong together */
  skate: (points: readonly Dot[], closed?: boolean) => void;
  add: (x: number, y: number, way: number, move: Move, more?: Partial<Someone>) => void;
  accent: readonly string[];
}

const loopPath = (x: number, y: number, r: number, turns: number, from: number, drift: Dot = [0, 0], shrink = 1): Dot[] =>
  Array.from({ length: Math.round(turns * 10) + 1 }, (_, i) => {
    const t = i / (turns * 10);
    return polar(r * mix(1, shrink, t), from + t * turns * TAU, x + drift[0] * t, y + drift[1] * t);
  });

/** Each lake has its own afternoon. The ice reaches about 0.85 sideways and 0.5 up and down. */
const LAKES: readonly { tracks: (ice: Ice) => void; things: (ice: Ice) => void }[] = [
  { // The puck is lost, the bun will do
    tracks: ({ skate, pen, accent }) => {
      for (const s of [-1, 1]) skate(loopPath(s * 0.3, 0.02, 0.24, 1.4, s, [s * 0.14, 0.05]));
      skate([[-0.6, 0.2], [-0.3, 0.3], [0, 0.05], [0.3, -0.24], [0.62, -0.16]]);
      pen.line(withAlpha(accent[0], 0.75), 0.022, [0, -0.44], [0, 0.44]);
      pen.arc(withAlpha(accent[0], 0.75), 0.02, 0, 0, 0.15, 0, TAU);
    },
    things: ({ pen, look, line, add, accent, shade }) => {
      for (const s of [-1, 1]) {
        pen.facet(shade, [s * 0.66, -0.12], [s * 0.66 + 0.2, 0], [s * 0.66 + 0.2, 0.24], [s * 0.66, 0.12]);
        pen.box(look.pale, s * 0.7 - 0.045, -0.13, 0.09, 0.26, 0.015);
        for (let i = 0; i < 6; i++) pen.line(line, 0.006, [s * 0.7 - 0.045, -0.1 + i * 0.04], [s * 0.7 + 0.045, -0.1 + i * 0.04]);
        pen.box(accent[0], s * 0.655 - 0.012, -0.14, 0.024, 0.28, 0.01);
      }
      const bun = near(look, 32, 0.62);
      pen.disc(shade, 0.05, 0.075, 0.07, 0.035, SUN);
      pen.ball(bun, 0, 0.04, 0.055, 0.048);
      for (const [x, y] of [[-0.02, 0.02], [0.015, 0.03], [0, 0.06]]) pen.disc(look.pale, x, y, 0.007);
      sparks(pen, line, 0, 0.04, 0.085, 7, 0, TAU, 0.01);
      const [a, b] = [{ coat: accent[1], stick: true }, { coat: accent[2], stick: true }];
      add(-0.2, -0.02, 0.2, 'stick', a);
      add(0.21, 0.1, 3.4, 'stick', b);
      add(-0.1, 0.3, -0.9, 'stick', a);
      add(0.16, -0.24, 2.2, 'stick', b);
      add(-0.58, 0.02, 0.1, 'stick', a);
      add(0.57, -0.02, 3.1, 'stick', b);
      add(-0.36, -0.28, 0.6, 'wave', { child: true });
    },
  },
  { // A heart for two, until the dog comes through
    tracks: ({ pen, track, accent, skate }) => {
      for (const [r, w] of [[0.36, 0.026], [0.31, 0.012]]) pen.stroke(r > 0.33 ? accent[0] : track, w, (c) => heartTrace(c, -0.04, 0.02, r));
      const run: Dot[] = [[0.62, -0.32], [0.4, -0.12], [0.1, 0.05], [-0.22, 0.1], [-0.5, 0.3]];
      pen.curve(pen.look.pale, 0.075, run.slice(1, 4));
      for (const [i, [x, y]] of sampleLimb(run, [1], 8).entries()) if (i % 2 === 0) for (const s of [-1, 1]) pen.disc(track, x + s * 0.012, y + s * 0.026, 0.013, 0.01);
      skate(loopPath(0.58, 0.2, 0.12, 1.7, 0, [0.02, -0.04], 0.4));
      skate(loopPath(-0.62, -0.1, 0.13, 1.3, 1));
    },
    things: ({ add, look, accent }) => {
      add(-0.16, 0.42, 3.5, 'swan', { coat: accent[1] });
      add(0.09, 0.42, -0.4, 'glide', { coat: accent[2] });
      add(-0.56, 0.33, 2.4, 'glide', { animal: 'dog', coat: near(look, 30, 0.5) });
      add(0.6, 0.18, 0.5, 'spin');
      add(0.5, -0.34, 2.5, 'fall');
      add(-0.64, -0.12, 1, 'wave', { child: true });
    },
  },
  { // One hole, and everybody hopes
    tracks: ({ skate }) => {
      skate([[0.72, 0.18], [0.4, 0.3], [0.1, 0.22], [-0.12, 0.32], [-0.5, 0.24], [-0.72, 0.02]]);
      skate(loopPath(0.5, -0.18, 0.15, 2, 0, [-0.1, 0.02], 0.6));
    },
    things: ({ pen, look, line, add, wood, accent, shade }) => {
      const [hx, hy] = [-0.44, -0.04];
      pen.ball(look.pale, hx, hy, 0.14, 0.12);
      pen.ball(lerpColor(look.ink, near(look, 215, 0.3), look.single ? 0 : 0.5), hx, hy, 0.098, 0.082);
      pen.arc(near(look, 205, 0.6), 0.012, hx, hy, 0.05, 0.3, 2.2);
      pen.disc(shade, hx + 0.25, hy + 0.15, 0.1, 0.045, SUN);
      pen.box(wood, hx + 0.135, hy - 0.05, 0.09, 0.1, 0.015);
      add(hx + 0.18, hy, Math.PI, 'seat', { coat: accent[1] });
      pen.line(line, 0.012, [hx + 0.11, hy - 0.02], [hx + 0.02, hy - 0.05]);
      pen.box(accent[0], hx + 0.13, hy + 0.13, 0.08, 0.07, 0.02);
      for (let i = 0; i < 6; i++) {
        const [x, y] = [hx + 0.36 + i * 0.145, hy + 0.02 + Math.sin(i * 1.1) * 0.13 - i * 0.012];
        add(x, y, Math.PI + 0.1, i === 5 ? 'wave' : 'still', i === 2 ? { animal: 'penguin', coat: lerpColor(look.ink, look.pale, 0.1) } : { child: i === 4 });
      }
      add(hx - 0.21, hy + 0.1, -0.4, 'still', { animal: 'cat', coat: near(look, 26, 0.56) });
    },
  },
  { // The soup stand is the capital: all tracks lead there
    tracks: ({ skate }) => {
      for (let i = 0; i < 9; i++) {
        const a = (i / 9) * TAU + 0.2;
        skate([[Math.cos(a) * 0.76, Math.sin(a) * 0.42], [Math.cos(a + 0.3) * 0.5, Math.sin(a + 0.3) * 0.32], [Math.cos(a + 0.1) * 0.25, Math.sin(a + 0.1) * 0.22]]);
      }
    },
    things: ({ pen, look, line, add, accent, shade }) => {
      pen.disc(shade, 0.16, 0.13, 0.34, 0.2, SUN);
      for (let i = 0; i < 12; i++) pen.form(i % 2 ? look.pale : accent[0], (c) => {
        c.moveTo(0, 0);
        c.arc(0, 0, 0.25, (i / 12) * TAU, ((i + 1) / 12) * TAU);
        c.closePath();
      }, 0.01);
      for (let i = 0; i < 12; i++) pen.disc(i % 2 ? look.pale : accent[0], ...polar(0.25, ((i + 0.5) / 12) * TAU), 0.05);
      pen.ball(near(look, 46, 0.76), 0, 0, 0.055);
      for (const [i, x] of [-0.05, 0.03, 0.1].entries()) pen.curve(withAlpha(look.pale, 0.95), 0.03, [[x, -0.06 - i * 0.02], [x + 0.05, -0.13], [x - 0.01, -0.2], [x + 0.05, -0.29]]);
      for (const [x, y] of [[0.5, 0.16], [-0.48, 0.22]]) {
        pen.disc(shade, x + 0.05, y + 0.035, 0.09, 0.07);
        pen.ball(look.pale, x, y, 0.075);
        for (const [dx, dy] of [[-0.03, -0.02], [0.03, 0.02]]) pen.ball(near(look, 24, 0.54), x + dx, y + dy, 0.02, 0.02, 0, 0.012);
      }
      add(0.5, 0.29, -1.5, 'still');
      add(0.5, 0.03, 1.5, 'still');
      add(-0.6, 0.22, 0, 'still');
      add(-0.36, -0.03, 0.1, 'wave');
      add(-0.52, -0.1, 0.2, 'glide');
      add(0.1, 0.38, -1.8, 'glide', { child: true });
      add(0.62, -0.18, 2.9, 'glide');
      add(-0.12, -0.39, 1.2, 'fall');
      void line;
    },
  },
  { // A long sentence without letters, and a chain of children behind
    tracks: ({ skate }) => {
      const words: Dot[] = [];
      for (let i = 0; i <= 64; i++) {
        const t = i / 64;
        const a = t * TAU * 6.4;
        words.push([-0.68 + t * 1.28 - Math.sin(a) * 0.085, -0.14 - Math.cos(a) * (0.1 + 0.05 * Math.sin(t * 9)) + t * 0.06]);
      }
      skate(words);
      skate([[-0.7, 0.24], [-0.4, 0.32], [-0.1, 0.2], [0.24, 0.24], [0.48, 0.16]]);
      const petals: Dot[] = Array.from({ length: 41 }, (_, i) => polar(0.075 + 0.07 * Math.abs(Math.sin((i / 40) * Math.PI * 5)), (i / 40) * TAU, 0.6, 0.18));
      skate(petals);
    },
    things: ({ add, accent }) => {
      add(0.62, -0.02, 0.6, 'swan', { coat: accent[0] });
      for (let i = 0; i < 6; i++) add(-0.6 + i * 0.165, 0.27 + Math.sin(i * 0.9 + 0.6) * 0.045, i === 5 ? 0.2 : 0.05, i === 0 ? 'fall' : 'glide', { child: i !== 5 });
      add(-0.72, 0.03, 0.4, 'still');
    },
  },
  { // Boats that stayed too long
    tracks: ({ skate, pen, track }) => {
      skate(loopPath(0.08, 0.26, 0.13, 2.2, 0, [0.34, -0.02]));
      skate([[-0.76, 0.1], [-0.5, 0.34], [-0.2, 0.36], [0.04, 0.12], [0.12, -0.3]]);
      for (const [x, y, turn] of [[-0.3, 0.02, 0.4], [0.5, -0.12, 2.4]]) pen.at(x, y, 1, (p) => p.line(track, 0.012, [0, 0], [0.08, 0.05], [0.12, 0.02], [0.2, 0.07]), turn);
    },
    things: ({ pen, look, line, add, wood, accent, shade }) => {
      const boat = (x: number, y: number, size: number, turn: number, color: string, sail: boolean) => {
        pen.at(x + 0.05, y + 0.05, size, (p) => p.form(shade, (c) => { c.moveTo(-0.3, -0.09); c.quadraticCurveTo(0.1, -0.16, 0.36, 0); c.quadraticCurveTo(0.1, 0.16, -0.3, 0.09); c.closePath(); }, 0), turn);
        if (sail) pen.facet(shade, [x, y], [x + 0.6, y + 0.24], [x + 0.36, y + 0.32]);
        pen.at(x, y, size, (p) => {
          const hull = (k: number) => (c: Ctx) => { c.moveTo(-0.3 * k, -0.1 * k); c.quadraticCurveTo(0.1, -0.17 * k, 0.37 * k, 0); c.quadraticCurveTo(0.1, 0.17 * k, -0.3 * k, 0.1 * k); c.closePath(); };
          p.form(color, hull(1));
          p.form(light(look, wood, 0.2), hull(0.78));
          for (const bx of [-0.12, 0.04, 0.17]) p.box(wood, bx, -0.085, 0.05, 0.17);
          if (sail) {
            p.poly(look.pale, [[0.1, 0], [-0.24, -0.08], [-0.2, 0.12]]);
            p.ball(wood, 0.1, 0, 0.025);
          } else for (const s of [-1, 1]) p.limb(wood, [[-0.02, s * 0.08], [0.1, s * 0.25]], [0.01, 0.022]);
        }, turn, false, 0.014);
      };
      boat(-0.34, -0.12, 1, -0.3, accent[0], true);
      boat(0.42, 0.08, 0.8, 0.5, accent[1], false);
      add(-0.42, -0.09, 1.2, 'still', { animal: 'cat', coat: lerpColor(look.ink, look.pale, 0.55) });
      add(0.4, 0.06, 0.5, 'seat', { coat: accent[2] });
      add(0.2, 0.32, 0.3, 'glide');
      add(-0.54, 0.24, 0.9, 'glide');
      add(0.1, -0.33, -1.2, 'glide', { child: true });
      add(-0.05, 0.02, 2.8, 'wave');
      void line;
    },
  },
];

function firFromAbove(pen: Pen, color: string, snow: string, x: number, y: number, r: number, turn: number) {
  for (const [k, tone] of [[1, color], [0.7, light(pen.look, color, 0.14)], [0.42, light(pen.look, color, 0.3)]] as const) pen.form(tone, (c) => starTrace(c, x, y, r * k, 9, 0.68, turn + k * 2), k === 1 ? 0.012 : 0);
  pen.form(snow, (c) => starTrace(c, x, y, r * 0.26, 7, 0.6, turn), 0);
}

// scheme-mode: semantic — bg for snow and ice, foregrounds for coats, firs and huts
export const skatingLakeFromAbove: PatternGenerator = {
  name: 'skating-lake-from-above',
  displayName: 'Skating Lake from Above',
  description:
    'Frozen lakes seen from a balloon, full of loops and long shadows: a hockey game plays with a bun, a queue waits at the fishing hole, a dog runs through a heart, and all tracks lead to the soup stand.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const lakeSize = getParam(options, paramDefs, 'lakeSize');
    const tracks = getParam(options, paramDefs, 'tracks');
    const skaters = getParam(options, paramDefs, 'skaters');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.385, 62);
    const [slideX, slideY, firstLake, lakeStep, firstCoat] = rolls(forkRand(rand), 5);
    const stride = pick([1, 5], lakeStep);
    const cellAt = forkPlaces(rand);
    const woodAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.012);

    const colors = look.brights;
    const line = lerpColor(ink, colors[0], 0.06);
    const blue = single ? colors[0] : near(look, 210, 0.5);
    // Low evening sun: warm snow, pale ice, long cool shadows
    const warm = single ? colors[0] : near(look, 14, 0.6);
    const snow = night ? toned(look, lerpColor(bg, single ? colors[0] : near(look, 265, 0.4), 0.5), 0.36) : lerpColor(pale, warm, single ? 0.06 : 0.2);
    const ice = night ? toned(look, blue, 0.66) : lerpColor(pale, toned(look, blue, 0.72), single ? 0.3 : 0.4);
    const dusk = single ? colors[0] : near(look, 262, 0.4);
    const bands = [
      lerpColor(snow, night ? pale : toned(look, warm, 0.62), night ? 0.1 : 0.2),
      lerpColor(snow, night ? pale : toned(look, warm, 0.6), night ? 0.2 : 0.4),
      lerpColor(snow, toned(look, night ? blue : warm, 0.5), 0.66),
      toned(look, single ? blue : lerpColor(blue, dusk, 0.35), night ? 0.16 : 0.34),
      night ? lerpColor(snow, pale, 0.5) : pale,
    ];
    const shade = toned(look, lerpColor(blue, dusk, 0.5), night ? 0.36 : 0.54);
    const fir = single ? toned(look, colors[0], night ? 0.3 : 0.32) : near(look, 145, night ? 0.3 : 0.34);
    const wood = single ? toned(look, colors[0], 0.5) : lerpColor(near(look, 28, 0.46), ink, 0.1);
    const track = toned(look, blue, night ? 0.5 : 0.56);
    const coats = colors.map((color) => toned(look, color, single ? 0.32 : 0.46));

    pen.flat(snow, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [across, down] = [2.2, 1.56];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.5];
    const rowsFrom = Math.floor((-halfY - offY) / down) - 1;
    const rowsTo = Math.ceil((halfY - offY) / down) + 1;
    interface Lake { x: number; y: number; row: number; col: number; shore: Dot[] }
    const lakes: Lake[] = [];
    for (let row = rowsFrom; row <= rowsTo; row++) {
      const shift = offX + wrap(row, 2) * across * 0.5;
      const [c0, c1] = span(halfX, shift, across);
      for (let col = c0; col <= c1; col++) {
        const own = rolls(cellAt(row, col), 15);
        const [x, y] = [shift + col * across + (own[0] - 0.5) * 0.1, offY + row * down + (own[1] - 0.5) * 0.12];
        const shore = own.slice(3).map((roll, i): Dot => {
          const a = (i / 12) * TAU;
          const r = lakeSize * (0.9 + (i % 2 ? roll * 0.12 : roll ** 1.5 * 0.42));
          return [x + Math.cos(a) * 0.9 * r, y + Math.sin(a) * 0.6 * r];
        });
        lakes.push({ x, y, row, col, shore });
      }
    }
    const visible = lakes.filter(({ x, y }) => Math.abs(x) < halfX + 1.2 && Math.abs(y) < halfY + 0.85);
    const grown = ({ x, y, shore }: Lake, by: number) => shore.map(([px, py]): Dot => {
      const far = Math.hypot(px - x, py - y);
      return [px + ((px - x) / far) * by, py + ((py - y) / far) * by];
    });

    // Frozen streams from lake to lake make one country out of them
    const streams = visible.flatMap(({ row, col, x, y }) => {
      const [a, b, c] = rolls(woodAt(row, col, 61), 3);
      const lower: Dot = [offX + wrap(row + 1, 2) * across * 0.5 + (col + (wrap(row, 2) ? 1 : 0)) * across, y + down];
      const [dx, dy] = [lower[0] - x, lower[1] - y];
      const wide = 0.055 + c * 0.035;
      return [
        { points: [[x + 0.6, y + 0.1], [x + across * 0.42, y - 0.2 + a * 0.2], [x + across * 0.58, y + 0.02 + b * 0.2], [x + across - 0.6, y]] as Dot[], wide },
        { points: [[x + dx * 0.2, y + dy * 0.24], [x + dx * 0.36 + 0.16, y + dy * 0.46], [x + dx * 0.62 - 0.2, y + dy * 0.58], [x + dx * 0.8, y + dy * 0.8]] as Dot[], wide: wide * 0.8 },
      ];
    });
    const flood = (by: number, color: string) => {
      for (const { points, wide } of streams) pen.limb(color, points, points.map(() => wide + by), 0);
      for (const lake of visible) pen.blob(color, grown(lake, by), 0);
    };
    for (const [i, by] of [0.31, 0.2, 0.115, 0.062, 0.022].entries()) flood(by, bands[i]);
    for (const lake of visible) pen.blob(ice, lake.shore, 0);
    for (const { points, wide } of streams) pen.limb(ice, points, points.map(() => wide), 0);
    // Reeds
    for (const lake of visible) for (const [i, [x, y]] of grown(lake, 0.075).entries()) {
      const [there] = rolls(woodAt(lake.row, lake.col, 100 + i), 1);
      if (there < 0.5) continue;
      for (let k = 0; k < 6; k++) {
        const [bx, by] = [x + (k - 2.5) * 0.026, y + Math.sin(k * 2) * 0.016];
        pen.line(shade, 0.012, [bx, by], [bx + 0.12, by + 0.07]);
        pen.line(k % 2 ? wood : fir, 0.012, [bx, by], [bx + (k - 2.5) * 0.014, by - 0.09]);
        if (k % 2) pen.limb(wood, [[bx + (k - 2.5) * 0.011, by - 0.075], [bx + (k - 2.5) * 0.016, by - 0.115]], [0.012, 0.012], 0);
      }
    }

    for (const { row, col, x, y, shore } of visible) {
      const trace = (c: Ctx) => traceSmooth(c, shore);
      const [, , turn] = rolls(cellAt(row, col), 3);
      const lake = LAKES[wrap((col + row * 2) * stride + Math.floor(firstLake * LAKES.length), LAKES.length)];
      const people: Someone[] = [];
      const skateWidth = 0.0095;
      pen.clip(trace, () => {
        // Lighter patches where the snow was swept
        for (const [i, r] of [0.36, 0.26, 0.3].entries()) pen.ball(withAlpha(pale, night ? 0.12 : 0.36), x - 0.5 + i * 0.52, y - 0.2 + (i % 2) * 0.3, r, r * 0.46, 0.2 * i, 0);
        pen.at(x, y, lakeSize, (p) => {
          const skate: Ice['skate'] = (points, closed = false) => {
            for (const side of [-1, 1]) p.curve(track, skateWidth, points.map(([px, py]): Dot => [px + side * 0.01, py + side * 0.009]), closed);
          };
          const own = woodAt(row, col, 60);
          for (let k = 0; k < 12; k++) {
            const [a, b, c, d, e] = rolls(own, 5);
            if (k + 0.5 > tracks * 12) continue;
            const [px, py] = [(a - 0.5) * 1.5, (b - 0.5) * 0.86];
            if (c < 0.55) skate(loopPath(px, py, 0.08 + d * 0.14, 1.2 + e * 1.3, a * TAU, [(d - 0.5) * 0.7, (e - 0.5) * 0.3], 0.5 + d * 0.5));
            else skate([[px - 0.5, py + (d - 0.5) * 0.5], [px - 0.2, py - 0.12], [px + 0.1, py + 0.1], [px + 0.4, py - 0.06], [px + 0.72, py + (e - 0.5) * 0.4]]);
          }
          lake.tracks({ pen: p, look, line, track: deep(look, track, 0.2), shade, wood, skate: (points, closed) => {
            for (const side of [-1, 1]) p.curve(deep(look, track, 0.3), skateWidth * 1.3, points.map(([px, py]): Dot => [px + side * 0.014, py + side * 0.012]), closed);
          }, add: () => undefined, accent: coats });
        }, 0, turn < 0.5);
      });
      const accent = [0, 1, 2].map((k) => coats[wrap(k + col + row + Math.floor(firstCoat * 7), coats.length)]);
      const flip = turn < 0.5 ? -1 : 1;
      const clothes = crowdAt(row, col);
      pen.at(x, y, lakeSize, (p) => {
        // Things turn round with the lake, shadows never do
        const add: Ice['add'] = (px, py, way, move, more = {}) => {
          const [a, b, c, d] = rolls(clothes, 4);
          const coat = more.coat ?? pick(coats, a);
          if (d > skaters && !more.coat) return;
          people.push({ x: px * flip, y: py, way: flip < 0 ? Math.PI - way : way, move, coat, hat: distinct(coat, [pick(coats, b), pale, ink], 85), skin: pick(look.skins, c), ...more });
        };
        const stage: Ice = { pen: p, look, line, track, shade, wood, skate: () => undefined, add, accent };
        if (flip < 0) p.at(0, 0, 1, (q) => lake.things({ ...stage, pen: q }), 0, true);
        else lake.things(stage);
        // Some go round and round along the shore
        for (let k = 0; k < 5; k++) {
          const [turn2, far] = rolls(clothes, 2);
          const a = ((k + turn2 * 0.7) / 5) * TAU;
          add(Math.cos(a) * (0.72 + far * 0.08), Math.sin(a) * (0.42 + far * 0.05), a + Math.PI / 2 + (far - 0.5), (['glide', 'swan', 'glide', 'fall', 'glide'] as const)[k], { child: k === 2 });
        }
        for (const one of people) castShadow(p, shade, one);
        for (const one of people) fromAbove(p, line, one);
      });
    }

    // Woods and huts on the land between
    const cell = 0.185;
    const [g0, g1] = span(halfX, offX, cell);
    const [sx, sy] = [Math.cos(SUN), Math.sin(SUN)];
    const grownThings: { x: number; y: number; r: number; turn: number; hut: boolean }[] = [];
    for (let j = Math.floor((-halfY - offY) / cell) - 2; j <= Math.ceil((halfY - offY) / cell) + 1; j++) for (let i = g0 - 1; i <= g1; i++) {
      const [dx, dy, size, there, turn, kind] = rolls(woodAt(i, j), 6);
      const [x, y] = [offX + (i + dx * 0.7) * cell, offY + (j + dy * 0.7) * cell];
      const hut = kind > 0.92;
      const r = hut ? 0.12 : 0.045 + size * 0.06;
      const free = visible.every((lake) => Math.hypot((x - lake.x) / 0.9, (y - lake.y) / 0.6) > lakeSize * 1.08 + r / 0.7)
        && streams.every(({ points, wide }) => points.every(([px, py], k) => k === 0 || (Math.hypot(px - x, py - y) > wide + r + 0.07 && Math.hypot((px + points[k - 1][0]) / 2 - x, (py + points[k - 1][1]) / 2 - y) > wide + r + 0.07)))
        && grownThings.every((other) => (!hut && !other.hut) || Math.hypot(other.x - x, other.y - y) > r + other.r + 0.02);
      if (free && (hut || there < 0.82)) grownThings.push({ x, y, r, turn, hut });
    }
    for (const { x, y, r, hut } of grownThings) {
      if (hut) pen.facet(shade, [x - 0.1, y + 0.09], [x + 0.12, y - 0.08], [x + 0.12 + sx * 0.26, y - 0.08 + sy * 0.26], [x + 0.12 + sx * 0.26, y + 0.09 + sy * 0.26], [x - 0.1 + sx * 0.26, y + 0.09 + sy * 0.26]);
      else pen.facet(shade, [x - sy * r * 0.8, y + sx * r * 0.8], [x + sy * r * 0.8, y - sx * r * 0.8], [x + sx * r * 4, y + sy * r * 4]);
    }
    for (const { x, y, r, turn, hut } of grownThings) {
      if (!hut) {
        firFromAbove(pen, fir, pale, x, y, r, turn * 3);
        continue;
      }
      // A hut with a warm chimney
      const roof = pick(coats, turn);
      pen.box(roof, x - 0.12, y - 0.09, 0.24, 0.09);
      pen.box(light(look, roof, 0.25), x - 0.12, y, 0.24, 0.09);
      pen.box(pale, x - 0.115, y - 0.075, 0.12, 0.055, 0.02, 0);
      pen.box(wood, x + 0.05, y - 0.05, 0.04, 0.04);
      for (const [k, size] of [0.022, 0.03, 0.04].entries()) pen.ball(pale, x + 0.08 + k * 0.03, y - 0.1 - k * 0.07, size);
    }
    ctx.restore();
  },
};
