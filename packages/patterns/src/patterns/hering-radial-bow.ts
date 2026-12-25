import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
  // Number of radial spokes emanating from the center (before granularity fold).
  { type: 'slider', key: 'spokes', label: 'Spoke Count', min: 16, max: 120, step: 2, defaultValue: 48 },
  // Number of straight horizontal test lines overlaid on the radial fan.
  { type: 'slider', key: 'testLines', label: 'Test Lines', min: 2, max: 16, step: 1, defaultValue: 7 },
  // Weight of the straight test lines in px.
  { type: 'slider', key: 'lineWeight', label: 'Line Weight', min: 1, max: 8, step: 0.5, defaultValue: 3 },
];

/**
 * Hering radial bow — a fan of radial spokes from the center with straight
 * horizontal lines laid over it. Against the converging spokes the straight
 * lines appear to bow outward (the Hering illusion).
 */
// scheme-mode: minimal-2
export const heringRadialBow: PatternGenerator = {
  name: 'hering-radial-bow',
  displayName: 'Hering Radial Bow',
  description: 'Radial spoke fan with straight lines that appear to bow (Hering illusion)',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const spokes = Math.max(8, Math.round(getParam(options, paramDefs, 'spokes') * granularity));
    const testLines = Math.round(getParam(options, paramDefs, 'testLines'));
    const lineWeight = getParam(options, paramDefs, 'lineWeight');

    const spokeIdx = Math.floor(rand() * fgColors.length);
    const lineIdx = (spokeIdx + 1 + Math.floor(rand() * (fgColors.length - 1))) % fgColors.length;
    const spokeCol = fgColors[spokeIdx];
    const lineCol = fgColors[lineIdx];

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height);

    // Radial spokes.
    ctx.strokeStyle = spokeCol;
    ctx.lineWidth = Math.max(1, maxR / spokes / 6);
    for (let s = 0; s < spokes; s++) {
      const a = (s / spokes) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(a) * maxR, cy + Math.sin(a) * maxR);
      ctx.stroke();
    }

    // Straight horizontal test lines.
    ctx.strokeStyle = lineCol;
    ctx.lineWidth = lineWeight;
    for (let i = 0; i < testLines; i++) {
      const y = ((i + 1) / (testLines + 1)) * height;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
  },
};
