import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'pathLength',
    label: 'Path Length',
    min: 0.3,
    max: 2,
    step: 0.1,
    defaultValue: 1,
    advanced: true,
  },
  granularityParam(),
];

// scheme-mode: minimal-2
export const trailNetwork: PatternGenerator = {
  name: 'trail-network',
  displayName: 'Trail Network Map',
  description:
    'A hiking-map web of dashed trails and switchbacks winding between waypoint dots, footpaths zigzagging up unseen slopes across a recreation cartography sheet.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const pathLength = getParam(options, paramDefs, 'pathLength');

    const noise = createNoise2D(rand);

    const color = fgColors[0];
    ctx.strokeStyle = color;
    ctx.fillStyle = color;

    const size = Math.min(width, height);
    const strokeW = Math.max(1, size / 120);
    ctx.lineWidth = strokeW;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Number of trail paths scales with granularity
    const trailCount = Math.max(5, Math.round(6 * granularity));
    // Granularity folds into the noise frequency (was freq = 1.5 * granularity,
    // sampled at the top-left-rooted nx = cx/size). Route the sample through
    // centeredCoord so the frequency zoom anchors at the canvas center.
    // baseScale = 1.5 so (cx/size)*baseScale === cx/size*1.5 at g=1.
    const baseFreq = 1.5;
    const stepSize = size * 0.025;
    const maxSteps = Math.round((size * pathLength) / stepSize);

    // Dash pattern for dashed trail look
    const dashLen = Math.max(3, size / 25);
    const gapLen = Math.max(2, size / 40);
    ctx.setLineDash([dashLen, gapLen]);

    // Waypoint dots collected during path drawing
    const waypoints: { x: number; y: number }[] = [];

    for (let t = 0; t < trailCount; t++) {
      // Start positions distributed across canvas
      const sx = rand() * width;
      const sy = rand() * height;
      waypoints.push({ x: sx, y: sy });

      ctx.beginPath();
      ctx.moveTo(sx, sy);

      let cx = sx;
      let cy = sy;
      let switchbackTimer = 0;
      const switchbackInterval = Math.max(3, Math.round(5 + rand() * 5));
      let switchbackDir = rand() > 0.5 ? 1 : -1;

      for (let step = 0; step < maxSteps; step++) {
        const { wx, wy } = centeredCoord(cx, cy, width, height, size, baseFreq, granularity);
        // Noise-steered direction
        const angle = fbm(noise, wx, wy, 2) * Math.PI * 2;

        // Switchback: periodically flip perpendicular
        switchbackTimer++;
        let switchOffset = 0;
        if (switchbackTimer >= switchbackInterval) {
          switchbackTimer = 0;
          switchbackDir *= -1;
          // Add waypoint at switchback
          waypoints.push({ x: cx, y: cy });
          switchOffset = switchbackDir * stepSize * 1.5;
        }

        // Always consume rand for jitter
        const jitterX = (rand() - 0.5) * stepSize * 0.4;
        const jitterY = (rand() - 0.5) * stepSize * 0.4;

        cx += Math.cos(angle) * stepSize + switchOffset * Math.sin(angle) + jitterX;
        cy += Math.sin(angle) * stepSize - switchOffset * Math.cos(angle) + jitterY;

        ctx.lineTo(cx, cy);

        if (cx < -size * 0.15 || cx > width + size * 0.15 ||
            cy < -size * 0.15 || cy > height + size * 0.15) break;
      }
      ctx.stroke();
    }

    // Draw waypoint dots (solid, not dashed)
    ctx.setLineDash([]);
    const dotR = Math.max(2, strokeW * 1.8);
    // Limit waypoints drawn to avoid over-cluttering
    const maxDots = Math.min(waypoints.length, trailCount * 4);
    for (let i = 0; i < maxDots; i++) {
      const wp = waypoints[i];
      ctx.beginPath();
      ctx.arc(wp.x, wp.y, dotR, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
