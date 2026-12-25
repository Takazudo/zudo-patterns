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
    min: 4,
    max: 22,
    step: 1,
    defaultValue: 8,
  },
  {
    key: 'limbWidth',
    label: 'Limb Width',
    type: 'slider',
    min: 0.06,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.14,
  },
  {
    // Number of clutching limbs (the "grips") wrapping each beast cell.
    key: 'gripCount',
    label: 'Grip Count',
    type: 'slider',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Oseberg gripping-beast — the Viking "gripping beast" motif from the Oseberg
 * ship carvings, where stylised animal limbs clutch the frame of each cell.
 * Each grid cell renders a ring of clutching limbs (arcs that hook inward to a
 * central knob), with an alternating handedness so adjacent beasts interlock.
 */
// scheme-mode: semantic — bg + gripping-limb colors from fg pool
export const osebergGrippingBeast: PatternGenerator = {
  name: 'oseberg-gripping-beast',
  displayName: 'Oseberg Gripping Beast',
  description: 'Viking gripping-beast cells whose limbs clutch the frame',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = Math.max(width, height) / cellDivisions / granularity;
    const limbWidthFactor = getParam(options, paramDefs, 'limbWidth');
    const gripCount = Math.max(2, Math.round(getParam(options, paramDefs, 'gripCount')));

    // Unconditional rand: global handedness seed for the beast rotation.
    const handednessSeed = rand() > 0.5 ? 1 : 0;

    const limb = cell * limbWidthFactor;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        // Alternate handedness in a checker so adjacent beasts interlock.
        const handed = (((row + col + handednessSeed) & 1) === 0) ? 1 : -1;
        const baseColor = fgColors[Math.abs(row * 3 + col) % fgColors.length];
        const r = cell * 0.42;

        // Each limb is an arc hooking from the frame toward the centre knob.
        for (let g = 0; g < gripCount; g++) {
          const a0 = (g / gripCount) * Math.PI * 2 + handed * 0.4;
          const a1 = a0 + handed * (Math.PI / gripCount) * 1.6;
          const sx = cx + Math.cos(a0) * r;
          const sy = cy + Math.sin(a0) * r;
          const mx = cx + Math.cos((a0 + a1) / 2) * r * 1.15;
          const my = cy + Math.sin((a0 + a1) / 2) * r * 1.15;
          const ex = cx + Math.cos(a1) * r * 0.35;
          const ey = cy + Math.sin(a1) * r * 0.35;

          // Shadow border underneath for woven depth.
          ctx.strokeStyle = withAlpha(darken(baseColor, 0.45), 0.5);
          ctx.lineWidth = limb + 2;
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.quadraticCurveTo(mx, my, ex, ey);
          ctx.stroke();

          ctx.strokeStyle = baseColor;
          ctx.lineWidth = limb;
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.quadraticCurveTo(mx, my, ex, ey);
          ctx.stroke();
        }

        // Central knob the limbs clutch.
        ctx.fillStyle = fgColors[Math.abs(row + col + 1) % fgColors.length];
        ctx.beginPath();
        ctx.arc(cx, cy, limb * 0.9, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
