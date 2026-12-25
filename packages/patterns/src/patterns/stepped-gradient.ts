import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { paletteAt, getParam, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { shuffleArray } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Direction of the band progression, in degrees.
  { type: 'slider', key: 'angle', label: 'Angle', min: 0, max: 360, step: 15, defaultValue: 90 },
  // Number of palette colors the ramp interpolates through before quantizing.
  { type: 'slider', key: 'colorStops', label: 'Color Stops', min: 2, max: 7, step: 1, defaultValue: 3, modulationProfile: 'structural' },
  // Granularity controls the number of flat posterized bands.
  granularityParam({ label: 'Band Count' }),
];

/**
 * Stepped Gradient — a clean posterized gradient: a smooth color ramp quantized
 * into a deterministic number of flat bands with hard edges, like screen-printed
 * color separations. The band count is set explicitly, not by any noise field.
 */
// scheme-mode: indexed — ramp walks palette slots in order across the bands
export const steppedGradient: PatternGenerator = {
  name: 'stepped-gradient',
  displayName: 'Stepped Gradient',
  description: 'Posterized gradient quantized into clean flat bands with hard edges, like screen-print separations',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const angleDeg = getParam(options, paramDefs, 'angle');
    const colorStops = Math.max(2, Math.round(getParam(options, paramDefs, 'colorStops')));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Color ramp: bg-anchored first stop, then shuffled fg colors.
    const ramp = [paletteAt(colorScheme, 0), ...shuffleArray(fgColors, rand)];
    const stops = Math.min(colorStops, ramp.length);

    // Granularity scales the number of flat bands.
    const bands = Math.max(stops, Math.round(8 * granularity));

    const rad = (angleDeg * Math.PI) / 180;
    const dx = Math.cos(rad);
    const dy = Math.sin(rad);

    const cx = width / 2;
    const cy = height / 2;
    const diag = Math.sqrt(width * width + height * height);
    // Project every band slab along the gradient axis covering the whole canvas.
    const tx = -dy;
    const ty = dx;
    const slabLen = diag;
    const bandThickness = diag / bands + 1;

    for (let i = 0; i < bands; i++) {
      // Quantized ramp position for this band (center sample → flat color).
      const t = bands > 1 ? i / (bands - 1) : 0;
      const rampPos = t * (stops - 1);
      const idx = Math.min(stops - 1, Math.floor(rampPos));
      const next = Math.min(stops - 1, idx + 1);
      const color = lerpColor(ramp[idx], ramp[next], rampPos - idx);

      // Signed distance of this band's near edge from canvas center along the axis.
      const d = (i / bands - 0.5) * diag;
      const mx = cx + dx * d;
      const my = cy + dy * d;

      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(mx - tx * slabLen, my - ty * slabLen);
      ctx.lineTo(mx + tx * slabLen, my + ty * slabLen);
      ctx.lineTo(mx + tx * slabLen + dx * bandThickness, my + ty * slabLen + dy * bandThickness);
      ctx.lineTo(mx - tx * slabLen + dx * bandThickness, my - ty * slabLen + dy * bandThickness);
      ctx.closePath();
      ctx.fill();
    }
  },
};
