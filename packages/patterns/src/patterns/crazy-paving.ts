import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'slabSize',
    label: 'Slab Size',
    type: 'slider',
    min: 24,
    max: 100,
    step: 1,
    defaultValue: 50,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales slab size.
  granularityParam(),
  {
    key: 'mortar',
    label: 'Mortar Width',
    type: 'slider',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 3,
  },
  {
    key: 'irregularity',
    label: 'Irregularity',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.55,
    advanced: true,
  },
];

/**
 * Crazy Paving — irregular flagstone slabs of crazy-paving, set into mortar.
 * Each grid cell is split into a many-sided irregular polygon slab, inset to
 * reveal the mortar gaps between them, evoking a random flagstone patio.
 */
// scheme-mode: semantic — mortar from darkened bg, slabs from fg pool
export const crazyPaving: PatternGenerator = {
  name: 'crazy-paving',
  displayName: 'Crazy Paving',
  description: 'Irregular flagstone slabs set into mortar gaps',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const slabSize = getParam(options, paramDefs, 'slabSize');
    const mortar = getParam(options, paramDefs, 'mortar');
    const irregularity = getParam(options, paramDefs, 'irregularity');

    const cell = slabSize * granularity;
    const mortarColor = darken(bg, 0.4);
    ctx.fillStyle = mortarColor;
    ctx.fillRect(0, 0, width, height);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const inset = mortar / 2;

    // Center the flagstone lattice so granularity scales symmetrically from the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const jx = (rand() - 0.5) * cell * irregularity * 0.6;
        const jy = (rand() - 0.5) * cell * irregularity * 0.6;
        const rot = rand() * Math.PI * 2;
        const sides = 5 + Math.floor(rand() * 4); // 5..8
        const colorIdx = Math.floor(rand() * fgColors.length);

        const cx = col * cell + cell / 2 + jx + ox;
        const cy = row * cell + cell / 2 + jy + oy;
        const baseR = cell * 0.5 - inset;

        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        if (baseR < 1) continue;

        const base = fgColors[Math.min(colorIdx, fgColors.length - 1)];

        // Pre-roll per-vertex radii (unconditional rand consumption).
        const verts: { x: number; y: number }[] = [];
        for (let s = 0; s < sides; s++) {
          const wob = 0.6 + rand() * irregularity * 0.8;
          const ang = rot + (s / sides) * Math.PI * 2;
          const r = baseR * (0.7 + wob * 0.4);
          verts.push({ x: cx + Math.cos(ang) * r, y: cy + Math.sin(ang) * r });
        }

        ctx.beginPath();
        verts.forEach((v, i) => (i === 0 ? ctx.moveTo(v.x, v.y) : ctx.lineTo(v.x, v.y)));
        ctx.closePath();
        ctx.fillStyle = base;
        ctx.fill();

        // Top-left bevel highlight, bottom-right shadow for stone relief.
        ctx.strokeStyle = withAlpha(lighten(base, 0.4), 0.5);
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.fillStyle = withAlpha(darken(base, 0.3), 0.18);
        ctx.beginPath();
        ctx.arc(cx + baseR * 0.2, cy + baseR * 0.2, baseR * 0.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
