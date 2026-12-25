import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'noiseScale', label: 'Noise Scale', type: 'slider', min: 0.002, max: 0.016, step: 0.001, defaultValue: 0.006 },
  { key: 'trailCount', label: 'Trail Count', type: 'slider', min: 4, max: 28, step: 1, defaultValue: 12 },
  { key: 'trailLength', label: 'Trail Length', type: 'slider', min: 20, max: 160, step: 5, defaultValue: 90 },
  { key: 'waypointEvery', label: 'Waypoint Every', type: 'slider', min: 6, max: 30, step: 1, defaultValue: 14 },
  { key: 'trailWidth', label: 'Trail Width', type: 'slider', min: 1, max: 5, step: 0.5, defaultValue: 2 },
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
];

/**
 * Trail Route Map — a recreational trail map: dashed hiking routes meander
 * across the sheet following a noise flow field, dropping circular waypoint
 * markers at intervals, like the marked trails and trailheads on a park map.
 */
// scheme-mode: semantic — bg = terrain, dashed routes + waypoints from fg pool
export const trailRouteMap: PatternGenerator = {
  name: 'trail-route-map',
  displayName: 'Trail Route Map',
  description: 'Dashed hiking trails with waypoint markers over terrain',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const noise = createNoise2D(rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const baseNoiseScale = getParam(options, paramDefs, 'noiseScale');
    const granularity = getParam(options, paramDefs, 'granularity');
    const noiseScale = baseNoiseScale * granularity;
    const trailCount = Math.min(width * height, Math.round(getParam(options, paramDefs, 'trailCount')));
    const trailLength = Math.round(getParam(options, paramDefs, 'trailLength'));
    const waypointEvery = Math.max(2, Math.round(getParam(options, paramDefs, 'waypointEvery')));
    const trailWidth = getParam(options, paramDefs, 'trailWidth');

    const step = Math.max(2, Math.min(width, height) / 90);
    const waypointR = Math.max(1.5, Math.min(width, height) / 110);

    ctx.lineCap = 'round';
    for (let t = 0; t < trailCount; t++) {
      let x = rand() * width;
      let y = rand() * height;
      const routeColor = fgColors[Math.floor(rand() * fgColors.length)];
      const markerColor = fgColors[Math.floor(rand() * fgColors.length)];
      const turn = 0.4 + rand() * 0.6; // per-trail meander strength

      // Collect the polyline so we can dash the route and place waypoints.
      const pts: { x: number; y: number }[] = [{ x, y }];
      for (let s = 0; s < trailLength; s++) {
        const a = noise(x * noiseScale, y * noiseScale) * Math.PI * 2;
        x += Math.cos(a) * step * turn + Math.cos(a * 0.5) * step * 0.5;
        y += Math.sin(a) * step * turn + Math.sin(a * 0.5) * step * 0.5;
        if (x < 0 || x > width || y < 0 || y > height) break;
        pts.push({ x, y });
      }

      // Dashed route line.
      ctx.strokeStyle = withAlpha(routeColor, 0.85);
      ctx.lineWidth = trailWidth;
      ctx.setLineDash([trailWidth * 3, trailWidth * 2.2]);
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.stroke();
      ctx.setLineDash([]);

      // Waypoint markers at intervals along the trail.
      for (let i = 0; i < pts.length; i += waypointEvery) {
        ctx.fillStyle = markerColor;
        ctx.beginPath();
        ctx.arc(pts[i].x, pts[i].y, waypointR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
