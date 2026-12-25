import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'coilSpacing',
    label: 'Coil Spacing',
    min: 6,
    max: 30,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'circleRadius',
    label: 'Circle Radius',
    min: 2,
    max: 14,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'angleStep',
    label: 'Angle Step',
    min: 0.1,
    max: 0.8,
    step: 0.02,
    defaultValue: 0.32,
  },
  granularityParam(),
];

/**
 * Spiral of circles coil — small filled circles placed along an Archimedean
 * spiral winding out from the canvas center, each step rotating by a fixed angle
 * so the discs trace a coiling arm. Radial, center-rooted.
 */
// scheme-mode: semantic — bg + spiral disc colors from fg pool
export const spiralCircleCoil: PatternGenerator = {
  name: 'spiral-circle-coil',
  displayName: 'Spiral Circle Coil',
  description: 'Discs placed along an Archimedean spiral coiling out from center',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const coilSpacing = getParam(options, paramDefs, 'coilSpacing') / granularity;
    const circleRadius = getParam(options, paramDefs, 'circleRadius') / granularity;
    const angleStep = getParam(options, paramDefs, 'angleStep');

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2 + coilSpacing;
    // Archimedean spiral: r = b * theta. Cap steps so the coil fills the canvas.
    const b = coilSpacing / (Math.PI * 2);
    const startPhase = rand() * Math.PI * 2;
    const colorBase = Math.floor(rand() * fgColors.length);

    let theta = 0;
    let i = 0;
    // Bound iterations to canvas area as a safety ceiling.
    const maxSteps = width * height;
    while (i < maxSteps) {
      const r = b * theta;
      if (r > maxR) break;
      const a = startPhase + theta;
      const dx = cx + Math.cos(a) * r;
      const dy = cy + Math.sin(a) * r;

      ctx.fillStyle = fgColors[(colorBase + i) % fgColors.length];
      ctx.beginPath();
      ctx.arc(dx, dy, Math.max(1, circleRadius), 0, Math.PI * 2);
      ctx.fill();

      theta += angleStep;
      i++;
    }
  },
};
