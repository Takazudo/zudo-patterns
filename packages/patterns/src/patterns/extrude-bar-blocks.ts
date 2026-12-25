import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions (Granularity)', min: 6, max: 28, step: 1, defaultValue: 14 },
  { type: 'slider', key: 'extrudeDepth', label: 'Extrude Depth', min: 0.15, max: 0.9, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'barFrac', label: 'Block Fill', min: 0.5, max: 0.95, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'sideDarkness', label: 'Side Darkness', min: 0.2, max: 0.7, step: 0.05, defaultValue: 0.4 },
  colorOffsetParam(),
];

/**
 * Extrude bar blocks — chunky 2.5D blocks each pushed back along a fixed
 * up-right depth vector, like extruded typography slabs. Every block draws a
 * front face plus a top and right "false extrusion" face. Blocks are rendered
 * back-to-front by ascending (row - col) diagonal so nearer fronts cover the
 * extrusion bodies behind them. Offscreen blocks are skipped.
 */
// scheme-mode: semantic — bg + extrusion face shades from fg pool
export const extrudeBarBlocks: PatternGenerator = {
  name: 'extrude-bar-blocks',
  displayName: 'Extrude Bar Blocks',
  description: 'False-extruded slab blocks with top and side faces',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset')) % fgColors.length;
    const rotatedFg = [...fgColors.slice(colorOffset), ...fgColors.slice(0, colorOffset)];

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const extrudeDepth = getParam(options, paramDefs, 'extrudeDepth');
    const barFrac = getParam(options, paramDefs, 'barFrac');
    const sideDarkness = getParam(options, paramDefs, 'sideDarkness');

    const cell = Math.max(width, height) / gridDivisions;
    const { ox } = centeredGridOrigin(width, height, cell);
    const { oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const size = cell * barFrac;
    const dz = cell * extrudeDepth; // depth vector magnitude (up-right)

    const colors: string[][] = [];
    for (let row = 0; row < rows + 4; row++) {
      const line: string[] = [];
      for (let col = 0; col < cols + 4; col++) {
        line.push(rotatedFg[Math.floor(rand() * rotatedFg.length)]);
      }
      colors.push(line);
    }

    // Depth vector goes up-right (+x, -y); blocks at larger (col-row) are nearer
    // the viewer in that projection, so draw ascending (row - col).
    const minDiag = -(cols + 2);
    const maxDiag = rows + 2;
    for (let d = maxDiag; d >= minDiag; d--) {
      for (let row = -2; row < rows; row++) {
        const col = row - d;
        if (col < -2 || col >= cols) continue;

        const x = col * cell + ox + (cell - size) / 2;
        const y = row * cell + oy + (cell - size) / 2;
        if (x < -cell - dz || x > width + cell + dz || y < -cell - dz || y > height + cell + dz) continue;

        const color = colors[(row + 2) % colors.length][(col + 2) % colors[0].length];

        // Right (side) face
        ctx.fillStyle = darken(color, sideDarkness);
        ctx.beginPath();
        ctx.moveTo(x + size, y);
        ctx.lineTo(x + size + dz, y - dz);
        ctx.lineTo(x + size + dz, y + size - dz);
        ctx.lineTo(x + size, y + size);
        ctx.closePath();
        ctx.fill();

        // Top face
        ctx.fillStyle = lighten(color, sideDarkness * 0.5);
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + dz, y - dz);
        ctx.lineTo(x + size + dz, y - dz);
        ctx.lineTo(x + size, y);
        ctx.closePath();
        ctx.fill();

        // Front face
        ctx.fillStyle = color;
        ctx.fillRect(x, y, size, size);
      }
    }
  },
};
