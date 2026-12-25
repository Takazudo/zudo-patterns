import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'waviness',
    label: 'Front Waviness',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'frontWidth',
    label: 'Front Sharpness',
    min: 0.04,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.1,
  },
  granularityParam({ label: 'Map Scale' }),
];

/**
 * cold-front-sweep — a weather chart split into a warm air mass and a cool air
 * mass by a wavy frontal boundary that sweeps horizontally across the map. A
 * bright frontal line (the front itself, studded like a cold-front edge) marks
 * the dividing boundary as it advances.
 *
 * Motion: the front's x-position advances by exactly one canvas width over the
 * 4s loop and wraps, so the sweep returns to its start and
 * frame 0 ≡ frame 4s (seamless).
 */
// scheme-mode: indexed — warm mass, cool mass, and frontal line each pull a fg color
export const coldFrontSweep: PatternGenerator = {
  name: 'cold-front-sweep',
  displayName: 'Cold Front Sweep',
  description: 'A weather map where a wavy frontal boundary sweeps across, dividing a warm air mass from a cool one with a bright advancing front line',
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
    const waviness = Math.round(getParam(options, paramDefs, 'waviness'));
    const frontWidth = getParam(options, paramDefs, 'frontWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const warm = palette[0 % palette.length];
    const cool = palette[2 % palette.length];
    const frontColor = palette[4 % palette.length];

    const phaseShift = rand() * Math.PI * 2;
    const wobble = (rand() - 0.5) * 0.1;

    // Air masses alternate warm/cool as soft vertical bands. The whole pattern
    // is translated by `sweep`, advancing one full band over the 4s loop, so
    // fronts sweep across continuously and frame 0 ≡ frame 4s (seamless). The
    // field is always populated with both masses + fronts (never uniform).
    const phase = loopPhase(options.timeSec, 4, 1);
    const bands = 2;
    const fx = (bands * 2 * Math.PI) / width;
    const fy = (waviness * 2 * Math.PI) / height;
    const step = Math.max(2, Math.round(3 / granularity));

    for (let y = 0; y < height; y += step) {
      // Per-row wavy displacement of the front boundary.
      const rowWave = (0.06 + wobble) * width * Math.sin(y * fy + phaseShift);
      for (let x = 0; x < width; x += step) {
        // Signed air-mass field: +1 warm, -1 cool, with traveling phase.
        const field = Math.sin((x + rowWave) * fx + phase);
        const t = Math.min(1, Math.max(0, field / frontWidth * 0.5 + 0.5));
        ctx.fillStyle = lerpColor(cool, warm, t);
        ctx.fillRect(x, y, step, step);
        // Front line: ink where the field crosses zero (mass boundary).
        const d = Math.abs(field);
        if (d <= frontWidth) {
          ctx.fillStyle = withAlpha(frontColor, 1 - d / frontWidth);
          ctx.fillRect(x, y, step, step);
        }
      }
    }
  },
};
