import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  getStaticParamKeys,
  hexToRgb,
  randomizeDefaults,
  rgbToHsl,
  shuffleArray,
} from '@takazudo/zudo-patterns-sdk';
import { blobPoints, contrastingColor, forkRand, tossLayout, traceClosedPath, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pieceSize', label: 'Piece Size', min: 0.6, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'varietyMix', label: 'Variety', min: 0, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'detail', label: 'Inner Detail', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Kind = 'pepper' | 'onion' | 'okra' | 'lotus' | 'radish' | 'cabbage';

interface Cut {
  /** Rind and walls. */
  skin: string;
  /** Hollows and pale flesh. */
  pale: string;
  /** Seeds and small accents that sit on `pale`. */
  seed: string;
  leaf: string;
  detail: number;
  rand: Rand;
}

const polar = (angle: number, r: number): [number, number] => [Math.cos(angle) * r, Math.sin(angle) * r];

function seedDrop(ctx: Ctx, x: number, y: number, angle: number, size: number): void {
  const c = Math.cos(angle) * size;
  const s = Math.sin(angle) * size;
  ctx.moveTo(x + c * 1.3, y + s * 1.3);
  ctx.bezierCurveTo(x + c * 0.4 - s * 0.8, y + s * 0.4 + c * 0.8, x - c - s * 0.8, y - s + c * 0.8, x - c, y - s);
  ctx.bezierCurveTo(x - c + s * 0.8, y - s - c * 0.8, x + c * 0.4 + s * 0.8, y + s * 0.4 - c * 0.8, x + c * 1.3, y + s * 1.3);
}

/** Bell pepper cut across: thick lobed wall, ribs that reach the core, seeds on the core. */
function drawPepper(ctx: Ctx, cut: Cut): void {
  const random = forkRand(cut.rand);
  const lobes = random() < 0.5 ? 3 : 4;
  const sizes = Array.from({ length: lobes }, () => 0.9 + random() * 0.14);
  const start = random() * TAU;
  const step = TAU / lobes;
  const lobe = (i: number) => start + i * step;
  ctx.fillStyle = cut.skin;
  ctx.beginPath();
  ctx.moveTo(...polar(lobe(0) - step / 2, 0.78));
  for (let i = 0; i < lobes; i++) {
    const r = sizes[i];
    ctx.bezierCurveTo(
      ...polar(lobe(i) - step * 0.42, r * 1.12),
      ...polar(lobe(i) - step * 0.2, r * 1.08),
      ...polar(lobe(i), r * 1.03),
    );
    ctx.bezierCurveTo(
      ...polar(lobe(i) + step * 0.2, r * 1.08),
      ...polar(lobe(i) + step * 0.42, r * 1.12),
      ...polar(lobe(i) + step / 2, 0.78),
    );
  }
  ctx.fill();

  ctx.fillStyle = cut.pale;
  for (let i = 0; i < lobes; i++) {
    const r = sizes[i] * 0.86;
    const open = step * 0.4;
    ctx.beginPath();
    ctx.moveTo(...polar(lobe(i) - open * 0.62, 0.32));
    ctx.bezierCurveTo(...polar(lobe(i) - open * 1.02, 0.6), ...polar(lobe(i) - open * 1.0, r * 1.0), ...polar(lobe(i), r));
    ctx.bezierCurveTo(...polar(lobe(i) + open * 1.0, r * 1.0), ...polar(lobe(i) + open * 1.02, 0.6), ...polar(lobe(i) + open * 0.62, 0.32));
    ctx.quadraticCurveTo(...polar(lobe(i), 0.22), ...polar(lobe(i) - open * 0.62, 0.32));
    ctx.fill();
  }

  const seeds = 1 + Math.round(cut.detail * 7);
  ctx.fillStyle = cut.seed;
  ctx.beginPath();
  for (let i = 0; i < lobes; i++) {
    for (let j = 0; j < seeds; j++) {
      const angle = lobe(i) + ((j + 0.5) / seeds - 0.5) * step * 0.62;
      const [x, y] = polar(angle, 0.4 + (j % 2) * 0.13);
      seedDrop(ctx, x, y, angle + Math.PI, 0.052);
    }
  }
  ctx.fill();
  // Shine along the wall.
  ctx.strokeStyle = cut.pale;
  ctx.lineCap = 'round';
  ctx.lineWidth = 0.04;
  ctx.beginPath();
  ctx.arc(0, 0, sizes[0] * 0.965, lobe(0) - step * 0.2, lobe(0) + step * 0.12);
  ctx.stroke();
}

/** Onion cut from top to root: layers that all meet at the root plate. */
function drawOnion(ctx: Ctx, cut: Cut): void {
  const random = forkRand(cut.rand);
  const bulb = (scale: number, base: number, wide: number) => {
    const y = (v: number) => base - (base - v) * scale;
    const w = wide * scale;
    ctx.beginPath();
    ctx.moveTo(0, y(-1.12));
    ctx.bezierCurveTo(-w * 0.1, y(-0.78), -w * 0.42, y(-0.66), -w * 0.76, y(-0.36));
    ctx.bezierCurveTo(-w * 1.16, y(0.02), -w * 0.98, y(0.62), -w * 0.3, y(0.78));
    ctx.quadraticCurveTo(0, y(0.84), w * 0.3, y(0.78));
    ctx.bezierCurveTo(w * 0.98, y(0.62), w * 1.16, y(0.02), w * 0.76, y(-0.36));
    ctx.bezierCurveTo(w * 0.42, y(-0.66), w * 0.1, y(-0.78), 0, y(-1.12));
    ctx.closePath();
  };
  // Root hairs and the dry neck.
  ctx.strokeStyle = cut.skin;
  ctx.lineCap = 'round';
  ctx.lineWidth = 0.045;
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const x = -0.17 + i * 0.068;
    ctx.moveTo(x, 0.74);
    ctx.quadraticCurveTo(x * 1.5, 0.88, x * 2 + (random() - 0.5) * 0.12, 0.98 + random() * 0.08);
  }
  ctx.moveTo(-0.03, -0.9);
  ctx.quadraticCurveTo(-0.03, -1.1, -0.12, -1.2);
  ctx.moveTo(0.03, -0.9);
  ctx.quadraticCurveTo(0.03, -1.1, 0.08, -1.18);
  ctx.stroke();

  ctx.fillStyle = cut.skin;
  bulb(1, 0.8, 0.98);
  ctx.fill();
  const layers = 2 + Math.round(cut.detail * 5);
  for (let i = 0; i < layers; i++) {
    const outer = 0.89 - (i / layers) * 0.7;
    const inner = outer - (0.7 / layers) * (0.52 + random() * 0.1);
    ctx.fillStyle = cut.pale;
    bulb(outer, 0.72, 0.98);
    ctx.fill();
    ctx.fillStyle = i === layers - 1 ? cut.leaf : cut.skin;
    bulb(inner, 0.7, 0.98);
    ctx.fill();
  }
  // Root plate.
  ctx.fillStyle = cut.skin;
  ctx.beginPath();
  ctx.moveTo(-0.2, 0.76);
  ctx.quadraticCurveTo(-0.1, 0.56, 0, 0.55);
  ctx.quadraticCurveTo(0.1, 0.56, 0.2, 0.76);
  ctx.closePath();
  ctx.fill();
}

/** Okra slice: a ridged star with five seed chambers. */
function drawOkra(ctx: Ctx, cut: Cut): void {
  const random = forkRand(cut.rand);
  const sides = 5;
  const start = random() * TAU;
  const step = TAU / sides;
  ctx.fillStyle = cut.skin;
  ctx.beginPath();
  for (let i = 0; i < sides; i++) {
    const angle = start + i * step;
    if (i === 0) ctx.moveTo(...polar(angle - 0.12, 1));
    ctx.quadraticCurveTo(...polar(angle, 1.08), ...polar(angle + 0.12, 1));
    ctx.quadraticCurveTo(...polar(angle + step / 2, 0.7), ...polar(angle + step - 0.12, 1));
  }
  ctx.fill();
  for (let i = 0; i < sides; i++) {
    const angle = start + i * step;
    ctx.fillStyle = cut.pale;
    ctx.beginPath();
    ctx.moveTo(...polar(angle, 0.16));
    ctx.bezierCurveTo(...polar(angle - 0.62, 0.42), ...polar(angle - 0.42, 0.78), ...polar(angle, 0.8));
    ctx.bezierCurveTo(...polar(angle + 0.42, 0.78), ...polar(angle + 0.62, 0.42), ...polar(angle, 0.16));
    ctx.fill();
    ctx.fillStyle = cut.seed;
    ctx.beginPath();
    ctx.arc(...polar(angle, 0.55), 0.115 + cut.detail * 0.03, 0, TAU);
    ctx.fill();
  }
}

/** Lotus root slice: a ring of rounded holes around a few small ones. */
function drawLotus(ctx: Ctx, cut: Cut): void {
  const random = forkRand(cut.rand);
  const holes = 7 + Math.floor(random() * 3);
  const start = random() * TAU;
  ctx.fillStyle = cut.skin;
  ctx.beginPath();
  traceClosedPath(ctx, blobPoints(cut.rand, { x: 0, y: 0, rx: 1, points: 10, irregularity: 0.05 }));
  ctx.fill();
  ctx.strokeStyle = cut.pale;
  ctx.lineWidth = 0.028;
  ctx.beginPath();
  traceClosedPath(ctx, blobPoints(cut.rand, { x: 0, y: 0, rx: 0.92, points: 10, irregularity: 0.03 }));
  ctx.stroke();
  ctx.fillStyle = cut.pale;
  for (let i = 0; i < holes; i++) {
    const angle = start + ((i + (random() - 0.5) * 0.18) / holes) * TAU;
    const size = (1.45 / holes) * (0.82 + random() * 0.36);
    const middle = 0.6 + (random() - 0.5) * 0.05;
    ctx.save();
    ctx.rotate(angle);
    ctx.translate(middle, 0);
    ctx.beginPath();
    ctx.moveTo(-0.23, 0);
    ctx.bezierCurveTo(-0.16, -size * 0.75, 0.2, -size * 1.35, 0.22, 0);
    ctx.bezierCurveTo(0.2, size * 1.35, -0.16, size * 0.75, -0.23, 0);
    ctx.fill();
    ctx.restore();
  }
  ctx.beginPath();
  for (let i = 0; i < 3; i++) {
    const [x, y] = polar(start + (i / 3) * TAU, 0.15);
    ctx.moveTo(x + 0.055, y);
    ctx.arc(x, y, 0.045 + random() * 0.03, 0, TAU);
  }
  ctx.fill();
  // Fine threads between the holes.
  ctx.lineWidth = 0.022;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let i = 0; i < holes; i++) {
    if (i / holes > cut.detail) continue;
    const angle = start + ((i + 0.5) / holes) * TAU;
    ctx.moveTo(...polar(angle, 0.76));
    ctx.lineTo(...polar(angle, 0.84));
    ctx.moveTo(...polar(angle, 0.3));
    ctx.lineTo(...polar(angle, 0.38));
  }
  ctx.stroke();
}

/** Radish cut lengthwise, with its tail and a tuft of leaves. */
function drawRadish(ctx: Ctx, cut: Cut): void {
  const random = forkRand(cut.rand);
  // Leaves.
  for (const [lean, length] of [[-0.5, 0.62], [0.48, 0.66], [0, 0.78]]) {
    ctx.save();
    ctx.translate(0, -0.36);
    ctx.rotate(lean + (random() - 0.5) * 0.14);
    ctx.fillStyle = cut.leaf;
    ctx.strokeStyle = cut.pale;
    ctx.lineWidth = 0.05;
    ctx.beginPath();
    ctx.moveTo(-0.035, 0);
    ctx.lineTo(-0.03, -length * 0.32);
    ctx.bezierCurveTo(-0.22, -length * 0.42, -0.12, -length * 0.62, -0.2, -length * 0.72);
    ctx.bezierCurveTo(-0.24, -length * 1.0, -0.08, -length * 1.1, 0, -length * 1.12);
    ctx.bezierCurveTo(0.08, -length * 1.1, 0.24, -length * 1.0, 0.2, -length * 0.72);
    ctx.bezierCurveTo(0.12, -length * 0.62, 0.22, -length * 0.42, 0.03, -length * 0.32);
    ctx.lineTo(0.035, 0);
    ctx.closePath();
    ctx.stroke();
    ctx.fill();
    ctx.lineWidth = 0.03;
    ctx.beginPath();
    ctx.moveTo(0, -length * 0.36);
    ctx.lineTo(0, -length * 0.92);
    ctx.stroke();
    ctx.restore();
  }
  const root = (inset: number) => {
    const w = 0.66 - inset;
    ctx.beginPath();
    ctx.moveTo(0, -0.42 + inset);
    ctx.bezierCurveTo(-w * 0.8, -0.44 + inset, -w * 1.08, -0.05, -w * 0.92, 0.24);
    ctx.bezierCurveTo(-w * 0.72, 0.62 - inset * 0.6, -0.16, 0.7 - inset, -0.05, 0.86 - inset * 2.2);
    ctx.lineTo(0, inset > 0 ? 0.92 - inset * 2.2 : 1.16);
    ctx.lineTo(0.05, 0.86 - inset * 2.2);
    ctx.bezierCurveTo(0.16, 0.7 - inset, w * 0.72, 0.62 - inset * 0.6, w * 0.92, 0.24);
    ctx.bezierCurveTo(w * 1.08, -0.05, w * 0.8, -0.44 + inset, 0, -0.42 + inset);
    ctx.closePath();
  };
  ctx.fillStyle = cut.pale;
  ctx.strokeStyle = cut.pale;
  ctx.lineWidth = 0.09;
  root(0);
  ctx.stroke();
  ctx.fillStyle = cut.skin;
  ctx.fill();
  ctx.fillStyle = cut.pale;
  root(0.085);
  ctx.fill();
  // Fibres that run from the crown to the tail.
  ctx.strokeStyle = cut.skin;
  ctx.lineCap = 'round';
  ctx.lineWidth = 0.032;
  const fibres = 1 + Math.round(cut.detail * 5);
  ctx.beginPath();
  for (let i = 0; i < fibres; i++) {
    const out = ((i + 0.5) / fibres) * 2 - 1;
    const top = -0.14 + Math.abs(out) * 0.12 + random() * 0.06;
    ctx.moveTo(out * 0.3, top);
    ctx.bezierCurveTo(out * 0.5, top + 0.22, out * 0.3, 0.34, out * 0.1, 0.48 + random() * 0.05);
  }
  ctx.stroke();
}

/** Cabbage cut in half: a branching white core and leaves folded tightly around it. */
function drawCabbage(ctx: Ctx, cut: Cut): void {
  const random = forkRand(cut.rand);
  ctx.fillStyle = cut.skin;
  ctx.beginPath();
  traceClosedPath(ctx, [
    { x: 0, y: -0.94 }, { x: 0.52, y: -0.84 }, { x: 0.92, y: -0.44 }, { x: 1.02, y: 0.08 }, { x: 0.82, y: 0.56 },
    { x: 0.32, y: 0.84 }, { x: 0, y: 0.88 }, { x: -0.32, y: 0.84 }, { x: -0.82, y: 0.56 }, { x: -1.02, y: 0.08 },
    { x: -0.92, y: -0.44 }, { x: -0.52, y: -0.84 },
  ]);
  ctx.fill();
  ctx.strokeStyle = cut.pale;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // Leaf layers. Each rises from the core, folds over the top and crinkles on the way.
  const layers = 3 + Math.round(cut.detail * 5);
  for (const side of [-1, 1]) {
    for (let i = 0; i < layers; i++) {
      const t = (i + 0.9) / (layers + 0.1);
      const rx = 0.86 * t;
      const ry = 0.8 * t;
      const phase = random() * TAU;
      const crinkle = (0.012 + 0.036 * t) * (0.6 + random() * 0.6);
      const fold = 1.25 + random() * 0.45;
      ctx.lineWidth = 0.034 + 0.022 * t;
      ctx.beginPath();
      const steps = 34;
      for (let s = 0; s <= steps; s++) {
        const angle = 1.12 - (s / steps) * (1.12 + fold);
        const wave = crinkle * Math.sin(phase + s * (0.62 + 0.1 * (1 - t))) * Math.min(1, s / 6);
        const x = side * (Math.cos(angle) * (rx + wave) + 0.03);
        const y = Math.sin(angle) * (ry + wave) * (angle > 0 ? 0.92 : 1) + 0.04;
        if (s === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  }
  // Core and leaf ribs.
  ctx.fillStyle = cut.pale;
  ctx.beginPath();
  ctx.moveTo(-0.15, 0.74);
  ctx.bezierCurveTo(-0.16, 0.46, -0.1, 0.2, 0, -0.14);
  ctx.bezierCurveTo(0.1, 0.2, 0.16, 0.46, 0.15, 0.74);
  ctx.quadraticCurveTo(0, 0.8, -0.15, 0.74);
  ctx.closePath();
  ctx.fill();
  ctx.lineWidth = 0.06;
  ctx.beginPath();
  for (const [y, x2, y2] of [[0.62, 0.62, 0.42], [0.42, 0.48, 0.14], [0.22, 0.3, -0.1]]) {
    for (const side of [-1, 1]) {
      ctx.moveTo(0, y + 0.08);
      ctx.quadraticCurveTo(side * x2 * 0.6, y + 0.02, side * x2, y2);
    }
  }
  ctx.stroke();
}

/** The palette colour closest to leaf green, so greenery reads as greenery where the palette allows it. */
function greenest(colors: readonly string[]): string {
  const distance = (color: string) => {
    const { h, s } = rgbToHsl(...hexToRgb(color));
    return Math.abs(h - 125) + (s < 15 ? 180 : 0);
  };
  return colors.reduce((best, color) => (distance(color) < distance(best) ? color : best));
}

const DRAW: Record<Kind, (ctx: Ctx, cut: Cut) => void> = {
  pepper: drawPepper,
  onion: drawOnion,
  okra: drawOkra,
  lotus: drawLotus,
  radish: drawRadish,
  cabbage: drawCabbage,
};

// scheme-mode: semantic — bg + all fgColors from palette
export const vegetableCrosscuts: PatternGenerator = {
  name: 'vegetable-crosscuts',
  displayName: 'Vegetable Crosscuts',
  description:
    'Halved and sliced vegetables with their true inner structure: bell pepper, onion, okra stars, lotus root, radish and cabbage. Kitchen garden, block print, cooking.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const pieceSize = getParam(options, paramDefs, 'pieceSize');
    const varietyMix = getParam(options, paramDefs, 'varietyMix');
    const detail = getParam(options, paramDefs, 'detail');
    const granularity = getParam(options, paramDefs, 'granularity');

    const scene = forkRand(rand);
    const kinds = shuffleArray<Kind>(['pepper', 'onion', 'lotus', 'radish', 'cabbage'], scene);
    const range = 1 + varietyMix * (kinds.length - 1);
    const green = greenest(fgColors);

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.014,
      tiers: [
        { radius: 0.178, jitter: 0.14 },
        { radius: 0.112, jitter: 0.14 },
        { radius: 0.052, jitter: 0.2 },
        { radius: 0.013, jitter: 0.35, fill: 0.15 },
      ],
    });
    for (const item of items) {
      const random = item.rand;
      const kindPick = random();
      const colorPick = random();
      const seedPick = Math.floor(random() * fgColors.length);
      const upright = (random() - 0.5) * 1.5;
      const pieceRand = forkRand(random);
      const kind: Kind = item.tier === 2 ? 'okra' : kinds[Math.min(kinds.length - 1, Math.floor(kindPick * range))];
      const natural = kind === 'okra' || kind === 'cabbage';
      const skin = natural && colorPick < 0.6 ? green : fgColors[Math.floor(colorPick * 977) % fgColors.length];
      const size = item.r * pieceSize;

      ctx.save();
      ctx.translate(item.x, item.y);
      if (item.tier === 3) {
        ctx.fillStyle = skin;
        ctx.beginPath();
        seedDrop(ctx, 0, 0, item.rotation, size);
        ctx.fill();
      } else {
        const directional = kind === 'onion' || kind === 'radish' || kind === 'cabbage';
        ctx.rotate(directional ? upright : item.rotation);
        const fit = kind === 'radish' ? 0.96 : kind === 'onion' ? 0.94 : 1;
        ctx.scale(size * fit, size * fit);
        const mixed = [...fgColors.slice(seedPick), ...fgColors.slice(0, seedPick)].filter((color) => color !== skin);
        DRAW[kind](ctx, {
          skin,
          pale: bg,
          seed: contrastingColor(bg, [...mixed, skin], 1.8),
          leaf: kind === 'radish' ? green : contrastingColor(bg, [green, skin], 1.8),
          detail,
          rand: pieceRand,
        });
      }
      ctx.restore();
    }
  },
};
