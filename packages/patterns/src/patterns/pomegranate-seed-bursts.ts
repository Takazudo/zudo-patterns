import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHsl,
} from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  forkRand,
  nearestHue,
  tossLayout,
  traceClosedPath,
  withoutColor,
  type Point,
  type Rand,
  type TossItem,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fruitSize', label: 'Fruit Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'seedCount', label: 'Seeds (few to many)', min: 0.6, max: 1.8, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'leaves', label: 'Leaves', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

interface Tone {
  mid: string;
  light: string;
  deep: string;
}

interface Fruit {
  ctx: Ctx;
  peel: Tone;
  /** Rind, walls and skins inside the fruit. */
  rind: Tone;
  seed: Tone;
  bg: string;
  rand: Rand;
  /** Distance between two seeds, with the fruit's radius as 1. */
  pitch: number;
  /** Radius in pixels, for the level of detail. */
  px: number;
}

const polar = (turn: number, r: number, y = 0): Point => ({ x: Math.cos(turn) * r, y: Math.sin(turn) * r + y });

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

function clipped(ctx: Ctx, outline: () => void, draw: () => void) {
  ctx.save();
  ctx.beginPath();
  outline();
  ctx.clip();
  draw();
  ctx.restore();
}

// ── Seeds ───────────────────────────────────────────────────────────────────

/** A drop with its tip at the top, about 1 high. */
function dropPath(ctx: Ctx, x: number, y: number, turn: number, size: number, plump = 1) {
  const [cos, sin] = [Math.cos(turn) * size, Math.sin(turn) * size];
  const p = (px: number, py: number): [number, number] => [x + px * plump * cos - py * sin, y + px * plump * sin + py * cos];
  ctx.moveTo(...p(0, -0.6));
  ctx.bezierCurveTo(...p(0.2, -0.46), ...p(0.46, -0.1), ...p(0.42, 0.18));
  ctx.bezierCurveTo(...p(0.36, 0.56), ...p(-0.36, 0.56), ...p(-0.42, 0.18));
  ctx.bezierCurveTo(...p(-0.46, -0.1), ...p(-0.2, -0.46), ...p(0, -0.6));
  ctx.closePath();
}

interface Seed extends Point {
  /** Where the tip points to: the wall that holds the seed. */
  turn: number;
  size: number;
}

function drawSeeds(ctx: Ctx, seeds: readonly Seed[], tone: Tone, px: number) {
  if (seeds.length === 0) return;
  const size = seeds[0].size * px;
  if (size > 5) paint(ctx, tone.deep, () => seeds.forEach(({ x, y, turn, size: s }) => dropPath(ctx, x, y, turn, s * 1.16, 1.04)));
  paint(ctx, tone.mid, () => seeds.forEach(({ x, y, turn, size: s }, i) => i % 3 !== 1 && dropPath(ctx, x, y, turn, s * 0.98)));
  paint(ctx, lerpColor(tone.mid, tone.light, 0.36), () => seeds.forEach(({ x, y, turn, size: s }, i) => i % 3 === 1 && dropPath(ctx, x, y, turn, s * 0.98)));
  if (size < 7) return;
  paint(ctx, tone.light, () => {
    for (const { x, y, size: s } of seeds) {
      const [hx, hy] = [x - s * 0.13, y - s * 0.1];
      ctx.moveTo(hx + s * 0.13, hy);
      ctx.ellipse(hx, hy, s * 0.13, s * 0.19, 0.6, 0, TAU);
    }
  });
}

/** Seeds packed like bubbles wherever `room` says there is space. They point at `core`. */
function packSeeds(fruit: Fruit, room: (x: number, y: number) => number, core: Point, reach: number): Seed[] {
  const random = forkRand(fruit.rand);
  const { pitch } = fruit;
  const seeds: Seed[] = [];
  const lines = Math.ceil(reach / (pitch * 0.86));
  const cols = Math.ceil(reach / pitch);
  const [ox, oy] = [(random() - 0.5) * pitch, (random() - 0.5) * pitch];
  for (let row = -lines; row <= lines; row++) {
    for (let col = -cols; col <= cols; col++) {
      const [dx, dy, grow, lean] = [random(), random(), random(), random()];
      const x = core.x + ox + (col + (row & 1) * 0.5 + (dx - 0.5) * 0.3) * pitch;
      const y = core.y + oy + (row * 0.86 + (dy - 0.5) * 0.3) * pitch;
      if (room(x, y) < pitch * 0.36) continue;
      seeds.push({ x, y, turn: Math.atan2(y - core.y, x - core.x) - Math.PI / 2 + (lean - 0.5) * 0.5, size: pitch * (1 + grow * 0.12) });
    }
  }
  return seeds;
}

// ── The outside ─────────────────────────────────────────────────────────────

const BODY = 0.8;
const BODY_Y = 0.15;

/** Radius of the fruit in one direction: a bit square, and drawn up to the crown. */
function bodyRadius(turn: number): number {
  const top = Math.max(0, Math.cos(turn + Math.PI / 2));
  return BODY * (1 + 0.018 * Math.cos(turn * 6 + 0.4) + 0.05 * top ** 14 - 0.03 * top ** 3);
}

function bodyPath(ctx: Ctx, scale = 1) {
  traceClosedPath(ctx, Array.from({ length: 26 }, (_, i) => {
    const turn = (i / 26) * TAU;
    return polar(turn, bodyRadius(turn) * scale, BODY_Y);
  }));
}

/** The dried flower on top of the fruit. */
function drawCrown({ ctx, peel, rind, px }: Fruit) {
  paint(ctx, peel.deep, () => {
    ctx.moveTo(-0.2, -0.78);
    ctx.quadraticCurveTo(-0.24, -0.9, -0.23, -1.01);
    ctx.quadraticCurveTo(-0.1, -0.95, 0, -0.84);
    ctx.quadraticCurveTo(0.1, -0.95, 0.24, -1.02);
    ctx.quadraticCurveTo(0.24, -0.9, 0.2, -0.78);
  });
  if (px > 24) {
    stroke(ctx, rind.mid, 0.018, () => {
      for (const x of [-0.1, -0.035, 0.035, 0.1]) {
        ctx.moveTo(x * 0.6, -0.78);
        ctx.lineTo(x, -0.92);
      }
    });
    paint(ctx, rind.mid, () => {
      for (const x of [-0.1, -0.035, 0.035, 0.1]) {
        ctx.moveTo(x + 0.02, -0.93);
        ctx.arc(x, -0.93, 0.02, 0, TAU);
      }
    });
  }
  paint(ctx, peel.mid, () => {
    ctx.moveTo(-0.2, -0.57);
    ctx.quadraticCurveTo(-0.15, -0.68, -0.2, -0.76);
    ctx.quadraticCurveTo(-0.27, -0.88, -0.41, -0.95);
    ctx.quadraticCurveTo(-0.22, -0.94, -0.13, -0.82);
    ctx.quadraticCurveTo(-0.1, -0.9, -0.01, -1);
    ctx.quadraticCurveTo(0.08, -0.9, 0.12, -0.82);
    ctx.quadraticCurveTo(0.22, -0.94, 0.42, -0.94);
    ctx.quadraticCurveTo(0.27, -0.88, 0.2, -0.76);
    ctx.quadraticCurveTo(0.15, -0.68, 0.2, -0.57);
  });
  if (px > 14) {
    stroke(ctx, peel.light, 0.026, () => {
      ctx.moveTo(-0.12, -0.67);
      ctx.quadraticCurveTo(-0.14, -0.76, -0.2, -0.83);
    });
  }
}

/** Peel with a shaded side, faint ribs, a highlight and freckles. */
function drawSkin(fruit: Fruit) {
  const { ctx, peel, rand, px } = fruit;
  const random = forkRand(rand);
  paint(ctx, peel.mid, () => bodyPath(ctx));
  clipped(ctx, () => bodyPath(ctx), () => {
    paint(ctx, lerpColor(peel.mid, peel.deep, 0.55), () => {
      ctx.arc(0, BODY_Y, 1.4, 0, TAU);
      ctx.moveTo(-0.17 + 0.84, BODY_Y - 0.16);
      ctx.arc(-0.17, BODY_Y - 0.16, 0.84, 0, TAU, true);
    });
    if (px < 16) return;
    stroke(ctx, lerpColor(peel.mid, peel.deep, 0.5), 0.022, () => {
      for (const bend of [-0.62, -0.24, 0.2, 0.56]) {
        ctx.moveTo(bend * 0.34, -0.5);
        ctx.quadraticCurveTo(bend * 1.25, BODY_Y - 0.1, bend * 0.9, BODY_Y + 0.42);
      }
    });
    paint(ctx, peel.light, () => {
      const count = px > 50 ? 24 : 10;
      for (let i = 0; i < count; i++) {
        const [a, b, c] = [random(), random(), random()];
        const spot = polar(a * TAU, Math.sqrt(b) * 0.66, BODY_Y);
        ctx.moveTo(spot.x + 0.016, spot.y);
        ctx.arc(spot.x, spot.y, 0.008 + c * 0.01, 0, TAU);
      }
    });
    stroke(ctx, peel.light, 0.085, () => ctx.arc(-0.02, BODY_Y, 0.6, Math.PI * 1.04, Math.PI * 1.3));
    stroke(ctx, peel.light, 0.085, () => ctx.arc(-0.02, BODY_Y, 0.6, Math.PI * 0.95, Math.PI * 0.955));
  });
}

function halo(fruit: Fruit, draw: () => void) {
  stroke(fruit.ctx, fruit.bg, Math.max(0.07, 3 / fruit.px), draw);
}

const crownHalo = (ctx: Ctx) => {
  ctx.moveTo(-0.2, -0.6);
  ctx.lineTo(-0.38, -0.94);
  ctx.lineTo(0, -1);
  ctx.lineTo(0.38, -0.94);
  ctx.lineTo(0.2, -0.6);
};

function whole(fruit: Fruit) {
  const { ctx } = fruit;
  halo(fruit, () => {
    bodyPath(ctx);
    crownHalo(ctx);
  });
  drawSkin(fruit);
  drawCrown(fruit);
}

// ── The inside ──────────────────────────────────────────────────────────────

/** Cut in two: chambers full of seeds between curved walls. */
function halved(fruit: Fruit) {
  const { ctx, peel, rind, seed, rand, px } = fruit;
  const random = forkRand(rand);
  halo(fruit, () => {
    bodyPath(ctx);
    crownHalo(ctx);
  });
  drawCrown(fruit);
  paint(ctx, peel.mid, () => bodyPath(ctx));
  clipped(ctx, () => bodyPath(ctx), () => {
    paint(ctx, lerpColor(peel.mid, peel.deep, 0.6), () => {
      ctx.arc(0, BODY_Y, 1.4, 0, TAU);
      ctx.moveTo(0.8, BODY_Y - 0.05);
      ctx.arc(-0.05, BODY_Y - 0.05, 0.85, 0, TAU, true);
    });
  });
  paint(ctx, rind.mid, () => bodyPath(ctx, 0.9));
  if (px > 20) stroke(ctx, rind.deep, 0.016, () => bodyPath(ctx, 0.86));

  const core = { x: (random() - 0.5) * 0.12, y: BODY_Y + (random() - 0.5) * 0.12 };
  const count = 5 + Math.floor(random() * 2);
  const start = random() * TAU;
  const curl = (0.25 + random() * 0.3) * (random() < 0.5 ? -1 : 1);
  const walls = Array.from({ length: count }, (_, i) => start + ((i + (random() - 0.5) * 0.36) / count) * TAU);
  const wallTurn = (i: number, r: number) => walls[i % count] + (i >= count ? TAU : 0) + curl * Math.sin((r / 0.66) * Math.PI * 0.8);
  const rim = (turn: number) => {
    // The core is off centre, so measure the way from there to the rind.
    const [dx, dy] = [Math.cos(turn), Math.sin(turn)];
    const [ox, oy] = [core.x, core.y - BODY_Y];
    const along = ox * dx + oy * dy;
    return -along + Math.sqrt(Math.max(0, along * along - (ox * ox + oy * oy) + (BODY * 0.83) ** 2));
  };
  const half = 0.034;
  const seeds: Seed[] = [];
  const from = 0.13;
  for (let i = 0; i < count; i++) {
    const side = (wall: number, sign: number) =>
      Array.from({ length: 6 }, (_, k) => {
        const r = from + (rim(wallTurn(wall, 0.5)) - 0.03 - from) * (k / 5);
        return polar(wallTurn(wall, r) + (sign * half) / r, r);
      });
    const left = side(i, 1);
    const right = side(i + 1, -1);
    const [a, b] = [wallTurn(i, 0.62) + 0.07, wallTurn(i + 1, 0.62) - 0.07];
    const arc = Array.from({ length: 5 }, (_, k) => {
      const turn = a + ((b - a) * (k + 0.5)) / 5;
      return polar(turn, rim(turn));
    });
    const chamber = [...left, ...arc, ...right.reverse()].map(({ x, y }) => ({ x: x + core.x, y: y + core.y }));
    paint(ctx, seed.deep, () => traceClosedPath(ctx, chamber));
  }
  const room = (x: number, y: number) => {
    const [dx, dy] = [x - core.x, y - core.y];
    const r = Math.hypot(dx, dy);
    if (r < from) return 0;
    const turn = Math.atan2(dy, dx);
    let space = rim(turn) - r + fruit.pitch * 0.06;
    for (let i = 0; i < count; i++) {
      const gap = (((turn - wallTurn(i, r)) % TAU) + TAU * 1.5) % TAU - Math.PI;
      space = Math.min(space, Math.abs(gap) * r - half + fruit.pitch * 0.06);
    }
    return space;
  };
  seeds.push(...packSeeds(fruit, room, core, 0.85));
  drawSeeds(ctx, seeds, seed, px);
  paint(ctx, rind.light, () => ctx.arc(core.x, core.y, 0.09, 0, TAU));
}

/** A ragged outline around an opening. */
function ragged(random: Rand, cx: number, cy: number, rx: number, ry: number, turn: number, teeth: number): Point[] {
  return Array.from({ length: teeth * 2 }, (_, i) => {
    const a = (i / (teeth * 2)) * TAU;
    const k = (i % 2 === 0 ? 1.08 : 0.86) * (0.94 + random() * 0.14);
    const [x, y] = [Math.cos(a) * rx * k, Math.sin(a) * ry * k];
    return { x: cx + x * Math.cos(turn) - y * Math.sin(turn), y: cy + x * Math.sin(turn) + y * Math.cos(turn) };
  });
}

/** Ripe and burst: the peel has torn open over the seeds. */
function burst(fruit: Fruit) {
  const { ctx, rind, seed, rand, px, peel } = fruit;
  halo(fruit, () => {
    bodyPath(ctx);
    crownHalo(ctx);
  });
  drawSkin(fruit);
  drawCrown(fruit);
  const random = forkRand(rand);
  const lean = (random() - 0.5) * 0.9;
  const [cx, cy] = [(random() - 0.5) * 0.18, BODY_Y + 0.06];
  const [rx, ry] = [0.4 + random() * 0.08, 0.5 + random() * 0.08];
  const tear = ragged(random, cx, cy, rx, ry, lean, 7);
  const about = (k: number, dx = 0, dy = 0) => tear.map(({ x, y }) => ({ x: cx + (x - cx) * k + dx, y: cy + (y - cy) * k + dy }));
  clipped(ctx, () => bodyPath(ctx), () => {
    paint(ctx, peel.deep, () => traceClosedPath(ctx, about(1.1, 0.02, 0.03), false));
    ctx.lineJoin = 'round';
    paint(ctx, rind.mid, () => traceClosedPath(ctx, about(1.03), false));
    if (px > 20) stroke(ctx, rind.deep, 0.016, () => traceClosedPath(ctx, about(0.93), true));
    const inner = about(0.82);
    paint(ctx, seed.deep, () => traceClosedPath(ctx, inner));
    // Two skins run through the opening.
    const wall = (x: number, y: number) => {
      const u = (x - cx) * Math.cos(-lean) - (y - cy) * Math.sin(-lean);
      const v = (x - cx) * Math.sin(-lean) + (y - cy) * Math.cos(-lean);
      return Math.abs(v - 0.12 * Math.sin(u * 5) - 0.02);
    };
    const room = (x: number, y: number) => {
      const u = (x - cx) * Math.cos(-lean) - (y - cy) * Math.sin(-lean);
      const v = (x - cx) * Math.sin(-lean) + (y - cy) * Math.cos(-lean);
      const edge = (1 - Math.hypot(u / (rx * 0.84), v / (ry * 0.84))) * Math.min(rx, ry);
      return Math.min(edge + fruit.pitch * 0.2, wall(x, y) - 0.02 + fruit.pitch * 0.06);
    };
    stroke(ctx, rind.mid, 0.05, () => {
      for (let i = 0; i <= 12; i++) {
        const u = (i / 12 - 0.5) * rx * 1.8;
        const v = 0.12 * Math.sin(u * 5) + 0.02;
        ctx.lineTo(cx + u * Math.cos(lean) - v * Math.sin(lean), cy + u * Math.sin(lean) + v * Math.cos(lean));
      }
    });
    drawSeeds(ctx, packSeeds(fruit, room, { x: cx, y: cy }, 0.7), seed, px);
  });
}

/** Scored and folded open: the peel spreads like the petals of a flower. */
function blossom(fruit: Fruit) {
  const { ctx, peel, rind, seed, rand, px } = fruit;
  const random = forkRand(rand);
  const count = 5 + Math.floor(random() * 2);
  const start = random() * TAU;
  const width = count === 5 ? 0.46 : 0.4;
  const petal = (k: number, base: number) => {
    // Along +x: the tip of the peel is at 1.
    ctx.moveTo(base, -0.06);
    ctx.bezierCurveTo(0.3, -width * 0.86 * k, 0.72, -width * 1.02 * k, 0.5 + 0.49 * k, -0.05);
    ctx.quadraticCurveTo(0.5 + 0.52 * k, 0, 0.5 + 0.49 * k, 0.05);
    ctx.bezierCurveTo(0.72, width * 1.02 * k, 0.3, width * 0.86 * k, base, 0.06);
    ctx.closePath();
  };
  const each = (draw: (i: number) => void) => {
    for (let i = 0; i < count; i++) {
      ctx.save();
      ctx.rotate(start + (i / count) * TAU);
      draw(i);
      ctx.restore();
    }
  };
  each(() => halo(fruit, () => petal(1, 0)));
  each(() => {
    paint(ctx, peel.deep, () => petal(1, 0));
    paint(ctx, peel.mid, () => petal(0.95, 0));
    paint(ctx, rind.mid, () => petal(0.8, 0));
    if (px > 20) {
      stroke(ctx, rind.deep, 0.018, () => {
        for (const side of [-1, 0, 1]) {
          ctx.moveTo(0.7, side * 0.05);
          ctx.quadraticCurveTo(0.78, side * 0.1, 0.83 - Math.abs(side) * 0.05, side * 0.13);
        }
      });
    }
    const cluster = (k: number) => {
      ctx.moveTo(0.1, 0);
      ctx.bezierCurveTo(0.26, -width * 0.62 * k, 0.58 * k, -width * 0.7 * k, 0.7 * k, 0);
      ctx.bezierCurveTo(0.58 * k, width * 0.7 * k, 0.26, width * 0.62 * k, 0.1, 0);
    };
    paint(ctx, seed.deep, () => cluster(1));
    const room = (x: number, y: number) => {
      const t = (x - 0.1) / 0.6;
      if (t < 0 || t > 1) return 0;
      return Math.min(width * 0.52 * Math.sin(Math.PI * t ** 0.9) ** 0.7 - Math.abs(y), 0.7 - x) + fruit.pitch * 0.2;
    };
    drawSeeds(ctx, packSeeds(fruit, room, { x: 0.05, y: 0 }, 0.75), seed, px);
  });
  paint(ctx, rind.mid, () => ctx.arc(0, 0, 0.17, 0, TAU));
  paint(ctx, rind.deep, () => ctx.arc(0, 0, 0.05, 0, TAU));
}

/** A broken piece of peel with its seeds. */
function chunk(fruit: Fruit) {
  const { ctx, peel, rind, seed, px } = fruit;
  ctx.translate(0, -0.34);
  const shell = (k: number, top: number) => {
    ctx.moveTo(-0.95 * k, top);
    ctx.bezierCurveTo(-0.95 * k, 0.62 * k, -0.5 * k, 1.12 * k, 0, 1.12 * k);
    ctx.bezierCurveTo(0.5 * k, 1.12 * k, 0.95 * k, 0.62 * k, 0.95 * k, top);
    ctx.quadraticCurveTo(0.5 * k, top + 0.16 * k, 0.1, top - 0.02);
    ctx.quadraticCurveTo(-0.4 * k, top - 0.14 * k, -0.95 * k, top);
  };
  halo(fruit, () => shell(1, 0));
  paint(ctx, peel.deep, () => shell(1, 0));
  paint(ctx, peel.mid, () => shell(0.96, 0));
  paint(ctx, rind.mid, () => shell(0.85, 0));
  paint(ctx, seed.deep, () => shell(0.72, -0.06));
  const room = (x: number, y: number) => Math.min(0.72 - Math.hypot(x * 1.02, y * 0.9), y + 0.14) + fruit.pitch * 0.14;
  stroke(ctx, rind.mid, 0.05, () => {
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(0.1, 0.4, 0, 0.8);
  });
  drawSeeds(ctx, packSeeds(fruit, (x, y) => Math.min(room(x, y), Math.abs(x - 0.09 * Math.sin((y / 0.8) * Math.PI)) - 0.02 + fruit.pitch * 0.08), { x: 0, y: -0.3 }, 1.2), seed, px);
}

// ── Leaves ──────────────────────────────────────────────────────────────────

/** A long glossy leaf from (0, 0) to (1, 0). */
function drawLeaf(ctx: Ctx, tone: Tone, px: number, bend: number) {
  const half = (side: number, color: string) =>
    paint(ctx, color, () => {
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(0.2, side * 0.21 + bend * 0.5, 0.62, side * 0.24 + bend, 1, bend * 0.4);
      ctx.quadraticCurveTo(0.5, bend * 0.95, 0, 0);
    });
  half(-1, tone.mid);
  half(1, lerpColor(tone.mid, tone.deep, 0.6));
  if (px < 18) return;
  stroke(ctx, tone.light, 0.017, () => {
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(0.5, bend * 0.95, 0.94, bend * 0.42);
    if (px < 40) return;
    for (const x of [0.22, 0.38, 0.54, 0.7]) {
      const y = bend * 0.95 * 2 * x * (1 - x) + bend * 0.4 * x * x;
      const wide = 0.1 * Math.sin(Math.PI * x ** 0.9);
      for (const side of [-1, 1]) {
        ctx.moveTo(x, y);
        ctx.lineTo(x + 0.08, y + side * wide);
      }
    }
  });
}

/** A twig with pairs of leaves, inside a circle of radius 1. */
function drawTwig(ctx: Ctx, tone: Tone, bark: string, px: number, rand: Rand) {
  const bend = (rand() - 0.5) * 0.5;
  const at = (t: number) => ({ x: -0.92 + t * 1.25, y: bend * Math.sin(t * Math.PI) - bend * 0.5 });
  stroke(ctx, bark, 0.05, () => {
    ctx.moveTo(at(0).x, at(0).y);
    ctx.quadraticCurveTo(at(0.5).x, at(0.5).y + bend * 0.5, at(1).x, at(1).y);
  });
  for (const [t, turn, length] of [[0.2, 0.75, 0.66], [0.34, -0.7, 0.72], [0.6, 0.62, 0.64], [0.74, -0.58, 0.6], [1, 0.05, 0.62]]) {
    ctx.save();
    ctx.translate(at(t).x, at(t).y);
    ctx.rotate(turn);
    ctx.scale(length, length);
    drawLeaf(ctx, tone, px * length, Math.sign(turn) * -0.06);
    ctx.restore();
  }
}

const FRUITS = [halved, blossom, burst, whole, halved, burst];
const PIECES = [whole, chunk, halved, chunk, blossom];

function gridOf<T extends Point>(things: readonly T[], cell: number): Map<string, T[]> {
  const grid = new Map<string, T[]>();
  for (const thing of things) {
    const key = `${Math.floor(thing.x / cell)},${Math.floor(thing.y / cell)}`;
    const list = grid.get(key);
    if (list) list.push(thing);
    else grid.set(key, [thing]);
  }
  return grid;
}

interface Sprout {
  x: number;
  y: number;
  turn: number;
  length: number;
  bend: number;
}

// scheme-mode: semantic — peel and seeds from the warm palette colours, pale walls, green for leaves
export const pomegranateSeedBursts: PatternGenerator = {
  name: 'pomegranate-seed-bursts',
  displayName: 'Pomegranate Seed Bursts',
  description:
    'Ripe pomegranates whole, halved, torn open and spread like flowers, with curved pale walls, packed shining seeds, little crowns, glossy leaves and loose seeds. Autumn fruit, botanical, granada.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fruitSize = getParam(options, paramDefs, 'fruitSize');
    const seedCount = getParam(options, paramDefs, 'seedCount');
    const leaves = getParam(options, paramDefs, 'leaves');
    const granularity = getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.6);
    const pool = withoutColor(visible.length > 0 ? visible : fgColors, bg);
    const tone = (color: string): Tone => ({ mid: color, light: lerpColor(color, pale, 0.6), deep: lerpColor(color, ink, 0.45) });
    const green = nearestHue(pool, 135);
    // Cream shares a hue with amber, but a cream fruit looks unripe.
    const vivid = pool.filter((color) => rgbToHsl(...hexToRgb(color)).s >= 25 && contrastRatio(color, pale) >= 1.3);
    const warm = withoutColor(vivid.length > 1 ? vivid : pool, green);
    const [red, pink, plum, amber] = [nearestHue(warm, 5), nearestHue(warm, 350), nearestHue(warm, 325), nearestHue(warm, 40)];
    const rindOf = (peel: string): Tone => {
      const mid = lerpColor(pale, peel, 0.1);
      return { mid, light: pale, deep: lerpColor(mid, peel, 0.45) };
    };
    const seedOn = (ground: string, roll: number): Tone => {
      const wanted = roll < 0.5 ? red : roll < 0.75 ? pink : plum;
      return tone(contrastingColor(ground, [wanted, red, ...warm, ink], 2));
    };
    const leafTone = tone(contrastRatio(green, ink) < 1.4 ? lerpColor(green, pale, 0.3) : green);

    const unit = Math.min(width, height) / granularity;
    // Lay the fruit out past the canvas too: what lies there decides where small things go.
    const margin = 0.6 * unit;
    const [wide, tall] = [width + margin * 2, height + margin * 2];
    const fruits = tossLayout(rand, {
      width: wide,
      height: tall,
      granularity: Math.min(wide, tall) / unit,
      gap: 0.03,
      tiers: [
        { radius: 0.255 * fruitSize, jitter: 0.1 },
        { radius: 0.142 * fruitSize, jitter: 0.12 },
        { radius: 0.088 * fruitSize, jitter: 0.12, fill: 0.7 },
      ],
    }).map((item) => ({ ...item, x: item.x - margin, y: item.y - margin }));

    const sprouts: Sprout[] = [];
    const placed = fruits.map((item) => {
      const rolls = Array.from({ length: 5 }, item.rand);
      const tilt = (rolls[0] - 0.5) * 2.4;
      const around = forkRand(item.rand);
      for (let i = 0; i < (item.tier === 2 ? 0 : 4); i++) {
        const [there, spread, length, bend] = [around(), around(), around(), around()];
        if (there > leaves * 0.85) continue;
        const turn = tilt + Math.PI / 2 + (i - 1.5) * 1.15 + (spread - 0.5) * 0.5;
        sprouts.push({ x: item.x + Math.cos(turn) * item.r * 0.55, y: item.y + Math.sin(turn) * item.r * 0.55, turn, length: item.r * (0.86 + length * 0.2), bend: (bend - 0.5) * 0.3 });
      }
      return { ...item, rolls, tilt };
    });

    // Nothing reaches further than one cell, so nine cells hold all that can be in the way.
    const cell = 0.56 * unit;
    const fruitGrid = gridOf(fruits, cell);
    const sproutGrid = gridOf(sprouts, cell);
    const near = <T,>(grid: ReadonlyMap<string, T[]>, x: number, y: number): T[] =>
      [-1, 0, 1].flatMap((dy) => [-1, 0, 1].flatMap((dx) => grid.get(`${Math.floor(x / cell) + dx},${Math.floor(y / cell) + dy}`) ?? []));
    const small = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [
        { radius: 0.075, jitter: 0.15 },
        { radius: 0.026, jitter: 0.25, fill: 0.5 },
        { radius: 0.014, jitter: 0.25, fill: 0.3 },
      ],
      accept: (x, y, r) =>
        near(fruitGrid, x, y).every((fruit) => Math.hypot(fruit.x - x, fruit.y - y) > fruit.r + r + unit * 0.012) &&
        near(sproutGrid, x, y).every((leaf) => {
          const [dx, dy] = [x - leaf.x, y - leaf.y];
          const along = Math.max(0, Math.min(leaf.length, dx * Math.cos(leaf.turn) + dy * Math.sin(leaf.turn)));
          return Math.hypot(dx - Math.cos(leaf.turn) * along, dy - Math.sin(leaf.turn) * along) > leaf.length * 0.17 + r;
        }),
    });

    const bark = lerpColor(leafTone.mid, ink, 0.35);
    for (const { x, y, turn, length, bend } of sprouts) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      ctx.scale(length, length);
      drawLeaf(ctx, leafTone, length, bend);
      ctx.restore();
    }
    const drawSmall = ({ x, y, r, rotation, tier, rand: random }: TossItem) => {
      const [roll, there] = [random(), random()];
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rotation);
      ctx.scale(r, r);
      if (tier === 0) {
        if (there < leaves) drawTwig(ctx, leafTone, bark, r, random);
        else drawSeeds(ctx, [0, 1, 2].map((i) => ({ ...polar((i / 3) * TAU, 0.42), turn: (i / 3) * TAU - Math.PI / 2, size: 0.72 })), seedOn(bg, roll), r);
      } else if (r > 1.5) drawSeeds(ctx, [{ x: 0, y: 0.05, turn: 0, size: 1.7 }], seedOn(bg, roll), r);
      ctx.restore();
    };
    small.forEach(drawSmall);

    const turnOf = forkRand(rand)();
    placed.forEach(({ x, y, r, tier, rolls: [, kind, peelRoll, seedRoll], tilt, rand: random }) => {
      if (x < -r * 1.1 || x > width + r * 1.1 || y < -r * 1.1 || y > height + r * 1.1) return;
      const list = tier === 0 ? FRUITS : PIECES;
      const draw = list[Math.floor(((kind + turnOf) % 1) * list.length)];
      const color = peelRoll < 0.46 ? red : peelRoll < 0.66 ? pink : peelRoll < 0.84 ? plum : amber;
      const peel = contrastRatio(color, ink) < 1.3 ? lerpColor(color, pale, 0.25) : color;
      const pitch = Math.max(0.148 / Math.sqrt(seedCount), 3 / r);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(tilt);
      ctx.scale(r, r);
      draw({ ctx, peel: tone(peel), rind: rindOf(peel), seed: seedOn(rindOf(peel).mid, seedRoll), bg, rand: random, pitch, px: r });
      ctx.restore();
    });
  },
};
