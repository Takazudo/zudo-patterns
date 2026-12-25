import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'blobs',
    label: 'Blob Count',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'threshold',
    label: 'Surface Threshold',
    min: 0.7,
    max: 1.4,
    step: 0.02,
    defaultValue: 1.0,
  },
  granularityParam(),
];

/**
 * liquid-metal-flow — a chromed mercury surface of metaball blobs that merge and
 * split as they orbit. The scalar field is summed inverse-square contributions
 * from each moving blob center; cells above threshold are filled with a metallic
 * gradient. Blob centers travel closed elliptical orbits keyed to loopPhase.
 */
// scheme-mode: semantic — metallic surface from fg pool, bg gaps
export const liquidMetalFlow: PatternGenerator = {
  name: 'liquid-metal-flow',
  displayName: 'Liquid Metal Flow',
  description: 'A chromed quicksilver surface of merging and splitting metaball blobs that flow and orbit like liquid metal',
  paramDefs,

  animatable: {
    defaultDurationMs: 6000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'medium',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const blobs = Math.round(getParam(options, paramDefs, 'blobs'));
    const threshold = getParam(options, paramDefs, 'threshold');
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 6, 1);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const minDim = Math.min(width, height);
    const cx = width / 2;
    const cy = height / 2;

    // Pre-compute each blob's orbit parameters (closed ellipses → seamless).
    const centers: { x: number; y: number; r: number; col: string }[] = [];
    for (let b = 0; b < blobs; b++) {
      const orbitR = (0.15 + rand() * 0.3) * minDim;
      const startA = rand() * Math.PI * 2;
      const speed = 1 + Math.floor(rand() * 2); // integer cycles → loop closes
      const squash = 0.5 + rand() * 0.5;
      const a = startA + phase * speed;
      centers.push({
        x: cx + Math.cos(a) * orbitR,
        y: cy + Math.sin(a) * orbitR * squash,
        r: (0.12 + rand() * 0.1) * minDim,
        col: palette[b % palette.length],
      });
    }

    const cell = Math.max(2, Math.round(4 / granularity));
    const cols = Math.ceil(width / cell);
    const rows = Math.ceil(height / cell);

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x = c * cell + cell / 2;
        const y = r * cell + cell / 2;
        let field = 0;
        let nearestIdx = 0;
        let nearest = Infinity;
        for (let b = 0; b < blobs; b++) {
          const dx = x - centers[b].x;
          const dy = y - centers[b].y;
          const d2 = dx * dx + dy * dy;
          field += (centers[b].r * centers[b].r) / Math.max(d2, 1);
          if (d2 < nearest) {
            nearest = d2;
            nearestIdx = b;
          }
        }
        if (field < threshold) continue;
        // Metallic shading: higher field = brighter highlight.
        const t = Math.min(1, (field - threshold) / threshold);
        const base = centers[nearestIdx].col;
        const shade = t > 0.6 ? lighten(base, 0.45 * t) : darken(base, 0.2 * (1 - t));
        ctx.fillStyle = withAlpha(shade, 0.92);
        ctx.fillRect(c * cell, r * cell, cell, cell);
      }
    }
  },
};
