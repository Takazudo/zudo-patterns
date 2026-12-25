import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'panelDivisions',
    label: 'Panel Divisions',
    min: 3,
    max: 14,
    step: 1,
    defaultValue: 6,
  },
  {
    // Black keyline width (Ndebele wall-art outlines every shape in bold black).
    type: 'slider',
    key: 'outline',
    label: 'Outline Weight',
    min: 0,
    max: 0.18,
    step: 0.01,
    defaultValue: 0.08,
  },
  {
    // Nesting depth of the chevron — concentric V layers inside each panel.
    type: 'slider',
    key: 'layers',
    label: 'Chevron Layers',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * ndebele-chevron-panels — Ndebele house-painting panels: a grid of square panels each
 * filled with bold nested chevrons in flat saturated colors, every shape ringed by a
 * heavy outline keyline so the geometry reads with hard-edged graphic clarity.
 */
// scheme-mode: semantic — bg + all fgColors from palette
export const ndebeleChevronPanels: PatternGenerator = {
  name: 'ndebele-chevron-panels',
  displayName: 'Ndebele Chevron Panels',
  description: 'Outlined grid panels of bold nested chevrons in flat saturated colors',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const divisions = getParam(options, paramDefs, 'panelDivisions');
    const outline = getParam(options, paramDefs, 'outline');
    const layers = Math.max(1, Math.round(getParam(options, paramDefs, 'layers')));
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / divisions / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const lineW = Math.max(1, cell * outline);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        const fillIdx = Math.floor(rand() * fgColors.length);
        const chevIdx = Math.floor(rand() * fgColors.length);
        const flip = rand() < 0.5;

        // Panel background.
        ctx.fillStyle = fgColors[fillIdx % fgColors.length];
        ctx.fillRect(x, y, cell, cell);

        // Nested chevrons drawn as stroked V's pointing up (or down when flipped).
        ctx.strokeStyle = fgColors[chevIdx % fgColors.length];
        ctx.lineWidth = lineW;
        ctx.lineJoin = 'miter';
        for (let l = 0; l < layers; l++) {
          const inset = ((l + 1) / (layers + 1)) * cell;
          const apexY = flip ? y + cell - inset : y + inset;
          const baseY = flip ? y + inset : y + cell - inset;
          ctx.beginPath();
          ctx.moveTo(x, baseY);
          ctx.lineTo(x + cell / 2, apexY);
          ctx.lineTo(x + cell, baseY);
          ctx.stroke();
        }
      }
    }
  },
};
