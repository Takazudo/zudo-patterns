import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'barColumns',
    label: 'Bar Columns (Granularity)',
    min: 5,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  {
    // Number of ghosted motion duplicates drawn behind each crisp bar.
    key: 'ghostCount',
    label: 'Ghost Count',
    type: 'slider',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  {
    // Max ghost offset as a multiple of bar width; per-bar depth scales it, so
    // the differing smear lengths read as a near/far parallax field.
    key: 'maxOffset',
    label: 'Max Ghost Offset',
    type: 'slider',
    min: 0.3,
    max: 4,
    step: 0.1,
    defaultValue: 1.8,
  },
  {
    // How fast each successive ghost fades toward the background.
    key: 'fadeRate',
    label: 'Ghost Fade Rate',
    type: 'slider',
    min: 0.3,
    max: 0.95,
    step: 0.05,
    defaultValue: 0.62,
  },
];

/**
 * Motion Ghost Bars — vertical bars of varying height, each repeated as ghosted
 * motion duplicates smeared sideways. A seeded depth per bar sets its ghost
 * offset: near bars smear far (long motion blur), far bars barely double — the
 * frozen-parallax depth cue expressed as differential ghost length. The faint
 * ghosts are painted first, the solid bar last.
 */
// scheme-mode: semantic — bg + bar/ghost colors from fg pool
export const motionGhostBars: PatternGenerator = {
  name: 'motion-ghost-bars',
  displayName: 'Motion Ghost Bars',
  description: 'Vertical bars with sideways-smeared ghost duplicates of differing length — a frozen parallax depth field',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const barColumns = Math.max(2, Math.round(getParam(options, paramDefs, 'barColumns')));
    const ghostCount = Math.max(1, Math.round(getParam(options, paramDefs, 'ghostCount')));
    const maxOffset = getParam(options, paramDefs, 'maxOffset');
    const fadeRate = getParam(options, paramDefs, 'fadeRate');

    const barW = Math.max(width, height) / barColumns;
    const cols = Math.ceil(width / barW) + 4;
    const fillW = barW * 0.6;

    const { ox } = centeredGridOrigin(width, height, barW);

    for (let col = -2; col < cols; col++) {
      const x = col * barW + ox + (barW - fillW) / 2;

      // Consume rand() UNCONDITIONALLY — depth, height fraction, vertical offset, direction, color.
      const depth = rand(); // smear length
      const hFrac = 0.3 + rand() * 0.7; // bar height as fraction of canvas
      const yOff = rand() * (height * (1 - hFrac));
      const dir = rand() < 0.5 ? -1 : 1; // smear left or right
      const colorIdx = Math.floor(rand() * fgColors.length);

      if (x < -barW || x > width + barW) continue;

      const color = fgColors[colorIdx % fgColors.length];
      const barH = height * hFrac;
      const offset = barW * maxOffset * depth * dir;

      // Faint ghosts first, solid bar last (back-to-front).
      for (let g = ghostCount; g >= 1; g--) {
        const frac = g / ghostCount;
        const gx = x - offset * frac;
        const alpha = Math.pow(fadeRate, g);
        ctx.fillStyle = withAlpha(color, alpha);
        ctx.fillRect(gx, yOff, fillW, barH);
      }
      ctx.fillStyle = color;
      ctx.fillRect(x, yOff, fillW, barH);
    }
  },
};
