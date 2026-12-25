import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
  // Base grid spacing in px (before granularity fold).
  { type: 'slider', key: 'spacing', label: 'Grid Spacing', min: 20, max: 72, step: 2, defaultValue: 40 },
  // Size of the gap left at each intersection (Ehrenstein illusory disc radius).
  { type: 'slider', key: 'gap', label: 'Center Gap', min: 2, max: 18, step: 1, defaultValue: 8 },
  // Stroke weight of the radial spokes.
  { type: 'slider', key: 'lineWeight', label: 'Line Weight', min: 1, max: 6, step: 0.5, defaultValue: 2.5 },
];

/**
 * Ehrenstein cross grid — short radial line segments arranged in a grid with a
 * clean circular gap at each intersection. The gaps appear as faint bright
 * discs that are not actually drawn (the Ehrenstein illusion).
 */
// scheme-mode: semantic — bg + spoke color from fg pool
export const ehrensteinCrossGrid: PatternGenerator = {
  name: 'ehrenstein-cross-grid',
  displayName: 'Ehrenstein Cross Grid',
  description: 'Grid of radial line segments with circular gaps that read as illusory discs',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = getParam(options, paramDefs, 'spacing') / granularity;
    const gap = getParam(options, paramDefs, 'gap');
    const lineWeight = getParam(options, paramDefs, 'lineWeight');

    const spokeIdx = Math.floor(rand() * fgColors.length);
    ctx.strokeStyle = fgColors[spokeIdx];
    ctx.lineWidth = lineWeight;
    ctx.lineCap = 'round';

    const cols = Math.ceil(width / spacing) + 4;
    const rows = Math.ceil(height / spacing) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, spacing);
    const reach = spacing / 2;

    for (let row = -2; row < rows; row++) {
      const y = row * spacing + oy;
      if (y < -spacing || y > height + spacing) continue;
      for (let col = -2; col < cols; col++) {
        const x = col * spacing + ox;
        if (x < -spacing || x > width + spacing) continue;
        // Four spokes (up/down/left/right) each starting outside the gap, ending short of the neighbor.
        // Up
        ctx.beginPath();
        ctx.moveTo(x, y - gap);
        ctx.lineTo(x, y - reach);
        ctx.stroke();
        // Down
        ctx.beginPath();
        ctx.moveTo(x, y + gap);
        ctx.lineTo(x, y + reach);
        ctx.stroke();
        // Left
        ctx.beginPath();
        ctx.moveTo(x - gap, y);
        ctx.lineTo(x - reach, y);
        ctx.stroke();
        // Right
        ctx.beginPath();
        ctx.moveTo(x + gap, y);
        ctx.lineTo(x + reach, y);
        ctx.stroke();
      }
    }
  },
};
