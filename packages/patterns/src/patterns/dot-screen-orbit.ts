import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'dotSpacing',
    label: 'Dot Spacing',
    min: 10,
    max: 32,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'orbitRadius',
    label: 'Orbit Radius',
    min: 0.1,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.28,
  },
  {
    type: 'slider',
    key: 'orbitCycles',
    label: 'Orbit Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * dot-screen-orbit — a process-colour (CMYK-style) dot screen where the dot centres
 * of each colour channel orbit their own grid cell on small circles set at the
 * classic screen-angle stagger (0°, 15°, 75°, 45°). The channels swing around each
 * other and the overprint rosette breathes as they circle.
 *
 * Motion: every channel's orbit angle = phase + channel screen angle; phase completes
 * integer cycles over 4s (seamless). Because the channel angles differ, t=0 already
 * shows channels at distinct orbit positions (mid-motion), not stacked.
 */
// scheme-mode: indexed — channels map to the first 4 fg inks, overprinted translucent
export const dotScreenOrbit: PatternGenerator = {
  name: 'dot-screen-orbit',
  displayName: 'Dot Screen Orbit',
  description: 'A CMYK process dot screen whose colour channels orbit their grid cells at staggered screen angles so the overprint rosette circles and breathes',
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
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = Math.max(6, getParam(options, paramDefs, 'dotSpacing') / granularity);
    const orbitRadius = getParam(options, paramDefs, 'orbitRadius');
    const orbitCycles = Math.round(getParam(options, paramDefs, 'orbitCycles'));

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const channels = Math.min(4, palette.length);
    const phase = loopPhase(options.timeSec, 4, orbitCycles);
    // Classic process-colour screen angles (radians) used to stagger each channel.
    const screenAngles = [0, Math.PI / 12, (5 * Math.PI) / 12, Math.PI / 4];
    const orbitPx = spacing * orbitRadius;

    const cols = Math.ceil(width / spacing) + 4;
    const rows = Math.ceil(height / spacing) + 4;
    const baseR = spacing * 0.3;

    for (let ch = 0; ch < channels; ch++) {
      const a = phase + screenAngles[ch];
      const ox = Math.cos(a) * orbitPx;
      const oy = Math.sin(a) * orbitPx;
      ctx.fillStyle = withAlpha(palette[ch % palette.length], 0.5);
      for (let gy = 0; gy < rows; gy++) {
        for (let gx = 0; gx < cols; gx++) {
          const cx = gx * spacing + spacing / 2 + ox;
          const cy = gy * spacing + spacing / 2 + oy;
          ctx.beginPath();
          ctx.arc(cx, cy, baseR, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
