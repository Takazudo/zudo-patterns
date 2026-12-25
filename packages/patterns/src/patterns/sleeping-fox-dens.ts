import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import {
  blobPoints,
  contrastingColor,
  enterVisibleFrame,
  forkPlaces,
  nearestHue,
  tossLayout,
  traceClosedPath,
  withoutColor,
  type Point,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'denSize', label: 'Den Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'foxMix', label: 'Fox Mix (many animals to all foxes)', min: 0.35, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'roots', label: 'Roots', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** All sizes are shares of the canvas's short side. */
const SURFACE = 0.17;
const DEN = 0.222;
const TREE_STEP = 0.78;

type Ctx = CanvasRenderingContext2D;

interface Fur {
  coat: string;
  /** Darker or paler version of the coat, for the far side and folds */
  shade: string;
  pale: string;
  line: string;
  gap: string;
  gapWidth: number;
}

function cut(ctx: Ctx, fill: string, fur: { gap: string; gapWidth: number }, share = 1) {
  ctx.lineJoin = 'round';
  ctx.strokeStyle = fur.gap;
  ctx.lineWidth = fur.gapWidth * share;
  ctx.stroke();
  ctx.fillStyle = fill;
  ctx.fill();
}

/** Closed eyelids: a soft curve each. */
function lids(ctx: Ctx, color: string, spots: readonly (readonly [number, number])[], r: number) {
  ctx.strokeStyle = color;
  ctx.lineWidth = r * 0.42;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const [x, y] of spots) {
    ctx.moveTo(x - r, y - r * 0.1);
    ctx.quadraticCurveTo(x, y + r * 0.95, x + r, y - r * 0.1);
  }
  ctx.stroke();
}

// ── Sleepers. They lie on y = 0.62, about 1.9 wide, head on the left. ───────

type Sleeper = (ctx: Ctx, fur: Fur, random: Rand) => void;

const fox: Sleeper = (ctx, fur) => {
  const { coat, shade, pale, line } = fur;
  // Rounded back
  ctx.beginPath();
  ctx.moveTo(-0.86, 0.3);
  ctx.bezierCurveTo(-0.9, -0.3, -0.42, -0.62, 0.08, -0.62);
  ctx.bezierCurveTo(0.68, -0.62, 1.0, -0.2, 0.98, 0.2);
  ctx.bezierCurveTo(0.96, 0.52, 0.6, 0.62, 0.1, 0.62);
  ctx.bezierCurveTo(-0.5, 0.62, -0.84, 0.6, -0.86, 0.3);
  ctx.closePath();
  cut(ctx, coat, fur, 1.4);
  // Haunch and shoulder folds
  ctx.strokeStyle = shade;
  ctx.lineWidth = 0.05;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(0.36, 0.2);
  ctx.bezierCurveTo(0.34, -0.2, 0.72, -0.28, 0.84, 0.0);
  ctx.moveTo(0.08, -0.36);
  ctx.quadraticCurveTo(0.26, -0.24, 0.25, 0.04);
  ctx.stroke();

  // Head, resting on the tail
  ctx.save();
  ctx.translate(-0.36, -0.02);
  ctx.rotate(-0.16);
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(side * 0.42, -0.1);
    ctx.quadraticCurveTo(side * 0.46, -0.42, side * 0.37, -0.66);
    ctx.quadraticCurveTo(side * 0.16, -0.52, side * 0.05, -0.28);
    ctx.closePath();
    cut(ctx, coat, fur);
    ctx.beginPath();
    ctx.moveTo(side * 0.35, -0.24);
    ctx.quadraticCurveTo(side * 0.38, -0.4, side * 0.335, -0.54);
    ctx.quadraticCurveTo(side * 0.2, -0.42, side * 0.15, -0.28);
    ctx.closePath();
    ctx.fillStyle = line;
    ctx.fill();
  }
  const face = () => {
    ctx.beginPath();
    ctx.moveTo(0, -0.34);
    ctx.bezierCurveTo(0.24, -0.36, 0.42, -0.26, 0.5, 0.02);
    ctx.bezierCurveTo(0.34, 0.14, 0.2, 0.18, 0.1, 0.36);
    ctx.quadraticCurveTo(0, 0.48, -0.1, 0.36);
    ctx.bezierCurveTo(-0.2, 0.18, -0.34, 0.14, -0.5, 0.02);
    ctx.bezierCurveTo(-0.42, -0.26, -0.24, -0.36, 0, -0.34);
    ctx.closePath();
  };
  face();
  cut(ctx, coat, fur);
  ctx.save();
  face();
  ctx.clip();
  ctx.fillStyle = pale;
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(side * 0.54, -0.06);
    ctx.bezierCurveTo(side * 0.34, -0.06, side * 0.16, 0.02, side * 0.045, 0.24);
    ctx.lineTo(0, 0.5);
    ctx.lineTo(side * 0.6, 0.4);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
  lids(ctx, contrastingColor(pale, [line, coat], 2), [[-0.24, 0.02], [0.24, 0.02]], 0.085);
  ctx.beginPath();
  ctx.ellipse(0, 0.37, 0.068, 0.052, 0, 0, TAU);
  ctx.fillStyle = contrastingColor(pale, [line, coat], 2);
  ctx.fill();
  ctx.restore();

  // Bushy tail that sweeps round to the nose
  const tail = () => {
    ctx.beginPath();
    ctx.moveTo(0.97, 0.12);
    ctx.bezierCurveTo(1.04, 0.52, 0.72, 0.72, 0.3, 0.72);
    ctx.bezierCurveTo(-0.2, 0.74, -0.62, 0.76, -0.97, 0.5);
    ctx.bezierCurveTo(-0.72, 0.5, -0.62, 0.4, -0.46, 0.35);
    ctx.bezierCurveTo(-0.2, 0.24, 0.2, 0.2, 0.44, 0.27);
    ctx.bezierCurveTo(0.66, 0.32, 0.86, 0.3, 0.97, 0.12);
    ctx.closePath();
  };
  tail();
  cut(ctx, coat, fur);
  ctx.save();
  tail();
  ctx.clip();
  ctx.beginPath();
  ctx.moveTo(-1.1, 0.1);
  ctx.lineTo(-0.3, 0.1);
  for (const [x, y] of [[-0.22, 0.36], [-0.34, 0.42], [-0.2, 0.5], [-0.34, 0.57], [-0.22, 0.64], [-0.34, 0.8]]) ctx.lineTo(x, y);
  ctx.lineTo(-1.1, 0.8);
  ctx.closePath();
  ctx.fillStyle = pale;
  ctx.fill();
  ctx.strokeStyle = shade;
  ctx.lineWidth = 0.035;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(0.02, 0.44);
  ctx.quadraticCurveTo(0.36, 0.4, 0.68, 0.46);
  ctx.moveTo(-0.02, 0.58);
  ctx.quadraticCurveTo(0.28, 0.54, 0.54, 0.6);
  ctx.stroke();
  ctx.restore();
};

const badger: Sleeper = (ctx, fur) => {
  const { coat, shade, pale, line } = fur;
  // Stubby tail
  ctx.beginPath();
  ctx.ellipse(0.92, 0.42, 0.2, 0.1, 0.35, 0, TAU);
  cut(ctx, pale, fur);
  // Flat on its belly, legs stretched out
  for (const x of [0.62, -0.5]) {
    ctx.beginPath();
    ctx.ellipse(x, 0.55, 0.26, 0.1, 0, 0, TAU);
    cut(ctx, line, fur);
  }
  ctx.beginPath();
  ctx.moveTo(-0.62, 0.6);
  ctx.bezierCurveTo(-0.72, 0.0, -0.3, -0.44, 0.22, -0.44);
  ctx.bezierCurveTo(0.74, -0.44, 1.02, 0.06, 0.96, 0.6);
  ctx.closePath();
  cut(ctx, coat, fur, 1.4);
  ctx.strokeStyle = shade;
  ctx.lineWidth = 0.035;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const [x, y] of [[0.1, -0.24], [0.34, -0.28], [0.58, -0.16], [0.24, -0.04], [0.5, 0.06], [0.74, 0.12], [0.36, 0.26], [0.62, 0.34]]) {
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + 0.07, y + 0.02, x + 0.1, y + 0.1);
  }
  ctx.stroke();
  // Striped head on the ground
  ctx.save();
  ctx.translate(-0.44, 0.17);
  ctx.rotate(-0.1);
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.arc(side * 0.31, -0.3, 0.11, 0, TAU);
    cut(ctx, line, fur);
    ctx.beginPath();
    ctx.arc(side * 0.32, -0.32, 0.05, 0, TAU);
    ctx.fillStyle = pale;
    ctx.fill();
  }
  const face = () => {
    ctx.beginPath();
    ctx.moveTo(0, -0.42);
    ctx.bezierCurveTo(0.26, -0.42, 0.45, -0.22, 0.42, 0.02);
    ctx.bezierCurveTo(0.39, 0.22, 0.2, 0.28, 0.13, 0.4);
    ctx.quadraticCurveTo(0, 0.5, -0.13, 0.4);
    ctx.bezierCurveTo(-0.2, 0.28, -0.39, 0.22, -0.42, 0.02);
    ctx.bezierCurveTo(-0.45, -0.22, -0.26, -0.42, 0, -0.42);
    ctx.closePath();
  };
  face();
  cut(ctx, pale, fur);
  ctx.save();
  face();
  ctx.clip();
  ctx.fillStyle = line;
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(side * 0.11, -0.46);
    ctx.quadraticCurveTo(side * 0.1, -0.08, side * 0.075, 0.28);
    ctx.quadraticCurveTo(side * 0.24, 0.2, side * 0.32, -0.02);
    ctx.quadraticCurveTo(side * 0.34, -0.26, side * 0.27, -0.46);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
  lids(ctx, contrastingColor(line, [pale, coat], 2), [[-0.2, -0.04], [0.2, -0.04]], 0.07);
  ctx.beginPath();
  ctx.ellipse(0, 0.38, 0.085, 0.06, 0, 0, TAU);
  ctx.fillStyle = line;
  ctx.fill();
  ctx.restore();
};

const hare: Sleeper = (ctx, fur) => {
  const { coat, shade, pale, line } = fur;
  ctx.beginPath();
  ctx.arc(0.92, 0.3, 0.17, 0, TAU);
  cut(ctx, pale, fur);
  // Long back foot
  ctx.beginPath();
  ctx.moveTo(0.86, 0.62);
  ctx.lineTo(0.2, 0.62);
  ctx.bezierCurveTo(0.06, 0.62, 0.08, 0.46, 0.24, 0.46);
  ctx.lineTo(0.8, 0.4);
  ctx.closePath();
  cut(ctx, coat, fur);
  ctx.beginPath();
  ctx.moveTo(-0.66, 0.58);
  ctx.bezierCurveTo(-0.6, 0.02, -0.2, -0.3, 0.26, -0.34);
  ctx.bezierCurveTo(0.74, -0.36, 1.0, 0.02, 0.92, 0.38);
  ctx.bezierCurveTo(0.86, 0.56, 0.6, 0.52, 0.34, 0.54);
  ctx.lineTo(-0.2, 0.62);
  ctx.closePath();
  cut(ctx, coat, fur, 1.4);
  ctx.strokeStyle = shade;
  ctx.lineWidth = 0.05;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(0.3, 0.42);
  ctx.bezierCurveTo(0.2, 0.06, 0.52, -0.1, 0.72, 0.06);
  ctx.stroke();
  // Front paws
  ctx.beginPath();
  ctx.ellipse(-0.56, 0.56, 0.24, 0.075, 0, 0, TAU);
  cut(ctx, coat, fur);
  // Head, then both ears laid back along the body
  ctx.beginPath();
  ctx.moveTo(-0.95, 0.24);
  ctx.bezierCurveTo(-0.96, 0.02, -0.72, -0.2, -0.44, -0.16);
  ctx.bezierCurveTo(-0.18, -0.12, -0.1, 0.12, -0.2, 0.3);
  ctx.bezierCurveTo(-0.34, 0.5, -0.72, 0.52, -0.86, 0.42);
  ctx.quadraticCurveTo(-0.95, 0.36, -0.95, 0.24);
  ctx.closePath();
  cut(ctx, coat, fur);
  ctx.beginPath();
  ctx.ellipse(-0.72, 0.33, 0.2, 0.115, 0.12, 0, TAU);
  ctx.fillStyle = pale;
  ctx.fill();
  for (const [lift, length] of [[-0.42, 0.98], [-0.14, 0.92]]) {
    ctx.save();
    ctx.translate(-0.4, -0.08);
    ctx.rotate(lift);
    ctx.beginPath();
    ctx.moveTo(-0.04, 0.05);
    ctx.bezierCurveTo(0.2, -0.19, 0.7, -0.17, length, 0.02);
    ctx.bezierCurveTo(0.7, 0.16, 0.24, 0.16, -0.04, 0.05);
    ctx.closePath();
    cut(ctx, coat, fur);
    ctx.beginPath();
    ctx.moveTo(0.14, 0.02);
    ctx.quadraticCurveTo(0.5, -0.11, 0.84, 0.0);
    ctx.quadraticCurveTo(0.5, 0.09, 0.14, 0.02);
    ctx.fillStyle = shade;
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(length * 0.86, -0.045);
    ctx.quadraticCurveTo(length * 0.95, -0.02, length, 0.02);
    ctx.quadraticCurveTo(length * 0.93, 0.05, length * 0.85, 0.075);
    ctx.quadraticCurveTo(length * 0.8, 0.01, length * 0.86, -0.045);
    ctx.fillStyle = line;
    ctx.fill();
    ctx.restore();
  }
  const mark = contrastingColor(coat, [line, pale], 1.8);
  lids(ctx, mark, [[-0.52, 0.1]], 0.09);
  ctx.beginPath();
  ctx.ellipse(-0.925, 0.24, 0.05, 0.042, 0, 0, TAU);
  ctx.fillStyle = mark;
  ctx.fill();
};

/** Two or three mice in one heap, tails around them. */
const mice: Sleeper = (ctx, fur, random) => {
  const { coat, shade, pale, line } = fur;
  const spots = random() < 0.5 ? [[0.4, 0.2, -1, 0.92], [-0.42, 0.26, 1, 0.96]] : [[0.02, -0.12, 1, 0.86], [0.46, 0.28, -1, 0.86], [-0.46, 0.28, 1, 0.9]];
  spots.forEach(([x, y, face, s], i) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(face * s, s);
    ctx.strokeStyle = contrastingColor(fur.gap, [shade, coat], 1.4);
    ctx.lineWidth = 0.055;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0.42, 0.24);
    ctx.bezierCurveTo(0.74, 0.34, 0.5, 0.52, 0.1, 0.48);
    ctx.quadraticCurveTo(-0.14, 0.46, -0.3, 0.5);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-0.62, 0.22);
    ctx.bezierCurveTo(-0.44, -0.12, -0.12, -0.36, 0.14, -0.34);
    ctx.bezierCurveTo(0.5, -0.3, 0.56, 0.1, 0.46, 0.28);
    ctx.bezierCurveTo(0.36, 0.42, -0.2, 0.42, -0.5, 0.36);
    ctx.quadraticCurveTo(-0.66, 0.32, -0.62, 0.22);
    ctx.closePath();
    const body = i % 2 ? lerpColor(coat, pale, 0.3) : coat;
    cut(ctx, body, fur, 1.4);
    for (const [ex, ey, r] of [[0.06, -0.28, 0.17], [-0.14, -0.16, 0.2]]) {
      ctx.beginPath();
      ctx.arc(ex, ey, r, 0, TAU);
      cut(ctx, body, fur);
      ctx.beginPath();
      ctx.arc(ex + 0.015, ey + 0.015, r * 0.62, 0, TAU);
      ctx.fillStyle = lerpColor(body, shade, 0.75);
      ctx.fill();
    }
    const mark = contrastingColor(body, [line, pale], 1.8);
    lids(ctx, mark, [[-0.36, 0.12]], 0.06);
    ctx.lineWidth = 0.014;
    ctx.beginPath();
    for (const lift of [-0.05, 0.02, 0.09]) {
      ctx.moveTo(-0.52, 0.24 + lift * 0.4);
      ctx.lineTo(-0.36, 0.25 + lift);
    }
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(-0.61, 0.24, 0.042, 0, TAU);
    ctx.fillStyle = mark;
    ctx.fill();
    ctx.restore();
  });
};

// ── Den ─────────────────────────────────────────────────────────────────────

function traceLeaf(ctx: Ctx, length: number, fat: number) {
  ctx.beginPath();
  ctx.moveTo(-length / 2, 0);
  ctx.quadraticCurveTo(0, -length * fat, length / 2, 0);
  ctx.quadraticCurveTo(0, length * fat, -length / 2, 0);
  ctx.closePath();
}

interface Colors {
  bg: string;
  ink: string;
  bright: readonly string[];
  green: string;
  straw: string;
  glow: string;
  night: boolean;
}

/** Bedding on the floor: leaves, straw, moss or a patchwork blanket. */
function drawBed(ctx: Ctx, kind: number, random: Rand, colors: Colors, wall: string, thin: number) {
  const { bg, bright, green, straw } = colors;
  const base = Math.floor(random() * 50);
  const tone = (i: number, share: number) => lerpColor(bright[(base + i) % bright.length], bg, share);
  if (kind === 0) {
    for (let i = 0; i < 26; i++) {
      const x = -0.95 + ((i % 13) / 12) * 1.9 + (random() - 0.5) * 0.1;
      const y = 0.6 + Math.floor(i / 13) * 0.13 + random() * 0.08 - Math.abs(x) * 0.08;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate((random() - 0.5) * 2.2);
      traceLeaf(ctx, 0.36, 0.42);
      cut(ctx, tone(i % 3, 0.15 + (i % 2) * 0.25), { gap: wall, gapWidth: thin });
      ctx.restore();
    }
  } else if (kind === 1) {
    ctx.fillStyle = lerpColor(straw, bg, 0.3);
    ctx.beginPath();
    ctx.ellipse(0, 0.86, 1.1, 0.34, 0, 0, TAU);
    ctx.fill();
    ctx.lineCap = 'round';
    for (let i = 0; i < 44; i++) {
      const x = -1 + (i / 43) * 2;
      const y = 0.56 + random() * 0.24;
      const turn = (random() - 0.5) * 1.1;
      ctx.strokeStyle = i % 3 ? lerpColor(straw, bg, 0.1) : lerpColor(straw, contrastingColor(straw, [bg, colors.ink], 1.5), 0.45);
      ctx.lineWidth = Math.max(0.035, thin);
      ctx.beginPath();
      ctx.moveTo(x - Math.cos(turn) * 0.16, y - Math.sin(turn) * 0.16);
      ctx.lineTo(x + Math.cos(turn) * 0.16, y + Math.sin(turn) * 0.16);
      ctx.stroke();
    }
  } else if (kind === 2) {
    for (const [row, y] of [0.62, 0.74, 0.88].entries()) {
      ctx.fillStyle = lerpColor(green, bg, 0.45 - row * 0.2);
      ctx.beginPath();
      for (let i = 0; i <= 9; i++) {
        const x = -1.05 + (i + (row % 2) * 0.5) * 0.23;
        const r = 0.15 + random() * 0.04;
        ctx.moveTo(x + r, y + 0.05);
        ctx.arc(x, y + 0.05, r, 0, TAU);
      }
      ctx.fill();
      ctx.fillRect(-1.1, y + 0.05, 2.2, 0.5);
    }
  } else {
    const size = 0.27;
    for (let row = 0; row < 3; row++) {
      for (let i = -5; i < 5; i++) {
        const x = (i + (row % 2) * 0.5) * size;
        ctx.fillStyle = tone(Math.abs(i * 2 + row * 3) % 5, 0.2 + ((i + row) & 1) * 0.3);
        ctx.fillRect(x, 0.56 + row * size * 0.72, size * 0.93, size * 0.66);
      }
    }
  }
}

function drawLantern(ctx: Ctx, x: number, drop: number, colors: Colors, wall: string) {
  const { ink, glow } = colors;
  const top = -Math.sqrt(1 - x * x) - 0.02;
  const y = top + drop;
  ctx.fillStyle = lerpColor(wall, glow, 0.24);
  ctx.beginPath();
  ctx.arc(x, y, 0.42, 0, TAU);
  ctx.fill();
  ctx.fillStyle = lerpColor(wall, glow, 0.45);
  ctx.beginPath();
  ctx.arc(x, y, 0.27, 0, TAU);
  ctx.fill();
  const metal = contrastingColor(wall, [ink], 1.5);
  ctx.strokeStyle = metal;
  ctx.lineWidth = 0.032;
  ctx.beginPath();
  ctx.moveTo(x, top);
  ctx.lineTo(x, y - 0.16);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x - 0.075, y - 0.09);
  ctx.quadraticCurveTo(x - 0.15, y, x - 0.09, y + 0.11);
  ctx.lineTo(x + 0.09, y + 0.11);
  ctx.quadraticCurveTo(x + 0.15, y, x + 0.075, y - 0.09);
  ctx.closePath();
  ctx.fillStyle = contrastingColor(metal, [glow, wall], 1.6);
  ctx.fill();
  ctx.strokeStyle = metal;
  ctx.lineWidth = 0.028;
  ctx.stroke();
  ctx.fillStyle = metal;
  ctx.beginPath();
  ctx.moveTo(x - 0.1, y - 0.085);
  ctx.lineTo(x, y - 0.18);
  ctx.lineTo(x + 0.1, y - 0.085);
  ctx.closePath();
  ctx.rect(x - 0.11, y + 0.1, 0.22, 0.035);
  ctx.fill();
}

/** Tapered root that wanders downwards and forks. */
function growRoot(ctx: Ctx, start: Point, angle: number, length: number, width: number, random: Rand, depth: number) {
  const steps = 9;
  const left: Point[] = [];
  const right: Point[] = [];
  let { x, y } = start;
  let turn = angle;
  const bend = [random() - 0.5, random() * TAU];
  const forks: { x: number; y: number; angle: number; width: number }[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const half = (width / 2) * (1 - t) ** 0.8;
    left.push({ x: x - Math.sin(turn) * half, y: y + Math.cos(turn) * half });
    right.push({ x: x + Math.sin(turn) * half, y: y - Math.cos(turn) * half });
    if (i === 3 || i === 5) forks.push({ x, y, angle: turn + (i === 3 ? 0.7 : -0.7) * (bend[0] > 0 ? 1 : -1), width: half * 1.5 });
    turn += (Math.PI / 2 - turn) * 0.05 + Math.sin(bend[1] + t * 6) * 0.22 + bend[0] * 0.1;
    x += (Math.cos(turn) * length) / steps;
    y += (Math.sin(turn) * length) / steps;
  }
  traceClosedPath(ctx, [...left, ...right.reverse()]);
  if (depth > 0) for (const fork of forks) growRoot(ctx, fork, fork.angle, length * 0.5, fork.width, random, depth - 1);
}

// scheme-mode: semantic — bg night sky and den walls, warm and dark foregrounds for soil and coats, green for grass
export const sleepingFoxDens: PatternGenerator = {
  name: 'sleeping-fox-dens',
  displayName: 'Sleeping Fox Dens',
  description:
    'Foxes curled up with tail over nose in round underground dens, next to badgers, hares and mice asleep on leaves, straw and moss by lantern light, below tree roots and grass. Cosy woodland animals.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const denSize = getParam(options, paramDefs, 'denSize');
    const foxMix = getParam(options, paramDefs, 'foxMix');
    const roots = getParam(options, paramDefs, 'roots');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const oversample = getOversampleScale(options);

    // ── Colours
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= (night ? 2.1 : 1.3));
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const bright = withoutColor(pool, ink);
    const rust = nearestHue(bright, 14);
    const green = nearestHue(bright, 135);
    const straw = nearestHue(bright, 45);
    const deep = night ? bg : ink;
    const soils = [lerpColor(rust, deep, night ? 0.5 : 0.52), lerpColor(nearestHue(bright, 300), deep, night ? 0.58 : 0.62)];
    if (new Set(bright).size < 2) soils.splice(0, 2, lerpColor(ink, bg, night ? 0.55 : 0.18), lerpColor(ink, bg, night ? 0.68 : 0.04));
    const colors: Colors = { bg, ink, bright, green, straw, glow: straw, night };

    const { width, height } = enterVisibleFrame(ctx, options);
    const marginX = ((oversample - 1) * width) / 2;
    const marginY = ((oversample - 1) * height) / 2;
    const unit = Math.min(width, height) / granularity;
    const surface = SURFACE * unit;
    const wave = place(9)();
    const ground = (x: number) =>
      surface + (Math.sin((x / unit) * 2.3 + wave * TAU) * 0.022 + Math.sin((x / unit) * 5.1 + wave * 40) * 0.008) * unit;
    const slice = Math.max(3, 0.03 * unit);
    const traceBelow = (line: (x: number) => number) => {
      ctx.beginPath();
      ctx.moveTo(-marginX - slice, height + marginY + slice);
      for (let x = -marginX - slice; x <= width + marginX + slice; x += slice) ctx.lineTo(x, line(x));
      ctx.lineTo(width + marginX + slice * 2, height + marginY + slice);
      ctx.closePath();
    };

    // ── Sky, trees and soil
    const [moonAt, moonSide] = [place(8)(), place(8, 1)()];
    if (surface > 50) {
      ctx.fillStyle = lerpColor(bg, straw, night ? 0.85 : 0.6);
      ctx.beginPath();
      const [mx, my, mr] = [width * (0.12 + moonAt * 0.76), surface * 0.42, surface * 0.27];
      ctx.arc(mx, my, mr, 0, TAU);
      ctx.fill();
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.arc(mx + (moonSide < 0.5 ? -1 : 1) * mr * 0.45, my - mr * 0.16, mr * 0.86, 0, TAU);
      ctx.fill();
    }
    const bark = lerpColor(soils[0], bg, 0.16);
    const step = TREE_STEP * unit;
    const slide = place(7)();
    const trees: { x: number; w: number; random: Rand }[] = [];
    for (let i = Math.floor(-marginX / step - slide) - 1; (i + slide - 1) * step <= width + marginX; i++) {
      const random = place(6, i);
      trees.push({ x: (i + slide + (random() - 0.5) * 0.4) * step, w: (0.1 + random() * 0.06) * unit, random });
    }
    ctx.fillStyle = bark;
    for (const { x, w } of trees) {
      const y = ground(x);
      ctx.beginPath();
      ctx.moveTo(x - w * 0.42, -marginY - 2);
      ctx.lineTo(x - w * 0.42, 0);
      ctx.bezierCurveTo(x - w * 0.38, y * 0.6, x - w * 0.5, y * 0.85, x - w * 1.15, y + 0.03 * unit);
      ctx.lineTo(x + w * 1.15, y + 0.03 * unit);
      ctx.bezierCurveTo(x + w * 0.5, y * 0.85, x + w * 0.38, y * 0.6, x + w * 0.42, 0);
      ctx.lineTo(x + w * 0.42, -marginY - 2);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = lerpColor(bark, bg, 0.3);
      ctx.lineWidth = Math.max(1, w * 0.06);
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (const [dx, from, to] of [[-0.16, -0.1, 0.5], [0.12, 0.2, 0.86], [-0.05, 0.62, 0.95], [0.24, -0.1, 0.32]]) {
        ctx.moveTo(x + dx * w, y * from);
        ctx.quadraticCurveTo(x + dx * w * 1.2, y * ((from + to) / 2), x + dx * w, y * to);
      }
      ctx.stroke();
    }

    traceBelow(ground);
    ctx.fillStyle = soils[0];
    ctx.fill();
    const layer = surface + (height - surface) * (0.42 + place(9, 1)() * 0.16);
    traceBelow((x) => layer + (Math.sin((x / unit) * 1.7 + wave * 90) * 0.035 + Math.sin((x / unit) * 4.3 + wave * 20) * 0.012) * unit);
    ctx.fillStyle = soils[1];
    ctx.fill();

    // ── Dens and what lies between them
    const items = tossLayout(rand, {
      width: width * oversample,
      height: height * oversample,
      granularity: granularity * oversample,
      gap: 0.03,
      tiers: [
        { radius: DEN * denSize, jitter: 0.1 },
        { radius: DEN * 0.6 * denSize, jitter: 0.12 },
        { radius: 0.036, jitter: 0.3, fill: 0.9 },
        { radius: 0.012, jitter: 0.5, fill: 0.7 },
      ],
      accept: (x, y, r) => y - marginY - r * (r > 0.05 * unit ? 1.12 : 1.4) > ground(x - marginX) + 0.012 * unit,
    });

    ctx.save();
    traceBelow(ground);
    ctx.clip();
    ctx.fillStyle = lerpColor(soils[0], bg, 0.3);
    for (const { x, w, random } of trees) {
      const y = ground(x);
      const count = 5;
      for (let i = 0; i < count; i++) {
        const spread = (i + 0.5) / count - 0.5;
        const [bias, long] = [random(), random()];
        const own = place(5, Math.floor(bias * 1e6));
        ctx.beginPath();
        growRoot(
          ctx,
          { x: x + spread * w * 2, y: y + 0.004 * unit },
          Math.PI / 2 - spread * 2.5 + (bias - 0.5) * 0.4,
          (0.2 + 0.62 * roots) * (0.7 + long * 0.6) * unit,
          (0.018 + 0.034 * roots) * unit,
          own,
          2,
        );
        ctx.fill();
      }
    }
    ctx.restore();

    for (const { x: px, y: py, r, tier, rotation, rand: random } of items) {
      const [x, y] = [px - marginX, py - marginY];
      const soil = y > layer ? soils[1] : soils[0];
      if (tier === 3) {
        ctx.fillStyle = lerpColor(soil, bg, 0.25);
        ctx.beginPath();
        ctx.arc(x, y, r, 0, TAU);
        ctx.fill();
        continue;
      }
      if (tier === 2) {
        const kind = random();
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(rotation);
        if (kind < 0.55) {
          ctx.beginPath();
          traceClosedPath(ctx, blobPoints(random, { x: 0, y: 0, rx: r, ry: r * 0.68, points: 7, irregularity: 0.16 }));
          ctx.fillStyle = lerpColor(soil, bg, 0.36);
          ctx.fill();
          ctx.strokeStyle = lerpColor(soil, bg, 0.6);
          ctx.lineWidth = Math.max(1, r * 0.1);
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.arc(0, r * 0.1, r * 0.5, 1.15 * Math.PI, 1.6 * Math.PI);
          ctx.stroke();
        } else {
          // Buried acorn
          const nut = contrastingColor(soil, [straw, green, bg], 1.6);
          ctx.beginPath();
          ctx.moveTo(-r * 0.56, -r * 0.1);
          ctx.bezierCurveTo(-r * 0.66, r * 0.62, -r * 0.24, r * 0.84, 0, r * 0.98);
          ctx.bezierCurveTo(r * 0.24, r * 0.84, r * 0.66, r * 0.62, r * 0.56, -r * 0.1);
          ctx.closePath();
          ctx.fillStyle = nut;
          ctx.fill();
          const cup = lerpColor(nut, soil, 0.5);
          ctx.beginPath();
          ctx.moveTo(-r * 0.7, -r * 0.04);
          ctx.bezierCurveTo(-r * 0.76, -r * 0.82, r * 0.76, -r * 0.82, r * 0.7, -r * 0.04);
          ctx.quadraticCurveTo(0, r * 0.12, -r * 0.7, -r * 0.04);
          ctx.fillStyle = cup;
          ctx.fill();
          ctx.strokeStyle = cup;
          ctx.lineWidth = r * 0.17;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(0, -r * 0.55);
          ctx.quadraticCurveTo(r * 0.02, -r * 0.8, r * 0.16, -r * 0.92);
          ctx.stroke();
        }
        ctx.restore();
        continue;
      }

      const picks = Array.from({ length: 10 }, random);
      const wall = lerpColor(bg, bright[Math.floor(picks[0] * bright.length)], night ? 0.13 : 0.1);
      const thin = Math.max(0.02, 1 / r);
      const outline = blobPoints(random, { x: 0, y: 0, rx: 1, ry: 0.95, points: 10, irregularity: 0.045 });
      const hollow = () => {
        ctx.beginPath();
        traceClosedPath(ctx, outline);
      };
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(r, r);
      hollow();
      ctx.lineJoin = 'round';
      ctx.strokeStyle = lerpColor(soil, night ? bg : ink, 0.45);
      ctx.lineWidth = 0.17;
      ctx.stroke();
      ctx.strokeStyle = lerpColor(soil, bg, 0.42);
      ctx.lineWidth = 0.075;
      ctx.stroke();
      ctx.fillStyle = wall;
      ctx.fill();
      ctx.save();
      hollow();
      ctx.clip();
      drawLantern(ctx, (picks[1] - 0.5) * 0.9, 0.42 + picks[2] * 0.12, colors, wall);
      drawBed(ctx, Math.floor(picks[3] * 4), random, colors, wall, thin);

      const isFox = tier === 0 ? picks[4] < 0.25 + foxMix * 0.75 : picks[4] < foxMix ** 2 * 1.1 - 0.1;
      const kind = isFox ? fox : tier === 0 ? (picks[5] < 0.5 ? badger : hare) : picks[5] < 0.5 ? mice : picks[5] < 0.75 ? hare : badger;
      const coats = {
        fox: picks[6] < 0.72 ? rust : straw,
        badger: lerpColor(ink, bg, 0.42),
        hare: lerpColor(picks[6] < 0.5 ? straw : nearestHue(bright, 220), bg, 0.12),
        mice: lerpColor(nearestHue(bright, picks[6] * 360), bg, 0.12),
      };
      const coat = contrastingColor(
        wall,
        [kind === fox ? coats.fox : kind === badger ? coats.badger : kind === hare ? coats.hare : coats.mice, rust, ink],
        1.5,
      );
      const line = contrastingColor(coat, night ? [bg, ink] : [ink, bg], 1.9);
      const fur: Fur = {
        coat,
        shade: lerpColor(coat, line, 0.38),
        pale: contrastingColor(coat, night ? [ink, bg] : [bg, ink], 1.25),
        line,
        gap: wall,
        gapWidth: Math.max(0.045, 1.4 / r),
      };
      ctx.translate((picks[7] - 0.5) * 0.08, 0.1);
      const size = 0.79 + picks[8] * 0.05;
      ctx.scale(picks[9] < 0.5 ? size : -size, size);
      kind(ctx, fur, random);
      ctx.restore();
      ctx.restore();
    }

    // ── Grass, mushrooms and flowers on the ground
    const blade = 0.018 * unit;
    ctx.lineCap = 'round';
    for (let i = Math.floor(-marginX / blade) - 1; i * blade <= width + marginX + blade; i++) {
      const random = place(4, i);
      const [chance, dx, tall, lean, tone] = Array.from({ length: 5 }, random);
      if (chance > 0.8) continue;
      const x = (i + dx) * blade;
      const y = ground(x) + 0.006 * unit;
      const h = (0.018 + tall * tall * 0.045) * unit;
      ctx.fillStyle = tone < 0.6 ? green : lerpColor(green, bg, 0.35);
      ctx.beginPath();
      ctx.moveTo(x - blade * 0.34, y);
      ctx.quadraticCurveTo(x, y - h * 0.6, x + (lean - 0.5) * h, y - h);
      ctx.quadraticCurveTo(x + blade * 0.3, y - h * 0.4, x + blade * 0.34, y);
      ctx.fill();
    }
    const plot = 0.19 * unit;
    for (let i = Math.floor(-marginX / plot) - 1; i * plot <= width + marginX + plot; i++) {
      const random = place(3, i);
      const [chance, dx, pick, tall, count] = Array.from({ length: 5 }, random);
      if (chance > 0.55) continue;
      for (let k = 0; k < 1 + Math.floor(count * 2.6); k++) {
        const x = (i + dx) * plot + k * 0.032 * unit;
        const y = ground(x) + 0.004 * unit;
        const h = (0.045 + tall * 0.035) * unit * (k % 2 ? 0.66 : 1);
        const cap = withoutColor(bright, green)[Math.floor(pick * withoutColor(bright, green).length)];
        ctx.fillStyle = lerpColor(cap, bg, 0.6);
        ctx.beginPath();
        ctx.moveTo(x - h * 0.13, y);
        ctx.quadraticCurveTo(x - h * 0.06, y - h * 0.4, x - h * 0.1, y - h * 0.7);
        ctx.lineTo(x + h * 0.1, y - h * 0.7);
        ctx.quadraticCurveTo(x + h * 0.06, y - h * 0.4, x + h * 0.13, y);
        ctx.fill();
        ctx.fillStyle = cap;
        ctx.beginPath();
        ctx.moveTo(x - h * 0.42, y - h * 0.62);
        ctx.bezierCurveTo(x - h * 0.4, y - h * 1.15, x + h * 0.4, y - h * 1.15, x + h * 0.42, y - h * 0.62);
        ctx.quadraticCurveTo(x, y - h * 0.5, x - h * 0.42, y - h * 0.62);
        ctx.fill();
        ctx.fillStyle = contrastingColor(cap, [bg, ink], 1.5);
        ctx.beginPath();
        for (const [sx, sy, sr] of [[-0.18, 0.78, 0.06], [0.05, 0.88, 0.07], [0.22, 0.74, 0.05]]) {
          ctx.moveTo(x + (sx + sr) * h, y - sy * h);
          ctx.arc(x + sx * h, y - sy * h, sr * h, 0, TAU);
        }
        ctx.fill();
      }
    }
    ctx.restore();
  },
};
