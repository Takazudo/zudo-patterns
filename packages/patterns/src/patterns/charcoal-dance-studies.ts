import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, paperGrain, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'figureSize', label: 'Figure Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'smudge', label: 'Smudge', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'movement', label: 'Movement', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const span = (count: number) => Array.from({ length: count }, (_, i) => i);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const lightness = (color: string) => contrastRatio(color, '#000000');
/** The same number between 0 and 1 for the same place, for a hand that is never quite steady */
const grit = (i: number, k: number) => {
  const value = Math.sin(i * 127.1 + k * 311.7) * 43758.5453;
  return value - Math.floor(value);
};

/**
 * Pixels per drawing unit, when a unit is `share` of the picture's short side.
 * Figures shrink more slowly than the granularity grows and hardly below `smallest`
 * pixels. The backing scale is taken out here, so the oversample law is `none`.
 */
function unitOf(options: PatternOptions, granularity: number, share: number, smallest: number): number {
  const full = (Math.min(options.width, options.height) / getOversampleScale(options)) * share;
  return Math.max(full / (granularity > 1 ? granularity ** 0.68 : granularity), Math.min(full * 0.72, smallest));
}

interface Look {
  /** Toned paper */
  paper: string;
  coal: string;
  /** Where the rubber took the tone away, and white chalk */
  light: string;
  /** The one colour of the picture */
  chalk: string;
}

function through(ctx: Ctx, points: readonly Dot[], closed: boolean) {
  const n = points.length;
  const at = (i: number) => (closed ? points[wrapIndex(i, n)] : points[clamp(i, 0, n - 1)]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

interface Spot {
  x: number;
  y: number;
  w: number;
  /** Direction across the line */
  nx: number;
  ny: number;
  t: number;
}

/** Points along a smooth line, with a width and the direction across at each of them */
function sample(points: readonly Dot[], widths: readonly number[], steps: number): Spot[] {
  const at = <T,>(list: readonly T[], i: number) => list[clamp(i, 0, list.length - 1)];
  const raw: [number, number, number][] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [at(points, i - 1), at(points, i), at(points, i + 1), at(points, i + 2)];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const spline = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
      raw.push([spline(0), spline(1), mix(at(widths, i), at(widths, i + 1), t)]);
    }
  }
  const last = points.length - 1;
  raw.push([points[last][0], points[last][1], at(widths, last)]);
  return raw.map(([x, y, w], i) => {
    const [a, b] = [raw[Math.max(0, i - 1)], raw[Math.min(raw.length - 1, i + 1)]];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const long = Math.hypot(dx, dy) || 1;
    return { x, y, w, nx: -dy / long, ny: dx / long, t: i / (raw.length - 1) };
  });
}
const sideOf = (spots: readonly Spot[], by: number): Dot[] => spots.map(({ x, y, w, nx, ny }) => [x + nx * w * by, y + ny * w * by]);
const hull = (spots: readonly Spot[]): Dot[] => [...sideOf(spots, 1), ...sideOf(spots, -1).reverse()];

/** A stick of charcoal, a finger and a rubber */
class Coal {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly smudge: number,
    readonly movement: number,
  ) {}
  at(x: number, y: number, size: number, draw: (coal: Coal) => void, turn = 0, mirror = false) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Coal(ctx, this.look, this.pixel * size, this.smudge, this.movement));
    ctx.restore();
  }
  fill(color: string, shape: readonly Dot[], smooth = true) {
    const { ctx } = this;
    ctx.fillStyle = color;
    ctx.beginPath();
    if (smooth) through(ctx, shape, true);
    else for (const point of shape) ctx.lineTo(...point);
    ctx.fill();
  }
  /**
   * The long side of the stick: a broad mark that the tooth of the paper breaks up.
   * A firm mark is solid with bare specks, a light one is only specks.
   */
  side(path: readonly Dot[], width: number | readonly number[], color: string, press = 0.7) {
    const { ctx, look, pixel } = this;
    const spots = sample(path, typeof width === 'number' ? [width] : width, path.length > 5 ? 3 : 5);
    const grain = 1.35 / pixel;
    const firm = press > 0.55;
    if (firm) this.fill(color, hull(spots), false);
    const seed = Math.round((path[0][0] * 3 + path[0][1] + spots[1].w * 7) * 997);
    const share = firm ? (1 - press) * 0.62 + 0.03 : press * 0.42;
    ctx.fillStyle = firm ? look.paper : color;
    ctx.beginPath();
    for (let i = 1; i < spots.length; i++) {
      const [a, b] = [spots[i - 1], spots[i]];
      const long = Math.hypot(b.x - a.x, b.y - a.y);
      const wide = (a.w + b.w) * 1.04;
      const count = Math.min(900, ((long * wide) / (grain * grain * 2.2)) * share);
      const turn = Math.atan2(b.y - a.y, b.x - a.x);
      const [c, d] = [Math.cos(turn), Math.sin(turn)];
      for (let k = 0; k < count; k++) {
        const [u, v] = [grit(k, seed + i), grit(k + 0.5, seed + i * 3)];
        // Bare paper shows most along the rims
        const across = firm && k % 3 === 0 ? (v < 0.5 ? -1 : 1) * (0.9 + v * 0.14) : v * 2 - 1;
        const w = mix(a.w, b.w, u) * across;
        const [x, y] = [mix(a.x, b.x, u) + a.nx * w, mix(a.y, b.y, u) + a.ny * w];
        const [l, h] = [grain * (0.6 + grit(k, 3) * 1.5), grain * (0.45 + grit(k, 5) * 0.6)];
        ctx.moveTo(x - c * l, y - d * l);
        ctx.lineTo(x + d * h, y - c * h);
        ctx.lineTo(x + c * l, y + d * l);
        ctx.lineTo(x - d * h, y + c * h);
      }
    }
    ctx.fill();
  }
  /** The sharp edge of the stick: a line that swells where the weight is */
  line(path: readonly Dot[], width: number, color = this.look.coal, from = 0.25, to = 0.3) {
    const least = 0.55 / this.pixel;
    const spots = sample(path, [Math.max(width * from, least), Math.max(width * 0.5, least), Math.max(width * 0.42, least), Math.max(width * to, least)], path.length > 6 ? 2 : 4).map((spot): Spot => ({ ...spot, w: Math.max(least, width * 0.5 * mix(from, to, spot.t) + width * 0.5 * Math.sin(Math.PI * spot.t) ** 0.7) }));
    this.fill(color, hull(spots), false);
  }
  /** A finger that rubs the black into the paper */
  rub(path: readonly Dot[], width: number, color: string, strength = 1) {
    const { ctx } = this;
    const layers = Math.round(clamp((width * this.pixel) / 5, 5, 16));
    ctx.strokeStyle = withAlpha(color, clamp((0.5 * strength * this.smudge) / layers));
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const i of span(layers)) {
      ctx.lineWidth = width * mix(2.4, 0.35, (i / layers) ** 0.8);
      ctx.beginPath();
      through(ctx, path, false);
      ctx.stroke();
    }
  }
  /** Rubbed shadow on the floor, soft on all sides */
  pool(x: number, y: number, wide: number, strength = 1) {
    const { ctx, look, smudge, pixel } = this;
    const layers = Math.round(clamp((wide * pixel) / 9, 6, 14));
    ctx.fillStyle = withAlpha(look.coal, clamp((1.1 * strength * (0.4 + smudge * 0.6)) / layers));
    for (const i of span(layers)) {
      const size = wide * mix(1.35, 0.3, i / layers);
      ctx.beginPath();
      ctx.ellipse(x, y, size, 0.012 + size * 0.13, 0, 0, TAU);
      ctx.fill();
    }
  }
  /** Where the rubber went over a line, some of the line stays */
  erase(path: readonly Dot[], width: number) {
    for (const [wide, alpha] of [[0.66, 0.1], [0.5, 0.12], [0.32, 0.14]] as const) this.fill(withAlpha(this.look.light, alpha), hull(sample(path, [width * wide * 0.5, width * wide, width * wide * 0.9, width * wide * 0.4], 4)), false);
  }
}

// ── The body. One unit is the height of a grown person, who stands on y = 0. ─────────

type Cloth = 'coal' | 'chalk' | 'light';

interface Wear {
  /** How much black is rubbed into the skin, 0 to 0.6 */
  skin: number;
  top: Cloth;
  low: Cloth;
  /** 0.85 is slim, 1.5 is stout */
  build: number;
  /** trousers, tights with shorts, or a skirt of some length (0 to 1) */
  legs: 'trousers' | 'tights' | number;
  sleeve: number;
  hair: 'bun' | 'short' | 'bald' | 'curls' | 'tail' | 'plait' | 'scarf' | 'hat';
  /** White hair */
  old?: boolean;
  child?: boolean;
}

interface Pose {
  hip: Dot;
  neck: Dot;
  /** Far one first */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  /** Looks to the left, to us or to the right */
  face?: -1 | 0 | 1;
  nod?: number;
  /** Direction of the toes, as an angle; standing flat when it is left out */
  toes?: readonly [number | null, number | null];
  /** Direction of the hands; along the arm when it is left out */
  palms?: readonly [number | null, number | null];
  /** Size of the hands */
  grip?: number;
  /** Where the skirt flies, -1 to 1, and how far it opens */
  swing?: number;
  flare?: number;
}

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.998);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

const clothColor = ({ look }: Coal, cloth: Cloth) => (cloth === 'coal' ? lerpColor(look.coal, look.paper, 0.14) : cloth === 'chalk' ? look.chalk : look.light);

/** A shape that is laid in with the side of the stick, shaded on one side and caught by two lines */
function mass(c: Coal, path: readonly Dot[], widths: readonly number[], color: string, weight = 1, shadow = 0.5) {
  const { look } = c;
  const spots = sample(path, widths, 5);
  c.fill(lerpColor(look.paper, color, 0.82), hull(spots), false);
  c.side(path, widths.map((w) => w * 0.96), color, 0.72);
  const dark = lightness(color) < lightness(look.paper) * 0.5;
  // Shadow along the right side
  const shade = sample(path, widths, 3).map(({ x, y, w, nx, ny }): Dot => {
    const right = nx > 0 || (Math.abs(nx) < 0.3 && ny > 0) ? 1 : -1;
    return [x + nx * w * 0.55 * right, y + ny * w * 0.55 * right];
  });
  c.side(shade, widths.map((w) => w * 0.42)[0], dark ? withAlpha(look.coal, 0.9) : withAlpha(look.coal, shadow), dark ? 0.8 : 0.4);
  if (dark) c.side(shade.map(([x, y]): Dot => [x - widths[0] * 0.9, y]), widths[0] * 0.14, withAlpha(look.light, 0.5), 0.3);
  const heavy = 0.0125 * weight;
  c.line(sideOf(spots, 1.02), heavy);
  c.line(sideOf(spots, -1.02), heavy * 0.7);
  // A second try, a little beside the first one
  c.line(sideOf(spots, 1.02).slice(2, -1).map(([x, y]): Dot => [x + 0.012, y + 0.008]), 0.005, withAlpha(look.coal, 0.6), 0.1, 0.1);
}

const skinColor = ({ look }: Coal, skin: number) => lerpColor(lerpColor(look.paper, look.light, 0.72), look.coal, skin);

function skinLimb(c: Coal, path: readonly Dot[], widths: readonly number[], skin: number) {
  const { look } = c;
  const spots = sample(path, widths, 5);
  c.fill(skinColor(c, skin), hull(spots), false);
  c.side(sideOf(spots, 0.5).filter((_, i) => i % 3 === 0 || i === spots.length - 1), widths[0] * 0.34, withAlpha(look.coal, 0.4), 0.3);
  c.line(sideOf(spots, 1), 0.0095);
  c.line(sideOf(spots, -1), 0.007);
}

/** A hand with its fingers. It points along the x axis and is about one unit long. */
function hand(c: Coal, x: number, y: number, size: number, turn: number, skin: number, open: number, mirror = false) {
  c.at(x, y, size, (h) => {
    const { look } = h;
    const tone = skinColor(h, skin);
    const line = Math.max(0.05, 0.9 / h.pixel);
    const fingers = [[-0.17, -0.42, 0.56], [-0.06, -0.14, 0.66], [0.06, 0.1, 0.62], [0.17, 0.36, 0.5]] as const;
    const joints = [...fingers.map(([side, spread, long]): Dot[] => {
      const a = spread * open;
      const root: Dot = [0.42, side];
      const knuckle = polar(long * 0.5, a, ...root);
      return [root, knuckle, polar(long * 0.52, a + (0.34 - open * 0.3) * (side > 0 ? 1 : 0.7), ...knuckle)];
    }), [[0.12, -0.18], [0.3, -0.42 - open * 0.08], [0.52, -0.56 - open * 0.12]] as Dot[]];
    for (const joint of joints) h.fill(h.pixel > 26 ? look.coal : tone, hull(sample(joint, [0.105 + line * 0.5, 0.09 + line * 0.5, 0.05 + line * 0.5], 3)), false);
    const palm: Dot[] = [[-0.08, -0.13], [0.16, -0.2], [0.44, -0.23], [0.5, 0], [0.44, 0.23], [0.16, 0.2], [-0.08, 0.13]];
    h.fill(look.coal, palm.map(([px, py]): Dot => [px * 1.02, py * (1 + line * 2.6)]));
    for (const joint of joints) h.fill(tone, hull(sample(joint, [0.105, 0.09, 0.05], 3)), false);
    h.fill(tone, palm);
    if (h.pixel > 60) {
      // The gaps between the fingers run on into the back of the hand
      for (const side of [-0.11, 0.01, 0.12]) h.line([[0.52, side * 1.1], [0.4, side], [0.26, side * 0.8]], line * 0.62, look.coal, 0.9, 0.1);
    }
  }, turn, mirror);
}

function drawHead(c: Coal, wear: Wear, face: number) {
  const { look } = c;
  const { skin, hair, old = false } = wear;
  const tone = skinColor(c, skin);
  const dark = old ? lerpColor(look.light, look.coal, 0.12) : look.coal;
  const feature = skin > 0.35 ? lerpColor(look.coal, tone, 0.05) : look.coal;
  const thin = Math.max(0.13, 0.8 / c.pixel);
  if (hair === 'tail') c.side([[-0.6, -0.5], [-1.5, -0.5], [-2.3, 0.3]], [0.35, 0.36, 0.1], dark, 0.9);
  if (hair === 'plait') c.side([[-0.7, 0.2], [-1.2, 0.9], [-1.9, 1.5]], [0.26, 0.24, 0.1], dark, 0.95);
  if (hair === 'bun') c.fill(dark, span(8).map((i) => polar(0.44, (i / 8) * TAU, face ? -0.85 : 0, face ? -0.75 : -1.25)));
  if (hair === 'curls') for (const i of span(9)) c.fill(dark, span(7).map((k) => polar(0.42, (k / 7) * TAU, ...polar(0.86, Math.PI * (0.78 + i * 0.16), face ? -0.12 : 0, -0.12))));
  const shape: Dot[] = face ? [[-0.92, -0.1], [-0.72, -0.8], [0, -1.08], [0.62, -0.82], [0.76, -0.34], [0.78, -0.12], [1.04, 0.14], [0.8, 0.26], [0.82, 0.5], [0.66, 0.92], [0.2, 0.98], [-0.3, 0.7], [-0.78, 0.5]] : [[0, -1.08], [0.68, -0.8], [0.84, -0.1], [0.62, 0.66], [0, 1.08], [-0.62, 0.66], [-0.84, -0.1], [-0.68, -0.8]];
  c.fill(tone, shape);
  c.side(face ? [[-0.2, 0.7], [0.4, 0.75], [0.66, 0.5]] : [[0.5, -0.5], [0.62, 0.1], [0.3, 0.75]], 0.24, withAlpha(look.coal, 0.35), 0.3);
  c.line([...shape, shape[0]], thin * 1.1);
  if (face) {
    c.line([[0.36, -0.12], [0.48, -0.05], [0.62, -0.12]], thin, feature);
    c.line([[0.3, -0.38], [0.66, -0.36]], thin, feature);
    c.line([[0.56, 0.56], [0.78, 0.52]], thin, feature);
  } else {
    for (const s of [-1, 1]) {
      c.line([[s * 0.2, -0.02], [s * 0.36, 0.06], [s * 0.52, -0.02]], thin, feature);
      c.line([[s * 0.18, -0.28], [s * 0.52, -0.32]], thin * 0.9, feature);
    }
    c.line([[0.04, 0.0], [0.1, 0.3], [-0.02, 0.32]], thin * 0.9, feature);
    c.line([[-0.2, 0.6], [0, 0.66], [0.22, 0.58]], thin, feature);
  }
  const cap: Dot[] = face ? [[0.72, -0.62], [0.2, -0.62], [-0.1, -0.2], [-0.24, 0.3], [-0.66, 0.62], [-1.02, 0.1], [-0.92, -0.66], [-0.3, -1.18], [0.4, -1.12]] : [[0.9, 0.0], [0.72, -0.5], [0.1, -0.62], [-0.72, -0.44], [-0.9, 0.0], [-0.98, -0.6], [-0.5, -1.18], [0.5, -1.18], [0.98, -0.6]];
  if (hair === 'bald') {
    // What went from the top has moved to the chin
    c.fill(dark, face ? [[-0.94, -0.1], [-0.5, -0.1], [-0.46, 0.3], [-0.7, 0.5], [-0.96, 0.24]] : [[-0.94, -0.3], [-0.72, -0.2], [-0.78, 0.3], [-0.96, 0.2]]);
    c.fill(dark, face ? [[-0.36, 0.4], [0.3, 0.42], [0.84, 0.44], [0.9, 0.9], [0.62, 1.6], [0.2, 1.3], [-0.2, 0.9]] : [[-0.86, 0.0], [-0.62, 0.3], [-0.3, 0.4], [0, 0.34], [0.3, 0.4], [0.62, 0.3], [0.86, 0.0], [0.86, 0.6], [0.6, 1.2], [0, 1.62], [-0.6, 1.2], [-0.86, 0.6]]);
    if (face) c.line([[-0.3, 0.6], [0.2, 1.2], [0.6, 1.5]], thin * 0.8);
    else {
      c.line([[-0.24, 0.62], [0, 0.72], [0.26, 0.6]], thin, feature);
      for (const x of [-0.34, 0, 0.34]) c.line([[x * 1.3, 0.86], [x, 1.1], [x * 0.7, 1.36]], thin * 0.6);
      c.line([[0.86, 0.0], [0.86, 0.6], [0.6, 1.2], [0, 1.62], [-0.6, 1.2], [-0.86, 0.6], [-0.86, 0.0]], thin * 0.8);
    }
  } else if (hair === 'hat') {
    c.fill(look.coal, [[-1.4, -0.5], [0, -0.42], [1.5, -0.56], [1.4, -0.74], [0, -0.66], [-1.3, -0.72]]);
    c.fill(look.coal, [[-0.84, -0.6], [-0.8, -1.3], [-0.2, -1.42], [0.6, -1.36], [0.84, -0.62]]);
    c.side([[-0.76, -0.8], [0, -0.74], [0.78, -0.82]], 0.09, look.chalk, 0.9);
  } else if (hair === 'scarf') {
    c.fill(look.chalk, cap);
    c.side([[-0.9, 0.3], [-1.5, 0.6], [-1.7, 1.2]], [0.2, 0.24, 0.1], look.chalk, 0.9);
    c.line([[0.7, -0.6], [0.1, -0.6], [-0.24, 0.2], [-0.7, 0.6]], thin);
  } else {
    c.fill(dark, cap);
    c.line([[-0.7, -0.8], [-0.86, -0.2], [-0.6, 0.3]], thin, withAlpha(old ? look.coal : look.light, 0.55));
    if (old) c.line([...cap, cap[0]], thin * 0.8);
  }
}

function figure(c: Coal, wear: Wear, pose: Pose) {
  const { look, movement } = c;
  const { hip, neck, hands, feet, face = 1, nod = 0, toes = [null, null], palms = [null, null], grip = 1, swing = 0, flare = 1 } = pose;
  const { skin, build, sleeve } = wear;
  const front = face === 0;
  const way = face < 0 ? -1 : 1;
  const arms = pose.arms ?? (front ? [1, -1] : [way, way]);
  const legs = pose.legs ?? (front ? [1, -1] : [-way, -way]);
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const [topColor, lowColor] = [clothColor(c, wear.top), clothColor(c, wear.low)];
  const thin = 0.84 + (build - 1) * 0.7;
  const shoulder = (i: 0 | 1) => at(0.1, (i ? 1 : -1) * (front ? 0.072 * build ** 0.5 : 0.022 * way));

  // Weight on the paper: a rubbed shadow below and beside the body
  c.rub([at(0.1, 0.03), at(0.6, 0.05), at(1.1, 0.04)], 0.2 * build, look.coal, 0.9);
  const lowest = Math.max(feet[0][1], feet[1][1]);
  if (lowest > -0.12) c.pool((feet[0][0] + feet[1][0]) / 2 + 0.05, lowest + 0.035, Math.abs(feet[0][0] - feet[1][0]) / 2 + 0.15);

  const arm = (i: 0 | 1) => {
    const start = shoulder(i);
    const end = hands[i];
    const joint = elbow(start, end, 0.158, 0.148, arms[i]);
    skinLimb(c, [start, joint, end], [0.024 * thin, 0.02 * thin, 0.0145 * thin], skin);
    if (sleeve > 0) mass(c, sleeve > 0.6 ? [start, joint, between(joint, end, 0.8)] : [start, between(start, joint, 0.75)], sleeve > 0.6 ? [0.036 * thin, 0.03 * thin, 0.025 * thin] : [0.036 * thin, 0.031 * thin], topColor, 0.8);
    hand(c, end[0], end[1], 0.066 * grip, palms[i] ?? Math.atan2(end[1] - joint[1], end[0] - joint[0]), skin, 0.7, i === 0);
  };
  // Where the arm was a moment ago
  for (const i of [0, 1] as const) {
    const start = shoulder(i);
    for (const k of [1, 2, 3]) {
      if (k / 3.2 > movement) continue;
      const turn = (i ? 1 : -1) * k * 0.23 * (grit(i, Math.round(neck[0] * 90 + neck[1] * 70)) < 0.5 ? -1 : 1);
      const swing2 = (point: Dot): Dot => {
        const [dx, dy] = [point[0] - start[0], point[1] - start[1]];
        return [start[0] + dx * Math.cos(turn) - dy * Math.sin(turn), start[1] + dx * Math.sin(turn) + dy * Math.cos(turn)];
      };
      const [joint, end] = [swing2(elbow(start, hands[i], 0.158, 0.148, arms[i])), swing2(hands[i])];
      const ghost = sample([start, joint, end], [0.022 * thin, 0.018 * thin, 0.012], 4);
      c.erase([start, joint, end], 0.034 * thin * (1.1 - k * 0.2));
      for (const s of [-1, 1]) c.line(sideOf(ghost, s), 0.0045, withAlpha(look.coal, 0.5 - k * 0.1));
    }
  }

  const knees = ([0, 1] as const).map((i) => elbow(at(1, (i ? 1 : -1) * (front ? 0.045 * build : 0.018 * way)), feet[i], 0.245, 0.245, legs[i]));
  const leg = (i: 0 | 1) => {
    const start = at(1, (i ? 1 : -1) * (front ? 0.045 * build : 0.018 * way));
    const [knee, ankle] = [knees[i], feet[i]];
    const toe = toes[i];
    const foot = toe ?? (front ? (i ? 0.5 : Math.PI - 0.5) : way > 0 ? 0 : Math.PI);
    const heel = polar(0.012, foot + Math.PI, ...ankle);
    const ball = polar(0.075, foot, ankle[0], ankle[1] + (toe === null ? 0.012 : 0));
    const long = wear.legs === 'trousers';
    if (!long) skinLimb(c, [start, knee, ankle], [0.044 * thin, 0.031 * thin, 0.017 * thin], skin);
    c.fill(look.coal, hull(sample([toe === null ? heel : ankle, between(heel, ball, 0.6), ball], [0.02, 0.019, 0.008], 3)), false);
    if (toe !== null) c.line([between(knee, ankle, 0.86), ankle, ball], 0.016);
    if (long) mass(c, [start, knee, between(knee, ankle, 0.96)], [0.056 * thin, 0.045 * thin, 0.036 * thin], lowColor);
    else if (wear.legs === 'tights') mass(c, [start, knee, between(knee, ankle, 0.72)], [0.05 * thin, 0.036 * thin, 0.024 * thin], lowColor);
  };

  // Lines that looked for the pose before the pose was there
  for (const [from, to] of [[hands[1], feet[0]], [hands[0], feet[1]]] as const) c.line([from, at(0.2, 0.04), at(0.9, -0.05), to].map(([x, y], i): Dot => [x + 0.016 * (i % 2 ? 1 : -1), y]), 0.0055, withAlpha(look.coal, 0.3 + movement * 0.2), 0.1, 0.1);

  arm(0);
  leg(0);
  leg(1);
  // Body
  const w = front ? 1 : 0.84;
  const bulk = build ** 1.35;
  mass(c, [at(0, 0), at(0.16, 0), at(0.55, 0), at(0.85, 0), at(1.12, 0)], [0.05 * w, 0.082 * build ** 0.6 * w, 0.058 * bulk * w, 0.064 * bulk * w, 0.07 * bulk * w], topColor, 1.2);
  if (wear.legs === 'trousers' || wear.legs === 'tights') c.side([at(0.98, -0.05 * bulk), at(1, 0), at(0.98, 0.05 * bulk)], 0.024, wear.low === wear.top ? look.coal : lowColor, 0.95);
  if (typeof wear.legs === 'number') {
    const long = 0.16 + wear.legs * 0.28;
    const mid = [(knees[0][0] + knees[1][0]) / 2, (knees[0][1] + knees[1][1]) / 2] as const;
    const down = Math.min(hip[1] + long, lowest - 0.03);
    const open = (0.1 + long * 0.42) * flare * build ** 0.5;
    const middle = mix(hip[0], mid[0], 0.5) + swing * long;
    const hem = span(9).map((i): Dot => {
      const t = (i / 8) * 2 - 1;
      return [middle + t * open, down - Math.abs(t) ** 2 * long * 0.28 * flare - swing * t * long * 0.35 + (i % 2 ? 0.014 : -0.01)];
    });
    const skirt = [at(0.72, -0.06 * bulk), at(0.9, -0.08 * bulk), ...hem, at(0.9, 0.08 * bulk), at(0.72, 0.06 * bulk)];
    c.fill(lerpColor(look.paper, lowColor, 0.84), skirt);
    for (const i of span(8)) {
      const [a, b] = [between(at(0.82, -0.06 * bulk), at(0.82, 0.06 * bulk), (i + 0.5) / 8), between(hem[i], hem[i + 1], 0.5)];
      c.side([a, [mix(a[0], b[0], 0.45), mix(a[1], b[1], 0.55)], b], [0.01, open * 0.07, open * 0.13], i % 3 === 2 ? withAlpha(look.coal, 0.5) : lowColor, i % 3 === 2 ? 0.45 : 0.8);
    }
    for (const i of [0, 2, 4, 6, 8]) {
      const a = between(at(0.82, -0.06 * bulk), at(0.82, 0.06 * bulk), i / 8);
      c.line([a, [mix(a[0], hem[i][0], 0.4), mix(a[1], hem[i][1], 0.55)], hem[i]], i % 8 ? 0.007 : 0.013);
    }
    c.line(hem, 0.009);
  }
  // Neck and head
  const size = wear.child ? 0.088 : 0.066;
  const lean = axis * 0.7 + nod;
  const top: Dot = [neck[0] + Math.sin(lean) * (size + 0.034), neck[1] - Math.cos(lean) * (size + 0.034)];
  skinLimb(c, [at(0.04, 0), between(neck, top, 0.6)], [0.024, 0.021], skin);
  c.at(top[0], top[1], size, (head) => drawHead(head, wear, face), lean, face < 0);
  arm(1);
}

// ── Studies ─────────

type Study = (coal: Coal, own: readonly number[]) => void;
const SKINS = [0.02, 0.44, 0.2, 0.56, 0.08, 0.34] as const;
const skinAt = (roll: number) => pick(SKINS, roll);

/** Motion lines that follow something */
const swish = (c: Coal, paths: readonly (readonly Dot[])[], width = 0.006) => {
  for (const [i, path] of paths.entries()) if (i / paths.length < c.movement * 1.2) c.line(path, width, withAlpha(c.look.coal, 0.6), 0.1, 0.1);
};
const loop = (x: number, y: number, rx: number, ry: number, from: number, to: number): Dot[] => span(9).map((i) => {
  const a = mix(from, to, i / 8);
  return [x + Math.cos(a) * rx, y + Math.sin(a) * ry];
});

const STUDIES: readonly { wide: number; draw: Study }[] = [
  { // A jump in three strokes
    wide: 1.34,
    draw: (c, own) => {
      const { look } = c;
      const skin = skinAt(own[0]);
      c.pool(0, 0.03, 0.4);
      c.rub([[-0.5, -0.5], [0, -0.6], [0.5, -0.74]], 0.24, look.coal, 1);
      // One: from toe to toe
      const legs: Dot[] = [[-0.62, -0.55], [-0.34, -0.57], [-0.16, -0.63], [0, -0.665], [0.16, -0.7], [0.36, -0.79], [0.62, -0.8]];
      c.side(legs, [0.014, 0.034, 0.054, 0.07, 0.054, 0.034, 0.014], look.coal, 0.86);
      // Two: the back
      const back: Dot[] = [[-0.02, -0.64], [0.0, -0.8], [0.08, -0.96]];
      c.side(back, [0.072, 0.058, 0.064], look.chalk, 0.88);
      c.line([[-0.085, -0.66], [-0.055, -0.8], [0.02, -0.97]], 0.02);
      c.line([[0.07, -0.68], [0.06, -0.8], [0.14, -0.95]], 0.009);
      // Three: both arms
      const arms: Dot[] = [[-0.36, -1.08], [-0.16, -1.0], [0.07, -0.95], [0.3, -1.04], [0.5, -1.2]];
      c.side(arms, [0.011, 0.022, 0.03, 0.022, 0.011], look.coal, 0.88);
      hand(c, -0.36, -1.08, 0.075, Math.PI + 0.3, skin, 0.7);
      hand(c, 0.5, -1.2, 0.075, -0.7, skin, 0.7);
      c.at(0.13, -1.08, 0.07, (head) => drawHead(head, { skin, hair: own[1] < 0.5 ? 'tail' : 'curls' } as Wear, 1), 0.1);
      for (const [x, y, s] of [[-0.62, -0.555, -1], [0.62, -0.805, 1]]) c.line([[x - s * 0.05, y], [x, y], [x + s * 0.07, y + 0.012]], 0.024);
      swish(c, [[[-0.5, -0.3], [-0.2, -0.4], [0.1, -0.44]], [[-0.44, -0.22], [-0.2, -0.3], [0, -0.33]], [[-0.36, -0.15], [-0.2, -0.2], [-0.06, -0.22]]]);
    },
  },
  { // A turn that is only a smear
    wide: 0.92,
    draw: (c, own) => {
      const { look } = c;
      const skin = skinAt(own[0]);
      c.pool(0.02, 0.03, 0.24);
      for (const k of span(5)) c.rub(loop(0, -0.5, 0.34 - k * 0.03, 0.1, 0.4 + k, 4.6 + k), 0.08, look.coal, 1.1);
      skinLimb(c, [[0, -0.46], [0.01, -0.24], [0, -0.055]], [0.036, 0.03, 0.015], skin);
      c.line([[0, -0.1], [0, -0.04], [0.004, 0.02]], 0.024);
      // The skirt has no edge any more
      for (const k of span(4)) c.fill(lerpColor(look.paper, look.chalk, 0.5 + k * 0.12), [[-0.05, -0.62], [-0.2 + k * 0.012, -0.56], [-0.42 + k * 0.035, -0.42], [-0.3 + k * 0.03, -0.33], [0, -0.3 - k * 0.01], [0.3 - k * 0.03, -0.33], [0.42 - k * 0.035, -0.42], [0.2 - k * 0.012, -0.56], [0.05, -0.62]]);
      for (const [i, [y, rx, ry]] of ([[-0.42, 0.4, 0.12], [-0.46, 0.37, 0.11], [-0.5, 0.31, 0.09], [-0.55, 0.23, 0.07], [-0.6, 0.15, 0.045]] as const).entries()) {
        c.side(loop(0, y, rx, ry, 0.1 + i * 0.5, TAU * 0.86 + i * 0.5), 0.034, i % 2 ? withAlpha(look.coal, 0.8) : look.chalk, i % 2 ? 0.4 : 0.85);
        c.side(loop(0, y + 0.02, rx * 0.86, ry * 0.8, 3 + i * 0.4, 3 + TAU * 0.7 + i * 0.4), 0.03, look.chalk, 0.75);
        c.line(loop(0, y + 0.01, rx * 0.94, ry * 0.92, 0.5 + i * 0.7, 2.2 + i * 0.7), 0.008, withAlpha(look.coal, 0.75), 0.1, 0.1);
      }
      for (const k of [-2, -1, 0, 1, 2]) c.side([[k * 0.022, -0.86], [k * 0.017, -0.72], [k * 0.014, -0.58]], 0.03, Math.abs(k) === 2 ? withAlpha(look.coal, 0.35) : look.chalk, Math.abs(k) === 2 ? 0.4 : 0.9);
      c.line([[-0.07, -0.86], [-0.05, -0.72], [-0.055, -0.6]], 0.01);
      c.line([[0.07, -0.86], [0.05, -0.72], [0.055, -0.6]], 0.013);
      // Arms in many places at once
      for (const [k, a] of ([[0, -0.1], [1, -0.32], [2, 0.12]] as const)) for (const s of [-1, 1]) {
        const end: Dot = [s * (0.33 - k * 0.03), -0.8 + a];
        if (k) {
          c.erase([[s * 0.07, -0.84], [s * 0.2, -0.86 + a * 0.6], end], 0.026);
          c.line([[s * 0.07, -0.85], [s * 0.2, -0.88 + a * 0.6], end], 0.006, withAlpha(look.coal, 0.5));
        } else {
          skinLimb(c, [[s * 0.065, -0.84], [s * 0.2, -0.86], end], [0.024, 0.02, 0.014], skin);
          hand(c, ...end, 0.066, s > 0 ? -0.3 : Math.PI + 0.3, skin, 0.6, s < 0);
        }
      }
      for (const [dx, by] of [[-0.07, 0.3], [0.07, 0.3], [-0.035, 0.5]]) c.fill(withAlpha(look.coal, by * 0.5), span(8).map((i): Dot => [dx + Math.cos((i / 8) * TAU) * 0.055, -0.975 + Math.sin((i / 8) * TAU) * 0.07]));
      c.at(0.01, -0.975, 0.066, (head) => drawHead(head, { skin, hair: 'bun' } as Wear, 0), 0.06);
      swish(c, [loop(0, -0.42, 0.47, 0.14, 0.2, 1.7), loop(0, -0.44, 0.45, 0.14, 2.6, 4), loop(0, -0.99, 0.13, 0.04, 0.2, 2.6), loop(0, -0.46, 0.5, 0.15, 4.6, 5.8)], 0.008);
    },
  },
  { // Two who lean
    wide: 1.2,
    draw: (c, own) => {
      const [a, b] = [skinAt(own[0]), skinAt(own[1])];
      figure(c, { skin: a, top: 'coal', low: 'coal', build: 1.05, legs: 'trousers', sleeve: 1, hair: 'short' }, { hip: [-0.2, -0.47], neck: [-0.045, -0.75], hands: [[-0.28, -0.66], [0.03, -0.44]], feet: [[-0.46, -0.03], [-0.36, -0.03]], face: -1, legs: [-0.4, -0.4], arms: [-1, -1], nod: 0.24, palms: [Math.PI * 0.9, 1.4] });
      figure(c, { skin: b, top: 'chalk', low: 'chalk', build: 0.95, legs: 0.62, sleeve: 0.4, hair: 'tail' }, { hip: [0.2, -0.46], neck: [0.055, -0.74], hands: [[-0.02, -0.42], [0.36, -0.86]], feet: [[0.36, -0.03], [0.48, -0.03]], face: 1, legs: [0.4, 0.4], arms: [1, 1], nod: -0.3, swing: 0.2 });
    },
  },
  { // The old man has the best hands, and a child copies them
    wide: 1.3,
    draw: (c, own) => {
      const skin = skinAt(own[0]);
      const pose = (grip: number): Pose => ({ hip: [0.01, -0.47], neck: [-0.02, -0.77], hands: [[-0.25, -0.98], [0.25, -1.02]], feet: [[-0.1, -0.03], [0.13, -0.03]], face: 0, arms: [-1, 1], legs: [1, -1], nod: -0.12, palms: [-2.1, -0.9], grip });
      figure(c, { skin, top: 'chalk', low: 'coal', build: 0.94, legs: 'trousers', sleeve: 1, hair: 'bald', old: true }, pose(1.75));
      c.at(0.56, 0.02, 0.6, (child) => {
        const { hip, neck, ...rest } = pose(1.5);
        figure(child, { skin, top: 'light', low: 'chalk', build: 1.1, legs: own[2] < 0.5 ? 'tights' : 0.3, sleeve: 0.4, hair: own[2] < 0.5 ? 'short' : 'plait', child: true }, { ...rest, hip: [hip[0] - 0.02, hip[1] + 0.02], neck: [neck[0] + 0.05, neck[1] + 0.01], nod: -0.34, feet: [[-0.12, -0.03], [0.16, -0.09]], hands: [[-0.23, -0.96], [0.27, -0.94]] });
      });
    },
  },
  { // Heel, skirt and one arm
    wide: 0.98,
    draw: (c, own) => {
      figure(c, { skin: skinAt(own[0]), top: 'coal', low: 'chalk', build: 1.08, legs: 1, sleeve: 0.95, hair: 'bun' }, { hip: [0.02, -0.49], neck: [-0.04, -0.79], hands: [[0.2, -0.58], [-0.12, -1.13]], feet: [[-0.09, -0.03], [0.1, -0.03]], face: -1, arms: [1, -1], legs: [0.5, 0.5], nod: -0.16, swing: 0.4, flare: 1.4, palms: [0.6, -1.9] });
      const { look } = c;
      // Frills
      for (const k of [0, 1, 2]) {
        const y = -0.13 - k * 0.1;
        const frill = span(11).map((i): Dot => [-0.2 + k * 0.035 + i * (0.052 - k * 0.006) + k * 0.02, y - i * 0.018 + (i % 2 ? 0.018 : -0.012)]);
        c.side(frill, 0.018, look.coal, 0.8);
        c.line(frill.map(([x, py]): Dot => [x, py + 0.02]), 0.008);
      }
      swish(c, [[[0.36, -0.16], [0.42, -0.3], [0.4, -0.42]], [[0.42, -0.14], [0.49, -0.3], [0.46, -0.45]]]);
    },
  },
  { // Low down, one leg out
    wide: 1.08,
    draw: (c, own) => {
      figure(c, { skin: skinAt(own[0]), top: 'light', low: 'coal', build: 1.12, legs: 'trousers', sleeve: 1, hair: 'hat' }, { hip: [-0.12, -0.25], neck: [-0.1, -0.56], hands: [[-0.24, -0.46], [0.02, -0.45]], feet: [[-0.1, -0.03], [0.36, -0.12]], face: 1, arms: [1, 1], legs: [-1, -0.3], toes: [null, -0.9], nod: 0.06, palms: [0.4, 3] });
      const { look } = c;
      c.side([[-0.2, -0.28], [-0.12, -0.27], [-0.04, -0.28]], 0.022, look.chalk, 0.96);
      swish(c, [[[0.2, 0.0], [0.36, -0.02], [0.48, -0.1]], [[0.22, 0.04], [0.42, 0.02], [0.56, -0.08]], [[0.42, -0.24], [0.5, -0.22], [0.56, -0.16]]]);
    },
  },
  { // Large, and light as a feather
    wide: 1.04,
    draw: (c, own) => {
      const { look } = c;
      const veil: Dot[] = [[-0.5, -0.58], [-0.4, -0.72], [-0.38, -0.88], [-0.28, -1.02], [-0.1, -1.14], [0.12, -1.18], [0.29, -1.08], [0.38, -0.92], [0.4, -0.76], [0.54, -0.64], [0.52, -0.5]];
      const folds = [0.05, 0.034, 0.03, 0.014, 0.03, 0.03, 0.014, 0.03, 0.036, 0.034, 0.05];
      c.rub(veil, 0.07, look.coal, 0.7);
      c.side(veil, folds, lerpColor(look.paper, look.light, 0.85), 0.8);
      for (const by of [1, 0.2, -1]) c.line(sideOf(sample(veil, folds, 2), by), by === 0.2 ? 0.004 : 0.007);
      figure(c, { skin: skinAt(own[0]), top: 'chalk', low: 'chalk', build: 1.62, legs: 0.55, sleeve: 0.4, hair: 'curls' }, { hip: [0, -0.52], neck: [0.02, -0.82], hands: [[-0.28, -1.0], [0.3, -1.06]], feet: [[0.02, -0.075], [-0.22, -0.32]], face: 1, arms: [-1, 1], legs: [-0.1, 1], toes: [1.45, 2.2], nod: -0.2, swing: -0.1, flare: 1.15 });
    },
  },
  { // Three beats, two people
    wide: 1.16,
    draw: (c, own) => {
      figure(c, { skin: skinAt(own[0]), top: 'chalk', low: 'chalk', build: 0.96, legs: 1, sleeve: 0.4, hair: 'bun' }, { hip: [0.13, -0.5], neck: [0.17, -0.8], hands: [[-0.06, -0.8], [0.34, -0.9]], feet: [[0.2, -0.03], [0.32, -0.05]], face: -1, arms: [-0.4, 1], legs: [0.3, 0.3], nod: 0.36, swing: 0.62, flare: 1.4 });
      figure(c, { skin: skinAt(own[1]), top: 'coal', low: 'coal', build: 1.1, legs: 'trousers', sleeve: 1, hair: own[2] < 0.5 ? 'short' : 'bald', old: own[2] > 0.8 }, { hip: [-0.1, -0.5], neck: [-0.05, -0.81], hands: [[0.34, -0.9], [0.13, -0.66]], feet: [[0.03, -0.03], [-0.24, -0.05]], face: 1, arms: [1, -0.6], legs: [-0.3, -0.5], toes: [null, 0.7], nod: 0.1 });
      swish(c, [loop(0.1, -0.03, 0.46, 0.07, 0.3, 1.5), loop(0.1, -0.02, 0.5, 0.08, 1.8, 2.8)], 0.008);
    },
  },
  { // On one hand
    wide: 0.96,
    draw: (c, own) => {
      c.pool(0.02, 0.03, 0.3);
      figure(c, { skin: skinAt(own[0]), top: 'light', low: 'chalk', build: 1.04, legs: 'trousers', sleeve: 0.4, hair: 'short' }, { hip: [0.06, -0.52], neck: [-0.06, -0.27], hands: [[0.1, -0.03], [-0.1, -0.02]], feet: [[0.4, -0.7], [-0.2, -0.86]], face: 1, arms: [1, 0.2], legs: [1, -1], toes: [-0.3, -2.6], nod: 0.6, palms: [0.2, 0.3], grip: 1.1 });
      swish(c, [[[0.44, -0.86], [0.3, -0.98], [0.1, -1.02]], [[0.5, -0.8], [0.36, -1.02], [0.1, -1.08]], [[-0.34, -0.76], [-0.38, -0.62], [-0.36, -0.5]]]);
    },
  },
  { // Turns on two wheels
    wide: 1.14,
    draw: (c, own) => {
      const { look } = c;
      const wheel = (x: number, y: number, rx: number, ry: number, bold: number) => {
        c.line(loop(x, y, rx, ry, 0.3, TAU + 0.5), 0.02 * bold);
        c.line(loop(x, y, rx * 0.87, ry * 0.87, 2, TAU + 2.2), 0.007 * bold);
        for (const i of span(8)) c.line([[x, y], [x + Math.cos((i / 8) * TAU + own[1]) * rx * 0.88, y + Math.sin((i / 8) * TAU + own[1]) * ry * 0.88]], 0.004, withAlpha(look.coal, 0.7));
      };
      c.rub(loop(0, -0.01, 0.34, 0.05, 0.2, 5), 0.05, look.coal, 1.6);
      wheel(0.17, -0.2, 0.12, 0.18, 0.7);
      c.side([[-0.2, -0.52], [-0.19, -0.38], [-0.15, -0.26]], 0.016, look.coal, 0.95);
      figure(c, { skin: skinAt(own[0]), top: 'chalk', low: 'coal', build: 1.02, legs: 'trousers', sleeve: 0.95, hair: 'plait' }, { hip: [-0.08, -0.3], neck: [-0.06, -0.61], hands: [[-0.36, -0.82], [0.24, -0.84]], feet: [[0.24, -0.09], [0.28, -0.09]], face: 1, arms: [-1, 1], legs: [-1, -1], nod: -0.26 });
      c.side([[-0.16, -0.24], [0, -0.23], [0.12, -0.24]], 0.02, look.coal, 0.95);
      wheel(-0.06, -0.195, 0.17, 0.195, 1);
      swish(c, [loop(0, -0.02, 0.44, 0.08, 0.2, 1.8), loop(0, -0.02, 0.5, 0.1, 2.2, 3.4), loop(0, -0.02, 0.54, 0.11, 0.5, 1.4)], 0.009);
    },
  },
  { // Has to rest and tie a shoe
    wide: 0.96,
    draw: (c, own) => {
      figure(c, { skin: skinAt(own[0]), top: 'coal', low: 'chalk', build: 1, legs: 'tights', sleeve: 0.4, hair: 'bun' }, { hip: [-0.18, -0.07], neck: [0.01, -0.33], hands: [[0.14, -0.08], [0.2, -0.09]], feet: [[0.4, -0.03], [0.2, -0.03]], face: 1, arms: [1, 1], legs: [-0.7, -1], toes: [-0.5, null], nod: 0.46, palms: [0.6, 0.3] });
      const { look } = c;
      c.line([[0.24, -0.06], [0.32, -0.14], [0.36, -0.05], [0.44, 0.03]], 0.007);
      const bottle: Dot[] = [[-0.45, 0.0], [-0.455, -0.11], [-0.425, -0.155], [-0.42, -0.195], [-0.37, -0.195], [-0.365, -0.155], [-0.335, -0.11], [-0.34, 0.0]];
      c.fill(look.light, bottle, false);
      c.side([[-0.45, -0.055], [-0.34, -0.055]], 0.024, look.chalk, 0.96);
      c.side([[-0.425, -0.205], [-0.365, -0.205]], 0.016, look.coal, 0.98);
      c.line([...bottle, bottle[0]], 0.009);
    },
  },
  { // Hat, stick and iron on the shoes
    wide: 0.9,
    draw: (c, own) => {
      const { look } = c;
      figure(c, { skin: skinAt(own[0]), top: 'coal', low: 'coal', build: 0.95, legs: 'trousers', sleeve: 1, hair: 'hat' }, { hip: [0.0, -0.49], neck: [0.05, -0.79], hands: [[-0.2, -0.62], [0.3, -0.72]], feet: [[-0.14, -0.03], [0.2, -0.1]], face: 1, arms: [1, 0.5], legs: [-0.6, -0.9], toes: [0.3, -0.5], nod: 0.14 });
      c.side([[0.04, -0.76], [0.02, -0.66], [0.02, -0.54]], 0.022, look.chalk, 0.98);
      c.line([[0.32, -0.74], [0.4, -0.42], [0.47, -0.06]], 0.018, look.coal, 0.6, 0.6);
      swish(c, [[[0.32, -0.02], [0.36, -0.07], [0.42, -0.05]], [[0.3, 0.03], [0.38, 0.0], [0.46, 0.03]], [[-0.24, 0.02], [-0.3, -0.02], [-0.32, -0.08]], [[-0.22, 0.06], [-0.32, 0.03], [-0.38, -0.04]]], 0.008);
    },
  },
  { // A long line, and a cat who thinks that this is easy
    wide: 1.26,
    draw: (c, own) => {
      const { look } = c;
      figure(c, { skin: skinAt(own[0]), top: 'chalk', low: 'chalk', build: 0.9, legs: 0.12, sleeve: 0, hair: 'bun' }, { hip: [0.06, -0.53], neck: [0.26, -0.77], hands: [[0.08, -0.98], [0.58, -0.86]], feet: [[0.05, -0.075], [-0.38, -0.7]], face: 1, arms: [1, 0.2], legs: [-0.1, 0.4], toes: [1.5, -2.8], nod: -0.42, flare: 1.5, swing: -0.3 });
      c.at(-0.44, 0.0, 0.34, (cat) => {
        cat.pool(0.06, 0.02, 0.5);
        const black = (path: readonly Dot[], widths: readonly number[]) => cat.side(path, widths, look.coal, 0.93);
        black([[-0.36, -0.42], [-0.66, -0.52], [-0.98, -0.78], [-1.06, -1.0]], [0.05, 0.045, 0.04, 0.03]);
        black([[-0.3, -0.42], [-0.62, -0.32], [-0.94, -0.4], [-1.14, -0.52]], [0.13, 0.075, 0.05, 0.035]);
        black([[-0.24, -0.4], [-0.2, -0.2], [-0.26, -0.08], [-0.2, 0]], [0.13, 0.075, 0.05, 0.045]);
        black([[0.26, -0.54], [0.3, -0.26], [0.29, 0]], [0.09, 0.055, 0.045]);
        black([[0.32, -0.56], [0.56, -0.5], [0.78, -0.62]], [0.08, 0.05, 0.035]);
        black([[-0.36, -0.42], [-0.1, -0.48], [0.18, -0.56], [0.4, -0.7]], [0.14, 0.15, 0.15, 0.1]);
        cat.fill(look.coal, [[0.24, -0.76], [0.25, -1.02], [0.34, -1.12], [0.43, -0.99], [0.55, -0.99], [0.66, -1.1], [0.7, -0.9], [0.78, -0.76], [0.66, -0.62], [0.42, -0.6]]);
        cat.line([[0.44, -0.84], [0.5, -0.81], [0.56, -0.84]], 0.024, look.light);
        cat.line([[0.62, -0.84], [0.67, -0.81], [0.72, -0.84]], 0.024, look.light);
      }, 0, true);
    },
  },
  { // Both feet leave the ground at once
    wide: 1.0,
    draw: (c, own) => {
      figure(c, { skin: skinAt(own[0]), top: 'chalk', low: 'light', build: 1.06, legs: 0.42, sleeve: 0.4, hair: 'scarf' }, { hip: [0, -0.62], neck: [0.05, -0.92], hands: [[-0.28, -0.98], [0.34, -1.02]], feet: [[-0.3, -0.47], [0.17, -0.27]], face: 1, arms: [-1, 1], legs: [-1, -1], toes: [3.6, 0.9], nod: 0.2, flare: 1.35, swing: -0.24, grip: 1.15 });
      c.pool(0.03, 0.03, 0.24);
      swish(c, [[[-0.08, -0.02], [-0.1, -0.12], [-0.08, -0.2]], [[0.04, -0.02], [0.03, -0.1], [0.05, -0.17]], [[0.18, -0.02], [0.17, -0.09], [0.18, -0.14]]], 0.01);
    },
  },
];
const ROUND = STUDIES.reduce((sum, { wide }) => sum + wide, 0);

/** A thumb went through the black and left the moon */
function thumbMoon(c: Coal, x: number, y: number, size: number, turn: number) {
  c.at(x, y, size, (m) => {
    const { look } = m;
    m.rub([[-0.1, -0.1], [0.1, 0.1]], 1.7, look.coal, 1.5);
    const print = span(12).map((i): Dot => [Math.cos((i / 12) * TAU) * 0.76, Math.sin((i / 12) * TAU) * (Math.sin((i / 12) * TAU) > 0 ? 1.0 : 0.96)]);
    m.fill(lerpColor(look.paper, look.light, 0.9), print);
    m.ctx.save();
    m.ctx.beginPath();
    through(m.ctx, print, true);
    m.ctx.clip();
    const ink = lerpColor(look.coal, look.paper, 0.42);
    for (const i of span(11)) {
      const r = 0.05 + i * 0.105;
      const ridge = (from: number, to: number) => span(13).map((k): Dot => {
        const a = mix(from, to, k / 12);
        const wave = 1 + 0.045 * Math.sin(a * 3 + i * 0.55) + 0.02 * Math.sin(a * 7 + i);
        // The ridges flatten toward the foot of the thumb
        return [Math.cos(a) * r * 0.82 * wave + 0.05 + Math.max(0, Math.sin(a)) * Math.cos(a) * r * 0.3, Math.sin(a) * r * wave * (Math.sin(a) > 0 ? 0.86 : 1.04) + 0.06];
      });
      const start = grit(i, 9) * TAU;
      m.line(ridge(start, start + 2.6 + grit(i, 5)), 0.036 * (0.7 + grit(i, 3) * 0.6), ink, 0.4, 0.4);
      m.line(ridge(start + 3.72, start + TAU - 0.16), 0.036 * (0.7 + grit(i, 4) * 0.6), ink, 0.4, 0.4);
    }
    m.ctx.restore();
  }, turn);
}

/** Hands and feet drawn larger beside the figures */
function detail(c: Coal, x: number, y: number, size: number, own: readonly number[]) {
  const skin = skinAt(own[0]);
  c.at(x, y, size, (d) => {
    const { look } = d;
    if (own[1] < 0.62) {
      d.rub([[-0.3, 0.1], [0.5, 0.1]], 0.7, look.coal, 0.9);
      skinLimb(d, [[-0.7, 0.16], [-0.3, 0.05], [0.06, 0]], [0.13, 0.12, 0.12], skin);
      hand(d, 0, 0, 1, -0.1, skin, own[2] * 0.8 + 0.3);
      d.side([[-0.74, 0.18], [-0.56, 0.12]], 0.19, look.chalk, 0.95);
    } else {
      // A foot on its toes
      d.pool(0.2, 0.54, 0.44);
      skinLimb(d, [[-0.1, -0.8], [-0.06, -0.36], [-0.04, -0.06]], [0.2, 0.15, 0.12], skin);
      mass(d, [[-0.06, -0.08], [0.05, 0.14], [0.22, 0.44]], [0.14, 0.15, 0.09], look.chalk, 3);
      d.line([[-0.2, -0.02], [0.06, -0.2], [-0.16, -0.36], [0.08, -0.5]], 0.03);
      d.line([[0.14, 0.5], [0.24, 0.53], [0.34, 0.47]], 0.05);
    }
  }, (own[3] - 0.5) * 0.9, own[4] < 0.5);
}

// scheme-mode: semantic — a toned bg for the paper, the darkest colour as charcoal, the lightest as rubber, one foreground as chalk
export const charcoalDanceStudies: PatternGenerator = {
  name: 'charcoal-dance-studies',
  displayName: 'Charcoal Dance Studies',
  description:
    'Fast charcoal drawings of dancers of every age and build: a jump in three strokes, a turn that is only a smear, two who lean, an old man with the best hands, a child who copies him, rubbed-out arms and a thumb print for a moon.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const figureSize = getParam(options, paramDefs, 'figureSize');
    const smudge = getParam(options, paramDefs, 'smudge');
    const movement = getParam(options, paramDefs, 'movement');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.365, 80);

    const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
    let [light, coal] = [byLight[0], byLight[byLight.length - 1]];
    if (contrastRatio(light, coal) < 6) [light, coal] = [lerpColor(light, '#ffffff', 0.75), lerpColor(coal, '#000000', 0.75)];
    const night = lightness(bg) < contrastRatio(bg, '#ffffff');
    const strong = withoutColor(withoutColor(fgColors, coal), light);
    const single = strong.every((color) => color === coal || color === light);
    const [slideX, slideY, hueRoll, moonRoll, warmRoll] = rolls(forkRand(rand), 5);
    const paper = lerpColor(lerpColor(night ? coal : light, night ? light : coal, night ? 0.46 : 0.17), pick(strong, warmRoll), single ? 0 : 0.1);
    // The chalk has to stand out from the paper and from the charcoal
    const chalks = strong.filter((color) => contrastRatio(color, coal) >= 2.2 && contrastRatio(color, paper) >= 1.35);
    const chalk = single ? lerpColor(coal, light, night ? 0.72 : 0.5) : chalks.length > 0 ? pick(chalks, hueRoll) : lerpColor(pick(strong, hueRoll), night ? light : coal, 0.25);
    const look: Look = { paper, coal, light, chalk };
    const studyAt = forkPlaces(rand);
    const grain = forkRand(rand);

    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const page = new Coal(ctx, look, unit, smudge, movement);
    const LINE = 1.24;
    const lift = (slideY - 0.5) * 0.4 + 0.6;
    const rows = span(Math.ceil((halfY * 2) / LINE) + 3).map((i) => i + Math.floor((-halfY - lift) / LINE) - 1);

    // Tone that the side of the hand has rubbed into the sheet
    for (const row of rows) for (let i = Math.floor(-halfX / 1.6) - 1; i * 1.6 < halfX + 1.6; i++) {
      const own = rolls(studyAt(row, i, 1), 7);
      const [x, y] = [(i + own[0]) * 1.6, lift + row * LINE - own[1] * 1.1];
      const a = -0.5 + own[2] * 0.6;
      page.rub([[x, y], polar(0.35, a, x, y), polar(0.75, a + 0.3, x, y)], 0.34 + own[3] * 0.24, own[4] < 0.3 ? light : coal, 1.1);
      if (own[5] < 0.6) page.side([[x + 0.4, y + 0.3], polar(0.4, a, x + 0.4, y + 0.3), polar(0.8, a - 0.1, x + 0.4, y + 0.3)], 0.12, withAlpha(own[6] < 0.45 ? chalk : coal, 0.22 + smudge * 0.14), 0.16);
    }

    for (const row of rows) {
      const start = wrapIndex(row * 6 + Math.floor(moonRoll * 5), STUDIES.length);
      const shift = (slideX - 0.5) * 2 + wrapIndex(row, 3) * 0.43;
      const ground = lift + row * LINE;
      for (let turn = Math.floor((-halfX - shift) / ROUND) - 1; turn * ROUND + shift < halfX; turn++) {
        let x = shift + turn * ROUND;
        for (const k of span(STUDIES.length)) {
          const { wide, draw } = STUDIES[(start + k) % STUDIES.length];
          const middle = x + wide / 2;
          x += wide;
          if (middle + wide < -halfX - 0.2 || middle - wide > halfX + 0.2 || ground < -halfY - 0.2 || ground - 1.4 > halfY) continue;
          const own = rolls(studyAt(row, turn, k), 16);
          const size = figureSize * (0.94 + own[5] * 0.12);
          const base = ground + (own[6] - 0.5) * 0.12;
          // The moon stands behind some of them, high up
          if (wrapIndex(k + row * 5 + turn, 5) === Math.floor(moonRoll * 5)) thumbMoon(page, middle + wide * 0.46, base - 0.99, 0.17, (own[7] - 0.5) * 0.9);
          else if (own[8] < 0.42) detail(page, middle + wide * 0.48, base - 0.98 + own[9] * 0.08, 0.15 + own[9] * 0.04, own.slice(10));
          page.at(middle, base, size, (c) => draw(c, own), 0, own[15] < 0.5);
        }
      }
    }
    ctx.restore();
    paperGrain(ctx, grain, { width, height, strength: 0.05, size: 1.3 });
  },
};
