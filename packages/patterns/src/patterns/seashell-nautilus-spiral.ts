import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'whorls',
    label: 'Whorls',
    type: 'slider',
    min: 2,
    max: 6,
    step: 0.5,
    defaultValue: 4,
  },
  {
    key: 'growth',
    label: 'Growth Rate',
    type: 'slider',
    min: 0.1,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.24,
  },
  {
    key: 'septa',
    label: 'Chamber Septa',
    type: 'slider',
    min: 0,
    max: 40,
    step: 1,
    defaultValue: 22,
  },
  colorOffsetParam(),
];

/**
 * Seashell Nautilus Spiral — a logarithmic (equiangular) spiral shell whose
 * radius grows exponentially per turn, filled as nested chamber bands with thin
 * radial septa dividing the chambers, exactly like a sectioned nautilus. Tiled
 * across the canvas with per-tile rotation.
 */
// scheme-mode: semantic — bg + log-spiral chamber bands from fg pool
export const seashellNautilusSpiral: PatternGenerator = {
  name: 'seashell-nautilus-spiral',
  displayName: 'Seashell Nautilus Spiral',
  description: 'Logarithmic nautilus spiral with chambered septa dividers',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const whorls = getParam(options, paramDefs, 'whorls');
    const growth = getParam(options, paramDefs, 'growth');
    const septa = Math.round(getParam(options, paramDefs, 'septa'));
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cell = (Math.min(width, height) / 2) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const maxR = cell * 0.46;
    const totalAngle = whorls * Math.PI * 2;
    const steps = 200;

    for (let r = -2; r < rows; r++) {
      for (let col = -2; col < cols; col++) {
        const cIdx = Math.floor(rand() * fgColors.length);
        const rot = rand() * Math.PI * 2;
        const cx = col * cell + cell / 2;
        const cy = r * cell + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        // Outer spiral edge points (radius grows exponentially).
        const outer: { x: number; y: number }[] = [];
        for (let i = 0; i <= steps; i++) {
          const a = (i / steps) * totalAngle;
          const radius = maxR * Math.exp(growth * (a - totalAngle));
          outer.push({ x: cx + Math.cos(a + rot) * radius, y: cy + Math.sin(a + rot) * radius });
        }

        // Fill alternating chamber bands between successive whorls.
        const perTurn = steps / whorls;
        for (let i = 0; i < steps; i++) {
          const a = (i / steps) * totalAngle;
          const inner = i >= perTurn ? outer[i - Math.floor(perTurn)] : { x: cx, y: cy };
          const turnIdx = Math.floor(a / (Math.PI * 2));
          const color = fgColors[(cIdx + turnIdx + colorOffset) % fgColors.length];
          ctx.fillStyle = i % 2 === 0 ? color : darken(color, 0.85);
          ctx.beginPath();
          ctx.moveTo(inner.x, inner.y);
          ctx.lineTo(outer[i].x, outer[i].y);
          ctx.lineTo(outer[i + 1].x, outer[i + 1].y);
          const inner2 = i + 1 >= perTurn ? outer[i + 1 - Math.floor(perTurn)] : { x: cx, y: cy };
          ctx.lineTo(inner2.x, inner2.y);
          ctx.closePath();
          ctx.fill();
        }

        // Radial septa dividers.
        if (septa > 0) {
          ctx.strokeStyle = lighten(fgColors[(cIdx + colorOffset) % fgColors.length], 0.4);
          ctx.lineWidth = Math.max(0.3, cell * 0.006);
          for (let s = 0; s < septa; s++) {
            const a = (s / septa) * totalAngle;
            const radius = maxR * Math.exp(growth * (a - totalAngle));
            ctx.beginPath();
            ctx.moveTo(cx, cy);
            ctx.lineTo(cx + Math.cos(a + rot) * radius, cy + Math.sin(a + rot) * radius);
            ctx.stroke();
          }
        }
      }
    }
  },
};
