import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions', min: 4, max: 18, step: 1, defaultValue: 9 },
  { type: 'slider', key: 'ringCount', label: 'Ring Count', min: 1, max: 5, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'bevelDepth', label: 'Bevel Depth', min: 0.1, max: 0.6, step: 0.05, defaultValue: 0.35 },
  { type: 'slider', key: 'grooveWidth', label: 'Groove Width', min: 0.1, max: 0.4, step: 0.02, defaultValue: 0.22 },
  granularityParam(),
];

/**
 * Embossed Ring Tiles — a grid of square tiles, each stamped with concentric
 * circular grooves carved into the surface. A consistent top-left light source
 * gives every groove a bright upper-left lip and a dark lower-right lip, so the
 * rings read as bevelled relief pressed into the material rather than flat lines.
 */
// scheme-mode: semantic — bg + tile fill + carved-relief highlight/shadow from fg pool
export const embossedRingTiles: PatternGenerator = {
  name: 'embossed-ring-tiles',
  displayName: 'Embossed Ring Tiles',
  description: 'Square tiles with concentric grooves carved as bevelled relief, lit from the top-left so rings read as pressed-in depth.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const ringCount = Math.round(getParam(options, paramDefs, 'ringCount'));
    const bevelDepth = getParam(options, paramDefs, 'bevelDepth');
    const grooveWidth = getParam(options, paramDefs, 'grooveWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const tile = Math.max(width, height) / gridDivisions / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, tile);

    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * tile + ox;
        const y = row * tile + oy;

        // unconditional draw to keep PRNG stable across param changes
        const pick = Math.floor(rand() * fgColors.length);
        if (x < -tile || x > width + tile || y < -tile || y > height + tile) continue;

        const face = fgColors[pick % fgColors.length];
        // tile surface
        ctx.fillStyle = face;
        ctx.fillRect(x, y, tile + 1, tile + 1);

        const cx = x + tile / 2;
        const cy = y + tile / 2;
        const maxR = tile * 0.46;
        const gw = Math.max(0.6, tile * grooveWidth * 0.5);

        // top-left highlight, bottom-right shadow → carved/bevelled appearance
        const hi = lighten(face, bevelDepth);
        const lo = darken(face, bevelDepth);

        ctx.lineWidth = gw;
        for (let r = 1; r <= ringCount; r++) {
          const radius = (maxR * r) / ringCount;
          if (radius < gw) continue;

          // dark lower-right lip of the groove
          ctx.strokeStyle = lo;
          ctx.beginPath();
          ctx.arc(cx + gw * 0.4, cy + gw * 0.4, radius, -Math.PI / 4, (Math.PI * 3) / 4);
          ctx.stroke();

          // bright upper-left lip of the groove
          ctx.strokeStyle = hi;
          ctx.beginPath();
          ctx.arc(cx - gw * 0.4, cy - gw * 0.4, radius, (Math.PI * 3) / 4, (Math.PI * 7) / 4);
          ctx.stroke();
        }
      }
    }
  },
};
