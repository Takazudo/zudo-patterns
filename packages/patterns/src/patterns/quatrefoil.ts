import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const COLOR_OFFSET_OPTIONS = Array.from({ length: 7 }, (_, i) => ({ value: i, label: String(i) }));

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'lobeRadius',
    label: 'Lobe Size',
    type: 'slider',
    min: 0.1,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.22,
  },
  {
    key: 'lobeOverlap',
    label: 'Lobe Overlap',
    type: 'slider',
    min: 0.5,
    max: 1.2,
    step: 0.01,
    defaultValue: 0.95,
  },
  {
    key: 'colorOffset',
    label: 'Color Rotation',
    type: 'select',
    options: COLOR_OFFSET_OPTIONS,
    defaultValue: 0,
    advanced: true,
  },
];

/**
 * Draw a quatrefoil (4-lobe clover) centred at (cx, cy): four overlapping
 * circles arranged N/E/S/W around the centre, each lobe radius `lobe` and
 * offset `off` from centre. A single union-ish fill of 4 discs gives the
 * crisp four-petal silhouette.
 */
function quatrefoilPath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  lobe: number,
  off: number,
): void {
  const centres: [number, number][] = [
    [cx, cy - off],
    [cx + off, cy],
    [cx, cy + off],
    [cx - off, cy],
  ];
  ctx.beginPath();
  for (const [px, py] of centres) {
    ctx.moveTo(px + lobe, py);
    ctx.arc(px, py, lobe, 0, Math.PI * 2);
  }
}

// scheme-mode: semantic — bg + clover fills from fg pool
export const quatrefoil: PatternGenerator = {
  name: 'quatrefoil',
  displayName: 'Quatrefoil',
  description: 'Grid of four-lobe clover motifs (Gothic quatrefoil)',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const lobeRadiusRatio = getParam(options, paramDefs, 'lobeRadius');
    const lobeOverlapFactor = getParam(options, paramDefs, 'lobeOverlap');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const cell = (Math.min(width, height) / 5) * granularity;
    const lobe = cell * lobeRadiusRatio;
    const off = lobe * lobeOverlapFactor; // controls how much the four discs overlap

    const cols = Math.ceil(width / cell) + 3;
    const rows = Math.ceil(height / cell) + 3;
    const reach = lobe + off;

    // Anchor grid about the canvas center so granularity scales symmetrically.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const cx = c * cell + cell / 2 + ox;
        const cy = r * cell + cell / 2 + oy;
        if (cx < -reach || cx > width + reach || cy < -reach || cy > height + reach) continue;
        ctx.fillStyle = fgColors[(r + c + colorOffset + fgColors.length * 2) % fgColors.length];
        quatrefoilPath(ctx, cx, cy, lobe, off);
        ctx.fill();
      }
    }
  },
};
