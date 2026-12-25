import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  randomizeDefaults,
  createNoise2D,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of vertical aurora curtains drawn across the canvas.
  {
    type: 'slider',
    key: 'curtains',
    label: 'Curtains',
    min: 3,
    max: 14,
    step: 1,
    defaultValue: 7,
  },
  // Horizontal wave amplitude of each curtain (fraction of curtain spacing).
  {
    type: 'slider',
    key: 'sway',
    label: 'Sway',
    min: 0,
    max: 1.2,
    step: 0.05,
    defaultValue: 0.5,
  },
  // Glow band thickness as a fraction of curtain spacing.
  {
    type: 'slider',
    key: 'thickness',
    label: 'Thickness',
    min: 0.1,
    max: 1,
    step: 0.05,
    defaultValue: 0.45,
  },
  // B-type granularity — folds into curtain spacing (fewer/wider at higher).
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

/**
 * Aurora Ribbon Glow (static) — vertical noise-warped light curtains.
 *
 * Each curtain is a vertical band whose horizontal center is displaced by a
 * smooth 1D noise walk down the canvas, drawn as a soft additive glow (gradient
 * falloff). Stacked translucent ribbons in shuffled fg colors over a dark sky
 * read as a still aurora. Granularity scales the curtain spacing.
 */
// scheme-mode: semantic — glowing curtains from fg pool over dark bg
export const auroraRibbonGlow: PatternGenerator = {
  name: 'aurora-ribbon-glow',
  displayName: 'Aurora Ribbon Glow',
  description: 'Vertical noise-warped aurora light curtains glowing over a dark sky',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const curtains = getParam(options, paramDefs, 'curtains');
    const sway = getParam(options, paramDefs, 'sway');
    const thickness = getParam(options, paramDefs, 'thickness');
    const granularity = getParam(options, paramDefs, 'granularity');

    const noise = createNoise2D(rand);

    const spacing = (width / curtains) / granularity;
    const bandHalf = Math.max(2, spacing * thickness * 0.5);
    const ampPx = spacing * sway;
    // Vertical sampling step bounded so total samples stay well under width*height.
    const step = Math.max(2, Math.floor(height / 160) + 1);

    const count = Math.ceil(width / spacing) + 2;
    ctx.globalCompositeOperation = 'lighter';

    for (let c = 0; c < count; c++) {
      // Per-curtain phase + color — unconditional rand() draws keep the stream stable.
      const phase = rand() * 1000;
      const color = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
      const baseX = c * spacing + spacing * 0.5;

      for (let y = 0; y < height; y += step) {
        const n = noise(phase, y * 0.004);
        const cxLine = baseX + n * ampPx;
        const left = cxLine - bandHalf;
        const grad = ctx.createLinearGradient(left, 0, cxLine + bandHalf, 0);
        grad.addColorStop(0, withAlpha(color, 0));
        grad.addColorStop(0.5, withAlpha(color, 0.5));
        grad.addColorStop(1, withAlpha(color, 0));
        ctx.fillStyle = grad;
        ctx.fillRect(left, y, bandHalf * 2, step + 1);
      }
    }
    ctx.globalCompositeOperation = 'source-over';
  },
};
