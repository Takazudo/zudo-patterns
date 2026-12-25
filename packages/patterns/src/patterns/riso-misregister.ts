import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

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
    key: 'misregisterX',
    label: 'Misregister X',
    min: 1,
    max: 12,
    step: 0.5,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'misregisterY',
    label: 'Misregister Y',
    min: 0,
    max: 8,
    step: 0.5,
    defaultValue: 2,
  },
  granularityParam(),
];

// scheme-mode: indexed
export const risoMisregister: PatternGenerator = {
  name: 'riso-misregister',
  displayName: 'Riso Two-Color Misregister',
  description: 'Two risograph spot-colour layers printed slightly out of register, overlapping halftone fields drifting apart at the edges into the off-kilter charm of riso print.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const dotPitchBase = getParam(options, paramDefs, 'dotPitch');
    const misregisterX = getParam(options, paramDefs, 'misregisterX');
    const misregisterY = getParam(options, paramDefs, 'misregisterY');

    const dotPitch = dotPitchBase / granularity;
    // Guard against a fully-blank render: granularity now seed-randomizes (pgen#3474),
    // so a large drawn value shrinks dotPitch until dotRadius·tone stays below the
    // 0.5 px draw threshold (line ~95) for every dot, leaving only the flat bg.
    // Floor the dot radius so the high-tone dots always clear the threshold.
    const dotRadius = Math.max(dotPitch * 0.38, 0.6);
    const noise = createNoise2D(rand);

    const color1 = fgColors[0];
    const color2 = fgColors[1 % fgColors.length];

    const angle1 = Math.PI / 4; // 45 degrees
    const angle2 = Math.PI / 6; // 30 degrees

    // Draw two halftone layers with deliberate registration shift
    const layers = [
      { color: color1, angle: angle1, offsetX: 0, offsetY: 0, opacity: 0.75 },
      { color: color2, angle: angle2, offsetX: misregisterX, offsetY: misregisterY, opacity: 0.75 },
    ];

    const diagonal = Math.sqrt(width * width + height * height);
    const gridExtent = Math.ceil(diagonal / dotPitch) + 4;

    for (const layer of layers) {
      const [r, g, b] = hexToRgb(layer.color);
      ctx.fillStyle = `rgba(${r},${g},${b},${layer.opacity})`;

      const cosA = Math.cos(layer.angle);
      const sinA = Math.sin(layer.angle);

      for (let gy = -gridExtent; gy <= gridExtent; gy++) {
        for (let gx = -gridExtent; gx <= gridExtent; gx++) {
          const localX = gx * dotPitch;
          const localY = gy * dotPitch;
          const canvasX = width / 2 + localX * cosA - localY * sinA + layer.offsetX;
          const canvasY = height / 2 + localX * sinA + localY * cosA + layer.offsetY;

          if (canvasX < -dotRadius * 2 || canvasX > width + dotRadius * 2 ||
              canvasY < -dotRadius * 2 || canvasY > height + dotRadius * 2) continue;

          // Noise drives dot size for halftone effect
          const noiseVal = fbm(noise, canvasX * 0.006, canvasY * 0.006, 3);
          const tone = (noiseVal + 1) / 2;
          const r2 = dotRadius * (0.3 + tone * 0.7);

          if (r2 < 0.5) continue;

          ctx.beginPath();
          ctx.arc(canvasX, canvasY, r2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
