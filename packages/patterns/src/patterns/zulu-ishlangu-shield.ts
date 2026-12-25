import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'shieldDivisions',
    label: 'Shield Divisions',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    // Width of the central spine (umgxala) that bisects each ox-hide shield, as a fraction of cell width.
    type: 'slider',
    key: 'spine',
    label: 'Spine Width',
    min: 0.04,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.12,
  },
  {
    // Number of horizontal cowhide bands (patches) banding each shield body.
    type: 'slider',
    key: 'bands',
    label: 'Hide Bands',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    // Chance a band carries a contrasting hide spot (cowhide dappling).
    type: 'slider',
    key: 'spotChance',
    label: 'Hide Spots',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
  },
  granularityParam(),
];

/**
 * zulu-ishlangu-shield — Zulu isihlangu war-shield motif: a grid of tall oval ox-hide
 * shields, each bisected by a vertical binding spine (umgxala) and banded with horizontal
 * cowhide patches in alternating palette colors, some dappled with a contrasting hide spot.
 */
// scheme-mode: semantic — bg + all fgColors from palette
export const zuluIshlanguShield: PatternGenerator = {
  name: 'zulu-ishlangu-shield',
  displayName: 'Zulu Ishlangu Shield',
  description: 'Grid of banded ox-hide war shields each split by a vertical binding spine',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const divisions = getParam(options, paramDefs, 'shieldDivisions');
    const spine = getParam(options, paramDefs, 'spine');
    const bands = Math.max(2, Math.round(getParam(options, paramDefs, 'bands')));
    const spotChance = getParam(options, paramDefs, 'spotChance');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / divisions / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const spineW = Math.max(1, cell * spine);
    const shieldW = cell * 0.78;
    const shieldH = cell * 0.92;
    const bandH = shieldH / bands;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        const cxv = x + cell / 2;
        const cyv = y + cell / 2;
        const left = cxv - shieldW / 2;
        const top = cyv - shieldH / 2;

        const aIdx = Math.floor(rand() * fgColors.length);
        const bIdx = Math.floor(rand() * fgColors.length);
        const spineIdx = Math.floor(rand() * fgColors.length);
        const colA = fgColors[aIdx % fgColors.length];
        const colB = fgColors[bIdx % fgColors.length];

        // Clip the shield body to a tall oval, then paint horizontal hide bands within it.
        ctx.save();
        ctx.beginPath();
        ctx.ellipse(cxv, cyv, shieldW / 2, shieldH / 2, 0, 0, Math.PI * 2);
        ctx.clip();

        for (let b = 0; b < bands; b++) {
          // Consume rand() unconditionally for PRNG stability.
          const spotRoll = rand();
          const spotIdx = Math.floor(rand() * fgColors.length);
          const bandY = top + b * bandH;
          ctx.fillStyle = (b & 1) === 0 ? colA : colB;
          ctx.fillRect(left, bandY, shieldW, bandH + 1);

          if (spotRoll < spotChance) {
            ctx.fillStyle = fgColors[spotIdx % fgColors.length];
            const spotR = bandH * 0.3;
            ctx.beginPath();
            ctx.arc(cxv, bandY + bandH / 2, spotR, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.restore();

        // Central binding spine (umgxala) running the full height of the shield.
        ctx.fillStyle = fgColors[spineIdx % fgColors.length];
        ctx.fillRect(cxv - spineW / 2, top, spineW, shieldH);
      }
    }
  },
};
