import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'beadDivisions',
    label: 'Bead Divisions',
    min: 8,
    max: 36,
    step: 1,
    defaultValue: 20,
  },
  {
    // Bead radius relative to the grid cell (beads nearly touch on a tight corset).
    type: 'slider',
    key: 'beadSize',
    label: 'Bead Size',
    min: 0.25,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.42,
  },
  {
    // Period (in bead rows) of the colored horizontal band stripes.
    type: 'slider',
    key: 'bandPeriod',
    label: 'Band Period',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * dinka-beaded-corset — Dinka beaded corset (maluk): a dense grid of round glass beads
 * organized into horizontal colored bands, each band a fixed palette color with the
 * bead rows half-dropped so the spheres nest like the strung rows of a beaded bodice.
 */
// scheme-mode: semantic — bg + all fgColors from palette
export const dinkaBeadedCorset: PatternGenerator = {
  name: 'dinka-beaded-corset',
  displayName: 'Dinka Beaded Corset',
  description: 'Dense half-dropped bead grid grouped into horizontal colored bands',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const divisions = getParam(options, paramDefs, 'beadDivisions');
    const beadSize = getParam(options, paramDefs, 'beadSize');
    const bandPeriod = Math.max(1, Math.round(getParam(options, paramDefs, 'bandPeriod')));
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / divisions / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const r = cell * beadSize;

    // Pre-pick one palette color per band so a band reads as a uniform stripe.
    // Bounded to row count (well under width*height).
    const bandColors: string[] = [];
    for (let row = -2; row < rows; row++) {
      if (((row + 1000) % bandPeriod) === 0) {
        bandColors[row + 2] = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
      }
      // carry-forward handled at draw time
    }

    for (let row = -2; row < rows; row++) {
      const bandIndex = Math.floor((row + 1000) / bandPeriod);
      const colorIdx = ((bandIndex % fgColors.length) + fgColors.length) % fgColors.length;
      const accentIdx = Math.floor(rand() * fgColors.length);
      const accentRoll = rand();
      const beadColor = fgColors[colorIdx];

      const y = row * cell + oy + cell / 2;
      if (y < -cell || y > height + cell) continue;

      const drop = (row & 1) === 0 ? 0 : cell / 2;
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox + cell / 2 + drop;
        if (x < -cell || x > width + cell) continue;

        // Occasional accent bead breaks the band rhythm.
        ctx.fillStyle = accentRoll < 0.08 ? fgColors[accentIdx % fgColors.length] : beadColor;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    void bandColors;
  },
};
