import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'spotsPerCell',
    label: 'Petals Per Rosette',
    type: 'slider',
    min: 3,
    max: 7,
    step: 1,
    defaultValue: 5,
  },
  {
    key: 'jitter',
    label: 'Cluster Jitter',
    type: 'slider',
    min: 0,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.3,
  },
  {
    key: 'ringGap',
    label: 'Ring Gap',
    type: 'slider',
    min: 0.2,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.55,
  },
  colorOffsetParam(),
];

/**
 * Leopard Rosette Cluster — leopard-print coat where each spot is a "rosette":
 * a broken ring of dark petals around a warmer central blotch. Rosettes are
 * scattered on a jittered grid so the coat reads organic rather than tiled.
 */
// scheme-mode: semantic — bg + rosette petals from fg pool
export const leopardRosetteCluster: PatternGenerator = {
  name: 'leopard-rosette-cluster',
  displayName: 'Leopard Rosette Cluster',
  description: 'Leopard coat of broken petal-rings around warm central blotches',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const petals = Math.round(getParam(options, paramDefs, 'spotsPerCell'));
    const jitter = getParam(options, paramDefs, 'jitter');
    const ringGap = getParam(options, paramDefs, 'ringGap');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cell = (Math.min(width, height) / 6) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const rosette = cell * 0.34;

    const dark = darken(fgColors[colorOffset % fgColors.length], 0.45);

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const jx = (rand() * 2 - 1) * jitter * cell;
        const jy = (rand() * 2 - 1) * jitter * cell;
        const cIdx = Math.floor(rand() * fgColors.length);
        const cx = c * cell + cell / 2 + jx;
        const cy = r * cell + cell / 2 + jy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const core = fgColors[(cIdx + colorOffset) % fgColors.length];

        // Warm central blotch.
        ctx.fillStyle = withAlpha(core, 0.85);
        ctx.beginPath();
        ctx.arc(cx, cy, rosette * 0.5, 0, Math.PI * 2);
        ctx.fill();

        // Broken ring of dark petals around the core.
        ctx.fillStyle = dark;
        const startA = rand() * Math.PI * 2;
        for (let p = 0; p < petals; p++) {
          const a = startA + (p / petals) * Math.PI * 2;
          const px = cx + Math.cos(a) * rosette * ringGap;
          const py = cy + Math.sin(a) * rosette * ringGap;
          ctx.beginPath();
          ctx.ellipse(px, py, rosette * 0.32, rosette * 0.2, a, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
