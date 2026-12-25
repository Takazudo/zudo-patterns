import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'clusterCount', label: 'Cluster Count', type: 'slider', min: 3, max: 40, step: 1, defaultValue: 14 },
  { key: 'spiresPerCluster', label: 'Spires Per Cluster', type: 'slider', min: 2, max: 12, step: 1, defaultValue: 6 },
  { key: 'spireLength', label: 'Spire Length', type: 'slider', min: 8, max: 60, step: 2, defaultValue: 28, advanced: true },
  granularityParam(),
];

/**
 * Quartz cluster spires — radiating elongated prismatic crystals fan out from
 * cluster cores, each spire shaded with a lit and shadowed face like a quartz druse.
 */
// scheme-mode: semantic — bg + crystal colors from fg pool
export const quartzClusterSpires: PatternGenerator = {
  name: 'quartz-cluster-spires',
  displayName: 'Quartz Cluster Spires',
  description: 'Radiating prismatic quartz spires fanning from cluster cores like a crystal druse',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const clusterCount = Math.round(getParam(options, paramDefs, 'clusterCount'));
    const spiresPer = Math.round(getParam(options, paramDefs, 'spiresPerCluster'));
    const spireLenParam = getParam(options, paramDefs, 'spireLength');
    const granularity = getParam(options, paramDefs, 'granularity');
    // Count-based: clusters * g^2; spire length scaled by granularity.
    const clusters = Math.max(2, Math.floor(clusterCount * granularity * granularity));
    const spireLen = (Math.min(width, height) / 64) * spireLenParam * granularity;

    const drawCluster = (cx: number, cy: number, seed: number) => {
      const baseAngle = seed;
      for (let s = 0; s < spiresPer; s++) {
        const a = baseAngle + (s / spiresPer) * Math.PI * 2 + (rand() - 0.5) * 0.4;
        const len = spireLen * (0.5 + rand());
        const halfW = len * 0.18;
        const tipX = cx + Math.cos(a) * len;
        const tipY = cy + Math.sin(a) * len;
        const perpX = Math.cos(a + Math.PI / 2) * halfW;
        const perpY = Math.sin(a + Math.PI / 2) * halfW;
        const base = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

        // Lit face.
        ctx.fillStyle = lighten(base, 0.2);
        ctx.beginPath();
        ctx.moveTo(cx + perpX, cy + perpY);
        ctx.lineTo(tipX, tipY);
        ctx.lineTo(cx, cy);
        ctx.closePath();
        ctx.fill();
        // Shadow face.
        ctx.fillStyle = darken(base, 0.25);
        ctx.beginPath();
        ctx.moveTo(cx - perpX, cy - perpY);
        ctx.lineTo(tipX, tipY);
        ctx.lineTo(cx, cy);
        ctx.closePath();
        ctx.fill();
      }
    };

    // Centered cluster first for guaranteed coverage.
    drawCluster(width / 2, height / 2, rand() * Math.PI * 2);
    for (let i = 1; i < clusters; i++) {
      drawCluster(rand() * width, rand() * height, rand() * Math.PI * 2);
    }
  },
};
