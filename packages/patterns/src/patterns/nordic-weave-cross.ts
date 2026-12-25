import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Weave Scale (Granularity)' }),
  {
    key: 'bandWidth',
    label: 'Band Width',
    type: 'slider',
    min: 0.18,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.32,
  },
  {
    key: 'gapWidth',
    label: 'Seam Gap',
    type: 'slider',
    min: 0.04,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.1,
  },
];

/**
 * Nordic Weave-Cross — orthogonal bands of horizontal and vertical strands
 * threaded into a square plaitwork grid. At every crossing the strands alternate
 * strictly over/under in a checker so each cell reads as an upright Nordic cross,
 * the warp and weft passing through one another. A bg seam gap separates the
 * over-strand from the one beneath, and a darkened-fg edge shades each band so
 * the woven warp/weft relief is unambiguous.
 */
// scheme-mode: semantic — bg + woven warp/weft bands from fg pool
export const nordicWeaveCross: PatternGenerator = {
  name: 'nordic-weave-cross',
  displayName: 'Nordic Weave-Cross',
  description: 'Square plaitwork of horizontal and vertical strands that pass over and under in a checker, every crossing reading as an upright Nordic cross of woven warp and weft',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandFactor = getParam(options, paramDefs, 'bandWidth');
    const gapFactor = getParam(options, paramDefs, 'gapWidth');

    // Cell size drives tile scale; granularity grows the weave about the center.
    const cell = Math.max(10, (Math.max(width, height) / 7) / granularity);
    const band = Math.max(2, cell * bandFactor);
    const gap = Math.max(1, cell * gapFactor);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Center the grid so granularity scales symmetrically about the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Pre-pick per-row warp colors and per-col weft colors so strands stay
    // continuous along their length. Consume rand unconditionally for stability.
    const warpColors: string[] = [];
    for (let row = -2; row < rows; row++) {
      warpColors.push(fgColors[wrapIndex(Math.floor(rand() * fgColors.length), fgColors.length)]);
    }
    const weftColors: string[] = [];
    for (let col = -2; col < cols; col++) {
      weftColors.push(fgColors[wrapIndex(Math.floor(rand() * fgColors.length), fgColors.length)]);
    }

    const drawHBand = (cy: number, color: string, w: number): void => {
      ctx.fillStyle = color;
      ctx.fillRect(-cell, cy - w / 2, width + cell * 2, w);
    };
    const drawVBand = (cx: number, color: string, w: number): void => {
      ctx.fillStyle = color;
      ctx.fillRect(cx - w / 2, -cell, w, height + cell * 2);
    };

    // Pass A: lay all warp (horizontal) strands continuously.
    for (let row = -2; row < rows; row++) {
      const cy = row * cell + cell / 2 + oy;
      if (cy < -cell || cy > height + cell) continue;
      const color = warpColors[row + 2];
      drawHBand(cy, color, band);
      // Darkened edge stripes for relief along the warp.
      ctx.fillStyle = darken(color, 0.3);
      ctx.fillRect(-cell, cy - band / 2, width + cell * 2, Math.max(0.5, band * 0.18));
      ctx.fillRect(-cell, cy + band / 2 - Math.max(0.5, band * 0.18), width + cell * 2, Math.max(0.5, band * 0.18));
    }

    // Pass B: lay all weft (vertical) strands continuously over the warp.
    for (let col = -2; col < cols; col++) {
      const cx = col * cell + cell / 2 + ox;
      if (cx < -cell || cx > width + cell) continue;
      const color = weftColors[col + 2];
      drawVBand(cx, color, band);
      ctx.fillStyle = darken(color, 0.3);
      ctx.fillRect(cx - band / 2, -cell, Math.max(0.5, band * 0.18), height + cell * 2);
      ctx.fillRect(cx + band / 2 - Math.max(0.5, band * 0.18), -cell, Math.max(0.5, band * 0.18), height + cell * 2);
    }

    // Pass C: at "warp-over" crossings (checker parity), re-expose the warp by
    // punching a bg seam through the weft and repainting the warp segment, so the
    // over/under alternates per crossing — the plaitwork weave.
    for (let row = -2; row < rows; row++) {
      const cy = row * cell + cell / 2 + oy;
      if (cy < -cell || cy > height + cell) continue;
      const warpColor = warpColors[row + 2];
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        if (cx < -cell || cx > width + cell) continue;
        if (((row + col) & 1) !== 0) continue; // warp-over cells only
        const half = band / 2 + gap;
        // bg seam around the warp where it surfaces over the weft.
        ctx.fillStyle = bg;
        ctx.fillRect(cx - half, cy - half, half * 2, half * 2);
        // repaint the warp segment on top.
        ctx.fillStyle = warpColor;
        ctx.fillRect(cx - half, cy - band / 2, half * 2, band);
        ctx.fillStyle = darken(warpColor, 0.3);
        ctx.fillRect(cx - half, cy - band / 2, half * 2, Math.max(0.5, band * 0.18));
        ctx.fillRect(cx - half, cy + band / 2 - Math.max(0.5, band * 0.18), half * 2, Math.max(0.5, band * 0.18));
      }
    }
  },
};
