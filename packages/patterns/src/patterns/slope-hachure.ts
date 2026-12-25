import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import {
  setupPatternRender,
  granularityParam,
  centeredGridOrigin,
  centeredCoord,
} from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'strokeDensity',
    label: 'Stroke Density',
    min: 0.3,
    max: 2,
    step: 0.05,
    defaultValue: 1,
  },
  granularityParam(),
];

// scheme-mode: minimal-2
export const slopeHachure: PatternGenerator = {
  name: 'slope-hachure',
  displayName: 'Hatched Slope Map',
  description:
    'Old-style hachure relief where short downslope strokes thicken on steep ground and thin on gentle, drawing terrain shape the way a 19th-century atlas did.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const strokeDensity = getParam(options, paramDefs, 'strokeDensity');

    const noise = createNoise2D(rand);

    // Random terrain offset for seed variety
    const offX = rand() * 50;
    const offY = rand() * 50;

    const color = fgColors[0];
    ctx.strokeStyle = color;
    ctx.lineCap = 'round';

    const size = Math.min(width, height);
    // baseScale (pre-granularity) of the noise lattice; centeredCoord folds in
    // granularity and anchors the scale about the canvas center.
    const baseFreq = 1.5;
    const freq = baseFreq * granularity;

    // Grid spacing driven by granularity and strokeDensity
    const gridStep = Math.max(4, Math.round(size / (14 * strokeDensity * granularity)));
    const strokeLen = gridStep * 1.4;
    const eps = gridStep * 0.3;

    const cols = Math.ceil(width / gridStep) + 1;
    const rows = Math.ceil(height / gridStep) + 1;

    const { ox, oy } = centeredGridOrigin(width, height, gridStep);

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const gx = c * gridStep + ox;
        const gy = r * gridStep + oy;

        // Center-rooted noise lattice coordinate (granularity scales the field
        // about the canvas center, not the top-left corner). The eps gradient
        // probe is added to the recentered coord so the gradient does not shear,
        // and the seed offsets stay granularity-independent. At granularity=1
        // this reduces to (gx/size)*freq + offX exactly (identity-at-1).
        const { wx, wy } = centeredCoord(gx, gy, width, height, size, baseFreq, granularity);
        const epsScaled = (eps / size) * freq;

        // Height samples for gradient computation
        const hC = fbm(noise, wx + offX, wy + offY, 3);
        const hR = fbm(noise, wx + epsScaled + offX, wy + offY, 3);
        const hD = fbm(noise, wx + offX, wy + epsScaled + offY, 3);

        // Gradient (downslope direction)
        const dxH = hC - hR;
        const dyH = hC - hD;
        const slopeMag = Math.sqrt(dxH * dxH + dyH * dyH);
        const len = slopeMag || 1e-9;
        const sdx = dxH / len;
        const sdy = dyH / len;

        // Consume rand unconditionally for jitter
        const jitterAngle = (rand() - 0.5) * 0.3;
        const cosJ = Math.cos(jitterAngle);
        const sinJ = Math.sin(jitterAngle);
        const jdx = sdx * cosJ - sdy * sinJ;
        const jdy = sdx * sinJ + sdy * cosJ;

        // Skip strokes on very flat areas (but always consume rand)
        const skipFlat = slopeMag < 0.01 ? rand() : 0;

        if (slopeMag >= 0.01 || skipFlat < 0.2) {
          // Stroke weight by slope magnitude
          const weight = Math.max(0.4, Math.min(3, slopeMag * 20));
          const actualLen = Math.max(3, strokeLen * Math.min(1.5, slopeMag * 8 + 0.4));

          ctx.lineWidth = weight;
          ctx.beginPath();
          ctx.moveTo(gx, gy);
          ctx.lineTo(gx + jdx * actualLen, gy + jdy * actualLen);
          ctx.stroke();
        }
      }
    }
  },
};
