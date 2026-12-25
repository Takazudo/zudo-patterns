import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'particleCount',
    label: 'Particle Count',
    min: 50,
    max: 600,
    step: 25,
    defaultValue: 200,
  },
  {
    type: 'slider',
    key: 'trailLength',
    label: 'Trail Length',
    min: 10,
    max: 80,
    step: 5,
    defaultValue: 30,
  },
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

/**
 * Particle Trail Field — Frozen trails of particles swept through a flow field,
 * fine streaking strokes following invisible currents into a windblown abstract
 * of curved filaments.
 */
// scheme-mode: minimal-2
export const particleTrails: PatternGenerator = {
  name: 'particle-trails',
  displayName: 'Particle Trail Field',
  description: 'Frozen trails of particles swept through a flow field, fine streaking strokes following invisible currents into a windblown abstract of curved filaments.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const noise = createNoise2D(rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const particleCount = Math.round(getParam(options, paramDefs, 'particleCount'));
    const trailLength = Math.round(getParam(options, paramDefs, 'trailLength'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Noise frequency (granularity affects noise scale). The flow-field sample
    // coord is re-rooted about the canvas center via centeredCoord so the field
    // zooms from the center, not the top-left corner. The pixel-space frequency
    // 0.003 is expressed as a per-minDim baseScale (0.003 * minDim) for the
    // helper. At granularity === 1 we run the ORIGINAL x*noiseScale expression
    // verbatim so the default render stays byte-identical (centeredCoord's
    // float32 fround path drifts ~1e-7 off the float64 sample; no GPU twin here).
    const minDim = Math.min(width, height);
    const noiseScaleBase = 0.003;
    const noiseScale = noiseScaleBase * granularity;
    const noiseBaseScale = noiseScaleBase * minDim;
    // Step length
    const stepLen = Math.max(1.5, minDim / 80);

    const lineColor = fgColors[0];

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let i = 0; i < particleCount; i++) {
      let x = rand() * width;
      let y = rand() * height;
      const alpha = 0.15 + rand() * 0.5;
      const lw = 0.5 + rand() * 1.5;

      ctx.strokeStyle = withAlpha(lineColor, alpha);
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.moveTo(x, y);

      let hasPoint = false;
      for (let s = 0; s < trailLength; s++) {
        let sx: number, sy: number;
        if (granularity === 1) {
          sx = x * noiseScale;
          sy = y * noiseScale;
        } else {
          const { wx, wy } = centeredCoord(x, y, width, height, minDim, noiseBaseScale, granularity);
          sx = wx;
          sy = wy;
        }
        const angle = noise(sx, sy) * Math.PI * 2;
        const nx = x + Math.cos(angle) * stepLen;
        const ny = y + Math.sin(angle) * stepLen;

        // Taper: reduce opacity toward end of trail (drawn via alpha gradient)
        // Since Canvas doesn't support per-segment opacity easily, just draw the line
        ctx.lineTo(nx, ny);
        hasPoint = true;
        x = nx;
        y = ny;

        // Stay within bounds (allow some overshoot)
        if (x < -width * 0.2 || x > width * 1.2 || y < -height * 0.2 || y > height * 1.2) break;
      }

      if (hasPoint) ctx.stroke();
    }
  },
};
