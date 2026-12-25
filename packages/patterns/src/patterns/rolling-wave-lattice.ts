import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of horizontal wave lines down the canvas at granularity 1.
  { type: 'slider', key: 'hLines', label: 'Horizontal Lines', min: 4, max: 16, step: 1, defaultValue: 8 },
  // Number of vertical wave lines across the canvas at granularity 1.
  { type: 'slider', key: 'vLines', label: 'Vertical Lines', min: 4, max: 16, step: 1, defaultValue: 8 },
  // Wave amplitude as a fraction of line spacing.
  { type: 'slider', key: 'amplitude', label: 'Amplitude', min: 0.1, max: 0.7, step: 0.02, defaultValue: 0.35 },
  // Stroke width of the lattice lines in px.
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 1, max: 4, step: 0.5, defaultValue: 2 },
  // Granularity scales the lattice spacing (tiling).
  granularityParam({ label: 'Lattice Spacing' }),
];

/**
 * Rolling Wave Lattice — a woven net of sine waves running both horizontally and
 * vertically, the crossings forming a rolling-wave lattice.
 */
// scheme-mode: semantic — bg + two fg lattice colors
export const rollingWaveLattice: PatternGenerator = {
  name: 'rolling-wave-lattice',
  displayName: 'Rolling Wave Lattice',
  description: 'A woven net of horizontal and vertical sine waves',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const hLines = Math.round(getParam(options, paramDefs, 'hLines'));
    const vLines = Math.round(getParam(options, paramDefs, 'vLines'));
    const amplitude = getParam(options, paramDefs, 'amplitude');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);
    ctx.lineWidth = lineWidth;

    const hSpacing = (height / hLines) * granularity;
    const vSpacing = (width / vLines) * granularity;
    const hAmp = hSpacing * amplitude;
    const vAmp = vSpacing * amplitude;
    const step = Math.max(2, Math.floor(Math.max(width, height) / 160));
    const omegaX = (2 * Math.PI * 2.5) / Math.max(1, width);
    const omegaY = (2 * Math.PI * 2.5) / Math.max(1, height);

    const hRows = Math.ceil(height / hSpacing) + 4;
    const vCols = Math.ceil(width / vSpacing) + 4;

    ctx.strokeStyle = fgColors[pick % fgColors.length];
    for (let row = -2; row < hRows; row++) {
      const baseY = row * hSpacing;
      ctx.beginPath();
      for (let x = -step; x <= width + step; x += step) {
        const y = baseY + Math.sin(x * omegaX + row) * hAmp;
        if (x === -step) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    ctx.strokeStyle = fgColors[(pick + 3) % fgColors.length];
    for (let col = -2; col < vCols; col++) {
      const baseX = col * vSpacing;
      ctx.beginPath();
      for (let y = -step; y <= height + step; y += step) {
        const x = baseX + Math.sin(y * omegaY + col) * vAmp;
        if (y === -step) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
