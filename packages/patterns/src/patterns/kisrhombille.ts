import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    // Number of right triangles each hexagon is sliced into. The kisrhombille
    // tiling (4.6.12 dual) subdivides every hexagon into 12 congruent right
    // triangles radiating from its center — exposed so denser/sparser fans work.
    type: 'slider',
    key: 'spokes',
    label: 'Spoke Count',
    min: 6,
    max: 24,
    step: 2,
    defaultValue: 12,
  },
  {
    // Outline weight between adjacent triangles (in px). 0 = seamless mosaic.
    type: 'slider',
    key: 'edgeWidth',
    label: 'Edge Width',
    min: 0,
    max: 3,
    step: 0.25,
    defaultValue: 0.75,
  },
  {
    // How strongly alternate triangles darken, giving the fan a beveled look.
    type: 'slider',
    key: 'wedgeContrast',
    label: 'Wedge Contrast',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.45,
  },
];

/**
 * Kisrhombille — the 4.6.12 kisrhombille tiling. Each regular hexagon of a
 * honeycomb is sliced into a fan of congruent right triangles radiating from
 * its center, with neighbouring wedges alternating tone to read as a pinwheel
 * rosette inside every cell.
 */
// scheme-mode: semantic — bg + all fgColors from palette
export const kisrhombille: PatternGenerator = {
  name: 'kisrhombille',
  displayName: 'Kisrhombille Tiling',
  description:
    'The 4.6.12 kisrhombille tiling: each honeycomb hexagon fans into congruent right triangles radiating from its center, alternating tone so every cell reads as a pinwheel rosette.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const spokes = Math.max(6, Math.round(getParam(options, paramDefs, 'spokes')));
    const edgeWidth = getParam(options, paramDefs, 'edgeWidth');
    const wedgeContrast = getParam(options, paramDefs, 'wedgeContrast');

    // Hexagon circumradius scaled by granularity (higher = larger cells, +4 extend).
    const R = (Math.min(width, height) / 7) * granularity;
    const hexW = Math.sqrt(3) * R; // horizontal spacing of pointy-top hexagons
    const hexV = 1.5 * R; // vertical spacing between rows

    const cols = Math.ceil(width / hexW) + 4;
    const rows = Math.ceil(height / hexV) + 4;

    const cx0 = width / 2;
    const cy0 = height / 2;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Center each hexagon about the canvas center; odd rows shift half a cell.
        const offset = (row & 1) === 0 ? 0 : hexW / 2;
        const cx = cx0 + (col - Math.floor(cols / 2)) * hexW + offset;
        const cy = cy0 + (row - Math.floor(rows / 2)) * hexV;

        if (cx < -hexW || cx > width + hexW || cy < -R || cy > height + R) continue;

        // Per-cell color rotation — consume rand() unconditionally for stability.
        const base = Math.floor(rand() * fgColors.length);

        for (let s = 0; s < spokes; s++) {
          const a0 = (s / spokes) * Math.PI * 2 - Math.PI / 2;
          const a1 = ((s + 1) / spokes) * Math.PI * 2 - Math.PI / 2;
          // Midpoint of the outer edge gives the right-triangle apex on the hex side.
          const am = (a0 + a1) / 2;
          const edgeR = R * Math.cos(Math.PI / spokes); // apothem-to-vertex right triangle

          const color = fgColors[(base + (s % 2)) % fgColors.length];
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + R * Math.cos(a0), cy + R * Math.sin(a0));
          ctx.lineTo(cx + edgeR * Math.cos(am), cy + edgeR * Math.sin(am));
          ctx.closePath();

          // Alternate wedges darken via a translucent black overlay (bevel read).
          ctx.fill();
          if ((s & 1) === 1 && wedgeContrast > 0) {
            ctx.fillStyle = `rgba(0,0,0,${wedgeContrast * 0.4})`;
            ctx.fill();
          }

          if (edgeWidth > 0) {
            ctx.lineWidth = edgeWidth;
            ctx.strokeStyle = fgColors[(base + 2) % fgColors.length];
            ctx.stroke();
          }
        }
      }
    }
  },
};
