import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  forkPlaces,
  hasWarmth,
  nearestHue,
  traceClosedPath,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'poleSize', label: 'Pole Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dancers', label: 'Dancers per Pole', min: 4, max: 12, step: 2, defaultValue: 8 },
  { type: 'slider', key: 'braid', label: 'Braid (short to long)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.55 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const wrap = (i: number, n: number) => ((i % n) + n) % n;

interface Paint {
  ink: string;
  pale: string;
  white: string;
  gold: string;
  leaf: string;
  wood: string;
  meadow: string;
  /** Cloth colours: each stands out from every skin tone. */
  cloths: string[];
  ribbons: string[];
  skins: string[];
  hairs: string[];
  shadow: string;
}

// ── Shapes ──────────────────────────────────────────────────────────────────

function trace(ctx: Ctx, points: readonly Dot[], close = false) {
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  if (close) ctx.closePath();
}

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx, points, true);
  ctx.fill();
}

/** A smooth closed shape through the points. */
function soft(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  traceClosedPath(ctx, points.map(([x, y]) => ({ x, y })));
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[], cap: CanvasLineCap = 'round') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  trace(ctx, points);
  ctx.stroke();
}

function disc(ctx: Ctx, x: number, y: number, rx: number, ry: number, color: string, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

// ── People: the feet stand on (0, 0), the head ends at -1 ───────────────────

type View = 'side' | 'front' | 'back';

interface Look {
  /** Skirt, knee breeches, long coat, or dungarees. */
  dress: number;
  top: string;
  lower: string;
  trim: string;
  shirt: string;
  skin: string;
  hair: string;
  hairStyle: number;
  crown: number;
  flowers: readonly [string, string];
  size: number;
}

const HEADS: readonly ((ctx: Ctx, look: Look, view: View) => void)[] = [
  // Long loose hair that flies behind
  (ctx, l, view) => {
    if (view === 'side') soft(ctx, l.hair, [[0.04, -1], [-0.1, -0.98], [-0.18, -0.84], [-0.36, -0.72], [-0.44, -0.6], [-0.24, -0.62], [-0.1, -0.7]]);
    else soft(ctx, l.hair, [[0, -1.02], [-0.13, -0.94], [-0.16, -0.76], [-0.2, -0.6], [-0.02, -0.64], [0.14, -0.6], [0.15, -0.78], [0.13, -0.94]]);
  },
  // Two plaits
  (ctx, l, view) => {
    const ends: Dot[] = view === 'side' ? [[-0.36, -0.66], [-0.3, -0.56]] : [[-0.24, -0.6], [0.24, -0.6]];
    ends.forEach(([x, y], i) => {
      const from: Dot = view === 'side' ? [-0.08, -0.86] : [i ? 0.1 : -0.1, -0.84];
      line(ctx, l.hair, 0.062, [from, [lerp(from[0], x, 0.55), lerp(from[1], y, 0.45)], [x, y]]);
      disc(ctx, x, y, 0.035, 0.035, l.trim);
    });
  },
  // Short hair
  () => {},
  // Bun
  (ctx, l, view) => disc(ctx, view === 'side' ? -0.12 : 0.02, view === 'side' ? -0.98 : -1.04, 0.062, 0.058, l.hair),
  // Curls
  (ctx, l, view) => {
    for (const [x, y] of [[-0.12, -0.96], [-0.14, -0.84], [-0.1, -0.74], [0, -1.02], [0.1, -0.98]] as const) disc(ctx, view === 'side' ? x - 0.02 : x, y, 0.065, 0.065, l.hair);
    if (view !== 'side') for (const [x, y] of [[0.14, -0.86], [0.11, -0.75]] as const) disc(ctx, x, y, 0.06, 0.06, l.hair);
  },
];

function drawHead(ctx: Ctx, l: Look, view: View, paint: Paint, px: number) {
  const { ink, white } = paint;
  const dark = lerpColor(l.skin, ink, 0.3);
  HEADS[l.hairStyle](ctx, l, view);
  line(ctx, dark, 0.06, [[0, -0.7], [0.005, -0.8]], 'butt');
  if (view === 'back') disc(ctx, 0, -0.875, 0.118, 0.122, l.hair);
  else if (view === 'side') {
    disc(ctx, 0.015, -0.87, 0.108, 0.115, l.skin);
    soft(ctx, l.skin, [[0.1, -0.9], [0.146, -0.852], [0.1, -0.83]]);
    soft(ctx, l.hair, [[0.1, -0.95], [0.03, -1], [-0.08, -0.97], [-0.12, -0.88], [-0.1, -0.79], [-0.05, -0.8], [-0.03, -0.88], [0.03, -0.93]]);
  } else {
    disc(ctx, 0, -0.87, 0.11, 0.115, l.skin);
    soft(ctx, l.hair, [[0, -1], [-0.1, -0.96], [-0.125, -0.86], [-0.1, -0.86], [-0.06, -0.92], [0.03, -0.935], [0.09, -0.89], [0.122, -0.85], [0.1, -0.96]]);
  }
  if (view !== 'back' && px > 34) {
    const eyes: number[] = view === 'side' ? [0.075] : [-0.045, 0.045];
    for (const x of eyes) disc(ctx, x, -0.865, 0.0125, 0.017, contrastingColor(l.skin, [ink, white], 2));
    if (px > 60) {
      for (const x of view === 'side' ? [0.045] : [-0.07, 0.07]) disc(ctx, x, -0.828, 0.02, 0.014, withAlpha(paint.ribbons[0], 0.4));
      line(ctx, dark, 0.012, view === 'side' ? [[0.068, -0.81], [0.09, -0.806], [0.11, -0.815]] : [[-0.03, -0.812], [0, -0.803], [0.03, -0.812]]);
    }
  }
  if (l.crown < 3) {
    // Flower crown with leaves
    const count = px > 40 ? 6 : 4;
    const leaf = contrastingColor(l.hair, [paint.leaf, white], 1.3);
    line(ctx, leaf, 0.036, [[-0.115, -0.94], [0, -0.972], [0.112, -0.94]]);
    for (let i = 0; i < count; i++) {
      const t = i / (count - 1);
      disc(ctx, lerp(-0.112, 0.11, t), -0.942 - 0.036 * Math.sin(t * Math.PI), 0.032, 0.032, l.flowers[i % 2]);
    }
  } else if (l.crown === 3) {
    // Straw hat with a band
    const straw = lerpColor(paint.gold, paint.pale, 0.4);
    disc(ctx, 0, -0.945, 0.2, 0.05, lerpColor(straw, ink, 0.2));
    disc(ctx, 0, -0.955, 0.195, 0.042, straw);
    soft(ctx, straw, [[-0.1, -0.96], [-0.08, -1.05], [0.08, -1.05], [0.1, -0.96]]);
    line(ctx, l.trim, 0.03, [[-0.1, -0.972], [0.1, -0.972]], 'butt');
  } else {
    // Cap with a feather
    soft(ctx, l.lower, [[-0.13, -0.94], [-0.1, -1.03], [0.05, -1.05], [0.15, -0.95], [0.02, -0.965]]);
    line(ctx, l.trim, 0.024, [[-0.05, -0.99], [-0.14, -1.1], [-0.24, -1.12]]);
  }
}

interface Pose {
  view: View;
  /** Where the hand with the ribbon is. */
  hand: Dot;
  /** Steps of the feet, 0 to 1. */
  step: number;
  /** How far cloth swings back, 0 to 1. */
  sway: number;
}

const SHOULDER: Dot = [0, -0.7];

/** Someone who dances to the right, or towards us, or away from us. */
function drawDancer(ctx: Ctx, l: Look, pose: Pose, paint: Paint, px: number) {
  const { ink, white } = paint;
  const { view, hand, step, sway } = pose;
  const side = view === 'side';
  const shoe = contrastingColor(paint.meadow, [ink, l.lower], 1.6);
  const sock = lerpColor(l.shirt, ink, 0.06);
  const dark = (color: string, t = 0.24) => lerpColor(color, ink, t);

  // ── Legs: a skipping step
  const lift = 0.05 + step * 0.09;
  const feet: [Dot, Dot][] = side
    ? [[[-0.1, -0.2], [-0.25, -0.04 - lift]], [[0.13, -0.19], [0.13, 0]]]
    : [[[-0.08, -0.2], [-0.08 - step * 0.05, 0]], [[0.09, -0.24], [0.1 + step * 0.05, -lift]]];
  for (const [i, [knee, foot]] of feet.entries()) {
    const hip: Dot = [i ? 0.045 : -0.045, -0.4];
    line(ctx, l.dress === 0 ? dark(l.skin, 0.12) : dark(l.lower, i ? 0.08 : 0.26), l.dress === 0 ? 0.06 : 0.09, [hip, knee]);
    line(ctx, i ? sock : dark(sock, 0.14), 0.056, [knee, foot]);
    if (side) soft(ctx, shoe, [[foot[0] - 0.035, foot[1] - 0.04], [foot[0] + 0.03, foot[1] - 0.04], [foot[0] + 0.1, foot[1] + 0.005], [foot[0] - 0.03, foot[1] + 0.02]]);
    else disc(ctx, foot[0], foot[1] - 0.005, 0.042, 0.032, shoe);
  }

  // ── The free arm
  const [ax, ay]: Dot = side ? [-0.24, -0.5 - step * 0.1] : [hand[0] > 0 ? -0.24 : 0.24, -0.5 - step * 0.08];
  const freeFrom: Dot = [side ? -0.02 : Math.sign(ax) * 0.075, SHOULDER[1] + 0.02];
  line(ctx, dark(l.skin, 0.16), 0.05, [[lerp(freeFrom[0], ax, 0.5), lerp(freeFrom[1], ay, 0.62)], [ax, ay]]);
  line(ctx, dark(l.shirt, 0.16), 0.082, [freeFrom, [lerp(freeFrom[0], ax, 0.5), lerp(freeFrom[1], ay, 0.62)]]);

  // ── Clothes swing away from the direction of the turn
  const s = side ? sway : sway * 0.35;
  if (l.dress === 0) {
    const hem: Dot[] = side
      ? [[0.2, -0.27], [0.08, -0.2], [-0.08, -0.235], [-0.22 - s * 0.08, -0.2], [-0.34 - s * 0.1, -0.29 - s * 0.05]]
      : [[0.25 + s * 0.1, -0.27], [0.12, -0.2], [0, -0.235], [-0.12, -0.2], [-0.25 + s * 0.05, -0.27]];
    const waist: Dot[] = [[-0.072, -0.53], [0.072, -0.53]];
    soft(ctx, dark(l.lower, 0.34), [...hem.map(([x, y]): Dot => [x * 0.96, y + 0.024]), ...waist]);
    ctx.fillStyle = l.lower;
    ctx.beginPath();
    ctx.moveTo(...waist[1]);
    ctx.quadraticCurveTo(0.12, -0.42, ...hem[0]);
    for (let i = 1; i < hem.length; i++) {
      const [px0, py0] = hem[i - 1];
      ctx.quadraticCurveTo((px0 + hem[i][0]) / 2, (py0 + hem[i][1]) / 2 + (i % 2 ? 0.022 : -0.012), ...hem[i]);
    }
    ctx.quadraticCurveTo(side ? -0.16 : -0.12, -0.44, ...waist[0]);
    ctx.closePath();
    ctx.fill();
    if (px > 26) {
      line(ctx, l.trim, 0.026, hem.map(([x, y]): Dot => [x * 0.94, y - 0.034]));
      for (const i of [1, 3]) line(ctx, dark(l.lower, 0.18), 0.012, [[hem[i][0] * 0.3, -0.48], [hem[i][0] * 0.86, hem[i][1] - 0.06]]);
    }
    if (view !== 'back' && px > 40 && l.crown % 2 === 0) soft(ctx, l.shirt, side ? [[0.02, -0.52], [0.075, -0.52], [0.17, -0.31], [0.04, -0.28]] : [[-0.05, -0.52], [0.05, -0.52], [0.11, -0.29], [-0.11, -0.29]]);
  } else {
    const long = l.dress === 2;
    if (side) {
      soft(ctx, dark(l.top, 0.2), [[-0.08, -0.56], [0.02, -0.52], [-0.05, -0.36], [-0.22 - s * 0.1, (long ? -0.28 : -0.38) - s * 0.05], [-0.18, -0.44]]);
      soft(ctx, l.lower, [[-0.085, -0.5], [0.09, -0.5], [0.12, -0.36], [0.03, -0.33], [-0.12, -0.35]]);
    } else {
      soft(ctx, l.lower, [[-0.09, -0.5], [0.09, -0.5], [0.13, -0.36], [0, -0.38], [-0.13, -0.36]]);
      if (long) for (const x of [-1, 1]) soft(ctx, dark(l.top, 0.2), [[x * 0.03, -0.52], [x * 0.1, -0.54], [x * (0.17 + s * 0.05), -0.3], [x * 0.05, -0.33]]);
    }
  }

  // ── Body
  soft(ctx, l.shirt, [[-0.085, -0.72], [0, -0.75], [0.085, -0.72], [0.09, -0.6], [0.075, -0.5], [-0.075, -0.5], [-0.09, -0.6]]);
  if (l.dress === 3) {
    poly(ctx, l.lower, [[-0.075, -0.6], [0.075, -0.6], [0.09, -0.46], [-0.09, -0.46]]);
    for (const x of [-0.05, 0.05]) line(ctx, l.lower, 0.026, [[x, -0.72], [x, -0.58]], 'butt');
  } else if (view === 'back') soft(ctx, l.top, [[-0.075, -0.71], [0.075, -0.71], [0.078, -0.51], [-0.078, -0.51]]);
  else {
    const open = side ? 0.05 : 0;
    soft(ctx, l.top, [[-0.085, -0.71], [open - 0.02, -0.7], [open - 0.012, -0.6], [open - 0.015, -0.5], [-0.082, -0.5]]);
    soft(ctx, l.top, [[0.085, -0.71], [open + 0.02, -0.7], [open + 0.012, -0.6], [open + 0.015, -0.5], [0.082, -0.5]]);
    if (px > 60) for (const y of [-0.64, -0.58]) line(ctx, l.trim, 0.012, [[open - 0.022, y], [open + 0.022, y + 0.02]]);
  }
  line(ctx, l.trim, 0.034, [[-0.076, -0.515], [0.076, -0.515]], 'butt');
  if (l.dress === 0 && view === 'back') for (const x of [-1, 1]) soft(ctx, l.trim, [[0, -0.51], [x * 0.09, -0.56], [x * 0.1, -0.47]]);

  drawHead(ctx, l, view, paint, px);

  // ── The arm that holds the ribbon
  const from: Dot = [side ? 0.02 : Math.sign(hand[0] || 1) * 0.08, SHOULDER[1] + 0.015];
  const [dx, dy] = [hand[0] - from[0], hand[1] - from[1]];
  const elbow: Dot = [from[0] + dx * 0.5 + 0.03 * Math.sign(dx || 1), from[1] + dy * 0.42 + 0.03];
  line(ctx, l.skin, 0.05, [elbow, hand]);
  line(ctx, l.shirt, 0.085, [from, elbow]);
  line(ctx, dark(l.shirt, 0.18), 0.018, [[elbow[0] - 0.03, elbow[1] + 0.02], [elbow[0] + 0.03, elbow[1] - 0.02]]);
  disc(ctx, hand[0], hand[1], 0.034, 0.034, l.skin);
  if (view === 'back' && l.crown > 2) disc(ctx, 0, -0.98, 0.02, 0.02, white);
}

/** A dog that runs along with a ribbon in its mouth, at (0.42, -0.42). */
function drawDog(ctx: Ctx, paint: Paint, coat: string, scarf: string, step: number) {
  const { ink, white } = paint;
  const [dark, light] = [lerpColor(coat, ink, 0.34), lerpColor(coat, white, 0.55)];
  const leg = (from: Dot, to: Dot, color: string) => line(ctx, color, 0.06, [from, [lerp(from[0], to[0], 0.4), lerp(from[1], to[1], 0.6)], to]);
  leg([-0.2, -0.22], [-0.38, -0.02 - step * 0.05], dark);
  leg([0.16, -0.22], [0.36, -0.05], dark);
  line(ctx, coat, 0.05, [[-0.24, -0.34], [-0.38, -0.44], [-0.42, -0.6]]);
  soft(ctx, coat, [[-0.28, -0.32], [-0.1, -0.39], [0.14, -0.38], [0.26, -0.44], [0.3, -0.28], [0.16, -0.16], [-0.06, -0.2], [-0.24, -0.16]]);
  soft(ctx, light, [[0.24, -0.36], [0.3, -0.28], [0.18, -0.17], [0, -0.19], [0.12, -0.25]]);
  leg([-0.2, -0.22], [-0.24, 0], coat);
  leg([0.18, -0.22], [0.2, 0], coat);
  soft(ctx, coat, [[0.2, -0.44], [0.24, -0.58], [0.34, -0.6], [0.42, -0.54], [0.54, -0.48], [0.52, -0.42], [0.36, -0.38]]);
  soft(ctx, light, [[0.4, -0.5], [0.54, -0.48], [0.52, -0.42], [0.38, -0.4]]);
  soft(ctx, dark, [[0.26, -0.58], [0.16, -0.62], [0.1, -0.46], [0.18, -0.42], [0.27, -0.5]]);
  disc(ctx, 0.36, -0.53, 0.016, 0.018, ink);
  disc(ctx, 0.545, -0.475, 0.022, 0.018, ink);
  soft(ctx, scarf, [[0.18, -0.42], [0.36, -0.37], [0.3, -0.28], [0.24, -0.2], [0.2, -0.32]]);
}

// ── Musicians: they stand still and face us ─────────────────────────────────

function drawMusician(ctx: Ctx, l: Look, kind: number, paint: Paint, px: number) {
  const { ink, pale, wood, gold } = paint;
  const base: Look = { ...l, dress: l.dress === 0 ? 0 : 1 };
  drawDancer(ctx, base, { view: 'front', hand: [0.17, -0.56], step: 0, sway: 0 }, paint, px);
  const arm = (from: Dot, elbow: Dot, to: Dot) => {
    line(ctx, l.skin, 0.05, [elbow, to]);
    line(ctx, l.shirt, 0.085, [from, elbow]);
    disc(ctx, to[0], to[1], 0.034, 0.034, l.skin);
  };
  if (kind === 0) {
    // Fiddle under the chin
    ctx.save();
    ctx.translate(0.13, -0.7);
    ctx.rotate(0.12);
    const body = lerpColor(wood, ink, 0.12);
    line(ctx, ink, 0.022, [[0.08, 0], [0.32, 0.01]], 'butt');
    disc(ctx, 0.07, 0, 0.066, 0.056, body);
    disc(ctx, -0.04, 0, 0.075, 0.068, body);
    line(ctx, pale, 0.008, [[-0.06, 0], [0.3, 0.008]]);
    ctx.restore();
    arm([0.08, -0.69], [0.2, -0.56], [0.36, -0.66]);
    line(ctx, lerpColor(wood, pale, 0.5), 0.014, [[-0.02, -0.42], [0.2, -0.86]]);
    arm([-0.08, -0.69], [-0.2, -0.52], [-0.01, -0.45]);
  } else if (kind === 1) {
    // Accordion
    const [a, b] = [contrastingColor(l.top, [l.trim, gold, pale], 1.5), lerpColor(ink, pale, 0.12)];
    for (let i = 0; i < 6; i++) poly(ctx, i % 2 ? pale : a, [[-0.11 + i * 0.037, -0.66], [-0.073 + i * 0.037, -0.64], [-0.073 + i * 0.037, -0.42], [-0.11 + i * 0.037, -0.44]]);
    for (const s of [-1, 1]) {
      poly(ctx, b, [[s * 0.11, -0.68], [s * 0.21, -0.66], [s * 0.21, -0.42], [s * 0.11, -0.4]]);
      for (const y of [-0.61, -0.54, -0.47]) disc(ctx, s * 0.16, y, 0.014, 0.014, pale);
      arm([s * 0.08, -0.69], [s * 0.26, -0.56], [s * 0.23, -0.52]);
    }
  } else if (kind === 2) {
    // Drum on a strap
    const shell = contrastingColor(l.lower, [l.trim, gold, pale], 1.5);
    line(ctx, l.trim, 0.03, [[-0.07, -0.72], [0.12, -0.44]], 'butt');
    disc(ctx, 0, -0.3, 0.19, 0.07, lerpColor(shell, ink, 0.3));
    poly(ctx, shell, [[-0.19, -0.44], [0.19, -0.44], [0.19, -0.3], [-0.19, -0.3]]);
    line(ctx, pale, 0.016, Array.from({ length: 9 }, (_, i): Dot => [lerp(-0.18, 0.18, i / 8), i % 2 ? -0.29 : -0.42]));
    disc(ctx, 0, -0.44, 0.19, 0.066, lerpColor(pale, paint.white, 0.4));
    for (const s of [-1, 1]) {
      arm([s * 0.08, -0.69], [s * 0.2, -0.58], [s * 0.15, -0.53]);
      line(ctx, wood, 0.018, [[s * 0.16, -0.56], [s * 0.04, -0.46]]);
    }
  } else {
    // Flute held to the side
    line(ctx, lerpColor(gold, pale, 0.4), 0.032, [[-0.05, -0.81], [0.34, -0.74]], 'butt');
    arm([-0.08, -0.69], [-0.12, -0.62], [0.09, -0.755]);
    arm([0.08, -0.69], [0.24, -0.6], [0.24, -0.73]);
  }
}

// ── A pole with its ribbons and dancers, base at (0, 0) ─────────────────────

const [RX, RY, TALL, THICK] = [0.4, 0.178, 0.86, 0.03];
const PEOPLE = 0.235;

interface Ribbon {
  path: Dot[];
  color: string;
  /** Behind the pole. */
  back: boolean;
  /** 1 turns with the clock, -1 against it. */
  way: 1 | -1;
  /** Where along its length the ribbon turns over. */
  twist: number;
}

/** Where two lines cross, as indices along each. */
function crossings(a: readonly Dot[], b: readonly Dot[]): { i: number; j: number }[] {
  const found: { i: number; j: number }[] = [];
  for (let i = 1; i < a.length; i++) {
    for (let j = 1; j < b.length; j++) {
      const [[ax, ay], [bx, by], [cx, cy], [dx, dy]] = [a[i - 1], a[i], b[j - 1], b[j]];
      const cross = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) => (qx - px) * (ry - py) - (qy - py) * (rx - px);
      if (cross(ax, ay, bx, by, cx, cy) * cross(ax, ay, bx, by, dx, dy) < 0 && cross(cx, cy, dx, dy, ax, ay) * cross(cx, cy, dx, dy, bx, by) < 0) found.push({ i, j });
    }
  }
  return found;
}

/** A satin ribbon that turns over a few times. `from` and `to` pick a piece of it. */
function drawRibbon(ctx: Ctx, { path, color, twist }: Ribbon, paint: Paint, px: number, from = 0, to = path.length - 1) {
  const last = path.length - 1;
  const face = (i: number) => Math.cos((i / last) * 7.4 + twist);
  const [left, right]: Dot[][] = [[], []];
  const half = Math.max(0.0075, 0.8 / px);
  for (let i = from; i <= to; i++) {
    const [ax, ay] = path[Math.max(0, i - 1)];
    const [bx, by] = path[Math.min(last, i + 1)];
    const long = Math.hypot(bx - ax, by - ay) || 1;
    const w = half * (0.42 + 0.58 * Math.abs(face(i)));
    const [nx, ny] = [(-(by - ay) / long) * w, ((bx - ax) / long) * w];
    left.push([path[i][0] + nx, path[i][1] + ny]);
    right.push([path[i][0] - nx, path[i][1] - ny]);
  }
  const outline = [...left, ...[...right].reverse()];
  ctx.fillStyle = color;
  ctx.strokeStyle = lerpColor(color, paint.ink, 0.55);
  ctx.lineWidth = Math.max(0.0032, 0.8 / px);
  ctx.lineJoin = 'round';
  ctx.beginPath();
  trace(ctx, left);
  ctx.stroke();
  ctx.beginPath();
  trace(ctx, right);
  ctx.stroke();
  ctx.beginPath();
  trace(ctx, outline, true);
  ctx.fill();
  // The back of the ribbon is darker, and the front catches the light.
  for (const [tone, shows] of [[lerpColor(color, paint.ink, 0.26), (f: number) => f < 0], [lerpColor(color, paint.white, 0.3), (f: number) => f > 0.8]] as const) {
    ctx.fillStyle = tone;
    ctx.beginPath();
    for (let i = 1; i < left.length; i++) if (shows(face(from + i - 0.5))) trace(ctx, [left[i - 1], left[i], right[i], right[i - 1]], true);
    ctx.fill();
  }
}

/** The braid: strands of both directions pass over and under each other around the pole. */
function drawBraid(ctx: Ctx, top: number, low: number, strands: readonly [readonly string[], readonly string[]], paint: Paint, px: number) {
  const cell = Math.max(0.0235, 5 / px);
  const flat = (u: number, v: number): Dot => {
    const angle = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, ((u - v) * cell * 0.5) / THICK));
    return [THICK * Math.sin(angle), top + (u + v) * cell * 0.62];
  };
  const rows = Math.ceil((low - top) / (cell * 0.62));
  const across = Math.ceil((THICK * Math.PI) / cell) + 1;
  ctx.save();
  ctx.beginPath();
  ctx.rect(-THICK, top, THICK * 2, low - top);
  ctx.clip();
  ctx.fillStyle = lerpColor(paint.ink, paint.wood, 0.2);
  ctx.fillRect(-THICK, top, THICK * 2, low - top);
  for (let sum = -1; sum <= rows; sum++) {
    for (let diff = -across; diff <= across; diff++) {
      if (wrap(sum + diff, 2)) continue;
      const [u, v] = [(sum + diff) / 2, (sum - diff) / 2];
      const over = wrap(u + v, 2) === 0;
      const list = strands[over ? 0 : 1];
      const color = list[wrap(over ? u : v, list.length)];
      // The upper strand is a little longer than its cell and narrower across.
      const [g, w] = [0.1, 0.09];
      const corners = over
        ? [flat(u + w, v - g), flat(u + 1 - w, v - g), flat(u + 1 - w, v + 1 + g), flat(u + w, v + 1 + g)]
        : [flat(u - g, v + w), flat(u + 1 + g, v + w), flat(u + 1 + g, v + 1 - w), flat(u - g, v + 1 - w)];
      poly(ctx, color, corners);
    }
  }
  const round = ctx.createLinearGradient(-THICK, 0, THICK, 0);
  round.addColorStop(0, withAlpha(paint.ink, 0.35));
  round.addColorStop(0.35, withAlpha(paint.white, 0.22));
  round.addColorStop(0.6, withAlpha(paint.ink, 0));
  round.addColorStop(1, withAlpha(paint.ink, 0.55));
  ctx.fillStyle = round;
  ctx.fillRect(-THICK, top, THICK * 2, low - top);
  ctx.restore();
}

function drawPole(ctx: Ctx, low: number, strands: readonly [readonly string[], readonly string[]], paint: Paint, px: number, turn: number) {
  const { ink, pale, wood, white, leaf } = paint;
  const top = -TALL;
  poly(ctx, lerpColor(pale, wood, 0.3), [[-THICK * 0.8, top], [THICK * 0.8, top], [THICK * 0.8, 0], [-THICK * 0.8, 0]]);
  // Painted spiral on the bare part
  const stripe = 0.075;
  ctx.save();
  ctx.beginPath();
  ctx.rect(-THICK * 0.8, low - 0.01, THICK * 1.6, -low + 0.02);
  ctx.clip();
  for (let y = low - stripe; y < 0.05; y += stripe) poly(ctx, strands[0][0], [[-THICK, y + 0.04], [THICK, y], [THICK, y + 0.034], [-THICK, y + 0.074]]);
  ctx.fillStyle = withAlpha(ink, 0.25);
  ctx.fillRect(THICK * 0.25, top, THICK, TALL);
  ctx.restore();
  disc(ctx, 0, 0, THICK * 1.9, THICK * 0.8, lerpColor(leaf, ink, 0.35));
  drawBraid(ctx, top + 0.03, low, strands, paint, px);
  // Wreath and pennants at the top
  for (let i = 0; i < 4; i++) {
    const s = i % 2 ? 1 : -1;
    const [x, y] = [s * (0.09 + i * 0.012), top - 0.02 + i * 0.012];
    line(ctx, strands[i % 2][i % strands[i % 2].length], Math.max(0.011, 1.2 / px), [[0, top], [x * 0.5, y - 0.03], [x, y], [x * 1.25, y + 0.03 + (i % 3) * 0.012]]);
  }
  disc(ctx, 0, top - 0.035, 0.021, 0.024, paint.gold);
  const flowers = px > 200 ? 13 : 9;
  for (let i = 0; i < flowers; i++) {
    const a = (i / flowers) * TAU + turn;
    disc(ctx, Math.cos(a) * 0.058, top + 0.012 + Math.sin(a) * 0.021, 0.019, 0.016, lerpColor(leaf, ink, i % 2 ? 0.3 : 0.1));
  }
  for (let i = 0; i < flowers; i++) {
    const a = ((i + 0.5) / flowers) * TAU + turn;
    const [x, y] = [Math.cos(a) * 0.058, top + 0.012 + Math.sin(a) * 0.021];
    const list = strands[i % 2];
    disc(ctx, x, y, 0.015, 0.014, i % 3 === 0 ? white : list[i % list.length]);
    if (px > 260) disc(ctx, x, y, 0.005, 0.005, i % 3 === 0 ? paint.gold : white);
  }
}

// scheme-mode: semantic — nearest green for the meadow, the other colours for ribbons and clothes
export const maypoleRibbonDance: PatternGenerator = {
  name: 'maypole-ribbon-dance',
  displayName: 'Maypole Ribbon Dance',
  description:
    'Dancers skip around tall maypoles and weave long ribbons over and under into a braid. Flower crowns, swinging skirts and jackets, fiddlers and drummers, bunting from pole to pole, and a dog that joins in. May Day, spring, folk festival.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const poleSize = getParam(options, paramDefs, 'poleSize');
    const dancers = Math.max(4, Math.round(getParam(options, paramDefs, 'dancers') / 2) * 2);
    const braid = getParam(options, paramDefs, 'braid');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    // ── Colours
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.25);
    const pool = visible.length > 0 ? visible : fgColors;
    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const colors = withoutColor(withoutColor(pool, ink), pale);
    const single = new Set(colors).size === 1;
    const green = nearestHue(colors, 125);
    const leaf = single ? lerpColor(pale, ink, 0.5) : green;
    const warm = hasWarmth(colors);
    const gold = nearestHue(colors, 46);
    const white = lerpColor(pale, '#ffffff', 0.5);
    const meadow = lerpColor(bg, leaf, night ? 0.34 : 0.4);
    const bright = [...withoutColor(colors, green), ...(single ? [pale] : [])];
    const ribbons = [...bright.filter((color) => contrastRatio(color, meadow) >= 1.3), white];
    const skins = warm ? ['#f3cfae', '#d9a476', '#a96f47', '#7a4b30'] : [lerpColor(pale, bright[0], 0.16), lerpColor(pale, ink, 0.22)];
    const hairs = warm ? ['#3a2a22', '#6b4226', '#c98f43', '#1f1b1d', '#a5512b'] : [lerpColor(ink, bright[0], 0.2), lerpColor(ink, bright[bright.length - 1], 0.45)];
    const paint: Paint = {
      ink,
      pale,
      white,
      gold,
      leaf,
      wood: warm ? '#96643c' : lerpColor(nearestHue(colors, 28), ink, 0.35),
      meadow,
      cloths: [...bright, ...bright.map((color) => lerpColor(color, ink, 0.4))],
      ribbons: ribbons.length > 2 ? ribbons : [...ribbons, lerpColor(bright[0], ink, 0.35), lerpColor(bright[0], pale, 0.4)],
      skins,
      hairs,
      shadow: withAlpha(lerpColor(ink, '#000000', 0.3), night ? 0.45 : 0.26),
    };
    const scale = 0.86 * poleSize;
    const unit = (Math.min(width, height) / granularity) * scale;
    const people = PEOPLE * unit;

    ctx.fillStyle = meadow;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [shiftX, shiftY, lookStart] = rolls(place(0), 3);

    // ── Grass and small flowers
    const patch = 0.11;
    const [blades, light]: Dot[][][] = [[], []];
    for (let j = Math.floor(-halfY / patch) - 1; j <= Math.ceil(halfY / patch); j++) {
      for (let i = Math.floor(-halfX / patch) - 1; i <= Math.ceil(halfX / patch); i++) {
        const [dx, dy, kind, size, tint] = rolls(place(5, i, j), 5);
        const [x, y] = [(i + dx) * patch, (j + dy) * patch];
        if (kind < 0.62) {
          const tall = 0.016 + size * 0.014;
          for (const lean of [-0.6, 0, 0.6]) (kind < 0.3 ? blades : light).push([[x + lean * 0.008, y], [x + lean * 0.022, y - tall * (1 - Math.abs(lean) * 0.35)]]);
        } else if (kind > 0.86) {
          const petal = tint < 0.55 ? white : pick(paint.ribbons, tint);
          for (let k = 0; k < 5; k++) disc(ctx, x + Math.cos(k * 1.2566) * 0.0075, y + Math.sin(k * 1.2566) * 0.006, 0.0055, 0.0045, petal);
          disc(ctx, x, y, 0.004, 0.0036, gold);
        }
      }
    }
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(0.0042, 0.9 / unit);
    for (const [tone, list] of [[lerpColor(meadow, ink, 0.2), blades], [lerpColor(meadow, pale, 0.28), light]] as const) {
      ctx.strokeStyle = tone;
      ctx.beginPath();
      for (const blade of list) trace(ctx, blade);
      ctx.stroke();
    }

    const makeLook = (stream: Rand, i: number, offset: number): Look => {
      const [a, b, c, d, size] = rolls(stream, 5);
      const { cloths } = paint;
      const skin = skins[Math.floor((a * 0.35 + ((i * 0.618) % 1) * 0.65) * skins.length) % skins.length];
      const fits = (color: string, base: string, ratio: number) => contrastingColor(base, [color, lerpColor(color, white, 0.45), lerpColor(color, ink, 0.45), ink, white], ratio);
      const shift = (step: number) => cloths[wrap(offset + i * step + Math.floor(b * 2), cloths.length)];
      const lower = fits(contrastingColor(meadow, [shift(3), ...cloths], 1.25), skin, 1.4);
      const top = fits(contrastingColor(lower, [shift(5), ...cloths], 1.3), skin, 1.4);
      const hair = contrastingColor(skin, [hairs[wrap(i * 2 + Math.floor(c * 3), hairs.length)], ...hairs, ink], 1.7);
      return {
        dress: [0, 1, 0, 2, 0, 3][wrap(i * 5 + offset, 6)],
        top,
        lower,
        trim: contrastingColor(lower, [pick([gold, white, ...bright], d), white, ink], 1.5),
        shirt: contrastingColor(skin, [white, lerpColor(white, bright[0], 0.35), lerpColor(bright[0], ink, 0.3), ink], 1.22),
        skin,
        hair,
        hairStyle: wrap(i * 3 + offset + Math.floor(d * 2), HEADS.length),
        crown: wrap(i * 2 + Math.floor(c * 4) + offset, 5),
        flowers: [white, contrastingColor(hair, [pick(bright, a), gold, white], 1.4)],
        size: 0.86 + size * 0.2,
      };
    };

    // ── Poles in staggered rows, far ones first
    const [stepX, stepY] = [1.16, 0.62];
    const spot = (i: number, j: number): Dot => {
      const [dx, dy] = rolls(place(1, i, j), 2);
      return [(i + (wrap(j, 2) ? 0.5 : 0) + shiftX - 0.5) * stepX + (dx - 0.5) * 0.12, (j + shiftY - 0.5) * stepY + (dy - 0.5) * 0.07];
    };
    const fromRow = Math.floor((-halfY - 0.3) / stepY - 0.5) - 1;
    const toRow = Math.ceil((halfY + TALL + 0.3) / stepY + 0.5);
    for (let j = fromRow; j <= toRow; j++) {
      const columns: number[] = [];
      for (let i = Math.floor(-halfX / stepX) - 2; i <= Math.ceil(halfX / stepX) + 2; i++) columns.push(i);
      const seen = columns.filter((i) => Math.abs(spot(i, j)[0]) < halfX + 0.62);

      for (const i of seen) {
        const [cx, cy] = spot(i, j);
        if (cy - TALL > halfY + 0.2 || cy + RY + 0.1 < -halfY) continue;
        const own = place(2, i, j);
        const [turn, dogRoll, dogSeat, swirlRoll, styles] = rolls(own, 5);
        ctx.save();
        ctx.translate(cx, cy);
        // Trodden ring
        ctx.strokeStyle = withAlpha(lerpColor(meadow, lerpColor(pale, gold, 0.3), 0.55), 0.55);
        ctx.lineWidth = 0.1;
        ctx.beginPath();
        ctx.ellipse(0, 0, RX * 0.94, RY * 0.94, 0, 0, TAU);
        ctx.stroke();

        const low = lerp(-TALL + 0.17, -0.31, braid);
        const offset = Math.floor((styles + lookStart) * 40);
        const colorOf = (k: number) => paint.ribbons[wrap(k + offset, paint.ribbons.length)];
        const strands: [string[], string[]] = [[], []];
        for (let k = 0; k < Math.max(dancers, 6); k++) strands[k % 2].push(colorOf(k));
        const dog = dogRoll < 0.45 ? Math.floor(dogSeat * dancers) : -1;

        // ── Where everybody is
        const ring = Array.from({ length: dancers }, (_, k) => {
          const stream = place(3, i, j, k);
          const [jitter, step, sway] = rolls(stream, 3);
          const way: 1 | -1 = k % 2 ? -1 : 1;
          const angle = (turn + (k + (jitter - 0.5) * 0.34) / dancers) * TAU;
          const far = way > 0 ? 1.04 : 0.84;
          const [x, y] = [Math.cos(angle) * RX * far, Math.sin(angle) * RY * far];
          // The path of the dance, seen from above at a slant
          const [tx, ty] = [-Math.sin(angle) * way, Math.cos(angle) * way];
          const isDog = k === dog;
          const look = makeLook(stream, k, offset);
          const size = PEOPLE * (isDog ? 0.86 : look.size);
          const face: 1 | -1 = tx >= 0 ? 1 : -1;
          const view: View = Math.abs(tx) > 0.5 ? 'side' : ty > 0 ? 'front' : 'back';
          const flip = view === 'side' ? face : 1;
          // The arm stretches towards the braid.
          const [px, py] = [(0 - x) / size, (low - y) / size + 0.7];
          const long = Math.hypot(px, py) || 1;
          // It keeps clear of the face.
          const aside = Math.max(0.19, Math.abs((px / long) * 0.3)) * (px >= 0 ? 1 : -1);
          const reach: Dot = [aside, -0.7 + (py / long) * 0.3];
          const mouth: Dot = [0.5 * face, -0.45];
          const [hx, hy] = isDog ? mouth : reach;
          return { k, x, y, angle, way, step, sway, look, size, view, flip, hand: [reach[0] * flip, reach[1]] as Dot, end: [x + hx * size, y + hy * size] as Dot, isDog, face };
        });
        const swirl = 0.75 + swirlRoll * 0.35;
        const lines: Ribbon[] = ring.map(({ k, angle, way, end, y }) => {
          const steps = people > 34 ? 26 : 12;
          const path = Array.from({ length: steps + 1 }, (_, n): Dot => {
            const t = n / steps;
            const a = angle - way * swirl * (1 - t) ** 1.7;
            const d = lerp((THICK * 1.02) / RX, 1, t ** 1.25);
            const [x, z] = [Math.cos(a) * d, Math.sin(a) * d];
            const [ex, ey] = end;
            // Near the pole the strand winds around it, at the end it meets the hand.
            const blend = t * t;
            const straight = lerp(low - 0.004 - (k % 3) * 0.006, ey, t) + 0.05 * Math.sin(t * Math.PI);
            return [lerp(x * RX, ex, blend), straight + z * RY * 0.28 * (1 - blend) * t];
          });
          return { path, color: colorOf(k), back: y < -0.02, way, twist: k * 1.9 + swirlRoll * 6 };
        });
        const drawLines = (back: boolean) => {
          const list = lines.filter((ribbon) => ribbon.back === back);
          for (const way of [-1, 1]) for (const ribbon of list) if (ribbon.way === way) drawRibbon(ctx, ribbon, paint, unit);
          if (people < 24) return;
          // Every second crossing goes the other way, so the ribbons run over and under.
          for (const over of list.filter((ribbon) => ribbon.way === 1)) {
            const hits = list.filter((ribbon) => ribbon.way === -1).flatMap((ribbon) => crossings(over.path, ribbon.path).map((hit) => ({ ...hit, ribbon })));
            hits.sort((a, b) => a.i - b.i);
            hits.forEach(({ j: at, ribbon }, n) => {
              if (n % 2 === 0) drawRibbon(ctx, ribbon, paint, unit, Math.max(0, at - 1), Math.min(ribbon.path.length - 1, at + 1));
            });
          }
        };
        const drawPerson = (person: (typeof ring)[number]) => {
          ctx.save();
          ctx.translate(person.x, person.y);
          ctx.scale(person.size, person.size);
          disc(ctx, 0.05, 0.02, person.isDog ? 0.4 : 0.28, 0.075, paint.shadow);
          if (person.isDog) {
            ctx.scale(person.face, 1);
            const coat = contrastingColor(meadow, warm ? ['#b9793f', '#f0e2cc', '#4a3428'] : [pale, ink], 1.6);
            drawDog(ctx, paint, coat, colorOf(person.k + 1), person.step);
          } else {
            ctx.scale(person.flip, 1);
            drawDancer(ctx, person.look, { view: person.view, hand: person.hand, step: person.step, sway: person.sway }, paint, person.size * unit);
          }
          ctx.restore();
        };
        const sorted = [...ring].sort((a, b) => a.y - b.y);
        const behind = sorted.filter(({ y }) => y < -0.02);
        behind.forEach(drawPerson);
        drawLines(true);
        disc(ctx, 0.02, 0.008, 0.09, 0.03, paint.shadow);
        drawPole(ctx, low, strands, paint, unit, turn * TAU);
        drawLines(false);
        sorted.filter(({ y }) => y >= -0.02).forEach(drawPerson);
        ctx.restore();
      }

      // ── Musicians in the gaps between two rings
      for (const i of columns) {
        const [ax, ay] = spot(i, j);
        const [bx, by] = spot(i + 1, j);
        const [x, y] = [(ax + bx) / 2, (ay + by) / 2 + 0.05];
        if (Math.abs(x) > halfX + 0.3 || y < -halfY - 0.1 || y - 0.3 > halfY) continue;
        const stream = place(4, i, j);
        const [kind, tune, gap] = rolls(stream, 3);
        const pair = kind < 0.62 ? 2 : 1;
        for (let k = 0; k < pair; k++) {
          const look = makeLook(stream, k + 3, Math.floor(kind * 30));
          const size = PEOPLE * look.size * 0.96;
          ctx.save();
          ctx.translate(x + (pair === 1 ? (gap - 0.5) * 0.06 : (k - 0.5) * 0.17), y + k * 0.035);
          ctx.scale(size, size);
          disc(ctx, 0.05, 0.01, 0.24, 0.07, paint.shadow);
          drawMusician(ctx, look, (Math.floor(tune * 4) + k * (1 + Math.floor(gap * 3))) % 4, paint, size * unit);
          ctx.restore();
        }
      }

      // ── Bunting from pole to pole
      for (const i of columns) {
        const [[ax, ay], [bx, by]] = [spot(i, j), spot(i + 1, j)];
        if (Math.max(ax, bx) < -halfX || Math.min(ax, bx) > halfX) continue;
        const [sag, start] = rolls(place(6, i, j), 2);
        const at = (t: number): Dot => [lerp(ax, bx, t), lerp(ay, by, t) - TALL + 0.03 + (0.1 + sag * 0.05) * Math.sin(t * Math.PI)];
        const flags = 13;
        line(ctx, lerpColor(ink, paint.wood, 0.4), Math.max(0.0045, 0.9 / unit), Array.from({ length: 25 }, (_, n) => at(n / 24)));
        for (let n = 1; n < flags; n++) {
          const [[x0, y0], [x1, y1]] = [at((n - 0.36) / flags), at((n + 0.36) / flags)];
          const color = paint.ribbons[wrap(n + Math.floor(start * 9), paint.ribbons.length)];
          const tip: Dot = [(x0 + x1) / 2 + 0.006, Math.max(y0, y1) + 0.068];
          poly(ctx, color, [[x0, y0], [x1, y1], tip]);
          poly(ctx, lerpColor(color, ink, 0.24), [[lerp(x0, x1, 0.62), lerp(y0, y1, 0.62)], [x1, y1], tip]);
        }
      }
    }
    ctx.restore();
  },
};
