import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cupSize', label: 'Cup Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'wobble', label: 'Wobble', min: 0.15, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'decoration', label: 'Painted Decoration', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Height of a rim's ellipse as a share of its width: the table is seen from slightly above. */
const TILT = 0.13;
type Ctx = CanvasRenderingContext2D;

interface Glaze {
  mid: string;
  light: string;
  deep: string;
  /** Two colours for the painting. */
  mark: string;
  accent: string;
}

interface Shelf {
  ctx: Ctx;
  bg: string;
  tea: string;
  steam: string;
  leaf: string;
  metal: Glaze;
  decoration: number;
  /** Pixels per unit. */
  unit: number;
  plain: boolean;
}

/** One piece of china. It stands on (0, 0) and up is negative. */
interface Piece {
  /** Where the next piece stands. */
  rise: number;
  half: number;
  draw: () => void;
}

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

function paint(ctx: Ctx, color: string, draw: () => void) {
  ctx.fillStyle = color;
  ctx.beginPath();
  draw();
  ctx.fill();
}

function stroke(ctx: Ctx, color: string, width: number, draw: () => void) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  draw();
  ctx.stroke();
}

// ── Turned shapes ───────────────────────────────────────────────────────────

/** Radius (as a share of the widest one) at a height from 0 (foot) to 1 (rim). */
type Profile = readonly (readonly [number, number])[];

const CUPS: readonly Profile[] = [
  [[0, 0.42], [0.06, 0.4], [0.16, 0.62], [0.4, 0.86], [0.7, 0.96], [1, 1]],
  [[0, 0.78], [0.05, 0.86], [0.14, 0.93], [0.5, 0.96], [1, 1]],
  [[0, 0.44], [0.07, 0.4], [0.2, 0.6], [0.45, 0.72], [0.72, 0.78], [0.9, 0.9], [1, 1]],
  [[0, 0.46], [0.06, 0.43], [0.12, 0.6], [0.3, 0.88], [0.55, 1], [0.8, 0.98], [1, 0.93]],
  [[0, 0.5], [0.05, 0.56], [0.4, 0.74], [1, 1]],
];
const BOWL: Profile = [[0, 0.4], [0.12, 0.38], [0.18, 0.5], [0.4, 0.76], [0.7, 0.93], [1, 1]];
const POTS: readonly Profile[] = [
  [[0, 0.52], [0.05, 0.56], [0.2, 0.86], [0.45, 1], [0.7, 0.92], [0.9, 0.62], [1, 0.46]],
  [[0, 0.66], [0.06, 0.74], [0.3, 0.98], [0.5, 1], [0.8, 0.76], [1, 0.52]],
  [[0, 0.7], [0.05, 0.78], [0.4, 0.92], [0.75, 0.82], [1, 0.6]],
  [[0, 0.44], [0.07, 0.42], [0.14, 0.6], [0.36, 0.96], [0.6, 1], [0.84, 0.7], [1, 0.5]],
];

function radiusAt(profile: Profile, v: number): number {
  let i = 0;
  while (i < profile.length - 2 && profile[i + 1][0] < v) i++;
  const [v0, r0] = profile[i];
  const [v1, r1] = profile[i + 1];
  const t = Math.max(0, Math.min(1, (v - v0) / (v1 - v0)));
  // Catmull-Rom through the neighbours keeps the silhouette smooth.
  const before = profile[Math.max(0, i - 1)][1];
  const after = profile[Math.min(profile.length - 1, i + 2)][1];
  const smooth = 0.5 * (2 * r0 + (r1 - before) * t + (2 * before - 5 * r0 + 4 * r1 - after) * t * t + (3 * r0 - before - 3 * r1 + after) * t ** 3);
  return Math.max(Math.min(r0, r1) - 0.02, Math.min(Math.max(r0, r1) + 0.02, smooth));
}

interface Turned {
  ctx: Ctx;
  profile: Profile;
  half: number;
  h: number;
  glaze: Glaze;
}

/** A place on the front of a turned shape: `turn` runs from -π/2 to π/2, `v` from foot to rim. */
function onFront({ profile, half, h }: Turned, turn: number, v: number): [number, number] {
  const r = radiusAt(profile, v) * half;
  return [Math.sin(turn) * r, -v * h + Math.cos(turn) * r * TILT];
}

function bodyPath({ ctx, profile, half, h }: Turned) {
  const steps = 22;
  const r = (v: number) => radiusAt(profile, v) * half;
  ctx.moveTo(-r(1), -h);
  for (let i = steps - 1; i >= 0; i--) ctx.lineTo(-r(i / steps), (-i / steps) * h);
  ctx.ellipse(0, 0, r(0), r(0) * TILT, 0, Math.PI, 0, true);
  for (let i = 1; i <= steps; i++) ctx.lineTo(r(i / steps), (-i / steps) * h);
  ctx.ellipse(0, -h, r(1), r(1) * TILT, 0, 0, Math.PI, true);
  ctx.closePath();
}

/** A stripe that runs around the body between two heights. */
function band(shape: Turned, from: number, to: number) {
  const { ctx } = shape;
  const steps = 14;
  for (let i = 0; i <= steps; i++) ctx.lineTo(...onFront(shape, (i / steps - 0.5) * Math.PI, from));
  for (let i = steps; i >= 0; i--) ctx.lineTo(...onFront(shape, (i / steps - 0.5) * Math.PI, to));
  ctx.closePath();
}

const DECORS = 9;

/** Painting that follows the round body: things get narrower towards its sides. */
function decorate(shape: Turned, kind: number, rand: Rand, leaf: string, unit: number) {
  const { ctx, glaze, half, h } = shape;
  const { mark, accent } = glaze;
  const turnBy = (rand() - 0.5) * 0.5;
  const px = half * unit;
  const spot = (turn: number, v: number, r: number) => {
    const [x, y] = onFront(shape, turn, v);
    const squeeze = Math.max(0.12, Math.cos(turn));
    ctx.moveTo(x + r * squeeze, y);
    ctx.ellipse(x, y, r * squeeze, r, 0, 0, TAU);
  };
  const flower = (turn: number, v: number, r: number, petal: string, eye: string) => {
    const [x, y] = onFront(shape, turn, v);
    const squeeze = Math.max(0.15, Math.cos(turn));
    paint(ctx, petal, () => {
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * TAU - Math.PI / 2;
        const [cx, cy] = [x + Math.cos(a) * r * 0.58 * squeeze, y + Math.sin(a) * r * 0.58];
        ctx.moveTo(cx + r * 0.42 * squeeze, cy);
        ctx.ellipse(cx, cy, r * 0.42 * squeeze, r * 0.42, 0, 0, TAU);
      }
    });
    paint(ctx, eye, () => ctx.ellipse(x, y, r * 0.3 * squeeze, r * 0.3, 0, 0, TAU));
  };
  const leaves = (turn: number, v: number, r: number, lean: number) => {
    const [x, y] = onFront(shape, turn, v);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(Math.max(0.15, Math.cos(turn)), 1);
    ctx.rotate(lean);
    paint(ctx, leaf, () => {
      ctx.moveTo(-r, 0);
      ctx.quadraticCurveTo(0, -r * 0.62, r, 0);
      ctx.quadraticCurveTo(0, r * 0.62, -r, 0);
    });
    ctx.restore();
  };
  const around = (step: number, draw: (turn: number, i: number) => void) => {
    const count = Math.ceil(Math.PI / 2 / step) + 1;
    for (let i = -count; i <= count; i++) {
      const turn = i * step + turnBy * step;
      if (Math.abs(turn) < 1.5) draw(turn, i);
    }
  };
  if (kind === 0) {
    paint(ctx, mark, () => band(shape, 0.52, 0.72));
    paint(ctx, accent, () => band(shape, 0.38, 0.45));
    if (px > 12) paint(ctx, accent, () => band(shape, 0.79, 0.84));
  } else if (kind === 1) {
    paint(ctx, mark, () => {
      for (let row = 0; row < 4; row++) around(0.5, (turn) => spot(turn + (row & 1) * 0.25, 0.2 + row * 0.2, half * 0.082));
    });
  } else if (kind === 2) {
    around(0.82, (turn, i) => {
      leaves(turn - 0.3, 0.42, half * 0.17, 0.6);
      leaves(turn + 0.3, 0.42, half * 0.17, -0.6);
      flower(turn, 0.56, half * 0.25, i & 1 ? accent : mark, i & 1 ? mark : accent);
    });
  } else if (kind === 3) {
    paint(ctx, mark, () => {
      around(0.36, (turn) => {
        const steps = 10;
        for (let k = 0; k <= steps; k++) ctx.lineTo(...onFront(shape, turn - 0.085, k / steps));
        for (let k = steps; k >= 0; k--) ctx.lineTo(...onFront(shape, turn + 0.085, k / steps));
        ctx.closePath();
      });
    });
  } else if (kind === 4) {
    // Overlapping scales that hang from a band.
    paint(ctx, mark, () => {
      band(shape, 0.72, 1);
      around(0.42, (turn) => spot(turn, 0.7, half * 0.2));
    });
    paint(ctx, accent, () => around(0.42, (turn) => spot(turn, 0.7, half * 0.09)));
    paint(ctx, mark, () => around(0.42, (turn) => spot(turn + 0.21, 0.42, half * 0.05)));
  } else if (kind === 5) {
    // Checks.
    const cells = 3;
    for (let row = 0; row < cells; row++) {
      paint(ctx, mark, () => around(0.44, (turn) => {
        const from = turn + (row & 1) * 0.22;
        const [a, b] = [0.24 + row * 0.18, 0.24 + (row + 1) * 0.18];
        ctx.moveTo(...onFront(shape, from, a));
        ctx.lineTo(...onFront(shape, from + 0.22, a));
        ctx.lineTo(...onFront(shape, from + 0.22, b));
        ctx.lineTo(...onFront(shape, from, b));
        ctx.closePath();
      }));
    }
    paint(ctx, accent, () => band(shape, 0.84, 0.89));
  } else if (kind === 6) {
    // Zigzag.
    stroke(ctx, mark, half * 0.085, () => {
      for (let i = -9; i <= 9; i++) {
        const turn = i * 0.19;
        if (Math.abs(turn) <= 1.55) ctx.lineTo(...onFront(shape, turn, i & 1 ? 0.7 : 0.44));
      }
    });
    paint(ctx, accent, () => {
      band(shape, 0.27, 0.33);
      around(0.38, (turn) => spot(turn - turnBy * 0.38, 0.72, half * 0.045));
    });
  } else if (kind === 7) {
    // A garland of leaves and berries.
    stroke(ctx, leaf, half * 0.032, () => {
      for (let i = -14; i <= 14; i++) ctx.lineTo(...onFront(shape, i * 0.11, 0.56 + 0.05 * Math.sin(i * 0.9)));
    });
    around(0.34, (turn, i) => leaves(turn, 0.56 + (i & 1 ? 0.12 : -0.12), half * 0.13, i & 1 ? -0.9 : 0.9));
    paint(ctx, mark, () => around(0.34, (turn, i) => spot(turn + 0.17, 0.56 + (i & 1 ? 0.13 : -0.13), half * 0.055)));
  } else {
    // One large flower, and buds beside it.
    leaves(turnBy - 0.5, 0.4, half * 0.24, 0.5);
    leaves(turnBy + 0.5, 0.4, half * 0.24, -0.5);
    flower(turnBy, 0.52, Math.min(half * 0.46, h * 0.36), mark, accent);
    paint(ctx, accent, () => [-1.1, 1.1].forEach((turn) => spot(turn + turnBy * 0.5, 0.62, half * 0.09)));
  }
}

/** Fill, paint, shade and light a turned body. */
function drawBody(shape: Turned, shelf: Shelf, rand: Rand) {
  const { ctx, glaze, half, h } = shape;
  const [kind, there, rimRoll] = [rand(), rand(), rand()];
  const own = forkRand(rand);
  paint(ctx, glaze.mid, () => bodyPath(shape));
  ctx.save();
  ctx.beginPath();
  bodyPath(shape);
  ctx.clip();
  if (!shelf.plain && there < shelf.decoration * 1.15 && half * shelf.unit > 6) decorate(shape, Math.floor(kind * DECORS), own, shelf.leaf, shelf.unit);
  else if (there < 0.9) paint(ctx, glaze.mark, () => band(shape, 0.62, 0.76));
  if (!shelf.plain && rimRoll < 0.6 * shelf.decoration + 0.2) paint(ctx, glaze.accent, () => band(shape, 0.93, 1));
  ctx.globalAlpha = 0.34;
  paint(ctx, glaze.deep, () => {
    const steps = 14;
    ctx.moveTo(half * 1.2, half);
    for (let i = 0; i <= steps; i++) {
      const [x] = onFront(shape, 0.62, i / steps);
      ctx.lineTo(x, (-i / steps) * h * 1.02 + half * 0.1);
    }
    ctx.lineTo(half * 1.2, -h * 1.2);
  });
  ctx.globalAlpha = 1;
  ctx.restore();
  if (half * shelf.unit > 14) {
    stroke(ctx, glaze.light, half * 0.06, () => {
      for (let i = 0; i <= 6; i++) ctx.lineTo(...onFront(shape, -1, 0.5 + i * 0.05));
    });
  }
}

/** The open top of a cup or bowl, filled with tea when `tea` is set. */
function drawOpening(shape: Turned, tea: string | null) {
  const { ctx, glaze, profile, half, h } = shape;
  const r = radiusAt(profile, 1) * half;
  const ring = (k: number, dy = 0) => ctx.ellipse(0, -h + dy, r * k, r * k * TILT, 0, 0, TAU);
  paint(ctx, glaze.light, () => ring(1));
  paint(ctx, glaze.deep, () => ring(0.9, r * 0.008));
  if (!tea) return;
  ctx.save();
  ctx.beginPath();
  ring(0.9, r * 0.008);
  ctx.clip();
  paint(ctx, tea, () => ring(0.84, r * 0.045));
  ctx.restore();
}

// ── China ───────────────────────────────────────────────────────────────────

/** Many shapes of handle, all on the right side of a body of radius 1. */
function handlePath(ctx: Ctx, kind: number, x: number, top: number, bottom: number, reach: number) {
  const middle = (top + bottom) / 2;
  ctx.moveTo(x, top);
  if (kind === 0) ctx.bezierCurveTo(x + reach * 1.25, top - reach * 0.1, x + reach * 1.25, bottom + reach * 0.05, x - reach * 0.05, bottom);
  else if (kind === 1) {
    // Ear with a curl at its top.
    ctx.bezierCurveTo(x + reach * 0.5, top - reach * 0.75, x + reach * 1.5, top - reach * 0.2, x + reach * 0.9, middle);
    ctx.quadraticCurveTo(x + reach * 0.55, bottom - reach * 0.05, x - reach * 0.05, bottom);
  } else if (kind === 2) {
    // Square.
    ctx.lineTo(x + reach * 0.7, top);
    ctx.quadraticCurveTo(x + reach * 0.95, top, x + reach * 0.92, top + reach * 0.26);
    ctx.lineTo(x + reach * 0.8, bottom - reach * 0.2);
    ctx.quadraticCurveTo(x + reach * 0.75, bottom, x + reach * 0.5, bottom);
    ctx.lineTo(x - reach * 0.05, bottom);
  } else {
    // Pointed.
    ctx.quadraticCurveTo(x + reach * 0.7, top + reach * 0.02, x + reach * 1.02, top - reach * 0.12);
    ctx.quadraticCurveTo(x + reach * 0.86, bottom - reach * 0.25, x - reach * 0.05, bottom);
  }
}

function saucer(shelf: Shelf, half: number, glaze: Glaze): Piece {
  const { ctx } = shelf;
  const h = half * 0.17;
  return {
    rise: h * 0.86,
    half,
    draw: () => {
      const dish = (dy: number) => {
        ctx.moveTo(-half, -h + dy);
        ctx.quadraticCurveTo(-half * 0.66, -h * 0.1 + dy, -half * 0.4, dy);
        ctx.quadraticCurveTo(0, half * 0.055 + dy, half * 0.4, dy);
        ctx.quadraticCurveTo(half * 0.66, -h * 0.1 + dy, half, -h + dy);
        ctx.ellipse(0, -h + dy, half, half * TILT, 0, 0, Math.PI, true);
        ctx.closePath();
      };
      paint(ctx, glaze.deep, () => dish(half * 0.03));
      paint(ctx, glaze.mid, () => dish(0));
      const ring = (k: number) => ctx.ellipse(0, -h, half * k, half * k * TILT, 0, 0, TAU);
      paint(ctx, glaze.light, () => ring(1));
      if (half * shelf.unit > 14) {
        paint(ctx, glaze.mark, () => ring(0.9));
        paint(ctx, glaze.light, () => ring(0.8));
      }
      paint(ctx, glaze.deep, () => ring(0.56));
    },
  };
}

function plates(shelf: Shelf, half: number, glazes: readonly Glaze[], count: number): Piece {
  const { ctx } = shelf;
  const step = half * 0.095;
  return {
    rise: step * count + half * 0.02,
    half,
    draw: () => {
      for (let i = 0; i < count; i++) {
        const glaze = glazes[i % glazes.length];
        const y = -(i + 1) * step;
        const lip = (dy: number) => {
          ctx.moveTo(-half, y + dy);
          ctx.quadraticCurveTo(-half * 0.7, y + step * 1.05 + dy, 0, y + step * 1.35 + dy);
          ctx.quadraticCurveTo(half * 0.7, y + step * 1.05 + dy, half, y + dy);
          ctx.ellipse(0, y + dy, half, half * TILT * 0.8, 0, 0, Math.PI, true);
        };
        paint(ctx, glaze.deep, () => lip(step * 0.28));
        paint(ctx, glaze.mid, () => lip(0));
        paint(ctx, glaze.light, () => ctx.ellipse(0, y, half, half * TILT * 0.8, 0, 0, TAU));
        paint(ctx, i === count - 1 ? glaze.mid : glaze.deep, () => ctx.ellipse(0, y, half * 0.9, half * TILT * 0.68, 0, 0, TAU));
      }
    },
  };
}

function cup(shelf: Shelf, half: number, glaze: Glaze, rand: Rand, top: boolean): Piece {
  const { ctx, tea, unit } = shelf;
  const [kind, tall, side, handle, upside, tag, spoon] = Array.from({ length: 7 }, rand);
  const own = forkRand(rand);
  const profile = pick(CUPS, kind);
  const h = half * (1.02 + tall * 0.42) * (profile === CUPS[1] ? 1.12 : 1);
  const shape: Turned = { ctx, profile, half, h, glaze };
  const face = side < 0.5 ? -1 : 1;
  const flipped = !top && upside < 0.16;
  return {
    rise: h - half * 0.02,
    half,
    draw: () => {
      ctx.save();
      if (flipped) {
        ctx.translate(0, -h);
        ctx.scale(1, -1);
      }
      ctx.save();
      ctx.scale(face, 1);
      const [hTop, hBottom] = [-h * 0.8, -h * 0.3];
      const x = radiusAt(profile, 0.55) * half * 0.94;
      for (const [color, width] of [[glaze.deep, 0.17], [glaze.mid, 0.11]] as const) stroke(ctx, color, half * width, () => handlePath(ctx, Math.floor(handle * 4), x, hTop, hBottom, half * 0.56));
      ctx.restore();
      if (top && spoon < 0.5) drawSpoon(shelf, half, h, -face);
      drawBody(shape, shelf, own);
      if (flipped) {
        // Seen from above, an upturned cup shows its foot.
        const r = radiusAt(profile, 0) * half;
        paint(ctx, glaze.light, () => ctx.ellipse(0, 0, r, r * TILT, 0, 0, TAU));
        paint(ctx, glaze.mid, () => ctx.ellipse(0, 0, r * 0.78, r * 0.78 * TILT, 0, 0, TAU));
      } else drawOpening(shape, tea);
      if (!flipped && !shelf.plain && tag < 0.3 && half * unit > 12) {
        // The label of a tea bag hangs over the rim.
        const tx = -face * half * 0.42;
        const ty = -h + half * TILT * 0.9;
        stroke(ctx, glaze.accent, half * 0.025, () => {
          ctx.moveTo(tx, ty);
          ctx.quadraticCurveTo(tx - face * half * 0.06, ty + h * 0.2, tx, ty + h * 0.32);
        });
        ctx.save();
        ctx.translate(tx, ty + h * 0.3);
        ctx.rotate(face * 0.14);
        paint(ctx, glaze.accent, () => ctx.roundRect(-half * 0.13, 0, half * 0.26, half * 0.3, half * 0.03));
        paint(ctx, contrastingColor(glaze.accent, [glaze.light, glaze.deep], 1.5), () => ctx.arc(0, half * 0.16, half * 0.06, 0, TAU));
        ctx.restore();
      }
      ctx.restore();
    },
  };
}

function drawSpoon({ ctx, metal }: Shelf, half: number, h: number, side: number) {
  ctx.save();
  ctx.translate(side * half * 0.3, -h);
  ctx.rotate(side * 0.5);
  paint(ctx, metal.deep, () => ctx.roundRect(-half * 0.045, -half * 0.98, half * 0.09, half * 1.05, half * 0.04));
  paint(ctx, metal.deep, () => ctx.ellipse(0, -half * 1.02, half * 0.1, half * 0.15, 0, 0, TAU));
  paint(ctx, metal.light, () => ctx.ellipse(-half * 0.01, -half * 1.02, half * 0.06, half * 0.1, 0, 0, TAU));
  ctx.restore();
}

/** Bowls that stand in each other, so only their rims show. */
function bowls(shelf: Shelf, half: number, glazes: readonly Glaze[], rand: Rand, count: number): Piece {
  const h = half * 0.74;
  const step = h * 0.3;
  const streams = Array.from({ length: count }, () => forkRand(rand));
  return {
    rise: h + step * (count - 1) - half * 0.03,
    half,
    draw: () => {
      for (let i = count - 1; i >= 0; i--) {
        shelf.ctx.save();
        shelf.ctx.translate(0, -i * step);
        const shape: Turned = { ctx: shelf.ctx, profile: BOWL, half, h, glaze: glazes[i % glazes.length] };
        drawBody(shape, shelf, streams[i]);
        drawOpening(shape, null);
        shelf.ctx.restore();
      }
    },
  };
}

function pot(shelf: Shelf, half: number, glaze: Glaze, rand: Rand): Piece {
  const { ctx } = shelf;
  const [kind, tall, side, spout, handle, knob] = Array.from({ length: 6 }, rand);
  const own = forkRand(rand);
  const profile = pick(POTS, kind);
  const h = half * (1.16 + tall * 0.3);
  const shape: Turned = { ctx, profile, half, h, glaze };
  const face = side < 0.5 ? -1 : 1;
  const lid = half * radiusAt(profile, 1);
  const lidTone = contrastingColor(shelf.bg, [glaze.mark, glaze.accent, glaze.deep], shelf.plain ? 1 : 1.4);
  const knobTone = contrastingColor(shelf.bg, [lidTone === glaze.accent ? glaze.mid : glaze.accent, glaze.deep], shelf.plain ? 1 : 1.4);
  const cap = lid * 0.62;
  return {
    rise: h + cap + half * 0.17,
    half: half * 1.3,
    draw: () => {
      ctx.save();
      ctx.scale(face, 1);
      // Handle on the left, or a hoop over the lid.
      const hoop = handle > 0.76;
      for (const [color, width] of [[glaze.deep, 0.17], [glaze.mid, 0.105]] as const) {
        stroke(ctx, color, half * width, () => {
          if (hoop) {
            ctx.moveTo(-lid * 1.2, -h * 0.94);
            ctx.bezierCurveTo(-lid * 1.7, -h - half * 1.02, lid * 1.7, -h - half * 1.02, lid * 1.2, -h * 0.94);
          } else {
            ctx.scale(-1, 1);
            handlePath(ctx, Math.floor((handle / 0.76) * 4), radiusAt(profile, 0.66) * half * 0.93, -h * 0.82, -h * 0.3, half * 0.62);
            ctx.scale(-1, 1);
          }
        });
      }
      const x = radiusAt(profile, 0.34) * half * 0.9;
      const spoutPath = () => {
        if (spout < 0.6) {
          ctx.moveTo(x, -h * 0.18);
          ctx.bezierCurveTo(x + half * 0.42, -h * 0.2, x + half * 0.28, -h * 0.72, x + half * 0.66, -h * 0.94);
          ctx.lineTo(x + half * 0.46, -h * 1.0);
          ctx.bezierCurveTo(x + half * 0.1, -h * 0.82, x + half * 0.12, -h * 0.62, x - half * 0.1, -h * 0.56);
        } else {
          ctx.moveTo(x, -h * 0.34);
          ctx.quadraticCurveTo(x + half * 0.32, -h * 0.52, x + half * 0.52, -h * 0.9);
          ctx.lineTo(x + half * 0.28, -h * 0.94);
          ctx.quadraticCurveTo(x + half * 0.12, -h * 0.76, x - half * 0.1, -h * 0.72);
        }
        ctx.closePath();
      };
      stroke(ctx, glaze.deep, half * 0.05, spoutPath);
      paint(ctx, glaze.mid, spoutPath);
      ctx.restore();
      drawBody(shape, shelf, own);
      // Lid and knob.
      const dome = () => {
        ctx.moveTo(-lid * 1.02, -h);
        ctx.bezierCurveTo(-lid * 0.9, -h - cap * 0.9, -lid * 0.4, -h - cap, 0, -h - cap);
        ctx.bezierCurveTo(lid * 0.4, -h - cap, lid * 0.9, -h - cap * 0.9, lid * 1.02, -h);
        ctx.ellipse(0, -h, lid * 1.02, lid * TILT * 1.1, 0, 0, Math.PI);
      };
      paint(ctx, glaze.deep, () => ctx.ellipse(0, -h + half * 0.03, lid * 1.06, lid * TILT * 1.3, 0, 0, TAU));
      paint(ctx, lidTone, dome);
      const ball = half * 0.1;
      paint(ctx, knobTone, () => {
        if (knob < 0.6) ctx.arc(0, -h - cap - ball * 0.7, ball, 0, TAU);
        else ctx.roundRect(-ball * 1.1, -h - cap - ball * 1.5, ball * 2.2, ball * 1.7, ball * 0.4);
      });
    },
  };
}

/** A small jug or a sugar bowl for the very top. */
function sugarBowl(shelf: Shelf, half: number, glaze: Glaze, rand: Rand): Piece {
  const { ctx } = shelf;
  const own = forkRand(rand);
  const profile = CUPS[3];
  const h = half * 0.92;
  const shape: Turned = { ctx, profile, half, h, glaze };
  return {
    rise: h * 1.6,
    half: half * 1.3,
    draw: () => {
      const x = radiusAt(profile, 0.6) * half * 0.94;
      for (const face of [-1, 1]) {
        ctx.save();
        ctx.scale(face, 1);
        for (const [color, width] of [[glaze.deep, 0.16], [glaze.mid, 0.1]] as const) stroke(ctx, color, half * width, () => handlePath(ctx, 0, x, -h * 0.82, -h * 0.42, half * 0.36));
        ctx.restore();
      }
      drawBody(shape, shelf, own);
      drawOpening(shape, null);
      const r = radiusAt(profile, 1) * half;
      const lidTone = contrastingColor(shelf.bg, [glaze.mark, glaze.accent, glaze.deep], 1.4);
      paint(ctx, lidTone, () => {
        ctx.moveTo(-r * 0.9, -h);
        ctx.bezierCurveTo(-r * 0.7, -h - r * 0.62, r * 0.7, -h - r * 0.62, r * 0.9, -h);
        ctx.ellipse(0, -h, r * 0.9, r * TILT, 0, 0, Math.PI);
      });
      paint(ctx, lidTone === glaze.accent ? glaze.mid : glaze.accent, () => ctx.arc(0, -h - r * 0.55, r * 0.14, 0, TAU));
    },
  };
}

/** Two or three curls of steam that start at (0, 0). */
function drawSteam({ ctx, steam, unit }: Shelf, height: number, rand: Rand) {
  const count = rand() < 0.5 ? 2 : 3;
  for (let i = 0; i < count; i++) {
    const [grow, bend, curl] = [0.7 + rand() * 0.4, rand() < 0.5 ? -1 : 1, rand()];
    const x = (i - (count - 1) / 2) * height * 0.26;
    const h = height * grow;
    stroke(ctx, steam, Math.max(height * 0.045, 1.1 / unit), () => {
      ctx.moveTo(x, 0);
      ctx.bezierCurveTo(x + bend * h * 0.2, -h * 0.22, x - bend * h * 0.2, -h * 0.42, x, -h * 0.62);
      ctx.bezierCurveTo(x + bend * h * 0.16, -h * 0.78, x + bend * h * 0.26, -h * (0.96 + curl * 0.05), x + bend * h * 0.08, -h * 0.98);
      ctx.bezierCurveTo(x - bend * h * 0.04, -h * 0.98, x - bend * h * 0.02, -h * 0.84, x + bend * h * 0.07, -h * 0.86);
    });
  }
}

interface Tower {
  x: number;
  y: number;
  height: number;
  scale: number;
  wobble: number;
}

/** Pile up china until the tower is high enough, and finish it with something special. */
function drawTower(shelf: Shelf, glazes: readonly Glaze[], { x, y, height, scale, wobble }: Tower, rand: Rand) {
  const { ctx } = shelf;
  let last = Math.floor(rand() * glazes.length);
  const next = () => {
    last = (last + 1 + Math.floor(rand() * Math.max(1, glazes.length - 1))) % glazes.length;
    return glazes[last];
  };
  const [ending, wide] = [rand(), 0.98 + rand() * 0.1];
  const end = scale * (ending < 0.4 ? 0.31 : 0.22);
  let [px, py, tilt] = [x, y, 0];
  const stand = (piece: Piece, slide: number) => {
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(tilt);
    ctx.translate(slide, 0);
    piece.draw();
    ctx.restore();
    px += Math.cos(tilt) * slide + Math.sin(tilt) * piece.rise;
    py += Math.sin(tilt) * slide - Math.cos(tilt) * piece.rise;
  };
  const step = (piece: Piece) => {
    const [lean, slip] = [rand() * 2 - 1, rand() * 2 - 1];
    stand(piece, slip * scale * 0.026 * wobble);
    // Lean back towards the foot of the tower, or it would never have stood.
    tilt = Math.max(-0.2, Math.min(0.2, tilt * 0.4 + lean * 0.13 * wobble - ((px - x) / scale) * 0.55));
  };
  const size = () => scale * (0.108 + rand() * 0.032) * wide;
  if (rand() < 0.45) step(plates(shelf, scale * 0.185, [next(), next()], 2 + Math.floor(rand() * 3)));
  else step(saucer(shelf, scale * 0.178, next()));
  const room = () => height - end - (y - py);
  for (let i = 0; i < 90 && room() > scale * 0.1; i++) {
    const roll = rand();
    // A teapot needs more room than a cup.
    const kind = roll > 0.9 && room() < scale * 0.3 ? roll - 0.9 : roll;
    if (kind < 0.62) {
      step(cup(shelf, size(), next(), rand, false));
      step(saucer(shelf, size() * 1.5, next()));
    } else if (kind < 0.78) {
      step(bowls(shelf, size() * 1.18, [next(), next(), next()], rand, 2 + Math.floor(rand() * 2)));
      step(saucer(shelf, size() * 1.45, next()));
    } else if (kind < 0.9) {
      step(cup(shelf, size(), next(), rand, false));
      step(plates(shelf, size() * 1.5, [next(), next()], 2 + Math.floor(rand() * 2)));
    } else step(pot(shelf, size() * 1.22, next(), rand));
  }
  const steam = forkRand(rand);
  if (ending < 0.4) step(pot(shelf, size() * 1.3, next(), rand));
  else if (ending < 0.52) step(sugarBowl(shelf, size(), next(), rand));
  else {
    step(cup(shelf, size(), next(), rand, true));
    if (!shelf.plain) {
      ctx.save();
      ctx.translate(px, py - scale * 0.03);
      drawSteam(shelf, scale * 0.2, steam);
      ctx.restore();
    }
  }
}

// ── Things on the table ─────────────────────────────────────────────────────

function drawTreat(shelf: Shelf, glazes: readonly Glaze[], size: number, rand: Rand) {
  const { ctx } = shelf;
  const [kind, tone, second] = [rand(), pick(glazes, rand()), pick(glazes, rand())];
  if (kind < 0.36) {
    // Macarons.
    for (const [mx, my] of kind < 0.2 ? [[-0.55, 0], [0.55, 0], [0, -0.66]] : [[0, 0]]) {
      ctx.save();
      ctx.translate(mx * size, my * size);
      paint(ctx, tone.mid, () => ctx.roundRect(-size * 0.5, -size * 0.24, size, size * 0.24, size * 0.1));
      paint(ctx, second.light, () => ctx.roundRect(-size * 0.46, -size * 0.38, size * 0.92, size * 0.2, size * 0.05));
      paint(ctx, tone.mid, () => {
        ctx.moveTo(-size * 0.5, -size * 0.36);
        ctx.bezierCurveTo(-size * 0.5, -size * 0.74, size * 0.5, -size * 0.74, size * 0.5, -size * 0.36);
        ctx.closePath();
      });
      ctx.restore();
    }
  } else if (kind < 0.68) {
    // Sugar cubes.
    for (const [cx, cy] of [[-0.42, 0], [0.36, 0], [0, -0.62]]) {
      paint(ctx, shelf.metal.light, () => ctx.rect((cx - 0.31) * size, (cy - 0.62) * size, size * 0.62, size * 0.62));
      paint(ctx, shelf.metal.deep, () => ctx.rect((cx + 0.16) * size, (cy - 0.62) * size, size * 0.15, size * 0.62));
    }
  } else {
    // A cupcake.
    paint(ctx, second.mid, () => {
      ctx.moveTo(-size * 0.62, -size * 0.7);
      ctx.lineTo(size * 0.62, -size * 0.7);
      ctx.lineTo(size * 0.44, 0);
      ctx.lineTo(-size * 0.44, 0);
    });
    stroke(ctx, second.deep, size * 0.07, () => {
      for (const i of [-1.5, -0.5, 0.5, 1.5]) {
        ctx.moveTo(i * size * 0.28, -size * 0.66);
        ctx.lineTo(i * size * 0.21, -size * 0.04);
      }
    });
    for (const [y, half, color] of [[-0.76, 0.74, tone.deep], [-0.8, 0.74, tone.mid], [-1.06, 0.54, tone.light], [-1.3, 0.32, tone.mid]] as const) {
      paint(ctx, color, () => ctx.ellipse(0, y * size, half * size, size * 0.2, -0.08, 0, TAU));
    }
    paint(ctx, second.accent, () => ctx.arc(0, -size * 1.52, size * 0.15, 0, TAU));
  }
}

// scheme-mode: semantic — china from fgColors and a pale porcelain, faded towers behind from bg mixes
export const teacupStackTowers: PatternGenerator = {
  name: 'teacup-stack-towers',
  displayName: 'Teacup Stack Towers',
  description:
    'Wobbly towers of teacups, saucers, bowls, plates and teapots piled up on a tea table, painted with bands, dots, checks and flowers, with steam curls, spoons and tea bags. Tea party, porcelain, whimsical.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cupSize = getParam(options, paramDefs, 'cupSize');
    const wobble = getParam(options, paramDefs, 'wobble');
    const decoration = getParam(options, paramDefs, 'decoration');
    const granularity = getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.5);
    const pool = withoutColor(visible.length > 0 ? visible : fgColors, bg);
    const few = pool.length < 4 ? pool.flatMap((color) => [lerpColor(color, bg, 0.32), lerpColor(color, bg, 0.56)]) : [];
    const colors = [...pool, ...few];
    const green = nearestHue(pool, 135);
    const glazeOf = (color: string, i: number): Glaze => {
      const base = contrastRatio(color, ink) < 1.4 ? lerpColor(color, pale, 0.14) : color;
      const others = [...colors.slice(i + 1), ...colors.slice(0, i)];
      const mark = contrastingColor(base, [...(i % 2 ? [pale] : []), ...others, pale, ink], 1.9);
      const accent = contrastingColor(base, [...withoutColor(others, mark).reverse(), pale, ink], 1.7);
      return { mid: base, light: lerpColor(base, pale, 0.55), deep: lerpColor(base, ink, 0.45), mark, accent };
    };
    // Porcelain: nearly white, but never lost on a light background.
    const porcelain = contrastRatio(pale, bg) < 1.3 ? colors.slice(0, 2).map((color) => lerpColor(pale, color, 0.17)) : [pale];
    const glazes = [...colors, ...porcelain].map(glazeOf);

    const { width, height } = enterVisibleFrame(ctx, options);
    const unit = Math.min(width, height) / granularity;
    const [w, h] = [width / unit, height / unit];
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.clip();
    ctx.scale(unit, unit);
    const place = forkPlaces(rand);
    const table = glazes[Math.floor(place(0)() * pool.length)];
    const metalTone = lerpColor(bg, contrastingColor(bg, [ink, pale], 3), 0.42);
    const front: Shelf = {
      ctx,
      bg,
      tea: lerpColor(nearestHue(pool, 28), ink, 0.35),
      steam: lerpColor(bg, contrastingColor(bg, [ink, pale], 3), 0.3),
      leaf: green,
      metal: { mid: metalTone, light: lerpColor(metalTone, pale, 0.6), deep: metalTone, mark: pale, accent: pale },
      decoration,
      unit,
      plain: false,
    };
    const fade = (color: string) => lerpColor(color, bg, 0.76);
    const faded = glazes.map((glaze): Glaze => ({ mid: fade(glaze.mid), light: fade(glaze.light), deep: fade(glaze.deep), mark: fade(glaze.mark), accent: fade(glaze.accent) }));

    const pitch = 0.37 * cupSize;
    const count = Math.ceil(w / 2 / pitch) + 1;
    const surface = 0.075;
    const towers = (row: number, scale: number, base: number, low: number, shift: number) => {
      const list: { tower: Tower; random: Rand }[] = [];
      for (let i = -count; i <= count; i++) {
        const random = place(row, i);
        const [dx, tall, near] = [random(), random(), random()];
        const room = h - base;
        // Neighbours alternate between high and low, so the skyline moves.
        const share = ((i & 1) === 0 ? 0.66 : low) + tall * 0.24;
        list.push({
          tower: { x: w / 2 + (i + shift + (dx - 0.5) * 0.16) * pitch, y: h - base + near * 0.016, height: room * Math.min(0.92, share), scale: cupSize * scale, wobble },
          random,
        });
      }
      return list;
    };
    for (const { tower, random } of towers(1, 0.8, surface, 0.5, 0.5)) drawTower({ ...front, tea: fade(front.tea), leaf: fade(green), plain: true }, faded, tower, random);

    paint(ctx, table.mid, () => ctx.rect(-0.1, h - surface, w + 0.2, 0.2));
    paint(ctx, table.light, () => ctx.rect(-0.1, h - surface, w + 0.2, 0.008));
    paint(ctx, table.mark, () => {
      const step = 0.05;
      for (let i = 0; i * step < w / 2 + step; i++) {
        for (const side of [-1, 1]) {
          const x = w / 2 + side * (i + 0.5) * step;
          ctx.moveTo(x + 0.007, h - 0.018);
          ctx.arc(x, h - 0.018, 0.007, 0, TAU);
        }
      }
    });
    const shade = lerpColor(table.mid, ink, 0.3);
    const list = towers(2, 1, surface - 0.03, 0.4, 0);
    for (const { tower, random } of list) {
      paint(ctx, shade, () => ctx.ellipse(tower.x + 0.02, tower.y, 0.15 * cupSize, 0.014, 0, 0, TAU));
      drawTower(front, glazes, tower, random);
    }
    list.forEach(({ tower }, i) => {
      const random = place(3, i - count);
      if (random() > 0.62) return;
      ctx.save();
      ctx.translate(tower.x + pitch * (0.47 + random() * 0.06), h - 0.03);
      drawTreat(front, glazes, 0.05 * cupSize, random);
      ctx.restore();
    });
    ctx.restore();
  },
};
