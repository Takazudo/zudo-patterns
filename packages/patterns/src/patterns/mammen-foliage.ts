import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha, darken } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellDivisions',
    label: 'Cell Divisions',
    type: 'slider',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  {
    // Number of acanthus leaf-lobes radiating per foliage rosette.
    key: 'lobeCount',
    label: 'Lobe Count',
    type: 'slider',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  {
    key: 'lobeWidth',
    label: 'Lobe Width',
    type: 'slider',
    min: 0.1,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.28,
    advanced: true,
  },
  {
    // Central pellet radius (the Mammen-style filled dot at each leaf base).
    key: 'pelletSize',
    label: 'Pellet Size',
    type: 'slider',
    min: 0,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.08,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Mammen foliage — the Mammen-style acanthus, fleshy leaf-lobes with
 * pellet-dotted bases radiating from a center, as found on the Mammen axe and
 * casket mounts. Each cell renders a rosette of teardrop leaf lobes filled with
 * a darker vein, tiled across the field as a dense foliate ornament.
 */
// scheme-mode: semantic — bg + acanthus leaf lobes from fg pool
export const mammenFoliage: PatternGenerator = {
  name: 'mammen-foliage',
  displayName: 'Mammen Foliage',
  description: 'Radiating Mammen-style acanthus leaf rosettes with pellets',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = Math.max(width, height) / cellDivisions / granularity;
    const lobeCount = Math.max(3, Math.round(getParam(options, paramDefs, 'lobeCount')));
    const lobeWidth = getParam(options, paramDefs, 'lobeWidth');
    const pelletSize = getParam(options, paramDefs, 'pelletSize');

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const leafLen = cell * 0.45;
    const halfW = cell * lobeWidth;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        // Unconditional rand: rosette color + rotation.
        const r = rand();
        const colorIdx = (Math.abs(row + col * 2) + Math.floor(r * fgColors.length)) % fgColors.length;
        const color = fgColors[colorIdx];
        const rot = r * Math.PI;

        for (let l = 0; l < lobeCount; l++) {
          const ang = rot + (l / lobeCount) * Math.PI * 2;
          const tipX = cx + Math.cos(ang) * leafLen;
          const tipY = cy + Math.sin(ang) * leafLen;
          const perp = ang + Math.PI / 2;
          const lx = cx + Math.cos(perp) * halfW;
          const ly = cy + Math.sin(perp) * halfW;
          const rx = cx - Math.cos(perp) * halfW;
          const ry = cy - Math.sin(perp) * halfW;

          // Teardrop leaf lobe (two quadratics meeting at the tip).
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.quadraticCurveTo(lx, ly, tipX, tipY);
          ctx.quadraticCurveTo(rx, ry, cx, cy);
          ctx.closePath();
          ctx.fill();

          // Darker central vein.
          ctx.strokeStyle = withAlpha(darken(color, 0.45), 0.6);
          ctx.lineWidth = Math.max(1, cell * 0.012);
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(tipX, tipY);
          ctx.stroke();
        }

        // Central pellet.
        if (pelletSize > 0) {
          ctx.fillStyle = darken(color, 0.5);
          ctx.beginPath();
          ctx.arc(cx, cy, cell * pelletSize, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
