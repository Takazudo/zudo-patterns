import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getRole, getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'layers',
    label: 'Layers (kake)',
    type: 'select',
    options: [
      { value: 1, label: '1-kake (lightest)' },
      { value: 2, label: '2-kake' },
      { value: 3, label: '3-kake' },
      { value: 4, label: '4-kake (darkest)' },
    ],
    defaultValue: 2,
  },
  {
    key: 'lineSpacing',
    label: 'Line Spacing',
    type: 'slider',
    min: 3,
    max: 15,
    step: 1,
    defaultValue: 6,
  },
  {
    key: 'tileSize',
    label: 'Tile Size',
    type: 'slider',
    min: 20,
    max: 100,
    step: 1,
    defaultValue: 50,
  },
  {
    key: 'jitter',
    label: 'Jitter',
    type: 'slider',
    min: 0,
    max: 100,
    step: 1,
    defaultValue: 20,
  },
  {
    key: 'gradient',
    label: 'Gradient',
    type: 'toggle',
    defaultValue: 0,
  },
  granularityParam(),
  {
    // Stroke width as a fraction of lineSpacing; clamped to 0.5..3 in original
    // code (kakeami.ts:156). Exposes the factor 0.2 as an independent slider.
    key: 'strokeWidthFactor',
    label: 'Stroke Width Factor',
    type: 'slider',
    min: 0.05,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.2,
    advanced: true,
  },
  {
    // Global rotation applied to all hatching directions (radians offset).
    // Hardcoded angles in original: 0/90/45/135 deg (kakeami.ts:64).
    key: 'baseAngle',
    label: 'Base Angle',
    type: 'slider',
    min: 0,
    max: 90,
    step: 5,
    defaultValue: 0,
    advanced: true,
  },
];

/**
 * Direction angles (radians) for each kake layer count.
 * 1-kake: horizontal only
 * 2-kake: horizontal + vertical (90° cross)
 * 3-kake: add 45° diagonal
 * 4-kake: add 135° diagonal (near-black, densest)
 */
const KAKE_ANGLES: number[] = [0, Math.PI / 2, Math.PI / 4, (3 * Math.PI) / 4];

/**
 * Draw parallel lines at a given angle across a tile, clipping to tile bounds.
 * Slight per-line jitter creates the hand-drawn feel of manga kakeami.
 */
function drawLinesInTile(
  ctx: CanvasRenderingContext2D,
  tx: number,
  ty: number,
  tileSize: number,
  angle: number,
  lineSpacing: number,
  jitterAmount: number,
  rand: () => number,
): void {
  const cx = tx + tileSize / 2;
  const cy = ty + tileSize / 2;

  // Direction along line
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  // Perpendicular direction for spacing lines
  const px = -Math.sin(angle);
  const py = Math.cos(angle);

  // Half-diagonal: maximum extent needed to cover the tile at any angle
  const halfDiag = (tileSize * Math.SQRT2) / 2;
  const numLines = Math.ceil(halfDiag / lineSpacing) + 1;

  for (let i = -numLines; i <= numLines; i++) {
    // Perpendicular offset with optional positional jitter
    const posJitter = jitterAmount > 0
      ? (rand() * 2 - 1) * lineSpacing * jitterAmount * 0.004
      : 0;
    const offset = i * lineSpacing + posJitter;

    // Base point on this line (center of tile offset in perpendicular direction)
    const lx = cx + offset * px;
    const ly = cy + offset * py;

    // Endpoint wobble for hand-drawn irregularity
    const wobble = lineSpacing * jitterAmount * 0.008;
    const w1 = wobble > 0 ? (rand() * 2 - 1) * wobble : 0;
    const w2 = wobble > 0 ? (rand() * 2 - 1) * wobble : 0;

    ctx.beginPath();
    ctx.moveTo(
      lx - dx * halfDiag + w1 * px,
      ly - dy * halfDiag + w1 * py,
    );
    ctx.lineTo(
      lx + dx * halfDiag + w2 * px,
      ly + dy * halfDiag + w2 * py,
    );
    ctx.stroke();
  }
}

/**
 * Kakeami (カケアミ) — layered parallel lines in tile cells, a fundamental
 * manga shading technique. The layer count controls density:
 * 1-kake = lightest, 4-kake = near-black densest.
 */
// scheme-mode: semantic — bg + single line color (manga cross-hatching)
export const kakeami: PatternGenerator = {
  name: 'kakeami',
  displayName: 'Kakeami',
  description: 'Manga-style hatching where parallel line strokes are layered in crossing directions to build up shading, from sparse single passes to dense crosshatch',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const bg = getRole(colorScheme, 'bg');
    const lineColor = getRole(colorScheme, 'fg');

    // Fill background
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const layers = getParam(options, paramDefs, 'layers');
    // Granularity control replaces options.zoom (pgen#2101 B-lin). At granularity=1
    // (default) this is byte-identical to the former zoom=1 path.
    const granularity = getParam(options, paramDefs, 'granularity');
    const lineSpacing = getParam(options, paramDefs, 'lineSpacing') / granularity;
    const tileSize = getParam(options, paramDefs, 'tileSize') / granularity;
    const jitter = getParam(options, paramDefs, 'jitter');
    const useGradient = getParam(options, paramDefs, 'gradient') === 1;

    const strokeWidthFactor = getParam(options, paramDefs, 'strokeWidthFactor');
    const baseAngleDeg = getParam(options, paramDefs, 'baseAngle');
    const baseAngleRad = (baseAngleDeg * Math.PI) / 180;

    ctx.strokeStyle = lineColor;
    ctx.lineWidth = Math.min(3, Math.max(0.5, lineSpacing * strokeWidthFactor));
    ctx.lineCap = 'butt';

    const cols = Math.ceil(width / tileSize) + 2;
    const rows = Math.ceil(height / tileSize) + 2;

    // Center the grid origin so granularity scales about the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, tileSize);

    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const tx = col * tileSize + ox;
        const ty = row * tileSize + oy;

        // Skip tiles entirely outside the canvas
        if (tx + tileSize < 0 || tx > width || ty + tileSize < 0 || ty > height) continue;

        // Determine layer count for this tile
        let tileLayers = layers;
        if (useGradient) {
          // Diagonal gradient: top-left = 1 layer, bottom-right = full layers
          const progress = ((col + 1) / cols + (row + 1) / rows) / 2;
          tileLayers = Math.max(1, Math.min(layers, Math.round(1 + progress * (layers - 1))));
        }

        const angles = KAKE_ANGLES.slice(0, tileLayers).map((a) => a + baseAngleRad);

        // Clip to tile boundary, draw all direction layers, restore
        ctx.save();
        ctx.beginPath();
        ctx.rect(tx, ty, tileSize, tileSize);
        ctx.clip();

        for (const angle of angles) {
          drawLinesInTile(ctx, tx, ty, tileSize, angle, lineSpacing, jitter, rand);
        }

        ctx.restore();
      }
    }
  },
};
