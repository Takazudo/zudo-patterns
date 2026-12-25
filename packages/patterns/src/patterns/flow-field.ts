import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

// Modulatable Params audit (pgen#2190, flow-a): all four sliders modulatable.
//   - noiseScale   → 'smooth'     (float step; A-type granularity-via-relabel, no
//     `granularity:true` flag, so NOT the 'granularity' profile)
//   - lineCount    → 'structural' (int step; key contains 'count', heuristic-correct)
//   - stepsPerLine → 'stepped'    (int step; per-line integration length, not a
//     layout re-seed — the line start positions are seeded independently)
//   - lineWidth    → 'smooth'     (float step)
const paramDefs: ParamDef[] = [
  { key: 'noiseScale', label: 'Noise Scale (Granularity)', type: 'slider', min: 0.001, max: 0.01, step: 0.001, defaultValue: 0.003 },
  { key: 'lineCount', label: 'Line Count', type: 'slider', min: 500, max: 5000, step: 100, defaultValue: 2000 },
  { key: 'stepsPerLine', label: 'Steps per Line', type: 'slider', min: 5, max: 500, step: 5, defaultValue: 120 },
  { key: 'lineWidth', label: 'Line Width', type: 'slider', min: 0.3, max: 3, step: 0.1, defaultValue: 1 },
  // Step length divisor — hardcoded-const: min(w,h)/600, floor 2px. Controls
  // integration step smoothness. Higher value → shorter steps → smoother curves.
  { key: 'stepDivisor', label: 'Step Smoothness', type: 'slider', min: 150, max: 1200, step: 50, defaultValue: 600, advanced: true },
  // Per-line alpha base — hardcoded-const: 0.3 base + 0.5 spread (range 0.3..0.8).
  // Exposed as alphaBase and alphaSpread sliders for direct control.
  { key: 'alphaBase', label: 'Alpha Min', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.3, advanced: true },
  { key: 'alphaSpread', label: 'Alpha Spread', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.5, advanced: true },
];

/**
 * Flow Field pattern — Perlin/simplex noise-driven flow field.
 * Thousands of small line segments follow noise-derived angles across the canvas,
 * creating wind current or hair strand visuals.
 */
// scheme-mode: semantic — bg + curl-noise particle trails from fg pool
export const flowField: PatternGenerator = {
  name: 'flow-field',
  displayName: 'Flow Field',
  description: 'Noise-driven flow field with streaming particle lines',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const noise = createNoise2D(rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const noiseScale = getParam(options, paramDefs, 'noiseScale');
    // Granularity Root Point (A-type `noiseScale`): anchor the noise sampling
    // domain about the canvas center instead of the top-left. baseNoiseScale is
    // the slider's default; the recenter is a no-op when noiseScale == default.
    const BASE_NOISE_SCALE = 0.003;
    const gcx = width / 2;
    const gcy = height / 2;
    const lineCount = getParam(options, paramDefs, 'lineCount');
    const stepDivisor = getParam(options, paramDefs, 'stepDivisor');
    const stepLength = Math.max(2, Math.min(width, height) / stepDivisor);
    const stepsPerLine = getParam(options, paramDefs, 'stepsPerLine');
    const maxLineWidth = getParam(options, paramDefs, 'lineWidth');
    const alphaBase = getParam(options, paramDefs, 'alphaBase');
    const alphaSpread = getParam(options, paramDefs, 'alphaSpread');

    ctx.lineCap = 'round';

    for (let i = 0; i < lineCount; i++) {
      let x = rand() * width;
      let y = rand() * height;

      const colorIndex = Math.floor(rand() * fgColors.length);
      const color = fgColors[colorIndex];
      const alpha = alphaBase + rand() * alphaSpread;
      const lineWidth = 0.5 + rand() * maxLineWidth;

      ctx.strokeStyle = withAlpha(color, alpha);
      ctx.lineWidth = lineWidth;
      ctx.beginPath();
      ctx.moveTo(x, y);

      for (let s = 0; s < stepsPerLine; s++) {
        const angle =
          noise(
            (x - gcx) * noiseScale + gcx * BASE_NOISE_SCALE,
            (y - gcy) * noiseScale + gcy * BASE_NOISE_SCALE,
          ) *
          Math.PI *
          2;
        x += Math.cos(angle) * stepLength;
        y += Math.sin(angle) * stepLength;

        // Stop if out of bounds
        if (x < 0 || x > width || y < 0 || y > height) break;

        ctx.lineTo(x, y);
      }

      ctx.stroke();
    }
  },
};
