import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellDivisions',
    label: 'Cell Divisions',
    type: 'slider',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  granularityParam(),
  {
    // Inner-seal radius as fraction of the outer khatim radius (8-fold seal-within-seal).
    key: 'innerRatio',
    label: 'Inner Seal Ratio',
    type: 'slider',
    min: 0.3,
    max: 0.8,
    step: 0.02,
    defaultValue: 0.55,
  },
  {
    // Interlace band stroke width as fraction of cell size.
    key: 'bandWidth',
    label: 'Band Width',
    type: 'slider',
    min: 0.02,
    max: 0.12,
    step: 0.01,
    defaultValue: 0.05,
  },
  {
    // Per-seed color rotation through the fg pool. Hardcoded-const default 0.
    key: 'colorShift',
    label: 'Color Shift',
    type: 'slider',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 0,
    advanced: true,
  },
];

/**
 * Eightfold Khatim Band — interlaced eight-pointed "khatim" (seal) rosettes laid
 * on a square grid, each drawn as two overlaid eight-point stars (a seal within a
 * seal) wrapped by a thin interlace band. STATIC.
 */
// scheme-mode: semantic — bg + seal/band colors from fg pool
export const eightfoldKhatimBand: PatternGenerator = {
  name: 'eightfold-khatim-band',
  displayName: 'Eightfold Khatim Band',
  description: 'Interlaced eight-pointed khatim seals on a square grid with a seal-within-seal core',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
    const granularity = getParam(options, paramDefs, 'granularity');
    const innerRatio = getParam(options, paramDefs, 'innerRatio');
    const bandWidth = getParam(options, paramDefs, 'bandWidth');
    const colorShift = Math.round(getParam(options, paramDefs, 'colorShift'));

    const cell = Math.max(width, height) / cellDivisions / granularity;
    const radius = cell * 0.46;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const points = 8;
    const skip = 3;

    function drawSeal(cx: number, cy: number, r: number, color: string, lw: number): void {
      const pts: { x: number; y: number }[] = [];
      for (let i = 0; i < points; i++) {
        const a = (Math.PI * 2 * i) / points - Math.PI / 2;
        pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (let i = 0; i < points; i++) {
        const from = pts[i];
        const to = pts[(i + skip) % points];
        ctx.moveTo(from.x, from.y);
        ctx.lineTo(to.x, to.y);
      }
      ctx.stroke();
    }

    const lw = Math.max(1, cell * bandWidth);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        // Per-cell color pick — consume rand() unconditionally.
        const pick = Math.floor(rand() * fgColors.length);
        const outer = fgColors[(pick + colorShift) % fgColors.length];
        const inner = fgColors[(pick + colorShift + 2) % fgColors.length];

        drawSeal(cx, cy, radius, outer, lw);
        drawSeal(cx, cy, radius * innerRatio, inner, lw * 0.8);

        // Subtle highlight overlay on the outer seal.
        drawSeal(cx, cy, radius, withAlpha(lighten(outer, 0.4), 0.35), lw * 0.4);
      }
    }
  },
};
