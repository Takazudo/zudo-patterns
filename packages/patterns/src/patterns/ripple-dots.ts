import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size',
    type: 'slider',
    min: 8,
    max: 36,
    step: 1,
    defaultValue: 16,
  },
  {
    key: 'seedCount',
    label: 'Ripple Sources',
    type: 'slider',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    key: 'rippleWavelength',
    label: 'Ripple Wavelength',
    type: 'slider',
    min: 20,
    max: 160,
    step: 5,
    defaultValue: 70,
  },
  granularityParam(),
];

/**
 * Ripple Dots — a dot grid whose dot sizes ripple outward from several
 * seed points; overlapping concentric size-waves interfere to make a
 * moiré-like field of swelling and shrinking dots.
 */
// scheme-mode: semantic
export const rippleDots: PatternGenerator = {
  name: 'ripple-dots',
  displayName: 'Ripple Dots',
  description: 'Dots whose size ripples and interferes from multiple seed points',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCell = getParam(options, paramDefs, 'cellSize');
    const seedCount = Math.max(2, Math.round(getParam(options, paramDefs, 'seedCount')));
    const rippleWavelength = getParam(options, paramDefs, 'rippleWavelength');
    const cell = baseCell / granularity;
    const wavelength = Math.max(4, rippleWavelength / granularity);
    const freq = (Math.PI * 2) / wavelength;

    // Generate ripple seed points — rand() consumed for each unconditionally.
    type Seed = { x: number; y: number };
    const seeds: Seed[] = [];
    for (let i = 0; i < seedCount; i++) {
      seeds.push({ x: rand() * width, y: rand() * height });
    }

    const dotColor = fgColors[0];
    ctx.fillStyle = dotColor;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Center the dot lattice so granularity scales symmetrically from the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        // Sum sine waves of distance from every seed (interference of size).
        let sum = 0;
        for (const s of seeds) {
          const dx = cx - s.x;
          const dy = cy - s.y;
          const dist = Math.sqrt(dx * dx + dy * dy);
          sum += Math.sin(dist * freq);
        }
        // Normalize to 0..1.
        const t = (sum / seeds.length + 1) / 2;
        const radius = (0.1 + t * 0.4) * cell;
        if (radius < 0.3) continue;

        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
