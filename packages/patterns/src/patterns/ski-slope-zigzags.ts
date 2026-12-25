import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'trackDensity', label: 'Track Density', min: 0.4, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'skiers', label: 'Skiers', min: 0.35, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'trees', label: 'Fir Trees', min: 0.25, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type P = readonly [number, number];

/** Body height of a grown-up, in picture heights. */
const BODY = 0.158;
const LANE = 0.255;
const SPAN = 0.92;
/** Shadows fall down to the right: where the top of something one unit tall lands. */
const SHADOW: P = [0.95, 0.42];

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: P, b: P, t: number): P => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const range = (from: number, to: number, steps: number) => Array.from({ length: steps + 1 }, (_, i) => mix(from, to, i / steps));

interface Colors {
  light: string;
  ink: string;
  snow: string;
  /** Hollows, shadows and the lines that skis leave. */
  hollow: string;
  shade: string;
  track: string;
  greens: string[];
  bark: string;
  brights: string[];
  skins: string[];
  metal: string;
}

/** Draws in plain colours, or everything in one colour for a shadow. */
class Brush {
  constructor(
    readonly ctx: Ctx,
    readonly px: number,
    readonly flat?: string,
  ) {}

  /** The same brush inside a `ctx.scale(size, size)`. */
  scaled(size: number) {
    return new Brush(this.ctx, this.px / size, this.flat);
  }

  line(color: string, width: number, points: readonly P[]) {
    const { ctx } = this;
    ctx.strokeStyle = this.flat ?? color;
    ctx.lineWidth = Math.max(width, this.px * 0.8);
    ctx.beginPath();
    points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.stroke();
  }

  shape(color: string, points: readonly P[]) {
    const { ctx } = this;
    ctx.fillStyle = this.flat ?? color;
    ctx.beginPath();
    points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.fill();
  }

  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    const { ctx } = this;
    ctx.fillStyle = this.flat ?? color;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
    ctx.fill();
  }
}

// ── People in winter clothes: 1 is the height of a grown-up, the feet are at (0, 0) ──

type Limb = readonly [number, number, number, number];
interface Pose {
  hip: P;
  neck: P;
  head: P;
  arms: readonly [Limb, Limb];
  legs: readonly [Limb, Limb];
}

const SKIING: Pose[] = [
  // Carving, knees bent
  { hip: [-0.16, -0.34], neck: [0.04, -0.62], head: [0.12, -0.78], arms: [[0.2, -0.48, 0.38, -0.42], [0.0, -0.44, 0.2, -0.32]], legs: [[0.15, -0.24, 0.05, 0], [0.05, -0.2, -0.07, 0]] },
  // Racing tuck
  { hip: [-0.26, -0.32], neck: [0.12, -0.44], head: [0.26, -0.48], arms: [[0.2, -0.24, 0.4, -0.34], [0.14, -0.22, 0.34, -0.28]], legs: [[0.14, -0.24, 0.02, 0], [0.04, -0.2, -0.08, 0]] },
  // Leaning far into the hill
  { hip: [-0.27, -0.24], neck: [-0.38, -0.54], head: [-0.36, -0.71], arms: [[-0.16, -0.5, 0.04, -0.56], [-0.56, -0.38, -0.66, -0.2]], legs: [[-0.02, -0.22, 0.08, 0], [-0.1, -0.12, -0.04, 0]] },
  // Kneeling telemark turn
  { hip: [-0.02, -0.34], neck: [0.06, -0.68], head: [0.12, -0.84], arms: [[0.24, -0.56, 0.38, -0.44], [-0.14, -0.56, -0.28, -0.46]], legs: [[0.26, -0.28, 0.24, 0], [-0.08, -0.08, -0.32, -0.05]] },
  // Planting a pole
  { hip: [-0.1, -0.38], neck: [0.06, -0.7], head: [0.12, -0.86], arms: [[0.24, -0.72, 0.42, -0.62], [-0.08, -0.52, 0.04, -0.4]], legs: [[0.12, -0.24, 0.05, 0], [0.04, -0.22, -0.07, 0]] },
  // Cheering
  { hip: [-0.06, -0.42], neck: [0.0, -0.76], head: [0.03, -0.92], arms: [[0.2, -0.9, 0.3, -1.08], [-0.18, -0.9, -0.24, -1.1]], legs: [[0.08, -0.22, 0.05, 0], [0.0, -0.22, -0.07, 0]] },
];
const BOARDING: Pose[] = [
  { hip: [-0.02, -0.38], neck: [0.04, -0.7], head: [0.09, -0.86], arms: [[0.24, -0.74, 0.44, -0.72], [-0.17, -0.68, -0.36, -0.78]], legs: [[0.2, -0.25, 0.23, 0], [-0.2, -0.23, -0.23, 0]] },
  { hip: [-0.16, -0.26], neck: [-0.34, -0.52], head: [-0.36, -0.69], arms: [[-0.5, -0.36, -0.64, -0.22], [-0.16, -0.62, 0.06, -0.72]], legs: [[0.08, -0.26, 0.2, 0], [-0.22, -0.12, -0.16, 0]] },
  { hip: [-0.08, -0.26], neck: [0.12, -0.52], head: [0.2, -0.67], arms: [[0.34, -0.42, 0.5, -0.46], [0.0, -0.4, -0.2, -0.5]], legs: [[0.2, -0.28, 0.2, 0], [-0.28, -0.22, -0.2, 0]] },
];
const JUMP: Pose = { hip: [-0.02, -0.32], neck: [0.1, -0.62], head: [0.17, -0.77], arms: [[0.32, -0.72, 0.48, -0.88], [0.14, -0.36, 0.26, -0.06]], legs: [[0.2, -0.3, 0.18, 0], [-0.22, -0.26, -0.16, 0]] };
const STANDING: Pose[] = [
  { hip: [0, -0.44], neck: [0, -0.78], head: [0.02, -0.95], arms: [[0.19, -0.6, 0.24, -0.42], [-0.19, -0.6, -0.24, -0.42]], legs: [[0.09, -0.22, 0.09, 0], [-0.08, -0.22, -0.09, 0]] },
  // Taking a picture
  { hip: [0, -0.44], neck: [0.02, -0.78], head: [0.04, -0.95], arms: [[0.22, -0.68, 0.24, -0.88], [-0.06, -0.62, 0.17, -0.84]], legs: [[0.1, -0.22, 0.12, 0], [-0.08, -0.22, -0.11, 0]] },
  // Waving with both arms
  { hip: [0, -0.44], neck: [0, -0.78], head: [0, -0.95], arms: [[0.22, -0.84, 0.3, -1.04], [-0.22, -0.84, -0.32, -1.02]], legs: [[0.1, -0.22, 0.12, 0], [-0.1, -0.22, -0.12, 0]] },
];
const PLOUGH: Pose = { hip: [0, -0.36], neck: [0, -0.62], head: [0, -0.82], arms: [[0.22, -0.52, 0.28, -0.36], [-0.22, -0.52, -0.28, -0.36]], legs: [[0.13, -0.2, 0.13, 0], [-0.13, -0.2, -0.13, 0]] };
const SITTING: Pose = { hip: [-0.12, -0.1], neck: [-0.18, -0.44], head: [-0.13, -0.6], arms: [[0.02, -0.28, 0.16, -0.16], [-0.32, -0.26, -0.4, -0.04]], legs: [[0.14, -0.26, 0.32, -0.03], [0.06, -0.24, 0.2, -0.03]] };

interface Look {
  skin: string;
  jacket: string;
  trim: string;
  trousers: string;
  hat: string;
  kind: number;
  gear: string;
  gearTrim: string;
}

function newLook(rand: Rand, colors: Colors): Look {
  const [skin, jacket, trousers, hat, kind, gear, trim] = rolls(rand, 7);
  const { brights, ink, light, snow } = colors;
  const coat = contrastingColor(snow, [pick(brights, jacket), ...brights, ink], 1.5);
  const cap = contrastingColor(coat, [pick([...brights, ink], hat), ...brights, ink, light], 1.25);
  return {
    skin: pick(colors.skins, skin),
    jacket: coat,
    trim: contrastingColor(coat, [pick([light, ...brights], trim), light, ink], 1.6),
    trousers: contrastingColor(coat, [pick([ink, ink, ...brights], trousers), ink, light, ...brights], 1.4),
    hat: contrastingColor(snow, [cap, coat], 1.3),
    kind: Math.floor(kind * 4),
    gear: contrastingColor(snow, [pick([...brights, ink], gear), ink], 1.7),
    gearTrim: pick([light, ...brights], trim),
  };
}

/** A head around (0, 0), seen from the side (`facing` 1) or from the front. */
function drawHead(brush: Brush, look: Look, colors: Colors, facing: 0 | 1) {
  const { ctx, px, flat } = brush;
  const { ink, light } = colors;
  brush.disc(look.skin, 0, 0, 0.108);
  const dome = (color: string, size: number, from: number, to: number) => {
    ctx.fillStyle = flat ?? color;
    ctx.beginPath();
    ctx.arc(0, 0, size, from, to);
    ctx.closePath();
    ctx.fill();
  };
  if (look.kind === 0 || look.kind === 3) {
    // Helmet
    dome(look.hat, 0.13, Math.PI * (facing ? 0.8 : 0.98), Math.PI * (facing ? 1.98 : 2.02));
    if (!flat) brush.line(look.trim, 0.03, facing ? [[-0.09, -0.075], [0.06, -0.11]] : [[0, -0.125], [0, -0.05]]);
  } else {
    // Knitted hat with a bobble
    dome(look.hat, 0.125, Math.PI, TAU);
    brush.line(look.trim, 0.045, [[-0.1, -0.02], [0.1, -0.02]]);
    brush.disc(look.trim, -0.02, -0.145, 0.045);
  }
  if (!flat && px < 0.05) {
    if (look.kind === 0 || look.kind === 2) {
      brush.line(ink, 0.066, facing ? [[0.02, -0.005], [0.095, -0.005]] : [[-0.055, -0.005], [0.055, -0.005]]);
      brush.line(contrastingColor(ink, [look.jacket, light], 2), 0.036, facing ? [[0.04, -0.008], [0.09, -0.008]] : [[-0.045, -0.005], [0.045, -0.005]]);
    } else {
      const dot = contrastingColor(look.skin, [ink, light], 2.5);
      for (const x of facing ? [0.06] : [-0.04, 0.04]) brush.disc(dot, x, 0.016, 0.0145);
    }
    ctx.lineWidth = 0.014;
    ctx.strokeStyle = contrastingColor(look.skin, [ink, light], 2.5);
    ctx.beginPath();
    ctx.arc(facing ? 0.045 : 0, 0.042, 0.03, 0.2, facing ? 1.8 : 2.9);
    ctx.stroke();
  }
}

function drawPerson(brush: Brush, pose: Pose, look: Look, colors: Colors, { big = 1, poles = 0, facing = 1 }: { big?: number; poles?: number; facing?: 0 | 1 } = {}) {
  const { ctx, px, flat } = brush;
  const { hip, neck, head, arms, legs } = pose;
  const { ink, snow } = colors;
  type Piece = [color: string, width: number, points: P[]];
  const arm = ([ex, ey, hx, hy]: Limb): Piece[] => [
    [look.jacket, 0.115, [between(neck, hip, 0.08), [ex, ey], [hx, hy]]],
    [look.trim, 0.105, [between([ex, ey], [hx, hy], 0.92), [hx, hy]]],
  ];
  const leg = ([kx, ky, fx, fy]: Limb): Piece[] => [
    [look.trousers, 0.145, [hip, [kx, ky], between([kx, ky], [fx, fy], 0.7)]],
    [ink, 0.13, [between([kx, ky], [fx, fy], 0.8), [fx, fy - 0.03], [fx + 0.05 * facing, fy - 0.03]]],
  ];
  const chest = between(neck, hip, 0.14);
  const back = [...arm(arms[1]), ...leg(legs[1]), ...leg(legs[0])];
  const front: Piece[] = [
    [look.jacket, 0.22, [chest, between(neck, hip, 0.95)]],
    ...((look.kind % 2 ? [[look.trim, 0.2, [between(neck, hip, 0.42), between(neck, hip, 0.5)]]] : [[look.trim, 0.04, [between(neck, hip, 0.2), between(neck, hip, 0.95)]]]) as Piece[]),
  ];
  const near = arm(arms[0]);
  const gap = Math.max(0.05, px * 1.2);
  const [hx, hy] = head;
  const r = 0.112 * big;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (!flat) {
    for (const [, width, points] of [...back, ...front, ...near]) brush.line(snow, width + gap, points);
    brush.disc(snow, hx, hy, r + gap / 2);
  }
  const drawPole = ([, , x, y]: Limb) => {
    // Trailing behind, or planted in the snow
    const end: P = poles === 2 ? [x + 0.03, 0.02] : [x - 0.46, y + 0.24];
    brush.line(ink, 0.024, [[x, y], end]);
    const ring = between([x, y], end, 0.88);
    brush.line(ink, 0.024, [[ring[0] - 0.035, ring[1] - 0.02], [ring[0] + 0.035, ring[1] + 0.02]]);
  };
  if (poles) drawPole(arms[1]);
  for (const [color, width, points] of [...back, ...front]) brush.line(color, width, points);
  // Scarf
  if (look.kind > 1) brush.line(look.trim, 0.075, facing ? [[neck[0] + 0.04, neck[1]], [neck[0] - 0.08, neck[1] + 0.01], [neck[0] - 0.3, neck[1] - 0.05]] : [[neck[0] - 0.08, neck[1]], [neck[0] + 0.08, neck[1]], [neck[0] + 0.09, neck[1] + 0.2]]);

  ctx.save();
  ctx.translate(hx, hy);
  ctx.rotate(facing ? Math.atan2(hy - neck[1], hx - neck[0]) + Math.PI / 2 : 0);
  ctx.scale(big, big);
  drawHead(brush, look, colors, facing);
  ctx.restore();
  if (poles) drawPole(arms[0]);
  for (const [color, width, points] of near) brush.line(color, width, points);
}

/** Two skis along the x axis, or one board. */
function drawGear(brush: Brush, board: boolean, look: Look, colors: Colors) {
  const { ctx, px, flat } = brush;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const gap = Math.max(0.05, px * 1.2);
  const long: P[][] = board
    ? [[[-0.52, -0.05], [-0.42, 0], [0.42, 0], [0.54, -0.05]]]
    : [[[-0.46, -0.035], [0.46, -0.035], [0.6, -0.085]], [[-0.52, 0.035], [0.4, 0.035], [0.54, -0.015]]];
  const width = board ? 0.105 : 0.045;
  if (!flat) for (const ski of long) brush.line(colors.snow, width + gap, ski);
  for (const ski of long) {
    brush.line(look.gear, width, ski);
    if (!flat && px < 0.035) brush.line(contrastingColor(look.gear, [look.gearTrim, colors.light], 1.4), width * 0.4, board ? [[0.16, 0], [0.36, 0]] : [between(ski[0], ski[1], 0.72), between(ski[0], ski[1], 0.96)]);
  }
}

type Rider = 'ski' | 'board' | 'kid' | 'jump' | 'tumble';

/** Someone at the end of a track. `slope` is the angle of the track below the horizon. */
function drawRider(brush: Brush, kind: Rider, rolled: readonly number[], look: Look, slope: number, colors: Colors) {
  const { ctx } = brush;
  const [poseRoll, boardRoll] = rolled;
  if (kind === 'tumble') return drawTumble(brush, rolled, look, colors);
  if (kind === 'kid') {
    // A snow plough: the tips of the skis point at each other.
    ctx.save();
    ctx.scale(0.76, 0.76);
    ctx.lineCap = 'round';
    for (const s of [-1, 1]) {
      const ski: P[] = [[s * 0.34, -0.12], [s * 0.05, 0.28], [s * 0.03, 0.32]];
      if (!brush.flat) brush.line(colors.snow, 0.12, ski);
      brush.line(look.gear, 0.065, ski);
    }
    drawPerson(brush, PLOUGH, look, colors, { big: 1.32, facing: 0 });
    ctx.restore();
    return;
  }
  const board = kind === 'board' || (kind === 'jump' && boardRoll < 0.5);
  ctx.save();
  if (kind === 'jump') ctx.rotate(-0.3);
  ctx.rotate(slope * (kind === 'jump' ? 0.5 : 0.92));
  drawGear(brush, board, look, colors);
  ctx.rotate(-slope * 0.55);
  ctx.translate(0, -0.03);
  drawPerson(brush, kind === 'jump' ? JUMP : pick(board ? BOARDING : SKIING, poseRoll), look, colors, { poles: board || kind === 'jump' ? 0 : poseRoll > 0.66 && poseRoll < 0.84 ? 2 : 1 });
  ctx.restore();
}

/** The big one: a ball of snow with skis, a pole, boots and a happy face sticking out. */
function drawTumble(brush: Brush, rolled: readonly number[], look: Look, colors: Colors) {
  const { ctx, flat } = brush;
  const [turn, flip] = rolled;
  ctx.lineCap = 'round';
  ctx.save();
  ctx.translate(0, -0.42);
  ctx.rotate((turn - 0.5) * 0.7);
  const stick = (angle: number, from: number, to: number, width: number, color: string) => {
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    const points: P[] = [[c * from, s * from], [c * to, s * to]];
    if (!flat) brush.line(colors.snow, width + 0.06, points);
    brush.line(color, width, points);
  };
  stick(-2.5, 0.2, 0.98, 0.055, look.gear);
  stick(-0.35, 0.2, 1.02, 0.055, look.gear);
  stick(-1.95, 0.2, 0.9, 0.028, colors.ink);
  stick(0.35, 0.2, 0.86, 0.028, colors.ink);
  stick(-0.8, 0.2, 0.6, 0.15, look.trousers);
  stick(-0.8, 0.6, 0.68, 0.15, colors.ink);
  stick(2.7, 0.2, 0.62, 0.12, look.jacket);
  stick(2.7, 0.62, 0.68, 0.12, look.trim);
  const puffs = range(0, TAU, 11).slice(1);
  const ball = (color: string, grow: number, dx: number, dy: number) => {
    brush.disc(color, dx, dy, 0.42 + grow);
    puffs.forEach((a, i) => brush.disc(color, dx + Math.cos(a) * 0.36, dy + Math.sin(a) * 0.36, 0.12 + (i % 3) * 0.025 + grow));
  };
  ball(colors.shade, 0.035, 0, 0);
  if (!flat) {
    ball(colors.hollow, 0, 0, 0);
    ball(colors.light, -0.03, -0.045, -0.045);
    ctx.lineWidth = 0.03;
    ctx.strokeStyle = colors.shade;
    for (const [x, y, r] of [[0.16, 0.2, 0.12], [-0.2, 0.18, 0.09], [0.24, -0.14, 0.08]]) {
      ctx.beginPath();
      ctx.arc(x, y, r, 0.1, 2.2);
      ctx.stroke();
    }
    ctx.translate(-0.05, -0.08);
    ctx.rotate(flip < 0.5 ? 2.7 : 0.5);
    ctx.scale(1.5, 1.5);
    brush.disc(colors.shade, 0, 0.005, 0.16);
    drawHead(brush, look, colors, 0);
  }
  ctx.restore();
}

// ── Things that stand about ─────────────────────────────────────────────────

function drawFir(brush: Brush, [tone, slim, snowy, swing]: readonly number[], tall: number, colors: Colors) {
  const { flat, px, ctx } = brush;
  const green = pick(colors.greens, tone);
  const dark = lerpColor(green, colors.ink, 0.3);
  const wide = tall * (0.27 + slim * 0.09);
  const tiers = tall / px > 60 ? 5 : tall / px > 26 ? 4 : 3;
  const gap = Math.max(tall * 0.022, px * 1.2);
  const tierAt = (i: number) => {
    const t = i / tiers;
    const top = -tall * (0.99 - t * 0.7);
    const bottom = -tall * (0.99 - (t + 1.42 / tiers) * 0.7) + tall * 0.02;
    return { top, bottom: Math.min(-tall * 0.1, bottom), half: wide * (0.36 + 0.64 * ((i + 1) / tiers)) };
  };
  const teeth = 5;
  const skirt = (i: number, grow = 0): P[] => {
    const { top, bottom, half } = tierAt(i);
    const hem = range(1, -1, teeth * 2).map((k, j): P => [k * (half + grow), bottom + grow + (j % 2 ? -tall * 0.035 : tall * 0.012) - Math.abs(k) * tall * 0.035]);
    return [[0, top - grow * 1.4], ...hem];
  };
  if (!flat) for (let i = 0; i < tiers; i++) brush.shape(colors.snow, skirt(i, gap));
  brush.shape(colors.bark, [[-tall * 0.03, 0], [-tall * 0.024, -tall * 0.2], [tall * 0.024, -tall * 0.2], [tall * 0.03, 0]]);
  if (!flat) brush.disc(colors.hollow, 0, 0.0, wide * 0.42, tall * 0.02);
  for (let i = tiers - 1; i >= 0; i--) {
    const { top, bottom, half } = tierAt(i);
    brush.shape(green, skirt(i));
    if (flat) continue;
    // The side away from the sun
    brush.shape(dark, [[0, top], ...range(1, 0, teeth).map((k, j): P => [k * half, bottom + (j % 2 ? -tall * 0.035 : tall * 0.012) - k * tall * 0.035])]);
    // Snow lies on the near side of each tier.
    if (snowy > 0.12) {
      const s = (k: number, t: number): P => [-k * half * t, mix(top, bottom - tall * 0.04, t)];
      brush.shape(colors.light, [[tall * 0.012, top - tall * 0.012], s(1.0, 0.86), s(0.72, 0.8), s(0.6, 0.98 - swing * 0.1), s(0.34, 0.72), s(0.16, 0.92), [half * 0.12, mix(top, bottom, 0.55)]]);
    }
  }
  if (!flat && snowy > 0.12) {
    ctx.lineCap = 'round';
    brush.line(colors.light, tall * 0.03, [[0, -tall * 1.0], [0, -tall * 0.95]]);
  }
}

const BYSTANDERS = ['friends', 'angel', 'strapping', 'snowman', 'sledge', 'photo', 'dog', 'friends'] as const;

function drawBystander(brush: Brush, kind: (typeof BYSTANDERS)[number], rand: Rand, colors: Colors) {
  const { ctx, flat } = brush;
  const [a, b, c] = rolls(rand, 3);
  const [one, two] = [newLook(forkRand(rand), colors), newLook(forkRand(rand), colors)];
  const { ink, light, snow, brights } = colors;
  ctx.lineCap = 'round';
  const inSnow = (x: number, look: Look) => {
    for (const dx of [0, 0.09]) {
      const ski: P[] = [[x + dx, 0.02], [x + dx + 0.02, -0.98]];
      if (!flat) brush.line(snow, 0.1, ski);
      brush.line(look.gear, 0.055, ski);
    }
    if (!flat) brush.disc(light, x + 0.045, 0.02, 0.13, 0.05);
  };
  const at = (x: number, y: number, size: number, draw: () => void) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(size, Math.abs(size));
    draw();
    ctx.restore();
  };
  if (kind === 'friends') {
    inSnow(-0.56, one);
    at(-0.22, 0, 1, () => drawPerson(brush, STANDING[0], one, colors, { facing: 0, poles: 2 }));
    at(0.32, 0.06, b < 0.4 ? 0.72 : 0.96, () => drawPerson(brush, pick([STANDING[2], STANDING[0]], a), two, colors, { facing: 0, big: b < 0.4 ? 1.3 : 1 }));
  } else if (kind === 'photo') {
    at(0, 0, a < 0.5 ? 1 : -1, () => {
      drawPerson(brush, STANDING[1], one, colors);
      brush.shape(ink, [[0.17, -0.94], [0.32, -0.94], [0.32, -0.83], [0.17, -0.83]]);
    });
    inSnow(-0.46, one);
  } else if (kind === 'strapping') {
    at(0, 0, a < 0.5 ? 1 : -1, () => {
      ctx.save();
      ctx.translate(0.3, 0.02);
      ctx.rotate(-0.12);
      drawGear(brush, true, one, colors);
      ctx.restore();
      drawPerson(brush, SITTING, one, colors);
    });
  } else if (kind === 'angel') {
    // The mark of arms and legs in the snow, with the one who made it
    if (flat) return;
    ctx.save();
    ctx.translate(0, -0.35);
    ctx.rotate((a - 0.5) * 0.8);
    for (const s of [-1, 1]) {
      ctx.fillStyle = colors.hollow;
      ctx.beginPath();
      ctx.moveTo(0, -0.12);
      ctx.arc(0, -0.12, 0.58, s > 0 ? -1.1 : Math.PI - 0.5, s > 0 ? 0.5 : Math.PI + 1.1);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(0, 0.06);
      ctx.arc(0, 0.06, 0.6, Math.PI / 2 - (s > 0 ? 0.62 : 0), Math.PI / 2 + (s > 0 ? 0 : 0.62));
      ctx.fill();
    }
    drawPerson(brush, { hip: [0, 0.08], neck: [0, -0.22], head: [0, -0.4], arms: [[0.2, -0.3, 0.42, -0.42], [-0.2, -0.3, -0.42, -0.42]], legs: [[0.14, 0.3, 0.24, 0.52], [-0.14, 0.3, -0.24, 0.52]] }, one, colors, { facing: 0 });
    ctx.restore();
  } else if (kind === 'snowman') {
    const balls: [number, number][] = [[-0.24, 0.27], [-0.62, 0.2], [-0.9, 0.14]];
    if (!flat) for (const [y, r] of balls) brush.disc(colors.shade, 0, y, r + 0.03);
    for (const s of [-1, 1]) brush.line(colors.bark, 0.03, [[s * 0.14, -0.62], [s * 0.44, -0.78 - a * 0.1], [s * 0.52, -0.9 - a * 0.1]]);
    for (const [y, r] of balls) {
      brush.disc(colors.hollow, 0, y, r);
      if (!flat) brush.disc(light, -r * 0.12, y - r * 0.1, r * 0.86);
    }
    if (flat) return;
    for (const [x, y] of [[-0.05, -0.93], [0.05, -0.93], [0, -0.68], [0, -0.57], [0, -0.3]]) brush.disc(ink, x, y, 0.022);
    brush.shape(nearestHue(brights, 28), [[0, -0.9], [0.17, -0.86], [0, -0.85]]);
    brush.line(one.jacket, 0.08, [[-0.14, -0.77], [0.14, -0.77], [0.17, -0.52]]);
    brush.shape(ink, [[-0.2, -0.99], [0.2, -0.99], [0.2, -1.03], [0.12, -1.03], [0.11, -1.24], [-0.11, -1.24], [-0.12, -1.03], [-0.2, -1.03]]);
    brush.line(one.jacket, 0.04, [[-0.1, -1.07], [0.1, -1.07]]);
  } else if (kind === 'sledge') {
    at(0, 0, a < 0.5 ? 1 : -1, () => {
      ctx.rotate(0.3);
      const wood = one.gear;
      if (!flat) brush.line(snow, 0.16, [[-0.42, 0], [0.42, 0], [0.56, -0.14]]);
      brush.line(wood, 0.045, [[-0.42, 0], [0.42, 0], [0.56, -0.16]]);
      brush.line(wood, 0.06, [[-0.4, -0.13], [0.42, -0.13]]);
      for (const x of [-0.3, 0.0, 0.3]) brush.line(wood, 0.04, [[x, -0.13], [x, 0]]);
      const sit: Pose = { hip: [-0.18, -0.24], neck: [-0.22, -0.56], head: [-0.18, -0.73], arms: [[0.0, -0.42, 0.18, -0.38], [-0.36, -0.7, -0.44, -0.9]], legs: [[0.1, -0.36, 0.34, -0.16], [0.04, -0.34, 0.26, -0.16]] };
      drawPerson(brush, sit, one, colors);
      if (c < 0.6) at(0.22, -0.02, 0.7, () => drawPerson(brush, { ...sit, arms: [[0.04, -0.7, 0.14, -0.9], [-0.3, -0.7, -0.36, -0.92]] }, two, colors, { big: 1.3 }));
    });
  } else {
    at(0, 0, a < 0.5 ? 0.92 : -0.92, () => {
      // A rescue dog with its little barrel
      const fur = contrastingColor(snow, [nearestHue(brights, 30), ink], 1.4);
      const chest = contrastingColor(fur, [light, ink], 1.4);
      const parts: [string, number, P[]][] = [
        [fur, 0.12, [[-0.3, -0.36], [-0.32, -0.06]]], [fur, 0.12, [[0.2, -0.36], [0.24, -0.06]]], [fur, 0.12, [[-0.18, -0.34], [-0.16, -0.04]]], [fur, 0.12, [[0.1, -0.36], [0.1, -0.04]]],
        [fur, 0.11, [[-0.36, -0.46], [-0.52, -0.58], [-0.54, -0.72]]], [fur, 0.34, [[-0.2, -0.44], [0.14, -0.46]]], [chest, 0.2, [[0.22, -0.4], [0.26, -0.56]]],
      ];
      if (!flat) for (const [, width, points] of parts) brush.line(snow, width + 0.06, points);
      if (!flat) brush.disc(snow, 0.36, -0.72, 0.21);
      for (const [color, width, points] of parts) brush.line(color, width, points);
      brush.disc(fur, 0.36, -0.72, 0.175);
      brush.disc(chest, 0.47, -0.66, 0.11, 0.09);
      brush.shape(contrastingColor(fur, [ink, light], 1.4), [[0.26, -0.86], [0.18, -0.6], [0.3, -0.62], [0.34, -0.8]]);
      brush.disc(ink, 0.56, -0.7, 0.035);
      brush.disc(ink, 0.42, -0.77, 0.02);
      brush.line(one.jacket, 0.13, [[0.24, -0.42], [0.36, -0.42]]);
      brush.line(ink, 0.02, [[0.3, -0.36], [0.3, -0.48]]);
    });
  }
}

/** Two or three people on a chair that hangs from (0, 0), seen from the front. */
function drawChair(brush: Brush, rand: Rand, crowd: number, colors: Colors) {
  const { ctx } = brush;
  const { ink, light } = colors;
  const seats = rolls(rand, 3);
  const looks = [forkRand(rand), forkRand(rand), forkRand(rand)].map((stream) => newLook(stream, colors));
  ctx.lineCap = 'round';
  brush.line(colors.metal, 0.05, [[0, 0], [0, 0.42], [-0.42, 0.46], [-0.46, 0.98]]);
  brush.line(colors.metal, 0.05, [[0, 0.42], [0.42, 0.46], [0.46, 0.98]]);
  brush.disc(ink, 0, 0.0, 0.07, 0.05);
  const back = looks[0].jacket;
  brush.shape(back, [[-0.45, 0.62], [0.45, 0.62], [0.45, 0.86], [-0.45, 0.86]]);
  seats.forEach((seat, i) => {
    if (seat > crowd) return;
    ctx.save();
    ctx.translate((i - 1) * 0.29, 1.34);
    ctx.scale(0.86, 0.86);
    const look = looks[i];
    for (const x of [-0.06, 0.08]) {
      if (!brush.flat) brush.line(colors.snow, 0.1, [[x, 0.02], [x + 0.03, 0.2]]);
      brush.line(look.gear, 0.055, [[x - 0.02, -0.1], [x + 0.04, 0.26]]);
    }
    drawPerson(brush, { hip: [0, -0.4], neck: [0, -0.7], head: [0, -0.88], arms: [[0.14, -0.54, 0.1, -0.4], [-0.14, -0.54, -0.1, -0.4]], legs: [[0.08, -0.3, 0.08, 0], [-0.07, -0.3, -0.06, 0]] }, look, colors, { facing: 0 });
    ctx.restore();
  });
  brush.shape(lerpColor(back, light, 0.3), [[-0.48, 0.96], [0.48, 0.96], [0.48, 1.03], [-0.48, 1.03]]);
}

// ── Tracks ──────────────────────────────────────────────────────────────────

interface Track {
  end: P;
  /** From the oldest point down to the one who made it. */
  points: P[];
  turns: { index: number; side: number }[];
  slope: number;
  heading: 1 | -1;
  rider: Rider;
  gates: boolean;
  priority: number;
  school: number;
  rand: Rand;
}

/** A swing that is nearly straight between its turns, from -1 to 1. */
const swing = (t: number) => Math.asin(0.94 * Math.sin(t)) / Math.asin(0.94);

function makeTrack(place: Rand, x: number, y: number): Track {
  const [phase, wide, beat, long, tilt, kind, gate, priority, school] = rolls(place, 9);
  const period = 0.25 + beat * 0.13;
  const amplitude = 0.075 + wide * 0.05;
  const length = 1.0 + long * 0.55;
  const lean = (tilt - 0.5) * 0.34;
  const heading = phase < 0.5 ? 1 : -1;
  const rider: Rider = kind < 0.4 ? 'ski' : kind < 0.67 ? 'board' : kind < 0.79 ? 'kid' : kind < 0.89 ? 'jump' : 'tumble';
  const side = (back: number): P => {
    const t = (-back / period) * TAU;
    return [x - back * lean + amplitude * heading * swing(t), y - back];
  };
  const steps = Math.ceil(length / 0.014);
  const points = range(length, 0, steps).map(side);
  const turns: Track['turns'] = [];
  for (let k = 0; ; k++) {
    const back = period * (0.25 + k * 0.5);
    if (back > length) break;
    turns.push({ index: Math.round((1 - back / length) * steps), side: heading * (k % 2 ? 1 : -1) });
  }
  const [a, b] = [points[steps - 3], points[steps]];
  return {
    end: [x, y],
    points,
    turns,
    slope: Math.atan2(b[1] - a[1], Math.abs(b[0] - a[0])),
    heading,
    rider,
    gates: gate < 0.24 && rider !== 'kid',
    priority,
    school: school < 0.34 ? 1 : 0,
    rand: forkRand(place),
  };
}

// scheme-mode: semantic — trees use the greenest colour, snow shadows the bluest, clothes and skis the rest
export const skiSlopeZigzags: PatternGenerator = {
  name: 'ski-slope-zigzags',
  displayName: 'Ski Slope Zigzags',
  description:
    'A snowy mountain slope from above, crossed by zigzag tracks of skiers and snowboarders, with snowy fir trees, long blue shadows, slalom poles, a chairlift, a snowman and a big tumble. Winter sport, piste, holiday.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const trackDensity = getParam(options, paramDefs, 'trackDensity');
    const skiers = getParam(options, paramDefs, 'skiers');
    const trees = getParam(options, paramDefs, 'trees');
    const granularity = getParam(options, paramDefs, 'granularity');

    const place = forkPlaces(rand);
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const light = byLight[0];
    const ink = byLight[byLight.length - 1];
    const dark = contrastRatio(bg, '#000000') < 4.5;
    const single = fgColors.every((color) => color === fgColors[0]);
    const chromatic = single ? fgColors : withoutColor(fgColors, ink);
    const blue = nearestHue(chromatic, 215);
    const green = nearestHue(chromatic, 140);
    const snow = dark ? lerpColor(bg, lerpColor(blue, light, 0.35), 0.24) : lerpColor(light, blue, 0.05);
    const brights = single ? fgColors : withoutColor(chromatic, green);
    const colors: Colors = {
      light: dark ? lerpColor(light, blue, 0.08) : light,
      ink: dark ? lerpColor(bg, '#000000', 0.3) : ink,
      snow,
      hollow: dark ? lerpColor(snow, light, 0.16) : lerpColor(light, blue, 0.17),
      shade: dark ? lerpColor(bg, '#000000', 0.12) : lerpColor(light, blue, 0.36),
      track: dark ? lerpColor(snow, light, 0.62) : lerpColor(light, blue, 0.72),
      greens: single
        ? [lerpColor(snow, green, 0.82), lerpColor(snow, green, 0.66), green]
        : dark
          ? [lerpColor(green, bg, 0.3), lerpColor(green, bg, 0.44), lerpColor(lerpColor(green, nearestHue(chromatic, 180), 0.6), bg, 0.36)]
          : [green, lerpColor(green, ink, 0.24), lerpColor(green, nearestHue(chromatic, 180), 0.35)],
      bark: contrastingColor(snow, [lerpColor(nearestHue(brights, 28), dark ? bg : ink, 0.5), ink, light], 1.6),
      brights,
      skins: hasWarmth(fgColors) ? ['#f0c39c', '#d99a6c', '#a9683f', '#7a4527'] : [lerpColor(light, brights[0], 0.2), lerpColor(light, ink, 0.35), lerpColor(light, brights[0], 0.45)],
      metal: dark ? lerpColor(light, bg, 0.4) : lerpColor(ink, light, 0.25),
    };

    const unit = Math.min(width, height) / granularity;
    const reachX = width / 2 / unit;
    const reachY = height / 2 / unit;
    const px = 1 / unit;
    const brush = new Brush(ctx, px);
    const shadow = new Brush(ctx, px, colors.shade);
    ctx.fillStyle = snow;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // ── Who goes where
    const margin = 0.75;
    const lift = rolls(place(0), 3);
    const LIFTS = 2.5;
    const liftX = (k: number, y: number) => (k + lift[0]) * LIFTS + (lift[1] < 0.5 ? -1 : 1) * 0.36 * y;
    const fromLift = (x: number, y: number) => {
      const k = Math.round((x - liftX(0, y)) / LIFTS);
      return Math.abs(x - liftX(k, y));
    };
    const all: Track[] = [];
    for (let col = Math.floor((-reachX - margin - 0.5) / LANE); col * LANE < reachX + margin + 0.5; col++) {
      for (let row = Math.floor((-reachY - margin - 0.5) / SPAN) - 1; (row - 1) * SPAN < reachY + margin + 2; row++) {
        const own = place(1, col, row);
        const [there, jx, jy] = rolls(own, 3);
        const track = makeTrack(own, (col + 0.5 + (jx - 0.5) * 0.5) * LANE, (row + ((col * 0.382) % 1) + (jy - 0.5) * 0.5) * SPAN);
        if (there < trackDensity * 0.94) all.push(track);
      }
    }
    const far = (a: P, b: P) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    const tracks = all.filter((track) => all.every((other) => other === track || other.priority < track.priority || far(other.end, track.end) > 0.17));

    // Marks where tracks and people are, so that nothing else stands there
    const CELL = 0.06;
    const taken = new Map<string, number>();
    const mark = (x: number, y: number, weight: number) => {
      const key = `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`;
      taken.set(key, Math.max(taken.get(key) ?? 0, weight));
    };
    const busy = (x: number, y: number, r: number, weight = 1) => {
      for (let cx = Math.floor((x - r) / CELL); cx * CELL < x + r; cx++) {
        for (let cy = Math.floor((y - r) / CELL); cy * CELL < y + r; cy++) if ((taken.get(`${cx},${cy}`) ?? 0) >= weight) return true;
      }
      return false;
    };
    const people: { x: number; y: number; draw: (to: Brush) => void }[] = [];
    const addPerson = (x: number, y: number, size: number, draw: (to: Brush) => void) => {
      for (const up of [0, 0.4, 0.8]) mark(x, y - up * size, 2);
      if (Math.abs(x) < reachX + 0.35 && Math.abs(y) < reachY + 0.35) {
        people.push({
          x,
          y,
          draw: (to) => {
            ctx.scale(size, size);
            draw(to.scaled(size));
          },
        });
      }
    };
    // With few skiers about, some have long gone and fresh snow covers what they left.
    const gone = (track: Track) => track.priority < 0.8 - skiers;
    for (const track of tracks) {
      const { points, end, rider, rand: own, slope, heading, school } = track;
      points.forEach(([x, y], i) => i % 3 === 0 && mark(x, y, 1));
      const rolled = rolls(own, 3);
      const look = newLook(forkRand(own), colors);
      if (gone(track)) continue;
      addPerson(end[0], end[1], BODY * (rider === 'tumble' ? 1.12 : 1), (to) => {
        ctx.scale(rider === 'kid' ? 1 : heading, 1);
        if (rider === 'jump' && !to.flat) ctx.translate(-0.1, -0.42);
        drawRider(to, rider, rolled, look, slope, colors);
      });
      // A ski school follows its teacher down the same track.
      if (school && (rider === 'ski' || rider === 'kid')) {
        for (let i = 1; i <= 4; i++) {
          const [pose, there] = rolls(own, 2);
          const kid = newLook(forkRand(own), colors);
          const at = points.length - 1 - i * 11;
          if (there > skiers || at < 4) continue;
          const [x, y] = points[at];
          addPerson(x, y, BODY * 0.8, (to) => drawRider(to, 'kid', [pose, 0], kid, 0, colors));
        }
      }
    }
    const GRID = 0.3;
    for (let col = Math.floor((-reachX - 0.6) / GRID); col * GRID < reachX + 0.6; col++) {
      for (let row = Math.floor((-reachY - 0.6) / GRID); row * GRID < reachY + 0.6; row++) {
        const [there, jx, jy, kind] = rolls(place(2, col, row), 4);
        const [x, y] = [(col + 0.2 + jx * 0.6) * GRID, (row + 0.2 + jy * 0.6) * GRID];
        if (there > skiers * 0.62 || busy(x, y - 0.045, 0.062) || fromLift(x, y) < 0.16) continue;
        const what = pick(BYSTANDERS, kind);
        addPerson(x, y, BODY * (what === 'snowman' ? 1.05 : 0.94), (to) => drawBystander(to, what, place(8, col, row), colors));
      }
    }

    // Trees: a smaller one gives way to a larger one.
    const sizes = [
      { cell: 0.2, tall: 0.34, room: 0.06, share: 0.95 },
      { cell: 0.15, tall: 0.22, room: 0.042, share: 0.9 },
      { cell: 0.1, tall: 0.12, room: 0.026, share: 0.62 },
    ];
    interface Tree {
      x: number;
      y: number;
      tall: number;
      room: number;
      rank: number;
      looks: number[];
    }
    const forest: Tree[] = [];
    sizes.forEach(({ cell, tall, room, share }, tier) => {
      if (tall < px * 5) return;
      for (let col = Math.floor((-reachX - 0.45) / cell); col * cell < reachX + 0.45; col++) {
        for (let row = Math.floor((-reachY - 0.45) / cell); row * cell < reachY + 0.6; row++) {
          const own = place(3 + tier, col, row);
          const [there, jx, jy, size, rank] = rolls(own, 5);
          const [x, y] = [(col + jx) * cell, (row + jy) * cell];
          if (there > trees * share || busy(x, y - room * 0.4, room)) continue;
          const high = tall * (0.82 + size * 0.36);
          // Nobody should be hidden behind the branches.
          if ([0.25, 0.5, 0.75].some((up) => busy(x, y - high * up, room * (1.25 - up), 2)) || fromLift(x, y - high * 0.6) < 0.1) continue;
          forest.push({ x, y, tall: high, room, rank: rank - tier, looks: rolls(own, 4) });
        }
      }
    });
    // Trees may stand shoulder to shoulder, but not with a trunk on the top of the next one.
    const clash = (a: Tree, b: Tree) =>
      Math.hypot(a.x - b.x, (a.y - b.y) * 1.5) < (a.room + b.room) * 0.95 ||
      (Math.abs(a.x - b.x) < (a.room + b.room) * 0.72 && Math.abs(a.y - b.y) < (a.y > b.y ? a : b).tall * 1.04);
    const standing = forest.filter((tree) => forest.every((other) => other === tree || other.rank < tree.rank || !clash(tree, other)));

    // ── The snow: soft hollows, then the tracks
    const HOLLOW = 0.44;
    for (let col = Math.floor((-reachX - 0.4) / HOLLOW) - 1; (col - 1) * HOLLOW < reachX + 0.4; col++) {
      for (let row = Math.floor((-reachY - 0.4) / HOLLOW) - 1; (row - 1) * HOLLOW < reachY + 0.4; row++) {
        const [there, jx, jy, long, bow] = rolls(place(6, col, row), 5);
        if (there > 0.8) continue;
        const [x, y] = [(col + jx) * HOLLOW, (row + jy) * HOLLOW];
        const w = 0.22 + long * 0.26;
        ctx.fillStyle = lerpColor(snow, colors.hollow, 0.34);
        ctx.beginPath();
        ctx.moveTo(x - w, y);
        ctx.bezierCurveTo(x - w * 0.5, y - 0.03, x + w * 0.2, y - 0.05 - bow * 0.03, x + w, y - 0.03);
        ctx.bezierCurveTo(x + w * 0.5, y + 0.07 + bow * 0.06, x - w * 0.4, y + 0.09 + bow * 0.06, x - w, y);
        ctx.fill();
      }
    }
    const seen = ({ points, end }: Track) => end[1] > -reachY - 0.1 && points[0][1] < reachY + 0.1 && points.some(([x]) => Math.abs(x) < reachX + 0.1);
    for (const track of tracks) {
      if (!seen(track)) continue;
      const { points, turns, rider, gates } = track;
      const old = gone(track);
      const carve = rider === 'board' ? 0.0068 : 0.0085;
      const last = points.length - 1;
      // On a small scale the two fine lines melt together, so the band between them has to carry the zigzag.
      const small = Math.max(0, Math.min(1, px * 170 - 0.25));
      const pressed = dark ? lerpColor(snow, colors.track, 0.16 + small * 0.4) : lerpColor(colors.hollow, colors.shade, 0.15 + small * 0.85);
      // Older parts are half covered with fresh snow.
      const parts = range(0, 5, 5).map((part) => ({ from: Math.round((part / 6) * last), to: Math.round(((part + 1) / 6) * last), strength: old ? 0.72 * Math.sin(((part + 1) / 7) * Math.PI) : Math.min(1, 0.3 + part * 0.22) }));
      for (const { from, to, strength } of parts) brush.line(lerpColor(snow, pressed, strength), 0.026, points.slice(from, to + 1));
      for (const { from, to, strength } of parts) {
        const piece = points.slice(from, to + 1);
        for (const side of [-1, 1]) {
          const rail = piece.map((_, k): P => {
            const [a, b] = [points[Math.max(0, from + k - 1)], points[Math.min(last, from + k + 1)]];
            const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
            const [x, y] = points[from + k];
            return [x - ((b[1] - a[1]) / length) * side * carve, y + ((b[0] - a[0]) / length) * side * carve];
          });
          brush.line(lerpColor(snow, colors.track, strength), 0.0052, rail);
        }
      }
      // Snow thrown up on the outside of each turn
      const piles = forkRand(track.rand);
      turns.forEach(({ index, side }, k) => {
        const [thick, off] = rolls(piles, 2);
        const [x, y] = points[index];
        if (px < 0.012) {
          const strength = Math.max(0.3, 1 - k * 0.12) * (old ? 0.7 : 1);
          const crest = range(-1, 1, 10).map((at): [P, number] => [points[Math.max(0, Math.min(last, index + Math.round(at * 5 + off)))], Math.cos(at * 1.5)]);
          const ridge = (near: number, far: number): P[] => [
            ...crest.map(([[cx, cy]]): P => [cx + side * near, cy]),
            ...crest.reverse().map(([[cx, cy], bulge], i): P => [cx + side * (near + far * bulge * (0.82 + (i % 2) * 0.18)), cy + 0.012 * bulge]),
          ];
          brush.shape(lerpColor(snow, colors.shade, strength), ridge(0.012, 0.029 + thick * 0.012));
          crest.reverse();
          brush.shape(lerpColor(snow, colors.light, strength), ridge(0.012, 0.02 + thick * 0.01));
        }
        if (gates) {
          // A slalom pole with its flag stands inside the turn.
          const flag = k % 2 ? colors.brights[0] : pick(colors.brights, 0.5);
          const [gx, gy] = [x - side * 0.034, y + 0.004];
          brush.line(colors.shade, 0.006, [[gx, gy], [gx + 0.075, gy + 0.033]]);
          brush.line(colors.ink, 0.0055, [[gx, gy], [gx, gy - 0.085]]);
          brush.shape(flag, [[gx, gy - 0.085], [gx + side * -0.042, gy - 0.078], [gx + side * -0.042, gy - 0.05], [gx, gy - 0.052]]);
        }
      });
    }

    // ── Shadows first, then everything from the top of the slope to the bottom
    const objects = [
      ...people,
      ...standing.map((tree) => ({ x: tree.x, y: tree.y, tree })),
    ].sort((p, q) => p.y - q.y);
    for (const item of objects) {
      ctx.save();
      ctx.translate(item.x, item.y);
      ctx.transform(1, 0, -SHADOW[0], -SHADOW[1], 0, 0);
      if ('tree' in item) drawFir(shadow, item.tree.looks, item.tree.tall, colors);
      else item.draw(shadow);
      ctx.restore();
    }
    const cables: { k: number; side: number }[] = [];
    for (let k = Math.floor((-reachX - 1.2 - 0.36 * reachY) / LIFTS) - 1; k * LIFTS < reachX + 1.2 + 0.36 * reachY + LIFTS; k++) for (const side of [-1, 1]) cables.push({ k, side });
    const cable = ({ k, side }: { k: number; side: number }, y: number): P => [liftX(k, y) + side * 0.075, y];
    const [dropX, dropY] = [0.2, 0.17];
    const chairs = cables.flatMap((line) => {
      const list: { at: P; stream: () => Rand; side: number }[] = [];
      for (let i = Math.floor((-reachY - 0.4) / 0.38) - 1; i * 0.38 < reachY + 0.4; i++) {
        const at = cable(line, (i + lift[2] + (line.side > 0 ? 0.5 : 0)) * 0.38);
        if (Math.abs(at[0]) < reachX + 0.15 + dropX) list.push({ at, stream: () => place(7, line.k * 2 + (line.side > 0 ? 1 : 0), i), side: line.side });
      }
      return list;
    });
    const chairSize = 0.084;
    for (const line of cables) shadow.line(colors.shade, 0.005, [-reachY - 0.4, reachY + 0.4].map((y): P => [cable(line, y)[0] + dropX, y + dropY]));
    const load = (side: number) => (side > 0 ? 0.25 + skiers * 0.75 : skiers * 0.12);
    for (const { at: [x, y], stream, side } of chairs) {
      ctx.save();
      ctx.translate(x + dropX, y + dropY);
      ctx.transform(1, 0, 0.5, 0.55, 0, 0);
      ctx.scale(chairSize, chairSize);
      drawChair(shadow.scaled(chairSize), stream(), load(side), colors);
      ctx.restore();
    }

    for (const item of objects) {
      ctx.save();
      ctx.translate(item.x, item.y);
      if ('tree' in item) drawFir(brush, item.tree.looks, item.tree.tall, colors);
      else item.draw(brush);
      ctx.restore();
    }

    // ── The chairlift over it all
    const MAST = 1.15;
    for (const { k, side } of cables) {
      if (side > 0) continue;
      for (let i = Math.floor((-reachY - 0.6) / MAST) - 1; (i - 1) * MAST < reachY + 0.6; i++) {
        const y = (i + lift[1]) * MAST;
        const x = liftX(k, y);
        if (Math.abs(x) > reachX + 0.3) continue;
        brush.line(snow, 0.034, [[x, y], [x, y + 0.24]]);
        brush.line(colors.metal, 0.02, [[x, y], [x, y + 0.24]]);
        brush.disc(colors.light, x, y + 0.245, 0.034, 0.014);
        brush.line(snow, 0.032, [[x - 0.1, y], [x + 0.1, y]]);
        brush.line(colors.metal, 0.018, [[x - 0.1, y], [x + 0.1, y]]);
      }
    }
    for (const line of cables) brush.line(colors.metal, 0.0045, [cable(line, -reachY - 0.4), cable(line, reachY + 0.4)]);
    for (const { at: [x, y], stream, side } of chairs) {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(chairSize, chairSize);
      drawChair(brush.scaled(chairSize), stream(), load(side), colors);
      ctx.restore();
    }
    ctx.restore();
  },
};
