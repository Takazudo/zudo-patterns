import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  forkPlaces,
  nearestHue,
  tossLayout,
  withoutColor,
  type Point,
  type Rand,
  type TossItem,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'flowerSize', label: 'Flower Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bees', label: 'Bees', min: 0.35, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'loops', label: 'Loops (straight to curly)', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Radius of a large flower and length of a bee, as shares of the canvas's short side. */
const FLOWER = 0.27;
const BEE = 0.2;

type Ctx = CanvasRenderingContext2D;
type Kind = 'sunflower' | 'foxglove' | 'clover' | 'coneflower' | 'cosmos' | 'poppy';
const KINDS: readonly Kind[] = ['sunflower', 'foxglove', 'clover', 'coneflower', 'cosmos', 'poppy'];

interface Paint {
  petal: string;
  /** Second row of petals */
  under: string;
  vein: string;
  heart: string;
  seed: string;
  leaf: string;
  leafVein: string;
  gap: string;
  /** Outline of the flower's heart */
  rim: string;
  gapWidth: number;
}

function cut(ctx: Ctx, fill: string, gap: string, width: number) {
  ctx.lineJoin = 'round';
  ctx.strokeStyle = gap;
  ctx.lineWidth = width;
  ctx.stroke();
  ctx.fillStyle = fill;
  ctx.fill();
}

/** Petal along +x, from `from` to `to`. `point` 1 gives a sharp tip, 0 a round one. */
function tracePetal(ctx: Ctx, from: number, to: number, half: number, point: number) {
  const length = to - from;
  ctx.beginPath();
  ctx.moveTo(from, -half * 0.3);
  ctx.bezierCurveTo(from + length * 0.3, -half * 1.25, from + length * (0.95 - 0.25 * point), -half * (1.15 - 0.35 * point), to, 0);
  ctx.bezierCurveTo(from + length * (0.95 - 0.25 * point), half * (1.15 - 0.35 * point), from + length * 0.3, half * 1.25, from, half * 0.3);
  ctx.closePath();
}

function ring(ctx: Ctx, count: number, turn: number, draw: (i: number) => void) {
  for (let i = 0; i < count; i++) {
    ctx.save();
    ctx.rotate(turn + (i / count) * TAU);
    draw(i);
    ctx.restore();
  }
}

// ── Flowers. Each fits a circle of radius 1. ────────────────────────────────

const FLOWERS: Record<Kind, (ctx: Ctx, p: Paint, random: Rand) => void> = {
  sunflower(ctx, p, random) {
    const turn = random() * TAU;
    ring(ctx, 17, turn, () => {
      tracePetal(ctx, 0.35, 1.0, 0.13, 1);
      cut(ctx, p.under, p.gap, p.gapWidth);
    });
    ring(ctx, 17, turn + TAU / 34, () => {
      tracePetal(ctx, 0.35, 0.92, 0.125, 1);
      cut(ctx, p.petal, p.gap, p.gapWidth);
      ctx.strokeStyle = p.vein;
      ctx.lineWidth = 0.018;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(0.52, 0);
      ctx.lineTo(0.76, 0);
      ctx.stroke();
    });
    ctx.beginPath();
    ctx.arc(0, 0, 0.47, 0, TAU);
    cut(ctx, p.heart, p.gap, p.gapWidth);
    // Seeds in a spiral, larger towards the rim
    ctx.fillStyle = p.seed;
    ctx.beginPath();
    for (let i = 4; i < 118; i++) {
      const d = 0.041 * Math.sqrt(i);
      const a = i * 2.39996;
      const r = 0.0105 + d * 0.022;
      ctx.moveTo(Math.cos(a) * d + r, Math.sin(a) * d);
      ctx.arc(Math.cos(a) * d, Math.sin(a) * d, r, 0, TAU);
    }
    ctx.fill();
  },

  cosmos(ctx, p, random) {
    const turn = random() * TAU;
    ring(ctx, 8, turn, (i) => {
      ctx.beginPath();
      ctx.moveTo(0.08, -0.04);
      ctx.bezierCurveTo(0.3, -0.3, 0.7, -0.42, 0.92, -0.3);
      ctx.quadraticCurveTo(0.9, -0.2, 1.0, -0.13);
      ctx.quadraticCurveTo(0.93, -0.05, 1.0, 0.03);
      ctx.quadraticCurveTo(0.92, 0.1, 0.96, 0.18);
      ctx.quadraticCurveTo(0.88, 0.22, 0.9, 0.31);
      ctx.bezierCurveTo(0.7, 0.42, 0.3, 0.3, 0.08, 0.04);
      ctx.closePath();
      cut(ctx, i % 2 ? p.under : p.petal, p.gap, p.gapWidth);
      ctx.strokeStyle = p.vein;
      ctx.lineWidth = 0.02;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (const [bend, to] of [[-0.17, 0.72], [0, 0.82], [0.17, 0.72]]) {
        ctx.moveTo(0.28, bend * 0.4);
        ctx.quadraticCurveTo(0.5, bend * 0.9, to, bend * 1.15);
      }
      ctx.stroke();
    });
    ctx.beginPath();
    ctx.arc(0, 0, 0.2, 0, TAU);
    cut(ctx, p.heart, p.gap, p.gapWidth);
    ctx.fillStyle = p.seed;
    ctx.beginPath();
    for (let i = 0; i < 19; i++) {
      const d = 0.036 * Math.sqrt(i);
      const a = i * 2.39996;
      ctx.moveTo(Math.cos(a) * d + 0.017, Math.sin(a) * d);
      ctx.arc(Math.cos(a) * d, Math.sin(a) * d, 0.017, 0, TAU);
    }
    ctx.fill();
  },

  poppy(ctx, p, random) {
    const turn = random() * TAU;
    ring(ctx, 5, turn, (i) => {
      const edge = [random(), random(), random(), random()];
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(0.1, -0.45, 0.35, -0.74, 0.62, -0.66);
      ctx.quadraticCurveTo(0.78 + edge[0] * 0.08, -0.6, 0.82, -0.42);
      ctx.quadraticCurveTo(0.98 + edge[1] * 0.06, -0.36, 0.95, -0.14);
      ctx.quadraticCurveTo(1.05 + edge[2] * 0.04, 0.02, 0.95, 0.18);
      ctx.quadraticCurveTo(0.98 + edge[3] * 0.06, 0.38, 0.8, 0.44);
      ctx.quadraticCurveTo(0.76, 0.64, 0.58, 0.66);
      ctx.bezierCurveTo(0.35, 0.7, 0.1, 0.45, 0, 0);
      ctx.closePath();
      cut(ctx, i % 2 ? p.under : p.petal, p.gap, p.gapWidth);
      ctx.strokeStyle = p.vein;
      ctx.lineWidth = 0.018;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (const y of [-0.34, -0.12, 0.12, 0.34]) {
        ctx.moveTo(0.42, y * 0.62);
        ctx.quadraticCurveTo(0.62, y * 0.9, 0.78, y * 1.05);
      }
      ctx.stroke();
      // Dark blotch at the foot of the petal
      ctx.beginPath();
      ctx.moveTo(0.05, -0.05);
      ctx.bezierCurveTo(0.2, -0.24, 0.4, -0.2, 0.42, 0);
      ctx.bezierCurveTo(0.4, 0.2, 0.2, 0.24, 0.05, 0.05);
      ctx.fillStyle = p.heart;
      ctx.fill();
    });
    ctx.strokeStyle = p.seed;
    ctx.lineWidth = 0.016;
    ctx.fillStyle = p.seed;
    ctx.beginPath();
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * TAU;
      const d = 0.25 + (i % 2) * 0.06;
      ctx.moveTo(Math.cos(a) * 0.12, Math.sin(a) * 0.12);
      ctx.lineTo(Math.cos(a) * d, Math.sin(a) * d);
    }
    ctx.stroke();
    ctx.beginPath();
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * TAU;
      const d = 0.25 + (i % 2) * 0.06;
      ctx.moveTo(Math.cos(a) * d + 0.024, Math.sin(a) * d);
      ctx.arc(Math.cos(a) * d, Math.sin(a) * d, 0.024, 0, TAU);
    }
    ctx.fill();
    ctx.beginPath();
    ctx.arc(0, 0, 0.13, 0, TAU);
    cut(ctx, p.leaf, p.gap, p.gapWidth * 0.7);
    ctx.strokeStyle = p.leafVein;
    ctx.lineWidth = 0.02;
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos((i / 6) * TAU) * 0.1, Math.sin((i / 6) * TAU) * 0.1);
    }
    ctx.stroke();
  },

  clover(ctx, p) {
    // Three leaves behind a ball of narrow florets
    for (const [x, y, turn] of [[-0.56, 0.52, 2.5], [0.56, 0.52, 0.64]]) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      for (const lobe of [-1.05, 0, 1.05]) {
        ctx.save();
        ctx.rotate(lobe);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.bezierCurveTo(0.12, -0.3, 0.42, -0.3, 0.46, -0.06);
        ctx.lineTo(0.43, 0);
        ctx.lineTo(0.46, 0.06);
        ctx.bezierCurveTo(0.42, 0.3, 0.12, 0.3, 0, 0);
        ctx.closePath();
        cut(ctx, p.leaf, p.gap, p.gapWidth);
        ctx.strokeStyle = p.leafVein;
        ctx.lineWidth = 0.035;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(0.2, -0.14);
        ctx.lineTo(0.31, 0);
        ctx.lineTo(0.2, 0.14);
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();
    }
    const rows = [[0.8, 15, 0.13], [0.68, 13, 0.125], [0.54, 11, 0.115], [0.4, 8, 0.105], [0.25, 5, 0.1]];
    rows.forEach(([radius, count, half], row) => {
      for (let i = 0; i < count; i++) {
        const spread = 1.12 - row * 0.05;
        const a = -Math.PI / 2 + ((i + 0.5) / count - 0.5) * TAU * 0.5 * spread * 1.36;
        // Outer florets first, middle ones over them
        const order = i % 2 ? i : count - 1 - i;
        const at = -Math.PI / 2 + ((order + 0.5) / count - 0.5) * TAU * 0.68 * spread;
        ctx.save();
        ctx.translate(0, 0.1);
        ctx.rotate(row % 2 ? at : a);
        tracePetal(ctx, radius * 0.25, radius * 1.06, half * 0.92, 0.2);
        cut(ctx, row % 2 ? p.petal : p.under, p.gap, p.gapWidth * 0.8);
        ctx.restore();
      }
    });
    // Drooping florets below
    for (let i = 0; i < 7; i++) {
      ctx.save();
      ctx.translate(0, 0.12);
      ctx.rotate(Math.PI / 2 + (i / 6 - 0.5) * 2.1);
      tracePetal(ctx, 0.02, 0.46, 0.09, 0.2);
      cut(ctx, i % 2 ? p.petal : p.under, p.gap, p.gapWidth * 0.8);
      ctx.restore();
    }
    ctx.beginPath();
    ctx.arc(0, 0.14, 0.12, 0, TAU);
    ctx.fillStyle = p.vein;
    ctx.fill();
  },

  coneflower(ctx, p) {
    // Seen from the side: petals hang below a spiky dome
    const count = 11;
    for (const layer of [0, 1]) {
      for (let k = 0; k < count - layer; k++) {
        const i = k % 2 ? count - layer - 1 - (k >> 1) : k >> 1;
        const t = (i + 0.5) / (count - layer) - 0.5;
        ctx.save();
        ctx.translate(t * 0.72, 0.02);
        ctx.rotate(Math.PI / 2 - t * 2.35);
        const length = 0.86 - Math.abs(t) * 0.18;
        ctx.beginPath();
        ctx.moveTo(0, -0.07);
        ctx.bezierCurveTo(length * 0.4, -0.16, length * 0.86, -0.13, length * 0.98, -0.06);
        ctx.lineTo(length * 0.93, 0);
        ctx.lineTo(length * 0.98, 0.06);
        ctx.bezierCurveTo(length * 0.86, 0.13, length * 0.4, 0.16, 0, 0.07);
        ctx.closePath();
        cut(ctx, layer ? p.petal : p.under, p.gap, p.gapWidth);
        ctx.strokeStyle = p.vein;
        ctx.lineWidth = 0.018;
        ctx.beginPath();
        for (const y of [-0.045, 0.045]) {
          ctx.moveTo(length * 0.25, y);
          ctx.lineTo(length * 0.76, y * 1.2);
        }
        ctx.stroke();
        ctx.restore();
      }
    }
    const dome = () => {
      ctx.beginPath();
      ctx.moveTo(-0.52, 0.08);
      ctx.bezierCurveTo(-0.5, -0.42, -0.24, -0.62, 0, -0.62);
      ctx.bezierCurveTo(0.24, -0.62, 0.5, -0.42, 0.52, 0.08);
      ctx.quadraticCurveTo(0, 0.3, -0.52, 0.08);
      ctx.closePath();
    };
    // Spikes past the outline
    ctx.strokeStyle = contrastingColor(p.gap, [p.heart, p.seed], 1.3);
    ctx.lineWidth = 0.05;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 0; i <= 14; i++) {
      const a = -Math.PI + (i / 14) * Math.PI;
      ctx.moveTo(Math.cos(a) * 0.42, 0.02 + Math.sin(a) * 0.54);
      ctx.lineTo(Math.cos(a) * 0.56, 0.0 + Math.sin(a) * 0.71);
    }
    ctx.stroke();
    dome();
    cut(ctx, p.heart, p.rim, p.gapWidth * 2);
    ctx.save();
    dome();
    ctx.clip();
    ctx.fillStyle = p.seed;
    ctx.beginPath();
    for (let row = 0; row < 7; row++) {
      const y = -0.52 + row * 0.105;
      for (let i = -5; i <= 5; i++) {
        const x = (i + (row % 2) * 0.5) * 0.108;
        const lift = x * x * 0.55;
        ctx.moveTo(x, y + lift - 0.045);
        ctx.lineTo(x + 0.03, y + lift + 0.03);
        ctx.lineTo(x - 0.03, y + lift + 0.03);
        ctx.closePath();
      }
    }
    ctx.fill();
    ctx.restore();
  },

  foxglove(ctx, p) {
    ctx.strokeStyle = p.leaf;
    ctx.lineCap = 'round';
    ctx.lineWidth = 0.065;
    ctx.beginPath();
    ctx.moveTo(0.02, 1.15);
    ctx.quadraticCurveTo(-0.05, 0.1, 0.04, -0.98);
    ctx.stroke();
    // Buds at the top, bells that grow towards the foot
    for (let i = 0; i < 5; i++) {
      const y = -0.98 + i * 0.085;
      for (const side of i === 0 ? [0] : [-1, 1]) {
        const r = 0.035 + i * 0.011;
        ctx.beginPath();
        ctx.ellipse(0.035 + side * (0.045 + i * 0.012), y, r * 0.8, r * 1.25, side * 0.6, 0, TAU);
        cut(ctx, i < 2 ? p.leaf : p.under, p.gap, p.gapWidth * 0.7);
      }
    }
    const bell = (x: number, y: number, size: number, side: number, tone: string) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(side * -0.8);
      ctx.scale(size, size);
      ctx.beginPath();
      ctx.moveTo(-0.13, 0);
      ctx.quadraticCurveTo(0, -0.12, 0.13, 0);
      ctx.bezierCurveTo(0.25, 0.2, 0.22, 0.52, 0.29, 0.76);
      ctx.quadraticCurveTo(0.21, 0.9, 0.12, 0.85);
      ctx.quadraticCurveTo(0, 1.0, -0.12, 0.85);
      ctx.quadraticCurveTo(-0.21, 0.9, -0.29, 0.76);
      ctx.bezierCurveTo(-0.22, 0.52, -0.25, 0.2, -0.13, 0);
      ctx.closePath();
      cut(ctx, tone, p.gap, p.gapWidth / size);
      // Spotted throat
      ctx.beginPath();
      ctx.ellipse(0, 0.785, 0.2, 0.085, 0, 0, TAU);
      ctx.fillStyle = p.seed;
      ctx.fill();
      ctx.fillStyle = p.heart;
      ctx.beginPath();
      for (const [dx, dy, r] of [[-0.1, 0.77, 0.026], [-0.02, 0.81, 0.03], [0.08, 0.76, 0.026], [0.11, 0.81, 0.018], [0.02, 0.74, 0.018]]) {
        ctx.moveTo(dx + r, dy);
        ctx.arc(dx, dy, r, 0, TAU);
      }
      ctx.fill();
      // Green cap
      ctx.beginPath();
      ctx.moveTo(-0.16, 0.05);
      ctx.quadraticCurveTo(0, -0.2, 0.16, 0.05);
      ctx.quadraticCurveTo(0.08, 0.02, 0, 0.1);
      ctx.quadraticCurveTo(-0.08, 0.02, -0.16, 0.05);
      ctx.fillStyle = p.leaf;
      ctx.fill();
      ctx.restore();
    };
    for (let row = 0; row < 6; row++) {
      const y = -0.56 + row * 0.2 + row * row * 0.012;
      const size = 0.34 + row * 0.052;
      bell(-0.09, y, size, -1, p.under);
      bell(0.13, y + 0.06, size, 1, p.under);
      bell(0.02, y + 0.03, size * 1.02, 0, p.petal);
    }
  },
};

/** Plump bumblebee that flies to the right. The body is 1 long. */
function drawBee(ctx: Ctx, colors: { fur: string; dark: string; tail: string; wing: string; rim: string; eye: string }, tilt: number, thin: number) {
  const { fur, dark, tail, wing, rim, eye } = colors;
  // Fuzzy outline: many small teeth around an egg shape
  const outline = (grow: number, tooth: number) => {
    ctx.beginPath();
    const teeth = 46;
    for (let i = 0; i < teeth * 2; i++) {
      const a = (i / (teeth * 2)) * TAU;
      const r = grow + (i % 2 ? tooth : 0);
      const x = Math.cos(a) * 0.46 * r - 0.03;
      const y = Math.sin(a) * (0.33 - 0.02 * Math.cos(a)) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  };
  // Legs with pollen
  ctx.strokeStyle = dark;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [stroke, w] of [[rim, 0.05 + thin * 2], [dark, 0.045]] as const) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = w;
    ctx.beginPath();
    for (const x of [-0.2, -0.02, 0.15]) {
      ctx.moveTo(x, 0.26);
      ctx.lineTo(x - 0.05, 0.4);
      ctx.lineTo(x - 0.12, 0.45);
    }
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(-0.26, 0.38, 0.065, 0, TAU);
  cut(ctx, fur, rim, thin * 2);
  // Feelers and head
  for (const [stroke, w] of [[rim, 0.035 + thin * 2], [dark, 0.03]] as const) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.moveTo(0.46, -0.1);
    ctx.quadraticCurveTo(0.52, -0.3, 0.66, -0.3);
    ctx.moveTo(0.5, -0.06);
    ctx.quadraticCurveTo(0.6, -0.2, 0.73, -0.17);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.ellipse(0.47, 0.03, 0.18, 0.195, 0, 0, TAU);
  cut(ctx, dark, rim, thin * 2);
  outline(1, 0.07);
  ctx.lineJoin = 'round';
  ctx.strokeStyle = rim;
  ctx.lineWidth = 0.04 + thin * 2;
  ctx.stroke();
  cut(ctx, fur, dark, Math.max(0.045, thin));
  ctx.save();
  outline(1, 0.07);
  ctx.clip();
  // Stripes with ragged edges
  const stripe = (from: number, to: number, color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    const steps = 14;
    for (let i = 0; i <= steps; i++) {
      const y = -0.42 + (i / steps) * 0.84;
      ctx.lineTo(from - y * y * 0.35 + (i % 2 ? 0.022 : -0.012), y);
    }
    for (let i = steps; i >= 0; i--) {
      const y = -0.42 + (i / steps) * 0.84;
      ctx.lineTo(to - y * y * 0.35 + (i % 2 ? 0.022 : -0.012), y);
    }
    ctx.closePath();
    ctx.fill();
  };
  stripe(-0.7, -0.33, tail);
  stripe(-0.33, -0.17, dark);
  stripe(0.0, 0.2, dark);
  ctx.restore();
  ctx.fillStyle = eye;
  ctx.beginPath();
  ctx.ellipse(0.535, -0.02, 0.043, 0.06, 0, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = eye;
  ctx.lineWidth = 0.02;
  ctx.beginPath();
  ctx.arc(0.545, 0.075, 0.055, 0.05 * Math.PI, 0.7 * Math.PI);
  ctx.stroke();
  // See-through wings
  for (const [turn, length] of [[-2.25 + tilt * 0.3, 0.5], [-1.72 + tilt * 0.3, 0.66]]) {
    ctx.save();
    ctx.translate(0.06, -0.24);
    ctx.rotate(turn);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(length * 0.3, -length * 0.42, length * 1.02, -length * 0.42, length, 0.02);
    ctx.bezierCurveTo(length * 0.94, length * 0.32, length * 0.32, length * 0.24, 0, 0);
    ctx.closePath();
    ctx.fillStyle = withAlpha(wing, 0.74);
    ctx.fill();
    ctx.strokeStyle = dark === rim ? wing : dark;
    ctx.lineWidth = Math.max(0.022, thin);
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(length * 0.5, -length * 0.16, length * 0.84, -length * 0.14);
    ctx.moveTo(length * 0.34, -length * 0.07);
    ctx.quadraticCurveTo(length * 0.6, length * 0.06, length * 0.8, length * 0.06);
    ctx.stroke();
    ctx.restore();
  }
}

/** Flight path that ends at `to`, with one or two loops on the way. */
function flightPath(from: Point, to: Point, curl: number, random: Rand): Point[] {
  const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
  const [dx, dy] = [(to.x - from.x) / length, (to.y - from.y) / length];
  const side = random() < 0.5 ? -1 : 1;
  const bow = (0.12 + random() * 0.2) * length * side;
  const [at, size] = [0.36 + random() * 0.2, (0.05 + random() * 0.02) * (0.6 + curl * 1.5)];
  const turns = curl < 0.12 ? 0 : 1;
  const steps = 150;
  // Around `at` the point runs a full circle while the path moves on
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    const spin = Math.max(0, Math.min(1, (t - at + 0.17) / 0.34));
    const angle = spin * TAU * turns;
    const along = t * length + Math.sin(angle) * size * 1.35;
    const across = Math.sin(t * Math.PI) * bow + (1 - Math.cos(angle)) * size * -side + Math.sin(t * TAU * 1.5) * 0.016;
    return { x: from.x + dx * along - dy * across, y: from.y + dy * along + dx * across };
  });
}

// scheme-mode: semantic — bg and gaps, foregrounds for petals, green for leaves, yellow for bees
export const bumblebeeGardenFlights: PatternGenerator = {
  name: 'bumblebee-garden-flights',
  displayName: 'Bumblebee Garden Flights',
  description:
    'Round furry bumblebees fly dotted loops between huge garden flowers: sunflower, foxglove, clover, coneflower, poppy and cosmos on leafy stems. Summer garden, pollinators, spring.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const flowerSize = getParam(options, paramDefs, 'flowerSize');
    const bees = getParam(options, paramDefs, 'bees');
    const loops = getParam(options, paramDefs, 'loops');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    // ── Colours
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= (night ? 2.1 : 1.3));
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const bright = withoutColor(pool, ink);
    const green = nearestHue(bright, 135);
    const yellow = nearestHue(bright, 46);
    const petals = withoutColor(bright, green);
    const dark = night ? bg : ink;
    const pale = night ? ink : bg;

    const unit = Math.min(width, height) / granularity;
    // Stems and flights reach far, so flowers well outside the picture count too.
    const margin = 1.05 * unit;
    const [wide, tall] = [width + margin * 2, height + margin * 2];
    ctx.save();
    ctx.translate(-margin, -margin);
    const items = tossLayout(rand, {
      width: wide,
      height: tall,
      granularity: Math.min(wide, tall) / unit,
      gap: 0.05,
      tiers: [
        { radius: FLOWER * flowerSize, jitter: 0.08 },
        { radius: FLOWER * 0.5 * flowerSize, jitter: 0.12, fill: 0.85 },
        { radius: 0.045, jitter: 0.3, fill: 0.75 },
      ],
    });
    const flowers = items.filter(({ tier }) => tier < 2);

    const planned = flowers.map((item) => {
      const { rand: random } = item;
      const [kind, tone, second, lean] = Array.from({ length: 4 }, random);
      const name = KINDS[Math.floor(kind * KINDS.length)];
      // A foxglove is tall and narrow, so it gets a larger share of its circle.
      const petal = name === 'sunflower' ? (second < 0.75 ? yellow : petals[Math.floor(tone * petals.length)]) : petals[Math.floor(tone * petals.length)];
      return { item, name, petal, second, lean: (lean - 0.5) * 0.5 };
    });

    // ── Stems and leaves behind the flowers
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const drawLeaf = (x: number, y: number, turn: number, length: number, color: string, fat: number) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(length * 0.25, -length * fat * 1.3, length * 0.72, -length * fat, length, 0);
      ctx.bezierCurveTo(length * 0.72, length * fat, length * 0.25, length * fat * 1.3, 0, 0);
      cut(ctx, color, bg, Math.max(1.5, length * 0.03));
      ctx.strokeStyle = lerpColor(color, contrastingColor(color, [bg, ink], 1.2), 0.55);
      ctx.lineWidth = Math.max(1, length * 0.022);
      ctx.beginPath();
      ctx.moveTo(length * 0.05, 0);
      ctx.lineTo(length * 0.88, 0);
      for (const t of [0.26, 0.44, 0.62]) {
        for (const side of [-1, 1]) {
          ctx.moveTo(length * t, 0);
          ctx.quadraticCurveTo(length * (t + 0.08), side * length * fat * 0.3, length * (t + 0.17), side * length * fat * 0.62);
        }
      }
      ctx.stroke();
      ctx.restore();
    };
    for (const { item, lean } of planned) {
      const { x, y, r, rand: random } = item;
      const [bend, tone, a, b] = Array.from({ length: 4 }, random);
      const color = lerpColor(green, bg, tone < 0.5 ? 0.12 : 0.3);
      const long = r * 1.4 + 0.5 * unit;
      const foot = { x: x + (bend - 0.5) * long * 0.5, y: y + long };
      const half = r * 0.05;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(x - half, y);
      ctx.quadraticCurveTo(x - half - lean * r, y + long * 0.5, foot.x, foot.y);
      ctx.quadraticCurveTo(x + half - lean * r, y + long * 0.5, x + half, y);
      ctx.fill();
      const t = (r * 1.12) / long;
      const near = { x: x - 2 * t * (1 - t) * lean * r + t * t * (foot.x - x), y: y + r * 1.12 };
      drawLeaf(near.x, near.y, -0.25 - a * 0.6, r * (0.95 + b * 0.25), color, 0.24);
      drawLeaf(near.x, near.y + r * 0.2, Math.PI + 0.2 + b * 0.6, r * (0.9 + a * 0.25), lerpColor(color, bg, 0.25), 0.24);
    }

    // ── Small sprigs in the gaps
    for (const { x, y, r, tier, rotation, rand: random } of items) {
      if (tier !== 2) continue;
      const pick = random();
      const color = petals[Math.floor(random() * petals.length)];
      if (pick < 0.55) {
        for (const turn of [-0.7, 0, 0.7]) {
          drawLeaf(x - Math.cos(rotation) * r * 0.7, y - Math.sin(rotation) * r * 0.7, rotation + turn, r * 1.5, lerpColor(green, bg, turn === 0 ? 0.15 : 0.4), 0.24);
        }
      } else {
        // Pollen
        ctx.fillStyle = lerpColor(color, bg, 0.2);
        ctx.beginPath();
        for (const [dx, dy, s] of [[0, 0, 0.26], [0.72, 0.3, 0.17], [-0.5, 0.6, 0.14]]) {
          ctx.moveTo(x + (dx + s) * r, y + dy * r);
          ctx.arc(x + dx * r, y + dy * r, s * r, 0, TAU);
        }
        ctx.fill();
      }
    }

    // ── Flowers
    for (const { item, name, petal, second, lean } of planned) {
      const { x, y, r, rand: random } = item;
      const heart = contrastingColor(petal, [name === 'cosmos' ? yellow : dark, dark, pale], 1.7);
      const paint: Paint = {
        petal,
        under: lerpColor(petal, night ? bg : ink, 0.2),
        vein: lerpColor(petal, contrastingColor(petal, [dark, pale], 1.8), 0.32),
        heart,
        seed: name === 'foxglove' ? contrastingColor(heart, [lerpColor(petal, pale, 0.8), pale], 1.8) : contrastingColor(heart, [second < 0.5 ? yellow : petal, pale, dark], 1.7),
        leaf: lerpColor(green, bg, 0.08),
        leafVein: lerpColor(green, contrastingColor(green, [pale, dark], 1.5), 0.6),
        gap: bg,
        rim: contrastRatio(heart, bg) < 1.3 ? petal : bg,
        gapWidth: Math.max(0.022, 1.3 / r),
      };
      const size = name === 'foxglove' ? r * 1.2 : name === 'coneflower' || name === 'clover' ? r * 1.08 : r;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(lean);
      ctx.scale(size, size);
      FLOWERS[name](ctx, paint, random);
      ctx.restore();
    }

    // ── Flights: every bee comes from somewhere and ends at its flower
    const dot = Math.max(1.3, 0.0052 * unit);
    const flights: { item: TossItem; path: Point[]; tone: number; tilt: number; size: number }[] = [];
    for (const { item } of planned) {
      const random = place(Math.round(((item.x - wide / 2) / unit) * 1000), Math.round(((item.y - tall / 2) / unit) * 1000));
      const [chance, angle, far, tone, tilt, size] = Array.from({ length: 6 }, random);
      if (chance > (item.tier === 0 ? bees * 0.95 : bees * 0.55)) continue;
      const away = -Math.PI / 2 + (angle < 0.5 ? -1 : 1) * (0.35 + angle * 1.3);
      const edge = (item.r / unit) * 0.62;
      const to = { x: item.x / unit + Math.cos(away) * edge, y: item.y / unit + Math.sin(away) * edge - 0.03 };
      const reach = 0.5 + far * 0.3;
      const from = { x: to.x + Math.cos(away) * reach, y: to.y + Math.sin(away) * reach * 0.7 };
      flights.push({ item, path: flightPath(from, to, loops, random), tone, tilt, size });
    }
    const trail = contrastingColor(bg, [ink], 1.5);
    for (const { path } of flights) {
      // Evenly spaced dots, each on a pale ring so they show on petals too
      const spacing = dot * 3.9;
      const dots: Point[] = [];
      let left = 0;
      for (let i = 1; i < path.length - 14; i++) {
        const [a, b] = [path[i - 1], path[i]];
        const length = Math.hypot(b.x - a.x, b.y - a.y) * unit;
        while (left <= length) {
          const t = length === 0 ? 0 : left / length;
          dots.push({ x: (a.x + (b.x - a.x) * t) * unit, y: (a.y + (b.y - a.y) * t) * unit });
          left += spacing;
        }
        left -= length;
      }
      for (const [color, r] of [[bg, dot * 1.75], [trail, dot]] as const) {
        ctx.fillStyle = color;
        ctx.beginPath();
        for (const { x, y } of dots) {
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, TAU);
        }
        ctx.fill();
      }
    }
    for (const { path, tone, tilt, size } of flights) {
      const end = path[path.length - 1];
      const before = path[path.length - 16];
      const face = end.x >= before.x ? 1 : -1;
      const slope = Math.max(-0.45, Math.min(0.45, Math.atan2(end.y - before.y, Math.abs(end.x - before.x))));
      const length = BEE * (0.88 + size * 0.24) * unit;
      const fur = contrastingColor(dark, [tone < 0.8 ? yellow : nearestHue(bright, 26), pale], 1.8);
      ctx.save();
      ctx.translate(end.x * unit, end.y * unit);
      ctx.scale(face * length, length);
      ctx.rotate(slope);
      drawBee(ctx, { fur, dark, tail: contrastingColor(dark, [pale], 1.8), wing: lerpColor(pale, nearestHue(bright, 200), 0.18), rim: bg, eye: contrastingColor(dark, [pale], 1.5) }, tilt - 0.5, Math.max(0.022, 1.3 / length));
      ctx.restore();
    }
    ctx.restore();
  },
};
