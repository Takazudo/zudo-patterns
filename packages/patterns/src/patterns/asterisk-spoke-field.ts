import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 5,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'spokes',
    label: 'Spoke Count',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'spokeWidth',
    label: 'Spoke Width',
    min: 1,
    max: 6,
    step: 0.5,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * Asterisk field — a grid of asterisk glyphs drawn as radiating spokes.
 * Each cell emits N evenly-spaced strokes from its center; per-cell rotation
 * jitter keeps the field lively. Spoke count and width are user-tweakable.
 */
// scheme-mode: semantic — bg + spoke strokes from fg pool
export const asteriskSpokeField: PatternGenerator = {
  name: 'asterisk-spoke-field',
  displayName: 'Asterisk Spoke Field',
  description: 'Grid of asterisk glyphs drawn as radiating spokes with rotation jitter',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const spokes = Math.round(getParam(options, paramDefs, 'spokes'));
    const spokeWidth = getParam(options, paramDefs, 'spokeWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const radius = cell * 0.42;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    ctx.lineCap = 'round';
    ctx.lineWidth = spokeWidth;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;

        const colorIndex = Math.floor(rand() * fgColors.length);
        const rot = rand() * Math.PI;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        ctx.strokeStyle = fgColors[colorIndex % fgColors.length];
        ctx.beginPath();
        for (let s = 0; s < spokes; s++) {
          const ang = rot + (s * Math.PI * 2) / spokes;
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + Math.cos(ang) * radius, cy + Math.sin(ang) * radius);
        }
        ctx.stroke();
      }
    }
  },
};
