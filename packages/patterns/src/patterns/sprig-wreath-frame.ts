import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { createRandom, getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkRand, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'quietArea',
    label: 'Quiet Area',
    type: 'select',
    options: [
      { value: 0, label: 'Centre' },
      { value: 1, label: 'Left' },
      { value: 2, label: 'Right' },
      { value: 3, label: 'Top' },
      { value: 4, label: 'Bottom' },
    ],
    defaultValue: 0,
  },
  { key: 'frameDepth', label: 'Frame Depth', type: 'slider', min: 0.6, max: 1.5, step: 0.05, defaultValue: 1 },
  { key: 'sprigMix', label: 'Berries and Buds', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.35 },
  granularityParam({ min: 0.6 }),
];

type Ctx = CanvasRenderingContext2D;
const TAU = Math.PI * 2;

interface Ink {
  leaf: string;
  vein: string;
  berry: string;
  stem: string;
}

/** Point and direction on the sprig's curved stem. The stem runs from (0, 0) to about (1, 0). */
function onStem(t: number, bend: number): { x: number; y: number; angle: number } {
  return { x: t, y: bend * t * t, angle: Math.atan2(2 * bend * t, 1) };
}

function stem(ctx: Ctx, ink: Ink, bend: number, to = 1): void {
  ctx.strokeStyle = ink.stem;
  ctx.lineWidth = 0.022;
  ctx.beginPath();
  ctx.moveTo(-0.06, 0);
  ctx.quadraticCurveTo(to / 2, 0, to, bend * to * to);
  ctx.stroke();
}

/** A pointed leaf growing from the origin along the x axis. */
function leaf(ctx: Ctx, length: number, half: number, fill: string, vein?: string): void {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.bezierCurveTo(length * 0.22, -half * 1.35, length * 0.68, -half * 1.2, length, 0);
  ctx.bezierCurveTo(length * 0.68, half * 1.2, length * 0.22, half * 1.35, 0, 0);
  ctx.fill();
  if (!vein) return;
  ctx.strokeStyle = vein;
  ctx.lineWidth = 0.013;
  ctx.beginPath();
  ctx.moveTo(length * 0.12, 0);
  ctx.lineTo(length * 0.8, 0);
  ctx.stroke();
}

type Sprig = (ctx: Ctx, own: Rand, ink: Ink) => void;

function pairs(ctx: Ctx, bend: number, count: number, from: number, draw: (size: number, side: number) => void): void {
  for (let i = 0; i < count; i++) {
    const t = from + (i / count) * (0.98 - from);
    const at = onStem(t, bend);
    const size = Math.sin(Math.PI * (0.22 + 0.62 * (i / (count - 1))));
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.translate(at.x + (side > 0 ? 0.03 : 0), at.y);
      ctx.rotate(at.angle);
      draw(size, side);
      ctx.restore();
    }
  }
}

const tip = (ctx: Ctx, bend: number, draw: () => void) => {
  const at = onStem(0.98, bend);
  ctx.save();
  ctx.translate(at.x, at.y);
  ctx.rotate(at.angle);
  draw();
  ctx.restore();
};

const broadSprig: Sprig = (ctx, own, ink) => {
  const bend = (own() - 0.5) * 0.5;
  stem(ctx, ink, bend);
  pairs(ctx, bend, 4, 0.16, (size, side) => {
    ctx.rotate(side * 0.85);
    leaf(ctx, 0.36 * size, 0.1 * size, ink.leaf, ink.vein);
  });
  tip(ctx, bend, () => leaf(ctx, 0.28, 0.075, ink.leaf, ink.vein));
};
const willowSprig: Sprig = (ctx, own, ink) => {
  const bend = (own() - 0.5) * 0.7;
  stem(ctx, ink, bend);
  pairs(ctx, bend, 7, 0.1, (size, side) => {
    ctx.rotate(side * 0.6);
    leaf(ctx, 0.31 * size, 0.034, ink.leaf);
  });
  tip(ctx, bend, () => leaf(ctx, 0.24, 0.034, ink.leaf));
};
const coinSprig: Sprig = (ctx, own, ink) => {
  const bend = (own() - 0.5) * 0.6;
  stem(ctx, ink, bend);
  pairs(ctx, bend, 5, 0.12, (size, side) => {
    ctx.fillStyle = ink.leaf;
    ctx.beginPath();
    ctx.ellipse(0.04, side * 0.115 * size, 0.092 * size, 0.108 * size, side * 0.4, 0, TAU);
    ctx.fill();
  });
  tip(ctx, bend, () => {
    ctx.fillStyle = ink.leaf;
    ctx.beginPath();
    ctx.arc(0.05, 0, 0.055, 0, TAU);
    ctx.fill();
  });
};
const berrySprig: Sprig = (ctx, own, ink) => {
  const bend = (own() - 0.5) * 0.5;
  stem(ctx, ink, bend, 0.9);
  for (let i = 0; i < 7; i++) {
    const t = 0.24 + (i / 7) * 0.7;
    const at = onStem(t, bend);
    const side = i % 2 ? 1 : -1;
    const long = 0.19 * (1.15 - t * 0.55);
    const x = at.x + Math.cos(at.angle + side * 0.9) * long;
    const y = at.y + Math.sin(at.angle + side * 0.9) * long;
    ctx.strokeStyle = ink.stem;
    ctx.lineWidth = 0.018;
    ctx.beginPath();
    ctx.moveTo(at.x, at.y);
    ctx.lineTo(x, y);
    ctx.stroke();
    berry(ctx, x, y, 0.062 - t * 0.014, ink);
  }
  const end = onStem(0.93, bend);
  berry(ctx, end.x, end.y, 0.05, ink);
};
function berry(ctx: Ctx, x: number, y: number, r: number, ink: Ink): void {
  ctx.fillStyle = ink.berry;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
  ctx.fillStyle = ink.vein;
  ctx.beginPath();
  ctx.arc(x - r * 0.3, y - r * 0.32, r * 0.22, 0, TAU);
  ctx.fill();
}
const budSprig: Sprig = (ctx, own, ink) => {
  const bend = (own() - 0.5) * 0.5;
  stem(ctx, ink, bend, 0.72);
  for (const side of [-1, 1]) {
    const at = onStem(0.3 + side * 0.06, bend);
    ctx.save();
    ctx.translate(at.x, at.y);
    ctx.rotate(at.angle + side * 0.7);
    leaf(ctx, 0.34, 0.075, ink.leaf, ink.vein);
    ctx.restore();
  }
  const at = onStem(0.78, bend);
  ctx.save();
  ctx.translate(at.x, at.y);
  ctx.rotate(at.angle);
  flower(ctx, 0.2, ink);
  ctx.restore();
};
function flower(ctx: Ctx, r: number, ink: Ink): void {
  ctx.fillStyle = ink.berry;
  ctx.beginPath();
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * TAU;
    ctx.moveTo(Math.cos(a) * r * 0.56 + r * 0.44, Math.sin(a) * r * 0.56);
    ctx.arc(Math.cos(a) * r * 0.56, Math.sin(a) * r * 0.56, r * 0.44, 0, TAU);
  }
  ctx.fill();
  ctx.fillStyle = ink.vein;
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.26, 0, TAU);
  ctx.fill();
}

const LEAFY: Sprig[] = [broadSprig, willowSprig, coinSprig, broadSprig];
const FRUITY: Sprig[] = [berrySprig, budSprig, berrySprig];

// scheme-mode: semantic — each sprig takes shuffled foregrounds, veins and highlights use the background
export const sprigWreathFrame: PatternGenerator = {
  name: 'sprig-wreath-frame',
  displayName: 'Sprig Wreath Frame',
  description:
    'Leafy branches, berries and small flowers gathered along the edges as a botanical border, full in two corners and loose in the others, around an empty centre for a title or invitation',
  paramDefs,
  generate(ctx: Ctx, options: PatternOptions) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = enterVisibleFrame(ctx, options);
    const quietArea = getParam(options, paramDefs, 'quietArea');
    const frameDepth = getParam(options, paramDefs, 'frameDepth');
    const sprigMix = getParam(options, paramDefs, 'sprigMix');
    const granularity = getParam(options, paramDefs, 'granularity');

    const random = forkRand(rand);
    const minSide = Math.min(width, height);
    const falling = random() < 0.5;
    const turnover = random();
    // The frame thins out on the quiet side and fills up on the other one.
    const sideFactor = (side: 'left' | 'right' | 'top' | 'bottom') => {
      const quiet = [undefined, 'left', 'right', 'top', 'bottom'][quietArea];
      const opposite = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' }[side];
      return quiet === side ? 0.45 : quiet === opposite ? 1.3 : 1;
    };
    const depth = minSide * 0.2 * frameDepth;
    const size = depth * Math.min(1.9, 1.4 / Math.pow(granularity, 0.6));
    const rows = Math.max(1, Math.round(Math.pow(granularity, 0.6) * 0.9));

    interface Spot {
      x: number;
      y: number;
      angle: number;
      size: number;
      order: number;
      seed: number;
    }
    const spots: Spot[] = [];
    // Growth starts in two opposite corners and runs both ways along the edges.
    const corners = falling ? [[0, 0], [1, 1]] : [[1, 0], [0, 1]];
    for (const [cx, cy] of corners) {
      for (const along of ['x', 'y'] as const) {
        const length = along === 'x' ? width : height;
        const side = along === 'x' ? (cy ? 'bottom' : 'top') : cx ? 'right' : 'left';
        const factor = sideFactor(side);
        const direction = along === 'x' ? (cx ? Math.PI : 0) : cy ? -Math.PI / 2 : Math.PI / 2;
        // Which way is inwards when walking along this edge.
        const inward = (along === 'x') === (cx === cy) ? 1 : -1;
        for (let row = 0; row < rows; row++) {
          const spacing = size * 0.36;
          const steps = Math.min(400, Math.ceil(length / spacing));
          for (let i = 0; i < steps; i++) {
            const own = createRandom(Math.floor(random() * 4294967296));
            const t = (i + own() * 0.5) / steps;
            const fade = 1 - t * 0.62;
            // Sprigs get smaller and rarer towards the loose corner.
            const keep = own() < 1.12 - t * t * 0.95;
            const sprigSize = size * fade * factor * (0.85 + own() * 0.3);
            const rowDepth = rows === 1 ? 0.1 : ((row + 0.1) / rows) * 0.8;
            const inset = (rowDepth + own() * 0.12) * depth * factor * (1 - t * 0.4);
            const swing = (i % 2 ? 1 : -0.35) * (0.3 + own() * 0.4) * inward;
            const seed = Math.floor(own() * 4294967296);
            if (!keep) continue;
            const run = t * length;
            const x = along === 'x' ? (cx ? width - run : run) : cx ? width - inset : inset;
            const y = along === 'y' ? (cy ? height - run : run) : cy ? height - inset : inset;
            spots.push({ x, y, angle: direction + swing, size: sprigSize, order: t + row * 0.01, seed });
          }
        }
      }
    }
    // Tips first, so the full corners lie on top.
    spots.sort((a, b) => b.order - a.order);

    ctx.lineCap = 'round';
    for (const spot of spots) {
      const own = createRandom(spot.seed);
      const fruity = own() < sprigMix;
      const set = fruity ? FRUITY : LEAFY;
      const sprig = set[Math.floor(own() * set.length)];
      // Leaves share two or three colours, berries use the rest.
      const leaves = Math.max(1, Math.min(3, fgColors.length - 1));
      const color = fgColors[Math.floor(own() * leaves + turnover) % leaves];
      const accents = fgColors.length > 1 ? fgColors.slice(leaves) : fgColors;
      const accent = accents[Math.floor(own() * accents.length)];
      const ink: Ink = { leaf: color, stem: color, vein: bg, berry: contrastingColor(bg, [accent, color], 1.5) };
      ctx.save();
      ctx.translate(spot.x, spot.y);
      ctx.rotate(spot.angle);
      ctx.scale(spot.size, spot.size);
      sprig(ctx, own, ink);
      ctx.restore();
    }

    // A few loose berries drift in at the open corners.
    const strays = Math.max(3, Math.min(24, Math.round(4 * granularity)));
    for (const [cx, cy] of falling ? [[1, 0], [0, 1]] : [[0, 0], [1, 1]]) {
      for (let i = 0; i < strays; i++) {
        const own = createRandom(Math.floor(random() * 4294967296));
        const u = own() * depth * 1.6;
        const v = own() * depth * 0.8;
        const [dx, dy] = own() < 0.5 ? [u, v] : [v, u];
        const r = size * (0.028 + own() * 0.035);
        ctx.fillStyle = fgColors[Math.floor(own() * fgColors.length)];
        ctx.beginPath();
        ctx.arc(cx ? width - dx - r : dx + r, cy ? height - dy - r : dy + r, r, 0, TAU);
        ctx.fill();
      }
    }
    ctx.restore();
  },
};
