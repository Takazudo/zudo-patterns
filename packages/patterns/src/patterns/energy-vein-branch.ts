import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'trunks',
    label: 'Root Branches',
    min: 3,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'depth',
    label: 'Branch Depth',
    min: 3,
    max: 6,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

/**
 * energy-vein-branch — a recursively branching tree of glowing energy veins
 * radiating from the center, with a pulse of brightness traveling outward along
 * the branches. The traveling-pulse position is (loopPhase + depthFrac) mod 1,
 * so the surge ripples out and repeats seamlessly; geometry itself is static.
 */
// scheme-mode: indexed — veins cycle through fgColors by depth
export const energyVeinBranch: PatternGenerator = {
  name: 'energy-vein-branch',
  displayName: 'Energy Vein Branch',
  description: 'A recursively branching tree of glowing energy veins with a bright pulse surging outward along each fork',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const trunks = Math.round(getParam(options, paramDefs, 'trunks'));
    const depth = Math.round(getParam(options, paramDefs, 'depth'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase01 = loopPhase(options.timeSec, 4, 1) / (Math.PI * 2); // 0..1
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cx = width / 2;
    const cy = height / 2;
    const minDim = Math.min(width, height);
    const baseLen = (minDim * 0.18) / granularity;

    ctx.lineCap = 'round';

    const drawBranch = (
      x: number,
      y: number,
      ang: number,
      len: number,
      lvl: number,
      depthFrac: number,
    ): void => {
      if (lvl > depth || len < 2) return;
      const ex = x + Math.cos(ang) * len;
      const ey = y + Math.sin(ang) * len;
      const col = palette[lvl % palette.length];
      // Pulse travels outward: bright where depthFrac matches the phase ring.
      const ring = (phase01 + depthFrac) % 1;
      const prox = 1 - Math.min(1, Math.abs(ring - depthFrac) * 4);
      const glow = 0.3 + 0.7 * Math.max(0, prox);
      ctx.strokeStyle = withAlpha(prox > 0.5 ? lighten(col, 0.4) : col, 0.4 + 0.5 * glow);
      ctx.lineWidth = Math.max(0.6, (depth - lvl + 1) * 0.9);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(ex, ey);
      ctx.stroke();

      const spread = 0.45 + rand() * 0.3;
      const nextLen = len * 0.72;
      drawBranch(ex, ey, ang - spread, nextLen, lvl + 1, depthFrac + 1 / depth);
      drawBranch(ex, ey, ang + spread, nextLen, lvl + 1, depthFrac + 1 / depth);
    };

    for (let t = 0; t < trunks; t++) {
      const a = (t / trunks) * Math.PI * 2 + rand() * 0.3;
      drawBranch(cx, cy, a, baseLen, 0, 0);
    }

    // Glowing core where the veins meet.
    const coreR = baseLen * 0.3;
    const cg = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreR);
    cg.addColorStop(0, withAlpha(lighten(palette[0], 0.6), 0.9));
    cg.addColorStop(1, withAlpha(palette[0], 0));
    ctx.fillStyle = cg;
    ctx.beginPath();
    ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
    ctx.fill();
  },
};
