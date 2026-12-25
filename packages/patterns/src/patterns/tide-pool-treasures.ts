import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHsl,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  forkPlaces,
  nearestHue,
  pictureTest,
  traceClosedPath,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'poolSize', label: 'Pool Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'creatures', label: 'Creatures', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'ripples', label: 'Light Ripples', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Distance between pool centres and between boulders, as shares of the canvas's short side. */
const POOL_STEP = 0.63;
const ROCK_STEP = 0.155;
/** Boulders whose centre is this close to the border of a pool's territory are kept. */
const ROCK_BAND = 0.072;
/** How far boulders reach into a pool from that border. */
const SHORE = 0.125;

type Ctx = CanvasRenderingContext2D;

interface Paint {
  main: string;
  second: string;
  line: string;
  gap: string;
  gapWidth: number;
  thin: number;
}

function cut(ctx: Ctx, fill: string, gap: string, width: number) {
  ctx.lineJoin = 'round';
  ctx.strokeStyle = gap;
  ctx.lineWidth = width;
  ctx.stroke();
  ctx.fillStyle = fill;
  ctx.fill();
}

/** One straight side of a cell: its outward direction and its distance from the centre. */
interface Side {
  angle: number;
  reach: number;
}

/** Distance from a cell's centre to its rounded border, by direction. */
function roundedReach(sides: readonly Side[], roundness: number) {
  return (angle: number) => {
    let sum = 0;
    for (const side of sides) {
      const facing = Math.cos(angle - side.angle);
      if (facing > 0) sum += (facing / side.reach) ** roundness;
    }
    return sum ** (-1 / roundness);
  };
}

function polar(reach: (angle: number) => number, count: number, share = 1, grow = 0) {
  return Array.from({ length: count }, (_, i) => {
    const angle = (i / count) * TAU;
    const r = reach(angle) * share + grow;
    return { x: Math.cos(angle) * r, y: Math.sin(angle) * r };
  });
}

// ── Creatures, each about 1 in radius around its centre. ────────────────────

function drawStarfish(ctx: Ctx, paint: Paint, random: Rand) {
  const slim = random() < 0.6;
  const bends = Array.from({ length: 5 }, () => (random() - 0.5) * 0.34);
  const waist = slim ? 0.36 : 0.52;
  const half = slim ? 0.17 : 0.26;
  const arm = (k: number, along: number, side: number) => {
    const a = (k / 5) * TAU - Math.PI / 2 + bends[k] * along * along;
    return { x: Math.cos(a) * along - Math.sin(a) * side, y: Math.sin(a) * along + Math.cos(a) * side };
  };
  const outline = Array.from({ length: 5 }, (_, k) => {
    const valley = ((k - 0.5) / 5) * TAU - Math.PI / 2;
    return [
      { x: Math.cos(valley) * waist, y: Math.sin(valley) * waist },
      arm(k, 0.6, -half),
      arm(k, 0.92, -half * 0.55),
      arm(k, 1.02, 0),
      arm(k, 0.92, half * 0.55),
      arm(k, 0.6, half),
    ];
  }).flat();
  ctx.beginPath();
  traceClosedPath(ctx, outline);
  cut(ctx, paint.main, paint.gap, paint.gapWidth * 2);
  ctx.fillStyle = paint.second;
  ctx.beginPath();
  const dot = (x: number, y: number, r: number) => {
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  };
  dot(0, 0, 0.09);
  for (let k = 0; k < 5; k++) {
    for (const [i, along] of [0.24, 0.41, 0.57, 0.72, 0.86].entries()) {
      const p = arm(k, along, 0);
      dot(p.x, p.y, 0.068 - i * 0.008);
    }
    for (const along of [0.32, 0.5, 0.66]) {
      for (const side of [-1, 1]) {
        const p = arm(k, along, side * half * (slim ? 0.62 : 0.66));
        dot(p.x, p.y, 0.034);
      }
    }
  }
  ctx.fill();
}

function drawUrchin(ctx: Ctx, paint: Paint, random: Rand) {
  const spines = 34;
  const lengths = Array.from({ length: spines }, () => 0.86 + random() * 0.18);
  const trace = () => {
    ctx.beginPath();
    lengths.forEach((length, i) => {
      const a = (i / spines) * TAU;
      const long = i % 2 ? length : length * 0.84;
      const w = 0.055;
      ctx.moveTo(Math.cos(a - w * 1.7) * 0.5, Math.sin(a - w * 1.7) * 0.5);
      ctx.lineTo(Math.cos(a) * long, Math.sin(a) * long);
      ctx.lineTo(Math.cos(a + w * 1.7) * 0.5, Math.sin(a + w * 1.7) * 0.5);
      ctx.closePath();
    });
    ctx.moveTo(0.6, 0);
    ctx.arc(0, 0, 0.6, 0, TAU);
  };
  trace();
  cut(ctx, paint.line, paint.gap, paint.gapWidth * 1.4);
  ctx.fillStyle = paint.main;
  ctx.beginPath();
  ctx.arc(0, 0, 0.55, 0, TAU);
  ctx.fill();
  // Five double rows of dots run from the middle, as on a real shell
  ctx.fillStyle = paint.second;
  ctx.beginPath();
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * TAU - Math.PI / 2;
    for (const [r, size] of [[0.17, 0.028], [0.27, 0.036], [0.37, 0.04], [0.46, 0.034]]) {
      for (const side of [-1, 1]) {
        const at = a + side * 0.13;
        ctx.moveTo(Math.cos(at) * r + size, Math.sin(at) * r);
        ctx.arc(Math.cos(at) * r, Math.sin(at) * r, size, 0, TAU);
      }
    }
  }
  ctx.moveTo(0.07, 0);
  ctx.arc(0, 0, 0.07, 0, TAU);
  ctx.fill();
}

function drawAnemone(ctx: Ctx, paint: Paint, random: Rand) {
  const rings = [
    { count: 20, from: 0.4, to: 0.98, w: 0.1, fill: paint.line },
    { count: 16, from: 0.34, to: 0.76, w: 0.095, fill: paint.main },
  ];
  for (const [ring, { count, from, to, w, fill }] of rings.entries()) {
    const tips: [number, number][] = [];
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const a = ((i + ring * 0.5) / count) * TAU;
      const long = to * (0.9 + random() * 0.12);
      const bend = (random() - 0.5) * 0.3;
      const at = (along: number, side: number, turn: number) => [
        Math.cos(a + turn) * along - Math.sin(a + turn) * side,
        Math.sin(a + turn) * along + Math.cos(a + turn) * side,
      ];
      const [tx, ty] = at(long - w * 0.6, 0, bend);
      const [ax, ay] = at(from, -w * 0.45, 0);
      const [bx, by] = at(from, w * 0.45, 0);
      const [c1x, c1y] = at((from + long) / 2, -w * 0.7, bend * 0.3);
      const [c2x, c2y] = at((from + long) / 2, w * 0.7, bend * 0.3);
      const [lx, ly] = at(long - w * 0.6, -w * 0.62, bend);
      const [rx, ry] = at(long - w * 0.6, w * 0.62, bend);
      ctx.moveTo(ax, ay);
      ctx.quadraticCurveTo(c1x, c1y, lx, ly);
      ctx.arc(tx, ty, w * 0.62, a + bend - Math.PI / 2, a + bend + Math.PI / 2);
      ctx.lineTo(rx, ry);
      ctx.quadraticCurveTo(c2x, c2y, bx, by);
      ctx.closePath();
      tips.push([tx, ty]);
    }
    cut(ctx, fill, paint.gap, paint.gapWidth * 1.3);
    ctx.fillStyle = paint.second;
    ctx.beginPath();
    for (const [x, y] of tips) {
      ctx.moveTo(x + w * 0.5, y);
      ctx.arc(x, y, w * 0.5, 0, TAU);
    }
    ctx.fill();
  }
  ctx.beginPath();
  ctx.arc(0, 0, 0.42, 0, TAU);
  cut(ctx, paint.main, paint.gap, paint.gapWidth);
  ctx.strokeStyle = paint.line;
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(0.035, paint.thin);
  ctx.beginPath();
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * TAU;
    ctx.moveTo(Math.cos(a) * 0.2, Math.sin(a) * 0.2);
    ctx.lineTo(Math.cos(a) * 0.35, Math.sin(a) * 0.35);
  }
  ctx.stroke();
  ctx.fillStyle = paint.line;
  ctx.beginPath();
  ctx.ellipse(0, 0, 0.13, 0.07, 0.5, 0, TAU);
  ctx.fill();
}

function drawCrab(ctx: Ctx, paint: Paint, random: Rand) {
  const wave = random() * 0.16;
  const { gapWidth, gap } = paint;
  // Walking legs
  const legs = [[-0.36, -0.12, 0.98, -0.3], [-0.38, 0.06, 1.04, 0.08], [-0.36, 0.2, 0.96, 0.42], [-0.3, 0.3, 0.76, 0.7]];
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [color, w] of [[gap, 0.11 + gapWidth * 2], [paint.line, 0.11]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = w;
    ctx.beginPath();
    for (const [x, y, tx, ty] of legs) {
      for (const side of [-1, 1]) {
        ctx.moveTo(x * -side * 0.9, y);
        ctx.quadraticCurveTo(side * tx * 0.74, ty * 0.5 + y * 0.3 - 0.13, side * tx, ty + wave * side * 0.4);
      }
    }
    // Arms
    for (const side of [-1, 1]) {
      ctx.moveTo(side * 0.4, -0.2);
      ctx.quadraticCurveTo(side * 0.82, -0.3, side * 0.66, -0.6);
    }
    ctx.stroke();
  }
  // Claws, one bigger than the other
  for (const [side, size] of [[-1, 1.18], [1, 0.92]]) {
    ctx.save();
    ctx.translate(side * 0.64, -0.6);
    ctx.scale(side * size, size);
    ctx.rotate(-0.5 - wave);
    ctx.beginPath();
    ctx.moveTo(-0.06, 0.12);
    ctx.bezierCurveTo(-0.32, -0.02, -0.28, -0.4, -0.02, -0.5);
    ctx.quadraticCurveTo(-0.08, -0.32, 0.02, -0.2);
    ctx.quadraticCurveTo(0.08, -0.34, 0.2, -0.42);
    ctx.bezierCurveTo(0.32, -0.2, 0.22, 0.1, 0.06, 0.13);
    ctx.closePath();
    cut(ctx, paint.main, gap, gapWidth * 1.6);
    ctx.restore();
  }
  // Eyes on short stalks
  ctx.strokeStyle = paint.line;
  ctx.lineWidth = 0.07;
  ctx.beginPath();
  for (const side of [-1, 1]) {
    ctx.moveTo(side * 0.15, -0.3);
    ctx.lineTo(side * 0.18, -0.5);
  }
  ctx.stroke();
  // Shell
  ctx.beginPath();
  ctx.moveTo(-0.6, -0.12);
  ctx.bezierCurveTo(-0.5, -0.42, -0.22, -0.42, 0, -0.38);
  ctx.bezierCurveTo(0.22, -0.42, 0.5, -0.42, 0.6, -0.12);
  ctx.bezierCurveTo(0.58, 0.18, 0.34, 0.42, 0, 0.44);
  ctx.bezierCurveTo(-0.34, 0.42, -0.58, 0.18, -0.6, -0.12);
  cut(ctx, paint.main, gap, gapWidth * 2);
  ctx.fillStyle = paint.second;
  ctx.beginPath();
  for (const [x, y, r] of [[0, -0.2, 0.06], [-0.2, -0.16, 0.05], [0.2, -0.16, 0.05], [-0.38, -0.12, 0.04], [0.38, -0.12, 0.04], [-0.1, 0.0, 0.035], [0.1, 0.0, 0.035]]) {
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  }
  ctx.fill();
  ctx.strokeStyle = paint.line;
  ctx.lineWidth = Math.max(0.045, paint.thin);
  ctx.beginPath();
  ctx.moveTo(-0.3, 0.12);
  ctx.quadraticCurveTo(-0.14, 0.24, 0, 0.14);
  ctx.quadraticCurveTo(0.14, 0.24, 0.3, 0.12);
  ctx.stroke();
  ctx.fillStyle = paint.line;
  ctx.beginPath();
  for (const side of [-1, 1]) {
    ctx.moveTo(side * 0.18 + 0.07, -0.52);
    ctx.arc(side * 0.18, -0.52, 0.07, 0, TAU);
  }
  ctx.fill();
}

/** Sea slug: a frilled body with two horns and a plume. */
function drawSeaSlug(ctx: Ctx, paint: Paint, random: Rand) {
  const phase = random() * TAU;
  const bend = (random() - 0.5) * 0.5;
  const spine = (t: number) => ({ x: -0.95 + t * 1.9, y: Math.sin(t * Math.PI) * bend });
  const outline = (width: number, wave: number) => {
    const points = [];
    for (const side of [1, -1]) {
      for (let i = 0; i <= 13; i++) {
        const t = (side > 0 ? i : 13 - i) / 13;
        const p = spine(t);
        const w = width * Math.sin(Math.PI * (0.08 + t * 0.86)) ** 0.6 + (i % 2 ? wave : -wave) * Math.sin(Math.PI * t);
        points.push({ x: p.x, y: p.y + side * w });
      }
    }
    return points;
  };
  ctx.beginPath();
  traceClosedPath(ctx, outline(0.4, 0.045));
  cut(ctx, paint.second, paint.gap, paint.gapWidth * 2);
  ctx.beginPath();
  traceClosedPath(ctx, outline(0.27, 0));
  ctx.fillStyle = paint.main;
  ctx.fill();
  ctx.fillStyle = paint.second;
  ctx.beginPath();
  for (let i = 0; i < 9; i++) {
    const p = spine(0.3 + i * 0.062);
    const y = p.y + Math.sin(phase + i * 2.3) * 0.13;
    ctx.moveTo(p.x + 0.045, y);
    ctx.arc(p.x, y, 0.045, 0, TAU);
  }
  ctx.fill();
  ctx.strokeStyle = paint.line;
  ctx.lineCap = 'round';
  ctx.lineWidth = 0.075;
  ctx.beginPath();
  const head = spine(0.88);
  for (const side of [-1, 1]) {
    ctx.moveTo(head.x - 0.04, head.y + side * 0.09);
    ctx.lineTo(head.x + 0.2, head.y + side * 0.22);
  }
  const tail = spine(0.16);
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * TAU;
    ctx.moveTo(tail.x, tail.y);
    ctx.quadraticCurveTo(tail.x + Math.cos(a) * 0.1, tail.y + Math.sin(a) * 0.1, tail.x + Math.cos(a + 0.4) * 0.2, tail.y + Math.sin(a + 0.4) * 0.2);
  }
  ctx.stroke();
}

/** Small rock-pool fish seen from above. */
function drawGoby(ctx: Ctx, paint: Paint, random: Rand) {
  const bend = random() < 0.5 ? -0.24 : 0.24;
  const at = (t: number, side: number) => ({ x: 1 - t * 1.7, y: Math.sin(t * 2.6) * bend * t + side });
  ctx.fillStyle = paint.second;
  ctx.beginPath();
  for (const side of [-1, 1]) {
    const p = at(0.3, side * 0.2);
    ctx.moveTo(p.x, p.y);
    ctx.bezierCurveTo(p.x + 0.04, p.y + side * 0.32, p.x - 0.22, p.y + side * 0.42, p.x - 0.38, p.y + side * 0.26);
    ctx.quadraticCurveTo(p.x - 0.24, p.y + side * 0.1, p.x - 0.2, p.y);
  }
  const root = at(0.95, 0);
  ctx.moveTo(root.x + 0.08, root.y);
  ctx.quadraticCurveTo(root.x - 0.16, root.y - 0.24, root.x - 0.38, root.y - 0.16 + bend * 0.3);
  ctx.quadraticCurveTo(root.x - 0.28, root.y, root.x - 0.36, root.y + 0.2 + bend * 0.3);
  ctx.quadraticCurveTo(root.x - 0.14, root.y + 0.2, root.x + 0.08, root.y);
  ctx.fill();
  const widths = [0.02, 0.16, 0.25, 0.27, 0.23, 0.17, 0.1, 0.05];
  const outline = [...widths.map((w, i) => at(i / 7, w)), ...widths.map((w, i) => at(i / 7, -w)).reverse()];
  ctx.beginPath();
  traceClosedPath(ctx, outline);
  cut(ctx, paint.main, paint.gap, paint.gapWidth * 1.6);
  ctx.strokeStyle = paint.line;
  ctx.lineCap = 'round';
  ctx.lineWidth = 0.085;
  ctx.beginPath();
  for (const [t, w] of [[0.44, 0.17], [0.58, 0.13], [0.72, 0.08], [0.85, 0.04]]) {
    const [a, b] = [at(t, -w), at(t, w)];
    ctx.moveTo(a.x, a.y);
    ctx.quadraticCurveTo((a.x + b.x) / 2 - 0.08, (a.y + b.y) / 2, b.x, b.y);
  }
  ctx.stroke();
  ctx.fillStyle = paint.line;
  ctx.beginPath();
  for (const side of [-1, 1]) {
    const p = at(0.15, side * 0.13);
    ctx.moveTo(p.x + 0.06, p.y);
    ctx.arc(p.x, p.y, 0.06, 0, TAU);
  }
  ctx.fill();
}

/** Hermit crab: a coiled shell with claws and legs reaching out to the right. */
function drawHermitCrab(ctx: Ctx, paint: Paint, random: Rand) {
  const lift = random() * 0.12;
  ctx.lineCap = 'round';
  for (const [color, w] of [[paint.gap, 0.13 + paint.gapWidth * 2], [paint.second, 0.13]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = w;
    ctx.beginPath();
    for (const [tx, ty] of [[0.98, 0.42], [0.8, 0.7], [0.5, 0.86]]) {
      ctx.moveTo(0.24, 0.24);
      ctx.quadraticCurveTo(tx * 0.9, ty * 0.45, tx, ty);
    }
    ctx.stroke();
  }
  for (const [x, y, size, turn] of [[0.74, 0.02 - lift, 1, 0.5], [0.72, 0.3, 0.7, 1.0]]) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn);
    ctx.scale(size, size);
    ctx.beginPath();
    ctx.moveTo(-0.34, 0.06);
    ctx.bezierCurveTo(-0.2, -0.24, 0.14, -0.24, 0.32, -0.06);
    ctx.lineTo(0.08, 0.02);
    ctx.lineTo(0.3, 0.12);
    ctx.bezierCurveTo(0.1, 0.24, -0.2, 0.22, -0.34, 0.06);
    cut(ctx, paint.second, paint.gap, paint.gapWidth * 1.6);
    ctx.restore();
  }
  // Shell with three whorls and a pointed top
  ctx.beginPath();
  ctx.moveTo(-0.98, -0.66);
  ctx.bezierCurveTo(-0.5, -0.84, 0.2, -0.76, 0.42, -0.24);
  ctx.bezierCurveTo(0.62, 0.26, 0.24, 0.62, -0.16, 0.54);
  ctx.bezierCurveTo(-0.62, 0.46, -0.84, -0.1, -0.98, -0.66);
  cut(ctx, paint.main, paint.gap, paint.gapWidth * 2);
  ctx.strokeStyle = paint.line;
  ctx.lineWidth = Math.max(0.07, paint.thin);
  ctx.beginPath();
  ctx.moveTo(-0.88, -0.28);
  ctx.quadraticCurveTo(-0.66, -0.4, -0.62, -0.73);
  ctx.moveTo(-0.72, 0.1);
  ctx.quadraticCurveTo(-0.3, -0.16, -0.24, -0.76);
  ctx.moveTo(-0.42, 0.4);
  ctx.quadraticCurveTo(0.12, 0.2, 0.2, -0.54);
  ctx.stroke();
}

/** Limpet: a ribbed cone seen from above. */
function drawLimpet(ctx: Ctx, paint: Paint, random: Rand) {
  const [ox, oy] = [(random() - 0.5) * 0.3, -0.12];
  const ribs = 14;
  ctx.beginPath();
  traceClosedPath(ctx, Array.from({ length: ribs * 2 }, (_, i) => {
    const a = (i / (ribs * 2)) * TAU;
    const r = i % 2 ? 0.9 : 1;
    return { x: Math.cos(a) * r, y: Math.sin(a) * r * 0.84 };
  }));
  cut(ctx, paint.main, paint.gap, paint.gapWidth * 2);
  ctx.strokeStyle = paint.line;
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(0.055, paint.thin);
  ctx.beginPath();
  for (let i = 0; i < ribs; i++) {
    const a = ((i + 0.25) / ribs) * TAU;
    const [ex, ey] = [Math.cos(a) * 0.84, Math.sin(a) * 0.7];
    ctx.moveTo(ox + (ex - ox) * 0.34, oy + (ey - oy) * 0.34);
    ctx.lineTo(ex, ey);
  }
  ctx.stroke();
  ctx.fillStyle = paint.second;
  ctx.beginPath();
  ctx.ellipse(ox, oy, 0.24, 0.2, 0, 0, TAU);
  ctx.fill();
}

function drawPeriwinkle(ctx: Ctx, paint: Paint) {
  ctx.beginPath();
  ctx.moveTo(0.96, 0.3);
  ctx.bezierCurveTo(1.04, -0.5, 0.3, -0.98, -0.3, -0.76);
  ctx.bezierCurveTo(-1.02, -0.5, -0.98, 0.5, -0.24, 0.72);
  ctx.bezierCurveTo(0.24, 0.86, 0.8, 0.8, 0.96, 0.3);
  cut(ctx, paint.main, paint.gap, paint.gapWidth * 2);
  ctx.strokeStyle = paint.line;
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(0.12, paint.thin);
  ctx.beginPath();
  for (let i = 0; i <= 30; i++) {
    const a = (i / 30) * TAU * 1.6 + 0.4;
    const r = 0.74 * (1 - i / 33);
    ctx.lineTo(Math.cos(a) * r - 0.06, Math.sin(a) * r * 0.86);
  }
  ctx.stroke();
}

function drawScallop(ctx: Ctx, paint: Paint) {
  ctx.beginPath();
  ctx.moveTo(-0.34, 0.86);
  ctx.lineTo(0.34, 0.86);
  ctx.lineTo(0.22, 0.62);
  const lobes = 7;
  for (let i = 0; i < lobes; i++) {
    const at = (k: number) => {
      const a = 0.32 - (k / lobes) * (Math.PI + 0.64);
      return [Math.cos(a) * 0.94, 0.06 + Math.sin(a) * 0.88];
    };
    const [x, y] = at(i);
    const [mx, my] = at(i + 0.5);
    const [ex, ey] = at(i + 1);
    if (i === 0) ctx.lineTo(x, y);
    ctx.quadraticCurveTo(mx * 1.2, my * 1.2, ex, ey);
  }
  ctx.lineTo(-0.22, 0.62);
  ctx.closePath();
  cut(ctx, paint.main, paint.gap, paint.gapWidth * 2);
  ctx.strokeStyle = paint.line;
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(0.075, paint.thin);
  ctx.beginPath();
  for (let i = 1; i < lobes; i++) {
    const a = 0.32 - (i / lobes) * (Math.PI + 0.64);
    ctx.moveTo(Math.cos(a) * 0.12, 0.56);
    ctx.lineTo(Math.cos(a) * 0.74, 0.1 + Math.sin(a) * 0.68);
  }
  ctx.stroke();
}

// ── Seaweed, rooted at the origin and growing along +x. ─────────────────────

function drawRibbonWeed(ctx: Ctx, fill: string, dark: string, line: string, gap: string, gapWidth: number, thin: number, random: Rand) {
  const blades = [-0.62, 0.6, -0.3, 0.28, 0];
  for (const [i, lean] of blades.entries()) {
    const long = (0.86 + random() * 0.3) * (1 - Math.abs(lean) * 0.22);
    const wave = random() * TAU;
    const at = (t: number) => {
      const side = Math.sin(t * 6.4 + wave) * 0.06 * t;
      const a = lean * (0.6 + t * 0.7);
      return { x: Math.cos(a) * long * t - Math.sin(a) * side, y: Math.sin(a) * long * t + Math.cos(a) * side };
    };
    ctx.beginPath();
    for (const side of [1, -1]) {
      for (let k = 0; k <= 12; k++) {
        const t = (side > 0 ? k : 12 - k) / 12;
        const [p, q] = [at(t), at(t + 0.02)];
        const a = Math.atan2(q.y - p.y, q.x - p.x);
        const w = side * 0.075 * Math.sin(Math.PI * Math.min(1, 0.18 + t * 0.82)) ** 0.7 * (1 + 0.18 * Math.sin(t * 24));
        ctx.lineTo(p.x - Math.sin(a) * w, p.y + Math.cos(a) * w);
      }
    }
    ctx.closePath();
    cut(ctx, i % 2 ? fill : dark, gap, gapWidth * 1.6);
    ctx.strokeStyle = line;
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(0.018, thin);
    ctx.beginPath();
    for (let k = 1; k <= 8; k++) {
      const p = at((k / 9) * 0.94);
      ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();
  }
}

/** Sea lettuce: a few ruffled sheets on top of each other. */
function drawSeaLettuce(ctx: Ctx, fill: string, dark: string, line: string, gap: string, gapWidth: number, thin: number, random: Rand) {
  for (const [i, [x, y, r]] of [[0.34, -0.34, 0.36], [0.34, 0.34, 0.36], [0.5, 0, 0.42]].entries()) {
    const wave = random() * TAU;
    const count = 22;
    ctx.beginPath();
    traceClosedPath(ctx, Array.from({ length: count }, (_, k) => {
      const a = (k / count) * TAU;
      const reach = r * (k % 2 ? 1.06 : 0.9) * (1 + 0.1 * Math.sin(a * 3 + wave));
      return { x: x + Math.cos(a) * reach, y: y + Math.sin(a) * reach };
    }));
    cut(ctx, i === 2 ? fill : dark, gap, gapWidth * 1.6);
    ctx.strokeStyle = line;
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(0.02, thin);
    ctx.beginPath();
    for (const turn of [-0.7, -0.2, 0.35, 0.8]) {
      const a = Math.atan2(y, x) + turn;
      ctx.moveTo(x - Math.cos(a) * r * 0.3, y - Math.sin(a) * r * 0.3);
      ctx.quadraticCurveTo(x + Math.cos(a + 0.3) * r * 0.3, y + Math.sin(a + 0.3) * r * 0.3, x + Math.cos(a) * r * 0.74, y + Math.sin(a) * r * 0.74);
    }
    ctx.stroke();
  }
}

// scheme-mode: semantic — the bluest foreground tints the water, the ink the rocks, creatures take the hues of real ones
export const tidePoolTreasures: PatternGenerator = {
  name: 'tide-pool-treasures',
  displayName: 'Tide Pool Treasures',
  description:
    'Rock pools seen from above: starfish, sea urchins, anemones, crabs, sea slugs, limpets, shells and seaweed in clear rippling water between dark boulders. Seaside, beach and marine life.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const poolSize = getParam(options, paramDefs, 'poolSize');
    const creatures = getParam(options, paramDefs, 'creatures');
    const ripples = getParam(options, paramDefs, 'ripples');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    // ── Colours
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= (night ? 2.1 : 1.3));
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const bright = withoutColor(pool, ink);
    const single = new Set(bright).size < 2;
    const green = nearestHue(bright, 130);
    const sea = lerpColor(nearestHue(bright, 200), nearestHue(bright, 165), 0.4);
    const deep = night ? bg : ink;
    const pale = night ? ink : bg;
    const water = single ? lerpColor(bg, ink, night ? 0.1 : 0.16) : lerpColor(sea, bg, night ? 0.66 : 0.58);
    const deepWater = single ? lerpColor(bg, ink, night ? 0.04 : 0.25) : lerpColor(sea, bg, night ? 0.78 : 0.4);
    const lightLine = lerpColor(water, pale, night ? 0.4 : 0.75);
    // Grey water needs lighter rocks beside it, blue water tells itself apart by hue
    const lift = rgbToHsl(...hexToRgb(water)).s < 15 ? 0.2 : 0.02;
    const rockTones = single
      ? [0.14, 0.24, 0.32].map((share) => lerpColor(ink, bg, night ? share + 0.36 : share))
      : [0.1, 0.18, 0.27].map((share) => (night ? lerpColor(bg, ink, share + lift) : lerpColor(lerpColor(ink, nearestHue(bright, 230), 0.24), bg, share)));
    const seam = lerpColor(rockTones[0], '#000000', 0.42);

    const unit = Math.min(width, height) / granularity;
    const seen = pictureTest(options, { unit });
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];

    ctx.fillStyle = water;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);

    // ── Pools: rounded territories of different sizes on a loose grid
    interface Pool {
      row: number;
      col: number;
      x: number;
      y: number;
      weight: number;
      reach: (angle: number) => number;
    }
    const step = POOL_STEP * poolSize;
    const rise = step * 0.866;
    const shiftOf = (row: number) => (row & 1 ? 0.5 : 0);
    const slide = place(9);
    const [slideX, slideY] = [(slide() - 0.5) * step, (slide() - 0.5) * rise];
    const rows = Math.ceil(halfH / rise) + 3;
    const cols = Math.ceil(halfW / step) + 3;
    const pools = new Map<string, Pool>();
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        const random = place(0, row, col);
        const [dx, dy, big] = [random(), random(), random()];
        pools.set(`${row},${col}`, {
          row,
          col,
          x: slideX + (col + shiftOf(row) + (dx - 0.5) * 0.3) * step,
          y: slideY + (row + (dy - 0.5) * 0.3) * rise,
          weight: (big - 0.5) * 0.24 * step * step,
          reach: () => step / 2,
        });
      }
    }
    for (const one of pools.values()) {
      const sides: Side[] = [];
      for (let r = -2; r <= 2; r++) {
        for (let c = -2; c <= 2; c++) {
          const other = pools.get(`${one.row + r},${one.col + c}`);
          if (!other || other === one) continue;
          const [dx, dy] = [other.x - one.x, other.y - one.y];
          const d = Math.hypot(dx, dy);
          sides.push({ angle: Math.atan2(dy, dx), reach: Math.max(0.1, (d * d + one.weight - other.weight) / (2 * d)) });
        }
      }
      if (sides.length > 5) one.reach = roundedReach(sides, 7);
    }
    const poolAt = (x: number, y: number) => {
      const row = Math.round((y - slideY) / rise);
      let best: Pool | undefined;
      let least = Infinity;
      for (let r = row - 1; r <= row + 1; r++) {
        const col = Math.round((x - slideX) / step - shiftOf(r));
        for (let c = col - 1; c <= col + 1; c++) {
          const one = pools.get(`${r},${c}`);
          if (!one) continue;
          const d = (x - one.x) ** 2 + (y - one.y) ** 2 - one.weight;
          if (d < least) [best, least] = [one, d];
        }
      }
      return best;
    };
    const shown = [...pools.values()].filter(({ x, y }) => seen(x, y, step * 0.75));

    // ── Deeper water in the middle of each pool, then light on the surface
    ctx.fillStyle = deepWater;
    ctx.beginPath();
    for (const { x, y, reach } of shown) {
      const random = place(1, Math.round(x * 1e4), Math.round(y * 1e4));
      const wave = random() * TAU;
      traceClosedPath(ctx, polar((a) => (reach(a) - SHORE) * (0.8 + 0.07 * Math.sin(a * 3 + wave)), 16).map((p) => ({ x: p.x + x, y: p.y + y })));
    }
    ctx.fill();
    ctx.strokeStyle = lightLine;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(0.0036 + ripples * 0.0034, 0.7 / unit);
    ctx.beginPath();
    for (const { x, y, row, col, reach } of shown) {
      const random = place(2, row, col);
      const start = random() * TAU;
      const wave = random() * TAU;
      for (const [i, share] of [0.92, 0.7, 1.1, 0.48, 0.81].entries()) {
        const [turn, long, chance] = [random(), random(), random()];
        for (const half of [0, 1]) {
          if (i > 0 && chance > ripples * 1.25 - i * 0.12) continue;
          const from = start + i * 2.1 + half * Math.PI + turn * 0.6;
          const sweep = (0.5 + long * 0.7) * (0.7 + ripples * 0.6);
          const steps = 12;
          for (let k = 0; k <= steps; k++) {
            const a = from + (k / steps) * sweep;
            const r = (reach(a) - SHORE) * share + Math.sin(a * 9 + wave + i) * 0.006;
            const [px, py] = [x + Math.cos(a) * r, y + Math.sin(a) * r];
            if (k === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
        }
      }
    }
    ctx.stroke();

    const mark = (size: number) => ({ gap: deepWater, gapWidth: Math.max(0.055, 0.9 / (size * unit)), thin: 0.8 / (size * unit) });

    // ── Seaweed grows from under the rocks
    for (const { x, y, row, col, reach } of shown) {
      const random = place(3, row, col);
      const [angle, kinds, count] = [random() * TAU, random(), random()];
      for (let i = 0; i < 2; i++) {
        const [turn, size] = [random(), random()];
        const own = place(4, row, col, i);
        if (i === 1 && count > 0.55) continue;
        const a = angle + i * (2.2 + turn * 1.6);
        const r = reach(a) - SHORE * 0.62;
        const long = (0.13 + size * 0.05) * Math.min(1.15, poolSize);
        const tint = i === 0 ? green : lerpColor(green, nearestHue(bright, 45), 0.5);
        const [fill, dark] = [contrastingColor(deepWater, [tint, lerpColor(tint, deep, 0.35), ink], 1.3), lerpColor(tint, deep, 0.32)];
        const line = lerpColor(fill, contrastingColor(fill, [pale, deep], 1.6), 0.45);
        ctx.save();
        ctx.translate(x + Math.cos(a) * r, y + Math.sin(a) * r);
        ctx.rotate(a + Math.PI + (turn - 0.5) * 0.5);
        ctx.scale(long, long);
        const { gapWidth, thin } = mark(long);
        const weed = kinds < 0.55 === (i === 0) ? drawRibbonWeed : drawSeaLettuce;
        weed(ctx, fill, dark, line, water, gapWidth * 0.5, thin, own);
        ctx.restore();
      }
    }

    // ── Boulders along the borders between the pools
    interface Rock {
      row: number;
      col: number;
      x: number;
      y: number;
      outline: { x: number; y: number }[];
      size: number;
      picks: number[];
    }
    const seedRows = Math.ceil(halfH / (ROCK_STEP * 0.866)) + 2;
    const seedCols = Math.ceil(halfW / ROCK_STEP) + 2;
    const seedAt = (row: number, col: number) => {
      const random = place(5, row, col);
      const [dx, dy] = [random(), random()];
      return {
        x: (col + shiftOf(row) + (dx - 0.5) * 0.62) * ROCK_STEP,
        y: (row + (dy - 0.5) * 0.62) * ROCK_STEP * 0.866,
        weight: random() * 0.3 * ROCK_STEP * ROCK_STEP,
      };
    };
    const seeds = new Map<number, ReturnType<typeof seedAt>>();
    const span = seedCols * 2 + 7;
    for (let row = -seedRows - 2; row <= seedRows + 2; row++) {
      for (let col = -seedCols - 2; col <= seedCols + 2; col++) seeds.set(row * span + col, seedAt(row, col));
    }
    const rocks: Rock[] = [];
    for (let row = -seedRows; row <= seedRows; row++) {
      for (let col = -seedCols; col <= seedCols; col++) {
        const seed = seeds.get(row * span + col)!;
        const home = poolAt(seed.x, seed.y);
        if (!home) continue;
        const [hx, hy] = [seed.x - home.x, seed.y - home.y];
        if (home.reach(Math.atan2(hy, hx)) - Math.hypot(hx, hy) > ROCK_BAND) continue;
        const sides: Side[] = [];
        for (let r = -2; r <= 2; r++) {
          for (let c = -2; c <= 2; c++) {
            if (r === 0 && c === 0) continue;
            const other = seeds.get((row + r) * span + col + c)!;
            const [dx, dy] = [other.x - seed.x, other.y - seed.y];
            const d = Math.hypot(dx, dy);
            sides.push({ angle: Math.atan2(dy, dx), reach: Math.max(0.022, (d * d + seed.weight - other.weight) / (2 * d) - 0.001) });
          }
        }
        const outline = polar(roundedReach(sides, 6.5), 14);
        const random = place(6, row, col);
        const size = Math.min(...outline.map(({ x, y }) => Math.hypot(x, y)));
        rocks.push({ row, col, x: seed.x, y: seed.y, outline, size, picks: Array.from({ length: 8 }, random) });
      }
    }
    const traceRock = ({ x, y, outline }: Rock, dx = 0, dy = 0, scale = 1) =>
      traceClosedPath(ctx, outline.map((p) => ({ x: x + dx + p.x * scale, y: y + dy + p.y * scale })));

    ctx.fillStyle = lerpColor(deepWater, deep, night ? 0.5 : 0.35);
    ctx.beginPath();
    for (const rock of rocks) traceRock(rock, 0.004, 0.016, 1.04);
    ctx.fill();
    ctx.strokeStyle = seam;
    ctx.fillStyle = seam;
    ctx.lineWidth = 0.012;
    ctx.beginPath();
    for (const rock of rocks) traceRock(rock);
    ctx.stroke();
    ctx.fill();
    rockTones.forEach((tone, i) => {
      const own = rocks.filter(({ picks }) => Math.floor(picks[0] * 3) === i);
      ctx.fillStyle = tone;
      ctx.beginPath();
      for (const rock of own) traceRock(rock);
      ctx.fill();
      ctx.fillStyle = lerpColor(tone, pale, night ? 0.1 : 0.12);
      ctx.beginPath();
      for (const rock of own) traceRock(rock, -rock.size * 0.1, -rock.size * 0.14, 0.72);
      ctx.fill();
    });
    // Speckles and cracks
    ctx.fillStyle = lerpColor(rockTones[1], pale, 0.34);
    ctx.beginPath();
    for (const { row, col, x, y, size } of rocks) {
      const random = place(7, row, col);
      for (let i = 0; i < 7; i++) {
        const [a, d, s] = [random() * TAU, Math.sqrt(random()) * size * 0.8, 0.0016 + random() * 0.0022];
        if (s * unit < 0.6) continue;
        const [px, py] = [x + Math.cos(a) * d, y + Math.sin(a) * d];
        ctx.moveTo(px + s, py);
        ctx.arc(px, py, s, 0, TAU);
      }
    }
    ctx.fill();

    // Barnacles and limpets hold on to the rocks
    const shellTint = (hue: number, base: string) => contrastingColor(base, [lerpColor(nearestHue(bright, hue), pale, single ? 0.1 : 0.45), pale, ink], 2);
    for (const { row, col, x, y, size, picks } of rocks) {
      const own = place(8, row, col);
      if (picks[1] < 0.12 + creatures * 0.16) {
        const s = Math.min(0.04, size * 0.62);
        const main = lerpColor(shellTint(40, rockTones[1]), picks[2] < 0.5 ? pale : rockTones[2], 0.1 + picks[6] * 0.4);
        ctx.save();
        ctx.translate(x + (picks[3] - 0.5) * size * 0.5, y + (picks[4] - 0.5) * size * 0.5);
        ctx.rotate(picks[5] * TAU);
        ctx.scale(s, s);
        drawLimpet(ctx, { main, second: lerpColor(main, deep, 0.5), line: lerpColor(main, deep, 0.42), ...mark(s), gap: seam }, own);
        ctx.restore();
      } else if (picks[1] > 0.82 - creatures * 0.2) {
        const [bx, by] = [x + (picks[3] - 0.5) * size * 0.6, y + (picks[4] - 0.5) * size * 0.6];
        const cone = lerpColor(rockTones[2], pale, 0.62);
        for (let i = 0; i < 7; i++) {
          const a = i * 2.4 + picks[5] * TAU;
          const d = 0.0115 * Math.sqrt(i);
          const r = 0.0062 + own() * 0.0034;
          if (r * unit < 1.1) continue;
          const [px, py] = [bx + Math.cos(a) * d * 1.25, by + Math.sin(a) * d * 1.25];
          ctx.fillStyle = cone;
          ctx.beginPath();
          ctx.arc(px, py, r, 0, TAU);
          ctx.fill();
          ctx.fillStyle = seam;
          ctx.beginPath();
          ctx.ellipse(px, py, r * 0.46, r * 0.3, a, 0, TAU);
          ctx.fill();
        }
      }
    }

    // ── Animals in the pools: one hero, some smaller ones, then shells and pebbles
    const animal = (hue: number, second: number): Paint => {
      const base = nearestHue(bright, hue);
      const main = contrastingColor(deepWater, [base, lerpColor(base, deep, 0.35), lerpColor(base, pale, 0.5), ink, pale], 1.2);
      return {
        main,
        second: contrastingColor(main, [lerpColor(nearestHue(bright, second), pale, 0.35), pale, deep], 1.6),
        line: lerpColor(main, contrastingColor(main, [deep, pale], 1.9), 0.42),
        gap: water,
        gapWidth: 0,
        thin: 0,
      };
    };
    const heroes = [
      () => ({ draw: drawStarfish, paint: animal(14, 45), size: 1.06 }),
      () => ({ draw: drawAnemone, paint: animal(335, 100), size: 1.0 }),
      () => ({ draw: drawCrab, paint: animal(4, 40), size: 0.98 }),
      () => ({ draw: drawUrchin, paint: animal(285, 45), size: 0.98 }),
      () => ({ draw: drawStarfish, paint: animal(44, 10), size: 1.0 }),
      () => ({ draw: drawAnemone, paint: animal(150, 45), size: 0.94 }),
      () => ({ draw: drawSeaSlug, paint: animal(228, 45), size: 1.06 }),
    ];
    const guests = [
      () => ({ draw: drawGoby, paint: animal(38, 20), size: 1 }),
      () => ({ draw: drawHermitCrab, paint: animal(28, 6), size: 0.95 }),
      () => ({ draw: drawUrchin, paint: animal(300, 45), size: 0.86 }),
      () => ({ draw: drawStarfish, paint: animal(350, 45), size: 1.0 }),
      () => ({ draw: drawSeaSlug, paint: animal(48, 285), size: 1.02 }),
      () => ({ draw: drawAnemone, paint: animal(12, 45), size: 0.88 }),
      () => ({ draw: drawGoby, paint: animal(225, 190), size: 1 }),
    ];
    const mod = (value: number, count: number) => ((value % count) + count) % count;
    const deck = Math.floor(place(10)() * 7);
    const shade = lerpColor(deepWater, deep, night ? 0.45 : 0.24);

    for (const { row, col, x: cx, y: cy, reach } of shown) {
      const random = place(11, row, col);
      const taken: { x: number; y: number; r: number }[] = [];
      const room = (x: number, y: number) => reach(Math.atan2(y, x)) - SHORE - Math.hypot(x, y);
      const fits = (x: number, y: number, r: number, spare: number) =>
        room(x, y) > r * 0.86 && taken.every((one) => Math.hypot(one.x - x, one.y - y) > one.r + r + spare);
      const put = (x: number, y: number, r: number, item: { draw: (ctx: Ctx, paint: Paint, random: Rand) => void; paint: Paint }, turn: number, seed: number) => {
        taken.push({ x, y, r });
        if (!seen(cx + x, cy + y, r * 1.3)) return;
        const trace = place(12, row, col, seed);
        ctx.fillStyle = shade;
        ctx.beginPath();
        ctx.ellipse(cx + x + r * 0.05, cy + y + r * 0.2, r * 0.78, r * 0.72, 0, 0, TAU);
        ctx.fill();
        ctx.save();
        ctx.translate(cx + x, cy + y);
        ctx.rotate(turn);
        ctx.scale(r, r);
        const { gapWidth, thin } = mark(r);
        item.draw(ctx, { ...item.paint, gapWidth, thin }, trace);
        ctx.restore();
      };

      const [aim, off, spin, heroChance] = [random() * TAU, random(), random(), random()];
      const inner = Math.min(...Array.from({ length: 12 }, (_, i) => reach((i / 12) * TAU))) - SHORE;
      if (heroChance < 0.42 + creatures * 0.62) {
        const hero = heroes[mod(row * 3 + col + deck, heroes.length)]();
        const r = Math.min(0.15, Math.max(0.075, inner * 0.76)) * hero.size;
        const d = Math.max(0, inner - r) * (0.55 + off * 0.35);
        put(Math.cos(aim) * d, Math.sin(aim) * d, r, hero, hero.draw === drawCrab ? (spin - 0.5) * 1.1 : spin * TAU, 0);
      }
      let guestsLeft = Math.round(0.6 + creatures * 4);
      for (let i = 0; i < 26; i++) {
        const [a, share, turn, scale] = [aim + Math.PI + (random() - 0.5) * 5, Math.sqrt(random()), random(), random()];
        const r = 0.049 + scale * 0.017;
        const d = share * (reach(a) - SHORE - r * 0.7);
        const [x, y] = [Math.cos(a) * d, Math.sin(a) * d];
        if (guestsLeft === 0 || !fits(x, y, r, 0.006)) continue;
        const guest = guests[mod(row * 2 + col * 3 + guestsLeft * 2 + deck, guests.length)]();
        put(x, y, r * guest.size, guest, guest.draw === drawHermitCrab ? (turn - 0.5) * 0.9 : turn * TAU, 1 + i);
        guestsLeft--;
      }
      let extras = Math.round(3 + creatures * 8);
      for (let i = 0; i < 34; i++) {
        const [a, share, turn, kind] = [random() * TAU, Math.sqrt(random()), random(), random()];
        const shell = kind < 0.55;
        const r = shell ? 0.017 + turn * 0.007 : 0.006 + turn * 0.007;
        const d = share * (reach(a) - SHORE - r);
        const [x, y] = [Math.cos(a) * d, Math.sin(a) * d];
        if (extras === 0 || r * unit < 1.6 || !fits(x, y, r, 0.005)) continue;
        extras--;
        if (shell) {
          const paint = animal([45, 18, 330, 265][Math.floor(turn * 4)], 40);
          put(x, y, r, { draw: kind < 0.3 ? drawPeriwinkle : drawScallop, paint }, turn * 37, 40 + i);
        } else {
          taken.push({ x, y, r });
          ctx.fillStyle = kind < 0.8 ? lerpColor(deepWater, pale, 0.62) : lerpColor(deepWater, deep, 0.45);
          ctx.beginPath();
          ctx.ellipse(cx + x, cy + y, r * 1.2, r * 0.9, turn * TAU, 0, TAU);
          ctx.fill();
        }
      }
      // Glints of light on the water
      ctx.strokeStyle = withAlpha(pale, night ? 0.55 : 0.9);
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(0.005, 0.8 / unit);
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        const [a, long, chance] = [random() * TAU, 0.014 + random() * 0.02, random()];
        const r = reach(a) - SHORE - 0.012;
        const [x, y] = [Math.cos(a) * r, Math.sin(a) * r];
        if (chance > ripples || !fits(x, y, 0.012, 0)) continue;
        ctx.moveTo(cx + x - long, cy + y);
        ctx.quadraticCurveTo(cx + x, cy + y - long * 0.3, cx + x + long, cy + y);
      }
      ctx.stroke();
    }
    ctx.restore();
  },
};
