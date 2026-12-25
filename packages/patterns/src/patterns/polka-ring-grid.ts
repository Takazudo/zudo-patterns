import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'spacing',
    label: 'Spacing',
    min: 18,
    max: 80,
    step: 2,
    defaultValue: 38,
  },
  {
    type: 'slider',
    key: 'ringWidth',
    label: 'Ring Width',
    min: 0.08,
    max: 0.45,
    step: 0.02,
    defaultValue: 0.22,
  },
  {
    type: 'slider',
    key: 'sizeJitter',
    label: 'Size Jitter',
    min: 0,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.2,
  },
  granularityParam(),
];

/**
 * Polka ring grid — a classic half-offset polka-dot layout where each "dot" is a
 * ring outline instead of a filled disc, with per-cell size jitter. Reads like
 * polka dots redrawn as open rings.
 */
// scheme-mode: semantic — bg + polka ring colors from fg pool
export const polkaRingGrid: PatternGenerator = {
  name: 'polka-ring-grid',
  displayName: 'Polka Ring Grid',
  description: 'Half-offset polka layout of jittered ring outlines instead of dots',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = getParam(options, paramDefs, 'spacing') / granularity;
    const ringWidth = getParam(options, paramDefs, 'ringWidth');
    const sizeJitter = getParam(options, paramDefs, 'sizeJitter');

    const baseRadius = spacing * 0.3;
    ctx.lineWidth = Math.max(1, spacing * ringWidth);

    const cols = Math.ceil(width / spacing) + 4;
    const rows = Math.ceil(height / spacing) + 4;

    for (let row = -2; row < rows; row++) {
      const rowOffset = (row & 1) * (spacing / 2);
      for (let col = -2; col < cols; col++) {
        const cx = col * spacing + rowOffset;
        const cy = (row + 0.5) * spacing;

        const colorPick = Math.floor(rand() * fgColors.length);
        const jitter = 1 + (rand() * 2 - 1) * sizeJitter;

        if (cx < -spacing || cx > width + spacing || cy < -spacing || cy > height + spacing) {
          continue;
        }

        ctx.strokeStyle = fgColors[colorPick % fgColors.length];
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(1, baseRadius * jitter), 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  },
};
