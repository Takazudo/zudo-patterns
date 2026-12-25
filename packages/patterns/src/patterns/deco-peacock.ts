import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'ringCount',
    label: 'Ring Count',
    type: 'slider',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  {
    key: 'eyeSize',
    label: 'Eye Size',
    type: 'slider',
    min: 0,
    max: 0.25,
    step: 0.01,
    defaultValue: 0.12,
  },
  colorOffsetParam(),
];

const BASE_TILE = 70;

/**
 * deco-peacock — Deco peacock-feather scallop arcs with eye dots.
 * Overlapping fish-scale arcs in offset rows form the peacock-feather field;
 * each scallop carries a small "eye" dot at its base.
 */
// scheme-mode: semantic — bg from palette[0]; scallop arcs + eyes from fg pool
export const decoPeacock: PatternGenerator = {
  name: 'deco-peacock',
  displayName: 'Deco Peacock',
  description: 'Peacock-feather scallop arcs in offset rows with eye dots',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tile = Math.max(16, BASE_TILE * granularity);
    const radius = tile / 2;
    const ringCount = Math.max(2, Math.round(getParam(options, paramDefs, 'ringCount')));
    const eyeRatio = getParam(options, paramDefs, 'eyeSize');
    const eyeR = radius * eyeRatio;
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const baseShift = Math.floor(rand() * fgColors.length);

    const ringW = radius / ringCount;
    ctx.lineCap = 'butt';

    const rowStep = tile / 2;
    const rows = Math.ceil(height / rowStep) + 4;
    const cols = Math.ceil(width / tile) + 4;
    // Center the base grid origin; row offset and xOffset are relative to this.
    const { ox, oy } = centeredGridOrigin(width, height, tile);

    for (let row = -2; row < rows; row++) {
      const cy = row * rowStep + tile + oy;
      const xOffset = row % 2 === 0 ? 0 : radius;
      for (let col = -2; col < cols; col++) {
        const cx = col * tile + radius + xOffset + ox;
        if (cx + radius < 0 || cx - radius > width) continue;
        // Concentric scallop rings (upper arcs).
        for (let r = 0; r < ringCount; r++) {
          const rad = radius - (r + 0.5) * ringW;
          if (rad <= 0) break;
          const ci = wrapIndex(r + colorOffset + baseShift + row, fgColors.length);
          ctx.strokeStyle = fgColors[ci];
          ctx.lineWidth = ringW + 0.5;
          ctx.beginPath();
          ctx.arc(cx, cy, rad, Math.PI, 2 * Math.PI);
          ctx.stroke();
        }
        // Eye dot at the scallop base.
        if (eyeR > 0.4) {
          const eyeCi = wrapIndex(colorOffset + baseShift + 3, fgColors.length);
          ctx.fillStyle = fgColors[eyeCi];
          ctx.beginPath();
          ctx.arc(cx, cy - radius * 0.5, eyeR, 0, 2 * Math.PI);
          ctx.fill();
        }
      }
    }
  },
};
