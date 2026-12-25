import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, createNoise2D, fbm, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'blockDensity',
    label: 'Fault Blocks',
    min: 6,
    max: 30,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'faultJitter',
    label: 'Fault Jitter',
    min: 0,
    max: 1,
    step: 0.02,
    defaultValue: 0.7,
  },
  {
    type: 'slider',
    key: 'reliefStrength',
    label: 'Relief Shading',
    min: 0,
    max: 1,
    step: 0.02,
    defaultValue: 0.55,
  },
  {
    type: 'slider',
    key: 'faultLineWidth',
    label: 'Fault Line Width',
    min: 0,
    max: 3,
    step: 0.1,
    defaultValue: 1,
  },
  granularityParam(),
];

interface Seed {
  x: number;
  y: number;
  color: string;
  tilt: number; // -1..1 relief tilt toward the light
}

/**
 * Fault-Block Mosaic — a faceted geological terrain of angular fault-bounded
 * blocks. A jittered Worley partition carves the canvas into irregular blocks
 * (crustal fault blocks); each block is relief-shaded by a per-block tilt under
 * a fixed directional light, and fault scarps are drawn as thin block edges.
 *
 * Reads as a low-poly tectonic fault-block relief map — distinct from contour /
 * elevation-tint patterns (faceted angular cells, directional relief shading).
 */
// scheme-mode: semantic — bg + all fgColors from palette
export const faultBlockMosaic: PatternGenerator = {
  name: 'fault-block-mosaic',
  displayName: 'Fault-Block Mosaic',
  description:
    'Faceted geological terrain of angular fault-bounded blocks: a jittered Worley partition relief-shaded by per-block tilt under directional light, with thin fault-scarp edges.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;

    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const blockDensity = getParam(options, paramDefs, 'blockDensity');
    const faultJitter = getParam(options, paramDefs, 'faultJitter');
    const reliefStrength = getParam(options, paramDefs, 'reliefStrength');
    const faultLineWidth = getParam(options, paramDefs, 'faultLineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const noise = createNoise2D(rand);

    // Granularity scales block size: higher granularity = larger (fewer) blocks.
    const effDensity = Math.max(3, Math.round(blockDensity / granularity));
    const numSeeds = effDensity * effDensity;

    // Scatter fault-block seed points; each gets a color and a relief tilt.
    const seeds: Seed[] = [];
    for (let i = 0; i < numSeeds; i++) {
      const x = rand() * width;
      const y = rand() * height;
      const color = fgColors[i % fgColors.length];
      const tilt = rand() * 2 - 1; // consumed unconditionally
      seeds.push({ x, y, color, tilt });
    }

    // Light direction (fixed, top-left) — relief brightness from block tilt.
    const lx = -0.6;
    const ly = -0.8;

    // Pre-parse seed colors and bake relief brightness per block.
    const blockFills: string[] = seeds.map((s) => {
      const [cr, cg, cb] = hexToRgb(s.color);
      // Tilt aligned with light → brighter; against → darker.
      const shade = 1 + s.tilt * reliefStrength * (lx + ly) * -0.5;
      const k = Math.min(1.6, Math.max(0.35, shade));
      return `rgb(${Math.min(255, Math.round(cr * k))}, ${Math.min(255, Math.round(cg * k))}, ${Math.min(255, Math.round(cb * k))})`;
    });

    // Render via tile-center sampling: assign each cell to nearest jittered seed.
    const minDim = Math.min(width, height);
    const cell = Math.max(2, Math.round(minDim / 110));
    const cols = Math.ceil(width / cell) + 1;
    const rows = Math.ceil(height / cell) + 1;
    const jitterAmp = faultJitter * (minDim / effDensity) * 0.7;

    // Owner index per cell (for fault-edge tracing).
    const owner = new Int32Array(cols * rows);

    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const px = gx * cell;
        const py = gy * cell;
        // Domain-warp the sample point so fault boundaries are angular/ragged.
        const nx = fbm(noise, px / minDim * 3, py / minDim * 3, 2);
        const ny = fbm(noise, px / minDim * 3 + 11, py / minDim * 3 + 7, 2);
        const sx = px + nx * jitterAmp;
        const sy = py + ny * jitterAmp;

        let best = 0;
        let bestD = Infinity;
        for (let i = 0; i < seeds.length; i++) {
          const dx = sx - seeds[i].x;
          const dy = sy - seeds[i].y;
          const d = dx * dx + dy * dy;
          if (d < bestD) {
            bestD = d;
            best = i;
          }
        }
        owner[gy * cols + gx] = best;
        ctx.fillStyle = blockFills[best];
        ctx.fillRect(px, py, cell + 1, cell + 1);
      }
    }

    // Draw fault scarps along block boundaries (where owner changes).
    if (faultLineWidth > 0) {
      const [er, eg, eb] = hexToRgb(fgColors[(numSeeds + 1) % fgColors.length]);
      ctx.strokeStyle = `rgb(${Math.round(er * 0.3)}, ${Math.round(eg * 0.3)}, ${Math.round(eb * 0.3)})`;
      ctx.lineWidth = faultLineWidth;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let gy = 0; gy < rows; gy++) {
        for (let gx = 0; gx < cols; gx++) {
          const o = owner[gy * cols + gx];
          const x = gx * cell;
          const y = gy * cell;
          if (gx + 1 < cols && owner[gy * cols + gx + 1] !== o) {
            ctx.moveTo(x + cell, y);
            ctx.lineTo(x + cell, y + cell);
          }
          if (gy + 1 < rows && owner[(gy + 1) * cols + gx] !== o) {
            ctx.moveTo(x, y + cell);
            ctx.lineTo(x + cell, y + cell);
          }
        }
      }
      ctx.stroke();
    }
  },
};
