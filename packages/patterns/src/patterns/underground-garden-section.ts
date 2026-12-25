import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import {
  blobPoints,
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
  { type: 'slider', key: 'rootSize', label: 'Root Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'soilLife', label: 'Soil Life (worms, moles, stones)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'leafHeight', label: 'Leaf Height', min: 0.65, max: 1.2, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/**
 * One garden bed from its sky to its lowest soil, as a share of the canvas's
 * short side. A single bed fills the picture at granularity 1; more of them
 * stand above each other when zoomed out.
 */
const BED = 1.04;
/** Height of the soil line in a bed, measured from the middle of the picture. */
const GROUND = -0.1;
const SOIL_DEPTH = 0.63;
/** Plants are drawn in tenths of the short side. */
const TENTH = 0.1;

type Ctx = CanvasRenderingContext2D;

interface Look {
  /** Skin of the root, its second colour and the lines on it */
  skin: string;
  second: string;
  line: string;
  leaf: string;
  leafDark: string;
  leafPale: string;
  stem: string;
  flower: string;
  flowerHeart: string;
  soil: string;
  bg: string;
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

interface Blade {
  x: number;
  /** Angle at the ground, 0 is straight up */
  lean: number;
  length: number;
  half: number;
  /** How far the tip drops outwards, 0 to 1 */
  droop: number;
}

/** A point on a leaf's middle line, and the direction there. */
function alongBlade({ x, lean, length, droop }: Blade, t: number) {
  const side = Math.sign(lean) || 1;
  const [ax, ay] = [x + Math.sin(lean) * length * 0.55, -Math.cos(lean) * length * 0.62];
  const [bx, by] = [x + Math.sin(lean) * length + side * droop * length * 0.32, -Math.cos(lean) * length * (1 - droop * 0.42)];
  const u = 1 - t;
  const px = u * u * x + 2 * u * t * ax + t * t * bx;
  const py = 2 * u * t * ay + t * t * by;
  const [dx, dy] = [2 * u * (ax - x) + 2 * t * (bx - ax), 2 * u * ay + 2 * t * (by - ay)];
  return { x: px, y: py, angle: Math.atan2(dy, dx) };
}

/** Broad leaf on a stalk, with a middle rib and side veins. */
function broadLeaf(ctx: Ctx, look: Look, blade: Blade, fill: string, rib: string, options: { from?: number; waves?: number } = {}) {
  const { from = 0.36, waves = 0 } = options;
  const steps = 18;
  const point = (t: number, side: number) => {
    const at = from + (1 - from) * t;
    const p = alongBlade(blade, at);
    const swell = Math.sin(Math.PI * Math.min(1, t * 0.9 + 0.1) ** 0.8) ** 0.8;
    const w = blade.half * swell * (1 + (waves ? Math.sin(t * waves * Math.PI) * 0.13 : 0)) * (t >= 1 ? 0 : 1);
    return { x: p.x - Math.sin(p.angle) * w * side, y: p.y + Math.cos(p.angle) * w * side };
  };
  ctx.lineCap = 'round';
  for (const [color, w] of [[look.bg, 0.16 + look.gapWidth * 2], [rib, 0.16]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = w;
    ctx.beginPath();
    for (let i = 0; i <= 6; i++) {
      const p = alongBlade(blade, (i / 6) * (from + 0.06));
      ctx.lineTo(p.x, p.y + (i === 0 ? 0.1 : 0));
    }
    ctx.stroke();
  }
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const p = point(i / steps, 1);
    ctx.lineTo(p.x, p.y);
  }
  for (let i = steps; i >= 0; i--) {
    const p = point(i / steps, -1);
    ctx.lineTo(p.x, p.y);
  }
  ctx.closePath();
  cut(ctx, fill, look.bg, look.gapWidth * 2);
  ctx.strokeStyle = rib;
  ctx.lineWidth = Math.max(0.075, look.thin);
  ctx.beginPath();
  for (let i = 0; i <= 8; i++) {
    const p = alongBlade(blade, from + (1 - from) * (i / 8) * 0.93);
    ctx.lineTo(p.x, p.y);
  }
  ctx.stroke();
  ctx.lineWidth = Math.max(0.045, look.thin);
  ctx.beginPath();
  for (const t of [0.2, 0.38, 0.56, 0.72]) {
    const p = alongBlade(blade, from + (1 - from) * t);
    for (const side of [-1, 1]) {
      const q = point(t + 0.13, side * 0.74);
      ctx.moveTo(p.x, p.y);
      ctx.quadraticCurveTo((p.x + q.x) / 2 + Math.cos(p.angle) * 0.04, (p.y + q.y) / 2, q.x, q.y);
    }
  }
  ctx.stroke();
}

/** Feathery leaf: small leaflets on both sides of a thin stalk. */
function featherLeaf(ctx: Ctx, look: Look, blade: Blade, fill: string) {
  ctx.strokeStyle = fill;
  ctx.lineCap = 'round';
  ctx.lineWidth = 0.1;
  ctx.beginPath();
  for (let i = 0; i <= 10; i++) {
    const p = alongBlade(blade, i / 10);
    ctx.lineTo(p.x, p.y + (i === 0 ? 0.1 : 0));
  }
  ctx.stroke();
  ctx.fillStyle = fill;
  ctx.beginPath();
  for (let i = 0; i < 9; i++) {
    const t = 0.34 + i * 0.076;
    const p = alongBlade(blade, t);
    const l = blade.half * (1.1 - Math.abs(t - 0.52) * 1.5);
    for (const side of [-1, 1]) {
      const a = p.angle + side * 0.95;
      for (const [offset, size] of [[0.45, 0.62], [0.95, 0.5]]) {
        const [cx, cy] = [p.x + Math.cos(a) * l * offset, p.y + Math.sin(a) * l * offset];
        ctx.moveTo(cx + Math.cos(a) * l * size, cy + Math.sin(a) * l * size);
        ctx.ellipse(cx, cy, l * size, l * 0.17, a, 0, TAU);
      }
    }
  }
  const tip = alongBlade(blade, 1);
  ctx.moveTo(tip.x, tip.y);
  ctx.ellipse(tip.x, tip.y, blade.half * 0.5, blade.half * 0.2, tip.angle, 0, TAU);
  ctx.fill();
}

/** Narrow strap or tube that tapers to a point. */
function strapLeaf(ctx: Ctx, look: Look, blade: Blade, fill: string, line: string) {
  const steps = 12;
  ctx.beginPath();
  for (const side of [1, -1]) {
    for (let k = 0; k <= steps; k++) {
      const t = (side > 0 ? k : steps - k) / steps;
      const p = alongBlade(blade, t);
      const w = blade.half * (1 - t ** 2.4) * side;
      ctx.lineTo(p.x - Math.sin(p.angle) * w, p.y + Math.cos(p.angle) * w + (t === 0 ? 0.12 : 0));
    }
  }
  ctx.closePath();
  cut(ctx, fill, look.bg, look.gapWidth * 2);
  ctx.strokeStyle = line;
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(0.045, look.thin);
  ctx.beginPath();
  for (let i = 1; i <= 8; i++) {
    const p = alongBlade(blade, i / 9);
    ctx.lineTo(p.x, p.y);
  }
  ctx.stroke();
}

/** Thin roots at the foot of a bulb. */
function rootHairs(ctx: Ctx, color: string, thin: number, y: number, spread: number, long: number, count: number) {
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(0.045, thin);
  ctx.beginPath();
  for (let i = 0; i < count; i++) {
    const t = count === 1 ? 0 : i / (count - 1) - 0.5;
    ctx.moveTo(t * spread * 0.5, y - 0.05);
    ctx.bezierCurveTo(t * spread, y + long * 0.3, t * spread * 1.5 + (i % 2 ? 0.1 : -0.1), y + long * 0.6, t * spread * 1.9, y + long * (1 - Math.abs(t) * 0.5));
  }
  ctx.stroke();
}

// ── Vegetables. The soil line is y = 0; roots go down, leaves go up. ────────

interface Crop {
  /** Half of the room it takes along the bed */
  half: number;
  long: boolean;
  /** Hues for the skin and the second colour; undefined means pale */
  hues: readonly [number | undefined, number | undefined];
  root: (ctx: Ctx, look: Look, random: Rand) => void;
  leaves: (ctx: Ctx, look: Look, tall: number, random: Rand) => void;
}

/** Mirrored outline from points (half width, depth), top to bottom. */
function traceRoot(ctx: Ctx, points: readonly (readonly [number, number])[]) {
  ctx.beginPath();
  traceClosedPath(ctx, [...points.map(([x, y]) => ({ x, y })), ...[...points].reverse().filter(([x]) => x > 0.02).map(([x, y]) => ({ x: -x, y }))]);
}

const carrot: Crop = {
  half: 0.66,
  long: true,
  hues: [24, 46],
  root(ctx, look, random) {
    const bend = (random() - 0.5) * 0.4;
    ctx.save();
    ctx.transform(1, 0, bend * 0.18, 1, 0, 0);
    const shape: [number, number][] = [[0.3, -0.16], [0.6, 0.06], [0.58, 0.9], [0.42, 2.1], [0.2, 3.2], [0.06, 4.0], [0, 4.4]];
    traceRoot(ctx, shape);
    cut(ctx, look.skin, look.soil, look.gapWidth * 2);
    ctx.save();
    traceRoot(ctx, shape);
    ctx.clip();
    ctx.fillStyle = lerpColor(look.skin, look.second, 0.4);
    ctx.beginPath();
    ctx.moveTo(-0.44, -0.2);
    ctx.quadraticCurveTo(-0.34, 1.8, -0.04, 3.6);
    ctx.quadraticCurveTo(-0.2, 1.6, -0.2, -0.2);
    ctx.fill();
    ctx.strokeStyle = look.line;
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(0.07, look.thin);
    ctx.beginPath();
    for (const [i, y] of [0.5, 0.95, 1.35, 1.8, 2.25, 2.7, 3.1].entries()) {
      const w = 0.62 * (1 - y / 4.4) + 0.08;
      const [from, to] = i % 2 ? [-1, -0.25] : [0.1, 1];
      ctx.moveTo(from * w, y);
      ctx.quadraticCurveTo(((from + to) / 2) * w, y + 0.1, to * w, y);
    }
    ctx.stroke();
    ctx.restore();
    ctx.restore();
  },
  leaves(ctx, look, tall, random) {
    for (const [i, lean] of [-0.72, 0.7, -0.4, 0.42, -0.08, 0.14].entries()) {
      featherLeaf(ctx, look, { x: lean * 0.2, lean: lean + (random() - 0.5) * 0.12, length: tall * (0.86 + random() * 0.24), half: 0.42, droop: 0.4 + Math.abs(lean) * 0.4 }, i % 2 ? look.leaf : look.leafDark);
    }
  },
};

const beetroot: Crop = {
  half: 1.2,
  long: false,
  hues: [330, 350],
  root(ctx, look) {
    const shape: [number, number][] = [[0.34, -0.3], [0.92, 0.12], [1.18, 0.95], [0.86, 1.75], [0.32, 2.2], [0.09, 2.7], [0, 3.3]];
    traceRoot(ctx, shape);
    cut(ctx, look.skin, look.soil, look.gapWidth * 2);
    ctx.save();
    traceRoot(ctx, shape);
    ctx.clip();
    ctx.strokeStyle = look.line;
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(0.08, look.thin);
    ctx.beginPath();
    for (const y of [0.0, 0.34, 1.62, 1.94]) {
      ctx.moveTo(-0.72 + Math.abs(y - 1) * 0.1, y + 0.05);
      ctx.quadraticCurveTo(0, y + 0.26, 0.72 - Math.abs(y - 1) * 0.1, y + 0.05);
    }
    ctx.stroke();
    ctx.fillStyle = lerpColor(look.skin, look.bg, 0.35);
    ctx.beginPath();
    ctx.ellipse(-0.6, 0.72, 0.15, 0.32, 0.3, 0, TAU);
    ctx.fill();
    ctx.restore();
  },
  leaves(ctx, look, tall, random) {
    for (const [i, lean] of [-0.78, 0.8, -0.44, 0.42, 0.02].entries()) {
      broadLeaf(ctx, look, { x: lean * 0.3, lean: lean + (random() - 0.5) * 0.1, length: tall * (0.98 + random() * 0.12), half: 0.52, droop: 0.35 + Math.abs(lean) * 0.3 }, i % 2 ? look.leaf : look.leafDark, look.stem, { waves: 7 });
    }
  },
};

const radish: Crop = {
  half: 0.8,
  long: false,
  hues: [352, undefined],
  root(ctx, look) {
    const shape: [number, number][] = [[0.24, -0.26], [0.62, 0.05], [0.76, 0.62], [0.5, 1.16], [0.16, 1.42], [0.05, 1.8], [0, 2.4]];
    traceRoot(ctx, shape);
    cut(ctx, look.skin, look.soil, look.gapWidth * 2);
    ctx.save();
    traceRoot(ctx, shape);
    ctx.clip();
    ctx.fillStyle = look.second;
    ctx.beginPath();
    ctx.moveTo(-1, 1.0);
    ctx.quadraticCurveTo(-0.4, 1.2, 0, 1.02);
    ctx.quadraticCurveTo(0.4, 1.2, 1, 1.0);
    ctx.lineTo(1, 3);
    ctx.lineTo(-1, 3);
    ctx.fill();
    ctx.fillStyle = lerpColor(look.skin, look.bg, 0.45);
    ctx.beginPath();
    ctx.ellipse(-0.36, 0.4, 0.1, 0.22, 0.35, 0, TAU);
    ctx.fill();
    ctx.restore();
  },
  leaves(ctx, look, tall, random) {
    for (const [i, lean] of [-0.66, 0.64, -0.2, 0.24].entries()) {
      broadLeaf(ctx, look, { x: lean * 0.2, lean: lean + (random() - 0.5) * 0.1, length: tall * (0.62 + random() * 0.12), half: 0.36, droop: 0.3 }, i % 2 ? look.leaf : look.leafPale, look.leafDark, { from: 0.28, waves: 5 });
    }
  },
};

const onion: Crop = {
  half: 1.12,
  long: false,
  hues: [40, 290],
  root(ctx, look) {
    rootHairs(ctx, lerpColor(look.skin, look.bg, 0.4), look.thin, 1.72, 0.7, 0.85, 7);
    const shape: [number, number][] = [[0.2, -0.62], [0.3, -0.2], [0.86, 0.32], [1.08, 0.92], [0.78, 1.46], [0.24, 1.74], [0, 1.78]];
    traceRoot(ctx, shape);
    cut(ctx, look.skin, look.soil, look.gapWidth * 2);
    ctx.save();
    traceRoot(ctx, shape);
    ctx.clip();
    ctx.strokeStyle = look.line;
    ctx.lineWidth = Math.max(0.065, look.thin);
    ctx.beginPath();
    for (const rib of [-0.95, -0.55, -0.18, 0.18, 0.55, 0.95]) {
      ctx.moveTo(rib * 0.14, -0.6);
      ctx.bezierCurveTo(rib * 0.3, 0.1, rib * 1.22, 0.5, rib * 0.98, 1.0);
      ctx.quadraticCurveTo(rib * 0.8, 1.5, rib * 0.12, 1.8);
    }
    ctx.stroke();
    ctx.restore();
  },
  leaves(ctx, look, tall, random) {
    for (const [i, lean] of [-0.56, 0.6, -0.26, 0.3].entries()) {
      strapLeaf(ctx, look, { x: lean * 0.16, lean: lean + (random() - 0.5) * 0.12, length: tall * (0.94 + random() * 0.2), half: 0.17, droop: i < 2 ? 0.75 : 0.25 }, i % 2 ? look.leaf : look.leafDark, look.leafPale);
    }
    // One stalk with a round flower head
    const head: Blade = { x: 0, lean: 0.04 + (random() - 0.5) * 0.14, length: tall * 0.98, half: 0.09, droop: 0 };
    strapLeaf(ctx, look, head, look.leaf, look.leafPale);
    const top = alongBlade(head, 0.94);
    ctx.fillStyle = look.bg;
    ctx.beginPath();
    ctx.arc(top.x, top.y, 0.5, 0, TAU);
    ctx.fill();
    ctx.fillStyle = look.flower;
    ctx.beginPath();
    for (let k = 0; k < 44; k++) {
      const d = 0.068 * Math.sqrt(k);
      const a = k * 2.39996;
      ctx.moveTo(top.x + Math.cos(a) * d + 0.052, top.y + Math.sin(a) * d);
      ctx.arc(top.x + Math.cos(a) * d, top.y + Math.sin(a) * d, 0.052, 0, TAU);
    }
    ctx.fill();
  },
};

const potato: Crop = {
  half: 1.5,
  long: false,
  hues: [38, undefined],
  root(ctx, look, random) {
    const tubers = [[-1.0, 0.95, 0.52, 0.4], [0.92, 0.82, 0.58, 0.42], [-0.12, 1.5, 0.62, 0.44], [1.06, 1.86, 0.44, 0.33], [-1.02, 2.0, 0.5, 0.36]];
    ctx.strokeStyle = lerpColor(look.skin, look.bg, 0.4);
    ctx.lineCap = 'round';
    ctx.lineWidth = 0.09;
    ctx.beginPath();
    for (const [x, y] of tubers) {
      ctx.moveTo(0, -0.1);
      ctx.bezierCurveTo(x * 0.1, y * 0.5, x * 0.6, y * 0.4, x, y - 0.1);
    }
    ctx.stroke();
    for (const [i, [x, y, rx, ry]] of tubers.entries()) {
      const outline = blobPoints(random, { x: 0, y: 0, rx, ry, points: 8, irregularity: 0.09 });
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate((random() - 0.5) * 0.9);
      ctx.beginPath();
      traceClosedPath(ctx, outline);
      cut(ctx, i % 2 ? lerpColor(look.skin, look.bg, 0.18) : look.skin, look.soil, look.gapWidth * 2);
      ctx.strokeStyle = look.line;
      ctx.lineWidth = Math.max(0.055, look.thin);
      ctx.beginPath();
      for (const [ex, ey] of [[-0.45, -0.25], [0.2, -0.4], [0.5, 0.2], [-0.1, 0.35]]) {
        ctx.moveTo(ex * rx - 0.07, ey * ry);
        ctx.quadraticCurveTo(ex * rx, ey * ry + 0.07, ex * rx + 0.07, ey * ry);
      }
      ctx.stroke();
      ctx.restore();
    }
  },
  leaves(ctx, look, tall, random) {
    const stalks = [-0.62, 0.62, -0.24, 0.26, 0.02];
    for (const [i, lean] of stalks.entries()) {
      const blade: Blade = { x: lean * 0.3, lean: lean + (random() - 0.5) * 0.1, length: tall * (0.7 + random() * 0.12 + (i === 4 ? 0.14 : 0)), half: 0.1, droop: 0.2 };
      const fill = i % 2 ? look.leaf : look.leafDark;
      ctx.strokeStyle = fill;
      ctx.lineWidth = 0.12;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let k = 0; k <= 8; k++) {
        const p = alongBlade(blade, k / 8);
        ctx.lineTo(p.x, p.y + (k === 0 ? 0.1 : 0));
      }
      ctx.stroke();
      for (const [t, side, size] of [[0.42, -1, 0.5], [0.46, 1, 0.5], [0.7, -1, 0.58], [0.74, 1, 0.58], [1, 0, 0.74]]) {
        const p = alongBlade(blade, t);
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.angle + side * 1.05);
        ctx.beginPath();
        ctx.moveTo(-0.04, 0);
        ctx.bezierCurveTo(size * 0.25, -size * 0.5, size * 0.75, -size * 0.36, size, 0);
        ctx.bezierCurveTo(size * 0.75, size * 0.36, size * 0.25, size * 0.5, -0.04, 0);
        ctx.closePath();
        cut(ctx, fill, look.bg, look.gapWidth * 1.4);
        ctx.strokeStyle = look.leafPale;
        ctx.lineWidth = Math.max(0.04, look.thin);
        ctx.beginPath();
        ctx.moveTo(size * 0.08, 0);
        ctx.lineTo(size * 0.8, 0);
        ctx.stroke();
        ctx.restore();
      }
    }
    for (const [dx, up] of [[-0.42, 0.9], [0.34, 0.98]]) {
      const [x, y] = [dx, -tall * up * 0.86];
      for (let k = 0; k < 5; k++) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate((k / 5) * TAU - Math.PI / 2);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.bezierCurveTo(0.08, -0.16, 0.24, -0.12, 0.3, 0);
        ctx.bezierCurveTo(0.24, 0.12, 0.08, 0.16, 0, 0);
        cut(ctx, look.flower, look.bg, look.gapWidth);
        ctx.restore();
      }
      ctx.fillStyle = look.flowerHeart;
      ctx.beginPath();
      ctx.arc(x, y, 0.085, 0, TAU);
      ctx.fill();
    }
  },
};

const turnip: Crop = {
  half: 1.16,
  long: false,
  hues: [undefined, 300],
  root(ctx, look) {
    const shape: [number, number][] = [[0.4, -0.42], [1.0, -0.06], [1.12, 0.6], [0.7, 1.2], [0.2, 1.5], [0.07, 1.95], [0, 2.6]];
    traceRoot(ctx, shape);
    cut(ctx, look.skin, look.soil, look.gapWidth * 2);
    ctx.save();
    traceRoot(ctx, shape);
    ctx.clip();
    ctx.fillStyle = look.second;
    ctx.beginPath();
    ctx.moveTo(-1.4, -0.6);
    ctx.lineTo(1.4, -0.6);
    ctx.lineTo(1.4, 0.26);
    for (let i = 0; i < 8; i++) ctx.quadraticCurveTo(1.2 - i * 0.35, i % 2 ? 0.2 : 0.62, 1.05 - i * 0.35, 0.3);
    ctx.lineTo(-1.4, 0.26);
    ctx.fill();
    ctx.strokeStyle = look.line;
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(0.06, look.thin);
    ctx.beginPath();
    for (const y of [0.95, 1.22]) {
      ctx.moveTo(-0.4, y);
      ctx.quadraticCurveTo(0, y + 0.12, 0.34, y);
    }
    ctx.stroke();
    ctx.restore();
  },
  leaves(ctx, look, tall, random) {
    for (const [i, lean] of [-0.7, 0.72, -0.34, 0.36, 0].entries()) {
      broadLeaf(ctx, look, { x: lean * 0.34, lean: lean + (random() - 0.5) * 0.1, length: tall * (0.84 + random() * 0.14), half: 0.44, droop: 0.4 }, i % 2 ? look.leafPale : look.leaf, look.leafDark, { from: 0.3, waves: 9 });
    }
  },
};

const daikon: Crop = {
  half: 0.88,
  long: true,
  hues: [undefined, 130],
  root(ctx, look, random) {
    const bend = (random() - 0.5) * 0.3;
    ctx.save();
    ctx.transform(1, 0, bend * 0.14, 1, 0, 0);
    const shape: [number, number][] = [[0.36, -0.52], [0.68, -0.22], [0.76, 0.9], [0.74, 2.2], [0.52, 3.4], [0.18, 4.15], [0, 4.8]];
    traceRoot(ctx, shape);
    cut(ctx, look.skin, look.soil, look.gapWidth * 2);
    ctx.save();
    traceRoot(ctx, shape);
    ctx.clip();
    ctx.fillStyle = lerpColor(look.skin, look.second, 0.5);
    ctx.fillRect(-1, -1, 2, 1.24);
    ctx.strokeStyle = look.line;
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(0.055, look.thin);
    ctx.beginPath();
    for (const [i, y] of [0.7, 1.3, 1.8, 2.4, 2.9, 3.4].entries()) {
      const from = i % 2 ? -0.74 : 0.2;
      ctx.moveTo(from, y);
      ctx.quadraticCurveTo(from + 0.27, y + 0.09, from + 0.54, y);
    }
    ctx.stroke();
    ctx.restore();
    ctx.restore();
  },
  leaves(ctx, look, tall, random) {
    for (const [i, lean] of [-0.82, 0.84, -0.46, 0.5, -0.06].entries()) {
      const blade: Blade = { x: lean * 0.3, lean: lean + (random() - 0.5) * 0.1, length: tall * (0.94 + random() * 0.16), half: 0.4, droop: 0.55 };
      const fill = i % 2 ? look.leaf : look.leafDark;
      // Lobes on both sides of a pale rib
      ctx.beginPath();
      for (let k = 0; k < 7; k++) {
        const p = alongBlade(blade, 0.24 + k * 0.105);
        const l = 0.24 + k * 0.045;
        for (const side of [-1, 1]) {
          const a = p.angle + side * 1.05;
          const [cx, cy] = [p.x + Math.cos(a) * l * 0.55, p.y + Math.sin(a) * l * 0.55];
          ctx.moveTo(cx + Math.cos(a) * l * 0.72, cy + Math.sin(a) * l * 0.72);
          ctx.ellipse(cx, cy, l * 0.72, l * 0.36, a, 0, TAU);
        }
      }
      const tip = alongBlade(blade, 0.95);
      ctx.moveTo(tip.x + Math.cos(tip.angle) * 0.44, tip.y + Math.sin(tip.angle) * 0.44);
      ctx.ellipse(tip.x, tip.y, 0.44, 0.33, tip.angle, 0, TAU);
      cut(ctx, fill, look.bg, look.gapWidth * 1.6);
      ctx.fill();
      ctx.strokeStyle = look.leafPale;
      ctx.lineCap = 'round';
      ctx.lineWidth = 0.1;
      ctx.beginPath();
      for (let k = 0; k <= 8; k++) {
        const p = alongBlade(blade, k / 8.6);
        ctx.lineTo(p.x, p.y + (k === 0 ? 0.1 : 0));
      }
      ctx.stroke();
    }
  },
};

const leek: Crop = {
  half: 0.72,
  long: true,
  hues: [undefined, 130],
  root(ctx, look) {
    rootHairs(ctx, look.skin, look.thin, 2.75, 0.8, 1.0, 8);
    const shape: [number, number][] = [[0.36, -0.7], [0.38, 0.4], [0.38, 1.7], [0.52, 2.3], [0.4, 2.72], [0, 2.84]];
    traceRoot(ctx, shape);
    cut(ctx, look.skin, look.soil, look.gapWidth * 2);
    ctx.save();
    traceRoot(ctx, shape);
    ctx.clip();
    ctx.fillStyle = lerpColor(look.skin, look.second, 0.55);
    ctx.fillRect(-1, -1, 2, 1.12);
    ctx.strokeStyle = look.line;
    ctx.lineWidth = Math.max(0.05, look.thin);
    ctx.beginPath();
    for (const x of [-0.2, 0, 0.2]) {
      ctx.moveTo(x, -0.7);
      ctx.bezierCurveTo(x, 1.4, x * 1.6, 2.2, x * 0.7, 2.8);
    }
    ctx.stroke();
    ctx.restore();
  },
  leaves(ctx, look, tall, random) {
    for (const [i, lean] of [-0.7, 0.7, -0.42, 0.44, -0.14, 0.16].entries()) {
      strapLeaf(ctx, look, { x: lean * 0.24, lean: lean + (random() - 0.5) * 0.08, length: tall * (0.98 + random() * 0.16), half: 0.26, droop: 0.3 + Math.abs(lean) * 0.6 }, [look.leafDark, look.leafDark, look.leaf, look.leaf, look.leafPale, look.leaf][i], i === 4 ? look.leafDark : look.leafPale);
    }
  },
};

const LONG_CROPS: readonly Crop[] = [carrot, daikon, leek];
const ROUND_CROPS: readonly Crop[] = [beetroot, onion, radish, potato, turnip];

// ── Life in the soil. Each creature is about 2 wide and centred. ────────────

function drawMole(ctx: Ctx, fur: string, skin: string, pale: string, gap: string, gapWidth: number) {
  ctx.beginPath();
  ctx.moveTo(-1.0, 0.42);
  ctx.bezierCurveTo(-1.16, -0.2, -0.62, -0.58, -0.02, -0.52);
  ctx.bezierCurveTo(0.42, -0.5, 0.72, -0.22, 1.06, 0.06);
  ctx.quadraticCurveTo(1.12, 0.18, 1.0, 0.22);
  ctx.quadraticCurveTo(0.7, 0.46, 0.2, 0.46);
  ctx.closePath();
  cut(ctx, fur, gap, gapWidth * 2);
  ctx.beginPath();
  ctx.arc(1.08, 0.1, 0.11, 0, TAU);
  cut(ctx, skin, gap, gapWidth);
  // Shovel hand
  for (const [x, y, s] of [[0.42, 0.42, 1], [-0.62, 0.46, 0.7]]) {
    ctx.beginPath();
    ctx.moveTo(x - 0.2 * s, y - 0.12 * s);
    ctx.quadraticCurveTo(x + 0.06 * s, y - 0.28 * s, x + 0.26 * s, y - 0.1 * s);
    for (let i = 0; i < 4; i++) {
      ctx.lineTo(x + (0.34 - i * 0.14) * s, y + (0.13 + (i % 2) * 0.02) * s);
      ctx.lineTo(x + (0.22 - i * 0.14) * s, y + 0.04 * s);
    }
    ctx.closePath();
    cut(ctx, skin, gap, gapWidth);
  }
  ctx.strokeStyle = pale;
  ctx.lineCap = 'round';
  ctx.lineWidth = 0.05;
  ctx.beginPath();
  ctx.moveTo(0.54, -0.12);
  ctx.quadraticCurveTo(0.61, -0.05, 0.69, -0.1);
  for (const dy of [-0.05, 0.06, 0.16]) {
    ctx.moveTo(0.86, 0.12 + dy * 0.3);
    ctx.lineTo(0.7, 0.16 + dy);
  }
  ctx.moveTo(-0.1, 0.12);
  ctx.quadraticCurveTo(0.02, 0.2, 0.14, 0.18);
  ctx.stroke();
}

function drawWorm(ctx: Ctx, color: string, band: string, gap: string, gapWidth: number, wave: number) {
  const at = (t: number) => ({ x: -1 + t * 2, y: Math.sin(t * Math.PI * 2.4 + wave) * 0.26 * (0.6 + 0.4 * t) });
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [stroke, w] of [[gap, 0.25 + gapWidth * 2], [color, 0.25]] as const) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = w;
    ctx.beginPath();
    for (let i = 0; i <= 24; i++) {
      const p = at(i / 24);
      ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();
  }
  ctx.strokeStyle = band;
  ctx.lineCap = 'butt';
  ctx.beginPath();
  ctx.lineWidth = 0.25;
  for (const [i, t] of [0.6, 0.64, 0.68].entries()) {
    const p = at(t);
    if (i === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  }
  ctx.stroke();
  ctx.lineWidth = 0.035;
  ctx.beginPath();
  for (const t of [0.12, 0.22, 0.32, 0.42, 0.52, 0.8, 0.88]) {
    const [p, q] = [at(t), at(t + 0.01)];
    const a = Math.atan2(q.y - p.y, q.x - p.x) + Math.PI / 2;
    ctx.moveTo(p.x - Math.cos(a) * 0.11, p.y - Math.sin(a) * 0.11);
    ctx.lineTo(p.x + Math.cos(a) * 0.11, p.y + Math.sin(a) * 0.11);
  }
  ctx.stroke();
  const eye = at(0.985);
  ctx.fillStyle = band;
  ctx.beginPath();
  ctx.arc(eye.x + 0.03, eye.y - 0.03, 0.036, 0, TAU);
  ctx.fill();
}

function drawSnail(ctx: Ctx, body: string, shell: string, line: string, gap: string, gapWidth: number) {
  ctx.lineCap = 'round';
  for (const [stroke, w] of [[gap, 0.07 + gapWidth * 1.6], [body, 0.07]] as const) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.moveTo(0.78, -0.4);
    ctx.lineTo(0.72, -0.76);
    ctx.moveTo(0.88, -0.4);
    ctx.lineTo(1.0, -0.72);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(-1.0, 0);
  ctx.quadraticCurveTo(-0.6, -0.26, 0.2, -0.24);
  ctx.quadraticCurveTo(0.56, -0.24, 0.6, -0.42);
  ctx.quadraticCurveTo(0.72, -0.62, 0.96, -0.46);
  ctx.quadraticCurveTo(1.06, -0.1, 0.72, 0);
  ctx.closePath();
  cut(ctx, body, gap, gapWidth * 2);
  ctx.beginPath();
  ctx.arc(-0.12, -0.54, 0.48, 0, TAU);
  cut(ctx, shell, gap, gapWidth * 2);
  ctx.strokeStyle = line;
  ctx.lineWidth = 0.075;
  ctx.beginPath();
  for (let i = 0; i <= 40; i++) {
    const a = (i / 40) * TAU * 1.9 + 1.4;
    const r = 0.36 * (1 - i / 44);
    ctx.lineTo(-0.12 + Math.cos(a) * r, -0.54 + Math.sin(a) * r);
  }
  ctx.stroke();
}

// scheme-mode: semantic — bg sky, warm and dark foregrounds for soil, hues of real vegetables where the palette has them
export const undergroundGardenSection: PatternGenerator = {
  name: 'underground-garden-section',
  displayName: 'Underground Garden Section',
  description:
    'A vegetable bed cut open: carrots, beetroot, radishes, onions, potatoes, turnips, daikon and leeks grow down into layered soil with worms, a mole and stones, their leaves above. Kitchen garden, harvest.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const rootSize = getParam(options, paramDefs, 'rootSize');
    const soilLife = getParam(options, paramDefs, 'soilLife');
    const leafHeight = getParam(options, paramDefs, 'leafHeight');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    // ── Colours
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= (night ? 2.1 : 1.3));
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const bright = withoutColor(pool, ink);
    const single = new Set(bright).size < 2;
    const green = nearestHue(bright, 135);
    const earth = nearestHue(bright, 18);
    const deep = night ? bg : ink;
    const pale = night ? ink : bg;
    const soils = single
      ? [0.3, 0.2, 0.1].map((share) => lerpColor(ink, bg, night ? 0.5 + share : share))
      : [0.52, 0.66, 0.8].map((share) => lerpColor(earth, deep, share));

    const unit = Math.min(width, height) / granularity;
    const seen = pictureTest(options, { unit });
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);

    const beds = Math.ceil(halfH / BED) + 1;
    for (let bed = -beds; bed <= beds; bed++) {
      const base = bed * BED + GROUND;
      if (base - 0.45 > halfH || base + SOIL_DEPTH + 0.02 < -halfH) continue;
      const plan = place(0, bed);
      const [a, b, slide, phase, shiftLong, shiftRound] = Array.from({ length: 6 }, plan);
      const ground = (x: number) => base + Math.sin(x * 2.1 + a * TAU) * 0.012 + Math.sin(x * 5.3 + b * TAU) * 0.006;
      const bottom = base + SOIL_DEPTH;

      // ── Soil in three layers
      const slice = 0.03;
      const slices = Math.ceil(halfW / slice) + 1;
      const layers = [ground, (x: number) => base + 0.21 + Math.sin(x * 2.7 + b * 9) * 0.022, (x: number) => base + 0.42 + Math.sin(x * 1.9 + a * 9) * 0.026];
      layers.forEach((line, i) => {
        ctx.fillStyle = soils[i];
        ctx.beginPath();
        ctx.moveTo(-halfW - slice, bottom);
        for (let k = -slices; k <= slices; k++) ctx.lineTo(k * slice, line(k * slice));
        ctx.lineTo(halfW + slice, bottom);
        ctx.fill();
      });
      const soilAt = (y: number) => soils[y < 0.21 ? 0 : y < 0.42 ? 1 : 2];

      // Crumbs and pebbles
      const grid = 0.052;
      const across = Math.ceil(halfW / grid) + 1;
      for (let row = 0; row < SOIL_DEPTH / grid; row++) {
        for (let col = -across; col <= across; col++) {
          const random = place(1, bed, row, col);
          const [dx, dy, size, kind] = Array.from({ length: 4 }, random);
          const x = (col + dx) * grid;
          const y = 0.03 + (row + dy) * grid;
          if (kind > 0.62 || y > SOIL_DEPTH - 0.02) continue;
          const r = kind < 0.16 * (0.4 + soilLife) ? 0.011 + size * 0.011 : 0.0022 + size * 0.0028;
          if (r * unit < 0.7) continue;
          ctx.fillStyle = lerpColor(soilAt(y), kind < 0.4 ? bg : deep, night && kind >= 0.4 ? 0.3 : 0.2);
          ctx.beginPath();
          ctx.ellipse(x, base + y, r * 1.25, r, dx * 3, 0, TAU);
          ctx.fill();
        }
      }
      // Row of large stones at the bottom
      const stone = 0.125;
      const stones = Math.ceil(halfW / stone) + 2;
      for (let i = -stones; i <= stones; i++) {
        const random = place(2, bed, i);
        const [dx, size, tone, tilt] = Array.from({ length: 4 }, random);
        const rx = 0.05 + size * 0.022;
        ctx.save();
        ctx.translate((i + dx * 0.4) * stone, bottom - 0.012);
        ctx.rotate((tilt - 0.5) * 0.3);
        ctx.beginPath();
        traceClosedPath(ctx, blobPoints(random, { x: 0, y: 0, rx, ry: rx * 0.72, points: 8, irregularity: 0.1 }));
        cut(ctx, lerpColor(soils[2], bg, 0.16 + tone * 0.2), soils[2], 0.012);
        ctx.restore();
      }
      if (bed < beds) {
        ctx.fillStyle = bg;
        ctx.fillRect(-halfW - 0.1, bottom, halfW * 2 + 0.2, BED - SOIL_DEPTH - 0.02);
      }

      // ── Plan the row: long and round roots take turns
      interface Plot {
        x: number;
        crop: Crop;
        size: number;
        random: Rand;
        picks: number[];
      }
      const plots: Plot[] = [];
      for (const dir of [1, -1]) {
        let edge = (slide - 0.5) * 0.2;
        for (let i = 0; Math.abs(edge) < halfW + 0.6; i++) {
          const index = dir > 0 ? i : -1 - i;
          const random = place(3, bed, index);
          const picks = Array.from({ length: 10 }, random);
          const wrap = (value: number, count: number) => ((value % count) + count) % count;
          const isLong = wrap(index, 2) === 0;
          const crop = isLong
            ? LONG_CROPS[wrap(Math.floor(shiftLong * 3) + (index / 2) * (picks[0] < 0.8 ? 1 : 2), 3)]
            : ROUND_CROPS[wrap(Math.floor(shiftRound * 5) + ((index - 1) / 2) * 2, 5)];
          const size = rootSize * (0.9 + picks[1] * 0.16);
          const half = crop.half * size * TENTH + 0.012 + picks[2] * 0.012;
          plots.push({ x: edge + dir * half, crop, size, random, picks });
          edge += dir * half * 2;
        }
      }

      // ── Mole in its tunnel, below the roots
      const lane = 1.5;
      const lanes = Math.ceil(halfW / lane) + 1;
      const pink = nearestHue(bright, 356);
      for (let i = -lanes; i <= lanes; i++) {
        const random = place(4, bed, i);
        const [chance, dx, face, dy] = Array.from({ length: 4 }, random);
        if (chance > soilLife * 1.05) continue;
        const x = (i + (phase - 0.5) * 0.4 + (dx - 0.5) * 0.4) * lane;
        const y = base + 0.525 + dy * 0.012;
        if (!seen(x, y, 0.68)) continue;
        const dir = face < 0.5 ? -1 : 1;
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(dir, 1);
        ctx.fillStyle = lerpColor(soils[2], night ? '#000000' : deep, 0.6);
        ctx.beginPath();
        ctx.moveTo(-0.62, -0.012);
        ctx.bezierCurveTo(-0.36, -0.09, -0.12, -0.062, 0.06, -0.066);
        ctx.bezierCurveTo(0.2, -0.064, 0.2, 0.058, 0.06, 0.058);
        ctx.bezierCurveTo(-0.14, 0.054, -0.34, 0.03, -0.6, 0.05);
        ctx.quadraticCurveTo(-0.66, 0.02, -0.62, -0.012);
        ctx.fill();
        ctx.translate(0.03, 0.0);
        ctx.scale(0.105, 0.105);
        const fur = contrastingColor(soils[2], [lerpColor(nearestHue(bright, 225), pale, 0.15), pale], 1.7);
        drawMole(ctx, fur, contrastingColor(fur, [lerpColor(pink, pale, 0.3), pale, deep], 1.4), contrastingColor(fur, [deep, pale], 2), soils[2], Math.max(0.04, 1 / (0.105 * unit)));
        ctx.restore();
      }

      // ── Leaves behind, then roots
      const tint = (hue: number | undefined, share: number) =>
        hue === undefined ? lerpColor(pale, bright[0], single ? 0 : 0.06) : lerpColor(nearestHue(bright, hue), pale, single ? share : 0.05);
      const lookOf = (crop: Crop, picks: number[]): Look => {
        const [skinHue, secondHue] = crop.hues;
        const skin = contrastingColor(soils[0], [tint(skinHue, 0.75), lerpColor(tint(skinHue, 0.75), pale, 0.3), lerpColor(nearestHue(bright, 45), pale, 0.4), pale], 1.3);
        return {
          skin,
          second: contrastingColor(skin, [tint(secondHue, 0.4), pale, lerpColor(skin, deep, 0.45), deep], 1.3),
          line: lerpColor(skin, contrastingColor(skin, [deep, pale], 1.8), 0.42),
          leaf: picks[3] < 0.5 ? green : lerpColor(green, nearestHue(bright, 190), 0.4),
          leafDark: lerpColor(green, deep, 0.28),
          leafPale: lerpColor(green, bg, 0.42),
          stem: contrastingColor(green, [crop === beetroot ? skin : pale, pale, deep], 1.4),
          flower: contrastingColor(bg, [nearestHue(bright, 285), ink], 1.4),
          flowerHeart: contrastingColor(nearestHue(bright, 285), [nearestHue(bright, 46), pale, deep], 1.4),
          soil: lerpColor(soils[0], deep, 0.45),
          bg,
          gapWidth: Math.max(0.055, 0.9 / (TENTH * unit)),
          thin: 0.8 / (TENTH * unit),
        };
      };
      for (const { x, crop, size, random, picks } of plots) {
        if (!seen(x, base + 0.05, 0.6)) continue;
        const tall = 3.05 * leafHeight * (0.92 + picks[4] * 0.14);
        ctx.save();
        ctx.translate(x, ground(x));
        ctx.scale(TENTH * Math.min(1.12, size), TENTH);
        crop.leaves(ctx, lookOf(crop, picks), tall, random);
        ctx.restore();
      }
      // A low rim of soil and grass covers the feet of the leaves
      ctx.fillStyle = soils[0];
      ctx.beginPath();
      for (const { x, crop, size } of plots) {
        const w = crop.half * size * TENTH * 0.95;
        if (!seen(x, base, w * 2)) continue;
        ctx.moveTo(x - w * 1.4, ground(x - w * 1.4) + 0.004);
        ctx.quadraticCurveTo(x, ground(x) - 0.022, x + w * 1.4, ground(x + w * 1.4) + 0.004);
        ctx.lineTo(x + w * 1.4, ground(x) + 0.02);
        ctx.lineTo(x - w * 1.4, ground(x) + 0.02);
        ctx.closePath();
      }
      ctx.fill();
      for (const { x, crop, size, random, picks } of plots) {
        if (!seen(x, base + 0.24, 0.3)) continue;
        ctx.save();
        ctx.translate(x, ground(x));
        ctx.scale(TENTH * size, TENTH * size);
        ctx.rotate((picks[5] - 0.5) * 0.08);
        crop.root(ctx, lookOf(crop, picks), random);
        ctx.restore();
      }

      // ── Worms next to the roots and snails on the ground
      plots.forEach(({ x, crop, size, picks }) => {
        const [chance, dx, dy, turn] = [picks[6], picks[7], picks[8], picks[9]];
        if (!seen(x, base + 0.3, 0.4)) return;
        if (chance < soilLife * 0.62 && !crop.long) {
          const reach = 0.075;
          const deepEnough = (crop === potato ? 0.3 : 0.33) * size + 0.02 + dy * 0.05;
          ctx.save();
          ctx.translate(x + (dx - 0.5) * 0.12, base + Math.min(0.45, deepEnough));
          ctx.rotate((turn - 0.5) * 0.7);
          ctx.scale(dx < 0.5 ? reach : -reach, reach);
          const color = contrastingColor(soils[1], [lerpColor(pink, pale, 0.25), pale], 1.8);
          drawWorm(ctx, color, lerpColor(color, contrastingColor(color, [deep, pale], 1.8), 0.4), soils[1], Math.max(0.05, 0.9 / (reach * unit)), picks[4] * TAU);
          ctx.restore();
        }
        if (chance > 1 - soilLife * 0.2) {
          const edge = x + (crop.half * size * TENTH + 0.01);
          const s = 0.04;
          ctx.save();
          ctx.translate(edge, ground(edge) + 0.002);
          ctx.scale(turn < 0.5 ? s : -s, s);
          const shell = contrastingColor(bg, [nearestHue(bright, dx * 360), ink], 1.4);
          drawSnail(ctx, lerpColor(contrastingColor(bg, [nearestHue(bright, 40), ink], 1.4), bg, 0.25), shell, contrastingColor(shell, [bg, ink], 1.5), bg, Math.max(0.05, 0.9 / (s * unit)));
          ctx.restore();
        }
      });
    }
    ctx.restore();
  },
};
