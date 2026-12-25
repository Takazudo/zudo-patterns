import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'spacing',
    label: 'Barb Spacing',
    min: 22,
    max: 64,
    step: 2,
    defaultValue: 38,
  },
  {
    type: 'slider',
    key: 'barbLength',
    label: 'Barb Length',
    min: 0.3,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.6,
  },
  granularityParam({ label: 'Field Scale' }),
];

/**
 * wind-barb-rotor — a meteorological wind-barb field: a grid of station markers
 * each drawing a wind-barb stem with feathers, whose direction follows a smooth
 * noise flow. The entire wind field rotates, so every barb pivots together like
 * a rotating low-pressure circulation.
 *
 * Motion: a global `phase` is added to each barb's heading; one whole 2π
 * rotation over the 4s loop returns each barb to its start so
 * frame 0 ≡ frame 4s (seamless).
 */
// scheme-mode: indexed — barb stem and feathers take fg colors keyed by grid position
export const windBarbRotor: PatternGenerator = {
  name: 'wind-barb-rotor',
  displayName: 'Wind Barb Rotor',
  description: 'A meteorological field of wind barbs on a station grid that all pivot together, sweeping their feathered stems around like a rotating circulation',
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
    const baseSpacing = getParam(options, paramDefs, 'spacing');
    const barbLength = getParam(options, paramDefs, 'barbLength');
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const noise = createNoise2D(rand);
    const nOff = rand() * 100;
    const cell = Math.max(10, Math.round(baseSpacing / granularity));
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const phase = loopPhase(options.timeSec, 4, 1);
    const stemLen = cell * barbLength;
    ctx.lineWidth = Math.max(1, cell * 0.04);
    ctx.lineCap = 'round';

    for (let cy = -2; cy * cell + oy < height; cy++) {
      for (let cx = -2; cx * cell + ox < width; cx++) {
        const px = cx * cell + ox + cell / 2;
        const py = cy * cell + oy + cell / 2;
        if (px < 0 || py < 0 || px > width || py > height) continue;

        // Base heading from a smooth noise flow, plus the global rotation.
        const flow = noise(cx * 0.4 + nOff, cy * 0.4 + nOff) * Math.PI;
        const ang = flow + phase;
        const dx = Math.cos(ang);
        const dy = Math.sin(ang);
        const ex = px + dx * stemLen;
        const ey = py + dy * stemLen;

        const stemColor = palette[(cx + cy + palette.length * 2) % palette.length];
        const featherColor = palette[(cx + cy + 1 + palette.length * 2) % palette.length];

        ctx.strokeStyle = stemColor;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(ex, ey);
        ctx.stroke();

        // Feathers (barbs) along the far end, perpendicular-ish to the stem.
        const fx = -dy;
        const fy = dx;
        ctx.strokeStyle = featherColor;
        for (let f = 0; f < 3; f++) {
          const t = 1 - f * 0.22;
          const bx = px + dx * stemLen * t;
          const by = py + dy * stemLen * t;
          const flen = stemLen * 0.4;
          ctx.beginPath();
          ctx.moveTo(bx, by);
          ctx.lineTo(bx + (fx - dx) * flen * 0.6, by + (fy - dy) * flen * 0.6);
          ctx.stroke();
        }
      }
    }
  },
};
