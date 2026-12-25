import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, darken, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'archDivisions',
    label: 'Arch Divisions',
    type: 'slider',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
  {
    // Number of voussoir wedges per arch (the ablaq alternating stones).
    key: 'voussoirs',
    label: 'Voussoirs',
    type: 'slider',
    min: 5,
    max: 19,
    step: 2,
    defaultValue: 11,
  },
  {
    // Thickness of the voussoir ring as fraction of arch radius.
    key: 'ringWidth',
    label: 'Ring Width',
    type: 'slider',
    min: 0.12,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.24,
  },
  {
    // Joint-line darkness between adjacent voussoirs.
    key: 'jointDark',
    label: 'Joint Darkness',
    type: 'slider',
    min: 0,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.35,
    advanced: true,
  },
];

/**
 * Ablaq Voussoir — rows of horseshoe arches built from ablaq (two-tone striped)
 * voussoir wedges; each arch is a ring of wedge stones alternating between two
 * palette colors, with dark joint lines, evoking Mamluk masonry. STATIC.
 */
// scheme-mode: semantic — bg + alternating two-tone voussoir colors from fg pool
export const ablaqVoussoir: PatternGenerator = {
  name: 'ablaq-voussoir',
  displayName: 'Ablaq Voussoir',
  description: 'Rows of horseshoe arches built from two-tone alternating voussoir wedges',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const archDivisions = getParam(options, paramDefs, 'archDivisions');
    const granularity = getParam(options, paramDefs, 'granularity');
    const voussoirs = Math.max(3, Math.round(getParam(options, paramDefs, 'voussoirs')));
    const ringWidth = getParam(options, paramDefs, 'ringWidth');
    const jointDark = getParam(options, paramDefs, 'jointDark');

    const cell = Math.max(width, height) / archDivisions / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const rOuter = cell * 0.5;
    const rInner = rOuter * (1 - ringWidth);
    // Horseshoe arch sweeps a bit beyond a semicircle.
    const startA = Math.PI * 1.08;
    const endA = Math.PI * 1.92 + Math.PI;
    const span = endA - startA;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        // Spring the arch from the lower part of the cell.
        const cy = row * cell + oy + cell * 0.62;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const pick = Math.floor(rand() * fgColors.length);
        const colorA = fgColors[pick];
        const colorB = fgColors[(pick + 3) % fgColors.length];

        for (let v = 0; v < voussoirs; v++) {
          const a0 = startA + (span * v) / voussoirs;
          const a1 = startA + (span * (v + 1)) / voussoirs;
          ctx.beginPath();
          ctx.arc(cx, cy, rOuter, a0, a1);
          ctx.arc(cx, cy, rInner, a1, a0, true);
          ctx.closePath();
          ctx.fillStyle = v % 2 === 0 ? colorA : colorB;
          ctx.fill();
          // Joint line.
          ctx.strokeStyle = withAlpha(darken(colorA, 0.5), jointDark);
          ctx.lineWidth = Math.max(0.5, cell * 0.012);
          ctx.stroke();
        }
      }
    }
  },
};
