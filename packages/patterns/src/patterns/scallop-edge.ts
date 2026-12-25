import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Granularity (B-type): scales stripe height + scallop radius together.
  granularityParam(),
  // [rng-choice] Starting stripe color offset (was floor(rand()*fgColors.length)).
  colorOffsetParam(),
  {
    // [hardcoded-const] Scallop depth: scallopR as a fraction of stripe height (was 0.32).
    key: 'scallopDepth',
    label: 'Scallop Depth',
    type: 'slider',
    min: 0.1,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.32,
    advanced: true,
  },
  {
    // [hardcoded-const] Scallop width as a fraction of stripe height (was same as depth, i.e. 1:1 coupling).
    // Decouples the horizontal density of scallops from their vertical depth.
    key: 'scallopWidthRatio',
    label: 'Scallop Width',
    type: 'slider',
    min: 0.1,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.32,
    advanced: true,
  },
];

const BASE_STRIPE = 40;

/**
 * Scallop Edge — a solid horizontal stripe whose bottom edge is cut into even
 * half-circle scallops, repeated down the canvas. Each stripe is a single flat
 * colour with a clean scalloped hem — like stacked awnings.
 */
// scheme-mode: semantic — bg from palette[0]; stripe fills cycle the fg pool
export const scallopEdge: PatternGenerator = {
  name: 'scallop-edge',
  displayName: 'Scallop Edge',
  description: 'A scalloped-hem stripe repeated down the canvas like stacked awnings',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const stripe = Math.max(12, BASE_STRIPE * granularity);
    const scallopDepth = getParam(options, paramDefs, 'scallopDepth');
    const scallopWidthRatio = getParam(options, paramDefs, 'scallopWidthRatio');
    // Vertical depth of the hem (controls how far scallops cut into the stripe).
    const scallopR = Math.max(2, stripe * scallopDepth);
    // Horizontal radius for tiling — decoupled from vertical depth.
    const scallopHR = Math.max(2, stripe * scallopWidthRatio);

    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const rows = Math.ceil(height / stripe) + 4;
    const cols = Math.ceil(width / (scallopHR * 2)) + 4;

    // Anchor row grid about the canvas center — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, stripe);

    for (let row = -2; row < rows; row++) {
      const top = row * stripe + oy;
      const edgeY = top + stripe - scallopR;
      const color = fgColors[wrapIndex(row + colorOffset, fgColors.length)];
      ctx.fillStyle = color;
      // Stripe body: rectangle down to the scallop centre line.
      ctx.beginPath();
      ctx.rect(0, top, width, edgeY - top);
      ctx.fill();
      // Scalloped hem: a row of elliptical half-discs hanging below the body.
      // Horizontal radius (scallopHR) and vertical depth (scallopR) are now independent.
      for (let col = -2; col < cols; col++) {
        const cx = col * scallopHR * 2 + scallopHR;
        if (cx + scallopHR < 0 || cx - scallopHR > width) continue;
        ctx.beginPath();
        ctx.ellipse(cx, edgeY, scallopHR, scallopR, 0, 0, Math.PI);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
