import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 5,
    max: 20,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'jitter',
    label: 'Pile Jitter',
    min: 0,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.3,
  },
  granularityParam(),
];

/**
 * Iso Cube Cluster Pile — a heap of isometric cubes scattered on a grid with
 * vertical jitter so they look piled. Each cube draws its three visible faces
 * (top brightest, left mid, right dark) and a random per-cube base color. Rows
 * are painted back-to-front so nearer cubes overlap farther ones.
 */
// scheme-mode: semantic — bg + per-cube color from fg pool, 3 shaded faces
export const isoCubeClusterPile: PatternGenerator = {
  name: 'iso-cube-cluster-pile',
  displayName: 'Iso Cube Cluster Pile',
  description: 'Heap of isometric cubes scattered with vertical jitter, each showing three light-to-dark faces',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions') as number;
    const jitter = getParam(options, paramDefs, 'jitter') as number;
    const granularity = getParam(options, paramDefs, 'granularity') as number;

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const s = cell * 0.42; // half-width of a cube face diamond
    const h = s * 0.85; // visible cube body height
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const drawCube = (cx: number, cy: number, base: string): void => {
      const topL = lighten(base, 0.4);
      const left = base;
      const right = darken(base, 0.62);

      // top face (rhombus)
      ctx.fillStyle = topL;
      ctx.beginPath();
      ctx.moveTo(cx, cy - s * 0.5);
      ctx.lineTo(cx + s, cy);
      ctx.lineTo(cx, cy + s * 0.5);
      ctx.lineTo(cx - s, cy);
      ctx.closePath();
      ctx.fill();

      // left face
      ctx.fillStyle = left;
      ctx.beginPath();
      ctx.moveTo(cx - s, cy);
      ctx.lineTo(cx, cy + s * 0.5);
      ctx.lineTo(cx, cy + s * 0.5 + h);
      ctx.lineTo(cx - s, cy + h);
      ctx.closePath();
      ctx.fill();

      // right face
      ctx.fillStyle = right;
      ctx.beginPath();
      ctx.moveTo(cx + s, cy);
      ctx.lineTo(cx, cy + s * 0.5);
      ctx.lineTo(cx, cy + s * 0.5 + h);
      ctx.lineTo(cx + s, cy + h);
      ctx.closePath();
      ctx.fill();
    };

    // back-to-front: iterate rows top→bottom so lower (nearer) cubes overlap.
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const baseX = col * cell + ox + cell / 2;
        const baseY = row * cell + oy + cell / 2;
        const jx = (rand() - 0.5) * 2 * jitter * cell;
        const jy = (rand() - 0.5) * 2 * jitter * cell;
        const cx = baseX + jx;
        const cy = baseY + jy;
        const base = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        drawCube(cx, cy, base);
      }
    }
  },
};
