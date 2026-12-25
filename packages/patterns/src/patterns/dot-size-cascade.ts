import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellCount',
    label: 'Cell Count',
    min: 6,
    max: 36,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'waveLength',
    label: 'Cascade Wavelength',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'amplitude',
    label: 'Size Amplitude',
    min: 0.1,
    max: 1,
    step: 0.05,
    defaultValue: 0.8,
  },
  {
    type: 'slider',
    key: 'slope',
    label: 'Diagonal Slope',
    min: 0,
    max: 2,
    step: 0.1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * Dot Size Cascade — a dot grid whose diameter pulses with a sinusoidal cascade
 * that sweeps diagonally across the grid, like rolling waves of dot size.
 */
// scheme-mode: semantic — bg + cascading dots from fg pool
export const dotSizeCascade: PatternGenerator = {
  name: 'dot-size-cascade',
  displayName: 'Dot Size Cascade',
  description: 'Dot grid whose sizes pulse in a sinusoidal cascade sweeping diagonally',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cellCount = getParam(options, paramDefs, 'cellCount');
    const waveLength = getParam(options, paramDefs, 'waveLength');
    const amplitude = getParam(options, paramDefs, 'amplitude');
    const slope = getParam(options, paramDefs, 'slope');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / cellCount / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const maxR = cell / 2;

    // Guaranteed central dot.
    ctx.fillStyle = fgColors[0];
    ctx.beginPath();
    ctx.arc(width / 2, height / 2, Math.max(1, maxR * 0.6), 0, Math.PI * 2);
    ctx.fill();

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        const colorPick = rand();
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        // Diagonal phase sweep: combine col and row by slope.
        const phase = (col + row * slope) / waveLength;
        const wave = (Math.sin(phase * Math.PI * 2) + 1) / 2; // 0..1
        const r = maxR * (1 - amplitude * 0.5 + wave * amplitude * 0.5);
        if (r < 0.4) continue;

        const idx = Math.floor(colorPick * fgColors.length) % fgColors.length;
        ctx.fillStyle = fgColors[idx];
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
