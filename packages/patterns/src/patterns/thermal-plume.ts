import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'vents',
    label: 'Geothermal Vents',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'heatBands',
    label: 'Heat Bands',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  granularityParam({ label: 'Field Scale' }),
];

/**
 * thermal-plume — a geothermal heat map whose hot plumes rise and billow upward
 * from vents along the bottom, the temperature isotherms pulsing as warm columns
 * convect through the terrain.
 *
 * Motion: each plume's vertical reach and lateral wobble are driven by `phase`,
 * so isotherms surge and recede; one whole cycle over 4s keeps frame 0 ≡ frame
 * 4s (seamless convection).
 */
// scheme-mode: indexed — temperature isotherms ramp cool→hot through fgColors
export const thermalPlume: PatternGenerator = {
  name: 'thermal-plume',
  displayName: 'Thermal Plume',
  description: 'A geothermal heat map where hot plumes rise and billow from vents, the temperature isotherms surging as warm columns convect upward',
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
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const vents = Math.round(getParam(options, paramDefs, 'vents'));
    const heatBands = Math.round(getParam(options, paramDefs, 'heatBands'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, 1);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const step = Math.max(2, Math.round(4 / granularity));
    const ventW = width * 0.18;

    // Vent positions along the bottom edge (structural count, time-driven heat).
    const ventX: number[] = [];
    for (let v = 0; v < vents; v++) {
      ventX.push(((v + 1) / (vents + 1)) * width);
    }

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        // Accumulate heat contributed by each rising plume.
        let temp = 0;
        for (let v = 0; v < vents; v++) {
          // Plume column wobbles laterally and breathes vertically with phase.
          const wobble = ventW * 0.4 * Math.sin(phase + v + y * 0.04);
          const dx = (x - (ventX[v] + wobble)) / ventW;
          // Height falloff: hotter near the vent, modulated by a rising pulse.
          const rise = (height - y) / height;
          const surge = 0.5 + 0.5 * Math.sin(phase * 1.0 - y * 0.05 + v);
          temp += Math.exp(-dx * dx) * rise * surge;
        }
        const u = Math.min(0.999, temp / 1.5);
        const band = Math.floor(u * heatBands);
        const frac = u * heatBands - band;
        const c0 = palette[band % palette.length];
        const c1 = palette[(band + 1) % palette.length];
        ctx.fillStyle = lerpColor(c0, c1, frac);
        ctx.fillRect(x, y, step, step);
      }
    }
  },
};
