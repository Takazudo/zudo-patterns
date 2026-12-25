import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'lineDensity',
    label: 'Line Density',
    type: 'slider',
    min: 8,
    max: 60,
    step: 2,
    defaultValue: 24,
  },
  {
    key: 'curvature',
    label: 'Curvature',
    type: 'slider',
    min: 0.1,
    max: 1.0,
    step: 0.05,
    defaultValue: 0.5,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): multiplies line density.
  granularityParam(),
];

// scheme-mode: minimal-2
export const futuristSpeed: PatternGenerator = {
  name: 'futurist-speed',
  displayName: 'Futurist Speed Lines',
  description: 'Force-lines streaming across the canvas to convey velocity, repeated curved motion trails fanning from a moving point in the dynamism of Italian Futurism.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseDensity = getParam(options, paramDefs, 'lineDensity');
    const curvature = getParam(options, paramDefs, 'curvature');

    const lineCount = Math.max(8, Math.round(baseDensity * granularity));

    // Focus point — off-center to suggest movement origin
    const focusX = width * (0.25 + rand() * 0.25);
    const focusY = height * (0.3 + rand() * 0.4);

    // Direction vector: lines stream to the right (Futurist motion direction)
    const streamAngle = rand() * 0.4 - 0.2; // slight diagonal variation
    const cosA = Math.cos(streamAngle);
    const sinA = Math.sin(streamAngle);

    // Two-tone: use first two fg colors
    const lineColor = fgColors[0];
    const accentColor = fgColors[1 % fgColors.length];

    const diag = Math.hypot(width, height);

    for (let i = 0; i < lineCount; i++) {
      // Fan lines out from focus — spread perpendicular to stream direction
      const t = (i / (lineCount - 1)) * 2 - 1; // -1 to 1
      const spread = t * height * 0.6;

      // Start point: at focus, fanned vertically
      const startX = focusX - sinA * spread;
      const startY = focusY + cosA * spread;

      // End point: stream away from focus
      const endX = startX + cosA * diag * 1.2;
      const endY = startY + sinA * diag * 1.2;

      // Curved control point: bow lines outward for Futurist dynamism
      const midT = 0.5;
      const midX = startX + (endX - startX) * midT;
      const midY = startY + (endY - startY) * midT;
      const perpOffsetX = -sinA * spread * curvature * 0.5;
      const perpOffsetY = cosA * spread * curvature * 0.5;
      const cpX = midX + perpOffsetX;
      const cpY = midY + perpOffsetY;

      // Taper line width from thick at focus to thin at far end
      const alpha = Math.abs(t);
      const lineWidth = Math.max(0.5, (1 - alpha * 0.7) * 2.5);

      ctx.strokeStyle = i % 3 === 0 ? accentColor : lineColor;
      ctx.lineWidth = lineWidth;
      ctx.lineCap = 'round';

      ctx.beginPath();
      ctx.moveTo(startX, startY);
      ctx.quadraticCurveTo(cpX, cpY, endX, endY);
      ctx.stroke();
    }
  },
};
