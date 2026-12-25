import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  paletteAt,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

type Rgb = [number, number, number];

const TWO_PI = Math.PI * 2;
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'blockScale',
    label: 'Macroblock Scale',
    min: 6,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'vectorDensity',
    label: 'Motion Vector Density',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.45,
  },
  {
    type: 'slider',
    key: 'displacement',
    label: 'Prediction Displacement',
    min: 0,
    max: 1.4,
    step: 0.05,
    defaultValue: 0.7,
  },
  {
    type: 'slider',
    key: 'residueStrength',
    label: 'Edge Residue Strength',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.65,
  },
  granularityParam({ label: 'Block Granularity' }),
];

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function hash01(x: number, y: number, salt: number): number {
  const value = Math.sin(x * 127.183 + y * 311.719 + salt * 83.113) * 43758.5453123;
  return value - Math.floor(value);
}

export interface CodecMotionVector {
  readonly active: boolean;
  readonly unitX: number;
  readonly unitY: number;
  readonly magnitude: number;
}

/**
 * Resolve the one vector owned by a macroblock. The same result is used for
 * prediction displacement, residue placement, and the diagnostic arrow, so a
 * mark can never appear without a causal vector behind it.
 */
export function resolveCodecMotionVector(
  cellX: number,
  cellY: number,
  vectorDensity: number,
  seedSalt: number,
): CodecMotionVector {
  const gate = hash01(cellX, cellY, seedSalt);
  const active = gate < clamp01(vectorDensity);
  const directionClass = Math.floor(hash01(cellX + 17.7, cellY - 9.3, seedSalt) * 16);
  const angle = (directionClass / 16) * TWO_PI;
  return {
    active,
    unitX: Math.cos(angle),
    unitY: Math.sin(angle),
    magnitude: 0.28 + hash01(cellX - 23.1, cellY + 41.9, seedSalt) * 0.72,
  };
}

function sourceSignal(
  x: number,
  y: number,
  width: number,
  height: number,
  seedSalt: number,
): number {
  const minDim = Math.max(1, Math.min(width, height));
  const px = (x - width * 0.5) / minDim;
  const py = (y - height * 0.5) / minDim;
  const primary = Math.sin((px * 1.18 + py * 0.37) * TWO_PI + seedSalt * 0.83);
  const cross = Math.cos((py * 1.04 - px * 0.46) * TWO_PI * 1.37 - seedSalt * 0.41);
  const lens = Math.cos(Math.hypot(px + 0.12, py - 0.08) * TWO_PI * 2.15 + seedSalt * 0.29);
  return clamp01(0.5 + primary * 0.25 + cross * 0.16 + lens * 0.1);
}

function bucketForSignal(signal: number): number {
  return 1 + Math.min(6, Math.floor(clamp01(signal) * 7));
}

/**
 * Codec Motion Vector Blocks — a coherent source field is block-predicted by
 * one seeded motion vector per active macroblock. Palette quantization exposes
 * the predicted blocks, disagreements with the undisplaced source leave edge
 * residues at block boundaries, and every active prediction receives an arrow
 * in precisely the direction that produced its displacement.
 */
// scheme-mode: indexed — source levels, residues, grid, and arrows use fixed slots
export const codecMotionVectorBlocks: PatternGenerator = {
  name: 'codec-motion-vector-blocks',
  schemeMode: 'indexed',
  displayName: 'Codec Motion Vector Blocks',
  description:
    'Macroblock predictions shift one coherent source field along seeded motion vectors, leaving causal edge residues and matching diagnostic arrows at every active block.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const blockScale = getParam(options, paramDefs, 'blockScale');
    const vectorDensity = getParam(options, paramDefs, 'vectorDensity');
    const displacement = getParam(options, paramDefs, 'displacement');
    const residueStrength = getParam(options, paramDefs, 'residueStrength');
    const oversampleScale = getOversampleScale(options);
    const logicalWidth = width / oversampleScale;
    const logicalHeight = height / oversampleScale;
    const offsetX = (width - logicalWidth) * 0.5;
    const offsetY = (height - logicalHeight) * 0.5;
    const granularity = getParam(options, paramDefs, 'granularity') / oversampleScale;
    const minDim = Math.max(1, Math.min(logicalWidth, logicalHeight));
    const pitch = Math.max(2, minDim / Math.max(1, blockScale * granularity));
    const seedSalt = rand() * 41.7 + 0.37;
    const colors = Array.from(
      { length: PALETTE_SIZE },
      (_, index) => hexToRgb(paletteAt(colorScheme, index)) as Rgb,
    );

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    for (let y = 0; y < height; y++) {
      const logicalY = y - offsetY;
      for (let x = 0; x < width; x++) {
        const logicalX = x - offsetX;
        const cellX = Math.floor(logicalX / pitch);
        const cellY = Math.floor(logicalY / pitch);
        const vector = resolveCodecMotionVector(cellX, cellY, vectorDensity, seedSalt);
        const vectorLength = vector.active ? displacement * vector.magnitude * pitch * 0.72 : 0;
        const sourceX = logicalX - vector.unitX * vectorLength;
        const sourceY = logicalY - vector.unitY * vectorLength;
        const originalSignal = sourceSignal(
          logicalX + 0.5,
          logicalY + 0.5,
          logicalWidth,
          logicalHeight,
          seedSalt,
        );
        const predictedSignal = sourceSignal(
          sourceX + 0.5,
          sourceY + 0.5,
          logicalWidth,
          logicalHeight,
          seedSalt,
        );
        const originalBucket = bucketForSignal(originalSignal);
        const predictedBucket = bucketForSignal(predictedSignal);
        let bucket = predictedBucket;

        const localX = logicalX - cellX * pitch;
        const localY = logicalY - cellY * pitch;
        const edgeDistance = Math.min(localX, pitch - localX, localY, pitch - localY);
        const gridWidth = Math.max(0.45, pitch * 0.025);
        if (edgeDistance <= gridWidth) bucket = 0;

        // Only a displaced prediction can disagree with the source. Highlight
        // that disagreement beside the block edge, never as a free glitch bar.
        const residueBand = pitch * (0.025 + residueStrength * 0.15);
        if (
          vector.active
          && displacement > 0
          && residueStrength > 0
          && originalBucket !== predictedBucket
          && edgeDistance <= residueBand
        ) {
          const disagreement = Math.abs(originalSignal - predictedSignal);
          if (disagreement * residueStrength > 0.025) {
            bucket = disagreement > 0.22 ? 7 : originalBucket;
          }
        }

        const [r, g, b] = colors[bucket];
        const index = (y * width + x) * 4;
        data[index] = r;
        data[index + 1] = g;
        data[index + 2] = b;
        data[index + 3] = 255;
      }
    }
    ctx.putImageData(imageData, 0, 0);

    // Draw the vector overlay from the exact field used above. Arrow length is
    // proportional to the corresponding prediction displacement.
    const cols = Math.ceil(logicalWidth / pitch);
    const rows = Math.ceil(logicalHeight / pitch);
    ctx.strokeStyle = paletteAt(colorScheme, 7);
    ctx.fillStyle = paletteAt(colorScheme, 7);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(0.8, pitch * 0.06);
    for (let cellY = 0; cellY < rows; cellY++) {
      for (let cellX = 0; cellX < cols; cellX++) {
        const vector = resolveCodecMotionVector(cellX, cellY, vectorDensity, seedSalt);
        if (!vector.active || displacement <= 0) continue;
        const length = Math.max(
          ctx.lineWidth * 2.5,
          displacement * vector.magnitude * pitch * 0.58,
        );
        const cx = offsetX + (cellX + 0.5) * pitch;
        const cy = offsetY + (cellY + 0.5) * pitch;
        const x0 = cx - vector.unitX * length * 0.35;
        const y0 = cy - vector.unitY * length * 0.35;
        const x1 = cx + vector.unitX * length * 0.65;
        const y1 = cy + vector.unitY * length * 0.65;
        const head = Math.max(ctx.lineWidth * 2.1, Math.min(pitch * 0.18, length * 0.42));
        const sideX = -vector.unitY;
        const sideY = vector.unitX;

        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(
          x1 - vector.unitX * head + sideX * head * 0.52,
          y1 - vector.unitY * head + sideY * head * 0.52,
        );
        ctx.lineTo(
          x1 - vector.unitX * head - sideX * head * 0.52,
          y1 - vector.unitY * head - sideY * head * 0.52,
        );
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
