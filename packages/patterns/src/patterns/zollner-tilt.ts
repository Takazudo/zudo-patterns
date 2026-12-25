import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Band Count',
    min: 3,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'hatchAngle',
    label: 'Hatch Angle',
    min: 20,
    max: 70,
    step: 5,
    defaultValue: 45,
  },
  {
    type: 'slider',
    key: 'hatchSpacing',
    label: 'Hatch Spacing',
    min: 3,
    max: 15,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

// scheme-mode: minimal-2
export const zollnerTilt: PatternGenerator = {
  name: 'zollner-tilt',
  displayName: 'Zollner Tilt',
  description: 'Long parallel bands crossed by short oblique hatches that tip neighbouring stripes into a convergence they never actually have — the Zollner illusion tiled.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandCount = Math.max(3, Math.round(getParam(options, paramDefs, 'bandCount') * granularity));
    const hatchAngleDeg = getParam(options, paramDefs, 'hatchAngle');
    const hatchSpacing = Math.max(3, getParam(options, paramDefs, 'hatchSpacing') / granularity);

    const fg = fgColors[0];
    const bandHeight = height / bandCount;

    ctx.strokeStyle = fg;

    // Draw main parallel bands (horizontal)
    for (let b = 0; b < bandCount; b++) {
      const y = b * bandHeight + bandHeight * 0.5;
      ctx.lineWidth = Math.max(1, bandHeight * 0.15);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    // Draw alternating-direction short hatches per band
    ctx.lineWidth = Math.max(0.5, bandHeight * 0.08);
    for (let b = 0; b < bandCount; b++) {
      const y = b * bandHeight + bandHeight * 0.5;
      // Alternate hatch direction per band
      const angleDeg = (b % 2 === 0) ? hatchAngleDeg : -hatchAngleDeg;
      const angleRad = (angleDeg * Math.PI) / 180;
      const hatchLen = bandHeight * 0.7;

      const numHatches = Math.ceil(width / hatchSpacing) + 4;
      for (let h = -2; h < numHatches; h++) {
        const hx = h * hatchSpacing;
        if (hx < -hatchSpacing || hx > width + hatchSpacing) continue;
        const dx = Math.cos(angleRad) * hatchLen * 0.5;
        const dy = Math.sin(angleRad) * hatchLen * 0.5;
        ctx.beginPath();
        ctx.moveTo(hx - dx, y - dy);
        ctx.lineTo(hx + dx, y + dy);
        ctx.stroke();
      }
    }
  },
};
