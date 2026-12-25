import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, traceClosedPath, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'windowSize', label: 'Window Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'opened', label: 'Opened Doors (few to all)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'snowfall', label: 'Snowfall', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.8 }),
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
  snow: string;
  gold: string;
  leaf: string;
  colors: string[];
  shadow: string;
  /** Share of snow, from the control. */
  frost: number;
  /** Pixels in one unit. */
  px: number;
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

function box(ctx: Ctx, x: number, y: number, w: number, h: number, color: string, r = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function star(ctx: Ctx, x: number, y: number, r: number, color: string, tips = 5, inner = 0.45) {
  poly(ctx, color, Array.from({ length: tips * 2 }, (_, i): Dot => {
    const a = -Math.PI / 2 + (i / (tips * 2)) * TAU;
    const d = i % 2 ? r * inner : r;
    return [x + Math.cos(a) * d, y + Math.sin(a) * d];
  }));
}

/** Snow that lies on a ledge from `x0` to `x1` and bulges over it. */
function snowOn(ctx: Ctx, x0: number, x1: number, y: number, height: number, paint: Paint, rand: Rand) {
  const h = height * (0.45 + 0.75 * paint.frost);
  const count = Math.max(2, Math.round((x1 - x0) / (height * 2.9)));
  const bumps = rolls(rand, count * 2);
  const path = (dy: number) => {
    ctx.beginPath();
    ctx.moveTo(x0 - h * 0.2, y + dy);
    for (let i = 0; i < count; i++) {
      const [a, b] = [lerp(x0, x1, i / count), lerp(x0, x1, (i + 1) / count)];
      const top = y - h * (0.75 + bumps[i] * 0.5);
      ctx.bezierCurveTo(a, top + dy, b, top + dy, i === count - 1 ? x1 + h * 0.2 : b, i === count - 1 ? y + dy : y - h * 0.62 + dy);
    }
    for (let i = count - 1; i >= 0; i--) {
      const [a, b] = [lerp(x0, x1, i / count), lerp(x0, x1, (i + 1) / count)];
      const low = y + h * (0.12 + bumps[count + i] ** 2 * 0.6);
      ctx.bezierCurveTo(b, low + dy, a, low + dy, i === 0 ? x0 - h * 0.2 : a, i === 0 ? y + dy : y + h * 0.1 + dy);
    }
    ctx.closePath();
  };
  path(h * 0.16);
  ctx.fillStyle = paint.shadow;
  ctx.fill();
  path(0);
  ctx.fillStyle = paint.snow;
  ctx.fill();
}

// ── Surprises: a lit room 1 wide with its floor at y = 0 ────────────────────

interface Room {
  /** Three strong colours that stand out from the lit wall. */
  a: string;
  b: string;
  c: string;
  dark: string;
  light: string;
  gold: string;
  leaf: string;
  wood: string;
}

type Surprise = (ctx: Ctx, room: Room, rand: Rand) => void;

const eye = (ctx: Ctx, x: number, y: number, r: number, room: Room) => {
  disc(ctx, x, y, r, r, room.dark);
  disc(ctx, x - r * 0.3, y - r * 0.35, r * 0.32, r * 0.32, room.light);
};

const robin: Surprise = (ctx, r) => {
  line(ctx, r.wood, 0.05, [[-0.44, -0.12], [0.44, -0.16]]);
  for (const [x, y, t] of [[-0.34, -0.19, -0.5], [0.34, -0.23, 0.6], [0.4, -0.1, 1.9]]) disc(ctx, x, y, 0.09, 0.035, r.leaf, t);
  poly(ctx, r.wood, [[-0.24, -0.34], [-0.5, -0.26], [-0.48, -0.36], [-0.24, -0.46]]);
  soft(ctx, r.wood, [[-0.3, -0.38], [-0.16, -0.6], [0.04, -0.78], [0.22, -0.72], [0.26, -0.5], [0.14, -0.24], [-0.1, -0.2]]);
  soft(ctx, r.a, [[0.1, -0.74], [0.25, -0.7], [0.28, -0.48], [0.16, -0.26], [0.02, -0.3], [0.02, -0.56]]);
  soft(ctx, r.light, [[0.12, -0.26], [0.04, -0.34], [-0.1, -0.24], [0, -0.19]]);
  soft(ctx, r.dark, [[-0.3, -0.36], [-0.14, -0.54], [0, -0.5], [-0.02, -0.34], [-0.16, -0.28]]);
  poly(ctx, r.gold, [[0.23, -0.66], [0.38, -0.61], [0.24, -0.57]]);
  eye(ctx, 0.14, -0.66, 0.035, r);
  for (const x of [-0.02, 0.07]) line(ctx, r.dark, 0.02, [[x, -0.21], [x + 0.01, -0.14]]);
};

const cake: Surprise = (ctx, r) => {
  disc(ctx, 0, -0.03, 0.42, 0.04, r.wood);
  for (const [w, y, h, color] of [[0.36, -0.04, 0.24, r.a], [0.26, -0.28, 0.2, r.b], [0.15, -0.48, 0.15, r.a]] as const) {
    box(ctx, -w, y - h, w * 2, h, color, 0.03);
    ctx.fillStyle = r.light;
    ctx.beginPath();
    ctx.moveTo(-w - 0.015, y - h + 0.03);
    ctx.lineTo(-w - 0.015, y - h - 0.015);
    ctx.lineTo(w + 0.015, y - h - 0.015);
    ctx.lineTo(w + 0.015, y - h + 0.03);
    const n = Math.round(w * 14);
    for (let i = n - 1; i >= 0; i--) ctx.arc(-w + ((i + 0.5) / n) * w * 2, y - h + 0.035, w / n, 0, Math.PI);
    ctx.fill();
  }
  for (const x of [-0.08, 0, 0.08]) {
    line(ctx, r.c, 0.026, [[x, -0.65], [x, -0.76]], 'butt');
    disc(ctx, x, -0.795, 0.018, 0.034, r.gold);
  }
};

const comet: Surprise = (ctx, r) => {
  box(ctx, -0.6, -1.5, 1.2, 1.5, r.dark);
  for (const [i, [w, tint]] of ([[0.3, 0.35], [0.2, 0.6], [0.1, 0.9]] as const).entries()) {
    poly(ctx, lerpColor(r.dark, i === 1 ? r.gold : r.light, tint), [[0.16 - w * 0.5, -0.5 - w * 0.55], [0.16 + w * 0.45, -0.5 + w * 0.5], [-0.62, -0.98 - i * 0.05]]);
  }
  star(ctx, 0.17, -0.48, 0.2, r.gold, 6, 0.5);
  star(ctx, 0.17, -0.48, 0.12, r.light, 6, 0.5);
  for (const [x, y, s] of [[-0.32, -0.3, 0.035], [0.32, -0.88, 0.045], [0.02, -0.14, 0.03], [-0.36, -0.62, 0.025], [0.38, -0.2, 0.025]]) star(ctx, x, y, s, r.light, 4, 0.35);
};

const bear: Surprise = (ctx, r, rand) => {
  const snore = rand();
  box(ctx, -0.72, -0.12, 1.44, 0.12, r.b, 0.05);
  soft(ctx, r.wood, [[-0.56, -0.1], [-0.52, -0.42], [-0.2, -0.62], [0.2, -0.52], [0.36, -0.28], [0.32, -0.08]]);
  soft(ctx, r.a, [[-0.6, -0.08], [-0.56, -0.4], [-0.24, -0.6], [0.04, -0.52], [0.06, -0.08]]);
  for (const [x, y] of [[-0.4, -0.3], [-0.2, -0.42], [-0.14, -0.2], [-0.3, -0.14]]) star(ctx, x, y, 0.045, r.light);
  disc(ctx, 0.2, -0.45, 0.075, 0.075, r.wood);
  disc(ctx, 0.2, -0.45, 0.04, 0.04, lerpColor(r.wood, r.light, 0.4));
  disc(ctx, 0.36, -0.25, 0.23, 0.19, r.wood);
  disc(ctx, 0.5, -0.19, 0.11, 0.085, lerpColor(r.wood, r.light, 0.5));
  disc(ctx, 0.57, -0.23, 0.036, 0.028, r.dark);
  ctx.strokeStyle = r.dark;
  ctx.lineWidth = 0.02;
  ctx.beginPath();
  ctx.arc(0.36, -0.29, 0.042, 0.2, Math.PI - 0.2);
  ctx.stroke();
  soft(ctx, r.c, [[0.2, -0.4], [0.36, -0.46], [0.44, -0.4], [0.3, -0.62], [0.08, -0.72 - snore * 0.03]]);
  disc(ctx, 0.07, -0.72, 0.05, 0.05, r.light);
};

/** Three mice with a tuba, a trumpet and a drum. */
const band: Surprise = (ctx, r) => {
  for (const [i, x] of [-0.46, 0, 0.46].entries()) {
    const coat = [r.a, r.b, r.c][i];
    const fur = lerpColor(r.wood, r.light, 0.35);
    line(ctx, r.dark, 0.05, [[x - 0.05, -0.1], [x - 0.05, -0.015]]);
    line(ctx, r.dark, 0.05, [[x + 0.05, -0.1], [x + 0.05, -0.015]]);
    soft(ctx, coat, [[x - 0.13, -0.08], [x - 0.1, -0.34], [x, -0.42], [x + 0.1, -0.34], [x + 0.13, -0.08]]);
    for (const y of [-0.3, -0.2]) disc(ctx, x, y, 0.017, 0.017, r.gold);
    for (const s of [-1, 1]) {
      disc(ctx, x + s * 0.095, -0.61, 0.066, 0.07, fur);
      disc(ctx, x + s * 0.095, -0.61, 0.036, 0.04, lerpColor(fur, r.a, 0.4));
    }
    disc(ctx, x, -0.5, 0.115, 0.105, fur);
    box(ctx, x - 0.075, -0.68, 0.15, 0.09, coat, 0.015);
    box(ctx, x - 0.09, -0.61, 0.18, 0.024, r.dark, 0.01);
    for (const s of [-1, 1]) disc(ctx, x + s * 0.042, -0.52, 0.014, 0.018, r.dark);
    if (i === 0) {
      ctx.strokeStyle = r.gold;
      ctx.lineWidth = 0.055;
      ctx.beginPath();
      ctx.ellipse(x + 0.02, -0.25, 0.115, 0.13, 0, 0, TAU);
      ctx.stroke();
      line(ctx, r.gold, 0.05, [[x + 0.135, -0.28], [x + 0.15, -0.56]]);
      poly(ctx, r.gold, [[x + 0.12, -0.52], [x + 0.18, -0.52], [x + 0.27, -0.73], [x + 0.03, -0.73]]);
      disc(ctx, x + 0.15, -0.73, 0.12, 0.03, lerpColor(r.gold, r.dark, 0.35));
    } else if (i === 1) {
      line(ctx, r.gold, 0.036, [[x + 0.02, -0.45], [x + 0.24, -0.41]]);
      poly(ctx, r.gold, [[x + 0.2, -0.45], [x + 0.36, -0.5], [x + 0.35, -0.28], [x + 0.2, -0.38]]);
      line(ctx, coat, 0.055, [[x + 0.08, -0.32], [x + 0.13, -0.42]]);
    } else {
      box(ctx, x - 0.15, -0.28, 0.3, 0.19, r.light, 0.02);
      box(ctx, x - 0.16, -0.3, 0.32, 0.035, r.a, 0.01);
      box(ctx, x - 0.16, -0.11, 0.32, 0.035, r.a, 0.01);
      line(ctx, r.dark, 0.012, [[x - 0.14, -0.27], [x - 0.07, -0.11], [x, -0.27], [x + 0.07, -0.11], [x + 0.14, -0.27]]);
      for (const s of [-1, 1]) line(ctx, r.wood, 0.024, [[x + s * 0.17, -0.42], [x + s * 0.05, -0.31]]);
    }
  }
};

const candle: Surprise = (ctx, r) => {
  disc(ctx, 0, -0.78, 0.34, 0.34, withAlpha(r.gold, 0.28));
  disc(ctx, 0, -0.05, 0.32, 0.055, r.gold);
  ctx.strokeStyle = r.gold;
  ctx.lineWidth = 0.04;
  ctx.beginPath();
  ctx.arc(0.31, -0.12, 0.075, 0, TAU);
  ctx.stroke();
  box(ctx, -0.1, -0.58, 0.2, 0.54, r.a, 0.03);
  soft(ctx, r.light, [[-0.11, -0.58], [0, -0.62], [0.11, -0.58], [0.1, -0.42], [0.05, -0.5], [-0.02, -0.34], [-0.08, -0.48]]);
  line(ctx, r.dark, 0.018, [[0, -0.6], [0, -0.66]]);
  soft(ctx, r.gold, [[0, -0.64], [-0.075, -0.74], [0, -0.95], [0.075, -0.74]]);
  soft(ctx, r.light, [[0, -0.66], [-0.036, -0.73], [0, -0.83], [0.036, -0.73]]);
  for (const s of [-1, 1]) {
    disc(ctx, s * 0.2, -0.1, 0.13, 0.045, r.leaf, s * 0.35);
    disc(ctx, s * 0.09, -0.09, 0.035, 0.035, r.c);
  }
};

const fir: Surprise = (ctx, r) => {
  box(ctx, -0.13, -0.16, 0.26, 0.16, r.a, 0.02);
  box(ctx, -0.035, -0.24, 0.07, 0.1, r.wood);
  for (const [y, w, h] of [[-0.2, 0.36, 0.34], [-0.42, 0.28, 0.3], [-0.62, 0.19, 0.28]]) {
    poly(ctx, lerpColor(r.leaf, r.dark, 0.25), [[-w, y], [0, y - h], [w, y]]);
    poly(ctx, r.leaf, [[-w, y - 0.012], [0, y - h], [w * 0.55, y - 0.012]]);
  }
  for (const [y, w] of [[-0.3, 0.24], [-0.52, 0.17]]) line(ctx, r.gold, 0.02, [[-w, y], [-w * 0.3, y + 0.05], [w * 0.4, y + 0.04], [w, y - 0.03]]);
  for (const [i, [x, y]] of [[-0.2, -0.23], [0.02, -0.26], [0.2, -0.24], [-0.1, -0.44], [0.12, -0.46], [0, -0.66]].entries()) disc(ctx, x, y, 0.036, 0.036, [r.a, r.light, r.c][i % 3]);
  star(ctx, 0, -0.91, 0.1, r.gold);
};

const snowman: Surprise = (ctx, r) => {
  const cool = lerpColor(r.light, r.dark, 0.16);
  disc(ctx, 0.02, -0.21, 0.27, 0.22, cool);
  disc(ctx, 0, -0.22, 0.26, 0.215, r.light);
  disc(ctx, 0.015, -0.52, 0.185, 0.165, cool);
  disc(ctx, 0, -0.53, 0.175, 0.16, r.light);
  for (const s of [-1, 1]) line(ctx, r.wood, 0.024, [[s * 0.22, -0.33], [s * 0.4, -0.5], [s * 0.43, -0.6]]);
  box(ctx, -0.2, -0.7, 0.4, 0.045, r.dark, 0.015);
  box(ctx, -0.125, -0.92, 0.25, 0.24, r.dark, 0.02);
  box(ctx, -0.125, -0.76, 0.25, 0.05, r.a);
  line(ctx, r.a, 0.075, [[-0.14, -0.4], [0, -0.37], [0.14, -0.4]]);
  line(ctx, r.a, 0.07, [[0.1, -0.38], [0.14, -0.2]]);
  for (const x of [-0.065, 0.065]) disc(ctx, x, -0.57, 0.02, 0.022, r.dark);
  poly(ctx, r.c, [[-0.01, -0.535], [-0.01, -0.49], [0.17, -0.5]]);
  for (const y of [-0.29, -0.2, -0.11]) disc(ctx, 0, y, 0.02, 0.02, r.dark);
};

const drummer: Surprise = (ctx, r) => {
  // Wooden toy guard with a painted coat.
  const face = lerpColor(r.light, r.wood, 0.22);
  box(ctx, -0.2, -0.05, 0.4, 0.05, r.leaf, 0.01);
  for (const x of [-0.12, 0.02]) box(ctx, x, -0.25, 0.1, 0.21, r.light);
  for (const x of [-0.13, 0.01]) box(ctx, x, -0.12, 0.12, 0.08, r.dark, 0.015);
  box(ctx, -0.16, -0.52, 0.32, 0.29, r.a, 0.03);
  for (const s of [-1, 1]) {
    line(ctx, r.a, 0.085, [[s * 0.18, -0.47], [s * 0.2, -0.29]]);
    disc(ctx, s * 0.2, -0.25, 0.045, 0.045, r.light);
    box(ctx, s * 0.18 - 0.055, -0.54, 0.11, 0.04, r.gold, 0.01);
  }
  line(ctx, r.light, 0.036, [[-0.14, -0.5], [0.14, -0.26]], 'butt');
  for (const y of [-0.46, -0.38, -0.3]) disc(ctx, 0, y, 0.016, 0.016, r.gold);
  box(ctx, -0.11, -0.74, 0.22, 0.21, face, 0.05);
  box(ctx, -0.13, -0.98, 0.26, 0.27, r.dark, 0.05);
  box(ctx, -0.14, -0.755, 0.28, 0.035, r.gold, 0.01);
  star(ctx, 0, -0.86, 0.06, r.gold);
  for (const x of [-0.045, 0.045]) disc(ctx, x, -0.665, 0.015, 0.018, r.dark);
  line(ctx, r.dark, 0.022, [[-0.055, -0.612], [0, -0.592], [0.055, -0.612]]);
};

const rockingHorse: Surprise = (ctx, r) => {
  const coat = lerpColor(r.light, r.wood, 0.12);
  ctx.strokeStyle = r.a;
  ctx.lineWidth = 0.05;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(0, -0.72, 0.69, 0.32 * Math.PI, 0.68 * Math.PI);
  ctx.stroke();
  for (const [x0, x1] of [[-0.17, -0.27], [-0.1, -0.13], [0.13, 0.16], [0.2, 0.29]]) line(ctx, coat, 0.06, [[x0, -0.32], [x1, -0.1]]);
  soft(ctx, r.c, [[-0.24, -0.46], [-0.4, -0.4], [-0.43, -0.2], [-0.34, -0.28]]);
  soft(ctx, coat, [[-0.27, -0.42], [-0.1, -0.5], [0.1, -0.48], [0.18, -0.74], [0.3, -0.8], [0.43, -0.62], [0.36, -0.56], [0.27, -0.6], [0.26, -0.36], [0.1, -0.27], [-0.2, -0.27]]);
  poly(ctx, coat, [[0.2, -0.76], [0.22, -0.88], [0.29, -0.77]]);
  soft(ctx, r.c, [[0.2, -0.8], [0.08, -0.7], [0.04, -0.52], [0.14, -0.56], [0.2, -0.7]]);
  soft(ctx, r.b, [[-0.12, -0.52], [0.05, -0.5], [0.06, -0.33], [-0.1, -0.34]]);
  line(ctx, r.a, 0.02, [[0.3, -0.74], [0.32, -0.58]]);
  line(ctx, r.a, 0.02, [[0.32, -0.63], [0.05, -0.48]]);
  disc(ctx, 0.28, -0.71, 0.018, 0.02, r.dark);
};

const teapot: Surprise = (ctx, r) => {
  disc(ctx, 0, -0.03, 0.44, 0.045, r.wood);
  ctx.strokeStyle = r.a;
  ctx.lineWidth = 0.05;
  ctx.beginPath();
  ctx.arc(-0.33, -0.29, 0.105, 0, TAU);
  ctx.stroke();
  soft(ctx, r.a, [[0.04, -0.2], [0.2, -0.3], [0.25, -0.46], [0.31, -0.45], [0.24, -0.2], [0.08, -0.1]]);
  soft(ctx, r.a, [[-0.32, -0.3], [-0.24, -0.46], [-0.08, -0.5], [0.08, -0.46], [0.16, -0.3], [0.08, -0.08], [-0.24, -0.08]]);
  soft(ctx, r.b, [[-0.2, -0.46], [-0.08, -0.56], [0.05, -0.46], [-0.08, -0.44]]);
  disc(ctx, -0.08, -0.58, 0.035, 0.035, r.gold);
  for (const [x, y] of [[-0.18, -0.3], [-0.05, -0.22], [0.05, -0.34]]) star(ctx, x, y, 0.05, r.light, 6, 0.4);
  soft(ctx, r.c, [[0.21, -0.18], [0.43, -0.18], [0.38, -0.05], [0.26, -0.05]]);
  ctx.strokeStyle = lerpColor(r.light, r.dark, 0.25);
  ctx.lineWidth = 0.026;
  for (const [x, y] of [[0.29, -0.52], [0.36, -0.24]]) {
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.bezierCurveTo(x + 0.08, y - 0.09, x - 0.07, y - 0.16, x + 0.02, y - 0.27);
    ctx.stroke();
  }
};

const present: Surprise = (ctx, r) => {
  for (const [x, y, s, c] of [[-0.24, -0.66, 0.05, r.b], [0.26, -0.72, 0.06, r.c], [0.02, -0.92, 0.045, r.a], [-0.1, -0.78, 0.035, r.c], [0.36, -0.52, 0.035, r.b]] as const) star(ctx, x, y, s, c, 4, 0.4);
  poly(ctx, withAlpha(r.gold, 0.4), [[-0.2, -0.38], [0.2, -0.38], [0.42, -1], [-0.42, -1]]);
  star(ctx, 0, -0.62, 0.15, r.gold);
  box(ctx, -0.27, -0.4, 0.54, 0.4, r.a, 0.02);
  box(ctx, -0.055, -0.4, 0.11, 0.4, r.light);
  box(ctx, -0.31, -0.44, 0.62, 0.085, lerpColor(r.a, r.dark, 0.25), 0.02);
  box(ctx, -0.055, -0.44, 0.11, 0.085, r.light);
  ctx.save();
  ctx.translate(-0.33, -0.4);
  ctx.rotate(-1.05);
  box(ctx, -0.02, -0.05, 0.4, 0.075, r.b, 0.02);
  ctx.restore();
};

const yarnCat: Surprise = (ctx, r) => {
  ctx.strokeStyle = r.wood;
  ctx.lineWidth = 0.07;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-0.2, -0.05);
  ctx.bezierCurveTo(-0.46, -0.03, -0.44, -0.32, -0.34, -0.36);
  ctx.stroke();
  soft(ctx, r.wood, [[-0.25, -0.02], [-0.25, -0.26], [-0.1, -0.52], [0.06, -0.5], [0.13, -0.24], [0.11, -0.02]]);
  soft(ctx, r.light, [[-0.04, -0.44], [0.07, -0.44], [0.09, -0.2], [-0.01, -0.12]]);
  disc(ctx, 0, -0.6, 0.165, 0.14, r.wood);
  poly(ctx, r.wood, [[-0.16, -0.62], [-0.155, -0.82], [-0.02, -0.71]]);
  poly(ctx, r.wood, [[0.16, -0.62], [0.155, -0.82], [0.02, -0.71]]);
  for (const s of [-1, 1]) {
    disc(ctx, s * 0.062, -0.61, 0.031, 0.035, r.gold);
    disc(ctx, s * 0.062, -0.61, 0.011, 0.03, r.dark);
  }
  poly(ctx, r.a, [[-0.02, -0.565], [0.02, -0.565], [0, -0.54]]);
  disc(ctx, 0.28, -0.14, 0.14, 0.14, r.b);
  ctx.strokeStyle = lerpColor(r.b, r.light, 0.5);
  ctx.lineWidth = 0.018;
  for (const [turn, w] of [[0.4, 0.13], [0.4, 0.07], [-0.9, 0.1]]) {
    ctx.beginPath();
    ctx.ellipse(0.28, -0.14, 0.13, w, turn, 0, Math.PI);
    ctx.stroke();
  }
  line(ctx, r.b, 0.02, [[0.2, -0.03], [0.05, -0.015], [0.12, -0.13]]);
};

const readingOwl: Surprise = (ctx, r) => {
  box(ctx, -0.36, -0.09, 0.72, 0.09, r.c, 0.015);
  box(ctx, -0.32, -0.16, 0.62, 0.07, r.b, 0.015);
  soft(ctx, r.wood, [[-0.23, -0.17], [-0.28, -0.46], [-0.24, -0.8], [0, -0.74], [0.24, -0.8], [0.28, -0.46], [0.23, -0.17]]);
  soft(ctx, lerpColor(r.wood, r.light, 0.55), [[-0.14, -0.2], [-0.17, -0.44], [0, -0.52], [0.17, -0.44], [0.14, -0.2]]);
  for (const s of [-1, 1]) {
    disc(ctx, s * 0.105, -0.63, 0.115, 0.115, r.light);
    ctx.strokeStyle = r.dark;
    ctx.lineWidth = 0.02;
    ctx.beginPath();
    ctx.arc(s * 0.105, -0.63, 0.105, 0, TAU);
    ctx.stroke();
    disc(ctx, s * 0.095, -0.61, 0.045, 0.05, r.dark);
  }
  poly(ctx, r.gold, [[-0.035, -0.58], [0.035, -0.58], [0, -0.49]]);
  poly(ctx, r.a, [[-0.27, -0.44], [0, -0.38], [0.27, -0.44], [0.27, -0.22], [0, -0.16], [-0.27, -0.22]]);
  poly(ctx, r.light, [[-0.235, -0.415], [0, -0.36], [0.235, -0.415], [0.235, -0.43], [0, -0.39], [-0.235, -0.43]]);
  line(ctx, lerpColor(r.a, r.dark, 0.4), 0.016, [[0, -0.37], [0, -0.17]]);
};

const moon: Surprise = (ctx, r) => {
  box(ctx, -0.6, -1.5, 1.2, 1.5, lerpColor(r.dark, r.b, 0.25));
  for (const [x, y, s] of [[-0.34, -0.22, 0.045], [0.34, -0.9, 0.05], [0.36, -0.26, 0.035], [-0.38, -0.86, 0.035]]) star(ctx, x, y, s, r.light, 4, 0.35);
  ctx.fillStyle = r.gold;
  ctx.beginPath();
  ctx.arc(0.02, -0.52, 0.33, 0.32 * Math.PI, 1.68 * Math.PI);
  ctx.quadraticCurveTo(0.02, -0.72, -0.02, -0.56);
  ctx.lineTo(0.06, -0.49);
  ctx.quadraticCurveTo(-0.06, -0.4, 0.2, -0.24);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = r.dark;
  ctx.lineWidth = 0.022;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(-0.09, -0.56, 0.045, 0.15, Math.PI - 0.15);
  ctx.stroke();
  soft(ctx, r.a, [[-0.27, -0.7], [-0.08, -0.86], [0.2, -0.82], [0.33, -0.66], [0.32, -0.5], [0.26, -0.62], [0.12, -0.72], [-0.06, -0.74]]);
  disc(ctx, 0.32, -0.47, 0.05, 0.05, r.light);
};

const sailboat: Surprise = (ctx, r) => {
  ctx.fillStyle = r.b;
  ctx.beginPath();
  ctx.moveTo(-0.6, 0);
  for (let i = 0; i <= 6; i++) ctx.quadraticCurveTo(-0.6 + i * 0.2 - 0.1, -0.22, -0.6 + i * 0.2, -0.13);
  ctx.lineTo(0.7, 0);
  ctx.fill();
  poly(ctx, r.a, [[-0.32, -0.29], [0.34, -0.29], [0.22, -0.12], [-0.22, -0.12]]);
  line(ctx, r.wood, 0.03, [[0, -0.29], [0, -0.96]]);
  soft(ctx, r.light, [[0.03, -0.9], [0.24, -0.6], [0.3, -0.36], [0.03, -0.35]]);
  poly(ctx, r.c, [[-0.03, -0.86], [-0.03, -0.35], [-0.25, -0.35]]);
  poly(ctx, r.gold, [[0, -0.98], [0.15, -0.93], [0, -0.88]]);
  star(ctx, 0.12, -0.52, 0.06, r.a);
};

const train: Surprise = (ctx, r) => {
  box(ctx, -0.7, -0.05, 1.4, 0.03, r.wood);
  for (const [i, x] of [-0.62, -0.22].entries()) {
    box(ctx, x, -0.32, 0.34, 0.2, [r.b, r.c][i], 0.02);
    for (const [k, dx] of [0.07, 0.17, 0.27].entries()) disc(ctx, x + dx, -0.36, 0.055, 0.055, [r.gold, r.a, r.light][k]);
    line(ctx, r.dark, 0.025, [[x + 0.33, -0.15], [x + 0.42, -0.15]]);
  }
  box(ctx, 0.2, -0.5, 0.2, 0.38, r.a, 0.02);
  box(ctx, 0.17, -0.54, 0.26, 0.05, r.dark, 0.015);
  box(ctx, 0.24, -0.45, 0.12, 0.12, r.light, 0.01);
  box(ctx, 0.38, -0.34, 0.28, 0.22, r.a, 0.05);
  poly(ctx, r.dark, [[0.51, -0.34], [0.49, -0.48], [0.61, -0.48], [0.59, -0.34]]);
  for (const [x, y, s] of [[0.52, -0.57, 0.05], [0.45, -0.66, 0.065], [0.33, -0.74, 0.08]]) disc(ctx, x, y, s, s * 0.85, r.light);
  for (const x of [-0.54, -0.36, -0.14, 0.04, 0.29, 0.5]) {
    disc(ctx, x, -0.09, 0.07, 0.07, r.dark);
    disc(ctx, x, -0.09, 0.03, 0.03, r.gold);
  }
};

const penguin: Surprise = (ctx, r) => {
  for (const s of [-1, 1]) disc(ctx, s * 0.1, -0.03, 0.1, 0.035, r.gold);
  soft(ctx, r.dark, [[-0.22, -0.05], [-0.26, -0.36], [-0.17, -0.7], [0, -0.82], [0.17, -0.7], [0.26, -0.36], [0.22, -0.05]]);
  soft(ctx, r.light, [[-0.14, -0.06], [-0.17, -0.32], [-0.1, -0.58], [-0.1, -0.7], [0, -0.66], [0.1, -0.7], [0.1, -0.58], [0.17, -0.32], [0.14, -0.06]]);
  for (const s of [-1, 1]) {
    soft(ctx, r.dark, [[s * 0.22, -0.46], [s * 0.36, -0.28], [s * 0.34, -0.18], [s * 0.22, -0.26]]);
    disc(ctx, s * 0.065, -0.655, 0.02, 0.024, r.dark);
  }
  poly(ctx, r.gold, [[-0.04, -0.615], [0.04, -0.615], [0, -0.56]]);
  line(ctx, r.a, 0.085, [[-0.16, -0.5], [0, -0.46], [0.16, -0.5]]);
  line(ctx, r.a, 0.075, [[-0.1, -0.47], [-0.13, -0.27]]);
  for (const s of [-1, 1]) disc(ctx, s * 0.19, -0.69, 0.055, 0.07, r.c);
  ctx.strokeStyle = r.c;
  ctx.lineWidth = 0.03;
  ctx.beginPath();
  ctx.arc(0, -0.68, 0.18, Math.PI * 1.08, Math.PI * 1.92);
  ctx.stroke();
};

const hedgehog: Surprise = (ctx, r) => {
  const spine = lerpColor(r.wood, r.dark, 0.35);
  poly(ctx, spine, Array.from({ length: 26 }, (_, i): Dot => {
    const a = Math.PI * (0.98 + (i / 25) * 0.95);
    const d = i % 2 ? 0.27 : 0.36;
    return [-0.08 + Math.cos(a) * d, -0.13 + Math.sin(a) * d * 1.18];
  }));
  soft(ctx, lerpColor(r.wood, r.light, 0.5), [[-0.32, -0.03], [-0.26, -0.18], [0.02, -0.3], [0.18, -0.32], [0.38, -0.15], [0.2, -0.04]]);
  disc(ctx, 0.39, -0.155, 0.032, 0.03, r.dark);
  eye(ctx, 0.2, -0.22, 0.026, r);
  line(ctx, r.a, 0.05, [[0.02, -0.28], [0.08, -0.05]]);
  line(ctx, r.wood, 0.026, [[0.3, -0.02], [0.3, -0.52], [0.4, -0.56]]);
  disc(ctx, 0.4, -0.4, 0.17, 0.17, withAlpha(r.gold, 0.3));
  box(ctx, 0.34, -0.49, 0.12, 0.15, r.gold, 0.02);
  box(ctx, 0.325, -0.52, 0.15, 0.036, r.dark, 0.01);
  box(ctx, 0.325, -0.35, 0.15, 0.03, r.dark, 0.01);
  for (const [x, c] of [[-0.24, r.a], [-0.05, r.c]] as const) disc(ctx, x, -0.48, 0.055, 0.055, c);
};

const stocking: Surprise = (ctx, r) => {
  line(ctx, r.wood, 0.03, [[-0.5, -0.86], [0.5, -0.86]]);
  for (const [x, s, c, d] of [[-0.2, 1, r.a, r.b], [0.22, 0.8, r.c, r.a]] as const) {
    ctx.save();
    ctx.translate(x, -0.84);
    ctx.scale(s, s);
    box(ctx, -0.08, -0.12, 0.05, 0.16, r.wood, 0.01);
    disc(ctx, 0.05, -0.05, 0.05, 0.05, r.gold);
    soft(ctx, c, [[-0.11, 0.05], [0.11, 0.05], [0.1, 0.34], [0.26, 0.48], [0.2, 0.62], [0.02, 0.6], [-0.11, 0.42]]);
    box(ctx, -0.14, 0, 0.28, 0.11, r.light, 0.03);
    soft(ctx, d, [[0.18, 0.44], [0.28, 0.5], [0.21, 0.63], [0.1, 0.6]]);
    star(ctx, 0, 0.27, 0.06, r.light);
    ctx.restore();
  }
  disc(ctx, 0, -0.03, 0.4, 0.04, r.b);
};

const SURPRISES: readonly Surprise[] = [
  robin, cake, comet, snowman, candle, yarnCat, moon, teapot, penguin, fir, readingOwl, present, rockingHorse, sailboat, hedgehog, stocking, drummer,
];
/** These need a wide room. */
const WIDE: readonly Surprise[] = [bear, band, train, bear, band];

// ── Windows and their doors ─────────────────────────────────────────────────

type Crown = 'square' | 'arch' | 'round' | 'point' | 'low';

/** Height of the upper edge at `x` from -1 to 1, for a window centred on (0, 0). */
function crownAt(kind: Crown, x: number, w: number, h: number): number {
  const s = Math.min(1, Math.abs(x));
  const r = w / 2;
  if (kind === 'arch' || kind === 'round') return -h / 2 + r * (1 - Math.sqrt(1 - s * s));
  if (kind === 'point') return -h / 2 + r * 1.15 * (1 - Math.sqrt(1 - ((s + 0.35) / 1.35) ** 2) / Math.sqrt(1 - (0.35 / 1.35) ** 2));
  if (kind === 'low') return -h / 2 + r * 0.42 * s * s;
  return -h / 2;
}
const baseAt = (kind: Crown, x: number, w: number, h: number) => (kind === 'round' ? h / 2 - (w / 2) * (1 - Math.sqrt(1 - Math.min(1, x * x))) : h / 2);

function windowShape(kind: Crown, w: number, h: number, grow = 0): Dot[] {
  const [W, H] = [w + grow * 2, h + grow * 2];
  const steps = kind === 'square' ? 1 : 22;
  const xs = Array.from({ length: steps + 1 }, (_, i) => -Math.cos((i / steps) * Math.PI));
  return [
    ...xs.map((x): Dot => [(x * W) / 2, crownAt(kind, x, W, H)]),
    ...[...xs].reverse().map((x): Dot => [(x * W) / 2, baseAt(kind, x, W, H)]),
  ];
}

interface FloorKind {
  crown: Crown;
  w: number;
  h: number;
  /** Width of one bay. */
  bay: number;
  /** Height of the storey. */
  tall: number;
  leaves: 1 | 2;
  door: 'planks' | 'louvres' | 'panels';
  sill: 'ledge' | 'balcony' | 'planter' | 'none';
}

const FLOORS: readonly FloorKind[] = [
  { crown: 'arch', w: 0.25, h: 0.34, bay: 0.46, tall: 0.5, leaves: 1, door: 'planks', sill: 'ledge' },
  { crown: 'square', w: 0.4, h: 0.29, bay: 0.72, tall: 0.47, leaves: 2, door: 'louvres', sill: 'balcony' },
  { crown: 'round', w: 0.245, h: 0.245, bay: 0.46, tall: 0.38, leaves: 1, door: 'planks', sill: 'none' },
  { crown: 'low', w: 0.25, h: 0.33, bay: 0.5, tall: 0.49, leaves: 2, door: 'panels', sill: 'planter' },
  { crown: 'point', w: 0.24, h: 0.36, bay: 0.44, tall: 0.5, leaves: 2, door: 'planks', sill: 'ledge' },
  { crown: 'low', w: 0.42, h: 0.3, bay: 0.7, tall: 0.46, leaves: 2, door: 'panels', sill: 'planter' },
];

/** A sign on a closed door, instead of a number. */
function drawSign(ctx: Ctx, kind: number, color: string) {
  if (kind === 0) star(ctx, 0, 0, 1, color);
  else if (kind === 1) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, 0.9);
    ctx.bezierCurveTo(-1.7, -0.2, -0.8, -1.3, 0, -0.45);
    ctx.bezierCurveTo(0.8, -1.3, 1.7, -0.2, 0, 0.9);
    ctx.fill();
  } else if (kind === 2) {
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI + Math.PI / 6;
      const [c, s] = [Math.cos(a), Math.sin(a)];
      line(ctx, color, 0.2, [[-c, -s], [c, s]]);
      for (const k of [-0.62, 0.62]) line(ctx, color, 0.14, [[c * k - s * 0.3 + c * Math.sign(k) * 0.22, s * k + c * 0.3 + s * Math.sign(k) * 0.22], [c * k, s * k], [c * k + s * 0.3 + c * Math.sign(k) * 0.22, s * k - c * 0.3 + s * Math.sign(k) * 0.22]]);
    }
  } else if (kind === 3) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(0, 0, 0.95, 0.3 * Math.PI, 1.7 * Math.PI);
    ctx.quadraticCurveTo(-0.35, 0, 0.56, 0.77);
    ctx.fill();
  } else if (kind === 4) {
    poly(ctx, color, [[0, -1.1], [0.45, -0.4], [0.22, -0.4], [0.68, 0.2], [0.34, 0.2], [0.85, 0.8], [-0.85, 0.8], [-0.34, 0.2], [-0.68, 0.2], [-0.22, -0.4], [-0.45, -0.4]]);
  } else {
    // Bell
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(-0.85, 0.6);
    ctx.bezierCurveTo(-0.45, 0.2, -0.7, -0.95, 0, -0.95);
    ctx.bezierCurveTo(0.7, -0.95, 0.45, 0.2, 0.85, 0.6);
    ctx.closePath();
    ctx.fill();
    disc(ctx, 0, 0.8, 0.2, 0.2, color);
  }
}

interface Door {
  front: string;
  back: string;
  sign: string;
  signKind: number;
}

/** One door leaf. `u` runs from the hinge to the free edge, `v` from top to bottom. */
function drawLeaf(ctx: Ctx, floor: FloorKind, side: 1 | -1, swing: number, door: Door, paint: Paint, w: number, h: number) {
  const { crown, leaves, door: make } = floor;
  const open = swing > 0;
  const reach = leaves === 2 ? 1 : 2;
  const at = (u: number, v: number): Dot => {
    // Place on the window that this part of the leaf covers when it is shut.
    const cover = side * (1 - u * reach);
    const [top, low] = [crownAt(crown, cover, w, h), baseAt(crown, cover, w, h)];
    const y = lerp(top, low, v);
    if (!open) return [(cover * w) / 2, y];
    const grow = 1 + 0.15 * u * swing;
    return [side * (w / 2 + u * reach * (w / 2) * lerp(0.95, 0.34, swing)), y * grow + 0.008 * u];
  };
  const steps = crown === 'square' ? 2 : 14;
  const outline = [
    ...Array.from({ length: steps + 1 }, (_, i) => at(i / steps, 0)),
    ...Array.from({ length: steps + 1 }, (_, i) => at(1 - i / steps, 1)),
  ];
  const color = open ? door.back : door.front;
  const [dark, light] = [lerpColor(color, paint.ink, 0.38), lerpColor(color, paint.pale, 0.25)];
  if (open) {
    ctx.save();
    ctx.translate(side * 0.014 + 0.012, 0.02);
    poly(ctx, paint.shadow, outline);
    ctx.restore();
    // Thickness of the free edge
    const [t, b] = [at(1, 0.001), at(1, 0.999)];
    poly(ctx, lerpColor(door.front, paint.ink, 0.45), [t, [t[0] + side * 0.011, t[1] + 0.004], [b[0] + side * 0.011, b[1] - 0.004], b]);
  }
  poly(ctx, color, outline);
  const hair = Math.max(0.0045, 0.9 / paint.px);
  if (paint.px < 95) {
    line(ctx, dark, hair, [...outline, outline[0]]);
    return;
  }
  ctx.save();
  ctx.beginPath();
  trace(ctx, outline, true);
  ctx.clip();
  if (make === 'louvres') {
    const slats = 9;
    for (let i = 0; i < slats; i++) {
      const [a, b] = [0.09 + (i / slats) * 0.84, 0.09 + ((i + 0.62) / slats) * 0.84];
      if (i === 4) continue;
      poly(ctx, dark, [at(0.14, a), at(0.86, a), at(0.86, b), at(0.14, b)]);
      line(ctx, light, hair, [at(0.14, b), at(0.86, b)], 'butt');
    }
  } else if (make === 'panels') {
    for (const [a, b] of [[0.12, 0.46], [0.56, 0.9]]) {
      poly(ctx, dark, [at(0.18, a), at(0.82, a), at(0.82, b), at(0.18, b)]);
      poly(ctx, light, [at(0.26, a + 0.05), at(0.82, a + 0.05), at(0.82, b), at(0.26, b)]);
      poly(ctx, lerpColor(color, light, 0.4), [at(0.27, a + 0.055), at(0.74, a + 0.055), at(0.74, b - 0.05), at(0.27, b - 0.05)]);
    }
  } else {
    const boards = leaves === 2 ? 3 : 5;
    for (let i = 1; i < boards; i++) line(ctx, dark, hair, [at(i / boards, 0), at(i / boards, 1)], 'butt');
    for (const v of [0.26, 0.76]) {
      poly(ctx, open ? light : dark, [at(0, v - 0.035), at(open ? 1 : 0.82, v - 0.035), at(open ? 1 : 0.82, v + 0.035), at(0, v + 0.035)]);
      if (open) line(ctx, dark, hair, [at(0, v + 0.04), at(1, v + 0.04)], 'butt');
    }
    if (open) line(ctx, light, 0.018, [at(0.08, 0.72), at(0.92, 0.3)], 'butt');
  }
  ctx.restore();
  line(ctx, dark, hair * 1.3, [...outline, outline[0]]);
  if (open) return;
  const [hx, hy] = at(leaves === 2 ? 0.86 : 0.88, 0.52);
  disc(ctx, hx, hy, 0.0095, 0.0095, contrastingColor(color, [paint.gold, paint.pale, paint.ink], 1.5));
}

interface Bay {
  open: boolean;
  swing: number;
  door: Door;
  trim: string;
  show: Surprise;
  roomTone: string;
}

function drawWindow(ctx: Ctx, floor: FloorKind, bay: Bay, scale: number, paint: Paint, rand: Rand) {
  const { ink, pale, gold, leaf, colors, px } = paint;
  const { crown, sill } = floor;
  const [w, h] = [floor.w * scale, floor.h * scale];
  const [snowRand, roomRand, sillRand] = [forkRand(rand), forkRand(rand), forkRand(rand)];
  const trimDark = lerpColor(bay.trim, ink, 0.3);
  const shape = windowShape(crown, w, h);

  poly(ctx, paint.shadow, windowShape(crown, w, h, 0.034).map(([x, y]) => [x + 0.008, y + 0.012]));
  poly(ctx, bay.trim, windowShape(crown, w, h, 0.03));
  poly(ctx, trimDark, windowShape(crown, w, h, 0.009));
  if (crown !== 'round' && crown !== 'square') {
    // Keystone
    poly(ctx, bay.trim, [[-0.022, -h / 2 + 0.004], [-0.034, -h / 2 - 0.05], [0.034, -h / 2 - 0.05], [0.022, -h / 2 + 0.004]]);
    line(ctx, trimDark, Math.max(0.004, 0.8 / px), [[-0.022, -h / 2 + 0.004], [-0.034, -h / 2 - 0.05], [0.034, -h / 2 - 0.05], [0.022, -h / 2 + 0.004]]);
  }

  if (bay.open) {
    const wall = bay.roomTone;
    ctx.save();
    ctx.beginPath();
    trace(ctx, shape, true);
    ctx.clip();
    ctx.fillStyle = lerpColor(wall, ink, 0.42);
    ctx.fillRect(-w, -h, w * 2, h * 2);
    // Back wall, floor and lamp light
    const [bx, by] = [w * 0.43, h * 0.5];
    const deep = windowShape(crown, w * 0.88, h * 0.94).map(([x, y]): Dot => [x, y - h * 0.02]);
    poly(ctx, wall, deep);
    ctx.fillStyle = lerpColor(wall, ink, 0.28);
    ctx.beginPath();
    trace(ctx, [[-bx, by - h * 0.13], [bx, by - h * 0.13], [w / 2, by], [-w / 2, by]], true);
    ctx.fill();
    const glow = ctx.createRadialGradient(0, -h * 0.05, 0, 0, -h * 0.05, h * 0.6);
    glow.addColorStop(0, withAlpha(lerpColor(gold, pale, 0.75), 0.75));
    glow.addColorStop(1, withAlpha(lerpColor(gold, pale, 0.75), 0));
    ctx.fillStyle = glow;
    ctx.fillRect(-w, -h, w * 2, h * 2);
    const outer = (color: string) => contrastingColor(wall, [color, lerpColor(color, ink, 0.3), lerpColor(color, ink, 0.5), ink], 1.7);
    const strong = colors.filter((color) => contrastRatio(color, wall) >= 1.5);
    const list = strong.length > 0 ? strong : [ink];
    const start = Math.floor(roomRand() * list.length);
    const room: Room = {
      a: list[start],
      b: list[(start + 1) % list.length] === list[start] ? lerpColor(list[start], wall, 0.35) : list[(start + 1) % list.length],
      c: list[(start + 2) % list.length] === list[start] ? lerpColor(list[start], wall, 0.5) : list[(start + 2) % list.length],
      dark: ink,
      light: lerpColor(pale, wall, 0.05),
      gold: contrastRatio(gold, wall) >= 1.25 ? gold : lerpColor(gold, ink, 0.3),
      leaf: outer(leaf),
      wood: lerpColor(outer(nearestHue(colors, 25)), ink, 0.35),
    };
    // Rails and fir twigs hide the lowest part of the room.
    const [step, size] = crown === 'round' ? [0.16, 0.82] : sill === 'balcony' ? [0.2, 0.84] : sill === 'planter' ? [0.12, 0.9] : [0.06, 1];
    const m = Math.min(w * 0.94, h * 0.98) * size;
    ctx.translate(0, by - h * step);
    ctx.scale(m, m);
    bay.show(ctx, room, roomRand);
    ctx.restore();
  }
  const sides: (1 | -1)[] = floor.leaves === 2 ? [-1, 1] : [bay.swing > 0.8 ? -1 : 1];
  for (const side of sides) drawLeaf(ctx, floor, side, bay.open ? bay.swing : 0, bay.door, paint, w, h);
  if (!bay.open) {
    ctx.save();
    const small = 0.036 * scale;
    ctx.translate(0, crown === 'arch' || crown === 'point' ? h * 0.02 : 0);
    if (floor.leaves === 2) disc(ctx, 0, 0, small * 1.75, small * 1.75, lerpColor(bay.door.front, ink, 0.38));
    if (floor.leaves === 2) disc(ctx, 0, 0, small * 1.55, small * 1.55, bay.door.front);
    ctx.scale(small, small);
    drawSign(ctx, bay.door.signKind, bay.door.sign);
    ctx.restore();
  }

  // ── What is under the window
  const y = h / 2;
  if (sill === 'ledge') {
    box(ctx, -w / 2 - 0.05, y + 0.02, w + 0.1, 0.03, bay.trim, 0.004);
    box(ctx, -w / 2 - 0.05, y + 0.043, w + 0.1, 0.012, trimDark, 0.004);
    snowOn(ctx, -w / 2 - 0.045, w / 2 + 0.045, y + 0.024, 0.034, paint, snowRand);
  } else if (sill === 'planter') {
    const [x0, x1] = [-w / 2 - 0.02, w / 2 + 0.02];
    for (let i = 0; i < Math.round((x1 - x0) / 0.034); i++) {
      const [lean, tall] = rolls(sillRand, 2);
      const x = x0 + 0.018 + i * 0.034;
      const tone = lerpColor(leaf, ink, i % 2 ? 0.3 : 0.08);
      const [tx, ty]: Dot = [x + (lean - 0.5) * 0.07, y - 0.012 - tall * 0.032];
      line(ctx, tone, Math.max(0.006, 1 / px), [[x, y + 0.04], [tx, ty]]);
      ctx.strokeStyle = tone;
      ctx.lineWidth = Math.max(0.0065, 1 / px);
      ctx.beginPath();
      for (const t of [0.35, 0.6, 0.85]) {
        const [mx, my] = [lerp(x, tx, t), lerp(y + 0.04, ty, t)];
        for (const s of [-1, 1]) trace(ctx, [[mx, my], [mx + s * 0.02, my - 0.014]]);
      }
      ctx.stroke();
      if (i % 3 === 1) disc(ctx, x, y + 0.012, 0.011, 0.011, contrastingColor(leaf, [nearestHue(colors, 0), gold, pale], 1.3));
    }
    box(ctx, x0, y + 0.024, x1 - x0, 0.052, bay.door.front, 0.006);
    box(ctx, x0, y + 0.024, x1 - x0, 0.012, lerpColor(bay.door.front, pale, 0.3), 0.004);
    snowOn(ctx, x0 + 0.01, x1 - 0.01, y + 0.026, 0.018, paint, snowRand);
  } else if (sill === 'balcony') {
    const [x0, x1, rail] = [-w / 2 - 0.08, w / 2 + 0.08, y - 0.055];
    const iron = contrastingColor(paint.snow, [ink, trimDark], 2.5);
    const width = Math.max(0.0075, 1.2 / px);
    box(ctx, x0, y + 0.045, x1 - x0, 0.026, bay.trim, 0.003);
    for (const x of [x0 + 0.06, x1 - 0.06]) poly(ctx, trimDark, [[x - 0.02, y + 0.07], [x + 0.02, y + 0.07], [x, y + 0.105]]);
    const bars = Math.round((x1 - x0) / 0.052);
    for (let i = 0; i <= bars; i++) {
      const x = lerp(x0 + 0.008, x1 - 0.008, i / bars);
      line(ctx, iron, width, [[x, rail], [x, y + 0.045]], 'butt');
      if (i < bars && px > 110) {
        ctx.strokeStyle = iron;
        ctx.lineWidth = width * 0.8;
        ctx.beginPath();
        ctx.arc(x + (x1 - x0 - 0.016) / bars / 2, rail + 0.032, 0.016, 0, TAU);
        ctx.stroke();
      }
    }
    line(ctx, iron, width * 1.8, [[x0, rail], [x1, rail]]);
    snowOn(ctx, x0, x1, rail - 0.002, 0.026, paint, snowRand);
    snowOn(ctx, x0 - 0.005, x1 + 0.005, y + 0.047, 0.024, paint, sillRand);
  } else {
    // Round window: snow lies on top of its frame.
    const r = w / 2 + 0.03;
    const cap: Dot[] = Array.from({ length: 15 }, (_, i) => {
      const a = -Math.PI / 2 + (i / 14 - 0.5) * 1.7;
      return [Math.cos(a) * r, Math.sin(a) * r];
    });
    line(ctx, paint.snow, 0.02 + 0.018 * paint.frost, cap);
  }
}

// ── Walls ───────────────────────────────────────────────────────────────────

function drawWall(ctx: Ctx, kind: number, x0: number, x1: number, y0: number, y1: number, wall: string, paint: Paint, place: (...at: number[]) => Rand) {
  const { ink, pale, px } = paint;
  ctx.fillStyle = wall;
  ctx.fillRect(x0, y0, x1 - x0 + 0.01, y1 - y0 + 0.005);
  const [bw, bh] = [0.098, 0.04];
  const [dark, light] = [lerpColor(wall, ink, 0.2), lerpColor(wall, pale, 0.12)];
  if (px < 100) return;
  const rows = [Math.floor(y0 / bh), Math.ceil(y1 / bh)];
  const cols = [Math.floor(x0 / bw), Math.ceil(x1 / bw)];
  for (let j = rows[0]; j < rows[1]; j++) {
    for (let i = cols[0]; i <= cols[1]; i++) {
      const [there, tone] = rolls(place(20, i, j), 2);
      // Brick everywhere, or plaster that has fallen off in places.
      const patch = Math.sin(i * 0.9 + j * 0.31) + Math.sin(j * 0.47 - i * 0.37) + there * 0.7;
      if (kind === 0 ? there > 0.72 : patch < 1.75) continue;
      const x = (i + wrap(j, 2) * 0.5) * bw;
      if (x < x0 || x + bw > x1 || j * bh < y0 || (j + 1) * bh > y1) continue;
      box(ctx, x + 0.004, j * bh + 0.004, bw - 0.008, bh - 0.008, tone < 0.5 ? dark : light, 0.004);
    }
  }
}

// scheme-mode: semantic — wall and door colours from the palette, the lightest colour for snow and rooms
export const adventWindowHouses: PatternGenerator = {
  name: 'advent-window-houses',
  displayName: 'Advent Window Houses',
  description:
    'Tall old house fronts in the snow with many small doors and shutters. Some stand open and show a surprise in a lit little room: a robin, a cake, a comet, a sleeping bear, a brass band. Advent calendar, Christmas, winter.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const windowSize = getParam(options, paramDefs, 'windowSize');
    const opened = getParam(options, paramDefs, 'opened');
    const snowfall = getParam(options, paramDefs, 'snowfall');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    // ── Colours
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.25);
    const pool = visible.length > 0 ? visible : fgColors;
    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const colors = withoutColor(withoutColor(pool, ink), pale);
    const gold = nearestHue(colors, 46);
    const unit = Math.min(width, height) / granularity;
    const paint: Paint = {
      ink,
      pale,
      snow: lerpColor(pale, '#ffffff', 0.35),
      gold,
      leaf: nearestHue(colors, 135),
      colors,
      shadow: withAlpha(ink, 0.34),
      frost: snowfall,
      px: unit,
    };
    // Walls lie in the evening shade, so the open rooms can shine.
    const walls = colors.map((color) => lerpColor(color, ink, night ? 0.52 : contrastRatio(color, pale) < 2.4 ? 0.34 : 0.16));
    const trims = [lerpColor(pale, ink, 0.1), lerpColor(pale, gold, 0.3), lerpColor(pale, ink, 0.2)];
    const rooms = [lerpColor(gold, pale, 0.55), lerpColor(nearestHue(colors, 350), pale, 0.68), lerpColor(nearestHue(colors, 200), pale, 0.7), lerpColor(paint.leaf, pale, 0.7)]
      .map((tone) => (contrastRatio(tone, ink) >= contrastRatio(pale, ink) * 0.55 ? tone : lerpColor(tone, pale, 0.72)));

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const spread = 0.45 + 0.55 * windowSize;
    const houseWide = 2.16 * spread;
    const [shiftRoll, wallRoll, showRoll] = rolls(place(0), 3);
    const shift = (shiftRoll - 0.5) * 0.9;
    const wallStart = Math.floor(wallRoll * walls.length);
    const showStart = Math.floor(showRoll * SURPRISES.length);

    for (let house = Math.floor(-halfX / houseWide - shift - 0.5); house <= Math.ceil(halfX / houseWide - shift); house++) {
      const own = place(1, house);
      const [lift, wallKind, trimRoll, doorRoll, ...order] = rolls(own, 4 + FLOORS.length);
      const [x0, x1] = [(house + shift - 0.0) * houseWide, (house + shift + 1) * houseWide];
      const wall = walls[wrap(wallStart + house, walls.length)];
      const trim = contrastingColor(wall, [trims[Math.floor(trimRoll * trims.length)], pale, ink], 1.8);
      const doors = withoutColor(colors, colors[wrap(wallStart + house, colors.length)]);
      const stack = FLOORS.map((_, i) => i).sort((a, b) => order[a] - order[b]);
      const period = stack.reduce((sum, i) => sum + FLOORS[i].tall * spread, 0);

      const rowsFrom = Math.floor((-halfY - 0.2) / period - lift) - 1;
      const rowsTo = Math.ceil((halfY + 0.2) / period - lift);
      for (let round = rowsFrom; round <= rowsTo; round++) {
        let y = (round + lift) * period;
        for (const [slot, index] of stack.entries()) {
          const floor = FLOORS[index];
          const tall = floor.tall * spread;
          const top = y;
          y += tall;
          if (top > halfY + 0.2 || top + tall < -halfY - 0.2) continue;
          const storey = round * FLOORS.length + slot;
          const stream = place(2, house, storey);
          const [doorTone, signTone, lights] = rolls(stream, 3);
          drawWall(ctx, Math.floor(wallKind * 2), x0, x1, top, top + tall, wrap(storey, 2) ? wall : lerpColor(wall, ink, 0.07), paint, place);

          // Cornice above the storey, with snow, and sometimes a string of lights
          const ledge = top + 0.004;
          box(ctx, x0, ledge, x1 - x0, 0.03, trim);
          box(ctx, x0, ledge + 0.03, x1 - x0, 0.013, lerpColor(trim, ink, 0.35));
          if (lights < 0.5) {
            const swag = 0.24;
            for (let i = 0; i < Math.floor((x1 - x0) / swag); i++) {
              const a = x0 + ((i + 0.5) / Math.floor((x1 - x0) / swag)) * (x1 - x0);
              const arc: Dot[] = Array.from({ length: 9 }, (_, k) => {
                const t = k / 8;
                return [a + (t - 0.5) * swag, ledge + 0.042 + 0.032 * Math.sin(t * Math.PI)];
              });
              line(ctx, ink, Math.max(0.004, 0.8 / unit), arc);
              for (const k of [1, 3, 5, 7]) {
                const bulb = contrastingColor(wall, [pick(colors, ((i * 4 + k) * 0.29) % 1), gold, pale], 1.35);
                disc(ctx, arc[k][0], arc[k][1] + 0.011, 0.018, 0.02, withAlpha(bulb, 0.3));
                disc(ctx, arc[k][0], arc[k][1] + 0.011, 0.0088, 0.0125, bulb);
              }
            }
          }
          snowOn(ctx, x0 + 0.01, x1 - 0.01, ledge + 0.004, 0.036, paint, stream);
          if (snowfall > 0.35 && unit > 110) {
            const pitch = 0.075;
            for (let i = 0; i < (x1 - x0) / pitch - 1; i++) {
              const [there, long] = rolls(place(3, house, storey, i), 2);
              if (there > 0.25 + snowfall * 0.2 || lights < 0.5) continue;
              const x = x0 + (i + 0.8) * pitch;
              poly(ctx, lerpColor(paint.snow, wall, 0.18), [[x - 0.009, ledge + 0.012], [x + 0.009, ledge + 0.012], [x, ledge + 0.04 + long * 0.05]]);
            }
          }

          // ── Bays
          const inner = x1 - x0 - 0.2;
          const bays = Math.max(1, Math.floor(inner / (floor.bay * spread) + 0.24));
          for (let i = 0; i < bays; i++) {
            const cell = place(4, house, storey, i);
            const [openRoll, swing, tone, back, sign, room, wide] = rolls(cell, 7);
            const cx = x0 + 0.1 + ((i + 0.5) / bays) * inner;
            if (Math.abs(cx) > halfX + 0.45) continue;
            const open = openRoll < opened || wrap(i + storey * 3 + house, 4) === 0;
            const front = contrastingColor(wall, [doors[wrap(Math.floor((doorRoll + doorTone) * doors.length) + (tone < 0.45 ? i : 0), doors.length)], ...doors, pale, ink], 1.35);
            const bay: Bay = {
              open,
              swing: 0.72 + swing * 0.28,
              trim,
              door: {
                front,
                back: lerpColor(front, pale, 0.34 + back * 0.12),
                sign: contrastingColor(front, [signTone < 0.5 ? gold : pale, pale, ink], 1.8),
                signKind: Math.floor(sign * 6),
              },
              // A step of 5 through the surprises keeps equal ones far apart.
              show: floor.w > 0.35 ? (wide < 0.72 ? WIDE[wrap(i + storey + house * 2 + showStart, WIDE.length)] : pick(SURPRISES, room)) : SURPRISES[wrap(showStart + i * 5 + storey * 7 + house * 3, SURPRISES.length)],
              roomTone: pick(rooms, room),
            };
            ctx.save();
            ctx.translate(cx, top + 0.046 + (tall - 0.046) * (floor.sill === 'none' ? 0.53 : floor.sill === 'balcony' ? 0.46 : 0.48));
            drawWindow(ctx, floor, bay, spread * (0.6 + 0.4 * windowSize), paint, cell);
            ctx.restore();
          }
        }
      }

      // Corner stones where two houses meet
      const quoin = 0.074;
      const stone = lerpColor(trim, wall, 0.12);
      for (let j = Math.floor(-halfY / quoin) - 1; j * quoin < halfY; j++) {
        const long = wrap(j, 2) ? 0.075 : 0.048;
        box(ctx, x0, j * quoin + 0.003, long, quoin - 0.006, stone, 0.005);
        box(ctx, x1 - long, j * quoin + 0.003, long, quoin - 0.006, stone, 0.005);
      }
      line(ctx, lerpColor(wall, ink, 0.7), Math.max(0.012, 1.4 / unit), [[x0, -halfY - 0.1], [x0, halfY + 0.1]], 'butt');
    }

    // ── Falling snow
    const cell = 0.095;
    for (let j = Math.floor(-halfY / cell) - 1; j * cell < halfY; j++) {
      for (let i = Math.floor(-halfX / cell) - 1; i * cell < halfX; i++) {
        const [there, dx, dy, size] = rolls(place(5, i, j), 4);
        if (there > snowfall * 0.72) continue;
        const r = Math.max(0.0035 + size ** 2 * 0.0095, 0.8 / unit);
        disc(ctx, (i + dx) * cell, (j + dy) * cell, r, r, withAlpha(paint.snow, 0.92));
      }
    }
    ctx.restore();
  },
};
