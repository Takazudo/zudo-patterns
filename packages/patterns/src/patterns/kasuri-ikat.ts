import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Weave Density',
    min: 6,
    max: 28,
    step: 1,
    defaultValue: 14,
  },
  {
    // Fraction of cells that carry a dyed (filled) thread mark vs. left as ground.
    key: 'dyeCoverage',
    label: 'Dye Coverage',
    type: 'slider',
    min: 0.2,
    max: 0.9,
    step: 0.02,
    defaultValue: 0.55,
  },
  {
    // How far each ikat mark feathers/blurs along its thread — the signature
    // resist-dye "halo" that makes kasuri marks look smeared at the edges.
    key: 'featherSteps',
    label: 'Feather Steps',
    type: 'slider',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    // Per-seed sideways skip of the dye mark within its cell — the misregistered
    // warp/weft offset that gives ikat its hand-bound shimmer.
    key: 'slip',
    label: 'Thread Slip',
    type: 'slider',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.18,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Kasuri (ikat) — resist-dyed warp/weft textile where each thread is bound and
 * dyed before weaving, so the woven marks land slightly out of register and
 * feather into soft, smeared cross-shaped flecks. Rendered as a grid of dyed
 * thread-segments whose ends fade toward the ground, recreating the blurred
 * edge that distinguishes ikat from a crisp printed check.
 */
// scheme-mode: semantic — bg + feathered ikat marks from fg pool
export const kasuriIkat: PatternGenerator = {
  name: 'kasuri-ikat',
  displayName: 'Kasuri Ikat',
  description:
    'Resist-dyed ikat weave of softly feathered cross flecks that land slightly out of register, mimicking hand-bound kasuri thread dyeing',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const dyeCoverage = getParam(options, paramDefs, 'dyeCoverage');
    const featherSteps = Math.max(1, Math.round(getParam(options, paramDefs, 'featherSteps')));
    const slip = getParam(options, paramDefs, 'slip');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const armHalf = cell * 0.42;
    const armThick = Math.max(1, cell * 0.22);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;

        // Consume rand draws unconditionally to keep the PRNG sequence stable.
        const dyeRoll = rand();
        const colorRoll = rand();
        const slipRoll = rand() * 2 - 1;

        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        if (dyeRoll > dyeCoverage) continue;

        const color = fgColors[Math.floor(colorRoll * fgColors.length) % fgColors.length];
        const sx = slipRoll * slip * cell;

        // Draw a feathered cross fleck: horizontal + vertical arms whose ends
        // fade toward the ground, layered from faint outer to solid core.
        for (let f = featherSteps; f >= 1; f--) {
          const t = f / featherSteps;
          const alpha = 1 - (t - 1 / featherSteps) * 0.85;
          ctx.globalAlpha = Math.max(0.12, Math.min(1, alpha));
          ctx.fillStyle = color;
          const ah = armHalf * t;
          // horizontal arm
          ctx.fillRect(cx - ah + sx, cy - armThick / 2, ah * 2, armThick);
          // vertical arm
          ctx.fillRect(cx - armThick / 2 + sx, cy - ah, armThick, ah * 2);
        }
        ctx.globalAlpha = 1;
      }
    }
  },
};
