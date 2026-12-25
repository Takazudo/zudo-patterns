import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'wheelSize',
    label: 'Wheel Size (Granularity)',
    type: 'slider',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  {
    // Number of spokes per cartwheel. hardcoded-const: was 12.
    key: 'spokes',
    label: 'Spokes',
    type: 'slider',
    min: 6,
    max: 20,
    step: 1,
    defaultValue: 12,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 4,
    step: 0.25,
    defaultValue: 1.25,
  },
  colorOffsetParam(),
];

/**
 * Genjiguruma — the Genji cartwheel motif: half-submerged ox-cart wheels with
 * a hub, an outer rim and a fan of radial spokes, overlapping across the field.
 * Wheels are drawn back-to-front so later (offset) wheels sit over earlier ones.
 */
// scheme-mode: semantic — bg fill + cartwheel rims/spokes cycled from fg pool
export const genjiguruma: PatternGenerator = {
  name: 'genjiguruma',
  displayName: 'Genjiguruma',
  description: 'The Genji cartwheel — overlapping spoked ox-cart wheels with hub, rim and a fan of radial spokes, evoking carts half-sunk in a stream.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'wheelSize');
    const spokes = Math.max(3, Math.round(getParam(options, paramDefs, 'spokes')));
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.5, cell * 0.04);
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    const r = cell * 0.62;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineWidth = lw;
    ctx.lineCap = 'round';

    let idx = 0;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Brick-offset alternate rows so wheels overlap.
        const cx = col * cell + (row % 2 === 0 ? 0 : cell / 2) + ox;
        const cy = row * cell + oy;
        const jitter = rand() * 0.001; // unconditional rand() for PRNG stability
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) {
          idx++;
          continue;
        }

        const c = pick(idx);
        ctx.strokeStyle = c;
        // Outer rim.
        ctx.beginPath();
        ctx.arc(cx, cy, r + jitter, 0, Math.PI * 2);
        ctx.stroke();
        // Inner rim.
        ctx.beginPath();
        ctx.arc(cx, cy, r * 0.62, 0, Math.PI * 2);
        ctx.stroke();
        // Hub.
        ctx.fillStyle = pick(idx + 1);
        ctx.beginPath();
        ctx.arc(cx, cy, r * 0.16, 0, Math.PI * 2);
        ctx.fill();
        // Spokes.
        ctx.strokeStyle = pick(idx + 2);
        for (let s = 0; s < spokes; s++) {
          const a = (Math.PI * 2 * s) / spokes;
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(a) * r * 0.16, cy + Math.sin(a) * r * 0.16);
          ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
          ctx.stroke();
        }
        idx++;
      }
    }
  },
};
