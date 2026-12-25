import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'seedCount',
    label: 'Cell Count',
    min: 8,
    max: 28,
    step: 1,
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'pulseDepth',
    label: 'Pulse Depth',
    min: 0.2,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.55,
  },
  granularityParam(),
];

/**
 * cell-pulse — a fixed Voronoi cell mosaic whose cells breathe in brightness.
 * Each cell pulses light↔dark with its own phase offset, so the field looks
 * like a sheet of bioluminescent cells flickering out of sync.
 *
 * Motion: brightness = base · (1 + depth·sin(phase + cellPhase)). phase runs one
 * full cycle per 4s loop so t=0 ≡ t=4s (and t=2s is the anti-phase mid-frame).
 * Cell positions are fixed (rand only) — only the per-cell brightness is
 * time-driven.
 */
// scheme-mode: indexed — each cell takes a fgColor then modulates its luminance
export const cellPulse: PatternGenerator = {
  name: 'cell-pulse',
  displayName: 'Cell Pulse',
  description: 'A static Voronoi cell field where every cell breathes between dark and bright on its own phase, like a sheet of bioluminescent cells flickering out of step',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternColors(options);

    const { width, height, rand } = options;
    const seedCount = Math.round(getParam(options, paramDefs, 'seedCount'));
    const pulseDepth = getParam(options, paramDefs, 'pulseDepth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, 1);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    type Seed = { x: number; y: number; ph: number; color: [number, number, number] };
    const seeds: Seed[] = [];
    for (let i = 0; i < seedCount; i++) {
      seeds.push({
        x: rand() * width,
        y: rand() * height,
        ph: rand() * Math.PI * 2,
        color: hexToRgb(palette[i % palette.length]),
      });
    }

    // Granularity scales sampling coarseness: higher granularity = finer step.
    const step = Math.max(1, Math.round(3 / granularity));
    const img = ctx.createImageData(width, height);
    const data = img.data;

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        let best = Infinity;
        let bi = 0;
        for (let s = 0; s < seeds.length; s++) {
          const dx = x - seeds[s].x;
          const dy = y - seeds[s].y;
          const d = dx * dx + dy * dy;
          if (d < best) {
            best = d;
            bi = s;
          }
        }
        const m = 1 + pulseDepth * Math.sin(phase + seeds[bi].ph);
        const [cr, cg, cb] = seeds[bi].color;
        const r = Math.max(0, Math.min(255, cr * m));
        const g = Math.max(0, Math.min(255, cg * m));
        const b = Math.max(0, Math.min(255, cb * m));
        for (let yy = y; yy < Math.min(y + step, height); yy++) {
          for (let xx = x; xx < Math.min(x + step, width); xx++) {
            const idx = (yy * width + xx) * 4;
            data[idx] = r;
            data[idx + 1] = g;
            data[idx + 2] = b;
            data[idx + 3] = 255;
          }
        }
      }
    }
    ctx.putImageData(img, 0, 0);
  },
};
