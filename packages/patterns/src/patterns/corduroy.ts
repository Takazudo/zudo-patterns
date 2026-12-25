import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'ribContrast',
    label: 'Rib Contrast',
    min: 0.1,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.4,
  },
  {
    type: 'slider',
    key: 'ribSteps',
    label: 'Shading Steps',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  {
    // Number of ribs per color group (hardcoded-const was 6).
    type: 'slider',
    key: 'ribsPerColor',
    label: 'Ribs Per Color',
    min: 1,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  colorOffsetParam(),
];

/**
 * Corduroy — fine vertical ribbed corduroy texture. Tight vertical ribs are
 * shaded with a soft rounded gradient (dark in the valleys between ribs, bright
 * along each rib crest), and each rib group cycles through a palette color.
 */
// scheme-mode: semantic
export const corduroy: PatternGenerator = {
  name: 'corduroy',
  displayName: 'Corduroy',
  description: 'Fine vertical ribbed corduroy texture with soft inter-rib shading',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const { width, height, rand } = options;

    const g = getParam(options, paramDefs, 'granularity');
    const ribContrast = getParam(options, paramDefs, 'ribContrast');
    const ribSteps = Math.round(getParam(options, paramDefs, 'ribSteps'));
    const ribsPerColor = Math.round(getParam(options, paramDefs, 'ribsPerColor'));
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    // Fine ribs: small base width. Cycle palette color every few ribs.
    const ribWidth = 7 / g;
    const subWidth = ribWidth / ribSteps;

    const ribCount = Math.ceil(width / ribWidth) + 4;

    // Anchor rib grid about the canvas center — see pattern-spec §"Granularity Root Point".
    const { ox } = centeredGridOrigin(width, height, ribWidth);

    for (let r = -2; r < ribCount; r++) {
      const colorIdx = wrapIndex(Math.floor(r / ribsPerColor) + colorOffset, fgColors.length);
      const base = fgColors[colorIdx];
      // Consume rand unconditionally; tiny per-rib brightness variation.
      const variation = (rand() * 2 - 1) * 0.06;
      const x0 = r * ribWidth + ox;

      for (let s = 0; s < ribSteps; s++) {
        // u across the rib; crest at center (round shading).
        const u = (s + 0.5) / ribSteps;
        const crest = Math.sin(u * Math.PI); // 0 at valleys, 1 at crest
        let color: string;
        if (crest >= 0.5) {
          color = lighten(base, (crest - 0.5) * 2 * ribContrast * 0.7 + variation);
        } else {
          color = darken(base, 1 - (0.5 - crest) * 2 * ribContrast);
        }
        ctx.fillStyle = color;
        ctx.fillRect(x0 + s * subWidth, 0, subWidth + 1, height);
      }
    }
  },
};
