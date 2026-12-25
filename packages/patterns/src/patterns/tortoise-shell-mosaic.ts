import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'domeShade',
    label: 'Dome Shading',
    type: 'slider',
    min: 0,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.35,
  },
  {
    key: 'sutureWidth',
    label: 'Suture Width',
    type: 'slider',
    min: 0.5,
    max: 5,
    step: 0.5,
    defaultValue: 2,
  },
  {
    key: 'tintVary',
    label: 'Scute Color Variety',
    type: 'slider',
    min: 1,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  colorOffsetParam(),
];

/**
 * Tortoise Shell Mosaic — the carapace of a tortoise: a hexagonal honeycomb of
 * "scutes" (the horny plates), each domed with a radial highlight-to-shadow
 * gradient and ringed by a dark suture groove, on a pointy-top hex grid.
 */
// scheme-mode: semantic — bg sutures + domed hex scutes from fg pool
export const tortoiseShellMosaic: PatternGenerator = {
  name: 'tortoise-shell-mosaic',
  displayName: 'Tortoise Shell Mosaic',
  description: 'Hexagonal tortoise scutes, each domed with a dark suture groove',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const domeShade = getParam(options, paramDefs, 'domeShade');
    const sutureWidth = getParam(options, paramDefs, 'sutureWidth');
    const tintVary = Math.round(getParam(options, paramDefs, 'tintVary'));
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const hexR = (Math.min(width, height) / 9) / granularity;
    const hexW = Math.sqrt(3) * hexR;
    const hexH = 2 * hexR;
    const colStep = hexW;
    const rowStep = hexH * 0.75;
    const cols = Math.ceil(width / colStep) + 4;
    const rows = Math.ceil(height / rowStep) + 4;

    const { ox } = centeredGridOrigin(width, height, colStep);
    const { oy } = centeredGridOrigin(width, height, rowStep * 2);

    for (let r = -2; r < rows; r++) {
      const xOff = ((r % 2) + 2) % 2 === 0 ? 0 : colStep / 2;
      for (let c = -2; c < cols; c++) {
        const tint = Math.floor(rand() * tintVary);
        const cx = c * colStep + xOff + ox;
        const cy = r * rowStep + oy;
        if (cx < -hexW || cx > width + hexW || cy < -hexH || cy > height + hexH) continue;

        const color = fgColors[(tint + colorOffset) % fgColors.length];

        // Hexagon path (pointy-top).
        ctx.beginPath();
        for (let k = 0; k < 6; k++) {
          const a = (Math.PI / 180) * (60 * k - 90);
          const hx = cx + Math.cos(a) * hexR;
          const hy = cy + Math.sin(a) * hexR;
          if (k === 0) ctx.moveTo(hx, hy);
          else ctx.lineTo(hx, hy);
        }
        ctx.closePath();

        // Domed radial gradient: highlight offset to upper-left.
        const grad = ctx.createRadialGradient(
          cx - hexR * 0.3, cy - hexR * 0.3, hexR * 0.1,
          cx, cy, hexR,
        );
        grad.addColorStop(0, lighten(color, domeShade));
        grad.addColorStop(1, darken(color, domeShade));
        ctx.fillStyle = grad;
        ctx.fill();

        // Dark suture groove around the scute.
        ctx.strokeStyle = darken(color, 0.65);
        ctx.lineWidth = sutureWidth;
        ctx.stroke();
      }
    }
  },
};
