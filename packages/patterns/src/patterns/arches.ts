import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Granularity (B-type): scales the tile size (and thus arc radii).
  granularityParam(),
  // [rng-choice] Ring color rotation offset into the fg pool.
  colorOffsetParam(),
  {
    // [hardcoded-const] Number of concentric rings per arch (was max(3, fgColors.length)).
    // Default 7 matches the typical fg pool size (palette[1..7]).
    key: 'ringCount',
    label: 'Ring Count',
    type: 'slider',
    min: 1,
    max: 12,
    step: 1,
    defaultValue: 7,
    advanced: true,
  },
];

const BASE_TILE = 70;

/**
 * Arches — concentric rainbow arcs (upper semicircles) tiled across a grid.
 * Each tile is a nested set of even half-rings in cycling palette colours, like
 * a row of rainbows. Clean, flat, repeating — a basic background motif.
 */
// scheme-mode: semantic — bg from palette[0]; concentric arc rings from fg pool
export const arches: PatternGenerator = {
  name: 'arches',
  displayName: 'Arches',
  description: 'Concentric rainbow half-arcs tiled in an even grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tile = Math.max(16, BASE_TILE * granularity);
    const outerRadius = tile / 2;
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const ringCount = Math.max(1, Math.round(getParam(options, paramDefs, 'ringCount')));
    const ringWidth = outerRadius / ringCount;

    // Anchor the base grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { ox, oy } = centeredGridOrigin(width, height, tile);

    ctx.lineCap = 'butt';

    const rows = Math.ceil(height / tile) + 4;
    const cols = Math.ceil(width / tile) + 4;

    for (let row = -2; row < rows; row++) {
      const cy = row * tile + oy + tile; // arcs spring from each tile's baseline
      for (let col = -2; col < cols; col++) {
        const cx = col * tile + ox + outerRadius;
        if (cx + outerRadius < 0 || cx - outerRadius > width) continue;
        // Draw rings outer→inner so each colour band reads cleanly.
        for (let r = 0; r < ringCount; r++) {
          const radius = outerRadius - (r + 0.5) * ringWidth;
          if (radius <= 0) break;
          const color = fgColors[wrapIndex(r + colorOffset, fgColors.length)];
          ctx.strokeStyle = color;
          ctx.lineWidth = ringWidth + 0.5; // slight overlap kills seams
          ctx.beginPath();
          ctx.arc(cx, cy, radius, Math.PI, 2 * Math.PI);
          ctx.stroke();
        }
      }
    }
  },
};
