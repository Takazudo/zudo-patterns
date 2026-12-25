import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ostrichSize', label: 'Ostrich Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'speed', label: 'Speed', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'jockeys', label: 'Jockeys', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const frac = (value: number) => value - Math.floor(value);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];

/** Where a leg or an arm bends: two bones of given length between two ends. `side` picks the way it bends. */
function joint(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const far = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1e-6;
  const reach = clamp(far, Math.abs(upper - lower) + 1e-3, upper + lower);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  const [ux, uy] = [(to[0] - from[0]) / far, (to[1] - from[1]) / far];
  return [from[0] + ux * along - uy * out, from[1] + uy * along + ux * out];
}

const lightness = (color: string) => contrastRatio(color, '#000000');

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
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  let [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  // A palette of equal colours gets black or white as its second tone.
  if (contrastRatio(pale, ink) < 2) [pale, ink] = night ? ['#ffffff', ink] : [pale, '#000000'];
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
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.98, 0.7, 0.84]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#2a2224', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp(Math.log(lightness(color) / lightness(ink)) / span);
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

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

/** Points along a smooth line, with a half width at each of them. */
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

/** Outline of an arm, a neck or a tail: half widths at each point, round ends */
const limbOf = (points: readonly Dot[], widths: readonly number[], steps = 6): Trace => (ctx) => {
  const spots = sampleLimb(points, widths, points.length < 3 ? 1 : steps);
  const last = spots.length - 1;
  const heading = spots.map((_, i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  spots.forEach(([x, y, w], i) => {
    const [px, py] = [x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w];
    if (i) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
  });
  const [x1, y1, w1] = spots[last];
  ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
  for (let i = last; i >= 0; i--) {
    const [x, y, w] = spots[i];
    ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
  }
  const [x0, y0, w0] = spots[0];
  ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
  ctx.closePath();
};

const blobOf = (points: readonly Dot[]): Trace => (ctx) => traceSmooth(ctx, points);

const ballOf = (x: number, y: number, rx: number, ry = rx, turn = 0): Trace => (ctx) => {
  ctx.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
};

const polyOf = (points: readonly Dot[]): Trace => (ctx) => {
  points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point)));
  ctx.closePath();
};

const boxOf = (x: number, y: number, w: number, h: number, r: number | number[] = 0): Trace => (ctx) => ctx.roundRect(x, y, w, h, r);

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
  /** One shape made of one or more outlines: the rim goes round all of them together. */
  form(color: string | CanvasGradient, traces: Trace | readonly Trace[], rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    const list = typeof traces === 'function' ? [traces] : traces;
    if (rim > 0) {
      // Round corners cost much and do not show on small things
      ctx.lineJoin = pixel < 60 ? 'bevel' : 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      for (const trace of list) {
        ctx.beginPath();
        trace(ctx);
        ctx.stroke();
      }
    }
    ctx.fillStyle = color;
    for (const trace of list) {
      ctx.beginPath();
      trace(ctx);
      ctx.fill();
    }
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, boxOf(x, y, w, h, r), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, polyOf(points), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, ballOf(x, y, rx, ry, turn), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.form(color, boxOf(x, y, w, h, r), 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.form(color, ballOf(x, y, rx, ry, turn), 0);
  }
  facet(color: string, ...points: Dot[]) {
    this.form(color, polyOf(points), 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point))));
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: string, width: number, x: number, y: number, r: number, from = 0, to = TAU) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: Trace) {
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
  clip(traces: Trace | readonly Trace[], draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    for (const trace of typeof traces === 'function' ? [traces] : traces) trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

// ── Ostriches, one unit tall, facing right, their ground at y = 0 ─────────

type Wing = 'tuck' | 'flap' | 'spread';
interface Run {
  /** The far foot, then the near foot */
  feet: readonly [Dot, Dot];
  /** How high the body hangs in the air */
  lift: number;
  /** Tilt of the body: positive dips the chest */
  lean: number;
  /** From the shoulder to the head */
  neck: readonly Dot[];
  /** Tilt of the head, and -1 when it looks back */
  nod: number;
  look?: -1;
  wing: Wing;
  open?: boolean;
}

const NECKS = {
  tall: [[0.17, -0.02], [0.27, -0.12], [0.25, -0.27], [0.3, -0.4]],
  reach: [[0.17, 0], [0.3, -0.06], [0.39, -0.17], [0.51, -0.24]],
  swan: [[0.17, 0], [0.31, -0.04], [0.3, -0.21], [0.35, -0.37]],
  low: [[0.17, 0.02], [0.32, 0.05], [0.43, -0.02], [0.56, -0.05]],
  back: [[0.17, -0.02], [0.3, -0.13], [0.24, -0.29], [0.13, -0.36]],
  proud: [[0.17, -0.02], [0.23, -0.16], [0.18, -0.3], [0.24, -0.42]],
} satisfies Record<string, readonly Dot[]>;

const RUNS: readonly Run[] = [
  // Full stride, both feet far apart
  { feet: [[-0.36, -0.12], [0.44, -0.08]], lift: 0.06, lean: 0.12, neck: NECKS.reach, nod: 0.1, wing: 'tuck' },
  // Pushes off, the other knee high
  { feet: [[0.26, -0.27], [-0.3, 0]], lift: 0.03, lean: -0.1, neck: NECKS.tall, nod: 0, wing: 'flap' },
  // One foot under the body, the other folded behind
  { feet: [[-0.3, -0.36], [0.06, 0]], lift: 0, lean: 0.05, neck: NECKS.swan, nod: 0.05, wing: 'tuck', open: true },
  // Flies: both feet off the ground behind
  { feet: [[-0.42, -0.22], [-0.24, -0.1]], lift: 0.1, lean: 0.2, neck: NECKS.low, nod: 0, wing: 'spread' },
  // Lands on a stiff leg
  { feet: [[-0.16, -0.3], [0.3, 0]], lift: 0.02, lean: -0.18, neck: NECKS.proud, nod: 0.15, wing: 'spread', open: true },
  // Looks back for the others
  { feet: [[-0.34, -0.04], [0.36, -0.2]], lift: 0.03, lean: 0, neck: NECKS.back, nod: 0.05, look: -1, wing: 'tuck' },
  // Low sprint
  { feet: [[0.4, -0.18], [-0.4, -0.03]], lift: -0.04, lean: 0.24, neck: NECKS.low, nod: 0.1, wing: 'flap' },
  // Hops over nothing at all
  { feet: [[0.22, -0.34], [0.34, -0.24]], lift: 0.12, lean: -0.22, neck: NECKS.tall, nod: -0.1, wing: 'spread', open: true },
  // Trots with a high knee
  { feet: [[-0.06, 0], [0.24, -0.32]], lift: 0.01, lean: -0.04, neck: NECKS.proud, nod: 0, wing: 'tuck' },
  // Skids with both feet in front
  { feet: [[0.42, 0], [0.3, 0]], lift: -0.07, lean: -0.28, neck: NECKS.back, nod: -0.1, wing: 'flap', open: true },
  // Long crossed step
  { feet: [[0.32, 0], [-0.34, -0.3]], lift: 0.01, lean: 0.08, neck: NECKS.swan, nod: 0.1, wing: 'flap' },
  // Leaps like a dancer
  { feet: [[-0.44, -0.3], [0.42, -0.26]], lift: 0.14, lean: -0.08, neck: NECKS.tall, nod: 0.1, wing: 'spread' },
  // Wobbles on one tired leg
  { feet: [[0.12, -0.2], [-0.02, 0]], lift: 0, lean: 0.1, neck: NECKS.reach, nod: 0.35, wing: 'tuck', open: true },
];
const STANDING: Run = { feet: [[0.1, 0], [-0.06, 0]], lift: 0.01, lean: 0, neck: NECKS.proud, nod: 0.1, wing: 'tuck' };
const HIDING: Run = { feet: [[0.13, 0], [-0.12, 0]], lift: 0.01, lean: 0.34, neck: [[0.17, 0.02], [0.3, 0.1], [0.37, 0.3], [0.37, 0.56]], nod: 1.5, wing: 'tuck' };
const SHOPPING: Run = { feet: [[0.12, 0], [-0.08, 0]], lift: 0, lean: 0.16, neck: [[0.17, 0], [0.3, -0.05], [0.37, -0.17], [0.44, -0.26]], nod: 0.35, wing: 'tuck' };

interface Bird {
  body: string;
  plume: string;
  skin: string;
  /** Lashes and hat */
  hat?: string;
}

const HIP_Y = -0.545;

function drawFoot(pen: Pen, color: string, [x, y]: Dot, turn: number) {
  pen.at(x, y, 1, (foot) => {
    foot.form(color, [limbOf([[-0.012, -0.022], [0.075, -0.014]], [0.02, 0.012]), limbOf([[-0.012, -0.022], [0.035, -0.006]], [0.016, 0.009])]);
    if (foot.pixel > 120) foot.disc(foot.look.ink, 0.08, -0.013, 0.012, 0.009);
  }, turn);
}

/** Thigh and shank, with the joint that bends backwards */
function drawLeg(pen: Pen, color: string, hip: Dot, foot: Dot) {
  const knee = joint(hip, foot, 0.255, 0.31, 1);
  const flying = clamp(-foot[1] * 3);
  pen.form(color, [limbOf([hip, between(hip, knee, 0.5), knee], [0.066, 0.046, 0.021], pen.pixel < 60 ? 2 : 6), limbOf([knee, foot], [0.02, 0.0165])]);
  if (pen.pixel > 150) for (const t of [0.35, 0.55, 0.75]) {
    const [x, y] = between(knee, foot, t);
    pen.line(deep(pen.look, color, 0.4), 0.006, [x - 0.012, y], [x + 0.012, y]);
  }
  drawFoot(pen, color, foot, foot[0] < 0 ? flying * 1.1 : -flying * 0.35);
}

/** Feathers that hang from a line, tips first swept back by the wind */
function drawFringe(pen: Pen, color: string, from: Dot, to: Dot, count: number, long: number, sweep: number) {
  const feather = (i: number) => {
    const t = i / (count - 1);
    const [x, y] = between(from, to, t);
    const grow = long * (0.75 + 0.35 * Math.sin(t * Math.PI) + 0.12 * (i % 2));
    const angle = Math.PI / 2 + sweep * (0.75 + 0.35 * (1 - t));
    const [ex, ey] = polar(grow, angle, x, y);
    return limbOf([[x, y], between([x, y], [ex, ey], 0.55), [ex, ey]], [long * 0.22, long * 0.26, long * 0.1], pen.pixel < 60 ? 2 : 6);
  };
  const shades = [light(pen.look, color, 0.09), color];
  const all = Array.from({ length: count }, (_, i) => i);
  // On small birds the feathers of one shade are one shape
  if (pen.pixel < 60) for (const odd of [0, 1]) pen.form(shades[odd], (c) => {
    for (const i of all) if (i % 2 === odd) feather(i)(c);
  }, pen.rim * 0.8);
  else for (const i of all) pen.form(shades[i % 2], feather(i), pen.rim * 0.8);
}

function drawBirdHead(pen: Pen, { skin, plume, hat }: Bird, x: number, y: number, nod: number, back: boolean, open: boolean, asleep = false) {
  const { look } = pen;
  pen.at(x, y, 1, (head) => {
    for (const a of [-2.3, -1.9, -1.55]) head.line(deep(look, skin, 0.6), 0.007, polar(0.035, a), polar(0.075, a - 0.15));
    const beak = near(look, 32, 0.62);
    if (open) head.form(beak, polyOf([[0.02, 0.012], [0.105, 0.045], [0.02, 0.032]]));
    head.form(beak, blobOf([[0.02, -0.018], [0.07, -0.012], [0.112, 0.006], [0.07, 0.014], [0.02, 0.016]]));
    head.form(skin, ballOf(0, 0, 0.047, 0.04, -0.1));
    if (head.pixel > 60) {
      if (asleep) head.arc(look.ink, 0.008, 0.012, -0.012, 0.015, 0.1 * Math.PI, 0.9 * Math.PI);
      else {
        head.ball(look.pale, 0.012, -0.012, 0.02, 0.021, 0, 0.006);
        head.disc(look.ink, 0.017, -0.011, 0.0115, 0.0135);
        if (head.pixel > 150) for (const a of [-2.2, -1.6, -1]) head.line(look.ink, 0.005, polar(0.021, a, 0.012, -0.012), polar(0.034, a, 0.012, -0.012));
      }
    }
    if (hat) {
      head.form(hat, [ballOf(-0.004, -0.036, 0.075, 0.014, -0.08), (c) => {
        c.moveTo(-0.044, -0.036);
        c.bezierCurveTo(-0.046, -0.1, 0.036, -0.105, 0.036, -0.044);
        c.closePath();
      }]);
      for (const [dx, dy] of [[-0.02, -0.056], [-0.034, -0.046], [-0.012, -0.044]]) head.disc(plume, dx, dy, 0.011);
    }
  }, nod, back);
}

interface Rider {
  shirt: string;
  sleeve: string;
  mark: string;
  cap: string;
  breeches: string;
  skin: string;
  hair: string;
  /** Pattern of the racing shirt, 0 to 7 */
  silk: number;
  act: 'crouch' | 'cling' | 'wave' | 'fly' | 'sulk';
}

const RIDES: Record<Rider['act'], { hip: Dot; neck: Dot; knee: Dot; toe: Dot; arms: readonly [Dot, Dot, Dot, Dot] }> = {
  // Elbow and hand of the far arm, then of the near arm
  crouch: { hip: [-0.02, -0.15], neck: [0.1, -0.27], knee: [0.09, -0.08], toe: [-0.02, 0.05], arms: [[0.17, -0.18], [0.24, -0.15], [0.14, -0.16], [0.23, -0.12]] },
  cling: { hip: [0.03, -0.15], neck: [0.13, -0.28], knee: [0.13, -0.05], toe: [0.03, 0.06], arms: [[0.22, -0.26], [0.3, -0.24], [0.2, -0.19], [0.29, -0.17]] },
  wave: { hip: [-0.02, -0.15], neck: [0, -0.32], knee: [0.09, -0.08], toe: [0, 0.05], arms: [[-0.08, -0.36], [-0.1, -0.47], [0.1, -0.22], [0.19, -0.16]] },
  // Holds on to the neck while the legs sail behind
  fly: { hip: [-0.06, -0.27], neck: [0.1, -0.28], knee: [-0.17, -0.31], toe: [-0.29, -0.29], arms: [[0.18, -0.26], [0.25, -0.2], [0.17, -0.22], [0.25, -0.15]] },
  sulk: { hip: [-0.04, -0.15], neck: [-0.05, -0.32], knee: [0.08, -0.12], toe: [0.04, 0.03], arms: [[0.03, -0.25], [-0.02, -0.21], [0.02, -0.2], [-0.05, -0.21]] },
};

function drawSilk(pen: Pen, body: Trace, { silk, mark, sleeve }: Rider, from: Dot, to: Dot) {
  const across = (t: number, s: number): Dot => {
    const [x, y] = between(from, to, t);
    const long = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
    return [x - ((to[1] - from[1]) / long) * s, y + ((to[0] - from[0]) / long) * s];
  };
  pen.clip(body, () => {
    if (silk === 0) for (const t of [0.1, 0.42, 0.74, 1.06]) pen.line(mark, 0.022, across(t, -0.08), across(t, 0.08));
    else if (silk === 1) for (let i = 0; i < 10; i++) pen.disc(i % 3 ? mark : sleeve, ...across((i % 5) * 0.25, (Math.floor(i / 5) - 0.5) * 0.055 + (i % 2) * 0.02), 0.013);
    else if (silk === 2) pen.facet(mark, across(-0.1, -0.1), across(0.55, 0), across(-0.1, 0.1));
    else if (silk === 3) for (const s of [-0.06, -0.02, 0.02, 0.06]) pen.line(s < 0 ? mark : sleeve, 0.016, across(-0.2, s), across(1.2, s));
    else if (silk === 4) {
      pen.facet(mark, across(0.5, -0.1), across(1.2, -0.1), across(1.2, 0.1), across(0.5, 0.1));
      pen.facet(sleeve, across(0.36, -0.1), across(0.5, -0.1), across(0.5, 0.1), across(0.36, 0.1));
    } else if (silk === 5) for (const t of [0, 0.36, 0.72, 1.08]) for (const s of [-0.05, 0, 0.05]) pen.facet(mark, across(t, s - 0.022), across(t + 0.17, s), across(t, s + 0.022), across(t - 0.17, s));
    else if (silk === 6) for (const t of [0.1, 0.45, 0.8]) pen.line(mark, 0.018, across(t + 0.15, -0.09), across(t - 0.08, 0), across(t + 0.15, 0.09));
    else pen.disc(mark, ...across(0.45, 0), 0.036);
  });
}

function drawRider(pen: Pen, rider: Rider, layer: 'back' | 'front', reach: Dot) {
  const { look } = pen;
  const { shirt, sleeve, mark, cap, breeches, skin, act } = rider;
  const ride = RIDES[act];
  const { hip, neck, knee, toe } = ride;
  const [e0, h0, e1, h1] = act === 'cling' ? [ride.arms[0], [reach[0] + 0.02, reach[1] - 0.02] as Dot, ride.arms[2], [reach[0] + 0.015, reach[1] + 0.03] as Dot] : ride.arms;
  const leg = (dx: number, dy: number) => {
    const [k, t]: [Dot, Dot] = [[knee[0] + dx, knee[1] + dy], [toe[0] + dx, toe[1] + dy]];
    pen.form(breeches, limbOf([hip, k, between(k, t, 0.6)], [0.037, 0.03, 0.022], pen.pixel < 60 ? 3 : 6));
    pen.form(look.ink, limbOf([between(k, t, 0.5), t, [t[0] + (act === 'fly' ? -0.03 : 0.04), t[1] + (act === 'fly' ? 0.03 : 0.006)]], [0.023, 0.021, 0.014], pen.pixel < 60 ? 3 : 6), pen.rim * 0.6, look.pale);
  };
  const arm = (elbow: Dot, hand: Dot) => {
    const shoulder = between(neck, hip, 0.12);
    pen.form(skin, ballOf(hand[0], hand[1], 0.02));
    pen.form(sleeve, limbOf([shoulder, elbow, between(elbow, hand, 0.85)], [0.028, 0.024, 0.018], pen.pixel < 60 ? 3 : 6));
  };
  if (layer === 'back') {
    arm(e0, h0);
    leg(0.03, 0.01);
    return;
  }
  leg(0, 0);
  const body = limbOf([between(neck, hip, -0.02), between(neck, hip, 0.5), hip], [0.04, 0.046, 0.04]);
  pen.form(shirt, body);
  if (pen.pixel > 90) drawSilk(pen, body, rider, neck, hip);
  const tilt = act === 'fly' ? 0.25 : act === 'sulk' ? -0.05 : 0.1;
  pen.at(neck[0] + 0.022, neck[1] - 0.056, 1, (head) => {
    head.form(rider.hair, ballOf(-0.018, 0.012, 0.038, 0.036));
    head.form(skin, ballOf(0.006, 0.006, 0.041, 0.043));
    if (head.pixel > 110) {
      const line = look.ink;
      head.disc(lerpColor(skin, near(look, 8, 0.6), 0.5), 0.018, 0.02, 0.009, 0.007);
      if (act === 'sulk') {
        head.arc(line, 0.006, 0.03, 0.034, 0.01, 1.15 * Math.PI, 1.85 * Math.PI);
        head.arc(line, 0.006, 0.026, 0, 0.008, 0.1 * Math.PI, 0.9 * Math.PI);
      } else {
        head.disc(line, 0.027, 0.002, 0.0055, 0.0075);
        if (act === 'fly' || act === 'cling') head.disc(line, 0.032, 0.025, 0.007, 0.01);
        else head.arc(line, 0.006, 0.026, 0.014, 0.012, 0.15 * Math.PI, 0.75 * Math.PI);
      }
    }
    head.form(cap, (c) => {
      c.moveTo(0.05, -0.012);
      c.bezierCurveTo(0.05, -0.072, -0.052, -0.076, -0.047, -0.002);
      c.closePath();
    });
    head.form(deep(look, cap, 0.35), limbOf([[0.03, -0.022], [0.066, -0.024]], [0.007, 0.005]));
    head.form(mark, ballOf(0, -0.062, 0.012));
  }, tilt);
  arm(e1, h1);
}

function drawOstrich(pen: Pen, bird: Bird, run: Run, rider: Rider | null, sweep: number, buried = false) {
  const { look } = pen;
  const { body, plume, skin } = bird;
  const { feet, lift, lean, neck, nod, wing } = run;
  const [cos, sin] = [Math.cos(lean), Math.sin(lean)];
  const y0 = -0.63 - lift;
  /** From the plane of the body to the plane of the ground */
  const out = ([x, y]: Dot): Dot => [x * cos - y * sin, y0 + x * sin + y * cos];
  const hip = out([0.01, 0.06]);
  const far = deep(look, skin, 0.28);
  drawLeg(pen, far, [hip[0] + 0.045, Math.min(hip[1], HIP_Y + 0.02)], feet[0]);
  const inBody = (draw: (pen: Pen) => void) => pen.at(0, y0, 1, draw, lean);
  inBody((p) => {
    // Tail plumes, then the far wing
    for (const [a, long] of [[-2.75, 0.17], [-2.5, 0.2], [-2.95, 0.16], [-2.25, 0.17]]) {
      const tip = polar(long, a - sweep * 0.16, -0.19, -0.03);
      p.form(plume, limbOf([[-0.17, -0.02], between([-0.17, -0.02], tip, 0.6), tip], [0.03, 0.044, 0.026], p.pixel < 60 ? 2 : 6), p.rim * 0.8);
    }
    if (wing === 'spread') drawWing(p, deep(look, body, 0.2), deep(look, plume, 0.12), 0.04, -0.75, sweep);
  });
  if (rider) inBody((p) => drawRider(p, rider, 'back', neck[1]));
  inBody((p) => {
    p.form(body, blobOf([[-0.24, -0.03], [-0.17, -0.115], [0, -0.135], [0.14, -0.1], [0.21, -0.02], [0.16, 0.06], [0.02, 0.09], [-0.16, 0.06]]));
    drawFringe(p, body, [0.14, 0.035], [-0.2, 0.02], 8, 0.14, sweep * 0.8 - lean);
  });
  drawLeg(pen, skin, [hip[0], Math.min(hip[1], HIP_Y + 0.03)], feet[1]);
  inBody((p) => {
    // Over the thigh
    drawFringe(p, body, [0.11, 0.0], [-0.17, -0.015], 7, 0.115, sweep * 0.8 - lean);
    p.form(body, blobOf([[-0.23, -0.04], [-0.16, -0.108], [0, -0.128], [0.14, -0.095], [0.2, -0.02], [0.1, 0.03], [-0.1, 0.03]]), 0);
    const line = limbOf(neck, [0.05, 0.036, 0.029, 0.026], p.pixel > 90 ? 6 : 4);
    p.form(skin, line);
    p.form(plume, limbOf([[0.14, -0.05], [0.2, -0.015], [0.19, 0.03]], [0.028, 0.034, 0.024], p.pixel < 60 ? 3 : 6), p.rim * 0.8);
    const [x, y] = neck[neck.length - 1];
    if (!buried) drawBirdHead(p, bird, x, y, nod - lean * 0.6, run.look === -1, run.open ?? false);
    if (wing === 'tuck') {
      p.form(light(look, body, 0.14), blobOf([[0.12, -0.075], [0.02, -0.1], [-0.12, -0.075], [-0.2, -0.005], [-0.08, 0.02], [0.06, 0]]), p.rim * 0.8);
      for (const [px, py] of [[-0.2, 0.012], [-0.16, 0.03], [-0.115, 0.036], [-0.225, -0.018]]) p.form(plume, limbOf([[px + 0.05, py - 0.02], [px, py]], [0.02, 0.024]), p.rim * 0.7);
    } else drawWing(p, light(look, body, 0.14), plume, -0.01, wing === 'flap' ? 0.1 : -0.55, sweep);
    if (rider) drawRider(p, rider, 'front', neck[1]);
  });
}

/** A short wing with long white plumes at its end */
function drawWing(pen: Pen, color: string, plume: string, x: number, turn: number, sweep: number) {
  pen.at(x, -0.07, 1, (wing) => {
    const quills = [0, 1, 2, 3, 4, 5].map((i) => {
      const a = Math.PI + 0.42 - i * 0.2;
      const tip = polar(0.25 + 0.03 * Math.sin(i * 1.9), a, 0, 0);
      return limbOf([polar(0.1, a), between(polar(0.1, a), tip, 0.6), tip], [0.026, 0.034, 0.018], wing.pixel < 60 ? 2 : 6);
    });
    for (const quill of quills) wing.form(plume, quill, wing.rim * 0.8);
    wing.form(color, blobOf([[0.03, 0], [-0.03, -0.055], [-0.13, -0.06], [-0.18, 0.005], [-0.12, 0.06], [-0.02, 0.045]]), wing.rim * 0.8);
    for (const [dx, dy] of [[-0.05, 0], [-0.1, -0.025], [-0.1, 0.025]]) wing.curve(plume, 0.007, [[dx + 0.02, dy - 0.016], [dx, dy], [dx + 0.02, dy + 0.016]]);
  }, -turn - sweep * 0.1);
}

function drawTortoise(pen: Pen, shell: string, skin: string, mark: string, scarf: string) {
  const { look } = pen;
  const leg = (x: number, to: number, color: string) => pen.form(color, limbOf([[x, -0.12], [to, -0.03]], [0.05, 0.042]));
  leg(-0.18, -0.26, deep(look, skin, 0.25));
  leg(0.16, 0.24, deep(look, skin, 0.25));
  pen.form(skin, limbOf([[0.2, -0.16], [0.36, -0.2], [0.42, -0.3]], [0.06, 0.046, 0.044]));
  pen.form(skin, ballOf(0.45, -0.32, 0.074, 0.058, -0.1));
  pen.form(scarf, [limbOf([[0.36, -0.26], [0.45, -0.22]], [0.024, 0.024]), limbOf([[0.37, -0.24], [0.24, -0.3], [0.12, -0.27]], [0.02, 0.022, 0.026])]);
  pen.form(skin, limbOf([[-0.28, -0.1], [-0.38, -0.08]], [0.03, 0.01]));
  const dome: Trace = (c) => {
    c.moveTo(-0.32, -0.09);
    c.bezierCurveTo(-0.3, -0.48, 0.26, -0.48, 0.3, -0.09);
    c.closePath();
  };
  pen.form(shell, dome);
  pen.clip(dome, () => {
    for (const [x, y] of [[-0.01, -0.29], [-0.19, -0.24], [0.17, -0.24]]) {
      pen.facet(mark, ...Array.from({ length: 6 }, (_, i) => polar(0.075, (i / 6) * TAU, x, y)));
      pen.facet(shell, ...Array.from({ length: 6 }, (_, i) => polar(0.042, (i / 6) * TAU, x, y)));
    }
    for (let i = -3; i < 4; i++) pen.disc(mark, i * 0.1, -0.1, 0.038);
  });
  pen.form(mark, limbOf([[-0.32, -0.08], [0.3, -0.08]], [0.026, 0.026]));
  leg(-0.13, -0.08, skin);
  leg(0.2, 0.32, skin);
  pen.disc(look.ink, 0.475, -0.335, 0.012, 0.015);
  pen.arc(look.ink, 0.01, 0.475, -0.315, 0.024, 0.1 * Math.PI, 0.75 * Math.PI);
}

function drawDust(pen: Pen, color: string, x: number, y: number, size: number, own: number) {
  const puffs = [[0, -0.02, 0.05], [-0.075, -0.035, 0.064], [-0.17, -0.025, 0.052], [-0.24, -0.055, 0.036], [-0.12, -0.085, 0.036], [-0.32, -0.02, 0.026]] as const;
  pen.form(color, puffs.map(([dx, dy, r], i) => ballOf(x + dx * size, y + dy * size, r * size * (0.85 + 0.3 * frac(own + i * 0.618)))), 0);
  if (pen.pixel > 200) for (const k of [0, 1, 2]) {
    const [dx, dy, r] = puffs[k];
    pen.arc(deep(pen.look, color, 0.22), 0.006, x + dx * size, y + dy * size, r * size * 0.62, 1.05 * Math.PI, 1.7 * Math.PI);
  }
}

// ── Stands, fence and crowd ─────────

interface Ground {
  look: Look;
  sky: string;
  sand: string;
  sandDeep: string;
  grass: string;
  level: (day: number, night: number) => number;
}

function drawFan(pen: Pen, x: number, y: number, size: number, own: readonly number[], jump: boolean) {
  const { look } = pen;
  const shirt = pick(look.brights, own[0]);
  const skin = pick(look.skins, own[1]);
  const coat = distinct(skin, [toned(look, shirt, 0.42), toned(look, shirt, 0.62), look.ink], 80);
  pen.at(x, y - (jump ? 0.25 * size : 0), size, (fan) => {
    const small = fan.pixel < 16;
    if (!small && own[2] > 0.45) for (const s of own[2] > 0.72 ? [-1, 1] : [1]) fan.form(coat, limbOf([[s * 0.25, 0.1], [s * 0.42, -0.2], [s * 0.38, -0.62]], [0.1, 0.09, 0.08]), 0);
    fan.form(coat, (c) => c.roundRect(-0.36, 0, 0.72, 1.1, 0.3), 0);
    fan.form(skin, ballOf(0, -0.24, 0.25, 0.28), 0);
    fan.form(pick(look.hairs, own[3]), (c) => {
      c.arc(0, -0.28, 0.28, Math.PI * 0.98, Math.PI * 2.02);
      c.closePath();
    }, 0);
    if (small) return;
    if (own[4] > 0.6) {
      const hat = distinct(coat, [pick(look.brights, own[5]), look.pale, look.ink], 80);
      fan.form(hat, [ballOf(0, -0.36, 0.42, 0.09), (c) => {
        c.arc(0, -0.38, 0.25, Math.PI, TAU);
        c.closePath();
      }], 0);
    }
    if (fan.pixel > 24) {
      for (const s of [-1, 1]) fan.disc(look.ink, s * 0.09, -0.2, 0.035);
      fan.arc(look.ink, 0.04, 0, -0.14, 0.08, 0.15 * Math.PI, 0.85 * Math.PI);
    }
    if (own[2] > 0.88) {
      fan.line(look.ink, 0.05, [0.38, -0.5], [0.42, -1.3]);
      fan.facet(pick(look.brights, own[5]), [0.42, -1.3], [0.98, -1.12], [0.42, -0.92]);
    }
  });
}

/** One stand of the grandstand, `wide` long, with its floor at y = 0 */
function drawStand(pen: Pen, ground: Ground, wide: number, tall: number, kind: number, own: readonly number[], fans: Rand) {
  const { look, level } = ground;
  const main = toned(look, pick(look.brights, own[0]), level(0.52, 0.42));
  const other = distinct(main, [look.pale, toned(look, pick(look.brights, own[1]), 0.8)], 90);
  const wall = toned(look, pick(look.brights, own[2]), level(0.74, 0.3));
  const dark = deep(look, wall, 0.35);
  pen.flat(dark, 0, -tall, wide, tall);
  const rows = 2;
  const step = (tall * 0.6) / rows;
  const floor = -0.085;
  const size = 0.043;
  for (let r = rows - 1; r >= 0; r--) {
    const y = floor - step * r;
    const count = Math.floor(wide / 0.06);
    for (let i = 0; i < count; i++) {
      const o = rolls(fans, 7);
      if (o[6] < 0.93) drawFan(pen, ((i + 0.5 + (r % 2 ? 0.2 : -0.2)) / count) * wide, y - step * 0.42, size, o, o[4] > 0.8);
    }
    pen.flat(r % 2 ? wall : light(look, wall, 0.25), 0, y - step * 0.2, wide, step * 0.24);
  }
  for (const x of [0, wide]) pen.flat(look.ink, x - 0.006, -tall, 0.012, tall);
  // The roof
  if (kind === 0) {
    const n = Math.max(4, Math.round(wide / 0.075));
    pen.flat(main, -0.02, -tall - 0.055, wide + 0.04, 0.06);
    for (let i = 0; i < n; i++) pen.form(i % 2 ? main : other, (c) => {
      const [x0, w] = [-0.02 + ((wide + 0.04) * i) / n, (wide + 0.04) / n];
      c.moveTo(x0 + (i / n - 0.5) * -0.05, -tall - 0.055);
      c.lineTo(x0 + w + ((i + 1) / n - 0.5) * -0.05, -tall - 0.055);
      c.lineTo(x0 + w, -tall + 0.005);
      c.arc(x0 + w / 2, -tall + 0.005, w / 2, 0, Math.PI);
      c.closePath();
    });
  } else if (kind === 1) {
    pen.poly(main, [[-0.03, -tall + 0.01], [wide * 0.5, -tall - 0.095], [wide + 0.03, -tall + 0.01]]);
    pen.clip(polyOf([[-0.03, -tall + 0.01], [wide * 0.5, -tall - 0.095], [wide + 0.03, -tall + 0.01]]), () => {
      for (let i = 0; i < 9; i += 2) pen.facet(other, [wide * 0.5, -tall - 0.11], [-0.03 + ((wide + 0.06) * i) / 9, -tall + 0.02], [-0.03 + ((wide + 0.06) * (i + 1)) / 9, -tall + 0.02]);
    });
    pen.line(look.ink, 0.007, [wide * 0.5, -tall - 0.095], [wide * 0.5, -tall - 0.15]);
    pen.poly(other, [[wide * 0.5, -tall - 0.15], [wide * 0.5 + 0.07, -tall - 0.13], [wide * 0.5, -tall - 0.108]]);
  } else {
    pen.box(main, -0.02, -tall - 0.03, wide + 0.04, 0.045, 0.012);
    for (let i = 0; i < 6; i++) pen.form(i % 2 ? other : main, ballOf(((i + 0.5) / 6) * wide, -tall - 0.042, wide / 13));
    pen.box(other, -0.02, -tall - 0.03, wide + 0.04, 0.026, 0.01);
  }
}

function drawBunting(pen: Pen, colors: readonly string[], from: Dot, to: Dot, sag: number, shift: number) {
  const { look } = pen;
  const at = (t: number): Dot => [mix(from[0], to[0], t), mix(from[1], to[1], t) + 4 * sag * t * (1 - t)];
  const count = Math.max(3, Math.round((to[0] - from[0]) / 0.045));
  for (let i = 0; i < count; i++) {
    const [a, b] = [at((i + 0.1) / count), at((i + 0.9) / count)];
    pen.poly(nth(colors, i + shift), [a, b, [(a[0] + b[0]) / 2, Math.max(a[1], b[1]) + 0.042]]);
  }
  pen.curve(look.ink, 0.005, [0, 0.25, 0.5, 0.75, 1].map(at));
}

// scheme-mode: semantic — sand in a warm hue, silks and stands in all colours, bodies near the dark end
export const ostrichRaceDay: PatternGenerator = {
  name: 'ostrich-race-day',
  displayName: 'Ostrich Race Day',
  description:
    'Ostriches race past the grandstand with endless legs and feather skirts while jockeys in patterned silks cling to their necks. One bird runs the wrong way, one hides its head, one stops to try on a hat, and a tortoise is in the lead. Dust, bunting, crowds.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ostrichSize = getParam(options, paramDefs, 'ostrichSize');
    const speed = getParam(options, paramDefs, 'speed');
    const jockeys = getParam(options, paramDefs, 'jockeys');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 8);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const level = (day: number, dark: number) => (night ? dark : day);
    // Birds shrink more slowly than the slider grows, so legs and faces stay readable.
    const short = Math.min(width, height) / getOversampleScale(options);
    const unit = Math.max(short / granularity ** 0.62, Math.min(short, 84));
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.0045);

    const sand = near(look, 38, level(0.86, 0.4));
    const ground: Ground = { look, sky: near(look, 205, level(0.86, 0.2)), sand, sandDeep: deep(look, sand, level(0.16, 0.25)), grass: near(look, 135, level(0.56, 0.36)), level };
    const dust = light(look, sand, level(0.72, 0.4));
    const coats = [285, 25, 215, 350, 150].map((hue) => near(look, hue, level(0.2, 0.62)));
    const skins = [8, 350, 28, 205].map((hue) => near(look, hue, level(0.62, 0.78)));
    const plume = lerpColor(pale, near(look, 45, 0.9), 0.1);

    const S = ostrichSize;
    const band = 0.33 + 0.48 * S;
    const shift = (scene[0] - 0.5) * 0.16;
    const first = Math.floor((-h - shift) / band) - 1;
    const last = Math.ceil((h - shift) / band) + 1;
    const bands = Array.from({ length: last - first + 1 }, (_, k) => {
      const top = shift + (first + k - 0.5) * band;
      return { j: first + k, top, fence: top + 0.3, track: band - 0.3 };
    }).filter(({ top }) => top < h + 0.25 && top + band + 0.05 > -h);
    for (const { j, top, fence, track } of bands) {
      // ── Sky, trees and stands
      pen.flat(ground.sky, -w, top, w * 2, 0.32);
      const block = 0.62;
      const slide = rolls(place(1, j), 1)[0];
      for (let i = Math.floor(-w / block - slide) - 1; (i + slide) * block < w + 0.1; i++) {
        const own = rolls(place(2, j, i), 8);
        const x = (i + slide) * block;
        const wide = block * (0.6 + own[3] * 0.16);
        if (x + block < -w) continue;
        for (const k of [0, 1, 2]) {
          const tx = x + wide + 0.03 + k * (block - wide) * 0.36;
          const r = 0.05 + frac(own[4] * (k + 2) * 3.3) * 0.035;
          pen.flat(deep(look, ground.grass, 0.5), tx - 0.006, fence - 0.12, 0.012, 0.12);
          pen.ball(k % 2 ? ground.grass : light(look, ground.grass, 0.16), tx, fence - 0.1 - r, r, r * 1.35);
        }
        pen.at(x, fence, 1, (stand) => drawStand(stand, ground, wide, 0.165 + own[5] * 0.02, Math.floor(own[6] * 3), own, place(3, j, i)));
      }
      // ── Track
      pen.flat(sand, -w, fence - 0.01, w * 2, track + 0.03);
      pen.flat(ground.sandDeep, -w, fence - 0.01, w * 2, 0.03);
      for (const t of [0.42, 0.72]) for (let x = Math.floor(-w / 0.2) * 0.2; x < w; x += 0.2) pen.flat(light(look, sand, 0.55), x + t * 0.3, fence + track * t, 0.12, 0.007);
      for (let i = Math.floor(-w / 0.09); i * 0.09 < w; i++) {
        const own = rolls(place(4, j, i), 3);
        pen.disc(ground.sandDeep, (i + own[0]) * 0.09, fence + 0.05 + own[1] * (track - 0.06), 0.005 + own[2] * 0.008, 0.003);
      }
      const post = 0.36;
      pen.flat(pale, -w, fence - 0.075, w * 2, 0.014);
      pen.flat(pale, -w, fence - 0.035, w * 2, 0.012);
      for (let i = Math.floor(-w / post) - 1; i * post < w; i++) {
        drawBunting(pen, brights.map((color) => toned(look, color, level(0.55, 0.66))), [i * post, fence - 0.1], [(i + 1) * post, fence - 0.1], 0.026, i * 3);
        pen.box(pale, i * post - 0.009, fence - 0.115, 0.018, 0.125, 0.006);
      }
    }
    // ── Birds: a far lane and a near lane, in front of all stands
    for (const { j, top, fence, track } of bands) {
      const way = wrapIndex(j + Math.floor(scene[1] * 2), 2) ? 1 : -1;
      for (const lane of [0, 1]) {
        const size = (lane ? 0.475 : 0.4) * S;
        const base = lane ? top + band - 0.03 : fence + track * 0.55;
        const step = size * 0.96;
        const move = rolls(place(5, j, lane), 2);
        for (const pass of ['ground', 'bird']) for (let i = Math.floor(-w / step) - 2; (i - 1) * step < w; i++) {
          const own = rolls(place(6, j, lane, i), 22);
          const x = (i + move[0] + (own[0] - 0.5) * 0.26) * step;
          if (x < -w - size * 0.7 || x > w + size * 0.7) continue;
          const y = base + (own[1] - 0.5) * 0.03;
          if (y - size * 1.5 > h || y + size * 0.1 < -h) continue;
          const act = wrapIndex(i * 5 + lane * 7 + j * 3 + Math.floor(scene[2] * 17), 17);
          const cloth = [pick(brights, own[2]), pick(brights, own[3]), pick(brights, own[4]), pick(brights, own[5])];
          const shirt = toned(look, cloth[0], level(0.56, 0.6));
          const skin = pick(look.skins, own[6]);
          const rider: Rider = {
            shirt,
            sleeve: distinct(shirt, [toned(look, cloth[1], 0.72), toned(look, cloth[2], 0.4), pale, ink], 80),
            mark: distinct(shirt, [toned(look, cloth[2], 0.76), pale, ink], 90),
            cap: distinct(skin, [toned(look, cloth[3], 0.5), toned(look, cloth[1], 0.42), ink], 80),
            breeches: distinct(skin, [pale, toned(look, cloth[3], 0.4)], 60),
            skin,
            hair: pick(look.hairs, own[7]),
            silk: Math.floor(own[8] * 8),
            act: own[9] < 0.4 ? 'crouch' : own[9] < 0.62 ? 'cling' : own[9] < 0.8 ? 'wave' : 'fly',
          };
          const bird: Bird = { body: pick(coats, own[10]), plume, skin: pick(skins, own[11]) };
          const riding = own[12] < jockeys;
          const facing = way * (act === 16 ? -1 : 1);
          const fast = act < 13 || act === 16;
          if (pass === 'ground') {
            pen.disc(ground.sandDeep, x, y + 0.004, size * (fast ? 0.34 : 0.26), size * 0.032);
            if (fast) {
              const streaks = Math.round(1 + speed * 4);
              for (let k = 0; k < streaks; k++) {
                const [a, b] = [frac(own[13] + k * 0.618), frac(own[14] + k * 0.382)];
                const from = x - facing * size * (0.3 + a * 0.14);
                pen.line(k % 2 ? light(look, sand, 0.7) : ground.sandDeep, 0.007, [from, y - size * (0.16 + 0.75 * ((k + b * 0.6) / streaks))], [from - facing * size * (0.6 * speed * (0.4 + b)), y - size * (0.16 + 0.75 * ((k + b * 0.6) / streaks))]);
              }
            }
            continue;
          }
          if (act === 15) {
            pen.at(x, y, size * 0.72, (p) => {
              drawTortoise(p, near(look, 130, level(0.42, 0.5)), near(look, 60, level(0.66, 0.74)), near(look, 45, 0.76), near(look, 5, 0.55));
              if (riding) p.at(-0.03, -0.24, 0.8, (r) => {
                drawRider(r, { ...rider, act: 'wave' }, 'back', [0, 0]);
                drawRider(r, { ...rider, act: 'wave' }, 'front', [0, 0]);
              });
            }, 0, way < 0, 0.012);
            continue;
          }
          pen.at(x, y, size, (p) => {
            if (fast) {
              const run = RUNS[act === 16 ? Math.floor(own[15] * 5) : act];
              if (speed > 0.15) drawDust(p, dust, -0.24 - 0.1 * speed, 0.01, 0.35 + speed * 1.35, own[16]);
              const haste = speed - 0.75;
              const step = ([fx, fy]: Dot): Dot => [fx * (1 + haste * (haste < 0 ? 1 : 0.5)), fy * (1 + haste * 0.8)];
              drawOstrich(p, bird, { ...run, feet: [step(run.feet[0]), step(run.feet[1])], lean: run.lean * (0.45 + 0.7 * speed) + haste * 0.35, lift: run.lift * (0.5 + 0.6 * speed) }, riding ? rider : null, speed * 0.95);
              if (act === 16) for (const [k, a] of [[0, -0.9], [1, -1.3], [2, -1.7]]) p.line(ink, 0.012, polar(0.1, a, 0.36, -1.05 + k * 0.01), polar(0.16, a, 0.36, -1.05 + k * 0.01));
            } else if (act === 13) {
              drawOstrich(p, bird, HIDING, riding ? { ...rider, act: 'sulk' } : null, 0.1, true);
              p.form(ground.sandDeep, blobOf([[0.17, 0.02], [0.24, -0.06], [0.33, -0.11], [0.42, -0.08], [0.52, 0.02], [0.34, 0.035]]));
              for (const [dx, dy] of [[0.26, -0.02], [0.36, -0.05], [0.42, -0.01]]) p.disc(dust, dx, dy, 0.012, 0.008);
            } else {
              // A hat stand in the middle of the track
              const hats = [0, 1, 2].map((k) => toned(look, nth(brights, k + own[17] * 7), 0.56));
              p.line(ink, 0.016, [0.62, 0], [0.62, -0.92]);
              p.line(ink, 0.016, [0.52, 0], [0.62, -0.05], [0.72, 0]);
              for (const [k, hx, hy] of [[0, 0.55, -0.78], [1, 0.7, -0.6], [2, 0.62, -0.95]]) {
                p.line(ink, 0.012, [0.62, hy + 0.06], [hx, hy + 0.02]);
                p.form(hats[k], [ballOf(hx, hy + 0.02, 0.085, 0.018), (c) => {
                  c.arc(hx, hy + 0.016, 0.05, Math.PI, TAU);
                  c.closePath();
                }]);
                p.disc(plume, hx + 0.03, hy + 0.004, 0.014);
              }
              drawOstrich(p, { ...bird, hat: hats[Math.floor(own[18] * 3)] }, SHOPPING, riding ? { ...rider, act: 'sulk' } : null, 0.15);
            }
          }, 0, facing < 0, 0.011);
        }
      }
      // ── Hedge in front, where the next stand begins
      const hem = top + band;
      pen.form(ground.grass, (c) => {
        c.moveTo(-w - 0.1, hem + 0.022);
        for (let i = Math.floor(-w / 0.07) - 1; i * 0.07 < w + 0.1; i++) c.arc((i + 0.5) * 0.07, hem + 0.012, 0.038, Math.PI, TAU);
        c.lineTo(w + 0.1, hem + 0.022);
        c.closePath();
      });
    }
    ctx.restore();
  },
};
