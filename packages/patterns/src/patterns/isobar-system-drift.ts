import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'centers',
    label: 'Pressure Centers',
    min: 2,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'spacing',
    label: 'Isobar Spacing',
    min: 6,
    max: 22,
    step: 1,
    defaultValue: 12,
  },
  granularityParam({ label: 'Map Scale' }),
];

interface PressureCenter {
  bx: number;
  by: number;
  amp: number;
  driftX: number;
  driftY: number;
}

/**
 * isobar-system-drift — a synoptic pressure map: a scalar pressure field built
 * from several high/low centers, inked along its iso-pressure lines (isobars).
 * The whole pressure system translates across the map like a passing weather
 * system, so the nested isobar rings glide along together.
 *
 * Motion: every center orbits a small closed ellipse via `phase`, completing
 * one loop over the 4s window so the field returns to its start and
 * frame 0 ≡ frame 4s (seamless).
 */
// scheme-mode: indexed — each isobar ring index selects its line color
export const isobarSystemDrift: PatternGenerator = {
  name: 'isobar-system-drift',
  displayName: 'Isobar System Drift',
  description: 'A synoptic weather-map of nested isobar rings around high and low pressure centers that glide across the chart like a passing pressure system',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 2, composite_4_p75_ms: 4 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const centerCount = Math.round(getParam(options, paramDefs, 'centers'));
    const spacing = getParam(options, paramDefs, 'spacing');
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const minDim = Math.min(width, height);

    const systems: PressureCenter[] = [];
    for (let i = 0; i < centerCount; i++) {
      systems.push({
        bx: (0.2 + rand() * 0.6) * width,
        by: (0.2 + rand() * 0.6) * height,
        amp: (rand() < 0.5 ? -1 : 1) * (0.6 + rand() * 0.8),
        driftX: (rand() - 0.5) * 0.12 * width,
        driftY: (rand() - 0.5) * 0.12 * height,
      });
    }

    const phase = loopPhase(options.timeSec, 4, 1);
    const bandPx = (spacing / granularity);
    const lineWidth = 0.16;
    const step = Math.max(2, Math.round(3 / granularity));

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        let pressure = 0;
        for (const s of systems) {
          // Each center orbits a closed ellipse so the loop returns home.
          const sx = s.bx + s.driftX * Math.cos(phase);
          const sy = s.by + s.driftY * Math.sin(phase);
          const dist = Math.hypot(x - sx, y - sy) / minDim;
          pressure += s.amp / (1 + dist * 6);
        }
        // Iso-pressure lines: ink where the field crosses an integer level.
        const level = (pressure * minDim) / bandPx;
        const d = Math.abs(level - Math.round(level));
        if (d > lineWidth) continue;
        const intensity = 1 - d / lineWidth;
        const idx = ((Math.round(level) % palette.length) + palette.length) % palette.length;
        ctx.fillStyle = withAlpha(palette[idx], intensity);
        ctx.fillRect(x, y, step, step);
      }
    }
  },
};
