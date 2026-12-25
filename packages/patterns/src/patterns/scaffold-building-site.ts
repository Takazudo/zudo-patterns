import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bayWidth', label: 'Bay Width', min: 0.8, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'workers', label: 'Workers', min: 0.25, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'cover', label: 'Nets and Sheets', min: 0.1, max: 1, step: 0.05, defaultValue: 0.5 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type P = readonly [number, number];

const BAY = 0.38;
const LEVEL = 0.315;
/** Body height of a builder. */
const BODY = 0.205;
/** Where the back row of poles stands, seen from a little above and from the left. */
const BACK: P = [0.03, -0.03];

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: P, b: P, t: number): P => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const range = (from: number, to: number, steps: number) => Array.from({ length: steps + 1 }, (_, i) => mix(from, to, i / steps));

interface Colors {
  bg: string;
  light: string;
  ink: string;
  dark: boolean;
  pole: string;
  poleShine: string;
  poleBack: string;
  wood: string;
  woodSide: string;
  air: string;
  block: string;
  brick: string;
  plaster: string;
  paints: string[];
  hole: string;
  brights: string[];
  skins: string[];
  helmets: string[];
  net: string;
}

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

function trace(ctx: Ctx, points: readonly P[]) {
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
}

function line(ctx: Ctx, color: string, width: number, points: readonly P[]) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  trace(ctx, points);
  ctx.stroke();
}

function fill(ctx: Ctx, color: string, points: readonly P[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx, points);
  ctx.closePath();
  ctx.fill();
}

function box(ctx: Ctx, color: string, x: number, y: number, w: number, h: number) {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);
}

// ── Builders: 1 is the height of a grown-up, the feet stand at (0, 0) ───────

type Limb = readonly [number, number, number, number];
interface Pose {
  hip: P;
  neck: P;
  head: P;
  arms: readonly [Limb, Limb];
  legs: readonly [Limb, Limb];
}

const STAND = { hip: [0, -0.46], neck: [0.02, -0.8], head: [0.04, -0.96], legs: [[0.07, -0.23, 0.07, 0], [-0.06, -0.23, -0.08, 0]] } as const;
const LEAN = { hip: [-0.1, -0.44], neck: [0.1, -0.72], head: [0.2, -0.85], legs: [[0.08, -0.24, 0.03, 0], [-0.16, -0.22, -0.24, 0]] } as const;
const KNEEL = { hip: [-0.1, -0.29], neck: [0.04, -0.61], head: [0.09, -0.77], legs: [[0.16, -0.27, 0.13, 0], [-0.13, -0.05, -0.36, -0.03]] } as const;
const WALK = { hip: [0, -0.45], neck: [0.05, -0.79], head: [0.08, -0.95], legs: [[0.14, -0.24, 0.24, 0], [-0.08, -0.22, -0.26, -0.04]] } as const;

interface Look {
  skin: string;
  shirt: string;
  trousers: string;
  vest: string;
  stripe: string;
  helmet: string;
  kind: number;
}

function newLook(rand: Rand, colors: Colors): Look {
  const [skin, shirt, trousers, vest, helmet, kind] = rolls(rand, 6);
  const { brights, ink, light, bg } = colors;
  const top = contrastingColor(bg, [pick([...brights, light], shirt), ...brights, ink], 1.4);
  const over = contrastingColor(top, [pick(brights, vest), ...brights, light, ink], 1.35);
  return {
    skin: pick(colors.skins, skin),
    shirt: top,
    trousers: contrastingColor(bg, [pick([ink, ...brights], trousers), ink, light], 1.8),
    vest: over,
    stripe: contrastingColor(over, [light, ink], 1.5),
    helmet: contrastingColor(bg, [pick(colors.helmets, helmet), ...colors.helmets, ink], 1.25),
    kind: Math.floor(kind * 3),
  };
}

function drawPerson(ctx: Ctx, pose: Pose, look: Look, colors: Colors, px: number, facing: 0 | 1 = 1) {
  const { hip, neck, head, arms, legs } = pose;
  const { ink, bg } = colors;
  type Piece = [color: string, width: number, points: P[]];
  const arm = ([ex, ey, hx, hy]: Limb): Piece[] => [
    [look.skin, 0.085, [[ex, ey], [hx, hy]]],
    [look.shirt, 0.112, [between(neck, hip, 0.08), [ex, ey], between([ex, ey], [hx, hy], 0.35)]],
  ];
  const leg = ([kx, ky, fx, fy]: Limb): Piece[] => [
    [look.trousers, 0.14, [hip, [kx, ky], between([kx, ky], [fx, fy], 0.8)]],
    [ink, 0.105, [[fx - 0.01, fy - 0.03], [fx + 0.06 * facing, fy - 0.03]]],
  ];
  const [top, low] = [between(neck, hip, 0.14), between(neck, hip, 0.96)];
  const back = [...arm(arms[1]), ...leg(legs[1]), ...leg(legs[0])];
  const front: Piece[] = [[look.kind === 2 ? look.shirt : look.vest, 0.215, [top, low]]];
  if (look.kind === 2) {
    // Dungarees
    front.push([look.trousers, 0.19, [between(neck, hip, 0.6), low]], [look.trousers, 0.04, [between(neck, hip, 0.05), between(neck, hip, 0.6)]]);
  }
  const near = arm(arms[0]);
  const gap = Math.max(0.045, px * 1.2);
  const [hx, hy] = head;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [, width, points] of [...back, ...front, ...near]) line(ctx, bg, width + gap, points);
  disc(ctx, bg, hx, hy - 0.02, 0.125 + gap / 2);
  for (const [color, width, points] of [...back, ...front]) line(ctx, color, width, points);
  if (look.kind !== 2) {
    ctx.lineCap = 'butt';
    for (const t of [0.46, 0.76]) line(ctx, look.stripe, 0.212, [between(neck, hip, t), between(neck, hip, t + 0.12)]);
    ctx.lineCap = 'round';
  }
  line(ctx, look.skin, 0.08, [neck, between(neck, head, 0.6)]);
  ctx.save();
  ctx.translate(hx, hy);
  ctx.rotate(facing ? (Math.atan2(hy - neck[1], hx - neck[0]) + Math.PI / 2) * 0.8 : 0);
  disc(ctx, look.skin, 0, 0, 0.1);
  // Hard hat with a peak and a ridge
  ctx.fillStyle = look.helmet;
  ctx.beginPath();
  ctx.arc(0, -0.018, 0.122, Math.PI, TAU);
  ctx.closePath();
  ctx.fill();
  line(ctx, look.helmet, 0.03, facing ? [[-0.12, -0.024], [0.175, -0.018]] : [[-0.15, -0.024], [0.15, -0.024]]);
  line(ctx, contrastingColor(look.helmet, [lerpColor(look.helmet, ink, 0.4), ink, colors.light], 1.2), 0.018, facing ? [[-0.07, -0.05], [0.07, -0.05]] : [[0, -0.135], [0, -0.05]]);
  if (px < 0.045) {
    const mark = contrastingColor(look.skin, [ink, colors.light], 2.5);
    for (const x of facing ? [0.055] : [-0.038, 0.038]) disc(ctx, mark, x, 0.018, 0.0135);
    ctx.strokeStyle = mark;
    ctx.lineWidth = 0.013;
    ctx.beginPath();
    ctx.arc(facing ? 0.045 : 0, 0.043, 0.027, 0.2, facing ? 1.8 : 2.9);
    ctx.stroke();
  }
  ctx.restore();
  for (const [color, width, points] of near) line(ctx, color, width, points);
}

// ── Tools and material ──────────────────────────────────────────────────────

function drawBucket(ctx: Ctx, x: number, y: number, size: number, color: string, paint: string | undefined, colors: Colors) {
  const s = size;
  ctx.lineCap = 'round';
  fill(ctx, colors.bg, [[x - 0.62 * s, y - 0.98 * s], [x + 0.62 * s, y - 0.98 * s], [x + 0.46 * s, y + 0.08 * s], [x - 0.46 * s, y + 0.08 * s]]);
  fill(ctx, color, [[x - 0.52 * s, y - 0.9 * s], [x + 0.52 * s, y - 0.9 * s], [x + 0.38 * s, y], [x - 0.38 * s, y]]);
  disc(ctx, paint ?? lerpColor(color, colors.ink, 0.4), x, y - 0.9 * s, 0.52 * s, 0.13 * s);
  if (paint) {
    box(ctx, paint, x - 0.36 * s, y - 0.9 * s, 0.13 * s, 0.4 * s);
    box(ctx, paint, x + 0.1 * s, y - 0.9 * s, 0.11 * s, 0.26 * s);
  }
  ctx.strokeStyle = colors.pole;
  ctx.lineWidth = 0.055 * s;
  ctx.beginPath();
  ctx.arc(x, y - 0.94 * s, 0.5 * s, Math.PI * 1.08, Math.PI * 1.92);
  ctx.stroke();
}

function drawBricks(ctx: Ctx, x: number, y: number, cols: number, rows: number, color: string, colors: Colors, step = 0) {
  const [w, h] = [0.125, 0.06];
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols - j * step; i++) {
      const left = x + (i + (j % 2 ? 0.5 : 0)) * w;
      box(ctx, colors.bg, left - 0.008, y - (j + 1) * h - 0.008, w + 0.008, h + 0.008);
      box(ctx, (i * 3 + j * 5) % 4 ? color : lerpColor(color, colors.ink, 0.2), left, y - (j + 1) * h, w - 0.012, h - 0.01);
    }
  }
}

function drawPlank(ctx: Ctx, a: P, b: P, thick: number, colors: Colors) {
  ctx.lineCap = 'butt';
  line(ctx, colors.bg, thick + 0.04, [a, b]);
  line(ctx, colors.wood, thick, [a, b]);
  line(ctx, colors.woodSide, thick * 0.3, [[a[0], a[1] + thick * 0.35], [b[0], b[1] + thick * 0.35]]);
  ctx.lineCap = 'round';
}

type Tools = { ctx: Ctx; rand: Rand; colors: Colors; px: number; high: number; tone: string };
type Job = (tools: Tools) => void;

const at = (ctx: Ctx, x: number, y: number, draw: () => void, flip = 1, turn = 0) => {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(flip, 1);
  draw();
  ctx.restore();
};

/** Everything that happens on one plank, drawn in front of the wall and behind the front poles. */
const JOBS: Record<string, Job> = {
  roller({ ctx, rand, colors, px, tone }) {
    const wet = contrastingColor(tone, [pick(colors.paints, rand()), ...colors.paints, colors.light], 1.25);
    // The wet part of the wall, up and down in broad strokes
    const strokes = [0.16, 0.3, 0.44, 0.58, 0.72].map((x, i) => [x, -1.32 + (i % 2) * 0.09, -0.3 - (i % 3) * 0.12 - rand() * 0.1]);
    for (const [x, top, low] of strokes) {
      ctx.lineCap = 'round';
      line(ctx, wet, 0.17, [[x, top], [x, low]]);
    }
    drawBucket(ctx, -0.62, 0, 0.24, colors.poleBack, wet, colors);
    const look = newLook(rand, colors);
    at(ctx, -0.18, 0, () => {
      line(ctx, colors.pole, 0.03, [[0.12, -0.42], [0.62, -1.16]]);
      line(ctx, colors.pole, 0.024, [[0.62, -1.16], [0.56, -1.24], [0.64, -1.27]]);
      line(ctx, colors.bg, 0.17, [[0.6, -1.27], [0.84, -1.27]]);
      line(ctx, wet, 0.11, [[0.62, -1.27], [0.82, -1.27]]);
      line(ctx, colors.light, 0.02, [[0.62, -1.295], [0.8, -1.295]]);
      drawPerson(ctx, { ...STAND, arms: [[0.24, -0.62, 0.36, -0.77], [0.14, -0.5, 0.2, -0.54]] }, look, colors, px);
    });
  },
  brush({ ctx, rand, colors, px, tone }) {
    const wet = contrastingColor(tone, [pick(colors.paints, rand()), ...colors.paints, colors.light], 1.25);
    for (let i = 0; i < 5; i++) line(ctx, wet, 0.07, [[0.36 + i * 0.045, -0.98 + (i % 2) * 0.05], [0.42 + i * 0.05, -0.5 - rand() * 0.16]]);
    const look = newLook(rand, colors);
    line(ctx, colors.wood, 0.035, [[0.32, -0.78], [0.45, -0.86]]);
    line(ctx, wet, 0.07, [[0.45, -0.86], [0.52, -0.9]]);
    drawPerson(ctx, { ...STAND, arms: [[0.2, -0.64, 0.34, -0.79], [-0.16, -0.62, -0.18, -0.42]] }, look, colors, px);
    drawBucket(ctx, -0.18, -0.22, 0.17, colors.poleBack, wet, colors);
  },
  bricks({ ctx, rand, colors, px }) {
    drawBricks(ctx, 0.3, 0, 5, 6, colors.brick, colors, 0.55);
    drawBricks(ctx, -0.84, 0, 3, 3, colors.brick, colors);
    const look = newLook(rand, colors);
    line(ctx, colors.light, 0.045, [[0.36, -0.39], [0.58, -0.37]]);
    drawPerson(ctx, { ...KNEEL, arms: [[0.24, -0.46, 0.34, -0.5], [0.12, -0.36, 0.3, -0.34]] }, look, colors, px);
    fill(ctx, colors.pole, [[0.36, -0.52], [0.52, -0.46], [0.38, -0.44]]);
    box(ctx, colors.brick, 0.28, -0.37, 0.12, 0.055);
  },
  saw({ ctx, rand, colors, px }) {
    const look = newLook(rand, colors);
    for (const x of [0.02, 0.62]) {
      for (const s of [-1, 1]) line(ctx, colors.poleBack, 0.035, [[x, -0.4], [x + s * 0.09, 0]]);
      line(ctx, colors.poleBack, 0.03, [[x - 0.05, -0.18], [x + 0.05, -0.18]]);
    }
    drawPlank(ctx, [-0.2, -0.43], [0.88, -0.43], 0.055, colors);
    drawPerson(ctx, { ...LEAN, hip: [-0.36, -0.45], neck: [-0.14, -0.74], head: [-0.05, -0.88], legs: [[-0.18, -0.24, -0.24, 0], [-0.4, -0.22, -0.5, 0]], arms: [[0.06, -0.66, 0.2, -0.62], [-0.08, -0.56, 0.0, -0.45]] }, look, colors, px);
    // The saw
    fill(ctx, colors.bg, [[0.17, -0.7], [0.28, -0.7], [0.56, -0.25], [0.42, -0.25], [0.18, -0.52]]);
    fill(ctx, colors.light, [[0.23, -0.63], [0.52, -0.28], [0.44, -0.28], [0.22, -0.55]]);
    line(ctx, look.vest, 0.05, [[0.2, -0.62], [0.24, -0.54]]);
    for (let i = 0; i < 9; i++) disc(ctx, colors.wood, 0.36 + rand() * 0.22, -0.02 - rand() * 0.3 * rand(), 0.016);
    fill(ctx, colors.wood, [[0.3, 0.0], [0.42, -0.07], [0.56, 0.0]]);
  },
  hammer({ ctx, rand, colors, px }) {
    const look = newLook(rand, colors);
    box(ctx, colors.hole, 0.3, -1.12, 0.48, 0.76);
    for (const [a, b] of [[[0.22, -1.05], [0.86, -0.92]], [[0.22, -0.72], [0.86, -0.8]], [[0.24, -0.5], [0.84, -0.42]]] as [P, P][]) drawPlank(ctx, a, b, 0.09, colors);
    for (const [x, y] of [[0.3, -1.03], [0.78, -0.94], [0.3, -0.73], [0.78, -0.79], [0.78, -0.43]]) disc(ctx, colors.ink, x, y, 0.017);
    line(ctx, colors.wood, 0.035, [[0.1, -1.12], [0.22, -1.0]]);
    line(ctx, colors.pole, 0.07, [[0.05, -1.09], [0.14, -1.18]]);
    drawPerson(ctx, { ...STAND, hip: [-0.12, -0.46], neck: [-0.08, -0.8], head: [-0.04, -0.96], legs: [[-0.02, -0.23, 0, 0], [-0.18, -0.23, -0.22, 0]], arms: [[0.12, -0.86, 0.16, -1.05], [0.1, -0.62, 0.26, -0.7]] }, look, colors, px);
  },
  carry({ ctx, rand, colors, px }) {
    const look = newLook(rand, colors);
    drawPerson(ctx, { ...WALK, arms: [[0.2, -0.66, 0.18, -0.86], [-0.12, -0.62, 0.0, -0.46]] }, look, colors, px);
    drawPlank(ctx, [-0.74, -0.8], [0.8, -0.94], 0.06, colors);
    drawPlank(ctx, [-0.8, -0.86], [0.7, -1.0], 0.05, colors);
    disc(ctx, look.skin, 0.17, -0.86, 0.05);
  },
  foreman({ ctx, rand, colors, px }) {
    const look = newLook(rand, colors);
    drawPerson(ctx, { ...STAND, neck: [0, -0.8], head: [0, -0.96], arms: [[0.22, -0.62, 0.26, -0.5], [-0.22, -0.62, -0.26, -0.5]] }, { ...look, helmet: contrastingColor(colors.bg, [colors.light, ...colors.helmets], 1.05) }, colors, px, 0);
    // The plan
    fill(ctx, colors.bg, [[-0.35, -0.7], [0.35, -0.7], [0.33, -0.27], [-0.33, -0.27]]);
    const sheet = contrastingColor(colors.light, [nearestHue(colors.brights, 215), ...colors.brights], 2);
    fill(ctx, sheet, [[-0.31, -0.665], [0.31, -0.665], [0.29, -0.31], [-0.29, -0.31]]);
    for (const path of [[[-0.2, -0.38], [-0.2, -0.54], [0, -0.62], [0.2, -0.54], [0.2, -0.38], [-0.2, -0.38]], [[-0.05, -0.38], [-0.05, -0.47], [0.05, -0.47], [0.05, -0.38]]] as P[][]) line(ctx, colors.light, 0.018, path);
    for (const s of [-1, 1]) disc(ctx, look.skin, s * 0.29, -0.49, 0.045);
  },
  drill({ ctx, rand, colors, px }) {
    const look = newLook(rand, colors);
    const tool = contrastingColor(colors.bg, [look.vest, ...colors.brights], 1.6);
    line(ctx, colors.pole, 0.022, [[0.44, -0.72], [0.62, -0.72]]);
    line(ctx, colors.bg, 0.15, [[0.24, -0.72], [0.42, -0.72]]);
    line(ctx, tool, 0.1, [[0.24, -0.72], [0.4, -0.72]]);
    line(ctx, tool, 0.055, [[0.26, -0.72], [0.23, -0.56]]);
    ctx.strokeStyle = colors.pole;
    ctx.lineWidth = 0.016;
    ctx.beginPath();
    ctx.moveTo(0.23, -0.55);
    ctx.bezierCurveTo(0.2, -0.2, 0.5, -0.06, 0.8, -0.03);
    ctx.stroke();
    drawPerson(ctx, { ...LEAN, neck: [0.02, -0.76], head: [0.08, -0.91], arms: [[0.14, -0.56, 0.24, -0.62], [0.2, -0.7, 0.34, -0.69]] }, look, colors, px);
    for (let i = 0; i < 12; i++) {
      const [a, r, size] = rolls(rand, 3);
      disc(ctx, colors.light, 0.62 + r * 0.26, -0.72 + (a - 0.4) * 0.5 * (0.3 + r), 0.012 + size * 0.022);
    }
    for (const t of [-0.5, 0, 0.5]) line(ctx, colors.ink, 0.016, [[0.66, -0.72 + t * 0.12], [0.76, -0.72 + t * 0.34]]);
  },
  plaster({ ctx, rand, colors, px, tone }) {
    const wet = contrastingColor(tone, [colors.light, lerpColor(colors.plaster, colors.ink, 0.25)], 1.15);
    ctx.lineCap = 'round';
    for (let i = 0; i < 4; i++) {
      ctx.strokeStyle = i % 2 ? wet : lerpColor(wet, colors.ink, 0.1);
      ctx.lineWidth = 0.12;
      ctx.beginPath();
      ctx.arc(0.34, -0.62, 0.2 + i * 0.105, -1.5, 0.7 - i * 0.12);
      ctx.stroke();
    }
    const look = newLook(rand, colors);
    line(ctx, colors.pole, 0.032, [[0.4, -1.12], [0.62, -1.02]]);
    line(ctx, colors.wood, 0.04, [[0.36, -1.04], [0.48, -1.07]]);
    drawPerson(ctx, { ...STAND, arms: [[0.22, -0.88, 0.36, -1.03], [-0.18, -0.6, -0.34, -0.62]] }, look, colors, px);
    // Hawk with a heap of plaster
    line(ctx, colors.wood, 0.035, [[-0.34, -0.6], [-0.34, -0.68]]);
    fill(ctx, wet, [[-0.5, -0.71], [-0.18, -0.71], [-0.27, -0.83], [-0.4, -0.84]]);
    line(ctx, colors.pole, 0.028, [[-0.52, -0.7], [-0.16, -0.7]]);
    drawBucket(ctx, 0.62, 0, 0.24, look.vest, wet, colors);
  },
  barrow({ ctx, rand, colors, px }) {
    const look = newLook(rand, colors);
    const tub = contrastingColor(colors.bg, [look.vest, ...colors.brights], 1.6);
    at(ctx, 0.52, -0.4, () => drawBricks(ctx, -0.2, 0, 3, 3, colors.brick, colors, 0.5));
    fill(ctx, colors.bg, [[0.17, -0.45], [0.94, -0.42], [0.76, -0.12], [0.36, -0.12]]);
    fill(ctx, tub, [[0.22, -0.42], [0.88, -0.39], [0.73, -0.15], [0.38, -0.15]]);
    line(ctx, colors.pole, 0.032, [[0.02, -0.42], [0.42, -0.2], [0.8, -0.1]]);
    line(ctx, colors.pole, 0.03, [[0.4, -0.15], [0.34, 0]]);
    disc(ctx, colors.bg, 0.8, -0.1, 0.13);
    disc(ctx, colors.ink, 0.8, -0.1, 0.105);
    disc(ctx, colors.light, 0.8, -0.1, 0.045);
    drawPerson(ctx, { ...WALK, hip: [-0.36, -0.45], neck: [-0.24, -0.77], head: [-0.18, -0.92], legs: [[-0.2, -0.26, -0.14, 0], [-0.44, -0.22, -0.62, -0.03]], arms: [[-0.12, -0.56, 0.04, -0.42], [-0.18, -0.54, 0.0, -0.4]] }, look, colors, px);
  },
  nap({ ctx, rand, colors, px }) {
    const look = newLook(rand, colors);
    drawPerson(ctx, { hip: [-0.02, -0.09], neck: [0.32, -0.11], head: [0.5, -0.13], arms: [[0.18, -0.26, 0.04, -0.2], [0.28, -0.24, 0.1, -0.21]], legs: [[-0.26, -0.33, -0.42, -0.04], [-0.3, -0.09, -0.6, -0.05]] }, { ...look, helmet: look.skin }, colors, px);
    // The hard hat lies over the face.
    ctx.fillStyle = look.helmet;
    ctx.beginPath();
    ctx.arc(0.5, -0.18, 0.13, Math.PI * 0.98, Math.PI * 2.02);
    ctx.fill();
    line(ctx, look.helmet, 0.03, [[0.34, -0.18], [0.66, -0.18]]);
    line(ctx, look.vest, 0.12, [[0.6, -0.05], [0.74, -0.05]]);
    drawBucket(ctx, -0.8, 0, 0.2, look.vest, undefined, colors);
  },
  glass({ ctx, rand, colors, px }) {
    const [one, two] = [newLook(rand, colors), newLook(rand, colors)];
    for (const [s, look] of [[-1, one], [1, two]] as const) {
      at(ctx, s * 0.54, 0, () => drawPerson(ctx, { ...WALK, arms: [[0.14, -0.6, 0.24, -0.5], [0.16, -0.7, 0.25, -0.76]] }, look, colors, px), -s);
    }
    const pane: P[] = [[-0.33, -1.02], [0.33, -1.02], [0.33, -0.3], [-0.33, -0.3]];
    fill(ctx, withAlpha(colors.light, 0.62), pane);
    fill(ctx, withAlpha(colors.light, 0.75), [[-0.2, -1.02], [0, -1.02], [-0.33, -0.62], [-0.33, -0.8]]);
    line(ctx, colors.brights[0], 0.03, [[-0.33, -1.02], [0.33, -0.3]]);
    line(ctx, colors.brights[0], 0.03, [[0.33, -1.02], [-0.33, -0.3]]);
    line(ctx, colors.pole, 0.035, [...pane, pane[0]]);
    for (const [s, look] of [[-1, one], [1, two]] as const) for (const y of [-0.5, -0.76]) disc(ctx, look.skin, s * 0.32, y, 0.042);
  },
  level({ ctx, rand, colors, px }) {
    const look = newLook(rand, colors);
    drawBricks(ctx, 0.12, 0, 6, 6, colors.block, colors);
    const tool = contrastingColor(colors.block, [nearestHue(colors.brights, 48), ...colors.brights], 1.3);
    box(ctx, colors.bg, 0.1, -0.47, 0.76, 0.1);
    box(ctx, tool, 0.12, -0.455, 0.72, 0.075);
    box(ctx, colors.light, 0.42, -0.44, 0.13, 0.045);
    disc(ctx, colors.ink, 0.485, -0.418, 0.018);
    drawPerson(ctx, { ...KNEEL, hip: [-0.28, -0.3], neck: [-0.08, -0.6], head: [0.02, -0.75], legs: [[-0.03, -0.27, -0.06, 0], [-0.32, -0.05, -0.54, -0.03]], arms: [[0.06, -0.44, 0.2, -0.47], [0.1, -0.52, 0.32, -0.48]] }, look, colors, px);
  },
  dance({ ctx, rand, colors, px }) {
    const look = newLook(rand, colors);
    const radio = contrastingColor(colors.bg, [look.vest, ...colors.brights], 1.6);
    box(ctx, colors.bg, 0.38, -0.27, 0.46, 0.3);
    box(ctx, radio, 0.4, -0.25, 0.42, 0.25);
    for (const x of [0.5, 0.72]) {
      disc(ctx, colors.ink, x, -0.11, 0.075);
      disc(ctx, colors.light, x, -0.11, 0.032);
    }
    line(ctx, colors.pole, 0.018, [[0.76, -0.25], [0.86, -0.5]]);
    ctx.lineCap = 'round';
    for (const [x, y] of [[0.46, -0.44], [0.64, -0.62], [0.42, -0.8]]) {
      disc(ctx, look.vest, x, y, 0.036, 0.028, -0.3);
      line(ctx, look.vest, 0.018, [[x + 0.032, y], [x + 0.032, y - 0.14], [x + 0.09, y - 0.11]]);
    }
    drawPerson(ctx, { hip: [-0.18, -0.45], neck: [-0.26, -0.78], head: [-0.24, -0.95], arms: [[-0.04, -0.92, 0.1, -1.1], [-0.46, -0.68, -0.56, -0.5]], legs: [[0.02, -0.34, 0.06, -0.12], [-0.22, -0.22, -0.2, 0]] }, look, colors, px);
  },
  cat({ ctx, rand, colors }) {
    const fur = contrastingColor(colors.bg, [pick([colors.ink, ...colors.brights], rand()), colors.ink], 1.8);
    const belly = contrastingColor(fur, [colors.light, colors.ink], 1.5);
    at(ctx, -0.2, 0, () => {
      const tail = () => {
        ctx.beginPath();
        ctx.moveTo(-0.14, -0.05);
        ctx.bezierCurveTo(-0.34, 0.0, -0.34, 0.2, -0.24, 0.24);
      };
      for (const [color, width, grow] of [[colors.bg, 0.12, 0.025], [fur, 0.07, 0]] as const) {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        tail();
        ctx.stroke();
        disc(ctx, color, 0, -0.16, 0.15 + grow, 0.17 + grow);
        disc(ctx, color, 0.04, -0.38, 0.115 + grow, 0.1 + grow);
        fill(ctx, color, [[-0.07 - grow, -0.4], [-0.05, -0.54 - grow], [0.03, -0.46]]);
        fill(ctx, color, [[0.05, -0.46], [0.14, -0.54 - grow], [0.15 + grow, -0.39]]);
      }
      disc(ctx, belly, 0.04, -0.13, 0.07, 0.1);
      for (const x of [0, 0.09]) disc(ctx, belly, x, -0.39, 0.02, 0.026);
    });
    drawPigeon(ctx, 0.42, 0, -1, colors);
    drawPigeon(ctx, 0.68, 0, -1, colors);
    drawBucket(ctx, -0.72, 0, 0.24, pick(colors.brights, rand()), undefined, colors);
  },
  tip({ ctx, rand, colors, px }) {
    // Into the chute with the rubble
    const look = newLook(rand, colors);
    drawPerson(ctx, { ...STAND, arms: [[0.2, -0.7, 0.34, -0.74], [0.14, -0.56, 0.3, -0.6]] }, look, colors, px);
    at(ctx, 0.42, -0.62, () => drawBucket(ctx, 0, 0.12, 0.27, look.vest, colors.block, colors), 1, 1.9);
    for (let i = 0; i < 6; i++) disc(ctx, i % 2 ? colors.brick : colors.block, 0.56 + rand() * 0.1, -0.56 + i * 0.05, 0.026);
  },
  store({ ctx, rand, colors }) {
    const [a, b, c, d] = rolls(rand, 4);
    // Paint cans, bags or planks that wait for somebody
    if (a < 0.4) {
      for (const [i, j] of [[0, 0], [1, 0], [2, 0], [0.5, 1], [1.5, 1], [1, 2]]) drawBucket(ctx, -0.62 + i * 0.3, -j * 0.25, 0.26, pick([colors.poleBack, colors.light], (i + j) * 0.37 % 1), pick(colors.paints, (b + i * 0.3 + j * 0.21) % 1), colors);
    } else if (a < 0.7) {
      for (const [x, y, t] of [[-0.42, -0.08, 0.02], [-0.4, -0.24, -0.03], [-0.44, -0.4, 0.04]]) {
        at(ctx, x, y, () => {
          disc(ctx, colors.bg, 0, 0, 0.36, 0.105);
          disc(ctx, contrastingColor(colors.bg, [colors.plaster, colors.block], 1.12), 0, 0, 0.33, 0.082);
          line(ctx, pick(colors.brights, b), 0.05, [[-0.1, -0.03], [0.1, -0.03]]);
        }, 1, t);
      }
    } else drawBricks(ctx, -0.78, 0, 5, 6, pick([colors.brick, colors.block], b), colors, 0.3);
    if (c < 0.5) {
      // Tool box and broom
      const chest = pick(colors.brights, d);
      box(ctx, colors.bg, 0.24, -0.23, 0.5, 0.25);
      box(ctx, chest, 0.26, -0.21, 0.46, 0.21);
      box(ctx, lerpColor(chest, colors.ink, 0.25), 0.26, -0.15, 0.46, 0.03);
      line(ctx, colors.pole, 0.03, [[0.38, -0.21], [0.4, -0.3], [0.58, -0.3], [0.6, -0.21]]);
    } else {
      line(ctx, colors.wood, 0.032, [[0.3, -1.12], [0.44, -0.2]]);
      fill(ctx, colors.bg, [[0.32, -0.23], [0.56, -0.27], [0.66, 0.01], [0.36, 0.03]]);
      fill(ctx, nearestHue(colors.brights, 42), [[0.35, -0.2], [0.54, -0.23], [0.62, -0.01], [0.39, 0.01]]);
      drawPigeon(ctx, 0.74, 0, 1, colors);
    }
  },
};

/** Jobs that reach over the edge, drawn after the front poles. */
const EDGE_JOBS: Record<string, Job> = {
  lunch({ ctx, rand, colors, px }) {
    const food = (x: number, y: number, kind: number) => {
      if (kind < 0.5) {
        fill(ctx, colors.light, [[x - 0.09, y + 0.03], [x + 0.09, y + 0.03], [x, y - 0.09]]);
        line(ctx, nearestHue(colors.brights, 130), 0.025, [[x - 0.08, y + 0.045], [x + 0.08, y + 0.045]]);
        line(ctx, colors.wood, 0.03, [[x - 0.09, y + 0.07], [x + 0.09, y + 0.07]]);
      } else {
        box(ctx, contrastingColor(colors.bg, [pick(colors.brights, kind)], 1.5), x - 0.045, y - 0.07, 0.09, 0.13);
        line(ctx, colors.light, 0.02, [[x - 0.01, y - 0.12], [x + 0.02, y - 0.17], [x - 0.01, y - 0.22]]);
      }
    };
    for (const x of [-0.52, 0, 0.52]) {
      const [kind, sway, chat] = rolls(rand, 3);
      const look = newLook(rand, colors);
      at(ctx, x, 0, () => {
        const hand: P = [0.15, -0.38];
        drawPerson(ctx, { hip: [0, -0.1], neck: [0, -0.43], head: [(chat - 0.5) * 0.06, -0.59], arms: [[0.2, -0.24, ...hand], [-0.2, -0.26, -0.22, -0.06]], legs: [[0.1, -0.03, 0.1 + (sway - 0.5) * 0.14, 0.27], [-0.1, -0.03, -0.1 + (sway - 0.5) * 0.14, 0.26]] }, look, colors, px, 0);
        food(hand[0], hand[1] - 0.05, kind);
      });
    }
    const tin = contrastingColor(colors.bg, [pick(colors.brights, rand()), ...colors.brights], 1.5);
    box(ctx, colors.bg, 0.17, -0.16, 0.18, 0.18);
    box(ctx, tin, 0.185, -0.14, 0.15, 0.13);
  },
  hoist({ ctx, rand, colors, px, high }) {
    const look = newLook(rand, colors);
    const load = 0.42 + rand() * 0.2;
    const x = 0.52;
    const rope = contrastingColor(colors.air, [colors.wood, colors.pole], 1.5);
    line(ctx, colors.pole, 0.05, [[x - 0.1, -high + 0.02], [x - 0.1, -high + 0.14]]);
    line(ctx, rope, 0.026, [[0.2, -0.5], [x - 0.18, -high + 0.2]]);
    line(ctx, rope, 0.026, [[x - 0.02, -high + 0.2], [x - 0.02, load - 0.32]]);
    disc(ctx, colors.bg, x - 0.1, -high + 0.2, 0.115);
    disc(ctx, colors.pole, x - 0.1, -high + 0.2, 0.09);
    disc(ctx, colors.light, x - 0.1, -high + 0.2, 0.03);
    drawPerson(ctx, { ...LEAN, hip: [-0.24, -0.4], neck: [-0.1, -0.72], head: [-0.04, -0.88], legs: [[0.0, -0.24, 0.1, 0], [-0.36, -0.2, -0.32, 0]], arms: [[0.06, -0.72, 0.23, -0.66], [0.02, -0.5, 0.18, -0.46]] }, look, colors, px);
    ctx.strokeStyle = rope;
    ctx.lineWidth = 0.024;
    ctx.beginPath();
    ctx.moveTo(0.18, -0.46);
    ctx.bezierCurveTo(0.1, -0.2, 0.3, -0.1, 0.16, -0.02);
    ctx.stroke();
    drawBucket(ctx, x - 0.02, load, 0.25, look.vest, colors.brick, colors);
  },
};

function drawPigeon(ctx: Ctx, x: number, y: number, side: number, colors: Colors) {
  const grey = contrastingColor(colors.bg, [colors.poleBack, colors.pole], 1.3);
  at(ctx, x, y, () => {
    for (const [color, grow] of [[colors.bg, 0.025], [grey, 0]] as const) {
      disc(ctx, color, 0, -0.12, 0.11 + grow, 0.075 + grow, -0.3);
      disc(ctx, color, 0.09, -0.22, 0.05 + grow);
      fill(ctx, color, [[-0.06, -0.14 - grow], [-0.22 - grow, -0.04], [-0.05, -0.05 + grow]]);
    }
    line(ctx, colors.ink, 0.018, [[-0.06, -0.1], [0.03, -0.13]]);
    fill(ctx, nearestHue(colors.brights, 30), [[0.13, -0.235], [0.19, -0.21], [0.13, -0.2]]);
    for (const dx of [0, 0.05]) line(ctx, nearestHue(colors.brights, 10), 0.015, [[dx, -0.05], [dx, 0]]);
    disc(ctx, colors.ink, 0.1, -0.23, 0.01);
  }, side);
}

/** A ladder up to the next plank, with somebody on it or not. */
function drawLadder(ctx: Ctx, rand: Rand, high: number, climber: boolean, colors: Colors, px: number) {
  const [climb] = rolls(rand, 1);
  const look = newLook(rand, colors);
  const [low, top]: [P, P] = [[-0.12, 0], [0.24, -high - 0.24]];
  const rung = (t: number) => between(low, top, t);
  for (const [color, width] of [[colors.bg, 0.08], [colors.wood, 0.042]] as const) {
    for (const s of [-1, 1]) line(ctx, color, width, [[low[0] + s * 0.14, low[1]], [top[0] + s * 0.12, top[1]]]);
    for (const t of range(0.08, 0.95, 9)) line(ctx, color, width * 0.8, [[rung(t)[0] - 0.13, rung(t)[1]], [rung(t)[0] + 0.13, rung(t)[1]]]);
  }
  if (!climber) return;
  const [x, y] = rung(0.05 + climb * 0.11);
  at(ctx, x - 0.06, y, () => {
    drawPerson(ctx, { hip: [-0.05, -0.44], neck: [0.05, -0.76], head: [0.06, -0.92], arms: [[0.2, -0.84, 0.27, -1.02], [-0.05, -0.78, 0.0, -0.96]], legs: [[0.16, -0.34, 0.1, -0.17], [-0.06, -0.2, 0.0, 0]] }, look, colors, px);
  });
}

// ── The wall behind ─────────────────────────────────────────────────────────

interface Bay {
  x: number;
  w: number;
  floor: number;
  /** 0 is open air above bare blocks, 6 is finished paint. */
  stage: number;
  paint: string;
  opening: number;
  rand: Rand;
}

const courses = (ctx: Ctx, bay: Bay, top: number, w: number, h: number, color: string, thin: number) => {
  ctx.strokeStyle = color;
  ctx.lineWidth = thin;
  ctx.lineCap = 'butt';
  ctx.beginPath();
  for (let j = Math.ceil(top / h); j * h < bay.floor; j++) {
    trace(ctx, [[bay.x, j * h], [bay.x + bay.w, j * h]]);
    for (let i = Math.ceil(bay.x / w - (j & 1) * 0.5); (i + (j & 1) * 0.5) * w < bay.x + bay.w; i++) {
      const x = (i + (j & 1) * 0.5) * w;
      trace(ctx, [[x, j * h], [x, (j + 1) * h]]);
    }
  }
  ctx.stroke();
};

/** Fill the wall of one bay and return its colour. */
function drawWall(ctx: Ctx, bay: Bay, colors: Colors, px: number): string {
  const { x, w, floor, stage, paint, rand } = bay;
  const top = floor - LEVEL;
  const { block, brick, plaster, ink, light, air } = colors;
  const thin = Math.max(0.003, px * 0.7);
  const joint = (color: string) => lerpColor(color, contrastingColor(color, colors.dark ? [ink, light] : [light, ink], 1.3), 0.45);
  const [a, b] = rolls(rand, 2);
  const blocks = (from: number) => {
    if (0.05 / px > 6) courses(ctx, bay, from, 0.105, 0.0525, joint(block), thin * 1.2);
  };
  const bricks = (from: number) => {
    if (0.024 / px > 4.5) courses(ctx, bay, from, 0.0525, 0.02625, joint(brick), thin);
  };
  if (stage === 0) {
    box(ctx, air, x, top, w, LEVEL);
    // Half built: the blocks climb in steps, with iron rods on top.
    const steps = 4;
    for (let i = 0; i < steps; i++) {
      const high = (1 + Math.floor(((a < 0.5 ? i : steps - 1 - i) + b * 1.6) * 0.9)) * 0.0525;
      const left = x + (i / steps) * w;
      for (const t of [0.3, 0.7]) line(ctx, colors.poleBack, Math.max(0.005, px * 0.8), [[left + (t * w) / steps, floor - high], [left + (t * w) / steps, floor - high - 0.045]]);
      box(ctx, block, left, floor - high, w / steps + 0.001, high);
      ctx.save();
      ctx.beginPath();
      ctx.rect(left, floor - high, w / steps, high);
      ctx.clip();
      blocks(floor - high - 0.05);
      ctx.restore();
    }
    return air;
  }
  if (stage <= 3) {
    const tone = stage === 1 ? block : brick;
    box(ctx, tone, x, top, w, LEVEL);
    if (stage === 1) blocks(top);
    else {
      if (px < 0.0045) {
        for (let i = 0; i < 6; i++) {
          const [bx, by] = [Math.floor((x + rand() * w) / 0.0525), Math.floor((top + rand() * LEVEL) / 0.02625)];
          box(ctx, lerpColor(brick, i % 2 ? ink : light, 0.2), Math.max(x, (bx + (by & 1) * 0.5) * 0.0525), Math.max(top, by * 0.02625), 0.0525, 0.02625);
        }
      }
      bricks(top);
    }
    if (stage < 3) return tone;
    // Plaster spreads over the bricks.
    const edge = range(0, 1, 10).map((t): P => [x + t * w, floor - LEVEL * (0.42 + 0.24 * Math.sin(t * 5 + a * 9) + 0.08 * Math.sin(t * 17 + b * 9))]);
    fill(ctx, lerpColor(plaster, ink, 0.18), [...edge.map(([ex, ey]): P => [ex, ey + 0.007]), [x + w, top], [x, top]]);
    fill(ctx, plaster, [...edge, [x + w, top], [x, top]]);
    return plaster;
  }
  if (stage === 4) {
    box(ctx, plaster, x, top, w, LEVEL);
    ctx.strokeStyle = lerpColor(plaster, ink, 0.09);
    ctx.lineWidth = Math.max(0.005, px);
    ctx.beginPath();
    for (let i = 0; i < 5; i++) {
      const [cx, cy, r] = [x + rand() * w, top + rand() * LEVEL, 0.03 + rand() * 0.04];
      ctx.moveTo(cx + r, cy);
      ctx.arc(cx, cy, r, 0, 1.9);
    }
    ctx.stroke();
    return plaster;
  }
  if (stage === 5) {
    // The first coat, laid on in stripes with a roller
    box(ctx, plaster, x, top, w, LEVEL);
    const lanes = 7;
    for (let i = 0; i < lanes; i++) {
      const long = LEVEL * (0.5 + 0.35 * Math.sin(i * 1.7 + a * 6) * (i % 2 ? 1 : 0.6) + rand() * 0.12);
      box(ctx, i % 2 ? paint : lerpColor(paint, light, 0.12), x + (i / lanes) * w, top, w / lanes + 0.001, long);
    }
    return paint;
  }
  box(ctx, paint, x, top, w, LEVEL);
  box(ctx, lerpColor(paint, light, 0.45), x, top + 0.03, w, 0.016);
  return paint;
}

function drawOpening(ctx: Ctx, bay: Bay, colors: Colors, px: number) {
  const { stage, floor, opening, rand } = bay;
  const [w, h] = [0.135, 0.175];
  const [x, y] = [bay.x + bay.w * (0.5 + (opening - 0.5) * 0.24) - w / 2, floor - 0.075 - h];
  const { hole, light, ink } = colors;
  const [kind, shade, tone] = rolls(rand, 3);
  const frame = stage > 4 ? light : colors.woodSide;
  const thin = Math.max(0.008, px);
  box(ctx, stage > 4 ? lerpColor(light, bay.paint, 0.2) : lerpColor(colors.block, ink, 0.25), x - 0.016, y - 0.02, w + 0.032, 0.02);
  box(ctx, hole, x, y, w, h);
  if (stage < 3) {
    // A prop holds the lintel, or boards close the hole.
    if (kind < 0.5) line(ctx, colors.wood, 0.012, [[x + w * 0.5, y], [x + w * 0.5, y + h]]);
    else for (const t of [0.24, 0.52, 0.8]) line(ctx, colors.wood, 0.024, [[x - 0.012, y + h * t + 0.01], [x + w + 0.012, y + h * t - 0.01]]);
    return;
  }
  const glass = colors.dark ? lerpColor(hole, light, 0.2) : lerpColor(light, colors.paints[0], 0.24);
  box(ctx, glass, x, y, w, h);
  fill(ctx, withAlpha(light, colors.dark ? 0.2 : 0.6), [[x + w * 0.2, y], [x + w * 0.52, y], [x, y + h * 0.7], [x, y + h * 0.3]]);
  if (stage > 4 && shade < 0.6) {
    const cloth = pick(colors.brights, tone);
    for (const s of [0, 1]) fill(ctx, cloth, [[x + s * w, y], [x + w * (s ? 0.52 : 0.48), y], [x + w * (s ? 0.8 : 0.2), y + h * 0.55], [x + s * w, y + h * 0.85]]);
  }
  line(ctx, frame, thin * 1.6, [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]);
  line(ctx, frame, thin, [[x + w / 2, y], [x + w / 2, y + h]]);
  line(ctx, frame, thin, [[x, y + h * 0.42], [x + w, y + h * 0.42]]);
  if (stage < 5) {
    // Tape on new glass
    line(ctx, pick(colors.brights, tone), thin * 0.7, [[x + 0.01, y + 0.01], [x + w - 0.01, y + h - 0.01]]);
    line(ctx, pick(colors.brights, tone), thin * 0.7, [[x + w - 0.01, y + 0.01], [x + 0.01, y + h - 0.01]]);
  }
  box(ctx, frame, x - 0.018, y + h, w + 0.036, 0.015);
}

// ── Nets, sheets, the chute and the crane ───────────────────────────────────

function drawNet(ctx: Ctx, rand: Rand, w: number, h: number, colors: Colors, px: number) {
  const [kind, tone, loose, roll] = rolls(rand, 4);
  const flip = loose < 0.5;
  const at1 = (u: number, v: number): P => [(flip ? 1 - u : u) * w, v * h];
  if (kind < 0.62) {
    // Mesh with one corner that has come loose
    const net = pick([colors.net, colors.brights[0], colors.net], tone);
    const sag = 0.16 + roll * 0.3;
    const edge: P[] = [at1(0, 0), at1(1, 0), at1(0.985, 0.5), at1(1 - sag * 0.3, 1 - sag), ...range(1 - sag * 0.45, 0, 6).map((u) => at1(u, 1 - sag * u * 0.7 + 0.02 * Math.sin(u * 14)))];
    ctx.save();
    ctx.beginPath();
    trace(ctx, edge);
    ctx.closePath();
    ctx.fillStyle = withAlpha(net, 0.42);
    ctx.fill();
    ctx.clip();
    ctx.strokeStyle = withAlpha(net, 0.85);
    ctx.lineWidth = Math.max(0.0026, px * 0.6);
    const mesh = Math.max(0.02, px * 6);
    ctx.beginPath();
    for (let k = -h; k < w; k += mesh) {
      trace(ctx, [[k, 0], [k + h, h]]);
      trace(ctx, [[k, h], [k + h, 0]]);
    }
    ctx.stroke();
    ctx.restore();
    line(ctx, net, Math.max(0.007, px), [...edge, edge[0]]);
    // The loose corner is folded over.
    fill(ctx, net, [at1(1 - sag * 0.3, 1 - sag), at1(1 - sag * 0.45, 1 - sag * 0.62), at1(0.8 - sag * 0.4, 0.86 - sag)]);
    for (const u of [0, 0.33, 0.66, 1]) disc(ctx, colors.light, ...at1(u, 0.015), 0.0075);
    return;
  }
  // A striped sheet, half rolled up
  const cloth = pick(colors.brights, tone);
  const other = contrastingColor(cloth, [colors.light, ...colors.paints, colors.ink], 1.4);
  const low = h * (0.36 + roll * 0.3);
  const stripes = 7;
  for (let i = 0; i < stripes; i++) {
    const [x0, x1] = [(i / stripes) * w, ((i + 1) / stripes) * w];
    fill(ctx, i % 2 ? other : cloth, [[x0, 0], [x1, 0], [x1, low + 0.008 * Math.sin(i * 2 + 1)], [x0, low + 0.008 * Math.sin(i * 2 - 1)]]);
  }
  ctx.fillStyle = withAlpha(colors.ink, 0.13);
  for (const u of [0.18, 0.46, 0.79]) {
    ctx.beginPath();
    trace(ctx, [[u * w, 0], [(u + 0.03) * w, 0], [(u + 0.085) * w, low], [(u - 0.02) * w, low]]);
    ctx.fill();
  }
  ctx.lineCap = 'round';
  line(ctx, colors.bg, 0.045, [[0.004, low], [w - 0.004, low]]);
  line(ctx, lerpColor(cloth, colors.ink, 0.16), 0.034, [[0.004, low], [w - 0.004, low]]);
  for (const u of [0.24, 0.76]) line(ctx, colors.wood, Math.max(0.006, px), [[u * w, low - 0.02], [u * w, low + 0.02], [(u + 0.015) * w, low + 0.065]]);
}

/** The rubbish chute: cones that hang in each other. */
function drawChute(ctx: Ctx, x: number, from: number, to: number, color: string, colors: Colors, px: number) {
  const h = 0.105;
  const [first, last] = [Math.floor(from / h) - 1, Math.ceil(to / h)];
  const cone = (y: number, grow: number): P[] => [[x - 0.044 - grow, y - grow], [x + 0.044 + grow, y - grow], [x + 0.027 + grow, y + h + 0.004 + grow], [x - 0.027 - grow, y + h + 0.004 + grow]];
  for (let k = first; k <= last; k++) fill(ctx, colors.bg, cone(k * h, 0.007));
  // Each cone hangs in the wide mouth of the next one.
  for (let k = first; k <= last; k++) {
    const y = k * h;
    fill(ctx, lerpColor(color, colors.ink, 0.3), cone(y, 0));
    fill(ctx, color, [[x - 0.044, y], [x + 0.02, y], [x + 0.012, y + h - 0.012], [x - 0.028, y + h - 0.012]]);
    fill(ctx, colors.ink, [[x - 0.045, y - 0.012], [x + 0.045, y - 0.012], [x + 0.044, y], [x - 0.044, y]]);
    line(ctx, lerpColor(color, colors.light, 0.55), Math.max(0.006, px), [[x - 0.044, y + 0.004], [x + 0.044, y + 0.004]]);
  }
}

function drawCrane(ctx: Ctx, rand: Rand, x: number, y: number, far: number, colors: Colors, px: number) {
  const [kind, turn, tone] = rolls(rand, 3);
  const { bg, pole, wood } = colors;
  const paint = contrastingColor(bg, [nearestHue(colors.brights, 42), ...colors.brights], 1.3);
  const cable = Math.max(0.006, px);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const s of [-1, 1]) line(ctx, bg, cable * 2.6, [[x + s * 0.014, y - far], [x + s * 0.014, y - 0.02]]);
  for (const s of [-1, 1]) line(ctx, pole, cable, [[x + s * 0.014, y - far], [x + s * 0.014, y - 0.02]]);
  // Hook block with warning stripes
  fill(ctx, bg, [[x - 0.047, y - 0.047], [x + 0.047, y - 0.047], [x + 0.038, y + 0.057], [x - 0.038, y + 0.057]]);
  fill(ctx, paint, [[x - 0.04, y - 0.04], [x + 0.04, y - 0.04], [x + 0.031, y + 0.05], [x - 0.031, y + 0.05]]);
  for (const dy of [-0.024, 0.012]) fill(ctx, colors.ink, [[x - 0.037, y + dy + 0.018], [x + 0.036, y + dy - 0.012], [x + 0.034, y + dy + 0.004], [x - 0.035, y + dy + 0.034]]);
  const hook = () => {
    ctx.beginPath();
    ctx.moveTo(x, y + 0.05);
    ctx.lineTo(x, y + 0.072);
    ctx.arc(x, y + 0.098, 0.026, -Math.PI / 2, Math.PI * 0.95);
  };
  for (const [color, width] of [[bg, 0.028], [pole, 0.016]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    hook();
    ctx.stroke();
  }
  ctx.save();
  ctx.translate(x, y + 0.118);
  ctx.rotate((turn - 0.5) * 0.12);
  const [half, drop] = [0.15, 0.12];
  for (const [color, width] of [[bg, cable * 2.6], [pole, cable]] as const) line(ctx, color, width, [[-half * 0.86, drop], [0, 0], [half * 0.86, drop]]);
  if (kind < 0.4) {
    // A pallet of bricks
    box(ctx, bg, -half - 0.008, drop - 0.008, half * 2 + 0.016, 0.15);
    for (let j = 0; j < 5; j++) {
      for (let i = 0; i < 6; i++) box(ctx, (i * 3 + j * 7) % 5 ? colors.brick : lerpColor(colors.brick, colors.ink, 0.22), -half + (i * half) / 3 + 0.002, drop + j * 0.022 + 0.002, half / 3 - 0.004, 0.018);
    }
    for (const s of [-1, 1]) line(ctx, pole, cable, [[s * half * 0.6, drop], [s * half * 0.6, drop + 0.112]]);
    box(ctx, wood, -half, drop + 0.112, half * 2, 0.012);
    for (const s of [-0.9, -0.08, 0.74]) box(ctx, colors.woodSide, half * s, drop + 0.123, half * 0.16, 0.016);
  } else if (kind < 0.7) {
    // Planks and beams
    for (const [dy, dx] of [[0.012, -0.03], [0.036, 0.02], [0.06, -0.01], [0.084, 0.03]]) {
      line(ctx, bg, 0.03, [[-half * 1.5 + dx, drop + dy], [half * 1.5 + dx, drop + dy]]);
      ctx.lineCap = 'butt';
      line(ctx, dy > 0.05 ? colors.woodSide : wood, 0.02, [[-half * 1.5 + dx, drop + dy], [half * 1.5 + dx, drop + dy]]);
      ctx.lineCap = 'round';
    }
    for (const s of [-1, 1]) line(ctx, pole, cable * 1.3, [[s * half * 0.86, drop - 0.004], [s * half * 0.86, drop + 0.1]]);
  } else {
    // A new window on its way
    const cloth = contrastingColor(bg, [pick(colors.brights, tone), ...colors.brights], 1.5);
    box(ctx, bg, -half * 0.92, drop - 0.01, half * 1.84, 0.23);
    box(ctx, cloth, -half * 0.86, drop, half * 1.72, 0.21);
    for (const s of [0, 1]) box(ctx, colors.dark ? lerpColor(colors.hole, colors.light, 0.3) : lerpColor(colors.light, colors.paints[0], 0.3), -half * 0.72 + s * half * 0.75, drop + 0.018, half * 0.69, 0.174);
    for (const s of [0, 1]) fill(ctx, colors.light, [[-half * 0.6 + s * half * 0.75, drop + 0.018], [-half * 0.38 + s * half * 0.75, drop + 0.018], [-half * 0.68 + s * half * 0.75, drop + 0.13], [-half * 0.72 + s * half * 0.75, drop + 0.08]]);
  }
  ctx.restore();
}

// scheme-mode: semantic — bricks and wood take the warm colours, the poles the darkest or lightest, paint and clothes use all others
export const scaffoldBuildingSite: PatternGenerator = {
  name: 'scaffold-building-site',
  displayName: 'Scaffold Building Site',
  description:
    'Scaffolding of poles, braces, planks and ladders in front of half-built and freshly painted walls, where builders paint, saw, lay bricks, pull ropes, dance and have lunch, with buckets, nets and a crane hook. Construction, workers.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bayWidth = getParam(options, paramDefs, 'bayWidth');
    const workers = getParam(options, paramDefs, 'workers');
    const cover = getParam(options, paramDefs, 'cover');
    const granularity = getParam(options, paramDefs, 'granularity');

    const place = forkPlaces(rand);
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const light = byLight[0];
    const ink = byLight[byLight.length - 1];
    const dark = contrastRatio(bg, '#000000') < 4.5;
    const single = fgColors.every((color) => color === fgColors[0]);
    const strong = single ? fgColors : withoutColor(fgColors, dark ? light : ink);
    const paper = dark ? bg : light;
    const soft = (color: string, k: number) => lerpColor(color, paper, k);
    const warm = nearestHue(strong, 12);
    const gold = nearestHue(strong, 40);
    const colors: Colors = {
      bg,
      light,
      ink,
      dark,
      pole: dark ? light : single ? fgColors[0] : ink,
      poleShine: dark ? '#ffffff' : lerpColor(ink, light, 0.5),
      poleBack: dark ? lerpColor(light, bg, 0.45) : lerpColor(single ? fgColors[0] : ink, light, 0.42),
      wood: single ? soft(gold, dark ? 0.3 : 0.55) : soft(gold, dark ? 0.18 : 0.3),
      woodSide: single ? soft(gold, 0.4) : lerpColor(gold, dark ? bg : ink, dark ? 0.45 : 0.28),
      air: dark ? lerpColor(bg, light, 0.04) : lerpColor(light, nearestHue(strong, 210), 0.1),
      block: dark ? lerpColor(bg, light, 0.24) : lerpColor(light, ink, 0.27),
      brick: single ? soft(warm, 0.62) : soft(warm, dark ? 0.52 : 0.26),
      plaster: dark ? lerpColor(bg, light, 0.15) : lerpColor(light, ink, 0.09),
      paints: (single ? [0.72, 0.82] : [dark ? 0.62 : 0.52]).flatMap((k) => (single ? [fgColors[0]] : strong).map((color) => soft(color, k))),
      hole: dark ? lerpColor(bg, '#000000', 0.45) : lerpColor(ink, light, single ? 0.3 : 0.12),
      brights: strong,
      skins: hasWarmth(fgColors) ? ['#f0c39c', '#d99a6c', '#a9683f', '#7a4527'] : [lerpColor(light, strong[0], 0.2), lerpColor(light, ink, 0.35), lerpColor(light, strong[0], 0.45)],
      helmets: single ? [light, strong[0]] : [gold, light, warm, gold],
      net: nearestHue(strong, 150),
    };

    const unit = Math.min(width, height) / granularity;
    const reachX = width / 2 / unit;
    const reachY = height / 2 / unit;
    const px = 1 / unit;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const base = rolls(place(0), 3);
    const bay = BAY * bayWidth;
    const poleAt = (col: number) => (col + base[0]) * bay;
    const floorAt = (row: number) => (row + base[1]) * LEVEL;
    const cols = { from: Math.floor(-reachX / bay - base[0]) - 1, to: Math.ceil(reachX / bay - base[0]) };
    const rows = { from: Math.floor(-reachY / LEVEL - base[1]), to: Math.ceil(reachY / LEVEL - base[1]) + 1 };
    /** Slow changes over the wall, so the same stage covers a few bays. */
    const noise = (kind: number, x: number, y: number) => {
      const [i, j] = [Math.floor(x), Math.floor(y)];
      const [u, v] = [x - i, y - j].map((t) => t * t * (3 - 2 * t));
      const corner = (dx: number, dy: number) => place(kind, i + dx, j + dy)();
      return mix(mix(corner(0, 0), corner(1, 0), u), mix(corner(0, 1), corner(1, 1), u), v);
    };
    const has = (chance: number, kind: number, ...spot: number[]) => place(kind, ...spot)() < chance;
    const chuteAt = (col: number) => ((col % 9) + 9) % 9 === Math.floor(base[2] * 9);

    type Task = { kind: 'job' | 'edge' | 'ladder' | 'net' | 'none'; name: string; flip: number };
    const craneOf = (i: number, j: number) => {
      const own = place(14, i, j);
      const [there, dc, dr] = rolls(own, 3);
      return { there, col: i * 4 + Math.floor(dc * 4), row: j * 4 + Math.floor(dr * 4), rand: own };
    };
    const CRANES = 0.72;
    const underCrane = (col: number, row: number) => {
      const crane = craneOf(Math.floor(col / 4), Math.floor(row / 4));
      return crane.there < CRANES && crane.col === col && crane.row === row;
    };
    const taskAt = (col: number, row: number): Task => {
      const [busy, what, flip, covered] = rolls(place(1, col, row), 4);
      const side = flip < 0.5 ? -1 : 1;
      if (chuteAt(col)) return busy < workers * 0.45 ? { kind: 'job', name: 'tip', flip: -1 } : { kind: 'none', name: '', flip: 1 };
      // What hangs from the crane would hide the people behind it.
      if (underCrane(col, row - 1) || underCrane(col + 1, row - 1)) return { kind: 'none', name: '', flip: 1 };
      // Ladders zigzag from level to level, one in every fifth bay.
      if ((((col + row * 2) % 5) + 5) % 5 === 0) return { kind: 'ladder', name: '', flip: side };
      if (busy < workers * 0.86) {
        const edge = Object.keys(EDGE_JOBS);
        const names = Object.keys(JOBS).filter((name) => !['cat', 'store', 'tip'].includes(name));
        // Neighbours along a level and along a pole never do the same.
        const index = (((col * 5 + row * 3) % 8) + 8) % 8;
        const pool = [...edge, ...names];
        const name = pool[(index * 2 + Math.floor(what * 2)) % pool.length];
        return { kind: edge.includes(name) ? 'edge' : 'job', name, flip: side };
      }
      if (covered < cover * 0.92) return { kind: 'net', name: '', flip: side };
      return { kind: what < 0.75 ? 'job' : 'none', name: what < 0.3 ? 'cat' : 'store', flip: side };
    };

    const count = ({ from, to }: { from: number; to: number }) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
    const [seenCols, seenRows] = [count(cols), count(rows)];
    // ── Walls
    const tones = new Map<string, string>();
    for (const row of seenRows) {
      for (const col of seenCols) {
        const own = place(2, col, row);
        const [jitter, tint, there, opening] = rolls(own, 4);
        const level = noise(3, col * 0.42 + 9, row * 0.5) * 1.5 - 0.2 + (jitter - 0.5) * 0.24;
        const wall: Bay = {
          x: poleAt(col),
          w: bay,
          floor: floorAt(row),
          stage: Math.max(0, Math.min(6, Math.floor(level * 7))),
          paint: pick(colors.paints, (noise(4, col * 0.3, row * 0.3) * 1.6 + tint * 0.25) % 1),
          opening,
          rand: forkRand(own),
        };
        tones.set(`${col},${row}`, drawWall(ctx, wall, colors, px));
        const { kind, name } = taskAt(col, row);
        const free = kind === 'net' || name === 'tip' || kind === 'none' || kind === 'edge' || name === 'cat' || name === 'carry' || name === 'nap';
        if (wall.stage > 0 && there < (free ? 0.8 : 0.16)) drawOpening(ctx, wall, colors, px);
      }
    }

    // ── Back poles, and braces that run from joint to joint
    const [bx, by] = BACK;
    const thick = 0.0125;
    const [left, right, top, low] = [-reachX - 0.1, reachX + 0.1, -reachY - 0.1, reachY + 0.1];
    ctx.lineCap = 'butt';
    for (const row of seenRows) {
      const y = floorAt(row) + by;
      for (const up of [0, 0.095, 0.17]) line(ctx, colors.poleBack, thick * (up ? 0.6 : 0.8), [[left, y - up], [right, y - up]]);
      for (const col of seenCols) {
        if (!has(0.2, 6, col, row)) continue;
        const [a, b]: [P, P] = [[poleAt(col) + bx, y], [poleAt(col + 1) + bx, y - LEVEL]];
        const flip = has(0.5, 7, row);
        line(ctx, colors.poleBack, thick * 0.7, flip ? [a, b] : [[a[0], b[1]], [b[0], a[1]]]);
      }
    }
    for (const col of seenCols) line(ctx, colors.poleBack, thick * 0.85, [[poleAt(col) + bx, top], [poleAt(col) + bx, low]]);

    // ── Planks, people and things, from the lowest level up, so that legs hang in front
    const deck = (row: number) => {
      const y = floorAt(row);
      for (const col of seenCols) {
        const [seam, warn] = rolls(place(8, col, row), 2);
        const [x0, x1] = [poleAt(col), poleAt(col + 1)];
        fill(ctx, colors.wood, [[x0, y], [x1, y], [x1 + bx, y + by], [x0 + bx, y + by]]);
        ctx.lineCap = 'butt';
        if (px < 0.006) {
          for (const t of [0.34, 0.67]) line(ctx, colors.woodSide, Math.max(0.0028, px * 0.6), [[x0 + bx * t, y + by * t], [x1 + bx * t, y + by * t]]);
          const x = mix(x0, x1, 0.25 + seam * 0.5);
          line(ctx, colors.woodSide, Math.max(0.0028, px * 0.6), [[x, y], [x + bx * 0.34, y + by * 0.34]]);
        }
        box(ctx, colors.woodSide, x0, y, x1 - x0, 0.013);
        if (warn < 0.2) {
          // Toe board with warning stripes
          box(ctx, contrastingColor(colors.pole, [gold, light], 1.6), x0, y - 0.024, x1 - x0, 0.03);
          const n = Math.round((x1 - x0) / 0.045);
          for (let i = 0; i < n; i++) {
            const s = x0 + ((i + 0.15) / n) * (x1 - x0);
            fill(ctx, colors.pole, [[s, y + 0.006], [s + 0.02, y + 0.006], [s + 0.034, y - 0.024], [s + 0.014, y - 0.024]]);
          }
        }
      }
    };
    const onDeck = (col: number, row: number, draw: () => void) => {
      const { flip } = taskAt(col, row);
      ctx.save();
      ctx.translate((poleAt(col) + poleAt(col + 1)) / 2 + bx * 0.5, floorAt(row) + by * 0.42);
      ctx.scale(BODY * flip, BODY);
      draw();
      ctx.restore();
    };
    const tools = (col: number, row: number): Tools => ({ ctx, rand: place(9, col, row), colors, px: px / BODY, high: LEVEL / BODY, tone: tones.get(`${col},${row}`) ?? bg });
    for (const row of [...seenRows].reverse()) {
      deck(row);
      for (const col of seenCols) {
        const { kind, name } = taskAt(col, row);
        if (kind === 'job') onDeck(col, row, () => JOBS[name](tools(col, row)));
        if (kind === 'ladder') onDeck(col, row, () => drawLadder(ctx, place(9, col, row), LEVEL / BODY, has(workers * 0.8, 10, col, row), colors, px / BODY));
      }
    }

    // ── Front poles with their joints
    const pipe = (a: P, b: P, width: number) => {
      ctx.lineCap = 'butt';
      line(ctx, bg, width + Math.max(0.006, px * 1.4), [a, b]);
      line(ctx, colors.pole, width, [a, b]);
      if (px < 0.005) {
        const flat = Math.abs(a[1] - b[1]) < 0.001;
        const shift = width * 0.2;
        line(ctx, colors.poleShine, width * 0.2, [[a[0] - (flat ? 0 : shift), a[1] - (flat ? shift : 0)], [b[0] - (flat ? 0 : shift), b[1] - (flat ? shift : 0)]]);
      }
    };
    for (const row of seenRows) {
      for (const col of seenCols) {
        const { kind, name } = taskAt(col, row);
        const [x0, x1, y] = [poleAt(col), poleAt(col + 1), floorAt(row)];
        if ((kind === 'net' || kind === 'none' || name === 'store') && has(0.6, 11, col, row)) {
          const up = has(0.5, 12, col, row);
          pipe([x0, up ? y : y - LEVEL], [x1, up ? y - LEVEL : y], thick * 0.72);
        }
        if (kind === 'job' && (name === 'cat' || name === 'store' || name === 'nap')) pipe([x0, y - 0.17], [x1, y - 0.17], thick * 0.7);
      }
    }
    for (const row of seenRows) pipe([left, floorAt(row) + 0.018], [right, floorAt(row) + 0.018], thick * 0.9);
    for (const col of seenCols) pipe([poleAt(col), top], [poleAt(col), low], thick * 1.25);
    for (const row of seenRows) {
      for (const col of seenCols) {
        const [x, y] = [poleAt(col), floorAt(row) + 0.018];
        const clamp = contrastingColor(colors.pole, [gold, light, bg], 1.8);
        box(ctx, bg, x - 0.0165, y - 0.0165, 0.033, 0.033);
        box(ctx, colors.pole, x - 0.0135, y - 0.0135, 0.027, 0.027);
        disc(ctx, clamp, x, y, 0.0055);
      }
    }
    for (const col of seenCols) if (chuteAt(col)) drawChute(ctx, poleAt(col) + 0.06, top, low, nearestHue(strong, 45), colors, px);

    // ── Nets and sheets hang on the outside.
    for (const row of seenRows) {
      for (const col of seenCols) {
        if (taskAt(col, row).kind !== 'net') continue;
        ctx.save();
        ctx.translate(poleAt(col), floorAt(row) - LEVEL + 0.018);
        drawNet(ctx, place(13, col, row), bay, LEVEL - 0.014, colors, px);
        ctx.restore();
      }
    }
    for (const row of seenRows) {
      for (const col of seenCols) {
        const { kind, name } = taskAt(col, row);
        if (kind === 'edge') onDeck(col, row, () => EDGE_JOBS[name](tools(col, row)));
      }
    }

    // ── The crane brings more.
    const [gridX, gridY] = [bay * 4, LEVEL * 4];
    for (let i = Math.floor(-reachX / gridX) - 2; i * gridX < reachX + gridX; i++) {
      for (let j = Math.floor(-reachY / gridY) - 2; j * gridY < reachY + gridY; j++) {
        const { there, col, row, rand: own } = craneOf(i, j);
        if (there >= CRANES) continue;
        const [x, y] = [poleAt(col), floorAt(row) + 0.06];
        const rope = LEVEL * (1.4 + there * 3);
        if (Math.abs(x) > reachX + 0.3 || y - rope > reachY + 0.1 || y + 0.5 < -reachY) continue;
        drawCrane(ctx, forkRand(own), x, y, rope, colors, px);
      }
    }
    ctx.restore();
  },
};
