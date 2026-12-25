import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'density',
    label: 'Density',
    type: 'slider',
    min: 0.3,
    max: 2,
    step: 0.05,
    defaultValue: 1,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales squiggle size.
  granularityParam(),
  {
    // Squiggle length as fraction of cell size (squiggles.ts:43).
    key: 'lengthRatio',
    label: 'Length',
    type: 'slider',
    min: 0.2,
    max: 1.2,
    step: 0.05,
    defaultValue: 0.7,
  },
  {
    // Stroke thickness as fraction of cell size (squiggles.ts:44).
    key: 'thickness',
    label: 'Thickness',
    type: 'slider',
    min: 0.02,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.08,
  },
  {
    // Wave amplitude as fraction of squiggle length (squiggles.ts:65).
    key: 'waveAmplitude',
    label: 'Wave Amplitude',
    type: 'slider',
    min: 0,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.22,
  },
  {
    // Position jitter strength as fraction of cell size (squiggles.ts:55-56).
    key: 'scatter',
    label: 'Scatter',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.8,
    advanced: true,
  },
  {
    // Wave frequency: number of sine half-cycles per squiggle
    // (squiggles.ts:81: sin(t * PI * freq) — default PI*3 = 1.5 full cycles).
    key: 'waveFrequency',
    label: 'Wave Frequency',
    type: 'slider',
    min: 0.5,
    max: 5,
    step: 0.5,
    defaultValue: 3,
    advanced: true,
  },
];

/**
 * Squiggles: short wavy (sine) strokes scattered at random angles. Each squiggle
 * is a small multi-segment sine curve drawn in a foreground color, rotated about
 * its center.
 */
// scheme-mode: semantic — bg + wavy squiggle strokes from fg pool
export const squiggles: PatternGenerator = {
  name: 'squiggles',
  displayName: 'Squiggles',
  description: 'Scattered short wavy strokes at random angles',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const density = getParam(options, paramDefs, 'density');
    const lengthRatio = getParam(options, paramDefs, 'lengthRatio');
    const thickness = getParam(options, paramDefs, 'thickness');
    const waveAmplitude = getParam(options, paramDefs, 'waveAmplitude');
    const scatter = getParam(options, paramDefs, 'scatter');
    const waveFrequency = getParam(options, paramDefs, 'waveFrequency');

    const cell = (26 / Math.sqrt(density)) * granularity;
    const baseLen = cell * lengthRatio;
    const strokeW = Math.max(1, cell * thickness);
    const segments = 12;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const jx = (rand() - 0.5) * cell * scatter;
        const jy = (rand() - 0.5) * cell * scatter;
        const angle = rand() * Math.PI * 2;
        // Wobble min is fixed at 0.6 for length, 0.5 for amplitude.
        const lenWobble = 0.6 + rand() * 0.8;
        const ampWobble = 0.5 + rand() * 0.8;
        const colorIdx = Math.floor(rand() * fgColors.length);

        const cx = col * cell + cell / 2 + jx;
        const cy = row * cell + cell / 2 + jy;
        const len = baseLen * lenWobble;
        const amp = len * waveAmplitude * ampWobble;

        const reach = len / 2 + amp + strokeW;
        if (cx < -reach || cx > width + reach || cy < -reach || cy > height + reach) continue;
        if (len < 1) continue;

        const cosA = Math.cos(angle);
        const sinA = Math.sin(angle);

        ctx.strokeStyle = fgColors[Math.min(colorIdx, fgColors.length - 1)];
        ctx.lineWidth = strokeW;
        ctx.beginPath();
        for (let i = 0; i <= segments; i++) {
          const t = i / segments;
          // Local space: x runs along the squiggle, y is the sine wobble.
          // waveFrequency replaces the hardcoded PI*3 factor (squiggles.ts:81).
          const lx = (t - 0.5) * len;
          const ly = Math.sin(t * Math.PI * waveFrequency) * amp;
          const px = cx + lx * cosA - ly * sinA;
          const py = cy + lx * sinA + ly * cosA;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
    }
  },
};
