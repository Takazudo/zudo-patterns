import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Width (px, pre-granularity) of one fluted column groove.
  { type: 'slider', key: 'fluteWidth', label: 'Flute Width', min: 10, max: 56, step: 2, defaultValue: 26 },
  // Strength of the highlight/shadow shading that gives each flute its round relief.
  { type: 'slider', key: 'relief', label: 'Relief Depth', min: 0.1, max: 0.6, step: 0.05, defaultValue: 0.32 },
  // Number of shading steps approximating each flute's curved cross-section.
  { type: 'slider', key: 'steps', label: 'Shade Steps', min: 3, max: 12, step: 1, defaultValue: 7 },
  granularityParam({ label: 'Flute Scale' }),
];

/**
 * Fluted Column Relief — vertical half-round flutes like a fluted column or glass
 * panel, each shaded light-to-dark across its width to fake a 3D groove. Granularity
 * divides the flute width so higher values give fewer, broader flutes.
 */
// scheme-mode: semantic — bg base with shaded vertical flutes from the fg pool
export const flutedColumnRelief: PatternGenerator = {
  name: 'fluted-column-relief',
  displayName: 'Fluted Column Relief',
  description: 'Vertical half-round flutes shaded across their width for a 3D groove',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const fluteWidth = getParam(options, paramDefs, 'fluteWidth');
    const relief = getParam(options, paramDefs, 'relief');
    const steps = getParam(options, paramDefs, 'steps');
    const granularity = getParam(options, paramDefs, 'granularity');

    const fw = fluteWidth / granularity;
    const { ox } = centeredGridOrigin(width, height, fw);

    const base = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const cols = Math.ceil(width / fw) + 4;
    const stepW = fw / steps;

    for (let c = -2; c < cols; c++) {
      const x0 = c * fw + ox;
      if (x0 > width + fw || x0 + fw < -fw) continue;
      for (let s = 0; s < steps; s++) {
        // Cosine-shaped relief: bright at the flute's center, dark at its edges.
        const t = (s + 0.5) / steps;
        const curve = Math.sin(t * Math.PI); // 0 at edges, 1 at center
        const amount = (curve - 0.5) * 2 * relief;
        ctx.fillStyle = amount >= 0 ? lighten(base, amount) : darken(base, -amount);
        ctx.fillRect(x0 + s * stepW, 0, stepW + 0.5, height);
      }
    }
  },
};
