import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lineSpacing',
    label: 'Line Spacing',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'noiseScale',
    label: 'Noise Scale',
    min: 0.002,
    max: 0.012,
    step: 0.001,
    defaultValue: 0.005,
  },
  {
    type: 'slider',
    key: 'waveAmplitude',
    label: 'Wave Amplitude',
    min: 0,
    max: 2,
    step: 0.1,
    defaultValue: 0.6,
  },
  granularityParam(),
];

// scheme-mode: minimal-2
export const engravingLines: PatternGenerator = {
  name: 'engraving-lines',
  displayName: 'Engraving Line Tone',
  description: 'Copperplate engraving where swelling and tapering parallel burin lines bend over a form to model its tone, the banknote-style line-tone of old print.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const lineSpacingBase = getParam(options, paramDefs, 'lineSpacing');
    const noiseScaleBase = getParam(options, paramDefs, 'noiseScale');
    const waveAmplitude = getParam(options, paramDefs, 'waveAmplitude');

    const lineSpacing = lineSpacingBase / granularity;
    const noiseScale = noiseScaleBase * granularity;

    // Center-root the granularity-folded noise lattice (anchor the zoom about
    // the canvas center). centeredCoord works in normalised (x/minDim) space,
    // so the pre-granularity scale is noiseScaleBase*minDim; the bend field uses
    // half that frequency. At granularity=1 both reduce to x*noiseScale exactly.
    const minDim = Math.min(width, height);
    const toneBaseScale = noiseScaleBase * minDim;
    const bendBaseScale = noiseScaleBase * 0.5 * minDim;

    const noise = createNoise2D(rand);
    const ink = fgColors[0];

    ctx.strokeStyle = ink;
    ctx.lineCap = 'round';

    // Draw horizontal lines with width modulated by tone field
    const rows = Math.ceil(height / lineSpacing) + 4;
    const segmentLength = Math.max(2, lineSpacing * 0.8);

    for (let row = -2; row < rows; row++) {
      const baseY = row * lineSpacing;
      if (baseY < -lineSpacing * 2 || baseY > height + lineSpacing * 2) continue;

      // Draw line as segments, each with varying width and vertical bend
      const numSegs = Math.ceil(width / segmentLength) + 2;

      for (let seg = -1; seg <= numSegs; seg++) {
        const x = seg * segmentLength;

        // Sample tone at this segment center
        const sampleX = x + segmentLength / 2;
        const tc = centeredCoord(sampleX, baseY, width, height, minDim, toneBaseScale, granularity);
        const noiseVal = fbm(noise, tc.wx, tc.wy, 4);
        const tone = (noiseVal + 1) / 2;

        // Line bends vertically based on a second noise field (copperplate form modeling).
        // Granularity-independent +50 seed offset is added to the recentered coord.
        const bc = centeredCoord(sampleX, baseY, width, height, minDim, bendBaseScale, granularity);
        const bendNoise = fbm(noise, bc.wx + 50, bc.wy + 50, 2);
        const yBend = bendNoise * waveAmplitude * lineSpacing * 0.3;

        // Line width proportional to tone (darker = thicker burin stroke)
        const lineWidth = Math.max(0.4, tone * lineSpacing * 0.75);

        ctx.lineWidth = lineWidth;
        ctx.globalAlpha = 0.7 + tone * 0.3;

        const y = baseY + yBend;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + segmentLength, y);
        ctx.stroke();
      }
    }

    ctx.globalAlpha = 1;
  },
};
