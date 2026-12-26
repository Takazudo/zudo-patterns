import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fieldSize', label: 'Field Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'leaps', label: 'Leaps', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'pond', label: 'Pond', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;

type Ctx = CanvasRenderingContext2D;

type Dot = readonly [number, number];

type Paint = string | CanvasGradient;

const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

/** The item at any place of an endless row, also before its start */
const ring = <T,>(list: readonly T[], index: number): T => list[wrapIndex(index, list.length)];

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
    skins: warm ? ['#f2c6a4', '#8f5c40', '#d9a07a', '#6f4532', '#c98c61', '#f0b994', '#a86f4c'] : tones([0.98, 0.7, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#a85f30', '#d9a24e', '#26211f'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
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

/** Ink or paper, whichever shows on a colour */
const inkOn = (look: Look, color: string) => distinct(color, [look.ink, look.pale], 95);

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
    readonly rim = 0.012,
  ) {}
  /** The same drawing plane moved, turned and scaled. Small things get a slightly thinner rim. */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim / size ** 0.75) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim * 2, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.74) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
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
    if (rim > 0) paint(deep(look, color, 0.74), Math.max(rim, 0.6 / pixel));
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

/** A cord with a rim and a line of light along it */
function cord(pen: Pen, color: string, width: number, points: readonly Dot[], edge = deep(pen.look, color, 0.74), shine = light(pen.look, color, 0.45)) {
  pen.curve(edge, width + pen.rim * 2, points);
  pen.curve(color, width, points);
  if (width * pen.pixel > 4) pen.at(-width * 0.16, -width * 0.18, 1, (p) => p.curve(shine, width * 0.2, points));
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

// ── Frogs. They sit on y = 0 and are about one unit high. ─────────

interface Coat {
  skin: string;
  belly: string;
  mark: string;
  /** The two teams: stripes or dots */
  dots: boolean;
}
type Face = 'smile' | 'open' | 'sleep' | 'sour' | 'up';

function markings(pen: Pen, { mark, belly, dots }: Coat, side: boolean) {
  if (side) {
    pen.disc(belly, 0.02, 0.2, 0.56, 0.16);
    if (dots) for (const [x, y] of [[-0.36, -0.08], [-0.16, -0.18], [0.06, -0.12], [-0.06, 0.0], [-0.28, 0.06]]) pen.disc(mark, x, y, 0.055);
    else for (const x of [-0.4, -0.22, -0.04, 0.14]) pen.line(mark, 0.06, [x, -0.3], [x + 0.06, 0.04]);
  } else {
    pen.disc(belly, 0, -0.2, 0.21, 0.32);
    if (dots) for (const [x, y] of [[-0.27, -0.46], [0.28, -0.42], [-0.3, -0.26], [0.3, -0.22], [-0.25, -0.1], [0.27, -0.06]]) pen.disc(mark, x, y, 0.05);
    else for (const s of [-1, 1]) for (const y of [-0.52, -0.36, -0.2]) pen.line(mark, 0.06, [s * 0.4, y - 0.05], [s * 0.23, y]);
  }
}
const frogEye = (pen: Pen, skin: string, x: number, y: number, face: Face, way = 0) => {
  const { look } = pen;
  pen.ball(skin, x, y, 0.135);
  if (face === 'sleep') return pen.arc(inkOn(look, skin), 0.032, x, y - 0.02, 0.075, 0.2, Math.PI - 0.2);
  pen.disc(look.pale, x, y - 0.01, 0.092);
  pen.disc(look.ink, x + way * 0.035, y - (face === 'up' ? 0.045 : 0), 0.045, 0.055);
  if (face === 'sour') pen.form(skin, (c) => c.arc(x, y - 0.01, 0.1, Math.PI * 1.02, TAU * 0.99), 0);
};
function sittingFrog(pen: Pen, coat: Coat, hands: readonly [Dot, Dot], face: Face = 'smile', way = 0) {
  const { skin } = coat;
  const line = inkOn(pen.look, skin);
  for (const s of [-1, 1]) {
    pen.limb(skin, [[s * 0.2, -0.16], [s * 0.47, -0.3], [s * 0.37, -0.06]], [0.12, 0.13, 0.06]);
    for (const k of [-1, 0, 1]) pen.limb(skin, [[s * 0.37, -0.04], [s * (0.52 + k * 0.1), 0.01]], [0.036, 0.03]);
  }
  const body: readonly Dot[] = [[-0.3, -0.06], [-0.34, -0.34], [-0.22, -0.66], [0, -0.74], [0.22, -0.66], [0.34, -0.34], [0.3, -0.06], [0, 0]];
  pen.blob(skin, body);
  pen.clip((c) => traceSmooth(c, body), () => markings(pen, coat, false));
  const hx = way * 0.05;
  for (const s of [-1, 1]) pen.ball(skin, hx + s * 0.19, -0.97, 0.135);
  pen.blob(skin, [[hx - 0.41, -0.76], [hx - 0.28, -0.96], [hx, -0.97], [hx + 0.28, -0.96], [hx + 0.41, -0.76], [hx + 0.24, -0.6], [hx, -0.56], [hx - 0.24, -0.6]]);
  for (const s of [-1, 1]) {
    frogEye(new Pen(pen.ctx, pen.look, pen.pixel, 0), skin, hx + s * 0.19, -0.98, face, way);
    pen.disc(light(pen.look, near(pen.look, 0, 0.55), 0.2), hx + s * 0.3, -0.76, 0.05, 0.035);
  }
  if (face === 'open') pen.disc(line, hx, -0.72, 0.13, 0.085);
  else if (face === 'sour') pen.arc(line, 0.032, hx, -0.58, 0.18, 1.2 * Math.PI, 1.8 * Math.PI);
  else if (face === 'up') pen.disc(line, hx, -0.74, 0.05, 0.045);
  else pen.arc(line, 0.03, hx, -0.93, 0.25, 0.2 * Math.PI, 0.8 * Math.PI);
  hands.forEach((hand, i) => {
    const s = i ? 1 : -1;
    pen.limb(skin, [[s * 0.22, -0.54], elbow([s * 0.22, -0.54], hand, 0.25, 0.25, -s), hand], [0.07, 0.056, 0.045]);
    for (const k of [-1, 0, 1]) pen.disc(skin, hand[0] + k * 0.05, hand[1] - 0.04 + Math.abs(k) * 0.02, 0.034);
  });
}
/** Stretched out in the air, the head on the right, about its middle */
function leapingFrog(pen: Pen, coat: Coat, face: Face) {
  const { skin } = coat;
  const back = deep(pen.look, skin, 0.16);
  const leg = (color: string, dy: number) => {
    pen.limb(color, [[-0.4, 0.06 + dy], [-0.72, -0.1 + dy], [-0.84, 0.18 + dy], [-1.2, 0.24 + dy]], [0.13, 0.11, 0.075, 0.05]);
    for (const k of [-1, 0, 1]) pen.limb(color, [[-1.18, 0.24 + dy], [-1.38, 0.26 + dy + k * 0.09]], [0.035, 0.03]);
  };
  leg(back, 0.12);
  pen.limb(back, [[0.3, 0.12], [0.62, 0.3], [0.86, 0.2]], [0.07, 0.055, 0.04]);
  const body: readonly Dot[] = [[-0.52, 0.06], [-0.42, -0.16], [0, -0.3], [0.34, -0.32], [0.66, -0.18], [0.76, 0.0], [0.56, 0.16], [0.1, 0.28], [-0.36, 0.22]];
  pen.blob(skin, body);
  pen.clip((c) => traceSmooth(c, body), () => markings(pen, coat, true));
  leg(skin, 0);
  pen.limb(skin, [[0.24, 0.16], [0.5, 0.4], [0.8, 0.38]], [0.075, 0.06, 0.045]);
  for (const k of [-1, 0, 1]) pen.disc(skin, 0.84, 0.38 + k * 0.05, 0.034);
  frogEye(pen, skin, 0.38, -0.34, face, 1);
  const line = inkOn(pen.look, skin);
  if (face === 'open') pen.disc(line, 0.62, 0.0, 0.08, 0.06);
  else pen.curve(line, 0.03, [[0.42, 0.04], [0.56, 0.06], [0.7, -0.03]]);
}
const HANDS: Record<string, readonly [Dot, Dot]> = {
  rest: [[-0.16, -0.08], [0.16, -0.08]],
  folded: [[0.14, -0.38], [-0.14, -0.34]],
  cheer: [[-0.46, -0.96], [0.46, -1.0]],
  think: [[-0.18, -0.12], [0.16, -0.6]],
  duck: [[-0.3, -0.92], [0.3, -0.92]],
};

// ── What happens on a board of seven by seven. Leaves lie where i + j is even. ─────────

type Cell = readonly [number, number];
type Moment =
  | { is: 'leap'; at: Cell; to: Cell; team: 0 | 1; over: boolean; time: number }
  | { is: 'sit' | 'king' | 'stubborn' | 'asleep' | 'think' | 'cheer' | 'sinks' | 'swims' | 'fish' | 'snack'; at: Cell; team: 0 | 1 };
const GAMES: readonly (readonly Moment[])[] = [
  [
    { is: 'leap', at: [1, 1], to: [3, 3], team: 0, over: true, time: 0.52 },
    { is: 'leap', at: [6, 4], to: [4, 6], team: 1, over: true, time: 0.44 },
    { is: 'leap', at: [5, 1], to: [3, 1], team: 1, over: false, time: 0.6 },
    { is: 'king', at: [4, 4], team: 1 },
    { is: 'stubborn', at: [1, 5], team: 0 },
    { is: 'asleep', at: [0, 0], team: 1 },
    { is: 'cheer', at: [3, 5], team: 0 },
    { is: 'think', at: [0, 2], team: 0 },
    { is: 'sit', at: [6, 2], team: 1 },
    { is: 'sit', at: [2, 6], team: 1 },
    { is: 'cheer', at: [6, 0], team: 1 },
    { is: 'sit', at: [0, 4], team: 0 },
    { is: 'snack', at: [2, 0], team: 0 },
    { is: 'sinks', at: [6, 6], team: 0 },
    { is: 'fish', at: [2, 3], team: 0 },
    { is: 'swims', at: [4, 3], team: 0 },
    { is: 'fish', at: [5, 6], team: 0 },
  ],
  [
    { is: 'leap', at: [5, 5], to: [3, 3], team: 1, over: true, time: 0.5 },
    { is: 'leap', at: [0, 2], to: [2, 0], team: 0, over: true, time: 0.55 },
    { is: 'leap', at: [1, 5], to: [3, 5], team: 0, over: false, time: 0.42 },
    { is: 'king', at: [2, 2], team: 0 },
    { is: 'stubborn', at: [5, 3], team: 1 },
    { is: 'asleep', at: [6, 6], team: 0 },
    { is: 'think', at: [4, 2], team: 1 },
    { is: 'cheer', at: [0, 4], team: 1 },
    { is: 'sit', at: [4, 0], team: 1 },
    { is: 'snack', at: [6, 0], team: 1 },
    { is: 'sit', at: [2, 6], team: 0 },
    { is: 'cheer', at: [6, 2], team: 0 },
    { is: 'sit', at: [0, 6], team: 0 },
    { is: 'sinks', at: [0, 0], team: 1 },
    { is: 'swims', at: [3, 4], team: 0 },
    { is: 'fish', at: [5, 0], team: 0 },
    { is: 'fish', at: [1, 3], team: 0 },
  ],
];
const TURNS: readonly ((cell: Cell) => Cell)[] = [(c) => c, ([i, j]) => [6 - i, 6 - j], ([i, j]) => [j, i], ([i, j]) => [6 - j, 6 - i]];

const U: Dot = [1.1, -0.27];
const V: Dot = [0.56, 0.56];
/** Boards repeat after so many fields, so a channel of open water lies between them */
const ROUND = 8.7;

// scheme-mode: semantic — bg decides day or night on the pond, foregrounds colour leaves, water and the two teams
export const checkerboardFrogLeaps: PatternGenerator = {
  name: 'checkerboard-frog-leaps',
  displayName: 'Checkerboard Frog Leaps',
  description:
    'Frogs play draughts and are the pieces themselves: they leap over each other from leaf to leaf, wear a lily as a crown, one refuses to move, one sleeps on the winning field, a newt keeps watch and the board swims down the pond.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fieldSize = getParam(options, paramDefs, 'fieldSize');
    const leaps = getParam(options, paramDefs, 'leaps');
    const pond = getParam(options, paramDefs, 'pond');

    const look = lookOf(bg, fgColors);
    const { night, single, pale, ink } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.186 * fieldSize, 42);
    const [slideX, slideY, firstGame, firstTurn, swap] = rolls(forkRand(rand), 5);
    const boardAt = forkPlaces(rand);
    const leafAt = forkPlaces(rand);
    const pondAt = forkPlaces(rand);
    /** Frogs keep their size when the fields change */
    const big = 0.76 / fieldSize ** 0.5;

    // Colours: two teams that differ from the leaves and from each other
    const water = single ? lerpColor(ink, pale, night ? 0.3 : 0.62) : toned(look, near(look, 205, 0.4), night ? 0.3 : 0.56);
    const dark = single ? lerpColor(ink, pale, night ? 0.1 : 0.2) : toned(look, near(look, 205, 0.3), night ? 0.12 : 0.22);
    const leaf = single ? lerpColor(ink, pale, 0.84) : near(look, 135, night ? 0.62 : 0.6);
    const candidates = single ? [lerpColor(ink, pale, 0.5), pale, lerpColor(ink, pale, 0.3)] : [near(look, 8, night ? 0.62 : 0.52), near(look, 46, 0.76), near(look, 290, 0.5), near(look, 330, 0.62), pale];
    const first = distinct(leaf, candidates, 90);
    const second = candidates.find((color) => color !== first && contrastRatio(color, first) > 1.3 && distinct(leaf, [color, ink], 90) === color) ?? pale;
    const coats: Coat[] = (swap < 0.5 ? [first, second] : [second, first]).map((skin, i) => ({ skin, belly: lerpColor(skin, pale, 0.62), mark: distinct(skin, [deep(look, skin, 0.42), light(look, skin, 0.6)], 60), dots: i === 1 }));
    const wood = single ? lerpColor(ink, pale, 0.4) : lerpColor(near(look, 36, 0.5), ink, 0.1);
    const crest = lerpColor(water, pale, night ? 0.24 : 0.36);
    const petal = single ? pale : light(look, near(look, 345, 0.7), 0.35);
    const gold = single ? pale : near(look, 46, 0.76);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0125);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [su, sv] = [(slideX - 0.5) * ROUND, (slideY - 0.5) * ROUND];
    const at = (u: number, v: number): Dot => [(u + su) * U[0] + (v + sv) * V[0], (u + su) * U[1] + (v + sv) * V[1]];
    const det = U[0] * V[1] - U[1] * V[0];
    const uvOf = (x: number, y: number): Dot => [(x * V[1] - y * V[0]) / det - su, (U[0] * y - U[1] * x) / det - sv];
    const inPicture = (x: number, y: number, more: number) => Math.abs(x) < halfX + more && Math.abs(y) < halfY + more;

    // The pond with long ripples
    pen.flat(water, -halfX, -halfY, halfX * 2, halfY * 2);
    for (let j = Math.floor(-halfY / 0.24); j * 0.24 < halfY + 0.2; j++) {
      const [phase, length] = rolls(pondAt(j, 0, 5), 2);
      for (let i = Math.floor(-halfX / 1.5) - 1; i * 1.5 < halfX + 1.5; i++) {
        const [x, y] = [(i + phase) * 1.5, (j + 0.5) * 0.24];
        pen.curve(wrapIndex(j, 3) ? crest : deep(look, water, 0.2), 0.026, [[x, y], [x + 0.18, y - 0.04], [x + 0.36, y], [x + 0.54, y + 0.03], [x + 0.6 + length * 0.3, y]]);
      }
    }

    const corners = [[-halfX, -halfY], [halfX, -halfY], [-halfX, halfY], [halfX, halfY]].map(([x, y]) => uvOf(x, y));
    const span = (k: 0 | 1) => [Math.floor((Math.min(...corners.map((c) => c[k])) - 8) / ROUND), Math.ceil((Math.max(...corners.map((c) => c[k])) + 2) / ROUND)];
    const [[u0, u1], [v0, v1]] = [span(0), span(1)];
    const standing: { y: number; draw: () => void }[] = [];
    const stand = (x: number, y: number, size: number, draw: (p: Pen) => void, mirror = false, turn = 0) => {
      if (inPicture(x, y - 0.4, 2)) standing.push({ y, draw: () => pen.at(x, y, size, draw, turn, mirror) });
    };
    const shadow = (x: number, y: number, r: number) => pen.disc(withAlpha(ink, night ? 0.42 : 0.3), x, y, r, r * 0.4, -0.1);

    for (let bj = v0; bj <= v1; bj++) for (let bi = u0; bi <= u1; bi++) {
      const own = rolls(boardAt(bi, bj), 6);
      const [bu, bv] = [bi * ROUND + (own[0] - 0.5) * 0.5, bj * ROUND + (own[1] - 0.5) * 0.5];
      const on = (i: number, j: number): Dot => at(bu + i, bv + j);
      const middle = ([i, j]: Cell): Dot => on(i + 0.5, j + 0.5);
      const mid = on(3.5, 3.5);
      if (!inPicture(...mid, 7)) continue;
      const serial = bi + bj * 3 + Math.floor(firstGame * 2);
      const turn = ring(TURNS, bi * 2 + bj + Math.floor(firstTurn * 4));

      // The wake of the board, then its raft of bound reeds
      const edge = (more: number): Dot[] => [on(-more, -more), on(7 + more, -more), on(7 + more, 7 + more), on(-more, 7 + more)];
      const outline = (points: readonly Dot[], dy = 0) => (c: Ctx) => {
        for (const [x, y] of points) c.lineTo(x, y + dy);
        c.closePath();
      };
      for (const more of [0.95, 0.72]) pen.stroke(crest, 0.035, outline(edge(more), 0.14));
      pen.form(withAlpha(ink, 0.25), outline(edge(0.36), 0.26), 0);
      pen.form(deep(look, wood, 0.35), outline(edge(0.3), 0.16));
      pen.form(wood, outline(edge(0.3)));
      for (const side of [0, 1, 2, 3]) {
        const [a, b, c, d] = [edge(0.24)[side], edge(0.24)[(side + 1) % 4], edge(0.1)[side], edge(0.1)[(side + 1) % 4]];
        pen.line(light(look, wood, 0.35), 0.03, a, b);
        pen.line(deep(look, wood, 0.3), 0.024, c, d);
        for (let k = 1; k < 8; k++) pen.line(ring([coats[0].skin, coats[1].skin], side), 0.055, between(a, b, k / 8), between(c, d, k / 8));
      }
      pen.form(dark, outline(edge(0)));

      const moments = ring(GAMES, serial).map((moment) => ({ ...moment, at: turn(moment.at), ...(moment.is === 'leap' ? { to: turn(moment.to) } : {}) }) as Moment);
      const best = moments.find((moment) => moment.is === 'asleep')?.at;
      const wet = moments.find((moment) => moment.is === 'sinks')?.at;
      const taken = new Set(moments.flatMap((moment) => (moment.is === 'leap' ? [moment.at, moment.to] : [moment.at])).map(String));
      for (let j = 0; j < 7; j++) for (let i = 0; i < 7; i++) {
        const [tint, tear, way] = rolls(leafAt(bi * 7 + i, bj * 7 + j), 3);
        const [x, y] = middle([i, j]);
        if (!inPicture(x, y, 1)) continue;
        if ((i + j) % 2) { // Dark water
          const glint = lerpColor(dark, pale, night ? 0.24 : 0.3);
          for (const k of [0, 1]) pen.curve(glint, 0.022, [[x - 0.26 + k * 0.2, y - 0.06 + k * 0.14], [x - 0.12 + k * 0.2, y - 0.09 + k * 0.14], [x + 0.04 + k * 0.2, y - 0.06 + k * 0.14]]);
          continue;
        }
        const broken = String([i, j]) === String(wet) || (tear < 0.2 && !taken.has(String([i, j])));
        const color = String([i, j]) === String(best) ? gold : lerpColor(leaf, tint < 0.5 ? ink : pale, Math.abs(tint - 0.5) * 0.34);
        const r = 0.47;
        const place = (a: number, b: number): Dot => on(i + 0.5 + a * r, j + 0.5 + b * r);
        const shape = (c: Ctx) => {
          const k = 0.72;
          c.moveTo(...place(-k, -1));
          c.lineTo(...place(k, -1));
          c.quadraticCurveTo(...place(1, -1), ...place(1, -k));
          c.lineTo(...place(1, k));
          c.quadraticCurveTo(...place(1, 1), ...place(k, 1));
          c.lineTo(...place(-k, 1));
          c.quadraticCurveTo(...place(-1, 1), ...place(-1, k));
          c.lineTo(...place(-1, -k));
          c.quadraticCurveTo(...place(-1, -1), ...place(-k, -1));
          c.closePath();
        };
        pen.form(color, shape);
        pen.clip(shape, () => {
          const vein = String([i, j]) === String(best) ? deep(look, color, 0.3) : lerpColor(color, pale, 0.4);
          for (let k = 0; k < 8; k++) {
            const [a, b] = [Math.cos(k * 0.785 + 0.39) * 1.3, Math.sin(k * 0.785 + 0.39) * 1.3];
            pen.line(vein, 0.024, place(0, 0), place(a, b));
          }
          // The slit of a lily leaf
          const slit = Math.floor(way * 4) * (Math.PI / 2);
          pen.facet(dark, place(0, 0), place(Math.cos(slit - 0.13) * 1.5, Math.sin(slit - 0.13) * 1.5), place(Math.cos(slit + 0.13) * 1.5, Math.sin(slit + 0.13) * 1.5));
          if (broken) {
            const [hx, hy] = [way < 0.5 ? 0.35 : -0.3, tint < 0.5 ? 0.3 : -0.25];
            pen.form(dark, (c) => {
              for (let k = 0; k < 9; k++) c.lineTo(...place(hx + Math.cos(k * 0.698) * (k % 2 ? 0.44 : 0.8), hy + Math.sin(k * 0.698) * (k % 2 ? 0.44 : 0.8)));
              c.closePath();
            }, 0.012, lerpColor(color, pale, 0.5));
            pen.line(dark, 0.03, place(hx, hy), place(-hx * 1.6, -hy), place(-hx * 2.2, -hy * 2.6));
          }
        });
      }

      for (const [n, moment] of moments.entries()) {
        const coat = coats[moment.team];
        const [x, y] = middle(moment.at);
        const mirror = wrapIndex(n + serial, 2) === 1;
        if (moment.is === 'leap') {
          const [tx, ty] = middle(moment.to);
          const [cx, cy] = [(x + tx) / 2, (y + ty) / 2];
          const active = n === 0 || leafAt(bi, bj, n)() < leaps * 1.12;
          if (moment.over) stand(cx, cy + 0.12, big * 0.94, (p) => {
            shadow2(p);
            sittingFrog(p, coats[1 - moment.team], active ? HANDS.duck : HANDS.rest, active ? 'up' : 'smile');
          });
          if (!active) {
            stand(x, y + 0.12, big, (p) => {
              shadow2(p);
              sittingFrog(p, coat, HANDS.rest);
            }, mirror);
            continue;
          }
          const high = 0.9 + leaps * 0.5;
          const path = (t: number): Dot => [mix(x, tx, t), mix(y, ty, t) - Math.sin(t * Math.PI) * high * (moment.over ? 1.12 : 0.8)];
          const [fx, fy] = path(moment.time);
          const [gx, gy] = [mix(x, tx, moment.time), mix(y, ty, moment.time)];
          const [ax, ay] = path(moment.time + 0.05);
          const left = tx < x - 0.05;
          const slope = Math.atan2(ay - fy, Math.abs(ax - fx) + 0.12) * 0.7;
          pen.stroke(withAlpha(pale, 0.95), 0.035, (c) => c.ellipse(tx, ty, 0.34, 0.15, -0.1, 0, TAU));
          pen.disc(withAlpha(pale, 0.8), tx, ty, 0.07, 0.035);
          shadow(gx, gy, 0.42);
          // The way through the air is drawn where the frog flies, in front of those behind it
          standing.push({ y: Math.max(y, ty) + 0.3, draw: () => {
            for (let k = 0; k < 15; k++) {
              const t = k / 14.5;
              if (Math.abs(t - moment.time) < 0.17) continue;
              pen.line(ink, 0.075, path(t), path(t + 0.03));
              pen.line(pale, 0.045, path(t), path(t + 0.03));
            }
            pen.at(fx, fy, big * 0.92, (p) => leapingFrog(p, coat, n % 2 ? 'open' : 'smile'), left ? -slope : slope, left);
          } });
          continue;
        }
        const seat = (draw: (p: Pen) => void, flip = mirror) => stand(x, y + 0.12, big, (p) => {
          shadow2(p);
          draw(p);
        }, flip);
        if (moment.is === 'sit') seat((p) => sittingFrog(p, coat, HANDS.rest, 'smile', mirror ? 1 : -1));
        else if (moment.is === 'think') seat((p) => {
          sittingFrog(p, coat, HANDS.think, 'smile', 1);
          for (const [dx, dy, r] of [[0.44, -1.18, 0.05], [0.56, -1.32, 0.075]]) p.ball(pale, dx, dy, r);
          p.ball(pale, 0.86, -1.6, 0.34, 0.24);
          p.arc(ink, 0.04, 0.86, -1.52, 0.17, Math.PI * 1.1, Math.PI * 1.9);
          p.poly(ink, [[0.98, -1.6], [1.09, -1.56], [1.0, -1.49]], 0);
        }, false);
        else if (moment.is === 'cheer') seat((p) => sittingFrog(p, coat, HANDS.cheer, 'open'));
        else if (moment.is === 'snack') seat((p) => {
          sittingFrog(p, coat, [[-0.16, -0.08], [0.34, -0.5]], 'smile', 1);
          p.line(wood, 0.035, [0.36, -0.42], [0.36, -0.68]);
          for (const [k, tone] of [coats[1 - moment.team].skin, pale].entries()) p.ball(tone, 0.36, -0.74 - k * 0.14, 0.12 - k * 0.02);
        }, false);
        else if (moment.is === 'king') seat((p) => {
          // A lily leaf and its flower for a crown, a reed for a sceptre
          p.limb(wood, [[0.48, 0.0], [0.5, -0.9]], [0.03, 0.03]);
          p.limb(deep(look, wood, 0.3), [[0.5, -0.86], [0.505, -1.14]], [0.065, 0.06]);
          sittingFrog(p, coat, [[-0.2, -0.3], [0.48, -0.5]], 'smile');
          p.form(leaf, (c) => {
            c.moveTo(0, -1.1);
            c.ellipse(0, -1.12, 0.52, 0.13, 0, 0.3, TAU - 0.05);
            c.closePath();
          });
          const flower = (r: number, color: string, count: number) => {
            for (let k = 0; k < count; k++) {
              const a = -Math.PI / 2 + (k - (count - 1) / 2) * (2.3 / count);
              p.poly(color, [[0, -1.14], polar(r * 0.7, a - 0.24, 0, -1.14), polar(r, a, 0, -1.14), polar(r * 0.7, a + 0.24, 0, -1.14)]);
            }
          };
          flower(0.42, petal, 6);
          flower(0.3, light(look, petal, 0.5), 5);
          p.ball(gold, 0, -1.2, 0.075);
        }, false);
        else if (moment.is === 'stubborn') {
          const other = coat;
          seat((p) => {
            // A friend pushes, and nothing happens
            p.at(-0.72, 0.02, 0.88, (q) => {
              q.limb(other.skin, [[-0.1, -0.24], [-0.4, -0.2], [-0.5, 0.02]], [0.11, 0.09, 0.05]);
              q.limb(other.skin, [[0, -0.2], [-0.16, -0.06], [-0.22, 0.04]], [0.11, 0.08, 0.05]);
              const body: readonly Dot[] = [[-0.24, -0.16], [-0.16, -0.46], [0.12, -0.66], [0.4, -0.66], [0.52, -0.5], [0.3, -0.3], [0.04, -0.06]];
              q.blob(other.skin, body);
              q.clip((c) => traceSmooth(c, body), () => q.at(0.14, -0.38, 0.6, (r) => markings(r, other, true), -0.5));
              frogEye(q, other.skin, 0.22, -0.72, 'sleep');
              q.limb(other.skin, [[0.16, -0.34], [0.4, -0.3], [0.58, -0.42]], [0.07, 0.06, 0.045]);
            });
            sittingFrog(p, coat, HANDS.folded, 'sour', 1);
          }, false);
        } else if (moment.is === 'asleep') seat((p) => {
          const { skin } = coat;
          p.limb(skin, [[-0.3, -0.1], [-0.62, -0.18], [-0.56, 0.02], [-0.8, 0.02]], [0.12, 0.1, 0.06, 0.045]);
          const body: readonly Dot[] = [[-0.5, 0.0], [-0.46, -0.3], [-0.06, -0.42], [0.34, -0.3], [0.4, 0.0], [0, 0.06]];
          p.blob(skin, body);
          p.clip((c) => traceSmooth(c, body), () => p.at(-0.08, -0.12, 0.8, (q) => markings(q, coat, true)));
          p.blob(skin, [[0.1, -0.06], [0.16, -0.36], [0.5, -0.42], [0.82, -0.28], [0.84, -0.06], [0.5, 0.04]]);
          for (const ex of [0.34, 0.62]) frogEye(p, skin, ex, -0.42, 'sleep');
          p.arc(inkOn(look, skin), 0.03, 0.5, -0.24, 0.2, 0.3, 2.84);
          p.limb(skin, [[0.06, -0.04], [0.3, 0.05], [0.5, 0.05]], [0.06, 0.055, 0.045]);
          // A nightcap
          p.poly(coats[1 - moment.team].skin, [[0.28, -0.52], [0.72, -0.5], [0.94, -0.84], [1.12, -0.62], [0.96, -0.94], [0.5, -0.9]]);
          p.ball(pale, 1.12, -0.6, 0.075);
          for (const k of [0, 1, 2]) p.arc(pale, 0.034, 0.2 - k * 0.16, -0.82 - k * 0.2, 0.05 + k * 0.024, 0, TAU);
        }, false);
        else if (moment.is === 'sinks') stand(x, y + 0.08, big, (p) => {
          p.clip((c) => c.rect(-1, -2, 2, 1.94), () => p.at(0, 0.44, 1, (q) => sittingFrog(q, coat, [[-0.42, -0.62], [0.42, -0.62]], 'up')));
          p.stroke(lerpColor(dark, pale, 0.45), 0.035, (c) => c.ellipse(0, -0.05, 0.52, 0.13, 0, 0, Math.PI));
        });
        else if (moment.is === 'swims') stand(x, y, 0.62, (p) => { // eyes in a dark field
          p.stroke(lerpColor(dark, pale, 0.4), 0.04, (c) => c.ellipse(0, 0, 0.42, 0.14, 0, 0, TAU));
          p.clip((c) => c.rect(-1, -1, 2, 1.02), () => {
            p.ball(coat.skin, 0, 0.02, 0.3, 0.16);
            for (const s of [-1, 1]) frogEye(p, coat.skin, s * 0.18, -0.14, 'up');
          });
        });
        else if (moment.is === 'fish') stand(x, y, 0.7, (p) => {
          const scale = light(look, coats[1].skin, 0.1);
          p.blob(scale, [[-0.36, -0.02], [-0.1, -0.16], [0.2, -0.1], [0.34, 0.0], [0.2, 0.1], [-0.1, 0.13]]);
          p.poly(scale, [[-0.32, -0.02], [-0.56, -0.16], [-0.48, 0], [-0.56, 0.14]]);
          for (const k of [-0.08, 0.04]) p.arc(deep(look, scale, 0.3), 0.024, k - 0.06, 0, 0.09, -1, 1);
          p.disc(ink, 0.2, -0.03, 0.028);
        }, mirror);
      }

      // The newt on its corner, with a whistle and a sand-glass
      const [nx, ny] = own[2] < 0.5 ? on(-0.1, 7.1) : on(7.15, 3.4);
      stand(nx, ny + 0.06, 0.82, (p) => {
        const skin = distinct(water, [near(look, 24, 0.6), near(look, 285, 0.6), pale], 80);
        const spot = distinct(skin, [deep(look, skin, 0.5), pale], 60);
        shadow2(p);
        p.limb(skin, [[0.06, -0.12], [-0.34, -0.02], [-0.66, 0.12], [-0.9, 0.0], [-0.98, -0.2]], [0.14, 0.11, 0.075, 0.045, 0.015]);
        p.limb(skin, [[0.02, -0.12], [0.24, -0.06], [0.3, 0.02]], [0.08, 0.06, 0.05]);
        p.blob(skin, [[-0.14, 0.0], [-0.13, -0.5], [0.13, -0.5], [0.2, 0.0]]);
        for (const [x, y] of [[-0.02, -0.36], [0.06, -0.22], [-0.04, -0.1], [-0.36, -0.02]]) p.disc(spot, x, y, 0.036);
        p.blob(skin, [[-0.17, -0.62], [-0.1, -0.84], [0.16, -0.84], [0.36, -0.66], [0.2, -0.52], [-0.06, -0.5]]);
        p.blob(coats[0].skin, [[-0.18, -0.78], [-0.1, -1.0], [0.14, -1.02], [0.24, -0.82], [0.44, -0.78], [0.2, -0.74]]);
        p.disc(inkOn(look, skin), 0.14, -0.7, 0.032, 0.042);
        p.limb(skin, [[0.06, -0.42], [0.26, -0.42], [0.32, -0.6]], [0.05, 0.042, 0.036]);
        p.box(gold, 0.3, -0.68, 0.16, 0.085, 0.03);
        p.limb(skin, [[-0.06, -0.4], [-0.26, -0.3], [-0.36, -0.36]], [0.05, 0.042, 0.036]);
        p.poly(pale, [[-0.5, -0.58], [-0.28, -0.58], [-0.36, -0.4], [-0.28, -0.22], [-0.5, -0.22], [-0.42, -0.4]]);
        p.facet(gold, [-0.48, -0.23], [-0.3, -0.23], [-0.39, -0.34]);
        for (const y of [-0.6, -0.21]) p.limb(wood, [[-0.52, y], [-0.26, y]], [0.03, 0.03]);
      }, own[3] < 0.5);

      // A turtle tows the whole board
      const [tx, ty] = on(3.4, -1.25);
      if (own[4] < 0.35 + pond * 0.6) {
        const tie = on(3.5, -0.3);
        standing.push({ y: ty - 0.1, draw: () => cord(pen, gold, 0.045, [tie, [mix(tie[0], tx, 0.5) - 0.1, mix(tie[1], ty, 0.5) + 0.04], [tx - 0.1, ty]]) });
        stand(tx, ty, 0.62, (p) => {
          const skin = lerpColor(leaf, ink, 0.2);
          p.stroke(crest, 0.04, (c) => c.ellipse(0, 0.06, 1.0, 0.34, 0, 0, TAU));
          for (const [dx, dy] of [[-0.6, 0.2], [0.42, 0.28], [-0.5, -0.24], [0.46, -0.24]]) p.limb(skin, [[dx * 0.6, dy * 0.6], [dx * 1.25, dy * 1.25]], [0.12, 0.07]);
          p.limb(skin, [[0.4, -0.06], [0.76, -0.2]], [0.13, 0.16]);
          p.disc(inkOn(look, skin), 0.82, -0.25, 0.034, 0.042);
          p.ball(wood, 0, -0.06, 0.6, 0.34);
          p.ball(light(look, wood, 0.3), 0, -0.1, 0.24, 0.13);
          for (let k = 0; k < 6; k++) p.line(deep(look, wood, 0.45), 0.03, polar(0.25, k * 1.047, 0, -0.1), [Math.cos(k * 1.047) * 0.54, -0.07 + Math.sin(k * 1.047) * 0.3]);
        });
      }
    }

    // Reeds, lilies and dragonflies in the open water
    for (let bj = v0 - 1; bj <= v1 + 1; bj++) for (let bi = u0 - 1; bi <= u1 + 1; bi++) for (let n = 0; n < 10; n++) {
      const own = rolls(pondAt(bi, bj, n + 10), 6);
      const along = n % 2 === 0;
      const t = (Math.floor(n / 2) + own[0] * 0.6) * (ROUND / 5);
      const across = -0.86 + (own[1] - 0.5) * 0.5;
      const [x, y] = along ? at(bi * ROUND + t, bj * ROUND + across) : at(bi * ROUND + across, bj * ROUND + t);
      if (!inPicture(x, y, 2) || own[2] > 0.15 + pond) continue;
      if (own[3] < 0.5) stand(x, y, 0.56 + own[4] * 0.24, (p) => {
        p.stroke(crest, 0.03, (c) => c.ellipse(0, 0.02, 0.36, 0.1, 0, 0, TAU));
        const reed = deep(look, leaf, 0.24);
        for (const [k, [bx, h, lean]] of [[-0.16, 1.1, -0.2], [0.14, 1.3, 0.16], [0, 1.6, 0.05], [-0.06, 0.9, -0.4], [0.1, 0.84, 0.44]].entries()) {
          if (k < 3) {
            p.limb(reed, [[bx, 0], [bx + lean * 0.4, -h * 0.6], [bx + lean, -h]], [0.028, 0.024, 0.018]);
            p.limb(deep(look, wood, 0.36), [[bx + lean * 0.8, -h * 0.82], [bx + lean, -h]], [0.065, 0.06]);
          } else p.blob(light(look, reed, 0.2), [[bx - 0.05, 0], [bx + lean * 0.5 - 0.06, -h * 0.6], [bx + lean * 1.2, -h], [bx + lean * 0.5 + 0.06, -h * 0.5], [bx + 0.06, 0]]);
        }
      });
      else if (own[3] < 0.8) stand(x, y, 0.62 + own[4] * 0.2, (p) => {
        p.form(leaf, (c) => {
          c.moveTo(0, 0.02);
          c.ellipse(0, 0.02, 0.62, 0.24, 0, own[5] * 6, own[5] * 6 + 5.8);
          c.closePath();
        });
        for (const [r, count, color] of [[0.42, 7, petal], [0.28, 5, light(look, petal, 0.5)]] as const) for (let k = 0; k < count; k++) {
          const a = -Math.PI / 2 + (k - (count - 1) / 2) * (2.5 / count);
          p.poly(color, [[0, 0], polar(r * 0.66, a - 0.26), polar(r, a), polar(r * 0.66, a + 0.26)]);
        }
        p.ball(gold, 0, -0.08, 0.08);
      });
      else standing.push({ y: y + 1.2, draw: () => pen.at(x, y - 0.7, 0.66, (p) => { // a dragonfly
        const body = ring([near(look, 285, 0.5), near(look, 8, 0.5), pale], n);
        for (const s of [-1, 1]) for (const lift of [-0.42, -0.02]) p.form(withAlpha(pale, 0.66), (c) => c.ellipse(s * 0.38, lift * 0.55 + 0.02, 0.4, 0.09, s * (lift ? -0.42 : 0.12), 0, TAU), 0.012, ink);
        p.limb(body, [[0, -0.06], [0.02, 0.36], [0.1, 0.74]], [0.06, 0.042, 0.03]);
        p.ball(body, 0, -0.1, 0.085, 0.11);
        p.ball(body, 0, -0.27, 0.085);
        for (const s of [-1, 1]) p.disc(ink, s * 0.055, -0.3, 0.034);
      }, (own[4] - 0.5) * 1.6) });
    }
    standing.sort((a, b) => a.y - b.y);
    for (const { draw } of standing) draw();
    ctx.restore();

    function shadow2(p: Pen) {
      p.disc(withAlpha(ink, night ? 0.42 : 0.3), 0.06, 0, 0.56, 0.17, -0.1);
    }
  },
};
