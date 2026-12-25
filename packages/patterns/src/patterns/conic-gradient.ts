import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { paletteAt, getParam, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { shuffleArray } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of palette colors swept around the wheel — the conic ramp blends
  // through this many stops before wrapping back to the first.
  { type: 'slider', key: 'colorStops', label: 'Color Stops', min: 2, max: 7, step: 1, defaultValue: 4, modulationProfile: 'structural' },
  // Starting angle of the sweep, in degrees clockwise from the +x axis.
  { type: 'slider', key: 'startAngle', label: 'Start Angle', min: 0, max: 360, step: 15, defaultValue: 0 },
  // Angular softness — how many radial wedges the sweep is sampled into.
  // Higher granularity = finer wedges = smoother sweep.
  granularityParam({ label: 'Sweep Resolution' }),
];

/**
 * Conic Gradient — an angular color sweep that rotates around a center point.
 * Palette colors are arranged around a wheel and blended along the angle so the
 * hue changes as you travel around the circle rather than across or out from it.
 */
// scheme-mode: indexed — sweep walks palette slots in order around the wheel
export const conicGradient: PatternGenerator = {
  name: 'conic-gradient',
  displayName: 'Conic Gradient',
  description: 'Angular color sweep rotating around the center — hue shifts with the angle, not distance',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const colorStops = Math.max(2, Math.round(getParam(options, paramDefs, 'colorStops')));
    const startAngle = (getParam(options, paramDefs, 'startAngle') * Math.PI) / 180;
    const granularity = getParam(options, paramDefs, 'granularity');

    // Build the ring of colors: bg-anchored first stop, then shuffled fg colors.
    const ring = [paletteAt(colorScheme, 0), ...shuffleArray(fgColors, rand)];
    const stops = Math.min(colorStops, ring.length);

    const cx = width / 2;
    const cy = height / 2;
    const radius = Math.sqrt(width * width + height * height);

    // Granularity scales the wedge count: higher = finer angular sampling.
    const wedges = Math.max(stops * 6, Math.round(180 * granularity));
    const wedgeAngle = (Math.PI * 2) / wedges;

    for (let i = 0; i < wedges; i++) {
      const a0 = startAngle + i * wedgeAngle;
      const a1 = a0 + wedgeAngle + 0.01;
      const t = i / wedges;
      // Position along the color ring (0..stops), wrapping back to the start.
      const ringPos = t * stops;
      const idx = Math.floor(ringPos) % stops;
      const next = (idx + 1) % stops;
      const color = lerpColor(ring[idx], ring[next], ringPos - Math.floor(ringPos));

      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, radius, a0, a1);
      ctx.closePath();
      ctx.fill();
    }
  },
};
