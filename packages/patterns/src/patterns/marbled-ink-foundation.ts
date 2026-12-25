import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, getParam, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'veinScale',
    label: 'Vein Scale',
    min: 1.5,
    max: 7,
    step: 0.1,
    defaultValue: 3.2,
  },
  {
    type: 'slider',
    key: 'warp',
    label: 'Warp Strength',
    min: 0,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.7,
  },
  {
    type: 'slider',
    key: 'inkLayers',
    label: 'Ink Layers',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'cells',
    label: 'Field Resolution',
    min: 24,
    max: 96,
    step: 1,
    defaultValue: 56,
  },
  // Granularity coarsens/refines the marbling noise scale about canvas center.
  granularityParam({ label: 'Marble Granularity' }),
];

/**
 * Marbled Ink Foundation — suminagashi-style marbled ink veins. Domain-warped
 * simplex noise folds layers of foreground ink into flowing marble veins washed
 * across a tinted base field. Soft, full-canvas, no hard edges — an atmospheric
 * paper-marbling base wash, not a tile or stripe.
 */
// scheme-mode: semantic — base bg tint + layered fg ink veins from palette
export const marbledInkFoundation: PatternGenerator = {
  name: 'marbled-ink-foundation',
  displayName: 'Marbled Ink Foundation',
  description:
    'Foundation wash of suminagashi marbled ink — domain-warped noise folds flowing veins of color into a soft full-canvas paper-marbling base field.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const veinScale = getParam(options, paramDefs, 'veinScale');
    const warp = getParam(options, paramDefs, 'warp');
    const inkLayers = Math.max(2, Math.round(getParam(options, paramDefs, 'inkLayers')));
    const baseCells = Math.max(8, Math.round(getParam(options, paramDefs, 'cells')));
    const granularity = getParam(options, paramDefs, 'granularity');

    const noiseBase = createNoise2D(rand);
    const noiseWarpX = createNoise2D(rand);
    const noiseWarpY = createNoise2D(rand);

    // Base tint underneath the ink; consume rand() unconditionally.
    const baseIdx = Math.floor(rand() * fgColors.length);
    const baseColor = fgColors[baseIdx % fgColors.length];

    // Pre-pick an ink color per layer (stable rand consumption).
    const inkColors: string[] = [];
    for (let i = 0; i < inkLayers; i++) {
      const idx = Math.floor(rand() * fgColors.length);
      inkColors.push(fgColors[(idx + i + 1) % fgColors.length]);
    }

    const cells = Math.max(8, Math.round(baseCells));
    const cw = width / cells;
    const ch = height / cells;
    const minDim = Math.min(width, height);
    const cxw = width / 2;
    const cyw = height / 2;
    const scale = (veinScale * granularity) / minDim;

    for (let cy = 0; cy < cells; cy++) {
      for (let cx = 0; cx < cells; cx++) {
        const px = (cx + 0.5) * cw;
        const py = (cy + 0.5) * ch;

        // Center-rooted sample coordinate so granularity grows symmetrically.
        const sx = (px - cxw) * scale;
        const sy = (py - cyw) * scale;

        // Domain warp: offset the sample by a low-frequency noise vector.
        const wx = sx + warp * noiseWarpX(sx * 0.5, sy * 0.5);
        const wy = sy + warp * noiseWarpY(sx * 0.5 + 11.3, sy * 0.5 - 7.1);

        let color = baseColor;
        for (let layer = 0; layer < inkLayers; layer++) {
          const freq = 1 + layer * 0.85;
          // Folded ridged noise produces sharp marble veins.
          const n = noiseBase(wx * freq + layer * 3.7, wy * freq - layer * 2.9);
          const vein = 1 - Math.abs(n);
          const t = Math.pow(vein, 3) * 0.9;
          if (t > 0) color = lerpColor(color, inkColors[layer], t);
        }

        ctx.fillStyle = color;
        ctx.fillRect(
          Math.floor(cx * cw),
          Math.floor(cy * ch),
          Math.ceil(cw) + 1,
          Math.ceil(ch) + 1,
        );
      }
    }
  },
};
