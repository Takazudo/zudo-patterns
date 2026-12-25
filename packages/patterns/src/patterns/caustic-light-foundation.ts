import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ripples',
    label: 'Ripple Count',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'sharpness',
    label: 'Caustic Sharpness',
    min: 1,
    max: 6,
    step: 0.1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'waveScale',
    label: 'Wave Scale',
    min: 2,
    max: 14,
    step: 0.2,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'cells',
    label: 'Field Resolution',
    min: 24,
    max: 110,
    step: 1,
    defaultValue: 72,
  },
  // Granularity scales the wave frequency about canvas center (finer/coarser net).
  granularityParam({ label: 'Caustic Granularity' }),
];

/**
 * Caustic Light Foundation — an underwater caustic light net. Several radial
 * sine waves interfere to form a rippling web of bright ridges, raised to a
 * sharpness power so the light pools into thin glowing veins of caustics over a
 * tinted base. A soft, full-canvas atmospheric pool-of-light foundation.
 */
// scheme-mode: semantic — base tint + interfering caustic light from fg palette
export const causticLightFoundation: PatternGenerator = {
  name: 'caustic-light-foundation',
  displayName: 'Caustic Light Foundation',
  description:
    'Foundation wash of underwater caustic light — interfering radial ripples pool into a thin glowing net of light veins over a soft full-canvas base field.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const ripples = Math.max(2, Math.round(getParam(options, paramDefs, 'ripples')));
    const sharpness = getParam(options, paramDefs, 'sharpness');
    const waveScale = getParam(options, paramDefs, 'waveScale');
    const baseCells = Math.max(8, Math.round(getParam(options, paramDefs, 'cells')));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Base water tint; consume rand() unconditionally.
    const baseIdx = Math.floor(rand() * fgColors.length);
    const baseColor = fgColors[baseIdx % fgColors.length];
    const lightIdx = Math.floor(rand() * fgColors.length);
    const lightColor = fgColors[(lightIdx + 1) % fgColors.length];

    // Build ripple sources with random emitters and phases (stable rand draws).
    type Source = { x: number; y: number; phase: number; freq: number };
    const sources: Source[] = [];
    for (let i = 0; i < ripples; i++) {
      const ex = rand();
      const ey = rand();
      const phase = rand() * Math.PI * 2;
      const freq = 0.6 + rand() * 0.9;
      sources.push({ x: ex, y: ey, phase, freq });
    }

    const cells = Math.max(8, Math.round(baseCells));
    const cw = width / cells;
    const ch = height / cells;
    const minDim = Math.min(width, height);
    const cxw = width / 2;
    const cyw = height / 2;
    const waveFreq = (waveScale * granularity) / minDim;

    for (let cy = 0; cy < cells; cy++) {
      for (let cx = 0; cx < cells; cx++) {
        const px = (cx + 0.5) * cw;
        const py = (cy + 0.5) * ch;

        // Sum interfering radial sine waves from each emitter.
        let sum = 0;
        for (const s of sources) {
          // Center-rooted distance so granularity grows symmetrically.
          const dx = (px - cxw) - (s.x - 0.5) * width;
          const dy = (py - cyw) - (s.y - 0.5) * height;
          const dist = Math.hypot(dx, dy);
          sum += Math.sin(dist * waveFreq * s.freq * Math.PI * 2 + s.phase);
        }
        // Normalize interference to [0,1], then sharpen into caustic veins.
        const norm = 0.5 + sum / (ripples * 2);
        const intensity = Math.pow(Math.max(0, norm), sharpness);

        const color = lerpColor(baseColor, lightColor, Math.min(1, intensity));
        ctx.fillStyle = color;
        ctx.fillRect(
          Math.floor(cx * cw),
          Math.floor(cy * ch),
          Math.ceil(cw) + 1,
          Math.ceil(ch) + 1,
        );
      }
    }
  },
};
