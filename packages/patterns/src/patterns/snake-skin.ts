import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import {
  setupPatternRender,
  granularityParam,
  centeredGridOrigin,
  colorOffsetParam,
  wrapIndex,
} from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'scaleAspect',
    label: 'Scale Aspect',
    type: 'slider',
    min: 0.6,
    max: 1.6,
    step: 0.05,
    defaultValue: 1,
  },
  {
    key: 'sheen',
    label: 'Sheen Strength',
    type: 'slider',
    min: 0,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.35,
  },
  {
    key: 'colorRows',
    label: 'Color Row Cycle',
    type: 'slider',
    min: 1,
    max: 7,
    step: 1,
    defaultValue: 3,
  },
  colorOffsetParam(),
];

/**
 * Snake Skin — a tessellation of diamond (rhombus) scales packed in an offset
 * brick lattice. Each scale carries a diagonal sheen gradient and a darkened
 * border, so the surface reads as the keeled, overlapping scales of a snake.
 */
// scheme-mode: semantic — bg + diamond scales from fg pool
export const snakeSkin: PatternGenerator = {
  name: 'snake-skin',
  displayName: 'Snake Skin',
  description: 'Tessellated snake-scale diamonds with a diagonal sheen',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const scaleAspect = getParam(options, paramDefs, 'scaleAspect');
    const sheen = getParam(options, paramDefs, 'sheen');
    const colorRows = Math.round(getParam(options, paramDefs, 'colorRows'));
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const sizeBase = (Math.min(width, height) / 14) / granularity;
    const halfW = Math.max(3, sizeBase);
    const halfH = Math.max(3, sizeBase * scaleAspect);

    const colStep = halfW; // diamonds interlock at half-width
    const rowStep = halfH;
    const cols = Math.ceil(width / colStep) + 4;
    const rows = Math.ceil(height / rowStep) + 4;

    const colorStartRaw = Math.floor(rand() * fgColors.length);
    const colorStart = wrapIndex(colorStartRaw + colorOffset, fgColors.length);

    // Center the scale lattice so granularity scales symmetrically from the canvas center.
    // x repeats at colStep*2, y repeats at rowStep.
    const { ox } = centeredGridOrigin(width, height, colStep * 2);
    const { oy } = centeredGridOrigin(width, height, rowStep);

    for (let r = -2; r < rows; r++) {
      const offset = ((r % 2) + 2) % 2 === 0 ? 0 : colStep;
      for (let c = -2; c < cols; c++) {
        // Consume rand() unconditionally for PRNG stability.
        const tintJit = Math.floor(rand() * 2);

        const cx = c * colStep * 2 + offset + ox;
        const cy = r * rowStep + oy;
        if (cx < -halfW || cx > width + halfW || cy < -halfH || cy > height + halfH) continue;

        // wrapIndex (double-modulo): `r` runs from -2 upward, so `r % colorRows`
        // can be negative — a plain `%` here would index fgColors out of bounds
        // for negative results (pgen#3472, exposed once colorOffset seed-randomizes).
        const color = fgColors[wrapIndex(colorStart + tintJit + (r % colorRows), fgColors.length)];

        // Diamond body with diagonal sheen gradient.
        const grad = ctx.createLinearGradient(cx - halfW, cy - halfH, cx + halfW, cy + halfH);
        grad.addColorStop(0, lighten(color, sheen));
        grad.addColorStop(0.5, color);
        grad.addColorStop(1, darken(color, sheen * 0.6));
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(cx, cy - halfH);
        ctx.lineTo(cx + halfW, cy);
        ctx.lineTo(cx, cy + halfH);
        ctx.lineTo(cx - halfW, cy);
        ctx.closePath();
        ctx.fill();

        // Keel border.
        ctx.strokeStyle = darken(color, 0.4);
        ctx.lineWidth = Math.max(0.4, halfW * 0.08);
        ctx.stroke();
      }
    }
  },
};
