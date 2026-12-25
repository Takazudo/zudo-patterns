import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'minDist', label: 'Min Distance', type: 'slider', min: 8, max: 60, step: 1, defaultValue: 24 },
  { key: 'dotScale', label: 'Dot Scale', type: 'slider', min: 0.1, max: 0.9, step: 0.05, defaultValue: 0.4 },
  { key: 'sizeJitter', label: 'Size Jitter', type: 'slider', min: 0, max: 0.8, step: 0.05, defaultValue: 0.3 },
  granularityParam(),
];

/**
 * Poisson-disk scatter cells — Bridson sampling places points so that no two are
 * closer than minDist, producing the evenly-spaced "blue noise" scatter. Each
 * sample becomes a filled cell-dot. Granularity divides minDist (denser/larger
 * scatter). Active-list growth is bounded by the grid cell count.
 */
// scheme-mode: semantic — bg + blue-noise dot colors from fg pool
export const poissonDiskScatter: PatternGenerator = {
  name: 'poisson-disk-scatter',
  displayName: 'Poisson Disk Scatter',
  description: 'Bridson blue-noise scatter of evenly-spaced cell dots',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const minDist = Math.max(4, getParam(options, paramDefs, 'minDist') / granularity);
    const dotScale = getParam(options, paramDefs, 'dotScale');
    const sizeJitter = getParam(options, paramDefs, 'sizeJitter');

    const cell = minDist / Math.SQRT2;
    const gw = Math.ceil(width / cell);
    const gh = Math.ceil(height / cell);
    const grid = new Int32Array(gw * gh).fill(-1);
    const pts: { x: number; y: number }[] = [];
    const active: number[] = [];

    const gridIndex = (x: number, y: number): number =>
      Math.floor(y / cell) * gw + Math.floor(x / cell);

    const addPoint = (x: number, y: number): void => {
      const idx = pts.length;
      pts.push({ x, y });
      grid[gridIndex(x, y)] = idx;
      active.push(idx);
    };

    addPoint(rand() * width, rand() * height);

    const k = 20;
    // Hard cap on total work — grid cells bound the number of accepted points.
    const maxPoints = gw * gh;
    while (active.length > 0 && pts.length < maxPoints) {
      const ai = Math.floor(rand() * active.length);
      const base = pts[active[ai]];
      let found = false;
      for (let t = 0; t < k; t++) {
        const ang = rand() * Math.PI * 2;
        const rad = minDist * (1 + rand());
        const nx = base.x + Math.cos(ang) * rad;
        const ny = base.y + Math.sin(ang) * rad;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const cgx = Math.floor(nx / cell);
        const cgy = Math.floor(ny / cell);
        let ok = true;
        for (let yy = Math.max(0, cgy - 2); yy <= Math.min(gh - 1, cgy + 2) && ok; yy++) {
          for (let xx = Math.max(0, cgx - 2); xx <= Math.min(gw - 1, cgx + 2); xx++) {
            const oi = grid[yy * gw + xx];
            if (oi >= 0) {
              const o = pts[oi];
              if (Math.hypot(nx - o.x, ny - o.y) < minDist) {
                ok = false;
                break;
              }
            }
          }
        }
        if (ok) {
          addPoint(nx, ny);
          found = true;
          break;
        }
      }
      if (!found) {
        active.splice(ai, 1);
      }
    }

    const baseR = minDist * dotScale;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const r = baseR * (1 - sizeJitter + rand() * sizeJitter * 2);
      ctx.fillStyle = fgColors[i % fgColors.length];
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(0.5, r), 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
