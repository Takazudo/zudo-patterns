import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Rosette Size (Granularity)',
    type: 'slider',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 7,
  },
  {
    key: 'points',
    label: 'Star Points',
    type: 'slider',
    min: 8,
    max: 16,
    step: 2,
    defaultValue: 12,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 3,
    step: 0.25,
    defaultValue: 1,
  },
  colorOffsetParam(),
];

/**
 * Shamsa (sun-disc) rosette — the radiant central medallion of Persian/Mughal
 * manuscript illumination. Each cell hosts a many-pointed star burst built from
 * two interleaved point-rings (long + short rays) over concentric guide circles,
 * tiled on a square lattice. Compass-and-straightedge radial symmetry.
 */
// scheme-mode: semantic — bg fill + radiating sun-rays + concentric rings cycled from fg pool
export const shamsaRosette: PatternGenerator = {
  name: 'shamsa-rosette',
  displayName: 'Shamsa Rosette',
  description: 'The shamsa sun-disc that opens a Persian manuscript — a radiant many-pointed star burst of alternating long and short rays ringed by concentric circles, tiled into a glowing medallion grid.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const points = Math.round(getParam(options, paramDefs, 'points'));
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.6, cell * 0.018);
    const r = cell * 0.46;

    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const { ox } = centeredGridOrigin(width, height, cell);
    const { oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 2;
    const rows = Math.ceil(height / cell) + 2;

    let idx = 0;
    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;

        // Star burst: alternating long/short rays from a central hub.
        ctx.strokeStyle = pick(idx);
        for (let k = 0; k < points * 2; k++) {
          const a = (Math.PI / points) * k - Math.PI / 2;
          const rr = k % 2 === 0 ? r : r * 0.5;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + rr * Math.cos(a), cy + rr * Math.sin(a));
          ctx.stroke();
        }
        idx++;

        // Outer polygon ring connecting the long ray tips.
        ctx.strokeStyle = pick(idx);
        ctx.beginPath();
        for (let k = 0; k < points; k++) {
          const a = (2 * Math.PI / points) * k - Math.PI / 2;
          const px = cx + r * Math.cos(a);
          const py = cy + r * Math.sin(a);
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.stroke();
        idx++;

        // Concentric guide circles — the sun-disc halo.
        ctx.strokeStyle = pick(idx);
        for (const f of [0.5, 0.28]) {
          ctx.beginPath();
          ctx.arc(cx, cy, r * f, 0, Math.PI * 2);
          ctx.stroke();
        }
        idx++;
      }
    }
  },
};
