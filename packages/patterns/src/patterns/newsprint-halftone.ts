import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'dotPitch',
    label: 'Dot Pitch',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'noiseScale',
    label: 'Noise Scale',
    min: 0.002,
    max: 0.015,
    step: 0.001,
    defaultValue: 0.005,
  },
  granularityParam(),
];

// scheme-mode: minimal-2
export const newsprintHalftone: PatternGenerator = {
  name: 'newsprint-halftone',
  displayName: 'Newsprint Halftone',
  description: 'The coarse single-screen halftone of newspaper print, a 45-degree grid of swelling black dots rendering a gradient on absorbent grey pulp.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const dotPitchBase = getParam(options, paramDefs, 'dotPitch');
    const noiseScaleBase = getParam(options, paramDefs, 'noiseScale');

    const dotPitch = dotPitchBase / granularity;
    const maxDotRadius = dotPitch * 0.48;

    // Pixel-space noise frequency expressed as a per-minDim baseScale so the
    // granularity-folded sample coord can be re-rooted about the canvas center
    // via centeredCoord. baseScale = noiseScaleBase * minDim makes centeredCoord
    // return exactly (canvasX - W/2)*noiseScale + (W/2)*noiseScaleBase, i.e. the
    // tone field zooms from the center, not the top-left. At granularity=1 the
    // recenter term vanishes and the sample reduces to canvasX*noiseScale.
    const minDim = Math.min(width, height);
    const noiseBaseScale = noiseScaleBase * minDim;

    const noise = createNoise2D(rand);
    const ink = fgColors[0];

    // Single 45-degree screen
    const angleRad = Math.PI / 4;
    const cosA = Math.cos(angleRad);
    const sinA = Math.sin(angleRad);

    const diagonal = Math.sqrt(width * width + height * height);
    const gridExtent = Math.ceil(diagonal / dotPitch) + 4;

    ctx.fillStyle = ink;

    for (let gy = -gridExtent; gy <= gridExtent; gy++) {
      for (let gx = -gridExtent; gx <= gridExtent; gx++) {
        const localX = gx * dotPitch;
        const localY = gy * dotPitch;
        const canvasX = width / 2 + localX * cosA - localY * sinA;
        const canvasY = height / 2 + localX * sinA + localY * cosA;

        if (canvasX < -maxDotRadius * 2 || canvasX > width + maxDotRadius * 2 ||
            canvasY < -maxDotRadius * 2 || canvasY > height + maxDotRadius * 2) continue;

        const { wx, wy } = centeredCoord(canvasX, canvasY, width, height, minDim, noiseBaseScale, granularity);
        const noiseVal = fbm(noise, wx, wy, 3);
        const tone = (noiseVal + 1) / 2;
        const dotRadius = Math.max(maxDotRadius * 0.15, maxDotRadius * tone);

        if (dotRadius < 0.3) continue;

        ctx.beginPath();
        ctx.arc(canvasX, canvasY, dotRadius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
