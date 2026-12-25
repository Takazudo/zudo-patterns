import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lineSpacing',
    label: 'Line Spacing',
    min: 4,
    max: 20,
    step: 1,
    defaultValue: 8,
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
  {
    type: 'slider',
    key: 'crossHatch',
    label: 'Cross-hatch Amount',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.4,
  },
  granularityParam(),
];

// scheme-mode: minimal-2
export const linocutHatch: PatternGenerator = {
  name: 'linocut-hatch',
  displayName: 'Linocut Hatch Print',
  description: 'A linocut block print rendering tone through carved gouge marks, parallel and crossing chisel hatches thinning toward the highlights in hand-cut relief.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const lineSpacingBase = getParam(options, paramDefs, 'lineSpacing');
    const noiseScaleBase = getParam(options, paramDefs, 'noiseScale');
    const crossHatchAmount = getParam(options, paramDefs, 'crossHatch');

    const lineSpacing = lineSpacingBase / granularity;

    // Pixel-space noise frequency as a per-minDim baseScale so the
    // granularity-folded tone sample can be re-rooted about the canvas center
    // via centeredCoord (baseScale = noiseScaleBase * minDim). At granularity=1
    // the recenter term vanishes and the sample reduces to x*noiseScale.
    const minDim = Math.min(width, height);
    const noiseBaseScale = noiseScaleBase * minDim;

    const noise = createNoise2D(rand);
    const ink = fgColors[0];

    ctx.strokeStyle = ink;
    ctx.lineCap = 'round';

    // Draw horizontal hatch lines (primary direction)
    const rows = Math.ceil(height / lineSpacing) + 4;
    for (let row = -2; row < rows; row++) {
      const y = row * lineSpacing;
      if (y < -lineSpacing || y > height + lineSpacing) continue;

      for (let segX = 0; segX < width; segX += lineSpacing * 0.5) {
        const x = segX + lineSpacing * 0.25;
        const { wx, wy } = centeredCoord(x, y, width, height, minDim, noiseBaseScale, granularity);
        const noiseVal = fbm(noise, wx, wy, 3);
        const tone = (noiseVal + 1) / 2; // 0 = light, 1 = dark

        // Stroke width: wider = darker area, like pressed gouge marks
        const strokeWidth = Math.max(0.5, tone * lineSpacing * 0.7);
        if (tone < 0.12) continue; // highlights: no hatch

        ctx.lineWidth = strokeWidth;
        ctx.globalAlpha = 0.7 + tone * 0.3;
        const segLen = lineSpacing * 0.5;
        ctx.beginPath();
        ctx.moveTo(segX, y);
        ctx.lineTo(segX + segLen, y);
        ctx.stroke();
      }
    }

    // Draw cross-hatch lines (secondary direction, at ~60 degrees)
    const crossAngle = Math.PI / 3;
    const cosA = Math.cos(crossAngle);
    const sinA = Math.sin(crossAngle);
    const diagonal = Math.sqrt(width * width + height * height);
    const crossLines = Math.ceil(diagonal / lineSpacing) + 4;

    for (let i = -crossLines; i <= crossLines; i++) {
      // Sample tone at midpoint of this diagonal line
      const midX = width / 2 + i * lineSpacing * cosA;
      const midY = height / 2 + i * lineSpacing * sinA;

      for (let t = -diagonal; t <= diagonal; t += lineSpacing * 0.5) {
        const segX = midX - sinA * t;
        const segY = midY + cosA * t;

        if (segX < -10 || segX > width + 10 || segY < -10 || segY > height + 10) continue;

        const { wx, wy } = centeredCoord(segX, segY, width, height, minDim, noiseBaseScale, granularity);
        const noiseVal = fbm(noise, wx, wy, 3);
        const tone = (noiseVal + 1) / 2;

        // Cross-hatch only in darker regions, driven by crossHatchAmount
        if (tone < crossHatchAmount + 0.1) continue;

        const strokeWidth = Math.max(0.3, tone * lineSpacing * 0.4);
        ctx.lineWidth = strokeWidth;
        ctx.globalAlpha = 0.5 + tone * 0.3;

        const halfSeg = lineSpacing * 0.25;
        ctx.beginPath();
        ctx.moveTo(segX - sinA * halfSeg, segY + cosA * halfSeg);
        ctx.lineTo(segX + sinA * halfSeg, segY - cosA * halfSeg);
        ctx.stroke();
      }
    }

    ctx.globalAlpha = 1;
  },
};
