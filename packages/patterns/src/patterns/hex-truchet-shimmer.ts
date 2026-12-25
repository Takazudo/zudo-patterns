import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Arc Width',
    min: 0.04,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.09,
  },
  {
    type: 'slider',
    key: 'shimmerCycles',
    label: 'Shimmer Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * hex-truchet-shimmer — a hexagonal Truchet tiling (arcs routed between the six
 * edge midpoints of each hex) over which a diagonal brightness shimmer travels.
 * The honeycomb tangle stays fixed; a moving cosine wave brightens the arcs it
 * crosses so light appears to ripple through the connected loops.
 *
 * Motion: the shimmer wave's phase advances an integer number of cycles over the
 * 4s loop, so t=0 ≡ t=4s exactly (seamless). The phase is pre-offset (+π/2) so
 * t=0 already sits mid-shimmer rather than at a flat extreme. rand only fixes
 * each hex's static rotation; the shimmer is purely time-driven.
 */
// scheme-mode: indexed — resting honeycomb and shimmer crest pull distinct fgColors
export const hexTruchetShimmer: PatternGenerator = {
  name: 'hex-truchet-shimmer',
  displayName: 'Hex Truchet Shimmer',
  description: 'A hexagonal Truchet honeycomb of looping arcs through which a diagonal brightness shimmer ripples across the connected paths',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const shimmerCycles = Math.round(getParam(options, paramDefs, 'shimmerCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const restColor = palette[0];
    const crestColor = palette[palette.length > 1 ? 1 : 0];

    const hexSize = (Math.min(width, height) / 8) / granularity;
    const lw = Math.max(1, hexSize * lineWidth * 2);

    // Flat-top hex grid layout (mirrors hex-truchet).
    const hexW = hexSize * 2;
    const hexH = Math.sqrt(3) * hexSize;
    const colStep = hexW * 0.75;
    const rowStep = hexH;
    const { ox } = centeredGridOrigin(width, height, colStep);
    const { oy } = centeredGridOrigin(width, height, rowStep);
    const cols = Math.ceil(width / colStep) + 4;
    const rows = Math.ceil(height / rowStep) + 4;

    // Pre-offset by +π/2 so t=0 is already mid-shimmer.
    const phase = loopPhase(options.timeSec, 4, shimmerCycles) + Math.PI / 2;
    const diag = width + height;

    function edgeMidpoint(cx: number, cy: number, size: number, edgeIdx: number): [number, number] {
      const angle = (edgeIdx * Math.PI) / 3;
      return [cx + size * Math.cos(angle), cy + size * Math.sin(angle)];
    }

    ctx.lineCap = 'round';
    ctx.lineWidth = lw;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * colStep + ox;
        const cy = row * rowStep + (col % 2 === 0 ? 0 : rowStep / 2) + oy;
        if (
          cx + hexSize < -hexSize || cx - hexSize > width + hexSize ||
          cy + hexSize < -hexSize || cy - hexSize > height + hexSize
        ) continue;

        // Travelling shimmer brightness for this hex, by its diagonal position.
        const wave = Math.cos(phase - ((cx + cy) / diag) * Math.PI * 2);
        const glow = Math.max(0, wave);
        ctx.strokeStyle = glow > 0
          ? lerpColor(lerpColor(bg, restColor, 0.7), crestColor, glow)
          : lerpColor(bg, restColor, 0.7);

        // Static rotation (structural rand only) picks which 3 opposite edge
        // pairs connect — matches the canonical hex-truchet tile.
        const rotation = Math.floor(rand() * 3);
        for (let p = 0; p < 3; p++) {
          const e1 = (p + rotation) % 6;
          const e2 = (e1 + 3) % 6;
          const [x1, y1] = edgeMidpoint(cx, cy, hexSize * 0.85, e1);
          const [x2, y2] = edgeMidpoint(cx, cy, hexSize * 0.85, e2);
          const cpAngle = ((e1 + e2) / 2 + 1.5) * (Math.PI / 3);
          const cpDist = hexSize * 0.4;
          const cpx = cx + Math.cos(cpAngle) * cpDist;
          const cpy = cy + Math.sin(cpAngle) * cpDist;
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.quadraticCurveTo(cpx, cpy, x2, y2);
          ctx.stroke();
        }
      }
    }
  },
};
