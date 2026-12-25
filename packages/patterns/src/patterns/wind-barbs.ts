import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'barbSize',
    label: 'Barb Size',
    min: 0.5,
    max: 2,
    step: 0.05,
    defaultValue: 1,
  },
  granularityParam(),
];

// scheme-mode: minimal-2
export const windBarbs: PatternGenerator = {
  name: 'wind-barbs',
  displayName: 'Wind Barb Field',
  description:
    'A meteorological grid of wind barbs, little flagged shafts whose feathers and pennants encode speed and whose tilt encodes direction across a flow field.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const barbSize = getParam(options, paramDefs, 'barbSize');

    const noise = createNoise2D(rand);

    // Random offset for seed variety
    const offX = rand() * 100;
    const offY = rand() * 100;

    const color = fgColors[0];
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const size = Math.min(width, height);
    // Grid spacing driven by granularity (more granularity = larger barbs = fewer per area)
    const gridStep = Math.max(12, Math.round(size / (6 * granularity)) );
    const shaftLen = gridStep * 0.7 * barbSize;
    const tickLen = shaftLen * 0.4;
    const tickSpacing = tickLen * 0.5;
    const strokeW = Math.max(0.8, shaftLen / 20);

    ctx.lineWidth = strokeW;

    const cols = Math.ceil(width / gridStep) + 1;
    const rows = Math.ceil(height / gridStep) + 1;

    const freq = 1.5;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const gx = (c + 0.5) * gridStep;
        const gy = (r + 0.5) * gridStep;

        // Route the noise SAMPLE coord through centeredCoord so the field anchors
        // at the canvas center (barb grid placement above is separate). freq is
        // the constant pre-granularity scale; at g=1 (wx,wy) === (gx/size,gy/size)*freq.
        const { wx, wy } = centeredCoord(gx, gy, width, height, size, freq, granularity);

        // Direction from noise (wind angle)
        const dirAngle = noise(wx + offX, wy + offY) * Math.PI * 2;
        // Speed from second noise layer (0..1)
        const speed = (noise(wx + offX + 5, wy + offY + 5) + 1) * 0.5;

        // Consume rand unconditionally for PRNG stability
        const _jitter = rand() * 0.01;
        void _jitter;

        // Number of feather ticks (1-5) based on speed
        const numTicks = Math.max(1, Math.round(speed * 5));

        // Wind barb: shaft pointing in wind direction, ticks on left side
        const cosA = Math.cos(dirAngle);
        const sinA = Math.sin(dirAngle);

        // Perpendicular (left of shaft)
        const perpX = -sinA;
        const perpY = cosA;

        // Draw shaft
        const tipX = gx + cosA * shaftLen;
        const tipY = gy + sinA * shaftLen;

        ctx.beginPath();
        ctx.moveTo(gx, gy);
        ctx.lineTo(tipX, tipY);
        ctx.stroke();

        // Draw feather ticks along the shaft
        for (let tick = 0; tick < numTicks; tick++) {
          const t = 1 - tick * (tickSpacing / shaftLen);
          const tx = gx + cosA * shaftLen * t;
          const ty = gy + sinA * shaftLen * t;

          // Last tick may be a pennant (triangle) if numTicks >= 5
          if (tick === 0 && numTicks >= 5) {
            // Draw pennant triangle
            ctx.beginPath();
            ctx.moveTo(tx, ty);
            ctx.lineTo(tx - cosA * tickLen * 0.6 + perpX * tickLen, ty - sinA * tickLen * 0.6 + perpY * tickLen);
            ctx.lineTo(tx - cosA * tickLen * 0.6, ty - sinA * tickLen * 0.6);
            ctx.closePath();
            ctx.fill();
          } else {
            ctx.beginPath();
            ctx.moveTo(tx, ty);
            ctx.lineTo(tx + perpX * tickLen, ty + perpY * tickLen);
            ctx.stroke();
          }
        }

        // Circle at base of barb
        const dotR = Math.max(1.5, strokeW * 1.2);
        ctx.beginPath();
        ctx.arc(gx, gy, dotR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
