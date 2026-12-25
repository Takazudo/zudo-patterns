import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'hexSize',
    label: 'Hex Size',
    type: 'slider',
    min: 12,
    max: 50,
    step: 1,
    defaultValue: 24,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales hexagon radius.
  granularityParam(),
  {
    key: 'groutWidth',
    label: 'Grout Width',
    type: 'slider',
    min: 0.04,
    max: 0.25,
    step: 0.01,
    defaultValue: 0.1,
  },
  {
    key: 'shade',
    label: 'Tile Shade Variation',
    type: 'slider',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.16,
    advanced: true,
  },
];

/**
 * Hex Mosaic — flat-top hexagonal mosaic tiles laid in an offset honeycomb grid,
 * inset from dark grout gaps, each tile with subtle per-tile shade variation and
 * a soft bevel highlight.
 */
// scheme-mode: semantic — grout from darkened bg, hex tiles from fg pool
export const hexMosaic: PatternGenerator = {
  name: 'hex-mosaic',
  displayName: 'Hex Mosaic',
  description: 'Hexagonal mosaic tiles with grout gaps and shade variation',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const hexSize = getParam(options, paramDefs, 'hexSize');
    const groutWidth = getParam(options, paramDefs, 'groutWidth');
    const shade = getParam(options, paramDefs, 'shade');

    const r = hexSize * granularity;
    const grout = darken(bg, 0.5);
    ctx.fillStyle = grout;
    ctx.fillRect(0, 0, width, height);

    // Flat-top hexagon geometry
    const hexW = r * 2;
    const hexH = Math.sqrt(3) * r;
    const colStep = hexW * 0.75;
    const rowStep = hexH;

    // Anchor the flat-top hex lattice about the canvas CENTER — see pattern-spec
    // §"Granularity Root Point". X-pitch (colStep) ≠ Y-pitch (rowStep) → per-axis call.
    // The per-column half-row interlace offset is preserved on top of the centered origin
    // (never doubled). At granularity=1 the offsets vanish.
    const { ox } = centeredGridOrigin(width, height, colStep);
    const { oy } = centeredGridOrigin(width, height, rowStep);

    const cols = Math.ceil(width / colStep) + 4;
    const rows = Math.ceil(height / rowStep) + 4;

    for (let col = -2; col < cols; col++) {
      for (let row = -2; row < rows; row++) {
        const cx = col * colStep + ox;
        const cy = row * rowStep + (col % 2 !== 0 ? rowStep / 2 : 0) + oy;

        // Per-tile draws (unconditional for PRNG stability)
        const colorIdx = Math.floor(rand() * fgColors.length);
        const shadeAmt = (rand() - 0.5) * shade;

        if (cx < -hexW || cx > width + hexW || cy < -hexH || cy > height + hexH) continue;

        const base = fgColors[Math.min(colorIdx, fgColors.length - 1)];
        const tile = shadeAmt >= 0 ? lighten(base, shadeAmt) : darken(base, -shadeAmt);
        const inset = r * groutWidth;
        const ir = r - inset;

        ctx.beginPath();
        for (let s = 0; s < 6; s++) {
          const ang = (Math.PI / 3) * s;
          const px = cx + Math.cos(ang) * ir;
          const py = cy + Math.sin(ang) * ir;
          if (s === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fillStyle = tile;
        ctx.fill();

        // Bevel highlight (top edge)
        ctx.strokeStyle = withAlpha(lighten(tile, 0.4), 0.35);
        ctx.lineWidth = Math.max(0.5, inset * 0.4);
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(Math.PI * 1.33) * ir, cy + Math.sin(Math.PI * 1.33) * ir);
        ctx.lineTo(cx + Math.cos(Math.PI * 1.67) * ir, cy + Math.sin(Math.PI * 1.67) * ir);
        ctx.stroke();
      }
    }
  },
};
