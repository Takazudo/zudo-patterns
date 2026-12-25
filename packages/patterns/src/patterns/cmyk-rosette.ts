import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

// Standard CMYK screen angles: C=15, M=75, Y=0, K=45 degrees
const CMYK_ANGLES_DEG = [15, 75, 0, 45];

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'dotPitch',
    label: 'Dot Pitch',
    min: 6,
    max: 30,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'dotSize',
    label: 'Dot Size',
    min: 0.2,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.42,
  },
  {
    type: 'slider',
    key: 'inkOpacity',
    label: 'Ink Opacity',
    min: 0.3,
    max: 1.0,
    step: 0.05,
    defaultValue: 0.65,
  },
  granularityParam(),
];

// scheme-mode: indexed
export const cmykRosette: PatternGenerator = {
  name: 'cmyk-rosette',
  displayName: 'CMYK Rosette Halftone',
  description: 'Four process-colour halftone screens rotated to their standard angles, the dot grids beating into the little flower rosettes of full-colour offset printing.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const dotPitchBase = getParam(options, paramDefs, 'dotPitch');
    const dotSize = getParam(options, paramDefs, 'dotSize');
    const inkOpacity = getParam(options, paramDefs, 'inkOpacity');

    const dotPitch = dotPitchBase / granularity;
    const maxDotRadius = dotPitch * dotSize;

    const diagonal = Math.sqrt(width * width + height * height);
    const gridExtent = Math.ceil(diagonal / dotPitch) + 4;

    // Draw all 4 CMYK channels (or as many as palette allows)
    for (let channelIdx = 0; channelIdx < 4; channelIdx++) {
      const angleDeg = CMYK_ANGLES_DEG[channelIdx];
      const angleRad = (angleDeg * Math.PI) / 180;
      const cosA = Math.cos(angleRad);
      const sinA = Math.sin(angleRad);
      const color = fgColors[channelIdx % fgColors.length];
      const [r, g, b] = hexToRgb(color);
      ctx.fillStyle = `rgba(${r},${g},${b},${inkOpacity})`;

      for (let gy = -gridExtent; gy <= gridExtent; gy++) {
        for (let gx = -gridExtent; gx <= gridExtent; gx++) {
          const localX = gx * dotPitch;
          const localY = gy * dotPitch;
          const canvasX = width / 2 + localX * cosA - localY * sinA;
          const canvasY = height / 2 + localX * sinA + localY * cosA;

          if (canvasX < -maxDotRadius * 2 || canvasX > width + maxDotRadius * 2 ||
              canvasY < -maxDotRadius * 2 || canvasY > height + maxDotRadius * 2) continue;

          ctx.beginPath();
          ctx.arc(canvasX, canvasY, maxDotRadius, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
