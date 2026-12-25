import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'hachureSpacing',
    label: 'Hachure Spacing',
    min: 5,
    max: 16,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'reliefScale',
    label: 'Relief Detail',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  granularityParam({ label: 'Terrain Scale' }),
];

/**
 * hachure-sun-shade — classic cartographic slope hachures: short strokes drawn
 * down the steepest slope of a noise terrain, their darkness set by how the
 * slope faces a moving sun. As the sun arcs overhead, slopes turning away fall
 * into heavy hachuring while sunlit faces fade to bare strokes.
 *
 * Motion: the sun direction `(cos phase, sin phase)` makes one full arc over
 * the 4s loop so the shading returns to its start and frame 0 ≡ frame 4s
 * (seamless).
 */
// scheme-mode: indexed — hachure strokes ink in a fg color, opacity from shade
export const hachureSunShade: PatternGenerator = {
  name: 'hachure-sun-shade',
  displayName: 'Hachure Sun Shade',
  description: 'Cartographic slope hachures whose strokes darken and lighten as a moving sun arcs over the terrain, shading slopes that turn away from the light',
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
    const hachureSpacing = Math.round(getParam(options, paramDefs, 'hachureSpacing'));
    const reliefScale = Math.round(getParam(options, paramDefs, 'reliefScale'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const inkColor = palette[0 % palette.length];
    const noise = createNoise2D(rand);
    const nOff = rand() * 1000;

    const baseScale = 0.008 * reliefScale;
    const noiseScale = baseScale * granularity;
    const cxC = width / 2;
    const cyC = height / 2;

    const phase = loopPhase(options.timeSec, 4, 1);
    const lx = Math.cos(phase);
    const ly = Math.sin(phase);

    const cell = Math.max(4, Math.round(hachureSpacing / granularity));
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const sample = 1.5;

    const elev = (x: number, y: number): number =>
      fbm(
        noise,
        (x - cxC) * noiseScale + cxC * baseScale + nOff,
        (y - cyC) * noiseScale + cyC * baseScale + nOff,
        3,
      );

    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(1, cell * 0.18);

    for (let cy = 0; cy * cell + oy < height + cell; cy++) {
      for (let cx = 0; cx * cell + ox < width + cell; cx++) {
        const px = cx * cell + ox;
        const py = cy * cell + oy;
        if (px < 0 || py < 0) continue;

        const h = elev(px, py);
        // Steepest-descent direction = negative gradient of the height field.
        const gx = elev(px + sample, py) - h;
        const gy = elev(px, py + sample) - h;
        const slope = Math.hypot(gx, gy);
        if (slope < 1e-4) continue;
        const dx = -gx / slope;
        const dy = -gy / slope;

        // Shade: how much the downslope faces away from the sun (back-lit = dark).
        const facing = -(dx * lx + dy * ly);
        const shade = Math.min(1, Math.max(0, 0.5 + facing * 0.5)) * Math.min(1, slope * 30);
        if (shade < 0.06) continue;

        const len = cell * 0.7;
        ctx.strokeStyle = withAlpha(inkColor, shade);
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + dx * len, py + dy * len);
        ctx.stroke();
      }
    }
  },
};
