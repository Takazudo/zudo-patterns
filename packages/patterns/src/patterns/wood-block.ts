import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb, rgbToHex, darken } from '@takazudo/zudo-patterns-sdk';
import { shuffleArray } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions', min: 10, max: 40, step: 1, defaultValue: 20 },
  { type: 'slider', key: 'noiseScale', label: 'Noise Scale', min: 0.001, max: 0.01, step: 0.001, defaultValue: 0.003 },
  // gradientColors: count of palette colors sliced (after shuffle) to build the
  // gradient field — each integer adds a whole color stop and re-seeds the
  // gradient. Structural despite the non-needle 'Colors' key. (pgen#2189)
  { type: 'slider', key: 'gradientColors', label: 'Gradient Colors', min: 2, max: 4, step: 1, defaultValue: 2, modulationProfile: 'structural' },
  { type: 'slider', key: 'shadowIntensity', label: 'Shadow Intensity', min: 0.2, max: 1.0, step: 0.05, defaultValue: 0.6 },
  // Pattern Granularity Refactor (pgen#2095): B-lin — replaces global zoom (blockSize ∝ 1/granularity, noiseScale ∝ granularity).
  granularityParam(),
  // shadowOffset: shadow displacement as fraction of block size (formerly hardcoded 0.06). (pgen#2462)
  { type: 'slider', key: 'shadowOffset', label: 'Shadow Offset', min: 0, max: 0.2, step: 0.01, defaultValue: 0.06, advanced: true },
  // fbmOctaves: number of fbm octave iterations for gradient noise (formerly hardcoded 4). (pgen#2462)
  { type: 'slider', key: 'fbmOctaves', label: 'Noise Octaves', min: 1, max: 8, step: 1, defaultValue: 4, advanced: true },
  // brightnessFloor: minimum brightness for distant blocks (formerly hardcoded 0.3). (pgen#2462)
  { type: 'slider', key: 'brightnessFloor', label: 'Brightness Floor', min: 0, max: 0.6, step: 0.05, defaultValue: 0.3, advanced: true },
  // grainVariation: amplitude of per-block wood-grain brightness variation (formerly hardcoded 0.2). (pgen#2462)
  { type: 'slider', key: 'grainVariation', label: 'Grain Variation', min: 0, max: 0.5, step: 0.05, defaultValue: 0.2, advanced: true },
];

/**
 * Wood Block pattern — Diamond-rotated square grid with color gradients
 * forming mountain/wave shapes. Inspired by wooden block wall art.
 *
 * Each block is a rotated square (diamond orientation) with:
 * - Color determined by noise-based gradient field
 * - Subtle depth shadow suggesting 3D relief
 * - Wood-grain-like slight color variation per block
 */
// scheme-mode: semantic — bg + wood-block face colors from fg pool
export const woodBlock: PatternGenerator = {
  name: 'wood-block',
  displayName: 'Wood Block',
  description: 'Diamond grid with gradient color mountains — inspired by wooden block art',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const noise = createNoise2D(rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');

    // Grid parameters — block size adjusted by granularity
    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const baseBlockSize = Math.max(width, height) / gridDivisions;
    const blockSize = baseBlockSize / granularity;
    const halfBlock = blockSize / 2;

    // Noise scale for the gradient field. Granularity folds into the noise
    // frequency (was noiseScale * granularity at top-left-rooted pixel coords);
    // route the sample through centeredCoord so the zoom anchors at the canvas
    // center. baseScale = noiseScale * minDim so (cx/minDim)*baseScale ===
    // cx*noiseScale at g=1.
    const minDim = Math.min(width, height);
    const baseNoiseScale = getParam(options, paramDefs, 'noiseScale') * minDim;

    // Choose gradient colors from palette for the mountain shapes.
    // Clamp against the available fg pool so tiny (e.g. 2-color) palettes
    // don't produce undefined slots in `gradientColors`.
    const requestedGradientColors = getParam(options, paramDefs, 'gradientColors');
    const fallbackFg = fgColors.length > 0 ? fgColors : [bg];
    const numGradientColors = Math.max(
      1,
      Math.min(requestedGradientColors, fallbackFg.length),
    );
    const shuffled = shuffleArray(fallbackFg, rand);
    const gradientColors = shuffled.slice(0, numGradientColors);

    // Gradient center positions (where the color mountains peak)
    const centers: { x: number; y: number; color: string }[] = [];
    for (let i = 0; i < numGradientColors; i++) {
      centers.push({
        x: rand() * width,
        y: rand() * height,
        color: gradientColors[i],
      });
    }

    const shadowOffsetFactor = getParam(options, paramDefs, 'shadowOffset');
    const fbmOctaves = Math.max(1, Math.round(getParam(options, paramDefs, 'fbmOctaves')));
    const brightnessFloor = getParam(options, paramDefs, 'brightnessFloor');
    const grainVariation = getParam(options, paramDefs, 'grainVariation');

    // Shadow direction; shadowOffset controls the displacement fraction (formerly hardcoded 0.06). (pgen#2462)
    const shadowDx = blockSize * shadowOffsetFactor;
    const shadowDy = blockSize * shadowOffsetFactor;

    // Calculate grid extent to cover the canvas (diamond orientation = 45deg rotation)
    const diagonal = Math.sqrt(2) * Math.max(width, height);
    const cols = Math.ceil(diagonal / blockSize) + 4;
    const rows = Math.ceil(diagonal / blockSize) + 4;

    // Center offset
    const offsetX = width / 2;
    const offsetY = height / 2;

    // Pre-parse bg color and hoist constant params
    const [bgR, bgG, bgB] = hexToRgb(bg);
    const shadowIntensity = getParam(options, paramDefs, 'shadowIntensity');

    for (let row = -Math.floor(rows / 2); row <= Math.floor(rows / 2); row++) {
      for (let col = -Math.floor(cols / 2); col <= Math.floor(cols / 2); col++) {
        // Diamond grid: rotate coordinates by 45 degrees
        const gridX = col * blockSize;
        const gridY = row * blockSize;
        const cos45 = Math.SQRT1_2;
        const sin45 = Math.SQRT1_2;
        const cx = offsetX + gridX * cos45 - gridY * sin45;
        const cy = offsetY + gridX * sin45 + gridY * cos45;

        // Skip blocks entirely outside canvas (with margin)
        if (cx < -blockSize || cx > width + blockSize ||
            cy < -blockSize || cy > height + blockSize) continue;

        // Noise-based value for color selection; fbmOctaves controls detail (formerly hardcoded 4). (pgen#2462)
        const { wx, wy } = centeredCoord(cx, cy, width, height, minDim, baseNoiseScale, granularity);
        const noiseVal = fbm(noise, wx, wy, fbmOctaves);
        const normalized = (noiseVal + 1) / 2; // 0-1

        // Find closest gradient center and blend
        let closestDist = Infinity;
        let closestColor = gradientColors[0];
        let secondColor = gradientColors[0];
        let secondDist = Infinity;

        for (const center of centers) {
          const dx = cx - center.x;
          const dy = cy - center.y;
          const d = Math.sqrt(dx * dx + dy * dy);
          if (d < closestDist) {
            secondDist = closestDist;
            secondColor = closestColor;
            closestDist = d;
            closestColor = center.color;
          } else if (d < secondDist) {
            secondDist = d;
            secondColor = center.color;
          }
        }

        // Blend between closest and second closest by noise
        const blendT = Math.max(0, Math.min(1, normalized));
        const [r1, g1, b1] = hexToRgb(closestColor);
        const [r2, g2, b2] = hexToRgb(secondColor);
        const baseR = r1 + (r2 - r1) * blendT;
        const baseG = g1 + (g2 - g1) * blendT;
        const baseB = b1 + (b2 - b1) * blendT;

        // Distance from nearest center affects brightness (farther = darker toward bg)
        const maxDist = Math.max(width, height) * 0.6;
        const distFactor = Math.max(0, 1 - closestDist / maxDist);
        // brightnessFloor controls the minimum brightness (formerly hardcoded 0.3). (pgen#2462)
        const brightness = brightnessFloor + distFactor * (1 - brightnessFloor);

        // Per-block variation (simulates wood grain uniqueness); grainVariation controls amplitude. (pgen#2462)
        const variation = (1 - grainVariation / 2) + rand() * grainVariation;

        const finalR = baseR * brightness * variation;
        const finalG = baseG * brightness * variation;
        const finalB = baseB * brightness * variation;

        // Blend with background for distant blocks
        const bgBlend = Math.max(0, 1 - distFactor * 1.5);
        const blockR = finalR + (bgR - finalR) * bgBlend;
        const blockG = finalG + (bgG - finalG) * bgBlend;
        const blockB = finalB + (bgB - finalB) * bgBlend;

        const blockColor = rgbToHex(blockR, blockG, blockB);
        const shadowColor = darken(blockColor, shadowIntensity);

        // Draw diamond block (rotated square)
        // Shadow first
        ctx.fillStyle = shadowColor;
        ctx.beginPath();
        ctx.moveTo(cx + shadowDx, cy - halfBlock + shadowDy);
        ctx.lineTo(cx + halfBlock + shadowDx, cy + shadowDy);
        ctx.lineTo(cx + shadowDx, cy + halfBlock + shadowDy);
        ctx.lineTo(cx - halfBlock + shadowDx, cy + shadowDy);
        ctx.closePath();
        ctx.fill();

        // Block face
        ctx.fillStyle = blockColor;
        ctx.beginPath();
        ctx.moveTo(cx, cy - halfBlock);
        ctx.lineTo(cx + halfBlock, cy);
        ctx.lineTo(cx, cy + halfBlock);
        ctx.lineTo(cx - halfBlock, cy);
        ctx.closePath();
        ctx.fill();

        // Subtle edge highlight (top-left edges lighter)
        const highlightColor = rgbToHex(
          Math.min(255, blockR * 1.15),
          Math.min(255, blockG * 1.15),
          Math.min(255, blockB * 1.15),
        );
        ctx.strokeStyle = highlightColor;
        ctx.lineWidth = 0.5;
        ctx.beginPath();
        ctx.moveTo(cx - halfBlock, cy);
        ctx.lineTo(cx, cy - halfBlock);
        ctx.stroke();

        // Bottom-right edge darker
        ctx.strokeStyle = shadowColor;
        ctx.lineWidth = 0.5;
        ctx.beginPath();
        ctx.moveTo(cx + halfBlock, cy);
        ctx.lineTo(cx, cy + halfBlock);
        ctx.stroke();
      }
    }
  },
};
