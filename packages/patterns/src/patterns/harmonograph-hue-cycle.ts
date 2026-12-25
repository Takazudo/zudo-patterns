import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, hexToRgb, rgbToHsl, hslToRgb, rgbToHex } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'fx',
    label: 'X Frequency',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'fy',
    label: 'Y Frequency',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'decay',
    label: 'Damping',
    min: 0.001,
    max: 0.01,
    step: 0.001,
    defaultValue: 0.004,
  },
  granularityParam(),
];

/**
 * harmonograph-hue-cycle — a damped four-pendulum harmonograph trace whose
 * geometry is fixed but whose stroke colour cycles around the hue wheel along
 * the curve, so a band of moving colour appears to flow through the static lace.
 *
 * Motion: a per-vertex hue offset = loopPhase fraction, advancing one full wheel
 * over the 4s loop, so the colouring at t=0 equals that at t=4s — seamless flow.
 */
// scheme-mode: derived — base hue from fgColors[0], rotated continuously along the trace
export const harmonographHueCycle: PatternGenerator = {
  name: 'harmonograph-hue-cycle',
  displayName: 'Harmonograph Hue Cycle',
  description: 'A damped harmonograph lace whose stroke hue rolls around the colour wheel along the curve, sending a moving band of colour flowing through the still figure',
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
    const fx = Math.round(getParam(options, paramDefs, 'fx'));
    const fy = Math.round(getParam(options, paramDefs, 'fy'));
    const decay = getParam(options, paramDefs, 'decay');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cx = width / 2;
    const cy = height / 2;
    const minDim = Math.min(width, height);
    const amp = minDim * 0.4;

    // Granularity sets how finely the harmonograph trace is sampled.
    const samples = Math.max(900, Math.floor(2400 * granularity));
    const tMax = Math.PI * 2 * 12;

    const phase = loopPhase(options.timeSec, 4, 1);
    const hueShift = (phase / (Math.PI * 2)) * 360;

    const baseHex = (fgColors.length > 0 ? fgColors : [bg])[0];
    const [br, bg2, bb] = hexToRgb(baseHex);
    const baseHsl = rgbToHsl(br, bg2, bb);
    // rgbToHsl/hslToRgb use s,l in 0-100 and h in 0-360.
    const sat = Math.max(55, baseHsl.s);
    const lit = Math.min(65, Math.max(45, baseHsl.l));

    ctx.lineWidth = Math.max(1, minDim * 0.01);
    ctx.lineCap = 'round';

    let prevX = 0;
    let prevY = 0;
    for (let i = 0; i <= samples; i++) {
      const t = (i / samples) * tMax;
      const env = Math.exp(-decay * (i / samples) * tMax * 20);
      const x = cx + amp * env * (Math.sin(fx * t) + 0.5 * Math.sin(fx * 1.01 * t + 1.2));
      const y = cy + amp * env * (Math.sin(fy * t + 0.7) + 0.5 * Math.sin(fy * 1.01 * t));
      if (i > 0) {
        const hue = (((i / samples) * 360 + hueShift) % 360 + 360) % 360;
        const [r, g, b] = hslToRgb(hue, sat, lit);
        ctx.strokeStyle = rgbToHex(r, g, b);
        ctx.beginPath();
        ctx.moveTo(prevX, prevY);
        ctx.lineTo(x, y);
        ctx.stroke();
      }
      prevX = x;
      prevY = y;
    }
  },
};
