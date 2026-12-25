import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Granularity (B-type): scales the per-layer vertical spacing (taller/shorter hills).
  granularityParam(),
  // [rng-choice] Palette rotation offset for the layer fills (front to back).
  colorOffsetParam(),
  {
    // [hardcoded-const] Number of overlapping silhouette layers receding into the
    // distance (was 6). More layers = deeper, busier horizon.
    key: 'layers',
    label: 'Layers',
    type: 'slider',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  {
    // [hardcoded-const] Crest height of each hill as a fraction of layer spacing
    // (was 0.9). Higher = steeper, more dramatic rolling crests.
    key: 'crestHeight',
    label: 'Crest Height',
    type: 'slider',
    min: 0.3,
    max: 1.6,
    step: 0.05,
    defaultValue: 0.9,
    advanced: true,
  },
];

const BASE_SPACING = 46;

/**
 * Rolling Hills — overlapping rounded hill silhouettes stacked back-to-front so
 * each ridge of smooth bumps occludes the one behind it, like a layered paper-cut
 * landscape receding to a horizon. Every layer is a single flat colour drawn with
 * a different per-layer phase and crest jitter so the ridgelines never align.
 */
// scheme-mode: semantic — bg from palette[0]; each silhouette layer a fg colour
export const rollingHills: PatternGenerator = {
  name: 'rolling-hills',
  displayName: 'Rolling Hills',
  description: 'Layered rounded hill silhouettes overlapping back-to-front toward a receding horizon',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = Math.max(12, BASE_SPACING * granularity);
    const layerCount = Math.max(3, Math.round(getParam(options, paramDefs, 'layers')));
    const crestHeight = getParam(options, paramDefs, 'crestHeight');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    // Pre-draw the whole stack of layers so the LAST (front) hides the rest:
    // iterate back-to-front (painter's algorithm). The back ridge sits high,
    // each successive front ridge sits lower, so the canvas fills bottom-up.
    const stepX = Math.max(3, spacing / 6);
    // Consume per-layer rand() unconditionally for PRNG stability — phase +
    // amplitude jitter so no two ridgelines run parallel.
    const layerPhase: number[] = [];
    const layerCrest: number[] = [];
    const layerWavelen: number[] = [];
    for (let i = 0; i < layerCount; i++) {
      layerPhase.push(rand() * Math.PI * 2);
      layerCrest.push(spacing * crestHeight * (0.7 + rand() * 0.6));
      layerWavelen.push(spacing * (2.2 + rand() * 2.0));
    }

    // Back layer baseline near the top; front layer baseline near the bottom.
    // baseY spans from a little above 0 down past the canvas bottom.
    const topBase = height * 0.18;
    const baseStep = (height - topBase) / Math.max(1, layerCount - 1);

    // Painter's algorithm: layer 0 sits highest (baseY near top) and fills most
    // of the canvas, so it is the BACK ridge and must be drawn FIRST; each
    // higher-index layer sits lower (front) and overpaints, leaving its ridge
    // visible. Drawing back-to-front (ascending) is what keeps every ridgeline
    // visible instead of collapsing to a single silhouette.
    for (let layer = 0; layer < layerCount; layer++) {
      const baseY = topBase + layer * baseStep;
      const amp = layerCrest[layer];
      const wavelen = layerWavelen[layer];
      const phase = layerPhase[layer];
      // Back layers (high index) lead the palette; offset rotates the start.
      const color = fgColors[wrapIndex((layerCount - 1 - layer) + colorOffset, fgColors.length)];
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(-stepX, height + spacing);
      ctx.lineTo(-stepX, baseY - amp * Math.sin((-stepX / wavelen) * 2 * Math.PI + phase));
      for (let x = -stepX; x <= width + stepX; x += stepX) {
        const y = baseY - amp * Math.sin((x / wavelen) * 2 * Math.PI + phase);
        ctx.lineTo(x, y);
      }
      ctx.lineTo(width + stepX, height + spacing);
      ctx.closePath();
      ctx.fill();
    }
  },
};
