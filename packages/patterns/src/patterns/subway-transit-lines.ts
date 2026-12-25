import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'lineCount',
    label: 'Transit Lines',
    type: 'slider',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  {
    key: 'lineThickness',
    label: 'Line Thickness',
    type: 'slider',
    min: 0.1,
    max: 0.55,
    step: 0.01,
    defaultValue: 0.3,
  },
  {
    key: 'turnChance',
    label: 'Turn Frequency',
    type: 'slider',
    min: 0,
    max: 0.8,
    step: 0.02,
    defaultValue: 0.35,
  },
  {
    key: 'stationSize',
    label: 'Interchange Station Size',
    type: 'slider',
    min: 0,
    max: 0.7,
    step: 0.02,
    defaultValue: 0.4,
  },
];

/**
 * Subway / transit-map network: parallel colored route lines run across the canvas,
 * each making octolinear (45-degree) doglegs at grid stops and dropping ringed
 * interchange station markers at the bends. The metro-diagram look — banded
 * equal-weight colored routes plus station tick rings — sets it apart from
 * trace/bus circuit patterns.
 */
// scheme-mode: semantic — bg + route-line/station colors from fg pool
export const subwayTransitLines: PatternGenerator = {
  name: 'subway-transit-lines',
  displayName: 'Subway Transit Lines',
  description:
    'Metro-diagram network of parallel colored route lines making octolinear 45-degree doglegs at grid stops, with ringed interchange station markers dropped at each bend across the transit map.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const lineCount = getParam(options, paramDefs, 'lineCount');
    const thicknessFrac = getParam(options, paramDefs, 'lineThickness');
    const turnChance = getParam(options, paramDefs, 'turnChance');
    const stationFrac = getParam(options, paramDefs, 'stationSize');

    // Band spacing: how far apart the parallel lines sit. Granularity scales it.
    const band = (Math.max(width, height) / lineCount) / granularity;
    const step = band; // horizontal march distance per octolinear segment
    const lineW = Math.max(1, band * thicknessFrac);
    const stationR = band * stationFrac * 0.5;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const lines = Math.ceil(height / band) + 4;
    const segments = Math.ceil(width / step) + 4;

    for (let li = -2; li < lines; li++) {
      const baseY = li * band + band / 2;

      // Per-line color and starting vertical drift, consumed unconditionally.
      const colorPick = rand();
      const color = fgColors[Math.floor(colorPick * fgColors.length) % fgColors.length];

      let x = -2 * step;
      let y = baseY;

      const points: Array<{ x: number; y: number; bend: boolean }> = [{ x, y, bend: false }];

      for (let s = -2; s < segments; s++) {
        const turnRoll = rand();
        const dirRoll = rand();
        // Octolinear move: advance one step in x; optionally rise/fall by the same
        // amount (a 45-degree dogleg). Clamp so lines stay near their band lane.
        let ny = y;
        let bend = false;
        if (turnRoll < turnChance) {
          const dir = dirRoll < 0.5 ? -1 : 1;
          const target = y + dir * step;
          // Keep the route within roughly one band of its home lane.
          if (Math.abs(target - baseY) <= band) {
            ny = target;
            bend = true;
          }
        }
        x += step;
        y = ny;
        points.push({ x, y, bend });
      }

      // Stroke the full polyline for this transit route.
      ctx.strokeStyle = color;
      ctx.lineWidth = lineW;
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let p = 1; p < points.length; p++) {
        ctx.lineTo(points[p].x, points[p].y);
      }
      ctx.stroke();

      // Ringed interchange stations at the bends.
      if (stationR > 0.5) {
        for (let p = 1; p < points.length; p++) {
          const pt = points[p];
          if (!pt.bend) continue;
          if (pt.x < -band || pt.x > width + band) continue;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, stationR, 0, Math.PI * 2);
          ctx.fillStyle = bg;
          ctx.fill();
          ctx.lineWidth = Math.max(1, lineW * 0.5);
          ctx.strokeStyle = color;
          ctx.stroke();
        }
      }
    }
  },
};
