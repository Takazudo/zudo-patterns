import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellDivisions',
    label: 'Cell Divisions',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    // Lens-style bulge strength: how far grid lines bow toward/away from the
    // focal point. 0 = flat grid, positive = pincushion bulge.
    type: 'slider',
    key: 'bulgeStrength',
    label: 'Bulge Strength',
    min: 0,
    max: 0.9,
    step: 0.02,
    defaultValue: 0.45,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.5,
    max: 6,
    step: 0.5,
    defaultValue: 1.5,
  },
  granularityParam(),
];

/**
 * Warped Bulge Lattice — a square grid deformed by a lens/pincushion field.
 * Each grid line is sampled at many points and displaced radially away from a
 * focal point by a falloff curve, so straight rulings bow into smooth curves —
 * a deformed lattice rather than a rigid one. Distinct from the animated
 * warping-lattice drift variants: this is a static, single-frame bulge.
 */
// scheme-mode: semantic — bg + curved lattice lines from fg pool
export const warpedBulgeLattice: PatternGenerator = {
  name: 'warped-bulge-lattice',
  displayName: 'Warped Bulge Lattice',
  description:
    'Square grid deformed by a lens bulge — straight rulings bow into smooth curves displaced radially from a focal point',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'cellDivisions')));
    const bulgeStrength = getParam(options, paramDefs, 'bulgeStrength');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const baseCell = Math.max(width, height) / cellDivisions;
    const cell = baseCell / granularity;

    // Focal point of the bulge — jitter slightly around center, consumed
    // unconditionally to keep the PRNG sequence stable.
    const fxJitter = (rand() * 2 - 1) * 0.12;
    const fyJitter = (rand() * 2 - 1) * 0.12;
    const fx = width * (0.5 + fxJitter);
    const fy = height * (0.5 + fyJitter);
    const maxR = Math.hypot(width, height) * 0.5;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const ox = (width - cols * cell) / 2;
    const oy = (height - rows * cell) / 2;

    // Radial displacement: points near the focal point are pushed outward,
    // bowing each ruling into a curve.
    const warp = (px: number, py: number): [number, number] => {
      const dx = px - fx;
      const dy = py - fy;
      const r = Math.hypot(dx, dy);
      if (r < 1e-4) return [px, py];
      const t = Math.min(1, r / maxR);
      const factor = 1 + bulgeStrength * (1 - t) * (1 - t);
      return [fx + dx * factor, fy + dy * factor];
    };

    const samples = 24;

    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Vertical rulings (constant x, varying y)
    for (let c = 0; c <= cols; c++) {
      ctx.strokeStyle = fgColors[c % fgColors.length];
      ctx.beginPath();
      const x = ox + c * cell;
      for (let s = 0; s <= samples; s++) {
        const y = oy + (s / samples) * rows * cell;
        const [wx, wy] = warp(x, y);
        if (s === 0) ctx.moveTo(wx, wy);
        else ctx.lineTo(wx, wy);
      }
      ctx.stroke();
    }

    // Horizontal rulings (constant y, varying x)
    for (let rIdx = 0; rIdx <= rows; rIdx++) {
      ctx.strokeStyle = fgColors[(rIdx + 1) % fgColors.length];
      ctx.beginPath();
      const y = oy + rIdx * cell;
      for (let s = 0; s <= samples; s++) {
        const x = ox + (s / samples) * cols * cell;
        const [wx, wy] = warp(x, y);
        if (s === 0) ctx.moveTo(wx, wy);
        else ctx.lineTo(wx, wy);
      }
      ctx.stroke();
    }
  },
};
