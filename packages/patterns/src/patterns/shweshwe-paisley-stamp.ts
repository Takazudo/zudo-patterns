import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'stampDivisions',
    label: 'Stamp Divisions',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  {
    // Radius of the central rosette dot ring relative to the cell.
    type: 'slider',
    key: 'rosette',
    label: 'Rosette Size',
    min: 0.1,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.28,
  },
  {
    // Number of petal teardrops radiating around each discharge-print stamp.
    type: 'slider',
    key: 'petals',
    label: 'Petal Count',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 8,
  },
  granularityParam(),
];

/**
 * shweshwe-paisley-stamp — South-African shweshwe discharge-print cloth: a grid of
 * intricate stamped rosettes, each a ring of small teardrop petals around a central
 * dot, on a half-drop offset grid so the fine geometric florets tessellate.
 */
// scheme-mode: semantic — bg + all fgColors from palette
export const shweshwePaisleyStamp: PatternGenerator = {
  name: 'shweshwe-paisley-stamp',
  displayName: 'Shweshwe Paisley Stamp',
  description: 'Discharge-print rosette stamps of teardrop petals on a half-drop grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const divisions = getParam(options, paramDefs, 'stampDivisions');
    const rosette = getParam(options, paramDefs, 'rosette');
    const petals = Math.max(4, Math.round(getParam(options, paramDefs, 'petals')));
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / divisions / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const r = cell * rosette;
    const petalR = cell * 0.085;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Half-drop offset on odd rows.
        const drop = (row & 1) === 0 ? 0 : cell / 2;
        const cx = col * cell + ox + cell / 2 + drop;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) {
          rand();
          rand();
          continue;
        }

        const dotIdx = Math.floor(rand() * fgColors.length);
        const petalIdx = Math.floor(rand() * fgColors.length);
        const dotColor = fgColors[dotIdx % fgColors.length];
        const petalColor = fgColors[petalIdx % fgColors.length];

        // Ring of teardrop petals.
        ctx.fillStyle = petalColor;
        for (let p = 0; p < petals; p++) {
          const a = (p / petals) * Math.PI * 2;
          const px = cx + Math.cos(a) * r;
          const py = cy + Math.sin(a) * r;
          ctx.beginPath();
          ctx.arc(px, py, petalR, 0, Math.PI * 2);
          ctx.fill();
        }

        // Central rosette dot.
        ctx.fillStyle = dotColor;
        ctx.beginPath();
        ctx.arc(cx, cy, r * 0.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
