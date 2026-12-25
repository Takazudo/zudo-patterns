import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rivers',
    label: 'River Count',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'sinuosity',
    label: 'Meander Sinuosity',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  granularityParam({ label: 'Channel Width' }),
];

interface River {
  baseY: number;
  amp: number;
  freq: number;
  phaseOff: number;
  drift: number;
  colorIdx: number;
}

/**
 * river-meander-pulse — meandering river channels drawn as sinuous horizontal
 * bands. Each river's centerline is a sum of sinusoids; cells near a centerline
 * are inked as water, brightest at the thalweg. The meander waves travel along
 * each river so the whole channel appears to flow downstream.
 *
 * Motion: the sinusoid arguments advance by `phase` (whole 2π cycles over the
 * 4s loop), translating the meander crests along the river so frame 0 ≡
 * frame 4s (seamless flow).
 */
// scheme-mode: indexed — each river channel takes a distinct water color from fgColors
export const riverMeanderPulse: PatternGenerator = {
  name: 'river-meander-pulse',
  displayName: 'River Meander Pulse',
  description: 'Sinuous river channels whose meander bends travel downstream, so the water bands appear to flow and pulse across the map',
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
    const riverCount = Math.round(getParam(options, paramDefs, 'rivers'));
    const sinuosity = Math.round(getParam(options, paramDefs, 'sinuosity'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    const rivers: River[] = [];
    for (let i = 0; i < riverCount; i++) {
      rivers.push({
        baseY: ((i + 0.5 + (rand() - 0.5) * 0.4) / riverCount) * height,
        amp: (0.05 + rand() * 0.08) * height,
        freq: (sinuosity * (0.8 + rand() * 0.5) * 2 * Math.PI) / width,
        phaseOff: rand() * Math.PI * 2,
        drift: rand() < 0.5 ? -1 : 1,
        colorIdx: Math.floor(rand() * palette.length),
      });
    }

    const phase = loopPhase(options.timeSec, 4, 1);
    const channelHalf = Math.max(2, (height * 0.03) / granularity);
    const step = Math.max(2, Math.round(3 / granularity));

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        for (const r of rivers) {
          // Meander centerline: traveling sinusoids drift the crests downstream.
          const cy =
            r.baseY +
            r.amp * Math.sin(x * r.freq + r.phaseOff + phase * r.drift) +
            r.amp * 0.4 * Math.sin(x * r.freq * 2.3 - phase * r.drift);
          const d = Math.abs(y - cy);
          if (d > channelHalf) continue;
          const t = 1 - d / channelHalf;
          const water = palette[r.colorIdx % palette.length];
          // Thalweg (channel center) runs brightest.
          ctx.fillStyle = withAlpha(t > 0.6 ? lighten(water, 0.35) : water, 0.35 + t * 0.65);
          ctx.fillRect(x, y, step, step);
        }
      }
    }
  },
};
